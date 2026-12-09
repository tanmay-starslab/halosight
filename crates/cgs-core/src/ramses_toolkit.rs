//! Dual-Engine RAMSES / Pymses AMR Octree Hydrodynamics Studio (Teyssier 2002).
//!
//! Pure-Rust adaptive mesh refinement (AMR) octree physics engine with reproducible
//! `ramses.nml` Fortran namelist, `run_pymses.py` analysis script, BibTeX citation
//! exporters, and a cached, bounded-timeout (`<= 2.5s`), path-free local bridge probe
//! for `ramses`, `pymses`, and `yt`.
//!
//! Physics modules:
//! 1. **Octree Refinement Hierarchy (`levelmin..=levelmax`)**:
//!    Exact physical cell resolution $\Delta x(\ell) = L_{\mathrm{phys}} / 2^\ell$,
//!    quasi-Lagrangian + Jeans refinement cell/oct counts, strictly conserved leaf
//!    volume & mass filling fractions, RAMSES hydro/MHD/RT memory footprint, and
//!    CFL sub-cycling timesteps.
//! 2. **Truelove (1997) Jeans-Length & Polytropic Pressure-Floor Diagnostics**:
//!    Jeans length $\lambda_J(n_H, T)$, Truelove resolution number $N_J = \lambda_J / \Delta x_{\min}$,
//!    polytropic EOS floor $T_{\mathrm{poly}}(n_H) = T_{\mathrm{floor}} (n_H / n_\star)^{\gamma_{\mathrm{poly}} - 1}$,
//!    and minimum Jeans temperature required to prevent artificial fragmentation.
//! 3. **RT/MHD Star-Formation Efficiency & Turbulent Mach-Number Density PDF**:
//!    Log-normal volume- and mass-weighted density PDFs $p_V(s), p_M(s)$ with MHD
//!    plasma-$\beta$ variance suppression (Molina+12; Federrath & Klessen 2012),
//!    multi-freefall star-formation efficiency $\varepsilon_{\mathrm{ff}}$, and
//!    RAMSES-RT photoionization suppression (Rosdahl+13, 15).

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

// --- Exact CGS & Astrophysical Constants ---
const G_CGS: f64 = 6.674_30e-8; // cm^3 g^-1 s^-2
const K_B_CGS: f64 = 1.380_649e-16; // erg K^-1
const M_P_CGS: f64 = 1.672_621_923_69e-24; // g
const M_SUN_G: f64 = 1.988_47e33; // g
const PC_CM: f64 = 3.085_677_581_491_367e18; // cm
const YR_S: f64 = 3.155_76e7; // s
const X_HYDROGEN: f64 = 0.76; // Primordial H mass fraction
const MU_H: f64 = 1.0 / X_HYDROGEN; // ~1.3158
const GAMMA_AD: f64 = 5.0 / 3.0; // Monatomic adiabatic index
const H_HUBBLE: f64 = 0.6774; // Planck15/18 dimensionless Hubble parameter
const CFL_COURANT: f64 = 0.8; // Canonical RAMSES Courant factor

/// Shared total probe budget across all local candidates (`<= 2.5s`).
const BRIDGE_PROBE_BUDGET: Duration = Duration::from_millis(2400);
/// Cache TTL for the local bridge probe.
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Canonical BibTeX citations for RAMSES, Truelove Jeans floor, RAMSES-RT,
/// Federrath & Klessen turbulent SF, and Pymses.
pub const RAMSES_BIBTEX: &str = r#"@ARTICLE{Teyssier2002A&A...385..337T,
       author = {{Teyssier}, R.},
        title = "{Cosmological hydrodynamics with adaptive mesh refinement. A new high resolution code called RAMSES}",
      journal = {\aap},
         year = 2002,
        month = apr,
       volume = {385},
        pages = {337-364},
          doi = {10.1051/0004-6361:20011817}
}

@ARTICLE{Truelove1997ApJ...489L.179T,
       author = {{Truelove}, J.~K. and {Klein}, R.~I. and {McKee}, C.~F. and {Holliman}, J.~H. and {Howell}, L.~H. and {Greenough}, J.~A.},
        title = "{The Jeans Condition: A New Constraint on Spatial Resolution in Simulations of Isothermal Self-Gravitational Hydrodynamics}",
      journal = {\apjl},
         year = 1997,
        month = nov,
       volume = {489},
       number = {2},
        pages = {L179-L183},
          doi = {10.1086/310975}
}

@ARTICLE{Rosdahl2013MNRAS.436.2188R,
       author = {{Rosdahl}, J. and {Blaizot}, J. and {Aubert}, D. and {Stranex}, T. and {Teyssier}, R.},
        title = "{RAMSES-RT: radiation hydrodynamics in the cosmological context}",
      journal = {\mnras},
         year = 2013,
        month = dec,
       volume = {436},
       number = {3},
        pages = {2188-2231},
          doi = {10.1093/mnras/stt1722}
}

@ARTICLE{Federrath2012ApJ...761..156F,
       author = {{Federrath}, C. and {Klessen}, R.~S.},
        title = "{The Star Formation Rate of Turbulent Magnetized Clouds: Comparing Theory, Simulations, and Observations}",
      journal = {\apj},
         year = 2012,
        month = dec,
       volume = {761},
       number = {2},
          eid = {156},
        pages = {156},
          doi = {10.1088/0004-637X/761/2/156}
}

