//! Multi-Instrument Synthetic IFU Spectroscopy Data-Cube Engine (Wave 87C).
//!
//! Expands beyond resonant-line-only radiative transfer into general emission and
//! absorption 3D `(x, y, lambda)` integral-field unit (IFU) data cubes across four
//! flagship observatories spanning X-ray to mid-infrared wavelengths:
//!
//! - **VLT/MUSE WFM** (4650–9300 Å, `R = 3000`, `0.20"` spaxel, `0.65"` PSF; Bacon et al. 2010)
//! - **Keck/KCWI Blue Medium** (3500–5500 Å, `R = 4000`, `0.29"` spaxel, `0.80"` PSF; Morrissey et al. 2018)
//! - **JWST/NIRSpec IFU** (0.81–5.27 μm, high-resolution gratings, `R = 2700`, `0.10"` spaxel, `0.12"` PSF; Jakobsen et al. 2022)
//! - **XRISM/Resolve** (1.7–12.0 keV / 1.03–7.29 Å, gate valve closed, `R = 1340` at 6.7 keV, `30"` spaxel, `78"` mirror HPD; Tashiro et al. 2020)
//!
//! Pipeline stages:
//! 1. Spatially resolved exponential surface-brightness and rotating + turbulent kinematic field.
//! 2. General emission and/or absorption line synthesis on a uniform `(nx, ny, n_wave)` grid.
//! 3. Flux-conserving 1D Gaussian spectrograph LSF convolution along wavelength.
//! 4. Flux-conserving separable 2D Gaussian PSF convolution across `(x, y)`.
//! 5. Deterministic photon (Poisson) + detector read-noise realization.
//! 6. Moment-0 (surface brightness), Moment-1 (velocity), Moment-2 (velocity dispersion) map
//!    extraction and circular aperture 1D spectrum extraction.

use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, SQRT_2};

/// Speed of light in vacuum (`km/s`).
pub const C_KMS: f64 = 299_792.458;

/// Planck's constant times speed of light in `eV * Angstrom`.
const HC_EV_ANGSTROM: f64 = 12_398.419_84;

/// XRISM/Resolve nominal constant energy resolution FWHM (`eV`; Tashiro et al. 2020).
const XRISM_RESOLVE_FWHM_EV: f64 = 5.0;

/// Gaussian FWHM to sigma conversion factor: `1 / (2 * sqrt(2 * ln 2))`.
const FWHM_TO_SIGMA: f64 = 1.0 / 2.354_820_045_030_949_3;

const MIN_SPATIAL_PIXELS: usize = 4;
const MAX_SPATIAL_PIXELS: usize = 64;
const MIN_WAVE_CHANNELS: usize = 16;
const MAX_WAVE_CHANNELS: usize = 256;
const MAX_LINES: usize = 16;

/// Supported multi-wavelength IFU instrument presets.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SyntheticIfuInstrument {
    /// VLT/MUSE Wide-Field Mode (optical, 4650–9300 Å, R ≈ 3000).
    #[default]
    MuseWfm,
    /// Keck/KCWI Blue Medium Slicer (blue optical, 3500–5500 Å, R ≈ 4000).
    KcwiBlueMedium,
    /// JWST/NIRSpec IFU High-Resolution (near-IR, 8100–52700 Å, R ≈ 2700).
    JwstNirspecIfu,
    /// XRISM/Resolve X-ray Microcalorimeter IFU (1.7–12 keV / 1.03–7.29 Å with the gate valve closed, R ≈ 1340 at Fe-K).
    XrismResolve,
}

/// Literature-calibrated instrument specifications returned alongside cube products.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct InstrumentMetadata {
    pub id: String,
    pub display_name: String,
    pub observatory: String,
    pub band: String,
    /// Minimum observable wavelength in Angstroms.
    pub wavelength_min_a: f64,
    /// Maximum observable wavelength in Angstroms.
    pub wavelength_max_a: f64,
    /// Spectral resolving power `R = lambda / FWHM_lambda`.
    pub resolving_power: f64,
    /// Spectrograph LSF FWHM in `km/s` (`c / R`).
    pub lsf_fwhm_kms: f64,
    /// Native spaxel angular scale in arcsec.
    pub spaxel_arcsec: f64,
    /// Spatial PSF FWHM in arcsec.
    pub psf_fwhm_arcsec: f64,
    /// Nominal field of view per side in arcsec.
    pub fov_arcsec: f64,
    /// 1-sigma surface-brightness sensitivity floor at 1 hr exposure
    /// (`10^-18 erg s^-1 cm^-2 A^-1 arcsec^-2`).
    pub sensitivity_1e18_cgs: f64,
    /// Detector read noise in electrons per spaxel per spectral channel (0 for photon-counting X-ray).
    pub read_noise_e: f64,
    /// Effective electron count per unit flux density (`10^-18 erg s^-1 cm^-2 A^-1 arcsec^-2`) per second.
    pub gain_e_per_flux_s: f64,
    /// Default primary rest-frame line wavelength in Angstroms.
    pub default_line_rest_a: f64,
    /// Default primary line label.
    pub default_line_name: String,
    /// Literature reference for instrument parameters.
    pub reference: String,
}

impl SyntheticIfuInstrument {
    /// All four supported multi-instrument IFU presets.
    pub const ALL: [Self; 4] = [
        Self::MuseWfm,
        Self::KcwiBlueMedium,
        Self::JwstNirspecIfu,
        Self::XrismResolve,
    ];

    pub fn as_str(self) -> &'static str {
        match self {
            Self::MuseWfm => "muse_wfm",
            Self::KcwiBlueMedium => "kcwi_blue_medium",
            Self::JwstNirspecIfu => "jwst_nirspec_ifu",
            Self::XrismResolve => "xrism_resolve",
        }
    }

    /// Return literature-accurate instrument metadata for this preset.
    pub fn metadata(self) -> InstrumentMetadata {
        match self {
            Self::MuseWfm => {
                let r = 3000.0;
                InstrumentMetadata {
                    id: self.as_str().to_string(),
                    display_name: "VLT/MUSE WFM".to_string(),
                    observatory: "ESO VLT (UT4)".to_string(),
                    band: "Optical".to_string(),
                    // ESO MUSE page: nominal 4800-9300 A, WFM extended mode down to 4650 A;
                    // R = 1770 (4650 A) to 3590 (9300 A), so 3000 is the ~7000 A value; 1 arcmin
                    // WFM field, 0.2" sampling, read noise 2.6 e-. The 0.65" PSF is a seeing
                    // assumption, not an instrument constant. Gain is not sourced.
                    wavelength_min_a: 4650.0,
                    wavelength_max_a: 9300.0,
                    resolving_power: r,
                    lsf_fwhm_kms: C_KMS / r,
                    spaxel_arcsec: 0.20,
                    psf_fwhm_arcsec: 0.65,
                    fov_arcsec: 60.0,
                    sensitivity_1e18_cgs: 0.15,
                    read_noise_e: 2.6,
                    gain_e_per_flux_s: 0.045,
                    default_line_rest_a: 6562.801,
                    default_line_name: "H-alpha 6563".to_string(),
                    reference: "Bacon et al. (2010, Proc. SPIE 7735; 2017, A&A 608, A1)".to_string(),
                }
            }
            Self::KcwiBlueMedium => {
                let r = 4000.0;
                InstrumentMetadata {
                    id: self.as_str().to_string(),
                    display_name: "Keck/KCWI Blue Medium".to_string(),
                    observatory: "W. M. Keck Observatory (Keck II)".to_string(),
                    band: "Blue Optical / Near-UV".to_string(),
                    // Keck KCWI configurations page: BM total range 3500-5500 A (BL is 3500-5600 A),
                    // R = 4000 and a 16.5" x 20.4" field with the Medium slicer. The 0.29" spaxel
                    // is the 2x-binned along-slice pixel (unverified), the 0.80" PSF is a seeing
                    // assumption, and sensitivity/gain are not sourced.
                    wavelength_min_a: 3500.0,
                    wavelength_max_a: 5500.0,
                    resolving_power: r,
                    lsf_fwhm_kms: C_KMS / r,
                    spaxel_arcsec: 0.29,
                    psf_fwhm_arcsec: 0.80,
                    fov_arcsec: 16.5,
                    sensitivity_1e18_cgs: 0.10,
                    read_noise_e: 2.5,
                    gain_e_per_flux_s: 0.060,
                    default_line_rest_a: 3727.092,
                    default_line_name: "[O II] 3727".to_string(),
                    reference: "Morrissey et al. (2018, ApJ 864, 93)".to_string(),
                }
            }
            Self::JwstNirspecIfu => {
                let r = 2700.0;
                InstrumentMetadata {
                    id: self.as_str().to_string(),
                    display_name: "JWST/NIRSpec IFU (High-Res)".to_string(),
                    observatory: "James Webb Space Telescope".to_string(),
                    band: "Near-Infrared (0.81-5.27 um)".to_string(),
                    // JWST docs, NIRSpec Dispersers and Filters: the R~2700 H gratings cover
                    // 0.81 (G140H/F070LP) to 5.27 um (G395H/F290LP); 0.6-5.3 um is the R~100 prism.
                    // IFU field 3" x 3", 30 slices of 0.1". Along-slice sampling, PSF, sensitivity
                    // and gain are not sourced.
                    wavelength_min_a: 8100.0,
                    wavelength_max_a: 52_700.0,
                    resolving_power: r,
                    lsf_fwhm_kms: C_KMS / r,
                    spaxel_arcsec: 0.10,
                    psf_fwhm_arcsec: 0.12,
                    fov_arcsec: 3.0,
                    sensitivity_1e18_cgs: 0.05,
                    read_noise_e: 6.0,
                    gain_e_per_flux_s: 0.090,
                    // NIRSpec wavelengths are vacuum (JWST-STScI-009239 calibrates against NIST
                    // vacuum lines), so H-alpha is the vacuum value: air 6562.801 A through
                    // Morton (2000), matching NIST ASD H I 2-3 at 6564.60 A (vacuum).
                    default_line_rest_a: 6564.614,
                    default_line_name: "H-alpha 6563".to_string(),
                    reference: "Jakobsen et al. (2022, A&A 661, A80); Boker et al. (2022, A&A 661, A82)".to_string(),
                }
            }
            Self::XrismResolve => {
                // 1.7 - 12.0 keV (gate valve closed; HEASARC XRISM POG, Resolve) => 1.0332 - 7.2932 A;
                // POG: 3.05' array, 30" pixels, mirror HPD 1.3' (= the 78" below, an HPD not a FWHM),
                // 4.5-4.8 eV expected, "better than 5 eV" over 1.7-12 keV, so 5 eV is conservative;
                // 5 eV FWHM at Fe XXV 6.7004 keV => R = 1340
                let r = 1340.0;
                InstrumentMetadata {
                    id: self.as_str().to_string(),
                    display_name: "XRISM/Resolve Microcalorimeter".to_string(),
                    observatory: "XRISM (JAXA/NASA/ESA)".to_string(),
                    band: "X-ray (1.7-12.0 keV)".to_string(),
                    wavelength_min_a: 1.033,
                    wavelength_max_a: 7.2932,
                    resolving_power: r,
                    lsf_fwhm_kms: C_KMS / r,
                    spaxel_arcsec: 30.0,
                    psf_fwhm_arcsec: 78.0,
                    fov_arcsec: 180.0,
                    sensitivity_1e18_cgs: 0.25,
                    read_noise_e: 0.0,
                    gain_e_per_flux_s: 0.025,
                    default_line_rest_a: 1.8504,
                    default_line_name: "Fe XXV w (6.700 keV)".to_string(),
                    reference: "Tashiro et al. (2020, Proc. SPIE 11444); Ishisaki et al. (2022, Proc. SPIE 12181)".to_string(),
                }
            }
        }
    }
}

/// Resolving power of `inst` at observed wavelength `obs_a`, erroring outside its bandpass.
/// XRISM/Resolve has a constant ~5 eV FWHM, so its `R = E / dE` follows the photon energy.
pub fn effective_resolving_power(inst: SyntheticIfuInstrument, obs_a: f64) -> Result<f64, String> {
    let meta = inst.metadata();
    if !(obs_a.is_finite() && (meta.wavelength_min_a..=meta.wavelength_max_a).contains(&obs_a)) {
        return Err(format!(
            "observed wavelength {obs_a:.2} A is outside the {} bandpass [{:.2}, {:.2}] A",
            meta.display_name, meta.wavelength_min_a, meta.wavelength_max_a
        ));
    }
    Ok(if inst == SyntheticIfuInstrument::XrismResolve {
        (HC_EV_ANGSTROM / obs_a / XRISM_RESOLVE_FWHM_EV).max(1.0)
    } else {
        meta.resolving_power
    })
}

/// Return metadata for all built-in synthetic IFU instrument presets.
pub fn get_synthetic_ifu_instruments() -> Vec<InstrumentMetadata> {
    SyntheticIfuInstrument::ALL
        .iter()
        .map(|inst| inst.metadata())
        .collect()
}

/// General emission or absorption spectral feature specification.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectralFeatureSpec {
    /// Human-readable line identifier (e.g. `"H-alpha 6563"`, `"Na I D 5890"`).
    pub name: String,
    /// Rest-frame central wavelength in Angstroms.
    pub rest_wavelength_a: f64,
    /// For emission (`is_absorption = false`): integrated line surface brightness at disk center
    /// (`10^-18 erg s^-1 cm^-2 arcsec^-2`).
    /// For absorption (`is_absorption = true`): dimensionless line-center optical depth `tau_0 > 0`.
    pub amplitude: f64,
    /// When `true`, feature attenuates the continuum as `exp(-tau(v))`; otherwise adds emission.
    #[serde(default)]
    pub is_absorption: bool,
    /// Optional line-specific velocity dispersion override (`km/s`). Defaults to cube `sigma_turb_kms`.
    #[serde(default)]
    pub intrinsic_sigma_kms: Option<f64>,
}

