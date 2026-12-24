//! Dual-Engine `lenstronomy` Strong Gravitational Lensing Studio
//! (Birrer & Amara 2018, Phys. Dark Univ. 22, 189; Birrer et al. 2021, JOSS 6, 3283).
//!
//! Pure-Rust analytical strong gravitational lensing solver:
//! - Flat-$\Lambda$CDM angular-diameter distances ($D_l$, $D_s$, $D_{ls}$), time-delay
//!   distance $D_{\Delta t} = (1 + z_l) D_l D_s / D_{ls}$, critical surface mass density
//!   $\Sigma_{\mathrm{crit}}$, Einstein mass $M_E$, and isothermal velocity dispersion $\sigma_v$.
//! - Exact Kormann, Schneider & Bartelmann (1994) Singular Isothermal Ellipsoid (SIE)
//!   potential, deflection, convergence, and shear + External Shear (`SHEAR`) +
//!   Wright & Brainerd (2000) NFW dark-matter subhalo perturber (`NFW`).
//! - 2D maps of convergence $\kappa$, signed magnification $\mu$, Fermat potential $\tau$,
//!   deflection $|\boldsymbol{\alpha}|$, and backward ray-traced elliptical Sersic source
//!   lensed arcs / Einstein rings / quad quasars.
//! - Tangential and radial critical curves and source-plane caustics.
//! - Multi-start damped Newton-Raphson lens-equation solver for point-source multiple images,
//!   image parities, magnification flux ratios, Fermat potentials, physical time delays
//!   $\Delta t$ [days], and $H_0$ time-delay cosmography diagnostics.
//! - Reproducible `run_lenstronomy.py` script exporter (with identifier sanitization) + BibTeX.
//! - Cached (`OnceLock` + 60 s TTL), shared-deadline (`<= 2.5 s`) read-only local `lenstronomy`
//!   Python bridge detector that never exposes raw host filesystem paths.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::process::Command;
use std::sync::{Mutex, OnceLock};
use std::time::{Duration, Instant};

/// Speed of light in vacuum [km s^-1].
const C_LIGHT_KMS: f64 = 299_792.458;
/// Speed of light in vacuum [m s^-1].
const C_LIGHT_MS: f64 = 299_792_458.0;
/// Gravitational constant [kpc km^2 s^-2 Msun^-1].
const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_6e-6;
/// Meters per Megaparsec.
const METERS_PER_MPC: f64 = 3.085_677_581_491_367e22;
/// Seconds per Julian day.
const SECONDS_PER_DAY: f64 = 86_400.0;
/// Arcseconds per radian.
const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;
/// Radians per arcsecond.
const RAD_PER_ARCSEC: f64 = 1.0 / ARCSEC_PER_RAD;
/// Critical density constant 3 H_0^2 / (8 pi G) in Msun Mpc^-3 at H_0 = 100 km s^-1 Mpc^-1.
const RHO_CRIT_H100_MSUN_MPC3: f64 = 2.775_366_27e11;

/// Shared total probe budget across all Python candidates (strictly <= 2.5 s).
const PROBE_TOTAL_BUDGET: Duration = Duration::from_millis(2400);
/// TTL for cached local `lenstronomy` bridge probe.
const PROBE_CACHE_TTL: Duration = Duration::from_secs(60);

/// Canonical BibTeX citations for `lenstronomy` (Birrer & Amara 2018; Birrer et al. 2021).
pub const LENSTRONOMY_BIBTEX: &str = r#"@ARTICLE{Birrer2018PDU....22..189B,
       author = {{Birrer}, Simon and {Amara}, Adam},
        title = "{lenstronomy: Multi-purpose gravitational lens modelling software package}",
      journal = {Physics of the Dark Universe},
         year = 2018,
        month = dec,
       volume = {22},
        pages = {189-201},
          doi = {10.1016/j.dark.2018.11.002},
archivePrefix = {arXiv},
       eprint = {1803.09746},
 primaryClass = {astro-ph.CO},
       adsurl = {https://ui.adsabs.harvard.edu/abs/2018PDU....22..189B}
}

@ARTICLE{Birrer2021JOSS....6.3283B,
       author = {{Birrer}, Simon and {Shajib}, Anowar J. and {Gilman}, Daniel and {Galan}, Aymeric and {Aalbers}, Jelle and {Millon}, Martin and {Morgan}, Robert and {Pagano}, Giulia and {Park}, Ji Won and {Teodori}, Luca and {Tessore}, Nicolas and {Ueland}, Madison and {Van de Vyvere}, Lyne and {Wagner-Carena}, Sebastian and {Wempe}, Ewoud and {Yang}, Lilan and {Ding}, Xuheng and {Schmidt}, Thomas and {Sluse}, Dominique and {Zhang}, Ming and {Amara}, Adam},
        title = "{lenstronomy II: A gravitational lensing software ecosystem}",
      journal = {Journal of Open Source Software},
         year = 2021,
        month = jun,
       volume = {6},
       number = {62},
        pages = {3283},
          doi = {10.21105/joss.03283},
archivePrefix = {arXiv},
       eprint = {2106.05976},
 primaryClass = {astro-ph.CO}
}"#;

/// Curated benchmark strong gravitational lens systems.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LenstronomyPreset {
    Rxj1131Quad,
    He0435Cross,
    SlacsEinsteinRing,
    Wfi2033Subhalo,
    B1608Double,
}

impl LenstronomyPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::Rxj1131Quad => "rxj1131_quad",
            Self::He0435Cross => "he0435_cross",
            Self::SlacsEinsteinRing => "slacs_einstein_ring",
            Self::Wfi2033Subhalo => "wfi2033_subhalo",
            Self::B1608Double => "b1608_double",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Rxj1131Quad => "RXJ1131-1231 (H0LiCOW Quad)",
            Self::He0435Cross => "HE 0435-1223 (Einstein Cross)",
            Self::SlacsEinsteinRing => "SLACS J0946+1006 (Einstein Ring)",
            Self::Wfi2033Subhalo => "WFI 2033-4723 (NFW Subhalo Quad)",
            Self::B1608Double => "B1608+656 (Fold / Double)",
        }
    }

    /// Parse a preset identifier strictly. Returns `None` on unknown strings.
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "rxj1131_quad" | "rxj1131" | "h0licow" => Some(Self::Rxj1131Quad),
            "he0435_cross" | "he0435" | "einstein_cross" => Some(Self::He0435Cross),
            "slacs_einstein_ring" | "slacs" | "einstein_ring" => Some(Self::SlacsEinsteinRing),
            "wfi2033_subhalo" | "wfi2033" | "subhalo" => Some(Self::Wfi2033Subhalo),
            "b1608_double" | "b1608" | "double" => Some(Self::B1608Double),
            _ => None,
        }
    }

    pub fn default_request(self) -> LenstronomyToolkitRequest {
        match self {
            Self::Rxj1131Quad => LenstronomyToolkitRequest {
                preset: Some(self.id().to_string()),
                z_lens: 0.295,
                z_source: 0.654,
                h0_kms_mpc: 73.3,
                omega_m: 0.30,
                theta_e_arcsec: 1.63,
                axis_ratio_q: 0.78,
                lens_pa_deg: -32.0,
                gamma_ext: 0.089,
                gamma_ext_pa_deg: 24.0,
                subhalo_enabled: false,
                subhalo_log10_m200: 9.2,
                subhalo_c200: 18.0,
                subhalo_x_arcsec: 1.15,
                subhalo_y_arcsec: 0.75,
                source_x_arcsec: 0.14,
                source_y_arcsec: -0.06,
                source_r_eff_arcsec: 0.22,
                source_sersic_n: 1.5,
                source_axis_ratio: 0.75,
                source_pa_deg: 20.0,
                fov_half_arcsec: 3.6,
                grid_size: 64,
                engine_mode: None,
                observed_images: None,
                observed_cutout: None,
            },
            Self::He0435Cross => LenstronomyToolkitRequest {
                preset: Some(self.id().to_string()),
                z_lens: 0.454,
                z_source: 1.693,
                h0_kms_mpc: 71.7,
                omega_m: 0.30,
                theta_e_arcsec: 1.22,
                axis_ratio_q: 0.85,
                lens_pa_deg: -12.0,
                gamma_ext: 0.045,
                gamma_ext_pa_deg: 38.0,
                subhalo_enabled: false,
                subhalo_log10_m200: 8.8,
                subhalo_c200: 20.0,
                subhalo_x_arcsec: -0.95,
                subhalo_y_arcsec: 0.65,
                source_x_arcsec: 0.03,
                source_y_arcsec: 0.02,
                source_r_eff_arcsec: 0.16,
                source_sersic_n: 2.0,
                source_axis_ratio: 0.85,
                source_pa_deg: 0.0,
                fov_half_arcsec: 2.8,
                grid_size: 64,
                engine_mode: None,
                observed_images: None,
                observed_cutout: None,
            },
            Self::SlacsEinsteinRing => LenstronomyToolkitRequest {
                preset: Some(self.id().to_string()),
                z_lens: 0.222,
                z_source: 0.609,
                h0_kms_mpc: crate::cosmology::PLANCK18_H0_KMS_MPC,
                omega_m: crate::cosmology::PLANCK18_OMEGA_M,
                theta_e_arcsec: 1.40,
                axis_ratio_q: 0.92,
                lens_pa_deg: 15.0,
                gamma_ext: 0.025,
                gamma_ext_pa_deg: -40.0,
                subhalo_enabled: false,
                subhalo_log10_m200: 9.0,
                subhalo_c200: 16.0,
                subhalo_x_arcsec: 1.25,
                subhalo_y_arcsec: 0.40,
                source_x_arcsec: 0.015,
                source_y_arcsec: 0.010,
                source_r_eff_arcsec: 0.28,
                source_sersic_n: 1.2,
                source_axis_ratio: 0.80,
                source_pa_deg: 35.0,
                fov_half_arcsec: 3.2,
                grid_size: 64,
                engine_mode: None,
                observed_images: None,
                observed_cutout: None,
            },
            Self::Wfi2033Subhalo => LenstronomyToolkitRequest {
                preset: Some(self.id().to_string()),
                z_lens: 0.658,
                z_source: 1.662,
                h0_kms_mpc: 71.6,
                omega_m: 0.30,
                theta_e_arcsec: 1.12,
                axis_ratio_q: 0.80,
                lens_pa_deg: 28.0,
                gamma_ext: 0.105,
                gamma_ext_pa_deg: -18.0,
                subhalo_enabled: true,
                subhalo_log10_m200: 9.7,
                subhalo_c200: 18.0,
                subhalo_x_arcsec: 0.95,
                subhalo_y_arcsec: 0.45,
                source_x_arcsec: 0.09,
                source_y_arcsec: 0.04,
                source_r_eff_arcsec: 0.18,
                source_sersic_n: 1.8,
                source_axis_ratio: 0.78,
                source_pa_deg: -15.0,
                fov_half_arcsec: 2.8,
                grid_size: 64,
                engine_mode: None,
                observed_images: None,
                observed_cutout: None,
            },
            Self::B1608Double => LenstronomyToolkitRequest {
                preset: Some(self.id().to_string()),
                z_lens: 0.630,
                z_source: 1.394,
                h0_kms_mpc: 71.0,
                omega_m: 0.30,
                theta_e_arcsec: 1.05,
                axis_ratio_q: 0.74,
                lens_pa_deg: 50.0,
                gamma_ext: 0.06,
                gamma_ext_pa_deg: -25.0,
                subhalo_enabled: false,
                subhalo_log10_m200: 9.0,
                subhalo_c200: 18.0,
                subhalo_x_arcsec: -0.8,
                subhalo_y_arcsec: -0.6,
                source_x_arcsec: 0.36,
                source_y_arcsec: 0.18,
                source_r_eff_arcsec: 0.20,
                source_sersic_n: 1.5,
                source_axis_ratio: 0.70,
                source_pa_deg: 10.0,
                fov_half_arcsec: 2.8,
                grid_size: 64,
                engine_mode: None,
                observed_images: None,
                observed_cutout: None,
            },
        }
    }
}

/// User-uploaded observed multiple-image astrometry / flux / time-delay entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedLensImage {
    #[serde(default)]
    pub label: String,
    pub x_arcsec: f64,
    pub y_arcsec: f64,
    #[serde(default)]
    pub flux_ratio: Option<f64>,
    #[serde(default)]
    pub time_delay_days: Option<f64>,
}

/// User-uploaded observed 2D lens cutout (from FITS or HDF5).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedLensCutout {
    #[serde(default)]
    pub name: Option<String>,
    pub grid_size: usize,
    #[serde(default)]
    pub fov_half_arcsec: Option<f64>,
    pub pixels: Vec<f64>,
}

/// Residual summary comparing model predictions against uploaded observed lens data.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ObservedLensComparison {
    pub n_observed_images: usize,
    pub matched_images: usize,
    pub astrometric_rms_arcsec: Option<f64>,
    pub time_delay_rms_days: Option<f64>,
    pub cutout_rms_residual: Option<f64>,
    pub cutout_chi2_reduced: Option<f64>,
    pub source_name: Option<String>,
}

