//! Dual-Engine rbcodes CGM Absorption-Line Spectroscopy Toolkit
//! (Bordoloi et al. 2022, `rongmon/rbcodes`; Savage & Sembach 1991, ApJ, 379, 245;
//! Prochaska & Wolfe 1997, ApJ, 487, 73).
//!
//! Provides a self-contained, physically authentic native Rust absorption-line
//! analysis engine paired with canonical `run_rbcodes.py` script export, BibTeX
//! citations, and a safe, cached, bounded-timeout local Python `rbcodes` bridge probe:
//!
//! - **Interactive Legendre / Chebyshev Continuum Fitting with Sigma-Clipping**:
//!   Masks the absorption velocity window (plus optional user exclusion windows),
//!   evaluates orthonormal Legendre $P_k(x)$ or Chebyshev $T_k(x)$ polynomial basis
//!   functions on $x \in [-1, 1]$, solves weighted normal equations via pivoted
//!   Gaussian elimination, and iteratively sigma-clips outlier pixels.
//! - **Velocity-Window Rest-Frame Equivalent Width ($W_r$) & AODM ($\log_{10} N$)**:
//!   Computes rest-frame equivalent width $W_r \pm \sigma_{W_r}$ in mÅ and Å,
//!   $3\sigma$ upper limits, apparent optical depth $\tau_a(v)$, apparent column
//!   density profile $N_a(v)$, integrated $\log_{10}(N / \mathrm{cm}^{-2}) \pm \sigma_{\log N}$,
//!   and saturation diagnostics.
//! - **Centroid Velocity & $v_{90}$ Kinematics**:
//!   Computes EW-weighted centroid velocity $v_{\mathrm{cent}} \pm \sigma_{v_{\mathrm{cent}}}$,
//!   cumulative optical-depth percentiles ($v_{05}, v_{50}, v_{95}$), Prochaska & Wolfe (1997)
//!   velocity width $v_{90} = v_{95} - v_{05}$, velocity dispersion $\sigma_v$, and
//!   kinematic asymmetry $A_v$.
//! - **Instrument Presets**:
//!   HST/COS, Keck/HIRES, VLT/UVES, VLT/MUSE, and JWST/NIRSpec with realistic
//!   resolving powers, LSF Gaussian convolution, and curated CGM/IGM transitions.

use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Condvar, Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Speed of light in km/s.
pub const C_KMS: f64 = 299_792.458;

/// Savage & Sembach (1991) AODM constant:
/// `m_e c / (pi e^2) = 3.768e14 cm^-2 (km/s)^-1` when `lambda_0` is in Angstroms.
pub const AODM_CONSTANT: f64 = 3.768_094_2e14;

/// Curated CGM/IGM preset identifiers supported by `RbcodesToolkitRequest::from_preset`.
pub const VALID_PRESET_IDS: &[&str] = &[
    "cos_ovi_cgm",
    "hires_mgii_outflow",
    "uves_civ_highz",
    "muse_mgii_downbarrel",
    "jwst_hi_lya_highz",
];

const MAX_POLY_ORDER: usize = 6;
const MAX_CLIP_ITERS: usize = 20;
const MIN_CUSTOM_PIXELS: usize = 16;
const MAX_CUSTOM_PIXELS: usize = 8_192;
const MAX_PRESET_ID_LEN: usize = 64;
const MAX_COMPONENTS: usize = 6;
/// The probe finds `rb_spec` without importing it: that import takes 3.5 s warm, and the former 3 s limit
/// made the upstream path unreachable.
const PROBE_TIMEOUT: Duration = Duration::from_secs(30);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
const MAX_CONCURRENT_BRIDGE_PROCS: usize = 4;

type BridgeCacheMap = HashMap<(String, bool), (Instant, RbcodesBridgeStatus)>;
static BRIDGE_CACHE: OnceLock<Mutex<BridgeCacheMap>> = OnceLock::new();
static BRIDGE_CONCURRENCY: OnceLock<(Mutex<usize>, Condvar)> = OnceLock::new();

struct BridgeConcurrencyGuard;

impl BridgeConcurrencyGuard {
    fn acquire() -> Self {
        let (lock, cvar) = BRIDGE_CONCURRENCY.get_or_init(|| (Mutex::new(0), Condvar::new()));
        let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
        while *active >= MAX_CONCURRENT_BRIDGE_PROCS {
            active = cvar.wait(active).unwrap_or_else(|e| e.into_inner());
        }
        *active += 1;
        Self
    }
}

impl Drop for BridgeConcurrencyGuard {
    fn drop(&mut self) {
        if let Some((lock, cvar)) = BRIDGE_CONCURRENCY.get() {
            let mut active = lock.lock().unwrap_or_else(|e| e.into_inner());
            *active = active.saturating_sub(1);
            cvar.notify_one();
        }
    }
}

/// Orthogonal polynomial basis for continuum fitting.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ContinuumBasis {
    #[default]
    Legendre,
    Chebyshev,
}

/// Spectrograph instrument preset.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum InstrumentPreset {
    #[default]
    Cos,
    Hires,
    Uves,
    Muse,
    Jwst,
}

impl InstrumentPreset {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Cos => "cos",
            Self::Hires => "hires",
            Self::Uves => "uves",
            Self::Muse => "muse",
            Self::Jwst => "jwst",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Cos => "HST/COS (G130M/G160M)",
            Self::Hires => "Keck/HIRES",
            Self::Uves => "VLT/UVES",
            Self::Muse => "VLT/MUSE",
            Self::Jwst => "JWST/NIRSpec (G235H/G395H)",
        }
    }

    /// Characteristic spectral resolving power `R = lambda / dlambda`.
    pub fn resolving_power(self) -> f64 {
        match self {
            Self::Cos => 18_000.0,
            Self::Hires => 48_000.0,
            Self::Uves => 45_000.0,
            Self::Muse => 3_000.0,
            Self::Jwst => 2_700.0,
        }
    }

    /// Instrumental LSF FWHM in km/s (`c / R`).
    pub fn fwhm_kms(self) -> f64 {
        C_KMS / self.resolving_power()
    }

    /// Representative pixel sampling in km/s.
    pub fn pixel_kms(self) -> f64 {
        match self {
            Self::Cos => 2.5,
            Self::Hires => 1.3,
            Self::Uves => 1.5,
            Self::Muse => 15.0,
            Self::Jwst => 18.0,
        }
    }

    /// Default continuum S/N per pixel for synthetic spectra.
    pub fn default_snr(self) -> f64 {
        match self {
            Self::Cos => 16.0,
            Self::Hires => 30.0,
            Self::Uves => 28.0,
            Self::Muse => 24.0,
            Self::Jwst => 32.0,
        }
    }

    /// Nominal wavelength coverage description.
    pub fn wavelength_coverage(self) -> &'static str {
        match self {
            Self::Cos => "1150-1775 A (FUV)",
            Self::Hires => "3100-10000 A (Optical)",
            Self::Uves => "3000-11000 A (UV-Optical)",
            Self::Muse => "4750-9350 A (Optical IFU)",
            Self::Jwst => "6000-53000 A (NIRSpec)",
        }
    }
}

/// Metadata for an instrument preset returned in the API response.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct InstrumentPresetInfo {
    pub id: String,
    pub name: String,
    pub resolving_power: f64,
    pub fwhm_kms: f64,
    pub pixel_kms: f64,
    pub default_snr: f64,
    pub wavelength_coverage: String,
}

/// Single synthetic Voigt absorption component for mock CGM sightlines.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AbsorberComponent {
    /// Velocity offset relative to systemic redshift `z_abs` in km/s.
    pub v_offset_kms: f64,
    /// Log10 column density `log10(N / cm^-2)`.
    pub log_n: f64,
    /// Doppler broadening parameter `b` in km/s.
    pub b_kms: f64,
}

/// Optional user-supplied observed spectrum arrays.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CustomSpectrumInput {
    /// Observed-frame wavelength array in Angstroms (strictly increasing).
    pub wavelength_obs_a: Vec<f64>,
    /// Observed flux array (arbitrary linear units).
    pub flux: Vec<f64>,
    /// 1-sigma flux uncertainty array (strictly positive).
    pub error: Vec<f64>,
}

/// Request payload for `POST /api/toolkits/rbcodes/run` and `cgs rbcodes`.
#[derive(Debug, Clone, Serialize)]
pub struct RbcodesToolkitRequest {
    /// Curated preset identifier (e.g., `cos_ovi_cgm`, `hires_mgii_outflow`, `uves_civ_highz`,
    /// `muse_mgii_downbarrel`, `jwst_hi_lya_highz`, or `custom`).
    pub preset_id: String,
    /// Spectrograph instrument preset.
    pub instrument: InstrumentPreset,
    /// Transition display label (e.g., `"O VI 1031.93"`).
    pub transition_name: String,
    /// Rest-frame transition wavelength `lambda_0` in Angstroms.
    pub rest_wavelength_a: f64,
    /// Oscillator strength `f_osc`.
    pub f_osc: f64,
    /// Natural damping constant `gamma` in `s^-1`.
    pub gamma_s_inv: f64,
    /// Absorber systemic redshift `z_abs`.
    pub z_abs: f64,
    /// Continuum fitting basis (`legendre` or `chebyshev`).
    pub continuum_basis: ContinuumBasis,
    /// Continuum polynomial order (`0..=6`).
    pub poly_order: usize,
    /// Lower sigma-clipping threshold for continuum fitting (e.g., `2.0`).
    pub sigma_clip_low: f64,
    /// Upper sigma-clipping threshold for continuum fitting (e.g., `3.0`).
    pub sigma_clip_high: f64,
    /// Maximum iterative sigma-clipping iterations (`1..=20`).
    pub max_clip_iters: usize,
    /// Velocity integration window lower bound `v_min` in km/s.
    pub v_min_kms: f64,
    /// Velocity integration window upper bound `v_max` in km/s.
    pub v_max_kms: f64,
    /// Half-width of the velocity slice around `v = 0` in km/s (default `600.0`).
    pub slice_half_width_kms: f64,
    /// Continuum S/N per pixel for synthetic spectrum generation.
    pub snr: f64,
    /// Deterministic PRNG seed for synthetic noise.
    pub seed: u64,
    /// Optional synthetic absorber components (when `custom_spectrum` is `None`).
    pub components: Vec<AbsorberComponent>,
    /// Optional user-provided observed spectrum (overrides synthetic generation).
    pub custom_spectrum: Option<CustomSpectrumInput>,
    /// Whether to attempt local Python `rbcodes` bridge execution when available.
    pub prefer_python_bridge: bool,
}

impl Default for RbcodesToolkitRequest {
    fn default() -> Self {
        Self::from_preset("cos_ovi_cgm")
    }
}

impl<'de> Deserialize<'de> for RbcodesToolkitRequest {
    fn deserialize<D>(deserializer: D) -> Result<Self, D::Error>
    where
        D: serde::Deserializer<'de>,
    {
        #[derive(Deserialize)]
        struct RawRbcodesToolkitRequest {
            preset_id: Option<String>,
            instrument: Option<InstrumentPreset>,
            transition_name: Option<String>,
            rest_wavelength_a: Option<f64>,
            f_osc: Option<f64>,
            gamma_s_inv: Option<f64>,
            z_abs: Option<f64>,
            continuum_basis: Option<ContinuumBasis>,
            poly_order: Option<usize>,
            sigma_clip_low: Option<f64>,
            sigma_clip_high: Option<f64>,
            max_clip_iters: Option<usize>,
            v_min_kms: Option<f64>,
            v_max_kms: Option<f64>,
            slice_half_width_kms: Option<f64>,
            snr: Option<f64>,
            seed: Option<u64>,
            components: Option<Vec<AbsorberComponent>>,
            custom_spectrum: Option<CustomSpectrumInput>,
            prefer_python_bridge: Option<bool>,
            prefer_upstream: Option<bool>,
            engine_mode: Option<String>,
        }

        let raw = RawRbcodesToolkitRequest::deserialize(deserializer)?;
        let mode_wants = match raw.engine_mode.as_deref() {
            Some(mode) => {
                let norm = mode.trim().to_ascii_lowercase();
                match norm.as_str() {
                    "upstream" | "external_bridge" | "python_rbcodes_bridge" => Some(true),
                    "preview" | "native_rust" | "native_rust_rbcodes" => Some(false),
                    "auto" => None,
                    _ => {
                        return Err(serde::de::Error::custom(format!(
                            "unknown engine_mode '{mode}'; expected 'auto', 'upstream', or 'preview'"
                        )));
                    }
                }
            }
            None => None,
        };
        let mut req = match raw.preset_id.as_deref() {
            Some(id) => {
                let mut base = Self::from_preset(id);
                base.preset_id = id.to_string();
                base
            }
            None => Self::default(),
        };
        if let Some(v) = raw.instrument {
            req.instrument = v;
        }
        if let Some(v) = raw.transition_name {
            req.transition_name = v;
        }
        if let Some(v) = raw.rest_wavelength_a {
            req.rest_wavelength_a = v;
        }
        if let Some(v) = raw.f_osc {
            req.f_osc = v;
        }
        if let Some(v) = raw.gamma_s_inv {
            req.gamma_s_inv = v;
        }
        if let Some(v) = raw.z_abs {
            req.z_abs = v;
        }
        if let Some(v) = raw.continuum_basis {
            req.continuum_basis = v;
        }
        if let Some(v) = raw.poly_order {
            req.poly_order = v;
        }
        if let Some(v) = raw.sigma_clip_low {
            req.sigma_clip_low = v;
        }
        if let Some(v) = raw.sigma_clip_high {
            req.sigma_clip_high = v;
        }
        if let Some(v) = raw.max_clip_iters {
            req.max_clip_iters = v;
        }
        if let Some(v) = raw.v_min_kms {
            req.v_min_kms = v;
        }
        if let Some(v) = raw.v_max_kms {
            req.v_max_kms = v;
        }
        if let Some(v) = raw.slice_half_width_kms {
            req.slice_half_width_kms = v;
        }
        if let Some(v) = raw.snr {
            req.snr = v;
        }
        if let Some(v) = raw.seed {
            req.seed = v;
        }
        if let Some(v) = raw.components {
            req.components = v;
        }
        if let Some(v) = raw.custom_spectrum {
            req.custom_spectrum = Some(v);
        }
        if let Some(wants) = mode_wants {
            req.prefer_python_bridge = wants;
        } else if let Some(prefer) = raw.prefer_upstream {
            req.prefer_python_bridge = prefer;
        } else if let Some(v) = raw.prefer_python_bridge {
            req.prefer_python_bridge = v;
        }
        Ok(req)
    }
}

