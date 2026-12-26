//! VoigtFit QSO / CGM / DLA Multi-Component Absorption Fitter
//! (Krogager 2018, arXiv:1803.01187, `jkrogager/VoigtFit`).
//!
//! Provides a self-contained, physically authentic native Rust multi-component,
//! multi-ion tied-kinematics Voigt profile synthesizer and damped Levenberg-Marquardt
//! fitter paired with canonical `run_voigtfit.py` script export, LaTeX & CSV parameter
//! tables, BibTeX citations, and a safe, cached, bounded-timeout local Python
//! `VoigtFit` bridge probe:
//!
//! - **Exact FP64 Faddeeva Voigt Profile**: Reuses `cgs_core::voigt::faddeeva_voigt_h`
//!   (Weideman 1994 40-term rational expansion + Gauss-Hermite wing quadrature) and
//!   `SQRT_PI_E2_OVER_MEC`.
//! - **Instrument LSF Convolution**: Supports Gaussian `c / R` kernels as well as
//!   tabulated HST/COS FUV G130M & G160M LP4 kernels via `cgs_core::cos_lsf::CosLsf`.
//! - **Thermal + Turbulent Doppler Decomposition**:
//!   $$b_{\mathrm{ion}}^2 = \frac{2 k_B T}{m_{\mathrm{ion}}} + b_{\mathrm{turb}}^2$$
//!   with tied component velocities across all transitions and ions.
//! - **Damped Levenberg-Marquardt Multi-Ion Fitting**:
//!   Jointly fits component velocities, turbulent broadening, optional kinetic
//!   temperature, and per-ion column densities with formal $1\sigma$ uncertainties,
//!   reduced $\chi^2_\nu$, AIC/BIC, normalized residuals, and DLA/sub-DLA/LLS/CGM
//!   column-density classification.

use crate::cos_lsf::{CosLsf, Radix2Plan};
use crate::snapshot::SplitMix64;
use crate::voigt::{faddeeva_voigt_h, frequency_offset, line_in_frequency, AMU_G, SQRT_PI_E2_OVER_MEC};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const C_KMS: f64 = 299_792.458;
const K_B_ERG_K: f64 = 1.380_649e-16;
const CM_PER_KM: f64 = 1.0e5;
const ANGSTROM_TO_CM: f64 = 1.0e-8;
const FWHM_TO_SIGMA: f64 = 2.354_820_045_030_949_3;

pub const MAX_VOIGTFIT_COMPONENTS: usize = 12;
pub const MAX_VOIGTFIT_LINES: usize = 10;
pub const MIN_VOIGTFIT_PIXELS: usize = 40;
pub const MAX_VOIGTFIT_PIXELS: usize = 1_200;
pub const MAX_VOIGTFIT_ITER: usize = 80;
/// Largest LSF kernel half-width in grid pixels; finer grids are rejected instead of truncating the kernel.
pub const MAX_LSF_RADIUS_PIX: usize = 4_096;
/// Per-line direct convolution work (model pixels x kernel taps) above which the LSF
/// convolution runs by FFT. The LM convolves once per line per Jacobian column, so this keeps
/// broad kernels (low R or fine pixels) fast; below it the direct sum is used unchanged.
pub const MAX_LSF_WORK_PER_LINE: usize = 1_500_000;
/// Gaussian LSF half-width in units of sigma (the truncated tail holds < 6e-7 of the area).
const GAUSS_LSF_HALF_WIDTH_SIGMA: f64 = 5.0;
/// Pixel cap for the widened synthetic H I damping-wing window.
const MAX_HI_MOCK_PIXELS: usize = 8_192;
const MAX_PRESET_ID_LEN: usize = 64;
// `import VoigtFit` pulls in matplotlib and lmfit: 3.2-4.4 s on sc112's trident env, so 3 s
// reported it missing. A missing package fails fast, and the result is cached.
// A cold import of VoigtFit from a network filesystem takes more than 15 s on first use.
const PROBE_TIMEOUT: Duration = Duration::from_secs(90);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<Option<(String, Instant, VoigtfitBridgeStatus)>>> =
    OnceLock::new();

/// LSF convolution kernel mode.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum VoigtfitLsfMode {
    #[default]
    Gaussian,
    CosG130mLp4,
    CosG160mLp4,
}

/// Atomic resonance transition metadata for VoigtFit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitLineSpec {
    pub line_tag: String,
    pub ion: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    pub atomic_mass_amu: f64,
}

/// Mapping from VoigtFit line tag (Krogager 2018 convention) to canonical `voigt_fit::LINE_ID_CATALOG` ID.
const VOIGTFIT_TO_CATALOG_IDS: &[(&str, &str)] = &[
    ("HI_1215", "HI_1216"),
    ("HI_1025", "HI_1026"),
    ("FeII_1608", "FeII_1608"),
    ("FeII_2344", "FeII_2344"),
    ("FeII_2382", "FeII_2383"),
    ("FeII_2600", "FeII_2600"),
    ("SiII_1260", "SiII_1260"),
    ("SiII_1526", "SiII_1527"),
    ("SiII_1808", "SiII_1808"),
    ("CIV_1548", "CIV_1548"),
    ("CIV_1550", "CIV_1551"),
    ("MgII_2796", "MgII_2796"),
    ("MgII_2803", "MgII_2803"),
    ("SiIV_1393", "SiIV_1394"),
    ("SiIV_1402", "SiIV_1403"),
    ("OVI_1031", "OVI_1032"),
    ("OVI_1037", "OVI_1038"),
    ("ZnII_2026", "ZnII_2026"),
    ("CrII_2056", "CrII_2056"),
    ("OI_1302", "OI_1302"),
];

/// Canonical QSO / CGM / DLA / sub-DLA atomic transition database, sourced directly from
/// `crate::voigt_fit::LINE_ID_CATALOG` (Morton 2003, ApJS, 149, 205, Table 2) so the
/// VoigtFit toolkit and Voigt Lab fitter share a single atomic-data table.
pub fn supported_voigtfit_lines() -> Vec<VoigtfitLineSpec> {
    VOIGTFIT_TO_CATALOG_IDS
        .iter()
        .map(|&(line_tag, catalog_id)| {
            let entry = crate::voigt_fit::lookup_line(catalog_id)
                .unwrap_or_else(|| panic!("missing canonical line {catalog_id} in LINE_ID_CATALOG"));
            VoigtfitLineSpec {
                line_tag: line_tag.to_string(),
                ion: entry.ion.replace(' ', ""),
                label: format!("{} {:.2}", entry.ion, entry.lambda_rest_a),
                lambda_rest_a: entry.lambda_rest_a,
                f_osc: entry.f_osc,
                gamma_s: entry.gamma_s,
                atomic_mass_amu: entry.mass_amu,
            }
        })
        .collect()
}

fn find_line_spec(tag: &str) -> Option<VoigtfitLineSpec> {
    let norm = tag.trim();
    supported_voigtfit_lines()
        .into_iter()
        .find(|l| l.line_tag.eq_ignore_ascii_case(norm))
}

/// Input specification for a single tied-kinematics absorption component.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct VoigtfitComponentInput {
    /// Component velocity relative to `z_sys` in `km/s`.
    pub v_kms: f64,
    /// Log10 kinetic temperature `log10(T / K)` for thermal broadening (`[2.0, 7.0]`).
    pub log_t_k: f64,
    /// Turbulent Doppler parameter `b_turb` in `km/s` (`[0.5, 120.0]`).
    pub b_turb_kms: f64,
    /// Per-ion log10 column densities `log10(N / cm^-2)` keyed by ion name (e.g. `"HI"`, `"FeII"`).
    pub log_n_by_ion: BTreeMap<String, f64>,
    /// Whether kinematics (`v_kms`, `b_turb_kms`, `log_t_k`) are tied across ions in this component.
    pub tie_kinematics: bool,
}

impl Default for VoigtfitComponentInput {
    fn default() -> Self {
        let mut log_n_by_ion = BTreeMap::new();
        log_n_by_ion.insert("HI".to_string(), 20.45);
        log_n_by_ion.insert("FeII".to_string(), 14.85);
        log_n_by_ion.insert("SiII".to_string(), 15.35);
        Self {
            v_kms: 0.0,
            log_t_k: 3.8,
            b_turb_kms: 9.5,
            log_n_by_ion,
            tie_kinematics: true,
        }
    }
}

/// Optional user-supplied observed spectrum for a single transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitObservedLine {
    pub line_tag: String,
    pub vel_kms: Vec<f64>,
    pub flux: Vec<f64>,
    pub err: Vec<f64>,
}

/// Request payload for `POST /api/toolkits/voigtfit/run`.
#[derive(Debug, Clone, Serialize)]
pub struct VoigtfitToolkitRequest {
    /// Optional preset identifier (`dla_z25`, `sub_dla_z18`, `cgm_civ_siiv`, `mgii_outflow`, `custom`).
    pub preset_id: String,
    /// Systemic absorber redshift `z_abs`.
    pub z_sys: f64,
    /// Spectral resolving power `R = lambda / d_lambda_FWHM`.
    pub resolving_power: f64,
    /// LSF kernel mode (`gaussian`, `cos_g130m_lp4`, `cos_g160m_lp4`).
    pub lsf_mode: VoigtfitLsfMode,
    /// Continuum signal-to-noise ratio per pixel when synthesizing mock observations.
    pub snr: f64,
    /// Half-width of velocity window around `z_sys` in `km/s` (used for metal lines; DLA Ly-alpha widens automatically if needed).
    pub v_half_kms: f64,
    /// Number of spectral pixels per transition window.
    pub n_pixels: usize,
    /// Transition tags to include (e.g., `["HI_1215", "FeII_1608", "SiII_1526"]`).
    pub line_tags: Vec<String>,
    /// Multi-component initial / ground-truth absorber model.
    pub components: Vec<VoigtfitComponentInput>,
    /// Run Levenberg-Marquardt nonlinear least-squares fitting.
    pub run_lm_fit: bool,
    /// Fit kinetic temperature `log_t_k` jointly with `b_turb_kms` when multiple atomic masses are present.
    pub fit_temperature: bool,
    /// Maximum Levenberg-Marquardt iterations (`0..=80`).
    pub max_iter: usize,
    /// Deterministic PRNG seed for synthetic photon noise + initial guess perturbation.
    pub seed: u64,
    /// Optional observed data per transition; if empty, synthetic noisy data are generated from `components`.
    pub observed_lines: Vec<VoigtfitObservedLine>,
}

#[derive(Deserialize)]
struct RawVoigtfitToolkitRequest {
    preset_id: Option<String>,
    z_sys: Option<f64>,
    resolving_power: Option<f64>,
    lsf_mode: Option<VoigtfitLsfMode>,
    snr: Option<f64>,
    v_half_kms: Option<f64>,
    n_pixels: Option<usize>,
    line_tags: Option<Vec<String>>,
    components: Option<Vec<VoigtfitComponentInput>>,
    run_lm_fit: Option<bool>,
    fit_temperature: Option<bool>,
    max_iter: Option<usize>,
    seed: Option<u64>,
    observed_lines: Option<Vec<VoigtfitObservedLine>>,
}

impl<'de> Deserialize<'de> for VoigtfitToolkitRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        let raw = RawVoigtfitToolkitRequest::deserialize(deserializer)?;
        let mut req = match raw.preset_id.as_deref() {
            Some(id) if VOIGTFIT_PRESET_IDS.contains(&id) => preset_request(id),
            // `custom` (and an unknown id, which validation then rejects with a 400) keeps
            // the DLA defaults for any field the caller leaves out.
            Some(id) => {
                let mut base = preset_request("dla_z25");
                base.preset_id = id.to_string();
                base
            }
            None => preset_request("dla_z25"),
        };
        if let Some(v) = raw.z_sys {
            req.z_sys = v;
        }
        if let Some(v) = raw.resolving_power {
            req.resolving_power = v;
        }
        if let Some(v) = raw.lsf_mode {
            req.lsf_mode = v;
        }
        if let Some(v) = raw.snr {
            req.snr = v;
        }
        if let Some(v) = raw.v_half_kms {
            req.v_half_kms = v;
        }
        if let Some(v) = raw.n_pixels {
            req.n_pixels = v;
        }
        if let Some(v) = raw.line_tags {
            req.line_tags = v;
        }
        if let Some(v) = raw.components {
            req.components = v;
        }
        if let Some(v) = raw.run_lm_fit {
            req.run_lm_fit = v;
        }
        if let Some(v) = raw.fit_temperature {
            req.fit_temperature = v;
        }
        if let Some(v) = raw.max_iter {
            req.max_iter = v;
        }
        if let Some(v) = raw.seed {
            req.seed = v;
        }
        if let Some(v) = raw.observed_lines {
            req.observed_lines = v;
        }
        Ok(req)
    }
}

impl Default for VoigtfitToolkitRequest {
    fn default() -> Self {
        preset_request("dla_z25")
    }
}

/// Preset identifiers accepted by [`preset_request`] and the JSON `preset_id` field.
pub const VOIGTFIT_PRESET_IDS: &[&str] =
    &["dla_z25", "sub_dla_z18", "cgm_civ_siiv", "mgii_outflow"];

/// Construct a canonical astrophysical preset request.
pub fn preset_request(preset_id: &str) -> VoigtfitToolkitRequest {
    match preset_id {
        "sub_dla_z18" => {
            let c1 = VoigtfitComponentInput {
                v_kms: -36.0,
                log_t_k: 3.9,
                b_turb_kms: 8.2,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 19.35),
                    ("SiII".to_string(), 14.55),
                    ("FeII".to_string(), 14.20),
                    ("MgII".to_string(), 13.85),
                ]),
                tie_kinematics: true,
            };
            let c2 = VoigtfitComponentInput {
                v_kms: 8.0,
                log_t_k: 3.7,
                b_turb_kms: 11.4,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 19.25),
                    ("SiII".to_string(), 14.70),
                    ("FeII".to_string(), 14.35),
                    ("MgII".to_string(), 14.05),
                ]),
                tie_kinematics: true,
            };
            let c3 = VoigtfitComponentInput {
                v_kms: 54.0,
                log_t_k: 4.1,
                b_turb_kms: 9.0,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 18.40),
                    ("SiII".to_string(), 13.80),
                    ("FeII".to_string(), 13.45),
                    ("MgII".to_string(), 13.25),
                ]),
                tie_kinematics: true,
            };
            VoigtfitToolkitRequest {
                preset_id: "sub_dla_z18".to_string(),
                z_sys: 1.8245,
                resolving_power: 48_000.0,
                lsf_mode: VoigtfitLsfMode::Gaussian,
                snr: 35.0,
                v_half_kms: 260.0,
                n_pixels: 240,
                line_tags: vec![
                    "HI_1215".to_string(),
                    "SiII_1526".to_string(),
                    "FeII_1608".to_string(),
                    "MgII_2796".to_string(),
                ],
                components: vec![c1, c2, c3],
                run_lm_fit: true,
                // H I is damped, so its b (the only light-ion lever on T) is not measured:
                // a free T runs to the bound or drifts several sigma.
                fit_temperature: false,
                max_iter: 35,
                seed: 202502,
                observed_lines: Vec::new(),
            }
        }
        "cgm_civ_siiv" => {
            let c1 = VoigtfitComponentInput {
                v_kms: -48.0,
                log_t_k: 4.65,
                b_turb_kms: 12.0,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 14.65),
                    ("CIV".to_string(), 13.95),
                    ("SiIV".to_string(), 13.35),
                ]),
                tie_kinematics: true,
            };
            let c2 = VoigtfitComponentInput {
                v_kms: 4.0,
                log_t_k: 4.85,
                b_turb_kms: 16.5,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 15.10),
                    ("CIV".to_string(), 14.20),
                    ("SiIV".to_string(), 13.60),
                ]),
                tie_kinematics: true,
            };
            let c3 = VoigtfitComponentInput {
                v_kms: 62.0,
                log_t_k: 4.40,
                b_turb_kms: 10.5,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 14.20),
                    ("CIV".to_string(), 13.55),
                    ("SiIV".to_string(), 12.95),
                ]),
                tie_kinematics: true,
            };
            VoigtfitToolkitRequest {
                preset_id: "cgm_civ_siiv".to_string(),
                z_sys: 0.13,
                resolving_power: 18_000.0,
                lsf_mode: VoigtfitLsfMode::CosG160mLp4,
                snr: 25.0,
                v_half_kms: 240.0,
                n_pixels: 220,
                line_tags: vec![
                    "HI_1215".to_string(),
                    "CIV_1548".to_string(),
                    "CIV_1550".to_string(),
                    "SiIV_1393".to_string(),
                ],
                components: vec![c1, c2, c3],
                run_lm_fit: true,
                fit_temperature: true,
                max_iter: 35,
                seed: 202503,
                observed_lines: Vec::new(),
            }
        }
        "mgii_outflow" => {
            let c1 = VoigtfitComponentInput {
                v_kms: -92.0,
                log_t_k: 4.0,
                b_turb_kms: 14.0,
                log_n_by_ion: BTreeMap::from([
                    ("MgII".to_string(), 13.45),
                    ("FeII".to_string(), 13.30),
                ]),
                tie_kinematics: true,
            };
            let c2 = VoigtfitComponentInput {
                v_kms: -24.0,
                log_t_k: 3.9,
                b_turb_kms: 12.5,
                log_n_by_ion: BTreeMap::from([
                    ("MgII".to_string(), 13.85),
                    ("FeII".to_string(), 13.75),
                ]),
                tie_kinematics: true,
            };
            let c3 = VoigtfitComponentInput {
                v_kms: 34.0,
                log_t_k: 4.1,
                b_turb_kms: 15.5,
                log_n_by_ion: BTreeMap::from([
                    ("MgII".to_string(), 13.65),
                    ("FeII".to_string(), 13.50),
                ]),
                tie_kinematics: true,
            };
            let c4 = VoigtfitComponentInput {
                v_kms: 108.0,
                log_t_k: 4.2,
                b_turb_kms: 18.0,
                log_n_by_ion: BTreeMap::from([
                    ("MgII".to_string(), 13.15),
                    ("FeII".to_string(), 12.95),
                ]),
                tie_kinematics: true,
            };
            VoigtfitToolkitRequest {
                preset_id: "mgii_outflow".to_string(),
                z_sys: 0.8512,
                resolving_power: 22_000.0,
                lsf_mode: VoigtfitLsfMode::Gaussian,
                snr: 30.0,
                v_half_kms: 280.0,
                n_pixels: 240,
                line_tags: vec![
                    "MgII_2796".to_string(),
                    "MgII_2803".to_string(),
                    "FeII_2382".to_string(),
                    "FeII_2600".to_string(),
                ],
                components: vec![c1, c2, c3, c4],
                run_lm_fit: true,
                fit_temperature: false,
                max_iter: 35,
                seed: 202504,
                observed_lines: Vec::new(),
            }
        }
        _ => {
            // Default: High-z Damped Ly-alpha (DLA) system at z = 2.50
            let c1 = VoigtfitComponentInput {
                v_kms: -28.0,
                log_t_k: 3.65,
                b_turb_kms: 7.5,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 20.52),
                    ("FeII".to_string(), 14.82),
                    ("SiII".to_string(), 15.32),
                    ("ZnII".to_string(), 12.68),
                ]),
                tie_kinematics: true,
            };
            let c2 = VoigtfitComponentInput {
                v_kms: 24.0,
                log_t_k: 3.85,
                b_turb_kms: 10.2,
                log_n_by_ion: BTreeMap::from([
                    ("HI".to_string(), 20.08),
                    ("FeII".to_string(), 14.48),
                    ("SiII".to_string(), 14.96),
                    ("ZnII".to_string(), 12.22),
                ]),
                tie_kinematics: true,
            };
            VoigtfitToolkitRequest {
                preset_id: "dla_z25".to_string(),
                z_sys: 2.5018,
                resolving_power: 45_000.0,
                lsf_mode: VoigtfitLsfMode::Gaussian,
                snr: 40.0,
                v_half_kms: 220.0,
                n_pixels: 240,
                line_tags: vec![
                    "HI_1215".to_string(),
                    "FeII_1608".to_string(),
                    "SiII_1808".to_string(),
                    "ZnII_2026".to_string(),
                ],
                components: vec![c1, c2],
                run_lm_fit: true,
                // H I is damped, so its b (the only light-ion lever on T) is not measured:
                // a free T runs to the bound or drifts several sigma.
                fit_temperature: false,
                max_iter: 35,
                seed: 202501,
                observed_lines: Vec::new(),
            }
        }
    }
}

/// Per-ion fitted parameter entry inside a component.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitIonComponentResult {
    pub ion: String,
    pub atomic_mass_amu: f64,
    pub log_n: f64,
    pub log_n_err: f64,
    pub b_thermal_kms: f64,
    pub b_turb_kms: f64,
    pub b_total_kms: f64,
    pub thermal_fraction: f64,
}

/// Fitted parameters for a single tied-kinematics component.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitComponentResult {
    pub index: usize,
    pub v_kms: f64,
    pub v_err_kms: f64,
    pub z_comp: f64,
    pub log_t_k: f64,
    pub log_t_err_k: f64,
    pub b_turb_kms: f64,
    pub b_turb_err_kms: f64,
    pub tie_kinematics: bool,
    pub ions: Vec<VoigtfitIonComponentResult>,
    /// Fitted parameters that ended on their fit bound (`v_kms`, `b_turb_kms`, `log_t_k`,
    /// `log_n_<ion>`). Their values are limits set by the bound, not measurements, and their errors are 0.
    #[serde(default)]
    pub at_bound: Vec<String>,
    /// `log_t_k` was held at its input value (not fitted), so `log_t_err_k` is not an error bar.
    #[serde(default)]
    pub log_t_fixed: bool,
}

/// Synthesized & fitted spectrum for a single transition.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitLineResult {
    pub line_tag: String,
    pub ion: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    pub vel_kms: Vec<f64>,
    pub obs_flux: Vec<f64>,
    pub err_flux: Vec<f64>,
    pub model_flux: Vec<f64>,
    /// Per-component convolved transmission profiles `component_fluxes[comp_idx][pix]`.
    pub component_fluxes: Vec<Vec<f64>>,
    /// Normalized residuals `(obs - model) / err`.
    pub residuals_sigma: Vec<f64>,
    pub chi2: f64,
    pub reduced_chi2: f64,
    pub rms_residual_sigma: f64,
    /// Rest-frame equivalent width in milli-Angstroms (`mA`).
    pub ew_rest_ma: f64,
    /// Peak optical depth `tau_0` of the combined profile.
    pub peak_tau: f64,
    /// Whether the tabulated COS LSF kernel was applied to this line.
    pub used_cos_lsf: bool,
}

/// Summary fit diagnostics and physical absorber classification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitFitSummary {
    pub converged: bool,
    /// Why the optimizer stopped: `converged` (relative chi2 change < 1e-5), `stalled` (no
    /// downhill step found), `max_iter`, or `not_run`.
    #[serde(default)]
    pub termination: String,
    pub iterations: usize,
    pub n_pixels_total: usize,
    pub n_free_params: usize,
    pub dof: usize,
    pub chi2: f64,
    pub reduced_chi2: f64,
    pub rms_residual_sigma: f64,
    pub aic: f64,
    pub bic: f64,
    pub total_log_n_by_ion: BTreeMap<String, f64>,
    pub absorber_class: String,
    pub delta_v90_kms: f64,
    /// Line `delta_v90_kms` was measured on (see [`select_delta_v90_line`]).
    #[serde(default)]
    pub delta_v90_line: String,
    /// Whether that line meets Prochaska & Wolfe (1997) Sect. 2.2: a low-ion line with
    /// 0.1 <= F_min <= 0.6.
    #[serde(default)]
    pub delta_v90_pw97: bool,
}

/// Local bridge status for `GET /api/toolkits/voigtfit/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitBridgeStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub python_voigtfit_available: bool,
    pub python_voigtfit_version: Option<String>,
    pub install_command: String,
    pub recommended_mode: String,
    pub workflow_note: String,
}

/// Per-ion parameter comparison between the native Rust engine and upstream Python `VoigtFit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitUpstreamIonComparison {
    pub component_index: usize,
    pub ion: String,
    pub native_v_kms: f64,
    pub upstream_v_kms: f64,
    #[serde(default)]
    pub upstream_v_err_kms: f64,
    #[serde(default)]
    pub upstream_z: f64,
    pub delta_v_kms: f64,
    pub native_b_total_kms: f64,
    pub upstream_b_total_kms: f64,
    pub delta_b_kms: f64,
    pub native_log_n: f64,
    pub upstream_log_n: f64,
    pub upstream_log_n_err: f64,
    pub delta_log_n: f64,
}

/// Result of running upstream Python `VoigtFit` on the exact same data, LSF kernels,
/// atomic data, and tied-kinematics model as the native Rust fit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitUpstreamComparison {
    pub python_voigtfit_version: String,
    pub runtime_ms: u64,
    pub upstream_chi2: f64,
    pub upstream_reduced_chi2: f64,
    pub upstream_dof: usize,
    pub native_reduced_chi2: f64,
    pub max_abs_delta_v_kms: f64,
    pub max_abs_delta_log_n: f64,
    pub max_abs_delta_b_kms: f64,
    pub upstream_total_log_n_by_ion: BTreeMap<String, f64>,
    pub rows: Vec<VoigtfitUpstreamIonComparison>,
}

/// Complete response payload for `POST /api/toolkits/voigtfit/run` and `/upstream`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtfitToolkitResult {
    pub engine: String,
    pub preset_id: String,
    pub z_sys: f64,
    pub resolving_power: f64,
    pub lsf_mode: VoigtfitLsfMode,
    pub summary: VoigtfitFitSummary,
    pub components: Vec<VoigtfitComponentResult>,
    pub lines: Vec<VoigtfitLineResult>,
    pub latex_table: String,
    pub csv_table: String,
    pub run_voigtfit_py: String,
    pub bibtex: String,
    pub supported_lines: Vec<VoigtfitLineSpec>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_comparison: Option<VoigtfitUpstreamComparison>,
}

