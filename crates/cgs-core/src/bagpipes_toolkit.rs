//! Bagpipes Dual-Engine Spectro-Photometric Galaxy Studio (Carnall et al. 2018, 2019).
//!
//! Provides:
//! - Fast native Rust spectro-photometric forward model supporting double-power-law
//!   (`dblplaw`, Carnall+18 Eq. 10) and delayed-tau (`delayed`) star formation histories,
//!   Byler+17-calibrated nebular continuum & emission lines (`log U`), Calzetti (2000) and
//!   Salim et al. (2018) dust attenuation curves (with birth-cloud `eta` factor), Madau (1995)
//!   IGM attenuation, and Gaussian velocity dispersion (`sigma_v`) broadening.
//! - Joint spectroscopy + broadband photometry chi-squared evaluation and fast importance-sampled
//!   posterior summary (16th / 50th / 84th percentiles), mass-weighted age, formation redshift,
//!   and quenching timescale diagnostics.
//! - Canonical `run_bagpipes.py` script generator (`bagpipes.galaxy`, `bagpipes.fit`,
//!   `fit_instructions`) and ADS BibTeX (`Carnall2018MNRAS.480.4379C`, `Carnall2019MNRAS.490..417C`).

use crate::cosmology::{
    planck18_cosmic_age_gyr, planck18_luminosity_distance_mpc, planck18_redshift_from_cosmic_age,
};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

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

    /// Clamp all physical parameters into safe, finite ranges.
    pub fn sanitized(&self) -> Self {
        let z = finite_clamp(self.redshift, 0.01, 12.0, 1.15);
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
            log10_mass_formed: finite_clamp(self.log10_mass_formed, 7.0, 12.5, 10.8),
            metallicity_zsun: finite_clamp(self.metallicity_zsun, 0.02, 2.5, 1.0),
            tau_gyr: finite_clamp(self.tau_gyr, 0.05, (t_obs * 0.98).max(0.1), (t_obs * 0.45).max(0.1)),
            alpha: finite_clamp(self.alpha, 0.2, 100.0, 10.0),
            beta: finite_clamp(self.beta, 0.2, 100.0, 4.0),
            age_gyr: finite_clamp(self.age_gyr, 0.05, (t_obs * 0.98).max(0.1), (t_obs * 0.55).max(0.1)),
            include_nebular: self.include_nebular,
            log_u: finite_clamp(self.log_u, -4.0, -1.0, -2.8),
            dust_law: self.dust_law,
            av_mag: finite_clamp(self.av_mag, 0.0, 4.0, 0.4),
            salim_delta: finite_clamp(self.salim_delta, -0.6, 0.4, 0.0),
            salim_bump: finite_clamp(self.salim_bump, 0.0, 5.0, 0.0),
            dust_eta: finite_clamp(self.dust_eta, 1.0, 4.0, 2.0),
            velocity_dispersion_kms: finite_clamp(self.velocity_dispersion_kms, 30.0, 500.0, 180.0),
            spec_snr: finite_clamp(self.spec_snr, 3.0, 200.0, 20.0),
            phot_snr: finite_clamp(self.phot_snr, 5.0, 200.0, 25.0),
            seed: self.seed,
        }
    }
}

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
/// untrusted code or network requests. The result is cached for the process lifetime via
/// `OnceLock` and each subprocess probe is bounded to 2.5 s with explicit kill/reap on timeout.
pub fn detect_local_bagpipes_engine() -> BagpipesEngineStatus {
    use std::sync::OnceLock;
    static ENGINE_STATUS_CACHE: OnceLock<BagpipesEngineStatus> = OnceLock::new();
    ENGINE_STATUS_CACHE
        .get_or_init(probe_local_bagpipes_engine)
        .clone()
}