/// Request parameters for the `lenstronomy` Strong Lensing Studio.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LenstronomyToolkitRequest {
    #[serde(default)]
    pub preset: Option<String>,
    /// Lens galaxy redshift z_l.
    pub z_lens: f64,
    /// Background source redshift z_s (> z_l).
    pub z_source: f64,
    /// Hubble constant H_0 [km s^-1 Mpc^-1].
    pub h0_kms_mpc: f64,
    /// Flat-LambdaCDM matter density parameter Omega_m.
    pub omega_m: f64,
    /// SIE Einstein radius theta_E [arcsec].
    pub theta_e_arcsec: f64,
    /// SIE projected axis ratio q = b/a in (0.25, 1.0].
    pub axis_ratio_q: f64,
    /// SIE major-axis position angle [deg].
    pub lens_pa_deg: f64,
    /// External shear magnitude gamma_ext.
    pub gamma_ext: f64,
    /// External shear position angle [deg].
    pub gamma_ext_pa_deg: f64,
    /// Include an NFW dark-matter subhalo perturber.
    pub subhalo_enabled: bool,
    /// Subhalo virial mass log10(M_200 / M_sun).
    pub subhalo_log10_m200: f64,
    /// Subhalo NFW concentration c_200.
    pub subhalo_c200: f64,
    /// Subhalo x-offset in image plane [arcsec].
    pub subhalo_x_arcsec: f64,
    /// Subhalo y-offset in image plane [arcsec].
    pub subhalo_y_arcsec: f64,
    /// Source center beta_x [arcsec].
    pub source_x_arcsec: f64,
    /// Source center beta_y [arcsec].
    pub source_y_arcsec: f64,
    /// Sersic source half-light radius R_eff [arcsec].
    pub source_r_eff_arcsec: f64,
    /// Sersic index n.
    pub source_sersic_n: f64,
    /// Sersic source axis ratio q_s.
    pub source_axis_ratio: f64,
    /// Sersic source position angle [deg].
    pub source_pa_deg: f64,
    /// Half-width of the square image-plane field of view [arcsec].
    pub fov_half_arcsec: f64,
    /// Square grid resolution N x N (clamped to 32..=96; 0 is rejected).
    pub grid_size: usize,
    /// Requested execution mode: `"auto"` (default), `"upstream"`, or `"preview"`.
    #[serde(default)]
    pub engine_mode: Option<String>,
    /// Optional uploaded observed multiple-image positions/delays for residual comparison.
    #[serde(default)]
    pub observed_images: Option<Vec<ObservedLensImage>>,
    /// Optional uploaded observed 2D FITS/HDF5 cutout for residual comparison.
    #[serde(default)]
    pub observed_cutout: Option<ObservedLensCutout>,
}

impl Default for LenstronomyToolkitRequest {
    fn default() -> Self {
        LenstronomyPreset::Rxj1131Quad.default_request()
    }
}

/// Read-only status of the local `lenstronomy` Python bridge (never exposes raw host paths).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LenstronomyExternalBridgeStatus {
    pub toolkit: String,
    pub native_engine: String,
    pub native_available: bool,
    pub external_engine: String,
    pub external_available: bool,
    pub python_available: bool,
    pub external_version: Option<String>,
    pub export_format: String,
    pub mode: String,
    pub message: String,
}

/// Cosmological distance and Einstein-scale diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LensingCosmologySummary {
    pub z_lens: f64,
    pub z_source: f64,
    pub h0_kms_mpc: f64,
    pub omega_m: f64,
    pub d_l_mpc: f64,
    pub d_s_mpc: f64,
    pub d_ls_mpc: f64,
    pub d_dt_mpc: f64,
    pub sigma_crit_msun_kpc2: f64,
    pub r_einstein_kpc: f64,
    pub m_einstein_msun: f64,
    pub sigma_v_kms: f64,
    pub subhalo_rs_arcsec: f64,
    pub subhalo_kappa_s: f64,
}

/// Individual solved multiple image of the point source.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LensedImageSolution {
    pub label: String,
    pub x_arcsec: f64,
    pub y_arcsec: f64,
    pub radius_arcsec: f64,
    pub kappa: f64,
    pub gamma: f64,
    pub magnification: f64,
    pub abs_magnification: f64,
    pub flux_ratio_vs_first: f64,
    pub parity: String,
    pub fermat_potential_arcsec2: f64,
    pub delta_fermat_arcsec2: f64,
    pub time_delay_days: f64,
    pub residual_arcsec: f64,
}

/// Point on a critical curve or caustic.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct CurvePoint2D {
    pub x: f64,
    pub y: f64,
}

/// Time-delay vs H_0 cosmography diagnostic curve point.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct H0DelayPoint {
    pub h0_kms_mpc: f64,
    pub d_dt_mpc: f64,
    pub max_delay_days: f64,
    pub second_delay_days: f64,
}

/// Summary KPIs of the strong lensing configuration.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LenstronomySummary {
    pub image_configuration: String,
    pub num_images: usize,
    pub total_magnification: f64,
    pub max_time_delay_days: f64,
    pub max_fermat_diff_arcsec2: f64,
    pub e1_ellipticity: f64,
    pub e2_ellipticity: f64,
    pub gamma1_ext: f64,
    pub gamma2_ext: f64,
    pub peak_convergence: f64,
    pub source_flux_magnification: f64,
}

/// Complete response returned by [`run_lenstronomy_toolkit`] and `POST /api/toolkits/lenstronomy/run`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LenstronomyToolkitResponse {
    pub preset_id: Option<String>,
    pub preset_label: String,
    pub engine_mode: String,
    pub engine_used: String,
    pub engine_label: String,
    pub upstream_version: Option<String>,
    pub fallback_reason: Option<String>,
    pub grid_size: usize,
    pub fov_half_arcsec: f64,
    pub pixel_scale_arcsec: f64,
    pub cosmology: LensingCosmologySummary,
    pub summary: LenstronomySummary,
    pub images: Vec<LensedImageSolution>,
    pub tangential_critical: Vec<CurvePoint2D>,
    pub radial_critical: Vec<CurvePoint2D>,
    pub tangential_caustic: Vec<CurvePoint2D>,
    pub radial_caustic: Vec<CurvePoint2D>,
    pub h0_delay_curve: Vec<H0DelayPoint>,
    /// Flattened N x N row-major (y from -fov to +fov, x from -fov to +fov) lensed Sersic image.
    pub lensed_image: Vec<f64>,
    /// Flattened N x N convergence map kappa(x, y).
    pub convergence_map: Vec<f64>,
    /// Flattened N x N signed magnification map mu(x, y) clamped to [-100, 100].
    pub magnification_map: Vec<f64>,
    /// Flattened N x N Fermat potential map tau(x, y) - tau_min [arcsec^2].
    pub fermat_potential_map: Vec<f64>,
    /// Flattened N x N deflection magnitude |alpha(x, y)| [arcsec].
    pub deflection_mag_map: Vec<f64>,
    /// Optional comparison against uploaded observed positions or 2D cutout.
    #[serde(default)]
    pub observed_comparison: Option<ObservedLensComparison>,
    /// Reproducible Python script using `lenstronomy`.
    pub run_lenstronomy_py: String,
    /// Canonical BibTeX citations.
    pub bibtex: String,
}

/// Local lensing field quantities at a single sky coordinate (x, y) [arcsec].
#[derive(Debug, Clone, Copy)]
pub struct LensEval {
    pub psi: f64,
    pub alpha_x: f64,
    pub alpha_y: f64,
    pub kappa: f64,
    pub gamma1: f64,
    pub gamma2: f64,
}

impl LensEval {
    #[inline]
    pub fn gamma_mag(self) -> f64 {
        self.gamma1.hypot(self.gamma2)
    }

    #[inline]
    pub fn det_jacobian(self) -> f64 {
        let one_minus_k = 1.0 - self.kappa;
        one_minus_k * one_minus_k - (self.gamma1 * self.gamma1 + self.gamma2 * self.gamma2)
    }

    #[inline]
    pub fn lambda_t(self) -> f64 {
        1.0 - self.kappa - self.gamma_mag()
    }

    #[inline]
    pub fn lambda_r(self) -> f64 {
        1.0 - self.kappa + self.gamma_mag()
    }

    #[inline]
    pub fn signed_magnification(self) -> f64 {
        let det = self.det_jacobian();
        if det.abs() < 1.0e-6 {
            if det >= 0.0 {
                1.0e6
            } else {
                -1.0e6
            }
        } else {
            1.0 / det
        }
    }
}

/// Internal validated & precomputed composite mass model.
#[derive(Debug, Clone)]
struct CompositeLensModel {
    theta_e: f64,
    q2: f64,
    half_b_sie: f64,
    is_sis: bool,
    f_sie: f64,
    b_over_f: f64,
    cos_pa: f64,
    sin_pa: f64,
    cos_2pa: f64,
    sin_2pa: f64,
    gamma1_ext: f64,
    gamma2_ext: f64,
    subhalo_active: bool,
    subhalo_x: f64,
    subhalo_y: f64,
    subhalo_inv_rs: f64,
    subhalo_two_ks: f64,
    subhalo_two_ks_rs2: f64,
    subhalo_four_ks_rs: f64,
}

impl CompositeLensModel {
    #[allow(clippy::too_many_arguments)]
    fn new(
        theta_e: f64,
        q: f64,
        pa_rad: f64,
        gamma1_ext: f64,
        gamma2_ext: f64,
        subhalo_enabled: bool,
        subhalo_x: f64,
        subhalo_y: f64,
        subhalo_rs_arcsec: f64,
        subhalo_kappa_s: f64,
    ) -> Self {
        let q2 = q * q;
        let b_sie = theta_e * q.sqrt();
        let is_sis = (1.0 - q).abs() < 1.0e-4;
        let f_sie = if is_sis { 0.0 } else { (1.0 - q2).sqrt() };
        let b_over_f = if is_sis { 0.0 } else { b_sie / f_sie };
        let (sin_pa, cos_pa) = pa_rad.sin_cos();
        let (sin_2pa, cos_2pa) = (2.0 * pa_rad).sin_cos();
        let subhalo_active =
            subhalo_enabled && subhalo_kappa_s > 0.0 && subhalo_rs_arcsec > 1.0e-6;
        let subhalo_inv_rs = if subhalo_active {
            1.0 / subhalo_rs_arcsec
        } else {
            0.0
        };
        let subhalo_two_ks = 2.0 * subhalo_kappa_s;
        let subhalo_two_ks_rs2 = subhalo_two_ks * subhalo_rs_arcsec * subhalo_rs_arcsec;
        let subhalo_four_ks_rs = 4.0 * subhalo_kappa_s * subhalo_rs_arcsec;

        Self {
            theta_e,
            q2,
            half_b_sie: 0.5 * b_sie,
            is_sis,
            f_sie,
            b_over_f,
            cos_pa,
            sin_pa,
            cos_2pa,
            sin_2pa,
            gamma1_ext,
            gamma2_ext,
            subhalo_active,
            subhalo_x,
            subhalo_y,
            subhalo_inv_rs,
            subhalo_two_ks,
            subhalo_two_ks_rs2,
            subhalo_four_ks_rs,
        }
    }

    /// Evaluate potential, deflection, convergence, and shear at sky position `(x, y)` [arcsec].
    #[inline]
    fn eval(&self, x: f64, y: f64) -> LensEval {
        // 1. SIE component (Kormann, Schneider & Bartelmann 1994; lenstronomy intermediate-axis convention)
        let xp = x * self.cos_pa + y * self.sin_pa;
        let yp = -x * self.sin_pa + y * self.cos_pa;
        let s2 = 1.0e-8; // 1e-4 arcsec core softening to prevent 0/0 at origin
        let xp2 = xp * xp;
        let yp2 = yp * yp;
        let psi_r = (self.q2 * (xp2 + s2) + yp2 + s2).sqrt();
        let inv_psi_r = 1.0 / psi_r;
        let r2 = xp2 + yp2 + s2;
        let inv_r2 = 1.0 / r2;

        let (ax_p, ay_p) = if self.is_sis {
            // Exact SIS limit
            let fac = self.theta_e / r2.sqrt();
            (fac * xp, fac * yp)
        } else {
            let f_inv_psi = self.f_sie * inv_psi_r;
            let ax = self.b_over_f * (f_inv_psi * xp).atan();
            let arg_y = (f_inv_psi * yp).clamp(-1.0 + 1.0e-12, 1.0 - 1.0e-12);
            let ay = self.b_over_f * arg_y.atanh();
            (ax, ay)
        };

        let psi_sie = xp * ax_p + yp * ay_p;
        let kappa_sie = self.half_b_sie * inv_psi_r;
        let kappa_over_r2 = kappa_sie * inv_r2;
        // Exact SIE shear in principal frame: gamma1' = kappa * (y'^2 - x'^2) / r^2, gamma2' = -2 kappa x' y' / r^2
        let g1_p = kappa_over_r2 * (yp2 - xp2);
        let g2_p = -2.0 * kappa_over_r2 * xp * yp;

        // Rotate deflection & shear back to sky frame
        let ax_sie = ax_p * self.cos_pa - ay_p * self.sin_pa;
        let ay_sie = ax_p * self.sin_pa + ay_p * self.cos_pa;
        let g1_sie = g1_p * self.cos_2pa - g2_p * self.sin_2pa;
        let g2_sie = g1_p * self.sin_2pa + g2_p * self.cos_2pa;

        // 2. External shear component
        let psi_ext = 0.5 * self.gamma1_ext * (x * x - y * y) + self.gamma2_ext * x * y;
        let ax_ext = self.gamma1_ext * x + self.gamma2_ext * y;
        let ay_ext = self.gamma2_ext * x - self.gamma1_ext * y;

        let mut psi = psi_sie + psi_ext;
        let mut alpha_x = ax_sie + ax_ext;
        let mut alpha_y = ay_sie + ay_ext;
        let mut kappa = kappa_sie;
        let mut gamma1 = g1_sie + self.gamma1_ext;
        let mut gamma2 = g2_sie + self.gamma2_ext;

        // 3. Optional NFW subhalo perturber (Wright & Brainerd 2000)
        if self.subhalo_active {
            let dx = x - self.subhalo_x;
            let dy = y - self.subhalo_y;
            let dx2 = dx * dx;
            let dy2 = dy * dy;
            let dr2 = dx2 + dy2 + 1.0e-10;
            let dr = dr2.sqrt();
            let inv_dr = 1.0 / dr;
            let inv_dr2 = 1.0 / dr2;
            let u = (dr * self.subhalo_inv_rs).max(1.0e-5);
            let inv_u = 1.0 / u;
            let (f_u, h_u, g_pot) = nfw_lensing_kernels(u);

            let psi_nfw = self.subhalo_two_ks_rs2 * g_pot;
            let alpha_over_dr = (self.subhalo_four_ks_rs * h_u * inv_u) * inv_dr;
            let kappa_nfw = self.subhalo_two_ks * f_u;
            let gamma_t_nfw = self.subhalo_two_ks * (2.0 * h_u * inv_u * inv_u - f_u);

            psi += psi_nfw;
            alpha_x += alpha_over_dr * dx;
            alpha_y += alpha_over_dr * dy;
            kappa += kappa_nfw;
            // Tangential shear around (subhalo_x, subhalo_y):
            // gamma1 = -gamma_t cos(2 phi), gamma2 = -gamma_t sin(2 phi)
            let gt_over_dr2 = gamma_t_nfw * inv_dr2;
            gamma1 -= gt_over_dr2 * (dx2 - dy2);
            gamma2 -= gt_over_dr2 * (2.0 * dx * dy);
        }

        LensEval {
            psi,
            alpha_x,
            alpha_y,
            kappa,
            gamma1,
            gamma2,
        }
    }