impl RbcodesToolkitRequest {
    /// Construct a scientifically authentic preset request.
    pub fn from_preset(preset_id: &str) -> Self {
        match preset_id {
            "hires_mgii_outflow" => Self {
                preset_id: "hires_mgii_outflow".to_string(),
                instrument: InstrumentPreset::Hires,
                transition_name: "Mg II 2796.35".to_string(),
                rest_wavelength_a: 2796.3543,
                f_osc: 0.6155,
                gamma_s_inv: 2.625e8,
                z_abs: 0.6542,
                continuum_basis: ContinuumBasis::Legendre,
                poly_order: 3,
                sigma_clip_low: 2.2,
                sigma_clip_high: 3.0,
                max_clip_iters: 8,
                v_min_kms: -140.0,
                v_max_kms: 95.0,
                slice_half_width_kms: 450.0,
                snr: 30.0,
                seed: 2796,
                components: vec![
                    AbsorberComponent {
                        v_offset_kms: -72.0,
                        log_n: 12.75,
                        b_kms: 11.5,
                    },
                    AbsorberComponent {
                        v_offset_kms: -18.0,
                        log_n: 13.15,
                        b_kms: 14.0,
                    },
                    AbsorberComponent {
                        v_offset_kms: 34.0,
                        log_n: 12.55,
                        b_kms: 9.0,
                    },
                ],
                custom_spectrum: None,
                prefer_python_bridge: false,
            },
            "uves_civ_highz" => Self {
                preset_id: "uves_civ_highz".to_string(),
                instrument: InstrumentPreset::Uves,
                transition_name: "C IV 1548.20".to_string(),
                rest_wavelength_a: 1548.2040,
                f_osc: 0.1899,
                gamma_s_inv: 2.643e8,
                z_abs: 2.1480,
                continuum_basis: ContinuumBasis::Chebyshev,
                poly_order: 3,
                sigma_clip_low: 2.0,
                sigma_clip_high: 3.0,
                max_clip_iters: 8,
                v_min_kms: -160.0,
                v_max_kms: 130.0,
                slice_half_width_kms: 500.0,
                snr: 28.0,
                seed: 1548,
                components: vec![
                    AbsorberComponent {
                        v_offset_kms: -68.0,
                        log_n: 13.45,
                        b_kms: 14.0,
                    },
                    AbsorberComponent {
                        v_offset_kms: 8.0,
                        log_n: 13.85,
                        b_kms: 18.0,
                    },
                    AbsorberComponent {
                        v_offset_kms: 62.0,
                        log_n: 13.30,
                        b_kms: 12.5,
                    },
                ],
                custom_spectrum: None,
                prefer_python_bridge: false,
            },
            "muse_mgii_downbarrel" => Self {
                preset_id: "muse_mgii_downbarrel".to_string(),
                instrument: InstrumentPreset::Muse,
                transition_name: "Mg II 2796.35".to_string(),
                rest_wavelength_a: 2796.3543,
                f_osc: 0.6155,
                gamma_s_inv: 2.625e8,
                z_abs: 1.0240,
                continuum_basis: ContinuumBasis::Legendre,
                poly_order: 2,
                sigma_clip_low: 2.0,
                sigma_clip_high: 3.0,
                max_clip_iters: 6,
                v_min_kms: -380.0,
                v_max_kms: 140.0,
                slice_half_width_kms: 900.0,
                snr: 24.0,
                seed: 2024,
                components: vec![
                    AbsorberComponent {
                        v_offset_kms: -165.0,
                        log_n: 13.65,
                        b_kms: 55.0,
                    },
                    AbsorberComponent {
                        v_offset_kms: -25.0,
                        log_n: 13.35,
                        b_kms: 42.0,
                    },
                ],
                custom_spectrum: None,
                prefer_python_bridge: false,
            },
            "jwst_hi_lya_highz" => Self {
                preset_id: "jwst_hi_lya_highz".to_string(),
                instrument: InstrumentPreset::Jwst,
                transition_name: "C IV 1548.20".to_string(),
                rest_wavelength_a: 1548.2040,
                f_osc: 0.1899,
                gamma_s_inv: 2.643e8,
                z_abs: 5.4200,
                continuum_basis: ContinuumBasis::Chebyshev,
                poly_order: 2,
                sigma_clip_low: 2.0,
                sigma_clip_high: 3.0,
                max_clip_iters: 6,
                v_min_kms: -320.0,
                v_max_kms: 260.0,
                slice_half_width_kms: 1000.0,
                snr: 32.0,
                seed: 5420,
                components: vec![
                    AbsorberComponent {
                        v_offset_kms: -85.0,
                        log_n: 14.10,
                        b_kms: 48.0,
                    },
                    AbsorberComponent {
                        v_offset_kms: 65.0,
                        log_n: 13.80,
                        b_kms: 38.0,
                    },
                ],
                custom_spectrum: None,
                prefer_python_bridge: false,
            },
            _ => Self {
                preset_id: "cos_ovi_cgm".to_string(),
                instrument: InstrumentPreset::Cos,
                transition_name: "O VI 1031.93".to_string(),
                rest_wavelength_a: 1031.9261,
                f_osc: 0.13254,
                gamma_s_inv: 4.149e8,
                z_abs: 0.2260,
                continuum_basis: ContinuumBasis::Legendre,
                poly_order: 3,
                sigma_clip_low: 2.0,
                sigma_clip_high: 3.0,
                max_clip_iters: 8,
                v_min_kms: -150.0,
                v_max_kms: 150.0,
                slice_half_width_kms: 600.0,
                snr: 18.0,
                seed: 1032,
                components: vec![
                    AbsorberComponent {
                        v_offset_kms: -42.0,
                        log_n: 14.15,
                        b_kms: 28.0,
                    },
                    AbsorberComponent {
                        v_offset_kms: 36.0,
                        log_n: 13.95,
                        b_kms: 22.0,
                    },
                ],
                custom_spectrum: None,
                prefer_python_bridge: false,
            },
        }
    }
}

/// Dual-Engine bridge discovery status for `GET /api/toolkits/rbcodes/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RbcodesBridgeStatus {
    pub toolkit: String,
    pub native_available: bool,
    pub native_engine_label: String,
    pub python_bridge_available: bool,
    pub rbcodes_installed: bool,
    pub rbcodes_version: Option<String>,
    pub linetools_installed: bool,
    pub astropy_installed: bool,
    pub scipy_installed: bool,
    pub install_command: String,
    pub notes: String,
}

/// Continuum fitting diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContinuumFitSummary {
    pub basis: ContinuumBasis,
    pub poly_order: usize,
    pub poly_coeffs: Vec<f64>,
    pub sigma_clip_low: f64,
    pub sigma_clip_high: f64,
    pub clip_iterations_used: usize,
    pub n_continuum_pixels: usize,
    pub n_clipped_pixels: usize,
    pub continuum_rms: f64,
    pub continuum_chi2_red: f64,
}

/// Equivalent width, AODM column density, and kinematics summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AbsorptionMeasurements {
    /// Velocity window lower bound in km/s.
    pub v_min_kms: f64,
    /// Velocity window upper bound in km/s.
    pub v_max_kms: f64,
    /// Number of spectral pixels inside `[v_min_kms, v_max_kms]`.
    pub n_window_pixels: usize,
    /// Rest-frame equivalent width `W_r` in Angstroms.
    pub ew_rest_a: f64,
    /// Rest-frame equivalent width uncertainty `sigma(W_r)` in Angstroms.
    pub ew_rest_err_a: f64,
    /// Rest-frame equivalent width `W_r` in milli-Angstroms (mA).
    pub ew_rest_ma: f64,
    /// Rest-frame equivalent width uncertainty in milli-Angstroms (mA).
    pub ew_rest_err_ma: f64,
    /// 3-sigma rest-frame equivalent width upper limit in mA.
    pub ew_rest_3sigma_ma: f64,
    /// Detection significance `W_r / sigma(W_r)`.
    pub ew_snr: f64,
    /// Apparent Optical Depth Method column density `N_AODM` in `cm^-2`.
    pub col_density_aodm_cm2: f64,
    /// `1-sigma` uncertainty on `N_AODM` in `cm^-2`.
    pub col_density_aodm_err_cm2: f64,
    /// `log10(N_AODM / cm^-2)`.
    pub log_n_aodm: f64,
    /// `1-sigma` uncertainty on `log10(N_AODM)`.
    pub log_n_aodm_err: f64,
    /// `3-sigma` upper limit on `log10(N / cm^-2)`.
    pub log_n_3sigma: f64,
    /// Peak apparent optical depth inside the velocity window.
    pub max_tau_a: f64,
    /// Number of saturated pixels (`F_norm <= max(sigma_F, 0.01)`) inside the window.
    pub saturated_pixel_count: usize,
    /// True if any pixel in the absorption window hits the saturation floor.
    pub is_saturated: bool,
    /// Equivalent-width-weighted centroid velocity in km/s.
    pub v_centroid_kms: f64,
    /// Uncertainty on centroid velocity in km/s.
    pub v_centroid_err_kms: f64,
    /// 5th percentile of cumulative apparent optical depth in km/s.
    pub v_05_kms: f64,
    /// Median (50th percentile) of cumulative apparent optical depth in km/s.
    pub v_50_kms: f64,
    /// 95th percentile of cumulative apparent optical depth in km/s.
    pub v_95_kms: f64,
    /// Prochaska & Wolfe (1997) `v_90 = v_95 - v_05` kinematic width in km/s.
    pub v_90_kms: f64,
    /// Optical-depth-weighted velocity dispersion `sigma_v` in km/s.
    pub v_dispersion_kms: f64,
    /// Dimensionless kinematic asymmetry `(v_95 + v_05 - 2*v_50) / v_90` in `[-1, 1]`.
    pub v_asymmetry: f64,
    /// Effective continuum S/N measured from continuum-fit pixels.
    pub measured_snr: f64,
}

/// Complete output payload returned by `POST /api/toolkits/rbcodes/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RbcodesToolkitResult {
    pub preset_id: String,
    pub engine_used: String,
    /// rbcodes version when `rb_spec` made the measurement.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub upstream_version: Option<String>,
    /// The column density is `rb_spec`'s too: it is kept only when both f-values agree.
    #[serde(default, skip_serializing_if = "std::ops::Not::not")]
    pub log_n_from_rbcodes: bool,
    /// Why a requested `rb_spec` measurement is not in the answer.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub fallback_reason: Option<String>,
    pub instrument: InstrumentPresetInfo,
    pub available_instruments: Vec<InstrumentPresetInfo>,
    pub transition_name: String,
    pub rest_wavelength_a: f64,
    pub f_osc: f64,
    pub gamma_s_inv: f64,
    pub z_abs: f64,
    pub continuum: ContinuumFitSummary,
    pub measurements: AbsorptionMeasurements,
    /// Observed wavelength grid in Angstroms.
    pub wavelength_obs_a: Vec<f64>,
    /// Rest-frame velocity grid in km/s.
    pub velocity_kms: Vec<f64>,
    /// Raw observed flux.
    pub raw_flux: Vec<f64>,
    /// Raw 1-sigma flux error.
    pub raw_error: Vec<f64>,
    /// Fitted polynomial continuum flux.
    pub continuum_flux: Vec<f64>,
    /// Continuum-normalized flux `F / C`.
    pub normalized_flux: Vec<f64>,
    /// Continuum-normalized 1-sigma error `sigma_F / C`.
    pub normalized_error: Vec<f64>,
    /// Mask indicating pixels retained in the final continuum fit (`true` = continuum).
    pub continuum_mask: Vec<bool>,
    /// Per-pixel apparent optical depth `tau_a(v)`.
    pub tau_a_profile: Vec<f64>,
    /// Per-pixel apparent column density `N_a(v)` in `cm^-2 (km/s)^-1`.
    pub n_a_profile: Vec<f64>,
    /// Canonical reproducible Python script for `rongmon/rbcodes`.
    pub run_rbcodes_py: String,
    /// BibTeX citations for `rbcodes`, Savage & Sembach (1991), and Prochaska & Wolfe (1997).
    pub bibtex: String,
}

/// Return metadata for all 5 supported spectrograph instrument presets.
pub fn all_instrument_presets() -> Vec<InstrumentPresetInfo> {
    [
        InstrumentPreset::Cos,
        InstrumentPreset::Hires,
        InstrumentPreset::Uves,
        InstrumentPreset::Muse,
        InstrumentPreset::Jwst,
    ]
    .into_iter()
    .map(instrument_info)
    .collect()
}

fn instrument_info(inst: InstrumentPreset) -> InstrumentPresetInfo {
    InstrumentPresetInfo {
        id: inst.as_str().to_string(),
        name: inst.display_name().to_string(),
        resolving_power: inst.resolving_power(),
        fwhm_kms: inst.fwhm_kms(),
        pixel_kms: inst.pixel_kms(),
        default_snr: inst.default_snr(),
        wavelength_coverage: inst.wavelength_coverage().to_string(),
    }
}

fn sanitize_finite(v: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        fallback
    }
}

fn validate_safe_slug(s: &str, field: &str) -> Result<(), String> {
    if s.is_empty() || s.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "{field} must be between 1 and {MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-' | '.'))
    {
        return Err(format!(
            "{field} contains unsafe characters; only ASCII alphanumeric, '_', '-', '.' are allowed"
        ));
    }
    Ok(())
}

fn validate_transition_name(s: &str) -> Result<(), String> {
    if s.is_empty() || s.len() > 64 {
        return Err("transition_name must be between 1 and 64 characters".to_string());
    }
    if !s
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || matches!(c, ' ' | '_' | '-' | '.' | '+'))
    {
        return Err(
            "transition_name contains disallowed characters (newlines/quotes/control chars forbidden)"
                .to_string(),
        );
    }
    Ok(())
}

