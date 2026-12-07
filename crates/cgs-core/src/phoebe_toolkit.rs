//! PHOEBE Eclipsing Binary Light-Curve & Radial Velocity Studio (`phoebe_toolkit`).
//!
//! Dual-Engine native Rust solver inspired by PHOEBE 2 (Prsa et al. 2016, ApJS 227, 29;
//! Conroy et al. 2020, ApJS 250, 34):
//! - Kopal / Wilson-Devinney Roche-potential binary geometry (`detached`, `semi_detached`,
//!   `contact`) with exact Newton-bisection L1/L2 Lagrange points, Eggleton (1983) Roche
//!   lobe radii, fillout factor, and 2D equatorial equipotential contours.
//! - Quadratic limb-darkened primary & secondary eclipse light-curve synthesis with
//!   concentric-annulus circle-circle overlap integration, ellipsoidal tidal modulation,
//!   irradiation/reflection, relativistic Doppler beaming, and third light.
//! - Exact Keplerian radial velocity curves ($K_1, K_2, e, \omega, i, \gamma$) with
//!   spectroscopic mass functions and eccentric secondary-eclipse phase timing.
//! - Sanitized reproducible `run_phoebe.py` script and BibTeX citation exporters.
//! - Safe, cached (`OnceLock` + 60s TTL), bounded-timeout (`<= 3s`, kill+reap) read-only
//!   local `phoebe` Python bridge probe that never exposes host filesystem paths.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

// Physical constants (IAU 2015 / CODATA 2018)
const GM_SUN_SI: f64 = 1.327_124_4e20; // m^3 s^-2
const R_SUN_M: f64 = 6.957e8; // m
const AU_M: f64 = 1.495_978_707e11; // m
const DAY_S: f64 = 86_400.0; // s
const C_KMS: f64 = 299_792.458; // km s^-1
const H_PLANCK: f64 = 6.626_070_15e-34; // J s
const K_BOLTZ: f64 = 1.380_649e-23; // J K^-1
const C_SI: f64 = 2.997_924_58e8; // m s^-1
const SIGMA_SB: f64 = 5.670_374_419e-8; // W m^-2 K^-4
const L_SUN_W: f64 = 3.828e26; // W

const MAX_PHASE_POINTS: usize = 512;
const MIN_PHASE_POINTS: usize = 61;
const ECLIPSE_ANNULI: usize = 48;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Binary Roche-lobe morphological configuration.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum BinaryMorphology {
    Detached,
    SemiDetached,
    Contact,
}

impl BinaryMorphology {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::Detached => "detached",
            Self::SemiDetached => "semi_detached",
            Self::Contact => "contact",
        }
    }
}

/// Photometric passband for Planck surface brightness ratio and limb darkening.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PhoebePassband {
    JohnsonV,
    JohnsonB,
    Tess,
    Kepler,
    SloanG,
    SloanR,
}

impl PhoebePassband {
    pub fn as_str(&self) -> &'static str {
        match self {
            Self::JohnsonV => "johnson_v",
            Self::JohnsonB => "johnson_b",
            Self::Tess => "tess",
            Self::Kepler => "kepler",
            Self::SloanG => "sloan_g",
            Self::SloanR => "sloan_r",
        }
    }

    pub fn phoebe_name(&self) -> &'static str {
        match self {
            Self::JohnsonV => "Johnson:V",
            Self::JohnsonB => "Johnson:B",
            Self::Tess => "TESS:T",
            Self::Kepler => "Kepler:mean",
            Self::SloanG => "SDSS:g",
            Self::SloanR => "SDSS:r",
        }
    }

    /// Effective wavelength in meters.
    pub fn lambda_eff_m(&self) -> f64 {
        match self {
            Self::JohnsonV => 550.0e-9,
            Self::JohnsonB => 445.0e-9,
            Self::Tess => 786.5e-9,
            Self::Kepler => 640.0e-9,
            Self::SloanG => 477.0e-9,
            Self::SloanR => 623.1e-9,
        }
    }
}

/// Observed photometric light-curve measurement supplied by the user.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedLcPoint {
    pub phase: f64,
    pub flux: f64,
    pub err: f64,
}

/// Observed radial velocity measurement supplied by the user.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedRvPoint {
    pub phase: f64,
    #[serde(default)]
    pub rv1_kms: Option<f64>,
    #[serde(default)]
    pub rv2_kms: Option<f64>,
    pub err_kms: f64,
}

/// Model-vs-observation residual for a single light-curve point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedLcResidual {
    pub phase: f64,
    pub obs_flux: f64,
    pub model_flux: f64,
    pub residual: f64,
    pub err: f64,
}

/// Model-vs-observation residual for a single radial-velocity epoch.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedRvResidual {
    pub phase: f64,
    pub obs_rv1_kms: Option<f64>,
    pub model_rv1_kms: f64,
    pub residual1_kms: Option<f64>,
    pub obs_rv2_kms: Option<f64>,
    pub model_rv2_kms: f64,
    pub residual2_kms: Option<f64>,
    pub err_kms: f64,
}

/// Summary of model-vs-uploaded observed LC/RV data comparison.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeObservedComparison {
    pub dataset_name: String,
    pub n_lc_points: usize,
    pub n_rv_points: usize,
    pub lc_rms: Option<f64>,
    pub lc_reduced_chi2: Option<f64>,
    pub rv_rms_kms: Option<f64>,
    pub rv_reduced_chi2: Option<f64>,
    pub lc_residuals: Vec<ObservedLcResidual>,
    pub rv_residuals: Vec<ObservedRvResidual>,
}

/// Parsed observed LC/RV upload payload.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ParsedObservedPhoebeData {
    pub dataset_name: String,
    pub observed_lc: Vec<ObservedLcPoint>,
    pub observed_rv: Vec<ObservedRvPoint>,
    pub warnings: Vec<String>,
}

/// Input configuration for the PHOEBE Eclipsing Binary Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct PhoebeRunRequest {
    /// Optional preset identifier (`detached_kepler`, `semi_detached_algol`,
    /// `contact_wuma`, `eccentric_eb`).
    pub preset: Option<String>,
    /// Execution mode: `"auto"` (default: upstream PHOEBE if available, else native preview),
    /// `"upstream"` (require Python `phoebe`), or `"preview"` / `"native"` (native Rust preview).
    pub engine_mode: Option<String>,
    /// Target system identifier (sanitized to `[A-Za-z0-9_-]` for script export).
    pub target_name: String,
    /// Binary Roche morphology.
    pub morphology: BinaryMorphology,
    /// Photometric passband.
    pub passband: PhoebePassband,
    /// Orbital period in days.
    pub period_days: f64,
    /// Primary star mass in solar masses.
    pub m1_msun: f64,
    /// Mass ratio q = M2 / M1.
    pub mass_ratio_q: f64,
    /// Primary equivalent radius in solar radii (clamped to Roche lobe).
    pub r1_rsun: f64,
    /// Secondary equivalent radius in solar radii (ignored for semi_detached/contact).
    pub r2_rsun: f64,
    /// Overcontact fillout factor f in [0.05, 0.95] (used when morphology == Contact).
    pub fillout_factor: f64,
    /// Primary effective temperature in Kelvin.
    pub teff1_k: f64,
    /// Secondary effective temperature in Kelvin.
    pub teff2_k: f64,
    /// Orbital inclination in degrees [5, 90].
    pub inclination_deg: f64,
    /// Orbital eccentricity e in [0, 0.85].
    pub eccentricity: f64,
    /// Argument of periastron omega in degrees [0, 360).
    pub omega_deg: f64,
    /// Systemic radial velocity gamma in km/s.
    pub gamma_kms: f64,
    /// Primary quadratic limb-darkening coefficients (u1, u2).
    pub ld1_u1: f64,
    pub ld1_u2: f64,
    /// Secondary quadratic limb-darkening coefficients (u1, u2).
    pub ld2_u1: f64,
    pub ld2_u2: f64,
    /// Bolometric albedo for irradiation/reflection (0..1).
    pub albedo1: f64,
    pub albedo2: f64,
    /// Third light fraction l3 in [0, 0.9].
    pub third_light: f64,
    /// Toggle proximity effects (ellipsoidal + reflection + Doppler beaming).
    pub include_ellipsoidal: bool,
    pub include_reflection: bool,
    pub include_beaming: bool,
    /// Number of orbital phase points across [-0.5, 0.5].
    pub n_phases: usize,
    /// Synthetic photometric noise (ppm) and RV noise (km/s) for mock observations.
    pub lc_noise_ppm: f64,
    pub rv_noise_kms: f64,
    /// Deterministic PRNG seed for synthetic observations.
    pub seed: u64,
    /// Optional user-uploaded observed light curve points for real residual/chi2 evaluation.
    #[serde(default)]
    pub observed_lc: Option<Vec<ObservedLcPoint>>,
    /// Optional user-uploaded observed radial velocity points for real residual/chi2 evaluation.
    #[serde(default)]
    pub observed_rv: Option<Vec<ObservedRvPoint>>,
    /// Optional display name for uploaded observed dataset.
    #[serde(default)]
    pub observed_dataset_name: Option<String>,
}

impl Default for PhoebeRunRequest {
    fn default() -> Self {
        Self::from_preset("detached_kepler")
    }
}

impl PhoebeRunRequest {
    /// Canonical list of recognized eclipsing-binary preset identifiers.
    pub const KNOWN_PRESETS: &'static [&'static str] = &[
        "detached_kepler",
        "semi_detached_algol",
        "contact_wuma",
        "eccentric_eb",
    ];

    /// Build a calibrated astrophysical eclipsing binary preset, returning `None`
    /// for unrecognized preset identifiers.
    pub fn try_from_preset(preset: &str) -> Option<Self> {
        match preset.trim().to_ascii_lowercase().as_str() {
            "semi_detached_algol" | "algol" => Some(Self {
                preset: Some("semi_detached_algol".to_string()),
                engine_mode: Some("auto".to_string()),
                target_name: "Algol_Beta_Per".to_string(),
                morphology: BinaryMorphology::SemiDetached,
                passband: PhoebePassband::JohnsonV,
                period_days: 2.8673,
                m1_msun: 3.17,
                mass_ratio_q: 0.22,
                r1_rsun: 2.73,
                r2_rsun: 3.48,
                fillout_factor: 0.0,
                teff1_k: 13_000.0,
                teff2_k: 4_500.0,
                inclination_deg: 81.4,
                eccentricity: 0.0,
                omega_deg: 90.0,
                gamma_kms: 4.0,
                ld1_u1: 0.28,
                ld1_u2: 0.24,
                ld2_u1: 0.62,
                ld2_u2: 0.16,
                albedo1: 1.0,
                albedo2: 0.5,
                third_light: 0.06,
                include_ellipsoidal: true,
                include_reflection: true,
                include_beaming: true,
                n_phases: 201,
                lc_noise_ppm: 1800.0,
                rv_noise_kms: 2.5,
                seed: 2024,
                observed_lc: None,
                observed_rv: None,
                observed_dataset_name: None,
            }),
            "contact_wuma" | "wuma" => Some(Self {
                preset: Some("contact_wuma".to_string()),
                engine_mode: Some("auto".to_string()),
                target_name: "W_UMa_Contact".to_string(),
                morphology: BinaryMorphology::Contact,
                passband: PhoebePassband::Tess,
                period_days: 0.3336,
                m1_msun: 1.19,
                mass_ratio_q: 0.48,
                r1_rsun: 1.08,
                r2_rsun: 0.78,
                fillout_factor: 0.25,
                teff1_k: 6_100.0,
                teff2_k: 5_950.0,
                inclination_deg: 84.0,
                eccentricity: 0.0,
                omega_deg: 90.0,
                gamma_kms: -12.0,
                ld1_u1: 0.36,
                ld1_u2: 0.26,
                ld2_u1: 0.38,
                ld2_u2: 0.25,
                albedo1: 0.5,
                albedo2: 0.5,
                third_light: 0.0,
                include_ellipsoidal: true,
                include_reflection: true,
                include_beaming: true,
                n_phases: 201,
                lc_noise_ppm: 2500.0,
                rv_noise_kms: 4.0,
                seed: 3030,
                observed_lc: None,
                observed_rv: None,
                observed_dataset_name: None,
            }),
            "eccentric_eb" | "eccentric" => Some(Self {
                preset: Some("eccentric_eb".to_string()),
                engine_mode: Some("auto".to_string()),
                target_name: "DI_Her_Eccentric".to_string(),
                morphology: BinaryMorphology::Detached,
                passband: PhoebePassband::Kepler,
                period_days: 10.55,
                m1_msun: 2.20,
                mass_ratio_q: 0.85,
                r1_rsun: 1.95,
                r2_rsun: 1.70,
                fillout_factor: 0.0,
                teff1_k: 8_800.0,
                teff2_k: 7_900.0,
                inclination_deg: 88.8,
                eccentricity: 0.38,
                omega_deg: 35.0,
                gamma_kms: 15.0,
                ld1_u1: 0.25,
                ld1_u2: 0.28,
                ld2_u1: 0.29,
                ld2_u2: 0.27,
                albedo1: 1.0,
                albedo2: 1.0,
                third_light: 0.0,
                include_ellipsoidal: true,
                include_reflection: true,
                include_beaming: true,
                n_phases: 241,
                lc_noise_ppm: 1200.0,
                rv_noise_kms: 1.8,
                seed: 4040,
                observed_lc: None,
                observed_rv: None,
                observed_dataset_name: None,
            }),
            "detached_kepler" | "detached" => Some(Self {
                preset: Some("detached_kepler".to_string()),
                engine_mode: Some("auto".to_string()),
                target_name: "Kepler_Detached_EB".to_string(),
                morphology: BinaryMorphology::Detached,
                passband: PhoebePassband::Kepler,
                period_days: 4.20,
                m1_msun: 1.35,
                mass_ratio_q: 0.78,
                r1_rsun: 1.45,
                r2_rsun: 1.08,
                fillout_factor: 0.0,
                teff1_k: 6_500.0,
                teff2_k: 5_650.0,
                inclination_deg: 88.5,
                eccentricity: 0.0,
                omega_deg: 90.0,
                gamma_kms: -8.5,
                ld1_u1: 0.34,
                ld1_u2: 0.28,
                ld2_u1: 0.44,
                ld2_u2: 0.23,
                albedo1: 0.5,
                albedo2: 0.5,
                third_light: 0.0,
                include_ellipsoidal: true,
                include_reflection: true,
                include_beaming: true,
                n_phases: 201,
                lc_noise_ppm: 1000.0,
                rv_noise_kms: 1.5,
                seed: 1010,
                observed_lc: None,
                observed_rv: None,
                observed_dataset_name: None,
            }),
            _ => None,
        }
    }

    /// Build a calibrated astrophysical eclipsing binary preset, falling back to
    /// `detached_kepler` for unrecognized identifiers.
    pub fn from_preset(preset: &str) -> Self {
        Self::try_from_preset(preset)
            .unwrap_or_else(|| Self::try_from_preset("detached_kepler").expect("known preset"))
    }
}

/// Sanitized point on the phase-folded light curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeLightCurvePoint {
    pub phase: f64,
    pub flux_norm: f64,
    pub flux_eclipse_only: f64,
    pub delta_ellipsoidal: f64,
    pub delta_reflection: f64,
    pub delta_beaming: f64,
    pub delta_mag: f64,
    pub obs_flux: f64,
    pub obs_err: f64,
    pub sky_sep_rsun: f64,
}

/// Sanitized point on the phase-folded radial velocity curves.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeRvPoint {
    pub phase: f64,
    pub rv1_kms: f64,
    pub rv2_kms: f64,
    pub obs_rv1_kms: f64,
    pub obs_rv2_kms: f64,
    pub rv_err_kms: f64,
}

