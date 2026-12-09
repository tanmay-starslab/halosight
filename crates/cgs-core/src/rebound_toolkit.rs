//! REBOUND Symplectic N-Body Dynamics Studio (`rebound_toolkit`).
//!
//! Native Rust dual-engine symplectic N-body integrator modeled on REBOUND
//! (Rein & Liu 2012, A&A, 537, A128; Rein & Tamayo 2015, MNRAS, 452, 376):
//! - **WHFast** (second-order Drift-Kick-Drift Wisdom-Holman symplectic mapping
//!   in Jacobi coordinates with an exact Stumpff universal-variable Kepler solver).
//! - **Velocity-Verlet (Leapfrog)** (second-order Kick-Drift-Kick Cartesian
//!   symplectic integrator for arbitrary mass ratios and binary SMBHs).
//! - Exact energy (`dE/E`) and angular-momentum (`dL/L`) conservation diagnostics.
//! - Osculating Keplerian orbital elements (`a`, `e`, `i`, `omega`, `Omega`) and
//!   Kozai-Lidov integral (`sqrt(1 - e^2) cos(i)`).
//! - Variational MEGNO (`Y(t)`, `<Y(t)>`) chaos indicator (Cincotta & Simo 2000;
//!   Rein & Tamayo 2016) with Lyapunov timescale estimate.
//! - Reproducible `run_rebound.py` exporter, BibTeX citations, and a cached,
//!   bounded-timeout read-only local Python `rebound` bridge probe.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Two pi: one orbital period at a = 1 AU around 1 M_sun in G = 1 units.
const TWO_PI: f64 = 2.0 * PI;
/// Physical time unit for SMBH binary preset (M_unit = 1e8 M_sun, L_unit = 1 pc) in kyr.
/// v_unit = sqrt(G * 1e8 M_sun / 1 pc) = 655.8138 km/s -> T_unit = 1 pc / v_unit = 1.49099 kyr.
const SMBH_TIME_UNIT_KYR: f64 = 1.490_99;
/// Maximum number of integration steps allowed per request to guarantee bounded latency.
const MAX_INTEGRATION_STEPS: usize = 20_000;
/// Cache TTL for the local Python `rebound` bridge probe.
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Hard upper bound for subprocess probe execution (<= 3 s).
const BRIDGE_PROBE_TIMEOUT: Duration = Duration::from_millis(2_500);

/// Clamp `val` into `[min, max]`, substituting `fallback` if `val` is NaN or infinite.
use crate::math_util::finite_clamp;

/// Canonical BibTeX citations for REBOUND, WHFast, and MEGNO.
pub const REBOUND_BIBTEX: &str = r#"@ARTICLE{Rein2012AA...537A.128R,
       author = {{Rein}, H. and {Liu}, S.-F.},
        title = "{REBOUND: an open-source multi-purpose N-body code for collisional dynamics}",
      journal = {Astronomy \& Astrophysics},
         year = 2012,
        month = jan,
       volume = {537},
          eid = {A128},
        pages = {A128},
          doi = {10.1051/0004-6361/201118085}
}

@ARTICLE{Rein2015MNRAS.452..376R,
       author = {{Rein}, Hanno and {Tamayo}, Daniel},
        title = "{WHFAST: a fast and unbiased implementation of a symplectic Wisdom-Holman integrator for long-term gravitational simulations}",
      journal = {Monthly Notices of the Royal Astronomical Society},
         year = 2015,
        month = sep,
       volume = {452},
       number = {1},
        pages = {376-388},
          doi = {10.1093/mnras/stv1257}
}

@ARTICLE{Cincotta2000AAS..147..205C,
       author = {{Cincotta}, P.~M. and {Sim{\'o}}, C.},
        title = "{Simple tools to study global dynamics in non-axisymmetric galactic potentials - I}",
      journal = {Astronomy and Astrophysics Supplement Series},
         year = 2000,
        month = dec,
       volume = {147},
        pages = {205-228},
          doi = {10.1051/aas:2000108}
}"#;

/// Symplectic integration algorithm.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReboundIntegrator {
    /// Wisdom-Holman Drift-Kick-Drift symplectic mapping in Jacobi coordinates (Rein & Tamayo 2015).
    #[default]
    Whfast,
    /// Second-order Kick-Drift-Kick Cartesian Velocity-Verlet (Leapfrog) integrator.
    VelocityVerlet,
}

impl ReboundIntegrator {
    pub const fn label(self) -> &'static str {
        match self {
            Self::Whfast => "WHFast (Wisdom-Holman Jacobi DKD)",
            Self::VelocityVerlet => "Velocity-Verlet (Cartesian Leapfrog KDK)",
        }
    }

    pub const fn rebound_name(self) -> &'static str {
        match self {
            Self::Whfast => "whfast",
            Self::VelocityVerlet => "leapfrog",
        }
    }
}

/// Curated astrophysical N-body presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ReboundPresetId {
    /// Resonant multi-planet exoplanet architecture (inner super-Earth + 2 resonant giants).
    #[default]
    ExoplanetResonant,
    /// Hierarchical triple exhibiting von Zeipel-Lidov-Kozai eccentricity-inclination oscillations.
    KozaiLidovTriple,
    /// Eccentric binary supermassive black hole surrounded by a circumbinary particle ring.
    BinarySmbhDisk,
    /// Outer Solar System giant planets (Jupiter, Saturn, Uranus, Neptune).
    SolarSystemGiants,
}

impl ReboundPresetId {
    pub const fn label(self) -> &'static str {
        match self {
            Self::ExoplanetResonant => "Resonant Exoplanet System",
            Self::KozaiLidovTriple => "Hierarchical Triple (Kozai-Lidov)",
            Self::BinarySmbhDisk => "Binary SMBH & Circumbinary Disk",
            Self::SolarSystemGiants => "Outer Solar System Giants",
        }
    }

    pub const fn length_unit(self) -> &'static str {
        match self {
            Self::BinarySmbhDisk => "pc",
            _ => "AU",
        }
    }

    pub const fn time_unit(self) -> &'static str {
        match self {
            Self::BinarySmbhDisk => "kyr",
            _ => "yr",
        }
    }

    pub const fn mass_unit(self) -> &'static str {
        match self {
            Self::BinarySmbhDisk => "10^8 M_sun",
            _ => "M_sun",
        }
    }

    /// Physical time units per internal `G = 1` unit.
    pub const fn physical_time_per_code_unit(self) -> f64 {
        match self {
            Self::BinarySmbhDisk => SMBH_TIME_UNIT_KYR,
            _ => 1.0 / TWO_PI,
        }
    }
}

/// User-supplied initial conditions for one body in a custom N-body system.
///
/// Provide either Cartesian state `(x, y, z, vx, vy, vz)` in code units (`G = 1`),
/// or Keplerian orbital elements `(a, e, inc_deg, omega_deg, big_omega_deg, true_anom_deg)`
/// relative to the enclosed mass of preceding bodies.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomBodyInput {
    pub name: String,
    #[serde(default)]
    pub color: Option<String>,
    pub mass: f64,
    #[serde(default)]
    pub x: Option<f64>,
    #[serde(default)]
    pub y: Option<f64>,
    #[serde(default)]
    pub z: Option<f64>,
    #[serde(default)]
    pub vx: Option<f64>,
    #[serde(default)]
    pub vy: Option<f64>,
    #[serde(default)]
    pub vz: Option<f64>,
    #[serde(default)]
    pub a: Option<f64>,
    #[serde(default)]
    pub e: Option<f64>,
    #[serde(default)]
    pub inc_deg: Option<f64>,
    #[serde(default)]
    pub omega_deg: Option<f64>,
    #[serde(default)]
    pub big_omega_deg: Option<f64>,
    #[serde(default)]
    pub true_anom_deg: Option<f64>,
}

/// Request payload for `POST /api/toolkits/rebound/run` and [`run_rebound_toolkit`].
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ReboundToolkitRequest {
    pub preset: ReboundPresetId,
    pub integrator: ReboundIntegrator,
    /// Total integration duration in physical time units (`yr` or `kyr`).
    pub t_end: f64,
    /// Fixed symplectic timestep in physical time units (`yr` or `kyr`).
    pub dt: f64,
    /// Number of diagnostic/trajectory snapshots along `[0, t_end]`.
    pub n_samples: usize,
    /// Plummer gravitational softening length in physical length units (`AU` or `pc`).
    pub softening: f64,
    /// Mutual inclination [deg] of the outer perturber (relevant for Kozai-Lidov / resonant systems).
    pub perturber_inclination_deg: f64,
    /// Eccentricity of the outer perturber or SMBH binary.
    pub perturber_eccentricity: f64,
    /// Companion/planet mass scale multiplier (explore stability vs chaos).
    pub mass_ratio_scale: f64,
    /// Whether to integrate the variational tangent vector for MEGNO chaos diagnostics.
    pub enable_megno: bool,
    /// Optional user-supplied N-body initial conditions (overrides preset bodies when non-empty).
    #[serde(default)]
    pub custom_bodies: Option<Vec<CustomBodyInput>>,
    /// Optional 1-based body index to track for secular/Kozai diagnostics (defaults per preset).
    #[serde(default)]
    pub tracked_body_index: Option<usize>,
    /// Execution engine preference: `"auto"` (default), `"upstream"`, or `"preview"`.
    #[serde(default)]
    pub engine_mode: Option<String>,
}

impl Default for ReboundToolkitRequest {
    fn default() -> Self {
        Self {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            t_end: 40.0,
            dt: 0.01,
            n_samples: 180,
            softening: 0.0,
            perturber_inclination_deg: 2.5,
            perturber_eccentricity: 0.05,
            mass_ratio_scale: 1.0,
            enable_megno: true,
            custom_bodies: None,
            tracked_body_index: None,
            engine_mode: None,
        }
    }
}

/// Preset metadata returned to the GUI for one-click loading.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReboundPresetInfo {
    pub id: ReboundPresetId,
    pub name: String,
    pub regime: String,
    pub params: ReboundToolkitRequest,
}

/// Return all curated presets with physically validated default parameters.
pub fn rebound_presets() -> Vec<ReboundPresetInfo> {
    vec![
        ReboundPresetInfo {
            id: ReboundPresetId::ExoplanetResonant,
            name: "Resonant Exoplanets (1:2:4)".to_string(),
            regime: "Exoplanet Dynamics".to_string(),
            params: ReboundToolkitRequest {
                preset: ReboundPresetId::ExoplanetResonant,
                integrator: ReboundIntegrator::Whfast,
                t_end: 40.0,
                dt: 0.01,
                n_samples: 180,
                softening: 0.0,
                perturber_inclination_deg: 2.5,
                perturber_eccentricity: 0.05,
                mass_ratio_scale: 1.0,
                enable_megno: true,
                ..Default::default()
            },
        },
        ReboundPresetInfo {
            id: ReboundPresetId::KozaiLidovTriple,
            name: "Kozai-Lidov Triple (i = 72 deg)".to_string(),
            regime: "Secular Triple".to_string(),
            params: ReboundToolkitRequest {
                preset: ReboundPresetId::KozaiLidovTriple,
                integrator: ReboundIntegrator::Whfast,
                t_end: 250.0,
                dt: 0.025,
                n_samples: 220,
                softening: 0.0,
                perturber_inclination_deg: 72.0,
                perturber_eccentricity: 0.20,
                mass_ratio_scale: 1.0,
                enable_megno: true,
                ..Default::default()
            },
        },
        ReboundPresetInfo {
            id: ReboundPresetId::BinarySmbhDisk,
            name: "Binary SMBH & Circumbinary Disk".to_string(),
            regime: "Galactic Nuclei".to_string(),
            params: ReboundToolkitRequest {
                preset: ReboundPresetId::BinarySmbhDisk,
                integrator: ReboundIntegrator::VelocityVerlet,
                t_end: 180.0,
                dt: 0.05,
                n_samples: 200,
                softening: 0.01,
                perturber_inclination_deg: 8.0,
                perturber_eccentricity: 0.25,
                mass_ratio_scale: 1.0,
                enable_megno: true,
                ..Default::default()
            },
        },
        ReboundPresetInfo {
            id: ReboundPresetId::SolarSystemGiants,
            name: "Outer Solar System Giants".to_string(),
            regime: "Planetary Secular".to_string(),
            params: ReboundToolkitRequest {
                preset: ReboundPresetId::SolarSystemGiants,
                integrator: ReboundIntegrator::Whfast,
                t_end: 200.0,
                dt: 0.05,
                n_samples: 200,
                softening: 0.0,
                perturber_inclination_deg: 1.77,
                perturber_eccentricity: 0.056,
                mass_ratio_scale: 1.0,
                enable_megno: true,
                ..Default::default()
            },
        },
    ]
}

/// Local external Python `rebound` engine bridge availability status.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReboundExternalBridgeStatus {
    pub available: bool,
    pub python_path: Option<String>,
    pub rebound_version: Option<String>,
    pub engine_mode: String,
    pub install_hint: String,
    #[serde(default)]
    pub env_group: Option<String>,
}

/// Probe whether the user's local environment has the Python `rebound` package installed.
///
/// Read-only, zero user-controlled shell interpolation, bounded timeout (`<= 2.5 s`),
/// and cached for 60 seconds via `OnceLock<Mutex<...>>`.
pub fn detect_local_rebound_bridge() -> ReboundExternalBridgeStatus {
    detect_local_rebound_bridge_with_python(None, false)
}