/// Thermal Doppler parameter `b_th = sqrt(2 k_B T / m_ion)` in `km/s`.
#[inline]
pub fn thermal_b_kms(log_t_k: f64, atomic_mass_amu: f64) -> f64 {
    let log_t = if log_t_k.is_finite() {
        log_t_k.clamp(1.0, 8.0)
    } else {
        4.0
    };
    let mass_amu = if atomic_mass_amu.is_finite() {
        atomic_mass_amu.max(1.0)
    } else {
        1.0
    };
    let t_k = 10.0_f64.powf(log_t);
    let m_g = mass_amu * AMU_G;
    ((2.0 * K_B_ERG_K * t_k / m_g).sqrt()) / CM_PER_KM
}

/// Combined thermal + turbulent Doppler parameter `b = sqrt(b_th^2 + b_turb^2)` in `km/s`.
#[inline]
pub fn total_b_kms(log_t_k: f64, b_turb_kms: f64, atomic_mass_amu: f64) -> f64 {
    let b_th = thermal_b_kms(log_t_k, atomic_mass_amu);
    let b_tu = if b_turb_kms.is_finite() {
        b_turb_kms.max(0.0)
    } else {
        0.0
    };
    (b_th * b_th + b_tu * b_tu).sqrt().max(0.2)
}

/// Validate a `VoigtfitToolkitRequest` for strict finite inputs and physical bounds.
pub fn validate_voigtfit_request(
    req: &VoigtfitToolkitRequest,
) -> Result<Vec<VoigtfitLineSpec>, String> {
    if req.preset_id.len() > MAX_PRESET_ID_LEN
        || !req
            .preset_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id must be <= 64 ASCII alphanumeric, '_' or '-' characters".to_string(),
        );
    }
    if req.preset_id != "custom" && !VOIGTFIT_PRESET_IDS.contains(&req.preset_id.as_str()) {
        return Err(format!(
            "unknown VoigtFit preset_id '{}'; expected one of {}, or custom",
            req.preset_id,
            VOIGTFIT_PRESET_IDS.join(", ")
        ));
    }
    if !req.z_sys.is_finite() || !(0.0..=15.0).contains(&req.z_sys) {
        return Err("z_sys must be finite and within [0.0, 15.0]".to_string());
    }
    if !req.resolving_power.is_finite() || !(500.0..=300_000.0).contains(&req.resolving_power) {
        return Err("resolving_power must be finite and within [500, 300000]".to_string());
    }
    if !req.snr.is_finite() || !(2.0..=500.0).contains(&req.snr) {
        return Err("snr must be finite and within [2, 500]".to_string());
    }
    if !req.v_half_kms.is_finite() || !(30.0..=15_000.0).contains(&req.v_half_kms) {
        return Err("v_half_kms must be finite and within [30, 15000] km/s".to_string());
    }
    if !(MIN_VOIGTFIT_PIXELS..=MAX_VOIGTFIT_PIXELS).contains(&req.n_pixels) {
        return Err(format!(
            "n_pixels must be within [{MIN_VOIGTFIT_PIXELS}, {MAX_VOIGTFIT_PIXELS}]"
        ));
    }
    if req.max_iter > MAX_VOIGTFIT_ITER {
        return Err(format!("max_iter must be <= {MAX_VOIGTFIT_ITER}"));
    }
    if req.line_tags.is_empty() || req.line_tags.len() > MAX_VOIGTFIT_LINES {
        return Err(format!(
            "line_tags must contain between 1 and {MAX_VOIGTFIT_LINES} transitions"
        ));
    }
    if req.components.is_empty() || req.components.len() > MAX_VOIGTFIT_COMPONENTS {
        return Err(format!(
            "components must contain between 1 and {MAX_VOIGTFIT_COMPONENTS} components"
        ));
    }

    let mut seen_tags = BTreeSet::new();
    let mut specs = Vec::with_capacity(req.line_tags.len());
    for tag in &req.line_tags {
        let spec = find_line_spec(tag)
            .ok_or_else(|| format!("Unsupported VoigtFit transition tag '{tag}'"))?;
        if seen_tags.insert(spec.line_tag.clone()) {
            specs.push(spec);
        }
    }

    let known_ions: BTreeSet<String> = supported_voigtfit_lines()
        .into_iter()
        .map(|l| l.ion)
        .collect();
    for (idx, comp) in req.components.iter().enumerate() {
        if !comp.tie_kinematics {
            return Err(format!(
                "component[{idx}].tie_kinematics = false is not supported: every ion in a component shares v, b_turb and T; put untied ions in separate components"
            ));
        }
        if let Some(ion) = comp.log_n_by_ion.keys().find(|k| !known_ions.contains(*k)) {
            return Err(format!(
                "component[{idx}].log_n_by_ion has unknown ion '{ion}'; expected one of {}",
                known_ions.iter().cloned().collect::<Vec<_>>().join(", ")
            ));
        }
        if !comp.v_kms.is_finite() || !(-5_000.0..=5_000.0).contains(&comp.v_kms) {
            return Err(format!(
                "component[{idx}].v_kms must be finite and within [-5000, 5000] km/s"
            ));
        }
        if !comp.log_t_k.is_finite() || !(2.0..=7.0).contains(&comp.log_t_k) {
            return Err(format!(
                "component[{idx}].log_t_k must be finite and within [2.0, 7.0]"
            ));
        }
        if !comp.b_turb_kms.is_finite() || !(0.5..=150.0).contains(&comp.b_turb_kms) {
            return Err(format!(
                "component[{idx}].b_turb_kms must be finite and within [0.5, 150.0] km/s"
            ));
        }
        for (ion, &log_n) in &comp.log_n_by_ion {
            if !log_n.is_finite() || !(8.0..=23.5).contains(&log_n) {
                return Err(format!(
                    "component[{idx}].log_n_by_ion['{ion}'] must be finite and within [8.0, 23.5]"
                ));
            }
        }
    }

    for spec in &specs {
        if !req
            .components
            .iter()
            .any(|c| c.log_n_by_ion.contains_key(&spec.ion))
        {
            return Err(format!(
                "transition '{}' has no component with a {} column density; add log_n_by_ion['{}'] or drop the line",
                spec.line_tag, spec.ion, spec.ion
            ));
        }
    }

    let mut seen_obs_tags = BTreeSet::new();
    for obs in &req.observed_lines {
        let obs_spec = find_line_spec(&obs.line_tag).ok_or_else(|| {
            format!(
                "observed_lines contains unsupported transition tag '{}'",
                obs.line_tag
            )
        })?;
        if !seen_obs_tags.insert(obs_spec.line_tag.clone()) {
            return Err(format!(
                "observed_lines contains duplicate transition '{}'",
                obs_spec.line_tag
            ));
        }
        let n = obs.vel_kms.len();
        if !(10..=MAX_VOIGTFIT_PIXELS).contains(&n) {
            return Err(format!(
                "observed_lines['{}'] length must be within [10, {MAX_VOIGTFIT_PIXELS}]",
                obs.line_tag
            ));
        }
        if obs.flux.len() != n || obs.err.len() != n {
            return Err(format!(
                "observed_lines['{}'] vel_kms, flux, err must have equal lengths",
                obs.line_tag
            ));
        }
        for i in 0..n {
            if !obs.vel_kms[i].is_finite()
                || !obs.flux[i].is_finite()
                || !obs.err[i].is_finite()
                || obs.err[i] <= 0.0
            {
                return Err(format!(
                    "observed_lines['{}'] contains non-finite value or non-positive error at pixel {i}",
                    obs.line_tag
                ));
            }
        }
        // Validate strictly increasing, uniform velocity grid for index-space LSF convolution
        let dv0 = obs.vel_kms[1] - obs.vel_kms[0];
        if !dv0.is_finite() || dv0 <= 1.0e-6 {
            return Err(format!(
                "observed_lines['{}'] vel_kms must be strictly increasing with positive spacing",
                obs.line_tag
            ));
        }
        for i in 1..n {
            let dv = obs.vel_kms[i] - obs.vel_kms[i - 1];
            if !dv.is_finite() || dv <= 1.0e-6 {
                return Err(format!(
                    "observed_lines['{}'] vel_kms must be strictly increasing at pixel {i}",
                    obs.line_tag
                ));
            }
            if (dv - dv0).abs() > 0.05 * dv0 {
                return Err(format!(
                    "observed_lines['{}'] vel_kms must be uniformly sampled (within 5% of initial spacing) for LSF convolution",
                    obs.line_tag
                ));
            }
        }
    }

    if !req.observed_lines.is_empty() {
        for spec in &specs {
            if !seen_obs_tags.contains(&spec.line_tag) {
                return Err(format!(
                    "observed_lines must cover every requested transition in line_tags (missing '{}'); do not mix observed and synthetic lines",
                    spec.line_tag
                ));
            }
        }
    }

    Ok(specs)
}

/// Compute optical depth array `tau(v)` for a single component and single transition into `out`.
fn component_tau_profile_into(
    vel_kms: &[f64],
    line: &VoigtfitLineSpec,
    v_comp_kms: f64,
    b_kms: f64,
    log_n: f64,
    out: &mut [f64],
) {
    if log_n <= 8.0 {
        out.fill(0.0);
        return;
    }
    let b_safe = b_kms.max(0.2);
    let b_cms = b_safe * CM_PER_KM;
    let lambda_cm = line.lambda_rest_a * ANGSTROM_TO_CM;
    let col_dens = 10.0_f64.powf(log_n.clamp(8.0, 23.5));

    // Voigt damping parameter a = Gamma * lambda / (4 * pi * b)
    let a = (line.gamma_s * lambda_cm) / (4.0 * PI * b_cms);
    // Line-center optical depth scale tau_0 = (sqrt(pi) e^2 / (m_e c)) * N * f * lambda / b
    let tau_scale = SQRT_PI_E2_OVER_MEC * col_dens * line.f_osc * lambda_cm / b_cms;

    let (x0, inv_b) = line_in_frequency(v_comp_kms, b_safe);
    for (&v, slot) in vel_kms.iter().zip(out.iter_mut()) {
        let u = (frequency_offset(v) - x0) * inv_b;
        let h = faddeeva_voigt_h(a, u);
        *slot = (tau_scale * h).max(0.0);
    }
}

/// Accumulate optical depth array `tau(v)` for a single component and single transition into `out`.
fn component_tau_profile_add_into(
    vel_kms: &[f64],
    line: &VoigtfitLineSpec,
    v_comp_kms: f64,
    b_kms: f64,
    log_n: f64,
    out: &mut [f64],
) {
    if log_n <= 8.0 {
        return;
    }
    let b_safe = b_kms.max(0.2);
    let b_cms = b_safe * CM_PER_KM;
    let lambda_cm = line.lambda_rest_a * ANGSTROM_TO_CM;
    let col_dens = 10.0_f64.powf(log_n.clamp(8.0, 23.5));

    // Voigt damping parameter a = Gamma * lambda / (4 * pi * b)
    let a = (line.gamma_s * lambda_cm) / (4.0 * PI * b_cms);
    // Line-center optical depth scale tau_0 = (sqrt(pi) e^2 / (m_e c)) * N * f * lambda / b
    let tau_scale = SQRT_PI_E2_OVER_MEC * col_dens * line.f_osc * lambda_cm / b_cms;

    let (x0, inv_b) = line_in_frequency(v_comp_kms, b_safe);
    for (&v, slot) in vel_kms.iter().zip(out.iter_mut()) {
        let u = (frequency_offset(v) - x0) * inv_b;
        let h = faddeeva_voigt_h(a, u);
        *slot += (tau_scale * h).max(0.0);
    }
}

/// Compute optical depth array `tau(v)` for a single component and single transition.
fn component_tau_profile(
    vel_kms: &[f64],
    line: &VoigtfitLineSpec,
    v_comp_kms: f64,
    b_kms: f64,
    log_n: f64,
) -> Vec<f64> {
    let mut out = vec![0.0_f64; vel_kms.len()];
    component_tau_profile_into(vel_kms, line, v_comp_kms, b_kms, log_n, &mut out);
    out
}

/// Build discrete normalized LSF kernel on a uniform velocity grid of spacing `dv_kms`.
///
/// `lambda_obs_a` is the observed-frame wavelength `lambda_rest_a * (1 + z_sys)` in Angstroms,
/// used to check HST/COS FUV coverage and interpolate the tabulated COS LP4 LSF pixel scale.
/// The kernel spans the full LSF (5 sigma for the Gaussian, the whole tabulated COS profile);
/// grids so fine that this needs more than `MAX_LSF_RADIUS_PIX` pixels are an error.
fn build_lsf_kernel(
    lambda_obs_a: f64,
    dv_kms: f64,
    resolving_power: f64,
    lsf_mode: VoigtfitLsfMode,
) -> Result<(Vec<f64>, bool), String> {
    let dv = dv_kms.abs().max(1.0e-3);
    let too_fine = |radius: usize| {
        format!(
            "LSF kernel needs more than {MAX_LSF_RADIUS_PIX} pixels per side on a {dv:.4} km/s grid \
             (R = {resolving_power:.0}); widen the velocity window, raise R or use coarser pixels (got radius {radius})"
        )
    };
    // Outside the chosen grating's table the line keeps the Gaussian c/R kernel and reports
    // used_cos_lsf = false (shown per line in the UI), instead of borrowing the edge column.
    let cos = match lsf_mode {
        VoigtfitLsfMode::CosG130mLp4 => Some(CosLsf::CosG130mLp4),
        VoigtfitLsfMode::CosG160mLp4 => Some(CosLsf::CosG160mLp4),
        VoigtfitLsfMode::Gaussian => None,
    }
    .filter(|g| g.table_covers(lambda_obs_a));
    if let Some(cos) = cos {
        // Ask for one pixel more than the cap: a kernel that reaches it was truncated.
        let k = cos.kernel(lambda_obs_a, dv, MAX_LSF_RADIUS_PIX + 1);
        let radius = (k.len() - 1) / 2;
        if radius > MAX_LSF_RADIUS_PIX {
            return Err(too_fine(radius));
        }
        return Ok((k, true));
    }

    let fwhm_kms = C_KMS / resolving_power.max(500.0);
    let sigma_kms = fwhm_kms / FWHM_TO_SIGMA;
    let sigma_pix = sigma_kms / dv;
    if sigma_pix < 0.15 {
        // The first off-centre weight would be exp(-0.5 / 0.15^2) < 3e-10.
        return Ok((vec![1.0], false));
    }
    let radius = ((GAUSS_LSF_HALF_WIDTH_SIGMA * sigma_pix).ceil() as usize).max(1);
    if radius > MAX_LSF_RADIUS_PIX {
        return Err(too_fine(radius));
    }
    let len = 2 * radius + 1;
    let mut kernel = vec![0.0_f64; len];
    let inv_sigma_pix = 1.0 / sigma_pix;
    kernel[radius] = 1.0;
    let mut sum = 1.0;
    for k in 1..=radius {
        let x = (k as f64) * inv_sigma_pix;
        let w = (-0.5 * x * x).exp();
        kernel[radius - k] = w;
        kernel[radius + k] = w;
        sum += 2.0 * w;
    }
    let inv_sum = 1.0 / sum;
    for w in &mut kernel {
        *w *= inv_sum;
    }
    Ok((kernel, false))
}

/// Model grid for a data grid `vel_kms`: `radius` extra pixels of spacing `dv_kms` on each side,
/// so the LSF convolution sees the true optical depth beyond the window instead of continuum.
fn padded_model_grid(vel_kms: &[f64], dv_kms: f64, radius: usize) -> Vec<f64> {
    let n = vel_kms.len();
    let mut out = Vec::with_capacity(n + 2 * radius);
    let (first, last) = (vel_kms[0], vel_kms[n - 1]);
    out.extend((1..=radius).rev().map(|k| first - (k as f64) * dv_kms));
    out.extend_from_slice(vel_kms);
    out.extend((1..=radius).map(|k| last + (k as f64) * dv_kms));
    out
}

/// Valid-mode convolution: `flux` lives on the padded model grid (`out.len() + kernel.len() - 1`
/// pixels) and `out[i]` is the true discrete convolution
/// `(flux * kernel)[i] = sum_{k=-r}^{r} flux[i + r - k] * kernel[r + k]`,
/// preserving asymmetric COS LSF wing orientation (`L(+k * dv)` at `out[i0 + k]`).
fn convolve_flux_into(flux: &[f64], kernel: &[f64], out: &mut [f64]) {
    let n = out.len();
    debug_assert_eq!(flux.len(), n + kernel.len() - 1);
    if kernel.len() <= 1 {
        out.copy_from_slice(&flux[..n]);
        return;
    }
    if flux.len() * kernel.len() > MAX_LSF_WORK_PER_LINE {
        convolve_flux_fft_into(flux, kernel, out);
        return;
    }
    for (i, slot) in out.iter_mut().enumerate() {
        let win = &flux[i..i + kernel.len()];
        *slot = win
            .iter()
            .zip(kernel.iter().rev())
            .map(|(&f, &w)| f * w)
            .sum();
    }
}

/// FFT form of [`convolve_flux_into`]: true discrete convolution
/// `out[i] = sum_{j=0}^{k-1} flux[i + k - 1 - j] * kernel[j]`
/// (matching `CosLsf::convolve` for asymmetric COS wings). A circular length >= `flux.len()`
/// only wraps into full-convolution indices below `kernel.len() - 1`, which are discarded.
fn convolve_flux_fft_into(flux: &[f64], kernel: &[f64], out: &mut [f64]) {
    let (m, k) = (flux.len(), kernel.len());
    let len = m.next_power_of_two().max(2);
    let plan = Radix2Plan::new(len);
    let (mut f_re, mut f_im) = (vec![0.0_f64; len], vec![0.0_f64; len]);
    let (mut k_re, mut k_im) = (vec![0.0_f64; len], vec![0.0_f64; len]);
    f_re[..m].copy_from_slice(flux);
    k_re[..k].copy_from_slice(kernel);
    plan.fft_inplace::<false>(&mut f_re, &mut f_im);
    plan.fft_inplace::<false>(&mut k_re, &mut k_im);
    for i in 0..len {
        let (a, b, c, d) = (f_re[i], f_im[i], k_re[i], k_im[i]);
        f_re[i] = a * c - b * d;
        f_im[i] = a * d + b * c;
    }
    plan.fft_inplace::<true>(&mut f_re, &mut f_im);
    // Flux is >= 0 and the kernel is non-negative; clamp FFT round-off (~1e-16) below zero.
    for (slot, &v) in out.iter_mut().zip(&f_re[k - 1..]) {
        *slot = v.max(0.0);
    }
}

/// Valid-mode convolution returning `flux.len() - kernel.len() + 1` pixels.
fn convolve_flux(flux: &[f64], kernel: &[f64]) -> Vec<f64> {
    let mut out = vec![0.0; flux.len() + 1 - kernel.len()];
    convolve_flux_into(flux, kernel, &mut out);
    out
}

/// Evaluate convolved total flux for one transition across all components.
/// `vel_model` is the padded model grid; the result has `vel_model.len() - kernel.len() + 1` pixels.
fn evaluate_line_model(
    vel_model: &[f64],
    line: &VoigtfitLineSpec,
    components: &[VoigtfitComponentInput],
    kernel: &[f64],
) -> Vec<f64> {
    let mut buf = vec![0.0_f64; vel_model.len()];
    for comp in components {
        if let Some(&log_n) = comp.log_n_by_ion.get(&line.ion) {
            let b_tot = total_b_kms(comp.log_t_k, comp.b_turb_kms, line.atomic_mass_amu);
            component_tau_profile_add_into(vel_model, line, comp.v_kms, b_tot, log_n, &mut buf);
        }
    }
    for v in &mut buf {
        *v = (-*v).exp();
    }
    convolve_flux(&buf, kernel)
}

/// In-place LU factorization with partial pivoting on a row-major flat `n x n` matrix.
/// Stores `L` (unit diagonal, implicit) in lower triangle and `U` in upper triangle,
/// writing row permutation into `piv`. Returns `false` if singular.
fn lu_factor_flat_in_place(a: &mut [f64], n: usize, piv: &mut [usize]) -> bool {
    for (i, p) in piv.iter_mut().enumerate().take(n) {
        *p = i;
    }
    for col in 0..n {
        let mut pivot_row = col;
        let mut pivot_val = a[col * n + col].abs();
        for row in (col + 1)..n {
            let v = a[row * n + col].abs();
            if v > pivot_val {
                pivot_val = v;
                pivot_row = row;
            }
        }
        if !pivot_val.is_finite() || pivot_val < 1.0e-18 {
            return false;
        }
        if pivot_row != col {
            piv.swap(col, pivot_row);
            let row_a = col * n;
            let row_b = pivot_row * n;
            for k in 0..n {
                a.swap(row_a + k, row_b + k);
            }
        }
        let diag = a[col * n + col];
        let inv_diag = 1.0 / diag;
        for row in (col + 1)..n {
            let factor = a[row * n + col] * inv_diag;
            a[row * n + col] = factor;
            if factor == 0.0 {
                continue;
            }
            let r_off = row * n;
            let c_off = col * n;
            for k in (col + 1)..n {
                a[r_off + k] -= factor * a[c_off + k];
            }
        }
    }
    true
}

/// Solve `A x = b` using an LU factorization produced by `lu_factor_flat_in_place`.
fn lu_solve_flat(lu: &[f64], piv: &[usize], b: &[f64], x: &mut [f64], n: usize) -> bool {
    for i in 0..n {
        let mut sum = b[piv[i]];
        let r_off = i * n;
        for k in 0..i {
            sum -= lu[r_off + k] * x[k];
        }
        x[i] = sum;
    }
    for i in (0..n).rev() {
        let mut sum = x[i];
        let r_off = i * n;
        for k in (i + 1)..n {
            sum -= lu[r_off + k] * x[k];
        }
        let val = sum / lu[r_off + i];
        if !val.is_finite() {
            return false;
        }
        x[i] = val;
    }
    true
}

/// Compute diagonal of inverse of symmetric matrix `H` (row-major flat `n x n`) via a single LU factorization.
fn approx_covariance_diag_flat(h: &[f64], n: usize) -> Vec<f64> {
    let mut diag = vec![0.0_f64; n];
    if n == 0 {
        return diag;
    }
    let mut h_reg = h.to_vec();
    for k in 0..n {
        let idx = k * n + k;
        h_reg[idx] += 1.0e-10 * h_reg[idx].abs().max(1.0);
    }
    let mut piv = vec![0usize; n];
    if !lu_factor_flat_in_place(&mut h_reg, n, &mut piv) {
        return diag;
    }
    let mut rhs = vec![0.0_f64; n];
    let mut col = vec![0.0_f64; n];
    for i in 0..n {
        rhs[i] = 1.0;
        if lu_solve_flat(&h_reg, &piv, &rhs, &mut col, n) && col[i].is_finite() && col[i] > 0.0 {
            diag[i] = col[i];
        }
        rhs[i] = 0.0;
    }
    diag
}

#[derive(Debug, Clone)]
enum FitParamKind {
    Velocity { comp: usize },
    BTurb { comp: usize },
    LogT { comp: usize },
    LogN { comp: usize, ion: String },
}

type PackedFitParams = (Vec<f64>, Vec<FitParamKind>, Vec<(f64, f64)>, Vec<f64>);

fn pack_params(
    components: &[VoigtfitComponentInput],
    active_ions: &[String],
    fit_temperature: bool,
) -> PackedFitParams {
    let mut theta = Vec::new();
    let mut kinds = Vec::new();
    let mut bounds = Vec::new();
    let mut steps = Vec::new();

    for (c_idx, comp) in components.iter().enumerate() {
        theta.push(comp.v_kms);
        kinds.push(FitParamKind::Velocity { comp: c_idx });
        bounds.push((-5_000.0, 5_000.0));
        steps.push(0.25);

        theta.push(comp.b_turb_kms);
        kinds.push(FitParamKind::BTurb { comp: c_idx });
        bounds.push((0.5, 150.0));
        steps.push(0.15);

        if fit_temperature {
            theta.push(comp.log_t_k);
            kinds.push(FitParamKind::LogT { comp: c_idx });
            bounds.push((2.0, 7.0));
            steps.push(0.03);
        }

        for ion in active_ions {
            if let Some(&log_n) = comp.log_n_by_ion.get(ion) {
                theta.push(log_n);
                kinds.push(FitParamKind::LogN {
                    comp: c_idx,
                    ion: ion.clone(),
                });
                bounds.push((8.0, 23.5));
                steps.push(0.015);
            }
        }
    }

    (theta, kinds, bounds, steps)
}

fn unpack_params(
    base: &[VoigtfitComponentInput],
    theta: &[f64],
    kinds: &[FitParamKind],
) -> Vec<VoigtfitComponentInput> {
    let mut comps = base.to_vec();
    for (&val, kind) in theta.iter().zip(kinds.iter()) {
        match kind {
            FitParamKind::Velocity { comp } => comps[*comp].v_kms = val,
            FitParamKind::BTurb { comp } => comps[*comp].b_turb_kms = val,
            FitParamKind::LogT { comp } => comps[*comp].log_t_k = val,
            FitParamKind::LogN { comp, ion } => {
                comps[*comp].log_n_by_ion.insert(ion.clone(), val);
            }
        }
    }
    comps
}

struct LineWorkData {
    spec: VoigtfitLineSpec,
    /// Data pixel grid (`n` pixels).
    vel_kms: Vec<f64>,
    /// Model grid: `vel_kms` padded by the kernel half-width on each side (`n + kernel.len() - 1`).
    vel_model: Vec<f64>,
    obs_flux: Vec<f64>,
    err_flux: Vec<f64>,
    kernel: Vec<f64>,
    used_cos_lsf: bool,
}

#[derive(Debug, Clone)]
struct FlatCompState {
    v_kms: f64,
    b_turb_kms: f64,
    log_t_k: f64,
    log_n: Vec<Option<f64>>,
}

#[derive(Debug, Clone, Copy)]
enum FlatParamKind {
    Velocity { comp: usize },
    BTurb { comp: usize },
    LogT { comp: usize },
    LogN { comp: usize, ion_idx: usize },
}

fn apply_theta_to_flat_state(
    state: &mut [FlatCompState],
    theta: &[f64],
    flat_kinds: &[FlatParamKind],
) {
    for (&val, &kind) in theta.iter().zip(flat_kinds.iter()) {
        match kind {
            FlatParamKind::Velocity { comp } => state[comp].v_kms = val,
            FlatParamKind::BTurb { comp } => state[comp].b_turb_kms = val,
            FlatParamKind::LogT { comp } => state[comp].log_t_k = val,
            FlatParamKind::LogN { comp, ion_idx } => state[comp].log_n[ion_idx] = Some(val),
        }
    }
}

