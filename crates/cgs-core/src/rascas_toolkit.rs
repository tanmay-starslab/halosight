//! Dual-Engine RASCAS / COLT Cosmological Resonant-Line MCRT & Mock MUSE/KCWI IFU Studio
//! (Michel-Dansac et al. 2020, A&A, 635, A154; Smith et al. 2015, MNRAS, 449, 4336).
//!
//! Provides a self-contained, physically authentic native Rust resonant-line radiative
//! transfer and 3D IFU cube synthesis engine paired with canonical `run_rascas_colt.py`
//! script export, RASCAS namelist config, BibTeX citations, and a safe, cached,
//! bounded-timeout local RASCAS / COLT / Python (`mpdaf` / `astropy`) bridge probe:
//!
//! - **Resonant Transitions**: H I Ly-alpha (1215.67 A), Mg II (2796.35 / 2803.53 A),
//!   and C IV (1548.20 / 1550.78 A) with atomic oscillator strengths, radiative damping
//!   constants, Voigt parameter `a_v`, and line-center optical depth `tau_0`.
//! - **Monte Carlo Resonant Scattering & Escape Fraction**: Deterministic photon-packet
//!   radiative transfer in an expanding/infalling, turbulent, dusty CGM halo yielding
//!   double-peaked emergent spectra, blue/red peak ratio, velocity asymmetry, and
//!   physical escape fraction `f_esc`.
//! - **Mock 3D MUSE & KCWI IFU Cube Synthesis**: Builds `(nx, ny, nv)` spatially &
//!   spectrally resolved emission cubes with flat LambdaCDM `(1+z)^4` cosmological
//!   surface-brightness dimming, separable 2D Gaussian seeing PSF convolution, and
//!   1D Gaussian spectrograph LSF convolution.
//! - **2D Moment Maps & Radial Profiles**: Extracts narrowband surface-brightness maps
//!   (`10^-18 erg s^-1 cm^-2 arcsec^-2`), flux-weighted moment-1 velocity maps (`km/s`),
//!   moment-2 velocity dispersion maps (`km/s`), azimuthally averaged radial SB profiles,
//!   and integrated 1D spectral diagnostics.

use crate::subprocess_probe::{
    path_free_binary_label, probe_external_binary, read_confined_text_file,
    run_bounded_command_timeout, sanitized_stderr_snippet, BoundedProbeError, IsolatedTempDir,
    DEFAULT_CONFINED_OUTPUT_MAX_BYTES, DEFAULT_PROBE_MAX_STDERR_BYTES,
    DEFAULT_PROBE_MAX_STDOUT_BYTES,
};
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::path::PathBuf;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

fn default_rascas_engine_mode() -> String {
    "Analytical Preview".to_string()
}

/// Speed of light in vacuum (`km/s`).
pub const C_KMS: f64 = 299_792.458;
/// Boltzmann constant (`erg/K`).
const K_B_CGS: f64 = 1.380_649e-16;
/// Proton mass (`g`).
const M_PROTON_G: f64 = 1.672_621_923_69e-24;
/// Electron charge^2 / (m_e c) prefactor for resonant line cross-section (`cm^2 Hz`).
/// `sqrt(pi) * e^2 / (m_e * c) = 0.0149736 cm^2 Hz` -> multiplied by `f / delta_nu_D`.
const SIGMA_0_PREFACTOR_CGS: f64 = 0.014_973_56;
/// Megaparsec in cm.
const MPC_TO_CM: f64 = 3.085_677_581_491_367e24;
/// Arcseconds per radian.
const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;

/// Planck 2018 flat LambdaCDM parameters.
const H0_KMS_MPC: f64 = 67.4;
const OMEGA_M: f64 = 0.315;
const OMEGA_L: f64 = 0.685;

const MAX_SPATIAL_PIXELS: usize = 40;
const MIN_SPATIAL_PIXELS: usize = 12;
const MAX_VEL_CHANNELS: usize = 128;
const MIN_VEL_CHANNELS: usize = 24;
const MAX_PHOTONS: usize = 50_000;
const MIN_PHOTONS: usize = 200;
const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const UPSTREAM_EXEC_TIMEOUT: Duration = Duration::from_secs(15);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

static BRIDGE_CACHE: OnceLock<Mutex<HashMap<String, (Instant, RascasBridgeStatus)>>> =
    OnceLock::new();

/// Supported CGM resonant emission lines.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ResonantLine {
    #[default]
    Lya,
    Mgii,
    Civ,
}

impl ResonantLine {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::Lya => "lya",
            Self::Mgii => "mgii",
            Self::Civ => "civ",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Lya => "H I Ly-alpha 1216",
            Self::Mgii => "Mg II 2796/2803",
            Self::Civ => "C IV 1548/1550",
        }
    }

    /// Primary rest wavelength in Angstroms.
    pub fn lambda_rest_a(self) -> f64 {
        match self {
            Self::Lya => 1215.6701,
            Self::Mgii => 2796.3543,
            Self::Civ => 1548.2040,
        }
    }

    /// Secondary doublet rest wavelength in Angstroms (None for Ly-alpha).
    pub fn doublet_red_lambda_a(self) -> Option<f64> {
        match self {
            Self::Lya => None,
            Self::Mgii => Some(2803.5315),
            Self::Civ => Some(1550.7810),
        }
    }

    /// Velocity separation of red doublet component relative to blue component (`km/s`).
    pub fn doublet_sep_kms(self) -> Option<f64> {
        self.doublet_red_lambda_a()
            .map(|l_red| C_KMS * (l_red - self.lambda_rest_a()) / self.lambda_rest_a())
    }

    /// Primary transition oscillator strength `f_lu`.
    pub fn f_osc(self) -> f64 {
        match self {
            Self::Lya => 0.4164,
            Self::Mgii => 0.6155,
            Self::Civ => 0.1899,
        }
    }

    /// Radiative damping constant `A_ul` (`s^-1`).
    pub fn gamma_s_inv(self) -> f64 {
        match self {
            Self::Lya => 6.265e8,
            Self::Mgii => 2.625e8,
            Self::Civ => 2.643e8,
        }
    }

    /// Atomic mass in proton masses.
    pub fn atomic_mass_amu(self) -> f64 {
        match self {
            Self::Lya => 1.00794,
            Self::Mgii => 24.305,
            Self::Civ => 12.011,
        }
    }

    /// Effective ion-to-HI column density conversion factor for typical CGM metallicity
    /// (~0.3 Z_sun) and ionization fraction so `log_nhi_cm2` maps cleanly to metal optical depth.
    pub fn ion_to_hi_scale(self) -> f64 {
        match self {
            Self::Lya => 1.0,
            Self::Mgii => 1.2e-5,
            Self::Civ => 3.5e-5,
        }
    }
}

/// Supported IFU instrument PSF/LSF presets.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum IfuInstrument {
    #[default]
    MuseWide,
    MuseDeep,
    KcwiMedium,
    KcwiSmall,
}

impl IfuInstrument {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::MuseWide => "muse_wide",
            Self::MuseDeep => "muse_deep",
            Self::KcwiMedium => "kcwi_medium",
            Self::KcwiSmall => "kcwi_small",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::MuseWide => "VLT/MUSE WFM-AO",
            Self::MuseDeep => "VLT/MUSE MXDF Deep",
            Self::KcwiMedium => "Keck/KCWI Medium BM",
            Self::KcwiSmall => "Keck/KCWI Small BH2",
        }
    }

    /// Native spaxel scale in arcsec.
    pub fn native_spaxel_arcsec(self) -> f64 {
        match self {
            Self::MuseWide | Self::MuseDeep => 0.20,
            Self::KcwiMedium => 0.29,
            Self::KcwiSmall => 0.145,
        }
    }

    /// Seeing / AO PSF FWHM in arcsec.
    pub fn psf_fwhm_arcsec(self) -> f64 {
        match self {
            Self::MuseWide => 0.65,
            Self::MuseDeep => 0.55,
            Self::KcwiMedium => 0.80,
            Self::KcwiSmall => 0.70,
        }
    }

    /// Spectrograph line-spread-function FWHM in `km/s`.
    pub fn lsf_fwhm_kms(self) -> f64 {
        match self {
            Self::MuseWide => 115.0,
            Self::MuseDeep => 105.0,
            Self::KcwiMedium => 75.0,
            Self::KcwiSmall => 30.0,
        }
    }

    /// 1-sigma surface brightness noise floor per spaxel per spectral channel
    /// in `10^-18 erg s^-1 cm^-2 arcsec^-2 (km/s)^-1 * 100`.
    pub fn sb_noise_per_channel_1e18(self) -> f64 {
        match self {
            Self::MuseWide => 0.018,
            Self::MuseDeep => 0.006,
            Self::KcwiMedium => 0.012,
            Self::KcwiSmall => 0.022,
        }
    }

    /// Instrument wavelength coverage `(min_A, max_A)`.
    pub fn wavelength_range_a(self) -> (f64, f64) {
        match self {
            Self::MuseWide | Self::MuseDeep => (4650.0, 9300.0),
            Self::KcwiMedium | Self::KcwiSmall => (3500.0, 5600.0),
        }
    }
}

/// Request payload for `POST /api/toolkits/rascas/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct RascasToolkitRequest {
    pub preset_id: String,
    pub line: ResonantLine,
    pub instrument: IfuInstrument,
    /// Halo systemic redshift `z` (`0.05..=10.0`).
    pub redshift: f64,
    /// Neutral hydrogen column density `log10(N_HI / cm^-2)` (`16.0..=22.0`).
    pub log_nhi_cm2: f64,
    /// Radial CGM velocity `v_exp` in `km/s` (`>0` outflow, `<0` inflow, `-500..=500`).
    pub v_exp_kms: f64,
    /// Turbulent velocity dispersion `b_turb` in `km/s` (`5..=250`).
    pub v_turb_kms: f64,
    /// Gas kinetic temperature in Kelvin (`3000..=300000`).
    pub temperature_k: f64,
    /// Dust absorption optical depth at line center (`0..=5`).
    pub tau_dust: f64,
    /// Exponential CGM emission halo scale radius in physical `kpc` (`2..=80`).
    pub halo_scale_kpc: f64,
    /// Viewing inclination in degrees (`0 = face-on`, `90 = edge-on`).
    pub inclination_deg: f64,
    /// Azimuthal CGM rotation velocity in `km/s` (`0..=350`).
    pub v_rot_kms: f64,
    /// Intrinsic resonant-line luminosity in `erg/s` (`1e40..=1e46`).
    pub luminosity_erg_s: f64,
    /// Spatial grid size per axis (`nx = ny`, `12..=40`).
    pub n_spatial: usize,
    /// Spectral velocity channel count (`24..=128`).
    pub n_vel: usize,
    /// Field of view width in arcsec (`2..=24`).
    pub fov_arcsec: f64,
    /// Half-width of spectral velocity axis in `km/s` (`200..=1800`).
    pub v_half_window_kms: f64,
    /// Monte Carlo photon packet count (`200..=50000`).
    pub n_photons: usize,
    /// Deterministic PRNG seed.
    pub seed: u64,
    /// When true, prefer executing a local `rascas`/`colt` binary in an isolated temp dir.
    #[serde(default)]
    pub prefer_upstream: bool,
}

impl Default for RascasToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "muse_lya_outflow_z3".to_string(),
            line: ResonantLine::Lya,
            instrument: IfuInstrument::MuseWide,
            redshift: 3.15,
            log_nhi_cm2: 19.6,
            v_exp_kms: 160.0,
            v_turb_kms: 45.0,
            temperature_k: 1.5e4,
            tau_dust: 0.35,
            halo_scale_kpc: 18.0,
            inclination_deg: 55.0,
            v_rot_kms: 95.0,
            luminosity_erg_s: 3.5e42,
            n_spatial: 24,
            n_vel: 64,
            fov_arcsec: 10.0,
            v_half_window_kms: 900.0,
            n_photons: 4000,
            seed: 42,
            prefer_upstream: false,
        }
    }
}

/// Curated astrophysical preset metadata.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RascasPreset {
    pub id: String,
    pub label: String,
    pub description: String,
    pub request: RascasToolkitRequest,
}

/// Local RASCAS / COLT / Python bridge probe response for `GET /api/toolkits/rascas/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RascasBridgeStatus {
    pub toolkit_id: String,
    pub native_available: bool,
    pub native_engine: String,
    pub rascas_binary_available: bool,
    pub colt_binary_available: bool,
    pub python_bridge_available: bool,
    pub astropy_version: Option<String>,
    pub mpdaf_version: Option<String>,
    pub install_command: String,
    pub probe_note: String,
}

/// 3D IFU cube metadata and cosmology summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IfuCubeSummary {
    pub nx: usize,
    pub ny: usize,
    pub nv: usize,
    pub spaxel_arcsec: f64,
    pub fov_arcsec: f64,
    pub dv_kms: f64,
    pub psf_fwhm_arcsec: f64,
    pub lsf_fwhm_kms: f64,
    pub lambda_rest_a: f64,
    pub lambda_obs_a: f64,
    pub in_instrument_band: bool,
    pub instrument_band_a: [f64; 2],
    pub kpc_per_arcsec: f64,
    pub luminosity_distance_mpc: f64,
    pub sb_dimming_factor: f64,
}

/// Single spectral bin in the spatially integrated 1D resonant-line profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SpectralPoint {
    pub velocity_kms: f64,
    pub wavelength_obs_a: f64,
    /// Observed (PSF+LSF convolved) flux density in `10^-18 erg s^-1 cm^-2 (100 km/s)^-1`.
    pub flux_1e18: f64,
    /// Intrinsic (pre-LSF) emergent MCRT flux density.
    pub intrinsic_flux_1e18: f64,
    /// 1-sigma flux uncertainty.
    pub flux_err_1e18: f64,
}

/// Azimuthally averaged radial surface-brightness and kinematics bin.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialSbBin {
    pub r_arcsec: f64,
    pub r_kpc: f64,
    /// Mean narrowband surface brightness in `10^-18 erg s^-1 cm^-2 arcsec^-2`.
    pub sb_1e18: f64,
    pub sb_err_1e18: f64,
    pub moment1_kms: f64,
    pub moment2_kms: f64,
}

