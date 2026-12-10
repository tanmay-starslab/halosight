//! grizli toolkit: a synthetic slitless-grism forward model with a grizli script export
//! (gbrammer/grizli; Brammer 2019; Brammer & Matharu 2021; Matharu et al. 2023).
//!
//! The run path is NOT upstream grizli. It is a self-contained Rust forward model that
//! builds synthetic multi-PA 2D beams, extracts a 1D spectrum, scans a template
//! `chi^2(z)` and measures line fluxes from the fitted template coefficients. The exported
//! `run_grizli.py` targets the grizli 1.14.3 API for running the real code on real
//! `*.beams.fits` files. The status probe only reports whether Python grizli is installed.
//!
//! - **Dispersers**: JWST NIRISS `GR150R`/`GR150C`, NIRCam LW WFSS `F356W`/`F444W`,
//!   HST WFC3/IR `G102`/`G141`.
//! - **Beams**: Sérsic + PSF continuum and line morphologies rotated into each PA, dispersed
//!   through tabulated GRISMCONF +1st-order sensitivity curves (`npirzkal/GRISM_WFC3`,
//!   `GRISM_NIRISS`, `GRISM_NIRCAM`), plus a neighbour contamination trace that is
//!   subtracted with its exact model.
//! - **Redshift fit**: NNLS template fit on a coarse grid plus zoom passes around the
//!   `chi^2` minimum; `p(z)` quantiles from the trapezoid CDF; grizli's Tanaka et al. (2018)
//!   risk (`fitting._loss`, gamma = 0.15).
//! - **Lines**: fluxes and errors are the template coefficients at `z_MAP` and the square
//!   root of the diagonal of the inverse normal matrix. Line maps show the forward-model
//!   input morphology; they are not drizzled from the beams.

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
/// Zoom refinement factor per pass and maximum number of zoom passes for `chi^2(z)`.
const ZOOM_FACTOR: usize = 20;
const MAX_ZOOM_PASSES: usize = 3;
/// Loss width of grizli `fitting._loss(dz, gamma=0.15)` (Tanaka et al. 2018, arXiv:1704.05988).
const RISK_GAMMA: f64 = 0.15;
const BRIDGE_CACHE_TTL: Duration = Duration::from_secs(60);
/// Effective 1D dispersion-axis Gaussian sigma per unit half-light radius `R_e` in pixels.
/// A circular Gaussian has `sigma / R_e = 1 / sqrt(2 ln 2) = 0.8493` and a face-on exponential
/// disk (`n = 1`) has 1D projected `FWHM / 2.35482 / R_e = 0.6361`; averaging over galaxy
/// inclination/axis ratio (`b/a ~ 0.68`) and PA yields an effective dispersion-axis width of
/// `0.45 * R_e` (see also van Dokkum et al. 2011; Brammer et al. 2012, ApJS 200, 13, §3.2).
const MORPH_BROADENING_SIGMA_PER_RE: f64 = 0.45;
/// 2D-to-1D Horne variance normalization factor: for a compact spatial profile (`sum_y p_y = 1`,
/// FWHM ~ 3 px), `sum_y p_y^2 ~ 0.22`, so setting `pix_var_base = (noise_scale)^2 * 0.22` makes
/// the 1D optimally extracted continuum noise at peak sensitivity (`sens = 1`) equal to
/// `base_noise_flam_1e19 * sqrt(3600 / exposure_s)` per single PA.
const PIXEL_VAR_PROFILE_NORM: f64 = 0.22;

// Tabulated normalized +1st-order sensitivity curves sampled directly from the official STScI /
// GRISMCONF FITS calibration files used by grizli:
// - HST WFC3/IR G102 & G141: `npirzkal/GRISM_WFC3` commit `5b2801e8`,
//   `IR/WFC3.IR.G102.1st.sens.2.fits` (peak 1.034e16 e-/s / [erg/s/cm^2/A]) and
//   `IR/WFC3.IR.G141.1st.sens.2.fits` (peak 1.650e16), Kuntschner et al. (2011, WFC3 ISR 2011-05).
// - JWST NIRCam LW WFSS F356W & F444W: `npirzkal/GRISM_NIRCAM` commit `f893ff0e`,
//   `V13/NIRCam.F356W.R.A.1st.sensitivity.fits` (peak 1.227e17) and
//   `V13/NIRCam.F444W.R.A.1st.sensitivity.fits` (peak 1.336e17), Greene et al. (2017, JATIS 3,
//   035001) & Sun et al. (2023, ApJ 953, 53).
// - JWST NIRISS GR150R/C: `npirzkal/GRISM_NIRISS` commit `3f3b1325`, composite upper envelope of
//   `V3/NIRISS.GR150R.{F090W,F115W,F150W,F200W}.p1.etc.sens.fits` (peak 9.407e16; GR150C shares
//   the identical V3 ETC sensitivity table), Willott et al. (2022, PASP 134, 025002).
const SENS_WFC3_G102: &[(f64, f64)] = &[
    (0.8000, 0.1628),
    (0.8125, 0.2024),
    (0.8250, 0.2497),
    (0.8375, 0.3043),
    (0.8500, 0.3531),
    (0.8625, 0.3764),
    (0.8750, 0.4325),
    (0.8875, 0.4813),
    (0.9000, 0.5273),
    (0.9125, 0.5628),
    (0.9250, 0.6167),
    (0.9375, 0.6493),
    (0.9500, 0.6919),
    (0.9625, 0.7305),
    (0.9750, 0.7630),
    (0.9875, 0.7864),
    (1.0000, 0.8205),
    (1.0125, 0.8421),
    (1.0250, 0.8760),
    (1.0375, 0.9116),
    (1.0500, 0.9246),
    (1.0625, 0.9338),
    (1.0750, 0.9639),
    (1.0875, 0.9800),
    (1.1000, 0.9900),
    (1.1125, 0.9969),
    (1.1250, 0.9984),
    (1.1375, 0.9448),
    (1.1500, 0.3514),
];

const SENS_WFC3_G141: &[(f64, f64)] = &[
    (1.0750, 0.0969),
    (1.0973, 0.2960),
    (1.1196, 0.4701),
    (1.1420, 0.5199),
    (1.1643, 0.5492),
    (1.1866, 0.6100),
    (1.2089, 0.6538),
    (1.2312, 0.6920),
    (1.2536, 0.7226),
    (1.2759, 0.7532),
    (1.2982, 0.7900),
    (1.3205, 0.8310),
    (1.3429, 0.8605),
    (1.3652, 0.8822),
    (1.3875, 0.8827),
    (1.4098, 0.9151),
    (1.4321, 0.9430),
    (1.4545, 0.9543),
    (1.4768, 0.9529),
    (1.4991, 0.9765),
    (1.5214, 0.9883),
    (1.5437, 0.9889),
    (1.5661, 0.9854),
    (1.5884, 0.9992),
    (1.6107, 0.9909),
    (1.6330, 0.9638),
    (1.6554, 0.9277),
    (1.6777, 0.5020),
    (1.7000, 0.1578),
];

const SENS_NIRCAM_F356W: &[(f64, f64)] = &[
    (3.1350, 0.2314),
    (3.1652, 0.4993),
    (3.1954, 0.5834),
    (3.2255, 0.6048),
    (3.2557, 0.6319),
    (3.2859, 0.6630),
    (3.3161, 0.6900),
    (3.3462, 0.7175),
    (3.3764, 0.7428),
    (3.4066, 0.7703),
    (3.4368, 0.7989),
    (3.4670, 0.8155),
    (3.4971, 0.8297),
    (3.5273, 0.8415),
    (3.5575, 0.8597),
    (3.5877, 0.8811),
    (3.6179, 0.9072),
    (3.6480, 0.9199),
    (3.6782, 0.9407),
    (3.7084, 0.9567),
    (3.7386, 0.9689),
    (3.7687, 0.9750),
    (3.7989, 0.9799),
    (3.8291, 0.9922),
    (3.8593, 0.9999),
    (3.8895, 0.9798),
    (3.9196, 0.8960),
    (3.9498, 0.6525),
    (3.9800, 0.2924),
];

const SENS_NIRCAM_F444W: &[(f64, f64)] = &[
    (3.8800, 0.3023),
    (3.9193, 0.7631),
    (3.9586, 0.9144),
    (3.9979, 0.9457),
    (4.0371, 0.9684),
    (4.0764, 0.9695),
    (4.1157, 0.9796),
    (4.1550, 0.9833),
    (4.1943, 0.9792),
    (4.2336, 0.9762),
    (4.2729, 0.9915),
    (4.3121, 1.0000),
    (4.3514, 0.9939),
    (4.3907, 0.9777),
    (4.4300, 0.9739),
    (4.4693, 0.9656),
    (4.5086, 0.9616),
    (4.5479, 0.9664),
    (4.5871, 0.9694),
    (4.6264, 0.9451),
    (4.6657, 0.9380),
    (4.7050, 0.9364),
    (4.7443, 0.9217),
    (4.7836, 0.8918),
    (4.8229, 0.8945),
    (4.8621, 0.8946),
    (4.9014, 0.8565),
    (4.9407, 0.8033),
    (4.9800, 0.6445),
];