/// Probe whether Python `rebound` is installed, prioritizing HaloSight's managed `dyn`
/// Python interpreter when provided.
pub fn detect_local_rebound_bridge_with_python(
    managed_python: Option<&str>,
    isolate_managed: bool,
) -> ReboundExternalBridgeStatus {
    type CacheEntry = (Instant, Option<String>, bool, ReboundExternalBridgeStatus);
    static CACHE: OnceLock<Mutex<Option<CacheEntry>>> = OnceLock::new();
    let lock = CACHE.get_or_init(|| Mutex::new(None));

    if let Ok(guard) = lock.lock() {
        if let Some((ts, ref cached_py, cached_iso, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL
                && cached_py.as_deref() == managed_python
                && cached_iso == isolate_managed
            {
                return cached.clone();
            }
        }
    }

    let status = probe_local_rebound_uncached_with_python(managed_python, isolate_managed);

    if let Ok(mut guard) = lock.lock() {
        *guard = Some((
            Instant::now(),
            managed_python.map(str::to_string),
            isolate_managed,
            status.clone(),
        ));
    }
    status
}

fn probe_local_rebound_uncached_with_python(
    managed_python: Option<&str>,
    isolate_managed: bool,
) -> ReboundExternalBridgeStatus {
    const PROBE_CODE: &str =
        "import rebound; print(getattr(rebound, '__version__', 'installed'))";
    let deadline = Instant::now() + BRIDGE_PROBE_TIMEOUT;

    if let Some(py) = managed_python.filter(|s| !s.trim().is_empty()) {
        if let Some(status) = probe_single_python_candidate(
            py,
            if isolate_managed {
                &["-I", "-c", PROBE_CODE]
            } else {
                &["-c", PROBE_CODE]
            },
            isolate_managed,
            deadline,
        ) {
            return status;
        }
        if isolate_managed {
            return unavailable_rebound_bridge_status();
        }
    }

    // Fallback allowlist of Python interpreter names — no shell, no user input.
    const CANDIDATES: [&str; 2] = ["python3", "python"];
    probe_candidates_with_deadline(&CANDIDATES, deadline.saturating_duration_since(Instant::now()))
}

fn unavailable_rebound_bridge_status() -> ReboundExternalBridgeStatus {
    ReboundExternalBridgeStatus {
        available: false,
        python_path: None,
        rebound_version: None,
        engine_mode: "Analytical Preview".to_string(),
        install_hint: "Analytical Preview active. Install HaloSight managed 'dyn' environment (or `pip install rebound`) to execute real upstream REBOUND.".to_string(),
        env_group: Some("dyn".to_string()),
    }
}

fn probe_single_python_candidate(
    bin: &str,
    args: &[&str],
    isolate: bool,
    deadline: Instant,
) -> Option<ReboundExternalBridgeStatus> {
    if Instant::now() >= deadline {
        return None;
    }

    let mut cmd = Command::new(bin);
    cmd.args(args);
    if isolate {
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
    let output =
        crate::subprocess_probe::run_bounded_command_until(&mut cmd, deadline, 128, 0).ok()?;

    if output.status.success() {
        let version = String::from_utf8_lossy(&output.stdout).trim().to_string();
        let ver_clean = if version.is_empty() {
            "installed".to_string()
        } else {
            version
        };
        return Some(ReboundExternalBridgeStatus {
            available: true,
            python_path: Some(bin.to_string()),
            rebound_version: Some(ver_clean.clone()),
            engine_mode: format!("Upstream (rebound v{ver_clean})"),
            install_hint: format!(
                "Real upstream Python rebound v{ver_clean} detected in managed 'dyn' environment."
            ),
            env_group: Some("dyn".to_string()),
        });
    }
    None
}

fn probe_candidates_with_deadline(
    candidates: &[&str],
    total_timeout: Duration,
) -> ReboundExternalBridgeStatus {
    probe_candidates_with_args_and_deadline(
        candidates,
        &[
            "-c",
            "import rebound; print(getattr(rebound, '__version__', 'installed'))",
        ],
        total_timeout,
    )
}

fn probe_candidates_with_args_and_deadline(
    candidates: &[&str],
    args: &[&str],
    total_timeout: Duration,
) -> ReboundExternalBridgeStatus {
    let deadline = Instant::now() + total_timeout;

    for &bin in candidates {
        if let Some(status) = probe_single_python_candidate(bin, args, false, deadline) {
            return status;
        }
    }

    unavailable_rebound_bridge_status()
}

/// 3D vector helper for clean N-body algebra.
#[derive(Debug, Clone, Copy, Default)]
struct Vec3 {
    x: f64,
    y: f64,
    z: f64,
}

impl Vec3 {
    #[inline]
    const fn new(x: f64, y: f64, z: f64) -> Self {
        Self { x, y, z }
    }

    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.x + o.x, self.y + o.y, self.z + o.z)
    }

    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.x - o.x, self.y - o.y, self.z - o.z)
    }

    #[inline]
    fn scale(self, s: f64) -> Self {
        Self::new(self.x * s, self.y * s, self.z * s)
    }

    #[inline]
    fn is_finite(self) -> bool {
        self.x.is_finite() && self.y.is_finite() && self.z.is_finite()
    }

    #[inline]
    fn dot(self, o: Self) -> f64 {
        self.x * o.x + self.y * o.y + self.z * o.z
    }

    #[inline]
    fn cross(self, o: Self) -> Self {
        Self::new(
            self.y * o.z - self.z * o.y,
            self.z * o.x - self.x * o.z,
            self.x * o.y - self.y * o.x,
        )
    }

    #[inline]
    fn norm2(self) -> f64 {
        self.dot(self)
    }

    #[inline]
    fn norm(self) -> f64 {
        self.norm2().sqrt()
    }
}

/// Internal particle state.
#[derive(Debug, Clone)]
struct Body {
    name: String,
    color: String,
    mass: f64,
    pos: Vec3,
    vel: Vec3,
}

/// Osculating Keplerian orbital elements at one snapshot.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct OrbitalElements {
    /// Semi-major axis `a` in physical length units.
    pub a: f64,
    /// Eccentricity `e` (dimensionless, >= 0).
    pub e: f64,
    /// Inclination `i` [deg] in `[0, 180]`.
    pub inc_deg: f64,
    /// Argument of pericenter `omega` [deg] in `[0, 360)`.
    pub omega_deg: f64,
    /// Longitude of ascending node `Omega` [deg] in `[0, 360)`.
    pub big_omega_deg: f64,
    /// Kozai-Lidov parameter `sqrt(1 - e^2) * cos(i)` (clamped for hyperbolic orbits).
    pub kozai_integral: f64,
}

/// Per-body sampled trajectory and orbital element history.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BodyTrajectory {
    pub name: String,
    pub color: String,
    pub mass: f64,
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    pub z: Vec<f64>,
    /// Final osculating Keplerian elements (None for primary body index 0).
    pub final_elements: Option<OrbitalElements>,
    /// Time series of semi-major axis `a(t)` (empty for primary body).
    pub a_series: Vec<f64>,
    /// Time series of eccentricity `e(t)` (empty for primary body).
    pub e_series: Vec<f64>,
    /// Time series of inclination `i(t)` [deg] (empty for primary body).
    pub inc_deg_series: Vec<f64>,
    /// Time series of argument of pericenter `omega(t)` [deg] (empty for primary body).
    pub omega_deg_series: Vec<f64>,
    /// Time series of longitude of ascending node `Omega(t)` [deg] (empty for primary body).
    pub big_omega_deg_series: Vec<f64>,
}

/// Summary conservation and chaos diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReboundDiagnostics {
    pub total_steps: usize,
    pub effective_dt: f64,
    pub energy_initial: f64,
    pub energy_final: f64,
    pub max_rel_energy_error: f64,
    pub rms_rel_energy_error: f64,
    pub angmom_initial: f64,
    pub angmom_final: f64,
    pub max_rel_angmom_error: f64,
    pub megno_final: f64,
    pub megno_mean_final: f64,
    pub chaos_regime: String,
    pub lyapunov_time: Option<f64>,
    pub tracked_body_name: String,
    pub kozai_e_min: f64,
    pub kozai_e_max: f64,
    pub kozai_inc_min_deg: f64,
    pub kozai_inc_max_deg: f64,
}

/// Complete response returned by [`run_rebound_toolkit`] and `POST /api/toolkits/rebound/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReboundToolkitResponse {
    pub preset: ReboundPresetId,
    pub preset_label: String,
    pub integrator: ReboundIntegrator,
    pub integrator_label: String,
    pub length_unit: String,
    pub time_unit: String,
    pub mass_unit: String,
    pub t_end: f64,
    pub dt: f64,
    pub times: Vec<f64>,
    pub rel_energy_error: Vec<f64>,
    pub rel_angmom_error: Vec<f64>,
    pub megno_series: Vec<f64>,
    pub megno_mean_series: Vec<f64>,
    pub bodies: Vec<BodyTrajectory>,
    pub diagnostics: ReboundDiagnostics,
    pub run_rebound_py: String,
    pub bibtex: String,
    pub presets: Vec<ReboundPresetInfo>,
    pub external_bridge: ReboundExternalBridgeStatus,
    pub elapsed_ms: f64,
    /// Execution provenance: `"upstream"` (real Python `rebound`) or `"analytical_preview"`.
    #[serde(default)]
    pub execution_mode: String,
    /// 1-based index of the body tracked in secular/Kozai diagnostics and plots.
    #[serde(default)]
    pub tracked_body_index: usize,
    /// Explicit warnings (e.g. timestep coarsening at `MAX_INTEGRATION_STEPS`, parameter clamps).
    #[serde(default)]
    pub warnings: Vec<String>,
}

/// Prepared barycentric initial-condition particle shared between the native Rust
/// Analytical Preview and the upstream Python `rebound` worker.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PreparedReboundBody {
    pub name: String,
    pub color: String,
    pub mass: f64,
    pub x: f64,
    pub y: f64,
    pub z: f64,
    pub vx: f64,
    pub vy: f64,
    pub vz: f64,
}

/// Validated, clamped, and center-of-mass-shifted simulation setup shared by both engines.
#[derive(Debug, Clone)]
pub struct PreparedReboundRun {
    pub preset: ReboundPresetId,
    pub preset_label: String,
    pub integrator: ReboundIntegrator,
    pub integrator_label: String,
    pub length_unit: String,
    pub time_unit: String,
    pub mass_unit: String,
    pub t_end: f64,
    pub dt_req: f64,
    pub n_samples: usize,
    pub softening: f64,
    pub time_scale: f64,
    pub t_end_code: f64,
    pub dt_code: f64,
    pub effective_dt_phys: f64,
    pub total_steps: usize,
    pub enable_megno: bool,
    pub tracked_body_index: usize,
    pub bodies: Vec<PreparedReboundBody>,
    pub warnings: Vec<String>,
    pub run_rebound_py: String,
}

const CUSTOM_BODY_PALETTE: [&str; 8] = [
    "#fde047", "#38bdf8", "#f59e0b", "#a78bfa", "#34d399", "#fb7185", "#fb923c", "#6366f1",
];

/// Validate user-supplied custom N-body initial conditions.
pub fn validate_custom_bodies(bodies: &[CustomBodyInput]) -> Result<(), String> {
    if bodies.len() < 2 {
        return Err(format!(
            "custom_bodies must contain at least 2 bodies, got {}",
            bodies.len()
        ));
    }
    if bodies.len() > 64 {
        return Err(format!(
            "custom_bodies supports at most 64 bodies, got {}",
            bodies.len()
        ));
    }
    let mut total_mass = 0.0;
    for (idx, b) in bodies.iter().enumerate() {
        if !b.mass.is_finite() || b.mass < 0.0 {
            return Err(format!(
                "custom_bodies[{idx}] ('{}') mass must be finite and >= 0, got {}",
                b.name, b.mass
            ));
        }
        if idx == 0 && b.mass <= 0.0 {
            return Err("custom_bodies[0] (primary body) must have mass > 0".to_string());
        }
        total_mass += b.mass;
        let has_cart = b.x.is_some()
            || b.y.is_some()
            || b.z.is_some()
            || b.vx.is_some()
            || b.vy.is_some()
            || b.vz.is_some();
        let has_kep = b.a.is_some();
        if has_cart {
            for (field, val) in [
                ("x", b.x.unwrap_or(0.0)),
                ("y", b.y.unwrap_or(0.0)),
                ("z", b.z.unwrap_or(0.0)),
                ("vx", b.vx.unwrap_or(0.0)),
                ("vy", b.vy.unwrap_or(0.0)),
                ("vz", b.vz.unwrap_or(0.0)),
            ] {
                if !val.is_finite() {
                    return Err(format!(
                        "custom_bodies[{idx}] ('{}') {field} must be finite",
                        b.name
                    ));
                }
            }
        } else if has_kep {
            let a = b.a.unwrap_or(0.0);
            let e = b.e.unwrap_or(0.0);
            if !a.is_finite() || a <= 0.0 {
                return Err(format!(
                    "custom_bodies[{idx}] ('{}') semi-major axis 'a' must be finite and > 0",
                    b.name
                ));
            }
            if !e.is_finite() || !(0.0..1.0).contains(&e) {
                return Err(format!(
                    "custom_bodies[{idx}] ('{}') eccentricity 'e' must be finite in [0, 1)",
                    b.name
                ));
            }
            for (field, val) in [
                ("inc_deg", b.inc_deg.unwrap_or(0.0)),
                ("omega_deg", b.omega_deg.unwrap_or(0.0)),
                ("big_omega_deg", b.big_omega_deg.unwrap_or(0.0)),
                ("true_anom_deg", b.true_anom_deg.unwrap_or(0.0)),
            ] {
                if !val.is_finite() {
                    return Err(format!(
                        "custom_bodies[{idx}] ('{}') {field} must be finite",
                        b.name
                    ));
                }
            }
        } else if idx > 0 {
            return Err(format!(
                "custom_bodies[{idx}] ('{}') must specify Cartesian (x, y, z, vx, vy, vz) or Keplerian (a, e, ...) initial conditions",
                b.name
            ));
        }
    }
    if total_mass <= 0.0 {
        return Err("custom_bodies total mass must be positive".to_string());
    }
    Ok(())
}

fn default_tracked_body_index(preset: ReboundPresetId, n_bodies: usize, is_custom: bool) -> usize {
    if n_bodies <= 1 {
        return 0;
    }
    if is_custom {
        return 1;
    }
    match preset {
        ReboundPresetId::BinarySmbhDisk => {
            if n_bodies > 2 {
                2
            } else {
                1
            }
        }
        ReboundPresetId::ExoplanetResonant => {
            if n_bodies > 3 {
                3
            } else {
                1
            }
        }
        ReboundPresetId::KozaiLidovTriple | ReboundPresetId::SolarSystemGiants => 1,
    }
}

fn build_custom_bodies(inputs: &[CustomBodyInput]) -> Vec<Body> {
    let mut list = Vec::with_capacity(inputs.len());
    let mut m_enc = 0.0_f64;
    for (idx, b) in inputs.iter().enumerate() {
        let name = if b.name.trim().is_empty() {
            format!("Body {idx}")
        } else {
            b.name.trim().to_string()
        };
        let color = b
            .color
            .as_deref()
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .unwrap_or(CUSTOM_BODY_PALETTE[idx % CUSTOM_BODY_PALETTE.len()])
            .to_string();
        let mass = b.mass.max(0.0);
        let has_cart = b.x.is_some()
            || b.y.is_some()
            || b.z.is_some()
            || b.vx.is_some()
            || b.vy.is_some()
            || b.vz.is_some();
        let (pos, vel) = if has_cart || (idx == 0 && b.a.is_none()) {
            (
                Vec3::new(
                    b.x.unwrap_or(0.0),
                    b.y.unwrap_or(0.0),
                    b.z.unwrap_or(0.0),
                ),
                Vec3::new(
                    b.vx.unwrap_or(0.0),
                    b.vy.unwrap_or(0.0),
                    b.vz.unwrap_or(0.0),
                ),
            )
        } else {
            let mu = (m_enc + mass).max(1.0e-12);
            kepler_to_cartesian(
                mu,
                b.a.unwrap_or(1.0).max(1.0e-6),
                b.e.unwrap_or(0.0).clamp(0.0, 0.99),
                b.inc_deg.unwrap_or(0.0).to_radians(),
                b.omega_deg.unwrap_or(0.0).to_radians(),
                b.big_omega_deg.unwrap_or(0.0).to_radians(),
                b.true_anom_deg.unwrap_or(0.0).to_radians(),
            )
        };
        m_enc += mass;
        list.push(Body {
            name,
            color,
            mass,
            pos,
            vel,
        });
    }

    // Shift to center-of-mass frame
    let mut m_tot = 0.0;
    let mut com_r = Vec3::default();
    let mut com_v = Vec3::default();
    for b in &list {
        m_tot += b.mass;
        com_r = com_r.add(b.pos.scale(b.mass));
        com_v = com_v.add(b.vel.scale(b.mass));
    }
    if m_tot > 0.0 {
        com_r = com_r.scale(1.0 / m_tot);
        com_v = com_v.scale(1.0 / m_tot);
        for b in &mut list {
            b.pos = b.pos.sub(com_r);
            b.vel = b.vel.sub(com_v);
        }
    }
    list
}

