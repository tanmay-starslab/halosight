//! Athena++ / PLUTO Grid MHD Simulation Studio (Stone+20, Mignone+07).
//!
//! Native Rust finite-volume conservative 1D/2D ideal MHD & hydrodynamics solver
//! supporting HLL and HLLD (Miyoshi & Kusano 2005) Riemann solvers with MUSCL
//! piecewise-linear reconstruction (MC / Minmod limiters), CFL-controlled time
//! stepping, exact flux-accounted conservation diagnostics, canonical `athinput`
//! and `pluto.ini` input-deck exporters, BibTeX citations, and a cached,
//! bounded-timeout local Athena++ / PLUTO binary probe.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Minimum density floor to guarantee strict positivity.
const RHO_FLOOR: f64 = 1e-8;
/// Minimum thermal pressure floor to guarantee strict positivity.
const P_FLOOR: f64 = 1e-8;
/// Maximum number of time steps per interactive run.
const MAX_STEPS_CAP: usize = 2000;
/// Maximum 1D grid cells.
const MAX_NX_1D: usize = 512;
/// Minimum 1D grid cells.
const MIN_NX_1D: usize = 32;
/// Maximum 2D grid cells per axis.
const MAX_N_2D: usize = 96;
/// Minimum 2D grid cells per axis.
const MIN_N_2D: usize = 16;
/// Maximum probe timeout per subprocess (3 probes * 900ms <= 3s total budget).
const PROBE_TIMEOUT: Duration = Duration::from_millis(900);
/// Shared total deadline across all external binary probes.
const PROBE_TOTAL_BUDGET: Duration = Duration::from_secs(3);
/// Bridge status cache TTL (60 seconds).
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Combined BibTeX citations for Athena++ (Stone+20), PLUTO (Mignone+07),
/// and the HLLD Riemann solver (Miyoshi & Kusano 2005).
pub const ATHENA_PLUTO_BIBTEX: &str = r#"@article{Stone2020AthenaPP,
  author  = {Stone, James M. and Tomida, Kengo and White, Christopher J. and Felker, Kyle G.},
  title   = {The Athena++ Adaptive Mesh Refinement Framework: Design and Magnetohydrodynamic Solvers},
  journal = {ApJS},
  year    = {2020},
  volume  = {249},
  number  = {1},
  pages   = {4},
  doi     = {10.3847/1538-4365/ab929b}
}

@article{Mignone2007PLUTO,
  author  = {Mignone, A. and Bodo, G. and Massaglia, S. and Matsakos, T. and Tesileanu, O. and Zanni, C. and Ferrari, A.},
  title   = {PLUTO: A Numerical Code for Computational Astrophysics},
  journal = {ApJS},
  year    = {2007},
  volume  = {170},
  number  = {1},
  pages   = {228--242},
  doi     = {10.1086/513316}
}

@article{Miyoshi2005HLLD,
  author  = {Miyoshi, Takahiro and Kusano, Kanya},
  title   = {A multi-state HLL approximate Riemann solver for ideal magnetohydrodynamics},
  journal = {Journal of Computational Physics},
  year    = {2005},
  volume  = {208},
  number  = {1},
  pages   = {315--344},
  doi     = {10.1016/j.jcp.2005.02.017}
}"#;

/// Supported canonical astrophysical MHD / hydro test problems.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AthenaProblemPreset {
    SodShockTube,
    BrioWuMhd,
    SedovTaylorBlast,
    KelvinHelmholtz,
}

impl AthenaProblemPreset {
    pub fn from_str_id(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "sod" | "sod_shock" | "sod_shock_tube" => Some(Self::SodShockTube),
            "brio_wu" | "briowu" | "brio_wu_mhd" => Some(Self::BrioWuMhd),
            "sedov" | "sedov_taylor" | "sedov_taylor_blast" | "blast" => {
                Some(Self::SedovTaylorBlast)
            }
            "kh" | "kelvin_helmholtz" | "kelvin-helmholtz" => Some(Self::KelvinHelmholtz),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::SodShockTube => "sod_shock_tube",
            Self::BrioWuMhd => "brio_wu_mhd",
            Self::SedovTaylorBlast => "sedov_taylor_blast",
            Self::KelvinHelmholtz => "kelvin_helmholtz",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::SodShockTube => "Sod Shock Tube (1D Hydro)",
            Self::BrioWuMhd => "Brio-Wu MHD Shock (1D MHD)",
            Self::SedovTaylorBlast => "Sedov-Taylor Blast Wave (2D)",
            Self::KelvinHelmholtz => "Kelvin-Helmholtz Instability (2D)",
        }
    }

    pub fn dimensions(self) -> u8 {
        match self {
            Self::SodShockTube | Self::BrioWuMhd => 1,
            Self::SedovTaylorBlast | Self::KelvinHelmholtz => 2,
        }
    }
}

/// Approximate Riemann solver selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RiemannSolverKind {
    Hll,
    Hlld,
}

impl RiemannSolverKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Hll => "hll",
            Self::Hlld => "hlld",
        }
    }
}

/// TVD slope limiter for MUSCL piecewise-linear reconstruction.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SlopeLimiterKind {
    Minmod,
    Mc,
    None,
}

impl SlopeLimiterKind {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Minmod => "minmod",
            Self::Mc => "mc",
            Self::None => "none",
        }
    }
}

/// Request parameters for the Athena++ / PLUTO Grid MHD Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AthenaRunRequest {
    #[serde(default = "default_preset")]
    pub preset: AthenaProblemPreset,
    #[serde(default = "default_run_name")]
    pub run_name: String,
    #[serde(default = "default_riemann_solver")]
    pub riemann_solver: RiemannSolverKind,
    #[serde(default = "default_limiter")]
    pub slope_limiter: SlopeLimiterKind,
    #[serde(default = "default_nx")]
    pub nx: usize,
    #[serde(default = "default_ny")]
    pub ny: usize,
    #[serde(default = "default_gamma")]
    pub gamma: f64,
    #[serde(default = "default_cfl")]
    pub cfl: f64,
    #[serde(default = "default_t_end")]
    pub t_end: f64,
    /// Optional ambient / guide magnetic field strength (dimensionless Lorentz-Heaviside units).
    #[serde(default)]
    pub b0: f64,
    /// Optional blast energy (Sedov-Taylor) or velocity perturbation amplitude (Kelvin-Helmholtz).
    #[serde(default = "default_perturbation")]
    pub perturbation: f64,
    /// Maximum time steps (capped at 2000).
    #[serde(default = "default_max_steps")]
    pub max_steps: usize,
}

fn default_preset() -> AthenaProblemPreset {
    AthenaProblemPreset::BrioWuMhd
}
fn default_run_name() -> String {
    "brio_wu_mhd".to_string()
}
fn default_riemann_solver() -> RiemannSolverKind {
    RiemannSolverKind::Hlld
}
fn default_limiter() -> SlopeLimiterKind {
    SlopeLimiterKind::Mc
}
fn default_nx() -> usize {
    200
}
fn default_ny() -> usize {
    48
}
fn default_gamma() -> f64 {
    2.0
}
fn default_cfl() -> f64 {
    0.4
}
fn default_t_end() -> f64 {
    0.1
}
fn default_perturbation() -> f64 {
    0.05
}
fn default_max_steps() -> usize {
    800
}

impl Default for AthenaRunRequest {
    fn default() -> Self {
        Self::from_preset(AthenaProblemPreset::BrioWuMhd)
    }
}

impl AthenaRunRequest {
    /// Build a physically calibrated preset request.
    pub fn from_preset(preset: AthenaProblemPreset) -> Self {
        match preset {
            AthenaProblemPreset::SodShockTube => Self {
                preset,
                run_name: "sod_shock_tube".to_string(),
                riemann_solver: RiemannSolverKind::Hlld,
                slope_limiter: SlopeLimiterKind::Mc,
                nx: 200,
                ny: 1,
                gamma: 1.4,
                cfl: 0.4,
                t_end: 0.20,
                b0: 0.0,
                perturbation: 0.0,
                max_steps: 600,
            },
            AthenaProblemPreset::BrioWuMhd => Self {
                preset,
                run_name: "brio_wu_mhd".to_string(),
                riemann_solver: RiemannSolverKind::Hlld,
                slope_limiter: SlopeLimiterKind::Mc,
                nx: 200,
                ny: 1,
                gamma: 2.0,
                cfl: 0.4,
                t_end: 0.10,
                b0: 0.75,
                perturbation: 0.0,
                max_steps: 600,
            },
            AthenaProblemPreset::SedovTaylorBlast => Self {
                preset,
                run_name: "sedov_taylor_blast".to_string(),
                riemann_solver: RiemannSolverKind::Hll,
                slope_limiter: SlopeLimiterKind::Minmod,
                nx: 48,
                ny: 48,
                gamma: 5.0 / 3.0,
                cfl: 0.35,
                t_end: 0.08,
                b0: 0.0,
                perturbation: 1.0,
                max_steps: 400,
            },
            AthenaProblemPreset::KelvinHelmholtz => Self {
                preset,
                run_name: "kelvin_helmholtz".to_string(),
                riemann_solver: RiemannSolverKind::Hlld,
                slope_limiter: SlopeLimiterKind::Mc,
                nx: 48,
                ny: 48,
                gamma: 5.0 / 3.0,
                cfl: 0.35,
                t_end: 0.80,
                b0: 0.0,
                perturbation: 0.05,
                max_steps: 1000,
            },
        }
    }
}

/// 1D cell sample for profile plotting.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Profile1DSample {
    pub x: f64,
    pub rho: f64,
    pub vx: f64,
    pub vy: f64,
    pub pressure: f64,
    pub bx: f64,
    pub by: f64,
    pub mach: f64,
    pub plasma_beta: f64,
}

/// 2D flattened row-major grid snapshot (`ny` rows of `nx` columns).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Grid2DSnapshot {
    pub nx: usize,
    pub ny: usize,
    pub x_min: f64,
    pub x_max: f64,
    pub y_min: f64,
    pub y_max: f64,
    pub rho: Vec<f64>,
    pub pressure: Vec<f64>,
    pub speed: Vec<f64>,
    pub b_mag: Vec<f64>,
}

/// Exact flux-accounted conservation and physical diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ConservationDiagnostics {
    pub initial_mass: f64,
    pub final_mass: f64,
    pub mass_rel_error: f64,
    pub initial_momentum_x: f64,
    pub final_momentum_x: f64,
    pub momentum_x_abs_error: f64,
    pub initial_total_energy: f64,
    pub final_total_energy: f64,
    pub energy_rel_error: f64,
    pub thermal_energy: f64,
    pub kinetic_energy: f64,
    pub magnetic_energy: f64,
    pub max_div_b: f64,
    pub peak_density: f64,
    pub min_density: f64,
    pub peak_mach: f64,
    pub min_plasma_beta: f64,
    pub steps_taken: usize,
    pub time_reached: f64,
    pub last_dt: f64,
    pub boundary_condition: String,
    pub reached_t_end: bool,
}

/// Full simulation result returned by `run_athena_studio`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AthenaRunResponse {
    pub toolkit_id: String,
    pub engine_mode: String,
    pub preset: AthenaProblemPreset,
    pub preset_label: String,
    pub dimensions: u8,
    pub config: AthenaRunRequest,
    pub diagnostics: ConservationDiagnostics,
    pub profile_1d: Vec<Profile1DSample>,
    pub grid_2d: Option<Grid2DSnapshot>,
    pub athinput: String,
    pub pluto_ini: String,
    pub bibtex: String,
}

/// Local external Athena++ / PLUTO bridge status (no raw filesystem paths exposed).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AthenaPlutoBridgeStatus {
    pub toolkit_id: String,
    pub native_engine: String,
    pub native_available: bool,
    pub athena_available: bool,
    pub athena_version: Option<String>,
    pub pluto_available: bool,
    pub pluto_version: Option<String>,
    pub athena_read_available: bool,
    pub athena_read_version: Option<String>,
    pub pypluto_available: bool,
    pub pypluto_version: Option<String>,
    pub yt_available: bool,
    pub yt_version: Option<String>,
    pub yt_env_group: Option<String>,
    pub external_bridge_ready: bool,
    pub install_hint: String,
}

/// Sanitize any string identifier to `[A-Za-z0-9_-]` (max 64 chars) to prevent
/// script / config-file injection in `athinput` and `pluto.ini`.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(64)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Sanitize a version string extracted from an external binary so no raw paths
/// or control characters leak into API responses.
fn sanitize_version_token(raw: &str) -> Option<String> {
    let first_line = raw.lines().next()?.trim();
    // Extract a compact version-like token if present, otherwise sanitized short header.
    for token in first_line.split_whitespace() {
        let stripped = token.trim_matches(|c: char| !c.is_ascii_alphanumeric() && c != '.');
        if stripped.chars().any(|c| c.is_ascii_digit())
            && !stripped.contains('/')
            && !stripped.contains('\\')
        {
            let clean: String = stripped
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'))
                .take(48)
                .collect();
            if !clean.is_empty() {
                return Some(clean);
            }
        }
    }
    None
}

/// Validate request fields, explicitly rejecting NaN / Inf inputs.
pub fn validate_and_clamp_request(req: &AthenaRunRequest) -> Result<AthenaRunRequest, String> {
    for (name, val) in [
        ("gamma", req.gamma),
        ("cfl", req.cfl),
        ("t_end", req.t_end),
        ("b0", req.b0),
        ("perturbation", req.perturbation),
    ] {
        if !val.is_finite() {
            return Err(format!("Parameter '{name}' must be a finite number"));
        }
    }

    let dim = req.preset.dimensions();
    let nx = if dim == 1 {
        req.nx.clamp(MIN_NX_1D, MAX_NX_1D)
    } else {
        req.nx.clamp(MIN_N_2D, MAX_N_2D)
    };
    let ny = if dim == 1 {
        1
    } else {
        req.ny.clamp(MIN_N_2D, MAX_N_2D)
    };

    let cfl_max = if dim == 1 { 0.80 } else { 0.45 };
    let pert_min = match req.preset {
        AthenaProblemPreset::SedovTaylorBlast => 0.1,
        AthenaProblemPreset::KelvinHelmholtz => 0.005,
        _ => 0.0,
    };
    let clamped = AthenaRunRequest {
        preset: req.preset,
        run_name: sanitize_identifier(&req.run_name, req.preset.id()),
        riemann_solver: req.riemann_solver,
        slope_limiter: req.slope_limiter,
        nx,
        ny,
        gamma: req.gamma.clamp(1.05, 2.5),
        cfl: req.cfl.clamp(0.05, cfl_max),
        t_end: req.t_end.clamp(0.005, 2.5),
        b0: req.b0.clamp(-5.0, 5.0),
        perturbation: req.perturbation.clamp(pert_min, 5.0),
        max_steps: req.max_steps.clamp(1, MAX_STEPS_CAP),
    };
    Ok(clamped)
}

/// Primitive ideal-MHD state.
#[derive(Debug, Clone, Copy, Default)]
struct Prim {
    rho: f64,
    vx: f64,
    vy: f64,
    vz: f64,
    p: f64,
    bx: f64,
    by: f64,
    bz: f64,
}

/// Conserved ideal-MHD state: (rho, mx, my, mz, E, Bx, By, Bz).
#[derive(Debug, Clone, Copy, Default)]
struct Cons {
    rho: f64,
    mx: f64,
    my: f64,
    mz: f64,
    e: f64,
    bx: f64,
    by: f64,
    bz: f64,
}

