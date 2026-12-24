//! Bagpipes Spectro-Photometric Galaxy Studio (Carnall et al. 2018, 2019).
//!
//! Run uses a built-in preview model (`engine_used = "builtin_rust"`), not upstream Bagpipes:
//! - Analytic SSPs (two blackbodies with age/metallicity scalings and Gaussian absorption dips,
//!   not the BC03 grids Bagpipes uses), double-power-law (`dblplaw`, Carnall+18 Eq. 10) and
//!   delayed-tau (`delayed`) star formation histories, hand-set nebular line ratios scaled with
//!   `log U` and Z, Calzetti et al. (2000) and Salim et al. (2018) attenuation with a birth-cloud
//!   `eta` factor, Madau (1995) Lyman-alpha/beta/gamma IGM blanketing with an approximate (not
//!   Madau) Lyman-continuum term (upstream Bagpipes uses Inoue et al. 2014), and analytic
//!   `sigma_v` broadening. Numbers are qualitative.
//! - Mock spectrum + photometry with seeded Gaussian noise and a Laplace (Fisher-matrix) posterior
//!   summary of the preview model's free parameters (16th / 50th / 84th percentiles), mass-weighted
//!   age, formation redshift and quenching timescale.
//! - `run_bagpipes.py` generator (`bagpipes.galaxy`, `bagpipes.fit`, `fit_instructions`) with the
//!   matching mock data files, and ADS BibTeX (`Carnall2018MNRAS.480.4379C`,
//!   `Carnall2019MNRAS.490..417C`). Running that script is the upstream path.

use crate::cosmology::{
    planck18_cosmic_age_gyr, planck18_luminosity_distance_mpc, planck18_redshift_from_cosmic_age,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::{LN_10, PI};
use std::fmt::Write as _;
use std::sync::OnceLock;

/// Speed of light in km/s.
const C_KMS: f64 = 299_792.458;
/// Speed of light in Angstrom/s.
const C_ANGSTROM_S: f64 = 2.997_924_58e18;
/// Solar luminosity in erg/s.
const L_SUN_ERG_S: f64 = 3.828e33;
/// Megaparsec in cm.
const MPC_CM: f64 = 3.085_677_581e24;

/// Star formation history parameterization supported by Bagpipes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BagpipesSfhKind {
    DoublePowerLaw,
    DelayedTau,
}

impl BagpipesSfhKind {
    pub fn label(self) -> &'static str {
        match self {
            Self::DoublePowerLaw => "Double Power-Law",
            Self::DelayedTau => "Delayed-tau",
        }
    }
}

/// Dust attenuation law supported by Bagpipes.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BagpipesDustLaw {
    Calzetti,
    Salim,
}

/// Input parameters for a Bagpipes spectro-photometric forward model & posterior run.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct BagpipesRunRequest {
    /// Optional preset identifier (`quiescent_z1`, `star_forming_z2`, `post_starburst_z07`, `jwst_highz_z6`, `custom`).
    pub preset_id: String,
    /// Galaxy redshift z.
    pub redshift: f64,
    /// Star formation history model (`double_power_law` or `delayed_tau`).
    pub sfh_kind: BagpipesSfhKind,
    /// Log10 of total stellar mass formed in M_sun.
    pub log10_mass_formed: f64,
    /// Stellar metallicity in solar units Z / Z_sun (0.02 .. 2.5).
    pub metallicity_zsun: f64,
    /// Peak cosmic time tau in Gyr (double power-law) or e-folding timescale tau in Gyr (delayed-tau).
    pub tau_gyr: f64,
    /// Falling power-law slope alpha (double power-law SFH).
    pub alpha: f64,
    /// Rising power-law slope beta (double power-law SFH).
    pub beta: f64,
    /// Age since onset of star formation in Gyr (delayed-tau SFH).
    pub age_gyr: f64,
    /// Include nebular continuum & line emission.
    pub include_nebular: bool,
    /// Nebular ionization parameter log10(U) (-4.0 .. -1.0).
    pub log_u: f64,
    /// Dust attenuation law (`calzetti` or `salim`).
    pub dust_law: BagpipesDustLaw,
    /// V-band dust attenuation A_V in magnitudes.
    pub av_mag: f64,
    /// Salim (2018) slope deviation delta (-0.6 .. +0.4).
    pub salim_delta: f64,
    /// Salim (2018) 2175 A UV bump strength B (0.0 .. 5.0).
    pub salim_bump: f64,
    /// Multiplicative birth-cloud dust factor eta for stars < 10 Myr & nebular emission.
    pub dust_eta: f64,
    /// Stellar velocity dispersion sigma_v in km/s (30 .. 500).
    pub velocity_dispersion_kms: f64,
    /// Spectroscopic S/N per pixel for mock joint fit & posterior uncertainty estimation.
    pub spec_snr: f64,
    /// Photometric S/N for mock joint fit & posterior uncertainty estimation.
    pub phot_snr: f64,
    /// Deterministic RNG seed for mock observational realization.
    pub seed: u64,
}

impl Default for BagpipesRunRequest {
    fn default() -> Self {
        Self::preset("quiescent_z1")
    }
}

impl BagpipesRunRequest {
    /// Return a physically calibrated preset galaxy configuration.
    pub fn preset(id: &str) -> Self {
        match id {
            "star_forming_z2" => Self {
                preset_id: "star_forming_z2".to_string(),
                redshift: 2.10,
                sfh_kind: BagpipesSfhKind::DoublePowerLaw,
                log10_mass_formed: 10.35,
                metallicity_zsun: 0.45,
                tau_gyr: 2.40,
                alpha: 1.5,
                beta: 3.0,
                age_gyr: 1.80,
                include_nebular: true,
                log_u: -2.4,
                dust_law: BagpipesDustLaw::Salim,
                av_mag: 0.85,
                salim_delta: -0.15,
                salim_bump: 1.2,
                dust_eta: 2.0,
                velocity_dispersion_kms: 110.0,
                spec_snr: 18.0,
                phot_snr: 25.0,
                seed: 42,
            },
            "post_starburst_z07" => Self {
                preset_id: "post_starburst_z07".to_string(),
                redshift: 0.72,
                sfh_kind: BagpipesSfhKind::DoublePowerLaw,
                log10_mass_formed: 10.85,
                metallicity_zsun: 0.90,
                tau_gyr: 6.20,
                alpha: 35.0,
                beta: 4.5,
                age_gyr: 2.10,
                include_nebular: true,
                log_u: -3.2,
                dust_law: BagpipesDustLaw::Calzetti,
                av_mag: 0.35,
                salim_delta: 0.0,
                salim_bump: 0.0,
                dust_eta: 1.5,
                velocity_dispersion_kms: 195.0,
                spec_snr: 24.0,
                phot_snr: 30.0,
                seed: 42,
            },
            "jwst_highz_z6" => Self {
                preset_id: "jwst_highz_z6".to_string(),
                redshift: 6.20,
                sfh_kind: BagpipesSfhKind::DelayedTau,
                log10_mass_formed: 9.25,
                metallicity_zsun: 0.12,
                tau_gyr: 0.25,
                alpha: 2.0,
                beta: 5.0,
                age_gyr: 0.35,
                include_nebular: true,
                log_u: -2.0,
                dust_law: BagpipesDustLaw::Salim,
                av_mag: 0.22,
                salim_delta: -0.25,
                salim_bump: 0.4,
                dust_eta: 1.5,
                velocity_dispersion_kms: 75.0,
                spec_snr: 14.0,
                phot_snr: 20.0,
                seed: 42,
            },
            _ => Self {
                preset_id: "quiescent_z1".to_string(),
                redshift: 1.15,
                sfh_kind: BagpipesSfhKind::DoublePowerLaw,
                log10_mass_formed: 11.10,
                metallicity_zsun: 1.15,
                tau_gyr: 2.10,
                alpha: 18.0,
                beta: 6.0,
                age_gyr: 3.40,
                include_nebular: true,
                log_u: -3.3,
                dust_law: BagpipesDustLaw::Calzetti,
                av_mag: 0.30,
                salim_delta: 0.0,
                salim_bump: 0.0,
                dust_eta: 2.0,
                velocity_dispersion_kms: 245.0,
                spec_snr: 22.0,
                phot_snr: 30.0,
                seed: 42,
            },
        }
    }

    /// Upper bound on `tau_gyr`: the peak time must precede observation for the double power
    /// law, while the delayed-tau e-folding time may exceed the age (the exported script's
    /// `delayed["tau"]` prior is (0.05, 10)).
    fn tau_max_gyr(&self, t_obs: f64) -> f64 {
        match self.sfh_kind {
            BagpipesSfhKind::DoublePowerLaw => (t_obs * 0.98).max(0.1),
            BagpipesSfhKind::DelayedTau => DELAYED_TAU_MAX_GYR,
        }
    }

    /// First field outside its static allowed range, as `"<name> must be in [lo, hi], got v"`.
    /// `tau_gyr` and `age_gyr` also depend on the cosmic age at `redshift`; those are clamped by
    /// [`Self::sanitized`] and reported in [`BagpipesRunResult::clamped`] instead.
    pub fn range_error(&self) -> Option<String> {
        let checks: [(&str, f64, (f64, f64)); 14] = [
            ("redshift", self.redshift, REDSHIFT_RANGE),
            ("log10_mass_formed", self.log10_mass_formed, LOG10_MASS_RANGE),
            ("metallicity_zsun", self.metallicity_zsun, METALLICITY_RANGE),
            ("tau_gyr", self.tau_gyr, (TAU_MIN_GYR, DELAYED_TAU_MAX_GYR)),
            ("alpha", self.alpha, SLOPE_RANGE),
            ("beta", self.beta, SLOPE_RANGE),
            ("log_u", self.log_u, LOG_U_RANGE),
            ("av_mag", self.av_mag, AV_RANGE),
            ("salim_delta", self.salim_delta, SALIM_DELTA_RANGE),
            ("salim_bump", self.salim_bump, SALIM_BUMP_RANGE),
            ("dust_eta", self.dust_eta, DUST_ETA_RANGE),
            ("velocity_dispersion_kms", self.velocity_dispersion_kms, VELDISP_RANGE),
            ("spec_snr", self.spec_snr, SPEC_SNR_RANGE),
            ("phot_snr", self.phot_snr, PHOT_SNR_RANGE),
        ];
        checks
            .iter()
            .find(|(_, v, (lo, hi))| !(lo..=hi).contains(&v))
            .map(|(name, v, (lo, hi))| format!("{name} must be in [{lo}, {hi}], got {v}"))
            .or_else(|| {
                (self.age_gyr.is_nan() || self.age_gyr < AGE_MIN_GYR)
                    .then(|| format!("age_gyr must be >= {AGE_MIN_GYR}, got {}", self.age_gyr))
            })
    }

    /// Clamp all physical parameters into safe, finite ranges.
    pub fn sanitized(&self) -> Self {
        let z = finite_clamp(self.redshift, REDSHIFT_RANGE.0, REDSHIFT_RANGE.1, 1.15);
        let t_obs = cosmic_age_gyr(z);
        let clean_preset: String = self
            .preset_id
            .trim()
            .chars()
            .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
            .take(64)
            .collect();
        Self {
            preset_id: if clean_preset.is_empty() {
                "custom".to_string()
            } else {
                clean_preset
            },
            redshift: z,
            sfh_kind: self.sfh_kind,
            log10_mass_formed: finite_clamp(self.log10_mass_formed, LOG10_MASS_RANGE.0, LOG10_MASS_RANGE.1, 10.8),
            metallicity_zsun: finite_clamp(self.metallicity_zsun, METALLICITY_RANGE.0, METALLICITY_RANGE.1, 1.0),
            tau_gyr: finite_clamp(self.tau_gyr, TAU_MIN_GYR, self.tau_max_gyr(t_obs), (t_obs * 0.45).max(0.1)),
            alpha: finite_clamp(self.alpha, SLOPE_RANGE.0, SLOPE_RANGE.1, 10.0),
            beta: finite_clamp(self.beta, SLOPE_RANGE.0, SLOPE_RANGE.1, 4.0),
            age_gyr: finite_clamp(self.age_gyr, AGE_MIN_GYR, (t_obs * 0.98).max(0.1), (t_obs * 0.55).max(0.1)),
            include_nebular: self.include_nebular,
            log_u: finite_clamp(self.log_u, LOG_U_RANGE.0, LOG_U_RANGE.1, -2.8),
            dust_law: self.dust_law,
            av_mag: finite_clamp(self.av_mag, AV_RANGE.0, AV_RANGE.1, 0.4),
            salim_delta: finite_clamp(self.salim_delta, SALIM_DELTA_RANGE.0, SALIM_DELTA_RANGE.1, 0.0),
            salim_bump: finite_clamp(self.salim_bump, SALIM_BUMP_RANGE.0, SALIM_BUMP_RANGE.1, 0.0),
            dust_eta: finite_clamp(self.dust_eta, DUST_ETA_RANGE.0, DUST_ETA_RANGE.1, 2.0),
            velocity_dispersion_kms: finite_clamp(self.velocity_dispersion_kms, VELDISP_RANGE.0, VELDISP_RANGE.1, 180.0),
            spec_snr: finite_clamp(self.spec_snr, SPEC_SNR_RANGE.0, SPEC_SNR_RANGE.1, 20.0),
            phot_snr: finite_clamp(self.phot_snr, PHOT_SNR_RANGE.0, PHOT_SNR_RANGE.1, 25.0),
            seed: self.seed,
        }
    }

    /// Names and values of fields that [`Self::sanitized`] changed, e.g. `"tau_gyr 5 -> 0.88"`.
    pub fn clamped_fields(&self, sanitized: &Self) -> Vec<String> {
        let pairs = [
            ("redshift", self.redshift, sanitized.redshift),
            ("log10_mass_formed", self.log10_mass_formed, sanitized.log10_mass_formed),
            ("metallicity_zsun", self.metallicity_zsun, sanitized.metallicity_zsun),
            ("tau_gyr", self.tau_gyr, sanitized.tau_gyr),
            ("alpha", self.alpha, sanitized.alpha),
            ("beta", self.beta, sanitized.beta),
            ("age_gyr", self.age_gyr, sanitized.age_gyr),
            ("log_u", self.log_u, sanitized.log_u),
            ("av_mag", self.av_mag, sanitized.av_mag),
            ("salim_delta", self.salim_delta, sanitized.salim_delta),
            ("salim_bump", self.salim_bump, sanitized.salim_bump),
            ("dust_eta", self.dust_eta, sanitized.dust_eta),
            ("velocity_dispersion_kms", self.velocity_dispersion_kms, sanitized.velocity_dispersion_kms),
            ("spec_snr", self.spec_snr, sanitized.spec_snr),
            ("phot_snr", self.phot_snr, sanitized.phot_snr),
        ];
        pairs
            .iter()
            .filter(|(_, raw, clean)| raw.to_bits() != clean.to_bits())
            .map(|(name, raw, clean)| format!("{name} {raw} -> {clean:.4}"))
            .collect()
    }
}

// Allowed ranges shared by `sanitized()` (clamp) and `range_error()` (server 400s).
const REDSHIFT_RANGE: (f64, f64) = (0.01, 12.0);
const LOG10_MASS_RANGE: (f64, f64) = (7.0, 12.5);
const METALLICITY_RANGE: (f64, f64) = (0.02, 2.5);
const TAU_MIN_GYR: f64 = 0.05;
const DELAYED_TAU_MAX_GYR: f64 = 10.0;
const AGE_MIN_GYR: f64 = 0.05;
const SLOPE_RANGE: (f64, f64) = (0.2, 100.0);
const LOG_U_RANGE: (f64, f64) = (-4.0, -1.0);
const AV_RANGE: (f64, f64) = (0.0, 4.0);
const SALIM_DELTA_RANGE: (f64, f64) = (-0.6, 0.4);
const SALIM_BUMP_RANGE: (f64, f64) = (0.0, 5.0);
const DUST_ETA_RANGE: (f64, f64) = (1.0, 4.0);
const VELDISP_RANGE: (f64, f64) = (30.0, 500.0);
const SPEC_SNR_RANGE: (f64, f64) = (3.0, 200.0);
const PHOT_SNR_RANGE: (f64, f64) = (5.0, 200.0);

/// Single point on the star formation history curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesSfhPoint {
    pub cosmic_time_gyr: f64,
    pub lookback_time_gyr: f64,
    pub sfr_msun_yr: f64,
    pub cumulative_mass_fraction: f64,
}

/// Single sample of the high-resolution rest/observed spectroscopic window.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesSpectrumPoint {
    pub lambda_rest_a: f64,
    pub lambda_obs_um: f64,
    pub flux_model_ujy: f64,
    pub flux_intrinsic_ujy: f64,
    pub flux_obs_ujy: f64,
    pub flux_err_ujy: f64,
    pub nebular_flux_ujy: f64,
}

/// Broadband filter photometry point (model vs mock observed).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesPhotometryPoint {
    pub band: String,
    pub filter_file: String,
    pub lambda_eff_um: f64,
    pub bandwidth_um: f64,
    pub flux_model_ujy: f64,
    pub flux_obs_ujy: f64,
    pub flux_err_ujy: f64,
    pub ab_mag_model: f64,
    pub ab_mag_obs: f64,
    pub residual_sigma: f64,
}

/// Posterior summary interval (16th / 50th / 84th percentile) for a fitted parameter.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesPosteriorParam {
    pub name: String,
    pub label: String,
    pub unit: String,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
    pub prior_min: f64,
    pub prior_max: f64,
    /// False when the data move chi^2 by less than 1 across the prior range (row = prior).
    #[serde(default)]
    pub constrained: bool,
}

/// High-level physical diagnostics derived from the SFH and SED.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesSummary {
    pub cosmic_age_gyr: f64,
    pub luminosity_distance_mpc: f64,
    pub log10_mstar_msun: f64,
    pub log10_mass_formed_msun: f64,
    pub return_fraction: f64,
    pub mass_weighted_age_gyr: f64,
    pub formation_redshift: f64,
    pub sfr_100myr_msun_yr: f64,
    pub log10_ssfr_yr: f64,
    pub normalized_sfr: f64,
    pub quenching_timescale_gyr: f64,
    pub quenching_state: String,
    pub dn4000: f64,
    pub hdelta_a_angstrom: f64,
    pub ew_halpha_angstrom: f64,
    pub ew_oiii_5007_angstrom: f64,
    pub uv_beta_slope: f64,
    pub chi2_spec: f64,
    pub chi2_phot: f64,
    pub chi2_reduced: f64,
}

