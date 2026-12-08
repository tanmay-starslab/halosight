//! XSPEC / Sherpa X-Ray Spectral Fitting Studio (Arnaud 1996, Freeman+01, Cash 1979).
//!
//! Provides a pure-Rust composable X-ray spectral forward model and fast parameter fitter across
//! `0.3–10.0 keV`:
//!
//! ```text
//! M(E) = phabs(N_H) * [ apec(kT, Z, norm_apec) + powerlaw(Gamma, norm_pl) + diskbb(T_in, norm_disk) ]
//! ```
//!
//! Features:
//! - Morrison & McCammon (1983) photoelectric absorption cross sections (`phabs`).
//! - Collisionally-ionized optically thin thermal plasma (`apec`: bremsstrahlung continuum +
//!   temperature- and metallicity-dependent K/L-shell emission complexes).
//! - Non-thermal power-law continuum (`powerlaw`).
//! - Multi-color disk blackbody (`diskbb`, Mitsuda et al. 1984).
//! - Instrument response matrices (ARF + RMF convolution) for Chandra ACIS-S, XMM-Newton EPIC-pn,
//!   and XRISM Resolve microcalorimeter.
//! - Cash (1979) C-statistic and $\chi^2$ residual evaluation.
//! - Unabsorbed and absorbed energy fluxes in `0.5–2.0 keV` and `2.0–10.0 keV` bands.
//! - Fast Nelder-Mead simplex parameter fitter.
//! - Canonical `xspec_fit.xcm` and `run_sherpa.py` script exporters + ADS BibTeX
//!   (`Arnaud1996ASPC..101...17A`, `Freeman2001SPIE.4477...76F`, `Cash1979ApJ...228..939C`).

use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::path::{Path, PathBuf};
use std::process::Command;
use std::sync::Mutex;
use std::time::{Duration, Instant};

/// Conversion factor from keV to erg (`1 keV = 1.602176634e-9 erg`).
pub const KEV_TO_ERG: f64 = 1.602_176_634e-9;

/// Minimum energy of the canonical X-ray spectral grid (keV).
pub const ENERGY_MIN_KEV: f64 = 0.3;
/// Maximum energy of the canonical X-ray spectral grid (keV).
pub const ENERGY_MAX_KEV: f64 = 10.0;

/// Maximum allowed energy bins in a single request.
pub const MAX_NUM_BINS: usize = 300;
/// Minimum allowed energy bins in a single request.
pub const MIN_NUM_BINS: usize = 40;

#[inline]
fn finite_clamp(val: f64, default: f64, lo: f64, hi: f64) -> f64 {
    if val.is_finite() {
        val.clamp(lo, hi)
    } else {
        default.clamp(lo, hi)
    }
}

/// Maximum duration allowed for local external-tool availability probes (`<= 3s`).
const BRIDGE_PROBE_TIMEOUT: Duration = Duration::from_secs(2);

/// Time-to-live for cached external-tool availability probe results.
const BRIDGE_STATUS_CACHE_TTL: Duration = Duration::from_secs(30);

/// Cache key for external-tool bridge status so env-var changes (`HEADAS`, `XSPEC_EXE`, `PATH`)
/// invalidate immediately.
type BridgeCacheKey = (
    Option<std::ffi::OsString>,
    Option<std::ffi::OsString>,
    Option<std::ffi::OsString>,
);

/// TTL-bounded cache for local external-tool bridge availability report.
static BRIDGE_STATUS_CACHE: Mutex<Option<(BridgeCacheKey, Instant, XspecBridgeStatus)>> =
    Mutex::new(None);

/// Dual-Engine local external-tool availability report for XSPEC / Sherpa.
///
/// Raw host filesystem paths are intentionally omitted from the public payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XspecBridgeStatus {
    pub native_engine: String,
    pub native_available: bool,
    pub xspec_available: bool,
    pub sherpa_available: bool,
    pub sherpa_version: Option<String>,
    pub active_mode: String,
    pub export_formats: Vec<String>,
}

/// Resolve a locally installed HEASoft `xspec` executable via `$HEADAS/bin/xspec`,
/// `XSPEC_EXE`, or `PATH`, verifying regular-file + executable permissions.
pub fn resolve_xspec_binary() -> Option<PathBuf> {
    if let Ok(headas) = std::env::var("HEADAS") {
        let trimmed = headas.trim();
        if !trimmed.is_empty() {
            let candidate = Path::new(trimmed).join("bin").join("xspec");
            if crate::subprocess_probe::is_executable_file(&candidate) {
                return Some(candidate);
            }
        }
    }
    crate::subprocess_probe::probe_external_binary(Some("XSPEC_EXE"), &["xspec"])
}

fn current_xspec_cache_key() -> BridgeCacheKey {
    (
        std::env::var_os("HEADAS"),
        std::env::var_os("XSPEC_EXE"),
        std::env::var_os("PATH"),
    )
}

fn run_bounded_stdout_probe(cmd: &mut Command, timeout: Duration) -> Option<String> {
    let output = crate::subprocess_probe::run_bounded_command_timeout(cmd, timeout, 256, 0).ok()?;
    if !output.status.success() {
        return None;
    }
    let trimmed = String::from_utf8_lossy(&output.stdout).trim().to_string();
    if trimmed.is_empty() {
        None
    } else {
        Some(trimmed)
    }
}

fn push_unique_candidate(out: &mut Vec<PathBuf>, candidate: PathBuf) {
    if !out.iter().any(|p| p == &candidate) {
        out.push(candidate);
    }
}

fn push_env_python_candidates(out: &mut Vec<PathBuf>, root: &str) {
    let trimmed = root.trim();
    if trimmed.is_empty() {
        return;
    }
    let path = Path::new(trimmed);
    if path.is_file() {
        push_unique_candidate(out, path.to_path_buf());
        return;
    }
    push_unique_candidate(out, path.join("bin").join("python3"));
    push_unique_candidate(out, path.join("bin").join("python"));
    push_unique_candidate(out, path.join("Scripts").join("python.exe"));
}

fn resolve_python_candidates_from_env(
    cgs_python: Option<&str>,
    cgs_python_env: Option<&str>,
    virtual_env: Option<&str>,
    conda_prefix: Option<&str>,
) -> Vec<PathBuf> {
    let mut out = Vec::new();
    if let Some(py) = cgs_python.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique_candidate(&mut out, PathBuf::from(py));
    }
    if let Some(env_root) = cgs_python_env {
        push_env_python_candidates(&mut out, env_root);
    }
    if let Some(venv) = virtual_env {
        push_env_python_candidates(&mut out, venv);
    }
    if let Some(conda) = conda_prefix {
        push_env_python_candidates(&mut out, conda);
    }
    push_unique_candidate(&mut out, PathBuf::from("python3"));
    push_unique_candidate(&mut out, PathBuf::from("python"));
    out
}

fn resolve_python_candidates() -> Vec<PathBuf> {
    resolve_python_candidates_from_env(
        std::env::var("CGS_PYTHON").ok().as_deref(),
        std::env::var("CGS_PYTHON_ENV").ok().as_deref(),
        std::env::var("VIRTUAL_ENV").ok().as_deref(),
        std::env::var("CONDA_PREFIX").ok().as_deref(),
    )
}

fn detect_python_sherpa() -> (bool, Option<String>) {
    const PROBE_CODE: &str = concat!(
        "import importlib.metadata, importlib.util\n",
        "spec = importlib.util.find_spec('sherpa')\n",
        "if spec:\n",
        "    try:\n",
        "        print(importlib.metadata.version('sherpa'))\n",
        "    except importlib.metadata.PackageNotFoundError:\n",
        "        print('installed')\n"
    );
    let deadline = Instant::now() + BRIDGE_PROBE_TIMEOUT;
    for candidate in resolve_python_candidates() {
        // Skip explicit filesystem paths that do not exist.
        if candidate.components().count() > 1 && !candidate.is_file() {
            continue;
        }
        let Some(remaining) = deadline.checked_duration_since(Instant::now()) else {
            break;
        };
        if remaining.is_zero() {
            break;
        }
        let mut cmd = Command::new(&candidate);
        cmd.args(["-c", PROBE_CODE]);
        if let Some(ver) = run_bounded_stdout_probe(&mut cmd, remaining) {
            return (true, Some(ver));
        }
    }
    (false, None)
}

/// Clear the TTL-bounded XSPEC/Sherpa bridge status cache so the next call re-probes.
pub fn invalidate_xspec_bridge_cache() {
    if let Ok(mut guard) = BRIDGE_STATUS_CACHE.lock() {
        *guard = None;
    }
}

fn probe_external_xspec_bridge() -> XspecBridgeStatus {
    let xspec_available = resolve_xspec_binary().is_some();
    let (sherpa_available, sherpa_version) = detect_python_sherpa();
    let active_mode = if xspec_available {
        "dual_engine_xspec".to_string()
    } else if sherpa_available {
        "dual_engine_sherpa".to_string()
    } else {
        "native_rust".to_string()
    };

    XspecBridgeStatus {
        native_engine: "cgs-core::xspec_toolkit".to_string(),
        native_available: true,
        xspec_available,
        sherpa_available,
        sherpa_version,
        active_mode,
        export_formats: vec![
            "xspec_fit.xcm".to_string(),
            "run_sherpa.py".to_string(),
            "xspec_sherpa_refs.bib".to_string(),
        ],
    }
}

/// Detect local HEASoft `xspec` and CIAO/Python `sherpa` installations without shell interpolation.
///
/// The probe is bounded to `<= 2 s`, respects `CGS_PYTHON`/`CGS_PYTHON_ENV`/`VIRTUAL_ENV`/`CONDA_PREFIX`,
/// and caches results for `BRIDGE_STATUS_CACHE_TTL` (30 s) rather than permanently.
pub fn detect_external_xspec_bridge() -> XspecBridgeStatus {
    let key = current_xspec_cache_key();
    if let Ok(guard) = BRIDGE_STATUS_CACHE.lock() {
        if let Some((ref cached_key, ts, ref cached)) = *guard {
            if *cached_key == key && ts.elapsed() < BRIDGE_STATUS_CACHE_TTL {
                return cached.clone();
            }
        }
    }
    let fresh = probe_external_xspec_bridge();
    if let Ok(mut guard) = BRIDGE_STATUS_CACHE.lock() {
        *guard = Some((key, Instant::now(), fresh.clone()));
    }
    fresh
}

/// Supported X-ray observatory response matrices.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum XrayInstrument {
    /// Chandra ACIS-S CCD imaging spectrometer (~120–150 eV FWHM, ~650 cm^2 peak).
    #[default]
    ChandraAcis,
    /// XMM-Newton EPIC-pn CCD spectrometer (~130 eV FWHM, ~1400 cm^2 peak).
    XmmEpic,
    /// XRISM Resolve microcalorimeter (5 eV FWHM, ~250 cm^2 peak).
    XrismResolve,
}

impl XrayInstrument {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "chandra_acis" | "chandra" | "acis" | "acis-s" => Some(Self::ChandraAcis),
            "xmm_epic" | "xmm" | "epic" | "epic-pn" => Some(Self::XmmEpic),
            "xrism_resolve" | "xrism" | "resolve" => Some(Self::XrismResolve),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::ChandraAcis => "chandra_acis",
            Self::XmmEpic => "xmm_epic",
            Self::XrismResolve => "xrism_resolve",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::ChandraAcis => "Chandra ACIS-S",
            Self::XmmEpic => "XMM-Newton EPIC-pn",
            Self::XrismResolve => "XRISM Resolve",
        }
    }

    pub fn rmf_filename(self) -> &'static str {
        match self {
            Self::ChandraAcis => "acis_s3.rmf",
            Self::XmmEpic => "epn_ff20_sdY9.rmf",
            Self::XrismResolve => "rsl_resolve_5ev.rmf",
        }
    }

    pub fn arf_filename(self) -> &'static str {
        match self {
            Self::ChandraAcis => "acis_s3.arf",
            Self::XmmEpic => "epn_ff20_sdY9.arf",
            Self::XrismResolve => "rsl_resolve_open.arf",
        }
    }
}

/// Fit statistic choice.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum FitStatistic {
    /// Cash (1979) Poisson likelihood C-statistic.
    #[default]
    Cstat,
    /// Standard Pearson / Gaussian chi-squared statistic.
    Chi2,
}

impl FitStatistic {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "cstat" | "cash" | "c-stat" | "c_stat" => Some(Self::Cstat),
            "chi2" | "chi" | "chisq" | "chi-squared" => Some(Self::Chi2),
            _ => None,
        }
    }

    pub fn xspec_name(self) -> &'static str {
        match self {
            Self::Cstat => "cstat",
            Self::Chi2 => "chi",
        }
    }

    pub fn sherpa_name(self) -> &'static str {
        match self {
            Self::Cstat => "cstat",
            Self::Chi2 => "chi2gehrels",
        }
    }
}

/// Curated astrophysical source presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum XspecPreset {
    /// Seyfert 1 AGN: weakly absorbed power-law + warm thermal soft excess.
    #[default]
    SeyfertAgn,
    /// Perseus-like galaxy cluster ICM: hot collisionally-ionized APEC plasma.
    GalaxyCluster,
    /// Black hole X-ray binary in high/soft state: multi-color diskbb + steep power-law.
    BhXrbSoft,
    /// Heavily obscured Seyfert 2 AGN: high N_H photoelectric cutoff + scattered soft emission.
    ObscuredAgn,
}

impl XspecPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "seyfert_agn" | "seyfert" | "agn" => Some(Self::SeyfertAgn),
            "galaxy_cluster" | "cluster" | "icm" | "perseus" => Some(Self::GalaxyCluster),
            "bh_xrb_soft" | "xrb" | "disk" | "bhxrb" => Some(Self::BhXrbSoft),
            "obscured_agn" | "seyfert2" | "obscured" => Some(Self::ObscuredAgn),
            _ => None,
        }
    }

    pub fn default_params(self) -> XspecModelParams {
        match self {
            Self::SeyfertAgn => XspecModelParams {
                nh_1e22: 0.08,
                apec_kt_kev: 0.85,
                apec_z_solar: 0.6,
                apec_norm: 0.004,
                pl_gamma: 1.85,
                pl_norm: 0.012,
                diskbb_tin_kev: 0.25,
                diskbb_norm: 0.0,
            },
            Self::GalaxyCluster => XspecModelParams {
                nh_1e22: 0.14,
                apec_kt_kev: 5.5,
                apec_z_solar: 0.55,
                apec_norm: 0.045,
                pl_gamma: 1.8,
                pl_norm: 0.0,
                diskbb_tin_kev: 0.5,
                diskbb_norm: 0.0,
            },
            Self::BhXrbSoft => XspecModelParams {
                nh_1e22: 0.55,
                apec_kt_kev: 1.0,
                apec_z_solar: 1.0,
                apec_norm: 0.0,
                pl_gamma: 2.35,
                pl_norm: 0.015,
                diskbb_tin_kev: 1.15,
                diskbb_norm: 25.0,
            },
            Self::ObscuredAgn => XspecModelParams {
                nh_1e22: 3.2,
                apec_kt_kev: 1.2,
                apec_z_solar: 0.8,
                apec_norm: 0.008,
                pl_gamma: 1.72,
                pl_norm: 0.025,
                diskbb_tin_kev: 0.3,
                diskbb_norm: 0.0,
            },
        }
    }

    pub fn default_instrument(self) -> XrayInstrument {
        match self {
            Self::SeyfertAgn | Self::ObscuredAgn => XrayInstrument::XmmEpic,
            Self::GalaxyCluster => XrayInstrument::XrismResolve,
            Self::BhXrbSoft => XrayInstrument::ChandraAcis,
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::SeyfertAgn => "Seyfert 1 AGN",
            Self::GalaxyCluster => "Galaxy Cluster ICM",
            Self::BhXrbSoft => "BH XRB High/Soft",
            Self::ObscuredAgn => "Obscured Seyfert 2",
        }
    }
}

/// Physical parameters of the composable `phabs * (apec + powerlaw + diskbb)` spectral model.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct XspecModelParams {
    /// Equivalent hydrogen column density `N_H` in units of `10^22 cm^-2`.
    pub nh_1e22: f64,
    /// APEC plasma temperature `kT` in keV.
    pub apec_kt_kev: f64,
    /// APEC metal abundance `Z` in solar units (`Z_sun`).
    pub apec_z_solar: f64,
    /// APEC normalization (`0.0` disables component).
    pub apec_norm: f64,
    /// Power-law photon index `Gamma` (`N(E) ~ E^-Gamma`).
    pub pl_gamma: f64,
    /// Power-law normalization at 1 keV in `photons cm^-2 s^-1 keV^-1` (`0.0` disables component).
    pub pl_norm: f64,
    /// Diskbb inner disk temperature `T_in` in keV.
    pub diskbb_tin_kev: f64,
    /// Diskbb normalization (`0.0` disables component).
    pub diskbb_norm: f64,
}

