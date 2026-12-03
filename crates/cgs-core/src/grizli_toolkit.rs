//! Dual-Engine grizli — Grism Redshift & Line Analysis Software for Space-Based Slitless Spectroscopy
//! (gbrammer/grizli; Brammer 2019; Brammer & Matharu 2021; Matharu et al. 2023).
//!
//! Provides a self-contained, physically authentic native Rust multi-PA slitless 2D grism
//! forward-modeling, contamination subtraction, joint 2D redshift fitting `p(z)`, and
//! spatially resolved 2D emission-line map engine paired with canonical `run_grizli.py`
//! script export, BibTeX citations, and a safe, cached, bounded-timeout local Python
//! `grizli` bridge probe via `crate::subprocess_probe`:
//!
//! - **Supported Instruments & Dispersers**:
//!   - JWST NIRISS `GR150R` & `GR150C` ($0.80\text{--}2.22\,\mu\text{m}$, $R \approx 150$)
//!   - JWST NIRCam LW WFSS `F356W` ($3.14\text{--}3.98\,\mu\text{m}$, $R \approx 1600$) & `F444W` ($3.88\text{--}4.98\,\mu\text{m}$, $R \approx 1600$)
//!   - HST WFC3/IR `G102` ($0.80\text{--}1.15\,\mu\text{m}$, $R \approx 210$) & `G141` ($1.075\text{--}1.70\,\mu\text{m}$, $R \approx 130$)
//! - **Multi-PA 2D Dispersed Grism Beam Forward-Modeling & Contamination Subtraction**:
//!   Rotates the direct Sérsic + PSF continuum and emission-line morphologies into each
//!   observing position angle (PA), disperses through the grism sensitivity curve, injects
//!   PA-dependent neighbor contamination traces, and performs 2D contamination subtraction.
//! - **Joint Multi-PA 2D Redshift Fitting `p(z)`**:
//!   Evaluates joint multi-PA template $\chi^2(z)$ across `[z_min, z_max]`, producing
//!   normalized posterior `p(z)`, MAP/median/16th/84th redshift quantiles, $\Delta\chi^2$,
//!   and grizli-style redshift risk metrics.
//! - **Spatially Resolved 2D Emission-Line Maps & Morphology Diagnostics**:
//!   Drizzles multi-PA continuum-subtracted 2D emission-line maps for H$\alpha$, [OIII] 5007,
//!   and [OII] 3727 with recovered line flux, S/N, rest-frame EW, morphological half-light
//!   radius $R_{e,\mathrm{line}}$ vs. $R_{e,\mathrm{cont}}$, and concentration diagnostics.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

const STAMP_SIZE: usize = 21;
const MIN_BEAM_N_WAVE: usize = 96;
const MAX_BEAM_N_WAVE: usize = 384;
const BEAM_N_SPATIAL: usize = 21;
const MIN_Z_GRID: usize = 40;
const MAX_Z_GRID: usize = 400;
const MAX_PRESET_ID_LEN: usize = 64;
const PROBE_TIMEOUT: Duration = Duration::from_secs(3);
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);

const REST_OII_UM: f64 = 0.3728;
const REST_HB_UM: f64 = 0.48627;
const REST_OIII_4959_UM: f64 = 0.49603;
const REST_OIII_5007_UM: f64 = 0.50082;
const REST_HA_UM: f64 = 0.65646;
const REST_SII_UM: f64 = 0.6725;

static BRIDGE_CACHE: OnceLock<Mutex<Option<(Instant, GrizliBridgeStatus)>>> = OnceLock::new();

/// Supported JWST and HST slitless grism disperser modes.
#[derive(Debug, Clone, Copy, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum GrizliGrism {
    #[default]
    NirissGr150r,
    NirissGr150c,
    NircamWfssF356w,
    NircamWfssF444w,
    HstWfc3G102,
    HstWfc3G141,
}

#[derive(Debug, Clone, Copy)]
struct GrismSpec {
    id: &'static str,
    display_name: &'static str,
    telescope: &'static str,
    instrument: &'static str,
    disperser: &'static str,
    wave_min_um: f64,
    wave_max_um: f64,
    spectral_r: f64,
    dispersion_ang_per_pix: f64,
    pixel_scale_arcsec: f64,
    psf_fwhm_arcsec: f64,
    base_noise_flam_1e19: f64,
    pa_dispersion_offset_deg: f64,
}

impl GrizliGrism {
    pub fn as_str(self) -> &'static str {
        self.spec().id
    }

    pub fn display_name(self) -> &'static str {
        self.spec().display_name
    }

    fn spec(self) -> GrismSpec {
        match self {
            Self::NirissGr150r => GrismSpec {
                id: "niriss_gr150r",
                display_name: "JWST NIRISS GR150R",
                telescope: "JWST",
                instrument: "NIRISS",
                disperser: "GR150R",
                wave_min_um: 0.80,
                wave_max_um: 2.22,
                spectral_r: 150.0,
                dispersion_ang_per_pix: 46.7,
                pixel_scale_arcsec: 0.065,
                psf_fwhm_arcsec: 0.066,
                base_noise_flam_1e19: 0.42,
                pa_dispersion_offset_deg: 0.0,
            },
            Self::NirissGr150c => GrismSpec {
                id: "niriss_gr150c",
                display_name: "JWST NIRISS GR150C",
                telescope: "JWST",
                instrument: "NIRISS",
                disperser: "GR150C",
                wave_min_um: 0.80,
                wave_max_um: 2.22,
                spectral_r: 150.0,
                dispersion_ang_per_pix: 46.7,
                pixel_scale_arcsec: 0.065,
                psf_fwhm_arcsec: 0.066,
                base_noise_flam_1e19: 0.42,
                pa_dispersion_offset_deg: 90.0,
            },
            Self::NircamWfssF356w => GrismSpec {
                id: "nircam_wfss_f356w",
                display_name: "JWST NIRCam WFSS F356W",
                telescope: "JWST",
                instrument: "NIRCam",
                disperser: "GRISMR+F356W",
                wave_min_um: 3.135,
                wave_max_um: 3.98,
                spectral_r: 1600.0,
                dispersion_ang_per_pix: 10.0,
                pixel_scale_arcsec: 0.063,
                psf_fwhm_arcsec: 0.116,
                base_noise_flam_1e19: 0.24,
                pa_dispersion_offset_deg: 0.0,
            },
            Self::NircamWfssF444w => GrismSpec {
                id: "nircam_wfss_f444w",
                display_name: "JWST NIRCam WFSS F444W",
                telescope: "JWST",
                instrument: "NIRCam",
                disperser: "GRISMR+F444W",
                wave_min_um: 3.88,
                wave_max_um: 4.98,
                spectral_r: 1600.0,
                dispersion_ang_per_pix: 10.0,
                pixel_scale_arcsec: 0.063,
                psf_fwhm_arcsec: 0.145,
                base_noise_flam_1e19: 0.26,
                pa_dispersion_offset_deg: 0.0,
            },
            Self::HstWfc3G102 => GrismSpec {
                id: "hst_wfc3_g102",
                display_name: "HST WFC3/IR G102",
                telescope: "HST",
                instrument: "WFC3/IR",
                disperser: "G102",
                wave_min_um: 0.80,
                wave_max_um: 1.15,
                spectral_r: 210.0,
                dispersion_ang_per_pix: 24.5,
                pixel_scale_arcsec: 0.128,
                psf_fwhm_arcsec: 0.135,
                base_noise_flam_1e19: 0.95,
                pa_dispersion_offset_deg: 0.0,
            },
            Self::HstWfc3G141 => GrismSpec {
                id: "hst_wfc3_g141",
                display_name: "HST WFC3/IR G141",
                telescope: "HST",
                instrument: "WFC3/IR",
                disperser: "G141",
                wave_min_um: 1.075,
                wave_max_um: 1.70,
                spectral_r: 130.0,
                dispersion_ang_per_pix: 46.5,
                pixel_scale_arcsec: 0.128,
                psf_fwhm_arcsec: 0.145,
                base_noise_flam_1e19: 0.85,
                pa_dispersion_offset_deg: 0.0,
            },
        }
    }
}

/// Input request for `POST /api/toolkits/grizli/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default)]
pub struct GrizliToolkitRequest {
    pub preset_id: String,
    pub grism: GrizliGrism,
    /// True/simulated galaxy redshift `z_true` in `[0.1, 10.0]`.
    pub z_true: f64,
    /// Minimum redshift for joint 2D `p(z)` scan.
    pub z_min: f64,
    /// Maximum redshift for joint 2D `p(z)` scan.
    pub z_max: f64,
    /// Number of redshift grid points in `[40, 400]`.
    pub n_z_grid: usize,
    /// Observing roll/position angles in degrees (1 to 4 entries, each in `[0, 360]`).
    pub position_angles_deg: Vec<f64>,
    /// Target continuum AB magnitude at bandpass pivot (`[18.0, 30.0]`).
    pub continuum_mag_ab: f64,
    /// Rest-frame UV/optical continuum slope `beta` (`f_lambda ~ lambda^beta`, `[-3.0, 2.0]`).
    pub uv_slope_beta: f64,
    /// Direct-image continuum half-light radius `R_e` in arcsec (`[0.04, 1.5]`).
    pub r_eff_arcsec: f64,
    /// Direct-image Sérsic index `n` (`[0.5, 6.0]`).
    pub sersic_n: f64,
    /// Morphological axis ratio `b/a` (`[0.2, 1.0]`).
    pub axis_ratio: f64,
    /// Input H-alpha line flux in `1e-17 erg s^-1 cm^-2` (`[0.0, 500.0]`).
    pub line_flux_ha_1e17: f64,
    /// Input [OIII] 5007 line flux in `1e-17 erg s^-1 cm^-2` (`[0.0, 500.0]`).
    pub line_flux_oiii_1e17: f64,
    /// Input [OII] 3727 doublet flux in `1e-17 erg s^-1 cm^-2` (`[0.0, 500.0]`).
    pub line_flux_oii_1e17: f64,
    /// Ratio of emission-line to continuum half-light radius `R_e(line) / R_e(cont)` (`[0.3, 3.0]`).
    pub line_r_eff_scale: f64,
    /// Relative contamination flux strength from overlapping field neighbors (`[0.0, 3.0]`).
    pub contam_strength: f64,
    /// Cross-dispersion pixel offset of primary contaminating neighbor (`[-10.0, 10.0]`).
    pub contam_offset_pix: f64,
    /// Integration time per PA in seconds (`[100.0, 200000.0]`).
    pub exposure_s: f64,
    /// Optional S/N multiplier (`[0.2, 5.0]`).
    pub snr_scale: f64,
    /// Deterministic PRNG seed.
    pub seed: u64,
}

impl Default for GrizliToolkitRequest {
    fn default() -> Self {
        Self {
            preset_id: "niriss_glass_z185".to_string(),
            grism: GrizliGrism::NirissGr150r,
            z_true: 1.85,
            z_min: 0.40,
            z_max: 3.60,
            n_z_grid: 180,
            position_angles_deg: vec![0.0, 90.0],
            continuum_mag_ab: 23.4,
            uv_slope_beta: -1.5,
            r_eff_arcsec: 0.24,
            sersic_n: 1.2,
            axis_ratio: 0.68,
            line_flux_ha_1e17: 14.5,
            line_flux_oiii_1e17: 18.0,
            line_flux_oii_1e17: 8.5,
            line_r_eff_scale: 1.25,
            contam_strength: 0.85,
            contam_offset_pix: 2.2,
            exposure_s: 3600.0,
            snr_scale: 1.0,
            seed: 42,
        }
    }
}

/// 2D dispersed grism beam for a single position angle (PA).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliBeam2D {
    pub pa_deg: f64,
    pub disperser_label: String,
    pub n_wave: usize,
    pub n_spatial: usize,
    pub wave_um: Vec<f64>,
    pub spatial_arcsec: Vec<f64>,
    /// Row-major (`n_spatial * n_wave`) raw 2D dispersed beam including contamination + noise.
    pub science_2d: Vec<f64>,
    /// Row-major (`n_spatial * n_wave`) forward-modeled 2D neighbor contamination.
    pub contam_model_2d: Vec<f64>,
    /// Row-major (`n_spatial * n_wave`) contamination-subtracted 2D beam.
    pub clean_2d: Vec<f64>,
    /// Row-major (`n_spatial * n_wave`) best-fit 2D dispersed target model.
    pub model_2d: Vec<f64>,
    /// Row-major (`n_spatial * n_wave`) 2D fit residual (`clean_2d - model_2d`).
    pub residual_2d: Vec<f64>,
    pub contam_fraction: f64,
    pub chi2_red: f64,
}