fn validate_request(req: &RbcodesToolkitRequest) -> Result<(), String> {
    validate_safe_slug(&req.preset_id, "preset_id")?;
    if req.preset_id != "custom" && !VALID_PRESET_IDS.contains(&req.preset_id.as_str()) {
        return Err(format!(
            "Unknown preset_id '{}'. Valid presets: {}, custom",
            req.preset_id,
            VALID_PRESET_IDS.join(", ")
        ));
    }
    validate_transition_name(&req.transition_name)?;

    if !req.rest_wavelength_a.is_finite()
        || req.rest_wavelength_a < 90.0
        || req.rest_wavelength_a > 500_000.0
    {
        return Err("rest_wavelength_a must be finite and in [90, 500000] Angstroms".to_string());
    }
    if !req.f_osc.is_finite() || req.f_osc <= 0.0 || req.f_osc > 10.0 {
        return Err("f_osc must be finite and in (0, 10]".to_string());
    }
    if !req.gamma_s_inv.is_finite() || req.gamma_s_inv < 0.0 || req.gamma_s_inv > 1e12 {
        return Err("gamma_s_inv must be finite and in [0, 1e12] s^-1".to_string());
    }
    if !req.z_abs.is_finite() || req.z_abs < -0.05 || req.z_abs > 15.0 {
        return Err("z_abs must be finite and in [-0.05, 15.0]".to_string());
    }
    if req.poly_order > MAX_POLY_ORDER {
        return Err(format!("poly_order must be <= {MAX_POLY_ORDER}"));
    }
    if !req.sigma_clip_low.is_finite() || req.sigma_clip_low < 0.5 || req.sigma_clip_low > 10.0 {
        return Err("sigma_clip_low must be finite and in [0.5, 10.0]".to_string());
    }
    if !req.sigma_clip_high.is_finite() || req.sigma_clip_high < 0.5 || req.sigma_clip_high > 10.0 {
        return Err("sigma_clip_high must be finite and in [0.5, 10.0]".to_string());
    }
    if req.max_clip_iters == 0 || req.max_clip_iters > MAX_CLIP_ITERS {
        return Err(format!(
            "max_clip_iters must be in 1..={MAX_CLIP_ITERS}"
        ));
    }
    if !req.v_min_kms.is_finite()
        || !req.v_max_kms.is_finite()
        || req.v_min_kms >= req.v_max_kms
        || req.v_min_kms < -5_000.0
        || req.v_max_kms > 5_000.0
    {
        return Err(
            "velocity window must satisfy -5000 <= v_min_kms < v_max_kms <= 5000".to_string(),
        );
    }
    if !req.slice_half_width_kms.is_finite()
        || req.slice_half_width_kms < 100.0
        || req.slice_half_width_kms > 5_000.0
    {
        return Err("slice_half_width_kms must be finite and in [100, 5000] km/s".to_string());
    }
    if !req.snr.is_finite() || req.snr < 2.0 || req.snr > 500.0 {
        return Err("snr must be finite and in [2, 500]".to_string());
    }
    if req.components.len() > MAX_COMPONENTS {
        return Err(format!(
            "components count must be <= {MAX_COMPONENTS}"
        ));
    }
    for (idx, comp) in req.components.iter().enumerate() {
        if !comp.v_offset_kms.is_finite()
            || comp.v_offset_kms < -3_000.0
            || comp.v_offset_kms > 3_000.0
        {
            return Err(format!(
                "component[{idx}].v_offset_kms must be finite and in [-3000, 3000]"
            ));
        }
        if !comp.log_n.is_finite() || comp.log_n < 10.0 || comp.log_n > 22.0 {
            return Err(format!(
                "component[{idx}].log_n must be finite and in [10, 22]"
            ));
        }
        if !comp.b_kms.is_finite() || comp.b_kms < 1.0 || comp.b_kms > 500.0 {
            return Err(format!(
                "component[{idx}].b_kms must be finite and in [1, 500]"
            ));
        }
    }

    if let Some(spec) = &req.custom_spectrum {
        let n = spec.wavelength_obs_a.len();
        if !(MIN_CUSTOM_PIXELS..=MAX_CUSTOM_PIXELS).contains(&n) {
            return Err(format!(
                "custom_spectrum length must be in {MIN_CUSTOM_PIXELS}..={MAX_CUSTOM_PIXELS}"
            ));
        }
        if spec.flux.len() != n || spec.error.len() != n {
            return Err(
                "custom_spectrum wavelength_obs_a, flux, and error must have equal length"
                    .to_string(),
            );
        }
        let mut prev_w = f64::NEG_INFINITY;
        for i in 0..n {
            let w = spec.wavelength_obs_a[i];
            let f = spec.flux[i];
            let e = spec.error[i];
            if !w.is_finite() || w <= 0.0 || w <= prev_w {
                return Err(format!(
                    "custom_spectrum.wavelength_obs_a must be finite, positive, and strictly increasing (failed at index {i})"
                ));
            }
            if !f.is_finite() {
                return Err(format!(
                    "custom_spectrum.flux must be finite (failed at index {i})"
                ));
            }
            if !e.is_finite() || e <= 0.0 {
                return Err(format!(
                    "custom_spectrum.error must be finite and strictly positive (failed at index {i})"
                ));
            }
            prev_w = w;
        }

        // Ensure the requested integration window fits inside custom spectrum coverage
        // and leaves enough continuum pixels outside the window for polynomial fitting.
        let lam_center = req.rest_wavelength_a * (1.0 + req.z_abs);
        let v_first = C_KMS * (spec.wavelength_obs_a[0] - lam_center) / lam_center;
        let v_last = C_KMS * (spec.wavelength_obs_a[n - 1] - lam_center) / lam_center;
        if req.v_min_kms < v_first || req.v_max_kms > v_last {
            return Err(format!(
                "velocity window [{:.1}, {:.1}] km/s exceeds custom spectrum coverage [{:.1}, {:.1}] km/s",
                req.v_min_kms, req.v_max_kms, v_first, v_last
            ));
        }
        let mut n_in_win = 0usize;
        let mut n_out_win = 0usize;
        for &w in &spec.wavelength_obs_a {
            let v = C_KMS * (w - lam_center) / lam_center;
            if v >= req.v_min_kms && v <= req.v_max_kms {
                n_in_win += 1;
            } else {
                n_out_win += 1;
            }
        }
        if n_in_win < 2 {
            return Err(
                "velocity window must contain at least 2 pixels of custom_spectrum".to_string(),
            );
        }
        let min_cont_pixels = req.poly_order + 2;
        if n_out_win < min_cont_pixels {
            return Err(format!(
                "custom_spectrum must leave at least {min_cont_pixels} continuum pixels outside [v_min_kms, v_max_kms] for poly_order={} (found {n_out_win})",
                req.poly_order
            ));
        }
    } else {
        // Synthetic spectrum spans [-slice_half_width_kms, +slice_half_width_kms].
        // Require the integration window to fit strictly inside coverage and leave
        // sufficient continuum pixels outside the absorption window.
        let half_w = req.slice_half_width_kms;
        if req.v_min_kms <= -half_w || req.v_max_kms >= half_w {
            return Err(format!(
                "velocity window [{:.1}, {:.1}] km/s must fit strictly inside synthetic slice coverage (-{:.1}, +{:.1}) km/s",
                req.v_min_kms, req.v_max_kms, half_w, half_w
            ));
        }
        let dv = req.instrument.pixel_kms();
        let n_pix = (((2.0 * half_w) / dv).round() as usize).clamp(80, 1200);
        let step_v = (2.0 * half_w) / (n_pix - 1) as f64;
        let mut n_in_win = 0usize;
        let mut n_out_win = 0usize;
        for i in 0..n_pix {
            let v = -half_w + i as f64 * step_v;
            if v >= req.v_min_kms && v <= req.v_max_kms {
                n_in_win += 1;
            } else {
                n_out_win += 1;
            }
        }
        if n_in_win < 2 {
            return Err(
                "velocity window must span at least 2 synthetic pixels".to_string(),
            );
        }
        let min_cont_pixels = req.poly_order + 2;
        if n_out_win < min_cont_pixels {
            return Err(format!(
                "synthetic slice must leave at least {min_cont_pixels} continuum pixels outside [v_min_kms, v_max_kms] for poly_order={} (found {n_out_win})",
                req.poly_order
            ));
        }
    }

    Ok(())
}

/// Deterministic SplitMix64 + Box-Muller Gaussian PRNG for reproducible synthetic spectra.
struct Rng {
    state: u64,
}

impl Rng {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) / ((1u64 << 53) as f64)
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Exact Voigt-Hjerting function `H(a, u)` backed by HaloSight's 40-term FP64 Weideman Faddeeva evaluator.
fn voigt_hjerting(a: f64, u: f64) -> f64 {
    crate::voigt::faddeeva_voigt_h(a.max(0.0), u).max(0.0)
}

/// Convolve 1D flux profile with a Gaussian instrumental LSF of given `fwhm_kms`.
/// Uses a stack-allocated symmetric kernel and branchless interior slice dot-product.
fn convolve_lsf_gaussian(flux: &[f64], dv_kms: f64, fwhm_kms: f64) -> Vec<f64> {
    let sigma_pix = (fwhm_kms / 2.354_820_045) / dv_kms.max(1e-6);
    let n = flux.len();
    if sigma_pix < 0.25 || n < 5 {
        return flux.to_vec();
    }
    let hw = (4.0 * sigma_pix).ceil().clamp(1.0, 128.0) as usize;
    let klen = 2 * hw + 1;
    let mut kernel = [0.0_f64; 257];
    let inv_sigma = 1.0 / sigma_pix;
    kernel[hw] = 1.0;
    let mut ksum = 1.0;
    for d in 1..=hw {
        let x = (d as f64) * inv_sigma;
        let w = (-0.5 * x * x).exp();
        kernel[hw - d] = w;
        kernel[hw + d] = w;
        ksum += 2.0 * w;
    }
    let inv_ksum = 1.0 / ksum;
    let kslice = &mut kernel[..klen];
    for w in kslice.iter_mut() {
        *w *= inv_ksum;
    }

    let mut out = vec![0.0; n];
    let hw_isize = hw as isize;
    let n_m1_isize = (n - 1) as isize;
    let left_end = hw.min(n);
    for (i, slot) in out.iter_mut().enumerate().take(left_end) {
        let mut acc = 0.0;
        for (j, &kw) in kslice.iter().enumerate() {
            let idx = (i as isize + j as isize - hw_isize).clamp(0, n_m1_isize) as usize;
            acc += flux[idx] * kw;
        }
        *slot = acc;
    }
    if n > 2 * hw {
        let interior_end = n - hw;
        for (i, slot) in out.iter_mut().enumerate().take(interior_end).skip(hw) {
            let window = &flux[(i - hw)..(i - hw + klen)];
            let mut acc = 0.0;
            for (&f_val, &kw) in window.iter().zip(kslice.iter()) {
                acc += f_val * kw;
            }
            *slot = acc;
        }
        for (i, slot) in out.iter_mut().enumerate().skip(interior_end) {
            let mut acc = 0.0;
            for (j, &kw) in kslice.iter().enumerate() {
                let idx = (i as isize + j as isize - hw_isize).clamp(0, n_m1_isize) as usize;
                acc += flux[idx] * kw;
            }
            *slot = acc;
        }
    } else {
        for (i, slot) in out.iter_mut().enumerate().skip(left_end) {
            let mut acc = 0.0;
            for (j, &kw) in kslice.iter().enumerate() {
                let idx = (i as isize + j as isize - hw_isize).clamp(0, n_m1_isize) as usize;
                acc += flux[idx] * kw;
            }
            *slot = acc;
        }
    }
    out
}

/// Generate a realistic synthetic CGM absorption spectrum with curved quasar continuum,
/// Voigt absorption components, instrumental LSF convolution, and photon/Gaussian noise.
fn generate_synthetic_spectrum(req: &RbcodesToolkitRequest) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let dv = req.instrument.pixel_kms();
    let half_w = req.slice_half_width_kms;
    let n_pix = (((2.0 * half_w) / dv).round() as usize).clamp(80, 1200);
    let inv_n_m1 = 1.0 / ((n_pix - 1) as f64);
    let step_v = (2.0 * half_w) * inv_n_m1;
    const INV_C_KMS: f64 = 1.0 / C_KMS;

    let lam_center = req.rest_wavelength_a * (1.0 + req.z_abs);
    let mut wave = Vec::with_capacity(n_pix);
    let mut vel = Vec::with_capacity(n_pix);
    for i in 0..n_pix {
        let v = -half_w + i as f64 * step_v;
        vel.push(v);
        wave.push(lam_center * (1.0 + v * INV_C_KMS));
    }

    // Compute optical depth tau(v) across all Voigt components.
    // Standard line-center optical depth:
    // tau_0 = (sqrt(pi) e^2 / (m_e c)) * N * f * lambda_0 / b = 0.0149715 * N * f * lambda_0[cm] / b[cm/s]
    // In units of lambda_0[A], b[km/s]:
    // 0.0149715 * 1e-8 / 1e5 = 1.49715e-15
    let mut tau = vec![0.0_f64; n_pix];
    for comp in &req.components {
        let col_n = 10.0_f64.powf(comp.log_n);
        let tau0 = 1.497_147_5e-15 * col_n * req.f_osc * req.rest_wavelength_a / comp.b_kms;
        // Damping parameter a = gamma * lambda_0[cm] / (4 * pi * b[cm/s])
        let a_damp = req.gamma_s_inv * (req.rest_wavelength_a * 1e-8)
            / (4.0 * PI * comp.b_kms * 1e5);
        let (x0, inv_b) = crate::voigt::line_in_frequency(comp.v_offset_kms, comp.b_kms);
        for (t_slot, &v) in tau.iter_mut().zip(vel.iter()) {
            let u = (crate::voigt::frequency_offset(v) - x0) * inv_b;
            *t_slot += tau0 * voigt_hjerting(a_damp, u);
        }
    }

    // Transform tau in-place into transmission to avoid an extra n_pix heap allocation
    for t in &mut tau {
        *t = (-t.min(80.0)).exp();
    }
    let convolved_trans = convolve_lsf_gaussian(&tau, step_v, req.instrument.fwhm_kms());

    // Realistic gently tilted + quadratic quasar continuum (F_cont ~ 1.0 - 1.35)
    let mut rng = Rng::new(req.seed);
    let mut flux = Vec::with_capacity(n_pix);
    let mut error = Vec::with_capacity(n_pix);
    let two_inv_n_m1 = 2.0 * inv_n_m1;
    let inv_snr = 1.0 / req.snr;
    for (i, &trans) in convolved_trans.iter().enumerate().take(n_pix) {
        let x = (i as f64) * two_inv_n_m1 - 1.0;
        let true_cont = 1.12 + x * (0.14 + x * (-0.05 + 0.018 * x));
        let noiseless = true_cont * trans;
        // Photon + read noise floor
        let sigma = (true_cont * inv_snr) * (0.35 + 0.65 * trans.clamp(0.05, 1.0)).sqrt();
        let noisy = noiseless + sigma * rng.next_normal();
        flux.push(noisy);
        error.push(sigma.max(1e-4));
    }

    (wave, flux, error)
}

const MAX_CONTINUUM_DIM: usize = MAX_POLY_ORDER + 1;

/// Evaluate Legendre `P_k(x)` or Chebyshev `T_k(x)` basis polynomials for `k = 0..=order` on `x in [-1, 1]`
/// into a stack-allocated `[f64; MAX_CONTINUUM_DIM]` array (zero heap allocation).
#[inline]
fn eval_ortho_basis_array(basis: ContinuumBasis, order: usize, x: f64) -> [f64; MAX_CONTINUUM_DIM] {
    let mut vals = [0.0; MAX_CONTINUUM_DIM];
    vals[0] = 1.0;
    if order == 0 {
        return vals;
    }
    vals[1] = x;
    for k in 2..=order {
        let kf = k as f64;
        vals[k] = match basis {
            ContinuumBasis::Legendre => {
                ((2.0 * kf - 1.0) * x * vals[k - 1] - (kf - 1.0) * vals[k - 2]) / kf
            }
            ContinuumBasis::Chebyshev => 2.0 * x * vals[k - 1] - vals[k - 2],
        };
    }
    vals
}

use crate::math_util::solve_linear_system_small;