impl Default for XspecModelParams {
    fn default() -> Self {
        XspecPreset::SeyfertAgn.default_params()
    }
}

impl XspecModelParams {
    pub fn clamped(self) -> Self {
        let d = Self::default();
        Self {
            nh_1e22: finite_clamp(self.nh_1e22, d.nh_1e22, 0.0, 50.0),
            apec_kt_kev: finite_clamp(self.apec_kt_kev, d.apec_kt_kev, 0.1, 20.0),
            apec_z_solar: finite_clamp(self.apec_z_solar, d.apec_z_solar, 0.0, 5.0),
            apec_norm: finite_clamp(self.apec_norm, d.apec_norm, 0.0, 10.0),
            pl_gamma: finite_clamp(self.pl_gamma, d.pl_gamma, 0.5, 4.5),
            pl_norm: finite_clamp(self.pl_norm, d.pl_norm, 0.0, 10.0),
            diskbb_tin_kev: finite_clamp(self.diskbb_tin_kev, d.diskbb_tin_kev, 0.08, 5.0),
            diskbb_norm: finite_clamp(self.diskbb_norm, d.diskbb_norm, 0.0, 1.0e5),
        }
    }
}

/// Request payload for `run_xspec_toolkit` and `POST /api/toolkits/xspec/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XspecToolkitRequest {
    /// Optional preset name (`seyfert_agn`, `galaxy_cluster`, `bh_xrb_soft`, `obscured_agn`).
    #[serde(default)]
    pub preset: Option<XspecPreset>,
    /// X-ray observatory response matrix.
    #[serde(default)]
    pub instrument: Option<XrayInstrument>,
    /// Fit statistic (`cstat` or `chi2`).
    #[serde(default)]
    pub statistic: Option<FitStatistic>,
    /// Exposure time in kiloseconds (default: 50.0 ks).
    #[serde(default)]
    pub exposure_ks: Option<f64>,
    /// Number of logarithmic energy bins across `0.3–10.0 keV` (default: 140, clamped 40..=300).
    #[serde(default)]
    pub num_bins: Option<usize>,
    /// Deterministic PRNG seed for synthetic Poisson observation generation (default: 42).
    #[serde(default)]
    pub noise_seed: Option<u64>,
    /// If true, run the fast parameter fitter from a perturbed initial guess (default: true).
    #[serde(default)]
    pub run_fit: Option<bool>,
    /// Optional explicit model parameters (overrides preset defaults when provided).
    #[serde(default)]
    pub params: Option<XspecModelParams>,
    /// Optional user-supplied observed count rate spectrum (`counts s^-1 keV^-1`, length == `num_bins`).
    #[serde(default)]
    pub observed_counts_per_s_kev: Option<Vec<f64>>,
    /// When `true`, attempt to execute a locally installed HEASoft `xspec` binary
    /// (`$HEADAS/bin/xspec`, `XSPEC_EXE`, or `PATH`) in an isolated temp workspace.
    #[serde(default)]
    pub prefer_upstream: bool,
}

impl Default for XspecToolkitRequest {
    fn default() -> Self {
        Self {
            preset: Some(XspecPreset::SeyfertAgn),
            instrument: Some(XrayInstrument::XmmEpic),
            statistic: Some(FitStatistic::Cstat),
            exposure_ks: Some(50.0),
            num_bins: Some(140),
            noise_seed: Some(42),
            run_fit: Some(true),
            params: None,
            observed_counts_per_s_kev: None,
            prefer_upstream: false,
        }
    }
}

/// Single spectral energy bin with data, folded model, components, and residuals.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XspecSpectralBin {
    pub energy_kev: f64,
    pub d_energy_kev: f64,
    pub arf_cm2: f64,
    pub transmission: f64,
    pub observed_rate: f64,
    pub observed_err: f64,
    pub model_rate: f64,
    pub apec_rate: f64,
    pub powerlaw_rate: f64,
    pub diskbb_rate: f64,
    /// Data / Model ratio.
    pub ratio: f64,
    /// Ratio 1-sigma uncertainty (`observed_err / model_rate`).
    pub ratio_err: f64,
    /// Standardized residual `(data - model) / err`.
    pub delta_chi: f64,
}

/// Integrated energy fluxes in canonical soft, hard, and full X-ray bands.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct XspecBandFluxes {
    /// Unabsorbed `0.5–2.0 keV` flux in `erg cm^-2 s^-1`.
    pub unabsorbed_05_2_cgs: f64,
    /// Unabsorbed `2.0–10.0 keV` flux in `erg cm^-2 s^-1`.
    pub unabsorbed_2_10_cgs: f64,
    /// Unabsorbed `0.3–10.0 keV` flux in `erg cm^-2 s^-1`.
    pub unabsorbed_03_10_cgs: f64,
    /// Absorbed `0.5–2.0 keV` flux in `erg cm^-2 s^-1`.
    pub absorbed_05_2_cgs: f64,
    /// Absorbed `2.0–10.0 keV` flux in `erg cm^-2 s^-1`.
    pub absorbed_2_10_cgs: f64,
}

/// Goodness-of-fit summary metrics.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct XspecFitStatistics {
    /// Cash (1979) C-statistic.
    pub c_stat: f64,
    /// Reduced C-statistic (`c_stat / dof`).
    pub c_stat_reduced: f64,
    /// Pearson chi-squared statistic.
    pub chi2: f64,
    /// Reduced chi-squared (`chi2 / dof`).
    pub chi2_reduced: f64,
    /// Degrees of freedom (`num_bins - n_free_params`).
    pub dof: usize,
    /// Number of free fitted parameters.
    pub n_free_params: usize,
    /// Total observed counts across `0.3–10 keV`.
    pub total_counts: f64,
    /// Optimizer iterations used (0 if `run_fit == false`).
    pub fit_iterations: usize,
    /// True if fitter converged within tolerance.
    pub converged: bool,
}

/// BibTeX citation entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XspecBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

/// Complete response returned by `run_xspec_toolkit` and `POST /api/toolkits/xspec/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XspecToolkitResponse {
    pub preset: XspecPreset,
    pub preset_name: String,
    pub instrument: XrayInstrument,
    pub instrument_name: String,
    pub statistic: FitStatistic,
    pub exposure_ks: f64,
    pub energy_min_kev: f64,
    pub energy_max_kev: f64,
    pub input_params: XspecModelParams,
    pub fitted_params: XspecModelParams,
    pub fit_stats: XspecFitStatistics,
    pub fluxes: XspecBandFluxes,
    pub spectrum: Vec<XspecSpectralBin>,
    /// Canonical XSPEC command script (`xspec_fit.xcm`).
    pub xspec_xcm: String,
    /// Canonical Sherpa Python script (`run_sherpa.py`).
    pub sherpa_py: String,
    /// ADS BibTeX entries (`Arnaud1996ASPC..101...17A`, `Freeman2001SPIE.4477...76F`, `Cash1979ApJ...228..939C`).
    pub bibtex_refs: Vec<XspecBibtexRef>,
    pub elapsed_ms: f64,
    /// Execution provenance mode (`"analytical_preview"` or `"upstream"`).
    #[serde(default = "default_xspec_engine_mode")]
    pub engine_mode: String,
    /// Path-free human-readable engine label.
    #[serde(default = "default_xspec_engine_used")]
    pub engine_used: String,
    /// `true` iff a real local HEASoft `xspec` binary executed and produced parseable outputs.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Optional provenance / fallback explanation (never contains raw host paths).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_note: Option<String>,
}

fn default_xspec_engine_mode() -> String {
    "analytical_preview".to_string()
}

fn default_xspec_engine_used() -> String {
    "Analytical Preview (cgs-core::xspec_toolkit)".to_string()
}

/// Morrison & McCammon (1983, ApJ 270, 119) photoelectric absorption cross section
/// $\sigma(E)$ in $\mathrm{cm}^2$ per H atom for solar abundances across `0.03–10 keV`.
pub fn morrison_mccammon_sigma_cm2(energy_kev: f64) -> f64 {
    let e = energy_kev.clamp(0.03, 50.0);
    // Table 2 of Morrison & McCammon (1983): (E_max_keV, c0, c1, c2)
    // sigma(E) = (c0 + c1*E + c2*E^2) / E^3 * 1e-24 cm^2
    const BANDS: &[(f64, f64, f64, f64)] = &[
        (0.100, 17.3, 608.1, -2150.0),
        (0.284, 34.6, 267.9, -476.1),
        (0.400, 78.1, 18.8, 4.3),
        (0.532, 71.4, 66.8, -51.4),
        (0.707, 95.5, 145.8, -61.1),
        (0.867, 308.9, -380.6, 294.0),
        (1.303, 120.6, 169.3, -47.7),
        (1.840, 141.3, 146.8, -31.5),
        (2.471, 202.7, 104.7, -17.0),
        (3.210, 342.7, 18.7, 0.0),
        (4.038, 352.2, 18.7, 0.0),
        (7.111, 433.9, -2.4, 0.75),
        (8.331, 629.0, 30.9, 0.0),
        (f64::INFINITY, 701.2, 25.2, 0.0),
    ];

    let (_, c0, c1, c2) = BANDS
        .iter()
        .copied()
        .find(|(emax, _, _, _)| e < *emax)
        .unwrap_or((f64::INFINITY, 701.2, 25.2, 0.0));

    let poly = (c0 + c1 * e + c2 * e * e).max(0.0);
    (poly / (e * e * e)) * 1.0e-24
}

/// Photoelectric absorption transmission factor `phabs(N_H) = exp(-N_H * sigma(E))`.
/// `nh_1e22` is in units of `10^22 cm^-2`.
#[inline]
pub fn phabs_transmission(energy_kev: f64, nh_1e22: f64) -> f64 {
    if nh_1e22 <= 0.0 {
        return 1.0;
    }
    let tau = (nh_1e22 * 1.0e22) * morrison_mccammon_sigma_cm2(energy_kev);
    (-tau).exp()
}

/// Standard XSPEC power-law photon flux `N(E) = norm * (E / 1 keV)^(-Gamma)`
/// in `photons cm^-2 s^-1 keV^-1`.
#[inline]
pub fn powerlaw_photon_flux(energy_kev: f64, gamma: f64, norm: f64) -> f64 {
    if norm <= 0.0 || energy_kev <= 0.0 {
        return 0.0;
    }
    norm * energy_kev.powf(-gamma)
}

/// Physical XSPEC `apec` thermal bremsstrahlung prefactor for cosmic H+He plasma
/// (`sum(Z_i^2 n_i)/n_H = 1.4`, `C_ff = 6.842e-38 erg cm^3 s^-1 Hz^-1 K^0.5`):
/// `10^14 * (C_ff / h) * (1.1604518e7)^(-1/2) * 1.4 * g_ff(1) ≈ 0.4583`,
/// where `g_ff(E/kT) ≈ 1.08 * (E/kT)^(-0.35)` yields `~0.169 ph cm^-2 s^-1 keV^-1`
/// at `norm = 1, kT = 1 keV, E = 1 keV` (matching XSPEC `apec` normalization).
const APEC_BREM_PREFACTOR: f64 = 0.458_3;

/// Optically-thin collisionally ionized thermal plasma (`apec`) photon flux
/// Major atomic line complexes: `(E_line_keV, T_peak_keV, sigma_T_dex, base_ew_kev, width_keV)`
/// where `base_ew_kev` is the physical equivalent width in keV at `Z = 1 Z_sun`, `kT = T_peak`.
const APEC_LINES: [(f64, f64, f64, f64, f64); 11] = [
    (0.574, 0.25, 0.35, 0.35, 0.015), // O VII triplet
    (0.654, 0.35, 0.35, 0.45, 0.015), // O VIII Ly-alpha
    (0.830, 0.65, 0.30, 0.55, 0.035), // Fe XVII
    (1.022, 0.90, 0.32, 0.45, 0.025), // Ne X + Fe XXI
    (1.352, 1.20, 0.35, 0.25, 0.020), // Mg XI
    (1.472, 1.50, 0.35, 0.22, 0.020), // Mg XII
    (1.865, 1.80, 0.35, 0.32, 0.022), // Si XIII
    (2.006, 2.50, 0.35, 0.25, 0.022), // Si XIV
    (2.460, 2.80, 0.35, 0.18, 0.025), // S XV
    (6.700, 5.50, 0.42, 0.80, 0.022), // Fe XXV He-alpha complex (~800 eV EW at Z=1, kT=5.5 keV)
    (6.966, 8.50, 0.42, 0.38, 0.020), // Fe XXVI Ly-alpha
];

/// Precomputed energy-independent APEC line amplitudes and continuum constants.
struct ApecPrepared {
    active: bool,
    inv_kt: f64,
    ln_kt: f64,
    norm_div_sqrt_kt: f64,
    /// Active lines: `(e0, inv_width, precomputed_coeff)` where
    /// `precomputed_coeff = z_solar * ion_weight * base_ew_kev * cont_at_e0 / (width * sqrt(2*pi))`.
    lines: [(f64, f64, f64); 11],
    n_active_lines: usize,
}

impl ApecPrepared {
    fn new(kt_kev: f64, z_solar: f64, norm: f64) -> Self {
        if norm <= 0.0 || kt_kev <= 0.0 {
            return Self {
                active: false,
                inv_kt: 0.0,
                ln_kt: 0.0,
                norm_div_sqrt_kt: 0.0,
                lines: [(0.0, 0.0, 0.0); 11],
                n_active_lines: 0,
            };
        }
        let inv_kt = 1.0 / kt_kev;
        let ln_kt = kt_kev.ln();
        let sqrt_kt = kt_kev.sqrt();
        let norm_div_sqrt_kt = APEC_BREM_PREFACTOR * norm / sqrt_kt;
        let inv_sqrt_2pi = 1.0 / (2.0 * std::f64::consts::PI).sqrt();
        let mut lines = [(0.0, 0.0, 0.0); 11];
        let mut n_active_lines = 0usize;

        if z_solar > 0.0 {
            let log_kt = kt_kev.log10();
            for &(e0, t_peak, sig_logt, base_ew_kev, width) in &APEC_LINES {
                let d_logt = (log_kt - t_peak.log10()) / sig_logt;
                let ion_weight = (-0.5 * d_logt * d_logt).exp();
                if ion_weight < 1.0e-4 {
                    continue;
                }
                let cont_at_e0 = norm_div_sqrt_kt
                    * (e0 * inv_kt).clamp(0.02, 50.0).powf(-0.35)
                    * (-e0 * inv_kt).exp()
                    / e0;
                let coeff = z_solar * ion_weight * base_ew_kev * cont_at_e0 * inv_sqrt_2pi / width;
                lines[n_active_lines] = (e0, 1.0 / width, coeff);
                n_active_lines += 1;
            }
        }

        Self {
            active: true,
            inv_kt,
            ln_kt,
            norm_div_sqrt_kt,
            lines,
            n_active_lines,
        }
    }

    #[inline]
    fn eval_with_ln_inv(&self, energy_kev: f64, ln_e: f64, inv_e: f64) -> f64 {
        if !self.active || energy_kev <= 0.0 {
            return 0.0;
        }
        // ln(0.02) = -3.912023005428146, ln(50.0) = 3.912023005428146
        const LN_50: f64 = 3.912_023_005_428_146;
        let x = energy_kev * self.inv_kt;
        let ln_x = (ln_e - self.ln_kt).clamp(-LN_50, LN_50);
        let gaunt = (-0.35 * ln_x).exp();
        let brem = self.norm_div_sqrt_kt * gaunt * (-x).exp() * inv_e;

        let mut line_flux = 0.0;
        for &(e0, inv_width, coeff) in &self.lines[..self.n_active_lines] {
            let de = (energy_kev - e0) * inv_width;
            if de.abs() <= 6.0 {
                line_flux += coeff * (-0.5 * de * de).exp();
            }
        }
        brem + line_flux
    }

    #[inline]
    fn eval(&self, energy_kev: f64) -> f64 {
        if !self.active || energy_kev <= 0.0 {
            return 0.0;
        }
        self.eval_with_ln_inv(energy_kev, energy_kev.ln(), 1.0 / energy_kev)
    }
}

/// Evaluate optically thin collisionally-ionized plasma emission (`apec` approximation)
/// in `photons cm^-2 s^-1 keV^-1`.
///
/// Combines free-free thermal bremsstrahlung with major K-shell / L-shell emission lines
/// (O VII, O VIII, Fe-L, Ne X, Mg XII, Si XIII/XIV, S XV, Fe XXV He-alpha, Fe XXVI Ly-alpha)
/// weighted by metallicity `Z / Z_sun` and ionization-temperature emissivity envelopes.
pub fn apec_photon_flux(energy_kev: f64, kt_kev: f64, z_solar: f64, norm: f64) -> f64 {
    ApecPrepared::new(kt_kev, z_solar, norm).eval(energy_kev)
}