/// Request configuration for 3D synthetic IFU data-cube synthesis.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct SyntheticIfuRequest {
    pub instrument: SyntheticIfuInstrument,
    /// Systemic redshift `z` (`0.0..=15.0`).
    pub redshift: f64,
    /// Spatial cube width in spaxels (`4..=64`).
    pub nx: usize,
    /// Spatial cube height in spaxels (`4..=64`).
    pub ny: usize,
    /// Number of wavelength channels (`16..=256`).
    pub n_wave: usize,
    /// Half-width of the spectral window around the primary line in `km/s` (`50..=5000`).
    pub half_window_kms: f64,
    /// Optional spaxel scale override in arcsec (defaults to instrument native spaxel).
    pub spaxel_arcsec: Option<f64>,
    /// Optional PSF FWHM override in arcsec (defaults to instrument PSF FWHM).
    pub psf_fwhm_arcsec: Option<f64>,
    /// Optional resolving power `R` override (defaults to instrument `R`).
    pub resolving_power: Option<f64>,
    /// Exponential disk surface-brightness scale radius in spaxels (`0.5..=32.0`).
    pub scale_radius_spaxels: f64,
    /// Viewing inclination in degrees (`0 = face-on`, `90 = edge-on`).
    pub inclination_deg: f64,
    /// Kinematic major-axis position angle in degrees (`0 = +x axis`).
    pub position_angle_deg: f64,
    /// Asymptotic rotational velocity `v_rot` in `km/s` (`0..=1000`).
    pub v_rot_kms: f64,
    /// Rotation curve turnover radius in spaxels (`0.25..=32.0`).
    pub v_rot_turn_spaxels: f64,
    /// Intrinsic turbulent velocity dispersion `sigma_turb` in `km/s` (`5..=1000`).
    pub sigma_turb_kms: f64,
    /// Peak central integrated emission line surface brightness (`10^-18 erg s^-1 cm^-2 arcsec^-2`)
    /// used when `features` is empty.
    pub peak_surface_brightness: f64,
    /// Continuum surface brightness density at disk center (`10^-18 erg s^-1 cm^-2 A^-1 arcsec^-2`).
    /// Set `> 0` when modeling absorption features or emission + continuum.
    pub continuum_sb: f64,
    /// Optional list of general emission/absorption features. If empty, synthesizes the instrument's
    /// default line with `peak_surface_brightness`.
    pub features: Vec<SpectralFeatureSpec>,
    /// Integration time in seconds (`10..=1e7`).
    pub exposure_time_s: f64,
    /// Whether to apply photon + detector read noise.
    pub include_noise: bool,
    /// Deterministic PRNG seed for noise realization.
    pub seed: u64,
    /// Circular aperture extraction radius in arcsec (defaults to `2.0 * spaxel_arcsec`).
    pub aperture_radius_arcsec: Option<f64>,
    /// Circular aperture center X offset in arcsec (default `0.0`).
    pub aperture_center_x_arcsec: f64,
    /// Circular aperture center Y offset in arcsec (default `0.0`).
    pub aperture_center_y_arcsec: f64,
    /// Whether to include the full flattened 3D cube in the response (default `false` to keep
    /// HTTP payloads compact; moment maps and aperture spectrum are always returned).
    pub include_cube: bool,
}

impl Default for SyntheticIfuRequest {
    fn default() -> Self {
        Self {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 20,
            ny: 20,
            n_wave: 64,
            half_window_kms: 600.0,
            spaxel_arcsec: None,
            psf_fwhm_arcsec: None,
            resolving_power: None,
            scale_radius_spaxels: 4.0,
            inclination_deg: 55.0,
            position_angle_deg: 0.0,
            v_rot_kms: 180.0,
            v_rot_turn_spaxels: 2.5,
            sigma_turb_kms: 45.0,
            peak_surface_brightness: 25.0,
            continuum_sb: 0.0,
            features: Vec::new(),
            exposure_time_s: 3600.0,
            include_noise: true,
            seed: 42,
            aperture_radius_arcsec: None,
            aperture_center_x_arcsec: 0.0,
            aperture_center_y_arcsec: 0.0,
            include_cube: false,
        }
    }
}

/// Extracted 1D circular-aperture spectrum from the synthetic IFU cube.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ApertureSpectrum {
    pub wavelength_a: Vec<f64>,
    pub velocity_kms: Vec<f64>,
    /// Integrated flux density summed across aperture spaxels
    /// (`10^-18 erg s^-1 cm^-2 A^-1`).
    pub flux: Vec<f64>,
    /// 1-sigma propagated uncertainty per spectral channel
    /// (`10^-18 erg s^-1 cm^-2 A^-1`).
    pub flux_err: Vec<f64>,
    pub aperture_radius_arcsec: f64,
    pub aperture_center_x_arcsec: f64,
    pub aperture_center_y_arcsec: f64,
    pub n_spaxels: usize,
    pub aperture_area_arcsec2: f64,
    pub integrated_flux: f64,
    pub peak_snr: f64,
}

/// 2D moment maps (`ny x nx` row-major) extracted from the synthesized cube.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MomentMaps {
    pub nx: usize,
    pub ny: usize,
    /// Moment-0 integrated surface brightness (`10^-18 erg s^-1 cm^-2 arcsec^-2`).
    pub moment0_sb: Vec<f64>,
    /// Moment-1 flux-weighted line-of-sight velocity (`km/s`).
    pub moment1_vel_kms: Vec<f64>,
    /// Moment-2 flux-weighted velocity dispersion (`km/s`).
    pub moment2_disp_kms: Vec<f64>,
    /// Continuum-subtracted peak S/N per spaxel.
    pub snr_map: Vec<f64>,
}

/// Flux conservation and pipeline diagnostic summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CubeFluxDiagnostics {
    pub intrinsic_total_flux: f64,
    pub post_lsf_total_flux: f64,
    pub post_psf_total_flux: f64,
    pub final_total_flux: f64,
    /// Relative flux difference `|post_psf - intrinsic| / |intrinsic|` across LSF + PSF convolution.
    pub convolution_flux_rel_err: f64,
    pub d_lambda_a: f64,
    pub lsf_sigma_a: f64,
    pub psf_sigma_spaxels: f64,
}

/// Complete result returned by [`synthesize_ifu_cube`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SyntheticIfuResult {
    pub instrument: InstrumentMetadata,
    pub redshift: f64,
    pub primary_line_name: String,
    pub primary_rest_wavelength_a: f64,
    pub primary_obs_wavelength_a: f64,
    pub nx: usize,
    pub ny: usize,
    pub n_wave: usize,
    pub x_arcsec: Vec<f64>,
    pub y_arcsec: Vec<f64>,
    pub wavelength_a: Vec<f64>,
    pub velocity_kms: Vec<f64>,
    pub moments: MomentMaps,
    pub aperture_spectrum: ApertureSpectrum,
    pub diagnostics: CubeFluxDiagnostics,
    /// Optional flattened 3D flux cube in `(iy * nx + ix) * n_wave + iw` order.
    #[serde(skip_serializing_if = "Option::is_none")]
    pub cube_flux: Option<Vec<f64>>,
}

/// Deterministic SplitMix64 PRNG for reproducible photon + read noise.
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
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

    /// Uniform float in `(0, 1)`.
    fn next_uniform(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) * (1.0 / ((1u64 << 53) as f64))
    }

    /// Standard normal `N(0, 1)` via Box-Muller transform.
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_uniform().max(1e-15);
        let u2 = self.next_uniform();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }

    /// Sample an integer count from `Poisson(lambda)`.
    ///
    /// Uses Knuth's exact algorithm for `lambda < 64` (critical for low-count faint channels
    /// where Poisson discreteness and skewness matter) and a rounded non-negative Gaussian
    /// draw for `lambda >= 64`.
    fn next_poisson(&mut self, lambda: f64) -> f64 {
        if !lambda.is_finite() || lambda <= 0.0 {
            return 0.0;
        }
        if lambda < 64.0 {
            let threshold = (-lambda).exp();
            let mut k = 0u64;
            let mut prod = 1.0_f64;
            loop {
                k += 1;
                prod *= self.next_uniform();
                if prod <= threshold {
                    return (k - 1) as f64;
                }
            }
        } else {
            (lambda + lambda.sqrt() * self.next_normal())
                .round()
                .max(0.0)
        }
    }
}