/// 2D equatorial Roche contour point in units of orbital semi-major axis `a`
/// (origin at primary center, secondary at x = 1.0).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RocheContourPoint {
    pub x: f64,
    pub y: f64,
}

/// Roche-potential geometry diagnostics and 2D equatorial contours.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeRocheGeometry {
    pub morphology: BinaryMorphology,
    pub x_l1: f64,
    pub x_l2: f64,
    pub omega_l1: f64,
    pub omega_l2: f64,
    pub omega1: f64,
    pub omega2: f64,
    pub r_lobe1_a: f64,
    pub r_lobe2_a: f64,
    pub r1_eff_rsun: f64,
    pub r2_eff_rsun: f64,
    pub r1_over_rl1: f64,
    pub r2_over_rl2: f64,
    pub fillout_factor: f64,
    pub primary_contour: Vec<RocheContourPoint>,
    pub secondary_contour: Vec<RocheContourPoint>,
    pub lobe1_contour: Vec<RocheContourPoint>,
    pub lobe2_contour: Vec<RocheContourPoint>,
}

/// Derived orbital, photometric, and spectroscopic diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeDerivedMetrics {
    pub semi_major_axis_rsun: f64,
    pub semi_major_axis_au: f64,
    pub m1_msun: f64,
    pub m2_msun: f64,
    pub total_mass_msun: f64,
    pub k1_kms: f64,
    pub k2_kms: f64,
    pub mass_function_msun: f64,
    pub m1_sin3i_msun: f64,
    pub m2_sin3i_msun: f64,
    pub l1_lsun: f64,
    pub l2_lsun: f64,
    pub flux_ratio_j: f64,
    pub primary_eclipse_depth: f64,
    pub secondary_eclipse_depth: f64,
    pub primary_eclipse_mag: f64,
    pub secondary_eclipse_mag: f64,
    pub secondary_eclipse_phase: f64,
    pub ellipsoidal_amp_ppm: f64,
    pub reflection_amp_ppm: f64,
    pub beaming_amp_ppm: f64,
    pub is_eclipsing: bool,
    pub is_total_eclipse: bool,
    pub lc_reduced_chi2: f64,
    pub rv_reduced_chi2: f64,
}

/// Full response returned by `run_phoebe_toolkit`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeRunResponse {
    pub toolkit_id: String,
    pub engine_mode: String,
    pub engine_used: String,
    pub engine_label: String,
    pub upstream_version: Option<String>,
    pub fallback_reason: Option<String>,
    pub env_group: Option<String>,
    pub config: PhoebeRunRequest,
    pub roche: PhoebeRocheGeometry,
    pub derived: PhoebeDerivedMetrics,
    pub light_curve: Vec<PhoebeLightCurvePoint>,
    pub rv_curve: Vec<PhoebeRvPoint>,
    pub observed_comparison: Option<PhoebeObservedComparison>,
    pub run_phoebe_py: String,
    pub bibtex: String,
}

/// Safe, path-free local external `phoebe` Python bridge status.
/// Never exposes `sys.executable` or raw host filesystem paths.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PhoebeBridgeStatus {
    pub toolkit_id: String,
    pub native_engine: String,
    pub native_available: bool,
    pub external_available: bool,
    pub phoebe_available: bool,
    pub phoebe_version: Option<String>,
    pub scipy_available: bool,
    pub emcee_available: bool,
    pub env_group: Option<String>,
    pub mode: String,
    pub message: String,
    pub install_command: String,
    pub probe_cached: bool,
}

// ---------------------------------------------------------------------------
// Sanitization & Validation Helpers
// ---------------------------------------------------------------------------

/// Sanitize any identifier string strictly to `[A-Za-z0-9_-]` (max 64 chars)
/// to guarantee zero Python script injection.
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

use crate::text_util::sanitize_version_opt as sanitize_version_string;

fn check_finite(name: &str, val: f64) -> Result<f64, String> {
    if !val.is_finite() {
        return Err(format!("Parameter '{name}' must be a finite number"));
    }
    Ok(val)
}

const MAX_OBSERVED_POINTS: usize = 10_000;

fn wrap_phase_signed(phase: f64) -> f64 {
    let mut p = (phase + 0.5).rem_euclid(1.0) - 0.5;
    if (p + 0.5).abs() < 1e-12 && phase > 0.0 {
        p = 0.5;
    }
    p
}

/// Validate and normalize a `PhoebeRunRequest`, returning an error on non-finite values
/// or invalid `engine_mode` / observed table entries.
pub fn validate_and_clamp_request(req: &PhoebeRunRequest) -> Result<PhoebeRunRequest, String> {
    let period_days = check_finite("period_days", req.period_days)?.clamp(0.15, 500.0);
    let m1_msun = check_finite("m1_msun", req.m1_msun)?.clamp(0.1, 60.0);
    let mass_ratio_q = check_finite("mass_ratio_q", req.mass_ratio_q)?.clamp(0.05, 5.0);
    let r1_rsun = check_finite("r1_rsun", req.r1_rsun)?.clamp(0.08, 150.0);
    let r2_rsun = check_finite("r2_rsun", req.r2_rsun)?.clamp(0.08, 150.0);
    let fillout_factor = check_finite("fillout_factor", req.fillout_factor)?.clamp(0.0, 0.95);
    let teff1_k = check_finite("teff1_k", req.teff1_k)?.clamp(2_500.0, 45_000.0);
    let teff2_k = check_finite("teff2_k", req.teff2_k)?.clamp(2_500.0, 45_000.0);
    let inclination_deg = check_finite("inclination_deg", req.inclination_deg)?.clamp(5.0, 90.0);
    let raw_ecc = check_finite("eccentricity", req.eccentricity)?.clamp(0.0, 0.85);
    // Contact systems circularize rapidly; enforce e = 0 for Contact
    let eccentricity = match req.morphology {
        BinaryMorphology::Contact => 0.0,
        _ => raw_ecc,
    };
    let omega_deg = check_finite("omega_deg", req.omega_deg)?.rem_euclid(360.0);
    let gamma_kms = check_finite("gamma_kms", req.gamma_kms)?.clamp(-500.0, 500.0);
    let ld1_u1 = check_finite("ld1_u1", req.ld1_u1)?.clamp(0.0, 1.0);
    let ld1_u2 = check_finite("ld1_u2", req.ld1_u2)?.clamp(-0.5, 0.8);
    let ld2_u1 = check_finite("ld2_u1", req.ld2_u1)?.clamp(0.0, 1.0);
    let ld2_u2 = check_finite("ld2_u2", req.ld2_u2)?.clamp(-0.5, 0.8);
    let albedo1 = check_finite("albedo1", req.albedo1)?.clamp(0.0, 1.0);
    let albedo2 = check_finite("albedo2", req.albedo2)?.clamp(0.0, 1.0);
    let third_light = check_finite("third_light", req.third_light)?.clamp(0.0, 0.9);
    let lc_noise_ppm = check_finite("lc_noise_ppm", req.lc_noise_ppm)?.clamp(0.0, 100_000.0);
    let rv_noise_kms = check_finite("rv_noise_kms", req.rv_noise_kms)?.clamp(0.0, 50.0);

    let n_phases = req.n_phases.clamp(MIN_PHASE_POINTS, MAX_PHASE_POINTS);
    let target_name = sanitize_identifier(&req.target_name, "PHOEBE_Binary");

    let engine_mode = match req.engine_mode.as_deref().map(str::trim) {
        None | Some("") | Some("auto") => Some("auto".to_string()),
        Some("upstream") | Some("upstream_phoebe") => Some("upstream".to_string()),
        Some("preview") | Some("native") | Some("analytical_preview") | Some("native_rust_phoebe") => {
            Some("preview".to_string())
        }
        Some(other) => {
            return Err(format!(
                "Invalid engine_mode '{other}': expected 'auto', 'upstream', or 'preview'"
            ));
        }
    };

    let observed_lc = match &req.observed_lc {
        None => None,
        Some(pts) => {
            if pts.len() > MAX_OBSERVED_POINTS {
                return Err(format!(
                    "observed_lc exceeds maximum of {MAX_OBSERVED_POINTS} points"
                ));
            }
            let mut out = Vec::with_capacity(pts.len());
            for (idx, p) in pts.iter().enumerate() {
                let phase = wrap_phase_signed(check_finite(
                    &format!("observed_lc[{idx}].phase"),
                    p.phase,
                )?);
                let flux = check_finite(&format!("observed_lc[{idx}].flux"), p.flux)?;
                let err = check_finite(&format!("observed_lc[{idx}].err"), p.err)?;
                if err <= 0.0 {
                    return Err(format!("observed_lc[{idx}].err must be > 0"));
                }
                out.push(ObservedLcPoint { phase, flux, err });
            }
            if out.is_empty() {
                None
            } else {
                Some(out)
            }
        }
    };

    let observed_rv = match &req.observed_rv {
        None => None,
        Some(pts) => {
            if pts.len() > MAX_OBSERVED_POINTS {
                return Err(format!(
                    "observed_rv exceeds maximum of {MAX_OBSERVED_POINTS} points"
                ));
            }
            let mut out = Vec::with_capacity(pts.len());
            for (idx, p) in pts.iter().enumerate() {
                let phase = wrap_phase_signed(check_finite(
                    &format!("observed_rv[{idx}].phase"),
                    p.phase,
                )?);
                let rv1_kms = match p.rv1_kms {
                    Some(v) => Some(check_finite(&format!("observed_rv[{idx}].rv1_kms"), v)?),
                    None => None,
                };
                let rv2_kms = match p.rv2_kms {
                    Some(v) => Some(check_finite(&format!("observed_rv[{idx}].rv2_kms"), v)?),
                    None => None,
                };
                if rv1_kms.is_none() && rv2_kms.is_none() {
                    return Err(format!(
                        "observed_rv[{idx}] must include at least one of rv1_kms or rv2_kms"
                    ));
                }
                let err_kms = check_finite(&format!("observed_rv[{idx}].err_kms"), p.err_kms)?;
                if err_kms <= 0.0 {
                    return Err(format!("observed_rv[{idx}].err_kms must be > 0"));
                }
                out.push(ObservedRvPoint {
                    phase,
                    rv1_kms,
                    rv2_kms,
                    err_kms,
                });
            }
            if out.is_empty() {
                None
            } else {
                Some(out)
            }
        }
    };

    let observed_dataset_name = req
        .observed_dataset_name
        .as_deref()
        .map(|s| sanitize_identifier(s, "uploaded_dataset"));

    Ok(PhoebeRunRequest {
        preset: req
            .preset
            .as_ref()
            .map(|p| sanitize_identifier(p, "detached_kepler")),
        engine_mode,
        target_name,
        morphology: req.morphology,
        passband: req.passband,
        period_days,
        m1_msun,
        mass_ratio_q,
        r1_rsun,
        r2_rsun,
        fillout_factor,
        teff1_k,
        teff2_k,
        inclination_deg,
        eccentricity,
        omega_deg,
        gamma_kms,
        ld1_u1,
        ld1_u2,
        ld2_u1,
        ld2_u2,
        albedo1,
        albedo2,
        third_light,
        include_ellipsoidal: req.include_ellipsoidal,
        include_reflection: req.include_reflection,
        include_beaming: req.include_beaming,
        n_phases,
        lc_noise_ppm,
        rv_noise_kms,
        seed: req.seed,
        observed_lc,
        observed_rv,
        observed_dataset_name,
    })
}

// ---------------------------------------------------------------------------
// Roche Potential & Geometry Solver
// ---------------------------------------------------------------------------

/// Kopal dimensionless Roche potential in corotating frame (primary at x=0, secondary at x=1).
#[inline]
pub fn roche_potential(x: f64, y: f64, z: f64, q: f64) -> f64 {
    let yz2 = y * y + z * z;
    let xm1 = x - 1.0;
    let r1 = (x * x + yz2).sqrt().max(1e-9);
    let r2 = (xm1 * xm1 + yz2).sqrt().max(1e-9);
    1.0 / r1 + q * (1.0 / r2 - x) + 0.5 * (1.0 + q) * (x * x + y * y)
}

/// Derivative dOmega/dx along the line of centers (y = 0, z = 0).
fn d_omega_dx(x: f64, q: f64) -> f64 {
    let s1 = if x >= 0.0 { 1.0 } else { -1.0 };
    let s2 = if x >= 1.0 { 1.0 } else { -1.0 };
    -s1 / (x * x).max(1e-18) - q * s2 / ((x - 1.0) * (x - 1.0)).max(1e-18) - q + (1.0 + q) * x
}

