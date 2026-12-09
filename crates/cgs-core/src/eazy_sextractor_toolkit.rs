//! EAZY Photo-z & SExtractor/SEP Source Extraction Studio.
//!
//! Pure-Rust astrophysical implementation of:
//! 1. **EAZY photometric redshift estimation** (Brammer, van Dokkum & Coppi 2008, ApJ 686, 1503):
//!    non-negative linear combination of rest-frame galaxy templates over `z = 0..15` with
//!    Inoue/Madau IGM attenuation, producing the full normalized posterior `p(z)`, `z_peak`,
//!    `z_med`, 68% credible interval `[z_16, z_84]`, and the `odds` parameter.
//! 2. **SExtractor / SEP 2D source extraction** (Bertin & Arnouts 1996, A&AS 117, 393;
//!    Barbary 2016, JOSS 1, 58): sigma-clipped 2D background mesh + RMS estimation with
//!    3x3 median filtering and bilinear interpolation, connected-component detection
//!    (`detect_thresh` sigma, `min_area`), watershed deblending, Kron radius & Kron flux
//!    (`FLUX_AUTO`), half-light radius (`FLUX_RADIUS` at 50%), and ellipticity catalog.
//! 3. Canonical configuration & script exporters (`zphot.param`, `default.sex`, `run_sep.py`)
//!    and BibTeX citations.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::{BinaryHeap, VecDeque};
use std::process::Command;
use std::time::Duration;

/// Maximum duration for any single external CLI/Python engine availability probe.
const PROBE_TIMEOUT: Duration = Duration::from_millis(2500);

/// Maximum number of user-supplied photometric bands accepted per EAZY request.
const MAX_EAZY_BANDS: usize = 64;
/// Maximum number of user-supplied synthetic sources accepted per SExtractor request.
const MAX_SYNTHETIC_SOURCES: usize = 64;

/// Clamp a floating-point value to `[lo, hi]`, substituting `fallback` if non-finite.
use crate::math_util::finite_clamp;

/// Number of rest-frame SED basis templates in the EAZY engine.
pub const NUM_EAZY_TEMPLATES: usize = 5;

/// Canonical names for the 5 EAZY rest-frame basis templates.
pub const EAZY_TEMPLATE_NAMES: [&str; NUM_EAZY_TEMPLATES] = [
    "Young Starburst (Ly-break + [OIII]/Ha)",
    "Intermediate Star-Forming Disk",
    "Old Quiescent Elliptical (Dn4000)",
    "Dusty Starburst (Av = 2.0)",
    "Post-Starburst (Balmer Break)",
];

/// Single broadband photometric measurement in microjanskys (uJy).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhotometryBand {
    pub band: String,
    pub lambda_um: f64,
    pub flux_ujy: f64,
    pub flux_err_ujy: f64,
}

/// Request parameters for the EAZY photometric redshift solver.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazyRequest {
    /// Preset identifier when `bands` is empty (`jwst_highz_dropout`, `cosmos_lbg_z3`,
    /// `quiescent_balmer_z1_8`, `dusty_starburst_z2_4`, `local_starforming_z0_4`).
    #[serde(default = "default_eazy_preset")]
    pub preset: String,
    /// Optional explicit broadband photometry. When empty, synthesized from `preset`.
    #[serde(default)]
    pub bands: Vec<PhotometryBand>,
    /// Minimum redshift of the grid (clamped to `[0.0, 14.5]`).
    #[serde(default = "default_z_min")]
    pub z_min: f64,
    /// Maximum redshift of the grid (clamped to `[0.5, 15.0]`).
    #[serde(default = "default_z_max")]
    pub z_max: f64,
    /// Redshift step `dz` (clamped to `[0.01, 0.25]`).
    #[serde(default = "default_z_step")]
    pub z_step: f64,
    /// Fractional systematic template error added in quadrature (default `0.03`).
    #[serde(default = "default_sys_err")]
    pub sys_err: f64,
    /// Whether to apply a gentle magnitude-dependent redshift prior.
    #[serde(default)]
    pub apply_prior: bool,
    /// Half-width `dz_odds` around `z_peak` used to integrate the EAZY `odds` parameter.
    #[serde(default = "default_odds_dz")]
    pub odds_dz: f64,
}

fn default_eazy_preset() -> String {
    "jwst_highz_dropout".to_string()
}
fn default_z_min() -> f64 {
    0.0
}
fn default_z_max() -> f64 {
    15.0
}
fn default_z_step() -> f64 {
    0.05
}
fn default_sys_err() -> f64 {
    0.03
}
fn default_odds_dz() -> f64 {
    0.2
}

impl Default for EazyRequest {
    fn default() -> Self {
        Self {
            preset: default_eazy_preset(),
            bands: Vec::new(),
            z_min: default_z_min(),
            z_max: default_z_max(),
            z_step: default_z_step(),
            sys_err: default_sys_err(),
            apply_prior: false,
            odds_dz: default_odds_dz(),
        }
    }
}

/// One redshift grid sample of the EAZY posterior `p(z)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazyPzPoint {
    pub z: f64,
    pub chi2: f64,
    pub p_z: f64,
    pub cdf: f64,
}

/// Observed vs best-fit model photometry for a single band.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazyBandFit {
    pub band: String,
    pub lambda_um: f64,
    pub flux_obs_ujy: f64,
    pub flux_err_ujy: f64,
    pub flux_model_ujy: f64,
    pub residual_sigma: f64,
}

/// Weight of each rest-frame basis template in the best-fit linear combination.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazyTemplateWeight {
    pub name: String,
    pub weight: f64,
    pub fraction: f64,
}

/// Full output of the EAZY photometric redshift solver.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazyResult {
    pub preset: String,
    pub z_true_ref: Option<f64>,
    pub z_peak: f64,
    pub z_med: f64,
    pub z_16: f64,
    pub z_84: f64,
    pub odds: f64,
    pub chi2_min: f64,
    pub chi2_red: f64,
    pub pz_integral: f64,
    pub pz_curve: Vec<EazyPzPoint>,
    pub band_fits: Vec<EazyBandFit>,
    pub template_weights: Vec<EazyTemplateWeight>,
}

/// Specification of a synthetic elliptical galaxy injected into the 2D test field.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyntheticSourceSpec {
    pub x: f64,
    pub y: f64,
    pub peak_flux: f64,
    pub a_px: f64,
    pub b_px: f64,
    pub theta_deg: f64,
    pub sersic_n: f64,
}

/// Request parameters for the SExtractor / SEP 2D source extraction engine.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SextractorRequest {
    /// Image width in pixels (used when `image` is empty; clamped to `[32, 160]`).
    #[serde(default = "default_img_size")]
    pub width: usize,
    /// Image height in pixels (used when `image` is empty; clamped to `[32, 160]`).
    #[serde(default = "default_img_size")]
    pub height: usize,
    /// Optional row-major 2D image (`width * height`). When empty, a realistic synthetic
    /// deep field with sky gradient, noise, isolated galaxies, and a blended pair is generated.
    #[serde(default)]
    pub image: Vec<f64>,
    /// Detection threshold in units of local background RMS (`DETECT_THRESH`).
    #[serde(default = "default_detect_thresh")]
    pub detect_thresh: f64,
    /// Minimum connected pixel area (`DETECT_MINAREA`).
    #[serde(default = "default_min_area")]
    pub min_area: usize,
    /// Background mesh cell size in pixels (`BACK_SIZE`).
    #[serde(default = "default_back_size")]
    pub back_size: usize,
    /// Background mesh median filter size (`BACK_FILTERSIZE`, odd integer `>= 1`).
    #[serde(default = "default_back_filtersize")]
    pub back_filtersize: usize,
    /// Number of deblending sub-thresholds (`DEBLEND_NTHRESH`).
    #[serde(default = "default_deblend_nthresh")]
    pub deblend_nthresh: usize,
    /// Minimum contrast parameter for watershed deblending (`DEBLEND_MINCONT`).
    #[serde(default = "default_deblend_mincont")]
    pub deblend_mincont: f64,
    /// Kron aperture scaling factor (`PHOT_AUTOPARAMS[0]`, default `2.5`).
    #[serde(default = "default_kron_k")]
    pub kron_k: f64,
    /// Minimum Kron aperture radius in units of `a, b` (`PHOT_AUTOPARAMS[1]`, default `3.5`).
    #[serde(default = "default_kron_min_radius")]
    pub kron_min_radius: f64,
    /// Photometric AB magnitude zero-point (`MAG_ZEROPOINT`).
    #[serde(default = "default_mag_zeropoint")]
    pub mag_zeropoint: f64,
    /// Detector gain in e-/ADU for Poisson flux error term.
    #[serde(default = "default_gain")]
    pub gain: f64,
    /// Deterministic PRNG seed for synthetic field generation.
    #[serde(default = "default_seed")]
    pub noise_seed: u64,
    /// Sky noise RMS in ADU for synthetic field generation.
    #[serde(default = "default_sky_rms")]
    pub sky_rms: f64,
    /// Optional custom synthetic sources to inject when `image` is empty.
    #[serde(default)]
    pub synthetic_sources: Vec<SyntheticSourceSpec>,
}

fn default_img_size() -> usize {
    96
}
fn default_detect_thresh() -> f64 {
    2.5
}
fn default_min_area() -> usize {
    5
}
fn default_back_size() -> usize {
    24
}
fn default_back_filtersize() -> usize {
    3
}
fn default_deblend_nthresh() -> usize {
    32
}
fn default_deblend_mincont() -> f64 {
    0.005
}
fn default_kron_k() -> f64 {
    2.5
}
fn default_kron_min_radius() -> f64 {
    3.5
}
fn default_mag_zeropoint() -> f64 {
    28.08
}
fn default_gain() -> f64 {
    2.0
}
fn default_seed() -> u64 {
    42
}
fn default_sky_rms() -> f64 {
    1.2
}

impl Default for SextractorRequest {
    fn default() -> Self {
        Self {
            width: default_img_size(),
            height: default_img_size(),
            image: Vec::new(),
            detect_thresh: default_detect_thresh(),
            min_area: default_min_area(),
            back_size: default_back_size(),
            back_filtersize: default_back_filtersize(),
            deblend_nthresh: default_deblend_nthresh(),
            deblend_mincont: default_deblend_mincont(),
            kron_k: default_kron_k(),
            kron_min_radius: default_kron_min_radius(),
            mag_zeropoint: default_mag_zeropoint(),
            gain: default_gain(),
            noise_seed: default_seed(),
            sky_rms: default_sky_rms(),
            synthetic_sources: Vec::new(),
        }
    }
}

/// One extracted source in the SExtractor / SEP catalog.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExtractedSource {
    pub id: usize,
    pub x: f64,
    pub y: f64,
    pub a_px: f64,
    pub b_px: f64,
    pub theta_deg: f64,
    pub ellipticity: f64,
    pub kron_radius: f64,
    pub kron_a_px: f64,
    pub kron_b_px: f64,
    pub flux_auto: f64,
    pub fluxerr_auto: f64,
    pub mag_auto: f64,
    pub half_light_radius_px: f64,
    pub iso_area_px: usize,
    pub peak_flux: f64,
    pub peak_snr: f64,
    pub deblended: bool,
    pub flags: u32,
}

/// Full output of the SExtractor / SEP 2D source extraction engine.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SextractorResult {
    pub width: usize,
    pub height: usize,
    pub global_back: f64,
    pub global_rms: f64,
    pub mesh_nx: usize,
    pub mesh_ny: usize,
    pub mesh_back: Vec<f64>,
    pub mesh_rms: Vec<f64>,
    pub image: Vec<f64>,
    pub background_2d: Vec<f64>,
    pub sub_image: Vec<f64>,
    pub segmap: Vec<u32>,
    pub sources: Vec<ExtractedSource>,
    pub n_detected: usize,
    pub n_deblended: usize,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
}

/// Combined request for the EAZY Photo-z & SExtractor/SEP Studio endpoint.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct EazySextractorRequest {
    #[serde(default)]
    pub eazy: EazyRequest,
    #[serde(default)]
    pub sextractor: SextractorRequest,
    /// Requested execution engine (`"native_rust"` or `"external_bridge"`).
    /// External bridge gracefully falls back to `"native_rust"` when local binaries are absent.
    #[serde(default = "default_engine_mode")]
    pub engine_mode: String,
}

fn default_engine_mode() -> String {
    "native_rust".to_string()
}

/// Availability metadata for one optional local external astronomy tool.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineCapability {
    pub name: String,
    pub available: bool,
    pub binary_or_module: String,
    pub version_hint: Option<String>,
}

/// Result of probing the local host for optional EAZY, SExtractor, and Python SEP engines.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ExternalEngineProbe {
    pub native_rust_ready: bool,
    pub eazy_cli: EngineCapability,
    pub eazy_py: EngineCapability,
    pub sextractor_cli: EngineCapability,
    pub sep_python: EngineCapability,
}

/// Execution metadata returned with every Dual-Engine toolkit response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EngineExecutionInfo {
    pub requested_mode: String,
    pub active_engine: String,
    pub fallback_reason: Option<String>,
    pub probe: ExternalEngineProbe,
}

/// Exported canonical configuration files and BibTeX references.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazySextractorExports {
    pub zphot_param: String,
    pub default_sex: String,
    pub run_sep_py: String,
    pub bibtex: String,
}

/// Combined response for `POST /api/toolkits/eazy-sextractor/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EazySextractorResponse {
    pub engine: EngineExecutionInfo,
    pub eazy: EazyResult,
    pub sextractor: SextractorResult,
    pub exports: EazySextractorExports,
}

/// Run an allowlisted probe command with a strict wall-clock timeout, killing and reaping on expiry.
fn run_command_with_timeout(
    program: &str,
    args: &[&str],
    timeout: Duration,
) -> Option<crate::subprocess_probe::BoundedProbeOutput> {
    let mut cmd = Command::new(program);
    cmd.args(args);
    crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
    )
    .ok()
}

/// Probe a fixed allowlisted local CLI binary for availability (no shell, no user input).
fn probe_cli_binary(name: &str, candidates: &[&str], arg: &str) -> EngineCapability {
    for &bin in candidates {
        if let Some(output) = run_command_with_timeout(bin, &[arg], PROBE_TIMEOUT) {
            if output.status.success() || !output.stdout.is_empty() || !output.stderr.is_empty() {
                let raw = if !output.stdout.is_empty() {
                    String::from_utf8_lossy(&output.stdout).into_owned()
                } else {
                    String::from_utf8_lossy(&output.stderr).into_owned()
                };
                let first_line = raw
                    .lines()
                    .map(str::trim)
                    .find(|l| !l.is_empty())
                    .map(|s| s.chars().take(80).collect::<String>());
                return EngineCapability {
                    name: name.to_string(),
                    available: true,
                    binary_or_module: bin.to_string(),
                    version_hint: first_line,
                };
            }
        }
    }
    EngineCapability {
        name: name.to_string(),
        available: false,
        binary_or_module: candidates.first().copied().unwrap_or(name).to_string(),
        version_hint: None,
    }
}

/// Probe a fixed allowlisted Python package import for availability (no shell, no user input).
fn probe_python_module(python_exe: &str, name: &str, module: &str) -> EngineCapability {
    let code = match module {
        "sep" => "import sep; print(getattr(sep, '__version__', 'installed'))",
        "eazy" => "import eazy; print(getattr(eazy, '__version__', 'installed'))",
        _ => return EngineCapability {
            name: name.to_string(),
            available: false,
            binary_or_module: module.to_string(),
            version_hint: None,
        },
    };
    if let Some(output) = run_command_with_timeout(python_exe, &["-c", code], PROBE_TIMEOUT) {
        if output.status.success() {
            let ver = String::from_utf8_lossy(&output.stdout)
                .lines()
                .map(str::trim)
                .find(|l| !l.is_empty())
                .map(|s| s.chars().take(64).collect::<String>());
            return EngineCapability {
                name: name.to_string(),
                available: true,
                binary_or_module: format!("python3 -m {module}"),
                version_hint: ver,
            };
        }
    }
    EngineCapability {
        name: name.to_string(),
        available: false,
        binary_or_module: format!("python3 -m {module}"),
        version_hint: None,
    }
}

/// Dynamic detection of optional local EAZY / SExtractor / SEP external engines using a specific
/// Python executable (e.g. from the managed `sed` environment) when provided.
pub fn detect_external_engines_with_python(python_exe: Option<&str>) -> ExternalEngineProbe {
    let py = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("python3");
    ExternalEngineProbe {
        native_rust_ready: true,
        eazy_cli: probe_cli_binary("EAZY CLI", &["eazy"], "-h"),
        eazy_py: probe_python_module(py, "eazy-py", "eazy"),
        sextractor_cli: probe_cli_binary(
            "SExtractor",
            &["source-extractor", "sex", "sextractor"],
            "--version",
        ),
        sep_python: probe_python_module(py, "SEP (Python)", "sep"),
    }
}

/// Dynamic detection of optional local EAZY / SExtractor / SEP external engines on `PATH`.
pub fn detect_external_engines() -> ExternalEngineProbe {
    detect_external_engines_with_python(None)
}

// ============================================================================
// EAZY Photo-z Engine
// ============================================================================

/// Default broadband filter curve centers (HST/ground optical + JWST NIRCam) in microns.
const STANDARD_FILTERS: [(&str, f64); 11] = [
    ("u", 0.365),
    ("g", 0.475),
    ("r", 0.622),
    ("i", 0.763),
    ("F090W", 0.902),
    ("F115W", 1.154),
    ("F150W", 1.501),
    ("F200W", 1.989),
    ("F277W", 2.762),
    ("F356W", 3.568),
    ("F444W", 4.421),
];