    /// Fast deflection-only evaluation `(alpha_x, alpha_y)` for ray-shooting, coarse image search,
    /// and caustic mapping where potential, convergence, and shear are not needed.
    #[inline]
    fn eval_deflection(&self, x: f64, y: f64) -> (f64, f64) {
        let xp = x * self.cos_pa + y * self.sin_pa;
        let yp = -x * self.sin_pa + y * self.cos_pa;
        let s2 = 1.0e-8;
        let xp2 = xp * xp;
        let yp2 = yp * yp;

        let (ax_p, ay_p) = if self.is_sis {
            let fac = self.theta_e / (xp2 + yp2 + s2).sqrt();
            (fac * xp, fac * yp)
        } else {
            let inv_psi_r = 1.0 / (self.q2 * (xp2 + s2) + yp2 + s2).sqrt();
            let f_inv_psi = self.f_sie * inv_psi_r;
            let ax = self.b_over_f * (f_inv_psi * xp).atan();
            let arg_y = (f_inv_psi * yp).clamp(-1.0 + 1.0e-12, 1.0 - 1.0e-12);
            let ay = self.b_over_f * arg_y.atanh();
            (ax, ay)
        };

        let mut alpha_x =
            (ax_p * self.cos_pa - ay_p * self.sin_pa) + (self.gamma1_ext * x + self.gamma2_ext * y);
        let mut alpha_y =
            (ax_p * self.sin_pa + ay_p * self.cos_pa) + (self.gamma2_ext * x - self.gamma1_ext * y);

        if self.subhalo_active {
            let dx = x - self.subhalo_x;
            let dy = y - self.subhalo_y;
            let dr = (dx * dx + dy * dy + 1.0e-10).sqrt();
            let u = (dr * self.subhalo_inv_rs).max(1.0e-5);
            let h_u = nfw_h_kernel(u);
            let alpha_over_dr = (self.subhalo_four_ks_rs * h_u) / (u * dr);
            alpha_x += alpha_over_dr * dx;
            alpha_y += alpha_over_dr * dy;
        }

        (alpha_x, alpha_y)
    }
}

/// Deflection-only Wright & Brainerd (2000) NFW kernel `h(u)`.
#[inline]
fn nfw_h_kernel(u: f64) -> f64 {
    let ln_half_u = (0.5 * u).ln();
    if (u - 1.0).abs() < 1.0e-4 {
        let du = u - 1.0;
        return ln_half_u + 1.0 - (2.0 / 3.0) * du + (7.0 / 15.0) * (du * du);
    }
    let u2_m1 = u * u - 1.0;
    let inv_u = 1.0 / u;
    if u < 1.0 {
        ln_half_u + inv_u.acosh() / (-u2_m1).sqrt()
    } else {
        ln_half_u + inv_u.acos() / u2_m1.sqrt()
    }
}

/// Exact Wright & Brainerd (2000) NFW dimensionless kernels `(f(u), h(u), g_pot(u))`
/// with smooth analytic limits around `u = 1` so there is never a `0/0` singularity.
#[inline]
fn nfw_lensing_kernels(u: f64) -> (f64, f64, f64) {
    let ln_half_u = (0.5 * u).ln();
    let ln2 = ln_half_u * ln_half_u;
    if (u - 1.0).abs() < 1.0e-4 {
        let du = u - 1.0;
        let du2 = du * du;
        let f_u = (1.0 / 3.0) - 0.4 * du + (13.0 / 35.0) * du2;
        let h_u = ln_half_u + 1.0 - (2.0 / 3.0) * du + (7.0 / 15.0) * du2;
        let g_pot = ln2 + 2.0 * du - (5.0 / 3.0) * du2;
        return (f_u, h_u, g_pot);
    }
    let u2 = u * u;
    let u2_m1 = u2 - 1.0;
    let inv_u = 1.0 / u;
    if u < 1.0 {
        let s = (-u2_m1).sqrt();
        let ac = inv_u.acosh();
        let big_f = ac / s;
        let f_u = (1.0 - big_f) / u2_m1;
        let h_u = ln_half_u + big_f;
        let g_pot = ln2 - ac * ac;
        (f_u, h_u, g_pot)
    } else {
        let s = u2_m1.sqrt();
        let ac = inv_u.acos();
        let big_f = ac / s;
        let f_u = (1.0 - big_f) / u2_m1;
        let h_u = ln_half_u + big_f;
        let g_pot = ln2 + ac * ac;
        (f_u, h_u, g_pot)
    }
}

/// Comoving line-of-sight distance chi(z) [Mpc] in flat LambdaCDM via composite Simpson quadrature.
fn comoving_distance_mpc(z: f64, h0_kms_mpc: f64, omega_m: f64) -> f64 {
    if z <= 0.0 || !z.is_finite() {
        return 0.0;
    }
    let omega_l = 1.0 - omega_m;
    let n = 128usize;
    let dz = z / (n as f64);
    let inv_e = |zp: f64| -> f64 {
        let zp1 = 1.0 + zp;
        let e2 = omega_m * zp1 * zp1 * zp1 + omega_l;
        1.0 / e2.max(1.0e-12).sqrt()
    };
    let mut sum = inv_e(0.0) + inv_e(z);
    for i in 1..n {
        let zp = (i as f64) * dz;
        sum += if i % 2 == 0 { 2.0 } else { 4.0 } * inv_e(zp);
    }
    let dh_mpc = C_LIGHT_KMS / h0_kms_mpc;
    dh_mpc * (dz / 3.0) * sum
}

/// Compute flat-LambdaCDM angular diameter distances, time-delay distance, and NFW scale parameters.
fn compute_cosmology(
    z_l: f64,
    z_s: f64,
    h0: f64,
    omega_m: f64,
    theta_e_arcsec: f64,
    subhalo_log10_m200: f64,
    subhalo_c200: f64,
) -> LensingCosmologySummary {
    let chi_l = comoving_distance_mpc(z_l, h0, omega_m);
    let chi_s = comoving_distance_mpc(z_s, h0, omega_m);
    let d_l_mpc = chi_l / (1.0 + z_l);
    let d_s_mpc = chi_s / (1.0 + z_s);
    let d_ls_mpc = ((chi_s - chi_l).max(1.0e-6)) / (1.0 + z_s);
    let d_dt_mpc = (1.0 + z_l) * d_l_mpc * d_s_mpc / d_ls_mpc;

    // Critical surface mass density Sigma_crit = c^2 / (4 pi G) * D_s / (D_l D_ls) [Msun / kpc^2]
    let d_l_kpc = d_l_mpc * 1.0e3;
    let d_s_kpc = d_s_mpc * 1.0e3;
    let d_ls_kpc = d_ls_mpc * 1.0e3;
    let sigma_crit_msun_kpc2 =
        (C_LIGHT_KMS * C_LIGHT_KMS / (4.0 * PI * G_KPC_KMS2_MSUN)) * (d_s_kpc / (d_l_kpc * d_ls_kpc));

    let theta_e_rad = theta_e_arcsec * RAD_PER_ARCSEC;
    let r_einstein_kpc = theta_e_rad * d_l_kpc;
    let m_einstein_msun = PI * r_einstein_kpc * r_einstein_kpc * sigma_crit_msun_kpc2;
    let sigma_v_kms = C_LIGHT_KMS * ((theta_e_rad * d_s_mpc) / (4.0 * PI * d_ls_mpc)).sqrt();

    // NFW subhalo scale radius & characteristic convergence at lens redshift z_l
    let h = h0 / 100.0;
    let ez2 = omega_m * (1.0 + z_l).powi(3) + (1.0 - omega_m);
    let rho_crit_zl_msun_mpc3 = RHO_CRIT_H100_MSUN_MPC3 * h * h * ez2;
    let m200 = 10.0_f64.powf(subhalo_log10_m200);
    let r200_mpc = (3.0 * m200 / (4.0 * PI * 200.0 * rho_crit_zl_msun_mpc3)).cbrt();
    let rs_mpc = r200_mpc / subhalo_c200;
    let rs_kpc = rs_mpc * 1.0e3;
    let subhalo_rs_arcsec = (rs_mpc / d_l_mpc) * ARCSEC_PER_RAD;

    let delta_c = (200.0 / 3.0) * subhalo_c200.powi(3)
        / ((1.0 + subhalo_c200).ln() - subhalo_c200 / (1.0 + subhalo_c200));
    let rho_s_msun_kpc3 = delta_c * (rho_crit_zl_msun_mpc3 * 1.0e-9);
    let subhalo_kappa_s = (rho_s_msun_kpc3 * rs_kpc) / sigma_crit_msun_kpc2;

    LensingCosmologySummary {
        z_lens: z_l,
        z_source: z_s,
        h0_kms_mpc: h0,
        omega_m,
        d_l_mpc,
        d_s_mpc,
        d_ls_mpc,
        d_dt_mpc,
        sigma_crit_msun_kpc2,
        r_einstein_kpc,
        m_einstein_msun,
        sigma_v_kms,
        subhalo_rs_arcsec,
        subhalo_kappa_s,
    }
}

/// Physical time-delay conversion factor [days / (Mpc * arcsec^2)].
#[inline]
fn time_delay_days_per_mpc_arcsec2() -> f64 {
    (METERS_PER_MPC / (C_LIGHT_MS * SECONDS_PER_DAY)) * RAD_PER_ARCSEC * RAD_PER_ARCSEC
}

/// Convert axis ratio `q` and position angle `pa_deg` to lenstronomy `(e1, e2)` ellipticity.
pub fn q_pa_to_e1_e2(q: f64, pa_deg: f64) -> (f64, f64) {
    let q_c = q.clamp(0.25, 1.0);
    let mag = (1.0 - q_c) / (1.0 + q_c);
    let two_phi = 2.0 * pa_deg.to_radians();
    (mag * two_phi.cos(), mag * two_phi.sin())
}

/// Precomputed elliptical Sersic profile parameters hoisted outside the 2D pixel loop.
#[derive(Debug, Clone, Copy)]
struct SersicProfile {
    sx: f64,
    sy: f64,
    inv_r_eff: f64,
    inv_r_eff2: f64,
    inv_n: f64,
    half_inv_n: f64,
    b_n: f64,
    q_s: f64,
    inv_q_s: f64,
    cos_pa: f64,
    sin_pa: f64,
}

impl SersicProfile {
    fn new(sx: f64, sy: f64, r_eff: f64, n: f64, q_s: f64, pa_rad: f64) -> Self {
        let (sin_pa, cos_pa) = pa_rad.sin_cos();
        // Ciotti & Bertin (1999) asymptotic approximation for b_n
        let b_n = (2.0 * n - 1.0 / 3.0 + 4.0 / (405.0 * n) + 46.0 / (25515.0 * n * n)).max(0.05);
        let inv_r_eff = 1.0 / r_eff;
        let inv_n = 1.0 / n;
        Self {
            sx,
            sy,
            inv_r_eff,
            inv_r_eff2: inv_r_eff * inv_r_eff,
            inv_n,
            half_inv_n: 0.5 * inv_n,
            b_n,
            q_s,
            inv_q_s: 1.0 / q_s,
            cos_pa,
            sin_pa,
        }
    }

    /// Evaluate elliptical Sersic surface brightness at source-plane position `(bx, by)`.
    #[inline]
    fn eval(&self, bx: f64, by: f64) -> f64 {
        let dx = bx - self.sx;
        let dy = by - self.sy;
        let xp = dx * self.cos_pa + dy * self.sin_pa;
        let yp = -dx * self.sin_pa + dy * self.cos_pa;
        let r_ell_sq = self.q_s * xp * xp + self.inv_q_s * yp * yp;
        let r_pow = if (self.inv_n - 1.0).abs() < 1.0e-12 {
            (r_ell_sq.sqrt() * self.inv_r_eff).max(1.0e-6)
        } else if (self.inv_n - 0.5).abs() < 1.0e-12 {
            (r_ell_sq.sqrt() * self.inv_r_eff).max(1.0e-6).sqrt()
        } else if (self.inv_n - 2.0).abs() < 1.0e-12 {
            (r_ell_sq * self.inv_r_eff2).max(1.0e-12)
        } else {
            (r_ell_sq * self.inv_r_eff2).max(1.0e-12).powf(self.half_inv_n)
        };
        (-self.b_n * (r_pow - 1.0)).exp()
    }
}