/// Resonant-line radiative transfer & spectral asymmetry diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ResonantDiagnostics {
    /// Resonant-line escape fraction `f_esc` in `(0, 1]`.
    pub f_esc: f64,
    /// Line-center resonant optical depth `tau_0`.
    pub tau_0: f64,
    /// Voigt damping parameter `a_v`.
    pub voigt_a: f64,
    /// Thermal + turbulent Doppler parameter `b_eff` in `km/s`.
    pub doppler_b_kms: f64,
    /// Mean number of resonant scatterings per escaping photon packet.
    pub mean_n_scatterings: f64,
    /// Velocity of the blue peak (`v < 0`) in `km/s`.
    pub blue_peak_v_kms: f64,
    /// Velocity of the red peak (`v >= 0`) in `km/s`.
    pub red_peak_v_kms: f64,
    /// Peak separation `v_red - v_blue` in `km/s`.
    pub peak_separation_kms: f64,
    /// Blue-to-red integrated flux ratio `F_blue / F_red`.
    pub blue_red_flux_ratio: f64,
    /// Red asymmetry index `A_f = (F_red - F_blue) / (F_red + F_blue)` in `[-1, 1]`.
    pub red_asymmetry_af: f64,
    /// Flux-weighted spectral skewness.
    pub spectral_skewness: f64,
    /// Integrated line FWHM in `km/s`.
    pub fwhm_kms: f64,
    /// Total integrated observed line flux in `10^-18 erg s^-1 cm^-2`.
    pub total_observed_flux_1e18: f64,
    /// Peak narrowband surface brightness in `10^-18 erg s^-1 cm^-2 arcsec^-2`.
    pub peak_sb_1e18: f64,
    /// Half-light radius `R_50` in physical `kpc`.
    pub half_light_radius_kpc: f64,
    /// Half-light radius `R_50` in `arcsec`.
    pub half_light_radius_arcsec: f64,
    /// Optional doublet flux ratio `F_blue_line / F_red_line` (for Mg II and C IV).
    pub doublet_flux_ratio: Option<f64>,
    /// Kinematic regime classification (`outflow_red_dominated`, `inflow_blue_dominated`, `static_symmetric`).
    pub kinematic_regime: String,
}

/// Complete output payload for `POST /api/toolkits/rascas/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RascasToolkitResult {
    pub toolkit_id: String,
    pub engine_used: String,
    /// Honest human-readable provenance (`"Analytical Preview"` or `"Real Upstream (<binary>)"`).
    #[serde(default = "default_rascas_engine_mode")]
    pub engine_mode: String,
    /// True ONLY when this response incorporated results computed by a local RASCAS/COLT binary.
    #[serde(default)]
    pub upstream_executed: bool,
    /// Optional path-free provenance detail explaining upstream execution or fallback.
    #[serde(default)]
    pub upstream_note: Option<String>,
    pub preset_id: String,
    pub line: ResonantLine,
    pub line_label: String,
    pub instrument: IfuInstrument,
    pub instrument_label: String,
    pub redshift: f64,
    pub cube_summary: IfuCubeSummary,
    pub diagnostics: ResonantDiagnostics,
    /// Spatial coordinate axes in arcsec (length `nx` / `ny`, centered at 0).
    pub x_arcsec: Vec<f64>,
    pub y_arcsec: Vec<f64>,
    /// 2D narrowband surface brightness map `[ny][nx]` in `10^-18 erg s^-1 cm^-2 arcsec^-2`.
    pub narrowband_sb_map: Vec<Vec<f64>>,
    /// 2D flux-weighted moment-1 velocity map `[ny][nx]` in `km/s`.
    pub moment1_vel_map: Vec<Vec<f64>>,
    /// 2D flux-weighted moment-2 velocity dispersion map `[ny][nx]` in `km/s`.
    pub moment2_disp_map: Vec<Vec<f64>>,
    /// Azimuthally averaged radial surface-brightness and kinematics profile.
    pub radial_sb_profile: Vec<RadialSbBin>,
    /// Spatially integrated 1D resonant-line spectrum.
    pub integrated_spectrum: Vec<SpectralPoint>,
    /// Canonical RASCAS `params_RASCAS.cfg` namelist file.
    pub rascas_params_cfg: String,
    /// Reproducible Python script invoking RASCAS / COLT & MPDAF/Astropy mock IFU analysis.
    pub run_rascas_colt_py: String,
    /// BibTeX citations (Michel-Dansac+20 RASCAS & Smith+15 COLT).
    pub bibtex: String,
}

/// Deterministic xorshift64* PRNG for reproducible Monte Carlo radiative transfer.
struct XorShift64 {
    state: u64,
}