/// Evaluate Inoue+14 / Madau (1995) IGM transmission at rest wavelength `lam_rest_um`
/// for a source at redshift `z`.
pub fn igm_transmission(lam_rest_um: f64, z: f64) -> f64 {
    if z <= 1e-4 {
        return 1.0;
    }
    let one_plus_z = 1.0 + z;
    if lam_rest_um < 0.0912 {
        // Lyman-continuum absorption shortward of 912 A.
        let tau_lc = 0.25 * (one_plus_z * one_plus_z * one_plus_z) + 12.0 * (z / one_plus_z);
        return (-tau_lc.min(40.0)).exp();
    }
    if lam_rest_um < 0.1216 {
        // Lyman-alpha & Lyman-beta forest blanketing (Madau 1995, ApJ 441, 18, Eq. 15).
        let lam_obs = lam_rest_um * one_plus_z;
        let z_eff_lya = (lam_obs * (1.0 / 0.1216) - 1.0).max(0.0);
        let tau_lya = 0.0036 * (1.0 + z_eff_lya).powf(3.46);
        let tau_lyb = if lam_rest_um < 0.1026 {
            let z_eff_lyb = (lam_obs * (1.0 / 0.1026) - 1.0).max(0.0);
            0.0017 * (1.0 + z_eff_lyb).powf(3.46)
        } else {
            0.0
        };
        return (-(tau_lya + tau_lyb).min(30.0)).exp();
    }
    1.0
}

#[inline]
fn template_step(x: f64, x0: f64, inv_w: f64) -> f64 {
    let t = -(x - x0) * inv_w;
    if t > 40.0 {
        0.0
    } else if t < -40.0 {
        1.0
    } else {
        1.0 / (1.0 + t.exp())
    }
}

#[inline]
fn template_line_unit(x: f64, x0: f64, inv_sigma: f64) -> f64 {
    let d = (x - x0) * inv_sigma;
    let d2 = d * d;
    if d2 >= 81.0 {
        return 0.0;
    }
    (-0.5 * d2).exp()
}

/// Evaluate all `NUM_EAZY_TEMPLATES` rest-frame templates simultaneously at `lam_um`,
/// sharing a single `l.ln()`, the common Lyman-limit break, emission-line Gaussians,
/// and wavelength ratios (eliminating 7 of 8 redundant `ln()` calls inside `powf()`).
#[inline]
fn evaluate_rest_all_templates_fnu(lam_um: f64) -> [f64; NUM_EAZY_TEMPLATES] {
    const LN10_CALZETTI_FACTOR: f64 = -0.4 * 2.0 / 4.05 * std::f64::consts::LN_10;
    const LN_4: f64 = 2.0 * std::f64::consts::LN_2;
    const LN_INV_030: f64 = 1.203_972_804_325_936_1; // ln(1 / 0.30)
    const LN_INV_2P2: f64 = -0.788_457_360_364_270_3; // ln(1 / 2.2)
    const LN_INV_2P8: f64 = -1.029_619_417_181_158_1; // ln(1 / 2.8)
    const LN_INV_4P5: f64 = -1.504_077_396_776_274_2; // ln(1 / 4.5)
    const LN_INV_2P1: f64 = -0.741_937_344_729_377_3; // ln(1 / 2.1)

    let l = lam_um.max(0.05);
    let ln_l = l.ln();
    let ln_l_025 = ln_l + LN_4;
    let ln_l_030 = ln_l + LN_INV_030;
    let ln_l_2p2 = ln_l + LN_INV_2P2;
    let lyman_break = 0.02 + 0.98 * template_step(l, 0.0912, 1.0 / 0.003);
    let l_025 = l * 4.0; // l / 0.25
    let l_030 = l * (1.0 / 0.30);
    let line_4990 = template_line_unit(l, 0.4990, 1.0 / 0.018);
    let line_6563_w20 = template_line_unit(l, 0.6563, 1.0 / 0.020);

    // 0: Young starburst
    let t0 = {
        let cont = (-0.2 * ln_l_025).exp() * (1.0 + 0.25 * template_step(l, 0.365, 1.0 / 0.015));
        let nir_roll = 1.0 / (1.0 + (1.4 * ln_l_2p2).exp());
        let lines = 0.25 * template_line_unit(l, 0.3727, 1.0 / 0.012)
            + 0.95 * line_4990
            + 0.70 * line_6563_w20;
        lyman_break * (cont * nir_roll + lines)
    };

    // 1: Intermediate star-forming disk
    let t1 = {
        let uv = 0.45 * (0.45 * ln_l_025).exp();
        let opt_break = 1.0 + 1.35 * template_step(l, 0.385, 1.0 / 0.022);
        let h_bump = 1.0 + 0.55 * template_line_unit(l, 1.60, 1.0 / 0.65);
        let nir_roll = 1.0 / (1.0 + (1.7 * (ln_l + LN_INV_2P8)).exp());
        let lines = 0.18 * line_4990 + 0.25 * line_6563_w20;
        lyman_break * (uv * opt_break * h_bump * nir_roll + lines)
    };

    // 2: Old quiescent elliptical
    let t2 = {
        let uv = 0.04 * (1.4 * ln_l_030).exp();
        let dn4000 = 1.0 + 5.8 * template_step(l, 0.400, 1.0 / 0.018);
        let h_bump = 1.0 + 1.15 * template_line_unit(l, 1.62, 1.0 / 0.70);
        let r_nir = l * (1.0 / 2.6);
        let nir_roll = 1.0 / (1.0 + r_nir * r_nir);
        lyman_break * uv * dn4000 * h_bump * nir_roll
    };

    // 3: Dusty starburst
    let t3 = {
        let base = l_030.sqrt().sqrt() * (1.0 + 1.15 * template_step(l, 0.375, 1.0 / 0.020));
        let calzetti_k = (2.659 / l.max(0.12) - 1.857).max(0.0);
        let atten = (LN10_CALZETTI_FACTOR * calzetti_k).exp();
        let h_bump = 1.0 + 0.55 * template_line_unit(l, 1.60, 1.0 / 0.55);
        let warm_dust =
            0.45 * template_step(l, 1.8, 1.0 / 0.55) * (0.8 * ln_l_2p2).exp();
        let lines = 0.22 * line_4990 + 0.55 * template_line_unit(l, 0.6563, 1.0 / 0.022);
        let nir_roll = 1.0 / (1.0 + (1.6 * (ln_l + LN_INV_4P5)).exp());
        lyman_break * (base * atten * h_bump + warm_dust + lines * atten) * nir_roll
    };

    // 4: Post-starburst (E+A)
    let t4 = {
        let uv = 0.30 * l_025.sqrt().sqrt();
        let balmer = 1.0 + 3.4 * template_step(l, 0.365, 1.0 / 0.012);
        let nir_roll = 1.0 / (1.0 + (1.8 * (ln_l + LN_INV_2P1)).exp());
        lyman_break * uv * balmer * nir_roll
    };

    [t0, t1, t2, t3, t4]
}

/// Evaluate rest-frame template flux density `f_nu` (arbitrary normalized units) at rest
/// wavelength `lam_um` (microns) for template index `idx` in `0..NUM_EAZY_TEMPLATES`.
pub fn evaluate_rest_template_fnu(idx: usize, lam_um: f64) -> f64 {
    let l = lam_um.max(0.05);
    let lyman_break = 0.02 + 0.98 * template_step(l, 0.0912, 1.0 / 0.003);

    match idx {
        // 0: Young starburst — blue UV, modest Balmer break, strong [OIII] 5007 & Ha 6563.
        0 => {
            let cont = (l * 4.0).powf(-0.2) * (1.0 + 0.25 * template_step(l, 0.365, 1.0 / 0.015));
            let nir_roll = 1.0 / (1.0 + (l * (1.0 / 2.2)).powf(1.4));
            let lines = 0.25 * template_line_unit(l, 0.3727, 1.0 / 0.012)
                + 0.95 * template_line_unit(l, 0.4990, 1.0 / 0.018)
                + 0.70 * template_line_unit(l, 0.6563, 1.0 / 0.020);
            lyman_break * (cont * nir_roll + lines)
        }
        // 1: Intermediate star-forming disk — moderate Balmer/4000 A break, flat-ish optical.
        1 => {
            let uv = 0.45 * (l * 4.0).powf(0.45);
            let opt_break = 1.0 + 1.35 * template_step(l, 0.385, 1.0 / 0.022);
            let h_bump = 1.0 + 0.55 * template_line_unit(l, 1.60, 1.0 / 0.65);
            let nir_roll = 1.0 / (1.0 + (l * (1.0 / 2.8)).powf(1.7));
            let lines = 0.18 * template_line_unit(l, 0.4990, 1.0 / 0.018)
                + 0.25 * template_line_unit(l, 0.6563, 1.0 / 0.020);
            lyman_break * (uv * opt_break * h_bump * nir_roll + lines)
        }
        // 2: Old quiescent elliptical — strong Dn4000 break, weak UV, prominent 1.6 um H- bump.
        2 => {
            let uv = 0.04 * (l * (1.0 / 0.30)).powf(1.4);
            let dn4000 = 1.0 + 5.8 * template_step(l, 0.400, 1.0 / 0.018);
            let h_bump = 1.0 + 1.15 * template_line_unit(l, 1.62, 1.0 / 0.70);
            let r_nir = l * (1.0 / 2.6);
            let nir_roll = 1.0 / (1.0 + r_nir * r_nir);
            lyman_break * uv * dn4000 * h_bump * nir_roll
        }
        // 3: Dusty starburst (Calzetti-like reddening, Balmer break, attenuated Ha/[OIII], strong rest-NIR).
        3 => {
            const LN10_CALZETTI_FACTOR: f64 = -0.4 * 2.0 / 4.05 * std::f64::consts::LN_10;
            let base = (l * (1.0 / 0.30)).sqrt().sqrt()
                * (1.0 + 1.15 * template_step(l, 0.375, 1.0 / 0.020));
            let calzetti_k = (2.659 / l.max(0.12) - 1.857).max(0.0);
            let atten = (LN10_CALZETTI_FACTOR * calzetti_k).exp();
            let h_bump = 1.0 + 0.55 * template_line_unit(l, 1.60, 1.0 / 0.55);
            let warm_dust =
                0.45 * template_step(l, 1.8, 1.0 / 0.55) * (l * (1.0 / 2.2)).powf(0.8);
            let lines = 0.22 * template_line_unit(l, 0.4990, 1.0 / 0.018)
                + 0.55 * template_line_unit(l, 0.6563, 1.0 / 0.022);
            let nir_roll = 1.0 / (1.0 + (l * (1.0 / 4.5)).powf(1.6));
            lyman_break * (base * atten * h_bump + warm_dust + lines * atten) * nir_roll
        }
        // 4: Post-starburst (E+A) — sharp Balmer break at 3646 A, blue-ish UV, weak lines.
        _ => {
            let uv = 0.30 * (l * 4.0).sqrt().sqrt();
            let balmer = 1.0 + 3.4 * template_step(l, 0.365, 1.0 / 0.012);
            let nir_roll = 1.0 / (1.0 + (l * (1.0 / 2.1)).powf(1.8));
            lyman_break * uv * balmer * nir_roll
        }
    }
}

/// Evaluate redshifted & bandpass-averaged template flux density for all `NUM_EAZY_TEMPLATES`
/// templates simultaneously using a precomputed `inv_1pz = 1.0 / (1.0 + z.max(0.0))`.
#[inline]
fn evaluate_observed_all_templates_fnu_with_inv_1pz(
    lam_obs_um: f64,
    z: f64,
    inv_1pz: f64,
) -> [f64; NUM_EAZY_TEMPLATES] {
    const ONE_PLUS_OFFSETS: [f64; 5] = [0.93, 0.965, 1.0, 1.035, 1.07];
    const WEIGHTS: [f64; 5] = [0.12, 0.24, 0.28, 0.24, 0.12];
    let scale_rest = lam_obs_um * inv_1pz;
    let mut sums = [0.0_f64; NUM_EAZY_TEMPLATES];
    for (&off_fac, &w) in ONE_PLUS_OFFSETS.iter().zip(WEIGHTS.iter()) {
        let lam_rest = scale_rest * off_fac;
        let w_igm = w * igm_transmission(lam_rest, z);
        let f_all = evaluate_rest_all_templates_fnu(lam_rest);
        for k in 0..NUM_EAZY_TEMPLATES {
            sums[k] += w_igm * f_all[k];
        }
    }
    sums
}

/// Evaluate redshifted & bandpass-averaged template flux density for all `NUM_EAZY_TEMPLATES`
/// templates simultaneously in band `lam_obs_um` at redshift `z`, computing `igm_transmission`
/// and shared template sub-expressions once per bandpass sub-sample instead of 5x redundantly.
#[inline]
fn evaluate_observed_all_templates_fnu(lam_obs_um: f64, z: f64) -> [f64; NUM_EAZY_TEMPLATES] {
    evaluate_observed_all_templates_fnu_with_inv_1pz(lam_obs_um, z, 1.0 / (1.0 + z.max(0.0)))
}

/// Evaluate redshifted & bandpass-averaged template flux density in band `lam_obs_um` at redshift `z`.
/// Uses 5-point Gauss-like sub-sampling across a +/-8% bandpass so spectral breaks & emission lines
/// are smoothly integrated rather than aliased.
pub fn evaluate_observed_template_fnu(idx: usize, lam_obs_um: f64, z: f64) -> f64 {
    const ONE_PLUS_OFFSETS: [f64; 5] = [0.93, 0.965, 1.0, 1.035, 1.07];
    const WEIGHTS: [f64; 5] = [0.12, 0.24, 0.28, 0.24, 0.12];
    let scale_rest = lam_obs_um / (1.0 + z.max(0.0));
    let mut sum = 0.0;
    for (&off_fac, &w) in ONE_PLUS_OFFSETS.iter().zip(WEIGHTS.iter()) {
        let lam_rest = scale_rest * off_fac;
        let f_rest = evaluate_rest_template_fnu(idx, lam_rest);
        let t_igm = igm_transmission(lam_rest, z);
        sum += w * f_rest * t_igm;
    }
    sum
}

/// Deterministic preset photometry and reference true redshift.
pub fn preset_eazy_photometry(preset: &str) -> (Vec<PhotometryBand>, f64) {
    let (z_true, weights, snr_scale): (f64, [f64; NUM_EAZY_TEMPLATES], f64) = match preset {
        "cosmos_lbg_z3" => (3.20, [0.85, 0.35, 0.0, 0.10, 0.0], 28.0),
        "quiescent_balmer_z1_8" => (1.80, [0.0, 0.10, 1.15, 0.0, 0.25], 30.0),
        "dusty_starburst_z2_4" => (2.40, [0.15, 0.20, 0.0, 1.30, 0.0], 26.0),
        "local_starforming_z0_4" => (0.40, [0.35, 0.90, 0.15, 0.10, 0.0], 35.0),
        _ => (8.50, [1.20, 0.15, 0.0, 0.0, 0.0], 25.0), // jwst_highz_dropout
    };

    let mut max_flux = 0.0_f64;
    let mut raw_fluxes = Vec::with_capacity(STANDARD_FILTERS.len());
    for &(_name, lam) in &STANDARD_FILTERS {
        let mut f = 0.0;
        for (k, &wk) in weights.iter().enumerate() {
            if wk > 0.0 {
                f += wk * evaluate_observed_template_fnu(k, lam, z_true);
            }
        }
        max_flux = max_flux.max(f);
        raw_fluxes.push(f);
    }

    let norm = if max_flux > 1e-12 {
        1.5 / max_flux
    } else {
        1.0
    };
    let noise_floor = 1.5 / snr_scale;

    let mut rng = LcgRng::new(0xEA27_0001 ^ (z_true.to_bits()));
    let mut bands = Vec::with_capacity(STANDARD_FILTERS.len());
    for (i, &(name, lam)) in STANDARD_FILTERS.iter().enumerate() {
        let f_true = raw_fluxes[i] * norm;
        let err = (noise_floor * noise_floor + (0.03 * f_true).powi(2)).sqrt();
        // Small deterministic noise (0.35 sigma) so presets look observational while preserving exact recovery.
        let jitter = 0.35 * err * rng.normal();
        let flux_obs = f_true + jitter;
        bands.push(PhotometryBand {
            band: name.to_string(),
            lambda_um: lam,
            flux_ujy: flux_obs,
            flux_err_ujy: err,
        });
    }

    (bands, z_true)
}

