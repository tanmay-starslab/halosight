//! Prospector Dual-Engine SED Studio (Johnson et al. 2021, ApJS, 254, 22).
//!
//! Pure-Rust, zero-external-C-dependency stellar population synthesis (SPS) and
//! broadband SED forward-modeling + Laplace/MCMC posterior uncertainty engine paired
//! with a canonical Python `run_prospector.py` script generator (`prospect.models`,
//! `prospect.sources.FastStepBasis` / `CSPSpecBasis`, `dynesty`).
//!
//! Physics components:
//! - Planck18 flat LCDM cosmology (`age_of_universe_gyr`, `luminosity_distance_mpc`).
//! - FSPS-calibrated composite SSP continuum + Balmer/4000 A and Lyman breaks.
//! - Nonparametric continuity SFH (Leja et al. 2019, 5 log-spaced age bins with
//!   `logsfr_ratios`) and parametric delayed-tau SFH (`tage_gyr`, `tau_gyr`).
//! - Kriek & Conroy (2013) dust attenuation curve (`dust2`, `dust_index`) with
//!   2175 A UV bump and energy-balanced IR dust + PAH re-emission.
//! - Nenkova et al. (2008) clumpy AGN dusty torus (`fagn`, `agn_tau`) with 9.7 um
//!   silicate feature.
//! - CLOUDY/FSPS-calibrated nebular emission lines (Halpha, Hbeta, Hgamma, Paalpha,
//!   [O III] 5007/4959, [O II] 3727, [N II] 6584, [S II] 6717/6731, Lyalpha).
//! - Synthetic broadband photometry across GALEX (FUV/NUV), SDSS (u/g/r/i/z),
//!   2MASS (J/H/Ks), and JWST NIRCam+MIRI (F090W..F1500W).
//! - Fast Gauss-Newton / Laplace Fisher covariance posterior uncertainty estimator
//!   with exact MAP +/- 1 sigma percentiles (clipped to the parameter bounds).
//!   Without `observed_photometry` this is a Fisher forecast on mock data, not a fit.
//! - The exported script targets the released Prospector 1.x API (`astro-prospector<2`,
//!   `fit_model(obs_dict, ..., dynesty=True)`); v2 on GitHub main changed that API.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::process::Command;
use std::sync::OnceLock;

const MAX_OBSERVED_PHOTOMETRY_POINTS: usize = 64;

use crate::math_util::finite_clamp;

const C_CGS: f64 = 2.997_924_58e10; // cm/s
const H_PLANCK_CGS: f64 = 6.626_070_15e-27; // erg s
const K_BOLTZ_CGS: f64 = 1.380_649e-16; // erg/K
const L_SUN_CGS: f64 = 3.828e33; // erg/s
const MPC_CM: f64 = 3.085_677_581e24; // cm/Mpc
const AB_ZP_UJY: f64 = 3.631e9; // 3631 Jy in microJy
const JY_TO_CGS: f64 = 1.0e-23; // erg s^-1 cm^-2 Hz^-1 per Jy

/// Canonical ADS BibTeX citation for Prospector (Johnson et al. 2021).
pub const PROSPECTOR_BIBTEX: &str = r#"@ARTICLE{Johnson2021ApJS..254...22J,
       author = {{Johnson}, Benjamin D. and {Leja}, Joel and {Conroy}, Charlie and {Speagle}, Joshua S.},
        title = "{Stellar Population Inference with Prospector}",
      journal = {\apjs},
     keywords = {Galaxy evolution, Spectral energy distribution, Astronomy data modeling, Stellar populations, Astrostatistics, 594, 2129, 1859, 1622, 1882, Astrophysics - Astrophysics of Galaxies, Astrophysics - Instrumentation and Methods for Astrophysics},
         year = 2021,
        month = jun,
       volume = {254},
       number = {2},
          eid = {22},
        pages = {22},
          doi = {10.3847/1538-4365/abef67},
archivePrefix = {arXiv},
       eprint = {2012.01426},
 primaryClass = {astro-ph.GA},
       adsurl = {https://ui.adsabs.harvard.edu/abs/2021ApJS..254...22J}
}"#;

// ---------------------------------------------------------------------------
// Cosmology (Planck18 flat LCDM)
// ---------------------------------------------------------------------------

/// Planck18 luminosity distance D_L(z) in Mpc.
pub fn prospector_luminosity_distance_mpc(z: f64) -> f64 {
    crate::cosmology::planck18_luminosity_distance_mpc(z)
}

/// Planck18 age of the Universe at redshift z in Gyr.
pub fn prospector_age_of_universe_gyr(z: f64) -> f64 {
    crate::cosmology::planck18_cosmic_age_gyr(z).clamp(0.15, 13.8)
}

// ---------------------------------------------------------------------------
// Types & Configuration
// ---------------------------------------------------------------------------

/// Star formation history parameterization supported by Prospector.
#[derive(Debug, Default, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProspectorSfhModel {
    /// Nonparametric 5-bin continuity SFH (Leja et al. 2019).
    #[default]
    ContinuityLeja19,
    /// Parametric delayed-tau SFH: SFR(t) ~ t * exp(-t / tau).
    DelayedTau,
}

/// Optional user-supplied photometric flux observation for fitting.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedPhotometryPoint {
    pub filter_id: String,
    pub flux_ujy: f64,
    pub flux_err_ujy: f64,
}

/// Request payload for `POST /api/toolkits/prospector/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorRunRequest {
    /// Optional preset name: `star_forming_disk`, `quiescent_elliptical`,
    /// `dusty_agn_host`, `jwst_highz_burst`.
    #[serde(default)]
    pub preset: Option<String>,
    /// Galaxy redshift z (>= 0.005, <= 14.0).
    #[serde(default = "default_redshift")]
    pub redshift: f64,
    /// Total formed stellar mass log10(M_* / M_sun).
    #[serde(default = "default_log_mass")]
    pub log_mass: f64,
    /// Stellar metallicity log10(Z / Z_sun) in [-2.0, 0.3].
    #[serde(default = "default_logzsol")]
    pub logzsol: f64,
    /// SFH parameterization.
    #[serde(default)]
    pub sfh_model: ProspectorSfhModel,
    /// Nonparametric continuity SFH: 4 log10(SFR_i / SFR_{i+1}) ratios (5 age bins).
    #[serde(default = "default_logsfr_ratios")]
    pub logsfr_ratios: [f64; 4],
    /// Parametric delayed-tau: galaxy age [Gyr].
    #[serde(default = "default_tage_gyr")]
    pub tage_gyr: f64,
    /// Parametric delayed-tau: e-folding timescale tau [Gyr].
    #[serde(default = "default_tau_gyr")]
    pub tau_gyr: f64,
    /// Kriek & Conroy (2013) diffuse dust optical depth at 5500 A (`dust2`).
    #[serde(default = "default_dust2")]
    pub dust2: f64,
    /// Kriek & Conroy (2013) attenuation slope offset (`dust_index`).
    #[serde(default = "default_dust_index")]
    pub dust_index: f64,
    /// Birth-cloud to diffuse dust ratio `dust1 / dust2` (for young stars < 10 Myr).
    #[serde(default = "default_dust1_fraction")]
    pub dust1_fraction: f64,
    /// Nenkova et al. (2008) AGN bolometric fraction `fagn` (0 to 2.0).
    #[serde(default = "default_fagn")]
    pub fagn: f64,
    /// Nenkova et al. (2008) AGN torus optical depth `agn_tau` (5 to 150).
    #[serde(default = "default_agn_tau")]
    pub agn_tau: f64,
    /// Enable CLOUDY/FSPS nebular emission lines.
    #[serde(default = "default_add_neb")]
    pub add_neb_emission: bool,
    /// Nebular ionization parameter log U in [-4.0, -1.0].
    #[serde(default = "default_gas_logu")]
    pub gas_logu: f64,
    /// Gas-phase metallicity log10(Z_gas / Z_sun) in [-2.0, 0.5].
    #[serde(default = "default_gas_logz")]
    pub gas_logz: f64,
    /// Synthetic observation S/N when `observed_photometry` is omitted.
    #[serde(default = "default_mock_snr")]
    pub mock_snr: f64,
    /// Deterministic RNG seed for mock observations and posterior draws.
    #[serde(default = "default_seed")]
    pub seed: u64,
    /// Optional observed photometry points for residual and Laplace posterior fitting.
    #[serde(default)]
    pub observed_photometry: Vec<ObservedPhotometryPoint>,
}

fn default_redshift() -> f64 {
    0.15
}
fn default_log_mass() -> f64 {
    10.4
}
fn default_logzsol() -> f64 {
    -0.15
}
fn default_logsfr_ratios() -> [f64; 4] {
    [0.10, 0.05, -0.15, -0.25]
}
fn default_tage_gyr() -> f64 {
    5.0
}
fn default_tau_gyr() -> f64 {
    1.8
}
fn default_dust2() -> f64 {
    0.45
}
fn default_dust_index() -> f64 {
    -0.10
}
fn default_dust1_fraction() -> f64 {
    1.0
}
fn default_fagn() -> f64 {
    0.04
}
fn default_agn_tau() -> f64 {
    20.0
}
fn default_add_neb() -> bool {
    true
}
fn default_gas_logu() -> f64 {
    -2.5
}
fn default_gas_logz() -> f64 {
    -0.15
}
fn default_mock_snr() -> f64 {
    18.0
}
fn default_seed() -> u64 {
    42
}

impl Default for ProspectorRunRequest {
    fn default() -> Self {
        Self {
            preset: None,
            redshift: default_redshift(),
            log_mass: default_log_mass(),
            logzsol: default_logzsol(),
            sfh_model: ProspectorSfhModel::ContinuityLeja19,
            logsfr_ratios: default_logsfr_ratios(),
            tage_gyr: default_tage_gyr(),
            tau_gyr: default_tau_gyr(),
            dust2: default_dust2(),
            dust_index: default_dust_index(),
            dust1_fraction: default_dust1_fraction(),
            fagn: default_fagn(),
            agn_tau: default_agn_tau(),
            add_neb_emission: default_add_neb(),
            gas_logu: default_gas_logu(),
            gas_logz: default_gas_logz(),
            mock_snr: default_mock_snr(),
            seed: default_seed(),
            observed_photometry: Vec::new(),
        }
    }
}

impl ProspectorRunRequest {
    /// Return a calibrated physical preset configuration.
    pub fn from_preset(name: &str) -> Self {
        match name.trim().to_ascii_lowercase().as_str() {
            "quiescent_elliptical" | "quiescent" | "elliptical" => Self {
                preset: Some("quiescent_elliptical".to_string()),
                redshift: 0.30,
                log_mass: 11.15,
                logzsol: 0.12,
                sfh_model: ProspectorSfhModel::ContinuityLeja19,
                logsfr_ratios: [-1.1, -0.9, -0.7, -0.4],
                tage_gyr: 8.5,
                tau_gyr: 0.6,
                dust2: 0.08,
                dust_index: -0.25,
                dust1_fraction: 0.5,
                fagn: 0.0,
                agn_tau: 20.0,
                add_neb_emission: false,
                gas_logu: -3.2,
                gas_logz: 0.10,
                mock_snr: 20.0,
                seed: 101,
                observed_photometry: Vec::new(),
            },
            "dusty_agn_host" | "agn" | "dusty_agn" => Self {
                preset: Some("dusty_agn_host".to_string()),
                redshift: 0.80,
                log_mass: 10.85,
                logzsol: 0.05,
                sfh_model: ProspectorSfhModel::ContinuityLeja19,
                logsfr_ratios: [0.25, 0.15, -0.10, -0.20],
                tage_gyr: 4.5,
                tau_gyr: 1.5,
                dust2: 1.35,
                dust_index: -0.20,
                dust1_fraction: 1.0,
                fagn: 0.35,
                agn_tau: 35.0,
                add_neb_emission: true,
                gas_logu: -2.0,
                gas_logz: 0.05,
                mock_snr: 16.0,
                seed: 202,
                observed_photometry: Vec::new(),
            },
            "jwst_highz_burst" | "highz" | "jwst_highz" => Self {
                preset: Some("jwst_highz_burst".to_string()),
                redshift: 6.20,
                log_mass: 9.25,
                logzsol: -1.05,
                sfh_model: ProspectorSfhModel::ContinuityLeja19,
                logsfr_ratios: [0.65, 0.35, 0.15, 0.05],
                tage_gyr: 0.45,
                tau_gyr: 0.25,
                dust2: 0.18,
                dust_index: -0.35,
                dust1_fraction: 1.0,
                fagn: 0.02,
                agn_tau: 15.0,
                add_neb_emission: true,
                gas_logu: -1.8,
                gas_logz: -0.95,
                mock_snr: 14.0,
                seed: 303,
                observed_photometry: Vec::new(),
            },
            _ => Self {
                preset: Some("star_forming_disk".to_string()),
                ..Self::default()
            },
        }
    }

    fn sanitized(&self) -> Self {
        let mut s = self.clone();
        s.redshift = finite_clamp(s.redshift, 0.005, 14.0, default_redshift());
        s.log_mass = finite_clamp(s.log_mass, 6.0, 13.0, default_log_mass());
        s.logzsol = finite_clamp(s.logzsol, -2.0, 0.3, default_logzsol());
        let def_ratios = default_logsfr_ratios();
        for (i, r) in s.logsfr_ratios.iter_mut().enumerate() {
            *r = finite_clamp(*r, -2.5, 2.5, def_ratios[i]);
        }
        let t_univ = prospector_age_of_universe_gyr(s.redshift);
        s.tage_gyr = finite_clamp(s.tage_gyr, 0.05, t_univ, default_tage_gyr().min(t_univ));
        s.tau_gyr = finite_clamp(s.tau_gyr, 0.05, 20.0, default_tau_gyr());
        s.dust2 = finite_clamp(s.dust2, 0.0, 4.0, default_dust2());
        s.dust_index = finite_clamp(s.dust_index, -1.5, 0.5, default_dust_index());
        s.dust1_fraction = finite_clamp(s.dust1_fraction, 0.0, 2.5, default_dust1_fraction());
        s.fagn = finite_clamp(s.fagn, 0.0, 2.0, default_fagn());
        s.agn_tau = finite_clamp(s.agn_tau, 5.0, 150.0, default_agn_tau());
        s.gas_logu = finite_clamp(s.gas_logu, -4.0, -1.0, default_gas_logu());
        s.gas_logz = finite_clamp(s.gas_logz, -2.0, 0.5, default_gas_logz());
        s.mock_snr = finite_clamp(s.mock_snr, 3.0, 200.0, default_mock_snr());
        // Validate first, then cap, so invalid leading points cannot push valid ones out.
        // Flux may have any sign: non-detections and forced photometry are real data.
        s.observed_photometry.retain(|pt| {
            pt.flux_ujy.is_finite()
                && pt.flux_err_ujy.is_finite()
                && pt.flux_err_ujy > 0.0
                && !pt.filter_id.trim().is_empty()
                && pt.filter_id.len() <= 64
        });
        s.observed_photometry.truncate(MAX_OBSERVED_PHOTOMETRY_POINTS);
        s
    }

    /// Why the supplied `observed_photometry` cannot be fitted as given, if at all.
    /// Without this check bad points and unknown filters would be dropped silently and
    /// the "posterior" would quietly fall back to the prior.
    pub fn observed_photometry_error(&self) -> Option<String> {
        let n = self.observed_photometry.len();
        if n > MAX_OBSERVED_PHOTOMETRY_POINTS {
            return Some(format!(
                "observed_photometry has {n} points; at most {MAX_OBSERVED_PHOTOMETRY_POINTS} are accepted"
            ));
        }
        let valid = self.sanitized().observed_photometry;
        if valid.len() < n {
            return Some(format!(
                "{} observed_photometry point(s) invalid: flux_ujy and flux_err_ujy must be finite, flux_err_ujy > 0, filter_id non-empty (max 64 chars)",
                n - valid.len()
            ));
        }
        let mut seen: Vec<String> = Vec::with_capacity(valid.len());
        let mut dup: Vec<&str> = Vec::new();
        for p in &valid {
            let id = p.filter_id.to_ascii_lowercase();
            if seen.contains(&id) {
                dup.push(p.filter_id.as_str());
            } else {
                seen.push(id);
            }
        }
        if !dup.is_empty() {
            // The fit uses one point per band; a repeat would be dropped silently.
            return Some(format!("duplicate filter_id(s): {}; give one point per band", dup.join(", ")));
        }
        let unknown: Vec<&str> = valid
            .iter()
            .map(|p| p.filter_id.as_str())
            .filter(|id| !PROSPECTOR_FILTERS.iter().any(|f| f.id.eq_ignore_ascii_case(id)))
            .collect();
        if unknown.is_empty() {
            return None;
        }
        let supported: Vec<&str> = PROSPECTOR_FILTERS.iter().map(|f| f.id).collect();
        Some(format!(
            "unsupported filter_id(s): {}; supported: {}",
            unknown.join(", "),
            supported.join(", ")
        ))
    }
}

/// One wavelength sample on the SED grid.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorSedPoint {
    pub rest_wave_um: f64,
    pub obs_wave_um: f64,
    /// Total observed-frame flux density F_nu [microJy].
    pub total_flux_ujy: f64,
    /// Stellar-only attenuated flux density [microJy].
    pub stellar_flux_ujy: f64,
    /// Intrinsic (unattenuated) stellar flux density [microJy].
    pub intrinsic_flux_ujy: f64,
    /// Nebular emission flux density [microJy].
    pub nebular_flux_ujy: f64,
    /// Dust IR re-emission flux density [microJy].
    pub dust_ir_flux_ujy: f64,
    /// AGN torus flux density [microJy].
    pub agn_flux_ujy: f64,
}

fn default_is_observed() -> bool {
    true
}

/// Synthetic broadband photometry measurement in a standard filter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorPhotometryBand {
    pub filter_id: String,
    pub survey: String,
    pub band_name: String,
    pub lambda_eff_um: f64,
    pub width_um: f64,
    pub model_flux_ujy: f64,
    pub model_ab_mag: f64,
    pub obs_flux_ujy: f64,
    pub obs_err_ujy: f64,
    /// Standardized residual (obs - model) / sigma.
    pub residual_sigma: f64,
    /// Whether this band has an observed (or mock-mode) measurement included in the likelihood.
    #[serde(default = "default_is_observed")]
    pub is_observed: bool,
}

/// One bin of the reconstructed Star Formation History.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorSfhBin {
    pub lookback_start_gyr: f64,
    pub lookback_end_gyr: f64,
    pub lookback_mid_gyr: f64,
    pub sfr_msun_yr: f64,
    pub mass_formed_msun: f64,
    pub mass_fraction: f64,
}

/// Laplace/MCMC marginal posterior summary for a single free parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorPosteriorParam {
    pub name: String,
    pub label: String,
    pub unit: String,
    pub best_fit: f64,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
    pub sigma: f64,
}

/// Derived physical quantities of the galaxy SED.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorDerivedProperties {
    pub redshift: f64,
    pub age_universe_gyr: f64,
    pub luminosity_distance_mpc: f64,
    pub log_mass_msun: f64,
    pub sfr_100myr_msun_yr: f64,
    pub log_ssfr_yr_inv: f64,
    pub mass_weighted_age_gyr: f64,
    pub av_mag: f64,
    pub l_bol_lsun: f64,
    pub l_ir_lsun: f64,
    pub l_agn_lsun: f64,
    pub halpha_flux_cgs: f64,
    pub oiii5007_flux_cgs: f64,
    pub chi2: f64,
    pub reduced_chi2: f64,
    pub n_bands: usize,
}

/// Local external-engine bridge detection status for Dual-Engine Prospector mode.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorBridgeStatus {
    pub toolkit_id: String,
    pub native_engine: String,
    pub external_available: bool,
    pub python_executable: Option<String>,
    pub prospect_version: Option<String>,
    pub fsps_available: bool,
    pub dynesty_available: bool,
    pub active_mode: String,
    pub install_hint: String,
}