/// Precomputed energy-independent quadrature nodes `(1 / T_i, weight_i)` for `diskbb`.
const DISKBB_N_QUAD: usize = 20;

struct DiskbbPrepared {
    active: bool,
    norm_scale: f64,
    nodes: [(f64, f64); DISKBB_N_QUAD],
}

/// Exact Mitsuda et al. (1984) / XSPEC `diskbb` photon-flux prefactor:
/// `(16*pi/3) * (1 km / 10 kpc)^2 * (1 keV)^3 / (h^3 c^2) = 2.76802e-3 photons cm^-2 s^-1 keV^-1`
/// for `norm = (R_in / km / D_10)^2 * cos(theta)`.
const DISKBB_XSPEC_PREFACTOR: f64 = 2.768_02e-3;

impl DiskbbPrepared {
    fn new(tin_kev: f64, norm: f64) -> Self {
        if !norm.is_finite() || !tin_kev.is_finite() || norm <= 0.0 || tin_kev <= 0.0 {
            return Self {
                active: false,
                norm_scale: 0.0,
                nodes: [(0.0, 0.0); DISKBB_N_QUAD],
            };
        }
        // Keep t_min strictly below tin_kev even for cool disks with tin_kev < 0.01 keV.
        let t_min = (0.05 * tin_kev).max(1.0e-6).min(0.5 * tin_kev);
        let ln_min = t_min.ln();
        let ln_max = tin_kev.ln();
        let d_ln = (ln_max - ln_min) / (DISKBB_N_QUAD as f64);

        let mut nodes = [(0.0, 0.0); DISKBB_N_QUAD];
        let ln_t0 = ln_min + 0.5 * d_ln;
        let inv_t_step = (-d_ln).exp();
        let weight_step = ((-8.0 / 3.0) * d_ln).exp();
        let mut inv_t = (-ln_t0).exp();
        let mut weight = ((ln_t0 - ln_max) * (-8.0 / 3.0)).exp() * d_ln;
        for slot in &mut nodes {
            *slot = (inv_t, weight);
            inv_t *= inv_t_step;
            weight *= weight_step;
        }

        Self {
            active: true,
            norm_scale: norm * DISKBB_XSPEC_PREFACTOR,
            nodes,
        }
    }

    #[inline]
    fn eval(&self, energy_kev: f64) -> f64 {
        if !self.active || energy_kev <= 0.0 {
            return 0.0;
        }
        let mut sum = 0.0;
        for &(inv_t, weight) in &self.nodes {
            let x = energy_kev * inv_t;
            if x > 80.0 {
                continue;
            }
            let denom = x.exp_m1().max(1.0e-12);
            sum += weight / denom;
        }
        self.norm_scale * (energy_kev * energy_kev) * sum
    }
}

/// Multi-color disk blackbody (`diskbb`, Mitsuda et al. 1984) photon flux
/// in `photons cm^-2 s^-1 keV^-1`.
///
/// Integrates blackbody photon spectra over disk temperature from `0.05 * T_in` to `T_in`
/// with weight `(T / T_in)^(-11/3)`.
pub fn diskbb_photon_flux(energy_kev: f64, tin_kev: f64, norm: f64) -> f64 {
    DiskbbPrepared::new(tin_kev, norm).eval(energy_kev)
}

/// Evaluate effective area ARF(E) in `cm^2` for the selected X-ray observatory.
pub fn instrument_arf_cm2(instrument: XrayInstrument, energy_kev: f64) -> f64 {
    let e = energy_kev.clamp(0.1, 15.0);
    match instrument {
        XrayInstrument::ChandraAcis => {
            // ACIS-S3 effective area: soft contamination roll-off, ~650 cm^2 peak at 1.5 keV,
            // Ir M-edge dip near 2.05 keV, HRMA roll-off above 5.5 keV.
            let soft = (1.0 - (-((e / 0.55).powf(2.4))).exp()).max(0.02);
            let hard = 1.0 / (1.0 + (e / 5.2).powf(3.4));
            let ir_edge = 1.0 - 0.22 * (-((e - 2.1) / 0.22).powi(2)).exp();
            (720.0 * soft * hard * ir_edge).max(5.0)
        }
        XrayInstrument::XmmEpic => {
            // XMM-Newton EPIC-pn: ~1450 cm^2 peak around 1.4 keV, Au M-edge ~2.2 keV,
            // strong response out to 10 keV.
            let soft = (1.0 - (-((e / 0.42).powf(2.1))).exp()).max(0.05);
            let hard = 1.0 / (1.0 + (e / 6.8).powf(2.9));
            let au_edge = 1.0 - 0.28 * (-((e - 2.25) / 0.25).powi(2)).exp();
            (1520.0 * soft * hard * au_edge).max(12.0)
        }
        XrayInstrument::XrismResolve => {
            // XRISM Resolve microcalorimeter (open gate valve): ~260 cm^2 peak 2-6 keV,
            // high-energy mirror response out to 10 keV.
            let soft = (1.0 - (-((e / 0.75).powf(2.6))).exp()).max(0.01);
            let e_hard = e / 7.8;
            let hard = 1.0 / (1.0 + e_hard * e_hard * e_hard);
            let au_edge = 1.0 - 0.16 * (-((e - 2.25) / 0.20).powi(2)).exp();
            (285.0 * soft * hard * au_edge).max(4.0)
        }
    }
}

/// Evaluate spectral resolution Gaussian sigma (keV) of the RMF at energy `E` (keV).
pub fn instrument_rmf_sigma_kev(instrument: XrayInstrument, energy_kev: f64) -> f64 {
    let e = energy_kev.max(0.1);
    let fwhm = match instrument {
        XrayInstrument::ChandraAcis => (0.065 * 0.065 + (0.045 * 0.045) * e).sqrt(),
        XrayInstrument::XmmEpic => (0.058 * 0.058 + (0.042 * 0.042) * e).sqrt(),
        // 5 eV constant FWHM microcalorimeter resolution
        XrayInstrument::XrismResolve => 0.005,
    };
    fwhm / 2.354_820_045
}

/// Build logarithmic energy grid (`centers`, `widths`) across `0.3–10.0 keV`.
pub fn build_energy_grid(num_bins: usize) -> (Vec<f64>, Vec<f64>) {
    let n = num_bins.clamp(40, 300);
    let ln_min = ENERGY_MIN_KEV.ln();
    let ln_max = ENERGY_MAX_KEV.ln();
    let step = (ln_max - ln_min) / (n as f64);
    let r_step = step.exp();
    let sqrt_r_step = (0.5 * step).exp();

    let mut centers = Vec::with_capacity(n);
    let mut widths = Vec::with_capacity(n);
    let mut e_lo = ENERGY_MIN_KEV;
    for _ in 0..n {
        let e_hi = e_lo * r_step;
        centers.push(e_lo * sqrt_r_step);
        widths.push(e_hi - e_lo);
        e_lo = e_hi;
    }
    (centers, widths)
}

/// Compact sparse banded RMF redistribution matrix precomputed once for a fixed
/// `(instrument, energies, widths)` grid.
struct RmfMatrix {
    is_identity: bool,
    n: usize,
    col_lo: Vec<usize>,
    col_offsets: Vec<usize>,
    weights: Vec<f64>,
}

impl RmfMatrix {
    fn new(instrument: XrayInstrument, energies: &[f64], widths: &[f64]) -> Self {
        let n = energies.len();
        if matches!(instrument, XrayInstrument::XrismResolve) {
            return Self {
                is_identity: true,
                n,
                col_lo: Vec::new(),
                col_offsets: Vec::new(),
                weights: Vec::new(),
            };
        }

        let mut col_lo = Vec::with_capacity(n);
        let mut col_offsets = Vec::with_capacity(n + 1);
        let mut weights = Vec::with_capacity(n * 16);
        col_offsets.push(0);

        for j in 0..n {
            let ej = energies[j];
            let sig = instrument_rmf_sigma_kev(instrument, ej);
            let inv_sig = 1.0 / sig;
            let cutoff = 4.0 * sig;

            let mut lo = j;
            while lo > 0 && (ej - energies[lo - 1]) <= cutoff {
                lo -= 1;
            }
            let mut hi = j;
            while hi + 1 < n && (energies[hi + 1] - ej) <= cutoff {
                hi += 1;
            }

            let start = weights.len();
            let mut w_sum = 0.0;
            for i in lo..=hi {
                let z = (energies[i] - ej) * inv_sig;
                let g = (-0.5 * z * z).exp();
                weights.push(g);
                w_sum += g * widths[i];
            }

            if w_sum > 0.0 {
                // Note: original formula `(raw_rates[j] * widths[j]) * ((g * widths[i]) / w_sum) / widths[i]`
                // simplifies analytically by cancelling `widths[i]` to `raw_rates[j] * (widths[j] * g / w_sum)`.
                let scale = widths[j] / w_sum;
                for w in &mut weights[start..] {
                    *w *= scale;
                }
                col_lo.push(lo);
            } else {
                weights.truncate(start);
                weights.push(1.0);
                col_lo.push(j);
            }
            col_offsets.push(weights.len());
        }

        Self {
            is_identity: false,
            n,
            col_lo,
            col_offsets,
            weights,
        }
    }

    fn convolve_into(&self, raw_rates: &[f64], out: &mut [f64]) {
        if self.is_identity {
            out.copy_from_slice(raw_rates);
            return;
        }
        out.fill(0.0);
        for j in 0..self.n {
            let r = raw_rates[j];
            if r <= 0.0 {
                continue;
            }
            let lo = self.col_lo[j];
            let start = self.col_offsets[j];
            let end = self.col_offsets[j + 1];
            let len = end - start;
            for (dst, &w) in out[lo..lo + len].iter_mut().zip(&self.weights[start..end]) {
                *dst += r * w;
            }
        }
    }

    fn convolve(&self, raw_rates: &[f64]) -> Vec<f64> {
        let mut out = vec![0.0; self.n];
        self.convolve_into(raw_rates, &mut out);
        out
    }
}

/// Fold the full `phabs * (apec + powerlaw + diskbb)` model through ARF + RMF.
/// Returns `(total_rate, apec_rate, powerlaw_rate, diskbb_rate)` in `counts s^-1 keV^-1`.
pub fn fold_model_spectrum(
    params: XspecModelParams,
    instrument: XrayInstrument,
    energies: &[f64],
    widths: &[f64],
    arf: &[f64],
) -> (Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = energies.len();
    let rmf = RmfMatrix::new(instrument, energies, widths);
    let apec_prep = ApecPrepared::new(params.apec_kt_kev, params.apec_z_solar, params.apec_norm);
    let disk_prep = DiskbbPrepared::new(params.diskbb_tin_kev, params.diskbb_norm);

    let mut raw_apec = Vec::with_capacity(n);
    let mut raw_pl = Vec::with_capacity(n);
    let mut raw_disk = Vec::with_capacity(n);
    let mut raw_tot = Vec::with_capacity(n);

    let has_pl = params.pl_norm > 0.0;
    for i in 0..n {
        let e = energies[i];
        let trans = phabs_transmission(e, params.nh_1e22);
        let (f_apec, f_pl) = if e > 0.0 {
            let ln_e = e.ln();
            let inv_e = 1.0 / e;
            let apec_v = if apec_prep.active {
                trans * apec_prep.eval_with_ln_inv(e, ln_e, inv_e)
            } else {
                0.0
            };
            let pl_v = if has_pl {
                trans * params.pl_norm * (-params.pl_gamma * ln_e).exp()
            } else {
                0.0
            };
            (apec_v, pl_v)
        } else {
            (0.0, 0.0)
        };
        let f_disk = if disk_prep.active {
            trans * disk_prep.eval(e)
        } else {
            0.0
        };
        let a = arf[i];
        raw_apec.push(f_apec * a);
        raw_pl.push(f_pl * a);
        raw_disk.push(f_disk * a);
        raw_tot.push((f_apec + f_pl + f_disk) * a);
    }

    let tot = rmf.convolve(&raw_tot);
    let apec = rmf.convolve(&raw_apec);
    let pl = rmf.convolve(&raw_pl);
    let disk = rmf.convolve(&raw_disk);
    (tot, apec, pl, disk)
}

/// Fold total model rate into reusable scratch buffers (zero-alloc hot path for optimizer).
fn fold_total_rate_into(
    params: XspecModelParams,
    rmf: &RmfMatrix,
    energies: &[f64],
    arf: &[f64],
    raw_tot: &mut [f64],
    rate_out: &mut [f64],
) {
    let apec_prep = ApecPrepared::new(params.apec_kt_kev, params.apec_z_solar, params.apec_norm);
    let disk_prep = DiskbbPrepared::new(params.diskbb_tin_kev, params.diskbb_norm);

    for i in 0..energies.len() {
        let e = energies[i];
        let trans = phabs_transmission(e, params.nh_1e22);
        let f_tot = apec_prep.eval(e)
            + powerlaw_photon_flux(e, params.pl_gamma, params.pl_norm)
            + disk_prep.eval(e);
        raw_tot[i] = trans * f_tot * arf[i];
    }
    rmf.convolve_into(raw_tot, rate_out);
}

/// Fold total model rate only (convenience wrapper building the RMF matrix on demand).
fn fold_total_rate_fast(
    params: XspecModelParams,
    instrument: XrayInstrument,
    energies: &[f64],
    widths: &[f64],
    arf: &[f64],
) -> Vec<f64> {
    let n = energies.len();
    let rmf = RmfMatrix::new(instrument, energies, widths);
    let mut raw_tot = vec![0.0_f64; n];
    let mut rate_out = vec![0.0_f64; n];
    fold_total_rate_into(params, &rmf, energies, arf, &mut raw_tot, &mut rate_out);
    rate_out
}

/// Compute Cash (1979) C-statistic and Pearson chi-squared from observed & model counts per bin.
pub fn compute_statistics(obs_counts: &[f64], model_counts: &[f64]) -> (f64, f64) {
    let mut c_stat = 0.0;
    let mut chi2 = 0.0;
    for (&d, &m_raw) in obs_counts.iter().zip(model_counts.iter()) {
        let d_pos = d.max(0.0);
        let m = m_raw.max(1.0e-30);
        if d_pos > 0.0 {
            c_stat += 2.0 * (m - d_pos + d_pos * (d_pos / m).ln());
        } else {
            c_stat += 2.0 * m;
        }
        // Pearson chi-squared uses the model expectation M_i as the Poisson variance.
        let var = m.max(1.0e-12);
        let diff = d_pos - m;
        chi2 += (diff * diff) / var;
    }
    (c_stat.max(0.0), chi2.max(0.0))
}

/// Integrate unabsorbed and absorbed energy fluxes (`erg cm^-2 s^-1`) across `0.5–2.0`, `2.0–10.0`,
/// and `0.3–10.0 keV` using high-resolution logarithmic quadrature.
pub fn compute_band_fluxes(params: XspecModelParams) -> XspecBandFluxes {
    let apec_prep = ApecPrepared::new(params.apec_kt_kev, params.apec_z_solar, params.apec_norm);
    let disk_prep = DiskbbPrepared::new(params.diskbb_tin_kev, params.diskbb_norm);
    let has_pl = params.pl_norm > 0.0;
    let has_nh = params.nh_1e22 > 0.0;

    let integrate_band = |e_lo: f64, e_hi: f64, compute_abs: bool| -> (f64, f64) {
        const N_STEPS: usize = 200;
        let ln_lo = e_lo.ln();
        let ln_hi = e_hi.ln();
        let step = (ln_hi - ln_lo) / (N_STEPS as f64);
        let r_step = step.exp();
        let inv_r_step = 1.0 / r_step;
        let sqrt_r_step = (0.5 * step).exp();
        let pl_step = if has_pl {
            (-params.pl_gamma * step).exp()
        } else {
            1.0
        };
        let mut e0 = e_lo;
        let mut ln_em = ln_lo + 0.5 * step;
        let mut inv_em = 1.0 / (e_lo * sqrt_r_step);
        let mut f_pl = if has_pl {
            params.pl_norm * (-params.pl_gamma * ln_em).exp()
        } else {
            0.0
        };
        let mut flux_unabs = 0.0;
        let mut flux_abs = 0.0;
        for _ in 0..N_STEPS {
            let e1 = e0 * r_step;
            let em = e0 * sqrt_r_step;
            let de = e1 - e0;
            let f_apec = if apec_prep.active {
                apec_prep.eval_with_ln_inv(em, ln_em, inv_em)
            } else {
                0.0
            };
            let f_disk = if disk_prep.active {
                disk_prep.eval(em)
            } else {
                0.0
            };
            let f_unabs = f_apec + f_pl + f_disk;
            let em_de = em * de;
            flux_unabs += em_de * f_unabs;
            if compute_abs {
                let trans = if has_nh {
                    phabs_transmission(em, params.nh_1e22)
                } else {
                    1.0
                };
                flux_abs += em_de * f_unabs * trans;
            }
            e0 = e1;
            ln_em += step;
            inv_em *= inv_r_step;
            f_pl *= pl_step;
        }
        (flux_unabs * KEV_TO_ERG, flux_abs * KEV_TO_ERG)
    };

    let (unabsorbed_05_2_cgs, absorbed_05_2_cgs) = integrate_band(0.5, 2.0, true);
    let (unabsorbed_2_10_cgs, absorbed_2_10_cgs) = integrate_band(2.0, 10.0, true);
    let (unabsorbed_03_10_cgs, _) = integrate_band(0.3, 10.0, false);

    XspecBandFluxes {
        unabsorbed_05_2_cgs,
        unabsorbed_2_10_cgs,
        unabsorbed_03_10_cgs,
        absorbed_05_2_cgs,
        absorbed_2_10_cgs,
    }
}