#[allow(clippy::approx_constant)]
const SENS_NIRISS_GR150: &[(f64, f64)] = &[
    (0.8000, 0.0784),
    (0.8250, 0.1237),
    (0.8500, 0.1676),
    (0.8750, 0.2130),
    (0.9000, 0.2522),
    (0.9250, 0.3207),
    (0.9500, 0.3854),
    (0.9750, 0.4585),
    (0.9950, 0.5142),
    (1.0100, 0.1955),
    (1.0300, 0.4843),
    (1.0600, 0.6009),
    (1.1000, 0.6604),
    (1.1500, 0.7904),
    (1.2000, 0.8828),
    (1.2500, 0.9739),
    (1.2750, 0.9545),
    (1.2900, 0.1622),
    (1.3000, 0.0380),
    (1.3100, 0.0314),
    (1.3200, 0.1089),
    (1.3350, 0.7853),
    (1.3600, 0.9703),
    (1.4000, 0.9405),
    (1.4500, 0.9527),
    (1.5000, 0.9397),
    (1.5500, 0.9086),
    (1.6000, 0.9329),
    (1.6500, 0.9072),
    (1.6750, 0.2429),
    (1.6900, 0.0302),
    (1.7050, 0.0026),
    (1.7250, 0.0189),
    (1.7450, 0.2243),
    (1.7650, 0.8476),
    (1.8000, 0.8967),
    (1.8500, 0.9144),
    (1.9000, 0.9165),
    (1.9500, 0.9099),
    (2.0000, 0.8737),
    (2.0500, 0.8568),
    (2.1000, 0.9489),
    (2.1500, 0.9915),
    (2.1900, 0.9563),
    (2.2200, 0.7631),
];

// Vacuum rest wavelengths (um) and fixed line ratios, taken from grizli 1.14.3
// `utils.get_line_wavelengths` (entries "OII", "OIII", "Ha", "Hb", "Balmer 10kK").
const REST_OII_3727_UM: f64 = 0.3727092;
const REST_OII_3730_UM: f64 = 0.3729875;
const REST_HB_UM: f64 = 0.4862738;
const REST_OIII_4959_UM: f64 = 0.4960295;
const REST_OIII_5007_UM: f64 = 0.5008240;
const REST_HA_UM: f64 = 0.6564697;
/// [OIII] 5007/4959 intensity ratio: grizli `line_ratios["OIII"] = [2.98, 1]`.
const OIII_5007_OVER_4959: f64 = 2.98;
/// Case B H-alpha/H-beta at 10^4 K: grizli `line_ratios["Balmer 10kK"][0] = 2.86`
/// (grizli cites Groves et al. 2011, Table 1, and Osterbrock for this series).
const CASE_B_HA_OVER_HB: f64 = 2.86;
/// Line list shared by the data model and the fit templates, so both use identical ratios.
/// Entry: (template slot, rest um, flux relative to the slot reference).
/// Slots: 0 = [OII] 3727,3730 doublet total (1:1, grizli "OII"), 1 = [OIII] 5007, 2 = H-alpha.
const LINE_TEMPLATE: [(usize, f64, f64); 6] = [
    (0, REST_OII_3727_UM, 0.5),
    (0, REST_OII_3730_UM, 0.5),
    (1, REST_OIII_5007_UM, 1.0),
    (1, REST_OIII_4959_UM, 1.0 / OIII_5007_OVER_4959),
    (2, REST_HA_UM, 1.0),
    (2, REST_HB_UM, 1.0 / CASE_B_HA_OVER_HB),
];
/// Blind-search line detection threshold for `n_lines_detected` and the UI empty state.
/// The z scan picks the most line-like noise, so S/N >= 3 fires in about 1 in 6 zero-line
/// runs; none of the 300 zero-line runs in `zero_line_inputs_never_reach_detection_threshold`
/// reach 5.
const LINE_DETECTION_SNR: f64 = 5.0;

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
    /// 1-sigma extracted continuum flux-density noise (`1e-19 erg s^-1 cm^-2 A^-1`) per
    /// wavelength bin at peak sensitivity for a single PA in 3600 s, anchored to published
    /// STScI ETC / survey sensitivity benchmarks:
    /// - NIRISS GR150R/C: Willott et al. (2022, PASP 134, 025002, Fig. 4–5) & JDox NIRISS WFSS
    /// - NIRCam WFSS F356W/F444W: Greene et al. (2017, JATIS 3, 035001) & Oesch et al. (2023,
    ///   MNRAS 525, 2864 [FRESCO]) / Kashino et al. (2023, ApJ 950, 66 [EIGER])
    /// - HST WFC3/IR G102/G141: Kuntschner et al. (2011, WFC3 ISR 2011-05), WFC3 Instrument
    ///   Handbook Ch. 8 Table 8.1, & Brammer et al. (2012, ApJS 200, 13 [3D-HST])
    base_noise_flam_1e19: f64,
    pa_dispersion_offset_deg: f64,
    sensitivity_table: &'static [(f64, f64)],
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
                sensitivity_table: SENS_NIRISS_GR150,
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
                sensitivity_table: SENS_NIRISS_GR150,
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
                sensitivity_table: SENS_NIRCAM_F356W,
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
                sensitivity_table: SENS_NIRCAM_F444W,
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
                sensitivity_table: SENS_WFC3_G102,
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
                sensitivity_table: SENS_WFC3_G141,
            },
        }
    }
}

