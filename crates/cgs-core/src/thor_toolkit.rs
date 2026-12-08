//! Dual-Engine THOR Voronoi Monte Carlo Radiative Transfer Studio
//! (Byrohl & Nelson 2026, A&A, doi:10.1051/0004-6361/202556517; Byrohl et al. 2021, MNRAS, 506, 5129).
//!
//! Provides a self-contained, physically authentic native Rust resonant-line
//! Monte Carlo radiative transfer (MCRT) engine across unstructured 3D Voronoi
//! CGM halos, paired with canonical `run_thor_mcrt.py` script export, BibTeX
//! citations, and a safe, cached, bounded-timeout local THOR / Python bridge
//! probe via `crate::subprocess_probe`:
//!
//! - **Resonant Transitions**: H I Ly-alpha (1215.67 A), Mg II 2796/2803 A
//!   doublet, and C IV 1548/1551 A doublet with Voigt profile `H(a, x)`.
//! - **Unstructured 3D Voronoi CGM Halo**: Deterministic stratified Voronoi
//!   mesh with radial density profile `n_ion(r)`, expanding/infalling shell
//!   velocity field `v_rad(r)`, thermal + turbulent Doppler broadening, and
//!   dust optical depth `tau_dust`.
//! - **Core-Skipping Acceleration** (Ahn, Lee & Lee 2002; Byrohl & Nelson 2026):
//!   Dynamically skips optically thick core scatterings below `x_crit`,
//!   recording both actual scatterings and estimated core-skipping speedup.
//! - **Observables**: Emergent double-peaked resonant spectra, projected radial
//!   surface brightness profiles `SB(r)`, escape fraction `f_esc`, dust
//!   destruction fraction, peak separation, blue-to-red asymmetry, and doublet
//!   flux ratios.

use crate::subprocess_probe::{
    path_free_binary_label, probe_external_binary, read_confined_text_file,
    run_bounded_command_timeout, sanitized_stderr_snippet, BoundedProbeError, IsolatedTempDir,
    DEFAULT_CONFINED_OUTPUT_MAX_BYTES, DEFAULT_PROBE_MAX_STDERR_BYTES,
    DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{FRAC_1_SQRT_2, PI};
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Default wall-clock timeout for local THOR binary execution.
pub const THOR_UPSTREAM_TIMEOUT: Duration = Duration::from_secs(30);

fn default_thor_engine_mode() -> String {
    "Analytical Preview".to_string()
}

const C_LIGHT_KMS: f64 = 299_792.458;
const C_LIGHT_CMS: f64 = 2.997_924_58e10;
const K_B_CGS: f64 = 1.380_649e-16;
const M_PROTON_G: f64 = 1.672_621_923_69e-24;
const E_CHARGE_ESU: f64 = 4.803_204_25e-10;
const M_ELECTRON_G: f64 = 9.109_383_701_5e-28;
const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;

const MIN_PHOTONS: usize = 100;
const MAX_PHOTONS: usize = 20_000;
const MIN_VORONOI_CELLS: usize = 32;
const MAX_VORONOI_CELLS: usize = 2_048;
const MAX_SCATTERINGS_PER_PHOTON: usize = 2_000;
const MAX_CELL_STEPS_PER_PHOTON: usize = 4_000;
const MAX_PRESET_ID_LEN: usize = 64;

const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

#[derive(Debug, Clone, PartialEq, Eq)]
struct ThorBridgeCacheKey {
    thor_exe: Option<String>,
    python_exe: Option<String>,
    path_env: Option<String>,
}

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, ThorBridgeCacheKey, ThorBridgeStatus)>>> =
    OnceLock::new();

/// Resonant transition supported by the THOR MCRT engine.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThorResonantLine {
    /// H I Lyman-alpha 1215.6701 A singlet.
    #[default]
    Lya,
    /// Mg II 2796.352 / 2803.531 A resonant doublet.
    Mgii,
    /// C IV 1548.204 / 1550.781 A resonant doublet.
    Civ,
}

impl ThorResonantLine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lya => "lya",
            Self::Mgii => "mgii",
            Self::Civ => "civ",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Lya => "H I Ly-alpha 1215.67 A",
            Self::Mgii => "Mg II 2796/2803 A",
            Self::Civ => "C IV 1548/1551 A",
        }
    }
}

/// Atomic constants for a resonant line (or doublet primary/secondary components).
#[derive(Debug, Clone, Copy)]
struct LineAtomicSpec {
    lambda0_a: f64,
    f_osc: f64,
    a_ul: f64,
    mass_amu: f64,
    /// Secondary doublet component (wavelength A, f_osc, A_ul) if doublet.
    secondary: Option<(f64, f64, f64)>,
}

fn atomic_spec(line: ThorResonantLine) -> LineAtomicSpec {
    match line {
        ThorResonantLine::Lya => LineAtomicSpec {
            lambda0_a: 1215.6701,
            f_osc: 0.4164,
            a_ul: 6.265e8,
            mass_amu: 1.00794,
            secondary: None,
        },
        ThorResonantLine::Mgii => LineAtomicSpec {
            lambda0_a: 2796.352,
            f_osc: 0.6155,
            a_ul: 2.625e8,
            mass_amu: 24.305,
            secondary: Some((2803.531, 0.3058, 2.595e8)),
        },
        ThorResonantLine::Civ => LineAtomicSpec {
            lambda0_a: 1548.204,
            f_osc: 0.1899,
            a_ul: 2.648e8,
            mass_amu: 12.011,
            secondary: Some((1550.781, 0.09475, 2.641e8)),
        },
    }
}

/// Halo velocity field geometry for the unstructured Voronoi CGM mesh.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThorVelocityProfile {
    /// Uniform expanding/infalling shell (`v_rad(r) = v_exp_kms`).
    #[default]
    ConstantShell,
    /// Linearly accelerating wind / Hubble-like flow (`v_rad(r) = v_exp_kms * (r / r_outer)`).
    LinearHubble,
    /// Momentum-driven beta-velocity profile rising rapidly near `r_inner`.
    BetaWind,
}

impl ThorVelocityProfile {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::ConstantShell => "constant_shell",
            Self::LinearHubble => "linear_hubble",
            Self::BetaWind => "beta_wind",
        }
    }
}

/// Request payload for `POST /api/toolkits/thor/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct ThorToolkitRequest {
    /// Curated preset identifier (alphanumeric, `_`, `-`).
    pub preset_id: String,
    /// Resonant line (`lya`, `mgii`, `civ`).
    pub line: ThorResonantLine,
    /// Log10 of radial resonant-ion column density `log10(N_ion / cm^-2)`.
    pub log10_column_density_cm2: f64,
    /// Gas kinetic temperature in Kelvin (`1e2..=1e7`).
    pub temperature_k: f64,
    /// Micro-turbulent Doppler velocity dispersion in km/s (`0..=300`).
    pub v_turb_kms: f64,
    /// Radial expansion (>0) or infall (<0) velocity in km/s (`-1000..=1000`).
    pub v_exp_kms: f64,
    /// Velocity profile shape across the Voronoi halo.
    pub velocity_profile: ThorVelocityProfile,
    /// Radial dust optical depth `tau_dust` (`0..=20`).
    pub tau_dust: f64,
    /// UV dust scattering albedo (`0..=0.95`, typical ~0.32).
    pub dust_albedo: f64,
    /// Inner emission/shell radius in kpc (`0.1..=100`).
    pub r_inner_kpc: f64,
    /// Outer CGM halo / virial radius in kpc (`1.0..=500`).
    pub r_outer_kpc: f64,
    /// Radial density power-law slope `n(r) ~ r^(-alpha)` (`0.0..=3.0`).
    pub density_slope: f64,
    /// Intrinsic emission line FWHM in km/s (`10..=1000`).
    pub intrinsic_fwhm_kms: f64,
    /// Source redshift `z` (`0.0..=12.0`) for surface brightness cosmological dimming.
    pub redshift: f64,
    /// Intrinsic line luminosity `log10(L_line / erg s^-1)` (`38..=46`).
    pub log10_luminosity_erg_s: f64,
    /// Number of unstructured 3D Voronoi halo cells (`32..=2048`).
    pub n_voronoi_cells: usize,
    /// Number of Monte Carlo photon packets (`100..=20000`).
    pub n_photons: usize,
    /// Enable Ahn+02 / THOR core-skipping acceleration.
    pub core_skipping: bool,
    /// Optional manual core-skipping threshold `x_crit` (`0..=12`); `None` uses auto formula.
    pub x_crit_override: Option<f64>,
    /// Deterministic PRNG seed for bit-for-bit reproducible photon packets.
    pub seed: u64,
    /// When true, prefer executing a local `thor` binary in an isolated temp directory.
    #[serde(default)]
    pub prefer_upstream: bool,
}

impl Default for ThorToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "lya_outflow_shell".to_string(),
            line: ThorResonantLine::Lya,
            log10_column_density_cm2: 20.0,
            temperature_k: 1.0e4,
            v_turb_kms: 15.0,
            v_exp_kms: 150.0,
            velocity_profile: ThorVelocityProfile::ConstantShell,
            tau_dust: 0.25,
            dust_albedo: 0.32,
            r_inner_kpc: 5.0,
            r_outer_kpc: 100.0,
            density_slope: 1.5,
            intrinsic_fwhm_kms: 120.0,
            redshift: 2.0,
            log10_luminosity_erg_s: 42.5,
            n_voronoi_cells: 256,
            n_photons: 2_500,
            core_skipping: true,
            x_crit_override: None,
            seed: 42,
            prefer_upstream: false,
        }
    }
}

/// Curated astrophysical preset metadata + request.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: ThorToolkitRequest,
}

/// Velocity-binned emergent resonant spectrum point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorSpectrumBin {
    pub velocity_kms: f64,
    pub wavelength_a: f64,
    pub flux_normalized: f64,
    pub flux_intrinsic_normalized: f64,
    pub photon_count: usize,
}

/// Projected radial surface brightness profile bin `SB(r)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorSbBin {
    pub r_proj_kpc: f64,
    pub r_over_rvir: f64,
    pub sb_cgs: f64,
    pub log10_sb: f64,
    pub sb_normalized: f64,
    pub escaped_photons: usize,
    pub mean_scatterings: f64,
}

/// Radial shell summary of the unstructured 3D Voronoi halo mesh.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorVoronoiRadialBin {
    pub r_kpc: f64,
    pub n_cells: usize,
    pub mean_cell_radius_kpc: f64,
    pub n_ion_cm3: f64,
    pub v_rad_kms: f64,
    pub tau_cell_line_center: f64,
}

/// Comprehensive escape-fraction, spectral, and scattering diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorDiagnostics {
    pub f_esc: f64,
    pub f_dust_absorbed: f64,
    pub f_truncated: f64,
    pub f_direct_escape: f64,
    pub photons_launched: usize,
    pub photons_escaped: usize,
    pub photons_dust_absorbed: usize,
    pub photons_truncated: usize,
    pub mean_scatterings: f64,
    pub median_scatterings: f64,
    pub max_scatterings: usize,
    pub total_skipped_core_events: u64,
    pub core_skipping_speedup: f64,
    pub blue_peak_v_kms: f64,
    pub red_peak_v_kms: f64,
    pub peak_separation_kms: f64,
    pub blue_to_red_flux_ratio: f64,
    pub asymmetry_index: f64,
    pub doublet_ratio_blue_red: Option<f64>,
    pub tau_0_line_center: f64,
    pub voigt_a: f64,
    pub doppler_b_kms: f64,
    pub x_crit_used: f64,
    pub sb_scale_length_kpc: f64,
    pub mean_voronoi_cells_traversed: f64,
    pub mean_voronoi_cell_radius_kpc: f64,
    pub runtime_ms: f64,
}

/// Local THOR / Python bridge status returned by `GET /api/toolkits/thor/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorBridgeStatus {
    pub toolkit_id: String,
    pub native_available: bool,
    pub native_engine: String,
    pub thor_binary_available: bool,
    pub python_bridge_available: bool,
    pub python_packages: Vec<String>,
    pub install_command: String,
    pub probe_note: String,
}

/// Complete response payload for `POST /api/toolkits/thor/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThorToolkitResult {
    pub toolkit_id: String,
    pub engine_used: String,
    /// Honest human-readable provenance (`"Analytical Preview"` or `"Real Upstream (<binary>)"`).
    #[serde(default = "default_thor_engine_mode")]
    pub engine_mode: String,
    /// True ONLY when this response incorporated results computed by a local THOR binary.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Optional path-free provenance detail explaining upstream execution or fallback.
    #[serde(default)]
    pub upstream_note: Option<String>,
    pub preset_id: String,
    pub line: ThorResonantLine,
    pub line_display_name: String,
    pub rest_wavelength_a: f64,
    pub secondary_wavelength_a: Option<f64>,
    pub request: ThorToolkitRequest,
    pub diagnostics: ThorDiagnostics,
    pub spectrum: Vec<ThorSpectrumBin>,
    pub sb_profile: Vec<ThorSbBin>,
    pub voronoi_radial_profile: Vec<ThorVoronoiRadialBin>,
    pub presets: Vec<ThorPreset>,
    pub run_thor_py: String,
    pub bibtex: String,
}