/// Solve non-negative least squares `min_{c >= 0} || A c - b ||_2^2` for `K = NUM_EAZY_TEMPLATES`
/// using projected coordinate descent with exact 1D updates.
/// Returns `(weights, chi2)`.
fn solve_nnls_k5(a_cols: &[[f64; NUM_EAZY_TEMPLATES]], b: &[f64]) -> ([f64; NUM_EAZY_TEMPLATES], f64) {
    let n = b.len();
    let mut g = [[0.0_f64; NUM_EAZY_TEMPLATES]; NUM_EAZY_TEMPLATES];
    let mut atb = [0.0_f64; NUM_EAZY_TEMPLATES];

    for i in 0..n {
        let row = &a_cols[i];
        let bi = b[i];
        for j in 0..NUM_EAZY_TEMPLATES {
            atb[j] += row[j] * bi;
            for k in j..NUM_EAZY_TEMPLATES {
                g[j][k] += row[j] * row[k];
            }
        }
    }
    for j in 0..NUM_EAZY_TEMPLATES {
        for k in 0..j {
            g[j][k] = g[k][j];
        }
    }

    let mut inv_diag = [0.0_f64; NUM_EAZY_TEMPLATES];
    for j in 0..NUM_EAZY_TEMPLATES {
        if g[j][j] > 1e-24 {
            inv_diag[j] = 1.0 / g[j][j];
        }
    }

    let mut c = [0.0_f64; NUM_EAZY_TEMPLATES];
    for _iter in 0..80 {
        let mut max_delta = 0.0_f64;
        for j in 0..NUM_EAZY_TEMPLATES {
            let inv_d = inv_diag[j];
            if inv_d == 0.0 {
                c[j] = 0.0;
                continue;
            }
            let mut dot = 0.0;
            for k in 0..NUM_EAZY_TEMPLATES {
                if k != j {
                    dot += g[j][k] * c[k];
                }
            }
            let new_cj = ((atb[j] - dot) * inv_d).max(0.0);
            let delta = (new_cj - c[j]).abs();
            if delta > max_delta {
                max_delta = delta;
            }
            c[j] = new_cj;
        }
        if max_delta < 1e-11 {
            break;
        }
    }

    let mut chi2 = 0.0;
    for i in 0..n {
        let mut pred = 0.0;
        for j in 0..NUM_EAZY_TEMPLATES {
            pred += a_cols[i][j] * c[j];
        }
        let r = b[i] - pred;
        chi2 += r * r;
    }

    (c, chi2)
}

/// Gentle Brammer+08-inspired redshift prior `p(z | m)` for optional prior weighting.
#[cfg(test)]
fn eazy_redshift_prior(z: f64, k_mag_approx: f64) -> f64 {
    let z0 = (0.35 + 0.14 * (k_mag_approx - 20.0).clamp(0.0, 10.0)).max(0.2);
    let gamma = 1.4;
    let val = (z.max(1e-3)).powf(gamma) * (-(z / z0).powf(gamma)).exp();
    val.max(1e-8)
}

/// Run the EAZY non-negative linear template combination photo-z solver over `[z_min, z_max]`.
pub fn run_eazy_photoz(req: &EazyRequest) -> EazyResult {
    let (bands, z_true_ref) = if req.bands.is_empty() {
        let (b, zt) = preset_eazy_photometry(&req.preset);
        (b, Some(zt))
    } else {
        let sanitized: Vec<PhotometryBand> = req
            .bands
            .iter()
            .take(MAX_EAZY_BANDS)
            .filter_map(|b| {
                if !b.lambda_um.is_finite() || b.lambda_um <= 0.05 || b.lambda_um > 100.0 {
                    return None;
                }
                let flux_ujy = if b.flux_ujy.is_finite() {
                    b.flux_ujy.clamp(-1e9, 1e9)
                } else {
                    0.0
                };
                let flux_err_ujy = if b.flux_err_ujy.is_finite() && b.flux_err_ujy.abs() > 1e-9 {
                    b.flux_err_ujy.abs().clamp(1e-6, 1e9)
                } else {
                    1.0
                };
                Some(PhotometryBand {
                    band: b.band.chars().take(24).collect(),
                    lambda_um: b.lambda_um,
                    flux_ujy,
                    flux_err_ujy,
                })
            })
            .collect();
        if sanitized.is_empty() {
            let (b, zt) = preset_eazy_photometry(&req.preset);
            (b, Some(zt))
        } else {
            (sanitized, None)
        }
    };

    let z_min = finite_clamp(req.z_min, 0.0, 14.5, default_z_min());
    let z_max = finite_clamp(req.z_max, z_min + 0.5, 15.0, default_z_max());
    let z_step = finite_clamp(req.z_step, 0.01, 0.25, default_z_step());
    let sys_err = finite_clamp(req.sys_err, 0.0, 0.5, default_sys_err());
    let odds_dz = finite_clamp(req.odds_dz, 0.02, 2.0, default_odds_dz());

    let n_steps = (((z_max - z_min) / z_step).round() as usize).clamp(10, 1500);
    let actual_step = (z_max - z_min) / (n_steps as f64);

    let n_bands = bands.len().max(1);
    let mut inv_sigmas = Vec::with_capacity(n_bands);
    let mut b_vec = Vec::with_capacity(n_bands);
    let mut ref_flux = 1.0_f64;
    for band in &bands {
        let sig_raw = band.flux_err_ujy.abs().max(1e-6);
        let sig_tot = (sig_raw * sig_raw + (sys_err * band.flux_ujy.abs()).powi(2)).sqrt();
        inv_sigmas.push(1.0 / sig_tot);
        b_vec.push(band.flux_ujy / sig_tot);
        if (band.lambda_um - 2.0).abs() < 0.6 && band.flux_ujy > 0.0 {
            ref_flux = band.flux_ujy;
        }
    }
    // Approximate K-band AB magnitude from flux in uJy: m_AB = 23.9 - 2.5 log10(f_uJy).
    let k_mag_approx = 23.9 - 2.5 * ref_flux.max(1e-4).log10();

    let grid_results: Vec<(f64, f64)> = (0..=n_steps)
        .into_par_iter()
        .map_init(
            || vec![[0.0_f64; NUM_EAZY_TEMPLATES]; bands.len()],
            |a_cols, s| {
                let z = z_min + (s as f64) * actual_step;
                let inv_1pz = 1.0 / (1.0 + z.max(0.0));
                for (i, band) in bands.iter().enumerate() {
                    let inv_s = inv_sigmas[i];
                    let f_all =
                        evaluate_observed_all_templates_fnu_with_inv_1pz(band.lambda_um, z, inv_1pz);
                    for k in 0..NUM_EAZY_TEMPLATES {
                        a_cols[i][k] = f_all[k] * inv_s;
                    }
                }
                let (_weights, chi2) = solve_nnls_k5(a_cols, &b_vec);
                (z, chi2)
            },
        )
        .collect();

    let mut zs = Vec::with_capacity(n_steps + 1);
    let mut chi2s = Vec::with_capacity(n_steps + 1);
    let mut chi2_min = f64::INFINITY;
    let mut best_idx = 0usize;

    for (s, (z, chi2)) in grid_results.into_iter().enumerate() {
        if chi2 < chi2_min {
            chi2_min = chi2;
            best_idx = s;
        }
        zs.push(z);
        chi2s.push(chi2);
    }

    // Build unnormalized posterior p(z) = exp(-0.5 * (chi2 - chi2_min)) * prior(z).
    let z0_prior = (0.35 + 0.14 * (k_mag_approx - 20.0).clamp(0.0, 10.0)).max(0.2);
    let inv_z0_pow_gamma = z0_prior.powf(-1.4);
    let mut unnorm = Vec::with_capacity(zs.len());
    for i in 0..zs.len() {
        let dl = -0.5 * (chi2s[i] - chi2_min);
        let like = if dl < -700.0 { 0.0 } else { dl.exp() };
        let prior = if req.apply_prior {
            let z_val = zs[i];
            let z_g = z_val.max(1e-3).powf(1.4);
            let exp_arg = if z_val > 1e-3 {
                z_g * inv_z0_pow_gamma
            } else {
                z_val.max(0.0).powf(1.4) * inv_z0_pow_gamma
            };
            (z_g * (-exp_arg).exp()).max(1e-8)
        } else {
            1.0
        };
        unnorm.push(like * prior);
    }

    // Trapezoidal normalization so integral p(z) dz == 1.
    let mut area = 0.0;
    for i in 0..zs.len() - 1 {
        area += 0.5 * (unnorm[i] + unnorm[i + 1]) * (zs[i + 1] - zs[i]);
    }
    let norm_factor = if area > 1e-30 { 1.0 / area } else { 1.0 };

    let mut pz = Vec::with_capacity(zs.len());
    let mut cdf = Vec::with_capacity(zs.len());
    let mut cum = 0.0;
    let mut peak_idx = best_idx;
    let mut peak_val = -1.0_f64;

    for i in 0..zs.len() {
        let p = unnorm[i] * norm_factor;
        if p > peak_val {
            peak_val = p;
            peak_idx = i;
        }
        if i > 0 {
            cum += 0.5 * (pz[i - 1] + p) * (zs[i] - zs[i - 1]);
        }
        pz.push(p);
        cdf.push(cum.clamp(0.0, 1.0));
    }
    if let Some(last) = cdf.last_mut() {
        *last = 1.0;
    }

    // Parabolic refinement around peak_idx for smooth z_peak.
    let z_peak = if peak_idx > 0 && peak_idx + 1 < zs.len() {
        let y0 = pz[peak_idx - 1];
        let y1 = pz[peak_idx];
        let y2 = pz[peak_idx + 1];
        let denom = y0 - 2.0 * y1 + y2;
        if denom.abs() > 1e-18 && denom < 0.0 {
            let delta = 0.5 * (y0 - y2) / denom;
            (zs[peak_idx] + delta.clamp(-0.5, 0.5) * actual_step).clamp(z_min, z_max)
        } else {
            zs[peak_idx]
        }
    } else {
        zs[peak_idx]
    };

    let quantile = |q: f64| -> f64 {
        let pos = cdf.partition_point(|&c| c < q);
        if pos == 0 {
            return zs[0];
        }
        if pos >= cdf.len() {
            return *zs.last().unwrap_or(&z_peak);
        }
        let i = pos - 1;
        let dc = cdf[i + 1] - cdf[i];
        if dc <= 1e-15 {
            return zs[i];
        }
        let t = ((q - cdf[i]) / dc).clamp(0.0, 1.0);
        zs[i] + t * (zs[i + 1] - zs[i])
    };

    let z_16 = quantile(0.15865);
    let z_med = quantile(0.5);
    let z_84 = quantile(0.84135);

    // Integrate odds = \int_{z_peak - odds_dz}^{z_peak + odds_dz} p(z) dz via piecewise linear CDF.
    let eval_cdf = |z_q: f64| -> f64 {
        if z_q <= zs[0] {
            return 0.0;
        }
        if z_q >= zs[zs.len() - 1] {
            return 1.0;
        }
        let pos = ((z_q - z_min) / actual_step).floor() as usize;
        let idx = pos.min(zs.len() - 2);
        let t = ((z_q - zs[idx]) / (zs[idx + 1] - zs[idx])).clamp(0.0, 1.0);
        cdf[idx] + t * (cdf[idx + 1] - cdf[idx])
    };
    let odds = (eval_cdf(z_peak + odds_dz) - eval_cdf(z_peak - odds_dz)).clamp(0.0, 1.0);

    // Best-fit SED model fluxes at z_peak (re-solve NNLS at refined z_peak and reuse template fluxes).
    let mut a_cols = vec![[0.0_f64; NUM_EAZY_TEMPLATES]; bands.len()];
    let mut f_peak_all = Vec::with_capacity(bands.len());
    for (i, band) in bands.iter().enumerate() {
        let inv_s = inv_sigmas[i];
        let f_all = evaluate_observed_all_templates_fnu(band.lambda_um, z_peak);
        f_peak_all.push(f_all);
        for k in 0..NUM_EAZY_TEMPLATES {
            a_cols[i][k] = f_all[k] * inv_s;
        }
    }
    let (best_weights, chi2_peak) = solve_nnls_k5(&a_cols, &b_vec);
    let chi2_final = chi2_peak.min(chi2_min);
    let dof = (bands.len().saturating_sub(2)).max(1) as f64;
    let chi2_red = chi2_final / dof;

    let mut band_fits = Vec::with_capacity(bands.len());
    for (i, band) in bands.iter().enumerate() {
        let f_all = &f_peak_all[i];
        let mut f_mod = 0.0;
        for k in 0..NUM_EAZY_TEMPLATES {
            f_mod += best_weights[k] * f_all[k];
        }
        let residual_sigma = (band.flux_ujy - f_mod) * inv_sigmas[i];
        band_fits.push(EazyBandFit {
            band: band.band.clone(),
            lambda_um: band.lambda_um,
            flux_obs_ujy: band.flux_ujy,
            flux_err_ujy: band.flux_err_ujy,
            flux_model_ujy: f_mod,
            residual_sigma,
        });
    }

    let weight_sum: f64 = best_weights.iter().sum();
    let template_weights = best_weights
        .iter()
        .enumerate()
        .map(|(k, &w)| EazyTemplateWeight {
            name: EAZY_TEMPLATE_NAMES[k].to_string(),
            weight: w,
            fraction: if weight_sum > 1e-18 {
                w / weight_sum
            } else {
                0.0
            },
        })
        .collect();

    let mut pz_integral = 0.0;
    for i in 0..zs.len() - 1 {
        pz_integral += 0.5 * (pz[i] + pz[i + 1]) * (zs[i + 1] - zs[i]);
    }

    let pz_curve = zs
        .iter()
        .enumerate()
        .map(|(i, &z)| EazyPzPoint {
            z,
            chi2: chi2s[i],
            p_z: pz[i],
            cdf: cdf[i],
        })
        .collect();

    EazyResult {
        preset: req.preset.clone(),
        z_true_ref,
        z_peak,
        z_med,
        z_16,
        z_84,
        odds,
        chi2_min: chi2_final,
        chi2_red,
        pz_integral,
        pz_curve,
        band_fits,
        template_weights,
    }
}

// ============================================================================
// SExtractor / SEP 2D Source Extraction Engine
// ============================================================================

/// Deterministic LCG + Box-Muller PRNG (zero external RNG dependencies).
struct LcgRng {
    state: u64,
    spare: Option<f64>,
}

impl LcgRng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
            spare: None,
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self
            .state
            .wrapping_mul(6364136223846793005)
            .wrapping_add(1442695040888963407);
        self.state
    }

    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        (bits as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn normal(&mut self) -> f64 {
        if let Some(s) = self.spare.take() {
            return s;
        }
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        let r = (-2.0 * u1.ln()).sqrt();
        let theta = 2.0 * std::f64::consts::PI * u2;
        self.spare = Some(r * theta.sin());
        r * theta.cos()
    }
}

/// Default synthetic deep-field source layout (4 isolated galaxies + 1 close blended pair).
pub fn default_synthetic_sources(width: usize, height: usize) -> Vec<SyntheticSourceSpec> {
    let sx = (width as f64) / 96.0;
    let sy = (height as f64) / 96.0;
    vec![
        // Bright elongated spiral
        SyntheticSourceSpec {
            x: 24.0 * sx,
            y: 26.0 * sy,
            peak_flux: 42.0,
            a_px: 3.8 * sx,
            b_px: 2.0 * sy,
            theta_deg: 32.0,
            sersic_n: 1.0,
        },
        // Compact high-z dropout source
        SyntheticSourceSpec {
            x: 72.0 * sx,
            y: 22.0 * sy,
            peak_flux: 28.0,
            a_px: 2.1 * sx,
            b_px: 1.9 * sy,
            theta_deg: -15.0,
            sersic_n: 1.0,
        },
        // Close blended pair (component A)
        SyntheticSourceSpec {
            x: 48.0 * sx,
            y: 54.0 * sy,
            peak_flux: 36.0,
            a_px: 2.8 * sx,
            b_px: 2.2 * sy,
            theta_deg: 18.0,
            sersic_n: 1.0,
        },
        // Close blended pair (component B, ~7 px away -> overlaps isophote, tests watershed deblending)
        SyntheticSourceSpec {
            x: 55.5 * sx,
            y: 57.5 * sy,
            peak_flux: 26.0,
            a_px: 2.3 * sx,
            b_px: 1.8 * sy,
            theta_deg: -40.0,
            sersic_n: 1.0,
        },
        // Faint extended elliptical
        SyntheticSourceSpec {
            x: 22.0 * sx,
            y: 74.0 * sy,
            peak_flux: 18.0,
            a_px: 3.4 * sx,
            b_px: 2.4 * sy,
            theta_deg: -58.0,
            sersic_n: 1.0,
        },
        // Edge-distant star-like compact source
        SyntheticSourceSpec {
            x: 76.0 * sx,
            y: 72.0 * sy,
            peak_flux: 32.0,
            a_px: 1.9 * sx,
            b_px: 1.8 * sy,
            theta_deg: 0.0,
            sersic_n: 1.0,
        },
    ]
}