/// Input request for `POST /api/toolkits/grizli/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
#[serde(default, deny_unknown_fields)]
pub struct GrizliToolkitRequest {
    pub preset_id: String,
    pub grism: GrizliGrism,
    /// Optional path-confined `*.beams.fits` file to run with upstream Python `grizli`
    /// (`multifit.MultiBeam` + `fit_redshift`). When absent, runs the synthetic forward model.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub beams_fits_path: Option<String>,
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
            beams_fits_path: None,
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
    /// Row-major (`n_spatial * n_wave`) best-fit 2D model: the 1D template fit at `z_MAP`
    /// times the sensitivity and the continuum spatial profile used for extraction.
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
    /// Redshift that minimises the grizli risk `R(z) = int p(z') L((z - z')/(1 + z')) dz'`.
    pub z_risk: f64,
    /// `R(z_risk)`, grizli's `min_risk`.
    pub min_risk: f64,
    pub n_lines_in_bandpass: usize,
    /// Lines in the bandpass with measured S/N >= `LINE_DETECTION_SNR` (5).
    pub n_lines_detected: usize,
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
    /// Template coefficient at `z_MAP` (NNLS). Measured on the continuum-profile optimal
    /// extraction, so line emission more extended than the continuum is underestimated.
    pub flux_recovered_1e17: f64,
    /// Horne optimal-extraction morphological profile overlap factor
    /// `eta = (sum_y p_cont p_line) / (sum_y p_cont^2)` averaged over PAs (`1.0` when line and
    /// continuum morphologies match).
    #[serde(default = "default_one")]
    pub morph_aperture_factor: f64,
    /// Aperture-corrected line flux (`flux_recovered_1e17 / morph_aperture_factor`), removing
    /// the continuum-weighted extraction bias for extended emission (`line_r_eff_scale != 1`).
    #[serde(default)]
    pub flux_aperture_corrected_1e17: f64,
    /// `sqrt` of the diagonal of `(A^T W A)^-1` at `z_MAP`.
    pub flux_err_1e17: f64,
    pub snr: f64,
    pub ew_rest_angstrom: f64,
    pub r_eff_line_arcsec: f64,
    pub r_eff_cont_arcsec: f64,
    pub r_eff_ratio: f64,
    pub concentration_c: f64,
    pub stamp_size: usize,
    pub pixel_scale_arcsec: f64,
    /// Row-major (`stamp_size * stamp_size`) forward-model input line morphology scaled by
    /// the input flux. Not drizzled from the beams.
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

fn default_one() -> f64 {
    1.0
}

fn default_engine_mode() -> String {
    "synthetic_forward_model".to_string()
}

/// Full response payload for `POST /api/toolkits/grizli/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GrizliToolkitResult {
    /// Execution provenance: `"upstream"` when run via Python `grizli` on a `*.beams.fits`
    /// file, or `"synthetic_forward_model"` for the native Rust forward model.
    #[serde(default = "default_engine_mode")]
    pub engine_mode: String,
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

/// Round a finite value to 4 decimal places (zeroing sub-`1e-5` dust) for compact 2D beam
/// JSON payloads while preserving visual and residual fidelity. Dividing by an exact integer
/// (`10_000.0`) avoids binary-reciprocal rounding tails in JSON serialization.
#[inline]
fn round_beam_val(v: f64) -> f64 {
    if !v.is_finite() || v.abs() < 1.0e-5 {
        return 0.0;
    }
    (v * 10_000.0).round() / 10_000.0
}

/// Abramowitz & Stegun (1964, *Handbook of Mathematical Functions*, National Bureau of
/// Standards AMS 55, Eq. 7.1.26) rational approximation to `erf(x)` (max |error| <= 1.5e-7).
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
                beams_fits_path: None,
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
                beams_fits_path: None,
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
                beams_fits_path: None,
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
    if req.z_true < req.z_min || req.z_true > req.z_max {
        return Err("z_true must lie inside the scan range [z_min, z_max]".to_string());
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

/// Piecewise-linear interpolation of the published STScI / GRISMCONF +1st-order sensitivity
/// curve (normalized to peak 1.0 within each disperser's nominal bandpass).
fn grism_sensitivity(spec: &GrismSpec, wave_um: f64) -> f64 {
    let table = spec.sensitivity_table;
    if table.is_empty() || wave_um < spec.wave_min_um || wave_um > spec.wave_max_um {
        return 0.0;
    }
    if wave_um <= table[0].0 {
        return table[0].1;
    }
    let last = table.len() - 1;
    if wave_um >= table[last].0 {
        return table[last].1;
    }
    let idx = table.partition_point(|&(w, _)| w < wave_um);
    let (w0, s0) = table[idx - 1];
    let (w1, s1) = table[idx];
    let t = if w1 > w0 { (wave_um - w0) / (w1 - w0) } else { 0.0 };
    (s0 + t * (s1 - s0)).clamp(0.0, 1.0)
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

/// Ciotti & Bertin (1999, A&A 352, 447, Eq. 18) asymptotic expansion for the Sérsic
/// half-light normalization constant `b_n` solving `gamma(2n, b_n) = Gamma(2n) / 2`
/// (relative error < 1% for `n >= 0.5`, < 0.11% for `n >= 1.0`).
fn sersic_b_n(sersic_n: f64) -> f64 {
    (2.0 * sersic_n - 1.0 / 3.0 + 4.0 / (405.0 * sersic_n)).max(0.2)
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
    let b_n = sersic_b_n(sersic_n);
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

    let slot_flux = [flux_oii_1e17, flux_oiii_1e17, flux_ha_1e17];
    let line_defs = LINE_TEMPLATE.map(|(slot, rest_um, rel)| (rest_um, rel * slot_flux[slot]));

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

/// The 2 redshift-independent continuum basis vectors at continuum slope `beta`.
fn build_continuum_basis(spec: &GrismSpec, wave_um: &[f64], beta: f64) -> [Vec<f64>; 2] {
    let n_wave = wave_um.len();
    let mut b0 = Vec::with_capacity(n_wave);
    let mut b1 = Vec::with_capacity(n_wave);
    for &w in wave_um {
        let [v0, v1] = continuum_basis_at(spec, beta, w);
        b0.push(v0);
        b1.push(v1);
    }
    [b0, b1]
}

/// Continuum basis at one wavelength: the power law `r^beta` (`r = lambda / pivot`) split
/// into two non-negative pieces, `r^beta (1 - t)` and `r^beta t`, with `t` running linearly
/// in `ln lambda` from 0 at the blue edge to 1 at the red edge. Equal coefficients give the
/// pure power law; unequal ones add a first-order slope correction of either sign.
fn continuum_basis_at(spec: &GrismSpec, beta: f64, wave_um: f64) -> [f64; 2] {
    let pivot = 0.5 * (spec.wave_min_um + spec.wave_max_um);
    let r = wave_um / pivot;
    let p = r.powf(beta);
    let t = (wave_um / spec.wave_min_um).ln() / (spec.wave_max_um / spec.wave_min_um).ln();
    [p * (1.0 - t), p * t]
}

/// Weighted `chi^2` of the best-amplitude power law `A r^beta` (amplitude solved linearly).
fn power_law_chi2(spec: &GrismSpec, wave_um: &[f64], flux: &[f64], w: &[f64], beta: f64) -> (f64, f64) {
    let pivot = 0.5 * (spec.wave_min_um + spec.wave_max_um);
    let (mut syy, mut syb, mut sbb) = (0.0, 0.0, 0.0);
    for i in 0..wave_um.len() {
        if w[i] <= 0.0 {
            continue;
        }
        let b = (wave_um[i] / pivot).powf(beta);
        syy += w[i] * flux[i] * flux[i];
        syb += w[i] * flux[i] * b;
        sbb += w[i] * b * b;
    }
    if sbb <= 0.0 {
        return (syy, 0.0);
    }
    (syy - syb * syb / sbb, syb / sbb)
}

/// Continuum slope of the extracted 1D spectrum: golden-section search for the power law
/// `A r^beta` with beta in [-5, 4], repeated with pixels more than 3 sigma above the model
/// (emission lines) masked until the mask stops changing.
fn fit_continuum_slope(spec: &GrismSpec, wave_um: &[f64], flux: &[f64], inv_var: &[f64]) -> f64 {
    let pivot = 0.5 * (spec.wave_min_um + spec.wave_max_um);
    let mut w = inv_var.to_vec();
    let mut beta = 0.0;
    for _ in 0..10 {
        let (mut lo, mut hi) = (-5.0_f64, 4.0_f64);
        let g = 0.5 * (5.0_f64.sqrt() - 1.0);
        let mut x1 = hi - g * (hi - lo);
        let mut x2 = lo + g * (hi - lo);
        let mut f1 = power_law_chi2(spec, wave_um, flux, &w, x1).0;
        let mut f2 = power_law_chi2(spec, wave_um, flux, &w, x2).0;
        while hi - lo > 1e-9 {
            if f1 <= f2 {
                hi = x2;
                x2 = x1;
                f2 = f1;
                x1 = hi - g * (hi - lo);
                f1 = power_law_chi2(spec, wave_um, flux, &w, x1).0;
            } else {
                lo = x1;
                x1 = x2;
                f1 = f2;
                x2 = lo + g * (hi - lo);
                f2 = power_law_chi2(spec, wave_um, flux, &w, x2).0;
            }
        }
        beta = 0.5 * (lo + hi);
        let amp = power_law_chi2(spec, wave_um, flux, &w, beta).1;
        let mut changed = false;
        for i in 0..wave_um.len() {
            if inv_var[i] <= 0.0 {
                continue;
            }
            let resid = (flux[i] - amp * (wave_um[i] / pivot).powf(beta)) * inv_var[i].sqrt();
            let keep = if resid > 3.0 { 0.0 } else { inv_var[i] };
            if keep != w[i] {
                w[i] = keep;
                changed = true;
            }
        }
        if !changed {
            break;
        }
    }
    beta
}

/// Grid point with the lowest `chi^2`, as `(z, chi2)`.
fn argmin_chi2(z_chi2: &[(f64, f64)]) -> (f64, f64) {
    z_chi2
        .iter()
        .copied()
        .min_by(|a, b| a.1.total_cmp(&b.1))
        .unwrap_or((0.0, f64::INFINITY))
}

/// `p(z) = exp(-chi2/2)` normalised with the trapezoid rule on a sorted, non-uniform grid,
/// and its trapezoid CDF (`cdf[0] = 0`, `cdf[n-1] = 1`).
fn posterior_pdf_cdf(z_chi2: &[(f64, f64)]) -> (Vec<f64>, Vec<f64>) {
    let n = z_chi2.len();
    let chi2_min = argmin_chi2(z_chi2).1;
    let mut pdf: Vec<f64> = z_chi2
        .iter()
        .map(|&(_, c)| sanitize_finite((-0.5 * (c - chi2_min)).exp()))
        .collect();
    let mut cdf = vec![0.0; n];
    for i in 1..n {
        cdf[i] = cdf[i - 1] + 0.5 * (pdf[i] + pdf[i - 1]) * (z_chi2[i].0 - z_chi2[i - 1].0);
    }
    let area = cdf.last().copied().unwrap_or(0.0);
    if area > 0.0 {
        pdf.iter_mut().for_each(|p| *p /= area);
        cdf.iter_mut().for_each(|c| *c /= area);
    }
    (pdf, cdf)
}

/// Redshift at CDF level `q`, linearly interpolated between grid nodes.
fn interp_quantile(z: &[f64], cdf: &[f64], q: f64) -> f64 {
    let i = cdf.partition_point(|&c| c < q);
    if i == 0 {
        return z[0];
    }
    if i >= z.len() {
        return z[z.len() - 1];
    }
    let span = cdf[i] - cdf[i - 1];
    if span <= 0.0 {
        return z[i];
    }
    z[i - 1] + (q - cdf[i - 1]) / span * (z[i] - z[i - 1])
}

/// grizli `fitting._loss`: `1 - 1 / (1 + (dz / gamma)^2)` (Tanaka et al. 2018).
fn grizli_loss(dz: f64) -> f64 {
    let x = dz / RISK_GAMMA;
    1.0 - 1.0 / (1.0 + x * x)
}

/// grizli redshift risk, as in grizli 1.14.3 `fitting.GroupFitter._parse_zfit_output`:
/// `risk_i = sum_j p_j L((z_i - z_j)/(1 + z_j)) w_j` with trapezoid weights
/// `w_j`, `z_risk` from a parabola through the minimum, and `min_risk = R(z_risk)`.
fn grizli_risk(z: &[f64], pdf: &[f64]) -> (f64, f64) {
    let n = z.len();
    let mut w = vec![0.0; n];
    for j in 0..n.saturating_sub(1) {
        let half = 0.5 * (z[j + 1] - z[j]);
        w[j] += half;
        w[j + 1] += half;
    }
    let risk_at = |zi: f64| -> f64 {
        (0..n)
            .map(|j| pdf[j] * grizli_loss((zi - z[j]) / (1.0 + z[j])) * w[j])
            .sum()
    };
    let risk: Vec<f64> = z.iter().map(|&zi| risk_at(zi)).collect();
    let zi = (0..n).min_by(|&a, &b| risk[a].total_cmp(&risk[b])).unwrap_or(0);
    let mut z_risk = z[zi];
    if zi > 0 && zi + 1 < n {
        // Vertex of the parabola through the three points around the minimum.
        let (x0, x1, x2) = (z[zi - 1], z[zi], z[zi + 1]);
        let (y0, y1, y2) = (risk[zi - 1], risk[zi], risk[zi + 1]);
        let den = (x0 - x1) * (x0 - x2) * (x1 - x2);
        let a = (x2 * (y1 - y0) + x1 * (y0 - y2) + x0 * (y2 - y1)) / den;
        let b = (x2 * x2 * (y0 - y1) + x1 * x1 * (y2 - y0) + x0 * x0 * (y1 - y2)) / den;
        if a > 0.0 && den != 0.0 {
            let v = -b / (2.0 * a);
            if v.is_finite() && v >= x0 && v <= x2 {
                z_risk = v;
            }
        }
    }
    (z_risk, risk_at(z_risk))
}

/// Variances of the 5 template coefficients: diagonal of the inverse of the symmetric normal
/// matrix restricted to templates with support (`A^T W A` diagonal > 0). Unsupported
/// templates, or a matrix that is not positive definite, give `None`.
fn nnls_coefficient_variances(ata_upper: [[f64; 5]; 5]) -> [Option<f64>; 5] {
    let idx: Vec<usize> = (0..5).filter(|&a| ata_upper[a][a] > 0.0).collect();
    let m = idx.len();
    let mut out = [None; 5];
    if m == 0 {
        return out;
    }
    let mut g = vec![vec![0.0; m]; m];
    for (i, &a) in idx.iter().enumerate() {
        for (j, &b) in idx.iter().enumerate() {
            g[i][j] = if a <= b { ata_upper[a][b] } else { ata_upper[b][a] };
        }
    }
    // Cholesky G = L L^T.
    let mut l = vec![vec![0.0; m]; m];
    for i in 0..m {
        for j in 0..=i {
            let mut sum = g[i][j];
            for k in 0..j {
                sum -= l[i][k] * l[j][k];
            }
            if i == j {
                if sum <= 0.0 || !sum.is_finite() {
                    return out;
                }
                l[i][i] = sum.sqrt();
            } else {
                l[i][j] = sum / l[j][j];
            }
        }
    }
    // (G^-1)_ii = sum_k (L^-1)_ki^2; build L^-1 column by column.
    for i in 0..m {
        let mut e = vec![0.0; m];
        e[i] = 1.0;
        for r in 0..m {
            let mut sum = e[r];
            for k in 0..r {
                sum -= l[r][k] * e[k];
            }
            e[r] = sum / l[r][r];
        }
        // e is column i of L^-1, and (G^-1)_ii is its squared norm.
        out[idx[i]] = Some(e.iter().map(|v| v * v).sum());
    }
    out
}

/// Fill the 3 emission-line template basis vectors (`[oii, oiii, halpha+hbeta]`, see `LINE_TEMPLATE`) in-place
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

    for &(slot, rest_um, rel_amp) in &LINE_TEMPLATE {
        add_gauss(slot, rest_um, rel_amp);
    }
    ranges
}

/// Fill the 3 emission-line template basis vectors (`[oii, oiii, halpha+hbeta]`, see `LINE_TEMPLATE`) in-place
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

/// Run the synthetic slitless grism forward model (not upstream grizli).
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

    // Morphological broadening along dispersion axis: delta_lambda = MORPH_BROADENING_SIGMA_PER_RE * (R_e / pix_scale) * disp
    let morph_pix = (req.r_eff_arcsec / spec.pixel_scale_arcsec).clamp(0.5, 8.0);
    let morph_broadening_um =
        MORPH_BROADENING_SIGMA_PER_RE * morph_pix * (spec.dispersion_ang_per_pix * 1e-4);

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
    let mut opt_overlap_num = vec![0.0; n_wave];
    let mut opt_contam = vec![0.0; n_wave];
    let mut total_contam_frac = 0.0;
    let mut beam_fit_inputs: Vec<(Vec<f64>, Vec<f64>)> =
        Vec::with_capacity(req.position_angles_deg.len());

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
        let noise_var_base = noise_scale * noise_scale * PIXEL_VAR_PROFILE_NORM;
        let contam_sed_base = cont_pivot_flam.max(0.5) * req.contam_strength;
        let has_contam = req.contam_strength > 0.0;
        let inv_n_wave_m1 = 1.0 / (n_wave - 1) as f64;

        let n_pix = BEAM_N_SPATIAL * n_wave;
        let mut science_2d = vec![0.0; n_pix];
        let mut contam_model_2d = vec![0.0; n_pix];
        let mut clean_2d = vec![0.0; n_pix];
        let mut pix_var_2d = vec![0.0; n_pix];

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
            let mut col_overlap_num = 0.0;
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

                // The neighbour trace is subtracted with its exact forward model.
                let contam_model = contam_sig;
                let sci = target_sig + contam_sig + noise;
                let clean = sci - contam_model;

                science_2d[idx] = sanitize_finite(sci);
                contam_model_2d[idx] = sanitize_finite(contam_model);
                clean_2d[idx] = sanitize_finite(clean);
                pix_var_2d[idx] = pix_sigma * pix_sigma;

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
                    col_overlap_num += eff_p_iv * (line_prof[iy] * sens);
                    col_contam_w += eff_p_iv * contam_model;
                }
            }