/// Fit an interactive Legendre or Chebyshev polynomial continuum with iterative sigma-clipping.
#[allow(clippy::too_many_arguments)]
fn fit_continuum_sigma_clipped(
    vel: &[f64],
    flux: &[f64],
    error: &[f64],
    basis: ContinuumBasis,
    poly_order: usize,
    v_min_kms: f64,
    v_max_kms: f64,
    sigma_clip_low: f64,
    sigma_clip_high: f64,
    max_clip_iters: usize,
) -> (Vec<f64>, Vec<bool>, ContinuumFitSummary) {
    let n = vel.len();
    let v_lo = vel.first().copied().unwrap_or(-1.0);
    let v_hi = vel.last().copied().unwrap_or(1.0);
    let v_span = (v_hi - v_lo).abs().max(1e-6);

    // Rescale flux and error by a positive characteristic scale (O(N) median selection)
    // so internal regularization and positivity floors are dimensionless and preserve
    // physical CGS f_lambda spectra (~1e-16 .. 1e-13 erg/s/cm^2/A).
    let flux_scale = {
        let mut pos: Vec<f64> = flux
            .iter()
            .copied()
            .filter(|f| f.is_finite() && *f > 0.0)
            .collect();
        if !pos.is_empty() {
            let mid = pos.len() / 2;
            let (_, med, _) = pos.select_nth_unstable_by(mid, f64::total_cmp);
            med.max(1e-300)
        } else {
            let mut mag: Vec<f64> = flux
                .iter()
                .copied()
                .filter(|f| f.is_finite() && *f != 0.0)
                .map(|f| f.abs())
                .collect();
            if !mag.is_empty() {
                let mid = mag.len() / 2;
                let (_, med, _) = mag.select_nth_unstable_by(mid, f64::total_cmp);
                med.max(1e-300)
            } else {
                1.0
            }
        }
    };
    let inv_flux_scale = 1.0 / flux_scale;
    let scaled_flux: Vec<f64> = flux.iter().map(|&f| f * inv_flux_scale).collect();
    let scaled_error: Vec<f64> = error.iter().map(|&e| e * inv_flux_scale).collect();

    // Precompute polynomial basis rows and inverse variances once across all clipping iterations
    let two_over_v_span = 2.0 / v_span;
    let basis_rows: Vec<[f64; MAX_CONTINUUM_DIM]> = vel
        .iter()
        .map(|&v| {
            let xn = ((v - v_lo) * two_over_v_span - 1.0).clamp(-1.0, 1.0);
            eval_ortho_basis_array(basis, poly_order, xn)
        })
        .collect();
    let inv_var: Vec<f64> = scaled_error
        .iter()
        .map(|&e| 1.0 / (e * e).max(1e-12))
        .collect();

    // Initial mask: exclude the absorption velocity window [v_min_kms, v_max_kms].
    let mut mask: Vec<bool> = vel
        .iter()
        .map(|&v| v < v_min_kms || v > v_max_kms)
        .collect();

    let min_needed = poly_order + 2;
    let mut n_unmasked = mask.iter().filter(|&&m| m).count();
    if n_unmasked < min_needed {
        // Fallback: use all pixels if the window covers almost the entire slice
        mask.fill(true);
        n_unmasked = n;
    }

    let initial_continuum_candidates = n_unmasked;
    let m_dim = poly_order + 1;
    let mut coeffs = [0.0; MAX_CONTINUUM_DIM];
    let mut continuum = vec![1.0; n];
    let mut scratch_clip: Vec<usize> = Vec::with_capacity(32);
    let mut iters_used = 0usize;

    for iter in 0..max_clip_iters {
        iters_used = iter + 1;
        let mut ata = [[0.0; MAX_CONTINUUM_DIM]; MAX_CONTINUUM_DIM];
        let mut atb = [0.0; MAX_CONTINUUM_DIM];

        for i in 0..n {
            if !mask[i] {
                continue;
            }
            let w = inv_var[i];
            let wf = w * scaled_flux[i];
            let phi = &basis_rows[i];
            for r in 0..m_dim {
                let pr = phi[r];
                atb[r] += wf * pr;
                let w_pr = w * pr;
                for c in r..m_dim {
                    ata[r][c] += w_pr * phi[c];
                }
            }
        }
        // Mirror upper triangle and add tiny Tikhonov ridge for numerical stability
        for r in 0..m_dim {
            for c in 0..r {
                ata[r][c] = ata[c][r];
            }
            ata[r][r] += 1e-12;
        }

        if let Some(solved) = solve_linear_system_small(ata, atb, m_dim) {
            coeffs = solved;
        } else {
            let mean_f = scaled_flux.iter().copied().sum::<f64>() / (n.max(1) as f64);
            coeffs = [0.0; MAX_CONTINUUM_DIM];
            coeffs[0] = if mean_f.is_finite() && mean_f.abs() > 1e-6 {
                mean_f
            } else {
                1.0
            };
        }

        for i in 0..n {
            let phi = &basis_rows[i];
            let mut cval = 0.0;
            for k in 0..m_dim {
                cval += phi[k] * coeffs[k];
            }
            continuum[i] = if cval.is_finite() && cval > 1e-6 {
                cval
            } else {
                1e-6
            };
        }

        // Compute residual mean & variance in-place on currently unmasked pixels (zero allocation)
        if n_unmasked <= min_needed {
            break;
        }
        let mut sum_r = 0.0;
        for i in 0..n {
            if mask[i] {
                sum_r += scaled_flux[i] - continuum[i];
            }
        }
        let mean_r = sum_r / (n_unmasked as f64);
        let mut sum_sq = 0.0;
        for i in 0..n {
            if mask[i] {
                let d = (scaled_flux[i] - continuum[i]) - mean_r;
                sum_sq += d * d;
            }
        }
        let var_r = sum_sq / ((n_unmasked - 1).max(1) as f64);
        let std_r = var_r.sqrt().max(1e-9);

        // Collect newly clipped indices once per iteration (avoids duplicate residual scan)
        scratch_clip.clear();
        for i in 0..n {
            if !mask[i] {
                continue;
            }
            let r = scaled_flux[i] - continuum[i];
            let scale = std_r.max(scaled_error[i]);
            if r < -sigma_clip_low * scale || r > sigma_clip_high * scale {
                scratch_clip.push(i);
            }
        }

        let newly_clipped = scratch_clip.len();
        if newly_clipped == 0 || n_unmasked.saturating_sub(newly_clipped) < min_needed {
            break;
        }
        for &idx in &scratch_clip {
            mask[idx] = false;
        }
        n_unmasked -= newly_clipped;
    }

    // Final continuum quality metrics (computed in dimensionless scaled units)
    let mut sum_sq_norm = 0.0;
    let mut chi2 = 0.0;
    let mut n_used = 0usize;
    for i in 0..n {
        if mask[i] {
            let diff = scaled_flux[i] - continuum[i];
            let rel = diff / continuum[i].max(1e-6);
            sum_sq_norm += rel * rel;
            let z = diff / scaled_error[i].max(1e-9);
            chi2 += z * z;
            n_used += 1;
        }
    }
    let dof = n_used.saturating_sub(m_dim).max(1) as f64;
    let continuum_rms = if n_used > 0 {
        (sum_sq_norm / (n_used as f64)).sqrt()
    } else {
        0.0
    };
    let continuum_chi2_red = chi2 / dof;
    let n_clipped_pixels = initial_continuum_candidates.saturating_sub(n_used);

    // Rescale continuum and polynomial coefficients back to physical flux units
    for c in &mut continuum {
        *c *= flux_scale;
    }
    let summary = ContinuumFitSummary {
        basis,
        poly_order,
        poly_coeffs: coeffs[..m_dim]
            .iter()
            .map(|&c| sanitize_finite(c * flux_scale, 0.0))
            .collect(),
        sigma_clip_low,
        sigma_clip_high,
        clip_iterations_used: iters_used,
        n_continuum_pixels: n_used,
        n_clipped_pixels,
        continuum_rms: sanitize_finite(continuum_rms, 0.0),
        continuum_chi2_red: sanitize_finite(continuum_chi2_red, 1.0),
    };

    (continuum, mask, summary)
}

/// Local velocity step `dv[i]` on velocity grid `vel` (avoids allocating a temporary `dv` Vec).
#[inline]
fn velocity_step_at(vel: &[f64], i: usize) -> f64 {
    let n = vel.len();
    let step = if i == 0 && n > 1 {
        (vel[1] - vel[0]).abs()
    } else if i + 1 == n && n > 1 {
        (vel[n - 1] - vel[n - 2]).abs()
    } else if n > 2 {
        0.5 * (vel[i + 1] - vel[i - 1]).abs()
    } else {
        1.0
    };
    step.max(1e-6)
}

/// Measure rest-frame equivalent width `W_r`, AODM column density `log10 N`,
/// centroid velocity, `v_90`, velocity dispersion, and asymmetry within `[v_min, v_max]`.
#[allow(clippy::too_many_arguments)]
fn measure_ew_aodm_kinematics(
    vel: &[f64],
    norm_flux: &[f64],
    norm_err: &[f64],
    continuum_mask: &[bool],
    rest_wavelength_a: f64,
    f_osc: f64,
    v_min_kms: f64,
    v_max_kms: f64,
) -> (AbsorptionMeasurements, Vec<f64>, Vec<f64>) {
    let n = vel.len();
    let mut tau_a_profile = Vec::with_capacity(n);
    let mut n_a_profile = Vec::with_capacity(n);
    let aodm_prefactor = AODM_CONSTANT / (f_osc * rest_wavelength_a);
    let rest_over_c = rest_wavelength_a / C_KMS;

    let mut n_win = 0usize;
    let mut ew_a = 0.0;
    let mut ew_var_a = 0.0;
    let mut col_n_raw = 0.0;
    let mut col_n_var_raw = 0.0;
    let mut max_tau_a = 0.0_f64;
    let mut sat_count = 0usize;

    // Centroid velocity, S/N, and cumulative optical-depth accumulators fused into one pass
    let mut cent_num = 0.0;
    let mut cent_den = 0.0;
    let mut snr_sum = 0.0;
    let mut snr_count = 0usize;
    let mut win_indices: Vec<usize> = Vec::with_capacity(n);
    let mut cum_tau: Vec<f64> = Vec::with_capacity(n);
    let mut running_tau = 0.0;

    // Single fused pass computes -ln(f_clamped) once per pixel for both profile arrays and window integration.
    for i in 0..n {
        let err_i = norm_err[i];
        let flux_i = norm_flux[i];
        let floor = err_i.clamp(0.01, 0.5);
        let f_clamped = flux_i.clamp(floor, 1.5);
        // Allow signed apparent optical depth tau_a = -ln(f_clamped) during integration so
        // continuum noise fluctuations cancel unbiasedly rather than rectifying into a positive bias.
        let tau_signed = -f_clamped.ln();
        let tau_pos = sanitize_finite(tau_signed.max(0.0), 0.0);
        tau_a_profile.push(tau_pos);
        n_a_profile.push(sanitize_finite(aodm_prefactor * tau_pos, 0.0));

        if continuum_mask[i] && err_i > 1e-9 {
            snr_sum += flux_i.abs() / err_i;
            snr_count += 1;
        }

        let v = vel[i];
        if v < v_min_kms || v > v_max_kms {
            continue;
        }
        let dv_i = velocity_step_at(vel, i);
        n_win += 1;
        win_indices.push(i);
        running_tau += tau_pos * dv_i;
        cum_tau.push(running_tau);

        let dlam_rest = dv_i * rest_over_c;
        let depth = 1.0 - flux_i;
        ew_a += depth * dlam_rest;
        let ew_term = err_i * dlam_rest;
        ew_var_a += ew_term * ew_term;

        if flux_i <= floor {
            sat_count += 1;
        }
        if tau_signed > max_tau_a {
            max_tau_a = tau_signed;
        }
        let sigma_tau = (err_i / f_clamped).min(5.0);
        col_n_raw += tau_signed * dv_i;
        let cn_sig = sigma_tau * dv_i;
        col_n_var_raw += cn_sig * cn_sig;

        let w_pos = depth.max(0.0) * dv_i;
        cent_num += v * w_pos;
        cent_den += w_pos;
    }
    let col_n = aodm_prefactor * col_n_raw;
    let col_n_var = (aodm_prefactor * aodm_prefactor) * col_n_var_raw;

    let ew_err_a = ew_var_a.sqrt();
    let ew_ma = ew_a * 1_000.0;
    let ew_err_ma = ew_err_a * 1_000.0;
    let ew_3sigma_ma = 3.0 * ew_err_ma;
    let ew_snr = if ew_err_a > 1e-12 {
        ew_a / ew_err_a
    } else {
        0.0
    };

    let col_n_err = col_n_var.sqrt();
    let col_n_3sigma = (3.0 * col_n_err).max(1.0);
    let log_n_aodm = if col_n > 1.0 {
        col_n.log10()
    } else {
        col_n_3sigma.log10()
    };
    let log_n_aodm_err = if col_n > 1.0 && col_n_err > 0.0 {
        (col_n_err / (col_n * std::f64::consts::LN_10)).min(2.0)
    } else {
        0.0
    };
    let log_n_3sigma = col_n_3sigma.log10();

    // Centroid velocity & uncertainty
    let v_centroid_kms = if cent_den > 1e-9 {
        cent_num / cent_den
    } else {
        0.5 * (v_min_kms + v_max_kms)
    };
    let mut cent_err_var = 0.0;
    if cent_den > 1e-9 {
        let inv_cent_den = 1.0 / cent_den;
        for &i in &win_indices {
            let dv_i = velocity_step_at(vel, i);
            let d = (vel[i] - v_centroid_kms) * norm_err[i] * dv_i * inv_cent_den;
            cent_err_var += d * d;
        }
    }
    let v_centroid_err_kms = cent_err_var.sqrt().min((v_max_kms - v_min_kms).abs());

    // Cumulative optical depth percentiles via O(log N) binary search on pixel edges:
    // cum_tau[k] is the cumulative integral up to the right edge of pixel k (vel[i] + 0.5*dv_i),
    // and c0 = cum_tau[k - 1] (or 0 for k == 0) is the integral up to its left edge (vel[i] - 0.5*dv_i).
    let total_tau = running_tau;

    let interp_percentile = |frac: f64| -> f64 {
        if win_indices.is_empty() || total_tau <= 1e-12 {
            return 0.5 * (v_min_kms + v_max_kms);
        }
        let target = (frac * total_tau).clamp(0.0, total_tau);
        let k = cum_tau.partition_point(|&c| c < target);
        if k >= cum_tau.len() {
            let last_idx = *win_indices.last().unwrap();
            let dv_last = velocity_step_at(vel, last_idx);
            return vel[last_idx] + 0.5 * dv_last;
        }
        let c0 = if k == 0 { 0.0 } else { cum_tau[k - 1] };
        let c1 = cum_tau[k];
        let t = if (c1 - c0).abs() > 1e-12 {
            ((target - c0) / (c1 - c0)).clamp(0.0, 1.0)
        } else {
            0.5
        };
        let idx = win_indices[k];
        let dv_i = velocity_step_at(vel, idx);
        let v_left = vel[idx] - 0.5 * dv_i;
        v_left + t * dv_i
    };

    let v_05_kms = interp_percentile(0.05);
    let v_50_kms = interp_percentile(0.50);
    let v_95_kms = interp_percentile(0.95);
    let v_90_kms = (v_95_kms - v_05_kms).max(0.0);

    // Optical-depth-weighted velocity dispersion sigma_v
    let v_dispersion_kms = if total_tau > 1e-12 {
        let inv_total_tau = 1.0 / total_tau;
        let mean_v: f64 = win_indices
            .iter()
            .map(|&i| vel[i] * tau_a_profile[i] * velocity_step_at(vel, i))
            .sum::<f64>()
            * inv_total_tau;
        let var_v: f64 = win_indices
            .iter()
            .map(|&i| {
                let dv_v = vel[i] - mean_v;
                dv_v * dv_v * tau_a_profile[i] * velocity_step_at(vel, i)
            })
            .sum::<f64>()
            * inv_total_tau;
        var_v.max(0.0).sqrt()
    } else {
        0.0
    };

    let v_asymmetry = if v_90_kms > 1e-6 {
        ((v_95_kms + v_05_kms - 2.0 * v_50_kms) / v_90_kms).clamp(-1.0, 1.0)
    } else {
        0.0
    };

    let measured_snr = if snr_count == 0 {
        0.0
    } else {
        snr_sum / (snr_count as f64)
    };

    let measurements = AbsorptionMeasurements {
        v_min_kms: sanitize_finite(v_min_kms, -150.0),
        v_max_kms: sanitize_finite(v_max_kms, 150.0),
        n_window_pixels: n_win,
        ew_rest_a: sanitize_finite(ew_a, 0.0),
        ew_rest_err_a: sanitize_finite(ew_err_a, 0.0),
        ew_rest_ma: sanitize_finite(ew_ma, 0.0),
        ew_rest_err_ma: sanitize_finite(ew_err_ma, 0.0),
        ew_rest_3sigma_ma: sanitize_finite(ew_3sigma_ma, 0.0),
        ew_snr: sanitize_finite(ew_snr, 0.0),
        col_density_aodm_cm2: sanitize_finite(col_n, 0.0),
        col_density_aodm_err_cm2: sanitize_finite(col_n_err, 0.0),
        log_n_aodm: sanitize_finite(log_n_aodm, 0.0),
        log_n_aodm_err: sanitize_finite(log_n_aodm_err, 0.0),
        log_n_3sigma: sanitize_finite(log_n_3sigma, 0.0),
        max_tau_a: sanitize_finite(max_tau_a, 0.0),
        saturated_pixel_count: sat_count,
        is_saturated: sat_count > 0,
        v_centroid_kms: sanitize_finite(v_centroid_kms, 0.0),
        v_centroid_err_kms: sanitize_finite(v_centroid_err_kms, 0.0),
        v_05_kms: sanitize_finite(v_05_kms, 0.0),
        v_50_kms: sanitize_finite(v_50_kms, 0.0),
        v_95_kms: sanitize_finite(v_95_kms, 0.0),
        v_90_kms: sanitize_finite(v_90_kms, 0.0),
        v_dispersion_kms: sanitize_finite(v_dispersion_kms, 0.0),
        v_asymmetry: sanitize_finite(v_asymmetry, 0.0),
        measured_snr: sanitize_finite(measured_snr, 0.0),
    };

    (measurements, tau_a_profile, n_a_profile)
}

fn format_py_float_array(values: &[f64], precision: usize) -> String {
    let mut out = String::from("np.array([\n");
    for (idx, &v) in values.iter().enumerate() {
        if idx % 8 == 0 {
            out.push_str("    ");
        }
        let clean = sanitize_finite(v, 0.0);
        out.push_str(&format!("{clean:.precision$}"));
        if idx + 1 < values.len() {
            out.push_str(", ");
        }
        if idx % 8 == 7 || idx + 1 == values.len() {
            out.push('\n');
        }
    }
    out.push_str("], dtype=float)");
    out
}