/// Deterministic SplitMix64 PRNG for reproducible synthetic Poisson observations.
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
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }

    fn next_poisson(&mut self, lambda: f64) -> f64 {
        if lambda <= 0.0 {
            return 0.0;
        }
        if lambda < 30.0 {
            let l = (-lambda).exp();
            let mut k = 0u64;
            let mut p = 1.0;
            loop {
                k += 1;
                p *= self.next_f64().max(1.0e-15);
                if p <= l || k > 500 {
                    return (k - 1) as f64;
                }
            }
        } else {
            (lambda + lambda.sqrt() * self.next_normal()).round().max(0.0)
        }
    }
}

/// Active parameter vector mapping for the Nelder-Mead fitter.
#[derive(Debug, Clone, Copy)]
enum FreeParam {
    Nh,
    ApecKt,
    ApecZ,
    ApecNorm,
    PlGamma,
    PlNorm,
    DiskTin,
    DiskNorm,
}

fn active_free_params(base: XspecModelParams) -> Vec<FreeParam> {
    let mut free = Vec::new();
    if base.nh_1e22 > 0.0 {
        free.push(FreeParam::Nh);
    }
    if base.apec_norm > 0.0 {
        free.push(FreeParam::ApecKt);
        free.push(FreeParam::ApecZ);
        free.push(FreeParam::ApecNorm);
    }
    if base.pl_norm > 0.0 {
        free.push(FreeParam::PlGamma);
        free.push(FreeParam::PlNorm);
    }
    if base.diskbb_norm > 0.0 {
        free.push(FreeParam::DiskTin);
        free.push(FreeParam::DiskNorm);
    }
    free
}

fn pack_params(p: XspecModelParams, free: &[FreeParam]) -> Vec<f64> {
    free.iter()
        .map(|fp| match fp {
            FreeParam::Nh => p.nh_1e22.max(1.0e-5).ln(),
            FreeParam::ApecKt => p.apec_kt_kev.max(0.1).ln(),
            FreeParam::ApecZ => p.apec_z_solar,
            FreeParam::ApecNorm => p.apec_norm.max(1.0e-8).ln(),
            FreeParam::PlGamma => p.pl_gamma,
            FreeParam::PlNorm => p.pl_norm.max(1.0e-8).ln(),
            FreeParam::DiskTin => p.diskbb_tin_kev.max(0.08).ln(),
            FreeParam::DiskNorm => p.diskbb_norm.max(1.0e-8).ln(),
        })
        .collect()
}

#[inline]
fn param_packed_bounds(fp: FreeParam) -> (f64, f64) {
    match fp {
        FreeParam::Nh => (-12.0, 50.0_f64.ln()),
        FreeParam::ApecKt => (0.1_f64.ln(), 20.0_f64.ln()),
        FreeParam::ApecZ => (0.0, 5.0),
        FreeParam::ApecNorm => (-18.0, 10.0_f64.ln()),
        FreeParam::PlGamma => (0.5, 4.5),
        FreeParam::PlNorm => (-18.0, 10.0_f64.ln()),
        FreeParam::DiskTin => (0.08_f64.ln(), 5.0_f64.ln()),
        FreeParam::DiskNorm => (-18.0, 1.0e5_f64.ln()),
    }
}

#[inline]
fn project_packed(free: &[FreeParam], x: &mut [f64]) {
    for (fp, v) in free.iter().zip(x.iter_mut()) {
        let (lo, hi) = param_packed_bounds(*fp);
        *v = if v.is_finite() { v.clamp(lo, hi) } else { lo };
    }
}

fn unpack_params(base: XspecModelParams, free: &[FreeParam], x: &[f64]) -> XspecModelParams {
    let mut p = base;
    for (fp, &v) in free.iter().zip(x.iter()) {
        let (lo, hi) = param_packed_bounds(*fp);
        let vc = v.clamp(lo, hi);
        match fp {
            FreeParam::Nh => p.nh_1e22 = vc.exp(),
            FreeParam::ApecKt => p.apec_kt_kev = vc.exp(),
            FreeParam::ApecZ => p.apec_z_solar = vc,
            FreeParam::ApecNorm => p.apec_norm = vc.exp(),
            FreeParam::PlGamma => p.pl_gamma = vc,
            FreeParam::PlNorm => p.pl_norm = vc.exp(),
            FreeParam::DiskTin => p.diskbb_tin_kev = vc.exp(),
            FreeParam::DiskNorm => p.diskbb_norm = vc.exp(),
        }
    }
    p.clamped()
}

/// Fast Nelder-Mead simplex parameter fitter for `phabs * (apec + powerlaw + diskbb)`.
/// Returns `(fitted_params, iterations, converged, n_free_params)`.
#[allow(clippy::too_many_arguments)]
pub fn fit_xspec_model(
    initial: XspecModelParams,
    instrument: XrayInstrument,
    statistic: FitStatistic,
    energies: &[f64],
    widths: &[f64],
    arf: &[f64],
    obs_counts: &[f64],
    exposure_s: f64,
    max_iters: usize,
) -> (XspecModelParams, usize, bool, usize) {
    let free = active_free_params(initial);
    let dim = free.len();
    if dim == 0 {
        return (initial, 0, true, 0);
    }

    const MAX_DIM: usize = 8;
    let n = energies.len();
    let rmf = RmfMatrix::new(instrument, energies, widths);
    // Precompute energy-grid caches once outside the Nelder-Mead loop
    let sigma_1e22: Vec<f64> = energies
        .iter()
        .map(|&e| 1.0e22 * morrison_mccammon_sigma_cm2(e))
        .collect();
    let ln_energies: Vec<f64> = energies.iter().map(|&e| e.max(1e-30).ln()).collect();
    let inv_energies: Vec<f64> = energies.iter().map(|&e| 1.0 / e.max(1e-30)).collect();
    let width_exp: Vec<f64> = widths.iter().map(|&w| w * exposure_s).collect();
    let obs_pos: Vec<f64> = obs_counts.iter().map(|&d| d.max(0.0)).collect();
    let mut raw_tot = vec![0.0_f64; n];
    let mut rate_buf = vec![0.0_f64; n];

    let mut eval_obj = |x: &[f64]| -> f64 {
        let p = unpack_params(initial, &free, x);
        let apec_prep = ApecPrepared::new(p.apec_kt_kev, p.apec_z_solar, p.apec_norm);
        let disk_prep = DiskbbPrepared::new(p.diskbb_tin_kev, p.diskbb_norm);
        let has_pl = p.pl_norm > 0.0;
        let has_nh = p.nh_1e22 > 0.0;
        let has_apec = apec_prep.active;
        let has_disk = disk_prep.active;

        for i in 0..n {
            let e = energies[i];
            let trans = if has_nh {
                (-p.nh_1e22 * sigma_1e22[i]).exp()
            } else {
                1.0
            };
            let f_pl = if has_pl && e > 0.0 {
                p.pl_norm * (-p.pl_gamma * ln_energies[i]).exp()
            } else {
                0.0
            };
            let f_apec = if has_apec {
                apec_prep.eval_with_ln_inv(e, ln_energies[i], inv_energies[i])
            } else {
                0.0
            };
            let f_disk = if has_disk { disk_prep.eval(e) } else { 0.0 };
            raw_tot[i] = trans * (f_apec + f_pl + f_disk) * arf[i];
        }
        rmf.convolve_into(&raw_tot, &mut rate_buf);

        match statistic {
            FitStatistic::Cstat => {
                let mut half_c_stat = 0.0;
                for i in 0..n {
                    let d_pos = obs_pos[i];
                    let m = (rate_buf[i] * width_exp[i]).max(1.0e-30);
                    if d_pos > 0.0 {
                        half_c_stat += m - d_pos + d_pos * (d_pos / m).ln();
                    } else {
                        half_c_stat += m;
                    }
                }
                (2.0 * half_c_stat).max(0.0)
            }
            FitStatistic::Chi2 => {
                let mut chi2 = 0.0;
                for i in 0..n {
                    let d_pos = obs_pos[i];
                    let m = (rate_buf[i] * width_exp[i]).max(1.0e-30);
                    let var = m.max(1.0e-12);
                    let diff = d_pos - m;
                    chi2 += (diff * diff) / var;
                }
                chi2.max(0.0)
            }
        }
    };

    let x0_vec = pack_params(initial, &free);
    let mut x0 = [0.0_f64; MAX_DIM];
    x0[..dim].copy_from_slice(&x0_vec);
    project_packed(&free, &mut x0[..dim]);

    let mut simplex: [([f64; MAX_DIM], f64); MAX_DIM + 1] = [([0.0_f64; MAX_DIM], 0.0); MAX_DIM + 1];
    simplex[0] = (x0, eval_obj(&x0[..dim]));
    for i in 0..dim {
        let mut xi = x0;
        let step = match free[i] {
            FreeParam::PlGamma => 0.15,
            FreeParam::ApecZ => 0.12,
            _ => 0.18,
        };
        let (lo, hi) = param_packed_bounds(free[i]);
        xi[i] = if x0[i] + step <= hi {
            x0[i] + step
        } else {
            (x0[i] - step).max(lo)
        };
        project_packed(&free, &mut xi[..dim]);
        let fi = eval_obj(&xi[..dim]);
        simplex[i + 1] = (xi, fi);
    }
    let simplex_slice = &mut simplex[..=dim];

    let mut converged = false;
    let mut iters = 0;

    for iter in 0..max_iters {
        iters = iter + 1;
        simplex_slice.sort_by(|a, b| a.1.total_cmp(&b.1));

        let f_best = simplex_slice[0].1;
        let f_worst = simplex_slice[dim].1;
        let mut max_diam = 0.0_f64;
        for vertex in &simplex_slice[1..] {
            for k in 0..dim {
                let d = (vertex.0[k] - simplex_slice[0].0[k]).abs();
                if d > max_diam {
                    max_diam = d;
                }
            }
        }
        let f_tol = (f_worst - f_best).abs() < 1.0e-6 * (1.0 + f_best.abs());
        if (f_tol && max_diam < 1.0e-2) || max_diam < 1.0e-5 {
            converged = true;
            break;
        }

        // Centroid of best `dim` vertices
        let mut centroid = [0.0_f64; MAX_DIM];
        for vertex in &simplex_slice[..dim] {
            for k in 0..dim {
                centroid[k] += vertex.0[k];
            }
        }
        let inv_dim = 1.0 / (dim as f64);
        for c in &mut centroid[..dim] {
            *c *= inv_dim;
        }

        // Reflection
        let mut xr = [0.0_f64; MAX_DIM];
        for k in 0..dim {
            xr[k] = centroid[k] + (centroid[k] - simplex_slice[dim].0[k]);
        }
        project_packed(&free, &mut xr[..dim]);
        let fr = eval_obj(&xr[..dim]);

        if fr < simplex_slice[0].1 {
            // Expansion
            let mut xe = [0.0_f64; MAX_DIM];
            for k in 0..dim {
                xe[k] = centroid[k] + 2.0 * (xr[k] - centroid[k]);
            }
            project_packed(&free, &mut xe[..dim]);
            let fe = eval_obj(&xe[..dim]);
            if fe < fr {
                simplex_slice[dim] = (xe, fe);
            } else {
                simplex_slice[dim] = (xr, fr);
            }
        } else if fr < simplex_slice[dim - 1].1 {
            simplex_slice[dim] = (xr, fr);
        } else {
            // Contraction
            let mut xc = [0.0_f64; MAX_DIM];
            if fr < simplex_slice[dim].1 {
                for k in 0..dim {
                    xc[k] = centroid[k] + 0.5 * (xr[k] - centroid[k]);
                }
            } else {
                for k in 0..dim {
                    xc[k] = centroid[k] + 0.5 * (simplex_slice[dim].0[k] - centroid[k]);
                }
            }
            project_packed(&free, &mut xc[..dim]);
            let fc = eval_obj(&xc[..dim]);
            if fc < simplex_slice[dim].1.min(fr) {
                simplex_slice[dim] = (xc, fc);
            } else {
                // Shrink toward best vertex
                let best = simplex_slice[0].0;
                for vertex in &mut simplex_slice[1..] {
                    for k in 0..dim {
                        vertex.0[k] = best[k] + 0.5 * (vertex.0[k] - best[k]);
                    }
                    project_packed(&free, &mut vertex.0[..dim]);
                    vertex.1 = eval_obj(&vertex.0[..dim]);
                }
            }
        }
    }

    simplex_slice.sort_by(|a, b| a.1.total_cmp(&b.1));
    let best_params = unpack_params(initial, &free, &simplex_slice[0].0[..dim]);
    (best_params, iters, converged, dim)
}

/// Generate a canonical XSPEC (`xspec_fit.xcm`) command script for the fitted model.
pub fn format_xspec_xcm(
    params: XspecModelParams,
    instrument: XrayInstrument,
    statistic: FitStatistic,
) -> String {
    let has_apec = params.apec_norm > 0.0;
    let has_disk = params.diskbb_norm > 0.0;
    let has_pl = params.pl_norm > 0.0 || (!has_apec && !has_disk);

    let mut out = String::with_capacity(768);
    let _ = writeln!(out, "# Canonical XSPEC v12 spectral fitting script (Arnaud 1996, ASPC 101, 17)");
    let _ = writeln!(
        out,
        "# Instrument: {} ({}, {})",
        instrument.display_name(),
        instrument.rmf_filename(),
        instrument.arf_filename()
    );
    let _ = writeln!(out, "data 1:1 spectrum.pha");
    let _ = writeln!(out, "response 1:1 {}", instrument.rmf_filename());
    let _ = writeln!(out, "arf 1:1 {}", instrument.arf_filename());
    let _ = writeln!(out, "ignore **-0.3 10.0-**");
    let _ = writeln!(out, "statistic {}", statistic.xspec_name());
    let _ = writeln!(out, "abund angr");
    let _ = writeln!(out, "xsect bcmc");
    let _ = write!(out, "model phabs*(");
    let mut first = true;
    if has_apec {
        let _ = write!(out, "apec");
        first = false;
    }
    if has_pl {
        if !first {
            let _ = write!(out, " + ");
        }
        let _ = write!(out, "powerlaw");
        first = false;
    }
    if has_disk {
        if !first {
            let _ = write!(out, " + ");
        }
        let _ = write!(out, "diskbb");
    }
    let _ = writeln!(out, ")");
    let _ = writeln!(out, "{:.5}  0.001  0.0  0.0  50.0  50.0", params.nh_1e22);

    if has_apec {
        let _ = writeln!(out, "{:.4}  0.01   0.1  0.1  20.0  20.0", params.apec_kt_kev);
        let _ = writeln!(out, "{:.4}  0.01   0.0  0.0   5.0   5.0", params.apec_z_solar);
        let _ = writeln!(out, "0.0000 -1");
        let _ = writeln!(out, "{:.6e}  1e-4  0.0  0.0  10.0  10.0", params.apec_norm);
    }
    if has_pl {
        let _ = writeln!(out, "{:.4}  0.01   0.5  0.5   4.5   4.5", params.pl_gamma);
        let _ = writeln!(out, "{:.6e}  1e-4  0.0  0.0  10.0  10.0", params.pl_norm);
    }
    if has_disk {
        let _ = writeln!(out, "{:.4}  0.01   0.08 0.08  5.0   5.0", params.diskbb_tin_kev);
        let _ = writeln!(out, "{:.6e}  1e-3  0.0  0.0 1.0e5 1.0e5", params.diskbb_norm);
    }

    let _ = write!(
        out,
        "renorm\nfit 100\nflux 0.5 2.0\nflux 2.0 10.0\ncpd /xs\nsetplot energy\nplot ldata ratio"
    );
    out
}