/// Complementary error function `erfc(x)` for `x >= 0` (Abramowitz & Stegun 7.1.26,
/// max absolute error `< 1.5e-7`). Direct evaluation avoids catastrophic cancellation
/// in Gaussian bin integrals far in the line wings.
fn erfc_nonneg(x: f64) -> f64 {
    if x <= 0.0 {
        return 1.0;
    }
    if x > 26.0 {
        return 0.0;
    }
    let t = 1.0 / (1.0 + 0.327_591_1 * x);
    let poly = t
        * (0.254_829_592
            + t * (-0.284_496_736
                + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
    (poly * (-x * x).exp()).clamp(0.0, 1.0)
}

/// Exact fraction of a unit-area Gaussian `N(0, sigma^2)` falling inside `[x_lo, x_hi]`.
#[cfg(test)]
fn gaussian_bin_fraction(x_lo: f64, x_hi: f64, sigma: f64) -> f64 {
    if !sigma.is_finite() || sigma <= 0.0 || x_hi <= x_lo {
        return 0.0;
    }
    let inv = 1.0 / (SQRT_2 * sigma);
    let a = x_lo * inv;
    let b = x_hi * inv;
    let frac = if a >= 0.0 {
        0.5 * (erfc_nonneg(a) - erfc_nonneg(b))
    } else if b <= 0.0 {
        0.5 * (erfc_nonneg(-b) - erfc_nonneg(-a))
    } else {
        1.0 - 0.5 * (erfc_nonneg(-a) + erfc_nonneg(b))
    };
    frac.max(0.0)
}

/// Half-sample reflecting boundary map (`-1 -> 0`, `-2 -> 1`, `n -> n-1`, `n+1 -> n-2`).
///
/// Periodic with period `2 * n`, making symmetric Gaussian convolution doubly-stochastic:
/// total flux is conserved strictly (`sum(out) == sum(in)`) and flat continua remain exact.
#[inline]
fn reflect_half_sample(idx: isize, n: usize) -> usize {
    let period = (2 * n) as isize;
    let r = idx.rem_euclid(period) as usize;
    if r < n {
        r
    } else {
        2 * n - 1 - r
    }
}

/// Build a normalized 1D discrete Gaussian kernel of half-width `ceil(4 * sigma)`.
///
/// Does not silently truncate broad kernels at 64 pixels; supports arbitrarily broad
/// instrument LSFs/PSFs up to the maximum valid grid ratio.
fn build_gaussian_kernel(sigma_pix: f64) -> Vec<f64> {
    if !sigma_pix.is_finite() || sigma_pix <= 1e-6 {
        return vec![1.0];
    }
    let radius = (4.0 * sigma_pix).ceil().clamp(1.0, 65_536.0) as usize;
    let len = 2 * radius + 1;
    let inv_2sig2 = 0.5 / (sigma_pix * sigma_pix);
    let mut kernel = vec![0.0_f64; len];
    kernel[radius] = 1.0;
    let mut sum = 1.0_f64;
    for d in 1..=radius {
        let df = d as f64;
        let w = (-df * df * inv_2sig2).exp();
        kernel[radius - d] = w;
        kernel[radius + d] = w;
        sum += 2.0 * w;
    }
    if sum > 0.0 {
        let inv_sum = 1.0 / sum;
        for w in &mut kernel {
            *w *= inv_sum;
        }
    }
    kernel
}

/// Maximum allowed surface brightness / spectral feature amplitude (in 1e-18 erg/s/cm^2/arcsec^2)
/// to prevent Inf/NaN overflow in bin-integrated emission and Poisson sampling.
pub const MAX_SURFACE_BRIGHTNESS: f64 = 1.0e12;

/// Maximum allowed absolute circular aperture center coordinate (arcsec).
pub const MAX_APERTURE_COORD_ARCSEC: f64 = 1.0e5;

/// Maximum allowed circular aperture radius (arcsec).
pub const MAX_APERTURE_RADIUS_ARCSEC: f64 = 1.0e5;

/// Pre-folded 1D convolution kernel for a fixed grid length `n`.
///
/// When the Gaussian kernel radius meets or exceeds `n`, folding the kernel modulo the
/// `2 * n` half-sample reflection period once per axis avoids repeating an `O(radius)` fold
/// and heap allocation inside every spaxel/wavelength convolution call.
enum PreparedKernel1D<'a> {
    Identity,
    Direct { kernel: &'a [f64], radius: usize },
    Folded { folded: Vec<f64> },
}

impl<'a> PreparedKernel1D<'a> {
    fn new(kernel: &'a [f64], n: usize) -> Self {
        let radius = kernel.len() / 2;
        if n == 0 || radius == 0 {
            return Self::Identity;
        }
        if radius < n {
            Self::Direct { kernel, radius }
        } else {
            let period = 2 * n;
            let period_i = period as isize;
            let mut folded = vec![0.0_f64; period];
            for (k_idx, &kw) in kernel.iter().enumerate() {
                let offset = k_idx as isize - radius as isize;
                let m = offset.rem_euclid(period_i) as usize;
                folded[m] += kw;
            }
            Self::Folded { folded }
        }
    }

    fn apply(&self, input: &[f64], out: &mut [f64]) {
        let n = input.len();
        out.fill(0.0);
        if n == 0 {
            return;
        }
        match self {
            Self::Identity => {
                out.copy_from_slice(input);
            }
            Self::Direct { kernel, radius } => {
                let r = *radius;
                let radius_i = r as isize;
                let n_i = n as isize;
                let two_n_m1 = 2 * n_i - 1;
                let interior_end = n.saturating_sub(r);

                // Left boundary: i in 0..r (guaranteed r < n, so idx in [-r, 2*r - 1] subset (-n, 2*n))
                for (i, &val) in input.iter().enumerate().take(r) {
                    if val == 0.0 {
                        continue;
                    }
                    let base_idx = i as isize - radius_i;
                    for (k_idx, &kw) in kernel.iter().enumerate() {
                        let idx = base_idx + k_idx as isize;
                        let dst = if idx < 0 {
                            (-idx - 1) as usize
                        } else if idx >= n_i {
                            (two_n_m1 - idx) as usize
                        } else {
                            idx as usize
                        };
                        out[dst] += val * kw;
                    }
                }

                // Interior: i in r..n-r (100% in-bounds, zero reflection or modulo)
                for (i, &val) in input.iter().enumerate().take(interior_end).skip(r) {
                    if val == 0.0 {
                        continue;
                    }
                    let start = i - r;
                    for (dst_slot, &kw) in out[start..start + kernel.len()]
                        .iter_mut()
                        .zip(kernel.iter())
                    {
                        *dst_slot += val * kw;
                    }
                }

                // Right boundary: i in max(r, n-r)..n
                let right_start = interior_end.max(r);
                for (i, &val) in input.iter().enumerate().skip(right_start) {
                    if val == 0.0 {
                        continue;
                    }
                    let base_idx = i as isize - radius_i;
                    for (k_idx, &kw) in kernel.iter().enumerate() {
                        let idx = base_idx + k_idx as isize;
                        let dst = if idx < 0 {
                            (-idx - 1) as usize
                        } else if idx >= n_i {
                            (two_n_m1 - idx) as usize
                        } else {
                            idx as usize
                        };
                        out[dst] += val * kw;
                    }
                }
            }
            Self::Folded { folded } => {
                debug_assert_eq!(folded.len(), 2 * n);
                for (i, &val) in input.iter().enumerate() {
                    if val == 0.0 {
                        continue;
                    }
                    let center = i as isize;
                    for (m, &kw) in folded.iter().enumerate() {
                        if kw == 0.0 {
                            continue;
                        }
                        let dst = reflect_half_sample(center + m as isize, n);
                        out[dst] += val * kw;
                    }
                }
            }
        }
    }
}

/// Validate request parameters and resolve effective instrument metadata and spectral features.
fn validate_and_resolve(
    req: &SyntheticIfuRequest,
) -> Result<(InstrumentMetadata, Vec<SpectralFeatureSpec>, f64), String> {
    if !(MIN_SPATIAL_PIXELS..=MAX_SPATIAL_PIXELS).contains(&req.nx) {
        return Err(format!(
            "nx must be in {}..={}, got {}",
            MIN_SPATIAL_PIXELS, MAX_SPATIAL_PIXELS, req.nx
        ));
    }
    if !(MIN_SPATIAL_PIXELS..=MAX_SPATIAL_PIXELS).contains(&req.ny) {
        return Err(format!(
            "ny must be in {}..={}, got {}",
            MIN_SPATIAL_PIXELS, MAX_SPATIAL_PIXELS, req.ny
        ));
    }
    if !(MIN_WAVE_CHANNELS..=MAX_WAVE_CHANNELS).contains(&req.n_wave) {
        return Err(format!(
            "n_wave must be in {}..={}, got {}",
            MIN_WAVE_CHANNELS, MAX_WAVE_CHANNELS, req.n_wave
        ));
    }
    if !req.redshift.is_finite() || !(0.0..=15.0).contains(&req.redshift) {
        return Err(format!(
            "redshift must be finite and in 0.0..=15.0, got {}",
            req.redshift
        ));
    }
    if !req.half_window_kms.is_finite() || !(50.0..=5000.0).contains(&req.half_window_kms) {
        return Err(format!(
            "half_window_kms must be finite and in 50.0..=5000.0, got {}",
            req.half_window_kms
        ));
    }
    if !req.scale_radius_spaxels.is_finite()
        || !(0.5..=32.0).contains(&req.scale_radius_spaxels)
    {
        return Err(format!(
            "scale_radius_spaxels must be finite and in 0.5..=32.0, got {}",
            req.scale_radius_spaxels
        ));
    }
    if !req.inclination_deg.is_finite() || !(0.0..=90.0).contains(&req.inclination_deg) {
        return Err(format!(
            "inclination_deg must be finite and in 0.0..=90.0, got {}",
            req.inclination_deg
        ));
    }
    if !req.position_angle_deg.is_finite() || !(-360.0..=360.0).contains(&req.position_angle_deg) {
        return Err(format!(
            "position_angle_deg must be finite and in -360.0..=360.0, got {}",
            req.position_angle_deg
        ));
    }
    if !req.v_rot_kms.is_finite() || !(0.0..=1000.0).contains(&req.v_rot_kms) {
        return Err(format!(
            "v_rot_kms must be finite and in 0.0..=1000.0, got {}",
            req.v_rot_kms
        ));
    }
    if !req.v_rot_turn_spaxels.is_finite() || !(0.25..=32.0).contains(&req.v_rot_turn_spaxels) {
        return Err(format!(
            "v_rot_turn_spaxels must be finite and in 0.25..=32.0, got {}",
            req.v_rot_turn_spaxels
        ));
    }
    if !req.sigma_turb_kms.is_finite() || !(5.0..=1000.0).contains(&req.sigma_turb_kms) {
        return Err(format!(
            "sigma_turb_kms must be finite and in 5.0..=1000.0, got {}",
            req.sigma_turb_kms
        ));
    }
    if !req.peak_surface_brightness.is_finite()
        || !(0.0..=MAX_SURFACE_BRIGHTNESS).contains(&req.peak_surface_brightness)
    {
        return Err(format!(
            "peak_surface_brightness must be finite and in 0.0..={MAX_SURFACE_BRIGHTNESS:e}, got {}",
            req.peak_surface_brightness
        ));
    }
    if !req.continuum_sb.is_finite() || !(0.0..=MAX_SURFACE_BRIGHTNESS).contains(&req.continuum_sb)
    {
        return Err(format!(
            "continuum_sb must be finite and in 0.0..={MAX_SURFACE_BRIGHTNESS:e}, got {}",
            req.continuum_sb
        ));
    }
    if !req.exposure_time_s.is_finite() || !(10.0..=1.0e7).contains(&req.exposure_time_s) {
        return Err(format!(
            "exposure_time_s must be finite and in 10.0..=1e7, got {}",
            req.exposure_time_s
        ));
    }
    if !req.aperture_center_x_arcsec.is_finite()
        || !req.aperture_center_y_arcsec.is_finite()
        || req.aperture_center_x_arcsec.abs() > MAX_APERTURE_COORD_ARCSEC
        || req.aperture_center_y_arcsec.abs() > MAX_APERTURE_COORD_ARCSEC
    {
        return Err(format!(
            "aperture center coordinates must be finite and within ±{MAX_APERTURE_COORD_ARCSEC:e} arcsec"
        ));
    }

    let mut meta = req.instrument.metadata();
    if let Some(spaxel) = req.spaxel_arcsec {
        if !spaxel.is_finite() || !(0.01..=120.0).contains(&spaxel) {
            return Err(format!(
                "spaxel_arcsec override must be finite and in 0.01..=120.0, got {spaxel}"
            ));
        }
        meta.spaxel_arcsec = spaxel;
    }
    if let Some(psf) = req.psf_fwhm_arcsec {
        if !psf.is_finite() || !(0.0..=300.0).contains(&psf) {
            return Err(format!(
                "psf_fwhm_arcsec override must be finite and in 0.0..=300.0, got {psf}"
            ));
        }
        meta.psf_fwhm_arcsec = psf;
    }
    if let Some(r_val) = req.resolving_power {
        if !r_val.is_finite() || !(100.0..=100_000.0).contains(&r_val) {
            return Err(format!(
                "resolving_power override must be finite and in 100.0..=100000.0, got {r_val}"
            ));
        }
        meta.resolving_power = r_val;
        meta.lsf_fwhm_kms = C_KMS / r_val;
    }

    let aperture_r = req
        .aperture_radius_arcsec
        .unwrap_or(2.0 * meta.spaxel_arcsec);
    if !aperture_r.is_finite() || aperture_r <= 0.0 || aperture_r > MAX_APERTURE_RADIUS_ARCSEC {
        return Err(format!(
            "aperture_radius_arcsec must be finite and in (0, {MAX_APERTURE_RADIUS_ARCSEC:e}], got {aperture_r}"
        ));
    }

    if req.features.len() > MAX_LINES {
        return Err(format!(
            "at most {MAX_LINES} spectral features are supported, got {}",
            req.features.len()
        ));
    }

    let features = if req.features.is_empty() {
        if req.peak_surface_brightness <= 0.0 && req.continuum_sb <= 0.0 {
            return Err(
                "peak_surface_brightness or continuum_sb must be > 0 when features is empty"
                    .to_string(),
            );
        }
        vec![SpectralFeatureSpec {
            name: meta.default_line_name.clone(),
            rest_wavelength_a: meta.default_line_rest_a,
            amplitude: req.peak_surface_brightness,
            is_absorption: false,
            intrinsic_sigma_kms: None,
        }]
    } else {
        for feat in &req.features {
            if feat.name.trim().is_empty() {
                return Err("spectral feature name must not be empty".to_string());
            }
            if !feat.rest_wavelength_a.is_finite() || feat.rest_wavelength_a <= 0.0 {
                return Err(format!(
                    "feature '{}' rest_wavelength_a must be finite and > 0",
                    feat.name
                ));
            }
            if !feat.amplitude.is_finite()
                || !(0.0..=MAX_SURFACE_BRIGHTNESS).contains(&feat.amplitude)
            {
                return Err(format!(
                    "feature '{}' amplitude must be finite and in 0.0..={MAX_SURFACE_BRIGHTNESS:e}",
                    feat.name
                ));
            }
            if let Some(sig) = feat.intrinsic_sigma_kms {
                if !sig.is_finite() || !(1.0..=2000.0).contains(&sig) {
                    return Err(format!(
                        "feature '{}' intrinsic_sigma_kms must be finite and in 1.0..=2000.0",
                        feat.name
                    ));
                }
            }
        }
        req.features.clone()
    };

    // Verify primary line observed wavelength lies within instrument bandpass.
    let primary_obs_a = features[0].rest_wavelength_a * (1.0 + req.redshift);
    if primary_obs_a < meta.wavelength_min_a || primary_obs_a > meta.wavelength_max_a {
        return Err(format!(
            "primary line '{}' observed wavelength {:.2} A at z={:.3} is outside {} bandpass [{:.2}, {:.2}] A",
            features[0].name,
            primary_obs_a,
            req.redshift,
            meta.display_name,
            meta.wavelength_min_a,
            meta.wavelength_max_a
        ));
    }

    // XRISM/Resolve is an X-ray microcalorimeter with approximately constant energy resolution
    // (~5 eV FWHM across 1.7-12 keV), so its resolving power R = E / dE scales inversely with
    // observed wavelength unless the caller explicitly specifies a resolving_power override.
    if req.instrument == SyntheticIfuInstrument::XrismResolve && req.resolving_power.is_none() {
        let eff_r = effective_resolving_power(req.instrument, primary_obs_a)?;
        meta.resolving_power = eff_r;
        meta.lsf_fwhm_kms = C_KMS / eff_r;
    }

    Ok((meta, features, aperture_r))
}

/// Synthesize a 3D `(nx, ny, n_wave)` multi-instrument IFU data cube and extract
/// moment maps (M0, M1, M2) and a circular-aperture 1D spectrum.
pub fn synthesize_ifu_cube(req: &SyntheticIfuRequest) -> Result<SyntheticIfuResult, String> {
    let (meta, features, aperture_r) = validate_and_resolve(req)?;

    let nx = req.nx;
    let ny = req.ny;
    let nw = req.n_wave;
    let n_spax = nx * ny;
    let spaxel_arcsec = meta.spaxel_arcsec;
    let spaxel_area = spaxel_arcsec * spaxel_arcsec;

    let primary_rest_a = features[0].rest_wavelength_a;
    let primary_obs_a = primary_rest_a * (1.0 + req.redshift);

    // Uniform wavelength grid spanning [-half_window_kms, +half_window_kms] around primary_obs_a.
    let half_dlambda = primary_obs_a * (req.half_window_kms / C_KMS);
    let d_lambda_a = (2.0 * half_dlambda) / ((nw - 1) as f64);
    let mut wavelength_a = Vec::with_capacity(nw);
    let mut velocity_kms = Vec::with_capacity(nw);
    for iw in 0..nw {
        let lam = (primary_obs_a - half_dlambda) + (iw as f64) * d_lambda_a;
        let vel = C_KMS * (lam - primary_obs_a) / primary_obs_a;
        wavelength_a.push(lam);
        velocity_kms.push(vel);
    }

    // Spatial coordinates centered at (0, 0).
    let cx = 0.5 * ((nx - 1) as f64);
    let cy = 0.5 * ((ny - 1) as f64);
    let x_arcsec: Vec<f64> = (0..nx)
        .map(|ix| ((ix as f64) - cx) * spaxel_arcsec)
        .collect();
    let y_arcsec: Vec<f64> = (0..ny)
        .map(|iy| ((iy as f64) - cy) * spaxel_arcsec)
        .collect();

    let inc_rad = req.inclination_deg.to_radians();
    let sin_i = inc_rad.sin();
    let cos_i_eff = inc_rad.cos().max(0.15);
    let pa_rad = req.position_angle_deg.to_radians();
    let cos_pa = pa_rad.cos();
    let sin_pa = pa_rad.sin();

    // Stage 1: Synthesize intrinsic 3D cube (flux density per Angstrom per arcsec^2).
    let mut cube = vec![0.0_f64; n_spax * nw];
    let mut intrinsic_continuum = vec![0.0_f64; n_spax];

    // Hoist spatial and spectral invariants outside the (iy, ix) spaxel loop.
    let inv_cos_i_eff = 1.0 / cos_i_eff;
    let inv_scale_r = 1.0 / req.scale_radius_spaxels;
    let inv_cont_scale_r = 1.0 / (1.5 * req.scale_radius_spaxels);
    let inv_turn_r = 1.0 / req.v_rot_turn_spaxels;
    let v_rot_sin_i = req.v_rot_kms * sin_i;
    let inv_c_kms = 1.0 / C_KMS;
    let half_dl = 0.5 * d_lambda_a;
    let inv_d_lambda_a = 1.0 / d_lambda_a;
    let one_plus_z = 1.0 + req.redshift;

    const GL5_NODES: [f64; 5] = [
        -0.906_179_845_938_664,
        -0.538_469_310_105_683_1,
        0.0,
        0.538_469_310_105_683_1,
        0.906_179_845_938_664,
    ];
    const GL5_HALF_WEIGHTS: [f64; 5] = [
        0.118_463_442_528_094_54,
        0.239_314_335_249_683_24,
        0.284_444_444_444_444_44,
        0.239_314_335_249_683_24,
        0.118_463_442_528_094_54,
    ];

    // Precompute per-feature observed-frame invariants once per cube.
    // (lam_line_obs, sig_a, inv_2sig2, amplitude)
    let abs_feat_specs: Vec<(f64, f64, f64, f64)> = features
        .iter()
        .filter(|f| f.is_absorption)
        .filter_map(|feat| {
            let sig_kms = feat.intrinsic_sigma_kms.unwrap_or(req.sigma_turb_kms);
            let lam_line_obs = feat.rest_wavelength_a * one_plus_z;
            let sig_a = lam_line_obs * (sig_kms * inv_c_kms);
            if sig_a <= 0.0 || feat.amplitude <= 0.0 {
                None
            } else {
                Some((lam_line_obs, sig_a, 0.5 / (sig_a * sig_a), feat.amplitude))
            }
        })
        .collect();
    // (lam_line_obs, inv_sqrt2_sig_a, amplitude)
    let em_feat_specs: Vec<(f64, f64, f64)> = features
        .iter()
        .filter(|f| !f.is_absorption)
        .filter_map(|feat| {
            let sig_kms = feat.intrinsic_sigma_kms.unwrap_or(req.sigma_turb_kms);
            let lam_line_obs = feat.rest_wavelength_a * one_plus_z;
            let sig_a = lam_line_obs * (sig_kms * inv_c_kms);
            if sig_a <= 0.0 || feat.amplitude <= 0.0 {
                None
            } else {
                Some((lam_line_obs, 1.0 / (SQRT_2 * sig_a), feat.amplitude))
            }
        })
        .collect();

    // Reusable per-spaxel scratch buffers for absorption quadrature (zero per-spaxel allocations).
    let mut abs_components: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(abs_feat_specs.len());
    let mut breaks: Vec<f64> = Vec::with_capacity(2 * abs_feat_specs.len() + 2);

    for iy in 0..ny {
        let dy_pix = (iy as f64) - cy;
        for ix in 0..nx {
            let dx_pix = (ix as f64) - cx;
            // Rotate into kinematic disk frame.
            let x_d = dx_pix * cos_pa + dy_pix * sin_pa;
            let y_d = -dx_pix * sin_pa + dy_pix * cos_pa;
            let r_d = x_d.hypot(y_d * inv_cos_i_eff);

            let sb_weight = (-r_d * inv_scale_r).exp();
            let cont_val = if req.continuum_sb > 0.0 {
                req.continuum_sb * (-r_d * inv_cont_scale_r).exp()
            } else {
                0.0
            };

            let spax_idx = iy * nx + ix;
            intrinsic_continuum[spax_idx] = cont_val;

            // Rotating disk line-of-sight velocity.
            let v_los = if r_d > 1e-9 {
                v_rot_sin_i * (x_d / r_d) * (r_d * inv_turn_r).tanh()
            } else {
                0.0
            };
            let doppler = 1.0 + v_los * inv_c_kms;

            let base = spax_idx * nw;
            let spax_slice = &mut cube[base..base + nw];
            if cont_val != 0.0 {
                spax_slice.fill(cont_val);
            }

            // Apply absorption features jointly (attenuating the continuum) using exact
            // support-partitioned 5-point Gauss-Legendre quadrature over each bin
            // [lam - half_dl, lam + half_dl].
            if !abs_feat_specs.is_empty() && cont_val > 0.0 {
                abs_components.clear();
                for &(lam_line_obs, sig_a, inv_2sig2, amp) in &abs_feat_specs {
                    abs_components.push((lam_line_obs * doppler, sig_a, inv_2sig2, amp));
                }

                for (iw, &lam) in wavelength_a.iter().enumerate() {
                    let bin_lo = lam - half_dl;
                    let bin_hi = lam + half_dl;
                    let mut any_overlap = false;
                    for &(lam_shifted, sig_a, _, _) in &abs_components {
                        let support = 8.0 * sig_a;
                        if lam_shifted + support > bin_lo && lam_shifted - support < bin_hi {
                            any_overlap = true;
                            break;
                        }
                    }
                    if !any_overlap {
                        continue;
                    }

                    breaks.clear();
                    breaks.push(bin_lo);
                    breaks.push(bin_hi);
                    for &(lam_shifted, sig_a, _, _) in &abs_components {
                        let support = 8.0 * sig_a;
                        let sup_lo = lam_shifted - support;
                        let sup_hi = lam_shifted + support;
                        if sup_hi > bin_lo && sup_lo < bin_hi {
                            if sup_lo > bin_lo {
                                breaks.push(sup_lo);
                            }
                            if sup_hi < bin_hi {
                                breaks.push(sup_hi);
                            }
                        }
                    }
                    breaks.sort_unstable_by(|a, b| a.total_cmp(b));

                    let mut trans_integral = 0.0_f64;
                    for seg in breaks.windows(2) {
                        let seg_lo = seg[0];
                        let seg_hi = seg[1];
                        let seg_len = seg_hi - seg_lo;
                        if seg_len <= 1e-15 {
                            continue;
                        }
                        let seg_mid = 0.5 * (seg_lo + seg_hi);
                        let mut min_sig = f64::INFINITY;
                        for &(lam_shifted, sig_a, _, _) in &abs_components {
                            if (seg_mid - lam_shifted).abs() <= 8.0 * sig_a {
                                min_sig = min_sig.min(sig_a);
                            }
                        }
                        if !min_sig.is_finite() {
                            // Outside all +/-8*sigma supports: tau ~= 0, transmission == 1.
                            trans_integral += seg_len;
                            continue;
                        }
                        let n_sub = ((seg_len / min_sig).ceil() as usize).max(1);
                        let sub_dl = seg_len / (n_sub as f64);
                        let sub_half = 0.5 * sub_dl;
                        let mut seg_trans = 0.0_f64;
                        for isub in 0..n_sub {
                            let sub_center = seg_lo + (isub as f64 + 0.5) * sub_dl;
                            let mut sub_trans = 0.0_f64;
                            for k in 0..5 {
                                let x = sub_center + sub_half * GL5_NODES[k];
                                let mut tau_tot = 0.0_f64;
                                for &(lam_shifted, sig_a, inv_2sig2, amp) in &abs_components {
                                    let dl = x - lam_shifted;
                                    if dl.abs() <= 8.0 * sig_a {
                                        tau_tot += amp * (-dl * dl * inv_2sig2).exp();
                                    }
                                }
                                sub_trans += GL5_HALF_WEIGHTS[k] * (-tau_tot).exp();
                            }
                            seg_trans += sub_trans * sub_dl;
                        }
                        trans_integral += seg_trans;
                    }
                    spax_slice[iw] *= trans_integral * inv_d_lambda_a;
                }
            }

            // Add emission features via exact bin-integrated Gaussian flux fractions, reusing
            // each bin boundary's `erfc_nonneg(|edge|)` across consecutive bins (2x fewer erfc
            // calls with identical wing-cancellation immunity).
            for &(lam_line_obs, inv_sqrt2_sig, amp) in &em_feat_specs {
                let target_sb = amp * sb_weight;
                if target_sb <= 0.0 {
                    continue;
                }
                let lam_shifted = lam_line_obs * doppler;
                let sb_per_a = target_sb * inv_d_lambda_a;
                let mut a = (wavelength_a[0] - half_dl - lam_shifted) * inv_sqrt2_sig;
                let mut prev_erfc = erfc_nonneg(a.abs());
                for (iw, &lam) in wavelength_a.iter().enumerate() {
                    let b = (lam + half_dl - lam_shifted) * inv_sqrt2_sig;
                    let next_erfc = erfc_nonneg(b.abs());
                    let frac = if a >= 0.0 {
                        0.5 * (prev_erfc - next_erfc)
                    } else if b <= 0.0 {
                        0.5 * (next_erfc - prev_erfc)
                    } else {
                        1.0 - 0.5 * (prev_erfc + next_erfc)
                    };
                    if frac > 0.0 {
                        spax_slice[iw] += sb_per_a * frac;
                    }
                    a = b;
                    prev_erfc = next_erfc;
                }
            }
        }
    }

    let sum_cube_flux = |c: &[f64]| -> f64 { c.iter().sum::<f64>() * d_lambda_a * spaxel_area };
    let intrinsic_total_flux = sum_cube_flux(&cube);

    // Stage 2: Flux-conserving 1D Gaussian LSF convolution along wavelength.
    let lsf_fwhm_a = primary_obs_a / meta.resolving_power;
    let lsf_sigma_a = lsf_fwhm_a * FWHM_TO_SIGMA;
    let lsf_sigma_pix = lsf_sigma_a / d_lambda_a;
    let lsf_kernel = build_gaussian_kernel(lsf_sigma_pix);
    let lsf_prepared = PreparedKernel1D::new(&lsf_kernel, nw);
    let mut wave_buf = vec![0.0_f64; nw];
    for spax_idx in 0..n_spax {
        let base = spax_idx * nw;
        lsf_prepared.apply(&cube[base..base + nw], &mut wave_buf);
        cube[base..base + nw].copy_from_slice(&wave_buf);
    }
    let post_lsf_total_flux = sum_cube_flux(&cube);

    // Stage 3: Flux-conserving separable 2D Gaussian PSF convolution across (x, y).
    let psf_sigma_spaxels = (meta.psf_fwhm_arcsec * FWHM_TO_SIGMA) / spaxel_arcsec;
    let psf_kernel = build_gaussian_kernel(psf_sigma_spaxels);
    let psf_x_prepared = PreparedKernel1D::new(&psf_kernel, nx);
    let psf_y_prepared = PreparedKernel1D::new(&psf_kernel, ny);
    let mut row_in = vec![0.0_f64; nx];
    let mut row_out = vec![0.0_f64; nx];
    let mut col_in = vec![0.0_f64; ny];
    let mut col_out = vec![0.0_f64; ny];

    for iw in 0..nw {
        // Convolve along X for each row.
        for iy in 0..ny {
            for ix in 0..nx {
                row_in[ix] = cube[(iy * nx + ix) * nw + iw];
            }
            psf_x_prepared.apply(&row_in, &mut row_out);
            for ix in 0..nx {
                cube[(iy * nx + ix) * nw + iw] = row_out[ix];
            }
        }
        // Convolve along Y for each column.
        for ix in 0..nx {
            for iy in 0..ny {
                col_in[iy] = cube[(iy * nx + ix) * nw + iw];
            }
            psf_y_prepared.apply(&col_in, &mut col_out);
            for iy in 0..ny {
                cube[(iy * nx + ix) * nw + iw] = col_out[iy];
            }
        }
    }
    let post_psf_total_flux = sum_cube_flux(&cube);

    // Also convolve continuum map with the same PSF for accurate continuum baseline tracking.
    let mut cont_psf = intrinsic_continuum.clone();
    if req.continuum_sb > 0.0 {
        for iy in 0..ny {
            for ix in 0..nx {
                row_in[ix] = cont_psf[iy * nx + ix];
            }
            psf_x_prepared.apply(&row_in, &mut row_out);
            for ix in 0..nx {
                cont_psf[iy * nx + ix] = row_out[ix];
            }
        }
        for ix in 0..nx {
            for iy in 0..ny {
                col_in[iy] = cont_psf[iy * nx + ix];
            }
            psf_y_prepared.apply(&col_in, &mut col_out);
            for iy in 0..ny {
                cont_psf[iy * nx + ix] = col_out[iy];
            }
        }
    }

    // Stage 4: Photon (Poisson) + sky + detector read noise.
    // Normalize voxel throughput by (d_lambda_a / ref_d_lambda_a) * (spaxel_area / native_spaxel_area)
    // so detected photoelectrons scale as F_lambda * d_lambda_a * spaxel_area * t_exp and
    // flux-density noise scales as (d_lambda_a * spaxel_area)^(-1/2).
    let mut noise_sigma_cube = vec![0.0_f64; n_spax * nw];
    let exp_hr = req.exposure_time_s / 3600.0;
    let native_meta = req.instrument.metadata();
    let native_lsf_fwhm_a = primary_obs_a / native_meta.resolving_power;
    let ref_d_lambda_a = (native_lsf_fwhm_a / 2.5).max(1e-9);
    let native_spaxel_area = native_meta.spaxel_arcsec.powi(2).max(1e-9);
    let voxel_scale =
        ((d_lambda_a / ref_d_lambda_a) * (spaxel_area / native_spaxel_area)).max(1e-9);
    let sky_sigma = (meta.sensitivity_1e18_cgs / exp_hr.sqrt()) / voxel_scale.sqrt();
    let gain_t = (meta.gain_e_per_flux_s * req.exposure_time_s * voxel_scale).max(1e-9);
    let read_sigma = meta.read_noise_e / gain_t;
    let bg_var = sky_sigma * sky_sigma + read_sigma * read_sigma;
    let bg_sigma = bg_var.sqrt();
    let inv_gain_t = 1.0 / gain_t;
    let mut rng = SplitMix64::new(req.seed);

    if req.include_noise {
        for (c_slot, n_slot) in cube.iter_mut().zip(noise_sigma_cube.iter_mut()) {
            let signal = c_slot.max(0.0);
            *n_slot = (signal * inv_gain_t + bg_var).sqrt();
            let mean_counts = signal * gain_t;
            let sampled_counts = rng.next_poisson(mean_counts);
            *c_slot = sampled_counts * inv_gain_t + bg_sigma * rng.next_normal();
        }
    } else {
        for (&c_val, n_slot) in cube.iter().zip(noise_sigma_cube.iter_mut()) {
            let signal = c_val.max(0.0);
            *n_slot = (signal * inv_gain_t + bg_var).sqrt();
        }
    }
    let final_total_flux = sum_cube_flux(&cube);

    // Stage 5: Extract 2D Moment-0, Moment-1, Moment-2, and Peak S/N maps.
    let mut moment0_sb = vec![0.0_f64; n_spax];
    let mut moment1_vel_kms = vec![0.0_f64; n_spax];
    let mut moment2_disp_kms = vec![0.0_f64; n_spax];
    let mut snr_map = vec![0.0_f64; n_spax];

    let has_absorption_only = features.iter().all(|f| f.is_absorption);
    let mut spax_sig = vec![0.0_f64; nw];
    let mut spax_mask = vec![false; nw];

    for spax_idx in 0..n_spax {
        let base = spax_idx * nw;
        let cont_base = cont_psf[spax_idx];

        let mut m0 = 0.0;
        let mut peak_snr = 0.0_f64;

        for iw in 0..nw {
            let sig = if has_absorption_only {
                // Positive absorption signal: continuum - observed flux
                cont_base - cube[base + iw]
            } else {
                cube[base + iw] - cont_base
            };
            spax_sig[iw] = sig;
            m0 += sig * d_lambda_a;
            let err = noise_sigma_cube[base + iw];
            if err > 0.0 {
                peak_snr = peak_snr.max(sig / err);
            }
        }

        moment0_sb[spax_idx] = m0;
        snr_map[spax_idx] = peak_snr;

        if req.include_noise && peak_snr < 3.0 {
            continue;
        }

        // Build a coherent spectral mask for Moment-1 and Moment-2:
        // When noise is enabled, seed at significant channels (sig >= 3.0 * err) and
        // grow contiguously outward across positive wing channels (sig > 0) so real
        // lower-S/N line wings are preserved while distant baseline noise is excluded.
        if req.include_noise {
            spax_mask.fill(false);
            for iw in 0..nw {
                let err = noise_sigma_cube[base + iw];
                if spax_sig[iw] > 0.0 && spax_sig[iw] >= 3.0 * err {
                    spax_mask[iw] = true;
                    let mut left = iw;
                    while left > 0 {
                        left -= 1;
                        if spax_sig[left] > 0.0 && !spax_mask[left] {
                            spax_mask[left] = true;
                        } else {
                            break;
                        }
                    }
                    let mut right = iw + 1;
                    while right < nw {
                        if spax_sig[right] > 0.0 && !spax_mask[right] {
                            spax_mask[right] = true;
                            right += 1;
                        } else {
                            break;
                        }
                    }
                }
            }
        }

        let mut weight_sum = 0.0;
        let mut weighted_v = 0.0;
        for iw in 0..nw {
            let w = if req.include_noise {
                if spax_mask[iw] {
                    spax_sig[iw]
                } else {
                    0.0
                }
            } else {
                spax_sig[iw].max(0.0)
            };
            weight_sum += w;
            weighted_v += w * velocity_kms[iw];
        }

        if weight_sum > 1e-12 {
            let v1 = weighted_v / weight_sum;
            let mut weighted_v2 = 0.0;
            for iw in 0..nw {
                let w = if req.include_noise {
                    if spax_mask[iw] {
                        spax_sig[iw]
                    } else {
                        0.0
                    }
                } else {
                    spax_sig[iw].max(0.0)
                };
                let dv = velocity_kms[iw] - v1;
                weighted_v2 += w * dv * dv;
            }
            moment1_vel_kms[spax_idx] = v1;
            moment2_disp_kms[spax_idx] = (weighted_v2 / weight_sum).max(0.0).sqrt();
        }
    }

    // Stage 6: Extract circular aperture 1D spectrum.
    let mut ap_flux = vec![0.0_f64; nw];
    let mut ap_var = vec![0.0_f64; nw];
    let mut n_ap_spaxels = 0usize;
    let aperture_r2 = aperture_r * aperture_r;

    for (iy, &y_val) in y_arcsec.iter().enumerate() {
        let dy = y_val - req.aperture_center_y_arcsec;
        let dy2 = dy * dy;
        if dy2 > aperture_r2 {
            continue;
        }
        let row_base = iy * nx;
        for (ix, &x_val) in x_arcsec.iter().enumerate() {
            let dx = x_val - req.aperture_center_x_arcsec;
            if dx * dx + dy2 <= aperture_r2 {
                n_ap_spaxels += 1;
                let base = (row_base + ix) * nw;
                let c_slice = &cube[base..base + nw];
                let n_slice = &noise_sigma_cube[base..base + nw];
                for iw in 0..nw {
                    ap_flux[iw] += c_slice[iw];
                    let e = n_slice[iw];
                    ap_var[iw] += e * e;
                }
            }
        }
    }

    // Fallback to nearest central spaxel if aperture radius is smaller than half a spaxel.
    if n_ap_spaxels == 0 {
        let mut best_spax = 0usize;
        let mut best_r2 = f64::INFINITY;
        for (iy, &y_val) in y_arcsec.iter().enumerate() {
            let dy = y_val - req.aperture_center_y_arcsec;
            let dy2 = dy * dy;
            for (ix, &x_val) in x_arcsec.iter().enumerate() {
                let dx = x_val - req.aperture_center_x_arcsec;
                let r2 = dx * dx + dy2;
                if r2 < best_r2 {
                    best_r2 = r2;
                    best_spax = iy * nx + ix;
                }
            }
        }
        n_ap_spaxels = 1;
        let base = best_spax * nw;
        let c_slice = &cube[base..base + nw];
        let n_slice = &noise_sigma_cube[base..base + nw];
        for iw in 0..nw {
            ap_flux[iw] = c_slice[iw];
            let e = n_slice[iw];
            ap_var[iw] = e * e;
        }
    }

    for f in &mut ap_flux {
        *f *= spaxel_area;
    }
    let ap_flux_err: Vec<f64> = ap_var.iter().map(|v| v.sqrt() * spaxel_area).collect();
    let integrated_flux = ap_flux.iter().sum::<f64>() * d_lambda_a;
    let ap_peak_snr = ap_flux
        .iter()
        .zip(ap_flux_err.iter())
        .map(|(&f, &e)| if e > 0.0 { f.abs() / e } else { 0.0 })
        .fold(0.0_f64, f64::max);

    let convolution_flux_rel_err = if intrinsic_total_flux.abs() > 1e-15 {
        (post_psf_total_flux - intrinsic_total_flux).abs() / intrinsic_total_flux.abs()
    } else {
        0.0
    };

    Ok(SyntheticIfuResult {
        instrument: meta,
        redshift: req.redshift,
        primary_line_name: features[0].name.clone(),
        primary_rest_wavelength_a: primary_rest_a,
        primary_obs_wavelength_a: primary_obs_a,
        nx,
        ny,
        n_wave: nw,
        x_arcsec,
        y_arcsec,
        wavelength_a: wavelength_a.clone(),
        velocity_kms: velocity_kms.clone(),
        moments: MomentMaps {
            nx,
            ny,
            moment0_sb,
            moment1_vel_kms,
            moment2_disp_kms,
            snr_map,
        },
        aperture_spectrum: ApertureSpectrum {
            wavelength_a,
            velocity_kms,
            flux: ap_flux,
            flux_err: ap_flux_err,
            aperture_radius_arcsec: aperture_r,
            aperture_center_x_arcsec: req.aperture_center_x_arcsec,
            aperture_center_y_arcsec: req.aperture_center_y_arcsec,
            n_spaxels: n_ap_spaxels,
            aperture_area_arcsec2: (n_ap_spaxels as f64) * spaxel_area,
            integrated_flux,
            peak_snr: ap_peak_snr,
        },
        diagnostics: CubeFluxDiagnostics {
            intrinsic_total_flux,
            post_lsf_total_flux,
            post_psf_total_flux,
            final_total_flux,
            convolution_flux_rel_err,
            d_lambda_a,
            lsf_sigma_a,
            psf_sigma_spaxels,
        },
        cube_flux: if req.include_cube { Some(cube) } else { None },
    })
}

/// Synthesize a cube and encode it as a FITS 4.0 primary HDU (`BITPIX = -32`) with a
/// celestial + spectral WCS (`RA---TAN`, `DEC--TAN`, `WAVE` in Angstrom).
///
/// The tangent point is placed at `(RA, Dec) = (0, 0)` because the synthetic source has no sky
/// position; offsets from the cube centre are exact. `CDELT1 < 0` follows the east-left convention.
pub fn synthesize_ifu_fits(req: &SyntheticIfuRequest) -> Result<(SyntheticIfuResult, Vec<u8>), String> {
    let mut req = req.clone();
    req.include_cube = true;
    let res = synthesize_ifu_cube(&req)?;
    let cube = res
        .cube_flux
        .as_ref()
        .ok_or_else(|| "synthetic IFU cube was not returned".to_string())?;
    let (nx, ny, nw) = (res.nx, res.ny, res.n_wave);
    // Synthesizer order is (iy * nx + ix) * nw + iw; FITS wants x fastest: ix + nx * (iy + ny * iw).
    let mut data = vec![0.0_f32; nx * ny * nw];
    for iy in 0..ny {
        for ix in 0..nx {
            let src = (iy * nx + ix) * nw;
            for iw in 0..nw {
                data[ix + nx * (iy + ny * iw)] = cube[src + iw] as f32;
            }
        }
    }
    let inst = &res.instrument;
    let spaxel_deg = (res.x_arcsec.get(1).copied().unwrap_or(0.0)
        - res.x_arcsec.first().copied().unwrap_or(0.0))
        / 3600.0;
    let meta = crate::fits_export::FitsWcsMetadata {
        object: format!("{} {}", inst.display_name, res.primary_line_name),
        // FITS 4.0 sec. 4.3 allows only a power-of-ten factor written as 10**(k).
        bunit: "10**(-18) erg / (Angstrom arcsec2 cm2 s)".to_string(),
        // MUSE cubes are delivered in air wavelengths and the MUSE preset uses the air H-alpha
        // value (6562.801 A), so its axis is AWAV; the other presets are labelled vacuum (WAVE).
        ctype: [
            "RA---TAN".to_string(),
            "DEC--TAN".to_string(),
            if inst.id == SyntheticIfuInstrument::MuseWfm.as_str() { "AWAV" } else { "WAVE" }.to_string(),
        ],
        crpix: [0.5 * (nx as f64 + 1.0), 0.5 * (ny as f64 + 1.0), 1.0],
        crval: [0.0, 0.0, res.wavelength_a[0]],
        cdelt: [-spaxel_deg, spaxel_deg, res.diagnostics.d_lambda_a],
        cunit: ["deg".to_string(), "deg".to_string(), "Angstrom".to_string()],
        redshift: Some(res.redshift),
        layer: Some(res.primary_line_name.clone()),
        simcode: None,
        comments: vec![
            format!(
                "Instrument {}: R = {}, spaxel = {} arcsec, PSF FWHM = {} arcsec",
                inst.display_name, inst.resolving_power, inst.spaxel_arcsec, inst.psf_fwhm_arcsec
            ),
            format!(
                "Line {}: rest wavelength {} A as tabulated in the preset; observed = rest * (1 + z)",
                res.primary_line_name, res.primary_rest_wavelength_a
            ),
            format!("Instrument reference: {}", inst.reference),
            "Sky position is arbitrary: tangent point set to RA = Dec = 0 deg".to_string(),
        ],
        history: vec![format!(
            "HaloSight synthetic IFU: exposure {} s, noise {}, seed {}",
            req.exposure_time_s, req.include_noise, req.seed
        )],
        ..Default::default()
    };
    let bytes = crate::fits_export::write_fits_3d(&data, nx, ny, nw, &meta)?;
    Ok((res, bytes))
}

/// Synthesize a cube and wrap it as an [`IfuCube`] for the interactive IFU viewer.
///
/// The cube goes through the same FITS bytes that [`synthesize_ifu_fits`] exports, so the viewer
/// shows exactly what the user downloads. The velocity axis is taken from the synthesizer
/// (zero at the redshifted primary line) rather than the mid-channel fallback.
pub fn synthesize_ifu_viewer_cube(req: &SyntheticIfuRequest) -> Result<crate::io::IfuCube, String> {
    let (res, bytes) = synthesize_ifu_fits(req)?;
    let parsed = crate::io::fits_loader::parse_fits_cube_from_bytes(&bytes)
        .map_err(|e| format!("synthetic IFU FITS round trip failed: {e}"))?;
    let mut cube = crate::io::IfuCube::from_fits_cube(
        parsed,
        format!("{} {}", res.instrument.display_name, res.primary_line_name),
        format!("synthetic:{}", res.instrument.id),
    );
    cube.cube.telescope = res.instrument.display_name.clone();
    cube.spectral_axis.velocity_kms = res.velocity_kms.clone();
    if res.velocity_kms.len() > 1 {
        cube.spectral_axis.dv_kms = (res.velocity_kms[1] - res.velocity_kms[0]).abs();
    }
    // The loader converts AWAV axes to vacuum, so the rest wavelength must be in the same frame.
    let rest = res.primary_rest_wavelength_a;
    let is_air = cube.spectral_axis.ctype3.to_ascii_uppercase().starts_with("AWAV");
    cube.spectral_axis.rest_wav_a = Some(if is_air { crate::io::ifu::air_to_vacuum_angstrom(rest) } else { rest });
    cube.redshift = Some(res.redshift);
    Ok(cube)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn synthetic_ifu_fits_has_wcs_and_x_fastest_voxels() {
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::KcwiBlueMedium,
            nx: 12,
            ny: 8,
            n_wave: 32,
            include_noise: false,
            ..Default::default()
        };
        let (res, bytes) = synthesize_ifu_fits(&req).expect("FITS export");
        assert_eq!(bytes.len() % crate::fits_export::FITS_BLOCK_BYTES, 0);
        let (hdr, pix) = crate::fits_export::read_fits_f32_pixels(&bytes).expect("parse");
        assert_eq!(hdr.axes, vec![12, 8, 32]);
        assert_eq!(hdr.ctype, vec!["RA---TAN", "DEC--TAN", "WAVE"]);
        assert_eq!(hdr.cunit, vec!["deg", "deg", "Angstrom"]);
        assert!((hdr.crval[2] - res.wavelength_a[0]).abs() < 1e-6 * res.wavelength_a[0]);
        assert!((hdr.cdelt[2] - res.diagnostics.d_lambda_a).abs() < 1e-9 * res.wavelength_a[0]);
        assert!((hdr.cdelt[1] - res.instrument.spaxel_arcsec / 3600.0).abs() < 1e-12);
        assert!((hdr.cdelt[0] + res.instrument.spaxel_arcsec / 3600.0).abs() < 1e-12);
        assert_eq!(hdr.redshift, Some(res.redshift));
        assert_eq!(hdr.bunit, "10**(-18) erg / (Angstrom arcsec2 cm2 s)");
        let cube = res.cube_flux.as_ref().expect("cube");
        let (ix, iy, iw) = (7, 3, 17);
        let want = cube[(iy * 12 + ix) * 32 + iw] as f32;
        assert_eq!(pix[ix + 12 * (iy + 8 * iw)], want);
        assert!(want > 0.0);
        // MUSE uses air wavelengths.
        let muse = SyntheticIfuRequest { include_noise: false, ..Default::default() };
        let (_, mb) = synthesize_ifu_fits(&muse).expect("MUSE FITS");
        let (mh, _) = crate::fits_export::read_fits_f32_pixels(&mb).expect("parse MUSE");
        assert_eq!(mh.ctype[2], "AWAV");
    }

    #[test]
    fn synthetic_ifu_viewer_cube_velocity_zero_is_the_redshifted_line() {
        // Even n_wave: the mid-channel fallback would sit half a channel off the line centre.
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::KcwiBlueMedium,
            nx: 13,
            ny: 13,
            n_wave: 64,
            include_noise: false,
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("synth");
        let cube = synthesize_ifu_viewer_cube(&req).expect("viewer cube");
        assert_eq!(cube.spectral_axis.velocity_kms, res.velocity_kms);
        assert_eq!(cube.redshift, Some(req.redshift));
        assert_eq!(cube.metadata().telescope, res.instrument.display_name);
        let m = cube.compute_moments(0, 63, 0.0, None);
        let m1 = m.m1[6 * 13 + 6].expect("centre spaxel has signal");
        let half_channel = 0.5 * (res.velocity_kms[1] - res.velocity_kms[0]);
        assert!(m1.abs() < 0.1 * half_channel as f32, "centre moment-1 {m1} km/s");
    }

    #[test]
    fn viewer_cube_halpha_peaks_at_the_vacuum_marker_for_air_and_vacuum_presets() {
        // The viewer works on a vacuum axis (AWAV is converted on load) and its H-alpha marker is
        // the vacuum value, NIST ASD H I 2-3: 6564.60 A observed; 6564.614 = Morton (2000) of 6562.801.
        const HA_VAC_MARKER_A: f64 = 6564.614;
        for inst in [SyntheticIfuInstrument::MuseWfm, SyntheticIfuInstrument::JwstNirspecIfu] {
            // H-alpha must land in band: NIRSpec high-res gratings start at 8100 A (z >~ 0.23).
            let redshift = if inst == SyntheticIfuInstrument::JwstNirspecIfu { 0.5 } else { 0.05 };
            let req = SyntheticIfuRequest {
                instrument: inst,
                redshift,
                nx: 9,
                ny: 9,
                n_wave: 129,
                inclination_deg: 0.0,
                include_noise: false,
                ..Default::default()
            };
            let cube = synthesize_ifu_viewer_cube(&req).expect("viewer cube");
            let sp = cube.extract_spaxel(4, 4, 0, None, None).expect("centre spaxel");
            let lam = sp.wavelength_a.as_ref().expect("wavelength axis");
            let ipk = (0..sp.flux.len()).max_by(|&a, &b| sp.flux[a].total_cmp(&sp.flux[b])).unwrap();
            let marker = HA_VAC_MARKER_A * (1.0 + req.redshift);
            let half_ch = 0.5 * (lam[1] - lam[0]).abs();
            assert!(
                (lam[ipk] - marker).abs() <= half_ch,
                "{}: peak {:.3} A vs marker {:.3} A (half channel {:.3} A)",
                inst.as_str(),
                lam[ipk],
                marker,
                half_ch
            );
            let rest = cube.spectral_axis.rest_wav_a.expect("rest wavelength");
            assert!((rest - HA_VAC_MARKER_A).abs() < 0.01, "{}: rest {rest}", inst.as_str());
        }
    }

    #[test]
    fn instrument_presets_have_literature_accurate_parameters() {
        let presets = get_synthetic_ifu_instruments();
        assert_eq!(presets.len(), 4);

        let muse = SyntheticIfuInstrument::MuseWfm.metadata();
        assert!((muse.wavelength_min_a - 4650.0).abs() < 1e-6);
        assert!((muse.wavelength_max_a - 9300.0).abs() < 1e-6);
        assert!((muse.resolving_power - 3000.0).abs() < 1e-6);
        assert!((muse.spaxel_arcsec - 0.20).abs() < 1e-6);
        assert!((muse.psf_fwhm_arcsec - 0.65).abs() < 1e-6);

        let kcwi = SyntheticIfuInstrument::KcwiBlueMedium.metadata();
        assert!((kcwi.wavelength_min_a - 3500.0).abs() < 1e-6);
        assert!((kcwi.wavelength_max_a - 5500.0).abs() < 1e-6);
        assert!((kcwi.resolving_power - 4000.0).abs() < 1e-6);
        assert!((kcwi.spaxel_arcsec - 0.29).abs() < 1e-6);

        let jwst = SyntheticIfuInstrument::JwstNirspecIfu.metadata();
        assert!((jwst.wavelength_min_a - 8100.0).abs() < 1e-6);
        assert!((jwst.wavelength_max_a - 52_700.0).abs() < 1e-6);
        assert!((jwst.resolving_power - 2700.0).abs() < 1e-6);
        assert!((jwst.spaxel_arcsec - 0.10).abs() < 1e-6);
        // Vacuum H-alpha (NIST ASD 6564.60 A); NIRSpec cubes are on a vacuum scale.
        assert!((jwst.default_line_rest_a - 6564.614).abs() < 1e-9);
        assert!((muse.default_line_rest_a - 6562.801).abs() < 1e-9, "MUSE stays air (AWAV)");

        let xrism = SyntheticIfuInstrument::XrismResolve.metadata();
        assert!(xrism.wavelength_min_a < 1.1 && (xrism.wavelength_max_a - 7.2932).abs() < 1e-4);
        assert!((xrism.resolving_power - 1340.0).abs() < 1e-6);
        assert!((xrism.spaxel_arcsec - 30.0).abs() < 1e-6);
        assert!((xrism.read_noise_e - 0.0).abs() < 1e-12);

        // Pin the remaining PSF / field / LSF values so any change is deliberate.
        let pins = [(&muse, 0.65, 60.0), (&kcwi, 0.80, 16.5), (&jwst, 0.12, 3.0), (&xrism, 78.0, 180.0)];
        for (m, psf, fov) in pins {
            assert!((m.psf_fwhm_arcsec - psf).abs() < 1e-9, "{} PSF", m.id);
            assert!((m.fov_arcsec - fov).abs() < 1e-9, "{} FoV", m.id);
            assert!((m.lsf_fwhm_kms - C_KMS / m.resolving_power).abs() < 1e-9, "{} LSF", m.id);
        }
    }

    #[test]
    fn flux_is_conserved_across_lsf_and_psf_convolution_for_all_instruments() {
        for instrument in SyntheticIfuInstrument::ALL {
            let req = SyntheticIfuRequest {
                instrument,
                redshift: if instrument == SyntheticIfuInstrument::JwstNirspecIfu { 0.5 } else { 0.05 },
                nx: 16,
                ny: 16,
                n_wave: 64,
                include_noise: false,
                ..Default::default()
            };
            let res = synthesize_ifu_cube(&req).expect("synthesis should succeed");
            assert!(res.diagnostics.intrinsic_total_flux > 0.0);
            let lsf_rel = (res.diagnostics.post_lsf_total_flux
                - res.diagnostics.intrinsic_total_flux)
                .abs()
                / res.diagnostics.intrinsic_total_flux;
            let psf_rel = res.diagnostics.convolution_flux_rel_err;
            assert!(
                lsf_rel < 1e-11,
                "{:?} LSF flux conservation error too large: {lsf_rel}",
                instrument
            );
            assert!(
                psf_rel < 1e-11,
                "{:?} PSF+LSF flux conservation error too large: {psf_rel}",
                instrument
            );
            assert!(
                (res.diagnostics.final_total_flux - res.diagnostics.intrinsic_total_flux).abs()
                    / res.diagnostics.intrinsic_total_flux
                    < 1e-11
            );
        }
    }

    #[test]
    fn moment1_recovers_known_velocity_gradient() {
        // High spatial resolution, zero PSF blurring, no noise -> exact velocity gradient recovery.
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::JwstNirspecIfu,
            redshift: 0.5,
            nx: 21,
            ny: 21,
            n_wave: 96,
            half_window_kms: 700.0,
            psf_fwhm_arcsec: Some(0.0),
            inclination_deg: 60.0,
            position_angle_deg: 0.0,
            v_rot_kms: 220.0,
            v_rot_turn_spaxels: 2.0,
            sigma_turb_kms: 40.0,
            include_noise: false,
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("synthesis should succeed");
        let cy = res.ny / 2;
        let cx = res.nx / 2;

        let v_center = res.moments.moment1_vel_kms[cy * res.nx + cx];
        let v_east = res.moments.moment1_vel_kms[cy * res.nx + (res.nx - 2)];
        let v_west = res.moments.moment1_vel_kms[cy * res.nx + 1];

        // Expected asymptotic LOS velocity = v_rot * sin(60 deg) * tanh(9 / 2) ≈ 190.5 km/s
        let expected_v = 220.0 * 60.0_f64.to_radians().sin() * (9.0_f64 / 2.0).tanh();

        assert!(
            v_center.abs() < 1.0,
            "central moment-1 should be ~0 km/s, got {v_center}"
        );
        assert!(
            (v_east - expected_v).abs() < 3.0,
            "receding side moment-1 should match {expected_v:.1} km/s, got {v_east:.1}"
        );
        assert!(
            (v_west + expected_v).abs() < 3.0,
            "approaching side moment-1 should match -{expected_v:.1} km/s, got {v_west:.1}"
        );
        // Antisymmetry across the kinematic minor axis.
        assert!((v_east + v_west).abs() < 1e-6);

        // Moment-2 at center should reflect quadrature sum of sigma_turb and LSF sigma.
        let lsf_sig_kms = res.instrument.lsf_fwhm_kms * FWHM_TO_SIGMA;
        let expected_m2 = (40.0_f64.powi(2) + lsf_sig_kms.powi(2)).sqrt();
        let m2_center = res.moments.moment2_disp_kms[cy * res.nx + cx];
        assert!(
            (m2_center - expected_m2).abs() < 4.0,
            "moment-2 at center should match quadrature {expected_m2:.1} km/s, got {m2_center:.1}"
        );
    }

    #[test]
    fn absorption_feature_produces_dip_and_positive_moment0() {
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 12,
            ny: 12,
            n_wave: 64,
            continuum_sb: 10.0,
            include_noise: false,
            features: vec![SpectralFeatureSpec {
                name: "Na I D 5890".to_string(),
                rest_wavelength_a: 5889.95,
                amplitude: 1.5, // optical depth tau_0
                is_absorption: true,
                intrinsic_sigma_kms: Some(50.0),
            }],
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("absorption cube should succeed");
        let center_idx = (res.ny / 2) * res.nx + (res.nx / 2);
        assert!(
            res.moments.moment0_sb[center_idx] > 0.0,
            "absorption moment-0 equivalent deficit should be positive"
        );
        // Aperture spectrum should show a dip at the center relative to the wings.
        let spec = &res.aperture_spectrum.flux;
        let edge_flux = 0.5 * (spec[0] + spec[spec.len() - 1]);
        let min_flux = spec.iter().copied().fold(f64::INFINITY, f64::min);
        assert!(
            min_flux < 0.7 * edge_flux,
            "expected clear absorption trough: min={min_flux}, edge={edge_flux}"
        );
    }

    #[test]
    fn validates_invalid_parameters_and_bandpass() {
        // Out-of-range spatial grid
        let mut bad = SyntheticIfuRequest {
            nx: 2,
            ..Default::default()
        };
        assert!(synthesize_ifu_cube(&bad).is_err());

        // Out-of-band redshift for MUSE H-alpha (6563 * (1 + 1.0) = 13126 A > 9300 A)
        bad = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 1.0,
            ..Default::default()
        };
        let err = synthesize_ifu_cube(&bad).unwrap_err();
        assert!(err.contains("outside"), "unexpected error: {err}");

        // Invalid resolving power override
        bad = SyntheticIfuRequest {
            resolving_power: Some(-500.0),
            ..Default::default()
        };
        assert!(synthesize_ifu_cube(&bad).is_err());
    }

    #[test]
    fn off_window_and_truncated_emission_lines_preserve_true_fraction() {
        // 1. Secondary [N II] 6583.45 A is ~943 km/s away from H-alpha 6562.801 A,
        // well outside a +/- 200 km/s window; it must not pile flux into the window edge.
        let req_off = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 9,
            ny: 9,
            n_wave: 64,
            half_window_kms: 200.0,
            psf_fwhm_arcsec: Some(0.0),
            v_rot_kms: 0.0,
            sigma_turb_kms: 30.0,
            include_noise: false,
            features: vec![
                SpectralFeatureSpec {
                    name: "H-alpha 6563".to_string(),
                    rest_wavelength_a: 6562.801,
                    amplitude: 0.0,
                    is_absorption: false,
                    intrinsic_sigma_kms: Some(30.0),
                },
                SpectralFeatureSpec {
                    name: "[N II] 6583".to_string(),
                    rest_wavelength_a: 6583.45,
                    amplitude: 50.0,
                    is_absorption: false,
                    intrinsic_sigma_kms: Some(30.0),
                },
            ],
            ..Default::default()
        };
        let res_off = synthesize_ifu_cube(&req_off).expect("off-window feature should succeed");
        let center_idx = (res_off.ny / 2) * res_off.nx + (res_off.nx / 2);
        assert!(
            res_off.moments.moment0_sb[center_idx] < 1e-4,
            "off-window line must not renormalize into edge channels, got M0={}",
            res_off.moments.moment0_sb[center_idx]
        );

        // 2. A line centered right at the +half_window_kms edge should retain ~50% of its SB.
        let edge_rest_a = 6562.801 * (1.0 + 200.0 / C_KMS);
        let req_half = SyntheticIfuRequest {
            features: vec![
                SpectralFeatureSpec {
                    name: "H-alpha 6563".to_string(),
                    rest_wavelength_a: 6562.801,
                    amplitude: 0.0,
                    is_absorption: false,
                    intrinsic_sigma_kms: Some(30.0),
                },
                SpectralFeatureSpec {
                    name: "Edge line".to_string(),
                    rest_wavelength_a: edge_rest_a,
                    amplitude: 20.0,
                    is_absorption: false,
                    intrinsic_sigma_kms: Some(30.0),
                },
            ],
            ..req_off
        };
        let res_half = synthesize_ifu_cube(&req_half).expect("edge line should succeed");
        let m0_half = res_half.moments.moment0_sb[center_idx];
        assert!(
            (m0_half - 10.0).abs() < 1.5,
            "edge-centered line should retain ~50% (~10.0) of its SB, got {m0_half}"
        );
    }

    #[test]
    fn xrism_resolve_uses_constant_energy_resolution_across_bandpass() {
        // Fe XXV w at z=0 (6.700 keV => R ≈ 1340)
        let req_fe = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::XrismResolve,
            redshift: 0.0,
            nx: 8,
            ny: 8,
            n_wave: 48,
            include_noise: false,
            ..Default::default()
        };
        let res_fe = synthesize_ifu_cube(&req_fe).expect("XRISM Fe-K should succeed");
        assert!(
            (res_fe.instrument.resolving_power - 1340.0).abs() < 2.0,
            "expected Fe-K R≈1340, got {}",
            res_fe.instrument.resolving_power
        );

        // Si XIII He-alpha w at z=0 (6.648 A = 1865 eV => R ≈ 373); O VIII (0.65 keV) is below the 1.7 keV gate-valve-closed cutoff.
        let req_o8 = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::XrismResolve,
            redshift: 0.0,
            nx: 8,
            ny: 8,
            n_wave: 64,
            half_window_kms: 3000.0,
            include_noise: false,
            features: vec![SpectralFeatureSpec {
                name: "Si XIII He-a w".to_string(),
                rest_wavelength_a: 6.648,
                amplitude: 15.0,
                is_absorption: false,
                intrinsic_sigma_kms: Some(100.0),
            }],
            ..Default::default()
        };
        let res_o8 = synthesize_ifu_cube(&req_o8).expect("XRISM Si XIII should succeed");
        let expected_r = (HC_EV_ANGSTROM / 6.648) / XRISM_RESOLVE_FWHM_EV;
        assert!(
            (res_o8.instrument.resolving_power - expected_r).abs() < 1.0,
            "expected Si XIII R≈{expected_r:.1}, got {}",
            res_o8.instrument.resolving_power
        );
        assert!(
            res_o8.instrument.lsf_fwhm_kms > 3.0 * res_fe.instrument.lsf_fwhm_kms,
            "Si XIII LSF FWHM should be ~3.6x broader in velocity than Fe-K"
        );

        // Explicit resolving_power override must still be respected.
        let req_override = SyntheticIfuRequest {
            resolving_power: Some(2000.0),
            ..req_o8
        };
        let res_override = synthesize_ifu_cube(&req_override).expect("override should succeed");
        assert!((res_override.instrument.resolving_power - 2000.0).abs() < 1e-6);
    }

    #[test]
    fn broad_lsf_kernel_is_not_truncated_and_preserves_flat_continuum() {
        // MUSE with n_wave=256 and half_window_kms=50 => lsf_sigma_pix ≈ 108 (> 64).
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 8,
            ny: 8,
            n_wave: 256,
            half_window_kms: 50.0,
            psf_fwhm_arcsec: Some(0.0),
            v_rot_kms: 0.0,
            sigma_turb_kms: 10.0,
            include_noise: false,
            include_cube: true,
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("broad LSF synthesis should succeed");
        assert!(res.diagnostics.convolution_flux_rel_err < 1e-11);
        let lsf_sigma_pix = res.diagnostics.lsf_sigma_a / res.diagnostics.d_lambda_a;
        assert!(lsf_sigma_pix > 100.0);

        // Verify a flat continuum with zero line emission remains identically flat after LSF.
        let req_flat = SyntheticIfuRequest {
            peak_surface_brightness: 0.0,
            continuum_sb: 12.0,
            ..req
        };
        let res_flat = synthesize_ifu_cube(&req_flat).expect("flat continuum should succeed");
        let cube = res_flat.cube_flux.as_ref().unwrap();
        let center_idx = (res_flat.ny / 2) * res_flat.nx + (res_flat.nx / 2);
        let slice = &cube[center_idx * res_flat.n_wave..(center_idx + 1) * res_flat.n_wave];
        let first = slice[0];
        assert!(first > 0.0);
        for &val in slice {
            assert!(
                (val - first).abs() < 1e-11,
                "flat continuum should not develop boundary ripple after LSF: {val} vs {first}"
            );
        }
    }

    #[test]
    fn poisson_photon_sampling_matches_faint_count_statistics() {
        let mut rng = SplitMix64::new(12345);
        let lambda = 2.0_f64;
        let n = 20_000usize;
        let mut sum = 0.0;
        let mut sum_sq = 0.0;
        let mut zeros = 0usize;
        for _ in 0..n {
            let k = rng.next_poisson(lambda);
            assert!(k >= 0.0 && (k - k.round()).abs() < 1e-12);
            if k == 0.0 {
                zeros += 1;
            }
            sum += k;
            sum_sq += k * k;
        }
        let mean = sum / (n as f64);
        let var = (sum_sq / (n as f64)) - mean * mean;
        let p_zero = (zeros as f64) / (n as f64);
        let expected_p_zero = (-lambda).exp();
        assert!((mean - lambda).abs() < 0.05, "mean={mean}");
        assert!((var - lambda).abs() < 0.08, "var={var}");
        assert!(
            (p_zero - expected_p_zero).abs() < 0.015,
            "p_zero={p_zero}, expected={expected_p_zero}"
        );
    }

    #[test]
    fn test_wave95c_noisy_moment1_moment2_unbiased_by_wing_noise() {
        // A61A-03: Noise-aware channel gating prevents half-normal wing noise from inflating M2
        // and pulling M1 toward 0, and zeroes out M1/M2 for spaxels with peak_snr < 3.0.
        let req_noisy = SyntheticIfuRequest::default();
        let req_clean = SyntheticIfuRequest {
            include_noise: false,
            ..req_noisy.clone()
        };
        let res_noisy = synthesize_ifu_cube(&req_noisy).expect("noisy default MUSE cube");
        let res_clean = synthesize_ifu_cube(&req_clean).expect("clean default MUSE cube");

        let center_idx = (res_noisy.ny / 2) * res_noisy.nx + (res_noisy.nx / 2);
        let m2_clean = res_clean.moments.moment2_disp_kms[center_idx];
        let m2_noisy = res_noisy.moments.moment2_disp_kms[center_idx];
        assert!(
            (m2_noisy - m2_clean).abs() / m2_clean < 0.25,
            "Central noisy M2 ({m2_noisy:.1} km/s) should stay within 25% of clean M2 ({m2_clean:.1} km/s), not inflate +60%"
        );

        // Verify all spaxels with peak_snr < 3.0 have M1 == 0.0 and M2 == 0.0
        for spax_idx in 0..(res_noisy.nx * res_noisy.ny) {
            if res_noisy.moments.snr_map[spax_idx] < 3.0 {
                assert_eq!(
                    res_noisy.moments.moment1_vel_kms[spax_idx], 0.0,
                    "Low-S/N spaxel {spax_idx} must have M1 == 0"
                );
                assert_eq!(
                    res_noisy.moments.moment2_disp_kms[spax_idx], 0.0,
                    "Low-S/N spaxel {spax_idx} must have M2 == 0"
                );
            }
        }
    }

    #[test]
    fn test_wave95c_photon_noise_scales_with_d_lambda_and_spaxel_area() {
        // A61A-06: Flux-density noise sigma must scale as (d_lambda_a * spaxel_area)^(-1/2)
        // so integrated line S/N is invariant to spectral binning n_wave.
        let base_req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            nx: 8,
            ny: 8,
            n_wave: 64,
            half_window_kms: 400.0,
            psf_fwhm_arcsec: Some(0.0),
            continuum_sb: 5.0,
            peak_surface_brightness: 0.0,
            include_noise: false,
            aperture_radius_arcsec: Some(0.5),
            ..Default::default()
        };
        let res_64 = synthesize_ifu_cube(&base_req).expect("n_wave=64");
        let res_128 = synthesize_ifu_cube(&SyntheticIfuRequest {
            n_wave: 128,
            ..base_req.clone()
        })
        .expect("n_wave=128");

        let dl_ratio = res_64.diagnostics.d_lambda_a / res_128.diagnostics.d_lambda_a;
        let err_64 = res_64.aperture_spectrum.flux_err[32];
        let err_128 = res_128.aperture_spectrum.flux_err[64];
        let err_ratio = err_128 / err_64;
        // Halving d_lambda_a must scale per-channel flux_err by sqrt(dl_ratio) (~sqrt(2))
        assert!(
            (err_ratio - dl_ratio.sqrt()).abs() / dl_ratio.sqrt() < 0.02,
            "flux_err ratio {err_ratio:.4} should match sqrt(d_lambda ratio) = {:.4}",
            dl_ratio.sqrt()
        );

        // Doubling spaxel_arcsec (4x spaxel_area) with same single-spaxel aperture halves flux-density noise
        let res_spax1 = synthesize_ifu_cube(&SyntheticIfuRequest {
            nx: 4,
            ny: 4,
            spaxel_arcsec: Some(0.2),
            aperture_radius_arcsec: Some(0.15),
            ..base_req.clone()
        })
        .expect("spaxel=0.2");
        let res_spax2 = synthesize_ifu_cube(&SyntheticIfuRequest {
            nx: 4,
            ny: 4,
            spaxel_arcsec: Some(0.4),
            aperture_radius_arcsec: Some(0.30),
            ..base_req
        })
        .expect("spaxel=0.4");
        // Single-spaxel aperture: flux = sb * spaxel_area, so flux_err = sigma_sb * spaxel_area
        // Since sigma_sb ~ spaxel_area^(-1/2), flux_err ~ spaxel_area^(+1/2) -> 2x when spaxel doubles!
        let spax_err_ratio =
            res_spax2.aperture_spectrum.flux_err[32] / res_spax1.aperture_spectrum.flux_err[32];
        assert!(
            (spax_err_ratio - 2.0).abs() < 0.05,
            "Doubling spaxel size (4x area) must scale aperture flux_err by 2.0 (sigma_sb by 0.5), got {spax_err_ratio:.4}"
        );
    }

    #[test]
    fn test_wave95c_narrow_absorption_conserves_ew_via_quadrature() {
        // A61A-07: Narrow absorption (sig_a < d_lambda_a) must conserve equivalent width
        // regardless of whether the line center falls on a bin center or halfway between bins.
        let cont = 10.0_f64;
        let tau0 = 1.5_f64;
        let rest_a = 6562.801_f64;
        let sig_kms = 5.0_f64; // sig_a ~ 0.109 A on d_lambda_a ~ 0.875 A (sig_a / d_lambda ~ 0.125)
        let sig_a = rest_a * (sig_kms / C_KMS);

        // Exact EW = \int_{-\infty}^{+\infty} (1 - exp(-tau0 * exp(-x^2 / (2 sig_a^2)))) dx
        let n_ref = 4000usize;
        let x_max = 10.0 * sig_a;
        let dx = (2.0 * x_max) / (n_ref as f64);
        let mut ew_exact = 0.0_f64;
        for i in 0..=n_ref {
            let x = -x_max + (i as f64) * dx;
            let tau = tau0 * (-0.5 * (x / sig_a).powi(2)).exp();
            let w = if i == 0 || i == n_ref { 0.5 } else { 1.0 };
            ew_exact += w * (1.0 - (-tau).exp()) * dx;
        }

        let make_req = |shift_a: f64| SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.0,
            nx: 5,
            ny: 5,
            n_wave: 41, // odd n_wave so index 20 is exactly at rest_a
            half_window_kms: 800.0,
            psf_fwhm_arcsec: Some(0.0),
            v_rot_kms: 0.0,
            sigma_turb_kms: sig_kms,
            continuum_sb: cont,
            peak_surface_brightness: 0.0,
            include_noise: false,
            features: vec![SpectralFeatureSpec {
                name: "Narrow Abs".to_string(),
                rest_wavelength_a: rest_a + shift_a,
                amplitude: tau0,
                is_absorption: true,
                intrinsic_sigma_kms: Some(sig_kms),
            }],
            ..Default::default()
        };

        // 1. Line centered directly on a bin center
        let res_on = synthesize_ifu_cube(&make_req(0.0)).expect("on-bin absorption");
        let d_lam = res_on.diagnostics.d_lambda_a;
        assert!(
            sig_a < 0.25 * d_lam,
            "Test requires unresolved narrow absorption: sig_a={sig_a:.4}, d_lam={d_lam:.4}"
        );
        let center_idx = (res_on.ny / 2) * res_on.nx + (res_on.nx / 2);
        let ew_on = res_on.moments.moment0_sb[center_idx] / cont;
        assert!(
            (ew_on - ew_exact).abs() / ew_exact < 0.01,
            "On-bin narrow absorption EW={ew_on:.6} vs exact={ew_exact:.6}"
        );

        // 2. Line centered halfway between two bin centers (worst-case aliasing for point-sampling)
        let res_mid = synthesize_ifu_cube(&make_req(0.5 * d_lam)).expect("mid-bin absorption");
        let ew_mid = res_mid.moments.moment0_sb[center_idx] / cont;
        assert!(
            (ew_mid - ew_exact).abs() / ew_exact < 0.01,
            "Mid-bin narrow absorption EW={ew_mid:.6} vs exact={ew_exact:.6}"
        );

        // 3. Overlapping absorption components must integrate E[exp(-(tau1 + tau2))] jointly
        let mut req_double = make_req(0.25 * d_lam);
        req_double.features = vec![
            SpectralFeatureSpec {
                name: "Comp 1".to_string(),
                rest_wavelength_a: rest_a + 0.25 * d_lam,
                amplitude: tau0,
                is_absorption: true,
                intrinsic_sigma_kms: Some(sig_kms),
            },
            SpectralFeatureSpec {
                name: "Comp 2".to_string(),
                rest_wavelength_a: rest_a + 0.25 * d_lam,
                amplitude: tau0,
                is_absorption: true,
                intrinsic_sigma_kms: Some(sig_kms),
            },
        ];
        let mut req_combined = make_req(0.25 * d_lam);
        req_combined.features[0].amplitude = 2.0 * tau0;
        let res_double = synthesize_ifu_cube(&req_double).expect("overlapping absorption");
        let res_combined = synthesize_ifu_cube(&req_combined).expect("combined 2*tau0 absorption");
        let ew_double = res_double.moments.moment0_sb[center_idx] / cont;
        let ew_combined = res_combined.moments.moment0_sb[center_idx] / cont;
        assert!(
            (ew_double - ew_combined).abs() / ew_combined < 1e-6,
            "Two identical overlapping absorption components EW={ew_double:.6} must match single 2*tau0 EW={ew_combined:.6}"
        );

        // 4. Extreme sub-bin regime (d_lambda_a >> 32 * sig_a, e.g. ~667 sigmas/bin) must still conserve EW
        let ultra_sig_kms = 1.0_f64;
        let ultra_sig_a = rest_a * (ultra_sig_kms / C_KMS);
        let mut ew_ultra_exact = 0.0_f64;
        let dx_u = (20.0 * ultra_sig_a) / (n_ref as f64);
        for i in 0..=n_ref {
            let x = -10.0 * ultra_sig_a + (i as f64) * dx_u;
            let tau = tau0 * (-0.5 * (x / ultra_sig_a).powi(2)).exp();
            let w = if i == 0 || i == n_ref { 0.5 } else { 1.0 };
            ew_ultra_exact += w * (1.0 - (-tau).exp()) * dx_u;
        }
        let make_ultra_req = |shift_a: f64| SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.0,
            nx: 5,
            ny: 5,
            n_wave: 16,
            half_window_kms: 5000.0,
            psf_fwhm_arcsec: Some(0.0),
            v_rot_kms: 0.0,
            sigma_turb_kms: 10.0,
            continuum_sb: cont,
            peak_surface_brightness: 0.0,
            include_noise: false,
            features: vec![SpectralFeatureSpec {
                name: "Ultra-Narrow Abs".to_string(),
                rest_wavelength_a: rest_a + shift_a,
                amplitude: tau0,
                is_absorption: true,
                intrinsic_sigma_kms: Some(ultra_sig_kms),
            }],
            ..Default::default()
        };
        let res_ultra_0 = synthesize_ifu_cube(&make_ultra_req(0.0)).expect("ultra-narrow 0");
        let d_lam_u = res_ultra_0.diagnostics.d_lambda_a;
        assert!(d_lam_u / ultra_sig_a > 500.0);
        let c_u = (res_ultra_0.ny / 2) * res_ultra_0.nx + (res_ultra_0.nx / 2);
        let ew_u0 = res_ultra_0.moments.moment0_sb[c_u] / cont;
        let res_ultra_shift =
            synthesize_ifu_cube(&make_ultra_req(0.37 * d_lam_u)).expect("ultra-narrow shifted");
        let ew_us = res_ultra_shift.moments.moment0_sb[c_u] / cont;
        assert!(
            (ew_u0 - ew_ultra_exact).abs() / ew_ultra_exact < 1e-3,
            "Ultra-narrow EW(0)={ew_u0:.6} vs exact={ew_ultra_exact:.6}"
        );
        assert!(
            (ew_us - ew_ultra_exact).abs() / ew_ultra_exact < 1e-3,
            "Ultra-narrow EW(shifted)={ew_us:.6} vs exact={ew_ultra_exact:.6}"
        );
    }

    #[test]
    fn test_wave95c_resolving_power_override_does_not_alter_photon_throughput() {
        // Changing resolving_power alone on a flat continuum must not change voxel throughput or noise.
        let base_req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            nx: 4,
            ny: 4,
            n_wave: 64,
            half_window_kms: 400.0,
            psf_fwhm_arcsec: Some(0.0),
            continuum_sb: 5.0,
            peak_surface_brightness: 0.0,
            include_noise: false,
            aperture_radius_arcsec: Some(0.5),
            ..Default::default()
        };
        let res_r1 = synthesize_ifu_cube(&SyntheticIfuRequest {
            resolving_power: Some(1500.0),
            ..base_req.clone()
        })
        .expect("R=1500");
        let res_r2 = synthesize_ifu_cube(&SyntheticIfuRequest {
            resolving_power: Some(6000.0),
            ..base_req
        })
        .expect("R=6000");
        let e1 = res_r1.aperture_spectrum.flux_err[32];
        let e2 = res_r2.aperture_spectrum.flux_err[32];
        assert!(
            (e1 - e2).abs() / e1 < 1e-12,
            "Resolving power override must not change flat-continuum flux_err: R=1500 gave {e1}, R=6000 gave {e2}"
        );
    }

    #[test]
    fn test_wave95c_moderate_snr_noisy_spaxel_retains_wings_in_moment2() {
        // A spaxel whose peak is just above 3-sigma (~4-5 sigma) must keep its contiguous line
        // wings via dilated masking so Moment 2 does not collapse to 0.
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            nx: 5,
            ny: 5,
            n_wave: 64,
            half_window_kms: 400.0,
            psf_fwhm_arcsec: Some(0.0),
            v_rot_kms: 0.0,
            sigma_turb_kms: 70.0,
            peak_surface_brightness: 2.5,
            continuum_sb: 0.0,
            exposure_time_s: 3600.0,
            include_noise: true,
            seed: 42,
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("moderate-SNR noisy cube");
        let center_idx = (res.ny / 2) * res.nx + (res.nx / 2);
        let peak_snr = res.moments.snr_map[center_idx];
        let m2 = res.moments.moment2_disp_kms[center_idx];
        assert!(
            (3.0..12.0).contains(&peak_snr),
            "Expected moderate peak S/N in [3, 12), got {peak_snr:.2}"
        );
        assert!(
            m2 > 35.0,
            "Moderate-S/N spaxel (peak_snr={peak_snr:.2}) must retain line wings so M2 > 35 km/s, got {m2:.2}"
        );
    }

    #[test]
    fn broad_psf_and_lsf_prefolded_kernel_completes_rapidly_and_conserves_flux() {
        // spaxel_arcsec=0.01 + psf_fwhm_arcsec=300.0 produces radius ~50,960 (>> nx, ny).
        // Pre-folding the 1D kernel once per axis keeps runtime tiny instead of O(n^2 * radius).
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 16,
            ny: 16,
            n_wave: 64,
            half_window_kms: 50.0,
            spaxel_arcsec: Some(0.01),
            psf_fwhm_arcsec: Some(300.0),
            resolving_power: Some(100.0),
            include_noise: false,
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("broad PSF+LSF synthesis should succeed");
        assert!(res.diagnostics.convolution_flux_rel_err < 1e-10);
        assert!(res.moments.moment0_sb.iter().all(|v| v.is_finite()));
        assert!(res.aperture_spectrum.flux.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn upper_bounds_reject_overflowing_flux_amplitude_and_aperture() {
        let base = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 8,
            ny: 8,
            n_wave: 32,
            ..Default::default()
        };

        assert!(synthesize_ifu_cube(&SyntheticIfuRequest {
            peak_surface_brightness: 1.0e308,
            ..base.clone()
        })
        .is_err());

        assert!(synthesize_ifu_cube(&SyntheticIfuRequest {
            continuum_sb: MAX_SURFACE_BRIGHTNESS * 10.0,
            ..base.clone()
        })
        .is_err());

        assert!(synthesize_ifu_cube(&SyntheticIfuRequest {
            features: vec![SpectralFeatureSpec {
                name: "Halpha".to_string(),
                rest_wavelength_a: 6562.8,
                amplitude: 1.0e20,
                is_absorption: false,
                intrinsic_sigma_kms: None,
            }],
            ..base.clone()
        })
        .is_err());

        assert!(synthesize_ifu_cube(&SyntheticIfuRequest {
            aperture_center_x_arcsec: 1.0e200,
            ..base.clone()
        })
        .is_err());

        assert!(synthesize_ifu_cube(&SyntheticIfuRequest {
            aperture_center_y_arcsec: -(MAX_APERTURE_COORD_ARCSEC + 1.0),
            ..base.clone()
        })
        .is_err());

        assert!(synthesize_ifu_cube(&SyntheticIfuRequest {
            aperture_radius_arcsec: Some(1.0e200),
            ..base.clone()
        })
        .is_err());

        // Maximum allowed finite boundary values must succeed with all finite outputs.
        let max_valid = SyntheticIfuRequest {
            peak_surface_brightness: MAX_SURFACE_BRIGHTNESS,
            continuum_sb: MAX_SURFACE_BRIGHTNESS,
            aperture_center_x_arcsec: MAX_APERTURE_COORD_ARCSEC,
            aperture_center_y_arcsec: -MAX_APERTURE_COORD_ARCSEC,
            aperture_radius_arcsec: Some(MAX_APERTURE_RADIUS_ARCSEC),
            include_noise: true,
            ..base
        };
        let res = synthesize_ifu_cube(&max_valid).expect("max valid bounds should succeed");
        assert!(res.moments.moment0_sb.iter().all(|v| v.is_finite()));
        assert!(res.moments.moment1_vel_kms.iter().all(|v| v.is_finite()));
        assert!(res.moments.moment2_disp_kms.iter().all(|v| v.is_finite()));
        assert!(res.aperture_spectrum.flux.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn wave103d_synthetic_ifu_kernel_and_cube_golden_parity() {
        // 1. Verify split interior/boundary PreparedKernel1D::Direct matches direct reflect_half_sample reference
        for &(n, sigma) in &[(13usize, 1.35_f64), (32, 2.2), (9, 0.9)] {
            let kernel = build_gaussian_kernel(sigma);
            let radius = kernel.len() / 2;
            assert!(radius < n, "expected Direct branch for n={n}, sigma={sigma}");
            let input: Vec<f64> = (0..n)
                .map(|i| 1.2 + ((i as f64) * 0.73).sin() + if i == 2 { 5.0 } else { 0.0 })
                .collect();
            let mut got = vec![0.0_f64; n];
            PreparedKernel1D::new(&kernel, n).apply(&input, &mut got);

            let mut expected = vec![0.0_f64; n];
            let radius_i = radius as isize;
            for (i, &val) in input.iter().enumerate() {
                for (k_idx, &kw) in kernel.iter().enumerate() {
                    let dst = reflect_half_sample(i as isize + (k_idx as isize - radius_i), n);
                    expected[dst] += val * kw;
                }
            }
            for i in 0..n {
                let rel = (got[i] - expected[i]).abs() / expected[i].abs().max(1.0);
                assert!(
                    rel <= 1e-12,
                    "kernel parity mismatch at n={n}, i={i}: got={} expected={} rel={rel}",
                    got[i],
                    expected[i]
                );
            }
        }

        // 2. Verify full emission+absorption cube synthesis preserves exact flux conservation & parity
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            nx: 12,
            ny: 12,
            n_wave: 48,
            redshift: 0.25,
            half_window_kms: 450.0,
            continuum_sb: 8.5,
            peak_surface_brightness: 24.0,
            include_noise: false,
            include_cube: true,
            features: vec![
                SpectralFeatureSpec {
                    name: "Halpha".to_string(),
                    rest_wavelength_a: 6562.801,
                    amplitude: 24.0,
                    is_absorption: false,
                    intrinsic_sigma_kms: Some(55.0),
                },
                SpectralFeatureSpec {
                    name: "NaD_abs".to_string(),
                    rest_wavelength_a: 6560.5,
                    amplitude: 0.65,
                    is_absorption: true,
                    intrinsic_sigma_kms: Some(25.0),
                },
            ],
            ..SyntheticIfuRequest::default()
        };
        let res = synthesize_ifu_cube(&req).expect("cube synthesis should succeed");
        assert!(
            res.diagnostics.convolution_flux_rel_err <= 1e-12,
            "flux conservation rel err = {}",
            res.diagnostics.convolution_flux_rel_err
        );
        assert!(res.aperture_spectrum.integrated_flux > 0.0);
        assert!(res.aperture_spectrum.flux_err.iter().all(|&e| e > 0.0 && e.is_finite()));
    }

    #[test]
    fn golden_parity_synthetic_ifu_kernel_convolution_and_emission_bins_within_1e12() {
        // 1. Symmetric Gaussian kernel parity vs unoptimized full-loop evaluation.
        for sigma in [0.65_f64, 2.35, 6.2] {
            let got = build_gaussian_kernel(sigma);
            let radius = (4.0 * sigma).ceil().clamp(1.0, 65_536.0) as usize;
            let len = 2 * radius + 1;
            let inv_2sig2 = 0.5 / (sigma * sigma);
            let mut ref_k = Vec::with_capacity(len);
            let mut sum = 0.0_f64;
            for i in 0..len {
                let d = (i as isize - radius as isize) as f64;
                let w = (-d * d * inv_2sig2).exp();
                ref_k.push(w);
                sum += w;
            }
            for w in &mut ref_k {
                *w /= sum;
            }
            assert_eq!(got.len(), ref_k.len());
            for (i, (&g, &r)) in got.iter().zip(ref_k.iter()).enumerate() {
                let err = (g - r).abs() / r.abs().max(1.0);
                assert!(err <= 1e-12, "sigma={sigma} kernel[{i}] rel err {err}");
            }

            // 2. PreparedKernel1D::Direct branchless interior vs reflecting reference.
            let n = 48usize;
            let input: Vec<f64> = (0..n)
                .map(|i| 1.5 + (i as f64 * 0.27).sin() + (-((i as f64 - 21.0) / 4.5).powi(2)).exp())
                .collect();
            let prep = PreparedKernel1D::new(&got, n);
            let mut got_out = vec![0.0_f64; n];
            prep.apply(&input, &mut got_out);

            let mut ref_out = vec![0.0_f64; n];
            let r_i = (ref_k.len() / 2) as isize;
            for (i, &val) in input.iter().enumerate() {
                for (k_idx, &kw) in ref_k.iter().enumerate() {
                    let dst = reflect_half_sample(i as isize + k_idx as isize - r_i, n);
                    ref_out[dst] += val * kw;
                }
            }
            for i in 0..n {
                let err = (got_out[i] - ref_out[i]).abs() / ref_out[i].abs().max(1.0);
                assert!(err <= 1e-12, "sigma={sigma} conv[{i}] rel err {err}");
            }
        }

        // 3. Full emission + absorption cube parity: verify edge-reused Gaussian bin integration
        // matches `gaussian_bin_fraction` to <= 1e-12 across an entire wavelength grid.
        let req = SyntheticIfuRequest {
            instrument: SyntheticIfuInstrument::MuseWfm,
            redshift: 0.05,
            nx: 12,
            ny: 12,
            n_wave: 64,
            continuum_sb: 2.0,
            include_noise: false,
            include_cube: true,
            features: vec![
                SpectralFeatureSpec {
                    name: "H-alpha".to_string(),
                    rest_wavelength_a: 6562.801,
                    amplitude: 25.0,
                    is_absorption: false,
                    intrinsic_sigma_kms: Some(50.0),
                },
                SpectralFeatureSpec {
                    name: "Abs-1".to_string(),
                    rest_wavelength_a: 6564.2,
                    amplitude: 1.5,
                    is_absorption: true,
                    intrinsic_sigma_kms: Some(25.0),
                },
            ],
            ..Default::default()
        };
        let res = synthesize_ifu_cube(&req).expect("synthesis should succeed");
        assert!(res.diagnostics.convolution_flux_rel_err <= 1e-12);

        // Verify edge-reused erfc matches direct `gaussian_bin_fraction` on the exact grid.
        let half_dl = 0.5 * res.diagnostics.d_lambda_a;
        let lam_shifted = res.primary_obs_wavelength_a * (1.0 + 73.5 / C_KMS);
        let sig_a = res.primary_obs_wavelength_a * (50.0 / C_KMS);
        let inv_sqrt2_sig = 1.0 / (SQRT_2 * sig_a);
        let mut a = (res.wavelength_a[0] - half_dl - lam_shifted) * inv_sqrt2_sig;
        let mut prev_erfc = erfc_nonneg(a.abs());
        for (iw, &lam) in res.wavelength_a.iter().enumerate() {
            let b = (lam + half_dl - lam_shifted) * inv_sqrt2_sig;
            let next_erfc = erfc_nonneg(b.abs());
            let fast_frac = if a >= 0.0 {
                0.5 * (prev_erfc - next_erfc)
            } else if b <= 0.0 {
                0.5 * (next_erfc - prev_erfc)
            } else {
                1.0 - 0.5 * (prev_erfc + next_erfc)
            }
            .max(0.0);
            let ref_frac =
                gaussian_bin_fraction(lam - half_dl - lam_shifted, lam + half_dl - lam_shifted, sig_a);
            let err = (fast_frac - ref_frac).abs() / ref_frac.abs().max(1.0);
            assert!(err <= 1e-12, "bin[{iw}] emission frac rel err {err}");
            a = b;
            prev_erfc = next_erfc;
        }
    }
}