/// Evaluate all lines for `state`, populating per-(line, comp) `tau_comp`, `tau_total`, `res_out`, and returning `chi2`.
#[allow(clippy::too_many_arguments)]
fn evaluate_state_into(
    work_lines: &[LineWorkData],
    inv_err_lines: &[Vec<f64>],
    line_ion_idx: &[Option<usize>],
    line_offsets: &[usize],
    state: &[FlatCompState],
    tau_comp: &mut [Vec<f64>],
    tau_total: &mut [Vec<f64>],
    scratch_raw: &mut [f64],
    scratch_conv: &mut [f64],
    res_out: &mut [f64],
) -> f64 {
    let n_comps = state.len();
    let mut chi2 = 0.0;
    for (l_idx, line) in work_lines.iter().enumerate() {
        let n = line.vel_kms.len();
        let n_model = line.vel_model.len();
        let t_tot = &mut tau_total[l_idx];
        t_tot.fill(0.0);
        if let Some(ion_idx) = line_ion_idx[l_idx] {
            for (c_idx, comp) in state.iter().enumerate() {
                if let Some(log_n) = comp.log_n[ion_idx] {
                    let b_tot =
                        total_b_kms(comp.log_t_k, comp.b_turb_kms, line.spec.atomic_mass_amu);
                    let tc = &mut tau_comp[l_idx * n_comps + c_idx];
                    component_tau_profile_into(
                        &line.vel_model,
                        &line.spec,
                        comp.v_kms,
                        b_tot,
                        log_n,
                        tc,
                    );
                    for (t, &v) in t_tot.iter_mut().zip(tc.iter()) {
                        *t += v;
                    }
                }
            }
        }
        let raw = &mut scratch_raw[..n_model];
        for (dst, &t) in raw.iter_mut().zip(t_tot.iter()) {
            *dst = (-t).exp();
        }
        let conv = &mut scratch_conv[..n];
        convolve_flux_into(raw, &line.kernel, conv);
        let off = line_offsets[l_idx];
        let inv_err = &inv_err_lines[l_idx];
        for i in 0..n {
            let r = (line.obs_flux[i] - conv[i]) * inv_err[i];
            chi2 += r * r;
            res_out[off + i] = r;
        }
    }
    chi2
}

/// Classify an LM pass in which no damped step lowered chi2. If the predicted Gauss-Newton
/// decrease `sum_p g_p^2 / H_pp` is below the same 1e-5 relative tolerance used for accepted
/// steps, theta is at the minimum (`converged`); otherwise the optimizer is `stalled`.
/// A parameter on a bound whose step (`+jtr`) points out of the box cannot move, so it is left out.
fn failed_step_termination(
    jtr: &[f64],
    jtj: &[f64],
    theta: &[f64],
    bounds: &[(f64, f64)],
    chi2: f64,
) -> &'static str {
    let n = jtr.len();
    let blocked = |p: usize| {
        let (lo, hi) = bounds[p];
        let tol = 1.0e-9 * (hi - lo);
        (theta[p] <= lo + tol && jtr[p] < 0.0) || (theta[p] >= hi - tol && jtr[p] > 0.0)
    };
    let predicted: f64 = (0..n)
        .filter(|&p| jtj[p * n + p] > 0.0 && !blocked(p))
        .map(|p| jtr[p] * jtr[p] / jtj[p * n + p])
        .sum();
    if predicted.is_finite() && predicted < 1.0e-5 * chi2.max(1.0) {
        "converged"
    } else {
        "stalled"
    }
}

/// Outcome of [`run_lm_optimizer`].
struct LmOutcome {
    components: Vec<VoigtfitComponentInput>,
    /// 1-sigma errors from the covariance at the returned optimum; 0 for parameters at a bound.
    errs: Vec<f64>,
    kinds: Vec<FitParamKind>,
    /// Whether each parameter ended on its fit bound (left out of the covariance).
    at_bound: Vec<bool>,
    /// `converged`, `stalled` (no downhill step found), `max_iter` or `not_run`.
    termination: &'static str,
    iters: usize,
}

/// Damped Levenberg-Marquardt nonlinear least-squares multi-ion Voigt fitter.
fn run_lm_optimizer(
    work_lines: &[LineWorkData],
    initial_components: &[VoigtfitComponentInput],
    active_ions: &[String],
    fit_temperature: bool,
    max_iter: usize,
) -> LmOutcome {
    let (mut theta, kinds, bounds, steps) =
        pack_params(initial_components, active_ions, fit_temperature);
    let n_params = theta.len();
    if n_params == 0 || max_iter == 0 {
        return LmOutcome {
            components: initial_components.to_vec(),
            errs: vec![0.0; n_params],
            kinds,
            at_bound: vec![false; n_params],
            termination: "not_run",
            iters: 0,
        };
    }

    let n_lines = work_lines.len();
    let n_comps = initial_components.len();
    let n_ions = active_ions.len();

    // Map each line and parameter to flat ion indices
    let line_ion_idx: Vec<Option<usize>> = work_lines
        .iter()
        .map(|l| active_ions.iter().position(|ion| ion == &l.spec.ion))
        .collect();

    let flat_kinds: Vec<FlatParamKind> = kinds
        .iter()
        .map(|k| match k {
            FitParamKind::Velocity { comp } => FlatParamKind::Velocity { comp: *comp },
            FitParamKind::BTurb { comp } => FlatParamKind::BTurb { comp: *comp },
            FitParamKind::LogT { comp } => FlatParamKind::LogT { comp: *comp },
            FitParamKind::LogN { comp, ion } => {
                let ion_idx = active_ions.iter().position(|a| a == ion).unwrap_or(0);
                FlatParamKind::LogN {
                    comp: *comp,
                    ion_idx,
                }
            }
        })
        .collect();

    let mut cur_state: Vec<FlatCompState> = initial_components
        .iter()
        .map(|c| {
            let log_n = active_ions
                .iter()
                .map(|ion| c.log_n_by_ion.get(ion).copied())
                .collect();
            FlatCompState {
                v_kms: c.v_kms,
                b_turb_kms: c.b_turb_kms,
                log_t_k: c.log_t_k,
                log_n,
            }
        })
        .collect();
    apply_theta_to_flat_state(&mut cur_state, &theta, &flat_kinds);

    // Precompute affected line indices per ion and per component
    let mut ion_lines: Vec<Vec<usize>> = vec![Vec::new(); n_ions];
    for (l_idx, &opt_ion) in line_ion_idx.iter().enumerate() {
        if let Some(ion_idx) = opt_ion {
            ion_lines[ion_idx].push(l_idx);
        }
    }
    let mut comp_lines: Vec<Vec<usize>> = vec![Vec::new(); n_comps];
    for c_idx in 0..n_comps {
        for (l_idx, &opt_ion) in line_ion_idx.iter().enumerate() {
            if let Some(ion_idx) = opt_ion {
                if cur_state[c_idx].log_n[ion_idx].is_some() {
                    comp_lines[c_idx].push(l_idx);
                }
            }
        }
    }

    let mut line_offsets = Vec::with_capacity(n_lines);
    let mut total_pix = 0usize;
    let mut max_line_pix = 0usize;
    for line in work_lines {
        line_offsets.push(total_pix);
        total_pix += line.vel_kms.len();
        max_line_pix = max_line_pix.max(line.vel_model.len());
    }
    let m = total_pix;

    // Pre-allocate cached per-(line, component) tau profiles and totals (current + candidate)
    let alloc_tau_comp = || -> Vec<Vec<f64>> {
        let mut v = Vec::with_capacity(n_lines * n_comps);
        for (l_idx, line) in work_lines.iter().enumerate() {
            let opt_ion = line_ion_idx[l_idx];
            for comp in &cur_state {
                let has_ion = opt_ion.is_some_and(|i| comp.log_n[i].is_some());
                if has_ion {
                    v.push(vec![0.0_f64; line.vel_model.len()]);
                } else {
                    v.push(Vec::new());
                }
            }
        }
        v
    };
    let alloc_tau_total = || -> Vec<Vec<f64>> {
        work_lines
            .iter()
            .map(|l| vec![0.0_f64; l.vel_model.len()])
            .collect()
    };

    let mut cur_tau_comp = alloc_tau_comp();
    let mut cur_tau_total = alloc_tau_total();
    let mut cur_res = vec![0.0_f64; m];

    let mut cand_tau_comp = alloc_tau_comp();
    let mut cand_tau_total = alloc_tau_total();
    let mut cand_res = vec![0.0_f64; m];
    let mut cand_state = cur_state.clone();
    let mut cand_theta = vec![0.0_f64; n_params];

    // Reusable per-line scratch buffers
    let mut scratch_tau_c = vec![0.0_f64; max_line_pix];
    let mut scratch_raw = vec![0.0_f64; max_line_pix];
    let mut scratch_conv = vec![0.0_f64; max_line_pix];

    let inv_err_lines: Vec<Vec<f64>> = work_lines
        .iter()
        .map(|l| l.err_flux.iter().map(|&e| 1.0 / e).collect())
        .collect();

    let mut cur_chi2 = evaluate_state_into(
        work_lines,
        &inv_err_lines,
        &line_ion_idx,
        &line_offsets,
        &cur_state,
        &mut cur_tau_comp,
        &mut cur_tau_total,
        &mut scratch_raw,
        &mut scratch_conv,
        &mut cur_res,
    );

    // Reusable flat linear-algebra buffers
    let mut jac = vec![0.0_f64; n_params * m];
    let mut jtj = vec![0.0_f64; n_params * n_params];
    let mut jtr = vec![0.0_f64; n_params];
    let mut a_buf = vec![0.0_f64; n_params * n_params];
    let mut piv = vec![0usize; n_params];
    let mut delta = vec![0.0_f64; n_params];

    // Precompute sorted affected-line list per parameter for sparse J^T J and J^T r accumulation
    let param_lines: Vec<&[usize]> = flat_kinds
        .iter()
        .map(|&k| match k {
            FlatParamKind::Velocity { comp }
            | FlatParamKind::BTurb { comp }
            | FlatParamKind::LogT { comp } => comp_lines[comp].as_slice(),
            FlatParamKind::LogN { ion_idx, .. } => ion_lines[ion_idx].as_slice(),
        })
        .collect();
    let mut param_active = vec![false; n_params];

    let mut lambda = 1.0e-2_f64;
    let mut stop: Option<&'static str> = None;
    let mut iters = 0usize;

    // Each pass first builds J at the current theta, so after the loop `jtj` belongs to the
    // returned optimum; the last pass (stop set or max_iter reached) only does that.
    for iter in 0..=max_iter {
        // Numerical Jacobian of model residuals: J_{i,p} = d(model_i / err_i) / d(theta_p) = -d(r_i) / d(theta_p)
        // Perturbing parameter p affects only 1 component and only its associated lines.
        param_active.fill(false);
        for p in 0..n_params {
            let h = steps[p];
            let orig_val = theta[p];
            let plus_val = (orig_val + h).clamp(bounds[p].0, bounds[p].1);
            let dh = plus_val - orig_val;
            let (pert_val, actual_h) = if dh.abs() > 1.0e-9 {
                (plus_val, dh)
            } else {
                let minus_val = (orig_val - h).clamp(bounds[p].0, bounds[p].1);
                (minus_val, minus_val - orig_val)
            };
            if actual_h.abs() <= 1.0e-12 {
                continue;
            }
            param_active[p] = true;
            let inv_actual_h = -1.0 / actual_h;
            let jac_col = &mut jac[p * m..(p + 1) * m];

            let c_idx = match flat_kinds[p] {
                FlatParamKind::Velocity { comp }
                | FlatParamKind::BTurb { comp }
                | FlatParamKind::LogT { comp }
                | FlatParamKind::LogN { comp, .. } => comp,
            };
            let affected_lines = param_lines[p];

            let base_comp = &cur_state[c_idx];
            let is_log_n = matches!(flat_kinds[p], FlatParamKind::LogN { .. });
            let log_n_scale = if is_log_n && orig_val > 8.0 && pert_val > 8.0 {
                Some(10.0_f64.powf(pert_val - orig_val))
            } else {
                None
            };
            let v_kms = match flat_kinds[p] {
                FlatParamKind::Velocity { .. } => pert_val,
                _ => base_comp.v_kms,
            };
            let b_turb_kms = match flat_kinds[p] {
                FlatParamKind::BTurb { .. } => pert_val,
                _ => base_comp.b_turb_kms,
            };
            let log_t_k = match flat_kinds[p] {
                FlatParamKind::LogT { .. } => pert_val,
                _ => base_comp.log_t_k,
            };

            for &l_idx in affected_lines {
                let Some(ion_idx) = line_ion_idx[l_idx] else {
                    continue;
                };
                let log_n = match flat_kinds[p] {
                    FlatParamKind::LogN { .. } => pert_val,
                    _ => match base_comp.log_n[ion_idx] {
                        Some(v) => v,
                        None => continue,
                    },
                };
                let line = &work_lines[l_idx];
                let n = line.vel_kms.len();
                let n_model = line.vel_model.len();
                let old_tc = &cur_tau_comp[l_idx * n_comps + c_idx];
                let base_tot = &cur_tau_total[l_idx];
                let raw = &mut scratch_raw[..n_model];

                // For LogN perturbations, Voigt profile H(a, u) is invariant: scale cached tau directly
                // whenever clamping at 1e6 cannot unclamp (monotone increase or strictly unsaturated).
                let can_scale_cached = if let Some(scale) = log_n_scale {
                    if pert_val >= orig_val || old_tc.iter().all(|&v| v < 1.0e6) {
                        for i in 0..n_model {
                            let new_t = (old_tc[i] * scale).max(0.0);
                            let t_pert = base_tot[i] - old_tc[i] + new_t;
                            raw[i] = (-t_pert).exp();
                        }
                        true
                    } else {
                        false
                    }
                } else {
                    false
                };

                if !can_scale_cached {
                    let b_tot = total_b_kms(log_t_k, b_turb_kms, line.spec.atomic_mass_amu);
                    let new_tc = &mut scratch_tau_c[..n_model];
                    component_tau_profile_into(
                        &line.vel_model,
                        &line.spec,
                        v_kms,
                        b_tot,
                        log_n,
                        new_tc,
                    );
                    for i in 0..n_model {
                        let t_pert = base_tot[i] - old_tc[i] + new_tc[i];
                        raw[i] = (-t_pert).exp();
                    }
                }
                let conv = &mut scratch_conv[..n];
                convolve_flux_into(raw, &line.kernel, conv);
                let off = line_offsets[l_idx];
                let inv_err = &inv_err_lines[l_idx];
                for i in 0..n {
                    let r_pert = (line.obs_flux[i] - conv[i]) * inv_err[i];
                    jac_col[off + i] = (r_pert - cur_res[off + i]) * inv_actual_h;
                }
            }
        }

        // Build J^T J and J^T r exploiting block-line sparsity of Jacobian columns
        for p in 0..n_params {
            if !param_active[p] {
                jtr[p] = 0.0;
                for q in p..n_params {
                    jtj[p * n_params + q] = 0.0;
                    jtj[q * n_params + p] = 0.0;
                }
                continue;
            }
            let jp = &jac[p * m..(p + 1) * m];
            let lp = param_lines[p];
            let mut g = 0.0;
            for &l_idx in lp {
                let off = line_offsets[l_idx];
                let end = off + work_lines[l_idx].vel_kms.len();
                for (&jv, &rv) in jp[off..end].iter().zip(cur_res[off..end].iter()) {
                    g += jv * rv;
                }
            }
            jtr[p] = g;
            for q in p..n_params {
                if !param_active[q] {
                    jtj[p * n_params + q] = 0.0;
                    jtj[q * n_params + p] = 0.0;
                    continue;
                }
                let jq = &jac[q * m..(q + 1) * m];
                let lq = param_lines[q];
                let mut s = 0.0;
                // Two-pointer intersection over ascending line indices
                let (mut ip, mut iq) = (0usize, 0usize);
                while ip < lp.len() && iq < lq.len() {
                    let a = lp[ip];
                    let b = lq[iq];
                    if a == b {
                        let off = line_offsets[a];
                        let end = off + work_lines[a].vel_kms.len();
                        for (&vp, &vq) in jp[off..end].iter().zip(jq[off..end].iter()) {
                            s += vp * vq;
                        }
                        ip += 1;
                        iq += 1;
                    } else if a < b {
                        ip += 1;
                    } else {
                        iq += 1;
                    }
                }
                jtj[p * n_params + q] = s;
                jtj[q * n_params + p] = s;
            }
        }
        if stop.is_some() || iter == max_iter {
            break;
        }
        iters = iter + 1;

        // Try damped LM step
        let mut accepted = false;
        for _ in 0..8 {
            a_buf.copy_from_slice(&jtj);
            for p in 0..n_params {
                let idx = p * n_params + p;
                let damp = lambda * a_buf[idx].abs().max(1.0e-3);
                a_buf[idx] += damp;
            }
            if lu_factor_flat_in_place(&mut a_buf, n_params, &mut piv)
                && lu_solve_flat(&a_buf, &piv, &jtr, &mut delta, n_params)
            {
                for p in 0..n_params {
                    // Bound single-step jump to keep iterations stable
                    let max_step = match flat_kinds[p] {
                        FlatParamKind::Velocity { .. } => 25.0,
                        FlatParamKind::BTurb { .. } => 12.0,
                        FlatParamKind::LogT { .. } => 0.45,
                        FlatParamKind::LogN { .. } => 0.65,
                    };
                    let d = delta[p].clamp(-max_step, max_step);
                    cand_theta[p] = (theta[p] + d).clamp(bounds[p].0, bounds[p].1);
                }
                apply_theta_to_flat_state(&mut cand_state, &cand_theta, &flat_kinds);
                let cand_chi2 = evaluate_state_into(
                    work_lines,
                    &inv_err_lines,
                    &line_ion_idx,
                    &line_offsets,
                    &cand_state,
                    &mut cand_tau_comp,
                    &mut cand_tau_total,
                    &mut scratch_raw,
                    &mut scratch_conv,
                    &mut cand_res,
                );
                if cand_chi2.is_finite() && cand_chi2 < cur_chi2 {
                    let rel_improv = (cur_chi2 - cand_chi2) / cur_chi2.max(1.0);
                    theta.copy_from_slice(&cand_theta);
                    std::mem::swap(&mut cur_state, &mut cand_state);
                    std::mem::swap(&mut cur_tau_comp, &mut cand_tau_comp);
                    std::mem::swap(&mut cur_tau_total, &mut cand_tau_total);
                    std::mem::swap(&mut cur_res, &mut cand_res);
                    cur_chi2 = cand_chi2;
                    lambda = (lambda * 0.35).max(1.0e-6);
                    accepted = true;
                    if rel_improv < 1.0e-5 {
                        stop = Some("converged");
                    }
                    break;
                }
            }
            lambda = (lambda * 4.0).min(1.0e6);
        }
        if !accepted {
            stop = Some(failed_step_termination(
                &jtr, &jtj, &theta, &bounds, cur_chi2,
            ));
        }
    }

    let current_comps = unpack_params(initial_components, &theta, &kinds);
    let dof = total_pix.saturating_sub(n_params).max(1);
    let red_chi2 = (cur_chi2 / (dof as f64)).max(1.0);
    let at_bound: Vec<bool> = (0..n_params)
        .map(|p| {
            let (lo, hi) = bounds[p];
            let tol = 1.0e-9 * (hi - lo);
            theta[p] <= lo + tol || theta[p] >= hi - tol
        })
        .collect();
    // Parameters on a bound are held fixed for the covariance: their curvature is one-sided
    // and their formal error is meaningless.
    let free: Vec<usize> = (0..n_params)
        .filter(|&p| param_active[p] && !at_bound[p])
        .collect();
    let nf = free.len();
    let mut jtj_free = vec![0.0_f64; nf * nf];
    for (a, &p) in free.iter().enumerate() {
        for (b, &q) in free.iter().enumerate() {
            jtj_free[a * nf + b] = jtj[p * n_params + q];
        }
    }
    let cov_free = approx_covariance_diag_flat(&jtj_free, nf);
    let mut errs = vec![0.0_f64; n_params];
    for (a, &p) in free.iter().enumerate() {
        let e = (cov_free[a] * red_chi2).sqrt();
        errs[p] = if e.is_finite() { e } else { 0.0 };
    }

    // Profile-likelihood 1-sigma calibration for saturated non-damped column densities.
    // On the flat curve-of-growth (peak tau >= 1.5, log N < 18.8), chi^2(log N) is strongly
    // non-quadratic and curved along the (log N, b) valley, so linearized J^T J covariance
    // underestimates uncertainties.
    if iters > 0 && cur_chi2.is_finite() {
        calibrate_saturated_log_n_profile_errors(
            work_lines,
            &inv_err_lines,
            &line_ion_idx,
            &line_offsets,
            &cur_tau_comp,
            &cur_tau_total,
            &cur_res,
            n_comps,
            &theta,
            &flat_kinds,
            &bounds,
            &steps,
            &param_lines,
            &free,
            cur_chi2,
            red_chi2,
            &mut errs,
        );
    }

    LmOutcome {
        components: current_comps,
        errs,
        kinds,
        at_bound,
        termination: stop.unwrap_or("max_iter"),
        iters,
    }
}