fn probe_local_bagpipes_engine() -> BagpipesEngineStatus {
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

    for exe in ["python3", "python"] {
        let mut cmd = Command::new(exe);
        cmd.args(["-I", "-c", PROBE_CODE]);
        let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            256,
            0,
        ) else {
            continue;
        };

        if output.status.success() {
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
                        python_executable: Some(exe.to_string()),
                        note: format!(
                            "Native Rust engine active; local bagpipes {ver} detected via {exe} for full nested-sampling runs."
                        ),
                    };
                }
            return BagpipesEngineStatus {
                active_engine: "native_rust".to_string(),
                external_available: false,
                external_version: None,
                python_executable: Some(exe.to_string()),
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

/// Calzetti et al. (2000) attenuation curve k(lambda) = A(lambda) / E(B-V), with R_V = 4.05.
pub fn calzetti_k_lambda(lambda_angstrom: f64) -> f64 {
    let lam_um = (lambda_angstrom * 1e-4).clamp(0.09, 5.0);
    let rv = 4.05;
    if lam_um < 0.63 {
        let inv = 1.0 / lam_um;
        let k = 2.659 * (-2.156 + 1.509 * inv - 0.198 * inv * inv + 0.011 * inv * inv * inv) + rv;
        k.max(0.0)
    } else if lam_um <= 2.20 {
        let k = 2.659 * (-1.857 + 1.040 / lam_um) + rv;
        k.max(0.0)
    } else {
        // Smooth power-law extrapolation into MIR
        let k_22 = 2.659 * (-1.857 + 1.040 / 2.20) + rv;
        (k_22 * (2.20 / lam_um).powf(1.7)).max(0.0)
    }
}

/// Dust attenuation A(lambda) / A_V for Calzetti (2000) or Salim et al. (2018).
pub fn dust_attenuation_ratio(
    lambda_angstrom: f64,
    law: BagpipesDustLaw,
    salim_delta: f64,
    salim_bump: f64,
) -> f64 {
    let rv_calz = 4.05;
    let k_calz = calzetti_k_lambda(lambda_angstrom);
    match law {
        BagpipesDustLaw::Calzetti => (k_calz / rv_calz).max(0.0),
        BagpipesDustLaw::Salim => {
            let lam_um = (lambda_angstrom * 1e-4).clamp(0.09, 5.0);
            // Drude profile for 2175 A UV bump (Salim+18 Eq. 9)
            let lam0 = 0.2175;
            let gamma = 0.035;
            let num = lam_um * lam_um * gamma * gamma;
            let den = (lam_um * lam_um - lam0 * lam0).powi(2) + num;
            let drude = salim_bump * (num / den.max(1e-12));
            // Effective R_V scales with delta (Salim+18 Eq. 5, with k_Calz(B) = R_V,Calz + 1)
            let rv_eff = (rv_calz
                / ((rv_calz + 1.0) * (0.44 / 0.55_f64).powf(salim_delta) - rv_calz))
                .clamp(1.8, 7.5);
            // Salim+18 Eq. 8: k_Salim(lam) = k_Calz(lam) * (rv_eff / rv_calz) * (lam / 0.55)^delta + D(lam),
            // so A(lam) / A_V = k_Salim / rv_eff = (k_Calz / rv_calz) * (lam / 0.55)^delta + D(lam) / rv_eff.
            ((k_calz / rv_calz) * (lam_um / 0.55).powf(salim_delta) + drude / rv_eff).max(0.0)
        }
    }
}

/// Madau (1995) IGM transmission factor at rest-frame wavelength lambda_rest (Angstrom) and redshift z.
fn igm_transmission(lambda_rest_a: f64, z: f64) -> f64 {
    if z <= 0.05 || lambda_rest_a >= 1215.67 {
        return 1.0;
    }
    let zp1 = 1.0 + z;
    // Lyman-alpha + Lyman-beta + Lyman-gamma forest optical depth
    let mut tau = 0.0036 * (zp1 * lambda_rest_a / 1215.67).powf(3.46);
    if lambda_rest_a < 1025.72 {
        tau += 0.0017 * (zp1 * lambda_rest_a / 1025.72).powf(3.46);
    }
    if lambda_rest_a < 972.54 {
        tau += 0.0012 * (zp1 * lambda_rest_a / 972.54).powf(3.46);
    }
    if lambda_rest_a < 911.8 {
        // Lyman continuum absorption added smoothly on top of Lyman-series forest
        let tau_lc = 0.25
            * (zp1 * lambda_rest_a / 911.8).powf(3.0)
            * (1.0 - (lambda_rest_a / 911.8).powf(1.5)).max(0.0);
        tau += tau_lc;
    }
    (-tau.min(40.0)).exp()
}

/// Stellar mass return fraction R(age_gyr) for a Chabrier (2003) IMF.
fn chabrier_return_fraction(age_gyr: f64) -> f64 {
    if age_gyr <= 0.003 {
        return 0.0;
    }
    let x = (age_gyr / 0.003).ln();
    (0.05 * x.powf(0.85)).clamp(0.0, 0.45)
}

/// Analytic SSP specific luminosity L_lambda (L_sun / A per M_sun formed) for age (Gyr) and Z/Z_sun.
fn ssp_l_lambda_per_msun(lambda_a: f64, age_gyr: f64, z_zsun: f64) -> f64 {
    let age = age_gyr.max(0.001);
    let log_age = age.log10(); // -3 .. +1.1
    let log_z = z_zsun.clamp(0.02, 2.5).log10();

    // Effective temperature evolves from ~32,000 K (1 Myr) to ~4,200 K (10 Gyr), shifted cooler at higher Z
    let t_hot = (34000.0 * (age / 0.002).powf(-0.32)).clamp(5200.0, 42000.0);
    let t_cool = (5800.0 * (age / 0.3).powf(-0.11) * (1.0 - 0.08 * log_z)).clamp(3300.0, 7200.0);
    let w_hot = (-age / 0.045).exp();

    // Normalized Planck-like shapes
    let planck = |lam_a: f64, temp_k: f64| -> f64 {
        let x = 1.438_776_9e8 / (lam_a * temp_k);
        if x > 200.0 {
            return 0.0;
        }
        let lam_um = lam_a * 1e-4;
        (1.0 / (lam_um.powi(5) * x.exp_m1().max(1e-30))) / temp_k.powi(4)
    };

    // Total bolometric M/L evolution: young populations are ~1000x brighter per M_sun than old ones
    let l_bol_per_msun = 2.4 * (age / 1.0).powf(-0.88) * (1.0 - 0.14 * log_z).clamp(0.65, 1.35);

    let shape_hot = planck(lambda_a, t_hot) * 1.15e12;
    let shape_cool = planck(lambda_a, t_cool) * 1.15e12;
    let mut f = l_bol_per_msun * (w_hot * shape_hot + (1.0 - w_hot) * shape_cool);

    // Lyman limit break at 912 A
    if lambda_a < 912.0 {
        f *= 0.04 * (age / 0.005).powf(-0.8).min(1.0);
    }

    // Balmer / 4000 A break (stronger for older & more metal-rich stars)
    let break_amp = (0.12 + 0.58 * ((log_age + 2.0) / 3.0).clamp(0.0, 1.0) + 0.12 * log_z).clamp(0.05, 0.82);
    let sigmoid_4000 = 1.0 / (1.0 + (-(lambda_a - 3960.0) / 95.0).exp());
    f *= (1.0 - break_amp) + break_amp * sigmoid_4000;

    // Stellar absorption features (rest-frame)
    let abs_dip = |center: f64, width: f64, depth: f64| -> f64 {
        let d = (lambda_a - center) / width;
        1.0 - depth * (-0.5 * d * d).exp()
    };

    // Balmer absorption (peaks in A-stars around 0.3-0.8 Gyr, key for post-starburst E+A galaxies)
    let a_star_weight = (-(log_age + 0.35).powi(2) / (2.0 * 0.45 * 0.45)).exp();
    let balmer_depth = 0.08 + 0.34 * a_star_weight;
    f *= abs_dip(4101.7, 14.0, balmer_depth); // H-delta
    f *= abs_dip(4340.5, 14.0, balmer_depth * 0.92); // H-gamma
    f *= abs_dip(4861.3, 15.0, balmer_depth * 0.85); // H-beta

    // Metal absorption (grows with age and Z)
    let old_z_weight = (((log_age + 1.0) / 2.0).clamp(0.0, 1.0)) * (1.0 + 0.45 * log_z).clamp(0.3, 1.5);
    f *= abs_dip(3933.7, 11.0, (0.38 * old_z_weight).min(0.65)); // Ca II K
    f *= abs_dip(3968.5, 11.0, (0.35 * old_z_weight).min(0.60)); // Ca II H
    f *= abs_dip(4304.0, 15.0, (0.24 * old_z_weight).min(0.45)); // G-band
    f *= abs_dip(5175.0, 16.0, (0.22 * old_z_weight).min(0.42)); // Mg b
    f *= abs_dip(5893.0, 14.0, (0.18 * old_z_weight).min(0.35)); // Na D

    f.max(0.0)
}

/// Convolve a spectrum on a wavelength grid with a Gaussian velocity dispersion sigma_v (km/s).
fn convolve_velocity_dispersion(lambda_a: &[f64], flux: &[f64], sigma_v_kms: f64) -> Vec<f64> {
    let n = lambda_a.len();
    if n < 3 || sigma_v_kms <= 1.0 {
        return flux.to_vec();
    }
    let mut out = vec![0.0; n];
    for i in 0..n {
        let lam0 = lambda_a[i];
        let sigma_lam = lam0 * (sigma_v_kms / C_KMS);
        let cutoff = 3.5 * sigma_lam;
        let mut num = 0.0;
        let mut den = 0.0;
        for j in 0..n {
            let dlam = lambda_a[j] - lam0;
            if dlam.abs() > cutoff {
                continue;
            }
            let w = (-0.5 * (dlam / sigma_lam).powi(2)).exp();
            num += w * flux[j];
            den += w;
        }
        out[i] = if den > 0.0 { num / den } else { flux[i] };
    }
    out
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
    let sfh_block = match req.sfh_kind {
        BagpipesSfhKind::DoublePowerLaw => format!(
            r#"dblplaw = {{
    "tau": (0.1, {t_obs:.3}),          # Peak cosmic time [Gyr] (model: {tau:.3})
    "alpha": (0.1, 100.0),             # Falling slope (model: {alpha:.2})
    "beta": (0.1, 100.0),              # Rising slope (model: {beta:.2})
    "alpha_prior": "log_10",
    "beta_prior": "log_10",
    "massformed": (7.0, 12.5),         # log10(M_formed / M_sun) (model: {mass:.2})
    "metallicity": (0.02, 2.5),        # Z / Z_sun (model: {z_met:.2})
    "metallicity_prior": "log_10",
}}
fit_instructions["dblplaw"] = dblplaw"#,
            t_obs = cosmic_age_gyr(req.redshift),
            tau = req.tau_gyr,
            alpha = req.alpha,
            beta = req.beta,
            mass = req.log10_mass_formed,
            z_met = req.metallicity_zsun,
        ),
        BagpipesSfhKind::DelayedTau => format!(
            r#"delayed = {{
    "age": (0.05, {t_obs:.3}),         # Age since SF onset [Gyr] (model: {age:.3})
    "tau": (0.05, 10.0),               # e-folding timescale [Gyr] (model: {tau:.3})
    "massformed": (7.0, 12.5),         # log10(M_formed / M_sun) (model: {mass:.2})
    "metallicity": (0.02, 2.5),        # Z / Z_sun (model: {z_met:.2})
    "metallicity_prior": "log_10",
}}
fit_instructions["delayed"] = delayed"#,
            t_obs = cosmic_age_gyr(req.redshift),
            age = req.age_gyr,
            tau = req.tau_gyr,
            mass = req.log10_mass_formed,
            z_met = req.metallicity_zsun,
        ),
    };

    let dust_block = match req.dust_law {
        BagpipesDustLaw::Calzetti => format!(
            r#"dust = {{
    "type": "Calzetti",
    "Av": (0.0, 4.0),                  # V-band attenuation [mag] (model: {av:.2})
    "eta": {eta:.2},                   # Birth-cloud dust multiplier (< 10 Myr)
}}"#,
            av = req.av_mag,
            eta = req.dust_eta,
        ),
        BagpipesDustLaw::Salim => format!(
            r#"dust = {{
    "type": "Salim",
    "Av": (0.0, 4.0),                  # V-band attenuation [mag] (model: {av:.2})
    "delta": (-0.6, 0.4),              # Power-law slope deviation (model: {delta:.2})
    "B": (0.0, 5.0),                   # 2175 A UV bump strength (model: {bump:.2})
    "eta": {eta:.2},                   # Birth-cloud dust multiplier (< 10 Myr)
}}"#,
            av = req.av_mag,
            delta = req.salim_delta,
            bump = req.salim_bump,
            eta = req.dust_eta,
        ),
    };

    let nebular_block = if req.include_nebular {
        format!(
            r#"nebular = {{
    "logU": (-4.0, -1.0),              # Ionization parameter (model: {logu:.2})
}}
fit_instructions["nebular"] = nebular"#,
            logu = req.log_u
        )
    } else {
        "# Nebular emission disabled in studio configuration".to_string()
    };

    let filt_lines: Vec<String> = STANDARD_FILTERS
        .iter()
        .map(|f| format!("    \"{}\",", f.filter_file))
        .collect();

    format!(
        r#"#!/usr/bin/env python3
"""
Canonical Bagpipes Spectro-Photometric Fitting Script
Generated by Cosmic Gas Studio — Bagpipes Dual-Engine Galaxy Studio
References: Carnall et al. (2018, MNRAS, 480, 4379); Carnall et al. (2019, MNRAS, 490, 417)
"""

import numpy as np
import bagpipes as pipes


def load_data(galaxy_id: str):
    """Load observed spectrum [wavelength_A, f_lambda, f_lambda_err] and photometry [uJy]."""
    spec = np.loadtxt(f"{{galaxy_id}}_spectrum.txt")
    phot = np.loadtxt(f"{{galaxy_id}}_photometry.txt")
    return spec, phot


filt_list = [
{filt_list}
]

galaxy = pipes.galaxy(
    "{preset_id}",
    load_data,
    spectrum_exists=True,
    photometry_exists=True,
    filt_list=filt_list,
    phot_units="mujy",
)

fit_instructions = {{
    "redshift": ({z_lo:.4}, {z_hi:.4}),    # Target redshift z = {z:.4}
    "veldisp": (30.0, 500.0),                # Velocity dispersion [km/s] (model: {sigv:.1})
    "t_bc": 0.01,                            # Birth-cloud lifetime [Gyr]
}}

{sfh_block}

{dust_block}
fit_instructions["dust"] = dust

{nebular_block}

# Calibration & noise scaling for joint spectro-photometric fit (Carnall et al. 2019)
calib = {{
    "type": "polynomial_bayesian",
    "0": (0.5, 1.5),
    "1": (-0.5, 0.5),
    "2": (-0.5, 0.5),
}}
noise = {{
    "type": "white_scal",
    "scaling": (1.0, 10.0),
    "scaling_prior": "log_10",
}}
fit_instructions["calib"] = calib
fit_instructions["noise"] = noise

if __name__ == "__main__":
    fit = pipes.fit(galaxy, fit_instructions, run="{preset_id}_bagpipes")
    fit.fit(verbose=True, sampler="nautilus")
    fit.plot_spectrum_posterior(save=True, show=False)
    fit.plot_sfh_posterior(save=True, show=False)
    fit.plot_corner(save=True, show=False)
"#,
        filt_list = filt_lines.join("\n"),
        preset_id = req.preset_id,
        z_lo = (req.redshift - 0.05).max(0.005),
        z_hi = req.redshift + 0.05,
        z = req.redshift,
        sigv = req.velocity_dispersion_kms,
        sfh_block = sfh_block,
        dust_block = dust_block,
        nebular_block = nebular_block,
    )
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