/// Extract zero-crossing contour points of a 2D scalar field `field` on an `n x n` grid.
fn extract_zero_contour(field: &[f64], n: usize, fov: f64) -> Vec<CurvePoint2D> {
    let mut pts = Vec::with_capacity(n * 4);
    let step = (2.0 * fov) / ((n - 1) as f64);
    for iy in 0..(n - 1) {
        let y0 = -fov + (iy as f64) * step;
        let row0 = iy * n;
        let row1 = row0 + n;
        for ix in 0..(n - 1) {
            let x0 = -fov + (ix as f64) * step;
            let v00 = field[row0 + ix];
            let v10 = field[row0 + ix + 1];
            let v01 = field[row1 + ix];

            if (v00 <= 0.0 && v10 > 0.0) || (v00 > 0.0 && v10 <= 0.0) {
                let t = -v00 / (v10 - v00);
                if t.is_finite() {
                    pts.push(CurvePoint2D {
                        x: x0 + t.clamp(0.0, 1.0) * step,
                        y: y0,
                    });
                }
            }
            if (v00 <= 0.0 && v01 > 0.0) || (v00 > 0.0 && v01 <= 0.0) {
                let t = -v00 / (v01 - v00);
                if t.is_finite() {
                    pts.push(CurvePoint2D {
                        x: x0,
                        y: y0 + t.clamp(0.0, 1.0) * step,
                    });
                }
            }
        }
        // Right boundary edge (ix = n - 1)
        let v0 = field[row0 + n - 1];
        let v1 = field[row1 + n - 1];
        if (v0 <= 0.0 && v1 > 0.0) || (v0 > 0.0 && v1 <= 0.0) {
            let t = -v0 / (v1 - v0);
            if t.is_finite() {
                pts.push(CurvePoint2D {
                    x: fov,
                    y: y0 + t.clamp(0.0, 1.0) * step,
                });
            }
        }
    }
    // Top boundary edge (iy = n - 1)
    let top_row = (n - 1) * n;
    for ix in 0..(n - 1) {
        let x0 = -fov + (ix as f64) * step;
        let v0 = field[top_row + ix];
        let v1 = field[top_row + ix + 1];
        if (v0 <= 0.0 && v1 > 0.0) || (v0 > 0.0 && v1 <= 0.0) {
            let t = -v0 / (v1 - v0);
            if t.is_finite() {
                pts.push(CurvePoint2D {
                    x: x0 + t.clamp(0.0, 1.0) * step,
                    y: fov,
                });
            }
        }
    }
    pts
}

/// Collect local minima of `|theta - alpha(theta) - beta|^2` on a square mesh over `[-half_win, +half_win]`.
fn collect_mesh_seeds(
    model: &CompositeLensModel,
    beta_x: f64,
    beta_y: f64,
    half_win: f64,
    search_n: usize,
    seeds: &mut Vec<(f64, f64)>,
) {
    let step = (2.0 * half_win) / ((search_n - 1) as f64);
    let mut err2_grid = vec![0.0_f64; search_n * search_n];
    for iy in 0..search_n {
        let y = -half_win + (iy as f64) * step;
        let row = iy * search_n;
        for ix in 0..search_n {
            let x = -half_win + (ix as f64) * step;
            let (ax, ay) = model.eval_deflection(x, y);
            let rx = (x - ax) - beta_x;
            let ry = (y - ay) - beta_y;
            err2_grid[row + ix] = rx * rx + ry * ry;
        }
    }

    let err2_thresh = (2.5 * step) * (2.5 * step);
    for iy in 1..(search_n - 1) {
        let row_prev = (iy - 1) * search_n;
        let row = iy * search_n;
        let row_next = (iy + 1) * search_n;
        for ix in 1..(search_n - 1) {
            let c = err2_grid[row + ix];
            if c > err2_thresh {
                continue;
            }
            if err2_grid[row_prev + ix - 1] >= c
                && err2_grid[row_prev + ix] >= c
                && err2_grid[row_prev + ix + 1] >= c
                && err2_grid[row + ix - 1] >= c
                && err2_grid[row + ix + 1] >= c
                && err2_grid[row_next + ix - 1] >= c
                && err2_grid[row_next + ix] >= c
                && err2_grid[row_next + ix + 1] >= c
            {
                let x = -half_win + (ix as f64) * step;
                let y = -half_win + (iy as f64) * step;
                seeds.push((x, y));
            }
        }
    }
}

/// Solve the lens equation `theta - alpha(theta) = beta` for all point-source multiple images.
fn solve_multiple_images(
    model: &CompositeLensModel,
    beta_x: f64,
    beta_y: f64,
    fov: f64,
    d_dt_mpc: f64,
) -> Vec<LensedImageSolution> {
    let search_n = 72usize;
    let beta_r = beta_x.hypot(beta_y);
    // Adaptive inner window scaled to theta_E so small-theta_E / large-FOV quads are never dropped.
    let inner_fov = (2.5 * model.theta_e).max(beta_r + 1.5 * model.theta_e);
    let outer_fov = fov.max(model.theta_e * 2.4);

    let mut seeds: Vec<(f64, f64)> = Vec::with_capacity(32);
    collect_mesh_seeds(model, beta_x, beta_y, inner_fov, search_n, &mut seeds);
    if outer_fov > inner_fov * 1.15 {
        collect_mesh_seeds(model, beta_x, beta_y, outer_fov, search_n, &mut seeds);
    }

    // Polish each seed via damped 2D Newton-Raphson with exact analytical Jacobian,
    // carrying the accepted line-search LensEval forward to avoid redundant evals.
    let bound_fov = outer_fov.max(inner_fov) * 1.5;
    let max_nr_step = (0.35 * model.theta_e).clamp(0.08, 0.35);
    let core_cut_r = (0.03 * model.theta_e).clamp(0.004, 0.03);
    let dup_tol = (0.025 * model.theta_e).clamp(0.005, 0.025);
    let mut roots: Vec<(f64, f64, f64, LensEval)> = Vec::with_capacity(8);
    for (sx, sy) in seeds {
        let mut x = sx;
        let mut y = sy;
        let mut ev = model.eval(x, y);
        let mut fx = (x - ev.alpha_x) - beta_x;
        let mut fy = (y - ev.alpha_y) - beta_y;
        let mut res = fx.hypot(fy);
        let mut best_res = res;
        for _ in 0..32 {
            if res < 1.0e-7 {
                break;
            }
            // Jacobian A = [[1 - k - g1, -g2], [-g2, 1 - k + g1]]
            let a11 = 1.0 - ev.kappa - ev.gamma1;
            let a12 = -ev.gamma2;
            let a22 = 1.0 - ev.kappa + ev.gamma1;
            let det = a11 * a22 - a12 * a12;
            if det.abs() < 1.0e-8 || !det.is_finite() {
                break;
            }
            let inv_det = 1.0 / det;
            let dx = (a22 * fx - a12 * fy) * inv_det;
            let dy = (-a12 * fx + a11 * fy) * inv_det;
            let step_len = dx.hypot(dy);
            let scale = if step_len > max_nr_step {
                max_nr_step / step_len
            } else {
                1.0
            };

            // Backtracking line search
            let mut alpha_ls = 1.0;
            let mut accepted = false;
            for _ in 0..6 {
                let nx = x - alpha_ls * scale * dx;
                let ny = y - alpha_ls * scale * dy;
                if nx.abs() > bound_fov || ny.abs() > bound_fov {
                    alpha_ls *= 0.5;
                    continue;
                }
                let nev = model.eval(nx, ny);
                let nfx = (nx - nev.alpha_x) - beta_x;
                let nfy = (ny - nev.alpha_y) - beta_y;
                let nres = nfx.hypot(nfy);
                if nres < res {
                    x = nx;
                    y = ny;
                    ev = nev;
                    fx = nfx;
                    fy = nfy;
                    res = nres;
                    best_res = nres;
                    accepted = true;
                    break;
                }
                alpha_ls *= 0.5;
            }
            if !accepted {
                break;
            }
        }

        if best_res < 1.5e-3 && x.is_finite() && y.is_finite() {
            // Filter out infinitely demagnified central cusp artifact of singular SIE
            if (x * x + y * y) < (core_cut_r * core_cut_r) && ev.signed_magnification().abs() < 0.05
            {
                continue;
            }
            let duplicate = roots.iter().any(|&(rx, ry, _, _)| {
                let dx = rx - x;
                let dy = ry - y;
                dx * dx + dy * dy < (dup_tol * dup_tol)
            });
            if !duplicate {
                roots.push((x, y, best_res, ev));
            }
        }
    }

    // Build image structs, sort by Fermat potential (earliest arrival = Image A)
    let mut raw_images: Vec<(f64, LensedImageSolution)> = roots
        .into_iter()
        .map(|(x, y, res, ev)| {
            let tau = 0.5 * ((x - beta_x).powi(2) + (y - beta_y).powi(2)) - ev.psi;
            let mu = ev.signed_magnification().clamp(-500.0, 500.0);
            let lt = ev.lambda_t();
            let lr = ev.lambda_r();
            let parity = if lt > 0.0 && lr > 0.0 {
                "minimum"
            } else if lt < 0.0 && lr < 0.0 {
                "maximum"
            } else {
                "saddle"
            };
            (
                tau,
                LensedImageSolution {
                    label: String::new(),
                    x_arcsec: x,
                    y_arcsec: y,
                    radius_arcsec: x.hypot(y),
                    kappa: ev.kappa,
                    gamma: ev.gamma_mag(),
                    magnification: mu,
                    abs_magnification: mu.abs(),
                    flux_ratio_vs_first: 1.0,
                    parity: parity.to_string(),
                    fermat_potential_arcsec2: tau,
                    delta_fermat_arcsec2: 0.0,
                    time_delay_days: 0.0,
                    residual_arcsec: res,
                },
            )
        })
        .collect();

    raw_images.sort_by(|a, b| a.0.total_cmp(&b.0));

    let labels = ["A", "B", "C", "D", "E", "F", "G", "H"];
    let tau_0 = raw_images.first().map(|(t, _)| *t).unwrap_or(0.0);
    let mu_0 = raw_images
        .first()
        .map(|(_, img)| img.abs_magnification.max(1.0e-6))
        .unwrap_or(1.0);
    let dt_factor = d_dt_mpc * time_delay_days_per_mpc_arcsec2();

    raw_images
        .into_iter()
        .enumerate()
        .take(labels.len())
        .map(|(idx, (tau, mut img))| {
            img.label = labels[idx].to_string();
            img.delta_fermat_arcsec2 = (tau - tau_0).max(0.0);
            img.time_delay_days = img.delta_fermat_arcsec2 * dt_factor;
            img.flux_ratio_vs_first = img.abs_magnification / mu_0;
            img
        })
        .collect()
}

/// Sanitize any string identifier to safe `[A-Za-z0-9_-]` for code export.
pub fn sanitize_identifier(raw: &str, fallback: &str) -> String {
    let cleaned: String = raw
        .chars()
        .filter(|c| c.is_ascii_alphanumeric() || matches!(c, '_' | '-'))
        .take(48)
        .collect();
    if cleaned.is_empty() {
        fallback.to_string()
    } else {
        cleaned
    }
}

/// Generate a reproducible `run_lenstronomy.py` script matching the active configuration.
fn build_run_lenstronomy_script(
    req: &LenstronomyToolkitRequest,
    preset_tag: &str,
    cosmo: &LensingCosmologySummary,
    e1: f64,
    e2: f64,
    g1: f64,
    g2: f64,
) -> String {
    let safe_tag = sanitize_identifier(preset_tag, "custom_lens");
    let mut s = String::with_capacity(2048);
    let _ = writeln!(s, "#!/usr/bin/env python3");
    let _ = writeln!(
        s,
        "# Reproducible lenstronomy Strong Lensing Script (HaloSight Dual-Engine Export)"
    );
    let _ = writeln!(s, "# Configuration: {safe_tag}");
    let _ = writeln!(
        s,
        "# Reference: Birrer & Amara (2018), PDU 22, 189; Birrer et al. (2021), JOSS 6, 3283"
    );
    let _ = writeln!(s, "import numpy as np");
    let _ = writeln!(s, "from astropy.cosmology import FlatLambdaCDM");
    let _ = writeln!(s, "from lenstronomy.LensModel.lens_model import LensModel");
    let _ = writeln!(
        s,
        "from lenstronomy.LensModel.Solver.lens_equation_solver import LensEquationSolver"
    );
    let _ = writeln!(s, "from lenstronomy.LightModel.light_model import LightModel\n");

    let _ = writeln!(s, "# 1. Flat-LambdaCDM Cosmology");
    let _ = writeln!(
        s,
        "z_lens, z_source = {:.4}, {:.4}",
        req.z_lens, req.z_source
    );
    let _ = writeln!(
        s,
        "cosmo = FlatLambdaCDM(H0={:.2}, Om0={:.4})",
        req.h0_kms_mpc, req.omega_m
    );
    let _ = writeln!(
        s,
        "D_l = cosmo.angular_diameter_distance(z_lens).value  # {:.1} Mpc",
        cosmo.d_l_mpc
    );
    let _ = writeln!(
        s,
        "D_s = cosmo.angular_diameter_distance(z_source).value  # {:.1} Mpc",
        cosmo.d_s_mpc
    );
    let _ = writeln!(
        s,
        "D_ls = cosmo.angular_diameter_distance_z1z2(z_lens, z_source).value  # {:.1} Mpc",
        cosmo.d_ls_mpc
    );
    let _ = writeln!(
        s,
        "D_dt = (1.0 + z_lens) * D_l * D_s / D_ls  # {:.1} Mpc\n",
        cosmo.d_dt_mpc
    );

    let _ = writeln!(s, "# 2. Composite Mass Model (SIE + SHEAR{})", if req.subhalo_enabled { " + NFW Subhalo" } else { "" });
    if req.subhalo_enabled {
        let _ = writeln!(s, "lens_model_list = ['SIE', 'SHEAR', 'NFW']");
    } else {
        let _ = writeln!(s, "lens_model_list = ['SIE', 'SHEAR']");
    }
    let _ = writeln!(s, "kwargs_lens = [");
    let _ = writeln!(
        s,
        "    {{'theta_E': {:.4}, 'e1': {:.5}, 'e2': {:.5}, 'center_x': 0.0, 'center_y': 0.0}},",
        req.theta_e_arcsec, e1, e2
    );
    let _ = writeln!(
        s,
        "    {{'gamma1': {:.5}, 'gamma2': {:.5}, 'ra_0': 0.0, 'dec_0': 0.0}},",
        g1, g2
    );
    if req.subhalo_enabled {
        let alpha_rs = 4.0 * cosmo.subhalo_kappa_s * cosmo.subhalo_rs_arcsec * (1.0 - (2.0_f64).ln());
        let _ = writeln!(
            s,
            "    {{'Rs': {:.5}, 'alpha_Rs': {:.5}, 'center_x': {:.4}, 'center_y': {:.4}}},",
            cosmo.subhalo_rs_arcsec, alpha_rs, req.subhalo_x_arcsec, req.subhalo_y_arcsec
        );
    }
    let _ = writeln!(s, "]");
    let _ = writeln!(
        s,
        "lens_model = LensModel(lens_model_list=lens_model_list, z_lens=z_lens, z_source=z_source, cosmo=cosmo)\n"
    );

    let _ = writeln!(s, "# 3. Solve Multiple Images & Time Delays");
    let _ = writeln!(s, "solver = LensEquationSolver(lens_model)");
    let _ = writeln!(
        s,
        "beta_x, beta_y = {:.4}, {:.4}",
        req.source_x_arcsec, req.source_y_arcsec
    );
    let search_window = (2.0 * req.fov_half_arcsec).max(4.8 * req.theta_e_arcsec);
    let min_dist = (req.theta_e_arcsec * 0.12).clamp(0.01, 0.05);
    let _ = writeln!(
        s,
        "x_img, y_img = solver.image_position_from_source(beta_x, beta_y, kwargs_lens, min_distance={:.3}, search_window={:.2})",
        min_dist, search_window
    );
    let _ = writeln!(
        s,
        "t_days = lens_model.arrival_time(x_img, y_img, kwargs_lens) if len(x_img) > 0 else np.array([])"
    );
    let _ = writeln!(
        s,
        "mag = lens_model.magnification(x_img, y_img, kwargs_lens) if len(x_img) > 0 else np.array([])"
    );
    let _ = writeln!(
        s,
        "dt_days = np.round(t_days - np.min(t_days), 2) if len(x_img) > 0 else np.array([])"
    );
    let _ = writeln!(
        s,
        "print('Solved images:', len(x_img), 'Delta_t [days]:', dt_days)\n"
    );

    let (se1, se2) = q_pa_to_e1_e2(req.source_axis_ratio, req.source_pa_deg);
    let _ = writeln!(s, "# 4. Ray-Traced Elliptical Sersic Source");
    let _ = writeln!(s, "source_model = LightModel(['SERSIC_ELLIPSE'])");
    let _ = writeln!(
        s,
        "kwargs_source = [{{'amp': 1.0, 'R_sersic': {:.4}, 'n_sersic': {:.3}, 'e1': {:.5}, 'e2': {:.5}, 'center_x': beta_x, 'center_y': beta_y}}]",
        req.source_r_eff_arcsec, req.source_sersic_n, se1, se2
    );
    let _ = writeln!(
        s,
        "grid = np.linspace({:.3}, {:.3}, {})",
        -req.fov_half_arcsec, req.fov_half_arcsec, req.grid_size
    );
    let _ = writeln!(s, "xx, yy = np.meshgrid(grid, grid)");
    let _ = writeln!(
        s,
        "bx, by = lens_model.ray_shooting(xx.ravel(), yy.ravel(), kwargs_lens)"
    );
    let _ = writeln!(
        s,
        "lensed_image = source_model.surface_brightness(bx, by, kwargs_source).reshape(xx.shape)"
    );
    s
}