/// Detection status for an optional local Python `bagpipes` installation (Dual-Engine bridge).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesEngineStatus {
    /// Active real-time forward-modeling engine (`native_rust`).
    pub active_engine: String,
    /// Whether a local Python `bagpipes` package was detected in `python3`.
    pub external_available: bool,
    /// Detected `bagpipes` package version, if installed locally.
    pub external_version: Option<String>,
    /// Python executable inspected on PATH, if found.
    pub python_executable: Option<String>,
    /// Short operational guidance for native vs local Python execution.
    pub note: String,
}

/// Probe the local environment for an optional Python `bagpipes` installation without executing
/// untrusted code or network requests. Uses a 60 s TTL cache keyed by `(preferred_python,
/// CGS_PYTHON, CGS_PYTHON_ENV, VIRTUAL_ENV, CONDA_PREFIX, PATH)` and bounds each subprocess probe
/// to 2.5 s with explicit kill/reap on timeout.
pub fn detect_local_bagpipes_engine_with_python(
    preferred_python: Option<&str>,
) -> BagpipesEngineStatus {
    use std::sync::{Mutex, OnceLock};
    use std::time::{Duration, Instant};

    const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);
    type CacheEntry = (String, Instant, BagpipesEngineStatus);
    static ENGINE_STATUS_CACHE: OnceLock<Mutex<Option<CacheEntry>>> = OnceLock::new();

    let cache_key = crate::subprocess_probe::python_env_cache_key(preferred_python);
    let cache = ENGINE_STATUS_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ref cached_key, ts, ref status)) = *guard {
            if *cached_key == cache_key && ts.elapsed() < PROBE_CACHE_TTL {
                return status.clone();
            }
        }
    }

    let status = probe_local_bagpipes_engine(preferred_python);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((cache_key, Instant::now(), status.clone()));
    }
    status
}

/// Probe the local environment for an optional Python `bagpipes` installation using the
/// configured Python environment (`CGS_PYTHON`, `VIRTUAL_ENV`, `CONDA_PREFIX`, `PATH`).
pub fn detect_local_bagpipes_engine() -> BagpipesEngineStatus {
    detect_local_bagpipes_engine_with_python(None)
}

fn probe_local_bagpipes_engine(preferred_python: Option<&str>) -> BagpipesEngineStatus {
    use std::process::Command;
    use std::time::Duration;

    const PROBE_TIMEOUT: Duration = Duration::from_millis(2500);
    const PROBE_CODE: &str = concat!(
        "import importlib.util, importlib.metadata\n",
        "spec = importlib.util.find_spec('bagpipes')\n",
        "if spec:\n",
        "    try:\n",
        "        print(importlib.metadata.version('bagpipes'))\n",
        "    except importlib.metadata.PackageNotFoundError:\n",
        "        print('installed')\n"
    );

    for (exe, isolate) in crate::subprocess_probe::resolve_python_candidates(preferred_python) {
        let mut cmd = Command::new(&exe);
        crate::subprocess_probe::apply_isolated_python_env(&mut cmd, isolate);
        cmd.args(["-c", PROBE_CODE]);
        let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            256,
            0,
        ) else {
            continue;
        };

        if output.status.success() {
            let exe_label = crate::subprocess_probe::sanitized_exe_label(&exe);
            let raw_stdout = String::from_utf8_lossy(&output.stdout);
            let ver: String = raw_stdout
                .trim()
                .chars()
                .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '_' | '+' | '-'))
                .take(32)
                .collect();
            if !ver.is_empty() {
                return BagpipesEngineStatus {
                    active_engine: "native_rust".to_string(),
                    external_available: true,
                    external_version: Some(ver.clone()),
                    python_executable: Some(exe_label.clone()),
                    note: format!(
                        "Native Rust engine active; local bagpipes {ver} detected via {exe_label} for full nested-sampling runs."
                    ),
                };
            }
            return BagpipesEngineStatus {
                active_engine: "native_rust".to_string(),
                external_available: false,
                external_version: None,
                python_executable: Some(exe_label),
                note: "Native Rust engine active; install bagpipes in Python to run exported run_bagpipes.py scripts locally.".to_string(),
            };
        }
    }

    BagpipesEngineStatus {
        active_engine: "native_rust".to_string(),
        external_available: false,
        external_version: None,
        python_executable: None,
        note: "Native Rust engine active; no local Python runtime detected for external bagpipes execution.".to_string(),
    }
}

/// Complete response bundle returned by `run_bagpipes_studio`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BagpipesRunResult {
    pub request: BagpipesRunRequest,
    pub summary: BagpipesSummary,
    pub sfh: Vec<BagpipesSfhPoint>,
    pub spectrum: Vec<BagpipesSpectrumPoint>,
    pub photometry: Vec<BagpipesPhotometryPoint>,
    pub posterior: Vec<BagpipesPosteriorParam>,
    pub python_script: String,
    pub bibtex: String,
    /// How `posterior` was computed.
    #[serde(default)]
    pub posterior_method: String,
    /// Inputs clamped into the model's allowed range, as `"<name> <sent> -> <used>"`.
    #[serde(default)]
    pub clamped: Vec<String>,
    /// Mock spectrum file for `run_bagpipes.py` (`<id>_spectrum.txt`).
    #[serde(default)]
    pub mock_spectrum_txt: String,
    /// Mock photometry file for `run_bagpipes.py` (`<id>_photometry.txt`).
    #[serde(default)]
    pub mock_photometry_txt: String,
}

use crate::math_util::finite_clamp;

/// Cosmic age t(z) in Gyr under canonical Planck 2018 flat LCDM (H0 = 67.4, Om = 0.315, OL = 0.685).
pub fn cosmic_age_gyr(z: f64) -> f64 {
    planck18_cosmic_age_gyr(z)
}

/// Invert cosmic age t (Gyr) to redshift z via bisection under canonical Planck 2018 flat LCDM.
pub fn redshift_from_cosmic_age(t_gyr: f64) -> f64 {
    planck18_redshift_from_cosmic_age(t_gyr)
}

/// Luminosity distance d_L(z) in Mpc under canonical Planck 2018 flat LCDM (H0 = 67.4, Om = 0.315, OL = 0.685).
pub fn luminosity_distance_mpc(z: f64) -> f64 {
    planck18_luminosity_distance_mpc(z)
}

/// Evaluate unnormalized SFH at cosmic time `t_gyr` given observation cosmic age `t_obs_gyr`.
fn sfh_unnormalized(req: &BagpipesRunRequest, t_gyr: f64, t_obs_gyr: f64) -> f64 {
    if t_gyr <= 0.0 || t_gyr > t_obs_gyr {
        return 0.0;
    }
    match req.sfh_kind {
        BagpipesSfhKind::DoublePowerLaw => {
            let x = (t_gyr / req.tau_gyr.max(0.05)).max(1e-6);
            let term = x.powf(req.alpha) + x.powf(-req.beta);
            if term.is_finite() && term > 0.0 {
                1.0 / term
            } else {
                0.0
            }
        }
        BagpipesSfhKind::DelayedTau => {
            let t0 = (t_obs_gyr - req.age_gyr).max(0.0);
            if t_gyr <= t0 {
                return 0.0;
            }
            let dt = t_gyr - t0;
            let tau = req.tau_gyr.max(0.05);
            dt * (-dt / tau).exp()
        }
    }
}

const CALZETTI_K_22: f64 = 2.659 * (-1.857 + 1.040 / 2.20) + 4.05;

/// Calzetti et al. (2000) attenuation curve k(lambda) = A(lambda) / E(B-V), with R_V = 4.05.
pub fn calzetti_k_lambda(lambda_angstrom: f64) -> f64 {
    let lam_um = (lambda_angstrom * 1e-4).clamp(0.09, 5.0);
    const RV: f64 = 4.05;
    if lam_um < 0.63 {
        let inv = 1.0 / lam_um;
        let k = 2.659 * (-2.156 + inv * (1.509 + inv * (-0.198 + 0.011 * inv))) + RV;
        k.max(0.0)
    } else if lam_um <= 2.20 {
        let k = 2.659 * (-1.857 + 1.040 / lam_um) + RV;
        k.max(0.0)
    } else {
        // Smooth power-law extrapolation into MIR
        (CALZETTI_K_22 * (2.20 / lam_um).powf(1.7)).max(0.0)
    }
}

/// Precomputed wavelength-independent dust attenuation cache for Calzetti (2000) / Salim (2018).
#[derive(Debug, Clone, Copy)]
struct DustAttenuationCache {
    law: BagpipesDustLaw,
    salim_delta: f64,
    salim_bump: f64,
    inv_rv_eff: f64,
}

impl DustAttenuationCache {
    #[inline]
    fn new(law: BagpipesDustLaw, salim_delta: f64, salim_bump: f64) -> Self {
        const RV_CALZ: f64 = 4.05;
        let inv_rv_eff = match law {
            BagpipesDustLaw::Calzetti => 1.0 / RV_CALZ,
            BagpipesDustLaw::Salim => {
                let rv_eff = (RV_CALZ
                    / ((RV_CALZ + 1.0) * (0.44 / 0.55_f64).powf(salim_delta) - RV_CALZ))
                    .clamp(1.8, 7.5);
                1.0 / rv_eff
            }
        };
        Self {
            law,
            salim_delta,
            salim_bump,
            inv_rv_eff,
        }
    }

    #[inline]
    fn eval(&self, lambda_angstrom: f64) -> f64 {
        const INV_RV_CALZ: f64 = 1.0 / 4.05;
        let k_calz = calzetti_k_lambda(lambda_angstrom);
        match self.law {
            BagpipesDustLaw::Calzetti => (k_calz * INV_RV_CALZ).max(0.0),
            BagpipesDustLaw::Salim => {
                let lam_um = (lambda_angstrom * 1e-4).clamp(0.09, 5.0);
                // Drude profile for 2175 A UV bump (Salim+18 Eq. 9)
                let drude = if self.salim_bump != 0.0 {
                    const LAM0_SQ: f64 = 0.2175 * 0.2175;
                    const GAMMA_SQ: f64 = 0.035 * 0.035;
                    let lam2 = lam_um * lam_um;
                    let num = lam2 * GAMMA_SQ;
                    let diff = lam2 - LAM0_SQ;
                    let den = diff * diff + num;
                    self.salim_bump * (num / den.max(1e-12))
                } else {
                    0.0
                };
                let slope = if self.salim_delta != 0.0 {
                    (lam_um * (1.0 / 0.55)).powf(self.salim_delta)
                } else {
                    1.0
                };
                ((k_calz * INV_RV_CALZ) * slope + drude * self.inv_rv_eff).max(0.0)
            }
        }
    }
}

/// Dust attenuation A(lambda) / A_V for Calzetti (2000) or Salim et al. (2018).
pub fn dust_attenuation_ratio(
    lambda_angstrom: f64,
    law: BagpipesDustLaw,
    salim_delta: f64,
    salim_bump: f64,
) -> f64 {
    DustAttenuationCache::new(law, salim_delta, salim_bump).eval(lambda_angstrom)
}

/// Precomputed redshift-dependent Madau (1995) IGM transmission cache.
#[derive(Debug, Clone, Copy)]
struct IgmTransmissionCache {
    active: bool,
    zp1_346_lya: f64,
    zp1_346_lyb: f64,
    zp1_346_lyg: f64,
    zp1_3_lc: f64,
}

impl IgmTransmissionCache {
    #[inline]
    fn new(z: f64) -> Self {
        if z <= 0.05 {
            return Self {
                active: false,
                zp1_346_lya: 0.0,
                zp1_346_lyb: 0.0,
                zp1_346_lyg: 0.0,
                zp1_3_lc: 0.0,
            };
        }
        let zp1 = 1.0 + z;
        let zp1_346 = zp1.powf(3.46);
        let zp1_3 = zp1 * zp1 * zp1;
        Self {
            active: true,
            zp1_346_lya: 0.0036 * zp1_346 / 1215.67_f64.powf(3.46),
            zp1_346_lyb: 0.0017 * zp1_346 / 1025.72_f64.powf(3.46),
            zp1_346_lyg: 0.0012 * zp1_346 / 972.54_f64.powf(3.46),
            zp1_3_lc: 0.25 * zp1_3,
        }
    }

    #[inline]
    fn eval(&self, lambda_rest_a: f64) -> f64 {
        if !self.active || lambda_rest_a >= 1215.67 {
            return 1.0;
        }
        let lam_346 = lambda_rest_a.powf(3.46);
        let mut tau = self.zp1_346_lya * lam_346;
        if lambda_rest_a < 1025.72 {
            tau += self.zp1_346_lyb * lam_346;
        }
        if lambda_rest_a < 972.54 {
            tau += self.zp1_346_lyg * lam_346;
        }
        if lambda_rest_a < 911.8 {
            let r = lambda_rest_a * (1.0 / 911.8);
            let r3 = r * r * r;
            let tau_lc = self.zp1_3_lc * r3 * (1.0 - r * r.sqrt()).max(0.0);
            tau += tau_lc;
        }
        (-tau.min(40.0)).exp()
    }
}

/// Madau (1995) IGM transmission factor at rest-frame wavelength lambda_rest (Angstrom) and redshift z.
#[cfg(test)]
fn igm_transmission(lambda_rest_a: f64, z: f64) -> f64 {
    IgmTransmissionCache::new(z).eval(lambda_rest_a)
}

/// Solar-metallicity SSP of Bruzual & Charlot (2003, 2016 update, Kroupa IMF) as shipped with Bagpipes 1.4.1:
/// `(age [Gyr], L_bol [L_sun per M_sun formed, 200 A to 5 um], mass returned to the gas)`.
const BC03_SOLAR: [(f64, f64, f64); 12] = [
    (0.001, 1240.0, 0.001),
    (0.003, 977.0, 0.025),
    (0.01, 149.0, 0.128),
    (0.03, 37.6, 0.203),
    (0.1, 10.2, 0.270),
    (0.3, 3.67, 0.332),
    (1.0, 1.42, 0.399),
    (2.0, 0.801, 0.451),
    (3.0, 0.586, 0.476),
    (5.0, 0.383, 0.504),
    (8.0, 0.256, 0.529),
    (12.0, 0.194, 0.551),
];

/// `(L_bol, return fraction)` at `age_gyr`: log-log in luminosity, linear in the return fraction.
fn bc03_solar(age_gyr: f64) -> (f64, f64) {
    let t = age_gyr.clamp(BC03_SOLAR[0].0, BC03_SOLAR[11].0);
    let i = BC03_SOLAR.partition_point(|r| r.0 < t).clamp(1, 11);
    let ((t0, l0, r0), (t1, l1, r1)) = (BC03_SOLAR[i - 1], BC03_SOLAR[i]);
    let f = (t / t0).ln() / (t1 / t0).ln();
    (l0 * (l1 / l0).powf(f), r0 + f * (r1 - r0))
}

/// Precomputed wavelength-only features for `ssp_l_lambda_per_msun` (independent of age and Z).
struct SspWaveSample {
    below_lyman: bool,
    hc_over_k_lam: f64,
    inv_lam_um5: f64,
    sigmoid_4000: f64,
    g_hdelta: f64,
    g_hgamma: f64,
    g_hbeta: f64,
    g_cak: f64,
    g_cah: f64,
    g_gband: f64,
    g_mgb: f64,
    g_nad: f64,
    has_abs_lines: bool,
}

impl SspWaveSample {
    #[cfg(test)]
    fn new(lambda_a: f64) -> Self {
        Self::with_dispersion(lambda_a, 0.0)
    }

    /// Wavelength sample with every Gaussian absorption dip broadened by a Gaussian line-of-sight
    /// velocity distribution of width `sigma_v_kms`. A Gaussian of width s convolved with a
    /// Gaussian of width s_v = lambda_c sigma_v / c is a Gaussian of width sqrt(s^2 + s_v^2) whose
    /// peak drops by s / sqrt(s^2 + s_v^2), so each dip keeps its equivalent width. The smooth
    /// continuum and the 95 A-wide 4000 A break are left unconvolved: s_v <= 12 A at 500 km/s.
    #[inline]
    fn with_dispersion(lambda_a: f64, sigma_v_kms: f64) -> Self {
        let vfrac = sigma_v_kms / C_KMS;
        let gauss = |center: f64, width: f64| -> f64 {
            let s_v = center * vfrac;
            let s_eff = (width * width + s_v * s_v).sqrt();
            let d = (lambda_a - center) / s_eff;
            if d.abs() > 9.0 {
                0.0
            } else {
                (width / s_eff) * (-0.5 * d * d).exp()
            }
        };
        let lam_um = lambda_a * 1e-4;
        let lam_um2 = lam_um * lam_um;
        let g_hdelta = gauss(4101.7, 14.0);
        let g_hgamma = gauss(4340.5, 14.0);
        let g_hbeta = gauss(4861.3, 15.0);
        let g_cak = gauss(3933.7, 11.0);
        let g_cah = gauss(3968.5, 11.0);
        let g_gband = gauss(4304.0, 15.0);
        let g_mgb = gauss(5175.0, 16.0);
        let g_nad = gauss(5893.0, 14.0);
        let has_abs_lines = g_hdelta != 0.0
            || g_hgamma != 0.0
            || g_hbeta != 0.0
            || g_cak != 0.0
            || g_cah != 0.0
            || g_gband != 0.0
            || g_mgb != 0.0
            || g_nad != 0.0;
        Self {
            below_lyman: lambda_a < 912.0,
            hc_over_k_lam: 1.438_776_9e8 / lambda_a,
            inv_lam_um5: 1.0 / (lam_um2 * lam_um2 * lam_um),
            sigmoid_4000: 1.0 / (1.0 + (-(lambda_a - 3960.0) * (1.0 / 95.0)).exp()),
            g_hdelta,
            g_hgamma,
            g_hbeta,
            g_cak,
            g_cah,
            g_gband,
            g_mgb,
            g_nad,
            has_abs_lines,
        }
    }
}

/// Process-lifetime cache of the invariant Bagpipes rest-frame SED wavelength grid and Case-B
/// nebular continuum wavelength factors. `SspWaveSample`s depend on sigma_v and are built per run.
struct BagpipesSedGrid {
    sed_lambda: Vec<f64>,
    spec_start_idx: usize,
    spec_end_idx: usize,
    neb_cont_factors: Vec<f64>,
}