/// Detect whether local Python `prospect`, `fsps`, and `dynesty` packages are available.
///
/// Uses a fixed, non-user-controlled Python probe command with a 3 s timeout, bounded stdout,
/// stdout redirection during imports, and a 60 s TTL cache so repeated status checks are
/// Probe whether local external Prospector (`prospect`, `fsps`, `dynesty`) packages are
/// available using an optional preferred Python interpreter (e.g. managed `sed` uv env),
/// `CGS_PYTHON`, `CGS_PYTHON_ENV`, `VIRTUAL_ENV`, `CONDA_PREFIX`, or `PATH`.
///
/// Never leaks raw host paths and caches with a 60 s TTL keyed by interpreter configuration.
pub fn detect_prospector_bridge_with_python(
    preferred_python: Option<&str>,
) -> ProspectorBridgeStatus {
    const PROBE_CACHE_TTL: std::time::Duration = std::time::Duration::from_secs(60);
    const PROBE_TIMEOUT: std::time::Duration = std::time::Duration::from_secs(3);
    type CacheEntry = (String, std::time::Instant, ProspectorBridgeStatus);
    static CACHE: OnceLock<std::sync::Mutex<Option<CacheEntry>>> = OnceLock::new();

    let cache_key = crate::subprocess_probe::python_env_cache_key(preferred_python);
    let lock = CACHE.get_or_init(|| std::sync::Mutex::new(None));
    if let Ok(guard) = lock.lock() {
        if let Some((ref cached_key, ts, ref cached)) = *guard {
            if *cached_key == cache_key && ts.elapsed() < PROBE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let probe_script = "import importlib.util as u, json, sys\n\
_out = sys.stdout\n\
sys.stdout = sys.stderr\n\
out = {'prospect': None, 'fsps': u.find_spec('fsps') is not None, 'dynesty': u.find_spec('dynesty') is not None}\n\
if u.find_spec('prospect') is not None:\n\
    try:\n\
        import prospect\n\
        out['prospect'] = str(getattr(prospect, '__version__', 'installed'))\n\
    except Exception:\n\
        out['prospect'] = 'installed'\n\
_out.write(json.dumps(out) + '\\n')\n\
_out.flush()\n";

    let mut python_executable = None;
    let mut prospect_version = None;
    let mut fsps_available = false;
    let mut dynesty_available = false;

    for (exe, isolate) in crate::subprocess_probe::resolve_python_candidates(preferred_python) {
        let mut cmd = Command::new(&exe);
        crate::subprocess_probe::apply_isolated_python_env(&mut cmd, isolate);
        cmd.args(["-c", probe_script]);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            0,
        ) {
            if output.status.success() {
                python_executable = Some(crate::subprocess_probe::sanitized_exe_label(&exe));
                if let Ok(stdout) = std::str::from_utf8(&output.stdout) {
                    if let Ok(v) = serde_json::from_str::<serde_json::Value>(stdout.trim()) {
                        prospect_version = v
                            .get("prospect")
                            .and_then(|x| x.as_str())
                            .map(ToString::to_string);
                        fsps_available =
                            v.get("fsps").and_then(|x| x.as_bool()).unwrap_or(false);
                        dynesty_available =
                            v.get("dynesty").and_then(|x| x.as_bool()).unwrap_or(false);
                    }
                }
                break;
            }
        }
    }

    let external_available =
        prospect_version.is_some() && fsps_available && dynesty_available;
    let active_mode = if external_available {
        "dual_engine_local_bridge_ready".to_string()
    } else {
        "native_rust_fsps_engine".to_string()
    };

    let status = ProspectorBridgeStatus {
        toolkit_id: "prospector".to_string(),
        native_engine: "cgs-core::prospector_toolkit".to_string(),
        external_available,
        python_executable,
        prospect_version,
        fsps_available,
        dynesty_available,
        active_mode,
        // The exported script uses the 1.x fit_model API; v2 (GitHub main) changed it.
        // PyPI names: python-fsps ships as `fsps`, and `sedpy` on PyPI is an unrelated tool.
        // Prospector 1.4.1's run_dynesty_sampler crashes on dynesty 3.x (delta_logz is None).
        install_hint: "pip install 'astro-prospector<2' fsps 'dynesty<3' astro-sedpy".to_string(),
    };

    if let Ok(mut guard) = lock.lock() {
        *guard = Some((cache_key, std::time::Instant::now(), status.clone()));
    }
    status
}

/// instantaneous, deadlock-free, and SSRF-free.
pub fn detect_prospector_bridge() -> ProspectorBridgeStatus {
    detect_prospector_bridge_with_python(None)
}

/// Complete Prospector Dual-Engine response returned by `POST /api/toolkits/prospector/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProspectorRunResponse {
    pub toolkit_id: String,
    pub engine_mode: String,
    pub sfh_model: ProspectorSfhModel,
    pub config: ProspectorRunRequest,
    pub derived: ProspectorDerivedProperties,
    pub sed: Vec<ProspectorSedPoint>,
    pub photometry: Vec<ProspectorPhotometryBand>,
    pub sfh_bins: Vec<ProspectorSfhBin>,
    pub posterior: Vec<ProspectorPosteriorParam>,
    pub run_prospector_py: String,
    pub bibtex: String,
}

// ---------------------------------------------------------------------------
// Filter Definitions (GALEX, SDSS, 2MASS, JWST NIRCam + MIRI)
// ---------------------------------------------------------------------------

struct FilterDef {
    id: &'static str,
    survey: &'static str,
    band: &'static str,
    lambda_eff_um: f64,
    width_um: f64,
}

#[allow(clippy::approx_constant)] // JWST NIRCam F150W bandpass width is 0.318 um
const PROSPECTOR_FILTERS: &[FilterDef] = &[
    FilterDef { id: "galex_FUV", survey: "GALEX", band: "FUV", lambda_eff_um: 0.153, width_um: 0.025 },
    FilterDef { id: "galex_NUV", survey: "GALEX", band: "NUV", lambda_eff_um: 0.231, width_um: 0.075 },
    FilterDef { id: "sdss_u0", survey: "SDSS", band: "u", lambda_eff_um: 0.355, width_um: 0.056 },
    FilterDef { id: "sdss_g0", survey: "SDSS", band: "g", lambda_eff_um: 0.477, width_um: 0.138 },
    FilterDef { id: "sdss_r0", survey: "SDSS", band: "r", lambda_eff_um: 0.623, width_um: 0.137 },
    FilterDef { id: "sdss_i0", survey: "SDSS", band: "i", lambda_eff_um: 0.762, width_um: 0.153 },
    FilterDef { id: "sdss_z0", survey: "SDSS", band: "z", lambda_eff_um: 0.913, width_um: 0.137 },
    FilterDef { id: "twomass_J", survey: "2MASS", band: "J", lambda_eff_um: 1.235, width_um: 0.162 },
    FilterDef { id: "twomass_H", survey: "2MASS", band: "H", lambda_eff_um: 1.662, width_um: 0.251 },
    FilterDef { id: "twomass_Ks", survey: "2MASS", band: "Ks", lambda_eff_um: 2.159, width_um: 0.262 },
    FilterDef { id: "jwst_f090w", survey: "JWST NIRCam", band: "F090W", lambda_eff_um: 0.902, width_um: 0.194 },
    FilterDef { id: "jwst_f150w", survey: "JWST NIRCam", band: "F150W", lambda_eff_um: 1.501, width_um: 0.318 },
    FilterDef { id: "jwst_f200w", survey: "JWST NIRCam", band: "F200W", lambda_eff_um: 1.989, width_um: 0.457 },
    FilterDef { id: "jwst_f277w", survey: "JWST NIRCam", band: "F277W", lambda_eff_um: 2.762, width_um: 0.683 },
    FilterDef { id: "jwst_f356w", survey: "JWST NIRCam", band: "F356W", lambda_eff_um: 3.568, width_um: 0.781 },
    FilterDef { id: "jwst_f444w", survey: "JWST NIRCam", band: "F444W", lambda_eff_um: 4.408, width_um: 1.024 },
    FilterDef { id: "jwst_f770w", survey: "JWST MIRI", band: "F770W", lambda_eff_um: 7.700, width_um: 1.950 },
    FilterDef { id: "jwst_f1500w", survey: "JWST MIRI", band: "F1500W", lambda_eff_um: 15.000, width_um: 2.920 },
];

// ---------------------------------------------------------------------------
// Physics Kernels: SFH, FSPS SSP, Kriek & Conroy Dust, AGN Torus, Nebular
// ---------------------------------------------------------------------------

/// Lookback-time edges [Gyr] of the 5 continuity SFH bins at the request redshift,
/// following Leja et al. (2019) / `prospect.models.templates.adjust_continuity_agebins`:
/// 0-30 Myr, 30-100 Myr, log-spaced bins up to 0.85 t_univ, and a final bin [0.85, 1.0] t_univ.
/// Shared by the native engine and the exported `run_prospector.py` `agebins`.
fn continuity_edges_gyr(redshift: f64) -> [f64; 6] {
    let t_univ = prospector_age_of_universe_gyr(redshift);
    let e4 = 0.85 * t_univ;
    let e2 = (0.10_f64).min(e4 * 0.70);
    let e1 = (0.03_f64).min(e2 * 0.50);
    let e3 = (e2 * e4).sqrt();
    [0.0, e1, e2, e3, e4, t_univ]
}

/// Birth-cloud lifetime [Gyr] below which young stars experience additional birth-cloud dust.
const BIRTH_CLOUD_AGE_GYR: f64 = 0.015;

/// Build the 5-bin continuity SFH (Leja+19) or 7-bin quadrature of delayed-tau SFH
/// (with an explicit `[0, 15 Myr]` young bin for birth-cloud dust).
pub fn compute_sfh_bins(req: &ProspectorRunRequest) -> Vec<ProspectorSfhBin> {
    let t_univ = prospector_age_of_universe_gyr(req.redshift);
    let total_mass = 10.0_f64.powf(req.log_mass);

    match req.sfh_model {
        ProspectorSfhModel::ContinuityLeja19 => {
            let edges = continuity_edges_gyr(req.redshift);

            // Relative SFR in each bin from logsfr_ratios[i] = log10(SFR_i / SFR_{i+1})
            let mut rel_sfr = [1.0_f64; 5];
            for i in 0..4 {
                rel_sfr[i + 1] = rel_sfr[i] / 10.0_f64.powf(req.logsfr_ratios[i]);
            }

            let mut raw_masses = [0.0_f64; 5];
            let mut sum_m = 0.0;
            for i in 0..5 {
                let dt_yr = (edges[i + 1] - edges[i]).max(1e-4) * 1.0e9;
                raw_masses[i] = rel_sfr[i] * dt_yr;
                sum_m += raw_masses[i];
            }
            let scale = if sum_m > 0.0 { total_mass / sum_m } else { 0.0 };

            (0..5)
                .map(|i| {
                    let t0 = edges[i];
                    let t1 = edges[i + 1];
                    let dt_yr = (t1 - t0).max(1e-4) * 1.0e9;
                    let m = raw_masses[i] * scale;
                    ProspectorSfhBin {
                        lookback_start_gyr: t0,
                        lookback_end_gyr: t1,
                        lookback_mid_gyr: 0.5 * (t0 + t1),
                        sfr_msun_yr: m / dt_yr,
                        mass_formed_msun: m,
                        mass_fraction: if total_mass > 0.0 { m / total_mass } else { 0.0 },
                    }
                })
                .collect()
        }
        ProspectorSfhModel::DelayedTau => {
            let tage = req.tage_gyr.clamp(0.05, t_univ);
            let inv_tau = 1.0 / req.tau_gyr.max(0.05);
            // Explicit [0, 15 Myr] young bin so birth-cloud dust always applies even when tage >> 1 Gyr,
            // followed by 6 quadratically spaced bins covering [15 Myr, tage].
            let n_bins = 7usize;
            let mut edges = [0.0_f64; 8];
            edges[0] = 0.0;
            edges[1] = BIRTH_CLOUD_AGE_GYR.min(tage * 0.5);
            let older_span = (tage - edges[1]).max(1e-4);
            for i in 1..=6 {
                let frac = (i as f64) / 6.0;
                edges[i + 1] = edges[1] + older_span * (frac * frac);
            }
            edges[n_bins] = tage;

            // Exact analytic integral of delayed-tau SFR(t_c) ~ (t_c/tau) * exp(-t_c/tau)
            // over each lookback bin [t0, t1], i.e. cosmic time [tage - t1, tage - t0].
            let mut raw_masses = [0.0_f64; 7];
            let mut sum_m = 0.0;
            for i in 0..n_bins {
                let x0 = (tage - edges[i + 1]).max(0.0) * inv_tau;
                let x1 = (tage - edges[i]).max(0.0) * inv_tau;
                let dx = (x1 - x0).max(0.0);
                // Numerically stable form of (1 + x0)*exp(-x0) - (1 + x1)*exp(-x1)
                let m = ((-x0).exp() * (-(1.0 + x0) * (-dx).exp_m1() - dx * (-dx).exp())).max(0.0);
                raw_masses[i] = m;
                sum_m += m;
            }
            let scale = if sum_m > 0.0 { total_mass / sum_m } else { 0.0 };
            let inv_total_mass = if total_mass > 0.0 {
                1.0 / total_mass
            } else {
                0.0
            };
            (0..n_bins)
                .map(|i| {
                    let t0 = edges[i];
                    let t1 = edges[i + 1];
                    let dt_yr = (t1 - t0).max(1e-4) * 1.0e9;
                    let m = raw_masses[i] * scale;
                    ProspectorSfhBin {
                        lookback_start_gyr: t0,
                        lookback_end_gyr: t1,
                        lookback_mid_gyr: 0.5 * (t0 + t1),
                        sfr_msun_yr: m / dt_yr,
                        mass_formed_msun: m,
                        mass_fraction: m * inv_total_mass,
                    }
                })
                .collect()
        }
    }
}

/// Kriek & Conroy (2013) dust attenuation optical depth tau(lambda_um) for given `dust2` and `dust_index`.
pub fn kriek_conroy_tau(wave_um: f64, dust2: f64, dust_index: f64) -> f64 {
    if dust2 <= 0.0 {
        return 0.0;
    }
    let lam = wave_um.clamp(0.0912, 30.0);
    // Calzetti (2000) k(lambda)
    let k_cal = if lam < 0.63 {
        let inv = 1.0 / lam;
        2.659 * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv) + 4.05
    } else if lam <= 2.20 {
        2.659 * (-1.857 + 1.040 / lam) + 4.05
    } else {
        // Smooth power-law continuation into MIR (lambda^-1.7)
        let k_22 = 2.659 * (-1.857 + 1.040 / 2.20) + 4.05;
        k_22 * (lam / 2.20).powf(-1.7)
    }
    .max(0.0);

    // 2175 A UV bump (Kriek & Conroy 2013 eq. 3)
    let eb = (0.85 - 1.9 * dust_index).max(0.0);
    let lam0 = 0.2175;
    let dlam = 0.035;
    let bump = if lam < 0.6 {
        let num = eb * (lam * dlam).powi(2);
        let den = (lam * lam - lam0 * lam0).powi(2) + (lam * dlam).powi(2);
        num / den.max(1e-12)
    } else {
        0.0
    };

    let tilt = (lam / 0.55).powf(dust_index);
    (dust2 / 4.05) * (k_cal + bump) * tilt
}

/// Normalized Planck function B_nu(lambda_um, T_K) in arbitrary units.
fn planck_f_nu(wave_um: f64, temp_k: f64) -> f64 {
    let nu = C_CGS / (wave_um * 1.0e-4);
    let x = (H_PLANCK_CGS * nu) / (K_BOLTZ_CGS * temp_k.max(10.0));
    if x > 500.0 {
        return 0.0;
    }
    let exp_m1 = x.exp_m1();
    if exp_m1 <= 0.0 {
        return 0.0;
    }
    (2.0 * H_PLANCK_CGS * nu * nu * nu / (C_CGS * C_CGS)) / exp_m1
}

/// FSPS-calibrated SSP specific luminosity L_nu(wave_um) [erg s^-1 Hz^-1 M_sun^-1]
/// for a stellar population of age `age_gyr` and metallicity `logzsol`.
#[cfg(test)]
fn fsps_ssp_l_nu_per_msun(wave_um: f64, age_gyr: f64, logzsol: f64) -> f64 {
    let age = age_gyr.clamp(0.002, 13.8);
    let log_age = age.log10(); // -2.7 to +1.14
    let z_shift = logzsol.clamp(-2.0, 0.3);

    // Three-component stellar atmosphere mixture (O/B hot, A/F intermediate, G/K/M cool giants)
    let t_hot = (34_000.0 * 10.0_f64.powf(-0.12 * z_shift)).clamp(18_000.0, 48_000.0);
    let t_mid = (9_600.0 * 10.0_f64.powf(-0.10 * z_shift)).clamp(6_500.0, 13_000.0);
    let t_old = (4_400.0 * 10.0_f64.powf(-0.08 * z_shift)).clamp(3_200.0, 5_600.0);

    // Age-dependent component weights calibrated to Chabrier IMF FSPS bolometric light
    let w_hot = (-age / 0.012).exp();
    let w_mid = 0.35 * (-(log_age + 0.85).powi(2) / 0.65).exp();
    let w_old = 0.14 * (1.0 - 0.75 * (-age / 0.35).exp());

    // Normalize each Planck spectrum at its Wien peak so weights control L_bol cleanly
    let norm_hot = planck_f_nu(2898.0 / t_hot, t_hot).max(1e-30);
    let norm_mid = planck_f_nu(2898.0 / t_mid, t_mid).max(1e-30);
    let norm_old = planck_f_nu(2898.0 / t_old, t_old).max(1e-30);

    let f_hot = planck_f_nu(wave_um, t_hot) / norm_hot;
    let f_mid = planck_f_nu(wave_um, t_mid) / norm_mid;
    let f_old = planck_f_nu(wave_um, t_old) / norm_old;

    // FSPS bolometric M/L scaling: L/M ~ (age / 0.01 Gyr)^-0.78
    let l_per_m_scale = 1.65e19 * (age / 0.05).powf(-0.78) * 10.0_f64.powf(-0.14 * z_shift);
    let mut l_nu = l_per_m_scale * (1.8 * w_hot * f_hot + 1.1 * w_mid * f_mid + 0.9 * w_old * f_old);

    // Lyman break at 912 A (0.0912 um)
    if wave_um < 0.0912 {
        l_nu *= 1.0e-3;
    }

    // Balmer / 4000 A break strength increases smoothly with age & metallicity
    if wave_um < 0.400 {
        let break_depth = (0.18 + 0.52 * ((log_age + 1.5) / 2.6).clamp(0.0, 1.0)
            + 0.10 * (z_shift + 0.5).clamp(0.0, 1.0))
        .clamp(0.10, 0.80);
        let smooth_step = 1.0 / (1.0 + ((wave_um - 0.392) / 0.012).exp());
        l_nu *= 1.0 - break_depth * smooth_step;
    }

    // UV metal line blanketing for older, metal-rich populations
    if wave_um < 0.320 {
        let blanketing = (0.15 * (z_shift + 1.5).max(0.0) * (0.320 - wave_um) / 0.20).min(0.70);
        l_nu *= 1.0 - blanketing;
    }

    l_nu.max(1e-30)
}

/// Precomputed `agn_tau`-dependent coefficients for `nenkova_agn_torus_shape`,
/// hoisting the 3 constant Planck peak normalizations and optical-depth weights out of wavelength loops.
struct NenkovaAgnContext {
    inv_norm_hot: f64,
    inv_norm_warm: f64,
    inv_norm_cool: f64,
    w_hot: f64,
    w_warm: f64,
    w_cool: f64,
    sil_tau: f64,
}

impl NenkovaAgnContext {
    fn new(agn_tau: f64) -> Self {
        static NORMS: OnceLock<(f64, f64, f64)> = OnceLock::new();
        let &(inv_norm_hot, inv_norm_warm, inv_norm_cool) = NORMS.get_or_init(|| {
            (
                1.0 / planck_f_nu(2.5, 1150.0).max(1e-30),
                1.0 / planck_f_nu(10.0, 290.0).max(1e-30),
                1.0 / planck_f_nu(25.0, 115.0).max(1e-30),
            )
        });
        let tau_norm = (agn_tau / 40.0).clamp(0.1, 4.0);
        Self {
            inv_norm_hot,
            inv_norm_warm,
            inv_norm_cool,
            w_hot: 0.22 / (1.0 + 0.5 * tau_norm),
            w_warm: 0.85,
            w_cool: 0.55 * (0.6 + 0.4 * tau_norm),
            sil_tau: 0.35 * (tau_norm - 0.45),
        }
    }

    #[inline]
    fn eval(&self, wave_um: f64) -> f64 {
        let p_hot = planck_f_nu(wave_um, 1150.0) * self.inv_norm_hot;
        let p_warm = planck_f_nu(wave_um, 290.0) * self.inv_norm_warm;
        let p_cool = planck_f_nu(wave_um, 115.0) * self.inv_norm_cool;
        let mut shape = self.w_hot * p_hot + self.w_warm * p_warm + self.w_cool * p_cool;
        let d_sil = (wave_um - 9.7) * (1.0 / 1.45);
        let sil_prof = (-0.5 * d_sil * d_sil).exp();
        shape *= (-self.sil_tau * sil_prof).exp();
        shape.max(0.0)
    }
}