/// Validate a finite numeric field and return a clean error if NaN/Inf.
fn require_finite(name: &str, v: f64) -> Result<f64, String> {
    if !v.is_finite() {
        Err(format!("Parameter '{name}' must be a finite number."))
    } else {
        Ok(v)
    }
}

/// Strictly validate all physical domain bounds for a [`LenstronomyToolkitRequest`].
///
/// Rejects unphysical values (`z_lens <= 0`, `z_source <= z_lens`, `theta_e_arcsec <= 0`,
/// `axis_ratio_q <= 0 || > 1`, `omega_m <= 0 || > 1`, `h0_kms_mpc <= 0`, `grid_size == 0`, etc.)
/// instead of silently clamping them to `200 OK`.
pub fn validate_lenstronomy_request(
    raw_req: &LenstronomyToolkitRequest,
) -> Result<(Option<LenstronomyPreset>, LenstronomyToolkitRequest), String> {
    let resolved_preset = match raw_req.preset.as_deref() {
        Some(raw) if !raw.trim().is_empty() => match LenstronomyPreset::from_name(raw) {
            Some(p) => Some(p),
            None => {
                return Err(format!("Unsupported lenstronomy preset '{raw}'"));
            }
        },
        _ => None,
    };

    let z_lens = require_finite("z_lens", raw_req.z_lens)?;
    if z_lens <= 0.0 || z_lens > 10.0 {
        return Err(format!(
            "Parameter 'z_lens' must be in (0, 10], got {z_lens}."
        ));
    }
    let z_source = require_finite("z_source", raw_req.z_source)?;
    if z_source <= z_lens || z_source > 20.0 {
        return Err(format!(
            "Parameter 'z_source' must satisfy z_lens < z_source <= 20 (got z_lens={z_lens}, z_source={z_source})."
        ));
    }
    let h0_kms_mpc = require_finite("h0_kms_mpc", raw_req.h0_kms_mpc)?;
    if h0_kms_mpc <= 0.0 || h0_kms_mpc > 200.0 {
        return Err(format!(
            "Parameter 'h0_kms_mpc' must be in (0, 200], got {h0_kms_mpc}."
        ));
    }
    let omega_m = require_finite("omega_m", raw_req.omega_m)?;
    if omega_m <= 0.0 || omega_m > 1.0 {
        return Err(format!(
            "Parameter 'omega_m' must be in (0, 1], got {omega_m}."
        ));
    }
    let theta_e_arcsec = require_finite("theta_e_arcsec", raw_req.theta_e_arcsec)?;
    if theta_e_arcsec <= 0.0 || theta_e_arcsec > 20.0 {
        return Err(format!(
            "Parameter 'theta_e_arcsec' must be in (0, 20], got {theta_e_arcsec}."
        ));
    }
    let axis_ratio_q = require_finite("axis_ratio_q", raw_req.axis_ratio_q)?;
    if axis_ratio_q <= 0.0 || axis_ratio_q > 1.0 {
        return Err(format!(
            "Parameter 'axis_ratio_q' must be in (0, 1], got {axis_ratio_q}."
        ));
    }
    let lens_pa_deg = require_finite("lens_pa_deg", raw_req.lens_pa_deg)?.clamp(-180.0, 180.0);
    let gamma_ext = require_finite("gamma_ext", raw_req.gamma_ext)?;
    if gamma_ext < 0.0 || gamma_ext >= 1.0 {
        return Err(format!(
            "Parameter 'gamma_ext' must be in [0, 1), got {gamma_ext}."
        ));
    }
    let gamma_ext_pa_deg =
        require_finite("gamma_ext_pa_deg", raw_req.gamma_ext_pa_deg)?.clamp(-180.0, 180.0);
    let subhalo_log10_m200 =
        require_finite("subhalo_log10_m200", raw_req.subhalo_log10_m200)?.clamp(5.0, 13.0);
    let subhalo_c200 = require_finite("subhalo_c200", raw_req.subhalo_c200)?;
    if subhalo_c200 <= 0.0 {
        return Err(format!(
            "Parameter 'subhalo_c200' must be strictly positive, got {subhalo_c200}."
        ));
    }
    let subhalo_x_arcsec =
        require_finite("subhalo_x_arcsec", raw_req.subhalo_x_arcsec)?.clamp(-10.0, 10.0);
    let subhalo_y_arcsec =
        require_finite("subhalo_y_arcsec", raw_req.subhalo_y_arcsec)?.clamp(-10.0, 10.0);
    let source_x_arcsec =
        require_finite("source_x_arcsec", raw_req.source_x_arcsec)?.clamp(-10.0, 10.0);
    let source_y_arcsec =
        require_finite("source_y_arcsec", raw_req.source_y_arcsec)?.clamp(-10.0, 10.0);
    let source_r_eff_arcsec = require_finite("source_r_eff_arcsec", raw_req.source_r_eff_arcsec)?;
    if source_r_eff_arcsec <= 0.0 {
        return Err(format!(
            "Parameter 'source_r_eff_arcsec' must be strictly positive, got {source_r_eff_arcsec}."
        ));
    }
    let source_sersic_n = require_finite("source_sersic_n", raw_req.source_sersic_n)?;
    if source_sersic_n <= 0.0 || source_sersic_n > 10.0 {
        return Err(format!(
            "Parameter 'source_sersic_n' must be in (0, 10], got {source_sersic_n}."
        ));
    }
    let source_axis_ratio = require_finite("source_axis_ratio", raw_req.source_axis_ratio)?;
    if source_axis_ratio <= 0.0 || source_axis_ratio > 1.0 {
        return Err(format!(
            "Parameter 'source_axis_ratio' must be in (0, 1], got {source_axis_ratio}."
        ));
    }
    let source_pa_deg =
        require_finite("source_pa_deg", raw_req.source_pa_deg)?.clamp(-180.0, 180.0);
    let fov_half_arcsec = require_finite("fov_half_arcsec", raw_req.fov_half_arcsec)?;
    if fov_half_arcsec <= 0.0 || fov_half_arcsec > 30.0 {
        return Err(format!(
            "Parameter 'fov_half_arcsec' must be in (0, 30], got {fov_half_arcsec}."
        ));
    }
    if raw_req.grid_size == 0 {
        return Err("Parameter 'grid_size' must be a positive integer.".to_string());
    }
    let grid_size = raw_req.grid_size.clamp(32, 96);

    if let Some(ref mode) = raw_req.engine_mode {
        let m = mode.trim().to_ascii_lowercase();
        if !m.is_empty() && !matches!(m.as_str(), "auto" | "upstream" | "preview") {
            return Err(format!(
                "Parameter 'engine_mode' must be 'auto', 'upstream', or 'preview', got '{mode}'."
            ));
        }
    }

    let req = LenstronomyToolkitRequest {
        preset: resolved_preset.map(|p| p.id().to_string()),
        z_lens,
        z_source,
        h0_kms_mpc,
        omega_m,
        theta_e_arcsec,
        axis_ratio_q: axis_ratio_q.clamp(0.20, 1.0),
        lens_pa_deg,
        gamma_ext: gamma_ext.clamp(0.0, 0.5),
        gamma_ext_pa_deg,
        subhalo_enabled: raw_req.subhalo_enabled,
        subhalo_log10_m200,
        subhalo_c200: subhalo_c200.clamp(2.0, 60.0),
        subhalo_x_arcsec,
        subhalo_y_arcsec,
        source_x_arcsec,
        source_y_arcsec,
        source_r_eff_arcsec: source_r_eff_arcsec.clamp(0.01, 5.0),
        source_sersic_n: source_sersic_n.clamp(0.3, 8.0),
        source_axis_ratio: source_axis_ratio.clamp(0.20, 1.0),
        source_pa_deg,
        fov_half_arcsec: fov_half_arcsec.clamp(0.5, 20.0),
        grid_size,
        engine_mode: raw_req.engine_mode.clone(),
        observed_images: raw_req.observed_images.clone(),
        observed_cutout: raw_req.observed_cutout.clone(),
    };
    Ok((resolved_preset, req))
}

/// Generate the reproducible `run_lenstronomy.py` script for a validated request.
pub fn generate_run_lenstronomy_script(
    req: &LenstronomyToolkitRequest,
    preset_tag: &str,
    cosmo: &LensingCosmologySummary,
) -> String {
    let (e1, e2) = q_pa_to_e1_e2(req.axis_ratio_q, req.lens_pa_deg);
    let (ext_sin, ext_cos) = (2.0 * req.gamma_ext_pa_deg.to_radians()).sin_cos();
    let gamma1_ext = req.gamma_ext * ext_cos;
    let gamma2_ext = req.gamma_ext * ext_sin;
    build_run_lenstronomy_script(req, preset_tag, cosmo, e1, e2, gamma1_ext, gamma2_ext)
}

/// Compare solved multiple images and normalized lensed image against optional uploaded observed data.
fn compare_observed_data(
    images: &[LensedImageSolution],
    lensed_image: &[f64],
    grid_size: usize,
    observed_images: Option<&[ObservedLensImage]>,
    observed_cutout: Option<&ObservedLensCutout>,
) -> Option<ObservedLensComparison> {
    let has_imgs = observed_images.map(|v| !v.is_empty()).unwrap_or(false);
    let has_cutout = observed_cutout
        .map(|c| !c.pixels.is_empty() && c.grid_size >= 4)
        .unwrap_or(false);
    if !has_imgs && !has_cutout {
        return None;
    }

    let mut n_observed_images = 0usize;
    let mut matched_images = 0usize;
    let mut astrometric_rms_arcsec = None;
    let mut time_delay_rms_days = None;

    if let Some(obs_imgs) = observed_images.filter(|v| !v.is_empty()) {
        n_observed_images = obs_imgs.len();
        if !images.is_empty() {
            let mut pos_sq = Vec::with_capacity(obs_imgs.len());
            let mut dt_sq = Vec::new();
            for obs in obs_imgs {
                if !obs.x_arcsec.is_finite() || !obs.y_arcsec.is_finite() {
                    continue;
                }
                if let Some(nearest) = images.iter().min_by(|a, b| {
                    let da = (a.x_arcsec - obs.x_arcsec).powi(2) + (a.y_arcsec - obs.y_arcsec).powi(2);
                    let db = (b.x_arcsec - obs.x_arcsec).powi(2) + (b.y_arcsec - obs.y_arcsec).powi(2);
                    da.total_cmp(&db)
                }) {
                    let d2 = (nearest.x_arcsec - obs.x_arcsec).powi(2)
                        + (nearest.y_arcsec - obs.y_arcsec).powi(2);
                    pos_sq.push(d2);
                    if let Some(obs_dt) = obs.time_delay_days.filter(|v| v.is_finite()) {
                        dt_sq.push((nearest.time_delay_days - obs_dt).powi(2));
                    }
                }
            }
            matched_images = pos_sq.len();
            if !pos_sq.is_empty() {
                astrometric_rms_arcsec =
                    Some((pos_sq.iter().sum::<f64>() / pos_sq.len() as f64).sqrt());
            }
            if !dt_sq.is_empty() {
                time_delay_rms_days = Some((dt_sq.iter().sum::<f64>() / dt_sq.len() as f64).sqrt());
            }
        }
    }

    let mut cutout_rms_residual = None;
    let mut cutout_chi2_reduced = None;
    let mut source_name = None;

    if let Some(cut) = observed_cutout.filter(|c| c.grid_size >= 4 && c.pixels.len() == c.grid_size * c.grid_size) {
        source_name = cut.name.clone();
        let obs_n = cut.grid_size;
        let mut resampled = vec![0.0_f64; grid_size * grid_size];
        let mut peak = 0.0_f64;
        for iy in 0..grid_size {
            let fy = (iy as f64) * ((obs_n - 1) as f64) / ((grid_size - 1).max(1) as f64);
            let y0 = (fy.floor() as usize).min(obs_n - 1);
            let y1 = (y0 + 1).min(obs_n - 1);
            let wy = fy - y0 as f64;
            for ix in 0..grid_size {
                let fx = (ix as f64) * ((obs_n - 1) as f64) / ((grid_size - 1).max(1) as f64);
                let x0 = (fx.floor() as usize).min(obs_n - 1);
                let x1 = (x0 + 1).min(obs_n - 1);
                let wx = fx - x0 as f64;
                let v00 = cut.pixels[y0 * obs_n + x0];
                let v10 = cut.pixels[y0 * obs_n + x1];
                let v01 = cut.pixels[y1 * obs_n + x0];
                let v11 = cut.pixels[y1 * obs_n + x1];
                let val = v00 * (1.0 - wy) * (1.0 - wx)
                    + v10 * (1.0 - wy) * wx
                    + v01 * wy * (1.0 - wx)
                    + v11 * wy * wx;
                let clean = if val.is_finite() { val } else { 0.0 };
                if clean.abs() > peak {
                    peak = clean.abs();
                }
                resampled[iy * grid_size + ix] = clean;
            }
        }
        if peak > 0.0 {
            let mut sq_sum = 0.0_f64;
            let mut border = Vec::with_capacity(grid_size * 4);
            for iy in 0..grid_size {
                for ix in 0..grid_size {
                    let idx = iy * grid_size + ix;
                    let norm_obs = resampled[idx] / peak;
                    if iy == 0 || iy == grid_size - 1 || ix == 0 || ix == grid_size - 1 {
                        border.push(norm_obs);
                    }
                    let d = norm_obs - lensed_image[idx];
                    sq_sum += d * d;
                }
            }
            let mean_sq = sq_sum / (resampled.len() as f64);
            cutout_rms_residual = Some(mean_sq.sqrt());
            let mean_b = border.iter().sum::<f64>() / (border.len().max(1) as f64);
            let var_b = border
                .iter()
                .map(|v| (v - mean_b).powi(2))
                .sum::<f64>()
                / (border.len().max(1) as f64);
            let sigma = var_b.sqrt().max(0.02);
            cutout_chi2_reduced = Some(mean_sq / (sigma * sigma));
        }
    }

    Some(ObservedLensComparison {
        n_observed_images,
        matched_images,
        astrometric_rms_arcsec,
        time_delay_rms_days,
        cutout_rms_residual,
        cutout_chi2_reduced,
        source_name,
    })
}