/// Curated astrophysical presets for THOR resonant-line MCRT.
pub fn thor_presets() -> Vec<ThorPreset> {
    vec![
        ThorPreset {
            id: "lya_outflow_shell".to_string(),
            name: "Ly-alpha Expanding CGM Outflow".to_string(),
            summary: "Optically thick expanding galactic wind shell (v_exp = +150 km/s, log10 N_HI = 20.0) producing a red-peak-dominated double-peaked Ly-alpha halo.".to_string(),
            request: ThorToolkitRequest::default(),
        },
        ThorPreset {
            id: "lya_infalling_halo".to_string(),
            name: "Ly-alpha Infalling Accretion Halo".to_string(),
            summary: "Cold-mode CGM inflow (v_exp = -150 km/s, log10 N_HI = 19.8) shifting resonant escape into a dominant blue peak.".to_string(),
            request: ThorToolkitRequest {
                preset_id: "lya_infalling_halo".to_string(),
                line: ThorResonantLine::Lya,
                log10_column_density_cm2: 19.8,
                temperature_k: 1.5e4,
                v_turb_kms: 20.0,
                v_exp_kms: -150.0,
                velocity_profile: ThorVelocityProfile::LinearHubble,
                tau_dust: 0.15,
                dust_albedo: 0.32,
                r_inner_kpc: 4.0,
                r_outer_kpc: 110.0,
                density_slope: 1.6,
                intrinsic_fwhm_kms: 110.0,
                redshift: 2.3,
                log10_luminosity_erg_s: 42.3,
                n_voronoi_cells: 256,
                n_photons: 2_500,
                core_skipping: true,
                x_crit_override: None,
                seed: 108,
                prefer_upstream: false,
            },
        },
        ThorPreset {
            id: "lya_static_neufeld".to_string(),
            name: "Static Optically Thick Ly-alpha Halo".to_string(),
            summary: "Static Voronoi CGM halo (v_exp = 0 km/s, log10 N_HI = 19.5) reproducing symmetric Neufeld double-peaked diffusion.".to_string(),
            request: ThorToolkitRequest {
                preset_id: "lya_static_neufeld".to_string(),
                line: ThorResonantLine::Lya,
                log10_column_density_cm2: 19.5,
                temperature_k: 1.0e4,
                v_turb_kms: 10.0,
                v_exp_kms: 0.0,
                velocity_profile: ThorVelocityProfile::ConstantShell,
                tau_dust: 0.10,
                dust_albedo: 0.32,
                r_inner_kpc: 5.0,
                r_outer_kpc: 90.0,
                density_slope: 1.2,
                intrinsic_fwhm_kms: 90.0,
                redshift: 2.0,
                log10_luminosity_erg_s: 42.6,
                n_voronoi_cells: 256,
                n_photons: 2_500,
                core_skipping: true,
                x_crit_override: None,
                seed: 7,
                prefer_upstream: false,
            },
        },
        ThorPreset {
            id: "mgii_galactic_wind".to_string(),
            name: "Mg II 2796/2803 Galactic Wind Halo".to_string(),
            summary: "Cool CGM outflow in the Mg II resonant doublet (v_exp = +180 km/s, log10 N_MgII = 14.2) with extended scattered halo emission.".to_string(),
            request: ThorToolkitRequest {
                preset_id: "mgii_galactic_wind".to_string(),
                line: ThorResonantLine::Mgii,
                log10_column_density_cm2: 14.2,
                temperature_k: 1.0e4,
                v_turb_kms: 25.0,
                v_exp_kms: 180.0,
                velocity_profile: ThorVelocityProfile::BetaWind,
                tau_dust: 0.30,
                dust_albedo: 0.35,
                r_inner_kpc: 3.0,
                r_outer_kpc: 80.0,
                density_slope: 1.7,
                intrinsic_fwhm_kms: 140.0,
                redshift: 0.7,
                log10_luminosity_erg_s: 41.2,
                n_voronoi_cells: 256,
                n_photons: 2_500,
                core_skipping: true,
                x_crit_override: None,
                seed: 2796,
                prefer_upstream: false,
            },
        },
        ThorPreset {
            id: "civ_highz_cgm".to_string(),
            name: "C IV 1548/1551 High-z CGM Halo".to_string(),
            summary: "Warm ionized metal-enriched CGM at z = 2.5 in the C IV resonant doublet (v_exp = +120 km/s, log10 N_CIV = 14.5).".to_string(),
            request: ThorToolkitRequest {
                preset_id: "civ_highz_cgm".to_string(),
                line: ThorResonantLine::Civ,
                log10_column_density_cm2: 14.5,
                temperature_k: 8.0e4,
                v_turb_kms: 30.0,
                v_exp_kms: 120.0,
                velocity_profile: ThorVelocityProfile::LinearHubble,
                tau_dust: 0.12,
                dust_albedo: 0.30,
                r_inner_kpc: 6.0,
                r_outer_kpc: 120.0,
                density_slope: 1.4,
                intrinsic_fwhm_kms: 150.0,
                redshift: 2.5,
                log10_luminosity_erg_s: 41.8,
                n_voronoi_cells: 256,
                n_photons: 2_500,
                core_skipping: true,
                x_crit_override: None,
                seed: 1548,
                prefer_upstream: false,
            },
        },
    ]
}

/// Resolve a partial JSON request payload by expanding any matching curated `preset_id`
/// first, then overlaying explicitly supplied fields on top of that preset.
pub fn resolve_thor_request_json(raw: &serde_json::Value) -> Result<ThorToolkitRequest, String> {
    let obj = raw
        .as_object()
        .ok_or_else(|| "THOR request payload must be a JSON object".to_string())?;

    let base_req = match obj.get("preset_id") {
        Some(serde_json::Value::String(pid)) => thor_presets()
            .into_iter()
            .find(|p| p.id == *pid)
            .map(|p| p.request)
            .unwrap_or_default(),
        Some(_) => return Err("preset_id must be a string".to_string()),
        None => ThorToolkitRequest::default(),
    };

    let mut merged = serde_json::to_value(&base_req)
        .map_err(|e| format!("Failed to serialize base THOR preset: {e}"))?;
    let merged_obj = merged
        .as_object_mut()
        .ok_or_else(|| "Internal error: base THOR request is not a JSON object".to_string())?;

    for (k, v) in obj {
        merged_obj.insert(k.clone(), v.clone());
    }

    serde_json::from_value::<ThorToolkitRequest>(merged)
        .map_err(|e| format!("Invalid THOR request payload: {e}"))
}

/// Validate request parameters strictly (reject NaN/Inf, out-of-bounds, and unsafe preset IDs).
pub fn validate_thor_request(req: &ThorToolkitRequest) -> Result<(), String> {
    if req.preset_id.is_empty()
        || req.preset_id.len() > MAX_PRESET_ID_LEN
        || !req
            .preset_id
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err(
            "preset_id must be 1..=64 ASCII alphanumeric, underscore, or hyphen characters"
                .to_string(),
        );
    }

    let check_range = |name: &str, val: f64, lo: f64, hi: f64| -> Result<(), String> {
        if !val.is_finite() || val < lo || val > hi {
            Err(format!(
                "{name} must be a finite number in [{lo}, {hi}], got {val}"
            ))
        } else {
            Ok(())
        }
    };

    check_range(
        "log10_column_density_cm2",
        req.log10_column_density_cm2,
        10.0,
        22.5,
    )?;
    check_range("temperature_k", req.temperature_k, 1.0e2, 1.0e7)?;
    check_range("v_turb_kms", req.v_turb_kms, 0.0, 300.0)?;
    check_range("v_exp_kms", req.v_exp_kms, -1000.0, 1000.0)?;
    check_range("tau_dust", req.tau_dust, 0.0, 20.0)?;
    check_range("dust_albedo", req.dust_albedo, 0.0, 0.95)?;
    check_range("r_inner_kpc", req.r_inner_kpc, 0.1, 100.0)?;
    check_range("r_outer_kpc", req.r_outer_kpc, 1.0, 500.0)?;
    if req.r_outer_kpc <= req.r_inner_kpc + 0.5 {
        return Err("r_outer_kpc must exceed r_inner_kpc by at least 0.5 kpc".to_string());
    }
    check_range("density_slope", req.density_slope, 0.0, 3.0)?;
    check_range("intrinsic_fwhm_kms", req.intrinsic_fwhm_kms, 10.0, 1000.0)?;
    check_range("redshift", req.redshift, 0.0, 12.0)?;
    check_range(
        "log10_luminosity_erg_s",
        req.log10_luminosity_erg_s,
        38.0,
        46.0,
    )?;

    if req.n_voronoi_cells < MIN_VORONOI_CELLS || req.n_voronoi_cells > MAX_VORONOI_CELLS {
        return Err(format!(
            "n_voronoi_cells must be in [{MIN_VORONOI_CELLS}, {MAX_VORONOI_CELLS}], got {}",
            req.n_voronoi_cells
        ));
    }
    if req.n_photons < MIN_PHOTONS || req.n_photons > MAX_PHOTONS {
        return Err(format!(
            "n_photons must be in [{MIN_PHOTONS}, {MAX_PHOTONS}], got {}",
            req.n_photons
        ));
    }
    if let Some(xc) = req.x_crit_override {
        check_range("x_crit_override", xc, 0.0, 12.0)?;
    }

    Ok(())
}

/// Deterministic SplitMix64 PRNG for seeded photon packets.
#[derive(Debug, Clone)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self { state: seed }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    /// Uniform in `(0, 1)` open interval (safe for `ln()`).
    #[inline]
    fn next_f64_open(&mut self) -> f64 {
        let u = ((self.next_u64() >> 11) as f64 + 0.5) * (1.0 / ((1u64 << 53) as f64));
        u.clamp(1.0e-15, 1.0 - 1.0e-15)
    }

    /// Standard normal `N(0, 1)` via Box-Muller transform.
    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64_open();
        let u2 = self.next_f64_open();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }

    /// Random unit vector on the 3D sphere.
    #[inline]
    fn next_unit_vec(&mut self) -> [f64; 3] {
        let mu = 2.0 * self.next_f64_open() - 1.0;
        let sin_t = (1.0 - mu * mu).max(0.0).sqrt();
        let phi = 2.0 * PI * self.next_f64_open();
        let (sin_p, cos_p) = phi.sin_cos();
        [sin_t * cos_p, sin_t * sin_p, mu]
    }
}

/// Fast, accurate Voigt function `H(a, x)` (Tasitsiomi 2006 / Smith+15 analytical fit).
/// Accurate to < 1% across the core and Lorentzian wings for `a < 0.1`.
#[inline]
pub fn voigt_h(a: f64, x: f64) -> f64 {
    // 1 / sqrt(pi) = sqrt(pi) / pi
    const FRAC_1_SQRT_PI: f64 = 0.564_189_583_547_756_3;
    let x2 = x * x;
    let core = (-x2).exp();
    let z = (x2 - 0.855) / (x2 + 3.42);
    let wing = if z <= 0.0 {
        0.0
    } else {
        z * (1.0 + 21.0 / x2) * (a * FRAC_1_SQRT_PI / (x2 + 1.0))
            * (0.1117 + z * (4.421 + z * (-9.207 + 5.674 * z)))
    };
    let h = wing + core;
    if h.is_finite() {
        h.max(0.0)
    } else {
        0.0
    }
}

/// Unstructured 3D Voronoi cell in the CGM halo.
#[derive(Debug, Clone)]
struct VoronoiCell {
    pos: [f64; 3],
    r_kpc: f64,
    cell_radius_kpc: f64,
    n_ion_cm3: f64,
    v_rad_kms: f64,
    kappa_dust_per_kpc: f64,
    /// `(0.5 * min_dist_to_any_other_cell_in_adj_shells)^2` for O(1) Voronoi containment fast-path.
    half_min_nbr_dist_sq: f64,
}

/// Stratified 3D Voronoi halo mesh with fast radial-shell neighbor indexing.
struct VoronoiHaloMesh {
    cells: Vec<VoronoiCell>,
    shell_offsets: Vec<usize>,
    shell_r_min: Vec<f64>,
    shell_r_max: Vec<f64>,
    n_shells: usize,
    r_inner_kpc: f64,
    #[cfg(test)]
    r_outer_kpc: f64,
    inv_dr: f64,
    mean_cell_radius_kpc: f64,
}