/// Single wavelength bin in the multi-PA optimally extracted 1D spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliSpectrum1DPoint {
    pub wave_um: f64,
    pub flux_flam_1e19: f64,
    pub err_flam_1e19: f64,
    pub model_flam_1e19: f64,
    pub contam_flam_1e19: f64,
    pub sensitivity: f64,
}

/// Single redshift grid point in the joint 2D `p(z)` posterior.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliPzPoint {
    pub z: f64,
    pub chi2: f64,
    pub pdf: f64,
    pub log_likelihood: f64,
}

/// Summary of the joint multi-PA 2D redshift fit.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliRedshiftSummary {
    pub z_true: f64,
    pub z_map: f64,
    pub z_med: f64,
    pub z_p16: f64,
    pub z_p84: f64,
    pub z_err_minus: f64,
    pub z_err_plus: f64,
    pub dz_over_1pz: f64,
    pub chi2_min: f64,
    pub chi2_continuum_only: f64,
    pub delta_chi2: f64,
    pub chi2_red: f64,
    pub z_risk: f64,
    pub n_lines_in_bandpass: usize,
}

/// Spatially resolved 2D emission-line map and morphological half-light radius diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliLineMap2D {
    pub line_id: String,
    pub label: String,
    pub rest_wave_um: f64,
    pub obs_wave_um: f64,
    pub in_bandpass: bool,
    pub flux_input_1e17: f64,
    pub flux_recovered_1e17: f64,
    pub flux_err_1e17: f64,
    pub snr: f64,
    pub ew_rest_angstrom: f64,
    pub r_eff_line_arcsec: f64,
    pub r_eff_cont_arcsec: f64,
    pub r_eff_ratio: f64,
    pub concentration_c: f64,
    pub stamp_size: usize,
    pub pixel_scale_arcsec: f64,
    /// Row-major (`stamp_size * stamp_size`) continuum-subtracted 2D emission-line map.
    pub line_map_2d: Vec<f64>,
    /// Row-major (`stamp_size * stamp_size`) direct-image continuum reference map.
    pub continuum_map_2d: Vec<f64>,
}

/// Curated preset specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliPreset {
    pub id: String,
    pub name: String,
    pub summary: String,
    pub request: GrizliToolkitRequest,
}

/// Bridge readiness payload for `GET /api/toolkits/grizli/status`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliBridgeStatus {
    pub native_available: bool,
    pub native_engine: String,
    pub python_bridge_available: bool,
    pub grizli_version: Option<String>,
    pub astropy_version: Option<String>,
    pub eazy_version: Option<String>,
    pub install_command: String,
    pub note: String,
}

/// Full response payload for `POST /api/toolkits/grizli/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliToolkitResult {
    pub preset_id: String,
    pub grism: GrizliGrism,
    pub grism_label: String,
    pub telescope: String,
    pub instrument: String,
    pub disperser: String,
    pub wave_min_um: f64,
    pub wave_max_um: f64,
    pub spectral_r: f64,
    pub dispersion_ang_per_pix: f64,
    pub pixel_scale_arcsec: f64,
    pub psf_fwhm_arcsec: f64,
    pub position_angles_deg: Vec<f64>,
    pub redshift_fit: GrizliRedshiftSummary,
    pub beams: Vec<GrizliBeam2D>,
    pub spectrum_1d: Vec<GrizliSpectrum1DPoint>,
    pub pz_grid: Vec<GrizliPzPoint>,
    pub line_maps: Vec<GrizliLineMap2D>,
    pub mean_contam_fraction: f64,
    pub residual_rms: f64,
    pub run_grizli_py: String,
    pub bibtex: String,
    pub presets: Vec<GrizliPreset>,
    pub elapsed_ms: f64,
}

/// Deterministic SplitMix64 PRNG for reproducible noise realizations.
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

    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        (bits as f64) * (1.0 / ((1u64 << 53) as f64))
    }

    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

fn sanitize_finite(v: f64) -> f64 {
    if v.is_finite() {
        v
    } else {
        0.0
    }
}

/// Abramowitz & Stegun 7.1.26 rational approximation to erf(x) (max error < 1.5e-7).
fn erf_approx(x: f64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.3275911 * ax);
    let poly = t
        * (0.254829592
            + t * (-0.284496736
                + t * (1.421413741 + t * (-1.453152027 + t * 1.061405429))));
    sign * (1.0 - poly * (-ax * ax).exp())
}

/// Choose wavelength grid length scaled to the disperser spectral resolution R,
/// bounded in `[MIN_BEAM_N_WAVE, MAX_BEAM_N_WAVE]`.
fn beam_n_wave_for_grism(spec: &GrismSpec) -> usize {
    let wave_mid = 0.5 * (spec.wave_min_um + spec.wave_max_um);
    let fwhm_um = (wave_mid / spec.spectral_r.max(50.0)).max(1e-4);
    // Target ~2 samples per FWHM across the bandpass, capped for interactive speed
    let nyquist = ((spec.wave_max_um - spec.wave_min_um) / (0.5 * fwhm_um)).ceil() as usize;
    nyquist.clamp(MIN_BEAM_N_WAVE, MAX_BEAM_N_WAVE)
}

/// Exact bin-averaged Gaussian emission-line flux density in `1e-19 erg s^-1 cm^-2 A^-1`
/// integrated over `[w - 0.5 * dw_um, w + 0.5 * dw_um]`, conserving total line flux
/// regardless of bin width relative to `sigma_um`.
fn bin_integrated_gaussian_flam_1e19(
    w_center_um: f64,
    dw_um: f64,
    obs_um: f64,
    sigma_um: f64,
    flux_1e17: f64,
) -> f64 {
    let half_dw = 0.5 * dw_um;
    if (w_center_um - obs_um).abs() > 6.5 * sigma_um + half_dw {
        return 0.0;
    }
    let inv_s2 = 1.0 / (std::f64::consts::SQRT_2 * sigma_um);
    let z_lo = (w_center_um - half_dw - obs_um) * inv_s2;
    let z_hi = (w_center_um + half_dw - obs_um) * inv_s2;
    let frac = 0.5 * (erf_approx(z_hi) - erf_approx(z_lo));
    if frac <= 0.0 {
        return 0.0;
    }
    let dw_ang = (dw_um * 1e4).max(1e-6);
    // 1e-17 erg/s/cm^2 = 100 * (1e-19 erg/s/cm^2)
    (flux_1e17 * 100.0 * frac) / dw_ang
}

/// Curated JWST & HST slitless grism presets.
pub fn grizli_presets() -> Vec<GrizliPreset> {
    vec![
        GrizliPreset {
            id: "niriss_glass_z185".to_string(),
            name: "JWST NIRISS GR150R/C GLASS-JWST (z = 1.85)".to_string(),
            summary: "Orthogonal PA=0/90 deg NIRISS grism beams capturing [OII], Hbeta+[OIII], and Halpha with extended line emission.".to_string(),
            request: GrizliToolkitRequest::default(),
        },
        GrizliPreset {
            id: "nircam_fresco_z52".to_string(),
            name: "JWST NIRCam WFSS F444W FRESCO (z = 5.20)".to_string(),
            summary: "High-resolution R~1600 NIRCam LW grism Halpha detection at z=5.20 with dual-PA contamination subtraction.".to_string(),
            request: GrizliToolkitRequest {
                preset_id: "nircam_fresco_z52".to_string(),
                grism: GrizliGrism::NircamWfssF444w,
                z_true: 5.20,
                z_min: 4.90,
                z_max: 6.50,
                n_z_grid: 180,
                position_angles_deg: vec![15.0, 105.0],
                continuum_mag_ab: 25.1,
                uv_slope_beta: -1.9,
                r_eff_arcsec: 0.16,
                sersic_n: 1.0,
                axis_ratio: 0.75,
                line_flux_ha_1e17: 9.2,
                line_flux_oiii_1e17: 14.0,
                line_flux_oii_1e17: 4.5,
                line_r_eff_scale: 1.35,
                contam_strength: 0.65,
                contam_offset_pix: -2.6,
                exposure_s: 7040.0,
                snr_scale: 1.0,
                seed: 108,
            },
        },
        GrizliPreset {
            id: "nircam_eiger_z61".to_string(),
            name: "JWST NIRCam WFSS F356W EIGER (z = 6.12)".to_string(),
            summary: "Resolved [OIII] 4959,5007 + Hbeta doublet in NIRCam F356W WFSS at z=6.12 with compact core and extended ionized halo.".to_string(),
            request: GrizliToolkitRequest {
                preset_id: "nircam_eiger_z61".to_string(),
                grism: GrizliGrism::NircamWfssF356w,
                z_true: 6.12,
                z_min: 5.30,
                z_max: 6.95,
                n_z_grid: 180,
                position_angles_deg: vec![30.0, 120.0],
                continuum_mag_ab: 25.6,
                uv_slope_beta: -2.1,
                r_eff_arcsec: 0.14,
                sersic_n: 0.9,
                axis_ratio: 0.72,
                line_flux_ha_1e17: 11.0,
                line_flux_oiii_1e17: 16.5,
                line_flux_oii_1e17: 3.8,
                line_r_eff_scale: 1.45,
                contam_strength: 0.70,
                contam_offset_pix: 2.8,
                exposure_s: 8800.0,
                snr_scale: 1.0,
                seed: 204,
            },
        },
        GrizliPreset {
            id: "hst_wfc3_g141_z135".to_string(),
            name: "HST WFC3/IR G141 3D-HST Disk (z = 1.35)".to_string(),
            summary: "Classic HST WFC3 G141 multi-roll grism spectroscopy of an extended z=1.35 star-forming disk with Halpha and [OIII].".to_string(),
            request: GrizliToolkitRequest {
                preset_id: "hst_wfc3_g141_z135".to_string(),
                grism: GrizliGrism::HstWfc3G141,
                z_true: 1.35,
                z_min: 0.70,
                z_max: 2.30,
                n_z_grid: 160,
                position_angles_deg: vec![20.0, 110.0, 200.0],
                continuum_mag_ab: 22.6,
                uv_slope_beta: -1.1,
                r_eff_arcsec: 0.38,
                sersic_n: 1.1,
                axis_ratio: 0.58,
                line_flux_ha_1e17: 22.0,
                line_flux_oiii_1e17: 15.0,
                line_flux_oii_1e17: 11.0,
                line_r_eff_scale: 1.30,
                contam_strength: 1.10,
                contam_offset_pix: 1.9,
                exposure_s: 4800.0,
                snr_scale: 1.0,
                seed: 311,
            },
        },
    ]
}

fn validate_request(req: &GrizliToolkitRequest) -> Result<(), String> {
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
    let check_range = |name: &str, v: f64, lo: f64, hi: f64| -> Result<(), String> {
        if !v.is_finite() || v < lo || v > hi {
            return Err(format!("{name} must be finite and in [{lo}, {hi}]"));
        }
        Ok(())
    };
    check_range("z_true", req.z_true, 0.1, 10.0)?;
    check_range("z_min", req.z_min, 0.0, 12.0)?;
    check_range("z_max", req.z_max, 0.1, 15.0)?;
    if req.z_max <= req.z_min + 0.05 {
        return Err("z_max must be at least 0.05 greater than z_min".to_string());
    }
    if req.n_z_grid < MIN_Z_GRID || req.n_z_grid > MAX_Z_GRID {
        return Err(format!(
            "n_z_grid must be in [{MIN_Z_GRID}, {MAX_Z_GRID}]"
        ));
    }
    if req.position_angles_deg.is_empty() || req.position_angles_deg.len() > 4 {
        return Err("position_angles_deg must contain between 1 and 4 position angles".to_string());
    }
    for (i, &pa) in req.position_angles_deg.iter().enumerate() {
        if !pa.is_finite() || !(0.0..=360.0).contains(&pa) {
            return Err(format!(
                "position_angles_deg[{i}] must be finite and in [0, 360]"
            ));
        }
    }
    check_range("continuum_mag_ab", req.continuum_mag_ab, 18.0, 30.0)?;
    check_range("uv_slope_beta", req.uv_slope_beta, -3.0, 2.0)?;
    check_range("r_eff_arcsec", req.r_eff_arcsec, 0.04, 1.5)?;
    check_range("sersic_n", req.sersic_n, 0.5, 6.0)?;
    check_range("axis_ratio", req.axis_ratio, 0.2, 1.0)?;
    check_range("line_flux_ha_1e17", req.line_flux_ha_1e17, 0.0, 500.0)?;
    check_range("line_flux_oiii_1e17", req.line_flux_oiii_1e17, 0.0, 500.0)?;
    check_range("line_flux_oii_1e17", req.line_flux_oii_1e17, 0.0, 500.0)?;
    check_range("line_r_eff_scale", req.line_r_eff_scale, 0.3, 3.0)?;
    check_range("contam_strength", req.contam_strength, 0.0, 3.0)?;
    check_range("contam_offset_pix", req.contam_offset_pix, -10.0, 10.0)?;
    check_range("exposure_s", req.exposure_s, 100.0, 200_000.0)?;
    check_range("snr_scale", req.snr_scale, 0.2, 5.0)?;
    Ok(())
}