/// Profile-likelihood posterior 1-sigma error calibration for free `LogN` parameters on the
/// saturated flat curve of growth (all transitions of that ion have component peak tau >= 1.5
/// and `log_n < 18.8`, below the Lorentzian damping-wing regime).
///
/// Evaluates the exact nonlinear multi-line chi^2 across all transitions of the component while
/// re-optimizing that component's nuisance parameters (`v`, `b_turb`, `log_t`, and other ions'
/// `log_n`), then integrates the 1D profile posterior `w(x) = exp(-0.5 * Delta_chi2 / red_chi2)`
/// to obtain a calibrated 1-sigma uncertainty even on strongly skewed/flat saturation shelves.
#[allow(clippy::too_many_arguments)]
fn calibrate_saturated_log_n_profile_errors(
    work_lines: &[LineWorkData],
    inv_err_lines: &[Vec<f64>],
    line_ion_idx: &[Option<usize>],
    line_offsets: &[usize],
    opt_tau_comp: &[Vec<f64>],
    opt_tau_total: &[Vec<f64>],
    opt_res: &[f64],
    n_comps: usize,
    opt_theta: &[f64],
    flat_kinds: &[FlatParamKind],
    bounds: &[(f64, f64)],
    steps: &[f64],
    param_lines: &[&[usize]],
    free: &[usize],
    opt_chi2: f64,
    red_chi2: f64,
    errs: &mut [f64],
) {
    const SAT_TAU_MIN: f64 = 1.5;
    const DAMPED_LOG_N_THRESHOLD: f64 = 18.8;
    const PROFILE_LM_ITERS: usize = 5;

    let n_params = opt_theta.len();

    // Identify free LogN parameters whose ion is saturated across all its transitions.
    let saturated_params: Vec<(usize, usize, usize)> = free
        .iter()
        .copied()
        .filter_map(|p| {
            let FlatParamKind::LogN { comp, ion_idx } = flat_kinds[p] else {
                return None;
            };
            if opt_theta[p] >= DAMPED_LOG_N_THRESHOLD {
                return None;
            }
            let lines = param_lines[p];
            if lines.is_empty() {
                return None;
            }
            let all_sat = lines.iter().all(|&l_idx| {
                let pad = (work_lines[l_idx].kernel.len() - 1) / 2;
                let n = work_lines[l_idx].vel_kms.len();
                let tc = &opt_tau_comp[l_idx * n_comps + comp];
                let peak = tc[pad..pad + n]
                    .iter()
                    .copied()
                    .fold(0.0_f64, f64::max);
                peak >= SAT_TAU_MIN
            });
            if all_sat {
                Some((p, comp, ion_idx))
            } else {
                None
            }
        })
        .collect();

    if saturated_params.is_empty() {
        return;
    }

    let n_ions = line_ion_idx
        .iter()
        .filter_map(|&x| x)
        .chain(flat_kinds.iter().filter_map(|k| match *k {
            FlatParamKind::LogN { ion_idx, .. } => Some(ion_idx),
            _ => None,
        }))
        .max()
        .map(|m| m + 1)
        .unwrap_or(0);

    let mut base_state: Vec<FlatCompState> = (0..n_comps)
        .map(|_| FlatCompState {
            v_kms: 0.0,
            b_turb_kms: 10.0,
            log_t_k: 4.0,
            log_n: vec![None; n_ions],
        })
        .collect();
    apply_theta_to_flat_state(&mut base_state, opt_theta, flat_kinds);

    for (p_fix, comp_fix, sat_ion_idx) in saturated_params {
        // Re-optimize all other free parameters belonging to `comp_fix` (v, b_turb, log_t,
        // other ions' log_n) PLUS other components' LogN of the same saturated ion (for blended
        // saturation troughs) against all lines touching `comp_fix` with exact nonlinear LSF.
        let nuis: Vec<usize> = free
            .iter()
            .copied()
            .filter(|&q| {
                if q == p_fix {
                    return false;
                }
                match flat_kinds[q] {
                    FlatParamKind::Velocity { comp }
                    | FlatParamKind::BTurb { comp }
                    | FlatParamKind::LogT { comp } => comp == comp_fix,
                    FlatParamKind::LogN { comp, ion_idx } => {
                        comp == comp_fix || ion_idx == sat_ion_idx
                    }
                }
            })
            .collect();
        let nn = nuis.len();

        // Collect sorted lines touching `comp_fix`
        let mut active_lines: Vec<usize> = Vec::new();
        for (l_idx, ion_opt) in line_ion_idx.iter().enumerate() {
            if let Some(ion_idx) = *ion_opt {
                if base_state[comp_fix].log_n[ion_idx].is_some() {
                    active_lines.push(l_idx);
                }
            }
        }
        if active_lines.is_empty() {
            continue;
        }
        let sub_pix: usize = active_lines.iter().map(|&l| work_lines[l].vel_kms.len()).sum();
        let mut sub_offsets = vec![0usize; active_lines.len()];
        let mut acc = 0usize;
        for (si, &l_idx) in active_lines.iter().enumerate() {
            sub_offsets[si] = acc;
            acc += work_lines[l_idx].vel_kms.len();
        }
        let max_model_pix = active_lines
            .iter()
            .map(|&l| work_lines[l].vel_model.len())
            .max()
            .unwrap_or(0);
        let max_data_pix = active_lines
            .iter()
            .map(|&l| work_lines[l].vel_kms.len())
            .max()
            .unwrap_or(0);

        // Background optical depth from components not varied on each active line:
        // for non-sat lines, all components except `comp_fix` are fixed;
        // for sat-ion lines, every component carrying `sat_ion_idx` can scale its cached tau.
        let bg_tau_non_sat: Vec<Vec<f64>> = active_lines
            .iter()
            .map(|&l_idx| {
                let tot = &opt_tau_total[l_idx];
                let own = &opt_tau_comp[l_idx * n_comps + comp_fix];
                tot.iter()
                    .zip(own.iter())
                    .map(|(&t, &o)| (t - o).max(0.0))
                    .collect()
            })
            .collect();

        // Baseline chi^2 on active_lines at optimum
        let mut opt_sub_chi2 = 0.0_f64;
        for &l_idx in &active_lines {
            let off = line_offsets[l_idx];
            let end = off + work_lines[l_idx].vel_kms.len();
            for &r in &opt_res[off..end] {
                opt_sub_chi2 += r * r;
            }
        }
        let _ = opt_chi2;

        let mut cur_tau_comp: Vec<Vec<f64>> = Vec::with_capacity(active_lines.len() * n_comps);
        for &l_idx in &active_lines {
            for c in 0..n_comps {
                cur_tau_comp.push(opt_tau_comp[l_idx * n_comps + c].clone());
            }
        }
        let mut cand_tau_comp = cur_tau_comp.clone();
        let mut cur_tau_tot: Vec<Vec<f64>> = active_lines
            .iter()
            .map(|&l| opt_tau_total[l].clone())
            .collect();
        let mut cand_tau_tot = cur_tau_tot.clone();
        let mut scratch_raw = vec![0.0_f64; max_model_pix];
        let mut scratch_conv = vec![0.0_f64; max_data_pix];
        let mut scratch_tau = vec![0.0_f64; max_model_pix];
        let mut cur_res = vec![0.0_f64; sub_pix];
        let mut cand_res = vec![0.0_f64; sub_pix];
        let mut jac = vec![0.0_f64; nn * sub_pix];
        let mut jtj = vec![0.0_f64; nn * nn];
        let mut jtr = vec![0.0_f64; nn];
        let mut a_buf = vec![0.0_f64; nn * nn];
        let mut piv = vec![0usize; nn];
        let mut delta = vec![0.0_f64; nn];
        let mut cur_state = base_state.clone();
        let mut cand_state = base_state.clone();
        let mut theta_work = vec![0.0_f64; n_params];
        let mut cand_theta = vec![0.0_f64; n_params];

        let eval_comp_lines = |state: &[FlatCompState],
                               tau_comp: &mut [Vec<f64>],
                               tau_tot: &mut [Vec<f64>],
                               raw_buf: &mut [f64],
                               conv_buf: &mut [f64],
                               res_out: &mut [f64]|
         -> f64 {
            let mut chi2 = 0.0_f64;
            for (si, &l_idx) in active_lines.iter().enumerate() {
                let line = &work_lines[l_idx];
                let n = line.vel_kms.len();
                let n_model = line.vel_model.len();
                let ion_idx = line_ion_idx[l_idx].unwrap();
                let tot = &mut tau_tot[si];
                if ion_idx == sat_ion_idx {
                    tot.fill(0.0);
                    for c_idx in 0..n_comps {
                        let tc = &mut tau_comp[si * n_comps + c_idx];
                        if let Some(log_n) = state[c_idx].log_n[sat_ion_idx] {
                            if c_idx == comp_fix {
                                let b_tot = total_b_kms(
                                    state[c_idx].log_t_k,
                                    state[c_idx].b_turb_kms,
                                    line.spec.atomic_mass_amu,
                                );
                                component_tau_profile_into(
                                    &line.vel_model,
                                    &line.spec,
                                    state[c_idx].v_kms,
                                    b_tot,
                                    log_n,
                                    tc,
                                );
                            } else {
                                // Only LogN changed for other components: scale opt_tau_comp directly
                                let opt_ln = base_state[c_idx].log_n[sat_ion_idx].unwrap_or(log_n);
                                let scale = 10.0_f64.powf(log_n - opt_ln);
                                let base_tc = &opt_tau_comp[l_idx * n_comps + c_idx];
                                for i in 0..n_model {
                                    tc[i] = (base_tc[i] * scale).max(0.0);
                                }
                            }
                            for i in 0..n_model {
                                tot[i] += tc[i];
                            }
                        } else {
                            tc.fill(0.0);
                        }
                    }
                } else {
                    let st = &state[comp_fix];
                    let log_n = st.log_n[ion_idx].unwrap();
                    let b_tot = total_b_kms(st.log_t_k, st.b_turb_kms, line.spec.atomic_mass_amu);
                    let tc = &mut tau_comp[si * n_comps + comp_fix];
                    component_tau_profile_into(
                        &line.vel_model,
                        &line.spec,
                        st.v_kms,
                        b_tot,
                        log_n,
                        tc,
                    );
                    let bg = &bg_tau_non_sat[si];
                    for i in 0..n_model {
                        tot[i] = bg[i] + tc[i];
                    }
                }
                let raw = &mut raw_buf[..n_model];
                for i in 0..n_model {
                    raw[i] = (-tot[i]).exp();
                }
                let conv = &mut conv_buf[..n];
                convolve_flux_into(raw, &line.kernel, conv);
                let off = sub_offsets[si];
                let inv_err = &inv_err_lines[l_idx];
                for i in 0..n {
                    let r = (line.obs_flux[i] - conv[i]) * inv_err[i];
                    res_out[off + i] = r;
                    chi2 += r * r;
                }
            }
            chi2
        };

        let mut eval_profile_chi2 = |val: f64, warm_theta: &[f64]| -> (f64, Vec<f64>) {
            theta_work.copy_from_slice(warm_theta);
            theta_work[p_fix] = val.clamp(bounds[p_fix].0, bounds[p_fix].1);
            apply_theta_to_flat_state(&mut cur_state, &theta_work, flat_kinds);
            let mut chi2 = eval_comp_lines(
                &cur_state,
                &mut cur_tau_comp,
                &mut cur_tau_tot,
                &mut scratch_raw,
                &mut scratch_conv,
                &mut cur_res,
            );
            if nn == 0 || !chi2.is_finite() {
                return (chi2, theta_work.clone());
            }
            let mut lambda = 1.0e-2_f64;
            for _ in 0..PROFILE_LM_ITERS {
                for (a, &q) in nuis.iter().enumerate() {
                    let h = steps[q];
                    let orig_val = theta_work[q];
                    let plus_val = (orig_val + h).clamp(bounds[q].0, bounds[q].1);
                    let dh = plus_val - orig_val;
                    let (pert_val, actual_h) = if dh.abs() > 1.0e-9 {
                        (plus_val, dh)
                    } else {
                        let minus_val = (orig_val - h).clamp(bounds[q].0, bounds[q].1);
                        (minus_val, minus_val - orig_val)
                    };
                    let jac_col = &mut jac[a * sub_pix..(a + 1) * sub_pix];
                    jac_col.fill(0.0);
                    if actual_h.abs() <= 1.0e-12 {
                        continue;
                    }
                    let inv_actual_h = -1.0 / actual_h;
                    let c_idx = match flat_kinds[q] {
                        FlatParamKind::Velocity { comp }
                        | FlatParamKind::BTurb { comp }
                        | FlatParamKind::LogT { comp }
                        | FlatParamKind::LogN { comp, .. } => comp,
                    };
                    let base_c = &cur_state[c_idx];
                    let is_log_n = matches!(flat_kinds[q], FlatParamKind::LogN { .. });
                    let target_ion = match flat_kinds[q] {
                        FlatParamKind::LogN { ion_idx, .. } => Some(ion_idx),
                        _ => None,
                    };
                    let log_n_scale = if is_log_n && orig_val > 8.0 && pert_val > 8.0 {
                        Some(10.0_f64.powf(pert_val - orig_val))
                    } else {
                        None
                    };
                    let v_kms = match flat_kinds[q] {
                        FlatParamKind::Velocity { .. } => pert_val,
                        _ => base_c.v_kms,
                    };
                    let b_turb_kms = match flat_kinds[q] {
                        FlatParamKind::BTurb { .. } => pert_val,
                        _ => base_c.b_turb_kms,
                    };
                    let log_t_k = match flat_kinds[q] {
                        FlatParamKind::LogT { .. } => pert_val,
                        _ => base_c.log_t_k,
                    };
                    for (si, &l_idx) in active_lines.iter().enumerate() {
                        let ion_idx = line_ion_idx[l_idx].unwrap();
                        if let Some(ti) = target_ion {
                            if ti != ion_idx {
                                continue;
                            }
                        }
                        let line = &work_lines[l_idx];
                        let n = line.vel_kms.len();
                        let n_model = line.vel_model.len();
                        let base_tot = &cur_tau_tot[si];
                        let old_tc = &cur_tau_comp[si * n_comps + c_idx];
                        let raw = &mut scratch_raw[..n_model];
                        let can_scale = if let Some(scale) = log_n_scale {
                            if pert_val >= orig_val || old_tc.iter().all(|&v| v < 1.0e6) {
                                for i in 0..n_model {
                                    let new_t = (old_tc[i] * scale).max(0.0);
                                    raw[i] = (-(base_tot[i] - old_tc[i] + new_t)).exp();
                                }
                                true
                            } else {
                                false
                            }
                        } else {
                            false
                        };
                        if !can_scale {
                            let log_n = if target_ion.is_some() {
                                pert_val
                            } else {
                                base_c.log_n[ion_idx].unwrap()
                            };
                            let b_tot =
                                total_b_kms(log_t_k, b_turb_kms, line.spec.atomic_mass_amu);
                            let new_tc = &mut scratch_tau[..n_model];
                            component_tau_profile_into(
                                &line.vel_model,
                                &line.spec,
                                v_kms,
                                b_tot,
                                log_n,
                                new_tc,
                            );
                            for i in 0..n_model {
                                raw[i] = (-(base_tot[i] - old_tc[i] + new_tc[i])).exp();
                            }
                        }
                        let conv = &mut scratch_conv[..n];
                        convolve_flux_into(raw, &line.kernel, conv);
                        let off = sub_offsets[si];
                        let inv_err = &inv_err_lines[l_idx];
                        for i in 0..n {
                            let r_pert = (line.obs_flux[i] - conv[i]) * inv_err[i];
                            jac_col[off + i] = (r_pert - cur_res[off + i]) * inv_actual_h;
                        }
                    }
                }
                for a in 0..nn {
                    let ja = &jac[a * sub_pix..(a + 1) * sub_pix];
                    let mut g = 0.0;
                    for (&jv, &rv) in ja.iter().zip(cur_res.iter()) {
                        g += jv * rv;
                    }
                    jtr[a] = g;
                    for b in a..nn {
                        let jb = &jac[b * sub_pix..(b + 1) * sub_pix];
                        let mut s = 0.0;
                        for (&va, &vb) in ja.iter().zip(jb.iter()) {
                            s += va * vb;
                        }
                        jtj[a * nn + b] = s;
                        jtj[b * nn + a] = s;
                    }
                }
                let mut accepted = false;
                for _ in 0..5 {
                    a_buf.copy_from_slice(&jtj);
                    for a in 0..nn {
                        let idx = a * nn + a;
                        a_buf[idx] += lambda * a_buf[idx].abs().max(1.0e-3);
                    }
                    if lu_factor_flat_in_place(&mut a_buf, nn, &mut piv)
                        && lu_solve_flat(&a_buf, &piv, &jtr, &mut delta, nn)
                    {
                        cand_theta.copy_from_slice(&theta_work);
                        for (a, &q) in nuis.iter().enumerate() {
                            let max_step = match flat_kinds[q] {
                                FlatParamKind::Velocity { .. } => 25.0,
                                FlatParamKind::BTurb { .. } => 12.0,
                                FlatParamKind::LogT { .. } => 0.65,
                                FlatParamKind::LogN { .. } => 0.65,
                            };
                            let d = delta[a].clamp(-max_step, max_step);
                            cand_theta[q] = (theta_work[q] + d).clamp(bounds[q].0, bounds[q].1);
                        }
                        apply_theta_to_flat_state(&mut cand_state, &cand_theta, flat_kinds);
                        let cand_chi2 = eval_comp_lines(
                            &cand_state,
                            &mut cand_tau_comp,
                            &mut cand_tau_tot,
                            &mut scratch_raw,
                            &mut scratch_conv,
                            &mut cand_res,
                        );
                        if cand_chi2.is_finite() && cand_chi2 < chi2 {
                            let rel = (chi2 - cand_chi2) / chi2.max(1.0);
                            theta_work.copy_from_slice(&cand_theta);
                            std::mem::swap(&mut cur_state, &mut cand_state);
                            std::mem::swap(&mut cur_tau_comp, &mut cand_tau_comp);
                            std::mem::swap(&mut cur_tau_tot, &mut cand_tau_tot);
                            std::mem::swap(&mut cur_res, &mut cand_res);
                            chi2 = cand_chi2;
                            lambda = (lambda * 0.35).max(1.0e-6);
                            accepted = true;
                            if rel < 1.0e-5 {
                                return (chi2, theta_work.clone());
                            }
                            break;
                        }
                    }
                    lambda = (lambda * 4.0).min(1.0e6);
                }
                if !accepted {
                    break;
                }
            }
            (chi2, theta_work.clone())
        };

        // Evaluate the 1D exact profile-likelihood curve on both sides of opt_theta[p_fix]
        // until Delta chi^2 / red_chi2 >= 12 (or bound reached), then integrate posterior moments.
        let base_step = errs[p_fix].clamp(0.06, 0.35);
        let mut pts: Vec<(f64, f64)> = Vec::with_capacity(20);
        pts.push((opt_theta[p_fix], opt_sub_chi2));

        for &dir in &[-1.0_f64, 1.0_f64] {
            let max_dist = if dir < 0.0 {
                (opt_theta[p_fix] - bounds[p_fix].0).max(0.0)
            } else {
                (bounds[p_fix].1 - opt_theta[p_fix]).max(0.0)
            };
            if max_dist <= 1.0e-6 {
                continue;
            }
            let mut warm = opt_theta.to_vec();
            let mut dist = base_step.min(max_dist);
            let mut step = base_step;
            for _ in 0..7 {
                let x = opt_theta[p_fix] + dir * dist;
                let (c2, next_warm) = eval_profile_chi2(x, &warm);
                if c2.is_finite() {
                    pts.push((x, c2));
                    warm = next_warm;
                }
                if (c2 - opt_sub_chi2) / red_chi2 >= 12.0 || dist >= max_dist - 1.0e-9 {
                    break;
                }
                step = (step * 1.75).min(0.75);
                dist = (dist + step).min(max_dist);
            }
        }
        pts.sort_by(|a, b| a.0.total_cmp(&b.0));

        if pts.len() >= 3 {
            let min_c2 = pts.iter().map(|&(_, c)| c).fold(f64::INFINITY, f64::min);
            let mut w_tot = 0.0_f64;
            let mut w_mean = 0.0_f64;
            let mut w_m2 = 0.0_f64;
            let ws: Vec<f64> = pts
                .iter()
                .map(|&(_, c)| (-0.5 * ((c - min_c2) / red_chi2).max(0.0)).exp())
                .collect();
            for i in 0..pts.len() - 1 {
                let dx = (pts[i + 1].0 - pts[i].0).max(0.0);
                if dx <= 0.0 {
                    continue;
                }
                let x0 = pts[i].0;
                let x1 = pts[i + 1].0;
                let w0 = ws[i];
                let w1 = ws[i + 1];
                w_tot += 0.5 * (w0 + w1) * dx;
                w_mean += 0.5 * (w0 * x0 + w1 * x1) * dx;
                w_m2 += 0.5 * (w0 * x0 * x0 + w1 * x1 * x1) * dx;
            }
            if w_tot > 1.0e-12 {
                let mean = w_mean / w_tot;
                let var = (w_m2 / w_tot - mean * mean).max(0.0);
                let skew_shift = opt_theta[p_fix] - mean;
                let sigma_prof = (var + skew_shift * skew_shift).sqrt();
                if sigma_prof.is_finite() && sigma_prof > errs[p_fix] {
                    errs[p_fix] = sigma_prof;
                }
            }
        }
    }
}

/// Classify absorber system from total H I column density (Wolfe+2005; Péroux+2003).
pub fn classify_hi_absorber(total_log_n_hi: Option<f64>) -> String {
    match total_log_n_hi {
        Some(n) if n >= 20.3 => "DLA (Damped Ly-alpha)".to_string(),
        Some(n) if n >= 19.0 => "sub-DLA (Super-LLS)".to_string(),
        Some(n) if n >= 17.2 => "LLS (Lyman Limit System)".to_string(),
        Some(n) if n >= 15.0 => "pLLS / CGM Absorber".to_string(),
        Some(_) => "Ly-alpha Forest / Diffuse CGM".to_string(),
        None => "Metal-Line CGM Absorber".to_string(),
    }
}

/// Pick the transition for `Delta v_90`, independent of `line_tags` order.
///
/// Prochaska & Wolfe (1997, ApJ 487, 73; Sect. 2.2) use one unblended low-ion transition whose
/// strongest feature satisfies 0.1 <= I(v_pk)/I_c <= 0.6 (the 0.6 bound is tied to SNR ~ 30).
/// Ranking: metals before H I (H I only when no metal line is fitted), then inside that window
/// first, then low ions (neutral or singly ionised metals) before high ions, then the smallest
/// distance of F_min from the window, then the strongest line, then the tag. F_min is taken from the convolved model. Returns the index
/// and whether the PW97 rule is met (a low-ion line inside the window).
fn select_delta_v90_line(lines: &[VoigtfitLineResult]) -> Option<(usize, bool)> {
    let key = |l: &VoigtfitLineResult| {
        let f_min = l.model_flux.iter().copied().fold(f64::INFINITY, f64::min);
        let dist = (0.1 - f_min).max(0.0) + (f_min - 0.6).max(0.0);
        let metal = l.ion != "HI";
        // Ion stage = trailing roman numeral after the element symbol (FeII -> II, CIV -> IV).
        let elem_len = match l.ion.chars().nth(1) {
            Some(c) if c.is_ascii_lowercase() => 2,
            _ => 1,
        };
        let low = metal && matches!(l.ion.get(elem_len..), Some("I" | "II"));
        (!metal, dist > 0.0, !low, dist, f_min, l.line_tag.clone())
    };
    let (i, k) = lines
        .iter()
        .enumerate()
        .map(|(i, l)| (i, key(l)))
        .min_by(|a, b| a.1.partial_cmp(&b.1).unwrap_or(std::cmp::Ordering::Equal))?;
    Some((i, !k.1 && !k.2))
}

/// Compute velocity width `Delta v_90` containing 90% of integrated apparent optical depth
/// (Prochaska & Wolfe 1997, Eq. 11: 5% of tau_tot trimmed from each edge) for a transition.
fn compute_delta_v90(vel_kms: &[f64], model_flux: &[f64]) -> f64 {
    if vel_kms.len() < 3 {
        return 0.0;
    }
    let mut cdf = Vec::with_capacity(vel_kms.len());
    let mut total = 0.0_f64;
    for i in 0..vel_kms.len() {
        let dv = if i + 1 < vel_kms.len() {
            (vel_kms[i + 1] - vel_kms[i]).abs()
        } else {
            (vel_kms[i] - vel_kms[i - 1]).abs()
        };
        let tau = -(model_flux[i].clamp(1.0e-4, 1.0)).ln();
        total += tau * dv;
        cdf.push(total);
    }
    if total <= 1.0e-8 {
        return 0.0;
    }
    let t05 = 0.05 * total;
    let t95 = 0.95 * total;
    let i05 = cdf.partition_point(|&c| c < t05).min(vel_kms.len() - 1);
    let i95 = cdf.partition_point(|&c| c < t95).min(vel_kms.len() - 1);
    (vel_kms[i95] - vel_kms[i05]).abs()
}

/// Format publication-ready LaTeX table of fitted VoigtFit components.
pub fn format_voigtfit_latex_table(
    z_sys: f64,
    components: &[VoigtfitComponentResult],
    summary: &VoigtfitFitSummary,
) -> String {
    let mut out = String::new();
    out.push_str("% VoigtFit Multi-Component Absorber Table (HaloSight Native Rust Engine)\n");
    out.push_str("\\begin{table*}\n");
    out.push_str("\\centering\n");
    out.push_str(&format!(
        "\\caption{{VoigtFit multi-component tied-kinematics fit at $z_{{\\rm sys}} = {z_sys:.5}$ ({}; $\\chi^2_\\nu = {:.3}$, $\\mathrm{{dof}} = {}$).}}\n",
        summary.absorber_class, summary.reduced_chi2, summary.dof
    ));
    out.push_str("\\begin{tabular}{ccccccc}\n");
    out.push_str("\\hline\\hline\n");
    out.push_str("Comp & $v\\,(\\mathrm{km\\,s^{-1}})$ & $z$ & $\\log(T/\\mathrm{K})$ & $b_{\\rm turb}\\,(\\mathrm{km\\,s^{-1}})$ & Ion & $\\log(N/\\mathrm{cm^{-2}})$ \\\\\n");
    out.push_str("\\hline\n");
    // A parameter on its fit bound has no error bar: print the bound value with a dagger.
    let mut any_bound = false;
    let mut any_fixed = false;
    let mut cell = |c: &VoigtfitComponentResult, name: &str, sign: bool, val: f64, err: f64| {
        let v = if sign {
            format!("{val:+.2}")
        } else {
            format!("{val:.2}")
        };
        if c.at_bound.iter().any(|b| b == name) {
            any_bound = true;
            format!("${v}^{{\\dagger}}$")
        } else {
            format!("${v} \\pm {err:.2}$")
        }
    };
    for c in components {
        for (k, ion) in c.ions.iter().enumerate() {
            let n_cell = cell(
                c,
                &format!("log_n_{}", ion.ion),
                false,
                ion.log_n,
                ion.log_n_err,
            );
            if k == 0 {
                let v_cell = cell(c, "v_kms", true, c.v_kms, c.v_err_kms);
                let t_cell = if c.log_t_fixed {
                    any_fixed = true;
                    format!("${:.2}^{{\\ddagger}}$", c.log_t_k)
                } else {
                    cell(c, "log_t_k", false, c.log_t_k, c.log_t_err_k)
                };
                let b_cell = cell(c, "b_turb_kms", false, c.b_turb_kms, c.b_turb_err_kms);
                out.push_str(&format!(
                    "{} & {v_cell} & ${:.6}$ & {t_cell} & {b_cell} & {} & {n_cell} \\\\\n",
                    c.index + 1,
                    c.z_comp,
                    ion.ion,
                ));
            } else {
                out.push_str(&format!(" & & & & & {} & {n_cell} \\\\\n", ion.ion));
            }
        }
    }
    out.push_str("\\hline\n");
    out.push_str("\\end{tabular}\n");
    if any_bound {
        out.push_str("\\par\\smallskip $^{\\dagger}$ At the fit bound: a limit set by the bound, not a measurement.\n");
    }
    if any_fixed {
        out.push_str("\\par\\smallskip $^{\\ddagger}$ Held fixed, not fitted.\n");
    }
    out.push_str("\\end{table*}\n");
    out
}

/// Format machine-readable CSV parameter table.
pub fn format_voigtfit_csv_table(components: &[VoigtfitComponentResult]) -> String {
    let mut out = String::from(
        "component,v_kms,v_err_kms,z_comp,log_t_k,log_t_err_k,b_turb_kms,b_turb_err_kms,ion,b_thermal_kms,b_total_kms,thermal_fraction,log_n,log_n_err,at_bound,log_t_fixed\n",
    );
    for c in components {
        for ion in &c.ions {
            out.push_str(&format!(
                "{},{:.4},{:.4},{:.7},{:.4},{:.4},{:.4},{:.4},{},{:.4},{:.4},{:.4},{:.4},{:.4},{},{}\n",
                c.index + 1,
                c.v_kms,
                c.v_err_kms,
                c.z_comp,
                c.log_t_k,
                c.log_t_err_k,
                c.b_turb_kms,
                c.b_turb_err_kms,
                ion.ion,
                ion.b_thermal_kms,
                ion.b_total_kms,
                ion.thermal_fraction,
                ion.log_n,
                ion.log_n_err,
                c.at_bound.join(";"),
                c.log_t_fixed,
            ));
        }
    }
    out
}

/// Thermal broadening constant `2 k_B / m_u` in `(km/s)^2 / K` for `VoigtFit` `tie_b` expressions.
const TWO_KB_OVER_AMU_KMS2_PER_K: f64 = (2.0 * K_B_ERG_K / AMU_G) / (CM_PER_KM * CM_PER_KM);

/// Shared `VoigtFit` Python script preamble used by both `voigtfit_toolkit` and `vpfit_toolkit`.
pub(crate) fn write_voigtfit_script_header(
    out: &mut String,
    docstring: &str,
    z_sys: f64,
    resolving_power: f64,
    dataset_name: &str,
) {
    out.push_str("#!/usr/bin/env python3\n");
    out.push_str(&format!("\"\"\"{docstring}\"\"\"\n\n"));
    out.push_str("import numpy as np\n");
    out.push_str("import VoigtFit\n\n");
    out.push_str(&format!("c_kms = {C_KMS}\n"));
    out.push_str(&format!("z_sys = {z_sys:.6}\n"));
    out.push_str(&format!("resolving_power = {resolving_power:.1}\n"));
    out.push_str(&format!(
        "res_kms = {:.3}  # c / R for R = {:.0}\n",
        C_KMS / resolving_power,
        resolving_power
    ));
    out.push_str("dataset = VoigtFit.DataSet(z_sys)\n");
    out.push_str(&format!("dataset.set_name('{dataset_name}')\n\n"));
}

/// Format an `lmfit` expression tying an ion's Doppler `b` to component `comp_idx`'s
/// `(b_turb_c, logT_c)` static variables via `b^2 = b_turb^2 + (2 k_B / m_ion) * 10**logT`.
pub(crate) fn voigtfit_thermal_b_expr(comp_idx: usize, atomic_mass_amu: f64) -> String {
    let mass = atomic_mass_amu.max(1.0);
    format!(
        "sqrt(b_turb_{comp_idx}**2 + {:.9} * 10**logT_{comp_idx} / {mass:.4})",
        TWO_KB_OVER_AMU_KMS2_PER_K
    )
}