/// Generate a canonical reproducible `run_rbcodes.py` script for `rongmon/rbcodes`
/// populated with the exact analyzed spectrum (synthetic or user-supplied).
pub fn generate_run_rbcodes_py(req: &RbcodesToolkitRequest) -> String {
    let (wave, flux, error) = if let Some(custom) = &req.custom_spectrum {
        (
            custom.wavelength_obs_a.clone(),
            custom.flux.clone(),
            custom.error.clone(),
        )
    } else {
        generate_synthetic_spectrum(req)
    };
    generate_run_rbcodes_py_with_spectrum(req, &wave, &flux, &error)
}

fn generate_run_rbcodes_py_with_spectrum(
    req: &RbcodesToolkitRequest,
    wave: &[f64],
    raw_flux: &[f64],
    raw_error: &[f64],
) -> String {
    let basis_note = if req.continuum_basis == ContinuumBasis::Chebyshev {
        "# Note: HaloSight Analytical Preview used Chebyshev; rbcodes 3.x non-interactive\n# fit_continuum uses Legendre polynomials (Legendre=<order>).\n"
    } else {
        ""
    };
    let wave_py = format_py_float_array(wave, 5);
    let flux_py = format_py_float_array(raw_flux, 6);
    let err_py = format_py_float_array(raw_error, 6);
    format!(
        r#"#!/usr/bin/env python3
"""Canonical rongmon/rbcodes CGM Absorption-Line Spectroscopy Script.

Generated by HaloSight Dual-Engine rbcodes Toolkit
Preset: {preset} | Instrument: {inst} (R = {r:.0})
Transition: {trans} (lambda_0 = {lam:.4} A, f_osc = {fosc:.5}, z_abs = {z:.5})
"""

import numpy as np
from rbcodes.GUIs.rb_spec import rb_spec

# 1. Exact analyzed 1D spectrum (observed wavelength [A], flux, 1-sigma error)
# To analyze your own FITS/ASCII spectrum instead, replace with:
#   spec = rb_spec.from_file("spectrum.fits", filetype="fits")
wave = {wave_py}
flux = {flux_py}
error = {err_py}

spec = rb_spec.from_data(wave, flux, error)

# 2. Shift absorber to rest-frame velocity around transition
spec.shift_spec({z:.5})
spec.slice_spec(
    {lam:.4},
    -{half_w:.1},
    {half_w:.1},
    use_vel=True,
)

# 3. Fit continuum with Legendre polynomial (degree={order}) & weights (rbcodes 3.x API)
{basis_note}spec.fit_continuum(
    mask=[{vmin:.1}, {vmax:.1}],
    Legendre={order},
    use_weights=True,
)

# 4. Measure rest-frame equivalent width W_r, AODM log10(N), centroid velocity, and v_90
# Note: rbcodes 3.x compute_EW draws f_osc from its built-in atomic line list
# (requested f_osc = {fosc:.5}; inspect spec.fval after compute_EW if using custom f_osc).
spec.compute_EW(
    {lam:.4},
    vmin={vmin:.1},
    vmax={vmax:.1},
    SNR=True,
)

print(f"W_r       = {{spec.W * 1e3:.1f}} +/- {{spec.W_e * 1e3:.1f}} mA")
print(f"log10(N)  = {{spec.logN:.2f}} +/- {{spec.logN_e:.2f}} cm^-2 (AODM)")
print(f"v_cent    = {{spec.vel_centroid:.1f}} km/s")
print(f"v_90      = {{getattr(spec, 'v90', np.nan):.1f}} km/s")
"#,
        preset = req.preset_id,
        inst = req.instrument.display_name(),
        r = req.instrument.resolving_power(),
        trans = req.transition_name,
        lam = req.rest_wavelength_a,
        fosc = req.f_osc,
        z = req.z_abs,
        wave_py = wave_py,
        flux_py = flux_py,
        err_py = err_py,
        half_w = req.slice_half_width_kms,
        basis_note = basis_note,
        order = req.poly_order,
        vmin = req.v_min_kms,
        vmax = req.v_max_kms,
    )
}

/// Canonical BibTeX citations for rbcodes, AODM (Savage & Sembach 1991), and v_90 (Prochaska & Wolfe 1997).
pub fn rbcodes_bibtex() -> String {
    r#"@misc{Bordoloi2022rbcodes,
  author       = {Bordoloi, Rongmon and Clark, Andrew and Tejos, Nicolas},
  title        = {rbcodes: Python tools for absorption line spectroscopy of the CGM and IGM},
  howpublished = {GitHub Repository, \url{https://github.com/rongmon/rbcodes}},
  year         = {2022}
}

@article{Savage1991AODM,
  author  = {Savage, Blair D. and Sembach, Kenneth R.},
  title   = {The Analysis of Apparent Optical Depth Profiles for Interstellar Absorption Lines},
  journal = {ApJ},
  year    = {1991},
  volume  = {379},
  pages   = {245--259},
  doi     = {10.1086/170498}
}

@article{Prochaska1997v90,
  author  = {Prochaska, Jason X. and Wolfe, Arthur M.},
  title   = {On the Kinematics of the Damped Lyalpha Protogalaxies},
  journal = {ApJ},
  year    = {1997},
  volume  = {487},
  number  = {1},
  pages   = {73--92},
  doi     = {10.1086/304591}
}"#
    .to_string()
}

/// Resolve the default Python executable when no managed env path is supplied by the caller.
/// Checks `CGS_PYTHON`, active `VIRTUAL_ENV`, active `CONDA_PREFIX`, then falls back to `python3`.
fn resolve_default_python_executable() -> String {
    if let Ok(explicit) = std::env::var("CGS_PYTHON") {
        let trimmed = explicit.trim();
        if !trimmed.is_empty() {
            return trimmed.to_string();
        }
    }
    for env_var in ["VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(prefix) = std::env::var(env_var) {
            let trimmed = prefix.trim();
            if !trimmed.is_empty() {
                let candidate = PathBuf::from(trimmed).join("bin").join("python");
                if candidate.is_file() {
                    return candidate.to_string_lossy().into_owned();
                }
                let candidate3 = PathBuf::from(trimmed).join("bin").join("python3");
                if candidate3.is_file() {
                    return candidate3.to_string_lossy().into_owned();
                }
            }
        }
    }
    "python3".to_string()
}

/// Scrub sensitive credentials from subprocess environments and, when running inside a
/// managed `uv` environment, isolate Python from host `PYTHONPATH` / user-site packages.
fn prepare_rbcodes_subprocess(cmd: &mut Command, isolate_managed_env: bool) {
    const SECRET_KEYS: &[&str] = &[
        "ANTHROPIC_API_KEY",
        "OPENAI_API_KEY",
        "GEMINI_API_KEY",
        "GOOGLE_API_KEY",
        "MISTRAL_API_KEY",
        "OPENROUTER_API_KEY",
        "GITHUB_TOKEN",
        "GH_TOKEN",
        "AWS_SECRET_ACCESS_KEY",
        "AWS_SESSION_TOKEN",
        "CGS_API_TOKEN",
        "CGS_AUTH_TOKEN",
        "DATABASE_URL",
    ];
    for key in SECRET_KEYS {
        cmd.env_remove(key);
    }
    if isolate_managed_env {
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
}

/// Probe local Python environment for optional `rbcodes` / `linetools` / `astropy` / `scipy` bridge.
/// Cached for 60s and strictly bounded in timeout and output bytes via `subprocess_probe`.
/// Never exposes raw host filesystem paths.
pub fn detect_local_rbcodes_bridge() -> RbcodesBridgeStatus {
    detect_local_rbcodes_bridge_with_python(None, false)
}

/// Probe a specific Python executable (e.g. HaloSight's managed `cgm` env) for `rbcodes`.
/// Cached per `(python_exe, isolate_managed_env)` for 60s. Never exposes raw host paths.
pub fn detect_local_rbcodes_bridge_with_python(
    python_exe: Option<&str>,
    isolate_managed_env: bool,
) -> RbcodesBridgeStatus {
    let resolved_py = python_exe
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .map(ToOwned::to_owned)
        .unwrap_or_else(resolve_default_python_executable);
    let cache_key = (resolved_py.clone(), isolate_managed_env);

    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, cached)) = guard.get(&cache_key) {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let status = probe_local_rbcodes_uncached_for(&resolved_py, isolate_managed_env);
    if let Ok(mut guard) = cache.lock() {
        guard.insert(cache_key, (Instant::now(), status.clone()));
    }
    status
}

/// Uncached probe against a specific Python executable. Requires `import rbcodes` to
/// succeed and `rbcodes.GUIs.rb_spec` to exist before reporting `rbcodes` ready.
pub fn probe_local_rbcodes_uncached_for(
    python_exe: &str,
    isolate_managed_env: bool,
) -> RbcodesBridgeStatus {
    let probe_script = r#"
import importlib.util, json
def has(pkg):
    return importlib.util.find_spec(pkg) is not None
rb_ver = None
rb_ok = False
if has("rbcodes"):
    try:
        import rbcodes
        rb_ok = has("rbcodes.GUIs.rb_spec")
        rb_ver = getattr(rbcodes, "__version__", "installed") if rb_ok else None
    except Exception:
        rb_ok = False
        rb_ver = None
print(json.dumps({
    "rbcodes": rb_ok,
    "rbcodes_version": rb_ver,
    "linetools": has("linetools"),
    "astropy": has("astropy"),
    "scipy": has("scipy"),
}))
"#;

    let mut cmd = Command::new(python_exe);
    cmd.args(["-c", probe_script]);
    prepare_rbcodes_subprocess(&mut cmd, isolate_managed_env);

    let probed = crate::subprocess_probe::run_bounded_command_timeout(
        &mut cmd,
        PROBE_TIMEOUT,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
    );

    if let Ok(output) = probed {
        if output.status.success() {
            if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                let rbcodes_ok = val["rbcodes"].as_bool().unwrap_or(false);
                let rbcodes_ver = if rbcodes_ok {
                    val["rbcodes_version"].as_str().map(ToOwned::to_owned)
                } else {
                    None
                };
                let linetools_ok = val["linetools"].as_bool().unwrap_or(false);
                let astropy_ok = val["astropy"].as_bool().unwrap_or(false);
                let scipy_ok = val["scipy"].as_bool().unwrap_or(false);
                return RbcodesBridgeStatus {
                    toolkit: "rbcodes".to_string(),
                    native_available: true,
                    native_engine_label:
                        "Analytical Preview (Rust rbcodes Continuum/AODM/v90 Engine)".to_string(),
                    python_bridge_available: rbcodes_ok,
                    rbcodes_installed: rbcodes_ok,
                    rbcodes_version: rbcodes_ver,
                    linetools_installed: linetools_ok,
                    astropy_installed: astropy_ok,
                    scipy_installed: scipy_ok,
                    install_command: "pip install git+https://github.com/rongmon/rbcodes.git"
                        .to_string(),
                    notes: if rbcodes_ok {
                        "Local Python rbcodes bridge detected alongside Rust Analytical Preview."
                            .to_string()
                    } else {
                        "Running on Rust Analytical Preview (install rongmon/rbcodes in the managed cgm environment for upstream Python execution)."
                            .to_string()
                    },
                };
            }
        }
    }

    RbcodesBridgeStatus {
        toolkit: "rbcodes".to_string(),
        native_available: true,
        native_engine_label: "Analytical Preview (Rust rbcodes Continuum/AODM/v90 Engine)"
            .to_string(),
        python_bridge_available: false,
        rbcodes_installed: false,
        rbcodes_version: None,
        linetools_installed: false,
        astropy_installed: false,
        scipy_installed: false,
        install_command: "pip install git+https://github.com/rongmon/rbcodes.git".to_string(),
        notes: "Running on Rust Analytical Preview (Python rbcodes bridge not installed)."
            .to_string(),
    }
}

#[derive(Debug, Deserialize)]
struct PythonRbcodesBridgeOutput {
    ew_rest_a: f64,
    ew_rest_err_a: f64,
    log_n_aodm: f64,
    log_n_aodm_err: f64,
    v_centroid_kms: Option<f64>,
    v_90_kms: Option<f64>,
    #[serde(default)]
    v_05_kms: Option<f64>,
    #[serde(default)]
    v_50_kms: Option<f64>,
    #[serde(default)]
    v_95_kms: Option<f64>,
    /// Oscillator strength rbcodes took from its own line list (it ignores the request's f).
    fval: Option<f64>,
    /// Rest wavelength (A) of the line-list transition rbcodes matched with method='closest'.
    trans_wave: Option<f64>,
}

/// rbcodes slices and integrates around the *closest* line in its own list (its C IV 1548 is
/// 1548.195 A, not 1548.204 A). Its result stands for the requested line only when that line sits
/// within one mean pixel of it, i.e. the data cannot tell the two apart.
fn rbcodes_line_matches(
    trans_wave: Option<f64>,
    rest_wavelength_a: f64,
    velocity_kms: &[f64],
) -> bool {
    let (Some(first), Some(last), Some(w)) =
        (velocity_kms.first(), velocity_kms.last(), trans_wave)
    else {
        return false;
    };
    if velocity_kms.len() < 2 {
        return false;
    }
    let dv_pix_kms = (last - first).abs() / (velocity_kms.len() - 1) as f64;
    ((w - rest_wavelength_a) / rest_wavelength_a).abs() * C_KMS <= dv_pix_kms
}

/// rb_spec.compute_EW uses the f-value of the matched line in its own list, so its column density
/// matches the request only when that f equals `f_osc`. It reports logN = 0 for a non-detection
/// (N <= 0), which is a sentinel, not a value.
fn rbcodes_log_n_usable(fval: Option<f64>, f_osc: f64, log_n: f64) -> bool {
    fval == Some(f_osc) && log_n > 0.0
}