@INPROCEEDINGS{Labadens2012ASPC..461..837L,
       author = {{Labadens}, M. and {Chapon}, D. and {Pomar{\`e}de}, D. and {Teyssier}, R.},
        title = "{Visualization of Octree Adaptive Mesh Refinement (AMR) in Astrophysical Simulations}",
    booktitle = {Astronomical Data Analysis Software and Systems XXI},
         year = 2012,
       series = {ASP Conference Series},
       volume = {461},
        pages = {837}
}"#;

/// Curated RAMSES AMR simulation presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum RamsesPreset {
    #[default]
    CosmoZoomCgm,
    IsolatedDiskIsm,
    GmcTurbulentCollapse,
    HighzRtReionization,
    ClusterIcmMhd,
}

impl RamsesPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cosmo_zoom_cgm" | "cosmo_zoom" | "cgm_zoom" | "zoom" => Some(Self::CosmoZoomCgm),
            "isolated_disk_ism" | "disk_ism" | "isolated_disk" | "disk" => {
                Some(Self::IsolatedDiskIsm)
            }
            "gmc_turbulent_collapse" | "gmc" | "turbulent_gmc" => Some(Self::GmcTurbulentCollapse),
            "highz_rt_reionization" | "reionization" | "ramses_rt" | "rt" => {
                Some(Self::HighzRtReionization)
            }
            "cluster_icm_mhd" | "cluster" | "icm_mhd" | "icm" => Some(Self::ClusterIcmMhd),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::CosmoZoomCgm => "cosmo_zoom_cgm",
            Self::IsolatedDiskIsm => "isolated_disk_ism",
            Self::GmcTurbulentCollapse => "gmc_turbulent_collapse",
            Self::HighzRtReionization => "highz_rt_reionization",
            Self::ClusterIcmMhd => "cluster_icm_mhd",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::CosmoZoomCgm => "Cosmological Zoom-In CGM (z = 2.0)",
            Self::IsolatedDiskIsm => "Isolated Disk Galaxy ISM (z = 0.0)",
            Self::GmcTurbulentCollapse => "Turbulent GMC Collapse (100 pc)",
            Self::HighzRtReionization => "High-z RAMSES-RT Reionization (z = 7.0)",
            Self::ClusterIcmMhd => "Galaxy Cluster ICM MHD (z = 0.1)",
        }
    }

    /// Whether this preset is a cosmological expansion run (`cosmo=.true.`) rather than
    /// a non-cosmological isolated box (`cosmo=.false.`).
    pub fn is_cosmological(self) -> bool {
        !matches!(self, Self::IsolatedDiskIsm | Self::GmcTurbulentCollapse)
    }

    pub fn default_request(self) -> RamsesToolkitRequest {
        match self {
            Self::CosmoZoomCgm => RamsesToolkitRequest {
                preset: Some(self.id().to_string()),
                run_name: "cosmo_zoom_cgm".to_string(),
                cosmo_enabled: Some(true),
                box_len_mpc_h: 25.0,
                redshift: 2.0,
                levelmin: 8,
                levelmax: 20,
                m_refine: 8.0,
                jeans_ncells: 4,
                t_floor_k: 200.0,
                gamma_poly: 2.0,
                n_star_cm3: 10.0,
                mach_number: 6.5,
                virial_alpha: 1.6,
                b_turb: 0.40,
                plasma_beta: 10.0,
                eps_star_base: 0.02,
                rt_enabled: true,
                mhd_enabled: true,
            },
            Self::IsolatedDiskIsm => RamsesToolkitRequest {
                preset: Some(self.id().to_string()),
                run_name: "isolated_disk_ism".to_string(),
                cosmo_enabled: Some(false),
                box_len_mpc_h: 0.06,
                redshift: 0.0,
                levelmin: 7,
                levelmax: 16,
                m_refine: 8.0,
                jeans_ncells: 8,
                t_floor_k: 100.0,
                gamma_poly: 2.0,
                n_star_cm3: 50.0,
                mach_number: 10.0,
                virial_alpha: 1.3,
                b_turb: 0.45,
                plasma_beta: 4.0,
                eps_star_base: 0.02,
                rt_enabled: true,
                mhd_enabled: true,
            },
            Self::GmcTurbulentCollapse => RamsesToolkitRequest {
                preset: Some(self.id().to_string()),
                run_name: "gmc_turbulent_collapse".to_string(),
                cosmo_enabled: Some(false),
                box_len_mpc_h: 0.0001,
                redshift: 0.0,
                levelmin: 6,
                levelmax: 14,
                m_refine: 4.0,
                jeans_ncells: 16,
                t_floor_k: 10.0,
                gamma_poly: 1.333,
                n_star_cm3: 1000.0,
                mach_number: 12.0,
                virial_alpha: 1.1,
                b_turb: 0.50,
                plasma_beta: 1.5,
                eps_star_base: 0.05,
                rt_enabled: false,
                mhd_enabled: true,
            },
            Self::HighzRtReionization => RamsesToolkitRequest {
                preset: Some(self.id().to_string()),
                run_name: "highz_rt_reionization".to_string(),
                cosmo_enabled: Some(true),
                box_len_mpc_h: 10.0,
                redshift: 7.0,
                levelmin: 8,
                levelmax: 17,
                m_refine: 8.0,
                jeans_ncells: 4,
                t_floor_k: 300.0,
                gamma_poly: 2.0,
                n_star_cm3: 5.0,
                mach_number: 8.0,
                virial_alpha: 2.0,
                b_turb: 0.40,
                plasma_beta: 20.0,
                eps_star_base: 0.01,
                rt_enabled: true,
                mhd_enabled: false,
            },
            Self::ClusterIcmMhd => RamsesToolkitRequest {
                preset: Some(self.id().to_string()),
                run_name: "cluster_icm_mhd".to_string(),
                cosmo_enabled: Some(true),
                box_len_mpc_h: 50.0,
                redshift: 0.1,
                levelmin: 7,
                levelmax: 16,
                m_refine: 8.0,
                jeans_ncells: 4,
                t_floor_k: 10_000.0,
                gamma_poly: 2.0,
                n_star_cm3: 0.1,
                mach_number: 1.8,
                virial_alpha: 3.5,
                b_turb: 0.35,
                plasma_beta: 80.0,
                eps_star_base: 0.01,
                rt_enabled: false,
                mhd_enabled: true,
            },
        }
    }
}

/// Request payload for the RAMSES / Pymses AMR Octree Hydrodynamics Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RamsesToolkitRequest {
    pub preset: Option<String>,
    pub run_name: String,
    /// Cosmological run mode (`Some(true)` -> `cosmo=.true.`, `Some(false)` -> isolated box).
    /// When `None`, derived from `preset` (defaults to cosmological when no preset is specified).
    #[serde(default)]
    pub cosmo_enabled: Option<bool>,
    /// Simulation box length (comoving Mpc/h for cosmological runs; physical Mpc for isolated runs).
    pub box_len_mpc_h: f64,
    /// Cosmological redshift z.
    pub redshift: f64,
    /// Coarsest AMR octree level (root grid 2^levelmin per side).
    pub levelmin: u32,
    /// Finest AMR octree level.
    pub levelmax: u32,
    /// Quasi-Lagrangian refinement mass threshold (cells/particles per oct).
    pub m_refine: f64,
    /// Target Jeans cells per Jeans length (`jeans_refine`).
    pub jeans_ncells: u32,
    /// Polytropic pressure-floor normalization temperature at `n_star` (K).
    pub t_floor_k: f64,
    /// Polytropic EOS index `g_star` (e.g. 2.0 for Jeans-safe pressure floor).
    pub gamma_poly: f64,
    /// Star-formation density threshold `n_star` (H cm^-3).
    pub n_star_cm3: f64,
    /// Turbulent 3D sonic Mach number.
    pub mach_number: f64,
    /// Cloud virial parameter alpha_vir.
    pub virial_alpha: f64,
    /// Turbulence forcing parameter b (0.33 solenoidal .. 1.0 compressive).
    pub b_turb: f64,
    /// Thermal-to-magnetic plasma beta (active when `mhd_enabled` is true).
    pub plasma_beta: f64,
    /// Baseline sub-grid star-formation efficiency per freefall time.
    pub eps_star_base: f64,
    /// Enable RAMSES-RT radiative transfer module.
    pub rt_enabled: bool,
    /// Enable constrained-transport MHD solver.
    pub mhd_enabled: bool,
}

impl Default for RamsesToolkitRequest {
    fn default() -> Self {
        RamsesPreset::CosmoZoomCgm.default_request()
    }
}

/// Per-level AMR octree statistics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamsesOctreeLevel {
    pub level: u32,
    pub dx_pc: f64,
    pub dx_kpc: f64,
    pub cell_count: u64,
    pub oct_count: u64,
    pub volume_fraction: f64,
    pub mass_fraction: f64,
    pub memory_mb: f64,
    pub cfl_dt_kyr: f64,
    pub subcycle_factor: u64,
}

/// Jeans-length & polytropic pressure-floor diagnostic point vs hydrogen density.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamsesJeansPoint {
    pub log10_nh: f64,
    pub t_eq_k: f64,
    pub t_poly_k: f64,
    pub t_eff_k: f64,
    pub t_truelove_k: f64,
    pub p_eff_k_cm3: f64,
    pub lambda_j_pc: f64,
    pub n_jeans: f64,
    pub truelove_safe: bool,
}

/// Log-normal turbulent density PDF sample point in s = ln(rho / rho_0).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamsesMachPdfPoint {
    pub s: f64,
    pub log10_rho_ratio: f64,
    pub p_vol: f64,
    pub p_mass: f64,
    pub above_crit: bool,
}

/// High-level summary KPIs for the RAMSES AMR diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamsesSummary {
    pub box_len_phys_kpc: f64,
    pub dx_min_pc: f64,
    pub dx_max_kpc: f64,
    pub dynamic_range: u64,
    pub total_cells: u64,
    pub total_octs: u64,
    pub total_memory_gb: f64,
    pub peak_level: u32,
    pub min_jeans_cells: f64,
    pub truelove_satisfied: bool,
    pub jeans_mass_at_nstar_msun: f64,
    pub sigma_s: f64,
    pub s_crit: f64,
    pub dense_mass_fraction: f64,
    pub eps_ff_eff: f64,
    pub freefall_time_nstar_myr: f64,
    pub depletion_time_myr: f64,
    pub rt_suppression_factor: f64,
    pub mhd_variance_factor: f64,
}

/// Full response returned by `run_ramses_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamsesToolkitResponse {
    pub preset_id: Option<String>,
    pub preset_label: String,
    pub run_name: String,
    pub cosmo_enabled: bool,
    pub levelmin: u32,
    pub levelmax: u32,
    pub rt_enabled: bool,
    pub mhd_enabled: bool,
    pub summary: RamsesSummary,
    pub octree_levels: Vec<RamsesOctreeLevel>,
    pub jeans_curve: Vec<RamsesJeansPoint>,
    pub mach_pdf: Vec<RamsesMachPdfPoint>,
    pub ramses_nml: String,
    pub pymses_script: String,
    pub bibtex: String,
}

/// Path-free local external-engine bridge status for RAMSES / Pymses / osyris / yt.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RamsesBridgeStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub external_engine: String,
    pub external_available: bool,
    pub ramses_available: bool,
    pub ramses_version: Option<String>,
    pub pymses_available: bool,
    pub pymses_version: Option<String>,
    pub osyris_available: bool,
    pub osyris_version: Option<String>,
    pub yt_available: bool,
    pub yt_version: Option<String>,
    pub default_engine: String,
    pub export_format: String,
    pub message: String,
}

#[derive(Debug, Clone)]
struct CachedRamsesBridge {
    captured_at: Instant,
    py_bin: String,
    isolate_managed: bool,
    ramses_exe: Option<String>,
    path_env: Option<String>,
    status: RamsesBridgeStatus,
}

static BRIDGE_CACHE: OnceLock<Mutex<Option<CachedRamsesBridge>>> = OnceLock::new();

/// Sanitize any user-supplied identifier to `[A-Za-z0-9_-]` (max 48 chars) for safe
/// embedding in `ramses.nml` and `run_pymses.py`.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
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

/// Sanitize a version string returned from an external tool (never includes path separators).
fn sanitize_version_token(raw: &str) -> Option<String> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return None;
    }
    let first_line = trimmed.lines().next().unwrap_or("").trim();
    let cleaned: String = first_line
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '-' | '+'))
        .take(32)
        .collect();
    if cleaned.is_empty() {
        None
    } else {
        Some(cleaned)
    }
}

/// Run a read-only subprocess with a strict deadline, killing and reaping on timeout.
fn run_command_bounded(
    program: &str,
    args: &[&str],
    deadline: Instant,
    isolate_managed: bool,
) -> Option<(bool, String)> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    if isolate_managed {
        for var in ["PYTHONPATH", "PYTHONHOME", "PYTHONSTARTUP", "PYTHONUSERBASE"] {
            cmd.env_remove(var);
        }
        cmd.env("PYTHONNOUSERSITE", "1");
    }
    let output =
        crate::subprocess_probe::run_bounded_command_until(&mut cmd, deadline, 4096, 0).ok()?;
    let buf = String::from_utf8_lossy(&output.stdout).into_owned();
    Some((output.status.success(), buf))
}

fn resolve_env_python_path(root: &str) -> Option<String> {
    let trimmed = root.trim();
    if trimmed.is_empty() {
        return None;
    }
    let base = std::path::Path::new(trimmed);
    if base.is_file() {
        return Some(base.to_string_lossy().into_owned());
    }
    for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
        let cand = base.join(rel);
        if cand.is_file() {
            return Some(cand.to_string_lossy().into_owned());
        }
    }
    None
}

fn python_probe_candidates_from_env_full(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> Vec<String> {
    let mut candidates = Vec::new();
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        candidates.push(py.to_string());
    }
    for env_root in [cgs_python_env, virtual_env, conda_prefix].into_iter().flatten() {
        if let Some(resolved) = resolve_env_python_path(env_root) {
            if !candidates.iter().any(|c| c == &resolved) {
                candidates.push(resolved);
            }
        }
    }
    for fallback in ["python3", "python"] {
        if !candidates.iter().any(|c| c == fallback) {
            candidates.push(fallback.to_string());
        }
    }
    candidates
}

#[cfg(test)]
fn python_probe_candidates_from_env(cgs_python: Option<&str>) -> Vec<String> {
    python_probe_candidates_from_env_full(cgs_python, None, None, None)
}

fn python_probe_candidates() -> Vec<String> {
    let env_py = std::env::var("CGS_PYTHON").ok();
    let env_cgs_venv = std::env::var("CGS_PYTHON_ENV").ok();
    let env_venv = std::env::var("VIRTUAL_ENV").ok();
    let env_conda = std::env::var("CONDA_PREFIX").ok();
    python_probe_candidates_from_env_full(
        env_py.as_deref(),
        env_cgs_venv.as_deref(),
        env_venv.as_deref(),
        env_conda.as_deref(),
    )
}