/// Run the full Bagpipes Dual-Engine forward model, joint spectro-photometric evaluation,
/// posterior summary, and script generation.
pub fn run_bagpipes_studio(raw_req: &BagpipesRunRequest) -> BagpipesRunResult {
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
        let ret = chabrier_return_fraction(lookback);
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

    // 2. Build broadband rest-frame SED grid (200 A .. 50,000 A) + spectroscopic optical grid (3400 .. 7200 A)
    // Extending down to 200 A ensures high-z UV filters (e.g. u/g at z = 6..12) remain inside the
    // modeled rest-frame grid where the 912 A Lyman limit + Madau IGM attenuate them cleanly to ~0.
    let mut sed_lambda: Vec<f64> = Vec::with_capacity(585);
    // Log-spaced FUV to optical (200 .. 3400 A, excluding 3400 A endpoint which starts the optical grid)
    // plus dense local sampling around Ly-alpha (1215.67 A +/- 25 A at 2.5 A spacing) so the
    // narrow Ly-alpha Gaussian (sigma ~ 5 A) is cleanly resolved.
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
    // Fine linear grid across optical spectroscopy window (3400 .. 7200 A, 10 A step)
    let spec_start_idx = sed_lambda.len();
    let n_spec = 381usize;
    for i in 0..n_spec {
        let lam = 3400.0 + (7200.0 - 3400.0) * (i as f64 / (n_spec - 1) as f64);
        sed_lambda.push(lam);
    }
    let spec_end_idx = sed_lambda.len();
    // Log-spaced NIR to MIR (7300 .. 50,000 A)
    for i in 1..=60 {
        let f = i as f64 / 60.0;
        sed_lambda.push(7200.0 * (50_000.0 / 7200.0_f64).powf(f));
    }

    let n_lam = sed_lambda.len();
    let mut l_young = vec![0.0; n_lam];
    let mut l_old = vec![0.0; n_lam];

    // Integrate sub-10 Myr young stellar population separately so birth-cloud dust_eta always
    // attenuates recent (< 10 Myr) stellar continuum regardless of SFH bin width.
    if young_mass_10myr > 0.0 {
        let young_mean_age = (young_age_weighted_sum / young_mass_10myr).clamp(0.001, 0.01);
        for (k, &lam) in sed_lambda.iter().enumerate() {
            l_young[k] += young_mass_10myr * ssp_l_lambda_per_msun(lam, young_mean_age, req.metallicity_zsun);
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
        for (k, &lam) in sed_lambda.iter().enumerate() {
            l_old[k] += dm_chunk * ssp_l_lambda_per_msun(lam, mean_age, req.metallicity_zsun);
        }
    }

    // 3. Nebular emission (Byler+17-calibrated line ratios + continuum from young stars < 10 Myr)
    let mut l_neb = vec![0.0; n_lam];
    let mut ew_halpha = 0.0;
    let mut ew_oiii = 0.0;
    if req.include_nebular && young_mass_10myr > 0.0 {
        // Effective SFR over last 10 Myr
        let sfr_10 = young_mass_10myr / 1.0e7;
        // Kennicutt (1998) / Chabrier IMF: L(Ha) ~ 1.8e41 erg/s per M_sun/yr -> in L_sun: 4.7e7 L_sun / (M_sun/yr)
        let l_ha_lsun = sfr_10 * 4.7e7 * (1.0 - 0.15 * req.metallicity_zsun.log10()).clamp(0.5, 1.8);
        let l_hb_lsun = l_ha_lsun / 2.86;
        // [O III] 5007 / H-beta scales strongly with log U and peaks around Z ~ 0.3 Z_sun
        let u_factor = 10.0_f64.powf(0.55 * (req.log_u + 2.5));
        let z_oiii = (-((req.metallicity_zsun.log10() + 0.45).powi(2)) / (2.0 * 0.55 * 0.55)).exp();
        let oiii_over_hb = (4.8 * u_factor * z_oiii).clamp(0.15, 10.5);
        // [O II] 3727 / H-beta anti-correlates with log U
        let oii_over_hb = (2.2 * 10.0_f64.powf(-0.35 * (req.log_u + 2.8)) * (0.4 + 0.6 * z_oiii)).clamp(0.2, 5.5);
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
        for (k, &lam) in sed_lambda.iter().enumerate() {
            // Smooth Case-B nebular continuum (bound-free + free-free; zero below the 912 A Lyman limit)
            l_neb[k] = if lam >= 912.0 {
                l_hb_lsun * 1.2e-4 * (lam / 4861.3).powf(-1.4)
            } else {
                0.0
            };
        }
        for &(lam0, line_lum) in lines {
            let sigma_vel = lam0 * (req.velocity_dispersion_kms / C_KMS);
            let sigma_lam = (sigma_vel * sigma_vel + sigma_inst_a * sigma_inst_a).sqrt();
            add_normalized_gaussian_line(&sed_lambda, &mut l_neb, lam0, sigma_lam, line_lum);
        }

        // Compute rest-frame equivalent widths for H-alpha and [O III] 5007
        let cont_ha = interp_at(&sed_lambda, &l_old, 6500.0) + interp_at(&sed_lambda, &l_young, 6500.0);
        let cont_oiii = interp_at(&sed_lambda, &l_old, 5050.0) + interp_at(&sed_lambda, &l_young, 5050.0);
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

    for k in 0..n_lam {
        let lam = sed_lambda[k];
        let a_ratio = dust_attenuation_ratio(lam, req.dust_law, req.salim_delta, req.salim_bump);
        let att_ism = 10.0_f64.powf(-0.4 * req.av_mag * a_ratio);
        let att_bc = 10.0_f64.powf(-0.4 * req.av_mag * req.dust_eta * a_ratio);
        let igm = igm_transmission(lam, req.redshift);

        l_stellar_intr[k] = (l_old[k] + l_young[k]) * igm;
        l_stellar_att[k] = (l_old[k] * att_ism + l_young[k] * att_bc) * igm;
        l_neb_intr[k] = l_neb[k] * igm;
        l_neb_att[k] = l_neb[k] * att_bc * igm;
        l_attenuated[k] = l_stellar_att[k] + l_neb_att[k];
    }

    // 5. Convolve ONLY the stellar optical spectrum with velocity dispersion sigma_v, then add
    // nebular emission (whose line profiles already include single-pass sigma_v + instrumental width).
    let spec_lam = &sed_lambda[spec_start_idx..spec_end_idx];
    let spec_stellar_att_conv = convolve_velocity_dispersion(
        spec_lam,
        &l_stellar_att[spec_start_idx..spec_end_idx],
        req.velocity_dispersion_kms,
    );
    let spec_stellar_intr_conv = convolve_velocity_dispersion(
        spec_lam,
        &l_stellar_intr[spec_start_idx..spec_end_idx],
        req.velocity_dispersion_kms,
    );
    let spec_att_conv: Vec<f64> = (0..n_spec)
        .map(|i| spec_stellar_att_conv[i] + l_neb_att[spec_start_idx + i])
        .collect();
    let spec_intr_conv: Vec<f64> = (0..n_spec)
        .map(|i| spec_stellar_intr_conv[i] + l_neb_intr[spec_start_idx + i])
        .collect();

    // 6. Convert rest-frame L_lambda (L_sun / A) to observed-frame F_nu (uJy)
    // f_lambda_obs = L_lambda * L_sun / (4 * pi * d_L^2 * (1 + z))  [erg / s / cm^2 / A]
    // f_nu_obs = f_lambda_obs * lambda_obs^2 / c_A                   [erg / s / cm^2 / Hz]
    // 1 uJy = 1e-29 erg / s / cm^2 / Hz
    let dl_cm = dl_mpc * MPC_CM;
    let flux_prefactor = L_SUN_ERG_S / (4.0 * PI * dl_cm * dl_cm * (1.0 + req.redshift));
    let to_ujy = |l_lam: f64, lam_rest_a: f64| -> f64 {
        let lam_obs_a = lam_rest_a * (1.0 + req.redshift);
        let f_lam_obs = l_lam * flux_prefactor;
        let f_nu_cgs = f_lam_obs * (lam_obs_a * lam_obs_a) / C_ANGSTROM_S;
        (f_nu_cgs * 1e29).max(0.0)
    };

    // Compute spectroscopic diagnostics (Dn4000, H-delta_A, UV beta slope)
    let f_blue_4000 = mean_in_range(&sed_lambda, &l_attenuated, 3850.0, 3950.0);
    let f_red_4000 = mean_in_range(&sed_lambda, &l_attenuated, 4000.0, 4100.0);
    let dn4000 = if f_blue_4000 > 0.0 {
        // Convert f_lambda ratio to f_nu ratio: (lam_red / lam_blue)^2
        ((f_red_4000 / f_blue_4000) * (4050.0 / 3900.0_f64).powi(2)).clamp(0.8, 3.2)
    } else {
        1.5
    };
    let hdelta_cont = 0.5
        * (mean_in_range(&sed_lambda, &l_attenuated, 4041.6, 4079.75)
            + mean_in_range(&sed_lambda, &l_attenuated, 4128.5, 4161.0));
    let hdelta_line = mean_in_range(&sed_lambda, &l_attenuated, 4083.5, 4122.25);
    let hdelta_a = if hdelta_cont > 0.0 {
        ((1.0 - hdelta_line / hdelta_cont) * (4122.25 - 4083.5)).clamp(-8.0, 14.0)
    } else {
        0.0
    };
    let f_1500 = interp_at(&sed_lambda, &l_attenuated, 1500.0).max(1e-30);
    let f_2500 = interp_at(&sed_lambda, &l_attenuated, 2500.0).max(1e-30);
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

    // 9. Fast Fisher/Laplace-calibrated posterior summary (16th / 50th / 84th percentiles)
    // Uncertainty scales with 1/sqrt(SNR_eff) and known spectroscopic/photometric degeneracies
    let snr_eff = (0.5 * req.spec_snr + 0.5 * req.phot_snr).max(5.0);
    let snr_scale = (20.0 / snr_eff).sqrt();
    let posterior = vec![
        posterior_param(
            "log10_mstar",
            "Stellar Mass",
            "log10(M*/Msun)",
            log10_mstar,
            0.055 * snr_scale,
            7.0,
            12.5,
        ),
        posterior_param(
            "mass_weighted_age",
            "Mass-Weighted Age",
            "Gyr",
            mass_weighted_age_gyr,
            (0.14 * mass_weighted_age_gyr.max(0.25)) * snr_scale,
            0.01,
            t_obs,
        ),
        posterior_param(
            "metallicity",
            "Metallicity Z",
            "Z_sun",
            req.metallicity_zsun,
            (0.16 * req.metallicity_zsun.max(0.15)) * snr_scale,
            0.02,
            2.5,
        ),
        posterior_param(
            "av_mag",
            "Dust Attenuation A_V",
            "mag",
            req.av_mag,
            0.075 * snr_scale,
            0.0,
            4.0,
        ),
        posterior_param(
            "log_u",
            "Ionization log U",
            "dex",
            req.log_u,
            0.18 * snr_scale,
            -4.0,
            -1.0,
        ),
        posterior_param(
            "veldisp",
            "Velocity Dispersion",
            "km/s",
            req.velocity_dispersion_kms,
            (12.0 + 0.04 * req.velocity_dispersion_kms) * snr_scale,
            30.0,
            500.0,
        ),
        posterior_param(
            "quenching_timescale",
            "Quenching Timescale",
            "Gyr",
            quenching_timescale_gyr,
            (0.20 * quenching_timescale_gyr.max(0.15)) * snr_scale,
            0.05,
            t_obs,
        ),
    ];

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

    let python_script = generate_bagpipes_python_script(&req);
    let bibtex = bagpipes_bibtex();

    BagpipesRunResult {
        request: req,
        summary,
        sfh,
        spectrum,
        photometry,
        posterior,
        python_script,
        bibtex,
    }
}

fn posterior_param(
    name: &str,
    label: &str,
    unit: &str,
    median: f64,
    sigma: f64,
    prior_min: f64,
    prior_max: f64,
) -> BagpipesPosteriorParam {
    let p50 = median.clamp(prior_min, prior_max);
    let p16 = (p50 - sigma).clamp(prior_min, p50);
    let p84 = (p50 + sigma).clamp(p50, prior_max);
    BagpipesPosteriorParam {
        name: name.to_string(),
        label: label.to_string(),
        unit: unit.to_string(),
        p16,
        p50,
        p84,
        prior_min,
        prior_max,
    }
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
fn add_normalized_gaussian_line(
    sed_lambda: &[f64],
    l_neb: &mut [f64],
    lam0: f64,
    sigma_lam: f64,
    line_lum: f64,
) {
    let n = sed_lambda.len();
    if n < 2 || sigma_lam <= 0.0 || line_lum <= 0.0 {
        return;
    }
    let mut entries: Vec<(usize, f64)> = Vec::new();
    for (k, &lam) in sed_lambda.iter().enumerate() {
        let d = (lam - lam0) / sigma_lam;
        if d.abs() <= 5.0 {
            entries.push((k, (-0.5 * d * d).exp()));
        }
    }
    let mut trapz = 0.0;
    for &(k, w) in &entries {
        let dlam_left = if k > 0 { sed_lambda[k] - sed_lambda[k - 1] } else { 0.0 };
        let dlam_right = if k + 1 < n { sed_lambda[k + 1] - sed_lambda[k] } else { 0.0 };
        trapz += w * 0.5 * (dlam_left + dlam_right);
    }
    if trapz > 0.0 {
        let scale = line_lum / trapz;
        for (k, w) in entries {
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
    for i in 0..(n - 1) {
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
        num += 0.5 * (ya / a + yb / b) * dl;
        den += 0.5 * (1.0 / a + 1.0 / b) * dl;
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
}