/// Draine & Li (2007) inspired dust IR + PAH re-emission template (unnormalized L_nu).
fn dust_ir_pah_shape(wave_um: f64) -> f64 {
    if wave_um < 2.2 {
        return 0.0;
    }
    static IR_NORMS: OnceLock<(f64, f64)> = OnceLock::new();
    let &(inv_warm, inv_cold) = IR_NORMS.get_or_init(|| {
        (
            0.14 / planck_f_nu(16.0, 180.0).max(1e-30),
            0.85 / planck_f_nu(90.0, 32.0).max(1e-30),
        )
    });
    let warm = planck_f_nu(wave_um, 180.0) * inv_warm;
    let cold = planck_f_nu(wave_um, 32.0) * inv_cold;
    // PAH features at 3.3, 6.2, 7.7, 8.6, 11.3, 12.7 um (precomputed 1/sigma)
    const PAH_LINES: [(f64, f64, f64); 6] = [
        (3.29, 1.0 / 0.09, 0.18),
        (6.22, 1.0 / 0.18, 0.45),
        (7.70, 1.0 / 0.35, 0.85),
        (8.61, 1.0 / 0.22, 0.42),
        (11.26, 1.0 / 0.25, 0.55),
        (12.68, 1.0 / 0.30, 0.30),
    ];
    let mut pah = 0.0;
    for &(lam0, inv_sig, amp) in &PAH_LINES {
        let d = (wave_um - lam0) * inv_sig;
        pah += amp * (-0.5 * d * d).exp();
    }
    (warm + cold + 0.22 * pah).max(0.0)
}

/// Build rest-frame wavelength grid [0.02 um .. 28.0 um] with extra resolution around
/// the Lyman limit, optical emission lines, and 4000 A break.
fn build_rest_wavelength_grid() -> Vec<f64> {
    let mut grid = Vec::with_capacity(320);
    let n_log = 260usize;
    let log_min = 0.02_f64.ln();
    let log_max = 28.0_f64.ln();
    for i in 0..n_log {
        let f = i as f64 / (n_log - 1) as f64;
        grid.push((log_min + f * (log_max - log_min)).exp());
    }
    // Add dense sampling around the Lyman limit and major nebular lines so lines are resolved cleanly
    for &offset in &[-0.0025, -0.0010, 0.0, 0.0010, 0.0025] {
        grid.push(0.0912 + offset);
    }
    const LINE_SIGMA_OFFSETS: [f64; 11] = [
        -5.0, -3.5, -2.5, -1.5, -0.75, 0.0, 0.75, 1.5, 2.5, 3.5, 5.0,
    ];
    for &lam0 in &NEB_LINE_WAVELENGTHS_UM {
        let sigma_lam = lam0 * 0.0022;
        for &m in &LINE_SIGMA_OFFSETS {
            grid.push(lam0 + m * sigma_lam);
        }
    }
    grid.sort_by(|a, b| a.total_cmp(b));
    grid.dedup_by(|a, b| (*a - *b).abs() < 1e-6);
    grid
}

/// Fixed rest-frame nebular emission line wavelengths [um]:
/// Ly-alpha, [O II] 3727, H-gamma, H-beta, [O III] 4959, [O III] 5007,
/// H-alpha, [N II] 6584, [S II] 6717, [S II] 6731, Pa-alpha.
const NEB_LINE_WAVELENGTHS_UM: [f64; 11] = [
    0.1216, 0.3727, 0.4340, 0.4861, 0.4959, 0.5007, 0.6563, 0.6584, 0.6717, 0.6731, 1.8751,
];

/// FSPS default birth-cloud dust attenuation power-law slope (`dust1_index`).
const FSPS_DUST1_INDEX: f64 = -1.0;

/// Compute intrinsic nebular emission line luminosities relative to H-alpha for the 11 lines
/// in `NEB_LINE_WAVELENGTHS_UM`:
/// - Ly-alpha / H-alpha = 8.11 (Case B recombination at T_e = 10^4 K: Ly-a/H-beta = 23.2,
///   H-alpha/H-beta = 2.86; Osterbrock & Ferland 2006).
/// - [S II] 6717 / H-alpha = 0.22 and [S II] 6731 / H-alpha = 0.167 (low-density doublet
///   ratio I(6717)/I(6731) = 1.32 at n_e = 100 cm^-3; Osterbrock & Ferland 2006).
fn nebular_line_ratios_rel_ha(gas_logu: f64, gas_logz: f64) -> [f64; 11] {
    let logu_term = ((gas_logu + 2.5) * 0.55).clamp(-1.0, 1.0);
    let z_term = (-(gas_logz + 0.3).powi(2) / 0.65).exp();
    let oiii_over_hb =
        (3.8 * 10.0_f64.powf(0.45 * logu_term) * (0.35 + 0.65 * z_term)).clamp(0.2, 9.0);
    let nii_over_ha =
        (0.32 * 10.0_f64.powf(0.65 * gas_logz - 0.25 * logu_term)).clamp(0.02, 0.85);
    let oii_over_hb =
        (2.1 * 10.0_f64.powf(-0.35 * logu_term) * (0.4 + 0.6 * z_term)).clamp(0.3, 5.0);

    [
        8.11,
        oii_over_hb / 2.86,
        0.47 / 2.86,
        1.00 / 2.86,
        (oiii_over_hb / 3.0) / 2.86,
        oiii_over_hb / 2.86,
        1.00,
        nii_over_ha,
        0.22,
        0.22 / 1.32,
        0.118,
    ]
}

/// Universal static wavelength grid, frequency step grid, Kriek & Conroy dust basis,
/// precomputed Planck/UV-blanketing grid factors, sparse nebular line kernels, and Draine & Li IR template cache.
struct StaticSedGrid {
    wave_rest: Vec<f64>,
    dnu_rest: Vec<f64>,
    hnu_over_kb: Vec<f64>,
    two_hnu3_over_c2: Vec<f64>,
    lyman_factor: Vec<f64>,
    blanket_ramp: Vec<f64>,
    ir_shape: Vec<f64>,
    ir_shape_norm: f64,
    k_cal: Vec<f64>,
    bump_shape: Vec<f64>,
    ln_lam_over_055: Vec<f64>,
    tau_bc_unit: Vec<f64>,
    smooth_step_4000: Vec<f64>,
    neb_line_kernels: Vec<Vec<(usize, f64)>>,
    /// Precomputed `(k_cal, bump_shape, ln(lam / 0.55))` for the 11 fixed nebular emission lines.
    neb_line_dust_basis: [(f64, f64, f64); 11],
}

#[inline]
fn kriek_conroy_dust_basis(wave_um: f64) -> (f64, f64, f64) {
    let lam = wave_um.clamp(0.0912, 30.0);
    let k_22 = 2.659 * (-1.857 + 1.040 / 2.20) + 4.05;
    let kc = if lam < 0.63 {
        let inv = 1.0 / lam;
        2.659 * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv) + 4.05
    } else if lam <= 2.20 {
        2.659 * (-1.857 + 1.040 / lam) + 4.05
    } else {
        k_22 * (lam / 2.20).powf(-1.7)
    }
    .max(0.0);
    let lam0 = 0.2175_f64;
    let dlam = 0.035_f64;
    let bs = if lam < 0.6 {
        let ld = lam * dlam;
        let ld2 = ld * ld;
        let dl = lam * lam - lam0 * lam0;
        let den = dl * dl + ld2;
        ld2 / den.max(1e-12)
    } else {
        0.0
    };
    (kc, bs, (lam / 0.55).ln())
}

static STATIC_SED_GRID: OnceLock<StaticSedGrid> = OnceLock::new();

fn static_sed_grid() -> &'static StaticSedGrid {
    STATIC_SED_GRID.get_or_init(|| {
        let wave_rest = build_rest_wavelength_grid();
        let n = wave_rest.len();
        let mut dnu_rest = Vec::with_capacity(n.saturating_sub(1));
        for j in 0..n.saturating_sub(1) {
            let nu1 = C_CGS / (wave_rest[j] * 1.0e-4);
            let nu2 = C_CGS / (wave_rest[j + 1] * 1.0e-4);
            dnu_rest.push((nu1 - nu2).abs());
        }
        let ir_shape: Vec<f64> = wave_rest.iter().map(|&lam| dust_ir_pah_shape(lam)).collect();

        // Precompute static Kriek & Conroy (2013) dust basis, Planck factors, and 4000A smooth step per wavelength
        let mut hnu_over_kb = Vec::with_capacity(n);
        let mut two_hnu3_over_c2 = Vec::with_capacity(n);
        let mut lyman_factor = Vec::with_capacity(n);
        let mut blanket_ramp = Vec::with_capacity(n);
        let mut k_cal = Vec::with_capacity(n);
        let mut bump_shape = Vec::with_capacity(n);
        let mut ln_lam_over_055 = Vec::with_capacity(n);
        let mut tau_bc_unit = Vec::with_capacity(n);
        let mut smooth_step_4000 = Vec::with_capacity(n);

        for &wave_um in &wave_rest {
            let nu = C_CGS / (wave_um * 1.0e-4);
            hnu_over_kb.push((H_PLANCK_CGS * nu) / K_BOLTZ_CGS);
            two_hnu3_over_c2.push(2.0 * H_PLANCK_CGS * nu * nu * nu / (C_CGS * C_CGS));
            lyman_factor.push(if wave_um < 0.0912 { 1.0e-3 } else { 1.0 });
            blanket_ramp.push(if wave_um < 0.320 {
                0.15 * (0.320 - wave_um) / 0.20
            } else {
                0.0
            });
            let (kc, bs, ln_l) = kriek_conroy_dust_basis(wave_um);
            // FSPS birth-cloud attenuation: pure power law (lambda / 0.55 um)^dust1_index
            // with dust1_index = -1.0 (no Calzetti curve or 2175 A bump), matching exported FSPS.
            let t_bc = (FSPS_DUST1_INDEX * ln_l).exp();
            let ss = if wave_um < 0.400 {
                1.0 / (1.0 + ((wave_um - 0.392) / 0.012).exp())
            } else {
                0.0
            };
            k_cal.push(kc);
            bump_shape.push(bs);
            ln_lam_over_055.push(ln_l);
            tau_bc_unit.push(t_bc);
            smooth_step_4000.push(ss);
        }

        let mut neb_line_dust_basis = [(0.0_f64, 0.0_f64, 0.0_f64); 11];
        for (idx, &lam0_um) in NEB_LINE_WAVELENGTHS_UM.iter().enumerate() {
            neb_line_dust_basis[idx] = kriek_conroy_dust_basis(lam0_um);
        }

        // Precompute sparse Gaussian kernels for the 10 fixed nebular lines, normalized
        // to unit discrete trapezoidal integral on (wave_rest, dnu_rest) to conserve line flux.
        let neb_line_kernels: Vec<Vec<(usize, f64)>> = NEB_LINE_WAVELENGTHS_UM
            .iter()
            .map(|&lam0_um| {
                let sigma_lam_um = lam0_um * 0.0022;
                let nu0 = C_CGS / (lam0_um * 1.0e-4);
                let sigma_nu = nu0 * (sigma_lam_um / lam0_um);
                let norm = 1.0 / ((2.0 * PI).sqrt() * sigma_nu);
                let mut entries = Vec::new();
                for (j, &lam) in wave_rest.iter().enumerate() {
                    let d = (lam - lam0_um) / sigma_lam_um;
                    if d.abs() <= 5.0 {
                        entries.push((j, norm * (-0.5 * d * d).exp()));
                    }
                }
                let mut trapz = 0.0;
                for &(j, w) in &entries {
                    let dnu_left = if j > 0 { dnu_rest[j - 1] } else { 0.0 };
                    let dnu_right = if j + 1 < n { dnu_rest[j] } else { 0.0 };
                    trapz += w * 0.5 * (dnu_left + dnu_right);
                }
                if trapz > 0.0 {
                    let inv_trapz = 1.0 / trapz;
                    for (_, w) in &mut entries {
                        *w *= inv_trapz;
                    }
                }
                entries
            })
            .collect();

        // Integrate dust IR template normalization over full IR grid extending to 1000 um.
        let n_ir_quad = 240usize;
        let ln_ir_min = 0.5_f64.ln();
        let ln_ir_max = 1000.0_f64.ln();
        let mut ir_shape_norm = 0.0;
        let mut prev_lam = 0.5_f64;
        let mut prev_ir = dust_ir_pah_shape(prev_lam);
        for k in 1..n_ir_quad {
            let f = k as f64 / (n_ir_quad - 1) as f64;
            let lam = (ln_ir_min + f * (ln_ir_max - ln_ir_min)).exp();
            let cur_ir = dust_ir_pah_shape(lam);
            let nu1 = C_CGS / (prev_lam * 1.0e-4);
            let nu2 = C_CGS / (lam * 1.0e-4);
            let dnu = (nu1 - nu2).abs();
            ir_shape_norm += 0.5 * (prev_ir + cur_ir) * dnu;
            prev_lam = lam;
            prev_ir = cur_ir;
        }

        StaticSedGrid {
            wave_rest,
            dnu_rest,
            hnu_over_kb,
            two_hnu3_over_c2,
            lyman_factor,
            blanket_ramp,
            ir_shape,
            ir_shape_norm,
            k_cal,
            bump_shape,
            ln_lam_over_055,
            tau_bc_unit,
            smooth_step_4000,
            neb_line_kernels,
            neb_line_dust_basis,
        }
    })
}

/// Request-invariant forward SED cache shared across all Levenberg-Marquardt evaluations
/// (and across Rayon worker threads during Jacobian finite-differencing).
struct ForwardSedCache {
    grid: &'static StaticSedGrid,
    dl_cm: f64,
    lnu_to_ujy: f64,
    wave_obs: Vec<f64>,
    t_igm: Vec<f64>,
    agn_shape: Vec<f64>,
    agn_shape_norm: f64,
    base_sfh_bins: Vec<ProspectorSfhBin>,
    base_sfr_young_msun_yr: f64,
    base_log_mass: f64,
}

impl ForwardSedCache {
    fn new(req: &ProspectorRunRequest) -> Self {
        let grid = static_sed_grid();
        let dl_cm = prospector_luminosity_distance_mpc(req.redshift) * MPC_CM;
        let zp1 = 1.0 + req.redshift;
        let lnu_to_ujy = (zp1 / (4.0 * PI * dl_cm * dl_cm)) / (JY_TO_CGS * 1.0e-6);

        let agn_ctx = NenkovaAgnContext::new(req.agn_tau);
        let n = grid.wave_rest.len();
        let mut wave_obs = Vec::with_capacity(n);
        let mut t_igm = Vec::with_capacity(n);
        let mut agn_shape = Vec::with_capacity(n);
        for &lam_rest in &grid.wave_rest {
            let lam_obs = lam_rest * zp1;
            wave_obs.push(lam_obs);
            t_igm.push(crate::sed_fitter::madau1995_igm_transmission(
                lam_obs,
                req.redshift,
            ));
            agn_shape.push(agn_ctx.eval(lam_rest));
        }

        let n_ir_quad = 240usize;
        let ln_ir_min = 0.5_f64.ln();
        let ln_ir_max = 1000.0_f64.ln();
        let mut agn_shape_norm = 0.0;
        let prev_lam = 0.5_f64;
        let mut prev_agn = agn_ctx.eval(prev_lam);
        let inv_n_ir_m1 = 1.0 / ((n_ir_quad - 1) as f64);
        let ln_ir_span = ln_ir_max - ln_ir_min;
        let mut prev_nu = C_CGS / (prev_lam * 1.0e-4);
        for k in 1..n_ir_quad {
            let f = (k as f64) * inv_n_ir_m1;
            let lam = (ln_ir_min + f * ln_ir_span).exp();
            let cur_agn = agn_ctx.eval(lam);
            let cur_nu = C_CGS / (lam * 1.0e-4);
            let dnu = (prev_nu - cur_nu).abs();
            agn_shape_norm += 0.5 * (prev_agn + cur_agn) * dnu;
            prev_nu = cur_nu;
            prev_agn = cur_agn;
        }

        let base_sfh_bins = compute_sfh_bins(req);
        let mut base_sfr_young_msun_yr = 0.0;
        for bin in &base_sfh_bins {
            let overlap =
                (bin.lookback_end_gyr.min(0.015) - bin.lookback_start_gyr.min(0.015)).max(0.0);
            if overlap > 0.0 {
                base_sfr_young_msun_yr += bin.sfr_msun_yr * (overlap / 0.015);
            }
        }

        Self {
            grid,
            dl_cm,
            lnu_to_ujy,
            wave_obs,
            t_igm,
            agn_shape,
            agn_shape_norm,
            base_sfh_bins,
            base_sfr_young_msun_yr,
            base_log_mass: req.log_mass,
        }
    }
}

/// Reusable scratch buffers for zero-allocation forward SED evaluation inside LM optimization.
struct ForwardSedScratch {
    l_nu_int: Vec<f64>,
    l_nu_att: Vec<f64>,
    l_nu_neb: Vec<f64>,
    total_flux_ujy: Vec<f64>,
}

impl ForwardSedScratch {
    fn new(n: usize) -> Self {
        Self {
            l_nu_int: vec![0.0_f64; n],
            l_nu_att: vec![0.0_f64; n],
            l_nu_neb: vec![0.0_f64; n],
            total_flux_ujy: vec![0.0_f64; n],
        }
    }
}

#[derive(Clone, Copy)]
struct LmTheta {
    log_mass: f64,
    logzsol: f64,
    dust2: f64,
    dust_index: f64,
    fagn: f64,
}

/// Pre-summed SFH bin weights for the 3-component Planck SSP basis (young <= 15 Myr vs old > 15 Myr),
/// reducing Planck `exp()` calls per wavelength from `6 * N_bins` to `3` (~10x reduction).
struct PresummedSfhSsp {
    z_blanket: f64,
    inv_t_hot: f64,
    inv_t_mid: f64,
    inv_t_old: f64,
    inv_norm_hot: f64,
    inv_norm_mid: f64,
    inv_norm_old: f64,
    // Young (<= 0.015 Gyr) summed weights
    y_hot: f64,
    y_mid: f64,
    y_old: f64,
    y_hot_brk: f64,
    y_mid_brk: f64,
    y_old_brk: f64,
    // Old (> 0.015 Gyr) summed weights
    o_hot: f64,
    o_mid: f64,
    o_old: f64,
    o_hot_brk: f64,
    o_mid_brk: f64,
    o_old_brk: f64,
}

/// Sub-sample a constant-SFR lookback bin `[t0, t1]` [Gyr] in log age, splitting at
/// `BIRTH_CLOUD_AGE_GYR` so young stars (`<= 15 Myr`) and older stars (`> 15 Myr`) are
/// integrated accurately without midpoint bias across wide bins. Calls `emit(age_gyr, mass_frac, is_young)`
/// with `sum(mass_frac) == 1.0`.
fn integrate_sfh_bin_segments(t0: f64, t1: f64, mut emit: impl FnMut(f64, f64, bool)) {
    const MIN_SSP_AGE_GYR: f64 = 0.002;
    const N_LOG_SUB: usize = 16;

    let dt = (t1 - t0).max(1e-12);
    let ranges = [
        (t0, t1.min(BIRTH_CLOUD_AGE_GYR), true),
        (t0.max(BIRTH_CLOUD_AGE_GYR), t1, false),
    ];
    for (ra, rb, is_young) in ranges {
        if rb <= ra {
            continue;
        }
        if ra < MIN_SSP_AGE_GYR {
            let cap = rb.min(MIN_SSP_AGE_GYR);
            emit(MIN_SSP_AGE_GYR, (cap - ra) / dt, is_young);
        }
        let la = ra.max(MIN_SSP_AGE_GYR);
        let lb = rb;
        if lb <= la {
            continue;
        }
        let ln_a = la.ln();
        let ln_b = lb.ln();
        let step = (ln_b - ln_a) / (N_LOG_SUB as f64);
        let mut prev = la;
        for k in 1..=N_LOG_SUB {
            let next = if k == N_LOG_SUB {
                lb
            } else {
                (ln_a + (k as f64) * step).exp()
            };
            let age_mid = 0.5 * (prev + next);
            emit(age_mid, (next - prev) / dt, is_young);
            prev = next;
        }
    }
}