/// Format canonical `jkrogager/VoigtFit` Python script for local full-covariance reproduction.
///
/// The script carries the spectra the native fit used (one `add_data` chunk per line, mapped to
/// wavelength as `lambda_rest (1 + z_sys)(1 + v/c)`, the convention of VoigtFit's
/// `add_component_velocity`) and registers each line with its actual half-window, so a damped
/// H I line keeps its widened wing window. Lines convolved with the tabulated COS LSF ship their
/// native kernel as an HST-format LSF file (VoigtFit applies such kernels per data pixel, with
/// the same correlation orientation as the native fit). Flux and error are written to 1e-6.
/// Each line's rest wavelength, f and gamma are set to the native values after `add_line`.
/// Component velocities are tied via `tie_z` and Doppler `b` values are tied across ions via
/// `dataset.static_variables` (`b_turb_c`, `logT_c`) + `tie_b`.
/// shortcut: if two line windows overlap in observed wavelength, VoigtFit models every
/// registered line in the shared region while the native fit models only each window's own
/// transition; the presets do not overlap, merge such chunks if custom line sets need it.
fn format_voigtfit_python_script(
    req: &VoigtfitToolkitRequest,
    lines: &[LineWorkData],
    components: &[VoigtfitComponentResult],
) -> String {
    // Eight values per row keeps the export readable in the modal and in an editor.
    let join = |xs: &[f64], prec: usize| -> String {
        xs.chunks(8)
            .map(|row| {
                row.iter()
                    .map(|x| format!("{x:.prec$}"))
                    .collect::<Vec<_>>()
                    .join(", ")
            })
            .collect::<Vec<_>>()
            .join(",\n      ")
    };
    let mut out = String::new();
    let doc = format!(
        "HaloSight VoigtFit export (preset: {}, z_sys = {:.5}).",
        req.preset_id, req.z_sys
    );
    write_voigtfit_script_header(
        &mut out,
        &doc,
        req.z_sys,
        req.resolving_power,
        "halosight_voigtfit",
    );
    out.push_str("# Spectra fitted natively, one chunk per line:\n");
    out.push_str(
        "# (tag, rest wavelength [A], f, gamma [1/s], velspan [km/s], velocity [km/s], flux, 1-sigma error)\n",
    );
    out.push_str("chunks = [\n");
    for l in lines {
        let velspan = l.vel_kms.iter().fold(0.0_f64, |m, v| m.max(v.abs()));
        out.push_str(&format!(
            "    ('{}', {}, {:e}, {:e}, {:.1},\n     [{}],\n     [{}],\n     [{}]),\n",
            l.spec.line_tag,
            l.spec.lambda_rest_a,
            l.spec.f_osc,
            l.spec.gamma_s,
            velspan.ceil(),
            join(&l.vel_kms, 4),
            join(&l.obs_flux, 6),
            join(&l.err_flux, 6)
        ));
    }
    out.push_str("]\n");
    out.push_str(
        "# Native COS LSF kernels on each chunk's pixel grid (HST table format for VoigtFit):\n",
    );
    out.push_str("kernels = {\n");
    for l in lines.iter().filter(|l| l.used_cos_lsf) {
        out.push_str(&format!(
            "    '{}': [{}],\n",
            l.spec.line_tag,
            join(&l.kernel, 10)
        ));
    }
    out.push_str("}\n\n");
    out.push_str("for tag, lam0, fosc, gam, velspan, v, f, e in chunks:\n");
    out.push_str("    wl = lam0 * (1.0 + z_sys) * (1.0 + np.asarray(v) / c_kms)\n");
    out.push_str("    res = res_kms\n");
    out.push_str("    if tag in kernels:\n");
    out.push_str("        k = np.asarray(kernels[tag])\n");
    out.push_str("        res = 'lsf_%s.txt' % tag\n");
    out.push_str(
        "        np.savetxt(res, np.vstack([[wl.min() - 1.0, wl.max() + 1.0], np.column_stack([k, k])]))\n",
    );
    out.push_str(
        "    dataset.add_data(wl, np.asarray(f), res, err=np.asarray(e), normalized=True)\n",
    );
    out.push_str("    dataset.add_line(tag, velspan=velspan)\n");
    // VoigtFit's own line list differs (C IV 1548.187 vs 1548.2040 A moves components by 3.3 km/s,
    // Zn II 2026 f = 0.63 vs 0.501), so the script runs on the shared Morton (2003) atomic data.
    out.push_str("    line = dataset.lines[tag]\n");
    out.push_str("    line.l0, line.f, line.gam = lam0, fosc, gam\n");
    out.push_str("\n# Add multi-component tied-kinematics structure (tied v and thermal+turbulent b):\n");
    // VoigtFit numbers components per ion (z0_FeII, z1_FeII, ...), in the order they are added.
    let mut per_ion_count: BTreeMap<&str, usize> = BTreeMap::new();
    for c in components {
        if c.tie_kinematics && !c.ions.is_empty() {
            let vary_t = if c.log_t_fixed { "False" } else { "True" };
            out.push_str(&format!(
                "dataset.static_variables.add('b_turb_{}', value={:.4}, min=0.5, max=150.0, vary=True)\n",
                c.index, c.b_turb_kms
            ));
            out.push_str(&format!(
                "dataset.static_variables.add('logT_{}', value={:.4}, min=2.0, max=7.0, vary={vary_t})\n",
                c.index, c.log_t_k
            ));
        }
        let mut anchor: Option<(&str, usize)> = None;
        for ion in &c.ions {
            let slot = per_ion_count.entry(ion.ion.as_str()).or_insert(0);
            let ion_idx = *slot;
            *slot += 1;
            let tie_z = match anchor {
                Some((a_ion, a_idx)) if c.tie_kinematics => format!(", tie_z='z{a_idx}_{a_ion}'"),
                _ => {
                    anchor = Some((ion.ion.as_str(), ion_idx));
                    String::new()
                }
            };
            let tie_b = if c.tie_kinematics {
                format!(
                    ", tie_b='{}'",
                    voigtfit_thermal_b_expr(c.index, ion.atomic_mass_amu)
                )
            } else {
                String::new()
            };
            out.push_str(&format!(
                "dataset.add_component_velocity('{}', {:.4}, {:.4}, {:.4}{}{})  # logT={:.2}, b_turb={:.2}\n",
                ion.ion, c.v_kms, ion.b_total_kms, ion.log_n, tie_z, tie_b, c.log_t_k, c.b_turb_kms
            ));
        }
    }
    out.push_str("\n# Prepare dataset and execute Levenberg-Marquardt minimization:\n");
    out.push_str("dataset.prepare_dataset(norm=False, mask=False)\n");
    out.push_str("popt, chi2 = dataset.fit(verbose=True)\n");
    out.push_str("dataset.print_total()\n");
    out.push_str("dataset.plot_fit(filename='voigtfit_bestfit.pdf')\n");
    out
}

/// Canonical BibTeX citation for VoigtFit (Krogager 2018).
pub fn voigtfit_bibtex() -> String {
    r#"@article{Krogager2018VoigtFit,
  author        = {{Krogager}, Jens-Kristian},
  title         = {{VoigtFit: A Python package for Voigt profile fitting}},
  journal       = {arXiv e-prints},
  year          = {2018},
  eprint        = {1803.01187},
  archivePrefix = {arXiv},
  primaryClass  = {astro-ph.IM},
  url           = {https://github.com/jkrogager/VoigtFit}
}"#
    .to_string()
}

/// Interpreters the status probe tries, in order: the configured `CGS_PYTHON` (as the other
/// toolkits honour it), then `python3` and `python` on PATH.
#[cfg(test)]
fn voigtfit_probe_interpreters(cgs_python: Option<String>) -> Vec<String> {
    cgs_python
        .map(|p| p.trim().to_string())
        .filter(|p| !p.is_empty())
        .into_iter()
        .chain(["python3".to_string(), "python".to_string()])
        .collect()
}

/// Safe, cached, bounded-timeout probe for optional local Python `VoigtFit` package using an
/// optional preferred Python interpreter (e.g. managed `cgm` uv env), `CGS_PYTHON`,
/// `CGS_PYTHON_ENV`, `VIRTUAL_ENV`, `CONDA_PREFIX`, or `PATH`.
/// Never leaks raw host filesystem paths.
pub fn detect_local_voigtfit_bridge_with_python(
    preferred_python: Option<&str>,
) -> VoigtfitBridgeStatus {
    let cache_key = crate::subprocess_probe::python_env_cache_key(preferred_python);
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ref cached_key, ts, ref cached)) = *guard {
            if *cached_key == cache_key && ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let mut python_version: Option<String> = None;
    for (py, isolate) in crate::subprocess_probe::resolve_python_candidates(preferred_python) {
        let mut cmd = Command::new(py);
        crate::subprocess_probe::apply_isolated_python_env(&mut cmd, isolate);
        cmd.args([
            "-c",
            "import VoigtFit; print(getattr(VoigtFit, '__version__', 'installed'))",
        ]);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                let ver = String::from_utf8_lossy(&output.stdout).trim().to_string();
                if !ver.is_empty() && ver.len() <= 48 && !ver.contains('/') && !ver.contains('\\') {
                    python_version = Some(ver);
                } else {
                    python_version = Some("installed".to_string());
                }
                break;
            }
        }
    }

    let python_available = python_version.is_some();
    let status = VoigtfitBridgeStatus {
        toolkit: "voigtfit".to_string(),
        native_engine: "HaloSight Rust Faddeeva Voigt + LM Fitter".to_string(),
        native_available: true,
        python_voigtfit_available: python_available,
        python_voigtfit_version: python_version,
        install_command: "pip install VoigtFit".to_string(),
        // The run endpoint always uses the native engine; a detected Python VoigtFit is only
        // a target for the exported run_voigtfit.py.
        recommended_mode: "native_rust_engine".to_string(),
        workflow_note: if python_available {
            "Fits run in the native Rust engine. Python VoigtFit is installed locally: run the exported run_voigtfit.py with it to cross-check.".to_string()
        } else {
            "Fits run in the native Rust engine. Install Python VoigtFit to run the exported run_voigtfit.py.".to_string()
        },
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((cache_key, Instant::now(), status.clone()));
    }
    status
}

/// Safe, cached, bounded-timeout probe for optional local Python `VoigtFit` package.
/// Never leaks raw host filesystem paths.
pub fn detect_local_voigtfit_bridge() -> VoigtfitBridgeStatus {
    detect_local_voigtfit_bridge_with_python(None)
}

/// Run the VoigtFit synthesizer + Levenberg-Marquardt fitter.
/// Residuals, chi^2 and equivalent width of a line from its model curve.
fn measure_line(l: &mut VoigtfitLineResult) {
    let n = l.vel_kms.len();
    l.residuals_sigma = (0..n).map(|i| (l.obs_flux[i] - l.model_flux[i]) / l.err_flux[i]).collect();
    l.chi2 = l.residuals_sigma.iter().map(|r| r * r).sum();
    l.reduced_chi2 = l.chi2 / (n.max(1) as f64);
    l.rms_residual_sigma = l.reduced_chi2.sqrt();
    // Rest-frame equivalent width W_r [mA] = 1000 * lambda_rest * integral((1 - F) dv / c)
    l.ew_rest_ma = (0..n)
        .map(|i| {
            let dv = if i + 1 < n { l.vel_kms[i + 1] - l.vel_kms[i] } else { l.vel_kms[i] - l.vel_kms[i - 1] };
            (1.0 - l.model_flux[i]).max(0.0) * (dv.abs() / C_KMS) * l.lambda_rest_a * 1_000.0
        })
        .sum();
}

/// Fit the spectra of `res` with VoigtFit and show its fit: parameters, errors, model curves and statistics.
/// The built-in fit stays beside it in `upstream_comparison`.
pub fn show_voigtfit(res: &mut VoigtfitToolkitResult, preferred_python: Option<&str>) -> Result<(), String> {
    let (comparison, fit) = fit_with_voigtfit(res, preferred_python)?;
    let par = |name: &str| -> Option<(f64, f64)> {
        let p = fit["pars"].get(name)?;
        Some((p["value"].as_f64()?, p["stderr"].as_f64().unwrap_or(0.0)))
    };
    for c in &mut res.components {
        let rows: Vec<&VoigtfitUpstreamIonComparison> = comparison.rows.iter().filter(|r| r.component_index == c.index).collect();
        if let Some((b, err)) = par(&format!("b_turb_{}", c.index)) {
            (c.b_turb_kms, c.b_turb_err_kms) = (b, err);
        }
        if let Some((t, err)) = par(&format!("logT_{}", c.index)) {
            (c.log_t_k, c.log_t_err_k) = (t, err);
        }
        if let Some(first) = rows.first() {
            c.v_kms = first.upstream_v_kms;
            c.v_err_kms = first.upstream_v_err_kms;
            c.z_comp = first.upstream_z;
        }
        for (ion, row) in c.ions.iter_mut().zip(rows) {
            (ion.log_n, ion.log_n_err, ion.b_total_kms) = (row.upstream_log_n, row.upstream_log_n_err, row.upstream_b_total_kms);
            ion.b_thermal_kms = thermal_b_kms(c.log_t_k, ion.atomic_mass_amu);
            ion.b_turb_kms = c.b_turb_kms;
            ion.thermal_fraction = (ion.b_thermal_kms / ion.b_total_kms).powi(2).clamp(0.0, 1.0);
        }
        c.at_bound.clear();
    }
    for l in &mut res.lines {
        let curves = &fit["lines"][l.line_tag.as_str()];
        let curve = |v: &serde_json::Value| -> Option<Vec<f64>> { serde_json::from_value::<Vec<f64>>(v.clone()).ok().filter(|c| c.len() == l.vel_kms.len()) };
        let model = curve(&curves["model"]).ok_or_else(|| format!("VoigtFit returned no model curve for {}", l.line_tag))?;
        let mut own = curves["components"].as_array().into_iter().flatten().map(curve).collect::<Option<Vec<_>>>().unwrap_or_default().into_iter();
        l.component_fluxes = res
            .components
            .iter()
            .map(|c| if c.ions.iter().any(|i| i.ion == l.ion) { own.next() } else { Some(vec![1.0; model.len()]) })
            .collect::<Option<Vec<_>>>()
            .ok_or_else(|| format!("VoigtFit returned too few component curves for {}", l.line_tag))?;
        l.model_flux = model;
        l.peak_tau = curves["peak_tau"].as_f64().unwrap_or(l.peak_tau);
        measure_line(l);
    }
    let s = &mut res.summary;
    let n_pixels = fit["n_pixels"].as_u64().unwrap_or(0) as usize;
    s.converged = fit["success"].as_bool().unwrap_or(false);
    s.termination = if s.converged { "converged" } else { "not_converged" }.to_string();
    s.iterations = fit["nfev"].as_u64().unwrap_or(0) as usize;
    (s.n_pixels_total, s.dof) = (n_pixels, comparison.upstream_dof);
    s.n_free_params = n_pixels.saturating_sub(s.dof);
    (s.chi2, s.reduced_chi2) = (comparison.upstream_chi2, comparison.upstream_reduced_chi2);
    s.rms_residual_sigma = (s.chi2 / n_pixels.max(1) as f64).sqrt();
    s.aic = s.chi2 + 2.0 * s.n_free_params as f64;
    s.bic = s.chi2 + s.n_free_params as f64 * (n_pixels.max(1) as f64).ln();
    s.total_log_n_by_ion = comparison.upstream_total_log_n_by_ion.clone();
    s.absorber_class = classify_hi_absorber(s.total_log_n_by_ion.get("HI").copied());
    if let Some((i, pw97)) = select_delta_v90_line(&res.lines) {
        let l = &res.lines[i];
        (s.delta_v90_kms, s.delta_v90_line, s.delta_v90_pw97) = (compute_delta_v90(&l.vel_kms, &l.model_flux), l.line_tag.clone(), pw97);
    }
    res.latex_table = format_voigtfit_latex_table(res.z_sys, &res.components, &res.summary)
        .replace("HaloSight Native Rust Engine", &format!("VoigtFit {}", comparison.python_voigtfit_version));
    res.csv_table = format_voigtfit_csv_table(&res.components);
    res.engine = format!("upstream_voigtfit ({})", comparison.python_voigtfit_version);
    res.upstream_comparison = Some(comparison);
    Ok(())
}