/// Solve for inner Lagrange point x_L1 in (0, 1) via bisection.
pub fn solve_x_l1(q: f64) -> f64 {
    let mut lo = 1e-6_f64;
    let mut hi = 1.0 - 1e-6_f64;
    for _ in 0..80 {
        let mid = 0.5 * (lo + hi);
        if d_omega_dx(mid, q) < 0.0 {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    0.5 * (lo + hi)
}

/// Solve for outer Lagrange point x_L2 (beyond the less massive star).
pub fn solve_x_l2(q: f64) -> f64 {
    if q <= 1.0 {
        // Beyond secondary (x > 1)
        let mut lo = 1.0 + 1e-5_f64;
        let mut hi = 3.0_f64;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if d_omega_dx(mid, q) < 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    } else {
        // Beyond primary (x < 0)
        let mut lo = -3.0_f64;
        let mut hi = -1e-5_f64;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if d_omega_dx(mid, q) < 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }
}

/// Solve for outer Lagrange point x_L3 (beyond the more massive star).
pub fn solve_x_l3(q: f64) -> f64 {
    if q <= 1.0 {
        // Beyond primary (x < 0)
        let mut lo = -3.0_f64;
        let mut hi = -1e-5_f64;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if d_omega_dx(mid, q) < 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    } else {
        // Beyond secondary (x > 1)
        let mut lo = 1.0 + 1e-5_f64;
        let mut hi = 3.0_f64;
        for _ in 0..80 {
            let mid = 0.5 * (lo + hi);
            if d_omega_dx(mid, q) < 0.0 {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        0.5 * (lo + hi)
    }
}

/// Eggleton (1983, ApJ 268, 368) volume-equivalent Roche lobe radius R_L / a.
pub fn eggleton_roche_radius(q_star: f64) -> f64 {
    let q13 = q_star.cbrt();
    let q23 = q13 * q13;
    (0.49 * q23) / (0.6 * q23 + (1.0 + q13).ln())
}

/// Trace a 2D equatorial equipotential contour around `center_x` (0.0 for primary, 1.0 for secondary)
/// at target potential `omega_target`, bounded toward L1 by `r_inner_max` and away from L1 by
/// `r_outer_max` (the L2/L3 saddle distance) so outer lobes are never truncated at `q != 1`.
fn trace_roche_contour_bounded(
    center_x: f64,
    omega_target: f64,
    q: f64,
    r_inner_max: f64,
    r_outer_max: f64,
    n_angles: usize,
) -> Vec<RocheContourPoint> {
    let mut pts = Vec::with_capacity(n_angles + 1);
    let dtheta = 2.0 * PI / (n_angles as f64);
    let half_one_plus_q = 0.5 * (1.0 + q);
    let r_inner = r_inner_max.max(2e-4);
    let r_outer = r_outer_max.max(r_inner);
    let at_primary = center_x == 0.0;
    let at_secondary = center_x == 1.0;

    for i in 0..=n_angles {
        let (st, ct) = (dtheta * (i as f64)).sin_cos();
        let mut lo = 1e-4_f64;
        let mut hi = if at_primary && ct > 0.0 {
            r_outer.min(r_inner / ct)
        } else if at_secondary && ct < 0.0 {
            r_outer.min(r_inner / (-ct))
        } else {
            r_outer
        }
        .max(2e-4);
        // Omega decreases monotonically outward from star center until saddle point
        for _ in 0..46 {
            let mid = 0.5 * (lo + hi);
            let x = center_x + mid * ct;
            let y = mid * st;
            let y2 = y * y;
            let om = if at_primary {
                let r1 = mid.max(1e-9);
                let xm1 = x - 1.0;
                let r2 = (xm1 * xm1 + y2).sqrt().max(1e-9);
                1.0 / r1 + q * (1.0 / r2 - x) + half_one_plus_q * (mid * mid)
            } else if at_secondary {
                let r1 = (x * x + y2).sqrt().max(1e-9);
                let r2 = mid.max(1e-9);
                1.0 / r1 + q * (1.0 / r2 - x) + half_one_plus_q * (x * x + y2)
            } else {
                roche_potential(x, y, 0.0, q)
            };
            if om > omega_target {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let r = 0.5 * (lo + hi);
        pts.push(RocheContourPoint {
            x: center_x + r * ct,
            y: r * st,
        });
    }
    pts
}

#[cfg(test)]
fn trace_roche_contour(
    center_x: f64,
    omega_target: f64,
    q: f64,
    r_max: f64,
    n_angles: usize,
) -> Vec<RocheContourPoint> {
    trace_roche_contour_bounded(center_x, omega_target, q, r_max, r_max, n_angles)
}

fn solve_roche_geometry(cfg: &PhoebeRunRequest, a_rsun: f64) -> PhoebeRocheGeometry {
    let q = cfg.mass_ratio_q;
    let x_l1 = solve_x_l1(q);
    let x_l2 = solve_x_l2(q);
    let x_l3 = solve_x_l3(q);
    let omega_l1 = roche_potential(x_l1, 0.0, 0.0, q);
    let omega_l2 = roche_potential(x_l2, 0.0, 0.0, q);

    let r_lobe1_a = eggleton_roche_radius(1.0 / q);
    let r_lobe2_a = eggleton_roche_radius(q);
    // At periastron, effective Roche lobe shrinks by (1 - e)
    let peri_scale = (1.0 - cfg.eccentricity).max(0.15);
    let r_lobe1_rsun = r_lobe1_a * a_rsun * peri_scale;
    let r_lobe2_rsun = r_lobe2_a * a_rsun * peri_scale;

    let (r1_eff_rsun, r2_eff_rsun, omega1, omega2, fillout_factor) = match cfg.morphology {
        BinaryMorphology::Detached => {
            let r1 = cfg.r1_rsun.min(0.98 * r_lobe1_rsun);
            let r2 = cfg.r2_rsun.min(0.98 * r_lobe2_rsun);
            let om1 = roche_potential(0.0, 0.0, (r1 / a_rsun).max(1e-4), q).max(omega_l1 * 1.01);
            let om2 = roche_potential(1.0, 0.0, (r2 / a_rsun).max(1e-4), q).max(omega_l1 * 1.01);
            let f_neg = -((om1.min(om2) - omega_l1) / (omega_l1 - omega_l2).max(1e-6)).min(10.0);
            (r1, r2, om1, om2, f_neg)
        }
        BinaryMorphology::SemiDetached => {
            let r1 = cfg.r1_rsun.min(0.98 * r_lobe1_rsun);
            let r2 = r_lobe2_rsun;
            let om1 = roche_potential(0.0, 0.0, (r1 / a_rsun).max(1e-4), q).max(omega_l1 * 1.01);
            (r1, r2, om1, omega_l1, 0.0)
        }
        BinaryMorphology::Contact => {
            let f = cfg.fillout_factor.clamp(0.05, 0.95);
            let omega_common = omega_l1 - f * (omega_l1 - omega_l2);
            // Volume-equivalent radii grow smoothly above Roche lobe with fillout factor
            let scale = 1.0 + 0.14 * f;
            let r1 = r_lobe1_rsun * scale;
            let r2 = r_lobe2_rsun * scale;
            (r1, r2, omega_common, omega_common, f)
        }
    };

    let n_ang = 72;
    // Outer saddle distance for primary (x < 0) and secondary (x > 1)
    let r1_outer_max = if q <= 1.0 { x_l3.abs() } else { x_l2.abs() };
    let r2_outer_max = if q <= 1.0 { x_l2 - 1.0 } else { x_l3 - 1.0 };

    let lobe1_contour = trace_roche_contour_bounded(0.0, omega_l1, q, x_l1, r1_outer_max, n_ang);
    let lobe2_contour =
        trace_roche_contour_bounded(1.0, omega_l1, q, 1.0 - x_l1, r2_outer_max, n_ang);

    let (primary_contour, secondary_contour) = (
        trace_roche_contour_bounded(0.0, omega1, q, x_l1, r1_outer_max, n_ang),
        trace_roche_contour_bounded(1.0, omega2, q, 1.0 - x_l1, r2_outer_max, n_ang),
    );

    PhoebeRocheGeometry {
        morphology: cfg.morphology,
        x_l1,
        x_l2,
        omega_l1,
        omega_l2,
        omega1,
        omega2,
        r_lobe1_a,
        r_lobe2_a,
        r1_eff_rsun,
        r2_eff_rsun,
        r1_over_rl1: r1_eff_rsun / r_lobe1_rsun.max(1e-9),
        r2_over_rl2: r2_eff_rsun / r_lobe2_rsun.max(1e-9),
        fillout_factor,
        primary_contour,
        secondary_contour,
        lobe1_contour,
        lobe2_contour,
    }
}

// ---------------------------------------------------------------------------
// Keplerian Orbit, Planck Surface Brightness & Limb-Darkened Eclipses
// ---------------------------------------------------------------------------

/// Solve Kepler's equation M = E - e sin(E) via Newton-Raphson.
pub fn solve_kepler_equation(mean_anomaly: f64, ecc: f64) -> f64 {
    let m = mean_anomaly.rem_euclid(2.0 * PI);
    if ecc < 1e-12 {
        return m;
    }
    let mut e_anom = if ecc < 0.8 { m } else { PI };
    for _ in 0..32 {
        let (sin_e, cos_e) = e_anom.sin_cos();
        let f = e_anom - ecc * sin_e - m;
        let fp = 1.0 - ecc * cos_e;
        let delta = f / fp.max(1e-12);
        e_anom -= delta;
        if delta.abs() < 1e-12 {
            break;
        }
    }
    e_anom
}

/// Convert true anomaly `nu` to mean anomaly `M`.
fn true_to_mean_anomaly(nu: f64, ecc: f64) -> f64 {
    if ecc < 1e-12 {
        return nu.rem_euclid(2.0 * PI);
    }
    let (sin_nu, cos_nu) = nu.sin_cos();
    let inv_denom = 1.0 / (1.0 + ecc * cos_nu);
    let sin_e = ((1.0 - ecc * ecc).sqrt() * sin_nu) * inv_denom;
    let cos_e = (ecc + cos_nu) * inv_denom;
    let e_anom = sin_e.atan2(cos_e);
    (e_anom - ecc * e_anom.sin()).rem_euclid(2.0 * PI)
}

/// Convert eccentric anomaly `E` to true anomaly `nu` using precomputed `sqrt(1 - e^2)`.
#[inline]
fn eccentric_to_true_anomaly_fast(e_anom: f64, ecc: f64, sqrt_1me2: f64) -> f64 {
    let (sin_e, cos_e) = e_anom.sin_cos();
    let inv_denom = 1.0 / (1.0 - ecc * cos_e);
    let sin_nu = (sqrt_1me2 * sin_e) * inv_denom;
    let cos_nu = (cos_e - ecc) * inv_denom;
    sin_nu.atan2(cos_nu)
}

/// Planck spectral radiance B_lambda(T) up to a constant factor (for flux ratios).
fn planck_relative(lambda_m: f64, teff_k: f64) -> f64 {
    let x = (H_PLANCK * C_SI) / (lambda_m * K_BOLTZ * teff_k.max(500.0));
    if x > 700.0 {
        return 0.0;
    }
    1.0 / x.exp_m1().max(1e-300)
}

/// Overflow- and cancellation-free relativistic Doppler beaming factor
/// $\alpha_{\rm beam}(x) = \frac{x e^x}{e^x - 1} = \frac{x}{1 - e^{-x}}$.
#[inline]
fn doppler_beaming_alpha(x: f64) -> f64 {
    if !x.is_finite() || x <= 0.0 {
        return 1.0;
    }
    if x > 40.0 {
        x
    } else if x < 1.0e-6 {
        1.0 + 0.5 * x + (x * x) / 12.0
    } else {
        x / (-(-x).exp_m1())
    }
}

/// Precomputed annular limb-darkening weights and prefix sums for fast eclipse
/// occultation evaluation across all orbital phases.
struct LimbDarkeningTable {
    weights: [f64; ECLIPSE_ANNULI],
    prefix_weights: [f64; ECLIPSE_ANNULI + 1],
    inv_total_flux: f64,
}

impl LimbDarkeningTable {
    fn new(u1: f64, u2: f64) -> Self {
        let drho = 1.0 / (ECLIPSE_ANNULI as f64);
        let mut weights = [0.0_f64; ECLIPSE_ANNULI];
        let mut prefix_weights = [0.0_f64; ECLIPSE_ANNULI + 1];
        let mut total_flux = 0.0_f64;

        for i in 0..ECLIPSE_ANNULI {
            let rho = (i as f64 + 0.5) * drho;
            let mu = (1.0 - rho * rho).max(0.0).sqrt();
            let one_minus_mu = 1.0 - mu;
            let intensity =
                (1.0 - u1 * one_minus_mu - u2 * one_minus_mu * one_minus_mu).max(0.0);
            let weight = intensity * 2.0 * rho * drho;
            weights[i] = weight;
            total_flux += weight;
            prefix_weights[i + 1] = total_flux;
        }

        let inv_total_flux = if total_flux > 0.0 {
            1.0 / total_flux
        } else {
            0.0
        };
        Self {
            weights,
            prefix_weights,
            inv_total_flux,
        }
    }

    #[inline]
    fn obscured_fraction(&self, d: f64, r_eclipsed: f64, r_occulter: f64) -> f64 {
        if r_eclipsed <= 0.0
            || r_occulter <= 0.0
            || d >= r_eclipsed + r_occulter
            || self.inv_total_flux == 0.0
        {
            return 0.0;
        }
        if d + r_eclipsed <= r_occulter {
            return 1.0;
        }

        let n_f = ECLIPSE_ANNULI as f64;
        let drho = 1.0 / n_f;
        let mut obscured_flux = 0.0_f64;

        // 1. Annuli completely inside the occulter (d + r <= r_occulter)
        let i_lo = if d < r_occulter {
            let rho_full = (r_occulter - d) / r_eclipsed;
            let mut full_end = ((rho_full * n_f - 0.5).floor() as isize + 1)
                .clamp(0, ECLIPSE_ANNULI as isize) as usize;
            while full_end < ECLIPSE_ANNULI
                && d + ((full_end as f64 + 0.5) * drho) * r_eclipsed <= r_occulter
            {
                full_end += 1;
            }
            while full_end > 0
                && d + (((full_end - 1) as f64 + 0.5) * drho) * r_eclipsed > r_occulter
            {
                full_end -= 1;
            }
            obscured_flux += self.prefix_weights[full_end];
            full_end
        } else {
            // Annuli with r <= d - r_occulter are completely outside the occulter
            let rho_lo = (d - r_occulter) / r_eclipsed;
            let mut lo = ((rho_lo * n_f - 0.5).floor() as isize + 1)
                .clamp(0, ECLIPSE_ANNULI as isize) as usize;
            while lo < ECLIPSE_ANNULI
                && d >= ((lo as f64 + 0.5) * drho) * r_eclipsed + r_occulter
            {
                lo += 1;
            }
            while lo > 0
                && d < (((lo - 1) as f64 + 0.5) * drho) * r_eclipsed + r_occulter
            {
                lo -= 1;
            }
            lo
        };

        // 2. Upper bound of partially overlapping annuli (r < d + r_occulter)
        let rho_hi = (d + r_occulter) / r_eclipsed;
        let mut i_hi_excl =
            ((rho_hi * n_f - 0.5).ceil() as isize).clamp(0, ECLIPSE_ANNULI as isize) as usize;
        while i_hi_excl < ECLIPSE_ANNULI
            && ((i_hi_excl as f64 + 0.5) * drho) * r_eclipsed < d + r_occulter
        {
            i_hi_excl += 1;
        }
        while i_hi_excl > 0
            && (((i_hi_excl - 1) as f64 + 0.5) * drho) * r_eclipsed >= d + r_occulter
        {
            i_hi_excl -= 1;
        }

        // 3. Partially overlapping annuli only
        if i_lo < i_hi_excl {
            let d2 = d * d;
            let rocc2 = r_occulter * r_occulter;
            let two_d = 2.0 * d;
            let inv_pi = std::f64::consts::FRAC_1_PI;
            for (offset, &w) in self.weights[i_lo..i_hi_excl].iter().enumerate() {
                let r = (((i_lo + offset) as f64 + 0.5) * drho) * r_eclipsed;
                let cos_theta = ((d2 + r * r - rocc2) / (two_d * r)).clamp(-1.0, 1.0);
                obscured_flux += w * (cos_theta.acos() * inv_pi);
            }
        }

        (obscured_flux * self.inv_total_flux).clamp(0.0, 1.0)
    }
}

/// Exact obscured flux fraction of a quadratic limb-darkened disk of radius `r_eclipsed`
/// occulted by a disk of radius `r_occulter` at sky-projected separation `d`.
pub fn limb_darkened_obscured_fraction(
    d: f64,
    r_eclipsed: f64,
    r_occulter: f64,
    u1: f64,
    u2: f64,
) -> f64 {
    if r_eclipsed <= 0.0 || r_occulter <= 0.0 || d >= r_eclipsed + r_occulter {
        return 0.0;
    }
    if d + r_eclipsed <= r_occulter {
        return 1.0;
    }
    LimbDarkeningTable::new(u1, u2).obscured_fraction(d, r_eclipsed, r_occulter)
}

/// Deterministic xorshift64* PRNG for reproducible mock observations.
struct DeterministicRng {
    state: u64,
}

impl DeterministicRng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15) | 1,
        }
    }

    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    fn next_unit(&mut self) -> f64 {
        ((self.next_u64() >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_unit().max(1e-12);
        let u2 = self.next_unit();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

// ---------------------------------------------------------------------------
// Main Solver Entry Point
// ---------------------------------------------------------------------------

/// Execute the PHOEBE Dual-Engine Eclipsing Binary solver.
pub fn run_phoebe_toolkit(req: &PhoebeRunRequest) -> Result<PhoebeRunResponse, String> {
    let cfg = validate_and_clamp_request(req)?;

    let m1 = cfg.m1_msun;
    let q = cfg.mass_ratio_q;
    let m2 = m1 * q;
    let m_tot = m1 + m2;
    let p_sec = cfg.period_days * DAY_S;
    let inc_rad = cfg.inclination_deg.to_radians();
    let sin_i = inc_rad.sin();
    let omega_rad = cfg.omega_deg.to_radians();
    let ecc = cfg.eccentricity;

    // Kepler's 3rd law: a^3 = G (M1 + M2) P^2 / (4 pi^2)
    let a_m = ((GM_SUN_SI * m_tot * p_sec * p_sec) / (4.0 * PI * PI)).cbrt();
    let a_rsun = a_m / R_SUN_M;
    let a_au = a_m / AU_M;

    // Roche geometry
    let roche = solve_roche_geometry(&cfg, a_rsun);
    let r1 = roche.r1_eff_rsun;
    let r2 = roche.r2_eff_rsun;

    // RV semi-amplitudes K1, K2 (km/s)
    let a1_km = (a_m * (q / (1.0 + q))) * 1e-3;
    let a2_km = (a_m * (1.0 / (1.0 + q))) * 1e-3;
    let one_minus_e2 = 1.0 - ecc * ecc;
    let sqrt_1me2 = one_minus_e2.max(1e-6).sqrt();
    let k1_kms = (2.0 * PI * a1_km * sin_i) / (p_sec * sqrt_1me2);
    let k2_kms = (2.0 * PI * a2_km * sin_i) / (p_sec * sqrt_1me2);

    // Spectroscopic mass function f(M2) = P K1^3 (1-e^2)^(3/2) / (2 pi G)
    let k1_ms = k1_kms * 1e3;
    let mass_function_msun = (p_sec * k1_ms.powi(3) * (one_minus_e2 * one_minus_e2.max(0.0).sqrt()))
        / (2.0 * PI * GM_SUN_SI);
    let m1_sin3i_msun = m1 * sin_i.powi(3);
    let m2_sin3i_msun = m2 * sin_i.powi(3);

    // Bolometric luminosities
    let l1_lsun = (4.0 * PI * (r1 * R_SUN_M).powi(2) * SIGMA_SB * cfg.teff1_k.powi(4)) / L_SUN_W;
    let l2_lsun = (4.0 * PI * (r2 * R_SUN_M).powi(2) * SIGMA_SB * cfg.teff2_k.powi(4)) / L_SUN_W;

    // Passband surface brightness ratio J = B_lambda(T2) / B_lambda(T1)
    let lambda_m = cfg.passband.lambda_eff_m();
    let b1 = planck_relative(lambda_m, cfg.teff1_k).max(1e-30);
    let b2 = planck_relative(lambda_m, cfg.teff2_k).max(1e-30);
    let flux_ratio_j = b2 / b1;

    // Relative passband luminosities (L1 + L2 = 1 - l3)
    let raw_l1 = r1 * r1 * (1.0 - cfg.ld1_u1 / 3.0 - cfg.ld1_u2 / 6.0).max(0.1);
    let raw_l2 = flux_ratio_j * r2 * r2 * (1.0 - cfg.ld2_u1 / 3.0 - cfg.ld2_u2 / 6.0).max(0.1);
    let binary_share = 1.0 - cfg.third_light;
    let l1_rel = binary_share * raw_l1 / (raw_l1 + raw_l2);
    let l2_rel = binary_share * raw_l2 / (raw_l1 + raw_l2);

    // Phase zero aligned with primary eclipse: nu_pri + omega = pi / 2
    let nu_pri = PI * 0.5 - omega_rad;
    let m0_pri = true_to_mean_anomaly(nu_pri, ecc);
    let nu_sec = 1.5 * PI - omega_rad;
    let m0_sec = true_to_mean_anomaly(nu_sec, ecc);
    let secondary_eclipse_phase = (m0_sec - m0_pri).rem_euclid(2.0 * PI) / (2.0 * PI);

    // Gravity darkening exponents (von Zeipel 1.0 for radiative, Lucy 0.32 for convective)
    let g1 = if cfg.teff1_k >= 6_600.0 { 1.0 } else { 0.32 };
    let g2 = if cfg.teff2_k >= 6_600.0 { 1.0 } else { 0.32 };
    let alpha_ell1 = 0.15 * (15.0 + cfg.ld1_u1) * (1.0 + g1) / (3.0 - cfg.ld1_u1).max(0.5);
    let alpha_ell2 = 0.15 * (15.0 + cfg.ld2_u1) * (1.0 + g2) / (3.0 - cfg.ld2_u1).max(0.5);
    let contact_boost = if cfg.morphology == BinaryMorphology::Contact {
        1.0 + 0.65 * roche.fillout_factor
    } else {
        1.0
    };

    // Relativistic Doppler beaming factors alpha_beam = x e^x / (e^x - 1) = x / (1 - e^-x)
    let x1 = (H_PLANCK * C_SI) / (lambda_m * K_BOLTZ * cfg.teff1_k);
    let x2 = (H_PLANCK * C_SI) / (lambda_m * K_BOLTZ * cfg.teff2_k);
    let alpha_beam1 = doppler_beaming_alpha(x1);
    let alpha_beam2 = doppler_beaming_alpha(x2);

    let sec_phase_wrapped = if secondary_eclipse_phase > 0.5 {
        secondary_eclipse_phase - 1.0
    } else {
        secondary_eclipse_phase
    };

    // Build phase grid on [-0.5, 0.5] ensuring both conjunction phases (0.0 and
    // sec_phase_wrapped) are explicitly sampled even when n_phases is even or
    // eclipses are very narrow.
    let mut phases: Vec<f64> = (0..cfg.n_phases)
        .map(|idx| -0.5 + (idx as f64) / ((cfg.n_phases - 1) as f64))
        .collect();
    let mut locked_indices: Vec<usize> = Vec::with_capacity(2);
    for target_phase in [0.0_f64, sec_phase_wrapped] {
        if let Some((existing_idx, _)) = phases
            .iter()
            .enumerate()
            .find(|(_, &p)| (p - target_phase).abs() <= 1e-9)
        {
            locked_indices.push(existing_idx);
            continue;
        }
        if let Some((best_idx, _)) = phases
            .iter()
            .enumerate()
            .filter(|(i, _)| *i > 0 && *i + 1 < phases.len() && !locked_indices.contains(i))
            .min_by(|(_, a), (_, b)| {
                (*a - target_phase)
                    .abs()
                    .total_cmp(&(*b - target_phase).abs())
            })
        {
            phases[best_idx] = target_phase;
            locked_indices.push(best_idx);
        }
    }
    phases.sort_by(f64::total_cmp);

    // Evaluate phase grid on [-0.5, 0.5]
    let mut raw_points = Vec::with_capacity(cfg.n_phases);
    let mut rv_curve = Vec::with_capacity(cfg.n_phases);
    let mut rng = DeterministicRng::new(cfg.seed);

    let mut max_ell_abs = 0.0_f64;
    let mut max_refl_abs = 0.0_f64;
    let mut max_beam_abs = 0.0_f64;
    let mut any_eclipse = false;
    let mut any_total_eclipse = false;

    // Precompute limb-darkening annulus weight & prefix-sum tables once per star
    let ld_table1 = LimbDarkeningTable::new(cfg.ld1_u1, cfg.ld1_u2);
    let ld_table2 = LimbDarkeningTable::new(cfg.ld2_u1, cfg.ld2_u2);

    // Hoist orbital & proximity constants outside the phase loop
    let sqrt_1me2_exact = one_minus_e2.max(0.0).sqrt();
    let a_one_minus_e2 = a_rsun * one_minus_e2;
    let sin_i2 = sin_i * sin_i;
    let ecc_cos_omega = ecc * omega_rad.cos();
    let r_sum = r1 + r2;
    let r_min = r1.min(r2);
    let r_max = r1.max(r2);
    let ell_coeff = (l1_rel * alpha_ell1 * q * r1.powi(3)
        + l2_rel * alpha_ell2 * (1.0 / q) * r2.powi(3))
        * sin_i2
        * contact_boost;
    let refl1_coeff = 0.5 * cfg.albedo1 * l2_rel * r1 * r1;
    let refl2_coeff = 0.5 * cfg.albedo2 * l1_rel * r2 * r2;
    let inv_c_kms = 1.0 / C_KMS;
    let beam1_coeff = -l1_rel * alpha_beam1 * inv_c_kms;
    let beam2_coeff = -l2_rel * alpha_beam2 * inv_c_kms;

    for phase in phases {
        let mean_anom = m0_pri + 2.0 * PI * phase;
        let ecc_anom = solve_kepler_equation(mean_anom, ecc);
        let nu = eccentric_to_true_anomaly_fast(ecc_anom, ecc, sqrt_1me2_exact);
        let u = nu + omega_rad; // argument of latitude

        // Instantaneous orbital separation in R_sun
        let r_orb_rsun = a_one_minus_e2 / (1.0 + ecc * nu.cos());
        let (sin_u, cos_u) = u.sin_cos();
        let sin_u_sin_i = sin_u * sin_i;
        let sky_sep_rsun = r_orb_rsun * (1.0 - sin_u_sin_i * sin_u_sin_i).max(0.0).sqrt();
        let z_rel = r_orb_rsun * sin_u_sin_i; // > 0 => star 2 in front of star 1 (primary eclipse)

        // Radial velocities (km/s)
        let rv_factor = cos_u + ecc_cos_omega;
        let dv1 = k1_kms * rv_factor;
        let dv2 = -k2_kms * rv_factor;
        let rv1_kms = cfg.gamma_kms + dv1;
        let rv2_kms = cfg.gamma_kms + dv2;

        // Eclipse flux decrement
        let mut eclipse_loss = 0.0_f64;
        if sky_sep_rsun < r_sum {
            any_eclipse = true;
            if sky_sep_rsun + r_min <= r_max {
                any_total_eclipse = true;
            }
            if z_rel >= 0.0 {
                let frac = ld_table1.obscured_fraction(sky_sep_rsun, r1, r2);
                eclipse_loss = l1_rel * frac;
            } else {
                let frac = ld_table2.obscured_fraction(sky_sep_rsun, r2, r1);
                eclipse_loss = l2_rel * frac;
            }
        }
        let flux_eclipse_only = (1.0 - eclipse_loss).max(1e-6);

        let inv_r_orb = 1.0 / r_orb_rsun;
        let inv_r_orb2 = inv_r_orb * inv_r_orb;

        // Proximity effects
        let delta_ellipsoidal = if cfg.include_ellipsoidal {
            let inv_r_orb3 = inv_r_orb2 * inv_r_orb;
            // Clamp amplitude to physical bound (< 0.25)
            let amp = (ell_coeff * inv_r_orb3).min(0.25);
            amp * (cos_u * cos_u - sin_u * sin_u)
        } else {
            0.0
        };

        let delta_reflection = if cfg.include_reflection {
            let refl1 = refl1_coeff * inv_r_orb2 * (1.0 + sin_u_sin_i);
            let refl2 = refl2_coeff * inv_r_orb2 * (1.0 - sin_u_sin_i);
            (refl1 + refl2).min(0.25)
        } else {
            0.0
        };

        let delta_beaming = if cfg.include_beaming {
            beam1_coeff * dv1 + beam2_coeff * dv2
        } else {
            0.0
        };

        max_ell_abs = max_ell_abs.max(delta_ellipsoidal.abs());
        max_refl_abs = max_refl_abs.max(delta_reflection.abs());
        max_beam_abs = max_beam_abs.max(delta_beaming.abs());

        let total_flux_raw =
            (flux_eclipse_only + delta_ellipsoidal + delta_reflection + delta_beaming).max(1e-6);

        raw_points.push((
            phase,
            total_flux_raw,
            flux_eclipse_only,
            delta_ellipsoidal,
            delta_reflection,
            delta_beaming,
            sky_sep_rsun,
        ));

        let rv_err = cfg.rv_noise_kms;
        let obs_rv1 = rv1_kms + rv_err * rng.next_normal();
        let obs_rv2 = rv2_kms + rv_err * rng.next_normal();
        rv_curve.push(PhoebeRvPoint {
            phase,
            rv1_kms,
            rv2_kms,
            obs_rv1_kms: obs_rv1,
            obs_rv2_kms: obs_rv2,
            rv_err_kms: rv_err,
        });
    }

    // Normalize light curve using the median of verified out-of-eclipse points
    // (sky_sep_rsun >= r1 + r2), falling back to maximum flux if always eclipsed.
    // This avoids normalizing on a displaced secondary eclipse near phase 0.25 in
    // eccentric binaries and stays robust against periastron heartbeat spikes.
    let mut ooe_fluxes: Vec<f64> = raw_points
        .iter()
        .filter(|p| p.6 >= r1 + r2)
        .map(|p| p.1)
        .collect();
    let norm_flux = if !ooe_fluxes.is_empty() {
        ooe_fluxes.sort_by(f64::total_cmp);
        let mid = ooe_fluxes.len() / 2;
        if ooe_fluxes.len().is_multiple_of(2) {
            0.5 * (ooe_fluxes[mid - 1] + ooe_fluxes[mid])
        } else {
            ooe_fluxes[mid]
        }
    } else {
        raw_points
            .iter()
            .map(|p| p.1)
            .fold(0.0_f64, f64::max)
    }
    .max(1e-6);

    let mut light_curve = Vec::with_capacity(cfg.n_phases);
    let mut lc_chi2 = 0.0_f64;
    let lc_sigma = cfg.lc_noise_ppm * 1e-6;
    let inv_norm_flux = 1.0 / norm_flux;
    let inv_lc_sigma = if lc_sigma > 0.0 { 1.0 / lc_sigma } else { 0.0 };

    for (phase, total_raw, ecl_only, d_ell, d_refl, d_beam, sky_sep_rsun) in raw_points {
        let flux_norm = (total_raw * inv_norm_flux).max(1e-6);
        let delta_mag = -2.5 * flux_norm.log10();
        let noise = lc_sigma * rng.next_normal();
        let obs_flux = (flux_norm + noise).max(1e-6);
        if lc_sigma > 0.0 {
            let resid = (obs_flux - flux_norm) * inv_lc_sigma;
            lc_chi2 += resid * resid;
        }
        light_curve.push(PhoebeLightCurvePoint {
            phase,
            flux_norm,
            flux_eclipse_only: (ecl_only * inv_norm_flux).max(1e-6),
            delta_ellipsoidal: d_ell * inv_norm_flux,
            delta_reflection: d_refl * inv_norm_flux,
            delta_beaming: d_beam * inv_norm_flux,
            delta_mag,
            obs_flux,
            obs_err: lc_sigma,
            sky_sep_rsun,
        });
    }

    let mut rv_chi2 = 0.0_f64;
    if cfg.rv_noise_kms > 0.0 {
        let inv_rv_sigma = 1.0 / cfg.rv_noise_kms;
        for p in &rv_curve {
            let r1_res = (p.obs_rv1_kms - p.rv1_kms) * inv_rv_sigma;
            let r2_res = (p.obs_rv2_kms - p.rv2_kms) * inv_rv_sigma;
            rv_chi2 += r1_res * r1_res + r2_res * r2_res;
        }
    }

    // Primary eclipse minimum (near phase 0) and secondary eclipse minimum
    // (near secondary_eclipse_phase), with non-overlapping half-windows capped
    // strictly below half the conjunction phase separation.
    let conj_sep = secondary_eclipse_phase.min(1.0 - secondary_eclipse_phase);
    let depth_window = 0.15_f64.min(0.45 * conj_sep);
    let cyclic_dist = |a: f64, b: f64| -> f64 {
        let dp = (a - b).abs();
        dp.min((1.0 - dp).abs())
    };

    let pri_min = light_curve
        .iter()
        .filter(|p| cyclic_dist(p.phase, 0.0) <= depth_window)
        .map(|p| p.flux_norm)
        .fold(1.0_f64, f64::min);

    let sec_min = light_curve
        .iter()
        .filter(|p| cyclic_dist(p.phase, sec_phase_wrapped) <= depth_window)
        .map(|p| p.flux_norm)
        .fold(1.0_f64, f64::min);

    let primary_eclipse_depth = (1.0 - pri_min).max(0.0);
    let secondary_eclipse_depth = (1.0 - sec_min).max(0.0);
    let primary_eclipse_mag = -2.5 * pri_min.max(1e-6).log10();
    let secondary_eclipse_mag = -2.5 * sec_min.max(1e-6).log10();

    let observed_comparison = compute_observed_comparison(
        &light_curve,
        &rv_curve,
        cfg.observed_lc.as_deref(),
        cfg.observed_rv.as_deref(),
        cfg.observed_dataset_name.as_deref(),
    );

    let n_pts = cfg.n_phases as f64;
    let synthetic_lc_chi2 = if lc_sigma > 0.0 {
        lc_chi2 / (n_pts - 6.0).max(1.0)
    } else {
        0.0
    };
    let synthetic_rv_chi2 = if cfg.rv_noise_kms > 0.0 {
        rv_chi2 / (2.0 * n_pts - 4.0).max(1.0)
    } else {
        0.0
    };

    let derived = PhoebeDerivedMetrics {
        semi_major_axis_rsun: a_rsun,
        semi_major_axis_au: a_au,
        m1_msun: m1,
        m2_msun: m2,
        total_mass_msun: m_tot,
        k1_kms,
        k2_kms,
        mass_function_msun,
        m1_sin3i_msun,
        m2_sin3i_msun,
        l1_lsun,
        l2_lsun,
        flux_ratio_j,
        primary_eclipse_depth,
        secondary_eclipse_depth,
        primary_eclipse_mag,
        secondary_eclipse_mag,
        secondary_eclipse_phase,
        ellipsoidal_amp_ppm: (max_ell_abs / norm_flux) * 1e6,
        reflection_amp_ppm: (max_refl_abs / norm_flux) * 1e6,
        beaming_amp_ppm: (max_beam_abs / norm_flux) * 1e6,
        is_eclipsing: any_eclipse,
        is_total_eclipse: any_total_eclipse,
        lc_reduced_chi2: observed_comparison
            .as_ref()
            .and_then(|c| c.lc_reduced_chi2)
            .unwrap_or(synthetic_lc_chi2),
        rv_reduced_chi2: observed_comparison
            .as_ref()
            .and_then(|c| c.rv_reduced_chi2)
            .unwrap_or(synthetic_rv_chi2),
    };

    let run_phoebe_py = generate_run_phoebe_py(&cfg, &roche, &derived);
    let bibtex = phoebe_bibtex();

    Ok(PhoebeRunResponse {
        toolkit_id: "phoebe".to_string(),
        engine_mode: "analytical_preview".to_string(),
        engine_used: "native_rust_preview".to_string(),
        engine_label: "Analytical Preview (Native Rust)".to_string(),
        upstream_version: None,
        fallback_reason: None,
        env_group: None,
        config: cfg,
        roche,
        derived,
        light_curve,
        rv_curve,
        observed_comparison,
        run_phoebe_py,
        bibtex,
    })
}

// ---------------------------------------------------------------------------
// Observed LC/RV Upload Parser & Model-vs-Data Comparison
// ---------------------------------------------------------------------------

fn interp_periodic_phase(phases: &[f64], values: &[f64], target_phase: f64) -> f64 {
    if phases.is_empty() || values.is_empty() {
        return 0.0;
    }
    if phases.len() == 1 {
        return values[0];
    }
    let p = wrap_phase_signed(target_phase);
    let n = phases.len();
    // Binary search for insertion point in sorted phases on [-0.5, 0.5]
    let idx = phases.partition_point(|&x| x < p);
    if idx == 0 {
        // Wrap between last point (near +0.5) and first point (near -0.5)
        let p0 = phases[n - 1] - 1.0;
        let p1 = phases[0];
        let denom = (p1 - p0).max(1e-12);
        let t = ((p - p0) / denom).clamp(0.0, 1.0);
        return values[n - 1] + t * (values[0] - values[n - 1]);
    }
    if idx >= n {
        let p0 = phases[n - 1];
        let p1 = phases[0] + 1.0;
        let denom = (p1 - p0).max(1e-12);
        let t = ((p - p0) / denom).clamp(0.0, 1.0);
        return values[n - 1] + t * (values[0] - values[n - 1]);
    }
    let p0 = phases[idx - 1];
    let p1 = phases[idx];
    let denom = (p1 - p0).max(1e-12);
    let t = ((p - p0) / denom).clamp(0.0, 1.0);
    values[idx - 1] + t * (values[idx] - values[idx - 1])
}

/// Evaluate real model-vs-observed residuals, RMS, and reduced chi2 against uploaded LC/RV data.
pub fn compute_observed_comparison(
    light_curve: &[PhoebeLightCurvePoint],
    rv_curve: &[PhoebeRvPoint],
    observed_lc: Option<&[ObservedLcPoint]>,
    observed_rv: Option<&[ObservedRvPoint]>,
    dataset_name: Option<&str>,
) -> Option<PhoebeObservedComparison> {
    let lc_in = observed_lc.unwrap_or(&[]);
    let rv_in = observed_rv.unwrap_or(&[]);
    if lc_in.is_empty() && rv_in.is_empty() {
        return None;
    }

    let lc_phases: Vec<f64> = light_curve.iter().map(|p| p.phase).collect();
    let lc_fluxes: Vec<f64> = light_curve.iter().map(|p| p.flux_norm).collect();
    let rv_phases: Vec<f64> = rv_curve.iter().map(|p| p.phase).collect();
    let rv1_vals: Vec<f64> = rv_curve.iter().map(|p| p.rv1_kms).collect();
    let rv2_vals: Vec<f64> = rv_curve.iter().map(|p| p.rv2_kms).collect();

    let mut lc_residuals = Vec::with_capacity(lc_in.len());
    let mut lc_sq_sum = 0.0_f64;
    let mut lc_chi2_sum = 0.0_f64;
    for pt in lc_in {
        let model_flux = interp_periodic_phase(&lc_phases, &lc_fluxes, pt.phase);
        let residual = pt.flux - model_flux;
        lc_sq_sum += residual * residual;
        if pt.err > 0.0 {
            let z = residual / pt.err;
            lc_chi2_sum += z * z;
        }
        lc_residuals.push(ObservedLcResidual {
            phase: pt.phase,
            obs_flux: pt.flux,
            model_flux,
            residual,
            err: pt.err,
        });
    }

    let mut rv_residuals = Vec::with_capacity(rv_in.len());
    let mut rv_sq_sum = 0.0_f64;
    let mut rv_chi2_sum = 0.0_f64;
    let mut rv_meas_count = 0usize;
    for pt in rv_in {
        let model_rv1 = interp_periodic_phase(&rv_phases, &rv1_vals, pt.phase);
        let model_rv2 = interp_periodic_phase(&rv_phases, &rv2_vals, pt.phase);
        let residual1 = pt.rv1_kms.map(|v| {
            let r = v - model_rv1;
            rv_sq_sum += r * r;
            if pt.err_kms > 0.0 {
                let z = r / pt.err_kms;
                rv_chi2_sum += z * z;
            }
            rv_meas_count += 1;
            r
        });
        let residual2 = pt.rv2_kms.map(|v| {
            let r = v - model_rv2;
            rv_sq_sum += r * r;
            if pt.err_kms > 0.0 {
                let z = r / pt.err_kms;
                rv_chi2_sum += z * z;
            }
            rv_meas_count += 1;
            r
        });
        rv_residuals.push(ObservedRvResidual {
            phase: pt.phase,
            obs_rv1_kms: pt.rv1_kms,
            model_rv1_kms: model_rv1,
            residual1_kms: residual1,
            obs_rv2_kms: pt.rv2_kms,
            model_rv2_kms: model_rv2,
            residual2_kms: residual2,
            err_kms: pt.err_kms,
        });
    }

    let lc_rms = if !lc_residuals.is_empty() {
        Some((lc_sq_sum / lc_residuals.len() as f64).sqrt())
    } else {
        None
    };
    let lc_reduced_chi2 = if !lc_residuals.is_empty() {
        let dof = (lc_residuals.len() as f64 - 6.0).max(1.0);
        Some(lc_chi2_sum / dof)
    } else {
        None
    };

    let rv_rms_kms = if rv_meas_count > 0 {
        Some((rv_sq_sum / rv_meas_count as f64).sqrt())
    } else {
        None
    };
    let rv_reduced_chi2 = if rv_meas_count > 0 {
        let dof = (rv_meas_count as f64 - 4.0).max(1.0);
        Some(rv_chi2_sum / dof)
    } else {
        None
    };

    Some(PhoebeObservedComparison {
        dataset_name: sanitize_identifier(
            dataset_name.unwrap_or("uploaded_dataset"),
            "uploaded_dataset",
        ),
        n_lc_points: lc_residuals.len(),
        n_rv_points: rv_residuals.len(),
        lc_rms,
        lc_reduced_chi2,
        rv_rms_kms,
        rv_reduced_chi2,
        lc_residuals,
        rv_residuals,
    })
}

/// Parse user-uploaded CSV/TSV/whitespace or JSON observed LC/RV data.
///
/// Supports:
/// - JSON: `{ "observed_lc": [...], "observed_rv": [...] }` (or `light_curve`/`lc`, `rv_curve`/`rv`),
///   or a top-level array of row objects with `phase`/`time`, `flux`/`mag`, `err`, `rv1`/`rv2`, `rv_err`.
/// - Delimited text (`.csv`, `.tsv`, `.dat`, `.txt`): header-driven or positional `(phase, flux, [err])`
///   or `(phase, rv1, [rv2], [rv_err])`. If a `time`/`bjd`/`mjd`/`hjd` column is given instead of `phase`,
///   folds with `period_days` and `t0_days` (default 0.0).
pub fn parse_observed_phoebe_table(
    filename: &str,
    text: &str,
    period_days: Option<f64>,
    t0_days: Option<f64>,
) -> Result<ParsedObservedPhoebeData, String> {
    let trimmed = text.trim();
    if trimmed.is_empty() {
        return Err("Uploaded file is empty".to_string());
    }
    let dataset_name = sanitize_identifier(
        filename
            .rsplit(['/', '\\'])
            .next()
            .unwrap_or(filename)
            .split('.')
            .next()
            .unwrap_or("uploaded_dataset"),
        "uploaded_dataset",
    );
    let mut warnings = Vec::new();
    let fold_time = |t: f64| -> Result<f64, String> {
        let p = period_days.unwrap_or(0.0);
        if !p.is_finite() || p <= 0.0 {
            return Err("Time column requires a positive period_days to fold into phase".to_string());
        }
        let t0 = t0_days.unwrap_or(0.0);
        Ok(wrap_phase_signed((t - t0) / p))
    };

    // JSON path
    if trimmed.starts_with('{') || trimmed.starts_with('[') {
        let val: serde_json::Value =
            serde_json::from_str(trimmed).map_err(|e| format!("Invalid JSON upload: {e}"))?;
        let mut observed_lc = Vec::new();
        let mut observed_rv = Vec::new();

        let read_phase_obj = |obj: &serde_json::Map<String, serde_json::Value>| -> Result<f64, String> {
            if let Some(p) = obj.get("phase").or_else(|| obj.get("phi")).and_then(|v| v.as_f64()) {
                if !p.is_finite() {
                    return Err("Non-finite phase value in JSON".to_string());
                }
                Ok(wrap_phase_signed(p))
            } else if let Some(t) = obj
                .get("time")
                .or_else(|| obj.get("bjd"))
                .or_else(|| obj.get("hjd"))
                .or_else(|| obj.get("mjd"))
                .and_then(|v| v.as_f64())
            {
                if !t.is_finite() {
                    return Err("Non-finite time value in JSON".to_string());
                }
                fold_time(t)
            } else {
                Err("JSON row missing 'phase' or 'time' field".to_string())
            }
        };

        let parse_lc_arr = |arr: &[serde_json::Value], out: &mut Vec<ObservedLcPoint>| -> Result<(), String> {
            for item in arr.iter().take(MAX_OBSERVED_POINTS) {
                let Some(obj) = item.as_object() else { continue };
                let phase = read_phase_obj(obj)?;
                let flux_opt = obj
                    .get("flux")
                    .or_else(|| obj.get("obs_flux"))
                    .or_else(|| obj.get("flux_norm"))
                    .and_then(|v| v.as_f64());
                let mag_opt = obj
                    .get("mag")
                    .or_else(|| obj.get("delta_mag"))
                    .and_then(|v| v.as_f64());
                let flux = if let Some(f) = flux_opt {
                    if !f.is_finite() {
                        return Err("Non-finite flux value in JSON".to_string());
                    }
                    f
                } else if let Some(m) = mag_opt {
                    if !m.is_finite() {
                        return Err("Non-finite mag value in JSON".to_string());
                    }
                    10.0_f64.powf(-0.4 * m)
                } else {
                    continue;
                };
                let err = obj
                    .get("err")
                    .or_else(|| obj.get("flux_err"))
                    .or_else(|| obj.get("obs_err"))
                    .or_else(|| obj.get("sigma"))
                    .and_then(|v| v.as_f64())
                    .filter(|e| e.is_finite() && *e > 0.0)
                    .unwrap_or(0.01);
                out.push(ObservedLcPoint { phase, flux, err });
            }
            Ok(())
        };

        let parse_rv_arr = |arr: &[serde_json::Value], out: &mut Vec<ObservedRvPoint>| -> Result<(), String> {
            for item in arr.iter().take(MAX_OBSERVED_POINTS) {
                let Some(obj) = item.as_object() else { continue };
                let phase = read_phase_obj(obj)?;
                let rv1 = obj
                    .get("rv1_kms")
                    .or_else(|| obj.get("rv1"))
                    .or_else(|| obj.get("obs_rv1_kms"))
                    .or_else(|| obj.get("rv"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite());
                let rv2 = obj
                    .get("rv2_kms")
                    .or_else(|| obj.get("rv2"))
                    .or_else(|| obj.get("obs_rv2_kms"))
                    .and_then(|v| v.as_f64())
                    .filter(|v| v.is_finite());
                if rv1.is_none() && rv2.is_none() {
                    continue;
                }
                let err_kms = obj
                    .get("err_kms")
                    .or_else(|| obj.get("rv_err_kms"))
                    .or_else(|| obj.get("rv_err"))
                    .or_else(|| obj.get("err"))
                    .and_then(|v| v.as_f64())
                    .filter(|e| e.is_finite() && *e > 0.0)
                    .unwrap_or(2.0);
                out.push(ObservedRvPoint {
                    phase,
                    rv1_kms: rv1,
                    rv2_kms: rv2,
                    err_kms,
                });
            }
            Ok(())
        };

        if let Some(obj) = val.as_object() {
            if let Some(arr) = obj
                .get("observed_lc")
                .or_else(|| obj.get("light_curve"))
                .or_else(|| obj.get("lc"))
                .and_then(|v| v.as_array())
            {
                parse_lc_arr(arr, &mut observed_lc)?;
            }
            if let Some(arr) = obj
                .get("observed_rv")
                .or_else(|| obj.get("rv_curve"))
                .or_else(|| obj.get("rv"))
                .and_then(|v| v.as_array())
            {
                parse_rv_arr(arr, &mut observed_rv)?;
            }
        } else if let Some(arr) = val.as_array() {
            parse_lc_arr(arr, &mut observed_lc)?;
            parse_rv_arr(arr, &mut observed_rv)?;
        }

        if observed_lc.is_empty() && observed_rv.is_empty() {
            return Err("No valid LC or RV rows found in JSON upload".to_string());
        }
        return Ok(ParsedObservedPhoebeData {
            dataset_name,
            observed_lc,
            observed_rv,
            warnings,
        });
    }

    // Delimited text (CSV / TSV / whitespace)
    let split_line = |line: &str| -> Vec<String> {
        if line.contains(',') {
            line.split(',').map(|s| s.trim().to_string()).collect()
        } else if line.contains('\t') {
            line.split('\t').map(|s| s.trim().to_string()).collect()
        } else {
            line.split_whitespace().map(|s| s.to_string()).collect()
        }
    };

    let data_lines: Vec<&str> = trimmed
        .lines()
        .map(str::trim)
        .filter(|l| !l.is_empty() && !l.starts_with('#'))
        .collect();
    if data_lines.is_empty() {
        return Err("No data rows found in uploaded table".to_string());
    }

    let first_cols = split_line(data_lines[0]);
    let has_header = first_cols
        .iter()
        .any(|c| c.parse::<f64>().is_err());

    let mut phase_col: Option<usize> = None;
    let mut time_col: Option<usize> = None;
    let mut flux_col: Option<usize> = None;
    let mut mag_col: Option<usize> = None;
    let mut err_col: Option<usize> = None;
    let mut rv1_col: Option<usize> = None;
    let mut rv2_col: Option<usize> = None;
    let mut rv_err_col: Option<usize> = None;

    let start_row = if has_header {
        for (i, raw) in first_cols.iter().enumerate() {
            let k = raw.trim().to_ascii_lowercase().replace([' ', '-'], "_");
            match k.as_str() {
                "phase" | "phi" | "orbital_phase" => phase_col = Some(i),
                "time" | "t" | "bjd" | "hjd" | "mjd" | "jd" => time_col = Some(i),
                "flux" | "flux_norm" | "obs_flux" | "norm_flux" => flux_col = Some(i),
                "mag" | "delta_mag" | "dmag" => mag_col = Some(i),
                "err" | "flux_err" | "obs_err" | "sigma" | "eflux" | "mag_err" => err_col = Some(i),
                "rv1" | "rv1_kms" | "obs_rv1_kms" | "rv" | "rv_pri" => rv1_col = Some(i),
                "rv2" | "rv2_kms" | "obs_rv2_kms" | "rv_sec" => rv2_col = Some(i),
                "rv_err" | "rv_err_kms" | "err_kms" | "erv" => rv_err_col = Some(i),
                _ => {}
            }
        }
        1
    } else {
        // Positional fallback: col0 = phase, col1 = flux, col2 = err
        phase_col = Some(0);
        flux_col = Some(1);
        if first_cols.len() >= 3 {
            err_col = Some(2);
        }
        warnings.push("No header detected; parsed columns as (phase, flux, [err]).".to_string());
        0
    };

    if phase_col.is_none() && time_col.is_none() {
        return Err("Table must include a 'phase' or 'time'/'bjd'/'mjd' column".to_string());
    }
    if flux_col.is_none() && mag_col.is_none() && rv1_col.is_none() && rv2_col.is_none() {
        return Err("Table must include at least one of flux, mag, rv1, or rv2 columns".to_string());
    }

    let mut observed_lc = Vec::new();
    let mut observed_rv = Vec::new();
    let mut raw_mags: Vec<(f64, f64, f64)> = Vec::new();

    for line in data_lines.iter().skip(start_row).take(MAX_OBSERVED_POINTS) {
        let cols = split_line(line);
        let phase = if let Some(idx) = phase_col {
            let Some(v) = cols.get(idx).and_then(|s| s.parse::<f64>().ok()) else {
                continue;
            };
            if !v.is_finite() {
                continue;
            }
            wrap_phase_signed(v)
        } else if let Some(idx) = time_col {
            let Some(v) = cols.get(idx).and_then(|s| s.parse::<f64>().ok()) else {
                continue;
            };
            if !v.is_finite() {
                continue;
            }
            fold_time(v)?
        } else {
            continue;
        };

        if let Some(f_idx) = flux_col {
            if let Some(f) = cols.get(f_idx).and_then(|s| s.parse::<f64>().ok()).filter(|v| v.is_finite()) {
                let err = err_col
                    .and_then(|i| cols.get(i))
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|e| e.is_finite() && *e > 0.0)
                    .unwrap_or(0.01);
                observed_lc.push(ObservedLcPoint { phase, flux: f, err });
            }
        } else if let Some(m_idx) = mag_col {
            if let Some(m) = cols.get(m_idx).and_then(|s| s.parse::<f64>().ok()).filter(|v| v.is_finite()) {
                let err_m = err_col
                    .and_then(|i| cols.get(i))
                    .and_then(|s| s.parse::<f64>().ok())
                    .filter(|e| e.is_finite() && *e > 0.0)
                    .unwrap_or(0.01);
                raw_mags.push((phase, m, err_m));
            }
        }

        let rv1 = rv1_col
            .and_then(|i| cols.get(i))
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite());
        let rv2 = rv2_col
            .and_then(|i| cols.get(i))
            .and_then(|s| s.parse::<f64>().ok())
            .filter(|v| v.is_finite());
        if rv1.is_some() || rv2.is_some() {
            let err_kms = rv_err_col
                .or(err_col)
                .and_then(|i| cols.get(i))
                .and_then(|s| s.parse::<f64>().ok())
                .filter(|e| e.is_finite() && *e > 0.0)
                .unwrap_or(2.0);
            observed_rv.push(ObservedRvPoint {
                phase,
                rv1_kms: rv1,
                rv2_kms: rv2,
                err_kms,
            });
        }
    }

    if !raw_mags.is_empty() {
        let mut sorted_m: Vec<f64> = raw_mags.iter().map(|t| t.1).collect();
        sorted_m.sort_by(f64::total_cmp);
        let med_m = sorted_m[sorted_m.len() / 2];
        for (phase, m, err_m) in raw_mags {
            let flux = 10.0_f64.powf(-0.4 * (m - med_m));
            let err = (flux * 0.921_034 * err_m).max(1e-5);
            observed_lc.push(ObservedLcPoint { phase, flux, err });
        }
        warnings.push("Converted magnitude column to normalized flux relative to median magnitude.".to_string());
    }

    if observed_lc.is_empty() && observed_rv.is_empty() {
        return Err("No valid numeric LC or RV rows could be parsed".to_string());
    }

    Ok(ParsedObservedPhoebeData {
        dataset_name,
        observed_lc,
        observed_rv,
        warnings,
    })
}

// ---------------------------------------------------------------------------
// Script & BibTeX Exporters
// ---------------------------------------------------------------------------

/// Generate a reproducible, injection-safe `run_phoebe.py` script for PHOEBE 2.4+.
pub fn generate_run_phoebe_py(
    cfg: &PhoebeRunRequest,
    roche: &PhoebeRocheGeometry,
    derived: &PhoebeDerivedMetrics,
) -> String {
    let target = sanitize_identifier(&cfg.target_name, "PHOEBE_Binary");
    let morph = sanitize_identifier(cfg.morphology.as_str(), "detached");
    let passband_str = cfg.passband.phoebe_name();
    let builder_line = match cfg.morphology {
        BinaryMorphology::Contact => "b = phoebe.default_binary(contact_binary=True)",
        _ => "b = phoebe.default_binary()",
    };
    let constraint_line = match cfg.morphology {
        BinaryMorphology::SemiDetached => "b.add_constraint('semidetached', 'secondary')\n",
        BinaryMorphology::Contact => {
            "b.flip_constraint('fillout_factor@contact_envelope', solve_for='requiv@primary')\n"
        }
        BinaryMorphology::Detached => "",
    };
    let radii_lines = match cfg.morphology {
        BinaryMorphology::Detached => format!(
            "b.set_value('requiv@primary', {:.4})\nb.set_value('requiv@secondary', {:.4})",
            roche.r1_eff_rsun, roche.r2_eff_rsun
        ),
        BinaryMorphology::SemiDetached => format!(
            "b.set_value('requiv@primary', {:.4})\n# requiv@secondary is constrained by the semidetached Roche-lobe condition",
            roche.r1_eff_rsun
        ),
        BinaryMorphology::Contact => format!(
            "b.set_value('fillout_factor@contact_envelope', {:.4})\n# requiv@primary and requiv@secondary are constrained by the contact envelope",
            roche.fillout_factor
        ),
    };

    let ecc_lines = match cfg.morphology {
        BinaryMorphology::Contact => {
            "# Contact binaries are circularized (ecc@binary is constrained to 0)".to_string()
        }
        _ => format!(
            "b.set_value('ecc@binary', {:.5})\nb.set_value('per0@binary', {:.3})",
            cfg.eccentricity, cfg.omega_deg
        ),
    };
    let irrad_method = if cfg.include_reflection {
        "horvat"
    } else {
        "none"
    };

    format!(
        r#"#!/usr/bin/env python3
"""Reproducible PHOEBE 2.4+ Eclipsing Binary script exported by HaloSight.
Target: {target} | Morphology: {morph} | Passband: {passband_str}
"""
import numpy as np
import phoebe

{builder_line}
{constraint_line}
# Orbital parameters
b.set_value('period@binary', {period:.6})
b.set_value('q@binary', {q:.5})
b.set_value('sma@binary', {sma:.5})
b.set_value('incl@binary', {incl:.3})
{ecc_lines}
b.set_value('vgamma@system', {gamma:.3})

# Component parameters
b.set_value('teff@primary', {t1:.1})
b.set_value('teff@secondary', {t2:.1})
{radii_lines}
b.set_value('irrad_frac_refl_bol@primary', {alb1:.3})
b.set_value('irrad_frac_refl_bol@secondary', {alb2:.3})

# Light curve and radial velocity datasets
phases = np.linspace(-0.5, 0.5, {n_phases})
times = phases * {period:.6}
b.add_dataset('lc', compute_times=times, passband='{passband_str}', dataset='lc01')
b.add_dataset('rv', compute_times=times, dataset='rv01')
b.set_value('l3_mode@lc01', 'fraction')
b.set_value('l3_frac@lc01', {l3:.4})
b.set_value('ld_mode@primary@lc01', 'manual')
b.set_value('ld_func@primary@lc01', 'quadratic')
b.set_value('ld_coeffs@primary@lc01', [{u11:.4}, {u12:.4}])
b.set_value('ld_mode@secondary@lc01', 'manual')
b.set_value('ld_func@secondary@lc01', 'quadratic')
b.set_value('ld_coeffs@secondary@lc01', [{u21:.4}, {u22:.4}])

# Run forward synthesis
b.run_compute(irrad_method='{irrad_method}', model='{target}_model')
b.save('{target}_phoebe.bundle')
print('Computed PHOEBE model for {target}: a={sma:.3} Rsun, K1={k1:.2} km/s, K2={k2:.2} km/s')
"#,
        target = target,
        morph = morph,
        passband_str = passband_str,
        builder_line = builder_line,
        constraint_line = constraint_line,
        period = cfg.period_days,
        q = cfg.mass_ratio_q,
        sma = derived.semi_major_axis_rsun,
        incl = cfg.inclination_deg,
        ecc_lines = ecc_lines,
        gamma = cfg.gamma_kms,
        t1 = cfg.teff1_k,
        t2 = cfg.teff2_k,
        radii_lines = radii_lines,
        alb1 = cfg.albedo1,
        alb2 = cfg.albedo2,
        n_phases = cfg.n_phases,
        l3 = cfg.third_light,
        u11 = cfg.ld1_u1,
        u12 = cfg.ld1_u2,
        u21 = cfg.ld2_u1,
        u22 = cfg.ld2_u2,
        irrad_method = irrad_method,
        k1 = derived.k1_kms,
        k2 = derived.k2_kms,
    )
}

/// Canonical BibTeX citations for PHOEBE 2 and Eggleton Roche geometry.
pub fn phoebe_bibtex() -> String {
    r#"@article{Prsa2016PHOEBE,
  author  = {Pr{\v{s}}a, Andrej and Conroy, Kyle E. and Horvat, Martin and Pablo, Herbert and Kochoska, Angela and Bloemen, Steven and Giammarco, Joe and Hambleton, Kelly M. and Degroote, Pieter},
  title   = {Physics of Eclipsing Binaries. II. Toward the Increased Model Fidelity},
  journal = {ApJS},
  year    = {2016},
  volume  = {227},
  number  = {2},
  pages   = {29},
  doi     = {10.3847/1538-4365/227/2/29}
}

@article{Conroy2020PHOEBE,
  author  = {Conroy, Kyle E. and Kochoska, Angela and Hey, Daniel and Pablo, Herbert and Hambleton, Kelly M. and Jones, David and Giammarco, Joe and Abdul-Masih, Michael and Pr{\v{s}}a, Andrej},
  title   = {Physics of Eclipsing Binaries. V. General Framework for Solving the Inverse Problem},
  journal = {ApJS},
  year    = {2020},
  volume  = {250},
  number  = {2},
  pages   = {34},
  doi     = {10.3847/1538-4365/abb4e2}
}

@article{Eggleton1983Roche,
  author  = {Eggleton, Peter P.},
  title   = {Approximations to the Radii of Roche Lobes},
  journal = {ApJ},
  year    = {1983},
  volume  = {268},
  pages   = {368--369},
  doi     = {10.1086/160960}
}"#
    .to_string()
}

// ---------------------------------------------------------------------------
// Cached, Bounded-Timeout, Path-Free Local External Bridge Probe
// ---------------------------------------------------------------------------

#[derive(Debug, Deserialize)]
struct RawPyProbe {
    phoebe: Option<String>,
    scipy: Option<bool>,
    emcee: Option<bool>,
}

type BridgeCacheEntry = (String, Option<String>, Instant, PhoebeBridgeStatus);
static BRIDGE_CACHE: OnceLock<Mutex<Option<BridgeCacheEntry>>> = OnceLock::new();

fn native_only_bridge_status(cached: bool, env_group: Option<String>) -> PhoebeBridgeStatus {
    PhoebeBridgeStatus {
        toolkit_id: "phoebe".to_string(),
        native_engine: "Analytical Preview (cgs-core::phoebe_toolkit Rust)".to_string(),
        native_available: true,
        external_available: false,
        phoebe_available: false,
        phoebe_version: None,
        scipy_available: false,
        emcee_available: false,
        env_group,
        mode: "analytical_preview".to_string(),
        message: "Upstream PHOEBE not installed in managed dyn env; running Analytical Preview (Native Rust) with run_phoebe.py export.".to_string(),
        install_command: "pip install phoebe".to_string(),
        probe_cached: cached,
    }
}

/// Run a bounded-timeout (`<= 3s`) read-only subprocess probe against the resolved
/// Python interpreter, killing and reaping on timeout.
fn run_bounded_python_probe(
    python_exe: &str,
    env_group: Option<&str>,
    timeout: Duration,
) -> Option<RawPyProbe> {
    const PROBE_CODE: &str = r#"import importlib.metadata as md, importlib.util as iu, json
def pkg_ver(name):
    if iu.find_spec(name) is None:
        return None
    try:
        return md.version(name)
    except Exception:
        return "installed"
print(json.dumps({
    "phoebe": pkg_ver("phoebe"),
    "scipy": iu.find_spec("scipy") is not None,
    "emcee": iu.find_spec("emcee") is not None,
}))"#;

    let mut cmd = Command::new(python_exe);
    if env_group.is_some() {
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
    cmd.args(["-I", "-c", PROBE_CODE]);
    let output = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        timeout,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if !output.status.success() {
        return None;
    }
    let stdout_buf = String::from_utf8_lossy(&output.stdout);
    serde_json::from_str::<RawPyProbe>(stdout_buf.trim()).ok()
}

/// Detect optional local Python `phoebe` installation using a resolved/managed Python
/// interpreter with a 60s TTL cache (keyed by interpreter + env_group) and `<= 3s` timeout.
/// When `force_refresh` is true, bypasses the TTL cache (e.g. after 1-click env install).
/// Never exposes `sys.executable` or any host filesystem paths.
pub fn detect_phoebe_bridge_with_python_refresh(
    python_exe: Option<&str>,
    env_group: Option<&str>,
    force_refresh: bool,
) -> PhoebeBridgeStatus {
    let exe = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("python3");
    let group_owned = env_group.map(str::to_string);

    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ref cached_exe, ref cached_grp, ts, ref cached_status)) = *guard {
                if cached_exe == exe && cached_grp == &group_owned && ts.elapsed() < PROBE_CACHE_TTL {
                    let mut out = cached_status.clone();
                    out.probe_cached = true;
                    return out;
                }
            }
        }
    }

    let status = match run_bounded_python_probe(exe, env_group, PROBE_TIMEOUT) {
        Some(raw) => {
            let phoebe_version = sanitize_version_string(raw.phoebe);
            let phoebe_available = phoebe_version.is_some();
            let message = if phoebe_available {
                format!(
                    "Upstream PHOEBE {} ready; /api/toolkits/phoebe/run executes real upstream PHOEBE.",
                    phoebe_version.as_deref().unwrap_or("detected")
                )
            } else {
                "Upstream PHOEBE not installed in managed dyn env; running Analytical Preview (Native Rust) with run_phoebe.py export.".to_string()
            };
            PhoebeBridgeStatus {
                toolkit_id: "phoebe".to_string(),
                native_engine: "Analytical Preview (cgs-core::phoebe_toolkit Rust)".to_string(),
                native_available: true,
                external_available: phoebe_available,
                phoebe_available,
                phoebe_version,
                scipy_available: raw.scipy.unwrap_or(false),
                emcee_available: raw.emcee.unwrap_or(false),
                env_group: group_owned.clone(),
                mode: if phoebe_available {
                    "upstream".to_string()
                } else {
                    "analytical_preview".to_string()
                },
                message,
                install_command: "pip install phoebe".to_string(),
                probe_cached: false,
            }
        }
        None => native_only_bridge_status(false, group_owned.clone()),
    };

    if let Ok(mut guard) = cache.lock() {
        *guard = Some((exe.to_string(), group_owned, Instant::now(), status.clone()));
    }
    status
}

/// Detect optional local Python `phoebe` installation using a resolved/managed Python
/// interpreter (cached for 60s).
pub fn detect_phoebe_bridge_with_python(
    python_exe: Option<&str>,
    env_group: Option<&str>,
) -> PhoebeBridgeStatus {
    detect_phoebe_bridge_with_python_refresh(python_exe, env_group, false)
}

/// Detect optional local Python `phoebe` installation using the default `python3` interpreter.
/// Prefer `detect_phoebe_bridge_with_python` when a managed env interpreter is known.
pub fn detect_phoebe_bridge() -> PhoebeBridgeStatus {
    detect_phoebe_bridge_with_python(None, None)
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_eggleton_roche_lobe_symmetry_and_limits() {
        // Equal-mass binary (q = 1): Eggleton formula gives R_L / a ~ 0.3789
        let rl_eq = eggleton_roche_radius(1.0);
        assert!((rl_eq - 0.3789).abs() < 0.002, "rl_eq={rl_eq}");

        // L1 for equal mass must be exactly at x = 0.5
        let x_l1 = solve_x_l1(1.0);
        assert!((x_l1 - 0.5).abs() < 1e-6, "x_l1={x_l1}");

        // For q < 1, L1 lies closer to the less massive secondary (x_L1 > 0.5)
        let x_l1_small_q = solve_x_l1(0.25);
        assert!(x_l1_small_q > 0.5 && x_l1_small_q < 1.0);
        let x_l2_small_q = solve_x_l2(0.25);
        assert!(x_l2_small_q > 1.0);
    }

    #[test]
    fn test_kepler_equation_and_momentum_conservation() {
        // Verify Kepler's equation residual < 1e-11 across eccentricities
        for &e in &[0.0, 0.15, 0.45, 0.8] {
            for k in 0..16 {
                let m = (k as f64) * 2.0 * PI / 16.0;
                let ea = solve_kepler_equation(m, e);
                let resid = (ea - e * ea.sin() - m).abs();
                assert!(resid < 1e-11, "e={e}, m={m}, resid={resid}");
            }
        }

        // Momentum conservation: K1 / K2 == q = M2 / M1 and M1*(v1-gamma) + M2*(v2-gamma) == 0
        let req = PhoebeRunRequest::from_preset("eccentric_eb");
        let res = run_phoebe_toolkit(&req).expect("eccentric preset should succeed");
        let ratio = res.derived.k1_kms / res.derived.k2_kms;
        assert!(
            (ratio - req.mass_ratio_q).abs() < 1e-9,
            "K1/K2={ratio} != q={}",
            req.mass_ratio_q
        );
        for pt in &res.rv_curve {
            let p_sum = res.derived.m1_msun * (pt.rv1_kms - req.gamma_kms)
                + res.derived.m2_msun * (pt.rv2_kms - req.gamma_kms);
            assert!(p_sum.abs() < 1e-9, "momentum not conserved: {p_sum}");
        }
    }

    #[test]
    fn test_eccentric_secondary_eclipse_phase_shift() {
        // For e > 0 and omega = 0 deg, secondary eclipse shifts past phase 0.5
        let mut req = PhoebeRunRequest::from_preset("eccentric_eb");
        req.eccentricity = 0.35;
        req.omega_deg = 0.0;
        let res = run_phoebe_toolkit(&req).expect("eccentric run");
        // Analytic first-order approximation: 0.5 + (2/pi) * e * cos(omega) ~ 0.723
        assert!(
            res.derived.secondary_eclipse_phase > 0.65 && res.derived.secondary_eclipse_phase < 0.80,
            "unexpected secondary phase: {}",
            res.derived.secondary_eclipse_phase
        );
    }

    #[test]
    fn test_limb_darkened_eclipse_bounds_and_non_eclipsing_limit() {
        // Complete occultation => fraction == 1.0; separated => fraction == 0.0
        assert_eq!(limb_darkened_obscured_fraction(0.0, 1.0, 1.5, 0.3, 0.2), 1.0);
        assert_eq!(limb_darkened_obscured_fraction(3.0, 1.0, 1.5, 0.3, 0.2), 0.0);

        // Low inclination (face-on, i = 20 deg) must produce zero eclipses
        let mut req = PhoebeRunRequest::from_preset("detached_kepler");
        req.inclination_deg = 20.0;
        let res = run_phoebe_toolkit(&req).expect("face-on run");
        assert!(!res.derived.is_eclipsing);
        assert!(res.derived.primary_eclipse_depth < 0.02);
    }

    #[test]
    fn test_all_morphologies_and_presets_produce_finite_outputs() {
        for preset in [
            "detached_kepler",
            "semi_detached_algol",
            "contact_wuma",
            "eccentric_eb",
        ] {
            let req = PhoebeRunRequest::from_preset(preset);
            let res = run_phoebe_toolkit(&req).expect(preset);
            assert!(res.derived.semi_major_axis_rsun.is_finite());
            assert!(res.derived.primary_eclipse_depth > 0.0);
            assert!(res.roche.primary_contour.len() > 20);
            assert!(res.roche.lobe1_contour.len() > 20);
            for pt in &res.light_curve {
                assert!(pt.flux_norm.is_finite() && pt.flux_norm > 0.0);
                assert!(pt.delta_mag.is_finite());
            }
        }

        // Semi-detached secondary must fill its Roche lobe (R2 / R_L2 == 1.0)
        let algol = run_phoebe_toolkit(&PhoebeRunRequest::from_preset("semi_detached_algol"))
            .expect("algol");
        assert!((algol.roche.r2_over_rl2 - 1.0).abs() < 1e-6);

        // Contact binary must have fillout > 0 and circularized orbit (e == 0)
        let wuma = run_phoebe_toolkit(&PhoebeRunRequest::from_preset("contact_wuma")).expect("wuma");
        assert!(wuma.roche.fillout_factor > 0.0);
        assert_eq!(wuma.config.eccentricity, 0.0);
    }

    #[test]
    fn test_nan_inf_rejection_and_script_injection_sanitization() {
        let bad = PhoebeRunRequest {
            period_days: f64::NAN,
            ..Default::default()
        };
        assert!(run_phoebe_toolkit(&bad).is_err());

        let bad_inf = PhoebeRunRequest {
            teff1_k: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_phoebe_toolkit(&bad_inf).is_err());

        let inj = PhoebeRunRequest {
            target_name: "foo'; import os; os.system('rm -rf /') #".to_string(),
            ..Default::default()
        };
        let res = run_phoebe_toolkit(&inj).expect("sanitized target should succeed");
        assert!(!res.run_phoebe_py.contains("import os"));
        assert!(!res.run_phoebe_py.contains("rm -rf"));
        assert!(res
            .config
            .target_name
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-'));
        assert!(res.bibtex.contains("Pr{\\v{s}}a"));
    }

    #[test]
    fn test_bridge_status_never_exposes_filesystem_paths() {
        let status = detect_phoebe_bridge();
        assert!(status.native_available);
        assert_eq!(status.toolkit_id, "phoebe");
        let serialized = serde_json::to_string(&status).expect("serialize status");
        assert!(!serialized.contains("python_executable"));
        assert!(!serialized.contains("/usr/"));
        assert!(!serialized.contains("/home/"));
    }

    #[test]
    fn test_eccentric_secondary_near_quarter_phase_normalizes_out_of_eclipse() {
        // e = 0.4, omega = 180 deg shifts secondary eclipse near phase ~0.25.
        // Normalization must use verified out-of-eclipse points rather than phase 0.25.
        let mut req = PhoebeRunRequest::from_preset("eccentric_eb");
        req.eccentricity = 0.4;
        req.omega_deg = 180.0;
        req.inclination_deg = 89.5;
        req.teff1_k = 7_500.0;
        req.teff2_k = 7_000.0;
        req.include_ellipsoidal = false;
        req.include_reflection = false;
        req.include_beaming = false;

        let res = run_phoebe_toolkit(&req).expect("eccentric quarter-phase run");
        assert!(
            (res.derived.secondary_eclipse_phase - 0.25).abs() < 0.05,
            "expected secondary near phase 0.25, got {}",
            res.derived.secondary_eclipse_phase
        );
        assert!(
            res.derived.secondary_eclipse_depth > 0.15,
            "secondary eclipse depth collapsed: {}",
            res.derived.secondary_eclipse_depth
        );
        assert!(
            res.derived.primary_eclipse_depth > 0.15,
            "primary eclipse depth collapsed: {}",
            res.derived.primary_eclipse_depth
        );
        // Out-of-eclipse points should remain normalized near 1.0 (not inflated above 1.1)
        let max_flux = res
            .light_curve
            .iter()
            .map(|p| p.flux_norm)
            .fold(0.0_f64, f64::max);
        assert!(
            (max_flux - 1.0).abs() < 0.02,
            "out-of-eclipse flux inflated: max_flux={max_flux}"
        );
    }

    #[test]
    fn test_even_n_phases_narrow_eclipse_and_non_overlapping_high_ecc_windows() {
        // Long-period narrow edge-on eclipse with even n_phases=62 must still sample
        // both conjunctions explicitly and detect eclipses.
        let mut narrow = PhoebeRunRequest::from_preset("detached_kepler");
        narrow.period_days = 45.0;
        narrow.r1_rsun = 0.9;
        narrow.r2_rsun = 0.8;
        narrow.inclination_deg = 90.0;
        narrow.n_phases = 62;
        let res_narrow = run_phoebe_toolkit(&narrow).expect("narrow even-grid run");
        assert_eq!(res_narrow.light_curve.len(), 62);
        assert!(
            res_narrow.light_curve.iter().any(|p| p.phase.abs() <= 1e-9),
            "phase 0.0 must be explicitly sampled even for even n_phases"
        );
        assert!(res_narrow.derived.is_eclipsing);
        assert!(
            res_narrow.derived.primary_eclipse_depth > 0.1,
            "narrow primary eclipse missed: {}",
            res_narrow.derived.primary_eclipse_depth
        );
        assert!(
            res_narrow.derived.secondary_eclipse_depth > 0.05,
            "narrow secondary eclipse missed: {}",
            res_narrow.derived.secondary_eclipse_depth
        );

        // High eccentricity (e = 0.8, omega = 180 deg) places secondary conjunction
        // very close to primary (phase ~0.052 < 0.15). Non-overlapping windows must
        // keep distinct primary vs secondary eclipse depths when T1 >> T2.
        let mut high_e = PhoebeRunRequest::from_preset("eccentric_eb");
        high_e.eccentricity = 0.8;
        high_e.omega_deg = 180.0;
        high_e.inclination_deg = 89.8;
        high_e.teff1_k = 10_000.0;
        high_e.teff2_k = 5_000.0;
        high_e.r1_rsun = 1.1;
        high_e.r2_rsun = 1.0;
        high_e.period_days = 25.0;
        high_e.include_ellipsoidal = false;
        high_e.include_reflection = false;
        high_e.include_beaming = false;
        let res_hi = run_phoebe_toolkit(&high_e).expect("high-e run");
        assert!(res_hi.derived.secondary_eclipse_phase < 0.10);
        assert!(
            res_hi.derived.primary_eclipse_depth > res_hi.derived.secondary_eclipse_depth + 0.15,
            "depth windows overlapped: pri={} sec={}",
            res_hi.derived.primary_eclipse_depth,
            res_hi.derived.secondary_eclipse_depth
        );
    }

    #[test]
    fn test_exported_run_phoebe_py_respects_morphology_constraints() {
        let detached = run_phoebe_toolkit(&PhoebeRunRequest::from_preset("detached_kepler"))
            .expect("detached");
        assert!(detached.run_phoebe_py.contains("b.set_value('requiv@primary'"));
        assert!(detached.run_phoebe_py.contains("b.set_value('requiv@secondary'"));

        let algol = run_phoebe_toolkit(&PhoebeRunRequest::from_preset("semi_detached_algol"))
            .expect("algol");
        assert!(algol
            .run_phoebe_py
            .contains("b.add_constraint('semidetached', 'secondary')"));
        assert!(algol.run_phoebe_py.contains("b.set_value('requiv@primary'"));
        assert!(
            !algol.run_phoebe_py.contains("b.set_value('requiv@secondary'"),
            "semi-detached export must not assign constrained requiv@secondary"
        );

        let wuma =
            run_phoebe_toolkit(&PhoebeRunRequest::from_preset("contact_wuma")).expect("wuma");
        assert!(wuma
            .run_phoebe_py
            .contains("phoebe.default_binary(contact_binary=True)"));
        assert!(wuma
            .run_phoebe_py
            .contains("b.flip_constraint('fillout_factor@contact_envelope', solve_for='requiv@primary')"));
        assert!(wuma
            .run_phoebe_py
            .contains("b.set_value('fillout_factor@contact_envelope'"));
        assert!(
            !wuma.run_phoebe_py.contains("b.set_value('requiv@secondary'"),
            "contact export must not assign constrained requiv@secondary"
        );
        assert!(
            !wuma.run_phoebe_py.contains("b.set_value('requiv@primary'"),
            "contact export must not assign constrained requiv@primary after flipping fillout_factor"
        );
    }

    #[test]
    fn test_doppler_beaming_alpha_overflow_and_small_x_accuracy() {
        // Large x > 709.78 previously overflowed x.exp() to Inf / Inf = NaN
        for &x in &[50.0_f64, 710.0, 1000.0, 1.0e6] {
            let a = doppler_beaming_alpha(x);
            assert!(a.is_finite(), "alpha_beam({x}) must be finite, got {a}");
            assert!((a - x).abs() <= 1.0e-12 * x);
        }
        // Small x: 1 + x/2 + x^2/12
        let x_tiny = 1.0e-9;
        let a_tiny = doppler_beaming_alpha(x_tiny);
        assert!((a_tiny - (1.0 + 0.5 * x_tiny)).abs() < 1.0e-15);

        // Continuity at boundaries 1e-6 and 40.0
        let a_lo = doppler_beaming_alpha(0.999_999e-6);
        let a_hi = doppler_beaming_alpha(1.000_001e-6);
        assert!((a_lo - a_hi).abs() < 1.0e-11);

        let a_40_lo = doppler_beaming_alpha(39.999_999);
        let a_40_hi = doppler_beaming_alpha(40.000_001);
        assert!((a_40_lo - a_40_hi).abs() < 1.0e-5);
    }

    #[test]
    fn limb_darkening_table_matches_naive_annuli_quadrature() {
        let naive = |d: f64, r_e: f64, r_o: f64, u1: f64, u2: f64| -> f64 {
            if r_e <= 0.0 || r_o <= 0.0 || d >= r_e + r_o {
                return 0.0;
            }
            if d + r_e <= r_o {
                return 1.0;
            }
            let drho = 1.0 / (ECLIPSE_ANNULI as f64);
            let mut total = 0.0;
            let mut obs = 0.0;
            for i in 0..ECLIPSE_ANNULI {
                let rho = (i as f64 + 0.5) * drho;
                let mu = (1.0 - rho * rho).max(0.0).sqrt();
                let om = 1.0 - mu;
                let intensity = (1.0 - u1 * om - u2 * om * om).max(0.0);
                let w = intensity * 2.0 * rho * drho;
                total += w;
                let r = rho * r_e;
                let cov = if d + r <= r_o {
                    1.0
                } else if d >= r + r_o || r >= d + r_o {
                    0.0
                } else {
                    ((d * d + r * r - r_o * r_o) / (2.0 * d * r))
                        .clamp(-1.0, 1.0)
                        .acos()
                        / PI
                };
                obs += w * cov;
            }
            if total > 0.0 {
                (obs / total).clamp(0.0, 1.0)
            } else {
                0.0
            }
        };

        for &(u1, u2) in &[(0.45, 0.25), (0.0, 0.0), (0.7, 0.15)] {
            let table = LimbDarkeningTable::new(u1, u2);
            for &(r_e, r_o) in &[(1.4, 0.9), (0.8, 1.3), (1.0, 1.0)] {
                for step in 0..=60 {
                    let d = (step as f64 / 60.0) * (r_e + r_o + 0.2);
                    let fast = table.obscured_fraction(d, r_e, r_o);
                    let ref_v = naive(d, r_e, r_o, u1, u2);
                    assert!(
                        (fast - ref_v).abs() < 1e-13,
                        "LD table mismatch (u1={u1}, u2={u2}, r_e={r_e}, r_o={r_o}, d={d}): fast={fast}, ref={ref_v}"
                    );
                }
            }
        }
    }

    #[test]
    fn detached_roche_secondary_potential_matches_exact_kopal_potential() {
        for &q in &[0.5_f64, 1.0, 2.0] {
            let mut cfg = PhoebeRunRequest::from_preset("algol");
            cfg.morphology = BinaryMorphology::Detached;
            cfg.mass_ratio_q = q;
            cfg.eccentricity = 0.0;
            cfg.r1_rsun = 1.8;
            cfg.r2_rsun = 1.5;
            let a_rsun = 10.0;
            let geom = solve_roche_geometry(&cfg, a_rsun);
            let expected_om1 = roche_potential(0.0, 0.0, geom.r1_eff_rsun / a_rsun, q)
                .max(geom.omega_l1 * 1.01);
            let expected_om2 = roche_potential(1.0, 0.0, geom.r2_eff_rsun / a_rsun, q)
                .max(geom.omega_l1 * 1.01);
            assert!(
                (geom.omega1 - expected_om1).abs() < 1e-12,
                "q={q}: omega1={} vs exact Kopal {expected_om1}",
                geom.omega1
            );
            assert!(
                (geom.omega2 - expected_om2).abs() < 1e-12,
                "q={q}: omega2={} vs exact Kopal {expected_om2}",
                geom.omega2
            );
        }
    }

    #[test]
    fn test_wave100c_phoebe_golden_parity() {
        // Verify fast Roche contour, Kepler/true anomaly, and eccentric binary solver match exact formulas.
        let q = 0.65;
        let x_l1 = solve_x_l1(q);
        let omega_l1 = roche_potential(x_l1, 0.0, 0.0, q);
        let c1 = trace_roche_contour(0.0, omega_l1 * 1.05, q, x_l1, 36);
        let c2 = trace_roche_contour(1.0, omega_l1 * 1.05, q, 1.0 - x_l1, 36);
        for pt in &c1 {
            let om = roche_potential(pt.x, pt.y, 0.0, q);
            assert!(
                (om - omega_l1 * 1.05).abs() / (omega_l1 * 1.05) < 1e-10,
                "primary contour potential drift: {om}"
            );
        }
        for pt in &c2 {
            let om = roche_potential(pt.x, pt.y, 0.0, q);
            assert!(
                (om - omega_l1 * 1.05).abs() / (omega_l1 * 1.05) < 1e-10,
                "secondary contour potential drift: {om}"
            );
        }

        // Eccentric binary round-trip: Kepler + eccentric_to_true_anomaly_fast + mass function
        let ecc = 0.35_f64;
        let sqrt_1me2 = (1.0 - ecc * ecc).sqrt();
        for step in 0..24 {
            let m = 2.0 * PI * (step as f64) / 24.0;
            let e = solve_kepler_equation(m, ecc);
            let nu_fast = eccentric_to_true_anomaly_fast(e, ecc, sqrt_1me2);
            let nu_ref = (((1.0 - ecc * ecc).sqrt() * e.sin()) / (1.0 - ecc * e.cos()))
                .atan2((e.cos() - ecc) / (1.0 - ecc * e.cos()));
            assert!(
                (nu_fast - nu_ref).abs() <= 1e-12,
                "true anomaly mismatch: fast={nu_fast}, ref={nu_ref}"
            );
        }

        // Full eccentric binary run with proximity effects enabled
        let mut req = PhoebeRunRequest::from_preset("eccentric_heartbeat");
        req.include_ellipsoidal = true;
        req.include_reflection = true;
        req.include_beaming = true;
        let res = run_phoebe_toolkit(&req).expect("eccentric heartbeat run");
        let p_sec = res.config.period_days * DAY_S;
        let k1_ms = res.derived.k1_kms * 1e3;
        let ref_mf = (p_sec * k1_ms.powi(3) * (1.0 - res.config.eccentricity.powi(2)).powf(1.5))
            / (2.0 * PI * GM_SUN_SI);
        let rel_mf = (res.derived.mass_function_msun - ref_mf).abs() / ref_mf.abs().max(1e-30);
        assert!(
            rel_mf <= 1e-12,
            "mass function parity failed: got={}, ref={}, rel={rel_mf:.3e}",
            res.derived.mass_function_msun,
            ref_mf
        );
    }

    #[test]
    fn test_outer_roche_lobe_reaches_l2_without_truncation_at_low_and_high_q() {
        // At q = 0.1, 1 - x_l1 ~ 0.2825 while x_l2 - 1 ~ 0.325.
        // Previously r_max = 1 - x_l1 truncated lobe2_contour and Contact secondary_contour.
        for &q in &[0.1_f64, 0.25, 1.0, 2.5] {
            let x_l1 = solve_x_l1(q);
            let x_l2 = solve_x_l2(q);
            let x_l3 = solve_x_l3(q);
            if q <= 1.0 {
                assert!(x_l2 > 1.0 && x_l3 < 0.0, "q={q}: x_l2={x_l2}, x_l3={x_l3}");
            } else {
                assert!(x_l2 < 0.0 && x_l3 > 1.0, "q={q}: x_l2={x_l2}, x_l3={x_l3}");
            }

            // Detached/critical lobe: verify potential accuracy on ALL contour points
            let mut det = PhoebeRunRequest::from_preset("detached_kepler");
            det.mass_ratio_q = q;
            det.eccentricity = 0.0;
            let det_res = run_phoebe_toolkit(&det).expect("detached run");
            for pt in &det_res.roche.lobe1_contour {
                let om = roche_potential(pt.x, pt.y, 0.0, q);
                let rel = (om - det_res.roche.omega_l1).abs() / det_res.roche.omega_l1.abs();
                assert!(rel < 1e-5, "q={q} lobe1 potential drift {rel} at ({}, {})", pt.x, pt.y);
            }
            for pt in &det_res.roche.lobe2_contour {
                let om = roche_potential(pt.x, pt.y, 0.0, q);
                let rel = (om - det_res.roche.omega_l1).abs() / det_res.roche.omega_l1.abs();
                assert!(rel < 1e-5, "q={q} lobe2 potential drift {rel} at ({}, {})", pt.x, pt.y);
            }

            // High-fillout contact binary (f = 0.95): outer contour must exceed old (1 - x_l1) cap
            // and satisfy the exact Kopal equipotential omega_common.
            let mut contact = PhoebeRunRequest::from_preset("contact_wuma");
            contact.mass_ratio_q = q;
            contact.fillout_factor = 0.95;
            let c_res = run_phoebe_toolkit(&contact).expect("contact run");
            if q < 1.0 {
                let max_x = c_res
                    .roche
                    .secondary_contour
                    .iter()
                    .map(|p| p.x)
                    .fold(f64::NEG_INFINITY, f64::max);
                assert!(
                    max_x > 1.0 + (1.0 - x_l1),
                    "q={q}: contact secondary outer x={max_x} was truncated at 1+(1-x_l1)={}",
                    1.0 + (1.0 - x_l1)
                );
                let om_at_max = roche_potential(max_x, 0.0, 0.0, q);
                let rel = (om_at_max - c_res.roche.omega2).abs() / c_res.roche.omega2.abs();
                assert!(
                    rel < 1e-6,
                    "q={q}: outer contact secondary point ({max_x}) potential drift {rel}"
                );
                // Critical L2 equipotential itself reaches x_l2 within 1e-4
                let l2_outer = trace_roche_contour_bounded(
                    1.0,
                    c_res.roche.omega_l2,
                    q,
                    1.0 - x_l1,
                    x_l2 - 1.0,
                    72,
                );
                let l2_max_x = l2_outer
                    .iter()
                    .map(|p| p.x)
                    .fold(f64::NEG_INFINITY, f64::max);
                assert!(
                    (x_l2 - l2_max_x).abs() < 1e-3,
                    "q={q}: L2 contour outer x={l2_max_x} did not reach x_l2={x_l2}"
                );
            } else if q > 1.0 {
                let min_x = c_res
                    .roche
                    .primary_contour
                    .iter()
                    .map(|p| p.x)
                    .fold(f64::INFINITY, f64::min);
                assert!(
                    min_x < -x_l1,
                    "q={q}: contact primary outer x={min_x} was truncated at -x_l1={}",
                    -x_l1
                );
                let om_at_min = roche_potential(min_x, 0.0, 0.0, q);
                let rel = (om_at_min - c_res.roche.omega1).abs() / c_res.roche.omega1.abs();
                assert!(
                    rel < 1e-6,
                    "q={q}: outer contact primary point ({min_x}) potential drift {rel}"
                );
            }
        }
    }

    #[test]
    fn test_observed_lc_rv_upload_and_real_chi2_evaluation() {
        let base_req = PhoebeRunRequest::from_preset("detached_kepler");
        let base_res = run_phoebe_toolkit(&base_req).expect("base run");
        assert_eq!(base_res.engine_mode, "analytical_preview");
        assert_eq!(base_res.engine_used, "native_rust_preview");
        assert!(base_res.observed_comparison.is_none());

        // Build a CSV matching the model at 10 phases, then another with a +0.10 flux offset
        let mut csv_match = String::from("phase,flux,err,rv1_kms,rv2_kms,rv_err\n");
        let mut csv_bad = String::from("phase,flux,err,rv1_kms,rv2_kms,rv_err\n");
        for i in (0..base_res.light_curve.len()).step_by(20) {
            let lc = &base_res.light_curve[i];
            let rv = &base_res.rv_curve[i];
            csv_match.push_str(&format!(
                "{:.6},{:.6},0.01,{:.4},{:.4},2.0\n",
                lc.phase, lc.flux_norm, rv.rv1_kms, rv.rv2_kms
            ));
            csv_bad.push_str(&format!(
                "{:.6},{:.6},0.01,{:.4},{:.4},2.0\n",
                lc.phase,
                lc.flux_norm + 0.10,
                rv.rv1_kms + 25.0,
                rv.rv2_kms - 25.0
            ));
        }

        let parsed_match =
            parse_observed_phoebe_table("good.csv", &csv_match, Some(base_req.period_days), None)
                .expect("parse good csv");
        assert!(parsed_match.observed_lc.len() >= 10);
        assert!(parsed_match.observed_rv.len() >= 10);

        let mut req_good = base_req.clone();
        req_good.observed_lc = Some(parsed_match.observed_lc);
        req_good.observed_rv = Some(parsed_match.observed_rv);
        req_good.observed_dataset_name = Some("good".to_string());
        let res_good = run_phoebe_toolkit(&req_good).expect("good obs run");
        let cmp_good = res_good.observed_comparison.as_ref().expect("comparison");
        assert!(cmp_good.lc_reduced_chi2.unwrap() < 1e-6);
        assert!(cmp_good.rv_reduced_chi2.unwrap() < 1e-6);

        let parsed_bad =
            parse_observed_phoebe_table("bad.csv", &csv_bad, Some(base_req.period_days), None)
                .expect("parse bad csv");
        let mut req_bad = base_req.clone();
        req_bad.observed_lc = Some(parsed_bad.observed_lc);
        req_bad.observed_rv = Some(parsed_bad.observed_rv);
        req_bad.observed_dataset_name = Some("bad".to_string());
        let res_bad = run_phoebe_toolkit(&req_bad).expect("bad obs run");
        let cmp_bad = res_bad.observed_comparison.as_ref().expect("comparison");
        assert!(
            cmp_bad.lc_reduced_chi2.unwrap() > 100.0,
            "expected large chi2 for shifted flux, got {:?}",
            cmp_bad.lc_reduced_chi2
        );
        assert!(
            cmp_bad.rv_reduced_chi2.unwrap() > 100.0,
            "expected large rv chi2 for shifted RVs, got {:?}",
            cmp_bad.rv_reduced_chi2
        );
        assert!((res_bad.derived.lc_reduced_chi2 - cmp_bad.lc_reduced_chi2.unwrap()).abs() < 1e-12);
    }

    #[test]
    fn test_run_phoebe_py_respects_contact_morphology_and_reflection_flag() {
        let mut contact_req = PhoebeRunRequest::from_preset("contact_wuma");
        contact_req.include_reflection = false;
        let res = run_phoebe_toolkit(&contact_req).expect("contact run");
        assert!(res.run_phoebe_py.contains("contact_binary=True"));
        assert!(!res.run_phoebe_py.contains("b.set_value('ecc@binary'"));
        assert!(!res.run_phoebe_py.contains("b.set_value('per0@binary'"));
        assert!(res.run_phoebe_py.contains("irrad_method='none'"));

        let detached_req = PhoebeRunRequest::from_preset("eccentric_eb");
        let res_det = run_phoebe_toolkit(&detached_req).expect("detached run");
        assert!(res_det.run_phoebe_py.contains("b.set_value('ecc@binary'"));
        assert!(res_det.run_phoebe_py.contains("irrad_method='horvat'"));
    }
}