impl PresummedSfhSsp {
    fn new(bins: &[ProspectorSfhBin], mass_scale: f64, logzsol: f64) -> Self {
        let z_shift = logzsol.clamp(-2.0, 0.3);
        let t_hot = (34_000.0 * 10.0_f64.powf(-0.12 * z_shift)).clamp(18_000.0, 48_000.0);
        let t_mid = (9_600.0 * 10.0_f64.powf(-0.10 * z_shift)).clamp(6_500.0, 13_000.0);
        let t_old = (4_400.0 * 10.0_f64.powf(-0.08 * z_shift)).clamp(3_200.0, 5_600.0);
        let inv_norm_hot = 1.0 / planck_f_nu(2898.0 / t_hot, t_hot).max(1e-30);
        let inv_norm_mid = 1.0 / planck_f_nu(2898.0 / t_mid, t_mid).max(1e-30);
        let inv_norm_old = 1.0 / planck_f_nu(2898.0 / t_old, t_old).max(1e-30);
        let z_scale = 1.65e19 * 10.0_f64.powf(-0.14 * z_shift);
        let z_brk_term = 0.10 * (z_shift + 0.5).clamp(0.0, 1.0);

        let mut s = Self {
            z_blanket: (z_shift + 1.5).max(0.0),
            inv_t_hot: 1.0 / t_hot.max(10.0),
            inv_t_mid: 1.0 / t_mid.max(10.0),
            inv_t_old: 1.0 / t_old.max(10.0),
            inv_norm_hot,
            inv_norm_mid,
            inv_norm_old,
            y_hot: 0.0,
            y_mid: 0.0,
            y_old: 0.0,
            y_hot_brk: 0.0,
            y_mid_brk: 0.0,
            y_old_brk: 0.0,
            o_hot: 0.0,
            o_mid: 0.0,
            o_old: 0.0,
            o_hot_brk: 0.0,
            o_mid_brk: 0.0,
            o_old_brk: 0.0,
        };

        for bin in bins {
            let bin_mass = bin.mass_formed_msun * mass_scale;
            integrate_sfh_bin_segments(
                bin.lookback_start_gyr,
                bin.lookback_end_gyr,
                |age_gyr, frac, is_young| {
                    let age = age_gyr.clamp(0.002, 13.8);
                    let log_age = age.log10();
                    let w_hot = (-age / 0.012).exp();
                    let dl = log_age + 0.85;
                    let w_mid = 0.35 * (-(dl * dl) / 0.65).exp();
                    let w_old = 0.14 * (1.0 - 0.75 * (-age / 0.35).exp());
                    let scale = (bin_mass * frac) * z_scale * (age / 0.05).powf(-0.78);
                    let ch = scale * 1.8 * w_hot;
                    let cm = scale * 1.1 * w_mid;
                    let co = scale * 0.9 * w_old;
                    let break_depth = (0.18
                        + 0.52 * ((log_age + 1.5) / 2.6).clamp(0.0, 1.0)
                        + z_brk_term)
                        .clamp(0.10, 0.80);

                    if is_young {
                        s.y_hot += ch;
                        s.y_mid += cm;
                        s.y_old += co;
                        s.y_hot_brk += ch * break_depth;
                        s.y_mid_brk += cm * break_depth;
                        s.y_old_brk += co * break_depth;
                    } else {
                        s.o_hot += ch;
                        s.o_mid += cm;
                        s.o_old += co;
                        s.o_hot_brk += ch * break_depth;
                        s.o_mid_brk += cm * break_depth;
                        s.o_old_brk += co * break_depth;
                    }
                },
            );
        }
        s
    }

    #[inline]
    fn eval_young_old_at(&self, j: usize, grid: &StaticSedGrid) -> (f64, f64) {
        #[inline]
        fn planck_fast(hnu_over_kb: f64, two_hnu3_over_c2: f64, inv_t: f64) -> f64 {
            let x = hnu_over_kb * inv_t;
            if x > 500.0 {
                return 0.0;
            }
            let exp_m1 = x.exp_m1();
            if exp_m1 <= 0.0 {
                return 0.0;
            }
            two_hnu3_over_c2 / exp_m1
        }

        let hk = grid.hnu_over_kb[j];
        let pref = grid.two_hnu3_over_c2[j];
        let f_hot = planck_fast(hk, pref, self.inv_t_hot) * self.inv_norm_hot;
        let f_mid = planck_fast(hk, pref, self.inv_t_mid) * self.inv_norm_mid;
        let f_old = planck_fast(hk, pref, self.inv_t_old) * self.inv_norm_old;

        let mut l_young = self.y_hot * f_hot + self.y_mid * f_mid + self.y_old * f_old;
        let mut l_old = self.o_hot * f_hot + self.o_mid * f_mid + self.o_old * f_old;

        let smooth_step = grid.smooth_step_4000[j];
        if smooth_step > 0.0 {
            l_young -= smooth_step
                * (self.y_hot_brk * f_hot + self.y_mid_brk * f_mid + self.y_old_brk * f_old);
            l_old -= smooth_step
                * (self.o_hot_brk * f_hot + self.o_mid_brk * f_mid + self.o_old_brk * f_old);
        }

        let mut factor = grid.lyman_factor[j];
        let ramp = grid.blanket_ramp[j];
        if ramp > 0.0 {
            let blanketing = (self.z_blanket * ramp).min(0.70);
            factor *= 1.0 - blanketing;
        }

        ((l_young * factor).max(0.0), (l_old * factor).max(0.0))
    }
}

/// Evaluate total observed SED flux `[uJy]` into `scratch.total_flux_ujy` using cached
/// invariant grids, pre-summed SFH weights, static dust/nebular kernels, and IR/AGN templates.
fn evaluate_forward_sed_total_flux_cached(
    base_req: &ProspectorRunRequest,
    theta: LmTheta,
    cache: &ForwardSedCache,
    scratch: &mut ForwardSedScratch,
) {
    let grid = cache.grid;
    let wave_rest = &grid.wave_rest;
    let dnu_rest = &grid.dnu_rest;
    let ir_shape = &grid.ir_shape;
    let n = wave_rest.len();
    let mass_scale = 10.0_f64.powf(theta.log_mass - cache.base_log_mass);

    let ssp = PresummedSfhSsp::new(&cache.base_sfh_bins, mass_scale, theta.logzsol);
    let dust2_over_405 = if theta.dust2 > 0.0 {
        theta.dust2 / 4.05
    } else {
        0.0
    };
    let eb_diff = (0.85 - 1.9 * theta.dust_index).max(0.0);
    let dust_bc_scale = (theta.dust2 * base_req.dust1_fraction).max(0.0);

    for j in 0..n {
        let (att_diff, att_young) = if dust2_over_405 > 0.0 {
            let tau_diff = dust2_over_405
                * (grid.k_cal[j] + eb_diff * grid.bump_shape[j])
                * (theta.dust_index * grid.ln_lam_over_055[j]).exp();
            let ad = (-tau_diff).exp();
            let ay = if dust_bc_scale > 0.0 {
                ad * (-(dust_bc_scale * grid.tau_bc_unit[j])).exp()
            } else {
                ad
            };
            (ad, ay)
        } else {
            (1.0, 1.0)
        };

        let (l_young, l_old) = ssp.eval_young_old_at(j, grid);
        scratch.l_nu_int[j] = l_young + l_old;
        scratch.l_nu_att[j] = l_young * att_young + l_old * att_diff;
    }

    scratch.l_nu_neb.fill(0.0);
    let mut l_neb_abs_erg_s = 0.0;
    let sfr_young_msun_yr = cache.base_sfr_young_msun_yr * mass_scale;
    if base_req.add_neb_emission && sfr_young_msun_yr > 0.0 {
        let l_ha_int = 1.85e41 * sfr_young_msun_yr;
        let rel_ha_vals = nebular_line_ratios_rel_ha(base_req.gas_logu, base_req.gas_logz);
        let line_dust2_over_405 = if theta.dust2 > 0.0 {
            theta.dust2 * (1.0 + 0.5 * base_req.dust1_fraction) / 4.05
        } else {
            0.0
        };

        for (line_idx, &rel_ha) in rel_ha_vals.iter().enumerate() {
            let att_line = if line_dust2_over_405 > 0.0 {
                let (kc, bs, ln_l) = grid.neb_line_dust_basis[line_idx];
                let tau_line = line_dust2_over_405
                    * (kc + eb_diff * bs)
                    * (theta.dust_index * ln_l).exp();
                (-tau_line).exp()
            } else {
                1.0
            };
            let l_line_int = l_ha_int * rel_ha;
            let l_line = l_line_int * att_line;
            l_neb_abs_erg_s += (l_line_int - l_line).max(0.0);
            for &(j, k_weight) in &grid.neb_line_kernels[line_idx] {
                scratch.l_nu_neb[j] += l_line * k_weight;
            }
        }
    }

    let mut l_bol_erg_s = 0.0;
    let mut l_abs_erg_s = l_neb_abs_erg_s;
    for j in 0..(n - 1) {
        let dnu = dnu_rest[j];
        l_bol_erg_s += 0.5 * (scratch.l_nu_int[j] + scratch.l_nu_int[j + 1]) * dnu;
        let abs1 = (scratch.l_nu_int[j] - scratch.l_nu_att[j]).max(0.0);
        let abs2 = (scratch.l_nu_int[j + 1] - scratch.l_nu_att[j + 1]).max(0.0);
        l_abs_erg_s += 0.5 * (abs1 + abs2) * dnu;
    }

    let lnu_to_ujy = cache.lnu_to_ujy;
    let ir_scale_ujy = if cache.grid.ir_shape_norm > 0.0 {
        (l_abs_erg_s / cache.grid.ir_shape_norm) * lnu_to_ujy
    } else {
        0.0
    };
    let l_agn_erg_s = theta.fagn * l_bol_erg_s;
    let agn_scale_ujy = if cache.agn_shape_norm > 0.0 && theta.fagn > 0.0 {
        (l_agn_erg_s / cache.agn_shape_norm) * lnu_to_ujy
    } else {
        0.0
    };

    for j in 0..n {
        let t_igm_ujy = cache.t_igm[j] * lnu_to_ujy;
        let f_ste = scratch.l_nu_att[j] * t_igm_ujy;
        let f_neb = scratch.l_nu_neb[j] * t_igm_ujy;
        let f_ir = ir_shape[j] * ir_scale_ujy;
        let f_agn = cache.agn_shape[j] * agn_scale_ujy;
        scratch.total_flux_ujy[j] = f_ste + f_neb + f_ir + f_agn;
    }
}

struct ForwardSedInternal {
    sed: Vec<ProspectorSedPoint>,
    sfh_bins: Vec<ProspectorSfhBin>,
    l_bol_lsun: f64,
    l_ir_lsun: f64,
    l_agn_lsun: f64,
    halpha_flux_cgs: f64,
    oiii5007_flux_cgs: f64,
}

#[cfg(test)]
fn evaluate_forward_sed(req: &ProspectorRunRequest) -> ForwardSedInternal {
    let cache = ForwardSedCache::new(req);
    evaluate_forward_sed_with_cache(req, &cache)
}

fn evaluate_forward_sed_with_cache(
    req: &ProspectorRunRequest,
    cache: &ForwardSedCache,
) -> ForwardSedInternal {
    let grid = cache.grid;
    let wave_rest = &grid.wave_rest;
    let dnu_rest = &grid.dnu_rest;
    let ir_shape = &grid.ir_shape;
    let n = wave_rest.len();
    let dl_cm = cache.dl_cm;
    let lnu_to_ujy = cache.lnu_to_ujy;
    let sfh_bins = cache.base_sfh_bins.clone();
    let sfr_young_msun_yr = cache.base_sfr_young_msun_yr;

    let mut l_nu_int = vec![0.0_f64; n];
    let mut l_nu_att = vec![0.0_f64; n];
    let mut l_nu_neb = vec![0.0_f64; n];

    let ssp = PresummedSfhSsp::new(&sfh_bins, 1.0, req.logzsol);
    let dust2_over_405 = if req.dust2 > 0.0 {
        req.dust2 / 4.05
    } else {
        0.0
    };
    let eb_diff = (0.85 - 1.9 * req.dust_index).max(0.0);
    let dust_bc_scale = (req.dust2 * req.dust1_fraction).max(0.0);

    for j in 0..n {
        let (att_diff, att_young) = if dust2_over_405 > 0.0 {
            let tau_diff = dust2_over_405
                * (grid.k_cal[j] + eb_diff * grid.bump_shape[j])
                * (req.dust_index * grid.ln_lam_over_055[j]).exp();
            let ad = (-tau_diff).exp();
            let ay = if dust_bc_scale > 0.0 {
                ad * (-(dust_bc_scale * grid.tau_bc_unit[j])).exp()
            } else {
                ad
            };
            (ad, ay)
        } else {
            (1.0, 1.0)
        };

        let (l_young, l_old) = ssp.eval_young_old_at(j, grid);
        l_nu_int[j] = l_young + l_old;
        l_nu_att[j] = l_young * att_young + l_old * att_diff;
    }

    // Nebular emission lines (Kennicutt 1998 Halpha-SFR + Osterbrock & Ferland 2006 / Byler+17 ratios)
    let mut halpha_flux_cgs = 0.0;
    let mut oiii5007_flux_cgs = 0.0;
    let mut l_neb_abs_erg_s = 0.0;
    if req.add_neb_emission && sfr_young_msun_yr > 0.0 {
        let l_ha_int = 1.85e41 * sfr_young_msun_yr;
        let rel_ha_vals = nebular_line_ratios_rel_ha(req.gas_logu, req.gas_logz);
        let line_dust2_over_405 = if req.dust2 > 0.0 {
            req.dust2 * (1.0 + 0.5 * req.dust1_fraction) / 4.05
        } else {
            0.0
        };
        let inv_4pi_dl2 = 1.0 / (4.0 * PI * dl_cm * dl_cm);

        for (line_idx, &rel_ha) in rel_ha_vals.iter().enumerate() {
            let att_line = if line_dust2_over_405 > 0.0 {
                let (kc, bs, ln_l) = grid.neb_line_dust_basis[line_idx];
                let tau_line = line_dust2_over_405
                    * (kc + eb_diff * bs)
                    * (req.dust_index * ln_l).exp();
                (-tau_line).exp()
            } else {
                1.0
            };
            let l_line_int = l_ha_int * rel_ha;
            let l_line = l_line_int * att_line;
            l_neb_abs_erg_s += (l_line_int - l_line).max(0.0);
            if line_idx == 6 {
                halpha_flux_cgs = l_line * inv_4pi_dl2;
            } else if line_idx == 5 {
                oiii5007_flux_cgs = l_line * inv_4pi_dl2;
            }
            for &(j, k_weight) in &grid.neb_line_kernels[line_idx] {
                l_nu_neb[j] += l_line * k_weight;
            }
        }
    }

    let mut l_bol_erg_s = 0.0;
    let mut l_abs_erg_s = l_neb_abs_erg_s;
    for j in 0..(n - 1) {
        let dnu = dnu_rest[j];
        l_bol_erg_s += 0.5 * (l_nu_int[j] + l_nu_int[j + 1]) * dnu;
        let abs1 = (l_nu_int[j] - l_nu_att[j]).max(0.0);
        let abs2 = (l_nu_int[j + 1] - l_nu_att[j + 1]).max(0.0);
        l_abs_erg_s += 0.5 * (abs1 + abs2) * dnu;
    }

    let ir_scale = if cache.grid.ir_shape_norm > 0.0 {
        l_abs_erg_s / cache.grid.ir_shape_norm
    } else {
        0.0
    };
    let l_agn_erg_s = req.fagn * l_bol_erg_s;
    let agn_scale = if cache.agn_shape_norm > 0.0 && req.fagn > 0.0 {
        l_agn_erg_s / cache.agn_shape_norm
    } else {
        0.0
    };

    let mut sed = Vec::with_capacity(n);
    for (j, &lam_rest) in wave_rest.iter().enumerate() {
        let lam_obs = cache.wave_obs[j];
        let t_igm = cache.t_igm[j];
        let f_int = l_nu_int[j] * lnu_to_ujy;
        let f_ste = l_nu_att[j] * t_igm * lnu_to_ujy;
        let f_neb = l_nu_neb[j] * t_igm * lnu_to_ujy;
        let f_ir = ir_shape[j] * ir_scale * lnu_to_ujy;
        let f_agn = cache.agn_shape[j] * agn_scale * lnu_to_ujy;
        sed.push(ProspectorSedPoint {
            rest_wave_um: lam_rest,
            obs_wave_um: lam_obs,
            total_flux_ujy: f_ste + f_neb + f_ir + f_agn,
            stellar_flux_ujy: f_ste,
            intrinsic_flux_ujy: f_int,
            nebular_flux_ujy: f_neb,
            dust_ir_flux_ujy: f_ir,
            agn_flux_ujy: f_agn,
        });
    }

    ForwardSedInternal {
        sed,
        sfh_bins,
        l_bol_lsun: l_bol_erg_s / L_SUN_CGS,
        l_ir_lsun: l_abs_erg_s / L_SUN_CGS,
        l_agn_lsun: l_agn_erg_s / L_SUN_CGS,
        halpha_flux_cgs,
        oiii5007_flux_cgs,
    }
}

/// Precomputed sparse filter integration weights over `wave_obs` for zero-exp, O(k) band integration.
enum SparseFilterKernel {
    OutOfRange,
    Nearest(usize),
    /// `(segment_index i, normalized_weight w / den)` where each segment averages `0.5 * (f[i] + f[i+1])`.
    Segments(Vec<(usize, f64)>),
}

impl SparseFilterKernel {
    fn new(wave_obs: &[f64], lambda_eff_um: f64, width_um: f64) -> Self {
        if wave_obs.is_empty() {
            return Self::OutOfRange;
        }
        let half_w = 0.5 * width_um;
        let lam_lo = (lambda_eff_um - 1.5 * half_w).max(0.05);
        let lam_hi = lambda_eff_um + 1.5 * half_w;
        if lam_hi < wave_obs[0] || lam_lo > wave_obs[wave_obs.len() - 1] {
            return Self::OutOfRange;
        }
        let inv_half_w = 1.0 / half_w.max(1e-4);
        let mut raw = Vec::new();
        let mut den = 0.0;
        for i in 0..wave_obs.len().saturating_sub(1) {
            let x0 = wave_obs[i];
            let x1 = wave_obs[i + 1];
            if x1 < lam_lo || x0 > lam_hi {
                continue;
            }
            let xm = 0.5 * (x0 + x1);
            let dx = (x1 - x0).max(0.0);
            let u = ((xm - lambda_eff_um) * inv_half_w).abs();
            let trans = (-0.5 * u.powi(4)).exp();
            let w = trans * dx / xm.max(1e-4);
            raw.push((i, w));
            den += w;
        }
        if den > 0.0 {
            let inv_den = 1.0 / den;
            for (_, w) in &mut raw {
                *w *= inv_den;
            }
            Self::Segments(raw)
        } else {
            let nearest = wave_obs
                .iter()
                .enumerate()
                .min_by(|(_, a), (_, b)| {
                    (*a - lambda_eff_um)
                        .abs()
                        .total_cmp(&(*b - lambda_eff_um).abs())
                })
                .map(|(idx, _)| idx)
                .unwrap_or(0);
            Self::Nearest(nearest)
        }
    }

    #[inline]
    fn integrate(&self, total_flux_ujy: &[f64]) -> f64 {
        match self {
            Self::OutOfRange => 0.0,
            Self::Nearest(idx) => total_flux_ujy.get(*idx).copied().unwrap_or(0.0),
            Self::Segments(segs) => {
                let mut acc = 0.0;
                for &(i, w) in segs {
                    acc += 0.5 * (total_flux_ujy[i] + total_flux_ujy[i + 1]) * w;
                }
                acc
            }
        }
    }
}

/// Integrate synthetic broadband flux F_nu [microJy] directly from parallel wavelength & flux slices.
#[cfg(test)]
fn integrate_filter_flux_slices(
    wave_obs: &[f64],
    total_flux_ujy: &[f64],
    lambda_eff_um: f64,
    width_um: f64,
) -> f64 {
    SparseFilterKernel::new(wave_obs, lambda_eff_um, width_um).integrate(total_flux_ujy)
}

/// Integrate synthetic broadband flux F_nu [microJy] through a Gaussian-tapered top-hat bandpass.
fn integrate_filter_flux_ujy(sed: &[ProspectorSedPoint], lambda_eff_um: f64, width_um: f64) -> f64 {
    if sed.is_empty() {
        return 0.0;
    }
    let half_w = 0.5 * width_um;
    let lam_lo = (lambda_eff_um - 1.5 * half_w).max(0.05);
    let lam_hi = lambda_eff_um + 1.5 * half_w;

    if lam_hi < sed[0].obs_wave_um || lam_lo > sed[sed.len() - 1].obs_wave_um {
        return 0.0;
    }

    let mut num = 0.0;
    let mut den = 0.0;
    for i in 0..sed.len().saturating_sub(1) {
        let x0 = sed[i].obs_wave_um;
        let x1 = sed[i + 1].obs_wave_um;
        if x1 < lam_lo || x0 > lam_hi {
            continue;
        }
        let xm = 0.5 * (x0 + x1);
        let dx = (x1 - x0).max(0.0);
        let u = ((xm - lambda_eff_um) / half_w.max(1e-4)).abs();
        let trans = (-0.5 * u.powi(4)).exp();
        let fm = 0.5 * (sed[i].total_flux_ujy + sed[i + 1].total_flux_ujy);
        num += fm * trans * dx / xm.max(1e-4);
        den += trans * dx / xm.max(1e-4);
    }
    if den > 0.0 {
        num / den
    } else {
        // Fallback nearest point if outside wavelength grid
        sed.iter()
            .min_by(|a, b| {
                (a.obs_wave_um - lambda_eff_um)
                    .abs()
                    .total_cmp(&(b.obs_wave_um - lambda_eff_um).abs())
            })
            .map(|p| p.total_flux_ujy)
            .unwrap_or(0.0)
    }
}