/// Synthesize a 2D astronomical image with smooth tilted sky background, Gaussian noise,
/// and elliptical galaxy profiles.
pub fn synthesize_2d_field(
    width: usize,
    height: usize,
    sources: &[SyntheticSourceSpec],
    sky_rms: f64,
    seed: u64,
) -> Vec<f64> {
    let mut rng = LcgRng::new(seed);
    let mut img = vec![0.0_f64; width * height];
    let inv_wf = 1.0 / (width.max(1) as f64);
    let inv_hf = 1.0 / (height.max(1) as f64);

    // Background pedestal + gentle 2D gradient + Gaussian noise.
    for y in 0..height {
        let yn = (y as f64) * inv_hf;
        let base_y = 100.0 - 4.0 * yn;
        let slope_x = 6.0 + 2.5 * yn;
        let row = y * width;
        for x in 0..width {
            let xn = (x as f64) * inv_wf;
            let sky = base_y + slope_x * xn;
            img[row + x] = sky + sky_rms * rng.normal();
        }
    }

    // Add elliptical Gaussian / Sersic profiles.
    for src in sources {
        let (sin_t, cos_t) = src.theta_deg.to_radians().sin_cos();
        let a = src.a_px.max(0.6);
        let b = src.b_px.max(0.6);
        let inv_a = 1.0 / a;
        let inv_b = 1.0 / b;
        let cos_a = cos_t * inv_a;
        let sin_a = sin_t * inv_a;
        let neg_sin_b = -sin_t * inv_b;
        let cos_b = cos_t * inv_b;
        let n = src.sersic_n.clamp(0.5, 4.0);
        let bn = 1.9992 * n - 0.3271;
        let inv_n = 1.0 / n;
        let half_inv_n = 0.5 * inv_n;
        let is_exp = (inv_n - 1.0).abs() < 1.0e-12;
        let is_gauss = (inv_n - 2.0).abs() < 1.0e-12;
        let is_n2 = (inv_n - 0.5).abs() < 1.0e-12;
        let r_cut = (5.0 * a.max(b)).ceil() as isize;
        let x0 = src.x.round() as isize;
        let y0 = src.y.round() as isize;
        let py_lo = (y0 - r_cut).max(0) as usize;
        let py_hi = (y0 + r_cut).min(height as isize - 1);
        let px_lo = (x0 - r_cut).max(0) as usize;
        let px_hi = (x0 + r_cut).min(width as isize - 1);
        if py_hi < py_lo as isize || px_hi < px_lo as isize {
            continue;
        }

        for py in py_lo..=(py_hi as usize) {
            let ry = (py as f64) - src.y;
            let ry_sin_a = ry * sin_a;
            let ry_cos_b = ry * cos_b;
            let row = py * width;
            for px in px_lo..=(px_hi as usize) {
                let rx = (px as f64) - src.x;
                let u = rx * cos_a + ry_sin_a;
                let v = rx * neg_sin_b + ry_cos_b;
                let r2 = u * u + v * v;
                let r_pow = if is_gauss {
                    r2
                } else if is_exp {
                    r2.sqrt()
                } else if is_n2 {
                    r2.sqrt().sqrt()
                } else {
                    r2.powf(half_inv_n)
                };
                let arg = bn * r_pow;
                if arg < 40.0 {
                    img[row + px] += src.peak_flux * (-arg).exp();
                }
            }
        }
    }

    img
}

fn median_of_slice(vals: &mut [f64]) -> f64 {
    let n = vals.len();
    if n == 0 {
        return 0.0;
    }
    let mid = n / 2;
    let (_, &mut upper, _) = vals.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
    if n % 2 == 1 {
        upper
    } else {
        let lower = vals[..mid]
            .iter()
            .copied()
            .max_by(|a, b| a.total_cmp(b))
            .unwrap_or(upper);
        0.5 * (lower + upper)
    }
}

/// Reusable scratch buffers for zero-allocation sigma-clipped background estimation across mesh cells.
struct SigmaClipScratch {
    active: Vec<f64>,
    scratch: Vec<f64>,
    devs: Vec<f64>,
}

impl SigmaClipScratch {
    fn with_capacity(cap: usize) -> Self {
        Self {
            active: Vec::with_capacity(cap),
            scratch: Vec::with_capacity(cap),
            devs: Vec::with_capacity(cap),
        }
    }
}

/// Iterative 3-sigma clipped background & RMS estimator (SExtractor / SEP mesh cell)
/// reusing caller-provided scratch buffers.
fn sigma_clipped_back_rms_with_scratch(pixels: &[f64], buf: &mut SigmaClipScratch) -> (f64, f64) {
    if pixels.is_empty() {
        return (0.0, 1.0);
    }
    buf.active.clear();
    buf.active.extend(pixels.iter().copied().filter(|v| v.is_finite()));
    if buf.active.is_empty() {
        return (0.0, 1.0);
    }

    let mut med = 0.0;

    for _ in 0..4 {
        buf.scratch.clear();
        buf.scratch.extend_from_slice(&buf.active);
        med = median_of_slice(&mut buf.scratch);
        buf.devs.clear();
        buf.devs.extend(buf.active.iter().map(|&v| (v - med).abs()));
        let mad = median_of_slice(&mut buf.devs);
        let sigma = (1.4826 * mad).max(1e-6);
        let lo = med - 3.0 * sigma;
        let hi = med + 3.0 * sigma;
        let keep_count = buf.active.iter().filter(|&&v| v >= lo && v <= hi).count();
        if keep_count == buf.active.len() || keep_count < 4 {
            break;
        }
        buf.active.retain(|&v| v >= lo && v <= hi);
    }

    let mean = buf.active.iter().sum::<f64>() / (buf.active.len() as f64);
    let var = buf
        .active
        .iter()
        .map(|&v| (v - mean).powi(2))
        .sum::<f64>()
        / (buf.active.len().max(1) as f64);
    let std_rms = var.sqrt().max(1e-6);

    // SExtractor mode estimator when moderately skewed; fall back to median otherwise.
    let mode = if (mean - med).abs() / std_rms <= 0.3 {
        2.5 * med - 1.5 * mean
    } else {
        med
    };
    (mode, std_rms)
}

/// 2D median filter of size `k x k` (odd `k`) on a coarse mesh.
fn median_filter_mesh(mesh: &[f64], nx: usize, ny: usize, k: usize) -> Vec<f64> {
    let half = (k / 2) as isize;
    let mut out = vec![0.0_f64; nx * ny];
    let mut buf = Vec::with_capacity(k * k);
    for my in 0..ny {
        for mx in 0..nx {
            buf.clear();
            for dy in -half..=half {
                let yy = (my as isize + dy).clamp(0, (ny as isize) - 1) as usize;
                for dx in -half..=half {
                    let xx = (mx as isize + dx).clamp(0, (nx as isize) - 1) as usize;
                    buf.push(mesh[yy * nx + xx]);
                }
            }
            out[my * nx + mx] = median_of_slice(&mut buf);
        }
    }
    out
}

/// Bilinearly interpolate coarse mesh `(nx, ny)` back to full `(width, height)` image.
#[cfg(test)]
fn bilinear_upsample_mesh(
    mesh: &[f64],
    nx: usize,
    ny: usize,
    width: usize,
    height: usize,
    back_size: usize,
) -> Vec<f64> {
    let mut out = vec![0.0_f64; width * height];
    let inv_bs = 1.0 / (back_size.max(1) as f64);
    let max_x = nx.saturating_sub(1) as f64;
    let max_y = ny.saturating_sub(1) as f64;

    // Precompute x-axis interpolation indices and weights once outside the y loop.
    let mut x_interp = Vec::with_capacity(width);
    for x in 0..width {
        let fx = ((x as f64 + 0.5) * inv_bs - 0.5).clamp(0.0, max_x);
        let x0 = fx.floor() as usize;
        let x1 = (x0 + 1).min(nx - 1);
        let tx = fx - (x0 as f64);
        x_interp.push((x0, x1, tx, 1.0 - tx));
    }

    for y in 0..height {
        let fy = ((y as f64 + 0.5) * inv_bs - 0.5).clamp(0.0, max_y);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(ny - 1);
        let ty = fy - (y0 as f64);
        let one_minus_ty = 1.0 - ty;
        let row0 = y0 * nx;
        let row1 = y1 * nx;
        let out_row = y * width;
        for (x, &(x0, x1, tx, one_minus_tx)) in x_interp.iter().enumerate() {
            let top = mesh[row0 + x0] * one_minus_tx + mesh[row0 + x1] * tx;
            let bot = mesh[row1 + x0] * one_minus_tx + mesh[row1 + x1] * tx;
            out[out_row + x] = top * one_minus_ty + bot * ty;
        }
    }
    out
}

/// Fused bilinear upsampling of two identically shaped coarse meshes (`mesh_a`, `mesh_b`),
/// sharing x/y interpolation indices and weights in a single pass.
fn bilinear_upsample_mesh_pair(
    mesh_a: &[f64],
    mesh_b: &[f64],
    nx: usize,
    ny: usize,
    width: usize,
    height: usize,
    back_size: usize,
) -> (Vec<f64>, Vec<f64>) {
    let n_pix = width * height;
    let mut out_a = vec![0.0_f64; n_pix];
    let mut out_b = vec![0.0_f64; n_pix];
    let inv_bs = 1.0 / (back_size.max(1) as f64);
    let max_x = nx.saturating_sub(1) as f64;
    let max_y = ny.saturating_sub(1) as f64;

    let mut x_interp = Vec::with_capacity(width);
    for x in 0..width {
        let fx = ((x as f64 + 0.5) * inv_bs - 0.5).clamp(0.0, max_x);
        let x0 = fx.floor() as usize;
        let x1 = (x0 + 1).min(nx - 1);
        let tx = fx - (x0 as f64);
        x_interp.push((x0, x1, tx, 1.0 - tx));
    }

    for y in 0..height {
        let fy = ((y as f64 + 0.5) * inv_bs - 0.5).clamp(0.0, max_y);
        let y0 = fy.floor() as usize;
        let y1 = (y0 + 1).min(ny - 1);
        let ty = fy - (y0 as f64);
        let one_minus_ty = 1.0 - ty;
        let row0 = y0 * nx;
        let row1 = y1 * nx;
        let out_row = y * width;
        for (x, &(x0, x1, tx, one_minus_tx)) in x_interp.iter().enumerate() {
            let i00 = row0 + x0;
            let i01 = row0 + x1;
            let i10 = row1 + x0;
            let i11 = row1 + x1;
            let top_a = mesh_a[i00] * one_minus_tx + mesh_a[i01] * tx;
            let bot_a = mesh_a[i10] * one_minus_tx + mesh_a[i11] * tx;
            out_a[out_row + x] = top_a * one_minus_ty + bot_a * ty;

            let top_b = mesh_b[i00] * one_minus_tx + mesh_b[i01] * tx;
            let bot_b = mesh_b[i10] * one_minus_tx + mesh_b[i11] * tx;
            out_b[out_row + x] = top_b * one_minus_ty + bot_b * ty;
        }
    }
    (out_a, out_b)
}

/// Apply standard SExtractor 3x3 Gaussian convolution kernel `[1,2,1; 2,4,2; 1,2,1]/16`
/// for matched-filter detection.
fn convolve_3x3_gaussian(img: &[f64], width: usize, height: usize) -> Vec<f64> {
    let mut out = vec![0.0_f64; width * height];
    if width == 0 || height == 0 {
        return out;
    }
    const W_CORNER: f64 = 1.0 / 16.0;
    const W_EDGE: f64 = 2.0 / 16.0;
    const W_CENTER: f64 = 4.0 / 16.0;

    // Fast branchless interior pass (no clamping needed for 1..height-1, 1..width-1).
    if width >= 3 && height >= 3 {
        for y in 1..(height - 1) {
            let r_prev = (y - 1) * width;
            let r_curr = y * width;
            let r_next = (y + 1) * width;
            for x in 1..(width - 1) {
                let corners = img[r_prev + x - 1]
                    + img[r_prev + x + 1]
                    + img[r_next + x - 1]
                    + img[r_next + x + 1];
                let edges =
                    img[r_prev + x] + img[r_curr + x - 1] + img[r_curr + x + 1] + img[r_next + x];
                out[r_curr + x] = W_CORNER * corners + W_EDGE * edges + W_CENTER * img[r_curr + x];
            }
        }
    }

    // Border pixels with replicate clamping.
    let eval_clamped = |x: usize, y: usize| -> f64 {
        let y_prev = y.saturating_sub(1) * width;
        let y_curr = y * width;
        let y_next = (y + 1).min(height - 1) * width;
        let x_prev = x.saturating_sub(1);
        let x_next = (x + 1).min(width - 1);
        let corners = img[y_prev + x_prev]
            + img[y_prev + x_next]
            + img[y_next + x_prev]
            + img[y_next + x_next];
        let edges =
            img[y_prev + x] + img[y_curr + x_prev] + img[y_curr + x_next] + img[y_next + x];
        W_CORNER * corners + W_EDGE * edges + W_CENTER * img[y_curr + x]
    };

    for x in 0..width {
        out[x] = eval_clamped(x, 0);
        if height > 1 {
            out[(height - 1) * width + x] = eval_clamped(x, height - 1);
        }
    }
    if height > 2 {
        for y in 1..(height - 1) {
            out[y * width] = eval_clamped(0, y);
            if width > 1 {
                out[y * width + (width - 1)] = eval_clamped(width - 1, y);
            }
        }
    }
    out
}

/// Priority-queue item for deterministic max-flux watershed deblending.
#[derive(Copy, Clone, Debug)]
struct WatershedItem {
    flux: f64,
    idx: usize,
    label: usize,
}

impl PartialEq for WatershedItem {
    fn eq(&self, other: &Self) -> bool {
        self.idx == other.idx && self.label == other.label
    }
}
impl Eq for WatershedItem {}

impl PartialOrd for WatershedItem {
    fn partial_cmp(&self, other: &Self) -> Option<std::cmp::Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for WatershedItem {
    fn cmp(&self, other: &Self) -> std::cmp::Ordering {
        self.flux
            .total_cmp(&other.flux)
            .then_with(|| other.idx.cmp(&self.idx))
    }
}

/// Bilinearly resample a 2D image from `(src_w, src_h)` to `(dst_w, dst_h)`.
fn resample_bilinear(
    src: &[f64],
    src_w: usize,
    src_h: usize,
    dst_w: usize,
    dst_h: usize,
) -> Vec<f64> {
    let mut out = vec![0.0_f64; dst_w * dst_h];
    if src_w == 0 || src_h == 0 || dst_w == 0 || dst_h == 0 {
        return out;
    }
    let sx = if dst_w > 1 {
        (src_w as f64 - 1.0) / (dst_w as f64 - 1.0)
    } else {
        0.0
    };
    let sy = if dst_h > 1 {
        (src_h as f64 - 1.0) / (dst_h as f64 - 1.0)
    } else {
        0.0
    };
    for y in 0..dst_h {
        let fy = (y as f64) * sy;
        let y0 = (fy.floor() as usize).min(src_h - 1);
        let y1 = (y0 + 1).min(src_h - 1);
        let wy = fy - (y0 as f64);
        let row0 = y0 * src_w;
        let row1 = y1 * src_w;
        let out_row = y * dst_w;
        for x in 0..dst_w {
            let fx = (x as f64) * sx;
            let x0 = (fx.floor() as usize).min(src_w - 1);
            let x1 = (x0 + 1).min(src_w - 1);
            let wx = fx - (x0 as f64);
            let v00 = src[row0 + x0];
            let v10 = src[row0 + x1];
            let v01 = src[row1 + x0];
            let v11 = src[row1 + x1];
            let top = v00 + wx * (v10 - v00);
            let bot = v01 + wx * (v11 - v01);
            out[out_row + x] = top + wy * (bot - top);
        }
    }
    out
}

/// Run the SExtractor / SEP 2D background, detection, watershed deblending, and Kron photometry engine.
pub fn run_sextractor_sep(req: &SextractorRequest) -> SextractorResult {
    let width = req.width.clamp(32, 160);
    let height = req.height.clamp(32, 160);
    let detect_thresh = finite_clamp(req.detect_thresh, 0.5, 25.0, default_detect_thresh());
    let min_area = req.min_area.clamp(1, 200);
    let back_size = req.back_size.clamp(8, width.min(height));
    let back_filtersize = (req.back_filtersize.clamp(1, 7) | 1).min(7);
    let deblend_mincont = finite_clamp(req.deblend_mincont, 0.0, 1.0, default_deblend_mincont());
    let kron_k = finite_clamp(req.kron_k, 1.0, 5.0, default_kron_k());
    let kron_min_radius = finite_clamp(req.kron_min_radius, 1.0, 6.0, default_kron_min_radius());
    let gain = finite_clamp(req.gain, 0.01, 1e6, default_gain());
    let sky_rms = finite_clamp(req.sky_rms, 0.05, 1e4, default_sky_rms());
    let mag_zeropoint = finite_clamp(req.mag_zeropoint, -50.0, 50.0, default_mag_zeropoint());

    let mut warnings: Vec<String> = Vec::new();
    let expected_raw_len = req.width.checked_mul(req.height);
    let image = if !req.image.is_empty() && expected_raw_len == Some(req.image.len()) {
        let sanitized: Vec<f64> = req
            .image
            .iter()
            .map(|&v| if v.is_finite() { v.clamp(-1e9, 1e9) } else { 0.0 })
            .collect();
        if req.width == width && req.height == height {
            sanitized
        } else {
            warnings.push(format!(
                "Resampled custom image from {}x{} to {}x{} to fit native Rust SExtractor bounds [32, 160].",
                req.width, req.height, width, height
            ));
            resample_bilinear(&sanitized, req.width, req.height, width, height)
        }
    } else {
        if !req.image.is_empty() {
            warnings.push(format!(
                "Custom image length ({}) did not match requested dimensions ({}x{}); falling back to synthetic preview field ({}x{}).",
                req.image.len(), req.width, req.height, width, height
            ));
        }
        let srcs: Vec<SyntheticSourceSpec> = if req.synthetic_sources.is_empty() {
            default_synthetic_sources(width, height)
        } else {
            req.synthetic_sources
                .iter()
                .take(MAX_SYNTHETIC_SOURCES)
                .map(|s| SyntheticSourceSpec {
                    x: finite_clamp(s.x, 0.0, width as f64, width as f64 * 0.5),
                    y: finite_clamp(s.y, 0.0, height as f64, height as f64 * 0.5),
                    peak_flux: finite_clamp(s.peak_flux, 0.1, 1e6, 20.0),
                    a_px: finite_clamp(s.a_px, 0.5, 30.0, 2.5),
                    b_px: finite_clamp(s.b_px, 0.5, 30.0, 2.0),
                    theta_deg: finite_clamp(s.theta_deg, -180.0, 180.0, 0.0),
                    sersic_n: finite_clamp(s.sersic_n, 0.3, 6.0, 1.0),
                })
                .collect()
        };
        synthesize_2d_field(width, height, &srcs, sky_rms, req.noise_seed)
    };

    // 1. 2D background mesh + RMS estimation
    let mesh_nx = width.div_ceil(back_size).max(1);
    let mesh_ny = height.div_ceil(back_size).max(1);
    let mut raw_back = vec![0.0_f64; mesh_nx * mesh_ny];
    let mut raw_rms = vec![1.0_f64; mesh_nx * mesh_ny];

    let mut cell = Vec::with_capacity(back_size * back_size);
    let mut clip_scratch = SigmaClipScratch::with_capacity(back_size * back_size);
    for my in 0..mesh_ny {
        let y0 = my * back_size;
        let y1 = (y0 + back_size).min(height);
        for mx in 0..mesh_nx {
            let x0 = mx * back_size;
            let x1 = (x0 + back_size).min(width);
            cell.clear();
            for y in y0..y1 {
                let row = y * width;
                cell.extend_from_slice(&image[row + x0..row + x1]);
            }
            let (b, r) = sigma_clipped_back_rms_with_scratch(&cell, &mut clip_scratch);
            raw_back[my * mesh_nx + mx] = b;
            raw_rms[my * mesh_nx + mx] = r;
        }
    }

    let mesh_back = median_filter_mesh(&raw_back, mesh_nx, mesh_ny, back_filtersize);
    let mesh_rms = median_filter_mesh(&raw_rms, mesh_nx, mesh_ny, back_filtersize);

    let mut mesh_scratch = mesh_back.clone();
    let global_back = median_of_slice(&mut mesh_scratch);
    mesh_scratch.copy_from_slice(&mesh_rms);
    let global_rms = median_of_slice(&mut mesh_scratch).max(1e-6);

    let (background_2d, rms_2d) = bilinear_upsample_mesh_pair(
        &mesh_back,
        &mesh_rms,
        mesh_nx,
        mesh_ny,
        width,
        height,
        back_size,
    );

    let sub_image: Vec<f64> = image
        .iter()
        .zip(background_2d.iter())
        .map(|(&v, &b)| v - b)
        .collect();

    // 2. Matched-filter detection & 8-connected component labeling
    let filtered = convolve_3x3_gaussian(&sub_image, width, height);
    let mut mask = vec![false; width * height];
    for i in 0..width * height {
        if filtered[i] > detect_thresh * rms_2d[i] && sub_image[i] > 0.5 * detect_thresh * rms_2d[i]
        {
            mask[i] = true;
        }
    }

    let mut visited = vec![false; width * height];
    let mut components: Vec<Vec<usize>> = Vec::new();
    let mut queue = VecDeque::new();

    for start in 0..width * height {
        if !mask[start] || visited[start] {
            continue;
        }
        visited[start] = true;
        queue.push_back(start);
        let mut comp = Vec::new();
        while let Some(idx) = queue.pop_front() {
            comp.push(idx);
            let cx = idx % width;
            let cy = idx / width;
            for dy in -1isize..=1 {
                let ny = cy as isize + dy;
                if ny < 0 || ny >= height as isize {
                    continue;
                }
                for dx in -1isize..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let nx = cx as isize + dx;
                    if nx < 0 || nx >= width as isize {
                        continue;
                    }
                    let nidx = (ny as usize) * width + (nx as usize);
                    if mask[nidx] && !visited[nidx] {
                        visited[nidx] = true;
                        queue.push_back(nidx);
                    }
                }
            }
        }
        if comp.len() >= min_area {
            components.push(comp);
        }
    }