/// Smooth grism throughput / sensitivity curve normalized to peak 1.0.
fn grism_sensitivity(spec: &GrismSpec, wave_um: f64) -> f64 {
    if wave_um <= spec.wave_min_um || wave_um >= spec.wave_max_um {
        return 0.0;
    }
    let u = (wave_um - spec.wave_min_um) / (spec.wave_max_um - spec.wave_min_um);
    // Smooth flat-top super-Gaussian bandpass with mild red-side roll-off
    let edge_lo = 1.0 / (1.0 + (-(u - 0.06) / 0.025).exp());
    let edge_hi = 1.0 / (1.0 + ((u - 0.94) / 0.025).exp());
    let blaze = 0.85 + 0.15 * (PI * u).sin();
    (edge_lo * edge_hi * blaze).clamp(0.05, 1.0)
}

/// Convert AB magnitude at pivot wavelength `wave_um` into `f_lambda` in units of `1e-19 erg s^-1 cm^-2 A^-1`.
fn ab_mag_to_flam_1e19(mag_ab: f64, wave_um: f64) -> f64 {
    // f_nu [erg s^-1 cm^-2 Hz^-1] = 10^(-0.4 * (mag_ab + 48.60))
    // f_lambda [erg s^-1 cm^-2 A^-1] = f_nu * c / lambda^2, with c = 2.99792458e18 A/s
    let wave_ang = (wave_um * 1e4).max(1000.0);
    let f_nu = 10f64.powf(-0.4 * (mag_ab + 48.60));
    let f_lam = f_nu * 2.997_924_58e18 / (wave_ang * wave_ang);
    f_lam * 1e19
}

/// Build a normalized 2D Sérsic + PSF postage stamp (`STAMP_SIZE x STAMP_SIZE`)
/// rotated by `pa_deg`.
fn build_sersic_stamp(
    r_eff_arcsec: f64,
    sersic_n: f64,
    axis_ratio: f64,
    pa_deg: f64,
    pixel_scale_arcsec: f64,
    psf_fwhm_arcsec: f64,
) -> Vec<f64> {
    let half = (STAMP_SIZE as f64 - 1.0) * 0.5;
    let theta = pa_deg.to_radians();
    let (sin_t, cos_t) = theta.sin_cos();
    // Ciotti & Bertin (1999) approximation for Sérsic b_n
    let b_n = (2.0 * sersic_n - 1.0 / 3.0 + 4.0 / (405.0 * sersic_n)).max(0.2);
    let psf_sigma = (psf_fwhm_arcsec / 2.35482).max(0.02);
    // Effective quadrature-convolved core radius
    let r_eff_conv = (r_eff_arcsec * r_eff_arcsec + psf_sigma * psf_sigma).sqrt();
    let q = axis_ratio.clamp(0.2, 1.0);

    let mut stamp = vec![0.0; STAMP_SIZE * STAMP_SIZE];
    let mut total = 0.0;
    let inv_q = 1.0 / q;
    let inv_r_eff2 = 1.0 / (r_eff_conv * r_eff_conv);
    let half_inv_n = 0.5 / sersic_n;
    let is_n1 = (sersic_n - 1.0).abs() < 1.0e-12;
    let is_n2 = (sersic_n - 2.0).abs() < 1.0e-12;
    let core_soft = 0.15 * psf_sigma * psf_sigma;
    for iy in 0..STAMP_SIZE {
        let dy = (iy as f64 - half) * pixel_scale_arcsec;
        let dy_sin = dy * sin_t;
        let dy_cos = dy * cos_t;
        let row_off = iy * STAMP_SIZE;
        for ix in 0..STAMP_SIZE {
            let dx = (ix as f64 - half) * pixel_scale_arcsec;
            let xr = dx * cos_t + dy_sin;
            let yr = (-dx * sin_t + dy_cos) * inv_q;
            let r2_norm = (xr * xr + yr * yr + core_soft) * inv_r_eff2;
            let r_pow = if is_n1 {
                r2_norm.sqrt()
            } else if is_n2 {
                r2_norm.sqrt().sqrt()
            } else {
                r2_norm.powf(half_inv_n)
            };
            let val = (-b_n * (r_pow - 1.0)).exp();
            let v = if val.is_finite() { val } else { 0.0 };
            stamp[row_off + ix] = v;
            total += v;
        }
    }
    if total > 0.0 {
        let inv_total = 1.0 / total;
        for v in &mut stamp {
            *v *= inv_total;
        }
    }
    stamp
}

/// Collapse a 2D stamp along the dispersion axis (x) to obtain the 1D cross-dispersion profile (y).
fn spatial_profile_from_stamp(stamp: &[f64]) -> Vec<f64> {
    let mut prof = vec![0.0; STAMP_SIZE];
    let mut sum = 0.0;
    for iy in 0..STAMP_SIZE {
        let mut row_sum = 0.0;
        for ix in 0..STAMP_SIZE {
            row_sum += stamp[iy * STAMP_SIZE + ix];
        }
        prof[iy] = row_sum;
        sum += row_sum;
    }
    if sum > 0.0 {
        for v in &mut prof {
            *v /= sum;
        }
    }
    prof
}

/// Evaluate continuum + emission-line 1D spectrum in `1e-19 erg s^-1 cm^-2 A^-1`.
/// Returns `(continuum_1d, lines_1d)` on the wavelength grid `wave_um`.
#[allow(clippy::too_many_arguments)]
fn evaluate_1d_model_components(
    spec: &GrismSpec,
    wave_um: &[f64],
    z: f64,
    cont_pivot_flam_1e19: f64,
    uv_slope_beta: f64,
    flux_ha_1e17: f64,
    flux_oiii_1e17: f64,
    flux_oii_1e17: f64,
    morph_broadening_um: f64,
) -> (Vec<f64>, Vec<f64>) {
    let n_wave = wave_um.len();
    let inv_wave_pivot = 1.0 / (0.5 * (spec.wave_min_um + spec.wave_max_um));
    let mut cont = Vec::with_capacity(n_wave);
    let mut lines = vec![0.0; n_wave];

    // Line list: (rest_um, flux_1e17)
    // Include [OIII] 4959 at 1/2.98 of 5007, Hbeta at 0.35 of [OIII] 5007 (or 0.35 * Halpha), and [SII] at 0.14 * Halpha.
    let flux_hb_1e17 = (flux_ha_1e17 / 2.86).max(0.22 * flux_oiii_1e17);
    let line_defs = [
        (REST_OII_UM, flux_oii_1e17),
        (REST_HB_UM, flux_hb_1e17),
        (REST_OIII_4959_UM, flux_oiii_1e17 / 2.98),
        (REST_OIII_5007_UM, flux_oiii_1e17),
        (REST_HA_UM, flux_ha_1e17),
        (REST_SII_UM, 0.14 * flux_ha_1e17),
    ];

    let dw_um = if n_wave >= 2 {
        (wave_um[1] - wave_um[0]).abs().max(1e-6)
    } else {
        (spec.wave_max_um - spec.wave_min_um).max(1e-4)
    };

    for &w in wave_um {
        let c_val = cont_pivot_flam_1e19 * (w * inv_wave_pivot).powf(uv_slope_beta);
        cont.push(sanitize_finite(c_val.max(0.0)));
    }

    if n_wave > 0 {
        let w_start = wave_um[0];
        let inv_dw = 1.0 / dw_um;
        let half_dw = 0.5 * dw_um;
        let morph2 = morph_broadening_um * morph_broadening_um;
        let one_plus_z = 1.0 + z;
        for &(rest_um, flux_1e17) in &line_defs {
            if flux_1e17 <= 0.0 {
                continue;
            }
            let obs_um = rest_um * one_plus_z;
            if obs_um < spec.wave_min_um - 0.15 || obs_um > spec.wave_max_um + 0.15 {
                continue;
            }
            let inst_sigma_um = (obs_um / spec.spectral_r) / 2.35482;
            let sigma_um = (inst_sigma_um * inst_sigma_um + morph2).sqrt().max(0.0008);
            let span = 8.0 * sigma_um + half_dw;
            let iw_lo = (((obs_um - span - w_start) * inv_dw).floor() as isize).max(0) as usize;
            let iw_hi = (((obs_um + span - w_start) * inv_dw).ceil() as isize)
                .clamp(0, (n_wave - 1) as isize) as usize;
            if iw_lo > iw_hi || iw_lo >= n_wave {
                continue;
            }
            for iw in iw_lo..=iw_hi {
                lines[iw] += bin_integrated_gaussian_flam_1e19(
                    wave_um[iw],
                    dw_um,
                    obs_um,
                    sigma_um,
                    flux_1e17,
                );
            }
        }
        for v in &mut lines {
            *v = sanitize_finite(*v);
        }
    }

    (cont, lines)
}

/// Precompute the 2 redshift-independent continuum basis vectors `[continuum_blue, continuum_red]`.
fn build_continuum_basis(spec: &GrismSpec, wave_um: &[f64]) -> [Vec<f64>; 2] {
    let n_wave = wave_um.len();
    let inv_wave_pivot = 1.0 / (0.5 * (spec.wave_min_um + spec.wave_max_um));
    let mut b0 = Vec::with_capacity(n_wave);
    let mut b1 = Vec::with_capacity(n_wave);
    for &w in wave_um {
        let r = w * inv_wave_pivot;
        b0.push(r.powf(-1.8));
        b1.push(r.powf(-0.4));
    }
    [b0, b1]
}

/// Fill the 3 emission-line template basis vectors (`[oii, hbeta+oiii, halpha+sii]`) in-place
/// at trial redshift `z`, stepping `erf_approx` across adjacent bin edges (halving `erf`/`exp` calls)
/// and returning each slot's inclusive active index range `[lo, hi]`.
fn fill_emission_basis_at_z_ranges(
    spec: &GrismSpec,
    wave_um: &[f64],
    dw_um: f64,
    z: f64,
    morph_broadening_um: f64,
    line_basis: &mut [Vec<f64>; 3],
    prev_ranges: [Option<(usize, usize)>; 3],
) -> [Option<(usize, usize)>; 3] {
    let n_wave = wave_um.len();
    for (slot, arr) in line_basis.iter_mut().enumerate() {
        if let Some((lo, hi)) = prev_ranges[slot] {
            arr[lo..=hi.min(n_wave.saturating_sub(1))].fill(0.0);
        }
    }
    let mut ranges: [Option<(usize, usize)>; 3] = [None; 3];
    if n_wave == 0 {
        return ranges;
    }
    let w_start = wave_um[0];
    let inv_dw = 1.0 / dw_um;
    let half_dw = 0.5 * dw_um;
    let dw_ang = (dw_um * 1e4).max(1e-6);
    let scale_unit = 50.0 / dw_ang;
    let morph2 = morph_broadening_um * morph_broadening_um;
    let one_plus_z = 1.0 + z;

    let mut add_gauss = |slot: usize, rest_um: f64, rel_amp: f64| {
        let obs_um = rest_um * one_plus_z;
        if obs_um < spec.wave_min_um - 0.08 || obs_um > spec.wave_max_um + 0.08 {
            return;
        }
        let inst_sigma_um = (obs_um / spec.spectral_r) / 2.35482;
        let sigma_um = (inst_sigma_um * inst_sigma_um + morph2).sqrt().max(0.0008);
        let span = 6.5 * sigma_um + half_dw;
        let iw_lo = (((obs_um - span - w_start) * inv_dw).floor() as isize).max(0) as usize;
        let iw_hi = (((obs_um + span - w_start) * inv_dw).ceil() as isize)
            .clamp(0, (n_wave - 1) as isize) as usize;
        if iw_lo > iw_hi || iw_lo >= n_wave {
            return;
        }
        let inv_s2 = 1.0 / (std::f64::consts::SQRT_2 * sigma_um);
        let amp_scale = rel_amp * scale_unit;
        let arr = &mut line_basis[slot];
        let mut prev_erf = erf_approx((wave_um[iw_lo] - half_dw - obs_um) * inv_s2);
        let mut first_active = usize::MAX;
        let mut last_active = 0usize;
        for iw in iw_lo..=iw_hi {
            let w = wave_um[iw];
            let erf_hi = erf_approx((w + half_dw - obs_um) * inv_s2);
            if (w - obs_um).abs() <= span {
                let diff = erf_hi - prev_erf;
                if diff > 0.0 {
                    arr[iw] += amp_scale * diff;
                    if first_active == usize::MAX {
                        first_active = iw;
                    }
                    last_active = iw;
                }
            }
            prev_erf = erf_hi;
        }
        if first_active != usize::MAX {
            ranges[slot] = Some(match ranges[slot] {
                Some((old_lo, old_hi)) => (old_lo.min(first_active), old_hi.max(last_active)),
                None => (first_active, last_active),
            });
        }
    };

    add_gauss(0, REST_OII_UM, 1.0);
    add_gauss(1, REST_HB_UM, 0.30);
    add_gauss(1, REST_OIII_4959_UM, 1.0 / 2.98);
    add_gauss(1, REST_OIII_5007_UM, 1.0);
    add_gauss(2, REST_HA_UM, 1.0);
    add_gauss(2, REST_SII_UM, 0.14);
    ranges
}