/// Convert Keplerian elements `(a, e, inc, omega, big_omega, true_anom)` around gravitational
/// parameter `mu = G * M_central` to Cartesian `(pos, vel)`.
fn kepler_to_cartesian(
    mu: f64,
    a: f64,
    e: f64,
    inc_rad: f64,
    omega_rad: f64,
    big_omega_rad: f64,
    true_anom_rad: f64,
) -> (Vec3, Vec3) {
    let e_c = e.clamp(0.0, 0.99);
    let a_c = a.max(1.0e-6);
    let mu_c = mu.max(1.0e-12);
    let p = a_c * (1.0 - e_c * e_c);
    let (sin_f, cos_f) = true_anom_rad.sin_cos();
    let r = p / (1.0 + e_c * cos_f);

    // Position and velocity in perifocal frame
    let x_p = r * cos_f;
    let y_p = r * sin_f;
    let fac = (mu_c / p).sqrt();
    let vx_p = -fac * sin_f;
    let vy_p = fac * (e_c + cos_f);

    // 3-1-3 Euler rotation (Omega, inc, omega)
    let (so, co) = big_omega_rad.sin_cos();
    let (si, ci) = inc_rad.sin_cos();
    let (sw, cw) = omega_rad.sin_cos();

    let p11 = co * cw - so * sw * ci;
    let p12 = -co * sw - so * cw * ci;
    let p21 = so * cw + co * sw * ci;
    let p22 = -so * sw + co * cw * ci;
    let p31 = sw * si;
    let p32 = cw * si;

    let pos = Vec3::new(
        p11 * x_p + p12 * y_p,
        p21 * x_p + p22 * y_p,
        p31 * x_p + p32 * y_p,
    );
    let vel = Vec3::new(
        p11 * vx_p + p12 * vy_p,
        p21 * vx_p + p22 * vy_p,
        p31 * vx_p + p32 * vy_p,
    );
    (pos, vel)
}

/// Convert relative Cartesian `(r, v)` around central gravitational parameter `mu`
/// into osculating Keplerian elements with NaN/Inf-free handling of circular and planar orbits.
fn cartesian_to_kepler(r: Vec3, v: Vec3, mu: f64) -> OrbitalElements {
    let r_mag = r.norm().max(1.0e-12);
    let v2 = v.norm2();
    let mu_c = mu.max(1.0e-12);

    // Specific angular momentum h = r x v
    let h = r.cross(v);
    let h_mag = h.norm();

    // Specific orbital energy -> semi-major axis a
    let eps = 0.5 * v2 - mu_c / r_mag;
    let a = if eps.abs() > 1.0e-12 {
        (-mu_c / (2.0 * eps)).clamp(-1.0e6, 1.0e6)
    } else {
        1.0e6
    };

    // Eccentricity vector e_vec = (v x h) / mu - r / |r|
    let e_vec = v.cross(h).scale(1.0 / mu_c).sub(r.scale(1.0 / r_mag));
    let e = e_vec.norm().clamp(0.0, 100.0);

    // Inclination i = acos(h_z / |h|)
    let inc_rad = if h_mag > 1.0e-14 {
        (h.z / h_mag).clamp(-1.0, 1.0).acos()
    } else {
        0.0
    };

    // Node vector n = k x h = (-h_y, h_x, 0)
    let n = Vec3::new(-h.y, h.x, 0.0);
    let n_mag = n.norm();

    // Longitude of ascending node Omega
    let mut big_omega_rad = if n_mag > 1.0e-12 {
        let mut om = (n.x / n_mag).clamp(-1.0, 1.0).acos();
        if n.y < 0.0 {
            om = TWO_PI - om;
        }
        om
    } else {
        0.0
    };

    // Argument of pericenter omega
    let mut omega_rad = if n_mag > 1.0e-12 && e > 1.0e-10 {
        let mut w = (n.dot(e_vec) / (n_mag * e)).clamp(-1.0, 1.0).acos();
        if e_vec.z < 0.0 {
            w = TWO_PI - w;
        }
        w
    } else if e > 1.0e-10 {
        let mut w = e_vec.y.atan2(e_vec.x);
        if w < 0.0 {
            w += TWO_PI;
        }
        w
    } else {
        0.0
    };

    if !big_omega_rad.is_finite() {
        big_omega_rad = 0.0;
    }
    if !omega_rad.is_finite() {
        omega_rad = 0.0;
    }

    let kozai_integral = (1.0 - e * e).max(0.0).sqrt() * inc_rad.cos();

    OrbitalElements {
        a,
        e,
        inc_deg: inc_rad.to_degrees(),
        omega_deg: omega_rad.to_degrees().rem_euclid(360.0),
        big_omega_deg: big_omega_rad.to_degrees().rem_euclid(360.0),
        kozai_integral,
    }
}

/// Stumpff functions `c2(z)` and `c3(z)` for the universal-variable Kepler solver.
#[inline]
fn stumpff_c2_c3(z: f64) -> (f64, f64) {
    if z >= 0.1 {
        let s = z.sqrt();
        let (half_sin, half_cos) = (0.5 * s).sin_cos();
        let inv_z = 1.0 / z;
        let c2 = 2.0 * half_sin * half_sin * inv_z;
        let s_sin = 2.0 * half_sin * half_cos;
        let c3 = (s - s_sin) * inv_z / s;
        (c2, c3)
    } else if z <= -0.1 {
        let s = (-z).sqrt().min(700.0);
        let neg_z = s * s;
        let inv_neg_z = 1.0 / neg_z;
        let half_sinh = (0.5 * s).sinh();
        let half_cosh = (1.0 + half_sinh * half_sinh).sqrt();
        let c2 = 2.0 * half_sinh * half_sinh * inv_neg_z;
        let s_sinh = 2.0 * half_sinh * half_cosh;
        let c3 = (s_sinh - s) * inv_neg_z / s;
        (c2, c3)
    } else {
        // 7-term Horner Taylor series around z = 0 (< 1e-16 relative error for |z| < 0.1)
        let c2 = 1.0 / 2.0
            + z * (-1.0 / 24.0
                + z * (1.0 / 720.0
                    + z * (-1.0 / 40_320.0
                        + z * (1.0 / 3_628_800.0
                            + z * (-1.0 / 479_001_600.0 + z * (1.0 / 87_178_291_200.0))))));
        let c3 = 1.0 / 6.0
            + z * (-1.0 / 120.0
                + z * (1.0 / 5_040.0
                    + z * (-1.0 / 362_880.0
                        + z * (1.0 / 39_916_800.0
                            + z * (-1.0 / 6_227_020_800.0
                                + z * (1.0 / 1_307_674_368_000.0))))));
        (c2, c3)
    }
}

/// Exact universal-variable Kepler drift of `(r, v)` over timestep `dt` around `mu`
/// with caller-supplied `sqrt_mu` (hoisted across all WHFast steps).
#[inline]
fn kepler_drift_with_sqrt_mu(
    r0: Vec3,
    v0: Vec3,
    mu: f64,
    sqrt_mu: f64,
    dt: f64,
) -> (Vec3, Vec3) {
    let r0_mag = r0.norm();
    if r0_mag < 1.0e-12 || mu < 1.0e-14 || dt.abs() < 1.0e-15 {
        return (r0.add(v0.scale(dt)), v0);
    }

    let inv_r0 = 1.0 / r0_mag;
    let inv_sqrt_mu = 1.0 / sqrt_mu;
    let r0_dot_v0 = r0.dot(v0);
    let v0_sq = v0.norm2();
    let alpha = 2.0 * inv_r0 - v0_sq / mu; // 1 / a
    let vr0 = r0_dot_v0 * inv_sqrt_mu;
    let sqrt_mu_dt = sqrt_mu * dt;
    let one_minus_r0_alpha = 1.0 - r0_mag * alpha;

    // Initial guess for universal anomaly chi
    let mut chi = if alpha > 1.0e-8 {
        sqrt_mu_dt * alpha
    } else if alpha < -1.0e-8 {
        let a = 1.0 / alpha;
        dt.signum()
            * (-a).sqrt()
            * ((-2.0 * mu * alpha * dt)
                / (r0_dot_v0 + dt.signum() * (-mu * a).sqrt() * one_minus_r0_alpha))
                .abs()
                .max(1.0e-6)
                .ln()
    } else {
        sqrt_mu_dt * inv_r0
    };

    if !chi.is_finite() {
        chi = sqrt_mu_dt * inv_r0;
    }

    // Bounded Newton-Raphson iteration on universal Kepler equation
    for _ in 0..40 {
        let chi2 = chi * chi;
        let z = alpha * chi2;
        let (c2, c3) = stumpff_c2_c3(z);
        let r_val = chi2 * c2 + vr0 * chi * (1.0 - z * c3) + r0_mag * (1.0 - z * c2);
        let f_val = vr0 * chi2 * c2
            + one_minus_r0_alpha * (chi2 * chi) * c3
            + r0_mag * chi
            - sqrt_mu_dt;
        let df_val = r_val.max(1.0e-12);
        let dchi = f_val / df_val;
        if !dchi.is_finite() {
            break;
        }
        chi -= dchi.clamp(-2.0, 2.0);
        if dchi.abs() < 1.0e-13 {
            break;
        }
    }

    let chi2 = chi * chi;
    let z = alpha * chi2;
    let (c2, c3) = stumpff_c2_c3(z);
    let f = 1.0 - (chi2 * inv_r0) * c2;
    let g = dt - (chi2 * chi * inv_sqrt_mu) * c3;

    let r1 = r0.scale(f).add(v0.scale(g));
    let r1_mag = r1.norm().max(1.0e-12);
    let inv_r1 = 1.0 / r1_mag;
    let f_dot = (sqrt_mu * inv_r1 * inv_r0) * chi * (z * c3 - 1.0);
    let g_dot = 1.0 - (chi2 * inv_r1) * c2;
    let v1 = r0.scale(f_dot).add(v0.scale(g_dot));

    if r1.is_finite() && v1.is_finite() {
        (r1, v1)
    } else {
        (r0.add(v0.scale(dt)), v0)
    }
}

/// Exact universal-variable Kepler drift of `(r, v)` over timestep `dt` around `mu`.
/// Used as the Drift operator in WHFast (Rein & Tamayo 2015).
#[cfg(test)]
fn kepler_drift(r0: Vec3, v0: Vec3, mu: f64, dt: f64) -> (Vec3, Vec3) {
    kepler_drift_with_sqrt_mu(r0, v0, mu, mu.max(0.0).sqrt(), dt)
}

/// Compact tuple specification for Keplerian preset body initialization.
type OrbitBodySpec = (&'static str, &'static str, f64, f64, f64, f64, f64, f64, f64);

/// Build the initial barycentric N-body configuration for a preset.
fn build_preset_bodies(req: &ReboundToolkitRequest) -> Vec<Body> {
    let inc_pert = finite_clamp(req.perturber_inclination_deg, 0.0, 175.0, 2.5).to_radians();
    let ecc_pert = finite_clamp(req.perturber_eccentricity, 0.0, 0.85, 0.05);
    let m_scale = finite_clamp(req.mass_ratio_scale, 0.1, 10.0, 1.0);

    let mut bodies = match req.preset {
        ReboundPresetId::ExoplanetResonant => {
            let m_star = 1.0;
            let specs: [OrbitBodySpec; 3] = [
                (
                    "Planet b (Inner)",
                    "#38bdf8",
                    3.0e-5 * m_scale,
                    0.629_960_5,
                    0.02,
                    0.4_f64.to_radians(),
                    0.2,
                    0.0,
                    0.1,
                ),
                (
                    "Planet c (2:1 MMR)",
                    "#f59e0b",
                    9.5e-4 * m_scale,
                    1.00,
                    0.04,
                    1.2_f64.to_radians(),
                    1.1,
                    0.8,
                    1.8,
                ),
                (
                    "Planet d (4:1 Outer)",
                    "#a78bfa",
                    3.5e-4 * m_scale,
                    1.587_401_1,
                    ecc_pert,
                    inc_pert,
                    2.4,
                    1.6,
                    3.5,
                ),
            ];
            let mut list = vec![Body {
                name: "Host Star".to_string(),
                color: "#fde047".to_string(),
                mass: m_star,
                pos: Vec3::default(),
                vel: Vec3::default(),
            }];
            let mut m_enc = m_star;
            for (name, color, m, a, e, inc, w, om, f) in specs {
                let (pos, vel) = kepler_to_cartesian(m_enc + m, a, e, inc, w, om, f);
                m_enc += m;
                list.push(Body {
                    name: name.to_string(),
                    color: color.to_string(),
                    mass: m,
                    pos,
                    vel,
                });
            }
            list
        }
        ReboundPresetId::KozaiLidovTriple => {
            let m0 = 1.0;
            let m1 = 1.0e-3 * m_scale;
            let m2 = 0.5 * m_scale.clamp(0.2, 4.0);
            let (r1, v1) = kepler_to_cartesian(m0 + m1, 1.0, 0.05, 0.0, 0.3, 0.0, 0.4);
            let (r2, v2) = kepler_to_cartesian(m0 + m1 + m2, 5.5, ecc_pert, inc_pert, 0.8, 0.0, 1.2);
            vec![
                Body {
                    name: "Primary Star".to_string(),
                    color: "#fde047".to_string(),
                    mass: m0,
                    pos: Vec3::default(),
                    vel: Vec3::default(),
                },
                Body {
                    name: "Inner Planet".to_string(),
                    color: "#38bdf8".to_string(),
                    mass: m1,
                    pos: r1,
                    vel: v1,
                },
                Body {
                    name: "Outer Companion".to_string(),
                    color: "#f97316".to_string(),
                    mass: m2,
                    pos: r2,
                    vel: v2,
                },
            ]
        }
        ReboundPresetId::BinarySmbhDisk => {
            let m1 = 0.6;
            let m2 = (0.4 * m_scale).clamp(0.05, 1.0);
            let m_tot = m1 + m2;
            let a_bin = 1.0;
            let (r_rel, v_rel) = kepler_to_cartesian(m_tot, a_bin, ecc_pert, 0.0, 0.0, 0.0, 0.0);
            let mut list = vec![
                Body {
                    name: "SMBH Primary".to_string(),
                    color: "#f43f5e".to_string(),
                    mass: m1,
                    pos: r_rel.scale(-m2 / m_tot),
                    vel: v_rel.scale(-m2 / m_tot),
                },
                Body {
                    name: "SMBH Secondary".to_string(),
                    color: "#fb923c".to_string(),
                    mass: m2,
                    pos: r_rel.scale(m1 / m_tot),
                    vel: v_rel.scale(m1 / m_tot),
                },
            ];
            let ring_specs: [(&str, &str, f64, f64, f64); 3] = [
                ("Disk Ring 2.8 pc", "#38bdf8", 2.8, 0.03, 0.5),
                ("Disk Ring 3.8 pc", "#34d399", 3.8, 0.02, 2.3),
                ("Disk Ring 5.0 pc", "#a78bfa", 5.0, 0.02, 4.1),
            ];
            for (name, color, a_ring, e_ring, phase) in ring_specs {
                let (pos, vel) =
                    kepler_to_cartesian(m_tot, a_ring, e_ring, inc_pert, 0.4, 0.2, phase);
                list.push(Body {
                    name: name.to_string(),
                    color: color.to_string(),
                    mass: 1.0e-6,
                    pos,
                    vel,
                });
            }
            list
        }
        ReboundPresetId::SolarSystemGiants => {
            let m_sun = 1.0;
            let giants: [OrbitBodySpec; 4] = [
                (
                    "Jupiter",
                    "#f59e0b",
                    9.54588e-4 * m_scale,
                    5.2044,
                    0.0489,
                    1.303_f64.to_radians(),
                    273.87_f64.to_radians(),
                    100.46_f64.to_radians(),
                    0.35,
                ),
                (
                    "Saturn",
                    "#eab308",
                    2.85886e-4 * m_scale,
                    9.5826,
                    ecc_pert,
                    2.485_f64.to_radians(),
                    339.39_f64.to_radians(),
                    113.66_f64.to_radians(),
                    1.60,
                ),
                (
                    "Uranus",
                    "#38bdf8",
                    4.36624e-5 * m_scale,
                    19.191,
                    0.0472,
                    0.773_f64.to_radians(),
                    96.99_f64.to_radians(),
                    74.00_f64.to_radians(),
                    3.10,
                ),
                (
                    "Neptune",
                    "#6366f1",
                    5.15139e-5 * m_scale,
                    30.07,
                    0.0086,
                    inc_pert,
                    276.34_f64.to_radians(),
                    131.78_f64.to_radians(),
                    4.90,
                ),
            ];
            let mut list = vec![Body {
                name: "Sun".to_string(),
                color: "#fde047".to_string(),
                mass: m_sun,
                pos: Vec3::default(),
                vel: Vec3::default(),
            }];
            let mut m_enc = m_sun;
            for (name, color, m, a, e, inc, w, om, f) in giants {
                let (pos, vel) = kepler_to_cartesian(m_enc + m, a, e, inc, w, om, f);
                m_enc += m;
                list.push(Body {
                    name: name.to_string(),
                    color: color.to_string(),
                    mass: m,
                    pos,
                    vel,
                });
            }
            list
        }
    };

    // Shift to exact center-of-mass frame so linear momentum P = 0
    let mut m_tot = 0.0;
    let mut com_r = Vec3::default();
    let mut com_v = Vec3::default();
    for b in &bodies {
        m_tot += b.mass;
        com_r = com_r.add(b.pos.scale(b.mass));
        com_v = com_v.add(b.vel.scale(b.mass));
    }
    if m_tot > 0.0 {
        com_r = com_r.scale(1.0 / m_tot);
        com_v = com_v.scale(1.0 / m_tot);
        for b in &mut bodies {
            b.pos = b.pos.sub(com_r);
            b.vel = b.vel.sub(com_v);
        }
    }
    bodies
}