impl VoronoiHaloMesh {
    fn build(req: &ThorToolkitRequest) -> Self {
        let n_cells = req.n_voronoi_cells;
        let r_in = req.r_inner_kpc;
        let r_out = req.r_outer_kpc;
        let n_shells = ((n_cells as f64).cbrt().round() as usize).clamp(4, 16);
        let mut cells = Vec::with_capacity(n_cells);
        let mut shell_offsets = Vec::with_capacity(n_shells + 1);

        // Compute radial density normalization so integral_{r_in}^{r_out} n_ion(r) dr = N_ion
        let target_col = 10f64.powf(req.log10_column_density_cm2);
        let alpha = req.density_slope;
        let radial_int_kpc = if (alpha - 1.0).abs() < 1.0e-4 {
            (r_out / r_in).ln() * r_in
        } else {
            let p = 1.0 - alpha;
            (r_out.powf(p) - r_in.powf(p)) / p * r_in.powf(alpha)
        };
        let n0_at_rin = target_col / (radial_int_kpc.max(1.0e-6) * KPC_TO_CM);

        // Dust opacity normalization: integral_{r_in}^{r_out} kappa_dust(r) dr = tau_dust
        let kappa0_dust_per_kpc = req.tau_dust / radial_int_kpc.max(1.0e-6);

        let mut rng = SplitMix64::new(req.seed ^ 0x5448_4F52_564F_524F);
        let golden_angle = PI * (3.0 - 5.0_f64.sqrt());

        let base_per_shell = n_cells / n_shells;
        let remainder = n_cells % n_shells;
        let dr_shell = (r_out - r_in) / (n_shells as f64);

        let inv_r_in = 1.0 / r_in;
        for s in 0..n_shells {
            shell_offsets.push(cells.len());
            let count = base_per_shell + usize::from(s < remainder);
            let r_lo = r_in + (s as f64) * dr_shell;
            let r_hi = r_lo + dr_shell;
            let shell_vol = (4.0 / 3.0) * PI * (r_hi.powi(3) - r_lo.powi(3));
            let cell_vol = shell_vol / (count.max(1) as f64);
            let cell_rad = ((3.0 * cell_vol) / (4.0 * PI)).cbrt().max(0.05);
            let inv_count = 1.0 / (count.max(1) as f64);

            for j in 0..count {
                // Fibonacci-sphere site with deterministic Voronoi jitter
                let frac = (j as f64 + 0.5) * inv_count;
                let z_u = (1.0 - 2.0 * frac).clamp(-1.0, 1.0);
                let r_xy = (1.0 - z_u * z_u).max(0.0).sqrt();
                let theta = golden_angle * (j as f64 + 17.0 * (s as f64))
                    + 0.15 * (rng.next_f64_open() - 0.5);
                let r_jitter = r_lo + (0.15 + 0.70 * rng.next_f64_open()) * dr_shell;
                let r_site = r_jitter.clamp(r_in, r_out);

                let (sin_t, cos_t) = theta.sin_cos();
                let pos = [
                    r_site * r_xy * cos_t,
                    r_site * r_xy * sin_t,
                    r_site * z_u,
                ];
                let scale_factor = (r_site * inv_r_in).powf(-alpha);
                // Slight +/-8% unstructured clumpiness across Voronoi cells
                let clump = 1.0 + 0.08 * (2.0 * rng.next_f64_open() - 1.0);
                let n_ion_cm3 = (n0_at_rin * scale_factor * clump).max(1.0e-30);
                let kappa_dust_per_kpc = (kappa0_dust_per_kpc * scale_factor * clump).max(0.0);
                let v_rad_kms = eval_velocity_profile(req, r_site);

                cells.push(VoronoiCell {
                    pos,
                    r_kpc: r_site,
                    cell_radius_kpc: cell_rad,
                    n_ion_cm3,
                    v_rad_kms,
                    kappa_dust_per_kpc,
                    half_min_nbr_dist_sq: 0.0,
                });
            }
        }
        shell_offsets.push(cells.len());

        // Precompute per-shell radial bounds for exact z_u-band pruning
        let mut shell_r_min = Vec::with_capacity(n_shells);
        let mut shell_r_max = Vec::with_capacity(n_shells);
        for s in 0..n_shells {
            let mut rmin = f64::INFINITY;
            let mut rmax = 0.0_f64;
            for c in &cells[shell_offsets[s]..shell_offsets[s + 1]] {
                if c.r_kpc < rmin {
                    rmin = c.r_kpc;
                }
                if c.r_kpc > rmax {
                    rmax = c.r_kpc;
                }
            }
            shell_r_min.push(rmin.max(1.0e-6));
            shell_r_max.push(rmax.max(1.0e-6));
        }

        // Precompute half minimum neighbor squared distance across adjacent shells for O(1) fast path
        for s in 0..n_shells {
            let s_lo = s.saturating_sub(1);
            let s_hi = (s + 1).min(n_shells - 1);
            let nbr_start = shell_offsets[s_lo];
            let nbr_end = shell_offsets[s_hi + 1];
            let c_start = shell_offsets[s];
            let c_end = shell_offsets[s + 1];
            for idx in c_start..c_end {
                let p = cells[idx].pos;
                let mut min_d2 = f64::INFINITY;
                for (k, other) in cells[nbr_start..nbr_end].iter().enumerate() {
                    let other_idx = nbr_start + k;
                    if other_idx == idx {
                        continue;
                    }
                    let dx = p[0] - other.pos[0];
                    let dy = p[1] - other.pos[1];
                    let dz = p[2] - other.pos[2];
                    let d2 = dx * dx + dy * dy + dz * dz;
                    if d2 < min_d2 {
                        min_d2 = d2;
                    }
                }
                // (0.5 * d_min)^2 = 0.25 * d_min^2; use 0.249999 margin for float safety
                cells[idx].half_min_nbr_dist_sq = if min_d2.is_finite() {
                    0.249_999 * min_d2
                } else {
                    0.0
                };
            }
        }

        let mean_cell_radius_kpc = if cells.is_empty() {
            1.0
        } else {
            cells.iter().map(|c| c.cell_radius_kpc).sum::<f64>() / (cells.len() as f64)
        };
        let inv_dr = (n_shells as f64) / (r_out - r_in).max(1.0e-9);

        Self {
            cells,
            shell_offsets,
            shell_r_min,
            shell_r_max,
            n_shells,
            r_inner_kpc: r_in,
            #[cfg(test)]
            r_outer_kpc: r_out,
            inv_dr,
            mean_cell_radius_kpc,
        }
    }

    /// Find the nearest unstructured Voronoi cell to `pos` by searching the local and adjacent radial shells,
    /// using an optional `hint_cell` (previous photon cell) for O(1) containment fast-path and exact
    /// monotonic `z_u = cos(theta)` band pruning within each Fibonacci-sphere shell.
    #[inline]
    fn locate_cell_hint(&self, pos: [f64; 3], r_kpc: f64, hint_cell: Option<usize>) -> usize {
        let s_raw = ((r_kpc - self.r_inner_kpc) * self.inv_dr).floor() as isize;
        let s = s_raw.clamp(0, (self.n_shells as isize) - 1) as usize;
        let s_lo = s.saturating_sub(1);
        let s_hi = (s + 1).min(self.n_shells - 1);

        let range_start = self.shell_offsets[s_lo];
        let range_end = self.shell_offsets[s_hi + 1];
        let s_start = self.shell_offsets[s];
        let s_end = self.shell_offsets[s + 1];

        let mut best_idx = range_start;
        let mut best_d2 = f64::INFINITY;

        // O(1) fast path: check previous cell first via triangle-inequality Voronoi containment.
        // Only short-circuit when `hint` lies in shell `s` so `half_min_nbr_dist_sq` covers the exact
        // `s_lo..=s_hi` search range; adjacent-shell hints still seed a tight `best_d2` upper bound.
        if let Some(hint) = hint_cell {
            if hint >= range_start && hint < range_end {
                let c = &self.cells[hint];
                let dx = pos[0] - c.pos[0];
                let dy = pos[1] - c.pos[1];
                let dz = pos[2] - c.pos[2];
                let d2 = dx * dx + dy * dy + dz * dz;
                if hint >= s_start && hint < s_end && d2 < c.half_min_nbr_dist_sq {
                    return hint;
                }
                best_idx = hint;
                best_d2 = d2;
            }
        }

        // Seed tight upper bound from the nearest z_u slot in shell `s`
        let inv_r = 1.0 / r_kpc.max(1.0e-9);
        let z_u_est = (pos[2] * inv_r).clamp(-1.0, 1.0);
        let s_count = s_end - s_start;
        if s_count > 0 {
            let j_est = (((1.0 - z_u_est) * 0.5 * (s_count as f64) - 0.5).round() as isize)
                .clamp(0, (s_count as isize) - 1) as usize;
            let idx = s_start + j_est;
            let c = &self.cells[idx];
            let dx = pos[0] - c.pos[0];
            let dy = pos[1] - c.pos[1];
            let dz = pos[2] - c.pos[2];
            let d2 = dx * dx + dy * dy + dz * dz;
            if d2 < best_d2 {
                best_d2 = d2;
                best_idx = idx;
            }
        }

        // Exact z_u-band search over shells s_lo..=s_hi using monotonic Fibonacci-sphere ordering
        for sh in s_lo..=s_hi {
            let sh_start = self.shell_offsets[sh];
            let sh_end = self.shell_offsets[sh + 1];
            let count = sh_end - sh_start;
            if count == 0 {
                continue;
            }
            let best_d = best_d2.sqrt();
            let z_hi = pos[2] + best_d;
            let z_lo = pos[2] - best_d;
            let r_min = self.shell_r_min[sh];
            let r_max = self.shell_r_max[sh];
            let z_u_hi = (if z_hi >= 0.0 { z_hi / r_min } else { z_hi / r_max }).clamp(-1.0, 1.0);
            let z_u_lo = (if z_lo >= 0.0 { z_lo / r_max } else { z_lo / r_min }).clamp(-1.0, 1.0);
            let cf = count as f64;
            let j_min = (((1.0 - z_u_hi) * 0.5 * cf - 0.5).floor() as isize - 1)
                .clamp(0, (count as isize) - 1) as usize;
            let j_max = (((1.0 - z_u_lo) * 0.5 * cf - 0.5).ceil() as isize + 1)
                .clamp(0, (count as isize) - 1) as usize;

            let slice = &self.cells[sh_start + j_min..=sh_start + j_max];
            for (off, cell) in slice.iter().enumerate() {
                let dz = pos[2] - cell.pos[2];
                let dz2 = dz * dz;
                if dz2 >= best_d2 {
                    continue;
                }
                let dx = pos[0] - cell.pos[0];
                let dy = pos[1] - cell.pos[1];
                let d2 = dx * dx + dy * dy + dz2;
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_idx = sh_start + j_min + off;
                }
            }
        }
        best_idx
    }

    #[cfg(test)]
    fn locate_cell_bruteforce(&self, pos: [f64; 3], r_kpc: f64) -> usize {
        let dr = (self.r_outer_kpc - self.r_inner_kpc) / (self.n_shells as f64);
        let s_raw = ((r_kpc - self.r_inner_kpc) / dr).floor() as isize;
        let s = s_raw.clamp(0, (self.n_shells as isize) - 1) as usize;
        let s_lo = s.saturating_sub(1);
        let s_hi = (s + 1).min(self.n_shells - 1);
        let start = self.shell_offsets[s_lo];
        let end = self.shell_offsets[s_hi + 1];
        let mut best_idx = start;
        let mut best_d2 = f64::INFINITY;
        for (i, cell) in self.cells[start..end].iter().enumerate() {
            let dx = pos[0] - cell.pos[0];
            let dy = pos[1] - cell.pos[1];
            let dz = pos[2] - cell.pos[2];
            let d2 = dx * dx + dy * dy + dz * dz;
            if d2 < best_d2 {
                best_d2 = d2;
                best_idx = start + i;
            }
        }
        best_idx
    }

    fn radial_summary(&self, sigma0_cm2: f64) -> Vec<ThorVoronoiRadialBin> {
        let mut out = Vec::with_capacity(self.n_shells);
        for s in 0..self.n_shells {
            let start = self.shell_offsets[s];
            let end = self.shell_offsets[s + 1];
            let slice = &self.cells[start..end];
            if slice.is_empty() {
                continue;
            }
            let mut r_sum = 0.0;
            let mut rad_sum = 0.0;
            let mut n_ion_sum = 0.0;
            let mut v_sum = 0.0;
            for c in slice {
                r_sum += c.r_kpc;
                rad_sum += c.cell_radius_kpc;
                n_ion_sum += c.n_ion_cm3;
                v_sum += c.v_rad_kms;
            }
            let inv_n = 1.0 / (slice.len() as f64);
            let r_mean = r_sum * inv_n;
            let rad_mean = rad_sum * inv_n;
            let n_ion_mean = n_ion_sum * inv_n;
            let v_mean = v_sum * inv_n;
            let tau_cell = n_ion_mean * sigma0_cm2 * (2.0 * rad_mean * KPC_TO_CM);
            out.push(ThorVoronoiRadialBin {
                r_kpc: r_mean,
                n_cells: slice.len(),
                mean_cell_radius_kpc: rad_mean,
                n_ion_cm3: n_ion_mean,
                v_rad_kms: v_mean,
                tau_cell_line_center: tau_cell,
            });
        }
        out
    }
}

#[inline]
fn eval_velocity_profile(req: &ThorToolkitRequest, r_kpc: f64) -> f64 {
    let f = ((r_kpc - req.r_inner_kpc) / (req.r_outer_kpc - req.r_inner_kpc)).clamp(0.0, 1.0);
    match req.velocity_profile {
        ThorVelocityProfile::ConstantShell => req.v_exp_kms,
        ThorVelocityProfile::LinearHubble => req.v_exp_kms * (0.15 + 0.85 * f),
        ThorVelocityProfile::BetaWind => {
            let ratio = (req.r_inner_kpc / r_kpc.max(req.r_inner_kpc)).clamp(0.0, 1.0);
            req.v_exp_kms * (1.0 - 0.85 * ratio).max(0.05).sqrt()
        }
    }
}

/// Outcome of a single Monte Carlo photon packet.
struct PhotonOutcome {
    escaped: bool,
    dust_absorbed: bool,
    truncated: bool,
    v_emergent_kms: f64,
    v_intrinsic_kms: f64,
    r_proj_kpc: f64,
    scatterings: usize,
    skipped_core_events: u64,
    cells_traversed: usize,
    is_blue_doublet_emergent: bool,
}

/// Draw parallel thermal atom velocity component `u_par` given comoving frequency `x`
/// and damping parameter `a`, with optional Ahn+02 core-skipping threshold `x_crit`.
#[inline]
fn sample_u_parallel(
    rng: &mut SplitMix64,
    x: f64,
    a: f64,
    x_crit: f64,
) -> (f64, u64) {
    if x_crit > 0.0 && x.abs() < x_crit {
        // Core-skipping acceleration: draw from truncated Gaussian |u_par| >= x_crit
        let u_draw = rng.next_f64_open();
        let mag = (x_crit * x_crit - u_draw.ln()).max(0.0).sqrt();
        let sign = if rng.next_f64_open() < 0.5 { -1.0 } else { 1.0 };
        // Estimated skipped core scatterings ~ x_crit^2
        let skipped = (x_crit * x_crit).round().max(1.0) as u64;
        return (sign * mag, skipped);
    }

    // Full two-region rejection sampler for Voigt thermal-atom distribution
    // P(u | x, a) proportional to exp(-u^2) / ((x - u)^2 + a^2) (Zheng & Miralda-Escude 2002).
    // Sample on |x| >= 0 and restore sign_x by exact odd symmetry P(-u | -x, a) = P(u | x, a).
    let sign_x = if x < 0.0 { -1.0 } else { 1.0 };
    let abs_x = x.abs();
    let a_safe = a.max(1.0e-8);
    let half_pi = 0.5 * PI;

    let u0 = if abs_x <= 0.6 {
        0.0
    } else {
        let u0_wing = abs_x - 1.0 / (abs_x + 0.5 / abs_x);
        let u0_bal = (PI * abs_x / a_safe).max(1.0).ln().sqrt();
        u0_bal.min(u0_wing).max(0.0)
    };
    let theta0 = ((u0 - abs_x) / a_safe).atan();
    let p1 = (theta0 + half_pi).max(0.0);
    let p2 = (half_pi - theta0).max(0.0) * (-u0 * u0).exp();
    let p_tot = p1 + p2;
    let frac1 = if p_tot > 0.0 { p1 / p_tot } else { 1.0 };

    for _ in 0..512 {
        if rng.next_f64_open() < frac1 {
            // Region 1: theta in (-pi/2, theta0], majorizer 1 / ((|x| - u)^2 + a^2)
            let theta = -half_pi + rng.next_f64_open() * (theta0 + half_pi);
            let u = a_safe * theta.tan() + abs_x;
            if u.is_finite() && rng.next_f64_open() <= (-u * u).exp() {
                return (sign_x * u, 0);
            }
        } else {
            // Region 2: theta in [theta0, pi/2), majorizer exp(-u0^2) / ((|x| - u)^2 + a^2)
            let theta = theta0 + rng.next_f64_open() * (half_pi - theta0);
            let u = a_safe * theta.tan() + abs_x;
            if u.is_finite() && rng.next_f64_open() <= (-(u * u - u0 * u0)).exp() {
                return (sign_x * u, 0);
            }
        }
    }
    // Asymptotic wing drift fallback: <u_parallel> -> 1/x for |x| >> 1
    let mean = if abs_x > 2.0 {
        1.0 / x
    } else {
        x / (1.0 + x * x)
    };
    (mean + FRAC_1_SQRT_2 * rng.next_normal(), 0)
}