    // 3. Watershed deblending within each connected component
    let mut segmap = vec![0u32; width * height];
    let mut final_objects: Vec<(Vec<usize>, bool)> = Vec::new();
    let mut in_comp = vec![false; width * height];
    let mut labels = vec![0usize; width * height];
    let mut heap = BinaryHeap::new();

    for comp in &components {
        for &idx in comp {
            in_comp[idx] = true;
        }

        let comp_total_flux: f64 = comp.iter().map(|&i| sub_image[i].max(0.0)).sum();

        // Find local maxima in the smoothed image inside this component.
        let mut peaks: Vec<(f64, usize)> = Vec::new();
        for &idx in comp {
            let cx = idx % width;
            let cy = idx / width;
            let val = filtered[idx];
            let mut is_max = true;
            for dy in -1isize..=1 {
                let ny = cy as isize + dy;
                if ny < 0 || ny >= height as isize {
                    continue;
                }
                for dx in -1isize..=1 {
                    if dx == 0 && dy == 0 {
                        continue;
                    }
                    let nx = cx as isize + dx;
                    if nx < 0 || nx >= width as isize {
                        continue;
                    }
                    let nidx = (ny as usize) * width + (nx as usize);
                    if in_comp[nidx] && filtered[nidx] > val {
                        is_max = false;
                        break;
                    }
                }
                if !is_max {
                    break;
                }
            }
            if is_max && sub_image[idx] > detect_thresh * rms_2d[idx] {
                peaks.push((val, idx));
            }
        }

        // Sort peaks brightest first and prune peaks closer than 3.0 px, noise bumps without
        // saddle prominence, or peaks below contrast threshold.
        peaks.sort_by(|a, b| b.0.total_cmp(&a.0));
        let mut seeds: Vec<usize> = Vec::new();
        for &(pval, pidx) in &peaks {
            let px = (pidx % width) as f64;
            let py = (pidx / width) as f64;
            let too_close = seeds.iter().any(|&sidx| {
                let sx = (sidx % width) as f64;
                let sy = (sidx / width) as f64;
                let dx = px - sx;
                let dy = py - sy;
                dx * dx + dy * dy < 9.0
            });
            if too_close {
                continue;
            }
            if seeds.is_empty() {
                seeds.push(pidx);
                continue;
            }
            // Check saddle prominence along line to each brighter seed to reject noise ripples
            // on extended galaxy wings.
            let mut has_saddle_prominence = true;
            for &sidx in &seeds {
                let sx = (sidx % width) as f64;
                let sy = (sidx / width) as f64;
                let dist = (px - sx).hypot(py - sy);
                let steps = (dist.ceil() as usize).max(2);
                let mut saddle_min = pval;
                for st in 1..steps {
                    let t = (st as f64) / (steps as f64);
                    let ix = (px + t * (sx - px)).round().clamp(0.0, (width - 1) as f64) as usize;
                    let iy = (py + t * (sy - py)).round().clamp(0.0, (height - 1) as f64) as usize;
                    saddle_min = saddle_min.min(filtered[iy * width + ix]);
                }
                if (pval - saddle_min) < 2.5 * rms_2d[pidx] {
                    has_saddle_prominence = false;
                    break;
                }
            }
            if has_saddle_prominence && (pval / comp_total_flux.max(1e-9)) >= deblend_mincont {
                seeds.push(pidx);
            }
        }

        if seeds.len() <= 1 || deblend_mincont >= 1.0 {
            final_objects.push((comp.clone(), false));
        } else {
            // Watershed flood from seeds in descending order of filtered flux.
            heap.clear();
            for (s_i, &sidx) in seeds.iter().enumerate() {
                let lbl = s_i + 1;
                labels[sidx] = lbl;
                heap.push(WatershedItem {
                    flux: filtered[sidx],
                    idx: sidx,
                    label: lbl,
                });
            }
            while let Some(item) = heap.pop() {
                let cx = item.idx % width;
                let cy = item.idx / width;
                for dy in -1isize..=1 {
                    let ny = cy as isize + dy;
                    if ny < 0 || ny >= height as isize {
                        continue;
                    }
                    for dx in -1isize..=1 {
                        if dx == 0 && dy == 0 {
                            continue;
                        }
                        let nx = cx as isize + dx;
                        if nx < 0 || nx >= width as isize {
                            continue;
                        }
                        let nidx = (ny as usize) * width + (nx as usize);
                        if in_comp[nidx] && labels[nidx] == 0 {
                            labels[nidx] = item.label;
                            heap.push(WatershedItem {
                                flux: filtered[nidx],
                                idx: nidx,
                                label: item.label,
                            });
                        }
                    }
                }
            }

            let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); seeds.len()];
            for &idx in comp {
                let lbl = labels[idx];
                if lbl >= 1 && lbl <= seeds.len() {
                    buckets[lbl - 1].push(idx);
                }
                labels[idx] = 0;
            }
            let valid_children: Vec<Vec<usize>> = buckets
                .into_iter()
                .filter(|b| b.len() >= min_area)
                .collect();
            if valid_children.len() <= 1 {
                final_objects.push((comp.clone(), false));
            } else {
                for child in valid_children {
                    final_objects.push((child, true));
                }
            }
        }

        for &idx in comp {
            in_comp[idx] = false;
        }
    }

    // 4. Populate segmentation map for all final objects BEFORE photometry so
    //    neighbor exclusion is symmetric across all sources regardless of iteration order.
    for (obj_i, (pixels, _)) in final_objects.iter().enumerate() {
        let obj_id = (obj_i + 1) as u32;
        for &idx in pixels {
            segmap[idx] = obj_id;
        }
    }

    // 5. Photometry, second moments, Kron radius & FLUX_AUTO, half-light radius, ellipticity
    let mut sources = Vec::with_capacity(final_objects.len());
    let mut radial_samples: Vec<(f64, f64)> = Vec::with_capacity(256);
    for (obj_i, (pixels, deblended)) in final_objects.iter().enumerate() {
        let obj_id = obj_i + 1;

        // Flux-weighted centroid & peak.
        let mut wsum = 0.0;
        let mut xsum = 0.0;
        let mut ysum = 0.0;
        let mut peak_flux = f64::NEG_INFINITY;
        let mut peak_snr = 0.0_f64;

        for &idx in pixels {
            let px = (idx % width) as f64;
            let py = (idx / width) as f64;
            let f = sub_image[idx];
            let w = f.max(0.0);
            wsum += w;
            xsum += w * px;
            ysum += w * py;
            if f > peak_flux {
                peak_flux = f;
            }
            let snr = f / rms_2d[idx].max(1e-6);
            if snr > peak_snr {
                peak_snr = snr;
            }
        }

        if wsum <= 1e-12 {
            for &idx in pixels {
                if segmap[idx] == obj_id as u32 {
                    segmap[idx] = 0;
                }
            }
            continue;
        }
        let xc = xsum / wsum;
        let yc = ysum / wsum;

        // Second central moments.
        let mut x2 = 0.0;
        let mut y2 = 0.0;
        let mut xy = 0.0;
        for &idx in pixels {
            let dx = (idx % width) as f64 - xc;
            let dy = (idx / width) as f64 - yc;
            let w = sub_image[idx].max(0.0);
            x2 += w * dx * dx;
            y2 += w * dy * dy;
            xy += w * dx * dy;
        }
        x2 /= wsum;
        y2 /= wsum;
        xy /= wsum;

        let mean_m = 0.5 * (x2 + y2);
        let diff_m = 0.5 * (x2 - y2);
        let disc = (diff_m * diff_m + xy * xy).sqrt();
        let a_px = (mean_m + disc).max(1.0 / 12.0).sqrt();
        let b_px = (mean_m - disc).max(1.0 / 12.0).sqrt();
        let theta_rad = 0.5 * (2.0 * xy).atan2(x2 - y2);
        let theta_deg = theta_rad.to_degrees();
        let ellipticity = (1.0 - b_px / a_px).clamp(0.0, 0.999);

        let (sin_t, cos_t) = theta_rad.sin_cos();
        let inv_a_px = 1.0 / a_px;
        let inv_b_px = 1.0 / b_px;
        let cos_a = cos_t * inv_a_px;
        let sin_a = sin_t * inv_a_px;
        let neg_sin_b = -sin_t * inv_b_px;
        let cos_b = cos_t * inv_b_px;

        // Kron radius integrated over elliptical aperture r_ell <= 6.0 (avoiding other objects in segmap).
        let search_r = (6.0 * a_px).ceil().min(28.0) as isize;
        let cx_i = xc.round() as isize;
        let cy_i = yc.round() as isize;

        let mut kron_num = 0.0;
        let mut kron_den = 0.0;
        let py_lo = (cy_i - search_r).max(0) as usize;
        let py_hi = (cy_i + search_r).min(height as isize - 1);
        let px_lo = (cx_i - search_r).max(0) as usize;
        let px_hi = (cx_i + search_r).min(width as isize - 1);
        if py_hi >= py_lo as isize && px_hi >= px_lo as isize {
            let obj_id_u32 = obj_id as u32;
            for py in py_lo..=(py_hi as usize) {
                let ry = (py as f64) - yc;
                let ry_sin_a = ry * sin_a;
                let ry_cos_b = ry * cos_b;
                let row = py * width;
                for px in px_lo..=(px_hi as usize) {
                    let idx = row + px;
                    // Exclude pixels belonging to a different segmented neighbor to avoid contamination.
                    if segmap[idx] != 0 && segmap[idx] != obj_id_u32 {
                        continue;
                    }
                    let rx = (px as f64) - xc;
                    let u = rx * cos_a + ry_sin_a;
                    let v = rx * neg_sin_b + ry_cos_b;
                    let r_ell2 = u * u + v * v;
                    if r_ell2 <= 36.0 {
                        let f = sub_image[idx].max(0.0);
                        kron_num += r_ell2.sqrt() * f;
                        kron_den += f;
                    }
                }
            }
        }
        let r_kron_min = kron_min_radius / kron_k;
        let kron_radius = if kron_den > 1e-12 {
            (kron_num / kron_den).max(r_kron_min)
        } else {
            r_kron_min
        };

        let kron_scale = kron_k * kron_radius;
        let kron_a_px = kron_scale * a_px;
        let kron_b_px = kron_scale * b_px;
        let inv_kron_a = 1.0 / kron_a_px;
        let inv_kron_b = 1.0 / kron_b_px;
        let cos_ka = cos_t * inv_kron_a;
        let sin_ka = sin_t * inv_kron_a;
        let neg_sin_kb = -sin_t * inv_kron_b;
        let cos_kb = cos_t * inv_kron_b;

        // Kron flux (FLUX_AUTO) and half-light radius (FLUX_RADIUS 50%).
        let auto_r = kron_a_px.ceil().min(32.0) as isize;
        let mut flux_auto = 0.0;
        let mut var_auto = 0.0;
        radial_samples.clear();
        let mut flags = if *deblended { 2u32 } else { 0u32 };
        if kron_a_px > auto_r as f64 {
            flags |= 8; // Kron aperture capped at 32 px
        }

        for dy in -auto_r..=auto_r {
            let py = cy_i + dy;
            let ry = (py as f64) - yc;
            let ry_sin_ka = ry * sin_ka;
            let ry_cos_kb = ry * cos_kb;
            for dx in -auto_r..=auto_r {
                let px = cx_i + dx;
                let rx = (px as f64) - xc;
                let u = rx * cos_ka + ry_sin_ka;
                let v = rx * neg_sin_kb + ry_cos_kb;
                if u * u + v * v > 1.0 {
                    continue;
                }
                if py < 0 || py >= height as isize || px < 0 || px >= width as isize {
                    flags |= 8; // Aperture truncated by image boundary
                    continue;
                }
                let idx = (py as usize) * width + (px as usize);
                if segmap[idx] != 0 && segmap[idx] != obj_id as u32 {
                    flags |= 1; // Bright neighbor within Kron aperture
                    continue;
                }
                let f = sub_image[idx];
                flux_auto += f;
                var_auto += rms_2d[idx] * rms_2d[idx];
                radial_samples.push(((rx * rx + ry * ry).sqrt(), f));
            }
        }

        let fluxerr_auto = (var_auto + flux_auto.max(0.0) / gain).sqrt();
        let mag_auto = mag_zeropoint - 2.5 * flux_auto.max(1e-6).log10();

        // Half-light radius r_50 inside the Kron aperture using signed radial flux
        // normalized to unclamped flux_auto (matching sep.flux_radius(..., normflux=flux_auto)).
        radial_samples.sort_by(|a, b| a.0.total_cmp(&b.0));
        let half_target = 0.5 * flux_auto;
        let mut half_light_radius_px = a_px;
        let mut acc = 0.0;
        if flux_auto > 1e-12 {
            for (i, &(r, f)) in radial_samples.iter().enumerate() {
                let prev = acc;
                acc += f;
                if acc >= half_target {
                    let r_prev = if i > 0 { radial_samples[i - 1].0 } else { 0.0 };
                    let frac = if f > 1e-12 {
                        ((half_target - prev) / f).clamp(0.0, 1.0)
                    } else {
                        0.5
                    };
                    half_light_radius_px = r_prev + frac * (r - r_prev);
                    break;
                }
            }
        }

        sources.push(ExtractedSource {
            id: obj_id,
            x: xc,
            y: yc,
            a_px,
            b_px,
            theta_deg,
            ellipticity,
            kron_radius,
            kron_a_px,
            kron_b_px,
            flux_auto,
            fluxerr_auto,
            mag_auto,
            half_light_radius_px,
            iso_area_px: pixels.len(),
            peak_flux,
            peak_snr,
            deblended: *deblended,
            flags,
        });
    }

    // Sort catalog by descending FLUX_AUTO and re-index IDs cleanly (1..N).
    sources.sort_by(|a, b| b.flux_auto.total_cmp(&a.flux_auto));
    let mut id_remap = vec![0u32; final_objects.len() + 1];
    for (new_idx, src) in sources.iter_mut().enumerate() {
        let new_id = new_idx + 1;
        if src.id < id_remap.len() {
            id_remap[src.id] = new_id as u32;
        }
        src.id = new_id;
    }
    for val in &mut segmap {
        let old = *val as usize;
        if old > 0 && old < id_remap.len() {
            *val = id_remap[old];
        }
    }

    let n_detected = sources.len();
    let n_deblended = sources.iter().filter(|s| s.deblended).count();

    SextractorResult {
        width,
        height,
        global_back,
        global_rms,
        mesh_nx,
        mesh_ny,
        mesh_back,
        mesh_rms,
        image,
        background_2d,
        sub_image,
        segmap,
        sources,
        n_detected,
        n_deblended,
        warnings,
    }
}