impl Cons {
    fn add_scaled(self, flux_diff: Cons, scale: f64) -> Cons {
        Cons {
            rho: self.rho + scale * flux_diff.rho,
            mx: self.mx + scale * flux_diff.mx,
            my: self.my + scale * flux_diff.my,
            mz: self.mz + scale * flux_diff.mz,
            e: self.e + scale * flux_diff.e,
            bx: self.bx + scale * flux_diff.bx,
            by: self.by + scale * flux_diff.by,
            bz: self.bz + scale * flux_diff.bz,
        }
    }

    fn sub(self, other: Cons) -> Cons {
        Cons {
            rho: self.rho - other.rho,
            mx: self.mx - other.mx,
            my: self.my - other.my,
            mz: self.mz - other.mz,
            e: self.e - other.e,
            bx: self.bx - other.bx,
            by: self.by - other.by,
            bz: self.bz - other.bz,
        }
    }

    fn average(self, other: Cons) -> Cons {
        Cons {
            rho: 0.5 * (self.rho + other.rho),
            mx: 0.5 * (self.mx + other.mx),
            my: 0.5 * (self.my + other.my),
            mz: 0.5 * (self.mz + other.mz),
            e: 0.5 * (self.e + other.e),
            bx: 0.5 * (self.bx + other.bx),
            by: 0.5 * (self.by + other.by),
            bz: 0.5 * (self.bz + other.bz),
        }
    }

    /// Swap x and y components so the 1D x-direction Riemann solver can be reused for y-sweeps.
    fn swap_xy(self) -> Cons {
        Cons {
            rho: self.rho,
            mx: self.my,
            my: self.mx,
            mz: self.mz,
            e: self.e,
            bx: self.by,
            by: self.bx,
            bz: self.bz,
        }
    }
}

impl Prim {
    #[inline]
    fn to_cons_inv_gm1(self, inv_gm1: f64) -> Cons {
        let rho = self.rho.max(RHO_FLOOR);
        let p = self.p.max(P_FLOOR);
        let v2 = self.vx * self.vx + self.vy * self.vy + self.vz * self.vz;
        let b2 = self.bx * self.bx + self.by * self.by + self.bz * self.bz;
        let e = p * inv_gm1 + 0.5 * rho * v2 + 0.5 * b2;
        Cons {
            rho,
            mx: rho * self.vx,
            my: rho * self.vy,
            mz: rho * self.vz,
            e,
            bx: self.bx,
            by: self.by,
            bz: self.bz,
        }
    }

    #[inline]
    fn to_cons(self, gamma: f64) -> Cons {
        self.to_cons_inv_gm1(1.0 / (gamma - 1.0))
    }

    #[inline]
    fn from_cons_gm1(u: Cons, gm1: f64) -> Prim {
        let rho = if u.rho.is_finite() {
            u.rho.max(RHO_FLOOR)
        } else {
            RHO_FLOOR
        };
        let inv_rho = 1.0 / rho;
        let vx = u.mx * inv_rho;
        let vy = u.my * inv_rho;
        let vz = u.mz * inv_rho;
        let ke = 0.5 * rho * (vx * vx + vy * vy + vz * vz);
        let me = 0.5 * (u.bx * u.bx + u.by * u.by + u.bz * u.bz);
        let raw_p = gm1 * (u.e - ke - me);
        let p = if raw_p.is_finite() {
            raw_p.max(P_FLOOR)
        } else {
            P_FLOOR
        };
        Prim {
            rho,
            vx,
            vy,
            vz,
            p,
            bx: u.bx,
            by: u.by,
            bz: u.bz,
        }
    }

    #[inline]
    fn from_cons(u: Cons, gamma: f64) -> Prim {
        Self::from_cons_gm1(u, gamma - 1.0)
    }

    #[cfg(test)]
    #[inline]
    fn swap_xy(self) -> Prim {
        Prim {
            rho: self.rho,
            vx: self.vy,
            vy: self.vx,
            vz: self.vz,
            p: self.p,
            bx: self.by,
            by: self.bx,
            bz: self.bz,
        }
    }

    #[inline]
    fn sound_speed(self, gamma: f64) -> f64 {
        (gamma * self.p.max(P_FLOOR) / self.rho.max(RHO_FLOOR)).sqrt()
    }

    /// Fast magnetosonic wave speed along the x-axis.
    #[inline]
    fn fast_speed_x(self, gamma: f64) -> f64 {
        let inv_rho = 1.0 / self.rho.max(RHO_FLOOR);
        let a2 = gamma * self.p.max(P_FLOOR) * inv_rho;
        let b2 = self.bx * self.bx + self.by * self.by + self.bz * self.bz;
        let va2 = b2 * inv_rho;
        let vax2 = (self.bx * self.bx) * inv_rho;
        let sum = a2 + va2;
        let disc = (sum * sum - 4.0 * a2 * vax2).max(0.0).sqrt();
        (0.5 * (sum + disc)).max(0.0).sqrt()
    }

    /// Fast magnetosonic wave speeds along both x and y axes, sharing `inv_rho`, `a2`, `b2`, and `sum`.
    #[inline]
    fn fast_speeds_xy(self, gamma: f64) -> (f64, f64) {
        let inv_rho = 1.0 / self.rho.max(RHO_FLOOR);
        let a2 = gamma * self.p.max(P_FLOOR) * inv_rho;
        let bx2 = self.bx * self.bx;
        let by2 = self.by * self.by;
        let b2 = bx2 + by2 + self.bz * self.bz;
        let va2 = b2 * inv_rho;
        let sum = a2 + va2;
        let sum2 = sum * sum;
        let four_a2_inv_rho = 4.0 * a2 * inv_rho;
        let disc_x = (sum2 - four_a2_inv_rho * bx2).max(0.0).sqrt();
        let disc_y = (sum2 - four_a2_inv_rho * by2).max(0.0).sqrt();
        (
            (0.5 * (sum + disc_x)).max(0.0).sqrt(),
            (0.5 * (sum + disc_y)).max(0.0).sqrt(),
        )
    }
}

/// Fused conserved state, physical x-flux, and total pressure `p + B^2/2` in one pass.
#[inline]
fn flux_and_cons_x(w: Prim, inv_gm1: f64) -> (Cons, Cons, f64) {
    let rho = w.rho.max(RHO_FLOOR);
    let p = w.p.max(P_FLOOR);
    let v2 = w.vx * w.vx + w.vy * w.vy + w.vz * w.vz;
    let b2 = w.bx * w.bx + w.by * w.by + w.bz * w.bz;
    let half_b2 = 0.5 * b2;
    let mx = rho * w.vx;
    let my = rho * w.vy;
    let mz = rho * w.vz;
    let e = p * inv_gm1 + 0.5 * rho * v2 + half_b2;
    let u = Cons {
        rho,
        mx,
        my,
        mz,
        e,
        bx: w.bx,
        by: w.by,
        bz: w.bz,
    };
    let pt = w.p + half_b2;
    let vb = w.vx * w.bx + w.vy * w.by + w.vz * w.bz;
    let f = Cons {
        rho: mx,
        mx: mx * w.vx + pt - w.bx * w.bx,
        my: my * w.vx - w.bx * w.by,
        mz: mz * w.vx - w.bx * w.bz,
        e: (e + pt) * w.vx - w.bx * vb,
        bx: 0.0,
        by: w.by * w.vx - w.bx * w.vy,
        bz: w.bz * w.vx - w.bx * w.vz,
    };
    (u, f, pt)
}

/// HLL flux from precomputed left/right conserved states, physical fluxes, and wave speeds.
#[inline]
fn riemann_hll_from_states(ul: Cons, ur: Cons, fl: Cons, fr: Cons, sl: f64, sr: f64) -> Cons {
    let denom = (sr - sl).max(1e-12);
    let inv = 1.0 / denom;
    let sl_sr = sl * sr;
    Cons {
        rho: (sr * fl.rho - sl * fr.rho + sl_sr * (ur.rho - ul.rho)) * inv,
        mx: (sr * fl.mx - sl * fr.mx + sl_sr * (ur.mx - ul.mx)) * inv,
        my: (sr * fl.my - sl * fr.my + sl_sr * (ur.my - ul.my)) * inv,
        mz: (sr * fl.mz - sl * fr.mz + sl_sr * (ur.mz - ul.mz)) * inv,
        e: (sr * fl.e - sl * fr.e + sl_sr * (ur.e - ul.e)) * inv,
        bx: 0.0,
        by: (sr * fl.by - sl * fr.by + sl_sr * (ur.by - ul.by)) * inv,
        bz: (sr * fl.bz - sl * fr.bz + sl_sr * (ur.bz - ul.bz)) * inv,
    }
}

/// HLL approximate Riemann flux in the x-direction.
fn riemann_hll_x(wl: Prim, wr: Prim, gamma: f64) -> Cons {
    let inv_gm1 = 1.0 / (gamma - 1.0);
    let cfl = wl.fast_speed_x(gamma);
    let cfr = wr.fast_speed_x(gamma);
    let sl = (wl.vx - cfl).min(wr.vx - cfr);
    let sr = (wl.vx + cfl).max(wr.vx + cfr);

    if sl >= 0.0 {
        return flux_and_cons_x(wl, inv_gm1).1;
    }
    if sr <= 0.0 {
        return flux_and_cons_x(wr, inv_gm1).1;
    }

    let (ul, fl, _) = flux_and_cons_x(wl, inv_gm1);
    let (ur, fr, _) = flux_and_cons_x(wr, inv_gm1);
    riemann_hll_from_states(ul, ur, fl, fr, sl, sr)
}

/// HLLD approximate Riemann flux in the x-direction (Miyoshi & Kusano 2005).
/// Resolves fast magnetosonic, Alfvén, and contact discontinuities with
/// automatic degeneracy fallback to HLL when denominators approach zero.
fn riemann_hlld_x(wl_in: Prim, wr_in: Prim, gamma: f64) -> Cons {
    let inv_gm1 = 1.0 / (gamma - 1.0);
    let bx = 0.5 * (wl_in.bx + wr_in.bx);
    let mut wl = wl_in;
    let mut wr = wr_in;
    wl.bx = bx;
    wr.bx = bx;

    let cfl = wl.fast_speed_x(gamma);
    let cfr = wr.fast_speed_x(gamma);
    let sl = (wl.vx - cfl).min(wr.vx - cfr);
    let sr = (wl.vx + cfl).max(wr.vx + cfr);

    if sl >= 0.0 {
        return flux_and_cons_x(wl, inv_gm1).1;
    }
    if sr <= 0.0 {
        return flux_and_cons_x(wr, inv_gm1).1;
    }

    let (ul, fl, ptl) = flux_and_cons_x(wl, inv_gm1);
    let (ur, fr, ptr) = flux_and_cons_x(wr, inv_gm1);

    let sl_m_vxl = sl - wl.vx;
    let sr_m_vxr = sr - wr.vx;
    let rho_sl = wl.rho * sl_m_vxl;
    let rho_sr = wr.rho * sr_m_vxr;
    let sm_denom = rho_sr - rho_sl;
    if sm_denom.abs() < 1e-12 || !sm_denom.is_finite() {
        return riemann_hll_from_states(ul, ur, fl, fr, sl, sr);
    }
    let inv_sm_denom = 1.0 / sm_denom;
    let sm = (rho_sr * wr.vx - rho_sl * wl.vx - ptr + ptl) * inv_sm_denom;
    let pt_star = (rho_sr * ptl - rho_sl * ptr + rho_sl * rho_sr * (wr.vx - wl.vx)) * inv_sm_denom;

    let dl = sl - sm;
    let dr = sr - sm;
    if dl.abs() < 1e-12 || dr.abs() < 1e-12 || !dl.is_finite() || !dr.is_finite() {
        return riemann_hll_from_states(ul, ur, fl, fr, sl, sr);
    }
    let rho_l_star = rho_sl / dl;
    let rho_r_star = rho_sr / dr;

    if !(rho_l_star > RHO_FLOOR && rho_r_star > RHO_FLOOR && pt_star.is_finite()) {
        return riemann_hll_from_states(ul, ur, fl, fr, sl, sr);
    }

    let bx2 = bx * bx;
    let denom_tol = 1e-10 * pt_star.abs().max(1.0);

    // Star states U_L* and U_R*
    let build_star = |w: Prim, u: Cons, pt: f64, s_k: f64, rho_star: f64| -> (Cons, f64, f64, f64, f64) {
        let s_m_vx = s_k - w.vx;
        let ds = s_k - sm;
        let denom = w.rho * s_m_vx * ds - bx2;
        let (vy_s, vz_s, by_s, bz_s) = if denom.abs() < denom_tol {
            (w.vy, w.vz, w.by, w.bz)
        } else {
            let inv_d = 1.0 / denom;
            let bx_sm_vx_inv = bx * (sm - w.vx) * inv_d;
            let vy_s = w.vy - w.by * bx_sm_vx_inv;
            let vz_s = w.vz - w.bz * bx_sm_vx_inv;
            let num_b_inv = (w.rho * s_m_vx * s_m_vx - bx2) * inv_d;
            let by_s = w.by * num_b_inv;
            let bz_s = w.bz * num_b_inv;
            (vy_s, vz_s, by_s, bz_s)
        };
        let vb = w.vx * bx + w.vy * w.by + w.vz * w.bz;
        let vb_s = sm * bx + vy_s * by_s + vz_s * bz_s;
        let e_s = (s_m_vx * u.e - pt * w.vx + pt_star * sm + bx * (vb - vb_s))
            / ds.abs().max(1e-12).copysign(ds);
        let u_s = Cons {
            rho: rho_star,
            mx: rho_star * sm,
            my: rho_star * vy_s,
            mz: rho_star * vz_s,
            e: e_s,
            bx,
            by: by_s,
            bz: bz_s,
        };
        (u_s, vy_s, vz_s, by_s, bz_s)
    };

    let (ul_s, vyl_s, vzl_s, byl_s, bzl_s) = build_star(wl, ul, ptl, sl, rho_l_star);
    let (ur_s, vyr_s, vzr_s, byr_s, bzr_s) = build_star(wr, ur, ptr, sr, rho_r_star);

    let sqrt_rho_l = rho_l_star.sqrt();
    let sqrt_rho_r = rho_r_star.sqrt();
    let abs_bx = bx.abs();
    let sl_star = sm - abs_bx / sqrt_rho_l;
    let sr_star = sm + abs_bx / sqrt_rho_r;

    if abs_bx < 1e-10 {
        // Pure hydro / transverse-B HLLC limit
        let flux = if sm >= 0.0 {
            fl.add_scaled(ul_s.sub(ul), sl)
        } else {
            fr.add_scaled(ur_s.sub(ur), sr)
        };
        return if flux.rho.is_finite() && flux.e.is_finite() {
            flux
        } else {
            riemann_hll_from_states(ul, ur, fl, fr, sl, sr)
        };
    }

    if sl_star >= 0.0 {
        return fl.add_scaled(ul_s.sub(ul), sl);
    }
    if sr_star <= 0.0 {
        return fr.add_scaled(ur_s.sub(ur), sr);
    }

    // Double-star states U_L** and U_R**
    let sign_bx = if bx >= 0.0 { 1.0 } else { -1.0 };
    let inv_sum_sqrt = 1.0 / (sqrt_rho_l + sqrt_rho_r);
    let sqrt_prod_sign = sqrt_rho_l * sqrt_rho_r * sign_bx;
    let vy_ss = (sqrt_rho_l * vyl_s + sqrt_rho_r * vyr_s + (byr_s - byl_s) * sign_bx) * inv_sum_sqrt;
    let vz_ss = (sqrt_rho_l * vzl_s + sqrt_rho_r * vzr_s + (bzr_s - bzl_s) * sign_bx) * inv_sum_sqrt;
    let by_ss = (sqrt_rho_l * byr_s + sqrt_rho_r * byl_s + sqrt_prod_sign * (vyr_s - vyl_s))
        * inv_sum_sqrt;
    let bz_ss = (sqrt_rho_l * bzr_s + sqrt_rho_r * bzl_s + sqrt_prod_sign * (vzr_s - vzl_s))
        * inv_sum_sqrt;

    let vb_ss = sm * bx + vy_ss * by_ss + vz_ss * bz_ss;

    let flux = if sm >= 0.0 {
        let vb_ls = sm * bx + vyl_s * byl_s + vzl_s * bzl_s;
        let e_lss = ul_s.e - sqrt_rho_l * (vb_ls - vb_ss) * sign_bx;
        let ul_ss = Cons {
            rho: rho_l_star,
            mx: rho_l_star * sm,
            my: rho_l_star * vy_ss,
            mz: rho_l_star * vz_ss,
            e: e_lss,
            bx,
            by: by_ss,
            bz: bz_ss,
        };
        fl.add_scaled(ul_s.sub(ul), sl)
            .add_scaled(ul_ss.sub(ul_s), sl_star)
    } else {
        let vb_rs = sm * bx + vyr_s * byr_s + vzr_s * bzr_s;
        let e_rss = ur_s.e + sqrt_rho_r * (vb_rs - vb_ss) * sign_bx;
        let ur_ss = Cons {
            rho: rho_r_star,
            mx: rho_r_star * sm,
            my: rho_r_star * vy_ss,
            mz: rho_r_star * vz_ss,
            e: e_rss,
            bx,
            by: by_ss,
            bz: bz_ss,
        };
        fr.add_scaled(ur_s.sub(ur), sr)
            .add_scaled(ur_ss.sub(ur_s), sr_star)
    };

    if flux.rho.is_finite() && flux.e.is_finite() {
        flux
    } else {
        riemann_hll_from_states(ul, ur, fl, fr, sl, sr)
    }
}