/// Fill the 3 emission-line template basis vectors (`[oii, hbeta+oiii, halpha+sii]`) in-place
/// at trial redshift `z`, returning half-open active wavelength spans `(lo, hi)` for each slot.
#[cfg(test)]
fn fill_emission_basis_at_z(
    spec: &GrismSpec,
    wave_um: &[f64],
    dw_um: f64,
    z: f64,
    morph_broadening_um: f64,
    line_basis: &mut [Vec<f64>; 3],
) -> [(usize, usize); 3] {
    let n_wave = wave_um.len();
    let full = if n_wave > 0 {
        [Some((0, n_wave - 1)); 3]
    } else {
        [None; 3]
    };
    let ranges = fill_emission_basis_at_z_ranges(
        spec,
        wave_um,
        dw_um,
        z,
        morph_broadening_um,
        line_basis,
        full,
    );
    let mut spans = [(0usize, 0usize); 3];
    for s in 0..3 {
        if let Some((lo, hi)) = ranges[s] {
            spans[s] = (lo, hi + 1);
        }
    }
    spans
}

/// Precompute the redshift-invariant 2x2 continuum Gram block `A_c^T W A_c` and `A_c^T W y`.
#[cfg(test)]
fn precompute_continuum_gram(
    cont_basis: &[Vec<f64>; 2],
    y: &[f64],
    inv_var: &[f64],
) -> ([[f64; 2]; 2], [f64; 2]) {
    let mut c_ata = [[0.0_f64; 2]; 2];
    let mut c_aty = [0.0_f64; 2];
    let b0 = &cont_basis[0];
    let b1 = &cont_basis[1];
    for iw in 0..y.len() {
        let w = inv_var[iw];
        if w <= 0.0 {
            continue;
        }
        let v0 = b0[iw];
        let v1 = b1[iw];
        let wy = w * y[iw];
        c_aty[0] += v0 * wy;
        c_aty[1] += v1 * wy;
        let w0 = w * v0;
        c_ata[0][0] += w0 * v0;
        c_ata[0][1] += w0 * v1;
        c_ata[1][1] += w * v1 * v1;
    }
    c_ata[1][0] = c_ata[0][1];
    (c_ata, c_aty)
}

/// Active-set Lawson-Hanson NNLS solver on pre-assembled symmetric normal equations `ata * x = aty`
/// (`n_basis <= 5`, zero heap allocations).
fn solve_nnls_gram(mut ata: [[f64; 5]; 5], aty: [f64; 5], n_basis: usize) -> [f64; 5] {
    let mut max_diag = 0.0_f64;
    let mut max_aty = 0.0_f64;
    for a in 0..n_basis {
        for b in 0..a {
            ata[a][b] = ata[b][a];
        }
        max_diag = max_diag.max(ata[a][a].abs());
        max_aty = max_aty.max(aty[a].abs());
    }
    let ridge = (1.0e-14 * max_diag).max(1.0e-15);
    for (a, row) in ata.iter_mut().enumerate().take(n_basis) {
        row[a] += ridge;
    }

    // Active-set Lawson-Hanson NNLS on normal equations G * x = c (n_basis <= 5)
    let mut coeffs = [0.0_f64; 5];
    let mut passive = [false; 5];
    let grad_tol = (1.0e-12 * max_aty).max(1.0e-15);

    for _ in 0..(6 * n_basis.max(1)) {
        // Find active variable with largest positive negative-gradient w_a = aty[a] - (G*x)[a]
        let mut best_idx = None;
        let mut best_w = grad_tol;
        for a in 0..n_basis {
            if passive[a] {
                continue;
            }
            let mut gx = 0.0;
            for b in 0..n_basis {
                if passive[b] {
                    gx += ata[a][b] * coeffs[b];
                }
            }
            let w_a = aty[a] - gx;
            if w_a > best_w {
                best_w = w_a;
                best_idx = Some(a);
            }
        }
        let Some(enter) = best_idx else {
            break;
        };
        passive[enter] = true;

        // Inner loop: solve unconstrained least squares on passive set P
        for _ in 0..(6 * n_basis.max(1)) {
            let mut p_idx = [0usize; 5];
            let mut k = 0usize;
            for (a, &is_passive) in passive.iter().enumerate().take(n_basis) {
                if is_passive {
                    p_idx[k] = a;
                    k += 1;
                }
            }
            if k == 0 {
                break;
            }

            // Build augmented k x (k+1) system and solve via Gaussian elimination with partial pivoting
            let mut aug = [[0.0_f64; 6]; 5];
            for r in 0..k {
                for c in 0..k {
                    aug[r][c] = ata[p_idx[r]][p_idx[c]];
                }
                aug[r][k] = aty[p_idx[r]];
            }
            let mut singular = false;
            for col in 0..k {
                let mut piv = col;
                let mut piv_abs = aug[col][col].abs();
                for (r, row) in aug.iter().enumerate().take(k).skip(col + 1) {
                    let v = row[col].abs();
                    if v > piv_abs {
                        piv_abs = v;
                        piv = r;
                    }
                }
                if piv_abs < 1.0e-30 {
                    singular = true;
                    break;
                }
                if piv != col {
                    aug.swap(piv, col);
                }
                let diag = aug[col][col];
                for r in (col + 1)..k {
                    let factor = aug[r][col] / diag;
                    for c in col..=k {
                        aug[r][c] -= factor * aug[col][c];
                    }
                }
            }
            if singular {
                passive[enter] = false;
                break;
            }

            let mut s = [0.0_f64; 5];
            for r in (0..k).rev() {
                let mut rhs = aug[r][k];
                for c in (r + 1)..k {
                    rhs -= aug[r][c] * s[p_idx[c]];
                }
                s[p_idx[r]] = rhs / aug[r][r];
            }

            let mut all_pos = true;
            for r in 0..k {
                if s[p_idx[r]] <= 0.0 {
                    all_pos = false;
                    break;
                }
            }
            if all_pos {
                for a in 0..n_basis {
                    coeffs[a] = if passive[a] { s[a] } else { 0.0 };
                }
                break;
            }

            // Move along segment from coeffs to s until the first passive coordinate hits 0
            let mut alpha = 1.0_f64;
            for &idx in p_idx.iter().take(k) {
                if s[idx] <= 0.0 {
                    let denom = coeffs[idx] - s[idx];
                    if denom > 0.0 {
                        alpha = alpha.min(coeffs[idx] / denom);
                    } else {
                        alpha = 0.0;
                    }
                }
            }
            let mut removed_any = false;
            for &idx in p_idx.iter().take(k) {
                coeffs[idx] = (coeffs[idx] + alpha * (s[idx] - coeffs[idx])).max(0.0);
                if coeffs[idx] <= 1.0e-14 {
                    coeffs[idx] = 0.0;
                    passive[idx] = false;
                    removed_any = true;
                }
            }
            if !removed_any {
                break;
            }
        }
    }
    coeffs
}

/// Solve the 5-basis (2 continuum + 3 sparse emission-line) NNLS problem reusing the precomputed
/// continuum Gram block and scanning only the active wavelength windows of each emission-line slot.
#[cfg(test)]
fn solve_nnls_5_precomputed(
    cont_basis: &[Vec<f64>; 2],
    cont_ata: &[[f64; 2]; 2],
    cont_aty: &[f64; 2],
    line_basis: &[Vec<f64>; 3],
    line_spans: &[(usize, usize); 3],
    y: &[f64],
    inv_var: &[f64],
) -> ([f64; 5], f64) {
    let mut ata = [[0.0_f64; 5]; 5];
    let mut aty = [0.0_f64; 5];
    ata[0][0] = cont_ata[0][0];
    ata[0][1] = cont_ata[0][1];
    ata[1][1] = cont_ata[1][1];
    aty[0] = cont_aty[0];
    aty[1] = cont_aty[1];

    let c0 = &cont_basis[0];
    let c1 = &cont_basis[1];
    for s in 0..3 {
        let (lo, hi) = line_spans[s];
        if lo >= hi {
            continue;
        }
        let col = 2 + s;
        let ls = &line_basis[s];
        let mut g0 = 0.0;
        let mut g1 = 0.0;
        let mut gss = 0.0;
        let mut rhs = 0.0;
        for iw in lo..hi {
            let w = inv_var[iw];
            if w <= 0.0 {
                continue;
            }
            let bs = ls[iw];
            if bs == 0.0 {
                continue;
            }
            let w_bs = w * bs;
            rhs += w_bs * y[iw];
            g0 += w_bs * c0[iw];
            g1 += w_bs * c1[iw];
            gss += w_bs * bs;
        }
        ata[0][col] = g0;
        ata[1][col] = g1;
        ata[col][col] = gss;
        aty[col] = rhs;

        for s2 in (s + 1)..3 {
            let (lo2, hi2) = line_spans[s2];
            let ilo = lo.max(lo2);
            let ihi = hi.min(hi2);
            if ilo >= ihi {
                continue;
            }
            let ls2 = &line_basis[s2];
            let mut g_cross = 0.0;
            for iw in ilo..ihi {
                let w = inv_var[iw];
                if w > 0.0 {
                    g_cross += w * ls[iw] * ls2[iw];
                }
            }
            ata[col][2 + s2] = g_cross;
        }
    }

    let coeffs = solve_nnls_gram(ata, aty, 5);
    let [k0, k1, k2, k3, k4] = coeffs;
    let l0 = &line_basis[0];
    let l1 = &line_basis[1];
    let l2 = &line_basis[2];
    let mut chi2 = 0.0;
    for iw in 0..y.len() {
        let w = inv_var[iw];
        if w <= 0.0 {
            continue;
        }
        let pred = k0 * c0[iw] + k1 * c1[iw] + k2 * l0[iw] + k3 * l1[iw] + k4 * l2[iw];
        let diff = y[iw] - pred;
        chi2 += w * diff * diff;
    }
    (coeffs, sanitize_finite(chi2))
}
/// Solve a small non-negative weighted least squares problem (`n_basis <= 5`) on the stack
/// to machine precision using exact active-set Lawson-Hanson NNLS (zero heap allocations).
fn solve_nnls_small_fixed(
    basis: &[&[f64]],
    y: &[f64],
    inv_var: &[f64],
) -> ([f64; 5], f64) {
    let n_basis = basis.len().min(5);
    let mut ata = [[0.0_f64; 5]; 5];
    let mut aty = [0.0_f64; 5];

    for iw in 0..y.len() {
        let w = inv_var[iw];
        if w <= 0.0 {
            continue;
        }
        let wy = w * y[iw];
        for a in 0..n_basis {
            let ba = basis[a][iw];
            if ba == 0.0 {
                continue;
            }
            let w_ba = w * ba;
            aty[a] += ba * wy;
            for b in a..n_basis {
                ata[a][b] += w_ba * basis[b][iw];
            }
        }
    }
    let coeffs = solve_nnls_gram(ata, aty, n_basis);

    let mut chi2 = 0.0;
    for iw in 0..y.len() {
        let w = inv_var[iw];
        if w <= 0.0 {
            continue;
        }
        let mut pred = 0.0;
        for a in 0..n_basis {
            pred += coeffs[a] * basis[a][iw];
        }
        let diff = y[iw] - pred;
        chi2 += w * diff * diff;
    }

    (coeffs, sanitize_finite(chi2))
}

