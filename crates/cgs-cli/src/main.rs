//! HaloSight CLI (`cgs`):
//! - `cgs serve --port 8790 --snapshot <path|demo-cgm>`
//! - `cgs bench --cells 200000 --resolution 128`
//! - `cgs raycast --snapshot <path|demo-cgm> --origin 25,0,-200 --direction 0,0,1 --length 400 [--latex|--json]`
//! - `cgs radial-stats --snapshot <path|demo-cgm> --ion OVI --threshold 13.5 --bins 0,50,100,150,200 [--latex|--csv|--json]`

use cgs_core::kernel_ray::{EstimatorRecord, RayEstimator};
use cgs_core::{
    all_16_ion_densities_with_model, compute_kinematics, compute_radial_ensemble_stats,
    format_radial_ensemble_csv, format_radial_ensemble_latex, spice_extract_ions,
    synthesize_all_16_ions, synthesize_all_16_ions_scalar, voxelize_cube, DerivedCacheKey,
    DerivedDiskCache, EnsembleSightlineSample, GasSnapshot, IonId, IonizationModel,
    RadialEnsembleStats, RayCastResult, RaySpec, SpatialIndex, SpectrumKinematics, SpiceConfig,
    SynthesisConfig, VolumeField, VolumeRequest, ALL_IONS, ENGINE_VERSION,
};
use cgs_server::{
    default_cache_dir, invoke_local_api_bytes, invoke_local_api_json, serve,
    toolkit_status_subpath, AppState, LocalApi, CANONICAL_TOOLKIT_SLUGS,
};
use clap::{CommandFactory, Parser, Subcommand, ValueEnum};
use std::f64::consts::TAU;
use std::net::{IpAddr, SocketAddr};
use std::path::{Path, PathBuf};
use std::process::ExitCode;
use std::sync::atomic::{AtomicU64, Ordering};
use std::time::{Instant, SystemTime, UNIX_EPOCH};
use tracing_subscriber::EnvFilter;

mod survey_run;

/// Structured CLI error distinguishing argument/validation errors (exit code 2)
/// from runtime/IO/solver failures (exit code 1).
#[derive(Debug, Clone, PartialEq, Eq)]
enum CliError {
    Usage(String),
    Runtime(String),
}

impl std::fmt::Display for CliError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::Usage(msg) | Self::Runtime(msg) => write!(f, "{msg}"),
        }
    }
}

impl std::error::Error for CliError {}

impl From<std::io::Error> for CliError {
    fn from(err: std::io::Error) -> Self {
        Self::Runtime(err.to_string())
    }
}

impl From<serde_json::Error> for CliError {
    fn from(err: serde_json::Error) -> Self {
        Self::Runtime(err.to_string())
    }
}

impl From<Box<dyn std::error::Error>> for CliError {
    fn from(err: Box<dyn std::error::Error>) -> Self {
        Self::Runtime(err.to_string())
    }
}

fn print_with_single_trailing_newline(content: &str) {
    let trimmed = content.trim_end_matches(['\r', '\n']);
    println!("{trimmed}");
}

fn try_run_pyigm_upstream_cli(
    req: &cgs_core::pyigm_toolkit::PyigmToolkitRequest,
) -> Option<serde_json::Value> {
    let worker_script = std::env::var("CGS_UPSTREAM_COSMO_IGM_WORKER")
        .ok()
        .map(std::path::PathBuf::from)
        .filter(|p| p.is_file())
        .or_else(|| {
            let candidates = [
                std::path::PathBuf::from("scripts/upstream_cosmo_igm_worker.py"),
                std::path::PathBuf::from(env!("CARGO_MANIFEST_DIR"))
                    .join("../../scripts/upstream_cosmo_igm_worker.py"),
            ];
            candidates.into_iter().find(|p| p.is_file())
        })?;
    let payload = serde_json::to_vec(req).ok()?;
    for exe in cgs_core::pyigm_toolkit::candidate_pyigm_pythons() {
        let mut child = match std::process::Command::new(&exe)
            .arg(&worker_script)
            .args(["--toolkit", "pyigm"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::null())
            .spawn()
        {
            Ok(c) => c,
            Err(_) => continue,
        };
        if let Some(mut stdin) = child.stdin.take() {
            let _ = std::io::Write::write_all(&mut stdin, &payload);
        }
        if let Ok(out) = child.wait_with_output() {
            if out.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&out.stdout) {
                    if val.get("ok").and_then(|v| v.as_bool()) == Some(true)
                        && val.get("engine_mode").and_then(|v| v.as_str()) == Some("upstream")
                    {
                        return Some(val);
                    }
                }
            }
        }
    }
    None
}

const MAX_RADIAL_BIN_EDGES: usize = 65;
const MAX_RAYS_PER_BIN: usize = 10_000;
const MAX_TOTAL_RADIAL_RAYS: usize = 50_000;
const MIN_BENCH_RESOLUTION: u64 = 16;
const MAX_BENCH_RESOLUTION: u64 = 256;
const MAX_BENCH_CELLS: u64 = 50_000_000;

#[derive(Parser)]
#[command(
    name = "cgs",
    version = ENGINE_VERSION,
    about = "HaloSight — High-Performance Rust Astrophysical Ray-Casting, Voigt & Voxel Engine"
)]
struct Cli {
    #[command(subcommand)]
    command: Commands,
}

#[derive(Subcommand)]
enum Commands {
    /// Start the local / HPC workstation HTTP+WebSocket server.
    Serve {
        #[arg(long, default_value = "127.0.0.1")]
        host: String,
        #[arg(short, long, default_value_t = 8790)]
        port: u16,
        /// Optional snapshot path (.hdf5, .npz, .cgs-snap) or preset (demo-cgm, demo-icm, demo-ism, demo-igm).
        #[arg(short, long)]
        snapshot: Option<String>,
        /// Cell count when loading a synthetic demo preset (1..=50_000_000).
        #[arg(
            long,
            default_value_t = 100_000,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
        )]
        demo_cells: usize,
        #[arg(long, default_value = "ui/dist")]
        ui_dir: String,
        /// Directory containing offline 3D and story portals (defaults to CGS_PORTALS_DIR or "portals").
        #[arg(long)]
        portals_dir: Option<PathBuf>,
        /// Persistent local cache directory (defaults to CGS_CACHE_DIR or cgs_server::default_cache_dir()).
        #[arg(long)]
        cache_dir: Option<PathBuf>,
    },
    /// Build a `.cgs-idx` Morton spatial brick sidecar alongside an HDF5, `.cgs-snap`, or `.npz` snapshot.
    BuildIndex {
        /// Path to HDF5 file, snapdir_* directory, `.cgs-snap`, or `.npz` snapshot.
        #[arg(short, long)]
        snapshot: PathBuf,
        /// Target gas cells per spatial brick (default: 65536).
        #[arg(long, default_value_t = 65_536)]
        brick_cells: usize,
        /// Emit machine-readable JSON summary.
        #[arg(long)]
        json: bool,
    },
    /// Run performance benchmarks for KD-tree build, native raycast + 16-ion Voigt, N^3 M4 voxelization, and derived cache.
    Bench {
        /// Number of unstructured gas cells in synthetic CGM halo.
        #[arg(
            short,
            long,
            default_value_t = 100_000,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
        )]
        cells: usize,
        /// Voxel cube resolution N (N^3, valid range 16..=256).
        #[arg(
            short,
            long,
            default_value_t = 128,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(MIN_BENCH_RESOLUTION..=MAX_BENCH_RESOLUTION)
        )]
        resolution: usize,
        /// Emit machine-readable JSON benchmark report.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Trace a single 3D sightline and print 16-ion column densities & equivalent widths.
    /// Use `cgs raycast hosted ...` for live Rust Option B raycasting on hosted `.cgs1` gas bundles.
    Raycast {
        #[command(subcommand)]
        subcommand: Option<RaycastSubcommand>,
        #[arg(short, long, default_value = "", hide_default_value = true)]
        snapshot: String,
        /// Cell count when loading a synthetic demo preset (1..=50_000_000).
        #[arg(
            long,
            default_value_t = 100_000,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
        )]
        demo_cells: usize,
        /// Ray origin x,y,z in kpc.
        #[arg(long, default_value = "25,0,-200", allow_hyphen_values = true)]
        origin: String,
        /// Ray direction dx,dy,dz.
        #[arg(long, default_value = "0,0,1", allow_hyphen_values = true)]
        direction: String,
        /// Ray path length in kpc.
        #[arg(long, default_value_t = 400.0, allow_negative_numbers = true)]
        length: f64,
        /// Custom 2-point sightline start x,y,z in kpc (requires --p1; conflicts with --origin/--direction/--length).
        #[arg(
            long,
            allow_hyphen_values = true,
            requires = "p1",
            conflicts_with_all = ["origin", "direction", "length"]
        )]
        p0: Option<String>,
        /// Custom 2-point sightline end x,y,z in kpc (requires --p0; conflicts with --origin/--direction/--length).
        #[arg(
            long,
            allow_hyphen_values = true,
            requires = "p0",
            conflicts_with_all = ["origin", "direction", "length"]
        )]
        p1: Option<String>,
        /// Export synthesized 1D spectrum for --export-ion to a FITS (.fits/.fit) or ASCII (.dat/.txt) file.
        #[arg(long)]
        out: Option<PathBuf>,
        /// Ion transition to export when --out is provided (default HI).
        #[arg(long, default_value = "HI")]
        export_ion: String,
        /// Optional fixed step size in kpc for nearest-cell sampling (omit for the exact estimator).
        #[arg(long, allow_negative_numbers = true)]
        step_kpc: Option<f64>,
        /// Number of parallel sample points along the ray (default 512).
        #[arg(
            long,
            default_value_t = 512,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=1_000_000)
        )]
        num_samples: usize,
        /// Add cosmological Hubble flow H(z) (s - s_ref) to line-of-sight velocities.
        #[arg(long, default_value_t = false)]
        hubble_flow: bool,
        /// Resolving power R (e.g. 20000 for COS/FUV, 45000 for HIRES).
        #[arg(short = 'r', long, default_value_t = 20_000.0, allow_negative_numbers = true)]
        resolving_power: f64,
        /// Continuum signal-to-noise ratio per resolution element (FWHM = c/R).
        #[arg(long, default_value_t = 30.0, allow_negative_numbers = true)]
        snr: f64,
        /// Turbulent broadening in km/s, added in quadrature to every cell's thermal width (0 adds none).
        #[arg(long = "b-turb", default_value_t = cgs_core::voigt::DEFAULT_B_TURB_KMS, allow_negative_numbers = true)]
        b_turb_kms: f64,
        /// H I neutral-fraction source: 'snapshot' (use snapshot x_HI when present, CLOUDY fallback)
        /// 'cloudy' (force CLOUDY ionization table even when snapshot x_HI is present), or 'eeos'
        /// (snapshot x_HI, but atomic H I = SH03 cold fraction x (1 - f_H2 BR06) in eEOS star-forming cells).
        #[arg(long, default_value = "snapshot", value_parser = ["snapshot", "cloudy", "eeos"])]
        hi_model: String,
        /// Sightline estimator: 'auto' (kernel integral for particle data that records its smoothing
        /// kernel, box intersection for recorded grid cells, nearest cell otherwise), 'kernel', or 'nearest_cell'.
        #[arg(long, default_value = "auto", value_parser = RayEstimator::from_name)]
        estimator: RayEstimator,
        /// Run multi-component Voigt fitting.
        #[arg(long, default_value_t = false)]
        fit: bool,
        /// CLOUDY ionization model grid (`c23-fg20` default, or `c17-fg11`).
        #[arg(long)]
        model: Option<String>,
        /// Comma-separated line ids of the halosight-v1 list to synthesise beyond the 16 ions
        /// (e.g. `OVI_1037,HI_1025,SII_1259`; at most 64; a server lists every id at `GET /api/lines`).
        #[arg(long)]
        lines: Option<String>,
        /// Extract SPICE absorption components across all 16 ions (included in --json output and summary).
        #[arg(long, default_value_t = false)]
        absorbers: bool,
        /// Use literal SALSA-compatible SPICE absorber extraction (implies --absorbers).
        #[arg(long, default_value_t = false)]
        salsa_compat: bool,
        /// Output full JSON instead of tabular summary.
        #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "csv"])]
        json: bool,
        /// Output publication-ready LaTeX tabular of 16-ion observational kinematics.
        #[arg(long, default_value_t = false, conflicts_with_all = ["json", "csv"])]
        latex: bool,
        /// Output RFC-4180 CSV table of 16-ion column densities and kinematics.
        #[arg(long, default_value_t = false, conflicts_with_all = ["json", "latex"])]
        csv: bool,
    },
    /// Compute binned radial ensemble column-density and covering-fraction statistics across a halo.
    RadialStats {
        /// Snapshot path (.hdf5, .npz, .cgs-snap) or preset (demo-cgm, demo-icm, demo-ism, demo-igm).
        #[arg(short, long, default_value = "", hide_default_value = true)]
        snapshot: String,
        /// Cell count when loading a synthetic demo preset (1..=50_000_000).
        #[arg(
            long,
            default_value_t = 50_000,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
        )]
        demo_cells: usize,
        /// Canonical ion name (e.g., HI, MgII, CIV, OVI, NeVIII, OVII, OVIII, FeXVII).
        #[arg(long, default_value = "OVI")]
        ion: String,
        /// Covering fraction column-density threshold log10(N / cm^-2).
        #[arg(long, default_value_t = 13.5, allow_negative_numbers = true)]
        threshold: f64,
        /// Impact-parameter bin edges in kpc (comma-separated, e.g. "0,50,100,150,200") or integer bin count (e.g. "5").
        #[arg(long, default_value = "0,50,100,150,200")]
        bins: String,
        /// Number of azimuthal sightlines sampled per radial bin (1..=10000).
        #[arg(
            long,
            default_value_t = 8,
            value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=(MAX_RAYS_PER_BIN as u64))
        )]
        rays_per_bin: usize,
        /// Ray path length along the line of sight in kpc.
        #[arg(long, default_value_t = 400.0, allow_negative_numbers = true)]
        length: f64,
        /// CLOUDY ionization model grid (`c23-fg20` default, or `c17-fg11`).
        #[arg(long)]
        model: Option<String>,
        /// Output ready-to-paste ApJ AASTeX deluxetable LaTeX.
        #[arg(long, default_value_t = false, conflicts_with_all = ["csv", "json"])]
        latex: bool,
        /// Output RFC-4180 CSV radial summary table.
        #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "json"])]
        csv: bool,
        /// Output structured JSON radial statistics.
        #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "csv"])]
        json: bool,
    },
    /// Run the synthetic grizli-style JWST/HST slitless grism forward model, p(z) fit and line fluxes (not upstream grizli).
    Grizli {
        /// Preset (`niriss_glass_z185`, `nircam_fresco_z52`, `nircam_eiger_z61`, `hst_wfc3_g141_z135`).
        #[arg(long, default_value = "niriss_glass_z185")]
        preset: String,
        /// Grism disperser (`niriss_gr150r`, `niriss_gr150c`, `nircam_wfss_f356w`, `nircam_wfss_f444w`, `hst_wfc3_g102`, `hst_wfc3_g141`).
        #[arg(long)]
        grism: Option<String>,
        /// Target redshift z_true.
        #[arg(long, allow_negative_numbers = true)]
        z_true: Option<f64>,
        /// Minimum redshift for joint 2D p(z) scan.
        #[arg(long, allow_negative_numbers = true)]
        z_min: Option<f64>,
        /// Maximum redshift for joint 2D p(z) scan.
        #[arg(long, allow_negative_numbers = true)]
        z_max: Option<f64>,
        /// Comma-separated observing position angles in degrees (e.g. `0,90`).
        #[arg(long, allow_hyphen_values = true)]
        pa: Option<String>,
        /// Relative contamination flux strength (`0.0..=3.0`).
        #[arg(long, allow_negative_numbers = true)]
        contam_strength: Option<f64>,
        /// Direct-image continuum half-light radius R_e in arcsec.
        #[arg(long, allow_negative_numbers = true)]
        r_eff: Option<f64>,
        /// H-alpha line flux in 1e-17 erg s^-1 cm^-2.
        #[arg(long, allow_negative_numbers = true)]
        flux_ha: Option<f64>,
        /// [OIII] 5007 line flux in 1e-17 erg s^-1 cm^-2.
        #[arg(long, allow_negative_numbers = true)]
        flux_oiii: Option<f64>,
        /// [OII] 3727 line flux in 1e-17 erg s^-1 cm^-2.
        #[arg(long, allow_negative_numbers = true)]
        flux_oii: Option<f64>,
        /// Emit full machine-readable JSON output.
        #[arg(long, default_value_t = false)]
        json: bool,
        /// Print whether Python grizli is installed instead of running the forward model.
        #[arg(long, default_value_t = false)]
        status: bool,
    },
    /// Run Dual-Engine GalaPy panchromatic UV-to-radio SED modeling & dust attenuation.
    Galapy(Box<GalapyArgs>),
    /// Run Dual-Engine galax (GalacticDynamics/galax) symplectic orbit integration, mock tidal stream spray, and forward-mode parameter gradients.
    Galax(Box<GalaxArgs>),
    /// Run the Dual-Engine halox differentiable HMF, linear bias, c(M,z), and sensitivity toolkit.
    Halox {
        /// Cosmology preset (`planck18_z0`, `cluster_survey_z05`, `highz_jwst_z6`, `des_y3_low_s8`).
        #[arg(long, default_value = "planck18_z0")]
        preset: String,
        /// Present-day matter density Omega_m,0.
        #[arg(long, allow_negative_numbers = true)]
        omega_m: Option<f64>,
        /// Present-day baryon density Omega_b,0.
        #[arg(long, allow_negative_numbers = true)]
        omega_b: Option<f64>,
        /// Dimensionless Hubble parameter h.
        #[arg(long, allow_negative_numbers = true)]
        h: Option<f64>,
        /// Matter fluctuation amplitude sigma_8.
        #[arg(long, allow_negative_numbers = true)]
        sigma8: Option<f64>,
        /// Primordial scalar spectral index n_s.
        #[arg(long, allow_negative_numbers = true)]
        n_s: Option<f64>,
        /// Evaluation redshift z.
        #[arg(long, allow_negative_numbers = true)]
        redshift: Option<f64>,
        /// Overdensity mass definition (`200m`, `200c`, `500c`, `vir`).
        #[arg(long)]
        mdef: Option<String>,
        /// HMF model (`tinker08`, `tinker10`).
        #[arg(long)]
        hmf_model: Option<String>,
        /// Concentration-mass model (`diemer19`, `dutton14`).
        #[arg(long)]
        conc_model: Option<String>,
        /// Number of mass bins (16..=128).
        #[arg(long)]
        n_mass_bins: Option<usize>,
        /// Emit full machine-readable JSON output.
        #[arg(long, default_value_t = false)]
        json: bool,
        /// Print local Python/JAX halox bridge status instead of running the solver.
        #[arg(long, default_value_t = false)]
        status: bool,
    },
    /// Run the Dual-Engine DSPS / Diffstar differentiable SPS, SFH(t), photometry, and gradient toolkit.
    Dsps {
        /// Galaxy preset (`mw_starforming_z0`, `quenched_elliptical_z05`, `dusty_starburst_z2`, `highz_jwst_z6`).
        #[arg(long, default_value = "mw_starforming_z0")]
        preset: String,
        /// Observation redshift z.
        #[arg(long, allow_negative_numbers = true)]
        redshift: Option<f64>,
        /// Log10 halo mass at t_obs in M_sun.
        #[arg(long, allow_negative_numbers = true)]
        lgm_halo: Option<f64>,
        /// Diffstar critical halo mass log10(M_crit / M_sun).
        #[arg(long, allow_negative_numbers = true)]
        lgm_crit: Option<f64>,
        /// Peak main-sequence efficiency log10(eps_ms).
        #[arg(long, allow_negative_numbers = true)]
        lg_eps_ms: Option<f64>,
        /// Quenching onset cosmic time t_quench in Gyr.
        #[arg(long, allow_negative_numbers = true)]
        t_quench: Option<f64>,
        /// Smooth quenching transition width dt_quench in Gyr.
        #[arg(long, allow_negative_numbers = true)]
        dt_quench: Option<f64>,
        /// Post-quenching SFR floor log10(q_drop).
        #[arg(long, allow_negative_numbers = true)]
        lg_q_drop: Option<f64>,
        /// Metallicity log10(Z / Z_sun).
        #[arg(long, allow_negative_numbers = true)]
        lg_z_solar: Option<f64>,
        /// Dust V-band attenuation A_V in mag.
        #[arg(long, allow_negative_numbers = true)]
        a_v: Option<f64>,
        /// Dust attenuation law (`calzetti`, `charlot_fall`).
        #[arg(long)]
        dust_law: Option<String>,
        /// Filter suite (`all`, `jwst`, `hst`, `sdss`, `lsst`).
        #[arg(long)]
        filter_suite: Option<String>,
        /// Emit full machine-readable JSON output.
        #[arg(long, default_value_t = false)]
        json: bool,
        /// Print local Python/JAX dsps bridge status instead of running the solver.
        #[arg(long, default_value_t = false)]
        status: bool,
    },
    /// Run the Dual-Engine Powderday/Firefly 3D dust-RT, multi-band mock imaging, and full-spectrum inversion toolkit.
    Powderday {
        /// Preset (`fire2_m12i_z0`, `tng50_starburst_z2`, `simba_smg_z3`, `fire2_dwarf_z6`).
        #[arg(long, default_value = "fire2_m12i_z0")]
        preset: String,
        /// Hydro-snapshot suite (`fire2`, `illustris_tng`, `gizmo_simba`, `custom`).
        #[arg(long)]
        suite: Option<String>,
        /// Total stellar mass log10(M_star / M_sun) (7.0..=12.5).
        #[arg(long, allow_negative_numbers = true)]
        log10_mstar: Option<f64>,
        /// Star formation rate in M_sun/yr (0.01..=2000.0).
        #[arg(long, allow_negative_numbers = true)]
        sfr: Option<f64>,
        /// Stellar/gas metallicity Z / Z_sun (0.01..=3.0).
        #[arg(long, allow_negative_numbers = true)]
        metallicity: Option<f64>,
        /// Dust-to-metals ratio DTM (0.05..=0.70).
        #[arg(long, allow_negative_numbers = true)]
        dtm: Option<f64>,
        /// Viewing inclination in degrees (0.0..=90.0).
        #[arg(long, allow_negative_numbers = true)]
        inclination: Option<f64>,
        /// Redshift z (0.0..=10.0).
        #[arg(long, allow_negative_numbers = true)]
        redshift: Option<f64>,
        /// Dust law (`draine_mw`, `calzetti`, `smc`).
        #[arg(long)]
        dust_law: Option<String>,
        /// Firefly optical spectrum S/N per pixel (5.0..=200.0).
        #[arg(long, allow_negative_numbers = true)]
        firefly_snr: Option<f64>,
        /// Emit full machine-readable JSON output.
        #[arg(long, default_value_t = false)]
        json: bool,
        /// Print local Python powderday/firefly bridge status instead of running the solver.
        #[arg(long, default_value_t = false)]
        status: bool,
    },
    /// Run Dual-Engine msaexp JWST NIRSpec MSA spectroscopy & redshift template fitting.
    Msaexp {
        /// Preset identifier (glass_z7_oiii, jades_gs_z14, gn_z11, ceers_z2_balmer, cosmos_z08_pa_alpha).
        #[arg(long, default_value = "glass_z7_oiii")]
        preset: String,
        /// Optional JWST NIRSpec grating/filter override (prism_clear, g140m_f100lp, g235m_f170lp, g395m_f290lp).
        #[arg(long)]
        grating: Option<String>,
        /// Optional true redshift override for synthetic NIRSpec MSA observation (0.05..=15.0).
        #[arg(long, allow_negative_numbers = true)]
        redshift: Option<f64>,
        /// Optional lower bound override of redshift search grid (0.0..=14.9).
        #[arg(long, allow_negative_numbers = true)]
        z_min: Option<f64>,
        /// Optional upper bound override of redshift search grid (0.1..=15.0).
        #[arg(long, allow_negative_numbers = true)]
        z_max: Option<f64>,
        /// Optional continuum SNR per pixel override (2.0..=200.0).
        #[arg(long, allow_negative_numbers = true)]
        snr: Option<f64>,
        /// Optional nebular dust reddening E(B-V) override in mag (0.0..=2.0).
        #[arg(long, allow_negative_numbers = true)]
        dust_ebv: Option<f64>,
        /// Optional emission-line strength scale factor override (0.0..=10.0).
        #[arg(long, allow_negative_numbers = true)]
        line_strength: Option<f64>,
        /// Optional compact-source MSA shutter LSF scale factor override (0.5..=2.5).
        #[arg(long, allow_negative_numbers = true)]
        lsf_scale: Option<f64>,
        /// Optional 1D JWST FITS (*.fits, *.fits.gz) or CSV/TSV/ASCII spectrum file to fit.
        #[arg(long)]
        input: Option<std::path::PathBuf>,
        /// Print local Python msaexp bridge status instead of running template fitting.
        #[arg(long, default_value_t = false)]
        status: bool,
        /// Output full structured JSON result.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Run Dual-Engine pyigm IGM/CGM H I CDDF f(N_HI, X), cosmic incidence l(z), lambda_mfp(z), and CGM covering fraction.
    Pyigm {
        /// Preset ID (cos_halos_z02, kbss_z24, inoue14_igm_z3, worseck14_z45, quiescent_dla_z1).
        #[arg(long, default_value = "kbss_z24")]
        preset: String,
        /// Optional CDDF model override (prochaska2014, inoue2014, double_power_law).
        #[arg(long)]
        model: Option<String>,
        /// Optional target redshift override z in [0.0, 6.5].
        #[arg(short, long, allow_negative_numbers = true)]
        redshift: Option<f64>,
        /// Optional halo virial radius override R_vir in kpc [30, 600].
        #[arg(long, allow_negative_numbers = true)]
        r_vir_kpc: Option<f64>,
        /// Optional CGM H I covering fraction threshold override log10(N_HI / cm^-2) [12, 21].
        #[arg(long, allow_negative_numbers = true)]
        log_nhi_threshold: Option<f64>,
        /// Optional host galaxy population override (star_forming, quiescent, all).
        #[arg(long)]
        population: Option<String>,
        /// Check local Dual-Engine Python pyigm bridge status and exit.
        #[arg(long, default_value_t = false, conflicts_with = "python")]
        status: bool,
        /// Output full JSON payload.
        #[arg(long, default_value_t = false, conflicts_with = "python")]
        json: bool,
        /// Output canonical runnable Python pyigm script.
        #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
        python: bool,
        /// Prefer executing real upstream Python pyigm via scripts/upstream_cosmo_igm_worker.py when installed.
        #[arg(long, default_value_t = false, conflicts_with_all = ["python", "status"])]
        upstream: bool,
    },
    /// Solve spherical velocity-anisotropic equilibrium halos (radial density taper at r_t) and sample N-body ICs (PIANISTpy).
    Pianistpy {
        /// Optional preset ID (mw_nfw_om, dwarf_hernquist_iso, cuspy_dehnen_cuddeford, cluster_plummer_tangential).
        #[arg(long)]
        preset: Option<String>,
        /// Optional halo density profile override: nfw, hernquist, dehnen, plummer.
        #[arg(long)]
        profile: Option<String>,
        /// Optional characteristic halo mass M_0 override in M_sun.
        #[arg(long, allow_negative_numbers = true)]
        mass_msun: Option<f64>,
        /// Optional scale radius r_s override in kpc.
        #[arg(long, allow_negative_numbers = true)]
        r_s_kpc: Option<f64>,
        /// Optional Dehnen inner logarithmic slope gamma override in [0, 2).
        #[arg(long, allow_negative_numbers = true)]
        dehnen_gamma: Option<f64>,
        /// Optional velocity anisotropy model override: isotropic, osipkov_merritt, cuddeford.
        #[arg(long)]
        anisotropy: Option<String>,
        /// Optional anisotropy transition radius r_a override in kpc.
        #[arg(long, allow_negative_numbers = true)]
        r_a_kpc: Option<f64>,
        /// Optional central anisotropy beta_0 override for Cuddeford model in [-0.5, 0.5].
        #[arg(long, allow_hyphen_values = true)]
        beta_0: Option<f64>,
        /// Optional outer radius r_t (density taper reaches zero) override in kpc.
        #[arg(long, allow_negative_numbers = true)]
        r_t_kpc: Option<f64>,
        /// Disable smooth truncation taper approaching r_t.
        #[arg(long, default_value_t = false)]
        no_smooth_truncation: bool,
        /// Optional number of radial profile bins override (24..=160).
        #[arg(long)]
        n_radial: Option<usize>,
        /// Optional number of N-body IC particles override (64..=4000).
        #[arg(long)]
        n_particles: Option<usize>,
        /// Optional deterministic PRNG seed override.
        #[arg(long)]
        seed: Option<u64>,
        /// Print local Python/JAX PIANISTpy bridge status instead of solving a halo.
        #[arg(long, default_value_t = false)]
        status: bool,
        /// Output full structured JSON payload instead of human-readable summary.
        #[arg(long, default_value_t = false)]
        json: bool,
    },
    /// Run Dual-Engine Agama Staeckel-fudge action-angle & self-consistent galactic dynamics solver.
    Agama {
        /// Optional preset ID (mw_mcmillan_qiso, mw_stellar_halo_dpl, thick_disk_warm, compact_elliptical_dpl).
        #[arg(long)]
        preset: Option<String>,
        /// Distribution function family: quasi_isothermal or double_power_law.
        #[arg(long, default_value = "quasi_isothermal")]
        df_kind: String,
        /// Hernquist bulge mass in M_sun.
        #[arg(long, default_value_t = 9.0e9, allow_negative_numbers = true)]
        bulge_mass_msun: f64,
        /// Hernquist bulge scale radius in kpc.
        #[arg(long, default_value_t = 0.7, allow_negative_numbers = true)]
        bulge_scale_kpc: f64,
        /// Miyamoto-Nagai disk mass in M_sun.
        #[arg(long, default_value_t = 5.5e10, allow_negative_numbers = true)]
        disk_mass_msun: f64,
        /// Disk radial scale length in kpc.
        #[arg(long, default_value_t = 3.0, allow_negative_numbers = true)]
        disk_scale_r_kpc: f64,
        /// Disk vertical scale height in kpc.
        #[arg(long, default_value_t = 0.35, allow_negative_numbers = true)]
        disk_scale_z_kpc: f64,
        /// NFW dark halo characteristic mass in M_sun.
        #[arg(long, default_value_t = 1.1e12, allow_negative_numbers = true)]
        halo_mass_msun: f64,
        /// NFW dark halo scale radius in kpc.
        #[arg(long, default_value_t = 18.0, allow_negative_numbers = true)]
        halo_scale_kpc: f64,
        /// Central radial dispersion sigma_r0 in km/s (QuasiIsothermal).
        #[arg(long, default_value_t = 95.0, allow_negative_numbers = true)]
        sigma_r0_kms: f64,
        /// Central vertical dispersion sigma_z0 in km/s (QuasiIsothermal).
        #[arg(long, default_value_t = 55.0, allow_negative_numbers = true)]
        sigma_z0_kms: f64,
        /// Number of self-consistent iterations (1..=15).
        #[arg(long, default_value_t = 6)]
        n_iterations: usize,
        /// Number of radial profile bins (16..=160).
        #[arg(long, default_value_t = 56)]
        n_radial: usize,
        /// Number of mock phase-space stars to sample (64..=4000).
        #[arg(long, default_value_t = 480)]
        n_particles: usize,
        /// Deterministic PRNG seed.
        #[arg(long, default_value_t = 42)]
        seed: u64,
        /// Probe local Python `agama` bridge availability instead of running a model.
        #[arg(long, default_value_t = false, conflicts_with = "python")]
        status: bool,
        /// Emit canonical reproducible `run_agama.py` Python script.
        #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
        python: bool,
        /// Output full structured JSON payload instead of human-readable summary.
        #[arg(long, default_value_t = false, conflicts_with = "python")]
        json: bool,
    },
    /// Run Dual-Engine linetools UV/optical atomic line lookup, velocity slicing, AODM, W_r & CGM AbsSystem builder.
    Linetools(Box<LinetoolsArgs>),
    /// Run Dual-Engine RASCAS/COLT resonant-line MCRT & mock MUSE/KCWI CGM IFU cube synthesis.
    Rascas {
        /// Curated preset (muse_lya_outflow_z3, kcwi_lya_inflow_z23, muse_mgii_halo_z10, kcwi_civ_nebula_z26, muse_mxdf_static_z42).
        #[arg(long, default_value = "muse_lya_outflow_z3")]
        preset: String,
        /// Resonant line override (lya, mgii, civ).
        #[arg(long)]
        line: Option<String>,
        /// IFU instrument preset override (muse_wide, muse_deep, kcwi_medium, kcwi_small).
        #[arg(long)]
        instrument: Option<String>,
        /// Systemic halo redshift z override (0.05..=10.0).
        #[arg(long, allow_negative_numbers = true)]
        redshift: Option<f64>,
        /// Neutral hydrogen column density log10(N_HI / cm^-2) override (16..=22).
        #[arg(long, allow_negative_numbers = true)]
        log_nhi: Option<f64>,
        /// Radial expansion (>0) or inflow (<0) velocity in km/s (-500..=500).
        #[arg(long, allow_hyphen_values = true)]
        v_exp: Option<f64>,
        /// Dust absorption optical depth tau_dust override (0..=5).
        #[arg(long, allow_negative_numbers = true)]
        tau_dust: Option<f64>,
        /// Print local RASCAS/COLT bridge status instead of running synthesis.
        #[arg(long, default_value_t = false, conflicts_with_all = ["python", "cfg"])]
        status: bool,
        /// Emit reproducible Python RASCAS/COLT script.
        #[arg(long, default_value_t = false, conflicts_with_all = ["json", "cfg", "status"])]
        python: bool,
        /// Emit canonical RASCAS params_RASCAS.cfg namelist.
        #[arg(long, default_value_t = false, conflicts_with_all = ["json", "python", "status"])]
        cfg: bool,
        /// Emit machine-readable JSON output.
        #[arg(long, default_value_t = false, conflicts_with_all = ["python", "cfg"])]
        json: bool,
    },
    /// Run Dual-Engine SMART (ch-var/SMART) Bayesian MCMC radiative-transfer SED fitter for JWST-era galaxies.
    Smart(Box<SmartArgs>),
    /// Run Dual-Engine VoigtFit (jkrogager/VoigtFit) multi-component QSO/CGM/DLA Voigt fitting.
    Voigtfit(Box<VoigtfitArgs>),
    /// Run Dual-Engine THOR Voronoi Monte Carlo radiative transfer (Ly-alpha, Mg II, C IV).
    Thor(Box<ThorArgs>),
    /// Run the Dual-Engine rbcodes CGM spectroscopy toolkit (Legendre/Chebyshev continuum, W_r, AODM log N, v_90).
    Rbcodes(Box<RbcodesArgs>),
    /// Dispatch any canonical Dual-Engine toolkit by slug (all 46 mounted toolkits).
    Toolkit(Box<ToolkitArgs>),
    /// Render a 2D temet-style projected physical field map offline.
    #[command(visible_alias = "map")]
    Maps(Box<MapsArgs>),
    /// Run a CAMELS cosmological suite analysis (IllustrisTNG, SIMBA, Astrid) offline.
    Camels(Box<CamelsArgs>),
    /// Voxelize a 3D gas snapshot into an N^3 uniform grid offline.
    #[command(visible_alias = "volume")]
    Voxelize(Box<VoxelizeArgs>),
    /// Cast a Monte Carlo sightline survey or extract a SPICE absorber catalog offline.
    Survey(Box<SurveyArgs>),
    /// Inspect a simulation snapshot file (.hdf5, snapdir_*, .fits, .npz, .cgs-snap) without full loading.
    Inspect(Box<InspectArgs>),
    /// Check local HaloSight engine health or probe a running `cgs serve` instance via `--url`.
    Health(Box<HealthArgs>),
    /// Generate shell completion scripts for bash, zsh, or fish.
    Completions {
        /// Target shell (`bash`, `zsh`, or `fish`).
        #[arg(value_enum)]
        shell: CompletionShell,
    },
    /// Probe local Python/native scientific backends and execution modes.
    Backends(Box<BackendsArgs>),
    /// Inspect local host resources and Slurm HPC cluster availability, partitions, and active jobs.
    Cluster(Box<ClusterArgs>),
    /// List curated multi-step Agent Orchestrator workflow DAG templates.
    Orchestrator(Box<OrchestratorArgs>),
    /// Manage app-managed uv Python toolkit environments (status, install, update, repair, remove).
    Envs(Box<EnvsArgs>),
    /// List, inspect, and run manifest-backed real-tool labs in managed uv environments.
    Labs(Box<LabsArgs>),
}

/// Supported target shells for `cgs completions <shell>`.
#[derive(Debug, Clone, Copy, PartialEq, Eq, ValueEnum)]
enum CompletionShell {
    Bash,
    Zsh,
    Fish,
}

#[derive(clap::Args)]
struct GalapyArgs {
    /// Astrophysical preset (highz_dsfg, local_starburst, mw_spiral, quiescent_etg, ulirg_merger).
    #[arg(long, default_value = "highz_dsfg")]
    preset: String,
    /// Optional SFH model override (in_situ, delayed_exponential, log_normal).
    #[arg(long)]
    sfh: Option<String>,
    /// Optional galaxy age in Gyr (0.01..=13.5).
    #[arg(long, allow_negative_numbers = true)]
    age_gyr: Option<f64>,
    /// Optional characteristic SFH timescale tau_star in Gyr (0.01..=10.0).
    #[arg(long, allow_negative_numbers = true)]
    tau_star_gyr: Option<f64>,
    /// Optional peak SFR psi_max in M_sun/yr (0.01..=5000.0).
    #[arg(long, allow_negative_numbers = true)]
    psi_max: Option<f64>,
    /// Optional redshift z (0.0..=12.0).
    #[arg(long, allow_negative_numbers = true)]
    redshift: Option<f64>,
    /// Optional birth-cloud V-band optical depth tau_V_BC (0.0..=15.0).
    #[arg(long, allow_negative_numbers = true)]
    tau_v_bc: Option<f64>,
    /// Optional diffuse ISM V-band optical depth tau_V_ISM (0.0..=10.0).
    #[arg(long, allow_negative_numbers = true)]
    tau_v_ism: Option<f64>,
    /// Optional birth-cloud dust temperature T_BC in K (20.0..=120.0).
    #[arg(long, allow_negative_numbers = true)]
    t_dust_bc: Option<f64>,
    /// Optional diffuse ISM dust temperature T_ISM in K (10.0..=60.0).
    #[arg(long, allow_negative_numbers = true)]
    t_dust_ism: Option<f64>,
    /// Optional MIR PAH luminosity fraction (0.0..=0.35).
    #[arg(long, allow_negative_numbers = true)]
    f_pah: Option<f64>,
    /// Disable thermal free-free + synchrotron radio continuum.
    #[arg(long, default_value_t = false)]
    no_radio: bool,
    /// Print local Python galapy bridge status instead of running SED synthesis.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    status: bool,
    /// Emit reproducible Python galapy script.
    #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
    python: bool,
    /// Emit machine-readable JSON output.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    json: bool,
}

#[derive(clap::Args)]
struct GalaxArgs {
    /// Curated preset (gd1_chen25, solar_circle, pal5_fardal15, sgr_triaxial, orphan_chenab).
    #[arg(long, default_value = "gd1_chen25")]
    preset: String,
    /// Symplectic integrator (yoshida4 or leapfrog).
    #[arg(long)]
    integrator: Option<String>,
    /// Total integration duration in Gyr (0.05..=10.0).
    #[arg(long, allow_negative_numbers = true)]
    t_total: Option<f64>,
    /// Number of integration steps (50..=4000).
    #[arg(long)]
    n_steps: Option<usize>,
    /// Override NFW halo virial mass M_vir in 10^12 M_sun.
    #[arg(long, allow_negative_numbers = true)]
    m_vir: Option<f64>,
    /// Override NFW halo scale radius R_s in kpc.
    #[arg(long, allow_negative_numbers = true)]
    r_s: Option<f64>,
    /// Override NFW halo concentration c_vir.
    #[arg(long, allow_negative_numbers = true)]
    c_vir: Option<f64>,
    /// Override NFW halo triaxial flattening q_y.
    #[arg(long, allow_negative_numbers = true)]
    qy: Option<f64>,
    /// Override NFW halo triaxial flattening q_z.
    #[arg(long, allow_negative_numbers = true)]
    qz: Option<f64>,
    /// Override Hernquist bulge scale radius a_b in kpc.
    #[arg(long, allow_negative_numbers = true)]
    bulge_a: Option<f64>,
    /// Override Miyamoto-Nagai disk scale length a_d in kpc.
    #[arg(long, allow_negative_numbers = true)]
    disk_a: Option<f64>,
    /// Override Miyamoto-Nagai disk scale height b_d in kpc.
    #[arg(long, allow_negative_numbers = true)]
    disk_b: Option<f64>,
    /// Custom 6D Galactocentric initial condition: x,y,z,vx,vy,vz (kpc, km/s).
    #[arg(long, allow_hyphen_values = true)]
    ic: Option<String>,
    /// Load 6D initial condition from a CSV, TSV, or JSON file (first row/object).
    #[arg(long)]
    ic_file: Option<PathBuf>,
    /// Deterministic PRNG seed for mock tidal stream spray.
    #[arg(long)]
    seed: Option<u64>,
    /// Mock tidal stream spray method (chen25 or fardal15).
    #[arg(long)]
    stream_method: Option<String>,
    /// Disable mock tidal stream particle spray.
    #[arg(long, default_value_t = false)]
    no_stream: bool,
    /// Print local Python/JAX galax bridge status instead of running orbit integration.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    status: bool,
    /// Emit full machine-readable JSON result.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    json: bool,
    /// Emit canonical runnable Python/JAX galax reproduction script.
    #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
    python: bool,
}

#[derive(clap::Args)]
struct LinetoolsArgs {
    /// Curated preset (cos_halos_lstar, dla_metal_rich, high_ion_warm_hot, mgii_outflow_doublet, weak_igm_lyman_forest).
    #[arg(long, default_value = "cos_halos_lstar")]
    preset: String,
    /// Optional absorber redshift override z_abs (0.0..=12.0).
    #[arg(long, allow_negative_numbers = true)]
    z_abs: Option<f64>,
    /// Optional comma-separated transition IDs (e.g. "HI 1215,OVI 1031,OVI 1037").
    #[arg(long)]
    transitions: Option<String>,
    /// Velocity slice half-width in km/s (30..=1500).
    #[arg(long, allow_negative_numbers = true)]
    v_window: Option<f64>,
    /// Lower AODM/EW integration velocity bound in km/s.
    #[arg(long, allow_hyphen_values = true)]
    v_int_min: Option<f64>,
    /// Upper AODM/EW integration velocity bound in km/s.
    #[arg(long, allow_hyphen_values = true)]
    v_int_max: Option<f64>,
    /// Spectrograph resolving power R (1000..=150000).
    #[arg(short = 'r', long, allow_negative_numbers = true)]
    resolving_power: Option<f64>,
    /// Continuum signal-to-noise ratio per pixel (3..=500).
    #[arg(long, allow_negative_numbers = true)]
    snr: Option<f64>,
    /// Optional Morton 2003 / Cashman+17 catalog lookup query (e.g. "OVI", "SiII", "Cashman").
    #[arg(long)]
    catalog_query: Option<String>,
    /// Print local Python linetools bridge status instead of running analysis.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    status: bool,
    /// Emit reproducible Python linetools script.
    #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
    python: bool,
    /// Emit machine-readable JSON output.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    json: bool,
}

#[derive(clap::Args)]
struct SmartArgs {
    /// Curated preset (ceers_obscured_agn, jwst_highz_starburst, little_red_dot_z5, local_ulirg_arp220, z11_primordial_break).
    #[arg(long, default_value = "ceers_obscured_agn")]
    preset: String,
    /// Optional galaxy redshift override z (0.0..=15.0).
    #[arg(long, allow_negative_numbers = true)]
    z: Option<f64>,
    /// Number of ensemble MCMC walkers (even, 8..=32).
    #[arg(long)]
    walkers: Option<usize>,
    /// Number of MCMC steps per walker (100..=1200).
    #[arg(long)]
    steps: Option<usize>,
    /// Deterministic PRNG seed.
    #[arg(long)]
    seed: Option<u64>,
    /// Print local Python SMART bridge status instead of running MCMC fit.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    status: bool,
    /// Emit reproducible Python SMART script.
    #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
    python: bool,
    /// Emit machine-readable JSON output.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    json: bool,
}

#[derive(clap::Args)]
struct VoigtfitArgs {
    /// Astrophysical preset (dla_z25, sub_dla_z18, cgm_civ_siiv, mgii_outflow).
    #[arg(long, default_value = "dla_z25")]
    preset: String,
    /// Optional systemic absorber redshift z_sys override.
    #[arg(long, allow_negative_numbers = true)]
    z_sys: Option<f64>,
    /// Optional spectral resolving power R override.
    #[arg(short = 'r', long, allow_negative_numbers = true)]
    resolving_power: Option<f64>,
    /// Optional continuum SNR override.
    #[arg(long, allow_negative_numbers = true)]
    snr: Option<f64>,
    /// Disable Levenberg-Marquardt fitting (synthesize model only).
    #[arg(long, default_value_t = false)]
    no_fit: bool,
    /// Print local Python VoigtFit bridge status instead of running a fit.
    #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "csv", "python"])]
    status: bool,
    /// Output publication-ready LaTeX component table.
    #[arg(long, default_value_t = false, conflicts_with_all = ["csv", "python", "json", "status"])]
    latex: bool,
    /// Output machine-readable CSV component parameter table.
    #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "python", "json", "status"])]
    csv: bool,
    /// Output reproducible Python VoigtFit script (run_voigtfit.py).
    #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "csv", "json", "status"])]
    python: bool,
    /// Output full structured JSON result.
    #[arg(long, default_value_t = false, conflicts_with_all = ["latex", "csv", "python"])]
    json: bool,
}

#[derive(clap::Args)]
struct ThorArgs {
    /// Curated preset (lya_outflow_shell, lya_infalling_halo, lya_static_neufeld, mgii_galactic_wind, civ_highz_cgm).
    #[arg(long, default_value = "lya_outflow_shell")]
    preset: String,
    /// Optional resonant line override (lya, mgii, civ).
    #[arg(long)]
    line: Option<String>,
    /// Optional log10(N_ion / cm^-2) column density override.
    #[arg(long, allow_negative_numbers = true)]
    log_n: Option<f64>,
    /// Optional radial expansion (>0) or infall (<0) velocity in km/s.
    #[arg(long, allow_hyphen_values = true)]
    v_exp: Option<f64>,
    /// Optional dust optical depth tau_dust override.
    #[arg(long, allow_negative_numbers = true)]
    tau_dust: Option<f64>,
    /// Optional number of Voronoi halo cells (32..=2048).
    #[arg(long)]
    cells: Option<usize>,
    /// Optional number of Monte Carlo photon packets (100..=20000).
    #[arg(long)]
    photons: Option<usize>,
    /// Disable core-skipping acceleration.
    #[arg(long, default_value_t = false)]
    no_core_skipping: bool,
    /// Optional deterministic PRNG seed override.
    #[arg(long)]
    seed: Option<u64>,
    /// Print local THOR / Python bridge status instead of running MCRT.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    status: bool,
    /// Emit reproducible Python THOR configuration script.
    #[arg(long, default_value_t = false, conflicts_with_all = ["json", "status"])]
    python: bool,
    /// Emit machine-readable JSON output.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    json: bool,
}

#[derive(clap::Args)]
struct RbcodesArgs {
    /// Curated CGM/IGM absorber preset (cos_ovi_cgm, hires_mgii_outflow, uves_civ_highz, muse_mgii_downbarrel, jwst_hi_lya_highz).
    #[arg(long, default_value = "cos_ovi_cgm")]
    preset: String,
    /// Optional spectrograph override (cos, hires, uves, muse, jwst).
    #[arg(long)]
    instrument: Option<String>,
    /// Continuum polynomial basis (legendre or chebyshev).
    #[arg(long)]
    basis: Option<String>,
    /// Continuum polynomial order (0..=6).
    #[arg(long)]
    order: Option<usize>,
    /// Velocity integration lower bound in km/s.
    #[arg(long, allow_hyphen_values = true)]
    vmin: Option<f64>,
    /// Velocity integration upper bound in km/s.
    #[arg(long, allow_hyphen_values = true)]
    vmax: Option<f64>,
    /// Continuum S/N per pixel for synthetic spectrum.
    #[arg(long, allow_negative_numbers = true)]
    snr: Option<f64>,
    /// Absorber redshift override.
    #[arg(long, allow_negative_numbers = true)]
    z_abs: Option<f64>,
    /// Probe local Python rbcodes bridge status and exit.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    status: bool,
    /// Emit canonical reproducible run_rbcodes.py script.
    #[arg(long = "python", alias = "python-script", default_value_t = false, conflicts_with_all = ["json", "status"])]
    python: bool,
    /// Emit machine-readable JSON output.
    #[arg(long, default_value_t = false, conflicts_with = "python")]
    json: bool,
}

#[derive(clap::Args)]
struct ToolkitArgs {
    /// Canonical toolkit slug (e.g., cloudy, bagpipes, prospector, xspec, galapy). Use 'list' to print all slugs.
    slug: String,
    /// Query toolkit availability/bridge status instead of running the solver.
    #[arg(long, default_value_t = false, conflicts_with = "upstream")]
    status: bool,
    /// Bypass cached toolkit status probes (?refresh=true; requires --status).
    #[arg(long, default_value_t = false, requires = "status", conflicts_with = "upstream")]
    refresh: bool,
    /// Invoke the real upstream solver endpoint (/api/toolkits/<slug>/upstream) for supported toolkits.
    #[arg(long, default_value_t = false, conflicts_with = "status")]
    upstream: bool,
    /// Optional JSON request payload (inline JSON object or '@path/to/payload.json').
    #[arg(long)]
    payload: Option<String>,
    /// Optional base URL of a running `cgs serve` instance (e.g. http://127.0.0.1:8790).
    /// When omitted, executes in-process against the local HaloSight router.
    #[arg(long)]
    url: Option<String>,
    /// Optional bearer token for authenticating `--url` requests (defaults to CGS_AUTH_TOKEN env var).
    #[arg(long)]
    token: Option<String>,
    /// HTTP timeout in milliseconds for `--url` requests (100..=300000).
    #[arg(
        long,
        default_value_t = 30_000,
        value_parser = clap::builder::RangedU64ValueParser::<u64>::new().range(100..=300_000)
    )]
    timeout_ms: u64,
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct MapsArgs {
    /// Snapshot path (.hdf5, .npz, .cgs-snap) or preset (demo-cgm, demo-icm, demo-ism, demo-igm).
    /// Required: there is no default.
    #[arg(short, long)]
    snapshot: Option<String>,
    /// Cell count when loading a synthetic demo preset (1..=50_000_000).
    #[arg(
        long,
        default_value_t = 20_000,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
    )]
    demo_cells: usize,
    /// Physical gas field (e.g., nH, T, Z, OVI).
    #[arg(long, default_value = "nH")]
    field: String,
    /// Projection weight (e.g., mass, volume).
    #[arg(long, default_value = "mass")]
    weight: String,
    /// Projection method (e.g., column, slice, average).
    #[arg(long, default_value = "column")]
    method: String,
    /// Camera view preset (xy, xz, yz, face-on, edge-on).
    #[arg(long, default_value = "xy")]
    view: String,
    /// Output square image resolution in pixels (16..=512).
    #[arg(
        long,
        default_value_t = 64,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(16..=512)
    )]
    n_pix: usize,
    /// Full box width in units of R_200c.
    #[arg(long, allow_negative_numbers = true)]
    box_rvir: Option<f64>,
    /// Explicit half-width in kpc (overrides default width when --box-rvir is unset).
    #[arg(long, allow_negative_numbers = true)]
    half_extent_kpc: Option<f64>,
    /// Line-of-sight depth or slice thickness in units of the image width.
    #[arg(long, allow_negative_numbers = true)]
    depth_fac: Option<f64>,
    /// CLOUDY ionization model grid for ion fields (e.g., c17-fg11, c23-fg20).
    #[arg(long)]
    model: Option<String>,
    /// Object scale preset (ISM, CGM, ICM, IGM).
    #[arg(long)]
    scale: Option<String>,
    /// Custom camera right basis vector x,y,z (must be paired with --up and --los).
    #[arg(long, allow_hyphen_values = true)]
    right: Option<String>,
    /// Custom camera up basis vector x,y,z (must be paired with --right and --los).
    #[arg(long, allow_hyphen_values = true)]
    up: Option<String>,
    /// Custom camera line-of-sight basis vector x,y,z (must be paired with --right and --up).
    #[arg(long, allow_hyphen_values = true)]
    los: Option<String>,
    /// SPH kernel deposition mode (fast, exact_cubic, exact_wendland).
    #[arg(long)]
    deposition: Option<String>,
    /// Use POST /api/export/fits-2d (FITS 4.0 WCS + optional celestial --ra-deg/--dec-deg) when writing FITS.
    #[arg(long, default_value_t = false)]
    fits_2d: bool,
    /// Optional celestial Right Ascension [deg] for FITS 4.0 TAN WCS (--fits-2d).
    #[arg(long, allow_negative_numbers = true)]
    ra_deg: Option<f64>,
    /// Optional celestial Declination [deg] for FITS 4.0 TAN WCS (--fits-2d).
    #[arg(long, allow_negative_numbers = true)]
    dec_deg: Option<f64>,
    /// Write rendered map output to a file (.fits/.fit, .csv, or .json).
    #[arg(long)]
    out: Option<PathBuf>,
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct CamelsArgs {
    /// CAMELS parameter set kind ('1P' or 'LH').
    #[arg(long, default_value = "1P")]
    set_kind: String,
    /// Matter density parameter Omega_m.
    #[arg(long, allow_negative_numbers = true)]
    omega_m: Option<f64>,
    /// Power spectrum normalization sigma_8.
    #[arg(long, allow_negative_numbers = true)]
    sigma_8: Option<f64>,
    /// Supernova feedback energy factor A_SN1 (> 0).
    #[arg(long, allow_negative_numbers = true)]
    a_sn1: Option<f64>,
    /// Supernova wind speed factor A_SN2 (> 0).
    #[arg(long, allow_negative_numbers = true)]
    a_sn2: Option<f64>,
    /// AGN feedback energy factor A_AGN1 (> 0).
    #[arg(long, allow_negative_numbers = true)]
    a_agn1: Option<f64>,
    /// AGN jet/heating factor A_AGN2 (> 0).
    #[arg(long, allow_negative_numbers = true)]
    a_agn2: Option<f64>,
    /// Halo mass log10(M_halo / M_sun).
    #[arg(long, allow_negative_numbers = true)]
    log10_m_halo: Option<f64>,
    /// Redshift z (>= 0).
    #[arg(long, allow_negative_numbers = true)]
    z: Option<f64>,
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct VoxelizeArgs {
    /// Snapshot path (.hdf5, .npz, .cgs-snap) or preset (demo-cgm, demo-icm, demo-ism, demo-igm).
    #[arg(short, long, default_value = "", hide_default_value = true)]
    snapshot: String,
    /// Cell count when loading a synthetic demo preset (1..=50_000_000).
    #[arg(
        long,
        default_value_t = 20_000,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
    )]
    demo_cells: usize,
    /// Physical gas field (e.g., nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, Bmag, PlasmaBeta, ComptonY, Ksz, H2, SFR, any ion like OVI/HI, or SB_<line>).
    #[arg(long, default_value = "nH")]
    field: String,
    /// Voxel cube resolution N (N^3, valid range 16..=256).
    #[arg(
        long,
        default_value_t = 64,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(MIN_BENCH_RESOLUTION..=MAX_BENCH_RESOLUTION)
    )]
    resolution: usize,
    /// Half-width of the cubic volume around halo center in kpc.
    #[arg(long, default_value_t = 180.0, allow_negative_numbers = true)]
    half_width_kpc: f64,
    /// Optional cube center x,y,z in kpc (defaults to snapshot effective center).
    #[arg(long, allow_hyphen_values = true)]
    center: Option<String>,
    /// CLOUDY ionization model grid for ion/emissivity fields (`c23-fg20` default, or `c17-fg11`).
    #[arg(long)]
    model: Option<String>,
    /// Write 3D voxelized cube to a FITS 4.0 WCS (.fits/.fit) or JSON (.json) file.
    #[arg(long)]
    out: Option<PathBuf>,
    /// Emit full machine-readable JSON summary output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct SurveyArgs {
    /// `run SPEC.toml`: batch survey from a spec file (see docs/BATCH_SURVEY.md). Without it, the flags below run a quick Monte Carlo survey.
    #[command(subcommand)]
    sub: Option<survey_run::SurveySub>,
    /// Snapshot path (.hdf5, .npz, .cgs-snap) or preset (demo-cgm, demo-icm, demo-ism, demo-igm).
    #[arg(short, long, default_value = "", hide_default_value = true)]
    snapshot: String,
    /// Cell count when loading a synthetic demo preset (1..=50_000_000).
    #[arg(
        long,
        default_value_t = 20_000,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(1..=MAX_BENCH_CELLS)
    )]
    demo_cells: usize,
    /// Number of random sightlines to cast (1..=500).
    #[arg(long, default_value_t = 32)]
    n_rays: usize,
    /// Minimum impact parameter in kpc (default 0).
    #[arg(long, allow_negative_numbers = true)]
    b_min: Option<f64>,
    /// Maximum impact parameter in kpc (defaults to halo virial extent).
    #[arg(long, allow_negative_numbers = true)]
    b_max: Option<f64>,
    /// Deterministic PRNG seed for sightline sampling.
    #[arg(long)]
    seed: Option<u64>,
    /// CLOUDY ionization model grid (`c23-fg20` default, or `c17-fg11`).
    #[arg(long)]
    model: Option<String>,
    /// Sightline estimator: 'auto', 'kernel' or 'nearest_cell' (see `cgs raycast --help`).
    #[arg(long, default_value = "auto", value_parser = RayEstimator::from_name)]
    estimator: RayEstimator,
    /// Extract a SPICE absorber catalog (POST /api/survey/absorber-catalog) instead of raw column densities.
    #[arg(long, default_value_t = false)]
    absorbers: bool,
    /// Use literal SALSA-compatible SPICE absorber extraction (implies --absorbers).
    #[arg(long, default_value_t = false)]
    salsa_compat: bool,
    /// Comma-separated ion list for --absorbers (e.g., "HI,MgII,CIV,OVI").
    #[arg(long)]
    ions: Option<String>,
    /// Number of radial bins for --absorbers summary statistics.
    #[arg(long)]
    radial_bins: Option<usize>,
    /// Emit RFC-4180 CSV output (absorber catalog when --absorbers is set, or sightline table).
    #[arg(long, default_value_t = false, conflicts_with = "json")]
    csv: bool,
    /// Write survey output to a file (.csv or .json).
    #[arg(long)]
    out: Option<PathBuf>,
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false, conflicts_with = "csv")]
    json: bool,
}

#[derive(clap::Args)]
struct InspectArgs {
    /// Path to snapshot file or directory (.hdf5, .h5, snapdir_*, .fits, .npz, .cgs-snap).
    path: PathBuf,
    /// Emit full machine-readable JSON manifest.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct HealthArgs {
    /// Optional base URL of a running `cgs serve` instance (e.g. http://127.0.0.1:8790).
    /// When omitted, checks local in-process HaloSight engine health.
    #[arg(long, alias = "server")]
    url: Option<String>,
    /// Optional bearer token for authenticating `--url` probes (defaults to CGS_AUTH_TOKEN env var).
    #[arg(long)]
    token: Option<String>,
    /// HTTP timeout in milliseconds for `--url` probes (100..=60000).
    #[arg(
        long,
        default_value_t = 3_000,
        value_parser = clap::builder::RangedU64ValueParser::<u64>::new().range(100..=60_000)
    )]
    timeout_ms: u64,
    /// Verify RFC 9110 ETag / 304 Not Modified revalidation on `/api/backends/status` and `/api/envs`.
    /// Requires `--url` (or `--server`).
    #[arg(long, default_value_t = false, requires = "url")]
    check_etag: bool,
    /// Bypass cached backend probe results (`?refresh=true`) during `--check-etag` diagnostics.
    #[arg(long, default_value_t = false, requires = "check_etag")]
    refresh: bool,
    /// Emit full machine-readable JSON health report.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct BackendsArgs {
    /// Bypass cached backend probe results and re-probe local Python packages.
    #[arg(long, default_value_t = false)]
    refresh: bool,
    /// Persist per-toolkit execution mode '<toolkit>=<auto|upstream|preview>' (repeatable).
    #[arg(long = "set", value_name = "TOOLKIT=MODE", conflicts_with = "reset")]
    set_modes: Vec<String>,
    /// Reset all persisted backend execution mode overrides back to defaults.
    #[arg(long, default_value_t = false, conflicts_with = "set_modes")]
    reset: bool,
    /// Optional base URL of a running `cgs serve` instance (e.g. http://127.0.0.1:8790).
    /// When omitted, probes local scientific backends in-process.
    #[arg(long)]
    url: Option<String>,
    /// Optional bearer token for authenticating `--url` requests (defaults to CGS_AUTH_TOKEN env var).
    #[arg(long)]
    token: Option<String>,
    /// HTTP timeout in milliseconds for `--url` requests (100..=300000).
    #[arg(
        long,
        default_value_t = 30_000,
        value_parser = clap::builder::RangedU64ValueParser::<u64>::new().range(100..=300_000)
    )]
    timeout_ms: u64,
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct ClusterArgs {
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct OrchestratorArgs {
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

#[derive(clap::Args)]
struct EnvsArgs {
    #[command(subcommand)]
    command: EnvsSubcommand,
    /// Emit full machine-readable JSON output.
    #[arg(long, global = true, default_value_t = false)]
    json: bool,
}

#[derive(Subcommand)]
enum EnvsSubcommand {
    /// Show status of all bundled managed uv environments (cgm, sed, dyn, jax, ppxf, radex, cigale).
    Status {
        /// Include disk size computation for python and cache directories.
        #[arg(long, default_value_t = false)]
        sizes: bool,
    },
    /// Install a managed uv environment group.
    Install { group: String },
    /// Update a managed uv environment group to the bundled lock.
    Update { group: String },
    /// Repair a broken managed uv environment group.
    Repair { group: String },
    /// Remove an installed managed uv environment group.
    Remove { group: String },
    /// Clear the managed uv download cache.
    ClearCache,
}

#[derive(clap::Args)]
struct LabsArgs {
    #[command(subcommand)]
    command: LabsSubcommand,
    /// Emit full machine-readable JSON output.
    #[arg(long, global = true, default_value_t = false)]
    json: bool,
}

#[derive(Subcommand)]
enum LabsSubcommand {
    /// List all bundled real-tool lab manifests and live upstream availability.
    List,
    /// Inspect one lab manifest (inputs, options, actions, and engine probe).
    Inspect { toolkit: String },
    /// Run a manifest-backed real upstream toolkit action via POST /api/labs/run.
    Run {
        /// Lab toolkit ID (e.g. pyneb).
        toolkit: String,
        /// Action ID from the lab manifest (e.g. diagnose).
        #[arg(long)]
        action: String,
        /// Input slot assignment '<slot>=<example|session:...|path:...|local_file>' (repeatable).
        #[arg(long = "input", value_name = "SLOT=REF_OR_PATH")]
        inputs: Vec<String>,
        /// Options JSON object (inline JSON or '@path/to/options.json').
        #[arg(long)]
        options: Option<String>,
        /// Single option override '<key>=<value>' (repeatable; overrides --options).
        #[arg(long = "opt", value_name = "KEY=VALUE")]
        opts: Vec<String>,
        /// Optional lab session ID (8-64 lowercase slug chars).
        #[arg(long)]
        session_id: Option<String>,
        /// Optional job timeout in seconds (clamped to manifest max).
        #[arg(long)]
        timeout_s: Option<u64>,
        /// Export the completed job bundle as a .hslab.zip archive.
        #[arg(long)]
        export_zip: Option<PathBuf>,
        /// Return immediately after queuing instead of waiting for completion.
        #[arg(long, default_value_t = false)]
        no_wait: bool,
    },
    /// List recent real-tool lab jobs.
    Jobs,
    /// Inspect, view log, export, or cancel a lab job by ID.
    Job {
        job_id: String,
        /// Print the full job log.txt.
        #[arg(long, default_value_t = false)]
        log: bool,
        /// Export the job bundle as a .hslab.zip archive.
        #[arg(long)]
        export_zip: Option<PathBuf>,
        /// Cancel the running or queued job.
        #[arg(long, default_value_t = false)]
        cancel: bool,
    },
}

#[derive(Subcommand)]
enum RaycastSubcommand {
    /// Cast a live Rust cgs-core sightline on a hosted Option B (CGS1) gas bundle via POST /api/hosted/raycast.
    Hosted(Box<HostedRaycastArgs>),
}

#[derive(clap::Args)]
struct HostedRaycastArgs {
    /// Hosted galaxy / object identifier (e.g., `cgm-488530` or `488530`).
    #[arg(long, alias = "galaxy", default_value = "cgm-488530")]
    object_id: String,
    /// Optional hosted catalog base URL (must be under the server's allowed Hugging Face prefix).
    #[arg(long)]
    base_url: Option<String>,
    /// Optional explicit Option B `.cgs1` gas bundle URL (confined to the server's allowed Hugging Face prefix).
    #[arg(long)]
    bundle_url: Option<String>,
    /// Optional base URL of a running `cgs serve` instance (e.g., http://127.0.0.1:8790).
    /// When omitted, executes `POST /api/hosted/raycast` in-process.
    #[arg(long)]
    url: Option<String>,
    /// Optional bearer token for authenticating `--url` requests (defaults to CGS_AUTH_TOKEN env var).
    #[arg(long)]
    token: Option<String>,
    /// HTTP timeout in milliseconds for `--url` requests (100..=300000).
    #[arg(
        long,
        default_value_t = 60_000,
        value_parser = clap::builder::RangedU64ValueParser::<u64>::new().range(100..=300_000)
    )]
    timeout_ms: u64,
    /// Impact parameter b in kpc (converted to an exact two-point ray p0->p1; conflicts with --p0/--p1/--impact-b/--b-list).
    #[arg(
        short = 'b',
        long,
        alias = "impact-b-kpc",
        allow_negative_numbers = true,
        conflicts_with_all = ["p0", "p1", "impact_b", "b_list"]
    )]
    b_kpc: Option<f64>,
    /// Comma-separated physical impact parameters in kpc for a radial profile sweep (e.g., `15,30,60,100`; conflicts with --b-kpc/--impact-b/--p0/--p1).
    #[arg(
        long,
        allow_hyphen_values = true,
        conflicts_with_all = ["b_kpc", "impact_b", "p0", "p1"]
    )]
    b_list: Option<String>,
    /// Normalized angular impact parameter fraction b / (box/2) forwarded directly as `impact_b` (conflicts with --p0/--p1/--b-kpc/--b-list).
    #[arg(
        long,
        allow_negative_numbers = true,
        conflicts_with_all = ["p0", "p1", "b_kpc", "b_list"]
    )]
    impact_b: Option<f64>,
    /// Ray path length in kpc when using `--b-kpc` or `--b-list` (default 400.0).
    #[arg(long, default_value_t = 400.0, allow_negative_numbers = true)]
    length_kpc: f64,
    /// Sightline azimuth angle in degrees (used with `--b-kpc`, `--b-list`, or `--impact-b`; conflicts with `--azimuth-list`).
    #[arg(long, allow_negative_numbers = true, conflicts_with = "azimuth_list")]
    azimuth_deg: Option<f64>,
    /// Comma-separated sightline azimuth angles in degrees for an azimuthal or 2D (b x azimuth) grid sweep (e.g., `0,45,90`; conflicts with --azimuth-deg/--p0/--p1).
    #[arg(
        long,
        allow_hyphen_values = true,
        conflicts_with_all = ["azimuth_deg", "p0", "p1"]
    )]
    azimuth_list: Option<String>,
    /// Sightline inclination angle in degrees (used with `--b-kpc`, `--b-list`, `--azimuth-list`, or `--impact-b`; conflicts with `--inclination-list`).
    #[arg(long, allow_negative_numbers = true, conflicts_with = "inclination_list")]
    inclination_deg: Option<f64>,
    /// Comma-separated sightline inclination angles in degrees for an inclination or 3D (b x azimuth x inclination) grid sweep (e.g., `0,30,60,90`; conflicts with --inclination-deg/--p0/--p1).
    #[arg(
        long,
        allow_hyphen_values = true,
        conflicts_with_all = ["inclination_deg", "p0", "p1"]
    )]
    inclination_list: Option<String>,
    /// Custom 2-point sightline start x,y,z in kpc (requires --p1; conflicts with --b-kpc/--impact-b/--b-list/--azimuth-list/--inclination-list).
    #[arg(
        long,
        allow_hyphen_values = true,
        requires = "p1",
        conflicts_with_all = ["b_kpc", "impact_b", "b_list", "azimuth_list", "inclination_list"]
    )]
    p0: Option<String>,
    /// Custom 2-point sightline end x,y,z in kpc (requires --p0; conflicts with --b-kpc/--impact-b/--b-list/--azimuth-list/--inclination-list).
    #[arg(
        long,
        allow_hyphen_values = true,
        requires = "p0",
        conflicts_with_all = ["b_kpc", "impact_b", "b_list", "azimuth_list", "inclination_list"]
    )]
    p1: Option<String>,
    /// Number of sample points along the ray (32..=2048).
    #[arg(
        long,
        value_parser = clap::builder::RangedU64ValueParser::<usize>::new().range(32..=2048)
    )]
    num_samples: Option<usize>,
    /// Optional atlas scale hint (CGM, ICM, IGM, ISM).
    #[arg(long)]
    scale: Option<String>,
    /// Optional comma-separated ion filter (e.g., `HI,MgII,CIV,OVI`).
    #[arg(long)]
    ions: Option<String>,
    /// Comma-separated line ids of the halosight-v1 list to synthesise beyond the 16 ions
    /// (e.g. `OVI_1037,HI_1025,SII_1259`; at most 64).
    #[arg(long)]
    lines: Option<String>,
    /// Optional instrument preset shorthand (e.g., `COS-G130M`, `STIS-E140M`, `HIRES`, `XRISM-Resolve`).
    #[arg(long)]
    instrument: Option<String>,
    /// Optional continuum S/N per resolution element override.
    #[arg(long, allow_negative_numbers = true)]
    snr: Option<f64>,
    /// Turbulent broadening in km/s, added in quadrature to every cell's thermal width (0 adds none).
    #[arg(long = "b-turb", default_value_t = cgs_core::voigt::DEFAULT_B_TURB_KMS, allow_negative_numbers = true)]
    b_turb_kms: f64,
    /// CLOUDY ionization model grid (`c17-fg11` or `c23-fg20`).
    #[arg(long)]
    model: Option<String>,
    /// H I neutral-fraction source (`snapshot` or `cloudy`).
    #[arg(long, value_parser = ["snapshot", "cloudy", "eeos"])]
    hi_model: Option<String>,
    /// Sightline estimator: 'auto', 'kernel' or 'nearest_cell' (see `cgs raycast --help`).
    #[arg(long, default_value = "auto", value_parser = RayEstimator::from_name)]
    estimator: RayEstimator,
    /// Disable SPICE absorption-component extraction (enabled by default).
    #[arg(long, default_value_t = false)]
    no_absorbers: bool,
    /// Consult only the local confined SSD cache without making network requests.
    #[arg(long, default_value_t = false)]
    prefer_local: bool,
    /// Optional path to write a CSV table of hosted raycast results (supports single sightlines, `--b-list`, `--azimuth-list`, and `--inclination-list` sweeps).
    #[arg(long)]
    csv_out: Option<PathBuf>,
    /// Optional path to write a structured JSON summary of hosted raycast results to disk in addition to stdout.
    #[arg(long)]
    summary_json: Option<PathBuf>,
    /// Emit full machine-readable JSON output.
    #[arg(long, default_value_t = false)]
    json: bool,
}

fn escape_latex(input: &str) -> String {
    let mut out = String::with_capacity(input.len() + 8);
    for ch in input.chars() {
        match ch {
            '\\' => out.push_str("\\textbackslash{}"),
            '_' => out.push_str("\\_"),
            '%' => out.push_str("\\%"),
            '&' => out.push_str("\\&"),
            '#' => out.push_str("\\#"),
            '$' => out.push_str("\\$"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '~' => out.push_str("\\textasciitilde{}"),
            '^' => out.push_str("\\textasciicircum{}"),
            _ => out.push(ch),
        }
    }
    out
}

/// Compute closest-approach impact parameter $b$ [kpc] of a ray to `center_kpc`.
fn ray_impact_parameter_kpc(
    origin_kpc: [f64; 3],
    direction: [f64; 3],
    center_kpc: [f64; 3],
) -> f64 {
    let rx = origin_kpc[0] - center_kpc[0];
    let ry = origin_kpc[1] - center_kpc[1];
    let rz = origin_kpc[2] - center_kpc[2];
    let norm2 =
        direction[0] * direction[0] + direction[1] * direction[1] + direction[2] * direction[2];
    if norm2 <= 0.0 || !norm2.is_finite() {
        return (rx * rx + ry * ry + rz * rz).sqrt();
    }
    let dot = rx * direction[0] + ry * direction[1] + rz * direction[2];
    let t = dot / norm2;
    let px = rx - t * direction[0];
    let py = ry - t * direction[1];
    let pz = rz - t * direction[2];
    (px * px + py * py + pz * pz).sqrt()
}

/// Format observational absorption-line kinematics as a crisp publication-ready LaTeX `tabular`.
///
/// Each tuple in `rows` is `(ion_label, lambda0_angstrom, log10_n_cm2, &SpectrumKinematics)`.
/// Saturated transitions (`kin.saturated == true`) prefix `$\log N_{\rm AOD}$` with `>`.
pub fn format_kinematics_latex(
    halo: &str,
    b_kpc: f64,
    rows: &[(&str, f64, f64, &SpectrumKinematics)],
) -> String {
    let halo_esc = escape_latex(if halo.trim().is_empty() {
        "Sightline"
    } else {
        halo.trim()
    });
    let b_str = if !b_kpc.is_finite() {
        "0.0".to_string()
    } else if b_kpc < 1.0 {
        format!("{b_kpc:.2}")
    } else if b_kpc < 100.0 {
        format!("{b_kpc:.1}")
    } else {
        format!("{b_kpc:.0}")
    };

    let mut lines = Vec::with_capacity(rows.len() + 12);
    lines.push("% Generated by HaloSight (cgs-cli --latex)".to_string());
    lines.push("\\begin{table}[htbp]".to_string());
    lines.push("  \\centering".to_string());
    lines.push(format!(
        "  \\caption{{Absorption-line kinematics for {halo_esc} at impact parameter $b = {b_str}\\,\\mathrm{{kpc}}$.}}"
    ));
    lines.push("  \\begin{tabular}{lrrrrrr}".to_string());
    lines.push("    \\hline\\hline".to_string());
    lines.push(
        "    Ion & $\\lambda_0$ [\\AA] & $\\log N$ [cm$^{-2}$] & $W_r$ [m\\AA] & $\\Delta v_{90}$ [km\\,s$^{-1}$] & $\\bar{v}$ [km\\,s$^{-1}$] & $\\log N_{\\rm AOD}$ [cm$^{-2}$] \\\\"
            .to_string(),
    );
    lines.push("    \\hline".to_string());

    for &(ion, lambda0_a, log_n, kin) in rows {
        let ion_esc = escape_latex(ion);
        let lam_str = if !lambda0_a.is_finite() || lambda0_a <= 0.0 {
            "---".to_string()
        } else if lambda0_a < 100.0 {
            format!("{lambda0_a:.3}")
        } else {
            format!("{lambda0_a:.2}")
        };
        let log_n_str = if log_n.is_finite() && log_n > 0.0 {
            format!("${log_n:.2}$")
        } else {
            "---".to_string()
        };
        let ew_str = if !kin.ew_ma.is_finite() {
            "---".to_string()
        } else {
            let err = if kin.ew_err_ma.is_finite() {
                kin.ew_err_ma
            } else {
                0.0
            };
            if kin.ew_ma < 10.0 && err < 1.0 {
                format!("${:.2} \\pm {:.2}$", kin.ew_ma, err)
            } else {
                format!("${:.1} \\pm {:.1}$", kin.ew_ma, err)
            }
        };
        let dv90_str = if kin.dv90_kms.is_finite() && kin.dv90_kms > 0.0 {
            format!("${:.1}$", kin.dv90_kms)
        } else {
            "---".to_string()
        };
        let v_bar_str = if kin.v_centroid_kms.is_finite() && (kin.dv90_kms > 0.0 || kin.ew_ma > 0.0)
        {
            let v_clean = if kin.v_centroid_kms.abs() < 0.05 {
                0.0
            } else {
                kin.v_centroid_kms
            };
            format!("${v_clean:+.1}$")
        } else {
            "---".to_string()
        };
        let log_n_aod_str = if kin.log_n_aod.is_finite() && kin.log_n_aod > 0.0 {
            if kin.saturated {
                format!("$>{:.2}$", kin.log_n_aod)
            } else {
                format!("${:.2}$", kin.log_n_aod)
            }
        } else {
            "---".to_string()
        };

        lines.push(format!(
            "    {ion_esc} & {lam_str} & {log_n_str} & {ew_str} & {dv90_str} & {v_bar_str} & {log_n_aod_str} \\\\"
        ));
    }

    lines.push("    \\hline".to_string());
    lines.push("  \\end{tabular}".to_string());
    lines.push("\\end{table}".to_string());
    lines.join("\n")
}

fn parse_nonzero_vec3(flag: &str, raw: &str) -> Result<[f64; 3], CliError> {
    let v = parse_vec3(raw).map_err(|e| CliError::Usage(format!("Invalid {flag}: {e}")))?;
    let norm2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if !norm2.is_finite() || norm2 <= 0.0 {
        return Err(CliError::Usage(format!(
            "{flag} must be a finite non-zero vector, got '{raw}'"
        )));
    }
    Ok(v)
}

fn build_maps_request_body(args: &MapsArgs) -> Result<serde_json::Value, CliError> {
    let mut req_body = serde_json::json!({
        "field": args.field,
        "weight": args.weight,
        "method": args.method,
        "view": args.view,
        "n_pix": args.n_pix,
    });
    if let Some(br) = args.box_rvir {
        if !br.is_finite() || br <= 0.0 {
            return Err(CliError::Usage(format!(
                "--box-rvir must be finite and > 0, got {br}"
            )));
        }
        req_body["box_rvir"] = serde_json::json!(br);
    }
    if let Some(he) = args.half_extent_kpc {
        if !he.is_finite() || he <= 0.0 {
            return Err(CliError::Usage(format!(
                "--half-extent-kpc must be finite and > 0, got {he}"
            )));
        }
        req_body["half_extent_kpc"] = serde_json::json!(he);
    }
    if let Some(df) = args.depth_fac {
        if !df.is_finite() || df <= 0.0 {
            return Err(CliError::Usage(format!(
                "--depth-fac must be finite and > 0, got {df}"
            )));
        }
        req_body["depth_fac"] = serde_json::json!(df);
    }
    if let Some(model) = args.model.as_deref() {
        let trimmed = model.trim();
        if trimmed.is_empty() {
            return Err(CliError::Usage("--model must not be empty".to_string()));
        }
        req_body["model"] = serde_json::json!(trimmed);
    }
    if let Some(scale) = args.scale.as_deref() {
        let trimmed = scale.trim();
        if trimmed.is_empty() {
            return Err(CliError::Usage("--scale must not be empty".to_string()));
        }
        req_body["scale"] = serde_json::json!(trimmed);
    }
    if let Some(dep) = args.deposition.as_deref() {
        let trimmed = dep.trim();
        if trimmed.is_empty() {
            return Err(CliError::Usage(
                "--deposition must not be empty".to_string(),
            ));
        }
        req_body["deposition"] = serde_json::json!(trimmed);
    }
    match (&args.right, &args.up, &args.los) {
        (None, None, None) => {}
        (Some(r), Some(u), Some(l)) => {
            req_body["right"] = serde_json::json!(parse_nonzero_vec3("--right", r)?);
            req_body["up"] = serde_json::json!(parse_nonzero_vec3("--up", u)?);
            req_body["los"] = serde_json::json!(parse_nonzero_vec3("--los", l)?);
        }
        _ => {
            return Err(CliError::Usage(
                "--right, --up, and --los must all be specified together".to_string(),
            ));
        }
    }
    Ok(req_body)
}

fn build_fits_2d_request_body(args: &MapsArgs) -> Result<serde_json::Value, CliError> {
    let mut req_body = serde_json::json!({
        "field": args.field,
        "axis": args.view,
        "nx": args.n_pix,
        "ny": args.n_pix,
    });
    if let Some(he) = args.half_extent_kpc {
        if !he.is_finite() || he <= 0.0 {
            return Err(CliError::Usage(format!(
                "--half-extent-kpc must be finite and > 0, got {he}"
            )));
        }
        req_body["half_extent_kpc"] = serde_json::json!(he);
    }
    if let Some(scale) = args.scale.as_deref() {
        let trimmed = scale.trim();
        if !trimmed.is_empty() {
            req_body["scale"] = serde_json::json!(trimmed);
        }
    }
    if let Some(ra) = args.ra_deg {
        if !ra.is_finite() || !(-360.0..=360.0).contains(&ra) {
            return Err(CliError::Usage(format!(
                "--ra-deg must be finite in [-360, 360], got {ra}"
            )));
        }
        req_body["ra_deg"] = serde_json::json!(ra);
    }
    if let Some(dec) = args.dec_deg {
        if !dec.is_finite() || !(-90.0..=90.0).contains(&dec) {
            return Err(CliError::Usage(format!(
                "--dec-deg must be finite in [-90, 90], got {dec}"
            )));
        }
        req_body["dec_deg"] = serde_json::json!(dec);
    }
    if args.ra_deg.is_some() != args.dec_deg.is_some() {
        return Err(CliError::Usage(
            "--ra-deg and --dec-deg must both be provided for celestial WCS".to_string(),
        ));
    }
    Ok(req_body)
}

fn fmt_opt_sci(val: Option<f64>) -> String {
    match val {
        Some(v) if v.is_finite() => format!("{v:.4e}"),
        _ => "---".to_string(),
    }
}

fn format_maps_summary(body: &serde_json::Value, args: &MapsArgs, snapshot_target: &str) -> String {
    let snap_name = body
        .get("snapshot_name")
        .and_then(|v| v.as_str())
        .unwrap_or(snapshot_target);
    let field = body
        .get("field")
        .and_then(|v| v.as_str())
        .unwrap_or(&args.field);
    let weight = body
        .get("weight")
        .and_then(|v| v.as_str())
        .unwrap_or(&args.weight);
    let method = body
        .get("method")
        .and_then(|v| v.as_str())
        .unwrap_or(&args.method);
    let view = body
        .get("view")
        .and_then(|v| v.as_str())
        .unwrap_or(&args.view);
    let width = body
        .get("width")
        .and_then(|v| v.as_u64())
        .unwrap_or(args.n_pix as u64);
    let height = body
        .get("height")
        .and_then(|v| v.as_u64())
        .unwrap_or(args.n_pix as u64);
    let cells_used = body.get("cells_used").and_then(|v| v.as_u64()).unwrap_or(0);
    let elapsed_ms = body
        .get("elapsed_ms")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let half_extent = body
        .get("half_extent_kpc")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let pixel_scale = body
        .get("pixel_scale_kpc")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let model = body
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("not reported");
    let min_str = fmt_opt_sci(body.get("min").and_then(|v| v.as_f64()));
    let max_str = fmt_opt_sci(body.get("max").and_then(|v| v.as_f64()));
    let p5_str = fmt_opt_sci(body.get("p5").and_then(|v| v.as_f64()));
    let p99_str = fmt_opt_sci(body.get("p99").and_then(|v| v.as_f64()));
    let unit = body.get("unit").and_then(|v| v.as_str()).unwrap_or("");
    let is_log = body.get("log").and_then(|v| v.as_bool()).unwrap_or(false);
    let estimate = body.get("sfr_estimate").and_then(|v| v.as_str()).map_or(String::new(), |s| format!("\n         {s}"));

    format!(
        "2D Map | snapshot={snap_name} | field={field} | weight={weight} | method={method} | view={view} | size={width}x{height} ({cells_used} cells, {elapsed_ms:.2} ms)\n\
         Extent:  half_extent={half_extent:.2} kpc | pixel_scale={pixel_scale:.3} kpc/px | model={model}\n\
         Range:   min={min_str} | max={max_str} | p5={p5_str} | p99={p99_str} [{unit}] (log={is_log}){estimate}"
    )
}

fn write_maps_output(path: &Path, body: &serde_json::Value) -> Result<(usize, &'static str), CliError> {
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    if ext == "fits" || ext == "fit" {
        let width = body
            .get("width")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| CliError::Runtime("Map response missing 'width'".to_string()))?
            as usize;
        let height = body
            .get("height")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| CliError::Runtime("Map response missing 'height'".to_string()))?
            as usize;
        let values_arr = body
            .get("values")
            .and_then(|v| v.as_array())
            .ok_or_else(|| CliError::Runtime("Map response missing 'values'".to_string()))?;
        let values: Vec<f32> = values_arr
            .iter()
            .map(|v| {
                v.as_f64()
                    .filter(|x| x.is_finite())
                    .map(|x| x as f32)
                    .unwrap_or(f32::NAN)
            })
            .collect();
        let field_map = cgs_core::maps::FieldMap {
            snapshot_name: body
                .get("snapshot_name")
                .and_then(|v| v.as_str())
                .unwrap_or("snapshot")
                .to_string(),
            field: body
                .get("field")
                .and_then(|v| v.as_str())
                .unwrap_or("nH")
                .to_string(),
            weight: body
                .get("weight")
                .and_then(|v| v.as_str())
                .unwrap_or("mass")
                .to_string(),
            method: body
                .get("method")
                .and_then(|v| v.as_str())
                .unwrap_or("column")
                .to_string(),
            deposition: body
                .get("deposition")
                .and_then(|v| v.as_str())
                .unwrap_or("fast")
                .to_string(),
            deposition_reason: body.get("deposition_reason").and_then(|v| v.as_str()).map(str::to_string),
            unit: body
                .get("unit")
                .and_then(|v| v.as_str())
                .unwrap_or("")
                .to_string(),
            log: body.get("log").and_then(|v| v.as_bool()).unwrap_or(false),
            view: body
                .get("view")
                .and_then(|v| v.as_str())
                .unwrap_or("xy")
                .to_string(),
            width,
            height,
            half_extent_kpc: body
                .get("half_extent_kpc")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0),
            half_extent_y_kpc: body
                .get("half_extent_y_kpc")
                .or_else(|| body.get("half_extent_kpc"))
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0),
            projection: body
                .get("projection")
                .and_then(|v| v.as_str())
                .unwrap_or("ortho")
                .to_string(),
            pixel_scale_kpc: body
                .get("pixel_scale_kpc")
                .and_then(|v| v.as_f64())
                .unwrap_or(1.0),
            depth_kpc: body.get("depth_kpc").and_then(|v| v.as_f64()),
            redshift: body.get("redshift").and_then(|v| v.as_f64()).unwrap_or(0.0),
            rvir_kpc: body.get("rvir_kpc").and_then(|v| v.as_f64()).unwrap_or(0.0),
            cells_used: body.get("cells_used").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
            coarse_cells: body.get("coarse_cells").and_then(|v| v.as_u64()).unwrap_or(0) as usize,
            support_capped_cells: body
                .get("support_capped_cells")
                .and_then(|v| v.as_u64())
                .unwrap_or(0) as usize,
            min: body.get("min").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
            max: body.get("max").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
            p5: body.get("p5").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
            p99: body.get("p99").and_then(|v| v.as_f64()).unwrap_or(f64::NAN),
            values,
            elapsed_ms: body.get("elapsed_ms").and_then(|v| v.as_f64()).unwrap_or(0.0),
            model: "",
            model_label: "",
            hi_source: match body.get("hi_source").and_then(|v| v.as_str()) {
                Some(cgs_core::snapshot::HI_SOURCE_SNAPSHOT) => {
                    cgs_core::snapshot::HI_SOURCE_SNAPSHOT
                }
                Some(cgs_core::snapshot::HI_SOURCE_CLOUDY) => cgs_core::snapshot::HI_SOURCE_CLOUDY,
                _ => "",
            },
            cold_phase: body.get("cold_phase").and_then(|v| v.as_str()).unwrap_or("").to_string(),
            sfr_estimate: body.get("sfr_estimate").and(Some(cgs_core::SFR_ESTIMATE)),
            uvb_warning: body
                .get("uvb_warning")
                .and_then(|v| v.as_str())
                .map(ToString::to_string),
            lut_out_of_range: body
                .get("lut_out_of_range")
                .and_then(|v| serde_json::from_value(v.clone()).ok()),
        };
        let bytes = cgs_core::maps::export_field_map_fits(&field_map);
        std::fs::write(path, &bytes).map_err(|e| {
            CliError::Runtime(format!("Failed to write FITS map '{}': {e}", path.display()))
        })?;
        Ok((bytes.len(), "FITS"))
    } else if ext == "csv" {
        let width = body
            .get("width")
            .and_then(|v| v.as_u64())
            .ok_or_else(|| CliError::Runtime("Map response missing 'width'".to_string()))?
            as usize;
        let values_arr = body
            .get("values")
            .and_then(|v| v.as_array())
            .ok_or_else(|| CliError::Runtime("Map response missing 'values'".to_string()))?;
        let mut out = body.get("sfr_estimate").and_then(|v| v.as_str()).map_or(String::new(), |s| format!("# {s}\n"));
        for row in values_arr.chunks(width.max(1)) {
            for (idx, v) in row.iter().enumerate() {
                if idx > 0 {
                    out.push(',');
                }
                if let Some(x) = v.as_f64().filter(|x| x.is_finite()) {
                    out.push_str(&format!("{x}"));
                }
            }
            out.push('\n');
        }
        std::fs::write(path, out.as_bytes()).map_err(|e| {
            CliError::Runtime(format!("Failed to write CSV map '{}': {e}", path.display()))
        })?;
        Ok((out.len(), "CSV"))
    } else {
        let json_str = serde_json::to_string_pretty(body)?;
        let bytes = format!("{json_str}\n");
        std::fs::write(path, bytes.as_bytes()).map_err(|e| {
            CliError::Runtime(format!("Failed to write JSON map '{}': {e}", path.display()))
        })?;
        Ok((bytes.len(), "JSON"))
    }
}

fn parse_vec3(s: &str) -> Result<[f64; 3], String> {
    let parts: Vec<&str> = s.split(',').collect();
    if parts.len() != 3 {
        return Err(format!("Expected 3 comma-separated floats, got '{s}'"));
    }
    let x = parts[0].trim().parse::<f64>().map_err(|e| e.to_string())?;
    let y = parts[1].trim().parse::<f64>().map_err(|e| e.to_string())?;
    let z = parts[2].trim().parse::<f64>().map_err(|e| e.to_string())?;
    if !x.is_finite() || !y.is_finite() || !z.is_finite() {
        return Err(format!("Vector components must be finite numbers, got '{s}'"));
    }
    Ok([x, y, z])
}

fn validate_b_turb(b_turb_kms: f64) -> Result<(), CliError> {
    // The range the synthesis honours; it would clamp a larger value silently.
    if (0.0..=500.0).contains(&b_turb_kms) {
        return Ok(());
    }
    Err(CliError::Usage(format!("--b-turb must be between 0 and 500 km/s, got {b_turb_kms}")))
}

fn validate_raycast_params(
    dir: [f64; 3],
    length: f64,
    step_kpc: Option<f64>,
    resolving_power: f64,
    snr: f64,
) -> Result<(), String> {
    let dir_norm2 = dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2];
    if !dir_norm2.is_finite() || dir_norm2 <= 0.0 {
        return Err("--direction must be a finite non-zero vector".to_string());
    }
    if !length.is_finite() || length <= 0.0 {
        return Err(format!("--length must be finite and > 0, got {length}"));
    }
    if let Some(step) = step_kpc {
        if !step.is_finite() || step <= 0.0 {
            return Err(format!("--step-kpc must be finite and > 0, got {step}"));
        }
    }
    // Same ranges the synthesis honours; outside them it would clamp or drop the value silently.
    let (r_lo, r_hi) = cgs_core::voigt::RESOLVING_POWER_RANGE;
    if !(r_lo..=r_hi).contains(&resolving_power) {
        return Err(format!(
            "--resolving-power must be between {r_lo} and {r_hi}, got {resolving_power}"
        ));
    }
    let (s_lo, s_hi) = cgs_core::voigt::SNR_RESEL_RANGE;
    if !(s_lo..=s_hi).contains(&snr) {
        return Err(format!("--snr must be between {s_lo} and {s_hi}, got {snr}"));
    }
    Ok(())
}

fn resolve_cache_dir(explicit: Option<PathBuf>) -> PathBuf {
    explicit
        .or_else(|| {
            std::env::var("CGS_CACHE_DIR")
                .ok()
                .filter(|v| !v.trim().is_empty())
                .map(PathBuf::from)
        })
        .unwrap_or_else(default_cache_dir)
}

fn local_app_state() -> AppState {
    // The limiter protects the server from network peers. In-process calls have none and would all
    // share the 127.0.0.1 bucket, so a fast batch run would start failing with 429.
    AppState::new("ui/dist".to_string(), resolve_cache_dir(None)).without_http_rate_limit()
}

fn is_loopback_host(host: &str) -> bool {
    let trimmed = host.trim();
    let unbracketed = trimmed
        .strip_prefix('[')
        .and_then(|s| s.strip_suffix(']'))
        .unwrap_or(trimmed);
    if unbracketed.eq_ignore_ascii_case("localhost") {
        return true;
    }
    unbracketed
        .parse::<IpAddr>()
        .map(|ip| ip.is_loopback())
        .unwrap_or(false)
}

fn serve_startup_warnings(ui_dir: &str, host: &str, bind: &str, has_auth_token: bool) -> Vec<String> {
    let mut warnings = Vec::new();
    if !Path::new(ui_dir).is_dir() {
        warnings.push(format!(
            "--ui-dir '{ui_dir}' not found; static UI assets will not be served"
        ));
    }
    if !is_loopback_host(host) && !has_auth_token {
        warnings.push(format!(
            "binding to non-loopback address '{bind}' without CGS_AUTH_TOKEN; API routes are unauthenticated"
        ));
    }
    warnings
}

fn classify_toolkit_error(prefix: Option<&str>, err: String) -> CliError {
    let lower = err.to_ascii_lowercase();
    let is_runtime = [
        "failed to spawn",
        "failed to write",
        "failed to read",
        "stdin",
        "stdout",
        "i/o error",
        "io error",
        "timed out",
        "timeout",
        "did not converge",
        "failed to converge",
        "internal error",
        "panicked",
    ]
    .iter()
    .any(|needle| lower.contains(needle));
    let formatted = match prefix {
        Some(p) => format!("{p}: {err}"),
        None => err,
    };
    if is_runtime {
        CliError::Runtime(formatted)
    } else {
        CliError::Usage(formatted)
    }
}

fn format_bind_addr(host: &str, port: u16) -> String {
    let trimmed = host.trim();
    if let Ok(ip) = trimmed.parse::<IpAddr>() {
        return SocketAddr::new(ip, port).to_string();
    }
    if trimmed.contains(':') && !(trimmed.starts_with('[') && trimmed.ends_with(']')) {
        format!("[{trimmed}]:{port}")
    } else {
        format!("{trimmed}:{port}")
    }
}

/// Area-weighted ($2\pi b\,\mathrm{d}b$) inverse-CDF impact parameter in annulus `[b0, b1]`.
fn sample_annulus_impact_parameter(b0: f64, b1: f64, frac: f64) -> f64 {
    (b0 * b0 + frac * (b1 * b1 - b0 * b0)).max(0.0).sqrt()
}

/// RAII private temporary directory created atomically with `0700` permissions on Unix.
struct PrivateTempDir {
    path: PathBuf,
}

impl PrivateTempDir {
    fn new(prefix: &str) -> std::io::Result<Self> {
        static COUNTER: AtomicU64 = AtomicU64::new(0);
        let base = std::env::temp_dir();
        let pid = std::process::id();

        for attempt in 0..64u64 {
            let nanos = SystemTime::now()
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_nanos())
                .unwrap_or(0);
            let seq = COUNTER.fetch_add(1, Ordering::Relaxed);
            let hash = (nanos as u64)
                .wrapping_mul(0x9E37_79B9_7F4A_7C15)
                ^ ((pid as u64) << 32)
                ^ seq.wrapping_mul(0xBF58_476D_1CE4_E5B9)
                ^ attempt;
            let candidate = base.join(format!("{prefix}{pid}-{hash:016x}"));

            #[cfg(unix)]
            let builder = {
                use std::os::unix::fs::DirBuilderExt;
                let mut b = std::fs::DirBuilder::new();
                b.mode(0o700);
                b
            };
            #[cfg(not(unix))]
            let builder = std::fs::DirBuilder::new();
            match builder.create(&candidate) {
                Ok(()) => return Ok(Self { path: candidate }),
                Err(e) if e.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(e) => return Err(e),
            }
        }
        Err(std::io::Error::new(
            std::io::ErrorKind::AlreadyExists,
            "failed to create unique temporary directory after 64 attempts",
        ))
    }

    fn path(&self) -> &Path {
        &self.path
    }
}

impl Drop for PrivateTempDir {
    fn drop(&mut self) {
        let _ = std::fs::remove_dir_all(&self.path);
    }
}

fn load_snap(target: &str, demo_cells: usize) -> Result<GasSnapshot, CliError> {
    if target.trim().is_empty() {
        return Err(CliError::Usage(
            "No snapshot given. Pass --snapshot FILE, or --snapshot demo-cgm for made-up demo gas".into(),
        ));
    }
    if let Some(s) = GasSnapshot::load_preset(target, Some(demo_cells)) {
        eprintln!("note: '{target}' is demo gas, not a simulation");
        return Ok(s);
    }
    GasSnapshot::load_from_path(target).map_err(|e| match e {
        cgs_core::snapshot::SnapshotError::Io(io) => {
            CliError::Runtime(cgs_server::security::path_error(target, &io))
        }
        other => CliError::Runtime(other.to_string()),
    })
}

/// Parse `--bins` as either comma-separated impact-parameter edges in kpc (e.g. `"0,50,100,150,200"`)
/// or a single positive bin count (e.g. `"5"`), returning ascending bin edges in kpc.
fn parse_radial_bins(spec: &str, default_max_kpc: f64) -> Result<Vec<f64>, String> {
    let trimmed = spec.trim();
    if trimmed.is_empty() {
        return Err("Empty --bins specification".to_string());
    }
    if trimmed.contains(',') {
        let mut edges = Vec::new();
        for part in trimmed.split(',') {
            if edges.len() >= MAX_RADIAL_BIN_EDGES {
                return Err(format!(
                    "Too many bin edges in --bins (maximum {MAX_RADIAL_BIN_EDGES})"
                ));
            }
            let v = part
                .trim()
                .parse::<f64>()
                .map_err(|e| format!("Invalid bin edge '{part}': {e}"))?;
            if !v.is_finite() || v < 0.0 {
                return Err(format!("Bin edge must be finite and >= 0, got {v}"));
            }
            edges.push(v);
        }
        edges.sort_by(|a, b| a.total_cmp(b));
        edges.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);
        if edges.len() < 2 {
            return Err("Expected at least 2 distinct bin edges in --bins".to_string());
        }
        return Ok(edges);
    }

    let count = trimmed
        .parse::<usize>()
        .map_err(|_| format!("Invalid --bins '{trimmed}' (expected comma-separated edges or bin count)"))?;
    if !(1..=24).contains(&count) {
        return Err(format!("Bin count must be between 1 and 24, got {count}"));
    }
    let max_b = default_max_kpc.max(50.0);
    Ok((0..=count)
        .map(|i| (i as f64) * max_b / (count as f64))
        .collect())
}

/// Split a `--lines` value into trimmed, non-empty line ids.
fn parse_line_ids(raw: &str) -> Vec<String> {
    raw.split(',')
        .map(str::trim)
        .filter(|id| !id.is_empty())
        .map(str::to_string)
        .collect()
}

fn parse_ionization_model(raw: Option<&str>) -> Result<IonizationModel, CliError> {
    let Some(s) = raw else {
        return Ok(IonizationModel::default());
    };
    let trimmed = s.trim();
    if trimmed.is_empty() {
        return Err(CliError::Usage(
            "--model must not be empty (expected 'c17-fg11' or 'c23-fg20')".to_string(),
        ));
    }
    trimmed.parse::<IonizationModel>().map_err(CliError::Usage)
}

fn apply_ionization_model_to_raycast(
    rc: &mut RayCastResult,
    snapshot: &GasSnapshot,
    redshift: f64,
    model: IonizationModel,
    hi_model: cgs_core::HiModel,
) {
    if model == IonizationModel::default() {
        return;
    }
    const KPC_TO_CM: f64 = 3.085677581491367e21;
    let mut column_densities_cm2 = [0.0_f64; 16];
    for sample in &mut rc.samples {
        sample.ion_densities = all_16_ion_densities_with_model(
            sample.nh_cm3,
            sample.temp_k,
            sample.z_zsun,
            redshift,
            model,
        );
        snapshot.apply_hi_model(sample.cell_index, &mut sample.ion_densities, hi_model);
        snapshot.apply_tracked_abundances(sample.cell_index, &mut sample.ion_densities);
        let dl_cm = sample.dl_kpc * KPC_TO_CM;
        for (i, col) in column_densities_cm2.iter_mut().enumerate() {
            *col += sample.ion_densities[i] * dl_cm;
        }
    }
    rc.column_densities_cm2 = column_densities_cm2;
}

fn percent_encode_uri_component(raw: &str) -> String {
    let mut out = String::with_capacity(raw.len());
    for byte in raw.bytes() {
        if byte.is_ascii_alphanumeric() || matches!(byte, b'-' | b'_' | b'.' | b'~') {
            out.push(byte as char);
        } else {
            use std::fmt::Write;
            let _ = write!(out, "%{byte:02X}");
        }
    }
    out
}

const UPSTREAM_TOOLKIT_SLUGS: &[&str] = &[
    "athena",
    "bagpipes",
    "camb-class",
    "cigale",
    "colossus",
    "galfit",
    "halotools",
    "prospector",
    "pyigm",
    "pynbody-tangos",
    "rockstar",
    "swift",
    "trident-yt",
    "voigtfit",
];

/// Cast an azimuthally stratified radial ensemble of sightlines through `snap`
/// and compute binned radial statistics for `ion_name`.
#[cfg(test)]
fn run_radial_stats_on_snapshot(
    snap: &GasSnapshot,
    ion_name: &str,
    bin_edges: &[f64],
    threshold: f64,
    rays_per_bin: usize,
    length_kpc: f64,
) -> Result<RadialEnsembleStats, String> {
    run_radial_stats_on_snapshot_with_model(
        snap,
        ion_name,
        bin_edges,
        threshold,
        rays_per_bin,
        length_kpc,
        IonizationModel::default(),
    )
}

fn run_radial_stats_on_snapshot_with_model(
    snap: &GasSnapshot,
    ion_name: &str,
    bin_edges: &[f64],
    threshold: f64,
    rays_per_bin: usize,
    length_kpc: f64,
    model: IonizationModel,
) -> Result<RadialEnsembleStats, String> {
    let ion_id = IonId::from_name(ion_name).ok_or_else(|| {
        format!("Unknown ion '{ion_name}' (examples: HI, MgII, CIV, OVI, NeVIII, OVII, OVIII, FeXVII)")
    })?;
    if bin_edges.len() < 2 {
        return Err("At least 2 bin edges are required".to_string());
    }
    if bin_edges.len() > MAX_RADIAL_BIN_EDGES {
        return Err(format!(
            "Too many bin edges ({}); maximum allowed is {MAX_RADIAL_BIN_EDGES}",
            bin_edges.len()
        ));
    }
    for win in bin_edges.windows(2) {
        if !win[0].is_finite() || !win[1].is_finite() || win[0] < 0.0 || win[1] <= win[0] {
            return Err(format!(
                "Bin edges must be finite, >= 0, and strictly ascending (got [{}, {}])",
                win[0], win[1]
            ));
        }
    }
    if !(1..=MAX_RAYS_PER_BIN).contains(&rays_per_bin) {
        return Err(format!(
            "--rays-per-bin must be between 1 and {MAX_RAYS_PER_BIN}, got {rays_per_bin}"
        ));
    }
    if !threshold.is_finite() {
        return Err(format!("--threshold must be finite, got {threshold}"));
    }
    if !length_kpc.is_finite() || length_kpc <= 0.0 {
        return Err(format!("--length must be finite and > 0, got {length_kpc}"));
    }

    let num_bins = bin_edges.len() - 1;
    let total_rays = num_bins
        .checked_mul(rays_per_bin)
        .ok_or_else(|| "Total radial sightline count overflow".to_string())?;
    if total_rays > MAX_TOTAL_RADIAL_RAYS {
        return Err(format!(
            "Total radial sightlines ({total_rays}) exceeds maximum allowed ({MAX_TOTAL_RADIAL_RAYS})"
        ));
    }

    let idx = SpatialIndex::build(snap);
    let [cx, cy, cz] = snap.effective_center_kpc();
    let half_len = 0.5 * length_kpc;
    let mut samples = Vec::with_capacity(total_rays);

    for (bin_idx, win) in bin_edges.windows(2).enumerate() {
        let b0 = win[0];
        let b1 = win[1];
        for k in 0..rays_per_bin {
            let frac = ((k as f64) + 0.5) / (rays_per_bin as f64);
            let b_kpc = sample_annulus_impact_parameter(b0, b1, frac);
            let phi = TAU * (((k as f64) + 0.37 * (bin_idx as f64)) / (rays_per_bin as f64));
            let ray = RaySpec {
                origin_kpc: [
                    cx + b_kpc * phi.cos(),
                    cy + b_kpc * phi.sin(),
                    cz - half_len,
                ],
                direction: [0.0, 0.0, 1.0],
                length_kpc,
                step_kpc: None,
                num_samples: Some(256),
                redshift: Some(snap.meta.redshift),
                hubble_flow: false,
            };
            let mut rc = idx.cast_ray(snap, &ray);
            apply_ionization_model_to_raycast(
                &mut rc,
                snap,
                snap.meta.redshift,
                model,
                cgs_core::HiModel::Snapshot,
            );
            let col = rc.column_densities_cm2[ion_id.index()];
            if !col.is_finite() || col < 0.0 {
                return Err(format!("non-finite {ion_name} column {col} at b = {b_kpc:.1} kpc"));
            }
            // log10(0) = -inf: the core counts it as a non-detection below every finite N.
            let log_n = col.log10();
            samples.push(EnsembleSightlineSample { b_kpc, log_n });
        }
    }

    Ok(compute_radial_ensemble_stats(
        &snap.meta.name,
        ion_id.spec().name,
        &samples,
        bin_edges,
        threshold,
    ))
}

impl Cli {
    fn wants_json(&self) -> bool {
        match &self.command {
            Commands::Serve { .. } | Commands::Completions { .. } => false,
            Commands::Bench { json, .. }
            | Commands::BuildIndex { json, .. }
            | Commands::RadialStats { json, .. }
            | Commands::Grizli { json, .. }
            | Commands::Halox { json, .. }
            | Commands::Dsps { json, .. }
            | Commands::Powderday { json, .. }
            | Commands::Msaexp { json, .. }
            | Commands::Pyigm { json, .. }
            | Commands::Pianistpy { json, .. }
            | Commands::Agama { json, .. }
            | Commands::Rascas { json, .. } => *json,
            Commands::Galapy(args) => args.json,
            Commands::Galax(args) => args.json,
            Commands::Linetools(args) => args.json,
            Commands::Smart(args) => args.json,
            Commands::Voigtfit(args) => args.json,
            Commands::Thor(args) => args.json,
            Commands::Rbcodes(args) => args.json,
            Commands::Toolkit(args) => args.json,
            Commands::Maps(args) => args.json,
            Commands::Camels(args) => args.json,
            Commands::Voxelize(args) => args.json,
            Commands::Survey(args) => args.json || matches!(&args.sub, Some(survey_run::SurveySub::Run(r)) if r.json),
            Commands::Inspect(args) => args.json,
            Commands::Health(args) => args.json,
            Commands::Backends(args) => args.json,
            Commands::Cluster(args) => args.json,
            Commands::Orchestrator(args) => args.json,
            Commands::Envs(args) => args.json,
            Commands::Labs(args) => args.json,
            Commands::Raycast {
                subcommand, json, ..
            } => {
                *json
                    || matches!(
                        subcommand,
                        Some(RaycastSubcommand::Hosted(args)) if args.json
                    )
            }
        }
    }
}

struct ResolvedRaycastGeometry {
    origin_kpc: [f64; 3],
    direction: [f64; 3],
    length_kpc: f64,
    p0_kpc: Option<[f64; 3]>,
    p1_kpc: Option<[f64; 3]>,
}

fn resolve_raycast_geometry(
    origin: &str,
    direction: &str,
    length: f64,
    p0: Option<&str>,
    p1: Option<&str>,
) -> Result<ResolvedRaycastGeometry, CliError> {
    match (p0, p1) {
        (Some(p0_raw), Some(p1_raw)) => {
            let p0_kpc =
                parse_vec3(p0_raw).map_err(|e| CliError::Usage(format!("Invalid --p0: {e}")))?;
            let p1_kpc =
                parse_vec3(p1_raw).map_err(|e| CliError::Usage(format!("Invalid --p1: {e}")))?;
            let dx = p1_kpc[0] - p0_kpc[0];
            let dy = p1_kpc[1] - p0_kpc[1];
            let dz = p1_kpc[2] - p0_kpc[2];
            let seg_len = (dx * dx + dy * dy + dz * dz).sqrt();
            if !seg_len.is_finite() || seg_len <= 1e-6 {
                return Err(CliError::Usage(
                    "--p0 and --p1 must be distinct points (distance > 1e-6 kpc)".to_string(),
                ));
            }
            let unit_dir = [dx / seg_len, dy / seg_len, dz / seg_len];
            Ok(ResolvedRaycastGeometry {
                origin_kpc: p0_kpc,
                direction: unit_dir,
                length_kpc: seg_len,
                p0_kpc: Some(p0_kpc),
                p1_kpc: Some(p1_kpc),
            })
        }
        (None, None) => {
            let origin_kpc = parse_vec3(origin).map_err(CliError::Usage)?;
            let dir = parse_vec3(direction).map_err(CliError::Usage)?;
            Ok(ResolvedRaycastGeometry {
                origin_kpc,
                direction: dir,
                length_kpc: length,
                p0_kpc: None,
                p1_kpc: None,
            })
        }
        _ => Err(CliError::Usage(
            "--p0 and --p1 must both be provided for a 2-point sightline".to_string(),
        )),
    }
}

/// `log10 N` of a synthesized ion, or `none` when its column is zero (the core stores 0.0 then).
fn fmt_log_n(sp: &cgs_core::IonSpectrum, none: &str, prec: usize) -> String {
    if sp.log10_n_cm2 > 0.0 {
        format!("{:.prec$}", sp.log10_n_cm2)
    } else {
        none.to_string()
    }
}

fn format_raycast_json(
    rc: &cgs_core::RayCastResult,
    num_cells: usize,
    kdtree_build_ms: f64,
    total_dl_kpc: f64,
    spectra: &[cgs_core::IonSpectrum],
    kinematics: &[SpectrumKinematics],
) -> Result<serde_json::Value, CliError> {
    let mut spectra_json = Vec::with_capacity(spectra.len());
    for sp in spectra {
        let mut val = serde_json::to_value(sp)?;
        let col = rc.column_densities_cm2[sp.ion.index()];
        if col <= 0.0 || !sp.log10_n_cm2.is_finite() || sp.log10_n_cm2 <= 0.0 {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("log10_n_cm2".to_string(), serde_json::Value::Null);
            }
        }
        spectra_json.push(val);
    }
    let mut kinematics_json = Vec::with_capacity(kinematics.len());
    for kin in kinematics {
        let mut val = serde_json::to_value(kin)?;
        if !kin.log_n_aod.is_finite() || kin.log_n_aod <= 0.0 {
            if let Some(obj) = val.as_object_mut() {
                obj.insert("log_n_aod".to_string(), serde_json::Value::Null);
            }
        }
        kinematics_json.push(val);
    }
    Ok(serde_json::json!({
        "engine": {
            "kind": "builtin",
            "package": "halosight-cgs-core",
            "label": "Built-in (HaloSight)",
        },
        "raycast_ms": rc.elapsed_ms,
        "kdtree_build_ms": kdtree_build_ms,
        "num_cells": num_cells,
        "num_segments": rc.samples.len(),
        "total_dl_kpc": total_dl_kpc,
        "total_nh_cm2": rc.total_nh_cm2,
        "column_densities_cm2": rc.column_densities_cm2,
        "spectra": spectra_json,
        "kinematics": kinematics_json,
    }))
}

fn format_raycast_csv(
    spectra: &[cgs_core::IonSpectrum],
    kinematics: &[SpectrumKinematics],
    estimator: &str,
    cold_phase: &str,
) -> String {
    let cold_phase = csv_escape_field(cold_phase);
    let mut lines = Vec::with_capacity(spectra.len() + 1);
    lines.push(
            "ion,lambda0_a,log10_n_cm2,ew_ma,ew_err_ma,v_centroid_kms,dv90_kms,log10_n_aod,saturated,fit_components,fit_log10_n,fit_status,fit_log10_n_limit,fit_minus_gas_dex,b_turb_kms,estimator,cold_phase"
            .to_string(),
    );
    for (sp, kin) in spectra.iter().zip(kinematics.iter()) {
        let n_fit = sp.voigt_fit.as_ref().map(|f| f.components.len()).unwrap_or(0);
        let column = sp.voigt_fit.as_ref().and_then(|f| f.column.as_ref());
        let fit = match column {
            Some(c) => format!(
                "{:.4},{},{},{}",
                c.log10_n_fit,
                c.status.id(),
                c.log10_n_limit.map_or(String::new(), |v| format!("{v:.4}")),
                sp.voigt_fit.as_ref().and_then(|f| f.gas).map_or(String::new(), |g| format!("{:.4}", g.offset_dex))
            ),
            None => ",,,".to_string(),
        };
        lines.push(format!(
            "{},{:.4},{},{:.3},{:.3},{:.3},{:.3},{},{},{},{fit},{},{estimator},{cold_phase}",
            sp.label,
            sp.lambda_a,
            fmt_log_n(sp, "", 4),
            kin.ew_ma,
            kin.ew_err_ma,
            kin.v_centroid_kms,
            kin.dv90_kms,
            // No absorption leaves the 0.0 placeholder; blank it as the LaTeX table does.
            if kin.log_n_aod.is_finite() && kin.log_n_aod > 0.0 {
                format!("{:.4}", kin.log_n_aod)
            } else {
                String::new()
            },
            kin.saturated,
            n_fit,
            sp.b_turb_kms.map(|b| b.to_string()).unwrap_or_default()
        ));
    }
    lines.join("\n")
}

fn allowed_toolkit_payload_keys(slug: &str) -> Option<&'static [&'static str]> {
    match slug {
        "agama" => Some(&[
            "preset_id",
            "df_kind",
            "bulge_mass_msun",
            "bulge_scale_kpc",
            "disk_mass_msun",
            "disk_scale_r_kpc",
            "disk_scale_z_kpc",
            "halo_mass_msun",
            "halo_scale_kpc",
            "sigma_r0_kms",
            "sigma_z0_kms",
            "r_sigma_kpc",
            "dpl_slope_in",
            "dpl_slope_out",
            "dpl_j0_kpc_kms",
            "r_min_kpc",
            "r_max_kpc",
            "n_iterations",
            "n_radial",
            "n_particles",
            "seed",
            "prefer_upstream",
            "engine_mode",
        ]),
        "arepo-sublink" => Some(&[
            "preset",
            "run_name",
            "z_final",
            "z_start",
            "log10_m200_msun",
            "log10_mstar_msun",
            "log10_mbh_msun",
            "target_gas_mass_msun",
            "courant_fac",
            "mesh_regularization",
            "chi_0",
            "chi_beta",
            "eps_kin_max",
            "f_edd_now",
            "major_merger_count",
            "minor_merger_count",
            "num_snapshots",
            "num_density_bins",
            "prefer_upstream",
            "engine_mode",
            "upload_ref",
        ]),
        "athena" => Some(&[
            "preset",
            "run_name",
            "riemann_solver",
            "slope_limiter",
            "nx",
            "ny",
            "gamma",
            "cfl",
            "t_end",
            "b0",
            "perturbation",
            "max_steps",
        ]),
        "bagpipes" => Some(&[
            "preset_id",
            "redshift",
            "sfh_kind",
            "log10_mass_formed",
            "metallicity_zsun",
            "tau_gyr",
            "alpha",
            "beta",
            "age_gyr",
            "include_nebular",
            "log_u",
            "dust_law",
            "av_mag",
            "salim_delta",
            "salim_bump",
            "dust_eta",
            "velocity_dispersion_kms",
            "spec_snr",
            "phot_snr",
            "seed",
            "prefer_upstream",
            "engine_mode",
        ]),
        "camb-class" => Some(&[
            "preset",
            "code_target",
            "nonlinear_model",
            "h0",
            "omega_b_h2",
            "omega_c_h2",
            "tau_reio",
            "ln10_10_as",
            "n_s",
            "sum_mnu_ev",
            "n_eff",
            "w0",
            "wa",
            "r_tensor",
            "redshift_pk",
            "l_max",
            "num_k",
            "run_label",
        ]),
        "cigale" => Some(&[
            "preset",
            "redshift",
            "log10_mstar_msun",
            "sfr_msun_yr",
            "age_gyr",
            "tau_main_gyr",
            "metallicity",
            "av_mag",
            "uv_bump_amplitude",
            "powerlaw_slope",
            "dust_model",
            "q_pah",
            "u_min",
            "gamma_dust",
            "alpha_dale",
            "agn_model",
            "frac_agn",
            "viewing_angle_deg",
            "tau_97",
            "q_ir",
            "alpha_sync",
            "r_agn_radio",
            "num_points",
            "pcigale_ini",
            "uploaded_rows",
            "prefer_upstream",
            "engine_mode",
        ]),
        "cloudy" => Some(&[
            "title",
            "sed",
            "redshift",
            "log_nh",
            "log_z_sun",
            "log_t_eval",
            "log_u",
            "stop_column_density",
            "stop_temperature_k",
            "include_cmb",
            "cosmic_rays",
            "grains",
            "blackbody_temp_k",
            "agn_alpha_ox",
            "constant_temperature_log",
            "t_grid_points",
            "prefer_upstream",
        ]),
        "colossus" => Some(&[
            "cosmology_name",
            "omega_m",
            "omega_b",
            "h",
            "sigma8",
            "n_s",
            "redshift",
            "log10_halo_mass",
            "gamma_accretion",
            "mdef",
            "hmf_model",
            "conc_model",
            "include_bao",
            "grid_points",
        ]),
        "dsps" => Some(&[
            "preset_id",
            "redshift",
            "lgm_halo",
            "lgm_crit",
            "lg_eps_ms",
            "t_quench_gyr",
            "dt_quench_gyr",
            "lg_q_drop",
            "lg_z_solar",
            "a_v",
            "dust_law",
            "filter_suite",
            "n_time",
            "n_wave",
        ]),
        "eazy-sextractor" => Some(&["eazy", "sextractor", "engine_mode"]),
        "emcee-dynesty" => Some(&[
            "preset",
            "model",
            "n_walkers",
            "n_steps",
            "burn_in_frac",
            "stretch_a",
            "n_live",
            "dlogz_tol",
            "dynamic_nested",
            "noise_scale",
            "n_data",
            "seed",
        ]),
        "enzo-grackle" => Some(&[
            "preset",
            "run_name",
            "redshift",
            "log10_z_solar",
            "log10_nh_cm3",
            "temperature_k",
            "j21_lw",
            "uv_background",
            "primordial_chemistry",
            "metal_cooling",
            "box_size_mpc_h",
            "root_grid_dim",
            "max_amr_level",
            "jeans_refinement_cells",
            "overdensity_refine_factor",
            "hubble_h",
            "omega_m",
            "omega_b",
        ]),
        "galapy" => Some(&[
            "preset_id",
            "sfh_kind",
            "age_gyr",
            "tau_star_gyr",
            "psi_max_msun_yr",
            "sigma_lognormal",
            "metallicity_z",
            "redshift",
            "t_esc_myr",
            "tau_v_bc",
            "tau_v_ism",
            "slope_bc",
            "slope_ism",
            "uv_bump_amp",
            "t_dust_bc_k",
            "t_dust_ism_k",
            "beta_bc",
            "beta_ism",
            "f_pah",
            "include_radio",
            "alpha_sync",
            "q_ir_offset",
            "include_igm",
            "prefer_upstream",
            "engine_mode",
        ]),
        "galax" => Some(&[
            "preset_id",
            "potential",
            "initial",
            "integrator",
            "t_total_gyr",
            "n_steps",
            "stream",
            "compute_gradients",
            "prefer_upstream",
            "engine_mode",
        ]),
        "galfit" => Some(&[
            "preset",
            "image",
            "width",
            "height",
            "psf_fwhm_px",
            "mag_zeropoint",
            "plate_scale_arcsec",
            "snr",
            "seed",
            "include_exp_disk",
            "initial_sersic",
            "initial_exp_disk",
            "max_iter",
            "object_name",
            "image_path",
            "gain",
            "prefer_upstream",
            "engine_mode",
        ]),
        "galpy-gala" => Some(&[
            "preset_id",
            "potential",
            "initial",
            "integrator",
            "t_total_gyr",
            "n_steps",
            "stream",
        ]),
        "gizmo-fire" => Some(&[
            "preset",
            "halo_id",
            "log_mvir_msun",
            "log_mstar_msun",
            "redshift",
            "gas_fraction",
            "metallicity_zsun",
            "burstiness_dex",
            "sigma_gas_msun_pc2",
            "feedback_boost",
            "cr_feedback",
            "sfh_window_gyr",
            "n_sfh_bins",
            "n_radial_bins",
            "seed",
            "prefer_upstream",
            "engine_mode",
            "upload_ref",
        ]),
        "grizli" => Some(&[
            "preset_id",
            "grism",
            "z_true",
            "z_min",
            "z_max",
            "n_z_grid",
            "position_angles_deg",
            "continuum_mag_ab",
            "uv_slope_beta",
            "r_eff_arcsec",
            "sersic_n",
            "axis_ratio",
            "line_flux_ha_1e17",
            "line_flux_oiii_1e17",
            "line_flux_oii_1e17",
            "line_r_eff_scale",
            "contam_strength",
            "contam_offset_pix",
            "exposure_s",
            "snr_scale",
            "seed",
        ]),
        "halotools" => Some(&[
            "preset",
            "log_m_min",
            "sigma_log_m",
            "log_m0",
            "log_m1",
            "alpha",
            "modulate_with_cen",
            "redshift",
            "pi_max_mpc_h",
            "sat_conc_ratio",
            "halo_model",
            "omega_m",
            "omega_b",
            "h",
            "sigma_8",
            "n_s",
        ]),
        "halox" => Some(&[
            "preset_id",
            "omega_m",
            "omega_b",
            "h",
            "sigma8",
            "n_s",
            "redshift",
            "log10_m_min",
            "log10_m_max",
            "mdef",
            "hmf_model",
            "conc_model",
            "include_bao",
            "n_mass_bins",
        ]),
        "lenstronomy" => Some(&[
            "preset",
            "z_lens",
            "z_source",
            "h0_kms_mpc",
            "omega_m",
            "theta_e_arcsec",
            "axis_ratio_q",
            "lens_pa_deg",
            "gamma_ext",
            "gamma_ext_pa_deg",
            "subhalo_enabled",
            "subhalo_log10_m200",
            "subhalo_c200",
            "subhalo_x_arcsec",
            "subhalo_y_arcsec",
            "source_x_arcsec",
            "source_y_arcsec",
            "source_r_eff_arcsec",
            "source_sersic_n",
            "source_axis_ratio",
            "source_pa_deg",
            "fov_half_arcsec",
            "grid_size",
        ]),
        "linetools" => Some(&[
            "preset_id",
            "z_abs",
            "transitions",
            "v_window_kms",
            "v_int_min_kms",
            "v_int_max_kms",
            "resolving_power",
            "snr",
            "seed",
            "catalog_query",
            "catalog_lambda_min_a",
            "catalog_lambda_max_a",
            "spectrum",
            "synthetic_components",
        ]),
        "mesa" => Some(&[
            "preset",
            "initial_mass_msun",
            "metallicity_z",
            "overshoot_f_ov",
            "wind_scheme",
            "wind_eta",
            "mixing_length_alpha",
            "n_steps",
            "project_name",
        ]),
        "msaexp" => Some(&[
            "preset_id",
            "grating",
            "true_redshift",
            "z_min",
            "z_max",
            "snr_continuum",
            "continuum_ujy",
            "line_strength",
            "dust_ebv",
            "velocity_disp_kms",
            "lsf_scale",
            "n_spline",
            "seed",
            "custom_wave_um",
            "custom_flux_ujy",
            "custom_err_ujy",
            "prefer_upstream",
            "engine_mode",
        ]),
        "phoebe" => Some(&[
            "preset",
            "engine_mode",
            "target_name",
            "morphology",
            "passband",
            "period_days",
            "m1_msun",
            "mass_ratio_q",
            "r1_rsun",
            "r2_rsun",
            "fillout_factor",
            "teff1_k",
            "teff2_k",
            "inclination_deg",
            "eccentricity",
            "omega_deg",
            "gamma_kms",
            "ld1_u1",
            "ld1_u2",
            "ld2_u1",
            "ld2_u2",
            "albedo1",
            "albedo2",
            "third_light",
            "include_ellipsoidal",
            "include_reflection",
            "include_beaming",
            "n_phases",
            "lc_noise_ppm",
            "rv_noise_kms",
            "seed",
            "observed_lc",
            "observed_rv",
            "observed_dataset_name",
        ]),
        "pianistpy" => Some(&[
            "preset_id",
            "profile",
            "mass_msun",
            "r_s_kpc",
            "dehnen_gamma",
            "anisotropy",
            "r_a_kpc",
            "beta_0",
            "r_t_kpc",
            "smooth_truncation",
            "n_radial",
            "n_particles",
            "seed",
            "prefer_upstream",
            "engine_mode",
        ]),
        "powderday" => Some(&[
            "preset_id",
            "snapshot_suite",
            "log10_mstar_msun",
            "sfr_msun_yr",
            "metallicity_z_solar",
            "dust_to_metals_ratio",
            "gas_fraction",
            "r_eff_kpc",
            "inclination_deg",
            "redshift",
            "dust_law",
            "include_nebular",
            "include_pah",
            "firefly_snr",
            "n_sed_bins",
            "image_size",
            "seed",
        ]),
        "ppxf" => Some(&[
            "preset",
            "engine_mode",
            "true_v_kms",
            "true_sigma_kms",
            "true_h3",
            "true_h4",
            "true_gas_v_kms",
            "true_gas_sigma_kms",
            "gas_scale",
            "snr",
            "seed",
            "degree",
            "mdegree",
            "fit_gas",
            "tie_gas_kinematics",
            "fit_moments_4",
            "velscale_kms",
            "wavelength_a",
            "flux",
            "flux_err",
        ]),
        "prospector" => Some(&[
            "preset",
            "redshift",
            "log_mass",
            "logzsol",
            "sfh_model",
            "logsfr_ratios",
            "tage_gyr",
            "tau_gyr",
            "dust2",
            "dust_index",
            "dust1_fraction",
            "fagn",
            "agn_tau",
            "add_neb_emission",
            "gas_logu",
            "gas_logz",
            "mock_snr",
            "seed",
            "observed_photometry",
            "prefer_upstream",
            "engine_mode",
        ]),
        "pyigm" => Some(&[
            "preset_id",
            "cddf_model",
            "redshift",
            "log_nhi_min",
            "log_nhi_max",
            "n_cddf_bins",
            "gamma_z",
            "dpl_log_n_star",
            "dpl_beta_1",
            "dpl_beta_2",
            "z_min",
            "z_max",
            "n_z_bins",
            "r_vir_kpc",
            "log_mstar",
            "log_nhi_threshold",
            "galaxy_population",
            "n_cgm_bins",
            "prefer_upstream",
            "engine_mode",
            "uploaded_rows",
        ]),
        "pynbody-tangos" => Some(&[
            "target_name",
            "sim_format",
            "snapshot_path",
            "halo_id",
            "alignment",
            "align_radius_kpc",
            "log_m200_msun",
            "concentration",
            "log_mstar_msun",
            "bulge_fraction",
            "disk_scale_kpc",
            "bulge_scale_kpc",
            "gas_fraction",
            "sigma_gas_kms",
            "spin_lambda",
            "redshift",
            "n_radial_bins",
            "r_max_kpc",
            "tangos_db_name",
            "n_tree_steps",
            "major_merger_z",
            "prefer_upstream",
            "engine_mode",
        ]),
        "pyneb" => Some(&[
            "preset",
            "engine_mode",
            "primary_temp_diag",
            "primary_density_diag",
            "ratio_o3_4363_5007",
            "ratio_n2_5755_6584",
            "ratio_s2_6716_6731",
            "ratio_o2_3729_3726",
            "ratio_ar4_4711_4740",
            "flux_o3_5007_hb",
            "flux_o2_3727_hb",
            "flux_n2_6584_hb",
            "flux_s2_6724_hb",
            "flux_he2_4686_hb",
            "grid_points",
        ]),
        "radex" => Some(&[
            "preset",
            "target_name",
            "molecule",
            "geometry",
            "t_kin_k",
            "log_n_h2",
            "log_col_density",
            "line_width_kms",
            "t_bg_k",
        ]),
        "ramses" => Some(&[
            "preset",
            "run_name",
            "cosmo_enabled",
            "box_len_mpc_h",
            "redshift",
            "levelmin",
            "levelmax",
            "m_refine",
            "jeans_ncells",
            "t_floor_k",
            "gamma_poly",
            "n_star_cm3",
            "mach_number",
            "virial_alpha",
            "b_turb",
            "plasma_beta",
            "eps_star_base",
            "rt_enabled",
            "mhd_enabled",
            "prefer_upstream",
            "engine_mode",
            "upload_ref",
        ]),
        "rascas" => Some(&[
            "preset_id",
            "line",
            "instrument",
            "redshift",
            "log_nhi_cm2",
            "v_exp_kms",
            "v_turb_kms",
            "temperature_k",
            "tau_dust",
            "halo_scale_kpc",
            "inclination_deg",
            "v_rot_kms",
            "luminosity_erg_s",
            "n_spatial",
            "n_vel",
            "fov_arcsec",
            "v_half_window_kms",
            "n_photons",
            "seed",
        ]),
        "rbcodes" => Some(&[
            "preset_id",
            "instrument",
            "transition_name",
            "rest_wavelength_a",
            "f_osc",
            "gamma_s_inv",
            "z_abs",
            "continuum_basis",
            "poly_order",
            "sigma_clip_low",
            "sigma_clip_high",
            "max_clip_iters",
            "v_min_kms",
            "v_max_kms",
            "slice_half_width_kms",
            "snr",
            "seed",
            "components",
            "custom_spectrum",
            "prefer_python_bridge",
        ]),
        "rebound" => Some(&[
            "preset",
            "integrator",
            "t_end",
            "dt",
            "n_samples",
            "softening",
            "perturber_inclination_deg",
            "perturber_eccentricity",
            "mass_ratio_scale",
            "enable_megno",
        ]),
        "rockstar" => Some(&[
            "title",
            "preset_id",
            "log_host_mass",
            "redshift",
            "concentration",
            "target_spin",
            "n_subhalos",
            "n_particles",
            "fof_linking_length",
            "fof_fraction",
            "min_halo_particles",
            "unbound_threshold",
            "mass_definition",
            "include_major_merger",
            "h0",
            "omega_m",
            "omega_l",
            "mah_snapshots",
            "seed",
        ]),
        "skirt" => Some(&[
            "preset",
            "inclination_deg",
            "log10_mstar_msun",
            "sfr_msun_yr",
            "dust_to_metal_ratio",
            "log10_mdust_msun",
            "scale_radius_kpc",
            "dust_scale_height_kpc",
            "stellar_scale_height_kpc",
            "dust_mix",
            "dust_beta",
            "redshift",
            "optical_band_um",
            "alma_band_um",
            "map_size",
            "num_photons",
        ]),
        "smart" => Some(&[
            "preset_id",
            "redshift",
            "initial_params",
            "photometry",
            "snr_synth",
            "n_walkers",
            "n_steps",
            "burn_in_frac",
            "seed",
        ]),
        "swift" => Some(&[
            "preset",
            "redshift",
            "log_m500c_msun",
            "box_size_cmpc",
            "log_mgas_msun",
            "agn_mode",
            "agn_delta_t_log10",
            "agn_feedback_scale",
            "sn_feedback_scale",
            "snapshot_id",
            "catalog_id",
            "snapshot_path",
            "prefer_upstream",
            "engine_mode",
        ]),
        "thor" => Some(&[
            "preset_id",
            "line",
            "log10_column_density_cm2",
            "temperature_k",
            "v_turb_kms",
            "v_exp_kms",
            "velocity_profile",
            "tau_dust",
            "dust_albedo",
            "r_inner_kpc",
            "r_outer_kpc",
            "density_slope",
            "intrinsic_fwhm_kms",
            "redshift",
            "log10_luminosity_erg_s",
            "n_voronoi_cells",
            "n_photons",
            "core_skipping",
            "x_crit_override",
            "seed",
        ]),
        "trident-yt" => Some(&[
            "sim_code",
            "snapshot_path",
            "ray_start",
            "ray_end",
            "impact_param_kpc",
            "r200_kpc",
            "log_m200_msun",
            "redshift",
            "instrument",
            "snr",
            "ions",
            "plot",
            "salsa",
            "prefer_upstream",
            "engine_mode",
        ]),
        "voigtfit" => Some(&[
            "preset_id",
            "z_sys",
            "resolving_power",
            "lsf_mode",
            "snr",
            "v_half_kms",
            "n_pixels",
            "line_tags",
            "components",
            "run_lm_fit",
            "fit_temperature",
            "max_iter",
            "seed",
            "observed_lines",
        ]),
        "vpfit" => Some(&[
            "preset",
            "z_sys",
            "resolving_power",
            "snr",
            "vel_min_kms",
            "vel_max_kms",
            "dv_kms",
            "seed",
            "ions",
            "tie_groups",
            "components",
            "allow_empty_components",
            "observed_spectra",
        ]),
        "xspec" => Some(&[
            "preset",
            "instrument",
            "statistic",
            "exposure_ks",
            "num_bins",
            "noise_seed",
            "run_fit",
            "params",
            "observed_counts_per_s_kev",
        ]),
        _ => None,
    }
}

fn validate_toolkit_payload_keys(slug: &str, payload: &serde_json::Value) -> Result<(), CliError> {
    let Some(obj) = payload.as_object() else {
        return Err(CliError::Usage(
            "--payload must decode to a JSON object".to_string(),
        ));
    };
    let Some(allowed) = allowed_toolkit_payload_keys(slug) else {
        return Err(CliError::Usage(format!("Unknown toolkit slug '{slug}'")));
    };
    let mut unknown: Vec<&str> = obj
        .keys()
        .map(String::as_str)
        .filter(|k| !allowed.contains(k))
        .collect();
    if !unknown.is_empty() {
        unknown.sort_unstable();
        return Err(CliError::Usage(format!(
            "Unknown payload key(s) for toolkit '{slug}': {}. Allowed keys: {}",
            unknown.join(", "),
            allowed.join(", ")
        )));
    }
    Ok(())
}

fn parse_toolkit_payload(raw: Option<&str>) -> Result<serde_json::Value, CliError> {
    let Some(spec) = raw else {
        return Ok(serde_json::json!({}));
    };
    let trimmed = spec.trim();
    let json_text = if let Some(path_str) = trimmed.strip_prefix('@') {
        if path_str.trim().is_empty() {
            return Err(CliError::Usage(
                "--payload '@<path>' requires a non-empty file path".to_string(),
            ));
        }
        std::fs::read_to_string(path_str.trim()).map_err(|e| {
            CliError::Runtime(format!("Failed to read --payload file '{path_str}': {e}"))
        })?
    } else {
        trimmed.to_string()
    };
    let val: serde_json::Value = serde_json::from_str(&json_text)
        .map_err(|e| CliError::Usage(format!("Invalid JSON in --payload: {e}")))?;
    if !val.is_object() {
        return Err(CliError::Usage(
            "--payload must decode to a JSON object".to_string(),
        ));
    }
    Ok(val)
}

#[allow(clippy::too_many_arguments)]
fn build_pianistpy_request(
    preset: Option<&str>,
    profile: Option<&str>,
    mass_msun: Option<f64>,
    r_s_kpc: Option<f64>,
    dehnen_gamma: Option<f64>,
    anisotropy: Option<&str>,
    r_a_kpc: Option<f64>,
    beta_0: Option<f64>,
    r_t_kpc: Option<f64>,
    no_smooth_truncation: bool,
    n_radial: Option<usize>,
    n_particles: Option<usize>,
    seed: Option<u64>,
) -> Result<cgs_core::pianistpy_toolkit::PianistpyToolkitRequest, CliError> {
    use cgs_core::pianistpy_toolkit::{
        pianistpy_presets, AnisotropyModel, HaloProfileKind, PianistpyToolkitRequest,
    };

    let mut req = if let Some(preset_id) = preset {
        let presets = pianistpy_presets();
        presets
            .iter()
            .find(|p| p.id == preset_id)
            .map(|p| p.request.clone())
            .ok_or_else(|| {
                let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                CliError::Usage(format!(
                    "Unknown PIANISTpy preset '{preset_id}'. Valid presets: {}",
                    valid.join(", ")
                ))
            })?
    } else {
        PianistpyToolkitRequest {
            preset_id: "cli_custom".to_string(),
            ..Default::default()
        }
    };

    if let Some(p_str) = profile {
        req.profile = match p_str.trim().to_ascii_lowercase().as_str() {
            "nfw" => HaloProfileKind::Nfw,
            "hernquist" => HaloProfileKind::Hernquist,
            "dehnen" => HaloProfileKind::Dehnen,
            "plummer" => HaloProfileKind::Plummer,
            other => {
                return Err(CliError::Usage(format!(
                    "Invalid --profile '{other}': expected nfw, hernquist, dehnen, or plummer"
                )));
            }
        };
    }
    if let Some(v) = mass_msun {
        req.mass_msun = v;
    }
    if let Some(v) = r_s_kpc {
        req.r_s_kpc = v;
    }
    if let Some(v) = dehnen_gamma {
        req.dehnen_gamma = v;
    }
    if let Some(a_str) = anisotropy {
        req.anisotropy = match a_str.trim().to_ascii_lowercase().as_str() {
            "isotropic" | "iso" => AnisotropyModel::Isotropic,
            "osipkov_merritt" | "osipkov-merritt" | "om" => AnisotropyModel::OsipkovMerritt,
            "cuddeford" => AnisotropyModel::Cuddeford,
            other => {
                return Err(CliError::Usage(format!(
                    "Invalid --anisotropy '{other}': expected isotropic, osipkov_merritt, or cuddeford"
                )));
            }
        };
    }
    if let Some(v) = r_a_kpc {
        req.r_a_kpc = v;
    }
    if let Some(v) = beta_0 {
        req.beta_0 = v;
    }
    if let Some(v) = r_t_kpc {
        req.r_t_kpc = v;
    }
    if no_smooth_truncation {
        req.smooth_truncation = false;
    }
    if let Some(v) = n_radial {
        req.n_radial = v;
    }
    if let Some(v) = n_particles {
        req.n_particles = v;
    }
    if let Some(v) = seed {
        req.seed = v;
    }
    Ok(req)
}

fn cli_entry() -> ExitCode {
    let cli = match Cli::try_parse() {
        Ok(c) => c,
        Err(e) if e.use_stderr() && std::env::args_os().any(|a| a == "--json") => {
            let code = e.exit_code();
            let payload = serde_json::json!({
                "ok": false,
                "error": e.render().to_string().trim_end(),
                "exit_code": code,
            });
            eprintln!("{payload}");
            return ExitCode::from(code as u8);
        }
        Err(e) => e.exit(),
    };
    let json_mode = cli.wants_json();
    let rt = match tokio::runtime::Builder::new_multi_thread()
        .enable_all()
        .thread_stack_size(8 * 1024 * 1024)
        .build()
    {
        Ok(rt) => rt,
        Err(err) => {
            eprintln!("error: failed to initialize async runtime: {err}");
            return ExitCode::from(1);
        }
    };
    match rt.block_on(Box::pin(run(cli))) {
        Ok(()) => ExitCode::SUCCESS,
        Err(err) => {
            let code: u8 = match err {
                CliError::Usage(_) => 2,
                CliError::Runtime(_) => 1,
            };
            if json_mode {
                let payload = serde_json::json!({
                    "ok": false,
                    "error": err.to_string(),
                    "exit_code": code,
                });
                eprintln!("{payload}");
            } else {
                eprintln!("error: {err}");
            }
            ExitCode::from(code)
        }
    }
}

fn main() -> ExitCode {
    // Windows defaults the main OS thread stack to 1 MiB, which overflows in debug builds
    // when parsing `Commands` and driving the multi-subcommand async dispatch future.
    #[cfg(windows)]
    {
        if let Ok(handle) = std::thread::Builder::new()
            .name("cgs-main".to_string())
            .stack_size(8 * 1024 * 1024)
            .spawn(cli_entry)
        {
            return handle.join().unwrap_or_else(|_| ExitCode::from(1));
        }
    }
    cli_entry()
}

async fn run(cli: Cli) -> Result<(), CliError> {
    match cli.command {
        Commands::BuildIndex {
            snapshot,
            brick_cells,
            json,
        } => {
            let t0 = Instant::now();
            let (out_path, dir) = cgs_core::io::build_sidecar_index(&snapshot, brick_cells)
                .map_err(|e| CliError::Runtime(e.to_string()))?;
            let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
            if json {
                let payload = serde_json::json!({
                    "index_path": out_path,
                    "version": dir.version,
                    "shard_count": dir.shard_count,
                    "brick_count": dir.len(),
                    "total_cells": dir.total_cells,
                    "domain_min": dir.domain_min,
                    "domain_max": dir.domain_max,
                    "elapsed_ms": elapsed_ms,
                });
                println!("{}", serde_json::to_string_pretty(&payload)?);
            } else {
                println!(
                    "Wrote {} ({} bricks across {} shard(s), {} cells, {:.1} ms)",
                    out_path.display(),
                    dir.len(),
                    dir.shard_count,
                    dir.total_cells,
                    elapsed_ms
                );
            }
        }
        Commands::Serve {
            host,
            port,
            snapshot,
            demo_cells,
            ui_dir,
            portals_dir,
            cache_dir,
        } => {
            let env_filter =
                EnvFilter::try_from_default_env().unwrap_or_else(|_| EnvFilter::new("info"));
            tracing_subscriber::fmt().with_env_filter(env_filter).init();

            let resolved_cache_dir = resolve_cache_dir(cache_dir);
            let resolved_portals_dir = portals_dir
                .or_else(|| {
                    std::env::var("CGS_PORTALS_DIR")
                        .ok()
                        .filter(|v| !v.trim().is_empty())
                        .map(PathBuf::from)
                })
                .unwrap_or_else(|| PathBuf::from("portals"));

            let bind = format_bind_addr(&host, port);
            let state =
                AppState::new(&ui_dir, resolved_cache_dir).with_portals_dir(resolved_portals_dir);
            for warning in serve_startup_warnings(&ui_dir, &host, &bind, state.auth_token.is_some())
            {
                tracing::warn!("{warning}");
                eprintln!("warning: {warning}");
            }
            if let Some(snap_target) = snapshot {
                let snap = load_snap(&snap_target, demo_cells)?;
                let resp = state.load_snapshot_blocking(snap, snap_target);
                tracing::info!(
                    "Loaded '{}' ({} cells, eEOS cold fraction {:.1}%, KD-tree built in {:.1} ms)",
                    resp.meta.name,
                    resp.meta.num_cells,
                    resp.meta.eeos_cold_fraction * 100.0,
                    resp.kdtree_build_ms
                );
            }
            serve(&bind, state)
                .await
                .map_err(|e| CliError::Runtime(format!("Failed to bind/serve on '{bind}': {e}")))?;
        }

        Commands::Bench {
            cells,
            resolution,
            json,
        } => {
            let t0 = Instant::now();
            let mut snap = GasSnapshot::generate_synthetic_cgm(cells, 42);
            let eeos_count = snap.apply_eeos_cold_phase();
            let gen_ms = t0.elapsed().as_secs_f64() * 1000.0;

            let idx = SpatialIndex::build(&snap);
            let [cx, cy, cz] = snap.effective_center_kpc();

            let ray = RaySpec {
                origin_kpc: [cx + 25.0, cy + 5.0, cz - 200.0],
                direction: [0.0, 0.0, 1.0],
                length_kpc: 400.0,
                step_kpc: None,
                num_samples: Some(512),
                redshift: Some(0.0),
                hubble_flow: false,
            };
            let rc = idx.cast_ray(&snap, &ray);

            // Benchmark 16-ion Voigt scalar vs 4-wide SoA batch (multiple iterations for stable timing)
            let cfg = SynthesisConfig {
                num_pixels: 1201,
                ..SynthesisConfig::default()
            };
            let voigt_iters = 5usize;
            // Warmup Weideman table + thread pool
            let ref_spectra = synthesize_all_16_ions_scalar(&rc.samples, &cfg);
            let batch_spectra = synthesize_all_16_ions(&rc.samples, &cfg);

            let mut max_tau_err = 0.0_f64;
            for (b, s) in batch_spectra.iter().zip(ref_spectra.iter()) {
                for (&tb, &ts) in b.tau.iter().zip(s.tau.iter()) {
                    let err = (tb - ts).abs();
                    if err > max_tau_err {
                        max_tau_err = err;
                    }
                }
            }

            let t_scalar = Instant::now();
            for _ in 0..voigt_iters {
                std::hint::black_box(synthesize_all_16_ions_scalar(&rc.samples, &cfg));
            }
            let voigt_scalar_ms = (t_scalar.elapsed().as_secs_f64() * 1000.0) / voigt_iters as f64;

            let t_batch = Instant::now();
            for _ in 0..voigt_iters {
                std::hint::black_box(synthesize_all_16_ions(&rc.samples, &cfg));
            }
            let voigt_batch_ms = (t_batch.elapsed().as_secs_f64() * 1000.0) / voigt_iters as f64;
            let voigt_speedup = voigt_scalar_ms / voigt_batch_ms.max(1e-6);

            let mut vox_results = Vec::new();
            let mut nh_cube_bytes = Vec::new();
            let mut actual_resolution = resolution;
            for field in [VolumeField::NH, VolumeField::Pth, VolumeField::K, VolumeField::Tcool] {
                let vreq = VolumeRequest {
                    center_kpc: [cx, cy, cz],
                    half_width_kpc: 180.0,
                    resolution,
                    field,
                    redshift: Some(0.0),
                    model: Default::default(),
                };
                let cube = voxelize_cube(&snap, &idx, &vreq);
                actual_resolution = cube.resolution;
                if field == VolumeField::NH {
                    nh_cube_bytes = cube.to_u8_quantized();
                }
                let mcells_s = (cube.active_cells_used as f64 / 1e6) / (cube.elapsed_ms / 1000.0).max(1e-6);
                vox_results.push(serde_json::json!({
                    "field": field.canonical_name(),
                    "elapsed_ms": (cube.elapsed_ms * 100.0).round() / 100.0,
                    "active_cells": cube.active_cells_used,
                    "mcells_per_sec": (mcells_s * 100.0).round() / 100.0,
                    "min_val": cube.min_val,
                    "max_val": cube.max_val,
                    "units": cube.units,
                }));
            }
            let actual_voxels = (actual_resolution as u64).pow(3);

            // Benchmark persistent derived disk LRU cache write + hit latency in a private RAII tempdir
            let bench_cache_dir = PrivateTempDir::new("cgs-cli-bench-")?;
            let dcache = DerivedDiskCache::new(bench_cache_dir.path());
            let dkey = DerivedCacheKey::from_parts(
                "bench-demo-cgm",
                cells as u64,
                1,
                format!("n={actual_resolution}|field=nH"),
            );
            let t_cw = Instant::now();
            dcache.put(&dkey, &nh_cube_bytes)?;
            let derived_write_ms = t_cw.elapsed().as_secs_f64() * 1000.0;

            let t_ch = Instant::now();
            let hit = dcache.get(&dkey).unwrap_or_default();
            let derived_hit_ms = t_ch.elapsed().as_secs_f64() * 1000.0;
            let derived_bytes = hit.len();
            drop(bench_cache_dir);

            let nh_elapsed_ms = vox_results[0]["elapsed_ms"].as_f64().unwrap_or(0.0);
            let nh_mcells_s = vox_results[0]["mcells_per_sec"].as_f64().unwrap_or(0.0);

            if json {
                let report = serde_json::json!({
                    "version": ENGINE_VERSION,
                    "cells": cells,
                    "eeos_cold_cells": eeos_count,
                    "snapshot_gen_ms": (gen_ms * 100.0).round() / 100.0,
                    "kdtree_build_ms": (idx.build_ms * 100.0).round() / 100.0,
                    "raycast_ms": (rc.elapsed_ms * 100.0).round() / 100.0,
                    "raycast_cells": rc.samples.len(),
                    "voigt": {
                        "ions": batch_spectra.len(),
                        "pixels": cfg.num_pixels,
                        "scalar_ms": (voigt_scalar_ms * 1000.0).round() / 1000.0,
                        "batch_ms": (voigt_batch_ms * 1000.0).round() / 1000.0,
                        "speedup": (voigt_speedup * 100.0).round() / 100.0,
                        "max_tau_abs_err": max_tau_err,
                    },
                    "voxelization": {
                        "resolution": actual_resolution,
                        "voxels": actual_voxels,
                        "nh_ms": nh_elapsed_ms,
                        "nh_mcells_per_sec": nh_mcells_s,
                        "fields": vox_results,
                    },
                    "derived_cache": {
                        "payload_bytes": derived_bytes,
                        "write_ms": (derived_write_ms * 1000.0).round() / 1000.0,
                        "hit_ms": (derived_hit_ms * 1000.0).round() / 1000.0,
                    }
                });
                println!("{}", serde_json::to_string_pretty(&report)?);
            } else {
                println!("=== HaloSight v{ENGINE_VERSION} Benchmark ===");
                println!(
                    "Snapshot:     {cells} cells + eEOS ({eeos_count} cold) in {gen_ms:.2} ms"
                );
                println!("KD-Tree:      built in {:.2} ms", idx.build_ms);
                println!(
                    "Raycast:      {:.2} ms ({} Voronoi cells, log10(NH) = {:.2})",
                    rc.elapsed_ms,
                    rc.samples.len(),
                    rc.total_nh_cm2.max(1.0).log10()
                );
                println!(
                    "16-Ion Voigt: scalar={voigt_scalar_ms:.2} ms | batch4={voigt_batch_ms:.2} ms | speedup={voigt_speedup:.2}x (max |d_tau| = {max_tau_err:.2e})"
                );
                for v in &vox_results {
                    println!(
                        "Voxelize {actual_resolution}^3 [{}]: {:.2} ms ({:.2} Mcells/s, {} active cells)",
                        v["field"].as_str().unwrap_or(""),
                        v["elapsed_ms"].as_f64().unwrap_or(0.0),
                        v["mcells_per_sec"].as_f64().unwrap_or(0.0),
                        v["active_cells"].as_u64().unwrap_or(0),
                    );
                }
                println!(
                    "Derived Cache: write={derived_write_ms:.2} ms | hit={derived_hit_ms:.3} ms ({derived_bytes} bytes)"
                );
            }
        }

        Commands::Raycast {
            subcommand,
            snapshot,
            demo_cells,
            origin,
            direction,
            length,
            p0,
            p1,
            out,
            export_ion,
            step_kpc,
            num_samples,
            hubble_flow,
            resolving_power,
            snr,
            b_turb_kms,
            hi_model,
            estimator,
            fit,
            model,
            lines,
            absorbers,
            salsa_compat,
            json,
            latex,
            csv,
        } => {
            if let Some(RaycastSubcommand::Hosted(mut ray_args)) = subcommand {
                ray_args.json = ray_args.json || json;
                return run_hosted_raycast_command(*ray_args).await;
            }
            let ResolvedRaycastGeometry {
                origin_kpc,
                direction: dir,
                length_kpc: ray_length,
                p0_kpc,
                p1_kpc,
            } = resolve_raycast_geometry(&origin, &direction, length, p0.as_deref(), p1.as_deref())?;
            validate_raycast_params(dir, ray_length, step_kpc, resolving_power, snr)
                .map_err(CliError::Usage)?;
            validate_b_turb(b_turb_kms)?;
            let hi_model_enum = cgs_core::HiModel::from_name(&hi_model).ok_or_else(|| {
                CliError::Usage(format!(
                    "Invalid --hi-model '{hi_model}': expected 'snapshot', 'cloudy' or 'eeos'"
                ))
            })?;
            let ion_model = parse_ionization_model(model.as_deref())?;
            // Refuse a line the model cannot provide before any work is done.
            let resolved_lines = lines
                .as_deref()
                .map(|raw| {
                    cgs_core::voigt::resolve_lines(&parse_line_ids(raw), None, ion_model)
                        .map_err(CliError::Usage)
                })
                .transpose()?;
            let snap = load_snap(&snapshot, demo_cells)?;
            EstimatorRecord::select(estimator, snap.meta.gas_kernel.as_ref(), step_kpc.is_some())
                .map_err(CliError::Usage)?;
            let idx = SpatialIndex::build(&snap);
            let ray = RaySpec {
                origin_kpc,
                direction: dir,
                length_kpc: ray_length,
                step_kpc,
                num_samples: Some(num_samples),
                redshift: Some(snap.meta.redshift),
                hubble_flow,
            };
            let mut rc = idx.cast_ray_with_estimator(&snap, &ray, hi_model_enum, estimator);
            apply_ionization_model_to_raycast(
                &mut rc,
                &snap,
                snap.meta.redshift,
                ion_model,
                hi_model_enum,
            );
            let hi_source = snap.hi_source_for(hi_model_enum);
            let abundance_source = snap.abundance_source();
            let cold_phase = snap.cold_phase();
            if rc.samples.is_empty() {
                eprintln!("warning: the sightline crosses no gas cells; every column is zero");
            }
            let total_dl_kpc = rc.multi_messenger.covered_path_kpc;
            let mut cfg = SynthesisConfig {
                resolving_power: Some(resolving_power),
                snr: Some(snr),
                b_turb_kms,
                run_voigt_fit: fit,
                ..SynthesisConfig::default()
            };
            if snap.meta.redshift.is_finite() && snap.meta.redshift > 0.0 {
                cfg.redshift = snap.meta.redshift;
            }
            let spectra = synthesize_all_16_ions(&rc.samples, &cfg);
            let line_spectra = resolved_lines.as_ref().map(|resolved| {
                cgs_core::voigt::synthesize_lines(
                    resolved,
                    ion_model,
                    &rc.samples,
                    Some(&snap),
                    snap.meta.redshift,
                    &cfg,
                )
            });
            let kinematics: Vec<SpectrumKinematics> = spectra
                .iter()
                .map(|sp| {
                    let spec = sp.ion.spec();
                    let v = &sp.velocity_kms;
                    let dv = if v.len() > 1 { (v[1] - v[0]).abs() } else { 0.0 };
                    let snr_pix = cfg.snr_pixel_for(spec.lambda_a, dv).unwrap_or(0.0);
                    compute_kinematics(v, &sp.flux_lsf, spec.lambda_a, spec.f_osc, snr_pix)
                })
                .collect();
            let extract_absorbers = absorbers || salsa_compat;
            let spice_absorbers = if extract_absorbers {
                let spice_cfg = SpiceConfig {
                    salsa_compat,
                    ..SpiceConfig::default()
                };
                Some(spice_extract_ions(&rc.samples, &ALL_IONS, &spice_cfg))
            } else {
                None
            };

            let exported_spectrum = if let Some(out_path) = out.as_deref() {
                Some((
                    out_path,
                    write_raycast_spectrum_output(
                        out_path,
                        &export_ion,
                        &snap.meta,
                        resolving_power,
                        snr,
                        &rc.estimator.id,
                        &cold_phase,
                        &spectra,
                    )
                    .await?,
                ))
            } else {
                None
            };

            if latex {
                let b_kpc = ray_impact_parameter_kpc(origin_kpc, dir, snap.effective_center_kpc());
                let rows: Vec<(&str, f64, f64, &SpectrumKinematics)> = spectra
                    .iter()
                    .zip(kinematics.iter())
                    .map(|(sp, kin)| (sp.label.as_str(), sp.lambda_a, sp.log10_n_cm2, kin))
                    .collect();
                println!("% Turbulent broadening added to the thermal line widths: {} km/s", cfg.sanitized().b_turb_kms);
                println!("% Sightline estimator: {}", rc.estimator.id);
                println!("% Star-forming gas: {cold_phase}");
                println!("{}", format_kinematics_latex(&snap.meta.name, b_kpc, &rows));
            } else if csv {
                print_with_single_trailing_newline(&format_raycast_csv(&spectra, &kinematics, &rc.estimator.id, &cold_phase));
            } else if json {
                let mut payload = format_raycast_json(
                    &rc,
                    snap.len(),
                    idx.build_ms,
                    total_dl_kpc,
                    &spectra,
                    &kinematics,
                )?;
                let mut ray_meta = serde_json::json!({
                    "origin_kpc": origin_kpc,
                    "direction": dir,
                    "length_kpc": ray_length,
                });
                if let (Some(a), Some(b)) = (p0_kpc, p1_kpc) {
                    ray_meta["p0_kpc"] = serde_json::json!(a);
                    ray_meta["p1_kpc"] = serde_json::json!(b);
                }
                payload["ray"] = ray_meta;
                payload["model"] = serde_json::json!(ion_model.id());
                payload["model_label"] = serde_json::json!(ion_model.label());
                payload["hi_model"] = serde_json::json!(hi_model_enum.canonical_name());
                payload["hi_source"] = serde_json::json!(hi_source);
                payload["cold_phase"] = serde_json::json!(cold_phase);
                payload["estimator"] = serde_json::to_value(&rc.estimator)?;
                payload["abundance_source"] = serde_json::json!(abundance_source);
                payload["salsa_compat"] = serde_json::json!(salsa_compat);
                if let Some(ref abs_list) = spice_absorbers {
                    payload["absorbers"] = serde_json::to_value(abs_list)?;
                }
                if let Some(ref list) = line_spectra {
                    payload["line_spectra"] = serde_json::to_value(list)?;
                }
                payload["engine"] = serde_json::json!({
                    "kind": "builtin",
                    "package": "halosight-cgs-core",
                    "label": "Built-in (HaloSight)",
                    "snapshot": snap.meta.name,
                });
                if let Some((path, (bytes, fmt))) = exported_spectrum {
                    payload["exported"] = serde_json::json!({
                        "path": path.display().to_string(),
                        "bytes": bytes,
                        "format": fmt,
                        "ion": export_ion,
                    });
                }
                println!("{}", serde_json::to_string_pretty(&payload)?);
            } else {
                let log_nh = if rc.total_nh_cm2 > 0.0 {
                    format!("{:.2}", rc.total_nh_cm2.log10())
                } else {
                    "---".to_string()
                };
                println!(
                    "Snapshot: {} | Raycast: {:.2} ms | Cells: {} | log10(N_H) = {log_nh}",
                    snap.meta.name,
                    rc.elapsed_ms,
                    rc.samples.len(),
                );
                println!("Estimator: {} ({})", rc.estimator.id, rc.estimator.reason);
                println!("Star-forming gas: {cold_phase}");
                println!(
                    "{:<12} {:>10} {:>10} {:>10} {:>10} {:>8}",
                    "Ion", "log10(N)", "EW [mA]", "v_cen", "dv90", "FitComp"
                );
                for (sp, kin) in spectra.iter().zip(kinematics.iter()) {
                    let n_fit = sp
                        .voigt_fit
                        .as_ref()
                        .map(|f| f.components.len())
                        .unwrap_or(0);
                    println!(
                        "{:<12} {:>10} {:>10.1} {:>10.1} {:>10.1} {:>8}",
                        sp.label,
                        fmt_log_n(sp, "---", 2),
                        kin.ew_ma,
                        kin.v_centroid_kms,
                        kin.dv90_kms,
                        n_fit
                    );
                }
                for (sp, f) in spectra.iter().filter_map(|sp| sp.voigt_fit.as_ref().map(|f| (sp, f))) {
                    let Some(c) = &f.column else { continue };
                    let limit = c.log10_n_limit.map_or(String::new(), |v| format!(", at least {v:.2}"));
                    let gas = f.gas.filter(|g| g.disagrees).map_or(String::new(), |g| format!(" Gas {:.2}.", g.log10_n_gas));
                    if c.status != cgs_core::voigt_fit::fit_check::ColumnStatus::Measured || !gas.is_empty() {
                        println!("{}: fitted log10(N) {:.2}, {}{limit}.{gas} {}", sp.label, c.log10_n_fit, c.status.id().replace('_', " "), f.warnings.join(" "));
                    }
                }
                if let Some(ref list) = line_spectra {
                    println!(
                        "{:<14} {:>10} {:>10} {:<10} {:<12} {:<13}",
                        "Line", "log10(N)", "EW [mA]", "Model", "Density", "Abundance"
                    );
                    for l in list {
                        println!(
                            "{:<14} {:>10.2} {:>10.1} {:<10} {:<12} {:<13}",
                            l.line_id,
                            l.log10_n_cm2,
                            l.ew_angstrom * 1.0e3,
                            l.ion_model,
                            l.density_source,
                            l.abundance_source
                        );
                    }
                }
                if let Some(ref abs_list) = spice_absorbers {
                    let total_comp: usize = abs_list.len();
                    let compat_tag = if salsa_compat { ", salsa_compat=true" } else { "" };
                    println!(
                        "SPICE Absorbers: {total_comp} components across 16 ions (model={}{compat_tag})",
                        ion_model.id()
                    );
                }
                if let Some((path, (bytes, fmt))) = exported_spectrum {
                    println!(
                        "Wrote: {} ({bytes} bytes, {fmt}, ion={export_ion})",
                        path.display()
                    );
                }
            }
        }

        Commands::RadialStats {
            snapshot,
            demo_cells,
            ion,
            threshold,
            bins,
            rays_per_bin,
            length,
            model,
            latex,
            csv,
            json,
        } => {
            if !threshold.is_finite() {
                return Err(CliError::Usage(format!(
                    "--threshold must be finite, got {threshold}"
                )));
            }
            if !length.is_finite() || length <= 0.0 {
                return Err(CliError::Usage(format!(
                    "--length must be finite and > 0, got {length}"
                )));
            }
            let ion_model = parse_ionization_model(model.as_deref())?;
            let snap = load_snap(&snapshot, demo_cells)?;
            let default_max = (0.5 * snap.meta.view_extent_kpc()).clamp(50.0, 250.0);
            let edges = parse_radial_bins(&bins, default_max).map_err(CliError::Usage)?;
            let stats = run_radial_stats_on_snapshot_with_model(
                &snap,
                &ion,
                &edges,
                threshold,
                rays_per_bin,
                length,
                ion_model,
            )
            .map_err(CliError::Usage)?;

            let estimator = EstimatorRecord::select(RayEstimator::Auto, snap.meta.gas_kernel.as_ref(), false)
                .map_err(CliError::Runtime)?;
            // The CSV and LaTeX tables have no place for it.
            eprintln!("Estimator: {} ({})", estimator.id, estimator.reason);
            if latex {
                println!("{}", format_radial_ensemble_latex(&stats));
            } else if csv {
                print_with_single_trailing_newline(&format_radial_ensemble_csv(&stats));
            } else if json {
                let mut payload = serde_json::to_value(&stats)?;
                payload["estimator"] = serde_json::to_value(&estimator)?;
                println!("{}", serde_json::to_string_pretty(&payload)?);
            } else {
                println!(
                    "Halo: {} | Ion: {} | Threshold: log N >= {:.2} | Total Rays: {}",
                    stats.halo_name, stats.ion, stats.log_n_threshold, stats.total_rays
                );
                println!(
                    "{:<14} {:>6} {:>10} {:>18} {:>20}",
                    "b [kpc]", "N_rays", "Med logN", "IQR [p25, p75]", "f_c (68% Wilson)"
                );
                for bin in &stats.bins {
                    let range = format!("{:.0}-{:.0}", bin.b_min_kpc, bin.b_max_kpc);
                    if bin.n_rays == 0 {
                        println!("{:<14} {:>6} {:>10} {:>18} {:>20}", range, 0, "---", "---", "---");
                    } else {
                        let med = bin
                            .median_log_n
                            .map(|v| format!("{v:.2}"))
                            .unwrap_or_else(|| "---".to_string());
                        let q = |v: Option<f64>| v.map_or("---".to_string(), |x| format!("{x:.2}"));
                        let iqr = format!("[{}, {}]", q(bin.p25_log_n), q(bin.p75_log_n));
                        let fc = format!(
                            "{:.2} (+{:.2}/-{:.2})",
                            bin.covering_fraction,
                            (bin.fc_ci68_hi - bin.covering_fraction).max(0.0),
                            (bin.covering_fraction - bin.fc_ci68_lo).max(0.0)
                        );
                        println!(
                            "{:<14} {:>6} {:>10} {:>18} {:>20}",
                            range, bin.n_rays, med, iqr, fc
                        );
                    }
                }
            }
        }
        Commands::Grizli {
            preset,
            grism,
            z_true,
            z_min,
            z_max,
            pa,
            contam_strength,
            r_eff,
            flux_ha,
            flux_oiii,
            flux_oii,
            json,
            status,
        } => {
            use cgs_core::grizli_toolkit::{
                detect_local_grizli_bridge, grizli_presets, run_grizli_toolkit, GrizliGrism,
            };

            if status {
                let bridge = detect_local_grizli_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "grizli engine={} native={} python_bridge={} grizli={}",
                        bridge.native_engine,
                        bridge.native_available,
                        bridge.python_bridge_available,
                        bridge.grizli_version.as_deref().unwrap_or("none")
                    );
                }
                return Ok(());
            }

            let presets = grizli_presets();
            let mut req = presets
                .iter()
                .find(|p| p.id == preset)
                .map(|p| p.request.clone())
                .ok_or_else(|| {
                    let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                    CliError::Usage(format!(
                        "Unknown grizli preset '{preset}'. Valid presets: {}",
                        valid.join(", ")
                    ))
                })?;

            if let Some(ref s) = grism {
                req.grism = match s.trim().to_ascii_lowercase().as_str() {
                    "niriss_gr150r" => GrizliGrism::NirissGr150r,
                    "niriss_gr150c" => GrizliGrism::NirissGr150c,
                    "nircam_wfss_f356w" => GrizliGrism::NircamWfssF356w,
                    "nircam_wfss_f444w" => GrizliGrism::NircamWfssF444w,
                    "hst_wfc3_g102" => GrizliGrism::HstWfc3G102,
                    "hst_wfc3_g141" => GrizliGrism::HstWfc3G141,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --grism '{other}' (use niriss_gr150r, niriss_gr150c, nircam_wfss_f356w, nircam_wfss_f444w, hst_wfc3_g102, hst_wfc3_g141)"
                        )));
                    }
                };
            }
            if let Some(v) = z_true {
                req.z_true = v;
            }
            if let Some(v) = z_min {
                req.z_min = v;
            }
            if let Some(v) = z_max {
                req.z_max = v;
            }
            // A --z-true outside the preset's scan range recentres the scan, as the studio does.
            if z_min.is_none()
                && z_max.is_none()
                && (req.z_true < req.z_min || req.z_true > req.z_max)
            {
                req.z_min = (req.z_true - 1.2).max(0.1);
                req.z_max = req.z_true + 1.2;
            }
            if let Some(ref s) = pa {
                let mut parsed = Vec::new();
                for tok in s.split(',') {
                    let trimmed = tok.trim();
                    if !trimmed.is_empty() {
                        parsed.push(trimmed.parse::<f64>().map_err(|e| {
                            CliError::Usage(format!("Invalid --pa angle '{trimmed}': {e}"))
                        })?);
                    }
                }
                if !parsed.is_empty() {
                    req.position_angles_deg = parsed;
                }
            }
            if let Some(v) = contam_strength {
                req.contam_strength = v;
            }
            if let Some(v) = r_eff {
                req.r_eff_arcsec = v;
            }
            if let Some(v) = flux_ha {
                req.line_flux_ha_1e17 = v;
            }
            if let Some(v) = flux_oiii {
                req.line_flux_oiii_1e17 = v;
            }
            if let Some(v) = flux_oii {
                req.line_flux_oii_1e17 = v;
            }

            let res = run_grizli_toolkit(&req)
                .map_err(|e| classify_toolkit_error(None, e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                let zf = &res.redshift_fit;
                let z_text = if zf.n_lines_detected > 0 {
                    format!("z_MAP={:.4} (+{:.4}/-{:.4})", zf.z_map, zf.z_err_plus, zf.z_err_minus)
                } else {
                    "no line detected (S/N < 5)".to_string()
                };
                println!(
                    "grizli (synthetic forward model) {} preset={} z_true={:.4} {} dchi2={:.1} contam={:.1}%",
                    res.grism_label,
                    res.preset_id,
                    zf.z_true,
                    z_text,
                    zf.delta_chi2,
                    res.mean_contam_fraction * 100.0
                );
                println!(
                    "{:<12} {:>8} {:>10} {:>8} {:>8} {:>9} {:>10}",
                    "Line", "obs_um", "F_1e-17", "err", "S/N", "Re_line", "Re_ratio"
                );
                for lm in &res.line_maps {
                    println!(
                        "{:<12} {:>8.3} {:>10.2} {:>8.2} {:>8.1} {:>9.3} {:>10.2}",
                        lm.line_id,
                        lm.obs_wave_um,
                        lm.flux_recovered_1e17,
                        lm.flux_err_1e17,
                        lm.snr,
                        lm.r_eff_line_arcsec,
                        lm.r_eff_ratio
                    );
                }
            }
        }
        Commands::Galapy(args) => {
            let GalapyArgs {
                preset,
                sfh,
                age_gyr,
                tau_star_gyr,
                psi_max,
                redshift,
                tau_v_bc,
                tau_v_ism,
                t_dust_bc,
                t_dust_ism,
                f_pah,
                no_radio,
                status,
                python,
                json,
            } = *args;
            if status {
                let st = cgs_core::galapy_toolkit::detect_local_galapy_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!(
                        "Toolkit: {} | Native: {} ({}) | Python galapy: {} | Astropy: {}",
                        st.toolkit,
                        st.native_available,
                        st.native_engine,
                        st.python_galapy_available,
                        st.python_astropy_available
                    );
                    println!("Note: {}", st.probe_notes);
                }
            } else {
                let presets = cgs_core::galapy_toolkit::galapy_presets();
                let mut req = presets
                    .iter()
                    .find(|p| p.id == preset)
                    .map(|p| p.request.clone())
                    .ok_or_else(|| {
                        let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                        CliError::Usage(format!(
                            "Unknown GalaPy preset '{preset}'. Valid presets: {}",
                            valid.join(", ")
                        ))
                    })?;
                if let Some(sfh_s) = sfh {
                    req.sfh_kind = match sfh_s.trim().to_ascii_lowercase().as_str() {
                        "in_situ" | "insitu" => cgs_core::galapy_toolkit::GalapySfhKind::InSitu,
                        "delayed_exponential" | "delayedexp" | "delayed" => {
                            cgs_core::galapy_toolkit::GalapySfhKind::DelayedExponential
                        }
                        "log_normal" | "lognormal" => {
                            cgs_core::galapy_toolkit::GalapySfhKind::LogNormal
                        }
                        other => {
                            return Err(CliError::Usage(format!(
                                "unsupported --sfh '{other}' (expected in_situ, delayed_exponential, log_normal)"
                            )));
                        }
                    };
                }
                if let Some(v) = age_gyr {
                    req.age_gyr = v;
                }
                if let Some(v) = tau_star_gyr {
                    req.tau_star_gyr = v;
                }
                if let Some(v) = psi_max {
                    req.psi_max_msun_yr = v;
                }
                if let Some(v) = redshift {
                    req.redshift = v;
                }
                if let Some(v) = tau_v_bc {
                    req.tau_v_bc = v;
                }
                if let Some(v) = tau_v_ism {
                    req.tau_v_ism = v;
                }
                if let Some(v) = t_dust_bc {
                    req.t_dust_bc_k = v;
                }
                if let Some(v) = t_dust_ism {
                    req.t_dust_ism_k = v;
                }
                if let Some(v) = f_pah {
                    req.f_pah = v;
                }
                if no_radio {
                    req.include_radio = false;
                }

                let res = cgs_core::galapy_toolkit::run_galapy_toolkit(&req)
                    .map_err(|e| classify_toolkit_error(None, e))?;

                if json {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                } else if python {
                    print_with_single_trailing_newline(&res.run_galapy_py);
                } else {
                    let s = &res.summary;
                    println!(
                        "GalaPy SED [{}] | SFH: {} | z = {:.3} (D_L = {:.1} Mpc)",
                        res.preset_id, s.sfh_label, s.redshift, s.luminosity_distance_mpc
                    );
                    println!(
                        "  log10(M*/M_sun) = {:.2} | SFR_100 = {:.2} M_sun/yr | A_V = {:.2} mag | A_FUV = {:.2} mag",
                        s.log10_stellar_mass, s.sfr_100myr_msun_yr, s.a_v_eff_mag, s.a_fuv_eff_mag
                    );
                    println!(
                        "  L_abs = {:.3e} L_sun | L_IR = {:.3e} L_sun | Energy Balance = {:.6} | q_IR = {:.2}",
                        s.l_abs_total_lsun, s.l_ir_total_lsun, s.energy_balance_ratio, s.q_ir
                    );
                    println!(
                        "  {:12} {:10} {:>10} {:>12} {:>8} {:10}",
                        "Band", "Facility", "Lam [um]", "F_nu [mJy]", "AB mag", "Component"
                    );
                    for b in &res.photometry {
                        println!(
                            "  {:12} {:10} {:>10.3} {:>12.3e} {:>8.2} {:10}",
                            b.band,
                            b.facility,
                            b.lambda_eff_um,
                            b.fnu_mjy,
                            b.ab_mag,
                            b.dominant_component
                        );
                    }
                }
            }
        }
        Commands::Galax(args) => {
            use cgs_core::galax_toolkit::{detect_local_galax_bridge, run_galax_toolkit};

            if args.status {
                let bridge = detect_local_galax_bridge();
                if args.json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "galax native={} python_bridge={}",
                        bridge.native_available, bridge.python_available
                    );
                }
                return Ok(());
            }

            let req = build_galax_request_from_args(&args)?;

            let res = run_galax_toolkit(&req)
                .map_err(|e| classify_toolkit_error(Some("galax run failed"), e))?;
            if args.json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else if args.python {
                print_with_single_trailing_newline(&res.run_galax_py);
            } else {
                println!(
                    "galax ({}) | preset={} | integrator={:?} | steps={} | runtime={:.2} ms",
                    res.engine, res.preset_id, res.integrator, res.n_steps, res.runtime_ms
                );
                println!(
                    "r_peri={:.2} kpc | r_apo={:.2} kpc | e={:.3} | z_max={:.2} kpc | bound={}",
                    res.summary.r_peri_kpc,
                    res.summary.r_apo_kpc,
                    res.summary.eccentricity,
                    res.summary.z_max_kpc,
                    res.summary.is_bound
                );
                println!(
                    "max |dE/E0|={:.3e} | max |dLz/Lz0|={:.3e} | |dr/dM_vir|={:.3} kpc/1e12Msun | |dr/dR_s|={:.3}",
                    res.summary.max_rel_energy_drift,
                    res.summary.max_rel_lz_drift,
                    res.summary.final_dr_dmvir_kpc_per_1e12,
                    res.summary.final_dr_drs_kpc_per_kpc
                );
                if !res.stream_particles.is_empty() {
                    println!(
                        "stream={:?} | particles={} | span={:.2} kpc",
                        res.stream_method,
                        res.stream_particles.len(),
                        res.summary.stream_length_kpc
                    );
                }
            }
        }
        Commands::Halox {
            preset,
            omega_m,
            omega_b,
            h,
            sigma8,
            n_s,
            redshift,
            mdef,
            hmf_model,
            conc_model,
            n_mass_bins,
            json,
            status,
        } => {
            use cgs_core::halox_toolkit::{
                detect_local_halox_bridge, halox_presets, run_halox_toolkit, HaloxConcModel,
                HaloxHmfModel, HaloxMassDef,
            };

            if status {
                let bridge = detect_local_halox_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "halox engine={} native={} jax={} halox={} mode={}",
                        bridge.native_engine,
                        bridge.native_available,
                        bridge.jax_available,
                        bridge.halox_available,
                        bridge.recommended_mode
                    );
                }
                return Ok(());
            }

            let presets = halox_presets();
            let mut req = presets
                .iter()
                .find(|p| p.id == preset)
                .map(|p| p.params.clone())
                .ok_or_else(|| {
                    let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                    CliError::Usage(format!(
                        "Unknown halox preset '{preset}'. Valid presets: {}",
                        valid.join(", ")
                    ))
                })?;

            if let Some(v) = omega_m {
                req.omega_m = v;
            }
            if let Some(v) = omega_b {
                req.omega_b = v;
            }
            if let Some(v) = h {
                req.h = v;
            }
            if let Some(v) = sigma8 {
                req.sigma8 = v;
            }
            if let Some(v) = n_s {
                req.n_s = v;
            }
            if let Some(v) = redshift {
                req.redshift = v;
            }
            if let Some(ref s) = mdef {
                req.mdef = match s.trim().to_ascii_lowercase().as_str() {
                    "200m" => HaloxMassDef::M200m,
                    "200c" => HaloxMassDef::M200c,
                    "500c" => HaloxMassDef::M500c,
                    "vir" => HaloxMassDef::Vir,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --mdef '{other}' (use 200m, 200c, 500c, vir)"
                        )));
                    }
                };
            }
            if let Some(ref s) = hmf_model {
                req.hmf_model = match s.trim().to_ascii_lowercase().as_str() {
                    "tinker08" => HaloxHmfModel::Tinker08,
                    "tinker10" => HaloxHmfModel::Tinker10,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --hmf-model '{other}' (use tinker08, tinker10)"
                        )));
                    }
                };
            }
            if let Some(ref s) = conc_model {
                req.conc_model = match s.trim().to_ascii_lowercase().as_str() {
                    "diemer19" => HaloxConcModel::Diemer19,
                    "dutton14" => HaloxConcModel::Dutton14,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --conc-model '{other}' (use diemer19, dutton14)"
                        )));
                    }
                };
            }
            if let Some(n) = n_mass_bins {
                req.n_mass_bins = n;
            }

            let res = run_halox_toolkit(&req)
                .map_err(|e| classify_toolkit_error(None, e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!(
                    "halox ({}) preset={} z={:.2} Omega_m={:.4} sigma_8={:.4} S_8={:.4} D(z)={:.4}",
                    res.engine,
                    res.preset_id,
                    res.request.redshift,
                    res.request.omega_m,
                    res.request.sigma8,
                    res.summary.s8_parameter,
                    res.summary.growth_factor_d,
                );
                println!(
                    "{:<10} {:>12} {:>8} {:>8} {:>12} {:>12}",
                    "log10(M)", "dn/dlnM", "b(M,z)", "c(M,z)", "dlnHMF/ds8", "dlnHMF/dOm"
                );
                let step = (res.mass_points.len() / 12).max(1);
                for pt in res.mass_points.iter().step_by(step) {
                    println!(
                        "{:<10.2} {:>12.3e} {:>8.3} {:>8.3} {:>12.3} {:>12.3}",
                        pt.log10_mass,
                        pt.dn_dlnm_primary,
                        pt.bias_tinker10,
                        pt.c_primary,
                        pt.dln_hmf_dsigma8,
                        pt.dln_hmf_domega_m
                    );
                }
            }
        }
        Commands::Dsps {
            preset,
            redshift,
            lgm_halo,
            lgm_crit,
            lg_eps_ms,
            t_quench,
            dt_quench,
            lg_q_drop,
            lg_z_solar,
            a_v,
            dust_law,
            filter_suite,
            json,
            status,
        } => {
            use cgs_core::dsps_toolkit::{
                curated_dsps_presets, detect_local_dsps_bridge, run_dsps_toolkit,
                DspsToolkitRequest, DustLawKind, FilterSuiteKind,
            };

            if status {
                let bridge = detect_local_dsps_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "dsps engine={} native={} dsps={} diffstar={} jax={}",
                        bridge.native_engine,
                        bridge.native_available,
                        bridge.dsps_available,
                        bridge.diffstar_available,
                        bridge.jax_available
                    );
                }
                return Ok(());
            }

            let mut req = curated_dsps_presets()
                .into_iter()
                .find(|p| p.id == preset)
                .map(|p| p.request)
                .unwrap_or_else(|| DspsToolkitRequest {
                    preset_id: preset.clone(),
                    ..DspsToolkitRequest::default()
                });

            if let Some(v) = redshift {
                req.redshift = v;
            }
            if let Some(v) = lgm_halo {
                req.lgm_halo = v;
            }
            if let Some(v) = lgm_crit {
                req.lgm_crit = v;
            }
            if let Some(v) = lg_eps_ms {
                req.lg_eps_ms = v;
            }
            if let Some(v) = t_quench {
                req.t_quench_gyr = v;
            }
            if let Some(v) = dt_quench {
                req.dt_quench_gyr = v;
            }
            if let Some(v) = lg_q_drop {
                req.lg_q_drop = v;
            }
            if let Some(v) = lg_z_solar {
                req.lg_z_solar = v;
            }
            if let Some(v) = a_v {
                req.a_v = v;
            }
            if let Some(ref s) = dust_law {
                req.dust_law = match s.trim().to_ascii_lowercase().as_str() {
                    "calzetti" => DustLawKind::Calzetti,
                    "charlot_fall" => DustLawKind::CharlotFall,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --dust-law '{other}' (use calzetti, charlot_fall)"
                        )))
                    }
                };
            }
            if let Some(ref s) = filter_suite {
                req.filter_suite = match s.trim().to_ascii_lowercase().as_str() {
                    "all" => FilterSuiteKind::All,
                    "jwst" => FilterSuiteKind::Jwst,
                    "hst" => FilterSuiteKind::Hst,
                    "sdss" => FilterSuiteKind::Sdss,
                    "lsst" => FilterSuiteKind::Lsst,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --filter-suite '{other}' (use all, jwst, hst, sdss, lsst)"
                        )))
                    }
                };
            }

            let res = run_dsps_toolkit(&req)
                .map_err(|e| classify_toolkit_error(None, e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!(
                    "DSPS/Diffstar preset={} z={:.2} log10(M*)={:.2} SFR={:.2} M_sun/yr Dn4000={:.2} U-V={:.2} V-J={:.2} quenched={}",
                    res.preset_id,
                    res.redshift,
                    res.summary.log10_mstar_surviving,
                    res.summary.sfr_now_msun_yr,
                    res.summary.dn4000,
                    res.summary.u_minus_v_rest,
                    res.summary.v_minus_j_rest,
                    res.summary.is_quenched,
                );
                println!(
                    "{:<12} {:>8} {:>9} {:>9} {:>10} {:>10} {:>10}",
                    "Filter", "lam_eff", "M_AB", "m_AB", "dm/dlgMc", "dm/dtq", "dm/dAv"
                );
                for ph in &res.photometry {
                    println!(
                        "{:<12} {:>8.0} {:>9.2} {:>9.2} {:>10.3} {:>10.3} {:>10.3}",
                        ph.filter_id,
                        ph.wave_eff_a,
                        ph.rest_ab_mag,
                        ph.obs_ab_mag,
                        ph.dm_obs_dlgm_crit,
                        ph.dm_obs_dt_quench,
                        ph.dm_obs_da_v
                    );
                }
            }
        }
        Commands::Powderday {
            preset,
            suite,
            log10_mstar,
            sfr,
            metallicity,
            dtm,
            inclination,
            redshift,
            dust_law,
            firefly_snr,
            json,
            status,
        } => {
            use cgs_core::powderday_toolkit::{
                detect_local_powderday_bridge, powderday_presets, run_powderday_toolkit,
                DustExtinctionLaw, SnapshotSuite,
            };

            if status {
                let bridge = detect_local_powderday_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "powderday engine={} native={} powderday={} firefly={} fsps={} mode={}",
                        bridge.engine,
                        bridge.native_available,
                        bridge.powderday_available,
                        bridge.firefly_available,
                        bridge.fsps_available,
                        bridge.bridge_mode
                    );
                }
                return Ok(());
            }

            let presets = powderday_presets();
            let mut req = presets
                .iter()
                .find(|p| p.id == preset)
                .map(|p| p.request.clone())
                .ok_or_else(|| {
                    let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                    CliError::Usage(format!(
                        "Unknown powderday preset '{preset}'. Valid presets: {}",
                        valid.join(", ")
                    ))
                })?;

            if let Some(ref s) = suite {
                req.snapshot_suite = match s.trim().to_ascii_lowercase().as_str() {
                    "fire2" => SnapshotSuite::Fire2,
                    "illustris_tng" => SnapshotSuite::IllustrisTng,
                    "gizmo_simba" => SnapshotSuite::GizmoSimba,
                    "custom" => SnapshotSuite::Custom,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --suite '{other}' (use fire2, illustris_tng, gizmo_simba, custom)"
                        )));
                    }
                };
            }
            if let Some(v) = log10_mstar {
                req.log10_mstar_msun = v;
            }
            if let Some(v) = sfr {
                req.sfr_msun_yr = v;
            }
            if let Some(v) = metallicity {
                req.metallicity_z_solar = v;
            }
            if let Some(v) = dtm {
                req.dust_to_metals_ratio = v;
            }
            if let Some(v) = inclination {
                req.inclination_deg = v;
            }
            if let Some(v) = redshift {
                req.redshift = v;
            }
            if let Some(ref s) = dust_law {
                req.dust_law = match s.trim().to_ascii_lowercase().as_str() {
                    "draine_mw" => DustExtinctionLaw::DraineMw,
                    "calzetti" => DustExtinctionLaw::Calzetti,
                    "smc" => DustExtinctionLaw::Smc,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unsupported --dust-law '{other}' (use draine_mw, calzetti, smc)"
                        )));
                    }
                };
            }
            if let Some(v) = firefly_snr {
                req.firefly_snr = v;
            }

            let res = run_powderday_toolkit(&req)
                .map_err(|e| classify_toolkit_error(None, e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                println!(
                    "powderday/firefly preset={} suite={} z={:.2} i={:.1}deg A_V={:.2} T_dust(mass/lum)={:.1}/{:.1}K",
                    res.preset_id,
                    res.snapshot_suite,
                    res.redshift,
                    res.inclination_deg,
                    res.summary.a_v_mag,
                    res.summary.t_dust_mass_weighted_k,
                    res.summary.t_dust_lum_weighted_k,
                );
                println!(
                    "  log10(L_IR/L_sun)={:.2} IRX={:.2} Firefly Age(LW/MW)={:.2}/{:.2} Gyr [Z/H]={:+.2} E(B-V)={:.2} chi2_nu={:.2}",
                    res.summary.log10_l_ir_lsun,
                    res.summary.irx_log10_lir_lfuv,
                    res.firefly.light_weighted_age_gyr,
                    res.firefly.mass_weighted_age_gyr,
                    res.firefly.light_weighted_zh_dex,
                    res.firefly.ebv_mag,
                    res.firefly.reduced_chi2,
                );
            }
        }
        Commands::Msaexp {
            preset,
            grating,
            redshift,
            z_min,
            z_max,
            snr,
            dust_ebv,
            line_strength,
            lsf_scale,
            input,
            status,
            json,
        } => {
            if status {
                let bridge = cgs_core::msaexp_toolkit::detect_local_msaexp_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "msaexp native={} python_bridge={}",
                        bridge.native_available, bridge.python_bridge_available
                    );
                }
                return Ok(());
            }

            let mut req = cgs_core::msaexp_toolkit::msaexp_preset_request(&preset)
                .map_err(CliError::Usage)?;
            if let Some(ref g) = grating {
                req.grating = cgs_core::msaexp_toolkit::NirspecGrating::from_str_loose(g)
                    .ok_or_else(|| {
                        CliError::Usage(format!(
                            "Unknown NIRSpec grating '{g}'. Expected one of: prism_clear, g140m_f100lp, g235m_f170lp, g395m_f290lp"
                        ))
                    })?;
            }
            if let Some(v) = redshift {
                req.true_redshift = v;
            }
            if let Some(v) = z_min {
                req.z_min = v;
            }
            if let Some(v) = z_max {
                req.z_max = v;
            }
            if let Some(v) = snr {
                req.snr_continuum = v;
            }
            if let Some(v) = dust_ebv {
                req.dust_ebv = v;
            }
            if let Some(v) = line_strength {
                req.line_strength = v;
            }
            if let Some(v) = lsf_scale {
                req.lsf_scale = v;
            }
            if let Some(ref path) = input {
                let raw = std::fs::read(path).map_err(|e| {
                    CliError::Usage(format!(
                        "Failed to read msaexp input '{}': {e}",
                        path.display()
                    ))
                })?;
                let ext = path
                    .extension()
                    .and_then(|s| s.to_str())
                    .unwrap_or("")
                    .to_ascii_lowercase();
                let is_fits = raw.starts_with(b"SIMPLE  =")
                    || raw.starts_with(&[0x1f, 0x8b])
                    || matches!(ext.as_str(), "fits" | "fit" | "fts" | "gz");
                let (w, f, e) = if is_fits {
                    cgs_core::msaexp_toolkit::parse_jwst_fits_spectrum(&raw)
                        .map_err(|err| CliError::Usage(format!("FITS parse error: {err}")))?
                } else {
                    let text = std::str::from_utf8(&raw).map_err(|err| {
                        CliError::Usage(format!("Invalid UTF-8 in CSV spectrum: {err}"))
                    })?;
                    cgs_core::msaexp_toolkit::parse_jwst_csv_spectrum(text)
                        .map_err(|err| CliError::Usage(format!("CSV parse error: {err}")))?
                };
                req.preset_id = "custom".to_string();
                req.custom_wave_um = Some(w);
                req.custom_flux_ujy = Some(f);
                req.custom_err_ujy = Some(e);
            }
            let result = cgs_core::msaexp_toolkit::run_msaexp_toolkit(&req)
                .map_err(|e| classify_toolkit_error(Some("msaexp error"), e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&result)?);
            } else {
                println!(
                    "=== HaloSight msaexp JWST NIRSpec MSA ({}) ===",
                    result.grating_label
                );
                println!(
                    "z_spec = {:.4} +/- {:.4}  |  chi2_red = {:.2} (dof = {})  |  median R = {:.0}",
                    result.z_spec, result.z_err, result.reduced_chi2, result.dof, result.median_lsf_r
                );
                println!("z quality: {}. {}", result.z_quality, result.z_quality_note);
                for w in &result.warnings {
                    println!("warning: {w}");
                }
                if let (Some(ratio), Some(ebv)) = (result.balmer.ha_hb_ratio, result.balmer.ebv_mag) {
                    println!(
                        "Balmer decrement: H-alpha/H-beta = {:.2}  |  E(B-V) = {:.3} +/- {:.3} mag",
                        ratio,
                        ebv,
                        result.balmer.ebv_err_mag.unwrap_or(f64::NAN)
                    );
                }
                println!(
                    "{:<12} {:>9} {:>9} {:>12} {:>7} {:>9}",
                    "Line", "Rest(um)", "Obs(um)", "Flux(1e-18)", "SNR", "EW_r(A)"
                );
                for line in &result.lines {
                    if !line.in_coverage {
                        continue;
                    }
                    println!(
                        "{:<12} {:>9.4} {:>9.4} {:>12.2} {:>7.1} {:>9.1}",
                        line.label,
                        line.rest_wave_um,
                        line.obs_wave_um,
                        line.flux_1e18_cgs,
                        line.snr,
                        line.ew_rest_angstrom
                    );
                }
            }
        }
        Commands::Pyigm {
            preset,
            model,
            redshift,
            r_vir_kpc,
            log_nhi_threshold,
            population,
            status,
            json,
            python,
            upstream,
        } => {
            if status {
                let st = cgs_core::pyigm_toolkit::detect_local_pyigm_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!(
                        "HaloSight Dual-Engine pyigm Status: {} (bridge={})",
                        st.status_summary, st.python_bridge_available
                    );
                }
                return Ok(());
            }

            let presets = cgs_core::pyigm_toolkit::pyigm_presets();
            if !presets.iter().any(|p| p.id == preset) {
                let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                return Err(CliError::Usage(format!(
                    "Unknown pyigm preset '{preset}'. Valid presets: {}",
                    valid.join(", ")
                )));
            }
            let mut req = cgs_core::pyigm_toolkit::pyigm_preset_request(&preset);
            if let Some(model_str) = model {
                req.cddf_model = match model_str.trim().to_ascii_lowercase().as_str() {
                    "prochaska2014" | "p14" => cgs_core::pyigm_toolkit::CddfModel::Prochaska2014,
                    "inoue2014" | "i14" => cgs_core::pyigm_toolkit::CddfModel::Inoue2014,
                    "double_power_law" | "dpl" => {
                        cgs_core::pyigm_toolkit::CddfModel::DoublePowerLaw
                    }
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unknown --model '{other}' (expected prochaska2014, inoue2014, or double_power_law)"
                        )));
                    }
                };
            }
            if let Some(z) = redshift {
                req.redshift = z;
            }
            if let Some(rvir) = r_vir_kpc {
                req.r_vir_kpc = rvir;
            }
            if let Some(nth) = log_nhi_threshold {
                req.log_nhi_threshold = nth;
            }
            if let Some(pop_str) = population {
                req.galaxy_population = match pop_str.trim().to_ascii_lowercase().as_str() {
                    "star_forming" | "sf" => {
                        cgs_core::pyigm_toolkit::GalaxyPopulation::StarForming
                    }
                    "quiescent" | "q" => cgs_core::pyigm_toolkit::GalaxyPopulation::Quiescent,
                    "all" => cgs_core::pyigm_toolkit::GalaxyPopulation::All,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unknown --population '{other}' (expected star_forming, quiescent, or all)"
                        )));
                    }
                };
            }
            let mut res = cgs_core::pyigm_toolkit::run_pyigm_toolkit(&req)
                .map_err(|e| classify_toolkit_error(None, e))?;
            if upstream {
                if let Some(worker_val) = try_run_pyigm_upstream_cli(&req) {
                    let ver = worker_val
                        .get("version")
                        .and_then(|v| v.as_str())
                        .unwrap_or("installed");
                    if let Some(s) = worker_val.get("summary").and_then(|v| {
                        serde_json::from_value::<cgs_core::pyigm_toolkit::PyigmSummary>(v.clone())
                            .ok()
                    }) {
                        res.summary = s;
                    }
                    if let Some(c) = worker_val.get("cddf_curve").and_then(|v| {
                        serde_json::from_value::<Vec<cgs_core::pyigm_toolkit::CddfPoint>>(v.clone())
                            .ok()
                    }) {
                        if !c.is_empty() {
                            res.cddf_curve = c;
                        }
                    }
                    if let Some(inc) = worker_val.get("incidence_curve").and_then(|v| {
                        serde_json::from_value::<Vec<cgs_core::pyigm_toolkit::IncidenceZPoint>>(
                            v.clone(),
                        )
                        .ok()
                    }) {
                        if !inc.is_empty() {
                            res.incidence_curve = inc;
                        }
                    }
                    if let Some(cgm) = worker_val.get("cgm_profile").and_then(|v| {
                        serde_json::from_value::<Vec<cgs_core::pyigm_toolkit::CgmCoveringPoint>>(
                            v.clone(),
                        )
                        .ok()
                    }) {
                        if !cgm.is_empty() {
                            res.cgm_profile = cgm;
                        }
                    }
                    res.engine_used = format!("upstream_pyigm ({ver})");
                } else {
                    eprintln!(
                        "Note: upstream pyigm not available in managed/local Python env; using Analytical Preview."
                    );
                }
            }
            if python {
                print_with_single_trailing_newline(&res.run_pyigm_py);
            } else if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else {
                let s = &res.summary;
                println!(
                    "HaloSight pyigm [{}] | Preset: {} | z = {:.2} | dX/dz = {:.3}",
                    res.engine_used, res.preset_id, s.redshift, s.dx_dz
                );
                println!(
                    "  Incidence l(z): pLLS = {:.3} | LLS = {:.3} | DLA = {:.4} | Omega_HI = {:.3}e-3",
                    s.l_z_plls, s.l_z_lls, s.l_z_dla, s.omega_hi_1e3
                );
                println!(
                    "  Mean Free Path: Worseck+14 = {:.1} pMpc | CDDF-integrated = {:.1} pMpc",
                    s.lambda_mfp_w14_pmpc, s.lambda_mfp_cddf_pmpc
                );
                println!(
                    "  CGM Covering: f_c(0.5 R_vir) = {:.3} | f_c(1.0 R_vir) = {:.3} | R_50/R_vir = {:.2}",
                    s.cgm_fc_at_0p5_rvir, s.cgm_fc_at_1p0_rvir, s.cgm_r50_rvir
                );
            }
        }
        Commands::Pianistpy {
            preset,
            profile,
            mass_msun,
            r_s_kpc,
            dehnen_gamma,
            anisotropy,
            r_a_kpc,
            beta_0,
            r_t_kpc,
            no_smooth_truncation,
            n_radial,
            n_particles,
            seed,
            status,
            json,
        } => {
            use cgs_core::pianistpy_toolkit::{
                detect_local_pianistpy_bridge, run_pianistpy_toolkit,
            };

            if status {
                let bridge = detect_local_pianistpy_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "PIANISTpy native={} python_bridge={}",
                        bridge.native_available, bridge.pianistpy_available
                    );
                }
                return Ok(());
            }

            let req = build_pianistpy_request(
                preset.as_deref(),
                profile.as_deref(),
                mass_msun,
                r_s_kpc,
                dehnen_gamma,
                anisotropy.as_deref(),
                r_a_kpc,
                beta_0,
                r_t_kpc,
                no_smooth_truncation,
                n_radial,
                n_particles,
                seed,
            )?;

            let result = run_pianistpy_toolkit(&req)
                .map_err(|e| classify_toolkit_error(Some("pianistpy"), e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&result)?);
            } else {
                println!(
                    "PIANISTpy Equilibrium Halo | Profile: {} | Anisotropy: {} | N = {} (seed {})",
                    result.profile.display_name(),
                    result.anisotropy.display_name(),
                    result.n_particles,
                    result.seed
                );
                println!(
                    "  M_tot = {:.3e} M_sun | r_s = {:.3} kpc | r_t = {:.3} kpc | r_half = {:.3} kpc",
                    result.virial.total_mass_msun,
                    result.r_s_kpc,
                    result.r_t_kpc,
                    result.virial.r_half_kpc
                );
                println!(
                    "  V_max = {:.2} km/s @ {:.2} kpc | 2T/|W| = {:.4} (dev {:.2}%) | Bound = {:.1}%",
                    result.virial.v_max_kms,
                    result.virial.r_vmax_kpc,
                    result.virial.virial_ratio_2t_over_w,
                    result.virial.virial_deviation_pct,
                    result.virial.bound_fraction * 100.0
                );
                println!(
                    "  Global beta_emp = {:+.3} | sigma_1D = {:.2} km/s | DF f(Q) >= 0: {} ({:.0}%)",
                    result.virial.empirical_beta_global,
                    result.virial.empirical_sigma_1d_kms,
                    if result.virial.df_non_negative { "YES" } else { "PARTIAL" },
                    result.virial.df_positive_fraction * 100.0
                );
            }
        }
        Commands::Agama {
            preset,
            df_kind,
            bulge_mass_msun,
            bulge_scale_kpc,
            disk_mass_msun,
            disk_scale_r_kpc,
            disk_scale_z_kpc,
            halo_mass_msun,
            halo_scale_kpc,
            sigma_r0_kms,
            sigma_z0_kms,
            n_iterations,
            n_radial,
            n_particles,
            seed,
            status,
            python,
            json,
        } => {
            use cgs_core::agama_toolkit::{
                agama_presets, detect_local_agama_bridge, run_agama_toolkit, AgamaDfKind,
                AgamaToolkitRequest,
            };

            if status {
                let bridge = detect_local_agama_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "Agama Bridge | Native Rust: ready | Python agama: {}",
                        bridge
                            .agama_version
                            .as_deref()
                            .unwrap_or("not installed (Rust fallback active)")
                    );
                }
            } else {
                let req = if let Some(preset_id) = preset {
                    let presets = agama_presets();
                    let mut found = presets
                        .iter()
                        .find(|p| p.id == preset_id)
                        .map(|p| p.request.clone())
                        .ok_or_else(|| {
                            let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                            CliError::Usage(format!(
                                "Unknown Agama preset '{preset_id}'. Valid presets: {}",
                                valid.join(", ")
                            ))
                        })?;
                    found.n_iterations = n_iterations;
                    found.n_radial = n_radial;
                    found.n_particles = n_particles;
                    found.seed = seed;
                    found
                } else {
                    let df = match df_kind.trim().to_ascii_lowercase().as_str() {
                        "quasi_isothermal" | "qiso" | "quasiisothermal" => {
                            AgamaDfKind::QuasiIsothermal
                        }
                        "double_power_law" | "dpl" | "doublepowerlaw" => {
                            AgamaDfKind::DoublePowerLaw
                        }
                        other => {
                            return Err(CliError::Usage(format!(
                                "Invalid --df-kind '{other}': expected quasi_isothermal or double_power_law"
                            )));
                        }
                    };
                    AgamaToolkitRequest {
                        preset_id: "custom".to_string(),
                        df_kind: df,
                        bulge_mass_msun,
                        bulge_scale_kpc,
                        disk_mass_msun,
                        disk_scale_r_kpc,
                        disk_scale_z_kpc,
                        halo_mass_msun,
                        halo_scale_kpc,
                        sigma_r0_kms,
                        sigma_z0_kms,
                        n_iterations,
                        n_radial,
                        n_particles,
                        seed,
                        ..Default::default()
                    }
                };

                let result = run_agama_toolkit(&req)
                    .map_err(|e| classify_toolkit_error(Some("agama"), e))?;
                if python {
                    print_with_single_trailing_newline(&result.run_agama_py);
                } else if json {
                    println!("{}", serde_json::to_string_pretty(&result)?);
                } else {
                    println!(
                        "Agama Self-Consistent Galaxy | DF: {} | Iterations: {} | N = {} (seed {})",
                        result.df_kind.display_name(),
                        result.n_iterations,
                        result.n_particles,
                        result.seed
                    );
                    println!(
                        "  v_circ(8.2 kpc) = {:.2} km/s | V_max = {:.2} km/s @ {:.2} kpc | Delta(R0) = {:.2} kpc",
                        result.summary.v_circ_solar_kms,
                        result.summary.v_max_kms,
                        result.summary.r_vmax_kpc,
                        result.summary.staeckel_delta_solar_kpc
                    );
                    println!(
                        "  sigma(R, phi, z) @ R0 = ({:.1}, {:.1}, {:.1}) km/s | 2T/|W| = {:.3}",
                        result.summary.sigma_r_solar_kms,
                        result.summary.sigma_phi_solar_kms,
                        result.summary.sigma_z_solar_kms,
                        result.summary.virial_ratio_2t_over_w
                    );
                    println!(
                        "  Median Actions (J_r, J_z, J_phi) = ({:.1}, {:.1}, {:.1}) kpc km/s | <e> = {:.3}",
                        result.summary.median_j_r_kpc_kms,
                        result.summary.median_j_z_kpc_kms,
                        result.summary.median_j_phi_kpc_kms,
                        result.summary.mean_eccentricity
                    );
                }
            }
        }
        Commands::Linetools(args) => {
            let LinetoolsArgs {
                preset,
                z_abs,
                transitions,
                v_window,
                v_int_min,
                v_int_max,
                resolving_power,
                snr,
                catalog_query,
                status,
                python,
                json,
            } = *args;
            if status {
                let st = cgs_core::linetools_toolkit::detect_local_linetools_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!(
                        "Toolkit: {} | Native: {} ({}) | Python bridge: {}",
                        st.toolkit_id,
                        st.native_available,
                        st.native_engine,
                        st.python_bridge_available
                    );
                    println!("Note: {}", st.probe_note);
                }
            } else {
                let presets = cgs_core::linetools_toolkit::linetools_presets();
                let mut req = presets
                    .iter()
                    .find(|p| p.id == preset)
                    .map(|p| p.request.clone())
                    .ok_or_else(|| {
                        let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                        CliError::Usage(format!(
                            "Unknown linetools preset '{preset}'. Valid presets: {}",
                            valid.join(", ")
                        ))
                    })?;
                if let Some(z) = z_abs {
                    req.z_abs = z;
                }
                if let Some(t_csv) = transitions {
                    req.transitions = t_csv
                        .split(',')
                        .map(|s| s.trim().to_string())
                        .filter(|s| !s.is_empty())
                        .collect();
                }
                if let Some(vw) = v_window {
                    req.v_window_kms = vw;
                }
                if let Some(vmin) = v_int_min {
                    req.v_int_min_kms = vmin;
                }
                if let Some(vmax) = v_int_max {
                    req.v_int_max_kms = vmax;
                }
                if let Some(r) = resolving_power {
                    req.resolving_power = r;
                }
                if let Some(s) = snr {
                    req.snr = s;
                }
                req.catalog_query = catalog_query;

                let res = cgs_core::linetools_toolkit::run_linetools_toolkit(&req)
                    .map_err(|e| classify_toolkit_error(None, e))?;

                if json {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                } else if python {
                    print_with_single_trailing_newline(&res.run_linetools_py);
                } else {
                    println!(
                        "CGM AbsSystem: {} | z_abs = {:.5} | R = {:.0} | S/N = {:.1} | Window: [{:.0}, {:.0}] km/s",
                        res.abs_system.name,
                        res.z_abs,
                        res.resolving_power,
                        res.snr,
                        res.v_int_min_kms,
                        res.v_int_max_kms
                    );
                    println!(
                        "{:<12} {:>10} {:>10} {:>14} {:>14} {:>8} {:>12}",
                        "Transition", "lambda_0", "lambda_obs", "W_r [mA]", "log10(N_a)", "dv90", "Flag"
                    );
                    for a in &res.analyses {
                        let log_n_str = match a.flag.as_str() {
                            "saturated" => format!(">{:.2}", a.log_n_a),
                            "upper_limit" => format!("<{:.2}", a.log_n_a),
                            _ => format!("{:.2} +/- {:.2}", a.log_n_a, a.sigma_log_n_a),
                        };
                        println!(
                            "{:<12} {:>10.3} {:>10.3} {:>6.1} +/- {:<4.1} {:>14} {:>8.1} {:>12}",
                            a.transition.id,
                            a.transition.lambda_rest_a,
                            a.lambda_obs_center_a,
                            a.ew_rest_ma,
                            a.sigma_ew_rest_ma,
                            log_n_str,
                            a.dv90_kms,
                            a.flag
                        );
                    }
                }
            }
        }
        Commands::Rascas {
            preset,
            line,
            instrument,
            redshift,
            log_nhi,
            v_exp,
            tau_dust,
            status,
            python,
            cfg,
            json,
        } => {
            if status {
                let st = cgs_core::rascas_toolkit::detect_local_rascas_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!(
                        "Toolkit: {} | Native: {} ({}) | RASCAS bin: {} | COLT bin: {} | Python bridge: {}",
                        st.toolkit_id,
                        st.native_available,
                        st.native_engine,
                        st.rascas_binary_available,
                        st.colt_binary_available,
                        st.python_bridge_available
                    );
                    println!("Note: {}", st.probe_note);
                }
            } else {
                let presets = cgs_core::rascas_toolkit::rascas_presets();
                let mut req = presets
                    .iter()
                    .find(|p| p.id == preset)
                    .map(|p| p.request.clone())
                    .ok_or_else(|| {
                        let valid = presets
                            .iter()
                            .map(|p| p.id.as_str())
                            .collect::<Vec<_>>()
                            .join(", ");
                        CliError::Usage(format!(
                            "Unknown rascas preset '{preset}'. Valid presets: {valid}"
                        ))
                    })?;
                if let Some(l) = line {
                    req.line = match l.trim().to_ascii_lowercase().as_str() {
                        "lya" | "ly-alpha" | "hi" => cgs_core::rascas_toolkit::ResonantLine::Lya,
                        "mgii" | "mg2" => cgs_core::rascas_toolkit::ResonantLine::Mgii,
                        "civ" | "c4" => cgs_core::rascas_toolkit::ResonantLine::Civ,
                        other => {
                            return Err(CliError::Usage(format!(
                                "Unsupported --line '{other}' (expected lya, mgii, or civ)"
                            )))
                        }
                    };
                }
                if let Some(inst) = instrument {
                    req.instrument = match inst.trim().to_ascii_lowercase().as_str() {
                        "muse_wide" | "muse" => cgs_core::rascas_toolkit::IfuInstrument::MuseWide,
                        "muse_deep" | "mxdf" => cgs_core::rascas_toolkit::IfuInstrument::MuseDeep,
                        "kcwi_medium" | "kcwi" => {
                            cgs_core::rascas_toolkit::IfuInstrument::KcwiMedium
                        }
                        "kcwi_small" => cgs_core::rascas_toolkit::IfuInstrument::KcwiSmall,
                        other => {
                            return Err(CliError::Usage(format!(
                                "Unsupported --instrument '{other}' (expected muse_wide, muse_deep, kcwi_medium, or kcwi_small)"
                            )))
                        }
                    };
                }
                if let Some(z) = redshift {
                    req.redshift = z;
                }
                if let Some(nhi) = log_nhi {
                    req.log_nhi_cm2 = nhi;
                }
                if let Some(ve) = v_exp {
                    req.v_exp_kms = ve;
                }
                if let Some(td) = tau_dust {
                    req.tau_dust = td;
                }

                let res = cgs_core::rascas_toolkit::run_rascas_toolkit(&req)
                    .map_err(|e| classify_toolkit_error(None, e))?;

                if json {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                } else if python {
                    println!("{}", res.run_rascas_colt_py.trim_end());
                } else if cfg {
                    println!("{}", res.rascas_params_cfg.trim_end());
                } else {
                    println!(
                        "RASCAS/COLT Mock IFU: {} | {} | z = {:.3} (lambda_obs = {:.1} A) | Cube {}x{}x{}",
                        res.line_label,
                        res.instrument_label,
                        res.redshift,
                        res.cube_summary.lambda_obs_a,
                        res.cube_summary.nx,
                        res.cube_summary.ny,
                        res.cube_summary.nv
                    );
                    println!(
                        "f_esc = {:.4} | B/R = {:.3} | A_f = {:+.3} | dv_peak = {:.1} km/s | FWHM = {:.1} km/s | Regime: {}",
                        res.diagnostics.f_esc,
                        res.diagnostics.blue_red_flux_ratio,
                        res.diagnostics.red_asymmetry_af,
                        res.diagnostics.peak_separation_kms,
                        res.diagnostics.fwhm_kms,
                        res.diagnostics.kinematic_regime
                    );
                    println!(
                        "Peak SB = {:.3} x 1e-18 erg/s/cm^2/arcsec^2 | Total Flux = {:.3} x 1e-18 erg/s/cm^2 | R_50 = {:.2} kpc ({:.2}\")",
                        res.diagnostics.peak_sb_1e18,
                        res.diagnostics.total_observed_flux_1e18,
                        res.diagnostics.half_light_radius_kpc,
                        res.diagnostics.half_light_radius_arcsec
                    );
                }
            }
        }
        Commands::Smart(args) => {
            let SmartArgs {
                preset,
                z,
                walkers,
                steps,
                seed,
                status,
                python,
                json,
            } = *args;
            if status {
                let st = cgs_core::smart_toolkit::detect_local_smart_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!(
                        "Toolkit: {} | Native: {} ({}) | Python bridge: {}",
                        st.toolkit_id,
                        st.native_available,
                        st.native_engine,
                        st.python_bridge_available
                    );
                    println!("Note: {}", st.probe_note);
                }
            } else {
                let presets = cgs_core::smart_toolkit::smart_presets();
                let mut req = presets
                    .iter()
                    .find(|p| p.id == preset)
                    .map(|p| p.request.clone())
                    .ok_or_else(|| {
                        let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                        CliError::Usage(format!(
                            "unknown SMART preset '{preset}'. Valid presets: {}",
                            valid.join(", ")
                        ))
                    })?;
                if let Some(zv) = z {
                    req.redshift = zv;
                }
                if let Some(w) = walkers {
                    req.n_walkers = w;
                }
                if let Some(s) = steps {
                    req.n_steps = s;
                }
                if let Some(sd) = seed {
                    req.seed = sd;
                }
                let res = cgs_core::smart_toolkit::run_smart_toolkit(&req)
                    .map_err(|e| classify_toolkit_error(Some("SMART toolkit error"), e))?;
                if json {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                } else if python {
                    print_with_single_trailing_newline(&res.run_smart_py);
                } else {
                    println!(
                        "SMART RT-SED MCMC Fit | preset={} | z={:.4} | d_L={:.1} Mpc | chi2_red={:.2} (dof={}) | acc={:.1}%",
                        res.preset_id,
                        res.redshift,
                        res.diagnostics.luminosity_distance_mpc,
                        res.diagnostics.reduced_chi2,
                        res.diagnostics.dof,
                        res.diagnostics.acceptance_rate * 100.0
                    );
                    println!(
                        "{:<18} {:>10} {:>10} {:>10} {:>10} {:>10}",
                        "Parameter", "Best-Fit", "P16", "Median", "P84", "Unit"
                    );
                    for p in &res.posteriors {
                        println!(
                            "{:<18} {:>10.3} {:>10.3} {:>10.3} {:>10.3} {:>10}",
                            p.name, p.best_fit, p.p16, p.p50, p.p84, p.unit
                        );
                    }
                }
            }
        }
        Commands::Voigtfit(args) => {
            let VoigtfitArgs {
                preset,
                z_sys,
                resolving_power,
                snr,
                no_fit,
                status,
                latex,
                csv,
                python,
                json,
            } = *args;
            if status {
                let bridge = cgs_core::voigtfit_toolkit::detect_local_voigtfit_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&bridge)?);
                } else {
                    println!(
                        "VoigtFit native={} python_bridge={}",
                        bridge.native_available, bridge.python_voigtfit_available
                    );
                }
                return Ok(());
            }

            const VALID_VOIGTFIT_PRESETS: &[&str] =
                &["dla_z25", "sub_dla_z18", "cgm_civ_siiv", "mgii_outflow"];
            if !VALID_VOIGTFIT_PRESETS.contains(&preset.as_str()) {
                return Err(CliError::Usage(format!(
                    "Unknown VoigtFit preset '{preset}'. Valid presets: {}",
                    VALID_VOIGTFIT_PRESETS.join(", ")
                )));
            }
            let mut req = cgs_core::voigtfit_toolkit::preset_request(&preset);
            if let Some(z) = z_sys {
                req.z_sys = z;
            }
            if let Some(r) = resolving_power {
                req.resolving_power = r;
            }
            if let Some(s) = snr {
                req.snr = s;
            }
            if no_fit {
                req.run_lm_fit = false;
            }
            let result = cgs_core::voigtfit_toolkit::run_voigtfit_toolkit(&req)
                .map_err(|e| classify_toolkit_error(None, e))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&result)?);
            } else if latex {
                print_with_single_trailing_newline(&result.latex_table);
            } else if csv {
                print_with_single_trailing_newline(&result.csv_table);
            } else if python {
                print_with_single_trailing_newline(&result.run_voigtfit_py);
            } else {
                println!(
                    "VoigtFit ({})  z_sys={:.5}  R={:.0}  class={}  chi2_nu={:.3} (dof={})",
                    result.preset_id,
                    result.z_sys,
                    result.resolving_power,
                    result.summary.absorber_class,
                    result.summary.reduced_chi2,
                    result.summary.dof
                );
                println!(
                    "{:<4} {:>10} {:>8} {:>8} {:<6} {:>9} {:>9} {:>11}",
                    "Comp", "v [km/s]", "log T", "b_turb", "Ion", "b_th", "b_tot", "log N"
                );
                for c in &result.components {
                    for ion in &c.ions {
                        println!(
                            "{:<4} {:>+10.2} {:>8.2} {:>8.2} {:<6} {:>9.2} {:>9.2} {:>7.2}±{:.2}",
                            c.index + 1,
                            c.v_kms,
                            c.log_t_k,
                            c.b_turb_kms,
                            ion.ion,
                            ion.b_thermal_kms,
                            ion.b_total_kms,
                            ion.log_n,
                            ion.log_n_err,
                        );
                    }
                }
            }
        }
        Commands::Thor(args) => {
            let ThorArgs {
                preset,
                line,
                log_n,
                v_exp,
                tau_dust,
                cells,
                photons,
                no_core_skipping,
                seed,
                status,
                python,
                json,
            } = *args;
            if status {
                let st = cgs_core::thor_toolkit::detect_local_thor_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!(
                        "Toolkit: {} | Native: {} ({}) | THOR binary: {} | Python bridge: {}",
                        st.toolkit_id,
                        st.native_available,
                        st.native_engine,
                        st.thor_binary_available,
                        st.python_bridge_available
                    );
                    println!("Note: {}", st.probe_note);
                }
            } else {
                let presets = cgs_core::thor_toolkit::thor_presets();
                let mut req = presets
                    .iter()
                    .find(|p| p.id == preset)
                    .map(|p| p.request.clone())
                    .ok_or_else(|| {
                        let valid: Vec<&str> = presets.iter().map(|p| p.id.as_str()).collect();
                        CliError::Usage(format!(
                            "Unknown THOR preset '{preset}'. Valid presets: {}",
                            valid.join(", ")
                        ))
                    })?;
                if let Some(l) = line {
                    req.line = match l.trim().to_ascii_lowercase().as_str() {
                        "lya" | "ly-a" | "lyalpha" => cgs_core::thor_toolkit::ThorResonantLine::Lya,
                        "mgii" | "mg2" => cgs_core::thor_toolkit::ThorResonantLine::Mgii,
                        "civ" | "c4" => cgs_core::thor_toolkit::ThorResonantLine::Civ,
                        other => {
                            return Err(CliError::Usage(format!(
                                "Unsupported THOR resonant line '{other}' (expected lya, mgii, or civ)"
                            )));
                        }
                    };
                }
                if let Some(v) = log_n {
                    req.log10_column_density_cm2 = v;
                }
                if let Some(v) = v_exp {
                    req.v_exp_kms = v;
                }
                if let Some(v) = tau_dust {
                    req.tau_dust = v;
                }
                if let Some(c) = cells {
                    req.n_voronoi_cells = c;
                }
                if let Some(p) = photons {
                    req.n_photons = p;
                }
                if no_core_skipping {
                    req.core_skipping = false;
                }
                if let Some(s) = seed {
                    req.seed = s;
                }

                let res = cgs_core::thor_toolkit::run_thor_toolkit(&req)
                    .map_err(|e| classify_toolkit_error(Some("THOR MCRT error"), e))?;
                if json {
                    println!("{}", serde_json::to_string_pretty(&res)?);
                } else if python {
                    print_with_single_trailing_newline(&res.run_thor_py);
                } else {
                    let d = &res.diagnostics;
                    println!(
                        "THOR Voronoi MCRT | Preset: {} | Line: {} | Photons: {} | Voronoi cells: {}",
                        res.preset_id,
                        res.line_display_name,
                        d.photons_launched,
                        res.request.n_voronoi_cells
                    );
                    println!(
                        "f_esc = {:.3} | f_dust = {:.3} | <N_scat> = {:.2} | Core-skipping speedup = {:.1}x (x_crit = {:.2})",
                        d.f_esc,
                        d.f_dust_absorbed,
                        d.mean_scatterings,
                        d.core_skipping_speedup,
                        d.x_crit_used
                    );
                    println!(
                        "Blue peak = {:+.1} km/s | Red peak = {:+.1} km/s | Sep = {:.1} km/s | Asymmetry = {:+.3} | SB scale = {:.1} kpc",
                        d.blue_peak_v_kms,
                        d.red_peak_v_kms,
                        d.peak_separation_kms,
                        d.asymmetry_index,
                        d.sb_scale_length_kpc
                    );
                }
            }
        }
        Commands::Rbcodes(args) => {
            let RbcodesArgs {
                preset,
                instrument,
                basis,
                order,
                vmin,
                vmax,
                snr,
                z_abs,
                status,
                python,
                json,
            } = *args;
            if status {
                let st = cgs_core::rbcodes_toolkit::detect_local_rbcodes_bridge();
                if json {
                    println!("{}", serde_json::to_string_pretty(&st)?);
                } else {
                    println!("Dual-Engine rbcodes Status");
                    println!("  Native Engine : {}", st.native_engine_label);
                    println!(
                        "  Python Bridge : {}",
                        if st.python_bridge_available {
                            st.rbcodes_version
                                .as_deref()
                                .unwrap_or("installed")
                        } else {
                            "not installed (using native Rust fallback)"
                        }
                    );
                    println!("  Install Cmd   : {}", st.install_command);
                }
                return Ok(());
            }

            const VALID_RBCODES_PRESETS: &[&str] = &[
                "cos_ovi_cgm",
                "hires_mgii_outflow",
                "uves_civ_highz",
                "muse_mgii_downbarrel",
                "jwst_hi_lya_highz",
            ];
            if !VALID_RBCODES_PRESETS.contains(&preset.as_str()) {
                return Err(CliError::Usage(format!(
                    "Unknown rbcodes preset '{preset}'. Valid presets: {}",
                    VALID_RBCODES_PRESETS.join(", ")
                )));
            }
            let mut req = cgs_core::rbcodes_toolkit::RbcodesToolkitRequest::from_preset(&preset);
            if let Some(inst_raw) = instrument {
                req.instrument = match inst_raw.trim().to_ascii_lowercase().as_str() {
                    "cos" => cgs_core::rbcodes_toolkit::InstrumentPreset::Cos,
                    "hires" => cgs_core::rbcodes_toolkit::InstrumentPreset::Hires,
                    "uves" => cgs_core::rbcodes_toolkit::InstrumentPreset::Uves,
                    "muse" => cgs_core::rbcodes_toolkit::InstrumentPreset::Muse,
                    "jwst" => cgs_core::rbcodes_toolkit::InstrumentPreset::Jwst,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unknown --instrument '{other}' (expected cos, hires, uves, muse, jwst)"
                        )));
                    }
                };
            }
            if let Some(basis_raw) = basis {
                req.continuum_basis = match basis_raw.trim().to_ascii_lowercase().as_str() {
                    "legendre" => cgs_core::rbcodes_toolkit::ContinuumBasis::Legendre,
                    "chebyshev" => cgs_core::rbcodes_toolkit::ContinuumBasis::Chebyshev,
                    other => {
                        return Err(CliError::Usage(format!(
                            "Unknown --basis '{other}' (expected legendre or chebyshev)"
                        )));
                    }
                };
            }
            if let Some(o) = order {
                req.poly_order = o;
            }
            if let Some(v0) = vmin {
                req.v_min_kms = v0;
            }
            if let Some(v1) = vmax {
                req.v_max_kms = v1;
            }
            if let Some(s) = snr {
                req.snr = s;
            }
            if let Some(z) = z_abs {
                req.z_abs = z;
            }

            let res = cgs_core::rbcodes_toolkit::run_rbcodes_toolkit(&req)
                .map_err(|e| classify_toolkit_error(Some("rbcodes analysis failed"), e))?;

            if json {
                println!("{}", serde_json::to_string_pretty(&res)?);
            } else if python {
                print_with_single_trailing_newline(&res.run_rbcodes_py);
            } else {
                let m = &res.measurements;
                println!("=== Dual-Engine rbcodes CGM Spectroscopy ===");
                println!(
                    "Preset     : {} | Instrument: {} (R = {:.0})",
                    res.preset_id, res.instrument.name, res.instrument.resolving_power
                );
                println!(
                    "Transition : {} (lambda_0 = {:.4} A, f = {:.5}, z_abs = {:.5})",
                    res.transition_name, res.rest_wavelength_a, res.f_osc, res.z_abs
                );
                println!(
                    "Continuum  : {:?} order {} (RMS = {:.4}, chi2_red = {:.2}, clipped = {})",
                    res.continuum.basis,
                    res.continuum.poly_order,
                    res.continuum.continuum_rms,
                    res.continuum.continuum_chi2_red,
                    res.continuum.n_clipped_pixels
                );
                println!(
                    "Window     : [{:+.1}, {:+.1}] km/s ({} px) | S/N = {:.1}",
                    m.v_min_kms, m.v_max_kms, m.n_window_pixels, m.measured_snr
                );
                println!(
                    "W_r        : {:.1} +/- {:.1} mA (SNR = {:.1}, 3-sigma = {:.1} mA)",
                    m.ew_rest_ma, m.ew_rest_err_ma, m.ew_snr, m.ew_rest_3sigma_ma
                );
                println!(
                    "log10 N    : {:.2} +/- {:.2} cm^-2 (AODM{})",
                    m.log_n_aodm,
                    m.log_n_aodm_err,
                    if m.is_saturated { ", saturated lower limit" } else { "" }
                );
                println!(
                    "Kinematics : v_cent = {:+.1} +/- {:.1} km/s | v_90 = {:.1} km/s (v05={:+.1}, v50={:+.1}, v95={:+.1})",
                    m.v_centroid_kms, m.v_centroid_err_kms, m.v_90_kms, m.v_05_kms, m.v_50_kms, m.v_95_kms
                );
            }
        }
        Commands::Toolkit(args) => {
            let ToolkitArgs {
                slug,
                status,
                refresh,
                upstream,
                payload,
                url,
                token,
                timeout_ms,
                json,
            } = *args;
            let norm = slug.trim().to_ascii_lowercase();
            if norm == "list" {
                if json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "count": CANONICAL_TOOLKIT_SLUGS.len(),
                            "toolkits": CANONICAL_TOOLKIT_SLUGS,
                            "upstream_toolkits": UPSTREAM_TOOLKIT_SLUGS,
                        }))?
                    );
                } else {
                    println!(
                        "Mounted Dual-Engine Toolkits ({}):",
                        CANONICAL_TOOLKIT_SLUGS.len()
                    );
                    for s in CANONICAL_TOOLKIT_SLUGS {
                        println!("  {s}");
                    }
                }
                return Ok(());
            }
            if !CANONICAL_TOOLKIT_SLUGS.contains(&norm.as_str()) {
                return Err(CliError::Usage(format!(
                    "Unknown toolkit slug '{slug}'. Expected one of: {}",
                    CANONICAL_TOOLKIT_SLUGS.join(", ")
                )));
            }
            if upstream && !UPSTREAM_TOOLKIT_SLUGS.contains(&norm.as_str()) {
                return Err(CliError::Usage(format!(
                    "Toolkit '{norm}' does not expose a dedicated /upstream route. Toolkits with --upstream support: {}",
                    UPSTREAM_TOOLKIT_SLUGS.join(", ")
                )));
            }
            let req_body = if status {
                None
            } else {
                let parsed = parse_toolkit_payload(payload.as_deref())?;
                if !upstream {
                    validate_toolkit_payload_keys(&norm, &parsed)?;
                }
                Some(parsed)
            };
            let (method, uri) = if status {
                (reqwest::Method::GET, build_toolkit_status_uri(&norm, refresh))
            } else if upstream {
                (
                    reqwest::Method::POST,
                    format!("/api/toolkits/{norm}/upstream"),
                )
            } else {
                (reqwest::Method::POST, format!("/api/toolkits/{norm}/run"))
            };
            let (code, mut body, latency_ms, cache_status, remote_meta) =
                if let Some(ref raw_url) = url {
                    let remote = invoke_remote_api_json(
                        raw_url,
                        method,
                        &uri,
                        token.as_deref(),
                        timeout_ms,
                        req_body.as_ref(),
                        &format!("Toolkit '{norm}'"),
                    )
                    .await?;
                    (
                        remote.status_code,
                        remote.body.clone(),
                        remote.latency_ms,
                        remote.cache_status.clone(),
                        Some(remote),
                    )
                } else {
                    let state = local_app_state();
                    let t0 = Instant::now();
                    let (code, body) =
                        invoke_local_api_json(state, method.as_str(), &uri, req_body)
                            .await
                            .map_err(CliError::Runtime)?;
                    let latency_ms =
                        (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
                    (code, body, latency_ms, None, None)
                };
            if code >= 400 {
                let msg = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("Toolkit '{norm}' failed with HTTP {code}: {body}"));
                return Err(if code == 400 || code == 422 {
                    CliError::Usage(msg)
                } else {
                    CliError::Runtime(msg)
                });
            }
            if json {
                if let Some(ref remote) = remote_meta {
                    attach_remote_metadata(&mut body, remote);
                }
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let meta = format_cache_latency_suffix(latency_ms, cache_status.as_deref());
                println!("=== Dual-Engine Toolkit: {norm} (HTTP {code}, {meta}) ===");
                println!("{}", serde_json::to_string_pretty(&body)?);
            }
        }
        Commands::Maps(args) => {
            let req_body = build_maps_request_body(&args)?;
            let fits_2d_body = if args.fits_2d || args.ra_deg.is_some() || args.dec_deg.is_some() {
                Some(build_fits_2d_request_body(&args)?)
            } else {
                None
            };
            let snapshot_target = args.snapshot.clone().unwrap_or_default();
            let snap = load_snap(&snapshot_target, args.demo_cells)?;
            let state = local_app_state();
            let _ = state.load_snapshot_blocking(snap, snapshot_target.clone());
            let (code, mut body) =
                invoke_local_api_json(state.clone(), "POST", "/api/maps/render", Some(req_body.clone()))
                    .await
                    .map_err(CliError::Runtime)?;
            if code >= 400 {
                let msg = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("maps render failed with HTTP {code}: {body}"));
                return Err(if code == 400 || code == 422 {
                    CliError::Usage(msg)
                } else {
                    CliError::Runtime(msg)
                });
            }
            if let Some(obj) = body.as_object_mut() {
                obj.entry("engine".to_string()).or_insert_with(|| {
                    serde_json::json!({
                        "kind": "builtin",
                        "package": "halosight-cgs-core",
                        "label": "Built-in (HaloSight)",
                    })
                });
            }
            let written = if let Some(out_path) = args.out.as_deref() {
                let ext = out_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if ext == "fits" || ext == "fit" {
                    let (uri, payload, fmt_label) = if let Some(f2d) = fits_2d_body {
                        ("/api/export/fits-2d", f2d, "FITS 4.0 WCS (2D)")
                    } else {
                        ("/api/maps/fits", req_body, "FITS")
                    };
                    let (fcode, _, fbytes) =
                        invoke_local_api_bytes(state, "POST", uri, Some(payload))
                            .await
                            .map_err(CliError::Runtime)?;
                    if fcode >= 400 {
                        let msg = serde_json::from_slice::<serde_json::Value>(&fbytes)
                            .ok()
                            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
                            .unwrap_or_else(|| format!("{uri} failed with HTTP {fcode}"));
                        return Err(if fcode == 400 || fcode == 422 {
                            CliError::Usage(msg)
                        } else {
                            CliError::Runtime(msg)
                        });
                    }
                    std::fs::write(out_path, &fbytes).map_err(|e| {
                        CliError::Runtime(format!(
                            "Failed to write FITS map '{}': {e}",
                            out_path.display()
                        ))
                    })?;
                    Some((out_path, (fbytes.len(), fmt_label)))
                } else {
                    Some((out_path, write_maps_output(out_path, &body)?))
                }
            } else {
                None
            };
            if let Some((path, (bytes, fmt))) = written {
                if let Some(obj) = body.as_object_mut() {
                    obj.insert(
                        "exported".to_string(),
                        serde_json::json!({
                            "path": path.display().to_string(),
                            "bytes": bytes,
                            "format": fmt,
                        }),
                    );
                }
            }
            if args.json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                println!("{}", format_maps_summary(&body, &args, &snapshot_target));
                if let Some((path, (bytes, fmt))) = written {
                    println!("Wrote:   {} ({bytes} bytes, {fmt})", path.display());
                }
            }
        }
        Commands::Camels(args) => {
            let CamelsArgs {
                set_kind,
                omega_m,
                sigma_8,
                a_sn1,
                a_sn2,
                a_agn1,
                a_agn2,
                log10_m_halo,
                z,
                json,
            } = *args;
            let mut req_body = serde_json::json!({ "set_kind": set_kind });
            if let Some(v) = omega_m {
                req_body["omega_m"] = serde_json::json!(v);
            }
            if let Some(v) = sigma_8 {
                req_body["sigma_8"] = serde_json::json!(v);
            }
            if let Some(v) = a_sn1 {
                req_body["a_sn1"] = serde_json::json!(v);
            }
            if let Some(v) = a_sn2 {
                req_body["a_sn2"] = serde_json::json!(v);
            }
            if let Some(v) = a_agn1 {
                req_body["a_agn1"] = serde_json::json!(v);
            }
            if let Some(v) = a_agn2 {
                req_body["a_agn2"] = serde_json::json!(v);
            }
            if let Some(v) = log10_m_halo {
                req_body["log10_m_halo"] = serde_json::json!(v);
            }
            if let Some(v) = z {
                req_body["z"] = serde_json::json!(v);
            }
            let state = local_app_state();
            let (code, body) =
                invoke_local_api_json(state, "POST", "/api/camels/analyze", Some(req_body))
                    .await
                    .map_err(CliError::Runtime)?;
            if code >= 400 {
                let msg = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("camels analyze failed with HTTP {code}: {body}"));
                return Err(if code == 400 || code == 422 {
                    CliError::Usage(msg)
                } else {
                    CliError::Runtime(msg)
                });
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                println!(
                    "CAMELS Suite Analysis | set={} | suites={}",
                    set_kind,
                    body.get("suites")
                        .and_then(|v| v.as_array())
                        .map(|a| a.len())
                        .unwrap_or(0)
                );
            }
        }
        Commands::Voxelize(args) => {
            let VoxelizeArgs {
                snapshot,
                demo_cells,
                field,
                resolution,
                half_width_kpc,
                center,
                model,
                out,
                json,
            } = *args;
            if !half_width_kpc.is_finite() || half_width_kpc <= 0.0 {
                return Err(CliError::Usage(format!(
                    "--half-width-kpc must be finite and > 0, got {half_width_kpc}"
                )));
            }
            let ion_model = parse_ionization_model(model.as_deref())?;
            let vol_field = VolumeField::from_name(&field).ok_or_else(|| {
                CliError::Usage(format!(
                    "Unsupported --field '{field}' (expected e.g. nH, T, Z, vx, vy, vz, Pth, K, EM, tcool, Mach, Bmag, PlasmaBeta, ComptonY, Ksz, H2, SFR, an ion like HI/OVI/MgII/CIV, or SB_<line>)"
                ))
            })?;
            let explicit_center = match center.as_deref() {
                Some(raw) => Some(
                    parse_vec3(raw)
                        .map_err(|e| CliError::Usage(format!("Invalid --center: {e}")))?,
                ),
                None => None,
            };
            let snap = load_snap(&snapshot, demo_cells)?;
    cgs_server::api_helpers::need_field(&snap, vol_field).map_err(|e| CliError::Usage(e.to_string()))?;
            let idx = SpatialIndex::build(&snap);
            let center_kpc = explicit_center.unwrap_or_else(|| snap.effective_center_kpc());
            let vreq = VolumeRequest {
                center_kpc,
                half_width_kpc,
                resolution,
                field: vol_field,
                redshift: Some(snap.meta.redshift),
                model: ion_model,
            };
            let cube = voxelize_cube(&snap, &idx, &vreq);
            let mut summary = serde_json::json!({
                "engine": {
                    "kind": "builtin",
                    "package": "halosight-cgs-core",
                    "label": "Built-in (HaloSight)",
                },
                "snapshot": snap.meta.name,
                "field": vol_field.canonical_name(),
                "model": ion_model.id(),
                "center_kpc": center_kpc,
                "half_width_kpc": half_width_kpc,
                "resolution": cube.resolution,
                "voxels": (cube.resolution as u64).pow(3),
                "active_cells_used": cube.active_cells_used,
                "elapsed_ms": cube.elapsed_ms,
                "min_val": cube.min_val,
                "max_val": cube.max_val,
                "units": cube.units,
            });
            let sfr_estimate = vol_field.sfr_estimate(&snap);
            if let Some(note) = sfr_estimate {
                summary["sfr_estimate"] = note.into();
            }
            let written = if let Some(out_path) = out.as_deref() {
                let ext = out_path
                    .extension()
                    .and_then(|s| s.to_str())
                    .map(|s| s.to_ascii_lowercase())
                    .unwrap_or_default();
                if ext == "fits" || ext == "fit" {
                    if !(8..=128).contains(&resolution) {
                        return Err(CliError::Usage(format!(
                            "3D FITS cube export requires --resolution in 8..=128, got {resolution}"
                        )));
                    }
                    if vol_field == VolumeField::StarsGri {
                        return Err(CliError::Usage(
                            "3D FITS cube export does not support RGBA8 field 'stars_gri'".to_string(),
                        ));
                    }
                    let state = local_app_state();
                    let _ = state.load_snapshot_blocking(snap.clone(), snapshot.clone());
                    let cube_req = serde_json::json!({
                        "field": vol_field.canonical_name(),
                        "grid_n": resolution,
                        "half_extent_kpc": half_width_kpc,
                        "center_kpc": center_kpc,
                    });
                    let (fcode, _, fbytes) = invoke_local_api_bytes(
                        state,
                        "POST",
                        "/api/export/fits-cube",
                        Some(cube_req),
                    )
                    .await
                    .map_err(CliError::Runtime)?;
                    if fcode >= 400 {
                        let msg = serde_json::from_slice::<serde_json::Value>(&fbytes)
                            .ok()
                            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
                            .unwrap_or_else(|| format!("/api/export/fits-cube failed with HTTP {fcode}"));
                        return Err(if fcode == 400 || fcode == 422 {
                            CliError::Usage(msg)
                        } else {
                            CliError::Runtime(msg)
                        });
                    }
                    std::fs::write(out_path, &fbytes).map_err(|e| {
                        CliError::Runtime(format!(
                            "Failed to write FITS cube '{}': {e}",
                            out_path.display()
                        ))
                    })?;
                    Some((out_path, fbytes.len(), "FITS 4.0 WCS (3D)"))
                } else {
                    let txt = format!("{}\n", serde_json::to_string_pretty(&summary)?);
                    std::fs::write(out_path, txt.as_bytes()).map_err(|e| {
                        CliError::Runtime(format!(
                            "Failed to write cube summary '{}': {e}",
                            out_path.display()
                        ))
                    })?;
                    Some((out_path, txt.len(), "JSON"))
                }
            } else {
                None
            };
            if let Some((path, bytes, fmt)) = written {
                if let Some(obj) = summary.as_object_mut() {
                    obj.insert(
                        "exported".to_string(),
                        serde_json::json!({
                            "path": path.display().to_string(),
                            "bytes": bytes,
                            "format": fmt,
                        }),
                    );
                }
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&summary)?);
            } else {
                println!(
                    "Voxelized {} [{}] at {}^3 in {:.2} ms ({} active cells, range [{:.3e}, {:.3e}] {})",
                    snap.meta.name,
                    vol_field.canonical_name(),
                    cube.resolution,
                    cube.elapsed_ms,
                    cube.active_cells_used,
                    cube.min_val,
                    cube.max_val,
                    cube.units
                );
                if let Some(note) = sfr_estimate {
                    println!("{note}");
                }
                if let Some((path, bytes, fmt)) = written {
                    println!("Wrote: {} ({bytes} bytes, {fmt})", path.display());
                }
            }
        }
        Commands::Survey(args) => {
            if let Some(survey_run::SurveySub::Run(run_args)) = args.sub {
                survey_run::run(*run_args).await?;
            } else {
                run_survey_command(*args).await?;
            }
        }
        Commands::Inspect(args) => {
            run_inspect_command(*args).await?;
        }
        Commands::Health(args) => {
            run_health_command(*args).await?;
        }
        Commands::Completions { shell } => {
            let script = generate_shell_completions(shell);
            print_with_single_trailing_newline(&script);
        }
        Commands::Backends(args) => {
            let BackendsArgs {
                refresh,
                set_modes,
                reset,
                url,
                token,
                timeout_ms,
                json,
            } = *args;
            if reset || !set_modes.is_empty() {
                let req_body = if reset {
                    serde_json::json!({ "reset": true })
                } else {
                    let mut modes_map = serde_json::Map::new();
                    for item in set_modes {
                        let Some((tk, mode)) = item.split_once('=') else {
                            return Err(CliError::Usage(format!(
                                "Invalid --set '{item}'; expected TOOLKIT=MODE (e.g. pyneb=preview)"
                            )));
                        };
                        let tk_trim = tk.trim();
                        let mode_trim = mode.trim();
                        if tk_trim.is_empty() || mode_trim.is_empty() {
                            return Err(CliError::Usage(format!(
                                "Invalid --set '{item}'; toolkit and mode must be non-empty"
                            )));
                        }
                        modes_map.insert(
                            tk_trim.to_string(),
                            serde_json::Value::String(mode_trim.to_string()),
                        );
                    }
                    serde_json::json!({ "modes": modes_map })
                };
                let (mcode, mut mbody, remote_meta) = if let Some(ref raw_url) = url {
                    let remote = invoke_remote_api_json(
                        raw_url,
                        reqwest::Method::POST,
                        "/api/backends/mode",
                        token.as_deref(),
                        timeout_ms,
                        Some(&req_body),
                        "Backends mode",
                    )
                    .await?;
                    (remote.status_code, remote.body.clone(), Some(remote))
                } else {
                    let state = local_app_state();
                    let (mcode, mbody) =
                        invoke_local_api_json(state, "POST", "/api/backends/mode", Some(req_body))
                            .await
                            .map_err(CliError::Runtime)?;
                    (mcode, mbody, None)
                };
                check_local_api_status(mcode, &mbody, "backends mode")?;
                if json {
                    if let Some(ref remote) = remote_meta {
                        attach_remote_metadata(&mut mbody, remote);
                    }
                    println!("{}", serde_json::to_string_pretty(&mbody)?);
                } else if reset {
                    println!("Reset all persisted backend execution modes to defaults.");
                } else {
                    let updated: Vec<&str> = mbody
                        .get("updated")
                        .and_then(|v| v.as_array())
                        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
                        .unwrap_or_default();
                    println!("Updated backend modes: {}", updated.join(", "));
                }
                return Ok(());
            }
            let uri = build_backends_status_uri(refresh);
            let (code, mut body, latency_ms, cache_status, remote_meta) =
                if let Some(ref raw_url) = url {
                    let remote = invoke_remote_api_json(
                        raw_url,
                        reqwest::Method::GET,
                        uri,
                        token.as_deref(),
                        timeout_ms,
                        None,
                        "Backends status",
                    )
                    .await?;
                    (
                        remote.status_code,
                        remote.body.clone(),
                        remote.latency_ms,
                        remote.cache_status.clone(),
                        Some(remote),
                    )
                } else {
                    let state = local_app_state();
                    let t0 = Instant::now();
                    let (code, body) = invoke_local_api_json(state, "GET", uri, None)
                        .await
                        .map_err(CliError::Runtime)?;
                    let latency_ms =
                        (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
                    (code, body, latency_ms, None, None)
                };
            if code >= 400 {
                let msg = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("backends status failed with HTTP {code}: {body}"));
                return Err(CliError::Runtime(msg));
            }
            if json {
                if let Some(ref remote) = remote_meta {
                    attach_remote_metadata(&mut body, remote);
                }
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let py_ver = body
                    .get("python_version")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let py_exec = body
                    .get("python_executable")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let env_type = body
                    .get("env_type")
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let installed = body
                    .get("installed_packages")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let total = body
                    .get("total_packages")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let toolkits = body
                    .get("toolkit_count")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let duration_ms = body
                    .get("probe_duration_ms")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                println!("=== HaloSight Scientific Backends ===");
                if let Some(ref remote) = remote_meta {
                    let meta = format_cache_latency_suffix(latency_ms, cache_status.as_deref());
                    println!("Endpoint: {} ({meta})", remote.url);
                } else {
                    println!("Latency:  {latency_ms:.2} ms (local)");
                }
                println!("Python: {py_ver} ({env_type}) -> {py_exec}");
                println!(
                    "Packages: {installed}/{total} installed across {toolkits} toolkits (probe {duration_ms} ms)"
                );
                if let Some(err) = body.get("probe_error").and_then(|v| v.as_str()) {
                    println!("Probe warning: {err}");
                }
            }
        }
        Commands::Cluster(args) => {
            let ClusterArgs { json } = *args;
            let state = local_app_state();
            let (code, body) = invoke_local_api_json(state, "GET", "/api/cluster/status", None)
                .await
                .map_err(CliError::Runtime)?;
            if code >= 400 {
                let msg = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| format!("cluster status failed with HTTP {code}: {body}"));
                return Err(CliError::Runtime(msg));
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let hostname = body
                    .get("hostname")
                    .and_then(|v| v.as_str())
                    .unwrap_or("localhost");
                let cores = body.get("cpu_cores").and_then(|v| v.as_u64()).unwrap_or(0);
                let ram_avail = body
                    .get("ram_available_mb")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let ram_total = body
                    .get("ram_total_mb")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0);
                let slurm_avail = body
                    .get("slurm_available")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let n_parts = body
                    .get("partitions")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                let n_jobs = body
                    .get("active_jobs")
                    .and_then(|v| v.as_array())
                    .map(|a| a.len())
                    .unwrap_or(0);
                println!("=== HaloSight HPC Cluster Status ===");
                println!(
                    "Host: {hostname} | CPUs: {cores} | RAM: {ram_avail}/{ram_total} MiB available"
                );
                println!(
                    "Slurm: {} | Partitions: {n_parts} | Active jobs: {n_jobs}",
                    if slurm_avail { "available" } else { "unavailable" }
                );
            }
        }
        Commands::Orchestrator(args) => {
            let OrchestratorArgs { json } = *args;
            let state = local_app_state();
            let (code, body) =
                invoke_local_api_json(state, "GET", "/api/orchestrator/templates", None)
                    .await
                    .map_err(CliError::Runtime)?;
            if code >= 400 {
                let msg = body
                    .get("error")
                    .and_then(|v| v.as_str())
                    .map(|s| s.to_string())
                    .unwrap_or_else(|| {
                        format!("orchestrator templates failed with HTTP {code}: {body}")
                    });
                return Err(CliError::Runtime(msg));
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let templates = body
                    .get("templates")
                    .and_then(|v| v.as_array())
                    .map(|a| a.as_slice())
                    .unwrap_or(&[]);
                println!(
                    "=== HaloSight Agent Orchestrator Templates ({}) ===",
                    templates.len()
                );
                for tpl in templates {
                    let id = tpl.get("id").and_then(|v| v.as_str()).unwrap_or("unknown");
                    let name = tpl
                        .get("name")
                        .or_else(|| tpl.get("title"))
                        .and_then(|v| v.as_str())
                        .unwrap_or(id);
                    let nodes = tpl
                        .get("nodes")
                        .and_then(|v| v.as_array())
                        .map(|a| a.len())
                        .unwrap_or(0);
                    println!("  {id:<28} ({nodes} nodes) — {name}");
                }
            }
        }
        Commands::Envs(args) => {
            run_envs_command(*args).await?;
        }
        Commands::Labs(args) => {
            run_labs_command(*args).await?;
        }
    }

    Ok(())
}

fn format_survey_entries_csv(body: &serde_json::Value) -> String {
    let ions: Vec<&str> = body
        .get("ions")
        .and_then(|v| v.as_array())
        .map(|arr| arr.iter().filter_map(|v| v.as_str()).collect())
        .unwrap_or_default();
    let mut header = vec![
        "id".to_string(),
        "orientation".to_string(),
        "b_kpc".to_string(),
        "az_deg".to_string(),
        "inclination_deg".to_string(),
        "num_cells".to_string(),
        "covered_path_kpc".to_string(),
        "total_nh_cm2".to_string(),
        "estimator".to_string(),
        "cold_phase".to_string(),
    ];
    let cold_phase = csv_escape_field(body["cold_phase"].as_str().unwrap_or(""));
    let estimator = body["estimator"]["id"].as_str().unwrap_or("");
    for ion in &ions {
        header.push(format!("logN_{ion}"));
    }
    let mut lines = vec![header.join(",")];
    if let Some(entries) = body.get("entries").and_then(|v| v.as_array()) {
        for e in entries {
            let mut row = vec![
                e.get("id").and_then(|v| v.as_str()).unwrap_or("").to_string(),
                e.get("orientation")
                    .and_then(|v| v.as_str())
                    .unwrap_or("")
                    .to_string(),
                format!("{:.4}", e.get("b_kpc").and_then(|v| v.as_f64()).unwrap_or(0.0)),
                format!("{:.2}", e.get("az_deg").and_then(|v| v.as_f64()).unwrap_or(0.0)),
                format!(
                    "{:.2}",
                    e.get("inclination_deg")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
                ),
                e.get("num_cells")
                    .and_then(|v| v.as_u64())
                    .unwrap_or(0)
                    .to_string(),
                format!(
                    "{:.4}",
                    e.get("covered_path_kpc")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
                ),
                format!(
                    "{:.6e}",
                    e.get("total_nh_cm2")
                        .and_then(|v| v.as_f64())
                        .unwrap_or(0.0)
                ),
                estimator.to_string(),
                cold_phase.clone(),
            ];
            let log_n = e.get("logN").and_then(|v| v.as_object());
            for ion in &ions {
                let val = log_n
                    .and_then(|m| m.get(*ion))
                    .and_then(|v| v.as_f64())
                    .filter(|x| x.is_finite());
                match val {
                    Some(x) => row.push(format!("{x:.4}")),
                    None => row.push(String::new()),
                }
            }
            lines.push(row.join(","));
        }
    }
    lines.join("\n")
}

async fn run_survey_command(args: SurveyArgs) -> Result<(), CliError> {
    let SurveyArgs {
        snapshot,
        demo_cells,
        n_rays,
        b_min,
        b_max,
        seed,
        model,
        estimator,
        absorbers,
        salsa_compat,
        ions,
        radial_bins,
        csv,
        out,
        json,
        sub: _,
    } = args;

    if let Some(v) = b_min {
        if !v.is_finite() || v < 0.0 {
            return Err(CliError::Usage(format!(
                "--b-min must be finite and >= 0, got {v}"
            )));
        }
    }
    if let Some(v) = b_max {
        if !v.is_finite() || v < 0.0 {
            return Err(CliError::Usage(format!(
                "--b-max must be finite and >= 0, got {v}"
            )));
        }
    }
    if let (Some(lo), Some(hi)) = (b_min, b_max) {
        if lo > 0.0 && hi > 0.0 && hi < lo {
            return Err(CliError::Usage(format!(
                "--b-max ({hi}) must be >= --b-min ({lo})"
            )));
        }
    }
    let ion_model = parse_ionization_model(model.as_deref())?;
    let snap = load_snap(&snapshot, demo_cells)?;
    let state = local_app_state();
    let _ = state.load_snapshot_blocking(snap, snapshot.clone());

    if absorbers || salsa_compat {
        let mut req_body = serde_json::json!({
            "num_rays": n_rays,
            "model": ion_model.id(),
            "estimator": estimator,
            "spice": {
                "salsa_compat": salsa_compat,
            },
        });
        if let Some(v) = b_min {
            req_body["b_min_kpc"] = serde_json::json!(v);
        }
        if let Some(v) = b_max {
            req_body["b_max_kpc"] = serde_json::json!(v);
        }
        if let Some(v) = seed {
            req_body["seed"] = serde_json::json!(v);
        }
        if let Some(ref raw_ions) = ions {
            let list: Vec<String> = raw_ions
                .split(',')
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
                .collect();
            if list.is_empty() {
                return Err(CliError::Usage(
                    "--ions must contain at least one ion name".to_string(),
                ));
            }
            req_body["ions"] = serde_json::json!(list);
        }
        if let Some(rb) = radial_bins {
            req_body["radial_bins"] = serde_json::json!(rb);
        }
        let out_is_csv = out
            .as_deref()
            .and_then(|p| p.extension())
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("csv"));

        if csv {
            let (code, _, bytes) = invoke_local_api_bytes(
                state,
                "POST",
                "/api/survey/absorber-catalog?format=csv",
                Some(req_body),
            )
            .await
            .map_err(CliError::Runtime)?;
            if code >= 400 {
                let v = serde_json::from_slice::<serde_json::Value>(&bytes)
                    .unwrap_or_else(|_| serde_json::json!({}));
                check_local_api_status(code, &v, "survey absorber-catalog")?;
            }
            if let Some(out_path) = out.as_deref() {
                std::fs::write(out_path, &bytes).map_err(|e| {
                    CliError::Runtime(format!(
                        "Failed to write survey catalog '{}': {e}",
                        out_path.display()
                    ))
                })?;
            }
            print_with_single_trailing_newline(&String::from_utf8_lossy(&bytes));
            return Ok(());
        }

        let (code, mut body) = invoke_local_api_json(
            state.clone(),
            "POST",
            "/api/survey/absorber-catalog",
            Some(req_body.clone()),
        )
        .await
        .map_err(CliError::Runtime)?;
        check_local_api_status(code, &body, "survey absorber-catalog")?;
        if let Some(obj) = body.as_object_mut() {
            obj.entry("engine".to_string()).or_insert_with(|| {
                serde_json::json!({
                    "kind": "builtin",
                    "package": "halosight-cgs-core",
                    "label": "Built-in (HaloSight)",
                })
            });
        }
        let written = if let Some(out_path) = out.as_deref() {
            if out_is_csv {
                let (ccode, _, cbytes) = invoke_local_api_bytes(
                    state,
                    "POST",
                    "/api/survey/absorber-catalog?format=csv",
                    Some(req_body),
                )
                .await
                .map_err(CliError::Runtime)?;
                if ccode >= 400 {
                    let v = serde_json::from_slice::<serde_json::Value>(&cbytes)
                        .unwrap_or_else(|_| serde_json::json!({}));
                    check_local_api_status(ccode, &v, "survey absorber-catalog csv")?;
                }
                std::fs::write(out_path, &cbytes).map_err(|e| {
                    CliError::Runtime(format!(
                        "Failed to write survey CSV '{}': {e}",
                        out_path.display()
                    ))
                })?;
                Some((out_path, cbytes.len(), "CSV"))
            } else {
                let txt = format!("{}\n", serde_json::to_string_pretty(&body)?);
                std::fs::write(out_path, txt.as_bytes()).map_err(|e| {
                    CliError::Runtime(format!(
                        "Failed to write survey JSON '{}': {e}",
                        out_path.display()
                    ))
                })?;
                Some((out_path, txt.len(), "JSON"))
            }
        } else {
            None
        };
        if let Some((path, bytes, fmt)) = written {
            if let Some(obj) = body.as_object_mut() {
                obj.insert(
                    "exported".to_string(),
                    serde_json::json!({
                        "path": path.display().to_string(),
                        "bytes": bytes,
                        "format": fmt,
                    }),
                );
            }
        }
        if json {
            println!("{}", serde_json::to_string_pretty(&body)?);
        } else {
            let n_abs = body
                .get("catalog")
                .and_then(|v| v.as_array())
                .map(|a| a.len())
                .unwrap_or(0);
            let rays_done = body
                .get("num_rays")
                .and_then(|v| v.as_u64())
                .unwrap_or(n_rays as u64);
            let elapsed = body
                .get("elapsed_ms")
                .and_then(|v| v.as_f64())
                .unwrap_or(0.0);
            let compat_tag = if salsa_compat { " | salsa_compat=true" } else { "" };
            println!(
                "SPICE Absorber Catalog | snapshot={snapshot} | rays={rays_done} | absorbers={n_abs} | model={}{compat_tag} ({elapsed:.2} ms)",
                ion_model.id()
            );
            if let Some((path, bytes, fmt)) = written {
                println!("Wrote: {} ({bytes} bytes, {fmt})", path.display());
            }
        }
        return Ok(());
    }

    let mut req_body = serde_json::json!({
        "n_rays": n_rays,
        "model": ion_model.id(),
        "estimator": estimator,
    });
    if let Some(v) = b_min {
        req_body["b_min_kpc"] = serde_json::json!(v);
    }
    if let Some(v) = b_max {
        req_body["b_max_kpc"] = serde_json::json!(v);
    }
    if let Some(v) = seed {
        req_body["seed"] = serde_json::json!(v);
    }
    let (code, mut body) =
        invoke_local_api_json(state, "POST", "/api/simulation/cast-survey", Some(req_body))
            .await
            .map_err(CliError::Runtime)?;
    check_local_api_status(code, &body, "simulation cast-survey")?;
    if let Some(obj) = body.as_object_mut() {
        obj.entry("engine".to_string()).or_insert_with(|| {
            serde_json::json!({
                "kind": "builtin",
                "package": "halosight-cgs-core",
                "label": "Built-in (HaloSight)",
            })
        });
    }

    let written = if let Some(out_path) = out.as_deref() {
        let is_csv = out_path
            .extension()
            .and_then(|e| e.to_str())
            .is_some_and(|e| e.eq_ignore_ascii_case("csv"));
        if is_csv {
            let csv_str = format!("{}\n", format_survey_entries_csv(&body));
            std::fs::write(out_path, csv_str.as_bytes()).map_err(|e| {
                CliError::Runtime(format!(
                    "Failed to write survey CSV '{}': {e}",
                    out_path.display()
                ))
            })?;
            Some((out_path, csv_str.len(), "CSV"))
        } else {
            let txt = format!("{}\n", serde_json::to_string_pretty(&body)?);
            std::fs::write(out_path, txt.as_bytes()).map_err(|e| {
                CliError::Runtime(format!(
                    "Failed to write survey JSON '{}': {e}",
                    out_path.display()
                ))
            })?;
            Some((out_path, txt.len(), "JSON"))
        }
    } else {
        None
    };
    if let Some((path, bytes, fmt)) = written {
        if let Some(obj) = body.as_object_mut() {
            obj.insert(
                "exported".to_string(),
                serde_json::json!({
                    "path": path.display().to_string(),
                    "bytes": bytes,
                    "format": fmt,
                }),
            );
        }
    }

    if csv {
        print_with_single_trailing_newline(&format_survey_entries_csv(&body));
    } else if json {
        println!("{}", serde_json::to_string_pretty(&body)?);
    } else {
        let rays_done = body
            .get("n_rays")
            .and_then(|v| v.as_u64())
            .unwrap_or(n_rays as u64);
        let b_lo = body.get("b_min_kpc").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let b_hi = body.get("b_max_kpc").and_then(|v| v.as_f64()).unwrap_or(0.0);
        let elapsed = body
            .get("elapsed_ms")
            .and_then(|v| v.as_f64())
            .unwrap_or(0.0);
        println!(
            "Sightline Survey | snapshot={snapshot} | rays={rays_done} | b=[{b_lo:.1}, {b_hi:.1}] kpc | model={} ({elapsed:.2} ms)",
            ion_model.id()
        );
        if let Some((path, bytes, fmt)) = written {
            println!("Wrote: {} ({bytes} bytes, {fmt})", path.display());
        }
    }
    Ok(())
}

async fn run_inspect_command(args: InspectArgs) -> Result<(), CliError> {
    let InspectArgs { path, json } = args;
    if !path.exists() {
        return Err(CliError::Runtime(format!(
            "Snapshot path does not exist: '{}'",
            path.display()
        )));
    }
    let state = local_app_state();
    let req_body = serde_json::json!({
        "path": path.to_string_lossy(),
    });
    let (code, body) =
        invoke_local_api_json(state, "POST", "/api/simulation/inspect", Some(req_body))
            .await
            .map_err(CliError::Runtime)?;
    check_local_api_status(code, &body, "simulation inspect")?;
    if json {
        println!("{}", serde_json::to_string_pretty(&body)?);
    } else {
        let sim_code = body
            .get("sim_code")
            .or_else(|| body.get("format"))
            .and_then(|v| v.as_str())
            .unwrap_or("unknown");
        let shards = body
            .get("shard_count")
            .and_then(|v| v.as_u64())
            .unwrap_or(1);
        let z = body.get("redshift").and_then(|v| v.as_f64());
        let box_kpc = body.get("box_size_kpc").and_then(|v| v.as_f64());
        let gas_n = body
            .get("gas_fields")
            .and_then(|v| v.as_array())
            .map(|a| a.len())
            .unwrap_or(0);
        println!(
            "Snapshot: {} | format={sim_code} | shards={shards} | gas_fields={gas_n}",
            path.display()
        );
        if let (Some(zv), Some(bk)) = (z, box_kpc) {
            println!("Cosmology: z={zv:.4} | box_size={bk:.2} kpc");
        }
        if let Some(warnings) = body.get("warnings").and_then(|v| v.as_array()) {
            for w in warnings {
                if let Some(s) = w.as_str() {
                    println!("Warning:  {s}");
                }
            }
        }
    }
    Ok(())
}

#[derive(Debug, Clone)]
struct RemoteJsonResponse {
    status_code: u16,
    body: serde_json::Value,
    cache_status: Option<String>,
    latency_ms: f64,
    url: String,
}

fn build_remote_http_client(timeout_ms: u64) -> Result<reqwest::Client, CliError> {
    reqwest::Client::builder()
        .gzip(true)
        .timeout(std::time::Duration::from_millis(timeout_ms))
        .build()
        .map_err(|e| CliError::Runtime(format!("Failed to initialize HTTP client: {e}")))
}

fn resolve_remote_auth_token(token: Option<&str>) -> Option<String> {
    token
        .map(str::trim)
        .filter(|t| !t.is_empty())
        .map(ToOwned::to_owned)
        .or_else(|| {
            std::env::var("CGS_AUTH_TOKEN")
                .ok()
                .map(|t| t.trim().to_string())
                .filter(|t| !t.is_empty())
        })
}

fn resolve_remote_api_url(raw_url: &str, api_path: &str) -> Result<String, CliError> {
    let trimmed = raw_url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(CliError::Usage(format!(
            "Invalid --url '{raw_url}': expected http:// or https:// URL"
        )));
    }
    let (path_only, query_opt) = match api_path.split_once('?') {
        Some((p, q)) => (p, Some(q)),
        None => (api_path, None),
    };
    let trimmed_no_slash = trimmed.trim_end_matches('/');
    if trimmed_no_slash.ends_with(path_only) {
        if let Some(q) = query_opt {
            if trimmed_no_slash.contains('?') {
                Ok(trimmed_no_slash.to_string())
            } else {
                Ok(format!("{trimmed_no_slash}?{q}"))
            }
        } else {
            Ok(trimmed_no_slash.to_string())
        }
    } else {
        Ok(format!("{trimmed_no_slash}{api_path}"))
    }
}

fn parse_cache_status_header(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get("x-cgs-cache")
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(|s| s.to_ascii_uppercase())
}

fn parse_etag_header(headers: &reqwest::header::HeaderMap) -> Option<String> {
    headers
        .get(reqwest::header::ETAG)
        .and_then(|v| v.to_str().ok())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
}

fn normalize_health_base_url(raw_url: &str) -> String {
    let trimmed = raw_url.trim().trim_end_matches('/');
    trimmed
        .strip_suffix("/api/health")
        .unwrap_or(trimmed)
        .to_string()
}

fn build_conditional_get_request(
    client: &reqwest::Client,
    url: &str,
    etag: Option<&str>,
    token: Option<&str>,
) -> reqwest::RequestBuilder {
    let mut req = client.get(url);
    if let Some(tag) = etag.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header(reqwest::header::IF_NONE_MATCH, tag);
    }
    if let Some(tok) = token.map(str::trim).filter(|s| !s.is_empty()) {
        req = req.header(reqwest::header::AUTHORIZATION, format!("Bearer {tok}"));
    }
    req
}

#[derive(Debug, Clone, PartialEq)]
struct EtagProbeResult {
    endpoint: String,
    url: String,
    conditional_url: String,
    status: u16,
    etag: Option<String>,
    x_cgs_cache: Option<String>,
    body_bytes: usize,
    latency_ms: f64,
    conditional_status: Option<u16>,
    conditional_body_bytes: Option<usize>,
    conditional_latency_ms: Option<f64>,
    revalidated_304: bool,
}

impl EtagProbeResult {
    fn to_json_value(&self) -> serde_json::Value {
        serde_json::json!({
            "endpoint": self.endpoint,
            "url": self.url,
            "conditional_url": self.conditional_url,
            "status": self.status,
            "etag": self.etag,
            "x_cgs_cache": self.x_cgs_cache,
            "body_bytes": self.body_bytes,
            "latency_ms": self.latency_ms,
            "conditional_status": self.conditional_status,
            "conditional_body_bytes": self.conditional_body_bytes,
            "conditional_latency_ms": self.conditional_latency_ms,
            "revalidated_304": self.revalidated_304,
        })
    }
}

fn build_etag_probe_targets(refresh: bool) -> [(&'static str, &'static str, &'static str); 2] {
    [
        (
            "/api/backends/status",
            build_backends_status_uri(refresh),
            "/api/backends/status",
        ),
        ("/api/envs", "/api/envs", "/api/envs"),
    ]
}

fn format_uptime_secs(uptime_secs: u64) -> String {
    if uptime_secs < 60 {
        format!("{uptime_secs}s")
    } else if uptime_secs < 3_600 {
        let mins = uptime_secs / 60;
        let secs = uptime_secs % 60;
        format!("{uptime_secs}s ({mins}m {secs}s)")
    } else {
        let hours = uptime_secs / 3_600;
        let mins = (uptime_secs % 3_600) / 60;
        let secs = uptime_secs % 60;
        format!("{uptime_secs}s ({hours}h {mins}m {secs}s)")
    }
}

fn format_etag_probe_line(probe: &EtagProbeResult) -> String {
    let cache_part = probe
        .x_cgs_cache
        .as_deref()
        .map(|c| format!(", cache={c}"))
        .unwrap_or_default();
    match (
        probe.etag.as_deref(),
        probe.conditional_status,
        probe.conditional_body_bytes,
        probe.conditional_latency_ms,
    ) {
        (Some(tag), Some(cond_status), Some(cond_bytes), Some(cond_ms)) => {
            let verdict = if probe.revalidated_304 { "OK" } else { "MISMATCH" };
            format!(
                "  {}: {} -> {} {} (etag={}{}, {} B -> {} B, {:.2} ms -> {:.2} ms)",
                probe.endpoint,
                probe.status,
                cond_status,
                verdict,
                tag,
                cache_part,
                probe.body_bytes,
                cond_bytes,
                probe.latency_ms,
                cond_ms
            )
        }
        _ => format!(
            "  {}: {} (no ETag header{}, {} B, {:.2} ms)",
            probe.endpoint, probe.status, cache_part, probe.body_bytes, probe.latency_ms
        ),
    }
}

fn etag_diagnostics_json(refresh: bool, probes: &[EtagProbeResult]) -> serde_json::Value {
    let revalidated_count = probes.iter().filter(|p| p.revalidated_304).count();
    let total_count = probes.len();
    serde_json::json!({
        "refresh": refresh,
        "all_revalidated_304": total_count > 0 && revalidated_count == total_count,
        "revalidated_count": revalidated_count,
        "total_count": total_count,
        "probes": probes.iter().map(EtagProbeResult::to_json_value).collect::<Vec<_>>(),
    })
}

async fn probe_endpoint_etag(
    client: &reqwest::Client,
    base_url: &str,
    endpoint_label: &str,
    initial_uri: &str,
    conditional_uri: &str,
    auth_token: Option<&str>,
) -> Result<EtagProbeResult, CliError> {
    let initial_url = resolve_remote_api_url(base_url, initial_uri)?;
    let conditional_url = resolve_remote_api_url(base_url, conditional_uri)?;

    let t0 = Instant::now();
    let resp1 = build_conditional_get_request(client, &initial_url, None, auth_token)
        .send()
        .await
        .map_err(|e| {
            CliError::Runtime(format!(
                "ETag diagnostic probe to '{initial_url}' failed: {e}"
            ))
        })?;
    let status = resp1.status().as_u16();
    let etag = parse_etag_header(resp1.headers());
    let x_cgs_cache = parse_cache_status_header(resp1.headers());
    let body1 = resp1.bytes().await.map_err(|e| {
        CliError::Runtime(format!(
            "Failed reading ETag diagnostic response from '{initial_url}': {e}"
        ))
    })?;
    let latency_ms = (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
    let body_bytes = body1.len();

    let (conditional_status, conditional_body_bytes, conditional_latency_ms) =
        if let Some(ref tag) = etag {
            let t1 = Instant::now();
            let resp2 = build_conditional_get_request(
                client,
                &conditional_url,
                Some(tag.as_str()),
                auth_token,
            )
            .send()
            .await
            .map_err(|e| {
                CliError::Runtime(format!(
                    "Conditional ETag probe to '{conditional_url}' failed: {e}"
                ))
            })?;
            let cond_status = resp2.status().as_u16();
            let body2 = resp2.bytes().await.map_err(|e| {
                CliError::Runtime(format!(
                    "Failed reading conditional ETag response from '{conditional_url}': {e}"
                ))
            })?;
            let cond_latency_ms = (t1.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
            (Some(cond_status), Some(body2.len()), Some(cond_latency_ms))
        } else {
            (None, None, None)
        };

    let revalidated_304 =
        etag.is_some() && conditional_status == Some(304) && conditional_body_bytes == Some(0);

    Ok(EtagProbeResult {
        endpoint: endpoint_label.to_string(),
        url: initial_url,
        conditional_url,
        status,
        etag,
        x_cgs_cache,
        body_bytes,
        latency_ms,
        conditional_status,
        conditional_body_bytes,
        conditional_latency_ms,
        revalidated_304,
    })
}

fn format_cache_latency_suffix(latency_ms: f64, cache_status: Option<&str>) -> String {
    match cache_status {
        Some(cs) => format!("{latency_ms:.2} ms, cache: {cs}"),
        None => format!("{latency_ms:.2} ms"),
    }
}

fn attach_remote_metadata(body: &mut serde_json::Value, remote: &RemoteJsonResponse) {
    if let Some(obj) = body.as_object_mut() {
        let mut meta = serde_json::Map::new();
        meta.insert("url".to_string(), serde_json::json!(remote.url));
        meta.insert("latency_ms".to_string(), serde_json::json!(remote.latency_ms));
        if let Some(ref cache) = remote.cache_status {
            meta.insert("cache".to_string(), serde_json::json!(cache));
        }
        obj.insert("remote".to_string(), serde_json::Value::Object(meta));
    }
}

fn build_backends_status_uri(refresh: bool) -> &'static str {
    if refresh {
        "/api/backends/status?refresh=true"
    } else {
        "/api/backends/status"
    }
}

async fn invoke_remote_api_json(
    base_url: &str,
    method: reqwest::Method,
    api_path: &str,
    token: Option<&str>,
    timeout_ms: u64,
    req_body: Option<&serde_json::Value>,
    label: &str,
) -> Result<RemoteJsonResponse, CliError> {
    let endpoint = resolve_remote_api_url(base_url, api_path)?;
    let client = build_remote_http_client(timeout_ms)?;
    let mut req = client.request(method, &endpoint);
    if let Some(payload) = req_body {
        let body_bytes = serde_json::to_vec(payload)?;
        req = req
            .header(reqwest::header::CONTENT_TYPE, "application/json")
            .body(body_bytes);
    }
    if let Some(tok) = resolve_remote_auth_token(token) {
        req = req.header("Authorization", format!("Bearer {tok}"));
    }
    let t0 = Instant::now();
    let resp = req
        .send()
        .await
        .map_err(|e| CliError::Runtime(format!("{label} request to '{endpoint}' failed: {e}")))?;
    let status_code = resp.status().as_u16();
    let cache_status = parse_cache_status_header(resp.headers());
    let bytes = resp.bytes().await.map_err(|e| {
        CliError::Runtime(format!(
            "Failed reading {label} response from '{endpoint}': {e}"
        ))
    })?;
    let latency_ms = (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
    let body = match serde_json::from_slice::<serde_json::Value>(&bytes) {
        Ok(val) => val,
        Err(e) => {
            if !(200..300).contains(&status_code) {
                let preview = String::from_utf8_lossy(&bytes);
                serde_json::json!({
                    "error": format!(
                        "{label} request to '{endpoint}' returned HTTP {status_code}: {}",
                        preview.trim()
                    )
                })
            } else {
                return Err(CliError::Runtime(format!(
                    "Invalid JSON {label} response from '{endpoint}': {e}"
                )));
            }
        }
    };
    Ok(RemoteJsonResponse {
        status_code,
        body,
        cache_status,
        latency_ms,
        url: endpoint,
    })
}

async fn run_health_command(args: HealthArgs) -> Result<(), CliError> {
    let HealthArgs {
        url,
        token,
        timeout_ms,
        check_etag,
        refresh,
        json,
    } = args;

    if let Some(raw_url) = url {
        let probe_url = resolve_remote_api_url(&raw_url, "/api/health")?;
        let client = build_remote_http_client(timeout_ms)?;
        let auth_token = resolve_remote_auth_token(token.as_deref());
        let req = build_conditional_get_request(&client, &probe_url, None, auth_token.as_deref());
        let t0 = Instant::now();
        let resp = req.send().await.map_err(|e| {
            CliError::Runtime(format!("Health probe to '{probe_url}' failed: {e}"))
        })?;
        let status_code = resp.status().as_u16();
        let cache_status = parse_cache_status_header(resp.headers());
        let bytes = resp.bytes().await.map_err(|e| {
            CliError::Runtime(format!(
                "Failed reading health response from '{probe_url}': {e}"
            ))
        })?;
        let latency_ms = (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
        if !(200..300).contains(&status_code) {
            let preview = String::from_utf8_lossy(&bytes);
            return Err(CliError::Runtime(format!(
                "Health probe to '{probe_url}' returned HTTP {status_code}: {}",
                preview.trim()
            )));
        }
        let mut body: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| {
            CliError::Runtime(format!(
                "Invalid JSON health response from '{probe_url}': {e}"
            ))
        })?;
        let etag_probes = if check_etag {
            let base_url = normalize_health_base_url(&raw_url);
            let mut probes = Vec::with_capacity(2);
            for (endpoint_label, initial_uri, conditional_uri) in build_etag_probe_targets(refresh)
            {
                let probe = probe_endpoint_etag(
                    &client,
                    &base_url,
                    endpoint_label,
                    initial_uri,
                    conditional_uri,
                    auth_token.as_deref(),
                )
                .await?;
                probes.push(probe);
            }
            Some(probes)
        } else {
            None
        };
        if let Some(obj) = body.as_object_mut() {
            obj.insert("mode".to_string(), serde_json::json!("remote"));
            obj.insert("url".to_string(), serde_json::json!(probe_url));
            obj.insert("latency_ms".to_string(), serde_json::json!(latency_ms));
            if let Some(ref cs) = cache_status {
                obj.insert("cache".to_string(), serde_json::json!(cs));
            }
            if let Some(ref probes) = etag_probes {
                obj.insert(
                    "etag_diagnostics".to_string(),
                    etag_diagnostics_json(refresh, probes),
                );
            }
        }
        if json {
            println!("{}", serde_json::to_string_pretty(&body)?);
        } else {
            let status = body
                .get("status")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let engine = body
                .get("engine")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let version = body
                .get("version")
                .and_then(|v| v.as_str())
                .unwrap_or("unknown");
            let meta = format_cache_latency_suffix(latency_ms, cache_status.as_deref());
            println!("HaloSight Health: {status} (remote)");
            println!("Endpoint:  {probe_url} ({meta})");
            println!("Engine:    {engine} v{version}");
            if let Some(uptime_secs) = body.get("uptime_secs").and_then(|v| v.as_u64()) {
                println!("Uptime:    {}", format_uptime_secs(uptime_secs));
            }
            if let Some(ref probes) = etag_probes {
                let passed = probes.iter().filter(|p| p.revalidated_304).count();
                println!(
                    "ETag/304:  {passed}/{} revalidated (304 Not Modified){}",
                    probes.len(),
                    if refresh { " [refresh]" } else { "" }
                );
                for probe in probes {
                    println!("{}", format_etag_probe_line(probe));
                }
            }
        }
        return Ok(());
    }

    let cache_dir = resolve_cache_dir(None);
    let state = local_app_state();
    let (code, mut body) = invoke_local_api_json(state, "GET", "/api/health", None)
        .await
        .map_err(CliError::Runtime)?;
    check_local_api_status(code, &body, "health")?;
    if let Some(obj) = body.as_object_mut() {
        obj.insert("mode".to_string(), serde_json::json!("local"));
        obj.insert(
            "cache_dir".to_string(),
            serde_json::json!(cache_dir.display().to_string()),
        );
        obj.insert(
            "cloudy_models".to_string(),
            serde_json::json!(["c17-fg11", "c23-fg20"]),
        );
        obj.insert("ions".to_string(), serde_json::json!(ALL_IONS.len()));
    }
    if json {
        println!("{}", serde_json::to_string_pretty(&body)?);
    } else {
        let status = body
            .get("status")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown");
        let engine = body
            .get("engine")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown");
        let version = body
            .get("version")
            .and_then(|v| v.as_str())
            .unwrap_or("unknown");
        println!("HaloSight Health: {status} (local)");
        println!("Engine:    {engine} v{version}");
        if let Some(uptime_secs) = body.get("uptime_secs").and_then(|v| v.as_u64()) {
            println!("Uptime:    {}", format_uptime_secs(uptime_secs));
        }
        println!("Models:    c17-fg11, c23-fg20 ({} ions)", ALL_IONS.len());
        println!("Cache dir: {}", cache_dir.display());
    }
    Ok(())
}

fn build_toolkit_status_uri(norm_slug: &str, refresh: bool) -> String {
    let subpath = toolkit_status_subpath(norm_slug);
    if refresh {
        format!("/api/toolkits/{norm_slug}/{subpath}?refresh=true")
    } else {
        format!("/api/toolkits/{norm_slug}/{subpath}")
    }
}

fn hosted_endpoints_from_b_kpc(
    b_kpc: f64,
    length_kpc: f64,
    azimuth_deg: f64,
    inclination_deg: f64,
) -> ([f64; 3], [f64; 3]) {
    let phi = azimuth_deg.to_radians();
    let theta = inclination_deg.to_radians();
    let dx = theta.sin() * phi.cos();
    let dy = theta.cos();
    let dz = theta.sin() * phi.sin();

    let (rx, ry, rz) = if dy.abs() > 0.9 {
        (1.0, 0.0, 0.0)
    } else {
        (0.0, 1.0, 0.0)
    };
    let mut px = dy * rz - dz * ry;
    let mut py = dz * rx - dx * rz;
    let mut pz = dx * ry - dy * rx;
    let plen = (px * px + py * py + pz * pz).sqrt().max(1e-9);
    px /= plen;
    py /= plen;
    pz /= plen;

    let half_len = 0.5 * length_kpc;
    let p0 = [
        px * b_kpc - dx * half_len,
        py * b_kpc - dy * half_len,
        pz * b_kpc - dz * half_len,
    ];
    let p1 = [
        px * b_kpc + dx * half_len,
        py * b_kpc + dy * half_len,
        pz * b_kpc + dz * half_len,
    ];
    (p0, p1)
}

fn resolve_hosted_raycast_endpoint(raw_url: &str) -> Result<String, CliError> {
    let trimmed = raw_url.trim();
    if !(trimmed.starts_with("http://") || trimmed.starts_with("https://")) {
        return Err(CliError::Usage(format!(
            "Invalid --url '{raw_url}': expected http:// or https:// URL"
        )));
    }
    if trimmed.ends_with("/api/hosted/raycast") {
        Ok(trimmed.to_string())
    } else {
        Ok(format!("{}/api/hosted/raycast", trimmed.trim_end_matches('/')))
    }
}

fn parse_hosted_b_list(raw: &str) -> Result<Vec<f64>, CliError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CliError::Usage(
            "Invalid --b-list: provide at least one finite non-negative impact parameter in kpc (e.g., 15,30,60,100)".to_string(),
        ));
    }
    let mut values = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            return Err(CliError::Usage(format!(
                "Invalid --b-list '{raw}': empty impact parameter entry"
            )));
        }
        let val: f64 = token.parse().map_err(|_| {
            CliError::Usage(format!(
                "Invalid --b-list entry '{token}': expected a finite non-negative number in kpc"
            ))
        })?;
        if !val.is_finite() || val < 0.0 {
            return Err(CliError::Usage(format!(
                "Invalid --b-list entry '{token}': expected a finite non-negative number in kpc"
            )));
        }
        values.push(val);
    }
    Ok(values)
}

fn parse_hosted_azimuth_list(raw: &str) -> Result<Vec<f64>, CliError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CliError::Usage(
            "Invalid --azimuth-list: provide at least one finite azimuth angle in degrees (e.g., 0,45,90)".to_string(),
        ));
    }
    let mut values = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            return Err(CliError::Usage(format!(
                "Invalid --azimuth-list '{raw}': empty azimuth angle entry"
            )));
        }
        let val: f64 = token.parse().map_err(|_| {
            CliError::Usage(format!(
                "Invalid --azimuth-list entry '{token}': expected a finite number in degrees"
            ))
        })?;
        if !val.is_finite() {
            return Err(CliError::Usage(format!(
                "Invalid --azimuth-list entry '{token}': expected a finite number in degrees"
            )));
        }
        values.push(val);
    }
    Ok(values)
}

fn parse_hosted_inclination_list(raw: &str) -> Result<Vec<f64>, CliError> {
    let trimmed = raw.trim();
    if trimmed.is_empty() {
        return Err(CliError::Usage(
            "Invalid --inclination-list: provide at least one finite inclination angle in degrees (e.g., 0,30,60,90)".to_string(),
        ));
    }
    let mut values = Vec::new();
    for part in trimmed.split(',') {
        let token = part.trim();
        if token.is_empty() {
            return Err(CliError::Usage(format!(
                "Invalid --inclination-list '{raw}': empty inclination angle entry"
            )));
        }
        let val: f64 = token.parse().map_err(|_| {
            CliError::Usage(format!(
                "Invalid --inclination-list entry '{token}': expected a finite number in degrees"
            ))
        })?;
        if !val.is_finite() {
            return Err(CliError::Usage(format!(
                "Invalid --inclination-list entry '{token}': expected a finite number in degrees"
            )));
        }
        values.push(val);
    }
    Ok(values)
}

fn build_hosted_raycast_request_body(args: &HostedRaycastArgs) -> Result<serde_json::Value, CliError> {
    build_hosted_raycast_request_body_with_overrides(args, None, None, None)
}

fn build_hosted_raycast_request_body_with_overrides(
    args: &HostedRaycastArgs,
    b_kpc_override: Option<f64>,
    azimuth_deg_override: Option<f64>,
    inclination_deg_override: Option<f64>,
) -> Result<serde_json::Value, CliError> {
    let object_id = args.object_id.trim();
    if object_id.is_empty() {
        return Err(CliError::Usage(
            "Invalid --object-id: value must be non-empty".to_string(),
        ));
    }
    if let Some(snr) = args.snr {
        if !snr.is_finite() || snr < 0.0 {
            return Err(CliError::Usage(format!(
                "Invalid --snr {snr}: expected a finite non-negative number"
            )));
        }
    }
    let effective_azimuth = azimuth_deg_override.or(args.azimuth_deg);
    if let Some(az) = effective_azimuth {
        if !az.is_finite() {
            return Err(CliError::Usage(format!(
                "Invalid --azimuth-deg {az}: expected a finite number"
            )));
        }
    }
    let effective_inclination = inclination_deg_override.or(args.inclination_deg);
    if let Some(inc) = effective_inclination {
        if !inc.is_finite() {
            return Err(CliError::Usage(format!(
                "Invalid --inclination-deg {inc}: expected a finite number"
            )));
        }
    }

    let mut map = serde_json::Map::new();
    map.insert(
        "object_id".to_string(),
        serde_json::Value::String(object_id.to_string()),
    );

    if let Some(ref raw) = args.base_url {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(CliError::Usage(
                "Invalid --base-url: value must be non-empty".to_string(),
            ));
        }
        map.insert(
            "base_url".to_string(),
            serde_json::Value::String(trimmed.to_string()),
        );
    }
    if let Some(ref raw) = args.bundle_url {
        let trimmed = raw.trim();
        if trimmed.is_empty() {
            return Err(CliError::Usage(
                "Invalid --bundle-url: value must be non-empty".to_string(),
            ));
        }
        map.insert(
            "bundle_url".to_string(),
            serde_json::Value::String(trimmed.to_string()),
        );
    }

    match (&args.p0, &args.p1) {
        (Some(p0_raw), Some(p1_raw)) => {
            let p0 = parse_vec3(p0_raw)
                .map_err(|e| CliError::Usage(format!("Invalid --p0: {e}")))?;
            let p1 = parse_vec3(p1_raw)
                .map_err(|e| CliError::Usage(format!("Invalid --p1: {e}")))?;
            let len = ((p1[0] - p0[0]).powi(2)
                + (p1[1] - p0[1]).powi(2)
                + (p1[2] - p0[2]).powi(2))
            .sqrt();
            if !len.is_finite() || len <= 1e-6 {
                return Err(CliError::Usage(
                    "Invalid --p0/--p1: endpoints must define a non-zero ray segment".to_string(),
                ));
            }
            map.insert("p0".to_string(), serde_json::json!(p0));
            map.insert("p1".to_string(), serde_json::json!(p1));
        }
        (Some(_), None) | (None, Some(_)) => {
            return Err(CliError::Usage(
                "Both --p0 and --p1 must be provided together".to_string(),
            ));
        }
        (None, None) => {
            if let Some(b_kpc) = b_kpc_override.or(args.b_kpc) {
                if !b_kpc.is_finite() || b_kpc < 0.0 {
                    return Err(CliError::Usage(format!(
                        "Invalid --b-kpc {b_kpc}: expected a finite non-negative number"
                    )));
                }
                if !args.length_kpc.is_finite() || args.length_kpc <= 0.0 {
                    return Err(CliError::Usage(format!(
                        "Invalid --length-kpc {}: expected a finite positive number",
                        args.length_kpc
                    )));
                }
                let (p0, p1) = hosted_endpoints_from_b_kpc(
                    b_kpc,
                    args.length_kpc,
                    effective_azimuth.unwrap_or(0.0),
                    effective_inclination.unwrap_or(60.0),
                );
                map.insert("p0".to_string(), serde_json::json!(p0));
                map.insert("p1".to_string(), serde_json::json!(p1));
            } else {
                if let Some(impact_b) = args.impact_b {
                    if !impact_b.is_finite() || impact_b < 0.0 {
                        return Err(CliError::Usage(format!(
                            "Invalid --impact-b {impact_b}: expected a finite non-negative number"
                        )));
                    }
                    map.insert("impact_b".to_string(), serde_json::json!(impact_b));
                }
                if let Some(az) = effective_azimuth {
                    map.insert("azimuth_deg".to_string(), serde_json::json!(az));
                }
                if let Some(inc) = effective_inclination {
                    map.insert("inclination_deg".to_string(), serde_json::json!(inc));
                }
            }
        }
    }

    if let Some(n) = args.num_samples {
        map.insert("num_samples".to_string(), serde_json::json!(n));
    }
    if let Some(ref scale) = args.scale {
        let trimmed = scale.trim();
        if !trimmed.is_empty() {
            map.insert(
                "scale".to_string(),
                serde_json::Value::String(trimmed.to_string()),
            );
        }
    }
    if let Some(ref raw_ions) = args.ions {
        let ions: Vec<String> = raw_ions
            .split(',')
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToString::to_string)
            .collect();
        if ions.is_empty() {
            return Err(CliError::Usage(
                "Invalid --ions: provide at least one ion name (e.g., HI,MgII,CIV,OVI)"
                    .to_string(),
            ));
        }
        map.insert("ions".to_string(), serde_json::json!(ions));
    }
    if let Some(ref raw_lines) = args.lines {
        let lines = parse_line_ids(raw_lines);
        if lines.is_empty() {
            return Err(CliError::Usage(
                "Invalid --lines: provide at least one line id (e.g., OVI_1037,HI_1025)"
                    .to_string(),
            ));
        }
        map.insert("lines".to_string(), serde_json::json!(lines));
    }
    if let Some(ref inst) = args.instrument {
        let trimmed = inst.trim();
        if !trimmed.is_empty() {
            map.insert(
                "instrument".to_string(),
                serde_json::Value::String(trimmed.to_string()),
            );
        }
    }
    if let Some(snr) = args.snr {
        map.insert("snr".to_string(), serde_json::json!(snr));
    }
    validate_b_turb(args.b_turb_kms)?;
    if args.b_turb_kms != cgs_core::voigt::DEFAULT_B_TURB_KMS {
        map.insert("b_turb_kms".to_string(), serde_json::json!(args.b_turb_kms));
    }
    if let Some(ref model) = args.model {
        let trimmed = model.trim();
        if !trimmed.is_empty() {
            map.insert(
                "model".to_string(),
                serde_json::Value::String(trimmed.to_string()),
            );
        }
    }
    if args.estimator != RayEstimator::Auto {
        map.insert("estimator".to_string(), serde_json::json!(args.estimator));
    }
    if let Some(ref hi_model) = args.hi_model {
        map.insert(
            "hi_model".to_string(),
            serde_json::Value::String(hi_model.clone()),
        );
    }
    if args.no_absorbers {
        map.insert(
            "include_absorbers".to_string(),
            serde_json::Value::Bool(false),
        );
    }
    if args.prefer_local {
        map.insert("prefer_local".to_string(), serde_json::Value::Bool(true));
    }

    Ok(serde_json::Value::Object(map))
}

fn is_hosted_raycast_unavailable(body: &serde_json::Value) -> bool {
    body.get("available").and_then(|v| v.as_bool()) == Some(false)
        || body.get("source").and_then(|v| v.as_str()) == Some("hosted_option_b_unavailable")
}

fn format_hosted_raycast_summary(body: &serde_json::Value) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    let object_id = body
        .get("object_id")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");

    if is_hosted_raycast_unavailable(body) {
        let reason = body
            .get("fallback_reason")
            .and_then(|v| v.as_str())
            .unwrap_or("No Option B CGS1 gas bundle is available for this object.");
        let error = body
            .get("error")
            .and_then(|v| v.as_str())
            .unwrap_or("unavailable");
        let _ = writeln!(out, "Hosted Option B Raycast Unavailable: {object_id}");
        let _ = writeln!(out, "Reason:  {reason}");
        let _ = writeln!(out, "Detail:  {error}");
        if let Some(note) = body.get("oracle_note").and_then(|v| v.as_str()) {
            let _ = writeln!(out, "Oracle:  {note}");
        }
        if let Some(urls) = body.get("checked_urls").and_then(|v| v.as_array()) {
            if !urls.is_empty() {
                let _ = writeln!(out, "Checked URLs:");
                for u in urls {
                    if let Some(s) = u.as_str() {
                        let _ = writeln!(out, "  - {s}");
                    }
                }
            }
        }
        return out.trim_end().to_string();
    }

    let source = body
        .get("source")
        .and_then(|v| v.as_str())
        .unwrap_or("hosted_option_b");
    let cache_status = body
        .get("cache_status")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");
    let oracle_proxied = body
        .get("oracle_proxied")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);
    let bundle_url = body
        .get("bundle_url")
        .and_then(|v| v.as_str())
        .unwrap_or("");
    let model = body
        .get("model")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");
    let model_label = body
        .get("model_label")
        .and_then(|v| v.as_str())
        .unwrap_or(model);
    let hi_source = body
        .get("hi_source")
        .and_then(|v| v.as_str())
        .unwrap_or("unknown");
    let num_cells = body
        .get("num_cells_intersected")
        .and_then(|v| v.as_u64())
        .unwrap_or(0);
    let total_nh = body
        .get("total_nh_cm2")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let log_nh_str = if total_nh.is_finite() && total_nh > 0.0 {
        format!("{:.2}", total_nh.log10())
    } else {
        "---".to_string()
    };
    let raycast_ms = body
        .get("raycast_ms")
        .and_then(|v| v.as_f64())
        .unwrap_or(0.0);
    let voigt_ms = body.get("voigt_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);
    let total_ms = body.get("total_ms").and_then(|v| v.as_f64()).unwrap_or(0.0);

    let _ = writeln!(
        out,
        "Hosted Option B Raycast: {object_id} (source: {source}, cache: {cache_status}, oracle_proxied: {oracle_proxied})"
    );
    if !bundle_url.is_empty() {
        let _ = writeln!(out, "Bundle:  {bundle_url}");
    }
    let _ = writeln!(
        out,
        "Model:   {model} ({model_label}) | HI: {hi_source} | Cells: {num_cells} | log10(N_H): {log_nh_str}"
    );
    if let Some(c) = body["cold_phase"].as_str() {
        let _ = writeln!(out, "Star-forming gas: {c}");
    }
    if let Some(e) = body["estimator"]["id"].as_str() {
        let _ = writeln!(out, "Estimator: {e} ({})", body["estimator"]["reason"].as_str().unwrap_or(""));
    }
    let _ = writeln!(
        out,
        "Timing:  raycast {raycast_ms:.2} ms | voigt {voigt_ms:.2} ms | total {total_ms:.2} ms"
    );

    if let Some(spectra) = body.get("spectra").and_then(|v| v.as_array()) {
        if !spectra.is_empty() {
            let _ = writeln!(out);
            let _ = writeln!(
                out,
                "{:<16} {:>12} {:>10} {:>11} {:>10}",
                "Ion", "log N [cm-2]", "EW [mA]", "v_cen [km/s]", "dv90 [km/s]"
            );
            let _ = writeln!(out, "{}", "-".repeat(63));
            for spec in spectra {
                let label = spec
                    .get("label")
                    .or_else(|| spec.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown");
                let log_n = spec
                    .get("log10_n_cm2")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite() && *v > 0.0)
                    .map(|v| format!("{v:.2}"))
                    .unwrap_or_else(|| "---".to_string());
                let kin = spec.get("kinematics");
                let ew_ma = kin
                    .and_then(|k| k.get("ew_ma"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let v_cen = kin
                    .and_then(|k| k.get("v_centroid_kms"))
                    .or_else(|| spec.get("v_centroid_kms"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let dv90 = kin
                    .and_then(|k| k.get("dv90_kms"))
                    .and_then(|v| v.as_f64())
                    .unwrap_or(0.0);
                let _ = writeln!(
                    out,
                    "{label:<16} {log_n:>12} {ew_ma:>10.1} {v_cen:>11.1} {dv90:>10.1}"
                );
            }
        }
    }

    if let Some(absorbers) = body.get("absorbers").and_then(|v| v.as_array()) {
        let _ = writeln!(out, "\nSPICE absorbers: {}", absorbers.len());
    }
    if let Some(anomalies) = body.get("anomalies").and_then(|v| v.as_array()) {
        if !anomalies.is_empty() {
            let _ = writeln!(out, "Anomalies: {}", anomalies.len());
        }
    }

    out.trim_end().to_string()
}

#[derive(Debug, Clone)]
struct HostedRaycastSweepIonMetric {
    label: String,
    log10_n_cm2: Option<f64>,
    ew_ma: Option<f64>,
    v_centroid_kms: Option<f64>,
    dv90_kms: Option<f64>,
}

#[derive(Debug, Clone)]
struct HostedRaycastSweepEntry {
    b_kpc: Option<f64>,
    azimuth_deg: Option<f64>,
    inclination_deg: Option<f64>,
    object_id: String,
    status: String,
    http_status: u16,
    provenance: String,
    source: String,
    cache_status: Option<String>,
    oracle_proxied: bool,
    model: Option<String>,
    hi_source: Option<String>,
    num_cells_intersected: Option<u64>,
    total_nh_cm2: Option<f64>,
    total_ms: Option<f64>,
    latency_ms: Option<f64>,
    http_cache_status: Option<String>,
    error: Option<String>,
    fallback_reason: Option<String>,
    ions: Vec<HostedRaycastSweepIonMetric>,
    response: serde_json::Value,
}

#[allow(clippy::too_many_arguments)]
fn build_hosted_raycast_sweep_entry(
    b_kpc: Option<f64>,
    azimuth_deg: Option<f64>,
    inclination_deg: Option<f64>,
    fallback_object_id: &str,
    http_status: u16,
    body: serde_json::Value,
    latency_ms: Option<f64>,
    http_cache_status: Option<String>,
) -> HostedRaycastSweepEntry {
    let unavailable = is_hosted_raycast_unavailable(&body);
    let object_id = body
        .get("object_id")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(fallback_object_id)
        .to_string();
    let source = body
        .get("source")
        .and_then(|v| v.as_str())
        .filter(|s| !s.trim().is_empty())
        .unwrap_or(if unavailable {
            "hosted_option_b_unavailable"
        } else {
            "hosted_option_b"
        })
        .to_string();
    let cache_status = body
        .get("cache_status")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let oracle_proxied = body
        .get("oracle_proxied")
        .and_then(|v| v.as_bool())
        .unwrap_or(false);

    let provenance = if unavailable {
        source.clone()
    } else {
        let mut p = source.clone();
        if let Some(ref cs) = cache_status {
            p.push('/');
            p.push_str(cs);
        }
        if oracle_proxied {
            p.push_str("+oracle");
        }
        p
    };

    let model = body
        .get("model")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let hi_source = body
        .get("hi_source")
        .and_then(|v| v.as_str())
        .map(ToString::to_string);
    let num_cells_intersected = body.get("num_cells_intersected").and_then(|v| v.as_u64());
    let total_nh_cm2 = body
        .get("total_nh_cm2")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite() && *v > 0.0);
    let total_ms = body
        .get("total_ms")
        .and_then(|v| v.as_f64())
        .filter(|v| v.is_finite());
    let error = body
        .get("error")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);
    let fallback_reason = body
        .get("fallback_reason")
        .and_then(|v| v.as_str())
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string);

    let mut ions = Vec::new();
    if !unavailable {
        if let Some(spectra) = body.get("spectra").and_then(|v| v.as_array()) {
            for spec in spectra {
                let label = spec
                    .get("label")
                    .or_else(|| spec.get("name"))
                    .and_then(|v| v.as_str())
                    .unwrap_or("unknown")
                    .to_string();
                let log10_n_cm2 = spec
                    .get("log10_n_cm2")
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite());
                let kin = spec.get("kinematics");
                let ew_ma = kin
                    .and_then(|k| k.get("ew_ma"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite());
                let v_centroid_kms = kin
                    .and_then(|k| k.get("v_centroid_kms"))
                    .or_else(|| spec.get("v_centroid_kms"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite());
                let dv90_kms = kin
                    .and_then(|k| k.get("dv90_kms"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite());
                ions.push(HostedRaycastSweepIonMetric {
                    label,
                    log10_n_cm2,
                    ew_ma,
                    v_centroid_kms,
                    dv90_kms,
                });
            }
        }
    }

    HostedRaycastSweepEntry {
        b_kpc,
        azimuth_deg,
        inclination_deg,
        object_id,
        status: if unavailable {
            "unavailable".to_string()
        } else {
            "ok".to_string()
        },
        http_status,
        provenance,
        source,
        cache_status,
        oracle_proxied,
        model,
        hi_source,
        num_cells_intersected,
        total_nh_cm2,
        total_ms,
        latency_ms,
        http_cache_status,
        error,
        fallback_reason,
        ions,
        response: body,
    }
}

/// Turbulent broadening the server reports for its spectra [km/s].
fn response_b_turb_kms(response: &serde_json::Value) -> Option<f64> {
    response["spectra"].as_array()?.first()?["b_turb_kms"].as_f64()
}

fn hosted_raycast_sweep_to_json(entries: &[HostedRaycastSweepEntry]) -> serde_json::Value {
    let items: Vec<serde_json::Value> = entries
        .iter()
        .map(|entry| {
            let log10_total_nh_cm2 = entry
                .total_nh_cm2
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| v.log10());
            let ions_json: Vec<serde_json::Value> = entry
                .ions
                .iter()
                .map(|ion| {
                    serde_json::json!({
                        "label": ion.label,
                        "log10_n_cm2": ion.log10_n_cm2,
                        "ew_ma": ion.ew_ma,
                        "v_centroid_kms": ion.v_centroid_kms,
                        "dv90_kms": ion.dv90_kms,
                    })
                })
                .collect();
            let mut obj = serde_json::Map::new();
            obj.insert("b_kpc".to_string(), serde_json::json!(entry.b_kpc));
            obj.insert(
                "azimuth_deg".to_string(),
                serde_json::json!(entry.azimuth_deg),
            );
            obj.insert(
                "inclination_deg".to_string(),
                serde_json::json!(entry.inclination_deg),
            );
            obj.insert("object_id".to_string(), serde_json::json!(entry.object_id));
            obj.insert("b_turb_kms".to_string(), serde_json::json!(response_b_turb_kms(&entry.response)));
            obj.insert("estimator".to_string(), entry.response["estimator"]["id"].clone());
            obj.insert("cold_phase".to_string(), entry.response["cold_phase"].clone());
            obj.insert("status".to_string(), serde_json::json!(entry.status));
            obj.insert(
                "http_status".to_string(),
                serde_json::json!(entry.http_status),
            );
            obj.insert(
                "provenance".to_string(),
                serde_json::json!(entry.provenance),
            );
            obj.insert("source".to_string(), serde_json::json!(entry.source));
            if let Some(ref cs) = entry.cache_status {
                obj.insert("cache_status".to_string(), serde_json::json!(cs));
            }
            obj.insert(
                "oracle_proxied".to_string(),
                serde_json::json!(entry.oracle_proxied),
            );
            if let Some(ref model) = entry.model {
                obj.insert("model".to_string(), serde_json::json!(model));
            }
            if let Some(ref hi_source) = entry.hi_source {
                obj.insert("hi_source".to_string(), serde_json::json!(hi_source));
            }
            if let Some(n_cells) = entry.num_cells_intersected {
                obj.insert(
                    "num_cells_intersected".to_string(),
                    serde_json::json!(n_cells),
                );
            }
            if let Some(nh) = entry.total_nh_cm2 {
                obj.insert("total_nh_cm2".to_string(), serde_json::json!(nh));
            }
            if let Some(log_nh) = log10_total_nh_cm2 {
                obj.insert(
                    "log10_total_nh_cm2".to_string(),
                    serde_json::json!(log_nh),
                );
            }
            if let Some(ms) = entry.total_ms {
                obj.insert("total_ms".to_string(), serde_json::json!(ms));
            }
            if let Some(ms) = entry.latency_ms {
                obj.insert("latency_ms".to_string(), serde_json::json!(ms));
            }
            if let Some(ref hc) = entry.http_cache_status {
                obj.insert("http_cache_status".to_string(), serde_json::json!(hc));
            }
            if let Some(ref err) = entry.error {
                obj.insert("error".to_string(), serde_json::json!(err));
            }
            if let Some(ref reason) = entry.fallback_reason {
                obj.insert("fallback_reason".to_string(), serde_json::json!(reason));
            }
            obj.insert("ions".to_string(), serde_json::Value::Array(ions_json));
            obj.insert("response".to_string(), entry.response.clone());
            serde_json::Value::Object(obj)
        })
        .collect();
    serde_json::Value::Array(items)
}

fn format_hosted_raycast_sweep_table(
    entries: &[HostedRaycastSweepEntry],
    endpoint: Option<&str>,
) -> String {
    use std::fmt::Write as _;
    let mut out = String::new();
    let object_id = entries
        .first()
        .map(|e| e.object_id.as_str())
        .unwrap_or("unknown");
    let ok_count = entries.iter().filter(|e| e.status == "ok").count();
    let unavail_count = entries.len().saturating_sub(ok_count);
    let mut distinct_azimuths: Vec<u64> = Vec::new();
    let mut distinct_inclinations: Vec<u64> = Vec::new();
    for entry in entries {
        if let Some(az) = entry.azimuth_deg.filter(|v| v.is_finite()) {
            let bits = if az == 0.0 { 0.0f64.to_bits() } else { az.to_bits() };
            if !distinct_azimuths.contains(&bits) {
                distinct_azimuths.push(bits);
            }
        }
        if let Some(inc) = entry.inclination_deg.filter(|v| v.is_finite()) {
            let bits = if inc == 0.0 {
                0.0f64.to_bits()
            } else {
                inc.to_bits()
            };
            if !distinct_inclinations.contains(&bits) {
                distinct_inclinations.push(bits);
            }
        }
    }
    let has_azimuth_sweep = distinct_azimuths.len() > 1;
    let has_inclination_sweep = distinct_inclinations.len() > 1;
    if has_inclination_sweep {
        let _ = writeln!(
            out,
            "Hosted Option B 3D Sightline Grid Sweep: {object_id} ({} sightlines: {ok_count} ok, {unavail_count} unavailable)",
            entries.len()
        );
    } else if has_azimuth_sweep {
        let _ = writeln!(
            out,
            "Hosted Option B Azimuthal-Radial Grid Sweep: {object_id} ({} sightlines: {ok_count} ok, {unavail_count} unavailable)",
            entries.len()
        );
    } else {
        let _ = writeln!(
            out,
            "Hosted Option B Radial Sweep: {object_id} ({} impact parameters: {ok_count} ok, {unavail_count} unavailable)",
            entries.len()
        );
    }
    if let Some(ep) = endpoint {
        let _ = writeln!(out, "Endpoint:  {ep}");
    }
    if has_inclination_sweep {
        let _ = writeln!(
            out,
            "{:>8}  {:>8}  {:>9}  {:<11}  {:<28}  {:>10}  Ions (log N / EW [mA])",
            "b [kpc]", "az [deg]", "inc [deg]", "Status", "Provenance", "log10(N_H)"
        );
        let _ = writeln!(out, "{}", "-".repeat(121));
    } else {
        let _ = writeln!(
            out,
            "{:>8}  {:>8}  {:<11}  {:<28}  {:>10}  Ions (log N / EW [mA])",
            "b [kpc]", "az [deg]", "Status", "Provenance", "log10(N_H)"
        );
        let _ = writeln!(out, "{}", "-".repeat(110));
    }
    for entry in entries {
        let b_str = entry
            .b_kpc
            .map(|b| format!("{b:.1}"))
            .unwrap_or_else(|| "---".to_string());
        let az_str = entry
            .azimuth_deg
            .filter(|v| v.is_finite())
            .map(|az| format!("{az:.1}"))
            .unwrap_or_else(|| "---".to_string());
        let log_nh_str = entry
            .total_nh_cm2
            .filter(|v| v.is_finite() && *v > 0.0)
            .map(|v| format!("{:.2}", v.log10()))
            .unwrap_or_else(|| "---".to_string());
        let detail = if entry.status != "ok" {
            entry
                .fallback_reason
                .as_deref()
                .or(entry.error.as_deref())
                .unwrap_or("unavailable")
                .to_string()
        } else if entry.ions.is_empty() {
            "---".to_string()
        } else {
            entry
                .ions
                .iter()
                .map(|ion| {
                    let log_n = ion
                        .log10_n_cm2
                        .map(|v| format!("{v:.2}"))
                        .unwrap_or_else(|| "---".to_string());
                    let ew = ion
                        .ew_ma
                        .map(|v| format!("{v:.1} mA"))
                        .unwrap_or_else(|| "---".to_string());
                    format!("{}: {log_n} / {ew}", ion.label)
                })
                .collect::<Vec<_>>()
                .join("; ")
        };
        if has_inclination_sweep {
            let inc_str = entry
                .inclination_deg
                .filter(|v| v.is_finite())
                .map(|inc| format!("{inc:.1}"))
                .unwrap_or_else(|| "---".to_string());
            let _ = writeln!(
                out,
                "{b_str:>8}  {az_str:>8}  {inc_str:>9}  {:<11}  {:<28}  {log_nh_str:>10}  {detail}",
                entry.status, entry.provenance
            );
        } else {
            let _ = writeln!(
                out,
                "{b_str:>8}  {az_str:>8}  {:<11}  {:<28}  {log_nh_str:>10}  {detail}",
                entry.status, entry.provenance
            );
        }
    }
    out.trim_end().to_string()
}

fn csv_escape_field(value: &str) -> String {
    if value.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", value.replace('"', "\"\""))
    } else {
        value.to_string()
    }
}

fn csv_ion_column_stem(label: &str) -> String {
    let mut out = String::with_capacity(label.len());
    let mut prev_underscore = false;
    for ch in label.trim().chars() {
        if ch.is_ascii_alphanumeric() {
            out.push(ch);
            prev_underscore = false;
        } else if !prev_underscore && !out.is_empty() {
            out.push('_');
            prev_underscore = true;
        }
    }
    while out.ends_with('_') {
        out.pop();
    }
    if out.is_empty() {
        "ion".to_string()
    } else {
        out
    }
}

fn format_hosted_raycast_sweep_csv(entries: &[HostedRaycastSweepEntry]) -> String {
    use std::fmt::Write as _;
    let mut ion_labels: Vec<String> = Vec::new();
    for entry in entries {
        for ion in &entry.ions {
            if !ion_labels.iter().any(|existing| existing == &ion.label) {
                ion_labels.push(ion.label.clone());
            }
        }
    }

    let include_inclination = entries.iter().any(|e| e.inclination_deg.is_some());
    let mut out = String::new();
    let mut header = vec!["b_kpc".to_string(), "azimuth_deg".to_string()];
    if include_inclination {
        header.push("inclination_deg".to_string());
    }
    header.extend([
        "object_id".to_string(),
        "status".to_string(),
        "provenance".to_string(),
        "log10_total_nh_cm2".to_string(),
        "num_cells".to_string(),
        "total_ms".to_string(),
        "b_turb_kms".to_string(),
        "estimator".to_string(),
        "cold_phase".to_string(),
    ]);
    for label in &ion_labels {
        let stem = csv_ion_column_stem(label);
        header.push(format!("{stem}_log10_n_cm2"));
        header.push(format!("{stem}_ew_ma"));
    }
    header.push("error".to_string());
    let _ = writeln!(
        out,
        "{}",
        header
            .iter()
            .map(|h| csv_escape_field(h))
            .collect::<Vec<_>>()
            .join(",")
    );

    for entry in entries {
        let mut cols: Vec<String> = Vec::with_capacity(header.len());
        cols.push(
            entry
                .b_kpc
                .filter(|v| v.is_finite())
                .map(|b| format!("{b:.3}"))
                .unwrap_or_default(),
        );
        cols.push(
            entry
                .azimuth_deg
                .filter(|v| v.is_finite())
                .map(|az| format!("{az:.3}"))
                .unwrap_or_default(),
        );
        if include_inclination {
            cols.push(
                entry
                    .inclination_deg
                    .filter(|v| v.is_finite())
                    .map(|inc| format!("{inc:.3}"))
                    .unwrap_or_default(),
            );
        }
        cols.push(csv_escape_field(&entry.object_id));
        cols.push(csv_escape_field(&entry.status));
        cols.push(csv_escape_field(&entry.provenance));
        cols.push(
            entry
                .total_nh_cm2
                .filter(|v| v.is_finite() && *v > 0.0)
                .map(|v| format!("{:.4}", v.log10()))
                .unwrap_or_default(),
        );
        cols.push(
            entry
                .num_cells_intersected
                .map(|n| n.to_string())
                .unwrap_or_default(),
        );
        cols.push(
            entry
                .total_ms
                .filter(|v| v.is_finite())
                .map(|ms| format!("{ms:.3}"))
                .unwrap_or_default(),
        );
        cols.push(response_b_turb_kms(&entry.response).map(|b| b.to_string()).unwrap_or_default());
        cols.push(csv_escape_field(entry.response["estimator"]["id"].as_str().unwrap_or_default()));
        cols.push(csv_escape_field(entry.response["cold_phase"].as_str().unwrap_or_default()));
        for label in &ion_labels {
            if let Some(ion) = entry.ions.iter().find(|i| &i.label == label) {
                cols.push(
                    ion.log10_n_cm2
                        .map(|v| format!("{v:.4}"))
                        .unwrap_or_default(),
                );
                cols.push(ion.ew_ma.map(|v| format!("{v:.3}")).unwrap_or_default());
            } else {
                cols.push(String::new());
                cols.push(String::new());
            }
        }
        let err_text = if entry.status == "ok" {
            ""
        } else {
            entry
                .error
                .as_deref()
                .or(entry.fallback_reason.as_deref())
                .unwrap_or("unavailable")
        };
        cols.push(csv_escape_field(err_text));
        let _ = writeln!(out, "{}", cols.join(","));
    }

    out
}

fn write_hosted_raycast_csv(
    path: &Path,
    entries: &[HostedRaycastSweepEntry],
) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() {
            std::fs::create_dir_all(parent).map_err(|e| {
                CliError::Runtime(format!(
                    "Failed creating parent directory '{}' for --csv-out: {e}",
                    parent.display()
                ))
            })?;
        }
    }
    let csv_body = format_hosted_raycast_sweep_csv(entries);
    std::fs::write(path, csv_body).map_err(|e| {
        CliError::Runtime(format!(
            "Failed writing hosted raycast CSV to '{}': {e}",
            path.display()
        ))
    })
}

fn validate_hosted_summary_json_path(path: &Path) -> Result<(), CliError> {
    if let Some(parent) = path.parent() {
        if !parent.as_os_str().is_empty() && !parent.exists() {
            return Err(CliError::Runtime(format!(
                "Parent directory '{}' for --summary-json '{}' does not exist",
                parent.display(),
                path.display()
            )));
        }
    }
    Ok(())
}

fn write_hosted_raycast_summary_json(
    path: &Path,
    value: &serde_json::Value,
) -> Result<(), CliError> {
    validate_hosted_summary_json_path(path)?;
    let mut rendered = serde_json::to_string_pretty(value)?;
    rendered.push('\n');
    std::fs::write(path, rendered).map_err(|e| {
        CliError::Runtime(format!(
            "Failed writing hosted raycast summary JSON to '{}': {e}",
            path.display()
        ))
    })
}

async fn send_hosted_raycast_http(
    client: &reqwest::Client,
    endpoint: &str,
    auth_token: Option<&str>,
    req_body: &serde_json::Value,
) -> Result<(u16, serde_json::Value, f64, Option<String>), CliError> {
    let body_bytes = serde_json::to_vec(req_body)?;
    let mut req = client
        .post(endpoint)
        .header(reqwest::header::CONTENT_TYPE, "application/json")
        .body(body_bytes);
    if let Some(tok) = auth_token {
        req = req.header("Authorization", format!("Bearer {tok}"));
    }
    let t0 = Instant::now();
    let resp = req.send().await.map_err(|e| {
        CliError::Runtime(format!("Hosted raycast request to '{endpoint}' failed: {e}"))
    })?;
    let code = resp.status().as_u16();
    let cache_status = parse_cache_status_header(resp.headers());
    let bytes = resp.bytes().await.map_err(|e| {
        CliError::Runtime(format!(
            "Failed reading hosted raycast response from '{endpoint}': {e}"
        ))
    })?;
    let latency_ms = (t0.elapsed().as_secs_f64() * 1000.0 * 100.0).round() / 100.0;
    let parsed: serde_json::Value = serde_json::from_slice(&bytes).map_err(|e| {
        let preview = String::from_utf8_lossy(&bytes);
        CliError::Runtime(format!(
            "Invalid JSON response from '{endpoint}' (HTTP {code}): {e} ({})",
            preview.trim()
        ))
    })?;
    Ok((code, parsed, latency_ms, cache_status))
}

fn check_hosted_raycast_error_status(
    status_code: u16,
    body: &serde_json::Value,
) -> Result<(), CliError> {
    if status_code >= 400 && !is_hosted_raycast_unavailable(body) {
        let msg = body
            .get("error")
            .and_then(|v| v.as_str())
            .map(|s| s.to_string())
            .unwrap_or_else(|| {
                format!("hosted raycast failed with HTTP {status_code}: {body}")
            });
        return Err(if status_code == 400 || status_code == 422 {
            CliError::Usage(msg)
        } else {
            CliError::Runtime(msg)
        });
    }
    Ok(())
}

async fn execute_hosted_raycast_sweep(
    ray_args: &HostedRaycastArgs,
    b_values: &[Option<f64>],
    azimuth_values: &[Option<f64>],
    inclination_values: &[Option<f64>],
    local_state: Option<AppState>,
) -> Result<(Vec<HostedRaycastSweepEntry>, Option<String>), CliError> {
    let total = b_values
        .len()
        .saturating_mul(azimuth_values.len())
        .saturating_mul(inclination_values.len());
    let mut payloads = Vec::with_capacity(total);
    for &b_kpc in b_values {
        for &azimuth_deg in azimuth_values {
            for &inclination_deg in inclination_values {
                let req_body = build_hosted_raycast_request_body_with_overrides(
                    ray_args,
                    b_kpc,
                    azimuth_deg,
                    inclination_deg,
                )?;
                payloads.push((b_kpc, azimuth_deg, inclination_deg, req_body));
            }
        }
    }

    let fallback_object_id = ray_args.object_id.trim();
    let mut entries = Vec::with_capacity(payloads.len());

    if let Some(ref raw_url) = ray_args.url {
        let endpoint = resolve_hosted_raycast_endpoint(raw_url)?;
        let client = build_remote_http_client(ray_args.timeout_ms)?;
        let auth_token = resolve_remote_auth_token(ray_args.token.as_deref());
        for (b_kpc, azimuth_deg, inclination_deg, req_body) in payloads {
            let (code, body, latency_ms, cache_status) =
                send_hosted_raycast_http(&client, &endpoint, auth_token.as_deref(), &req_body)
                    .await?;
            check_hosted_raycast_error_status(code, &body)?;
            entries.push(build_hosted_raycast_sweep_entry(
                b_kpc,
                azimuth_deg,
                inclination_deg,
                fallback_object_id,
                code,
                body,
                Some(latency_ms),
                cache_status,
            ));
        }
        Ok((entries, Some(endpoint)))
    } else {
        let api = LocalApi::new(local_state.unwrap_or_else(local_app_state));
        for (b_kpc, azimuth_deg, inclination_deg, req_body) in payloads {
            let (code, body) =
                api.json("POST", "/api/hosted/raycast", Some(req_body)).await.map_err(CliError::Runtime)?;
            check_hosted_raycast_error_status(code, &body)?;
            entries.push(build_hosted_raycast_sweep_entry(
                b_kpc,
                azimuth_deg,
                inclination_deg,
                fallback_object_id,
                code,
                body,
                None,
                None,
            ));
        }
        Ok((entries, None))
    }
}

async fn run_hosted_raycast_command(ray_args: HostedRaycastArgs) -> Result<(), CliError> {
    let json = ray_args.json;
    if let Some(ref summary_json_path) = ray_args.summary_json {
        validate_hosted_summary_json_path(summary_json_path)?;
    }

    if ray_args.b_list.is_some()
        || ray_args.azimuth_list.is_some()
        || ray_args.inclination_list.is_some()
    {
        let b_values: Vec<Option<f64>> = if let Some(ref raw_b_list) = ray_args.b_list {
            parse_hosted_b_list(raw_b_list)?
                .into_iter()
                .map(Some)
                .collect()
        } else {
            vec![ray_args.b_kpc]
        };
        let azimuth_values: Vec<Option<f64>> =
            if let Some(ref raw_az_list) = ray_args.azimuth_list {
                parse_hosted_azimuth_list(raw_az_list)?
                    .into_iter()
                    .map(Some)
                    .collect()
            } else {
                vec![ray_args.azimuth_deg]
            };
        let inclination_values: Vec<Option<f64>> =
            if let Some(ref raw_inc_list) = ray_args.inclination_list {
                parse_hosted_inclination_list(raw_inc_list)?
                    .into_iter()
                    .map(Some)
                    .collect()
            } else {
                vec![ray_args.inclination_deg]
            };
        let (entries, endpoint) = execute_hosted_raycast_sweep(
            &ray_args,
            &b_values,
            &azimuth_values,
            &inclination_values,
            None,
        )
        .await?;
        if let Some(ref csv_path) = ray_args.csv_out {
            write_hosted_raycast_csv(csv_path, &entries)?;
        }
        let out_json = if json || ray_args.summary_json.is_some() {
            Some(hosted_raycast_sweep_to_json(&entries))
        } else {
            None
        };
        if let (Some(summary_json_path), Some(json_val)) =
            (ray_args.summary_json.as_ref(), out_json.as_ref())
        {
            write_hosted_raycast_summary_json(summary_json_path, json_val)?;
        }
        if json {
            let json_val = out_json.expect("sweep json computed");
            println!("{}", serde_json::to_string_pretty(&json_val)?);
        } else {
            println!(
                "{}",
                format_hosted_raycast_sweep_table(&entries, endpoint.as_deref())
            );
            if let Some(ref csv_path) = ray_args.csv_out {
                println!(
                    "CSV written: {} ({} rows)",
                    csv_path.display(),
                    entries.len()
                );
            }
            if let Some(ref summary_json_path) = ray_args.summary_json {
                println!(
                    "Summary JSON written: {} ({} entries)",
                    summary_json_path.display(),
                    entries.len()
                );
            }
        }
        return Ok(());
    }

    let req_body = build_hosted_raycast_request_body(&ray_args)?;
    let (status_code, body, remote_info) = if let Some(ref raw_url) = ray_args.url {
        let endpoint = resolve_hosted_raycast_endpoint(raw_url)?;
        let client = build_remote_http_client(ray_args.timeout_ms)?;
        let auth_token = resolve_remote_auth_token(ray_args.token.as_deref());
        let (code, parsed, latency_ms, cache_status) =
            send_hosted_raycast_http(&client, &endpoint, auth_token.as_deref(), &req_body).await?;
        (code, parsed, Some((endpoint, latency_ms, cache_status)))
    } else {
        let state = local_app_state();
        let (code, body) = invoke_local_api_json(state, "POST", "/api/hosted/raycast", Some(req_body))
            .await
            .map_err(CliError::Runtime)?;
        (code, body, None)
    };

    check_hosted_raycast_error_status(status_code, &body)?;

    if let Some(ref csv_path) = ray_args.csv_out {
        let (latency_ms, http_cache_status) = remote_info
            .as_ref()
            .map(|(_, lat, cs)| (Some(*lat), cs.clone()))
            .unwrap_or((None, None));
        let entry = build_hosted_raycast_sweep_entry(
            ray_args.b_kpc,
            ray_args.azimuth_deg,
            ray_args.inclination_deg,
            ray_args.object_id.trim(),
            status_code,
            body.clone(),
            latency_ms,
            http_cache_status,
        );
        write_hosted_raycast_csv(csv_path, &[entry])?;
    }
    if let Some(ref summary_json_path) = ray_args.summary_json {
        write_hosted_raycast_summary_json(summary_json_path, &body)?;
    }

    if json {
        println!("{}", serde_json::to_string_pretty(&body)?);
    } else {
        if let Some((endpoint, latency_ms, cache_status)) = remote_info {
            let meta = format_cache_latency_suffix(latency_ms, cache_status.as_deref());
            println!("Endpoint:  {endpoint} ({meta})");
        }
        println!("{}", format_hosted_raycast_summary(&body));
        if let Some(ref csv_path) = ray_args.csv_out {
            println!("CSV written: {} (1 row)", csv_path.display());
        }
        if let Some(ref summary_json_path) = ray_args.summary_json {
            println!("Summary JSON written: {}", summary_json_path.display());
        }
    }
    Ok(())
}

#[allow(clippy::too_many_arguments)]
async fn write_raycast_spectrum_output(
    path: &Path,
    export_ion: &str,
    meta: &cgs_core::SnapshotMeta,
    resolving_power: f64,
    snr: f64,
    estimator: &str,
    cold_phase: &str,
    spectra: &[cgs_core::IonSpectrum],
) -> Result<(usize, &'static str), CliError> {
    let needle: String = export_ion
        .trim()
        .to_ascii_lowercase()
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .collect();
    let sp = spectra
        .iter()
        .find(|s| {
            let norm_label: String = s
                .label
                .to_ascii_lowercase()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect();
            let norm_canon: String = s
                .ion
                .spec()
                .name
                .to_ascii_lowercase()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric())
                .collect();
            norm_label == needle || norm_canon == needle || norm_label.starts_with(&needle)
        })
        .ok_or_else(|| {
            CliError::Usage(format!(
                "Unknown --export-ion '{export_ion}'; expected e.g. HI, MgII, CIV, OVI"
            ))
        })?;
    let ext = path
        .extension()
        .and_then(|s| s.to_str())
        .map(|s| s.to_ascii_lowercase())
        .unwrap_or_default();
    let (fmt, fmt_label) = if ext == "fits" || ext == "fit" {
        ("fits", "FITS")
    } else {
        ("ascii", "ASCII")
    };
    let payload = serde_json::json!({
        "format": fmt,
        "object": meta.name,
        "ion": sp.label,
        "lambda_rest_a": sp.lambda_a,
        "redshift": meta.redshift,
        "resolving_power": resolving_power,
        "snr": snr,
        "b_turb_kms": sp.b_turb_kms,
        "estimator": estimator,
        "cold_phase": cold_phase,
        "vel_kms": sp.velocity_kms,
        "flux": sp.flux_lsf,
        "tau": sp.tau,
    });
    let state = local_app_state();
    let (code, _, bytes) =
        invoke_local_api_bytes(state, "POST", "/api/spectrum/export", Some(payload))
            .await
            .map_err(CliError::Runtime)?;
    if code >= 400 {
        let msg = serde_json::from_slice::<serde_json::Value>(&bytes)
            .ok()
            .and_then(|v| v.get("error").and_then(|e| e.as_str()).map(String::from))
            .unwrap_or_else(|| format!("/api/spectrum/export failed with HTTP {code}"));
        return Err(CliError::Runtime(msg));
    }
    std::fs::write(path, &bytes).map_err(|e| {
        CliError::Runtime(format!(
            "Failed to write spectrum export '{}': {e}",
            path.display()
        ))
    })?;
    Ok((bytes.len(), fmt_label))
}

async fn run_envs_command(args: EnvsArgs) -> Result<(), CliError> {
    let EnvsArgs { command, json } = args;
    let state = local_app_state();
    match command {
        EnvsSubcommand::Status { sizes } => {
            let mgr = state.envs.clone();
            let status = tokio::task::spawn_blocking(move || mgr.status(sizes))
                .await
                .map_err(|e| CliError::Runtime(e.to_string()))?;
            if json {
                println!("{}", serde_json::to_string_pretty(&status)?);
            } else {
                let root = status
                    .get("root")
                    .and_then(|v| v.as_str())
                    .unwrap_or("<unavailable>");
                let uv = status
                    .get("uv")
                    .and_then(|v| v.as_str())
                    .unwrap_or("<bootstrap/not-installed>");
                let py = status
                    .get("python")
                    .and_then(|v| v.as_str())
                    .unwrap_or("3.12");
                println!("=== HaloSight Managed Toolkit Environments ===");
                println!("Root: {root} | Python: {py} | uv: {uv}");
                if let Some(groups) = status.get("groups").and_then(|v| v.as_array()) {
                    for g in groups {
                        let id = g.get("id").and_then(|v| v.as_str()).unwrap_or("?");
                        let st = g.get("state").and_then(|v| v.as_str()).unwrap_or("?");
                        let n_pkgs = g
                            .get("locked_packages")
                            .and_then(|v| v.as_u64())
                            .unwrap_or(0);
                        let desc = g
                            .get("description")
                            .and_then(|v| v.as_str())
                            .unwrap_or("");
                        println!("  {id:<8} [{st:<16}] ({n_pkgs} locked pkgs) {desc}");
                    }
                }
            }
        }
        EnvsSubcommand::Install { .. }
        | EnvsSubcommand::Update { .. }
        | EnvsSubcommand::Repair { .. } => {
            let (action, group) = match command {
                EnvsSubcommand::Install { group } => ("install", group),
                EnvsSubcommand::Update { group } => ("update", group),
                EnvsSubcommand::Repair { group } => ("repair", group),
                _ => unreachable!(),
            };
            let op_id = state
                .envs
                .start(&group, action)
                .await
                .map_err(|(code, msg)| {
                    if code.as_u16() == 404 || code.as_u16() == 400 {
                        CliError::Usage(msg)
                    } else {
                        CliError::Runtime(msg)
                    }
                })?;
            let log_path = state.envs.op_log_path(&op_id);
            let mut offset = 0usize;
            let mut pending = String::new();
            let mut done_ev: Option<serde_json::Value> = None;
            loop {
                let running = state.envs.is_running(&op_id);
                if let Some(ref lp) = log_path {
                    if let Ok(bytes) = tokio::fs::read(lp).await {
                        if bytes.len() > offset {
                            pending.push_str(&String::from_utf8_lossy(&bytes[offset..]));
                            offset = bytes.len();
                        }
                    }
                }
                while let Some(nl) = pending.find('\n') {
                    let line: String = pending.drain(..=nl).collect();
                    if let Ok(ev) = serde_json::from_str::<serde_json::Value>(&line) {
                        if !json {
                            match ev.get("t").and_then(|v| v.as_str()) {
                                Some("phase") => {
                                    let ph = ev
                                        .get("phase")
                                        .and_then(|v| v.as_str())
                                        .unwrap_or("");
                                    eprintln!("[env:{group}] phase: {ph}");
                                }
                                Some("log") => {
                                    if let Some(msg) = ev.get("line").and_then(|v| v.as_str()) {
                                        eprintln!("{msg}");
                                    }
                                }
                                _ => {}
                            }
                        }
                        if ev.get("t").and_then(|v| v.as_str()) == Some("done") {
                            done_ev = Some(ev);
                        }
                    }
                }
                if done_ev.is_some() || !running {
                    break;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            }
            let done = done_ev.unwrap_or_else(|| {
                serde_json::json!({
                    "t": "done",
                    "ok": false,
                    "error": "Environment operation stopped without a completion record"
                })
            });
            let ok = done.get("ok").and_then(|v| v.as_bool()).unwrap_or(false);
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "ok": ok,
                        "group": group,
                        "action": action,
                        "op_id": op_id,
                        "done": done,
                    }))?
                );
            } else if ok {
                println!("Environment '{group}' {action} succeeded (op {op_id}).");
            }
            if !ok {
                let err_msg = done
                    .get("error")
                    .and_then(|v| v.as_str())
                    .unwrap_or("environment operation failed");
                return Err(CliError::Runtime(err_msg.to_string()));
            }
        }
        EnvsSubcommand::Remove { group } => {
            let mgr = state.envs.clone();
            let g = group.clone();
            let freed = tokio::task::spawn_blocking(move || mgr.remove(&g))
                .await
                .map_err(|e| CliError::Runtime(e.to_string()))?
                .map_err(|(code, msg)| {
                    if code.as_u16() == 404 || code.as_u16() == 400 {
                        CliError::Usage(msg)
                    } else {
                        CliError::Runtime(msg)
                    }
                })?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "ok": true,
                        "group": group,
                        "freed_bytes": freed,
                    }))?
                );
            } else {
                println!("Removed environment '{group}' (freed {freed} bytes).");
            }
        }
        EnvsSubcommand::ClearCache => {
            let mgr = state.envs.clone();
            let freed = tokio::task::spawn_blocking(move || mgr.clear_cache())
                .await
                .map_err(|e| CliError::Runtime(e.to_string()))?
                .map_err(|(_, msg)| CliError::Runtime(msg))?;
            if json {
                println!(
                    "{}",
                    serde_json::to_string_pretty(&serde_json::json!({
                        "ok": true,
                        "freed_bytes": freed,
                    }))?
                );
            } else {
                println!("Cleared uv download cache (freed {freed} bytes).");
            }
        }
    }
    Ok(())
}

fn parse_lab_opt_value(raw: &str) -> serde_json::Value {
    let trimmed = raw.trim();
    if trimmed == "true" {
        return serde_json::Value::Bool(true);
    }
    if trimmed == "false" {
        return serde_json::Value::Bool(false);
    }
    if let Ok(i) = trimmed.parse::<i64>() {
        return serde_json::json!(i);
    }
    if let Ok(f) = trimmed.parse::<f64>() {
        if f.is_finite() {
            return serde_json::json!(f);
        }
    }
    serde_json::Value::String(raw.to_string())
}

fn check_local_api_status(code: u16, body: &serde_json::Value, context: &str) -> Result<(), CliError> {
    if code >= 400 {
        let msg = body
            .get("error")
            .and_then(|v| v.as_str())
            .map(ToString::to_string)
            .unwrap_or_else(|| format!("{context} failed with HTTP {code}: {body}"));
        return Err(if matches!(code, 400 | 404 | 413 | 422) {
            CliError::Usage(msg)
        } else {
            CliError::Runtime(msg)
        });
    }
    Ok(())
}

async fn run_labs_command(args: LabsArgs) -> Result<(), CliError> {
    let LabsArgs { command, json } = args;
    let state = local_app_state();
    match command {
        LabsSubcommand::List => {
            let (code, body) = invoke_local_api_json(state, "GET", "/api/labs", None)
                .await
                .map_err(CliError::Runtime)?;
            check_local_api_status(code, &body, "labs list")?;
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let labs = body
                    .get("labs")
                    .and_then(|v| v.as_array())
                    .map(|a| a.as_slice())
                    .unwrap_or(&[]);
                println!("=== HaloSight Real-Tool Labs ({}) ===", labs.len());
                for lab in labs {
                    let id = lab.get("id").and_then(|v| v.as_str()).unwrap_or("?");
                    let name = lab.get("name").and_then(|v| v.as_str()).unwrap_or(id);
                    let eng = &lab["engine"];
                    let avail = eng
                        .get("available")
                        .and_then(|v| v.as_bool())
                        .unwrap_or(false);
                    let ver = eng.get("version").and_then(|v| v.as_str()).unwrap_or("");
                    let env_grp = eng
                        .get("env")
                        .and_then(|v| v.as_str())
                        .unwrap_or("default");
                    let badge = if avail {
                        format!("upstream {ver} (env={env_grp})")
                    } else {
                        format!("upstream absent (needs env={env_grp})")
                    };
                    println!("  {id:<16} [{badge}] — {name}");
                }
            }
        }
        LabsSubcommand::Inspect { toolkit } => {
            let norm = toolkit.trim().to_ascii_lowercase();
            let (code, body) = invoke_local_api_json(state, "GET", &format!("/api/labs/{norm}"), None)
                .await
                .map_err(CliError::Runtime)?;
            check_local_api_status(code, &body, "labs inspect")?;
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let m = &body["manifest"];
                let eng = &body["engine"];
                let name = m.get("name").and_then(|v| v.as_str()).unwrap_or(&norm);
                let summary = m.get("summary").and_then(|v| v.as_str()).unwrap_or("");
                let avail = eng
                    .get("available")
                    .and_then(|v| v.as_bool())
                    .unwrap_or(false);
                let ver = eng.get("version").and_then(|v| v.as_str()).unwrap_or("none");
                let env_name = m.get("env").and_then(|v| v.as_str()).unwrap_or("default");
                println!("=== Lab: {name} ({norm}) ===");
                println!("Summary:  {summary}");
                println!("Engine:   available={avail} | version={ver} | env={env_name}");
                if let Some(actions) = m.get("actions").and_then(|v| v.as_array()) {
                    let ids: Vec<&str> = actions
                        .iter()
                        .filter_map(|a| a.get("id").and_then(|v| v.as_str()))
                        .collect();
                    println!("Actions:  {}", ids.join(", "));
                }
                if let Some(inputs) = m.get("inputs").and_then(|v| v.as_array()) {
                    for inp in inputs {
                        let iid = inp.get("id").and_then(|v| v.as_str()).unwrap_or("?");
                        let kind = inp.get("kind").and_then(|v| v.as_str()).unwrap_or("?");
                        let req = inp
                            .get("required")
                            .and_then(|v| v.as_bool())
                            .unwrap_or(false);
                        println!("Input:    {iid} ({kind}, required={req})");
                    }
                }
            }
        }
        LabsSubcommand::Run {
            toolkit,
            action,
            inputs,
            options,
            opts,
            session_id,
            timeout_s,
            export_zip,
            no_wait,
        } => {
            let norm = toolkit.trim().to_ascii_lowercase();
            let sid = session_id.unwrap_or_else(|| {
                let ms = SystemTime::now()
                    .duration_since(UNIX_EPOCH)
                    .map(|d| d.as_millis())
                    .unwrap_or(0);
                format!("cli-{ms}-{}", std::process::id())
            });
            let api = LocalApi::new(state);
            let mut input_map = serde_json::Map::new();
            for item in inputs {
                let Some((slot, val)) = item.split_once('=') else {
                    return Err(CliError::Usage(format!(
                        "Invalid --input '{item}'; expected SLOT=REF_OR_PATH"
                    )));
                };
                let slot_trim = slot.trim();
                let val_trim = val.trim();
                if slot_trim.is_empty() || val_trim.is_empty() {
                    return Err(CliError::Usage(format!(
                        "Invalid --input '{item}'; slot and value must be non-empty"
                    )));
                }
                let resolved_ref = if val_trim == "example"
                    || val_trim.starts_with("session:")
                    || val_trim.starts_with("path:")
                {
                    val_trim.to_string()
                } else {
                    let file_path = Path::new(val_trim);
                    let raw_bytes = std::fs::read(file_path).map_err(|e| {
                        CliError::Usage(format!("Failed to read --input file '{val_trim}': {e}"))
                    })?;
                    let fname = file_path
                        .file_name()
                        .and_then(|n| n.to_str())
                        .unwrap_or("input.dat");
                    let uri = format!(
                        "/api/labs/sessions/{}/inputs/{}?toolkit={}&name={}",
                        percent_encode_uri_component(&sid),
                        percent_encode_uri_component(slot_trim),
                        percent_encode_uri_component(&norm),
                        percent_encode_uri_component(fname),
                    );
                    let (ucode, _, ubytes) =
                        api.raw("POST", &uri, None, raw_bytes).await.map_err(CliError::Runtime)?;
                    let ujson: serde_json::Value = serde_json::from_slice(&ubytes)
                        .unwrap_or_else(|_| serde_json::json!({}));
                    check_local_api_status(ucode, &ujson, "lab input upload")?;
                    ujson
                        .get("ref")
                        .and_then(|v| v.as_str())
                        .ok_or_else(|| {
                            CliError::Runtime("Upload response missing 'ref'".to_string())
                        })?
                        .to_string()
                };
                input_map.insert(slot_trim.to_string(), serde_json::Value::String(resolved_ref));
            }
            let mut opt_map = match options {
                Some(ref raw_opt) => {
                    let parsed = parse_toolkit_payload(Some(raw_opt))?;
                    parsed
                        .as_object()
                        .cloned()
                        .ok_or_else(|| CliError::Usage("--options must be a JSON object".into()))?
                }
                None => serde_json::Map::new(),
            };
            for kv in opts {
                let Some((k, v)) = kv.split_once('=') else {
                    return Err(CliError::Usage(format!(
                        "Invalid --opt '{kv}'; expected KEY=VALUE"
                    )));
                };
                opt_map.insert(k.trim().to_string(), parse_lab_opt_value(v));
            }
            let mut run_body = serde_json::json!({
                "toolkit": norm,
                "action": action,
                "session_id": sid,
                "inputs": input_map,
                "options": opt_map,
                "target": "local",
            });
            if let Some(ts) = timeout_s {
                run_body["timeout_s"] = serde_json::json!(ts);
            }
            let (code, start_body) =
                api.json("POST", "/api/labs/run", Some(run_body)).await.map_err(CliError::Runtime)?;
            check_local_api_status(code, &start_body, "labs run")?;
            let job_id = start_body
                .get("job_id")
                .and_then(|v| v.as_str())
                .ok_or_else(|| CliError::Runtime("labs run response missing job_id".into()))?
                .to_string();

            if no_wait {
                if json {
                    println!("{}", serde_json::to_string_pretty(&start_body)?);
                } else {
                    println!("Queued lab job {job_id} ({norm}:{action})");
                }
                return Ok(());
            }

            let mut final_view = loop {
                let (jcode, jbody) = api
                    .json("GET", &format!("/api/labs/jobs/{job_id}"), None)
                    .await
                    .map_err(CliError::Runtime)?;
                check_local_api_status(jcode, &jbody, "labs job status")?;
                let st = jbody["job"]["status"].as_str().unwrap_or("");
                if matches!(st, "succeeded" | "failed" | "cancelled" | "interrupted") {
                    break jbody;
                }
                tokio::time::sleep(std::time::Duration::from_millis(100)).await;
            };

            if let Some(zip_path) = export_zip.as_deref() {
                let (zcode, _, zbytes) = api
                    .bytes("GET", &format!("/api/labs/jobs/{job_id}/export"), None)
                    .await
                    .map_err(CliError::Runtime)?;
                if zcode >= 400 {
                    return Err(CliError::Runtime(format!(
                        "Failed to export job '{job_id}' bundle (HTTP {zcode})"
                    )));
                }
                std::fs::write(zip_path, &zbytes).map_err(|e| {
                    CliError::Runtime(format!(
                        "Failed to write lab export '{}': {e}",
                        zip_path.display()
                    ))
                })?;
                if let Some(obj) = final_view.as_object_mut() {
                    obj.insert(
                        "exported".to_string(),
                        serde_json::json!({
                            "path": zip_path.display().to_string(),
                            "bytes": zbytes.len(),
                            "format": "hslab.zip",
                        }),
                    );
                }
            }

            let status_str = final_view["job"]["status"].as_str().unwrap_or("unknown");
            if json {
                println!("{}", serde_json::to_string_pretty(&final_view)?);
            } else {
                println!("=== Lab Job {job_id} ({norm}:{action}) [{status_str}] ===");
                if let Some(engines) = final_view.get("engines").and_then(|v| v.as_array()) {
                    for e in engines {
                        let step = e.get("step").and_then(|v| v.as_str()).unwrap_or("step");
                        let pkg = e.get("package").and_then(|v| v.as_str()).unwrap_or("?");
                        let ver = e.get("version").and_then(|v| v.as_str()).unwrap_or("?");
                        println!("Engine: {step} -> {pkg} {ver}");
                    }
                }
                if let Some(arts) = final_view.get("artifacts").and_then(|v| v.as_array()) {
                    println!("Artifacts ({}):", arts.len());
                    for a in arts {
                        let p = a.get("path").and_then(|v| v.as_str()).unwrap_or("?");
                        let l = a.get("label").and_then(|v| v.as_str()).unwrap_or("");
                        println!("  {p} — {l}");
                    }
                }
            }
            if status_str != "succeeded" {
                let err_msg = final_view["job"]["error"]
                    .as_str()
                    .unwrap_or("lab job did not succeed");
                return Err(CliError::Runtime(err_msg.to_string()));
            }
        }
        LabsSubcommand::Jobs => {
            let (code, body) = invoke_local_api_json(state, "GET", "/api/labs/jobs", None)
                .await
                .map_err(CliError::Runtime)?;
            check_local_api_status(code, &body, "labs jobs")?;
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let jobs = body
                    .get("jobs")
                    .and_then(|v| v.as_array())
                    .map(|a| a.as_slice())
                    .unwrap_or(&[]);
                println!("=== HaloSight Lab Jobs ({}) ===", jobs.len());
                for j in jobs {
                    let id = j.get("job_id").and_then(|v| v.as_str()).unwrap_or("?");
                    let tk = j.get("toolkit").and_then(|v| v.as_str()).unwrap_or("?");
                    let act = j.get("action").and_then(|v| v.as_str()).unwrap_or("?");
                    let st = j.get("status").and_then(|v| v.as_str()).unwrap_or("?");
                    println!("  {id} | {tk}:{act} | {st}");
                }
            }
        }
        LabsSubcommand::Job {
            job_id,
            log,
            export_zip,
            cancel,
        } => {
            if cancel {
                let (code, body) = invoke_local_api_json(
                    state.clone(),
                    "POST",
                    &format!("/api/labs/jobs/{job_id}/cancel"),
                    None,
                )
                .await
                .map_err(CliError::Runtime)?;
                check_local_api_status(code, &body, "labs job cancel")?;
                if json {
                    println!("{}", serde_json::to_string_pretty(&body)?);
                } else {
                    println!("Cancel requested for {job_id}.");
                }
                return Ok(());
            }
            if log {
                let (code, _, bytes) = invoke_local_api_bytes(
                    state.clone(),
                    "GET",
                    &format!("/api/labs/jobs/{job_id}/log"),
                    None,
                )
                .await
                .map_err(CliError::Runtime)?;
                if code >= 400 {
                    return Err(CliError::Usage(format!("Lab job '{job_id}' not found")));
                }
                let log_text = String::from_utf8_lossy(&bytes);
                if json {
                    println!(
                        "{}",
                        serde_json::to_string_pretty(&serde_json::json!({
                            "job_id": job_id,
                            "log": log_text,
                        }))?
                    );
                } else {
                    print!("{log_text}");
                }
                return Ok(());
            }
            let exported_zip = if let Some(zip_path) = export_zip.as_deref() {
                let (zcode, _, zbytes) = invoke_local_api_bytes(
                    state.clone(),
                    "GET",
                    &format!("/api/labs/jobs/{job_id}/export"),
                    None,
                )
                .await
                .map_err(CliError::Runtime)?;
                if zcode >= 400 {
                    return Err(CliError::Usage(format!(
                        "Failed to export lab job '{job_id}' (HTTP {zcode})"
                    )));
                }
                std::fs::write(zip_path, &zbytes).map_err(|e| {
                    CliError::Runtime(format!(
                        "Failed to write lab export '{}': {e}",
                        zip_path.display()
                    ))
                })?;
                if !json {
                    println!("Wrote {} ({} bytes)", zip_path.display(), zbytes.len());
                }
                Some((zip_path.display().to_string(), zbytes.len()))
            } else {
                None
            };
            let (code, mut body) = invoke_local_api_json(
                state,
                "GET",
                &format!("/api/labs/jobs/{job_id}"),
                None,
            )
            .await
            .map_err(CliError::Runtime)?;
            check_local_api_status(code, &body, "labs job")?;
            if let Some((path_str, bytes_len)) = exported_zip {
                if let Some(obj) = body.as_object_mut() {
                    obj.insert(
                        "exported".to_string(),
                        serde_json::json!({
                            "path": path_str,
                            "bytes": bytes_len,
                            "format": "hslab.zip",
                        }),
                    );
                }
            }
            if json {
                println!("{}", serde_json::to_string_pretty(&body)?);
            } else {
                let tk = body["job"]["toolkit"].as_str().unwrap_or("?");
                let act = body["job"]["action"].as_str().unwrap_or("?");
                let st = body["job"]["status"].as_str().unwrap_or("?");
                println!("Job {job_id} ({tk}:{act}) [{st}]");
            }
        }
    }
    Ok(())
}

fn collapse_whitespace(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

fn escape_zsh_desc(text: &str) -> String {
    collapse_whitespace(text)
        .replace('\\', "\\\\")
        .replace('\'', "'\\''")
        .replace('[', "\\[")
        .replace(']', "\\]")
        .replace(':', "\\:")
}

fn escape_fish_single_quoted(text: &str) -> String {
    collapse_whitespace(text)
        .replace('\\', "\\\\")
        .replace('\'', "\\'")
}

fn collect_visible_subcommands(cmd: &clap::Command) -> Vec<&clap::Command> {
    cmd.get_subcommands()
        .filter(|sub| !sub.is_hide_set() && sub.get_name() != "help")
        .collect()
}

fn collect_arg_flags(cmd: &clap::Command) -> Vec<String> {
    let mut flags = Vec::new();
    for arg in cmd.get_arguments() {
        if arg.is_hide_set() || arg.is_positional() {
            continue;
        }
        if let Some(short) = arg.get_short() {
            flags.push(format!("-{short}"));
        }
        if let Some(long) = arg.get_long() {
            flags.push(format!("--{long}"));
        }
    }
    flags
}

fn collect_positional_possible_values(cmd: &clap::Command) -> Vec<String> {
    let mut vals = Vec::new();
    for arg in cmd.get_arguments() {
        if arg.is_hide_set() || !arg.is_positional() {
            continue;
        }
        for pv in arg.get_possible_values() {
            if !pv.is_hide_set() {
                vals.push(pv.get_name().to_string());
            }
        }
    }
    vals
}

fn generate_bash_completions(cmd: &clap::Command) -> String {
    let subcommands = collect_visible_subcommands(cmd);
    let sub_names: Vec<&str> = subcommands.iter().map(|s| s.get_name()).collect();
    let global_opts = collect_arg_flags(cmd).join(" ");

    let mut out = String::new();
    out.push_str("# Bash completion for cgs (HaloSight CLI)\n");
    out.push_str("# Generated dynamically by `cgs completions bash`\n");
    out.push_str("# Install: eval \"$(cgs completions bash)\"\n\n");
    out.push_str("_cgs_completions() {\n");
    out.push_str("    local i cur prev opts cmd subcommands\n");
    out.push_str("    COMPREPLY=()\n");
    out.push_str("    cur=\"${COMP_WORDS[COMP_CWORD]}\"\n");
    out.push_str("    prev=\"${COMP_WORDS[COMP_CWORD-1]}\"\n");
    out.push_str("    cmd=\"\"\n");
    out.push_str(&format!("    opts=\"{global_opts}\"\n"));
    out.push_str(&format!("    subcommands=\"{}\"\n\n", sub_names.join(" ")));
    out.push_str("    for ((i=1; i < COMP_CWORD; i++)); do\n");
    out.push_str("        case \"${COMP_WORDS[i]}\" in\n");
    out.push_str("            -*)\n");
    out.push_str("                ;;\n");
    out.push_str("            *)\n");
    out.push_str("                cmd=\"${COMP_WORDS[i]}\"\n");
    out.push_str("                break\n");
    out.push_str("                ;;\n");
    out.push_str("        esac\n");
    out.push_str("    done\n\n");
    out.push_str("    if [[ -z \"${cmd}\" ]]; then\n");
    out.push_str("        if [[ \"${cur}\" == -* ]]; then\n");
    out.push_str("            COMPREPLY=( $(compgen -W \"${opts}\" -- \"${cur}\") )\n");
    out.push_str("        else\n");
    out.push_str("            COMPREPLY=( $(compgen -W \"${subcommands}\" -- \"${cur}\") )\n");
    out.push_str("        fi\n");
    out.push_str("        return 0\n");
    out.push_str("    fi\n\n");
    out.push_str("    case \"${cmd}\" in\n");

    for sub in &subcommands {
        let name = sub.get_name();
        let flags = collect_arg_flags(sub);
        let nested_subs: Vec<&str> = collect_visible_subcommands(sub)
            .into_iter()
            .map(|s| s.get_name())
            .collect();
        let mut pos_vals = collect_positional_possible_values(sub);
        for ns in &nested_subs {
            if !pos_vals.iter().any(|v| v == ns) {
                pos_vals.push((*ns).to_string());
            }
        }
        out.push_str(&format!("        {name})\n"));
        if !pos_vals.is_empty() {
            out.push_str(&format!(
                "            local cmd_opts=\"{}\"\n",
                flags.join(" ")
            ));
            out.push_str(&format!(
                "            local pos_vals=\"{}\"\n",
                pos_vals.join(" ")
            ));
            out.push_str("            if [[ \"${cur}\" == -* ]]; then\n");
            out.push_str(
                "                COMPREPLY=( $(compgen -W \"${cmd_opts}\" -- \"${cur}\") )\n",
            );
            out.push_str("            else\n");
            out.push_str(
                "                COMPREPLY=( $(compgen -W \"${pos_vals}\" -- \"${cur}\") )\n",
            );
            out.push_str("            fi\n");
        } else {
            out.push_str(&format!(
                "            local cmd_opts=\"{}\"\n",
                flags.join(" ")
            ));
            out.push_str(
                "            COMPREPLY=( $(compgen -W \"${cmd_opts}\" -- \"${cur}\") )\n",
            );
        }
        out.push_str("            return 0\n");
        out.push_str("            ;;\n");
    }

    out.push_str("    esac\n");
    out.push_str("}\n\n");
    out.push_str("complete -F _cgs_completions -o bashdefault -o default cgs\n");
    out
}

fn format_zsh_arg_spec(arg: &clap::Arg) -> Option<String> {
    if arg.is_hide_set() || arg.is_positional() {
        return None;
    }
    let short = arg.get_short();
    let long = arg.get_long();
    let desc = arg
        .get_help()
        .map(|h| escape_zsh_desc(&h.to_string()))
        .unwrap_or_default();
    let takes_value = arg.get_action().takes_values();
    let value_suffix = if takes_value {
        let pvs: Vec<String> = arg
            .get_possible_values()
            .into_iter()
            .filter(|pv| !pv.is_hide_set())
            .map(|pv| pv.get_name().to_string())
            .collect();
        if pvs.is_empty() {
            ":value:".to_string()
        } else {
            format!(":value:({})", pvs.join(" "))
        }
    } else {
        String::new()
    };

    match (short, long) {
        (Some(s), Some(l)) => Some(format!(
            "'(-{s} --{l})'{{-{s},--{l}}}'[{desc}]{value_suffix}'"
        )),
        (None, Some(l)) => Some(format!("'--{l}[{desc}]{value_suffix}'")),
        (Some(s), None) => Some(format!("'-{s}[{desc}]{value_suffix}'")),
        (None, None) => None,
    }
}

fn generate_zsh_completions(cmd: &clap::Command) -> String {
    let subcommands = collect_visible_subcommands(cmd);

    let mut out = String::new();
    out.push_str("#compdef cgs\n");
    out.push_str("# Zsh completion for cgs (HaloSight CLI)\n");
    out.push_str("# Generated dynamically by `cgs completions zsh`\n");
    out.push_str("# Install: eval \"$(cgs completions zsh)\"\n\n");
    out.push_str("_cgs() {\n");
    out.push_str("    local -a commands\n");
    out.push_str("    commands=(\n");
    for sub in &subcommands {
        let name = sub.get_name();
        let about = sub
            .get_about()
            .map(|a| escape_zsh_desc(&a.to_string()))
            .unwrap_or_default();
        out.push_str(&format!("        '{name}:{about}'\n"));
    }
    out.push_str("    )\n\n");
    out.push_str("    _arguments -C \\\n");
    for arg in cmd.get_arguments() {
        if let Some(spec) = format_zsh_arg_spec(arg) {
            out.push_str(&format!("        {spec} \\\n"));
        }
    }
    out.push_str("        '1:command:->cmd' \\\n");
    out.push_str("        '*::arg:->args'\n\n");
    out.push_str("    case \"$state\" in\n");
    out.push_str("        cmd)\n");
    out.push_str("            _describe -t commands 'cgs command' commands\n");
    out.push_str("            ;;\n");
    out.push_str("        args)\n");
    out.push_str("            case \"${words[1]}\" in\n");

    for sub in &subcommands {
        let name = sub.get_name();
        out.push_str(&format!("                {name})\n"));
        let mut specs: Vec<String> = Vec::new();
        let mut pos_idx = 1usize;
        for arg in sub.get_arguments() {
            if arg.is_hide_set() {
                continue;
            }
            if arg.is_positional() {
                let pvs: Vec<String> = arg
                    .get_possible_values()
                    .into_iter()
                    .filter(|pv| !pv.is_hide_set())
                    .map(|pv| pv.get_name().to_string())
                    .collect();
                let label = arg.get_id().as_str();
                if pvs.is_empty() {
                    specs.push(format!("'{pos_idx}:{label}:'"));
                } else {
                    specs.push(format!("'{pos_idx}:{label}:({})'", pvs.join(" ")));
                }
                pos_idx += 1;
            } else if let Some(spec) = format_zsh_arg_spec(arg) {
                specs.push(spec);
            }
        }
        let nested_subs: Vec<&str> = collect_visible_subcommands(sub)
            .into_iter()
            .map(|s| s.get_name())
            .collect();
        if !nested_subs.is_empty() {
            specs.push(format!("'{pos_idx}:subcommand:({})'", nested_subs.join(" ")));
        }
        if specs.is_empty() {
            out.push_str("                    _arguments\n");
        } else {
            out.push_str("                    _arguments \\\n");
            for (idx, spec) in specs.iter().enumerate() {
                if idx + 1 == specs.len() {
                    out.push_str(&format!("                        {spec}\n"));
                } else {
                    out.push_str(&format!("                        {spec} \\\n"));
                }
            }
        }
        out.push_str("                    ;;\n");
    }

    out.push_str("            esac\n");
    out.push_str("            ;;\n");
    out.push_str("    esac\n");
    out.push_str("}\n\n");
    out.push_str("if [ \"$funcstack[1]\" = \"_cgs\" ]; then\n");
    out.push_str("    _cgs \"$@\"\n");
    out.push_str("else\n");
    out.push_str("    compdef _cgs cgs\n");
    out.push_str("fi\n");
    out
}

fn generate_fish_completions(cmd: &clap::Command) -> String {
    let subcommands = collect_visible_subcommands(cmd);

    let mut out = String::new();
    out.push_str("# Fish completion for cgs (HaloSight CLI)\n");
    out.push_str("# Generated dynamically by `cgs completions fish`\n");
    out.push_str("# Install: cgs completions fish | source\n\n");

    out.push_str("# Global options\n");
    for arg in cmd.get_arguments() {
        if arg.is_hide_set() || arg.is_positional() {
            continue;
        }
        let mut line = String::from("complete -c cgs -n \"__fish_use_subcommand\"");
        if let Some(s) = arg.get_short() {
            line.push_str(&format!(" -s {s}"));
        }
        if let Some(l) = arg.get_long() {
            line.push_str(&format!(" -l {l}"));
        }
        if let Some(help) = arg.get_help() {
            line.push_str(&format!(
                " -d '{}'",
                escape_fish_single_quoted(&help.to_string())
            ));
        }
        out.push_str(&line);
        out.push('\n');
    }

    out.push_str("\n# Subcommands\n");
    for sub in &subcommands {
        let name = sub.get_name();
        let about = sub
            .get_about()
            .map(|a| escape_fish_single_quoted(&a.to_string()))
            .unwrap_or_default();
        out.push_str(&format!(
            "complete -c cgs -n \"__fish_use_subcommand\" -f -a \"{name}\" -d '{about}'\n"
        ));
    }

    for sub in &subcommands {
        let name = sub.get_name();
        out.push_str(&format!("\n# Subcommand: {name}\n"));
        let nested_subs = collect_visible_subcommands(sub);
        for ns in &nested_subs {
            let nname = ns.get_name();
            let nabout = ns
                .get_about()
                .map(|a| escape_fish_single_quoted(&a.to_string()))
                .unwrap_or_default();
            out.push_str(&format!(
                "complete -c cgs -n \"__fish_seen_subcommand_from {name}\" -f -a \"{nname}\" -d '{nabout}'\n"
            ));
        }
        let pos_vals = collect_positional_possible_values(sub);
        if !pos_vals.is_empty() {
            out.push_str(&format!(
                "complete -c cgs -n \"__fish_seen_subcommand_from {name}\" -f -a \"{}\"\n",
                pos_vals.join(" ")
            ));
        }
        for arg in sub.get_arguments() {
            if arg.is_hide_set() || arg.is_positional() {
                continue;
            }
            let mut line = format!(
                "complete -c cgs -n \"__fish_seen_subcommand_from {name}\""
            );
            if let Some(s) = arg.get_short() {
                line.push_str(&format!(" -s {s}"));
            }
            if let Some(l) = arg.get_long() {
                line.push_str(&format!(" -l {l}"));
            }
            if arg.get_action().takes_values() {
                line.push_str(" -r");
                let pvs: Vec<String> = arg
                    .get_possible_values()
                    .into_iter()
                    .filter(|pv| !pv.is_hide_set())
                    .map(|pv| pv.get_name().to_string())
                    .collect();
                if !pvs.is_empty() {
                    line.push_str(&format!(" -f -a \"{}\"", pvs.join(" ")));
                }
            }
            if let Some(help) = arg.get_help() {
                line.push_str(&format!(
                    " -d '{}'",
                    escape_fish_single_quoted(&help.to_string())
                ));
            }
            out.push_str(&line);
            out.push('\n');
        }
    }

    out
}

fn generate_shell_completions(shell: CompletionShell) -> String {
    let mut cmd = Cli::command();
    cmd.build();
    match shell {
        CompletionShell::Bash => generate_bash_completions(&cmd),
        CompletionShell::Zsh => generate_zsh_completions(&cmd),
        CompletionShell::Fish => generate_fish_completions(&cmd),
    }
}

fn parse_galax_ic_csv6(raw: &str) -> Result<cgs_core::galax_toolkit::GalaxInitialPhaseSpace, CliError> {
    let parts: Vec<f64> = raw
        .split(',')
        .map(|s| {
            s.trim()
                .parse::<f64>()
                .map_err(|_| CliError::Usage(format!("Invalid float in --ic '{raw}': '{s}'")))
        })
        .collect::<Result<Vec<_>, _>>()?;
    if parts.len() != 6 || parts.iter().any(|v| !v.is_finite()) {
        return Err(CliError::Usage(
            "--ic requires 6 finite comma-separated numbers: x,y,z,vx,vy,vz".to_string(),
        ));
    }
    Ok(cgs_core::galax_toolkit::GalaxInitialPhaseSpace {
        x_kpc: parts[0],
        y_kpc: parts[1],
        z_kpc: parts[2],
        vx_kms: parts[3],
        vy_kms: parts[4],
        vz_kms: parts[5],
    })
}

fn parse_galax_ic_file(path: &std::path::Path) -> Result<cgs_core::galax_toolkit::GalaxInitialPhaseSpace, CliError> {
    let text = std::fs::read_to_string(path)
        .map_err(|e| CliError::Usage(format!("Failed to read --ic-file '{}': {e}", path.display())))?;
    let trimmed = text.trim();
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: serde_json::Value = serde_json::from_str(trimmed)
            .map_err(|e| CliError::Usage(format!("Invalid JSON in --ic-file: {e}")))?;
        let obj = if let Some(arr) = val.as_array() {
            arr.first()
                .and_then(|v| v.as_object())
                .ok_or_else(|| CliError::Usage("JSON --ic-file array is empty".to_string()))?
        } else {
            val.as_object()
                .ok_or_else(|| CliError::Usage("JSON --ic-file must be an object or array".to_string()))?
        };
        let get = |keys: &[&str]| -> Result<f64, CliError> {
            for k in keys {
                if let Some(v) = obj.get(*k).and_then(|v| v.as_f64()) {
                    if v.is_finite() {
                        return Ok(v);
                    }
                }
            }
            Err(CliError::Usage(format!(
                "Missing finite numeric key {:?} in JSON --ic-file",
                keys[0]
            )))
        };
        return Ok(cgs_core::galax_toolkit::GalaxInitialPhaseSpace {
            x_kpc: get(&["x_kpc", "x"])?,
            y_kpc: get(&["y_kpc", "y"])?,
            z_kpc: get(&["z_kpc", "z"])?,
            vx_kms: get(&["vx_kms", "vx"])?,
            vy_kms: get(&["vy_kms", "vy"])?,
            vz_kms: get(&["vz_kms", "vz"])?,
        });
    }
    let mut lines = trimmed.lines().map(str::trim).filter(|l| !l.is_empty() && !l.starts_with('#'));
    let header_line = lines
        .next()
        .ok_or_else(|| CliError::Usage("--ic-file is empty".to_string()))?;
    let delim = if header_line.contains('\t') { '\t' } else { ',' };
    let cols: Vec<String> = header_line
        .split(delim)
        .map(|s| s.trim().trim_matches('"').to_ascii_lowercase())
        .collect();
    let find_col = |names: &[&str]| cols.iter().position(|c| names.iter().any(|n| c == n));
    if let (Some(ix), Some(iy), Some(iz), Some(ivx), Some(ivy), Some(ivz)) = (
        find_col(&["x_kpc", "x"]),
        find_col(&["y_kpc", "y"]),
        find_col(&["z_kpc", "z"]),
        find_col(&["vx_kms", "vx"]),
        find_col(&["vy_kms", "vy"]),
        find_col(&["vz_kms", "vz"]),
    ) {
        let row_line = lines
            .next()
            .ok_or_else(|| CliError::Usage("--ic-file has header but no data rows".to_string()))?;
        let vals: Vec<&str> = row_line.split(delim).map(|s| s.trim().trim_matches('"')).collect();
        let parse_at = |i: usize| -> Result<f64, CliError> {
            let s = vals
                .get(i)
                .ok_or_else(|| CliError::Usage("Row in --ic-file has too few columns".to_string()))?;
            let v = s
                .parse::<f64>()
                .map_err(|_| CliError::Usage(format!("Invalid float '{s}' in --ic-file")))?;
            if !v.is_finite() {
                return Err(CliError::Usage("Non-finite float in --ic-file".to_string()));
            }
            Ok(v)
        };
        return Ok(cgs_core::galax_toolkit::GalaxInitialPhaseSpace {
            x_kpc: parse_at(ix)?,
            y_kpc: parse_at(iy)?,
            z_kpc: parse_at(iz)?,
            vx_kms: parse_at(ivx)?,
            vy_kms: parse_at(ivy)?,
            vz_kms: parse_at(ivz)?,
        });
    }
    parse_galax_ic_csv6(header_line)
}

fn build_galax_request_from_args(
    args: &GalaxArgs,
) -> Result<cgs_core::galax_toolkit::GalaxToolkitRequest, CliError> {
    use cgs_core::galax_toolkit::{
        try_preset_request, GalaxIntegratorKind, StreamSprayMethod, GALAX_PRESET_IDS,
    };

    let mut req = try_preset_request(&args.preset).ok_or_else(|| {
        CliError::Usage(format!(
            "Invalid --preset '{}': expected one of {}",
            args.preset,
            GALAX_PRESET_IDS.join(", ")
        ))
    })?;
    let mut customized = false;
    if let Some(ref integ) = args.integrator {
        req.integrator = match integ.trim().to_ascii_lowercase().as_str() {
            "leapfrog" => GalaxIntegratorKind::Leapfrog,
            "yoshida4" => GalaxIntegratorKind::Yoshida4,
            other => {
                return Err(CliError::Usage(format!(
                    "Invalid --integrator '{other}': expected 'yoshida4' or 'leapfrog'"
                )));
            }
        };
    }
    if let Some(t) = args.t_total {
        req.t_total_gyr = t;
    }
    if let Some(n) = args.n_steps {
        req.n_steps = n;
    }
    if let Some(m) = args.m_vir {
        req.potential.halo_mvir_1e12 = m;
        customized = true;
    }
    if let Some(r) = args.r_s {
        req.potential.halo_rs_kpc = r;
        customized = true;
    }
    if let Some(c) = args.c_vir {
        req.potential.halo_c_vir = c;
        customized = true;
    }
    if let Some(qy) = args.qy {
        req.potential.halo_qy = qy;
        customized = true;
    }
    if let Some(qz) = args.qz {
        req.potential.halo_qz = qz;
        customized = true;
    }
    if let Some(ba) = args.bulge_a {
        req.potential.bulge_a_kpc = ba;
        customized = true;
    }
    if let Some(da) = args.disk_a {
        req.potential.disk_a_kpc = da;
        customized = true;
    }
    if let Some(db) = args.disk_b {
        req.potential.disk_b_kpc = db;
        customized = true;
    }
    if let Some(ref ic_path) = args.ic_file {
        req.initial = parse_galax_ic_file(ic_path)?;
        customized = true;
    }
    if let Some(ref ic_raw) = args.ic {
        req.initial = parse_galax_ic_csv6(ic_raw)?;
        customized = true;
    }
    if let Some(seed) = args.seed {
        req.stream.seed = seed;
    }
    if let Some(ref sm) = args.stream_method {
        req.stream.method = match sm.trim().to_ascii_lowercase().as_str() {
            "chen25" => StreamSprayMethod::Chen25,
            "fardal15" => StreamSprayMethod::Fardal15,
            other => {
                return Err(CliError::Usage(format!(
                    "Invalid --stream-method '{other}': expected 'chen25' or 'fardal15'"
                )));
            }
        };
    }
    if args.no_stream {
        req.stream.enabled = false;
    }
    if customized {
        req.preset_id = "custom".to_string();
    }
    Ok(req)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_format_kinematics_latex_unsaturated() {
        let kin_ovi = SpectrumKinematics {
            ew_ma: 142.6,
            ew_err_ma: 4.8,
            dv90_kms: 88.4,
            v05_kms: -32.1,
            v95_kms: 56.3,
            v_centroid_kms: 12.5,
            log_n_aod: 14.18,
            saturated: false,
            ..Default::default()
        };
        let kin_ovii = SpectrumKinematics {
            ew_ma: 6.45,
            ew_err_ma: 0.35,
            dv90_kms: 54.0,
            v05_kms: -30.0,
            v95_kms: 24.0,
            v_centroid_kms: -3.2,
            log_n_aod: 15.62,
            saturated: false,
            ..Default::default()
        };

        let table = format_kinematics_latex(
            "TNG50_sub488530",
            25.0,
            &[
                ("O VI", 1031.9261, 14.21, &kin_ovi),
                ("O VII", 21.602, 15.65, &kin_ovii),
            ],
        );

        assert!(table.contains("\\begin{tabular}{lrrrrrr}"));
        assert!(table.contains("\\end{tabular}"));
        assert!(table.contains("Ion & $\\lambda_0$ [\\AA] & $\\log N$ [cm$^{-2}$] & $W_r$ [m\\AA] & $\\Delta v_{90}$ [km\\,s$^{-1}$] & $\\bar{v}$ [km\\,s$^{-1}$] & $\\log N_{\\rm AOD}$ [cm$^{-2}$] \\\\"));
        assert!(table.contains("TNG50\\_sub488530"));
        assert!(table.contains("$b = 25.0\\,\\mathrm{kpc}$"));
        assert!(table.contains("O VI & 1031.93 & $14.21$ & $142.6 \\pm 4.8$ & $88.4$ & $+12.5$ & $14.18$ \\\\"));
        assert!(table.contains("O VII & 21.602 & $15.65$ & $6.45 \\pm 0.35$ & $54.0$ & $-3.2$ & $15.62$ \\\\"));
        assert!(!table.contains("$>14.18$"));
        assert!(!table.contains("$>15.62$"));
    }

    #[test]
    fn test_format_kinematics_latex_saturated_and_nondetection() {
        let kin_hi_sat = SpectrumKinematics {
            ew_ma: 618.2,
            ew_err_ma: 6.1,
            dv90_kms: 164.7,
            v05_kms: -90.2,
            v95_kms: 74.5,
            v_centroid_kms: -8.4,
            log_n_aod: 14.92,
            saturated: true,
            ..Default::default()
        };
        let kin_nondet = SpectrumKinematics::default();

        let table = format_kinematics_latex(
            "demo-cgm",
            125.4,
            &[
                ("H I", 1215.6701, 16.45, &kin_hi_sat),
                ("Fe XVII", 15.014, 0.0, &kin_nondet),
            ],
        );

        assert!(table.contains("$b = 125\\,\\mathrm{kpc}$"));
        assert!(
            table.contains("H I & 1215.67 & $16.45$ & $618.2 \\pm 6.1$ & $164.7$ & $-8.4$ & $>14.92$ \\\\"),
            "Saturated row must mark log N_AOD with `>`: {table}"
        );
        assert!(
            table.contains("Fe XVII & 15.014 & --- & $0.00 \\pm 0.00$ & --- & --- & --- \\\\"),
            "Non-detection row should render dashes cleanly: {table}"
        );
    }

    #[test]
    fn test_ray_impact_parameter_kpc() {
        let origin = [0.0, 0.0, 0.0];
        let b = ray_impact_parameter_kpc([25.0, 0.0, -200.0], [0.0, 0.0, 1.0], origin);
        assert!((b - 25.0).abs() < 1e-12);
        let b_diag = ray_impact_parameter_kpc([30.0, 40.0, -150.0], [0.0, 0.0, 2.0], origin);
        assert!((b_diag - 50.0).abs() < 1e-12);

        // Rigid translation invariance for an offset halo center
        let offset = [125.0, -80.0, 42.0];
        let b_off = ray_impact_parameter_kpc(
            [offset[0] + 25.0, offset[1], offset[2] - 200.0],
            [0.0, 0.0, 1.0],
            offset,
        );
        assert!((b_off - 25.0).abs() < 1e-12);

        let b_oblique_origin = ray_impact_parameter_kpc([10.0, 0.0, 0.0], [0.0, 1.0, 1.0], origin);
        let b_oblique_offset = ray_impact_parameter_kpc(
            [offset[0] + 10.0, offset[1], offset[2]],
            [0.0, 1.0, 1.0],
            offset,
        );
        assert!((b_oblique_origin - 10.0).abs() < 1e-12);
        assert!((b_oblique_offset - b_oblique_origin).abs() < 1e-12);

        // Degenerate zero direction falls back to Euclidean distance from center
        let b_zero = ray_impact_parameter_kpc(
            [offset[0] + 3.0, offset[1] + 4.0, offset[2]],
            [0.0, 0.0, 0.0],
            offset,
        );
        assert!((b_zero - 5.0).abs() < 1e-12);
    }

    fn translate_snapshot(base: &GasSnapshot, offset: [f64; 3]) -> GasSnapshot {
        let mut s = base.clone();
        let [dx, dy, dz] = [offset[0] as f32, offset[1] as f32, offset[2] as f32];
        for x in &mut s.x_kpc {
            *x += dx;
        }
        for y in &mut s.y_kpc {
            *y += dy;
        }
        for z in &mut s.z_kpc {
            *z += dz;
        }
        s.meta.center_kpc = offset;
        s
    }

    #[test]
    fn test_radial_stats_offset_center_translation_invariance() {
        let edges = vec![0.0, 50.0, 100.0, 150.0];
        let snap_origin = GasSnapshot::generate_synthetic_cgm(1500, 42);
        let stats_origin = run_radial_stats_on_snapshot(&snap_origin, "OVI", &edges, 13.5, 4, 300.0)
            .expect("origin radial-stats");

        for offset in [[125.0, -80.0, 42.0], [2500.0, -1800.0, 900.0]] {
            let snap_offset = translate_snapshot(&snap_origin, offset);
            assert_eq!(snap_offset.effective_center_kpc(), offset);

            let stats_offset =
                run_radial_stats_on_snapshot(&snap_offset, "OVI", &edges, 13.5, 4, 300.0)
                    .expect("offset radial-stats");

            assert_eq!(stats_offset.bins.len(), stats_origin.bins.len());
            assert_eq!(stats_offset.total_rays, stats_origin.total_rays);

            for (b_orig, b_off) in stats_origin.bins.iter().zip(stats_offset.bins.iter()) {
                assert_eq!(b_off.n_rays, b_orig.n_rays);
                assert!(
                    (b_off.covering_fraction - b_orig.covering_fraction).abs() < 1e-9,
                    "covering fraction mismatch for offset {:?} in bin [{}, {}]: orig={} vs off={}",
                    offset,
                    b_orig.b_min_kpc,
                    b_orig.b_max_kpc,
                    b_orig.covering_fraction,
                    b_off.covering_fraction
                );
                let med_orig = b_orig.median_log_n.expect("origin median");
                let med_off = b_off.median_log_n.expect("offset median");
                assert!(
                    med_off > 10.0,
                    "offset snapshot should hit halo cells (got median log N = {med_off})"
                );
                assert!(
                    (med_off - med_orig).abs() < 0.05,
                    "median log N mismatch for offset {:?} in bin [{}, {}]: orig={} vs off={}",
                    offset,
                    b_orig.b_min_kpc,
                    b_orig.b_max_kpc,
                    med_orig,
                    med_off
                );
            }
        }
    }

    #[test]
    fn test_cli_parse_radial_stats_subcommand() {
        let parsed = Cli::try_parse_from([
            "cgs",
            "radial-stats",
            "--ion",
            "OVI",
            "--threshold",
            "13.5",
            "--bins",
            "0,50,100,150,200",
            "--latex",
        ])
        .expect("radial-stats CLI flags should parse");

        match parsed.command {
            Commands::RadialStats {
                ion,
                threshold,
                bins,
                latex,
                csv,
                ..
            } => {
                assert_eq!(ion, "OVI");
                assert!((threshold - 13.5).abs() < 1e-12);
                assert_eq!(bins, "0,50,100,150,200");
                assert!(latex);
                assert!(!csv);
            }
            _ => panic!("Expected RadialStats subcommand"),
        }

        let parsed_csv = Cli::try_parse_from([
            "cgs",
            "radial-stats",
            "--ion",
            "HI",
            "--threshold",
            "15.0",
            "--bins",
            "4",
            "--csv",
        ])
        .expect("radial-stats --csv flags should parse");

        match parsed_csv.command {
            Commands::RadialStats {
                ion,
                threshold,
                bins,
                latex,
                csv,
                ..
            } => {
                assert_eq!(ion, "HI");
                assert!((threshold - 15.0).abs() < 1e-12);
                assert_eq!(bins, "4");
                assert!(!latex);
                assert!(csv);
            }
            _ => panic!("Expected RadialStats subcommand"),
        }
    }

    #[test]
    fn test_radial_stats_execution_latex_and_csv() {
        let edges = parse_radial_bins("0,50,100,150", 200.0).expect("parse edges");
        assert_eq!(edges, vec![0.0, 50.0, 100.0, 150.0]);

        let auto_edges = parse_radial_bins("4", 200.0).expect("parse count");
        assert_eq!(auto_edges, vec![0.0, 50.0, 100.0, 150.0, 200.0]);

        let snap = GasSnapshot::generate_synthetic_cgm(1500, 42);
        let stats = run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, 4, 300.0)
            .expect("radial-stats should run on synthetic CGM snapshot");

        assert_eq!(stats.ion, "OVI");
        assert_eq!(stats.bins.len(), 3);
        assert_eq!(stats.total_rays, 12);
        assert!(stats.bins.iter().all(|b| b.n_rays == 4));

        let tex = format_radial_ensemble_latex(&stats);
        assert!(tex.contains("\\begin{deluxetable}{crccc}"));
        assert!(tex.contains("\\startdata"));
        assert!(tex.contains("\\end{deluxetable}"));

        let csv = format_radial_ensemble_csv(&stats);
        assert_eq!(csv.lines().count(), 4);
        assert!(csv.starts_with("halo,ion,log_n_threshold,b_min_kpc,b_max_kpc,n_rays"));
    }

    #[test]
    fn test_radial_stats_bounds_and_overflow_guards() {
        // Clap bounds on --rays-per-bin
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--rays-per-bin", "0"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--rays-per-bin", "10001"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--rays-per-bin", "1"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--rays-per-bin", "10000"]).is_ok());

        // Comma-separated --bins edge cap (<= 65)
        let ok_edges: String = (0..MAX_RADIAL_BIN_EDGES)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert_eq!(
            parse_radial_bins(&ok_edges, 200.0).expect("65 edges should succeed").len(),
            MAX_RADIAL_BIN_EDGES
        );
        let too_many_edges: String = (0..=MAX_RADIAL_BIN_EDGES)
            .map(|i| i.to_string())
            .collect::<Vec<_>>()
            .join(",");
        assert!(parse_radial_bins(&too_many_edges, 200.0).is_err());

        // Runtime validation in run_radial_stats_on_snapshot (no panic / no OOM)
        let snap = GasSnapshot::generate_synthetic_cgm(256, 42);
        let edges = vec![0.0, 50.0, 100.0];
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, 0, 200.0).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, usize::MAX, 200.0).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, MAX_RAYS_PER_BIN + 1, 200.0).is_err());

        // Total rays exceeding MAX_TOTAL_RADIAL_RAYS (64 bins * 1000 rays = 64,000 > 50,000)
        let max_edges: Vec<f64> = (0..MAX_RADIAL_BIN_EDGES).map(|i| (i * 5) as f64).collect();
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &max_edges, 13.5, 1000, 200.0).is_err());
    }

    #[test]
    fn test_bench_cli_resolution_and_cells_bounds() {
        assert!(Cli::try_parse_from(["cgs", "bench", "--resolution", "15"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "bench", "--resolution", "257"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "bench", "--resolution", "2642246"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "bench", "--resolution", "16"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "bench", "--resolution", "256"]).is_ok());

        assert!(Cli::try_parse_from(["cgs", "bench", "--cells", "0"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "bench", "--cells", "50000001"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "bench", "--cells", "1"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "bench", "--cells", "50000000"]).is_ok());
    }

    #[test]
    fn test_area_weighted_annulus_sampling() {
        // In [0, 50], 25% of area lies inside b = 25 kpc, and 50% lies inside b = 50 / sqrt(2).
        let b_quarter = sample_annulus_impact_parameter(0.0, 50.0, 0.25);
        assert!((b_quarter - 25.0).abs() < 1e-12);

        let b_half = sample_annulus_impact_parameter(0.0, 50.0, 0.5);
        assert!((b_half - 50.0 / 2.0_f64.sqrt()).abs() < 1e-12);
        assert!(b_half > 25.0, "area-weighted median must exceed linear midpoint");

        // Uniform in area (b^2) across an arbitrary annulus [50, 100]
        let (b0, b1, n) = (50.0_f64, 100.0_f64, 8usize);
        for k in 0..n {
            let frac = ((k as f64) + 0.5) / (n as f64);
            let b = sample_annulus_impact_parameter(b0, b1, frac);
            let area_frac = (b * b - b0 * b0) / (b1 * b1 - b0 * b0);
            assert!((area_frac - frac).abs() < 1e-12);
        }
    }

    #[test]
    fn test_numeric_flag_validation_raycast_and_radial_stats() {
        // parse_vec3 rejects NaN / inf
        assert!(parse_vec3("NaN,0,0").is_err());
        assert!(parse_vec3("0,inf,0").is_err());
        assert!(parse_vec3("0,0,-inf").is_err());
        assert_eq!(parse_vec3("1.5,-2.0,3.25").unwrap(), [1.5, -2.0, 3.25]);

        // validate_raycast_params rejects degenerate/non-finite parameters
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 20_000.0, 30.0).is_ok());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, Some(1.0), 20_000.0, 30.0).is_ok());
        assert!(validate_raycast_params([0.0, 0.0, 0.0], 400.0, None, 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 0.0, None, 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], -10.0, None, 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], f64::NAN, None, 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], f64::INFINITY, None, 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, Some(0.0), 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, Some(-1.0), 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, Some(f64::NAN), 20_000.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 0.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, f64::INFINITY, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 20_000.0, 0.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 20_000.0, f64::NAN).is_err());
        // S/N and R outside the range the synthesis honours are rejected, not clamped.
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 300.0, 1.0).is_ok());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 150_000.0, 1e4).is_ok());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 299.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 150_001.0, 30.0).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 20_000.0, 0.99).is_err());
        assert!(validate_raycast_params([0.0, 0.0, 1.0], 400.0, None, 20_000.0, 1.0001e4).is_err());

        // run_radial_stats_on_snapshot rejects non-finite threshold and non-positive/non-finite length
        let snap = GasSnapshot::generate_synthetic_cgm(256, 42);
        let edges = vec![0.0, 50.0, 100.0];
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, f64::NAN, 4, 200.0).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, f64::INFINITY, 4, 200.0).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, 4, 0.0).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, 4, -50.0).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, 4, f64::NAN).is_err());
        assert!(run_radial_stats_on_snapshot(&snap, "OVI", &edges, 13.5, 4, f64::INFINITY).is_err());
    }

    #[test]
    fn test_private_temp_dir_permissions_and_raii_cleanup() {
        let dir1 = PrivateTempDir::new("cgs-cli-test-").expect("create tempdir 1");
        let dir2 = PrivateTempDir::new("cgs-cli-test-").expect("create tempdir 2");
        assert_ne!(dir1.path(), dir2.path());
        assert!(dir1.path().is_dir());

        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = std::fs::metadata(dir1.path())
                .expect("metadata")
                .permissions()
                .mode()
                & 0o777;
            assert_eq!(mode, 0o700, "tempdir must be private 0700, got {:o}", mode);
        }

        let marker = dir1.path().join("probe.bin");
        std::fs::write(&marker, b"test").expect("write marker");
        let saved_path = dir1.path().to_path_buf();
        drop(dir1);
        assert!(!saved_path.exists(), "PrivateTempDir must clean up on Drop");
    }

    #[test]
    fn test_format_bind_addr_ipv4_ipv6_and_hostname() {
        assert_eq!(format_bind_addr("127.0.0.1", 8790), "127.0.0.1:8790");
        assert_eq!(format_bind_addr("0.0.0.0", 8790), "0.0.0.0:8790");
        assert_eq!(format_bind_addr("::1", 8790), "[::1]:8790");
        assert_eq!(format_bind_addr("::", 8790), "[::]:8790");
        assert_eq!(format_bind_addr("[::1]", 8790), "[::1]:8790");
        assert_eq!(format_bind_addr("localhost", 8790), "localhost:8790");
    }

    #[test]
    fn test_halosight_branding_in_help_and_latex() {
        use clap::CommandFactory;
        let help = Cli::command().render_help().to_string();
        assert!(help.contains("HaloSight"), "CLI help must reference HaloSight: {help}");
        assert!(
            !help.contains("Cosmic Gas Studio"),
            "CLI help must not contain stale branding: {help}"
        );

        let kin = SpectrumKinematics::default();
        let latex = format_kinematics_latex("demo-cgm", 25.0, &[("O VI", 1031.93, 14.0, &kin)]);
        assert!(latex.contains("HaloSight"));
        assert!(!latex.contains("Cosmic Gas Studio"));
    }

    #[test]
    fn test_conflicting_output_format_flags_rejected() {
        // Raycast: --json and --latex conflict
        assert!(Cli::try_parse_from(["cgs", "raycast", "--json", "--latex"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "raycast", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "raycast", "--latex"]).is_ok());

        // RadialStats: --latex, --csv, --json mutually exclusive
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--latex", "--csv"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--latex", "--json"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--csv", "--json"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--latex", "--csv", "--json"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "radial-stats", "--json"]).is_ok());

        // Galax: --json and --python mutually exclusive
        assert!(Cli::try_parse_from(["cgs", "galax", "--json", "--python"]).is_err());
        assert!(Cli::try_parse_from([
            "cgs",
            "galax",
            "--preset",
            "gd1_chen25",
            "--integrator",
            "yoshida4",
            "--json"
        ])
        .is_ok());
    }

    #[test]
    fn test_grizli_cli_subcommand_parses() {
        let cli = Cli::try_parse_from([
            "cgs",
            "grizli",
            "--preset",
            "nircam_fresco_z52",
            "--grism",
            "nircam_wfss_f444w",
            "--z-true",
            "5.2",
            "--pa",
            "15,105",
            "--json",
        ])
        .expect("cgs grizli should parse cleanly");
        match cli.command {
            Commands::Grizli {
                preset,
                grism,
                z_true,
                pa,
                json,
                ..
            } => {
                assert_eq!(preset, "nircam_fresco_z52");
                assert_eq!(grism.as_deref(), Some("nircam_wfss_f444w"));
                assert_eq!(z_true, Some(5.2));
                assert_eq!(pa.as_deref(), Some("15,105"));
                assert!(json);
            }
            _ => panic!("Expected Grizli subcommand"),
        }
    }

    #[test]
    fn test_halox_cli_subcommand_parses() {
        let cli = Cli::try_parse_from([
            "cgs",
            "halox",
            "--preset",
            "cluster_survey_z05",
            "--sigma8",
            "0.81",
            "--mdef",
            "500c",
            "--hmf-model",
            "tinker10",
            "--conc-model",
            "diemer19",
            "--json",
        ])
        .expect("cgs halox should parse cleanly");
        match cli.command {
            Commands::Halox {
                preset,
                sigma8,
                mdef,
                hmf_model,
                conc_model,
                json,
                ..
            } => {
                assert_eq!(preset, "cluster_survey_z05");
                assert_eq!(sigma8, Some(0.81));
                assert_eq!(mdef.as_deref(), Some("500c"));
                assert_eq!(hmf_model.as_deref(), Some("tinker10"));
                assert_eq!(conc_model.as_deref(), Some("diemer19"));
                assert!(json);
            }
            _ => panic!("Expected Halox subcommand"),
        }
    }

    #[test]
    fn test_dsps_cli_subcommand_parses() {
        let cli = Cli::try_parse_from([
            "cgs",
            "dsps",
            "--preset",
            "quenched_elliptical_z05",
            "--lgm-crit",
            "11.9",
            "--t-quench",
            "4.2",
            "--a-v",
            "0.2",
            "--dust-law",
            "charlot_fall",
            "--filter-suite",
            "jwst",
            "--json",
        ])
        .expect("cgs dsps should parse cleanly");
        match cli.command {
            Commands::Dsps {
                preset,
                lgm_crit,
                t_quench,
                a_v,
                dust_law,
                filter_suite,
                json,
                ..
            } => {
                assert_eq!(preset, "quenched_elliptical_z05");
                assert_eq!(lgm_crit, Some(11.9));
                assert_eq!(t_quench, Some(4.2));
                assert_eq!(a_v, Some(0.2));
                assert_eq!(dust_law.as_deref(), Some("charlot_fall"));
                assert_eq!(filter_suite.as_deref(), Some("jwst"));
                assert!(json);
            }
            _ => panic!("Expected Dsps subcommand"),
        }
    }

    #[test]
    fn test_powderday_cli_subcommand_parses() {
        let cli = Cli::try_parse_from([
            "cgs",
            "powderday",
            "--preset",
            "tng50_starburst_z2",
            "--suite",
            "illustris_tng",
            "--sfr",
            "120.0",
            "--dust-law",
            "calzetti",
            "--firefly-snr",
            "30.0",
            "--json",
        ])
        .expect("cgs powderday should parse cleanly");
        match cli.command {
            Commands::Powderday {
                preset,
                suite,
                sfr,
                dust_law,
                firefly_snr,
                json,
                ..
            } => {
                assert_eq!(preset, "tng50_starburst_z2");
                assert_eq!(suite.as_deref(), Some("illustris_tng"));
                assert_eq!(sfr, Some(120.0));
                assert_eq!(dust_law.as_deref(), Some("calzetti"));
                assert_eq!(firefly_snr, Some(30.0));
                assert!(json);
            }
            _ => panic!("Expected Powderday subcommand"),
        }
    }

    #[test]
    fn test_msaexp_subcommand_parses_and_runs() {
        let parsed = Cli::try_parse_from([
            "cgs",
            "msaexp",
            "--grating",
            "g235m_f170lp",
            "--redshift",
            "2.30",
            "--z-min",
            "1.5",
            "--z-max",
            "3.5",
            "--json",
        ])
        .expect("cgs msaexp should parse");
        match parsed.command {
            Commands::Msaexp {
                grating,
                redshift,
                z_min,
                z_max,
                json,
                ..
            } => {
                assert_eq!(grating.as_deref(), Some("g235m_f170lp"));
                assert!((redshift.unwrap() - 2.30).abs() < 1e-9);
                assert!((z_min.unwrap() - 1.5).abs() < 1e-9);
                assert!((z_max.unwrap() - 3.5).abs() < 1e-9);
                assert!(json);
            }
            _ => panic!("expected Commands::Msaexp"),
        }
    }

    #[test]
    fn test_pyigm_subcommand_cli_parsing() {
        let parsed = Cli::try_parse_from([
            "cgs",
            "pyigm",
            "--model",
            "inoue2014",
            "--redshift",
            "3.0",
            "--r-vir-kpc",
            "200",
            "--log-nhi-threshold",
            "17.2",
            "--population",
            "all",
            "--json",
        ])
        .expect("cgs pyigm should parse cleanly");
        match parsed.command {
            Commands::Pyigm {
                model,
                redshift,
                r_vir_kpc,
                log_nhi_threshold,
                population,
                json,
                ..
            } => {
                assert_eq!(model.as_deref(), Some("inoue2014"));
                assert!((redshift.unwrap() - 3.0).abs() < 1e-9);
                assert!((r_vir_kpc.unwrap() - 200.0).abs() < 1e-9);
                assert!((log_nhi_threshold.unwrap() - 17.2).abs() < 1e-9);
                assert_eq!(population.as_deref(), Some("all"));
                assert!(json);
            }
            _ => panic!("expected Commands::Pyigm"),
        }
        let preset_only = Cli::try_parse_from(["cgs", "pyigm", "--preset", "inoue14_igm_z3"])
            .expect("cgs pyigm --preset should parse cleanly");
        match preset_only.command {
            Commands::Pyigm {
                preset,
                model,
                redshift,
                r_vir_kpc,
                log_nhi_threshold,
                population,
                ..
            } => {
                assert_eq!(preset, "inoue14_igm_z3");
                assert!(model.is_none());
                assert!(redshift.is_none());
                assert!(r_vir_kpc.is_none());
                assert!(log_nhi_threshold.is_none());
                assert!(population.is_none());
            }
            _ => panic!("expected Commands::Pyigm"),
        }
        assert!(Cli::try_parse_from(["cgs", "pyigm", "--json", "--python"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "pyigm", "--status", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "pyigm", "--upstream", "--json"]).is_ok());
    }

    #[tokio::test]
    async fn test_pyigm_subcommand_execution_modes() {
        for args in [
            vec!["cgs", "pyigm", "--preset", "kbss_z24", "--json"],
            vec![
                "cgs",
                "pyigm",
                "--preset",
                "inoue14_igm_z3",
                "--model",
                "inoue2014",
                "--redshift",
                "3.0",
            ],
            vec!["cgs", "pyigm", "--preset", "quiescent_dla_z1", "--python"],
            vec!["cgs", "pyigm", "--status", "--json"],
        ] {
            let cli = Cli::try_parse_from(&args).expect("parse pyigm args");
            let res = run(cli).await;
            assert!(res.is_ok(), "cgs pyigm {:?} failed: {:?}", args, res);
        }
        let bad_preset = Cli::try_parse_from(["cgs", "pyigm", "--preset", "nonexistent_preset"])
            .expect("parse bad preset");
        assert!(run(bad_preset).await.is_err());
    }

    #[test]
    fn test_cli_parse_pianistpy_subcommand() {
        let parsed = Cli::try_parse_from([
            "cgs",
            "pianistpy",
            "--profile",
            "dehnen",
            "--dehnen-gamma",
            "1.5",
            "--anisotropy",
            "cuddeford",
            "--beta-0",
            "-0.25",
            "--r-a-kpc",
            "10.0",
            "--r-t-kpc",
            "80.0",
            "--n-particles",
            "256",
            "--json",
        ])
        .expect("pianistpy CLI flags should parse");

        match parsed.command {
            Commands::Pianistpy {
                profile,
                anisotropy,
                beta_0,
                n_particles,
                json,
                ..
            } => {
                assert_eq!(profile.as_deref(), Some("dehnen"));
                assert_eq!(anisotropy.as_deref(), Some("cuddeford"));
                assert!((beta_0.unwrap() + 0.25).abs() < 1e-12);
                assert_eq!(n_particles, Some(256));
                assert!(json);
            }
            _ => panic!("Expected Pianistpy subcommand"),
        }

        // Verify --status parity across pianistpy, voigtfit, msaexp, and galax
        for sub in ["pianistpy", "voigtfit", "msaexp", "galax"] {
            assert!(
                Cli::try_parse_from(["cgs", sub, "--status", "--json"]).is_ok(),
                "{sub} must accept --status --json"
            );
        }

        // Verify msaexp --preset leaves override flags as None so preset expansion applies
        let msa_parsed = Cli::try_parse_from(["cgs", "msaexp", "--preset", "ceers_z2_balmer"])
            .expect("msaexp --preset should parse");
        match msa_parsed.command {
            Commands::Msaexp {
                preset,
                grating,
                redshift,
                ..
            } => {
                assert_eq!(preset, "ceers_z2_balmer");
                assert!(grating.is_none());
                assert!(redshift.is_none());
            }
            _ => panic!("Expected Msaexp subcommand"),
        }
    }

    #[test]
    fn test_cli_parse_agama_subcommand() {
        let parsed = Cli::try_parse_from([
            "cgs",
            "agama",
            "--df-kind",
            "double_power_law",
            "--halo-mass-msun",
            "1.5e12",
            "--n-iterations",
            "8",
            "--n-particles",
            "256",
            "--json",
        ])
        .expect("agama CLI flags should parse");

        match parsed.command {
            Commands::Agama {
                df_kind,
                halo_mass_msun,
                n_iterations,
                n_particles,
                json,
                ..
            } => {
                assert_eq!(df_kind, "double_power_law");
                assert!((halo_mass_msun - 1.5e12).abs() < 1.0);
                assert_eq!(n_iterations, 8);
                assert_eq!(n_particles, 256);
                assert!(json);
            }
            _ => panic!("Expected Agama subcommand"),
        }
        assert!(Cli::try_parse_from(["cgs", "agama", "--json", "--python"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "agama", "--status", "--json"]).is_ok());
    }

    #[test]
    fn test_msaexp_preset_resolution_and_cli_option_overrides() {
        let jades = cgs_core::msaexp_toolkit::msaexp_preset_request("jades_gs_z14")
            .expect("jades_gs_z14 preset must resolve");
        assert!((jades.true_redshift - 14.32).abs() < 1e-9);
        assert_eq!(jades.preset_id, "jades_gs_z14");

        let ceers = cgs_core::msaexp_toolkit::msaexp_preset_request("ceers_z2_balmer")
            .expect("ceers_z2_balmer preset must resolve");
        assert!((ceers.true_redshift - 2.55).abs() < 1e-9);
        assert_eq!(
            ceers.grating,
            cgs_core::msaexp_toolkit::NirspecGrating::G235mF170lp
        );

        let err = cgs_core::msaexp_toolkit::msaexp_preset_request("nonexistent_preset")
            .expect_err("unknown msaexp preset must error");
        assert!(err.contains("jades_gs_z14"));

        // When only --preset is passed, override flags stay None so preset defaults apply
        let parsed = Cli::try_parse_from(["cgs", "msaexp", "--preset", "jades_gs_z14"])
            .expect("msaexp --preset should parse");
        match parsed.command {
            Commands::Msaexp {
                preset,
                grating,
                redshift,
                z_min,
                z_max,
                snr,
                dust_ebv,
                line_strength,
                lsf_scale,
                ..
            } => {
                assert_eq!(preset, "jades_gs_z14");
                assert!(grating.is_none());
                assert!(redshift.is_none());
                assert!(z_min.is_none());
                assert!(z_max.is_none());
                assert!(snr.is_none());
                assert!(dust_ebv.is_none());
                assert!(line_strength.is_none());
                assert!(lsf_scale.is_none());
            }
            _ => panic!("expected Msaexp"),
        }
    }

    #[test]
    fn test_pianistpy_preset_overlays_explicit_overrides() {
        let parsed = Cli::try_parse_from([
            "cgs",
            "pianistpy",
            "--preset",
            "mw_nfw_om",
            "--r-t-kpc",
            "150",
        ])
        .expect("pianistpy --preset with --r-t-kpc should parse");

        match parsed.command {
            Commands::Pianistpy {
                preset,
                profile,
                mass_msun,
                r_s_kpc,
                dehnen_gamma,
                anisotropy,
                r_a_kpc,
                beta_0,
                r_t_kpc,
                no_smooth_truncation,
                n_radial,
                n_particles,
                seed,
                ..
            } => {
                let req = build_pianistpy_request(
                    preset.as_deref(),
                    profile.as_deref(),
                    mass_msun,
                    r_s_kpc,
                    dehnen_gamma,
                    anisotropy.as_deref(),
                    r_a_kpc,
                    beta_0,
                    r_t_kpc,
                    no_smooth_truncation,
                    n_radial,
                    n_particles,
                    seed,
                )
                .expect("build_pianistpy_request should succeed");
                assert_eq!(req.preset_id, "mw_nfw_om");
                assert!((req.r_t_kpc - 150.0).abs() < 1e-9);
            }
            _ => panic!("expected Pianistpy"),
        }

        // Unknown preset returns CliError::Usage
        let bad = build_pianistpy_request(
            Some("unknown_preset_xyz"),
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            None,
            false,
            None,
            None,
            None,
        );
        assert!(matches!(bad, Err(CliError::Usage(_))));
    }

    #[test]
    fn test_cli_output_flag_parity_conflicts_and_aliases() {
        // Raycast --csv supported and mutually exclusive with --json / --latex
        assert!(Cli::try_parse_from(["cgs", "raycast", "--csv"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "raycast", "--csv", "--json"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "raycast", "--csv", "--latex"]).is_err());

        // rbcodes supports canonical --python and deprecated --python-script alias
        assert!(Cli::try_parse_from(["cgs", "rbcodes", "--python"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "rbcodes", "--python-script"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "rbcodes", "--status", "--python"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "rbcodes", "--status", "--python-script"]).is_err());

        // --status conflicts with --python across toolkit subcommands
        for sub in ["galapy", "galax", "pyigm", "agama", "linetools", "smart", "voigtfit", "thor"] {
            assert!(
                Cli::try_parse_from(["cgs", sub, "--status", "--python"]).is_err(),
                "{sub}: --status and --python must conflict"
            );
            assert!(
                Cli::try_parse_from(["cgs", sub, "--status", "--json"]).is_ok(),
                "{sub}: --status --json must succeed"
            );
        }

        // --status available on msaexp and pianistpy
        assert!(Cli::try_parse_from(["cgs", "msaexp", "--status", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "pianistpy", "--status", "--json"]).is_ok());
    }

    #[test]
    fn test_cli_toolkit_maps_camels_voxelize_subcommands() {
        assert!(Cli::try_parse_from(["cgs", "toolkit", "list", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "toolkit", "cloudy", "--status", "--json"]).is_ok());
        assert!(Cli::try_parse_from([
            "cgs",
            "toolkit",
            "cloudy",
            "--payload",
            "{\"log_nh\":-3.0}",
            "--json"
        ])
        .is_ok());
        assert!(Cli::try_parse_from(["cgs", "maps", "--field", "nH", "--n-pix", "32", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "camels", "--set-kind", "LH", "--json"]).is_ok());
        assert!(Cli::try_parse_from(["cgs", "voxelize", "--field", "T", "--resolution", "32", "--json"]).is_ok());

        // Payload parser validates JSON object
        assert_eq!(
            parse_toolkit_payload(None).expect("empty payload"),
            serde_json::json!({})
        );
        assert_eq!(
            parse_toolkit_payload(Some("{\"a\":1}")).expect("inline json"),
            serde_json::json!({"a": 1})
        );
        assert!(matches!(
            parse_toolkit_payload(Some("[1,2,3]")),
            Err(CliError::Usage(_))
        ));
        assert!(matches!(
            parse_toolkit_payload(Some("{bad json")),
            Err(CliError::Usage(_))
        ));
    }

    #[tokio::test]
    async fn test_cli_toolkit_xspec_execution() {
        assert!(Cli::try_parse_from(["cgs", "toolkit", "xspec", "--status", "--json"]).is_ok());
        assert!(Cli::try_parse_from([
            "cgs",
            "toolkit",
            "xspec",
            "--payload",
            "{\"preset\":\"galaxy_cluster\",\"statistic\":\"chi2\",\"num_bins\":60}",
            "--json"
        ])
        .is_ok());

        let parsed = parse_toolkit_payload(Some(
            "{\"preset\":\"galaxy_cluster\",\"statistic\":\"chi2\",\"num_bins\":60,\"run_fit\":true}",
        ))
        .expect("valid xspec payload");
        validate_toolkit_payload_keys("xspec", &parsed).expect("allowed xspec keys");

        let state = local_app_state();
        let (status_code, status_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/toolkits/xspec/status", None)
                .await
                .expect("xspec status call");
        assert_eq!(status_code, 200);
        assert_eq!(status_body["native_available"], true);

        let (run_code, run_body) = invoke_local_api_json(
            state,
            "POST",
            "/api/toolkits/xspec/run",
            Some(parsed),
        )
        .await
        .expect("xspec run call");
        assert_eq!(run_code, 200);
        assert_eq!(run_body["preset"], "galaxy_cluster");
        assert_eq!(run_body["statistic"], "chi2");
        assert_eq!(run_body["spectrum"].as_array().unwrap().len(), 60);
        assert_eq!(run_body["fit_stats"]["converged"], true);
    }

    #[tokio::test]
    async fn test_cli_toolkit_galpy_gala_execution() {
        assert!(Cli::try_parse_from(["cgs", "toolkit", "galpy-gala", "--status", "--json"]).is_ok());
        assert!(Cli::try_parse_from([
            "cgs",
            "toolkit",
            "galpy-gala",
            "--payload",
            "{\"preset_id\":\"pal5_bar\",\"integrator\":\"rk4\",\"t_total_gyr\":1.0,\"n_steps\":200}",
            "--json"
        ])
        .is_ok());

        let parsed = parse_toolkit_payload(Some(
            "{\"preset_id\":\"pal5_bar\",\"integrator\":\"rk4\",\"t_total_gyr\":1.0,\"n_steps\":200,\"potential\":{\"include_bar\":true,\"bar_pattern_speed_kms_kpc\":40.0},\"stream\":{\"enabled\":true,\"progenitor_mass_msun\":50000.0,\"n_particles\":20,\"seed\":77}}",
        ))
        .expect("valid galpy-gala payload");
        validate_toolkit_payload_keys("galpy-gala", &parsed).expect("allowed galpy-gala keys");

        let state = local_app_state();
        let (status_code, status_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/toolkits/galpy-gala/status", None)
                .await
                .expect("galpy-gala status call");
        assert_eq!(status_code, 200);
        assert_eq!(status_body["native_available"], true);
        assert!(status_body.get("python_executable").is_none());

        let (run_code, run_body) = invoke_local_api_json(
            state,
            "POST",
            "/api/toolkits/galpy-gala/run",
            Some(parsed),
        )
        .await
        .expect("galpy-gala run call");
        assert_eq!(run_code, 200);
        assert_eq!(run_body["preset_id"], "pal5_bar");
        assert_eq!(run_body["integrator"], "rk4");
        assert_eq!(run_body["stream_particles"].as_array().unwrap().len(), 20);
        assert!(run_body["run_galpy_gala_py"]
            .as_str()
            .unwrap()
            .contains("v_rot = V0 - np.cross(omega_vec.value, X0.value)"));
    }

    #[test]
    fn test_ai_tools_manifest_branding_and_property_descriptions() {
        let manifest = cgs_server::ai_workspace::build_tools_manifest();
        assert!(
            manifest.server.starts_with("halosight/"),
            "Expected halosight/ branding, got {}",
            manifest.server
        );
        assert_eq!(manifest.tools.len(), 27);
        for tool in &manifest.tools {
            let props = tool
                .input_schema
                .get("properties")
                .and_then(|v| v.as_object())
                .expect("tool input_schema.properties must be an object");
            for (prop_name, prop_schema) in props {
                let desc = prop_schema
                    .get("description")
                    .and_then(|v| v.as_str())
                    .unwrap_or("");
                assert!(
                    !desc.trim().is_empty(),
                    "Tool '{}' property '{}' is missing a non-empty description",
                    tool.name,
                    prop_name
                );
            }
        }
    }

    #[test]
    fn test_completions_cli_parsing_and_dynamic_scripts() {
        for (shell_arg, expected_shell) in [
            ("bash", CompletionShell::Bash),
            ("zsh", CompletionShell::Zsh),
            ("fish", CompletionShell::Fish),
        ] {
            let parsed = Cli::try_parse_from(["cgs", "completions", shell_arg])
                .expect("completions subcommand should parse");
            assert!(!parsed.wants_json());
            match parsed.command {
                Commands::Completions { shell } => assert_eq!(shell, expected_shell),
                _ => panic!("expected Commands::Completions"),
            }
        }
        assert!(Cli::try_parse_from(["cgs", "completions", "powershell"]).is_err());

        let mut cmd = Cli::command();
        cmd.build();
        let all_subcommands: Vec<String> = collect_visible_subcommands(&cmd)
            .into_iter()
            .map(|s| s.get_name().to_string())
            .collect();
        assert!(
            all_subcommands.len() >= 28,
            "expected at least 28 subcommands, got {}",
            all_subcommands.len()
        );

        let bash = generate_shell_completions(CompletionShell::Bash);
        assert!(bash.contains("complete -F _cgs_completions"));
        assert!(bash.contains("--snapshot"));
        assert!(bash.contains("--preset"));
        assert!(bash.contains("--json"));
        assert!(bash.contains("bash zsh fish"));

        let zsh = generate_shell_completions(CompletionShell::Zsh);
        assert!(zsh.starts_with("#compdef cgs\n"));
        assert!(zsh.contains("_describe -t commands 'cgs command' commands"));
        assert!(zsh.contains("--snapshot"));
        assert!(zsh.contains("--preset"));
        assert!(zsh.contains("(bash zsh fish)"));

        let fish = generate_shell_completions(CompletionShell::Fish);
        assert!(fish.contains("complete -c cgs -n \"__fish_use_subcommand\""));
        assert!(fish.contains("__fish_seen_subcommand_from completions"));
        assert!(fish.contains("bash zsh fish"));
        assert!(fish.contains("-l snapshot"));
        assert!(fish.contains("-l preset"));
        assert!(fish.contains("-l json"));

        for sub in &all_subcommands {
            assert!(
                bash.contains(&format!("{sub})")),
                "bash completion missing case arm for '{sub}'"
            );
            assert!(
                zsh.contains(&format!("'{sub}:")),
                "zsh completion missing command entry for '{sub}'"
            );
            assert!(
                fish.contains(&format!("-a \"{sub}\"")),
                "fish completion missing subcommand entry for '{sub}'"
            );
        }
    }

    #[test]
    fn test_cli_phase_abc_backends_cluster_orchestrator_subcommands() {
        let b_plain = Cli::try_parse_from(["cgs", "backends"]).expect("parse backends");
        assert!(!b_plain.wants_json());
        let b_json = Cli::try_parse_from(["cgs", "backends", "--refresh", "--json"])
            .expect("parse backends --refresh --json");
        assert!(b_json.wants_json());

        let c_plain = Cli::try_parse_from(["cgs", "cluster"]).expect("parse cluster");
        assert!(!c_plain.wants_json());
        let c_json = Cli::try_parse_from(["cgs", "cluster", "--json"]).expect("parse cluster --json");
        assert!(c_json.wants_json());

        let o_plain = Cli::try_parse_from(["cgs", "orchestrator"]).expect("parse orchestrator");
        assert!(!o_plain.wants_json());
        let o_json = Cli::try_parse_from(["cgs", "orchestrator", "--json"])
            .expect("parse orchestrator --json");
        assert!(o_json.wants_json());
    }

    #[tokio::test]
    async fn test_cli_phase_abc_local_api_routes() {
        let state = AppState::new("ui/dist".to_string(), default_cache_dir());
        let (cluster_code, cluster_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/cluster/status", None)
                .await
                .expect("cluster status invoke");
        assert_eq!(cluster_code, 200);
        assert!(cluster_body.get("hostname").and_then(|v| v.as_str()).is_some());
        assert!(cluster_body.get("cpu_cores").and_then(|v| v.as_u64()).is_some());

        let (orch_code, orch_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/orchestrator/templates", None)
                .await
                .expect("orchestrator templates invoke");
        assert_eq!(orch_code, 200);
        assert!(
            orch_body
                .get("templates")
                .and_then(|v| v.as_array())
                .map(|a| !a.is_empty())
                .unwrap_or(false),
            "expected non-empty orchestrator templates list"
        );

        let (backends_code, backends_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/backends/status", None)
                .await
                .expect("backends status invoke");
        assert_eq!(backends_code, 200);
        assert!(backends_body.get("packages").and_then(|v| v.as_array()).is_some());

        let (tyt_status_code, tyt_status_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/toolkits/trident-yt/status", None)
                .await
                .expect("trident-yt status invoke");
        assert_eq!(tyt_status_code, 200);
        assert_eq!(tyt_status_body["native_available"], true);

        let (tyt_run_code, tyt_run_body) = invoke_local_api_json(
            state,
            "POST",
            "/api/toolkits/trident-yt/run",
            Some(serde_json::json!({
                "sim_code": "IllustrisTNG",
                "instrument": "COS-G130M",
                "redshift": 0.1,
                "ions": ["H I", "Mg II"]
            })),
        )
        .await
        .expect("trident-yt run invoke");
        assert_eq!(tyt_run_code, 200);
        assert_eq!(tyt_run_body["sim_meta"]["code"], "IllustrisTNG");
        assert!(tyt_run_body["run_yt_trident_py"]
            .as_str()
            .unwrap()
            .contains("ds.domain_width"));
    }

    #[tokio::test]
    async fn test_cli_local_api_propagates_auth_token_when_configured() {
        let state = AppState::new("ui/dist".to_string(), default_cache_dir())
            .with_auth_token("cgs-cli-inprocess-test-token");
        let (cluster_code, cluster_body) =
            invoke_local_api_json(state.clone(), "GET", "/api/cluster/status", None)
                .await
                .expect("authenticated cluster status invoke");
        assert_eq!(cluster_code, 200);
        assert!(cluster_body.get("hostname").and_then(|v| v.as_str()).is_some());

        let (orch_code, _) =
            invoke_local_api_json(state.clone(), "GET", "/api/orchestrator/templates", None)
                .await
                .expect("authenticated orchestrator templates invoke");
        assert_eq!(orch_code, 200);

        let (backends_code, _) =
            invoke_local_api_json(state, "GET", "/api/backends/status", None)
                .await
                .expect("authenticated backends status invoke");
        assert_eq!(backends_code, 200);
    }

    #[test]
    fn test_allowed_toolkit_payload_keys_covers_all_canonical_slugs_and_rejects_unknown() {
        for &slug in CANONICAL_TOOLKIT_SLUGS {
            let keys = allowed_toolkit_payload_keys(slug)
                .unwrap_or_else(|| panic!("missing allowed keys entry for canonical toolkit '{slug}'"));
            assert!(!keys.is_empty(), "empty allowed keys for '{slug}'");
            assert!(
                validate_toolkit_payload_keys(slug, &serde_json::json!({})).is_ok(),
                "empty object must pass for '{slug}'"
            );
        }

        assert!(validate_toolkit_payload_keys("grizli", &serde_json::json!({ "z_min": 0.5 })).is_ok());
        let err = validate_toolkit_payload_keys("grizli", &serde_json::json!({ "zmin": 0.5, "bogus": 1 }))
            .unwrap_err();
        match err {
            CliError::Usage(msg) => {
                assert!(msg.contains("grizli"), "{msg}");
                assert!(msg.contains("bogus"), "{msg}");
                assert!(msg.contains("zmin"), "{msg}");
            }
            CliError::Runtime(msg) => panic!("expected Usage error, got Runtime: {msg}"),
        }
    }

    #[test]
    fn test_maps_args_new_flags_validation_and_snapshot_scale() {
        let cli = Cli::try_parse_from([
            "cgs",
            "maps",
            "--field",
            "OVI",
            "--model",
            "c23-fg20",
            "--half-extent-kpc",
            "150",
            "--depth-fac",
            "1.5",
            "--scale",
            "ICM",
            "--right",
            "1,0,0",
            "--up",
            "0,1,0",
            "--los",
            "0,0,1",
            "--out",
            "map.fits",
        ])
        .expect("parse maps with extended flags");
        let Commands::Maps(args) = cli.command else {
            panic!("expected Maps");
        };
        assert!(args.snapshot.is_none(), "a scale does not ask for the demo of that scale");
        let body = build_maps_request_body(&args).expect("build maps request body");
        assert_eq!(body["model"], "c23-fg20");
        assert_eq!(body["half_extent_kpc"], 150.0);
        assert_eq!(body["depth_fac"], 1.5);
        assert_eq!(body["scale"], "ICM");
        assert_eq!(body["right"], serde_json::json!([1.0, 0.0, 0.0]));
        assert_eq!(body["up"], serde_json::json!([0.0, 1.0, 0.0]));
        assert_eq!(body["los"], serde_json::json!([0.0, 0.0, 1.0]));

        // Partial basis vectors, zero basis vectors, and invalid scalars must fail with Usage
        for bad in [
            ["cgs", "maps", "--right", "1,0,0"].as_slice(),
            ["cgs", "maps", "--right", "0,0,0", "--up", "0,1,0", "--los", "0,0,1"].as_slice(),
            ["cgs", "maps", "--half-extent-kpc", "0"].as_slice(),
            ["cgs", "maps", "--depth-fac", "-1"].as_slice(),
            ["cgs", "maps", "--model", " "].as_slice(),
            ["cgs", "maps", "--scale", ""].as_slice(),
        ] {
            let parsed = Cli::try_parse_from(bad).expect("clap parse");
            let Commands::Maps(bad_args) = parsed.command else {
                panic!("expected Maps");
            };
            assert!(
                matches!(build_maps_request_body(&bad_args), Err(CliError::Usage(_))),
                "expected Usage error for {bad:?}"
            );
        }
    }

    #[test]
    fn test_maps_summary_and_write_outputs() {
        let parsed = Cli::try_parse_from(["cgs", "maps"]).expect("parse default maps");
        let Commands::Maps(args) = parsed.command else {
            panic!("expected Maps");
        };
        let body = serde_json::json!({
            "snapshot_name": "Synthetic CGM Halo",
            "field": "nH",
            "weight": "mass",
            "method": "column",
            "deposition": "fast",
            "unit": "cm^-2",
            "log": true,
            "view": "xy",
            "width": 2,
            "height": 2,
            "half_extent_kpc": 100.0,
            "pixel_scale_kpc": 100.0,
            "redshift": 0.0,
            "rvir_kpc": 200.0,
            "cells_used": 42,
            "min": 18.5,
            "max": 20.2,
            "p5": 18.7,
            "p99": 20.1,
            "values": [18.5, 19.0, null, 20.2],
            "elapsed_ms": 1.25,
            "model": "c23-fg20",
        });
        let summary = format_maps_summary(&body, &args, "demo-cgm");
        assert!(summary.contains("size=2x2"), "{summary}");
        assert!(summary.contains("model=c23-fg20"), "{summary}");
        assert!(summary.contains("min=1.8500e1"), "{summary}");
        assert!(summary.contains("max=2.0200e1"), "{summary}");

        let tmp = PrivateTempDir::new("cgs-maps-out-").expect("temp dir");
        let fits_path = tmp.path().join("out.fits");
        let (fits_bytes, fits_fmt) = write_maps_output(&fits_path, &body).expect("write fits");
        assert_eq!(fits_fmt, "FITS");
        assert!(fits_bytes >= 2880);
        let raw_fits = std::fs::read(&fits_path).expect("read fits");
        assert!(raw_fits.starts_with(b"SIMPLE  =                    T"));

        let csv_path = tmp.path().join("out.csv");
        let (_, csv_fmt) = write_maps_output(&csv_path, &body).expect("write csv");
        assert_eq!(csv_fmt, "CSV");
        assert_eq!(std::fs::read_to_string(&csv_path).expect("read csv"), "18.5,19\n,20.2\n");

        let json_path = tmp.path().join("out.json");
        let (_, json_fmt) = write_maps_output(&json_path, &body).expect("write json");
        assert_eq!(json_fmt, "JSON");
        let parsed_out: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(&json_path).expect("read json"))
                .expect("valid json");
        assert_eq!(parsed_out["width"], 2);
    }

    #[test]
    fn test_raycast_new_flags_and_json_nulls_zero_column_sentinels() {
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "--num-samples",
            "256",
            "--hubble-flow",
            "--hi-model",
            "cloudy",
        ])
        .expect("parse raycast with num-samples, hubble-flow, and hi-model");
        match cli.command {
            Commands::Raycast {
                num_samples,
                hubble_flow,
                hi_model,
                ..
            } => {
                assert_eq!(num_samples, 256);
                assert!(hubble_flow);
                assert_eq!(hi_model, "cloudy");
            }
            _ => panic!("expected Raycast"),
        }
        assert!(Cli::try_parse_from(["cgs", "raycast", "--hi-model", "invalid"]).is_err());
        assert!(Cli::try_parse_from(["cgs", "raycast", "--num-samples", "0"]).is_err());

        let snap = GasSnapshot::generate_synthetic_cgm(256, 42);
        let idx = SpatialIndex::build(&snap);
        let ray = RaySpec {
            origin_kpc: [5000.0, 5000.0, 5000.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 200.0,
            step_kpc: None,
            num_samples: Some(64),
            redshift: Some(snap.meta.redshift),
            hubble_flow: false,
        };
        let rc = idx.cast_ray(&snap, &ray);
        assert!(rc.samples.is_empty());
        let cfg = SynthesisConfig::default();
        let spectra = synthesize_all_16_ions(&rc.samples, &cfg);
        let kinematics: Vec<SpectrumKinematics> = spectra
            .iter()
            .map(|sp| {
                let spec = sp.ion.spec();
                compute_kinematics(&sp.velocity_kms, &sp.flux_lsf, spec.lambda_a, spec.f_osc, 30.0)
            })
            .collect();
        let payload = format_raycast_json(&rc, snap.len(), idx.build_ms, 0.0, &spectra, &kinematics)
            .expect("format raycast json");
        for sp in payload["spectra"].as_array().expect("spectra array") {
            assert!(sp["log10_n_cm2"].is_null(), "expected null log10_n_cm2: {sp}");
        }
        for kin in payload["kinematics"].as_array().expect("kinematics array") {
            assert!(kin["log_n_aod"].is_null(), "expected null log_n_aod: {kin}");
        }
    }

    #[test]
    fn test_is_loopback_host_and_serve_startup_warnings_and_error_classification() {
        assert!(is_loopback_host("127.0.0.1"));
        assert!(is_loopback_host("::1"));
        assert!(is_loopback_host("[::1]"));
        assert!(is_loopback_host("localhost"));
        assert!(!is_loopback_host("0.0.0.0"));
        assert!(!is_loopback_host("::"));
        assert!(!is_loopback_host("192.168.1.25"));

        let missing_dir = "/nonexistent-cgs-ui-dir-1550";
        let warns = serve_startup_warnings(missing_dir, "0.0.0.0", "0.0.0.0:8790", false);
        assert_eq!(warns.len(), 2, "{warns:?}");
        assert!(warns[0].contains("--ui-dir"));
        assert!(warns[1].contains("CGS_AUTH_TOKEN"));

        let tmp = PrivateTempDir::new("cgs-ui-dir-").expect("temp ui dir");
        let no_warns = serve_startup_warnings(
            tmp.path().to_str().unwrap(),
            "0.0.0.0",
            "0.0.0.0:8790",
            true,
        );
        assert!(no_warns.is_empty(), "{no_warns:?}");

        assert!(matches!(
            classify_toolkit_error(None, "z_max must be > z_min".to_string()),
            CliError::Usage(_)
        ));
        assert!(matches!(
            classify_toolkit_error(Some("grizli"), "failed to spawn child process".to_string()),
            CliError::Runtime(_)
        ));
    }

    #[test]
    fn raycast_csv_names_turbulence_and_estimator_in_their_columns() {
        let cfg = SynthesisConfig { b_turb_kms: 5.0, num_pixels: 65, ..SynthesisConfig::default() };
        let spectra = synthesize_all_16_ions(&[], &cfg);
        let kinematics = vec![SpectrumKinematics::default(); spectra.len()];
        let csv = format_raycast_csv(&spectra, &kinematics, "kernel_integral", "none: test");
        let rows: Vec<Vec<&str>> = csv.lines().map(|l| l.split(',').collect()).collect();
        assert_eq!(rows.len(), spectra.len() + 1);
        for row in &rows[1..] {
            assert_eq!(row.len(), rows[0].len(), "{row:?}");
            let get = |name: &str| row[rows[0].iter().position(|c| *c == name).unwrap()];
            assert_eq!((get("b_turb_kms"), get("estimator"), get("cold_phase")), ("5", "kernel_integral", "none: test"));
        }
    }

    #[test]
    fn b_turb_is_zero_unless_given_on_both_raycasts() {
        let local = |args: &[&str]| match Cli::try_parse_from(args).expect("parse").command {
            Commands::Raycast { b_turb_kms, subcommand, .. } => match subcommand {
                Some(RaycastSubcommand::Hosted(h)) => {
                    let body = build_hosted_raycast_request_body(&h).expect("body");
                    (h.b_turb_kms, body.get("b_turb_kms").and_then(|v| v.as_f64()))
                }
                _ => (b_turb_kms, None),
            },
            _ => unreachable!(),
        };
        assert_eq!(local(&["cgs", "raycast"]).0, 0.0);
        assert_eq!(local(&["cgs", "raycast", "--b-turb", "5"]).0, 5.0);
        assert_eq!(local(&["cgs", "raycast", "hosted", "-b", "30"]), (0.0, None));
        assert_eq!(local(&["cgs", "raycast", "hosted", "-b", "30", "--b-turb", "5"]), (5.0, Some(5.0)));
        assert!(validate_b_turb(-1.0).is_err() && validate_b_turb(f64::NAN).is_err() && validate_b_turb(5.0).is_ok());
    }

    #[test]
    fn test_raycast_two_point_cli_parsing_and_geometry_resolution() {
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "--p0",
            "-100,25,-50",
            "--p1",
            "100,25,150",
            "--export-ion",
            "OVI",
        ])
        .expect("parse two-point raycast");
        match cli.command {
            Commands::Raycast {
                p0,
                p1,
                origin,
                direction,
                length,
                export_ion,
                ..
            } => {
                assert_eq!(export_ion, "OVI");
                let ResolvedRaycastGeometry {
                    origin_kpc: o,
                    direction: d,
                    length_kpc: len,
                    p0_kpc: p0v,
                    p1_kpc: p1v,
                } = resolve_raycast_geometry(&origin, &direction, length, p0.as_deref(), p1.as_deref())
                    .expect("resolve two-point geometry");
                let expected_len = (200.0_f64.powi(2) + 200.0_f64.powi(2)).sqrt();
                assert!((len - expected_len).abs() < 1e-10);
                assert_eq!(o, [-100.0, 25.0, -50.0]);
                assert!((d[0] - 200.0 / expected_len).abs() < 1e-12);
                assert_eq!(p0v, Some([-100.0, 25.0, -50.0]));
                assert_eq!(p1v, Some([100.0, 25.0, 150.0]));
            }
            _ => panic!("expected Raycast"),
        }

        // Unpaired --p0 or conflicting --origin must be rejected by clap
        assert!(Cli::try_parse_from(["cgs", "raycast", "--p0", "0,0,0"]).is_err());
        assert!(Cli::try_parse_from([
            "cgs",
            "raycast",
            "--p0",
            "0,0,0",
            "--p1",
            "1,0,0",
            "--origin",
            "0,0,0"
        ])
        .is_err());
        // Zero-length two-point segment must fail with Usage
        assert!(matches!(
            resolve_raycast_geometry("0,0,0", "0,0,1", 100.0, Some("1,2,3"), Some("1,2,3")),
            Err(CliError::Usage(_))
        ));
    }

    #[test]
    fn test_maps_fits_2d_and_voxelize_out_and_envs_labs_parsing() {
        let cli_maps = Cli::try_parse_from([
            "cgs",
            "maps",
            "--deposition",
            "exact_cubic",
            "--fits-2d",
            "--ra-deg",
            "180.0",
            "--dec-deg",
            "25.0",
            "--out",
            "map2d.fits",
        ])
        .expect("parse maps with fits-2d");
        let Commands::Maps(margs) = cli_maps.command else {
            panic!("expected Maps");
        };
        let body = build_maps_request_body(&margs).expect("maps body");
        assert_eq!(body["deposition"], "exact_cubic");
        let f2d = build_fits_2d_request_body(&margs).expect("fits-2d body");
        assert_eq!(f2d["ra_deg"], 180.0);
        assert_eq!(f2d["dec_deg"], 25.0);

        let cli_vox = Cli::try_parse_from([
            "cgs",
            "voxelize",
            "--resolution",
            "16",
            "--out",
            "cube.fits",
        ])
        .expect("parse voxelize --out");
        assert!(matches!(cli_vox.command, Commands::Voxelize(_)));

        let cli_envs = Cli::try_parse_from(["cgs", "envs", "status", "--sizes", "--json"])
            .expect("parse envs status");
        assert!(cli_envs.wants_json());

        let cli_labs = Cli::try_parse_from([
            "cgs",
            "labs",
            "run",
            "pyneb",
            "--action",
            "diagnose",
            "--input",
            "lines=example",
            "--opt",
            "corrected=false",
            "--opt",
            "mc_samples=10",
            "--json",
        ])
        .expect("parse labs run");
        assert!(cli_labs.wants_json());
        assert_eq!(parse_lab_opt_value("false"), serde_json::json!(false));
        assert_eq!(parse_lab_opt_value("10"), serde_json::json!(10));
        assert_eq!(parse_lab_opt_value("2.86"), serde_json::json!(2.86));
    }

    #[test]
    fn test_galax_cli_custom_ic_and_component_flags_round_trip() {
        let cli = Cli::try_parse_from([
            "cgs",
            "galax",
            "--preset",
            "solar_circle",
            "--ic",
            "-12.5,3.0,4.5,15.0,-210.0,35.0",
            "--bulge-a",
            "0.75",
            "--disk-a",
            "3.4",
            "--disk-b",
            "0.32",
            "--c-vir",
            "11.5",
            "--qy",
            "0.95",
            "--qz",
            "0.88",
            "--seed",
            "1234",
            "--n-steps",
            "80",
            "--t-total",
            "0.25",
            "--no-stream",
        ])
        .expect("parse galax custom flags");
        let Commands::Galax(args) = cli.command else {
            panic!("expected Galax command");
        };
        let req = build_galax_request_from_args(&args).expect("build galax request");
        assert_eq!(req.preset_id, "custom");
        assert!((req.initial.x_kpc - (-12.5)).abs() < 1e-12);
        assert!((req.initial.y_kpc - 3.0).abs() < 1e-12);
        assert!((req.initial.z_kpc - 4.5).abs() < 1e-12);
        assert!((req.initial.vx_kms - 15.0).abs() < 1e-12);
        assert!((req.initial.vy_kms - (-210.0)).abs() < 1e-12);
        assert!((req.initial.vz_kms - 35.0).abs() < 1e-12);
        assert!((req.potential.bulge_a_kpc - 0.75).abs() < 1e-12);
        assert!((req.potential.disk_a_kpc - 3.4).abs() < 1e-12);
        assert!((req.potential.disk_b_kpc - 0.32).abs() < 1e-12);
        assert!((req.potential.halo_c_vir - 11.5).abs() < 1e-12);
        assert!((req.potential.halo_qy - 0.95).abs() < 1e-12);
        assert!((req.potential.halo_qz - 0.88).abs() < 1e-12);
        assert_eq!(req.stream.seed, 1234);

        let res = cgs_core::galax_toolkit::run_galax_toolkit(&req).expect("run galax");
        assert!((res.initial.x_kpc - (-12.5)).abs() < 1e-12);
        assert!(res.orbit.len() >= 10);
    }

    #[test]
    fn test_envs_status_help_mentions_all_seven_bundled_groups() {
        use clap::CommandFactory;
        let cmd = Cli::command();
        let envs_cmd = cmd.find_subcommand("envs").expect("envs subcommand");
        let status_cmd = envs_cmd
            .find_subcommand("status")
            .expect("envs status subcommand");
        let about = status_cmd
            .get_about()
            .map(|s| s.to_string())
            .unwrap_or_default();
        for group in ["cgm", "sed", "dyn", "jax", "ppxf", "radex", "cigale"] {
            assert!(
                about.contains(group),
                "cgs envs status help must mention bundled group '{group}': {about}"
            );
        }
    }

    #[test]
    fn test_percent_encode_uri_component_encodes_spaces_and_specials() {
        assert_eq!(
            percent_encode_uri_component("my spectrum #1 & test%.fits"),
            "my%20spectrum%20%231%20%26%20test%25.fits"
        );
        assert_eq!(
            percent_encode_uri_component("safe_name-01.fits~"),
            "safe_name-01.fits~"
        );
    }

    #[test]
    fn test_survey_inspect_voxelize_backends_and_toolkit_upstream_parsing() {
        let cli_survey = Cli::try_parse_from([
            "cgs",
            "survey",
            "--n-rays",
            "12",
            "--b-min",
            "10",
            "--b-max",
            "150",
            "--model",
            "c23-fg20",
            "--absorbers",
            "--ions",
            "HI,OVI",
            "--json",
        ])
        .expect("parse survey");
        assert!(cli_survey.wants_json());
        assert!(matches!(cli_survey.command, Commands::Survey(_)));

        let cli_inspect =
            Cli::try_parse_from(["cgs", "inspect", "snap.cgs-snap", "--json"]).expect("inspect");
        assert!(cli_inspect.wants_json());
        assert!(matches!(cli_inspect.command, Commands::Inspect(_)));

        let cli_backends = Cli::try_parse_from([
            "cgs",
            "backends",
            "--set",
            "pyneb=preview",
            "--set",
            "cloudy=auto",
            "--json",
        ])
        .expect("parse backends --set");
        assert!(cli_backends.wants_json());

        assert!(
            Cli::try_parse_from(["cgs", "backends", "--set", "pyneb=preview", "--reset"]).is_err(),
            "--set and --reset must conflict"
        );
        assert!(
            Cli::try_parse_from(["cgs", "toolkit", "pyigm", "--status", "--upstream"]).is_err(),
            "--status and --upstream must conflict"
        );
    }

    #[test]
    fn test_toolkit_status_refresh_flag_and_uri() {
        let cli = Cli::try_parse_from(["cgs", "toolkit", "pyigm", "--status", "--refresh", "--json"])
            .expect("parse toolkit --status --refresh");
        assert!(cli.wants_json());
        match cli.command {
            Commands::Toolkit(args) => {
                assert_eq!(args.slug, "pyigm");
                assert!(args.status);
                assert!(args.refresh);
            }
            _ => panic!("expected Commands::Toolkit"),
        }

        assert!(
            Cli::try_parse_from(["cgs", "toolkit", "pyigm", "--refresh"]).is_err(),
            "--refresh must require --status"
        );
        assert!(
            Cli::try_parse_from(["cgs", "toolkit", "pyigm", "--upstream", "--refresh"]).is_err(),
            "--refresh must conflict with --upstream"
        );

        assert_eq!(
            build_toolkit_status_uri("pyigm", false),
            "/api/toolkits/pyigm/status"
        );
        assert_eq!(
            build_toolkit_status_uri("pyigm", true),
            "/api/toolkits/pyigm/status?refresh=true"
        );
        assert_eq!(
            build_toolkit_status_uri("galpy-gala", true),
            "/api/toolkits/galpy-gala/status?refresh=true"
        );
    }

    #[test]
    fn test_hosted_raycast_cli_parsing_and_conflicts() {
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--base-url",
            "https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main",
            "-b",
            "45.0",
            "--ions",
            "HI,MgII,OVI",
            "--lines",
            "OVI_1037, HI_1025",
            "--prefer-local",
            "--json",
        ])
        .expect("parse raycast hosted with -b");
        assert!(cli.wants_json());
        match cli.command {
            Commands::Raycast {
                subcommand: Some(RaycastSubcommand::Hosted(ray)),
                ..
            } => {
                assert_eq!(ray.object_id, "cgm-488530");
                assert_eq!(ray.b_kpc, Some(45.0));
                assert_eq!(ray.ions.as_deref(), Some("HI,MgII,OVI"));
                assert_eq!(
                    parse_line_ids(ray.lines.as_deref().unwrap()),
                    ["OVI_1037", "HI_1025"]
                );
                assert!(ray.prefer_local);
                assert!(ray.json);
            }
            _ => panic!("expected Commands::Raycast hosted subcommand"),
        }

        let cli_p0p1 = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--object-id",
            "cgm-488530",
            "--p0",
            "-25,0,-150",
            "--p1",
            "25,0,150",
            "--instrument",
            "COS-G130M",
            "--snr",
            "25",
            "--model",
            "c23-fg20",
            "--hi-model",
            "cloudy",
            "--no-absorbers",
        ])
        .expect("parse raycast hosted with --p0/--p1");
        assert!(!cli_p0p1.wants_json());

        assert!(
            Cli::try_parse_from(["cgs", "raycast", "hosted", "--p0", "0,0,-100"]).is_err(),
            "--p0 without --p1 must fail"
        );
        assert!(
            Cli::try_parse_from([
                "cgs",
                "raycast",
                "hosted",
                "--b-kpc",
                "30",
                "--p0",
                "0,0,-100",
                "--p1",
                "0,0,100"
            ])
            .is_err(),
            "--b-kpc must conflict with --p0/--p1"
        );
        assert!(
            Cli::try_parse_from([
                "cgs",
                "raycast",
                "hosted",
                "--b-kpc",
                "30",
                "--impact-b",
                "0.25"
            ])
            .is_err(),
            "--b-kpc must conflict with --impact-b"
        );
    }

    #[test]
    fn test_hosted_raycast_payload_serialization_and_validation() {
        // 1. Impact parameter in kpc converts to exact p0->p1 segment with impact parameter b_kpc
        let cli_b = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--b-kpc",
            "35.0",
            "--length-kpc",
            "300.0",
            "--azimuth-deg",
            "30.0",
            "--inclination-deg",
            "60.0",
            "--ions",
            "HI, OVI , CIV",
            "--prefer-local",
            "--no-absorbers",
        ])
        .expect("parse");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli_b.command
        else {
            panic!("expected Raycast hosted");
        };
        let payload = build_hosted_raycast_request_body(&ray).expect("build payload");
        assert_eq!(payload["object_id"], "cgm-488530");
        assert_eq!(payload["ions"], serde_json::json!(["HI", "OVI", "CIV"]));
        assert_eq!(payload["prefer_local"], true);
        assert_eq!(payload["include_absorbers"], false);
        assert!(payload.get("impact_b").is_none());

        let p0: [f64; 3] = serde_json::from_value(payload["p0"].clone()).unwrap();
        let p1: [f64; 3] = serde_json::from_value(payload["p1"].clone()).unwrap();
        let dx = p1[0] - p0[0];
        let dy = p1[1] - p0[1];
        let dz = p1[2] - p0[2];
        let len = (dx * dx + dy * dy + dz * dz).sqrt();
        assert!((len - 300.0).abs() < 1e-6, "length={len}");
        let b_actual = ray_impact_parameter_kpc(p0, [dx / len, dy / len, dz / len], [0.0, 0.0, 0.0]);
        assert!((b_actual - 35.0).abs() < 1e-6, "b_actual={b_actual}");

        // 2. Normalized --impact-b forwards angular fields directly
        let cli_frac = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--object-id",
            "cgm-488530",
            "--impact-b",
            "0.4",
            "--azimuth-deg",
            "45",
            "--inclination-deg",
            "75",
            "--instrument",
            "COS-G130M",
            "--snr",
            "20",
            "--model",
            "c23-fg20",
            "--hi-model",
            "cloudy",
        ])
        .expect("parse frac");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray_frac)),
            ..
        } = cli_frac.command
        else {
            panic!("expected Raycast hosted");
        };
        let payload_frac = build_hosted_raycast_request_body(&ray_frac).expect("build frac payload");
        assert_eq!(payload_frac["impact_b"], 0.4);
        assert_eq!(payload_frac["azimuth_deg"], 45.0);
        assert_eq!(payload_frac["inclination_deg"], 75.0);
        assert_eq!(payload_frac["instrument"], "COS-G130M");
        assert_eq!(payload_frac["snr"], 20.0);
        assert_eq!(payload_frac["model"], "c23-fg20");
        assert_eq!(payload_frac["hi_model"], "cloudy");
        assert!(payload_frac.get("p0").is_none());

        // 3. Validation errors
        let bad_b =
            Cli::try_parse_from(["cgs", "raycast", "hosted", "--b-kpc", "-10.0"]).unwrap();
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(rb)),
            ..
        } = bad_b.command
        else {
            panic!()
        };
        assert!(matches!(
            build_hosted_raycast_request_body(&rb),
            Err(CliError::Usage(_))
        ));

        let bad_ions =
            Cli::try_parse_from(["cgs", "raycast", "hosted", "--ions", " , "]).unwrap();
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ri)),
            ..
        } = bad_ions.command
        else {
            panic!()
        };
        assert!(matches!(
            build_hosted_raycast_request_body(&ri),
            Err(CliError::Usage(_))
        ));

        let bad_seg = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--p0",
            "10,20,30",
            "--p1",
            "10,20,30",
        ])
        .unwrap();
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(rs)),
            ..
        } = bad_seg.command
        else {
            panic!()
        };
        assert!(matches!(
            build_hosted_raycast_request_body(&rs),
            Err(CliError::Usage(_))
        ));
    }

    #[test]
    fn test_hosted_raycast_endpoint_resolution() {
        assert_eq!(
            resolve_hosted_raycast_endpoint("http://127.0.0.1:8790").unwrap(),
            "http://127.0.0.1:8790/api/hosted/raycast"
        );
        assert_eq!(
            resolve_hosted_raycast_endpoint("https://api.example.org/").unwrap(),
            "https://api.example.org/api/hosted/raycast"
        );
        assert_eq!(
            resolve_hosted_raycast_endpoint("http://127.0.0.1:8790/api/hosted/raycast").unwrap(),
            "http://127.0.0.1:8790/api/hosted/raycast"
        );
        assert!(matches!(
            resolve_hosted_raycast_endpoint("ftp://example.org"),
            Err(CliError::Usage(_))
        ));
    }

    #[test]
    fn test_hosted_raycast_summary_formatting_success_and_unavailable() {
        let ok_body = serde_json::json!({
            "available": true,
            "source": "hosted_option_b",
            "object_id": "cgm-488530",
            "bundle_url": "https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/gas.cgs1",
            "cache_status": "disk_hit",
            "oracle_proxied": false,
            "model": "c23-fg20",
            "model_label": "CLOUDY c23.01 / FG20",
            "hi_source": "snapshot_xHI",
            "num_cells_intersected": 42,
            "total_nh_cm2": 1.0e20,
            "raycast_ms": 1.25,
            "voigt_ms": 2.50,
            "total_ms": 3.75,
            "spectra": [
                {
                    "label": "O VI 1032",
                    "log10_n_cm2": 14.32,
                    "v_centroid_kms": -12.4,
                    "kinematics": {
                        "ew_ma": 185.6,
                        "v_centroid_kms": -12.4,
                        "dv90_kms": 94.2
                    }
                }
            ],
            "absorbers": [
                { "ion": "OVI", "log10_n_cm2": 14.32 }
            ]
        });
        assert!(!is_hosted_raycast_unavailable(&ok_body));
        let ok_summary = format_hosted_raycast_summary(&ok_body);
        assert!(ok_summary.contains("Hosted Option B Raycast: cgm-488530"));
        assert!(ok_summary.contains("cache: disk_hit"));
        assert!(ok_summary.contains("log10(N_H): 20.00"));
        assert!(ok_summary.contains("O VI 1032"));
        assert!(ok_summary.contains("14.32"));
        assert!(ok_summary.contains("SPICE absorbers: 1"));

        let unavail_body = serde_json::json!({
            "available": false,
            "source": "hosted_option_b_unavailable",
            "object_id": "cgm-999999",
            "fallback_reason": "No Option B CGS1 gas bundle is published on Hugging Face yet for cgm-999999.",
            "checked_urls": [
                "https://huggingface.co/datasets/tanmay-starslab/tng50-sub488530-viz/resolve/main/999999/gas.cgs1"
            ],
            "oracle_note": "Oracle upstream disabled",
            "error": "cache miss with prefer_local=true"
        });
        assert!(is_hosted_raycast_unavailable(&unavail_body));
        let unavail_summary = format_hosted_raycast_summary(&unavail_body);
        assert!(unavail_summary.contains("Hosted Option B Raycast Unavailable: cgm-999999"));
        assert!(unavail_summary.contains("No Option B CGS1 gas bundle"));
        assert!(unavail_summary.contains("Oracle:  Oracle upstream disabled"));
        assert!(unavail_summary.contains("999999/gas.cgs1"));
    }

    #[tokio::test]
    async fn test_hosted_raycast_in_process_unavailable_with_prefer_local() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!(
            "cgs-cli-hosted-unavail-{}-{nanos}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist".to_string(), tmp.join("cache"));
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-uncached-999999",
            "--b-kpc",
            "40.0",
            "--ions",
            "HI,OVI",
            "--prefer-local",
            "--json",
        ])
        .expect("parse");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!()
        };
        let payload = build_hosted_raycast_request_body(&ray).expect("payload");
        let (code, body) =
            invoke_local_api_json(state, "POST", "/api/hosted/raycast", Some(payload))
                .await
                .expect("in-process hosted raycast");
        assert!(code == 404 || code == 503, "unexpected HTTP {code}: {body}");
        assert!(is_hosted_raycast_unavailable(&body), "body={body}");
        assert_eq!(body["available"], false);
        assert_eq!(body["source"], "hosted_option_b_unavailable");
        assert_eq!(body["object_id"], "cgm-uncached-999999");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_remote_gzip_and_cache_header_telemetry_helpers() {
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(parse_cache_status_header(&headers), None);
        headers.insert("x-cgs-cache", reqwest::header::HeaderValue::from_static("hit"));
        assert_eq!(parse_cache_status_header(&headers).as_deref(), Some("HIT"));
        headers.insert(
            "x-cgs-cache",
            reqwest::header::HeaderValue::from_static("  miss "),
        );
        assert_eq!(parse_cache_status_header(&headers).as_deref(), Some("MISS"));
        headers.insert("x-cgs-cache", reqwest::header::HeaderValue::from_static("   "));
        assert_eq!(parse_cache_status_header(&headers), None);

        assert_eq!(format_cache_latency_suffix(12.34, Some("HIT")), "12.34 ms, cache: HIT");
        assert_eq!(format_cache_latency_suffix(12.34, None), "12.34 ms");

        assert_eq!(build_backends_status_uri(false), "/api/backends/status");
        assert_eq!(
            build_backends_status_uri(true),
            "/api/backends/status?refresh=true"
        );

        assert_eq!(
            resolve_remote_api_url("http://127.0.0.1:8790/", "/api/backends/status?refresh=true")
                .expect("resolve backends url"),
            "http://127.0.0.1:8790/api/backends/status?refresh=true"
        );
        assert_eq!(
            resolve_remote_api_url("http://127.0.0.1:8790/api/health", "/api/health")
                .expect("resolve health url"),
            "http://127.0.0.1:8790/api/health"
        );
        assert!(resolve_remote_api_url("ftp://127.0.0.1:8790", "/api/health").is_err());

        let cli_backends = Cli::try_parse_from([
            "cgs",
            "backends",
            "--url",
            "http://127.0.0.1:8790",
            "--refresh",
            "--token",
            "tok123",
            "--timeout-ms",
            "5000",
        ])
        .expect("parse remote backends");
        match cli_backends.command {
            Commands::Backends(args) => {
                assert!(args.refresh);
                assert_eq!(args.url.as_deref(), Some("http://127.0.0.1:8790"));
                assert_eq!(args.token.as_deref(), Some("tok123"));
                assert_eq!(args.timeout_ms, 5000);
            }
            _ => panic!("expected Commands::Backends"),
        }

        let cli_toolkit = Cli::try_parse_from([
            "cgs",
            "toolkit",
            "pyigm",
            "--status",
            "--refresh",
            "--url",
            "http://127.0.0.1:8790",
            "--token",
            "tok123",
            "--timeout-ms",
            "7500",
        ])
        .expect("parse remote toolkit status");
        match cli_toolkit.command {
            Commands::Toolkit(args) => {
                assert_eq!(args.slug, "pyigm");
                assert!(args.status);
                assert!(args.refresh);
                assert_eq!(args.url.as_deref(), Some("http://127.0.0.1:8790"));
                assert_eq!(args.token.as_deref(), Some("tok123"));
                assert_eq!(args.timeout_ms, 7500);
            }
            _ => panic!("expected Commands::Toolkit"),
        }

        // Guard against accidental drift in the 34 top-level CLI subcommands documented in
        // CITATION.cff / .zenodo.json / paper/paper.md.
        assert_eq!(Cli::command().get_subcommands().count(), 34);
    }

    #[tokio::test]
    async fn test_invoke_remote_api_json_sends_gzip_and_parses_cache_headers() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let addr = listener.local_addr().expect("mock addr");

        let server = tokio::spawn(async move {
            let mut recorded = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.expect("accept");
                let mut buf = [0u8; 4096];
                let n = stream.read(&mut buf).await.expect("read req");
                let req_text = String::from_utf8_lossy(&buf[..n]).to_string();
                let first_line = req_text.lines().next().unwrap_or("").to_string();
                let is_refresh = first_line.contains("?refresh=true");
                let has_gzip = req_text.lines().any(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower.starts_with("accept-encoding:") && lower.contains("gzip")
                });
                let has_auth = req_text.lines().any(|line| {
                    line.eq_ignore_ascii_case("authorization: bearer secret-w170c")
                });
                recorded.push((first_line, has_gzip, has_auth));

                let cache_val = if is_refresh { "MISS" } else { "HIT" };
                let payload = serde_json::json!({
                    "toolkit_id": "pyigm",
                    "available": true,
                    "refresh_seen": is_refresh,
                    "padding": "HaloSight-CGM-gzip-compression-payload-".repeat(32)
                });
                let raw_json = serde_json::to_vec(&payload).expect("serialize");
                let mut enc = GzEncoder::new(Vec::new(), Compression::default());
                enc.write_all(&raw_json).expect("gzip write");
                let gz_bytes = enc.finish().expect("gzip finish");
                assert!(
                    gz_bytes.len() < raw_json.len(),
                    "expected gzip to compress payload"
                );

                let header = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: {cache_val}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    gz_bytes.len()
                );
                stream.write_all(header.as_bytes()).await.expect("write hdr");
                stream.write_all(&gz_bytes).await.expect("write body");
            }
            recorded
        });

        let base = format!("http://{addr}");
        let hit = invoke_remote_api_json(
            &base,
            reqwest::Method::GET,
            &build_toolkit_status_uri("pyigm", false),
            Some("secret-w170c"),
            5_000,
            None,
            "Toolkit 'pyigm'",
        )
        .await
        .expect("remote HIT");
        assert_eq!(hit.status_code, 200);
        assert_eq!(hit.cache_status.as_deref(), Some("HIT"));
        assert_eq!(hit.body["toolkit_id"], "pyigm");
        assert_eq!(hit.body["refresh_seen"], false);

        let miss = invoke_remote_api_json(
            &base,
            reqwest::Method::GET,
            &build_toolkit_status_uri("pyigm", true),
            Some("secret-w170c"),
            5_000,
            None,
            "Toolkit 'pyigm'",
        )
        .await
        .expect("remote MISS");
        assert_eq!(miss.status_code, 200);
        assert_eq!(miss.cache_status.as_deref(), Some("MISS"));
        assert_eq!(miss.body["refresh_seen"], true);

        let recorded = server.await.expect("join server");
        assert_eq!(recorded.len(), 2);
        assert!(recorded[0].0.starts_with("GET /api/toolkits/pyigm/status HTTP/"));
        assert!(recorded[0].1, "HIT request must send Accept-Encoding: gzip");
        assert!(recorded[0].2, "HIT request must forward Bearer token");
        assert!(recorded[1]
            .0
            .starts_with("GET /api/toolkits/pyigm/status?refresh=true HTTP/"));
        assert!(recorded[1].1, "MISS request must send Accept-Encoding: gzip");
        assert!(recorded[1].2, "MISS request must forward Bearer token");
    }

    #[test]
    fn test_hosted_raycast_b_list_cli_parsing_and_validation() {
        // Valid --b-list + --csv-out parsing
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--b-list",
            "15,30,60,100",
            "--csv-out",
            "/tmp/radial_sweep.csv",
            "--ions",
            "HI,OVI",
            "--json",
        ])
        .expect("parse raycast hosted with --b-list and --csv-out");
        assert!(cli.wants_json());
        match cli.command {
            Commands::Raycast {
                subcommand: Some(RaycastSubcommand::Hosted(ray)),
                ..
            } => {
                assert_eq!(ray.b_list.as_deref(), Some("15,30,60,100"));
                assert_eq!(
                    ray.csv_out.as_deref(),
                    Some(Path::new("/tmp/radial_sweep.csv"))
                );
                assert!(ray.b_kpc.is_none());
                assert!(ray.json);
            }
            _ => panic!("expected Commands::Raycast hosted"),
        }

        // Mutual exclusion with --b-kpc / -b / --impact-b / --p0 / --p1
        for bad_args in [
            vec![
                "cgs", "raycast", "hosted", "--b-list", "15,30", "--b-kpc", "20",
            ],
            vec!["cgs", "raycast", "hosted", "--b-list", "15,30", "-b", "20"],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--b-list",
                "15,30",
                "--impact-b",
                "0.25",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--b-list",
                "15,30",
                "--p0",
                "0,0,-100",
                "--p1",
                "0,0,100",
            ],
        ] {
            assert!(
                Cli::try_parse_from(&bad_args).is_err(),
                "expected conflict for {bad_args:?}"
            );
        }

        // Valid b-list parsing
        assert_eq!(
            parse_hosted_b_list("0, 15.5, 30, 60, 100").unwrap(),
            vec![0.0, 15.5, 30.0, 60.0, 100.0]
        );
        assert_eq!(parse_hosted_b_list("42.25").unwrap(), vec![42.25]);

        // Reject empty, negative, non-finite, malformed values
        for bad in [
            "",
            "   ",
            ",",
            "15,",
            ",15",
            "15,,30",
            "-5",
            "15,-30,60",
            "NaN",
            "15,NaN",
            "inf",
            "-inf",
            "15,abc",
        ] {
            assert!(
                matches!(parse_hosted_b_list(bad), Err(CliError::Usage(_))),
                "expected Usage error for --b-list '{bad}'"
            );
        }

        // Top-level subcommand count remains strictly 34
        assert_eq!(Cli::command().get_subcommands().count(), 34);
    }

    #[test]
    fn test_hosted_raycast_sweep_json_table_and_csv_formatting() {
        let ok_15 = build_hosted_raycast_sweep_entry(
            Some(15.0),
            None,
            None,
            "cgm-488530",
            200,
            serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "oracle_proxied": false,
                "model": "c23-fg20",
                "hi_source": "snapshot_xHI",
                "num_cells_intersected": 48,
                "total_nh_cm2": 1.0e20,
                "total_ms": 4.25,
                "estimator": { "id": "kernel_integral" },
                "cold_phase": "none: test",
                "spectra": [
                    {
                        "label": "HI 1216",
                        "b_turb_kms": 5.0,
                        "log10_n_cm2": 18.40,
                        "kinematics": { "ew_ma": 412.0, "v_centroid_kms": -5.0, "dv90_kms": 80.0 }
                    },
                    {
                        "label": "O VI 1032",
                        "log10_n_cm2": 14.32,
                        "kinematics": { "ew_ma": 185.6, "v_centroid_kms": -12.4, "dv90_kms": 94.2 }
                    }
                ]
            }),
            Some(5.12),
            Some("HIT".to_string()),
        );
        let unavail_30 = build_hosted_raycast_sweep_entry(
            Some(30.0),
            None,
            None,
            "cgm-488530",
            404,
            serde_json::json!({
                "available": false,
                "source": "hosted_option_b_unavailable",
                "object_id": "cgm-488530",
                "fallback_reason": "No Option B CGS1 gas bundle, cache miss",
                "error": "bundle missing, prefer_local=true"
            }),
            Some(1.05),
            Some("MISS".to_string()),
        );

        let entries = vec![ok_15, unavail_30];

        // 1. JSON array output
        let json_val = hosted_raycast_sweep_to_json(&entries);
        let arr = json_val.as_array().expect("JSON array");
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["b_kpc"], 15.0);
        assert_eq!(arr[0]["status"], "ok");
        assert_eq!(arr[0]["provenance"], "hosted_option_b/disk_hit");
        assert_eq!(arr[0]["ions"][0]["label"], "HI 1216");
        assert_eq!((&arr[0]["b_turb_kms"], &arr[0]["estimator"]), (&serde_json::json!(5.0), &serde_json::json!("kernel_integral")));
        assert_eq!(arr[0]["ions"][1]["ew_ma"], 185.6);
        assert_eq!(arr[1]["b_kpc"], 30.0);
        assert_eq!(arr[1]["status"], "unavailable");
        assert_eq!(arr[1]["http_status"], 404);
        assert_eq!(arr[1]["provenance"], "hosted_option_b_unavailable");
        assert_eq!(arr[1]["ions"].as_array().unwrap().len(), 0);

        // 2. Summary table output
        let table =
            format_hosted_raycast_sweep_table(&entries, Some("http://127.0.0.1:8790/api/hosted/raycast"));
        assert!(table.contains("Hosted Option B Radial Sweep: cgm-488530 (2 impact parameters: 1 ok, 1 unavailable)"));
        assert!(table.contains("Endpoint:  http://127.0.0.1:8790/api/hosted/raycast"));
        assert!(table.contains("hosted_option_b/disk_hit"));
        assert!(table.contains("HI 1216: 18.40 / 412.0 mA"));
        assert!(table.contains("O VI 1032: 14.32 / 185.6 mA"));
        assert!(table.contains("unavailable"));

        // 3. CSV output with RFC-4180 quoting for commas in error message
        let csv = format_hosted_raycast_sweep_csv(&entries);
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 3, "header + 2 rows: {csv}");
        assert_eq!(
            lines[0],
            "b_kpc,azimuth_deg,object_id,status,provenance,log10_total_nh_cm2,num_cells,total_ms,b_turb_kms,estimator,cold_phase,HI_1216_log10_n_cm2,HI_1216_ew_ma,O_VI_1032_log10_n_cm2,O_VI_1032_ew_ma,error"
        );
        assert!(lines[1].starts_with("15.000,,cgm-488530,ok,hosted_option_b/disk_hit,20.0000,48,4.250,5,kernel_integral,none: test,18.4000,412.000,14.3200,185.600,"));
        assert!(lines[2].starts_with("30.000,,cgm-488530,unavailable,hosted_option_b_unavailable,,,,,,,,,,"));
        assert!(lines[2].ends_with("\"bundle missing, prefer_local=true\""));

        // 4. Preserve finite negative log10_n_cm2 for weak columns (< 1 cm^-2)
        let weak_entry = build_hosted_raycast_sweep_entry(
            Some(200.0),
            Some(45.0),
            None,
            "cgm-488530",
            200,
            serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "spectra": [
                    {
                        "label": "Mg II 2796",
                        "log10_n_cm2": -1.25,
                        "kinematics": { "ew_ma": 0.0 }
                    }
                ]
            }),
            None,
            None,
        );
        let weak_json = hosted_raycast_sweep_to_json(std::slice::from_ref(&weak_entry));
        assert_eq!(weak_json[0]["ions"][0]["log10_n_cm2"], -1.25);
        let weak_csv = format_hosted_raycast_sweep_csv(&[weak_entry]);
        assert!(weak_csv.contains("-1.2500,0.000"), "weak_csv={weak_csv}");
    }

    #[tokio::test]
    async fn test_hosted_raycast_b_list_loopback_mock_sweep_ok_and_unavailable() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let addr = listener.local_addr().expect("mock addr");

        let server = tokio::spawn(async move {
            let mut seen_b_kpc = Vec::new();
            let mut seen_gzip = Vec::new();
            let mut seen_auth = Vec::new();

            for idx in 0..3 {
                let (mut stream, _) = listener.accept().await.expect("accept");
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                // Read HTTP headers + Content-Length body
                let header_end = loop {
                    let n = stream.read(&mut chunk).await.expect("read");
                    assert!(n > 0, "unexpected EOF reading request {idx}");
                    raw.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let headers_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
                let content_len: usize = headers_str
                    .lines()
                    .find_map(|line| {
                        let lower = line.to_ascii_lowercase();
                        lower
                            .strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                while raw.len() < header_end + content_len {
                    let n = stream.read(&mut chunk).await.expect("read body");
                    assert!(n > 0, "unexpected EOF reading body {idx}");
                    raw.extend_from_slice(&chunk[..n]);
                }

                let has_gzip = headers_str.lines().any(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower.starts_with("accept-encoding:") && lower.contains("gzip")
                });
                let has_auth = headers_str.lines().any(|line| {
                    line.eq_ignore_ascii_case("authorization: bearer sweep-token-177b")
                });
                seen_gzip.push(has_gzip);
                seen_auth.push(has_auth);

                let req_json: serde_json::Value =
                    serde_json::from_slice(&raw[header_end..header_end + content_len])
                        .expect("parse POST body");
                let p0: [f64; 3] = serde_json::from_value(req_json["p0"].clone()).unwrap();
                let p1: [f64; 3] = serde_json::from_value(req_json["p1"].clone()).unwrap();
                let dx = p1[0] - p0[0];
                let dy = p1[1] - p0[1];
                let dz = p1[2] - p0[2];
                let len = (dx * dx + dy * dy + dz * dz).sqrt();
                let b_actual =
                    ray_impact_parameter_kpc(p0, [dx / len, dy / len, dz / len], [0.0, 0.0, 0.0]);
                seen_b_kpc.push(b_actual);

                // Middle sightline (b=30) returns 404 HostedRayCastUnavailable; others return gzipped 200 OK
                let (status_line, cache_hdr, payload) = if idx == 1 {
                    (
                        "HTTP/1.1 404 Not Found",
                        "MISS",
                        serde_json::json!({
                            "available": false,
                            "source": "hosted_option_b_unavailable",
                            "object_id": "cgm-488530",
                            "fallback_reason": "Simulated unavailable bundle at b=30 kpc",
                            "error": "HostedRayCastUnavailable"
                        }),
                    )
                } else {
                    (
                        "HTTP/1.1 200 OK",
                        "HIT",
                        serde_json::json!({
                            "available": true,
                            "source": "hosted_option_b",
                            "object_id": "cgm-488530",
                            "cache_status": "disk_hit",
                            "oracle_proxied": false,
                            "model": "c23-fg20",
                            "hi_source": "snapshot_xHI",
                            "num_cells_intersected": 36,
                            "total_nh_cm2": 1.0e19,
                            "total_ms": 3.5,
                            "spectra": [
                                {
                                    "label": "O VI 1032",
                                    "log10_n_cm2": if idx == 0 { 14.40 } else { 13.75 },
                                    "kinematics": {
                                        "ew_ma": if idx == 0 { 210.0 } else { 64.5 },
                                        "v_centroid_kms": -8.0,
                                        "dv90_kms": 72.0
                                    }
                                }
                            ]
                        }),
                    )
                };

                let raw_json = serde_json::to_vec(&payload).expect("serialize");
                let mut enc = GzEncoder::new(Vec::new(), Compression::default());
                enc.write_all(&raw_json).expect("gzip write");
                let gz_bytes = enc.finish().expect("gzip finish");

                let header = format!(
                    "{status_line}\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: {cache_hdr}\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    gz_bytes.len()
                );
                stream.write_all(header.as_bytes()).await.expect("write hdr");
                stream.write_all(&gz_bytes).await.expect("write body");
            }

            (seen_b_kpc, seen_gzip, seen_auth)
        });

        let base_url = format!("http://{addr}");
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--token",
            "sweep-token-177b",
            "--b-list",
            "15,30,60",
            "--ions",
            "OVI",
            "--json",
        ])
        .expect("parse sweep cli");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!("expected Raycast hosted");
        };

        let b_vals: Vec<Option<f64>> = parse_hosted_b_list(ray.b_list.as_deref().unwrap())
            .expect("parse b_list")
            .into_iter()
            .map(Some)
            .collect();
        let (entries, endpoint) = execute_hosted_raycast_sweep(&ray, &b_vals, &[None], &[None], None)
            .await
            .expect("sweep must succeed even with 404 HostedRayCastUnavailable");

        assert_eq!(
            endpoint.as_deref(),
            Some(format!("{base_url}/api/hosted/raycast").as_str())
        );
        assert_eq!(entries.len(), 3);
        assert_eq!(entries[0].b_kpc, Some(15.0));
        assert_eq!(entries[0].status, "ok");
        assert_eq!(entries[0].http_status, 200);
        assert_eq!(entries[0].http_cache_status.as_deref(), Some("HIT"));
        assert_eq!(entries[0].ions[0].log10_n_cm2, Some(14.40));

        assert_eq!(entries[1].b_kpc, Some(30.0));
        assert_eq!(entries[1].status, "unavailable");
        assert_eq!(entries[1].http_status, 404);
        assert_eq!(entries[1].provenance, "hosted_option_b_unavailable");

        assert_eq!(entries[2].b_kpc, Some(60.0));
        assert_eq!(entries[2].status, "ok");
        assert_eq!(entries[2].ions[0].ew_ma, Some(64.5));

        // Verify CSV round-trip to temp file
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let csv_path = std::env::temp_dir().join(format!(
            "cgs-cli-b-sweep-{}-{nanos}/profile.csv",
            std::process::id()
        ));
        write_hosted_raycast_csv(&csv_path, &entries).expect("write sweep csv");
        let csv_text = std::fs::read_to_string(&csv_path).expect("read sweep csv");
        assert_eq!(csv_text.lines().count(), 4);
        assert!(csv_text.contains("O_VI_1032_log10_n_cm2,O_VI_1032_ew_ma"));
        assert!(csv_text.contains("30.000,,cgm-488530,unavailable"));
        let _ = std::fs::remove_dir_all(csv_path.parent().unwrap());

        let (seen_b_kpc, seen_gzip, seen_auth) = server.await.expect("join mock server");
        assert_eq!(seen_b_kpc.len(), 3);
        assert!((seen_b_kpc[0] - 15.0).abs() < 1e-6);
        assert!((seen_b_kpc[1] - 30.0).abs() < 1e-6);
        assert!((seen_b_kpc[2] - 60.0).abs() < 1e-6);
        assert!(seen_gzip.iter().all(|&g| g), "all sweep requests must send Accept-Encoding: gzip");
        assert!(seen_auth.iter().all(|&a| a), "all sweep requests must forward Bearer token");
    }

    #[tokio::test]
    async fn test_hosted_raycast_b_list_in_process_graceful_unavailable() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!(
            "cgs-cli-hosted-sweep-local-{}-{nanos}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist".to_string(), tmp.join("cache"));
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-uncached-999999",
            "--b-list",
            "15,45",
            "--prefer-local",
            "--json",
        ])
        .expect("parse");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!()
        };
        let b_vals: Vec<Option<f64>> = parse_hosted_b_list(ray.b_list.as_deref().unwrap())
            .unwrap()
            .into_iter()
            .map(Some)
            .collect();
        let (entries, endpoint) =
            execute_hosted_raycast_sweep(&ray, &b_vals, &[None], &[None], Some(state))
                .await
                .expect("in-process sweep should handle unavailable gracefully");
        assert!(endpoint.is_none());
        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].b_kpc, Some(15.0));
        assert_eq!(entries[0].status, "unavailable");
        assert_eq!(entries[1].b_kpc, Some(45.0));
        assert_eq!(entries[1].status, "unavailable");
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_hosted_raycast_azimuth_list_cli_parsing_and_validation() {
        // 1. Valid 2D --b-list + --azimuth-list + --csv-out + --json
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,45,90",
            "--csv-out",
            "/tmp/az_radial_grid.csv",
            "--json",
        ])
        .expect("parse 2D b-list + azimuth-list");
        assert!(cli.wants_json());
        match cli.command {
            Commands::Raycast {
                subcommand: Some(RaycastSubcommand::Hosted(ray)),
                ..
            } => {
                assert_eq!(ray.b_list.as_deref(), Some("15,60"));
                assert_eq!(ray.azimuth_list.as_deref(), Some("0,45,90"));
                assert!(ray.azimuth_deg.is_none());
            }
            _ => panic!("expected Raycast hosted"),
        }

        // 2. Valid --azimuth-list with single --b-kpc, --impact-b, and negative azimuth angles
        for good_args in [
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--b-kpc",
                "30",
                "--azimuth-list",
                "-45,0,45,90",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--impact-b",
                "0.35",
                "--azimuth-list",
                "0,90",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--azimuth-list",
                "-90,0,90",
            ],
        ] {
            assert!(
                Cli::try_parse_from(&good_args).is_ok(),
                "expected valid parse for {good_args:?}"
            );
        }

        // 3. Mutual exclusion with --azimuth-deg and --p0/--p1
        for bad_args in [
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--azimuth-list",
                "0,45,90",
                "--azimuth-deg",
                "30",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--azimuth-list",
                "0,45,90",
                "--p0",
                "0,0,-100",
                "--p1",
                "0,0,100",
            ],
        ] {
            assert!(
                Cli::try_parse_from(&bad_args).is_err(),
                "expected conflict for {bad_args:?}"
            );
        }

        // 4. Valid azimuth-list parsing (including negative and fractional angles)
        assert_eq!(
            parse_hosted_azimuth_list("-90, 0, 45.5, 90, 180").unwrap(),
            vec![-90.0, 0.0, 45.5, 90.0, 180.0]
        );
        assert_eq!(parse_hosted_azimuth_list("30").unwrap(), vec![30.0]);

        // 5. Reject empty, malformed, and non-finite azimuth values
        for bad in [
            "",
            "   ",
            ",",
            "0,",
            ",45",
            "0,,90",
            "NaN",
            "0,NaN",
            "inf",
            "-inf",
            "0,45,abc",
        ] {
            assert!(
                matches!(parse_hosted_azimuth_list(bad), Err(CliError::Usage(_))),
                "expected Usage error for --azimuth-list '{bad}'"
            );
        }

        // 6. Top-level subcommand count remains strictly 34
        assert_eq!(Cli::command().get_subcommands().count(), 34);
    }

    #[test]
    fn test_hosted_raycast_2d_grid_sweep_json_table_and_csv() {
        let e1 = build_hosted_raycast_sweep_entry(
            Some(15.0),
            Some(0.0),
            None,
            "cgm-488530",
            200,
            serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "num_cells_intersected": 40,
                "total_nh_cm2": 1.0e20,
                "total_ms": 3.1,
                "spectra": [
                    {
                        "label": "Mg II 2796",
                        "log10_n_cm2": 13.80,
                        "kinematics": { "ew_ma": 240.0 }
                    }
                ]
            }),
            Some(4.0),
            Some("HIT".to_string()),
        );
        let e2 = build_hosted_raycast_sweep_entry(
            Some(15.0),
            Some(90.0),
            None,
            "cgm-488530",
            200,
            serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "num_cells_intersected": 52,
                "total_nh_cm2": 3.16227766e20,
                "total_ms": 3.8,
                "spectra": [
                    {
                        "label": "Mg II 2796",
                        "log10_n_cm2": 14.25,
                        "kinematics": { "ew_ma": 495.5 }
                    }
                ]
            }),
            Some(4.5),
            Some("HIT".to_string()),
        );
        let entries = vec![e1, e2];

        let json_val = hosted_raycast_sweep_to_json(&entries);
        let arr = json_val.as_array().expect("JSON array");
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["b_kpc"], 15.0);
        assert_eq!(arr[0]["azimuth_deg"], 0.0);
        assert_eq!(arr[1]["b_kpc"], 15.0);
        assert_eq!(arr[1]["azimuth_deg"], 90.0);

        let table = format_hosted_raycast_sweep_table(&entries, None);
        assert!(table.contains(
            "Hosted Option B Azimuthal-Radial Grid Sweep: cgm-488530 (2 sightlines: 2 ok, 0 unavailable)"
        ));
        assert!(table.contains("az [deg]"));
        assert!(table.contains("0.0"));
        assert!(table.contains("90.0"));

        let csv = format_hosted_raycast_sweep_csv(&entries);
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(
            lines[0],
            "b_kpc,azimuth_deg,object_id,status,provenance,log10_total_nh_cm2,num_cells,total_ms,b_turb_kms,estimator,cold_phase,Mg_II_2796_log10_n_cm2,Mg_II_2796_ew_ma,error"
        );
        assert!(lines[1].starts_with("15.000,0.000,cgm-488530,ok,hosted_option_b/disk_hit,20.0000,40,3.100,,,,13.8000,240.000,"));
        assert!(lines[2].starts_with("15.000,90.000,cgm-488530,ok,hosted_option_b/disk_hit,20.5000,52,3.800,,,,14.2500,495.500,"));
    }

    #[tokio::test]
    async fn test_hosted_raycast_2d_b_azimuth_loopback_mock_sweep() {
        use flate2::{write::GzEncoder, Compression};
        use std::io::Write;
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let addr = listener.local_addr().expect("mock addr");

        let server = tokio::spawn(async move {
            let mut seen_b_and_az: Vec<(f64, f64)> = Vec::new();
            let mut seen_gzip = Vec::new();
            let mut seen_auth = Vec::new();

            for idx in 0..6 {
                let (mut stream, _) = listener.accept().await.expect("accept");
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let header_end = loop {
                    let n = stream.read(&mut chunk).await.expect("read");
                    assert!(n > 0, "unexpected EOF reading request {idx}");
                    raw.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let headers_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
                let content_len: usize = headers_str
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                while raw.len() < header_end + content_len {
                    let n = stream.read(&mut chunk).await.expect("read body");
                    assert!(n > 0, "unexpected EOF reading body {idx}");
                    raw.extend_from_slice(&chunk[..n]);
                }

                seen_gzip.push(headers_str.lines().any(|line| {
                    let lower = line.to_ascii_lowercase();
                    lower.starts_with("accept-encoding:") && lower.contains("gzip")
                }));
                seen_auth.push(headers_str.lines().any(|line| {
                    line.eq_ignore_ascii_case("authorization: bearer grid-token-181g")
                }));

                let req_json: serde_json::Value =
                    serde_json::from_slice(&raw[header_end..header_end + content_len])
                        .expect("parse POST body");
                let p0: [f64; 3] = serde_json::from_value(req_json["p0"].clone()).unwrap();
                let p1: [f64; 3] = serde_json::from_value(req_json["p1"].clone()).unwrap();
                let dx = p1[0] - p0[0];
                let dy = p1[1] - p0[1];
                let dz = p1[2] - p0[2];
                let len = (dx * dx + dy * dy + dz * dz).sqrt();
                let b_actual =
                    ray_impact_parameter_kpc(p0, [dx / len, dy / len, dz / len], [0.0, 0.0, 0.0]);
                let az_actual = dz.atan2(dx).to_degrees();
                seen_b_and_az.push((b_actual, az_actual));

                let (status_line, payload) = if idx == 4 {
                    (
                        "HTTP/1.1 404 Not Found",
                        serde_json::json!({
                            "available": false,
                            "source": "hosted_option_b_unavailable",
                            "object_id": "cgm-488530",
                            "fallback_reason": "Simulated unavailable bundle at (60 kpc, 45 deg)",
                            "error": "HostedRayCastUnavailable"
                        }),
                    )
                } else {
                    (
                        "HTTP/1.1 200 OK",
                        serde_json::json!({
                            "available": true,
                            "source": "hosted_option_b",
                            "object_id": "cgm-488530",
                            "cache_status": "disk_hit",
                            "oracle_proxied": false,
                            "num_cells_intersected": 32 + idx,
                            "total_nh_cm2": 1.0e19,
                            "total_ms": 2.5,
                            "spectra": [
                                {
                                    "label": "O VI 1032",
                                    "log10_n_cm2": 14.0 + 0.05 * (idx as f64),
                                    "kinematics": { "ew_ma": 120.0 + 10.0 * (idx as f64) }
                                }
                            ]
                        }),
                    )
                };

                let raw_json = serde_json::to_vec(&payload).expect("serialize");
                let mut enc = GzEncoder::new(Vec::new(), Compression::default());
                enc.write_all(&raw_json).expect("gzip write");
                let gz_bytes = enc.finish().expect("gzip finish");

                let header = format!(
                    "{status_line}\r\nContent-Type: application/json\r\nContent-Encoding: gzip\r\nx-cgs-cache: HIT\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    gz_bytes.len()
                );
                stream.write_all(header.as_bytes()).await.expect("write hdr");
                stream.write_all(&gz_bytes).await.expect("write body");
            }
            (seen_b_and_az, seen_gzip, seen_auth)
        });

        let base_url = format!("http://{addr}");
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--token",
            "grid-token-181g",
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,45,90",
            "--json",
        ])
        .expect("parse 2D grid cli");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!("expected Raycast hosted");
        };

        let b_vals: Vec<Option<f64>> = parse_hosted_b_list(ray.b_list.as_deref().unwrap())
            .unwrap()
            .into_iter()
            .map(Some)
            .collect();
        let az_vals: Vec<Option<f64>> =
            parse_hosted_azimuth_list(ray.azimuth_list.as_deref().unwrap())
                .unwrap()
                .into_iter()
                .map(Some)
                .collect();
        let (entries, endpoint) =
            execute_hosted_raycast_sweep(&ray, &b_vals, &az_vals, &[None], None)
                .await
                .expect("2D sweep should succeed");

        assert_eq!(
            endpoint.as_deref(),
            Some(format!("{base_url}/api/hosted/raycast").as_str())
        );
        let expected_pairs = [
            (15.0, 0.0),
            (15.0, 45.0),
            (15.0, 90.0),
            (60.0, 0.0),
            (60.0, 45.0),
            (60.0, 90.0),
        ];
        assert_eq!(entries.len(), expected_pairs.len());
        for (idx, &(exp_b, exp_az)) in expected_pairs.iter().enumerate() {
            assert_eq!(entries[idx].b_kpc, Some(exp_b));
            assert_eq!(entries[idx].azimuth_deg, Some(exp_az));
        }
        assert_eq!(entries[4].status, "unavailable");
        assert_eq!(entries[4].http_status, 404);
        assert_eq!(entries[0].status, "ok");

        let csv_text = format_hosted_raycast_sweep_csv(&entries);
        assert_eq!(csv_text.lines().count(), 7);
        assert!(csv_text.starts_with("b_kpc,azimuth_deg,object_id,status,provenance,"));
        assert!(csv_text.contains("60.000,45.000,cgm-488530,unavailable,"));

        let (seen_b_and_az, seen_gzip, seen_auth) = server.await.expect("join mock server");
        assert_eq!(seen_b_and_az.len(), 6);
        for (idx, &(exp_b, exp_az)) in expected_pairs.iter().enumerate() {
            let (got_b, got_az) = seen_b_and_az[idx];
            assert!(
                (got_b - exp_b).abs() < 1e-6,
                "idx {idx}: expected b={exp_b}, got {got_b}"
            );
            assert!(
                (got_az - exp_az).abs() < 1e-6,
                "idx {idx}: expected az={exp_az}, got {got_az}"
            );
        }
        assert!(seen_gzip.iter().all(|&g| g));
        assert!(seen_auth.iter().all(|&a| a));
    }

    #[tokio::test]
    async fn test_hosted_raycast_impact_b_with_azimuth_list_loopback_mock() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let addr = listener.local_addr().expect("mock addr");

        let server = tokio::spawn(async move {
            let mut seen_payloads = Vec::new();
            for _ in 0..2 {
                let (mut stream, _) = listener.accept().await.expect("accept");
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let header_end = loop {
                    let n = stream.read(&mut chunk).await.expect("read");
                    assert!(n > 0);
                    raw.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let headers_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
                let content_len: usize = headers_str
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                while raw.len() < header_end + content_len {
                    let n = stream.read(&mut chunk).await.expect("read body");
                    assert!(n > 0);
                    raw.extend_from_slice(&chunk[..n]);
                }
                let req_json: serde_json::Value =
                    serde_json::from_slice(&raw[header_end..header_end + content_len]).unwrap();
                seen_payloads.push(req_json);

                let resp_body = serde_json::to_vec(&serde_json::json!({
                    "available": true,
                    "source": "hosted_option_b",
                    "object_id": "cgm-488530",
                    "cache_status": "disk_hit",
                    "num_cells_intersected": 22,
                    "total_nh_cm2": 1.0e19,
                    "total_ms": 1.8,
                    "spectra": []
                }))
                .unwrap();
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_body.len()
                );
                stream.write_all(hdr.as_bytes()).await.unwrap();
                stream.write_all(&resp_body).await.unwrap();
            }
            seen_payloads
        });

        let base_url = format!("http://{addr}");
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--impact-b",
            "0.35",
            "--azimuth-list",
            "-45,45",
        ])
        .expect("parse impact-b + azimuth-list");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!()
        };
        let az_vals: Vec<Option<f64>> =
            parse_hosted_azimuth_list(ray.azimuth_list.as_deref().unwrap())
                .unwrap()
                .into_iter()
                .map(Some)
                .collect();
        let (entries, _) =
            execute_hosted_raycast_sweep(&ray, &[ray.b_kpc], &az_vals, &[None], None)
                .await
                .expect("impact-b azimuth sweep");

        assert_eq!(entries.len(), 2);
        assert_eq!(entries[0].b_kpc, None);
        assert_eq!(entries[0].azimuth_deg, Some(-45.0));
        assert_eq!(entries[1].b_kpc, None);
        assert_eq!(entries[1].azimuth_deg, Some(45.0));

        let seen = server.await.unwrap();
        assert_eq!(seen.len(), 2);
        assert_eq!(seen[0]["impact_b"], 0.35);
        assert_eq!(seen[0]["azimuth_deg"], -45.0);
        assert_eq!(seen[1]["impact_b"], 0.35);
        assert_eq!(seen[1]["azimuth_deg"], 45.0);
    }

    #[tokio::test]
    async fn test_hosted_raycast_2d_grid_in_process_reused_app_state() {
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let tmp = std::env::temp_dir().join(format!(
            "cgs-cli-hosted-2d-local-{}-{nanos}",
            std::process::id()
        ));
        let state = AppState::new("ui/dist".to_string(), tmp.join("cache"));
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-uncached-999999",
            "--b-list",
            "15,45",
            "--azimuth-list",
            "0,90",
            "--prefer-local",
            "--json",
        ])
        .expect("parse 2D local sweep");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!()
        };
        let b_vals: Vec<Option<f64>> = parse_hosted_b_list(ray.b_list.as_deref().unwrap())
            .unwrap()
            .into_iter()
            .map(Some)
            .collect();
        let az_vals: Vec<Option<f64>> =
            parse_hosted_azimuth_list(ray.azimuth_list.as_deref().unwrap())
                .unwrap()
                .into_iter()
                .map(Some)
                .collect();
        let (entries, endpoint) =
            execute_hosted_raycast_sweep(&ray, &b_vals, &az_vals, &[None], Some(state))
                .await
                .expect("in-process 2D sweep should handle unavailable gracefully");
        assert!(endpoint.is_none());
        assert_eq!(entries.len(), 4);
        assert_eq!(
            entries
                .iter()
                .map(|e| (e.b_kpc, e.azimuth_deg, e.status.as_str()))
                .collect::<Vec<_>>(),
            vec![
                (Some(15.0), Some(0.0), "unavailable"),
                (Some(15.0), Some(90.0), "unavailable"),
                (Some(45.0), Some(0.0), "unavailable"),
                (Some(45.0), Some(90.0), "unavailable"),
            ]
        );
        let _ = std::fs::remove_dir_all(&tmp);
    }

    #[test]
    fn test_hosted_raycast_inclination_list_cli_parsing_and_validation() {
        // 1. Valid 3D --b-list + --azimuth-list + --inclination-list + --summary-json + --csv-out + --json
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,90",
            "--inclination-list",
            "0,30,60,90",
            "--csv-out",
            "/tmp/grid3d.csv",
            "--summary-json",
            "/tmp/grid3d.json",
            "--json",
        ])
        .expect("parse 3D b-list + azimuth-list + inclination-list");
        assert!(cli.wants_json());
        match cli.command {
            Commands::Raycast {
                subcommand: Some(RaycastSubcommand::Hosted(ray)),
                ..
            } => {
                assert_eq!(ray.b_list.as_deref(), Some("15,60"));
                assert_eq!(ray.azimuth_list.as_deref(), Some("0,90"));
                assert_eq!(ray.inclination_list.as_deref(), Some("0,30,60,90"));
                assert!(ray.inclination_deg.is_none());
                assert_eq!(
                    ray.summary_json.as_deref(),
                    Some(Path::new("/tmp/grid3d.json"))
                );
            }
            _ => panic!("expected Raycast hosted"),
        }

        // 2. Valid --inclination-list with single --b-kpc, --impact-b, or standalone
        for good_args in [
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--b-kpc",
                "30",
                "--inclination-list",
                "0,45,90",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--impact-b",
                "0.35",
                "--inclination-list",
                "15,75",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--inclination-list",
                "0,30,60,90",
            ],
        ] {
            assert!(
                Cli::try_parse_from(&good_args).is_ok(),
                "expected valid parse for {good_args:?}"
            );
        }

        // 3. Mutual exclusion with --inclination-deg and --p0/--p1
        for bad_args in [
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--inclination-list",
                "0,30,60,90",
                "--inclination-deg",
                "45",
            ],
            vec![
                "cgs",
                "raycast",
                "hosted",
                "--inclination-list",
                "0,30,60,90",
                "--p0",
                "0,0,-100",
                "--p1",
                "0,0,100",
            ],
        ] {
            assert!(
                Cli::try_parse_from(&bad_args).is_err(),
                "expected conflict for {bad_args:?}"
            );
        }

        // 4. Valid inclination-list parsing
        assert_eq!(
            parse_hosted_inclination_list("0, 30, 60.5, 90").unwrap(),
            vec![0.0, 30.0, 60.5, 90.0]
        );
        assert_eq!(parse_hosted_inclination_list("45").unwrap(), vec![45.0]);

        // 5. Reject empty, malformed, and non-finite inclination values
        for bad in [
            "",
            "   ",
            ",",
            "0,",
            ",30",
            "0,,90",
            "NaN",
            "0,NaN",
            "inf",
            "-inf",
            "0,30,abc",
        ] {
            assert!(
                matches!(parse_hosted_inclination_list(bad), Err(CliError::Usage(_))),
                "expected Usage error for --inclination-list '{bad}'"
            );
        }

        // 6. Top-level subcommand count remains strictly 34
        assert_eq!(Cli::command().get_subcommands().count(), 34);
    }

    #[test]
    fn test_hosted_raycast_3d_grid_sweep_json_table_csv_and_summary_json() {
        let e1 = build_hosted_raycast_sweep_entry(
            Some(15.0),
            Some(0.0),
            Some(30.0),
            "cgm-488530",
            200,
            serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "num_cells_intersected": 40,
                "total_nh_cm2": 1.0e20,
                "total_ms": 3.1,
                "spectra": [
                    {
                        "label": "Mg II 2796",
                        "log10_n_cm2": 13.80,
                        "kinematics": { "ew_ma": 240.0 }
                    }
                ]
            }),
            Some(4.0),
            Some("HIT".to_string()),
        );
        let e2 = build_hosted_raycast_sweep_entry(
            Some(15.0),
            Some(0.0),
            Some(90.0),
            "cgm-488530",
            200,
            serde_json::json!({
                "available": true,
                "source": "hosted_option_b",
                "object_id": "cgm-488530",
                "cache_status": "disk_hit",
                "num_cells_intersected": 52,
                "total_nh_cm2": 3.16227766e20,
                "total_ms": 3.8,
                "spectra": [
                    {
                        "label": "Mg II 2796",
                        "log10_n_cm2": 14.25,
                        "kinematics": { "ew_ma": 495.5 }
                    }
                ]
            }),
            Some(4.5),
            Some("HIT".to_string()),
        );
        let entries = vec![e1, e2];

        let json_val = hosted_raycast_sweep_to_json(&entries);
        let arr = json_val.as_array().expect("JSON array");
        assert_eq!(arr.len(), 2);
        assert_eq!(arr[0]["b_kpc"], 15.0);
        assert_eq!(arr[0]["azimuth_deg"], 0.0);
        assert_eq!(arr[0]["inclination_deg"], 30.0);
        assert_eq!(arr[1]["inclination_deg"], 90.0);

        let table = format_hosted_raycast_sweep_table(&entries, None);
        assert!(table.contains(
            "Hosted Option B 3D Sightline Grid Sweep: cgm-488530 (2 sightlines: 2 ok, 0 unavailable)"
        ));
        assert!(table.contains("inc [deg]"));
        assert!(table.contains("30.0"));
        assert!(table.contains("90.0"));

        let csv = format_hosted_raycast_sweep_csv(&entries);
        let lines: Vec<&str> = csv.lines().collect();
        assert_eq!(lines.len(), 3);
        assert_eq!(
            lines[0],
            "b_kpc,azimuth_deg,inclination_deg,object_id,status,provenance,log10_total_nh_cm2,num_cells,total_ms,b_turb_kms,estimator,cold_phase,Mg_II_2796_log10_n_cm2,Mg_II_2796_ew_ma,error"
        );
        assert!(lines[1].starts_with(
            "15.000,0.000,30.000,cgm-488530,ok,hosted_option_b/disk_hit,20.0000,40,3.100,,,,13.8000,240.000,"
        ));
        assert!(lines[2].starts_with(
            "15.000,0.000,90.000,cgm-488530,ok,hosted_option_b/disk_hit,20.5000,52,3.800,,,,14.2500,495.500,"
        ));

        // Summary JSON export: valid file + clear error for missing parent directory
        let nanos = SystemTime::now()
            .duration_since(UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos();
        let summary_path = std::env::temp_dir().join(format!(
            "cgs-cli-3d-summary-{}-{nanos}.json",
            std::process::id()
        ));
        write_hosted_raycast_summary_json(&summary_path, &json_val)
            .expect("write summary json");
        let parsed: serde_json::Value = serde_json::from_str(
            &std::fs::read_to_string(&summary_path).expect("read summary json"),
        )
        .expect("parse summary json");
        assert_eq!(parsed.as_array().unwrap().len(), 2);
        assert_eq!(parsed[0]["inclination_deg"], 30.0);
        assert_eq!(parsed[1]["inclination_deg"], 90.0);
        let _ = std::fs::remove_file(&summary_path);

        let missing_parent = std::env::temp_dir()
            .join(format!("cgs-cli-nonexistent-{}-{nanos}", std::process::id()))
            .join("summary.json");
        let err = write_hosted_raycast_summary_json(&missing_parent, &json_val)
            .expect_err("nonexistent parent dir must fail clearly");
        assert!(
            err.to_string().contains("does not exist"),
            "unexpected error: {err}"
        );
    }

    #[tokio::test]
    async fn test_hosted_raycast_3d_cartesian_grid_loopback_mock_sweep() {
        use tokio::io::{AsyncReadExt, AsyncWriteExt};
        use tokio::net::TcpListener;

        let listener = TcpListener::bind("127.0.0.1:0").await.expect("bind mock");
        let addr = listener.local_addr().expect("mock addr");

        let server = tokio::spawn(async move {
            let mut seen_triples: Vec<(f64, f64, f64)> = Vec::new();
            for idx in 0..8 {
                let (mut stream, _) = listener.accept().await.expect("accept");
                let mut raw = Vec::new();
                let mut chunk = [0u8; 4096];
                let header_end = loop {
                    let n = stream.read(&mut chunk).await.expect("read");
                    assert!(n > 0);
                    raw.extend_from_slice(&chunk[..n]);
                    if let Some(pos) = raw.windows(4).position(|w| w == b"\r\n\r\n") {
                        break pos + 4;
                    }
                };
                let headers_str = String::from_utf8_lossy(&raw[..header_end]).to_string();
                let content_len: usize = headers_str
                    .lines()
                    .find_map(|line| {
                        line.to_ascii_lowercase()
                            .strip_prefix("content-length:")
                            .and_then(|v| v.trim().parse::<usize>().ok())
                    })
                    .unwrap_or(0);
                while raw.len() < header_end + content_len {
                    let n = stream.read(&mut chunk).await.expect("read body");
                    assert!(n > 0);
                    raw.extend_from_slice(&chunk[..n]);
                }
                let req_json: serde_json::Value =
                    serde_json::from_slice(&raw[header_end..header_end + content_len]).unwrap();
                let p0: [f64; 3] = serde_json::from_value(req_json["p0"].clone()).unwrap();
                let p1: [f64; 3] = serde_json::from_value(req_json["p1"].clone()).unwrap();
                let dx = p1[0] - p0[0];
                let dy = p1[1] - p0[1];
                let dz = p1[2] - p0[2];
                let len = (dx * dx + dy * dy + dz * dz).sqrt();
                let b_actual =
                    ray_impact_parameter_kpc(p0, [dx / len, dy / len, dz / len], [0.0, 0.0, 0.0]);
                let inc_actual = (dy / len).clamp(-1.0, 1.0).acos().to_degrees();
                let az_actual = dz.atan2(dx).to_degrees();
                seen_triples.push((b_actual, az_actual, inc_actual));

                let resp_body = serde_json::to_vec(&serde_json::json!({
                    "available": true,
                    "source": "hosted_option_b",
                    "object_id": "cgm-488530",
                    "cache_status": "disk_hit",
                    "num_cells_intersected": 20 + idx,
                    "total_nh_cm2": 1.0e19,
                    "total_ms": 2.0,
                    "spectra": []
                }))
                .unwrap();
                let hdr = format!(
                    "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: {}\r\nConnection: close\r\n\r\n",
                    resp_body.len()
                );
                stream.write_all(hdr.as_bytes()).await.unwrap();
                stream.write_all(&resp_body).await.unwrap();
            }
            seen_triples
        });

        let base_url = format!("http://{addr}");
        let cli = Cli::try_parse_from([
            "cgs",
            "raycast",
            "hosted",
            "--galaxy",
            "cgm-488530",
            "--url",
            &base_url,
            "--b-list",
            "15,60",
            "--azimuth-list",
            "0,90",
            "--inclination-list",
            "30,90",
        ])
        .expect("parse 3D grid");
        let Commands::Raycast {
            subcommand: Some(RaycastSubcommand::Hosted(ray)),
            ..
        } = cli.command
        else {
            panic!()
        };

        let b_vals: Vec<Option<f64>> = parse_hosted_b_list(ray.b_list.as_deref().unwrap())
            .unwrap()
            .into_iter()
            .map(Some)
            .collect();
        let az_vals: Vec<Option<f64>> =
            parse_hosted_azimuth_list(ray.azimuth_list.as_deref().unwrap())
                .unwrap()
                .into_iter()
                .map(Some)
                .collect();
        let inc_vals: Vec<Option<f64>> =
            parse_hosted_inclination_list(ray.inclination_list.as_deref().unwrap())
                .unwrap()
                .into_iter()
                .map(Some)
                .collect();

        let (entries, _) =
            execute_hosted_raycast_sweep(&ray, &b_vals, &az_vals, &inc_vals, None)
                .await
                .expect("3D Cartesian sweep");

        let expected = [
            (15.0, 0.0, 30.0),
            (15.0, 0.0, 90.0),
            (15.0, 90.0, 30.0),
            (15.0, 90.0, 90.0),
            (60.0, 0.0, 30.0),
            (60.0, 0.0, 90.0),
            (60.0, 90.0, 30.0),
            (60.0, 90.0, 90.0),
        ];
        assert_eq!(entries.len(), expected.len());
        for (i, &(exp_b, exp_az, exp_inc)) in expected.iter().enumerate() {
            assert_eq!(entries[i].b_kpc, Some(exp_b));
            assert_eq!(entries[i].azimuth_deg, Some(exp_az));
            assert_eq!(entries[i].inclination_deg, Some(exp_inc));
        }

        let seen = server.await.unwrap();
        assert_eq!(seen.len(), 8);
        for (i, &(exp_b, exp_az, exp_inc)) in expected.iter().enumerate() {
            let (got_b, got_az, got_inc) = seen[i];
            assert!((got_b - exp_b).abs() < 1e-6, "idx {i}: b={got_b}");
            assert!((got_az - exp_az).abs() < 1e-6, "idx {i}: az={got_az}");
            assert!((got_inc - exp_inc).abs() < 1e-6, "idx {i}: inc={got_inc}");
        }
    }

    #[test]
    fn test_health_etag_diagnostics_helpers_and_cli_parsing() {
        // 1. ETag header extraction
        let mut headers = reqwest::header::HeaderMap::new();
        assert_eq!(parse_etag_header(&headers), None);
        headers.insert(
            reqwest::header::ETAG,
            reqwest::header::HeaderValue::from_static("  W/\"abc123\"  "),
        );
        assert_eq!(parse_etag_header(&headers).as_deref(), Some("W/\"abc123\""));
        headers.insert(
            reqwest::header::ETAG,
            reqwest::header::HeaderValue::from_static("\"strong-tag\""),
        );
        assert_eq!(
            parse_etag_header(&headers).as_deref(),
            Some("\"strong-tag\"")
        );
        headers.insert(
            reqwest::header::ETAG,
            reqwest::header::HeaderValue::from_static("   "),
        );
        assert_eq!(parse_etag_header(&headers), None);

        // 2. Base URL normalization when /api/health suffix is present
        assert_eq!(
            normalize_health_base_url("http://127.0.0.1:8790/"),
            "http://127.0.0.1:8790"
        );
        assert_eq!(
            normalize_health_base_url("http://127.0.0.1:8790/api/health"),
            "http://127.0.0.1:8790"
        );
        assert_eq!(
            normalize_health_base_url("http://127.0.0.1:8790/api/health/"),
            "http://127.0.0.1:8790"
        );

        // 3. Conditional GET request builder
        let client = build_remote_http_client(3_000).expect("build client");
        let req_plain = build_conditional_get_request(
            &client,
            "http://127.0.0.1:8790/api/envs",
            None,
            None,
        )
        .build()
        .expect("build plain request");
        assert!(req_plain.headers().get(reqwest::header::IF_NONE_MATCH).is_none());
        assert!(req_plain.headers().get(reqwest::header::AUTHORIZATION).is_none());

        let req_cond = build_conditional_get_request(
            &client,
            "http://127.0.0.1:8790/api/envs",
            Some("W/\"env-etag\""),
            Some("secret-tok"),
        )
        .build()
        .expect("build conditional request");
        assert_eq!(
            req_cond
                .headers()
                .get(reqwest::header::IF_NONE_MATCH)
                .and_then(|v| v.to_str().ok()),
            Some("W/\"env-etag\"")
        );
        assert_eq!(
            req_cond
                .headers()
                .get(reqwest::header::AUTHORIZATION)
                .and_then(|v| v.to_str().ok()),
            Some("Bearer secret-tok")
        );

        // 4. Probe target URIs for refresh=false vs refresh=true
        assert_eq!(
            build_etag_probe_targets(false),
            [
                (
                    "/api/backends/status",
                    "/api/backends/status",
                    "/api/backends/status",
                ),
                ("/api/envs", "/api/envs", "/api/envs"),
            ]
        );
        assert_eq!(
            build_etag_probe_targets(true),
            [
                (
                    "/api/backends/status",
                    "/api/backends/status?refresh=true",
                    "/api/backends/status",
                ),
                ("/api/envs", "/api/envs", "/api/envs"),
            ]
        );

        // 5. Uptime & ETag probe summary formatters
        assert_eq!(format_uptime_secs(0), "0s");
        assert_eq!(format_uptime_secs(42), "42s");
        assert_eq!(format_uptime_secs(125), "125s (2m 5s)");
        assert_eq!(format_uptime_secs(3661), "3661s (1h 1m 1s)");

        let ok_probe = EtagProbeResult {
            endpoint: "/api/backends/status".to_string(),
            url: "http://127.0.0.1:8790/api/backends/status".to_string(),
            conditional_url: "http://127.0.0.1:8790/api/backends/status".to_string(),
            status: 200,
            etag: Some("W/\"abc\"".to_string()),
            x_cgs_cache: Some("HIT".to_string()),
            body_bytes: 512,
            latency_ms: 3.1,
            conditional_status: Some(304),
            conditional_body_bytes: Some(0),
            conditional_latency_ms: Some(0.8),
            revalidated_304: true,
        };
        let ok_line = format_etag_probe_line(&ok_probe);
        assert!(ok_line.contains("/api/backends/status: 200 -> 304 OK"), "{ok_line}");
        assert!(ok_line.contains("etag=W/\"abc\""), "{ok_line}");
        assert!(ok_line.contains("cache=HIT"), "{ok_line}");
        assert!(ok_line.contains("512 B -> 0 B"), "{ok_line}");

        let mismatch_probe = EtagProbeResult {
            endpoint: "/api/envs".to_string(),
            url: "http://127.0.0.1:8790/api/envs".to_string(),
            conditional_url: "http://127.0.0.1:8790/api/envs".to_string(),
            status: 200,
            etag: Some("W/\"def\"".to_string()),
            x_cgs_cache: Some("MISS".to_string()),
            body_bytes: 256,
            latency_ms: 2.0,
            conditional_status: Some(200),
            conditional_body_bytes: Some(256),
            conditional_latency_ms: Some(1.9),
            revalidated_304: false,
        };
        let mismatch_line = format_etag_probe_line(&mismatch_probe);
        assert!(mismatch_line.contains("200 -> 200 MISMATCH"), "{mismatch_line}");

        let missing_probe = EtagProbeResult {
            endpoint: "/api/envs".to_string(),
            url: "http://127.0.0.1:8790/api/envs".to_string(),
            conditional_url: "http://127.0.0.1:8790/api/envs".to_string(),
            status: 200,
            etag: None,
            x_cgs_cache: None,
            body_bytes: 128,
            latency_ms: 1.5,
            conditional_status: None,
            conditional_body_bytes: None,
            conditional_latency_ms: None,
            revalidated_304: false,
        };
        let missing_line = format_etag_probe_line(&missing_probe);
        assert!(missing_line.contains("no ETag header"), "{missing_line}");

        let diag_json = etag_diagnostics_json(true, &[ok_probe, mismatch_probe]);
        assert_eq!(diag_json["refresh"], true);
        assert_eq!(diag_json["all_revalidated_304"], false);
        assert_eq!(diag_json["revalidated_count"], 1);
        assert_eq!(diag_json["total_count"], 2);
        assert_eq!(diag_json["probes"].as_array().map(Vec::len), Some(2));

        // 6. CLI flag parsing for `cgs health --check-etag [--refresh]`
        let parsed = Cli::try_parse_from([
            "cgs",
            "health",
            "--server",
            "http://127.0.0.1:8790",
            "--check-etag",
            "--refresh",
            "--json",
        ])
        .expect("parse health --server --check-etag --refresh --json");
        match parsed.command {
            Commands::Health(args) => {
                assert_eq!(args.url.as_deref(), Some("http://127.0.0.1:8790"));
                assert!(args.check_etag);
                assert!(args.refresh);
                assert!(args.json);
            }
            _ => panic!("expected Commands::Health"),
        }

        // `--check-etag` requires `--url` / `--server`
        assert!(Cli::try_parse_from(["cgs", "health", "--check-etag"]).is_err());
        // `--refresh` requires `--check-etag`
        assert!(
            Cli::try_parse_from(["cgs", "health", "--url", "http://127.0.0.1:8790", "--refresh"])
                .is_err()
        );
        // Top-level subcommand count remains strictly 34
        assert_eq!(Cli::command().get_subcommands().count(), 34);
    }
}