            if col_den > 0.0 {
                opt_num[iw] += col_num;
                opt_den[iw] += col_den;
                opt_overlap_num[iw] += col_overlap_num;
                opt_contam[iw] += col_contam_w / col_den;
            }
        }

        let contam_fraction = if beam_target_flux + beam_contam_flux > 1e-9 {
            (beam_contam_flux / (beam_target_flux + beam_contam_flux)).clamp(0.0, 1.0)
        } else {
            0.0
        };
        total_contam_frac += contam_fraction;

        beam_fit_inputs.push((cont_prof, pix_var_2d));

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
            // Filled from the template fit at z_MAP below.
            model_2d: Vec::new(),
            residual_2d: Vec::new(),
            contam_fraction: sanitize_finite(contam_fraction),
            chi2_red: 0.0,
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
    let beta_fit = fit_continuum_slope(&spec, &wave_um, &flux_1d, &inv_var_1d);
    let cont_basis = build_continuum_basis(&spec, &wave_um, beta_fit);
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

    // Template chi^2 at one trial redshift. Fills `scratch_lines` and returns
    // (chi2, NNLS coefficients, upper-triangular normal matrix A^T W A).
    let eval_z = |z_trial: f64,
                  scratch_lines: &mut [Vec<f64>; 3],
                  prev_ranges: &mut [Option<(usize, usize)>; 3]|
     -> (f64, [f64; 5], [[f64; 5]; 5]) {
        let active_ranges = fill_emission_basis_at_z_ranges(
            &spec,
            &wave_um,
            dw_um,
            z_trial,
            morph_broadening_um,
            scratch_lines,
            *prev_ranges,
        );
        *prev_ranges = active_ranges;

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
        for iw in 0..n_wave {
            let w = inv_var_1d[iw];
            if w <= 0.0 {
                continue;
            }
            let pred = coeffs[0] * cont_basis[0][iw]
                + coeffs[1] * cont_basis[1][iw]
                + coeffs[2] * scratch_lines[0][iw]
                + coeffs[3] * scratch_lines[1][iw]
                + coeffs[4] * scratch_lines[2][iw];
            let diff = flux_1d[iw] - pred;
            chi2_acc += w * diff * diff;
        }
        (sanitize_finite(chi2_acc), coeffs, ata)
    };

    let mut scratch_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
    let mut prev_ranges: [Option<(usize, usize)>; 3] = [None; 3];
    let z_step = (req.z_max - req.z_min) / (req.n_z_grid - 1) as f64;
    let mut z_chi2: Vec<(f64, f64)> = Vec::with_capacity(req.n_z_grid + 3 * (4 * ZOOM_FACTOR + 1));
    for iz in 0..req.n_z_grid {
        let z_trial = req.z_min + (iz as f64) * z_step;
        let (chi2, _, _) = eval_z(z_trial, &mut scratch_lines, &mut prev_ranges);
        z_chi2.push((z_trial, chi2));
    }

    // Zoom passes, as in grizli `MultiBeam.fit_redshift(zoom=True)`: resample +/-2 grid steps
    // around the chi^2 minimum at a ZOOM_FACTOR finer step. Further passes run only while the
    // 68% interval is narrower than 4 steps of the finest grid.
    let mut step = z_step;
    for pass in 0..MAX_ZOOM_PASSES {
        let (_, cdf) = posterior_pdf_cdf(&z_chi2);
        let zs: Vec<f64> = z_chi2.iter().map(|p| p.0).collect();
        let width = interp_quantile(&zs, &cdf, 0.84) - interp_quantile(&zs, &cdf, 0.16);
        if pass > 0 && width >= 4.0 * step {
            break;
        }
        let z_best = argmin_chi2(&z_chi2).0;
        step /= ZOOM_FACTOR as f64;
        let half = 2 * ZOOM_FACTOR as i64;
        for k in -half..=half {
            let z_trial = z_best + k as f64 * step;
            if k == 0 || z_trial < req.z_min || z_trial > req.z_max {
                continue;
            }
            let (chi2, _, _) = eval_z(z_trial, &mut scratch_lines, &mut prev_ranges);
            z_chi2.push((z_trial, chi2));
        }
        z_chi2.sort_by(|a, b| a.0.total_cmp(&b.0));
        z_chi2.dedup_by(|a, b| (a.0 - b.0).abs() < 1e-9);
    }

    let (z_map, best_chi2) = argmin_chi2(&z_chi2);
    let (pdf, cdf) = posterior_pdf_cdf(&z_chi2);
    let z_vals: Vec<f64> = z_chi2.iter().map(|p| p.0).collect();
    let pz_grid: Vec<GrizliPzPoint> = z_chi2
        .iter()
        .zip(pdf.iter())
        .map(|(&(z, chi2), &p)| GrizliPzPoint {
            z: sanitize_finite(z),
            chi2: sanitize_finite(chi2),
            pdf: sanitize_finite(p),
            log_likelihood: sanitize_finite(-0.5 * (chi2 - best_chi2)),
        })
        .collect();
    let z_p16 = interp_quantile(&z_vals, &cdf, 0.16);
    let z_med = interp_quantile(&z_vals, &cdf, 0.50);
    let z_p84 = interp_quantile(&z_vals, &cdf, 0.84);
    let z_err_minus = (z_med - z_p16).max(0.0);
    let z_err_plus = (z_p84 - z_med).max(0.0);
    let dz_over_1pz = (z_map - req.z_true).abs() / (1.0 + req.z_true);
    let (z_risk, min_risk) = grizli_risk(&z_vals, &pdf);

    // Template fit at z_MAP: coefficients, normal matrix and line templates.
    let (_, best_coeffs, best_ata) = eval_z(z_map, &mut scratch_lines, &mut prev_ranges);
    let best_lines = scratch_lines;
    let coeff_var = nnls_coefficient_variances(best_ata);

    let mut model_1d = vec![0.0; n_wave];
    let mut spectrum_1d = Vec::with_capacity(n_wave);
    let mut resid_sq_sum = 0.0;
    let mut n_fit_pix = 0usize;
    for iw in 0..n_wave {
        let model_val = best_coeffs[0] * cont_basis[0][iw]
            + best_coeffs[1] * cont_basis[1][iw]
            + best_coeffs[2] * best_lines[0][iw]
            + best_coeffs[3] * best_lines[1][iw]
            + best_coeffs[4] * best_lines[2][iw];
        model_1d[iw] = model_val;
        let r = flux_1d[iw] - model_val;
        resid_sq_sum += r * r;
        if inv_var_1d[iw] > 0.0 {
            n_fit_pix += 1;
        }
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

    // 2D best-fit model per beam: the 1D template fit times sensitivity times the continuum
    // spatial profile used for extraction. chi^2 uses the per-pixel variance the noise was drawn with.
    for (beam, (cont_prof, pix_var_2d)) in beams.iter_mut().zip(beam_fit_inputs.iter()) {
        let n_pix = BEAM_N_SPATIAL * n_wave;
        let mut model_2d = vec![0.0; n_pix];
        let mut residual_2d = vec![0.0; n_pix];
        let mut chi2_sum = 0.0;
        for (iy, &p_y) in cont_prof.iter().enumerate() {
            for iw in 0..n_wave {
                let idx = iy * n_wave + iw;
                let m = model_1d[iw] * sensitivity[iw] * p_y;
                let r = beam.clean_2d[idx] - m;
                chi2_sum += r * r / pix_var_2d[idx];
                let clean_r = round_beam_val(beam.clean_2d[idx]);
                let model_r = round_beam_val(m);
                beam.science_2d[idx] = round_beam_val(beam.science_2d[idx]);
                beam.contam_model_2d[idx] = round_beam_val(beam.contam_model_2d[idx]);
                beam.clean_2d[idx] = clean_r;
                model_2d[idx] = model_r;
                residual_2d[idx] = round_beam_val(clean_r - model_r);
            }
        }
        beam.chi2_red = sanitize_finite(chi2_sum / (n_pix as f64 - 5.0).max(1.0));
        beam.model_2d = model_2d;
        beam.residual_2d = residual_2d;
    }

    // 4. Line measurements from the template coefficients at z_MAP, and input line morphology.
    let cont_stamp_direct = build_sersic_stamp(
        req.r_eff_arcsec,
        req.sersic_n,
        req.axis_ratio,
        0.0,
        spec.pixel_scale_arcsec,
        spec.psf_fwhm_arcsec,
    );
    let (r_eff_cont_meas, _) = measure_stamp_morphology(&cont_stamp_direct, spec.pixel_scale_arcsec);
    // Same line morphology as the forward model, in the direct-image frame (PA 0).
    let line_stamp_direct = build_sersic_stamp(
        r_eff_line_true,
        (req.sersic_n * 0.9).clamp(0.5, 4.0),
        (req.axis_ratio * 1.05).min(1.0),
        12.0,
        spec.pixel_scale_arcsec,
        spec.psf_fwhm_arcsec,
    );
    let (r_eff_line_input, conc_line_input) =
        measure_stamp_morphology(&line_stamp_direct, spec.pixel_scale_arcsec);

    // (id, label, rest um of the reference line, template slot, input flux)
    let line_specs = [
        ("Halpha", "H-alpha 6563", REST_HA_UM, 2usize, req.line_flux_ha_1e17),
        ("OIII_5007", "[OIII] 5007", REST_OIII_5007_UM, 1, req.line_flux_oiii_1e17),
        ("OII_3727", "[OII] 3727", 0.5 * (REST_OII_3727_UM + REST_OII_3730_UM), 0, req.line_flux_oii_1e17),
    ];

    let mut line_maps = Vec::with_capacity(line_specs.len());
    let mut n_lines_in_bandpass = 0usize;
    let mut n_lines_detected = 0usize;
    for &(line_id, label, rest_um, slot, input_flux_1e17) in &line_specs {
        let obs_um = rest_um * (1.0 + z_map);
        let a = slot + 2;
        let var = coeff_var[a];
        let in_bandpass =
            obs_um >= spec.wave_min_um && obs_um <= spec.wave_max_um && var.is_some();
        let (flux_1e17, flux_err_1e17) = match (in_bandpass, var) {
            (true, Some(v)) => (best_coeffs[a], v.sqrt()),
            _ => (0.0, 0.0),
        };
        let snr = if flux_err_1e17 > 0.0 { flux_1e17 / flux_err_1e17 } else { 0.0 };
        if in_bandpass {
            n_lines_in_bandpass += 1;
            if snr >= LINE_DETECTION_SNR {
                n_lines_detected += 1;
            }
        }

        // Rest-frame EW [A] = F_line / (f_lambda,cont(obs) (1 + z)), continuum from the same fit.
        let cb = continuum_basis_at(&spec, beta_fit, obs_um);
        let cont_fit_1e19 = best_coeffs[0] * cb[0] + best_coeffs[1] * cb[1];
        let ew_rest_angstrom = if in_bandpass && cont_fit_1e19 > 0.0 {
            (flux_1e17 * 100.0) / (cont_fit_1e19 * (1.0 + z_map))
        } else {
            0.0
        };

        let cont_at_line_1e19 = cont_pivot_flam * (obs_um / wave_pivot).powf(req.uv_slope_beta);
        let mut line_map_2d = vec![0.0; STAMP_SIZE * STAMP_SIZE];
        let mut continuum_map_2d = vec![0.0; STAMP_SIZE * STAMP_SIZE];
        for p in 0..(STAMP_SIZE * STAMP_SIZE) {
            continuum_map_2d[p] = sanitize_finite(cont_stamp_direct[p] * cont_at_line_1e19);
            if in_bandpass {
                line_map_2d[p] = sanitize_finite(line_stamp_direct[p] * input_flux_1e17);
            }
        }
        let has_map = in_bandpass && input_flux_1e17 > 0.0;
        let (r_eff_line, conc_c) = if has_map {
            (r_eff_line_input, conc_line_input)
        } else {
            (r_eff_cont_meas, 2.5)
        };
        let r_eff_ratio = if r_eff_cont_meas > 1e-4 { r_eff_line / r_eff_cont_meas } else { 1.0 };

        // Exact inverse-variance-weighted Horne morphological overlap factor at this line's
        // observed wavelength: eta = (sum_{PA,y} w p_cont p_line) / (sum_{PA,y} w p_cont^2).
        let line_morph_aperture_factor = if in_bandpass && n_wave >= 2 {
            let iw = (((obs_um - wave_um[0]) / dw_um).round() as isize)
                .clamp(0, (n_wave - 1) as isize) as usize;
            if opt_den[iw] > 1e-12 {
                sanitize_finite((opt_overlap_num[iw] / opt_den[iw]).clamp(0.25, 2.0))
            } else {
                1.0
            }
        } else {
            1.0
        };
        let flux_aperture_corrected_1e17 = if in_bandpass && line_morph_aperture_factor > 0.0 {
            flux_1e17 / line_morph_aperture_factor
        } else {
            0.0
        };

        line_maps.push(GrizliLineMap2D {
            line_id: line_id.to_string(),
            label: label.to_string(),
            rest_wave_um: rest_um,
            obs_wave_um: sanitize_finite(obs_um),
            in_bandpass,
            flux_input_1e17: sanitize_finite(input_flux_1e17),
            flux_recovered_1e17: sanitize_finite(flux_1e17),
            morph_aperture_factor: line_morph_aperture_factor,
            flux_aperture_corrected_1e17: sanitize_finite(flux_aperture_corrected_1e17),
            flux_err_1e17: sanitize_finite(flux_err_1e17),
            snr: sanitize_finite(snr),
            ew_rest_angstrom: sanitize_finite(ew_rest_angstrom),
            r_eff_line_arcsec: sanitize_finite(r_eff_line),
            r_eff_cont_arcsec: sanitize_finite(r_eff_cont_meas),
            r_eff_ratio: sanitize_finite(r_eff_ratio),
            concentration_c: sanitize_finite(conc_c),
            stamp_size: STAMP_SIZE,
            pixel_scale_arcsec: spec.pixel_scale_arcsec,
            line_map_2d,
            continuum_map_2d,
        });
    }

    let dof = (n_fit_pix as f64 - 5.0).max(1.0);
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
        z_risk: sanitize_finite(z_risk),
        min_risk: sanitize_finite(min_risk),
        n_lines_in_bandpass,
        n_lines_detected,
    };

    let run_grizli_py = build_run_grizli_py(req, &spec, &redshift_fit);
    let bibtex = grizli_bibtex();

    Ok(GrizliToolkitResult {
        engine_mode: "synthetic_forward_model".to_string(),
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
    let z_text = if zfit.n_lines_detected > 0 {
        format!("z_MAP = {:.4} (+{:.4}/-{:.4})", zfit.z_map, zfit.z_err_plus, zfit.z_err_minus)
    } else {
        "no line detected (S/N < 5)".to_string()
    };
    format!(
        r#"#!/usr/bin/env python3
"""grizli slitless grism workflow exported by HaloSight (written against grizli 1.14.3).

HaloSight's in-app run is a synthetic forward model; run this script on real beams.
Preset: {preset}
Instrument: {disp} ({wmin:.3} - {wmax:.3} um, R ~ {r:.0})
Position angles (deg): [{pa_list}]
Synthetic run: z_true = {z_true:.4}, {z_text}
"""

from grizli import fitting, multifit, utils

root = "{preset}"
obj_id = 1
beam_file = f"{{root}}_{{obj_id:05d}}.beams.fits"

# 1. Load the multi-PA beam cutouts
mb = multifit.MultiBeam(beam_file, group_name=root, fcontam=0.2, psf=True, min_sens=0.05)

# 2. Templates: t0 uses line complexes for the redshift fit, t1 single lines for fluxes
t0 = utils.load_templates(fwhm=1200, line_complexes=True, stars=False, full_line_list=None, alf_template=True)
t1 = utils.load_templates(fwhm=1200, line_complexes=False, stars=False, full_line_list=None, alf_template=True)

# 3. Redshift fit on a coarse grid with zoom refinement
fit, fig = mb.fit_redshift(
    zr=[{z_min:.3}, {z_max:.3}],
    dz=[0.004, 0.0005],
    prior=None,
    fitter="nnls",
    templates=t0,
    make_figure=True,
)
print(f"fit_redshift: zbest = {{fit['zbest']:.4f}}")

# 4. Full pipeline: redshift fit, line fluxes and drizzled line maps written to disk
mb, st, zfit, tfit, line_hdu = fitting.run_all(
    obj_id,
    t0=t0,
    t1=t1,
    zr=[{z_min:.3}, {z_max:.3}],
    dz=[0.004, 0.0005],
    group_name=root,
    root=root,
    fcontam=0.2,
    min_sens=0.05,
)
print(f"run_all: z_map = {{zfit.meta['z_map'][0]:.4f}}")
"#,
        preset = req.preset_id,
        disp = spec.display_name,
        wmin = spec.wave_min_um,
        wmax = spec.wave_max_um,
        r = spec.spectral_r,
        pa_list = pa_list,
        z_true = req.z_true,
        z_text = z_text,
        z_min = req.z_min,
        z_max = req.z_max,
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

    let status = probe_local_grizli_uncached(None, false);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), status.clone()));
    }
    status
}