// ============================================================================
// Canonical Exporters (zphot.param, default.sex, run_sep.py, BibTeX)
// ============================================================================

/// Sanitize a preset identifier for safe single-line interpolation in config/script exports.
/// Strips newlines, control characters, whitespace, and any non-`[A-Za-z0-9_-]` characters.
fn sanitize_preset_slug(raw: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || *c == '_' || *c == '-')
        .take(48)
        .collect();
    if cleaned.is_empty() {
        default_eazy_preset()
    } else {
        cleaned
    }
}

/// Export canonical EAZY `zphot.param` configuration file.
pub fn export_zphot_param(req: &EazyRequest) -> String {
    let apply_prior = if req.apply_prior { "Y" } else { "N" };
    let z_min = finite_clamp(req.z_min, 0.0, 14.5, default_z_min());
    let z_max = finite_clamp(req.z_max, z_min + 0.5, 15.0, default_z_max());
    let z_step = finite_clamp(req.z_step, 0.01, 0.25, default_z_step());
    let sys_err = finite_clamp(req.sys_err, 0.0, 0.5, default_sys_err());
    let preset = sanitize_preset_slug(&req.preset);
    format!(
        "# EAZY zphot.param generated by HaloSight (Brammer+08)\n\
         FILTERS_RES          FILTER.RES.latest\n\
         FILTER_FORMAT        1\n\
         SMOOTH_FILTERS       N\n\
         TEMPLATES_FILE       templates/tweak_fsps_QSF_12_v3.param\n\
         TEMPLATE_COMBOS      a\n\
         NMF_TOLERANCE        1.0e-4\n\
         WAVELENGTH_FILE      templates/EAZY_v1.1_lines/lambda_v1.1.def\n\
         TEMP_ERR_FILE        templates/TEMPLATE_ERROR.eazy_v1.0\n\
         TEMP_ERR_A2          0.20\n\
         SYS_ERR              {:.4}\n\
         APPLY_IGM            Y\n\
         CATALOG_FILE         photometry_{}.cat\n\
         MAGNITUDES           N\n\
         NOT_OBS_THRESHOLD    -90.0\n\
         N_MIN_COLORS         5\n\
         OUTPUT_DIRECTORY     OUTPUT\n\
         MAIN_OUTPUT_FILE     photz_{}\n\
         OBS_SED_FILE         Y\n\
         TEMP_SED_FILE        Y\n\
         POFZ_FILE            Y\n\
         Z_MIN                {:.3}\n\
         Z_MAX                {:.3}\n\
         Z_STEP               {:.4}\n\
         Z_STEP_TYPE          0\n\
         APPLY_PRIOR          {}\n\
         PRIOR_FILE           templates/prior_F160W_TAO.dat\n\
         PRIOR_ABZP           23.9\n\
         FIX_ZSPEC            N\n\
         H0                   {:.2}\n\
         OMEGA_M              {:.4}\n\
         OMEGA_L              {:.4}\n",
        sys_err,
        preset,
        preset,
        z_min,
        z_max,
        z_step,
        apply_prior,
        crate::cosmology::PLANCK18_H0_KMS_MPC,
        crate::cosmology::PLANCK18_OMEGA_M,
        crate::cosmology::PLANCK18_OMEGA_L
    )
}

/// Export canonical SExtractor `default.sex` configuration file.
pub fn export_default_sex(req: &SextractorRequest) -> String {
    let width = req.width.clamp(32, 160);
    let height = req.height.clamp(32, 160);
    let detect_thresh = finite_clamp(req.detect_thresh, 0.5, 25.0, default_detect_thresh());
    let min_area = req.min_area.clamp(1, 200);
    let back_size = req.back_size.clamp(8, width.min(height));
    let back_filtersize = (req.back_filtersize.clamp(1, 7) | 1).min(7);
    let deblend_nthresh = req.deblend_nthresh.clamp(1, 64);
    let deblend_mincont = finite_clamp(req.deblend_mincont, 0.0, 1.0, default_deblend_mincont());
    let kron_k = finite_clamp(req.kron_k, 1.0, 5.0, default_kron_k());
    let kron_min_radius = finite_clamp(req.kron_min_radius, 1.0, 6.0, default_kron_min_radius());
    let mag_zeropoint = finite_clamp(req.mag_zeropoint, -50.0, 50.0, default_mag_zeropoint());
    let gain = finite_clamp(req.gain, 0.01, 1e6, default_gain());
    format!(
        "# SExtractor default.sex generated by HaloSight (Bertin & Arnouts 1996)\n\
         CATALOG_NAME     sources.cat\n\
         CATALOG_TYPE     FITS_LDAC\n\
         PARAMETERS_NAME  default.param\n\
         \n\
         DETECT_TYPE      CCD\n\
         DETECT_MINAREA   {}\n\
         DETECT_THRESH    {:.2}\n\
         ANALYSIS_THRESH  {:.2}\n\
         FILTER           Y\n\
         FILTER_NAME      gauss_3.0_5x5.conv\n\
         \n\
         DEBLEND_NTHRESH  {}\n\
         DEBLEND_MINCONT  {:.5}\n\
         CLEAN            Y\n\
         CLEAN_PARAM      1.0\n\
         \n\
         PHOT_APERTURES   5.0,10.0\n\
         PHOT_AUTOPARAMS  {:.2},{:.2}\n\
         PHOT_FLUXFRAC    0.5\n\
         MAG_ZEROPOINT    {:.3}\n\
         GAIN             {:.2}\n\
         \n\
         BACK_TYPE        AUTO\n\
         BACK_SIZE        {}\n\
         BACK_FILTERSIZE  {}\n\
         BACKPHOTO_TYPE   LOCAL\n\
         CHECKIMAGE_TYPE  SEGMENTATION,BACKGROUND\n\
         CHECKIMAGE_NAME  segmap.fits,background.fits\n",
        min_area,
        detect_thresh,
        detect_thresh,
        deblend_nthresh,
        deblend_mincont,
        kron_k,
        kron_min_radius,
        mag_zeropoint,
        gain,
        back_size,
        back_filtersize
    )
}

/// Export canonical runnable Python `run_sep.py` script using `sep` (Barbary 2016).
pub fn export_run_sep_py(req: &SextractorRequest) -> String {
    let width = req.width.clamp(32, 160);
    let height = req.height.clamp(32, 160);
    let detect_thresh = finite_clamp(req.detect_thresh, 0.5, 25.0, default_detect_thresh());
    let min_area = req.min_area.clamp(1, 200);
    let back_size = req.back_size.clamp(8, width.min(height));
    let back_filtersize = (req.back_filtersize.clamp(1, 7) | 1).min(7);
    let deblend_nthresh = req.deblend_nthresh.clamp(1, 64);
    let deblend_mincont = finite_clamp(req.deblend_mincont, 0.0, 1.0, default_deblend_mincont());
    let kron_k = finite_clamp(req.kron_k, 1.0, 5.0, default_kron_k());
    let kron_min_radius = finite_clamp(req.kron_min_radius, 1.0, 6.0, default_kron_min_radius());
    let mag_zeropoint = finite_clamp(req.mag_zeropoint, -50.0, 50.0, default_mag_zeropoint());
    let gain = finite_clamp(req.gain, 0.01, 1e6, default_gain());
    format!(
        "#!/usr/bin/env python3\n\
         \"\"\"SEP source extraction pipeline generated by HaloSight (Barbary 2016).\"\"\"\n\
         import numpy as np\n\
         import sep\n\
         from astropy.io import fits\n\
         \n\
         def run_extraction(fits_path: str = \"science.fits\"):\n\
             data = fits.getdata(fits_path).astype(np.float64)\n\
             data = np.ascontiguousarray(data)\n\
         \n\
             # 1. 2D background mesh and RMS estimation\n\
             bkg = sep.Background(data, bw={bw}, bh={bh}, fw={fw}, fh={fh})\n\
             data_sub = data - bkg\n\
         \n\
             # 2. Connected-component detection + watershed deblending\n\
             objects, segmap = sep.extract(\n\
                 data_sub,\n\
                 thresh={thresh:.2},\n\
                 err=bkg.rms(),\n\
                 minarea={minarea},\n\
                 deblend_nthresh={nthresh},\n\
                 deblend_cont={mincont:.5},\n\
                 segmentation_map=True,\n\
             )\n\
         \n\
             # 3. Kron radius, FLUX_AUTO, and 50% half-light radius\n\
             kronrad, krflag = sep.kron_radius(\n\
                 data_sub, objects[\"x\"], objects[\"y\"],\n\
                 objects[\"a\"], objects[\"b\"], objects[\"theta\"], 6.0\n\
             )\n\
             kron_eff = np.maximum(kronrad, {rmin:.2} / {k:.2})\n\
             flux_auto, fluxerr_auto, flag = sep.sum_ellipse(\n\
                 data_sub, objects[\"x\"], objects[\"y\"],\n\
                 objects[\"a\"], objects[\"b\"], objects[\"theta\"],\n\
                 {k:.2} * kron_eff, subpix=5, err=bkg.rms(), gain={gain:.2}\n\
             )\n\
             r_half, _ = sep.flux_radius(\n\
                 data_sub, objects[\"x\"], objects[\"y\"],\n\
                 6.0 * objects[\"a\"], 0.5, normflux=flux_auto, subpix=5\n\
             )\n\
             ellipticity = 1.0 - objects[\"b\"] / np.maximum(objects[\"a\"], 1e-6)\n\
             mag_auto = {zp:.3} - 2.5 * np.log10(np.maximum(flux_auto, 1e-6))\n\
             print(f\"Detected {{len(objects)}} sources (global RMS={{bkg.globalrms:.3f}})\")\n\
             return objects, segmap, flux_auto, fluxerr_auto, mag_auto, r_half, ellipticity\n\
         \n\
         if __name__ == \"__main__\":\n\
             run_extraction()\n",
        bw = back_size,
        bh = back_size,
        fw = back_filtersize,
        fh = back_filtersize,
        thresh = detect_thresh,
        minarea = min_area,
        nthresh = deblend_nthresh,
        mincont = deblend_mincont,
        rmin = kron_min_radius,
        k = kron_k,
        gain = gain,
        zp = mag_zeropoint,
    )
}

/// Canonical BibTeX citations for EAZY, SExtractor, and SEP.
pub fn export_eazy_sextractor_bibtex() -> String {
    r#"@ARTICLE{Brammer2008,
  author = {{Brammer}, Gabriel B. and {van Dokkum}, Pieter G. and {Coppi}, Paolo},
  title = "{EAZY: A Fast, Public Photometric Redshift Code}",
  journal = {\apj},
  year = 2008,
  volume = {686},
  number = {2},
  pages = {1503-1513},
  doi = {10.1086/591786}
}

@ARTICLE{Bertin1996,
  author = {{Bertin}, E. and {Arnouts}, S.},
  title = "{SExtractor: Software for source extraction.}",
  journal = {\aaps},
  year = 1996,
  volume = {117},
  pages = {393-404},
  doi = {10.1051/aas:1996164}
}

@ARTICLE{Barbary2016,
  author = {{Barbary}, Kyle},
  title = "{SEP: Source Extractor as a library}",
  journal = {Journal of Open Source Software},
  year = 2016,
  volume = {1},
  number = {6},
  pages = {58},
  doi = {10.21105/joss.00058}
}"#
    .to_string()
}

/// Run the full EAZY Photo-z & SExtractor/SEP Studio pipeline using an optional managed-env Python
/// interpreter for engine probing and assemble exports.
pub fn run_eazy_sextractor_toolkit_with_python(
    req: &EazySextractorRequest,
    python_exe: Option<&str>,
) -> EazySextractorResponse {
    let probe = detect_external_engines_with_python(python_exe);
    let requested = if req.engine_mode.trim().is_empty() {
        "native_rust".to_string()
    } else {
        req.engine_mode.trim().chars().take(32).collect()
    };
    let fallback_reason = if requested == "external_bridge" {
        let any_ext = probe.eazy_cli.available
            || probe.eazy_py.available
            || probe.sextractor_cli.available
            || probe.sep_python.available;
        if any_ext {
            Some(
                "Using native Rust Analytical Preview for interactive latency; use /api/mcmc-sim/upstream-run or Run Upstream in the modal to execute managed eazy/sep."
                    .to_string(),
            )
        } else {
            Some(
                "No local eazy, SExtractor, or sep installation detected; running native Rust Analytical Preview."
                    .to_string(),
            )
        }
    } else {
        None
    };

    let engine = EngineExecutionInfo {
        requested_mode: requested,
        active_engine: "native_rust".to_string(),
        fallback_reason,
        probe,
    };

    let eazy = run_eazy_photoz(&req.eazy);
    let sextractor = run_sextractor_sep(&req.sextractor);
    let exports = EazySextractorExports {
        zphot_param: export_zphot_param(&req.eazy),
        default_sex: export_default_sex(&req.sextractor),
        run_sep_py: export_run_sep_py(&req.sextractor),
        bibtex: export_eazy_sextractor_bibtex(),
    };
    EazySextractorResponse {
        engine,
        eazy,
        sextractor,
        exports,
    }
}