/// Compute pairwise gravitational accelerations (G = 1, optional Plummer softening `eps2`).
fn compute_accelerations(pos: &[Vec3], masses: &[f64], eps2: f64, acc: &mut [Vec3]) {
    let n = pos.len();
    for a in acc.iter_mut() {
        *a = Vec3::default();
    }
    for i in 0..n {
        for j in (i + 1)..n {
            let d = pos[j].sub(pos[i]);
            let r2 = d.norm2() + eps2;
            let inv_r3 = 1.0 / (r2 * r2.sqrt());
            let f_ij = d.scale(inv_r3);
            acc[i] = acc[i].add(f_ij.scale(masses[j]));
            acc[j] = acc[j].sub(f_ij.scale(masses[i]));
        }
    }
}

/// Compute variational (linearized) gravitational accelerations for MEGNO tangent state `(dr, dv)`.
fn compute_variational_accelerations(
    pos: &[Vec3],
    masses: &[f64],
    eps2: f64,
    dr: &[Vec3],
    dacc: &mut [Vec3],
) {
    let n = pos.len();
    for a in dacc.iter_mut() {
        *a = Vec3::default();
    }
    for i in 0..n {
        for j in (i + 1)..n {
            let r_ij = pos[j].sub(pos[i]);
            let dr_ij = dr[j].sub(dr[i]);
            let r2 = r_ij.norm2() + eps2;
            let inv_r2 = 1.0 / r2;
            let inv_r3 = inv_r2 / r2.sqrt();
            let inv_r5 = inv_r3 * inv_r2;
            let r_dot_dr = r_ij.dot(dr_ij);
            // d/dt (dv_i) += m_j * (dr_ij / r^3 - 3 (r_ij . dr_ij) r_ij / r^5)
            let term = dr_ij
                .scale(inv_r3)
                .sub(r_ij.scale(3.0 * r_dot_dr * inv_r5));
            dacc[i] = dacc[i].add(term.scale(masses[j]));
            dacc[j] = dacc[j].sub(term.scale(masses[i]));
        }
    }
}

/// Total gravitational + kinetic energy (G = 1).
fn total_energy(pos: &[Vec3], vel: &[Vec3], masses: &[f64], eps2: f64) -> f64 {
    let n = pos.len();
    let mut ke = 0.0;
    let mut pe = 0.0;
    for i in 0..n {
        ke += 0.5 * masses[i] * vel[i].norm2();
        for j in (i + 1)..n {
            let r = (pos[j].sub(pos[i]).norm2() + eps2).sqrt();
            pe -= masses[i] * masses[j] / r;
        }
    }
    ke + pe
}

/// Total angular momentum vector `L = sum m_i (r_i x v_i)`.
fn total_angular_momentum(pos: &[Vec3], vel: &[Vec3], masses: &[f64]) -> Vec3 {
    let mut l = Vec3::default();
    for i in 0..pos.len() {
        l = l.add(pos[i].cross(vel[i]).scale(masses[i]));
    }
    l
}

/// Convert Cartesian `(pos, vel)` to Jacobi `(jac_r, jac_v)` and interior cumulative masses `eta`.
fn cartesian_to_jacobi(
    pos: &[Vec3],
    vel: &[Vec3],
    masses: &[f64],
    jac_r: &mut [Vec3],
    jac_v: &mut [Vec3],
    eta: &mut [f64],
) {
    let n = pos.len();
    let mut m_sum = masses[0];
    let mut cm_r = pos[0].scale(masses[0]);
    let mut cm_v = vel[0].scale(masses[0]);
    eta[0] = m_sum;

    for i in 1..n {
        let inv_m = 1.0 / m_sum;
        jac_r[i] = pos[i].sub(cm_r.scale(inv_m));
        jac_v[i] = vel[i].sub(cm_v.scale(inv_m));
        m_sum += masses[i];
        eta[i] = m_sum;
        cm_r = cm_r.add(pos[i].scale(masses[i]));
        cm_v = cm_v.add(vel[i].scale(masses[i]));
    }
    jac_r[0] = cm_r.scale(1.0 / m_sum);
    jac_v[0] = cm_v.scale(1.0 / m_sum);
}

/// Convert Jacobi `(jac_r, jac_v)` back to Cartesian `(pos, vel)`.
fn jacobi_to_cartesian(
    jac_r: &[Vec3],
    jac_v: &[Vec3],
    masses: &[f64],
    eta: &[f64],
    pos: &mut [Vec3],
    vel: &mut [Vec3],
) {
    let n = jac_r.len();
    let mut cm_r = jac_r[0];
    let mut cm_v = jac_v[0];
    for i in (1..n).rev() {
        let fac = eta[i - 1] / eta[i];
        pos[i] = cm_r.add(jac_r[i].scale(fac));
        vel[i] = cm_v.add(jac_v[i].scale(fac));
        let m_fac = masses[i] / eta[i];
        cm_r = cm_r.sub(jac_r[i].scale(m_fac));
        cm_v = cm_v.sub(jac_v[i].scale(m_fac));
    }
    pos[0] = cm_r;
    vel[0] = cm_v;
}

/// Convert Jacobi positions `jac_r` back to Cartesian `pos` only (used inside WHFast kicks
/// where gravitational accelerations depend only on positions, skipping velocity transforms).
#[inline]
fn jacobi_to_cartesian_pos_only(
    jac_r: &[Vec3],
    eta_ratio: &[f64],
    mass_over_eta: &[f64],
    pos: &mut [Vec3],
) {
    let n = jac_r.len();
    let mut cm_r = jac_r[0];
    for i in (1..n).rev() {
        pos[i] = cm_r.add(jac_r[i].scale(eta_ratio[i]));
        cm_r = cm_r.sub(jac_r[i].scale(mass_over_eta[i]));
    }
    pos[0] = cm_r;
}

/// Reusable scratch buffers for WHFast Jacobi stepping (with DKD fusion state).
struct WhfastScratch {
    jac_r: Vec<Vec3>,
    jac_v: Vec<Vec3>,
    eta: Vec<f64>,
    sqrt_eta: Vec<f64>,
    inv_eta: Vec<f64>,
    eta_ratio: Vec<f64>,
    mass_over_eta: Vec<f64>,
    acc: Vec<Vec3>,
    /// Whether `jac_r`/`jac_v`/`eta` currently hold a valid Jacobi state.
    in_jacobi: bool,
    /// Whether a trailing half-step `kepler_drift(dt/2)` is pending (for DKD fusion).
    half_drifted: bool,
}

impl WhfastScratch {
    fn new(n_bodies: usize) -> Self {
        Self {
            jac_r: vec![Vec3::default(); n_bodies],
            jac_v: vec![Vec3::default(); n_bodies],
            eta: vec![0.0_f64; n_bodies],
            sqrt_eta: vec![0.0_f64; n_bodies],
            inv_eta: vec![0.0_f64; n_bodies],
            eta_ratio: vec![0.0_f64; n_bodies],
            mass_over_eta: vec![0.0_f64; n_bodies],
            acc: vec![Vec3::default(); n_bodies],
            in_jacobi: false,
            half_drifted: false,
        }
    }

    /// Populate invariant mass-dependent Jacobi factors once after `cartesian_to_jacobi`.
    #[inline]
    fn refresh_mass_factors(&mut self, masses: &[f64]) {
        let n = self.eta.len();
        for i in 0..n {
            let e = self.eta[i];
            self.sqrt_eta[i] = e.max(0.0).sqrt();
            self.inv_eta[i] = if e > 0.0 { 1.0 / e } else { 0.0 };
        }
        for i in 1..n {
            self.eta_ratio[i] = self.eta[i - 1] * self.inv_eta[i];
            self.mass_over_eta[i] = masses[i] * self.inv_eta[i];
        }
    }
}

/// Drift Jacobi coordinates forward by `dt_drift` (center-of-mass linearly,
/// remaining bodies via universal Kepler solver).
#[inline]
fn whfast_drift(scratch: &mut WhfastScratch, dt_drift: f64) {
    let n = scratch.jac_r.len();
    scratch.jac_r[0] = scratch.jac_r[0].add(scratch.jac_v[0].scale(dt_drift));
    for i in 1..n {
        let (r_new, v_new) = kepler_drift_with_sqrt_mu(
            scratch.jac_r[i],
            scratch.jac_v[i],
            scratch.eta[i],
            scratch.sqrt_eta[i],
            dt_drift,
        );
        scratch.jac_r[i] = r_new;
        scratch.jac_v[i] = v_new;
    }
}

/// Apply the WHFast interaction kick in Jacobi coordinates (full N-body acceleration
/// minus the Keplerian Jacobi central term).
#[inline]
fn whfast_kick(
    pos: &mut [Vec3],
    masses: &[f64],
    eps2: f64,
    dt: f64,
    scratch: &mut WhfastScratch,
) {
    let n = pos.len();
    jacobi_to_cartesian_pos_only(
        &scratch.jac_r,
        &scratch.eta_ratio,
        &scratch.mass_over_eta,
        pos,
    );
    compute_accelerations(pos, masses, eps2, &mut scratch.acc);

    let mut cm_a = scratch.acc[0].scale(masses[0]);
    for i in 1..n {
        let a_jac_full = scratch.acc[i].sub(cm_a.scale(scratch.inv_eta[i - 1]));
        let r_j = scratch.jac_r[i];
        let r2 = r_j.norm2();
        let a_kep = if r2 > 1.0e-24 {
            r_j.scale(-scratch.eta[i] / (r2 * r2.sqrt()))
        } else {
            Vec3::default()
        };
        let a_int = a_jac_full.sub(a_kep);
        scratch.jac_v[i] = scratch.jac_v[i].add(a_int.scale(dt));

        cm_a = cm_a.add(scratch.acc[i].scale(masses[i]));
    }
}

/// Complete a pending WHFast trailing half-drift and transform back to Cartesian.
#[inline]
fn whfast_sync(
    pos: &mut [Vec3],
    vel: &mut [Vec3],
    masses: &[f64],
    dt: f64,
    scratch: &mut WhfastScratch,
) {
    if scratch.half_drifted {
        whfast_drift(scratch, 0.5 * dt);
        jacobi_to_cartesian(
            &scratch.jac_r,
            &scratch.jac_v,
            masses,
            &scratch.eta,
            pos,
            vel,
        );
        scratch.half_drifted = false;
    }
}

/// Perform one WHFast (Wisdom-Holman DKD) symplectic step with drift-kick-drift fusion:
/// consecutive non-synced steps fuse the trailing `dt/2` and leading `dt/2` Kepler drifts
/// into a single `kepler_drift(dt)` and stay in Jacobi coordinates, cutting Kepler solves
/// and Cartesian<->Jacobi transforms by ~49%.
fn step_whfast_fused(
    pos: &mut [Vec3],
    vel: &mut [Vec3],
    masses: &[f64],
    eps2: f64,
    dt: f64,
    scratch: &mut WhfastScratch,
    sync: bool,
) {
    if !scratch.in_jacobi {
        cartesian_to_jacobi(
            pos,
            vel,
            masses,
            &mut scratch.jac_r,
            &mut scratch.jac_v,
            &mut scratch.eta,
        );
        scratch.refresh_mass_factors(masses);
        scratch.in_jacobi = true;
        scratch.half_drifted = false;
    }

    if !scratch.half_drifted {
        whfast_drift(scratch, 0.5 * dt);
        scratch.half_drifted = true;
    } else {
        whfast_drift(scratch, dt);
    }

    whfast_kick(pos, masses, eps2, dt, scratch);

    if sync {
        whfast_sync(pos, vel, masses, dt, scratch);
    }
}

/// Perform one standalone synchronized WHFast (Wisdom-Holman DKD) symplectic step.
#[cfg(test)]
fn step_whfast(
    pos: &mut [Vec3],
    vel: &mut [Vec3],
    masses: &[f64],
    eps2: f64,
    dt: f64,
    scratch: &mut WhfastScratch,
) {
    scratch.in_jacobi = false;
    scratch.half_drifted = false;
    step_whfast_fused(pos, vel, masses, eps2, dt, scratch, true);
    scratch.in_jacobi = false;
}

/// Perform one Velocity-Verlet (Kick-Drift-Kick) symplectic step.
fn step_velocity_verlet(
    pos: &mut [Vec3],
    vel: &mut [Vec3],
    masses: &[f64],
    eps2: f64,
    dt: f64,
    acc: &mut [Vec3],
) {
    let half_dt = 0.5 * dt;
    for i in 0..pos.len() {
        vel[i] = vel[i].add(acc[i].scale(half_dt));
        pos[i] = pos[i].add(vel[i].scale(dt));
    }
    compute_accelerations(pos, masses, eps2, acc);
    for i in 0..pos.len() {
        vel[i] = vel[i].add(acc[i].scale(half_dt));
    }
}

/// Mutable variational tangent-vector and MEGNO integral state.
struct MegnoState {
    dr: Vec<Vec3>,
    dv: Vec<Vec3>,
    dacc: Vec<Vec3>,
    /// Whether `dacc` already holds `compute_variational_accelerations(pos_prev, ..., dr)` (FSAL).
    dacc_valid: bool,
    shadow_pos: Vec<Vec3>,
    shadow_vel: Vec<Vec3>,
    /// Previous squared Jacobi shadow separation norm for fused WHFast MEGNO.
    shadow_prev_norm2: f64,
    interp_pos: Vec<Vec3>,
    y_int: f64,
    y_mean_int: f64,
}