/// Run the built-in Rust Analytical Preview `lenstronomy` strong gravitational lensing engine.
///
/// Strictly validates `preset` and physical parameter bounds (rejects non-finite or
/// out-of-domain values with `Err(...)`).
pub fn run_lenstronomy_toolkit(
    raw_req: &LenstronomyToolkitRequest,
) -> Result<LenstronomyToolkitResponse, String> {
    let (resolved_preset, req) = validate_lenstronomy_request(raw_req)?;

    let cosmo = compute_cosmology(
        req.z_lens,
        req.z_source,
        req.h0_kms_mpc,
        req.omega_m,
        req.theta_e_arcsec,
        req.subhalo_log10_m200,
        req.subhalo_c200,
    );

    let pa_rad = req.lens_pa_deg.to_radians();
    let (ext_sin, ext_cos) = (2.0 * req.gamma_ext_pa_deg.to_radians()).sin_cos();
    let gamma1_ext = req.gamma_ext * ext_cos;
    let gamma2_ext = req.gamma_ext * ext_sin;
    let (e1, e2) = q_pa_to_e1_e2(req.axis_ratio_q, req.lens_pa_deg);

    let model = CompositeLensModel::new(
        req.theta_e_arcsec,
        req.axis_ratio_q,
        pa_rad,
        gamma1_ext,
        gamma2_ext,
        req.subhalo_enabled,
        req.subhalo_x_arcsec,
        req.subhalo_y_arcsec,
        cosmo.subhalo_rs_arcsec,
        cosmo.subhalo_kappa_s,
    );

    // Evaluate 2D image-plane grids
    let n = req.grid_size;
    let total_px = n * n;
    let step = (2.0 * req.fov_half_arcsec) / ((n - 1) as f64);
    let sersic = SersicProfile::new(
        req.source_x_arcsec,
        req.source_y_arcsec,
        req.source_r_eff_arcsec,
        req.source_sersic_n,
        req.source_axis_ratio,
        req.source_pa_deg.to_radians(),
    );

    let mut lensed_image = vec![0.0_f64; total_px];
    let mut convergence_map = vec![0.0_f64; total_px];
    let mut magnification_map = vec![0.0_f64; total_px];
    let mut fermat_potential_map = vec![0.0_f64; total_px];
    let mut deflection_mag_map = vec![0.0_f64; total_px];
    let mut lambda_t_grid = vec![0.0_f64; total_px];
    let mut lambda_r_grid = vec![0.0_f64; total_px];

    let mut fermat_min = f64::INFINITY;
    let mut peak_convergence = 0.0_f64;
    let mut max_sb = 0.0_f64;
    let mut lensed_flux_sum = 0.0_f64;

    for iy in 0..n {
        let y = -req.fov_half_arcsec + (iy as f64) * step;
        let dy_s = y - req.source_y_arcsec;
        let dy_s2 = dy_s * dy_s;
        let row = iy * n;
        for ix in 0..n {
            let x = -req.fov_half_arcsec + (ix as f64) * step;
            let idx = row + ix;
            let ev = model.eval(x, y);
            let bx = x - ev.alpha_x;
            let by = y - ev.alpha_y;

            let sb_lensed = sersic.eval(bx, by);
            if sb_lensed > max_sb {
                max_sb = sb_lensed;
            }

            let dx_s = x - req.source_x_arcsec;
            let tau = 0.5 * (dx_s * dx_s + dy_s2) - ev.psi;
            if tau < fermat_min {
                fermat_min = tau;
            }
            if ev.kappa > peak_convergence {
                peak_convergence = ev.kappa;
            }

            // Share gamma^2 and |gamma| across det_jacobian, lambda_t, and lambda_r
            let one_minus_k = 1.0 - ev.kappa;
            let g2 = ev.gamma1 * ev.gamma1 + ev.gamma2 * ev.gamma2;
            let g_mag = g2.sqrt();
            let det = one_minus_k * one_minus_k - g2;
            let signed_mu = if det.abs() < 1.0e-6 {
                if det >= 0.0 {
                    1.0e6
                } else {
                    -1.0e6
                }
            } else {
                1.0 / det
            };

            lensed_image[idx] = sb_lensed;
            lensed_flux_sum += sb_lensed;
            convergence_map[idx] = ev.kappa.min(15.0);
            magnification_map[idx] = signed_mu.clamp(-100.0, 100.0);
            fermat_potential_map[idx] = tau;
            deflection_mag_map[idx] = (ev.alpha_x * ev.alpha_x + ev.alpha_y * ev.alpha_y).sqrt();
            lambda_t_grid[idx] = one_minus_k - g_mag;
            lambda_r_grid[idx] = one_minus_k + g_mag;
        }
    }

    // Source-centered sub-grid integration for unlensed Sersic flux so magnification
    // is insensitive to sub-pixel source shifts when R_eff < pixel_scale_arcsec.
    let sub_n = 65usize;
    let sub_half = req
        .fov_half_arcsec
        .min((6.0 * req.source_r_eff_arcsec).max(0.5));
    let sub_step = (2.0 * sub_half) / ((sub_n - 1) as f64);
    let mut sub_sum = 0.0_f64;
    for iy in 0..sub_n {
        let by = req.source_y_arcsec - sub_half + (iy as f64) * sub_step;
        for ix in 0..sub_n {
            let bx = req.source_x_arcsec - sub_half + (ix as f64) * sub_step;
            sub_sum += sersic.eval(bx, by);
        }
    }
    let unlensed_flux_sum = sub_sum * (sub_step * sub_step) / (step * step).max(1.0e-12);

    for t in &mut fermat_potential_map {
        *t = (*t - fermat_min).max(0.0);
    }

    // Normalize lensed image peak to 1.0 for clean display while keeping total flux magnification exact
    let inv_max_sb = 1.0 / max_sb.max(1.0e-12);
    for px in &mut lensed_image {
        *px *= inv_max_sb;
    }

    // Extract tangential critical curve & caustic
    let tangential_critical = extract_zero_contour(&lambda_t_grid, n, req.fov_half_arcsec);
    let tangential_caustic: Vec<CurvePoint2D> = tangential_critical
        .iter()
        .map(|p| {
            let (ax, ay) = model.eval_deflection(p.x, p.y);
            CurvePoint2D {
                x: p.x - ax,
                y: p.y - ay,
            }
        })
        .collect();

    // Compute singular SIE radial cut / pseudo-caustic analytically at r = eps around the origin
    // so it is always non-empty and independent of grid parity (even 64x64 vs odd 65x65).
    let eps_cut = (1.0e-4 * req.theta_e_arcsec).max(1.0e-5);
    let n_cut = 96usize;
    let mut radial_critical = Vec::with_capacity(n_cut);
    let mut radial_caustic = Vec::with_capacity(n_cut);
    for i in 0..n_cut {
        let phi = (2.0 * PI * (i as f64)) / (n_cut as f64);
        let (s_phi, c_phi) = phi.sin_cos();
        let rx = eps_cut * c_phi;
        let ry = eps_cut * s_phi;
        // Isothermal deflection is the same at every radius, except inside the 1e-4 arcsec softening of the model.
        let (ax, ay) = model.eval_deflection(100.0 * rx, 100.0 * ry);
        radial_critical.push(CurvePoint2D { x: rx, y: ry });
        radial_caustic.push(CurvePoint2D {
            x: rx - ax,
            y: ry - ay,
        });
    }
    // Append any smooth radial critical contour away from the SIE core (e.g. NFW perturber)
    let core_excl = (2.0 * step).max(0.05);
    for p in extract_zero_contour(&lambda_r_grid, n, req.fov_half_arcsec) {
        if p.x.hypot(p.y) > core_excl {
            let (ax, ay) = model.eval_deflection(p.x, p.y);
            radial_critical.push(p);
            radial_caustic.push(CurvePoint2D {
                x: p.x - ax,
                y: p.y - ay,
            });
        }
    }

    // Solve point-source multiple images & Fermat time delays
    let images = solve_multiple_images(
        &model,
        req.source_x_arcsec,
        req.source_y_arcsec,
        req.fov_half_arcsec,
        cosmo.d_dt_mpc,
    );

    let num_images = images.len();
    let total_magnification: f64 = images.iter().map(|img| img.abs_magnification).sum();
    let max_fermat_diff_arcsec2 = images
        .last()
        .map(|img| img.delta_fermat_arcsec2)
        .unwrap_or(0.0);
    let second_fermat_diff_arcsec2 = images
        .get(1)
        .map(|img| img.delta_fermat_arcsec2)
        .unwrap_or(0.0);
    let max_time_delay_days = images.last().map(|img| img.time_delay_days).unwrap_or(0.0);

    let src_offset = req.source_x_arcsec.hypot(req.source_y_arcsec);
    let image_configuration = match num_images {
        n_img if n_img >= 4 => {
            if src_offset < 0.06 * req.theta_e_arcsec {
                "Einstein Cross / Ring Quad".to_string()
            } else {
                "Quadruple Image (Cusp / Fold)".to_string()
            }
        }
        3 => "Triple Image (Perturbed)".to_string(),
        2 => "Double Image".to_string(),
        1 => "Single Magnified Image".to_string(),
        _ => "Weakly Lensed".to_string(),
    };

    // H_0 time-delay cosmography curve: D_dt(H_0) = D_dt(H_0_ref) * (H_0_ref / H_0)
    let dt_factor_unit = time_delay_days_per_mpc_arcsec2();
    let h0_delay_curve: Vec<H0DelayPoint> = (0..=15)
        .map(|i| {
            let h0_val = 55.0 + (i as f64) * 2.0; // 55..85 km/s/Mpc
            let d_dt = cosmo.d_dt_mpc * (req.h0_kms_mpc / h0_val);
            H0DelayPoint {
                h0_kms_mpc: h0_val,
                d_dt_mpc: d_dt,
                max_delay_days: max_fermat_diff_arcsec2 * d_dt * dt_factor_unit,
                second_delay_days: second_fermat_diff_arcsec2 * d_dt * dt_factor_unit,
            }
        })
        .collect();

    let source_flux_magnification = if unlensed_flux_sum > 1.0e-12 {
        (lensed_flux_sum / unlensed_flux_sum).clamp(0.1, 200.0)
    } else {
        total_magnification.max(1.0)
    };

    let preset_label = resolved_preset
        .map(|p| p.label().to_string())
        .unwrap_or_else(|| "Custom Strong Lens".to_string());
    let preset_tag = resolved_preset.map(|p| p.id()).unwrap_or("custom_lens");
    let run_lenstronomy_py =
        build_run_lenstronomy_script(&req, preset_tag, &cosmo, e1, e2, gamma1_ext, gamma2_ext);

    let observed_comparison = compare_observed_data(
        &images,
        &lensed_image,
        n,
        req.observed_images.as_deref(),
        req.observed_cutout.as_ref(),
    );

    Ok(LenstronomyToolkitResponse {
        preset_id: req.preset,
        preset_label,
        engine_mode: "analytical_preview".to_string(),
        engine_used: "builtin_rust".to_string(),
        engine_label: "Analytical Preview (Built-in Rust SIE + Shear + NFW)".to_string(),
        upstream_version: None,
        fallback_reason: None,
        grid_size: n,
        fov_half_arcsec: req.fov_half_arcsec,
        pixel_scale_arcsec: step,
        cosmology: cosmo,
        summary: LenstronomySummary {
            image_configuration,
            num_images,
            total_magnification,
            max_time_delay_days,
            max_fermat_diff_arcsec2,
            e1_ellipticity: e1,
            e2_ellipticity: e2,
            gamma1_ext,
            gamma2_ext,
            peak_convergence,
            source_flux_magnification,
        },
        images,
        tangential_critical,
        radial_critical,
        tangential_caustic,
        radial_caustic,
        h0_delay_curve,
        lensed_image,
        convergence_map,
        magnification_map,
        fermat_potential_map,
        deflection_mag_map,
        observed_comparison,
        run_lenstronomy_py,
        bibtex: LENSTRONOMY_BIBTEX.to_string(),
    })
}