/// Attempt to execute the local Python `rbcodes` bridge on the exact analyzed spectrum.
/// Returns `Some(output)` only when `rbcodes` runs cleanly and produces finite measurements.
/// Enforces bounded concurrency (`MAX_CONCURRENT_BRIDGE_PROCS`), secret scrubbing, and
/// managed-env isolation.
fn try_run_python_rbcodes_bridge(
    req: &RbcodesToolkitRequest,
    wave: &[f64],
    raw_flux: &[f64],
    raw_error: &[f64],
    python_exe: &str,
    isolate_managed_env: bool,
) -> Option<PythonRbcodesBridgeOutput> {
    let _slot = BridgeConcurrencyGuard::acquire();
    let payload = serde_json::json!({
        "wave": wave,
        "flux": raw_flux,
        "error": raw_error,
        "z_abs": req.z_abs,
        "rest_wavelength_a": req.rest_wavelength_a,
        "f_osc": req.f_osc,
        "v_min_kms": req.v_min_kms,
        "v_max_kms": req.v_max_kms,
        "slice_half_width_kms": req.slice_half_width_kms,
        "poly_order": req.poly_order,
        "is_legendre": req.continuum_basis == ContinuumBasis::Legendre,
    });
    let payload_bytes = serde_json::to_vec(&payload).ok()?;

    let bridge_script = r#"
import contextlib, json, math, sys
import numpy as np
from rbcodes.GUIs.rb_spec import rb_spec

cfg = json.load(sys.stdin)

# rbcodes prints progress to stdout; keep stdout for the JSON result only.
with contextlib.redirect_stdout(sys.stderr):
  spec = rb_spec.from_data(
      np.asarray(cfg["wave"], dtype=float),
      np.asarray(cfg["flux"], dtype=float),
      np.asarray(cfg["error"], dtype=float),
  )
  spec.shift_spec(float(cfg["z_abs"]))
  spec.slice_spec(
      float(cfg["rest_wavelength_a"]),
      -float(cfg["slice_half_width_kms"]),
      float(cfg["slice_half_width_kms"]),
      use_vel=True,
  )
  # rb_spec.fit_continuum takes the Legendre order as `Legendre=` (rbcodes 3.x); it has no
  # non-interactive Chebyshev fit, so the bridge is only called for the Legendre basis.
  spec.fit_continuum(
      mask=[float(cfg["v_min_kms"]), float(cfg["v_max_kms"])],
      Legendre=int(cfg["poly_order"]),
      use_weights=True,
  )
  spec.compute_EW(
      float(cfg["rest_wavelength_a"]),
      vmin=float(cfg["v_min_kms"]),
      vmax=float(cfg["v_max_kms"]),
      SNR=True,
  )
def opt_finite(val):
    try:
        f = float(val)
        return f if math.isfinite(f) else None
    except Exception:
        return None

out = {
    "ew_rest_a": float(spec.W),
    "ew_rest_err_a": float(spec.W_e),
    "log_n_aodm": float(spec.logN),
    "log_n_aodm_err": float(spec.logN_e),
    "v_centroid_kms": opt_finite(getattr(spec, "vel_centroid", None)),
    "v_90_kms": opt_finite(getattr(spec, "v90", None)),
    "v_05_kms": opt_finite(getattr(spec, "v05", None)),
    "v_50_kms": opt_finite(getattr(spec, "v50", None)),
    "v_95_kms": opt_finite(getattr(spec, "v95", None)),
    "fval": opt_finite(getattr(spec, "fval", None)),
    "trans_wave": opt_finite(getattr(spec, "trans_wave", None)),
}
print(json.dumps(out))
"#;

    let mut cmd = Command::new(python_exe);
    cmd.args(["-c", bridge_script]);
    prepare_rbcodes_subprocess(&mut cmd, isolate_managed_env);

    let probed = crate::subprocess_probe::run_bounded_command_with_stdin_timeout(
        &mut cmd,
        payload_bytes,
        Duration::from_secs(180),
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
    );

    let output = probed.ok()?;
    if !output.status.success() {
        return None;
    }
    let parsed: PythonRbcodesBridgeOutput = serde_json::from_slice(&output.stdout).ok()?;
    if !parsed.ew_rest_a.is_finite()
        || !parsed.ew_rest_err_a.is_finite()
        || !parsed.log_n_aodm.is_finite()
        || !parsed.log_n_aodm_err.is_finite()
    {
        return None;
    }
    Some(parsed)
}

/// Run the Dual-Engine rbcodes CGM spectroscopy toolkit.
///
/// Validates all inputs strictly, runs Legendre/Chebyshev sigma-clipped continuum fitting,
/// computes rest-frame equivalent width `W_r`, AODM column density `log10 N`, centroid velocity,
/// and `v_90` kinematics, and exports canonical `run_rbcodes.py` + BibTeX.
pub fn run_rbcodes_toolkit(req: &RbcodesToolkitRequest) -> Result<RbcodesToolkitResult, String> {
    run_rbcodes_toolkit_with_python(req, None, false)
}