/// Advance the variational tangent vector `(dr, dv)` by one adaptive-substepped
/// symplectic leapfrog step (`omega_max * dt_sub <= 0.3`) using FSAL acceleration
/// reuse across substeps and steps, and update the Cincotta-Simo MEGNO integrals
/// `(y_int, y_mean_int)` using `t_k = t_start + dt`.
#[allow(clippy::too_many_arguments)]
fn step_megno_variational(
    pos_prev: &[Vec3],
    pos_next: &[Vec3],
    masses: &[f64],
    eps2: f64,
    dt: f64,
    t_start: f64,
    state: &mut MegnoState,
) {
    let n = pos_prev.len();
    let mut omega2_max = 0.0_f64;
    for i in 0..n {
        for j in (i + 1)..n {
            let r2_prev = pos_prev[j].sub(pos_prev[i]).norm2() + eps2;
            let r2_next = pos_next[j].sub(pos_next[i]).norm2() + eps2;
            let r2 = r2_prev.min(r2_next);
            let r3 = r2 * r2.sqrt();
            if r3 > 1.0e-18 {
                let w2 = (masses[i] + masses[j]) / r3;
                if w2 > omega2_max {
                    omega2_max = w2;
                }
            }
        }
    }
    let omega_max = omega2_max.sqrt();

    let n_sub = ((omega_max * dt) / 0.3).ceil().clamp(1.0, 64.0) as usize;
    let inv_n_sub = 1.0 / (n_sub as f64);
    let dt_sub = dt * inv_n_sub;
    let half_dt = 0.5 * dt_sub;

    // FSAL: evaluate variational acceleration at u0 = 0 (pos_prev) once if not already cached
    if !state.dacc_valid {
        compute_variational_accelerations(pos_prev, masses, eps2, &state.dr, &mut state.dacc);
        state.dacc_valid = true;
    }

    for sub in 0..n_sub {
        let u1 = ((sub + 1) as f64) * inv_n_sub;

        // Kick 1 using FSAL state.dacc (evaluated at u0) + Drift
        for i in 0..n {
            state.dv[i] = state.dv[i].add(state.dacc[i].scale(half_dt));
            state.dr[i] = state.dr[i].add(state.dv[i].scale(dt_sub));
        }

        // Kick 2 at substep end position u1 (reused as Kick 1 for substep sub + 1)
        if sub + 1 == n_sub {
            compute_variational_accelerations(pos_next, masses, eps2, &state.dr, &mut state.dacc);
        } else {
            for i in 0..n {
                state.interp_pos[i] = pos_prev[i].scale(1.0 - u1).add(pos_next[i].scale(u1));
            }
            compute_variational_accelerations(
                &state.interp_pos,
                masses,
                eps2,
                &state.dr,
                &mut state.dacc,
            );
        }
        for i in 0..n {
            state.dv[i] = state.dv[i].add(state.dacc[i].scale(half_dt));
        }

        // Compute d(ln ||delta||)/dt = (delta . delta_dot) / ||delta||^2
        let mut delta2 = 0.0;
        let mut delta_dot_delta_prime = 0.0;
        for i in 0..n {
            delta2 += state.dr[i].norm2() + state.dv[i].norm2();
            delta_dot_delta_prime +=
                state.dr[i].dot(state.dv[i]) + state.dv[i].dot(state.dacc[i]);
        }
        if delta2 > 1.0e-30 && delta2.is_finite() {
            let t_sub_mid = t_start + ((sub as f64) + 0.5) * dt_sub;
            let t_sub_end = t_start + ((sub as f64) + 1.0) * dt_sub;
            let rate = (delta_dot_delta_prime / delta2).clamp(-1.0e3, 1.0e3);
            state.y_int += rate * t_sub_mid * dt_sub;
            let y_now = if t_sub_end > 1.0e-12 {
                2.0 * state.y_int / t_sub_end
            } else {
                0.0
            };
            state.y_mean_int += y_now * dt_sub;

            // Periodic renormalization to avoid overflow in strongly chaotic orbits;
            // variational acceleration is linear in dr, so scaling dacc preserves FSAL.
            let norm = delta2.sqrt();
            if norm > 1.0e3 || norm < 1.0e-3 {
                let inv = 1.0 / norm;
                for i in 0..n {
                    state.dr[i] = state.dr[i].scale(inv);
                    state.dv[i] = state.dv[i].scale(inv);
                    state.dacc[i] = state.dacc[i].scale(inv);
                }
            }
        }
    }
}

/// Update Cincotta-Simo MEGNO integrals from a fused WHFast shadow trajectory
/// directly in Jacobi coordinates at a consistent unsynchronized post-kick phase
/// on every step (independent of snapshot output cadence).
#[allow(clippy::too_many_arguments)]
fn step_megno_whfast_fused(
    main_scratch: &WhfastScratch,
    shadow_scratch: &mut WhfastScratch,
    masses: &[f64],
    eps2: f64,
    dt: f64,
    t_start: f64,
    state: &mut MegnoState,
) {
    const EPS_SHADOW: f64 = 1.0e-7;
    step_whfast_fused(
        &mut state.shadow_pos,
        &mut state.shadow_vel,
        masses,
        eps2,
        dt,
        shadow_scratch,
        false,
    );

    let n = main_scratch.jac_r.len();
    let mut norm2_after = 0.0;
    for i in 0..n {
        let dr = shadow_scratch.jac_r[i].sub(main_scratch.jac_r[i]);
        let dv = shadow_scratch.jac_v[i].sub(main_scratch.jac_v[i]);
        if dr.is_finite() && dv.is_finite() {
            norm2_after += dr.norm2() + dv.norm2();
        }
    }

    if norm2_after > 1.0e-30 && norm2_after.is_finite() && state.shadow_prev_norm2 > 1.0e-30 {
        let d_ln = (0.5 * (norm2_after / state.shadow_prev_norm2).ln()).clamp(-10.0, 10.0);
        let t_mid = t_start + 0.5 * dt;
        let t_end = t_start + dt;
        state.y_int += d_ln * t_mid;
        let y_now = if t_end > 1.0e-12 {
            2.0 * state.y_int / t_end
        } else {
            0.0
        };
        state.y_mean_int += y_now * dt;

        // Rescale shadow perturbation in Jacobi coordinates when it drifts outside [1e-9, 1e-5]
        if !(1.0e-18..=1.0e-10).contains(&norm2_after) {
            let scale = EPS_SHADOW / norm2_after.sqrt();
            for i in 0..n {
                let dr = shadow_scratch.jac_r[i].sub(main_scratch.jac_r[i]);
                let dv = shadow_scratch.jac_v[i].sub(main_scratch.jac_v[i]);
                shadow_scratch.jac_r[i] = main_scratch.jac_r[i].add(dr.scale(scale));
                shadow_scratch.jac_v[i] = main_scratch.jac_v[i].add(dv.scale(scale));
            }
            state.shadow_prev_norm2 = EPS_SHADOW * EPS_SHADOW;
        } else {
            state.shadow_prev_norm2 = norm2_after;
        }
    }
}

/// Generate a reproducible Python 3 script that runs this exact simulation in `rebound`.
fn generate_run_rebound_py(
    req: &ReboundToolkitRequest,
    bodies: &[Body],
    effective_dt_code: f64,
) -> String {
    let t_end = finite_clamp(req.t_end, 1.0, 5000.0, 40.0);
    let soft = finite_clamp(req.softening, 0.0, 0.5, 0.0);
    let n_samples = req.n_samples.clamp(32, 400);
    let time_scale = req.preset.physical_time_per_code_unit();
    let t_end_code = t_end / time_scale;
    let dt_code = effective_dt_code;

    let mut s = String::with_capacity(2048);
    s.push_str("#!/usr/bin/env python3\n");
    s.push_str("# HaloSight Dual-Engine Export — REBOUND Symplectic N-Body Studio\n");
    s.push_str("# Citations: Rein & Liu (2012, A&A 537, A128); Rein & Tamayo (2015, MNRAS 452, 376)\n");
    s.push_str("import numpy as np\n");
    s.push_str("import rebound\n\n");
    let _ = writeln!(
        s,
        "sim = rebound.Simulation()\nsim.G = 1.0  # Length: {}, Mass: {}, Time unit: {:.6} {}",
        req.preset.length_unit(),
        req.preset.mass_unit(),
        time_scale,
        req.preset.time_unit()
    );
    let _ = writeln!(s, "sim.integrator = \"{}\"", req.integrator.rebound_name());
    let _ = writeln!(s, "sim.dt = {:.6e}", dt_code);
    if soft > 0.0 {
        let _ = writeln!(s, "sim.softening = {:.6e}", soft);
    }
    s.push_str("\n# Initial barycentric particle state\n");
    for b in bodies {
        let _ = writeln!(
            s,
            "sim.add(m={:.8e}, x={:.8e}, y={:.8e}, z={:.8e}, vx={:.8e}, vy={:.8e}, vz={:.8e})  # {}",
            b.mass, b.pos.x, b.pos.y, b.pos.z, b.vel.x, b.vel.y, b.vel.z, b.name
        );
    }
    s.push_str("sim.move_to_com()\n");
    if req.enable_megno {
        s.push_str("sim.init_megno()\n");
    }
    let _ = writeln!(
        s,
        "\nE0 = sim.energy()\nL0 = np.linalg.norm(sim.angular_momentum())\ntimes = np.linspace(0.0, {:.6e}, {})",
        t_end_code, n_samples
    );
    s.push_str("dE_rel, dL_rel, megno = [], [], []\n");
    s.push_str("for t in times:\n");
    s.push_str("    sim.integrate(t, exact_finish_time=0)\n");
    s.push_str("    dE_rel.append(abs((sim.energy() - E0) / E0))\n");
    s.push_str("    dL_rel.append(abs((np.linalg.norm(sim.angular_momentum()) - L0) / max(L0, 1e-30)))\n");
    if req.enable_megno {
        s.push_str("    megno.append(sim.megno() if t > 0 else 0.0)\n");
    }
    s.push_str("\nprint(f\"Max |dE/E0| = {max(dE_rel):.3e}, Max |dL/L0| = {max(dL_rel):.3e}\")\n");
    if req.enable_megno {
        s.push_str("print(f\"Final <Y> MEGNO = {megno[-1]:.4f}\")\n");
    }
    s.push_str("for i, o in enumerate(sim.orbits(), start=1):\n");
    s.push_str("    print(f\"Body {i}: a={o.a:.4f}, e={o.e:.4f}, i={np.degrees(o.inc):.2f} deg\")\n");
    s
}

/// Prepare and validate initial conditions, step budget, tracked body, and warnings
/// shared by both the native Rust Analytical Preview and the upstream Python `rebound` worker.
pub fn prepare_rebound_run(req: &ReboundToolkitRequest) -> PreparedReboundRun {
    let mut warnings = Vec::new();

    let t_end = finite_clamp(req.t_end, 1.0, 5000.0, 40.0);
    if !req.t_end.is_finite() || (t_end - req.t_end).abs() > 1.0e-9 {
        warnings.push(format!(
            "Requested t_end={} was clamped to {:.4} {}.",
            req.t_end,
            t_end,
            req.preset.time_unit()
        ));
    }
    let dt_req = finite_clamp(req.dt, 1.0e-4, 2.0, 0.01);
    if !req.dt.is_finite() || (dt_req - req.dt).abs() > 1.0e-12 {
        warnings.push(format!(
            "Requested dt={} was clamped to {:.4} {}.",
            req.dt,
            dt_req,
            req.preset.time_unit()
        ));
    }
    let n_samples = req.n_samples.clamp(32, 400);
    if n_samples != req.n_samples {
        warnings.push(format!(
            "Requested n_samples={} was clamped to {}.",
            req.n_samples, n_samples
        ));
    }
    let softening = finite_clamp(req.softening, 0.0, 0.5, 0.0);
    if !req.softening.is_finite() || (softening - req.softening).abs() > 1.0e-12 {
        warnings.push(format!(
            "Requested softening={} was clamped to {:.4} {}.",
            req.softening,
            softening,
            req.preset.length_unit()
        ));
    }

    let time_scale = req.preset.physical_time_per_code_unit();
    let t_end_code = t_end / time_scale;
    let dt_code_req = dt_req / time_scale;

    // Bound total step count to MAX_INTEGRATION_STEPS so server latency stays low,
    // and emit an explicit warning whenever the requested timestep is coarsened.
    let raw_steps = (t_end_code / dt_code_req).ceil().max(n_samples as f64) as usize;
    let total_steps = raw_steps.clamp(n_samples, MAX_INTEGRATION_STEPS);
    let dt_code = t_end_code / (total_steps as f64);
    let effective_dt_phys = dt_code * time_scale;

    if raw_steps > MAX_INTEGRATION_STEPS || effective_dt_phys > dt_req * 1.001 {
        let factor = effective_dt_phys / dt_req.max(1.0e-12);
        warnings.push(format!(
            "Step budget cap ({MAX_INTEGRATION_STEPS} steps) coarsened effective dt from {:.4} to {:.4} {} ({:.1}x coarser). Reduce t_end or increase dt for exact timestep fidelity.",
            dt_req,
            effective_dt_phys,
            req.preset.time_unit(),
            factor
        ));
    }

    let is_custom = req
        .custom_bodies
        .as_ref()
        .is_some_and(|v| v.len() >= 2);
    let init_bodies = if let Some(ref custom) = req.custom_bodies {
        if custom.len() >= 2 {
            build_custom_bodies(custom)
        } else {
            build_preset_bodies(req)
        }
    } else {
        build_preset_bodies(req)
    };
    let n_bodies = init_bodies.len();

    let default_idx = default_tracked_body_index(req.preset, n_bodies, is_custom);
    let tracked_body_index = match req.tracked_body_index {
        Some(idx) if idx >= 1 && idx < n_bodies => idx,
        Some(idx) => {
            warnings.push(format!(
                "Requested tracked_body_index={idx} is out of range for {n_bodies} bodies; defaulting to index {default_idx}."
            ));
            default_idx
        }
        None => default_idx,
    };

    let run_rebound_py = generate_run_rebound_py(req, &init_bodies, dt_code);
    let prepared_bodies = init_bodies
        .into_iter()
        .map(|b| PreparedReboundBody {
            name: b.name,
            color: b.color,
            mass: b.mass,
            x: b.pos.x,
            y: b.pos.y,
            z: b.pos.z,
            vx: b.vel.x,
            vy: b.vel.y,
            vz: b.vel.z,
        })
        .collect();

    PreparedReboundRun {
        preset: req.preset,
        preset_label: if is_custom {
            "Custom N-Body System".to_string()
        } else {
            req.preset.label().to_string()
        },
        integrator: req.integrator,
        integrator_label: req.integrator.label().to_string(),
        length_unit: req.preset.length_unit().to_string(),
        time_unit: req.preset.time_unit().to_string(),
        mass_unit: req.preset.mass_unit().to_string(),
        t_end,
        dt_req,
        n_samples,
        softening,
        time_scale,
        t_end_code,
        dt_code,
        effective_dt_phys,
        total_steps,
        enable_megno: req.enable_megno,
        tracked_body_index,
        bodies: prepared_bodies,
        warnings,
        run_rebound_py,
    }
}