fn bagpipes_sed_grid() -> &'static BagpipesSedGrid {
    static GRID: OnceLock<BagpipesSedGrid> = OnceLock::new();
    GRID.get_or_init(|| {
        let mut sed_lambda: Vec<f64> = Vec::with_capacity(585);
        let n_uv = 100usize;
        for i in 0..n_uv {
            let f = i as f64 / n_uv as f64;
            sed_lambda.push(200.0 * (3400.0 / 200.0_f64).powf(f));
        }
        for m in -10..=10 {
            sed_lambda.push(1215.67 + 2.5 * m as f64);
        }
        sed_lambda.sort_by(|a, b| a.total_cmp(b));
        sed_lambda.dedup_by(|a, b| (*a - *b).abs() < 1e-3);
        sed_lambda.retain(|&lam| lam < 3400.0);
        let spec_start_idx = sed_lambda.len();
        let n_spec = 381usize;
        for i in 0..n_spec {
            let lam = 3400.0 + (7200.0 - 3400.0) * (i as f64 / (n_spec - 1) as f64);
            sed_lambda.push(lam);
        }
        let spec_end_idx = sed_lambda.len();
        for i in 1..=60 {
            let f = i as f64 / 60.0;
            sed_lambda.push(7200.0 * (50_000.0 / 7200.0_f64).powf(f));
        }

        const INV_4861: f64 = 1.0 / 4861.3;
        let neb_cont_factors: Vec<f64> = sed_lambda
            .iter()
            .map(|&lam| {
                if lam >= 912.0 {
                    (lam * INV_4861).powf(-1.4)
                } else {
                    0.0
                }
            })
            .collect();

        BagpipesSedGrid {
            sed_lambda,
            spec_start_idx,
            spec_end_idx,
            neb_cont_factors,
        }
    })
}

/// Precomputed age- and metallicity-dependent SSP parameters hoisted outside the wavelength loop.
struct SspAgeParams {
    inv_t_hot: f64,
    inv_t_cool: f64,
    hot_scale: f64,
    cool_scale: f64,
    lyman_scale: f64,
    one_minus_break: f64,
    break_amp: f64,
    d_hdelta: f64,
    d_hgamma: f64,
    d_hbeta: f64,
    d_cak: f64,
    d_cah: f64,
    d_gband: f64,
    d_mgb: f64,
    d_nad: f64,
}

impl SspAgeParams {
    #[inline]
    fn new(age_gyr: f64, log_z: f64) -> Self {
        let age = age_gyr.max(0.001);
        let log_age = age.log10();

        let t_hot = (34000.0 * (age * 500.0).powf(-0.32)).clamp(5200.0, 42000.0);
        let t_cool = (5800.0 * (age * (1.0 / 0.3)).powf(-0.11) * (1.0 - 0.08 * log_z)).clamp(3300.0, 7200.0);
        let w_hot = (-age * (1.0 / 0.045)).exp();

        let l_bol_per_msun = bc03_solar(age).0 * (1.0 - 0.14 * log_z).clamp(0.65, 1.35);
        let t_hot2 = t_hot * t_hot;
        let t_cool2 = t_cool * t_cool;
        // T^4 over this is the integral of lambda_um^-5 / (exp(hc / lambda k T) - 1) over lambda in Angstrom.
        const PLANCK_NORM: f64 = 6.598e11;
        let hot_scale = l_bol_per_msun * w_hot * (PLANCK_NORM / (t_hot2 * t_hot2));
        let cool_scale = l_bol_per_msun * (1.0 - w_hot) * (PLANCK_NORM / (t_cool2 * t_cool2));

        let lyman_scale = 0.04 * (age * 200.0).powf(-0.8).min(1.0);
        let break_amp = (0.12 + 0.58 * ((log_age + 2.0) * (1.0 / 3.0)).clamp(0.0, 1.0) + 0.12 * log_z)
            .clamp(0.05, 0.82);

        let a_arg = log_age + 0.35;
        let a_star_weight = (-(a_arg * a_arg) * (1.0 / (2.0 * 0.45 * 0.45))).exp();
        let balmer_depth = 0.08 + 0.34 * a_star_weight;

        let old_z_weight = (((log_age + 1.0) * 0.5).clamp(0.0, 1.0)) * (1.0 + 0.45 * log_z).clamp(0.3, 1.5);

        Self {
            inv_t_hot: 1.0 / t_hot,
            inv_t_cool: 1.0 / t_cool,
            hot_scale,
            cool_scale,
            lyman_scale,
            one_minus_break: 1.0 - break_amp,
            break_amp,
            d_hdelta: balmer_depth,
            d_hgamma: balmer_depth * 0.92,
            d_hbeta: balmer_depth * 0.85,
            d_cak: (0.38 * old_z_weight).min(0.65),
            d_cah: (0.35 * old_z_weight).min(0.60),
            d_gband: (0.24 * old_z_weight).min(0.45),
            d_mgb: (0.22 * old_z_weight).min(0.42),
            d_nad: (0.18 * old_z_weight).min(0.35),
        }
    }

    #[inline]
    fn eval(&self, w: &SspWaveSample) -> f64 {
        let x_hot = w.hc_over_k_lam * self.inv_t_hot;
        let p_hot = if x_hot > 200.0 {
            0.0
        } else {
            self.hot_scale / x_hot.exp_m1().max(1e-30)
        };
        let x_cool = w.hc_over_k_lam * self.inv_t_cool;
        let p_cool = if x_cool > 200.0 {
            0.0
        } else {
            self.cool_scale / x_cool.exp_m1().max(1e-30)
        };
        let mut f = (p_hot + p_cool) * w.inv_lam_um5;
        if w.below_lyman {
            f *= self.lyman_scale;
        }
        f *= self.one_minus_break + self.break_amp * w.sigmoid_4000;
        if w.has_abs_lines {
            f *= (1.0 - self.d_hdelta * w.g_hdelta)
                * (1.0 - self.d_hgamma * w.g_hgamma)
                * (1.0 - self.d_hbeta * w.g_hbeta)
                * (1.0 - self.d_cak * w.g_cak)
                * (1.0 - self.d_cah * w.g_cah)
                * (1.0 - self.d_gband * w.g_gband)
                * (1.0 - self.d_mgb * w.g_mgb)
                * (1.0 - self.d_nad * w.g_nad);
        }
        f.max(0.0)
    }
}

/// Analytic SSP specific luminosity L_lambda (L_sun / A per M_sun formed) for age (Gyr) and Z/Z_sun.
#[cfg(test)]
fn ssp_l_lambda_per_msun(lambda_a: f64, age_gyr: f64, z_zsun: f64) -> f64 {
    let log_z = z_zsun.clamp(0.02, 2.5).log10();
    let params = SspAgeParams::new(age_gyr, log_z);
    let sample = SspWaveSample::new(lambda_a);
    params.eval(&sample)
}

/// Deterministic SplitMix64 PRNG for reproducible mock observations & posterior sampling.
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
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Filter definition for broadband photometry (observed frame, microns).
struct FilterDef {
    band: &'static str,
    filter_file: &'static str,
    lambda_eff_um: f64,
    bandwidth_um: f64,
}

const STANDARD_FILTERS: &[FilterDef] = &[
    FilterDef { band: "u", filter_file: "filters/CFHT_u.dat", lambda_eff_um: 0.374, bandwidth_um: 0.068 },
    FilterDef { band: "g", filter_file: "filters/Subaru_g.dat", lambda_eff_um: 0.477, bandwidth_um: 0.138 },
    FilterDef { band: "r", filter_file: "filters/Subaru_r.dat", lambda_eff_um: 0.623, bandwidth_um: 0.137 },
    FilterDef { band: "i", filter_file: "filters/Subaru_i.dat", lambda_eff_um: 0.762, bandwidth_um: 0.153 },
    FilterDef { band: "z", filter_file: "filters/Subaru_z.dat", lambda_eff_um: 0.913, bandwidth_um: 0.137 },
    FilterDef { band: "Y", filter_file: "filters/VISTA_Y.dat", lambda_eff_um: 1.021, bandwidth_um: 0.093 },
    FilterDef { band: "J", filter_file: "filters/VISTA_J.dat", lambda_eff_um: 1.254, bandwidth_um: 0.172 },
    FilterDef { band: "H", filter_file: "filters/VISTA_H.dat", lambda_eff_um: 1.646, bandwidth_um: 0.291 },
    FilterDef { band: "Ks", filter_file: "filters/VISTA_Ks.dat", lambda_eff_um: 2.149, bandwidth_um: 0.309 },
    FilterDef { band: "F277W", filter_file: "filters/JWST_NIRCam_F277W.dat", lambda_eff_um: 2.786, bandwidth_um: 0.672 },
    FilterDef { band: "F356W", filter_file: "filters/JWST_NIRCam_F356W.dat", lambda_eff_um: 3.563, bandwidth_um: 0.787 },
    FilterDef { band: "F444W", filter_file: "filters/JWST_NIRCam_F444W.dat", lambda_eff_um: 4.421, bandwidth_um: 1.024 },
];

/// Convert F_nu (uJy) to AB magnitude.
fn ujy_to_ab_mag(f_ujy: f64) -> f64 {
    if f_ujy <= 1e-12 {
        35.0
    } else {
        // AB mag = 23.9 - 2.5 log10(F_nu / uJy)
        (23.9 - 2.5 * f_ujy.log10()).clamp(10.0, 35.0)
    }
}

/// Generate a canonical, runnable `run_bagpipes.py` script matching the studio configuration.
pub fn generate_bagpipes_python_script(req: &BagpipesRunRequest) -> String {
    generate_bagpipes_python_script_with_age(req, cosmic_age_gyr(req.redshift))
}

fn generate_bagpipes_python_script_with_age(req: &BagpipesRunRequest, t_obs: f64) -> String {
    let mut out = String::with_capacity(2400);
    let _ = writeln!(out, "#!/usr/bin/env python3");
    let _ = writeln!(out, "\"\"\"");
    let _ = writeln!(out, "Canonical Bagpipes Spectro-Photometric Fitting Script");
    let _ = writeln!(out, "Generated by HaloSight — Bagpipes Galaxy Studio");
    let _ = writeln!(out, "References: Carnall et al. (2018, MNRAS, 480, 4379); Carnall et al. (2019, MNRAS, 490, 417)");
    let _ = writeln!(out, "\"\"\"\n");
    let _ = writeln!(out, "import numpy as np");
    let _ = writeln!(out, "import bagpipes as pipes\n\n");
    let _ = writeln!(out, "def load_data(galaxy_id: str):");
    let _ = writeln!(out, "    \"\"\"Load observed spectrum [wavelength_A, f_lambda, f_lambda_err] and photometry [uJy].\"\"\"");
    let _ = writeln!(out, "    spec = np.loadtxt(f\"{{galaxy_id}}_spectrum.txt\")");
    let _ = writeln!(out, "    phot = np.loadtxt(f\"{{galaxy_id}}_photometry.txt\")");
    let _ = writeln!(out, "    return spec, phot\n\n");
    let _ = writeln!(out, "filt_list = [");
    for f in STANDARD_FILTERS {
        let _ = writeln!(out, "    \"{}\",", f.filter_file);
    }
    let _ = writeln!(out, "]\n");
    let _ = writeln!(out, "galaxy = pipes.galaxy(");
    let _ = writeln!(out, "    \"{}\",", req.preset_id);
    let _ = writeln!(out, "    load_data,");
    let _ = writeln!(out, "    spectrum_exists=True,");
    let _ = writeln!(out, "    photometry_exists=True,");
    let _ = writeln!(out, "    filt_list=filt_list,");
    let _ = writeln!(out, "    phot_units=\"mujy\",");
    let _ = writeln!(out, ")\n");
    let _ = writeln!(out, "fit_instructions = {{");
    let _ = writeln!(
        out,
        "    \"redshift\": ({:.4}, {:.4}),    # Target redshift z = {:.4}",
        (req.redshift - 0.05).max(0.005),
        req.redshift + 0.05,
        req.redshift
    );
    let _ = writeln!(
        out,
        "    \"veldisp\": (30.0, 500.0),                # Velocity dispersion [km/s] (model: {:.1})",
        req.velocity_dispersion_kms
    );
    let _ = writeln!(out, "    \"t_bc\": 0.01,                            # Birth-cloud lifetime [Gyr]");
    let _ = writeln!(out, "}}\n");
    match req.sfh_kind {
        BagpipesSfhKind::DoublePowerLaw => {
            let _ = writeln!(out, "dblplaw = {{");
            let _ = writeln!(out, "    \"tau\": (0.1, {t_obs:.3}),          # Peak cosmic time [Gyr] (model: {:.3})", req.tau_gyr);
            let _ = writeln!(out, "    \"alpha\": (0.1, 100.0),             # Falling slope (model: {:.2})", req.alpha);
            let _ = writeln!(out, "    \"beta\": (0.1, 100.0),              # Rising slope (model: {:.2})", req.beta);
            let _ = writeln!(out, "    \"alpha_prior\": \"log_10\",");
            let _ = writeln!(out, "    \"beta_prior\": \"log_10\",");
            let _ = writeln!(out, "    \"massformed\": (7.0, 12.5),         # log10(M_formed / M_sun) (model: {:.2})", req.log10_mass_formed);
            let _ = writeln!(out, "    \"metallicity\": (0.02, 2.5),        # Z / Z_sun (model: {:.2})", req.metallicity_zsun);
            let _ = writeln!(out, "    \"metallicity_prior\": \"log_10\",");
            let _ = writeln!(out, "}}");
            let _ = writeln!(out, "fit_instructions[\"dblplaw\"] = dblplaw\n");
        }
        BagpipesSfhKind::DelayedTau => {
            let _ = writeln!(out, "delayed = {{");
            let _ = writeln!(out, "    \"age\": (0.05, {t_obs:.3}),         # Age since SF onset [Gyr] (model: {:.3})", req.age_gyr);
            let _ = writeln!(out, "    \"tau\": (0.05, 10.0),               # e-folding timescale [Gyr] (model: {:.3})", req.tau_gyr);
            let _ = writeln!(out, "    \"massformed\": (7.0, 12.5),         # log10(M_formed / M_sun) (model: {:.2})", req.log10_mass_formed);
            let _ = writeln!(out, "    \"metallicity\": (0.02, 2.5),        # Z / Z_sun (model: {:.2})", req.metallicity_zsun);
            let _ = writeln!(out, "    \"metallicity_prior\": \"log_10\",");
            let _ = writeln!(out, "}}");
            let _ = writeln!(out, "fit_instructions[\"delayed\"] = delayed\n");
        }
    }
    match req.dust_law {
        BagpipesDustLaw::Calzetti => {
            let _ = writeln!(out, "dust = {{");
            let _ = writeln!(out, "    \"type\": \"Calzetti\",");
            let _ = writeln!(out, "    \"Av\": (0.0, 4.0),                  # V-band attenuation [mag] (model: {:.2})", req.av_mag);
            let _ = writeln!(out, "    \"eta\": {:.2},                   # Birth-cloud dust multiplier (< 10 Myr)", req.dust_eta);
            let _ = writeln!(out, "}}");
        }
        BagpipesDustLaw::Salim => {
            let _ = writeln!(out, "dust = {{");
            let _ = writeln!(out, "    \"type\": \"Salim\",");
            let _ = writeln!(out, "    \"Av\": (0.0, 4.0),                  # V-band attenuation [mag] (model: {:.2})", req.av_mag);
            let _ = writeln!(out, "    \"delta\": (-0.6, 0.4),              # Power-law slope deviation (model: {:.2})", req.salim_delta);
            let _ = writeln!(out, "    \"B\": (0.0, 5.0),                   # 2175 A UV bump strength (model: {:.2})", req.salim_bump);
            let _ = writeln!(out, "    \"eta\": {:.2},                   # Birth-cloud dust multiplier (< 10 Myr)", req.dust_eta);
            let _ = writeln!(out, "}}");
        }
    }
    let _ = writeln!(out, "fit_instructions[\"dust\"] = dust\n");
    if req.include_nebular {
        let _ = writeln!(out, "nebular = {{");
        let _ = writeln!(out, "    \"logU\": (-4.0, -1.0),              # Ionization parameter (model: {:.2})", req.log_u);
        let _ = writeln!(out, "}}");
        let _ = writeln!(out, "fit_instructions[\"nebular\"] = nebular\n");
    } else {
        let _ = writeln!(out, "# Nebular emission disabled in studio configuration\n");
    }
    let _ = writeln!(out, "# Calibration & noise scaling for joint spectro-photometric fit (Carnall et al. 2019)");
    let _ = writeln!(out, "calib = {{");
    let _ = writeln!(out, "    \"type\": \"polynomial_bayesian\",");
    let _ = writeln!(out, "    \"0\": (0.5, 1.5),");
    let _ = writeln!(out, "    \"1\": (-0.5, 0.5),");
    let _ = writeln!(out, "    \"2\": (-0.5, 0.5),");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "noise = {{");
    let _ = writeln!(out, "    \"type\": \"white_scaled\",");
    let _ = writeln!(out, "    \"scaling\": (1.0, 10.0),");
    let _ = writeln!(out, "    \"scaling_prior\": \"log_10\",");
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "fit_instructions[\"calib\"] = calib");
    let _ = writeln!(out, "fit_instructions[\"noise\"] = noise\n");
    let _ = writeln!(out, "if __name__ == \"__main__\":");
    let _ = writeln!(out, "    fit = pipes.fit(galaxy, fit_instructions, run=\"{}_bagpipes\")", req.preset_id);
    let _ = writeln!(out, "    fit.fit(verbose=True, sampler=\"nautilus\")");
    let _ = writeln!(out, "    fit.plot_spectrum_posterior(save=True, show=False)");
    let _ = writeln!(out, "    fit.plot_sfh_posterior(save=True, show=False)");
    let _ = writeln!(out, "    fit.plot_corner(save=True, show=False)");
    out
}