/// Generate a canonical Sherpa (`run_sherpa.py`) Python fitting script (Freeman et al. 2001).
pub fn format_sherpa_py(
    params: XspecModelParams,
    instrument: XrayInstrument,
    statistic: FitStatistic,
) -> String {
    let has_apec = params.apec_norm > 0.0;
    let has_disk = params.diskbb_norm > 0.0;
    let has_pl = params.pl_norm > 0.0 || (!has_apec && !has_disk);

    let mut out = String::with_capacity(1024);
    let _ = writeln!(
        out,
        "\"\"\"Canonical CIAO Sherpa X-ray spectral fitting script (Freeman et al. 2001).\"\"\""
    );
    let _ = writeln!(out, "from sherpa.astro import ui\n");
    let _ = writeln!(out, "# Instrument: {}", instrument.display_name());
    let _ = writeln!(out, "ui.load_pha(1, \"spectrum.pha\")");
    let _ = writeln!(out, "ui.load_rmf(1, \"{}\")", instrument.rmf_filename());
    let _ = writeln!(out, "ui.load_arf(1, \"{}\")", instrument.arf_filename());
    let _ = writeln!(out, "ui.set_analysis(1, \"energy\")");
    let _ = writeln!(out, "ui.notice_id(1, 0.3, 10.0)");
    let _ = writeln!(out, "ui.set_stat(\"{}\")", statistic.sherpa_name());
    let _ = writeln!(out, "ui.set_method(\"neldermead\")\n");
    let _ = writeln!(out, "abs1 = ui.xsphabs.abs1");
    if has_apec {
        let _ = writeln!(out, "apec1 = ui.xsapec.apec1");
    }
    if has_pl {
        let _ = writeln!(out, "pl1 = ui.xspowerlaw.pl1");
    }
    if has_disk {
        let _ = writeln!(out, "dbb1 = ui.xsdiskbb.dbb1");
    }
    let _ = write!(out, "ui.set_source(1, abs1 * (");
    let mut first = true;
    if has_apec {
        let _ = write!(out, "apec1");
        first = false;
    }
    if has_pl {
        if !first {
            let _ = write!(out, " + ");
        }
        let _ = write!(out, "pl1");
        first = false;
    }
    if has_disk {
        if !first {
            let _ = write!(out, " + ");
        }
        let _ = write!(out, "dbb1");
    }
    let _ = writeln!(out, "))");
    let _ = writeln!(out, "abs1.nH = {:.5}", params.nh_1e22);
    if has_apec {
        let _ = writeln!(out, "apec1.kT = {:.4}", params.apec_kt_kev);
        let _ = writeln!(out, "apec1.Abundanc = {:.4}", params.apec_z_solar);
        let _ = writeln!(out, "apec1.Redshift = 0.0");
        let _ = writeln!(out, "apec1.norm = {:.6e}", params.apec_norm);
    }
    if has_pl {
        let _ = writeln!(out, "pl1.PhoIndex = {:.4}", params.pl_gamma);
        let _ = writeln!(out, "pl1.norm = {:.6e}", params.pl_norm);
    }
    if has_disk {
        let _ = writeln!(out, "dbb1.Tin = {:.4}", params.diskbb_tin_kev);
        let _ = writeln!(out, "dbb1.norm = {:.6e}", params.diskbb_norm);
    }
    let _ = write!(
        out,
        "\nui.fit(1)\nres = ui.get_fit_results()\nprint(f\"Stat = {{res.statval:.2f}}, dof = {{res.dof}}, rstat = {{res.rstat:.3f}}\")\n\n# Unabsorbed energy fluxes (erg cm^-2 s^-1)\nabs1.nH = 0.0\nf_soft = ui.calc_energy_flux(0.5, 2.0, id=1)\nf_hard = ui.calc_energy_flux(2.0, 10.0, id=1)\nprint(f\"Unabsorbed F(0.5-2 keV) = {{f_soft:.3e}}, F(2-10 keV) = {{f_hard:.3e}} erg cm^-2 s^-1\")\nui.plot_fit_ratio(1)"
    );
    out
}

/// Canonical ADS BibTeX entries for XSPEC, Sherpa, and the Cash C-statistic.
pub fn xspec_bibtex_refs() -> Vec<XspecBibtexRef> {
    vec![
        XspecBibtexRef {
            key: "Arnaud1996ASPC..101...17A".to_string(),
            citation: "Arnaud, K. A. (1996), ASPC 101, 17 — XSPEC: The First Ten Years".to_string(),
            bibtex: "@INPROCEEDINGS{Arnaud1996ASPC..101...17A,\n  author = {{Arnaud}, K. A.},\n  title = \"{XSPEC: The First Ten Years}\",\n  booktitle = {Astronomical Data Analysis Software and Systems V},\n  year = 1996,\n  editor = {{Jacoby}, George H. and {Barnes}, Jeannette},\n  series = {Astronomical Society of the Pacific Conference Series},\n  volume = {101},\n  pages = {17},\n  adsurl = {https://ui.adsabs.harvard.edu/abs/1996ASPC..101...17A}\n}".to_string(),
        },
        XspecBibtexRef {
            key: "Freeman2001SPIE.4477...76F".to_string(),
            citation: "Freeman, P., Doe, S., & Siemiginowska, A. (2001), SPIE 4477, 76 — Sherpa".to_string(),
            bibtex: "@INPROCEEDINGS{Freeman2001SPIE.4477...76F,\n  author = {{Freeman}, Peter and {Doe}, Stephen and {Siemiginowska}, Aneta},\n  title = \"{Sherpa: a mission-independent data analysis application}\",\n  booktitle = {Astronomical Data Analysis},\n  year = 2001,\n  series = {Proc. SPIE},\n  volume = {4477},\n  pages = {76-87},\n  doi = {10.1117/12.447161}\n}".to_string(),
        },
        XspecBibtexRef {
            key: "Cash1979ApJ...228..939C".to_string(),
            citation: "Cash, W. (1979), ApJ 228, 939 — Parameter estimation in astronomy through application of the likelihood ratio".to_string(),
            bibtex: "@ARTICLE{Cash1979ApJ...228..939C,\n  author = {{Cash}, W.},\n  title = \"{Parameter estimation in astronomy through application of the likelihood ratio}\",\n  journal = {\\apj},\n  year = 1979,\n  volume = {228},\n  pages = {939-947},\n  doi = {10.1086/156922}\n}".to_string(),
        },
    ]
}

/// Run the XSPEC / Sherpa X-Ray Spectral Fitting Studio end-to-end.
///
/// Returns `Err(...)` if `observed_counts_per_s_kev` is provided with a length that does not
/// match the resolved `num_bins` grid.
pub fn run_xspec_toolkit(req: &XspecToolkitRequest) -> Result<XspecToolkitResponse, String> {
    let t0 = Instant::now();
    let preset = req.preset.unwrap_or(XspecPreset::SeyfertAgn);
    let instrument = req.instrument.unwrap_or_else(|| preset.default_instrument());
    let statistic = req.statistic.unwrap_or(FitStatistic::Cstat);
    let exposure_ks = finite_clamp(req.exposure_ks.unwrap_or(50.0), 50.0, 1.0, 2000.0);
    let exposure_s = exposure_ks * 1000.0;
    let num_bins = req.num_bins.unwrap_or(140).clamp(MIN_NUM_BINS, MAX_NUM_BINS);
    let noise_seed = req.noise_seed.unwrap_or(42);
    let run_fit = req.run_fit.unwrap_or(true);

    if let Some(ref user_rates) = req.observed_counts_per_s_kev {
        if user_rates.len() != num_bins {
            return Err(format!(
                "observed_counts_per_s_kev length ({}) does not match num_bins ({num_bins})",
                user_rates.len()
            ));
        }
    }

    let input_params = req
        .params
        .unwrap_or_else(|| preset.default_params())
        .clamped();

    let (energies, widths) = build_energy_grid(num_bins);
    let arf: Vec<f64> = energies
        .iter()
        .map(|&e| instrument_arf_cm2(instrument, e))
        .collect();

    // Generate or ingest observed spectrum (counts per bin), strictly sanitizing NaN/Inf
    let obs_counts: Vec<f64> = if let Some(ref user_rates) = req.observed_counts_per_s_kev {
        user_rates
            .iter()
            .zip(widths.iter())
            .map(|(&r, &de)| {
                let safe_rate = finite_clamp(r, 0.0, 0.0, 1.0e10);
                safe_rate * de * exposure_s
            })
            .collect()
    } else {
        synthesize_obs_counts(input_params, instrument, &energies, &widths, &arf, exposure_s, noise_seed)
    };

    let (fitted_params, fit_iterations, converged, n_free_params) = if run_fit {
        // Perturb only active (`norm > 0` / `nh > 0`) component parameters when fitting
        // synthetic data so disabled components remain untouched.
        let start = if req.observed_counts_per_s_kev.is_some() {
            input_params
        } else {
            XspecModelParams {
                nh_1e22: if input_params.nh_1e22 > 0.0 {
                    (input_params.nh_1e22 * 1.12).clamp(0.0, 50.0)
                } else {
                    0.0
                },
                apec_kt_kev: if input_params.apec_norm > 0.0 {
                    (input_params.apec_kt_kev * 0.92).clamp(0.1, 20.0)
                } else {
                    input_params.apec_kt_kev
                },
                apec_z_solar: if input_params.apec_norm > 0.0 {
                    (input_params.apec_z_solar * 1.08).clamp(0.0, 5.0)
                } else {
                    input_params.apec_z_solar
                },
                apec_norm: if input_params.apec_norm > 0.0 {
                    input_params.apec_norm * 0.9
                } else {
                    0.0
                },
                pl_gamma: if input_params.pl_norm > 0.0 {
                    (input_params.pl_gamma + 0.12).clamp(0.5, 4.5)
                } else {
                    input_params.pl_gamma
                },
                pl_norm: if input_params.pl_norm > 0.0 {
                    input_params.pl_norm * 1.1
                } else {
                    0.0
                },
                diskbb_tin_kev: if input_params.diskbb_norm > 0.0 {
                    (input_params.diskbb_tin_kev * 0.94).clamp(0.08, 5.0)
                } else {
                    input_params.diskbb_tin_kev
                },
                diskbb_norm: if input_params.diskbb_norm > 0.0 {
                    input_params.diskbb_norm * 1.08
                } else {
                    0.0
                },
            }
            .clamped()
        };
        let n_active = active_free_params(start).len();
        let max_iters = (250 * n_active.max(1)).max(400);
        fit_xspec_model(
            start,
            instrument,
            statistic,
            &energies,
            &widths,
            &arf,
            &obs_counts,
            exposure_s,
            max_iters,
        )
    } else {
        (input_params, 0, true, 0)
    };

    let (model_tot, model_apec, model_pl, model_disk) =
        fold_model_spectrum(fitted_params, instrument, &energies, &widths, &arf);

    let model_counts: Vec<f64> = model_tot
        .iter()
        .zip(widths.iter())
        .map(|(&r, &de)| r * de * exposure_s)
        .collect();

    let (c_stat, chi2) = compute_statistics(&obs_counts, &model_counts);
    let dof = num_bins.saturating_sub(n_free_params).max(1);
    let total_counts: f64 = obs_counts.iter().sum();

    let mut spectrum = Vec::with_capacity(num_bins);
    for i in 0..num_bins {
        let de = widths[i];
        let denom_rate = (de * exposure_s).max(1.0e-30);
        let obs_rate = obs_counts[i] / denom_rate;
        let obs_err = obs_counts[i].max(1.0).sqrt() / denom_rate;
        let m_rate = model_tot[i];
        let ratio = if m_rate > 1.0e-30 {
            obs_rate / m_rate
        } else {
            1.0
        };
        let ratio_err = if m_rate > 1.0e-30 {
            obs_err / m_rate
        } else {
            0.0
        };
        let delta_chi = if obs_err > 1.0e-30 {
            (obs_rate - m_rate) / obs_err
        } else {
            0.0
        };

        spectrum.push(XspecSpectralBin {
            energy_kev: energies[i],
            d_energy_kev: de,
            arf_cm2: arf[i],
            transmission: phabs_transmission(energies[i], fitted_params.nh_1e22),
            observed_rate: obs_rate,
            observed_err: obs_err,
            model_rate: m_rate,
            apec_rate: model_apec[i],
            powerlaw_rate: model_pl[i],
            diskbb_rate: model_disk[i],
            ratio,
            ratio_err,
            delta_chi,
        });
    }

    let fluxes = compute_band_fluxes(fitted_params);
    let xspec_xcm = format_xspec_xcm(fitted_params, instrument, statistic);
    let sherpa_py = format_sherpa_py(fitted_params, instrument, statistic);
    let bibtex_refs = xspec_bibtex_refs();

    Ok(XspecToolkitResponse {
        preset,
        preset_name: preset.display_name().to_string(),
        instrument,
        instrument_name: instrument.display_name().to_string(),
        statistic,
        exposure_ks,
        energy_min_kev: ENERGY_MIN_KEV,
        energy_max_kev: ENERGY_MAX_KEV,
        input_params,
        fitted_params,
        fit_stats: XspecFitStatistics {
            c_stat,
            c_stat_reduced: c_stat / (dof as f64),
            chi2,
            chi2_reduced: chi2 / (dof as f64),
            dof,
            n_free_params,
            total_counts,
            fit_iterations,
            converged,
        },
        fluxes,
        spectrum,
        xspec_xcm,
        sherpa_py,
        bibtex_refs,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        engine_mode: default_xspec_engine_mode(),
        engine_used: default_xspec_engine_used(),
        upstream_executed: false,
        upstream_note: None,
    })
}

/// Default bounded wall-clock timeout for local HEASoft `xspec` execution.
pub const LOCAL_XSPEC_TIMEOUT: Duration = Duration::from_secs(30);
const LOCAL_XSPEC_MAX_STDOUT_BYTES: usize = 512 * 1024;
const LOCAL_XSPEC_MAX_STDERR_BYTES: usize = 64 * 1024;

/// Format a non-interactive batch XSPEC command script that loads the staged OGIP `spectrum.pha`,
/// builds a matching in-memory `dummyrsp` over `[0.3, 10.0]` keV (removing external RMF/ARF
/// references that are not present in the isolated workspace), sets `cpd /null`, and ends cleanly
/// with `show fit`, `show parameters`, and `exit`.
fn format_xspec_batch_xcm(raw_xcm: &str, num_bins: usize, e_min: f64, e_max: f64) -> String {
    let mut out = String::with_capacity(raw_xcm.len() + 192);
    out.push_str("query yes\n");
    out.push_str("cpd /null\n");
    let mut emitted_dummyrsp = false;
    for line in raw_xcm.lines() {
        let trimmed = line.trim();
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("cpd ")
            || lower.starts_with("plot ")
            || lower.starts_with("setplot ")
            || lower.starts_with("arf ")
        {
            continue;
        }
        if lower.starts_with("response ") {
            if !emitted_dummyrsp {
                let _ = writeln!(out, "dummyrsp {e_min:.4} {e_max:.4} {num_bins} lin");
                emitted_dummyrsp = true;
            }
            continue;
        }
        out.push_str(&trimmed.replace('\0', ""));
        out.push('\n');
    }
    if !emitted_dummyrsp {
        let _ = writeln!(out, "dummyrsp {e_min:.4} {e_max:.4} {num_bins} lin");
    }
    out.push_str("show fit\n");
    out.push_str("show parameters\n");
    out.push_str("exit\n");
    out
}

fn write_fits_card_80(buf: &mut Vec<u8>, card: &str) {
    let mut fixed = [b' '; 80];
    let bytes = card.as_bytes();
    let n = bytes.len().min(80);
    fixed[..n].copy_from_slice(&bytes[..n]);
    buf.extend_from_slice(&fixed);
}

fn pad_fits_block(buf: &mut Vec<u8>, fill: u8) {
    let rem = buf.len() % 2880;
    if rem != 0 {
        buf.resize(buf.len() + (2880 - rem), fill);
    }
}