/// Execute an uncached bounded-timeout (`<= 2.5s` shared deadline) local probe for
/// `ramses` binary and Python `pymses` / `osyris` / `yt` packages. Never exposes filesystem paths.
fn probe_local_ramses_bridge_uncached(py_bin: Option<&str>, isolate_managed: bool) -> RamsesBridgeStatus {
    let deadline = Instant::now() + BRIDGE_PROBE_BUDGET;

    // 1. Check RAMSES binary via RAMSES_EXE override or PATH (shared deadline, path-free)
    let mut ramses_available = false;
    let mut ramses_version: Option<String> = None;
    if let Some(ramses_bin) = crate::subprocess_probe::probe_external_binary(
        Some("RAMSES_EXE"),
        &["ramses3d", "ramses"],
    ) {
        ramses_available = true;
        if Instant::now() < deadline {
            if let Some((ok, out)) =
                run_command_bounded(&ramses_bin.to_string_lossy(), &["--version"], deadline, false)
            {
                if ok {
                    ramses_version = sanitize_version_token(&out);
                }
            }
        }
        if ramses_version.is_none() {
            ramses_version = Some("detected".to_string());
        }
    }

    // 2. Check Python `pymses`, `osyris`, and `yt` in a single bounded invocation (never printing sys.executable)
    let mut pymses_available = false;
    let mut pymses_version: Option<String> = None;
    let mut osyris_available = false;
    let mut osyris_version: Option<String> = None;
    let mut yt_available = false;
    let mut yt_version: Option<String> = None;

    const PY_PROBE: &str = concat!(
        "import importlib, importlib.metadata, importlib.util\n",
        "for mod in ('pymses', 'osyris', 'yt'):\n",
        "    try:\n",
        "        if importlib.util.find_spec(mod) is None:\n",
        "            print(f'{mod}=0:')\n",
        "            continue\n",
        "        v = None\n",
        "        for dist in (mod, mod.replace('_', '-'), mod.lower()):\n",
        "            try:\n",
        "                v = importlib.metadata.version(dist)\n",
        "                if v:\n",
        "                    break\n",
        "            except Exception:\n",
        "                pass\n",
        "        if not v:\n",
        "            m = importlib.import_module(mod)\n",
        "            v = getattr(m, '__version__', None)\n",
        "        print(f'{mod}=1:{v or \"installed\"}')\n",
        "    except Exception:\n",
        "        print(f'{mod}=0:')\n"
    );

    let candidates: Vec<String> = match py_bin.map(str::trim).filter(|s| !s.is_empty()) {
        Some(explicit) if isolate_managed => vec![explicit.to_string()],
        Some(explicit) => {
            let mut list = vec![explicit.to_string()];
            for cand in python_probe_candidates() {
                if !list.iter().any(|existing| existing == &cand) {
                    list.push(cand);
                }
            }
            list
        }
        None => python_probe_candidates(),
    };

    let py_args: &[&str] = if isolate_managed {
        &["-I", "-c", PY_PROBE]
    } else {
        &["-c", PY_PROBE]
    };

    for py_cand in candidates {
        if Instant::now() >= deadline {
            break;
        }
        if let Some((ok, out)) = run_command_bounded(&py_cand, py_args, deadline, isolate_managed) {
            if ok {
                for line in out.lines() {
                    if let Some(rest) = line.strip_prefix("pymses=1:") {
                        pymses_available = true;
                        pymses_version =
                            sanitize_version_token(rest).or_else(|| Some("installed".to_string()));
                    } else if let Some(rest) = line.strip_prefix("osyris=1:") {
                        osyris_available = true;
                        osyris_version =
                            sanitize_version_token(rest).or_else(|| Some("installed".to_string()));
                    } else if let Some(rest) = line.strip_prefix("yt=1:") {
                        yt_available = true;
                        yt_version =
                            sanitize_version_token(rest).or_else(|| Some("installed".to_string()));
                    }
                }
                // Stop after the first working Python interpreter so packages are never mixed across envs.
                break;
            }
        }
    }

    let external_available =
        ramses_available || pymses_available || osyris_available || yt_available;
    let message = if external_available {
        let mut found = Vec::new();
        if ramses_available {
            found.push("ramses");
        }
        if pymses_available {
            found.push("pymses");
        }
        if osyris_available {
            found.push("osyris");
        }
        if yt_available {
            found.push("yt");
        }
        format!(
            "Local external bridge detected ({}); Native Rust AMR solver and script exporters are ready.",
            found.join(", ")
        )
    } else {
        "Running in Native Rust AMR Studio mode; export ramses.nml and run_pymses.py for HPC execution."
            .to_string()
    };

    RamsesBridgeStatus {
        toolkit: "ramses".to_string(),
        native_engine: "Instant Rust AMR Octree Solver".to_string(),
        native_available: true,
        external_engine: "RAMSES / Osyris / yt / Pymses".to_string(),
        external_available,
        ramses_available,
        ramses_version,
        pymses_available,
        pymses_version,
        osyris_available,
        osyris_version,
        yt_available,
        yt_version,
        default_engine: "native_rust".to_string(),
        export_format: "ramses.nml + run_pymses.py".to_string(),
        message,
    }
}

/// Cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 2.5s`), path-free local probe using an
/// explicit Python executable (e.g. managed `cgm` env) with optional isolation and cache bypass.
pub fn probe_local_ramses_bridge_for_python(
    py_bin: Option<&str>,
    isolate_managed: bool,
    refresh: bool,
) -> RamsesBridgeStatus {
    let resolved_key = py_bin
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .unwrap_or_else(|| {
            python_probe_candidates()
                .into_iter()
                .next()
                .unwrap_or_else(|| "python3".to_string())
        });

    let ramses_exe = std::env::var("RAMSES_EXE").ok();
    let path_env = std::env::var("PATH").ok();
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some(ref cached) = *guard {
                if cached.captured_at.elapsed() < BRIDGE_CACHE_TTL
                    && cached.py_bin == resolved_key
                    && cached.isolate_managed == isolate_managed
                    && cached.ramses_exe == ramses_exe
                    && cached.path_env == path_env
                {
                    return cached.status.clone();
                }
            }
        }
    }
    let fresh = probe_local_ramses_bridge_uncached(Some(&resolved_key), isolate_managed);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some(CachedRamsesBridge {
            captured_at: Instant::now(),
            py_bin: resolved_key,
            isolate_managed,
            ramses_exe,
            path_env,
            status: fresh.clone(),
        });
    }
    fresh
}

/// Cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 2.5s`), path-free local probe.
pub fn probe_local_ramses_bridge() -> RamsesBridgeStatus {
    probe_local_ramses_bridge_for_python(None, false, false)
}

/// Abramowitz & Stegun (7.1.26) error function approximation (max error < 1.5e-7).
fn erf_approx(x: f64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.327_591_1 * ax);
    let poly = t
        * (0.254_829_592
            + t * (-0.284_496_736
                + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
    sign * (1.0 - poly * (-ax * ax).exp())
}

/// Mean molecular weight transitioning smoothly from ionized (~0.60) to neutral/molecular (~1.22).
#[inline]
fn mean_molecular_weight(n_h: f64, temp_k: f64) -> f64 {
    let t_ratio = 8000.0 / temp_k.max(10.0);
    let x_ion = 1.0 / (1.0 + t_ratio * t_ratio * t_ratio);
    let n_ratio = 100.0 / n_h.max(1e-8);
    let x_mol = 1.0 / (1.0 + n_ratio * n_ratio.sqrt());
    let one_minus_x_ion = 1.0 - x_ion;
    let mu_neutral = 1.22 + 0.90 * x_mol * one_minus_x_ion;
    0.60 * x_ion + mu_neutral * one_minus_x_ion
}

/// Cooling-equilibrium ISM/CGM thermal curve T_eq(n_H) in Kelvin using precomputed log10(n_H)
/// and hoisted thermal branch temperatures.
#[inline]
fn equilibrium_temperature_from_log_n(
    log_n: f64,
    t_hot: f64,
    t_warm: f64,
    t_cold: f64,
    t_cmb: f64,
) -> f64 {
    // Smooth transition: hot CGM/ICM (~1e6 K at n < 1e-3) -> WNM (1e4 K) -> CNM/molecular (15-80 K)
    let w_hot = 1.0 / (1.0 + ((log_n + 3.0) * 2.2).exp());
    let w_cold = 1.0 / (1.0 + (-(log_n - 0.5) * 1.6).exp());
    let t_base = w_hot * t_hot + (1.0 - w_hot) * ((1.0 - w_cold) * t_warm + w_cold * t_cold);
    t_base.max(t_cmb)
}

/// Cooling-equilibrium ISM/CGM thermal curve T_eq(n_H) in Kelvin.
#[inline]
fn equilibrium_temperature_k(n_h: f64, rt_enabled: bool, redshift: f64) -> f64 {
    let log_n = n_h.max(1e-7).log10();
    let t_hot = 1.2e6 * (1.0 + 0.08 * redshift).min(2.5);
    let t_warm = if rt_enabled { 1.4e4 } else { 9.0e3 };
    let t_cold = if rt_enabled { 45.0 } else { 15.0 };
    let t_cmb = 2.7255 * (1.0 + redshift.max(0.0));
    equilibrium_temperature_from_log_n(log_n, t_hot, t_warm, t_cold, t_cmb)
}

fn validate_finite(name: &str, v: f64) -> Result<(), String> {
    if !v.is_finite() {
        return Err(format!("Parameter '{name}' must be finite."));
    }
    Ok(())
}

/// Resolve whether a request runs in cosmological (`cosmo=.true.`) or isolated (`cosmo=.false.`) mode.
pub fn resolve_cosmo_enabled(
    req: &RamsesToolkitRequest,
    resolved_preset: Option<RamsesPreset>,
) -> bool {
    req.cosmo_enabled.unwrap_or_else(|| {
        resolved_preset
            .map(|p| p.is_cosmological())
            .unwrap_or(true)
    })
}

/// Validate and normalize request parameters, returning `Err` on unknown preset,
/// non-finite values, non-positive/negative physical inputs, or inverted AMR levels.
pub fn validate_request(req: &RamsesToolkitRequest) -> Result<(Option<RamsesPreset>, RamsesToolkitRequest), String> {
    let resolved_preset = match req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match RamsesPreset::from_name(raw) {
            Some(p) => Some(p),
            None => return Err(format!("Unknown RAMSES preset '{raw}'.")),
        },
        _ => None,
    };

    validate_finite("box_len_mpc_h", req.box_len_mpc_h)?;
    validate_finite("redshift", req.redshift)?;
    validate_finite("m_refine", req.m_refine)?;
    validate_finite("t_floor_k", req.t_floor_k)?;
    validate_finite("gamma_poly", req.gamma_poly)?;
    validate_finite("n_star_cm3", req.n_star_cm3)?;
    validate_finite("mach_number", req.mach_number)?;
    validate_finite("virial_alpha", req.virial_alpha)?;
    validate_finite("b_turb", req.b_turb)?;
    validate_finite("plasma_beta", req.plasma_beta)?;
    validate_finite("eps_star_base", req.eps_star_base)?;

    if req.box_len_mpc_h <= 0.0 {
        return Err("Parameter 'box_len_mpc_h' must be positive (> 0).".to_string());
    }
    if req.redshift < 0.0 {
        return Err("Parameter 'redshift' must be non-negative (>= 0).".to_string());
    }
    if req.levelmax <= req.levelmin {
        return Err(format!(
            "Parameter 'levelmax' ({}) must be strictly greater than 'levelmin' ({}).",
            req.levelmax, req.levelmin
        ));
    }
    if req.m_refine <= 0.0 {
        return Err("Parameter 'm_refine' must be positive (> 0).".to_string());
    }
    if req.jeans_ncells == 0 {
        return Err("Parameter 'jeans_ncells' must be >= 1.".to_string());
    }
    if req.t_floor_k <= 0.0 {
        return Err("Parameter 't_floor_k' must be positive (> 0 K).".to_string());
    }
    if req.gamma_poly <= 0.0 {
        return Err("Parameter 'gamma_poly' must be positive (> 0).".to_string());
    }
    if req.n_star_cm3 <= 0.0 {
        return Err("Parameter 'n_star_cm3' must be positive (> 0 cm^-3).".to_string());
    }
    if req.mach_number <= 0.0 {
        return Err("Parameter 'mach_number' must be positive (> 0).".to_string());
    }
    if req.virial_alpha <= 0.0 {
        return Err("Parameter 'virial_alpha' must be positive (> 0).".to_string());
    }
    if req.b_turb <= 0.0 {
        return Err("Parameter 'b_turb' must be positive (> 0).".to_string());
    }
    if req.plasma_beta <= 0.0 {
        return Err("Parameter 'plasma_beta' must be positive (> 0).".to_string());
    }
    if req.eps_star_base <= 0.0 {
        return Err("Parameter 'eps_star_base' must be positive (> 0).".to_string());
    }

    let cosmo_enabled = resolve_cosmo_enabled(req, resolved_preset);
    let mut clean = req.clone();
    clean.preset = resolved_preset.map(|p| p.id().to_string());
    clean.run_name = sanitize_identifier(&req.run_name, "ramses_amr_run");
    clean.cosmo_enabled = Some(cosmo_enabled);
    clean.box_len_mpc_h = req.box_len_mpc_h.clamp(1.0e-5, 500.0);
    clean.redshift = if cosmo_enabled {
        req.redshift.clamp(0.0, 20.0)
    } else {
        0.0
    };
    clean.levelmin = req.levelmin.clamp(4, 12);
    clean.levelmax = req.levelmax.clamp(clean.levelmin + 1, 24);
    clean.m_refine = req.m_refine.clamp(1.0, 64.0);
    clean.jeans_ncells = req.jeans_ncells.clamp(1, 64);
    clean.t_floor_k = req.t_floor_k.clamp(5.0, 1.0e6);
    clean.gamma_poly = req.gamma_poly.clamp(1.0, 2.5);
    clean.n_star_cm3 = req.n_star_cm3.clamp(1.0e-3, 1.0e5);
    clean.mach_number = req.mach_number.clamp(0.3, 40.0);
    clean.virial_alpha = req.virial_alpha.clamp(0.2, 20.0);
    clean.b_turb = req.b_turb.clamp(0.25, 1.0);
    clean.plasma_beta = req.plasma_beta.clamp(0.05, 1.0e4);
    clean.eps_star_base = req.eps_star_base.clamp(1.0e-4, 0.5);

    Ok((resolved_preset, clean))
}