fn riemann_flux_x(wl: Prim, wr: Prim, gamma: f64, solver: RiemannSolverKind) -> Cons {
    match solver {
        RiemannSolverKind::Hll => riemann_hll_x(wl, wr, gamma),
        RiemannSolverKind::Hlld => riemann_hlld_x(wl, wr, gamma),
    }
}

fn limit_slope(dl: f64, dr: f64, limiter: SlopeLimiterKind) -> f64 {
    match limiter {
        SlopeLimiterKind::None => 0.0,
        SlopeLimiterKind::Minmod => {
            if dl * dr <= 0.0 {
                0.0
            } else if dl.abs() < dr.abs() {
                dl
            } else {
                dr
            }
        }
        SlopeLimiterKind::Mc => {
            if dl * dr <= 0.0 {
                0.0
            } else {
                let c = 0.5 * (dl + dr);
                let m = 2.0 * dl.abs().min(dr.abs());
                c.abs().min(m).copysign(c)
            }
        }
    }
}

fn slope_prim(wm: Prim, w0: Prim, wp: Prim, limiter: SlopeLimiterKind) -> Prim {
    Prim {
        rho: limit_slope(w0.rho - wm.rho, wp.rho - w0.rho, limiter),
        vx: limit_slope(w0.vx - wm.vx, wp.vx - w0.vx, limiter),
        vy: limit_slope(w0.vy - wm.vy, wp.vy - w0.vy, limiter),
        vz: limit_slope(w0.vz - wm.vz, wp.vz - w0.vz, limiter),
        p: limit_slope(w0.p - wm.p, wp.p - w0.p, limiter),
        bx: limit_slope(w0.bx - wm.bx, wp.bx - w0.bx, limiter),
        by: limit_slope(w0.by - wm.by, wp.by - w0.by, limiter),
        bz: limit_slope(w0.bz - wm.bz, wp.bz - w0.bz, limiter),
    }
}

fn reconstruct_face(w: Prim, slope: Prim, half_sign: f64) -> Prim {
    let rho = w.rho + half_sign * slope.rho;
    let p = w.p + half_sign * slope.p;
    if rho <= RHO_FLOOR || p <= P_FLOOR {
        return w;
    }
    Prim {
        rho,
        vx: w.vx + half_sign * slope.vx,
        vy: w.vy + half_sign * slope.vy,
        vz: w.vz + half_sign * slope.vz,
        p,
        bx: w.bx + half_sign * slope.bx,
        by: w.by + half_sign * slope.by,
        bz: w.bz + half_sign * slope.bz,
    }
}

/// Reusable per-sweep scratch buffers to eliminate per-sweep heap allocations
/// in 1D RK2 and 2D Strang-split sweeps.
struct SweepScratch {
    prims: Vec<Prim>,
    slopes: Vec<Prim>,
    fluxes: Vec<Cons>,
    next: Vec<Cons>,
}

impl SweepScratch {
    fn new(n: usize) -> Self {
        Self {
            prims: vec![Prim::default(); n],
            slopes: vec![Prim::default(); n],
            fluxes: vec![Cons::default(); n + 1],
            next: vec![Cons::default(); n],
        }
    }

    fn ensure_len(&mut self, n: usize) {
        if self.prims.len() != n {
            self.prims.resize(n, Prim::default());
            self.slopes.resize(n, Prim::default());
            self.fluxes.resize(n + 1, Cons::default());
            self.next.resize(n, Cons::default());
        }
    }
}

#[cfg(test)]
#[inline]
fn enforce_cons_floors(u: &mut Cons, gamma: f64) {
    enforce_cons_floors_with_eth(u, P_FLOOR / (gamma - 1.0));
}

/// Enforce finite density and internal-energy floors on a conserved MHD state
/// using a precomputed thermal floor `e_floor_th = P_FLOOR / (gamma - 1.0)`.
#[inline]
fn enforce_cons_floors_with_eth(u: &mut Cons, e_floor_th: f64) {
    if !u.rho.is_finite() || u.rho < RHO_FLOOR {
        u.rho = RHO_FLOOR;
    }
    if !u.mx.is_finite() {
        u.mx = 0.0;
    }
    if !u.my.is_finite() {
        u.my = 0.0;
    }
    if !u.mz.is_finite() {
        u.mz = 0.0;
    }
    if !u.bx.is_finite() {
        u.bx = 0.0;
    }
    if !u.by.is_finite() {
        u.by = 0.0;
    }
    if !u.bz.is_finite() {
        u.bz = 0.0;
    }
    let ke = 0.5 * (u.mx * u.mx + u.my * u.my + u.mz * u.mz) / u.rho;
    let me = 0.5 * (u.bx * u.bx + u.by * u.by + u.bz * u.bz);
    let e_min = e_floor_th + ke + me;
    if !u.e.is_finite() || u.e < e_min {
        u.e = e_min;
    }
}

/// Perform a 1D conservative finite-volume sweep on a slice of `n` cells with
/// either periodic or zero-gradient outflow boundaries, writing updated cells
/// into `scratch.next[..n]` and returning `(left_boundary_flux, right_boundary_flux)`.
#[allow(clippy::too_many_arguments)]
fn sweep_1d_into(
    cells: &[Cons],
    scratch: &mut SweepScratch,
    dx: f64,
    dt: f64,
    gamma: f64,
    solver: RiemannSolverKind,
    limiter: SlopeLimiterKind,
    periodic: bool,
) -> (Cons, Cons) {
    let n = cells.len();
    if n == 0 {
        return (Cons::default(), Cons::default());
    }
    scratch.ensure_len(n);

    let gm1 = gamma - 1.0;
    let e_floor_th = P_FLOOR / gm1;
    let prims = &mut scratch.prims[..n];
    for (p, &u) in prims.iter_mut().zip(cells.iter()) {
        *p = Prim::from_cons_gm1(u, gm1);
    }

    let slopes = &mut scratch.slopes[..n];
    if n == 1 {
        slopes[0] = slope_prim(prims[0], prims[0], prims[0], limiter);
    } else {
        let left0 = if periodic { prims[n - 1] } else { prims[0] };
        slopes[0] = slope_prim(left0, prims[0], prims[1], limiter);
        for i in 1..(n - 1) {
            slopes[i] = slope_prim(prims[i - 1], prims[i], prims[i + 1], limiter);
        }
        let right_last = if periodic { prims[0] } else { prims[n - 1] };
        slopes[n - 1] = slope_prim(prims[n - 2], prims[n - 1], right_last, limiter);
    }

    // Compute n + 1 interface fluxes F_{i - 1/2} for i = 0..=n
    let fluxes = &mut scratch.fluxes[..=n];
    let (wl0, wr0) = if periodic {
        (
            reconstruct_face(prims[n - 1], slopes[n - 1], 0.5),
            reconstruct_face(prims[0], slopes[0], -0.5),
        )
    } else {
        (prims[0], prims[0])
    };
    fluxes[0] = riemann_flux_x(wl0, wr0, gamma, solver);

    for i in 1..n {
        let wl = reconstruct_face(prims[i - 1], slopes[i - 1], 0.5);
        let wr = reconstruct_face(prims[i], slopes[i], -0.5);
        fluxes[i] = riemann_flux_x(wl, wr, gamma, solver);
    }

    // In periodic mode the right seam (i == n) is identical to the left seam (i == 0).
    if periodic {
        fluxes[n] = fluxes[0];
    } else {
        fluxes[n] = riemann_flux_x(prims[n - 1], prims[n - 1], gamma, solver);
    }

    let dtdx = dt / dx;
    let next = &mut scratch.next[..n];
    for i in 0..n {
        let df = fluxes[i + 1].sub(fluxes[i]);
        let mut u_new = cells[i].add_scaled(df, -dtdx);
        enforce_cons_floors_with_eth(&mut u_new, e_floor_th);
        next[i] = u_new;
    }

    (fluxes[0], fluxes[n])
}

/// Run a 1D shock-tube simulation (Sod or Brio-Wu) with RK2 time integration.
fn simulate_1d(cfg: &AthenaRunRequest) -> (Vec<Profile1DSample>, ConservationDiagnostics) {
    let n = cfg.nx;
    let dx = 1.0 / n as f64;
    let gamma = cfg.gamma;
    let periodic = false;

    let mut cells = Vec::with_capacity(n);
    for i in 0..n {
        let x = (i as f64 + 0.5) * dx;
        let left = x < 0.5;
        let w = match cfg.preset {
            AthenaProblemPreset::SodShockTube => {
                if left {
                    Prim {
                        rho: 1.0,
                        vx: 0.0,
                        vy: 0.0,
                        vz: 0.0,
                        p: 1.0,
                        bx: cfg.b0,
                        by: 0.0,
                        bz: 0.0,
                    }
                } else {
                    Prim {
                        rho: 0.125,
                        vx: 0.0,
                        vy: 0.0,
                        vz: 0.0,
                        p: 0.1,
                        bx: cfg.b0,
                        by: 0.0,
                        bz: 0.0,
                    }
                }
            }
            AthenaProblemPreset::BrioWuMhd => {
                if left {
                    Prim {
                        rho: 1.0,
                        vx: 0.0,
                        vy: 0.0,
                        vz: 0.0,
                        p: 1.0,
                        bx: cfg.b0,
                        by: 1.0,
                        bz: 0.0,
                    }
                } else {
                    Prim {
                        rho: 0.125,
                        vx: 0.0,
                        vy: 0.0,
                        vz: 0.0,
                        p: 0.1,
                        bx: cfg.b0,
                        by: -1.0,
                        bz: 0.0,
                    }
                }
            }
            _ => unreachable!("1D solver only called for 1D presets"),
        };
        cells.push(w.to_cons(gamma));
    }

    let sum_conserved = |grid: &[Cons]| -> (f64, f64, f64) {
        let mut m = 0.0;
        let mut px = 0.0;
        let mut e = 0.0;
        for u in grid {
            m += u.rho * dx;
            px += u.mx * dx;
            e += u.e * dx;
        }
        (m, px, e)
    };

    let (init_mass, init_px, init_energy) = sum_conserved(&cells);
    let mut net_bdy_mass = 0.0;
    let mut net_bdy_px = 0.0;
    let mut net_bdy_energy = 0.0;

    let mut t = 0.0;
    let mut steps = 0;
    let mut last_dt = 0.0;
    let mut scratch = SweepScratch::new(n);
    let mut stage1 = vec![Cons::default(); n];

    while t < cfg.t_end && steps < cfg.max_steps {
        let mut max_speed = 1e-6_f64;
        for &u in &cells {
            let w = Prim::from_cons(u, gamma);
            let s = w.vx.abs() + w.fast_speed_x(gamma);
            if s.is_finite() && s > max_speed {
                max_speed = s;
            }
        }
        let mut dt = cfg.cfl * dx / max_speed;
        if t + dt > cfg.t_end {
            dt = cfg.t_end - t;
        }
        if dt <= 0.0 {
            break;
        }

        // RK2 (Heun) conservative update using reusable scratch buffers
        let (fl1, fr1) = sweep_1d_into(
            &cells,
            &mut scratch,
            dx,
            dt,
            gamma,
            cfg.riemann_solver,
            cfg.slope_limiter,
            periodic,
        );
        stage1.copy_from_slice(&scratch.next[..n]);
        let (fl2, fr2) = sweep_1d_into(
            &stage1,
            &mut scratch,
            dx,
            dt,
            gamma,
            cfg.riemann_solver,
            cfg.slope_limiter,
            periodic,
        );
        for (cell, &s2) in cells.iter_mut().zip(scratch.next[..n].iter()) {
            *cell = cell.average(s2);
        }

        // Track exact boundary flux integrals for conservation verification
        net_bdy_mass += 0.5 * dt * ((fl1.rho - fr1.rho) + (fl2.rho - fr2.rho));
        net_bdy_px += 0.5 * dt * ((fl1.mx - fr1.mx) + (fl2.mx - fr2.mx));
        net_bdy_energy += 0.5 * dt * ((fl1.e - fr1.e) + (fl2.e - fr2.e));

        t += dt;
        last_dt = dt;
        steps += 1;
    }

    let (final_mass, final_px, final_energy) = sum_conserved(&cells);
    let expected_mass = init_mass + net_bdy_mass;
    let expected_px = init_px + net_bdy_px;
    let expected_energy = init_energy + net_bdy_energy;

    let mass_rel_error = (final_mass - expected_mass).abs() / init_mass.abs().max(1e-12);
    let momentum_x_abs_error = (final_px - expected_px).abs();
    let energy_rel_error = (final_energy - expected_energy).abs() / init_energy.abs().max(1e-12);

    let mut thermal_energy = 0.0;
    let mut kinetic_energy = 0.0;
    let mut magnetic_energy = 0.0;
    let mut peak_density = 0.0_f64;
    let mut min_density = f64::INFINITY;
    let mut peak_mach = 0.0_f64;
    let mut min_beta = f64::INFINITY;

    let mut profile = Vec::with_capacity(n);
    for (i, &u) in cells.iter().enumerate() {
        let x = (i as f64 + 0.5) * dx;
        let w = Prim::from_cons(u, gamma);
        let v2 = w.vx * w.vx + w.vy * w.vy + w.vz * w.vz;
        let b2 = w.bx * w.bx + w.by * w.by + w.bz * w.bz;
        let cs = w.sound_speed(gamma).max(1e-12);
        let mach = v2.sqrt() / cs;
        let beta = if b2 > 1e-14 { 2.0 * w.p / b2 } else { 1e6 };

        thermal_energy += (w.p / (gamma - 1.0)) * dx;
        kinetic_energy += 0.5 * w.rho * v2 * dx;
        magnetic_energy += 0.5 * b2 * dx;
        peak_density = peak_density.max(w.rho);
        min_density = min_density.min(w.rho);
        peak_mach = peak_mach.max(mach);
        if b2 > 1e-14 {
            min_beta = min_beta.min(beta);
        }

        profile.push(Profile1DSample {
            x,
            rho: w.rho,
            vx: w.vx,
            vy: w.vy,
            pressure: w.p,
            bx: w.bx,
            by: w.by,
            mach,
            plasma_beta: beta.min(1e6),
        });
    }

    let diag = ConservationDiagnostics {
        initial_mass: init_mass,
        final_mass,
        mass_rel_error,
        initial_momentum_x: init_px,
        final_momentum_x: final_px,
        momentum_x_abs_error,
        initial_total_energy: init_energy,
        final_total_energy: final_energy,
        energy_rel_error,
        thermal_energy,
        kinetic_energy,
        magnetic_energy,
        max_div_b: 0.0, // Exact in 1D since Bx is spatially uniform
        peak_density,
        min_density: if min_density.is_finite() { min_density } else { 0.0 },
        peak_mach,
        min_plasma_beta: if min_beta.is_finite() { min_beta } else { 1e6 },
        steps_taken: steps,
        time_reached: t,
        last_dt,
        boundary_condition: "outflow".to_string(),
        reached_t_end: (cfg.t_end - t).abs() <= 1e-9,
    };

    (profile, diag)
}