/// Trace a single resonant-line photon packet through the 3D Voronoi CGM halo.
#[allow(clippy::too_many_arguments)]
fn trace_photon_packet(
    packet_idx: usize,
    req: &ThorToolkitRequest,
    mesh: &VoronoiHaloMesh,
    spec: LineAtomicSpec,
    b_doppler_kms: f64,
    voigt_a: f64,
    sigma0_primary_cm2: f64,
    sigma0_secondary_cm2: f64,
    x_doublet_sep: f64,
    x_crit: f64,
) -> PhotonOutcome {
    let mut rng = SplitMix64::new(
        req.seed
            .wrapping_mul(0x9E37_79B9_7F4A_7C15)
            .wrapping_add((packet_idx as u64).wrapping_mul(0xBF58_476D_1CE4_E5B9))
            ^ 0x243F_6A88_85A3_08D3,
    );

    // Emit photon from inner halo / central galaxy region
    let emit_dir = rng.next_unit_vec();
    let r_emit = req.r_inner_kpc * (0.25 + 0.75 * rng.next_f64_open().cbrt());
    let mut pos = [
        r_emit * emit_dir[0],
        r_emit * emit_dir[1],
        r_emit * emit_dir[2],
    ];
    let mut dir = rng.next_unit_vec();

    // Intrinsic frequency: Gaussian with FWHM = intrinsic_fwhm_kms
    // For doublets (Mg II, C IV), emit in blue (2/3) or red (1/3) component.
    let sigma_v = req.intrinsic_fwhm_kms / 2.354_820_045;
    let is_red_emit = spec.secondary.is_some() && rng.next_f64_open() > (2.0 / 3.0);
    let v_shift_emit = if is_red_emit {
        let (_, _, _) = spec.secondary.unwrap();
        let lam_red = spec.secondary.unwrap().0;
        C_LIGHT_KMS * (lam_red - spec.lambda0_a) / spec.lambda0_a
    } else {
        0.0
    };
    let v_intrinsic = v_shift_emit + sigma_v * rng.next_normal();
    // Dimensionless frequency x = -(v / b_D): redshifted velocity v > 0 corresponds to x < 0
    let mut x_lab = -v_intrinsic / b_doppler_kms;

    // Last scattering position (used for projected SB(r))
    let mut last_pos = pos;
    let mut current_is_red_doublet = is_red_emit;
    let mut scatterings: usize = 0;
    let mut skipped_core_events: u64 = 0;
    let mut cells_traversed: usize = 0;

    let mut tau_target = -rng.next_f64_open().ln();
    let mut tau_accum = 0.0;
    let mut last_cell: Option<usize> = None;

    // Hoist loop-invariant geometric and atomic constants out of the cell-stepping loop
    let r_outer = req.r_outer_kpc;
    let r_outer_sq = r_outer * r_outer;
    let r_inner = req.r_inner_kpc;
    let r_inner_sq = r_inner * r_inner;
    let r_inner_thresh_sq = (r_inner * 0.999) * (r_inner * 0.999);
    let inv_b_doppler = 1.0 / b_doppler_kms;
    let has_secondary = spec.secondary.is_some();
    let sigma0_prim_kpc = sigma0_primary_cm2 * KPC_TO_CM;
    let sigma0_sec_kpc = sigma0_secondary_cm2 * KPC_TO_CM;

    for _step in 0..MAX_CELL_STEPS_PER_PHOTON {
        let r2 = pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2];
        if r2 >= r_outer_sq {
            let v_emergent = -x_lab * b_doppler_kms;
            let r_proj = (last_pos[0] * last_pos[0] + last_pos[1] * last_pos[1]).sqrt();
            let is_blue_emergent = if has_secondary {
                !current_is_red_doublet
            } else {
                v_emergent < 0.0
            };
            return PhotonOutcome {
                escaped: true,
                dust_absorbed: false,
                truncated: false,
                v_emergent_kms: v_emergent,
                v_intrinsic_kms: v_intrinsic,
                r_proj_kpc: r_proj,
                scatterings,
                skipped_core_events,
                cells_traversed,
                is_blue_doublet_emergent: is_blue_emergent,
            };
        }

        // Inside inner cavity: stream directly to r_inner_kpc shell (avoiding sqrt(r2))
        if r2 < r_inner_thresh_sq {
            let b_dot = pos[0] * dir[0] + pos[1] * dir[1] + pos[2] * dir[2];
            let c_val = r2 - r_inner_sq;
            let disc = (b_dot * b_dot - c_val).max(0.0);
            let ds_in = (-b_dot + disc.sqrt()).max(0.05);
            pos[0] += ds_in * dir[0];
            pos[1] += ds_in * dir[1];
            pos[2] += ds_in * dir[2];
            last_cell = None;
            continue;
        }

        let r = r2.sqrt();
        let cell_idx = mesh.locate_cell_hint(pos, r, last_cell);
        last_cell = Some(cell_idx);
        let cell = &mesh.cells[cell_idx];
        cells_traversed += 1;

        // Compute pos . dir once and reuse for both local radial Doppler shift and outer boundary distance
        let inv_r = 1.0 / r.max(1.0e-6);
        let b_dot = pos[0] * dir[0] + pos[1] * dir[1] + pos[2] * dir[2];
        let v_rad_over_r = cell.v_rad_kms * inv_r;
        let v_dot_k = v_rad_over_r * b_dot;
        let x_cell = x_lab - v_dot_k * inv_b_doppler;

        // Line opacity in this Voronoi cell (primary + optional doublet secondary)
        let h_prim = voigt_h(voigt_a, x_cell);
        let kappa_prim_per_kpc = cell.n_ion_cm3 * sigma0_prim_kpc * h_prim;
        let kappa_sec_per_kpc = if has_secondary {
            let h_sec = voigt_h(voigt_a, x_cell - x_doublet_sep);
            cell.n_ion_cm3 * sigma0_sec_kpc * h_sec
        } else {
            0.0
        };
        let kappa_line = kappa_prim_per_kpc + kappa_sec_per_kpc;
        let kappa_dust = cell.kappa_dust_per_kpc;
        let kappa_tot = kappa_line + kappa_dust;

        // Voronoi cell crossing step size (bounded by outer halo boundary)
        let c_out = r2 - r_outer_sq;
        let ds_to_outer = (-b_dot + (b_dot * b_dot - c_out).max(0.0).sqrt()).max(1.0e-4);
        let ds_cell = (cell.cell_radius_kpc * 1.15).min(ds_to_outer + 1.0e-3);

        let dtau = kappa_tot * ds_cell;
        if tau_accum + dtau < tau_target {
            // Traverse across this Voronoi cell without interacting
            tau_accum += dtau;
            pos[0] += ds_cell * dir[0];
            pos[1] += ds_cell * dir[1];
            pos[2] += ds_cell * dir[2];
            continue;
        }

        // Interaction occurs inside this Voronoi cell; materialize v_cell using pre-hit pos
        let v_cell = [
            v_rad_over_r * pos[0],
            v_rad_over_r * pos[1],
            v_rad_over_r * pos[2],
        ];
        let ds_hit = if kappa_tot > 1.0e-30 {
            ((tau_target - tau_accum) / kappa_tot).clamp(0.0, ds_cell)
        } else {
            ds_cell
        };
        pos[0] += ds_hit * dir[0];
        pos[1] += ds_hit * dir[1];
        pos[2] += ds_hit * dir[2];
        last_pos = pos;

        // Reset optical depth target for next free path
        tau_accum = 0.0;
        tau_target = -rng.next_f64_open().ln();

        // Branch: dust vs. resonant line interaction
        let p_dust = if kappa_tot > 0.0 {
            kappa_dust / kappa_tot
        } else {
            0.0
        };
        if rng.next_f64_open() < p_dust {
            if rng.next_f64_open() > req.dust_albedo {
                // Photon absorbed by dust grain
                let r_proj = (last_pos[0] * last_pos[0] + last_pos[1] * last_pos[1]).sqrt();
                return PhotonOutcome {
                    escaped: false,
                    dust_absorbed: true,
                    truncated: false,
                    v_emergent_kms: -x_lab * b_doppler_kms,
                    v_intrinsic_kms: v_intrinsic,
                    r_proj_kpc: r_proj,
                    scatterings,
                    skipped_core_events,
                    cells_traversed,
                    is_blue_doublet_emergent: false,
                };
            }
            // Dust scattering: Henyey-Greenstein-like forward/isotropic deflection (coherent in cell frame)
            let new_dir = rng.next_unit_vec();
            let v_dot_new = v_cell[0] * new_dir[0] + v_cell[1] * new_dir[1] + v_cell[2] * new_dir[2];
            x_lab = x_cell + v_dot_new * inv_b_doppler;
            dir = new_dir;
            scatterings += 1;
            if scatterings >= MAX_SCATTERINGS_PER_PHOTON {
                break;
            }
            continue;
        }

        // Resonant line scattering
        let scatter_on_secondary = has_secondary
            && kappa_line > 0.0
            && rng.next_f64_open() < (kappa_sec_per_kpc / kappa_line);
        if has_secondary {
            current_is_red_doublet = scatter_on_secondary;
        }

        let x_local = if scatter_on_secondary {
            x_cell - x_doublet_sep
        } else {
            x_cell
        };

        let (u_par, skipped) = sample_u_parallel(&mut rng, x_local, voigt_a, x_crit);
        skipped_core_events = skipped_core_events.saturating_add(skipped);
        let u_perp = rng.next_normal() * FRAC_1_SQRT_2;

        // Draw new direction (dipole/isotropic blend)
        let new_dir = rng.next_unit_vec();
        let mu = (dir[0] * new_dir[0] + dir[1] * new_dir[1] + dir[2] * new_dir[2]).clamp(-1.0, 1.0);
        let sin_theta = (1.0 - mu * mu).max(0.0).sqrt();

        // Frequency redistribution in cell comoving frame
        let x_local_new = x_local - u_par + u_par * mu + u_perp * sin_theta;
        let x_cell_new = if scatter_on_secondary {
            x_local_new + x_doublet_sep
        } else {
            x_local_new
        };

        // Transform back to lab frame
        let v_dot_new = v_cell[0] * new_dir[0] + v_cell[1] * new_dir[1] + v_cell[2] * new_dir[2];
        x_lab = x_cell_new + v_dot_new * inv_b_doppler;
        dir = new_dir;
        scatterings += 1;

        if scatterings >= MAX_SCATTERINGS_PER_PHOTON {
            break;
        }
    }

    // Photon hit scattering or cell-step cap while still inside the halo:
    // mark as truncated/unconverged rather than falsely counting it as escaped.
    let v_emergent = -x_lab * b_doppler_kms;
    let r_proj = (last_pos[0] * last_pos[0] + last_pos[1] * last_pos[1]).sqrt();
    PhotonOutcome {
        escaped: false,
        dust_absorbed: false,
        truncated: true,
        v_emergent_kms: v_emergent,
        v_intrinsic_kms: v_intrinsic,
        r_proj_kpc: r_proj,
        scatterings,
        skipped_core_events,
        cells_traversed,
        is_blue_doublet_emergent: false,
    }
}