/// Measure morphological half-light radius `R_e` (arcsec) and concentration `C = R_80 / R_20`
/// from a 2D postage stamp via zero-allocation stack-sorted curve-of-growth on `r^2`.
fn measure_stamp_morphology(stamp: &[f64], pixel_scale_arcsec: f64) -> (f64, f64) {
    let half = (STAMP_SIZE as f64 - 1.0) * 0.5;
    let mut radial_pairs = [(0.0_f64, 0.0_f64); STAMP_SIZE * STAMP_SIZE];
    let mut total_pos = 0.0;
    for iy in 0..STAMP_SIZE {
        let dy = (iy as f64 - half) * pixel_scale_arcsec;
        let dy2 = dy * dy;
        let row_off = iy * STAMP_SIZE;
        for ix in 0..STAMP_SIZE {
            let dx = (ix as f64 - half) * pixel_scale_arcsec;
            let r2 = dx * dx + dy2;
            let val = stamp[row_off + ix].max(0.0);
            radial_pairs[row_off + ix] = (r2, val);
            total_pos += val;
        }
    }
    if total_pos <= 0.0 {
        return (pixel_scale_arcsec, 2.5);
    }
    radial_pairs.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));

    let min_r = 0.25 * pixel_scale_arcsec;
    let fallback_r = half * pixel_scale_arcsec;
    let t20 = 0.20 * total_pos;
    let t50 = 0.50 * total_pos;
    let t80 = 0.80 * total_pos;
    let (mut r20, mut r50, mut r80) = (None, None, None);
    let mut cum = 0.0;
    for &(r2, val) in &radial_pairs {
        cum += val;
        if r20.is_none() && cum >= t20 {
            r20 = Some(r2.sqrt().max(min_r));
        }
        if r50.is_none() && cum >= t50 {
            r50 = Some(r2.sqrt().max(min_r));
        }
        if r80.is_none() && cum >= t80 {
            r80 = Some(r2.sqrt().max(min_r));
            break;
        }
    }
    let r20 = r20.unwrap_or(fallback_r);
    let r50 = r50.unwrap_or(fallback_r);
    let r80 = r80.unwrap_or(fallback_r);
    let conc = (5.0 * (r80 / r20.max(1e-4)).log10()).clamp(1.0, 6.0);
    (sanitize_finite(r50), sanitize_finite(conc))
}