/// Reusable flux buffers for Dedner GLM divergence cleaning in 2D MHD simulations.
struct GlmScratch {
    f_bx: Vec<f64>,
    f_psi_x: Vec<f64>,
    f_by: Vec<f64>,
    f_psi_y: Vec<f64>,
}

impl GlmScratch {
    fn new(n: usize) -> Self {
        Self {
            f_bx: vec![0.0_f64; n],
            f_psi_x: vec![0.0_f64; n],
            f_by: vec![0.0_f64; n],
            f_psi_y: vec![0.0_f64; n],
        }
    }
}

/// Dedner et al. (2002) hyperbolic/parabolic GLM divergence-cleaning operator on a
/// periodic 2D grid. Transports `div(B)` errors at speed `ch` via the exact linear
/// Riemann fluxes for `(Bx, By, psi)` and applies exponential parabolic damping to `psi`.
#[allow(clippy::too_many_arguments)]
fn glm_clean_div_b_2d(
    grid: &mut [Cons],
    psi: &mut [f64],
    scratch: &mut GlmScratch,
    nx: usize,
    ny: usize,
    dx: f64,
    dy: f64,
    dt: f64,
    ch: f64,
    gamma: f64,
) {
    if !(ch.is_finite() && ch > 1.0e-12 && dt > 0.0) || nx == 0 || ny == 0 {
        return;
    }
    let has_field = grid
        .iter()
        .any(|u| u.bx.abs() > 1.0e-15 || u.by.abs() > 1.0e-15)
        || psi.iter().any(|&p| p.abs() > 1.0e-15);
    if !has_field {
        return;
    }

    let half_ch = 0.5 * ch;
    let half_ch2 = 0.5 * ch * ch;

    let grid_ref: &[Cons] = grid;
    let psi_ref: &[f64] = psi;

    // Pass 1: parallel row-wise X and Y GLM Riemann fluxes without inner-loop modulo
    scratch
        .f_bx
        .par_chunks_mut(nx)
        .zip(scratch.f_psi_x.par_chunks_mut(nx))
        .zip(scratch.f_by.par_chunks_mut(nx))
        .zip(scratch.f_psi_y.par_chunks_mut(nx))
        .enumerate()
        .for_each(|(j, (((f_bx_row, f_psi_x_row), f_by_row), f_psi_y_row))| {
            let jp = if j + 1 == ny { 0 } else { j + 1 };
            let row_g = &grid_ref[j * nx..(j + 1) * nx];
            let row_g_t = &grid_ref[jp * nx..(jp + 1) * nx];
            let row_p = &psi_ref[j * nx..(j + 1) * nx];
            let row_p_t = &psi_ref[jp * nx..(jp + 1) * nx];

            let last = nx - 1;
            for i in 0..last {
                let bx_l = row_g[i].bx;
                let bx_r = row_g[i + 1].bx;
                let psi_l = row_p[i];
                let psi_r = row_p[i + 1];
                f_bx_row[i] = 0.5 * (psi_l + psi_r) - half_ch * (bx_r - bx_l);
                f_psi_x_row[i] = half_ch2 * (bx_l + bx_r) - half_ch * (psi_r - psi_l);
            }
            {
                let bx_l = row_g[last].bx;
                let bx_r = row_g[0].bx;
                let psi_l = row_p[last];
                let psi_r = row_p[0];
                f_bx_row[last] = 0.5 * (psi_l + psi_r) - half_ch * (bx_r - bx_l);
                f_psi_x_row[last] = half_ch2 * (bx_l + bx_r) - half_ch * (psi_r - psi_l);
            }

            for i in 0..nx {
                let by_b = row_g[i].by;
                let by_t = row_g_t[i].by;
                let psi_b = row_p[i];
                let psi_t = row_p_t[i];
                f_by_row[i] = 0.5 * (psi_b + psi_t) - half_ch * (by_t - by_b);
                f_psi_y_row[i] = half_ch2 * (by_b + by_t) - half_ch * (psi_t - psi_b);
            }
        });

    let dtdx = dt / dx;
    let dtdy = dt / dy;
    let e_floor_th = P_FLOOR / (gamma - 1.0);
    // Dedner parabolic damping factor: exp(-alpha_p * ch * dt / min(dx, dy))
    let damp = (-0.2 * ch * dt / dx.min(dy)).exp();

    let f_bx_ref: &[f64] = &scratch.f_bx;
    let f_psi_x_ref: &[f64] = &scratch.f_psi_x;
    let f_by_ref: &[f64] = &scratch.f_by;
    let f_psi_y_ref: &[f64] = &scratch.f_psi_y;

    // Pass 2: parallel row-wise conservative (Bx, By, E, psi) update without inner-loop modulo
    grid.par_chunks_mut(nx)
        .zip(psi.par_chunks_mut(nx))
        .enumerate()
        .for_each(|(j, (row_g, row_p))| {
            let jm = if j == 0 { ny - 1 } else { j - 1 };
            let fbx_row = &f_bx_ref[j * nx..(j + 1) * nx];
            let fpx_row = &f_psi_x_ref[j * nx..(j + 1) * nx];
            let fby_row = &f_by_ref[j * nx..(j + 1) * nx];
            let fby_b = &f_by_ref[jm * nx..(jm + 1) * nx];
            let fpy_row = &f_psi_y_ref[j * nx..(j + 1) * nx];
            let fpy_b = &f_psi_y_ref[jm * nx..(jm + 1) * nx];

            let mut update_cell = |i: usize, im: usize| {
                let cell = &mut row_g[i];
                let me_old = 0.5 * (cell.bx * cell.bx + cell.by * cell.by + cell.bz * cell.bz);
                cell.bx -= dtdx * (fbx_row[i] - fbx_row[im]);
                cell.by -= dtdy * (fby_row[i] - fby_b[i]);
                let me_new = 0.5 * (cell.bx * cell.bx + cell.by * cell.by + cell.bz * cell.bz);
                // Extended GLM (Dedner et al. 2002 Eq. 38): update total energy by the
                // magnetic-energy change so divergence cleaning preserves thermal pressure
                // instead of spuriously heating/cooling gas or tripping the energy floor.
                cell.e += me_new - me_old;

                let psi_next = row_p[i]
                    - dtdx * (fpx_row[i] - fpx_row[im])
                    - dtdy * (fpy_row[i] - fpy_b[i]);
                row_p[i] = if psi_next.is_finite() {
                    psi_next * damp
                } else {
                    0.0
                };
                enforce_cons_floors_with_eth(cell, e_floor_th);
            };

            update_cell(0, nx - 1);
            for i in 1..nx {
                update_cell(i, i - 1);
            }
        });
}

/// Run a 2D finite-volume simulation (Sedov-Taylor blast or Kelvin-Helmholtz)
/// using Strang dimensional splitting (X-Y / Y-X alternation) with SSP-RK2 sweeps,
/// Dedner GLM `div(B)` cleaning, and periodic boundaries.
fn simulate_2d(
    cfg: &AthenaRunRequest,
) -> (Vec<Profile1DSample>, Grid2DSnapshot, ConservationDiagnostics) {
    let nx = cfg.nx;
    let ny = cfg.ny;
    let gamma = cfg.gamma;
    let (x_min, x_max, y_min, y_max) = match cfg.preset {
        AthenaProblemPreset::SedovTaylorBlast => (-0.5, 0.5, -0.5, 0.5),
        _ => (0.0, 1.0, 0.0, 1.0),
    };
    let dx = (x_max - x_min) / nx as f64;
    let dy = (y_max - y_min) / ny as f64;
    let dv = dx * dy;
    let periodic = true;

    let mut grid = vec![Cons::default(); nx * ny];
    match cfg.preset {
        AthenaProblemPreset::SedovTaylorBlast => {
            let r0 = (2.2 * dx.max(dy)).max(0.045);
            let e_blast = cfg.perturbation.max(0.1);
            // Gaussian energy deposit normalized so integral equals e_blast
            let mut weights = vec![0.0_f64; nx * ny];
            let mut w_sum = 0.0;
            for j in 0..ny {
                let y = y_min + (j as f64 + 0.5) * dy;
                for i in 0..nx {
                    let x = x_min + (i as f64 + 0.5) * dx;
                    let r2 = x * x + y * y;
                    let w = (-r2 / (r0 * r0)).exp();
                    weights[j * nx + i] = w;
                    w_sum += w * dv;
                }
            }
            for j in 0..ny {
                for i in 0..nx {
                    let idx = j * nx + i;
                    let e_th_local = e_blast * weights[idx] / w_sum.max(1e-12);
                    let p_local = 1e-3 + (gamma - 1.0) * e_th_local;
                    let prim = Prim {
                        rho: 1.0,
                        vx: 0.0,
                        vy: 0.0,
                        vz: 0.0,
                        p: p_local,
                        bx: cfg.b0,
                        by: 0.0,
                        bz: 0.0,
                    };
                    grid[idx] = prim.to_cons(gamma);
                }
            }
        }
        AthenaProblemPreset::KelvinHelmholtz => {
            let amp = cfg.perturbation.max(0.005);
            let smooth = 0.025;
            let sigma = 0.05;
            for j in 0..ny {
                let y = y_min + (j as f64 + 0.5) * dy;
                // Smooth double shear layer centered at y = 0.25 and y = 0.75
                let s1 = 0.5 * (1.0 + ((y - 0.25) / smooth).tanh());
                let s2 = 0.5 * (1.0 + ((0.75 - y) / smooth).tanh());
                let strip = s1 * s2; // ~1 inside [0.25, 0.75], ~0 outside
                let rho = 1.0 + 1.0 * strip;
                let vx = -0.5 + 1.0 * strip;
                let env = (-((y - 0.25) / sigma).powi(2)).exp()
                    + (-((y - 0.75) / sigma).powi(2)).exp();
                for i in 0..nx {
                    let x = x_min + (i as f64 + 0.5) * dx;
                    let vy = amp * (2.0 * std::f64::consts::PI * 2.0 * x).sin() * env;
                    let prim = Prim {
                        rho,
                        vx,
                        vy,
                        vz: 0.0,
                        p: 2.5,
                        bx: cfg.b0,
                        by: 0.0,
                        bz: 0.0,
                    };
                    grid[j * nx + i] = prim.to_cons(gamma);
                }
            }
        }
        _ => unreachable!("2D solver only called for 2D presets"),
    }

    let sum_2d = |g: &[Cons]| -> (f64, f64, f64) {
        let mut m = 0.0;
        let mut px = 0.0;
        let mut e = 0.0;
        for u in g {
            m += u.rho * dv;
            px += u.mx * dv;
            e += u.e * dv;
        }
        (m, px, e)
    };

    let (init_mass, init_px, init_energy) = sum_2d(&grid);
    let mut psi = vec![0.0_f64; nx * ny];
    let mut t = 0.0;
    let mut steps = 0;
    let mut last_dt = 0.0;
    let mut transposed = vec![Cons::default(); nx * ny];
    let mut glm_scratch = GlmScratch::new(nx * ny);
    let riemann_solver = cfg.riemann_solver;
    let slope_limiter = cfg.slope_limiter;

    // Hoist per-band sweep scratch buffers outside the timestep loop so zero heap
    // allocations occur during the up-to-2000-step 2D MHD integration.
    let n_workers = rayon::current_num_threads().max(1);
    let x_band_rows = ny.div_ceil(n_workers).max(1);
    let x_bands = ny.div_ceil(x_band_rows);
    let mut x_scratches: Vec<(SweepScratch, Vec<Cons>)> = (0..x_bands)
        .map(|_| (SweepScratch::new(nx), vec![Cons::default(); nx]))
        .collect();
    let y_band_cols = nx.div_ceil(n_workers).max(1);
    let y_bands = nx.div_ceil(y_band_cols);
    let mut y_scratches: Vec<(SweepScratch, Vec<Cons>)> = (0..y_bands)
        .map(|_| (SweepScratch::new(ny), vec![Cons::default(); ny]))
        .collect();

    let sweep_x_all =
        |g: &mut [Cons], scratches: &mut [(SweepScratch, Vec<Cons>)], dt_step: f64| {
            g.par_chunks_mut(x_band_rows * nx)
                .zip(scratches.par_iter_mut())
                .for_each(|(band, (scratch, stage1))| {
                    for row in band.chunks_mut(nx) {
                        sweep_1d_into(
                            row,
                            scratch,
                            dx,
                            dt_step,
                            gamma,
                            riemann_solver,
                            slope_limiter,
                            periodic,
                        );
                        stage1.copy_from_slice(&scratch.next[..nx]);
                        sweep_1d_into(
                            stage1,
                            scratch,
                            dx,
                            dt_step,
                            gamma,
                            riemann_solver,
                            slope_limiter,
                            periodic,
                        );
                        for (cell, &s2) in row.iter_mut().zip(scratch.next[..nx].iter()) {
                            *cell = cell.average(s2);
                        }
                    }
                });
        };

    let sweep_y_all = |g: &mut [Cons],
                       trans: &mut [Cons],
                       scratches: &mut [(SweepScratch, Vec<Cons>)],
                       dt_step: f64| {
        let g_ref: &[Cons] = g;
        trans
            .par_chunks_mut(y_band_cols * ny)
            .zip(scratches.par_iter_mut())
            .enumerate()
            .for_each(|(band_idx, (band, (scratch, stage1)))| {
                let i_base = band_idx * y_band_cols;
                for (local_i, col) in band.chunks_mut(ny).enumerate() {
                    let i = i_base + local_i;
                    for j in 0..ny {
                        col[j] = g_ref[j * nx + i].swap_xy();
                    }
                    sweep_1d_into(
                        col,
                        scratch,
                        dy,
                        dt_step,
                        gamma,
                        riemann_solver,
                        slope_limiter,
                        periodic,
                    );
                    stage1.copy_from_slice(&scratch.next[..ny]);
                    sweep_1d_into(
                        stage1,
                        scratch,
                        dy,
                        dt_step,
                        gamma,
                        riemann_solver,
                        slope_limiter,
                        periodic,
                    );
                    for (cell, &s2) in col.iter_mut().zip(scratch.next[..ny].iter()) {
                        *cell = cell.average(s2);
                    }
                }
            });
        let trans_ref: &[Cons] = trans;
        g.par_chunks_mut(nx).enumerate().for_each(|(j, row)| {
            for (i, cell) in row.iter_mut().enumerate() {
                *cell = trans_ref[i * ny + j].swap_xy();
            }
        });
    };

    let gm1 = gamma - 1.0;
    let inv_gm1 = 1.0 / gm1;
    let inv_dx = 1.0 / dx;
    let inv_dy = 1.0 / dy;
    let inv_rate_sum = 1.0 / (inv_dx + inv_dy);

    while t < cfg.t_end && steps < cfg.max_steps {
        let max_rate = grid
            .par_iter()
            .map(|&u| {
                let w = Prim::from_cons_gm1(u, gm1);
                let (cfx, cfy) = w.fast_speeds_xy(gamma);
                let rate = (w.vx.abs() + cfx) * inv_dx + (w.vy.abs() + cfy) * inv_dy;
                if rate.is_finite() { rate } else { 1e-6_f64 }
            })
            .reduce(|| 1e-6_f64, f64::max);
        let mut dt = cfg.cfl / max_rate;
        if t + dt > cfg.t_end {
            dt = cfg.t_end - t;
        }
        if dt <= 0.0 {
            break;
        }

        // Strang-alternating dimensional split with SSP-RK2 directional sweeps
        if steps % 2 == 0 {
            sweep_x_all(&mut grid, &mut x_scratches, dt);
            sweep_y_all(&mut grid, &mut transposed, &mut y_scratches, dt);
        } else {
            sweep_y_all(&mut grid, &mut transposed, &mut y_scratches, dt);
            sweep_x_all(&mut grid, &mut x_scratches, dt);
        }

        // Dedner GLM hyperbolic/parabolic div(B) cleaning with CFL-safe wave speed ch
        // computed from the unclipped maximum characteristic rate so ch stays bounded
        // when the final timestep is clipped to t_end - t.
        let ch = max_rate * inv_rate_sum;
        glm_clean_div_b_2d(
            &mut grid,
            &mut psi,
            &mut glm_scratch,
            nx,
            ny,
            dx,
            dy,
            dt,
            ch,
            gamma,
        );

        t += dt;
        last_dt = dt;
        steps += 1;
    }

    let (final_mass, final_px, final_energy) = sum_2d(&grid);
    let mass_rel_error = (final_mass - init_mass).abs() / init_mass.abs().max(1e-12);
    let momentum_x_abs_error = (final_px - init_px).abs();
    let energy_rel_error = (final_energy - init_energy).abs() / init_energy.abs().max(1e-12);

    let mut thermal_energy = 0.0;
    let mut kinetic_energy = 0.0;
    let mut magnetic_energy = 0.0;
    let mut peak_density = 0.0_f64;
    let mut min_density = f64::INFINITY;
    let mut peak_mach = 0.0_f64;
    let mut min_beta = f64::INFINITY;
    let mut max_div_b = 0.0_f64;

    let mut rho_2d = Vec::with_capacity(nx * ny);
    let mut p_2d = Vec::with_capacity(nx * ny);
    let mut speed_2d = Vec::with_capacity(nx * ny);
    let mut bmag_2d = Vec::with_capacity(nx * ny);
    let inv_2dx = 0.5 * inv_dx;
    let inv_2dy = 0.5 * inv_dy;

    for j in 0..ny {
        let jp = if j + 1 == ny { 0 } else { j + 1 };
        let jm = if j == 0 { ny - 1 } else { j - 1 };
        let row_j = j * nx;
        let row_jp = jp * nx;
        let row_jm = jm * nx;
        for i in 0..nx {
            let u = grid[row_j + i];
            let w = Prim::from_cons_gm1(u, gm1);
            let v2 = w.vx * w.vx + w.vy * w.vy + w.vz * w.vz;
            let speed = v2.sqrt();
            let b2 = w.bx * w.bx + w.by * w.by + w.bz * w.bz;
            let cs = w.sound_speed(gamma).max(1e-12);
            let mach = speed / cs;
            let beta = if b2 > 1e-14 { 2.0 * w.p / b2 } else { 1e6 };

            thermal_energy += (w.p * inv_gm1) * dv;
            kinetic_energy += 0.5 * w.rho * v2 * dv;
            magnetic_energy += 0.5 * b2 * dv;
            peak_density = peak_density.max(w.rho);
            min_density = min_density.min(w.rho);
            peak_mach = peak_mach.max(mach);
            if b2 > 1e-14 {
                min_beta = min_beta.min(beta);
            }

            // Centered finite-difference div(B) diagnostic
            let ip = if i + 1 == nx { 0 } else { i + 1 };
            let im = if i == 0 { nx - 1 } else { i - 1 };
            let div_b = ((grid[row_j + ip].bx - grid[row_j + im].bx) * inv_2dx
                + (grid[row_jp + i].by - grid[row_jm + i].by) * inv_2dy)
                .abs();
            if div_b.is_finite() {
                max_div_b = max_div_b.max(div_b);
            }

            rho_2d.push(w.rho);
            p_2d.push(w.p);
            speed_2d.push(speed);
            bmag_2d.push(b2.sqrt());
        }
    }

    // Extract mid-plane 1D slice along y = mid for profile inspection
    let j_mid = ny / 2;
    let mut profile_1d = Vec::with_capacity(nx);
    for i in 0..nx {
        let x = x_min + (i as f64 + 0.5) * dx;
        let w = Prim::from_cons(grid[j_mid * nx + i], gamma);
        let v2 = w.vx * w.vx + w.vy * w.vy + w.vz * w.vz;
        let b2 = w.bx * w.bx + w.by * w.by + w.bz * w.bz;
        let cs = w.sound_speed(gamma).max(1e-12);
        profile_1d.push(Profile1DSample {
            x,
            rho: w.rho,
            vx: w.vx,
            vy: w.vy,
            pressure: w.p,
            bx: w.bx,
            by: w.by,
            mach: v2.sqrt() / cs,
            plasma_beta: if b2 > 1e-14 { (2.0 * w.p / b2).min(1e6) } else { 1e6 },
        });
    }

    let snapshot = Grid2DSnapshot {
        nx,
        ny,
        x_min,
        x_max,
        y_min,
        y_max,
        rho: rho_2d,
        pressure: p_2d,
        speed: speed_2d,
        b_mag: bmag_2d,
    };

    let diag = ConservationDiagnostics {
        initial_mass: init_mass,
        final_mass,
        mass_rel_error,
        initial_momentum_x: init_px,
        final_momentum_x: final_px,
        momentum_x_abs_error,
        initial_total_energy: init_energy,
        final_total_energy: final_energy,
        energy_rel_error,
        thermal_energy,
        kinetic_energy,
        magnetic_energy,
        max_div_b,
        peak_density,
        min_density: if min_density.is_finite() { min_density } else { 0.0 },
        peak_mach,
        min_plasma_beta: if min_beta.is_finite() { min_beta } else { 1e6 },
        steps_taken: steps,
        time_reached: t,
        last_dt,
        boundary_condition: "periodic".to_string(),
        reached_t_end: (cfg.t_end - t).abs() <= 1e-9,
    };

    (profile_1d, snapshot, diag)
}