/// Run the native Rust THOR Voronoi Monte Carlo radiative transfer simulation.
pub fn run_thor_toolkit(req: &ThorToolkitRequest) -> Result<ThorToolkitResult, String> {
    validate_thor_request(req)?;
    let t0 = Instant::now();

    let spec = atomic_spec(req.line);
    let b_thermal_kms =
        (2.0 * K_B_CGS * req.temperature_k / (spec.mass_amu * M_PROTON_G)).sqrt() / 1.0e5;
    let b_doppler_kms = (b_thermal_kms * b_thermal_kms + req.v_turb_kms * req.v_turb_kms)
        .sqrt()
        .max(1.0);

    let lam0_cm = spec.lambda0_a * 1.0e-8;
    let delta_nu_d = (b_doppler_kms * 1.0e5) / lam0_cm;
    let voigt_a = spec.a_ul / (4.0 * PI * delta_nu_d);

    // Line-center resonant cross-section sigma_0 = (sqrt(pi) * e^2 / (m_e c)) * f_osc / Delta_nu_D
    let sigma_const = PI.sqrt() * E_CHARGE_ESU * E_CHARGE_ESU / (M_ELECTRON_G * C_LIGHT_CMS);
    let sigma0_primary_cm2 = sigma_const * spec.f_osc / delta_nu_d;
    let (sigma0_secondary_cm2, x_doublet_sep) = match spec.secondary {
        Some((lam_sec_a, f_sec, _)) => {
            let v_sep_kms = C_LIGHT_KMS * (lam_sec_a - spec.lambda0_a) / spec.lambda0_a;
            // Secondary is at redder wavelength -> v > 0 -> x < 0
            (sigma_const * f_sec / delta_nu_d, -v_sep_kms / b_doppler_kms)
        }
        None => (0.0, 0.0),
    };

    let target_col = 10f64.powf(req.log10_column_density_cm2);
    let tau_0_line_center = target_col * sigma0_primary_cm2;

    // Core-skipping critical frequency x_crit (Ahn+02 / Smith+15)
    let x_crit_used = if !req.core_skipping {
        0.0
    } else if let Some(override_xc) = req.x_crit_override {
        override_xc
    } else {
        let a_tau = voigt_a * tau_0_line_center;
        if a_tau > 1.0 {
            (0.2 * a_tau.cbrt()).clamp(1.5, 6.5)
        } else {
            0.0
        }
    };

    let mesh = VoronoiHaloMesh::build(req);
    let voronoi_radial_profile = mesh.radial_summary(sigma0_primary_cm2);

    // Trace all photon packets in parallel with deterministic per-packet seeds
    let outcomes: Vec<PhotonOutcome> = (0..req.n_photons)
        .into_par_iter()
        .map(|idx| {
            trace_photon_packet(
                idx,
                req,
                &mesh,
                spec,
                b_doppler_kms,
                voigt_a,
                sigma0_primary_cm2,
                sigma0_secondary_cm2,
                x_doublet_sep,
                x_crit_used,
            )
        })
        .collect();

    let n_launched = outcomes.len();
    let mut n_escaped = 0usize;
    let mut n_dust = 0usize;
    let mut n_truncated = 0usize;
    let mut n_direct = 0usize;
    let mut total_scat = 0u64;
    let mut max_scat = 0usize;
    let mut total_skipped = 0u64;
    let mut total_cells = 0u64;
    let mut blue_doublet_count = 0usize;
    let mut red_doublet_count = 0usize;
    let mut scat_list: Vec<usize> = Vec::with_capacity(n_launched);

    for o in &outcomes {
        if o.escaped {
            n_escaped += 1;
            if o.scatterings == 0 {
                n_direct += 1;
            }
            if o.is_blue_doublet_emergent {
                blue_doublet_count += 1;
            } else {
                red_doublet_count += 1;
            }
        }
        if o.dust_absorbed {
            n_dust += 1;
        }
        if o.truncated {
            n_truncated += 1;
        }
        total_scat += o.scatterings as u64;
        max_scat = max_scat.max(o.scatterings);
        total_skipped = total_skipped.saturating_add(o.skipped_core_events);
        total_cells += o.cells_traversed as u64;
        scat_list.push(o.scatterings);
    }

    // O(N) exact median via select_nth_unstable instead of O(N log N) full sort
    let median_scatterings = if scat_list.is_empty() {
        0.0
    } else {
        let len = scat_list.len();
        let mid = len / 2;
        let (left, mid_val, _) = scat_list.select_nth_unstable(mid);
        let upper = *mid_val;
        if len.is_multiple_of(2) {
            let lower = left.iter().copied().max().unwrap_or(upper);
            0.5 * (lower + upper) as f64
        } else {
            upper as f64
        }
    };
    let mean_scatterings = total_scat as f64 / (n_launched.max(1) as f64);
    let mean_voronoi_cells_traversed = total_cells as f64 / (n_launched.max(1) as f64);
    let core_skipping_speedup = if total_scat > 0 {
        1.0 + (total_skipped as f64) / (total_scat as f64)
    } else {
        1.0
    };

    // Velocity-binned emergent and intrinsic spectra
    let (v_min, v_max) = match req.line {
        ThorResonantLine::Lya => (-1200.0, 1200.0),
        ThorResonantLine::Mgii => (-800.0, 1500.0),
        ThorResonantLine::Civ => (-800.0, 1300.0),
    };
    let n_spec_bins = 120usize;
    let dv = (v_max - v_min) / (n_spec_bins as f64);
    let inv_dv = 1.0 / dv;
    let mut emer_counts = vec![0usize; n_spec_bins];
    let mut intr_counts = vec![0usize; n_spec_bins];

    for o in &outcomes {
        if o.escaped && o.v_emergent_kms >= v_min && o.v_emergent_kms < v_max {
            let bin = (((o.v_emergent_kms - v_min) * inv_dv).floor() as usize).min(n_spec_bins - 1);
            emer_counts[bin] += 1;
        }
        if o.v_intrinsic_kms >= v_min && o.v_intrinsic_kms < v_max {
            let bin = (((o.v_intrinsic_kms - v_min) * inv_dv).floor() as usize).min(n_spec_bins - 1);
            intr_counts[bin] += 1;
        }
    }

    let max_emer = emer_counts.iter().copied().max().unwrap_or(1).max(1) as f64;
    let max_intr = intr_counts.iter().copied().max().unwrap_or(1).max(1) as f64;

    let mut spectrum = Vec::with_capacity(n_spec_bins);
    let mut blue_peak_v = 0.0;
    let mut blue_peak_c = 0usize;
    let mut red_peak_v = 0.0;
    let mut red_peak_c = 0usize;
    let mut blue_flux_sum = 0usize;
    let mut red_flux_sum = 0usize;
    // For resonant doublets (Mg II, C IV), scope primary blue/red wing diagnostics to the
    // symmetric primary-component window [-v_half_sep, +v_half_sep) so the secondary doublet
    // line at +v_sep_kms does not contaminate red_flux_sum or red_peak_v_kms.
    let primary_wing_half_width = if spec.secondary.is_some() {
        Some(0.5 * (-x_doublet_sep * b_doppler_kms))
    } else {
        None
    };

    for i in 0..n_spec_bins {
        let v_center = v_min + (i as f64 + 0.5) * dv;
        let lam_a = spec.lambda0_a * (1.0 + v_center / C_LIGHT_KMS);
        let c_e = emer_counts[i];
        let c_i = intr_counts[i];
        let in_primary_window = primary_wing_half_width
            .map(|hw| v_center.abs() < hw)
            .unwrap_or(true);
        if in_primary_window {
            if v_center < 0.0 {
                blue_flux_sum += c_e;
                if c_e > blue_peak_c {
                    blue_peak_c = c_e;
                    blue_peak_v = v_center;
                }
            } else {
                red_flux_sum += c_e;
                if c_e > red_peak_c {
                    red_peak_c = c_e;
                    red_peak_v = v_center;
                }
            }
        }
        spectrum.push(ThorSpectrumBin {
            velocity_kms: v_center,
            wavelength_a: lam_a,
            flux_normalized: (c_e as f64) / max_emer,
            flux_intrinsic_normalized: (c_i as f64) / max_intr,
            photon_count: c_e,
        });
    }

    let peak_separation_kms = (red_peak_v - blue_peak_v).abs();
    let blue_to_red_flux_ratio = if red_flux_sum > 0 {
        (blue_flux_sum as f64) / (red_flux_sum as f64)
    } else if blue_flux_sum > 0 {
        10.0
    } else {
        1.0
    };
    let total_br = (blue_flux_sum + red_flux_sum) as f64;
    let asymmetry_index = if total_br > 0.0 {
        ((red_flux_sum as f64) - (blue_flux_sum as f64)) / total_br
    } else {
        0.0
    };
    let doublet_ratio_blue_red = if spec.secondary.is_some() {
        Some(if red_doublet_count > 0 {
            (blue_doublet_count as f64) / (red_doublet_count as f64)
        } else {
            2.0
        })
    } else {
        None
    };

    // Projected radial surface brightness profile SB(r)
    let n_sb_bins = 24usize;
    let dr_sb = req.r_outer_kpc / (n_sb_bins as f64);
    let mut sb_counts = vec![0usize; n_sb_bins];
    let mut sb_scat_sums = vec![0u64; n_sb_bins];
    for o in &outcomes {
        if o.escaped {
            let b = ((o.r_proj_kpc / dr_sb).floor() as usize).min(n_sb_bins - 1);
            sb_counts[b] += 1;
            sb_scat_sums[b] += o.scatterings as u64;
        }
    }

    // Physical SB scaling in erg s^-1 cm^-2 arcsec^-2
    let l_line = 10f64.powf(req.log10_luminosity_erg_s);
    let l_per_photon = l_line / (n_launched.max(1) as f64);
    let dim_factor = (1.0 + req.redshift).powi(4);
    // For a face-on annulus of area dA_kpc2, flux per arcsec^2 = L_ann / (4 pi D_L^2 * dOmega_arcsec2)
    // Using D_L = D_A (1+z)^2 and dOmega_arcsec2 = dA_kpc2 / (D_A / ARCSEC_PER_RAD)^2:
    // SB = L_ann / (4 pi dA_cm2 * (1+z)^4) * (ARCSEC_PER_RAD)^(-2)
    let mut raw_sb = vec![0.0; n_sb_bins];
    for i in 0..n_sb_bins {
        let r0 = (i as f64) * dr_sb;
        let r1 = ((i + 1) as f64) * dr_sb;
        let area_kpc2 = PI * (r1 * r1 - r0 * r0);
        let area_cm2 = area_kpc2 * KPC_TO_CM * KPC_TO_CM;
        let sb_val = (sb_counts[i] as f64 * l_per_photon)
            / (4.0 * PI * area_cm2 * dim_factor * ARCSEC_PER_RAD * ARCSEC_PER_RAD);
        raw_sb[i] = sb_val;
    }
    let max_sb = raw_sb
        .iter()
        .copied()
        .fold(0.0_f64, f64::max)
        .max(1.0e-30);

    let mut sb_profile = Vec::with_capacity(n_sb_bins);
    for i in 0..n_sb_bins {
        let r_mid = (i as f64 + 0.5) * dr_sb;
        let sb_cgs = raw_sb[i];
        let log10_sb = if sb_cgs > 1.0e-30 {
            sb_cgs.log10()
        } else {
            -30.0
        };
        let mean_sc = if sb_counts[i] > 0 {
            (sb_scat_sums[i] as f64) / (sb_counts[i] as f64)
        } else {
            0.0
        };
        sb_profile.push(ThorSbBin {
            r_proj_kpc: r_mid,
            r_over_rvir: r_mid / req.r_outer_kpc,
            sb_cgs,
            log10_sb,
            sb_normalized: (sb_cgs / max_sb).clamp(0.0, 1.0),
            escaped_photons: sb_counts[i],
            mean_scatterings: mean_sc,
        });
    }

    // Exponential SB scale length fit (log-linear OLS over populated bins)
    let sb_scale_length_kpc = estimate_sb_scale_length(&sb_profile, req.r_outer_kpc);

    let f_esc = (n_escaped as f64) / (n_launched.max(1) as f64);
    let f_dust_absorbed = (n_dust as f64) / (n_launched.max(1) as f64);
    let f_truncated = (n_truncated as f64) / (n_launched.max(1) as f64);
    let f_direct_escape = (n_direct as f64) / (n_launched.max(1) as f64);

    let diagnostics = ThorDiagnostics {
        f_esc,
        f_dust_absorbed,
        f_truncated,
        f_direct_escape,
        photons_launched: n_launched,
        photons_escaped: n_escaped,
        photons_dust_absorbed: n_dust,
        photons_truncated: n_truncated,
        mean_scatterings,
        median_scatterings,
        max_scatterings: max_scat,
        total_skipped_core_events: total_skipped,
        core_skipping_speedup,
        blue_peak_v_kms: blue_peak_v,
        red_peak_v_kms: red_peak_v,
        peak_separation_kms,
        blue_to_red_flux_ratio,
        asymmetry_index,
        doublet_ratio_blue_red,
        tau_0_line_center,
        voigt_a,
        doppler_b_kms: b_doppler_kms,
        x_crit_used,
        sb_scale_length_kpc,
        mean_voronoi_cells_traversed,
        mean_voronoi_cell_radius_kpc: mesh.mean_cell_radius_kpc,
        runtime_ms: t0.elapsed().as_secs_f64() * 1000.0,
    };

    Ok(ThorToolkitResult {
        toolkit_id: "thor".to_string(),
        engine_used: "halosight-rust-thor-mcrt".to_string(),
        engine_mode: default_thor_engine_mode(),
        upstream_executed: false,
        upstream_note: None,
        preset_id: req.preset_id.clone(),
        line: req.line,
        line_display_name: req.line.display_name().to_string(),
        rest_wavelength_a: spec.lambda0_a,
        secondary_wavelength_a: spec.secondary.map(|s| s.0),
        request: req.clone(),
        diagnostics,
        spectrum,
        sb_profile,
        voronoi_radial_profile,
        presets: thor_presets(),
        run_thor_py: build_thor_python_script(req),
        bibtex: thor_bibtex(),
    })
}

fn estimate_sb_scale_length(bins: &[ThorSbBin], r_outer_kpc: f64) -> f64 {
    let pts: Vec<(f64, f64)> = bins
        .iter()
        .filter(|b| b.escaped_photons >= 3 && b.sb_cgs > 1.0e-30)
        .map(|b| (b.r_proj_kpc, b.sb_cgs.ln()))
        .collect();
    if pts.len() < 3 {
        return (0.25 * r_outer_kpc).max(1.0);
    }
    let n = pts.len() as f64;
    let sx: f64 = pts.iter().map(|(x, _)| *x).sum();
    let sy: f64 = pts.iter().map(|(_, y)| *y).sum();
    let sxx: f64 = pts.iter().map(|(x, _)| x * x).sum();
    let sxy: f64 = pts.iter().map(|(x, y)| x * y).sum();
    let denom = n * sxx - sx * sx;
    if denom.abs() < 1.0e-12 {
        return (0.25 * r_outer_kpc).max(1.0);
    }
    let slope = (n * sxy - sx * sy) / denom;
    if slope < -1.0e-4 {
        (-1.0 / slope).clamp(0.5, r_outer_kpc * 2.0)
    } else {
        (0.5 * r_outer_kpc).max(1.0)
    }
}