use crate::text_util::sanitize_version_string;

/// Probe a single Python candidate within the shared deadline, killing and reaping on timeout.
fn probe_candidate_bounded(candidate: &str, deadline: Instant) -> Option<(bool, Option<String>)> {
    const PROBE_CODE: &str = concat!(
        "import sys\n",
        "_out = sys.stdout\n",
        "sys.stdout = sys.stderr\n",
        "import lenstronomy\n",
        "_out.write(str(getattr(lenstronomy, '__version__', 'installed')) + '\\n')\n",
        "_out.flush()\n"
    );
    let mut cmd = Command::new(candidate);
    cmd.args(["-c", PROBE_CODE]);
    let output = crate::subprocess_probe::run_bounded_command_until(
        &mut cmd,
        deadline,
        crate::subprocess_probe::DEFAULT_PROBE_MAX_STDOUT_BYTES,
        0,
    )
    .ok()?;
    if output.status.success() {
        let out = String::from_utf8_lossy(&output.stdout);
        return Some((
            true,
            sanitize_version_string(&out).or_else(|| Some("installed".to_string())),
        ));
    }
    // Python launched, but `lenstronomy` is not installed.
    Some((false, None))
}

fn probe_local_lenstronomy_with_python_uncached(
    extra_python: Option<&str>,
) -> LenstronomyExternalBridgeStatus {
    let deadline = Instant::now() + PROBE_TOTAL_BUDGET;
    let mut candidates: Vec<String> = Vec::new();
    if let Some(py) = extra_python.map(str::trim).filter(|s| !s.is_empty()) {
        candidates.push(py.to_string());
    }
    if let Ok(envs_dir) = std::env::var("CGS_ENVS_DIR") {
        let trimmed = envs_dir.trim();
        if !trimmed.is_empty() {
            for rel in ["dyn/bin/python", "dyn/bin/python3", "dyn/Scripts/python.exe"] {
                let p = std::path::Path::new(trimmed).join(rel);
                if p.is_file() {
                    let s = p.to_string_lossy().into_owned();
                    if !candidates.iter().any(|c| c == &s) {
                        candidates.push(s);
                    }
                }
            }
        }
    }
    if let Ok(py) = std::env::var("CGS_PYTHON") {
        let trimmed = py.trim();
        if !trimmed.is_empty() && !candidates.iter().any(|c| c == trimmed) {
            candidates.push(trimmed.to_string());
        }
    }
    for name in ["python3", "python"] {
        if !candidates.iter().any(|c| c == name) {
            candidates.push(name.to_string());
        }
    }

    let mut python_available = false;
    for cand in &candidates {
        if Instant::now() >= deadline {
            break;
        }
        if let Some((has_lenstronomy, ver)) = probe_candidate_bounded(cand, deadline) {
            python_available = true;
            if has_lenstronomy {
                let version_label = ver.clone().unwrap_or_else(|| "installed".to_string());
                return LenstronomyExternalBridgeStatus {
                    toolkit: "lenstronomy".to_string(),
                    native_engine: "Analytical Preview (Built-in Rust SIE + Shear + NFW)".to_string(),
                    native_available: true,
                    external_engine: "lenstronomy (Python)".to_string(),
                    external_available: true,
                    python_available: true,
                    external_version: ver,
                    export_format: "run_lenstronomy.py".to_string(),
                    mode: "upstream".to_string(),
                    message: format!(
                        "Upstream lenstronomy {version_label} ready; /api/toolkits/lenstronomy/run executes real upstream lenstronomy."
                    ),
                };
            }
        }
    }

    LenstronomyExternalBridgeStatus {
        toolkit: "lenstronomy".to_string(),
        native_engine: "Analytical Preview (Built-in Rust SIE + Shear + NFW)".to_string(),
        native_available: true,
        external_engine: "lenstronomy (Python)".to_string(),
        external_available: false,
        python_available,
        external_version: None,
        export_format: "run_lenstronomy.py".to_string(),
        mode: "analytical_preview".to_string(),
        message: if python_available {
            "Managed dyn/lenstronomy env not installed; running Analytical Preview (Built-in Rust) with run_lenstronomy.py export."
                .to_string()
        } else {
            "Running Analytical Preview (Built-in Rust); install the managed dyn env or pip install lenstronomy for upstream execution."
                .to_string()
        },
    }
}

/// Probe `lenstronomy` using an explicit managed-env Python path (if installed) plus standard fallbacks.
pub fn detect_local_lenstronomy_bridge_with_python(
    extra_python: Option<&str>,
) -> LenstronomyExternalBridgeStatus {
    probe_local_lenstronomy_with_python_uncached(extra_python)
}

static LENSTRONOMY_PROBE_CACHE: OnceLock<Mutex<Option<(Instant, LenstronomyExternalBridgeStatus)>>> =
    OnceLock::new();