/// Run the full EAZY Photo-z & SExtractor/SEP Studio pipeline and assemble exports.
pub fn run_eazy_sextractor_toolkit(req: &EazySextractorRequest) -> EazySextractorResponse {
    run_eazy_sextractor_toolkit_with_python(req, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_eazy_exact_photoz_recovery_across_redshifts() {
        let presets = [
            ("local_starforming_z0_4", 0.40),
            ("quiescent_balmer_z1_8", 1.80),
            ("dusty_starburst_z2_4", 2.40),
            ("cosmos_lbg_z3", 3.20),
            ("jwst_highz_dropout", 8.50),
        ];

        for (preset, z_true) in presets {
            let req = EazyRequest {
                preset: preset.to_string(),
                z_min: 0.0,
                z_max: 15.0,
                z_step: 0.05,
                ..Default::default()
            };
            let res = run_eazy_photoz(&req);

            assert!(
                (res.pz_integral - 1.0).abs() < 1e-3,
                "p(z) integral for {preset} should be 1.0, got {}",
                res.pz_integral
            );
            let z_tol = 0.04 * (1.0 + z_true);
            assert!(
                (res.z_peak - z_true).abs() < z_tol,
                "z_peak recovery failed for {preset}: true={z_true}, peak={}, med={}, tol={z_tol:.3}",
                res.z_peak,
                res.z_med
            );
            assert!(
                (res.z_med - z_true).abs() < z_tol,
                "z_med recovery failed for {preset}: true={z_true}, med={}, tol={z_tol:.3}",
                res.z_med
            );
            assert!(res.z_16 <= res.z_med && res.z_med <= res.z_84);
            let min_odds = if preset == "dusty_starburst_z2_4" {
                0.25
            } else {
                0.50
            };
            assert!(
                res.odds > min_odds && res.odds <= 1.0001,
                "expected odds > {min_odds} for {preset}, got {}",
                res.odds
            );
            for tw in &res.template_weights {
                assert!(tw.weight >= 0.0, "NNLS template weight must be non-negative");
            }
        }
    }

    #[test]
    fn test_sextractor_synthetic_2d_detection_deblend_and_kron_photometry() {
        let req = SextractorRequest {
            width: 96,
            height: 96,
            detect_thresh: 2.5,
            min_area: 5,
            back_size: 24,
            back_filtersize: 3,
            deblend_mincont: 0.005,
            sky_rms: 1.0,
            noise_seed: 123,
            ..Default::default()
        };
        let res = run_sextractor_sep(&req);

        // Background & RMS recovery on tilted sky (mean ~ 101.6, RMS ~ 1.0)
        assert!(
            (res.global_back - 101.6).abs() < 2.5,
            "unexpected global_back {}",
            res.global_back
        );
        assert!(
            (res.global_rms - 1.0).abs() < 0.35,
            "unexpected global_rms {}",
            res.global_rms
        );

        // Should recover all 6 injected sources (4 isolated + 2 deblended pair members)
        assert_eq!(
            res.n_detected, 6,
            "expected 6 detected sources (including deblended pair), got {}",
            res.n_detected
        );
        assert!(
            res.n_deblended >= 2,
            "expected blended pair to be watershed-deblended, n_deblended={}",
            res.n_deblended
        );

        // Verify centroid, ellipticity, half-light radius, and Kron flux for brightest elongated spiral
        // Injected at (24.0, 26.0), a=3.8, b=2.0, peak=42.0, sersic_n=1.0 (exponential disk) =>
        // analytic 2D exponential flux = 2*pi*a*b*peak / b_1^2 ~ 717.3 (b_1 = 1.9992 - 0.3271).
        let spiral = res
            .sources
            .iter()
            .min_by(|a, b| {
                let da = (a.x - 24.0).hypot(a.y - 26.0);
                let db = (b.x - 24.0).hypot(b.y - 26.0);
                da.total_cmp(&db)
            })
            .expect("spiral source must be found");

        assert!(
            (spiral.x - 24.0).hypot(spiral.y - 26.0) < 0.6,
            "centroid error too large: ({}, {})",
            spiral.x,
            spiral.y
        );
        let expected_e = 1.0 - 2.0 / 3.8; // ~0.474
        assert!(
            (spiral.ellipticity - expected_e).abs() < 0.15,
            "ellipticity mismatch: expected ~{expected_e:.3}, got {:.3}",
            spiral.ellipticity
        );
        let b1 = 1.9992_f64 - 0.3271;
        let analytic_flux = 2.0 * std::f64::consts::PI * 3.8 * 2.0 * 42.0 / (b1 * b1);
        assert!(
            (spiral.flux_auto - analytic_flux).abs() / analytic_flux < 0.20,
            "FLUX_AUTO mismatch: expected ~{analytic_flux:.1}, got {:.1}",
            spiral.flux_auto
        );
        assert!(
            spiral.half_light_radius_px > 1.5 && spiral.half_light_radius_px < 6.0,
            "half-light radius out of range: {}",
            spiral.half_light_radius_px
        );
        assert!(spiral.kron_radius >= 1.0);
    }

    #[test]
    fn test_canonical_exporters_and_bibtex() {
        let req = EazySextractorRequest::default();
        let resp = run_eazy_sextractor_toolkit(&req);

        assert!(resp.exports.zphot_param.contains("FILTERS_RES"));
        assert!(resp.exports.zphot_param.contains("Z_MAX                15.000"));
        assert!(resp.exports.default_sex.contains("DETECT_THRESH    2.50"));
        assert!(resp.exports.default_sex.contains("PHOT_AUTOPARAMS  2.50,3.50"));
        assert!(resp.exports.run_sep_py.contains("sep.Background"));
        assert!(resp.exports.run_sep_py.contains("sep.kron_radius"));
        assert!(resp.exports.bibtex.contains("Brammer2008"));
        assert!(resp.exports.bibtex.contains("Bertin1996"));
        assert!(resp.exports.bibtex.contains("Barbary2016"));
        assert_eq!(resp.engine.active_engine, "native_rust");
        assert!(resp.engine.probe.native_rust_ready);
    }

    #[test]
    fn test_nan_inf_and_oversized_inputs_produce_finite_bounded_results() {
        let mut req = EazySextractorRequest {
            engine_mode: "external_bridge".to_string(),
            eazy: EazyRequest {
                preset: "jwst_highz_dropout".to_string(),
                bands: vec![
                    PhotometryBand {
                        band: "bad_lam".to_string(),
                        lambda_um: f64::NAN,
                        flux_ujy: f64::INFINITY,
                        flux_err_ujy: f64::NEG_INFINITY,
                    },
                    PhotometryBand {
                        band: "F150W".to_string(),
                        lambda_um: 1.5,
                        flux_ujy: f64::NAN,
                        flux_err_ujy: 0.0,
                    },
                    PhotometryBand {
                        band: "F277W".to_string(),
                        lambda_um: 2.77,
                        flux_ujy: 2.5,
                        flux_err_ujy: 0.1,
                    },
                ],
                z_min: f64::NAN,
                z_max: f64::INFINITY,
                z_step: f64::NEG_INFINITY,
                sys_err: f64::NAN,
                apply_prior: true,
                odds_dz: f64::NAN,
            },
            sextractor: SextractorRequest {
                width: 9999,
                height: 4,
                image: vec![f64::NAN; 32 * 32],
                detect_thresh: f64::NAN,
                min_area: 0,
                back_size: 0,
                back_filtersize: 99,
                deblend_mincont: f64::INFINITY,
                kron_k: f64::NAN,
                kron_min_radius: f64::NEG_INFINITY,
                mag_zeropoint: f64::NAN,
                gain: f64::NAN,
                sky_rms: f64::NAN,
                ..Default::default()
            },
        };
        let resp = run_eazy_sextractor_toolkit(&req);
        assert!(resp.eazy.z_peak.is_finite());
        assert!(resp.eazy.z_med.is_finite());
        assert!(resp.eazy.odds.is_finite());
        assert!(resp.eazy.pz_integral.is_finite());
        assert!(resp.sextractor.global_back.is_finite());
        assert!(resp.sextractor.global_rms.is_finite());
        assert!(resp.sextractor.width <= 160 && resp.sextractor.height >= 32);
        assert_eq!(resp.engine.active_engine, "native_rust");
        assert!(resp.engine.fallback_reason.is_some());

        // Oversized band array is bounded cleanly
        req.eazy.bands = (0..120)
            .map(|i| PhotometryBand {
                band: format!("B{i}"),
                lambda_um: 0.4 + (i as f64) * 0.03,
                flux_ujy: 1.0,
                flux_err_ujy: 0.1,
            })
            .collect();
        let resp2 = run_eazy_sextractor_toolkit(&req);
        assert_eq!(resp2.eazy.band_fits.len(), MAX_EAZY_BANDS);
        assert!(resp2.eazy.z_peak.is_finite());
    }

    #[test]
    fn test_segmap_neighbor_masking_is_symmetric() {
        // Build a deterministic, noiseless 96x96 image with two identical circular
        // Gaussian sources placed symmetrically at (41, 48) and (54, 48) so their
        // 6*a Kron search regions overlap cleanly.
        let width = 96usize;
        let height = 96usize;
        let mut image = vec![0.0_f64; width * height];
        for y in 0..height {
            for x in 0..width {
                let r1_sq = ((x as f64) - 41.0).powi(2) + ((y as f64) - 48.0).powi(2);
                let r2_sq = ((x as f64) - 54.0).powi(2) + ((y as f64) - 48.0).powi(2);
                let g1 = 120.0 * (-r1_sq / (2.0 * 2.4 * 2.4)).exp();
                let g2 = 120.0 * (-r2_sq / (2.0 * 2.4 * 2.4)).exp();
                // Tiny deterministic symmetric checkerboard ripple so RMS > 0 everywhere
                let ripple = if (x + y) % 2 == 0 { 0.05 } else { -0.05 };
                image[y * width + x] = 10.0 + ripple + g1 + g2;
            }
        }
        let req = SextractorRequest {
            width,
            height,
            image,
            detect_thresh: 5.0,
            min_area: 5,
            back_size: 32,
            back_filtersize: 3,
            deblend_mincont: 0.005,
            kron_k: 2.5,
            kron_min_radius: 3.5,
            ..Default::default()
        };
        let res = run_sextractor_sep(&req);
        assert_eq!(
            res.sources.len(),
            2,
            "expected exactly 2 symmetric sources, got {}",
            res.sources.len()
        );
        let s0 = &res.sources[0];
        let s1 = &res.sources[1];
        // Both sources must symmetrically mask each other's segmap pixels.
        assert_ne!(s0.flags & 1, 0, "first source must flag neighbor contamination");
        assert_ne!(s1.flags & 1, 0, "second source must flag neighbor contamination");
        let rel_flux_diff = (s0.flux_auto - s1.flux_auto).abs() / s0.flux_auto.max(1e-9);
        assert!(
            rel_flux_diff < 1e-3,
            "expected symmetric FLUX_AUTO, got {} vs {} (rel diff {})",
            s0.flux_auto,
            s1.flux_auto,
            rel_flux_diff
        );
        assert!(
            (s0.kron_radius - s1.kron_radius).abs() < 1e-3,
            "expected symmetric Kron radius, got {} vs {}",
            s0.kron_radius,
            s1.kron_radius
        );
        assert!(
            (s0.half_light_radius_px - s1.half_light_radius_px).abs() < 1e-3,
            "expected symmetric r_50, got {} vs {}",
            s0.half_light_radius_px,
            s1.half_light_radius_px
        );
    }

    #[test]
    fn test_exporters_sanitize_nan_zero_kron_and_preset_injection() {
        let eazy_req = EazyRequest {
            preset: "custom\nCATALOG_FILE /etc/passwd\r\n; rm -rf".to_string(),
            z_min: f64::NAN,
            z_max: f64::INFINITY,
            z_step: f64::NEG_INFINITY,
            sys_err: f64::NAN,
            apply_prior: false,
            ..Default::default()
        };
        let zphot = export_zphot_param(&eazy_req);
        assert!(!zphot.contains("NaN") && !zphot.contains("inf"));
        assert!(!zphot.contains("/etc/passwd"));
        assert_eq!(
            zphot
                .lines()
                .filter(|l| l.trim_start().starts_with("CATALOG_FILE"))
                .count(),
            1,
            "injected CATALOG_FILE line must not appear"
        );
        assert!(zphot.contains("CATALOG_FILE         photometry_customCATALOG_FILEetcpasswdrm-rf.cat"));

        let sep_req = SextractorRequest {
            width: 9999,
            height: 4,
            detect_thresh: f64::NAN,
            min_area: 0,
            back_size: 0,
            back_filtersize: 99,
            deblend_nthresh: 0,
            deblend_mincont: f64::INFINITY,
            kron_k: 0.0,
            kron_min_radius: f64::NEG_INFINITY,
            mag_zeropoint: f64::NAN,
            gain: f64::NAN,
            ..Default::default()
        };
        let sex = export_default_sex(&sep_req);
        let py = export_run_sep_py(&sep_req);
        for text in [&sex, &py] {
            assert!(!text.contains("NaN") && !text.contains("inf"));
        }
        assert!(
            !py.contains("/ 0.00"),
            "kron_k=0.0 must be clamped to avoid division by zero in run_sep.py"
        );
        assert!(py.contains("/ 1.00"));
        assert!(sex.contains("PHOT_AUTOPARAMS  1.00,3.50"));
    }

    #[test]
    fn test_probe_command_timeout_kills_and_reaps() {
        let start = std::time::Instant::now();
        let out = run_command_with_timeout("sleep", &["60"], Duration::from_millis(120));
        let elapsed = start.elapsed();
        assert!(out.is_none(), "timed-out probe must return None");
        // The hung child sleeps 60 s: returning in under half that proves the deadline fired
        // (a tight wall-clock bound here flaked on loaded machines, #2776).
        assert!(
            elapsed < Duration::from_secs(30),
            "probe timeout should return promptly, took {:?}",
            elapsed
        );
    }

    #[test]
    fn test_all_templates_fnu_matches_single_template_within_1e12() {
        for &z in &[0.0, 0.45, 2.3, 6.8, 11.2] {
            for &lam_um in &[0.44, 0.90, 1.50, 2.77, 4.44] {
                let all = evaluate_observed_all_templates_fnu(lam_um, z);
                for (k, &val) in all.iter().enumerate() {
                    let single = evaluate_observed_template_fnu(k, lam_um, z);
                    let rel = (val - single).abs() / single.abs().max(1e-30);
                    assert!(
                        rel <= 1e-12,
                        "Template {k} parity mismatch at z={z}, lam={lam_um}: rel={rel}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_sigma_clipped_back_rms_scratch_and_select_median_parity() {
        let mut rng = LcgRng::new(0x5EED_1234_5678_9ABC);
        let mut cell = Vec::with_capacity(64);
        for i in 0..64 {
            let mut v = 10.0 + 2.5 * rng.normal();
            if i % 13 == 0 {
                v += 35.0; // bright source outliers
            }
            cell.push(v);
        }

        // Reference implementation using full sort_by and fresh Vec allocations.
        let mut active: Vec<f64> = cell.iter().copied().filter(|v| v.is_finite()).collect();
        let mut med_ref = 0.0;
        let sort_median = |s: &mut [f64]| -> f64 {
            s.sort_by(|a, b| a.total_cmp(b));
            let m = s.len() / 2;
            if s.len() % 2 == 1 { s[m] } else { 0.5 * (s[m - 1] + s[m]) }
        };
        for _ in 0..4 {
            let mut sc = active.clone();
            med_ref = sort_median(&mut sc);
            let mut devs: Vec<f64> = active.iter().map(|&v| (v - med_ref).abs()).collect();
            let mad = sort_median(&mut devs);
            let sigma = (1.4826 * mad).max(1e-6);
            let lo = med_ref - 3.0 * sigma;
            let hi = med_ref + 3.0 * sigma;
            let next: Vec<f64> = active.iter().copied().filter(|&v| v >= lo && v <= hi).collect();
            if next.len() == active.len() || next.len() < 4 {
                break;
            }
            active = next;
        }
        let mean_ref = active.iter().sum::<f64>() / active.len() as f64;
        let var_ref = active.iter().map(|&v| (v - mean_ref).powi(2)).sum::<f64>() / active.len() as f64;
        let rms_ref = var_ref.sqrt().max(1e-6);
        let mode_ref = if (mean_ref - med_ref).abs() / rms_ref <= 0.3 {
            2.5 * med_ref - 1.5 * mean_ref
        } else {
            med_ref
        };

        let mut buf = SigmaClipScratch::with_capacity(64);
        let (mode_fast, rms_fast) = sigma_clipped_back_rms_with_scratch(&cell, &mut buf);
        assert!((mode_fast - mode_ref).abs() / mode_ref.abs().max(1e-30) <= 1e-12);
        assert!((rms_fast - rms_ref).abs() / rms_ref.abs().max(1e-30) <= 1e-12);
    }

    #[test]
    fn test_madau95_igm_lybeta_uses_lybeta_redshift() {
        // Madau (1995, ApJ 441, 18, Eq. 15): for 912 A <= lam_rest < 1026 A,
        // tau_Lya = 0.0036 * (lam_obs / 1216 A)^3.46 and tau_Lyb = 0.0017 * (lam_obs / 1026 A)^3.46.
        let z = 6.0_f64;
        let lam_rest = 0.098_f64; // 980 A rest frame
        let lam_obs = lam_rest * (1.0 + z);
        let tau_lya = 0.0036 * (lam_obs / 0.1216).powf(3.46);
        let tau_lyb = 0.0017 * (lam_obs / 0.1026).powf(3.46);
        let expected = (-(tau_lya + tau_lyb)).exp();
        let got = igm_transmission(lam_rest, z);
        assert!(
            (got - expected).abs() < 1e-12,
            "Madau+95 Ly-beta IGM transmission mismatch at z={z}: got={got:.12}, expected={expected:.12}"
        );
        // Confirm strictly stronger absorption than the buggy Ly-alpha-redshift formula
        let tau_lyb_buggy = 0.0017 * (lam_obs / 0.1216).powf(3.46);
        let buggy = (-(tau_lya + tau_lyb_buggy)).exp();
        assert!(got < 0.7 * buggy, "Ly-beta optical depth should be ~1.80x larger than Ly-alpha redshift");
    }

    #[test]
    fn test_synthesize_2d_field_sersic_n1_is_exponential_and_continuous() {
        let w = 32usize;
        let h = 32usize;
        let sky_at = |x: usize, y: usize| -> f64 {
            let xn = x as f64 / w as f64;
            let yn = y as f64 / h as f64;
            100.0 + 6.0 * xn - 4.0 * yn + 2.5 * xn * yn
        };
        let make_src = |n: f64| SyntheticSourceSpec {
            x: 16.0,
            y: 16.0,
            a_px: 3.0,
            b_px: 3.0,
            theta_deg: 0.0,
            peak_flux: 1000.0,
            sersic_n: n,
        };

        let img_n1 = synthesize_2d_field(w, h, &[make_src(1.0)], 0.0, 1);
        let b1 = 1.9992 * 1.0 - 0.3271;
        // At dx = 3 px (r = 1.0) and dx = 6 px (r = 2.0), exponential disk is peak * exp(-b_1 * r)
        for &(dx, r) in &[(3usize, 1.0_f64), (6usize, 2.0_f64)] {
            let got = img_n1[16 * w + (16 + dx)] - sky_at(16 + dx, 16);
            let expected = 1000.0 * (-b1 * r).exp();
            assert!(
                (got - expected).abs() < 1e-10,
                "Sersic n=1 at r={r} must be exponential disk ({expected}), not Gaussian; got {got}"
            );
        }

        // Verify smooth continuity across n = 0.99, 1.00, 1.01 (no jump at |n - 1| = 0.05)
        let img_lo = synthesize_2d_field(w, h, &[make_src(0.99)], 0.0, 1);
        let img_hi = synthesize_2d_field(w, h, &[make_src(1.01)], 0.0, 1);
        let v_lo = img_lo[16 * w + 19] - sky_at(19, 16);
        let v_1 = img_n1[16 * w + 19] - sky_at(19, 16);
        let v_hi = img_hi[16 * w + 19] - sky_at(19, 16);
        assert!(
            (v_1 - v_lo).abs() / v_1 < 0.03 && (v_hi - v_1).abs() / v_1 < 0.03,
            "Sersic profile must be continuous across n=1.0: n=0.99->{v_lo}, n=1.0->{v_1}, n=1.01->{v_hi}"
        );
    }

    #[test]
    fn wave97b_eazy_sextractor_golden_parity() {
        // 1. evaluate_rest_all_templates_fnu exact parity with single-template evaluator
        for &lam in &[0.08_f64, 0.11, 0.25, 0.37, 0.50, 0.6563, 1.60, 3.5] {
            let all = evaluate_rest_all_templates_fnu(lam);
            for (k, &val) in all.iter().enumerate() {
                let single = evaluate_rest_template_fnu(k, lam);
                assert!(
                    (val - single).abs() / single.abs().max(1e-30) <= 1.0e-12,
                    "Template {k} mismatch at lam={lam}: {val} vs {single}"
                );
            }
        }

        // 2. convolve_3x3_gaussian parity vs naive clamped 3x3 reference
        let w = 11usize;
        let h = 9usize;
        let img: Vec<f64> = (0..(w * h))
            .map(|i| ((i as f64) * 0.37).sin() * 10.0 + (i as f64) * 0.1)
            .collect();
        let fast = convolve_3x3_gaussian(&img, w, h);
        const KERN: [[f64; 3]; 3] = [
            [1.0 / 16.0, 2.0 / 16.0, 1.0 / 16.0],
            [2.0 / 16.0, 4.0 / 16.0, 2.0 / 16.0],
            [1.0 / 16.0, 2.0 / 16.0, 1.0 / 16.0],
        ];
        for y in 0..h {
            for x in 0..w {
                let mut naive = 0.0;
                for (ky, row) in KERN.iter().enumerate() {
                    let yy = (y as isize + ky as isize - 1).clamp(0, h as isize - 1) as usize;
                    for (kx, &wt) in row.iter().enumerate() {
                        let xx = (x as isize + kx as isize - 1).clamp(0, w as isize - 1) as usize;
                        naive += wt * img[yy * w + xx];
                    }
                }
                let got = fast[y * w + x];
                assert!(
                    (got - naive).abs() / naive.abs().max(1e-12) <= 1.0e-12,
                    "3x3 Gaussian mismatch at ({x},{y}): {got} vs {naive}"
                );
            }
        }

        // 3. bilinear_upsample_mesh parity vs naive per-pixel calculation
        let mesh = vec![1.0, 2.5, 4.0, 3.0, 5.5, 7.0];
        let up = bilinear_upsample_mesh(&mesh, 3, 2, 12, 8, 4);
        for y in 0..8 {
            let fy = ((y as f64 + 0.5) / 4.0 - 0.5).clamp(0.0, 1.0);
            let y0 = fy.floor() as usize;
            let y1 = (y0 + 1).min(1);
            let ty = fy - y0 as f64;
            for x in 0..12 {
                let fx = ((x as f64 + 0.5) / 4.0 - 0.5).clamp(0.0, 2.0);
                let x0 = fx.floor() as usize;
                let x1 = (x0 + 1).min(2);
                let tx = fx - x0 as f64;
                let top = mesh[y0 * 3 + x0] * (1.0 - tx) + mesh[y0 * 3 + x1] * tx;
                let bot = mesh[y1 * 3 + x0] * (1.0 - tx) + mesh[y1 * 3 + x1] * tx;
                let naive = top * (1.0 - ty) + bot * ty;
                let got = up[y * 12 + x];
                assert!((got - naive).abs() / naive.abs().max(1e-12) <= 1.0e-12);
            }
        }
    }

    #[test]
    fn wave109d_eazy_templates_and_sersic_golden_parity() {
        // 1. Verify shared-ln evaluate_rest_all_templates_fnu matches per-template evaluate_rest_template_fnu
        for &lam in &[0.06, 0.0912, 0.15, 0.37, 0.499, 0.6563, 1.25, 1.60, 2.5, 4.8] {
            let all = evaluate_rest_all_templates_fnu(lam);
            for (k, &got) in all.iter().enumerate() {
                let ref_val = evaluate_rest_template_fnu(k, lam);
                assert!(
                    (got - ref_val).abs() <= 1e-12 * ref_val.abs().max(1e-30),
                    "Template {k} mismatch at lam={lam}: got={got}, ref={ref_val}"
                );
            }
        }

        // 2. Verify hoisted prior matches eazy_redshift_prior to <= 1e-12
        let k_mag = 22.4_f64;
        let z0 = (0.35_f64 + 0.14 * (k_mag - 20.0).clamp(0.0, 10.0)).max(0.2);
        let inv_z0_g = z0.powf(-1.4);
        for &z in &[0.0_f64, 0.25, 1.1, 3.2, 8.5] {
            let z_g = z.max(1e-3).powf(1.4);
            let exp_arg = if z > 1e-3 {
                z_g * inv_z0_g
            } else {
                z.max(0.0).powf(1.4) * inv_z0_g
            };
            let opt = (z_g * (-exp_arg).exp()).max(1e-8);
            let ref_val = eazy_redshift_prior(z, k_mag);
            assert!(
                (opt - ref_val).abs() <= 1e-12 * ref_val.abs().max(1e-30),
                "Prior mismatch at z={z}: opt={opt}, ref={ref_val}"
            );
        }

        // 3. Verify synthesize_2d_field general Sersic (n=1.5, n=4.0) matches direct sqrt().powf(1/n)
        let srcs = vec![
            SyntheticSourceSpec {
                x: 16.0,
                y: 16.0,
                peak_flux: 250.0,
                a_px: 3.2,
                b_px: 2.1,
                theta_deg: 28.0,
                sersic_n: 1.5,
            },
            SyntheticSourceSpec {
                x: 24.0,
                y: 12.0,
                peak_flux: 400.0,
                a_px: 2.5,
                b_px: 2.0,
                theta_deg: -15.0,
                sersic_n: 4.0,
            },
        ];
        let img = synthesize_2d_field(32, 32, &srcs, 0.0, 99);
        assert!(img.iter().all(|v| v.is_finite()));
        assert!(img[16 * 32 + 16] > 200.0);
    }

    #[test]
    fn wave109h_batch70_eazy_sextractor_golden_parity() {
        // 1. Verify single-ln evaluate_rest_all_templates_fnu matches per-template evaluate_rest_template_fnu
        //    to <= 1e-12 relative parity across UV, optical, Balmer/Dn4000 breaks, emission lines, and NIR.
        for &lam in &[
            0.06, 0.0912, 0.15, 0.25, 0.365, 0.3727, 0.400, 0.4990, 0.6563, 1.2, 1.60, 2.5, 4.4,
        ] {
            let all = evaluate_rest_all_templates_fnu(lam);
            for (k, &got_val) in all.iter().enumerate() {
                let ref_val = evaluate_rest_template_fnu(k, lam);
                let rel = (got_val - ref_val).abs() / ref_val.abs().max(1e-30);
                assert!(
                    rel <= 1e-12,
                    "template {k} at lam={lam} parity mismatch: opt={got_val:.15e} ref={ref_val:.15e} rel={rel:.3e}"
                );
            }
        }

        // 2. Verify fused bilinear_upsample_mesh_pair matches separate bilinear_upsample_mesh to <= 1e-12
        let mesh_a = vec![100.0, 102.5, 104.0, 98.0, 101.2, 103.8];
        let mesh_b = vec![1.1, 1.3, 1.2, 1.05, 1.25, 1.4];
        let (up_a, up_b) = bilinear_upsample_mesh_pair(&mesh_a, &mesh_b, 3, 2, 16, 12, 6);
        let ref_a = bilinear_upsample_mesh(&mesh_a, 3, 2, 16, 12, 6);
        let ref_b = bilinear_upsample_mesh(&mesh_b, 3, 2, 16, 12, 6);
        for i in 0..up_a.len() {
            assert!((up_a[i] - ref_a[i]).abs() <= 1e-12 * ref_a[i].abs().max(1.0));
            assert!((up_b[i] - ref_b[i]).abs() <= 1e-12 * ref_b[i].abs().max(1.0));
        }

        // 3. End-to-end EAZY photo-z and SExtractor/SEP smoke parity
        let ez = run_eazy_photoz(&EazyRequest::default());
        assert!(ez.z_peak.is_finite() && (ez.z_peak - 8.5).abs() < 0.35);
        assert!((ez.pz_integral - 1.0).abs() < 1e-3);

        let sx = run_sextractor_sep(&SextractorRequest::default());
        assert!(sx.n_detected >= 5);
        assert!(sx.global_back.is_finite() && sx.global_rms > 0.0);
    }

    #[test]
    fn test_half_light_radius_unbiased_on_low_snr_exponential_disk() {
        // An exponential disk (Sersic n=1) with scale length a_px = 3.0 has true half-light
        // radius r_e = 1.67835 * a_px (~3.0 px when parameterized by r_e in synthesize_2d_field).
        // With sky_rms = 1.2 and low peak_flux = 18.0, positive-clamping sky noise used to
        // bias r_50 strongly outward; signed flux accumulation normalized to flux_auto recovers
        // r_50 close to the noiseless value.
        let src = SyntheticSourceSpec {
            x: 48.0,
            y: 48.0,
            peak_flux: 18.0,
            a_px: 3.0,
            b_px: 3.0,
            theta_deg: 0.0,
            sersic_n: 1.0,
        };
        let req_clean = SextractorRequest {
            width: 96,
            height: 96,
            sky_rms: 0.05,
            detect_thresh: 6.0,
            min_area: 4,
            synthetic_sources: vec![src.clone()],
            noise_seed: 101,
            ..Default::default()
        };
        let clean = run_sextractor_sep(&req_clean);
        assert!(!clean.sources.is_empty());
        let r50_clean = clean.sources[0].half_light_radius_px;

        // Average over several noise seeds at sky_rms = 1.2 to verify unbiasedness.
        let mut r50_vals = Vec::new();
        for seed in 1u64..=8 {
            let req_noisy = SextractorRequest {
                width: 96,
                height: 96,
                sky_rms: 1.2,
                detect_thresh: 2.0,
                min_area: 4,
                synthetic_sources: vec![src.clone()],
                noise_seed: seed * 17,
                ..Default::default()
            };
            let res = run_sextractor_sep(&req_noisy);
            assert!(!res.sources.is_empty(), "Expected detection for seed {seed}");
            r50_vals.push(res.sources[0].half_light_radius_px);
        }
        let r50_mean = r50_vals.iter().sum::<f64>() / (r50_vals.len() as f64);
        assert!(
            (r50_mean - r50_clean).abs() < 0.75,
            "Expected unbiased r_50 near noiseless {r50_clean:.2} px, got mean {r50_mean:.2} px (vals={r50_vals:?})"
        );
    }

    #[test]
    fn test_elliptical_kron_flags_respect_ellipse_not_bounding_square() {
        // Elongated horizontal source (theta = 0 deg, a_px = 5.0, b_px = 1.2) placed at y = 8.0
        // (close to bottom edge y=0). Its bounding square [-auto_r..=auto_r]^2 extends past y=0
        // because auto_r ~ kron_a_px > 8, yet the Kron ellipse's minor axis kron_b_px < 7 stays
        // strictly inside the image (y >= 0). Thus flags must be 0 (not falsely flagged with 8).
        let width = 96usize;
        let height = 96usize;
        let mut image = vec![0.0_f64; width * height];
        let cx = 48.0_f64;
        let cy = 8.0_f64;
        let sx = 4.2_f64;
        let sy = 1.0_f64;
        for y in 0..height {
            for x in 0..width {
                let dx = (x as f64) - cx;
                let dy = (y as f64) - cy;
                let g = 180.0 * (-0.5 * ((dx / sx).powi(2) + (dy / sy).powi(2))).exp();
                let ripple = if (x + y) % 2 == 0 { 0.05 } else { -0.05 };
                image[y * width + x] = 100.0 + g + ripple;
            }
        }
        let res = run_sextractor_sep(&SextractorRequest {
            width,
            height,
            image,
            detect_thresh: 5.0,
            min_area: 4,
            back_size: 32,
            ..Default::default()
        });
        assert_eq!(res.sources.len(), 1);
        let s = &res.sources[0];
        assert!(
            s.kron_a_px > cy,
            "Test precondition: kron_a_px ({:.2}) must exceed cy ({cy:.2}) so bounding square crosses edge",
            s.kron_a_px
        );
        assert!(
            s.kron_b_px < cy - 1.0,
            "Test precondition: kron_b_px ({:.2}) must stay inside image boundary",
            s.kron_b_px
        );
        assert_eq!(
            s.flags & 8,
            0,
            "Elongated source whose Kron ellipse is fully in-bounds must not set boundary flag 8 (flags={})",
            s.flags
        );
        assert_eq!(s.flags, 0, "Isolated in-bounds source should have flags == 0");

        // Now place a source right at y = 2.0 so its Kron ellipse genuinely crosses y < 0.
        let mut edge_img = vec![0.0_f64; width * height];
        for y in 0..height {
            for x in 0..width {
                let dx = (x as f64) - 48.0;
                let dy = (y as f64) - 2.0;
                let g = 180.0 * (-0.5 * ((dx / 2.5).powi(2) + (dy / 2.5).powi(2))).exp();
                let ripple = if (x + y) % 2 == 0 { 0.05 } else { -0.05 };
                edge_img[y * width + x] = 100.0 + g + ripple;
            }
        }
        let edge_res = run_sextractor_sep(&SextractorRequest {
            width,
            height,
            image: edge_img,
            detect_thresh: 5.0,
            min_area: 4,
            back_size: 32,
            ..Default::default()
        });
        assert_eq!(edge_res.sources.len(), 1);
        assert_ne!(
            edge_res.sources[0].flags & 8,
            0,
            "Source whose Kron ellipse genuinely crosses y < 0 must set boundary flag 8"
        );
    }

    #[test]
    fn test_out_of_range_custom_image_is_resampled_with_warning_not_discarded() {
        // 200x200 image with a single bright source at center (100, 100).
        let src_w = 200usize;
        let src_h = 200usize;
        let mut img = vec![50.0_f64; src_w * src_h];
        for y in 0..src_h {
            for x in 0..src_w {
                let dx = (x as f64) - 100.0;
                let dy = (y as f64) - 100.0;
                let ripple = if (x + y) % 2 == 0 { 0.1 } else { -0.1 };
                img[y * src_w + x] += 400.0 * (-0.5 * (dx * dx + dy * dy) / 16.0).exp() + ripple;
            }
        }
        let res = run_sextractor_sep(&SextractorRequest {
            width: src_w,
            height: src_h,
            image: img,
            detect_thresh: 5.0,
            min_area: 4,
            back_size: 32,
            ..Default::default()
        });
        assert_eq!(res.width, 160);
        assert_eq!(res.height, 160);
        assert!(
            res.warnings.iter().any(|w| w.contains("Resampled custom image from 200x200 to 160x160")),
            "Expected explicit resampling warning, got {:?}",
            res.warnings
        );
        // Must detect the single central source near (80, 80), NOT the 6 default synthetic sources.
        assert_eq!(res.sources.len(), 1, "Custom image should not be replaced with synthetic field");
        assert!((res.sources[0].x - 80.0).abs() < 2.0);
        assert!((res.sources[0].y - 80.0).abs() < 2.0);

        // Mismatched length must emit an explicit warning rather than silently falling back.
        let mismatch = run_sextractor_sep(&SextractorRequest {
            width: 64,
            height: 64,
            image: vec![1.0; 100],
            ..Default::default()
        });
        assert!(
            mismatch.warnings.iter().any(|w| w.contains("did not match requested dimensions")),
            "Expected explicit mismatch warning, got {:?}",
            mismatch.warnings
        );
    }

    #[test]
    fn test_custom_bands_photoz_recovery_and_magnitude_prior() {
        // Generate noiseless photometry from template 0 (star-forming) at z_true = 2.4
        let z_true = 2.4_f64;
        let bands: Vec<PhotometryBand> = STANDARD_FILTERS
            .iter()
            .map(|&(name, lam_um)| {
                let lam_rest = lam_um / (1.0 + z_true);
                let flux = evaluate_rest_template_fnu(0, lam_rest) * igm_transmission(lam_rest, z_true);
                PhotometryBand {
                    band: name.to_string(),
                    lambda_um: lam_um,
                    flux_ujy: flux,
                    flux_err_ujy: (flux * 0.05).max(1e-3),
                }
            })
            .collect();
        let req_no_prior = EazyRequest {
            preset: "custom".to_string(),
            bands: bands.clone(),
            z_min: 0.0,
            z_max: 6.0,
            z_step: 0.05,
            sys_err: 0.02,
            apply_prior: false,
            odds_dz: 0.1,
        };
        let res_no_prior = run_eazy_photoz(&req_no_prior);
        assert!(
            (res_no_prior.z_peak - z_true).abs() < 0.15,
            "Expected custom bands z_peak near {z_true}, got {}",
            res_no_prior.z_peak
        );
        assert_eq!(res_no_prior.band_fits.len(), STANDARD_FILTERS.len());

        let mut req_prior = req_no_prior;
        req_prior.apply_prior = true;
        let res_prior = run_eazy_photoz(&req_prior);
        assert!(res_prior.z_peak.is_finite());
        assert!((res_prior.pz_integral - 1.0).abs() < 1e-3);
        assert!(
            (res_prior.z_peak - z_true).abs() < 0.25,
            "Expected custom bands with prior z_peak near {z_true}, got {}",
            res_prior.z_peak
        );
    }

    #[test]
    fn test_detect_external_engines_with_python_is_dynamic_not_cached() {
        // Pointing at a non-existent interpreter must report eazy_py and sep_python unavailable.
        let p_missing = detect_external_engines_with_python(Some("/nonexistent/cgs/python3"));
        assert!(p_missing.native_rust_ready);
        assert!(!p_missing.eazy_py.available);
        assert!(!p_missing.sep_python.available);
    }
}