/// Probe `grizli`/`astropy`/`eazy` using an explicit Python interpreter (e.g. a managed `uv`
/// environment) when provided, falling back to the unified `CGS_PYTHON` -> `CGS_PYTHON_ENV` ->
/// `VIRTUAL_ENV` -> `CONDA_PREFIX` -> `python3`/`python` chain.
pub fn detect_local_grizli_bridge_with_python(
    python_override: Option<&str>,
    isolate_managed: bool,
) -> GrizliBridgeStatus {
    probe_local_grizli_uncached(python_override, isolate_managed)
}

fn resolve_grizli_python_candidates(python_override: Option<&str>) -> Vec<String> {
    let mut out = Vec::new();
    let mut push_unique = |s: String| {
        if !s.is_empty() && !out.contains(&s) {
            out.push(s);
        }
    };
    if let Some(py) = python_override.map(str::trim).filter(|s| !s.is_empty()) {
        push_unique(py.to_string());
    }
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() {
            push_unique(trimmed.to_string());
        }
    }
    for env_var in ["CGS_PYTHON_ENV", "VIRTUAL_ENV", "CONDA_PREFIX"] {
        if let Ok(root) = std::env::var(env_var) {
            let trimmed = root.trim();
            if trimmed.is_empty() {
                continue;
            }
            let base = std::path::Path::new(trimmed);
            if base.is_file() {
                push_unique(base.to_string_lossy().into_owned());
                continue;
            }
            for rel in ["bin/python3", "bin/python", "Scripts/python.exe"] {
                let cand = base.join(rel);
                if cand.is_file() {
                    push_unique(cand.to_string_lossy().into_owned());
                    break;
                }
            }
        }
    }
    push_unique("python3".to_string());
    push_unique("python".to_string());
    out
}