/// Generate a canonical, sanitized Athena++ `athinput` parameter file (Stone+20).
pub fn generate_athinput(cfg: &AthenaRunRequest) -> String {
    let run_id = sanitize_identifier(&cfg.run_name, cfg.preset.id());
    let dim = cfg.preset.dimensions();
    let (x1min, x1max, x2min, x2max, bc) = match cfg.preset {
        AthenaProblemPreset::SedovTaylorBlast => (-0.5, 0.5, -0.5, 0.5, "periodic"),
        AthenaProblemPreset::KelvinHelmholtz => (0.0, 1.0, 0.0, 1.0, "periodic"),
        _ => (0.0, 1.0, -0.5, 0.5, "outflow"),
    };
    let pgen = match cfg.preset {
        AthenaProblemPreset::SodShockTube | AthenaProblemPreset::BrioWuMhd => "shock_tube",
        AthenaProblemPreset::SedovTaylorBlast => "blast",
        AthenaProblemPreset::KelvinHelmholtz => "kh",
    };
    let flux_flag = cfg.riemann_solver.as_str();
    let xorder = match cfg.slope_limiter {
        SlopeLimiterKind::None => 1,
        SlopeLimiterKind::Minmod | SlopeLimiterKind::Mc => 2,
    };
    let mhd_flag = if cfg.b0.abs() > 0.0 || cfg.preset == AthenaProblemPreset::BrioWuMhd {
        "-b "
    } else {
        ""
    };

    format!(
        "# Athena++ Input Deck generated by HaloSight Grid MHD Studio\n\
         # Reference: Stone et al. (2020), ApJS, 249, 4\n\
         # Configure: python configure.py --prob {pgen} {mhd_flag}--flux {flux_flag}\n\n\
         <comment>\n\
         problem   = {label}\n\
         reference = Stone et al. (2020), ApJS, 249, 4\n\n\
         <job>\n\
         problem_id = {run_id}\n\n\
         <output1>\n\
         file_type  = tab\n\
         variable   = prim\n\
         dt         = {dt_out:.4}\n\n\
         <time>\n\
         cfl_number = {cfl:.3}\n\
         nlim       = {nlim}\n\
         tlim       = {t_end:.4}\n\
         integrator = vl2\n\
         xorder     = {xorder}\n\n\
         <mesh>\n\
         nx1        = {nx}\n\
         x1min      = {x1min:.3}\n\
         x1max      = {x1max:.3}\n\
         ix1_bc     = {bc}\n\
         ox1_bc     = {bc}\n\n\
         nx2        = {ny}\n\
         x2min      = {x2min:.3}\n\
         x2max      = {x2max:.3}\n\
         ix2_bc     = {bc}\n\
         ox2_bc     = {bc}\n\n\
         nx3        = 1\n\
         x3min      = -0.500\n\
         x3max      = 0.500\n\
         ix3_bc     = periodic\n\
         ox3_bc     = periodic\n\n\
         <hydro>\n\
         gamma      = {gamma:.5}\n\n\
         <problem>\n\
         preset     = {preset_id}\n\
         dimensions = {dim}\n\
         b0         = {b0:.4}\n\
         amp        = {amp:.4}\n",
        pgen = pgen,
        mhd_flag = mhd_flag,
        flux_flag = flux_flag,
        label = cfg.preset.label(),
        run_id = run_id,
        dt_out = (cfg.t_end / 10.0).max(0.005),
        cfl = cfg.cfl,
        nlim = cfg.max_steps,
        t_end = cfg.t_end,
        xorder = xorder,
        nx = cfg.nx,
        x1min = x1min,
        x1max = x1max,
        bc = bc,
        ny = if dim == 1 { 1 } else { cfg.ny },
        x2min = x2min,
        x2max = x2max,
        gamma = cfg.gamma,
        preset_id = cfg.preset.id(),
        dim = dim,
        b0 = cfg.b0,
        amp = cfg.perturbation,
    )
}

/// Generate a canonical, sanitized PLUTO `pluto.ini` parameter file (Mignone+07).
pub fn generate_pluto_ini(cfg: &AthenaRunRequest) -> String {
    let run_id = sanitize_identifier(&cfg.run_name, cfg.preset.id());
    let dim = cfg.preset.dimensions();
    let (x1min, x1max, x2min, x2max, bc) = match cfg.preset {
        AthenaProblemPreset::SedovTaylorBlast => (-0.5, 0.5, -0.5, 0.5, "periodic"),
        AthenaProblemPreset::KelvinHelmholtz => (0.0, 1.0, 0.0, 1.0, "periodic"),
        _ => (0.0, 1.0, 0.0, 1.0, "outflow"),
    };
    let solver_name = match cfg.riemann_solver {
        RiemannSolverKind::Hll => "hll",
        RiemannSolverKind::Hlld => "hlld",
    };

    format!(
        "# PLUTO 4.4 Input Deck generated by HaloSight Grid MHD Studio\n\
         # Reference: Mignone et al. (2007), ApJS, 170, 228\n\
         # Run ID: {run_id}\n\n\
         [Grid]\n\
         X1-grid    1    {x1min:.3}    {nx}    u    {x1max:.3}\n\
         X2-grid    1    {x2min:.3}    {ny}    u    {x2max:.3}\n\
         X3-grid    1    0.000    1    u    1.000\n\n\
         [Time]\n\
         CFL              {cfl:.3}\n\
         CFL_max_var      1.1\n\
         tstop            {t_end:.4}\n\
         first_dt         1.e-4\n\n\
         [Solver]\n\
         Solver           {solver}\n\n\
         [Boundary]\n\
         X1-beg           {bc}\n\
         X1-end           {bc}\n\
         X2-beg           {bc}\n\
         X2-end           {bc}\n\
         X3-beg           periodic\n\
         X3-end           periodic\n\n\
         [Static Grid Output]\n\
         uservar          0\n\
         dbl              {dt_out:.4}   -1   single_file\n\
         vtk              {dt_out:.4}   -1   single_file\n\
         log              10\n\n\
         [Parameters]\n\
         GAMMA            {gamma:.5}\n\
         B0_FIELD         {b0:.4}\n\
         PERTURBATION     {amp:.4}\n\
         PRESET_ID        {preset_id}\n",
        run_id = run_id,
        x1min = x1min,
        nx = cfg.nx,
        x1max = x1max,
        x2min = x2min,
        ny = if dim == 1 { 1 } else { cfg.ny },
        x2max = x2max,
        cfl = cfg.cfl,
        t_end = cfg.t_end,
        solver = solver_name,
        bc = bc,
        dt_out = (cfg.t_end / 10.0).max(0.005),
        gamma = cfg.gamma,
        b0 = cfg.b0,
        amp = cfg.perturbation,
        preset_id = cfg.preset.id(),
    )
}

/// Run the full Athena++ / PLUTO Grid MHD Studio simulation.
pub fn run_athena_studio(req: &AthenaRunRequest) -> Result<AthenaRunResponse, String> {
    let cfg = validate_and_clamp_request(req)?;
    let dim = cfg.preset.dimensions();

    let (profile_1d, grid_2d, diagnostics) = if dim == 1 {
        let (prof, diag) = simulate_1d(&cfg);
        (prof, None, diag)
    } else {
        let (prof, snap, diag) = simulate_2d(&cfg);
        (prof, Some(snap), diag)
    };

    let athinput = generate_athinput(&cfg);
    let pluto_ini = generate_pluto_ini(&cfg);

    Ok(AthenaRunResponse {
        toolkit_id: "athena".to_string(),
        engine_mode: format!(
            "Native Rust FV-MHD ({}, {})",
            cfg.riemann_solver.as_str().to_uppercase(),
            cfg.slope_limiter.as_str().to_uppercase()
        ),
        preset: cfg.preset,
        preset_label: cfg.preset.label().to_string(),
        dimensions: dim,
        config: cfg,
        diagnostics,
        profile_1d,
        grid_2d,
        athinput,
        pluto_ini,
        bibtex: ATHENA_PLUTO_BIBTEX.to_string(),
    })
}

/// Sanitize a Python package version token (no filesystem paths or control chars).
fn sanitize_py_version(raw: &str) -> Option<String> {
    let clean: String = raw
        .trim()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+' | '_'))
        .take(48)
        .collect();
    if clean.is_empty() || clean.contains('/') || clean.contains('\\') {
        None
    } else {
        Some(clean)
    }
}