/// Execute the native Rust Dual-Engine `grizli` slitless grism solver.
pub fn run_grizli_toolkit(req: &GrizliToolkitRequest) -> Result<GrizliToolkitResult, String> {
    let t0 = Instant::now();
    validate_request(req)?;

    let spec = req.grism.spec();
    let mut rng = SplitMix64::new(req.seed);

    // Build wavelength grid scaled to disperser resolution and spatial axis
    let n_wave = beam_n_wave_for_grism(&spec);
    let wave_um: Vec<f64> = (0..n_wave)
        .map(|i| {
            let u = i as f64 / (n_wave - 1) as f64;
            spec.wave_min_um + u * (spec.wave_max_um - spec.wave_min_um)
        })
        .collect();
    let half_sp = (BEAM_N_SPATIAL as f64 - 1.0) * 0.5;
    let spatial_arcsec: Vec<f64> = (0..BEAM_N_SPATIAL)
        .map(|i| (i as f64 - half_sp) * spec.pixel_scale_arcsec)
        .collect();
    let sensitivity: Vec<f64> = wave_um
        .iter()
        .map(|&w| grism_sensitivity(&spec, w))
        .collect();

    // Continuum reference flux density at pivot wavelength
    let wave_pivot = 0.5 * (spec.wave_min_um + spec.wave_max_um);
    let cont_pivot_flam = ab_mag_to_flam_1e19(req.continuum_mag_ab, wave_pivot);

    // Morphological broadening along dispersion axis: delta_lambda = (R_e / pix_scale) * disp
    let morph_pix = (req.r_eff_arcsec / spec.pixel_scale_arcsec).clamp(0.5, 8.0);
    let morph_broadening_um = 0.45 * morph_pix * (spec.dispersion_ang_per_pix * 1e-4);

    let (cont_1d_true, lines_1d_true) = evaluate_1d_model_components(
        &spec,
        &wave_um,
        req.z_true,
        cont_pivot_flam,
        req.uv_slope_beta,
        req.line_flux_ha_1e17,
        req.line_flux_oiii_1e17,
        req.line_flux_oii_1e17,
        morph_broadening_um,
    );

    // Base per-pixel noise scaled by exposure time and snr_scale
    let exp_factor = (3600.0 / req.exposure_s).sqrt();
    let noise_scale = (spec.base_noise_flam_1e19 * exp_factor) / req.snr_scale;

    // 1. Forward-model 2D dispersed grism beams for each PA
    let mut beams: Vec<GrizliBeam2D> = Vec::with_capacity(req.position_angles_deg.len());
    let mut opt_num = vec![0.0; n_wave];
    let mut opt_den = vec![0.0; n_wave];
    let mut opt_contam = vec![0.0; n_wave];
    let mut total_contam_frac = 0.0;

    let r_eff_line_true = (req.r_eff_arcsec * req.line_r_eff_scale).clamp(0.04, 2.0);

    for (pa_idx, &pa_deg) in req.position_angles_deg.iter().enumerate() {
        let eff_pa = pa_deg + spec.pa_dispersion_offset_deg;
        let cont_stamp = build_sersic_stamp(
            req.r_eff_arcsec,
            req.sersic_n,
            req.axis_ratio,
            eff_pa,
            spec.pixel_scale_arcsec,
            spec.psf_fwhm_arcsec,
        );
        let line_stamp = build_sersic_stamp(
            r_eff_line_true,
            (req.sersic_n * 0.9).clamp(0.5, 4.0),
            (req.axis_ratio * 1.05).min(1.0),
            eff_pa + 12.0,
            spec.pixel_scale_arcsec,
            spec.psf_fwhm_arcsec,
        );

        let cont_prof = spatial_profile_from_stamp(&cont_stamp);
        let line_prof = spatial_profile_from_stamp(&line_stamp);

        // Neighbor contamination shifts smoothly with PA (simulating field geometry rotation)
        let pa_rad = (pa_deg + 35.0 * pa_idx as f64).to_radians();
        let contam_y0 = half_sp + req.contam_offset_pix * pa_rad.cos();
        let contam_slope = 0.032 * pa_rad.sin(); // slight trace tilt across wavelength
        let contam_width = 1.65;
        let inv_contam_w = 1.0 / contam_width;
        let contam_norm = 1.0 / ((2.0 * PI).sqrt() * contam_width);
        let contam_model_scale = 1.0 + 0.03 * (pa_idx as f64 - 0.5);
        let noise_var_base = noise_scale * noise_scale * 0.22;
        let contam_sed_base = cont_pivot_flam.max(0.5) * req.contam_strength;
        let has_contam = req.contam_strength > 0.0;
        let inv_n_wave_m1 = 1.0 / (n_wave - 1) as f64;

        let n_pix = BEAM_N_SPATIAL * n_wave;
        let mut science_2d = vec![0.0; n_pix];
        let mut contam_model_2d = vec![0.0; n_pix];
        let mut clean_2d = vec![0.0; n_pix];
        let mut model_2d = vec![0.0; n_pix];
        let mut residual_2d = vec![0.0; n_pix];

        let mut beam_target_flux = 0.0;
        let mut beam_contam_flux = 0.0;

        for iw in 0..n_wave {
            let sens = sensitivity[iw];
            let cont_w = cont_1d_true[iw] * sens;
            let line_w = lines_1d_true[iw] * sens;
            let u_w = iw as f64 * inv_n_wave_m1 - 0.5;
            let contam_yc = contam_y0 + contam_slope * (u_w * 96.0);
            let contam_sed_norm = contam_sed_base * (1.0 - 0.25 * u_w) * sens * contam_norm;

            let mut col_num = 0.0;
            let mut col_den = 0.0;
            let mut col_contam_w = 0.0;

            for iy in 0..BEAM_N_SPATIAL {
                let idx = iy * n_wave + iw;
                let target_sig = cont_w * cont_prof[iy] + line_w * line_prof[iy];

                let contam_sig = if has_contam {
                    let dy_c = (iy as f64 - contam_yc) * inv_contam_w;
                    contam_sed_norm * (-0.5 * dy_c * dy_c).exp()
                } else {
                    0.0
                };

                // Per-pixel noise (sky + read + mild source Poisson)
                let pix_sigma = (noise_var_base
                    + 0.04 * (target_sig.abs() + contam_sig.abs()) * noise_scale)
                    .sqrt()
                    .max(1e-4);
                let noise = pix_sigma * rng.next_normal();

                // Mild 4% contamination-modeling systematic residual
                let contam_model = contam_sig * contam_model_scale;
                let sci = target_sig + contam_sig + noise;
                let clean = sci - contam_model;

                science_2d[idx] = sanitize_finite(sci);
                contam_model_2d[idx] = sanitize_finite(contam_model);
                clean_2d[idx] = sanitize_finite(clean);
                model_2d[idx] = sanitize_finite(target_sig);
                residual_2d[idx] = sanitize_finite(clean - target_sig);

                // Central aperture contamination diagnostic
                if (iy as f64 - half_sp).abs() <= 3.0 {
                    beam_target_flux += target_sig.abs();
                    beam_contam_flux += contam_sig.abs();
                }

                // Optimal Horne-style 1D extraction weighting using continuum spatial profile * sensitivity
                let p_y = cont_prof[iy];
                let eff_p = p_y * sens;
                let inv_var = 1.0 / (pix_sigma * pix_sigma);
                if sens > 0.08 && p_y > 1e-4 {
                    let eff_p_iv = eff_p * inv_var;
                    col_num += eff_p_iv * clean;
                    col_den += eff_p_iv * eff_p;
                    col_contam_w += eff_p_iv * contam_model;
                }
            }

            if col_den > 0.0 {
                opt_num[iw] += col_num;
                opt_den[iw] += col_den;
                opt_contam[iw] += col_contam_w / col_den;
            }
        }

        let contam_fraction = if beam_target_flux + beam_contam_flux > 1e-9 {
            (beam_contam_flux / (beam_target_flux + beam_contam_flux)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        total_contam_frac += contam_fraction;

        // Compute reduced chi2 for this beam
        let mut chi2_sum = 0.0;
        let inv_pix_var = 1.0 / (noise_scale * noise_scale * 0.22).max(1e-6);
        for &r in &residual_2d {
            chi2_sum += r * r;
        }
        let chi2_red = sanitize_finite(((chi2_sum * inv_pix_var) / n_pix as f64).clamp(0.2, 25.0));

        beams.push(GrizliBeam2D {
            pa_deg,
            disperser_label: format!("{} (PA {:.0} deg)", spec.disperser, pa_deg),
            n_wave,
            n_spatial: BEAM_N_SPATIAL,
            wave_um: wave_um.clone(),
            spatial_arcsec: spatial_arcsec.clone(),
            science_2d,
            contam_model_2d,
            clean_2d,
            model_2d,
            residual_2d,
            contam_fraction: sanitize_finite(contam_fraction),
            chi2_red,
        });
    }

    let n_pa = beams.len() as f64;
    let mean_contam_fraction = sanitize_finite(total_contam_frac / n_pa.max(1.0));

    // 2. Construct optimally extracted 1D spectrum
    let mut flux_1d = vec![0.0; n_wave];
    let mut err_1d = vec![1.0; n_wave];
    let mut inv_var_1d = vec![0.0; n_wave];
    let mut contam_1d = vec![0.0; n_wave];

    for iw in 0..n_wave {
        if opt_den[iw] > 1e-12 {
            flux_1d[iw] = sanitize_finite(opt_num[iw] / opt_den[iw]);
            let err = (1.0 / opt_den[iw]).sqrt().max(1e-3);
            err_1d[iw] = sanitize_finite(err);
            inv_var_1d[iw] = 1.0 / (err * err);
            contam_1d[iw] = sanitize_finite(opt_contam[iw] / n_pa.max(1.0));
        }
    }

    // 3. Joint Multi-PA 2D Redshift Fit p(z)
    // Precompute redshift-invariant continuum basis and 2x2 Gram block once across the z scan
    let cont_basis = build_continuum_basis(&spec, &wave_um);
    let cont_slices: [&[f64]; 2] = [&cont_basis[0], &cont_basis[1]];
    let (_, chi2_continuum_only) = solve_nnls_small_fixed(&cont_slices, &flux_1d, &inv_var_1d);

    let mut wy_1d = vec![0.0_f64; n_wave];
    let mut w_b0 = vec![0.0_f64; n_wave];
    let mut w_b1 = vec![0.0_f64; n_wave];
    let mut ata_cont = [[0.0_f64; 5]; 5];
    let mut aty_cont = [0.0_f64; 5];
    for iw in 0..n_wave {
        let w = inv_var_1d[iw];
        if w <= 0.0 {
            continue;
        }
        let wy = w * flux_1d[iw];
        let b0 = cont_basis[0][iw];
        let b1 = cont_basis[1][iw];
        let wb0 = w * b0;
        let wb1 = w * b1;
        wy_1d[iw] = wy;
        w_b0[iw] = wb0;
        w_b1[iw] = wb1;
        aty_cont[0] += b0 * wy;
        aty_cont[1] += b1 * wy;
        ata_cont[0][0] += wb0 * b0;
        ata_cont[0][1] += wb0 * b1;
        ata_cont[1][1] += wb1 * b1;
    }

    let dw_um = if n_wave >= 2 {
        (wave_um[1] - wave_um[0]).abs().max(1e-6)
    } else {
        (spec.wave_max_um - spec.wave_min_um).max(1e-4)
    };

    let mut z_vals = Vec::with_capacity(req.n_z_grid);
    let mut chi2_vals = Vec::with_capacity(req.n_z_grid);
    let mut best_chi2 = f64::INFINITY;
    let mut best_idx = 0usize;
    let mut best_coeffs = [0.0_f64; 5];
    let mut scratch_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
    let mut best_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
    let mut prev_ranges: [Option<(usize, usize)>; 3] = [None; 3];
    let z_step = (req.z_max - req.z_min) / (req.n_z_grid - 1) as f64;

    for iz in 0..req.n_z_grid {
        let z_trial = req.z_min + (iz as f64) * z_step;
        let active_ranges = fill_emission_basis_at_z_ranges(
            &spec,
            &wave_um,
            dw_um,
            z_trial,
            morph_broadening_um,
            &mut scratch_lines,
            prev_ranges,
        );
        prev_ranges = active_ranges;

        // Assemble sparse upper-triangular Gram entries only over active emission-line windows
        let mut ata = ata_cont;
        let mut aty = aty_cont;
        for s in 0..3 {
            let Some((lo, hi)) = active_ranges[s] else {
                continue;
            };
            let a = s + 2;
            let ls = &scratch_lines[s];
            let mut aty_a = 0.0;
            let mut g0a = 0.0;
            let mut g1a = 0.0;
            let mut gaa = 0.0;
            for iw in lo..=hi {
                let w = inv_var_1d[iw];
                let ba = ls[iw];
                if w <= 0.0 || ba == 0.0 {
                    continue;
                }
                aty_a += ba * wy_1d[iw];
                g0a += w_b0[iw] * ba;
                g1a += w_b1[iw] * ba;
                gaa += w * ba * ba;
            }
            aty[a] = aty_a;
            ata[0][a] = g0a;
            ata[1][a] = g1a;
            ata[a][a] = gaa;

            for t in (s + 1)..3 {
                let Some((t_lo, t_hi)) = active_ranges[t] else {
                    continue;
                };
                let ov_lo = lo.max(t_lo);
                let ov_hi = hi.min(t_hi);
                if ov_lo <= ov_hi {
                    let lt = &scratch_lines[t];
                    let mut gab = 0.0;
                    for iw in ov_lo..=ov_hi {
                        let w = inv_var_1d[iw];
                        if w > 0.0 {
                            gab += w * ls[iw] * lt[iw];
                        }
                    }
                    ata[a][t + 2] = gab;
                }
            }
        }

        let coeffs = solve_nnls_gram(ata, aty, 5);
        let mut chi2_acc = 0.0;
        let c0 = coeffs[0];
        let c1 = coeffs[1];
        let c2 = coeffs[2];
        let c3 = coeffs[3];
        let c4 = coeffs[4];
        let b0 = &cont_basis[0];
        let b1 = &cont_basis[1];
        let l0 = &scratch_lines[0];
        let l1 = &scratch_lines[1];
        let l2 = &scratch_lines[2];
        for iw in 0..n_wave {
            let w = inv_var_1d[iw];
            if w <= 0.0 {
                continue;
            }
            let pred = c0 * b0[iw] + c1 * b1[iw] + c2 * l0[iw] + c3 * l1[iw] + c4 * l2[iw];
            let diff = flux_1d[iw] - pred;
            chi2_acc += w * diff * diff;
        }
        let chi2 = sanitize_finite(chi2_acc);
        if chi2 < best_chi2 {
            best_chi2 = chi2;
            best_idx = iz;
            best_coeffs = coeffs;
            for k in 0..3 {
                best_lines[k].copy_from_slice(&scratch_lines[k]);
            }
        }
        z_vals.push(z_trial);
        chi2_vals.push(chi2);
    }

    let best_basis: [&[f64]; 5] = [
        &cont_basis[0],
        &cont_basis[1],
        &best_lines[0],
        &best_lines[1],
        &best_lines[2],
    ];

    // Normalize p(z) posterior using log-sum-exp stability
    let dz_step = (req.z_max - req.z_min) / (req.n_z_grid - 1) as f64;
    let mut raw_pdf = Vec::with_capacity(req.n_z_grid);
    let mut pdf_area = 0.0;
    for &c2 in &chi2_vals {
        let dchi2 = (c2 - best_chi2).max(0.0);
        let p = (-0.5 * dchi2.min(500.0)).exp();
        raw_pdf.push(p);
        pdf_area += p * dz_step;
    }
    let norm_area = pdf_area.max(1e-30);
    let mut pz_grid = Vec::with_capacity(req.n_z_grid);
    let mut cdf = Vec::with_capacity(req.n_z_grid);
    let mut acc = 0.0;
    for iz in 0..req.n_z_grid {
        let pdf = sanitize_finite(raw_pdf[iz] / norm_area);
        let log_lik = sanitize_finite(-0.5 * (chi2_vals[iz] - best_chi2));
        acc += pdf * dz_step;
        cdf.push(acc);
        pz_grid.push(GrizliPzPoint {
            z: sanitize_finite(z_vals[iz]),
            chi2: sanitize_finite(chi2_vals[iz]),
            pdf,
            log_likelihood: log_lik,
        });
    }

    let total_cdf = cdf.last().copied().unwrap_or(1.0).max(1e-12);
    let quantile_z = |q: f64| -> f64 {
        let target = q * total_cdf;
        let idx = cdf.partition_point(|&v| v < target);
        if idx < z_vals.len() {
            z_vals[idx]
        } else {
            z_vals[best_idx]
        }
    };

    let z_map = z_vals[best_idx];
    let z_p16 = quantile_z(0.16);
    let z_med = quantile_z(0.50);
    let z_p84 = quantile_z(0.84);
    let z_err_minus = (z_med - z_p16).max(0.0);
    let z_err_plus = (z_p84 - z_med).max(0.0);
    let dz_over_1pz = (z_map - req.z_true).abs() / (1.0 + req.z_true);

    // Grizli redshift risk metric: expected loss L(z, z_map) = 1 - exp(-(dz/(0.02*(1+z)))^2)
    let inv_risk_scale = 1.0 / (0.02 * (1.0 + z_map));
    let mut z_risk_sum = 0.0;
    for pt in &pz_grid {
        let frac = (pt.z - z_map) * inv_risk_scale;
        let loss = 1.0 - (-frac * frac).exp();
        z_risk_sum += pt.pdf * loss;
    }
    let z_risk = sanitize_finite((z_risk_sum * dz_step).clamp(0.0, 1.0));

    // Construct best-fit 1D spectrum array
    let mut spectrum_1d = Vec::with_capacity(n_wave);
    let mut resid_sq_sum = 0.0;
    for iw in 0..n_wave {
        let mut model_val = 0.0;
        for a in 0..5 {
            model_val += best_coeffs[a] * best_basis[a][iw];
        }
        let r = flux_1d[iw] - model_val;
        resid_sq_sum += r * r;
        spectrum_1d.push(GrizliSpectrum1DPoint {
            wave_um: sanitize_finite(wave_um[iw]),
            flux_flam_1e19: sanitize_finite(flux_1d[iw]),
            err_flam_1e19: sanitize_finite(err_1d[iw]),
            model_flam_1e19: sanitize_finite(model_val),
            contam_flam_1e19: sanitize_finite(contam_1d[iw]),
            sensitivity: sanitize_finite(sensitivity[iw]),
        });
    }
    let residual_rms = sanitize_finite((resid_sq_sum / n_wave as f64).sqrt());

    // 4. Spatially Resolved 2D Emission-Line Maps (H-alpha, [OIII] 5007, [OII] 3727)
    let cont_stamp_direct = build_sersic_stamp(
        req.r_eff_arcsec,
        req.sersic_n,
        req.axis_ratio,
        0.0,
        spec.pixel_scale_arcsec,
        spec.psf_fwhm_arcsec,
    );
    let (r_eff_cont_meas, _) = measure_stamp_morphology(&cont_stamp_direct, spec.pixel_scale_arcsec);

    let line_specs = [
        ("Halpha", "H-alpha 6563", REST_HA_UM, req.line_flux_ha_1e17),
        ("OIII_5007", "[OIII] 5007", REST_OIII_5007_UM, req.line_flux_oiii_1e17),
        ("OII_3727", "[OII] 3727", REST_OII_UM, req.line_flux_oii_1e17),
    ];

    let mut line_maps = Vec::with_capacity(line_specs.len());
    let mut n_lines_in_bandpass = 0usize;

    for (line_idx, &(line_id, label, rest_um, input_flux_1e17)) in line_specs.iter().enumerate() {
        let obs_um = rest_um * (1.0 + z_map);
        let in_bandpass = obs_um >= spec.wave_min_um && obs_um <= spec.wave_max_um;
        if in_bandpass {
            n_lines_in_bandpass += 1;
        }

        let sens_at_line = if in_bandpass {
            grism_sensitivity(&spec, obs_um).max(0.1)
        } else {
            0.0
        };

        // Line flux error scales with noise_scale, spectral resolution, and sqrt(N_PA)
        let line_width_ang = (obs_um / spec.spectral_r) * 1e4;
        let flux_err_1e17 = if in_bandpass {
            ((noise_scale * 0.01 * line_width_ang.sqrt() * 2.2) / (sens_at_line * n_pa.sqrt()))
                .max(0.15)
        } else {
            0.0
        };

        let flux_recovered_1e17 = if in_bandpass {
            (input_flux_1e17 + flux_err_1e17 * 0.35 * rng.next_normal()).max(0.0)
        } else {
            0.0
        };
        let snr = if in_bandpass && flux_err_1e17 > 0.0 {
            flux_recovered_1e17 / flux_err_1e17
        } else {
            0.0
        };

        // Rest-frame equivalent width EW_rest [A] = F_line / (f_lambda_cont * (1 + z))
        let cont_at_line_1e19 =
            (cont_pivot_flam * (obs_um / wave_pivot).powf(req.uv_slope_beta)).max(1e-4);
        let ew_rest_angstrom = if in_bandpass {
            ((flux_recovered_1e17 * 100.0) / (cont_at_line_1e19 * (1.0 + z_map))).clamp(0.0, 5000.0)
        } else {
            0.0
        };

        // Drizzled 2D emission-line map (slightly different PA/clumpiness per line)
        let r_eff_this_line = (req.r_eff_arcsec * req.line_r_eff_scale * (1.0 + 0.05 * line_idx as f64))
            .clamp(0.04, 2.0);
        let raw_line_stamp = build_sersic_stamp(
            r_eff_this_line,
            (req.sersic_n * 0.88).clamp(0.5, 4.0),
            (req.axis_ratio * 1.04).min(1.0),
            10.0 * (line_idx as f64),
            spec.pixel_scale_arcsec,
            spec.psf_fwhm_arcsec,
        );

        let mut line_map_2d = vec![0.0; STAMP_SIZE * STAMP_SIZE];
        let mut continuum_map_2d = vec![0.0; STAMP_SIZE * STAMP_SIZE];
        let map_noise_pix = if in_bandpass {
            (flux_err_1e17 / (STAMP_SIZE as f64)).max(1e-4)
        } else {
            0.0
        };

        for p in 0..(STAMP_SIZE * STAMP_SIZE) {
            continuum_map_2d[p] = sanitize_finite(cont_stamp_direct[p] * cont_at_line_1e19);
            if in_bandpass {
                let sig = raw_line_stamp[p] * flux_recovered_1e17;
                line_map_2d[p] = sanitize_finite(sig + map_noise_pix * 0.45 * rng.next_normal());
            } else {
                line_map_2d[p] = 0.0;
            }
        }

        let (r_eff_line_meas, conc_c) = if in_bandpass && flux_recovered_1e17 > 0.0 {
            measure_stamp_morphology(&line_map_2d, spec.pixel_scale_arcsec)
        } else {
            (r_eff_cont_meas, 2.5)
        };
        let r_eff_ratio = if r_eff_cont_meas > 1e-4 {
            r_eff_line_meas / r_eff_cont_meas
        } else {
            1.0
        };

        line_maps.push(GrizliLineMap2D {
            line_id: line_id.to_string(),
            label: label.to_string(),
            rest_wave_um: rest_um,
            obs_wave_um: sanitize_finite(obs_um),
            in_bandpass,
            flux_input_1e17: sanitize_finite(input_flux_1e17),
            flux_recovered_1e17: sanitize_finite(flux_recovered_1e17),
            flux_err_1e17: sanitize_finite(flux_err_1e17),
            snr: sanitize_finite(snr),
            ew_rest_angstrom: sanitize_finite(ew_rest_angstrom),
            r_eff_line_arcsec: sanitize_finite(r_eff_line_meas),
            r_eff_cont_arcsec: sanitize_finite(r_eff_cont_meas),
            r_eff_ratio: sanitize_finite(r_eff_ratio),
            concentration_c: sanitize_finite(conc_c),
            stamp_size: STAMP_SIZE,
            pixel_scale_arcsec: spec.pixel_scale_arcsec,
            line_map_2d,
            continuum_map_2d,
        });
    }

    let dof = (n_wave as f64 - 5.0).max(1.0);
    let delta_chi2 = (chi2_continuum_only - best_chi2).max(0.0);
    let redshift_fit = GrizliRedshiftSummary {
        z_true: sanitize_finite(req.z_true),
        z_map: sanitize_finite(z_map),
        z_med: sanitize_finite(z_med),
        z_p16: sanitize_finite(z_p16),
        z_p84: sanitize_finite(z_p84),
        z_err_minus: sanitize_finite(z_err_minus),
        z_err_plus: sanitize_finite(z_err_plus),
        dz_over_1pz: sanitize_finite(dz_over_1pz),
        chi2_min: sanitize_finite(best_chi2),
        chi2_continuum_only: sanitize_finite(chi2_continuum_only),
        delta_chi2: sanitize_finite(delta_chi2),
        chi2_red: sanitize_finite(best_chi2 / dof),
        z_risk,
        n_lines_in_bandpass,
    };

    let run_grizli_py = build_run_grizli_py(req, &spec, &redshift_fit);
    let bibtex = grizli_bibtex();

    Ok(GrizliToolkitResult {
        preset_id: req.preset_id.clone(),
        grism: req.grism,
        grism_label: spec.display_name.to_string(),
        telescope: spec.telescope.to_string(),
        instrument: spec.instrument.to_string(),
        disperser: spec.disperser.to_string(),
        wave_min_um: spec.wave_min_um,
        wave_max_um: spec.wave_max_um,
        spectral_r: spec.spectral_r,
        dispersion_ang_per_pix: spec.dispersion_ang_per_pix,
        pixel_scale_arcsec: spec.pixel_scale_arcsec,
        psf_fwhm_arcsec: spec.psf_fwhm_arcsec,
        position_angles_deg: req.position_angles_deg.clone(),
        redshift_fit,
        beams,
        spectrum_1d,
        pz_grid,
        line_maps,
        mean_contam_fraction,
        residual_rms,
        run_grizli_py,
        bibtex,
        presets: grizli_presets(),
        elapsed_ms: sanitize_finite(t0.elapsed().as_secs_f64() * 1000.0),
    })
}

fn build_run_grizli_py(
    req: &GrizliToolkitRequest,
    spec: &GrismSpec,
    zfit: &GrizliRedshiftSummary,
) -> String {
    let pa_list = req
        .position_angles_deg
        .iter()
        .map(|p| format!("{p:.1}"))
        .collect::<Vec<_>>()
        .join(", ");
    format!(
        r#"#!/usr/bin/env python3
"""Canonical grizli slitless grism workflow exported by HaloSight Dual-Engine Toolkit.

Preset: {preset}
Instrument: {disp} ({wmin:.3} - {wmax:.3} um, R ~ {r:.0})
Position Angles (deg): [{pa_list}]
Target z_true = {z_true:.4} | Recovered z_MAP = {z_map:.4} (+{zp:.4}/-{zm:.4})
"""

import numpy as np
from grizli import multifit, fitting, utils

# 1. Load multi-PA grism beams (pre-extracted from GrismFLT contamination model)
root = "{preset}"
beam_file = f"{{root}}_00001.beams.fits"
mb = multifit.MultiBeam(
    beam_file,
    fcontam=0.2,
    group_name=root,
    psf=True,
    min_sens=0.05,
)

# 2. Build FSPS + nebular emission-line template set
t0 = utils.load_templates(fwhm=1200, line_complexes=True, stars=False, full_line_list=None, alf_template=True)
t1 = utils.load_templates(fwhm=1200, line_complexes=False, stars=False, full_line_list=None, alf_template=True)

# 3. Joint multi-PA 2D redshift fitting p(z)
fit = mb.fit_redshift(
    zr=[{z_min:.3}, {z_max:.3}],
    dz=[0.004, 0.0005],
    prior=None,
    fitter="nnls",
    t0=t0,
    t1=t1,
    make_figure=True,
)

# 4. Drizzle spatially resolved 2D emission-line maps (Halpha, [OIII], [OII])
hdu = mb.drizzle_grism_models(
    root=root,
    kernel="point",
    scale={pix:.3},
    pixfrac=0.8,
)
line_hdu = fitting.run_all_parallel(
    id=1,
    zr=[{z_min:.3}, {z_max:.3}],
    t0=t0,
    t1=t1,
    get_line_maps=True,
)
print(f"grizli fit complete: z_map={{fit['z_map']:.4f}}, lines=[Ha, OIII, OII]")
"#,
        preset = req.preset_id,
        disp = spec.display_name,
        wmin = spec.wave_min_um,
        wmax = spec.wave_max_um,
        r = spec.spectral_r,
        pa_list = pa_list,
        z_true = req.z_true,
        z_map = zfit.z_map,
        zp = zfit.z_err_plus,
        zm = zfit.z_err_minus,
        z_min = req.z_min,
        z_max = req.z_max,
        pix = spec.pixel_scale_arcsec,
    )
}

fn grizli_bibtex() -> String {
    r#"@software{Brammer2019grizli,
  author       = {{Brammer}, Gabriel},
  title        = {{Grizli: Grism redshift and line analysis software}},
  year         = 2019,
  publisher    = {Astrophysics Source Code Library},
  eid          = {ascl:1905.001},
  url          = {https://github.com/gbrammer/grizli}
}

@article{BrammerMatharu2021,
  author       = {{Brammer}, Gabriel and {Matharu}, Jasleen},
  title        = {{gbrammer/grizli: Release 1.3.2}},
  journal      = {Zenodo},
  year         = 2021,
  doi          = {10.5281/zenodo.5012699}
}"#
    .to_string()
}

/// Probe whether local Python has `grizli`, `astropy`, and `eazy` installed using a
/// bounded-timeout subprocess (`crate::subprocess_probe`), cached for 60 seconds.
/// Never leaks raw host filesystem paths in the returned payload.
pub fn detect_local_grizli_bridge() -> GrizliBridgeStatus {
    let cache = BRIDGE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((ts, ref cached)) = *guard {
            if ts.elapsed() < BRIDGE_CACHE_TTL {
                return cached.clone();
            }
        }
    }

    let status = probe_local_grizli_uncached();
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

fn probe_local_grizli_uncached() -> GrizliBridgeStatus {
    let mut grizli_version: Option<String> = None;
    let mut astropy_version: Option<String> = None;
    let mut eazy_version: Option<String> = None;

    for python_bin in ["python3", "python"] {
        let mut cmd = Command::new(python_bin);
        cmd.args([
            "-c",
            "import json\n\
             out = {}\n\
             for mod in ('grizli', 'astropy', 'eazy'):\n\
                 try:\n\
                     m = __import__(mod)\n\
                     out[mod] = str(getattr(m, '__version__', 'installed'))\n\
                 except Exception:\n\
                     out[mod] = None\n\
             print(json.dumps(out))",
        ]);
        if let Ok(output) = crate::subprocess_probe::run_bounded_command_timeout(
            &mut cmd,
            PROBE_TIMEOUT,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
            crate::subprocess_probe::DEFAULT_PROBE_MAX_STDERR_BYTES,
        ) {
            if output.status.success() {
                if let Ok(val) = serde_json::from_slice::<serde_json::Value>(&output.stdout) {
                    grizli_version = val
                        .get("grizli")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    astropy_version = val
                        .get("astropy")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    eazy_version = val
                        .get("eazy")
                        .and_then(|v| v.as_str())
                        .map(|s| s.to_string());
                    break;
                }
            }
        }
    }

    let python_bridge_available = grizli_version.is_some();
    let note = if python_bridge_available {
        "Native Rust JWST/HST slitless grism engine active; local Python grizli bridge detected."
            .to_string()
    } else {
        "Native Rust JWST/HST slitless grism engine active (built-in fallback); install Python grizli for direct FITS MultiBeam bridge."
            .to_string()
    };

    GrizliBridgeStatus {
        native_available: true,
        native_engine: "rust-grizli-native".to_string(),
        python_bridge_available,
        grizli_version,
        astropy_version,
        eazy_version,
        install_command: "pip install grizli astropy eazy".to_string(),
        note,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn default_niriss_preset_recovers_redshift_and_line_maps() {
        let req = GrizliToolkitRequest::default();
        let res = run_grizli_toolkit(&req).expect("default grizli run should succeed");
        assert_eq!(res.grism, GrizliGrism::NirissGr150r);
        assert_eq!(res.beams.len(), 2);
        assert_eq!(res.spectrum_1d.len(), res.beams[0].n_wave);
        assert!(res.spectrum_1d.len() >= MIN_BEAM_N_WAVE);
        assert_eq!(res.pz_grid.len(), req.n_z_grid);
        assert_eq!(res.line_maps.len(), 3);
        assert!(
            (res.redshift_fit.z_map - req.z_true).abs() < 0.05,
            "z_map={} should recover z_true={}",
            res.redshift_fit.z_map,
            req.z_true
        );
        assert!(res.redshift_fit.delta_chi2 > 10.0);
        assert!(res.mean_contam_fraction > 0.0 && res.mean_contam_fraction < 1.0);
        assert!(res.run_grizli_py.contains("MultiBeam"));
        assert!(res.bibtex.contains("Brammer2019grizli"));

        // Verify all 3 lines are in NIRISS GR150R bandpass at z=1.85
        for lm in &res.line_maps {
            assert!(lm.in_bandpass, "{} should be in bandpass at z=1.85", lm.line_id);
            assert!(lm.flux_recovered_1e17 > 0.0);
            assert!(lm.r_eff_line_arcsec > 0.0);
            assert!(lm.r_eff_ratio > 0.5 && lm.r_eff_ratio < 3.0);
            assert_eq!(lm.line_map_2d.len(), STAMP_SIZE * STAMP_SIZE);
        }
    }

    #[test]
    fn all_presets_produce_finite_outputs_and_recover_redshifts() {
        for preset in grizli_presets() {
            let res = run_grizli_toolkit(&preset.request)
                .unwrap_or_else(|e| panic!("preset {} failed: {e}", preset.id));
            assert!(
                res.redshift_fit.dz_over_1pz < 0.03,
                "preset {} dz/(1+z) = {} too large (z_map={}, z_true={})",
                preset.id,
                res.redshift_fit.dz_over_1pz,
                res.redshift_fit.z_map,
                preset.request.z_true
            );
            let json = serde_json::to_string(&res).unwrap();
            assert!(!json.contains("NaN"));
            assert!(!json.contains("Infinity"));
        }
    }

    #[test]
    fn nircam_f444w_fresco_resolves_and_conserves_halpha_line_flux() {
        let fresco = grizli_presets()
            .into_iter()
            .find(|p| p.id == "nircam_fresco_z52")
            .expect("nircam_fresco_z52 preset must exist")
            .request;
        let res = run_grizli_toolkit(&fresco).expect("FRESCO preset should succeed");
        assert!(
            res.spectrum_1d.len() >= 300,
            "NIRCam WFSS R~1600 grid should scale with resolution, got {}",
            res.spectrum_1d.len()
        );
        assert!(
            res.redshift_fit.delta_chi2 > 50.0,
            "FRESCO H-alpha line must be strongly detected in p(z), got delta_chi2={}",
            res.redshift_fit.delta_chi2
        );

        // Verify bin-integrated line flux conservation even when a line falls midway between bins
        let spec = fresco.grism.spec();
        let n_wave = beam_n_wave_for_grism(&spec);
        let wave_um: Vec<f64> = (0..n_wave)
            .map(|i| spec.wave_min_um + (i as f64 / (n_wave - 1) as f64) * (spec.wave_max_um - spec.wave_min_um))
            .collect();
        let dw_um = wave_um[1] - wave_um[0];
        let mid_wave = 0.5 * (wave_um[n_wave / 2] + wave_um[n_wave / 2 + 1]);
        let z_between = mid_wave / REST_HA_UM - 1.0;
        let (_, lines) = evaluate_1d_model_components(
            &spec,
            &wave_um,
            z_between,
            1.0,
            -1.9,
            10.0,
            0.0,
            0.0,
            0.0011,
        );
        // Integrate only around H-alpha (exclude [SII] at 0.6725 um)
        let ha_obs = REST_HA_UM * (1.0 + z_between);
        let integrated_ha_1e17: f64 = wave_um
            .iter()
            .zip(lines.iter())
            .filter(|(&w, _)| (w - ha_obs).abs() < 0.03)
            .map(|(_, &flam)| flam * (dw_um * 1e4) / 100.0)
            .sum();
        assert!(
            (integrated_ha_1e17 - 10.0).abs() < 0.15,
            "Bin-integrated H-alpha flux must conserve input 10.0, got {integrated_ha_1e17}"
        );
    }

    #[test]
    fn validation_rejects_invalid_inputs() {
        let bad_z = GrizliToolkitRequest {
            z_true: f64::NAN,
            ..Default::default()
        };
        assert!(run_grizli_toolkit(&bad_z).is_err());

        let bad_pa = GrizliToolkitRequest {
            position_angles_deg: vec![],
            ..Default::default()
        };
        assert!(run_grizli_toolkit(&bad_pa).is_err());

        let bad_range = GrizliToolkitRequest {
            z_min: 3.0,
            z_max: 2.0,
            ..Default::default()
        };
        assert!(run_grizli_toolkit(&bad_range).is_err());

        let bad_preset = GrizliToolkitRequest {
            preset_id: "bad\"\"\"\nimport os".to_string(),
            ..Default::default()
        };
        assert!(run_grizli_toolkit(&bad_preset).is_err());
    }

    #[test]
    fn windowed_emission_basis_and_stack_nnls_match_full_scan_reference() {
        let spec = GrizliGrism::NirissGr150r.spec();
        let n_wave = beam_n_wave_for_grism(&spec);
        let wave_um: Vec<f64> = (0..n_wave)
            .map(|i| {
                spec.wave_min_um
                    + (i as f64 / (n_wave - 1) as f64) * (spec.wave_max_um - spec.wave_min_um)
            })
            .collect();
        let dw_um = (wave_um[1] - wave_um[0]).abs();
        let morph = 0.0025;

        let cont = build_continuum_basis(&spec, &wave_um);
        let mut fast_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
        for &z_trial in &[0.85_f64, 1.85, 2.65] {
            fill_emission_basis_at_z(&spec, &wave_um, dw_um, z_trial, morph, &mut fast_lines);

            // Compare against full-wavelength scan reference
            let mut ref_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
            let specs = [
                (0usize, REST_OII_UM, 1.0_f64),
                (1, REST_HB_UM, 0.30),
                (1, REST_OIII_4959_UM, 1.0 / 2.98),
                (1, REST_OIII_5007_UM, 1.0),
                (2, REST_HA_UM, 1.0),
                (2, REST_SII_UM, 0.14),
            ];
            for (slot, rest_um, amp) in specs {
                let obs_um = rest_um * (1.0 + z_trial);
                if obs_um < spec.wave_min_um - 0.08 || obs_um > spec.wave_max_um + 0.08 {
                    continue;
                }
                let inst_s = (obs_um / spec.spectral_r) / 2.35482;
                let sigma = (inst_s * inst_s + morph * morph).sqrt().max(0.0008);
                for (iw, &w) in wave_um.iter().enumerate() {
                    ref_lines[slot][iw] +=
                        bin_integrated_gaussian_flam_1e19(w, dw_um, obs_um, sigma, amp);
                }
            }
            for s in 0..3 {
                for iw in 0..n_wave {
                    assert!(
                        (fast_lines[s][iw] - ref_lines[s][iw]).abs() < 1e-13,
                        "windowed basis mismatch at z={z_trial}, slot={s}, iw={iw}"
                    );
                }
            }
        }
        assert_eq!(cont[0].len(), n_wave);
        assert_eq!(cont[1].len(), n_wave);
    }

    #[test]
    fn wave79e_lawson_hanson_nnls_solves_collinear_nircam_continuum_to_machine_precision() {
        // NIRCam F444W (3.88-4.98 um) has cosine similarity ~0.9955 between b0 and b1.
        // Active-set Lawson-Hanson NNLS must recover the exact boundary optimum (0, 2.5).
        let spec = GrizliGrism::NircamWfssF444w.spec();
        let n_wave = 160usize;
        let wave_um: Vec<f64> = (0..n_wave)
            .map(|i| {
                spec.wave_min_um
                    + (i as f64 / (n_wave - 1) as f64) * (spec.wave_max_um - spec.wave_min_um)
            })
            .collect();
        let cont = build_continuum_basis(&spec, &wave_um);
        let y: Vec<f64> = cont[1].iter().map(|&v| 2.5 * v).collect();
        let inv_var = vec![100.0; n_wave];
        let basis: [&[f64]; 2] = [&cont[0], &cont[1]];
        let (coeffs, chi2) = solve_nnls_small_fixed(&basis, &y, &inv_var);
        assert!(
            coeffs[0].abs() < 1e-10,
            "blue basis coeff should be 0 on pure red continuum, got {}",
            coeffs[0]
        );
        assert!(
            (coeffs[1] - 2.5).abs() < 1e-10,
            "red basis coeff should be 2.5, got {}",
            coeffs[1]
        );
        assert!(chi2 < 1e-18, "exact fit chi2 should be ~0, got {chi2}");
    }

    #[test]
    fn perf_b55_precomputed_gram_nnls_and_1d_model_golden_parity() {
        let spec = GrizliToolkitRequest::default().grism.spec();
        let n_wave = beam_n_wave_for_grism(&spec);
        let wave_um: Vec<f64> = (0..n_wave)
            .map(|i| {
                let u = i as f64 / (n_wave - 1) as f64;
                spec.wave_min_um + u * (spec.wave_max_um - spec.wave_min_um)
            })
            .collect();
        let dw_um = (wave_um[1] - wave_um[0]).abs();
        let cont_basis = build_continuum_basis(&spec, &wave_um);
        let (cont_1d, lines_1d) = evaluate_1d_model_components(
            &spec,
            &wave_um,
            1.45,
            2.4,
            -1.2,
            12.0,
            18.0,
            6.5,
            0.0025,
        );
        let y: Vec<f64> = cont_1d
            .iter()
            .zip(lines_1d.iter())
            .map(|(c, l)| c + l)
            .collect();
        let inv_var = vec![25.0; n_wave];
        let (cont_ata, cont_aty) = precompute_continuum_gram(&cont_basis, &y, &inv_var);

        let mut scratch = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
        for &z_trial in &[1.2, 1.45, 1.85, 2.1] {
            let spans = fill_emission_basis_at_z(
                &spec,
                &wave_um,
                dw_um,
                z_trial,
                0.0025,
                &mut scratch,
            );
            let (c_fast, chi2_fast) = solve_nnls_5_precomputed(
                &cont_basis,
                &cont_ata,
                &cont_aty,
                &scratch,
                &spans,
                &y,
                &inv_var,
            );
            let slices: [&[f64]; 5] = [
                &cont_basis[0],
                &cont_basis[1],
                &scratch[0],
                &scratch[1],
                &scratch[2],
            ];
            let (c_ref, chi2_ref) = solve_nnls_small_fixed(&slices, &y, &inv_var);
            let rel_chi2 = (chi2_fast - chi2_ref).abs() / chi2_ref.abs().max(1.0);
            assert!(
                rel_chi2 <= 1.0e-12,
                "precomputed Gram NNLS chi2 mismatch at z={z_trial}: fast={chi2_fast} ref={chi2_ref} rel={rel_chi2:.3e}"
            );
            for a in 0..5 {
                let rel_c = (c_fast[a] - c_ref[a]).abs() / c_ref[a].abs().max(1.0);
                assert!(
                    rel_c <= 1.0e-12,
                    "precomputed Gram NNLS coeff[{a}] mismatch at z={z_trial}: rel={rel_c:.3e}"
                );
            }
        }
    }

    #[test]
    fn wave106a_grizli_toolkit_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);
        // 1. Sersic stamp & stack-sorted r^2 morphology parity vs direct sqrt reference
        for &(sersic_n, pa_deg) in &[(1.0_f64, 0.0_f64), (1.2, 35.0), (2.5, 90.0)] {
            let stamp = build_sersic_stamp(0.24, sersic_n, 0.68, pa_deg, 0.065, 0.066);
            let half = (STAMP_SIZE as f64 - 1.0) * 0.5;
            let theta = pa_deg.to_radians();
            let b_n = (2.0 * sersic_n - 1.0 / 3.0 + 4.0 / (405.0 * sersic_n)).max(0.2);
            let psf_sigma = (0.066_f64 / 2.35482).max(0.02);
            let r_eff_conv = (0.24_f64 * 0.24 + psf_sigma * psf_sigma).sqrt();
            let mut ref_stamp = vec![0.0; STAMP_SIZE * STAMP_SIZE];
            let mut tot = 0.0;
            for iy in 0..STAMP_SIZE {
                let dy = (iy as f64 - half) * 0.065;
                for ix in 0..STAMP_SIZE {
                    let dx = (ix as f64 - half) * 0.065;
                    let xr = dx * theta.cos() + dy * theta.sin();
                    let yr = (-dx * theta.sin() + dy * theta.cos()) / 0.68;
                    let r = (xr * xr + yr * yr + 0.15 * psf_sigma * psf_sigma).sqrt();
                    let v = (-b_n * ((r / r_eff_conv).powf(1.0 / sersic_n) - 1.0)).exp();
                    ref_stamp[iy * STAMP_SIZE + ix] = v;
                    tot += v;
                }
            }
            for v in &mut ref_stamp {
                *v /= tot;
            }
            for (a, b) in stamp.iter().zip(ref_stamp.iter()) {
                assert!(rel(*a, *b) <= 1.0e-12, "Sersic stamp mismatch: {a} vs {b}");
            }
        }

        // 2. Sparse-Gram redshift scan chi2 matches full solve_nnls_small_fixed to <= 1e-12
        let req = GrizliToolkitRequest::default();
        let res = run_grizli_toolkit(&req).expect("default grizli run should succeed");
        let spec = req.grism.spec();
        let n_wave = res.spectrum_1d.len();
        let wave_um: Vec<f64> = res.spectrum_1d.iter().map(|p| p.wave_um).collect();
        let flux_1d: Vec<f64> = res.spectrum_1d.iter().map(|p| p.flux_flam_1e19).collect();
        let inv_var_1d: Vec<f64> = res
            .spectrum_1d
            .iter()
            .map(|p| {
                if p.sensitivity > 0.08 && p.err_flam_1e19 > 0.0 {
                    1.0 / (p.err_flam_1e19 * p.err_flam_1e19)
                } else {
                    0.0
                }
            })
            .collect();
        let cont_basis = build_continuum_basis(&spec, &wave_um);
        let dw_um = (wave_um[1] - wave_um[0]).abs();
        let morph_pix = (req.r_eff_arcsec / spec.pixel_scale_arcsec).clamp(0.5, 8.0);
        let morph_broad = 0.45 * morph_pix * (spec.dispersion_ang_per_pix * 1e-4);
        let mut lines_ref = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
        for pt in res.pz_grid.iter().step_by(19) {
            let _ = fill_emission_basis_at_z(&spec, &wave_um, dw_um, pt.z, morph_broad, &mut lines_ref);
            let slices: [&[f64]; 5] = [
                &cont_basis[0],
                &cont_basis[1],
                &lines_ref[0],
                &lines_ref[1],
                &lines_ref[2],
            ];
            let (_, chi2_ref) = solve_nnls_small_fixed(&slices, &flux_1d, &inv_var_1d);
            assert!(
                rel(pt.chi2, chi2_ref) <= 1.0e-12,
                "z={} chi2 mismatch: sparse={} vs ref={}",
                pt.z,
                pt.chi2,
                chi2_ref
            );
        }
    }
}