/// Cached (`OnceLock` + 60 s TTL), shared-deadline (`<= 2.5 s`) read-only local `lenstronomy`
/// bridge detector. Never exposes `sys.executable` or raw host filesystem paths.
pub fn detect_local_lenstronomy_bridge() -> LenstronomyExternalBridgeStatus {
    let cache = LENSTRONOMY_PROBE_CACHE.get_or_init(|| Mutex::new(None));
    if let Ok(guard) = cache.lock() {
        if let Some((captured_at, ref status)) = *guard {
            if captured_at.elapsed() < PROBE_CACHE_TTL {
                return status.clone();
            }
        }
    }
    let fresh = probe_local_lenstronomy_with_python_uncached(None);
    if let Ok(mut guard) = cache.lock() {
        *guard = Some((Instant::now(), fresh.clone()));
    }
    fresh
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn sis_limit_matches_exact_analytical_deflection_and_magnification() {
        // Pure SIS (q = 1, gamma_ext = 0, no subhalo): |alpha| = theta_E, kappa = theta_E/(2r),
        // two images for |beta| < theta_E at theta_+/- = beta +/- theta_E with mu_+/- = 1 +/- theta_E/|beta|.
        let mut req = LenstronomyPreset::SlacsEinsteinRing.default_request();
        req.preset = None;
        req.theta_e_arcsec = 1.5;
        req.axis_ratio_q = 1.0;
        req.gamma_ext = 0.0;
        req.subhalo_enabled = false;
        req.source_x_arcsec = 0.5;
        req.source_y_arcsec = 0.0;
        req.grid_size = 48;

        let resp = run_lenstronomy_toolkit(&req).expect("SIS solve must succeed");
        assert_eq!(resp.images.len(), 2, "SIS with |beta| < theta_E yields 2 images");

        // Earliest arrival is outer positive-parity image at x = +2.0, mu = 1 + 1.5/0.5 = +4.0
        let img_a = &resp.images[0];
        let img_b = &resp.images[1];
        assert!((img_a.x_arcsec - 2.0).abs() < 1.0e-3, "got {}", img_a.x_arcsec);
        assert!(img_a.y_arcsec.abs() < 1.0e-3);
        assert!((img_a.magnification - 4.0).abs() < 5.0e-2, "got {}", img_a.magnification);
        assert_eq!(img_a.parity, "minimum");

        // Second arrival is inner saddle image at x = -1.0, mu = 1 - 1.5/0.5 = -2.0
        assert!((img_b.x_arcsec + 1.0).abs() < 1.0e-3, "got {}", img_b.x_arcsec);
        assert!((img_b.magnification + 2.0).abs() < 5.0e-2, "got {}", img_b.magnification);
        assert_eq!(img_b.parity, "saddle");

        // Analytical SIS Fermat potential difference: Delta_tau = 2 * theta_E * |beta| = 1.5 arcsec^2
        assert!(
            (img_b.delta_fermat_arcsec2 - 1.5).abs() < 5.0e-3,
            "expected Delta_tau = 1.5, got {}",
            img_b.delta_fermat_arcsec2
        );
    }

    #[test]
    fn rxj1131_and_he0435_presets_produce_quad_images_and_positive_time_delays() {
        for preset in [LenstronomyPreset::Rxj1131Quad, LenstronomyPreset::He0435Cross] {
            let req = preset.default_request();
            let resp = run_lenstronomy_toolkit(&req).expect("quad preset must succeed");
            assert_eq!(
                resp.images.len(),
                4,
                "preset {} should produce 4 images, got {}",
                preset.id(),
                resp.images.len()
            );
            assert!(resp.summary.total_magnification > 8.0);
            assert!(resp.summary.max_time_delay_days > 1.0);
            assert!(!resp.tangential_critical.is_empty());
            assert!(!resp.tangential_caustic.is_empty());
            // Arrival times are monotonically non-decreasing
            for w in resp.images.windows(2) {
                assert!(w[1].time_delay_days >= w[0].time_delay_days);
            }
        }
    }

    #[test]
    fn time_delay_scales_inversely_with_h0() {
        let mut req_low = LenstronomyPreset::Rxj1131Quad.default_request();
        req_low.h0_kms_mpc = 60.0;
        let mut req_high = req_low.clone();
        req_high.h0_kms_mpc = 80.0;

        let r_low = run_lenstronomy_toolkit(&req_low).unwrap();
        let r_high = run_lenstronomy_toolkit(&req_high).unwrap();

        let ratio = r_low.summary.max_time_delay_days / r_high.summary.max_time_delay_days;
        let expected = 80.0 / 60.0;
        assert!(
            (ratio - expected).abs() < 1.0e-6,
            "Delta_t must scale strictly as 1/H_0: got {ratio}, expected {expected}"
        );
    }

    #[test]
    fn nfw_subhalo_increases_convergence_and_perturbs_deflection() {
        let mut base_req = LenstronomyPreset::Wfi2033Subhalo.default_request();
        base_req.subhalo_enabled = false;
        let base_resp = run_lenstronomy_toolkit(&base_req).unwrap();

        let mut sub_req = base_req.clone();
        sub_req.subhalo_enabled = true;
        let sub_resp = run_lenstronomy_toolkit(&sub_req).unwrap();

        let sum_kappa_base: f64 = base_resp.convergence_map.iter().sum();
        let sum_kappa_sub: f64 = sub_resp.convergence_map.iter().sum();
        assert!(
            sum_kappa_sub > sum_kappa_base,
            "NFW subhalo must add positive surface mass density"
        );
        assert!(sub_resp.run_lenstronomy_py.contains("'NFW'"));
        assert!(!base_resp.run_lenstronomy_py.contains("'NFW'"));
    }

    #[test]
    fn nfw_kernels_are_smooth_and_finite_across_scale_radius() {
        for u in [1.0e-4, 0.5, 0.99995, 1.0, 1.00005, 2.5, 20.0] {
            let (f, h, g) = nfw_lensing_kernels(u);
            assert!(f.is_finite() && f > 0.0, "f({u})={f}");
            assert!(h.is_finite() && h > 0.0, "h({u})={h}");
            assert!(g.is_finite(), "g({u})={g}");
        }
    }

    #[test]
    fn rejects_unknown_preset_and_non_finite_parameters() {
        let bad_preset = LenstronomyToolkitRequest {
            preset: Some("nonexistent_lens".to_string()),
            ..Default::default()
        };
        let err = run_lenstronomy_toolkit(&bad_preset).unwrap_err();
        assert!(err.contains("Unsupported lenstronomy preset"));

        let nan_req = LenstronomyToolkitRequest {
            preset: None,
            theta_e_arcsec: f64::NAN,
            ..Default::default()
        };
        assert!(run_lenstronomy_toolkit(&nan_req).is_err());

        let inf_req = LenstronomyToolkitRequest {
            preset: None,
            h0_kms_mpc: f64::INFINITY,
            ..Default::default()
        };
        assert!(run_lenstronomy_toolkit(&inf_req).is_err());
    }

    #[test]
    fn identifier_sanitization_and_bridge_probe_are_safe_and_path_free() {
        assert_eq!(
            sanitize_identifier("rxj1131; rm -rf /", "fallback"),
            "rxj1131rm-rf"
        );
        assert_eq!(sanitize_identifier("!!!", "fallback"), "fallback");

        // The probe runs against a PROBE_TOTAL_BUDGET deadline: pin the budget instead of timing the host's Python.
        assert!(PROBE_TOTAL_BUDGET <= Duration::from_secs(3));
        let status = detect_local_lenstronomy_bridge();
        assert_eq!(status.toolkit, "lenstronomy");
        assert!(status.native_available);
        let json = serde_json::to_string(&status).unwrap();
        assert!(
            !json.contains("/usr/"),
            "Must not expose host paths: {json}"
        );
        assert!(
            !json.contains("/home/"),
            "Must not expose host paths: {json}"
        );
    }

    #[test]
    fn wave97b_lenstronomy_golden_parity() {
        // 1. SersicProfile::eval parity vs naive powf(1/n) formula across n = 0.5, 1.0, 1.5, 2.0, 4.0
        for &n in &[0.5_f64, 1.0, 1.5, 2.0, 4.0] {
            let sx = 0.14;
            let sy = -0.06;
            let r_eff = 0.22;
            let q_s = 0.75;
            let pa_rad = 20.0_f64.to_radians();
            let prof = SersicProfile::new(sx, sy, r_eff, n, q_s, pa_rad);
            let b_n = (2.0 * n - 1.0 / 3.0 + 4.0 / (405.0 * n) + 46.0 / (25515.0 * n * n))
                .max(0.05);
            for &(bx, by) in &[(0.14, -0.06), (0.35, 0.20), (-0.5, 0.8), (1.2, -0.9)] {
                let fast = prof.eval(bx, by);
                let dx = bx - sx;
                let dy = by - sy;
                let xp = dx * pa_rad.cos() + dy * pa_rad.sin();
                let yp = -dx * pa_rad.sin() + dy * pa_rad.cos();
                let r_ell = (q_s * xp * xp + yp * yp / q_s).sqrt();
                let naive = (-b_n * ((r_ell / r_eff).max(1.0e-6).powf(1.0 / n) - 1.0)).exp();
                assert!(
                    (fast - naive).abs() / naive.abs().max(1e-30) <= 1.0e-12,
                    "Sersic mismatch n={n} at ({bx},{by}): {fast} vs {naive}"
                );
            }
        }

        // 2. CompositeLensModel (SIE + external shear + NFW subhalo) parity vs naive eval
        let req = LenstronomyPreset::Wfi2033Subhalo.default_request();
        let cosmo = compute_cosmology(
            req.z_lens,
            req.z_source,
            req.h0_kms_mpc,
            req.omega_m,
            req.theta_e_arcsec,
            req.subhalo_log10_m200,
            req.subhalo_c200,
        );
        let pa_rad = req.lens_pa_deg.to_radians();
        let ext_rad = 2.0 * req.gamma_ext_pa_deg.to_radians();
        let g1_ext = req.gamma_ext * ext_rad.cos();
        let g2_ext = req.gamma_ext * ext_rad.sin();
        let model = CompositeLensModel::new(
            req.theta_e_arcsec,
            req.axis_ratio_q,
            pa_rad,
            g1_ext,
            g2_ext,
            req.subhalo_enabled,
            req.subhalo_x_arcsec,
            req.subhalo_y_arcsec,
            cosmo.subhalo_rs_arcsec,
            cosmo.subhalo_kappa_s,
        );

        for &(x, y) in &[(1.1, -0.4), (-0.8, 0.9), (0.96, 0.46), (-1.4, -1.2)] {
            let ev = model.eval(x, y);
            let xp = x * pa_rad.cos() + y * pa_rad.sin();
            let yp = -x * pa_rad.sin() + y * pa_rad.cos();
            let s2 = 1.0e-8;
            let q = req.axis_ratio_q;
            let psi_r = (q * q * (xp * xp + s2) + yp * yp + s2).sqrt();
            let b_sie = req.theta_e_arcsec * q.sqrt();
            let f = (1.0 - q * q).sqrt();
            let ax_p = (b_sie / f) * (f * xp / psi_r).atan();
            let ay_p = (b_sie / f) * (f * yp / psi_r).clamp(-1.0 + 1.0e-12, 1.0 - 1.0e-12).atanh();
            let mut psi_ref = xp * ax_p + yp * ay_p
                + 0.5 * g1_ext * (x * x - y * y)
                + g2_ext * x * y;
            let mut kappa_ref = 0.5 * b_sie / psi_r;
            let dx = x - req.subhalo_x_arcsec;
            let dy = y - req.subhalo_y_arcsec;
            let dr = (dx * dx + dy * dy + 1.0e-10).sqrt();
            let u = (dr / cosmo.subhalo_rs_arcsec).max(1.0e-5);
            let (fu, _, gp) = nfw_lensing_kernels(u);
            psi_ref += 2.0 * cosmo.subhalo_kappa_s * cosmo.subhalo_rs_arcsec.powi(2) * gp;
            kappa_ref += 2.0 * cosmo.subhalo_kappa_s * fu;
            assert!((ev.psi - psi_ref).abs() / psi_ref.abs().max(1e-12) <= 1.0e-12);
            assert!((ev.kappa - kappa_ref).abs() / kappa_ref.abs().max(1e-12) <= 1.0e-12);
        }

        // 3. Full run_lenstronomy_toolkit quad solution succeeds with finite maps
        let resp = run_lenstronomy_toolkit(&req).expect("WFI 2033 subhalo preset must succeed");
        assert!(resp.images.len() >= 2);
        assert!(resp.summary.peak_convergence > 0.0);
    }

    #[test]
    fn wave109e_batch68_lenstronomy_golden_parity() {
        // 1. Deflection-only eval_deflection matches full eval() for SIE+SHEAR and SIE+SHEAR+NFW
        for preset in [
            LenstronomyPreset::Rxj1131Quad,
            LenstronomyPreset::Wfi2033Subhalo,
            LenstronomyPreset::SlacsEinsteinRing,
        ] {
            let req = preset.default_request();
            let cosmo = compute_cosmology(
                req.z_lens,
                req.z_source,
                req.h0_kms_mpc,
                req.omega_m,
                req.theta_e_arcsec,
                req.subhalo_log10_m200,
                req.subhalo_c200,
            );
            let pa_rad = req.lens_pa_deg.to_radians();
            let (es, ec) = (2.0 * req.gamma_ext_pa_deg.to_radians()).sin_cos();
            let model = CompositeLensModel::new(
                req.theta_e_arcsec,
                req.axis_ratio_q,
                pa_rad,
                req.gamma_ext * ec,
                req.gamma_ext * es,
                req.subhalo_enabled,
                req.subhalo_x_arcsec,
                req.subhalo_y_arcsec,
                cosmo.subhalo_rs_arcsec,
                cosmo.subhalo_kappa_s,
            );
            for &(x, y) in &[
                (1.15, -0.45),
                (-0.85, 0.92),
                (0.95, 0.45),
                (0.01, -0.02),
                (-2.1, -1.7),
            ] {
                let ev = model.eval(x, y);
                let (ax, ay) = model.eval_deflection(x, y);
                let rx = (ax - ev.alpha_x).abs() / ev.alpha_x.abs().max(1.0e-12);
                let ry = (ay - ev.alpha_y).abs() / ev.alpha_y.abs().max(1.0e-12);
                assert!(
                    rx <= 1.0e-12 && ry <= 1.0e-12,
                    "eval_deflection parity mismatch for {:?} at ({x},{y}): ({ax},{ay}) vs ({},{})",
                    preset,
                    ev.alpha_x,
                    ev.alpha_y
                );
            }
        }

        // 2. Sqrt-free SersicProfile::eval matches textbook powf(1/n) within <= 1e-12
        for &n in &[0.5, 1.0, 1.5, 2.0, 4.0] {
            let prof = SersicProfile::new(0.12, -0.05, 0.22, n, 0.75, 0.35);
            let b_n = (2.0 * n - 1.0 / 3.0 + 4.0 / (405.0 * n) + 46.0 / (25515.0 * n * n)).max(0.05);
            for &(bx, by) in &[(0.12, -0.05), (0.35, 0.10), (-0.40, 0.55)] {
                let got = prof.eval(bx, by);
                let dx = bx - 0.12;
                let dy = by + 0.05;
                let xp = dx * 0.35_f64.cos() + dy * 0.35_f64.sin();
                let yp = -dx * 0.35_f64.sin() + dy * 0.35_f64.cos();
                let ratio = ((0.75 * xp * xp + yp * yp / 0.75).sqrt() / 0.22).max(1.0e-6);
                let exp_val = (-b_n * (ratio.powf(1.0 / n) - 1.0)).exp();
                let rel = (got - exp_val).abs() / exp_val.abs().max(1.0e-30);
                assert!(
                    rel <= 1.0e-12,
                    "Sersic n={n} parity mismatch at ({bx},{by}): got={got} exp={exp_val} rel={rel:.3e}"
                );
            }
        }
    }

    #[test]
    fn r8_radial_pseudo_caustic_is_non_empty_and_grid_parity_independent() {
        let mut req_even = LenstronomyPreset::Rxj1131Quad.default_request();
        req_even.grid_size = 64;
        let resp_even = run_lenstronomy_toolkit(&req_even).expect("64x64 solve must succeed");

        let mut req_odd = req_even.clone();
        req_odd.grid_size = 65;
        let resp_odd = run_lenstronomy_toolkit(&req_odd).expect("65x65 solve must succeed");

        assert!(
            resp_even.radial_caustic.len() >= 64,
            "64x64 radial pseudo-caustic must be non-empty, got {}",
            resp_even.radial_caustic.len()
        );
        assert!(
            resp_even.radial_critical.len() >= 64,
            "64x64 radial critical cut must be non-empty"
        );
        let max_r_even = resp_even
            .radial_caustic
            .iter()
            .map(|p| p.x.hypot(p.y))
            .fold(0.0_f64, f64::max);
        let max_r_odd = resp_odd
            .radial_caustic
            .iter()
            .map(|p| p.x.hypot(p.y))
            .fold(0.0_f64, f64::max);
        assert!(
            max_r_even > 0.5 && (max_r_even - max_r_odd).abs() < 1.0e-6,
            "radial pseudo-caustic must be grid-parity-independent: even={max_r_even}, odd={max_r_odd}"
        );
        // lenstronomy 1.14.3 gives 1.6893 arcsec for this lens; sampled inside the softening core it was 1.245.
        assert!((max_r_even - 1.6893).abs() < 0.02, "radial pseudo-caustic reaches {max_r_even}");
    }

    #[test]
    fn r8_small_theta_e_large_fov_quad_recovers_all_4_images_and_stable_flux_mag() {
        let mut req = LenstronomyPreset::Rxj1131Quad.default_request();
        req.preset = None;
        req.theta_e_arcsec = 0.30;
        req.axis_ratio_q = 0.78;
        req.gamma_ext = 0.04;
        req.fov_half_arcsec = 3.6;
        req.source_x_arcsec = 0.012;
        req.source_y_arcsec = 0.0;
        req.source_r_eff_arcsec = 0.05;
        req.grid_size = 64;

        let resp1 = run_lenstronomy_toolkit(&req).expect("small theta_E quad must succeed");
        assert_eq!(
            resp1.images.len(),
            4,
            "theta_E=0.30, fov=3.6 central quad must recover 4 images, got {}",
            resp1.images.len()
        );

        // Sub-pixel shift of source should keep source_flux_magnification stable (not jump wildly)
        let mut req2 = req.clone();
        req2.source_x_arcsec = 0.012 + 0.02;
        req2.source_y_arcsec = 0.015;
        let resp2 = run_lenstronomy_toolkit(&req2).expect("shifted source must succeed");
        let rel = (resp1.summary.source_flux_magnification - resp2.summary.source_flux_magnification)
            .abs()
            / resp1.summary.source_flux_magnification.max(1e-6);
        assert!(
            rel < 0.35,
            "source_flux_magnification should remain stable under sub-pixel shift: {} vs {}",
            resp1.summary.source_flux_magnification,
            resp2.summary.source_flux_magnification
        );
    }

    #[test]
    fn r8_strict_domain_validation_rejects_unphysical_parameters() {
        let cases: Vec<(&str, LenstronomyToolkitRequest)> = vec![
            (
                "z_lens=0",
                LenstronomyToolkitRequest {
                    preset: None,
                    z_lens: 0.0,
                    ..Default::default()
                },
            ),
            (
                "z_lens>=z_source",
                LenstronomyToolkitRequest {
                    preset: None,
                    z_lens: 1.0,
                    z_source: 0.8,
                    ..Default::default()
                },
            ),
            (
                "theta_e<=0",
                LenstronomyToolkitRequest {
                    preset: None,
                    theta_e_arcsec: -0.5,
                    ..Default::default()
                },
            ),
            (
                "axis_ratio_q=0",
                LenstronomyToolkitRequest {
                    preset: None,
                    axis_ratio_q: 0.0,
                    ..Default::default()
                },
            ),
            (
                "axis_ratio_q>1",
                LenstronomyToolkitRequest {
                    preset: None,
                    axis_ratio_q: 1.2,
                    ..Default::default()
                },
            ),
            (
                "omega_m<=0",
                LenstronomyToolkitRequest {
                    preset: None,
                    omega_m: 0.0,
                    ..Default::default()
                },
            ),
            (
                "h0<=0",
                LenstronomyToolkitRequest {
                    preset: None,
                    h0_kms_mpc: 0.0,
                    ..Default::default()
                },
            ),
            (
                "grid_size=0",
                LenstronomyToolkitRequest {
                    preset: None,
                    grid_size: 0,
                    ..Default::default()
                },
            ),
        ];

        for (label, req) in cases {
            assert!(
                run_lenstronomy_toolkit(&req).is_err(),
                "Expected Err for invalid case {label}"
            );
        }
    }

    #[test]
    fn r8_exported_script_uses_wide_search_window_and_guards_empty_images() {
        let mut req = LenstronomyPreset::Rxj1131Quad.default_request();
        req.preset = None;
        req.theta_e_arcsec = 3.0;
        req.fov_half_arcsec = 2.0; // 2*fov = 4.0 < 4.8*theta_E = 14.4
        let resp = run_lenstronomy_toolkit(&req).expect("solve must succeed");
        assert!(
            resp.run_lenstronomy_py.contains("search_window=14.40"),
            "Expected search_window >= 4.8*theta_E in script:\n{}",
            resp.run_lenstronomy_py
        );
        assert!(
            resp.run_lenstronomy_py.contains("if len(x_img) > 0 else np.array([])"),
            "Expected empty-image guard before np.min(t_days) in script:\n{}",
            resp.run_lenstronomy_py
        );
    }

    #[cfg(unix)]
    #[test]
    fn r8_bridge_probe_detects_managed_dyn_python() {
        let tmp_dir = std::env::temp_dir().join(format!(
            "cgs_lenstronomy_mock_dyn_{}",
            std::process::id()
        ));
        let bin_dir = tmp_dir.join("dyn").join("bin");
        std::fs::create_dir_all(&bin_dir).unwrap();
        let py_path = {
            use std::os::unix::fs::PermissionsExt;
            let p = bin_dir.join("python");
            std::fs::write(&p, "#!/bin/sh\necho 1.14.3\n").unwrap();
            let mut perms = std::fs::metadata(&p).unwrap().permissions();
            perms.set_mode(0o755);
            std::fs::set_permissions(&p, perms).unwrap();
            p
        };
        let status = detect_local_lenstronomy_bridge_with_python(Some(
            py_path.to_str().unwrap(),
        ));
        let _ = std::fs::remove_dir_all(&tmp_dir);
        assert!(status.external_available);
        assert_eq!(status.external_version.as_deref(), Some("1.14.3"));
        assert_eq!(status.mode, "upstream");
    }
}