/// Generate a reproducible `ramses.nml` Fortran namelist matching the validated parameters.
pub fn generate_ramses_nml(req: &RamsesToolkitRequest) -> String {
    let run_id = sanitize_identifier(&req.run_name, "ramses_amr_run");
    let resolved_preset = req.preset.as_deref().and_then(RamsesPreset::from_name);
    let cosmo_enabled = resolve_cosmo_enabled(req, resolved_preset);
    let cosmo_flag = if cosmo_enabled { ".true." } else { ".false." };
    let hydro_flag = ".true.";
    let rt_flag = if req.rt_enabled { ".true." } else { ".false." };
    let riemann_solver = if req.mhd_enabled { "hlld" } else { "hllc" };
    let levelmin = req.levelmin.clamp(4, 12);
    let levelmax = req.levelmax.clamp(levelmin + 1, 24);
    let n_levels = (levelmax - levelmin + 1) as usize;
    let target_z = if req.redshift.is_finite() {
        req.redshift.max(0.0)
    } else {
        0.0
    };
    let z_ini = (target_z * 3.0 + 40.0).clamp(50.0, 120.0);
    let aexp_init = 1.0 / (1.0 + z_ini);
    let aout_target = 1.0 / (1.0 + target_z);

    let mut nml = String::with_capacity(1152 + n_levels * 16);
    nml.push_str("! RAMSES AMR Namelist generated by HaloSight RAMSES/Pymses Studio\n");
    if cosmo_enabled {
        let _ = writeln!(
            nml,
            "! Run: {run_id} | Mode: cosmological | Box: {:.5} Mpc/h | z = {:.3} | Levels: {levelmin}..{levelmax}",
            req.box_len_mpc_h, target_z
        );
    } else {
        let _ = writeln!(
            nml,
            "! Run: {run_id} | Mode: isolated | Box: {:.5} Mpc | Levels: {levelmin}..{levelmax}",
            req.box_len_mpc_h
        );
    }
    let _ = write!(
        nml,
        "\n&RUN_PARAMS\ncosmo={cosmo_flag}\npic=.true.\npoisson=.true.\nhydro={hydro_flag}\nrt={rt_flag}\nnrestart=0\nnremap=10\nnsubcycle=1,2\nverbose=.false.\n/\n\n&INIT_PARAMS\n"
    );
    if cosmo_enabled {
        let _ = write!(
            nml,
            "filetype='grafic'\ninitfile(1)='ic_{run_id}'\naexp_ini={aexp_init:.6}\n/\n"
        );
    } else {
        let _ = write!(
            nml,
            "filetype='ascii'\ninitfile(1)='ic_{run_id}'\nnregion=1\nregion_type(1)='square'\nx_center=0.5\ny_center=0.5\nz_center=0.5\nlength_x=1.0\nlength_y=1.0\nlength_z=1.0\n/\n"
        );
    }
    let _ = write!(
        nml,
        "\n&AMR_PARAMS\nlevelmin={levelmin}\nlevelmax={levelmax}\nngridmax=2000000\nnpartmax=4000000\nboxlen={:.6}\n/\n",
        req.box_len_mpc_h
    );
    if cosmo_enabled {
        let _ = write!(
            nml,
            "\n&OUTPUT_PARAMS\nnoutput=1\naout={aout_target:.6}\n/\n"
        );
    } else {
        nml.push_str(
            "\n&UNITS_PARAMS\nunits_length=3.085678e24\nunits_density=1.660539e-24\nunits_time=3.155760e13\n/\n",
        );
    }
    let physics_uvb = if cosmo_enabled {
        "haardt_madau=.true.\nz_reion=8.5\n"
    } else {
        "haardt_madau=.false.\n"
    };
    let _ = write!(
        nml,
        "\n&HYDRO_PARAMS\ngamma=1.6666667\ncourant_factor={CFL_COURANT:.2}\nscheme='muscl'\nslope_type=1\nriemann='{riemann_solver}'\n/\n\n\
         &PHYSICS_PARAMS\ncooling=.true.\n{physics_uvb}T2_star={:.2}\ng_star={:.4}\nn_star={:.4}\neps_star={:.4}\n/\n\n\
         &REFINE_PARAMS\nm_refine=",
        req.t_floor_k, req.gamma_poly, req.n_star_cm3, req.eps_star_base
    );
    for i in 0..n_levels {
        if i > 0 {
            nml.push_str(", ");
        }
        let _ = write!(nml, "{:.1}", req.m_refine);
    }
    nml.push_str("\njeans_refine=");
    for i in 0..n_levels {
        if i > 0 {
            nml.push_str(", ");
        }
        let _ = write!(nml, "{}", req.jeans_ncells);
    }
    nml.push_str("\ninterpol_var=1\ninterpol_type=0\n/\n");

    if req.rt_enabled {
        nml.push_str(
            "\n&RT_PARAMS\n\
rt_c_fraction=0.01\n\
rt_star=.true.\n\
rt_esc_frac=0.20\n\
rt_flux_scheme='glf'\n\
/\n",
        );
    }

    nml
}

/// Generate a reproducible `run_pymses.py` analysis script for Pymses / yt.
pub fn generate_pymses_script(req: &RamsesToolkitRequest, summary: &RamsesSummary) -> String {
    let run_id = sanitize_identifier(&req.run_name, "ramses_amr_run");
    format!(
        r#"#!/usr/bin/env python3
"""Reproducible Pymses / yt AMR Octree Analysis Script (HaloSight RAMSES Studio).

Run ID      : {run_id}
AMR Levels  : levelmin={lmin}, levelmax={lmax} (dx_min={dx_min:.3} pc)
Truelove NJ : min N_J={min_nj:.2} ({truelove_str})
Turbulence  : Mach={mach:.2}, alpha_vir={alpha:.2}, eps_ff={eps_ff:.4}
"""

from pathlib import Path
import numpy as np

RUN_ID = "{run_id}"
OUTPUT_DIR = Path("./output_00001")
LEVELMIN = {lmin}
LEVELMAX = {lmax}
T_FLOOR_K = {t_floor:.2}
GAMMA_POLY = {gamma_poly:.4}
N_STAR_CM3 = {n_star:.4}


def analyze_with_pymses(output_dir: Path) -> None:
    import pymses
    from pymses.analysis.visualization import Camera, ScalarOperator, SliceMap
    from pymses.utils import constants as C

    ro = pymses.RamsesOutput(str(output_dir.parent), 1)
    amr = ro.amr_source(["rho", "P", "vel"])
    cam = Camera(
        center=[0.5, 0.5, 0.5],
        line_of_sight_axis="z",
        region_size=[0.25, 0.25],
        distance=0.25,
        far_cut_depth=0.25,
        map_max_size=512,
    )
    rho_op = ScalarOperator(lambda dset: dset["rho"] * ro.info["unit_density"].express(C.H_cc))
    density_slice = SliceMap(amr, cam, rho_op, z=0.0)
    print(f"[Pymses] {{RUN_ID}} max n_H = {{np.nanmax(density_slice):.3e}} cm^-3")


def analyze_with_yt(output_dir: Path) -> None:
    import yt

    ds = yt.load(str(output_dir / "info_00001.txt"))
    ad = ds.all_data()
    levels = ad[("index", "grid_level")].to_ndarray()
    for lvl in range(LEVELMIN, LEVELMAX + 1):
        count = int(np.sum(levels == lvl))
        if count > 0:
            print(f"[yt] level {{lvl:2d}}: {{count:10d}} leaf cells")


if __name__ == "__main__":
    try:
        analyze_with_pymses(OUTPUT_DIR)
    except ImportError:
        print("pymses not installed; falling back to yt RAMSES frontend.")
        analyze_with_yt(OUTPUT_DIR)
"#,
        run_id = run_id,
        lmin = req.levelmin,
        lmax = req.levelmax,
        dx_min = summary.dx_min_pc,
        min_nj = summary.min_jeans_cells,
        truelove_str = {
            let target = req.jeans_ncells.max(4);
            if summary.truelove_satisfied {
                format!("PASS >= {target} cells")
            } else {
                format!("UNDER-RESOLVED < {target} cells")
            }
        },
        mach = req.mach_number,
        alpha = req.virial_alpha,
        eps_ff = summary.eps_ff_eff,
        t_floor = req.t_floor_k,
        gamma_poly = req.gamma_poly,
        n_star = req.n_star_cm3,
    )
}