/// Generate a reproducible canonical Python / THOR configuration & analysis script.
pub fn build_thor_python_script(req: &ThorToolkitRequest) -> String {
    let x_crit_py = match req.x_crit_override {
        Some(xc) => format!("{xc:.3}"),
        None => "None".to_string(),
    };
    format!(
        r#"#!/usr/bin/env python3
"""Canonical THOR Voronoi MCRT configuration & post-processing script
Generated by HaloSight Dual-Engine THOR Toolkit (Byrohl & Nelson 2026).
Preset: {preset} | Line: {line}
"""
import json
import numpy as np

THOR_CONFIG = {{
    "preset_id": "{preset}",
    "line": "{line}",
    "log10_column_density_cm2": {log_n:.3},
    "temperature_k": {temp:.1},
    "v_turb_kms": {vturb:.2},
    "v_exp_kms": {vexp:.2},
    "velocity_profile": "{vprof}",
    "tau_dust": {tdust:.3},
    "dust_albedo": {albedo:.3},
    "r_inner_kpc": {rin:.2},
    "r_outer_kpc": {rout:.2},
    "density_slope": {alpha:.2},
    "intrinsic_fwhm_kms": {fwhm:.1},
    "redshift": {z:.3},
    "log10_luminosity_erg_s": {logl:.2},
    "n_voronoi_cells": {ncells},
    "n_photons": {nphot},
    "core_skipping": {cskip},
    "x_crit_override": {xcrit},
    "seed": {seed},
}}

if __name__ == "__main__":
    print("THOR MCRT configuration:")
    print(json.dumps(THOR_CONFIG, indent=2))
    # To execute via HaloSight's Dual-Engine API:
    # from cgs_client import CgsClient
    # res = CgsClient("http://127.0.0.1:8790").run_thor(THOR_CONFIG)
    # print("f_esc =", res["diagnostics"]["f_esc"])
"#,
        preset = req.preset_id,
        line = req.line.as_str(),
        log_n = req.log10_column_density_cm2,
        temp = req.temperature_k,
        vturb = req.v_turb_kms,
        vexp = req.v_exp_kms,
        vprof = req.velocity_profile.as_str(),
        tdust = req.tau_dust,
        albedo = req.dust_albedo,
        rin = req.r_inner_kpc,
        rout = req.r_outer_kpc,
        alpha = req.density_slope,
        fwhm = req.intrinsic_fwhm_kms,
        z = req.redshift,
        logl = req.log10_luminosity_erg_s,
        ncells = req.n_voronoi_cells,
        nphot = req.n_photons,
        cskip = if req.core_skipping { "True" } else { "False" },
        xcrit = x_crit_py,
        seed = req.seed,
    )
}

/// BibTeX citations for THOR and resonant-line MCRT methodology.
pub fn thor_bibtex() -> String {
    r#"@ARTICLE{Byrohl2026,
  author = {{Byrohl}, Chris and {Nelson}, Dylan},
  title = "{THOR: A GPU-accelerated and MPI-parallel radiative transfer code}",
  journal = {\aap},
  year = 2026,
  doi = {10.1051/0004-6361/202556517},
  eprint = {2507.11603}
}
@ARTICLE{Byrohl2021LyaHaloes,
  author = {{Byrohl}, Chris and {Nelson}, Dylan and {Behrens}, Christoph and {Kostyuk}, Ivan and {Glatzle}, Martin and {Pillepich}, Annalisa and {Hernquist}, Lars and {Marinacci}, Federico and {Vogelsberger}, Mark},
  title = "{The physical origins and dominant emission mechanisms of Lyman alpha haloes: results from the TNG50 simulation in comparison to MUSE observations}",
  journal = {\mnras},
  year = 2021,
  volume = {506},
  pages = {5129-5152},
  doi = {10.1093/mnras/stab1958}
}
@ARTICLE{Ahn2002CoreSkipping,
  author = {{Ahn}, Sang-Hyeon and {Lee}, Hee-Won and {Lee}, Hyung Mok},
  title = "{Lyman Alpha Line Formation in Starbursting Galaxies. II. Extremely Thick, Dustless, and Static H I Media}",
  journal = {\apj},
  year = 2002,
  volume = {567},
  pages = {922-930},
  doi = {10.1086/338497}
}"#
    .to_string()
}

/// Cached, bounded-timeout local bridge probe for native THOR / Python MCRT environment.
/// Never leaks raw host filesystem paths in the returned JSON payload.
pub fn detect_local_thor_bridge() -> ThorBridgeStatus {
    detect_local_thor_bridge_with_options(None, false)
}

/// Env-keyed local bridge probe with optional explicit Python executable and `?refresh` bypass.
pub fn detect_local_thor_bridge_with_options(
    python_exe: Option<&str>,
    force_refresh: bool,
) -> ThorBridgeStatus {
    let thor_exe = std::env::var("THOR_EXE")
        .ok()
        .map(|s| s.trim().to_string())
        .filter(|s| !s.is_empty());
    let resolved_py = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToString::to_string)
        .or_else(|| {
            std::env::var("CGS_PYTHON")
                .ok()
                .map(|s| s.trim().to_string())
                .filter(|s| !s.is_empty())
        });
    let key = ThorBridgeCacheKey {
        thor_exe: thor_exe.clone(),
        python_exe: resolved_py.clone(),
        path_env: std::env::var("PATH").ok(),
    };

    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if !force_refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, ref cached_key, ref cached)) = *guard {
                if *cached_key == key && ts.elapsed() < BRIDGE_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }

    let status = probe_local_thor_bridge_uncached(thor_exe.as_deref(), resolved_py.as_deref());
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), key, status.clone()));
    }
    status
}

fn probe_local_thor_bridge_uncached(
    thor_exe: Option<&str>,
    python_exe: Option<&str>,
) -> ThorBridgeStatus {
    // 1. Check optional THOR binary via THOR_EXE or PATH without requiring `--version` exit 0
    let path_os = std::env::var_os("PATH");
    let thor_bin_available = crate::subprocess_probe::probe_external_binary_with_env(
        thor_exe,
        path_os.as_deref(),
        &["thor", "THOR", "thor.exe", "THOR.exe"],
    )
    .is_some();

    // 2. Check optional Python `thor` / `h5py` / `numpy` / `mpi4py` bridge
    let probe_script = "import importlib.util, json; \
        mods = ['thor', 'h5py', 'numpy', 'mpi4py']; \
        found = [m for m in mods if importlib.util.find_spec(m) is not None]; \
        print(json.dumps(found))";

    let mut py_candidates: Vec<String> = Vec::new();
    if let Some(py) = python_exe {
        py_candidates.push(py.to_string());
    }
    for fallback in ["python3", "python"] {
        if !py_candidates.iter().any(|p| p == fallback) {
            py_candidates.push(fallback.to_string());
        }
    }

    let mut python_packages: Vec<String> = Vec::new();
    for py in &py_candidates {
        let mut cmd = Command::new(py);
        cmd.args(["-c", probe_script]);
        if let Ok(out) = run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            DEFAULT_PROBE_MAX_STDOUT_BYTES,
            DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if out.status.success() {
                let stdout_str = String::from_utf8_lossy(&out.stdout);
                if let Ok(parsed) = serde_json::from_str::<Vec<String>>(stdout_str.trim()) {
                    python_packages = parsed;
                    break;
                }
            }
        }
    }

    let python_bridge_available = python_packages.iter().any(|p| p == "thor");
    let probe_note = if thor_bin_available || python_bridge_available {
        "Native Rust THOR Voronoi MCRT engine active; local THOR installation detected."
            .to_string()
    } else {
        "Native Rust THOR Voronoi MCRT engine active (Analytical Preview); build optional C++/CUDA/MPI THOR from source for full GPU/MPI runs."
            .to_string()
    };

    ThorBridgeStatus {
        toolkit_id: "thor".to_string(),
        native_available: true,
        native_engine: "halosight-rust-thor-mcrt".to_string(),
        thor_binary_available: thor_bin_available,
        python_bridge_available,
        python_packages,
        install_command: "git clone https://github.com/cbyrohl/thor && pip install numpy h5py"
            .to_string(),
        probe_note,
    }
}

/// Generate a sanitized `thor_params.ini` configuration file for local THOR CLI execution.
pub fn build_thor_params_ini(req: &ThorToolkitRequest) -> String {
    let x_crit_str = match req.x_crit_override {
        Some(xc) => format!("{xc:.4}"),
        None => "auto".to_string(),
    };
    format!(
        "# Generated by HaloSight Dual-Engine THOR Studio (Byrohl & Nelson 2026)\n\
         [THOR]\n\
         preset_id = {preset}\n\
         line = {line}\n\
         log10_column_density_cm2 = {log_n:.4}\n\
         temperature_k = {temp:.2}\n\
         v_turb_kms = {vturb:.3}\n\
         v_exp_kms = {vexp:.3}\n\
         velocity_profile = {vprof}\n\
         tau_dust = {tdust:.4}\n\
         dust_albedo = {albedo:.4}\n\
         r_inner_kpc = {rin:.3}\n\
         r_outer_kpc = {rout:.3}\n\
         density_slope = {alpha:.3}\n\
         intrinsic_fwhm_kms = {fwhm:.2}\n\
         redshift = {z:.4}\n\
         log10_luminosity_erg_s = {logl:.3}\n\
         n_voronoi_cells = {ncells}\n\
         n_photons = {nphot}\n\
         core_skipping = {cskip}\n\
         x_crit = {xcrit}\n\
         seed = {seed}\n\
         output_spectrum = thor_spectrum.dat\n",
        preset = req.preset_id,
        line = req.line.as_str(),
        log_n = req.log10_column_density_cm2,
        temp = req.temperature_k,
        vturb = req.v_turb_kms,
        vexp = req.v_exp_kms,
        vprof = req.velocity_profile.as_str(),
        tdust = req.tau_dust,
        albedo = req.dust_albedo,
        rin = req.r_inner_kpc,
        rout = req.r_outer_kpc,
        alpha = req.density_slope,
        fwhm = req.intrinsic_fwhm_kms,
        z = req.redshift,
        logl = req.log10_luminosity_erg_s,
        ncells = req.n_voronoi_cells,
        nphot = req.n_photons,
        cskip = if req.core_skipping { 1 } else { 0 },
        xcrit = x_crit_str,
        seed = req.seed,
    )
}

/// Parse upstream THOR emergent spectrum table (`velocity_kms  flux`) and optional
/// `# f_esc = <value>` metadata header.
fn parse_upstream_thor_spectrum(text: &str) -> (Vec<(f64, f64)>, Option<f64>) {
    let mut pts = Vec::new();
    let mut f_esc_opt: Option<f64> = None;

    for raw in text.lines() {
        let ln = raw.trim();
        if ln.is_empty() {
            continue;
        }
        if ln.starts_with('#') || ln.starts_with('!') {
            let lowered = ln.to_ascii_lowercase();
            if let Some(idx) = lowered.find("f_esc") {
                if let Some(after) = ln[idx..].split('=').nth(1) {
                    if let Some(tok) = after.split_whitespace().next() {
                        if let Ok(v) = tok.trim_end_matches(',').parse::<f64>() {
                            if v.is_finite() && (0.0..=1.0).contains(&v) {
                                f_esc_opt = Some(v);
                            }
                        }
                    }
                }
            }
            continue;
        }
        let cleaned = ln.replace(',', " ");
        let mut parts = cleaned.split_whitespace();
        if let (Some(vs), Some(fs)) = (parts.next(), parts.next()) {
            if let (Ok(v), Ok(f)) = (vs.parse::<f64>(), fs.parse::<f64>()) {
                if v.is_finite() && f.is_finite() {
                    pts.push((v, f.max(0.0)));
                }
            }
        }
    }
    pts.sort_by(|a, b| a.0.total_cmp(&b.0));
    (pts, f_esc_opt)
}

/// Run the THOR Voronoi MCRT toolkit, optionally invoking a local `thor` binary in an
/// isolated temporary directory with bounded timeout and memory-capped stdout/stderr capture.
///
/// Falls back cleanly to `"Analytical Preview"` whenever no local binary is installed or
/// execution fails, times out, or produces no parseable spectrum output.
pub fn run_thor_toolkit_with_mode(
    req: &ThorToolkitRequest,
    allow_upstream: bool,
) -> Result<ThorToolkitResult, String> {
    run_thor_toolkit_with_timeout(req, allow_upstream, THOR_UPSTREAM_TIMEOUT)
}