fn flux_ujy_to_ab_mag(flux_ujy: f64) -> f64 {
    if flux_ujy <= 1e-12 {
        36.0
    } else {
        -2.5 * (flux_ujy / AB_ZP_UJY).log10()
    }
}

// Deterministic SplitMix64 + Box-Muller Gaussian PRNG
struct SeededRng(u64);

impl SeededRng {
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

    fn next_gaussian(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Stack-allocated 5x5 symmetric positive-definite matrix inversion via Gauss-Jordan elimination
/// (zero heap allocations per LM backtracking trial).
fn invert_matrix_5x5(mat: &[[f64; 5]; 5]) -> [[f64; 5]; 5] {
    let mut a = [[0.0_f64; 10]; 5];
    for i in 0..5 {
        for j in 0..5 {
            a[i][j] = mat[i][j];
        }
        a[i][5 + i] = 1.0;
    }
    for col in 0..5 {
        let mut pivot = col;
        for row in (col + 1)..5 {
            if a[row][col].abs() > a[pivot][col].abs() {
                pivot = row;
            }
        }
        a.swap(col, pivot);
        let diag = a[col][col];
        if diag.abs() < 1e-18 {
            continue;
        }
        let inv_diag = 1.0 / diag;
        for val in &mut a[col] {
            *val *= inv_diag;
        }
        for row in 0..5 {
            if row == col {
                continue;
            }
            let factor = a[row][col];
            for k in 0..10 {
                a[row][k] -= factor * a[col][k];
            }
        }
    }
    let mut out = [[0.0_f64; 5]; 5];
    for i in 0..5 {
        out[i].copy_from_slice(&a[i][5..10]);
    }
    out
}

/// Compute Laplace / Fisher posterior uncertainties on 5 core Prospector parameters
/// after performing a bounded damped Gauss-Newton (Levenberg-Marquardt) MAP update
/// against the observed (unmasked) photometric bands.
fn estimate_laplace_posterior_with_cache(
    req: &ProspectorRunRequest,
    phot: &[ProspectorPhotometryBand],
    cache: &ForwardSedCache,
) -> Vec<ProspectorPosteriorParam> {
    struct ParamSpec {
        name: &'static str,
        label: &'static str,
        unit: &'static str,
        prior_mean: f64,
        step: f64,
        max_gn_step: f64,
        prior_sigma: f64,
        lo: f64,
        hi: f64,
    }

    // Weakly informative, request-independent Gaussian priors (never centered on `req.*`,
    // so mock-mode forecasts do not double-dip on the truth and observed-photometry MAP
    // solutions do not depend on the initial guess).
    let specs = [
        ParamSpec {
            name: "log_mass",
            label: "log10(M_* / M_sun)",
            unit: "dex",
            prior_mean: 9.5,
            step: 0.02,
            max_gn_step: 0.60,
            prior_sigma: 2.0,
            lo: 6.0,
            hi: 13.0,
        },
        ParamSpec {
            name: "logzsol",
            label: "log10(Z / Z_sun)",
            unit: "dex",
            prior_mean: -0.5,
            step: 0.04,
            max_gn_step: 0.35,
            prior_sigma: 0.8,
            lo: -2.0,
            hi: 0.3,
        },
        ParamSpec {
            name: "dust2",
            label: "Diffuse dust tau_V (dust2)",
            unit: "",
            prior_mean: 0.5,
            step: 0.03,
            max_gn_step: 0.50,
            prior_sigma: 1.5,
            lo: 0.0,
            hi: 4.0,
        },
        ParamSpec {
            name: "dust_index",
            label: "Kriek & Conroy slope (dust_index)",
            unit: "",
            prior_mean: -0.5,
            step: 0.04,
            max_gn_step: 0.30,
            prior_sigma: 0.5,
            lo: -1.5,
            hi: 0.5,
        },
        ParamSpec {
            name: "fagn",
            label: "AGN bolometric fraction (fagn)",
            unit: "",
            prior_mean: 0.0,
            step: 0.02,
            max_gn_step: 0.30,
            prior_sigma: 0.5,
            lo: 0.0,
            hi: 2.0,
        },
    ];

    let n_p = specs.len();
    let observed_bands: Vec<&ProspectorPhotometryBand> = phot
        .iter()
        .filter(|b| b.is_observed && b.obs_err_ujy.is_finite() && b.obs_err_ujy > 0.0)
        .collect();
    let filter_kernels: Vec<SparseFilterKernel> = observed_bands
        .iter()
        .map(|b| SparseFilterKernel::new(&cache.wave_obs, b.lambda_eff_um, b.width_um))
        .collect();

    let n_wave = cache.grid.wave_rest.len();
    let n_b = observed_bands.len();
    let mut single_scratch = ForwardSedScratch::new(n_wave);
    let inv_obs_err: Vec<f64> = observed_bands
        .iter()
        .map(|b| 1.0 / b.obs_err_ujy.max(1e-9))
        .collect();
    let inv_obs_err_sq: Vec<f64> = inv_obs_err.iter().map(|&e| e * e).collect();
    let mut inv_prior_sigma = [0.0_f64; 5];
    let mut inv_prior_sigma_sq = [0.0_f64; 5];
    for i in 0..n_p {
        inv_prior_sigma[i] = 1.0 / specs[i].prior_sigma;
        inv_prior_sigma_sq[i] = inv_prior_sigma[i] * inv_prior_sigma[i];
    }

    let to_lm_theta = |theta: &[f64; 5]| -> LmTheta {
        LmTheta {
            log_mass: theta[0].clamp(specs[0].lo, specs[0].hi),
            logzsol: theta[1].clamp(specs[1].lo, specs[1].hi),
            dust2: theta[2].clamp(specs[2].lo, specs[2].hi),
            dust_index: theta[3].clamp(specs[3].lo, specs[3].hi),
            fagn: theta[4].clamp(specs[4].lo, specs[4].hi),
        }
    };

    let eval_model_fluxes_into =
        |theta: &[f64; 5], scratch: &mut ForwardSedScratch, out: &mut [f64]| {
            let lm_theta = to_lm_theta(theta);
            evaluate_forward_sed_total_flux_cached(req, lm_theta, cache, scratch);
            for (slot, k) in out.iter_mut().zip(filter_kernels.iter()) {
                *slot = k.integrate(&scratch.total_flux_ujy);
            }
        };

    let eval_neg_log_post = |theta: &[f64; 5], model_fluxes: &[f64]| -> f64 {
        let mut obj = 0.0;
        for b_idx in 0..n_b {
            let resid = (observed_bands[b_idx].obs_flux_ujy - model_fluxes[b_idx]) * inv_obs_err[b_idx];
            obj += 0.5 * resid * resid;
        }
        for i in 0..n_p {
            let d = (theta[i] - specs[i].prior_mean) * inv_prior_sigma[i];
            obj += 0.5 * d * d;
        }
        obj
    };

    // Flat row-major Jacobian buffer [b_idx * 5 + p_idx] reused across LM iterations.
    let mut jac_flat = vec![0.0_f64; n_b * n_p];
    let compute_jacobian_into = |theta: &[f64; 5], jac: &mut [f64]| {
        if n_b == 0 {
            return;
        }
        let mut perturbs = [([0.0_f64; 5], [0.0_f64; 5], 0.0_f64); 5];
        for (p_idx, spec) in specs.iter().enumerate() {
            let mut th_p = *theta;
            let mut th_m = *theta;
            th_p[p_idx] = (theta[p_idx] + spec.step).clamp(spec.lo, spec.hi);
            th_m[p_idx] = (theta[p_idx] - spec.step).clamp(spec.lo, spec.hi);
            let inv_dp = 1.0 / (th_p[p_idx] - th_m[p_idx]).max(1e-6);
            perturbs[p_idx] = (th_p, th_m, inv_dp);
        }

        let fd_fluxes: Vec<Vec<f64>> = (0..(n_p * 2))
            .into_par_iter()
            .map_init(
                || ForwardSedScratch::new(n_wave),
                |scratch, eval_idx| {
                    let p_idx = eval_idx / 2;
                    let th = if eval_idx % 2 == 0 {
                        &perturbs[p_idx].0
                    } else {
                        &perturbs[p_idx].1
                    };
                    let mut out = vec![0.0_f64; n_b];
                    eval_model_fluxes_into(th, scratch, &mut out);
                    out
                },
            )
            .collect();

        for p_idx in 0..n_p {
            let inv_dp = perturbs[p_idx].2;
            let fp = &fd_fluxes[p_idx * 2];
            let fm = &fd_fluxes[p_idx * 2 + 1];
            for b_idx in 0..n_b {
                jac[b_idx * n_p + p_idx] = (fp[b_idx] - fm[b_idx]) * inv_dp;
            }
        }
    };

    // Start at input configuration and perform bounded Levenberg-Marquardt MAP optimization
    let mut theta = [
        req.log_mass,
        req.logzsol,
        req.dust2,
        req.dust_index,
        req.fagn,
    ];

    if n_b > 0 {
        let mut model_fluxes = vec![0.0_f64; n_b];
        let mut cand_fluxes = vec![0.0_f64; n_b];
        eval_model_fluxes_into(&theta, &mut single_scratch, &mut model_fluxes);
        let mut current_obj = eval_neg_log_post(&theta, &model_fluxes);
        let mut lambda = 1e-3_f64;

        for _iter in 0..8 {
            compute_jacobian_into(&theta, &mut jac_flat);
            let mut hess = [[0.0_f64; 5]; 5];
            let mut rhs = [0.0_f64; 5];

            for i in 0..n_p {
                let inv_p2 = inv_prior_sigma_sq[i];
                hess[i][i] = inv_p2;
                rhs[i] = -(theta[i] - specs[i].prior_mean) * inv_p2;
            }

            for (b_idx, band) in observed_bands.iter().enumerate() {
                let w = inv_obs_err_sq[b_idx];
                let resid = band.obs_flux_ujy - model_fluxes[b_idx];
                let row = &jac_flat[b_idx * n_p..(b_idx + 1) * n_p];
                for i in 0..n_p {
                    let jw = row[i] * w;
                    rhs[i] += jw * resid;
                    for j in i..n_p {
                        hess[i][j] += jw * row[j];
                    }
                }
            }
            for i in 0..n_p {
                for j in (i + 1)..n_p {
                    hess[j][i] = hess[i][j];
                }
            }

            let mut accepted = false;
            let mut max_delta = 0.0_f64;
            for _bt in 0..5 {
                let mut damped = hess;
                for (i, row) in damped.iter_mut().enumerate() {
                    row[i] += lambda * row[i].max(1e-6);
                }
                let inv = invert_matrix_5x5(&damped);
                let mut cand = theta;
                let mut step_norm = 0.0_f64;
                for i in 0..n_p {
                    let mut delta = 0.0;
                    for j in 0..n_p {
                        delta += inv[i][j] * rhs[j];
                    }
                    if !delta.is_finite() {
                        delta = 0.0;
                    }
                    let clamped_delta =
                        delta.clamp(-specs[i].max_gn_step, specs[i].max_gn_step);
                    cand[i] = (theta[i] + clamped_delta).clamp(specs[i].lo, specs[i].hi);
                    step_norm = step_norm.max((cand[i] - theta[i]).abs());
                }
                if step_norm < 1e-5 {
                    accepted = true;
                    max_delta = step_norm;
                    break;
                }
                eval_model_fluxes_into(&cand, &mut single_scratch, &mut cand_fluxes);
                let cand_obj = eval_neg_log_post(&cand, &cand_fluxes);
                if cand_obj.is_finite() && cand_obj < current_obj {
                    theta = cand;
                    std::mem::swap(&mut model_fluxes, &mut cand_fluxes);
                    current_obj = cand_obj;
                    lambda = (lambda / 3.0).max(1e-6);
                    accepted = true;
                    max_delta = step_norm;
                    break;
                }
                lambda = (lambda * 10.0).min(1e6);
            }

            if !accepted || max_delta < 1e-4 {
                break;
            }
        }
    }

    // Evaluate Fisher / Gauss-Newton Hessian at the MAP solution: H = J^T W J + Prior^-1
    compute_jacobian_into(&theta, &mut jac_flat);
    let mut hess = [[0.0_f64; 5]; 5];
    for i in 0..n_p {
        hess[i][i] = inv_prior_sigma_sq[i];
    }
    for b_idx in 0..n_b {
        let w = inv_obs_err_sq[b_idx];
        let row = &jac_flat[b_idx * n_p..(b_idx + 1) * n_p];
        for i in 0..n_p {
            let jw = row[i] * w;
            for j in i..n_p {
                hess[i][j] += jw * row[j];
            }
        }
    }
    for i in 0..n_p {
        for j in (i + 1)..n_p {
            hess[j][i] = hess[i][j];
        }
    }

    let cov = invert_matrix_5x5(&hess);

    specs
        .iter()
        .enumerate()
        .map(|(i, spec)| {
            let map_val = theta[i].clamp(spec.lo, spec.hi);
            let sigma = cov[i][i].abs().sqrt().clamp(1e-4, spec.prior_sigma);
            // Exact 15.87/50/84.13 percentiles of the Laplace Gaussian N(MAP, sigma) clipped
            // to the parameter bounds (clipping is monotone, so quantiles map through it).
            // Replaces 256 random draws, whose p50 scattered by ~sigma/13 around the MAP.
            let p16 = (map_val - sigma).clamp(spec.lo, spec.hi);
            let p50 = map_val;
            let p84 = (map_val + sigma).clamp(spec.lo, spec.hi);
            ProspectorPosteriorParam {
                name: spec.name.to_string(),
                label: spec.label.to_string(),
                unit: spec.unit.to_string(),
                best_fit: map_val,
                p16,
                p50,
                p84,
                sigma,
            }
        })
        .collect()
}

/// Generate a canonical, publication-ready Python `run_prospector.py` script
/// embedding the run's actual photometry in maggies (`flux_ujy / 3.631e9`),
/// uncertainties, and `phot_mask`.
pub fn generate_run_prospector_py(
    req: &ProspectorRunRequest,
    photometry: &[ProspectorPhotometryBand],
) -> String {
    let sfh_block = match req.sfh_model {
        ProspectorSfhModel::ContinuityLeja19 => {
            // Same 5 bins as the native engine, as log10(lookback yr) edges; the youngest
            // edge is 0 (1 yr), the convention of prospect.models.templates.
            let edges = continuity_edges_gyr(req.redshift);
            let log_edge = |i: usize| if i == 0 { 0.0 } else { (edges[i] * 1.0e9).log10() };
            let agebins: Vec<String> =
                (0..5).map(|i| format!("[{:.6}, {:.6}]", log_edge(i), log_edge(i + 1))).collect();
            format!(
                r#"    model_params = TemplateLibrary["continuity_sfh"]
    # 5 bins / 4 ratios, matching the native engine (template default is 3 bins)
    model_params["agebins"]["N"] = 5
    model_params["agebins"]["init"] = np.array([{agebins}])
    model_params["mass"]["N"] = 5
    model_params["logsfr_ratios"]["N"] = 4
    model_params["logsfr_ratios"]["init"] = np.array([{r0:.3}, {r1:.3}, {r2:.3}, {r3:.3}])
    model_params["logsfr_ratios"]["prior"] = priors.StudentT(
        mean=np.zeros(4), scale=np.full(4, 0.3), df=np.full(4, 2)
    )
    model_params["logmass"] = {{
        "N": 1,
        "isfree": True,
        "init": {log_mass:.3},
        "prior": priors.TopHat(mini=6.0, maxi=13.0),
    }}"#,
                agebins = agebins.join(", "),
                r0 = req.logsfr_ratios[0],
                r1 = req.logsfr_ratios[1],
                r2 = req.logsfr_ratios[2],
                r3 = req.logsfr_ratios[3],
                log_mass = req.log_mass,
            )
        }
        // parametric_sfh is parameterised by linear `mass` (formed), not `logmass`.
        ProspectorSfhModel::DelayedTau => format!(
            r#"    model_params = TemplateLibrary["parametric_sfh"]
    model_params["mass"]["init"] = 10.0**{log_mass:.3}
    model_params["mass"]["prior"] = priors.LogUniform(mini=1e6, maxi=1e13)
    model_params["tage"]["init"] = {tage:.3}
    model_params["tau"]["init"] = {tau:.3}
    model_params["tau"]["prior"] = priors.LogUniform(mini=0.05, maxi=20.0)"#,
            log_mass = req.log_mass,
            tage = req.tage_gyr,
            tau = req.tau_gyr,
        ),
    };

    // Binned (agebins/mass) SFHs need FastStepBasis, which feeds FSPS a tabular SFH;
    // CSPSpecBasis would treat the 5 bin masses as 5 independent tage/sfh components.
    let (sps_class, sps_doc) = match req.sfh_model {
        ProspectorSfhModel::ContinuityLeja19 => ("FastStepBasis", "tabular SFH from agebins and mass"),
        ProspectorSfhModel::DelayedTau => ("CSPSpecBasis", "parametric delayed-tau SFH"),
    };

    let neb_block = if req.add_neb_emission {
        format!(
            r#"    model_params.update(TemplateLibrary["nebular"])
    model_params["gas_logu"]["init"] = {:.3}
    # The template ties gas_logz to logzsol; the native engine treats it as independent
    model_params["gas_logz"].pop("depends_on", None)
    model_params["gas_logz"]["init"] = {:.3}"#,
            req.gas_logu, req.gas_logz
        )
    } else {
        "    # Nebular emission disabled for this run".to_string()
    };

    let agn_block = if req.fagn > 0.0 {
        format!(
            r#"    model_params.update(TemplateLibrary["agn"])
    model_params["fagn"]["init"] = {fagn:.4e}
    model_params["fagn"]["isfree"] = True
    model_params["fagn"]["prior"] = priors.LogUniform(mini={fagn_min:.4e}, maxi=3.0)
    model_params["agn_tau"]["init"] = {agn_tau:.2}
    model_params["agn_tau"]["isfree"] = True"#,
            fagn = req.fagn,
            fagn_min = req.fagn.min(1e-5),
            agn_tau = req.agn_tau,
        )
    } else {
        "    # AGN dusty torus disabled (fagn = 0)".to_string()
    };

    let n_rows = if !photometry.is_empty() {
        photometry.len()
    } else {
        PROSPECTOR_FILTERS.len()
    };
    let mut filters = String::with_capacity(n_rows * 20);
    let mut maggies = String::with_capacity(n_rows * 20);
    let mut maggies_unc = String::with_capacity(n_rows * 20);
    let mut phot_mask = String::with_capacity(n_rows * 12);
    let inv_ab_zp = 1.0 / AB_ZP_UJY;

    if !photometry.is_empty() {
        for (idx, b) in photometry.iter().enumerate() {
            if idx > 0 {
                filters.push('\n');
                maggies.push('\n');
                maggies_unc.push('\n');
                phot_mask.push('\n');
            }
            let _ = write!(filters, "    \"{}\",", b.filter_id);
            if b.is_observed {
                // Keep the sign: negative forced-photometry fluxes are valid Gaussian data.
                let m = b.obs_flux_ujy * inv_ab_zp;
                let u = (b.obs_err_ujy * inv_ab_zp).max(1e-18);
                let _ = write!(maggies, "    {m:.6e},");
                let _ = write!(maggies_unc, "    {u:.6e},");
                phot_mask.push_str("    True,");
            } else {
                maggies.push_str("    0.000000e+00,");
                maggies_unc.push_str("    1.000000e-09,");
                phot_mask.push_str("    False,");
            }
        }
    } else {
        for (idx, f) in PROSPECTOR_FILTERS.iter().enumerate() {
            if idx > 0 {
                filters.push('\n');
                maggies.push('\n');
                maggies_unc.push('\n');
                phot_mask.push('\n');
            }
            let _ = write!(filters, "    \"{}\",", f.id);
            maggies.push_str("    0.000000e+00,");
            maggies_unc.push_str("    1.000000e-09,");
            phot_mask.push_str("    False,");
        }
    }

    format!(
        r#"#!/usr/bin/env python3
"""Canonical Prospector SED fitting script generated by HaloSight.

Reference:
    Johnson, B. D., Leja, J., Conroy, C., & Speagle, J. S. (2021), ApJS, 254, 22
    Bibcode: Johnson2021ApJS..254...22J

Requires the released Prospector 1.x API: pip install 'astro-prospector<2' 'dynesty<3'
"""

import inspect

import dynesty
import numpy as np
from sedpy.observate import load_filters
from prospect.models import SpecModel, priors, transforms
from prospect.models.templates import TemplateLibrary
from prospect.sources import CSPSpecBasis, FastStepBasis
from prospect.fitting import fit_model
from prospect.io import write_results as writer

if "dynesty" not in inspect.signature(fit_model).parameters:
    raise SystemExit(
        "This script uses the Prospector 1.x fit_model API; "
        "install it with: pip install 'astro-prospector<2'"
    )
if int(dynesty.__version__.split(".")[0]) >= 3:
    raise SystemExit(
        "Prospector 1.x's dynesty sampler does not run on dynesty 3; "
        "install it with: pip install 'dynesty<3'"
    )


FILTERS = [
{filters}
]

# Run photometry converted from microJy to maggies (1 maggie = 3631 Jy = 3.631e9 uJy)
OBS_MAGGIES = np.array([
{maggies}
], dtype=float)

OBS_MAGGIES_UNC = np.array([
{maggies_unc}
], dtype=float)

PHOT_MASK = np.array([
{phot_mask}
], dtype=bool)


def build_obs(flux_maggies=None, flux_unc_maggies=None, phot_mask=None):
    """Assemble Prospector observation dictionary (fluxes in maggies)."""
    filters = load_filters(FILTERS)
    obs = {{
        "filters": filters,
        "maggies": flux_maggies if flux_maggies is not None else OBS_MAGGIES.copy(),
        "maggies_unc": flux_unc_maggies if flux_unc_maggies is not None else OBS_MAGGIES_UNC.copy(),
        "phot_mask": phot_mask if phot_mask is not None else PHOT_MASK.copy(),
        "wavelength": None,
        "spectrum": None,
        "unc": None,
    }}
    return obs


def build_model():
    """Construct FSPS + Kriek & Conroy (2013) dust + optional nebular/AGN SpecModel."""
{sfh_block}
    model_params["zred"] = {{"N": 1, "isfree": False, "init": {z:.4}}}
    model_params["logzsol"] = {{
        "N": 1,
        "isfree": True,
        "init": {logzsol:.3},
        "prior": priors.TopHat(mini=-2.0, maxi=0.3),
    }}
    # Kriek & Conroy (2013) dust attenuation curve
    model_params["dust_type"] = {{"N": 1, "isfree": False, "init": 4}}
    model_params["dust2"] = {{
        "N": 1,
        "isfree": True,
        "init": {dust2:.3},
        "prior": priors.TopHat(mini=0.0, maxi=4.0),
    }}
    model_params["dust_index"] = {{
        "N": 1,
        "isfree": True,
        "init": {dust_index:.3},
        "prior": priors.TopHat(mini=-1.5, maxi=0.5),
    }}
    # Birth-cloud dust: dust1 = dust_ratio * dust2, power-law (lambda / 0.55 um)^dust1_index
    model_params["dust_ratio"] = {{"N": 1, "isfree": False, "init": {dust1_frac:.3}}}
    model_params["dust1_index"] = {{"N": 1, "isfree": False, "init": -1.0}}
    model_params["dust1"] = {{
        "N": 1,
        "isfree": False,
        "init": 0.0,
        "depends_on": transforms.dustratio_to_dust1,
    }}
{neb_block}
{agn_block}
    return SpecModel(model_params)


def build_sps():
    """Initialize the FSPS basis ({sps_class}: {sps_doc})."""
    return {sps_class}(zcontinuous=1)


def main():
    obs = build_obs()
    model = build_model()
    sps = build_sps()

    run_params = {{
        "dynesty": True,
        "nested_sample": "rwalk",
        "nested_nlive_init": 400,
        "nested_nlive_batch": 200,
        "nested_dlogz_init": 0.05,
        "nested_maxcall": 200000,
        "zcontinuous": 1,
    }}

    output = fit_model(obs, model, sps, **run_params)
    hfile = "prospector_fit_z{z:.2}.h5"
    writer.write_hdf5(hfile, run_params, model, obs, output["sampling"][0], output["optimization"][0])
    print(f"Prospector dynesty fit complete -> {{hfile}}")


if __name__ == "__main__":
    main()
"#,
        filters = filters,
        maggies = maggies,
        maggies_unc = maggies_unc,
        phot_mask = phot_mask,
        sfh_block = sfh_block,
        z = req.redshift,
        logzsol = req.logzsol,
        dust2 = req.dust2,
        dust_index = req.dust_index,
        dust1_frac = req.dust1_fraction,
        neb_block = neb_block,
        agn_block = agn_block,
        sps_class = sps_class,
        sps_doc = sps_doc,
    )
}

/// Run the Prospector Dual-Engine SED Studio forward model, synthetic photometry,
/// Laplace posterior uncertainty estimator, and canonical Python script generator.
pub fn run_prospector_studio(raw_req: &ProspectorRunRequest) -> ProspectorRunResponse {
    let req = raw_req.sanitized();
    let cache = ForwardSedCache::new(&req);
    let fwd = evaluate_forward_sed_with_cache(&req, &cache);
    let mut rng = SeededRng::new(req.seed);

    let has_user_obs = !req.observed_photometry.is_empty();

    // Map optional user-supplied observed photometry by filter_id.
    // Only synthesize mock observations when observed_photometry is empty;
    // otherwise mask/exclude unobserved bands from chi2, dof, n_bands, and the posterior.
    let mut photometry = Vec::with_capacity(PROSPECTOR_FILTERS.len());
    let mut chi2 = 0.0;
    let mut n_observed = 0usize;
    for fdef in PROSPECTOR_FILTERS {
        let model_flux = integrate_filter_flux_ujy(&fwd.sed, fdef.lambda_eff_um, fdef.width_um);
        let model_ab = flux_ujy_to_ab_mag(model_flux);

        let (obs_flux, obs_err, resid, is_observed) = if has_user_obs {
            if let Some(user_pt) = req
                .observed_photometry
                .iter()
                .find(|p| p.filter_id.eq_ignore_ascii_case(fdef.id))
            {
                // sanitized() guarantees finite flux (any sign) and err > 0.
                let f = user_pt.flux_ujy;
                let e = user_pt.flux_err_ujy;
                let r = (f - model_flux) / e;
                chi2 += r * r;
                n_observed += 1;
                (f, e, r, true)
            } else {
                (0.0, 0.0, 0.0, false)
            }
        } else {
            let err = (model_flux / req.mock_snr).max(1e-6);
            let noisy = (model_flux + err * rng.next_gaussian()).max(1e-9);
            let r = (noisy - model_flux) / err.max(1e-9);
            chi2 += r * r;
            n_observed += 1;
            (noisy, err, r, true)
        };

        photometry.push(ProspectorPhotometryBand {
            filter_id: fdef.id.to_string(),
            survey: fdef.survey.to_string(),
            band_name: fdef.band.to_string(),
            lambda_eff_um: fdef.lambda_eff_um,
            width_um: fdef.width_um,
            model_flux_ujy: model_flux,
            model_ab_mag: model_ab,
            obs_flux_ujy: obs_flux,
            obs_err_ujy: obs_err,
            residual_sigma: resid,
            is_observed,
        });
    }

    let reduced_chi2 = if n_observed > 0 {
        let dof = (n_observed as i64 - 5).max(1) as f64;
        chi2 / dof
    } else {
        0.0
    };

    // Derived SFR_100Myr and mass-weighted age
    let mut sfr_100 = 0.0;
    let mut mass_age_num = 0.0;
    let mut mass_tot = 0.0;
    for bin in &fwd.sfh_bins {
        let overlap = (bin.lookback_end_gyr.min(0.10) - bin.lookback_start_gyr.min(0.10)).max(0.0);
        if overlap > 0.0 {
            sfr_100 += bin.sfr_msun_yr * (overlap / 0.10);
        }
        mass_age_num += bin.mass_formed_msun * bin.lookback_mid_gyr;
        mass_tot += bin.mass_formed_msun;
    }
    let mw_age = if mass_tot > 0.0 {
        mass_age_num / mass_tot
    } else {
        1.0
    };
    let log_ssfr = (sfr_100.max(1e-12) / mass_tot.max(1.0)).log10();
    let av_mag = 1.086 * req.dust2;

    let posterior = estimate_laplace_posterior_with_cache(&req, &photometry, &cache);
    let run_prospector_py = generate_run_prospector_py(&req, &photometry);

    ProspectorRunResponse {
        toolkit_id: "prospector".to_string(),
        engine_mode: "native_rust_fsps".to_string(),
        sfh_model: req.sfh_model,
        config: req.clone(),
        derived: ProspectorDerivedProperties {
            redshift: req.redshift,
            age_universe_gyr: prospector_age_of_universe_gyr(req.redshift),
            luminosity_distance_mpc: prospector_luminosity_distance_mpc(req.redshift),
            log_mass_msun: req.log_mass,
            sfr_100myr_msun_yr: sfr_100,
            log_ssfr_yr_inv: log_ssfr,
            mass_weighted_age_gyr: mw_age,
            av_mag,
            l_bol_lsun: fwd.l_bol_lsun,
            l_ir_lsun: fwd.l_ir_lsun,
            l_agn_lsun: fwd.l_agn_lsun,
            halpha_flux_cgs: fwd.halpha_flux_cgs,
            oiii5007_flux_cgs: fwd.oiii5007_flux_cgs,
            chi2,
            reduced_chi2,
            n_bands: n_observed,
        },
        sed: fwd.sed,
        photometry,
        sfh_bins: fwd.sfh_bins,
        posterior,
        run_prospector_py,
        bibtex: PROSPECTOR_BIBTEX.to_string(),
    }
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_sed_monotonicity_with_stellar_mass() {
        let req_low = ProspectorRunRequest {
            log_mass: 9.5,
            ..Default::default()
        };
        let mut req_high = req_low.clone();
        req_high.log_mass = 10.5;

        let res_low = run_prospector_studio(&req_low);
        let res_high = run_prospector_studio(&req_high);

        assert_eq!(res_low.sed.len(), res_high.sed.len());
        assert!(!res_low.sed.is_empty());
        for (p_lo, p_hi) in res_low.sed.iter().zip(res_high.sed.iter()) {
            assert!(
                p_hi.total_flux_ujy > p_lo.total_flux_ujy,
                "Expected monotonic flux increase with mass at rest_wave={} um",
                p_lo.rest_wave_um
            );
            let ratio = p_hi.total_flux_ujy / p_lo.total_flux_ujy.max(1e-30);
            assert!(
                (ratio - 10.0).abs() < 0.05,
                "Expected +1 dex stellar mass to scale SED by 10x, got {ratio:.4}"
            );
        }
    }

    #[test]
    fn test_kriek_conroy_dust_reddening() {
        let req_clean = ProspectorRunRequest {
            dust2: 0.05,
            fagn: 0.0,
            ..Default::default()
        };

        let mut req_dusty = req_clean.clone();
        req_dusty.dust2 = 1.60;

        let res_clean = run_prospector_studio(&req_clean);
        let res_dusty = run_prospector_studio(&req_dusty);

        let fuv_clean = res_clean
            .photometry
            .iter()
            .find(|b| b.filter_id == "galex_FUV")
            .unwrap();
        let fuv_dusty = res_dusty
            .photometry
            .iter()
            .find(|b| b.filter_id == "galex_FUV")
            .unwrap();
        let ks_clean = res_clean
            .photometry
            .iter()
            .find(|b| b.filter_id == "twomass_Ks")
            .unwrap();
        let ks_dusty = res_dusty
            .photometry
            .iter()
            .find(|b| b.filter_id == "twomass_Ks")
            .unwrap();

        assert!(
            fuv_dusty.model_flux_ujy < fuv_clean.model_flux_ujy * 0.25,
            "Dusty model should strongly attenuate FUV flux"
        );
        let color_clean = fuv_clean.model_ab_mag - ks_clean.model_ab_mag;
        let color_dusty = fuv_dusty.model_ab_mag - ks_dusty.model_ab_mag;
        assert!(
            color_dusty > color_clean + 1.5,
            "Expected dusty FUV - Ks color ({color_dusty:.2}) > clean ({color_clean:.2}) + 1.5 mag"
        );
        assert!(
            res_dusty.derived.l_ir_lsun > res_clean.derived.l_ir_lsun * 3.0,
            "Energy-balanced dust IR luminosity must increase with dust2 (dusty={}, clean={})",
            res_dusty.derived.l_ir_lsun,
            res_clean.derived.l_ir_lsun
        );

        let mut req_zero_dust = req_clean.clone();
        req_zero_dust.dust2 = 0.0;
        let res_zero = run_prospector_studio(&req_zero_dust);
        assert_eq!(res_zero.derived.l_ir_lsun, 0.0);
    }

    #[test]
    fn test_agn_torus_and_delayed_tau_sfh() {
        let mut req_no_agn = ProspectorRunRequest::from_preset("dusty_agn_host");
        req_no_agn.sfh_model = ProspectorSfhModel::DelayedTau;
        req_no_agn.fagn = 0.0;

        let mut req_agn = req_no_agn.clone();
        req_agn.fagn = 0.45;

        let res_no = run_prospector_studio(&req_no_agn);
        let res_yes = run_prospector_studio(&req_agn);

        let mir_no = res_no
            .photometry
            .iter()
            .find(|b| b.filter_id == "jwst_f1500w")
            .unwrap();
        let mir_yes = res_yes
            .photometry
            .iter()
            .find(|b| b.filter_id == "jwst_f1500w")
            .unwrap();
        assert!(
            mir_yes.model_flux_ujy > mir_no.model_flux_ujy * 1.2,
            "Nenkova AGN torus should boost JWST MIRI F1500W flux"
        );
        assert_eq!(res_yes.sfh_bins.len(), 7);
        assert_eq!(res_yes.posterior.len(), 5);
        for p in &res_yes.posterior {
            assert!(p.p16 <= p.p50 && p.p50 <= p.p84);
            assert!(p.sigma.is_finite() && p.sigma > 0.0);
        }
    }

    #[test]
    fn test_canonical_script_and_bibtex_generation() {
        let req = ProspectorRunRequest::from_preset("jwst_highz_burst");
        let res = run_prospector_studio(&req);

        assert!(res.run_prospector_py.contains("from prospect.models import SpecModel"));
        assert!(res.run_prospector_py.contains("from prospect.sources import CSPSpecBasis"));
        assert!(res.run_prospector_py.contains("\"dynesty\": True"));
        assert!(res.run_prospector_py.contains("TemplateLibrary[\"continuity_sfh\"]"));
        assert!(res.run_prospector_py.contains("jwst_f444w"));
        assert!(res.bibtex.contains("Johnson2021ApJS..254...22J"));
        assert_eq!(res.photometry.len(), 18);
    }

    #[test]
    fn test_nan_inf_sanitization_and_bounded_photometry() {
        let req = ProspectorRunRequest {
            redshift: f64::NAN,
            log_mass: f64::INFINITY,
            dust2: f64::NEG_INFINITY,
            logsfr_ratios: [f64::NAN, f64::INFINITY, -100.0, 100.0],
            observed_photometry: (0..100)
                .map(|i| ObservedPhotometryPoint {
                    filter_id: format!("band_{i}"),
                    flux_ujy: if i % 2 == 0 { f64::NAN } else { 12.5 },
                    flux_err_ujy: 1.0,
                })
                .collect(),
            ..Default::default()
        };

        let res = run_prospector_studio(&req);
        assert!(res.derived.redshift.is_finite());
        assert!(res.derived.log_mass_msun.is_finite());
        assert!(res.derived.chi2.is_finite());
        assert!(res.derived.reduced_chi2.is_finite());
        assert!(res.config.observed_photometry.len() <= MAX_OBSERVED_PHOTOMETRY_POINTS);
        for pt in &res.sed {
            assert!(pt.total_flux_ujy.is_finite());
            assert!(pt.stellar_flux_ujy.is_finite());
            assert!(pt.dust_ir_flux_ujy.is_finite());
            assert!(pt.agn_flux_ujy.is_finite());
        }
        for p in &res.posterior {
            assert!(p.p16.is_finite() && p.p50.is_finite() && p.p84.is_finite());
        }
    }

    #[test]
    fn test_detect_prospector_bridge_status() {
        let status = detect_prospector_bridge();
        assert_eq!(status.toolkit_id, "prospector");
        assert_eq!(status.native_engine, "cgs-core::prospector_toolkit");
        assert!(!status.active_mode.is_empty());
        assert!(status.install_hint.contains("astro-prospector"));
    }

    #[test]
    fn test_observed_photometry_map_update_moves_posterior() {
        // Generate noiseless target photometry at log_mass = 11.2, dust2 = 0.75
        let true_req = ProspectorRunRequest {
            log_mass: 11.2,
            dust2: 0.75,
            fagn: 0.0,
            ..Default::default()
        };
        let true_res = run_prospector_studio(&true_req);
        let obs_pts: Vec<ObservedPhotometryPoint> = true_res
            .photometry
            .iter()
            .map(|b| ObservedPhotometryPoint {
                filter_id: b.filter_id.clone(),
                flux_ujy: b.model_flux_ujy,
                flux_err_ujy: (b.model_flux_ujy * 0.05).max(1e-6),
            })
            .collect();

        // Start from a shifted initial guess (log_mass = 10.2, dust2 = 0.25)
        let shifted_req = ProspectorRunRequest {
            log_mass: 10.2,
            dust2: 0.25,
            fagn: 0.0,
            observed_photometry: obs_pts,
            ..Default::default()
        };
        let fit_res = run_prospector_studio(&shifted_req);
        let mass_post = fit_res
            .posterior
            .iter()
            .find(|p| p.name == "log_mass")
            .unwrap();
        let dust_post = fit_res
            .posterior
            .iter()
            .find(|p| p.name == "dust2")
            .unwrap();

        assert!(
            (mass_post.best_fit - 11.2).abs() < 0.15,
            "Expected MAP log_mass near 11.2 (shifted from 10.2), got {:.3}",
            mass_post.best_fit
        );
        assert!(
            (mass_post.p50 - 11.2).abs() < 0.20,
            "Expected posterior median log_mass near 11.2, got {:.3}",
            mass_post.p50
        );
        assert!(
            (dust_post.best_fit - 0.75).abs() < 0.20,
            "Expected MAP dust2 near 0.75 (shifted from 0.25), got {:.3}",
            dust_post.best_fit
        );
    }

    #[test]
    fn test_partial_observed_photometry_masks_unobserved_bands() {
        let base_res = run_prospector_studio(&ProspectorRunRequest::default());
        let subset_ids = ["sdss_u0", "sdss_g0", "sdss_r0", "sdss_i0", "sdss_z0"];
        let obs_pts: Vec<ObservedPhotometryPoint> = base_res
            .photometry
            .iter()
            .filter(|b| subset_ids.contains(&b.filter_id.as_str()))
            .map(|b| ObservedPhotometryPoint {
                filter_id: b.filter_id.clone(),
                flux_ujy: b.model_flux_ujy * 1.10,
                flux_err_ujy: (b.model_flux_ujy * 0.10).max(1e-6),
            })
            .collect();

        let req_a = ProspectorRunRequest {
            mock_snr: 10.0,
            seed: 11,
            observed_photometry: obs_pts.clone(),
            ..Default::default()
        };
        let req_b = ProspectorRunRequest {
            mock_snr: 80.0,
            seed: 999,
            observed_photometry: obs_pts,
            ..Default::default()
        };

        let res_a = run_prospector_studio(&req_a);
        let res_b = run_prospector_studio(&req_b);

        assert_eq!(res_a.derived.n_bands, 5);
        assert_eq!(res_a.photometry.iter().filter(|b| b.is_observed).count(), 5);
        assert_eq!(res_a.photometry.iter().filter(|b| !b.is_observed).count(), 13);

        for band in &res_a.photometry {
            if !band.is_observed {
                assert_eq!(band.obs_flux_ujy, 0.0);
                assert_eq!(band.obs_err_ujy, 0.0);
                assert_eq!(band.residual_sigma, 0.0);
            }
        }

        // Unobserved bands must not inject mock noise: chi2 is invariant to mock_snr & seed
        assert!(
            (res_a.derived.chi2 - res_b.derived.chi2).abs() < 1e-12,
            "chi2 must not depend on mock_snr/seed when observed_photometry is provided"
        );
        // Each of the 5 bands has (1.10 - 1.00)/0.10 = +1.0 sigma residual => chi2 ~= 5.0
        assert!(
            (res_a.derived.chi2 - 5.0).abs() < 1e-6,
            "Expected chi2 == 5.0 over 5 observed bands, got {}",
            res_a.derived.chi2
        );
    }

    #[test]
    fn test_exported_script_embeds_actual_photometry_and_mask() {
        let obs_pts = vec![
            ObservedPhotometryPoint {
                filter_id: "sdss_g0".to_string(),
                flux_ujy: 36.31, // exactly 1.0e-8 maggies
                flux_err_ujy: 3.631, // exactly 1.0e-9 maggies
            },
            ObservedPhotometryPoint {
                filter_id: "sdss_r0".to_string(),
                flux_ujy: 72.62, // exactly 2.0e-8 maggies
                flux_err_ujy: 3.631,
            },
        ];
        let req = ProspectorRunRequest {
            observed_photometry: obs_pts,
            ..Default::default()
        };
        let res = run_prospector_studio(&req);
        let script = &res.run_prospector_py;

        assert!(script.contains("OBS_MAGGIES = np.array(["));
        assert!(script.contains("OBS_MAGGIES_UNC = np.array(["));
        assert!(script.contains("PHOT_MASK = np.array(["));
        assert!(!script.contains("np.full(n_filt, 1e-8)"));
        assert!(script.contains("1.000000e-8"));
        assert!(script.contains("2.000000e-8"));
        assert!(script.contains("True,"));
        assert!(script.contains("False,"));
    }

    #[test]
    fn test_highz_lyman_dropout_bands_drop_out_and_out_of_range_filters_return_zero() {
        let req = ProspectorRunRequest {
            preset: Some("jwst_highz_burst".to_string()),
            redshift: 6.20,
            log_mass: 9.2,
            dust2: 0.15,
            fagn: 0.0,
            ..Default::default()
        };
        let res = run_prospector_studio(&req);

        // Rest-frame grid must extend blueward of the 912 A (0.0912 um) Lyman limit
        assert!(
            res.sed[0].rest_wave_um <= 0.025,
            "rest grid must start <= 0.025 um, got {}",
            res.sed[0].rest_wave_um
        );

        let flux_of = |id: &str| -> f64 {
            res.photometry
                .iter()
                .find(|b| b.filter_id == id)
                .map(|b| b.model_flux_ujy)
                .unwrap_or_else(|| panic!("missing filter {id}"))
        };

        // Rest-UV continuum redward of Ly-alpha at z=6.2 (Ly-alpha obs = 0.8755 um)
        let f_uv_cont = flux_of("jwst_f150w");
        assert!(f_uv_cont > 0.0, "rest-UV continuum must be positive");

        // GALEX FUV/NUV and SDSS u/g lie completely blueward of Lyman-break at z=6.2
        for dropout_id in ["galex_FUV", "galex_NUV", "sdss_u0", "sdss_g0"] {
            let f_drop = flux_of(dropout_id);
            assert!(
                f_drop < 1e-3 * f_uv_cont,
                "High-z dropout band {dropout_id} should drop out (got {f_drop:.3e} vs F150W={f_uv_cont:.3e})"
            );
        }

        // At z=14, sed[0].obs_wave_um = 0.02 * 15 = 0.30 um > GALEX FUV upper edge -> strictly 0.0
        let z14_req = ProspectorRunRequest {
            redshift: 14.0,
            ..req
        };
        let z14_res = run_prospector_studio(&z14_req);
        let fuv_z14 = z14_res
            .photometry
            .iter()
            .find(|b| b.filter_id == "galex_FUV")
            .unwrap()
            .model_flux_ujy;
        assert_eq!(
            fuv_z14, 0.0,
            "Out-of-range blueward filter at z=14 must return 0.0, not endpoint-clamped flux"
        );
    }

    #[test]
    fn test_cold_dust_ir_normalization_preserves_mir_energy_fraction() {
        let req = ProspectorRunRequest {
            redshift: 0.1,
            log_mass: 10.8,
            dust2: 1.2,
            fagn: 0.0,
            ..Default::default()
        };
        let fwd = evaluate_forward_sed(&req);
        let dl_cm = prospector_luminosity_distance_mpc(req.redshift) * MPC_CM;
        let zp1 = 1.0 + req.redshift;
        let ujy_to_lnu = (JY_TO_CGS * 1.0e-6) * (4.0 * PI * dl_cm * dl_cm) / zp1;

        // Integrate dust IR luminosity contained within the <= 28 um rest-frame SED grid
        let mut l_ir_mir_erg_s = 0.0;
        for pair in fwd.sed.windows(2) {
            let nu1 = C_CGS / (pair[0].rest_wave_um * 1.0e-4);
            let nu2 = C_CGS / (pair[1].rest_wave_um * 1.0e-4);
            let dnu = (nu1 - nu2).abs();
            let l1 = pair[0].dust_ir_flux_ujy * ujy_to_lnu;
            let l2 = pair[1].dust_ir_flux_ujy * ujy_to_lnu;
            l_ir_mir_erg_s += 0.5 * (l1 + l2) * dnu;
        }
        let mir_frac = (l_ir_mir_erg_s / L_SUN_CGS) / fwd.l_ir_lsun.max(1e-30);
        assert!(
            mir_frac > 0.02 && mir_frac < 0.55,
            "MIR (<=28 um) should carry a realistic fraction of bolometric L_IR (not ~100%); got {mir_frac:.4}"
        );
    }

    #[test]
    fn test_cached_forward_sed_workspace_matches_full_sed_within_1e12() {
        let base_req = ProspectorRunRequest {
            redshift: 1.35,
            log_mass: 10.4,
            logzsol: -0.25,
            dust2: 0.7,
            dust_index: -0.15,
            fagn: 0.12,
            agn_tau: 35.0,
            ..Default::default()
        };
        let cache = ForwardSedCache::new(&base_req);
        let mut scratch = ForwardSedScratch::new(cache.grid.wave_rest.len());

        let pert_req = ProspectorRunRequest {
            log_mass: 10.75,
            logzsol: -0.45,
            dust2: 1.15,
            dust_index: -0.35,
            fagn: 0.25,
            ..base_req.clone()
        };
        let theta = LmTheta {
            log_mass: pert_req.log_mass,
            logzsol: pert_req.logzsol,
            dust2: pert_req.dust2,
            dust_index: pert_req.dust_index,
            fagn: pert_req.fagn,
        };
        evaluate_forward_sed_total_flux_cached(&base_req, theta, &cache, &mut scratch);
        let direct = evaluate_forward_sed(&pert_req);

        assert_eq!(scratch.total_flux_ujy.len(), direct.sed.len());
        for (j, pt) in direct.sed.iter().enumerate() {
            let rel = (scratch.total_flux_ujy[j] - pt.total_flux_ujy).abs()
                / pt.total_flux_ujy.abs().max(1e-30);
            assert!(
                rel <= 1e-12,
                "Cached SED total_flux_ujy mismatch at bin {j}: rel={rel}"
            );
        }

        // Also check filter slice integration parity against SedPoint integration.
        for &(lam_eff, width) in &[(0.47, 0.14), (1.50, 0.32), (4.44, 1.02), (15.0, 3.0)] {
            let fast_f = integrate_filter_flux_slices(
                &cache.wave_obs,
                &scratch.total_flux_ujy,
                lam_eff,
                width,
            );
            let ref_f = integrate_filter_flux_ujy(&direct.sed, lam_eff, width);
            let rel = (fast_f - ref_f).abs() / ref_f.abs().max(1e-30);
            assert!(
                rel <= 1e-12,
                "Filter integration parity mismatch at {lam_eff} um: rel={rel}"
            );
        }
    }

    #[test]
    fn planck_f_nu_rayleigh_jeans_limit_accurate() {
        // At lambda = 1e6 um (1 m radio) and T = 1e5 K, x = h*nu/(k_B*T) ~ 1.44e-7 << 1.
        // Rayleigh-Jeans limit: B_nu -> 2 * k_B * T * nu^2 / c^2 * (1 - x/2).
        let wave_um = 1.0e6_f64;
        let temp_k = 1.0e5_f64;
        let nu = C_CGS / (wave_um * 1.0e-4);
        let x = (H_PLANCK_CGS * nu) / (K_BOLTZ_CGS * temp_k);
        let expected = (2.0 * K_BOLTZ_CGS * temp_k * nu * nu / (C_CGS * C_CGS)) / (1.0 + 0.5 * x);
        let got = planck_f_nu(wave_um, temp_k);
        let rel = (got - expected).abs() / expected;
        assert!(
            got > 0.0 && rel < 1.0e-10,
            "Rayleigh-Jeans mismatch: got={got:e} vs expected={expected:e} (rel={rel:e})"
        );
    }

    #[test]
    fn test_presummed_sfh_ssp_and_matrix_5x5_parity() {
        let req = ProspectorRunRequest::default().sanitized();
        let cache = ForwardSedCache::new(&req);
        let grid = cache.grid;
        let ssp = PresummedSfhSsp::new(&cache.base_sfh_bins, 1.0, req.logzsol);

        for (j, &lam) in grid.wave_rest.iter().enumerate().step_by(7) {
            let (ly, lo) = ssp.eval_young_old_at(j, grid);
            let mut ref_y = 0.0;
            let mut ref_o = 0.0;
            for bin in &cache.base_sfh_bins {
                integrate_sfh_bin_segments(
                    bin.lookback_start_gyr,
                    bin.lookback_end_gyr,
                    |age_gyr, frac, is_young| {
                        let c = bin.mass_formed_msun
                            * frac
                            * fsps_ssp_l_nu_per_msun(lam, age_gyr, req.logzsol);
                        if is_young {
                            ref_y += c;
                        } else {
                            ref_o += c;
                        }
                    },
                );
            }
            let tot = ly + lo;
            let ref_tot = ref_y + ref_o;
            let rel = (tot - ref_tot).abs() / ref_tot.abs().max(1e-30);
            assert!(
                rel < 1e-11,
                "PresummedSfhSsp parity mismatch at lam={lam}: got={tot}, ref={ref_tot}, rel={rel}"
            );
        }

        // Verify stack-allocated 5x5 matrix inversion satisfies A * A^-1 = I
        let mat = [
            [4.0, 0.5, 0.2, 0.1, 0.05],
            [0.5, 3.0, 0.4, 0.1, 0.02],
            [0.2, 0.4, 5.0, 0.3, 0.1],
            [0.1, 0.1, 0.3, 2.5, 0.2],
            [0.05, 0.02, 0.1, 0.2, 3.5],
        ];
        let inv = invert_matrix_5x5(&mat);
        for (i, row) in mat.iter().enumerate() {
            for j in 0..5 {
                let dot: f64 = row.iter().zip(inv.iter()).map(|(&a, inv_row)| a * inv_row[j]).sum();
                let expected = if i == j { 1.0 } else { 0.0 };
                assert!((dot - expected).abs() < 1e-12, "5x5 inverse mismatch at ({i},{j}): {dot}");
            }
        }
    }

    #[test]
    fn test_nebular_line_kernels_conserve_flux_on_dnu_grid() {
        let grid = static_sed_grid();
        let n = grid.wave_rest.len();
        assert_eq!(grid.neb_line_kernels.len(), NEB_LINE_WAVELENGTHS_UM.len());

        for (line_idx, &lam0_um) in NEB_LINE_WAVELENGTHS_UM.iter().enumerate() {
            let kernel = &grid.neb_line_kernels[line_idx];
            assert!(
                kernel.len() >= 9,
                "Nebular line {lam0_um} um should be well-resolved on wave_rest, got {} points",
                kernel.len()
            );

            // Reconstruct dense L_nu vector for a unit-luminosity (1 erg/s) line and integrate
            // with the exact same trapezoidal rule over dnu_rest used in SED bolometric integrals.
            let mut l_nu = vec![0.0_f64; n];
            for &(j, w) in kernel {
                l_nu[j] = w;
            }
            let mut integral = 0.0;
            for j in 0..(n - 1) {
                integral += 0.5 * (l_nu[j] + l_nu[j + 1]) * grid.dnu_rest[j];
            }
            assert!(
                (integral - 1.0).abs() < 1e-12,
                "Nebular line {lam0_um} um violates flux conservation: discrete trapz = {integral:.12}"
            );
        }
    }

    #[test]
    fn batch42_prospector_golden_parity() {
        // 1. Precomputed Planck/blanketing SSP basis vs direct fsps_ssp_l_nu_per_msun
        let req = ProspectorRunRequest::from_preset("dusty_agn_host");
        let grid = static_sed_grid();
        let bins = compute_sfh_bins(&req);
        let ssp = PresummedSfhSsp::new(&bins, 1.0, req.logzsol);
        for (j, &lam) in grid.wave_rest.iter().enumerate() {
            let (ly, lo) = ssp.eval_young_old_at(j, grid);
            let mut ref_y = 0.0;
            let mut ref_o = 0.0;
            for bin in &bins {
                integrate_sfh_bin_segments(
                    bin.lookback_start_gyr,
                    bin.lookback_end_gyr,
                    |age_gyr, frac, is_young| {
                        let l_bin = bin.mass_formed_msun
                            * frac
                            * fsps_ssp_l_nu_per_msun(lam, age_gyr, req.logzsol);
                        if is_young {
                            ref_y += l_bin;
                        } else {
                            ref_o += l_bin;
                        }
                    },
                );
            }
            assert!(
                (ly - ref_y).abs() <= 1e-12 * ref_y.abs().max(1.0),
                "young SSP mismatch at lam={lam}: got {ly}, ref {ref_y}"
            );
            assert!(
                (lo - ref_o).abs() <= 1e-12 * ref_o.abs().max(1.0),
                "old SSP mismatch at lam={lam}: got {lo}, ref {ref_o}"
            );
        }

        // 2. Precomputed nebular line dust basis vs direct kriek_conroy_tau
        let line_dust2 = req.dust2 * (1.0 + 0.5 * req.dust1_fraction);
        let eb_diff = (0.85 - 1.9 * req.dust_index).max(0.0);
        for (line_idx, &lam0_um) in NEB_LINE_WAVELENGTHS_UM.iter().enumerate() {
            let (kc, bs, ln_l) = grid.neb_line_dust_basis[line_idx];
            let fast_tau = (line_dust2 / 4.05) * (kc + eb_diff * bs) * (req.dust_index * ln_l).exp();
            let ref_tau = kriek_conroy_tau(lam0_um, line_dust2, req.dust_index);
            assert!(
                (fast_tau - ref_tau).abs() <= 1e-12 * ref_tau.abs().max(1.0),
                "nebular tau mismatch at lam={lam0_um}: got {fast_tau}, ref {ref_tau}"
            );
        }

        // 3. DelayedTau SFH + full studio run (LM + posterior + script export)
        let mut dt_req = ProspectorRunRequest::from_preset("star_forming_disk");
        dt_req.sfh_model = ProspectorSfhModel::DelayedTau;
        let resp = run_prospector_studio(&dt_req);
        assert_eq!(resp.sfh_bins.len(), 7);
        assert_eq!(resp.posterior.len(), 5);
        assert!(resp.derived.l_bol_lsun.is_finite() && resp.derived.l_bol_lsun > 0.0);
        assert!(resp.run_prospector_py.contains("OBS_MAGGIES = np.array(["));
    }

    // --- Exported run_prospector.py must describe the native model (audit r3) ---

    fn sdss_point(id: &str, flux: f64, err: f64) -> ObservedPhotometryPoint {
        ObservedPhotometryPoint { filter_id: id.to_string(), flux_ujy: flux, flux_err_ujy: err }
    }

    #[test]
    fn r3_continuity_script_uses_native_five_bins_and_four_ratios() {
        let req = ProspectorRunRequest::from_preset("star_forming_disk");
        assert_eq!(req.sfh_model, ProspectorSfhModel::ContinuityLeja19);
        let res = run_prospector_studio(&req);
        let py = &res.run_prospector_py;
        assert!(py.contains(r#"model_params["agebins"]["N"] = 5"#));
        assert!(py.contains(r#"model_params["mass"]["N"] = 5"#));
        assert!(py.contains(r#"model_params["logsfr_ratios"]["N"] = 4"#));
        assert!(py.contains("    return FastStepBasis(zcontinuous=1)"), "binned SFH needs FastStepBasis");
        assert!(py.contains("mean=np.zeros(4), scale=np.full(4, 0.3), df=np.full(4, 2)"));
        // agebins come from the same edges the native engine evaluated
        assert_eq!(res.sfh_bins.len(), 5);
        let log_yr = |gyr: f64| if gyr == 0.0 { 0.0 } else { (gyr * 1.0e9).log10() };
        for b in &res.sfh_bins {
            let pair = format!("[{:.6}, {:.6}]", log_yr(b.lookback_start_gyr), log_yr(b.lookback_end_gyr));
            assert!(py.contains(&pair), "missing agebin {pair}");
        }
        assert!(py.contains(r#"model_params["logmass"] = {"#));
    }

    #[test]
    fn r3_exported_continuity_ratios_reproduce_native_bin_masses() {
        // prospect.models.transforms.logsfr_ratios_to_masses on the exported agebins:
        // coeff_i = prod(dt[1..=i]) / (prod(sratio[..i]) * prod(dt[..i])), M_i = 10**logmass * coeff_i / sum.
        let mut req = ProspectorRunRequest::from_preset("star_forming_disk");
        req.logsfr_ratios = [0.4, -0.3, 0.7, -1.1];
        let bins = run_prospector_studio(&req).sfh_bins;
        let edges = continuity_edges_gyr(req.redshift);
        let log_edge = |i: usize| if i == 0 { 0.0 } else { (edges[i] * 1.0e9).log10() };
        let dt: Vec<f64> =
            (0..5).map(|i| 10f64.powf(log_edge(i + 1)) - 10f64.powf(log_edge(i))).collect();
        let coeffs: Vec<f64> = (0..5)
            .map(|i| {
                let sr: f64 = req.logsfr_ratios[..i].iter().map(|r| 10f64.powf(*r)).product();
                let num: f64 = dt[1..=i].iter().product();
                let den: f64 = dt[..i].iter().product();
                num / (sr * den)
            })
            .collect();
        let total = 10f64.powf(req.log_mass);
        let csum: f64 = coeffs.iter().sum();
        for (b, c) in bins.iter().zip(&coeffs) {
            let upstream = total * c / csum;
            // only difference: upstream's youngest bin starts at 1 yr, not 0
            assert!((b.mass_formed_msun / upstream - 1.0).abs() < 1e-6, "{} vs {upstream}", b.mass_formed_msun);
        }
    }

    #[test]
    fn r3_uppercase_filter_id_is_validated_and_fitted() {
        let req = ProspectorRunRequest {
            observed_photometry: vec![sdss_point("SDSS_G0", 40.0, 2.0)],
            ..Default::default()
        };
        assert_eq!(req.observed_photometry_error(), None);
        let res = run_prospector_studio(&req);
        assert_eq!(res.photometry.iter().filter(|b| b.is_observed).count(), 1);
    }

    #[test]
    fn r3_delayed_tau_script_sets_linear_mass_not_dead_logmass() {
        let mut req = ProspectorRunRequest::from_preset("star_forming_disk");
        req.sfh_model = ProspectorSfhModel::DelayedTau;
        req.log_mass = 10.42;
        req.tau_gyr = 0.05; // native lower bound must sit inside the exported prior
        let py = run_prospector_studio(&req).run_prospector_py;
        assert!(py.contains(r#"TemplateLibrary["parametric_sfh"]"#));
        assert!(py.contains("    return CSPSpecBasis(zcontinuous=1)"));
        assert!(!py.contains("logmass"), "parametric_sfh has no logmass parameter");
        assert!(py.contains(r#"model_params["mass"]["init"] = 10.0**10.420"#));
        assert!(py.contains(r#"model_params["tau"]["init"] = 0.050"#));
        assert!(py.contains("priors.LogUniform(mini=0.05, maxi=20.0)"));
    }

    #[test]
    fn r3_script_ties_dust1_to_dust_ratio_and_frees_gas_logz() {
        let mut req = ProspectorRunRequest::from_preset("dusty_agn_host");
        req.dust1_fraction = 1.3;
        req.add_neb_emission = true;
        req.fagn = 1e-6; // below the template LogUniform floor
        let py = run_prospector_studio(&req).run_prospector_py;
        assert!(py.contains(r#"model_params["dust_ratio"] = {"N": 1, "isfree": False, "init": 1.300}"#));
        assert!(py.contains("\"depends_on\": transforms.dustratio_to_dust1"));
        assert!(!py.contains("dust1_fraction"), "prospect ignores a dust1_fraction key");
        assert!(py.contains(r#"model_params["gas_logz"].pop("depends_on", None)"#));
        assert!(py.contains(r#"model_params["fagn"]["init"] = 1.0000e-6"#));
        assert!(py.contains("priors.LogUniform(mini=1.0000e-6, maxi=3.0)"));
    }

    #[test]
    fn r3_script_targets_prospector_1x_api_with_working_dynesty_kwargs() {
        let py = run_prospector_studio(&ProspectorRunRequest::default()).run_prospector_py;
        // 1.x fit_model(obs, model, sps, ..., dynesty=True); its sampler kwarg is nested_sample
        assert!(py.contains("\"dynesty\": True"));
        assert!(py.contains("\"nested_sample\": \"rwalk\""));
        assert!(!py.contains("nested_method"), "nested_method is not a Prospector kwarg");
        assert!(py.contains("if \"dynesty\" not in inspect.signature(fit_model).parameters:"));
        assert!(py.contains("astro-prospector<2"));
        assert!(py.contains("if int(dynesty.__version__.split(\".\")[0]) >= 3:"));
        let hint = detect_prospector_bridge().install_hint;
        assert!(hint.contains("'astro-prospector<2'") && hint.contains("astro-sedpy"), "{hint}");
        assert!(hint.contains("'dynesty<3'"), "{hint}");
        assert!(!hint.contains("python-fsps") && !hint.contains(" sedpy"), "{hint}");
    }

    #[test]
    fn r3_observed_photometry_validated_before_cap_and_keeps_negative_flux() {
        let mut pts: Vec<ObservedPhotometryPoint> =
            (0..66).map(|_| sdss_point("sdss_u0", f64::NAN, 1.0)).collect();
        pts.push(sdss_point("sdss_g0", 20.0, 1.0));
        pts.push(sdss_point("sdss_r0", 25.0, 1.0));
        pts.push(sdss_point("sdss_i0", 30.0, 1.0));
        pts.push(sdss_point("sdss_z0", -0.5, 1.0));
        let req = ProspectorRunRequest { observed_photometry: pts, ..Default::default() };
        let res = run_prospector_studio(&req);
        assert_eq!(res.photometry.iter().filter(|b| b.is_observed).count(), 4);
        let z = res.photometry.iter().find(|b| b.filter_id == "sdss_z0").unwrap();
        assert!(z.is_observed);
        assert_eq!(z.obs_flux_ujy, -0.5);
        assert!((z.residual_sigma - (-0.5 - z.model_flux_ujy)).abs() < 1e-12);
        assert!(res.run_prospector_py.contains("-1.377031e-10,"), "negative maggies kept");
        assert!(res.derived.chi2.is_finite());
        for p in &res.posterior {
            assert!(p.p16.is_finite() && p.p84.is_finite());
        }
    }

    #[test]
    fn r3_observed_photometry_error_reports_bad_or_unknown_points() {
        let ok = ProspectorRunRequest {
            observed_photometry: vec![sdss_point("SDSS_G0", -1.0, 2.0)],
            ..Default::default()
        };
        assert_eq!(ok.observed_photometry_error(), None);
        assert_eq!(ProspectorRunRequest::default().observed_photometry_error(), None);

        let bogus = ProspectorRunRequest {
            observed_photometry: vec![sdss_point("sdss_g0", 1.0, 1.0), sdss_point("F444W", 1.0, 1.0)],
            ..Default::default()
        };
        let msg = bogus.observed_photometry_error().unwrap();
        assert!(msg.contains("F444W") && msg.contains("jwst_f444w"), "{msg}");

        let bad = ProspectorRunRequest {
            observed_photometry: vec![sdss_point("sdss_g0", 1.0, 0.0)],
            ..Default::default()
        };
        assert!(bad.observed_photometry_error().unwrap().contains("1 observed_photometry point"));

        let many = ProspectorRunRequest {
            observed_photometry: (0..65).map(|_| sdss_point("sdss_g0", 1.0, 1.0)).collect(),
            ..Default::default()
        };
        assert!(many.observed_photometry_error().unwrap().contains("at most 64"));
        let dup = ProspectorRunRequest {
            observed_photometry: vec![sdss_point("sdss_g0", 1.0, 1.0), sdss_point("SDSS_G0", 2.0, 1.0)],
            ..Default::default()
        };
        assert!(dup.observed_photometry_error().unwrap().contains("duplicate filter_id(s): SDSS_G0"));
    }

    #[test]
    fn r3_posterior_percentiles_are_exact_map_plus_minus_sigma() {
        let req = ProspectorRunRequest {
            observed_photometry: vec![
                sdss_point("galex_NUV", 8.0, 0.8),
                sdss_point("sdss_g0", 60.0, 2.0),
                sdss_point("sdss_r0", 90.0, 3.0),
                sdss_point("twomass_Ks", 150.0, 8.0),
                sdss_point("jwst_f444w", 120.0, 6.0),
                sdss_point("jwst_f1500w", 40.0, 6.0),
            ],
            ..Default::default()
        };
        let a = run_prospector_studio(&req);
        let b = run_prospector_studio(&ProspectorRunRequest { seed: req.seed + 977, ..req.clone() });
        let mut interior = 0;
        for (pa, pb) in a.posterior.iter().zip(&b.posterior) {
            assert_eq!(pa.p50, pa.best_fit, "{}: p50 must equal the MAP", pa.name);
            assert_eq!((pa.p16, pa.p50, pa.p84), (pb.p16, pb.p50, pb.p84), "no RNG in the posterior");
            assert!(pa.p16 <= pa.p50 && pa.p50 <= pa.p84);
            if (pa.p84 - pa.p16 - 2.0 * pa.sigma).abs() < 1e-12 {
                interior += 1;
            }
        }
        assert!(interior >= 3, "most parameters sit away from bounds");
    }

    /// Writes exported scripts for `scripts/tests/test_prospector_export_v1.py` when
    /// `CGS_PROSPECTOR_SCRIPT_DIR` is set (that test imports them under real prospect 1.x).
    #[test]
    fn r3_dump_scripts_for_python_check() {
        let Ok(dir) = std::env::var("CGS_PROSPECTOR_SCRIPT_DIR") else { return };
        std::fs::create_dir_all(&dir).unwrap();
        let mut tau = ProspectorRunRequest::from_preset("star_forming_disk");
        tau.sfh_model = ProspectorSfhModel::DelayedTau;
        tau.add_neb_emission = true;
        tau.dust1_fraction = 0.8;
        let mut cont = ProspectorRunRequest::from_preset("dusty_agn_host");
        cont.add_neb_emission = true;
        cont.observed_photometry =
            vec![sdss_point("sdss_g0", 40.0, 2.0), sdss_point("sdss_z0", -0.5, 1.0)];
        for (name, req) in [("continuity", cont), ("delayed_tau", tau)] {
            let py = run_prospector_studio(&req).run_prospector_py;
            std::fs::write(format!("{dir}/run_prospector_{name}.py"), py).unwrap();
        }
    }

    // --- Issue #1609: Prospector native model audit r3 follow-ups ---

    #[test]
    fn r3_continuity_edges_follow_leja19_adjust_continuity_agebins() {
        for z in [0.15, 1.0, 2.5, 6.2, 12.0] {
            let t_univ = prospector_age_of_universe_gyr(z);
            let e = continuity_edges_gyr(z);
            assert_eq!(e[0], 0.0);
            assert!((e[1] - 0.03).abs() < 1e-12, "z={z}: bin 0 upper edge must be 30 Myr, got {}", e[1]);
            assert!((e[2] - 0.10).abs() < 1e-12, "z={z}: bin 1 upper edge must be 100 Myr, got {}", e[2]);
            assert!(
                (e[4] - 0.85 * t_univ).abs() < 1e-12,
                "z={z}: penultimate edge must be 0.85*t_univ ({}), got {}",
                0.85 * t_univ,
                e[4]
            );
            assert!((e[5] - t_univ).abs() < 1e-12);
            // Log-spaced interior edge between 0.10 Gyr and 0.85*t_univ:
            let expected_mid = (0.10 * 0.85 * t_univ).sqrt();
            assert!(
                (e[3] - expected_mid).abs() < 1e-12,
                "z={z}: interior edge must be log-spaced ({expected_mid}), got {}",
                e[3]
            );
            for w in e.windows(2) {
                assert!(w[1] > w[0], "z={z}: edges must be strictly increasing: {e:?}");
            }
        }
    }

    #[test]
    fn r3_presummed_ssp_integrates_across_wide_bin_not_midpoint() {
        // Wide old bin [1.0, 10.0] Gyr where midpoint evaluation underestimates light by ~20-30%.
        let bin = ProspectorSfhBin {
            lookback_start_gyr: 1.0,
            lookback_end_gyr: 10.0,
            lookback_mid_gyr: 5.5,
            sfr_msun_yr: 1.0e10 / 9.0e9,
            mass_formed_msun: 1.0e10,
            mass_fraction: 1.0,
        };
        let grid = static_sed_grid();
        let logzsol = 0.0;
        let ssp = PresummedSfhSsp::new(std::slice::from_ref(&bin), 1.0, logzsol);

        // Pick an optical wavelength (~0.55 um) and compare against 2000-point linear quadrature.
        let j = grid
            .wave_rest
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| (*a - 0.55).abs().total_cmp(&(*b - 0.55).abs()))
            .unwrap()
            .0;
        let lam = grid.wave_rest[j];
        let (ly, lo) = ssp.eval_young_old_at(j, grid);
        assert_eq!(ly, 0.0, "bin [1, 10] Gyr has no stars <= 15 Myr");

        let n_quad = 2000usize;
        let dt = (bin.lookback_end_gyr - bin.lookback_start_gyr) / (n_quad as f64);
        let mut exact_avg = 0.0;
        for k in 0..n_quad {
            let t = bin.lookback_start_gyr + (k as f64 + 0.5) * dt;
            exact_avg += fsps_ssp_l_nu_per_msun(lam, t, logzsol) * dt;
        }
        exact_avg /= bin.lookback_end_gyr - bin.lookback_start_gyr;
        let exact_l = bin.mass_formed_msun * exact_avg;
        let midpoint_l = bin.mass_formed_msun * fsps_ssp_l_nu_per_msun(lam, bin.lookback_mid_gyr, logzsol);

        let rel_err = (lo - exact_l).abs() / exact_l;
        assert!(
            rel_err < 5e-3,
            "Log-subsampled SSP should match 2000-pt integral within 0.5%, got rel_err={rel_err:.4e}"
        );
        assert!(
            lo > midpoint_l * 1.15,
            "Bin-integrated light ({lo:.3e}) must exceed biased midpoint ({midpoint_l:.3e}) by >15%"
        );
    }

    #[test]
    fn r3_delayed_tau_has_young_birth_cloud_bin_for_old_galaxies() {
        let mut req_no_bc = ProspectorRunRequest {
            sfh_model: ProspectorSfhModel::DelayedTau,
            tage_gyr: 5.0,
            tau_gyr: 3.0,
            dust2: 0.8,
            dust1_fraction: 0.0,
            add_neb_emission: false,
            fagn: 0.0,
            ..Default::default()
        };
        let mut req_with_bc = req_no_bc.clone();
        req_with_bc.dust1_fraction = 1.5;

        let res_no = run_prospector_studio(&req_no_bc);
        let res_bc = run_prospector_studio(&req_with_bc);

        assert_eq!(res_no.sfh_bins[0].lookback_start_gyr, 0.0);
        assert!((res_no.sfh_bins[0].lookback_end_gyr - BIRTH_CLOUD_AGE_GYR).abs() < 1e-12);
        assert!(res_no.sfh_bins[0].mass_formed_msun > 0.0);

        // Birth-cloud dust must attenuate FUV stellar flux even at tage = 5 Gyr.
        let fuv_no = res_no.photometry.iter().find(|b| b.filter_id == "galex_FUV").unwrap().model_flux_ujy;
        let fuv_bc = res_bc.photometry.iter().find(|b| b.filter_id == "galex_FUV").unwrap().model_flux_ujy;
        assert!(
            fuv_bc < fuv_no * 0.85,
            "Delayed-tau at tage=5 Gyr must apply birth-cloud dust to [0, 15 Myr] bin: no_bc={fuv_no:.3e}, with_bc={fuv_bc:.3e}"
        );

        // Also check sum of bin mass fractions == 1.0.
        req_no_bc.tage_gyr = 8.0;
        let bins = compute_sfh_bins(&req_no_bc);
        let frac_sum: f64 = bins.iter().map(|b| b.mass_fraction).sum();
        assert!((frac_sum - 1.0).abs() < 1e-12, "DelayedTau mass fractions must sum to 1, got {frac_sum}");
    }

    #[test]
    fn r3_birth_cloud_attenuation_matches_fsps_power_law_without_bump() {
        let grid = static_sed_grid();
        for (j, &wave_um) in grid.wave_rest.iter().enumerate() {
            let lam = wave_um.clamp(0.0912, 30.0);
            let expected = (lam / 0.55).powf(FSPS_DUST1_INDEX);
            let rel = (grid.tau_bc_unit[j] - expected).abs() / expected;
            assert!(
                rel < 1e-12,
                "tau_bc_unit at {wave_um} um must match FSPS (lam/0.55)^-1.0: got {}, expected {}",
                grid.tau_bc_unit[j],
                expected
            );
        }
        // Exported script must declare the same dust1_index = -1.0.
        let py = run_prospector_studio(&ProspectorRunRequest::default()).run_prospector_py;
        assert!(py.contains(r#"model_params["dust1_index"] = {"N": 1, "isfree": False, "init": -1.0}"#));
    }

    #[test]
    fn r3_laplace_prior_is_request_independent() {
        // Generate noiseless observed photometry from a known galaxy.
        let truth = ProspectorRunRequest {
            log_mass: 10.6,
            logzsol: -0.2,
            dust2: 0.6,
            dust_index: -0.2,
            fagn: 0.05,
            ..Default::default()
        };
        let truth_res = run_prospector_studio(&truth);
        let obs_pts: Vec<ObservedPhotometryPoint> = truth_res
            .photometry
            .iter()
            .map(|b| ObservedPhotometryPoint {
                filter_id: b.filter_id.clone(),
                flux_ujy: b.model_flux_ujy,
                flux_err_ujy: (b.model_flux_ujy * 0.05).max(1e-6),
            })
            .collect();

        // Two fits on the EXACT same observations from very different initial guesses must
        // optimize the same posterior and converge to the same MAP (not pulled to req.*).
        let req_lo = ProspectorRunRequest {
            log_mass: 9.8,
            dust2: 0.2,
            fagn: 0.01,
            observed_photometry: obs_pts.clone(),
            ..truth.clone()
        };
        let req_hi = ProspectorRunRequest {
            log_mass: 11.4,
            dust2: 1.2,
            fagn: 0.20,
            observed_photometry: obs_pts,
            ..truth
        };
        let res_lo = run_prospector_studio(&req_lo);
        let res_hi = run_prospector_studio(&req_hi);

        let get_map = |res: &ProspectorRunResponse, name: &str| {
            res.posterior.iter().find(|p| p.name == name).unwrap().best_fit
        };
        assert!(
            (get_map(&res_lo, "log_mass") - get_map(&res_hi, "log_mass")).abs() < 0.05,
            "log_mass MAP must not depend on initial guess: {} vs {}",
            get_map(&res_lo, "log_mass"),
            get_map(&res_hi, "log_mass")
        );
        assert!(
            (get_map(&res_lo, "dust2") - get_map(&res_hi, "dust2")).abs() < 0.05,
            "dust2 MAP must not depend on initial guess: {} vs {}",
            get_map(&res_lo, "dust2"),
            get_map(&res_hi, "dust2")
        );

        // With a single very noisy band (likelihood ~ 0), MAP must relax toward the fixed prior,
        // NOT stay glued to req.log_mass = 12.2.
        let uninformative = ProspectorRunRequest {
            log_mass: 12.2,
            observed_photometry: vec![sdss_point("sdss_r0", 1.0, 1.0e9)],
            ..Default::default()
        };
        let res_uninf = run_prospector_studio(&uninformative);
        let mass_map = get_map(&res_uninf, "log_mass");
        assert!(
            (mass_map - 9.5).abs() < 0.5,
            "With uninformative data, MAP must relax toward fixed prior mean (9.5), got {mass_map:.3}"
        );
    }

    #[test]
    fn r3_nebular_case_b_lya_sii_6731_and_ir_energy_balance() {
        // 1. Dust-free low-z galaxy: verify Case B Ly-alpha/H-alpha = 8.11 and [S II] 6731 presence.
        let req_nodust = ProspectorRunRequest {
            redshift: 0.01,
            dust2: 0.0,
            fagn: 0.0,
            add_neb_emission: true,
            ..Default::default()
        };
        let fwd_nodust = evaluate_forward_sed(&req_nodust);
        let grid = static_sed_grid();
        let dl_cm = prospector_luminosity_distance_mpc(req_nodust.redshift) * MPC_CM;
        let zp1 = 1.0 + req_nodust.redshift;
        let ujy_to_lnu = (JY_TO_CGS * 1.0e-6) * (4.0 * PI * dl_cm * dl_cm) / zp1;

        let integrate_line_lum = |lam_lo: f64, lam_hi: f64| -> f64 {
            let mut sum = 0.0;
            for j in 0..(grid.wave_rest.len() - 1) {
                let w0 = grid.wave_rest[j];
                let w1 = grid.wave_rest[j + 1];
                if w0 >= lam_lo && w1 <= lam_hi {
                    let l0 = fwd_nodust.sed[j].nebular_flux_ujy * ujy_to_lnu;
                    let l1 = fwd_nodust.sed[j + 1].nebular_flux_ujy * ujy_to_lnu;
                    sum += 0.5 * (l0 + l1) * grid.dnu_rest[j];
                }
            }
            sum
        };

        // Ly-alpha at 0.1216 um (with tiny IGM transmission adjustment at z=0.01)
        let l_lya = integrate_line_lum(0.119, 0.124);
        let l_ha_obs = fwd_nodust.halpha_flux_cgs * 4.0 * PI * dl_cm * dl_cm;
        let lya_ha = l_lya / l_ha_obs.max(1e-30);
        assert!(
            (lya_ha - 8.11).abs() < 0.25,
            "Intrinsic Ly-alpha/H-alpha must follow Case B (~8.11), got {lya_ha:.3}"
        );

        // [S II] 6731 must be resolved and present in nebular_flux_ujy.
        let j_6731 = grid
            .wave_rest
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| (*a - 0.6731).abs().total_cmp(&(*b - 0.6731).abs()))
            .unwrap()
            .0;
        assert!(
            (grid.wave_rest[j_6731] - 0.6731).abs() < 1e-5,
            "Rest wavelength grid must resolve [S II] 6731"
        );
        assert!(
            fwd_nodust.sed[j_6731].nebular_flux_ujy > 0.0,
            "[S II] 6731 nebular flux must be positive"
        );
        // Combined [S II] 6717+6731 luminosity should be (0.22 + 0.22/1.32) * L(H-alpha).
        let l_sii_doublet = integrate_line_lum(0.664, 0.682);
        let expected_sii_ratio = 0.22 + 0.22 / 1.32;
        assert!(
            (l_sii_doublet / l_ha_obs - expected_sii_ratio).abs() < 0.01,
            "Expected [S II] 6717+6731 / H-alpha = {expected_sii_ratio:.4}, got {:.4}",
            l_sii_doublet / l_ha_obs
        );

        // 2. Dust-absorbed nebular line luminosity must be added to IR energy balance.
        let req_dust_neb = ProspectorRunRequest {
            redshift: 0.15,
            dust2: 1.0,
            dust1_fraction: 1.0,
            fagn: 0.0,
            add_neb_emission: true,
            ..Default::default()
        };
        let mut req_dust_noneb = req_dust_neb.clone();
        req_dust_noneb.add_neb_emission = false;

        let fwd_neb = evaluate_forward_sed(&req_dust_neb);
        let fwd_noneb = evaluate_forward_sed(&req_dust_noneb);
        let delta_l_ir_lsun = fwd_neb.l_ir_lsun - fwd_noneb.l_ir_lsun;

        // Compute exact expected absorbed nebular line luminosity analytically.
        let cache = ForwardSedCache::new(&req_dust_neb);
        let l_ha_int = 1.85e41 * cache.base_sfr_young_msun_yr;
        let ratios = nebular_line_ratios_rel_ha(req_dust_neb.gas_logu, req_dust_neb.gas_logz);
        let line_dust2 = req_dust_neb.dust2 * (1.0 + 0.5 * req_dust_neb.dust1_fraction);
        let expected_abs_erg_s: f64 = NEB_LINE_WAVELENGTHS_UM
            .iter()
            .zip(&ratios)
            .map(|(&lam0, &rel)| {
                let tau = kriek_conroy_tau(lam0, line_dust2, req_dust_neb.dust_index);
                l_ha_int * rel * (1.0 - (-tau).exp())
            })
            .sum();
        let expected_delta_lsun = expected_abs_erg_s / L_SUN_CGS;
        assert!(
            delta_l_ir_lsun > 0.0
                && (delta_l_ir_lsun - expected_delta_lsun).abs() / expected_delta_lsun < 1e-10,
            "IR energy balance must include dust-absorbed nebular lines: got delta={delta_l_ir_lsun:.6e} vs expected={expected_delta_lsun:.6e}"
        );
    }
}