/// Run the full Native Rust RAMSES / Pymses AMR Octree Hydrodynamics engine.
pub fn run_ramses_toolkit(req: &RamsesToolkitRequest) -> Result<RamsesToolkitResponse, String> {
    let (resolved_preset, clean) = validate_request(req)?;
    let cosmo_enabled = resolve_cosmo_enabled(&clean, resolved_preset);

    // 1. Physical box size and resolution ladder
    // Cosmological runs convert comoving Mpc/h -> physical Mpc via h * (1 + z);
    // isolated runs use the physical box length in Mpc directly.
    let box_len_phys_mpc = if cosmo_enabled {
        clean.box_len_mpc_h / (H_HUBBLE * (1.0 + clean.redshift))
    } else {
        clean.box_len_mpc_h
    };
    let box_len_phys_kpc = box_len_phys_mpc * 1.0e3;
    let box_len_phys_pc = box_len_phys_mpc * 1.0e6;

    let n_levels = (clean.levelmax - clean.levelmin + 1) as usize;
    let dx_max_kpc = box_len_phys_kpc / (2.0_f64).powi(clean.levelmin as i32);
    let dx_min_pc = box_len_phys_pc / (2.0_f64).powi(clean.levelmax as i32);
    let dynamic_range = 1_u64.checked_shl(clean.levelmax - clean.levelmin).unwrap_or(u64::MAX);

    // 2. Adaptive octree refinement distribution with exact leaf-volume conservation:
    // Every refined cell at level l is removed from level l and replaced by 8 child
    // cells at level l+1, so cell_count(l) / 8^l == volume_fraction(l) and
    // sum_l (cell_count(l) / 8^l) == 1 exactly.
    let df_eff = (2.25
        + 0.08 * (clean.jeans_ncells as f64 / 4.0).ln().max(-0.5)
        - 0.06 * (clean.m_refine / 8.0).ln()
        + 0.03 * (clean.mach_number / 6.0).ln())
    .clamp(1.95, 2.72);

    const MAX_FINE_LEVEL_CELLS: u64 = 2_500_000_000;
    const MAX_REFINE_PER_STEP: u64 = MAX_FINE_LEVEL_CELLS / 8;

    let mut level_cells = vec![0_u64; n_levels];
    // Root grid starts with 8^levelmin cells (levelmin <= 12 -> 8^12 = 2^36, exact in u64 & f64).
    level_cells[0] = 1_u64 << (3 * clean.levelmin);

    let base_refine_rate = (-(3.0 - df_eff)).exp2() * 0.62;
    let refine_steps = n_levels.saturating_sub(1);
    let step_decay = if refine_steps > 1 {
        (-2.0 / (refine_steps - 1) as f64).exp2()
    } else {
        1.0
    };
    let mut refine_rate = base_refine_rate;
    for i in 0..refine_steps {
        let avail = level_cells[i];
        if avail <= 1 {
            break;
        }
        let refine_frac = refine_rate.clamp(0.01, 0.55);
        let desired = ((avail as f64) * refine_frac).round() as u64;
        let max_allowed = (avail - 1).min(MAX_REFINE_PER_STEP);
        let refine_count = desired.clamp(1, max_allowed);
        level_cells[i] -= refine_count;
        level_cells[i + 1] = refine_count * 8;
        refine_rate *= step_decay;
    }

    let mut raw_mass = Vec::with_capacity(n_levels);
    let peak_rel = (n_levels as f64 * 0.58).clamp(1.0, (n_levels.saturating_sub(1)) as f64);
    let inv_mass_width = 1.0 / (n_levels as f64 * 0.28).max(1.2);
    let mut mass_sum = 0.0_f64;

    for i in 0..n_levels {
        let dl = i as f64;
        // Mass fraction concentrates at intermediate-to-high density AMR levels
        let z_m = (dl - peak_rel) * inv_mass_width;
        let m_w = ((-0.5 * z_m * z_m).exp() * (1.0 + 0.15 * dl)).max(1e-12);
        mass_sum += m_w;
        raw_mass.push(m_w);
    }

    let inv_mass_sum = 1.0 / mass_sum;

    // RAMSES memory per oct (8 cells): hydro ~1.40 kB, MHD +0.45 kB, RT +0.85 kB
    let kb_per_oct = 1.40
        + if clean.mhd_enabled { 0.45 } else { 0.0 }
        + if clean.rt_enabled { 0.85 } else { 0.0 };
    let mb_per_oct = kb_per_oct * (1.0 / 1024.0);

    // Characteristic wave speed at each level for CFL timestep (km/s -> pc/kyr)
    let base_cs_kms = (GAMMA_AD * K_B_CGS * clean.t_floor_k.max(100.0) / (1.0 * M_P_CGS)).sqrt() * 1.0e-5;
    let mhd_boost = if clean.mhd_enabled {
        (1.0 + 2.0 / (GAMMA_AD * clean.plasma_beta)).sqrt()
    } else {
        1.0
    };
    let inv_n_levels_m1 = if n_levels > 1 {
        1.0 / (n_levels - 1) as f64
    } else {
        0.0
    };
    let base_cs_mhd = base_cs_kms * mhd_boost;

    let mut octree_levels = Vec::with_capacity(n_levels);
    let mut total_cells: u64 = 0;
    let mut total_octs: u64 = 0;
    let mut total_memory_mb: f64 = 0.0;
    let mut peak_level = clean.levelmin;
    let mut peak_cells: u64 = 0;

    // Exact power-of-2 recurrence (IEEE-754 mantissa unchanged) avoids repeated powi calls
    let mut inv_full_grid_cells = 1.0 / 8.0_f64.powi(clean.levelmin as i32);
    let mut dx_pc = box_len_phys_pc / 2.0_f64.powi(clean.levelmin as i32);

    for (i, (&est_cells, &rm)) in level_cells.iter().zip(raw_mass.iter()).enumerate() {
        let lvl = clean.levelmin + i as u32;
        let v_frac = (est_cells as f64) * inv_full_grid_cells;
        let m_frac = rm * inv_mass_sum;
        let dx_kpc = dx_pc * 1.0e-3;
        let octs = est_cells.div_ceil(8);
        let mem_mb = (octs as f64) * mb_per_oct;

        // Effective signal speed (km/s): hot coarse cells have higher c_s, dense fine cells have turbulence
        let level_frac = (i as f64) * inv_n_levels_m1;
        let v_sig_kms = base_cs_mhd
            * ((1.0 + 3.5 * (1.0 - level_frac))
                + clean.mach_number * (0.25 + 0.75 * level_frac));
        // 1 km/s = 1.02271e-3 pc/kyr
        let v_sig_pc_kyr = (v_sig_kms * 1.022_712e-3).max(1.0e-6);
        let cfl_dt_kyr = CFL_COURANT * dx_pc / v_sig_pc_kyr;
        let subcycle_factor = 1_u64.checked_shl(lvl - clean.levelmin).unwrap_or(u64::MAX);

        total_cells = total_cells.saturating_add(est_cells);
        total_octs = total_octs.saturating_add(octs);
        total_memory_mb += mem_mb;
        if est_cells >= peak_cells {
            peak_cells = est_cells;
            peak_level = lvl;
        }

        octree_levels.push(RamsesOctreeLevel {
            level: lvl,
            dx_pc,
            dx_kpc,
            cell_count: est_cells,
            oct_count: octs,
            volume_fraction: v_frac,
            mass_fraction: m_frac,
            memory_mb: mem_mb,
            cfl_dt_kyr,
            subcycle_factor,
        });

        inv_full_grid_cells *= 0.125;
        dx_pc *= 0.5;
    }

    // 3. Truelove (1997) Jeans-length & Polytropic Pressure-Floor Diagnostics
    const N_JEANS_PTS: usize = 64;
    let log_n_min = -5.0_f64;
    let log_n_max = 5.0_f64;
    let d_log_n = (log_n_max - log_n_min) / (N_JEANS_PTS - 1) as f64;
    let dx_min_cm = (dx_min_pc * PC_CM).max(1.0);
    let mu_h_mp = MU_H * M_P_CGS;
    let cs2_prefactor = GAMMA_AD * K_B_CGS / M_P_CGS;
    let pi_over_g = PI / G_CGS;
    let inv_pc_cm = 1.0 / PC_CM;
    let inv_dx_min_pc = 1.0 / dx_min_pc.max(1.0e-12);
    let inv_n_star = 1.0 / clean.n_star_cm3;
    let gamma_m1 = clean.gamma_poly - 1.0;
    let n_h_step = 10.0_f64.powf(d_log_n);
    let t_poly_step = 10.0_f64.powf(d_log_n * gamma_m1);
    let mut n_h = 10.0_f64.powf(log_n_min);
    let mut t_poly_k = clean.t_floor_k * (n_h * inv_n_star).powf(gamma_m1);
    let target_nj = clean.jeans_ncells.max(4) as f64;
    let truelove_prefactor =
        G_CGS * M_P_CGS * (target_nj * dx_min_cm).powi(2) / (PI * GAMMA_AD * K_B_CGS);
    let t_hot = 1.2e6 * (1.0 + 0.08 * clean.redshift).min(2.5);
    let t_warm = if clean.rt_enabled { 1.4e4 } else { 9.0e3 };
    let t_cold = if clean.rt_enabled { 45.0 } else { 15.0 };
    let t_cmb = 2.7255 * (1.0 + clean.redshift.max(0.0));

    let mut jeans_curve = Vec::with_capacity(N_JEANS_PTS);
    let mut min_jeans_cells = f64::INFINITY;

    for i in 0..N_JEANS_PTS {
        let log10_nh = log_n_min + (i as f64) * d_log_n;
        let rho = mu_h_mp * n_h;

        let t_eq_k =
            equilibrium_temperature_from_log_n(log10_nh.max(-7.0), t_hot, t_warm, t_cold, t_cmb);
        let t_eff_k = t_eq_k.max(t_poly_k);

        let mu = mean_molecular_weight(n_h, t_eff_k);
        let c_s2 = cs2_prefactor * t_eff_k / mu;
        let lambda_j_cm = (pi_over_g * c_s2 / rho).sqrt();
        let lambda_j_pc = lambda_j_cm * inv_pc_cm;
        let n_jeans = lambda_j_pc * inv_dx_min_pc;

        let t_truelove_k = truelove_prefactor * mu * rho;
        let p_eff_k_cm3 = n_h * t_eff_k;
        let truelove_safe = n_jeans >= target_nj;

        if n_jeans < min_jeans_cells {
            min_jeans_cells = n_jeans;
        }

        jeans_curve.push(RamsesJeansPoint {
            log10_nh,
            t_eq_k,
            t_poly_k,
            t_eff_k,
            t_truelove_k,
            p_eff_k_cm3,
            lambda_j_pc,
            n_jeans,
            truelove_safe,
        });
        n_h *= n_h_step;
        t_poly_k *= t_poly_step;
    }

    // Jeans mass at n_star: M_J = (pi / 6) * rho * lambda_J^3
    let rho_star = MU_H * M_P_CGS * clean.n_star_cm3;
    let t_star_eff = equilibrium_temperature_k(clean.n_star_cm3, clean.rt_enabled, clean.redshift)
        .max(clean.t_floor_k);
    let mu_star = mean_molecular_weight(clean.n_star_cm3, t_star_eff);
    let cs_star = (GAMMA_AD * K_B_CGS * t_star_eff / (mu_star * M_P_CGS)).sqrt();
    let lambda_j_star_cm = (PI * cs_star * cs_star / (G_CGS * rho_star)).sqrt();
    let jeans_mass_at_nstar_msun = ((PI / 6.0) * rho_star * lambda_j_star_cm.powi(3)) / M_SUN_G;

    // 4. RT/MHD Star-Formation Efficiency & Log-Normal Turbulent Mach-Number PDF
    let mhd_variance_factor = if clean.mhd_enabled {
        clean.plasma_beta / (clean.plasma_beta + 1.0)
    } else {
        1.0
    };
    let sigma_s2 = (1.0 + (clean.b_turb * clean.mach_number).powi(2) * mhd_variance_factor)
        .ln()
        .max(1.0e-4);
    let sigma_s = sigma_s2.sqrt();
    let s0 = -0.5 * sigma_s2;

    let phi_x = 1.12;
    let mhd_crit_factor = if clean.mhd_enabled {
        1.0 / (1.0 + 1.0 / clean.plasma_beta)
    } else {
        1.0
    };
    let s_crit = ((PI * PI / 5.0)
        * phi_x
        * phi_x
        * clean.virial_alpha
        * clean.mach_number
        * clean.mach_number
        * mhd_crit_factor)
        .max(1.0e-6)
        .ln();

    // Dense gas mass fraction above s_crit
    let erfc_arg = (s_crit - 0.5 * sigma_s2) / (2.0_f64.sqrt() * sigma_s);
    let dense_mass_fraction = (0.5 * (1.0 - erf_approx(erfc_arg))).clamp(0.0, 1.0);

    // Multi-freefall star-formation efficiency (Federrath & Klessen 2012 Eq. 41)
    let eps_core = (clean.eps_star_base * 20.0).clamp(0.05, 0.65);
    let phi_t = 1.91;
    let erf_sfe = erf_approx((sigma_s2 - s_crit) / (2.0_f64.sqrt() * sigma_s));
    let eps_ff_raw = (eps_core / (2.0 * phi_t)) * (0.375 * sigma_s2).exp() * (1.0 + erf_sfe);

    // RAMSES-RT photoionization suppression (Rosdahl+15: ~30-45% reduction in dense SF gas)
    let rt_suppression_factor = if clean.rt_enabled { 0.65 } else { 1.0 };
    let eps_ff_eff = (eps_ff_raw * rt_suppression_factor).clamp(1.0e-5, 1.0);

    // Freefall time at n_star: t_ff = sqrt(3 pi / (32 G rho))
    let freefall_time_nstar_s = (3.0 * PI / (32.0 * G_CGS * rho_star)).sqrt();
    let freefall_time_nstar_myr = freefall_time_nstar_s / (1.0e6 * YR_S);
    let depletion_time_myr = (freefall_time_nstar_myr / eps_ff_eff).min(1.0e7);

    // Sample 80 points across the log-normal Mach PDF
    const N_PDF_PTS: usize = 80;
    let s_min = s0 - 4.5 * sigma_s;
    let s_max = (s0 + 5.5 * sigma_s).max(s_crit + 2.0 * sigma_s);
    let ds = (s_max - s_min) / (N_PDF_PTS - 1) as f64;
    let inv_sigma_s = 1.0 / sigma_s;
    let neg_half_inv_sigma_s2 = -0.5 * inv_sigma_s * inv_sigma_s;
    let inv_ln_10 = 1.0 / std::f64::consts::LN_10;
    let norm = inv_sigma_s / (2.0 * PI).sqrt();
    let mut mach_pdf = Vec::with_capacity(N_PDF_PTS);
    for i in 0..N_PDF_PTS {
        let s = s_min + (i as f64) * ds;
        let d_vol = s - s0;
        let d_mass = s + s0;
        let p_vol = norm * (neg_half_inv_sigma_s2 * d_vol * d_vol).exp();
        let p_mass = norm * (neg_half_inv_sigma_s2 * d_mass * d_mass).exp();
        mach_pdf.push(RamsesMachPdfPoint {
            s,
            log10_rho_ratio: s * inv_ln_10,
            p_vol,
            p_mass,
            above_crit: s >= s_crit,
        });
    }

    let summary = RamsesSummary {
        box_len_phys_kpc,
        dx_min_pc,
        dx_max_kpc,
        dynamic_range,
        total_cells,
        total_octs,
        total_memory_gb: total_memory_mb / 1024.0,
        peak_level,
        min_jeans_cells,
        truelove_satisfied: min_jeans_cells >= target_nj,
        jeans_mass_at_nstar_msun,
        sigma_s,
        s_crit,
        dense_mass_fraction,
        eps_ff_eff,
        freefall_time_nstar_myr,
        depletion_time_myr,
        rt_suppression_factor,
        mhd_variance_factor,
    };

    let ramses_nml = generate_ramses_nml(&clean);
    let pymses_script = generate_pymses_script(&clean, &summary);
    let preset_label = resolved_preset
        .map(|p| p.label().to_string())
        .unwrap_or_else(|| "Custom RAMSES AMR Configuration".to_string());

    Ok(RamsesToolkitResponse {
        preset_id: clean.preset,
        preset_label,
        run_name: clean.run_name,
        cosmo_enabled,
        levelmin: clean.levelmin,
        levelmax: clean.levelmax,
        rt_enabled: clean.rt_enabled,
        mhd_enabled: clean.mhd_enabled,
        summary,
        octree_levels,
        jeans_curve,
        mach_pdf,
        ramses_nml,
        pymses_script,
        bibtex: RAMSES_BIBTEX.to_string(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn octree_resolution_and_conservation_invariants() {
        for preset in [
            RamsesPreset::CosmoZoomCgm,
            RamsesPreset::IsolatedDiskIsm,
            RamsesPreset::GmcTurbulentCollapse,
            RamsesPreset::HighzRtReionization,
            RamsesPreset::ClusterIcmMhd,
        ] {
            let req = preset.default_request();
            let resp = run_ramses_toolkit(&req).expect("preset should succeed");

            assert_eq!(resp.octree_levels.len(), (req.levelmax - req.levelmin + 1) as usize);
            let vol_sum: f64 = resp.octree_levels.iter().map(|l| l.volume_fraction).sum();
            let implied_vol_sum: f64 = resp
                .octree_levels
                .iter()
                .map(|l| (l.cell_count as f64) / 8.0_f64.powi(l.level as i32))
                .sum();
            let mass_sum: f64 = resp.octree_levels.iter().map(|l| l.mass_fraction).sum();
            assert!((vol_sum - 1.0).abs() < 1e-10, "volume fractions must sum to 1, got {vol_sum}");
            assert!(
                (implied_vol_sum - 1.0).abs() < 1e-10,
                "sum(cell_count / 8^l) must equal 1, got {implied_vol_sum}"
            );
            assert!((mass_sum - 1.0).abs() < 1e-10, "mass fractions must sum to 1, got {mass_sum}");

            for lvl in &resp.octree_levels {
                let implied = (lvl.cell_count as f64) / 8.0_f64.powi(lvl.level as i32);
                assert!(
                    (implied - lvl.volume_fraction).abs() < 1e-12,
                    "level {} cell_count/8^l ({}) must match volume_fraction ({})",
                    lvl.level,
                    implied,
                    lvl.volume_fraction
                );
            }

            // Summary aggregates must match octree_levels exactly
            let sum_cells: u64 = resp.octree_levels.iter().map(|l| l.cell_count).sum();
            let sum_octs: u64 = resp.octree_levels.iter().map(|l| l.oct_count).sum();
            assert_eq!(resp.summary.total_cells, sum_cells);
            assert_eq!(resp.summary.total_octs, sum_octs);

            // Each successive AMR level must halve dx_pc exactly
            for w in resp.octree_levels.windows(2) {
                let ratio = w[0].dx_pc / w[1].dx_pc;
                assert!((ratio - 2.0).abs() < 1e-10, "AMR dx ratio must be 2.0, got {ratio}");
                assert_eq!(w[1].subcycle_factor, w[0].subcycle_factor * 2);
            }
            assert!(resp.summary.total_memory_gb > 0.0 && resp.summary.total_memory_gb.is_finite());
        }
    }

    #[test]
    fn emits_all_amr_levels_in_nml_without_16_level_truncation() {
        let mut req = RamsesPreset::CosmoZoomCgm.default_request();
        req.levelmin = 4;
        req.levelmax = 24; // 21 AMR levels
        let resp = run_ramses_toolkit(&req).expect("21-level run should succeed");

        let m_refine_line = resp
            .ramses_nml
            .lines()
            .find(|l| l.starts_with("m_refine="))
            .expect("m_refine line missing");
        let jeans_line = resp
            .ramses_nml
            .lines()
            .find(|l| l.starts_with("jeans_refine="))
            .expect("jeans_refine line missing");

        let m_entries: Vec<&str> = m_refine_line
            .trim_start_matches("m_refine=")
            .split(',')
            .map(str::trim)
            .collect();
        let j_entries: Vec<&str> = jeans_line
            .trim_start_matches("jeans_refine=")
            .split(',')
            .map(str::trim)
            .collect();
        assert_eq!(m_entries.len(), 21, "must emit all 21 m_refine entries");
        assert_eq!(j_entries.len(), 21, "must emit all 21 jeans_refine entries");

        // Also check octree volume conservation for full 4..=24 span
        let implied_vol_sum: f64 = resp
            .octree_levels
            .iter()
            .map(|l| (l.cell_count as f64) / 8.0_f64.powi(l.level as i32))
            .sum();
        assert!((implied_vol_sum - 1.0).abs() < 1e-10);
    }

    #[test]
    fn isolated_presets_emit_non_cosmological_nml_and_exact_physical_box() {
        let gmc = run_ramses_toolkit(&RamsesPreset::GmcTurbulentCollapse.default_request())
            .expect("GMC preset should succeed");
        assert!(!gmc.cosmo_enabled);
        assert!(gmc.ramses_nml.contains("cosmo=.false."));
        assert!(!gmc.ramses_nml.contains("filetype='grafic'"));
        assert!(!gmc.ramses_nml.contains("aexp_ini="));
        assert!(gmc.ramses_nml.contains("filetype='ascii'"));
        // 0.0001 Mpc == 0.1 kpc == 100 pc exactly (no h=0.6774 division)
        assert!(
            (gmc.summary.box_len_phys_kpc - 0.1).abs() < 1e-12,
            "GMC box should be 0.1 kpc (100 pc), got {} kpc",
            gmc.summary.box_len_phys_kpc
        );

        let disk = run_ramses_toolkit(&RamsesPreset::IsolatedDiskIsm.default_request())
            .expect("Isolated disk preset should succeed");
        assert!(!disk.cosmo_enabled);
        assert!(disk.ramses_nml.contains("cosmo=.false."));
        assert!(!disk.ramses_nml.contains("filetype='grafic'"));
        assert!(!disk.ramses_nml.contains("aexp_ini="));
        assert!((disk.summary.box_len_phys_kpc - 60.0).abs() < 1e-12);

        // Cosmological preset still emits cosmo=.true. and grafic ICs
        let cosmo = run_ramses_toolkit(&RamsesPreset::CosmoZoomCgm.default_request())
            .expect("Cosmo preset should succeed");
        assert!(cosmo.cosmo_enabled);
        assert!(cosmo.ramses_nml.contains("cosmo=.true."));
        assert!(cosmo.ramses_nml.contains("filetype='grafic'"));
        assert!(cosmo.ramses_nml.contains("aexp_ini="));
    }

    #[test]
    fn truelove_jeans_floor_enforced_when_gamma_two_and_high_t_floor() {
        let mut req = RamsesPreset::IsolatedDiskIsm.default_request();
        req.t_floor_k = 2000.0;
        req.gamma_poly = 2.0;
        req.levelmax = 17;
        let resp = run_ramses_toolkit(&req).expect("high-floor disk should succeed");
        assert!(
            resp.summary.truelove_satisfied,
            "expected Truelove criterion N_J >= 4, got min_jeans_cells = {}",
            resp.summary.min_jeans_cells
        );
        assert!(resp.summary.jeans_mass_at_nstar_msun > 0.0);
    }

    #[test]
    fn truelove_detects_underresolved_coarse_grid() {
        let mut req = RamsesPreset::CosmoZoomCgm.default_request();
        req.levelmin = 6;
        req.levelmax = 8; // Very coarse dx_min
        req.t_floor_k = 10.0;
        req.gamma_poly = 1.0; // Isothermal, no pressure floor stiffening
        let resp = run_ramses_toolkit(&req).expect("coarse isothermal run should succeed");
        assert!(
            !resp.summary.truelove_satisfied,
            "coarse isothermal grid should violate Truelove N_J >= 4"
        );
    }

    #[test]
    fn mach_pdf_normalization_and_mhd_variance_suppression() {
        let mut hydro = RamsesPreset::GmcTurbulentCollapse.default_request();
        hydro.mhd_enabled = false;
        let mut mhd = hydro.clone();
        mhd.mhd_enabled = true;
        mhd.plasma_beta = 0.5;

        let r_hydro = run_ramses_toolkit(&hydro).expect("hydro GMC run");
        let r_mhd = run_ramses_toolkit(&mhd).expect("MHD GMC run");

        // Stronger magnetic field (low beta) must suppress log-density variance sigma_s
        assert!(r_mhd.summary.sigma_s < r_hydro.summary.sigma_s);
        assert!(r_mhd.summary.mhd_variance_factor < 1.0);

        // Numerical integral of p_vol(s) ds and p_mass(s) ds must be close to 1.0
        let mut int_v = 0.0;
        let mut int_m = 0.0;
        for w in r_hydro.mach_pdf.windows(2) {
            let ds = w[1].s - w[0].s;
            int_v += 0.5 * (w[0].p_vol + w[1].p_vol) * ds;
            int_m += 0.5 * (w[0].p_mass + w[1].p_mass) * ds;
        }
        assert!((int_v - 1.0).abs() < 0.02, "volume PDF integral = {int_v}");
        assert!((int_m - 1.0).abs() < 0.02, "mass PDF integral = {int_m}");
    }

    #[test]
    fn rt_feedback_suppresses_star_formation_efficiency() {
        let mut no_rt = RamsesPreset::CosmoZoomCgm.default_request();
        no_rt.rt_enabled = false;
        let mut with_rt = no_rt.clone();
        with_rt.rt_enabled = true;

        let r_no = run_ramses_toolkit(&no_rt).expect("no-RT run");
        let r_rt = run_ramses_toolkit(&with_rt).expect("RT run");
        assert!(r_rt.summary.eps_ff_eff < r_no.summary.eps_ff_eff);
        assert!(r_rt.summary.depletion_time_myr > r_no.summary.depletion_time_myr);
        assert!(r_rt.ramses_nml.contains("&RT_PARAMS"));
        assert!(!r_no.ramses_nml.contains("&RT_PARAMS"));
    }

    #[test]
    fn rejects_unknown_preset_and_non_finite_inputs() {
        let bad_preset = RamsesToolkitRequest {
            preset: Some("nonexistent_preset_xyz".to_string()),
            ..Default::default()
        };
        assert!(run_ramses_toolkit(&bad_preset).is_err());

        let nan_mach = RamsesToolkitRequest {
            preset: None,
            mach_number: f64::NAN,
            ..Default::default()
        };
        assert!(run_ramses_toolkit(&nan_mach).is_err());

        let inf_box = RamsesToolkitRequest {
            preset: None,
            box_len_mpc_h: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_ramses_toolkit(&inf_box).is_err());
    }

    #[test]
    fn sanitizes_run_name_in_nml_and_pymses_exports() {
        let req = RamsesToolkitRequest {
            preset: None,
            run_name: "my_run; rm -rf / && \"evil\"\n".to_string(),
            ..Default::default()
        };
        let resp = run_ramses_toolkit(&req).expect("sanitized custom run should succeed");
        assert_eq!(resp.run_name, "my_runrm-rfevil");
        assert!(resp.preset_id.is_none());
        assert!(!resp.ramses_nml.contains(';'));
        assert!(!resp.pymses_script.contains("rm -rf"));
        assert!(resp.bibtex.contains("Teyssier2002"));
    }

    #[test]
    fn generate_ramses_nml_clamps_extreme_levels_without_overflow_or_oom() {
        let extreme = RamsesToolkitRequest {
            preset: None,
            levelmin: 0,
            levelmax: u32::MAX,
            ..Default::default()
        };
        let nml = generate_ramses_nml(&extreme);
        assert!(nml.contains("levelmin=4\n"));
        assert!(nml.contains("levelmax=24\n"));
        let m_refine_line = nml
            .lines()
            .find(|l| l.starts_with("m_refine="))
            .expect("m_refine line");
        assert_eq!(m_refine_line.split(',').count(), 21);

        let inverted = RamsesToolkitRequest {
            preset: None,
            levelmin: 20,
            levelmax: 10_000_000,
            ..Default::default()
        };
        let nml_inv = generate_ramses_nml(&inverted);
        assert!(nml_inv.contains("levelmin=12\n"));
        assert!(nml_inv.contains("levelmax=24\n"));
    }

    #[test]
    fn generate_ramses_nml_emits_initial_aexp_ini_and_target_aout() {
        let req = RamsesPreset::ClusterIcmMhd.default_request();
        let resp = run_ramses_toolkit(&req).expect("cluster preset should succeed");
        // For z = 0.1, z_ini = clamp(0.1 * 3 + 40, 50, 120) = 50 => aexp_ini = 1/51 ~ 0.019608
        assert!(
            resp.ramses_nml.contains("aexp_ini=0.019608"),
            "Expected high-z aexp_ini=0.019608, got:\n{}",
            resp.ramses_nml
        );
        // Target output redshift z = 0.1 => aout = 1/1.1 ~ 0.909091
        assert!(resp.ramses_nml.contains("&OUTPUT_PARAMS"));
        assert!(
            resp.ramses_nml.contains("aout=0.909091"),
            "Expected target aout=0.909091 in &OUTPUT_PARAMS"
        );
    }

    #[test]
    fn bridge_probe_is_bounded_and_path_free() {
        // The probe runs against a BRIDGE_PROBE_BUDGET deadline: pin the budget instead of timing the host's Python.
        assert!(BRIDGE_PROBE_BUDGET <= Duration::from_secs(3));
        let status = probe_local_ramses_bridge();
        assert_eq!(status.toolkit, "ramses");
        assert!(status.native_available);
        let serialized = serde_json::to_string(&status).expect("serialize status");
        assert!(!serialized.contains("/usr/"), "must not leak filesystem paths");
        assert!(!serialized.contains("/bin/"), "must not leak filesystem paths");
        assert!(!serialized.contains("sys.executable"));
    }

    #[test]
    fn python_probe_candidates_prioritize_cgs_python_and_deduplicate() {
        assert_eq!(
            python_probe_candidates_from_env(Some(" /opt/venv/bin/python ")),
            vec![
                "/opt/venv/bin/python".to_string(),
                "python3".to_string(),
                "python".to_string(),
            ]
        );
        assert_eq!(
            python_probe_candidates_from_env(Some("python")),
            vec!["python".to_string(), "python3".to_string()]
        );
        assert_eq!(
            python_probe_candidates_from_env(Some("")),
            vec!["python3".to_string(), "python".to_string()]
        );
        assert_eq!(
            python_probe_candidates_from_env(None),
            vec!["python3".to_string(), "python".to_string()]
        );
    }

    #[test]
    fn wave97c_golden_parity_ramses_kernels_and_nml() {
        let req = RamsesPreset::CosmoZoomCgm.default_request();
        let resp = run_ramses_toolkit(&req).expect("cosmo zoom preset must succeed");

        // Verify mean_molecular_weight & Jeans curve exact physical parity (<= 1e-12)
        for pt in &resp.jeans_curve {
            let n_h = 10.0_f64.powf(pt.log10_nh);
            let t_eq_ref = equilibrium_temperature_k(n_h, req.rt_enabled, req.redshift);
            let rel_eq = (pt.t_eq_k - t_eq_ref).abs() / t_eq_ref.max(1e-30);
            assert!(rel_eq <= 1e-12, "t_eq_k parity drift: {rel_eq}");

            let x_ion_ref = 1.0 / (1.0 + (8000.0 / pt.t_eff_k.max(10.0)).powf(3.0));
            let x_mol_ref = 1.0 / (1.0 + (100.0 / n_h.max(1e-8)).powf(1.5));
            let mu_ref = 0.60 * x_ion_ref + (1.22 + 0.90 * x_mol_ref * (1.0 - x_ion_ref)) * (1.0 - x_ion_ref);
            let mu_opt = mean_molecular_weight(n_h, pt.t_eff_k);
            let rel_mu = (mu_opt - mu_ref).abs() / mu_ref;
            assert!(rel_mu <= 1e-12, "mean_molecular_weight parity drift: {rel_mu}");
        }

        // Verify octree volume conservation and namelist format
        let vol_sum: f64 = resp.octree_levels.iter().map(|l| l.volume_fraction).sum();
        assert!((vol_sum - 1.0).abs() <= 1e-12, "octree volume sum drift: {vol_sum}");
        let mass_sum: f64 = resp.octree_levels.iter().map(|l| l.mass_fraction).sum();
        assert!((mass_sum - 1.0).abs() <= 1e-12, "octree mass sum drift: {mass_sum}");
        assert!(resp.ramses_nml.contains("&REFINE_PARAMS\nm_refine="));
        assert!(resp.ramses_nml.contains("\njeans_refine="));
        assert!(resp.ramses_nml.contains("&OUTPUT_PARAMS\nnoutput=1\n"));
    }

    #[test]
    fn golden_parity_ramses_jeans_and_mu_curves() {
        let req = RamsesToolkitRequest::default();
        let res = run_ramses_toolkit(&req).expect("default RAMSES run should succeed");
        let (_, clean) = validate_request(&req).expect("validate");

        // Verify mean_molecular_weight against direct powf reference
        for &(n_h, t_k) in &[(1e-4, 1.0e6), (1.0, 8.0e3), (1.0e3, 35.0)] {
            let got = mean_molecular_weight(n_h, t_k);
            let x_ion = 1.0 / (1.0 + (8000.0 / t_k.max(10.0)).powf(3.0));
            let x_mol = 1.0 / (1.0 + (100.0 / n_h.max(1e-8)).powf(1.5));
            let expected = 0.60 * x_ion + (1.22 + 0.90 * x_mol * (1.0 - x_ion)) * (1.0 - x_ion);
            let rel = (got - expected).abs() / expected.abs().max(1e-12);
            assert!(rel <= 1e-12, "mu parity mismatch: got={got}, expected={expected}");
        }

        // Verify Jeans curve points against direct powf/log10 reference
        let dx_min_pc = res.summary.dx_min_pc;
        for (i, pt) in res.jeans_curve.iter().enumerate() {
            let frac = i as f64 / 63.0;
            let log10_nh = -5.0 + frac * 10.0;
            let n_h = 10.0_f64.powf(log10_nh);
            let rho = MU_H * M_P_CGS * n_h;
            let t_eq = equilibrium_temperature_k(n_h, clean.rt_enabled, clean.redshift);
            let t_poly = clean.t_floor_k * (n_h / clean.n_star_cm3).powf(clean.gamma_poly - 1.0);
            let t_eff = t_eq.max(t_poly);
            let mu = mean_molecular_weight(n_h, t_eff);
            let c_s2 = GAMMA_AD * K_B_CGS * t_eff / (mu * M_P_CGS);
            let lambda_j_pc = (PI * c_s2 / (G_CGS * rho)).sqrt() / PC_CM;
            let n_jeans = lambda_j_pc / dx_min_pc.max(1.0e-12);

            let rel_t = (pt.t_eff_k - t_eff).abs() / t_eff.abs().max(1e-12);
            let rel_nj = (pt.n_jeans - n_jeans).abs() / n_jeans.abs().max(1e-12);
            assert!(rel_t <= 1e-12, "T_eff parity mismatch at {i}: rel={rel_t}");
            assert!(rel_nj <= 1e-12, "N_J parity mismatch at {i}: rel={rel_nj}");
        }
    }

    #[test]
    fn truelove_safe_matches_target_nj_and_t_truelove_across_all_presets() {
        for preset in [
            RamsesPreset::CosmoZoomCgm,
            RamsesPreset::IsolatedDiskIsm,
            RamsesPreset::GmcTurbulentCollapse,
            RamsesPreset::HighzRtReionization,
            RamsesPreset::ClusterIcmMhd,
        ] {
            let req = preset.default_request();
            let target_nj = req.jeans_ncells.max(4) as f64;
            let resp = run_ramses_toolkit(&req).expect("preset must succeed");

            assert!(
                resp.summary.truelove_satisfied,
                "{:?} should satisfy Truelove criterion (min_jeans_cells={}, target={target_nj})",
                preset,
                resp.summary.min_jeans_cells
            );
            assert_eq!(
                resp.summary.truelove_satisfied,
                resp.summary.min_jeans_cells >= target_nj
            );
            for pt in &resp.jeans_curve {
                assert_eq!(
                    pt.truelove_safe,
                    pt.n_jeans >= target_nj,
                    "{:?} truelove_safe mismatch vs n_jeans >= {target_nj}",
                    preset
                );
                assert_eq!(
                    pt.truelove_safe,
                    pt.t_eff_k >= pt.t_truelove_k,
                    "{:?} truelove_safe ({}) contradicts t_eff_k ({}) >= t_truelove_k ({})",
                    preset,
                    pt.truelove_safe,
                    pt.t_eff_k,
                    pt.t_truelove_k
                );
            }
        }

        // Also test a borderline case where target_nj = 8 fails while N_J >= 4 would falsely pass
        let mut borderline = RamsesPreset::IsolatedDiskIsm.default_request();
        borderline.levelmax = 15;
        borderline.t_floor_k = 50.0;
        borderline.jeans_ncells = 8;
        let resp = run_ramses_toolkit(&borderline).expect("borderline run");
        assert!(resp.summary.min_jeans_cells >= 4.0 && resp.summary.min_jeans_cells < 8.0);
        assert!(!resp.summary.truelove_satisfied);
        assert!(resp
            .jeans_curve
            .iter()
            .any(|pt| !pt.truelove_safe && pt.t_eff_k < pt.t_truelove_k));
    }

    #[test]
    fn isolated_runs_emit_units_params_and_validate_rejects_invalid_bounds() {
        for preset in [RamsesPreset::IsolatedDiskIsm, RamsesPreset::GmcTurbulentCollapse] {
            let resp = run_ramses_toolkit(&preset.default_request()).expect("isolated preset");
            assert!(!resp.cosmo_enabled);
            assert!(resp.ramses_nml.contains("&UNITS_PARAMS"));
            assert!(resp.ramses_nml.contains("units_length=3.085678e24"));
            assert!(resp.ramses_nml.contains("units_density=1.660539e-24"));
            assert!(resp.ramses_nml.contains("units_time=3.155760e13"));
        }

        let cosmo = run_ramses_toolkit(&RamsesPreset::CosmoZoomCgm.default_request()).unwrap();
        assert!(!cosmo.ramses_nml.contains("&UNITS_PARAMS"));

        let base = RamsesToolkitRequest::default();
        let bad_cases = [
            RamsesToolkitRequest { box_len_mpc_h: 0.0, ..base.clone() },
            RamsesToolkitRequest { box_len_mpc_h: -1.0, ..base.clone() },
            RamsesToolkitRequest { redshift: -0.1, ..base.clone() },
            RamsesToolkitRequest { levelmin: 10, levelmax: 10, ..base.clone() },
            RamsesToolkitRequest { levelmin: 12, levelmax: 8, ..base.clone() },
            RamsesToolkitRequest { m_refine: 0.0, ..base.clone() },
            RamsesToolkitRequest { jeans_ncells: 0, ..base.clone() },
            RamsesToolkitRequest { t_floor_k: -10.0, ..base.clone() },
            RamsesToolkitRequest { gamma_poly: 0.0, ..base.clone() },
            RamsesToolkitRequest { n_star_cm3: 0.0, ..base.clone() },
            RamsesToolkitRequest { mach_number: -3.0, ..base.clone() },
            RamsesToolkitRequest { virial_alpha: 0.0, ..base.clone() },
            RamsesToolkitRequest { b_turb: 0.0, ..base.clone() },
            RamsesToolkitRequest { plasma_beta: -1.0, ..base.clone() },
            RamsesToolkitRequest { eps_star_base: 0.0, ..base },
        ];
        for bad in bad_cases {
            assert!(
                validate_request(&bad).is_err(),
                "validate_request must reject invalid request: {:?}",
                bad
            );
        }
    }

    #[test]
    fn pymses_script_passes_python_ast_parse_across_all_presets() {
        let py_bin = python_probe_candidates()
            .into_iter()
            .next()
            .unwrap_or_else(|| "python3".to_string());
        for preset in [
            RamsesPreset::CosmoZoomCgm,
            RamsesPreset::IsolatedDiskIsm,
            RamsesPreset::GmcTurbulentCollapse,
            RamsesPreset::HighzRtReionization,
            RamsesPreset::ClusterIcmMhd,
        ] {
            let resp = run_ramses_toolkit(&preset.default_request()).expect("preset");
            let out = Command::new(&py_bin)
                .args(["-c", "import ast, sys; ast.parse(sys.argv[1])", &resp.pymses_script])
                .output()
                .expect("python3 must run ast.parse");
            assert!(
                out.status.success(),
                "pymses_script for {:?} failed ast.parse: {}",
                preset,
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }

    #[test]
    fn probe_candidates_respect_cgs_python_env_virtual_env_and_refresh() {
        let root = std::env::temp_dir().join(format!("ramses-probe-test-{}", std::process::id()));
        let _ = std::fs::remove_dir_all(&root);
        let cgs_env = root.join("cgs_env");
        let venv = root.join("venv");
        std::fs::create_dir_all(cgs_env.join("bin")).unwrap();
        std::fs::create_dir_all(venv.join("bin")).unwrap();
        let cgs_py = cgs_env.join("bin/python3");
        let venv_py = venv.join("bin/python3");
        std::fs::write(&cgs_py, "").unwrap();
        std::fs::write(&venv_py, "").unwrap();

        let candidates = python_probe_candidates_from_env_full(
            None,
            Some(cgs_env.to_str().unwrap()),
            Some(venv.to_str().unwrap()),
            None,
        );
        assert_eq!(candidates[0], cgs_py.to_string_lossy());
        assert_eq!(candidates[1], venv_py.to_string_lossy());

        #[cfg(unix)]
        {
            let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
            use std::os::unix::fs::PermissionsExt;
            let mock_py = root.join("mock_python.sh");
            std::fs::write(
                &mock_py,
                "#!/bin/sh\necho 'pymses=0:'\necho 'osyris=1:3.2.1'\necho 'yt=1:4.4.4'\n",
            )
            .unwrap();
            std::fs::set_permissions(&mock_py, std::fs::Permissions::from_mode(0o755)).unwrap();

            let st1 = probe_local_ramses_bridge_for_python(
                Some(mock_py.to_str().unwrap()),
                false,
                true,
            );
            assert!(!st1.pymses_available);
            assert!(st1.osyris_available);
            assert_eq!(st1.osyris_version.as_deref(), Some("3.2.1"));
            assert!(st1.yt_available);
            assert_eq!(st1.yt_version.as_deref(), Some("4.4.4"));
            assert!(st1.external_available);

            // Update mock output; cached call returns old version, refresh=true returns new version
            std::fs::write(
                &mock_py,
                "#!/bin/sh\necho 'pymses=0:'\necho 'osyris=1:3.3.0'\necho 'yt=1:4.5.0'\n",
            )
            .unwrap();
            let cached = probe_local_ramses_bridge_for_python(
                Some(mock_py.to_str().unwrap()),
                false,
                false,
            );
            assert_eq!(cached.osyris_version.as_deref(), Some("3.2.1"));

            let refreshed = probe_local_ramses_bridge_for_python(
                Some(mock_py.to_str().unwrap()),
                false,
                true,
            );
            assert_eq!(refreshed.osyris_version.as_deref(), Some("3.3.0"));
            assert_eq!(refreshed.yt_version.as_deref(), Some("4.5.0"));
        }

        let _ = std::fs::remove_dir_all(&root);
    }

    #[cfg(unix)]
    static PROBE_TEST_LOCK: std::sync::Mutex<()> = std::sync::Mutex::new(());

    #[cfg(unix)]
    #[test]
    fn ramses_exe_env_override_discovers_binary_and_rejects_missing_path() {
        let _lock = PROBE_TEST_LOCK.lock().unwrap_or_else(|e| e.into_inner());
        use std::os::unix::fs::PermissionsExt;

        struct EnvReset(Option<std::ffi::OsString>);
        impl Drop for EnvReset {
            fn drop(&mut self) {
                match self.0.as_ref() {
                    Some(v) => std::env::set_var("RAMSES_EXE", v),
                    None => std::env::remove_var("RAMSES_EXE"),
                }
            }
        }
        let _guard = EnvReset(std::env::var_os("RAMSES_EXE"));

        let root = std::env::temp_dir().join(format!(
            "cgs-ramses-exe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&root).unwrap();
        let fake_ramses = root.join("ramses3d");
        std::fs::write(&fake_ramses, "#!/bin/sh\necho '3.1.0'\n").unwrap();
        std::fs::set_permissions(&fake_ramses, std::fs::Permissions::from_mode(0o755)).unwrap();

        std::env::set_var("RAMSES_EXE", &fake_ramses);
        let st_ok =
            probe_local_ramses_bridge_for_python(Some("/nonexistent/python"), true, true);
        assert!(st_ok.ramses_available);
        assert_eq!(st_ok.ramses_version.as_deref(), Some("3.1.0"));
        assert!(st_ok.external_available);

        let missing = root.join("missing_ramses");
        std::env::set_var("RAMSES_EXE", &missing);
        let st_missing =
            probe_local_ramses_bridge_for_python(Some("/nonexistent/python"), true, false);
        if crate::subprocess_probe::probe_external_binary(None, &["ramses3d", "ramses"]).is_none() {
            assert!(!st_missing.ramses_available);
            assert!(st_missing.ramses_version.is_none());
        }

        let _ = std::fs::remove_dir_all(&root);
    }
}