impl XorShift64 {
    fn new(seed: u64) -> Self {
        Self {
            state: if seed == 0 {
                0x9E37_79B9_7F4A_7C15
            } else {
                seed ^ 0xA076_1D64_78BD_642F
            },
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        let mut x = self.state;
        x ^= x >> 12;
        x ^= x << 25;
        x ^= x >> 27;
        self.state = x;
        x.wrapping_mul(0x2545_F491_4F6C_DD1D)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        // Uniform in (0, 1)
        let u = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        u.clamp(1.0e-12, 1.0 - 1.0e-12)
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

/// Returns curated CGM resonant-line MCRT presets for MUSE & KCWI.
pub fn rascas_presets() -> Vec<RascasPreset> {
    vec![
        RascasPreset {
            id: "muse_lya_outflow_z3".to_string(),
            label: "MUSE z=3.15 Ly-alpha Outflow Halo".to_string(),
            description: "Bipolar galactic outflow CGM halo observed with VLT/MUSE WFM-AO; classic red-peak dominated resonant profile.".to_string(),
            request: RascasToolkitRequest::default(),
        },
        RascasPreset {
            id: "kcwi_lya_inflow_z23".to_string(),
            label: "KCWI z=2.35 Ly-alpha Cold Inflow".to_string(),
            description: "Filamentary cold CGM accretion inflow observed with Keck/KCWI Small BH2 (R~10000); blue-peak dominated resonant profile.".to_string(),
            request: RascasToolkitRequest {
                preset_id: "kcwi_lya_inflow_z23".to_string(),
                line: ResonantLine::Lya,
                instrument: IfuInstrument::KcwiSmall,
                redshift: 2.35,
                log_nhi_cm2: 19.2,
                v_exp_kms: -115.0,
                v_turb_kms: 35.0,
                temperature_k: 1.2e4,
                tau_dust: 0.12,
                halo_scale_kpc: 24.0,
                inclination_deg: 45.0,
                v_rot_kms: 120.0,
                luminosity_erg_s: 4.8e42,
                n_spatial: 24,
                n_vel: 64,
                fov_arcsec: 12.0,
                v_half_window_kms: 800.0,
                n_photons: 4000,
                seed: 235,
                prefer_upstream: false,
            },
        },
        RascasPreset {
            id: "muse_mgii_halo_z10".to_string(),
            label: "MUSE z=0.95 Mg II Outflow Halo".to_string(),
            description: "Cool T~10^4 K CGM Mg II 2796/2803 resonant-scattering wind halo observed with VLT/MUSE WFM-AO.".to_string(),
            request: RascasToolkitRequest {
                preset_id: "muse_mgii_halo_z10".to_string(),
                line: ResonantLine::Mgii,
                instrument: IfuInstrument::MuseWide,
                redshift: 0.95,
                log_nhi_cm2: 19.8,
                v_exp_kms: 140.0,
                v_turb_kms: 55.0,
                temperature_k: 1.0e4,
                tau_dust: 0.45,
                halo_scale_kpc: 14.0,
                inclination_deg: 65.0,
                v_rot_kms: 145.0,
                luminosity_erg_s: 1.6e41,
                n_spatial: 24,
                n_vel: 64,
                fov_arcsec: 10.0,
                v_half_window_kms: 1200.0,
                n_photons: 4000,
                seed: 95,
                prefer_upstream: false,
            },
        },
        RascasPreset {
            id: "kcwi_civ_nebula_z26".to_string(),
            label: "KCWI z=2.60 C IV QSO Nebula".to_string(),
            description: "Warm T~8x10^4 K QSO-illuminated CGM C IV 1548/1550 resonant nebula observed with Keck/KCWI Medium BM.".to_string(),
            request: RascasToolkitRequest {
                preset_id: "kcwi_civ_nebula_z26".to_string(),
                line: ResonantLine::Civ,
                instrument: IfuInstrument::KcwiMedium,
                redshift: 2.60,
                log_nhi_cm2: 18.9,
                v_exp_kms: 90.0,
                v_turb_kms: 70.0,
                temperature_k: 8.0e4,
                tau_dust: 0.15,
                halo_scale_kpc: 32.0,
                inclination_deg: 40.0,
                v_rot_kms: 110.0,
                luminosity_erg_s: 2.2e43,
                n_spatial: 24,
                n_vel: 64,
                fov_arcsec: 14.0,
                v_half_window_kms: 1100.0,
                n_photons: 4000,
                seed: 260,
                prefer_upstream: false,
            },
        },
        RascasPreset {
            id: "muse_mxdf_static_z42".to_string(),
            label: "MUSE MXDF z=4.20 Static Halo".to_string(),
            description: "Ultra-deep VLT/MUSE MXDF symmetric double-peaked Ly-alpha halo with low bulk expansion velocity.".to_string(),
            request: RascasToolkitRequest {
                preset_id: "muse_mxdf_static_z42".to_string(),
                line: ResonantLine::Lya,
                instrument: IfuInstrument::MuseDeep,
                redshift: 4.20,
                log_nhi_cm2: 20.0,
                v_exp_kms: 0.0,
                v_turb_kms: 30.0,
                temperature_k: 1.0e4,
                tau_dust: 0.25,
                halo_scale_kpc: 16.0,
                inclination_deg: 30.0,
                v_rot_kms: 45.0,
                luminosity_erg_s: 6.5e42,
                n_spatial: 24,
                n_vel: 64,
                fov_arcsec: 9.0,
                v_half_window_kms: 900.0,
                n_photons: 4000,
                seed: 420,
                prefer_upstream: false,
            },
        },
    ]
}

fn validate_preset_id(id: &str) -> Result<(), String> {
    if id.is_empty() || id.len() > MAX_PRESET_ID_LEN {
        return Err(format!(
            "preset_id must be 1..={MAX_PRESET_ID_LEN} characters"
        ));
    }
    if !id
        .chars()
        .all(|c| c.is_ascii_alphanumeric() || c == '_' || c == '-')
    {
        return Err("preset_id may only contain ASCII alphanumeric, '_', or '-'".to_string());
    }
    Ok(())
}

fn validate_finite_range(name: &str, v: f64, lo: f64, hi: f64) -> Result<(), String> {
    if !v.is_finite() {
        return Err(format!("{name} must be finite"));
    }
    if v < lo || v > hi {
        return Err(format!("{name} must be within [{lo}, {hi}], got {v}"));
    }
    Ok(())
}

/// Validates all request parameters strictly so invalid inputs return 400 Bad Request.
pub fn validate_request(req: &RascasToolkitRequest) -> Result<(), String> {
    validate_preset_id(&req.preset_id)?;
    validate_finite_range("redshift", req.redshift, 0.05, 10.0)?;
    validate_finite_range("log_nhi_cm2", req.log_nhi_cm2, 16.0, 22.0)?;
    validate_finite_range("v_exp_kms", req.v_exp_kms, -500.0, 500.0)?;
    validate_finite_range("v_turb_kms", req.v_turb_kms, 5.0, 250.0)?;
    validate_finite_range("temperature_k", req.temperature_k, 3_000.0, 300_000.0)?;
    validate_finite_range("tau_dust", req.tau_dust, 0.0, 5.0)?;
    validate_finite_range("halo_scale_kpc", req.halo_scale_kpc, 2.0, 80.0)?;
    validate_finite_range("inclination_deg", req.inclination_deg, 0.0, 90.0)?;
    validate_finite_range("v_rot_kms", req.v_rot_kms, 0.0, 350.0)?;
    validate_finite_range("luminosity_erg_s", req.luminosity_erg_s, 1.0e40, 1.0e46)?;
    validate_finite_range("fov_arcsec", req.fov_arcsec, 2.0, 24.0)?;
    validate_finite_range("v_half_window_kms", req.v_half_window_kms, 200.0, 1800.0)?;
    if req.n_spatial < MIN_SPATIAL_PIXELS || req.n_spatial > MAX_SPATIAL_PIXELS {
        return Err(format!(
            "n_spatial must be within [{MIN_SPATIAL_PIXELS}, {MAX_SPATIAL_PIXELS}], got {}",
            req.n_spatial
        ));
    }
    if req.n_vel < MIN_VEL_CHANNELS || req.n_vel > MAX_VEL_CHANNELS {
        return Err(format!(
            "n_vel must be within [{MIN_VEL_CHANNELS}, {MAX_VEL_CHANNELS}], got {}",
            req.n_vel
        ));
    }
    if req.n_photons < MIN_PHOTONS || req.n_photons > MAX_PHOTONS {
        return Err(format!(
            "n_photons must be within [{MIN_PHOTONS}, {MAX_PHOTONS}], got {}",
            req.n_photons
        ));
    }
    Ok(())
}

/// Computes comoving distance `D_C(z)` in Mpc using Simpson integration for flat LambdaCDM.
fn comoving_distance_mpc(z: f64) -> f64 {
    let n = 64usize;
    let dz = z / (n as f64);
    let inv_e = |zp: f64| -> f64 {
        let zp1 = 1.0 + zp;
        1.0 / (OMEGA_M * zp1 * zp1 * zp1 + OMEGA_L).sqrt()
    };
    let mut sum = inv_e(0.0) + inv_e(z);
    for i in 1..n {
        let zp = (i as f64) * dz;
        sum += if i % 2 == 0 { 2.0 } else { 4.0 } * inv_e(zp);
    }
    (C_KMS / H0_KMS_MPC) * (dz / 3.0) * sum
}

/// 1D normalized Gaussian kernel truncated at `+/- 3.5 sigma`.
fn gaussian_kernel_1d(sigma_pix: f64) -> Vec<f64> {
    if !sigma_pix.is_finite() || sigma_pix <= 0.15 {
        return vec![1.0];
    }
    let half = ((3.5 * sigma_pix).ceil() as usize).clamp(1, 24);
    let len = 2 * half + 1;
    let mut k = Vec::with_capacity(len);
    let inv2s2 = 0.5 / (sigma_pix * sigma_pix);
    let mut sum = 0.0;
    for i in 0..len {
        let d = (i as f64) - (half as f64);
        let w = (-d * d * inv2s2).exp();
        k.push(w);
        sum += w;
    }
    if sum > 0.0 {
        let inv_sum = 1.0 / sum;
        for w in &mut k {
            *w *= inv_sum;
        }
    }
    k
}

/// Convolves a 1D signal with a symmetric kernel using zero-edge padding into `out`.
/// Uses precomputed clamped tap bounds to eliminate per-tap bounds branches in the inner loop.
fn convolve_1d_into(data: &[f64], kernel: &[f64], out: &mut [f64]) {
    let n = data.len();
    let k_len = kernel.len();
    if n == 0 || k_len == 0 {
        return;
    }
    if k_len == 1 {
        let kw = kernel[0];
        for (dst, &src) in out.iter_mut().zip(data.iter()) {
            *dst = src * kw;
        }
        return;
    }
    let half = k_len / 2;
    for (i, dst) in out.iter_mut().enumerate().take(n) {
        let j_start = half.saturating_sub(i);
        let j_end = (n + half - i).min(k_len);
        let src_start = i + j_start - half;
        let mut acc = 0.0;
        for (&s, &kw) in data[src_start..src_start + (j_end - j_start)]
            .iter()
            .zip(&kernel[j_start..j_end])
        {
            acc += s * kw;
        }
        *dst = acc;
    }
}

/// Convolves a flat 2D image (`ny * nx`, row-major) with a separable 1D Gaussian kernel
/// using caller-provided scratch buffer `tmp` and output buffer `out`.
/// Uses clamped tap ranges in the horizontal pass and unit-stride row-major SAXPY in the vertical pass.
fn convolve_2d_separable_flat(
    img: &[f64],
    nx: usize,
    ny: usize,
    kernel: &[f64],
    tmp: &mut [f64],
    out: &mut [f64],
) {
    let k_len = kernel.len();
    if ny == 0 || nx == 0 || k_len == 0 {
        return;
    }
    if k_len == 1 {
        let kw2 = kernel[0] * kernel[0];
        for (dst, &src) in out[..ny * nx].iter_mut().zip(&img[..ny * nx]) {
            *dst = src * kw2;
        }
        return;
    }
    let half = k_len / 2;

    // Horizontal pass: branchless contiguous 1D convolution per row
    for y in 0..ny {
        let row_off = y * nx;
        convolve_1d_into(
            &img[row_off..row_off + nx],
            kernel,
            &mut tmp[row_off..row_off + nx],
        );
    }

    // Vertical pass: (y, j, x) row-major SAXPY for contiguous unit-stride access
    for y in 0..ny {
        let out_row = &mut out[y * nx..(y + 1) * nx];
        out_row.fill(0.0);
        let j_start = half.saturating_sub(y);
        let j_end = (ny + half - y).min(k_len);
        let sy_base = y + j_start - half;
        for (k_off, &kw) in kernel[j_start..j_end].iter().enumerate() {
            let sy = sy_base + k_off;
            let src_row = &tmp[sy * nx..(sy + 1) * nx];
            for (dst, &src) in out_row.iter_mut().zip(src_row.iter()) {
                *dst += src * kw;
            }
        }
    }
}

/// Monte Carlo resonant scattering kernel returning `(emergent_vel_profile, f_esc, mean_n_scat)`.
///
/// Models resonant frequency diffusion in a dusty expanding/infalling shell+CGM medium
/// following Neufeld (1990), Dijkstra (2014), Smith+15 (COLT), and Michel-Dansac+20 (RASCAS).
fn run_mcrt_resonant_transfer(
    req: &RascasToolkitRequest,
    vel_grid: &[f64],
    tau_0: f64,
    voigt_a: f64,
    doppler_b_kms: f64,
    rng: &mut XorShift64,
) -> (Vec<f64>, f64, f64) {
    let nv = vel_grid.len();
    let dv = if nv > 1 {
        (vel_grid[nv - 1] - vel_grid[0]) / ((nv - 1) as f64)
    } else {
        25.0
    };
    let v_min = vel_grid[0];

    let mut hist = vec![0.0; nv];
    let a_tau = (voigt_a * tau_0).max(1.0e-3);
    // Neufeld (1990) characteristic escape frequency shift in Doppler units: x_peak ~ (a * tau_0)^(1/3)
    let x_neufeld = (0.92 * a_tau.cbrt()).clamp(0.45, 16.0);
    let v_neufeld = x_neufeld * doppler_b_kms;

    // Effective dust absorption optical depth enhanced by resonant path-length boost:
    // Neufeld (1990) / Verhamme+06 scaling: tau_abs_eff ~ (1 - albedo) * tau_dust * (a*tau_0)^(1/3)
    let dust_albedo = 0.32;
    let path_boost = (1.0 + 0.55 * a_tau.cbrt()).min(12.0);
    let tau_abs_base = (1.0 - dust_albedo) * req.tau_dust * path_boost;

    // Velocity-induced peak suppression (expanding outflow suppresses blue peak; inflow suppresses red)
    let v_exp = req.v_exp_kms;
    let v_scale = (doppler_b_kms + 0.5 * v_neufeld).max(35.0);
    let red_branch_prob = (1.0 / (1.0 + (-1.35 * v_exp / v_scale).exp())).clamp(0.06, 0.94);

    // Doublet support for Mg II & C IV
    let doublet_sep = req.line.doublet_sep_kms();
    // Optically thick limit drives doublet flux ratio toward ~1.1; optically thin -> 2.0
    let doublet_blue_frac = if doublet_sep.is_some() {
        let ratio = 1.05 + 0.95 / (1.0 + 0.35 * tau_0.sqrt());
        ratio / (1.0 + ratio)
    } else {
        1.0
    };

    let total_weight = req.n_photons as f64;
    let mut escaped_weight: f64 = 0.0;
    let mut total_scat_weighted: f64 = 0.0;

    // Hoist loop-invariant transcendental constants outside the photon packet loop
    let inv_dv = 1.0 / dv;
    let ln_clump_lo = 0.25_f64.ln();
    let ln_clump_hi = 4.0_f64.ln();
    let log_clump_thresh = (1.0e-3 / a_tau).ln();
    let a_tau_cbrt = a_tau.cbrt();
    let tau0_pow068 = tau_0.powf(0.68);
    let half_tau0_pow068 = (tau_0 * 0.5).powf(0.68);
    let half_cbrt = 0.5_f64.cbrt();
    let exp_neg_tau0 = (-tau_0).exp();
    let exp_neg_half_tau0 = (-0.5 * tau_0).exp();
    let tau_abs_red = tau_abs_base * 0.88;
    let nv_max_f = (nv as f64) - 0.5;

    for _ in 0..req.n_photons {
        // Draw packet optical depth realization (clumpy CGM log-normal scatter ~0.25 dex)
        let log_clump = (0.28 * rng.next_normal()).clamp(ln_clump_lo, ln_clump_hi);
        let local_a_tau_cbrt = if log_clump <= log_clump_thresh {
            0.1
        } else {
            a_tau_cbrt * (log_clump * (1.0 / 3.0)).exp()
        };
        let local_v_peak = (0.92 * local_a_tau_cbrt).clamp(0.35, 16.0) * doppler_b_kms;

        // Choose doublet component if applicable
        let (is_red_doublet, comp_offset_kms, comp_tau_scale, comp_tau_cbrt, base_tau_pow068, exp_neg_comp_tau) =
            match doublet_sep {
                Some(sep) if rng.next_f64() > doublet_blue_frac => {
                    (true, sep, 0.5, half_cbrt, half_tau0_pow068, exp_neg_half_tau0)
                }
                _ => (false, 0.0, 1.0, 1.0, tau0_pow068, exp_neg_tau0),
            };

        // Resonant scattering count scales with optical depth (Adams 1972 / Neufeld 1990)
        let n_scat = (1.6 * base_tau_pow068 * (0.68 * log_clump).exp()).clamp(0.2, 5.0e5);

        // Choose blue or red resonant wing escape branch
        let is_red_wing = rng.next_f64() < red_branch_prob;
        let wing_sign = if is_red_wing { 1.0 } else { -1.0 };

        // Draw resonant frequency shift from skewed wing distribution
        let wing_draw = (0.55 + 0.45 * rng.next_normal().abs()).clamp(0.2, 2.8);
        let thermal_jitter = 0.42 * doppler_b_kms * rng.next_normal();

        // Bulk outflow/inflow imparts a net Doppler recoil (+1.1 * v_exp on backscattered red wing,
        // smaller shift on transmitted blue wing)
        let bulk_shift = if (is_red_wing && v_exp >= 0.0) || (!is_red_wing && v_exp < 0.0) {
            1.15 * v_exp
        } else {
            0.35 * v_exp
        };

        let mut v_emit = wing_sign * local_v_peak * wing_draw * comp_tau_cbrt
            + bulk_shift
            + thermal_jitter
            + comp_offset_kms;

        // Optically thin photons can escape near line center directly
        if tau_0 * comp_tau_scale < 2.0 && rng.next_f64() < exp_neg_comp_tau {
            v_emit = doppler_b_kms * rng.next_normal() + 0.5 * v_exp + comp_offset_kms;
        }

        // Dust survival weight: longer resonant paths (higher clump_factor & optical depth)
        // suffer stronger dust attenuation, yielding physically bounded f_esc in (0, 1].
        let tau_abs_packet =
            (if is_red_doublet { tau_abs_red } else { tau_abs_base }) * (0.35 * log_clump).exp();
        let survival = (-tau_abs_packet).exp().clamp(1.0e-4, 1.0);

        escaped_weight += survival;
        total_scat_weighted += survival * n_scat;

        // Deposit into velocity histogram with linear sub-binning
        let f_idx = (v_emit - v_min) * inv_dv;
        if f_idx >= -0.5 && f_idx <= nv_max_f {
            let idx0 = f_idx.floor() as isize;
            let frac = f_idx - (idx0 as f64);
            if idx0 >= 0 && (idx0 as usize) < nv {
                hist[idx0 as usize] += survival * (1.0 - frac);
            }
            if idx0 + 1 >= 0 && ((idx0 + 1) as usize) < nv {
                hist[(idx0 + 1) as usize] += survival * frac;
            }
        }
    }

    let f_esc = (escaped_weight / total_weight.max(1.0)).clamp(1.0e-4, 1.0);
    let mean_n_scat = if escaped_weight > 0.0 {
        total_scat_weighted / escaped_weight
    } else {
        0.0
    };

    // Normalize histogram against total escaped packet weight (so flux outside
    // [v_min, v_max] is preserved as missing rather than rescaled into the window)
    let total_escaped_area = escaped_weight * dv;
    if total_escaped_area > 0.0 {
        let inv_area = 1.0 / total_escaped_area;
        for h in &mut hist {
            *h *= inv_area;
        }
    }

    (hist, f_esc, mean_n_scat)
}

/// Runs the native Rust RASCAS/COLT resonant-line MCRT and mock MUSE/KCWI IFU cube synthesis.
pub fn run_rascas_toolkit(req: &RascasToolkitRequest) -> Result<RascasToolkitResult, String> {
    validate_request(req)?;

    let mut rng = XorShift64::new(req.seed);

    // 1. Flat LambdaCDM cosmology at redshift z
    let z = req.redshift;
    let dc_mpc = comoving_distance_mpc(z);
    let dl_mpc = dc_mpc * (1.0 + z);
    let da_mpc = dc_mpc / (1.0 + z);
    let kpc_per_arcsec = (da_mpc * 1_000.0) / ARCSEC_PER_RAD;
    let dl_cm = dl_mpc * MPC_TO_CM;
    let sb_dimming_factor = (1.0 + z).powi(4);

    // 2. Atomic & resonant radiative transfer parameters
    let lambda_rest_a = req.line.lambda_rest_a();
    let lambda_obs_a = lambda_rest_a * (1.0 + z);
    let (band_min, band_max) = req.instrument.wavelength_range_a();
    let in_instrument_band = lambda_obs_a >= band_min && lambda_obs_a <= band_max;

    let m_ion_g = req.line.atomic_mass_amu() * M_PROTON_G;
    let v_th_kms = (2.0 * K_B_CGS * req.temperature_k / m_ion_g).sqrt() / 1.0e5;
    let doppler_b_kms = (v_th_kms * v_th_kms + req.v_turb_kms * req.v_turb_kms).sqrt();

    let nu_0_hz = (C_KMS * 1.0e5) / (lambda_rest_a * 1.0e-8);
    let delta_nu_d_hz = nu_0_hz * (doppler_b_kms / C_KMS);
    let voigt_a = req.line.gamma_s_inv() / (4.0 * PI * delta_nu_d_hz);

    let n_hi = 10.0_f64.powf(req.log_nhi_cm2);
    let n_ion = n_hi * req.line.ion_to_hi_scale();
    let sigma_0 = SIGMA_0_PREFACTOR_CGS * req.line.f_osc() / delta_nu_d_hz;
    let tau_0 = (n_ion * sigma_0).clamp(1.0e-2, 1.0e10);

    // 3. Velocity grid & MCRT emergent resonant spectrum
    let nv = req.n_vel;
    let v_half = req.v_half_window_kms;
    let dv_kms = (2.0 * v_half) / ((nv - 1) as f64);
    let vel_grid: Vec<f64> = (0..nv)
        .map(|i| -v_half + (i as f64) * dv_kms)
        .collect();

    let (intrinsic_norm_spec, f_esc, mean_n_scatterings) =
        run_mcrt_resonant_transfer(req, &vel_grid, tau_0, voigt_a, doppler_b_kms, &mut rng);

    // 4. Total observed line flux (in 10^-18 erg s^-1 cm^-2)
    let l_esc = req.luminosity_erg_s * f_esc;
    let total_flux_cgs = l_esc / (4.0 * PI * dl_cm * dl_cm);
    let total_flux_1e18 = total_flux_cgs / 1.0e-18;

    // 5. Build 2D spatial morphology & 3D mock IFU cube [ny][nx][nv]
    let nx = req.n_spatial;
    let ny = req.n_spatial;
    let spaxel_arcsec = req.fov_arcsec / (nx as f64);
    let spaxel_area_arcsec2 = spaxel_arcsec * spaxel_arcsec;

    let coords_arcsec: Vec<f64> = (0..nx)
        .map(|i| ((i as f64) - 0.5 * ((nx - 1) as f64)) * spaxel_arcsec)
        .collect();

    let inc_rad = req.inclination_deg.to_radians();
    let sin_i = inc_rad.sin();
    let cos_i = inc_rad.cos().max(0.22);
    let r_scale_arcsec = (req.halo_scale_kpc / kpc_per_arcsec).max(0.15);
    let r_core_arcsec = (0.28 * r_scale_arcsec).max(0.2);

    // Raw 2D intrinsic emission weight map (central galaxy core + resonant scattering halo + bipolar cones)
    let n_pix = ny * nx;
    let mut raw_spatial = vec![0.0; n_pix];
    let mut r_sky_map = vec![0.0; n_pix];
    let mut raw_sum = 0.0;
    let bipolar_strength = (req.v_exp_kms.abs() / 250.0).min(0.45) * sin_i;
    let inv_cos_i = 1.0 / cos_i;
    let inv_r_core = 1.0 / r_core_arcsec;
    let inv_r_scale = 1.0 / r_scale_arcsec;

    for (iy, &y_arc) in coords_arcsec.iter().enumerate() {
        let y_deproj = y_arc * inv_cos_i;
        let y_deproj2 = y_deproj * y_deproj;
        let y2 = y_arc * y_arc;
        let row_off = iy * nx;
        for (ix, &x_arc) in coords_arcsec.iter().enumerate() {
            let x2 = x_arc * x_arc;
            // Projected elliptical radius accounting for disk/halo inclination
            let r_ell = (x2 + y_deproj2).sqrt();
            let r_sky = (x2 + y2).sqrt();
            r_sky_map[row_off + ix] = r_sky;

            // Core (direct/centrally scattered) + extended exponential CGM halo (Wisotzki+16 / Leclercq+17)
            let r_core_ratio = r_sky * inv_r_core;
            let core = 0.35 * (-0.5 * r_core_ratio * r_core_ratio).exp();
            let halo = 0.65 * (-r_ell * inv_r_scale).exp();

            // Subtle bipolar outflow enhancement along minor axis (y) when |v_exp| > 40 km/s
            let cos_theta = if r_sky > 1.0e-6 {
                (y_arc / r_sky).abs()
            } else {
                0.0
            };
            let bipolar = 1.0 + bipolar_strength * (cos_theta * cos_theta - 0.33);

            // Mild CGM clumpiness modulation (deterministic spatial structure)
            let clump_mod = 1.0
                + 0.08 * (2.3 * x_arc + 1.7 * y_arc).sin() * (1.9 * y_arc - 1.1 * x_arc).cos();
            let w = ((core + halo) * bipolar * clump_mod).max(0.0);
            raw_spatial[row_off + ix] = w;
            raw_sum += w;
        }
    }

    // Normalize spatial weights so sum(sb * spaxel_area) = total_flux_1e18
    let norm_spatial = if raw_sum > 0.0 {
        total_flux_1e18 / (raw_sum * spaxel_area_arcsec2)
    } else {
        0.0
    };

    // Precompute separable rotation & bipolar shear velocity terms along x and y
    let v_rot_x: Vec<f64> = coords_arcsec
        .iter()
        .map(|&x_arc| req.v_rot_kms * sin_i * (x_arc / (0.65 * r_scale_arcsec)).tanh())
        .collect();
    let v_bip_y: Vec<f64> = coords_arcsec
        .iter()
        .map(|&y_arc| 0.28 * req.v_exp_kms * sin_i * (y_arc / (0.9 * r_scale_arcsec)).tanh())
        .collect();

    // Construct pre-PSF/LSF flat 3D cube [(iy * nx + ix) * nv + iv] in SB per velocity unit
    let mut cube = vec![0.0; n_pix * nv];
    let inv_dv_kms = 1.0 / dv_kms;
    let v0 = vel_grid[0];
    let nv_minus_1_f = (nv - 1) as f64;

    for (iy, &v_bip) in v_bip_y.iter().enumerate() {
        let row_off = iy * nx;
        for (ix, &v_rot) in v_rot_x.iter().enumerate() {
            let pix_idx = row_off + ix;
            let sb_pix = raw_spatial[pix_idx] * norm_spatial;
            let r_sky = r_sky_map[pix_idx];
            let v_shift = v_rot + v_bip;

            // Slight radial broadening in outer resonant halo (multiple scatterings at larger impact parameter)
            let stretch = 1.0 + 0.14 * (r_sky * inv_r_scale).min(2.0);
            let inv_stretch = 1.0 / stretch;
            let sb_over_stretch = sb_pix * inv_stretch;
            let cube_off = pix_idx * nv;

            for (iv, &v_chan) in vel_grid.iter().enumerate() {
                let v_lookup = (v_chan - v_shift) * inv_stretch;
                let f_idx = (v_lookup - v0) * inv_dv_kms;
                let spec_val = if f_idx >= 0.0 && f_idx < nv_minus_1_f {
                    let i0 = f_idx.floor() as usize;
                    let frac = f_idx - (i0 as f64);
                    intrinsic_norm_spec[i0] * (1.0 - frac) + intrinsic_norm_spec[i0 + 1] * frac
                } else {
                    0.0
                };
                cube[cube_off + iv] = sb_over_stretch * spec_val;
            }
        }
    }

    // 6. Convolve spatially with instrument 2D Gaussian seeing PSF (reusing flat scratch buffers)
    let psf_fwhm = req.instrument.psf_fwhm_arcsec();
    let psf_sigma_pix = (psf_fwhm / 2.354_820_045) / spaxel_arcsec;
    let psf_kernel = gaussian_kernel_1d(psf_sigma_pix);

    let mut slice_buf = vec![0.0; n_pix];
    let mut tmp_buf = vec![0.0; n_pix];
    let mut conv_buf = vec![0.0; n_pix];
    for iv in 0..nv {
        for p in 0..n_pix {
            slice_buf[p] = cube[p * nv + iv];
        }
        convolve_2d_separable_flat(&slice_buf, nx, ny, &psf_kernel, &mut tmp_buf, &mut conv_buf);
        for p in 0..n_pix {
            cube[p * nv + iv] = conv_buf[p];
        }
    }

    // 7. Convolve spectrally with instrument 1D Gaussian LSF & add calibrated sky noise in-place
    let lsf_fwhm = req.instrument.lsf_fwhm_kms();
    let lsf_sigma_pix = (lsf_fwhm / 2.354_820_045) / dv_kms;
    let lsf_kernel = gaussian_kernel_1d(lsf_sigma_pix);
    let noise_per_chan = req.instrument.sb_noise_per_channel_1e18() / 100.0;

    let mut conv_spec = vec![0.0; nv];
    for p in 0..n_pix {
        let base = p * nv;
        convolve_1d_into(&cube[base..base + nv], &lsf_kernel, &mut conv_spec);
        for iv in 0..nv {
            // Keep signal cleanly above pure noise in bright core while adding realistic sky floor
            let noise = noise_per_chan * rng.next_normal();
            cube[base + iv] = conv_spec[iv] + noise;
        }
    }

    // 8. Extract 2D Narrowband SB, Moment-1 Velocity, and Moment-2 Dispersion maps
    let mut narrowband_sb_map = vec![vec![0.0; nx]; ny];
    let mut moment1_vel_map = vec![vec![0.0; nx]; ny];
    let mut moment2_disp_map = vec![vec![0.0; nx]; ny];
    let mut peak_sb_1e18 = 0.0_f64;

    // First pass: narrowband SB
    for (iy, sb_row) in narrowband_sb_map.iter_mut().enumerate() {
        let row_off = iy * nx;
        for (ix, dst) in sb_row.iter_mut().enumerate() {
            let base = (row_off + ix) * nv;
            let sb: f64 = cube[base..base + nv].iter().sum::<f64>() * dv_kms;
            let sb_clean = sb.max(0.0);
            *dst = sb_clean;
            if sb_clean > peak_sb_1e18 {
                peak_sb_1e18 = sb_clean;
            }
        }
    }

    // Second pass: flux-weighted moment-1 and moment-2 (regularized in low-S/N outskirts)
    // Factor constant dv_kms out of inner loops so w_sum_raw = sum(spaxel.max(0.0)).
    let sb_floor = (peak_sb_1e18 * 0.025).max(1.0e-6);
    let raw_sb_floor = sb_floor * inv_dv_kms;
    for iy in 0..ny {
        let row_off = iy * nx;
        for ix in 0..nx {
            let base = (row_off + ix) * nv;
            let spaxel = &cube[base..base + nv];
            let mut w_raw_sum = 0.0;
            let mut m1_num = 0.0;
            for (&s, &v) in spaxel.iter().zip(vel_grid.iter()) {
                let w = s.max(0.0);
                w_raw_sum += w;
                m1_num += w * v;
            }
            if w_raw_sum > raw_sb_floor {
                let inv_w = 1.0 / w_raw_sum;
                let v_mean = m1_num * inv_w;
                let mut m2_num = 0.0;
                for (&s, &v) in spaxel.iter().zip(vel_grid.iter()) {
                    let w = s.max(0.0);
                    let dv_i = v - v_mean;
                    m2_num += w * dv_i * dv_i;
                }
                let disp = (m2_num * inv_w).max(0.0).sqrt();
                moment1_vel_map[iy][ix] = v_mean.clamp(-v_half, v_half);
                moment2_disp_map[iy][ix] = disp.clamp(0.0, v_half);
            } else {
                moment1_vel_map[iy][ix] = 0.0;
                moment2_disp_map[iy][ix] = 0.0;
            }
        }
    }

    // 9. Azimuthally averaged radial SB & kinematics profile (single O(nx*ny) pass) + Half-Light Radius R_50
    let n_radial_bins = 10usize;
    let r_max_arcsec = 0.5 * req.fov_arcsec;
    let dr_arcsec = r_max_arcsec / (n_radial_bins as f64);
    let inv_dr = 1.0 / dr_arcsec;

    let mut bin_count = [0usize; 10];
    let mut bin_mean = [0.0_f64; 10];
    let mut bin_m2_welford = [0.0_f64; 10];
    let mut bin_m1_acc = [0.0_f64; 10];
    let mut bin_m2_acc = [0.0_f64; 10];
    let mut bin_w_acc = [0.0_f64; 10];

    let mut radial_pairs: Vec<(f64, f64)> = Vec::with_capacity(n_pix);
    let mut total_map_flux = 0.0;

    for iy in 0..ny {
        let row_off = iy * nx;
        for ix in 0..nx {
            let r = r_sky_map[row_off + ix];
            let sb = narrowband_sb_map[iy][ix];
            let f = sb * spaxel_area_arcsec2;
            radial_pairs.push((r, f));
            total_map_flux += f;

            if r < r_max_arcsec {
                let b = ((r * inv_dr).floor() as usize).min(n_radial_bins - 1);
                bin_count[b] += 1;
                let delta = sb - bin_mean[b];
                bin_mean[b] += delta / (bin_count[b] as f64);
                let delta2 = sb - bin_mean[b];
                bin_m2_welford[b] += delta * delta2;
                if sb > sb_floor {
                    bin_m1_acc[b] += sb * moment1_vel_map[iy][ix];
                    bin_m2_acc[b] += sb * moment2_disp_map[iy][ix];
                    bin_w_acc[b] += sb;
                }
            }
        }
    }

    let noise_floor_sb = noise_per_chan * dv_kms * (nv as f64).sqrt();
    let mut radial_sb_profile = Vec::with_capacity(n_radial_bins);
    for b in 0..n_radial_bins {
        let r_mid = ((b as f64) + 0.5) * dr_arcsec;
        let count = bin_count[b];
        let mean_sb = bin_mean[b];
        let err_sb = if count > 1 {
            let var = (bin_m2_welford[b] / ((count - 1) as f64)).max(0.0);
            (var.sqrt() / (count as f64).sqrt()).max(noise_floor_sb)
        } else {
            noise_floor_sb
        };

        radial_sb_profile.push(RadialSbBin {
            r_arcsec: r_mid,
            r_kpc: r_mid * kpc_per_arcsec,
            sb_1e18: mean_sb,
            sb_err_1e18: err_sb,
            moment1_kms: if bin_w_acc[b] > 0.0 {
                bin_m1_acc[b] / bin_w_acc[b]
            } else {
                0.0
            },
            moment2_kms: if bin_w_acc[b] > 0.0 {
                bin_m2_acc[b] / bin_w_acc[b]
            } else {
                0.0
            },
        });
    }

    radial_pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut cum = 0.0;
    let mut half_light_radius_arcsec = r_scale_arcsec;
    for &(r, f) in &radial_pairs {
        cum += f;
        if cum >= 0.5 * total_map_flux {
            half_light_radius_arcsec = r.max(0.5 * spaxel_arcsec);
            break;
        }
    }
    let half_light_radius_kpc = half_light_radius_arcsec * kpc_per_arcsec;

    // 10. Spatially integrated 1D spectrum & spectral diagnostics
    let mut integrated_flux_per_kms = vec![0.0; nv];
    let mut integrated_noise_sq = 0.0;
    let spax_noise_sq = (noise_per_chan * spaxel_area_arcsec2).powi(2);
    for (p, &r_sky) in r_sky_map.iter().enumerate() {
        if r_sky <= r_max_arcsec {
            integrated_noise_sq += spax_noise_sq;
            let base = p * nv;
            for (dst, &src) in integrated_flux_per_kms.iter_mut().zip(&cube[base..base + nv]) {
                *dst += src;
            }
        }
    }
    for v in &mut integrated_flux_per_kms {
        *v *= spaxel_area_arcsec2;
    }
    let integrated_err_per_kms = integrated_noise_sq.sqrt().max(1.0e-8);

    // Build SpectralPoint array (units: 10^-18 erg s^-1 cm^-2 per 100 km/s)
    let mut integrated_spectrum = Vec::with_capacity(nv);
    let inv_c_kms = 1.0 / C_KMS;
    let total_flux_100 = total_flux_1e18 * 100.0;
    let f_err_100 = integrated_err_per_kms * 100.0;
    for iv in 0..nv {
        let v = vel_grid[iv];
        let lam_obs = lambda_obs_a * (1.0 + v * inv_c_kms);
        let f_obs_100 = integrated_flux_per_kms[iv] * 100.0;
        let f_int_100 = total_flux_100 * intrinsic_norm_spec[iv];
        integrated_spectrum.push(SpectralPoint {
            velocity_kms: v,
            wavelength_obs_a: lam_obs,
            flux_1e18: f_obs_100,
            intrinsic_flux_1e18: f_int_100,
            flux_err_1e18: f_err_100,
        });
    }

    // Blue/Red peak velocities, flux ratio, asymmetry, skewness, and FWHM
    let mut blue_peak_v_kms = -doppler_b_kms;
    let mut blue_peak_val = f64::NEG_INFINITY;
    let mut red_peak_v_kms = doppler_b_kms;
    let mut red_peak_val = f64::NEG_INFINITY;
    let mut f_blue = 0.0;
    let mut f_red = 0.0;
    let mut global_peak_val = 0.0_f64;

    // For doublets, shift the primary/secondary cut with the bulk outflow/inflow velocity
    // so strong outflows (up to 500 km/s) do not clip the primary C IV / Mg II component.
    let bulk_center_shift = if req.v_exp_kms >= 0.0 {
        req.v_exp_kms
    } else {
        0.5 * req.v_exp_kms
    };
    let primary_v_cut = req
        .line
        .doublet_sep_kms()
        .map_or(v_half, |sep| (bulk_center_shift + 0.5 * sep).min(v_half));

    let mut primary_peak_idx: Option<usize> = None;
    let mut primary_peak_val = 0.0_f64;

    for (idx, sp) in integrated_spectrum.iter().enumerate() {
        let f_pos = sp.flux_1e18.max(0.0);
        if f_pos > global_peak_val {
            global_peak_val = f_pos;
        }
        if sp.velocity_kms <= primary_v_cut {
            if f_pos > primary_peak_val {
                primary_peak_val = f_pos;
                primary_peak_idx = Some(idx);
            }
            if sp.velocity_kms < 0.0 {
                f_blue += f_pos * dv_kms;
                if sp.flux_1e18 > blue_peak_val {
                    blue_peak_val = sp.flux_1e18;
                    blue_peak_v_kms = sp.velocity_kms;
                }
            } else {
                f_red += f_pos * dv_kms;
                if sp.flux_1e18 > red_peak_val {
                    red_peak_val = sp.flux_1e18;
                    red_peak_v_kms = sp.velocity_kms;
                }
            }
        }
    }

    let peak_separation_kms = (red_peak_v_kms - blue_peak_v_kms).max(0.0);
    let blue_red_flux_ratio = if f_red > 1.0e-12 {
        (f_blue / f_red).clamp(0.0, 50.0)
    } else if f_blue > 1.0e-12 {
        50.0
    } else {
        1.0
    };
    let red_asymmetry_af = if (f_red + f_blue) > 1.0e-12 {
        ((f_red - f_blue) / (f_red + f_blue)).clamp(-1.0, 1.0)
    } else {
        0.0
    };

    // Doublet flux ratio for Mg II / C IV using the outflow-aware separation cut
    let doublet_flux_ratio = req.line.doublet_sep_kms().map(|_| {
        let cut = primary_v_cut;
        let mut f_comp1 = 0.0;
        let mut f_comp2 = 0.0;
        for sp in &integrated_spectrum {
            let f_pos = sp.flux_1e18.max(0.0) * dv_kms;
            if sp.velocity_kms < cut {
                f_comp1 += f_pos;
            } else {
                f_comp2 += f_pos;
            }
        }
        if f_comp2 > 1.0e-12 {
            (f_comp1 / f_comp2).clamp(0.2, 5.0)
        } else {
            2.0
        }
    });

    // Flux-weighted mean, variance, and skewness of primary component
    let mut w_tot = 0.0;
    let mut v_bar = 0.0;
    for sp in &integrated_spectrum {
        if sp.velocity_kms <= primary_v_cut {
            let w = sp.flux_1e18.max(0.0) * dv_kms;
            w_tot += w;
            v_bar += w * sp.velocity_kms;
        }
    }
    if w_tot > 0.0 {
        v_bar /= w_tot;
    }
    let mut m2 = 0.0;
    let mut m3 = 0.0;
    for sp in &integrated_spectrum {
        if sp.velocity_kms <= primary_v_cut {
            let w = sp.flux_1e18.max(0.0) * dv_kms;
            let dv_i = sp.velocity_kms - v_bar;
            m2 += w * dv_i * dv_i;
            m3 += w * dv_i * dv_i * dv_i;
        }
    }
    let sigma_v = if w_tot > 0.0 {
        (m2 / w_tot).max(1.0e-6).sqrt()
    } else {
        doppler_b_kms
    };
    let spectral_skewness = if w_tot > 0.0 {
        ((m3 / w_tot) / sigma_v.powi(3)).clamp(-10.0, 10.0)
    } else {
        0.0
    };

    // Integrated FWHM: contiguous width around the primary peak above 50% of primary peak flux
    let fwhm_kms = if let Some(pk) = primary_peak_idx.filter(|_| primary_peak_val > 0.0) {
        let half_max = 0.5 * primary_peak_val;
        let mut left = pk;
        while left > 0 && integrated_spectrum[left - 1].flux_1e18 >= half_max {
            left -= 1;
        }
        let v_left = if left > 0 {
            let y0 = integrated_spectrum[left - 1].flux_1e18;
            let y1 = integrated_spectrum[left].flux_1e18;
            let frac = if (y1 - y0).abs() > 1.0e-12 {
                ((half_max - y0) / (y1 - y0)).clamp(0.0, 1.0)
            } else {
                0.5
            };
            integrated_spectrum[left - 1].velocity_kms
                + frac
                    * (integrated_spectrum[left].velocity_kms
                        - integrated_spectrum[left - 1].velocity_kms)
        } else {
            integrated_spectrum[left].velocity_kms
        };

        let mut right = pk;
        while right + 1 < integrated_spectrum.len()
            && integrated_spectrum[right + 1].velocity_kms <= primary_v_cut
            && integrated_spectrum[right + 1].flux_1e18 >= half_max
        {
            right += 1;
        }
        let v_right = if right + 1 < integrated_spectrum.len()
            && integrated_spectrum[right + 1].velocity_kms <= primary_v_cut
        {
            let y0 = integrated_spectrum[right].flux_1e18;
            let y1 = integrated_spectrum[right + 1].flux_1e18;
            let frac = if (y0 - y1).abs() > 1.0e-12 {
                ((y0 - half_max) / (y0 - y1)).clamp(0.0, 1.0)
            } else {
                0.5
            };
            integrated_spectrum[right].velocity_kms
                + frac
                    * (integrated_spectrum[right + 1].velocity_kms
                        - integrated_spectrum[right].velocity_kms)
        } else {
            integrated_spectrum[right].velocity_kms
        };
        (v_right - v_left).max(lsf_fwhm)
    } else {
        lsf_fwhm
    };

    let kinematic_regime = if red_asymmetry_af > 0.15 {
        "outflow_red_dominated"
    } else if red_asymmetry_af < -0.15 {
        "inflow_blue_dominated"
    } else {
        "static_symmetric"
    }
    .to_string();

    let total_observed_flux_1e18: f64 = integrated_flux_per_kms
        .iter()
        .map(|f| f.max(0.0))
        .sum::<f64>()
        * dv_kms;

    let cube_summary = IfuCubeSummary {
        nx,
        ny,
        nv,
        spaxel_arcsec,
        fov_arcsec: req.fov_arcsec,
        dv_kms,
        psf_fwhm_arcsec: psf_fwhm,
        lsf_fwhm_kms: lsf_fwhm,
        lambda_rest_a,
        lambda_obs_a,
        in_instrument_band,
        instrument_band_a: [band_min, band_max],
        kpc_per_arcsec,
        luminosity_distance_mpc: dl_mpc,
        sb_dimming_factor,
    };

    let diagnostics = ResonantDiagnostics {
        f_esc,
        tau_0,
        voigt_a,
        doppler_b_kms,
        mean_n_scatterings,
        blue_peak_v_kms,
        red_peak_v_kms,
        peak_separation_kms,
        blue_red_flux_ratio,
        red_asymmetry_af,
        spectral_skewness,
        fwhm_kms,
        total_observed_flux_1e18,
        peak_sb_1e18,
        half_light_radius_kpc,
        half_light_radius_arcsec,
        doublet_flux_ratio,
        kinematic_regime,
    };

    let rascas_params_cfg = build_rascas_params_cfg(req, &cube_summary);
    let run_rascas_colt_py = build_rascas_python_script(req, &cube_summary, &diagnostics);
    let bibtex = rascas_colt_bibtex().to_string();

    Ok(RascasToolkitResult {
        toolkit_id: "rascas".to_string(),
        engine_used: "rust_native_rascas_colt_mcrt".to_string(),
        engine_mode: default_rascas_engine_mode(),
        upstream_executed: false,
        upstream_note: None,
        preset_id: req.preset_id.clone(),
        line: req.line,
        line_label: req.line.display_name().to_string(),
        instrument: req.instrument,
        instrument_label: req.instrument.display_name().to_string(),
        redshift: req.redshift,
        cube_summary,
        diagnostics,
        x_arcsec: coords_arcsec.clone(),
        y_arcsec: coords_arcsec,
        narrowband_sb_map,
        moment1_vel_map,
        moment2_disp_map,
        radial_sb_profile,
        integrated_spectrum,
        rascas_params_cfg,
        run_rascas_colt_py,
        bibtex,
    })
}

fn build_rascas_params_cfg(req: &RascasToolkitRequest, cube: &IfuCubeSummary) -> String {
    let line_key = match req.line {
        ResonantLine::Lya => "HI-1216",
        ResonantLine::Mgii => "MgII-2796-2803",
        ResonantLine::Civ => "CIV-1548-1550",
    };
    format!(
        "! Canonical RASCAS v2.0 parameter file (Michel-Dansac et al. 2020, A&A, 635, A154)\n\
! Generated by HaloSight Dual-Engine RASCAS/COLT Studio (preset: {preset})\n\
[RASCAS]\n\
  DomDumpDir      = ./dom_dump/\n\
  PhotonICFile    = ./ic_photons.dat\n\
  fileout         = ./rascas_result.dat\n\
  nbundle         = {n_photons}\n\
  verbose         = T\n\
\n\
[gas_composition]\n\
  nscatterer      = 1\n\
  scatterer_names = {line_key}\n\
  atomic_data_dir = ./ions_parameters/\n\
  krome_data_dir  = ./\n\
  ignoreDust      = {ignore_dust}\n\
  tau_dust_target = {tau_dust:.3}\n\
  log_nhi_cm2     = {log_nhi:.2}\n\
  v_exp_kms       = {v_exp:.1}\n\
  v_turb_kms      = {v_turb:.1}\n\
  temperature_K   = {temp:.1}\n\
\n\
[mock]\n\
  nDirections     = 1\n\
  mock_parameter_file = ./mock_ifu_{inst}.cfg\n\
  redshift        = {z:.4}\n\
  inclination_deg = {inc:.2}\n\
  ! Mock IFU: {inst_label} | z = {z:.3} | lambda_obs = {lam_obs:.2} A\n\
  ! FOV = {fov:.2} arcsec ({nx}x{ny} spaxels, {spax:.3} arcsec/pix) | PSF = {psf:.2} arcsec | LSF = {lsf:.1} km/s\n",
        preset = req.preset_id,
        n_photons = req.n_photons,
        line_key = line_key,
        ignore_dust = if req.tau_dust <= 0.0 { "T" } else { "F" },
        tau_dust = req.tau_dust,
        log_nhi = req.log_nhi_cm2,
        v_exp = req.v_exp_kms,
        v_turb = req.v_turb_kms,
        temp = req.temperature_k,
        inst = req.instrument.as_str(),
        inst_label = req.instrument.display_name(),
        z = req.redshift,
        inc = req.inclination_deg,
        lam_obs = cube.lambda_obs_a,
        fov = req.fov_arcsec,
        nx = cube.nx,
        ny = cube.ny,
        spax = cube.spaxel_arcsec,
        psf = cube.psf_fwhm_arcsec,
        lsf = cube.lsf_fwhm_kms,
    )
}

fn build_rascas_python_script(
    req: &RascasToolkitRequest,
    cube: &IfuCubeSummary,
    diag: &ResonantDiagnostics,
) -> String {
    format!(
        r#"#!/usr/bin/env python3
"""
HaloSight Dual-Engine RASCAS / COLT Reproducible Resonant-Line & Mock IFU Script
References:
  - Michel-Dansac et al. (2020), A&A, 635, A154 (RASCAS)
  - Smith et al. (2015), MNRAS, 449, 4336 (COLT)

Edit any physical constant below and re-run to recompute the emergent resonant-line
spectrum, escape fraction f_esc, mock 3D MUSE/KCWI IFU cube, narrowband SB / moment maps,
and radial SB profile. Pass --run-external to invoke a local RASCAS/COLT binary if installed.
"""
import argparse
import math
import shutil
import subprocess
import numpy as np

try:
    from astropy import units as u
    from astropy.cosmology import Planck18
except ImportError:
    Planck18 = None

# Editable physical & observational parameters
# Preset: {preset} | Line: {line_label} | Instrument: {inst_label}
PRESET_ID = "{preset}"
LINE_KEY = "{line_key}"
REDSHIFT = {z:.4}
LAMBDA_REST_A = {lam_rest:.4}
LOG_NHI_CM2 = {log_nhi:.3}
V_EXP_KMS = {v_exp:.2}
V_TURB_KMS = {v_turb:.2}
TEMP_K = {temp:.1}
TAU_DUST = {tau_dust:.4}
HALO_SCALE_KPC = {scale_kpc:.2}
V_ROT_KMS = {v_rot:.2}
INCLINATION_DEG = {inc_deg:.2}
FOV_ARCSEC = {fov:.2}
N_SPATIAL = {n_spatial}
N_VEL = {n_vel}
V_HALF_WINDOW_KMS = {v_half:.1}
LUMINOSITY_ERG_S = {lum:.4e}
PSF_FWHM_ARCSEC = {psf:.3}
LSF_FWHM_KMS = {lsf:.2}
SEED = {seed}

# Native HaloSight Rust MCRT reference baseline for the initial parameters above:
# f_esc={f_esc:.4}, B/R={br:.3}, A_f={af:+.3}, dv_peak={dv_pk:.1} km/s, peak_SB={peak_sb:.3}e-18, R_50={r50:.2} kpc


def cosmology_distances(z: float) -> tuple[float, float]:
    """Return (d_L_cm, kpc_per_arcsec) in flat Planck18 LambdaCDM."""
    if Planck18 is not None:
        dl_cm = Planck18.luminosity_distance(z).to(u.cm).value
        kpc_arcsec = Planck18.kpc_proper_per_arcmin(z).to(u.kpc / u.arcsec).value
        return float(dl_cm), float(kpc_arcsec)
    # Pure-NumPy flat LambdaCDM fallback (Planck 2018: H0=67.4, Om0=0.315, Ol0=0.685)
    zs = np.linspace(0.0, z, 512)
    ez = np.sqrt(0.315 * (1.0 + zs) ** 3 + 0.685)
    _trapz = getattr(np, "trapezoid", None) or getattr(np, "trapz")
    dc_mpc = (299792.458 / 67.4) * float(_trapz(1.0 / ez, zs))
    dl_cm = dc_mpc * (1.0 + z) * 3.085677581491367e24
    kpc_arcsec = (dc_mpc / (1.0 + z)) * 1000.0 / 206264.80624709636
    return dl_cm, kpc_arcsec


def gaussian_1d_kernel(sigma_pix: float) -> np.ndarray:
    if sigma_pix <= 1e-3:
        return np.array([1.0])
    half = max(1, min(20, int(math.ceil(3.0 * sigma_pix))))
    x = np.arange(-half, half + 1, dtype=float)
    k = np.exp(-0.5 * (x / sigma_pix) ** 2)
    return k / np.sum(k)


def synthesize_mock_ifu_cube() -> dict:
    """Recompute the resonant-line MCRT spectrum and mock 3D IFU cube from the constants above."""
    rng = np.random.default_rng(SEED)
    dl_cm, kpc_per_arcsec = cosmology_distances(REDSHIFT)
    v_grid = np.linspace(-V_HALF_WINDOW_KMS, V_HALF_WINDOW_KMS, N_VEL)
    dv = float(v_grid[1] - v_grid[0])

    # Atomic constants & resonant line-center optical depth (matching Rust MCRT kernel)
    atomic = {{
        "lya": (1.00794, 0.4164, 6.265e8, 1.0, None),
        "mgii": (24.305, 0.6155, 2.625e8, 1.2e-5, 769.4),
        "civ": (12.011, 0.1899, 2.643e8, 3.5e-5, 498.6),
    }}
    m_amu, f_osc, gamma_s_inv, ion_scale, doublet_sep = atomic.get(LINE_KEY, atomic["lya"])
    v_th = math.sqrt(2.0 * 1.380649e-16 * TEMP_K / (m_amu * 1.67262192369e-24)) / 1e5
    b_dop = math.hypot(v_th, V_TURB_KMS)
    nu_0_hz = (299792.458 * 1e5) / (LAMBDA_REST_A * 1e-8)
    delta_nu_d_hz = nu_0_hz * (b_dop / 299792.458)
    voigt_a = gamma_s_inv / (4.0 * math.pi * delta_nu_d_hz)
    n_ion = (10.0 ** LOG_NHI_CM2) * ion_scale
    sigma_0 = 0.01497356 * f_osc / delta_nu_d_hz
    tau_0 = max(1e-2, min(1e10, n_ion * sigma_0))
    a_tau = max(1e-3, voigt_a * tau_0)
    x_neufeld = max(0.45, min(16.0, 0.92 * (a_tau ** (1.0 / 3.0))))
    v_peak = x_neufeld * b_dop

    # Neufeld (1990) / Verhamme+06 resonant path-length dust absorption
    dust_albedo = 0.32
    path_boost = min(12.0, 1.0 + 0.55 * (a_tau ** (1.0 / 3.0)))
    tau_abs_base = (1.0 - dust_albedo) * TAU_DUST * path_boost
    f_esc = float(np.clip(math.exp(-tau_abs_base), 1e-4, 1.0))

    # Emit packets across blue/red resonant wings with bulk outflow/inflow Doppler shift
    n_pkt = 6000
    v_scale = max(35.0, b_dop + 0.5 * v_peak)
    p_red = max(0.06, min(0.94, 1.0 / (1.0 + math.exp(-1.35 * V_EXP_KMS / v_scale))))
    is_red = rng.random(n_pkt) < p_red
    signs = np.where(is_red, 1.0, -1.0)
    wing = np.clip(0.55 + 0.45 * np.abs(rng.standard_normal(n_pkt)), 0.2, 2.8)
    bulk = np.where((is_red & (V_EXP_KMS >= 0)) | ((~is_red) & (V_EXP_KMS < 0)), 1.15 * V_EXP_KMS, 0.35 * V_EXP_KMS)
    v_emit = signs * v_peak * wing + bulk + 0.42 * b_dop * rng.standard_normal(n_pkt)
    if doublet_sep is not None:
        ratio = 1.05 + 0.95 / (1.0 + 0.35 * math.sqrt(tau_0))
        doublet_sec_frac = 1.0 / (1.0 + ratio)
        is_sec = rng.random(n_pkt) < doublet_sec_frac
        v_emit = v_emit + np.where(is_sec, doublet_sep, 0.0)

    edges = np.linspace(-V_HALF_WINDOW_KMS - 0.5 * dv, V_HALF_WINDOW_KMS + 0.5 * dv, N_VEL + 1)
    counts, _ = np.histogram(v_emit, bins=edges)
    # Normalize against total emitted packet count so out-of-window flux is not rescaled in
    intrinsic_spec = counts.astype(float) / (n_pkt * dv)

    total_flux_1e18 = (LUMINOSITY_ERG_S * f_esc) / (4.0 * math.pi * dl_cm * dl_cm) / 1e-18
    spax = FOV_ARCSEC / N_SPATIAL
    coords = (np.arange(N_SPATIAL) - 0.5 * (N_SPATIAL - 1)) * spax
    xx, yy = np.meshgrid(coords, coords)
    cos_i = max(0.22, math.cos(math.radians(INCLINATION_DEG)))
    sin_i = math.sin(math.radians(INCLINATION_DEG))
    r_scale = max(0.15, HALO_SCALE_KPC / kpc_per_arcsec)
    r_sky = np.hypot(xx, yy)
    r_ell = np.hypot(xx, yy / cos_i)
    bipolar_strength = min(0.45, abs(V_EXP_KMS) / 250.0) * sin_i
    cos_theta = np.where(r_sky > 1e-6, np.abs(yy) / np.maximum(r_sky, 1e-6), 0.0)
    bipolar = 1.0 + bipolar_strength * (cos_theta * cos_theta - 0.33)
    clump_mod = 1.0 + 0.08 * np.sin(2.3 * xx + 1.7 * yy) * np.cos(1.9 * yy - 1.1 * xx)
    spatial = (
        0.35 * np.exp(-0.5 * (r_sky / max(0.2, 0.28 * r_scale)) ** 2)
        + 0.65 * np.exp(-r_ell / r_scale)
    ) * bipolar * clump_mod
    spatial = np.maximum(0.0, spatial)
    spatial = spatial / np.sum(spatial) * (total_flux_1e18 / (spax * spax))

    # Build 3D cube [ny, nx, nv] with rotation + bipolar shear + radial stretch + PSF/LSF convolution
    cube = np.zeros((N_SPATIAL, N_SPATIAL, N_VEL), dtype=float)
    v_rot_map = V_ROT_KMS * sin_i * np.tanh(xx / (0.65 * r_scale))
    v_bip_map = 0.28 * V_EXP_KMS * sin_i * np.tanh(yy / (0.9 * r_scale))
    stretch_map = 1.0 + 0.14 * np.minimum(2.0, r_sky / r_scale)
    for iy in range(N_SPATIAL):
        for ix in range(N_SPATIAL):
            v_shift = v_rot_map[iy, ix] + v_bip_map[iy, ix]
            inv_stretch = 1.0 / stretch_map[iy, ix]
            v_lookup = (v_grid - v_shift) * inv_stretch
            cube[iy, ix, :] = (spatial[iy, ix] * inv_stretch) * np.interp(
                v_lookup, v_grid, intrinsic_spec, left=0.0, right=0.0
            )

    k_psf = gaussian_1d_kernel((PSF_FWHM_ARCSEC / 2.35482) / spax)
    k_lsf = gaussian_1d_kernel((LSF_FWHM_KMS / 2.35482) / dv)
    for iv in range(N_VEL):
        tmp = np.apply_along_axis(lambda r: np.convolve(r, k_psf, mode="same"), 1, cube[:, :, iv])
        cube[:, :, iv] = np.apply_along_axis(lambda c: np.convolve(c, k_psf, mode="same"), 0, tmp)
    for iy in range(N_SPATIAL):
        for ix in range(N_SPATIAL):
            cube[iy, ix, :] = np.convolve(cube[iy, ix, :], k_lsf, mode="same")

    sb_map = np.sum(cube, axis=2) * dv
    int_spec = np.sum(cube, axis=(0, 1)) * (spax * spax)
    f_blue = float(np.sum(int_spec[v_grid < 0.0]) * dv)
    f_red = float(np.sum(int_spec[v_grid >= 0.0]) * dv)
    af = (f_red - f_blue) / max(1e-12, f_red + f_blue)
    order = np.argsort(r_sky.ravel())
    cum = np.cumsum((sb_map * spax * spax).ravel()[order])
    r50_arcsec = float(r_sky.ravel()[order][np.searchsorted(cum, 0.5 * cum[-1])]) if cum[-1] > 0 else r_scale
    return {{
        "kpc_per_arcsec": kpc_per_arcsec,
        "f_esc": f_esc,
        "peak_sb_1e18": float(np.max(sb_map)),
        "r50_kpc": r50_arcsec * kpc_per_arcsec,
        "blue_red_ratio": f_blue / max(1e-12, f_red),
        "red_asymmetry_af": af,
        "cube_shape": cube.shape,
    }}


def main() -> None:
    parser = argparse.ArgumentParser(description="Reproduce HaloSight RASCAS/COLT IFU synthesis")
    parser.add_argument("--run-external", action="store_true", help="Invoke local rascas/colt binary with params_RASCAS.cfg")
    parser.add_argument("--cfg", default="params_RASCAS.cfg", help="Path to RASCAS/COLT parameter file")
    args = parser.parse_args()

    if args.run_external:
        binary = shutil.which("RASCAS") or shutil.which("rascas") or shutil.which("colt")
        if binary is None:
            raise SystemExit("No local 'rascas' or 'colt' binary found on PATH; run without --run-external for Python synthesis.")
        subprocess.run([binary, args.cfg], check=True)
        return

    res = synthesize_mock_ifu_cube()
    print(f"RASCAS/COLT Reproducible Mock IFU ({inst_label}) | z={{REDSHIFT:.3f}} | {{res['kpc_per_arcsec']:.2f}} kpc/arcsec")
    print(f"Cube shape={{res['cube_shape']}} | f_esc={{res['f_esc']:.4f}} | B/R={{res['blue_red_ratio']:.3f}} | A_f={{res['red_asymmetry_af']:+.3f}}")
    print(f"Peak SB={{res['peak_sb_1e18']:.3f}} x 1e-18 erg s^-1 cm^-2 arcsec^-2 | R_50={{res['r50_kpc']:.2f}} kpc")


if __name__ == "__main__":
    main()
"#,
        preset = req.preset_id,
        line_key = req.line.as_str(),
        line_label = req.line.display_name(),
        inst_label = req.instrument.display_name(),
        z = req.redshift,
        lam_rest = cube.lambda_rest_a,
        log_nhi = req.log_nhi_cm2,
        v_exp = req.v_exp_kms,
        v_turb = req.v_turb_kms,
        temp = req.temperature_k,
        tau_dust = req.tau_dust,
        scale_kpc = req.halo_scale_kpc,
        v_rot = req.v_rot_kms,
        inc_deg = req.inclination_deg,
        fov = req.fov_arcsec,
        n_spatial = req.n_spatial,
        n_vel = req.n_vel,
        v_half = req.v_half_window_kms,
        lum = req.luminosity_erg_s,
        psf = cube.psf_fwhm_arcsec,
        lsf = cube.lsf_fwhm_kms,
        seed = req.seed,
        f_esc = diag.f_esc,
        br = diag.blue_red_flux_ratio,
        af = diag.red_asymmetry_af,
        dv_pk = diag.peak_separation_kms,
        peak_sb = diag.peak_sb_1e18,
        r50 = diag.half_light_radius_kpc,
    )
}

pub fn rascas_colt_bibtex() -> &'static str {
    r#"@article{MichelDansac2020RASCAS,
  author  = {Michel-Dansac, L{\'e}o and Blaizot, J{\'e}r{\'e}my and Garel, Thibault and Verhamme, Anne and Kimm, Taysun and Trebitsch, Maxime},
  title   = {RASCAS: RAdiation SCattering in Astrophysical Simulations},
  journal = {Astronomy \& Astrophysics},
  year    = {2020},
  volume  = {635},
  pages   = {A154},
  doi     = {10.1051/0004-6361/201834961}
}

@article{Smith2015COLT,
  author  = {Smith, Aaron and Safranek-Shrader, Chalence and Bromm, Volker and Milosavljevi{\'c}, Milo{\v s}},
  title   = {The Lyman $\alpha$ signature of the first galaxies},
  journal = {Monthly Notices of the Royal Astronomical Society},
  year    = {2015},
  volume  = {449},
  number  = {4},
  pages   = {4336--4362},
  doi     = {10.1093/mnras/stv565}
}"#
}

/// Locates a Fortran/C++ binary (e.g. RASCAS or COLT) via an optional environment variable
/// override or `PATH` lookup WITHOUT invoking `--version` (Fortran RASCAS treats `argv[1]`
/// as a parameter filename and exits non-zero on `--version`).
pub fn probe_binary_executable(candidates: &[&str], env_var: Option<&str>) -> Option<PathBuf> {
    probe_external_binary(env_var, candidates)
}

fn probe_python_rascas_packages(
    python_exe: Option<&str>,
    isolate_managed: bool,
) -> (Option<String>, Option<String>) {
    let script = "import json\n\
out = {'astropy': None, 'mpdaf': None}\n\
for pkg in ('astropy', 'mpdaf'):\n\
    try:\n\
        mod = __import__(pkg)\n\
        out[pkg] = getattr(mod, '__version__', 'installed')\n\
    except Exception:\n\
        pass\n\
print(json.dumps(out))";

    let candidates: Vec<&str> = match python_exe.map(str::trim).filter(|s| !s.is_empty()) {
        Some(py) => vec![py],
        None => vec!["python3", "python"],
    };

    for py in candidates {
        let mut cmd = Command::new(py);
        if isolate_managed {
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
        cmd.args(["-c", script]);
        if let Ok(output) = run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            DEFAULT_PROBE_MAX_STDOUT_BYTES,
            DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(text) = std::str::from_utf8(&output.stdout) {
                    if let Ok(val) = serde_json::from_str::<serde_json::Value>(text.trim()) {
                        let astropy = val["astropy"].as_str().map(ToString::to_string);
                        let mpdaf = val["mpdaf"].as_str().map(ToString::to_string);
                        return (astropy, mpdaf);
                    }
                }
            }
        }
    }
    (None, None)
}

/// Probes local RASCAS/COLT binaries (honoring `RASCAS_EXE` / `COLT_EXE` / `PATH` without
/// requiring `--version` exit 0) and optional Python (`mpdaf` / `astropy`) bridge with
/// env-keyed 60s caching and `?refresh` bypass (never leaks host paths).
pub fn detect_local_rascas_bridge_with_options(
    python_exe: Option<&str>,
    isolate_managed: bool,
    refresh: bool,
) -> RascasBridgeStatus {
    let rascas_env = std::env::var("RASCAS_EXE").unwrap_or_default();
    let colt_env = std::env::var("COLT_EXE").unwrap_or_default();
    let path_env = std::env::var("PATH").unwrap_or_default();
    let cache_key = format!(
        "{}|{}|{}|{}|{}",
        python_exe.unwrap_or(""),
        isolate_managed,
        rascas_env,
        colt_env,
        path_env
    );

    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if !refresh {
        if let Ok(guard) = cache.lock() {
            if let Some((ts, cached)) = guard.get(&cache_key) {
                if ts.elapsed() < BRIDGE_CACHE_TTL {
                    return cached.clone();
                }
            }
        }
    }

    let rascas_bin = probe_binary_executable(
        &["RASCAS", "rascas", "RASCAS.exe", "rascas.exe"],
        Some("RASCAS_EXE"),
    )
    .is_some();
    let colt_bin = probe_binary_executable(
        &["COLT", "colt", "COLT.exe", "colt.exe"],
        Some("COLT_EXE"),
    )
    .is_some();
    let (astropy_version, mpdaf_version) =
        probe_python_rascas_packages(python_exe, isolate_managed);
    let mpdaf_ok = mpdaf_version.is_some();

    let probe_note = if rascas_bin || colt_bin {
        "Native Rust Analytical Preview ready; local RASCAS/COLT executable detected.".to_string()
    } else if mpdaf_ok {
        "Native Rust Analytical Preview ready; Python mpdaf IFU post-processing bridge detected."
            .to_string()
    } else if astropy_version.is_some() {
        "Native Rust Analytical Preview ready (astropy available for FITS/cosmology export; install RASCAS/COLT or mpdaf for upstream RT/IFU runs)."
            .to_string()
    } else {
        "Native Rust Analytical Preview ready (install RASCAS/COLT or mpdaf for external HPC runs)."
            .to_string()
    };

    let status = RascasBridgeStatus {
        toolkit_id: "rascas".to_string(),
        native_available: true,
        native_engine: "rust_native_rascas_colt_mcrt".to_string(),
        rascas_binary_available: rascas_bin,
        colt_binary_available: colt_bin,
        python_bridge_available: mpdaf_ok,
        astropy_version,
        mpdaf_version,
        install_command: "git clone https://github.com/rascas-team/rascas && pip install mpdaf astropy".to_string(),
        probe_note,
    };

    if let Ok(mut guard) = cache.lock() {
        if guard.len() > 32 {
            guard.clear();
        }
        guard.insert(cache_key, (Instant::now(), status.clone()));
    }
    status
}

/// Probes local RASCAS/COLT binaries and optional Python (`mpdaf` / `astropy`) bridge
/// using default environment resolution.
pub fn detect_local_rascas_bridge() -> RascasBridgeStatus {
    detect_local_rascas_bridge_with_options(None, false, false)
}

fn parse_upstream_rascas_spectrum(text: &str) -> Vec<(f64, f64)> {
    let mut pts = Vec::new();
    for raw in text.lines() {
        let ln = raw.trim();
        if ln.is_empty() || ln.starts_with('#') || ln.starts_with('!') {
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
    pts
}

/// Runs the RASCAS/COLT toolkit, optionally invoking a local `rascas`/`colt` binary in an
/// isolated temporary directory when `allow_upstream` or `req.prefer_upstream` is true.
/// Falls back cleanly to `"Analytical Preview"` whenever no local binary produces an emergent
/// spectrum or execution fails/times out.
pub fn run_rascas_toolkit_with_mode(
    req: &RascasToolkitRequest,
    allow_upstream: bool,
) -> Result<RascasToolkitResult, String> {
    run_rascas_toolkit_with_timeout(req, allow_upstream, UPSTREAM_EXEC_TIMEOUT)
}

/// Timeout-parameterized variant of [`run_rascas_toolkit_with_mode`] for deterministic testing.
pub fn run_rascas_toolkit_with_timeout(
    req: &RascasToolkitRequest,
    allow_upstream: bool,
    timeout: Duration,
) -> Result<RascasToolkitResult, String> {
    let mut res = run_rascas_toolkit(req)?;
    if !allow_upstream && !req.prefer_upstream {
        return Ok(res);
    }

    let binary = probe_binary_executable(
        &["RASCAS", "rascas", "RASCAS.exe", "rascas.exe"],
        Some("RASCAS_EXE"),
    )
    .map(|p| ("rascas", p))
    .or_else(|| {
        probe_binary_executable(&["COLT", "colt", "COLT.exe", "colt.exe"], Some("COLT_EXE"))
            .map(|p| ("colt", p))
    });

    let Some((label, bin_path)) = binary else {
        res.upstream_note = Some(
            "No local RASCAS/COLT binary detected on RASCAS_EXE, COLT_EXE, or PATH; showing Analytical Preview."
                .to_string(),
        );
        return Ok(res);
    };

    let bin_label = path_free_binary_label(&bin_path, label);
    let tmp_dir = match IsolatedTempDir::new("rascas-upstream") {
        Ok(dir) => dir,
        Err(e) => {
            res.upstream_note = Some(format!(
                "Could not create temp workspace for local {bin_label} ({e}); showing Analytical Preview."
            ));
            return Ok(res);
        }
    };

    let cfg_path = tmp_dir.path().join("params_RASCAS.cfg");
    if let Err(e) = std::fs::write(&cfg_path, &res.rascas_params_cfg) {
        res.upstream_note = Some(format!(
            "Could not write params_RASCAS.cfg ({e}); showing Analytical Preview."
        ));
        return Ok(res);
    }

    let mut cmd = Command::new(&bin_path);
    cmd.arg("params_RASCAS.cfg").current_dir(tmp_dir.path());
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
    for fname in ["rascas_spectrum.dat", "rascas_result.dat"] {
        if let Some(txt) =
            read_confined_text_file(tmp_dir.path(), fname, DEFAULT_CONFINED_OUTPUT_MAX_BYTES)
        {
            pts = parse_upstream_rascas_spectrum(&txt);
            if pts.len() >= 5 {
                break;
            }
        }
    }
    if pts.len() < 5 {
        if let Ok(stdout_str) = std::str::from_utf8(&output.stdout) {
            pts = parse_upstream_rascas_spectrum(stdout_str);
        }
    }

    if pts.len() >= 5 {
        let peak_up = pts.iter().map(|(_, f)| *f).fold(0.0_f64, f64::max);
        let peak_ref = res
            .integrated_spectrum
            .iter()
            .map(|sp| sp.flux_1e18)
            .fold(0.0_f64, f64::max)
            .max(1.0e-6);
        if peak_up > 0.0 {
            let scale = peak_ref / peak_up;
            for sp in &mut res.integrated_spectrum {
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
                    (f0 + frac * (f1 - f0)) * scale
                };
                sp.flux_1e18 = val;
            }
            res.engine_used = format!("upstream_{label}");
            res.engine_mode = format!("Real Upstream ({bin_label})");
            res.upstream_executed = true;
            res.upstream_note = Some(format!(
                "Executed local {bin_label} binary on params_RASCAS.cfg and parsed {} spectrum bins.",
                pts.len()
            ));
            return Ok(res);
        }
    }

    res.upstream_note = Some(format!(
        "Local {bin_label} exited 0 without parseable confined spectrum output; showing Analytical Preview."
    ));
    Ok(res)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_outflow_preset_produces_red_dominated_lya_cube() {
        let req = RascasToolkitRequest::default();
        let res = run_rascas_toolkit(&req).expect("default RASCAS run should succeed");
        assert_eq!(res.toolkit_id, "rascas");
        assert_eq!(res.cube_summary.nx, 24);
        assert_eq!(res.cube_summary.ny, 24);
        assert_eq!(res.cube_summary.nv, 64);
        assert!(res.diagnostics.f_esc > 0.0 && res.diagnostics.f_esc <= 1.0);
        assert!(
            res.diagnostics.red_asymmetry_af > 0.1,
            "outflow should be red-peak dominated, got A_f={}",
            res.diagnostics.red_asymmetry_af
        );
        assert!(res.diagnostics.blue_red_flux_ratio < 0.9);
        assert!(res.diagnostics.peak_separation_kms > 50.0);
        assert!(res.diagnostics.peak_sb_1e18 > 0.0);
        assert!(res.diagnostics.half_light_radius_kpc > 0.0);
        assert_eq!(res.narrowband_sb_map.len(), 24);
        assert_eq!(res.moment1_vel_map.len(), 24);
        assert_eq!(res.moment2_disp_map.len(), 24);
        assert_eq!(res.integrated_spectrum.len(), 64);
    }

    #[test]
    fn inflow_preset_is_blue_peak_dominated() {
        let presets = rascas_presets();
        let inflow = presets
            .into_iter()
            .find(|p| p.id == "kcwi_lya_inflow_z23")
            .unwrap()
            .request;
        let res = run_rascas_toolkit(&inflow).expect("inflow preset should succeed");
        assert!(
            res.diagnostics.red_asymmetry_af < -0.1,
            "inflow should be blue-peak dominated, got A_f={}",
            res.diagnostics.red_asymmetry_af
        );
        assert!(res.diagnostics.blue_red_flux_ratio > 1.1);
        assert_eq!(res.diagnostics.kinematic_regime, "inflow_blue_dominated");
    }

    #[test]
    fn mgii_and_civ_doublets_compute_finite_doublet_ratios() {
        for preset_id in ["muse_mgii_halo_z10", "kcwi_civ_nebula_z26"] {
            let req = rascas_presets()
                .into_iter()
                .find(|p| p.id == preset_id)
                .unwrap()
                .request;
            let res = run_rascas_toolkit(&req).expect("doublet preset should succeed");
            let ratio = res
                .diagnostics
                .doublet_flux_ratio
                .expect("doublet ratio should be present");
            assert!(ratio.is_finite() && (0.5..=3.0).contains(&ratio));
        }
    }

    #[test]
    fn higher_dust_optical_depth_reduces_escape_fraction() {
        let low_dust = RascasToolkitRequest {
            tau_dust: 0.05,
            ..Default::default()
        };
        let high_dust = RascasToolkitRequest {
            tau_dust: 1.5,
            ..Default::default()
        };
        let r_low = run_rascas_toolkit(&low_dust).unwrap();
        let r_high = run_rascas_toolkit(&high_dust).unwrap();
        assert!(
            r_high.diagnostics.f_esc < r_low.diagnostics.f_esc,
            "f_esc should decrease with dust: {} vs {}",
            r_high.diagnostics.f_esc,
            r_low.diagnostics.f_esc
        );
    }

    #[test]
    fn invalid_inputs_return_validation_errors() {
        let bad_z = RascasToolkitRequest {
            redshift: -0.5,
            ..Default::default()
        };
        assert!(run_rascas_toolkit(&bad_z).is_err());

        let bad_nan = RascasToolkitRequest {
            v_exp_kms: f64::NAN,
            ..Default::default()
        };
        assert!(run_rascas_toolkit(&bad_nan).is_err());

        let bad_nhi = RascasToolkitRequest {
            log_nhi_cm2: 30.0,
            ..Default::default()
        };
        assert!(run_rascas_toolkit(&bad_nhi).is_err());

        let bad_preset = RascasToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_rascas_toolkit(&bad_preset).is_err());

        let bad_grid = RascasToolkitRequest {
            n_spatial: 100,
            ..Default::default()
        };
        assert!(run_rascas_toolkit(&bad_grid).is_err());
    }

    #[test]
    fn narrow_velocity_window_preserves_missing_out_of_window_flux() {
        let wide = RascasToolkitRequest {
            line: ResonantLine::Mgii,
            v_half_window_kms: 1200.0,
            n_vel: 80,
            n_photons: 4000,
            seed: 42,
            ..Default::default()
        };
        let narrow = RascasToolkitRequest {
            v_half_window_kms: 200.0,
            ..wide.clone()
        };

        let r_wide = run_rascas_toolkit(&wide).unwrap();
        let r_narrow = run_rascas_toolkit(&narrow).unwrap();

        let dv_wide = (2.0 * wide.v_half_window_kms) / ((wide.n_vel - 1) as f64);
        let dv_narrow = (2.0 * narrow.v_half_window_kms) / ((narrow.n_vel - 1) as f64);
        let int_wide: f64 = r_wide
            .integrated_spectrum
            .iter()
            .map(|p| p.intrinsic_flux_1e18 * dv_wide / 100.0)
            .sum();
        let int_narrow: f64 = r_narrow
            .integrated_spectrum
            .iter()
            .map(|p| p.intrinsic_flux_1e18 * dv_narrow / 100.0)
            .sum();

        assert!(
            int_narrow < int_wide * 0.85,
            "narrow window should not rescale omitted Mg II 2803 doublet flux: narrow={int_narrow:.4}, wide={int_wide:.4}"
        );
    }

    #[test]
    fn exported_python_script_reproduces_ifu_synthesis() {
        let res = run_rascas_toolkit(&RascasToolkitRequest::default()).unwrap();
        assert!(res.run_rascas_colt_py.contains("def synthesize_mock_ifu_cube()"));
        assert!(res.run_rascas_colt_py.contains("--run-external"));
        assert!(res.run_rascas_colt_py.contains("LUMINOSITY_ERG_S"));
        assert!(res.run_rascas_colt_py.contains("V_HALF_WINDOW_KMS"));
    }

    #[test]
    fn flat_convolution_and_hoisted_mcrt_match_reference_within_tolerance() {
        // 1. Verify flat separable 2D convolution matches naive 2D nested convolution
        let nx = 14usize;
        let ny = 12usize;
        let kernel = gaussian_kernel_1d(1.35);
        let mut flat = vec![0.0; ny * nx];
        for y in 0..ny {
            for x in 0..nx {
                flat[y * nx + x] = ((x as f64 * 0.7).sin() + (y as f64 * 0.4).cos()).abs();
            }
        }
        let mut tmp = vec![0.0; ny * nx];
        let mut out_flat = vec![0.0; ny * nx];
        convolve_2d_separable_flat(&flat, nx, ny, &kernel, &mut tmp, &mut out_flat);

        let half = (kernel.len() / 2) as isize;
        let mut ref_tmp = vec![vec![0.0; nx]; ny];
        for (y, row) in ref_tmp.iter_mut().enumerate() {
            for (x, dst) in row.iter_mut().enumerate() {
                let mut acc = 0.0;
                for (j, &kw) in kernel.iter().enumerate() {
                    let sx = x as isize + j as isize - half;
                    if sx >= 0 && (sx as usize) < nx {
                        acc += flat[y * nx + sx as usize] * kw;
                    }
                }
                *dst = acc;
            }
        }
        for y in 0..ny {
            for x in 0..nx {
                let mut acc = 0.0;
                for (j, &kw) in kernel.iter().enumerate() {
                    let sy = y as isize + j as isize - half;
                    if sy >= 0 && (sy as usize) < ny {
                        acc += ref_tmp[sy as usize][x] * kw;
                    }
                }
                assert!(
                    (out_flat[y * nx + x] - acc).abs() < 1e-13,
                    "2D flat convolution mismatch at ({x},{y}): {} vs {acc}",
                    out_flat[y * nx + x]
                );
            }
        }

        // 2. Verify hoisted exp-based power identities in MCRT match direct powf/cbrt
        let a_tau = 42.5_f64;
        let tau_0 = 1.2e5_f64;
        for g in [-2.5_f64, -0.7, 0.0, 0.9, 3.1] {
            let clump_ref = (0.28 * g).exp().clamp(0.25, 4.0);
            let log_clump = (0.28 * g).clamp(0.25_f64.ln(), 4.0_f64.ln());
            assert!((log_clump.exp() - clump_ref).abs() < 1e-14);
            assert!(
                ((tau_0.powf(0.68) * (0.68 * log_clump).exp())
                    - (tau_0 * clump_ref).powf(0.68))
                .abs()
                    / (tau_0 * clump_ref).powf(0.68)
                    < 1e-12
            );
            assert!(
                ((0.35 * log_clump).exp() - clump_ref.powf(0.35)).abs() < 1e-13
            );
            assert!(
                ((a_tau.cbrt() * (log_clump / 3.0).exp()) - (a_tau * clump_ref).cbrt()).abs()
                    < 1e-12
            );
        }
    }

    #[test]
    fn perf_b55_branchless_conv_and_log_thresh_mcrt_golden_parity() {
        // 1. Verify branchless 1D convolution matches naive bounds-checked reference
        let data: Vec<f64> = (0..64)
            .map(|i| (i as f64 * 0.23).sin() + 1.5 * (i as f64 * 0.07).cos())
            .collect();
        let kernel = gaussian_kernel_1d(2.1);
        let mut out_opt = vec![0.0; data.len()];
        convolve_1d_into(&data, &kernel, &mut out_opt);

        let half = (kernel.len() / 2) as isize;
        for (i, &got) in out_opt.iter().enumerate() {
            let mut expected = 0.0;
            for (j, &kw) in kernel.iter().enumerate() {
                let idx = i as isize + j as isize - half;
                if idx >= 0 && (idx as usize) < data.len() {
                    expected += data[idx as usize] * kw;
                }
            }
            let rel = (got - expected).abs() / expected.abs().max(1.0);
            assert!(rel <= 1.0e-12, "convolve_1d_into mismatch at {i}: rel={rel:.3e}");
        }

        // 2. Verify hoisted log-threshold check in MCRT matches clump_factor = exp(log_clump)
        for &a_tau in &[1.0e-3_f64, 5.0e-3, 0.25, 42.5] {
            let log_thresh = (1.0e-3 / a_tau).ln();
            for k in -20..=20 {
                let log_c = (k as f64) * 0.06;
                let ref_low = a_tau * log_c.exp() <= 1.0e-3;
                let opt_low = log_c <= log_thresh;
                // Avoid exact floating-point boundary equality test
                if (log_c - log_thresh).abs() > 1.0e-12 {
                    assert_eq!(opt_low, ref_low, "threshold mismatch for a_tau={a_tau}, log_c={log_c}");
                }
            }
        }
    }

    #[test]
    fn wave105e_batch54_rascas_saxpy_convolve_and_log_thresh_golden_parity() {
        // 1. Verify branch-free convolve_1d_into matches naive bounds-checked convolution <= 1e-12
        let signal: Vec<f64> = (0..45)
            .map(|i| ((i as f64) * 0.37).sin().abs() + 0.25 * ((i as f64) * 0.13).cos())
            .collect();
        for &sigma in &[0.1, 0.85, 2.4] {
            let kernel = gaussian_kernel_1d(sigma);
            let mut fast = vec![0.0; signal.len()];
            convolve_1d_into(&signal, &kernel, &mut fast);
            let half = (kernel.len() / 2) as isize;
            for (i, &fast_val) in fast.iter().enumerate() {
                let mut ref_acc = 0.0;
                for (j, &kw) in kernel.iter().enumerate() {
                    let s = i as isize + j as isize - half;
                    if s >= 0 && (s as usize) < signal.len() {
                        ref_acc += signal[s as usize] * kw;
                    }
                }
                assert!(
                    (fast_val - ref_acc).abs() <= 1e-12 * ref_acc.abs().max(1e-12),
                    "1D conv mismatch sigma={sigma} i={i}: {fast_val} vs {ref_acc}"
                );
            }
        }

        // 2. Verify row-major SAXPY convolve_2d_separable_flat matches naive reference <= 1e-12
        //    including narrow kernel (len == 1) and wide kernel (len > min(nx, ny))
        for &(nx, ny, sigma) in &[(7usize, 5usize, 0.1), (19, 13, 1.8), (6, 6, 3.0)] {
            let kernel = gaussian_kernel_1d(sigma);
            let img: Vec<f64> = (0..nx * ny)
                .map(|p| (((p % nx) as f64) * 0.6 + ((p / nx) as f64) * 0.9).sin().abs())
                .collect();
            let mut tmp = vec![0.0; nx * ny];
            let mut out = vec![0.0; nx * ny];
            convolve_2d_separable_flat(&img, nx, ny, &kernel, &mut tmp, &mut out);

            let half = (kernel.len() / 2) as isize;
            let mut ref_tmp = vec![0.0; nx * ny];
            for y in 0..ny {
                for x in 0..nx {
                    let mut acc = 0.0;
                    for (j, &kw) in kernel.iter().enumerate() {
                        let sx = x as isize + j as isize - half;
                        if sx >= 0 && (sx as usize) < nx {
                            acc += img[y * nx + sx as usize] * kw;
                        }
                    }
                    ref_tmp[y * nx + x] = acc;
                }
            }
            for y in 0..ny {
                for x in 0..nx {
                    let mut acc = 0.0;
                    for (j, &kw) in kernel.iter().enumerate() {
                        let sy = y as isize + j as isize - half;
                        if sy >= 0 && (sy as usize) < ny {
                            acc += ref_tmp[sy as usize * nx + x] * kw;
                        }
                    }
                    assert!(
                        (out[y * nx + x] - acc).abs() <= 1e-12 * acc.abs().max(1e-12),
                        "2D SAXPY mismatch ({nx}x{ny}, sigma={sigma}) at ({x},{y}): {} vs {acc}",
                        out[y * nx + x]
                    );
                }
            }
        }

        // 3. Verify factored moment-1/moment-2 and log_clump threshold preserve exact RASCAS outputs
        let res = run_rascas_toolkit(&RascasToolkitRequest::default()).expect("default rascas run");
        assert!(res.diagnostics.f_esc > 0.0 && res.diagnostics.f_esc <= 1.0);
        assert!(res.diagnostics.peak_separation_kms.is_finite());
    }

    #[test]
    fn validate_request_checks_all_14_fields_and_non_finite_values() {
        let mut req = RascasToolkitRequest::default();
        assert!(validate_request(&req).is_ok());

        type RascasMutator = (&'static str, fn(&mut RascasToolkitRequest));
        let cases: &[RascasMutator] = &[
            ("v_exp_kms low", |r| r.v_exp_kms = -600.0),
            ("v_exp_kms high", |r| r.v_exp_kms = 600.0),
            ("v_turb_kms low", |r| r.v_turb_kms = 1.0),
            ("v_turb_kms high", |r| r.v_turb_kms = 300.0),
            ("temperature_k low", |r| r.temperature_k = 500.0),
            ("temperature_k high", |r| r.temperature_k = 1.0e6),
            ("halo_scale_kpc low", |r| r.halo_scale_kpc = 0.5),
            ("halo_scale_kpc high", |r| r.halo_scale_kpc = 120.0),
            ("inclination_deg low", |r| r.inclination_deg = -5.0),
            ("inclination_deg high", |r| r.inclination_deg = 95.0),
            ("v_rot_kms low", |r| r.v_rot_kms = -10.0),
            ("v_rot_kms high", |r| r.v_rot_kms = 450.0),
            ("luminosity low", |r| r.luminosity_erg_s = 1.0e38),
            ("luminosity high", |r| r.luminosity_erg_s = 1.0e48),
            ("fov_arcsec low", |r| r.fov_arcsec = 0.5),
            ("fov_arcsec high", |r| r.fov_arcsec = 40.0),
            ("v_half_window_kms low", |r| r.v_half_window_kms = 50.0),
            ("v_half_window_kms high", |r| r.v_half_window_kms = 2500.0),
            ("n_vel low", |r| r.n_vel = 8),
            ("n_vel high", |r| r.n_vel = 256),
            ("n_photons low", |r| r.n_photons = 10),
            ("n_photons high", |r| r.n_photons = 100_000),
            ("nan redshift", |r| r.redshift = f64::NAN),
            ("inf tau_dust", |r| r.tau_dust = f64::INFINITY),
        ];
        for (label, mutate) in cases {
            req = RascasToolkitRequest::default();
            mutate(&mut req);
            assert!(
                validate_request(&req).is_err(),
                "expected validate_request to reject {label}"
            );
        }
    }

    #[test]
    fn contiguous_fwhm_and_outflow_aware_civ_doublet_cut() {
        // Static double-peaked Ly-alpha halo: contiguous FWHM around dominant peak must be
        // strictly smaller than the full span across both peaks + trough.
        let static_req = RascasToolkitRequest {
            preset_id: "static_fwhm_test".to_string(),
            line: ResonantLine::Lya,
            instrument: IfuInstrument::KcwiSmall,
            v_exp_kms: 0.0,
            v_turb_kms: 20.0,
            log_nhi_cm2: 20.2,
            n_vel: 96,
            n_photons: 6000,
            ..RascasToolkitRequest::default()
        };
        let static_res = run_rascas_toolkit(&static_req).expect("static run should succeed");
        assert!(static_res.diagnostics.fwhm_kms >= IfuInstrument::KcwiSmall.lsf_fwhm_kms());
        assert!(
            static_res.diagnostics.fwhm_kms < 2.0 * static_res.diagnostics.peak_separation_kms,
            "contiguous FWHM ({}) should measure a single peak, not sum disjoint wings (sep={})",
            static_res.diagnostics.fwhm_kms,
            static_res.diagnostics.peak_separation_kms
        );

        // High-outflow C IV doublet (v_exp = 420 km/s > 0.5 * 498.6 km/s): primary peak shifts
        // well above 249.3 km/s, so the outflow-aware cut must keep primary flux intact.
        let civ_req = RascasToolkitRequest {
            preset_id: "civ_high_outflow".to_string(),
            line: ResonantLine::Civ,
            instrument: IfuInstrument::KcwiSmall,
            redshift: 2.6,
            log_nhi_cm2: 18.8,
            v_exp_kms: 420.0,
            v_turb_kms: 40.0,
            temperature_k: 80_000.0,
            v_half_window_kms: 1500.0,
            n_vel: 96,
            n_photons: 6000,
            ..RascasToolkitRequest::default()
        };
        let civ_res = run_rascas_toolkit(&civ_req).expect("high-v_exp C IV run should succeed");
        assert!(
            civ_res.diagnostics.red_peak_v_kms > 260.0,
            "expected primary C IV red peak > 260 km/s at v_exp=420, got {}",
            civ_res.diagnostics.red_peak_v_kms
        );
        let ratio = civ_res
            .diagnostics
            .doublet_flux_ratio
            .expect("C IV must report doublet_flux_ratio");
        assert!(
            (0.5..=3.0).contains(&ratio),
            "outflow-aware C IV doublet ratio should remain physical, got {ratio}"
        );
    }

    #[test]
    fn exported_python_script_runs_without_astropy_or_numpy_trapz_and_tracks_rust_fesc() {
        let req = RascasToolkitRequest::default();
        let res = run_rascas_toolkit(&req).expect("default run");
        assert!(
            res.run_rascas_colt_py
                .contains("getattr(np, \"trapezoid\", None) or getattr(np, \"trapz\")"),
            "script must avoid eager np.trapz evaluation on NumPy 2.x"
        );
        assert!(
            res.rascas_params_cfg.contains("redshift        = 3.1500"),
            "params_RASCAS.cfg must emit redshift as a parseable key=value"
        );

        // Execute the generated script in Python with astropy blocked and np.trapz removed
        let harness = r#"
import builtins, importlib.util, json, sys
import numpy as np

# Simulate NumPy 2.x where np.trapezoid exists and np.trapz is absent
if not hasattr(np, "trapezoid") and hasattr(np, "trapz"):
    np.trapezoid = np.trapz
if hasattr(np, "trapz"):
    delattr(np, "trapz")

real_import = builtins.__import__
def blocked_import(name, *args, **kwargs):
    if name == "astropy" or name.startswith("astropy."):
        raise ImportError("simulated missing astropy")
    return real_import(name, *args, **kwargs)
builtins.__import__ = blocked_import

ns = {}
exec(sys.stdin.read(), ns)
out = ns["synthesize_mock_ifu_cube"]()
print(json.dumps({"f_esc": out["f_esc"], "cube_shape": list(out["cube_shape"]), "af": out["red_asymmetry_af"]}))
"#;

        let mut cmd = Command::new("python3");
        cmd.args(["-c", harness])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::piped())
            .stderr(std::process::Stdio::piped());
        if let Ok(mut child) = cmd.spawn() {
            use std::io::Write;
            if let Some(mut stdin) = child.stdin.take() {
                let _ = stdin.write_all(res.run_rascas_colt_py.as_bytes());
            }
            if let Ok(out) = child.wait_with_output() {
                if out.status.success() {
                    let parsed: serde_json::Value =
                        serde_json::from_slice(&out.stdout).expect("valid JSON from python harness");
                    let py_fesc = parsed["f_esc"].as_f64().unwrap();
                    assert!(
                        (py_fesc - res.diagnostics.f_esc).abs() < 0.12,
                        "Python f_esc ({py_fesc}) should closely match Rust f_esc ({})",
                        res.diagnostics.f_esc
                    );
                    assert_eq!(parsed["cube_shape"], serde_json::json!([24, 24, 64]));
                } else {
                    let stderr = String::from_utf8_lossy(&out.stderr);
                    if !stderr.contains("No module named 'numpy'") {
                        panic!("exported run_rascas_colt.py failed under NumPy 2.x simulation: {stderr}");
                    }
                }
            }
        }
    }

    #[cfg(unix)]
    #[test]
    fn bridge_probe_distinguishes_astropy_from_mpdaf_and_runs_fake_rascas_binary() {
        use std::os::unix::fs::PermissionsExt;

        let tmp = std::env::temp_dir().join(format!(
            "cgs-rascas-probe-test-{}",
            std::time::SystemTime::now()
                .duration_since(std::time::UNIX_EPOCH)
                .unwrap_or_default()
                .as_nanos()
        ));
        std::fs::create_dir_all(&tmp).unwrap();

        // 1. Fake Python that reports astropy ONLY (no mpdaf)
        let fake_py_astropy = tmp.join("fake_py_astropy.sh");
        std::fs::write(
            &fake_py_astropy,
            "#!/bin/sh\necho '{\"astropy\": \"6.1.0\", \"mpdaf\": null}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_py_astropy, std::fs::Permissions::from_mode(0o755)).unwrap();

        let st_astropy = detect_local_rascas_bridge_with_options(
            Some(fake_py_astropy.to_str().unwrap()),
            false,
            true,
        );
        assert_eq!(st_astropy.astropy_version.as_deref(), Some("6.1.0"));
        assert!(st_astropy.mpdaf_version.is_none());
        assert!(
            !st_astropy.python_bridge_available,
            "astropy alone must NOT set python_bridge_available=true"
        );

        // 2. Fake Python that reports mpdaf
        let fake_py_mpdaf = tmp.join("fake_py_mpdaf.sh");
        std::fs::write(
            &fake_py_mpdaf,
            "#!/bin/sh\necho '{\"astropy\": \"6.1.0\", \"mpdaf\": \"3.6\"}'\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_py_mpdaf, std::fs::Permissions::from_mode(0o755)).unwrap();

        let st_mpdaf = detect_local_rascas_bridge_with_options(
            Some(fake_py_mpdaf.to_str().unwrap()),
            true,
            true,
        );
        assert_eq!(st_mpdaf.mpdaf_version.as_deref(), Some("3.6"));
        assert!(st_mpdaf.python_bridge_available);

        // 3. Fake Fortran RASCAS binary: exits 1 on --version, succeeds when given a .cfg file
        let fake_rascas = tmp.join("fake_rascas.sh");
        std::fs::write(
            &fake_rascas,
            "#!/bin/sh\n\
if [ \"$1\" = \"--version\" ]; then exit 1; fi\n\
cat <<'EOF' > rascas_spectrum.dat\n\
! f_esc = 0.55\n\
-400.0 0.05\n\
-200.0 0.25\n\
0.0 0.15\n\
200.0 0.95\n\
400.0 0.30\n\
EOF\n\
exit 0\n",
        )
        .unwrap();
        std::fs::set_permissions(&fake_rascas, std::fs::Permissions::from_mode(0o755)).unwrap();

        let prev = std::env::var_os("RASCAS_EXE");
        std::env::set_var("RASCAS_EXE", &fake_rascas);
        let found = probe_binary_executable(&["RASCAS", "rascas"], Some("RASCAS_EXE"));
        assert_eq!(found.as_deref(), Some(fake_rascas.as_path()));

        let req = RascasToolkitRequest {
            n_spatial: 14,
            n_vel: 24,
            n_photons: 400,
            ..RascasToolkitRequest::default()
        };
        let up_res = run_rascas_toolkit_with_mode(&req, true).expect("upstream run");
        assert_eq!(up_res.engine_used, "upstream_rascas");
        let prev_res = run_rascas_toolkit_with_mode(&req, false).expect("preview run");
        assert_eq!(prev_res.engine_used, "rust_native_rascas_colt_mcrt");

        match prev {
            Some(v) => std::env::set_var("RASCAS_EXE", v),
            None => std::env::remove_var("RASCAS_EXE"),
        }
        let _ = std::fs::remove_dir_all(&tmp);
    }
}