/// Resolve candidate Athena++ executable names (`ATHENA_EXE` override first, then PATH names).
pub fn resolve_athena_exe_candidates() -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(exe) = std::env::var("ATHENA_EXE") {
        let trimmed = exe.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
    }
    out.push("athena".to_string());
    out.push("athena++".to_string());
    out
}

/// Resolve candidate PLUTO executable names (`PLUTO_EXE` override first, then PATH name).
pub fn resolve_pluto_exe_candidates() -> Vec<String> {
    let mut out = Vec::new();
    if let Ok(exe) = std::env::var("PLUTO_EXE") {
        let trimmed = exe.trim();
        if !trimmed.is_empty() {
            out.push(trimmed.to_string());
        }
    }
    out.push("pluto".to_string());
    out
}

/// Resolve and verify an external Athena++/PLUTO executable candidate against the filesystem and `PATH`,
/// rejecting missing paths, directories, and non-executable files.
pub fn resolve_verified_external_binary(candidate: &str) -> Option<std::path::PathBuf> {
    crate::subprocess_probe::probe_external_binary_with_env(
        Some(candidate),
        std::env::var_os("PATH").as_deref(),
        &[],
    )
}

/// Run a read-only external binary probe with a strict timeout, killing and
/// reaping the child process if it exceeds `timeout`. Requires zero exit status.
fn probe_binary_version(program: &str, args: &[&str], timeout: Duration) -> (bool, Option<String>) {
    if timeout.is_zero() {
        return (false, None);
    }
    let mut cmd = Command::new(program);
    cmd.args(args);
    let Ok(output) =
        crate::subprocess_probe::run_bounded_command_timeout(&mut cmd, timeout, 4096, 4096)
    else {
        return (false, None);
    };
    if !output.status.success() {
        return (false, None);
    }
    let mut out = String::from_utf8_lossy(&output.stdout).into_owned();
    if out.trim().is_empty() {
        out = String::from_utf8_lossy(&output.stderr).into_owned();
    }
    let version = sanitize_version_token(&out);
    (true, version)
}

fn probe_python_modules_version(
    python_bin: &str,
    isolate_managed: bool,
    modules: &[&str],
    timeout: Duration,
) -> HashMap<String, (bool, Option<String>)> {
    let mut results = HashMap::new();
    if timeout.is_zero() || python_bin.trim().is_empty() || modules.is_empty() {
        return results;
    }
    const PROBE_PY: &str = r#"
import importlib.metadata as m, importlib.util as u, json, sys
out = {}
for mod in sys.argv[1:]:
    try:
        spec = u.find_spec(mod)
    except Exception:
        spec = None
    if spec is None:
        out[mod] = [False, None]
        continue
    ver = None
    for dist in (mod, mod.replace("_", "-"), mod.lower()):
        try:
            ver = m.version(dist)
            if ver:
                break
        except Exception:
            pass
    out[mod] = [True, ver]
print(json.dumps(out))
"#;
    let mut cmd = Command::new(python_bin);
    if isolate_managed {
        cmd.arg("-I");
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
    cmd.arg("-c").arg(PROBE_PY).args(modules);
    let Ok(output) =
        crate::subprocess_probe::run_bounded_command_timeout(&mut cmd, timeout, 8192, 4096)
    else {
        return results;
    };
    if !output.status.success() {
        return results;
    }
    let Ok(parsed) = serde_json::from_slice::<HashMap<String, (bool, Option<String>)>>(&output.stdout)
    else {
        return results;
    };
    for (mod_name, (ok, raw_ver)) in parsed {
        let ver = if ok {
            raw_ver.as_deref().and_then(sanitize_py_version)
        } else {
            None
        };
        results.insert(mod_name, (ok, ver));
    }
    results
}

#[derive(Debug, Clone)]
struct CachedBridgeStatus {
    captured_at: Instant,
    cache_key: String,
    status: AthenaPlutoBridgeStatus,
}

static BRIDGE_STATUS_CACHE: OnceLock<Mutex<Option<CachedBridgeStatus>>> = OnceLock::new();

fn detect_athena_pluto_bridge_inner(
    athena_candidates: &[String],
    pluto_candidates: &[String],
    default_python: Option<&str>,
    yt_python: Option<&str>,
    yt_env_group: Option<&str>,
) -> AthenaPlutoBridgeStatus {
    let probe_start = Instant::now();
    let probe_with_budget = |program: &str, args: &[&str]| -> (bool, Option<String>) {
        let remaining = PROBE_TOTAL_BUDGET.saturating_sub(probe_start.elapsed());
        let budget = remaining.min(PROBE_TIMEOUT);
        probe_binary_version(program, args, budget)
    };

    let (mut athena_ok, mut athena_ver) = (false, None);
    for prog in athena_candidates {
        let Some(resolved) = crate::subprocess_probe::probe_external_binary_with_env(
            Some(prog),
            std::env::var_os("PATH").as_deref(),
            &[],
        ) else {
            continue;
        };
        let (ok, ver) = probe_with_budget(&resolved.to_string_lossy(), &["-v"]);
        if ok {
            athena_ok = true;
            athena_ver = ver;
            break;
        }
    }

    let (mut pluto_ok, mut pluto_ver) = (false, None);
    for prog in pluto_candidates {
        let Some(resolved) = crate::subprocess_probe::probe_external_binary_with_env(
            Some(prog),
            std::env::var_os("PATH").as_deref(),
            &[],
        ) else {
            continue;
        };
        let (ok, ver) = probe_with_budget(&resolved.to_string_lossy(), &["-v"]);
        if ok {
            pluto_ok = true;
            pluto_ver = ver;
            break;
        }
    }

    let default_py = default_python.unwrap_or("python3");
    let remaining = PROBE_TOTAL_BUDGET.saturating_sub(probe_start.elapsed());
    let mut py_mods = if yt_env_group.is_none() && yt_python.is_none_or(|yp| yp == default_py) {
        probe_python_modules_version(
            default_py,
            false,
            &["athena_read", "pyPLUTO", "yt"],
            remaining.min(PROBE_TIMEOUT),
        )
    } else {
        probe_python_modules_version(
            default_py,
            false,
            &["athena_read", "pyPLUTO"],
            remaining.min(PROBE_TIMEOUT),
        )
    };

    if yt_env_group.is_some() || yt_python.is_some_and(|yp| yp != default_py) {
        if let Some(yp) = yt_python.or(default_python) {
            let rem_yt = PROBE_TOTAL_BUDGET.saturating_sub(probe_start.elapsed());
            let yt_map = probe_python_modules_version(
                yp,
                yt_env_group.is_some(),
                &["yt"],
                rem_yt.min(PROBE_TIMEOUT),
            );
            if let Some(entry) = yt_map.get("yt") {
                py_mods.insert("yt".to_string(), entry.clone());
            }
        }
    }

    let (athena_read_ok, athena_read_ver) = py_mods
        .get("athena_read")
        .cloned()
        .unwrap_or((false, None));
    let (pypluto_ok, pypluto_ver) = py_mods.get("pyPLUTO").cloned().unwrap_or((false, None));
    let (yt_ok, yt_ver) = py_mods.get("yt").cloned().unwrap_or((false, None));
    let reported_yt_group = if yt_ok {
        yt_env_group.map(ToString::to_string)
    } else {
        None
    };

    AthenaPlutoBridgeStatus {
        toolkit_id: "athena".to_string(),
        native_engine: "cgs-core::athena_toolkit (Rust FV-MHD)".to_string(),
        native_available: true,
        athena_available: athena_ok,
        athena_version: athena_ver,
        pluto_available: pluto_ok,
        pluto_version: pluto_ver,
        athena_read_available: athena_read_ok,
        athena_read_version: athena_read_ver,
        pypluto_available: pypluto_ok,
        pypluto_version: pypluto_ver,
        yt_available: yt_ok,
        yt_version: yt_ver,
        yt_env_group: reported_yt_group,
        external_bridge_ready: athena_ok || pluto_ok || athena_read_ok || pypluto_ok,
        install_hint: "Install managed 'cgm' env for yt (.athdf post-processing), or install Athena++ (vis/python/athena_read.py) / PLUTO locally and set ATHENA_EXE / PLUTO_EXE.".to_string(),
    }
}

/// Cached (60s TTL), bounded-timeout (<= 3s total) probe for local Athena++ / PLUTO binaries
/// and Python readers (`athena_read`, `pyPLUTO`, and `yt` in the managed `cgm` env when installed).
/// Never exposes raw host filesystem paths or `sys.executable`.
pub fn detect_athena_pluto_bridge_with_python(
    default_python: Option<&str>,
    yt_python: Option<&str>,
    yt_env_group: Option<&str>,
    refresh: bool,
) -> AthenaPlutoBridgeStatus {
    let athena_candidates = resolve_athena_exe_candidates();
    let pluto_candidates = resolve_pluto_exe_candidates();
    let path_env = std::env::var("PATH").unwrap_or_default();
    let cache_key = format!(
        "{}|{}|{}|{}|{}|{}",
        athena_candidates.join(","),
        pluto_candidates.join(","),
        default_python.unwrap_or(""),
        yt_python.unwrap_or(""),
        yt_env_group.unwrap_or(""),
        path_env
    );

    let cache = BRIDGE_STATUS_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some(ref cached) = *guard {
                if cached.cache_key == cache_key && cached.captured_at.elapsed() < BRIDGE_CACHE_TTL
                {
                    return cached.status.clone();
                }
            }
        }
    }

    let status = detect_athena_pluto_bridge_inner(
        &athena_candidates,
        &pluto_candidates,
        default_python,
        yt_python,
        yt_env_group,
    );

    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedBridgeStatus {
            captured_at: Instant::now(),
            cache_key,
            status: status.clone(),
        });
    }
    status
}