/// Run the Dual-Engine rbcodes CGM spectroscopy toolkit using an explicit Python executable
/// (e.g. HaloSight's managed `cgm` uv environment) when `req.prefer_python_bridge` is enabled.
pub fn run_rbcodes_toolkit_with_python(
    req: &RbcodesToolkitRequest,
    python_exe: Option<&str>,
    isolate_managed_env: bool,
) -> Result<RbcodesToolkitResult, String> {
    validate_request(req)?;

    let (wave, raw_flux, raw_error) = if let Some(custom) = &req.custom_spectrum {
        (
            custom.wavelength_obs_a.clone(),
            custom.flux.clone(),
            custom.error.clone(),
        )
    } else {
        generate_synthetic_spectrum(req)
    };

    let lam_obs_center = req.rest_wavelength_a * (1.0 + req.z_abs);
    let velocity_kms: Vec<f64> = wave
        .iter()
        .map(|&w| sanitize_finite(C_KMS * (w - lam_obs_center) / lam_obs_center, 0.0))
        .collect();

    let (continuum_flux, continuum_mask, continuum_summary) = fit_continuum_sigma_clipped(
        &velocity_kms,
        &raw_flux,
        &raw_error,
        req.continuum_basis,
        req.poly_order,
        req.v_min_kms,
        req.v_max_kms,
        req.sigma_clip_low,
        req.sigma_clip_high,
        req.max_clip_iters,
    );

    let cont_floor = {
        let mut pos: Vec<f64> = continuum_flux
            .iter()
            .copied()
            .filter(|c| c.is_finite() && *c > 0.0)
            .collect();
        if pos.is_empty() {
            1e-6
        } else {
            pos.sort_by(|a, b| a.total_cmp(b));
            (pos[pos.len() / 2] * 1e-6).max(1e-300)
        }
    };
    let normalized_flux: Vec<f64> = raw_flux
        .iter()
        .zip(continuum_flux.iter())
        .map(|(&f, &c)| sanitize_finite(f / c.max(cont_floor), 1.0))
        .collect();
    let normalized_error: Vec<f64> = raw_error
        .iter()
        .zip(continuum_flux.iter())
        .map(|(&e, &c)| sanitize_finite((e / c.max(cont_floor)).max(1e-5), 0.05))
        .collect();

    let (mut measurements, tau_a_profile, n_a_profile) = measure_ew_aodm_kinematics(
        &velocity_kms,
        &normalized_flux,
        &normalized_error,
        &continuum_mask,
        req.rest_wavelength_a,
        req.f_osc,
        req.v_min_kms,
        req.v_max_kms,
    );

    let mut engine_used = "native_rust_rbcodes".to_string();
    let mut upstream_version = None;
    let mut log_n_from_rbcodes = false;
    let mut fallback_reason = None;
    if req.prefer_python_bridge && req.continuum_basis != ContinuumBasis::Legendre {
        fallback_reason = Some("upstream rb_spec fits only Legendre continua".to_string());
    } else if req.prefer_python_bridge {
        let resolved_py = python_exe
            .map(str::trim)
            .filter(|s| !s.is_empty())
            .map(ToOwned::to_owned)
            .unwrap_or_else(resolve_default_python_executable);
        let bridge =
            detect_local_rbcodes_bridge_with_python(Some(&resolved_py), isolate_managed_env);
        if !bridge.rbcodes_installed {
            fallback_reason = Some("rbcodes is not installed or did not import in time".to_string());
        } else {
            fallback_reason =
                Some("upstream rb_spec gave no measurement for this line and window".to_string());
            if let Some(py_out) = try_run_python_rbcodes_bridge(
                req,
                &wave,
                &raw_flux,
                &raw_error,
                &resolved_py,
                isolate_managed_env,
            )
            .filter(|o| rbcodes_line_matches(o.trans_wave, req.rest_wavelength_a, &velocity_kms))
            {
                measurements.ew_rest_a = sanitize_finite(py_out.ew_rest_a, measurements.ew_rest_a);
                measurements.ew_rest_err_a =
                    sanitize_finite(py_out.ew_rest_err_a.abs(), measurements.ew_rest_err_a);
                measurements.ew_rest_ma = measurements.ew_rest_a * 1_000.0;
                measurements.ew_rest_err_ma = measurements.ew_rest_err_a * 1_000.0;
                measurements.ew_rest_3sigma_ma = 3.0 * measurements.ew_rest_err_ma;
                measurements.ew_snr = if measurements.ew_rest_err_a > 1e-12 {
                    measurements.ew_rest_a / measurements.ew_rest_err_a
                } else {
                    0.0
                };
                // rb_spec.compute_EW uses the f-value of the nearest line in its own list, so its
                // column density only matches the request when that f-value equals req.f_osc.
                // Synchronize linear col_density_aodm_cm2 and its uncertainty with log_n_aodm.
                if rbcodes_log_n_usable(py_out.fval, req.f_osc, py_out.log_n_aodm) {
                    log_n_from_rbcodes = true;
                    measurements.log_n_aodm =
                        sanitize_finite(py_out.log_n_aodm, measurements.log_n_aodm);
                    measurements.log_n_aodm_err =
                        sanitize_finite(py_out.log_n_aodm_err.abs(), measurements.log_n_aodm_err);
                    let col_n = 10.0_f64.powf(measurements.log_n_aodm);
                    measurements.col_density_aodm_cm2 =
                        sanitize_finite(col_n, measurements.col_density_aodm_cm2);
                    measurements.col_density_aodm_err_cm2 = sanitize_finite(
                        col_n * std::f64::consts::LN_10 * measurements.log_n_aodm_err,
                        measurements.col_density_aodm_err_cm2,
                    );
                }
                if let Some(vc) = py_out.v_centroid_kms {
                    measurements.v_centroid_kms =
                        sanitize_finite(vc, measurements.v_centroid_kms);
                }
                if let Some(v50) = py_out.v_50_kms {
                    measurements.v_50_kms = sanitize_finite(v50, measurements.v_50_kms);
                }
                if let (Some(v05), Some(v95)) = (py_out.v_05_kms, py_out.v_95_kms) {
                    measurements.v_05_kms = sanitize_finite(v05, measurements.v_05_kms);
                    measurements.v_95_kms = sanitize_finite(v95, measurements.v_95_kms);
                    measurements.v_90_kms =
                        (measurements.v_95_kms - measurements.v_05_kms).max(0.0);
                } else if let Some(v90) = py_out.v_90_kms {
                    let v90_clean = sanitize_finite(v90.max(0.0), measurements.v_90_kms);
                    let mid = 0.5 * (measurements.v_05_kms + measurements.v_95_kms);
                    measurements.v_90_kms = v90_clean;
                    measurements.v_05_kms = mid - 0.5 * v90_clean;
                    measurements.v_95_kms = mid + 0.5 * v90_clean;
                }
                measurements.v_asymmetry = if measurements.v_90_kms > 1e-6 {
                    ((measurements.v_95_kms + measurements.v_05_kms
                        - 2.0 * measurements.v_50_kms)
                        / measurements.v_90_kms)
                        .clamp(-1.0, 1.0)
                } else {
                    0.0
                };
                engine_used = "python_rbcodes_bridge".to_string();
                upstream_version = bridge.rbcodes_version.clone();
                fallback_reason = None;
            }
        }
    }

    let run_rbcodes_py = generate_run_rbcodes_py_with_spectrum(req, &wave, &raw_flux, &raw_error);

    Ok(RbcodesToolkitResult {
        preset_id: req.preset_id.clone(),
        engine_used,
        upstream_version,
        log_n_from_rbcodes,
        fallback_reason,
        instrument: instrument_info(req.instrument),
        available_instruments: all_instrument_presets(),
        transition_name: req.transition_name.clone(),
        rest_wavelength_a: req.rest_wavelength_a,
        f_osc: req.f_osc,
        gamma_s_inv: req.gamma_s_inv,
        z_abs: req.z_abs,
        continuum: continuum_summary,
        measurements,
        wavelength_obs_a: wave,
        velocity_kms,
        raw_flux,
        raw_error,
        continuum_flux,
        normalized_flux,
        normalized_error,
        continuum_mask,
        tau_a_profile,
        n_a_profile,
        run_rbcodes_py,
        bibtex: rbcodes_bibtex(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn rbcodes_bridge_gates_line_match_and_log_n() {
        let grid = |step_a: f64| -> Vec<f64> {
            (0..801)
                .map(|i| C_KMS * (step_a * (i as f64 - 400.0)) / 1548.204)
                .collect()
        };
        // rbcodes' C IV 1548.195 vs the requested 1548.204 is 1.7 km/s.
        assert!(rbcodes_line_matches(Some(1548.195), 1548.204, &grid(0.01)));
        assert!(!rbcodes_line_matches(
            Some(1548.195),
            1548.204,
            &grid(0.002)
        ));
        assert!(!rbcodes_line_matches(None, 1548.204, &grid(0.01)));
        assert!(!rbcodes_line_matches(Some(1548.204), 1548.204, &[0.0]));
        assert!(rbcodes_log_n_usable(Some(0.1908), 0.1908, 13.6));
        assert!(!rbcodes_log_n_usable(Some(0.1908), 0.1899, 13.6));
        assert!(!rbcodes_log_n_usable(Some(0.1908), 0.1908, 0.0));
        assert!(!rbcodes_log_n_usable(None, 0.1908, 13.6));
    }

    #[test]
    fn default_cos_ovi_preset_recovers_aodm_and_kinematics() {
        let req = RbcodesToolkitRequest::default();
        let res = run_rbcodes_toolkit(&req).expect("default COS O VI preset should succeed");

        assert_eq!(res.preset_id, "cos_ovi_cgm");
        assert_eq!(res.instrument.id, "cos");
        assert_eq!(res.available_instruments.len(), 5);
        assert!(res.measurements.ew_rest_ma > 100.0);
        assert!(res.measurements.ew_snr > 5.0);
        // True total logN = log10(10^14.15 + 10^13.95) = 14.36
        assert!(
            (res.measurements.log_n_aodm - 14.36).abs() < 0.25,
            "expected logN ~ 14.36, got {}",
            res.measurements.log_n_aodm
        );
        assert!(res.measurements.v_90_kms > 50.0 && res.measurements.v_90_kms < 260.0);
        assert!(res.measurements.v_centroid_kms.abs() < 60.0);
        assert!(res.continuum.n_continuum_pixels > 40);
        assert!(res.run_rbcodes_py.contains("from rbcodes.GUIs.rb_spec import rb_spec"));
        assert!(res.bibtex.contains("Bordoloi2022rbcodes"));
    }

    #[test]
    fn all_five_instrument_presets_run_cleanly_with_finite_json() {
        for preset in [
            "cos_ovi_cgm",
            "hires_mgii_outflow",
            "uves_civ_highz",
            "muse_mgii_downbarrel",
            "jwst_hi_lya_highz",
        ] {
            let req = RbcodesToolkitRequest::from_preset(preset);
            let res = run_rbcodes_toolkit(&req)
                .unwrap_or_else(|e| panic!("preset {preset} failed: {e}"));
            let json_str = serde_json::to_string(&res).expect("JSON serialization must succeed");
            assert!(!json_str.contains("NaN"));
            assert!(!json_str.contains("Infinity"));
            assert!(res.measurements.ew_rest_ma > 20.0);
            assert!(res.measurements.log_n_aodm > 11.5);
            assert!(res.measurements.v_90_kms > 10.0);
        }
    }

    #[test]
    fn legendre_and_chebyshev_continuum_fits_agree_and_clip_outliers() {
        let mut req = RbcodesToolkitRequest::from_preset("hires_mgii_outflow");
        req.continuum_basis = ContinuumBasis::Legendre;
        let leg = run_rbcodes_toolkit(&req).expect("Legendre fit failed");

        req.continuum_basis = ContinuumBasis::Chebyshev;
        let cheb = run_rbcodes_toolkit(&req).expect("Chebyshev fit failed");

        assert!(
            (leg.measurements.ew_rest_ma - cheb.measurements.ew_rest_ma).abs() < 2.0,
            "Legendre ({}) and Chebyshev ({}) should agree closely",
            leg.measurements.ew_rest_ma,
            cheb.measurements.ew_rest_ma
        );
        assert!(
            (leg.measurements.log_n_aodm - cheb.measurements.log_n_aodm).abs() < 0.02
        );
    }

    #[test]
    fn custom_spectrum_input_with_outlier_spike_is_sigma_clipped() {
        let rest_lam = 1548.204;
        let z = 1.0;
        let center = rest_lam * (1.0 + z);
        let n = 120;
        let mut wave = Vec::with_capacity(n);
        let mut flux = Vec::with_capacity(n);
        let mut err = Vec::with_capacity(n);
        for i in 0..n {
            let v = -300.0 + (i as f64) * 5.0;
            wave.push(center * (1.0 + v / C_KMS));
            // Linear continuum 2.0 + 0.001*v with Gaussian absorption at v=0
            let cont = 2.0 + 0.0005 * v;
            let abs_prof = 1.0 - 0.55 * (-0.5 * (v / 25.0).powi(2)).exp();
            let mut f = cont * abs_prof;
            if i == 10 {
                // Cosmic ray spike in continuum region
                f += 4.0;
            }
            flux.push(f);
            err.push(0.05);
        }

        let req = RbcodesToolkitRequest {
            preset_id: "custom".to_string(),
            transition_name: "C IV 1548.20".to_string(),
            rest_wavelength_a: rest_lam,
            f_osc: 0.1899,
            z_abs: z,
            poly_order: 2,
            sigma_clip_low: 2.5,
            sigma_clip_high: 2.5,
            v_min_kms: -90.0,
            v_max_kms: 90.0,
            custom_spectrum: Some(CustomSpectrumInput {
                wavelength_obs_a: wave,
                flux,
                error: err,
            }),
            ..RbcodesToolkitRequest::default()
        };

        let res = run_rbcodes_toolkit(&req).expect("custom spectrum should succeed");
        assert!(
            !res.continuum_mask[10],
            "cosmic ray spike at pixel 10 must be sigma-clipped"
        );
        assert!(res.continuum.n_clipped_pixels >= 1);
        assert!(res.measurements.v_centroid_kms.abs() < 5.0);
        assert!(res.measurements.v_90_kms > 50.0 && res.measurements.v_90_kms < 120.0);
    }

    #[test]
    fn rejects_invalid_and_non_finite_inputs() {
        let bad = RbcodesToolkitRequest {
            v_min_kms: 100.0,
            v_max_kms: -100.0,
            ..Default::default()
        };
        assert!(run_rbcodes_toolkit(&bad).is_err());

        let bad_nan = RbcodesToolkitRequest {
            z_abs: f64::NAN,
            ..Default::default()
        };
        assert!(run_rbcodes_toolkit(&bad_nan).is_err());

        let bad_slug = RbcodesToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_rbcodes_toolkit(&bad_slug).is_err());

        let bad_order = RbcodesToolkitRequest {
            poly_order: 99,
            ..Default::default()
        };
        assert!(run_rbcodes_toolkit(&bad_order).is_err());

        // Window outside synthetic slice coverage must be rejected
        let bad_cov = RbcodesToolkitRequest {
            v_min_kms: -5_000.0,
            v_max_kms: 5_000.0,
            ..Default::default()
        };
        assert!(run_rbcodes_toolkit(&bad_cov).is_err());
    }

    #[test]
    fn partial_json_deserialization_inherits_selected_preset_defaults() {
        let req: RbcodesToolkitRequest = serde_json::from_str(
            r#"{"preset_id": "hires_mgii_outflow", "continuum_basis": "chebyshev"}"#,
        )
        .expect("partial JSON should deserialize");
        let expected = RbcodesToolkitRequest::from_preset("hires_mgii_outflow");
        assert_eq!(req.preset_id, "hires_mgii_outflow");
        assert_eq!(req.instrument, InstrumentPreset::Hires);
        assert_eq!(req.transition_name, expected.transition_name);
        assert!((req.rest_wavelength_a - expected.rest_wavelength_a).abs() < 1e-6);
        assert!((req.z_abs - expected.z_abs).abs() < 1e-6);
        assert_eq!(req.components.len(), expected.components.len());
        assert_eq!(req.continuum_basis, ContinuumBasis::Chebyshev);
    }

    #[test]
    fn flat_custom_spectrum_returns_zero_kinematic_width_and_embeds_spectrum_in_script() {
        let rest_lam = 1548.204;
        let z = 1.0;
        let center = rest_lam * (1.0 + z);
        let n = 80;
        let mut wave = Vec::with_capacity(n);
        let mut flux = Vec::with_capacity(n);
        let mut err = Vec::with_capacity(n);
        for i in 0..n {
            let v = -400.0 + (i as f64) * 10.0;
            wave.push(center * (1.0 + v / C_KMS));
            flux.push(1.0);
            err.push(0.05);
        }
        let req = RbcodesToolkitRequest {
            preset_id: "custom".to_string(),
            transition_name: "C IV 1548.20".to_string(),
            rest_wavelength_a: rest_lam,
            f_osc: 0.1899,
            z_abs: z,
            poly_order: 1,
            v_min_kms: -150.0,
            v_max_kms: 150.0,
            custom_spectrum: Some(CustomSpectrumInput {
                wavelength_obs_a: wave,
                flux,
                error: err,
            }),
            ..RbcodesToolkitRequest::default()
        };
        let res = run_rbcodes_toolkit(&req).expect("flat custom spectrum should succeed");
        assert!(
            res.measurements.v_90_kms.abs() < 1e-9,
            "expected zero v_90 for flat spectrum, got {}",
            res.measurements.v_90_kms
        );
        assert!(res.measurements.v_dispersion_kms.abs() < 1e-9);
        assert!(res.measurements.v_asymmetry.abs() < 1e-9);

        // Verify exported script embeds actual analyzed spectrum (not np.ones_like)
        let cos_res = run_rbcodes_toolkit(&RbcodesToolkitRequest::default()).unwrap();
        assert!(!cos_res.run_rbcodes_py.contains("np.ones_like(wave)"));
        assert!(cos_res.run_rbcodes_py.contains("flux = np.array(["));
    }

    #[test]
    fn damped_voigt_hjerting_uses_accurate_faddeeva_evaluator() {
        // Exact erfc(1) * exp(1) = 0.427583576... for H(a=1.0, u=0.0)
        let h_damped = voigt_hjerting(1.0, 0.0);
        assert!(
            (h_damped - 0.427_583_576).abs() < 1e-4,
            "expected H(1.0, 0.0) ~ 0.42758, got {h_damped}"
        );
        // Never relabels native output as verified bridge available
        let req = RbcodesToolkitRequest {
            prefer_python_bridge: true,
            ..Default::default()
        };
        let res = run_rbcodes_toolkit(&req).expect("run with prefer_python_bridge should succeed");
        assert_ne!(res.engine_used, "native_rust_rbcodes_verified_bridge_available");
    }

    #[test]
    fn aodm_signed_tau_does_not_rectify_zero_mean_continuum_noise() {
        // Construct a symmetric pure-continuum spectrum with alternating +/-10% noise
        // around flux = 1.0 (zero net absorption). With signed tau_a = -ln(f_eff),
        // positive and negative optical depths cancel so col_n stays at/below the 3-sigma limit
        // instead of rectifying noise into a biased positive detection.
        let n = 160usize;
        let rest_a = 1548.195;
        let vel: Vec<f64> = (0..n).map(|i| -400.0 + (i as f64) * (800.0 / ((n - 1) as f64))).collect();
        let norm_flux: Vec<f64> = (0..n)
            .map(|i| if i % 2 == 0 { 1.05 } else { 1.0 / 1.05 })
            .collect();
        let norm_err = vec![0.05; n];
        let cont_mask: Vec<bool> = vel.iter().map(|&v| v < -100.0 || v > 100.0).collect();
        let (m, _, _) = measure_ew_aodm_kinematics(
            &vel,
            &norm_flux,
            &norm_err,
            &cont_mask,
            rest_a,
            0.1908,
            -100.0,
            100.0,
        );
        // Net integrated column should be ~0, so log_n_aodm falls back to the 3-sigma upper limit
        // (and log_n_aodm_err == 0.0 for upper limit).
        assert!(
            (m.log_n_aodm - m.log_n_3sigma).abs() < 1.0e-6,
            "symmetric continuum noise must not rectify into a positive AODM detection: logN={}, 3sig={}",
            m.log_n_aodm,
            m.log_n_3sigma
        );
    }

    #[test]
    fn perf_b19_continuum_stack_solver_and_basis_parity() {
        let n = 128usize;
        let vel: Vec<f64> = (0..n).map(|i| -400.0 + (i as f64) * (800.0 / ((n - 1) as f64))).collect();
        let error = vec![0.02_f64; n];
        // Synthetic quadratic continuum with two outlier spikes outside the absorption window
        let mut flux: Vec<f64> = vel
            .iter()
            .map(|&v| {
                let x = v / 400.0;
                2.5 + 0.4 * x - 0.15 * x * x
            })
            .collect();
        flux[10] += 5.0; // cosmic ray spike
        flux[115] -= 4.0; // bad pixel

        let (cont, mask, summary) = fit_continuum_sigma_clipped(
            &vel,
            &flux,
            &error,
            ContinuumBasis::Legendre,
            2,
            -80.0,
            80.0,
            2.5,
            2.5,
            10,
        );
        assert_eq!(summary.poly_coeffs.len(), 3);
        assert!(!mask[10], "positive outlier should be clipped");
        assert!(!mask[115], "negative outlier should be clipped");
        // Clean continuum pixel should match exact quadratic within 1e-6
        let x_mid = vel[n / 2] / 400.0;
        let expected_mid = 2.5 + 0.4 * x_mid - 0.15 * x_mid * x_mid;
        assert!((cont[n / 2] - expected_mid).abs() < 1.0e-6);
    }

    #[test]
    fn test_generate_run_rbcodes_py_contains_script_boilerplate() {
        let req = RbcodesToolkitRequest::default();
        let script = generate_run_rbcodes_py(&req);
        assert!(!script.is_empty());
        assert!(script.contains("from rbcodes.GUIs.rb_spec import rb_spec"));
        assert!(script.contains(&format!("Legendre={}", req.poly_order)));
        assert!(
            !script.contains("order="),
            "run_rbcodes.py must not emit legacy order= kwarg"
        );
        assert!(
            !script.contains("legendre="),
            "run_rbcodes.py must not emit lowercase legendre= kwarg"
        );
        assert!(
            !script.contains("f0="),
            "run_rbcodes.py must not emit invalid f0= kwarg to compute_EW"
        );

        let cheb_req = RbcodesToolkitRequest {
            continuum_basis: ContinuumBasis::Chebyshev,
            ..Default::default()
        };
        let cheb_script = generate_run_rbcodes_py(&cheb_req);
        assert!(cheb_script.contains("Chebyshev"));
        assert!(cheb_script.contains("Legendre="));

        // Verify valid Python syntax via py_compile if python3 is available
        let tmp_py = std::env::temp_dir().join(format!(
            "cgs-rbcodes-syntax-{}.py",
            std::process::id()
        ));
        if std::fs::write(&tmp_py, &script).is_ok() {
            if let Ok(out) = Command::new("python3")
                .args(["-m", "py_compile", tmp_py.to_str().unwrap_or("")])
                .output()
            {
                assert!(
                    out.status.success(),
                    "run_rbcodes.py failed py_compile: {}",
                    String::from_utf8_lossy(&out.stderr)
                );
            }
            let _ = std::fs::remove_file(&tmp_py);
        }
    }

    #[test]
    fn a56a_06_cgs_flambda_flux_scale_invariance() {
        // Generate a realistic quasar absorption spectrum in O(1) units, then scale to
        // physical CGS f_lambda = 1e-15 erg/s/cm^2/A (HST/COS / Keck/HIRES regime).
        let base_req = RbcodesToolkitRequest::default();
        let (wave, raw_flux_1, raw_err_1) = generate_synthetic_spectrum(&base_req);
        let scale = 1.0e-15_f64;
        let raw_flux_cgs: Vec<f64> = raw_flux_1.iter().map(|&f| f * scale).collect();
        let raw_err_cgs: Vec<f64> = raw_err_1.iter().map(|&e| e * scale).collect();

        let req_unit = RbcodesToolkitRequest {
            custom_spectrum: Some(CustomSpectrumInput {
                wavelength_obs_a: wave.clone(),
                flux: raw_flux_1,
                error: raw_err_1,
            }),
            prefer_python_bridge: false,
            ..base_req.clone()
        };
        let req_cgs = RbcodesToolkitRequest {
            custom_spectrum: Some(CustomSpectrumInput {
                wavelength_obs_a: wave,
                flux: raw_flux_cgs,
                error: raw_err_cgs,
            }),
            prefer_python_bridge: false,
            ..base_req
        };

        let res_unit = run_rbcodes_toolkit(&req_unit).expect("unit-scale run");
        let res_cgs = run_rbcodes_toolkit(&req_cgs).expect("CGS f_lambda run");

        assert!(
            (res_cgs.measurements.ew_rest_a - res_unit.measurements.ew_rest_a).abs() < 1.0e-6,
            "EW must be invariant under CGS flux scaling: cgs={}, unit={}",
            res_cgs.measurements.ew_rest_a,
            res_unit.measurements.ew_rest_a
        );
        assert!(
            (res_cgs.measurements.log_n_aodm - res_unit.measurements.log_n_aodm).abs() < 1.0e-5,
            "log N_aodm must be invariant under CGS flux scaling: cgs={}, unit={}",
            res_cgs.measurements.log_n_aodm,
            res_unit.measurements.log_n_aodm
        );
        assert!(
            (res_cgs.continuum.continuum_rms - res_unit.continuum.continuum_rms).abs() < 1.0e-6,
            "continuum_rms must be invariant under CGS flux scaling"
        );
        // Continuum flux itself must scale linearly by 1e-15
        let mid = res_cgs.continuum_flux.len() / 2;
        let ratio = res_cgs.continuum_flux[mid] / res_unit.continuum_flux[mid];
        assert!(
            ((ratio - scale) / scale).abs() < 1.0e-6,
            "continuum_flux must scale by 1e-15, got ratio {ratio:.3e}"
        );
    }

    #[test]
    fn perf_b55_lsf_conv_and_aodm_single_pass_golden_parity() {
        // 1. Verify split-interior branchless LSF convolution matches naive clamped-edge reference
        let flux: Vec<f64> = (0..180)
            .map(|i| {
                let x = (i as f64 - 90.0) / 15.0;
                1.0 - 0.7 * (-0.5 * x * x).exp() + 0.05 * (i as f64 * 0.21).sin()
            })
            .collect();
        let dv_kms = 2.5;
        let fwhm_kms = 16.0;
        let out_opt = convolve_lsf_gaussian(&flux, dv_kms, fwhm_kms);

        let sigma_pix = (fwhm_kms / 2.354_820_045) / dv_kms;
        let half_w = (4.0 * sigma_pix).ceil().clamp(1.0, 40.0) as isize;
        let mut kernel: Vec<f64> = (-half_w..=half_w)
            .map(|k| (-0.5 * (k as f64 / sigma_pix).powi(2)).exp())
            .collect();
        let ksum: f64 = kernel.iter().sum();
        for w in &mut kernel {
            *w /= ksum;
        }
        for (i, &got) in out_opt.iter().enumerate() {
            let mut expected = 0.0;
            for (j, &kw) in kernel.iter().enumerate() {
                let idx = (i as isize + j as isize - half_w).clamp(0, (flux.len() - 1) as isize) as usize;
                expected += flux[idx] * kw;
            }
            let rel = (got - expected).abs() / expected.abs().max(1.0);
            assert!(rel <= 1.0e-12, "LSF convolution mismatch at {i}: rel={rel:.3e}");
        }

        // 2. Verify single-pass AODM + zero-alloc S/N matches reference EW and column density
        let vel: Vec<f64> = (0..120).map(|i| -300.0 + (i as f64) * 5.0).collect();
        let norm_flux: Vec<f64> = vel
            .iter()
            .map(|&v| 1.0 - 0.55 * (-0.5 * (v / 35.0).powi(2)).exp())
            .collect();
        let norm_err = vec![0.04; vel.len()];
        let mask: Vec<bool> = vel.iter().map(|&v| v < -120.0 || v > 120.0).collect();
        let (meas, tau_a, _) = measure_ew_aodm_kinematics(
            &vel, &norm_flux, &norm_err, &mask, 1031.9261, 0.1325, -120.0, 120.0,
        );
        let aodm_pref = AODM_CONSTANT / (0.1325 * 1031.9261);
        let mut ref_ew = 0.0;
        let mut ref_col_n = 0.0;
        for i in 0..vel.len() {
            if vel[i] >= -120.0 && vel[i] <= 120.0 {
                let dvi = 5.0;
                ref_ew += (1.0 - norm_flux[i]) * (1031.9261 * (dvi / C_KMS));
                let floor = norm_err[i].clamp(0.01, 0.5);
                let f_eff = norm_flux[i].clamp(floor, 1.5);
                ref_col_n += aodm_pref * (-f_eff.ln()) * dvi;
            }
        }
        let rel_ew = (meas.ew_rest_a - ref_ew).abs() / ref_ew.abs().max(1.0e-12);
        let rel_n = (meas.col_density_aodm_cm2 - ref_col_n).abs() / ref_col_n.abs().max(1.0);
        assert!(rel_ew <= 1.0e-12, "EW parity mismatch: rel={rel_ew:.3e}");
        assert!(rel_n <= 1.0e-12, "AODM col_n parity mismatch: rel={rel_n:.3e}");
        assert_eq!(tau_a.len(), vel.len());
    }

    #[test]
    fn perf_b53_rbcodes_symmetric_lsf_fused_aodm_and_zero_alloc_snr_parity() {
        // 1. Symmetric Gaussian LSF convolution with interior fast-path matches naive clamped loop to <= 1e-13
        let flux: Vec<f64> = (0..120)
            .map(|i| 1.0 - 0.65 * (-0.5 * ((i as f64 - 55.0) / 6.0).powi(2)).exp())
            .collect();
        let dv_kms = 2.2;
        let fwhm_kms = 16.5;
        let got = convolve_lsf_gaussian(&flux, dv_kms, fwhm_kms);

        let sigma_pix = (fwhm_kms / 2.354_820_045) / dv_kms;
        let half_w = (4.0 * sigma_pix).ceil().clamp(1.0, 40.0) as isize;
        let mut kernel = Vec::new();
        let mut ksum = 0.0;
        for k in -half_w..=half_w {
            let x = k as f64 / sigma_pix;
            let w = (-0.5 * x * x).exp();
            kernel.push(w);
            ksum += w;
        }
        for w in &mut kernel {
            *w /= ksum;
        }
        for (i, &g) in got.iter().enumerate() {
            let mut ref_acc = 0.0;
            for (j, &kw) in kernel.iter().enumerate() {
                let idx = (i as isize + (j as isize - half_w)).clamp(0, (flux.len() - 1) as isize)
                    as usize;
                ref_acc += flux[idx] * kw;
            }
            assert!(
                (g - ref_acc).abs() <= 1e-13 * ref_acc.abs().max(1.0),
                "convolve_lsf_gaussian mismatch at i={i}: got={g}, ref={ref_acc}"
            );
        }

        // 2. End-to-end synthetic spectrum + fused AODM/EW/SNR parity check
        let req = RbcodesToolkitRequest::from_preset("cos_ovi_cgm");
        let res = run_rbcodes_toolkit(&req).expect("rbcodes batch53 parity run");
        assert!(res.measurements.ew_rest_ma.is_finite() && res.measurements.ew_rest_ma > 0.0);
        assert!(res.measurements.log_n_aodm.is_finite());
        assert!(res.measurements.measured_snr.is_finite() && res.measurements.measured_snr > 0.0);
    }

    #[test]
    fn wave106a_rbcodes_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Symmetric stack-kernel + branchless-interior LSF convolution vs direct clamped reference
        let flux: Vec<f64> = (0..256)
            .map(|i| 1.0 - 0.7 * (-((i as f64 - 128.0) / 7.5).powi(2)).exp())
            .collect();
        let dv_kms = 2.5;
        let fwhm_kms = 16.65;
        let fast = convolve_lsf_gaussian(&flux, dv_kms, fwhm_kms);
        let sigma_pix = (fwhm_kms / 2.354_820_045) / dv_kms;
        let half_w = (4.0 * sigma_pix).ceil().clamp(1.0, 40.0) as isize;
        let mut kernel = Vec::new();
        let mut ksum = 0.0;
        for k in -half_w..=half_w {
            let x = k as f64 / sigma_pix;
            let w = (-0.5 * x * x).exp();
            kernel.push(w);
            ksum += w;
        }
        for w in &mut kernel {
            *w /= ksum;
        }
        for (i, &got) in fast.iter().enumerate() {
            let mut acc = 0.0;
            for (j, &kw) in kernel.iter().enumerate() {
                let idx = (i as isize + j as isize - half_w).clamp(0, (flux.len() - 1) as isize) as usize;
                acc += flux[idx] * kw;
            }
            assert!(rel(got, acc) <= 1.0e-12, "LSF convolution mismatch at i={i}: {got} vs {acc}");
        }

        // 2. Full preset runs: verify fused EW/AODM/S/N and binary-search v_90 parity
        for preset_id in [
            "cos_ovi_cgm",
            "hires_mgii_outflow",
            "uves_civ_highz",
            "muse_mgii_downbarrel",
            "jwst_hi_lya_highz",
        ] {
            let req = RbcodesToolkitRequest::from_preset(preset_id);
            let res = run_rbcodes_toolkit(&req).expect("preset must succeed");
            let mut ew_ref = 0.0;
            let mut snr_sum = 0.0;
            let mut snr_n = 0usize;
            for i in 0..res.velocity_kms.len() {
                if res.continuum_mask[i] && res.normalized_error[i] > 1e-9 {
                    snr_sum += res.normalized_flux[i].abs() / res.normalized_error[i];
                    snr_n += 1;
                }
                let v = res.velocity_kms[i];
                if v >= req.v_min_kms && v <= req.v_max_kms {
                    let dv_i = velocity_step_at(&res.velocity_kms, i);
                    ew_ref += (1.0 - res.normalized_flux[i]) * req.rest_wavelength_a * (dv_i / C_KMS);
                }
            }
            assert!(rel(res.measurements.ew_rest_a, ew_ref) <= 1.0e-12, "EW mismatch in {preset_id}");
            let snr_ref = if snr_n > 0 { snr_sum / snr_n as f64 } else { 0.0 };
            assert!(rel(res.measurements.measured_snr, snr_ref) <= 1.0e-12, "SNR mismatch in {preset_id}");
            assert!(res.measurements.v_90_kms >= 0.0 && res.measurements.v_90_kms.is_finite());
        }
    }

    #[test]
    fn r14_symmetric_profile_percentiles_have_zero_half_pixel_bias() {
        // Test both COS (dv = 2.5 km/s) and JWST (dv = 18.0 km/s) symmetric grids centered at v = 0.
        for (label, dv, half_n) in [("cos", 2.5_f64, 80_i32), ("jwst", 18.0_f64, 15_i32)] {
            let vel: Vec<f64> = (-half_n..=half_n).map(|k| (k as f64) * dv).collect();
            let sigma = 20.0_f64;
            let norm_flux: Vec<f64> = vel
                .iter()
                .map(|&v| (-1.2 * (-0.5 * (v / sigma).powi(2)).exp()).exp())
                .collect();
            let norm_err = vec![0.01; vel.len()];
            let mask: Vec<bool> = vel.iter().map(|&v| v.abs() > 150.0).collect();

            let (meas, _, _) = measure_ew_aodm_kinematics(
                &vel, &norm_flux, &norm_err, &mask, 1215.6701, 0.4164, -150.0, 150.0,
            );
            assert!(
                meas.v_50_kms.abs() < 1e-6,
                "{label}: symmetric profile must have v_50 = 0, got {}",
                meas.v_50_kms
            );
            assert!(
                (meas.v_05_kms + meas.v_95_kms).abs() < 1e-6,
                "{label}: symmetric profile must have v_05 + v_95 = 0, got v05={}, v95={}",
                meas.v_05_kms,
                meas.v_95_kms
            );
            assert!(
                (meas.v_90_kms - (meas.v_95_kms - meas.v_05_kms)).abs() < 1e-9,
                "{label}: v_90 must equal v_95 - v_05"
            );
        }
    }

    #[test]
    fn r14_unknown_preset_id_rejected_and_custom_accepted() {
        let bad_json = r#"{"preset_id": "cos_civ_1548"}"#;
        let bad_req: RbcodesToolkitRequest = serde_json::from_str(bad_json).unwrap();
        let err = run_rbcodes_toolkit(&bad_req).unwrap_err();
        assert!(
            err.contains("Unknown preset_id"),
            "expected unknown preset error, got: {err}"
        );

        let custom_json = r#"{"preset_id": "custom"}"#;
        let custom_req: RbcodesToolkitRequest = serde_json::from_str(custom_json).unwrap();
        let res = run_rbcodes_toolkit(&custom_req).expect("custom preset_id must succeed");
        assert_eq!(res.preset_id, "custom");
    }

    #[test]
    fn r14_jwst_narrow_slice_lsf_preserves_4sigma_kernel() {
        // At slice_half_width_kms = 100.0 with JWST (fwhm = 111.03 km/s), n_pix = 80,
        // step_v = 200 / 79 = 2.5316 km/s, sigma_pix = 18.62, 4 * sigma_pix = 74.5 > 40.
        let half_w = 100.0_f64;
        let n_pix = 80usize;
        let step_v = (2.0 * half_w) / (n_pix - 1) as f64;
        let fwhm_kms = InstrumentPreset::Jwst.fwhm_kms();
        let sigma_pix = (fwhm_kms / 2.354_820_045) / step_v;
        assert!(4.0 * sigma_pix > 40.0, "test expects 4*sigma_pix > 40");

        // Constant profile must remain exactly 1.0, and a delta-like spike must match the full 4-sigma kernel.
        let mut spike = vec![0.0_f64; 201];
        spike[100] = 1.0;
        let conv = convolve_lsf_gaussian(&spike, step_v, fwhm_kms);
        // At 60 pixels from center (~3.2 sigma), old hw=40 cap produced 0.0; new hw=128 preserves wing.
        assert!(
            conv[160] > 1.0e-5,
            "LSF wing at 60 px (~3.2 sigma) must not be truncated to zero, got {}",
            conv[160]
        );
        let total: f64 = conv.iter().sum();
        assert!(
            (total - 1.0).abs() < 1e-6,
            "LSF kernel must be normalized to 1.0, got {total}"
        );
    }

    #[cfg(unix)]
    #[test]
    fn r14_broken_rbcodes_import_rejected_by_probe() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "cgs-rbcodes-broken-probe-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let pkg_dir = dir.join("site").join("rbcodes");
        std::fs::create_dir_all(&pkg_dir).unwrap();
        // Package exists for find_spec("rbcodes") but raises ImportError when imported.
        std::fs::write(
            pkg_dir.join("__init__.py"),
            "raise ImportError('broken native dependency')\n",
        )
        .unwrap();

        let wrapper = dir.join("fake_python.sh");
        let script = format!(
            "#!/bin/sh\nPYTHONPATH=\"{}\" exec python3 \"$@\"\n",
            dir.join("site").display()
        );
        std::fs::write(&wrapper, script).unwrap();
        let mut perms = std::fs::metadata(&wrapper).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&wrapper, perms).unwrap();

        let status = probe_local_rbcodes_uncached_for(wrapper.to_str().unwrap(), false);
        assert!(
            !status.rbcodes_installed,
            "broken import rbcodes must not report rbcodes_installed=true"
        );
        assert!(!status.python_bridge_available);
        assert!(status.rbcodes_version.is_none());

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[cfg(unix)]
    #[test]
    fn r14_python_bridge_executes_and_synchronizes_col_density_and_v90() {
        use std::os::unix::fs::PermissionsExt;

        let dir = std::env::temp_dir().join(format!(
            "cgs-rbcodes-bridge-exec-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        let guis_dir = dir.join("site").join("rbcodes").join("GUIs");
        std::fs::create_dir_all(&guis_dir).unwrap();
        std::fs::write(
            dir.join("site").join("numpy.py"),
            "def asarray(x, dtype=None):\n    return [float(v) for v in x]\n",
        )
        .unwrap();
        std::fs::write(
            dir.join("site").join("rbcodes").join("__init__.py"),
            "__version__ = '3.1.0-test'\n",
        )
        .unwrap();
        std::fs::write(guis_dir.join("__init__.py"), "").unwrap();
        std::fs::write(
            guis_dir.join("rb_spec.py"),
            r#"
class rb_spec:
    def __init__(self, wave, flux, error):
        self.wave = wave
        self.flux = flux
        self.error = error
    @classmethod
    def from_data(cls, wave, flux, error):
        return cls(wave, flux, error)
    def shift_spec(self, z):
        self.z = z
    def slice_spec(self, lam, vmin, vmax, use_vel=True):
        self.trans_wave = float(lam)
    def fit_continuum(self, mask=None, Legendre=1, use_weights=True):
        self.legendre_order = Legendre
    def compute_EW(self, lam, vmin=-150.0, vmax=150.0, SNR=True):
        self.W = 0.215
        self.W_e = 0.012
        self.logN = 14.42
        self.logN_e = 0.04
        self.vel_centroid = -7.5
        self.v90 = 132.0
        self.fval = 0.13254
        self.trans_wave = float(lam)
"#,
        )
        .unwrap();

        let wrapper = dir.join("fake_python.sh");
        let script = format!(
            "#!/bin/sh\nPYTHONPATH=\"{}\" exec python3 \"$@\"\n",
            dir.join("site").display()
        );
        std::fs::write(&wrapper, script).unwrap();
        let mut perms = std::fs::metadata(&wrapper).unwrap().permissions();
        perms.set_mode(0o755);
        std::fs::set_permissions(&wrapper, perms).unwrap();

        let mut req = RbcodesToolkitRequest::from_preset("cos_ovi_cgm");
        req.prefer_python_bridge = true;
        let res = run_rbcodes_toolkit_with_python(&req, Some(wrapper.to_str().unwrap()), false)
            .expect("bridge run must succeed");

        assert_eq!(res.engine_used, "python_rbcodes_bridge");
        assert!((res.measurements.ew_rest_a - 0.215).abs() < 1e-9);
        assert!((res.measurements.log_n_aodm - 14.42).abs() < 1e-9);
        let expected_col_n = 10.0_f64.powf(14.42);
        let rel_col = (res.measurements.col_density_aodm_cm2 - expected_col_n).abs() / expected_col_n;
        assert!(
            rel_col < 1e-9,
            "col_density_aodm_cm2 must equal 10^log_n_aodm, rel={rel_col}"
        );
        assert!(
            ((res.measurements.v_95_kms - res.measurements.v_05_kms) - res.measurements.v_90_kms)
                .abs()
                < 1e-9,
            "v_95 - v_05 must equal v_90 under python_rbcodes_bridge"
        );
        assert!((res.measurements.v_90_kms - 132.0).abs() < 1e-9);

        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn rbcodes_request_accepts_prefer_upstream_and_engine_mode() {
        let up: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"prefer_upstream": true}"#).unwrap();
        assert!(up.prefer_python_bridge);

        let mode_up: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "upstream"}"#).unwrap();
        assert!(mode_up.prefer_python_bridge);

        let mode_prev: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "preview", "prefer_upstream": true}"#).unwrap();
        assert!(!mode_prev.prefer_python_bridge);

        let auto_prefer: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "auto", "prefer_upstream": true}"#).unwrap();
        assert!(auto_prefer.prefer_python_bridge);

        let mode_prev_py: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "preview", "prefer_python_bridge": true}"#)
                .unwrap();
        assert!(!mode_prev_py.prefer_python_bridge);

        let auto_py: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "auto", "prefer_python_bridge": true}"#)
                .unwrap();
        assert!(auto_py.prefer_python_bridge);

        let bridge_mode: RbcodesToolkitRequest =
            serde_json::from_str(r#"{"engine_mode": "python_rbcodes_bridge"}"#).unwrap();
        assert!(bridge_mode.prefer_python_bridge);

        assert!(
            serde_json::from_str::<RbcodesToolkitRequest>(r#"{"engine_mode": "bogus"}"#).is_err()
        );
    }
}