fn probe_local_grizli_uncached(
    python_override: Option<&str>,
    isolate_managed: bool,
) -> GrizliBridgeStatus {
    let mut grizli_version: Option<String> = None;
    let mut astropy_version: Option<String> = None;
    let mut eazy_version: Option<String> = None;

    let candidates = resolve_grizli_python_candidates(python_override);
    for (idx, python_bin) in candidates.iter().enumerate() {
        let mut cmd = Command::new(python_bin);
        if isolate_managed && idx == 0 && python_override.is_some() {
            cmd.arg("-I");
        }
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
        "Python grizli is installed: supply a path-confined *.beams.fits to run upstream multifit.MultiBeam + fit_redshift, or omit it to run the synthetic forward model."
            .to_string()
    } else {
        "In-app runs without *.beams.fits use the synthetic forward model; install Python grizli to run upstream multifit.MultiBeam on real *.beams.fits files."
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
        assert!(res.pz_grid.len() > req.n_z_grid, "zoom passes add points to the coarse grid");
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

        let cont = build_continuum_basis(&spec, &wave_um, -1.5);
        let mut fast_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
        for &z_trial in &[0.85_f64, 1.85, 2.65] {
            fill_emission_basis_at_z(&spec, &wave_um, dw_um, z_trial, morph, &mut fast_lines);

            // Compare against full-wavelength scan reference
            let mut ref_lines = [vec![0.0; n_wave], vec![0.0; n_wave], vec![0.0; n_wave]];
            for (slot, rest_um, amp) in LINE_TEMPLATE {
                let obs_um = rest_um * (1.0 + z_trial);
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
        let pivot = 0.5 * (spec.wave_min_um + spec.wave_max_um);
        let cont = [
            wave_um.iter().map(|&w| (w / pivot).powf(-1.8)).collect::<Vec<f64>>(),
            wave_um.iter().map(|&w| (w / pivot).powf(-0.4)).collect::<Vec<f64>>(),
        ];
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
        let cont_basis = build_continuum_basis(&spec, &wave_um, -1.2);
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
        let beta_fit = fit_continuum_slope(&spec, &wave_um, &flux_1d, &inv_var_1d);
        let cont_basis = build_continuum_basis(&spec, &wave_um, beta_fit);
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

    fn zero_line(req: &GrizliToolkitRequest) -> GrizliToolkitRequest {
        GrizliToolkitRequest {
            line_flux_ha_1e17: 0.0,
            line_flux_oiii_1e17: 0.0,
            line_flux_oii_1e17: 0.0,
            ..req.clone()
        }
    }

    #[test]
    fn line_ratio_constants_match_grizli_line_list() {
        // grizli 1.14.3 utils.get_line_wavelengths: line_ratios["OIII"] = [2.98, 1],
        // line_ratios["Balmer 10kK"][0] = 2.86, line_ratios["OII"] = [1, 1].
        assert_eq!(OIII_5007_OVER_4959, 2.98);
        assert_eq!(CASE_B_HA_OVER_HB, 2.86);
        assert_eq!(REST_HA_UM, 0.6564697);
        assert_eq!(REST_HB_UM, 0.4862738);
        assert_eq!(REST_OIII_5007_UM, 0.5008240);
        assert_eq!(REST_OIII_4959_UM, 0.4960295);
        assert_eq!((REST_OII_3727_UM, REST_OII_3730_UM), (0.3727092, 0.3729875));
        // Data model and templates share one list, so each slot's relative fluxes are fixed.
        let rel = |slot: usize| -> Vec<f64> {
            LINE_TEMPLATE.iter().filter(|t| t.0 == slot).map(|t| t.2).collect()
        };
        assert_eq!(rel(0), vec![0.5, 0.5]);
        assert_eq!(rel(1), vec![1.0, 1.0 / 2.98]);
        assert_eq!(rel(2), vec![1.0, 1.0 / 2.86]);
    }

    #[test]
    fn line_fluxes_are_measured_from_the_fit_not_copied_from_inputs() {
        let req = GrizliToolkitRequest::default();
        let res = run_grizli_toolkit(&req).unwrap();
        for lm in &res.line_maps {
            assert!(lm.in_bandpass);
            assert_ne!(lm.flux_recovered_1e17, lm.flux_input_1e17);
            // Continuum-profile extraction underestimates the more extended line emission
            // (line_r_eff_scale = 1.25), as grizli does when lines are more extended than
            // the direct image. Measured on this run: 0.98, 0.87, 0.84 of the inputs.
            let ratio = lm.flux_recovered_1e17 / lm.flux_input_1e17;
            assert!((0.75..1.1).contains(&ratio), "{} ratio {ratio}", lm.line_id);
            assert!(lm.snr > 5.0, "{} S/N {}", lm.line_id, lm.snr);
            assert!((lm.snr - lm.flux_recovered_1e17 / lm.flux_err_1e17).abs() < 1e-9);
            assert!(lm.ew_rest_angstrom > 0.0);
        }
        assert_eq!(res.redshift_fit.n_lines_detected, 3);

        // Errors follow the data: a 4x longer exposure shrinks them (between sqrt(2) and 2,
        // because the source term of the noise model scales as 1/sqrt(t) and sky as 1/t).
        let deep = run_grizli_toolkit(&GrizliToolkitRequest { exposure_s: 14_400.0, ..req.clone() }).unwrap();
        for (a, b) in res.line_maps.iter().zip(deep.line_maps.iter()) {
            let r = a.flux_err_1e17 / b.flux_err_1e17;
            assert!((1.4..2.05).contains(&r), "{} error ratio {r}", a.line_id);
        }
    }

    #[test]
    fn zero_line_inputs_never_reach_detection_threshold() {
        let base = GrizliToolkitRequest::default();
        let mut n_ge3 = 0usize;
        let mut runs = 0usize;
        for &(mag, beta) in &[(23.4, -1.5), (18.0, -1.5), (27.0, -1.5), (23.4, -3.0), (23.4, 2.0), (20.0, 1.0)] {
            for seed in 0..50u64 {
                let req = GrizliToolkitRequest {
                    continuum_mag_ab: mag,
                    uv_slope_beta: beta,
                    seed,
                    ..zero_line(&base)
                };
                let res = run_grizli_toolkit(&req).unwrap();
                let max_snr = res.line_maps.iter().map(|l| l.snr).fold(0.0, f64::max);
                assert!(
                    max_snr < LINE_DETECTION_SNR,
                    "zero-line run mag={mag} beta={beta} seed={seed} gave S/N {max_snr}"
                );
                assert_eq!(res.redshift_fit.n_lines_detected, 0);
                n_ge3 += usize::from(max_snr >= 3.0);
                runs += 1;
            }
        }
        // Look-elsewhere: the scan selects the most line-like noise. Measured 50/300.
        assert!(n_ge3 * 4 < runs, "{n_ge3}/{runs} zero-line runs reached S/N 3");
    }

    #[test]
    fn grism_without_line_coverage_reports_no_lines() {
        // NIRCam F444W at z = 1.85: H-alpha is at 1.87 um, far blue of 3.88-4.98 um.
        let req = GrizliToolkitRequest {
            grism: GrizliGrism::NircamWfssF444w,
            ..GrizliToolkitRequest::default()
        };
        let res = run_grizli_toolkit(&req).unwrap();
        assert_eq!(res.redshift_fit.n_lines_detected, 0);
        assert!(res.redshift_fit.delta_chi2 < 25.0);
        for lm in &res.line_maps {
            assert!(lm.snr < 3.0, "{} S/N {}", lm.line_id, lm.snr);
        }
        // An uninformative posterior spans most of the scan range.
        let zf = &res.redshift_fit;
        assert!(zf.z_p84 - zf.z_p16 > 1.0, "p16={} p84={}", zf.z_p16, zf.z_p84);
    }

    #[test]
    fn zoomed_posterior_gives_nonzero_redshift_errors() {
        let res = run_grizli_toolkit(&GrizliToolkitRequest::default()).unwrap();
        let zf = &res.redshift_fit;
        assert!(zf.z_p16 < zf.z_med && zf.z_med < zf.z_p84, "{} {} {}", zf.z_p16, zf.z_med, zf.z_p84);
        assert!(zf.z_err_minus > 0.0 && zf.z_err_plus > 0.0);
        // Zoom step must resolve the 68% interval.
        let mut zs: Vec<f64> = res.pz_grid.iter().map(|p| p.z).collect();
        assert!(zs.windows(2).all(|w| w[1] > w[0]), "pz grid sorted and unique");
        zs.retain(|&z| z >= zf.z_p16 && z <= zf.z_p84);
        assert!(zs.len() >= 4, "only {} grid points inside p16..p84", zs.len());
        // Trapezoid-normalised pdf integrates to 1.
        let area: f64 = res
            .pz_grid
            .windows(2)
            .map(|w| 0.5 * (w[0].pdf + w[1].pdf) * (w[1].z - w[0].z))
            .sum();
        assert!((area - 1.0).abs() < 1e-9, "area {area}");
        assert!((zf.z_risk - zf.z_map).abs() < 0.01 && zf.min_risk < 1e-3);
    }

    #[test]
    fn grizli_risk_matches_tanaka_loss() {
        assert_eq!(grizli_loss(0.0), 0.0);
        assert!((grizli_loss(RISK_GAMMA) - 0.5).abs() < 1e-15);
        assert!((grizli_loss(-RISK_GAMMA) - 0.5).abs() < 1e-15);
        // Two equal narrow peaks at z = 1 and z = 3: risk is lowest near one of them and the
        // minimum risk is about half the loss between them.
        let z: Vec<f64> = (0..=4000).map(|i| i as f64 * 0.001).collect();
        let sig: f64 = 0.002;
        let g = |zc: f64, x: f64| (-0.5 * ((x - zc) / sig).powi(2)).exp();
        let mut pdf: Vec<f64> = z.iter().map(|&x| g(1.0, x) + g(3.0, x)).collect();
        let area: f64 = z.windows(2).zip(pdf.windows(2)).map(|(zw, pw)| 0.5 * (pw[0] + pw[1]) * (zw[1] - zw[0])).sum();
        pdf.iter_mut().for_each(|p| *p /= area);
        let (z_risk, min_risk) = grizli_risk(&z, &pdf);
        assert!((z_risk - 1.0).abs() < 0.01 || (z_risk - 3.0).abs() < 0.01, "z_risk {z_risk}");
        let half_loss = if (z_risk - 1.0).abs() < 0.01 {
            0.5 * grizli_loss((1.0 - 3.0) / 4.0)
        } else {
            0.5 * grizli_loss((3.0 - 1.0) / 2.0)
        };
        assert!((min_risk - half_loss).abs() < 0.01, "min_risk {min_risk} vs {half_loss}");
    }

    #[test]
    fn coefficient_variances_invert_the_normal_matrix() {
        let mut ata = [[0.0; 5]; 5];
        ata[0][0] = 4.0;
        ata[0][1] = 1.0;
        ata[1][1] = 3.0;
        ata[3][3] = 25.0;
        let v = nnls_coefficient_variances(ata);
        // inv([[4,1],[1,3]]) = [[3,-1],[-1,4]] / 11
        assert!((v[0].unwrap() - 3.0 / 11.0).abs() < 1e-15);
        assert!((v[1].unwrap() - 4.0 / 11.0).abs() < 1e-15);
        assert!((v[3].unwrap() - 0.04).abs() < 1e-15);
        assert!(v[2].is_none() && v[4].is_none(), "templates without support have no error");
    }

    #[test]
    fn continuum_slope_fit_recovers_beta_with_lines_masked() {
        let spec = GrizliGrism::NirissGr150r.spec();
        let n_wave = beam_n_wave_for_grism(&spec);
        let wave_um: Vec<f64> = (0..n_wave)
            .map(|i| spec.wave_min_um + (i as f64 / (n_wave - 1) as f64) * (spec.wave_max_um - spec.wave_min_um))
            .collect();
        for &beta in &[-3.0, -1.5, 0.0, 2.0] {
            let (cont, lines) = evaluate_1d_model_components(&spec, &wave_um, 1.85, 5.0, beta, 14.5, 18.0, 8.5, 0.0025);
            let y: Vec<f64> = cont.iter().zip(lines.iter()).map(|(c, l)| c + l).collect();
            let inv_var = vec![1.0e4; n_wave];
            // Line wings below the 3 sigma mask leave a small bias on noise-free data.
            let b = fit_continuum_slope(&spec, &wave_um, &y, &inv_var);
            assert!((b - beta).abs() < 1e-3, "beta {beta} fitted as {b}");
            let b_cont = fit_continuum_slope(&spec, &wave_um, &cont, &inv_var);
            assert!((b_cont - beta).abs() < 1e-6, "beta {beta} fitted as {b_cont} without lines");
            let b = b_cont;
            // The two-piece basis represents the power law exactly.
            let basis = build_continuum_basis(&spec, &wave_um, b);
            let (coeffs, chi2) = solve_nnls_small_fixed(&[&basis[0], &basis[1]], &cont, &inv_var);
            assert!(chi2 < 1e-9, "beta {beta}: chi2 {chi2}");
            assert!((coeffs[0] - coeffs[1]).abs() < 1e-6 * coeffs[0].abs().max(1.0));
        }
    }

    #[test]
    fn beam_chi2_uses_per_pixel_variance_without_clamp() {
        // Bright source: noise has a source term; chi2_red must stay near 1, not clamp at 25.
        let res = run_grizli_toolkit(&GrizliToolkitRequest {
            continuum_mag_ab: 18.0,
            ..GrizliToolkitRequest::default()
        })
        .unwrap();
        for b in &res.beams {
            assert!((0.8..1.2).contains(&b.chi2_red), "beam chi2_red {}", b.chi2_red);
            assert_eq!(b.model_2d.len(), b.n_wave * b.n_spatial);
            for i in 0..b.model_2d.len() {
                assert!((b.residual_2d[i] - (b.clean_2d[i] - b.model_2d[i])).abs() < 1e-9);
            }
        }
        assert!((0.8..1.2).contains(&res.redshift_fit.chi2_red), "1D chi2_red {}", res.redshift_fit.chi2_red);
    }

    #[test]
    fn validation_rejects_z_true_outside_scan_range() {
        let req = GrizliToolkitRequest { z_true: 5.0, ..GrizliToolkitRequest::default() };
        let err = run_grizli_toolkit(&req).unwrap_err();
        assert!(err.contains("z_true"), "{err}");
        for p in grizli_presets() {
            assert!(run_grizli_toolkit(&p.request).is_ok(), "preset {} must validate", p.id);
        }
    }

    #[test]
    fn exported_script_uses_grizli_1_14_3_api() {
        let res = run_grizli_toolkit(&GrizliToolkitRequest::default()).unwrap();
        let py = &res.run_grizli_py;
        assert!(py.contains("fit, fig = mb.fit_redshift("));
        assert!(py.contains("fit['zbest']"));
        assert!(py.contains("templates=t0"));
        assert!(py.contains("fitting.run_all("));
        assert!(!py.contains("run_all_parallel"), "run_all_parallel needs fit_args.npy");
        assert!(!py.contains("fit['z_map']"));
        // fit_redshift has no t0/t1 parameters in 1.14.3.
        let fr = &py[py.find("mb.fit_redshift(").unwrap()..];
        let fr = &fr[..fr.find(')').unwrap()];
        assert!(!fr.contains("t0=") && !fr.contains("t1="));
        // Syntax check when a Python interpreter is available.
        if let Ok(out) = Command::new("python3")
            .args(["-c", "import ast, sys; ast.parse(sys.stdin.read())"])
            .stdin(std::process::Stdio::piped())
            .stdout(std::process::Stdio::null())
            .stderr(std::process::Stdio::piped())
            .spawn()
            .and_then(|mut child| {
                use std::io::Write;
                child.stdin.take().unwrap().write_all(py.as_bytes())?;
                child.wait_with_output()
            })
        {
            assert!(out.status.success(), "{}", String::from_utf8_lossy(&out.stderr));
        }
    }


    #[test]
    fn line_fluxes_are_unbiased_when_line_and_continuum_sizes_match() {
        // With line_r_eff_scale = 1 the continuum-profile extraction weights the line correctly,
        // so the measured flux agrees with the input within 3 sigma (measured: within 1.5 sigma).
        for p in grizli_presets() {
            let req = GrizliToolkitRequest { line_r_eff_scale: 1.0, ..p.request.clone() };
            let res = run_grizli_toolkit(&req).unwrap();
            for lm in res.line_maps.iter().filter(|l| l.in_bandpass) {
                let pull = (lm.flux_recovered_1e17 - lm.flux_input_1e17) / lm.flux_err_1e17;
                assert!(pull.abs() < 3.0, "{} {}: pull {pull}", p.id, lm.line_id);
            }
        }
    }

    #[test]
    fn grismconf_sensitivity_tables_are_sourced_bounded_and_match_published_features() {
        // Every grism's sensitivity table must be strictly sorted in wavelength, span its
        // nominal bandpass, peak near 1.0, and return 0 outside the bandpass.
        for grism in [
            GrizliGrism::NirissGr150r,
            GrizliGrism::NirissGr150c,
            GrizliGrism::NircamWfssF356w,
            GrizliGrism::NircamWfssF444w,
            GrizliGrism::HstWfc3G102,
            GrizliGrism::HstWfc3G141,
        ] {
            let spec = grism.spec();
            let tbl = spec.sensitivity_table;
            assert!(tbl.len() >= 25, "{} table too sparse", spec.id);
            assert!(tbl.windows(2).all(|w| w[1].0 > w[0].0), "{} not sorted", spec.id);
            assert!((tbl[0].0 - spec.wave_min_um).abs() < 1e-4);
            assert!((tbl[tbl.len() - 1].0 - spec.wave_max_um).abs() < 1e-4);
            let peak = tbl.iter().map(|p| p.1).fold(0.0_f64, f64::max);
            assert!(peak > 0.99 && peak <= 1.0, "{} peak {peak}", spec.id);
            assert_eq!(grism_sensitivity(&spec, spec.wave_min_um - 0.01), 0.0);
            assert_eq!(grism_sensitivity(&spec, spec.wave_max_um + 0.01), 0.0);
        }

        // Kuntschner et al. (2011, WFC3 ISR 2011-05): G102 rises toward ~1.125 um, G141 peaks
        // near 1.588 um and rolls off steeply above 1.66 um.
        let g102 = GrizliGrism::HstWfc3G102.spec();
        assert!(grism_sensitivity(&g102, 1.125) > 0.99);
        assert!(grism_sensitivity(&g102, 0.85) < 0.40);
        let g141 = GrizliGrism::HstWfc3G141.spec();
        assert!(grism_sensitivity(&g141, 1.588) > 0.99);
        assert!(grism_sensitivity(&g141, 1.70) < 0.20);

        // NIRISS GR150 V3 composite envelope captures the real F115W/F150W (~1.305 um) and
        // F150W/F200W (~1.705 um) blocking-filter gaps.
        let niriss = GrizliGrism::NirissGr150r.spec();
        assert!(grism_sensitivity(&niriss, 1.305) < 0.05);
        assert!(grism_sensitivity(&niriss, 1.705) < 0.02);
        assert!(grism_sensitivity(&niriss, 1.45) > 0.90);
        assert!(grism_sensitivity(&niriss, 2.15) > 0.95);

        // NIRCam WFSS V13: F356W peaks near 3.86 um, F444W peaks near 4.31 um.
        let f356 = GrizliGrism::NircamWfssF356w.spec();
        assert!(grism_sensitivity(&f356, 3.86) > 0.99);
        let f444 = GrizliGrism::NircamWfssF444w.spec();
        assert!(grism_sensitivity(&f444, 4.312) > 0.99);
    }

    #[test]
    fn instrument_constants_erf_and_sersic_bn_match_published_references() {
        // 1. Abramowitz & Stegun (1964) Eq. 7.1.26: max |error| <= 1.5e-7.
        let erf_refs = [
            (0.0_f64, 0.0_f64),
            (0.5, 0.520_499_877_813_046_5),
            (1.0, 0.842_700_792_949_714_9),
            (1.5, 0.966_105_146_475_310_8),
            (-2.0, -0.995_322_265_018_952_7),
            (3.0, 0.999_977_909_503_001_4),
        ];
        for &(x, exact) in &erf_refs {
            let err = (erf_approx(x) - exact).abs();
            assert!(err <= 1.5e-7, "A&S 7.1.26 erf({x}) error {err:.3e} > 1.5e-7");
        }

        // 2. Ciotti & Bertin (1999, A&A 352, 447, Eq. 18) vs exact gammaincinv(2n, 0.5).
        let bn_refs = [
            (0.5_f64, std::f64::consts::LN_2, 1.0e-2),
            (1.0, 1.678_346_99, 1.2e-3),
            (2.0, 3.672_060_75, 2.0e-4),
            (4.0, 7.669_249_44, 2.0e-5),
        ];
        for &(n, exact, max_rel) in &bn_refs {
            let approx = sersic_b_n(n);
            let rel = (approx - exact).abs() / exact;
            assert!(rel <= max_rel, "Ciotti-Bertin b_n({n}) rel err {rel:.3e} > {max_rel}");
        }

        // 3. Pin morphological broadening and per-grism baseline noise constants.
        assert_eq!(MORPH_BROADENING_SIGMA_PER_RE, 0.45);
        assert_eq!(PIXEL_VAR_PROFILE_NORM, 0.22);
        assert_eq!(GrizliGrism::NirissGr150r.spec().base_noise_flam_1e19, 0.42);
        assert_eq!(GrizliGrism::NirissGr150c.spec().base_noise_flam_1e19, 0.42);
        assert_eq!(GrizliGrism::NircamWfssF356w.spec().base_noise_flam_1e19, 0.24);
        assert_eq!(GrizliGrism::NircamWfssF444w.spec().base_noise_flam_1e19, 0.26);
        assert_eq!(GrizliGrism::HstWfc3G102.spec().base_noise_flam_1e19, 0.95);
        assert_eq!(GrizliGrism::HstWfc3G141.spec().base_noise_flam_1e19, 0.85);
    }

    #[test]
    fn aperture_correction_restores_extended_line_flux_and_request_denies_unknown_fields() {
        // Default request has line_r_eff_scale = 1.25; morph_aperture_factor < 1 and
        // flux_aperture_corrected_1e17 removes the systematic low bias.
        let req = GrizliToolkitRequest::default();
        let res = run_grizli_toolkit(&req).unwrap();
        assert_eq!(res.engine_mode, "synthetic_forward_model");
        for lm in &res.line_maps {
            assert!(lm.morph_aperture_factor < 1.0 && lm.morph_aperture_factor > 0.75);
            let err_corr = lm.flux_err_1e17 / lm.morph_aperture_factor;
            let pull = (lm.flux_aperture_corrected_1e17 - lm.flux_input_1e17) / err_corr;
            assert!(
                pull.abs() < 3.0,
                "{} aperture-corrected pull {pull} (corr={}, input={})",
                lm.line_id,
                lm.flux_aperture_corrected_1e17,
                lm.flux_input_1e17
            );
        }
        // High-S/N check: aperture correction removes the systematic bias to within 5%.
        let hi_snr = run_grizli_toolkit(&GrizliToolkitRequest {
            snr_scale: 5.0,
            ..req.clone()
        })
        .unwrap();
        for lm in &hi_snr.line_maps {
            let corr_ratio = lm.flux_aperture_corrected_1e17 / lm.flux_input_1e17;
            assert!(
                (0.95..1.05).contains(&corr_ratio),
                "{} high-S/N aperture-corrected ratio {corr_ratio}",
                lm.line_id
            );
        }

        // Compact JSON response size (< 850 KB for NIRISS and NIRCam F444W).
        let json_default = serde_json::to_string(&res).unwrap();
        assert!(
            json_default.len() < 850_000,
            "default NIRISS response too large: {} bytes",
            json_default.len()
        );
        let fresco = grizli_presets()
            .into_iter()
            .find(|p| p.id == "nircam_fresco_z52")
            .unwrap()
            .request;
        let json_fresco = serde_json::to_string(&run_grizli_toolkit(&fresco).unwrap()).unwrap();
        assert!(
            json_fresco.len() < 850_000,
            "NIRCam F444W response too large: {} bytes",
            json_fresco.len()
        );

        // Unknown fields on GrizliToolkitRequest must be rejected.
        let bad_json = r#"{"preset_id":"niriss_glass_z185","bogus_field":123}"#;
        let parsed: Result<GrizliToolkitRequest, _> = serde_json::from_str(bad_json);
        assert!(parsed.is_err(), "unknown request field must fail deserialization");
    }
}