/// Write a standards-compliant OGIP Type-I FITS `spectrum.pha` (Primary HDU + `SPECTRUM`
/// BINTABLE with `CHANNEL`, `COUNTS`, `STAT_ERR`) for real local HEASoft XSPEC ingestion.
fn write_ogip_spectrum_pha(
    path: &Path,
    spectrum: &[XspecSpectralBin],
    exposure_s: f64,
) -> Result<(), String> {
    let n_rows = spectrum.len();
    let mut out = Vec::with_capacity(2880 * 3 + n_rows * 12);

    // Primary HDU (empty)
    write_fits_card_80(&mut out, "SIMPLE  =                    T / Standard FITS format");
    write_fits_card_80(&mut out, "BITPIX  =                    8 / Binary data");
    write_fits_card_80(&mut out, "NAXIS   =                    0 / No primary image");
    write_fits_card_80(&mut out, "EXTEND  =                    T / Extensions present");
    write_fits_card_80(&mut out, "END");
    pad_fits_block(&mut out, b' ');

    // SPECTRUM BINTABLE extension (3 columns: 1J CHANNEL + 1E COUNTS + 1E STAT_ERR = 12 bytes/row)
    write_fits_card_80(&mut out, "XTENSION= 'BINTABLE'           / Binary table extension");
    write_fits_card_80(&mut out, "BITPIX  =                    8 / 8-bit bytes");
    write_fits_card_80(&mut out, "NAXIS   =                    2 / 2D binary table");
    write_fits_card_80(&mut out, "NAXIS1  =                   12 / Width of table in bytes");
    write_fits_card_80(&mut out, &format!("NAXIS2  = {n_rows:>20} / Number of channels"));
    write_fits_card_80(&mut out, "PCOUNT  =                    0 / No heap");
    write_fits_card_80(&mut out, "GCOUNT  =                    1 / One group");
    write_fits_card_80(&mut out, "TFIELDS =                    3 / Columns: CHANNEL, COUNTS, STAT_ERR");
    write_fits_card_80(&mut out, "EXTNAME = 'SPECTRUM'           / OGIP Type-I PHA spectrum");
    write_fits_card_80(&mut out, "HDUCLASS= 'OGIP    '           / Format conforms to OGIP standard");
    write_fits_card_80(&mut out, "HDUCLAS1= 'SPECTRUM'           / PHA dataset");
    write_fits_card_80(&mut out, "HDUVERS = '1.2.1   '           / OGIP PHA version");
    write_fits_card_80(&mut out, "TTYPE1  = 'CHANNEL '           / Channel number");
    write_fits_card_80(&mut out, "TFORM1  = '1J      '           / 32-bit signed integer");
    write_fits_card_80(&mut out, "TTYPE2  = 'COUNTS  '           / Counts per channel");
    write_fits_card_80(&mut out, "TFORM2  = '1E      '           / 32-bit IEEE float");
    write_fits_card_80(&mut out, "TTYPE3  = 'STAT_ERR'           / Statistical uncertainty");
    write_fits_card_80(&mut out, "TFORM3  = '1E      '           / 32-bit IEEE float");
    write_fits_card_80(&mut out, &format!("EXPOSURE= {exposure_s:>20.6E} / Exposure time (s)"));
    write_fits_card_80(&mut out, "BACKSCAL=                  1.0 / Background scaling");
    write_fits_card_80(&mut out, "AREASCAL=                  1.0 / Area scaling");
    write_fits_card_80(&mut out, "CORRSCAL=                  0.0 / Correction scaling");
    write_fits_card_80(&mut out, &format!("DETCHANS= {n_rows:>20} / Total detector channels"));
    write_fits_card_80(&mut out, "CHANTYPE= 'PI      '           / Pulse invariant channels");
    write_fits_card_80(&mut out, "POISSERR=                    F / Explicit STAT_ERR column");
    write_fits_card_80(&mut out, "RESPFILE= 'none    '           / Using batch dummyrsp");
    write_fits_card_80(&mut out, "ANCRFILE= 'none    '           / Using batch dummyrsp");
    write_fits_card_80(&mut out, "END");
    pad_fits_block(&mut out, b' ');

    for (idx, b) in spectrum.iter().enumerate() {
        let ch = (idx as i32) + 1;
        let counts = (b.observed_rate * b.d_energy_kev * exposure_s).max(0.0) as f32;
        let err = (b.observed_err * b.d_energy_kev * exposure_s).max(1.0) as f32;
        out.extend_from_slice(&ch.to_be_bytes());
        out.extend_from_slice(&counts.to_be_bytes());
        out.extend_from_slice(&err.to_be_bytes());
    }
    pad_fits_block(&mut out, 0u8);
    std::fs::write(path, out).map_err(|e| format!("Could not write spectrum.pha ({e})"))
}

#[derive(Debug, Default)]
struct ParsedXspecOutput {
    c_stat: Option<f64>,
    chi2: Option<f64>,
    dof: Option<usize>,
    nh_1e22: Option<f64>,
    apec_kt_kev: Option<f64>,
    apec_z_solar: Option<f64>,
    apec_norm: Option<f64>,
    pl_gamma: Option<f64>,
    pl_norm: Option<f64>,
    diskbb_tin_kev: Option<f64>,
    diskbb_norm: Option<f64>,
    flux_05_2_cgs: Option<f64>,
    flux_2_10_cgs: Option<f64>,
}

fn parse_first_f64_after(haystack: &str, needle: &str) -> Option<f64> {
    let lower = haystack.to_ascii_lowercase();
    let idx = lower.find(&needle.to_ascii_lowercase())?;
    let rest = &haystack[idx + needle.len()..];
    for tok in rest.split_whitespace() {
        let cleaned = tok.trim_matches(|c: char| matches!(c, '=' | ':' | '(' | ')' | ',' | ';'));
        if let Ok(v) = cleaned.parse::<f64>() {
            if v.is_finite() {
                return Some(v);
            }
        }
    }
    None
}

fn parse_xspec_stdout(text: &str) -> ParsedXspecOutput {
    let mut parsed = ParsedXspecOutput::default();
    for line in text.lines() {
        let trimmed = line.trim();
        if trimmed.is_empty() {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.contains("c-statistic") {
            if let Some(v) = parse_first_f64_after(trimmed, "c-statistic") {
                if v >= 0.0 {
                    parsed.c_stat = Some(v);
                }
            }
        } else if lower.contains("chi-squared") && !lower.contains("reduced") {
            if let Some(v) = parse_first_f64_after(trimmed, "chi-squared") {
                if v >= 0.0 {
                    parsed.chi2 = Some(v);
                }
            }
        }
        if lower.contains("degrees of freedom") {
            if let Some(for_idx) = lower.find(" for ") {
                if let Some(tok) = trimmed[for_idx + 5..].split_whitespace().next() {
                    if let Ok(d) = tok.parse::<usize>() {
                        if d > 0 {
                            parsed.dof = Some(d);
                        }
                    }
                }
            }
        }
        if lower.contains("model flux") && lower.contains("ergs/cm^2/s") {
            if let Some(paren_start) = trimmed.find('(') {
                if let Some(val_tok) = trimmed[paren_start + 1..].split_whitespace().next() {
                    if let Ok(f_cgs) = val_tok.parse::<f64>() {
                        if f_cgs.is_finite() && f_cgs >= 0.0 {
                            if lower.contains("0.5") && lower.contains("2.0") {
                                parsed.flux_05_2_cgs = Some(f_cgs);
                            } else if lower.contains("2.0") && lower.contains("10.0") {
                                parsed.flux_2_10_cgs = Some(f_cgs);
                            }
                        }
                    }
                }
            }
        }

        // Canonical XSPEC `show parameters` row:
        //   par  comp  component   param    [unit]   value   +/-  err
        let cols: Vec<&str> = trimmed.split_whitespace().collect();
        if cols.len() >= 5 && cols[0].parse::<usize>().is_ok() && cols[1].parse::<usize>().is_ok() {
            let comp = cols[2].to_ascii_lowercase();
            let param = cols[3].to_ascii_lowercase();
            // Value is at cols[4] (if unitless) or cols[5] (if unit column is present)
            let val = cols[4]
                .parse::<f64>()
                .ok()
                .filter(|v| v.is_finite())
                .or_else(|| {
                    cols.get(5)
                        .and_then(|s| s.parse::<f64>().ok())
                        .filter(|v| v.is_finite())
                });
            if let Some(v) = val {
                match (comp.as_str(), param.as_str()) {
                    ("phabs" | "tbabs" | "wabs", "nh") if (0.0..=50.0).contains(&v) => {
                        parsed.nh_1e22 = Some(v);
                    }
                    ("apec", "kt") if (0.1..=20.0).contains(&v) => {
                        parsed.apec_kt_kev = Some(v);
                    }
                    ("apec", "abundanc" | "abund") if (0.0..=5.0).contains(&v) => {
                        parsed.apec_z_solar = Some(v);
                    }
                    ("apec", "norm") if v >= 0.0 => {
                        parsed.apec_norm = Some(v);
                    }
                    ("powerlaw", "phoindex") if (0.5..=4.5).contains(&v) => {
                        parsed.pl_gamma = Some(v);
                    }
                    ("powerlaw", "norm") if v >= 0.0 => {
                        parsed.pl_norm = Some(v);
                    }
                    ("diskbb", "tin") if (0.08..=5.0).contains(&v) => {
                        parsed.diskbb_tin_kev = Some(v);
                    }
                    ("diskbb", "norm") if v >= 0.0 => {
                        parsed.diskbb_norm = Some(v);
                    }
                    _ => {}
                }
            }
        }
    }
    parsed
}

/// Execute a locally installed HEASoft `xspec` binary in an isolated temp directory on a
/// sanitized non-interactive `xspec_fit.xcm` batch script with bounded wall-clock timeout.
pub fn execute_local_xspec_binary(
    bin_path: &Path,
    resp: &mut XspecToolkitResponse,
    timeout: Duration,
) -> Result<(), String> {
    let bin_label = crate::subprocess_probe::path_free_binary_label(bin_path, "xspec");
    let tmp_dir = crate::subprocess_probe::IsolatedTempDir::create("halosight_xspec_run")
        .map_err(|e| format!("Could not create isolated temp workspace for local XSPEC ({e})"))?;

    let batch_xcm = format_xspec_batch_xcm(
        &resp.xspec_xcm,
        resp.spectrum.len().max(MIN_NUM_BINS),
        resp.energy_min_kev,
        resp.energy_max_kev,
    );
    let xcm_path = tmp_dir.path().join("xspec_fit.xcm");
    std::fs::write(&xcm_path, &batch_xcm)
        .map_err(|e| format!("Could not write xspec_fit.xcm in temp workspace ({e})"))?;

    // Stage genuine OGIP Type-I FITS spectrum.pha referenced by `data 1:1 spectrum.pha`
    write_ogip_spectrum_pha(
        &tmp_dir.path().join("spectrum.pha"),
        &resp.spectrum,
        resp.exposure_ks * 1000.0,
    )?;

    // Also export ASCII spectrum.dat table for diagnostics/inspection
    let mut spec_buf = String::with_capacity(resp.spectrum.len() * 48);
    spec_buf.push_str("# energy_kev d_energy_kev observed_rate observed_err\n");
    for b in &resp.spectrum {
        let _ = writeln!(
            spec_buf,
            "{:.6} {:.6} {:.6e} {:.6e}",
            b.energy_kev, b.d_energy_kev, b.observed_rate, b.observed_err
        );
    }
    let _ = std::fs::write(tmp_dir.path().join("spectrum.dat"), spec_buf);

    let mut cmd = Command::new(bin_path);
    cmd.args(["-", "xspec_fit.xcm"])
        .current_dir(tmp_dir.path())
        .env("PGPLOT_DEV", "/null");

    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        LOCAL_XSPEC_MAX_STDOUT_BYTES,
        LOCAL_XSPEC_MAX_STDERR_BYTES,
    )
    .map_err(|err| match err {
        crate::subprocess_probe::BoundedProbeError::Timeout => {
            let msg = format!(
                "Local XSPEC binary ('{bin_label}') timed out after {} s; showing Analytical Preview.",
                timeout.as_secs()
            );
            resp.upstream_note = Some(msg.clone());
            msg
        }
        crate::subprocess_probe::BoundedProbeError::Spawn(e) => {
            let msg = format!(
                "Failed to spawn local XSPEC binary ('{bin_label}'): {e}; showing Analytical Preview."
            );
            resp.upstream_note = Some(msg.clone());
            msg
        }
        crate::subprocess_probe::BoundedProbeError::Io(e) => {
            let msg = format!(
                "I/O error while reading local XSPEC binary ('{bin_label}') output: {e}; showing Analytical Preview."
            );
            resp.upstream_note = Some(msg.clone());
            msg
        }
    })?;

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let msg = format!(
            "Local XSPEC binary ('{bin_label}') exited with status {code}; showing Analytical Preview."
        );
        resp.upstream_note = Some(msg.clone());
        return Err(msg);
    }

    let stdout_str = String::from_utf8_lossy(&output.stdout);
    let parsed = parse_xspec_stdout(&stdout_str);

    // Require genuine fit-statistic or flux output from XSPEC (never accept printed initial
    // parameter echoes alone as a completed upstream fit).
    let has_fit_evidence = parsed.c_stat.is_some()
        || parsed.chi2.is_some()
        || parsed.flux_05_2_cgs.is_some()
        || parsed.flux_2_10_cgs.is_some();
    if !has_fit_evidence {
        let msg = format!(
            "Local XSPEC binary ('{bin_label}') exited 0 without parseable fit-statistic or flux outputs; showing Analytical Preview."
        );
        resp.upstream_note = Some(msg.clone());
        return Err(msg);
    }

    if let Some(v) = parsed.nh_1e22 {
        resp.fitted_params.nh_1e22 = v;
    }
    if let Some(v) = parsed.apec_kt_kev {
        resp.fitted_params.apec_kt_kev = v;
    }
    if let Some(v) = parsed.apec_z_solar {
        resp.fitted_params.apec_z_solar = v;
    }
    if let Some(v) = parsed.apec_norm {
        resp.fitted_params.apec_norm = v;
    }
    if let Some(v) = parsed.pl_gamma {
        resp.fitted_params.pl_gamma = v;
    }
    if let Some(v) = parsed.pl_norm {
        resp.fitted_params.pl_norm = v;
    }
    if let Some(v) = parsed.diskbb_tin_kev {
        resp.fitted_params.diskbb_tin_kev = v;
    }
    if let Some(v) = parsed.diskbb_norm {
        resp.fitted_params.diskbb_norm = v;
    }
    if let Some(dof) = parsed.dof {
        resp.fit_stats.dof = dof;
    }
    if let Some(cstat) = parsed.c_stat {
        resp.fit_stats.c_stat = cstat;
        resp.fit_stats.c_stat_reduced = cstat / (resp.fit_stats.dof.max(1) as f64);
    }
    if let Some(chi2) = parsed.chi2 {
        resp.fit_stats.chi2 = chi2;
        resp.fit_stats.chi2_reduced = chi2 / (resp.fit_stats.dof.max(1) as f64);
    }
    if let Some(f05) = parsed.flux_05_2_cgs {
        resp.fluxes.absorbed_05_2_cgs = f05;
    }
    if let Some(f210) = parsed.flux_2_10_cgs {
        resp.fluxes.absorbed_2_10_cgs = f210;
    }

    resp.xspec_xcm = format_xspec_xcm(resp.fitted_params, resp.instrument, resp.statistic);
    resp.engine_mode = "upstream".to_string();
    resp.engine_used = format!("upstream_xspec ({bin_label})");
    resp.upstream_executed = true;
    resp.upstream_note = Some(format!(
        "Executed real local HEASoft XSPEC binary ('{bin_label}') on batch xspec_fit.xcm in an isolated temp workspace and parsed fit outputs."
    ));
    Ok(())
}