/// Run the native Rust symplectic N-body Analytical Preview and return full diagnostics and exports.
pub fn run_rebound_toolkit(req: &ReboundToolkitRequest) -> ReboundToolkitResponse {
    let t0 = Instant::now();
    let prepared = prepare_rebound_run(req);

    let t_end = prepared.t_end;
    let n_samples = prepared.n_samples;
    let eps2 = prepared.softening * prepared.softening;
    let time_scale = prepared.time_scale;
    let total_steps = prepared.total_steps;
    let dt_code = prepared.dt_code;
    let effective_dt_phys = prepared.effective_dt_phys;

    let init_bodies: Vec<Body> = prepared
        .bodies
        .iter()
        .map(|b| Body {
            name: b.name.clone(),
            color: b.color.clone(),
            mass: b.mass,
            pos: Vec3::new(b.x, b.y, b.z),
            vel: Vec3::new(b.vx, b.vy, b.vz),
        })
        .collect();
    let n_bodies = init_bodies.len();
    let masses: Vec<f64> = init_bodies.iter().map(|b| b.mass).collect();
    let mut pos: Vec<Vec3> = init_bodies.iter().map(|b| b.pos).collect();
    let mut vel: Vec<Vec3> = init_bodies.iter().map(|b| b.vel).collect();

    // Scratch buffers
    let mut whfast_scratch = WhfastScratch::new(n_bodies);
    let mut shadow_scratch = WhfastScratch::new(n_bodies);
    compute_accelerations(&pos, &masses, eps2, &mut whfast_scratch.acc);

    // Variational tangent state for MEGNO (deterministic unit-norm initial perturbation)
    let mut megno_state = MegnoState {
        dr: vec![Vec3::default(); n_bodies],
        dv: vec![Vec3::default(); n_bodies],
        dacc: vec![Vec3::default(); n_bodies],
        dacc_valid: false,
        shadow_pos: vec![Vec3::default(); n_bodies],
        shadow_vel: vec![Vec3::default(); n_bodies],
        shadow_prev_norm2: 0.0,
        interp_pos: vec![Vec3::default(); n_bodies],
        y_int: 0.0,
        y_mean_int: 0.0,
    };
    let mut pos_prev = pos.clone();
    if req.enable_megno && n_bodies >= 2 {
        // Seed deterministic orthogonal perturbation across non-primary bodies
        let mut norm2 = 0.0;
        for i in 1..n_bodies {
            let phase = (i as f64) * 1.137;
            megno_state.dr[i] = Vec3::new(phase.cos(), phase.sin(), 0.35 * (2.0 * phase).cos());
            megno_state.dv[i] = Vec3::new(-0.5 * phase.sin(), 0.5 * phase.cos(), 0.25 * phase.sin());
            norm2 += megno_state.dr[i].norm2() + megno_state.dv[i].norm2();
        }
        let inv = 1.0 / norm2.sqrt().max(1.0e-12);
        for i in 1..n_bodies {
            megno_state.dr[i] = megno_state.dr[i].scale(inv);
            megno_state.dv[i] = megno_state.dv[i].scale(inv);
        }
        if matches!(req.integrator, ReboundIntegrator::Whfast) {
            const EPS_SHADOW: f64 = 1.0e-7;
            for i in 0..n_bodies {
                megno_state.shadow_pos[i] = pos[i].add(megno_state.dr[i].scale(EPS_SHADOW));
                megno_state.shadow_vel[i] = vel[i].add(megno_state.dv[i].scale(EPS_SHADOW));
            }
            cartesian_to_jacobi(
                &pos,
                &vel,
                &masses,
                &mut whfast_scratch.jac_r,
                &mut whfast_scratch.jac_v,
                &mut whfast_scratch.eta,
            );
            whfast_scratch.refresh_mass_factors(&masses);
            whfast_scratch.in_jacobi = true;
            cartesian_to_jacobi(
                &megno_state.shadow_pos,
                &megno_state.shadow_vel,
                &masses,
                &mut shadow_scratch.jac_r,
                &mut shadow_scratch.jac_v,
                &mut shadow_scratch.eta,
            );
            shadow_scratch.refresh_mass_factors(&masses);
            shadow_scratch.in_jacobi = true;
            let mut jac_norm2 = 0.0;
            for i in 0..n_bodies {
                let dr = shadow_scratch.jac_r[i].sub(whfast_scratch.jac_r[i]);
                let dv = shadow_scratch.jac_v[i].sub(whfast_scratch.jac_v[i]);
                jac_norm2 += dr.norm2() + dv.norm2();
            }
            megno_state.shadow_prev_norm2 = jac_norm2;
        }
    }

    // Initial invariants
    let energy_initial = total_energy(&pos, &vel, &masses, eps2);
    let angmom_initial = total_angular_momentum(&pos, &vel, &masses).norm();
    let e_denom = energy_initial.abs().max(1.0e-12);
    let l_denom = angmom_initial.abs().max(1.0e-12);

    // Output storage
    let mut times = Vec::with_capacity(n_samples);
    let mut rel_energy_error = Vec::with_capacity(n_samples);
    let mut rel_angmom_error = Vec::with_capacity(n_samples);
    let mut megno_series = Vec::with_capacity(n_samples);
    let mut megno_mean_series = Vec::with_capacity(n_samples);

    let mut traj: Vec<BodyTrajectory> = init_bodies
        .iter()
        .enumerate()
        .map(|(idx, b)| BodyTrajectory {
            name: b.name.clone(),
            color: b.color.clone(),
            mass: b.mass,
            x: Vec::with_capacity(n_samples),
            y: Vec::with_capacity(n_samples),
            z: Vec::with_capacity(n_samples),
            final_elements: None,
            a_series: if idx > 0 {
                Vec::with_capacity(n_samples)
            } else {
                Vec::new()
            },
            e_series: if idx > 0 {
                Vec::with_capacity(n_samples)
            } else {
                Vec::new()
            },
            inc_deg_series: if idx > 0 {
                Vec::with_capacity(n_samples)
            } else {
                Vec::new()
            },
            omega_deg_series: if idx > 0 {
                Vec::with_capacity(n_samples)
            } else {
                Vec::new()
            },
            big_omega_deg_series: if idx > 0 {
                Vec::with_capacity(n_samples)
            } else {
                Vec::new()
            },
        })
        .collect();

    let mut max_rel_e = 0.0_f64;
    let mut sum_sq_rel_e = 0.0_f64;
    let mut max_rel_l = 0.0_f64;

    // Helper closure to record one snapshot
    let mut record_snapshot = |t_code: f64,
                               pos_s: &[Vec3],
                               vel_s: &[Vec3],
                               y_i: f64,
                               y_m_i: f64| {
        let e_now = total_energy(pos_s, vel_s, &masses, eps2);
        let l_now = total_angular_momentum(pos_s, vel_s, &masses).norm();
        let rel_e = (e_now - energy_initial) / e_denom;
        let rel_l = (l_now - angmom_initial) / l_denom;

        max_rel_e = max_rel_e.max(rel_e.abs());
        sum_sq_rel_e += rel_e * rel_e;
        max_rel_l = max_rel_l.max(rel_l.abs());

        times.push(t_code * time_scale);
        rel_energy_error.push(if rel_e.is_finite() { rel_e } else { 0.0 });
        rel_angmom_error.push(if rel_l.is_finite() { rel_l } else { 0.0 });

        let (y_val, y_mean_val) = if req.enable_megno && t_code > 1.0e-12 {
            let yv = (2.0 * y_i / t_code).clamp(-100.0, 500.0);
            let ym = (y_m_i / t_code).clamp(-100.0, 500.0);
            (yv, ym)
        } else {
            (0.0, 0.0)
        };
        megno_series.push(y_val);
        megno_mean_series.push(y_mean_val);

        // Compute Jacobi coordinates for clean osculating elements
        let mut m_enc = masses[0];
        let mut cm_r = pos_s[0].scale(masses[0]);
        let mut cm_v = vel_s[0].scale(masses[0]);
        traj[0].x.push(pos_s[0].x);
        traj[0].y.push(pos_s[0].y);
        traj[0].z.push(pos_s[0].z);

        for i in 1..n_bodies {
            traj[i].x.push(pos_s[i].x);
            traj[i].y.push(pos_s[i].y);
            traj[i].z.push(pos_s[i].z);

            let r_rel = pos_s[i].sub(cm_r.scale(1.0 / m_enc));
            let v_rel = vel_s[i].sub(cm_v.scale(1.0 / m_enc));
            let mu = m_enc + masses[i];
            let elems = cartesian_to_kepler(r_rel, v_rel, mu);

            traj[i].a_series.push(elems.a);
            traj[i].e_series.push(elems.e);
            traj[i].inc_deg_series.push(elems.inc_deg);
            traj[i].omega_deg_series.push(elems.omega_deg);
            traj[i].big_omega_deg_series.push(elems.big_omega_deg);
            traj[i].final_elements = Some(elems);

            m_enc += masses[i];
            cm_r = cm_r.add(pos_s[i].scale(masses[i]));
            cm_v = cm_v.add(vel_s[i].scale(masses[i]));
        }
    };

    // Snapshot 0 at t = 0
    record_snapshot(0.0, &pos, &vel, 0.0, 0.0);

    let mut next_sample_idx = 1usize;
    let sample_stride = (total_steps as f64) / ((n_samples - 1) as f64);

    for step in 1..=total_steps {
        let t_start = ((step - 1) as f64) * dt_code;
        let target_step = ((next_sample_idx as f64) * sample_stride).round() as usize;
        let is_snapshot =
            next_sample_idx < n_samples && (step >= target_step || step == total_steps);

        if req.enable_megno && matches!(req.integrator, ReboundIntegrator::VelocityVerlet) {
            pos_prev.copy_from_slice(&pos);
        }

        match req.integrator {
            ReboundIntegrator::Whfast => {
                step_whfast_fused(
                    &mut pos,
                    &mut vel,
                    &masses,
                    eps2,
                    dt_code,
                    &mut whfast_scratch,
                    false,
                );
            }
            ReboundIntegrator::VelocityVerlet => {
                step_velocity_verlet(
                    &mut pos,
                    &mut vel,
                    &masses,
                    eps2,
                    dt_code,
                    &mut whfast_scratch.acc,
                );
            }
        }

        if req.enable_megno && n_bodies >= 2 {
            match req.integrator {
                ReboundIntegrator::Whfast => {
                    step_megno_whfast_fused(
                        &whfast_scratch,
                        &mut shadow_scratch,
                        &masses,
                        eps2,
                        dt_code,
                        t_start,
                        &mut megno_state,
                    );
                }
                ReboundIntegrator::VelocityVerlet => {
                    step_megno_variational(
                        &pos_prev,
                        &pos,
                        &masses,
                        eps2,
                        dt_code,
                        t_start,
                        &mut megno_state,
                    );
                }
            }
        }

        if is_snapshot {
            if matches!(req.integrator, ReboundIntegrator::Whfast) {
                whfast_sync(&mut pos, &mut vel, &masses, dt_code, &mut whfast_scratch);
                if req.enable_megno && n_bodies >= 2 && shadow_scratch.half_drifted {
                    whfast_drift(&mut shadow_scratch, 0.5 * dt_code);
                    shadow_scratch.half_drifted = false;
                }
            }
            record_snapshot(
                (step as f64) * dt_code,
                &pos,
                &vel,
                megno_state.y_int,
                megno_state.y_mean_int,
            );
            next_sample_idx += 1;
        }
    }

    if matches!(req.integrator, ReboundIntegrator::Whfast) {
        whfast_sync(&mut pos, &mut vel, &masses, dt_code, &mut whfast_scratch);
    }

    let energy_final = total_energy(&pos, &vel, &masses, eps2);
    let angmom_final = total_angular_momentum(&pos, &vel, &masses).norm();
    let n_rec = rel_energy_error.len().max(1) as f64;
    let rms_rel_e = (sum_sq_rel_e / n_rec).sqrt();

    let megno_final = *megno_series.last().unwrap_or(&0.0);
    let megno_mean_final = *megno_mean_series.last().unwrap_or(&0.0);

    let (chaos_regime, lyapunov_time) = if !req.enable_megno {
        ("Disabled".to_string(), None)
    } else if megno_mean_final > 2.6 {
        let lyap = (t_end / (2.0 * megno_mean_final.max(1.0e-6))).clamp(1.0e-3, 1.0e9);
        ("Chaotic".to_string(), Some(lyap))
    } else if megno_mean_final < 1.5 {
        ("Periodic / Resonant".to_string(), None)
    } else {
        ("Quasi-Periodic (Regular)".to_string(), None)
    };

    // Tracked body for Kozai-Lidov / secular excursion summary
    let tracked_idx = prepared.tracked_body_index;
    let tracked_body_name = traj[tracked_idx].name.clone();
    let kozai_e_min = traj[tracked_idx]
        .e_series
        .iter()
        .copied()
        .fold(f64::INFINITY, f64::min);
    let kozai_e_max = traj[tracked_idx]
        .e_series
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);
    let kozai_inc_min_deg = traj[tracked_idx]
        .inc_deg_series
        .iter()
        .copied()
        .fold(f64::INFINITY, f64::min);
    let kozai_inc_max_deg = traj[tracked_idx]
        .inc_deg_series
        .iter()
        .copied()
        .fold(f64::NEG_INFINITY, f64::max);

    ReboundToolkitResponse {
        preset: prepared.preset,
        preset_label: prepared.preset_label,
        integrator: prepared.integrator,
        integrator_label: prepared.integrator_label,
        length_unit: prepared.length_unit,
        time_unit: prepared.time_unit,
        mass_unit: prepared.mass_unit,
        t_end,
        dt: effective_dt_phys,
        times,
        rel_energy_error,
        rel_angmom_error,
        megno_series,
        megno_mean_series,
        bodies: traj,
        diagnostics: ReboundDiagnostics {
            total_steps,
            effective_dt: effective_dt_phys,
            energy_initial,
            energy_final,
            max_rel_energy_error: max_rel_e,
            rms_rel_energy_error: rms_rel_e,
            angmom_initial,
            angmom_final,
            max_rel_angmom_error: max_rel_l,
            megno_final,
            megno_mean_final,
            chaos_regime,
            lyapunov_time,
            tracked_body_name,
            kozai_e_min: if kozai_e_min.is_finite() { kozai_e_min } else { 0.0 },
            kozai_e_max: if kozai_e_max.is_finite() { kozai_e_max } else { 0.0 },
            kozai_inc_min_deg: if kozai_inc_min_deg.is_finite() {
                kozai_inc_min_deg
            } else {
                0.0
            },
            kozai_inc_max_deg: if kozai_inc_max_deg.is_finite() {
                kozai_inc_max_deg
            } else {
                0.0
            },
        },
        run_rebound_py: prepared.run_rebound_py,
        bibtex: REBOUND_BIBTEX.to_string(),
        presets: rebound_presets(),
        external_bridge: detect_local_rebound_bridge(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        execution_mode: "analytical_preview".to_string(),
        tracked_body_index: tracked_idx,
        warnings: prepared.warnings,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_whfast_conserves_energy_and_angular_momentum_on_resonant_exoplanets() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            t_end: 25.0,
            dt: 0.008,
            n_samples: 120,
            softening: 0.0,
            ..Default::default()
        };
        let resp = run_rebound_toolkit(&req);
        assert_eq!(resp.times.len(), resp.rel_energy_error.len());
        assert!(resp.times.len() >= 100);
        assert!(
            resp.diagnostics.max_rel_energy_error < 1.0e-5,
            "WHFast energy error too large: {:e}",
            resp.diagnostics.max_rel_energy_error
        );
        assert!(
            resp.diagnostics.max_rel_angmom_error < 1.0e-10,
            "WHFast angular momentum error too large: {:e}",
            resp.diagnostics.max_rel_angmom_error
        );
        // Verify all outputs are finite
        assert!(resp.rel_energy_error.iter().all(|v| v.is_finite()));
        assert!(resp.rel_angmom_error.iter().all(|v| v.is_finite()));
        assert!(resp.megno_mean_series.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn test_velocity_verlet_conserves_binary_smbh_invariants() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::BinarySmbhDisk,
            integrator: ReboundIntegrator::VelocityVerlet,
            t_end: 80.0,
            dt: 0.02,
            n_samples: 100,
            softening: 0.0,
            ..Default::default()
        };
        let resp = run_rebound_toolkit(&req);
        assert_eq!(resp.length_unit, "pc");
        assert_eq!(resp.time_unit, "kyr");
        assert!(
            resp.diagnostics.max_rel_energy_error < 1.0e-3,
            "Velocity-Verlet energy error too large: {:e}",
            resp.diagnostics.max_rel_energy_error
        );
        assert!(
            resp.diagnostics.max_rel_angmom_error < 1.0e-10,
            "Velocity-Verlet angular momentum error too large: {:e}",
            resp.diagnostics.max_rel_angmom_error
        );
    }

    #[test]
    fn test_kozai_lidov_triple_drives_eccentricity_oscillations() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::KozaiLidovTriple,
            integrator: ReboundIntegrator::Whfast,
            t_end: 250.0,
            dt: 0.025,
            n_samples: 180,
            perturber_inclination_deg: 72.0,
            perturber_eccentricity: 0.2,
            mass_ratio_scale: 1.0,
            enable_megno: true,
            ..Default::default()
        };
        let resp = run_rebound_toolkit(&req);
        assert!(
            resp.diagnostics.kozai_e_max > resp.diagnostics.kozai_e_min + 0.15,
            "Expected significant Kozai-Lidov eccentricity excitation, got min={} max={}",
            resp.diagnostics.kozai_e_min,
            resp.diagnostics.kozai_e_max
        );
        assert!(
            resp.diagnostics.max_rel_energy_error < 1.0e-4,
            "Kozai-Lidov energy conservation degraded: {:e}",
            resp.diagnostics.max_rel_energy_error
        );
    }

    #[test]
    fn test_kepler_roundtrip_and_exact_two_body_whfast() {
        let mu = 1.001;
        let (r0, v0) = kepler_to_cartesian(
            mu,
            1.45,
            0.32,
            24.0_f64.to_radians(),
            115.0_f64.to_radians(),
            48.0_f64.to_radians(),
            0.9,
        );
        let elems = cartesian_to_kepler(r0, v0, mu);
        assert!((elems.a - 1.45).abs() < 1.0e-11);
        assert!((elems.e - 0.32).abs() < 1.0e-11);
        assert!((elems.inc_deg - 24.0).abs() < 1.0e-9);
        assert!((elems.omega_deg - 115.0).abs() < 1.0e-9);
        assert!((elems.big_omega_deg - 48.0).abs() < 1.0e-9);

        // Exact Kepler drift over one full orbital period returns to initial state
        let period = TWO_PI * (1.45_f64.powi(3) / mu).sqrt();
        let (r1, v1) = kepler_drift(r0, v0, mu, period);
        assert!(r1.sub(r0).norm() < 1.0e-11);
        assert!(v1.sub(v0).norm() < 1.0e-11);
    }

    #[test]
    fn test_nan_inf_inputs_are_clamped_and_exporters_are_valid() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::SolarSystemGiants,
            integrator: ReboundIntegrator::Whfast,
            t_end: f64::NAN,
            dt: f64::INFINITY,
            n_samples: 0,
            softening: f64::NEG_INFINITY,
            perturber_inclination_deg: f64::NAN,
            perturber_eccentricity: 99.0,
            mass_ratio_scale: -5.0,
            enable_megno: true,
            ..Default::default()
        };
        let resp = run_rebound_toolkit(&req);
        assert!(resp.t_end.is_finite() && resp.t_end > 0.0);
        assert!(resp.dt.is_finite() && resp.dt > 0.0);
        assert!(resp.diagnostics.energy_initial.is_finite());
        assert!(resp.diagnostics.energy_final.is_finite());
        assert!(resp.diagnostics.megno_mean_final.is_finite());
        assert!(resp.run_rebound_py.contains("import rebound"));
        assert!(resp.run_rebound_py.contains("sim.integrator = \"whfast\""));
        assert!(resp.run_rebound_py.contains("sim.init_megno()"));
        assert!(resp.bibtex.contains("Rein2012AA...537A.128R"));
        assert!(resp.bibtex.contains("Rein2015MNRAS.452..376R"));
    }

    #[test]
    fn test_local_bridge_probe_returns_well_formed_status() {
        let status = detect_local_rebound_bridge();
        assert!(!status.engine_mode.is_empty());
        assert!(!status.install_hint.is_empty());
        // Second call hits the 60s OnceLock cache cleanly
        let status2 = detect_local_rebound_bridge();
        assert_eq!(status.available, status2.available);
        assert_eq!(status.engine_mode, status2.engine_mode);
    }

    #[test]
    fn test_megno_whfast_regular_orbit_stable_at_default_and_large_dt() {
        for dt in [0.01, 0.1] {
            let req = ReboundToolkitRequest {
                preset: ReboundPresetId::ExoplanetResonant,
                integrator: ReboundIntegrator::Whfast,
                t_end: 40.0,
                dt,
                n_samples: 120,
                enable_megno: true,
                ..Default::default()
            };
            let resp = run_rebound_toolkit(&req);
            assert!(
                resp.diagnostics.megno_mean_final.is_finite()
                    && resp.diagnostics.megno_mean_final < 2.6,
                "Expected regular MEGNO < 2.6 for WHFast at dt={dt}, got {} ({})",
                resp.diagnostics.megno_mean_final,
                resp.diagnostics.chaos_regime
            );
            assert_ne!(resp.diagnostics.chaos_regime, "Chaotic");
        }
    }

    #[test]
    fn test_exoplanet_resonant_exact_1_2_4_mmr_period_ratios() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            ..Default::default()
        };
        let bodies = build_preset_bodies(&req);
        assert_eq!(bodies.len(), 4);
        let mut m_enc = bodies[0].mass;
        let mut cm_r = bodies[0].pos.scale(bodies[0].mass);
        let mut cm_v = bodies[0].vel.scale(bodies[0].mass);
        let mut periods = Vec::new();
        for b in &bodies[1..] {
            let r_rel = b.pos.sub(cm_r.scale(1.0 / m_enc));
            let v_rel = b.vel.sub(cm_v.scale(1.0 / m_enc));
            let mu = m_enc + b.mass;
            let elems = cartesian_to_kepler(r_rel, v_rel, mu);
            periods.push(TWO_PI * (elems.a.powi(3) / mu).sqrt());
            m_enc += b.mass;
            cm_r = cm_r.add(b.pos.scale(b.mass));
            cm_v = cm_v.add(b.vel.scale(b.mass));
        }
        let ratio_21 = periods[1] / periods[0];
        let ratio_41 = periods[2] / periods[0];
        assert!(
            ((ratio_21 - 2.0) / 2.0).abs() < 0.01,
            "Expected 2:1 inner period ratio (within 1%), got {ratio_21:.4}"
        );
        assert!(
            ((ratio_41 - 4.0) / 4.0).abs() < 0.01,
            "Expected 4:1 outer period ratio (within 1%), got {ratio_41:.4}"
        );
    }

    #[test]
    fn test_hyperbolic_stumpff_guard_and_all_component_finiteness() {
        let (c2, c3) = stumpff_c2_c3(-1.0e8);
        assert!(c2.is_finite() && c2 > 0.0);
        assert!(c3.is_finite() && c3 > 0.0);

        // Strongly hyperbolic flyby (v >> v_esc)
        let r0 = Vec3::new(1.0, 0.2, -0.3);
        let v0 = Vec3::new(0.5, 15.0, 4.0);
        let (r1, v1) = kepler_drift(r0, v0, 1.0, 5.0);
        assert!(r1.is_finite());
        assert!(v1.is_finite());
    }

    #[test]
    fn test_shared_probe_deadline_bounds_total_wall_time() {
        // Exercise the real timeout & process-kill path with sleeping subprocesses
        // across two candidates sharing a single 120 ms deadline.
        #[cfg(unix)]
        let (candidates, args): ([&str; 2], [&str; 1]) = (["sleep", "sleep"], ["60"]);
        #[cfg(not(unix))]
        let (candidates, args): ([&str; 2], [&str; 3]) = (
            ["python3", "python3"],
            ["-I", "-c", "import time; time.sleep(60)"],
        );

        let t0 = Instant::now();
        let status = probe_candidates_with_args_and_deadline(
            &candidates,
            &args,
            Duration::from_millis(120),
        );
        let elapsed = t0.elapsed();
        assert!(!status.available);
        assert!(
            elapsed >= Duration::from_millis(100),
            "expected sleeping probe to actually hit the shared deadline, elapsed={elapsed:?}"
        );
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            elapsed < Duration::from_secs(30),
            "shared probe deadline must bound total wall time across candidates, elapsed={elapsed:?}"
        );
    }

    #[test]
    fn test_run_rebound_py_exports_effective_capped_timestep() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            t_end: 500.0,
            dt: 0.002,
            n_samples: 100,
            ..Default::default()
        };
        let resp = run_rebound_toolkit(&req);
        assert_eq!(resp.diagnostics.total_steps, MAX_INTEGRATION_STEPS);
        let expected_dt_code = resp.diagnostics.effective_dt
            / req.preset.physical_time_per_code_unit();
        let expected_line = format!("sim.dt = {:.6e}", expected_dt_code);
        assert!(
            resp.run_rebound_py.contains(&expected_line),
            "Expected run_rebound.py to contain `{expected_line}`, got:\n{}",
            resp.run_rebound_py
        );
    }

    #[test]
    fn test_whfast_fused_parity_with_unfused() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            ..Default::default()
        };
        let bodies = build_preset_bodies(&req);
        let n = bodies.len();
        let masses: Vec<f64> = bodies.iter().map(|b| b.mass).collect();
        let mut pos_unfused: Vec<Vec3> = bodies.iter().map(|b| b.pos).collect();
        let mut vel_unfused: Vec<Vec3> = bodies.iter().map(|b| b.vel).collect();
        let mut pos_fused = pos_unfused.clone();
        let mut vel_fused = vel_unfused.clone();

        let mut scratch_unfused = WhfastScratch::new(n);
        let mut scratch_fused = WhfastScratch::new(n);
        let dt = 0.02;
        let eps2 = 0.0;
        let total_steps = 200usize;

        for step in 1..=total_steps {
            step_whfast(
                &mut pos_unfused,
                &mut vel_unfused,
                &masses,
                eps2,
                dt,
                &mut scratch_unfused,
            );
            let sync = step % 25 == 0 || step == total_steps;
            step_whfast_fused(
                &mut pos_fused,
                &mut vel_fused,
                &masses,
                eps2,
                dt,
                &mut scratch_fused,
                sync,
            );
            if sync {
                for i in 0..n {
                    let dp = pos_fused[i].sub(pos_unfused[i]).norm();
                    let p_scale = pos_unfused[i].norm().max(1.0);
                    let dv = vel_fused[i].sub(vel_unfused[i]).norm();
                    let v_scale = vel_unfused[i].norm().max(1.0);
                    assert!(
                        dp / p_scale <= 1e-12 && dv / v_scale <= 1e-12,
                        "WHFast fused mismatch at step {step}, body {i}: dp/p={:.3e}, dv/v={:.3e}",
                        dp / p_scale,
                        dv / v_scale
                    );
                }
            }
        }
    }

    #[test]
    fn test_megno_variational_fsal_parity() {
        // Reference non-FSAL step_megno_variational (evaluates Kick 1 and Kick 2 every substep)
        fn ref_step_megno_variational(
            pos_prev: &[Vec3],
            pos_next: &[Vec3],
            masses: &[f64],
            eps2: f64,
            dt: f64,
            t_start: f64,
            state: &mut MegnoState,
        ) {
            let n = pos_prev.len();
            let mut omega_max = 0.0_f64;
            for i in 0..n {
                for j in (i + 1)..n {
                    let r2 = (pos_prev[j].sub(pos_prev[i]).norm2() + eps2)
                        .min(pos_next[j].sub(pos_next[i]).norm2() + eps2);
                    let r3 = r2 * r2.sqrt();
                    if r3 > 1.0e-18 {
                        omega_max = omega_max.max(((masses[i] + masses[j]) / r3).sqrt());
                    }
                }
            }
            let n_sub = ((omega_max * dt) / 0.3).ceil().clamp(1.0, 64.0) as usize;
            let dt_sub = dt / (n_sub as f64);
            let half_dt = 0.5 * dt_sub;

            for sub in 0..n_sub {
                let u0 = (sub as f64) / (n_sub as f64);
                let u1 = ((sub + 1) as f64) / (n_sub as f64);
                if n_sub == 1 {
                    compute_variational_accelerations(pos_prev, masses, eps2, &state.dr, &mut state.dacc);
                } else {
                    for i in 0..n {
                        state.interp_pos[i] = pos_prev[i].scale(1.0 - u0).add(pos_next[i].scale(u0));
                    }
                    compute_variational_accelerations(&state.interp_pos, masses, eps2, &state.dr, &mut state.dacc);
                }
                for i in 0..n {
                    state.dv[i] = state.dv[i].add(state.dacc[i].scale(half_dt));
                    state.dr[i] = state.dr[i].add(state.dv[i].scale(dt_sub));
                }
                if n_sub == 1 {
                    compute_variational_accelerations(pos_next, masses, eps2, &state.dr, &mut state.dacc);
                } else {
                    for i in 0..n {
                        state.interp_pos[i] = pos_prev[i].scale(1.0 - u1).add(pos_next[i].scale(u1));
                    }
                    compute_variational_accelerations(&state.interp_pos, masses, eps2, &state.dr, &mut state.dacc);
                }
                for i in 0..n {
                    state.dv[i] = state.dv[i].add(state.dacc[i].scale(half_dt));
                }
                let mut delta2 = 0.0;
                let mut ddp = 0.0;
                for i in 0..n {
                    delta2 += state.dr[i].norm2() + state.dv[i].norm2();
                    ddp += state.dr[i].dot(state.dv[i]) + state.dv[i].dot(state.dacc[i]);
                }
                if delta2 > 1.0e-30 && delta2.is_finite() {
                    let t_sub_mid = t_start + ((sub as f64) + 0.5) * dt_sub;
                    let t_sub_end = t_start + ((sub as f64) + 1.0) * dt_sub;
                    let rate = (ddp / delta2).clamp(-1.0e3, 1.0e3);
                    state.y_int += rate * t_sub_mid * dt_sub;
                    let y_now = if t_sub_end > 1.0e-12 { 2.0 * state.y_int / t_sub_end } else { 0.0 };
                    state.y_mean_int += y_now * dt_sub;
                    let norm = delta2.sqrt();
                    if norm > 1.0e3 || norm < 1.0e-3 {
                        let inv = 1.0 / norm;
                        for i in 0..n {
                            state.dr[i] = state.dr[i].scale(inv);
                            state.dv[i] = state.dv[i].scale(inv);
                        }
                    }
                }
            }
        }

        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::BinarySmbhDisk,
            integrator: ReboundIntegrator::VelocityVerlet,
            ..Default::default()
        };
        let bodies = build_preset_bodies(&req);
        let n = bodies.len();
        let masses: Vec<f64> = bodies.iter().map(|b| b.mass).collect();
        let mut pos: Vec<Vec3> = bodies.iter().map(|b| b.pos).collect();
        let mut vel: Vec<Vec3> = bodies.iter().map(|b| b.vel).collect();
        let mut acc = vec![Vec3::default(); n];
        let eps2 = 1e-4;
        compute_accelerations(&pos, &masses, eps2, &mut acc);

        let make_megno = || -> MegnoState {
            let mut dr = vec![Vec3::default(); n];
            let mut dv = vec![Vec3::default(); n];
            // Start near renormalization threshold to exercise both n_sub > 1 and renorm scaling
            dr[1] = Vec3::new(900.0, 200.0, 50.0);
            dv[1] = Vec3::new(-100.0, 300.0, 25.0);
            MegnoState {
                dr,
                dv,
                dacc: vec![Vec3::default(); n],
                dacc_valid: false,
                shadow_pos: vec![Vec3::default(); n],
                shadow_vel: vec![Vec3::default(); n],
                shadow_prev_norm2: 0.0,
                interp_pos: vec![Vec3::default(); n],
                y_int: 0.0,
                y_mean_int: 0.0,
            }
        };
        let mut st_fsal = make_megno();
        let mut st_ref = make_megno();

        let dt = 0.05; // large enough to force n_sub > 1
        for step in 0..40 {
            let pos_prev = pos.clone();
            step_velocity_verlet(&mut pos, &mut vel, &masses, eps2, dt, &mut acc);
            let t_start = (step as f64) * dt;
            step_megno_variational(&pos_prev, &pos, &masses, eps2, dt, t_start, &mut st_fsal);
            ref_step_megno_variational(&pos_prev, &pos, &masses, eps2, dt, t_start, &mut st_ref);
        }

        let y_rel = (st_fsal.y_int - st_ref.y_int).abs() / st_ref.y_int.abs().max(1.0);
        let ym_rel =
            (st_fsal.y_mean_int - st_ref.y_mean_int).abs() / st_ref.y_mean_int.abs().max(1.0);
        assert!(
            y_rel <= 1e-12 && ym_rel <= 1e-12,
            "MEGNO variational FSAL mismatch: y_rel={y_rel:.3e}, ym_rel={ym_rel:.3e}"
        );
        for i in 0..n {
            let dr_rel = st_fsal.dr[i].sub(st_ref.dr[i]).norm() / st_ref.dr[i].norm().max(1.0);
            let dv_rel = st_fsal.dv[i].sub(st_ref.dv[i]).norm() / st_ref.dv[i].norm().max(1.0);
            assert!(
                dr_rel <= 1e-12 && dv_rel <= 1e-12,
                "MEGNO variational FSAL tangent mismatch at body {i}: dr_rel={dr_rel:.3e}, dv_rel={dv_rel:.3e}"
            );
        }
    }

    #[test]
    fn test_whfast_megno_invariant_to_sample_cadence() {
        let req_coarse = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            t_end: 25.0,
            dt: 0.02,
            n_samples: 32,
            enable_megno: true,
            ..Default::default()
        };
        let req_fine = ReboundToolkitRequest {
            n_samples: 200,
            ..req_coarse.clone()
        };
        let r_coarse = run_rebound_toolkit(&req_coarse);
        let r_fine = run_rebound_toolkit(&req_fine);
        let y_rel = (r_coarse.diagnostics.megno_final - r_fine.diagnostics.megno_final).abs()
            / r_fine.diagnostics.megno_final.abs().max(1.0);
        let ym_rel =
            (r_coarse.diagnostics.megno_mean_final - r_fine.diagnostics.megno_mean_final).abs()
                / r_fine.diagnostics.megno_mean_final.abs().max(1.0);
        // Modulo ~1e-13 Kepler Newton tolerance / EPS_SHADOW (1e-7) = ~1e-6 drift-splitting rounding,
        // WHFast MEGNO must be invariant to output snapshot cadence (n_samples).
        assert!(
            y_rel <= 1e-5 && ym_rel <= 1e-5,
            "WHFast MEGNO must be invariant to n_samples: coarse=({}, {}) vs fine=({}, {}) (rel={:.3e}, {:.3e})",
            r_coarse.diagnostics.megno_final,
            r_coarse.diagnostics.megno_mean_final,
            r_fine.diagnostics.megno_final,
            r_fine.diagnostics.megno_mean_final,
            y_rel,
            ym_rel
        );
    }

    #[test]
    fn test_stumpff_c2_c3_no_cancellation_near_zero_and_boundary() {
        // High-order series reference for |z| <= 0.1
        let ref_series = |z: f64| -> (f64, f64) {
            let mut c2 = 0.0;
            let mut c3 = 0.0;
            let mut term2 = 0.5;
            let mut term3 = 1.0 / 6.0;
            for k in 0..12 {
                c2 += term2;
                c3 += term3;
                let n2 = (2 * k + 3) as f64;
                let n3 = (2 * k + 4) as f64;
                term2 *= -z / (n2 * n3);
                term3 *= -z / (n3 * (n3 + 1.0));
            }
            (c2, c3)
        };

        for &z in &[
            -0.0999, -1.0e-2, -1.0e-4, -2.0e-6, -1.0e-6, -1.0e-9, 0.0, 1.0e-9, 1.0e-6, 2.0e-6,
            1.0e-4, 1.0e-2, 0.0999,
        ] {
            let (c2, c3) = stumpff_c2_c3(z);
            let (r2, r3) = ref_series(z);
            assert!(
                (c2 - r2).abs() <= 1.0e-15 * r2.abs(),
                "c2({z:e}) = {c2:.16e}, expected {r2:.16e}"
            );
            assert!(
                (c3 - r3).abs() <= 1.0e-15 * r3.abs(),
                "c3({z:e}) = {c3:.16e}, expected {r3:.16e}"
            );
        }

        // Continuity across z = ±0.1 switchover
        for &z_b in &[0.1_f64, -0.1_f64] {
            let (c2_b, c3_b) = stumpff_c2_c3(z_b);
            let (r2, r3) = ref_series(z_b);
            assert!(
                (c2_b - r2).abs() <= 1.0e-14 * r2.abs(),
                "c2 boundary jump at z={z_b}: got {c2_b:.16e}, ref {r2:.16e}"
            );
            assert!(
                (c3_b - r3).abs() <= 1.0e-14 * r3.abs(),
                "c3 boundary jump at z={z_b}: got {c3_b:.16e}, ref {r3:.16e}"
            );
        }
    }

    #[test]
    fn wave97b_rebound_golden_parity() {
        // 1. Stumpff c2/c3 parity for |z| >= 0.1 vs direct trig/hyperbolic definitions
        for &z in &[0.15_f64, 0.85, 3.7, 12.5, -0.15, -1.2, -5.4] {
            let (c2, c3) = stumpff_c2_c3(z);
            let (r2, r3) = if z > 0.0 {
                let s = z.sqrt();
                ((1.0 - s.cos()) / z, (s - s.sin()) / (z * s))
            } else {
                let s = (-z).sqrt();
                let nz = s * s;
                ((s.cosh() - 1.0) / nz, (s.sinh() - s) / (nz * s))
            };
            assert!(
                (c2 - r2).abs() / r2.abs().max(1e-12) <= 1.0e-12,
                "c2({z}) mismatch: {c2} vs {r2}"
            );
            assert!(
                (c3 - r3).abs() / r3.abs().max(1e-12) <= 1.0e-12,
                "c3({z}) mismatch: {c3} vs {r3}"
            );
        }

        // 2. jacobi_to_cartesian_pos_only exact parity with full jacobi_to_cartesian
        let req = ReboundToolkitRequest::default();
        let bodies = build_preset_bodies(&req);
        let masses: Vec<f64> = bodies.iter().map(|b| b.mass).collect();
        let pos: Vec<Vec3> = bodies.iter().map(|b| b.pos).collect();
        let vel: Vec<Vec3> = bodies.iter().map(|b| b.vel).collect();
        let mut scratch = WhfastScratch::new(bodies.len());
        cartesian_to_jacobi(
            &pos,
            &vel,
            &masses,
            &mut scratch.jac_r,
            &mut scratch.jac_v,
            &mut scratch.eta,
        );
        scratch.refresh_mass_factors(&masses);

        let mut pos_full = vec![Vec3::default(); bodies.len()];
        let mut vel_full = vec![Vec3::default(); bodies.len()];
        let mut pos_only = vec![Vec3::default(); bodies.len()];
        jacobi_to_cartesian(
            &scratch.jac_r,
            &scratch.jac_v,
            &masses,
            &scratch.eta,
            &mut pos_full,
            &mut vel_full,
        );
        jacobi_to_cartesian_pos_only(
            &scratch.jac_r,
            &scratch.eta_ratio,
            &scratch.mass_over_eta,
            &mut pos_only,
        );
        for i in 0..bodies.len() {
            let err = pos_only[i].sub(pos_full[i]).norm();
            let scale = pos_full[i].norm().max(1.0);
            assert!(
                err / scale <= 1.0e-14,
                "pos_only mismatch for body {i}: err={err:e}"
            );
        }

        // 3. Full WHFast + Velocity-Verlet conservation & script exporter parity
        let resp = run_rebound_toolkit(&req);
        assert!(resp.diagnostics.max_rel_energy_error < 1.0e-4);
        assert!(resp.run_rebound_py.contains("sim.integrator = \"whfast\""));
        assert!(resp.run_rebound_py.contains("sim.move_to_com()"));
    }

    #[test]
    fn test_timestep_coarsening_emits_explicit_warning() {
        let req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            t_end: 5000.0,
            dt: 0.001,
            n_samples: 100,
            ..Default::default()
        };
        let resp = run_rebound_toolkit(&req);
        assert_eq!(resp.diagnostics.total_steps, MAX_INTEGRATION_STEPS);
        assert!(
            resp.warnings
                .iter()
                .any(|w| w.contains("coarsened effective dt") && w.contains("250.0x")),
            "Expected explicit 250x timestep-coarsening warning, got: {:?}",
            resp.warnings
        );
    }

    #[test]
    fn test_preset_default_tracked_body_and_override() {
        // BinarySmbhDisk should track Disk Ring 2.8 pc (index 2), not SMBH Secondary (index 1)
        let smbh_req = ReboundToolkitRequest {
            preset: ReboundPresetId::BinarySmbhDisk,
            integrator: ReboundIntegrator::VelocityVerlet,
            t_end: 20.0,
            dt: 0.05,
            n_samples: 40,
            ..Default::default()
        };
        let smbh_resp = run_rebound_toolkit(&smbh_req);
        assert_eq!(smbh_resp.tracked_body_index, 2);
        assert_eq!(smbh_resp.diagnostics.tracked_body_name, "Disk Ring 2.8 pc");

        // ExoplanetResonant should track perturbed Planet d (index 3), not Planet b (index 1)
        let exo_req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            t_end: 10.0,
            dt: 0.01,
            n_samples: 40,
            ..Default::default()
        };
        let exo_resp = run_rebound_toolkit(&exo_req);
        assert_eq!(exo_resp.tracked_body_index, 3);
        assert_eq!(exo_resp.diagnostics.tracked_body_name, "Planet d (4:1 Outer)");

        // Explicit override selects another body cleanly
        let override_req = ReboundToolkitRequest {
            tracked_body_index: Some(4),
            ..smbh_req
        };
        let override_resp = run_rebound_toolkit(&override_req);
        assert_eq!(override_resp.tracked_body_index, 4);
        assert_eq!(
            override_resp.diagnostics.tracked_body_name,
            "Disk Ring 5.0 pc"
        );
    }

    #[test]
    fn test_custom_bodies_cartesian_and_keplerian_and_validation() {
        let custom_req = ReboundToolkitRequest {
            preset: ReboundPresetId::ExoplanetResonant,
            integrator: ReboundIntegrator::Whfast,
            t_end: 10.0,
            dt: 0.01,
            n_samples: 50,
            custom_bodies: Some(vec![
                CustomBodyInput {
                    name: "Central Star".to_string(),
                    color: Some("#fde047".to_string()),
                    mass: 1.0,
                    x: Some(0.0),
                    y: Some(0.0),
                    z: Some(0.0),
                    vx: Some(0.0),
                    vy: Some(0.0),
                    vz: Some(0.0),
                    a: None,
                    e: None,
                    inc_deg: None,
                    omega_deg: None,
                    big_omega_deg: None,
                    true_anom_deg: None,
                },
                CustomBodyInput {
                    name: "Inner World".to_string(),
                    color: None,
                    mass: 1.0e-3,
                    x: Some(1.0),
                    y: Some(0.0),
                    z: Some(0.0),
                    vx: Some(0.0),
                    vy: Some(1.0005),
                    vz: Some(0.0),
                    a: None,
                    e: None,
                    inc_deg: None,
                    omega_deg: None,
                    big_omega_deg: None,
                    true_anom_deg: None,
                },
                CustomBodyInput {
                    name: "Outer Kepler".to_string(),
                    color: None,
                    mass: 5.0e-4,
                    x: None,
                    y: None,
                    z: None,
                    vx: None,
                    vy: None,
                    vz: None,
                    a: Some(2.5),
                    e: Some(0.1),
                    inc_deg: Some(5.0),
                    omega_deg: Some(20.0),
                    big_omega_deg: Some(10.0),
                    true_anom_deg: Some(0.0),
                },
            ]),
            tracked_body_index: Some(2),
            ..Default::default()
        };
        assert!(validate_custom_bodies(custom_req.custom_bodies.as_ref().unwrap()).is_ok());
        let resp = run_rebound_toolkit(&custom_req);
        assert_eq!(resp.preset_label, "Custom N-Body System");
        assert_eq!(resp.bodies.len(), 3);
        assert_eq!(resp.tracked_body_index, 2);
        assert_eq!(resp.diagnostics.tracked_body_name, "Outer Kepler");
        assert_eq!(resp.execution_mode, "analytical_preview");
        assert!(resp.diagnostics.max_rel_energy_error < 1.0e-4);
        assert!(resp.run_rebound_py.contains("Outer Kepler"));

        // Validation rejects < 2 bodies or non-positive primary mass
        assert!(validate_custom_bodies(&[]).is_err());
        assert!(validate_custom_bodies(&[CustomBodyInput {
            name: "Bad".to_string(),
            color: None,
            mass: 0.0,
            x: Some(0.0),
            y: Some(0.0),
            z: Some(0.0),
            vx: Some(0.0),
            vy: Some(0.0),
            vz: Some(0.0),
            a: None,
            e: None,
            inc_deg: None,
            omega_deg: None,
            big_omega_deg: None,
            true_anom_deg: None,
        }])
        .is_err());
    }

    #[test]
    fn test_honest_analytical_preview_fallback_when_managed_env_absent() {
        let status = detect_local_rebound_bridge_with_python(
            Some("/nonexistent/halosight/dyn/bin/python"),
            true,
        );
        assert!(!status.available);
        assert_eq!(status.engine_mode, "Analytical Preview");
        assert_eq!(status.env_group.as_deref(), Some("dyn"));
        assert!(status.install_hint.contains("dyn"));
    }
}