/// Cached (60s TTL), bounded-timeout (<= 3s total) probe for local Athena++ and PLUTO binaries.
/// Never exposes raw host filesystem paths or `sys.executable`.
pub fn detect_athena_pluto_bridge() -> AthenaPlutoBridgeStatus {
    let fallback_py = std::env::var("CGS_PYTHON")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    detect_athena_pluto_bridge_with_python(fallback_py.as_deref(), None, None, false)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sod_shock_tube_conserves_mass_momentum_energy_and_captures_shock() {
        let req = AthenaRunRequest::from_preset(AthenaProblemPreset::SodShockTube);
        let resp = run_athena_studio(&req).expect("Sod shock tube should succeed");
        assert_eq!(resp.dimensions, 1);
        assert_eq!(resp.profile_1d.len(), 200);
        assert!(resp.grid_2d.is_none());
        assert!(resp.diagnostics.reached_t_end);
        assert!(
            resp.diagnostics.mass_rel_error < 1e-10,
            "mass conservation error too large: {}",
            resp.diagnostics.mass_rel_error
        );
        assert!(
            resp.diagnostics.energy_rel_error < 1e-10,
            "energy conservation error too large: {}",
            resp.diagnostics.energy_rel_error
        );
        assert!(
            resp.diagnostics.momentum_x_abs_error < 1e-10,
            "momentum conservation error too large: {}",
            resp.diagnostics.momentum_x_abs_error
        );
        // Shock wave should propagate right of x = 0.5 into undisturbed right state
        let mid_idx = resp.profile_1d.len() * 65 / 100;
        let far_right = resp.profile_1d.last().unwrap();
        assert!(
            resp.profile_1d[mid_idx].rho > 0.25,
            "expected post-shock density plateau near x=0.65, got {}",
            resp.profile_1d[mid_idx].rho
        );
        assert!((far_right.rho - 0.125).abs() < 1e-3);
        assert!(resp.diagnostics.peak_mach > 0.8);
    }

    #[test]
    fn brio_wu_mhd_preserves_div_b_and_conservation_with_hlld() {
        let req = AthenaRunRequest::from_preset(AthenaProblemPreset::BrioWuMhd);
        let resp = run_athena_studio(&req).expect("Brio-Wu MHD should succeed");
        assert_eq!(resp.dimensions, 1);
        assert!(resp.diagnostics.reached_t_end);
        assert!(resp.diagnostics.mass_rel_error < 1e-10);
        assert!(resp.diagnostics.energy_rel_error < 1e-10);
        assert_eq!(resp.diagnostics.max_div_b, 0.0);
        assert!(resp.diagnostics.magnetic_energy > 0.1);
        // All Bx values must remain strictly equal to 0.75
        for s in &resp.profile_1d {
            assert!((s.bx - 0.75).abs() < 1e-12);
            assert!(s.rho.is_finite() && s.rho > 0.0);
            assert!(s.pressure.is_finite() && s.pressure > 0.0);
        }
        // Compound wave + transverse By reversal should be present
        let min_by = resp
            .profile_1d
            .iter()
            .map(|s| s.by)
            .fold(f64::INFINITY, f64::min);
        let max_by = resp
            .profile_1d
            .iter()
            .map(|s| s.by)
            .fold(f64::NEG_INFINITY, f64::max);
        assert!(min_by < -0.8 && max_by > 0.8);
    }

    #[test]
    fn sedov_taylor_2d_blast_conserves_energy_and_forms_expanding_shell() {
        let req = AthenaRunRequest::from_preset(AthenaProblemPreset::SedovTaylorBlast);
        let resp = run_athena_studio(&req).expect("Sedov-Taylor 2D blast should succeed");
        assert_eq!(resp.dimensions, 2);
        let snap = resp.grid_2d.as_ref().expect("2D snapshot expected");
        assert_eq!(snap.rho.len(), snap.nx * snap.ny);
        assert!(resp.diagnostics.mass_rel_error < 1e-10);
        assert!(resp.diagnostics.energy_rel_error < 1e-10);
        // Expanding blast shell compresses gas above ambient rho = 1.0 and evacuates core
        assert!(
            resp.diagnostics.peak_density > 1.5,
            "expected shock shell compression, got {}",
            resp.diagnostics.peak_density
        );
        assert!(
            resp.diagnostics.min_density < 0.8,
            "expected evacuated blast core, got {}",
            resp.diagnostics.min_density
        );
    }

    #[test]
    fn kelvin_helmholtz_2d_conserves_mass_and_energy_and_grows_vorticity() {
        let req = AthenaRunRequest::from_preset(AthenaProblemPreset::KelvinHelmholtz);
        let resp = run_athena_studio(&req).expect("unmodified default Kelvin-Helmholtz 2D should succeed");
        assert_eq!(resp.dimensions, 2);
        assert!(
            resp.diagnostics.reached_t_end,
            "default KelvinHelmholtz preset must reach t_end={} within max_steps={} (reached t={})",
            resp.config.t_end,
            resp.config.max_steps,
            resp.diagnostics.time_reached
        );
        assert!(resp.diagnostics.mass_rel_error < 1e-10);
        assert!(resp.diagnostics.energy_rel_error < 1e-10);
        assert!(resp.diagnostics.kinetic_energy > 0.1);
        assert!(resp.diagnostics.thermal_energy > 1.0);
    }

    #[test]
    fn perturbation_clamping_matches_exported_decks_in_2d_presets() {
        let mut sedov_req = AthenaRunRequest::from_preset(AthenaProblemPreset::SedovTaylorBlast);
        sedov_req.perturbation = 0.0;
        let sedov_resp = run_athena_studio(&sedov_req).expect("clamped Sedov-Taylor should succeed");
        assert!(
            (sedov_resp.config.perturbation - 0.1).abs() < 1e-12,
            "expected Sedov perturbation clamped to 0.1, got {}",
            sedov_resp.config.perturbation
        );
        assert!(sedov_resp.athinput.contains("amp        = 0.1000"));
        assert!(sedov_resp.pluto_ini.contains("PERTURBATION     0.1000"));

        let mut kh_req = AthenaRunRequest::from_preset(AthenaProblemPreset::KelvinHelmholtz);
        kh_req.perturbation = 0.0;
        kh_req.max_steps = 50;
        let kh_resp = run_athena_studio(&kh_req).expect("clamped KH should succeed");
        assert!(
            (kh_resp.config.perturbation - 0.005).abs() < 1e-12,
            "expected KH perturbation clamped to 0.005, got {}",
            kh_resp.config.perturbation
        );
        assert!(kh_resp.athinput.contains("amp        = 0.0050"));
        assert!(kh_resp.pluto_ini.contains("PERTURBATION     0.0050"));
    }

    #[cfg(unix)]
    #[test]
    fn binary_probe_rejects_nonzero_exit_with_digits_and_accepts_exe_override() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!("athena-probe-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        std::fs::create_dir_all(&dir).unwrap();

        let fail_script = dir.join("fake_athena_fail.sh");
        std::fs::write(&fail_script, "#!/bin/sh\necho \"Error 42: invalid flag -v\" >&2\nexit 1\n").unwrap();
        std::fs::set_permissions(&fail_script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let (ok_fail, ver_fail) = probe_binary_version(
            fail_script.to_str().unwrap(),
            &["-v"],
            Duration::from_secs(2),
        );
        assert!(!ok_fail, "non-zero exit with digits in stderr must not report available");
        assert!(ver_fail.is_none());

        let ok_script = dir.join("fake_athena_ok.sh");
        std::fs::write(&ok_script, "#!/bin/sh\necho \"Athena++ version 24.0\"\nexit 0\n").unwrap();
        std::fs::set_permissions(&ok_script, std::fs::Permissions::from_mode(0o755)).unwrap();

        let (ok_good, ver_good) = probe_binary_version(
            ok_script.to_str().unwrap(),
            &["-v"],
            Duration::from_secs(2),
        );
        assert!(ok_good);
        assert_eq!(ver_good.as_deref(), Some("24.0"));

        let status = detect_athena_pluto_bridge_inner(
            &[ok_script.to_string_lossy().into_owned()],
            &[fail_script.to_string_lossy().into_owned()],
            None,
            None,
            None,
        );
        assert!(status.athena_available);
        assert_eq!(status.athena_version.as_deref(), Some("24.0"));
        assert!(!status.pluto_available);
        assert!(status.pluto_version.is_none());
        assert!(status.external_bridge_ready);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rejects_nan_and_infinity_inputs() {
        let mut req = AthenaRunRequest::from_preset(AthenaProblemPreset::SodShockTube);
        req.gamma = f64::NAN;
        assert!(run_athena_studio(&req).is_err());

        req.gamma = 1.4;
        req.cfl = f64::INFINITY;
        assert!(run_athena_studio(&req).is_err());

        req.cfl = 0.4;
        req.t_end = f64::NEG_INFINITY;
        assert!(run_athena_studio(&req).is_err());

        req.t_end = 0.2;
        req.b0 = f64::NAN;
        assert!(run_athena_studio(&req).is_err());
    }

    #[test]
    fn sanitizes_identifiers_and_exports_valid_decks_and_bibtex() {
        let mut req = AthenaRunRequest::from_preset(AthenaProblemPreset::BrioWuMhd);
        req.run_name = "my_run; rm -rf / && $(evil)\n<job>".to_string();
        req.nx = 99999; // should clamp to MAX_NX_1D
        req.max_steps = 50;
        let resp = run_athena_studio(&req).expect("clamped run should succeed");
        assert_eq!(resp.config.nx, MAX_NX_1D);
        assert_eq!(resp.config.run_name, "my_runrm-rfeviljob");
        assert!(resp.athinput.contains("problem_id = my_runrm-rfeviljob"));
        assert!(!resp.athinput.contains("rm -rf"));
        assert!(resp.pluto_ini.contains("[Grid]"));
        assert!(resp.pluto_ini.contains("Solver           hlld"));
        assert!(resp.bibtex.contains("Stone2020AthenaPP"));
        assert!(resp.bibtex.contains("Mignone2007PLUTO"));
    }

    #[test]
    fn hlld_produces_distinct_and_sharper_results_than_hll() {
        // Direct interface check: subsonic/transonic Brio-Wu jump must not fall back to HLL
        let wl = Prim {
            rho: 1.0,
            vx: 0.0,
            vy: 0.0,
            vz: 0.0,
            p: 1.0,
            bx: 0.75,
            by: 1.0,
            bz: 0.0,
        };
        let wr = Prim {
            rho: 0.125,
            vx: 0.0,
            vy: 0.0,
            vz: 0.0,
            p: 0.1,
            bx: 0.75,
            by: -1.0,
            bz: 0.0,
        };
        let f_hll = riemann_hll_x(wl, wr, 2.0);
        let f_hlld = riemann_hlld_x(wl, wr, 2.0);
        assert!(f_hlld.rho.is_finite() && f_hlld.e.is_finite());
        assert!(
            (f_hlld.rho - f_hll.rho).abs() > 1e-3 || (f_hlld.by - f_hll.by).abs() > 1e-3,
            "HLLD flux unexpectedly matched HLL (silent fallback): hlld={f_hlld:?}, hll={f_hll:?}"
        );

        // Full Brio-Wu MHD run comparison: HLLD vs HLL must produce distinct solutions
        let mut req_hlld = AthenaRunRequest::from_preset(AthenaProblemPreset::BrioWuMhd);
        req_hlld.riemann_solver = RiemannSolverKind::Hlld;
        req_hlld.nx = 160;
        let mut req_hll = req_hlld.clone();
        req_hll.riemann_solver = RiemannSolverKind::Hll;

        let resp_hlld = run_athena_studio(&req_hlld).expect("Brio-Wu HLLD should succeed");
        let resp_hll = run_athena_studio(&req_hll).expect("Brio-Wu HLL should succeed");
        assert!(resp_hlld.diagnostics.mass_rel_error < 1e-10);
        assert!(resp_hlld.diagnostics.energy_rel_error < 1e-10);

        let max_rho_diff = resp_hlld
            .profile_1d
            .iter()
            .zip(resp_hll.profile_1d.iter())
            .map(|(a, b)| (a.rho - b.rho).abs())
            .fold(0.0_f64, f64::max);
        let max_by_diff = resp_hlld
            .profile_1d
            .iter()
            .zip(resp_hll.profile_1d.iter())
            .map(|(a, b)| (a.by - b.by).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_rho_diff > 1e-2 && max_by_diff > 1e-2,
            "HLLD and HLL Brio-Wu profiles should differ meaningfully (max_rho_diff={max_rho_diff}, max_by_diff={max_by_diff})"
        );

        // Full Sod shock tube comparison: HLLD (HLLC limit) resolves contact discontinuity sharper than HLL
        let mut sod_hlld = AthenaRunRequest::from_preset(AthenaProblemPreset::SodShockTube);
        sod_hlld.riemann_solver = RiemannSolverKind::Hlld;
        sod_hlld.slope_limiter = SlopeLimiterKind::None; // First-order isolates Riemann solver diffusivity
        sod_hlld.nx = 160;
        let mut sod_hll = sod_hlld.clone();
        sod_hll.riemann_solver = RiemannSolverKind::Hll;

        let r_sod_hlld = run_athena_studio(&sod_hlld).expect("Sod HLLD should succeed");
        let r_sod_hll = run_athena_studio(&sod_hll).expect("Sod HLL should succeed");
        // Contact discontinuity sits near x in [0.60, 0.78] at t = 0.2
        let max_contact_grad = |profile: &[Profile1DSample]| -> f64 {
            profile
                .windows(2)
                .filter(|w| w[0].x >= 0.60 && w[1].x <= 0.78)
                .map(|w| (w[1].rho - w[0].rho).abs())
                .fold(0.0_f64, f64::max)
        };
        let grad_hlld = max_contact_grad(&r_sod_hlld.profile_1d);
        let grad_hll = max_contact_grad(&r_sod_hll.profile_1d);
        assert!(
            grad_hlld > grad_hll,
            "expected HLLD contact gradient ({grad_hlld}) to be sharper than HLL ({grad_hll})"
        );
    }

    #[test]
    fn bridge_probe_is_safe_and_never_exposes_paths() {
        assert!(
            PROBE_TIMEOUT * 3 <= PROBE_TOTAL_BUDGET && PROBE_TOTAL_BUDGET <= Duration::from_secs(3),
            "worst-case 3-probe budget must stay <= 3s"
        );
        let status = detect_athena_pluto_bridge();
        assert_eq!(status.toolkit_id, "athena");
        assert!(status.native_available);
        if let Some(ref v) = status.athena_version {
            assert!(!v.contains('/'));
            assert!(!v.contains('\\'));
        }
        if let Some(ref v) = status.pluto_version {
            assert!(!v.contains('/'));
            assert!(!v.contains('\\'));
        }
    }

    #[test]
    fn sweep_1d_scratch_and_periodic_seam_parity() {
        // Reference naive sweep_1d (original per-call allocation & duplicate periodic seam)
        fn ref_sweep_1d(
            cells: &[Cons],
            dx: f64,
            dt: f64,
            gamma: f64,
            solver: RiemannSolverKind,
            limiter: SlopeLimiterKind,
            periodic: bool,
        ) -> (Vec<Cons>, Cons, Cons) {
            let n = cells.len();
            let prims: Vec<Prim> = cells.iter().map(|&u| Prim::from_cons(u, gamma)).collect();
            let get_prim = |idx: isize| -> Prim {
                if periodic {
                    let m = ((idx % n as isize) + n as isize) as usize % n;
                    prims[m]
                } else {
                    prims[idx.clamp(0, (n as isize) - 1) as usize]
                }
            };
            let mut slopes = vec![Prim::default(); n];
            for i in 0..n {
                let ii = i as isize;
                slopes[i] = slope_prim(get_prim(ii - 1), prims[i], get_prim(ii + 1), limiter);
            }
            let mut fluxes = vec![Cons::default(); n + 1];
            for i in 0..=n {
                let (wl, wr) = if i == 0 || i == n {
                    if periodic {
                        (
                            reconstruct_face(prims[n - 1], slopes[n - 1], 0.5),
                            reconstruct_face(prims[0], slopes[0], -0.5),
                        )
                    } else if i == 0 {
                        (prims[0], prims[0])
                    } else {
                        (prims[n - 1], prims[n - 1])
                    }
                } else {
                    (
                        reconstruct_face(prims[i - 1], slopes[i - 1], 0.5),
                        reconstruct_face(prims[i], slopes[i], -0.5),
                    )
                };
                fluxes[i] = riemann_flux_x(wl, wr, gamma, solver);
            }
            let dtdx = dt / dx;
            let mut next = Vec::with_capacity(n);
            for i in 0..n {
                let df = fluxes[i + 1].sub(fluxes[i]);
                let mut u_new = cells[i].add_scaled(df, -dtdx);
                enforce_cons_floors(&mut u_new, gamma);
                next.push(u_new);
            }
            (next, fluxes[0], fluxes[n])
        }

        let n = 48;
        let gamma = 5.0 / 3.0;
        let cells: Vec<Cons> = (0..n)
            .map(|i| {
                let x = (i as f64 + 0.5) / n as f64;
                Prim {
                    rho: 1.0 + 0.4 * (2.0 * std::f64::consts::PI * x).sin(),
                    vx: 0.3 * (4.0 * std::f64::consts::PI * x).cos(),
                    vy: -0.2 * (2.0 * std::f64::consts::PI * x).sin(),
                    vz: 0.05,
                    p: 1.5 + 0.3 * (2.0 * std::f64::consts::PI * x).cos(),
                    bx: 0.75,
                    by: 0.5 * (2.0 * std::f64::consts::PI * x).sin(),
                    bz: 0.1,
                }
                .to_cons(gamma)
            })
            .collect();

        let mut scratch = SweepScratch::new(1); // intentionally undersized to exercise ensure_len
        for &periodic in &[true, false] {
            for &solver in &[RiemannSolverKind::Hll, RiemannSolverKind::Hlld] {
                for &limiter in &[
                    SlopeLimiterKind::Mc,
                    SlopeLimiterKind::Minmod,
                    SlopeLimiterKind::None,
                ] {
                    let (ref_next, ref_fl, ref_fr) =
                        ref_sweep_1d(&cells, 1.0 / n as f64, 0.002, gamma, solver, limiter, periodic);
                    let (fl, fr) = sweep_1d_into(
                        &cells,
                        &mut scratch,
                        1.0 / n as f64,
                        0.002,
                        gamma,
                        solver,
                        limiter,
                        periodic,
                    );
                    assert_eq!(fl.rho.to_bits(), ref_fl.rho.to_bits());
                    assert_eq!(fr.rho.to_bits(), ref_fr.rho.to_bits());
                    assert_eq!(fl.e.to_bits(), ref_fl.e.to_bits());
                    assert_eq!(fr.e.to_bits(), ref_fr.e.to_bits());
                    for i in 0..n {
                        assert_eq!(scratch.next[i].rho.to_bits(), ref_next[i].rho.to_bits());
                        assert_eq!(scratch.next[i].mx.to_bits(), ref_next[i].mx.to_bits());
                        assert_eq!(scratch.next[i].my.to_bits(), ref_next[i].my.to_bits());
                        assert_eq!(scratch.next[i].e.to_bits(), ref_next[i].e.to_bits());
                        assert_eq!(scratch.next[i].by.to_bits(), ref_next[i].by.to_bits());
                    }
                }
            }
        }
    }

    #[test]
    fn enforce_cons_floors_clamps_negative_and_nonfinite_energy() {
        let gamma = 5.0 / 3.0;
        let mut u_neg = Cons {
            rho: 1.0,
            mx: 2.0,
            my: -1.0,
            mz: 0.0,
            e: -5.0,
            bx: 0.5,
            by: -0.5,
            bz: 0.0,
        };
        enforce_cons_floors(&mut u_neg, gamma);
        let ke = 0.5 * (4.0 + 1.0) / 1.0;
        let me = 0.5 * (0.25 + 0.25);
        let expected_e = P_FLOOR / (gamma - 1.0) + ke + me;
        assert!(u_neg.e.is_finite());
        assert!((u_neg.e - expected_e).abs() < 1e-14);

        let mut u_nan = Cons {
            rho: f64::NAN,
            mx: f64::INFINITY,
            my: 0.0,
            mz: 0.0,
            e: f64::NAN,
            bx: f64::NEG_INFINITY,
            by: 0.0,
            bz: 0.0,
        };
        enforce_cons_floors(&mut u_nan, gamma);
        assert_eq!(u_nan.rho, RHO_FLOOR);
        assert!(u_nan.e.is_finite() && u_nan.e >= P_FLOOR / (gamma - 1.0));
    }

    #[test]
    fn mhd_2d_rk2_and_glm_div_b_control_preserve_stability_and_conservation() {
        // 1. Direct GLM test: localized div(B) perturbation on a periodic 2D grid must decay
        let nx = 16;
        let ny = 16;
        let dx = 1.0 / nx as f64;
        let dy = 1.0 / ny as f64;
        let gamma = 5.0 / 3.0;
        let mut grid = vec![
            Prim {
                rho: 1.0,
                vx: 0.0,
                vy: 0.0,
                vz: 0.0,
                p: 1.0,
                bx: 0.0,
                by: 0.0,
                bz: 0.0,
            }
            .to_cons(gamma);
            nx * ny
        ];
        // Inject a localized Bx bump with nonzero div(B) at consistent thermal pressure p = 1.0
        grid[8 * nx + 8].bx = 0.5;
        grid[8 * nx + 8].e += 0.5 * 0.5 * 0.5;
        let mut psi = vec![0.0_f64; nx * ny];
        let measure_max_div_b = |g: &[Cons]| -> f64 {
            let mut m = 0.0_f64;
            for j in 0..ny {
                let jp = (j + 1) % ny;
                let jm = (j + ny - 1) % ny;
                for i in 0..nx {
                    let ip = (i + 1) % nx;
                    let im = (i + nx - 1) % nx;
                    let d = ((g[j * nx + ip].bx - g[j * nx + im].bx) / (2.0 * dx)
                        + (g[jp * nx + i].by - g[jm * nx + i].by) / (2.0 * dy))
                        .abs();
                    m = m.max(d);
                }
            }
            m
        };
        let div_b_init = measure_max_div_b(&grid);
        let ch = 2.0;
        let dt = 0.4 / (ch * (1.0 / dx + 1.0 / dy));
        let mut glm_scratch = GlmScratch::new(nx * ny);
        for _ in 0..40 {
            glm_clean_div_b_2d(
                &mut grid,
                &mut psi,
                &mut glm_scratch,
                nx,
                ny,
                dx,
                dy,
                dt,
                ch,
                gamma,
            );
        }
        let div_b_final = measure_max_div_b(&grid);
        assert!(
            div_b_final < 0.25 * div_b_init,
            "GLM cleaning should strongly damp div(B): init={div_b_init}, final={div_b_final}"
        );
        // Extended GLM energy update must preserve thermal pressure in every cell
        for (idx, &u) in grid.iter().enumerate() {
            let p = Prim::from_cons(u, gamma).p;
            assert!(
                (p - 1.0).abs() < 1e-12,
                "GLM cleaning corrupted thermal pressure at cell {idx}: p={p}"
            );
        }

        // 1b. Low-beta plasma (p = 1e-3, B = 1.0): cleaning must not drive thermal pressure
        //     negative or trip the internal-energy floor.
        let mut low_beta = vec![
            Prim {
                rho: 1.0,
                vx: 0.0,
                vy: 0.0,
                vz: 0.0,
                p: 1.0e-3,
                bx: 1.0,
                by: 0.0,
                bz: 0.0,
            }
            .to_cons(gamma);
            nx * ny
        ];
        low_beta[8 * nx + 8] = Prim {
            rho: 1.0,
            vx: 0.0,
            vy: 0.0,
            vz: 0.0,
            p: 1.0e-3,
            bx: 1.5,
            by: 0.0,
            bz: 0.0,
        }
        .to_cons(gamma);
        let mut psi_lb = vec![0.0_f64; nx * ny];
        for _ in 0..20 {
            glm_clean_div_b_2d(
                &mut low_beta,
                &mut psi_lb,
                &mut glm_scratch,
                nx,
                ny,
                dx,
                dy,
                dt,
                ch,
                gamma,
            );
        }
        for (idx, &u) in low_beta.iter().enumerate() {
            let p = Prim::from_cons(u, gamma).p;
            assert!(
                (p - 1.0e-3).abs() < 1e-12,
                "low-beta GLM cleaning corrupted thermal pressure at cell {idx}: p={p}"
            );
        }

        // 2. Magnetized 2D Kelvin-Helmholtz at max CFL (0.45) with MC limiter must stay
        //    stable, finite, and mass-conservative under SSP-RK2 + Extended GLM.
        let mut req = AthenaRunRequest::from_preset(AthenaProblemPreset::KelvinHelmholtz);
        req.nx = 32;
        req.ny = 32;
        req.b0 = 0.2;
        req.cfl = 0.45;
        req.t_end = 0.3;
        req.slope_limiter = SlopeLimiterKind::Mc;
        let resp = run_athena_studio(&req).expect("magnetized 2D KH should succeed");
        assert!(resp.diagnostics.mass_rel_error < 1e-10);
        // Extended GLM dissipates the unphysical divergent magnetic energy (small non-conservative
        // source -B . grad(psi)), keeping total energy drift tightly bounded while preserving thermal p.
        assert!(
            resp.diagnostics.energy_rel_error < 1e-3,
            "magnetized 2D KH energy drift too large: {}",
            resp.diagnostics.energy_rel_error
        );
        assert!(resp.diagnostics.min_density > 0.0 && resp.diagnostics.peak_density.is_finite());
        assert!(resp.diagnostics.max_div_b.is_finite());
    }

    #[test]
    fn glm_parallel_scratch_matches_naive_reference() {
        let nx = 17;
        let ny = 13;
        let dx = 1.0 / nx as f64;
        let dy = 1.0 / ny as f64;
        let gamma = 5.0 / 3.0;
        let ch = 1.75;
        let dt = 0.25 / (ch * (1.0 / dx + 1.0 / dy));

        let mut grid_fast = Vec::with_capacity(nx * ny);
        let mut psi_fast = Vec::with_capacity(nx * ny);
        for j in 0..ny {
            for i in 0..nx {
                let x = (i as f64 + 0.5) * dx;
                let y = (j as f64 + 0.5) * dy;
                let bx = 0.4 * (2.0 * std::f64::consts::PI * x).sin() + 0.1 * y;
                let by = -0.3 * (2.0 * std::f64::consts::PI * y).cos() + 0.05 * x;
                grid_fast.push(
                    Prim {
                        rho: 1.2,
                        vx: 0.1,
                        vy: -0.05,
                        vz: 0.0,
                        p: 1.5,
                        bx,
                        by,
                        bz: 0.02,
                    }
                    .to_cons(gamma),
                );
                psi_fast.push(0.2 * (2.0 * std::f64::consts::PI * (x + y)).cos());
            }
        }
        let mut grid_ref = grid_fast.clone();
        let mut psi_ref = psi_fast.clone();

        // Scalar modulo reference
        let n = nx * ny;
        let mut f_bx = vec![0.0; n];
        let mut f_px = vec![0.0; n];
        let mut f_by = vec![0.0; n];
        let mut f_py = vec![0.0; n];
        let inv_ch = 1.0 / ch;
        let ch2 = ch * ch;
        for j in 0..ny {
            let jp = (j + 1) % ny;
            for i in 0..nx {
                let ip = (i + 1) % nx;
                let idx = j * nx + i;
                let idx_r = j * nx + ip;
                let idx_t = jp * nx + i;
                f_bx[idx] = 0.5 * (psi_ref[idx] + psi_ref[idx_r])
                    - 0.5 * ch * (grid_ref[idx_r].bx - grid_ref[idx].bx);
                f_px[idx] = ch2
                    * (0.5 * (grid_ref[idx].bx + grid_ref[idx_r].bx)
                        - 0.5 * inv_ch * (psi_ref[idx_r] - psi_ref[idx]));
                f_by[idx] = 0.5 * (psi_ref[idx] + psi_ref[idx_t])
                    - 0.5 * ch * (grid_ref[idx_t].by - grid_ref[idx].by);
                f_py[idx] = ch2
                    * (0.5 * (grid_ref[idx].by + grid_ref[idx_t].by)
                        - 0.5 * inv_ch * (psi_ref[idx_t] - psi_ref[idx]));
            }
        }
        let dtdx = dt / dx;
        let dtdy = dt / dy;
        let damp = (-0.2 * ch * dt / dx.min(dy)).exp();
        for j in 0..ny {
            let jm = (j + ny - 1) % ny;
            for i in 0..nx {
                let im = (i + nx - 1) % nx;
                let idx = j * nx + i;
                let idx_l = j * nx + im;
                let idx_b = jm * nx + i;
                let me_old = 0.5
                    * (grid_ref[idx].bx * grid_ref[idx].bx
                        + grid_ref[idx].by * grid_ref[idx].by
                        + grid_ref[idx].bz * grid_ref[idx].bz);
                grid_ref[idx].bx -= dtdx * (f_bx[idx] - f_bx[idx_l]);
                grid_ref[idx].by -= dtdy * (f_by[idx] - f_by[idx_b]);
                let me_new = 0.5
                    * (grid_ref[idx].bx * grid_ref[idx].bx
                        + grid_ref[idx].by * grid_ref[idx].by
                        + grid_ref[idx].bz * grid_ref[idx].bz);
                grid_ref[idx].e += me_new - me_old;
                psi_ref[idx] = (psi_ref[idx]
                    - dtdx * (f_px[idx] - f_px[idx_l])
                    - dtdy * (f_py[idx] - f_py[idx_b]))
                    * damp;
                enforce_cons_floors(&mut grid_ref[idx], gamma);
            }
        }

        let mut scratch = GlmScratch::new(n);
        glm_clean_div_b_2d(
            &mut grid_fast,
            &mut psi_fast,
            &mut scratch,
            nx,
            ny,
            dx,
            dy,
            dt,
            ch,
            gamma,
        );

        for idx in 0..n {
            assert!((grid_fast[idx].bx - grid_ref[idx].bx).abs() < 1e-13);
            assert!((grid_fast[idx].by - grid_ref[idx].by).abs() < 1e-13);
            assert!((grid_fast[idx].e - grid_ref[idx].e).abs() < 1e-13);
            assert!((psi_fast[idx] - psi_ref[idx]).abs() < 1e-13);
        }
    }

    #[test]
    fn glm_wave_speed_does_not_diverge_on_tiny_clipped_final_timestep() {
        // Run 1 full step to find the natural timestep, then run to t_end = time_reached + 1e-12
        // so the final timestep is clipped to 1e-12. With ch computed from unclipped max_rate,
        // the solution must remain finite and continuous with the 1-step state (no 1/dt blow-up).
        let base_cfg = AthenaRunRequest {
            preset: AthenaProblemPreset::KelvinHelmholtz,
            nx: 24,
            ny: 24,
            gamma: 5.0 / 3.0,
            cfl: 0.4,
            t_end: 0.5,
            max_steps: 1,
            b0: 0.25,
            ..AthenaRunRequest::default()
        };
        let (_, _, one_step) = simulate_2d(&base_cfg);
        assert_eq!(one_step.steps_taken, 1);
        let tiny_tail_cfg = AthenaRunRequest {
            t_end: one_step.time_reached + 1.0e-12,
            max_steps: 5,
            ..base_cfg
        };
        let (_, _, clipped) = simulate_2d(&tiny_tail_cfg);
        assert!(clipped.energy_rel_error.is_finite());
        assert!(clipped.max_div_b.is_finite());
        assert!(clipped.magnetic_energy.is_finite());
        let rel_me_jump = (clipped.magnetic_energy - one_step.magnetic_energy).abs()
            / one_step.magnetic_energy.abs().max(1e-12);
        assert!(
            rel_me_jump < 1.0e-6,
            "Tiny clipped final dt=1e-12 must not cause O(CFL) jump in magnetic energy: rel_jump={rel_me_jump:.3e}"
        );
    }

    #[test]
    fn wave109d_athena_riemann_and_mhd_golden_parity() {
        let gamma = 5.0 / 3.0;
        let naive_flux_x = |w: Prim| -> Cons {
            let rho = w.rho.max(RHO_FLOOR);
            let p = w.p.max(P_FLOOR);
            let v2 = w.vx * w.vx + w.vy * w.vy + w.vz * w.vz;
            let b2 = w.bx * w.bx + w.by * w.by + w.bz * w.bz;
            let u = Cons {
                rho,
                mx: rho * w.vx,
                my: rho * w.vy,
                mz: rho * w.vz,
                e: p / (gamma - 1.0) + 0.5 * rho * v2 + 0.5 * b2,
                bx: w.bx,
                by: w.by,
                bz: w.bz,
            };
            let pt = w.p + 0.5 * b2;
            let vb = w.vx * w.bx + w.vy * w.by + w.vz * w.bz;
            Cons {
                rho: u.mx,
                mx: u.mx * w.vx + pt - w.bx * w.bx,
                my: u.my * w.vx - w.bx * w.by,
                mz: u.mz * w.vx - w.bx * w.bz,
                e: (u.e + pt) * w.vx - w.bx * vb,
                bx: 0.0,
                by: w.by * w.vx - w.bx * w.vy,
                bz: w.bz * w.vx - w.bx * w.vz,
            }
        };

        let states = [
            (
                Prim { rho: 1.0, vx: 0.3, vy: -0.2, vz: 0.1, p: 1.0, bx: 0.75, by: 1.0, bz: 0.2 },
                Prim { rho: 0.125, vx: -0.1, vy: 0.4, vz: -0.05, p: 0.1, bx: 0.75, by: -1.0, bz: 0.3 },
            ),
            (
                Prim { rho: 2.0, vx: 4.5, vy: 0.1, vz: 0.0, p: 0.5, bx: 0.2, by: 0.3, bz: 0.0 },
                Prim { rho: 1.5, vx: 3.8, vy: -0.2, vz: 0.0, p: 0.4, bx: 0.2, by: -0.1, bz: 0.0 },
            ),
            (
                Prim { rho: 0.8, vx: -5.0, vy: 0.2, vz: 0.1, p: 0.3, bx: 0.0, by: 0.5, bz: -0.2 },
                Prim { rho: 0.6, vx: -4.2, vy: 0.1, vz: -0.1, p: 0.25, bx: 0.0, by: 0.4, bz: 0.1 },
            ),
        ];

        for (wl, wr) in states {
            let (cfx, cfy) = wl.fast_speeds_xy(gamma);
            let ref_cfx = wl.fast_speed_x(gamma);
            let ref_cfy = wl.swap_xy().fast_speed_x(gamma);
            assert!((cfx - ref_cfx).abs() <= 1e-12 * ref_cfx.abs().max(1.0));
            assert!((cfy - ref_cfy).abs() <= 1e-12 * ref_cfy.abs().max(1.0));

            let (ul_opt, fl_opt, _) = flux_and_cons_x(wl, 1.0 / (gamma - 1.0));
            let fl_ref = naive_flux_x(wl);
            assert!((fl_opt.rho - fl_ref.rho).abs() <= 1e-12 * fl_ref.rho.abs().max(1.0));
            assert!((fl_opt.mx - fl_ref.mx).abs() <= 1e-12 * fl_ref.mx.abs().max(1.0));
            assert!((fl_opt.e - fl_ref.e).abs() <= 1e-12 * fl_ref.e.abs().max(1.0));
            let w_rt = Prim::from_cons_gm1(ul_opt, gamma - 1.0);
            assert!((w_rt.p - wl.p).abs() <= 1e-12 * wl.p.abs().max(1.0));

            let fhll = riemann_hll_x(wl, wr, gamma);
            let fhlld = riemann_hlld_x(wl, wr, gamma);
            assert!(fhll.rho.is_finite() && fhll.e.is_finite());
            assert!(fhlld.rho.is_finite() && fhlld.e.is_finite());
            if wl.vx > 3.0 && wr.vx > 3.0 {
                assert!((fhll.e - fl_ref.e).abs() <= 1e-12 * fl_ref.e.abs().max(1.0));
                assert!((fhlld.e - fl_ref.e).abs() <= 1e-12 * fl_ref.e.abs().max(1.0));
            }
            if wl.vx < -3.0 && wr.vx < -3.0 {
                let fr_ref = naive_flux_x(wr);
                assert!((fhll.e - fr_ref.e).abs() <= 1e-12 * fr_ref.e.abs().max(1.0));
                assert!((fhlld.e - fr_ref.e).abs() <= 1e-12 * fr_ref.e.abs().max(1.0));
            }
        }
    }
}