/// Timeout-parameterized variant of [`run_thor_toolkit_with_mode`] for deterministic testing.
pub fn run_thor_toolkit_with_timeout(
    req: &ThorToolkitRequest,
    allow_upstream: bool,
    timeout: Duration,
) -> Result<ThorToolkitResult, String> {
    let mut res = run_thor_toolkit(req)?;
    if !allow_upstream && !req.prefer_upstream {
        return Ok(res);
    }

    let Some(bin_path) =
        probe_external_binary(Some("THOR_EXE"), &["thor", "THOR", "thor.exe", "THOR.exe"])
    else {
        res.upstream_note = Some(
            "No local THOR binary detected on THOR_EXE or PATH; showing Analytical Preview."
                .to_string(),
        );
        return Ok(res);
    };

    let bin_label = path_free_binary_label(&bin_path, "thor");
    let tmp_dir = match IsolatedTempDir::new("thor-upstream") {
        Ok(dir) => dir,
        Err(e) => {
            res.upstream_note = Some(format!(
                "Could not create temp workspace for local {bin_label} ({e}); showing Analytical Preview."
            ));
            return Ok(res);
        }
    };

    let ini_content = build_thor_params_ini(req);
    let ini_path = tmp_dir.path().join("thor_params.ini");
    if let Err(e) = std::fs::write(&ini_path, &ini_content) {
        res.upstream_note = Some(format!(
            "Could not write thor_params.ini ({e}); showing Analytical Preview."
        ));
        return Ok(res);
    }

    let mut cmd = Command::new(&bin_path);
    cmd.arg("thor_params.ini").current_dir(tmp_dir.path());
    let output = match run_bounded_command_timeout(
        &mut cmd,
        timeout,
        DEFAULT_PROBE_MAX_STDOUT_BYTES,
        DEFAULT_PROBE_MAX_STDERR_BYTES,
    ) {
        Ok(out) => out,
        Err(BoundedProbeError::Timeout) => {
            res.upstream_note = Some(format!(
                "Local {bin_label} run timed out after {} s; showing Analytical Preview.",
                timeout.as_secs().max(1)
            ));
            return Ok(res);
        }
        Err(BoundedProbeError::Spawn(e)) | Err(BoundedProbeError::Io(e)) => {
            res.upstream_note = Some(format!(
                "Failed to execute local {bin_label} binary ({e}); showing Analytical Preview."
            ));
            return Ok(res);
        }
    };

    if !output.status.success() {
        let code = output
            .status
            .code()
            .map(|c| c.to_string())
            .unwrap_or_else(|| "signal".to_string());
        let detail = sanitized_stderr_snippet(&output.stderr, 160)
            .map(|s| format!(" ({s})"))
            .unwrap_or_default();
        res.upstream_note = Some(format!(
            "Local {bin_label} exited with status {code}{detail}; showing Analytical Preview."
        ));
        return Ok(res);
    }

    let mut pts: Vec<(f64, f64)> = Vec::new();
    let mut f_esc_opt: Option<f64> = None;
    for fname in ["thor_spectrum.dat", "thor_output.dat"] {
        if let Some(txt) =
            read_confined_text_file(tmp_dir.path(), fname, DEFAULT_CONFINED_OUTPUT_MAX_BYTES)
        {
            let (parsed, fe) = parse_upstream_thor_spectrum(&txt);
            if parsed.len() >= 5 {
                pts = parsed;
                f_esc_opt = fe;
                break;
            }
        }
    }
    if pts.len() < 5 {
        if let Ok(stdout_str) = std::str::from_utf8(&output.stdout) {
            let (parsed, fe) = parse_upstream_thor_spectrum(stdout_str);
            if parsed.len() >= 5 {
                pts = parsed;
                f_esc_opt = fe;
            }
        }
    }

    let peak_up = pts.iter().map(|(_, f)| *f).fold(0.0_f64, f64::max);
    if pts.len() >= 5 && peak_up > 0.0 {
        for sp in &mut res.spectrum {
            let v = sp.velocity_kms;
            let val = if v <= pts[0].0 || v >= pts[pts.len() - 1].0 {
                0.0
            } else {
                let pos = pts.partition_point(|(pv, _)| *pv < v);
                let (v0, f0) = pts[pos - 1];
                let (v1, f1) = pts[pos];
                let frac = if (v1 - v0).abs() > 1.0e-12 {
                    (v - v0) / (v1 - v0)
                } else {
                    0.0
                };
                (f0 + frac * (f1 - f0)) / peak_up
            };
            sp.flux_normalized = val.clamp(0.0, 1.0);
        }
        let mut blue_peak_v = 0.0_f64;
        let mut blue_peak_f = -1.0_f64;
        let mut red_peak_v = 0.0_f64;
        let mut red_peak_f = -1.0_f64;
        let mut blue_sum = 0.0_f64;
        let mut red_sum = 0.0_f64;
        for sp in &res.spectrum {
            if sp.velocity_kms < 0.0 {
                blue_sum += sp.flux_normalized;
                if sp.flux_normalized > blue_peak_f {
                    blue_peak_f = sp.flux_normalized;
                    blue_peak_v = sp.velocity_kms;
                }
            } else {
                red_sum += sp.flux_normalized;
                if sp.flux_normalized > red_peak_f {
                    red_peak_f = sp.flux_normalized;
                    red_peak_v = sp.velocity_kms;
                }
            }
        }
        res.diagnostics.blue_peak_v_kms = blue_peak_v;
        res.diagnostics.red_peak_v_kms = red_peak_v;
        res.diagnostics.peak_separation_kms = (red_peak_v - blue_peak_v).abs();
        res.diagnostics.blue_to_red_flux_ratio = if red_sum > 1.0e-12 {
            blue_sum / red_sum
        } else {
            0.0
        };
        let total_sum = blue_sum + red_sum;
        res.diagnostics.asymmetry_index = if total_sum > 1.0e-12 {
            (red_sum - blue_sum) / total_sum
        } else {
            0.0
        };
        if let Some(f_esc) = f_esc_opt {
            res.diagnostics.f_esc = f_esc;
            res.diagnostics.f_dust_absorbed = (1.0 - f_esc - res.diagnostics.f_truncated).max(0.0);
        }
        res.engine_used = format!("upstream_{bin_label}");
        res.engine_mode = format!("Real Upstream ({bin_label})");
        res.upstream_executed = true;
        res.upstream_note = Some(format!(
            "Executed local {bin_label} binary on thor_params.ini and parsed {} spectrum bins.",
            pts.len()
        ));
    } else {
        res.upstream_note = Some(format!(
            "Local {bin_label} exited 0 without parseable confined spectrum output; showing Analytical Preview."
        ));
    }

    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn thor_default_outflow_produces_red_dominated_double_peak_and_finite_sb() {
        let req = ThorToolkitRequest {
            n_photons: 1_200,
            n_voronoi_cells: 128,
            ..Default::default()
        };
        let res = run_thor_toolkit(&req).expect("default THOR run should succeed");
        assert_eq!(res.toolkit_id, "thor");
        assert!(res.diagnostics.f_esc > 0.0 && res.diagnostics.f_esc <= 1.0);
        assert!(
            (res.diagnostics.f_esc
                + res.diagnostics.f_dust_absorbed
                + res.diagnostics.f_truncated
                - 1.0)
                .abs()
                < 1.0e-6,
            "f_esc + f_dust_absorbed + f_truncated must sum to 1"
        );
        assert!(
            res.diagnostics.asymmetry_index > 0.05,
            "expanding outflow should be red-peak dominated, got asymmetry={}",
            res.diagnostics.asymmetry_index
        );
        assert!(res.diagnostics.peak_separation_kms > 50.0);
        assert!(res.diagnostics.core_skipping_speedup >= 1.0);
        assert_eq!(res.spectrum.len(), 120);
        assert_eq!(res.sb_profile.len(), 24);
        assert!(res
            .sb_profile
            .iter()
            .all(|b| b.sb_cgs.is_finite() && b.log10_sb.is_finite()));
    }

    #[test]
    fn thor_infalling_halo_shifts_to_blue_dominated_spectrum() {
        let req = ThorToolkitRequest {
            preset_id: "lya_infalling_halo".to_string(),
            v_exp_kms: -180.0,
            tau_dust: 0.1,
            n_photons: 1_200,
            n_voronoi_cells: 128,
            seed: 99,
            ..Default::default()
        };
        let res = run_thor_toolkit(&req).expect("infalling halo should succeed");
        assert!(
            res.diagnostics.asymmetry_index < -0.05,
            "infalling halo should be blue-peak dominated, got asymmetry={}",
            res.diagnostics.asymmetry_index
        );
    }

    #[test]
    fn thor_mgii_and_civ_doublets_produce_valid_doublet_ratios() {
        for (line, log_n) in [(ThorResonantLine::Mgii, 14.0), (ThorResonantLine::Civ, 14.3)] {
            let req = ThorToolkitRequest {
                preset_id: format!("test_{}", line.as_str()),
                line,
                log10_column_density_cm2: log_n,
                n_photons: 800,
                n_voronoi_cells: 96,
                ..Default::default()
            };
            let res = run_thor_toolkit(&req).expect("doublet run should succeed");
            assert!(res.secondary_wavelength_a.is_some());
            let dr = res.diagnostics.doublet_ratio_blue_red.expect("doublet ratio");
            assert!(dr.is_finite() && dr > 0.1 && dr < 10.0);
        }
    }

    #[test]
    fn thor_seeded_determinism_is_exact() {
        let req = ThorToolkitRequest {
            n_photons: 400,
            n_voronoi_cells: 64,
            seed: 1337,
            ..Default::default()
        };
        let a = run_thor_toolkit(&req).unwrap();
        let b = run_thor_toolkit(&req).unwrap();
        assert_eq!(a.diagnostics.photons_escaped, b.diagnostics.photons_escaped);
        assert_eq!(a.diagnostics.f_esc.to_bits(), b.diagnostics.f_esc.to_bits());
        assert_eq!(
            a.diagnostics.total_skipped_core_events,
            b.diagnostics.total_skipped_core_events
        );
        for (sa, sb) in a.spectrum.iter().zip(b.spectrum.iter()) {
            assert_eq!(sa.photon_count, sb.photon_count);
        }
    }

    #[test]
    fn thor_validation_rejects_nan_inf_and_invalid_bounds() {
        let bad_nan = ThorToolkitRequest {
            v_exp_kms: f64::NAN,
            ..Default::default()
        };
        assert!(run_thor_toolkit(&bad_nan).is_err());

        let bad_inf = ThorToolkitRequest {
            tau_dust: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_thor_toolkit(&bad_inf).is_err());

        let bad_radii = ThorToolkitRequest {
            r_inner_kpc: 50.0,
            r_outer_kpc: 40.0,
            ..Default::default()
        };
        assert!(run_thor_toolkit(&bad_radii).is_err());

        let bad_preset = ThorToolkitRequest {
            preset_id: "bad\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_thor_toolkit(&bad_preset).is_err());

        let bad_photons = ThorToolkitRequest {
            n_photons: 5,
            ..Default::default()
        };
        assert!(run_thor_toolkit(&bad_photons).is_err());
    }

    #[test]
    fn thor_dust_reduces_escape_fraction() {
        let low_dust = run_thor_toolkit(&ThorToolkitRequest {
            tau_dust: 0.0,
            n_photons: 800,
            n_voronoi_cells: 96,
            seed: 42,
            ..Default::default()
        })
        .unwrap();
        let high_dust = run_thor_toolkit(&ThorToolkitRequest {
            tau_dust: 3.0,
            n_photons: 800,
            n_voronoi_cells: 96,
            seed: 42,
            ..Default::default()
        })
        .unwrap();
        assert!((low_dust.diagnostics.f_esc + low_dust.diagnostics.f_truncated - 1.0).abs() < 1.0e-6);
        assert!(low_dust.diagnostics.f_esc > 0.9);
        assert!(high_dust.diagnostics.f_esc < low_dust.diagnostics.f_esc);
    }

    #[test]
    fn thor_capped_packets_are_marked_truncated_not_escaped() {
        // Extremely optically thick static halo with core-skipping disabled forces
        // packets to hit the scattering/step cap; they must be reported as truncated
        // rather than falsely inflating f_esc, spectrum, or SB(r).
        let req = ThorToolkitRequest {
            preset_id: "lya_static_neufeld".to_string(),
            line: ThorResonantLine::Lya,
            log10_column_density_cm2: 22.0,
            v_exp_kms: 0.0,
            tau_dust: 0.0,
            core_skipping: false,
            n_voronoi_cells: 64,
            n_photons: 200,
            seed: 42,
            ..Default::default()
        };
        let res = run_thor_toolkit(&req).expect("optically thick run should succeed");
        let d = &res.diagnostics;
        assert!(
            d.photons_truncated > 0,
            "expected truncated packets when core skipping is disabled at logN=22"
        );
        assert_eq!(
            d.photons_escaped + d.photons_dust_absorbed + d.photons_truncated,
            d.photons_launched
        );
        assert!(
            (d.f_esc + d.f_dust_absorbed + d.f_truncated - 1.0).abs() < 1.0e-6,
            "outcome fractions must conserve total photon count"
        );
        let sb_escaped_sum: usize = res.sb_profile.iter().map(|b| b.escaped_photons).sum();
        assert_eq!(
            sb_escaped_sum, d.photons_escaped,
            "SB profile must only include truly escaped photons, not truncated packets"
        );
    }

    #[test]
    fn thor_resolve_request_expands_curated_preset_before_overrides() {
        let raw = serde_json::json!({ "preset_id": "civ_highz_cgm" });
        let resolved = resolve_thor_request_json(&raw).expect("preset should resolve");
        assert_eq!(resolved.preset_id, "civ_highz_cgm");
        assert_eq!(resolved.line, ThorResonantLine::Civ);
        assert!((resolved.log10_column_density_cm2 - 14.5).abs() < 1.0e-9);
        assert!((resolved.v_exp_kms - 120.0).abs() < 1.0e-9);
        assert_eq!(resolved.velocity_profile, ThorVelocityProfile::LinearHubble);

        let raw_override = serde_json::json!({
            "preset_id": "civ_highz_cgm",
            "v_exp_kms": 240.0
        });
        let overridden =
            resolve_thor_request_json(&raw_override).expect("preset with override should resolve");
        assert_eq!(overridden.line, ThorResonantLine::Civ);
        assert!((overridden.log10_column_density_cm2 - 14.5).abs() < 1.0e-9);
        assert!((overridden.v_exp_kms - 240.0).abs() < 1.0e-9);
    }

    #[test]
    fn thor_python_script_uses_api_line_field() {
        let req = thor_presets()
            .into_iter()
            .find(|p| p.id == "civ_highz_cgm")
            .unwrap()
            .request;
        let py = build_thor_python_script(&req);
        assert!(py.contains("\"line\": \"civ\""));
        assert!(!py.contains("\"resonant_line\""));
    }

    #[test]
    fn perf_b19_locate_cell_hint_matches_bruteforce_exactly() {
        let req = ThorToolkitRequest {
            n_voronoi_cells: 1024,
            ..Default::default()
        };
        let mesh = VoronoiHaloMesh::build(&req);
        let mut rng = SplitMix64::new(0xCAFE_BABE_1234_5678);
        let mut prev_cell: Option<usize> = None;
        for step in 0..1000 {
            let dir = rng.next_unit_vec();
            let r = req.r_inner_kpc + rng.next_f64_open() * (req.r_outer_kpc - req.r_inner_kpc);
            let pos = [r * dir[0], r * dir[1], r * dir[2]];
            let exact = mesh.locate_cell_bruteforce(pos, r);
            let fast_no_hint = mesh.locate_cell_hint(pos, r, None);
            let fast_with_hint = mesh.locate_cell_hint(pos, r, prev_cell);
            assert_eq!(fast_no_hint, exact, "no-hint mismatch at step {step}");
            assert_eq!(fast_with_hint, exact, "with-hint mismatch at step {step}");
            // Also test small perturbation inside the same cell to exercise O(1) fast path
            let eps = 0.01 * mesh.cells[exact].cell_radius_kpc;
            let pos_near = [pos[0] + eps, pos[1] - eps, pos[2] + 0.5 * eps];
            let r_near = (pos_near[0] * pos_near[0]
                + pos_near[1] * pos_near[1]
                + pos_near[2] * pos_near[2])
            .sqrt();
            assert_eq!(
                mesh.locate_cell_hint(pos_near, r_near, Some(exact)),
                mesh.locate_cell_bruteforce(pos_near, r_near)
            );
            prev_cell = Some(exact);
        }
    }

    #[test]
    fn wave79e_voigt_h_matches_lorentzian_damping_wing_asymptote() {
        // Tasitsiomi (2006, ApJ 645, 792, Appendix A): H(a, x) -> a / (sqrt(pi) * x^2) for |x| >> 1
        let a = 4.7e-4;
        assert!(
            (voigt_h(a, 0.0) - 1.0).abs() < 1.0e-3,
            "H(a, 0) should be ~1.0"
        );
        for &x in &[15.0_f64, 30.0, -25.0] {
            let h = voigt_h(a, x);
            let asymp = a / (PI.sqrt() * x * x);
            let rel_err = (h - asymp).abs() / asymp;
            assert!(
                rel_err < 0.03,
                "Voigt wing H({a}, {x})={h:.6e} should match a/(sqrt(pi)*x^2)={asymp:.6e} within 3%, rel_err={rel_err:.4}"
            );
        }
    }

    #[test]
    fn wave79e_zheng_miralda_escude_sampler_core_symmetry_and_wing_drift() {
        // Zheng & Miralda-Escude (2002):
        // - At x = 0 (core): <u_par> = 0 with 50% negative samples
        // - In the wings (|x| >> 1): <u_par> -> 1 / x with exact odd symmetry
        let a = 4.7e-4;
        let n = 20_000usize;
        let mut rng = SplitMix64::new(0xDEAD_BEEF_CAFE_790E);

        // 1. Core x = 0.0
        let mut sum_core = 0.0;
        let mut neg_count = 0usize;
        for _ in 0..n {
            let (u, _) = sample_u_parallel(&mut rng, 0.0, a, 0.0);
            sum_core += u;
            if u < 0.0 {
                neg_count += 1;
            }
        }
        let mean_core = sum_core / (n as f64);
        let neg_frac = (neg_count as f64) / (n as f64);
        assert!(
            mean_core.abs() < 0.03,
            "core mean <u_par>(x=0) must be ~0, got {mean_core:.4}"
        );
        assert!(
            (neg_frac - 0.5).abs() < 0.03,
            "core negative fraction at x=0 must be ~0.5, got {neg_frac:.4}"
        );

        // 2. Blue wing x = +5.0 -> analytical <u_par> ~ 1/5 = +0.20
        let mut sum_blue = 0.0;
        for _ in 0..n {
            let (u, _) = sample_u_parallel(&mut rng, 5.0, a, 0.0);
            sum_blue += u;
        }
        let mean_blue = sum_blue / (n as f64);
        assert!(
            (mean_blue - 0.20).abs() < 0.05,
            "blue wing <u_par>(x=+5) should match 1/x = 0.20, got {mean_blue:.4}"
        );

        // 3. Red wing x = -5.0 -> analytical <u_par> ~ -1/5 = -0.20
        let mut sum_red = 0.0;
        for _ in 0..n {
            let (u, _) = sample_u_parallel(&mut rng, -5.0, a, 0.0);
            sum_red += u;
        }
        let mean_red = sum_red / (n as f64);
        assert!(
            (mean_red + 0.20).abs() < 0.05,
            "red wing <u_par>(x=-5) should match -1/|x| = -0.20, got {mean_red:.4}"
        );
    }

    #[test]
    fn wave105e_batch54_thor_voigt_radial_summary_and_median_golden_parity() {
        // 1. Verify hoisted FRAC_1_SQRT_PI voigt_h matches unhoisted Tasitsiomi formula <= 1e-12
        for &a in &[1e-5, 4.7e-4, 2.5e-2] {
            for &x in &[-20.0, -3.5, -0.4, 0.0, 0.85, 1.5, 8.0, 25.0] {
                let fast = voigt_h(a, x);
                let x2 = x * x;
                let core = (-x2).exp();
                let z = (x2 - 0.855) / (x2 + 3.42);
                let q = if z <= 0.0 {
                    0.0
                } else {
                    z * (1.0 + 21.0 / x2)
                        * (a / (PI * (x2 + 1.0)))
                        * (0.1117 + z * (4.421 + z * (-9.207 + 5.674 * z)))
                };
                let ref_h = (PI.sqrt() * q + core).max(0.0);
                let rel = (fast - ref_h).abs() / ref_h.abs().max(1e-30);
                assert!(rel <= 1e-12, "voigt_h mismatch a={a} x={x}: {fast} vs {ref_h} (rel={rel:.3e})");
            }
        }

        // 2. Verify fused single-pass radial_summary matches 4-pass reference <= 1e-12
        let req = ThorToolkitRequest {
            n_voronoi_cells: 160,
            n_photons: 256,
            ..Default::default()
        };
        let mesh = VoronoiHaloMesh::build(&req);
        let sigma0 = 5.9e-14;
        let summary = mesh.radial_summary(sigma0);
        assert_eq!(summary.len(), mesh.n_shells);
        for (s, bin) in summary.iter().enumerate() {
            let slice = &mesh.cells[mesh.shell_offsets[s]..mesh.shell_offsets[s + 1]];
            let n = slice.len() as f64;
            let ref_r = slice.iter().map(|c| c.r_kpc).sum::<f64>() / n;
            let ref_rad = slice.iter().map(|c| c.cell_radius_kpc).sum::<f64>() / n;
            let ref_n = slice.iter().map(|c| c.n_ion_cm3).sum::<f64>() / n;
            let ref_v = slice.iter().map(|c| c.v_rad_kms).sum::<f64>() / n;
            assert!((bin.r_kpc - ref_r).abs() <= 1e-12 * ref_r.abs().max(1e-12));
            assert!((bin.mean_cell_radius_kpc - ref_rad).abs() <= 1e-12 * ref_rad.abs().max(1e-12));
            assert!((bin.n_ion_cm3 - ref_n).abs() <= 1e-12 * ref_n.abs().max(1e-30));
            assert!((bin.v_rad_kms - ref_v).abs() <= 1e-12 * ref_v.abs().max(1e-12));
        }

        // 3. Verify O(N) select_nth_unstable median matches full sort for both odd and even lengths
        for vals in [vec![9usize, 1, 7, 3, 5], vec![12, 4, 8, 2, 10, 6]] {
            let mut sorted = vals.clone();
            sorted.sort_unstable();
            let mid = sorted.len() / 2;
            let ref_med = if sorted.len().is_multiple_of(2) {
                0.5 * (sorted[mid - 1] + sorted[mid]) as f64
            } else {
                sorted[mid] as f64
            };
            let mut sel = vals;
            let len = sel.len();
            let (left, mid_v, _) = sel.select_nth_unstable(mid);
            let upper = *mid_v;
            let fast_med = if len.is_multiple_of(2) {
                0.5 * (left.iter().copied().max().unwrap_or(upper) + upper) as f64
            } else {
                upper as f64
            };
            assert!((fast_med - ref_med).abs() <= 1e-12);
        }

        // 4. Verify end-to-end THOR run succeeds cleanly with hoisted trace_photon_packet invariants
        let res = run_thor_toolkit(&req).expect("thor run");
        assert!(res.diagnostics.f_esc.is_finite());
        assert!(res.diagnostics.median_scatterings.is_finite());
    }

    #[test]
    fn r27_static_doublets_stay_symmetric_without_secondary_contamination() {
        for (line, log_n, half_sep) in [
            (ThorResonantLine::Mgii, 14.0, 384.9),
            (ThorResonantLine::Civ, 14.2, 249.6),
        ] {
            let req = ThorToolkitRequest {
                preset_id: format!("static_{}", line.as_str()),
                line,
                log10_column_density_cm2: log_n,
                v_exp_kms: 0.0,
                tau_dust: 0.0,
                n_photons: 1_500,
                n_voronoi_cells: 96,
                seed: 2026,
                ..Default::default()
            };
            let res = run_thor_toolkit(&req).expect("static doublet run");
            assert!(
                res.diagnostics.asymmetry_index.abs() < 0.25,
                "static {} primary wing should be symmetric, got asymmetry={}",
                line.as_str(),
                res.diagnostics.asymmetry_index
            );
            assert!(
                res.diagnostics.red_peak_v_kms < half_sep,
                "static {} red_peak_v_kms={} must lie within primary window < {}",
                line.as_str(),
                res.diagnostics.red_peak_v_kms,
                half_sep
            );
            assert!(
                res.diagnostics.blue_peak_v_kms > -half_sep,
                "static {} blue_peak_v_kms={} must lie within primary window > -{}",
                line.as_str(),
                res.diagnostics.blue_peak_v_kms,
                half_sep
            );
        }
    }

    #[test]
    fn r27_high_outflow_doublet_ratio_remains_physical() {
        let req = ThorToolkitRequest {
            preset_id: "mgii_fast_wind".to_string(),
            line: ThorResonantLine::Mgii,
            log10_column_density_cm2: 14.0,
            v_exp_kms: 650.0,
            tau_dust: 0.05,
            n_photons: 1_200,
            n_voronoi_cells: 96,
            seed: 2796,
            ..Default::default()
        };
        let res = run_thor_toolkit(&req).expect("high outflow Mg II run");
        let dr = res
            .diagnostics
            .doublet_ratio_blue_red
            .expect("Mg II doublet ratio");
        assert!(
            dr > 1.0 && dr < 3.5,
            "high-outflow Mg II doublet ratio must stay physical near ~2.0, got {dr}"
        );
    }

    #[test]
    fn r27_sb_log10_is_monotonic_with_empty_bins_clamped_to_minus_30() {
        let req = ThorToolkitRequest {
            n_photons: 200,
            n_voronoi_cells: 64,
            seed: 42,
            ..Default::default()
        };
        let res = run_thor_toolkit(&req).expect("sb monotonicity run");
        for bin in &res.sb_profile {
            if bin.sb_cgs <= 1.0e-30 {
                assert!(
                    (bin.log10_sb - (-30.0)).abs() < 1.0e-12,
                    "empty SB bin must clamp to -30.0, got {}",
                    bin.log10_sb
                );
            } else {
                assert!(
                    bin.log10_sb > -30.0,
                    "populated SB bin must exceed -30.0, got {}",
                    bin.log10_sb
                );
            }
        }
    }

    #[test]
    fn r27_velocity_profiles_xcrit_override_and_all_validation_bounds() {
        for (vp, x_override) in [
            (ThorVelocityProfile::LinearHubble, Some(2.5)),
            (ThorVelocityProfile::BetaWind, Some(4.0)),
        ] {
            let req = ThorToolkitRequest {
                velocity_profile: vp,
                x_crit_override: x_override,
                n_photons: 250,
                n_voronoi_cells: 64,
                seed: 77,
                ..Default::default()
            };
            let res = run_thor_toolkit(&req).expect("velocity profile run");
            assert!((res.diagnostics.x_crit_used - x_override.unwrap()).abs() < 1.0e-9);
        }

        let invalid_cases: Vec<ThorToolkitRequest> = vec![
            ThorToolkitRequest { log10_column_density_cm2: 9.5, ..Default::default() },
            ThorToolkitRequest { log10_column_density_cm2: 23.0, ..Default::default() },
            ThorToolkitRequest { temperature_k: 50.0, ..Default::default() },
            ThorToolkitRequest { temperature_k: 2.0e7, ..Default::default() },
            ThorToolkitRequest { v_turb_kms: -1.0, ..Default::default() },
            ThorToolkitRequest { v_turb_kms: 400.0, ..Default::default() },
            ThorToolkitRequest { v_exp_kms: -1500.0, ..Default::default() },
            ThorToolkitRequest { v_exp_kms: 1500.0, ..Default::default() },
            ThorToolkitRequest { tau_dust: -0.1, ..Default::default() },
            ThorToolkitRequest { tau_dust: 25.0, ..Default::default() },
            ThorToolkitRequest { dust_albedo: -0.1, ..Default::default() },
            ThorToolkitRequest { dust_albedo: 0.99, ..Default::default() },
            ThorToolkitRequest { r_inner_kpc: 0.01, ..Default::default() },
            ThorToolkitRequest { r_outer_kpc: 600.0, ..Default::default() },
            ThorToolkitRequest { density_slope: -0.5, ..Default::default() },
            ThorToolkitRequest { density_slope: 3.5, ..Default::default() },
            ThorToolkitRequest { intrinsic_fwhm_kms: 5.0, ..Default::default() },
            ThorToolkitRequest { redshift: -0.1, ..Default::default() },
            ThorToolkitRequest { redshift: 15.0, ..Default::default() },
            ThorToolkitRequest { log10_luminosity_erg_s: 35.0, ..Default::default() },
            ThorToolkitRequest { n_voronoi_cells: 16, ..Default::default() },
            ThorToolkitRequest { n_photons: 50_000, ..Default::default() },
            ThorToolkitRequest { x_crit_override: Some(-1.0), ..Default::default() },
            ThorToolkitRequest { x_crit_override: Some(15.0), ..Default::default() },
            ThorToolkitRequest { preset_id: "".to_string(), ..Default::default() },
        ];
        for bad in &invalid_cases {
            assert!(
                validate_thor_request(bad).is_err(),
                "expected validation failure for {:?}",
                bad
            );
        }
    }

    #[test]
    fn r27_probe_local_bridge_detects_thor_exe_and_python_script_parses() {
        // 1. Fake executable THOR_EXE (returns exit 1 on --version, still detected as binary)
        let dir = std::env::temp_dir().join(format!(
            "cgs-thor-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&dir).unwrap();
        let fake_thor = dir.join("thor");
        std::fs::write(&fake_thor, "#!/bin/sh\nexit 1\n").unwrap();
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mut perms = std::fs::metadata(&fake_thor).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&fake_thor, perms).unwrap();
        }

        let st = probe_local_thor_bridge_uncached(Some(fake_thor.to_str().unwrap()), None);
        assert!(st.thor_binary_available);
        assert!(st.native_available);
        assert!(!st.probe_note.contains(dir.to_str().unwrap()));
        let _ = std::fs::remove_dir_all(&dir);

        // 2. Generated run_thor_py parses cleanly with Python ast.parse
        let script = build_thor_python_script(&ThorToolkitRequest::default());
        if let Ok(out) = Command::new("python3")
            .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                if let Some(mut stdin) = child.stdin.take() {
                    let _ = stdin.write_all(script.as_bytes());
                }
                child.wait_with_output()
            })
        {
            assert!(
                out.status.success(),
                "run_thor_py failed ast.parse: {}",
                String::from_utf8_lossy(&out.stderr)
            );
        }
    }
}