/// ADS BibTeX references for Bagpipes and its physical ingredients.
pub fn bagpipes_bibtex() -> String {
    r#"@ARTICLE{Carnall2018MNRAS.480.4379C,
       author = {{Carnall}, A.~C. and {McLure}, R.~J. and {Dunlop}, J.~S. and {Dav{\'e}}, R.},
        title = "{Inferring the star formation histories of massive quiescent galaxies with BAGPIPES: evidence for multiple quenching mechanisms}",
      journal = {\mnras},
         year = 2018,
        month = nov,
       volume = {480},
       number = {4},
        pages = {4379-4401},
          doi = {10.1093/mnras/sty2169},
archivePrefix = {arXiv},
       eprint = {1712.04452}
}

@ARTICLE{Carnall2019MNRAS.490..417C,
       author = {{Carnall}, A.~C. and {McLure}, R.~J. and {Dunlop}, J.~S. and {Cullen}, F. and {McLeod}, D.~J. and {Wild}, V. and {Johnson}, B.~D. and {Appleby}, S. and {Dav{\'e}}, R. and {Amorin}, R. and {Bolzonella}, M. and {Castellano}, M. and {Cimatti}, A. and {Cucciati}, O. and {Gargiulo}, A. and {Garilli}, B. and {Marchi}, F. and {Pentericci}, L. and {Pozzetti}, L. and {Schreiber}, C. and {Talia}, M. and {Zamorani}, G.},
        title = "{The VANDELS survey: the star-formation histories of massive quiescent galaxies at 1.0 < z < 1.3}",
      journal = {\mnras},
         year = 2019,
        month = nov,
       volume = {490},
       number = {1},
        pages = {417-439},
          doi = {10.1093/mnras/stz2544},
archivePrefix = {arXiv},
       eprint = {1903.11082}
}

@ARTICLE{Salim2018ApJ...859...11S,
       author = {{Salim}, Samir and {Boquien}, M{\'e}d{\'e}ric and {Lee}, Janice C.},
        title = "{Dust Attenuation Curves in the Local Universe: Demographics and New Laws for Star-forming Galaxies and High-redshift Analogs}",
      journal = {\apj},
         year = 2018,
        month = may,
       volume = {859},
       number = {1},
          eid = {11},
        pages = {11},
          doi = {10.3847/1538-4357/aabf3c}
}

@ARTICLE{Calzetti2000ApJ...533..682C,
       author = {{Calzetti}, Daniela and {Armus}, Lee and {Bohlin}, Ralph C. and {Kinney}, Anne L. and {Koornneef}, Jan and {Storchi-Bergmann}, Thaisa},
        title = "{The Dust Content and Opacity of Actively Star-Forming Galaxies}",
      journal = {\apj},
         year = 2000,
        month = apr,
       volume = {533},
       number = {2},
        pages = {682-695},
          doi = {10.1086/308692}
}
"#
    .to_string()
}

/// Native preview forward model plus mock noise; `posterior` is filled by [`laplace_posterior`].
fn forward_bagpipes(raw_req: &BagpipesRunRequest) -> BagpipesRunResult {
    let req = raw_req.sanitized();
    let t_obs = cosmic_age_gyr(req.redshift);
    let dl_mpc = luminosity_distance_mpc(req.redshift);
    let m_formed = 10.0_f64.powf(req.log10_mass_formed);

    // 1. Discretize SFH on 120 cosmic-time bins from 0 to t_obs
    let n_sfh = 120usize;
    let dt_gyr = t_obs / n_sfh as f64;
    let mut raw_sfr = vec![0.0; n_sfh];
    let mut raw_integral = 0.0;
    for (i, slot) in raw_sfr.iter_mut().enumerate() {
        let t = (i as f64 + 0.5) * dt_gyr;
        let val = sfh_unnormalized(&req, t, t_obs);
        *slot = val;
        raw_integral += val * dt_gyr * 1e9; // M_sun if SFR in M_sun/yr
    }
    let scale = if raw_integral > 0.0 {
        m_formed / raw_integral
    } else {
        0.0
    };

    let mut sfh = Vec::with_capacity(n_sfh);
    let mut cum_mass = 0.0;
    let mut surviving_mass = 0.0;
    let mut weighted_age_sum = 0.0;
    let mut sfr_100_mass = 0.0;
    let mut young_mass_10myr = 0.0;
    let mut young_age_weighted_sum = 0.0;
    let mut old_bin_masses = Vec::with_capacity(n_sfh);
    let mut old_bin_ages = Vec::with_capacity(n_sfh);
    let mut peak_sfr = 0.0_f64;
    let mut t_peak = 0.0_f64;

    for (i, &r) in raw_sfr.iter().enumerate() {
        let t = (i as f64 + 0.5) * dt_gyr;
        let lookback = (t_obs - t).max(0.0);
        let sfr = r * scale;
        let dm = sfr * dt_gyr * 1e9;
        cum_mass += dm;
        let ret = bc03_solar(lookback).1;
        surviving_mass += dm * (1.0 - ret);
        weighted_age_sum += dm * lookback;
        let lb_lo = (t_obs - (i as f64 + 1.0) * dt_gyr).max(0.0);
        let lb_hi = (t_obs - i as f64 * dt_gyr).max(0.0);
        let ov_100 = (lb_hi.min(0.1) - lb_lo).max(0.0);
        if ov_100 > 0.0 {
            sfr_100_mass += sfr * ov_100 * 1e9;
        }
        let ov_10 = (lb_hi.min(0.01) - lb_lo).max(0.0);
        if ov_10 > 0.0 {
            let dm_young = sfr * ov_10 * 1e9;
            let young_mid = 0.5 * (lb_lo + lb_hi.min(0.01));
            young_mass_10myr += dm_young;
            young_age_weighted_sum += dm_young * young_mid;
        }
        let ov_old = (lb_hi - lb_lo.max(0.01)).max(0.0);
        let dm_old = sfr * ov_old * 1e9;
        let old_mid = if ov_old > 0.0 {
            0.5 * (lb_lo.max(0.01) + lb_hi)
        } else {
            lookback
        };
        old_bin_masses.push(dm_old);
        old_bin_ages.push(old_mid);
        if sfr > peak_sfr {
            peak_sfr = sfr;
            t_peak = t;
        }
        sfh.push(BagpipesSfhPoint {
            cosmic_time_gyr: t,
            lookback_time_gyr: lookback,
            sfr_msun_yr: sfr,
            cumulative_mass_fraction: (cum_mass / m_formed.max(1.0)).clamp(0.0, 1.0),
        });
    }

    let m_star = surviving_mass.max(1.0);
    let log10_mstar = m_star.log10();
    let return_fraction = (1.0 - m_star / m_formed.max(1.0)).clamp(0.0, 0.6);
    let mass_weighted_age_gyr = (weighted_age_sum / m_formed.max(1.0)).clamp(0.005, t_obs);
    let t_form = (t_obs - mass_weighted_age_gyr).max(0.05);
    let formation_redshift = redshift_from_cosmic_age(t_form);

    // Average SFR over last 100 Myr
    let window_yr = (t_obs.min(0.1) * 1e9).max(1e6);
    let sfr_100 = sfr_100_mass / window_yr;
    let log10_ssfr = (sfr_100.max(1e-6) / m_star).log10();
    let avg_sfr = m_formed / (t_obs * 1e9).max(1e6);
    let normalized_sfr = sfr_100 / avg_sfr.max(1e-12);

    // Quenching timescale: time from peak SFR to 90% cumulative mass (or 10% of peak SFR)
    let t_90 = sfh
        .iter()
        .find(|p| p.cumulative_mass_fraction >= 0.90)
        .map(|p| p.cosmic_time_gyr)
        .unwrap_or(t_obs);
    let t_quench_drop = sfh
        .iter()
        .find(|p| p.cosmic_time_gyr > t_peak && p.sfr_msun_yr <= 0.1 * peak_sfr)
        .map(|p| p.cosmic_time_gyr)
        .unwrap_or(t_90);
    let quenching_timescale_gyr = (t_quench_drop - t_peak).abs().max(0.05).min(t_obs);

    let quenching_state = if normalized_sfr < 0.1 {
        if mass_weighted_age_gyr < 1.5 && quenching_timescale_gyr < 0.6 {
            "Post-Starburst".to_string()
        } else {
            "Quiescent".to_string()
        }
    } else if normalized_sfr < 0.4 {
        "Green Valley".to_string()
    } else {
        "Star-Forming".to_string()
    };

    // 2. Reuse cached rest-frame SED grid (200 A .. 50,000 A) + optical spectroscopy window (3400 .. 7200 A)
    let grid = bagpipes_sed_grid();
    let sed_lambda = &grid.sed_lambda;
    let spec_start_idx = grid.spec_start_idx;
    let spec_end_idx = grid.spec_end_idx;
    let n_spec = spec_end_idx - spec_start_idx;
    // Stellar absorption dips broadened analytically by sigma_v (see SspWaveSample::with_dispersion).
    let wave_grid: Vec<SspWaveSample> = sed_lambda
        .iter()
        .map(|&lam| SspWaveSample::with_dispersion(lam, req.velocity_dispersion_kms))
        .collect();

    let n_lam = sed_lambda.len();
    let mut l_young = vec![0.0; n_lam];
    let mut l_old = vec![0.0; n_lam];
    let log_z = req.metallicity_zsun.clamp(0.02, 2.5).log10();

    // Integrate sub-10 Myr young stellar population separately so birth-cloud dust_eta always
    // attenuates recent (< 10 Myr) stellar continuum regardless of SFH bin width.
    if young_mass_10myr > 0.0 {
        let young_mean_age = (young_age_weighted_sum / young_mass_10myr).clamp(0.001, 0.01);
        let young_params = SspAgeParams::new(young_mean_age, log_z);
        for (k, w) in wave_grid.iter().enumerate() {
            l_young[k] += young_mass_10myr * young_params.eval(w);
        }
    }

    // Integrate older (> 10 Myr) SSPs over SFH bins (downsample into 30 age chunks for speed + accuracy)
    let group = (n_sfh / 30).max(1);
    for start in (0..n_sfh).step_by(group) {
        let end = (start + group).min(n_sfh);
        let mut dm_chunk = 0.0;
        let mut age_num = 0.0;
        for idx in start..end {
            let dm_i = old_bin_masses[idx];
            if dm_i > 0.0 {
                dm_chunk += dm_i;
                age_num += dm_i * old_bin_ages[idx];
            }
        }
        if dm_chunk <= 0.0 {
            continue;
        }
        let mean_age = (age_num / dm_chunk).max(0.01);
        let age_params = SspAgeParams::new(mean_age, log_z);
        for (k, w) in wave_grid.iter().enumerate() {
            l_old[k] += dm_chunk * age_params.eval(w);
        }
    }

    // 3. Nebular emission (hand-set line ratios scaled with log U and Z, not a CLOUDY grid + continuum from young stars < 10 Myr)
    let mut l_neb = vec![0.0; n_lam];
    let mut ew_halpha = 0.0;
    let mut ew_oiii = 0.0;
    if req.include_nebular && young_mass_10myr > 0.0 {
        // Effective SFR over last 10 Myr
        let sfr_10 = young_mass_10myr * 1.0e-7;
        // Kennicutt (1998) / Chabrier IMF: L(Ha) ~ 1.8e41 erg/s per M_sun/yr -> in L_sun: 4.7e7 L_sun / (M_sun/yr)
        let l_ha_lsun = sfr_10 * 4.7e7 * (1.0 - 0.15 * log_z).clamp(0.5, 1.8);
        let l_hb_lsun = l_ha_lsun / 2.86;
        // [O III] 5007 / H-beta scales strongly with log U and peaks around Z ~ 0.3 Z_sun
        let u_factor = (0.55 * (req.log_u + 2.5) * LN_10).exp();
        let z_oiii_arg = log_z + 0.45;
        let z_oiii = (-(z_oiii_arg * z_oiii_arg) * (1.0 / (2.0 * 0.55 * 0.55))).exp();
        let oiii_over_hb = (4.8 * u_factor * z_oiii).clamp(0.15, 10.5);
        // [O II] 3727 / H-beta anti-correlates with log U
        let oii_over_hb =
            (2.2 * (-0.35 * (req.log_u + 2.8) * LN_10).exp() * (0.4 + 0.6 * z_oiii)).clamp(0.2, 5.5);
        // [N II] 6584 / H-alpha scales with metallicity
        let nii_over_ha = (0.32 * req.metallicity_zsun.powf(0.85)).clamp(0.02, 0.75);
        let sii_over_ha = (0.18 * req.metallicity_zsun.powf(0.45)).clamp(0.03, 0.40);

        let lines: &[(f64, f64)] = &[
            (1215.67, l_ha_lsun * 2.5),                    // Ly-alpha (partially escaped)
            (3727.4, l_hb_lsun * oii_over_hb),             // [O II] 3727
            (4101.7, l_hb_lsun * 0.26),                    // H-delta
            (4340.5, l_hb_lsun * 0.47),                    // H-gamma
            (4861.3, l_hb_lsun),                           // H-beta
            (4958.9, l_hb_lsun * oiii_over_hb / 2.98),     // [O III] 4959
            (5006.8, l_hb_lsun * oiii_over_hb),            // [O III] 5007
            (6562.8, l_ha_lsun),                           // H-alpha
            (6583.5, l_ha_lsun * nii_over_ha),             // [N II] 6584
            (6724.0, l_ha_lsun * sii_over_ha),             // [S II] 6717+6731
        ];

        let sigma_inst_a = 5.0_f64;
        let neb_cont_pref = l_hb_lsun * 1.2e-4;
        for (dst, &fac) in l_neb.iter_mut().zip(grid.neb_cont_factors.iter()) {
            // Smooth Case-B nebular continuum (bound-free + free-free; zero below the 912 A Lyman limit)
            *dst = neb_cont_pref * fac;
        }
        let mut line_scratch: Vec<(usize, f64)> = Vec::with_capacity(32);
        let vel_frac = req.velocity_dispersion_kms / C_KMS;
        for &(lam0, line_lum) in lines {
            let sigma_vel = lam0 * vel_frac;
            let sigma_lam = (sigma_vel * sigma_vel + sigma_inst_a * sigma_inst_a).sqrt();
            add_normalized_gaussian_line_with_scratch(
                sed_lambda,
                &mut l_neb,
                lam0,
                sigma_lam,
                line_lum,
                &mut line_scratch,
            );
        }

        // Compute rest-frame equivalent widths for H-alpha and [O III] 5007
        let cont_ha = interp_at(sed_lambda, &l_old, 6500.0) + interp_at(sed_lambda, &l_young, 6500.0);
        let cont_oiii = interp_at(sed_lambda, &l_old, 5050.0) + interp_at(sed_lambda, &l_young, 5050.0);
        if cont_ha > 0.0 {
            ew_halpha = l_ha_lsun / cont_ha;
        }
        if cont_oiii > 0.0 {
            ew_oiii = (l_hb_lsun * oiii_over_hb) / cont_oiii;
        }
    }

    // 4. Apply dust attenuation (Calzetti / Salim + birth-cloud eta) and IGM transmission
    let mut l_stellar_intr = vec![0.0; n_lam];
    let mut l_stellar_att = vec![0.0; n_lam];
    let mut l_neb_intr = vec![0.0; n_lam];
    let mut l_neb_att = vec![0.0; n_lam];
    let mut l_attenuated = vec![0.0; n_lam];

    let dust_cache = DustAttenuationCache::new(req.dust_law, req.salim_delta, req.salim_bump);
    let igm_cache = IgmTransmissionCache::new(req.redshift);
    let neg_04_ln10_av = -0.4 * LN_10 * req.av_mag;
    let neg_04_ln10_av_eta = neg_04_ln10_av * req.dust_eta;
    let eta_is_one = (req.dust_eta - 1.0).abs() == 0.0;
    let eta_is_two = (req.dust_eta - 2.0).abs() == 0.0;

    for k in 0..n_lam {
        let lam = sed_lambda[k];
        let (att_ism, att_bc) = if req.av_mag > 0.0 {
            let a_ratio = dust_cache.eval(lam);
            let ism = (neg_04_ln10_av * a_ratio).exp();
            let bc = if eta_is_one {
                ism
            } else if eta_is_two {
                ism * ism
            } else {
                (neg_04_ln10_av_eta * a_ratio).exp()
            };
            (ism, bc)
        } else {
            (1.0, 1.0)
        };
        let igm = igm_cache.eval(lam);

        l_stellar_intr[k] = (l_old[k] + l_young[k]) * igm;
        l_stellar_att[k] = (l_old[k] * att_ism + l_young[k] * att_bc) * igm;
        l_neb_intr[k] = l_neb[k] * igm;
        l_neb_att[k] = l_neb[k] * att_bc * igm;
        l_attenuated[k] = l_stellar_att[k] + l_neb_att[k];
    }

    // 5. Stellar dips already carry sigma_v (analytic broadening in step 2); nebular line profiles
    // carry single-pass sigma_v + instrumental width. A numerical convolution on the 10 A grid was
    // an identity below ~120 km/s, so the optical window is the plain sum.
    let spec_lam = &sed_lambda[spec_start_idx..spec_end_idx];
    let mut spec_att_conv = l_stellar_att[spec_start_idx..spec_end_idx].to_vec();
    let mut spec_intr_conv = l_stellar_intr[spec_start_idx..spec_end_idx].to_vec();
    for i in 0..n_spec {
        spec_att_conv[i] += l_neb_att[spec_start_idx + i];
        spec_intr_conv[i] += l_neb_intr[spec_start_idx + i];
    }

    // 6. Convert rest-frame L_lambda (L_sun / A) to observed-frame F_nu (uJy)
    // f_lambda_obs = L_lambda * L_sun / (4 * pi * d_L^2 * (1 + z))  [erg / s / cm^2 / A]
    // f_nu_obs = f_lambda_obs * lambda_obs^2 / c_A                   [erg / s / cm^2 / Hz]
    // 1 uJy = 1e-29 erg / s / cm^2 / Hz
    let dl_cm = dl_mpc * MPC_CM;
    let one_plus_z = 1.0 + req.redshift;
    let flux_prefactor = L_SUN_ERG_S / (4.0 * PI * dl_cm * dl_cm * one_plus_z);
    let ujy_scale = flux_prefactor * (one_plus_z * one_plus_z) * (1e29 / C_ANGSTROM_S);
    let to_ujy = |l_lam: f64, lam_rest_a: f64| -> f64 {
        (l_lam * (lam_rest_a * lam_rest_a) * ujy_scale).max(0.0)
    };

    // Compute spectroscopic diagnostics (Dn4000, H-delta_A, UV beta slope)
    let f_blue_4000 = mean_in_range(sed_lambda, &l_attenuated, 3850.0, 3950.0);
    let f_red_4000 = mean_in_range(sed_lambda, &l_attenuated, 4000.0, 4100.0);
    let dn4000 = if f_blue_4000 > 0.0 {
        // Convert f_lambda ratio to f_nu ratio: (lam_red / lam_blue)^2
        ((f_red_4000 / f_blue_4000) * (4050.0 / 3900.0_f64).powi(2)).clamp(0.8, 3.2)
    } else {
        1.5
    };
    let hdelta_cont = 0.5
        * (mean_in_range(sed_lambda, &l_attenuated, 4041.6, 4079.75)
            + mean_in_range(sed_lambda, &l_attenuated, 4128.5, 4161.0));
    let hdelta_line = mean_in_range(sed_lambda, &l_attenuated, 4083.5, 4122.25);
    let hdelta_a = if hdelta_cont > 0.0 {
        ((1.0 - hdelta_line / hdelta_cont) * (4122.25 - 4083.5)).clamp(-8.0, 14.0)
    } else {
        0.0
    };
    let f_1500 = interp_at(sed_lambda, &l_attenuated, 1500.0).max(1e-30);
    let f_2500 = interp_at(sed_lambda, &l_attenuated, 2500.0).max(1e-30);
    let uv_beta_slope = ((f_2500 / f_1500).ln() / (2500.0 / 1500.0_f64).ln()).clamp(-3.0, 3.5);

    // 7. Build spectroscopic output array with deterministic mock noise
    let mut rng = SplitMix64::new(req.seed);
    let mut spectrum = Vec::with_capacity(n_spec);
    let mut chi2_spec = 0.0;

    for i in 0..n_spec {
        let lam_rest = spec_lam[i];
        let lam_obs_um = lam_rest * (1.0 + req.redshift) * 1e-4;
        let f_mod = to_ujy(spec_att_conv[i], lam_rest);
        let f_intr = to_ujy(spec_intr_conv[i], lam_rest);
        let f_neb = to_ujy(l_neb_att[spec_start_idx + i], lam_rest);
        let sigma = (f_mod / req.spec_snr).max(1e-4);
        let noise = rng.next_normal() * sigma;
        let f_obs = (f_mod + noise).max(0.0);
        let resid = (f_obs - f_mod) / sigma;
        chi2_spec += resid * resid;

        spectrum.push(BagpipesSpectrumPoint {
            lambda_rest_a: lam_rest,
            lambda_obs_um: lam_obs_um,
            flux_model_ujy: f_mod,
            flux_intrinsic_ujy: f_intr,
            flux_obs_ujy: f_obs,
            flux_err_ujy: sigma,
            nebular_flux_ujy: f_neb,
        });
    }

    // 8. Integrate broadband photometry across standard UV-optical-NIR-JWST filters
    let sed_obs_um: Vec<f64> = sed_lambda
        .iter()
        .map(|&l| l * (1.0 + req.redshift) * 1e-4)
        .collect();
    let sed_fnu_ujy: Vec<f64> = sed_lambda
        .iter()
        .enumerate()
        .map(|(k, &l)| to_ujy(l_attenuated[k], l))
        .collect();

    let mut photometry = Vec::with_capacity(STANDARD_FILTERS.len());
    let mut chi2_phot = 0.0;
    for fdef in STANDARD_FILTERS {
        let lo = fdef.lambda_eff_um - 0.5 * fdef.bandwidth_um;
        let hi = fdef.lambda_eff_um + 0.5 * fdef.bandwidth_um;
        let f_mod = bandpass_mean(&sed_obs_um, &sed_fnu_ujy, lo, hi, fdef.lambda_eff_um);
        let sigma = (f_mod / req.phot_snr).max(1e-4);
        let noise = rng.next_normal() * sigma;
        let f_obs = (f_mod + noise).max(1e-6);
        let resid_sigma = (f_obs - f_mod) / sigma;
        chi2_phot += resid_sigma * resid_sigma;

        photometry.push(BagpipesPhotometryPoint {
            band: fdef.band.to_string(),
            filter_file: fdef.filter_file.to_string(),
            lambda_eff_um: fdef.lambda_eff_um,
            bandwidth_um: fdef.bandwidth_um,
            flux_model_ujy: f_mod,
            flux_obs_ujy: f_obs,
            flux_err_ujy: sigma,
            ab_mag_model: ujy_to_ab_mag(f_mod),
            ab_mag_obs: ujy_to_ab_mag(f_obs),
            residual_sigma: resid_sigma,
        });
    }

    let n_dof = (n_spec + photometry.len()).saturating_sub(7).max(1) as f64;
    let chi2_reduced = (chi2_spec + chi2_phot) / n_dof;

    let summary = BagpipesSummary {
        cosmic_age_gyr: t_obs,
        luminosity_distance_mpc: dl_mpc,
        log10_mstar_msun: log10_mstar,
        log10_mass_formed_msun: req.log10_mass_formed,
        return_fraction,
        mass_weighted_age_gyr,
        formation_redshift,
        sfr_100myr_msun_yr: sfr_100,
        log10_ssfr_yr: log10_ssfr,
        normalized_sfr,
        quenching_timescale_gyr,
        quenching_state,
        dn4000,
        hdelta_a_angstrom: hdelta_a,
        ew_halpha_angstrom: ew_halpha,
        ew_oiii_5007_angstrom: ew_oiii,
        uv_beta_slope,
        chi2_spec,
        chi2_phot,
        chi2_reduced,
    };

    let python_script = generate_bagpipes_python_script_with_age(&req, t_obs);
    let bibtex = bagpipes_bibtex();

    BagpipesRunResult {
        request: req,
        summary,
        sfh,
        spectrum,
        photometry,
        posterior: Vec::new(),
        python_script,
        bibtex,
        posterior_method: String::new(),
        clamped: Vec::new(),
        mock_spectrum_txt: String::new(),
        mock_photometry_txt: String::new(),
    }
}

/// Run the native preview model, then summarise the posterior of its free parameters given the
/// mock data with a Laplace (Fisher-matrix) approximation (see [`laplace_posterior`]).
/// The galaxy and mock bands of `run_bagpipes_studio`, for Bagpipes to model (`scripts/upstream_lab_worker.py`).
pub fn upstream_input(res: &BagpipesRunResult) -> serde_json::Value {
    serde_json::json!({
        "request": res.request, "sfh": res.sfh, "spectrum": res.spectrum, "photometry": res.photometry,
        "cosmic_age_gyr": res.summary.cosmic_age_gyr,
    })
}

/// Rewrite the mock data files of an answer whose spectrum and photometry come from Bagpipes itself.
pub fn refresh_mock_files(answer: &mut serde_json::Value, version: &str) -> Result<(), String> {
    let res: BagpipesRunResult = serde_json::from_value(answer.clone()).map_err(|e| e.to_string())?;
    let source = format!("bagpipes {version} model");
    let from_package = |txt: String| txt.replace("HaloSight native preview model", &source);
    answer["mock_spectrum_txt"] = from_package(mock_spectrum_txt(&res)).into();
    answer["mock_photometry_txt"] = from_package(mock_photometry_txt(&res)).into();
    Ok(())
}

pub fn run_bagpipes_studio(raw_req: &BagpipesRunRequest) -> BagpipesRunResult {
    let mut res = forward_bagpipes(raw_req);
    res.clamped = raw_req.clamped_fields(&res.request);
    laplace_posterior(&mut res);
    res.mock_spectrum_txt = mock_spectrum_txt(&res);
    res.mock_photometry_txt = mock_photometry_txt(&res);
    res
}

/// Free parameter of the Laplace fit, in the coordinate the exported script samples
/// (log10 where `run_bagpipes.py` declares a `log_10` prior).
struct FitParam {
    name: &'static str,
    log: bool,
    lo: f64,
    hi: f64,
}

impl FitParam {
    fn new(name: &'static str, log: bool, lo: f64, hi: f64) -> Self {
        if log {
            Self { name, log, lo: lo.log10(), hi: hi.log10() }
        } else {
            Self { name, log, lo, hi }
        }
    }

    fn get(&self, req: &BagpipesRunRequest) -> f64 {
        let v = match self.name {
            "log10_mass_formed" => req.log10_mass_formed,
            "metallicity_zsun" => req.metallicity_zsun,
            "tau_gyr" => req.tau_gyr,
            "alpha" => req.alpha,
            "beta" => req.beta,
            "age_gyr" => req.age_gyr,
            "av_mag" => req.av_mag,
            "salim_delta" => req.salim_delta,
            "salim_bump" => req.salim_bump,
            "log_u" => req.log_u,
            _ => req.velocity_dispersion_kms,
        };
        if self.log { v.log10() } else { v }
    }

    fn set(&self, req: &mut BagpipesRunRequest, x: f64) {
        let v = if self.log { 10.0_f64.powf(x) } else { x };
        match self.name {
            "log10_mass_formed" => req.log10_mass_formed = v,
            "metallicity_zsun" => req.metallicity_zsun = v,
            "tau_gyr" => req.tau_gyr = v,
            "alpha" => req.alpha = v,
            "beta" => req.beta = v,
            "age_gyr" => req.age_gyr = v,
            "av_mag" => req.av_mag = v,
            "salim_delta" => req.salim_delta = v,
            "salim_bump" => req.salim_bump = v,
            "log_u" => req.log_u = v,
            _ => req.velocity_dispersion_kms = v,
        }
    }
}

/// Parameters `run_bagpipes.py` fits, with the same bounds as `sanitized()`. Redshift is held at
/// the input value; the script's calibration polynomial and noise scaling are not marginalised.
fn laplace_fit_params(req: &BagpipesRunRequest, t_obs: f64) -> Vec<FitParam> {
    let mut p = vec![
        FitParam::new("log10_mass_formed", false, LOG10_MASS_RANGE.0, LOG10_MASS_RANGE.1),
        FitParam::new("metallicity_zsun", true, METALLICITY_RANGE.0, METALLICITY_RANGE.1),
        FitParam::new("tau_gyr", false, TAU_MIN_GYR, req.tau_max_gyr(t_obs)),
    ];
    match req.sfh_kind {
        BagpipesSfhKind::DoublePowerLaw => {
            p.push(FitParam::new("alpha", true, SLOPE_RANGE.0, SLOPE_RANGE.1));
            p.push(FitParam::new("beta", true, SLOPE_RANGE.0, SLOPE_RANGE.1));
        }
        BagpipesSfhKind::DelayedTau => {
            p.push(FitParam::new("age_gyr", false, AGE_MIN_GYR, (t_obs * 0.98).max(0.1)));
        }
    }
    p.push(FitParam::new("av_mag", false, AV_RANGE.0, AV_RANGE.1));
    if req.dust_law == BagpipesDustLaw::Salim {
        p.push(FitParam::new("salim_delta", false, SALIM_DELTA_RANGE.0, SALIM_DELTA_RANGE.1));
        p.push(FitParam::new("salim_bump", false, SALIM_BUMP_RANGE.0, SALIM_BUMP_RANGE.1));
    }
    // Always present so its row is reported; with nebular emission off its column is exactly zero.
    p.push(FitParam::new("log_u", false, LOG_U_RANGE.0, LOG_U_RANGE.1));
    p.push(FitParam::new("velocity_dispersion_kms", false, VELDISP_RANGE.0, VELDISP_RANGE.1));
    p
}

fn model_fluxes(res: &BagpipesRunResult) -> Vec<f64> {
    res.spectrum
        .iter()
        .map(|p| p.flux_model_ujy)
        .chain(res.photometry.iter().map(|p| p.flux_model_ujy))
        .collect()
}

/// In-place lower Cholesky factor of a symmetric n x n matrix; `None` unless positive definite.
fn cholesky_lower(a: &[f64], n: usize) -> Option<Vec<f64>> {
    let mut l = vec![0.0; n * n];
    for i in 0..n {
        for j in 0..=i {
            let s = a[i * n + j] - (0..j).map(|k| l[i * n + k] * l[j * n + k]).sum::<f64>();
            if i == j {
                if s <= 0.0 || !s.is_finite() {
                    return None;
                }
                l[i * n + i] = s.sqrt();
            } else {
                l[i * n + j] = s / l[j * n + j];
            }
        }
    }
    Some(l)
}

/// Solve L y = b (lower) when `transpose` is false, L^T y = b otherwise.
fn triangular_solve(l: &[f64], n: usize, b: &[f64], transpose: bool) -> Vec<f64> {
    let mut y = b.to_vec();
    if transpose {
        for i in (0..n).rev() {
            let s: f64 = (i + 1..n).map(|k| l[k * n + i] * y[k]).sum();
            y[i] = (y[i] - s) / l[i * n + i];
        }
    } else {
        for i in 0..n {
            let s: f64 = (0..i).map(|k| l[i * n + k] * y[k]).sum();
            y[i] = (y[i] - s) / l[i * n + i];
        }
    }
    y
}

fn percentile_sorted(xs: &[f64], q: f64) -> f64 {
    let pos = q * (xs.len() - 1) as f64;
    let i = pos.floor() as usize;
    let j = (i + 1).min(xs.len() - 1);
    xs[i] + (pos - i as f64) * (xs[j] - xs[i])
}

/// Accepted posterior draws used for the 16/50/84th percentiles.
const LAPLACE_DRAWS: usize = 160;

/// Laplace approximation (Tegmark, Taylor & Heavens 1997, ApJ, 480, 22) to the posterior of the
/// native preview model's free parameters given the mock spectrum and photometry:
/// - Jacobian J of all model fluxes by central finite differences (one-sided at a bound),
///   Fisher matrix F = J^T W J with W = diag(1/sigma^2) from the mock errors.
/// - Mode: Levenberg-Marquardt (Press et al. 2007, Numerical Recipes 3rd ed., Sec. 15.5.2) from
///   the input values on the drawn noise, steps clipped to the prior box and accepted only when the
///   full model's chi^2 drops. Covariance F^-1 at the mode.
/// - Uniform priors of `run_bagpipes.py`: the Gaussian is truncated to the prior box, and a
///   parameter that moves chi^2 by less than 1 across its whole prior range is reported as
///   unconstrained and drawn from its uniform prior. Active parameters whose Laplace marginal sd
///   exceeds their prior width (near-singular F) are drawn by exact uniform-proposal rejection
///   with the conditional Gaussian for the rest, and reported as unconstrained.
/// - Fewer than `LAPLACE_DRAWS` accepted draws: not identifiable, every row shows the prior and is
///   unconstrained. A row whose 16th and 84th percentiles coincide is never marked constrained.
/// - Derived rows (stellar mass, mass-weighted age, quenching timescale) push each accepted draw
///   through the forward model. chi^2 is the full model's at the mode.
fn laplace_posterior(res: &mut BagpipesRunResult) {
    let req = res.request.clone();
    let t_obs = res.summary.cosmic_age_gyr;
    let params = laplace_fit_params(&req, t_obs);
    let n_par = params.len();
    let data: Vec<f64> = res
        .spectrum
        .iter()
        .map(|p| p.flux_obs_ujy)
        .chain(res.photometry.iter().map(|p| p.flux_obs_ujy))
        .collect();
    let inv_var: Vec<f64> = res
        .spectrum
        .iter()
        .map(|p| p.flux_err_ujy)
        .chain(res.photometry.iter().map(|p| p.flux_err_ujy))
        .map(|s| 1.0 / (s * s))
        .collect();
    let n_obs = data.len();
    let with_x = |x: &[f64]| -> BagpipesRunRequest {
        let mut r = req.clone();
        for (p, &xi) in params.iter().zip(x) {
            p.set(&mut r, xi);
        }
        r
    };
    let chi2_of = |m: &[f64]| -> f64 { (0..n_obs).map(|k| (data[k] - m[k]).powi(2) * inv_var[k]).sum() };
    // Jacobian columns d m / d x_i at x (model m already evaluated there).
    let jacobian = |x: &[f64], m: &[f64]| -> Vec<Vec<f64>> {
        params
            .iter()
            .enumerate()
            .map(|(i, p)| {
                let h = 1e-3 * (p.hi - p.lo);
                let (xa, xb) = if x[i] + h > p.hi {
                    (x[i] - h, x[i])
                } else if x[i] - h < p.lo {
                    (x[i], x[i] + h)
                } else {
                    (x[i] - h, x[i] + h)
                };
                let eval = |xv: f64| -> Vec<f64> {
                    if xv == x[i] {
                        return m.to_vec();
                    }
                    let mut xs = x.to_vec();
                    xs[i] = xv;
                    model_fluxes(&forward_bagpipes(&with_x(&xs)))
                };
                let (ma, mb) = (eval(xa), eval(xb));
                (0..n_obs).map(|k| (mb[k] - ma[k]) / (xb - xa)).collect()
            })
            .collect()
    };
    let fisher_of = |jac: &[Vec<f64>], idx: &[usize]| -> Vec<f64> {
        let n = idx.len();
        (0..n * n)
            .map(|ab| (0..n_obs).map(|k| jac[idx[ab / n]][k] * inv_var[k] * jac[idx[ab % n]][k]).sum())
            .collect()
    };

    let x0: Vec<f64> = params.iter().map(|p| p.get(&req).clamp(p.lo, p.hi)).collect();
    let m0 = model_fluxes(&forward_bagpipes(&with_x(&x0)));
    let jac0 = jacobian(&x0, &m0);

    // Constrained subset: chi^2 changes by >= 1 across the prior range, and F is positive definite.
    let mut active: Vec<usize> = (0..n_par)
        .filter(|&i| {
            let fii: f64 = (0..n_obs).map(|k| jac0[i][k] * jac0[i][k] * inv_var[k]).sum();
            fii.sqrt() * (params[i].hi - params[i].lo) >= 1.0
        })
        .collect();
    while !active.is_empty() {
        let n = active.len();
        let f = fisher_of(&jac0, &active);
        if cholesky_lower(&f, n).is_some() {
            break;
        }
        // Degenerate direction: drop the least informative parameter and retry.
        let worst = (0..n)
            .min_by(|&a, &b| {
                let wa = f[a * n + a] * (params[active[a]].hi - params[active[a]].lo).powi(2);
                let wb = f[b * n + b] * (params[active[b]].hi - params[active[b]].lo).powi(2);
                wa.total_cmp(&wb)
            })
            .unwrap_or(0);
        active.remove(worst);
    }
    let n_act = active.len();

    // Levenberg-Marquardt over the active parameters.
    let (mut x, mut m, mut jac) = (x0.clone(), m0, jac0);
    let mut chi2 = chi2_of(&m);
    let mut lambda = 1e-3;
    if n_act > 0 {
        for _ in 0..30 {
            let f = fisher_of(&jac, &active);
            let grad: Vec<f64> = active
                .iter()
                .map(|&i| (0..n_obs).map(|k| jac[i][k] * inv_var[k] * (data[k] - m[k])).sum())
                .collect();
            let mut accepted = false;
            while lambda < 1e8 {
                let mut a = f.clone();
                for d in 0..n_act {
                    a[d * n_act + d] *= 1.0 + lambda;
                }
                let Some(l) = cholesky_lower(&a, n_act) else {
                    lambda *= 10.0;
                    continue;
                };
                let dx = triangular_solve(&l, n_act, &triangular_solve(&l, n_act, &grad, false), true);
                let mut x_try = x.clone();
                for (d, &i) in active.iter().enumerate() {
                    x_try[i] = (x[i] + dx[d]).clamp(params[i].lo, params[i].hi);
                }
                let m_try = model_fluxes(&forward_bagpipes(&with_x(&x_try)));
                let chi2_try = chi2_of(&m_try);
                if chi2_try < chi2 {
                    let gain = chi2 - chi2_try;
                    x = x_try;
                    m = m_try;
                    chi2 = chi2_try;
                    lambda = (lambda * 0.1).max(1e-7);
                    accepted = gain > 1e-3;
                    break;
                }
                lambda *= 10.0;
            }
            if !accepted {
                break;
            }
            jac = jacobian(&x, &m);
        }
    }
    let x_hat = x;

    // Covariance F^-1 at the mode (fall back to the start-point Fisher if F lost definiteness).
    let mut f_act = fisher_of(&jac, &active);
    let chol = cholesky_lower(&f_act, n_act).unwrap_or_else(|| {
        let j0 = jacobian(&x0, &model_fluxes(&forward_bagpipes(&with_x(&x0))));
        f_act = fisher_of(&j0, &active);
        cholesky_lower(&f_act, n_act).unwrap_or_default()
    });

    // Flat block: active parameters whose Laplace marginal sd, sqrt(diag F^-1) = |L^-1 e_d|, exceeds
    // their prior width. The truncated Gaussian is then nearly uniform along them and plain
    // rejection against the box almost never accepts (near-singular F), so they are proposed
    // uniformly and weighted exactly (see the sampler below).
    let mut fb: Vec<usize> = (0..n_act)
        .filter(|&d| {
            let mut e = vec![0.0; n_act];
            e[d] = 1.0;
            let sd = triangular_solve(&chol, n_act, &e, false).iter().map(|v| v * v).sum::<f64>().sqrt();
            sd > params[active[d]].hi - params[active[d]].lo
        })
        .collect();
    let block_c = |fb: &[usize]| -> (Vec<usize>, Option<Vec<f64>>) {
        let cb: Vec<usize> = (0..n_act).filter(|d| !fb.contains(d)).collect();
        let n_c = cb.len();
        let f_cc: Vec<f64> = (0..n_c * n_c).map(|ab| f_act[cb[ab / n_c] * n_act + cb[ab % n_c]]).collect();
        (cb, cholesky_lower(&f_cc, n_c))
    };
    let (mut cb, mut chol_c) = block_c(&fb);
    if chol_c.is_none() {
        // A principal block of a positive-definite F is positive definite; on round-off fall back to
        // the joint Gaussian.
        fb.clear();
        (cb, chol_c) = block_c(&fb);
    }
    let chol_c = chol_c.unwrap_or_default();
    let n_c = cb.len();
    let (mut lo_hit, mut hi_hit) = (Vec::new(), Vec::new());
    let mut on_bound: Vec<usize> = Vec::new();
    for (d, &i) in active.iter().enumerate() {
        let p = &params[i];
        if x_hat[i] <= p.lo + 1e-9 * (p.hi - p.lo) {
            lo_hit.push(p.name);
            on_bound.push(d);
        } else if x_hat[i] >= p.hi - 1e-9 * (p.hi - p.lo) {
            hi_hit.push(p.name);
            on_bound.push(d);
        }
    }

    let n_spec = res.spectrum.len();
    let (mut chi2_spec, mut chi2_phot) = (0.0, 0.0);
    for k in 0..n_obs {
        let r2 = (data[k] - m[k]).powi(2) * inv_var[k];
        if k < n_spec {
            chi2_spec += r2;
        } else {
            chi2_phot += r2;
        }
    }
    res.summary.chi2_spec = chi2_spec;
    res.summary.chi2_phot = chi2_phot;
    res.summary.chi2_reduced = (chi2_spec + chi2_phot) / n_obs.saturating_sub(n_act).max(1) as f64;

    // Draws from N(x_hat, F^-1) truncated to the prior box, exact and independent. With F
    // partitioned into the flat block f and the rest c, N(x) = N(x_f; x_hat_f, S^-1) N(x_c | x_f) with
    // S = F_ff - F_fc F_cc^-1 F_cf and x_c | x_f ~ N(x_hat_c - F_cc^-1 F_cf (x_f - x_hat_f), F_cc^-1).
    // Propose x_f uniformly on its box and accept with exp(-(x_f - x_hat_f)^T S (x_f - x_hat_f) / 2)
    // <= 1, draw x_c from the conditional, and reject the pair if x_c leaves the box. With no flat
    // block this is plain rejection of x_hat + L^-T z.
    let mut rng = SplitMix64::new(req.seed ^ 0x5DEE_CE66_D1A4_F87D);
    let mut draws: Vec<BagpipesRunRequest> = Vec::with_capacity(LAPLACE_DRAWS);
    let mut tries = 0usize;
    while draws.len() < LAPLACE_DRAWS && tries < 2000 * LAPLACE_DRAWS {
        tries += 1;
        let mut x = x_hat.clone();
        if !fb.is_empty() {
            for &d in &fb {
                let p = &params[active[d]];
                x[active[d]] = p.lo + (p.hi - p.lo) * rng.next_f64();
            }
            let dev = |d: usize| x[active[d]] - x_hat[active[d]];
            let g: Vec<f64> = cb.iter().map(|&c| fb.iter().map(|&f| f_act[c * n_act + f] * dev(f)).sum()).collect();
            let w = if n_c > 0 { triangular_solve(&chol_c, n_c, &triangular_solve(&chol_c, n_c, &g, false), true) } else { Vec::new() };
            let q_ff: f64 = fb.iter().map(|&a| fb.iter().map(|&b| dev(a) * f_act[a * n_act + b] * dev(b)).sum::<f64>()).sum();
            let q = (q_ff - g.iter().zip(&w).map(|(a, b)| a * b).sum::<f64>()).max(0.0);
            if rng.next_f64() >= (-0.5 * q).exp() {
                continue;
            }
            for (k, &c) in cb.iter().enumerate() {
                x[active[c]] -= w[k];
            }
        }
        let z: Vec<f64> = (0..n_c).map(|_| rng.next_normal()).collect();
        let dx = if n_c > 0 { triangular_solve(&chol_c, n_c, &z, true) } else { Vec::new() };
        for (k, &c) in cb.iter().enumerate() {
            x[active[c]] += dx[k];
        }
        for (i, p) in params.iter().enumerate() {
            if !active.contains(&i) {
                x[i] = p.lo + (p.hi - p.lo) * rng.next_f64();
            }
        }
        if params.iter().zip(&x).any(|(p, &xi)| !(p.lo..=p.hi).contains(&xi)) {
            continue;
        }
        let mut r = req.clone();
        for (p, &xi) in params.iter().zip(&x) {
            p.set(&mut r, xi);
        }
        draws.push(r);
    }
    // Too few accepted draws for percentiles: the fit is not identifiable on this mock. Report the
    // uniform prior for every row, all marked unconstrained, never a zero-width interval.
    let identified = draws.len() == LAPLACE_DRAWS;
    let n_accepted = draws.len();
    if !identified {
        draws.clear();
        while draws.len() < LAPLACE_DRAWS {
            let mut r = req.clone();
            for p in &params {
                p.set(&mut r, p.lo + (p.hi - p.lo) * rng.next_f64());
            }
            draws.push(r);
        }
    }
    let derived: Vec<(f64, f64, f64)> = draws
        .iter()
        .map(|r| {
            let s = forward_bagpipes(r).summary;
            (s.log10_mstar_msun, s.mass_weighted_age_gyr, s.quenching_timescale_gyr)
        })
        .collect();

    // Constrained: identified fit, parameter active, not in the prior-dominated flat block,
    // and mode strictly inside the prior bounds (at a bound the gradient is nonzero and the
    // truncated Laplace Gaussian under-covers).
    let is_active = |name: &str| {
        identified
            && params
                .iter()
                .position(|p| p.name == name)
                .and_then(|i| active.iter().position(|&a| a == i))
                .is_some_and(|d| !fb.contains(&d) && !on_bound.contains(&d))
    };
    let sfh_constrained = ["log10_mass_formed", "tau_gyr", "alpha", "beta", "age_gyr"]
        .iter()
        .any(|n| is_active(n));
    let row = |name: &str, label: &str, unit: &str, vals: Vec<f64>, lo: f64, hi: f64, constrained: bool| {
        let mut v = vals;
        v.sort_by(|a, b| a.total_cmp(b));
        let (p16, p84) = (percentile_sorted(&v, 0.16), percentile_sorted(&v, 0.84));
        BagpipesPosteriorParam {
            name: name.to_string(),
            label: label.to_string(),
            unit: unit.to_string(),
            p16,
            p50: percentile_sorted(&v, 0.50),
            p84,
            prior_min: lo,
            prior_max: hi,
            // A derived quantity can pile every draw on one value (quenching timescale: SFH grid
            // step or its 0.05 Gyr floor); a zero-width interval is not a measurement.
            constrained: constrained && p84 > p16,
        }
    };
    res.posterior = vec![
        row("log10_mstar", "Stellar Mass", "log10(M*/Msun)", derived.iter().map(|d| d.0).collect(), 7.0, 12.5, sfh_constrained),
        row("mass_weighted_age", "Mass-Weighted Age", "Gyr", derived.iter().map(|d| d.1).collect(), 0.01, t_obs, sfh_constrained),
        row("metallicity", "Metallicity Z", "Z_sun", draws.iter().map(|r| r.metallicity_zsun).collect(), 0.02, 2.5, is_active("metallicity_zsun")),
        row("av_mag", "Dust Attenuation A_V", "mag", draws.iter().map(|r| r.av_mag).collect(), 0.0, 4.0, is_active("av_mag")),
        row("log_u", "Ionization log U", "dex", draws.iter().map(|r| r.log_u).collect(), -4.0, -1.0, is_active("log_u")),
        row("veldisp", "Velocity Dispersion", "km/s", draws.iter().map(|r| r.velocity_dispersion_kms).collect(), 30.0, 500.0, is_active("velocity_dispersion_kms")),
        row("quenching_timescale", "Quenching Timescale", "Gyr", derived.iter().map(|d| d.2).collect(), 0.05, t_obs, sfh_constrained),
    ];
    let n_free = (0..n_act)
        .filter(|d| !fb.contains(d) && !on_bound.contains(d))
        .count();
    let unresolved: Vec<&str> =
        res.posterior.iter().filter(|p| p.p84 <= p.p16).map(|p| p.name.as_str()).collect();
    let mut method = if identified {
        format!(
            "Laplace (Fisher-matrix) approximation on the native preview model: {n_free} of {n_par} parameters constrained, {LAPLACE_DRAWS} draws inside the prior box"
        )
    } else {
        format!(
            "Laplace (Fisher-matrix) approximation on the native preview model: not identifiable, {n_accepted} of {LAPLACE_DRAWS} draws inside the prior box after {tries} proposals; rows show the uniform prior"
        )
    };
    if !fb.is_empty() {
        let names: Vec<&str> = fb.iter().map(|&d| params[active[d]].name).collect();
        let _ = write!(method, "; Laplace sd wider than the prior for {}", names.join(", "));
    }
    if !lo_hit.is_empty() || !hi_hit.is_empty() {
        let names: Vec<&str> = lo_hit.iter().chain(&hi_hit).copied().collect();
        let _ = write!(method, "; mode on a prior bound for {} (reported unconstrained)", names.join(", "));
    }
    if !unresolved.is_empty() {
        let _ = write!(method, "; every draw at one value for {}, reported unconstrained", unresolved.join(", "));
    }
    res.posterior_method = method;
}

/// f_nu [uJy] -> f_lambda [erg/s/cm^2/A] at observed wavelength `lambda_obs_a`.
fn ujy_to_flambda(f_ujy: f64, lambda_obs_a: f64) -> f64 {
    f_ujy * 1e-29 * C_ANGSTROM_S / (lambda_obs_a * lambda_obs_a)
}

/// Mock spectrum in the layout `run_bagpipes.py`'s `load_data` and Bagpipes' default
/// `spec_units="ergscma"` expect: observed-frame wavelength [A], f_lambda, f_lambda error.
fn mock_spectrum_txt(res: &BagpipesRunResult) -> String {
    let mut out = String::with_capacity(64 * (res.spectrum.len() + 2));
    let _ = writeln!(out, "# {} mock spectrum (HaloSight native preview model, seed {})", res.request.preset_id, res.request.seed);
    let _ = writeln!(out, "# wavelength_obs_A f_lambda_erg_s_cm2_A f_lambda_err_erg_s_cm2_A");
    for p in &res.spectrum {
        let lam = p.lambda_obs_um * 1e4;
        let _ = writeln!(out, "{lam:.4} {:.6e} {:.6e}", ujy_to_flambda(p.flux_obs_ujy, lam), ujy_to_flambda(p.flux_err_ujy, lam));
    }
    out
}

/// Mock photometry for `load_data` with `phot_units="mujy"`: flux and error [uJy], one row per
/// filter in `filt_list` order.
fn mock_photometry_txt(res: &BagpipesRunResult) -> String {
    let mut out = String::with_capacity(48 * (res.photometry.len() + 2));
    let _ = writeln!(out, "# {} mock photometry (HaloSight native preview model, seed {})", res.request.preset_id, res.request.seed);
    let _ = writeln!(out, "# flux_uJy flux_err_uJy  (rows follow filt_list in run_bagpipes.py)");
    for p in &res.photometry {
        let _ = writeln!(out, "{:.6e} {:.6e}  # {}", p.flux_obs_ujy, p.flux_err_ujy, p.band);
    }
    out
}

fn interp_at(xs: &[f64], ys: &[f64], x: f64) -> f64 {
    if xs.is_empty() {
        return 0.0;
    }
    if x <= xs[0] {
        return ys[0];
    }
    if x >= xs[xs.len() - 1] {
        return ys[ys.len() - 1];
    }
    let idx = xs.partition_point(|&v| v < x).clamp(1, xs.len() - 1);
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let t = if (x1 - x0).abs() > 1e-12 {
        (x - x0) / (x1 - x0)
    } else {
        0.0
    };
    ys[idx - 1] + t * (ys[idx] - ys[idx - 1])
}

fn mean_in_range(xs: &[f64], ys: &[f64], lo: f64, hi: f64) -> f64 {
    let mut sum = 0.0;
    let mut count = 0usize;
    for (&x, &y) in xs.iter().zip(ys.iter()) {
        if x >= lo && x <= hi {
            sum += y;
            count += 1;
        }
    }
    if count > 0 {
        sum / count as f64
    } else {
        interp_at(xs, ys, 0.5 * (lo + hi))
    }
}

/// Add a Gaussian emission line centered at `lam0` with width `sigma_lam` and total luminosity
/// `line_lum`, normalized by its exact discrete trapezoidal integral on `sed_lambda` so that
/// non-uniform wavelength grids conserve integrated line flux.
#[cfg(test)]
fn add_normalized_gaussian_line(
    sed_lambda: &[f64],
    l_neb: &mut [f64],
    lam0: f64,
    sigma_lam: f64,
    line_lum: f64,
) {
    let mut scratch = Vec::with_capacity(32);
    add_normalized_gaussian_line_with_scratch(
        sed_lambda,
        l_neb,
        lam0,
        sigma_lam,
        line_lum,
        &mut scratch,
    );
}

fn add_normalized_gaussian_line_with_scratch(
    sed_lambda: &[f64],
    l_neb: &mut [f64],
    lam0: f64,
    sigma_lam: f64,
    line_lum: f64,
    entries: &mut Vec<(usize, f64)>,
) {
    let n = sed_lambda.len();
    if n < 2 || sigma_lam <= 0.0 || line_lum <= 0.0 {
        return;
    }
    entries.clear();
    let inv_sigma = 1.0 / sigma_lam;
    let lo_lam = lam0 - 5.0 * sigma_lam;
    let hi_lam = lam0 + 5.0 * sigma_lam;
    let start = sed_lambda.partition_point(|&lam| lam < lo_lam);
    for (k, &lam) in sed_lambda.iter().enumerate().skip(start) {
        if lam > hi_lam {
            break;
        }
        let d = (lam - lam0) * inv_sigma;
        if d.abs() <= 5.0 {
            entries.push((k, (-0.5 * d * d).exp()));
        }
    }
    let mut trapz = 0.0;
    for &(k, w) in entries.iter() {
        let dlam_left = if k > 0 { sed_lambda[k] - sed_lambda[k - 1] } else { 0.0 };
        let dlam_right = if k + 1 < n { sed_lambda[k + 1] - sed_lambda[k] } else { 0.0 };
        trapz += w * 0.5 * (dlam_left + dlam_right);
    }
    if trapz > 0.0 {
        let scale = line_lum / trapz;
        for &(k, w) in entries.iter() {
            l_neb[k] += w * scale;
        }
    }
}

/// Photon-counting AB bandpass mean: integral(F_nu(lambda) * dlambda/lambda) / integral(dlambda/lambda)
/// evaluated by trapezoidal integration over clipped segments `[x0.max(lo), x1.min(hi)]` with
/// linear endpoint interpolation, eliminating density bias across piecewise non-uniform grids.
fn bandpass_mean(xs: &[f64], ys: &[f64], lo: f64, hi: f64, center: f64) -> f64 {
    let n = xs.len();
    if n == 0 || ys.len() != n || hi < xs[0] || lo > xs[n - 1] {
        return 0.0;
    }
    if n == 1 || hi <= lo {
        return if center >= xs[0] && center <= xs[n - 1] {
            interp_at(xs, ys, center)
        } else {
            0.0
        };
    }
    let mut num = 0.0;
    let mut den = 0.0;
    let start = xs.partition_point(|&x| x <= lo).saturating_sub(1);
    for i in start..(n - 1) {
        let x0 = xs[i];
        let x1 = xs[i + 1];
        if x1 <= lo {
            continue;
        }
        if x0 >= hi {
            break;
        }
        let a = x0.max(lo);
        let b = x1.min(hi);
        if b <= a || x1 <= x0 || a <= 0.0 {
            continue;
        }
        let inv_dx = 1.0 / (x1 - x0);
        let ya = ys[i] + (ys[i + 1] - ys[i]) * ((a - x0) * inv_dx);
        let yb = ys[i] + (ys[i + 1] - ys[i]) * ((b - x0) * inv_dx);
        let dl = b - a;
        let inv_a = 1.0 / a;
        let inv_b = 1.0 / b;
        num += 0.5 * (ya * inv_a + yb * inv_b) * dl;
        den += 0.5 * (inv_a + inv_b) * dl;
    }
    if den > 0.0 {
        num / den
    } else if center >= xs[0] && center <= xs[n - 1] {
        interp_at(xs, ys, center)
    } else {
        0.0
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn ssp_luminosity_and_mass_return_follow_bc03() {
        // The blackbodies must carry the tabulated luminosity: their normalisation was 1.7 times too high.
        let norm = 15.0 / PI.powi(4) * 14_387.769_f64.powi(4) / 1.0e4;
        assert!((norm / 6.598e11 - 1.0).abs() < 1e-3, "{norm}");
        for &(age, l_bol, returned) in &BC03_SOLAR {
            let n = 4000;
            let step = (50_000.0_f64 / 200.0).ln() / n as f64;
            let sum: f64 = (0..n)
                .map(|i| 200.0 * ((i as f64 + 0.5) * step).exp())
                .map(|lam| ssp_l_lambda_per_msun(lam, age, 1.0) * lam * step)
                .sum();
            assert!((0.4..=1.05).contains(&(sum / l_bol)), "age {age}: {sum} L_sun/M_sun, BC03 {l_bol}");
            assert!((bc03_solar(age).1 - returned).abs() < 1e-9);
        }
        assert!((bc03_solar(3.3).1 - 0.48).abs() < 0.01);
    }

    #[test]
    fn test_cosmic_age_and_luminosity_distance() {
        let t0 = cosmic_age_gyr(0.0);
        assert!((t0 - 13.797).abs() < 0.1, "Planck18 t(0) expected ~13.797 Gyr, got {t0}");
        let t1 = cosmic_age_gyr(1.0);
        assert!(t1 > 5.7 && t1 < 6.0, "Planck18 t(1) expected ~5.86 Gyr, got {t1}");
        let dl1 = luminosity_distance_mpc(1.0);
        assert!((dl1 - 6802.5).abs() < 5.0, "Planck18 d_L(1) expected ~6802.5 Mpc, got {dl1}");
    }

    #[test]
    fn test_double_power_law_and_delayed_tau_forward_model() {
        let q_req = BagpipesRunRequest::preset("quiescent_z1");
        let q_res = run_bagpipes_studio(&q_req);
        assert_eq!(q_res.sfh.len(), 120);
        assert!(!q_res.spectrum.is_empty());
        assert_eq!(q_res.photometry.len(), STANDARD_FILTERS.len());
        assert!(q_res.summary.log10_mstar_msun < q_res.summary.log10_mass_formed_msun);
        assert!(q_res.summary.mass_weighted_age_gyr > 1.0);
        assert!(q_res.summary.dn4000 > 1.25);

        let sf_req = BagpipesRunRequest::preset("jwst_highz_z6");
        let sf_res = run_bagpipes_studio(&sf_req);
        assert_eq!(sf_res.request.sfh_kind, BagpipesSfhKind::DelayedTau);
        assert!(sf_res.summary.ew_oiii_5007_angstrom > q_res.summary.ew_oiii_5007_angstrom);
        assert!(sf_res.summary.sfr_100myr_msun_yr > 0.5);
    }

    #[test]
    fn test_dust_laws_and_velocity_dispersion_broadening() {
        let k_uv = dust_attenuation_ratio(2175.0, BagpipesDustLaw::Calzetti, 0.0, 0.0);
        let k_bump = dust_attenuation_ratio(2175.0, BagpipesDustLaw::Salim, -0.2, 3.0);
        assert!(k_bump > k_uv, "Salim 2175 A UV bump should increase attenuation at 2175 A");

        let mut req_narrow = BagpipesRunRequest::preset("star_forming_z2");
        req_narrow.velocity_dispersion_kms = 50.0;
        let res_narrow = run_bagpipes_studio(&req_narrow);

        let mut req_broad = req_narrow.clone();
        req_broad.velocity_dispersion_kms = 350.0;
        let res_broad = run_bagpipes_studio(&req_broad);

        let peak_narrow = res_narrow
            .spectrum
            .iter()
            .map(|p| p.flux_model_ujy)
            .fold(0.0_f64, f64::max);
        let peak_broad = res_broad
            .spectrum
            .iter()
            .map(|p| p.flux_model_ujy)
            .fold(0.0_f64, f64::max);
        assert!(
            peak_narrow > peak_broad,
            "Higher velocity dispersion must broaden and lower peak emission lines ({peak_narrow} vs {peak_broad})"
        );
    }

    #[test]
    fn test_python_script_and_bibtex_generation() {
        let req = BagpipesRunRequest::preset("star_forming_z2");
        let res = run_bagpipes_studio(&req);
        assert!(res.python_script.contains("pipes.galaxy("));
        assert!(res.python_script.contains("pipes.fit("));
        assert!(res.python_script.contains("fit_instructions"));
        assert!(res.python_script.contains("\"type\": \"Salim\""));
        assert!(res.bibtex.contains("Carnall2018MNRAS.480.4379C"));
        assert!(res.bibtex.contains("Carnall2019MNRAS.490..417C"));
    }

    #[test]
    fn test_posterior_ordering_and_finiteness() {
        let req = BagpipesRunRequest::preset("post_starburst_z07");
        let res = run_bagpipes_studio(&req);
        assert!(!res.posterior.is_empty());
        for p in &res.posterior {
            assert!(p.p16.is_finite() && p.p50.is_finite() && p.p84.is_finite());
            assert!(p.p16 <= p.p50 && p.p50 <= p.p84);
        }
        assert!(res.summary.chi2_reduced.is_finite() && res.summary.chi2_reduced > 0.0);
    }

    #[test]
    fn test_nan_inf_and_injection_sanitization() {
        let req = BagpipesRunRequest {
            preset_id: "bad\"; import os; #".to_string(),
            redshift: f64::NAN,
            log10_mass_formed: f64::INFINITY,
            metallicity_zsun: f64::NEG_INFINITY,
            tau_gyr: f64::NAN,
            alpha: -999.0,
            beta: f64::INFINITY,
            av_mag: f64::NAN,
            velocity_dispersion_kms: f64::INFINITY,
            ..Default::default()
        };

        let res = run_bagpipes_studio(&req);
        assert!(!res.request.preset_id.contains('"'));
        assert!(!res.request.preset_id.contains(';'));
        assert!(!res.python_script.contains("import os"));
        assert!(res.summary.cosmic_age_gyr.is_finite());
        assert!(res.summary.luminosity_distance_mpc.is_finite());
        assert!(res.summary.log10_mstar_msun.is_finite());
        assert!(res.summary.chi2_reduced.is_finite());
        assert!(res.spectrum.iter().all(|p| {
            p.flux_model_ujy.is_finite()
                && p.flux_obs_ujy.is_finite()
                && p.flux_err_ujy.is_finite()
        }));
        assert!(res.photometry.iter().all(|p| {
            p.flux_model_ujy.is_finite()
                && p.ab_mag_model.is_finite()
                && p.residual_sigma.is_finite()
        }));
    }

    #[test]
    fn test_detect_local_bagpipes_engine_status() {
        let status = detect_local_bagpipes_engine();
        let status_cached = detect_local_bagpipes_engine();
        assert_eq!(status.active_engine, "native_rust");
        assert_eq!(status.external_available, status_cached.external_available);
        assert_eq!(status.external_version, status_cached.external_version);
        assert_eq!(status.python_executable, status_cached.python_executable);
        assert!(!status.note.is_empty());
        if let Some(ref exe) = status.python_executable {
            assert!(
                !exe.contains('/') && !exe.contains('\\'),
                "python_executable must not leak raw host filesystem paths: {exe}"
            );
        }
        if status.external_available {
            assert!(status.external_version.is_some());
        }
    }

    #[test]
    fn test_salim_attenuation_normalization_at_5500a() {
        for delta in [-0.6, -0.25, -0.15, 0.0, 0.25] {
            let ratio = dust_attenuation_ratio(5500.0, BagpipesDustLaw::Salim, delta, 0.0);
            assert!(
                (ratio - 1.0).abs() < 0.01,
                "Salim+18 A(5500 A)/A_V must equal ~1.0 for delta={delta}, got {ratio}"
            );
        }
    }

    #[test]
    fn test_highz_lyman_dropout_no_fabricated_flux() {
        let req = BagpipesRunRequest::preset("jwst_highz_z6");
        let res = run_bagpipes_studio(&req);
        let u_flux = res
            .photometry
            .iter()
            .find(|p| p.band == "u")
            .unwrap()
            .flux_model_ujy;
        let g_flux = res
            .photometry
            .iter()
            .find(|p| p.band == "g")
            .unwrap()
            .flux_model_ujy;
        let f277w_flux = res
            .photometry
            .iter()
            .find(|p| p.band == "F277W")
            .unwrap()
            .flux_model_ujy;
        assert!(f277w_flux > 0.0, "F277W should have positive detected flux");
        assert!(
            u_flux < 1e-4 * f277w_flux && g_flux < 1e-4 * f277w_flux,
            "At z=6.20, u ({u_flux}) and g ({g_flux}) bands below Lyman limit must drop out vs F277W ({f277w_flux})"
        );
        // Out-of-bounds bandpass must return 0.0 rather than clamping to endpoint
        let xs = [1.0, 2.0, 3.0];
        let ys = [10.0, 20.0, 30.0];
        assert_eq!(bandpass_mean(&xs, &ys, 0.2, 0.5, 0.35), 0.0);
        assert_eq!(bandpass_mean(&xs, &ys, 4.0, 5.0, 4.5), 0.0);
    }

    #[test]
    fn test_sub_10myr_young_continuum_responds_to_dust_eta() {
        let mut req_eta1 = BagpipesRunRequest::preset("star_forming_z2");
        req_eta1.include_nebular = false;
        req_eta1.av_mag = 1.0;
        req_eta1.dust_eta = 1.0;
        let res_eta1 = run_bagpipes_studio(&req_eta1);

        let mut req_eta3 = req_eta1.clone();
        req_eta3.dust_eta = 3.0;
        let res_eta3 = run_bagpipes_studio(&req_eta3);

        // Blue rest-frame optical flux (~3500 A) should drop when birth-cloud eta increases
        let f1 = res_eta1.spectrum[10].flux_model_ujy;
        let f3 = res_eta3.spectrum[10].flux_model_ujy;
        assert!(
            f3 < f1,
            "Birth-cloud dust_eta=3.0 must attenuate <10 Myr young stellar continuum below eta=1.0 ({f3} vs {f1})"
        );
    }

    #[test]
    fn test_nebular_lines_single_velocity_broadening_and_consistency() {
        let mut req = BagpipesRunRequest::preset("star_forming_z2");
        req.velocity_dispersion_kms = 200.0;
        req.include_nebular = true;
        let res_with_neb = run_bagpipes_studio(&req);

        let mut req_stellar = req.clone();
        req_stellar.include_nebular = false;
        let res_stellar = run_bagpipes_studio(&req_stellar);

        // At every wavelength, model flux = convolved stellar + single-broadened nebular
        for (p_tot, p_st) in res_with_neb.spectrum.iter().zip(res_stellar.spectrum.iter()) {
            let expected = p_st.flux_model_ujy + p_tot.nebular_flux_ujy;
            let diff = (p_tot.flux_model_ujy - expected).abs();
            assert!(
                diff <= 1e-9 * expected.max(1.0),
                "flux_model_ujy ({}) must equal stellar ({}) + nebular_flux_ujy ({}) without double broadening",
                p_tot.flux_model_ujy,
                p_st.flux_model_ujy,
                p_tot.nebular_flux_ujy
            );
        }
    }

    #[test]
    fn test_salim_dust_law_rv_eff_matches_salim18_eq5() {
        // Salim et al. (2018, ApJ 859, 11, Eq. 5):
        // R_V,eff = R_V,Calz / [(R_V,Calz + 1) * (0.44 / 0.55)^delta - R_V,Calz].
        // At lambda = 2175 A, Drude profile D(2175 A) = salim_bump, so
        // A(2175)/A_V(bump=B) - A(2175)/A_V(bump=0) = B / R_V,eff.
        let rv_calz = 4.05_f64;
        let bump = 3.0_f64;
        for &delta in &[-0.6_f64, -0.4, 0.0, 0.4] {
            let with_bump = dust_attenuation_ratio(2175.0, BagpipesDustLaw::Salim, delta, bump);
            let no_bump = dust_attenuation_ratio(2175.0, BagpipesDustLaw::Salim, delta, 0.0);
            let rv_eff_measured = bump / (with_bump - no_bump);
            let rv_eff_exact = (rv_calz
                / ((rv_calz + 1.0) * (0.44 / 0.55_f64).powf(delta) - rv_calz))
                .clamp(1.8, 7.5);
            assert!(
                (rv_eff_measured - rv_eff_exact).abs() < 1e-10,
                "Salim+18 R_V,eff mismatch at delta={delta}: got={rv_eff_measured:.6} vs exact={rv_eff_exact:.6}"
            );
        }
    }

    #[test]
    fn test_lyalpha_grid_sampling_and_nebular_line_flux_conservation() {
        // Build the same UV + Ly-alpha + optical wavelength grid used in run_bagpipes_studio
        let mut sed_lambda = Vec::new();
        for i in 0..100usize {
            let f = i as f64 / 100.0;
            sed_lambda.push(200.0 * (3400.0 / 200.0_f64).powf(f));
        }
        for m in -10..=10 {
            sed_lambda.push(1215.67 + 2.5 * m as f64);
        }
        sed_lambda.sort_by(|a, b| a.total_cmp(b));
        sed_lambda.dedup_by(|a, b| (*a - *b).abs() < 1e-3);
        sed_lambda.retain(|&lam| lam < 3400.0);
        for i in 0..381usize {
            sed_lambda.push(3400.0 + 10.0 * i as f64);
        }

        // Verify dense Ly-alpha sampling (nearest grid point is exactly 1215.67 A)
        let min_dist = sed_lambda
            .iter()
            .map(|&l| (l - 1215.67).abs())
            .fold(f64::INFINITY, f64::min);
        assert!(min_dist < 1e-6, "Ly-alpha center 1215.67 A must be on the UV grid, min_dist={min_dist}");

        // Verify exact discrete flux conservation for both Ly-alpha and H-alpha
        for &(lam0, sigma_lam, line_lum) in &[
            (1215.67_f64, 5.05_f64, 2.5e8_f64),
            (6562.8_f64, 6.20_f64, 1.0e8_f64),
        ] {
            let mut l_neb = vec![0.0_f64; sed_lambda.len()];
            add_normalized_gaussian_line(&sed_lambda, &mut l_neb, lam0, sigma_lam, line_lum);
            let mut integral = 0.0;
            for k in 0..(sed_lambda.len() - 1) {
                integral += 0.5 * (l_neb[k] + l_neb[k + 1]) * (sed_lambda[k + 1] - sed_lambda[k]);
            }
            let rel = (integral - line_lum).abs() / line_lum;
            assert!(
                rel < 1e-12,
                "Line at {lam0} A failed flux conservation: integral={integral:e} vs {line_lum:e} (rel={rel:e})"
            );
        }
    }

    #[test]
    fn test_bandpass_mean_photon_weighted_nonuniform_grid_invariance() {
        // Construct a piecewise non-uniform grid mimicking Bagpipes' UV/optical jump:
        // coarse on [0.6, 1.0] (5 points, step 0.1) and 20x denser on [1.0, 1.4] (80 points, step 0.005).
        let mut xs = Vec::new();
        for i in 0..4 {
            xs.push(0.6 + 0.1 * i as f64);
        }
        for i in 0..=80 {
            xs.push(1.0 + 0.005 * i as f64);
        }

        // 1. Constant F_nu(lambda) = 42.0 must return 42.0 identically despite 20x density jump.
        let ys_const = vec![42.0_f64; xs.len()];
        let mean_const = bandpass_mean(&xs, &ys_const, 0.7, 1.3, 1.0);
        assert!(
            (mean_const - 42.0).abs() < 1e-12,
            "Constant spectrum AB bandpass mean must be exact: got {mean_const}"
        );

        // 2. Linear F_nu(lambda) = 10.0 * lambda has exact AB photon-counting mean:
        //    integral_{lo}^{hi} (10*lambda) * (dlambda/lambda) / integral_{lo}^{hi} (dlambda/lambda)
        //    = 10 * (hi - lo) / ln(hi / lo).
        //    Unweighted index averaging on this 20x-skewed grid would give ~11.8 (20% error).
        let ys_lin: Vec<f64> = xs.iter().map(|&l| 10.0 * l).collect();
        let lo = 0.7_f64;
        let hi = 1.3_f64;
        let exact = 10.0 * (hi - lo) / (hi / lo).ln();
        let got = bandpass_mean(&xs, &ys_lin, lo, hi, 1.0);
        let rel = (got - exact).abs() / exact;
        assert!(
            rel < 5e-3,
            "AB photon-weighted bandpass_mean on 20x non-uniform grid biased: got={got:.6} vs exact={exact:.6} (rel={rel:.4})"
        );
    }

    #[test]
    fn wave95a_bagpipes_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Precomputed SSP grid + age params parity vs explicit unoptimized formula
        for &(age, z_zsun) in &[(0.005_f64, 0.15_f64), (0.4, 0.9), (3.5, 1.2)] {
            let log_age = age.max(0.001_f64).log10();
            let log_z = z_zsun.clamp(0.02_f64, 2.5).log10();
            let t_hot = (34000.0 * (age / 0.002).powf(-0.32)).clamp(5200.0, 42000.0);
            let t_cool = (5800.0 * (age / 0.3).powf(-0.11) * (1.0 - 0.08 * log_z)).clamp(3300.0, 7200.0);
            let w_hot = (-age / 0.045).exp();
            let l_bol = bc03_solar(age).0 * (1.0 - 0.14 * log_z).clamp(0.65, 1.35);
            for &lam in &[850.0, 1500.0, 3933.7, 4101.7, 4861.3, 6562.8, 22000.0] {
                let got = ssp_l_lambda_per_msun(lam, age, z_zsun);
                let planck = |temp_k: f64| -> f64 {
                    let x = 1.438_776_9e8 / (lam * temp_k);
                    if x > 200.0 {
                        0.0
                    } else {
                        (1.0 / ((lam * 1e-4).powi(5) * x.exp_m1().max(1e-30))) / temp_k.powi(4)
                    }
                };
                let mut ref_f = l_bol * (w_hot * planck(t_hot) + (1.0 - w_hot) * planck(t_cool)) * 6.598e11;
                if lam < 912.0 {
                    ref_f *= 0.04 * (age / 0.005).powf(-0.8).min(1.0);
                }
                let break_amp = (0.12 + 0.58 * ((log_age + 2.0) / 3.0).clamp(0.0, 1.0) + 0.12 * log_z).clamp(0.05, 0.82);
                let sig = 1.0 / (1.0 + (-(lam - 3960.0) / 95.0).exp());
                ref_f *= (1.0 - break_amp) + break_amp * sig;
                let dip = |c: f64, w: f64, d: f64| 1.0 - d * (-0.5 * ((lam - c) / w).powi(2)).exp();
                let balmer = 0.08 + 0.34 * (-(log_age + 0.35).powi(2) / (2.0 * 0.45 * 0.45)).exp();
                let oz = (((log_age + 1.0) / 2.0).clamp(0.0, 1.0)) * (1.0 + 0.45 * log_z).clamp(0.3, 1.5);
                ref_f *= dip(4101.7, 14.0, balmer)
                    * dip(4340.5, 14.0, balmer * 0.92)
                    * dip(4861.3, 15.0, balmer * 0.85)
                    * dip(3933.7, 11.0, (0.38 * oz).min(0.65))
                    * dip(3968.5, 11.0, (0.35 * oz).min(0.60))
                    * dip(4304.0, 15.0, (0.24 * oz).min(0.45))
                    * dip(5175.0, 16.0, (0.22 * oz).min(0.42))
                    * dip(5893.0, 14.0, (0.18 * oz).min(0.35));
                assert!(
                    rel(got, ref_f.max(0.0)) <= 1.0e-12,
                    "SSP mismatch at age={age}, Z={z_zsun}, lam={lam}: got={got} ref={ref_f}"
                );
            }
        }

        // 2. IgmTransmissionCache parity vs direct Madau (1995) formula
        for &lam in &[800.0, 950.0, 1010.0, 1150.0, 1300.0] {
            let z = 6.2;
            let got = igm_transmission(lam, z);
            let zp1 = 1.0 + z;
            let mut tau = if lam >= 1215.67 {
                0.0
            } else {
                let mut t = 0.0036 * (zp1 * lam / 1215.67).powf(3.46);
                if lam < 1025.72 {
                    t += 0.0017 * (zp1 * lam / 1025.72).powf(3.46);
                }
                if lam < 972.54 {
                    t += 0.0012 * (zp1 * lam / 972.54).powf(3.46);
                }
                if lam < 911.8 {
                    t += 0.25 * (zp1 * lam / 911.8).powf(3.0) * (1.0 - (lam / 911.8).powf(1.5)).max(0.0);
                }
                t
            };
            tau = tau.min(40.0);
            let ref_igm = (-tau).exp();
            assert!(rel(got, ref_igm) <= 1.0e-12, "IGM mismatch at lam={lam}");
        }

        // 4. Full pipeline + script exporter parity
        let res = run_bagpipes_studio(&BagpipesRunRequest::preset("star_forming_z2"));
        assert!(res.python_script.contains("fit_instructions[\"dblplaw\"] = dblplaw"));
        assert!(res.python_script.contains("fit_instructions[\"dust\"] = dust"));
        assert!(res.python_script.contains("fit_instructions[\"nebular\"] = nebular"));
    }

    #[test]
    fn test_wave109g_bagpipes_golden_parity() {
        let rel = |a: f64, b: f64| -> f64 { (a - b).abs() / b.abs().max(1.0e-30) };

        // 1. Verify cached BagpipesSedGrid neb_cont_factors and SspAgeParams::eval parity
        let grid = bagpipes_sed_grid();
        assert_eq!(grid.sed_lambda.len(), grid.neb_cont_factors.len());
        for (i, &lam) in grid.sed_lambda.iter().enumerate() {
            let ref_fac = if lam >= 912.0 {
                (lam / 4861.3).powf(-1.4)
            } else {
                0.0
            };
            assert!(
                rel(grid.neb_cont_factors[i], ref_fac) <= 1.0e-12,
                "neb_cont_factors parity mismatch at lam={lam}"
            );
            let w = &SspWaveSample::new(lam);
            let p = SspAgeParams::new(0.85, -0.2);
            let got = p.eval(w);
            let ref_val = ssp_l_lambda_per_msun(lam, 0.85, 10.0_f64.powf(-0.2));
            assert!(
                rel(got, ref_val) <= 1.0e-12,
                "SspAgeParams::eval parity mismatch at lam={lam}: got={got} vs ref={ref_val}"
            );
        }

        // 2. Verify dust_eta == 2.0 fast path (ism * ism) matches exp(-0.4*ln10*Av*2*A) to <= 1e-12
        let mut req_eta2 = BagpipesRunRequest::preset("star_forming_z2");
        req_eta2.dust_eta = 2.0;
        let res_eta2 = run_bagpipes_studio(&req_eta2);
        let mut req_eta2_eps = req_eta2.clone();
        req_eta2_eps.dust_eta = 2.0 + 1e-14;
        let res_eta2_eps = run_bagpipes_studio(&req_eta2_eps);
        for (a, b) in res_eta2.spectrum.iter().zip(res_eta2_eps.spectrum.iter()) {
            assert!(
                rel(a.flux_model_ujy, b.flux_model_ujy) <= 1.0e-12,
                "dust_eta=2 fast path mismatch at lam={}",
                a.lambda_rest_a
            );
        }
    }

    fn row<'a>(res: &'a BagpipesRunResult, name: &str) -> &'a BagpipesPosteriorParam {
        res.posterior.iter().find(|p| p.name == name).expect("posterior row")
    }

    #[test]
    fn test_laplace_posterior_follows_mock_noise_and_snr() {
        let base = BagpipesRunRequest::preset("star_forming_z2");
        // Median = input + Gauss-Newton step on the drawn noise, so it moves with the seed.
        let mut a = base.clone();
        a.seed = 7;
        let mut b = base.clone();
        b.seed = 8;
        let (ra, rb) = (run_bagpipes_studio(&a), run_bagpipes_studio(&b));
        let (pa, pb) = (row(&ra, "av_mag").p50, row(&rb, "av_mag").p50);
        assert!((pa - pb).abs() > 1e-4, "p50 must depend on the noise draw: {pa} vs {pb}");
        assert!((pa - base.av_mag).abs() > 1e-6, "p50 must not be the input value");
        assert!(ra.summary.chi2_reduced > 0.7 && ra.summary.chi2_reduced < 1.3);
        assert!((ra.summary.chi2_reduced - rb.summary.chi2_reduced).abs() > 1e-6);

        // Width shrinks with S/N (ideally as 1/SNR for an untruncated Gaussian).
        let width = |snr: f64| {
            let mut r = base.clone();
            r.spec_snr = snr;
            r.phot_snr = snr;
            let res = run_bagpipes_studio(&r);
            let p = row(&res, "av_mag");
            assert!(p.p16 <= p.p50 && p.p50 <= p.p84);
            p.p84 - p.p16
        };
        let (w_lo, w_hi) = (width(5.0), width(100.0));
        assert!(w_lo / w_hi > 8.0, "A_V width should scale ~1/SNR: {w_lo} at S/N 5 vs {w_hi} at 100");
        assert!(ra.posterior_method.contains("Laplace"));

        // The mode fits the drawn data at least as well as the input parameters, for every preset,
        // and chi^2_nu stays near 1.
        for id in ["quiescent_z1", "star_forming_z2", "post_starburst_z07", "jwst_highz_z6"] {
            let q = BagpipesRunRequest::preset(id);
            let (fit, truth) = (run_bagpipes_studio(&q), forward_bagpipes(&q));
            let chi2_truth: f64 = truth
                .spectrum
                .iter()
                .map(|p| ((p.flux_obs_ujy - p.flux_model_ujy) / p.flux_err_ujy).powi(2))
                .chain(truth.photometry.iter().map(|p| ((p.flux_obs_ujy - p.flux_model_ujy) / p.flux_err_ujy).powi(2)))
                .sum();
            let chi2_hat = fit.summary.chi2_spec + fit.summary.chi2_phot;
            assert!(chi2_hat <= chi2_truth, "{id}: chi2 at mode {chi2_hat} > chi2 at input {chi2_truth}");
            assert!(fit.summary.chi2_reduced > 0.7 && fit.summary.chi2_reduced < 1.3, "{id}: {}", fit.summary.chi2_reduced);
        }
    }

    #[test]
    fn test_laplace_unconstrained_parameter_reports_prior() {
        let mut req = BagpipesRunRequest::preset("star_forming_z2");
        req.include_nebular = false;
        let res = run_bagpipes_studio(&req);
        let p = row(&res, "log_u");
        assert!(!p.constrained, "log U cannot be constrained without nebular emission");
        // Uniform prior on [-4, -1]: 16th / 84th percentiles at -3.52 / -1.48 (160 draws).
        assert!((p.p16 + 3.52).abs() < 0.3 && (p.p84 + 1.48).abs() < 0.3, "{p:?}");
        assert!(row(&res, "av_mag").constrained);
    }

    #[test]
    fn test_stellar_velocity_dispersion_broadens_absorption_dips() {
        // Equivalent width of each analytically broadened dip is conserved.
        for sv in [0.0, 60.0, 400.0] {
            let ew: f64 = (0..4000)
                .map(|i| SspWaveSample::with_dispersion(3733.7 + 0.1 * i as f64, sv).g_cak * 0.1)
                .sum();
            assert!((ew / (11.0 * (2.0 * PI).sqrt()) - 1.0).abs() < 1e-6, "sigma_v={sv}: EW {ew}");
        }
        // Stellar-only spectrum: the Ca II K dip gets shallower with sigma_v, even below 120 km/s.
        let ca_k_depth = |sv: f64| {
            let mut r = BagpipesRunRequest::preset("quiescent_z1");
            r.include_nebular = false;
            r.velocity_dispersion_kms = sv;
            let s = forward_bagpipes(&r).spectrum;
            let at = |lam: f64| s.iter().find(|p| (p.lambda_rest_a - lam).abs() < 1e-6).unwrap().flux_model_ujy;
            1.0 - at(3930.0) / (0.5 * (at(3870.0) + at(4020.0)))
        };
        let (d50, d300) = (ca_k_depth(50.0), ca_k_depth(300.0));
        assert!(d50 > d300 && (d50 - d300) / d50 > 0.02, "Ca K depth {d50} at 50 km/s vs {d300} at 300");
        assert_ne!(ca_k_depth(30.0).to_bits(), ca_k_depth(60.0).to_bits());
    }

    #[test]
    fn test_script_noise_type_and_mock_data_files() {
        let res = run_bagpipes_studio(&BagpipesRunRequest::preset("star_forming_z2"));
        // bagpipes/fitting/noise.py dispatches getattr(self, type); the method is `white_scaled`.
        assert!(res.python_script.contains("\"type\": \"white_scaled\""));
        assert!(!res.python_script.contains("\"white_scal\""));

        let rows = |txt: &str| -> Vec<Vec<f64>> {
            txt.lines()
                .map(|l| l.split('#').next().unwrap().trim())
                .filter(|l| !l.is_empty())
                .map(|l| l.split_whitespace().map(|v| v.parse::<f64>().unwrap()).collect())
                .collect()
        };
        let spec = rows(&res.mock_spectrum_txt);
        assert_eq!(spec.len(), res.spectrum.len());
        for (r, p) in spec.iter().zip(&res.spectrum) {
            let lam = p.lambda_obs_um * 1e4;
            let f_lambda = p.flux_obs_ujy * 1e-29 * 2.997_924_58e18 / (lam * lam);
            assert_eq!(r.len(), 3);
            assert!((r[0] - lam).abs() < 1e-3);
            assert!((r[1] - f_lambda).abs() <= 1e-5 * f_lambda.abs().max(1e-40));
            assert!(r[2] > 0.0);
        }
        let phot = rows(&res.mock_photometry_txt);
        assert_eq!(phot.len(), STANDARD_FILTERS.len());
        for (r, p) in phot.iter().zip(&res.photometry) {
            assert!((r[0] / p.flux_obs_ujy - 1.0).abs() < 1e-5 && (r[1] / p.flux_err_ujy - 1.0).abs() < 1e-5);
        }
    }

    #[test]
    fn test_range_error_and_clamped_report() {
        assert!(BagpipesRunRequest::preset("jwst_highz_z6").range_error().is_none());
        let mut bad = BagpipesRunRequest::preset("quiescent_z1");
        bad.redshift = 15.0;
        assert_eq!(bad.range_error().as_deref(), Some("redshift must be in [0.01, 12], got 15"));
        let mut slow = BagpipesRunRequest::preset("quiescent_z1");
        slow.dust_eta = 0.5;
        assert!(slow.range_error().unwrap().starts_with("dust_eta must be in [1, 4]"));

        // Delayed-tau e-folding time may exceed the age (script prior 0.05..10 Gyr).
        let mut delayed = BagpipesRunRequest::preset("jwst_highz_z6");
        delayed.tau_gyr = 5.0;
        assert_eq!(delayed.sanitized().tau_gyr, 5.0);
        assert!(run_bagpipes_studio(&delayed).clamped.is_empty());

        // Double power law: the peak time must precede z = 6.2, and the clamp is reported.
        let mut dpl = BagpipesRunRequest::preset("quiescent_z1");
        dpl.redshift = 6.2;
        let res = run_bagpipes_studio(&dpl);
        assert!(res.clamped.iter().any(|c| c.starts_with("tau_gyr 2.1 -> ")), "{:?}", res.clamped);
    }

    /// Run every preset over `seeds` at each spectral S/N (`None` = preset default) in parallel.
    fn sweep(seeds: std::ops::Range<u64>, snrs: &[Option<f64>]) -> Vec<(String, u64, Option<f64>, BagpipesRunResult)> {
        use rayon::prelude::*;
        let cases: Vec<_> = ["quiescent_z1", "star_forming_z2", "post_starburst_z07", "jwst_highz_z6"]
            .iter()
            .flat_map(|id| seeds.clone().flat_map(move |seed| snrs.iter().map(move |&snr| (id.to_string(), seed, snr))))
            .collect();
        cases
            .into_par_iter()
            .map(|(id, seed, snr)| {
                let mut q = BagpipesRunRequest::preset(&id);
                q.seed = seed;
                if let Some(s) = snr {
                    q.spec_snr = s;
                    q.phot_snr = s.max(PHOT_SNR_RANGE.0);
                }
                let res = run_bagpipes_studio(&q);
                (id, seed, snr, res)
            })
            .collect()
    }

    #[test]
    fn test_laplace_seed_sweep_never_collapses() {
        // Review of #1610: the default preset collapsed to 1 accepted draw (p16 = p50 = p84 with
        // constrained = true) on about half the seeds. Every preset, seeds 0-39: each row is either a
        // non-degenerate interval inside the prior or honestly flagged unconstrained.
        for (id, seed, _, res) in sweep(0..40, &[None]) {
            assert!(!res.posterior_method.contains("not identifiable"), "{id} seed {seed}: {}", res.posterior_method);
            assert!(res.posterior_method.contains(&format!("{LAPLACE_DRAWS} draws")), "{id} seed {seed}: {}", res.posterior_method);
            for p in &res.posterior {
                let ok = p.prior_min <= p.p16 && p.p16 <= p.p50 && p.p50 <= p.p84 && p.p84 <= p.prior_max;
                assert!(ok, "{id} seed {seed}: percentiles outside prior {p:?}");
                assert!(!p.constrained || p.p84 > p.p16, "{id} seed {seed}: zero-width constrained row {p:?}");
            }
            for name in ["metallicity", "av_mag", "log_u", "veldisp"] {
                let p = row(&res, name);
                assert!(p.p84 > p.p16, "{id} seed {seed}: zero-width {p:?}");
            }
        }
    }

    #[test]
    fn test_laplace_full_draws_across_snr() {
        // Reviewer's regression: S/N 3, preset default and 200, seeds 0-3: all draws accepted and a
        // finite-width interval for the directly fitted rows.
        for (id, seed, snr, res) in sweep(0..4, &[Some(3.0), None, Some(200.0)]) {
            let tag = format!("{id} seed {seed} snr {snr:?}");
            assert!(!res.posterior_method.contains("not identifiable"), "{tag}: {}", res.posterior_method);
            assert!(res.posterior_method.contains(&format!("{LAPLACE_DRAWS} draws inside the prior box")), "{tag}: {}", res.posterior_method);
            for p in &res.posterior {
                assert!(p.prior_min <= p.p16 && p.p84 <= p.prior_max, "{tag}: {p:?}");
                assert!(!p.constrained || p.p84 > p.p16, "{tag}: {p:?}");
            }
            for name in ["metallicity", "av_mag", "log_u", "veldisp"] {
                let p = row(&res, name);
                assert!(p.p84 > p.p16, "{tag}: zero-width {p:?}");
            }
        }
    }

    #[test]
    fn test_laplace_bound_mode_reported_unconstrained() {
        use rayon::prelude::*;
        // Issue #1650: when LM parks a parameter's mode on a prior bound (e.g. velocity dispersion
        // at 500 km/s on jwst_highz_z6 at S/N 3, seed 2), the Laplace quadratic expansion is invalid
        // and the truncated Gaussian under-covers; that row must be reported unconstrained.
        let mut s2 = BagpipesRunRequest::preset("jwst_highz_z6");
        s2.spec_snr = 3.0;
        s2.phot_snr = PHOT_SNR_RANGE.0;
        s2.seed = 2;
        let res_s2 = run_bagpipes_studio(&s2);
        let vd_s2 = row(&res_s2, "veldisp");
        assert!(
            !vd_s2.constrained,
            "jwst_highz_z6 S/N 3 seed 2 sits on veldisp bound and must be unconstrained: {}",
            res_s2.posterior_method
        );
        assert!(
            res_s2.posterior_method.contains("mode on a prior bound for")
                && res_s2.posterior_method.contains("velocity_dispersion_kms")
                && res_s2.posterior_method.contains("reported unconstrained"),
            "unexpected posterior_method: {}",
            res_s2.posterior_method
        );

        // Sweep across jwst_highz_z6 and star_forming_z2 at S/N 3 (seeds 0..40): every directly
        // fitted parameter whose mode sits on a prior bound must have constrained == false, and
        // every run must still draw all LAPLACE_DRAWS inside the prior box.
        let cases: Vec<(&str, u64)> = ["jwst_highz_z6", "star_forming_z2"]
            .into_iter()
            .flat_map(|id| (0..40u64).map(move |seed| (id, seed)))
            .collect();
        let bound_hits: usize = cases
            .into_par_iter()
            .map(|(id, seed)| {
                let mut q = BagpipesRunRequest::preset(id);
                q.seed = seed;
                q.spec_snr = 3.0;
                q.phot_snr = PHOT_SNR_RANGE.0;
                let res = run_bagpipes_studio(&q);
                assert!(
                    res.posterior_method.contains(&format!("{LAPLACE_DRAWS} draws inside the prior box")),
                    "{id} seed {seed}: {}",
                    res.posterior_method
                );
                let mut hits = 0usize;
                if let Some(rest) = res.posterior_method.split("mode on a prior bound for ").nth(1) {
                    let bound_list = rest.split(" (").next().unwrap_or("");
                    for (param_name, row_name) in [
                        ("metallicity_zsun", "metallicity"),
                        ("av_mag", "av_mag"),
                        ("log_u", "log_u"),
                        ("velocity_dispersion_kms", "veldisp"),
                    ] {
                        if bound_list.split(", ").any(|n| n == param_name) {
                            let p = row(&res, row_name);
                            assert!(
                                !p.constrained,
                                "{id} seed {seed}: {param_name} on prior bound must be unconstrained ({})",
                                res.posterior_method
                            );
                            hits += 1;
                        }
                    }
                }
                hits
            })
            .sum();
        assert!(bound_hits >= 5, "Expected multiple bound-mode hits at S/N 3, got {bound_hits}");
    }
}