fn synthesize_obs_counts(
    params: XspecModelParams,
    instrument: XrayInstrument,
    energies: &[f64],
    widths: &[f64],
    arf: &[f64],
    exposure_s: f64,
    noise_seed: u64,
) -> Vec<f64> {
    let rate = fold_total_rate_fast(params, instrument, energies, widths, arf);
    let mut rng = SplitMix64::new(noise_seed);
    rate.iter()
        .zip(widths.iter())
        .map(|(&r, &de)| rng.next_poisson((r * de * exposure_s).max(0.0)))
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_phabs_photoelectric_attenuation_at_low_energy() {
        // Low energy (0.5 keV) must be strongly attenuated as N_H increases,
        // while hard X-rays (8.0 keV) remain largely transparent.
        let t_low_nh0 = phabs_transmission(0.5, 0.0);
        let t_low_nh01 = phabs_transmission(0.5, 0.1);
        let t_low_nh1 = phabs_transmission(0.5, 1.0);
        let t_low_nh5 = phabs_transmission(0.5, 5.0);
        let t_high_nh1 = phabs_transmission(8.0, 1.0);

        assert!((t_low_nh0 - 1.0).abs() < 1.0e-12);
        assert!(t_low_nh01 < t_low_nh0);
        assert!(t_low_nh1 < t_low_nh01);
        assert!(t_low_nh5 < t_low_nh1);
        assert!(
            t_low_nh1 < 0.05,
            "At 0.5 keV and N_H=1e22 cm^-2, phabs transmission should be < 5%, got {t_low_nh1}"
        );
        assert!(
            t_high_nh1 > 0.95,
            "At 8.0 keV and N_H=1e22 cm^-2, phabs transmission should be > 95%, got {t_high_nh1}"
        );
    }

    #[test]
    fn test_exact_powerlaw_slope_recovery() {
        // Generate an exact noiseless absorbed power-law spectrum and verify the fitter
        // recovers Gamma, N_H, and normalization accurately from a perturbed initial guess.
        let true_params = XspecModelParams {
            nh_1e22: 0.45,
            apec_kt_kev: 1.0,
            apec_z_solar: 0.5,
            apec_norm: 0.0,
            pl_gamma: 2.15,
            pl_norm: 0.02,
            diskbb_tin_kev: 0.5,
            diskbb_norm: 0.0,
        };
        let instrument = XrayInstrument::XrismResolve;
        let (energies, widths) = build_energy_grid(120);
        let arf: Vec<f64> = energies
            .iter()
            .map(|&e| instrument_arf_cm2(instrument, e))
            .collect();
        let exposure_s = 100_000.0;
        let true_rates = fold_total_rate_fast(true_params, instrument, &energies, &widths, &arf);
        let obs_counts: Vec<f64> = true_rates
            .iter()
            .zip(widths.iter())
            .map(|(&r, &de)| r * de * exposure_s)
            .collect();

        let perturbed = XspecModelParams {
            nh_1e22: 0.70,
            pl_gamma: 1.75,
            pl_norm: 0.012,
            ..true_params
        };

        let (fitted, _iters, _conv, n_free) = fit_xspec_model(
            perturbed,
            instrument,
            FitStatistic::Cstat,
            &energies,
            &widths,
            &arf,
            &obs_counts,
            exposure_s,
            400,
        );

        assert_eq!(n_free, 3);
        assert!(
            (fitted.pl_gamma - true_params.pl_gamma).abs() < 0.01,
            "Expected Gamma ~ {}, got {}",
            true_params.pl_gamma,
            fitted.pl_gamma
        );
        assert!(
            (fitted.nh_1e22 - true_params.nh_1e22).abs() < 0.01,
            "Expected N_H ~ {}, got {}",
            true_params.nh_1e22,
            fitted.nh_1e22
        );
        assert!(
            (fitted.pl_norm - true_params.pl_norm).abs() / true_params.pl_norm < 0.01,
            "Expected norm ~ {}, got {}",
            true_params.pl_norm,
            fitted.pl_norm
        );
    }

    #[test]
    fn test_cstat_and_chi2_zero_on_exact_match() {
        let counts = vec![10.0, 25.0, 100.0, 0.0, 42.5];
        let (c_stat, chi2) = compute_statistics(&counts, &counts);
        assert!(c_stat.abs() < 1.0e-10, "Expected C-stat = 0, got {c_stat}");
        assert!(chi2.abs() < 1.0e-10, "Expected chi2 = 0, got {chi2}");
    }

    #[test]
    fn test_run_xspec_toolkit_exporters_and_fluxes() {
        for instrument in [
            XrayInstrument::ChandraAcis,
            XrayInstrument::XmmEpic,
            XrayInstrument::XrismResolve,
        ] {
            let req = XspecToolkitRequest {
                preset: Some(XspecPreset::BhXrbSoft),
                instrument: Some(instrument),
                statistic: Some(FitStatistic::Cstat),
                exposure_ks: Some(50.0),
                num_bins: Some(100),
                noise_seed: Some(7),
                run_fit: Some(true),
                params: None,
                observed_counts_per_s_kev: None,
                prefer_upstream: false,
            };
            let resp = run_xspec_toolkit(&req).expect("valid preset request should succeed");
            assert_eq!(resp.spectrum.len(), 100);
            assert!(resp.fluxes.unabsorbed_05_2_cgs > 0.0);
            assert!(resp.fluxes.unabsorbed_2_10_cgs > 0.0);
            assert!(resp.fluxes.unabsorbed_05_2_cgs >= resp.fluxes.absorbed_05_2_cgs);
            assert!(resp.fluxes.unabsorbed_2_10_cgs >= resp.fluxes.absorbed_2_10_cgs);
            assert!(resp.xspec_xcm.contains("model phabs*("));
            assert!(resp.xspec_xcm.contains("flux 0.5 2.0"));
            assert!(resp.xspec_xcm.contains("flux 2.0 10.0"));
            assert!(resp.sherpa_py.contains("from sherpa.astro import ui"));
            assert!(resp.sherpa_py.contains("abs1 = ui.xsphabs.abs1"));
            assert!(
                resp.bibtex_refs
                    .iter()
                    .any(|b| b.key == "Arnaud1996ASPC..101...17A"),
                "Missing Arnaud1996ASPC..101...17A BibTeX"
            );
            assert!(resp.spectrum.iter().all(|b| b.model_rate.is_finite() && b.ratio.is_finite()));
        }
    }

    #[test]
    fn test_nan_and_inf_input_sanitization() {
        let mut obs = vec![1.0; 60];
        obs[0] = f64::NAN;
        obs[1] = f64::INFINITY;
        obs[2] = f64::NEG_INFINITY;
        obs[3] = -5.0;

        let req = XspecToolkitRequest {
            preset: Some(XspecPreset::SeyfertAgn),
            instrument: Some(XrayInstrument::XmmEpic),
            statistic: Some(FitStatistic::Cstat),
            exposure_ks: Some(f64::NAN),
            num_bins: Some(60),
            noise_seed: Some(1),
            run_fit: Some(false),
            params: Some(XspecModelParams {
                nh_1e22: f64::NAN,
                apec_kt_kev: f64::INFINITY,
                apec_z_solar: f64::NEG_INFINITY,
                apec_norm: f64::NAN,
                pl_gamma: f64::INFINITY,
                pl_norm: f64::NAN,
                diskbb_tin_kev: f64::NEG_INFINITY,
                diskbb_norm: f64::NAN,
            }),
            observed_counts_per_s_kev: Some(obs),
            prefer_upstream: false,
        };

        let resp = run_xspec_toolkit(&req).expect("matching-length observed spectrum should succeed");
        assert!(resp.exposure_ks.is_finite() && resp.exposure_ks >= 1.0);
        assert!(resp.fit_stats.c_stat.is_finite());
        assert!(resp.fit_stats.chi2.is_finite());
        assert!(resp.fluxes.unabsorbed_05_2_cgs.is_finite());
        assert!(resp.fluxes.unabsorbed_2_10_cgs.is_finite());
        assert!(resp
            .spectrum
            .iter()
            .all(|b| b.observed_rate.is_finite() && b.model_rate.is_finite() && b.ratio.is_finite() && b.delta_chi.is_finite()));
    }

    #[test]
    fn test_reject_mismatched_observed_spectrum() {
        let req = XspecToolkitRequest {
            preset: Some(XspecPreset::SeyfertAgn),
            instrument: Some(XrayInstrument::XmmEpic),
            statistic: Some(FitStatistic::Cstat),
            exposure_ks: Some(50.0),
            num_bins: Some(100),
            noise_seed: Some(42),
            run_fit: Some(false),
            params: None,
            observed_counts_per_s_kev: Some(vec![1.0; 55]),
            prefer_upstream: false,
        };
        let err = run_xspec_toolkit(&req).expect_err("mismatched observed spectrum must fail");
        assert!(err.contains("55") && err.contains("100"));
    }

    #[test]
    fn test_pearson_chi2_uses_model_variance() {
        // Pearson chi^2 = sum((D_i - M_i)^2 / M_i), NOT Neyman sum((D_i - M_i)^2 / D_i).
        let obs = vec![4.0, 0.0, 16.0];
        let model = vec![9.0, 2.0, 10.0];
        let (_c_stat, chi2) = compute_statistics(&obs, &model);
        let expected = (4.0 - 9.0_f64).powi(2) / 9.0
            + (0.0 - 2.0_f64).powi(2) / 2.0
            + (16.0 - 10.0_f64).powi(2) / 10.0;
        assert!(
            (chi2 - expected).abs() < 1.0e-12,
            "Expected Pearson chi2 = {expected}, got {chi2}"
        );
    }

    #[test]
    fn test_sherpa_script_binds_all_components_before_use() {
        let params = XspecModelParams {
            nh_1e22: 0.2,
            apec_kt_kev: 1.5,
            apec_z_solar: 0.8,
            apec_norm: 0.01,
            pl_gamma: 1.9,
            pl_norm: 0.02,
            diskbb_tin_kev: 0.7,
            diskbb_norm: 5.0,
        };
        let py = format_sherpa_py(params, XrayInstrument::XmmEpic, FitStatistic::Cstat);
        let set_source_idx = py.find("ui.set_source(1, abs1 * (apec1 + pl1 + dbb1))").expect("set_source missing");
        for (binding, usage) in [
            ("abs1 = ui.xsphabs.abs1", "abs1.nH ="),
            ("apec1 = ui.xsapec.apec1", "apec1.kT ="),
            ("pl1 = ui.xspowerlaw.pl1", "pl1.PhoIndex ="),
            ("dbb1 = ui.xsdiskbb.dbb1", "dbb1.Tin ="),
        ] {
            let bind_idx = py.find(binding).unwrap_or_else(|| panic!("Missing binding: {binding}"));
            let use_idx = py.find(usage).unwrap_or_else(|| panic!("Missing usage: {usage}"));
            assert!(bind_idx < set_source_idx, "{binding} must appear before ui.set_source");
            assert!(set_source_idx < use_idx, "ui.set_source must appear before {usage}");
        }
    }

    #[test]
    fn test_detect_external_xspec_bridge_reports_native_engine() {
        let status = detect_external_xspec_bridge();
        assert!(status.native_available);
        assert_eq!(status.native_engine, "cgs-core::xspec_toolkit");
        assert!(status.export_formats.iter().any(|f| f == "xspec_fit.xcm"));
        assert!(status.export_formats.iter().any(|f| f == "run_sherpa.py"));
        assert!(!status.active_mode.is_empty());
        // Verify JSON serialization never leaks host paths like `xspec_path`
        let json = serde_json::to_value(&status).unwrap();
        assert!(json.get("xspec_path").is_none());
    }

    #[test]
    fn test_apec_fe_xxv_line_scales_with_metallicity() {
        let f_z0 = apec_photon_flux(6.700, 5.5, 0.0, 0.05);
        let f_z1 = apec_photon_flux(6.700, 5.5, 1.0, 0.05);
        let f_z2 = apec_photon_flux(6.700, 5.5, 2.0, 0.05);
        assert!(f_z1 > f_z0, "Fe XXV 6.7 keV line must raise flux at Z=1");
        assert!(
            ((f_z2 - f_z0) - 2.0 * (f_z1 - f_z0)).abs() < 1.0e-12,
            "APEC line excess must scale linearly with Z"
        );
    }

    #[test]
    fn test_diskbb_hardens_with_inner_temperature() {
        let soft_ratio = diskbb_photon_flux(5.0, 0.5, 0.1) / diskbb_photon_flux(1.0, 0.5, 0.1);
        let hot_ratio = diskbb_photon_flux(5.0, 1.5, 0.1) / diskbb_photon_flux(1.0, 1.5, 0.1);
        assert!(
            hot_ratio > soft_ratio,
            "Higher T_in diskbb must produce a harder 5 keV / 1 keV ratio"
        );
    }

    #[test]
    fn test_precomputed_rmf_and_prepared_models_preserve_1e12_parity() {
        let (energies, widths) = build_energy_grid(140);
        let params = XspecModelParams {
            nh_1e22: 0.35,
            apec_kt_kev: 2.8,
            apec_z_solar: 0.9,
            apec_norm: 0.04,
            pl_gamma: 1.85,
            pl_norm: 0.03,
            diskbb_tin_kev: 0.85,
            diskbb_norm: 6.5,
        };

        for instrument in [
            XrayInstrument::ChandraAcis,
            XrayInstrument::XmmEpic,
            XrayInstrument::XrismResolve,
        ] {
            let arf: Vec<f64> = energies
                .iter()
                .map(|&e| instrument_arf_cm2(instrument, e))
                .collect();
            let (tot_fast, _, _, _) =
                fold_model_spectrum(params, instrument, &energies, &widths, &arf);

            // Direct reference RMF convolution matching the original double-exp formula.
            let n = energies.len();
            let mut raw = vec![0.0; n];
            for i in 0..n {
                let e = energies[i];
                let trans = phabs_transmission(e, params.nh_1e22);
                let f_tot = apec_photon_flux(e, params.apec_kt_kev, params.apec_z_solar, params.apec_norm)
                    + powerlaw_photon_flux(e, params.pl_gamma, params.pl_norm)
                    + diskbb_photon_flux(e, params.diskbb_tin_kev, params.diskbb_norm);
                raw[i] = trans * f_tot * arf[i];
            }
            let mut tot_ref = vec![0.0; n];
            if matches!(instrument, XrayInstrument::XrismResolve) {
                tot_ref.copy_from_slice(&raw);
            } else {
                for j in 0..n {
                    let rate_in = raw[j] * widths[j];
                    if rate_in <= 0.0 {
                        continue;
                    }
                    let ej = energies[j];
                    let sig = instrument_rmf_sigma_kev(instrument, ej);
                    let cutoff = 4.0 * sig;
                    let mut lo = j;
                    while lo > 0 && (ej - energies[lo - 1]) <= cutoff {
                        lo -= 1;
                    }
                    let mut hi = j;
                    while hi + 1 < n && (energies[hi + 1] - ej) <= cutoff {
                        hi += 1;
                    }
                    let mut w_sum = 0.0;
                    for i in lo..=hi {
                        let z = (energies[i] - ej) / sig;
                        w_sum += (-0.5 * z * z).exp() * widths[i];
                    }
                    if w_sum > 0.0 {
                        for i in lo..=hi {
                            let z = (energies[i] - ej) / sig;
                            let frac = ((-0.5 * z * z).exp() * widths[i]) / w_sum;
                            tot_ref[i] += (rate_in * frac) / widths[i];
                        }
                    } else {
                        tot_ref[j] += raw[j];
                    }
                }
            }

            for i in 0..n {
                let rel = (tot_fast[i] - tot_ref[i]).abs() / tot_ref[i].abs().max(1e-30);
                assert!(
                    rel <= 1e-12,
                    "RMF parity mismatch for {instrument:?} bin {i}: rel={rel}"
                );
            }
        }
    }

    #[test]
    fn test_diskbb_matches_xspec_mitsuda84_normalization_and_cool_disk_positivity() {
        // Mitsuda et al. (1984) / XSPEC diskbb convention:
        // N(E) = (16*pi/3) * (1 km / 10 kpc)^2 * ((1 keV)^3 / (h^3 c^2)) * K
        //        * integral_{T_out}^{T_in} (T/T_in)^(-11/3) (dT/T_in) * E^2 / (exp(E/kT) - 1)
        // Prefactor = 2.76802e-3 photons cm^-2 s^-1 keV^-1.
        // At E = 1 keV, T_in = 1 keV, K = 1.0, substituting x = 1/T gives
        // integral_1^20 x^(5/3) / (exp(x) - 1) dx ~ 1.498, so
        // N(1 keV) = 2.76802e-3 * 1.498 ~ 4.146e-3 photons cm^-2 s^-1 keV^-1.
        let flux_1kev = diskbb_photon_flux(1.0, 1.0, 1.0);
        assert!(
            (flux_1kev - 4.146e-3).abs() / 4.146e-3 < 0.01,
            "XSPEC diskbb N(1 keV, Tin=1 keV, K=1) should be ~4.146e-3 ph cm^-2 s^-1 keV^-1, got {flux_1kev:.4e}"
        );

        // Cool disks with 0 < T_in < 0.01 keV (< 10 eV) must return strictly non-negative flux
        // (regression test for t_min = (0.05 * tin).max(0.01) inverting integration bounds).
        for &tin in &[1.0e-4, 1.0e-3, 5.0e-3, 9.9e-3] {
            let f = diskbb_photon_flux(tin, tin, 10.0);
            assert!(
                f.is_finite() && f > 0.0,
                "Cool disk (T_in={tin} keV) must yield finite positive flux at E=T_in, got {f}"
            );
        }
    }

    #[test]
    fn test_wave96d_xspec_golden_parity() {
        // 1. Verify fused compute_band_fluxes parity vs independent naive quadrature (<= 1e-12 rel)
        let params = XspecModelParams {
            nh_1e22: 0.42,
            apec_kt_kev: 3.6,
            apec_z_solar: 0.45,
            apec_norm: 0.08,
            pl_gamma: 1.85,
            pl_norm: 0.015,
            diskbb_tin_kev: 0.95,
            diskbb_norm: 120.0,
        };
        let opt_fluxes = compute_band_fluxes(params);
        let naive_band = |e_lo: f64, e_hi: f64, absorbed: bool| -> f64 {
            const N: usize = 200;
            let ln_lo = e_lo.ln();
            let step = (e_hi.ln() - ln_lo) / N as f64;
            let mut sum = 0.0;
            for i in 0..N {
                let e0 = (ln_lo + i as f64 * step).exp();
                let e1 = (ln_lo + (i + 1) as f64 * step).exp();
                let em = (e0 * e1).sqrt();
                let f_u = apec_photon_flux(em, params.apec_kt_kev, params.apec_z_solar, params.apec_norm)
                    + powerlaw_photon_flux(em, params.pl_gamma, params.pl_norm)
                    + diskbb_photon_flux(em, params.diskbb_tin_kev, params.diskbb_norm);
                let f = if absorbed {
                    f_u * phabs_transmission(em, params.nh_1e22)
                } else {
                    f_u
                };
                sum += em * f * (e1 - e0);
            }
            sum * KEV_TO_ERG
        };
        let checks = [
            (opt_fluxes.unabsorbed_05_2_cgs, naive_band(0.5, 2.0, false)),
            (opt_fluxes.unabsorbed_2_10_cgs, naive_band(2.0, 10.0, false)),
            (opt_fluxes.unabsorbed_03_10_cgs, naive_band(0.3, 10.0, false)),
            (opt_fluxes.absorbed_05_2_cgs, naive_band(0.5, 2.0, true)),
            (opt_fluxes.absorbed_2_10_cgs, naive_band(2.0, 10.0, true)),
        ];
        for (idx, (got, expected)) in checks.iter().enumerate() {
            let rel = (got - expected).abs() / expected.abs().max(1e-30);
            assert!(
                rel <= 1e-12,
                "Band flux {idx} parity mismatch: got={got:.6e} ref={expected:.6e} rel={rel:.3e}"
            );
        }

        // 2. Verify ApecPrepared::eval_with_ln_inv vs direct powf(-0.35)
        let apec = ApecPrepared::new(params.apec_kt_kev, params.apec_z_solar, params.apec_norm);
        for &e in &[0.35, 0.654, 1.865, 6.700, 9.5] {
            let got = apec.eval_with_ln_inv(e, e.ln(), 1.0 / e);
            let expected = apec.eval(e);
            assert!((got - expected).abs() <= 1e-12 * expected.abs().max(1e-30));
        }

        // 3. Verify format_xspec_xcm and format_sherpa_py structure & non-empty exact formatting
        let xcm = format_xspec_xcm(params, XrayInstrument::ChandraAcis, FitStatistic::Cstat);
        assert!(xcm.contains("model phabs*(apec + powerlaw + diskbb)"));
        assert!(xcm.ends_with("plot ldata ratio"));
        let py = format_sherpa_py(params, XrayInstrument::XmmEpic, FitStatistic::Chi2);
        assert!(py.contains("ui.set_source(1, abs1 * (apec1 + pl1 + dbb1))"));
        assert!(py.ends_with("ui.plot_fit_ratio(1)"));
    }

    #[test]
    fn test_wave108g_xspec_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Multiplicative build_energy_grid parity against direct exp/sqrt
        let n = 120usize;
        let (centers, widths) = build_energy_grid(n);
        let ln_min = ENERGY_MIN_KEV.ln();
        let step = (ENERGY_MAX_KEV.ln() - ln_min) / (n as f64);
        for i in 0..n {
            let e_lo = (ln_min + (i as f64) * step).exp();
            let e_hi = (ln_min + ((i + 1) as f64) * step).exp();
            let c_ref = (e_lo * e_hi).sqrt();
            let w_ref = e_hi - e_lo;
            assert!(rel(centers[i], c_ref) <= 1e-12, "center parity at i={i}");
            assert!(rel(widths[i], w_ref) <= 1e-12, "width parity at i={i}");
        }

        // 2. DiskbbPrepared multiplicative node parity against direct exp quadrature
        for &tin in &[0.08, 0.65, 1.45, 3.2] {
            let norm = 85.0;
            let prep = DiskbbPrepared::new(tin, norm);
            let t_min = (0.05 * tin).max(1.0e-6).min(0.5 * tin);
            let ln_t_min = t_min.ln();
            let ln_t_max = tin.ln();
            let d_ln = (ln_t_max - ln_t_min) / (DISKBB_N_QUAD as f64);
            for &e in &[0.35, 1.2, 4.5, 8.8] {
                let mut sum_ref = 0.0;
                for k in 0..DISKBB_N_QUAD {
                    let ln_t = ln_t_min + (k as f64 + 0.5) * d_ln;
                    let w = ((ln_t - ln_t_max) * (-8.0 / 3.0)).exp() * d_ln;
                    let x = e * (-ln_t).exp();
                    if x <= 80.0 {
                        sum_ref += w / x.exp_m1().max(1.0e-12);
                    }
                }
                let ref_val = norm * DISKBB_XSPEC_PREFACTOR * e * e * sum_ref;
                assert!(
                    rel(prep.eval(e), ref_val) <= 1e-12,
                    "diskbb parity at tin={tin}, e={e}"
                );
            }
        }

        // 3. fold_model_spectrum & RMF slice-zip convolution parity
        let params = XspecModelParams {
            nh_1e22: 0.35,
            apec_kt_kev: 2.8,
            apec_z_solar: 0.6,
            apec_norm: 0.05,
            pl_gamma: 1.9,
            pl_norm: 0.012,
            diskbb_tin_kev: 0.8,
            diskbb_norm: 95.0,
        };
        let arf: Vec<f64> = centers
            .iter()
            .map(|&e| instrument_arf_cm2(XrayInstrument::ChandraAcis, e))
            .collect();
        let (tot, apec, pl, disk) =
            fold_model_spectrum(params, XrayInstrument::ChandraAcis, &centers, &widths, &arf);
        for i in 0..n {
            let sum_comp = apec[i] + pl[i] + disk[i];
            assert!(
                rel(tot[i], sum_comp) <= 1e-12,
                "folded component linearity mismatch at i={i}"
            );
        }
    }

    #[test]
    fn test_r19_apec_normalization_and_fe_xxv_ew_calibration() {
        // At norm = 1, kT = 1 keV, Z = 0, E = 1 keV, physical XSPEC apec bremsstrahlung
        // for cosmic H+He plasma is ~0.156–0.187 ph cm^-2 s^-1 keV^-1.
        let brem_1kev = apec_photon_flux(1.0, 1.0, 0.0, 1.0);
        assert!(
            (0.15..=0.20).contains(&brem_1kev),
            "APEC continuum at norm=1, kT=1, E=1 should be in [0.15, 0.20], got {brem_1kev}"
        );

        // Fe XXV 6.700 keV He-alpha complex EW at Z = 1, kT = 5.5 keV should be ~700–900 eV
        let cont_67 = apec_photon_flux(6.700, 5.5, 0.0, 1.0);
        let n_steps = 400;
        let e_lo = 6.50;
        let e_hi = 6.90;
        let de = (e_hi - e_lo) / (n_steps as f64);
        let mut line_integral = 0.0;
        for i in 0..n_steps {
            let e = e_lo + (i as f64 + 0.5) * de;
            let total = apec_photon_flux(e, 5.5, 1.0, 1.0);
            let cont = apec_photon_flux(e, 5.5, 0.0, 1.0);
            line_integral += (total - cont).max(0.0) * de;
        }
        let ew_ev = (line_integral / cont_67) * 1000.0;
        assert!(
            (650.0..=950.0).contains(&ew_ev),
            "Fe XXV 6.700 keV EW at Z=1, kT=5.5 keV should be ~700–900 eV, got {ew_ev:.1} eV"
        );
    }

    #[test]
    fn test_r19_all_presets_converge_and_preserve_disabled_components() {
        for preset in [
            XspecPreset::SeyfertAgn,
            XspecPreset::GalaxyCluster,
            XspecPreset::BhXrbSoft,
            XspecPreset::ObscuredAgn,
        ] {
            for stat in [FitStatistic::Cstat, FitStatistic::Chi2] {
                let req = XspecToolkitRequest {
                    preset: Some(preset),
                    instrument: Some(preset.default_instrument()),
                    statistic: Some(stat),
                    exposure_ks: Some(60.0),
                    num_bins: Some(120),
                    noise_seed: Some(42),
                    run_fit: Some(true),
                    params: None,
                    observed_counts_per_s_kev: None,
                    prefer_upstream: false,
                };
                let resp = run_xspec_toolkit(&req).expect("preset fit should succeed");
                assert!(
                    resp.fit_stats.converged,
                    "Preset {:?} with {:?} failed to converge (iters={})",
                    preset,
                    stat,
                    resp.fit_stats.fit_iterations
                );
                // Disabled components (norm == 0) must preserve exact input parameters
                if resp.input_params.pl_norm == 0.0 {
                    assert_eq!(
                        resp.fitted_params.pl_gamma, resp.input_params.pl_gamma,
                        "Disabled powerlaw pl_gamma was corrupted on {:?}",
                        preset
                    );
                    assert_eq!(resp.fitted_params.pl_norm, 0.0);
                }
                if resp.input_params.apec_norm == 0.0 {
                    assert_eq!(resp.fitted_params.apec_kt_kev, resp.input_params.apec_kt_kev);
                    assert_eq!(resp.fitted_params.apec_z_solar, resp.input_params.apec_z_solar);
                    assert_eq!(resp.fitted_params.apec_norm, 0.0);
                }
                if resp.input_params.diskbb_norm == 0.0 {
                    assert_eq!(
                        resp.fitted_params.diskbb_tin_kev,
                        resp.input_params.diskbb_tin_kev
                    );
                    assert_eq!(resp.fitted_params.diskbb_norm, 0.0);
                }
                // XCM export must match Morrison & McCammon (1983) cross sections
                assert!(resp.xspec_xcm.contains("abund angr"));
                assert!(resp.xspec_xcm.contains("xsect bcmc"));
            }
        }
    }

    #[test]
    fn test_r19_custom_observed_spectrum_fit_and_enum_parsers() {
        let base_req = XspecToolkitRequest {
            preset: Some(XspecPreset::GalaxyCluster),
            instrument: Some(XrayInstrument::XrismResolve),
            statistic: Some(FitStatistic::Chi2),
            exposure_ks: Some(50.0),
            num_bins: Some(80),
            noise_seed: Some(7),
            run_fit: Some(false),
            params: None,
            observed_counts_per_s_kev: None,
            prefer_upstream: false,
        };
        let eval_resp = run_xspec_toolkit(&base_req).expect("eval");
        let obs_rates: Vec<f64> = eval_resp.spectrum.iter().map(|b| b.model_rate).collect();

        let fit_req = XspecToolkitRequest {
            run_fit: Some(true),
            observed_counts_per_s_kev: Some(obs_rates),
            ..base_req
        };
        let fit_resp = run_xspec_toolkit(&fit_req).expect("custom observed fit");
        assert!(fit_resp.fit_stats.converged);
        assert_eq!(fit_resp.spectrum.len(), 80);
        assert!(fit_resp.fit_stats.chi2 < 1.0);

        // Enum parser coverage
        assert_eq!(XspecPreset::from_name("seyfert_agn"), Some(XspecPreset::SeyfertAgn));
        assert_eq!(XspecPreset::from_name("perseus"), Some(XspecPreset::GalaxyCluster));
        assert_eq!(XspecPreset::from_name("xrb"), Some(XspecPreset::BhXrbSoft));
        assert_eq!(XspecPreset::from_name("seyfert2"), Some(XspecPreset::ObscuredAgn));
        assert_eq!(XspecPreset::from_name("unknown"), None);

        assert_eq!(XrayInstrument::from_name("acis-s"), Some(XrayInstrument::ChandraAcis));
        assert_eq!(XrayInstrument::from_name("epic-pn"), Some(XrayInstrument::XmmEpic));
        assert_eq!(XrayInstrument::from_name("resolve"), Some(XrayInstrument::XrismResolve));
        assert_eq!(XrayInstrument::from_name("invalid"), None);

        assert_eq!(FitStatistic::from_name("cash"), Some(FitStatistic::Cstat));
        assert_eq!(FitStatistic::from_name("chisq"), Some(FitStatistic::Chi2));
        assert_eq!(FitStatistic::from_name("invalid"), None);
    }

    #[test]
    fn test_r19_python_sherpa_env_candidate_resolution_and_cache_invalidation() {
        let cands = resolve_python_candidates_from_env(
            Some("/opt/custom/bin/python3"),
            Some("/opt/cgs-env"),
            Some("/opt/venv"),
            Some("/opt/conda"),
        );
        assert_eq!(cands[0], PathBuf::from("/opt/custom/bin/python3"));
        assert!(cands.contains(&PathBuf::from("/opt/cgs-env/bin/python3")));
        assert!(cands.contains(&PathBuf::from("/opt/venv/bin/python3")));
        assert!(cands.contains(&PathBuf::from("/opt/conda/bin/python3")));
        assert!(cands.contains(&PathBuf::from("python3")));

        // Verify cache invalidation does not panic and returns a valid bridge status
        invalidate_xspec_bridge_cache();
        let status = detect_external_xspec_bridge();
        assert!(status.native_available);
        assert_eq!(status.native_engine, "cgs-core::xspec_toolkit");
    }

    #[cfg(unix)]
    #[test]
    fn execute_local_xspec_binary_parses_fit_output_and_enforces_timeout() {
        use std::os::unix::fs::PermissionsExt;

        let mock_dir =
            crate::subprocess_probe::IsolatedTempDir::create("cgs_xspec_mock_bin").unwrap();
        let ok_bin = mock_dir.path().join("xspec");
        std::fs::write(
            &ok_bin,
            r#"#!/bin/sh
set -e
# Verify batch xspec_fit.xcm is non-interactive and spectrum.dat exists
test "$PGPLOT_DEV" = "/null"
test -f xspec_fit.xcm
test -f spectrum.pha
head -c 9 spectrum.pha | grep -q "SIMPLE  ="
test -f spectrum.dat
grep -q "cpd /null" xspec_fit.xcm
grep -q "dummyrsp " xspec_fit.xcm
grep -q "^exit$" xspec_fit.xcm
! grep -q "cpd /xs" xspec_fit.xcm
cat <<'EOF'
Test statistic : C-Statistic  131.45  using 140 PHA bins.
Reduced chi-squared = 0.966 for 136 degrees of freedom
Model Flux  1.12e-03 photons (4.2500e-12 ergs/cm^2/s) range (0.50000 - 2.0000 keV)
Model Flux  6.80e-04 photons (7.8500e-12 ergs/cm^2/s) range (2.0000 - 10.000 keV)
   1    1   phabs      nH         10^22    0.18500      +/-  0.012
   2    2   powerlaw   PhoIndex            1.9250       +/-  0.045
   3    2   powerlaw   norm                2.4500e-03   +/-  1.1e-04
EOF
"#,
        )
        .unwrap();
        std::fs::set_permissions(&ok_bin, std::fs::Permissions::from_mode(0o755)).unwrap();

        let mut resp = run_xspec_toolkit(&XspecToolkitRequest::default()).unwrap();
        assert_eq!(resp.engine_mode, "analytical_preview");
        assert!(!resp.upstream_executed);

        execute_local_xspec_binary(&ok_bin, &mut resp, Duration::from_secs(5))
            .expect("mock xspec should succeed");
        assert_eq!(resp.engine_mode, "upstream");
        assert_eq!(resp.engine_used, "upstream_xspec (xspec)");
        assert!(resp.upstream_executed);
        assert!((resp.fit_stats.c_stat - 131.45).abs() < 1e-6);
        assert_eq!(resp.fit_stats.dof, 136);
        assert!((resp.fitted_params.nh_1e22 - 0.185).abs() < 1e-6);
        assert!((resp.fitted_params.pl_gamma - 1.925).abs() < 1e-6);
        assert!((resp.fluxes.absorbed_05_2_cgs - 4.25e-12).abs() < 1e-18);
        assert!((resp.fluxes.absorbed_2_10_cgs - 7.85e-12).abs() < 1e-18);
        assert!(
            !resp
                .upstream_note
                .as_deref()
                .unwrap_or("")
                .contains(mock_dir.path().to_str().unwrap()),
            "upstream_note must never leak raw host paths"
        );

        // Verify timeout enforcement kills hung binary
        let hang_bin = mock_dir.path().join("xspec_hang");
        std::fs::write(&hang_bin, "#!/bin/sh\nsleep 10\n").unwrap();
        std::fs::set_permissions(&hang_bin, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut resp_hang = run_xspec_toolkit(&XspecToolkitRequest::default()).unwrap();
        let err = execute_local_xspec_binary(&hang_bin, &mut resp_hang, Duration::from_millis(200))
            .expect_err("hung xspec must time out");
        assert!(err.contains("timed out"));
        assert!(!resp_hang.upstream_executed);
        assert_eq!(resp_hang.engine_mode, "analytical_preview");
    }
}