pub fn run_voigtfit_toolkit(req: &VoigtfitToolkitRequest) -> Result<VoigtfitToolkitResult, String> {
    let line_specs = validate_voigtfit_request(req)?;

    // Determine ordered active ions represented in line_specs
    let mut active_ions = Vec::new();
    let mut seen_ions = BTreeSet::new();
    for l in &line_specs {
        if seen_ions.insert(l.ion.clone()) {
            active_ions.push(l.ion.clone());
        }
    }

    // Build velocity grids, LSF kernels, and observed spectra (either user-supplied or seeded mock)
    let mut rng = SplitMix64::new(req.seed ^ 0x564F_4947_5446_4954);
    let mut work_lines = Vec::with_capacity(line_specs.len());

    let obs_map: BTreeMap<String, &VoigtfitObservedLine> = req
        .observed_lines
        .iter()
        .map(|o| (o.line_tag.to_ascii_lowercase(), o))
        .collect();

    // Check max H I column density to automatically widen damping-wing window for DLA Ly-alpha
    let max_hi_log_n = req
        .components
        .iter()
        .filter_map(|c| c.log_n_by_ion.get("HI").copied())
        .fold(0.0_f64, f64::max);

    for spec in &line_specs {
        if let Some(obs) = obs_map.get(&spec.line_tag.to_ascii_lowercase()) {
            let dv = if obs.vel_kms.len() >= 2 {
                (obs.vel_kms[obs.vel_kms.len() - 1] - obs.vel_kms[0]).abs()
                    / ((obs.vel_kms.len() - 1) as f64)
            } else {
                2.0
            };
            let lambda_obs_a = spec.lambda_rest_a * (1.0 + req.z_sys);
            let (kernel, used_cos_lsf) =
                build_lsf_kernel(lambda_obs_a, dv, req.resolving_power, req.lsf_mode)?;
            let vel_model = padded_model_grid(&obs.vel_kms, dv, (kernel.len() - 1) / 2);
            work_lines.push(LineWorkData {
                spec: spec.clone(),
                vel_kms: obs.vel_kms.clone(),
                vel_model,
                obs_flux: obs.flux.clone(),
                err_flux: obs.err.clone(),
                kernel,
                used_cos_lsf,
            });
        } else {
            let half_v = if spec.ion == "HI" && max_hi_log_n >= 19.0 {
                let wing_half = if max_hi_log_n >= 20.3 {
                    3_500.0
                } else {
                    1_400.0
                };
                req.v_half_kms.max(wing_half)
            } else {
                req.v_half_kms
            };
            // A widened H I window keeps the metal-line pixel size (up to MAX_HI_MOCK_PIXELS)
            // so the damped core and the LSF stay sampled.
            let dv_req = (2.0 * req.v_half_kms) / ((req.n_pixels - 1) as f64);
            let n = if half_v > req.v_half_kms {
                (((2.0 * half_v) / dv_req).ceil() as usize + 1).min(MAX_HI_MOCK_PIXELS)
            } else {
                req.n_pixels
            };
            let dv = (2.0 * half_v) / ((n - 1) as f64);
            let vel_kms: Vec<f64> = (0..n).map(|i| -half_v + (i as f64) * dv).collect();
            let lambda_obs_a = spec.lambda_rest_a * (1.0 + req.z_sys);
            let (kernel, used_cos_lsf) =
                build_lsf_kernel(lambda_obs_a, dv, req.resolving_power, req.lsf_mode)?;
            let vel_model = padded_model_grid(&vel_kms, dv, (kernel.len() - 1) / 2);

            let truth_flux = evaluate_line_model(&vel_model, spec, &req.components, &kernel);
            let sigma = 1.0 / req.snr;
            let mut obs_flux = Vec::with_capacity(n);
            let mut err_flux = Vec::with_capacity(n);
            for &f in &truth_flux {
                // Box-Muller Gaussian photon noise
                let u1 = rng.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
                let u2 = rng.next_f64();
                let z = (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos();
                // Unclipped: clipping at low S/N would make err = 1/snr overstate the scatter.
                let noisy = f + sigma * z;
                obs_flux.push(noisy);
                err_flux.push(sigma);
            }
            work_lines.push(LineWorkData {
                spec: spec.clone(),
                vel_kms,
                vel_model,
                obs_flux,
                err_flux,
                kernel,
                used_cos_lsf,
            });
        }
    }

    // Only fit temperature when multiple distinct atomic masses are present
    let distinct_masses: BTreeSet<u64> = line_specs
        .iter()
        .map(|l| (l.atomic_mass_amu * 100.0).round() as u64)
        .collect();
    let effective_fit_t = req.fit_temperature && distinct_masses.len() >= 2;

    // If running LM on synthetic data, perturb initial guess slightly so LM genuinely optimizes
    let mut start_components = req.components.clone();
    if req.run_lm_fit && req.observed_lines.is_empty() && req.max_iter > 0 {
        for comp in &mut start_components {
            comp.v_kms = (comp.v_kms + (rng.next_f64() - 0.5) * 4.0).clamp(-5_000.0, 5_000.0);
            comp.b_turb_kms = (comp.b_turb_kms * (0.94 + 0.12 * rng.next_f64())).clamp(0.5, 150.0);
            for log_n in comp.log_n_by_ion.values_mut() {
                *log_n = (*log_n + (rng.next_f64() - 0.5) * 0.12).clamp(8.0, 23.5);
            }
        }
    }

    let lm = if req.run_lm_fit {
        run_lm_optimizer(
            &work_lines,
            &start_components,
            &active_ions,
            effective_fit_t,
            req.max_iter,
        )
    } else {
        LmOutcome {
            components: req.components.clone(),
            errs: Vec::new(),
            kinds: Vec::new(),
            at_bound: Vec::new(),
            termination: "not_run",
            iters: 0,
        }
    };
    let LmOutcome {
        components: fitted_comps,
        errs: param_errs,
        kinds: param_kinds,
        at_bound: param_at_bound,
        termination,
        iters: iterations,
    } = lm;
    let converged = termination == "converged";

    // Map parameter errors back to component fields
    let mut v_errs = vec![0.0_f64; fitted_comps.len()];
    let mut b_errs = vec![0.0_f64; fitted_comps.len()];
    let mut t_errs = vec![0.0_f64; fitted_comps.len()];
    let mut n_errs: Vec<BTreeMap<String, f64>> = vec![BTreeMap::new(); fitted_comps.len()];
    let mut bound_names: Vec<Vec<String>> = vec![Vec::new(); fitted_comps.len()];
    for ((kind, &err), &at_bound) in param_kinds
        .iter()
        .zip(param_errs.iter())
        .zip(param_at_bound.iter())
    {
        if at_bound {
            let (comp, name) = match kind {
                FitParamKind::Velocity { comp } => (*comp, "v_kms".to_string()),
                FitParamKind::BTurb { comp } => (*comp, "b_turb_kms".to_string()),
                FitParamKind::LogT { comp } => (*comp, "log_t_k".to_string()),
                FitParamKind::LogN { comp, ion } => (*comp, format!("log_n_{ion}")),
            };
            bound_names[comp].push(name);
        }
        match kind {
            FitParamKind::Velocity { comp } => v_errs[*comp] = err,
            FitParamKind::BTurb { comp } => b_errs[*comp] = err,
            FitParamKind::LogT { comp } => t_errs[*comp] = err,
            FitParamKind::LogN { comp, ion } => {
                n_errs[*comp].insert(ion.clone(), err);
            }
        }
    }

    // Build atomic mass lookup by ion
    let mut ion_mass_map: BTreeMap<String, f64> = BTreeMap::new();
    for l in &line_specs {
        ion_mass_map.insert(l.ion.clone(), l.atomic_mass_amu);
    }

    // Assemble component results and total column densities
    let mut total_n_linear: BTreeMap<String, f64> = BTreeMap::new();
    let mut comp_results = Vec::with_capacity(fitted_comps.len());
    for (idx, comp) in fitted_comps.iter().enumerate() {
        let beta = (comp.v_kms / C_KMS).clamp(-0.99, 0.99);
        let z_comp = (1.0 + req.z_sys) * ((1.0 + beta) / (1.0 - beta)).sqrt() - 1.0;
        let mut ion_results = Vec::new();
        for ion in &active_ions {
            if let Some(&log_n) = comp.log_n_by_ion.get(ion) {
                let mass = *ion_mass_map.get(ion).unwrap_or(&12.0);
                let b_th = thermal_b_kms(comp.log_t_k, mass);
                let b_tot = total_b_kms(comp.log_t_k, comp.b_turb_kms, mass);
                let thermal_fraction = ((b_th * b_th) / (b_tot * b_tot)).clamp(0.0, 1.0);
                *total_n_linear.entry(ion.clone()).or_insert(0.0) += 10.0_f64.powf(log_n);
                ion_results.push(VoigtfitIonComponentResult {
                    ion: ion.clone(),
                    atomic_mass_amu: mass,
                    log_n,
                    log_n_err: *n_errs[idx].get(ion).unwrap_or(&0.0),
                    b_thermal_kms: b_th,
                    b_turb_kms: comp.b_turb_kms,
                    b_total_kms: b_tot,
                    thermal_fraction,
                });
            }
        }
        comp_results.push(VoigtfitComponentResult {
            index: idx,
            v_kms: comp.v_kms,
            v_err_kms: v_errs[idx],
            z_comp,
            log_t_k: comp.log_t_k,
            log_t_err_k: t_errs[idx],
            b_turb_kms: comp.b_turb_kms,
            b_turb_err_kms: b_errs[idx],
            tie_kinematics: comp.tie_kinematics,
            ions: ion_results,
            at_bound: std::mem::take(&mut bound_names[idx]),
            log_t_fixed: !param_kinds
                .iter()
                .any(|k| matches!(k, FitParamKind::LogT { comp } if *comp == idx)),
        });
    }

    let total_log_n_by_ion: BTreeMap<String, f64> = total_n_linear
        .into_iter()
        .map(|(ion, n_lin)| (ion, n_lin.max(1.0).log10()))
        .collect();

    // Evaluate per-line models, individual component profiles, residuals, EW, and chi^2
    let mut line_results = Vec::with_capacity(work_lines.len());
    let mut total_chi2 = 0.0_f64;
    let mut total_pixels = 0usize;

    for wl in &work_lines {
        let model_flux = evaluate_line_model(&wl.vel_model, &wl.spec, &fitted_comps, &wl.kernel);
        let mut comp_fluxes = Vec::with_capacity(fitted_comps.len());
        let pad = (wl.kernel.len() - 1) / 2;
        let mut tau_total = vec![0.0_f64; wl.vel_kms.len()];
        for comp in &fitted_comps {
            if let Some(&log_n) = comp.log_n_by_ion.get(&wl.spec.ion) {
                let b_tot = total_b_kms(comp.log_t_k, comp.b_turb_kms, wl.spec.atomic_mass_amu);
                let tau_c =
                    component_tau_profile(&wl.vel_model, &wl.spec, comp.v_kms, b_tot, log_n);
                for (tt, &t) in tau_total.iter_mut().zip(tau_c[pad..].iter()) {
                    *tt += t;
                }
                let raw_c: Vec<f64> = tau_c.iter().map(|&t| (-t).exp()).collect();
                comp_fluxes.push(convolve_flux(&raw_c, &wl.kernel));
            } else {
                comp_fluxes.push(vec![1.0; wl.vel_kms.len()]);
            }
        }
        let peak_tau = tau_total.iter().copied().fold(0.0_f64, f64::max);

        let mut line = VoigtfitLineResult {
            line_tag: wl.spec.line_tag.clone(),
            ion: wl.spec.ion.clone(),
            label: wl.spec.label.clone(),
            lambda_rest_a: wl.spec.lambda_rest_a,
            f_osc: wl.spec.f_osc,
            gamma_s: wl.spec.gamma_s,
            vel_kms: wl.vel_kms.clone(),
            obs_flux: wl.obs_flux.clone(),
            err_flux: wl.err_flux.clone(),
            model_flux,
            component_fluxes: comp_fluxes,
            residuals_sigma: Vec::new(),
            chi2: 0.0,
            reduced_chi2: 0.0,
            rms_residual_sigma: 0.0,
            ew_rest_ma: 0.0,
            peak_tau,
            used_cos_lsf: wl.used_cos_lsf,
        };
        measure_line(&mut line);
        total_chi2 += line.chi2;
        total_pixels += wl.vel_kms.len();
        line_results.push(line);
    }

    let dv90_pick = select_delta_v90_line(&line_results);
    let (delta_v90_kms, delta_v90_line, delta_v90_pw97) = match dv90_pick {
        Some((i, pw97)) => {
            let l = &line_results[i];
            (
                compute_delta_v90(&l.vel_kms, &l.model_flux),
                l.line_tag.clone(),
                pw97,
            )
        }
        None => (0.0, String::new(), false),
    };

    let n_free_params = param_kinds.len();
    let dof = total_pixels.saturating_sub(n_free_params).max(1);
    let reduced_chi2 = total_chi2 / (dof as f64);
    let rms_residual_sigma = (total_chi2 / (total_pixels.max(1) as f64)).sqrt();
    let aic = total_chi2 + 2.0 * (n_free_params as f64);
    let bic = total_chi2 + (n_free_params as f64) * (total_pixels.max(1) as f64).ln();
    let absorber_class = classify_hi_absorber(total_log_n_by_ion.get("HI").copied());

    let summary = VoigtfitFitSummary {
        converged,
        termination: termination.to_string(),
        iterations,
        n_pixels_total: total_pixels,
        n_free_params,
        dof,
        chi2: total_chi2,
        reduced_chi2,
        rms_residual_sigma,
        aic,
        bic,
        total_log_n_by_ion,
        absorber_class,
        delta_v90_kms,
        delta_v90_line,
        delta_v90_pw97,
    };

    let latex_table = format_voigtfit_latex_table(req.z_sys, &comp_results, &summary);
    let csv_table = format_voigtfit_csv_table(&comp_results);
    let run_voigtfit_py = format_voigtfit_python_script(req, &work_lines, &comp_results);

    Ok(VoigtfitToolkitResult {
        engine: "HaloSight Rust Faddeeva Voigt + LM Fitter".to_string(),
        preset_id: req.preset_id.clone(),
        z_sys: req.z_sys,
        resolving_power: req.resolving_power,
        lsf_mode: req.lsf_mode,
        summary,
        components: comp_results,
        lines: line_results,
        latex_table,
        csv_table,
        run_voigtfit_py,
        bibtex: voigtfit_bibtex(),
        supported_lines: supported_voigtfit_lines(),
        upstream_comparison: None,
    })
}

/// Run upstream Python `VoigtFit` on the exact spectra, LSF kernels, atomic data, and tied
/// component model from a native [`VoigtfitToolkitResult`], returning a per-ion comparison.
pub fn run_upstream_voigtfit_comparison(
    res: &VoigtfitToolkitResult,
) -> Result<VoigtfitUpstreamComparison, String> {
    fit_with_voigtfit(res, None).map(|(comparison, _)| comparison)
}

/// Run VoigtFit with an optional preferred interpreter (the managed `cgm` env) before `CGS_PYTHON`, active
/// virtualenvs and `PATH`. Returns the comparison and the raw fit (parameters, curves, statistics).
fn fit_with_voigtfit(
    res: &VoigtfitToolkitResult,
    preferred_python: Option<&str>,
) -> Result<(VoigtfitUpstreamComparison, serde_json::Value), String> {
    const UPSTREAM_TIMEOUT: Duration = Duration::from_secs(180); // cold imports, then a fit of 20 s and more
    const MAX_STDOUT: usize = 16 * 1024 * 1024;
    const MAX_STDERR: usize = 128 * 1024;

    let mut chosen_py: Option<(String, bool, String)> = None;
    for (py, isolate) in crate::subprocess_probe::resolve_python_candidates(preferred_python) {
        let mut probe = Command::new(&py);
        crate::subprocess_probe::apply_isolated_python_env(&mut probe, isolate);
        probe.args([
            "-c",
            "import VoigtFit; print(getattr(VoigtFit, '__version__', 'installed'))",
        ]);
        if let Ok(out) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut probe,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if out.status.success() {
                let ver = String::from_utf8_lossy(&out.stdout).trim().to_string();
                let clean_ver = if !ver.is_empty()
                    && ver.len() <= 48
                    && !ver.contains('/')
                    && !ver.contains('\\')
                {
                    ver
                } else {
                    "installed".to_string()
                };
                chosen_py = Some((py, isolate, clean_ver));
                break;
            }
        }
    }
    let Some((py_bin, py_isolate, py_version)) = chosen_py else {
        return Err(
            "Python VoigtFit is not installed in the configured Python environment (pip install VoigtFit)."
                .to_string(),
        );
    };

    let work_dir = std::env::temp_dir().join(format!(
        "cgs-voigtfit-upstream-{}-{}",
        std::process::id(),
        std::time::SystemTime::now()
            .duration_since(std::time::UNIX_EPOCH)
            .unwrap_or_default()
            .as_nanos()
    ));
    std::fs::create_dir_all(&work_dir)
        .map_err(|e| format!("failed to create upstream working directory: {e}"))?;

    struct DirGuard(std::path::PathBuf);
    impl Drop for DirGuard {
        fn drop(&mut self) {
            let _ = std::fs::remove_dir_all(&self.0);
        }
    }
    let _guard = DirGuard(work_dir.clone());

    let mut script = res
        .run_voigtfit_py
        .replace("dataset.fit(verbose=True)", "dataset.fit(verbose=False)")
        .replace("dataset.print_total()\n", "")
        .replace("dataset.plot_fit(filename='voigtfit_bestfit.pdf')\n", "");
    script.push_str(
        r#"
import json, math
def _finite(val, default=None):
    try:
        f = float(val)
        return f if math.isfinite(f) else default
    except Exception:
        return default
from VoigtFit.funcs.voigt import evaluate_optical_depth
_lines = {}
for tag, lam0, fosc, gam, velspan, v, f, e in chunks:
    wl = lam0 * (1.0 + z_sys) * (1.0 + np.asarray(v) / c_kms)
    region = next(r for r in dataset.regions if r.has_line(tag))
    ion = dataset.lines[tag].ion
    show = lambda pars: [round(float(x), 6) for x in np.interp(wl, region.wl, region.evaluate_region(pars, z_sys=z_sys))]
    names = sorted((k for k in dataset.best_fit if k.startswith('logN') and k.endswith('_' + ion)), key=lambda k: int(k[4:].split('_')[0]))
    alone = []
    for keep in names:
        pars = dataset.best_fit.copy()
        for k in pars:
            if k.startswith('logN') and k != keep:
                pars[k].set(value=0.0, min=-np.inf)
        alone.append(show(pars))
    tau = evaluate_optical_depth(region.wl, dataset.best_fit, [dataset.lines[tag]], z_sys=z_sys)
    _lines[tag] = {"model": show(dataset.best_fit), "components": alone, "peak_tau": _finite(np.max(tau), 0.0)}
_out = {
    "lines": _lines,
    "success": bool(getattr(popt, "success", False)),
    "nfev": int(getattr(popt, "nfev", 0)),
    "n_pixels": int(getattr(popt, "ndata", 0)),
    "chi2": _finite(chi2, 0.0),
    "reduced_chi2": _finite(getattr(popt, "redchi", None), None),
    "dof": int(getattr(popt, "nfree", 0)),
    "pars": {
        k: {
            "value": _finite(p.value, None),
            "stderr": _finite(p.stderr, 0.0) if p.stderr is not None else 0.0,
        }
        for k, p in dataset.best_fit.items()
    },
}
print("HALOSIGHT_VOIGTFIT_JSON:" + json.dumps(_out, allow_nan=False))
"#,
    );
    let script_path = work_dir.join("run_voigtfit_upstream.py");
    std::fs::write(&script_path, script)
        .map_err(|e| format!("failed to write upstream VoigtFit script: {e}"))?;

    let t0 = Instant::now();
    let mut cmd = Command::new(&py_bin);
    crate::subprocess_probe::apply_isolated_python_env(&mut cmd, py_isolate);
    cmd.arg(&script_path)
        .current_dir(&work_dir)
        .env("MPLBACKEND", "Agg");
    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        UPSTREAM_TIMEOUT,
        MAX_STDOUT,
        MAX_STDERR,
    )
    .map_err(|e| format!("upstream VoigtFit execution failed: {e:?}"))?;
    let runtime_ms = t0.elapsed().as_millis() as u64;

    if !output.status.success() {
        let stderr = String::from_utf8_lossy(&output.stderr);
        let tail: String = stderr.chars().rev().take(400).collect::<String>().chars().rev().collect();
        return Err(format!("upstream VoigtFit exited with error: {}", tail.trim()));
    }

    let stdout = String::from_utf8_lossy(&output.stdout);
    let json_line = stdout
        .lines()
        .find_map(|l| l.strip_prefix("HALOSIGHT_VOIGTFIT_JSON:"))
        .ok_or_else(|| "upstream VoigtFit did not emit structured fit output".to_string())?;
    let parsed: serde_json::Value = serde_json::from_str(json_line)
        .map_err(|e| format!("failed to parse upstream VoigtFit JSON: {e}"))?;

    let upstream_chi2 = parsed["chi2"].as_f64().unwrap_or(f64::NAN);
    let upstream_reduced_chi2 = parsed["reduced_chi2"].as_f64().unwrap_or(f64::NAN);
    let upstream_dof = parsed["dof"].as_u64().unwrap_or(0) as usize;
    let pars = parsed["pars"]
        .as_object()
        .ok_or_else(|| "upstream VoigtFit JSON missing 'pars' map".to_string())?;

    let mut per_ion_count: BTreeMap<&str, usize> = BTreeMap::new();
    let mut rows = Vec::new();
    let mut max_dv = 0.0_f64;
    let mut max_dn = 0.0_f64;
    let mut max_db = 0.0_f64;
    let mut up_total_lin: BTreeMap<String, f64> = BTreeMap::new();

    for c in &res.components {
        for ion in &c.ions {
            let slot = per_ion_count.entry(ion.ion.as_str()).or_insert(0);
            let ion_idx = *slot;
            *slot += 1;

            let z_key = format!("z{ion_idx}_{}", ion.ion);
            let b_key = format!("b{ion_idx}_{}", ion.ion);
            let n_key = format!("logN{ion_idx}_{}", ion.ion);

            // A missing parameter is an error: the built-in value must not stand in for VoigtFit's.
            let get = |key: &str| {
                pars.get(key)
                    .and_then(|v| Some((v["value"].as_f64()?, v["stderr"].as_f64().unwrap_or(0.0))))
                    .ok_or_else(|| format!("upstream VoigtFit returned no '{key}'"))
            };
            let (up_z, up_z_err) = get(&z_key)?;
            let up_v = C_KMS * (up_z - res.z_sys) / (1.0 + res.z_sys);
            let (up_b, _) = get(&b_key)?;
            let (up_n, up_n_err) = get(&n_key)?;

            let dv = up_v - c.v_kms;
            let db = up_b - ion.b_total_kms;
            let dn = up_n - ion.log_n;
            max_dv = max_dv.max(dv.abs());
            max_db = max_db.max(db.abs());
            max_dn = max_dn.max(dn.abs());
            *up_total_lin.entry(ion.ion.clone()).or_insert(0.0) += 10.0_f64.powf(up_n);

            rows.push(VoigtfitUpstreamIonComparison {
                component_index: c.index,
                ion: ion.ion.clone(),
                native_v_kms: c.v_kms,
                upstream_v_kms: up_v,
                upstream_v_err_kms: C_KMS * up_z_err / (1.0 + res.z_sys),
                upstream_z: up_z,
                delta_v_kms: dv,
                native_b_total_kms: ion.b_total_kms,
                upstream_b_total_kms: up_b,
                delta_b_kms: db,
                native_log_n: ion.log_n,
                upstream_log_n: up_n,
                upstream_log_n_err: up_n_err,
                delta_log_n: dn,
            });
        }
    }

    let upstream_total_log_n_by_ion = up_total_lin
        .into_iter()
        .map(|(ion, lin)| (ion, lin.max(1.0).log10()))
        .collect();

    let comparison = VoigtfitUpstreamComparison {
        python_voigtfit_version: py_version,
        runtime_ms,
        upstream_chi2,
        upstream_reduced_chi2,
        upstream_dof,
        native_reduced_chi2: res.summary.reduced_chi2,
        max_abs_delta_v_kms: max_dv,
        max_abs_delta_log_n: max_dn,
        max_abs_delta_b_kms: max_db,
        upstream_total_log_n_by_ion,
        rows,
    };
    Ok((comparison, parsed))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thermal_turbulent_b_decomposition_scales_inversely_with_sqrt_mass() {
        let b_hi = thermal_b_kms(4.0, 1.00794);
        let b_fe = thermal_b_kms(4.0, 55.845);
        // At T = 10^4 K, b_th(HI) ~ 12.85 km/s and b_th(HI)/b_th(Fe) = sqrt(m_Fe / m_H) ~ 7.44
        assert!((b_hi - 12.85).abs() < 0.15, "b_th(HI) = {b_hi}");
        let ratio = b_hi / b_fe;
        let expected = (55.845 / 1.00794_f64).sqrt();
        assert!((ratio - expected).abs() < 1.0e-6);

        let b_tot = total_b_kms(4.0, 10.0, 1.00794);
        assert!((b_tot - (b_hi * b_hi + 100.0).sqrt()).abs() < 1.0e-9);
    }

    #[test]
    fn default_dla_preset_converges_with_finite_outputs_and_exports() {
        let req = VoigtfitToolkitRequest::default();
        let res = run_voigtfit_toolkit(&req).expect("default DLA preset must succeed");

        assert_eq!(res.preset_id, "dla_z25");
        assert!(res.summary.converged);
        assert!(res.summary.reduced_chi2.is_finite() && res.summary.reduced_chi2 < 2.5);
        assert_eq!(res.summary.absorber_class, "DLA (Damped Ly-alpha)");
        assert_eq!(res.lines.len(), 4);
        assert_eq!(res.components.len(), 2);

        let total_hi = res.summary.total_log_n_by_ion["HI"];
        assert!(
            (total_hi - 20.65).abs() < 0.12,
            "recovered total log N(HI) = {total_hi}"
        );
        // The optical depth of a damped line is not cut off (it was, at 1e6 per component).
        let core = res.components.iter().flat_map(|c| &c.ions).filter(|i| i.ion == "HI");
        let core = core.map(|i| 1.4975e-15 * 10_f64.powf(i.log_n) * 0.4164 * 1215.67 / i.b_total_kms);
        let core = core.fold(0.0, f64::max);
        let peak = res.lines[0].peak_tau;
        assert!((peak / core - 1.0).abs() < 0.1, "peak tau {peak:e}, line-centre value {core:e}");
        assert!(res.latex_table.contains("\\begin{tabular}"));
        assert!(res.csv_table.contains("component,v_kms"));
        assert!(res.run_voigtfit_py.contains("import VoigtFit"));
        assert!(res.bibtex.contains("Krogager2018VoigtFit"));

        // Verify zero NaN/Inf in serialized JSON
        let json = serde_json::to_string(&res).expect("serialize result");
        assert!(!json.contains("NaN") && !json.contains("Infinity"));
    }

    #[test]
    fn cgm_preset_uses_cos_lsf_only_inside_g160m_table() {
        let req = preset_request("cgm_civ_siiv");
        let res = run_voigtfit_toolkit(&req).expect("CGM preset must succeed");
        // z = 0.13: H I 1373.7 A is below G160M (1420-1782 A); C IV 1749/1752 and Si IV 1575 are in.
        let flags: Vec<(&str, bool)> = res
            .lines
            .iter()
            .map(|l| (l.line_tag.as_str(), l.used_cos_lsf))
            .collect();
        assert_eq!(
            flags,
            [
                ("HI_1215", false),
                ("CIV_1548", true),
                ("CIV_1550", true),
                ("SiIV_1393", true)
            ]
        );
        assert!(res.summary.reduced_chi2.is_finite() && res.summary.reduced_chi2 < 2.5);
    }

    #[test]
    fn cos_lsf_is_not_applied_outside_each_grating_table() {
        // The old 900-2150 A gate let G160M claim C IV at 1922 A and H I at 1215.7 A.
        for (lam, mode, want) in [
            (1548.204 * 1.2415, VoigtfitLsfMode::CosG160mLp4, false),
            (1215.6701, VoigtfitLsfMode::CosG160mLp4, false),
            (1215.6701, VoigtfitLsfMode::CosG130mLp4, true),
            (1550.0, VoigtfitLsfMode::CosG130mLp4, false),
            (1100.0, VoigtfitLsfMode::CosG130mLp4, false),
            (1700.0, VoigtfitLsfMode::CosG160mLp4, true),
        ] {
            let (k, used) = build_lsf_kernel(lam, 2.0, 18_000.0, mode).unwrap();
            assert_eq!(used, want, "{mode:?} at {lam} A");
            if !used {
                let (g, _) =
                    build_lsf_kernel(lam, 2.0, 18_000.0, VoigtfitLsfMode::Gaussian).unwrap();
                assert_eq!(k, g, "fallback must be the Gaussian c/R kernel");
            }
        }
    }

    #[test]
    fn invalid_inputs_are_rejected_cleanly() {
        let bad_z = VoigtfitToolkitRequest {
            z_sys: f64::NAN,
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&bad_z).is_err());

        let bad_r = VoigtfitToolkitRequest {
            resolving_power: 10.0,
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&bad_r).is_err());

        let bad_line = VoigtfitToolkitRequest {
            line_tags: vec!["NONEXISTENT_9999".to_string()],
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&bad_line).is_err());

        let bad_preset = VoigtfitToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&bad_preset).is_err());
    }

    #[test]
    fn bridge_status_never_leaks_filesystem_paths() {
        let status = detect_local_voigtfit_bridge();
        assert!(status.native_available);
        let raw = serde_json::to_string(&status).unwrap();
        assert!(!raw.contains("/home/"));
        assert!(!raw.contains("/Users/"));
        assert!(!raw.contains("/usr/bin/"));
    }

    #[test]
    fn json_preset_id_expands_preset_defaults_before_applying_overrides() {
        let req: VoigtfitToolkitRequest =
            serde_json::from_str(r#"{"preset_id":"cgm_civ_siiv","snr":50.0}"#).unwrap();
        assert_eq!(req.preset_id, "cgm_civ_siiv");
        assert!((req.z_sys - 0.13).abs() < 1e-9);
        assert_eq!(req.lsf_mode, VoigtfitLsfMode::CosG160mLp4);
        assert!((req.snr - 50.0).abs() < 1e-9);
        assert!(req.line_tags.iter().any(|t| t == "CIV_1548"));
        assert_eq!(req.components.len(), 3);
    }

    #[test]
    fn observed_lines_must_cover_all_line_tags_and_have_uniform_monotonic_grid() {
        let vel: Vec<f64> = (0..20).map(|i| -100.0 + (i as f64) * 10.0).collect();
        let flux = vec![1.0; 20];
        let err = vec![0.05; 20];

        // Partial observed_lines (missing other line_tags) must be rejected
        let partial = VoigtfitToolkitRequest {
            observed_lines: vec![VoigtfitObservedLine {
                line_tag: "HI_1215".to_string(),
                vel_kms: vel.clone(),
                flux: flux.clone(),
                err: err.clone(),
            }],
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&partial).is_err());

        // Non-monotonic grid must be rejected
        let mut bad_mono = vel.clone();
        bad_mono.swap(5, 6);
        let non_mono = VoigtfitToolkitRequest {
            line_tags: vec!["HI_1215".to_string()],
            observed_lines: vec![VoigtfitObservedLine {
                line_tag: "HI_1215".to_string(),
                vel_kms: bad_mono,
                flux: flux.clone(),
                err: err.clone(),
            }],
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&non_mono).is_err());

        // Strongly non-uniform grid must be rejected
        let mut bad_spacing = vel.clone();
        bad_spacing[10] += 4.0;
        let non_uniform = VoigtfitToolkitRequest {
            line_tags: vec!["HI_1215".to_string()],
            observed_lines: vec![VoigtfitObservedLine {
                line_tag: "HI_1215".to_string(),
                vel_kms: bad_spacing,
                flux,
                err,
            }],
            ..Default::default()
        };
        assert!(run_voigtfit_toolkit(&non_uniform).is_err());
    }

    #[test]
    fn no_fit_and_zero_iter_report_unfitted_and_unconverged_diagnostics() {
        let no_fit_req = VoigtfitToolkitRequest {
            run_lm_fit: false,
            ..Default::default()
        };
        let no_fit_res = run_voigtfit_toolkit(&no_fit_req).expect("no-fit run must succeed");
        assert_eq!(no_fit_res.summary.n_free_params, 0);
        assert_eq!(no_fit_res.summary.dof, no_fit_res.summary.n_pixels_total);
        assert_eq!(no_fit_res.summary.iterations, 0);
        assert!(!no_fit_res.summary.converged);
        assert!((no_fit_res.summary.aic - no_fit_res.summary.chi2).abs() < 1e-12);
        assert!((no_fit_res.summary.bic - no_fit_res.summary.chi2).abs() < 1e-12);

        let zero_iter_req = VoigtfitToolkitRequest {
            run_lm_fit: true,
            max_iter: 0,
            ..Default::default()
        };
        let zero_iter_res =
            run_voigtfit_toolkit(&zero_iter_req).expect("max_iter=0 run must succeed");
        assert_eq!(zero_iter_res.summary.iterations, 0);
        assert!(!zero_iter_res.summary.converged);
    }

    #[test]
    fn cos_lsf_uses_observed_frame_wavelength_and_rejects_optical_high_z_lines() {
        let hi_1215 = 1215.6701_f64;
        // At z = 0.0, lambda_obs = 1215.67 A -> covered by COS FUV G130M
        let (k_z0, used_z0) =
            build_lsf_kernel(hi_1215 * 1.0, 2.0, 18_000.0, VoigtfitLsfMode::CosG130mLp4).unwrap();
        assert!(used_z0, "HI 1215 at z=0 must use COS G130M LSF");

        // z = 0.2 (1458.8 A) and z = 0.3 (1580.4 A) both sit in the G160M table; the kernel
        // narrows in velocity as the pixel scale shrinks with (1 + z).
        let (k_z0_160, used_z0_160) =
            build_lsf_kernel(hi_1215 * 1.2, 2.0, 18_000.0, VoigtfitLsfMode::CosG160mLp4).unwrap();
        let (k_z03_160, used_z03_160) =
            build_lsf_kernel(hi_1215 * 1.3, 2.0, 18_000.0, VoigtfitLsfMode::CosG160mLp4).unwrap();
        assert!(used_z0_160 && used_z03_160);
        // Peak weight increases as velocity pixel scale narrows with (1 + z)
        let peak_z0 = k_z0_160.iter().copied().fold(0.0_f64, f64::max);
        let peak_z03 = k_z03_160.iter().copied().fold(0.0_f64, f64::max);
        assert!(
            (peak_z03 - peak_z0).abs() > 1.0e-3,
            "COS LSF kernel must depend on observed wavelength (peak_z0={peak_z0}, peak_z03={peak_z03})"
        );
        assert!(!k_z0.is_empty());

        // At z = 2.5, HI 1215 is at 4254.8 A (optical) -> must NOT use COS FUV LSF
        let (_k_z25, used_z25) =
            build_lsf_kernel(hi_1215 * 3.5, 2.0, 45_000.0, VoigtfitLsfMode::CosG130mLp4).unwrap();
        assert!(
            !used_z25,
            "HI 1215 at z=2.5 (4255 A) must fall back to Gaussian LSF, not COS FUV"
        );
    }

    #[test]
    fn perf_b19_lu_covariance_diag_and_cached_lm_parity() {
        // Verify single-LU approx_covariance_diag_flat matches exact inverse diagonal of a 3x3 SPD matrix
        // H = [[4, 1, 0], [1, 3, 1], [0, 1, 2]] => det = 18, inv_diag = [5/18, 8/18, 11/18]
        let h = vec![4.0, 1.0, 0.0, 1.0, 3.0, 1.0, 0.0, 1.0, 2.0];
        let diag = approx_covariance_diag_flat(&h, 3);
        assert!((diag[0] - 5.0 / 18.0).abs() < 1.0e-8);
        assert!((diag[1] - 8.0 / 18.0).abs() < 1.0e-8);
        assert!((diag[2] - 11.0 / 18.0).abs() < 1.0e-8);

        // Verify multi-component multi-ion LM fit converges cleanly with cached per-component tau_c
        let req = VoigtfitToolkitRequest::default();
        let res = run_voigtfit_toolkit(&req).expect("default voigtfit run should succeed");
        assert!(res.summary.reduced_chi2.is_finite() && res.summary.reduced_chi2 < 5.0);
        assert!(!res.components.is_empty());
    }

    #[test]
    fn a56a_14_lm_bounds_match_validated_outer_margins() {
        let mut log_n_map = BTreeMap::new();
        log_n_map.insert("HI".to_string(), 23.15);
        let req = VoigtfitToolkitRequest {
            preset_id: "custom".to_string(),
            z_sys: 2.5,
            resolving_power: 45_000.0,
            snr: 40.0,
            v_half_kms: 8_000.0,
            n_pixels: 300,
            lsf_mode: VoigtfitLsfMode::Gaussian,
            line_tags: vec!["HI_1215".to_string()],
            fit_temperature: false,
            run_lm_fit: true,
            max_iter: 20,
            seed: 42,
            components: vec![VoigtfitComponentInput {
                v_kms: 0.0,
                log_t_k: 6.9,
                b_turb_kms: 138.0,
                tie_kinematics: true,
                log_n_by_ion: log_n_map,
            }],
            observed_lines: Vec::new(),
        };
        let res = run_voigtfit_toolkit(&req).expect("valid outer-margin request must succeed");
        assert!(res.summary.reduced_chi2.is_finite());
        let comp = &res.components[0];
        let hi = comp.ions.iter().find(|i| i.ion == "HI").expect("HI ion");
        assert!(
            hi.log_n > 22.9 && hi.log_n <= 23.5,
            "log_n must not be clipped to old 22.8 bound, got {}",
            hi.log_n
        );
        assert!(
            comp.b_turb_kms > 120.0 && comp.b_turb_kms <= 150.0,
            "b_turb_kms must not be clipped to old 120.0 bound, got {}",
            comp.b_turb_kms
        );
    }

    #[test]
    fn a56a_22_component_redshift_uses_exact_relativistic_doppler() {
        let mut log_n_map = BTreeMap::new();
        log_n_map.insert("CIV".to_string(), 14.0);
        let z_sys = 2.5;
        let v_kms = 5_000.0;
        let req = VoigtfitToolkitRequest {
            preset_id: "custom".to_string(),
            z_sys,
            resolving_power: 45_000.0,
            snr: 40.0,
            v_half_kms: 6_000.0,
            n_pixels: 200,
            lsf_mode: VoigtfitLsfMode::Gaussian,
            line_tags: vec!["CIV_1548".to_string()],
            fit_temperature: false,
            run_lm_fit: false,
            max_iter: 0,
            seed: 7,
            components: vec![VoigtfitComponentInput {
                v_kms,
                log_t_k: 4.5,
                b_turb_kms: 15.0,
                tie_kinematics: true,
                log_n_by_ion: log_n_map,
            }],
            observed_lines: Vec::new(),
        };
        let res = run_voigtfit_toolkit(&req).expect("relativistic z_comp run");
        let beta = v_kms / C_KMS;
        let expected_z = (1.0 + z_sys) * ((1.0 + beta) / (1.0 - beta)).sqrt() - 1.0;
        let non_rel_z = z_sys + (1.0 + z_sys) * beta;
        assert!(
            (res.components[0].z_comp - expected_z).abs() < 1.0e-12,
            "z_comp ({}) must match exact relativistic Doppler ({expected_z}), not non-rel ({non_rel_z})",
            res.components[0].z_comp
        );
    }

    #[test]
    fn a56a_29_doppler_b_helpers_guard_non_finite() {
        assert!(thermal_b_kms(f64::NAN, 12.0).is_finite());
        assert!(thermal_b_kms(4.0, f64::INFINITY).is_finite());
        assert!(thermal_b_kms(4.0, f64::NAN).is_finite());
        assert!(total_b_kms(f64::NAN, f64::INFINITY, 12.0).is_finite());
        assert!(total_b_kms(4.0, f64::NAN, 12.0).is_finite());
    }

    #[test]
    fn perf_b53_voigtfit_symmetric_lsf_linear_logn_and_sparse_jtj_parity() {
        // 1. Symmetric Gaussian LSF kernel matches direct -radius..=radius construction to <= 1e-14
        let (k_opt, is_cos) =
            build_lsf_kernel(5000.0, 2.0, 45_000.0, VoigtfitLsfMode::Gaussian).unwrap();
        assert!(!is_cos);
        let sigma_pix = (C_KMS / 45_000.0) / FWHM_TO_SIGMA / 2.0;
        let radius = (5.0 * sigma_pix).ceil() as usize;
        let mut k_ref = Vec::with_capacity(2 * radius + 1);
        let mut sum = 0.0;
        for k in -(radius as isize)..=(radius as isize) {
            let x = (k as f64) / sigma_pix;
            let w = (-0.5 * x * x).exp();
            k_ref.push(w);
            sum += w;
        }
        for w in &mut k_ref {
            *w /= sum;
        }
        assert_eq!(k_opt.len(), k_ref.len());
        for (a, b) in k_opt.iter().zip(k_ref.iter()) {
            assert!((a - b).abs() <= 1e-14 * b.abs().max(1.0));
        }

        // 2. Linear LogN optical-depth scaling matches full Faddeeva recomputation to <= 1e-12
        let line = find_line_spec("CIV_1548").expect("CIV_1548 spec");
        let vel: Vec<f64> = (-80..=80).map(|i| i as f64 * 2.5).collect();
        let orig_log_n = 13.85;
        let pert_log_n = 13.87;
        let tau_orig = component_tau_profile(&vel, &line, -12.0, 14.5, orig_log_n);
        let tau_pert_ref = component_tau_profile(&vel, &line, -12.0, 14.5, pert_log_n);
        let scale = ((pert_log_n - orig_log_n) * std::f64::consts::LN_10).exp();
        for (o, r) in tau_orig.iter().zip(tau_pert_ref.iter()) {
            let scaled = (o * scale).max(0.0);
            assert!(
                (scaled - r).abs() <= 1e-12 * r.abs().max(1e-15),
                "linear LogN scaling mismatch: scaled={scaled}, ref={r}"
            );
        }

        // 3. Multi-ion LM fit converges cleanly with finite parameters & reduced chi2
        let req = preset_request("cgm_civ_siiv");
        let res = run_voigtfit_toolkit(&req).expect("voigtfit batch53 multi-ion LM parity");
        assert!(res.summary.converged);
        assert!(res.summary.reduced_chi2.is_finite() && res.summary.reduced_chi2 > 0.0);
        for comp in &res.components {
            assert!(comp.v_kms.is_finite());
            for ion in &comp.ions {
                assert!(ion.log_n.is_finite());
                assert!(ion.log_n_err.is_finite());
            }
        }
    }

    #[test]
    fn wave104c_voigtfit_convolution_logn_scaling_and_lm_golden_parity() {
        // 1. Valid-mode convolution parity vs a naive reference on the padded grid
        let (kernel, _) =
            build_lsf_kernel(1550.0, 2.5, 20_000.0, VoigtfitLsfMode::Gaussian).unwrap();
        let radius = (kernel.len() - 1) / 2;
        let n = 64usize;
        let flux: Vec<f64> = (0..n + 2 * radius)
            .map(|i| 1.0 - 0.7 * (-((i as f64 - 28.0 - radius as f64) / 5.0).powi(2)).exp())
            .collect();
        let fast_conv = convolve_flux(&flux, &kernel);
        assert_eq!(fast_conv.len(), n);
        for (i, &got) in fast_conv.iter().enumerate() {
            let mut acc = 0.0;
            for (k, &w) in kernel.iter().enumerate() {
                acc += flux[i + k] * w;
            }
            let rel = (got - acc).abs() / acc.abs().max(1e-12);
            assert!(rel <= 1e-12, "convolve_flux[{i}] rel={rel:.3e}");
        }

        // 2. LogN tau scaling identity parity vs fresh Faddeeva evaluation
        let line = find_line_spec("CIV_1548").expect("CIV_1548");
        let vel: Vec<f64> = (-80..=80).map(|k| k as f64 * 2.0).collect();
        let base_tau = component_tau_profile(&vel, &line, -12.0, 14.5, 13.8);
        let pert_tau_ref = component_tau_profile(&vel, &line, -12.0, 14.5, 13.815);
        let scale = 10.0_f64.powf(0.015);
        for i in 0..vel.len() {
            let scaled = (base_tau[i] * scale).max(0.0);
            let rel = (scaled - pert_tau_ref[i]).abs() / pert_tau_ref[i].abs().max(1e-12);
            assert!(rel <= 1e-12, "LogN scale parity[{i}] rel={rel:.3e}");
        }

        // 3. Single-buffer evaluate_line_model parity vs two-buffer reference
        let req = preset_request("mgii_outflow");
        let res = run_voigtfit_toolkit(&req).expect("cgm_multiphase LM fit");
        assert!(res.summary.reduced_chi2.is_finite() && res.summary.reduced_chi2 < 3.0);
        assert!(!res.components.is_empty() && !res.lines.is_empty());
    }

    fn kernel_sigma_kms(kernel: &[f64], dv: f64) -> f64 {
        let r = ((kernel.len() - 1) / 2) as f64;
        let var: f64 = kernel
            .iter()
            .enumerate()
            .map(|(i, &w)| w * ((i as f64 - r) * dv).powi(2))
            .sum();
        var.sqrt()
    }

    #[test]
    fn r1_gaussian_lsf_second_moment_matches_c_over_r_at_low_and_high_r() {
        // sigma_LSF = (c / R) / (2 sqrt(2 ln 2)); the old 48-pixel cap gave 48.4 km/s at R = 2000.
        for (r, dv) in [(2_000.0, 2.0), (20_000.0, 2.0), (500.0, 5.0)] {
            let (k, cos) = build_lsf_kernel(1550.0, dv, r, VoigtfitLsfMode::Gaussian).unwrap();
            assert!(!cos);
            let want = C_KMS / r / FWHM_TO_SIGMA;
            let got = kernel_sigma_kms(&k, dv);
            assert!(
                (got / want - 1.0).abs() < 2.0e-3,
                "R={r}: sigma {got} vs {want}"
            );
            assert!((k.iter().sum::<f64>() - 1.0).abs() < 1.0e-12);
        }
        // A grid too fine for the kernel is rejected, not truncated.
        assert!(build_lsf_kernel(1550.0, 0.05, 500.0, VoigtfitLsfMode::Gaussian).is_err());
    }

    #[test]
    fn r1_cos_lsf_kernel_is_not_truncated_at_48_pixels() {
        // At 2 km/s pixels the tabulated G130M profile spans far more than 48 pixels per side.
        let (k, cos) =
            build_lsf_kernel(1215.67, 2.0, 18_000.0, VoigtfitLsfMode::CosG130mLp4).unwrap();
        assert!(cos);
        assert!((k.len() - 1) / 2 > 48, "radius {}", (k.len() - 1) / 2);
        assert!((k.iter().sum::<f64>() - 1.0).abs() < 1.0e-9);
    }

    /// Brute-force reference: tau on a window `margin_kms` wider on each side, edge-clamped
    /// convolution (continuum outside), then crop to the data pixels.
    fn brute_force_model(
        vel: &[f64],
        line: &VoigtfitLineSpec,
        comps: &[VoigtfitComponentInput],
        kernel: &[f64],
        margin_pix: usize,
    ) -> Vec<f64> {
        let dv = vel[1] - vel[0];
        let wide = padded_model_grid(vel, dv, margin_pix);
        let mut tau = vec![0.0; wide.len()];
        for c in comps {
            let b = total_b_kms(c.log_t_k, c.b_turb_kms, line.atomic_mass_amu);
            let t = component_tau_profile(&wide, line, c.v_kms, b, c.log_n_by_ion[&line.ion]);
            for (a, x) in tau.iter_mut().zip(t) {
                *a += x;
            }
        }
        let flux: Vec<f64> = tau.iter().map(|t| (-t).exp()).collect();
        let r = (kernel.len() - 1) / 2;
        (0..vel.len())
            .map(|i| {
                let centre = i + margin_pix;
                kernel
                    .iter()
                    .enumerate()
                    .map(|(k, &w)| {
                        let idx = centre as isize - (k as isize - r as isize);
                        let f = if idx < 0 || idx >= flux.len() as isize {
                            1.0
                        } else {
                            flux[idx as usize]
                        };
                        f * w
                    })
                    .sum()
            })
            .collect()
    }

    #[test]
    fn r1_observed_window_edges_use_true_optical_depth_not_continuum() {
        // DLA log N = 20.5 on a +-300 km/s observed window: the true flux at the edges is ~0,
        // the old continuum padding gave 0.49 (Gaussian R = 2000) and 0.46 (COS G130M).
        let line = find_line_spec("HI_1215").unwrap();
        let vel: Vec<f64> = (0..301).map(|i| -300.0 + 2.0 * i as f64).collect();
        let comps = vec![VoigtfitComponentInput {
            v_kms: 0.0,
            log_t_k: 4.0,
            b_turb_kms: 10.0,
            log_n_by_ion: BTreeMap::from([("HI".to_string(), 20.5)]),
            tie_kinematics: true,
        }];
        for (z, mode) in [
            (2.5, VoigtfitLsfMode::Gaussian),
            (0.0, VoigtfitLsfMode::CosG130mLp4),
        ] {
            let (kernel, _) = build_lsf_kernel(1215.6701 * (1.0 + z), 2.0, 2_000.0, mode).unwrap();
            let r = (kernel.len() - 1) / 2;
            let model =
                evaluate_line_model(&padded_model_grid(&vel, 2.0, r), &line, &comps, &kernel);
            let reference = brute_force_model(&vel, &line, &comps, &kernel, r + 2_000);
            assert_eq!(model.len(), vel.len());
            for (i, (m, f)) in model.iter().zip(&reference).enumerate() {
                assert!((m - f).abs() < 1.0e-12, "{mode:?} pixel {i}: {m} vs {f}");
            }
            assert!(
                model[0] < 0.01 && model[300] < 0.01,
                "{mode:?} edges {} {}",
                model[0],
                model[300]
            );

            // Exact data through the public entry point: chi2 ~ 0, edge flux ~ 0.
            let req = VoigtfitToolkitRequest {
                preset_id: "custom".to_string(),
                z_sys: z,
                resolving_power: 2_000.0,
                lsf_mode: mode,
                line_tags: vec!["HI_1215".to_string()],
                components: comps.clone(),
                run_lm_fit: false,
                observed_lines: vec![VoigtfitObservedLine {
                    line_tag: "HI_1215".to_string(),
                    vel_kms: vel.clone(),
                    flux: model.clone(),
                    err: vec![0.01; vel.len()],
                }],
                ..Default::default()
            };
            let res = run_voigtfit_toolkit(&req).unwrap();
            assert!(
                res.summary.chi2 < 1.0e-12,
                "{mode:?} chi2 {}",
                res.summary.chi2
            );
        }
    }

    #[test]
    fn r1_observed_dla_fit_from_a_displaced_start_recovers_truth_on_a_narrow_window() {
        // Exact data for a DLA (log N = 20.5) plus unsaturated Si II on a +-300 km/s observed
        // window at R = 6000. The fit starts displaced in v, b and log N and must land on the truth,
        // which needs the padded model grid in both the residuals and the Jacobian.
        let truth = vec![VoigtfitComponentInput {
            v_kms: 0.0,
            log_t_k: 4.0,
            b_turb_kms: 10.0,
            log_n_by_ion: BTreeMap::from([("HI".to_string(), 20.5), ("SiII".to_string(), 13.5)]),
            tie_kinematics: true,
        }];
        let vel: Vec<f64> = (0..301).map(|i| -300.0 + 2.0 * i as f64).collect();
        let mut req = VoigtfitToolkitRequest {
            preset_id: "custom".to_string(),
            z_sys: 2.5,
            resolving_power: 6_000.0,
            lsf_mode: VoigtfitLsfMode::Gaussian,
            line_tags: vec!["HI_1215".to_string(), "SiII_1526".to_string()],
            components: truth.clone(),
            fit_temperature: false,
            max_iter: 80,
            ..Default::default()
        };
        req.observed_lines = req
            .line_tags
            .iter()
            .map(|tag| {
                let line = find_line_spec(tag).unwrap();
                let (k, _) = build_lsf_kernel(
                    line.lambda_rest_a * 3.5,
                    2.0,
                    6_000.0,
                    VoigtfitLsfMode::Gaussian,
                )
                .unwrap();
                let grid = padded_model_grid(&vel, 2.0, (k.len() - 1) / 2);
                VoigtfitObservedLine {
                    line_tag: tag.clone(),
                    vel_kms: vel.clone(),
                    flux: evaluate_line_model(&grid, &line, &truth, &k),
                    err: vec![0.01; vel.len()],
                }
            })
            .collect();
        let c = &mut req.components[0];
        c.v_kms = 12.0;
        c.b_turb_kms = 14.0;
        *c.log_n_by_ion.get_mut("HI").unwrap() = 20.3;
        *c.log_n_by_ion.get_mut("SiII").unwrap() = 13.2;

        let res = run_voigtfit_toolkit(&req).unwrap();
        let fit = &res.components[0];
        let ion = |name: &str| fit.ions.iter().find(|i| i.ion == name).unwrap();
        let (hi, si) = (ion("HI"), ion("SiII"));
        assert_eq!(res.summary.termination, "converged");
        // From 12 km/s, 4 km/s and 0.2-0.3 dex away, every parameter lands within 1 sigma of the
        // truth, and the sigmas are tight enough to make that a real check.
        assert!(fit.v_kms.abs() < fit.v_err_kms, "v");
        assert!((fit.b_turb_kms - 10.0).abs() < fit.b_turb_err_kms, "b");
        assert!((hi.log_n - 20.5).abs() < hi.log_n_err.max(1.0e-3), "N(HI)");
        assert!((si.log_n - 13.5).abs() < si.log_n_err, "N(SiII)");
        assert!(
            fit.b_turb_err_kms < 2.0 && si.log_n_err < 0.05,
            "errors too wide to test"
        );
        // Exact data: the optimum is the truth to well below the error bars.
        assert!(fit.v_kms.abs() < 0.01 && (fit.b_turb_kms - 10.0).abs() < 0.01);
        assert!((hi.log_n - 20.5).abs() < 1.0e-3 && (si.log_n - 13.5).abs() < 1.0e-3);
        assert!(res.summary.chi2 < 1.0e-2, "chi2 = {}", res.summary.chi2);
    }

    #[test]
    fn r1_fft_convolution_matches_the_direct_sum() {
        // Asymmetric kernel (orientation), lengths on and off a power of two (wraparound).
        for (m, k) in [(1_024, 301), (1_000, 7), (4_097, 1_501), (2_048, 2_048)] {
            let flux: Vec<f64> = (0..m)
                .map(|i| (-(3.0 * (i as f64 * 0.37).sin()).powi(2)).exp())
                .collect();
            let raw: Vec<f64> = (0..k)
                .map(|j| 1.0 + (j as f64 * 0.11).cos() + j as f64 / k as f64)
                .collect();
            let sum: f64 = raw.iter().sum();
            let kernel: Vec<f64> = raw.iter().map(|w| w / sum).collect();
            let direct: Vec<f64> = (0..=m - k)
                .map(|i| {
                    flux[i..i + k]
                        .iter()
                        .zip(kernel.iter().rev())
                        .map(|(f, w)| f * w)
                        .sum()
                })
                .collect();
            let mut fft = vec![0.0; m - k + 1];
            convolve_flux_fft_into(&flux, &kernel, &mut fft);
            for (i, (a, b)) in fft.iter().zip(&direct).enumerate() {
                assert!((a - b).abs() < 1.0e-12, "m={m} k={k} pixel {i}: {a} vs {b}");
            }
        }
    }

    #[test]
    fn r13_convolve_flux_preserves_asymmetric_impulse_and_cos_g160m_parity() {
        // 1. Unit impulse orientation: kernel [L(-dv), L(0), L(+dv)] = [0.05, 0.20, 0.75].
        // True convolution (f * L)[i] = sum_k f[i - k] * L(k * dv) puts L(+dv) = 0.75 at i0 + 1
        // and L(-dv) = 0.05 at i0 - 1 (cross-correlation would mirror-flip them).
        let asym_k = [0.05_f64, 0.20, 0.75];
        let mut impulse = vec![0.0_f64; 9]; // n = 7, radius = 1 => padded len 9
        let i0 = 3usize; // output index 3 corresponds to padded index 3 + 1 = 4
        impulse[i0 + 1] = 1.0;
        let got_dir = convolve_flux(&impulse, &asym_k);
        let mut got_fft = vec![0.0_f64; 7];
        convolve_flux_fft_into(&impulse, &asym_k, &mut got_fft);
        for (label, got) in [("direct", &got_dir), ("fft", &got_fft)] {
            assert!((got[i0 - 1] - 0.05).abs() < 1e-14, "{label} left wing: {}", got[i0 - 1]);
            assert!((got[i0] - 0.20).abs() < 1e-14, "{label} core: {}", got[i0]);
            assert!((got[i0 + 1] - 0.75).abs() < 1e-14, "{label} right wing: {}", got[i0 + 1]);
        }

        // 2. Asymmetric HST/COS G160M LP4 parity against CosLsf::convolve in the interior.
        let lam = 1548.2040;
        let dv = 2.0;
        let (kernel, used_cos) =
            build_lsf_kernel(lam, dv, 18_000.0, VoigtfitLsfMode::CosG160mLp4).unwrap();
        assert!(used_cos);
        let radius = (kernel.len() - 1) / 2;
        let n = 601usize;
        let vel: Vec<f64> = (0..n).map(|i| -600.0 + i as f64 * dv).collect();
        let vel_padded = padded_model_grid(&vel, dv, radius);
        let flux_at = |v: f64| -> f64 { (-10.0 * (-(v / 15.0).powi(2)).exp()).exp() };
        let flux_padded: Vec<f64> = vel_padded.iter().map(|&v| flux_at(v)).collect();
        let flux_unpadded: Vec<f64> = vel.iter().map(|&v| flux_at(v)).collect();

        let tk_direct = convolve_flux(&flux_padded, &kernel);
        let mut tk_fft = vec![0.0_f64; n];
        convolve_flux_fft_into(&flux_padded, &kernel, &mut tk_fft);
        let cos_ref = CosLsf::CosG160mLp4.convolve(&flux_unpadded, dv, lam);

        // Interior pixels >= radius from both edges have no boundary clamping difference.
        for i in radius..(n - radius) {
            assert!(
                (tk_direct[i] - cos_ref[i]).abs() < 1e-12,
                "direct vs CosLsf mismatch at i={i} (v={}): {} vs {}",
                vel[i],
                tk_direct[i],
                cos_ref[i]
            );
            assert!(
                (tk_fft[i] - cos_ref[i]).abs() < 1e-12,
                "fft vs CosLsf mismatch at i={i} (v={}): {} vs {}",
                vel[i],
                tk_fft[i],
                cos_ref[i]
            );
        }
    }

    #[test]
    fn r1_broad_lsf_on_fine_pixels_runs_with_the_full_kernel() {
        // Shipped presets at low R used to need a truncated kernel: R = 500 on the DLA preset
        // and R = 2000 on 0.67 km/s pixels now run by FFT with the full kernel.
        for (id, r, v_half, n_pix) in [
            ("dla_z25", 500.0, None, None),
            ("sub_dla_z18", 500.0, None, None),
            ("mgii_outflow", 2_000.0, Some(400.0), Some(1_200)),
        ] {
            let mut req = preset_request(id);
            req.resolving_power = r;
            if let Some(v) = v_half {
                req.v_half_kms = v;
            }
            if let Some(n) = n_pix {
                req.n_pixels = n;
            }
            let res = run_voigtfit_toolkit(&req).unwrap_or_else(|e| panic!("{id} R={r}: {e}"));
            assert!(res.lines.iter().all(|l| l
                .model_flux
                .iter()
                .all(|f| f.is_finite() && (0.0..=1.0 + 1e-9).contains(f))));
        }
        // A window far narrower than the LSF still needs too many pixels per side: rejected.
        let mut req = preset_request("mgii_outflow");
        req.resolving_power = 500.0;
        req.v_half_kms = 30.0;
        let err = run_voigtfit_toolkit(&req).unwrap_err();
        assert!(err.contains("widen the velocity window"), "{err}");
    }

    #[test]
    fn r1_dla_mock_hi_window_keeps_metal_pixel_size_and_lsf() {
        let req = VoigtfitToolkitRequest::default();
        let res = run_voigtfit_toolkit(&req).unwrap();
        let dv = |l: &VoigtfitLineResult| l.vel_kms[1] - l.vel_kms[0];
        let hi = res.lines.iter().find(|l| l.ion == "HI").unwrap();
        let metal = res.lines.iter().find(|l| l.ion != "HI").unwrap();
        assert!(
            hi.vel_kms[hi.vel_kms.len() - 1] >= 3_499.0,
            "H I window must reach the damping wings"
        );
        assert!(
            dv(hi) <= dv(metal) * 1.001,
            "H I dv {} vs metal dv {}",
            dv(hi),
            dv(metal)
        );
        // At this dv the R = 45000 LSF spans several pixels, so it is applied (not a delta kernel).
        let (k, _) = build_lsf_kernel(
            1215.67 * 3.5018,
            dv(hi),
            45_000.0,
            VoigtfitLsfMode::Gaussian,
        )
        .unwrap();
        assert!(k.len() > 1);
    }

    #[test]
    fn r1_parameters_on_bounds_are_flagged_and_excluded_from_errors() {
        // sub_dla_z18 with a free T: component 1 runs to log T = 2 (H I b is not measured).
        let mut req = preset_request("sub_dla_z18");
        req.fit_temperature = true;
        let res = run_voigtfit_toolkit(&req).unwrap();
        let pinned: Vec<_> = res
            .components
            .iter()
            .filter(|c| c.at_bound.iter().any(|b| b == "log_t_k"))
            .collect();
        assert!(!pinned.is_empty(), "expected a log T pinned at its bound");
        for c in &pinned {
            assert!(c.log_t_k <= 2.0 + 1.0e-6 || c.log_t_k >= 7.0 - 1.0e-6);
            assert_eq!(c.log_t_err_k, 0.0);
            assert!(!c.log_t_fixed);
        }
        assert!(res.latex_table.contains("\\dagger"));
        assert!(res
            .csv_table
            .lines()
            .next()
            .unwrap()
            .ends_with(",at_bound,log_t_fixed"));
        assert!(res.csv_table.contains(",log_t_k,false"));

        // The shipped presets fix T where it is unconstrained, and say so in the table.
        for id in ["dla_z25", "sub_dla_z18"] {
            let res = run_voigtfit_toolkit(&preset_request(id)).unwrap();
            assert!(
                res.components
                    .iter()
                    .all(|c| c.log_t_fixed && c.at_bound.is_empty()),
                "{id}"
            );
            assert!(res.latex_table.contains("\\ddagger"), "{id}");
        }
    }

    #[test]
    fn r1_failed_step_is_converged_only_at_a_stationary_point() {
        let jtj = vec![4.0, 0.0, 0.0, 9.0];
        assert_eq!(
            failed_step_termination(&[1.0e-4, 0.0], &jtj, &[0.5, 0.5], &[(0.0, 1.0); 2], 100.0),
            "converged"
        );
        assert_eq!(
            failed_step_termination(&[5.0, 3.0], &jtj, &[0.5, 0.5], &[(0.0, 1.0); 2], 100.0),
            "stalled"
        );

        // Exact data, start at the truth: zero gradient, so it is a converged fit, and the
        // errors come from the Jacobian at that optimum.
        let mut req = preset_request("mgii_outflow");
        let truth = run_voigtfit_toolkit(&VoigtfitToolkitRequest {
            run_lm_fit: false,
            ..req.clone()
        })
        .unwrap();
        req.observed_lines = truth
            .lines
            .iter()
            .map(|l| VoigtfitObservedLine {
                line_tag: l.line_tag.clone(),
                vel_kms: l.vel_kms.clone(),
                flux: l.model_flux.clone(),
                err: vec![1.0 / req.snr; l.vel_kms.len()],
            })
            .collect();
        let res = run_voigtfit_toolkit(&req).unwrap();
        assert_eq!(res.summary.termination, "converged");
        assert!(res.summary.converged);
        for c in &res.components {
            assert!(c.v_err_kms > 0.0 && c.b_turb_err_kms > 0.0);
            assert!(c.ions.iter().all(|i| i.log_n_err > 0.0));
        }
    }

    #[test]
    fn r1_unknown_presets_ion_keys_and_untied_components_are_rejected() {
        for id in ["cgm_multiphase", "cgm_multiphase_cos", "DLA"] {
            let body = format!(r#"{{"preset_id":"{id}"}}"#);
            let req: VoigtfitToolkitRequest = serde_json::from_str(&body).unwrap();
            let err = validate_voigtfit_request(&req).unwrap_err();
            assert!(err.contains("unknown VoigtFit preset_id"), "{id}: {err}");
        }
        let custom: VoigtfitToolkitRequest =
            serde_json::from_str(r#"{"preset_id":"custom","snr":20.0}"#).unwrap();
        assert_eq!(custom.preset_id, "custom");
        assert!(validate_voigtfit_request(&custom).is_ok());

        let mut typo = preset_request("mgii_outflow");
        let n = typo.components[0].log_n_by_ion.remove("FeII").unwrap();
        typo.components[0]
            .log_n_by_ion
            .insert("Fe II".to_string(), n);
        let err = validate_voigtfit_request(&typo).unwrap_err();
        assert!(err.contains("unknown ion 'Fe II'"), "{err}");

        let mut orphan = preset_request("mgii_outflow");
        for c in &mut orphan.components {
            c.log_n_by_ion.remove("FeII");
        }
        let err = validate_voigtfit_request(&orphan).unwrap_err();
        assert!(
            err.contains("no component with a FeII column density"),
            "{err}"
        );

        let mut untied = preset_request("mgii_outflow");
        untied.components[1].tie_kinematics = false;
        assert!(validate_voigtfit_request(&untied)
            .unwrap_err()
            .contains("tie_kinematics"));
    }

    #[test]
    fn r1_export_ties_use_voigtfit_per_ion_component_indices() {
        // Component 0 has only Fe II, component 1 has Mg II and Fe II. VoigtFit names the
        // Mg II of component 1 z0_MgII, so its Fe II must tie to z0_MgII (not z1_MgII).
        let mut req = preset_request("mgii_outflow");
        req.components.truncate(2);
        req.components[0].log_n_by_ion.remove("MgII");
        req.run_lm_fit = false;
        let res = run_voigtfit_toolkit(&req).unwrap();
        let py = &res.run_voigtfit_py;
        let fe_lines: Vec<&str> = py
            .lines()
            .filter(|l| l.contains("add_component_velocity('FeII'"))
            .collect();
        assert_eq!(fe_lines.len(), 2);
        assert!(!fe_lines[0].contains("tie_z"), "{}", fe_lines[0]);
        assert!(fe_lines[1].contains("tie_z='z0_MgII'"), "{}", fe_lines[1]);
        assert!(!py.contains("z1_MgII"));
    }

    #[test]
    fn r1_status_does_not_claim_a_python_engine_run() {
        let s = detect_local_voigtfit_bridge();
        assert_eq!(s.recommended_mode, "native_rust_engine");
        assert!(s
            .workflow_note
            .starts_with("Fits run in the native Rust engine"));
    }

    fn no_fit(preset: &str) -> VoigtfitToolkitRequest {
        let mut req = preset_request(preset);
        req.run_lm_fit = false;
        req
    }

    fn f_min(l: &VoigtfitLineResult) -> f64 {
        l.model_flux.iter().copied().fold(f64::INFINITY, f64::min)
    }

    #[test]
    fn delta_v90_line_choice_is_order_invariant_and_follows_pw97() {
        // run_lm_fit = false keeps the model at the input truth, so a different noise
        // draw from the reordered RNG stream cannot move Delta v90.
        for preset in ["mgii_outflow", "cgm_civ_siiv", "dla_z25"] {
            let mut req = no_fit(preset);
            let a = run_voigtfit_toolkit(&req).unwrap();
            req.line_tags.reverse();
            let b = run_voigtfit_toolkit(&req).unwrap();
            assert_eq!(
                a.summary.delta_v90_line, b.summary.delta_v90_line,
                "{preset}"
            );
            assert!(
                (a.summary.delta_v90_kms - b.summary.delta_v90_kms).abs() < 1e-9,
                "{preset}: {} vs {}",
                a.summary.delta_v90_kms,
                b.summary.delta_v90_kms
            );
            let chosen = a
                .lines
                .iter()
                .find(|l| l.line_tag == a.summary.delta_v90_line)
                .unwrap();
            assert_ne!(chosen.ion, "HI", "{preset}: metals are present");
            let in_window = |l: &VoigtfitLineResult| (0.1..=0.6).contains(&f_min(l));
            // Low ions in these presets are the singly ionised metals (Fe II, Mg II, Si II, Zn II).
            let low = |l: &VoigtfitLineResult| l.ion.ends_with("II") && !l.ion.ends_with("III");
            let any_low_ok = a.lines.iter().any(|l| low(l) && in_window(l));
            assert_eq!(a.summary.delta_v90_pw97, any_low_ok, "{preset}");
            if any_low_ok {
                assert!(
                    low(chosen),
                    "{preset}: {} is not a low ion",
                    chosen.line_tag
                );
            }
            if a.lines.iter().any(|l| l.ion != "HI" && in_window(l)) {
                assert!(
                    in_window(chosen),
                    "{preset}: {} F_min {}",
                    chosen.line_tag,
                    f_min(chosen)
                );
            }
        }
        // Mg II 2796 in mgii_outflow is saturated (F_min ~ 1e-3); it was picked only because it
        // came first in line_tags.
        let mg = run_voigtfit_toolkit(&no_fit("mgii_outflow")).unwrap();
        assert_ne!(mg.summary.delta_v90_line, "MgII_2796");
    }

    #[test]
    fn delta_v90_never_uses_hi_when_a_metal_line_is_fitted() {
        let res = run_voigtfit_toolkit(&no_fit("cgm_civ_siiv")).unwrap();
        let mut lines = res.lines.clone();
        // H I inside the PW97 window, every metal saturated: still a metal, flagged non-PW97.
        for l in &mut lines {
            let floor = if l.ion == "HI" { 0.3 } else { 0.01 };
            l.model_flux.iter_mut().for_each(|f| *f = f.max(floor));
            if let Some(f) = l.model_flux.iter_mut().min_by(|a, b| a.total_cmp(b)) {
                *f = floor;
            }
        }
        let (i, pw97) = select_delta_v90_line(&lines).unwrap();
        assert_ne!(lines[i].ion, "HI");
        assert!(!pw97);
        lines.retain(|l| l.ion == "HI");
        assert_eq!(select_delta_v90_line(&lines).unwrap().0, 0);
    }

    #[test]
    fn low_snr_mock_noise_is_not_clipped() {
        let mut req = no_fit("mgii_outflow");
        req.snr = 2.0;
        let res = run_voigtfit_toolkit(&req).unwrap();
        let pulls: Vec<f64> = res
            .lines
            .iter()
            .flat_map(|l| {
                l.obs_flux
                    .iter()
                    .zip(&l.model_flux)
                    .zip(&l.err_flux)
                    .map(|((o, m), e)| (o - m) / e)
            })
            .collect();
        let n = pulls.len() as f64;
        let mean = pulls.iter().sum::<f64>() / n;
        let sd = (pulls.iter().map(|p| (p - mean).powi(2)).sum::<f64>() / (n - 1.0)).sqrt();
        assert!(
            mean.abs() < 0.1 && (sd - 1.0).abs() < 0.08,
            "pull mean {mean}, sd {sd}, n {n}"
        );
        // The old [-0.25, 1.5] clamp removed about 15% of pixels at this S/N.
        assert!(res
            .lines
            .iter()
            .flat_map(|l| &l.obs_flux)
            .any(|&f| !(-0.25..=1.5).contains(&f)));
    }

    #[test]
    fn log_n_pulls_stay_calibrated_across_seeds() {
        let mut pulls = Vec::new();
        for seed in 0..16_u64 {
            let mut req = preset_request("mgii_outflow");
            req.seed = 9_000 + seed;
            let res = run_voigtfit_toolkit(&req).unwrap();
            for (c_in, c_out) in req.components.iter().zip(&res.components) {
                for ion in &c_out.ions {
                    let truth = c_in.log_n_by_ion[&ion.ion];
                    if ion.log_n_err > 0.0 {
                        pulls.push((ion.log_n - truth) / ion.log_n_err);
                    }
                }
            }
        }
        let n = pulls.len() as f64;
        let mean = pulls.iter().sum::<f64>() / n;
        let sd = (pulls.iter().map(|p| (p - mean).powi(2)).sum::<f64>() / (n - 1.0)).sqrt();
        assert!(
            n >= 100.0 && mean.abs() < 0.35 && (0.7..1.35).contains(&sd),
            "n {n} mean {mean} sd {sd}"
        );
    }

    #[test]
    fn export_carries_line_windows_data_and_cos_kernels() {
        let dla = run_voigtfit_toolkit(&no_fit("dla_z25")).unwrap();
        let py = &dla.run_voigtfit_py;
        let hi = dla.lines.iter().find(|l| l.ion == "HI").unwrap();
        let span = hi
            .vel_kms
            .iter()
            .fold(0.0_f64, |m, v| m.max(v.abs()))
            .ceil();
        assert!(span >= 3_500.0, "damped H I window {span}");
        assert!(
            py.contains(&format!(
                "('HI_1215', {}, {:e}, {:e}, {span:.1},",
                hi.lambda_rest_a, hi.f_osc, hi.gamma_s
            )),
            "{}",
            &py[..2000]
        );
        assert!(py.contains(
            "    dataset.add_data(wl, np.asarray(f), res, err=np.asarray(e), normalized=True)"
        ));
        assert!(py.contains("    dataset.add_line(tag, velspan=velspan)"));
        assert!(py.contains("    line.l0, line.f, line.gam = lam0, fosc, gam"));
        assert!(
            !py.contains("    'HI_1215': ["),
            "Gaussian lines use res_kms, not a kernel file"
        );

        let cgm = run_voigtfit_toolkit(&no_fit("cgm_civ_siiv")).unwrap();
        for l in &cgm.lines {
            let has_kernel = cgm
                .run_voigtfit_py
                .contains(&format!("    '{}': [", l.line_tag));
            assert_eq!(has_kernel, l.used_cos_lsf, "{}", l.line_tag);
        }
    }

    #[test]
    fn probe_tries_configured_python_first() {
        assert_eq!(
            voigtfit_probe_interpreters(Some(" /opt/env/bin/python ".into())),
            ["/opt/env/bin/python", "python3", "python"]
        );
        assert_eq!(
            voigtfit_probe_interpreters(Some(String::new())),
            ["python3", "python"]
        );
        assert_eq!(voigtfit_probe_interpreters(None), ["python3", "python"]);
    }

    /// Runs `res`'s exported script with upstream VoigtFit and returns its best-fit `logN*`
    /// and `z*` values, or `None` when no interpreter (CGS_PYTHON first) has VoigtFit, as in CI.
    fn run_export_upstream(res: &VoigtfitToolkitResult) -> Option<BTreeMap<String, f64>> {
        let has_voigtfit = |p: &String| {
            Command::new(p)
                .args(["-c", "import VoigtFit"])
                .output()
                .map(|o| o.status.success())
                .unwrap_or(false)
        };
        let Some(py) = voigtfit_probe_interpreters(std::env::var("CGS_PYTHON").ok())
            .into_iter()
            .find(has_voigtfit)
        else {
            eprintln!("skipped: no interpreter with VoigtFit");
            return None;
        };
        let script = res.run_voigtfit_py.replace(
            "dataset.plot_fit(filename='voigtfit_bestfit.pdf')\n",
            "import json\nprint('HSJSON ' + json.dumps({k: v.value for k, v in \
             dataset.best_fit.items() if k.startswith(('logN', 'z'))}))\n",
        );
        let dir = std::env::temp_dir().join(format!(
            "hs_voigtfit_export_{}_{}",
            res.preset_id,
            std::process::id()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        std::fs::write(dir.join("run_voigtfit.py"), script).unwrap();
        let out = Command::new(py)
            .arg("run_voigtfit.py")
            .current_dir(&dir)
            .env("MPLBACKEND", "Agg")
            .output()
            .unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let stdout = String::from_utf8_lossy(&out.stdout);
        assert!(
            out.status.success(),
            "{}\n{}",
            stdout,
            String::from_utf8_lossy(&out.stderr)
        );
        let json = stdout
            .lines()
            .find_map(|l| l.strip_prefix("HSJSON "))
            .expect("HSJSON line");
        Some(serde_json::from_str(json).unwrap())
    }

    fn upstream_total_log_n(pars: &BTreeMap<String, f64>, ion: &str) -> f64 {
        let suffix = format!("_{ion}");
        pars.iter()
            .filter(|(k, _)| k.starts_with("logN") && k.ends_with(&suffix))
            .map(|(_, v)| 10f64.powf(*v))
            .sum::<f64>()
            .log10()
    }

    #[test]
    fn export_reproduces_dla_columns_in_upstream_voigtfit() {
        let res = run_voigtfit_toolkit(&preset_request("dla_z25")).unwrap();
        let Some(pars) = run_export_upstream(&res) else {
            return;
        };
        // Covers the widened damped H I window and Zn II 2026, whose f in VoigtFit's own
        // line list (0.63) differs from the native one (0.501). The script starts at the native
        // optimum and upstream LM barely moves Zn II from there even with the wrong f (12.803 vs
        // 12.814), so the tolerance has to be tight to catch an atomic-data mismatch.
        for (ion, native) in &res.summary.total_log_n_by_ion {
            let up = upstream_total_log_n(&pars, ion);
            eprintln!("{ion} logN upstream {up:.4} native {native:.4}");
            assert!(
                (up - native).abs() < 0.005,
                "{ion}: upstream {up} vs native {native}"
            );
        }
    }

    #[test]
    fn export_reproduces_cos_lsf_metal_velocities_in_upstream_voigtfit() {
        // Metals only: the export does not tie H I b thermally, so saturated H I drifts (#1551).
        let mut req = preset_request("cgm_civ_siiv");
        req.line_tags.retain(|t| !t.starts_with("HI_"));
        let res = run_voigtfit_toolkit(&req).unwrap();
        assert!(res.lines.iter().all(|l| l.used_cos_lsf));
        let Some(pars) = run_export_upstream(&res) else {
            return;
        };
        for c in &res.components {
            let z = pars[&format!("z{}_CIV", c.index)];
            let v_up = C_KMS * (z - req.z_sys) / (1.0 + req.z_sys);
            eprintln!(
                "component {} v upstream {v_up:.3} native {:.3}",
                c.index, c.v_kms
            );
            assert!(
                (v_up - c.v_kms).abs() < 0.5,
                "upstream {v_up} vs native {}",
                c.v_kms
            );
        }
        for (ion, native) in &res.summary.total_log_n_by_ion {
            let up = upstream_total_log_n(&pars, ion);
            assert!(
                (up - native).abs() < 0.02,
                "{ion}: upstream {up} vs native {native}"
            );
        }
    }

    /// Pin all 20 VoigtFit transitions against Morton (2003, ApJS, 149, 205, Table 2) and verify
    /// exact sharing with `crate::voigt_fit::LINE_ID_CATALOG`.
    #[test]
    fn morton_2003_atomic_data_pinned_and_shared() {
        // Expected (line_tag, catalog_id, lambda_vac [A], f_osc, Gamma [s^-1]) from
        // Morton, D. C. (2003), ApJS, 149, 205, Table 2 ("Resonance lines by Element").
        let expected: &[(&str, &str, f64, f64, f64)] = &[
            ("HI_1215", "HI_1216", 1215.6701, 0.4164, 6.265e8),
            ("HI_1025", "HI_1026", 1025.7223, 0.07912, 1.897e8),
            ("FeII_1608", "FeII_1608", 1608.4511, 0.0577, 2.74e8),
            ("FeII_2344", "FeII_2344", 2344.2139, 0.114, 2.68e8),
            ("FeII_2382", "FeII_2383", 2382.7652, 0.320, 3.13e8),
            ("FeII_2600", "FeII_2600", 2600.1729, 0.2394, 2.70e8),
            ("SiII_1260", "SiII_1260", 1260.4221, 1.18, 2.95e9),
            ("SiII_1526", "SiII_1527", 1526.7070, 0.133, 1.13e9),
            ("SiII_1808", "SiII_1808", 1808.0129, 0.00208, 2.38e6),
            ("CIV_1548", "CIV_1548", 1548.2040, 0.1899, 2.643e8),
            ("CIV_1550", "CIV_1551", 1550.7810, 0.09475, 2.628e8),
            ("MgII_2796", "MgII_2796", 2796.3543, 0.6155, 2.625e8),
            ("MgII_2803", "MgII_2803", 2803.5315, 0.3058, 2.595e8),
            ("SiIV_1393", "SiIV_1394", 1393.7602, 0.513, 8.80e8),
            ("SiIV_1402", "SiIV_1403", 1402.7729, 0.254, 8.62e8),
            ("OVI_1031", "OVI_1032", 1031.9261, 0.1325, 4.149e8),
            ("OVI_1037", "OVI_1038", 1037.6167, 0.06580, 4.076e8),
            ("ZnII_2026", "ZnII_2026", 2026.1370, 0.501, 4.07e8),
            ("CrII_2056", "CrII_2056", 2056.2569, 0.103, 4.07e8),
            ("OI_1302", "OI_1302", 1302.1685, 0.0480, 5.65e8),
        ];
        let lines = supported_voigtfit_lines();
        assert_eq!(lines.len(), expected.len());
        for (line, &(tag, cat_id, lam, f_osc, gamma)) in lines.iter().zip(expected.iter()) {
            assert_eq!(line.line_tag, tag);
            assert_eq!(line.lambda_rest_a, lam, "{tag} lambda_rest_a");
            assert_eq!(line.f_osc, f_osc, "{tag} f_osc");
            assert_eq!(line.gamma_s, gamma, "{tag} gamma_s");
            let cat = crate::voigt_fit::lookup_line(cat_id)
                .unwrap_or_else(|| panic!("{cat_id} missing from LINE_ID_CATALOG"));
            assert_eq!(line.lambda_rest_a, cat.lambda_rest_a, "{tag} vs {cat_id} lambda");
            assert_eq!(line.f_osc, cat.f_osc, "{tag} vs {cat_id} f_osc");
            assert_eq!(line.gamma_s, cat.gamma_s, "{tag} vs {cat_id} gamma");
            assert_eq!(line.atomic_mass_amu, cat.mass_amu, "{tag} vs {cat_id} mass");
        }
    }

    /// Regression test for Issue #1551: saturated H I log N errors in `cgm_civ_siiv` must stay
    /// calibrated (pull sd near 1.0, not ~1.74 as with linearized J^T J covariance alone).
    /// Regression test for Issue #1551: saturated H I log N errors in `cgm_civ_siiv` must stay
    /// calibrated (pull sd near 1.0, not ~1.74 as with linearized J^T J covariance alone).
    /// Regression test for Issue #1551: saturated H I log N errors in `cgm_civ_siiv` must stay
    /// calibrated via profile-likelihood posterior quadrature (68% pull width near 1.0 and
    /// empirical 1-sigma coverage near 68%, rather than the underestimated J^T J covariance).
    #[test]
    fn saturated_hi_log_n_pulls_calibrated_with_profile_likelihood() {
        let mut pulls_by_ion: BTreeMap<String, Vec<f64>> = BTreeMap::new();
        for seed in 0..16_u64 {
            let mut req = preset_request("cgm_civ_siiv");
            req.seed = 20_000 + seed;
            let res = run_voigtfit_toolkit(&req).unwrap();
            for (c_in, c_out) in req.components.iter().zip(&res.components) {
                for ion in &c_out.ions {
                    if c_out
                        .at_bound
                        .iter()
                        .any(|b| b == &format!("log_n_{}", ion.ion))
                    {
                        continue;
                    }
                    if ion.log_n_err > 0.0 {
                        let truth = c_in.log_n_by_ion[&ion.ion];
                        pulls_by_ion
                            .entry(ion.ion.clone())
                            .or_default()
                            .push((ion.log_n - truth) / ion.log_n_err);
                    }
                }
            }
        }
        for ion in ["HI", "CIV", "SiIV"] {
            let pulls = pulls_by_ion.get(ion).expect(ion);
            let n = pulls.len() as f64;
            let mut sorted = pulls.clone();
            sorted.sort_by(|a, b| a.total_cmp(b));
            let p16 = sorted[(0.16 * n) as usize];
            let p84 = sorted[((0.84 * n) as usize).min(sorted.len() - 1)];
            let robust_sd = 0.5 * (p84 - p16);
            let cov68 = pulls.iter().filter(|&&p| p.abs() <= 1.0).count() as f64 / n;
            eprintln!("cgm_civ_siiv {ion}: n={n} p16..p84/2={robust_sd:.3} cov68={cov68:.3}");
            assert!(
                n >= 40.0 && (0.55..1.35).contains(&robust_sd) && cov68 >= 0.55,
                "{ion} pull calibration failed: n={n} robust_sd={robust_sd:.3} cov68={cov68:.3}"
            );
        }
    }

    #[test]
    fn export_ties_b_thermally_and_omits_dual_engine_labels() {
        let res = run_voigtfit_toolkit(&no_fit("cgm_civ_siiv")).unwrap();
        assert!(
            !res.latex_table.contains("Dual-Engine"),
            "LaTeX table must not say Dual-Engine"
        );
        assert!(
            !res.run_voigtfit_py.contains("Dual-Engine"),
            "Python export docstring must not say Dual-Engine"
        );
        assert!(
            res.run_voigtfit_py.contains("dataset.static_variables.add('b_turb_0'"),
            "export must declare b_turb_0 static variable"
        );
        assert!(
            res.run_voigtfit_py.contains("dataset.static_variables.add('logT_0'"),
            "export must declare logT_0 static variable"
        );
        assert!(
            res.run_voigtfit_py.contains("tie_b='sqrt(b_turb_0**2 +"),
            "export must tie ion b values thermally via tie_b"
        );
    }

    #[test]
    fn upstream_comparison_reproduces_dla_and_full_cgm_with_hi() {
        if !detect_local_voigtfit_bridge().python_voigtfit_available {
            return;
        }
        let dla = run_voigtfit_toolkit(&preset_request("dla_z25")).unwrap();
        let cmp_dla = run_upstream_voigtfit_comparison(&dla).expect("DLA upstream comparison");
        assert!(cmp_dla.upstream_chi2.is_finite() && cmp_dla.upstream_dof > 0);
        assert!(
            cmp_dla.max_abs_delta_log_n < 0.02,
            "DLA max |delta log N| = {:.4}",
            cmp_dla.max_abs_delta_log_n
        );
        assert!(
            cmp_dla.max_abs_delta_v_kms < 0.5,
            "DLA max |delta v| = {:.3}",
            cmp_dla.max_abs_delta_v_kms
        );

        // Full cgm_civ_siiv INCLUDING H I: thermal b-tying keeps saturated H I aligned!
        let cgm = run_voigtfit_toolkit(&preset_request("cgm_civ_siiv")).unwrap();
        let cmp_cgm = run_upstream_voigtfit_comparison(&cgm).expect("CGM upstream comparison");
        assert!(cmp_cgm.upstream_chi2.is_finite() && cmp_cgm.rows.len() == 9);
        assert!(
            cmp_cgm.max_abs_delta_v_kms < 1.5,
            "CGM max |delta v| = {:.3}",
            cmp_cgm.max_abs_delta_v_kms
        );
        for (ion, native) in &cgm.summary.total_log_n_by_ion {
            let up = cmp_cgm.upstream_total_log_n_by_ion[ion];
            eprintln!("CGM {ion}: native={native:.4} upstream={up:.4}");
            assert!(
                (up - native).abs() < 0.15,
                "CGM {ion} total logN mismatch: native={native} upstream={up}"
            );
        }
    }
}
