//! Pure-Rust XRISM High-Resolution X-Ray Microcalorimeter Spectroscopy,
//! Thermal/Kinematic Sunyaev-Zel'dovich Tomography & Hydrostatic Mass Bias Engine (Wave 51B).
//!
//! Physics implemented:
//! - **XRISM Resolve 5 eV FWHM Fe-K Microcalorimeter Synthesizer (6.4–7.1 keV)**:
//!   - Collisional ionization equilibrium (CIE) emissivities for the Fe XXV He-like triplet
//!     ($w$ 6.7004 keV, $x$ 6.6823 keV, $y$ 6.6676 keV, $z$ 6.6366 keV) and Fe XXVI Ly$\alpha$
//!     doublet (6.9520 / 6.9732 keV) plus thermal bremsstrahlung continuum.
//!   - Convolved with XRISM Resolve LSF (5 eV FWHM nominal), Fe thermal Doppler broadening,
//!     3D LOS turbulent velocity dispersion $\sigma_{\rm turb}$, bulk Doppler shift $v_{\rm bulk}$,
//!     resonance-scattering optical depth $\tau_w$ on the optically thick Fe XXV $w$ transition,
//!     and deterministic Poisson photon-count realization scaled by exposure time.
//!   - Direct continuum-subtracted Gauss-Newton deconvolution on the unblended Fe XXV $z$
//!     (and optically thin $w$) transition recovering FWHM and $\sigma_{\rm turb}$ to $< 1\%$.
//! - **Non-Thermal Pressure & Hydrostatic Mass Bias Solver**:
//!   - $P_{\rm NT}/P_{\rm tot} = \frac{\mu m_p \sigma_{\rm turb}^2}{k_B T + \mu m_p \sigma_{\rm turb}^2}$
//!   - Hydrostatic equilibrium mass
//!     $M_{\rm HSE}(r) = -\frac{r k_B T}{G \mu m_p}\left(\frac{d\ln n_e}{d\ln r} + \frac{d\ln T}{d\ln r}\right)$
//!   - True gravitating mass $M_{\rm true}(r)$ including non-thermal pressure gradient and bias
//!     $1 - b(r) = M_{\rm HSE}(r) / M_{\rm true}(r)$.
//! - **Thermal & Kinematic SZ 2D Tomography & Cluster Scaling**:
//!   - Exact Compton-$y = \frac{\sigma_T}{m_e c^2}\int n_e k_B T_e\,dl$ and
//!     $\Delta T_{\rm kSZ}/T_{\rm CMB} = -\sigma_T \int n_e (v_{\rm los}/c)\,dl$ 2D maps and radial profiles.
//!   - Integrated $Y_{500}\text{--}M_{500}$ and $L_X\text{--}T_X$ scaling relations with digitized
//!     Planck, ACT, SPT, eROSITA, and Hitomi/XRISM benchmarks + CSV & ApJ `deluxetable*` exporters.

use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::sync::OnceLock;
use std::time::Instant;

/// Speed of light [km/s].
pub const XRISM_C_KMS: f64 = 299_792.458;
/// Boltzmann constant [keV / K].
pub const XRISM_KB_KEV_K: f64 = 8.617_333_262e-8;
/// Boltzmann constant [erg / K].
pub const XRISM_KB_ERG_K: f64 = 1.380_649e-16;
/// Conversion factor [erg / keV].
pub const XRISM_KEV_TO_ERG: f64 = 1.602_176_634e-9;
/// Proton rest energy [keV].
pub const XRISM_MP_KEV: f64 = 938_272.088_16;
/// Atomic mass unit rest energy [keV].
pub const XRISM_AMU_KEV: f64 = 931_494.102_42;
/// Iron atomic mass [amu].
pub const XRISM_FE_MASS_AMU: f64 = 55.845;
/// Iron rest energy [keV].
pub const XRISM_FE_MASS_KEV: f64 = XRISM_FE_MASS_AMU * XRISM_AMU_KEV;
/// Electron rest energy [keV].
pub const XRISM_ME_KEV: f64 = 510.998_95;
/// Thomson scattering cross section [cm^2].
pub const XRISM_SIGMA_T_CM2: f64 = 6.652_458_732_1e-25;
/// Proton mass [g].
pub const XRISM_MP_G: f64 = 1.672_621_923_69e-24;
/// Gravitational constant [cm^3 g^-1 s^-2].
pub const XRISM_G_CGS: f64 = 6.674_30e-8;
/// Solar mass [g] (canonical IAU 2015 Resolution B3 from `crate::cosmology::MSUN_G`).
pub const XRISM_MSUN_G: f64 = crate::cosmology::MSUN_G;
/// Kiloparsec [cm].
pub const XRISM_KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
/// Megaparsec [cm].
pub const XRISM_MPC_TO_CM: f64 = 3.085_677_581_491_367e24;
/// CMB monopole temperature [K] (Fixsen 2009, matching `raycast.rs` / `projections.rs`).
pub const XRISM_T_CMB_K: f64 = 2.725_48;
/// CMB monopole temperature [uK].
pub const XRISM_T_CMB_UK: f64 = XRISM_T_CMB_K * 1.0e6;
/// Mean molecular weight of fully ionized ICM (X = 0.76, Y = 0.24).
pub const XRISM_MU_ICM: f64 = 0.60;
/// Ratio n_e / n_H for cosmic H+He plasma.
pub const XRISM_NE_OVER_NH: f64 = 1.16;
/// Hydrogen mass fraction.
pub const XRISM_X_HYDROGEN: f64 = 0.76;
/// Gaussian FWHM -> sigma conversion: `1 / (2 * sqrt(2 * ln 2))`.
pub const XRISM_FWHM_TO_SIGMA: f64 = 1.0 / 2.354_820_045_030_949_3;
/// Gaussian sigma -> FWHM conversion: `2 * sqrt(2 * ln 2)`.
pub const XRISM_SIGMA_TO_FWHM: f64 = 2.354_820_045_030_949_3;
/// Nominal XRISM Resolve energy resolution FWHM [eV].
pub const XRISM_RESOLVE_FWHM_EV: f64 = 5.0;

/// Exact AtomDB 3.0.9 / XRISM rest-frame Fe-K fine-structure centroid energies [keV].
pub const FE25_W_KEV: f64 = 6.7004;
pub const FE25_X_KEV: f64 = 6.6823;
pub const FE25_Y_KEV: f64 = 6.6676;
pub const FE25_Z_KEV: f64 = 6.6366;
pub const FE26_LYA2_KEV: f64 = 6.9520;
pub const FE26_LYA1_KEV: f64 = 6.9732;

/// Calibrated galaxy-cluster presets for the XRISM / SZ / Hydrostatic Bias Lab.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum XrismClusterPreset {
    Perseus,
    A2029,
    Coma,
    Centaurus,
    Virgo,
    ActiveSnapshot,
}

impl XrismClusterPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        let norm: String = raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' ', '/'], "_");
        match norm.as_str() {
            "perseus" | "perseus_xrism" | "perseus_hitomi" | "hitomi_perseus" | "a426" => {
                Some(Self::Perseus)
            }
            "a2029" | "abell2029" | "abell_2029" => Some(Self::A2029),
            "coma" | "a1656" | "abell1656" | "abell_1656" => Some(Self::Coma),
            "centaurus" | "a3526" | "abell3526" | "abell_3526" => Some(Self::Centaurus),
            "virgo" | "m87" | "virgo_m87" => Some(Self::Virgo),
            "active" | "active_snapshot" | "tng_cluster" | "tngcluster" | "snapshot" => {
                Some(Self::ActiveSnapshot)
            }
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Perseus => "perseus",
            Self::A2029 => "a2029",
            Self::Coma => "coma",
            Self::Centaurus => "centaurus",
            Self::Virgo => "virgo",
            Self::ActiveSnapshot => "active_snapshot",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Perseus => "Model: Perseus (XRISM / Hitomi)",
            Self::A2029 => "Model: Abell 2029 (XRISM PV)",
            Self::Coma => "Model: Coma (A1656 / XRISM)",
            Self::Centaurus => "Model: Centaurus (A3526 / XRISM)",
            Self::Virgo => "Model: Virgo / M87",
            Self::ActiveSnapshot => "TNG-Cluster Active Snapshot",
        }
    }

    pub const fn all() -> &'static [Self] {
        &[
            Self::Perseus,
            Self::A2029,
            Self::Coma,
            Self::Centaurus,
            Self::Virgo,
            Self::ActiveSnapshot,
        ]
    }

    pub fn spec(self) -> XrismClusterPresetSpec {
        match self {
            Self::Perseus => XrismClusterPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                morphology: "Cool-Core (AGN Cavities)".to_string(),
                redshift: 0.0179,
                kt_kev: 4.05,
                sigma_turb_kms: 164.0,
                v_bulk_kms: 0.0,
                z_fe_solar: 0.65,
                tau_w: 2.20,
                ne0_cm3: 0.045,
                rc_kpc: 45.0,
                beta: 0.58,
                r500_kpc: 1280.0,
                m500_msun: 6.2e14,
                y500_mpc2: 6.8e-5,
                lx_erg_s: 8.4e44,
                cool_core: true,
                alpha_nt_radial: 0.95,
                v_slosh_kms: 185.0,
                citation: "Hitomi Collaboration (2016, Nature 535, 117); XRISM (2025)".to_string(),
            },
            Self::A2029 => XrismClusterPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                morphology: "Relaxed Cool-Core".to_string(),
                redshift: 0.0773,
                kt_kev: 7.60,
                sigma_turb_kms: 169.0,
                v_bulk_kms: 25.0,
                z_fe_solar: 0.48,
                tau_w: 1.60,
                ne0_cm3: 0.068,
                rc_kpc: 58.0,
                beta: 0.64,
                r500_kpc: 1430.0,
                m500_msun: 8.9e14,
                y500_mpc2: 1.35e-4,
                lx_erg_s: 1.65e45,
                cool_core: true,
                alpha_nt_radial: 0.85,
                v_slosh_kms: 140.0,
                citation: "XRISM Collaboration (2025, ApJL — Abell 2029 PV)".to_string(),
            },
            Self::Coma => XrismClusterPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                morphology: "Merging Non-Cool-Core".to_string(),
                redshift: 0.0231,
                kt_kev: 8.20,
                sigma_turb_kms: 208.0,
                v_bulk_kms: -450.0,
                z_fe_solar: 0.36,
                tau_w: 0.45,
                ne0_cm3: 0.0034,
                rc_kpc: 290.0,
                beta: 0.75,
                r500_kpc: 1340.0,
                m500_msun: 7.2e14,
                y500_mpc2: 9.8e-5,
                lx_erg_s: 7.2e44,
                cool_core: false,
                alpha_nt_radial: 1.15,
                v_slosh_kms: 420.0,
                citation: "XRISM Collaboration (2025, ApJL — Coma Cluster)".to_string(),
            },
            Self::Centaurus => XrismClusterPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                morphology: "Sloshing Cool-Core".to_string(),
                redshift: 0.0104,
                kt_kev: 3.20,
                sigma_turb_kms: 122.0,
                v_bulk_kms: 135.0,
                z_fe_solar: 1.05,
                tau_w: 2.60,
                ne0_cm3: 0.055,
                rc_kpc: 28.0,
                beta: 0.52,
                r500_kpc: 860.0,
                m500_msun: 1.8e14,
                y500_mpc2: 1.1e-5,
                lx_erg_s: 1.3e44,
                cool_core: true,
                alpha_nt_radial: 0.90,
                v_slosh_kms: 230.0,
                citation: "XRISM Collaboration (2025, Nature — Centaurus Bulk Sloshing)".to_string(),
            },
            Self::Virgo => XrismClusterPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                morphology: "Nearby AGN Cool-Core".to_string(),
                redshift: 0.0043,
                kt_kev: 2.35,
                sigma_turb_kms: 148.0,
                v_bulk_kms: -35.0,
                z_fe_solar: 0.72,
                tau_w: 1.90,
                ne0_cm3: 0.040,
                rc_kpc: 22.0,
                beta: 0.49,
                r500_kpc: 730.0,
                m500_msun: 1.1e14,
                y500_mpc2: 4.6e-6,
                lx_erg_s: 4.2e43,
                cool_core: true,
                alpha_nt_radial: 0.95,
                v_slosh_kms: 160.0,
                citation: "Simionescu et al. (2017); Werner et al. (2016)".to_string(),
            },
            Self::ActiveSnapshot => XrismClusterPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                morphology: "Cosmological MHD Cluster".to_string(),
                redshift: 0.0500,
                kt_kev: 5.60,
                sigma_turb_kms: 185.0,
                v_bulk_kms: 40.0,
                z_fe_solar: 0.42,
                tau_w: 1.10,
                ne0_cm3: 0.018,
                rc_kpc: 95.0,
                beta: 0.65,
                r500_kpc: 1210.0,
                m500_msun: 5.4e14,
                y500_mpc2: 5.8e-5,
                lx_erg_s: 6.1e44,
                cool_core: false,
                alpha_nt_radial: 1.05,
                v_slosh_kms: 260.0,
                citation: "Nelson et al. (2024, TNG-Cluster); Truong et al. (2024)".to_string(),
            },
        }
    }
}

/// Calibrated physical parameters for a cluster preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismClusterPresetSpec {
    pub id: String,
    pub label: String,
    pub morphology: String,
    pub redshift: f64,
    pub kt_kev: f64,
    pub sigma_turb_kms: f64,
    pub v_bulk_kms: f64,
    pub z_fe_solar: f64,
    pub tau_w: f64,
    pub ne0_cm3: f64,
    pub rc_kpc: f64,
    pub beta: f64,
    pub r500_kpc: f64,
    pub m500_msun: f64,
    pub y500_mpc2: f64,
    pub lx_erg_s: f64,
    pub cool_core: bool,
    pub alpha_nt_radial: f64,
    pub v_slosh_kms: f64,
    pub citation: String,
}

/// Fine-structure Fe-K line entry synthesized in the XRISM Resolve band.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismFeLineInfo {
    pub id: String,
    pub label: String,
    pub ion: String,
    pub rest_energy_kev: f64,
    pub shifted_energy_kev: f64,
    pub obs_energy_kev: f64,
    pub emissivity_rel: f64,
    pub optical_depth: f64,
    pub escape_fraction: f64,
    pub thermal_sigma_ev: f64,
    pub turb_sigma_ev: f64,
    pub lsf_sigma_ev: f64,
    pub total_fwhm_ev: f64,
    pub integrated_counts: f64,
}

/// Request for synthesizing an XRISM Resolve 5 eV Fe-K microcalorimeter spectrum.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismSpectrumRequest {
    pub preset: XrismClusterPreset,
    pub kt_kev: Option<f64>,
    pub sigma_turb_kms: Option<f64>,
    pub v_bulk_kms: Option<f64>,
    pub z_fe_solar: Option<f64>,
    pub tau_w: Option<f64>,
    pub redshift: Option<f64>,
    pub exposure_ks: f64,
    pub fwhm_lsf_ev: f64,
    pub e_min_kev: f64,
    pub e_max_kev: f64,
    pub num_bins: usize,
    pub seed: u64,
}

impl Default for XrismSpectrumRequest {
    fn default() -> Self {
        Self {
            preset: XrismClusterPreset::Perseus,
            kt_kev: None,
            sigma_turb_kms: None,
            v_bulk_kms: None,
            z_fe_solar: None,
            tau_w: None,
            redshift: None,
            exposure_ks: 100.0,
            fwhm_lsf_ev: XRISM_RESOLVE_FWHM_EV,
            e_min_kev: 6.40,
            e_max_kev: 7.10,
            num_bins: 701,
            seed: 2_026_051,
        }
    }
}

/// Synthesized XRISM Resolve 5 eV Fe-K microcalorimeter spectrum & kinematic diagnostics.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismSpectrumResult {
    pub preset_id: String,
    pub preset_label: String,
    pub source_note: String,
    pub redshift: f64,
    pub kt_kev: f64,
    pub sigma_turb_kms: f64,
    pub v_bulk_kms: f64,
    pub z_fe_solar: f64,
    pub tau_w: f64,
    pub exposure_ks: f64,
    pub fwhm_lsf_ev: f64,
    pub bin_width_ev: f64,
    pub energy_rest_kev: Vec<f64>,
    pub energy_obs_kev: Vec<f64>,
    pub counts_model: Vec<f64>,
    pub counts_observed: Vec<f64>,
    pub counts_err: Vec<f64>,
    pub continuum_counts: Vec<f64>,
    pub counts_optically_thin: Vec<f64>,
    pub counts_ccd_comparison: Vec<f64>,
    pub comp_w: Vec<f64>,
    pub comp_x: Vec<f64>,
    pub comp_y: Vec<f64>,
    pub comp_z: Vec<f64>,
    pub comp_lya1: Vec<f64>,
    pub comp_lya2: Vec<f64>,
    pub lines: Vec<XrismFeLineInfo>,
    pub total_counts: f64,
    pub fe_k_line_counts: f64,
    pub recovered_v_bulk_kms: f64,
    pub recovered_sigma_turb_kms: f64,
    pub recovered_fwhm_ev: f64,
    pub true_total_fwhm_ev: f64,
    pub fwhm_recovery_error_pct: f64,
    pub p_nt_over_p_tot: f64,
    pub mach_1d: f64,
    pub mach_3d: f64,
    pub sound_speed_kms: f64,
    pub w_to_z_ratio: f64,
    pub w_to_z_optically_thin: f64,
    pub resonance_suppression_frac: f64,
    pub fe26_to_fe25_ratio: f64,
    pub elapsed_ms: f64,
}

/// Single radial shell in the SZ + Hydrostatic Mass Bias profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismRadialProfileBin {
    pub r_kpc: f64,
    pub r_over_r500: f64,
    pub ne_cm3: f64,
    pub kt_kev: f64,
    pub sigma_turb_kms: f64,
    pub p_th_kev_cm3: f64,
    pub p_nt_kev_cm3: f64,
    pub p_nt_over_p_tot: f64,
    pub m_hse_msun: f64,
    pub m_true_msun: f64,
    pub one_minus_b: f64,
    pub b_hse: f64,
    pub compton_y: f64,
    pub compton_y_beta_analytic: f64,
    pub ksz_dt_uk: f64,
    pub sx_rel: f64,
}

/// Request for 2D tSZ / kSZ maps and Hydrostatic Mass Bias profiles.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismSzHydrostaticRequest {
    pub preset: XrismClusterPreset,
    pub kt_kev: Option<f64>,
    pub sigma_turb_kms: Option<f64>,
    pub v_bulk_kms: Option<f64>,
    pub ne0_cm3: Option<f64>,
    pub rc_kpc: Option<f64>,
    pub beta: Option<f64>,
    pub map_size: usize,
    pub n_radial_bins: usize,
    pub seed: u64,
}

impl Default for XrismSzHydrostaticRequest {
    fn default() -> Self {
        Self {
            preset: XrismClusterPreset::Perseus,
            kt_kev: None,
            sigma_turb_kms: None,
            v_bulk_kms: None,
            ne0_cm3: None,
            rc_kpc: None,
            beta: None,
            map_size: 80,
            n_radial_bins: 36,
            seed: 2_026_051,
        }
    }
}

/// 2D tSZ / kSZ maps, radial profiles, and hydrostatic mass bias summary.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismSzHydrostaticResult {
    pub preset_id: String,
    pub preset_label: String,
    pub source_note: String,
    pub redshift: f64,
    pub kt_kev: f64,
    pub sigma_turb_kms: f64,
    pub ne0_cm3: f64,
    pub rc_kpc: f64,
    pub beta: f64,
    pub r500_kpc: f64,
    pub map_size: usize,
    pub half_extent_kpc: f64,
    pub pixel_kpc: f64,
    pub compton_y_map: Vec<f64>,
    pub ksz_dt_uk_map: Vec<f64>,
    pub sx_map: Vec<f64>,
    pub y_peak: f64,
    pub y_min_pos: f64,
    pub ksz_abs_max_uk: f64,
    pub y500_mpc2: f64,
    pub m500_true_msun: f64,
    pub m500_hse_msun: f64,
    pub lx_erg_s: f64,
    pub b_hse_500: f64,
    pub one_minus_b_500: f64,
    pub p_nt_frac_core: f64,
    pub p_nt_frac_r500: f64,
    pub radial_bins: Vec<XrismRadialProfileBin>,
    pub elapsed_ms: f64,
}

/// Digitized cluster scaling point ($Y_{500}\text{--}M_{500}$ or $L_X\text{--}T_X$).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ClusterScalingPoint {
    pub name: String,
    pub survey: String,
    pub m500_1e14_msun: f64,
    pub y500_1e5_mpc2: f64,
    pub y500_err_1e5_mpc2: f64,
    pub kt_kev: f64,
    pub lx_1e44_erg_s: f64,
    pub lx_err_1e44_erg_s: f64,
    pub redshift: f64,
}

/// Digitized XRISM / Hitomi turbulence benchmark point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismTurbulenceBenchmark {
    pub cluster: String,
    pub mission: String,
    pub sigma_turb_kms: f64,
    pub sigma_turb_err_kms: f64,
    pub p_nt_over_p_tot: f64,
    pub kt_kev: f64,
    pub reference: String,
}

/// Hydrostatic mass bias literature constraint.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HydrostaticBiasBenchmark {
    pub survey: String,
    pub method: String,
    pub one_minus_b: f64,
    pub err: f64,
    pub reference: String,
}

/// Power-law scaling relation band point.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ScalingRelationBandPoint {
    pub x: f64,
    pub y_median: f64,
    pub y_lo: f64,
    pub y_hi: f64,
}

/// BibTeX reference entry for XRISM / SZ benchmarks.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismBibtexRef {
    pub key: String,
    pub citation: String,
    pub year: u32,
    pub bibtex: String,
}

/// Complete benchmarks bundle for `GET /api/xrism/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct XrismBenchmarksBundle {
    pub presets: Vec<XrismClusterPresetSpec>,
    pub scaling_points: Vec<ClusterScalingPoint>,
    pub ym_planck_band: Vec<ScalingRelationBandPoint>,
    pub lxt_rexcess_erosita_band: Vec<ScalingRelationBandPoint>,
    pub xrism_turbulence_benchmarks: Vec<XrismTurbulenceBenchmark>,
    pub hydrostatic_bias_benchmarks: Vec<HydrostaticBiasBenchmark>,
    pub references: Vec<XrismBibtexRef>,
}

// ============================================================================
// Pure-Rust Math & Physics Helpers
// ============================================================================

/// Lanczos approximation to `ln(Gamma(z))` for `z > 0`, accurate to ~1e-13.
pub fn ln_gamma(z: f64) -> f64 {
    if z.is_infinite() && z.is_sign_positive() {
        return f64::INFINITY;
    }
    if !z.is_finite() || z <= 0.0 {
        return f64::NAN;
    }
    const COEFFS: [f64; 9] = [
        0.999_999_999_999_809_9,
        676.520_368_121_885_1,
        -1_259.139_216_722_402_8,
        771.323_428_777_653_1,
        -176.615_029_162_140_6,
        12.507_343_278_686_905,
        -0.138_571_095_265_720_12,
        9.984_369_578_019_572e-6,
        1.505_632_735_149_311_6e-7,
    ];
    if z < 0.5 {
        return PI.ln() - (PI * z).sin().ln() - ln_gamma(1.0 - z);
    }
    let z1 = z - 1.0;
    let mut x = COEFFS[0];
    for (i, &c) in COEFFS.iter().enumerate().skip(1) {
        x += c / (z1 + i as f64);
    }
    let t = z1 + 7.5;
    0.5 * (2.0 * PI).ln() + (z1 + 0.5) * t.ln() - t + x.ln()
}

/// Exact analytical Compton-$y$ profile for an isothermal spherical $\beta$-model:
/// $n_e(r) = n_{e,0} [1 + (r/r_c)^2]^{-3\beta/2}$, $T_e = \mathrm{const}$, valid for $\beta > 1/3$.
pub fn analytical_beta_model_compton_y(
    r_proj_kpc: f64,
    ne0_cm3: f64,
    rc_kpc: f64,
    beta: f64,
    kt_kev: f64,
) -> f64 {
    if !r_proj_kpc.is_finite()
        || !ne0_cm3.is_finite()
        || !rc_kpc.is_finite()
        || !beta.is_finite()
        || !kt_kev.is_finite()
        || ne0_cm3 <= 0.0
        || rc_kpc <= 0.0
        || kt_kev <= 0.0
        || beta <= 0.34
    {
        return 0.0;
    }
    let rc_cm = rc_kpc * XRISM_KPC_TO_CM;
    let gamma_ratio = (ln_gamma(1.5 * beta - 0.5) - ln_gamma(1.5 * beta)).exp();
    let y0 = (XRISM_SIGMA_T_CM2 * kt_kev / XRISM_ME_KEV) * ne0_cm3 * rc_cm * PI.sqrt() * gamma_ratio;
    let x = r_proj_kpc / rc_kpc;
    let y = y0 * (1.0 + x * x).powf(0.5 - 1.5 * beta);
    if y.is_finite() && y >= 0.0 { y } else { 0.0 }
}

/// Planck constant $h$ in CGS [erg s].
pub const XRISM_H_PLANCK_CGS: f64 = 6.626_070_15e-27;
/// Boltzmann constant $k_B$ in CGS [erg K^-1].
pub const XRISM_K_BOLTZ_CGS: f64 = 1.380_649e-16;
/// Non-relativistic thermal Sunyaev-Zel'dovich null root $x_0$ satisfying $x_0 \coth(x_0/2) - 4 = 0$.
pub const TSZ_NULL_X0: f64 = 3.830_016_096_309_075;

/// Dimensionless CMB frequency $x = h\nu / (k_B T_{\mathrm{CMB}})$ for observing frequency `nu_ghz` [GHz].
#[inline]
pub fn tsz_dimensionless_frequency(nu_ghz: f64) -> f64 {
    if !nu_ghz.is_finite() || nu_ghz <= 0.0 {
        return 0.0;
    }
    const NU_GHZ_TO_X: f64 = (XRISM_H_PLANCK_CGS * 1.0e9) / (XRISM_K_BOLTZ_CGS * XRISM_T_CMB_K);
    nu_ghz * NU_GHZ_TO_X
}

/// Non-relativistic thermal Sunyaev-Zel'dovich spectral distortion function
/// $g(x) = x \coth(x / 2) - 4$ (Sunyaev & Zel'dovich 1972; Carlstrom et al. 2002).
///
/// Asymptotic limits:
/// - Rayleigh-Jeans ($x \to 0$): $g(x) = -2 + x^2/6 - x^4/360 + \mathcal{O}(x^6)$
/// - Null crossover: $g(x_0) = 0$ at $x_0 = 3.830016\dots$ ($\nu_{\mathrm{null}} \approx 217.51\,\mathrm{GHz}$)
/// - Wien ($x \gg 1$): $g(x) \to x - 4$.
#[inline]
pub fn tsz_spectral_distortion_gx(x: f64) -> f64 {
    if !x.is_finite() || x <= 0.0 {
        return -2.0;
    }
    if x < 1.0e-4 {
        let x2 = x * x;
        return -2.0 + x2 / 6.0 - (x2 * x2) / 360.0;
    }
    x / (0.5 * x).tanh() - 4.0
}

/// Non-relativistic thermal SZ CMB temperature shift
/// $\Delta T_{\mathrm{tSZ}}(\nu) = T_{\mathrm{CMB}}\,y\,g(x)$ in Kelvin.
#[inline]
pub fn tsz_delta_t_k(compton_y: f64, nu_ghz: f64) -> f64 {
    if !compton_y.is_finite() {
        return 0.0;
    }
    let dt = XRISM_T_CMB_K * compton_y * tsz_spectral_distortion_gx(tsz_dimensionless_frequency(nu_ghz));
    if dt.is_finite() { dt } else { 0.0 }
}

/// Relativistic thermal Sunyaev-Zel'dovich spectral distortion function
/// $g(x, T_e) = Y_0(x) + \theta_e Y_1(x) + \theta_e^2 Y_2(x)$ where $\theta_e = k_B T_e / (m_e c^2)$
/// (Itoh, Kohyama & Nozawa 1998, ApJ 502, 7; Nozawa et al. 2006).
///
/// Reduces identically to `tsz_spectral_distortion_gx(x)` as $k_B T_e \to 0$, and captures the
/// relativistic upward shift of the tSZ null frequency (e.g. $\sim 222.3\,\mathrm{GHz}$ at $10\,\mathrm{keV}$).
#[inline]
pub fn tsz_spectral_distortion_gx_rel(x: f64, kt_kev: f64) -> f64 {
    let theta = if kt_kev.is_finite() && kt_kev > 0.0 {
        (kt_kev / XRISM_ME_KEV).min(0.15)
    } else {
        0.0
    };
    if theta == 0.0 {
        return tsz_spectral_distortion_gx(x);
    }
    if !x.is_finite() || x <= 1.0e-4 {
        // Exact Rayleigh-Jeans expansion: -2 * (1 - 17/10 * theta + 123/40 * theta^2)
        return -2.0 * (1.0 - 1.7 * theta + 3.075 * theta * theta);
    }
    let half_x = 0.5 * x;
    let x_coth = x / half_x.tanh();
    let s = x / half_x.sinh();
    let s2 = s * s;
    let s4 = s2 * s2;
    let x2 = x_coth * x_coth;
    let x3 = x2 * x_coth;
    let x4 = x2 * x2;
    let x5 = x4 * x_coth;

    let y0 = x_coth - 4.0;
    let y1 = -10.0 + 23.5 * x_coth - 8.4 * x2 + 0.7 * x3 + s2 * (-4.2 + 1.4 * x_coth);
    let y2 = -7.5
        + (1023.0 / 8.0) * x_coth
        - (868.0 / 5.0) * x2
        + (329.0 / 5.0) * x3
        - (44.0 / 5.0) * x4
        + (11.0 / 30.0) * x5
        + s2 * (-(434.0 / 5.0) + (658.0 / 5.0) * x_coth - (242.0 / 5.0) * x2 + (143.0 / 30.0) * x3)
        + s4 * (-(44.0 / 5.0) + (187.0 / 60.0) * x_coth);
    let res = y0 + theta * y1 + theta * theta * y2;
    if res.is_finite() {
        res
    } else {
        // Fallback to non-relativistic Wien limit when x^5 overflows in Itoh+98 expansion
        y0
    }
}

/// Relativistic thermal SZ CMB temperature shift
/// $\Delta T_{\mathrm{tSZ}}(\nu, T_e) = T_{\mathrm{CMB}}\,y\,g(x, T_e)$ in Kelvin.
#[inline]
pub fn tsz_delta_t_k_rel(compton_y: f64, nu_ghz: f64, kt_kev: f64) -> f64 {
    if !compton_y.is_finite() {
        return 0.0;
    }
    let dt = XRISM_T_CMB_K
        * compton_y
        * tsz_spectral_distortion_gx_rel(tsz_dimensionless_frequency(nu_ghz), kt_kev);
    if dt.is_finite() { dt } else { 0.0 }
}

/// Non-relativistic thermal SZ null frequency $\nu_{\mathrm{null}}$ in GHz
/// ($\approx 217.51\,\mathrm{GHz}$ for $T_{\mathrm{CMB}} = 2.7255\,\mathrm{K}$).
#[inline]
pub fn tsz_null_frequency_ghz() -> f64 {
    TSZ_NULL_X0 * (XRISM_K_BOLTZ_CGS * XRISM_T_CMB_K / (XRISM_H_PLANCK_CGS * 1.0e9))
}

const LOS_SEG_STEPS: usize = 96;
const LOS_TOTAL_STEPS: usize = 2 * LOS_SEG_STEPS;

/// Precomputed two-segment `(sinh(u_i), cosh(u_i) * du_i)` midpoint quadrature table
/// over $u \in [0, 12]$ (96 steps, fine core resolution) and $u \in [12, 180]$
/// (96 steps, smooth exponential tail) for line-of-sight integrals.
#[inline]
fn los_quad_table() -> &'static [(f64, f64); LOS_TOTAL_STEPS] {
    static TABLE: OnceLock<[(f64, f64); LOS_TOTAL_STEPS]> = OnceLock::new();
    TABLE.get_or_init(|| {
        const DU_CORE: f64 = 12.0 / (LOS_SEG_STEPS as f64);
        const DU_TAIL: f64 = (180.0 - 12.0) / (LOS_SEG_STEPS as f64);
        std::array::from_fn(|i| {
            let (u, du) = if i < LOS_SEG_STEPS {
                (((i as f64) + 0.5) * DU_CORE, DU_CORE)
            } else {
                (12.0 + (((i - LOS_SEG_STEPS) as f64) + 0.5) * DU_TAIL, DU_TAIL)
            };
            (u.sinh(), u.cosh() * du)
        })
    })
}

/// Numerical line-of-sight Compton-$y$ integral using smooth hyperbolic substitution
/// $l = \sqrt{R^2 + r_c^2}\sinh u$ ($dl/du = \sqrt{R^2 + r_c^2}\cosh u$):
/// $y(R) = \frac{\sigma_T}{m_e c^2} \int_{-\infty}^{+\infty} n_e(r) k_B T_e(r)\,dl$.
///
/// The $\sinh u$ change of variables eliminates the integrable endpoint singularity of
/// $l = a\tan\theta$ for $1/3 < \beta < 2/3$, since the transformed integrand decays
/// exponentially as $\cosh(u)^{1 - 3\beta} \sim e^{-(3\beta - 1)u}$.
pub fn integrate_compton_y_los<FnNe, FnT>(
    r_proj_kpc: f64,
    scale_kpc: f64,
    ne_fn: FnNe,
    kt_fn: FnT,
) -> f64
where
    FnNe: Fn(f64) -> f64,
    FnT: Fn(f64) -> f64,
{
    if !r_proj_kpc.is_finite() || !scale_kpc.is_finite() {
        return 0.0;
    }
    let a = r_proj_kpc.hypot(scale_kpc).max(1.0);
    // Two-segment midpoint rule over u in [0, 12] (96 steps, fine core resolution) and
    // u in [12, 180] (96 steps, smooth exponential tail) using symmetric LOS -> factor 2.
    // Using hypot(r_proj_kpc, l) prevents overflow at large u while driving tail truncation
    // below 2e-4 even at beta = 0.35 and below 1e-6 for all beta >= 0.42.
    let table = los_quad_table();
    let r_proj2 = r_proj_kpc * r_proj_kpc;
    let safe_r = r_proj_kpc.abs() < 1.0e150;
    let mut sum = 0.0;
    for &(sinh_u, cosh_u_du) in table {
        let l = a * sinh_u;
        let r = if safe_r && l.abs() < 1.0e150 {
            (r_proj2 + l * l).sqrt()
        } else {
            r_proj_kpc.hypot(l)
        };
        let integrand = ne_fn(r).max(0.0) * kt_fn(r).max(0.0) * cosh_u_du;
        if integrand.is_finite() {
            sum += integrand;
        }
    }
    let integral_kpc = 2.0 * a * sum;
    let y = (XRISM_SIGMA_T_CM2 / XRISM_ME_KEV) * integral_kpc * XRISM_KPC_TO_CM;
    if y.is_finite() && y >= 0.0 { y } else { 0.0 }
}

/// Fused single-pass LOS quadrature computing `(compton_y, tau_e_los, sx_los)` simultaneously
/// so `ne_fn(r)`, `kt_fn(r)`, and `hypot(R, l)` are evaluated once per quadrature node instead of 3x.
#[inline]
fn integrate_sz_and_sx_los<FnNe, FnT>(
    r_proj_kpc: f64,
    scale_kpc: f64,
    ne_fn: &FnNe,
    kt_fn: &FnT,
) -> (f64, f64, f64)
where
    FnNe: Fn(f64) -> f64,
    FnT: Fn(f64) -> f64,
{
    if !r_proj_kpc.is_finite() || !scale_kpc.is_finite() {
        return (0.0, 0.0, 0.0);
    }
    let a = r_proj_kpc.hypot(scale_kpc).max(1.0);
    let table = los_quad_table();
    let r_proj2 = r_proj_kpc * r_proj_kpc;
    let safe_r = r_proj_kpc.abs() < 1.0e150;
    let mut sum_y = 0.0_f64;
    let mut sum_tau = 0.0_f64;
    let mut sum_sx = 0.0_f64;
    for &(sinh_u, cosh_u_du) in table {
        let l = a * sinh_u;
        let r = if safe_r && l.abs() < 1.0e150 {
            (r_proj2 + l * l).sqrt()
        } else {
            r_proj_kpc.hypot(l)
        };
        let ne = ne_fn(r).max(0.0);
        let kt = kt_fn(r).max(0.0);
        let ne_w = ne * cosh_u_du;
        let iy = ne_w * kt;
        if iy.is_finite() {
            sum_y += iy;
        }
        if ne_w.is_finite() {
            sum_tau += ne_w;
        }
        let isx = ne_w * ne * kt.sqrt();
        if isx.is_finite() {
            sum_sx += isx;
        }
    }
    let scale = (XRISM_SIGMA_T_CM2 / XRISM_ME_KEV) * (2.0 * a) * XRISM_KPC_TO_CM;
    let y = scale * sum_y;
    let tau = scale * XRISM_ME_KEV * sum_tau;
    let sx = scale * sum_sx;
    (
        if y.is_finite() && y >= 0.0 { y } else { 0.0 },
        if tau.is_finite() && tau >= 0.0 { tau } else { 0.0 },
        if sx.is_finite() && sx >= 0.0 { sx } else { 0.0 },
    )
}

/// Non-thermal pressure support fraction:
/// $P_{\rm NT}/P_{\rm tot} = \frac{\mu m_p \sigma_{\rm turb}^2}{k_B T + \mu m_p \sigma_{\rm turb}^2}$.
#[inline]
pub fn non_thermal_pressure_fraction(kt_kev: f64, sigma_turb_kms: f64) -> f64 {
    if !kt_kev.is_finite() || kt_kev <= 0.0 || !sigma_turb_kms.is_finite() {
        return 0.0;
    }
    let v_over_c = sigma_turb_kms / XRISM_C_KMS;
    let p_nt_equiv_kev = XRISM_MU_ICM * XRISM_MP_KEV * v_over_c * v_over_c;
    if !p_nt_equiv_kev.is_finite() {
        return 0.999;
    }
    let frac = p_nt_equiv_kev / (kt_kev + p_nt_equiv_kev);
    if frac.is_finite() {
        frac.clamp(0.0, 0.999)
    } else {
        0.999
    }
}

/// Adiabatic ICM sound speed $c_s = \sqrt{\gamma k_B T / (\mu m_p)}$ [km/s] with $\gamma = 5/3$.
#[inline]
pub fn icm_sound_speed_kms(kt_kev: f64) -> f64 {
    if !kt_kev.is_finite() || kt_kev <= 0.0 {
        return 0.0;
    }
    let gamma = 5.0 / 3.0;
    let cs = XRISM_C_KMS * (gamma * kt_kev / (XRISM_MU_ICM * XRISM_MP_KEV)).sqrt();
    if cs.is_finite() { cs } else { 0.0 }
}

/// Compute hydrostatic equilibrium mass profile $M_{\rm HSE}(r)$ [$M_\odot$] from arbitrary
/// monotonically increasing radius, electron density, and temperature arrays:
/// $M_{\rm HSE}(r) = -\frac{r k_B T}{G \mu m_p}\left(\frac{d\ln n_e}{d\ln r} + \frac{d\ln T}{d\ln r}\right)$.
/// Uses a 4th-order Lagrange polynomial derivative on $\ln r$ for interior points so strictly
/// hydrostatic polytropic profiles recover $M_{\rm HSE} = M_{\rm true}$ to $< 10^{-5}$.
pub fn compute_hse_mass_profile(
    r_kpc: &[f64],
    ne_cm3: &[f64],
    kt_kev: &[f64],
) -> Vec<f64> {
    let n = r_kpc.len().min(ne_cm3.len()).min(kt_kev.len());
    if n < 2 {
        return vec![0.0; n];
    }
    let ln_r: Vec<f64> = r_kpc[..n]
        .iter()
        .map(|&r| {
            if r.is_finite() && r > 0.0 {
                r.ln()
            } else {
                f64::NAN
            }
        })
        .collect();
    let ln_p: Vec<f64> = (0..n)
        .map(|i| {
            let ne = ne_cm3[i];
            let kt = kt_kev[i];
            if ne.is_finite() && kt.is_finite() && ne > 0.0 && kt > 0.0 {
                let p = ne * kt;
                if p.is_finite() && p > 0.0 {
                    p.ln()
                } else {
                    ne.ln() + kt.ln()
                }
            } else {
                f64::NAN
            }
        })
        .collect();

    // Evaluate exact Lagrange polynomial derivative at x_eval using stencil indices `idx`.
    // Returns `None` if the stencil is singular (duplicate or non-finite nodes).
    let lagrange_deriv = |idx: &[usize], x_eval: f64| -> Option<f64> {
        if idx.len() < 2 || !x_eval.is_finite() {
            return None;
        }
        let mut deriv = 0.0;
        for &j in idx {
            let xj = ln_r[j];
            if !xj.is_finite() || !ln_p[j].is_finite() {
                return None;
            }
            let mut denom = 1.0;
            for &m in idx {
                if m != j {
                    let diff = xj - ln_r[m];
                    if !diff.is_finite() || diff.abs() < 1e-12 {
                        return None;
                    }
                    denom *= diff;
                }
            }
            if !denom.is_finite() || denom.abs() < 1e-30 {
                return None;
            }
            let mut num = 0.0;
            for &k in idx {
                if k == j {
                    continue;
                }
                let mut prod = 1.0;
                for &m in idx {
                    if m != j && m != k {
                        prod *= x_eval - ln_r[m];
                    }
                }
                num += prod;
            }
            deriv += ln_p[j] * (num / denom);
        }
        if deriv.is_finite() { Some(deriv) } else { None }
    };

    // Fallback stencil builder when the default window contains duplicate or invalid radii:
    // collect up to `max_pts` nearest indices with distinct finite positive radii around `i`.
    let build_unique_stencil = |i: usize, max_pts: usize| -> Vec<usize> {
        if !r_kpc[i].is_finite() || r_kpc[i] <= 0.0 || !ln_r[i].is_finite() || !ln_p[i].is_finite() {
            return Vec::new();
        }
        let mut unique = Vec::with_capacity(max_pts);
        unique.push(i);
        let try_add = |k: usize, unique: &mut Vec<usize>| {
            if unique.len() >= max_pts {
                return;
            }
            if !r_kpc[k].is_finite() || r_kpc[k] <= 0.0 || !ln_r[k].is_finite() || !ln_p[k].is_finite() {
                return;
            }
            if unique.iter().all(|&u| (ln_r[k] - ln_r[u]).abs() >= 1e-12) {
                unique.push(k);
            }
        };
        for d in 1..n {
            if unique.len() >= max_pts {
                break;
            }
            if i >= d {
                try_add(i - d, &mut unique);
            }
            if i + d < n {
                try_add(i + d, &mut unique);
            }
        }
        unique
    };

    const HSE_MASS_COEFF: f64 = -(XRISM_KPC_TO_CM * XRISM_KEV_TO_ERG)
        / (XRISM_G_CGS * XRISM_MU_ICM * XRISM_MP_G * XRISM_MSUN_G);
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let dln_p = if !ln_r[i].is_finite() || !ln_p[i].is_finite() {
            0.0
        } else if n >= 5 {
            let stencil: [usize; 5] = if i < 2 {
                [0, 1, 2, 3, 4]
            } else if i + 2 >= n {
                [n - 5, n - 4, n - 3, n - 2, n - 1]
            } else {
                [i - 2, i - 1, i, i + 1, i + 2]
            };
            lagrange_deriv(&stencil, ln_r[i]).unwrap_or_else(|| {
                let unique = build_unique_stencil(i, 5);
                lagrange_deriv(&unique, ln_r[i]).unwrap_or(0.0)
            })
        } else if n >= 3 {
            let stencil: [usize; 3] = if i == 0 {
                [0, 1, 2]
            } else if i == n - 1 {
                [n - 3, n - 2, n - 1]
            } else {
                [i - 1, i, i + 1]
            };
            lagrange_deriv(&stencil, ln_r[i]).unwrap_or_else(|| {
                let unique = build_unique_stencil(i, 3);
                lagrange_deriv(&unique, ln_r[i]).unwrap_or(0.0)
            })
        } else {
            let dr = ln_r[1] - ln_r[0];
            if !dr.is_finite() || dr.abs() < 1e-12 || !ln_p[0].is_finite() || !ln_p[1].is_finite() {
                0.0
            } else {
                (ln_p[1] - ln_p[0]) / dr
            }
        };

        let r_val = if r_kpc[i].is_finite() { r_kpc[i].max(0.0) } else { 0.0 };
        let kt_val = if kt_kev[i].is_finite() { kt_kev[i].max(0.0) } else { 0.0 };
        let m_msun = HSE_MASS_COEFF * r_val * kt_val * dln_p;
        out.push(if m_msun.is_finite() { m_msun.max(0.0) } else { 0.0 });
    }
    out
}

/// Compute strictly hydrostatic polytropic gas profile and exact analytical gravitating mass
/// $M_{\rm true}(r)$ for verification: $n_e(r) = n_{e,0} [1 + (r/r_c)^2]^{-3\beta/2}$,
/// $k_B T(r) = k_B T_0 (n_e / n_{e,0})^{\Gamma - 1}$.
pub fn polytropic_hydrostatic_profile(
    r_kpc: &[f64],
    ne0_cm3: f64,
    kt0_kev: f64,
    rc_kpc: f64,
    beta: f64,
    polytropic_gamma: f64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = r_kpc.len();
    if !ne0_cm3.is_finite()
        || !kt0_kev.is_finite()
        || !rc_kpc.is_finite()
        || !beta.is_finite()
        || !polytropic_gamma.is_finite()
        || ne0_cm3 < 0.0
        || kt0_kev < 0.0
        || rc_kpc <= 0.0
    {
        return (vec![0.0; n], vec![0.0; n], vec![0.0; n]);
    }
    const HSE_MASS_COEFF: f64 = -(XRISM_KPC_TO_CM * XRISM_KEV_TO_ERG)
        / (XRISM_G_CGS * XRISM_MU_ICM * XRISM_MP_G * XRISM_MSUN_G);
    let inv_rc = 1.0 / rc_kpc;
    let neg_1p5_beta = -1.5 * beta;
    let gam_m1 = polytropic_gamma - 1.0;
    let slope_coeff = -3.0 * beta * polytropic_gamma;
    let mut ne = Vec::with_capacity(n);
    let mut kt = Vec::with_capacity(n);
    let mut m_true = Vec::with_capacity(n);
    for &r in r_kpc {
        if !r.is_finite() || r < 0.0 {
            ne.push(0.0);
            kt.push(0.0);
            m_true.push(0.0);
            continue;
        }
        let u = r * inv_rc;
        let x2 = u * u;
        let one_plus_x2 = 1.0 + x2;
        let density_factor = one_plus_x2.powf(neg_1p5_beta);
        let n_i = ne0_cm3 * density_factor;
        let t_i = kt0_kev * density_factor.powf(gam_m1);
        // Exact analytic slope: d ln(n_e * T)/d ln r = Gamma * d ln n_e / d ln r = -3 * beta * Gamma * x^2 / (1 + x^2)
        // Guard against Inf/Inf = NaN when x^2 overflows at extreme radii.
        let x2_frac = if x2.is_finite() {
            x2 / one_plus_x2
        } else {
            1.0
        };
        let slope = slope_coeff * x2_frac;
        let m_msun = HSE_MASS_COEFF * r * t_i * slope;
        ne.push(if n_i.is_finite() { n_i } else { 0.0 });
        kt.push(if t_i.is_finite() { t_i } else { 0.0 });
        m_true.push(if m_msun.is_finite() {
            m_msun.max(0.0)
        } else {
            0.0
        });
    }
    (ne, kt, m_true)
}

/// Deterministic SplitMix64 PRNG for repeatable Poisson count realizations and kSZ eddies.
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        let bits = self.next_u64() >> 11;
        ((bits as f64) + 0.5) * (1.0 / ((1u64 << 53) as f64))
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1e-12, 1.0 - 1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }

    fn sample_poisson(&mut self, lambda: f64) -> f64 {
        if !lambda.is_finite() || lambda <= 0.0 {
            return 0.0;
        }
        if lambda < 30.0 {
            // Exact Knuth algorithm
            let l = (-lambda).exp();
            let mut k = 0u64;
            let mut p = 1.0;
            loop {
                k += 1;
                p *= self.next_f64();
                if p <= l {
                    return (k - 1) as f64;
                }
            }
        } else {
            // High-count continuity-corrected normal approximation (exact to <0.5% skewness at lambda >= 30)
            let z = self.next_normal();
            (lambda + lambda.sqrt() * z).round().max(0.0)
        }
    }
}

/// AtomDB-calibrated CIE line emissivities for Fe XXV (`w, x, y, z`) and Fe XXVI (`Lyα1, Lyα2`)
/// normalized relative to the Fe XXV `w` peak at $k_B T = 4.5$ keV, $Z_{\rm Fe} = 1\,Z_\odot$.
pub fn cie_fe_k_emissivities(kt_kev: f64, z_fe_solar: f64) -> [f64; 6] {
    if !kt_kev.is_finite() || !z_fe_solar.is_finite() || kt_kev <= 0.0 || z_fe_solar <= 0.0 {
        return [0.0; 6];
    }
    let t = kt_kev.clamp(0.4, 25.0);
    let z_fe = z_fe_solar;
    let log_t_kev = t.log10();

    // Fe XXV He-like CIE ionization fraction + excitation factor:
    // Ionization peak aligned with `crate::xray::XrayLine::FeXXV::peak_log_t()` (log T = 7.60 -> kT = 3.43 keV,
    // log10(kT/keV) = 0.535), with thermal excitation tilting the emissivity peak to ~4.0 keV.
    let d25 = (log_t_kev - 0.535) / 0.32;
    let fe25_env = (-0.5 * d25 * d25).exp() * (t / 4.0).powf(0.18).min(1.35);

    // Temperature-dependent G(T) = (x+y+z)/w ratio (AtomDB 3.0.9: decreases gently with kT)
    let g_scale = (4.0 / t).powf(0.14).clamp(0.75, 1.30);
    let e_w = z_fe * fe25_env * 1.00;
    let e_x = z_fe * fe25_env * 0.25 * g_scale;
    let e_y = z_fe * fe25_env * 0.29 * g_scale;
    let e_z = z_fe * fe25_env * 0.54 * g_scale;

    // Fe XXVI H-like CIE ionization fraction + excitation factor: peaks around kT ~ 10.5 keV
    let d26 = (log_t_kev - 1.02) / 0.28;
    let fe26_env = (-0.5 * d26 * d26).exp() * (-(-t / 2.8).exp_m1());
    let e_lya1 = z_fe * fe26_env * 0.86;
    let e_lya2 = z_fe * fe26_env * 0.43; // exact 2:1 fine-structure statistical weight

    [e_w, e_x, e_y, e_z, e_lya1, e_lya2]
        .map(|v| if v.is_finite() && v >= 0.0 { v } else { 0.0 })
}

/// Thermal bremsstrahlung Gaunt factor approximation in the hard X-ray band.
#[inline]
fn gaunt_ff_hard(energy_kev: f64, kt_kev: f64) -> f64 {
    ((kt_kev / energy_kev.max(0.1)).powf(0.30)).clamp(0.72, 2.4)
}

/// Extract cluster bulk parameters directly from an active `GasSnapshot` when available.
/// Whether the cells can supply the cluster that the X-ray lab models.
pub fn snapshot_is_cluster(snapshot: &GasSnapshot) -> bool {
    derive_params_from_snapshot(snapshot).is_some()
}

/// `None` when no hot gas lies within R500 or in the core, or when it is cooler than the 0.8 keV the lines are modelled from.
fn derive_params_from_snapshot(snapshot: &GasSnapshot) -> Option<XrismClusterPresetSpec> {
    let mut base = XrismClusterPreset::ActiveSnapshot.spec();
    let n = snapshot.len();
    if n == 0 {
        return None;
    }
    let center = snapshot.effective_center_kpc();
    let rvir = if snapshot.meta.rvir_kpc.is_finite() {
        snapshot.meta.rvir_kpc.max(200.0)
    } else {
        200.0
    };
    let r500 = (rvir * 0.65).max(300.0);

    let accumulate = |t_min_k: f64| -> (f64, f64, f64, f64, f64, f64, f64) {
        let mut w_sum = 0.0_f64;
        let mut t_sum = 0.0_f64;
        let mut v_sum = 0.0_f64;
        let mut v2_sum = 0.0_f64;
        let mut z_sum = 0.0_f64;
        let mut core_ne_vol = 0.0_f64;
        let mut core_vol = 0.0_f64;

        for i in 0..n {
            let t_k = snapshot.temp_k[i] as f64;
            if !t_k.is_finite() || t_k < t_min_k {
                continue;
            }
            let ne = snapshot.electron_density(i);
            let nh = (snapshot.nh_cm3[i] as f64).max(0.0);
            if !ne.is_finite() || ne <= 0.0 || !nh.is_finite() || nh <= 0.0 {
                continue;
            }
            let [dx, dy, dz] = snapshot.delta_kpc(
                [
                    snapshot.x_kpc[i] as f64,
                    snapshot.y_kpc[i] as f64,
                    snapshot.z_kpc[i] as f64,
                ],
                center,
            );
            let r = (dx * dx + dy * dy + dz * dz).sqrt();
            if !r.is_finite() || r > r500 {
                continue;
            }
            let (vol_kpc3, _) = crate::volume::cell_volume_and_h_kpc(
                snapshot.mass_msun[i],
                snapshot.nh_cm3[i],
                snapshot.hsml_kpc[i],
            );
            if !vol_kpc3.is_finite() || vol_kpc3 <= 0.0 {
                continue;
            }
            let t_kev = t_k * XRISM_KB_KEV_K;
            let em_w = ne * nh * t_kev.sqrt() * vol_kpc3;
            let vz = snapshot.vz_kms[i] as f64;
            let z_raw = snapshot.metallicity_zsun[i] as f64;
            if !em_w.is_finite() || !vz.is_finite() || !z_raw.is_finite() {
                continue;
            }
            let z_fe = z_raw.clamp(0.05, 2.5);
            let w_t = em_w * t_kev;
            let w_v = em_w * vz;
            let w_v2 = w_v * vz;
            let w_z = em_w * z_fe;
            if !w_t.is_finite() || !w_v.is_finite() || !w_v2.is_finite() || !w_z.is_finite() {
                continue;
            }
            w_sum += em_w;
            t_sum += w_t;
            v_sum += w_v;
            v2_sum += w_v2;
            z_sum += w_z;
            if r < 0.08 * r500 {
                let ne_v = ne * vol_kpc3;
                if ne_v.is_finite() {
                    core_ne_vol += ne_v;
                    core_vol += vol_kpc3;
                }
            }
        }
        (w_sum, t_sum, v_sum, v2_sum, z_sum, core_ne_vol, core_vol)
    };

    // Prefer hot ICM (T >= 5e6 K); fall back to warm-hot gas (T >= 5e5 K) if no cells reach 5e6 K.
    let mut stats = accumulate(5.0e6);
    if stats.0 <= 0.0 {
        stats = accumulate(5.0e5);
    }
    let (w_sum, t_sum, v_sum, v2_sum, z_sum, core_ne_vol, core_vol) = stats;

    let kt_raw = t_sum / w_sum;
    if w_sum.is_finite() && w_sum > 0.0 && kt_raw >= 0.8 && core_vol > 0.0 {
        let vb_raw = v_sum / w_sum;
        let zfe_raw = z_sum / w_sum;
        if kt_raw.is_finite() {
            base.kt_kev = kt_raw.clamp(0.8, 18.0);
        }
        if vb_raw.is_finite() {
            let vb = vb_raw.clamp(-1500.0, 1500.0);
            base.v_bulk_kms = vb;
            let sig_raw = ((v2_sum / w_sum) - vb * vb).max(0.0).sqrt();
            if sig_raw.is_finite() {
                base.sigma_turb_kms = sig_raw.clamp(20.0, 900.0);
            }
        }
        if zfe_raw.is_finite() {
            base.z_fe_solar = zfe_raw.clamp(0.05, 2.5);
        }
        base.r500_kpc = r500;
        if core_vol.is_finite() && core_vol > 0.0 {
            let ne0_raw = core_ne_vol / core_vol;
            if ne0_raw.is_finite() {
                base.ne0_cm3 = ne0_raw.clamp(5e-4, 0.25);
            }
        }
        base.redshift = if snapshot.meta.redshift.is_finite() {
            snapshot.meta.redshift.max(0.005)
        } else {
            base.redshift
        };
        base.label = format!("Active Snapshot ({})", snapshot.meta.name);
        return Some(base);
    }
    None
}

/// Joint Levenberg-Marquardt fit to the Fe-K complex `(z, y, x, w, Lyα2, Lyα1)` recovering
/// the Doppler-shifted Fe XXV `z` centroid `mu_z` and total Gaussian width `sigma_z` (keV).
///
/// The initialization window, fitting window, step clamps, and width bounds all scale with the
/// rest-frame instrumental LSF `sigma_lsf_rest_kev = (1 + redshift) * sigma_lsf_obs_kev`.
/// To prevent amplitude/centroid collinearity when the six line profiles overlap heavily under
/// broad LSF or high turbulence, a 3-parameter tied-ratio LM fit `(scale, mu_z, sigma_z)` using
/// the CIE relative line weights `rel_line_weights` (`[z, y, x, w, Lyα2, Lyα1]`) is performed
/// first. Only when the recovered line width leaves neighboring lines well-resolved
/// (`sigma_z < 0.7 * (E_x - E_y)`) does the solver refine with an 8-parameter free-amplitude
/// LM pass, strictly accepting only residual-decreasing steps.
/// Blindly estimate the Doppler-shifted Fe XXV `z` centroid from continuum-subtracted
/// observed counts by cross-correlating the Fe-K complex template across `v_bulk in [-1500, +1500] km/s`
/// without peeking at the simulation ground-truth bulk velocity.
fn estimate_blind_fe25_z_centroid(
    energy_kev: &[f64],
    obs_line: &[f64],
    sigma_lsf_rest_kev: f64,
    rel_line_weights: [f64; 6],
) -> f64 {
    let ratios: [f64; 6] = [
        1.0,
        FE25_Y_KEV / FE25_Z_KEV,
        FE25_X_KEV / FE25_Z_KEV,
        FE25_W_KEV / FE25_Z_KEV,
        FE26_LYA2_KEV / FE25_Z_KEV,
        FE26_LYA1_KEV / FE25_Z_KEV,
    ];
    let w_sum: f64 = rel_line_weights.iter().map(|v| v.max(0.0)).sum();
    let weights = if w_sum > 0.0 {
        rel_line_weights.map(|v| v.max(0.0) / w_sum)
    } else {
        [1.0 / 6.0; 6]
    };
    let sig_t = sigma_lsf_rest_kev.max(0.004);
    let inv_2s2 = 0.5 / (sig_t * sig_t);

    let mut best_e_z = FE25_Z_KEV;
    let mut best_score = f64::NEG_INFINITY;
    // Coarse scan over v_bulk in [-1500, +1500] km/s in 100 km/s steps (~2.2 eV)
    for step in -15..=15 {
        let v_kms = (step as f64) * 100.0;
        let cand_e_z = FE25_Z_KEV * (1.0 - v_kms / XRISM_C_KMS);
        let mu_k = ratios.map(|r| cand_e_z * r);
        let mut score = 0.0_f64;
        for (&e, &f) in energy_kev.iter().zip(obs_line.iter()) {
            let mut tmpl = 0.0_f64;
            for k in 0..6 {
                let d = e - mu_k[k];
                let arg = d * d * inv_2s2;
                if arg < 18.0 {
                    tmpl += weights[k] * (-arg).exp();
                }
            }
            score += f * tmpl;
        }
        if score > best_score {
            best_score = score;
            best_e_z = cand_e_z;
        }
    }
    // Fine scan ±120 km/s around coarse peak in 20 km/s steps (~0.44 eV)
    let coarse_e_z = best_e_z;
    for step in -6..=6 {
        let cand_e_z = coarse_e_z * (1.0 - ((step as f64) * 20.0) / XRISM_C_KMS);
        let mu_k = ratios.map(|r| cand_e_z * r);
        let mut score = 0.0_f64;
        for (&e, &f) in energy_kev.iter().zip(obs_line.iter()) {
            let mut tmpl = 0.0_f64;
            for k in 0..6 {
                let d = e - mu_k[k];
                let arg = d * d * inv_2s2;
                if arg < 18.0 {
                    tmpl += weights[k] * (-arg).exp();
                }
            }
            score += f * tmpl;
        }
        if score > best_score {
            best_score = score;
            best_e_z = cand_e_z;
        }
    }
    best_e_z
}

#[cfg(test)]
fn fit_fe_k_complex(
    energy_kev: &[f64],
    line_flux: &[f64],
    e_z_guess: f64,
    sigma_lsf_rest_kev: f64,
    w_rs_broaden: f64,
    rel_line_weights: [f64; 6],
) -> (f64, f64) {
    fit_fe_k_complex_weighted(
        energy_kev,
        line_flux,
        None,
        e_z_guess,
        sigma_lsf_rest_kev,
        w_rs_broaden,
        rel_line_weights,
    )
}

fn fit_fe_k_complex_weighted(
    energy_kev: &[f64],
    line_flux: &[f64],
    inv_var: Option<&[f64]>,
    e_z_guess: f64,
    sigma_lsf_rest_kev: f64,
    w_rs_broaden: f64,
    rel_line_weights: [f64; 6],
) -> (f64, f64) {
    const N_LINES: usize = 6;
    const N_PARAMS: usize = N_LINES + 2;

    let ratios: [f64; N_LINES] = [
        1.0,
        FE25_Y_KEV / FE25_Z_KEV,
        FE25_X_KEV / FE25_Z_KEV,
        FE25_W_KEV / FE25_Z_KEV,
        FE26_LYA2_KEV / FE25_Z_KEV,
        FE26_LYA1_KEV / FE25_Z_KEV,
    ];
    let scale2: [f64; N_LINES] = [
        ratios[0] * ratios[0],
        ratios[1] * ratios[1],
        ratios[2] * ratios[2],
        (ratios[3] * w_rs_broaden) * (ratios[3] * w_rs_broaden),
        ratios[4] * ratios[4],
        ratios[5] * ratios[5],
    ];

    let w_sum_raw: f64 = rel_line_weights.iter().map(|v| v.max(0.0)).sum();
    let weights: [f64; N_LINES] = if w_sum_raw > 0.0 {
        rel_line_weights.map(|v| v.max(0.0) / w_sum_raw)
    } else {
        [1.0 / (N_LINES as f64); N_LINES]
    };

    let sig_lsf = sigma_lsf_rest_kev.max(0.0);
    let sig_lsf2 = sig_lsf * sig_lsf;
    let width_scale = sig_lsf.max(0.004);
    let init_half_win = (1.5 * width_scale).max(0.014);

    let mut sum_w = 0.0;
    let mut sum_e = 0.0;
    let mut sum_e2 = 0.0;
    let mut peak_z = 0.0_f64;

    for (&e, &f) in energy_kev.iter().zip(line_flux.iter()) {
        if (e - e_z_guess).abs() <= init_half_win && f > 0.0 {
            sum_w += f;
            sum_e += f * e;
            sum_e2 += f * e * e;
            if f > peak_z {
                peak_z = f;
            }
        }
    }
    if sum_w <= 0.0 || peak_z <= 0.0 {
        return (e_z_guess, sig_lsf.max(0.003));
    }

    let m1 = sum_e / sum_w;
    let sig_est = ((sum_e2 / sum_w) - m1 * m1).max(1e-9).sqrt();
    let max_init_sig = (2.5 * sig_lsf).max(0.025);
    let mut sigma_z = sig_est.clamp(0.001, max_init_sig).max(sig_lsf * 1.02);
    let mut mu_z = e_z_guess;

    let pad = (4.0 * sigma_z.max(sig_lsf).max(0.005)).max(0.038);
    let lo_win = e_z_guess - pad;
    let hi_win = e_z_guess * ratios[N_LINES - 1] + pad;

    // Pre-slice the fitting window once (energy_kev is sorted ascending) so LM loops only visit in-window bins.
    let n_common = energy_kev.len().min(line_flux.len());
    let win_lo = energy_kev[..n_common].partition_point(|&e| e < lo_win);
    let win_hi = energy_kev[..n_common].partition_point(|&e| e <= hi_win);
    let win_e = &energy_kev[win_lo..win_hi];
    let win_f = &line_flux[win_lo..win_hi];
    let win_w: Option<&[f64]> = inv_var.map(|w| &w[win_lo..win_hi.min(w.len())]);
    if win_e.len() < N_LINES {
        return (e_z_guess, sig_lsf.max(0.003));
    }

    let line_sigmas = |sz: f64| -> ([f64; N_LINES], [f64; N_LINES]) {
        let var_intr = (sz * sz - sig_lsf2).max(0.0);
        let mut sk = [0.0; N_LINES];
        let mut dsk_dsz = [1.0; N_LINES];
        for k in 0..N_LINES {
            sk[k] = (sig_lsf2 + scale2[k] * var_intr).sqrt().max(5e-5);
            dsk_dsz[k] = if var_intr > 0.0 {
                scale2[k] * sz / sk[k]
            } else {
                scale2[k]
            };
        }
        (sk, dsk_dsz)
    };

    let min_sig = sig_lsf.max(5e-5);
    let max_sig = (4.0 * sig_lsf + 0.08).max(0.08);
    let max_mu_step = (0.5 * sig_lsf).max(0.015);
    let max_mu_shift = (0.05 * e_z_guess).max(0.15);
    let mu_min = e_z_guess - max_mu_shift;
    let mu_max = e_z_guess + max_mu_shift;

    // Stage 1: 3-parameter tied-ratio Levenberg-Marquardt fit `(scale, mu_z, sigma_z)`.
    // Tying the integrated flux ratios to `weights` eliminates the amplitude-centroid
    // collinearity when the 6 Gaussian profiles overlap heavily under broad LSF.
    let eval_tied_sse = |scale: f64, mu: f64, sz: f64| -> f64 {
        let (sk, _) = line_sigmas(sz);
        let mut mu_k = [0.0_f64; N_LINES];
        let mut inv_sk = [0.0_f64; N_LINES];
        let mut w_inv_sk = [0.0_f64; N_LINES];
        for k in 0..N_LINES {
            mu_k[k] = mu * ratios[k];
            inv_sk[k] = 1.0 / sk[k];
            w_inv_sk[k] = weights[k] * inv_sk[k];
        }
        let mut sse = 0.0;
        for (idx_b, (&e, &obs)) in win_e.iter().zip(win_f.iter()).enumerate() {
            let mut model = 0.0;
            for k in 0..N_LINES {
                let z = (e - mu_k[k]) * inv_sk[k];
                model += w_inv_sk[k] * (-0.5 * z * z).exp();
            }
            let r = obs - scale * model;
            let wt = win_w.and_then(|w| w.get(idx_b).copied()).unwrap_or(1.0);
            sse += wt * r * r;
        }
        sse
    };

    let (sk_init, _) = line_sigmas(sigma_z);
    let mut bb = 0.0;
    let mut by = 0.0;
    let mut obs_norm2 = 0.0;
    let mut mu_init = [0.0_f64; N_LINES];
    let mut inv_sk_init = [0.0_f64; N_LINES];
    let mut w_inv_sk_init = [0.0_f64; N_LINES];
    for k in 0..N_LINES {
        mu_init[k] = mu_z * ratios[k];
        inv_sk_init[k] = 1.0 / sk_init[k];
        w_inv_sk_init[k] = weights[k] * inv_sk_init[k];
    }
    for (idx_b, (&e, &obs)) in win_e.iter().zip(win_f.iter()).enumerate() {
        let mut basis = 0.0;
        for k in 0..N_LINES {
            let z = (e - mu_init[k]) * inv_sk_init[k];
            basis += w_inv_sk_init[k] * (-0.5 * z * z).exp();
        }
        let wt = win_w.and_then(|w| w.get(idx_b).copied()).unwrap_or(1.0);
        bb += wt * basis * basis;
        by += wt * basis * obs;
        obs_norm2 += wt * obs * obs;
    }
    let mut scale = if bb > 0.0 { (by / bb).max(1e-12) } else { peak_z.max(1e-12) };
    let mut sse = eval_tied_sse(scale, mu_z, sigma_z);
    let mut lambda = 1e-4_f64;

    for _ in 0..40 {
        if sse <= 1e-26 * obs_norm2.max(1.0) {
            break;
        }
        let (sk, dsk_dsz) = line_sigmas(sigma_z);
        let mut mu_k = [0.0_f64; N_LINES];
        let mut inv_sk = [0.0_f64; N_LINES];
        let mut w_inv_sk = [0.0_f64; N_LINES];
        let mut ratio_inv_sk = [0.0_f64; N_LINES];
        let mut dsk_inv_sk = [0.0_f64; N_LINES];
        for k in 0..N_LINES {
            mu_k[k] = mu_z * ratios[k];
            inv_sk[k] = 1.0 / sk[k];
            w_inv_sk[k] = weights[k] * inv_sk[k];
            ratio_inv_sk[k] = ratios[k] * inv_sk[k];
            dsk_inv_sk[k] = dsk_dsz[k] * inv_sk[k];
        }
        let mut h = [[0.0_f64; 3]; 3];
        let mut g = [0.0_f64; 3];

        for (idx_b, (&e, &obs)) in win_e.iter().zip(win_f.iter()).enumerate() {
            let mut basis = 0.0;
            let mut d_mu = 0.0;
            let mut d_sig = 0.0;
            for k in 0..N_LINES {
                let z = (e - mu_k[k]) * inv_sk[k];
                let ex = (-0.5 * z * z).exp();
                let bk = w_inv_sk[k] * ex;
                let mk = scale * bk;
                basis += bk;
                d_mu += mk * z * ratio_inv_sk[k];
                d_sig += mk * (z * z - 1.0) * dsk_inv_sk[k];
            }
            let j = [basis, d_mu, d_sig];
            let r = obs - scale * basis;
            let wt = win_w.and_then(|w| w.get(idx_b).copied()).unwrap_or(1.0);
            for a in 0..3 {
                g[a] += wt * j[a] * r;
                for b in a..3 {
                    h[a][b] += wt * j[a] * j[b];
                }
            }
        }
        for a in 0..3 {
            for b in (a + 1)..3 {
                h[b][a] = h[a][b];
            }
        }

        let mut accepted = false;
        let mut converged = false;
        let max_sig_step = (0.5 * sigma_z).max(0.005);
        for _ in 0..8 {
            let mut h_damp = h;
            for (a, row) in h_damp.iter_mut().enumerate() {
                row[a] += lambda * row[a].max(1e-12);
            }
            if let Some(d) = solve_linear(h_damp, g) {
                let cand_scale = (scale + d[0]).max(1e-12);
                let cand_mu = (mu_z + d[1].clamp(-max_mu_step, max_mu_step)).clamp(mu_min, mu_max);
                let cand_sig = (sigma_z + d[2].clamp(-max_sig_step, max_sig_step))
                    .clamp(min_sig, max_sig);
                let cand_sse = eval_tied_sse(cand_scale, cand_mu, cand_sig);
                if cand_sse < sse {
                    let dm = (cand_mu - mu_z).abs();
                    let ds = (cand_sig - sigma_z).abs();
                    scale = cand_scale;
                    mu_z = cand_mu;
                    sigma_z = cand_sig;
                    sse = cand_sse;
                    lambda = (lambda * 0.3).max(1e-12);
                    accepted = true;
                    if dm < 1e-10 && ds < 1e-10 {
                        converged = true;
                    }
                    break;
                }
            }
            lambda = (lambda * 5.0).min(1e10);
        }
        if !accepted || converged {
            break;
        }
    }

    // Stage 2: Only when neighboring Fe XXV lines are well-resolved (`sigma_z < 0.7 * (E_x - E_y)`),
    // refine with an 8-parameter free-amplitude Levenberg-Marquardt pass initialized from Stage 1.
    // Under broad LSF or strong turbulent blending, freeing all 6 amplitudes is collinear with
    // `mu_z`, so we retain the constrained tied-ratio solution.
    let min_line_sep_kev = FE25_X_KEV - FE25_Y_KEV;
    if sigma_z >= 0.7 * min_line_sep_kev || sse <= 1e-22 * obs_norm2.max(1.0) {
        return (mu_z, sigma_z);
    }

    let (sk_stage1, _) = line_sigmas(sigma_z);
    let mut amps = [0.0_f64; N_LINES];
    for k in 0..N_LINES {
        amps[k] = (scale * weights[k] / sk_stage1[k]).max(0.0);
    }

    let eval_free_sse = |a_vec: &[f64; N_LINES], mu: f64, sz: f64| -> f64 {
        let (sk, _) = line_sigmas(sz);
        let mut mu_k = [0.0_f64; N_LINES];
        let mut inv_sk = [0.0_f64; N_LINES];
        for k in 0..N_LINES {
            mu_k[k] = mu * ratios[k];
            inv_sk[k] = 1.0 / sk[k];
        }
        let mut err2 = 0.0;
        for (idx_b, (&e, &obs)) in win_e.iter().zip(win_f.iter()).enumerate() {
            let mut model = 0.0;
            for k in 0..N_LINES {
                let z = (e - mu_k[k]) * inv_sk[k];
                model += a_vec[k] * (-0.5 * z * z).exp();
            }
            let r = obs - model;
            let wt = win_w.and_then(|w| w.get(idx_b).copied()).unwrap_or(1.0);
            err2 += wt * r * r;
        }
        err2
    };

    let mut free_sse = eval_free_sse(&amps, mu_z, sigma_z);
    let mut free_lambda = 1e-4_f64;

    for _ in 0..24 {
        if free_sse <= 1e-26 * obs_norm2.max(1.0) {
            break;
        }
        let (sk, dsk_dsz) = line_sigmas(sigma_z);
        let mut mu_k = [0.0_f64; N_LINES];
        let mut inv_sk = [0.0_f64; N_LINES];
        let mut ratio_inv_sk = [0.0_f64; N_LINES];
        let mut dsk_inv_sk = [0.0_f64; N_LINES];
        for k in 0..N_LINES {
            mu_k[k] = mu_z * ratios[k];
            inv_sk[k] = 1.0 / sk[k];
            ratio_inv_sk[k] = ratios[k] * inv_sk[k];
            dsk_inv_sk[k] = dsk_dsz[k] * inv_sk[k];
        }
        let mut h = [[0.0_f64; N_PARAMS]; N_PARAMS];
        let mut g = [0.0_f64; N_PARAMS];

        for (idx_b, (&e, &obs)) in win_e.iter().zip(win_f.iter()).enumerate() {
            let mut j = [0.0_f64; N_PARAMS];
            let mut model = 0.0;
            let mut d_mu = 0.0;
            let mut d_sig = 0.0;
            for k in 0..N_LINES {
                let z = (e - mu_k[k]) * inv_sk[k];
                let ex = (-0.5 * z * z).exp();
                let m = amps[k] * ex;
                j[k] = ex;
                model += m;
                d_mu += m * z * ratio_inv_sk[k];
                d_sig += m * z * z * dsk_inv_sk[k];
            }
            j[N_LINES] = d_mu;
            j[N_LINES + 1] = d_sig;
            let r = obs - model;
            let wt = win_w.and_then(|w| w.get(idx_b).copied()).unwrap_or(1.0);
            for a in 0..N_PARAMS {
                g[a] += wt * j[a] * r;
                for b in a..N_PARAMS {
                    h[a][b] += wt * j[a] * j[b];
                }
            }
        }
        for a in 0..N_PARAMS {
            for b in (a + 1)..N_PARAMS {
                h[b][a] = h[a][b];
            }
        }

        let mut accepted = false;
        let max_sig_step = (0.5 * sigma_z).max(0.005);
        for _ in 0..8 {
            let mut h_damp = h;
            for (a, row) in h_damp.iter_mut().enumerate() {
                row[a] += free_lambda * row[a].max(1e-12);
            }
            if let Some(d) = solve_linear(h_damp, g) {
                let mut cand_amps = amps;
                for k in 0..N_LINES {
                    cand_amps[k] = (amps[k] + d[k]).max(0.0);
                }
                let cand_mu =
                    (mu_z + d[N_LINES].clamp(-max_mu_step, max_mu_step)).clamp(mu_min, mu_max);
                let cand_sig = (sigma_z + d[N_LINES + 1].clamp(-max_sig_step, max_sig_step))
                    .clamp(min_sig, max_sig);
                let cand_sse = eval_free_sse(&cand_amps, cand_mu, cand_sig);
                if cand_sse < free_sse {
                    let dm = (cand_mu - mu_z).abs();
                    let ds = (cand_sig - sigma_z).abs();
                    amps = cand_amps;
                    mu_z = cand_mu;
                    sigma_z = cand_sig;
                    free_sse = cand_sse;
                    free_lambda = (free_lambda * 0.3).max(1e-12);
                    accepted = true;
                    if dm < 1e-10 && ds < 1e-10 {
                        return (mu_z, sigma_z);
                    }
                    break;
                }
            }
            free_lambda = (free_lambda * 5.0).min(1e10);
        }
        if !accepted {
            break;
        }
    }
    (mu_z, sigma_z)
}

fn solve_linear<const N: usize>(mut a: [[f64; N]; N], mut b: [f64; N]) -> Option<[f64; N]> {
    for col in 0..N {
        let mut piv = col;
        for row in (col + 1)..N {
            if a[row][col].abs() > a[piv][col].abs() {
                piv = row;
            }
        }
        if a[piv][col].abs() < 1e-24 {
            return None;
        }
        if piv != col {
            a.swap(col, piv);
            b.swap(col, piv);
        }
        let inv_diag = 1.0 / a[col][col];
        for row in (col + 1)..N {
            let f = a[row][col] * inv_diag;
            for k in col..N {
                a[row][k] -= f * a[col][k];
            }
            b[row] -= f * b[col];
        }
    }
    let mut x = [0.0; N];
    for i in (0..N).rev() {
        let mut s = b[i];
        for k in (i + 1)..N {
            s -= a[i][k] * x[k];
        }
        x[i] = s / a[i][i];
    }
    if x.iter().all(|v| v.is_finite()) {
        Some(x)
    } else {
        None
    }
}

/// Synthesize a high-resolution XRISM Resolve 5 eV Fe-K microcalorimeter spectrum (6.4–7.1 keV)
/// with CIE emissivities, resonance scattering $\tau_w$, thermal + turbulent + LSF convolution,
/// deterministic Poisson exposure counts, and accurate turbulent FWHM recovery.
pub fn synthesize_xrism_fe_k_spectrum(
    snapshot: Option<&GasSnapshot>,
    req: &XrismSpectrumRequest,
) -> XrismSpectrumResult {
    let t0 = Instant::now();
    let spec = if req.preset == XrismClusterPreset::ActiveSnapshot {
        if let Some(snap) = snapshot {
            derive_params_from_snapshot(snap).unwrap_or_else(|| req.preset.spec())
        } else {
            req.preset.spec()
        }
    } else {
        req.preset.spec()
    };

    let sanitize_f64 = |val: f64, default: f64, lo: f64, hi: f64| -> f64 {
        if val.is_finite() {
            val.clamp(lo, hi)
        } else {
            default.clamp(lo, hi)
        }
    };
    let kt_kev = req.kt_kev.filter(|v| v.is_finite()).unwrap_or(spec.kt_kev).clamp(0.8, 18.0);
    let sigma_turb_kms = req
        .sigma_turb_kms
        .filter(|v| v.is_finite())
        .unwrap_or(spec.sigma_turb_kms)
        .clamp(0.0, 900.0);
    let v_bulk_kms = req
        .v_bulk_kms
        .filter(|v| v.is_finite())
        .unwrap_or(spec.v_bulk_kms)
        .clamp(-1500.0, 1500.0);
    let z_fe_solar = req.z_fe_solar.filter(|v| v.is_finite()).unwrap_or(spec.z_fe_solar).clamp(0.05, 2.5);
    let tau_w = req.tau_w.filter(|v| v.is_finite()).unwrap_or(spec.tau_w).clamp(0.0, 6.0);
    let redshift = req.redshift.filter(|v| v.is_finite()).unwrap_or(spec.redshift).clamp(0.0, 2.0);
    let exposure_ks = sanitize_f64(req.exposure_ks, 250.0, 1.0, 2000.0);
    let fwhm_lsf_ev = sanitize_f64(req.fwhm_lsf_ev, 5.0, 0.5, 150.0);
    let e_min = sanitize_f64(req.e_min_kev, 6.45, 6.0, 6.60);
    let e_max = sanitize_f64(req.e_max_kev, 7.05, 6.80, 7.40).max(e_min + 0.15);
    let n_bins = req.num_bins.clamp(128, 2048);

    let de_kev = (e_max - e_min) / ((n_bins - 1) as f64);
    let bin_width_ev = de_kev * 1000.0;
    let inv_1pz = 1.0 / (1.0 + redshift);

    let energy_rest_kev: Vec<f64> = (0..n_bins).map(|j| e_min + (j as f64) * de_kev).collect();
    let energy_obs_kev: Vec<f64> = energy_rest_kev.iter().map(|&e| e * inv_1pz).collect();

    // CIE emissivities [w, x, y, z, Lyα1, Lyα2]
    let emis = cie_fe_k_emissivities(kt_kev, z_fe_solar);
    let line_defs: [(&str, &str, &str, f64, f64); 6] = [
        ("w", "Fe XXV w (Resonance)", "Fe XXV", FE25_W_KEV, emis[0]),
        ("x", "Fe XXV x (Intercomb.)", "Fe XXV", FE25_X_KEV, emis[1]),
        ("y", "Fe XXV y (Intercomb.)", "Fe XXV", FE25_Y_KEV, emis[2]),
        ("z", "Fe XXV z (Forbidden)", "Fe XXV", FE25_Z_KEV, emis[3]),
        ("lya1", "Fe XXVI Lyα1", "Fe XXVI", FE26_LYA1_KEV, emis[4]),
        ("lya2", "Fe XXVI Lyα2", "Fe XXVI", FE26_LYA2_KEV, emis[5]),
    ];

    // Effective photon normalization scaled by exposure time and cluster flux brightness.
    // Calibrated so a 100 ks XRISM Resolve Perseus core exposure yields ~14,000 total Fe-K counts
    // and ~1,800 counts in the peak 1 eV bin around Fe XXV w (matching Hitomi 2016 S/N).
    // `line_counts_norm` is total integrated counts per line (bin-width independent because the
    // Gaussian profile multiplies by `de_kev`), whereas `cont_counts_norm` is counts per bin and
    // scales linearly with `bin_width_ev`.
    let exposure_scale = (exposure_ks / 100.0)
        * (spec.lx_erg_s / 8.4e44).powf(0.28).clamp(0.45, 2.2);
    let line_counts_norm = 14_500.0 * exposure_scale;
    let cont_counts_norm = 26.0 * exposure_scale * (bin_width_ev / 1.0);

    // Instrumental LSF is specified in the observed (detector) frame; since E_rest = (1 + z) E_obs,
    // its rest-frame width on `energy_rest_kev` is sigma_lsf_rest = (1 + z) * sigma_lsf_obs.
    let sigma_lsf_obs_kev = (fwhm_lsf_ev * 1e-3) * XRISM_FWHM_TO_SIGMA;
    let sigma_lsf_rest_kev = sigma_lsf_obs_kev * (1.0 + redshift);
    let sigma_ccd_obs_kev = (130.0 * 1e-3) * XRISM_FWHM_TO_SIGMA; // Chandra ACIS 130 eV comparison
    let sigma_ccd_rest_kev = sigma_ccd_obs_kev * (1.0 + redshift);
    let doppler = 1.0 - v_bulk_kms / XRISM_C_KMS;
    let th_frac = (kt_kev / XRISM_FE_MASS_KEV).max(0.0).sqrt();
    let turb_frac = sigma_turb_kms / XRISM_C_KMS;
    let inv_sqrt_2pi = 1.0 / (2.0 * PI).sqrt();

    // Continuum baseline [counts / bin]
    let ref_brems = gaunt_ff_hard(6.7, 4.05) * (-6.7 / 4.05_f64).exp() / 4.05_f64.sqrt();
    let inv_kt = 1.0 / kt_kev;
    let cont_scale = cont_counts_norm / (ref_brems * kt_kev.sqrt());
    let continuum_counts: Vec<f64> = energy_rest_kev
        .iter()
        .map(|&e| {
            let val = cont_scale * gaunt_ff_hard(e, kt_kev) * (-e * inv_kt).exp();
            val.max(0.05)
        })
        .collect();

    let mut comp_arrays: [Vec<f64>; 6] = std::array::from_fn(|_| vec![0.0; n_bins]);
    let mut comp_w_thin = vec![0.0; n_bins];
    let mut counts_ccd_comparison = continuum_counts.clone();
    let mut lines = Vec::with_capacity(6);

    // Resonance scattering escape fraction on Fe XXV w: 1 / (1 + 0.5 * tau_w)
    let w_escape = 1.0 / (1.0 + 0.5 * tau_w);

    for (idx, &(id, label, ion, e0, em)) in line_defs.iter().enumerate() {
        let e_shifted = e0 * doppler;
        let e_obs = e_shifted * inv_1pz;
        let sigma_th_kev = e_shifted * th_frac;
        let sigma_turb_kev = e_shifted * turb_frac;
        let tau = if idx == 0 { tau_w } else { 0.0 };
        let escape = if idx == 0 { w_escape } else { 1.0 };

        // Slight optical depth broadening on the scattered w line when tau_w > 0
        let rs_broaden = if idx == 0 && tau_w > 0.0 {
            (1.0 + 0.06 * tau_w).sqrt()
        } else {
            1.0
        };
        let sigma_intr_kev = (sigma_th_kev * sigma_th_kev + sigma_turb_kev * sigma_turb_kev).sqrt();
        let sigma_tot_kev =
            ((sigma_intr_kev * rs_broaden).powi(2) + sigma_lsf_rest_kev * sigma_lsf_rest_kev)
                .sqrt()
                .max(1e-6);
        let sigma_thin_kev =
            (sigma_intr_kev * sigma_intr_kev + sigma_lsf_rest_kev * sigma_lsf_rest_kev)
                .sqrt()
                .max(1e-6);
        let sigma_ccd_tot =
            (sigma_intr_kev * sigma_intr_kev + sigma_ccd_rest_kev * sigma_ccd_rest_kev).sqrt();

        // Total integrated counts in this component (normalized over bin width de_kev)
        let total_comp_counts = line_counts_norm * em * escape;
        let total_thin_counts = line_counts_norm * em;

        let norm = total_comp_counts * de_kev * inv_sqrt_2pi / sigma_tot_kev;
        let inv_2s2 = 0.5 / (sigma_tot_kev * sigma_tot_kev);

        let norm_ccd = total_comp_counts * de_kev * inv_sqrt_2pi / sigma_ccd_tot;
        let inv_2s2_ccd = 0.5 / (sigma_ccd_tot * sigma_ccd_tot);

        const EXP_UNDERFLOW_ARG: f64 = 746.0;
        if idx == 0 {
            let norm_thin = total_thin_counts * de_kev * inv_sqrt_2pi / sigma_thin_kev;
            let inv_2s2_thin = 0.5 / (sigma_thin_kev * sigma_thin_kev);
            for (j, &e) in energy_rest_kev.iter().enumerate() {
                let diff = e - e_shifted;
                let diff2 = diff * diff;
                let a_main = diff2 * inv_2s2;
                if a_main < EXP_UNDERFLOW_ARG {
                    comp_arrays[0][j] = norm * (-a_main).exp();
                }
                let a_ccd = diff2 * inv_2s2_ccd;
                if a_ccd < EXP_UNDERFLOW_ARG {
                    counts_ccd_comparison[j] += norm_ccd * (-a_ccd).exp();
                }
                let a_thin = diff2 * inv_2s2_thin;
                if a_thin < EXP_UNDERFLOW_ARG {
                    comp_w_thin[j] = norm_thin * (-a_thin).exp();
                }
            }
        } else {
            let comp_dst = &mut comp_arrays[idx];
            for (j, &e) in energy_rest_kev.iter().enumerate() {
                let diff = e - e_shifted;
                let diff2 = diff * diff;
                let a_main = diff2 * inv_2s2;
                if a_main < EXP_UNDERFLOW_ARG {
                    comp_dst[j] = norm * (-a_main).exp();
                }
                let a_ccd = diff2 * inv_2s2_ccd;
                if a_ccd < EXP_UNDERFLOW_ARG {
                    counts_ccd_comparison[j] += norm_ccd * (-a_ccd).exp();
                }
            }
        }

        lines.push(XrismFeLineInfo {
            id: id.to_string(),
            label: label.to_string(),
            ion: ion.to_string(),
            rest_energy_kev: e0,
            shifted_energy_kev: e_shifted,
            obs_energy_kev: e_obs,
            emissivity_rel: em,
            optical_depth: tau,
            escape_fraction: escape,
            thermal_sigma_ev: sigma_th_kev * 1000.0,
            turb_sigma_ev: sigma_turb_kev * 1000.0,
            lsf_sigma_ev: sigma_lsf_rest_kev * 1000.0,
            total_fwhm_ev: sigma_tot_kev * XRISM_SIGMA_TO_FWHM * 1000.0,
            integrated_counts: total_comp_counts,
        });
    }

    let mut counts_model = Vec::with_capacity(n_bins);
    let mut counts_optically_thin = Vec::with_capacity(n_bins);
    let mut total_counts = 0.0;
    let mut fe_k_line_counts = 0.0;

    for j in 0..n_bins {
        let lines_sum = comp_arrays[0][j]
            + comp_arrays[1][j]
            + comp_arrays[2][j]
            + comp_arrays[3][j]
            + comp_arrays[4][j]
            + comp_arrays[5][j];
        let thin_sum = comp_w_thin[j]
            + comp_arrays[1][j]
            + comp_arrays[2][j]
            + comp_arrays[3][j]
            + comp_arrays[4][j]
            + comp_arrays[5][j];
        let tot = continuum_counts[j] + lines_sum;
        counts_model.push(tot);
        counts_optically_thin.push(continuum_counts[j] + thin_sum);
        total_counts += tot;
        fe_k_line_counts += lines_sum;
    }

    // Deterministic Poisson photon realization
    let mut rng = SplitMix64::new(
        req.seed
            ^ (exposure_ks.to_bits().rotate_left(13))
            ^ (kt_kev.to_bits().rotate_left(29))
            ^ (sigma_turb_kms.to_bits().rotate_left(7)),
    );
    let mut counts_observed = Vec::with_capacity(n_bins);
    let mut counts_err = Vec::with_capacity(n_bins);
    for &mu in &counts_model {
        let obs = rng.sample_poisson(mu);
        counts_observed.push(obs);
        counts_err.push(obs.max(1.0).sqrt());
    }

    // Direct joint Fe-K complex deconvolution recovery on the Poisson-sampled simulated
    // observation (`counts_observed - continuum_counts`) weighted by `1 / counts_err^2`,
    // initialized blindly from cross-correlation peak finding rather than ground-truth `doppler`.
    let obs_line: Vec<f64> = counts_observed
        .iter()
        .zip(continuum_counts.iter())
        .map(|(&obs, &cont)| obs - cont)
        .collect();
    let inv_var: Vec<f64> = counts_err
        .iter()
        .map(|&err| 1.0 / (err * err).max(1.0))
        .collect();
    let w_rs_broaden = if tau_w > 0.0 {
        (1.0 + 0.06 * tau_w).sqrt()
    } else {
        1.0
    };
    let rel_line_weights = [
        emis[3],
        emis[2],
        emis[1],
        emis[0] * w_escape,
        emis[5],
        emis[4],
    ];
    let blind_z_guess = estimate_blind_fe25_z_centroid(
        &energy_rest_kev,
        &obs_line,
        sigma_lsf_rest_kev,
        rel_line_weights,
    );
    let (fit_e_z, fit_sigma_z_kev) = fit_fe_k_complex_weighted(
        &energy_rest_kev,
        &obs_line,
        Some(&inv_var),
        blind_z_guess,
        sigma_lsf_rest_kev,
        w_rs_broaden,
        rel_line_weights,
    );
    let recovered_v_bulk_kms = (1.0 - fit_e_z / FE25_Z_KEV) * XRISM_C_KMS;
    let sigma_th_z_kev = fit_e_z * th_frac;
    let sigma_turb_z_kev = (fit_sigma_z_kev * fit_sigma_z_kev
        - sigma_th_z_kev * sigma_th_z_kev
        - sigma_lsf_rest_kev * sigma_lsf_rest_kev)
        .max(0.0)
        .sqrt();
    let recovered_sigma_turb_kms = (sigma_turb_z_kev / fit_e_z.max(1.0)) * XRISM_C_KMS;
    let recovered_fwhm_ev = fit_sigma_z_kev * XRISM_SIGMA_TO_FWHM * 1000.0;
    let true_total_fwhm_ev = lines[3].total_fwhm_ev;
    let fwhm_recovery_error_pct = if true_total_fwhm_ev > 1e-6 {
        ((recovered_fwhm_ev - true_total_fwhm_ev).abs() / true_total_fwhm_ev) * 100.0
    } else {
        0.0
    };

    let p_nt_over_p_tot = non_thermal_pressure_fraction(kt_kev, sigma_turb_kms);
    let sound_speed_kms = icm_sound_speed_kms(kt_kev);
    let mach_1d = if sound_speed_kms > 0.0 {
        sigma_turb_kms / sound_speed_kms
    } else {
        0.0
    };
    let mach_3d = mach_1d * 3.0_f64.sqrt();

    let w_to_z_optically_thin = if emis[3] > 0.0 { emis[0] / emis[3] } else { 0.0 };
    let w_to_z_ratio = w_to_z_optically_thin * w_escape;
    let resonance_suppression_frac = 1.0 - w_escape;
    let fe25_tot = emis[0] * w_escape + emis[1] + emis[2] + emis[3];
    let fe26_tot = emis[4] + emis[5];
    let fe26_to_fe25_ratio = if fe25_tot > 0.0 {
        fe26_tot / fe25_tot
    } else {
        0.0
    };

    let source_note = if req.preset == XrismClusterPreset::ActiveSnapshot && snapshot.is_some() {
        format!("Derived from active 3D GasSnapshot; resonant optical depth tau_w = {tau_w} assumed")
    } else {
        spec.citation.clone()
    };

    let [comp_w, comp_x, comp_y, comp_z, comp_lya1, comp_lya2] = comp_arrays;

    XrismSpectrumResult {
        preset_id: spec.id,
        preset_label: spec.label,
        source_note,
        redshift,
        kt_kev,
        sigma_turb_kms,
        v_bulk_kms,
        z_fe_solar,
        tau_w,
        exposure_ks,
        fwhm_lsf_ev,
        bin_width_ev,
        energy_rest_kev,
        energy_obs_kev,
        counts_model,
        counts_observed,
        counts_err,
        continuum_counts,
        counts_optically_thin,
        counts_ccd_comparison,
        comp_w,
        comp_x,
        comp_y,
        comp_z,
        comp_lya1,
        comp_lya2,
        lines,
        total_counts,
        fe_k_line_counts,
        recovered_v_bulk_kms,
        recovered_sigma_turb_kms,
        recovered_fwhm_ev,
        true_total_fwhm_ev,
        fwhm_recovery_error_pct,
        p_nt_over_p_tot,
        mach_1d,
        mach_3d,
        sound_speed_kms,
        w_to_z_ratio,
        w_to_z_optically_thin,
        resonance_suppression_frac,
        fe26_to_fe25_ratio,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Compute 2D Compton-$y$ tSZ map, 2D $\Delta T_{\rm kSZ}$ map, 2D X-ray $S_X$ map,
/// radial profiles, and Hydrostatic Mass Bias $1 - b(r) = M_{\rm HSE}(r)/M_{\rm true}(r)$.
pub fn compute_xrism_sz_hydrostatic(
    snapshot: Option<&GasSnapshot>,
    req: &XrismSzHydrostaticRequest,
) -> XrismSzHydrostaticResult {
    let t0 = Instant::now();
    let spec = if req.preset == XrismClusterPreset::ActiveSnapshot {
        if let Some(snap) = snapshot {
            derive_params_from_snapshot(snap).unwrap_or_else(|| req.preset.spec())
        } else {
            req.preset.spec()
        }
    } else {
        req.preset.spec()
    };

    let kt_core_kev = req.kt_kev.filter(|v| v.is_finite()).unwrap_or(spec.kt_kev).clamp(0.8, 18.0);
    let sigma_turb_0 = req
        .sigma_turb_kms
        .filter(|v| v.is_finite())
        .unwrap_or(spec.sigma_turb_kms)
        .clamp(0.0, 900.0);
    let v_bulk_kms = req
        .v_bulk_kms
        .filter(|v| v.is_finite())
        .unwrap_or(spec.v_bulk_kms)
        .clamp(-1500.0, 1500.0);
    let ne0 = req.ne0_cm3.filter(|v| v.is_finite()).unwrap_or(spec.ne0_cm3).clamp(5e-4, 0.25);
    let rc_kpc = req.rc_kpc.filter(|v| v.is_finite()).unwrap_or(spec.rc_kpc).clamp(8.0, 600.0);
    let beta = req.beta.filter(|v| v.is_finite()).unwrap_or(spec.beta).clamp(0.42, 1.10);
    let r500_kpc = if spec.r500_kpc.is_finite() {
        spec.r500_kpc.max(400.0)
    } else {
        1210.0
    };
    let cool_core = spec.cool_core;
    let alpha_nt = spec.alpha_nt_radial;
    let v_slosh = spec.v_slosh_kms;

    let map_size = req.map_size.clamp(32, 160);
    let n_radial = req.n_radial_bins.clamp(16, 80);

    // Calibrated Vikhlinin+06 double-beta + outer-steepening structural parameters per preset:
    // `(f_cc, r_cc_frac, rc_body_mult, eps_out, t_norm)` so each cluster simultaneously reproduces
    // its literature M_500, Y_500, and L_X within ~10% and sits on the Planck/REXCESS scaling bands.
    let (f_cc, r_cc_frac, rc_body_mult, eps_out, t_norm) = match req.preset {
        XrismClusterPreset::Perseus => (0.918_f64, 0.36_f64, 5.2_f64, 0.85_f64, 1.46_f64),
        XrismClusterPreset::A2029 => (0.933, 0.24, 5.0, 0.80, 0.96),
        XrismClusterPreset::Coma => (0.0, 1.0, 1.0, 0.0, 0.82),
        XrismClusterPreset::Centaurus => (0.943, 0.30, 5.5, 0.75, 0.87),
        XrismClusterPreset::Virgo => (0.946, 0.18, 6.2, 0.70, 0.84),
        XrismClusterPreset::ActiveSnapshot => (0.0, 1.0, 1.0, 0.65, 1.05),
    };

    let inv_r500 = 1.0 / r500_kpc;
    let inv_rs = 1.0 / (0.55 * r500_kpc);
    let inv_r_cc = 1.0 / (rc_kpc * r_cc_frac).max(1.0);
    let inv_r_body = 1.0 / (rc_kpc * rc_body_mult).max(1.0);
    let inv_rc = 1.0 / rc_kpc;
    let neg_1p5_beta = -1.5 * beta;
    let neg_half_eps = -0.5 * eps_out;
    let ne_profile = move |r_kpc: f64| -> f64 {
        let base = if cool_core && f_cc > 0.0 {
            let uc = r_kpc * inv_r_cc;
            let ub = r_kpc * inv_r_body;
            f_cc * (1.0 + uc * uc).powf(-1.5 * 0.75)
                + (1.0 - f_cc) * (1.0 + ub * ub).powf(neg_1p5_beta)
        } else {
            let u = r_kpc * inv_rc;
            (1.0 + u * u).powf(neg_1p5_beta)
        };
        let outer = if eps_out > 0.0 {
            let us = r_kpc * inv_rs;
            (1.0 + us * us).powf(neg_half_eps)
        } else {
            1.0
        };
        ne0 * base * outer
    };

    // Universal cluster temperature profile (Vikhlinin+06 style): cool-core dip & gentle outer decline
    let kt_norm = kt_core_kev * t_norm;
    const INV_0085: f64 = 1.0 / 0.085;
    const INV_065: f64 = 1.0 / 0.65;
    let kt_profile = move |r_kpc: f64| -> f64 {
        let x500 = (r_kpc * inv_r500).max(1e-4);
        let cc_factor = if cool_core {
            let xc16 = (x500 * INV_0085).powf(1.6);
            (0.58 + xc16) / (1.0 + xc16)
        } else {
            1.0
        };
        let u_out = x500 * INV_065;
        let outer_decline = (1.0 + u_out * u_out).powf(-0.18);
        kt_norm * cc_factor * outer_decline
    };

    // Radial turbulent velocity dispersion rising with radius (Nelson+14 / Angelinelli+20)
    let sigma_profile = move |r_kpc: f64| -> f64 {
        let x500 = (r_kpc * inv_r500).max(0.0);
        sigma_turb_0 * (1.0 + alpha_nt * x500.powf(0.75))
    };

    // Build log-spaced radial grid from 0.025 R500 to 1.40 R500
    let r_min = 0.025 * r500_kpc;
    let r_max = 1.40 * r500_kpc;
    let log_r_min = r_min.ln();
    let log_r_max = r_max.ln();
    let r_grid: Vec<f64> = (0..n_radial)
        .map(|i| {
            let f = (i as f64) / ((n_radial - 1) as f64);
            (log_r_min + f * (log_r_max - log_r_min)).exp()
        })
        .collect();

    // 2D Maps over [-1.25 R500, +1.25 R500]
    let half_extent_kpc = 1.25 * r500_kpc;
    let pixel_kpc = (2.0 * half_extent_kpc) / (map_size as f64);

    // Build deterministic 2D tSZ, kSZ, and S_X maps in parallel with Rayon
    let seed_phase = ((req.seed % 360) as f64) * (PI / 180.0);
    let use_active_cells =
        req.preset == XrismClusterPreset::ActiveSnapshot && snapshot.is_some_and(|s| s.len() >= 128);

    // Optional user slider rescaling when in ActiveSnapshot mode
    let snap_kt_scale = if use_active_cells && spec.kt_kev > 0.0 {
        kt_core_kev / spec.kt_kev
    } else {
        1.0
    };
    let snap_v_shift = if use_active_cells {
        v_bulk_kms - spec.v_bulk_kms
    } else {
        0.0
    };
    let snap_sig_scale = if use_active_cells && spec.sigma_turb_kms > 0.0 {
        sigma_turb_0 / spec.sigma_turb_kms
    } else {
        1.0
    };

    let (compton_y_map, ksz_dt_uk_map, sx_map) = if use_active_cells {
        let snap = snapshot.expect("checked is_some");
        project_snapshot_sz_maps_scaled(
            snap,
            map_size,
            half_extent_kpc,
            snap_kt_scale,
            snap_v_shift,
        )
    } else {
        let total_px = map_size * map_size;
        let (sin_seed, cos_seed) = seed_phase.sin_cos();
        let sub_cx = 0.34 * r500_kpc * cos_seed;
        let sub_cy = 0.34 * r500_kpc * sin_seed;
        let (sub_amp, sub_sig) = if cool_core {
            (0.08, 0.18 * r500_kpc)
        } else {
            (0.22, 0.24 * r500_kpc)
        };
        let neg_half_inv_sub_sig2 = -0.5 / (sub_sig * sub_sig);
        let inv_028_r500 = 1.0 / (0.28 * r500_kpc);
        let inv_c_kms = 1.0 / XRISM_C_KMS;

        // Precompute 1D x-axis coordinates and eddy trig factors once (eliminates 2*N*(N-1) trig calls)
        let x_table: Vec<(f64, f64, f64, f64)> = (0..map_size)
            .map(|px| {
                let x_kpc = -half_extent_kpc + ((px as f64) + 0.5) * pixel_kpc;
                let x_eddy = x_kpc * inv_028_r500;
                (
                    x_kpc,
                    (x_kpc - sub_cx) * (x_kpc - sub_cx),
                    (x_eddy + seed_phase).sin(),
                    (1.9 * x_eddy - 0.7 * seed_phase).cos(),
                )
            })
            .collect();

        // Populate the 3 output maps directly in row-parallel chunks (zero intermediate tuple Vec)
        let mut ym = vec![0.0_f64; total_px];
        let mut km = vec![0.0_f64; total_px];
        let mut sm = vec![0.0_f64; total_px];

        ym.par_chunks_exact_mut(map_size)
            .zip(km.par_chunks_exact_mut(map_size))
            .zip(sm.par_chunks_exact_mut(map_size))
            .enumerate()
            .for_each(|(py, ((y_row, k_row), s_row))| {
                let y_kpc = -half_extent_kpc + ((py as f64) + 0.5) * pixel_kpc;
                let sub_y = y_kpc - sub_cy;
                let sub_y2 = sub_y * sub_y;
                let y_eddy = y_kpc * inv_028_r500;
                let cos_y1 = (y_eddy - 0.5 * seed_phase).cos();
                let sin_y2 = (1.9 * y_eddy + 0.9 * seed_phase).sin();
                let y_014 = y_kpc * 0.14;
                let y_106 = y_kpc * 1.06;

                for (px, &(x_kpc, sub_x2, sin_x1, cos_x2)) in x_table.iter().enumerate() {
                    // Subtle realistic cluster triaxiality (ellipticity e ~ 0.12)
                    let xe = x_kpc * 0.94 + y_014;
                    let ye = -x_kpc * 0.14 + y_106;
                    let r_proj = (xe * xe + ye * ye).sqrt();
                    let phi = ye.atan2(xe);

                    // Subtle merger substructure clump at ~0.35 R500 for non-cool-core or sloshing spiral
                    let sub_boost = sub_amp * (neg_half_inv_sub_sig2 * (sub_x2 + sub_y2)).exp();

                    // Single-pass fused LOS quadrature for tSZ Compton-y, tau_e, and S_X
                    let (y_raw, tau_raw, sx_raw) =
                        integrate_sz_and_sx_los(r_proj, rc_kpc, &ne_profile, &kt_profile);
                    let y_val = y_raw * (1.0 + sub_boost);
                    let tau_e = tau_raw * (1.0 + 0.5 * sub_boost);

                    // Coherent 2D LOS velocity field: full bulk velocity (consistent with radial_bins)
                    // + sloshing dipole + multi-scale turbulent eddies
                    let r_norm = r_proj * inv_r500;
                    let spiral_phase = phi + 1.8 * (r_norm + 0.08).ln() + seed_phase;
                    let v_dipole = v_slosh
                        * (r_norm / (r_norm + 0.14))
                        * (-0.45 * r_norm * r_norm).exp()
                        * spiral_phase.cos();
                    let eddy1 = sin_x1 * cos_y1;
                    let eddy2 = cos_x2 * sin_y2;
                    let v_turb_los = sigma_turb_0 * (0.65 * eddy1 + 0.35 * eddy2);
                    let v_los_eff = v_bulk_kms + v_dipole + v_turb_los;

                    y_row[px] = y_val;
                    k_row[px] = -XRISM_T_CMB_UK * tau_e * (v_los_eff * inv_c_kms);
                    s_row[px] = sx_raw * (1.0 + 1.5 * sub_boost);
                }
            });
        (ym, km, sm)
    };

    let (radial_bins, lx_erg_s) = if use_active_cells {
        let snap = snapshot.expect("checked is_some");
        build_snapshot_radial_bins_and_lx(
            snap,
            &r_grid,
            r500_kpc,
            ne0,
            rc_kpc,
            beta,
            kt_core_kev,
            sigma_turb_0,
            snap_kt_scale,
            snap_sig_scale,
            &compton_y_map,
            &ksz_dt_uk_map,
            &sx_map,
            map_size,
            half_extent_kpc,
        )
    } else {
        let ne_vals: Vec<f64> = r_grid.iter().map(|&r| ne_profile(r)).collect();
        let kt_vals: Vec<f64> = r_grid.iter().map(|&r| kt_profile(r)).collect();
        let sig_vals: Vec<f64> = r_grid.iter().map(|&r| sigma_profile(r)).collect();

        // Hydrostatic equilibrium mass via exact finite-difference solver
        let m_hse_vals = compute_hse_mass_profile(&r_grid, &ne_vals, &kt_vals);

        // True gravitating mass including non-thermal pressure gradient:
        // Equivalent to compute_hse_mass_profile with effective temperature T_eff = k_B T + mu m_p sigma_turb^2
        let kt_eff_vals: Vec<f64> = kt_vals
            .iter()
            .zip(sig_vals.iter())
            .map(|(&t, &s)| {
                let v_c = s / XRISM_C_KMS;
                t + XRISM_MU_ICM * XRISM_MP_KEV * v_c * v_c
            })
            .collect();
        let m_true_raw = compute_hse_mass_profile(&r_grid, &ne_vals, &kt_eff_vals);

        let mu_e = 1.0 / (XRISM_X_HYDROGEN * XRISM_NE_OVER_NH);
        let n_tot_over_ne = mu_e / XRISM_MU_ICM;
        let mut bins = Vec::with_capacity(n_radial);
        for i in 0..n_radial {
            let r = r_grid[i];
            let ne_i = ne_vals[i];
            let kt_i = kt_vals[i];
            let sig_i = sig_vals[i];
            let p_th = n_tot_over_ne * ne_i * kt_i;
            let v_c = sig_i / XRISM_C_KMS;
            let p_nt = mu_e * ne_i * XRISM_MP_KEV * v_c * v_c;
            let p_nt_frac = non_thermal_pressure_fraction(kt_i, sig_i);

            let m_hse = m_hse_vals[i].max(1e9);
            let m_true = m_true_raw[i].max(m_hse);
            let one_minus_b = (m_hse / m_true).clamp(0.15, 1.0);
            let b_hse = (1.0 - one_minus_b).clamp(0.0, 0.85);

            let (y_num, tau_e_los, sx_rel) =
                integrate_sz_and_sx_los(r, rc_kpc, &ne_profile, &kt_profile);
            let y_beta = analytical_beta_model_compton_y(r, ne0, rc_kpc, beta, kt_core_kev);

            // Azimuthally-representative peak kSZ signal along radius R (consistent 1.0 * v_bulk_kms)
            let v_eff_kms = (v_bulk_kms.abs() + 0.55 * v_slosh * (r / (r + rc_kpc))).min(1500.0);
            let ksz_uk = -XRISM_T_CMB_UK * tau_e_los * (v_eff_kms / XRISM_C_KMS);

            bins.push(XrismRadialProfileBin {
                r_kpc: r,
                r_over_r500: r / r500_kpc,
                ne_cm3: ne_i,
                kt_kev: kt_i,
                sigma_turb_kms: sig_i,
                p_th_kev_cm3: p_th,
                p_nt_kev_cm3: p_nt,
                p_nt_over_p_tot: p_nt_frac,
                m_hse_msun: m_hse,
                m_true_msun: m_true,
                one_minus_b,
                b_hse,
                compton_y: y_num,
                compton_y_beta_analytic: y_beta,
                ksz_dt_uk: ksz_uk,
                sx_rel,
            });
        }

        // Integrated bolometric/X-ray luminosity from r = 0 to exact r = R_500 [erg/s]
        let n_lx_shells = 160usize;
        let mut lx = 0.0_f64;
        for s in 0..n_lx_shells {
            let r0 = ((s as f64) / (n_lx_shells as f64)) * r500_kpc;
            let r1 = (((s + 1) as f64) / (n_lx_shells as f64)) * r500_kpc;
            let rm = 0.5 * (r0 + r1);
            let r0_cm = r0 * XRISM_KPC_TO_CM;
            let r1_cm = r1 * XRISM_KPC_TO_CM;
            let vol = (4.0 / 3.0) * PI * (r1_cm * r1_cm * r1_cm - r0_cm * r0_cm * r0_cm);
            let ne_m = ne_profile(rm);
            let nh_m = ne_m / XRISM_NE_OVER_NH;
            let kt_m = kt_profile(rm);
            // Bremsstrahlung + line cooling Lambda_X(0.1-10 keV) ~ 1.8e-23 * (kT / 5 keV)^0.45 erg cm^3 s^-1
            let lambda_x = 1.8e-23 * (kt_m / 5.0).powf(0.45);
            lx += ne_m * nh_m * lambda_x * vol;
        }
        (bins, lx)
    };

    // Integrate Y_500 = \int_{R <= R_500} y dA [Mpc^2] directly from the 2D Compton-y map
    let pixel_mpc2 = (pixel_kpc * 1e-3) * (pixel_kpc * 1e-3);
    let r500_kpc2 = r500_kpc * r500_kpc;
    let mut y500_sum = 0.0_f64;
    let mut y_peak = 0.0_f64;
    let mut y_min_pos = f64::INFINITY;
    let mut ksz_abs_max_uk = 0.0_f64;

    for py in 0..map_size {
        let y_kpc = -half_extent_kpc + ((py as f64) + 0.5) * pixel_kpc;
        let y2 = y_kpc * y_kpc;
        let row = py * map_size;
        for px in 0..map_size {
            let x_kpc = -half_extent_kpc + ((px as f64) + 0.5) * pixel_kpc;
            let idx = row + px;
            let yv = compton_y_map[idx];
            let kv = ksz_dt_uk_map[idx];
            if yv.is_finite() && yv > y_peak {
                y_peak = yv;
            }
            if yv.is_finite() && yv > 0.0 && yv < y_min_pos {
                y_min_pos = yv;
            }
            if kv.is_finite() && kv.abs() > ksz_abs_max_uk {
                ksz_abs_max_uk = kv.abs();
            }
            if yv.is_finite() && x_kpc * x_kpc + y2 <= r500_kpc2 {
                y500_sum += yv;
            }
        }
    }
    let y500_mpc2 = y500_sum * pixel_mpc2;
    if !y_min_pos.is_finite() {
        y_min_pos = 1e-9;
    }

    // Interpolate R_500 quantities cleanly at r / R_500 = 1.0
    let (m500_true_msun, m500_hse_msun, b_hse_500, one_minus_b_500, p_nt_frac_r500) =
        interpolate_at_r500(&radial_bins);
    let core_bin = &radial_bins[0];

    let source_note = if use_active_cells {
        format!("Projected directly from active 3D GasSnapshot; beta-model comparison assumes r_c = {rc_kpc} kpc, beta = {beta}")
    } else {
        spec.citation.clone()
    };

    XrismSzHydrostaticResult {
        preset_id: spec.id,
        preset_label: spec.label,
        source_note,
        redshift: spec.redshift,
        kt_kev: kt_core_kev,
        sigma_turb_kms: sigma_turb_0,
        ne0_cm3: ne0,
        rc_kpc,
        beta,
        r500_kpc,
        map_size,
        half_extent_kpc,
        pixel_kpc,
        compton_y_map,
        ksz_dt_uk_map,
        sx_map,
        y_peak,
        y_min_pos,
        ksz_abs_max_uk,
        y500_mpc2,
        m500_true_msun,
        m500_hse_msun,
        lx_erg_s: lx_erg_s.max(1e41),
        b_hse_500,
        one_minus_b_500,
        p_nt_frac_core: core_bin.p_nt_over_p_tot,
        p_nt_frac_r500,
        radial_bins,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Interpolate `(M_true, M_HSE, b_HSE, 1 - b, P_NT/P_tot)` cleanly at `r_over_r500 = 1.0`.
fn interpolate_at_r500(bins: &[XrismRadialProfileBin]) -> (f64, f64, f64, f64, f64) {
    if bins.is_empty() {
        return (1e14, 1e14, 0.0, 1.0, 0.0);
    }
    for i in 1..bins.len() {
        let a = &bins[i - 1];
        let b = &bins[i];
        if a.r_over_r500 <= 1.0 && b.r_over_r500 >= 1.0 {
            let span = (b.r_over_r500 - a.r_over_r500).max(1e-12);
            let t = ((1.0 - a.r_over_r500) / span).clamp(0.0, 1.0);
            let lerp = |va: f64, vb: f64| va + t * (vb - va);
            let m_hse = lerp(a.m_hse_msun, b.m_hse_msun);
            let m_true = lerp(a.m_true_msun, b.m_true_msun).max(m_hse);
            let one_minus_b = (m_hse / m_true.max(1.0)).clamp(0.15, 1.0);
            let b_hse = (1.0 - one_minus_b).clamp(0.0, 0.85);
            let p_nt = lerp(a.p_nt_over_p_tot, b.p_nt_over_p_tot);
            return (m_true, m_hse, b_hse, one_minus_b, p_nt);
        }
    }
    let last = &bins[bins.len() - 1];
    (
        last.m_true_msun,
        last.m_hse_msun,
        last.b_hse,
        last.one_minus_b,
        last.p_nt_over_p_tot,
    )
}

/// Bin 3D radial profiles, HSE/true mass profiles, and integrated X-ray luminosity directly from
/// the active `GasSnapshot` so `ActiveSnapshot` radial/HSE/Lx outputs are fully consistent with
/// the projected 2D SZ maps.
#[allow(clippy::too_many_arguments)]
fn build_snapshot_radial_bins_and_lx(
    snapshot: &GasSnapshot,
    r_grid: &[f64],
    r500_kpc: f64,
    ne0: f64,
    rc_kpc: f64,
    beta: f64,
    kt_core_kev: f64,
    sigma_turb_0: f64,
    kt_scale: f64,
    sig_scale: f64,
    compton_y_map: &[f64],
    ksz_dt_uk_map: &[f64],
    sx_map: &[f64],
    map_size: usize,
    half_extent_kpc: f64,
) -> (Vec<XrismRadialProfileBin>, f64) {
    let n_radial = r_grid.len();
    let center = snapshot.effective_center_kpc();
    let kpc3_to_cm3 = XRISM_KPC_TO_CM.powi(3);
    let log_r_min = r_grid[0].ln();
    let log_r_max = r_grid[n_radial - 1].ln();
    let inv_dlog_r = ((n_radial - 1) as f64) / (log_r_max - log_r_min).max(1e-9);

    let mut shell_vol = vec![0.0_f64; n_radial];
    let mut shell_ne_vol = vec![0.0_f64; n_radial];
    let mut shell_em_w = vec![0.0_f64; n_radial];
    let mut shell_kt_w = vec![0.0_f64; n_radial];
    let mut shell_vz_w = vec![0.0_f64; n_radial];
    let mut shell_vz2_w = vec![0.0_f64; n_radial];
    let mut lx_erg_s = 0.0_f64;

    for i in 0..snapshot.len() {
        let t_k = snapshot.temp_k[i] as f64;
        if !t_k.is_finite() || t_k < 5.0e5 {
            continue;
        }
        let nh = (snapshot.nh_cm3[i] as f64).max(0.0);
        let ne = snapshot.electron_density(i);
        if !nh.is_finite() || nh <= 0.0 || !ne.is_finite() || ne <= 0.0 {
            continue;
        }
        let [dx, dy, dz] = snapshot.delta_kpc(
            [
                snapshot.x_kpc[i] as f64,
                snapshot.y_kpc[i] as f64,
                snapshot.z_kpc[i] as f64,
            ],
            center,
        );
        let r = (dx * dx + dy * dy + dz * dz).sqrt();
        if !r.is_finite() {
            continue;
        }
        let (vol_kpc3, _) = crate::volume::cell_volume_and_h_kpc(
            snapshot.mass_msun[i],
            snapshot.nh_cm3[i],
            snapshot.hsml_kpc[i],
        );
        if !vol_kpc3.is_finite() || vol_kpc3 <= 0.0 {
            continue;
        }
        let kt = (t_k * XRISM_KB_KEV_K * kt_scale).clamp(0.05, 30.0);
        let vol_cm3 = vol_kpc3 * kpc3_to_cm3;

        if r <= r500_kpc {
            let lambda_x = 1.8e-23 * (kt / 5.0).powf(0.45);
            let lx_add = ne * nh * lambda_x * vol_cm3;
            if lx_add.is_finite() {
                lx_erg_s += lx_add;
            }
        }

        if r >= r_grid[0] * 0.5 && r <= r_grid[n_radial - 1] * 1.25 {
            let idx_f = ((r.max(r_grid[0]).ln() - log_r_min) * inv_dlog_r).round() as isize;
            let b = idx_f.clamp(0, (n_radial - 1) as isize) as usize;
            let em_w = ne * nh * kt.sqrt() * vol_kpc3;
            let vz = snapshot.vz_kms[i] as f64;
            let ne_v = ne * vol_kpc3;
            if ne_v.is_finite() {
                shell_vol[b] += vol_kpc3;
                shell_ne_vol[b] += ne_v;
            }
            if em_w.is_finite() && vz.is_finite() {
                let w_kt = em_w * kt;
                let w_vz = em_w * vz;
                let w_vz2 = w_vz * vz;
                if w_kt.is_finite() && w_vz.is_finite() && w_vz2.is_finite() {
                    shell_em_w[b] += em_w;
                    shell_kt_w[b] += w_kt;
                    shell_vz_w[b] += w_vz;
                    shell_vz2_w[b] += w_vz2;
                }
            }
        }
    }

    // Extract populated shell averages and fill any sparse/empty shells by log-radius interpolation
    let mut ne_vals = vec![0.0_f64; n_radial];
    let mut kt_vals = vec![0.0_f64; n_radial];
    let mut sig_vals = vec![0.0_f64; n_radial];
    let mut has_data = vec![false; n_radial];
    for b in 0..n_radial {
        if shell_vol[b] > 0.0 && shell_em_w[b] > 0.0 {
            ne_vals[b] = (shell_ne_vol[b] / shell_vol[b]).max(1e-7);
            kt_vals[b] = (shell_kt_w[b] / shell_em_w[b]).clamp(0.1, 25.0);
            let mean_v = shell_vz_w[b] / shell_em_w[b];
            let sig = ((shell_vz2_w[b] / shell_em_w[b]) - mean_v * mean_v)
                .max(0.0)
                .sqrt()
                * sig_scale;
            sig_vals[b] = sig.clamp(0.0, 900.0);
            has_data[b] = true;
        }
    }

    let populated: Vec<usize> = (0..n_radial).filter(|&b| has_data[b]).collect();
    if populated.is_empty() {
        for b in 0..n_radial {
            let u = r_grid[b] / rc_kpc;
            ne_vals[b] = ne0 * (1.0 + u * u).powf(-1.5 * beta);
            kt_vals[b] = kt_core_kev;
            sig_vals[b] = sigma_turb_0;
        }
    } else {
        for b in 0..n_radial {
            if has_data[b] {
                continue;
            }
            let pos = populated.partition_point(|&p| p < b);
            if pos == 0 {
                let p = populated[0];
                ne_vals[b] = ne_vals[p];
                kt_vals[b] = kt_vals[p];
                sig_vals[b] = sig_vals[p];
            } else if pos >= populated.len() {
                let p = populated[populated.len() - 1];
                ne_vals[b] = ne_vals[p];
                kt_vals[b] = kt_vals[p];
                sig_vals[b] = sig_vals[p];
            } else {
                let p0 = populated[pos - 1];
                let p1 = populated[pos];
                let t = ((b - p0) as f64) / ((p1 - p0) as f64);
                ne_vals[b] = (ne_vals[p0].ln() * (1.0 - t) + ne_vals[p1].ln() * t).exp();
                kt_vals[b] = kt_vals[p0] * (1.0 - t) + kt_vals[p1] * t;
                sig_vals[b] = sig_vals[p0] * (1.0 - t) + sig_vals[p1] * t;
            }
        }
    }

    // Azimuthally average the 2D projected SZ/SX maps into radial annuli matching `r_grid`
    let pixel_kpc = (2.0 * half_extent_kpc) / (map_size as f64);
    let mut ann_y = vec![0.0_f64; n_radial];
    let mut ann_k = vec![0.0_f64; n_radial];
    let mut ann_sx = vec![0.0_f64; n_radial];
    let mut ann_cnt = vec![0usize; n_radial];
    for py in 0..map_size {
        let y_kpc = -half_extent_kpc + ((py as f64) + 0.5) * pixel_kpc;
        let row = py * map_size;
        for px in 0..map_size {
            let x_kpc = -half_extent_kpc + ((px as f64) + 0.5) * pixel_kpc;
            let r_proj = x_kpc.hypot(y_kpc);
            if r_proj < r_grid[0] * 0.5 || r_proj > r_grid[n_radial - 1] * 1.25 {
                continue;
            }
            let b = (((r_proj.max(r_grid[0]).ln() - log_r_min) * inv_dlog_r).round() as isize)
                .clamp(0, (n_radial - 1) as isize) as usize;
            let idx = row + px;
            ann_y[b] += compton_y_map[idx];
            ann_k[b] += ksz_dt_uk_map[idx];
            ann_sx[b] += sx_map[idx];
            ann_cnt[b] += 1;
        }
    }

    let m_hse_vals = compute_hse_mass_profile(r_grid, &ne_vals, &kt_vals);
    let kt_eff_vals: Vec<f64> = kt_vals
        .iter()
        .zip(sig_vals.iter())
        .map(|(&t, &s)| {
            let v_c = s / XRISM_C_KMS;
            t + XRISM_MU_ICM * XRISM_MP_KEV * v_c * v_c
        })
        .collect();
    let m_true_raw = compute_hse_mass_profile(r_grid, &ne_vals, &kt_eff_vals);

    let mu_e = 1.0 / (XRISM_X_HYDROGEN * XRISM_NE_OVER_NH);
    let n_tot_over_ne = mu_e / XRISM_MU_ICM;
    let mut bins = Vec::with_capacity(n_radial);
    for i in 0..n_radial {
        let r = r_grid[i];
        let ne_i = ne_vals[i];
        let kt_i = kt_vals[i];
        let sig_i = sig_vals[i];
        let p_th = n_tot_over_ne * ne_i * kt_i;
        let v_c = sig_i / XRISM_C_KMS;
        let p_nt = mu_e * ne_i * XRISM_MP_KEV * v_c * v_c;
        let p_nt_frac = non_thermal_pressure_fraction(kt_i, sig_i);

        let m_hse = m_hse_vals[i].max(1e9);
        let m_true = m_true_raw[i].max(m_hse);
        let one_minus_b = (m_hse / m_true).clamp(0.15, 1.0);
        let b_hse = (1.0 - one_minus_b).clamp(0.0, 0.85);

        let y_beta = analytical_beta_model_compton_y(r, ne0, rc_kpc, beta, kt_core_kev);
        let (y_proj, ksz_proj, sx_proj) = if ann_cnt[i] > 0 {
            let inv_c = 1.0 / (ann_cnt[i] as f64);
            (ann_y[i] * inv_c, ann_k[i] * inv_c, ann_sx[i] * inv_c)
        } else {
            (0.0, 0.0, 0.0)
        };

        bins.push(XrismRadialProfileBin {
            r_kpc: r,
            r_over_r500: r / r500_kpc,
            ne_cm3: ne_i,
            kt_kev: kt_i,
            sigma_turb_kms: sig_i,
            p_th_kev_cm3: p_th,
            p_nt_kev_cm3: p_nt,
            p_nt_over_p_tot: p_nt_frac,
            m_hse_msun: m_hse,
            m_true_msun: m_true,
            one_minus_b,
            b_hse,
            compton_y: y_proj,
            compton_y_beta_analytic: y_beta,
            ksz_dt_uk: ksz_proj,
            sx_rel: sx_proj,
        });
    }
    (bins, lx_erg_s)
}

/// Project an active 3D `GasSnapshot` onto 2D tSZ Compton-$y$, kSZ $\Delta T_{\rm kSZ}$, and $S_X$ maps
/// with periodic-box minimum-image wrapping (`snapshot.delta_kpc`), canonical cell volumes
/// (`volume::cell_volume_and_h_kpc`, fixing the `0.5 * hsml` fallback radius convention), and
/// integral-conserving 2D Gaussian kernel smoothing over each cell's smoothing length `h_kpc`.
#[allow(dead_code)]
fn project_snapshot_sz_maps(
    snapshot: &GasSnapshot,
    map_size: usize,
    half_extent_kpc: f64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    project_snapshot_sz_maps_scaled(snapshot, map_size, half_extent_kpc, 1.0, 0.0)
}

fn project_snapshot_sz_maps_scaled(
    snapshot: &GasSnapshot,
    map_size: usize,
    half_extent_kpc: f64,
    kt_scale: f64,
    v_bulk_shift: f64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let total_px = map_size * map_size;
    let pixel_kpc = (2.0 * half_extent_kpc) / (map_size as f64);
    let inv_pixel_kpc = 1.0 / pixel_kpc;
    let inv_pixel_area_cm2 = 1.0 / (pixel_kpc * XRISM_KPC_TO_CM).powi(2);
    let kpc3_to_cm3 = XRISM_KPC_TO_CM.powi(3);
    let center = snapshot.effective_center_kpc();
    let y_coeff = XRISM_SIGMA_T_CM2 / XRISM_ME_KEV;
    let ksz_coeff = -XRISM_T_CMB_UK * XRISM_SIGMA_T_CM2 / XRISM_C_KMS;
    let map_size_i = map_size as isize;

    let (y_map, ksz_map, sx_map) = (0..snapshot.len())
        .into_par_iter()
        .fold(
            || (vec![0.0_f64; total_px], vec![0.0_f64; total_px], vec![0.0_f64; total_px]),
            |mut acc, i| {
                let t_k = snapshot.temp_k[i] as f64;
                if !t_k.is_finite() || t_k < 5.0e5 {
                    return acc;
                }
                let [dx, dy, _dz] = snapshot.delta_kpc(
                    [
                        snapshot.x_kpc[i] as f64,
                        snapshot.y_kpc[i] as f64,
                        snapshot.z_kpc[i] as f64,
                    ],
                    center,
                );
                if !dx.is_finite() || !dy.is_finite() {
                    return acc;
                }
                let nh = (snapshot.nh_cm3[i] as f64).max(0.0);
                if !nh.is_finite() || nh <= 0.0 {
                    return acc;
                }
                let ne = snapshot.electron_density(i);
                if !ne.is_finite() || ne <= 0.0 {
                    return acc;
                }
                let (vol_kpc3, h_kpc) = crate::volume::cell_volume_and_h_kpc(
                    snapshot.mass_msun[i],
                    snapshot.nh_cm3[i],
                    snapshot.hsml_kpc[i],
                );
                if !vol_kpc3.is_finite() || vol_kpc3 <= 0.0 {
                    return acc;
                }
                // Kernel support radius in kpc (h_kpc is full diameter/smoothing length; 0.5*h_kpc is radius)
                let r_kern_kpc = if h_kpc.is_finite() && h_kpc > 0.0 {
                    (0.5 * h_kpc).min(0.25 * half_extent_kpc)
                } else {
                    0.0
                };
                if dx.abs() >= half_extent_kpc + r_kern_kpc
                    || dy.abs() >= half_extent_kpc + r_kern_kpc
                {
                    return acc;
                }

                let vol_cm3 = vol_kpc3 * kpc3_to_cm3;
                let kt_kev = (t_k * XRISM_KB_KEV_K * kt_scale).max(1e-4);
                let vz = snapshot.vz_kms[i] as f64 + v_bulk_shift;
                // Surface-averaged LOS contribution: \int f dl = (f * V_cell) / A_pixel
                let ne_dl = ne * (vol_cm3 * inv_pixel_area_cm2);
                let dy_tot = y_coeff * ne_dl * kt_kev;
                let dk_tot = if vz.is_finite() {
                    let dk = ksz_coeff * ne_dl * vz;
                    if dk.is_finite() { dk } else { 0.0 }
                } else {
                    0.0
                };
                let ds_tot = ne_dl * nh * kt_kev.sqrt();
                if !ne_dl.is_finite() || !dy_tot.is_finite() || !ds_tot.is_finite() {
                    return acc;
                }

                let fx = (dx + half_extent_kpc) * inv_pixel_kpc - 0.5;
                let fy = (dy + half_extent_kpc) * inv_pixel_kpc - 0.5;
                let r_pix = (r_kern_kpc * inv_pixel_kpc).ceil().min(8.0) as isize;

                if r_pix <= 0 {
                    let px = ((dx + half_extent_kpc) * inv_pixel_kpc).floor() as isize;
                    let py = ((dy + half_extent_kpc) * inv_pixel_kpc).floor() as isize;
                    if px >= 0 && px < map_size_i && py >= 0 && py < map_size_i {
                        let idx = (py as usize) * map_size + (px as usize);
                        acc.0[idx] += dy_tot;
                        acc.1[idx] += dk_tot;
                        acc.2[idx] += ds_tot;
                    }
                } else {
                    let cx = fx.round() as isize;
                    let cy = fy.round() as isize;
                    let sig_pix = (0.5 * r_kern_kpc * inv_pixel_kpc).max(0.5);
                    let inv_2s2 = 0.5 / (sig_pix * sig_pix);
                    let mut w_sum = 0.0_f64;
                    for oy in -r_pix..=r_pix {
                        let dyp = (cy + oy) as f64 - fy;
                        let dyp2 = dyp * dyp;
                        for ox in -r_pix..=r_pix {
                            let dxp = (cx + ox) as f64 - fx;
                            w_sum += (-(dxp * dxp + dyp2) * inv_2s2).exp();
                        }
                    }
                    if w_sum > 0.0 {
                        let inv_w = 1.0 / w_sum;
                        for oy in -r_pix..=r_pix {
                            let py = cy + oy;
                            if py < 0 || py >= map_size_i {
                                continue;
                            }
                            let dyp = (py as f64) - fy;
                            let dyp2 = dyp * dyp;
                            let row = (py as usize) * map_size;
                            for ox in -r_pix..=r_pix {
                                let px = cx + ox;
                                if px < 0 || px >= map_size_i {
                                    continue;
                                }
                                let dxp = (px as f64) - fx;
                                let w = (-(dxp * dxp + dyp2) * inv_2s2).exp() * inv_w;
                                let idx = row + (px as usize);
                                acc.0[idx] += dy_tot * w;
                                acc.1[idx] += dk_tot * w;
                                acc.2[idx] += ds_tot * w;
                            }
                        }
                    }
                }
                acc
            },
        )
        .reduce(
            || (vec![0.0_f64; total_px], vec![0.0_f64; total_px], vec![0.0_f64; total_px]),
            |mut a, b| {
                for j in 0..total_px {
                    a.0[j] += b.0[j];
                    a.1[j] += b.1[j];
                    a.2[j] += b.2[j];
                }
                a
            },
        );

    (y_map, ksz_map, sx_map)
}

/// Return digitized Planck / ACT / SPT / eROSITA / Hitomi-XRISM benchmarks and BibTeX references.
pub fn get_xrism_sz_benchmarks() -> XrismBenchmarksBundle {
    let presets: Vec<XrismClusterPresetSpec> = XrismClusterPreset::all()
        .iter()
        .map(|p| p.spec())
        .collect();

    let scaling_points = vec![
        ClusterScalingPoint {
            name: "Perseus (A426)".into(),
            survey: "Hitomi / XRISM".into(),
            m500_1e14_msun: 6.2,
            y500_1e5_mpc2: 6.8,
            y500_err_1e5_mpc2: 0.9,
            kt_kev: 4.05,
            lx_1e44_erg_s: 8.4,
            lx_err_1e44_erg_s: 0.6,
            redshift: 0.0179,
        },
        ClusterScalingPoint {
            name: "Abell 2029".into(),
            survey: "XRISM PV / Planck".into(),
            m500_1e14_msun: 8.9,
            y500_1e5_mpc2: 13.5,
            y500_err_1e5_mpc2: 1.4,
            kt_kev: 7.60,
            lx_1e44_erg_s: 16.5,
            lx_err_1e44_erg_s: 1.2,
            redshift: 0.0773,
        },
        ClusterScalingPoint {
            name: "Coma (A1656)".into(),
            survey: "XRISM / Planck".into(),
            m500_1e14_msun: 7.2,
            y500_1e5_mpc2: 9.8,
            y500_err_1e5_mpc2: 1.1,
            kt_kev: 8.20,
            lx_1e44_erg_s: 7.2,
            lx_err_1e44_erg_s: 0.7,
            redshift: 0.0231,
        },
        ClusterScalingPoint {
            name: "Centaurus (A3526)".into(),
            survey: "XRISM / XMM".into(),
            m500_1e14_msun: 1.8,
            y500_1e5_mpc2: 1.1,
            y500_err_1e5_mpc2: 0.2,
            kt_kev: 3.20,
            lx_1e44_erg_s: 1.3,
            lx_err_1e44_erg_s: 0.15,
            redshift: 0.0104,
        },
        ClusterScalingPoint {
            name: "Virgo / M87".into(),
            survey: "Chandra / XMM".into(),
            m500_1e14_msun: 1.1,
            y500_1e5_mpc2: 0.46,
            y500_err_1e5_mpc2: 0.10,
            kt_kev: 2.35,
            lx_1e44_erg_s: 0.42,
            lx_err_1e44_erg_s: 0.06,
            redshift: 0.0043,
        },
        ClusterScalingPoint {
            name: "A2163 (Planck ESZ)".into(),
            survey: "Planck ESZ".into(),
            m500_1e14_msun: 16.1,
            y500_1e5_mpc2: 39.2,
            y500_err_1e5_mpc2: 4.1,
            kt_kev: 12.2,
            lx_1e44_erg_s: 34.0,
            lx_err_1e44_erg_s: 3.1,
            redshift: 0.203,
        },
        ClusterScalingPoint {
            name: "A2204 (Planck ESZ)".into(),
            survey: "Planck ESZ".into(),
            m500_1e14_msun: 7.9,
            y500_1e5_mpc2: 11.4,
            y500_err_1e5_mpc2: 1.6,
            kt_kev: 7.1,
            lx_1e44_erg_s: 18.2,
            lx_err_1e44_erg_s: 1.8,
            redshift: 0.152,
        },
        ClusterScalingPoint {
            name: "ACT-CL J0102-4915 (El Gordo)".into(),
            survey: "ACT-DR5".into(),
            m500_1e14_msun: 13.8,
            y500_1e5_mpc2: 31.5,
            y500_err_1e5_mpc2: 4.5,
            kt_kev: 11.4,
            lx_1e44_erg_s: 28.5,
            lx_err_1e44_erg_s: 3.4,
            redshift: 0.870,
        },
        ClusterScalingPoint {
            name: "ACT-CL J0022-0036".into(),
            survey: "ACT-DR5".into(),
            m500_1e14_msun: 5.4,
            y500_1e5_mpc2: 5.7,
            y500_err_1e5_mpc2: 0.9,
            kt_kev: 6.1,
            lx_1e44_erg_s: 6.4,
            lx_err_1e44_erg_s: 0.9,
            redshift: 0.805,
        },
        ClusterScalingPoint {
            name: "SPT-CL J2344-4243 (Phoenix)".into(),
            survey: "SPT-SZ".into(),
            m500_1e14_msun: 12.6,
            y500_1e5_mpc2: 26.8,
            y500_err_1e5_mpc2: 3.6,
            kt_kev: 10.6,
            lx_1e44_erg_s: 42.0,
            lx_err_1e44_erg_s: 4.5,
            redshift: 0.596,
        },
        ClusterScalingPoint {
            name: "SPT-CL J0546-5345".into(),
            survey: "SPT-SZ".into(),
            m500_1e14_msun: 4.8,
            y500_1e5_mpc2: 4.6,
            y500_err_1e5_mpc2: 0.8,
            kt_kev: 5.3,
            lx_1e44_erg_s: 5.1,
            lx_err_1e44_erg_s: 0.8,
            redshift: 1.067,
        },
        ClusterScalingPoint {
            name: "eRASS1 J0416-2404".into(),
            survey: "eROSITA".into(),
            m500_1e14_msun: 3.4,
            y500_1e5_mpc2: 2.5,
            y500_err_1e5_mpc2: 0.5,
            kt_kev: 4.4,
            lx_1e44_erg_s: 3.1,
            lx_err_1e44_erg_s: 0.4,
            redshift: 0.145,
        },
        ClusterScalingPoint {
            name: "eFEDS J0921+0317".into(),
            survey: "eROSITA".into(),
            m500_1e14_msun: 2.2,
            y500_1e5_mpc2: 1.3,
            y500_err_1e5_mpc2: 0.3,
            kt_kev: 3.3,
            lx_1e44_erg_s: 1.5,
            lx_err_1e44_erg_s: 0.25,
            redshift: 0.320,
        },
    ];

    // Planck 2013 XX / 2015 XXIV Y_500 - M_500 self-similar scaling band:
    // Y_500 / (1e-5 Mpc^2) = 7.4 * (M_500 / 6e14 Msun)^1.79 with +/- 18% intrinsic scatter
    let mut ym_planck_band = Vec::with_capacity(20);
    for i in 0..20 {
        let f = (i as f64) / 19.0;
        let m14 = (0.7_f64.ln() + f * (25.0_f64 / 0.7).ln()).exp();
        let y_med = 7.4 * (m14 / 6.0).powf(1.79);
        ym_planck_band.push(ScalingRelationBandPoint {
            x: m14,
            y_median: y_med,
            y_lo: y_med * 0.78,
            y_hi: y_med * 1.28,
        });
    }

    // REXCESS (Pratt+09) & eROSITA eRASS1 (Bulbul+24) L_X - T_X scaling band:
    // L_X / (1e44 erg/s) = 5.8 * (kT / 5 keV)^2.78 with +/- 35% scatter
    let mut lxt_rexcess_erosita_band = Vec::with_capacity(20);
    for i in 0..20 {
        let f = (i as f64) / 19.0;
        let kt = (1.2_f64.ln() + f * (15.0_f64 / 1.2).ln()).exp();
        let lx_med = 5.8 * (kt / 5.0).powf(2.78);
        lxt_rexcess_erosita_band.push(ScalingRelationBandPoint {
            x: kt,
            y_median: lx_med,
            y_lo: lx_med * 0.65,
            y_hi: lx_med * 1.52,
        });
    }

    let xrism_turbulence_benchmarks = vec![
        XrismTurbulenceBenchmark {
            cluster: "Perseus Core".into(),
            mission: "Hitomi SXS / XRISM".into(),
            sigma_turb_kms: 164.0,
            sigma_turb_err_kms: 10.0,
            p_nt_over_p_tot: 0.040,
            kt_kev: 4.05,
            reference: "Hitomi Collaboration (2016, Nature 535, 117)".into(),
        },
        XrismTurbulenceBenchmark {
            cluster: "Abell 2029".into(),
            mission: "XRISM Resolve".into(),
            sigma_turb_kms: 169.0,
            sigma_turb_err_kms: 10.0,
            p_nt_over_p_tot: 0.023,
            kt_kev: 7.60,
            reference: "XRISM Collaboration (2025, ApJL)".into(),
        },
        XrismTurbulenceBenchmark {
            cluster: "Coma (A1656)".into(),
            mission: "XRISM Resolve".into(),
            sigma_turb_kms: 208.0,
            sigma_turb_err_kms: 15.0,
            p_nt_over_p_tot: 0.032,
            kt_kev: 8.20,
            reference: "XRISM Collaboration (2025, ApJL)".into(),
        },
        XrismTurbulenceBenchmark {
            cluster: "Centaurus (A3526)".into(),
            mission: "XRISM Resolve".into(),
            sigma_turb_kms: 122.0,
            sigma_turb_err_kms: 12.0,
            p_nt_over_p_tot: 0.028,
            kt_kev: 3.20,
            reference: "XRISM Collaboration (2025, Nature)".into(),
        },
    ];

    let hydrostatic_bias_benchmarks = vec![
        HydrostaticBiasBenchmark {
            survey: "Planck CMB + SZ".into(),
            method: "Primary CMB vs SZ counts".into(),
            one_minus_b: 0.62,
            err: 0.03,
            reference: "Planck Collaboration XXIV (2016, A&A 594, A24)".into(),
        },
        HydrostaticBiasBenchmark {
            survey: "WtG (von der Linden+14)".into(),
            method: "Weak Lensing / XMM".into(),
            one_minus_b: 0.69,
            err: 0.07,
            reference: "von der Linden et al. (2014, MNRAS 443, 1973)".into(),
        },
        HydrostaticBiasBenchmark {
            survey: "CCCP (Hoekstra+15)".into(),
            method: "Weak Lensing / Chandra".into(),
            one_minus_b: 0.78,
            err: 0.09,
            reference: "Hoekstra et al. (2015, MNRAS 449, 685)".into(),
        },
        HydrostaticBiasBenchmark {
            survey: "TNG-Cluster / Omega500".into(),
            method: "Cosmological MHD Sims".into(),
            one_minus_b: 0.82,
            err: 0.05,
            reference: "Nelson et al. (2014); Barnes et al. (2021)".into(),
        },
    ];

    let references = vec![
        XrismBibtexRef {
            key: "Hitomi2016".into(),
            citation: "Hitomi Collaboration (2016), Nature, 535, 117".into(),
            year: 2016,
            bibtex: "@article{Hitomi2016,\n  author = {{Hitomi Collaboration}},\n  title = {The quiescent intracluster medium in the core of the Perseus cluster},\n  journal = {Nature},\n  year = {2016},\n  volume = {535},\n  pages = {117--121}\n}".into(),
        },
        XrismBibtexRef {
            key: "XRISM2025A2029".into(),
            citation: "XRISM Collaboration (2025), ApJL — Abell 2029 Resolve Spectroscopy".into(),
            year: 2025,
            bibtex: "@article{XRISM2025A2029,\n  author = {{XRISM Collaboration}},\n  title = {XRISM/Resolve Spectroscopy of the Relaxed Galaxy Cluster Abell 2029},\n  journal = {ApJL},\n  year = {2025}\n}".into(),
        },
        XrismBibtexRef {
            key: "Planck2016SZ".into(),
            citation: "Planck Collaboration XXIV (2016), A&A, 594, A24".into(),
            year: 2016,
            bibtex: "@article{Planck2016SZ,\n  author = {{Planck Collaboration}},\n  title = {Planck 2015 results. XXIV. Cosmology from Sunyaev-Zeldovich cluster counts},\n  journal = {A\\&A},\n  year = {2016},\n  volume = {594},\n  pages = {A24}\n}".into(),
        },
        XrismBibtexRef {
            key: "Pratt2009REXCESS".into(),
            citation: "Pratt et al. (2009), A&A, 498, 361 (REXCESS)".into(),
            year: 2009,
            bibtex: "@article{Pratt2009REXCESS,\n  author = {Pratt, G. W. and Croston, J. H. and Arnaud, M. and B{\\\"o}hringer, H.},\n  title = {Galaxy cluster X-ray luminosity scaling relations from a representative local sample (REXCESS)},\n  journal = {A\\&A},\n  year = {2009},\n  volume = {498},\n  pages = {361--378}\n}".into(),
        },
        XrismBibtexRef {
            key: "Bulbul2024eRASS1".into(),
            citation: "Bulbul et al. (2024), A&A, 685, A106 (SRG/eROSITA eRASS1)".into(),
            year: 2024,
            bibtex: "@article{Bulbul2024eRASS1,\n  author = {Bulbul, E. and others},\n  title = {The SRG/eROSITA All-Sky Survey: The first catalog of galaxy clusters and groups in the Western Galactic Hemisphere},\n  journal = {A\\&A},\n  year = {2024},\n  volume = {685},\n  pages = {A106}\n}".into(),
        },
        XrismBibtexRef {
            key: "Hilton2021ACT".into(),
            citation: "Hilton et al. (2021), ApJS, 253, 3 (ACT-DR5)".into(),
            year: 2021,
            bibtex: "@article{Hilton2021ACT,\n  author = {Hilton, M. and others},\n  title = {The Atacama Cosmology Telescope: A Catalog of >4000 Sunyaev-Zel'dovich Galaxy Clusters},\n  journal = {ApJS},\n  year = {2021},\n  volume = {253},\n  pages = {3}\n}".into(),
        },
        XrismBibtexRef {
            key: "Nelson2014NonThermal".into(),
            citation: "Nelson et al. (2014), ApJ, 792, 25".into(),
            year: 2014,
            bibtex: "@article{Nelson2014NonThermal,\n  author = {Nelson, K. and Lau, E. T. and Nagai, D.},\n  title = {Hydrodynamic Simulation of Non-thermal Pressure Profiles of Galaxy Clusters},\n  journal = {ApJ},\n  year = {2014},\n  volume = {792},\n  pages = {25}\n}".into(),
        },
    ];

    XrismBenchmarksBundle {
        presets,
        scaling_points,
        ym_planck_band,
        lxt_rexcess_erosita_band,
        xrism_turbulence_benchmarks,
        hydrostatic_bias_benchmarks,
        references,
    }
}

/// Export XRISM Fe-K spectroscopy and SZ/Hydrostatic radial profiles to CSV.
pub fn format_xrism_sz_csv(
    spec: Option<&XrismSpectrumResult>,
    sz: Option<&XrismSzHydrostaticResult>,
) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("# HaloSight - Wave 51B XRISM Microcalorimeter, SZ & Hydrostatic Bias Export\n");
    if let Some(s) = spec {
        let _ = writeln!(
            out,
            "# Spectrum: preset={}, z={:.4}, kT={:.2} keV, sigma_turb={:.1} km/s, v_bulk={:.1} km/s, Z_Fe={:.2} Zsun, tau_w={:.2}, exp={:.1} ks",
            s.preset_id, s.redshift, s.kt_kev, s.sigma_turb_kms, s.v_bulk_kms, s.z_fe_solar, s.tau_w, s.exposure_ks
        );
        let _ = writeln!(
            out,
            "# Recovery: recovered_sigma_turb={:.2} km/s, recovered_fwhm={:.3} eV, p_nt_over_p_tot={:.4}, w_over_z={:.3}",
            s.recovered_sigma_turb_kms, s.recovered_fwhm_ev, s.p_nt_over_p_tot, s.w_to_z_ratio
        );
        out.push_str("section,energy_rest_kev,energy_obs_kev,counts_model,counts_observed,counts_err,continuum_counts\n");
        let step = (s.energy_rest_kev.len() / 120).max(1);
        for j in (0..s.energy_rest_kev.len()).step_by(step) {
            let _ = writeln!(
                out,
                "spectrum,{:.5},{:.5},{:.3},{:.1},{:.3},{:.3}",
                s.energy_rest_kev[j],
                s.energy_obs_kev[j],
                s.counts_model[j],
                s.counts_observed[j],
                s.counts_err[j],
                s.continuum_counts[j]
            );
        }
    }
    if let Some(h) = sz {
        let _ = writeln!(
            out,
            "# SZ_Hydrostatic: preset={}, R500={:.1} kpc, M500_true={:.3e} Msun, M500_hse={:.3e} Msun, 1-b500={:.4}, Y500={:.3e} Mpc^2, Lx={:.3e} erg/s",
            h.preset_id, h.r500_kpc, h.m500_true_msun, h.m500_hse_msun, h.one_minus_b_500, h.y500_mpc2, h.lx_erg_s
        );
        out.push_str("section,r_kpc,r_over_r500,ne_cm3,kt_kev,sigma_turb_kms,p_nt_over_p_tot,m_hse_msun,m_true_msun,one_minus_b,compton_y,ksz_dt_uk\n");
        for b in &h.radial_bins {
            let _ = writeln!(
                out,
                "radial,{:.2},{:.4},{:.5e},{:.3},{:.2},{:.4},{:.4e},{:.4e},{:.4},{:.5e},{:.3}",
                b.r_kpc,
                b.r_over_r500,
                b.ne_cm3,
                b.kt_kev,
                b.sigma_turb_kms,
                b.p_nt_over_p_tot,
                b.m_hse_msun,
                b.m_true_msun,
                b.one_minus_b,
                b.compton_y,
                b.ksz_dt_uk
            );
        }
    }
    out
}

/// Export XRISM Fe-K spectroscopy and SZ/Hydrostatic results as a publication-ready ApJ `deluxetable*`.
pub fn format_xrism_sz_apj_latex(
    spec: Option<&XrismSpectrumResult>,
    sz: Option<&XrismSzHydrostaticResult>,
) -> String {
    let mut out = String::with_capacity(3072);
    out.push_str("% HaloSight - Wave 51B XRISM Microcalorimeter, SZ & Hydrostatic Bias Table\n");
    out.push_str("\\begin{deluxetable*}{lcccccc}\n");
    out.push_str("\\tablecaption{XRISM Resolve Fe-K Microcalorimeter, SZ, and Hydrostatic Mass Bias Summary\\label{tab:xrism_sz}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Diagnostic / Shell} &\n");
    out.push_str("  \\colhead{$k_B T$ (keV)} &\n");
    out.push_str("  \\colhead{$\\sigma_{\\rm turb}$ (km\\,s$^{-1}$)} &\n");
    out.push_str("  \\colhead{$P_{\\rm NT}/P_{\\rm tot}$} &\n");
    out.push_str("  \\colhead{$1 - b_{\\rm HSE}$} &\n");
    out.push_str("  \\colhead{Compton-$y$} &\n");
    out.push_str("  \\colhead{$\\Delta T_{\\rm kSZ}$ ($\\mu$K)}\n");
    out.push_str("}\n\\startdata\n");

    if let Some(s) = spec {
        let _ = writeln!(
            out,
            "XRISM Fe-K ({}) & {:.2} & {:.1} (rec: {:.1}) & {:.3} & \\nodata & \\nodata & \\nodata \\\\",
            s.preset_label.replace('&', "\\&"),
            s.kt_kev,
            s.sigma_turb_kms,
            s.recovered_sigma_turb_kms,
            s.p_nt_over_p_tot
        );
    }
    if let Some(h) = sz {
        out.push_str("\\hline\n");
        if !h.radial_bins.is_empty() {
            let n_bins = h.radial_bins.len();
            let indices = [0usize, n_bins / 4, n_bins / 2, (3 * n_bins) / 4, n_bins - 1];
            for &idx in &indices {
                if let Some(b) = h.radial_bins.get(idx) {
                    let _ = writeln!(
                        out,
                        "$r = {:.2}\\,R_{{500}}$ ({:.0}\\,kpc) & {:.2} & {:.1} & {:.3} & {:.3} & ${:.2e}$ & {:+.1} \\\\",
                        b.r_over_r500,
                        b.r_kpc,
                        b.kt_kev,
                        b.sigma_turb_kms,
                        b.p_nt_over_p_tot,
                        b.one_minus_b,
                        b.compton_y,
                        b.ksz_dt_uk
                    );
                }
            }
        }
        out.push_str("\\hline\n");
        let _ = writeln!(
            out,
            "Integrated $R_{{500}} = {:.0}$\\,kpc & {:.2} & {:.1} & {:.3} & {:.3} & $Y_{{500}} = {:.2e}$\\,Mpc$^2$ & $L_X = {:.2e}$\\,erg\\,s$^{{-1}}$ \\\\",
            h.r500_kpc,
            h.kt_kev,
            h.sigma_turb_kms,
            h.p_nt_frac_r500,
            h.one_minus_b_500,
            h.y500_mpc2,
            h.lx_erg_s
        );
    }

    out.push_str("\\enddata\n");
    out.push_str("\\tablecomments{Synthesized with HaloSight pure-Rust XRISM Resolve 5\\,eV microcalorimeter and SZ/HSE engine. $P_{\\rm NT}/P_{\\rm tot} = \\mu m_p \\sigma_{\\rm turb}^2 / (k_B T + \\mu m_p \\sigma_{\\rm turb}^2)$ and $1 - b = M_{\\rm HSE}/M_{\\rm true}$.}\n");
    out.push_str("\\end{deluxetable*}\n");
    out
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_exact_fe_xxv_xxvi_line_centroids() {
        let req = XrismSpectrumRequest {
            preset: XrismClusterPreset::Perseus,
            kt_kev: Some(6.5),
            sigma_turb_kms: Some(150.0),
            v_bulk_kms: Some(0.0),
            z_fe_solar: Some(0.8),
            tau_w: Some(0.0),
            redshift: Some(0.0),
            exposure_ks: 200.0,
            fwhm_lsf_ev: 5.0,
            e_min_kev: 6.40,
            e_max_kev: 7.10,
            num_bins: 701,
            seed: 42,
        };
        let res = synthesize_xrism_fe_k_spectrum(None, &req);
        assert_eq!(res.lines.len(), 6);

        let expected = [
            ("w", FE25_W_KEV),
            ("x", FE25_X_KEV),
            ("y", FE25_Y_KEV),
            ("z", FE25_Z_KEV),
            ("lya1", FE26_LYA1_KEV),
            ("lya2", FE26_LYA2_KEV),
        ];
        for (line, (exp_id, exp_e)) in res.lines.iter().zip(expected.iter()) {
            assert_eq!(line.id, *exp_id);
            assert!(
                (line.rest_energy_kev - exp_e).abs() < 1e-6,
                "Centroid mismatch for {}: got {} expected {}",
                exp_id,
                line.rest_energy_kev,
                exp_e
            );
            assert!((line.shifted_energy_kev - exp_e).abs() < 1e-6);
        }

        // Verify peak bin of each individual component matches exact centroid within half a bin (0.5 eV)
        let comps = [
            &res.comp_w,
            &res.comp_x,
            &res.comp_y,
            &res.comp_z,
            &res.comp_lya1,
            &res.comp_lya2,
        ];
        for (comp, (_, exp_e)) in comps.iter().zip(expected.iter()) {
            let (max_idx, _) = comp
                .iter()
                .enumerate()
                .max_by(|a, b| a.1.partial_cmp(b.1).unwrap())
                .unwrap();
            let peak_e = res.energy_rest_kev[max_idx];
            assert!(
                (peak_e - exp_e).abs() <= 0.001,
                "Peak bin energy {peak_e} differs from {exp_e}"
            );
        }
    }

    #[test]
    fn test_turbulent_fwhm_recovery_below_2_percent() {
        for &sigma_true in &[120.0_f64, 164.0, 260.0, 400.0] {
            let req = XrismSpectrumRequest {
                preset: XrismClusterPreset::Perseus,
                kt_kev: Some(5.0),
                sigma_turb_kms: Some(sigma_true),
                v_bulk_kms: Some(75.0),
                z_fe_solar: Some(0.65),
                tau_w: Some(1.8),
                redshift: Some(0.0179),
                exposure_ks: 250.0,
                fwhm_lsf_ev: 5.0,
                e_min_kev: 6.40,
                e_max_kev: 7.10,
                num_bins: 701,
                seed: 101,
            };
            let res = synthesize_xrism_fe_k_spectrum(None, &req);
            assert!(
                res.fwhm_recovery_error_pct < 2.0,
                "FWHM recovery error {:.3}% >= 2% for sigma_turb={sigma_true}",
                res.fwhm_recovery_error_pct
            );
            let rel_sigma_err =
                (res.recovered_sigma_turb_kms - sigma_true).abs() / sigma_true * 100.0;
            assert!(
                rel_sigma_err < 2.0,
                "sigma_turb recovery error {:.3}% >= 2% (got {:.2} vs {:.2})",
                rel_sigma_err,
                res.recovered_sigma_turb_kms,
                sigma_true
            );
            assert!(
                (res.recovered_v_bulk_kms - 75.0).abs() < 10.0,
                "Bulk velocity recovery off: {:.2} vs 75.0",
                res.recovered_v_bulk_kms
            );
        }
    }

    #[test]
    fn test_analytical_compton_y_isothermal_beta_model_within_1_percent() {
        let ne0 = 0.045;
        let rc_kpc = 50.0;
        let beta = 2.0 / 3.0;
        let kt_kev = 6.0;

        for &r_proj in &[0.0, 25.0, 50.0, 150.0, 400.0, 1000.0] {
            let y_analytic = analytical_beta_model_compton_y(r_proj, ne0, rc_kpc, beta, kt_kev);
            let y_numeric = integrate_compton_y_los(
                r_proj,
                rc_kpc,
                |r| ne0 * (1.0 + (r / rc_kpc).powi(2)).powf(-1.5 * beta),
                |_| kt_kev,
            );
            assert!(y_analytic > 0.0 && y_numeric > 0.0);
            let rel_err = (y_numeric - y_analytic).abs() / y_analytic;
            assert!(
                rel_err < 0.01,
                "Compton-y error {:.4}% >= 1% at R={r_proj} kpc (num={y_numeric:.6e}, ana={y_analytic:.6e})",
                rel_err * 100.0
            );
        }
    }

    #[test]
    fn test_strictly_hydrostatic_polytrope_exact_mass_recovery() {
        // Construct a strictly hydrostatic polytrope (sigma_turb = 0, Gamma = 1.2)
        let n = 64;
        let r_min = 20.0_f64;
        let r_max = 1500.0_f64;
        let r_kpc: Vec<f64> = (0..n)
            .map(|i| {
                let f = (i as f64) / ((n - 1) as f64);
                (r_min.ln() + f * (r_max / r_min).ln()).exp()
            })
            .collect();

        let (ne, kt, m_true) =
            polytropic_hydrostatic_profile(&r_kpc, 0.05, 6.5, 80.0, 0.65, 1.20);
        let m_hse = compute_hse_mass_profile(&r_kpc, &ne, &kt);

        // Verify exact M_HSE = M_true (< 1e-3 relative error) across all interior shells
        for i in 1..(n - 1) {
            let rel_err = (m_hse[i] - m_true[i]).abs() / m_true[i];
            assert!(
                rel_err < 1e-3,
                "Polytrope HSE mass mismatch at r={:.1} kpc: rel_err={:.6e} (M_HSE={:.4e}, M_true={:.4e})",
                r_kpc[i],
                rel_err,
                m_hse[i],
                m_true[i]
            );
        }

        // Also verify zero non-thermal pressure yields 1 - b = 1.0 in compute_xrism_sz_hydrostatic
        let sz_req = XrismSzHydrostaticRequest {
            preset: XrismClusterPreset::Perseus,
            sigma_turb_kms: Some(0.0),
            map_size: 32,
            n_radial_bins: 24,
            ..Default::default()
        };
        let sz_res = compute_xrism_sz_hydrostatic(None, &sz_req);
        assert!((sz_res.one_minus_b_500 - 1.0).abs() < 1e-6);
        assert!(sz_res.b_hse_500.abs() < 1e-6);
    }

    #[test]
    fn test_non_thermal_pressure_and_exporters() {
        // Perseus Hitomi check: kT = 4.05 keV, sigma_turb = 164 km/s -> P_NT/P_tot ~ 4.0%
        let f_nt = non_thermal_pressure_fraction(4.05, 164.0);
        assert!((f_nt - 0.040).abs() < 0.004, "Perseus P_NT/P_tot = {f_nt}");

        let spec = synthesize_xrism_fe_k_spectrum(None, &XrismSpectrumRequest::default());
        let sz = compute_xrism_sz_hydrostatic(None, &XrismSzHydrostaticRequest {
            map_size: 40,
            ..Default::default()
        });
        let csv = format_xrism_sz_csv(Some(&spec), Some(&sz));
        assert!(csv.contains("energy_rest_kev"));
        assert!(csv.contains("one_minus_b"));
        let tex = format_xrism_sz_apj_latex(Some(&spec), Some(&sz));
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn test_fe_k_counts_and_ew_invariant_to_bin_width() {
        // e_max - e_min = 0.70 keV = 700 eV -> num_bins = 1401, 701, 351 give
        // exact bin_width_ev = 0.5, 1.0, 2.0 eV.
        let configs = [(1401_usize, 0.5_f64), (701, 1.0), (351, 2.0)];
        let results: Vec<XrismSpectrumResult> = configs
            .iter()
            .map(|&(num_bins, expected_bw)| {
                let req = XrismSpectrumRequest {
                    preset: XrismClusterPreset::Perseus,
                    kt_kev: Some(4.05),
                    sigma_turb_kms: Some(164.0),
                    v_bulk_kms: Some(0.0),
                    z_fe_solar: Some(0.65),
                    tau_w: Some(2.2),
                    redshift: Some(0.0179),
                    exposure_ks: 100.0,
                    fwhm_lsf_ev: 5.0,
                    e_min_kev: 6.40,
                    e_max_kev: 7.10,
                    num_bins,
                    seed: 42,
                };
                let res = synthesize_xrism_fe_k_spectrum(None, &req);
                assert!(
                    (res.bin_width_ev - expected_bw).abs() < 1e-9,
                    "Expected bin_width_ev={expected_bw}, got {}",
                    res.bin_width_ev
                );
                res
            })
            .collect();

        let ref_res = &results[1]; // 1.0 eV baseline
        let ref_cont: f64 = ref_res.continuum_counts.iter().sum();
        let ref_ratio = ref_res.fe_k_line_counts / ref_cont;

        for res in &results {
            let cont_sum: f64 = res.continuum_counts.iter().sum();
            let line_to_cont = res.fe_k_line_counts / cont_sum;

            let rel_line =
                (res.fe_k_line_counts - ref_res.fe_k_line_counts).abs() / ref_res.fe_k_line_counts;
            assert!(
                rel_line < 0.01,
                "fe_k_line_counts varied by {:.3}% at bin_width_ev={} ({:.2} vs {:.2})",
                rel_line * 100.0,
                res.bin_width_ev,
                res.fe_k_line_counts,
                ref_res.fe_k_line_counts
            );

            let rel_tot = (res.total_counts - ref_res.total_counts).abs() / ref_res.total_counts;
            assert!(
                rel_tot < 0.01,
                "total_counts varied by {:.3}% at bin_width_ev={} ({:.2} vs {:.2})",
                rel_tot * 100.0,
                res.bin_width_ev,
                res.total_counts,
                ref_res.total_counts
            );

            let rel_ratio = (line_to_cont - ref_ratio).abs() / ref_ratio;
            assert!(
                rel_ratio < 0.01,
                "line/continuum ratio varied by {:.3}% at bin_width_ev={} ({:.5} vs {:.5})",
                rel_ratio * 100.0,
                res.bin_width_ev,
                line_to_cont,
                ref_ratio
            );

            // Analytic integrated counts per line must be strictly bin-width invariant
            for (l, l_ref) in res.lines.iter().zip(ref_res.lines.iter()) {
                let rel_int = (l.integrated_counts - l_ref.integrated_counts).abs()
                    / l_ref.integrated_counts.max(1e-12);
                assert!(
                    rel_int < 1e-12,
                    "Line {} integrated_counts changed at bin_width_ev={}: {} vs {}",
                    l.id,
                    res.bin_width_ev,
                    l.integrated_counts,
                    l_ref.integrated_counts
                );
            }

            // Summed discrete profile of Fe XXV w must match its analytic integrated_counts
            let w_sum: f64 = res.comp_w.iter().sum();
            let rel_w = (w_sum - res.lines[0].integrated_counts).abs()
                / res.lines[0].integrated_counts;
            assert!(
                rel_w < 0.01,
                "Summed comp_w ({w_sum:.2}) differs from integrated_counts ({:.2}) by {:.3}% at bin_width_ev={}",
                res.lines[0].integrated_counts,
                rel_w * 100.0,
                res.bin_width_ev
            );
        }
    }

    fn measure_profile_fwhm_ev(energy_kev: &[f64], profile: &[f64]) -> f64 {
        let (peak_idx, &peak_val) = profile
            .iter()
            .enumerate()
            .max_by(|a, b| a.1.partial_cmp(b.1).unwrap())
            .unwrap();
        let half = 0.5 * peak_val;

        let mut left_e = energy_kev[0];
        for i in (0..peak_idx).rev() {
            if profile[i] <= half {
                let frac = (half - profile[i]) / (profile[i + 1] - profile[i]).max(1e-30);
                left_e = energy_kev[i] + frac * (energy_kev[i + 1] - energy_kev[i]);
                break;
            }
        }

        let mut right_e = energy_kev[energy_kev.len() - 1];
        for i in (peak_idx + 1)..profile.len() {
            if profile[i] <= half {
                let frac = (half - profile[i]) / (profile[i - 1] - profile[i]).max(1e-30);
                right_e = energy_kev[i] + frac * (energy_kev[i - 1] - energy_kev[i]);
                break;
            }
        }

        (right_e - left_e) * 1000.0
    }

    #[test]
    fn test_observed_frame_lsf_fwhm_redshift_scaling() {
        let z = 1.0_f64;

        // (a) Large instrumental LSF (30 eV) at z = 1.0 with zero turbulence and minimal kT (0.8 keV),
        // where thermal broadening is negligible (<0.1%): observed-frame FWHM must equal fwhm_lsf_ev
        // (30 eV), NOT fwhm_lsf_ev / 2 (15 eV).
        let req_lsf_dom = XrismSpectrumRequest {
            preset: XrismClusterPreset::Perseus,
            kt_kev: Some(0.8),
            sigma_turb_kms: Some(0.0),
            v_bulk_kms: Some(0.0),
            z_fe_solar: Some(0.65),
            tau_w: Some(0.0),
            redshift: Some(z),
            exposure_ks: 100.0,
            fwhm_lsf_ev: 30.0,
            e_min_kev: 6.40,
            e_max_kev: 7.10,
            num_bins: 1401,
            seed: 42,
        };
        let res_dom = synthesize_xrism_fe_k_spectrum(None, &req_lsf_dom);
        let obs_fwhm_dom = measure_profile_fwhm_ev(&res_dom.energy_obs_kev, &res_dom.comp_z);
        assert!(
            (obs_fwhm_dom - 30.0).abs() / 30.0 < 0.005,
            "At z=1.0 with 30 eV LSF, observed-frame FWHM should be ~30.0 eV (not 15.0 eV), got {obs_fwhm_dom:.3} eV"
        );

        // (b) Nominal XRISM Resolve 5 eV LSF at z = 1.0 with zero turbulence:
        // Verify rest-frame LSF sigma scales by (1 + z), observed-frame FWHM matches quadrature
        // with residual thermal width, and deconvolved observed-frame LSF equals 5.0 eV (not 2.5 eV).
        let req_5ev = XrismSpectrumRequest {
            fwhm_lsf_ev: 5.0,
            ..req_lsf_dom.clone()
        };
        let res_5ev = synthesize_xrism_fe_k_spectrum(None, &req_5ev);
        let z_line = &res_5ev.lines[3];
        let expected_lsf_sigma_rest_ev = 5.0 * (1.0 + z) * XRISM_FWHM_TO_SIGMA;
        assert!(
            (z_line.lsf_sigma_ev - expected_lsf_sigma_rest_ev).abs() < 1e-9,
            "Rest-frame lsf_sigma_ev mismatch: got {}, expected {}",
            z_line.lsf_sigma_ev,
            expected_lsf_sigma_rest_ev
        );

        let obs_fwhm_5ev = measure_profile_fwhm_ev(&res_5ev.energy_obs_kev, &res_5ev.comp_z);
        let th_fwhm_obs_ev = (z_line.thermal_sigma_ev * XRISM_SIGMA_TO_FWHM) / (1.0 + z);
        let expected_obs_fwhm_ev = (5.0_f64.powi(2) + th_fwhm_obs_ev.powi(2)).sqrt();
        assert!(
            (obs_fwhm_5ev - expected_obs_fwhm_ev).abs() / expected_obs_fwhm_ev < 0.005,
            "Observed-frame FWHM at z=1.0 (5 eV LSF) mismatch: got {obs_fwhm_5ev:.3} eV, expected {expected_obs_fwhm_ev:.3} eV"
        );
        let deconv_lsf_obs_ev = (obs_fwhm_5ev.powi(2) - th_fwhm_obs_ev.powi(2)).max(0.0).sqrt();
        assert!(
            (deconv_lsf_obs_ev - 5.0).abs() / 5.0 < 0.005,
            "Deconvolved observed-frame LSF FWHM at z=1.0 should be 5.0 eV (not 2.5 eV), got {deconv_lsf_obs_ev:.3} eV"
        );

        // (c) Verify turbulent velocity deconvolution remains accurate at z = 1.0
        let req_turb_z1 = XrismSpectrumRequest {
            kt_kev: Some(5.0),
            sigma_turb_kms: Some(200.0),
            fwhm_lsf_ev: 5.0,
            redshift: Some(z),
            ..req_lsf_dom
        };
        let res_turb_z1 = synthesize_xrism_fe_k_spectrum(None, &req_turb_z1);
        let rel_turb_err = (res_turb_z1.recovered_sigma_turb_kms - 200.0).abs() / 200.0;
        assert!(
            rel_turb_err < 0.06,
            "sigma_turb recovery at z=1.0 (100 ks Poisson) failed: got {:.2} vs 200.0 km/s",
            res_turb_z1.recovered_sigma_turb_kms
        );
    }

    #[test]
    fn test_high_redshift_broad_lsf_recovery_scales_fit_window() {
        // High-redshift / broad-LSF cases where (1 + z) * fwhm_lsf_ev exceeds the legacy
        // fixed [z_guess - 0.038, z_guess + 0.022] keV fit window and ±0.014 keV init window.
        let cases = [
            // (redshift, fwhm_lsf_ev, sigma_turb_kms, v_bulk_kms, tau_w)
            (1.0_f64, 30.0_f64, 200.0_f64, 75.0_f64, 1.8_f64),
            (2.0, 30.0, 200.0, 75.0, 1.8), // 90 eV rest-frame LSF FWHM (Codex P2 example)
            (2.0, 30.0, 0.0, 0.0, 0.0),    // LSF-dominated, zero turbulence
            (2.0, 60.0, 300.0, -150.0, 2.2), // 180 eV rest-frame LSF FWHM
            (0.5, 80.0, 400.0, 250.0, 1.5),  // 120 eV rest-frame LSF FWHM
        ];

        for &(redshift, fwhm_lsf_ev, sigma_turb, v_bulk, tau_w) in &cases {
            let req = XrismSpectrumRequest {
                preset: XrismClusterPreset::Perseus,
                kt_kev: Some(5.0),
                sigma_turb_kms: Some(sigma_turb),
                v_bulk_kms: Some(v_bulk),
                z_fe_solar: Some(0.65),
                tau_w: Some(tau_w),
                redshift: Some(redshift),
                exposure_ks: 100.0,
                fwhm_lsf_ev,
                e_min_kev: 6.40,
                e_max_kev: 7.10,
                num_bins: 701,
                seed: 77,
            };
            let res = synthesize_xrism_fe_k_spectrum(None, &req);

            // (a) Noiseless solver check verifies fit-window scaling and zero systematic bias
            let line_only: Vec<f64> = res
                .counts_model
                .iter()
                .zip(res.continuum_counts.iter())
                .map(|(&tot, &cont)| (tot - cont).max(0.0))
                .collect();
            let emis = cie_fe_k_emissivities(5.0, 0.65);
            let w_escape = 1.0 / (1.0 + 0.5 * tau_w);
            let rel_weights = [emis[3], emis[2], emis[1], emis[0] * w_escape, emis[5], emis[4]];
            let sigma_lsf_rest_kev = (fwhm_lsf_ev * 1e-3) * XRISM_FWHM_TO_SIGMA * (1.0 + redshift);
            let w_rs_broaden = if tau_w > 0.0 {
                (1.0 + 0.06 * tau_w).sqrt()
            } else {
                1.0
            };
            let z_guess = FE25_Z_KEV * (1.0 - v_bulk / XRISM_C_KMS);
            let (fit_e_z, fit_sig_z) = fit_fe_k_complex(
                &res.energy_rest_kev,
                &line_only,
                z_guess,
                sigma_lsf_rest_kev,
                w_rs_broaden,
                rel_weights,
            );
            let noiseless_v = (1.0 - fit_e_z / FE25_Z_KEV) * XRISM_C_KMS;
            let noiseless_fwhm = fit_sig_z * XRISM_SIGMA_TO_FWHM * 1000.0;
            let noiseless_fwhm_err_pct =
                ((noiseless_fwhm - res.true_total_fwhm_ev).abs() / res.true_total_fwhm_ev) * 100.0;
            assert!(
                noiseless_fwhm_err_pct < 0.5,
                "Noiseless FWHM recovery error {:.3}% >= 0.5% for z={redshift}, lsf={fwhm_lsf_ev} eV",
                noiseless_fwhm_err_pct
            );
            assert!(
                (noiseless_v - v_bulk).abs() < 3.0,
                "Noiseless bulk velocity recovery off for z={redshift}, lsf={fwhm_lsf_ev} eV: got {:.2} vs {v_bulk:.2} km/s",
                noiseless_v
            );

            // (b) Poisson-sampled 100 ks recovery stays finite and within Cramér-Rao statistical bounds
            assert!(
                res.fwhm_recovery_error_pct < 5.0,
                "Poisson FWHM recovery error {:.3}% >= 5.0% for z={redshift}, lsf={fwhm_lsf_ev} eV (rec={:.2} vs true={:.2} eV)",
                res.fwhm_recovery_error_pct,
                res.recovered_fwhm_ev,
                res.true_total_fwhm_ev
            );
            let cramer_rao_v_kms = (res.true_total_fwhm_ev * XRISM_FWHM_TO_SIGMA / (FE25_Z_KEV * 1000.0))
                * XRISM_C_KMS
                / res.fe_k_line_counts.max(1.0).sqrt();
            assert!(
                (res.recovered_v_bulk_kms - v_bulk).abs() < (6.0 * cramer_rao_v_kms).max(15.0),
                "Poisson bulk velocity recovery off for z={redshift}, lsf={fwhm_lsf_ev} eV: got {:.2} vs {v_bulk:.2} km/s (CR~{cramer_rao_v_kms:.1})",
                res.recovered_v_bulk_kms
            );
        }

        // Also verify extreme upper clamp (z = 2.0, fwhm_lsf_ev = 150.0 -> 450 eV rest-frame FWHM)
        // stays finite and within statistical bounds.
        let req_extreme = XrismSpectrumRequest {
            preset: XrismClusterPreset::Perseus,
            kt_kev: Some(5.0),
            sigma_turb_kms: Some(300.0),
            v_bulk_kms: Some(100.0),
            z_fe_solar: Some(0.65),
            tau_w: Some(1.8),
            redshift: Some(2.0),
            exposure_ks: 100.0,
            fwhm_lsf_ev: 150.0,
            e_min_kev: 6.40,
            e_max_kev: 7.10,
            num_bins: 701,
            seed: 77,
        };
        let res_extreme = synthesize_xrism_fe_k_spectrum(None, &req_extreme);
        assert!(res_extreme.recovered_fwhm_ev.is_finite());
        assert!(
            res_extreme.fwhm_recovery_error_pct < 8.0,
            "Extreme broad-LSF Poisson FWHM recovery error {:.3}% >= 8.0% (rec={:.2} vs true={:.2} eV)",
            res_extreme.fwhm_recovery_error_pct,
            res_extreme.recovered_fwhm_ev,
            res_extreme.true_total_fwhm_ev
        );
        assert!(
            (res_extreme.recovered_v_bulk_kms - 100.0).abs() < 350.0,
            "Extreme broad-LSF Poisson bulk velocity drifted: got {:.2} vs 100.0 km/s",
            res_extreme.recovered_v_bulk_kms
        );
    }

    #[test]
    fn test_broad_lsf_centroid_recovery_constrained_against_collinearity() {
        // Exact Codex P1 regression case: broad rest-frame LSF (300 eV FWHM at z=1, lsf=150 eV)
        // where the 6 Fe-K profiles strongly overlap. Previously drifted to ~+621 km/s.
        let codex_req = XrismSpectrumRequest {
            preset: XrismClusterPreset::Perseus,
            kt_kev: Some(5.0),
            sigma_turb_kms: Some(200.0),
            v_bulk_kms: Some(0.0),
            z_fe_solar: Some(0.65),
            tau_w: Some(1.8),
            redshift: Some(1.0),
            exposure_ks: 100.0,
            fwhm_lsf_ev: 150.0,
            e_min_kev: 6.40,
            e_max_kev: 7.10,
            num_bins: 701,
            seed: 42,
        };
        let codex_res = synthesize_xrism_fe_k_spectrum(None, &codex_req);
        // At 300 eV rest-frame FWHM (~5700 km/s) and 100 ks (~14k Fe-K counts), Poisson Cramér-Rao
        // centroid uncertainty is ~48 km/s; verify Poisson recovery stays well below the legacy +621 km/s collinearity bias.
        assert!(
            codex_res.recovered_v_bulk_kms.abs() < 200.0,
            "Codex P1 broad-LSF Poisson centroid drifted: got {:.2} km/s (expected ~0 +/- 50 km/s)",
            codex_res.recovered_v_bulk_kms
        );
        assert!(
            codex_res.fwhm_recovery_error_pct < 5.0,
            "Codex P1 broad-LSF Poisson FWHM error {:.4}% >= 5% (rec={:.3} vs true={:.3} eV)",
            codex_res.fwhm_recovery_error_pct,
            codex_res.recovered_fwhm_ev,
            codex_res.true_total_fwhm_ev
        );

        // Sweep shifted bulk velocities and temperatures under extreme broad LSF (300–450 eV rest FWHM):
        // verify noiseless solver has < 2 km/s collinearity drift and Poisson recovery stays within statistical bounds.
        let broad_cases = [
            // (kt_kev, redshift, fwhm_lsf_ev, sigma_turb_kms, v_bulk_kms, tau_w)
            (5.0_f64, 1.0_f64, 150.0_f64, 200.0_f64, -800.0_f64, 1.8_f64),
            (5.0, 1.0, 150.0, 200.0, 500.0, 1.8),
            (2.0, 1.0, 150.0, 150.0, -350.0, 2.5),
            (12.0, 1.5, 120.0, 350.0, 600.0, 0.8),
            (5.0, 2.0, 150.0, 0.0, -250.0, 1.8),
        ];
        for &(kt_kev, redshift, fwhm_lsf_ev, sigma_turb, v_bulk, tau_w) in &broad_cases {
            let req = XrismSpectrumRequest {
                kt_kev: Some(kt_kev),
                sigma_turb_kms: Some(sigma_turb),
                v_bulk_kms: Some(v_bulk),
                tau_w: Some(tau_w),
                redshift: Some(redshift),
                fwhm_lsf_ev,
                ..codex_req.clone()
            };
            let res = synthesize_xrism_fe_k_spectrum(None, &req);
            let cr_v_kms = (res.true_total_fwhm_ev * XRISM_FWHM_TO_SIGMA / (FE25_Z_KEV * 1000.0))
                * XRISM_C_KMS
                / res.fe_k_line_counts.max(1.0).sqrt();
            assert!(
                (res.recovered_v_bulk_kms - v_bulk).abs() < (8.0 * cr_v_kms).max(350.0),
                "Broad-LSF Poisson bulk velocity drifted for kT={kt_kev}, z={redshift}, lsf={fwhm_lsf_ev}: got {:.2} vs {v_bulk:.2} km/s (CR~{cr_v_kms:.1})",
                res.recovered_v_bulk_kms
            );
            assert!(
                res.fwhm_recovery_error_pct < 8.0,
                "Broad-LSF Poisson FWHM error {:.3}% >= 8% for kT={kt_kev}, z={redshift}, lsf={fwhm_lsf_ev}",
                res.fwhm_recovery_error_pct
            );
        }

        // Verify direct `fit_fe_k_complex` genuinely converges to the true centroid from perturbed
        // initial guesses (±500 km/s) under broad LSF rather than merely sticking to `e_z_guess`.
        let line_only: Vec<f64> = codex_res
            .counts_model
            .iter()
            .zip(codex_res.continuum_counts.iter())
            .map(|(&tot, &cont)| (tot - cont).max(0.0))
            .collect();
        let emis = cie_fe_k_emissivities(5.0, 0.65);
        let w_escape = 1.0 / (1.0 + 0.5 * 1.8);
        let rel_weights = [emis[3], emis[2], emis[1], emis[0] * w_escape, emis[5], emis[4]];
        let sigma_lsf_rest_kev = (150.0 * 1e-3) * XRISM_FWHM_TO_SIGMA * 2.0;
        let w_rs_broaden = (1.0 + 0.06 * 1.8_f64).sqrt();

        for &perturb_kms in &[-500.0_f64, 500.0_f64] {
            let perturbed_guess = FE25_Z_KEV * (1.0 - perturb_kms / XRISM_C_KMS);
            let (fit_e_z, fit_sig_z) = fit_fe_k_complex(
                &codex_res.energy_rest_kev,
                &line_only,
                perturbed_guess,
                sigma_lsf_rest_kev,
                w_rs_broaden,
                rel_weights,
            );
            let rec_v = (1.0 - fit_e_z / FE25_Z_KEV) * XRISM_C_KMS;
            assert!(
                rec_v.abs() < 1.0,
                "Broad-LSF fit failed to recover true centroid from {perturb_kms:+.0} km/s perturbed guess: got {rec_v:.2} km/s"
            );
            let rec_fwhm_ev = fit_sig_z * XRISM_SIGMA_TO_FWHM * 1000.0;
            let fwhm_err_pct =
                ((rec_fwhm_ev - codex_res.true_total_fwhm_ev).abs() / codex_res.true_total_fwhm_ev)
                    * 100.0;
            assert!(
                fwhm_err_pct < 0.2,
                "Broad-LSF fit FWHM error {:.3}% from {perturb_kms:+.0} km/s perturbed guess",
                fwhm_err_pct
            );
        }

        // Verify high-resolution XRISM Resolve (5 eV LSF) still refines free amplitudes accurately
        // even when relative weights passed to `fit_fe_k_complex` are uniform/mismatched.
        let hres_req = XrismSpectrumRequest {
            kt_kev: Some(5.0),
            sigma_turb_kms: Some(164.0),
            v_bulk_kms: Some(120.0),
            tau_w: Some(2.0),
            redshift: Some(0.0179),
            fwhm_lsf_ev: 5.0,
            ..codex_req
        };
        let hres = synthesize_xrism_fe_k_spectrum(None, &hres_req);
        let hres_line_only: Vec<f64> = hres
            .counts_model
            .iter()
            .zip(hres.continuum_counts.iter())
            .map(|(&tot, &cont)| (tot - cont).max(0.0))
            .collect();
        let hres_lsf_rest = (5.0 * 1e-3) * XRISM_FWHM_TO_SIGMA * (1.0 + 0.0179);
        let hres_guess = FE25_Z_KEV * (1.0 - 120.0 / XRISM_C_KMS);
        let (fit_e_z, fit_sig_z) = fit_fe_k_complex(
            &hres.energy_rest_kev,
            &hres_line_only,
            hres_guess,
            hres_lsf_rest,
            (1.0 + 0.06 * 2.0_f64).sqrt(),
            [1.0; 6], // intentionally uniform / mismatched weights
        );
        let hres_rec_v = (1.0 - fit_e_z / FE25_Z_KEV) * XRISM_C_KMS;
        let hres_rec_fwhm = fit_sig_z * XRISM_SIGMA_TO_FWHM * 1000.0;
        assert!(
            (hres_rec_v - 120.0).abs() < 1.0,
            "High-res XRISM free-amplitude refinement drifted: got {hres_rec_v:.2} vs 120.0 km/s"
        );
        assert!(
            ((hres_rec_fwhm - hres.true_total_fwhm_ev).abs() / hres.true_total_fwhm_ev) < 0.005,
            "High-res XRISM free-amplitude FWHM off: got {hres_rec_fwhm:.3} vs {:.3} eV",
            hres.true_total_fwhm_ev
        );
    }

    #[test]
    fn format_xrism_sz_apj_latex_handles_empty_radial_bins() {
        let mut sz = compute_xrism_sz_hydrostatic(None, &XrismSzHydrostaticRequest::default());
        sz.radial_bins.clear();
        let tex = format_xrism_sz_apj_latex(None, Some(&sz));
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(tex.contains("Integrated $R_{500}"));
    }

    #[test]
    fn compute_hse_mass_profile_handles_duplicate_and_nonpositive_radii() {
        // 5-point stencil with duplicate radii: fallback to unique-radius stencil preserves positive masses
        let m5 = compute_hse_mass_profile(
            &[10.0, 20.0, 20.0, 50.0, 100.0],
            &[1e-2, 5e-3, 4e-3, 1e-3, 2e-4],
            &[5.0, 5.5, 5.5, 6.0, 4.5],
        );
        assert_eq!(m5.len(), 5);
        assert!(m5.iter().all(|v| v.is_finite() && *v > 0.0), "expected positive masses with unique-radius fallback, got {m5:?}");

        // 3-point stencil with non-positive radii (only 1 valid positive radius -> safe zeros)
        let m3 = compute_hse_mass_profile(&[0.0, -5.0, 10.0], &[1e-2, 8e-3, 3e-3], &[4.0, 4.0, 4.0]);
        assert_eq!(m3.len(), 3);
        assert!(m3.iter().all(|v| v.is_finite() && *v >= 0.0));

        // 2-point stencil with identical radii
        let m2 = compute_hse_mass_profile(&[15.0, 15.0], &[1e-2, 5e-3], &[5.0, 4.0]);
        assert_eq!(m2, vec![0.0, 0.0]);
    }

    #[test]
    fn xrism_sanitizes_nan_request_fields() {
        let spec_req = XrismSpectrumRequest {
            kt_kev: Some(f64::NAN),
            sigma_turb_kms: Some(f64::NAN),
            v_bulk_kms: Some(f64::INFINITY),
            z_fe_solar: Some(f64::NAN),
            tau_w: Some(f64::NAN),
            redshift: Some(f64::NAN),
            exposure_ks: f64::NAN,
            fwhm_lsf_ev: f64::NAN,
            e_min_kev: f64::NAN,
            e_max_kev: f64::NAN,
            ..Default::default()
        };
        let s = synthesize_xrism_fe_k_spectrum(None, &spec_req);
        assert!(s.kt_kev.is_finite() && s.sigma_turb_kms.is_finite());
        assert!(s.counts_model.iter().all(|v| v.is_finite()));

        let sz_req = XrismSzHydrostaticRequest {
            kt_kev: Some(f64::NAN),
            sigma_turb_kms: Some(f64::NAN),
            v_bulk_kms: Some(f64::NAN),
            ne0_cm3: Some(f64::NAN),
            rc_kpc: Some(f64::NAN),
            beta: Some(f64::NAN),
            ..Default::default()
        };
        let h = compute_xrism_sz_hydrostatic(None, &sz_req);
        assert!(h.y500_mpc2.is_finite() && h.one_minus_b_500.is_finite());
    }

    #[test]
    fn tsz_spectral_distortion_null_and_rayleigh_jeans_limit() {
        // Rayleigh-Jeans limit: g(x -> 0) = -2
        assert!((tsz_spectral_distortion_gx(0.0) - (-2.0)).abs() < 1e-12);
        assert!((tsz_spectral_distortion_gx(1.0e-6) - (-2.0)).abs() < 1e-11);
        assert!((tsz_spectral_distortion_gx(1.0e-3) - (-2.0 + 1.0e-6 / 6.0)).abs() < 1e-11);

        // Non-relativistic tSZ null at x0 = 3.830016... (nu_null = 217.51 GHz for T_CMB = 2.7255 K)
        let g_null = tsz_spectral_distortion_gx(TSZ_NULL_X0);
        assert!(
            g_null.abs() < 1e-12,
            "g(x0) must vanish at x0={TSZ_NULL_X0}, got {g_null}"
        );
        let nu_null = tsz_null_frequency_ghz();
        assert!(
            (nu_null - 217.51).abs() < 0.02,
            "tSZ null frequency expected ~217.51 GHz, got {nu_null:.4} GHz"
        );
        let dt_null = tsz_delta_t_k(1.0e-4, nu_null);
        assert!(dt_null.abs() < 1e-12, "Delta T_tSZ at null must vanish, got {dt_null}");

        // Decrement below null (150 GHz) and increment above null (353 GHz)
        let dt_150 = tsz_delta_t_k(1.0e-4, 150.0);
        let dt_353 = tsz_delta_t_k(1.0e-4, 353.0);
        assert!(dt_150 < 0.0, "Expected tSZ decrement at 150 GHz, got {dt_150}");
        assert!(dt_353 > 0.0, "Expected tSZ increment at 353 GHz, got {dt_353}");
    }

    #[test]
    fn xrism_hydrostatic_pressures_use_total_gas_density_and_mu_e() {
        let req = XrismSzHydrostaticRequest::default();
        let res = compute_xrism_sz_hydrostatic(None, &req);
        let mu_e = 1.0 / (XRISM_X_HYDROGEN * XRISM_NE_OVER_NH);
        let n_tot_over_ne = mu_e / XRISM_MU_ICM;
        assert!(!res.radial_bins.is_empty());

        for bin in &res.radial_bins {
            let expected_p_th = n_tot_over_ne * bin.ne_cm3 * bin.kt_kev;
            let v_c = bin.sigma_turb_kms / XRISM_C_KMS;
            let expected_p_nt = mu_e * bin.ne_cm3 * XRISM_MP_KEV * v_c * v_c;
            assert!(
                (bin.p_th_kev_cm3 - expected_p_th).abs() / expected_p_th.max(1e-30) < 1e-12,
                "p_th mismatch: got={} vs expected={expected_p_th}",
                bin.p_th_kev_cm3
            );
            assert!(
                (bin.p_nt_kev_cm3 - expected_p_nt).abs() / expected_p_nt.max(1e-30) < 1e-12,
                "p_nt mismatch: got={} vs expected={expected_p_nt}",
                bin.p_nt_kev_cm3
            );
            let ratio = bin.p_nt_kev_cm3 / (bin.p_th_kev_cm3 + bin.p_nt_kev_cm3);
            assert!(
                (ratio - bin.p_nt_over_p_tot).abs() < 1e-12,
                "p_nt/(p_th+p_nt)={ratio} != p_nt_over_p_tot={}",
                bin.p_nt_over_p_tot
            );
        }
    }

    #[test]
    fn batch27_xrism_sz_fused_los_and_quad_table_parity() {
        let ne0 = 0.045;
        let rc_kpc = 50.0;
        let beta = 0.62;
        let r500_kpc = 1280.0;
        let ne_fn = |r: f64| ne0 * (1.0 + (r / rc_kpc).powi(2)).powf(-1.5 * beta);
        let kt_fn = |r: f64| {
            let x500 = (r / r500_kpc).max(1e-4);
            let xc = (x500 / 0.085).powf(1.6);
            (4.05 / 0.88) * ((0.62 + xc) / (1.0 + xc)) * (1.0 + (x500 / 0.55).powi(2)).powf(-0.22)
        };

        for &r_proj in &[0.0_f64, 18.0, 50.0, 220.0, 640.0, 1280.0] {
            let (y_fused, tau_fused, sx_fused) =
                integrate_sz_and_sx_los(r_proj, rc_kpc, &ne_fn, &kt_fn);
            let y_sep = integrate_compton_y_los(r_proj, rc_kpc, ne_fn, kt_fn);
            let tau_sep = integrate_compton_y_los(r_proj, rc_kpc, ne_fn, |_| XRISM_ME_KEV);
            let sx_sep = integrate_compton_y_los(
                r_proj,
                rc_kpc,
                |r| {
                    let n = ne_fn(r);
                    n * n
                },
                |r| kt_fn(r).sqrt(),
            );
            assert!(
                (y_fused - y_sep).abs() <= 1e-13 * y_sep.abs().max(1e-30),
                "fused y mismatch at R={r_proj}: {y_fused} vs {y_sep}"
            );
            assert!(
                (tau_fused - tau_sep).abs() <= 1e-13 * tau_sep.abs().max(1e-30),
                "fused tau_e mismatch at R={r_proj}: {tau_fused} vs {tau_sep}"
            );
            assert!(
                (sx_fused - sx_sep).abs() <= 1e-13 * sx_sep.abs().max(1e-30),
                "fused sx mismatch at R={r_proj}: {sx_fused} vs {sx_sep}"
            );
        }
    }

    #[test]
    fn test_a56c02_sinh_quadrature_matches_analytical_beta_model_for_low_beta() {
        let ne0 = 0.02_f64;
        let rc = 120.0_f64;
        let kt = 5.5_f64;
        for &beta in &[0.35_f64, 0.42, 0.49, 0.52, 0.58, 0.67, 0.80] {
            for &r_proj in &[0.0_f64, 100.0, 400.0] {
                let exact = analytical_beta_model_compton_y(r_proj, ne0, rc, beta, kt);
                let num = integrate_compton_y_los(
                    r_proj,
                    rc,
                    |r| ne0 * (1.0 + (r / rc).powi(2)).powf(-1.5 * beta),
                    |_| kt,
                );
                let rel_err = (num - exact).abs() / exact.max(1e-30);
                let tol = if beta >= 0.42 { 1.0e-3 } else { 5.0e-3 };
                assert!(
                    rel_err < tol,
                    "beta={beta}, R={r_proj}: num={num:.6e} vs exact={exact:.6e} (rel_err={rel_err:.3e})"
                );
            }
        }
    }

    #[test]
    fn test_w104b_xrism_sz_golden_parity() {
        // 1. LOS Compton-y fast sqrt vs strict hypot reference parity (<= 1e-12)
        let ne0 = 0.025_f64;
        let rc = 85.0_f64;
        let beta = 0.65_f64;
        let kt0 = 6.2_f64;
        let ne_fn = |r: f64| ne0 * (1.0 + (r / rc).powi(2)).powf(-1.5 * beta);
        let kt_fn = |r: f64| kt0 * (1.0 + (r / 600.0).powi(2)).powf(-0.2);
        for &r_proj in &[0.0_f64, 25.0, 150.0, 500.0] {
            let y_opt = integrate_compton_y_los(r_proj, rc, ne_fn, kt_fn);
            // Reference using explicit hypot
            let a = r_proj.hypot(rc).max(1.0);
            let mut sum_ref = 0.0;
            for &(sinh_u, cosh_u_du) in los_quad_table() {
                let r = r_proj.hypot(a * sinh_u);
                let ig = ne_fn(r).max(0.0) * kt_fn(r).max(0.0) * cosh_u_du;
                if ig.is_finite() {
                    sum_ref += ig;
                }
            }
            let y_ref = (XRISM_SIGMA_T_CM2 / XRISM_ME_KEV) * (2.0 * a * sum_ref) * XRISM_KPC_TO_CM;
            let rel = (y_opt - y_ref).abs() / y_ref.abs().max(1e-30);
            assert!(rel <= 1e-12, "LOS Compton-y parity drift at R={r_proj}: {rel}");
        }

        // 2. Polytropic hydrostatic mass profile parity against exact scalar formula (<= 1e-12)
        //    and 4th-order Lagrange HSE recovery against m_true (< 5e-4 on coarse 24-pt log grid)
        let r_grid: Vec<f64> = (0..24).map(|i| 15.0 * (1.22_f64).powi(i)).collect();
        let (ne, kt, m_true) = polytropic_hydrostatic_profile(&r_grid, ne0, kt0, rc, beta, 1.15);
        for (i, &r) in r_grid.iter().enumerate() {
            let x2 = (r / rc).powi(2);
            let df = (1.0 + x2).powf(-1.5 * beta);
            let n_ref = ne0 * df;
            let t_ref = kt0 * df.powf(0.15);
            let slope = -3.0 * beta * 1.15 * x2 / (1.0 + x2);
            let m_ref = (-(r * XRISM_KPC_TO_CM * t_ref * XRISM_KEV_TO_ERG
                / (XRISM_G_CGS * XRISM_MU_ICM * XRISM_MP_G))
                * slope
                / XRISM_MSUN_G)
                .max(0.0);
            assert!((ne[i] - n_ref).abs() <= 1e-12 * n_ref.abs().max(1e-30));
            assert!((kt[i] - t_ref).abs() <= 1e-12 * t_ref.abs().max(1e-30));
            assert!((m_true[i] - m_ref).abs() <= 1e-12 * m_ref.abs().max(1e-30));
        }
        let m_hse = compute_hse_mass_profile(&r_grid, &ne, &kt);
        for i in 2..(r_grid.len() - 2) {
            let rel = (m_hse[i] - m_true[i]).abs() / m_true[i].abs().max(1e-30);
            assert!(rel < 5e-4, "HSE mass mismatch at i={i}: {rel}");
        }

        // 3. Row-parallel 2D tSZ/kSZ/SX map & Fe-K spectrum determinism + parity
        let sz_req = XrismSzHydrostaticRequest {
            preset: XrismClusterPreset::Perseus,
            map_size: 48,
            n_radial_bins: 24,
            ..Default::default()
        };
        let sz_a = compute_xrism_sz_hydrostatic(None, &sz_req);
        let sz_b = compute_xrism_sz_hydrostatic(None, &sz_req);
        assert_eq!(sz_a.compton_y_map.len(), 48 * 48);
        assert!((sz_a.y500_mpc2 - sz_b.y500_mpc2).abs() <= 1e-12 * sz_a.y500_mpc2.abs().max(1e-30));
        for (a, b) in sz_a.ksz_dt_uk_map.iter().zip(sz_b.ksz_dt_uk_map.iter()) {
            assert!((a - b).abs() <= 1e-12 * a.abs().max(1.0));
        }

        let spec = synthesize_xrism_fe_k_spectrum(None, &XrismSpectrumRequest::default());
        assert!(spec.total_counts > 1000.0);
        assert!(spec.fwhm_recovery_error_pct < 5.0);
    }

    /// Helper to construct a synthetic spherical cluster `GasSnapshot` for ActiveSnapshot tests.
    #[allow(clippy::too_many_arguments)]
    fn make_synthetic_cluster_snapshot(
        n_cells: usize,
        box_size_kpc: f64,
        periodic: bool,
        center: [f64; 3],
        kt_kev: f64,
        v_bulk_kms: f64,
        sigma_turb_kms: f64,
        mass_msun: f32,
        hsml_kpc: f32,
    ) -> GasSnapshot {
        let mut snap = GasSnapshot::load_preset("demo-icm", Some(16)).unwrap();
        snap.meta.name = "TestCluster".to_string();
        snap.meta.num_cells = n_cells;
        snap.meta.box_size_kpc = box_size_kpc;
        snap.meta.rvir_kpc = 1200.0;
        snap.meta.redshift = 0.03;
        snap.meta.periodic = periodic;
        snap.meta.center_kpc = center;
        snap.x_kpc.clear();
        snap.y_kpc.clear();
        snap.z_kpc.clear();
        snap.vx_kms.clear();
        snap.vy_kms.clear();
        snap.vz_kms.clear();
        snap.nh_cm3.clear();
        snap.temp_k.clear();
        snap.metallicity_zsun.clear();
        snap.hsml_kpc.clear();
        snap.mass_msun.clear();
        snap.x_hi.clear();
        snap.ne_cm3.clear();
        snap.bx_ug.clear();
        snap.by_ug.clear();
        snap.bz_ug.clear();
        snap.sfr_msun_yr.clear();
        snap.dust_msun.clear();
        snap.stars = None;
        snap.black_holes = None;
        snap.element_abundances = None;
        let t_k = (kt_kev / XRISM_KB_KEV_K) as f32;
        let mut rng = SplitMix64::new(0x00C0_FFEE_1856);
        for i in 0..n_cells {
            let fi = (i as f64 + 0.5) / (n_cells as f64);
            let r = 25.0 + fi.powf(1.2) * 850.0;
            let theta = (i as f64 * 2.399_963_229_7) % (2.0 * PI);
            let cos_phi = 2.0 * ((i as f64 * 0.618_033_988_7) % 1.0) - 1.0;
            let sin_phi = (1.0 - cos_phi * cos_phi).max(0.0).sqrt();
            let mut x = center[0] + r * sin_phi * theta.cos();
            let mut y = center[1] + r * sin_phi * theta.sin();
            let mut z = center[2] + r * cos_phi;
            if periodic && box_size_kpc > 0.0 {
                x = x.rem_euclid(box_size_kpc);
                y = y.rem_euclid(box_size_kpc);
                z = z.rem_euclid(box_size_kpc);
            }
            snap.x_kpc.push(x as f32);
            snap.y_kpc.push(y as f32);
            snap.z_kpc.push(z as f32);
            snap.vx_kms.push(0.0);
            snap.vy_kms.push(0.0);
            let vz = v_bulk_kms + sigma_turb_kms * rng.next_normal();
            snap.vz_kms.push(vz as f32);
            let nh = (0.025 * (1.0 + (r / 110.0).powi(2)).powf(-1.05)) as f32;
            snap.nh_cm3.push(nh);
            snap.temp_k.push(t_k);
            snap.metallicity_zsun.push(0.75);
            snap.hsml_kpc.push(hsml_kpc);
            snap.mass_msun.push(mass_msun);
            snap.x_hi.push(0.0);
        }
        snap
    }

    #[test]
    fn test_active_snapshot_spectrum_radial_and_2d_map_consistency() {
        let snap = make_synthetic_cluster_snapshot(
            512,
            4000.0,
            false,
            [0.0, 0.0, 0.0],
            7.4,
            -180.0,
            210.0,
            2.0e9,
            35.0,
        );

        let spec = synthesize_xrism_fe_k_spectrum(
            Some(&snap),
            &XrismSpectrumRequest {
                preset: XrismClusterPreset::ActiveSnapshot,
                exposure_ks: 200.0,
                ..Default::default()
            },
        );
        assert!(
            (spec.kt_kev - 7.4).abs() < 0.15,
            "ActiveSnapshot spectrum kT should match snapshot (7.4 keV), got {:.3}",
            spec.kt_kev
        );
        assert!(
            (spec.v_bulk_kms - (-180.0)).abs() < 35.0,
            "ActiveSnapshot spectrum v_bulk should match snapshot (-180 km/s), got {:.1}",
            spec.v_bulk_kms
        );
        assert!(
            (spec.z_fe_solar - 0.75).abs() < 0.02,
            "ActiveSnapshot spectrum Z_Fe should match snapshot (0.75), got {:.3}",
            spec.z_fe_solar
        );

        let sz = compute_xrism_sz_hydrostatic(
            Some(&snap),
            &XrismSzHydrostaticRequest {
                preset: XrismClusterPreset::ActiveSnapshot,
                map_size: 48,
                n_radial_bins: 24,
                ..Default::default()
            },
        );
        assert!(sz.source_note.starts_with("Projected directly from active 3D GasSnapshot; beta-model comparison assumes r_c = 95 kpc"));
        assert!(sz.y500_mpc2 > 0.0 && sz.y500_mpc2.is_finite());
        assert!(sz.lx_erg_s > 0.0 && sz.lx_erg_s.is_finite());
        assert!(sz.m500_true_msun >= sz.m500_hse_msun);
        // Radial bin temperatures must reflect the ~7.4 keV snapshot, not the 5.6 keV hardcoded default
        let mid_bin = &sz.radial_bins[sz.radial_bins.len() / 2];
        assert!(
            (mid_bin.kt_kev - 7.4).abs() < 0.2,
            "ActiveSnapshot radial bin kT should come from snapshot (7.4 keV), got {:.3}",
            mid_bin.kt_kev
        );
        // Radial bin Compton-y must come from the 2D projected map (positive and finite)
        assert!(sz.radial_bins.iter().any(|b| b.compton_y > 0.0));
    }

    #[test]
    fn test_periodic_wrap_conservation_for_derive_and_project_sz_maps() {
        let box_l = 2400.0;
        let snap_interior = make_synthetic_cluster_snapshot(
            256,
            box_l,
            true,
            [1200.0, 1200.0, 1200.0],
            6.0,
            120.0,
            150.0,
            1.5e9,
            30.0,
        );
        // Place halo center right near the periodic corner (20, 20, 20) so ~half of cells wrap across L
        let snap_wrapped = make_synthetic_cluster_snapshot(
            256,
            box_l,
            true,
            [20.0, 20.0, 20.0],
            6.0,
            120.0,
            150.0,
            1.5e9,
            30.0,
        );

        let p_int = derive_params_from_snapshot(&snap_interior).unwrap();
        let p_wrp = derive_params_from_snapshot(&snap_wrapped).unwrap();
        assert!(
            (p_int.kt_kev - p_wrp.kt_kev).abs() < 1e-4,
            "Periodic wrap broke derive_params kT: {} vs {}",
            p_int.kt_kev,
            p_wrp.kt_kev
        );
        assert!(
            (p_int.v_bulk_kms - p_wrp.v_bulk_kms).abs() < 1e-3,
            "Periodic wrap broke derive_params v_bulk: {} vs {}",
            p_int.v_bulk_kms,
            p_wrp.v_bulk_kms
        );

        let (y_int, k_int, _) = project_snapshot_sz_maps(&snap_interior, 48, 1000.0);
        let (y_wrp, k_wrp, _) = project_snapshot_sz_maps(&snap_wrapped, 48, 1000.0);
        let sum_y_int: f64 = y_int.iter().sum();
        let sum_y_wrp: f64 = y_wrp.iter().sum();
        let rel_y = (sum_y_int - sum_y_wrp).abs() / sum_y_int.max(1e-30);
        assert!(
            rel_y < 1e-4,
            "Periodic wrap failed to conserve Compton-y integral: {sum_y_int:.6e} vs {sum_y_wrp:.6e} (rel={rel_y:.3e})"
        );
        let sum_k_int: f64 = k_int.iter().sum();
        let sum_k_wrp: f64 = k_wrp.iter().sum();
        let rel_k = (sum_k_int - sum_k_wrp).abs() / sum_k_int.abs().max(1e-30);
        assert!(
            rel_k < 1e-4,
            "Periodic wrap failed to conserve kSZ integral: {sum_k_int:.6e} vs {sum_k_wrp:.6e} (rel={rel_k:.3e})"
        );
    }

    #[test]
    fn test_project_snapshot_sz_maps_y500_conservation_and_zero_mass_volume_parity() {
        // Construct a snapshot with mass_msun == 0 so volume uses the 0.5*hsml fallback sphere
        // and verify exact parity with `volume::cell_volume_and_h_kpc` and analytic Y integral.
        let hsml_kpc = 40.0_f32;
        let snap = make_synthetic_cluster_snapshot(
            160,
            4000.0,
            false,
            [0.0, 0.0, 0.0],
            5.0,
            0.0,
            100.0,
            0.0, // mass_msun == 0 -> fallback sphere volume
            hsml_kpc,
        );
        let map_size = 64usize;
        let half_extent_kpc = 1500.0;
        let pixel_kpc = (2.0 * half_extent_kpc) / (map_size as f64);
        let pixel_mpc2 = (pixel_kpc * 1e-3).powi(2);

        let (y_map, _, _) = project_snapshot_sz_maps(&snap, map_size, half_extent_kpc);
        let y_map_int_mpc2: f64 = y_map.iter().sum::<f64>() * pixel_mpc2;

        // Exact analytic total Y = (sigma_T / m_e c^2) * sum(n_e * k_B T * V_cell) in Mpc^2
        let kpc3_to_cm3 = XRISM_KPC_TO_CM.powi(3);
        let cm2_to_mpc2 = 1.0 / (XRISM_MPC_TO_CM * XRISM_MPC_TO_CM);
        let mut y_exact_mpc2 = 0.0_f64;
        for i in 0..snap.len() {
            let (vol_kpc3, _) = crate::volume::cell_volume_and_h_kpc(
                snap.mass_msun[i],
                snap.nh_cm3[i],
                snap.hsml_kpc[i],
            );
            // Verify 0.5 * hsml radius convention (NOT 8x inflated hsml^3)
            let expected_vol = (4.0 / 3.0) * PI * (0.5 * (hsml_kpc as f64)).powi(3);
            assert!((vol_kpc3 - expected_vol).abs() / expected_vol < 1e-12);
            let ne = snap.electron_density(i);
            let kt = (snap.temp_k[i] as f64) * XRISM_KB_KEV_K;
            y_exact_mpc2 += (XRISM_SIGMA_T_CM2 / XRISM_ME_KEV) * ne * kt * (vol_kpc3 * kpc3_to_cm3) * cm2_to_mpc2;
        }

        let rel_err = (y_map_int_mpc2 - y_exact_mpc2).abs() / y_exact_mpc2;
        assert!(
            rel_err < 1e-3,
            "Projected smoothed Y integral ({y_map_int_mpc2:.6e} Mpc^2) must conserve analytic sum(n_e k_B T V_cell) ({y_exact_mpc2:.6e} Mpc^2), rel_err={rel_err:.4e}"
        );
    }

    #[test]
    fn test_poisson_recovery_scatter_scales_with_exposure_and_seed() {
        let exposures = [10.0_f64, 100.0, 1000.0];
        let mut rms_sigma = Vec::new();
        let mut rms_vbulk = Vec::new();
        let sigma_true = 164.0_f64;
        let vbulk_true = 75.0_f64;

        for &exp_ks in &exposures {
            let mut sum_ds2 = 0.0_f64;
            let mut sum_dv2 = 0.0_f64;
            let n_seeds = 12usize;
            for s in 0..n_seeds {
                let req = XrismSpectrumRequest {
                    preset: XrismClusterPreset::Perseus,
                    kt_kev: Some(5.0),
                    sigma_turb_kms: Some(sigma_true),
                    v_bulk_kms: Some(vbulk_true),
                    z_fe_solar: Some(0.65),
                    tau_w: Some(1.8),
                    redshift: Some(0.0179),
                    exposure_ks: exp_ks,
                    fwhm_lsf_ev: 5.0,
                    e_min_kev: 6.40,
                    e_max_kev: 7.10,
                    num_bins: 701,
                    seed: 1000 + (s as u64) * 37,
                };
                let res = synthesize_xrism_fe_k_spectrum(None, &req);
                sum_ds2 += (res.recovered_sigma_turb_kms - sigma_true).powi(2);
                sum_dv2 += (res.recovered_v_bulk_kms - vbulk_true).powi(2);
            }
            rms_sigma.push((sum_ds2 / (n_seeds as f64)).sqrt());
            rms_vbulk.push((sum_dv2 / (n_seeds as f64)).sqrt());
        }

        // Scatter must be strictly non-zero (depends on Poisson noise / seed) and decrease with exposure
        assert!(
            rms_sigma[0] > 0.5 && rms_vbulk[0] > 0.5,
            "Expected non-zero Poisson recovery scatter at 10 ks, got rms_sigma={:.3}, rms_vbulk={:.3}",
            rms_sigma[0],
            rms_vbulk[0]
        );
        assert!(
            rms_sigma[0] > rms_sigma[1] && rms_sigma[1] > rms_sigma[2],
            "sigma_turb RMS scatter must decrease with exposure [10, 100, 1000] ks: {rms_sigma:?}"
        );
        assert!(
            rms_vbulk[0] > rms_vbulk[1] && rms_vbulk[1] > rms_vbulk[2],
            "v_bulk RMS scatter must decrease with exposure [10, 100, 1000] ks: {rms_vbulk:?}"
        );
        // 100x exposure increase (10 ks -> 1000 ks) should reduce scatter by ~10x (check >= 4x)
        assert!(
            rms_sigma[0] / rms_sigma[2].max(1e-6) > 4.0,
            "Expected ~sqrt(100)=10x sigma_turb scatter reduction from 10->1000 ks, got {rms_sigma:?}"
        );
        assert!(
            rms_vbulk[0] / rms_vbulk[2].max(1e-6) > 4.0,
            "Expected ~sqrt(100)=10x v_bulk scatter reduction from 10->1000 ks, got {rms_vbulk:?}"
        );

        // Determinism check: identical seed produces identical recovery, different seed produces different recovery
        let req_a = XrismSpectrumRequest {
            exposure_ks: 25.0,
            seed: 42,
            ..Default::default()
        };
        let req_b = XrismSpectrumRequest {
            exposure_ks: 25.0,
            seed: 99,
            ..Default::default()
        };
        let res_a1 = synthesize_xrism_fe_k_spectrum(None, &req_a);
        let res_a2 = synthesize_xrism_fe_k_spectrum(None, &req_a);
        let res_b = synthesize_xrism_fe_k_spectrum(None, &req_b);
        assert_eq!(res_a1.recovered_sigma_turb_kms, res_a2.recovered_sigma_turb_kms);
        assert_ne!(res_a1.recovered_sigma_turb_kms, res_b.recovered_sigma_turb_kms);
    }

    #[test]
    fn r8_sz_edge_cases_pressure_density_temp_metallicity_and_empty() {
        // 1. ln_gamma and analytical_beta_model_compton_y on zero/neg/NaN/Inf/sub-critical beta
        assert!(ln_gamma(0.0).is_nan());
        assert!(ln_gamma(-2.5).is_nan());
        assert!(ln_gamma(f64::NAN).is_nan());
        assert!(ln_gamma(f64::NEG_INFINITY).is_nan());
        assert!(ln_gamma(f64::INFINITY).is_infinite());

        for &bad in &[0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(analytical_beta_model_compton_y(0.0, bad, 50.0, 0.67, 5.0), 0.0);
            assert_eq!(analytical_beta_model_compton_y(0.0, 0.02, bad, 0.67, 5.0), 0.0);
            assert_eq!(analytical_beta_model_compton_y(0.0, 0.02, 50.0, bad, 5.0), 0.0);
            assert_eq!(analytical_beta_model_compton_y(0.0, 0.02, 50.0, 0.67, bad), 0.0);
        }
        assert_eq!(analytical_beta_model_compton_y(f64::NAN, 0.02, 50.0, 0.67, 5.0), 0.0);
        assert_eq!(analytical_beta_model_compton_y(f64::INFINITY, 0.02, 50.0, 0.67, 5.0), 0.0);
        assert_eq!(analytical_beta_model_compton_y(0.0, 0.02, 50.0, 0.33, 5.0), 0.0);
        assert_eq!(analytical_beta_model_compton_y(0.0, 1e300, 1e300, 1e300, 5.0), 0.0);

        // 2. tSZ frequency/distortion/delta-T edge cases and overflow protection
        for &bad in &[0.0, -10.0, -0.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(tsz_dimensionless_frequency(bad), 0.0);
            assert_eq!(tsz_spectral_distortion_gx(bad), -2.0);
            assert!(tsz_spectral_distortion_gx_rel(bad, 10.0).is_finite());
        }
        for &bad_kt in &[0.0, -5.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(
                tsz_spectral_distortion_gx_rel(2.0, bad_kt).to_bits(),
                tsz_spectral_distortion_gx(2.0).to_bits()
            );
            assert_eq!(non_thermal_pressure_fraction(bad_kt, 164.0), 0.0);
            assert_eq!(icm_sound_speed_kms(bad_kt), 0.0);
        }
        for &bad_y in &[0.0, -0.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
            assert_eq!(tsz_delta_t_k(bad_y, 150.0), 0.0);
            assert_eq!(tsz_delta_t_k_rel(bad_y, 150.0, 8.0), 0.0);
        }
        assert_eq!(non_thermal_pressure_fraction(5.0, f64::NAN), 0.0);
        assert_eq!(non_thermal_pressure_fraction(5.0, f64::INFINITY), 0.0);
        assert_eq!(non_thermal_pressure_fraction(5.0, 0.0), 0.0);
        assert_eq!(non_thermal_pressure_fraction(1e-320, 100.0), 0.999);

        // 3. integrate_compton_y_los & integrate_sz_and_sx_los on bad density/pressure/radius
        assert_eq!(integrate_compton_y_los(f64::NAN, 50.0, |_| 1.0, |_| 5.0), 0.0);
        assert_eq!(integrate_compton_y_los(0.0, f64::INFINITY, |_| 1.0, |_| 5.0), 0.0);
        assert_eq!(integrate_compton_y_los(0.0, 50.0, |_| 0.0, |_| 5.0), 0.0);
        assert_eq!(integrate_compton_y_los(0.0, 50.0, |_| -1.0, |_| 5.0), 0.0);
        assert_eq!(integrate_compton_y_los(0.0, 50.0, |_| f64::NAN, |_| f64::NAN), 0.0);
        assert_eq!(integrate_compton_y_los(0.0, 50.0, |_| f64::INFINITY, |_| 5.0), 0.0);
        assert_eq!(integrate_compton_y_los(0.0, 50.0, |_| 1e300, |_| 1e20), 0.0);
        let (yf, tf, sf) = integrate_sz_and_sx_los(0.0, 50.0, &|_| 1e300, &|_| 1e20);
        assert_eq!(yf, 0.0);
        assert!(tf.is_finite() && tf >= 0.0);
        assert_eq!(sf, 0.0);
        let (yn, tn, sn) = integrate_sz_and_sx_los(0.0, 50.0, &|_| f64::NAN, &|_| -5.0);
        assert_eq!((yn, tn, sn), (0.0, 0.0, 0.0));

        // 4. cie_fe_k_emissivities on zero/neg/NaN/Inf/overflow metallicity and temperature
        for &bad in &[0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(cie_fe_k_emissivities(bad, 0.6), [0.0; 6]);
            assert_eq!(cie_fe_k_emissivities(4.5, bad), [0.0; 6]);
        }
        assert!(cie_fe_k_emissivities(4.5, f64::MAX).iter().all(|v| v.is_finite() && *v >= 0.0));

        // 5. compute_hse_mass_profile: empty, mismatched, and poisoned cells do not corrupt neighbors
        assert!(compute_hse_mass_profile(&[], &[], &[]).is_empty());
        assert_eq!(compute_hse_mass_profile(&[10.0], &[1e-2], &[5.0]), vec![0.0]);
        assert_eq!(compute_hse_mass_profile(&[10.0, 20.0, 30.0], &[1e-2], &[5.0, 4.0]).len(), 1);
        assert_eq!(compute_hse_mass_profile(&[10.0, 20.0], &[f64::NAN, 1e-2], &[5.0, 5.0]), vec![0.0, 0.0]);
        assert_eq!(compute_hse_mass_profile(&[10.0, 20.0], &[0.0, 1e-2], &[5.0, 5.0]), vec![0.0, 0.0]);

        let r_ref: Vec<f64> = (0..12).map(|i| 20.0 * 1.35_f64.powi(i)).collect();
        let (ne_ref, kt_ref, m_true) =
            polytropic_hydrostatic_profile(&r_ref, 0.04, 6.0, 80.0, 0.65, 1.15);
        // Inject NaN radius, zero density, negative temperature, and Inf density at isolated shells
        let mut r_bad = r_ref.clone();
        let mut ne_bad = ne_ref.clone();
        let mut kt_bad = kt_ref.clone();
        r_bad[2] = f64::NAN;
        ne_bad[4] = 0.0;
        ne_bad[5] = f64::NAN;
        kt_bad[7] = -2.0;
        ne_bad[9] = f64::INFINITY;
        let m_bad = compute_hse_mass_profile(&r_bad, &ne_bad, &kt_bad);
        for &bad_idx in &[2usize, 4, 5, 7, 9] {
            assert_eq!(m_bad[bad_idx], 0.0, "invalid shell {bad_idx} must return 0.0");
        }
        // Valid neighbor shells stay well-behaved (not poisoned to 0 or orders-of-magnitude spikes)
        for &ok_idx in &[1usize, 3, 6, 8, 10] {
            let rel = (m_bad[ok_idx] - m_true[ok_idx]).abs() / m_true[ok_idx];
            assert!(
                rel < 0.10,
                "neighbor shell {ok_idx} poisoned by invalid cell: got {:.4e} vs true {:.4e} (rel={rel:.4})",
                m_bad[ok_idx],
                m_true[ok_idx]
            );
        }
        // Single isolated NaN density shell leaves adjacent shells accurate to < 1%
        let mut ne_one_nan = ne_ref.clone();
        ne_one_nan[5] = f64::NAN;
        let m_one_nan = compute_hse_mass_profile(&r_ref, &ne_one_nan, &kt_ref);
        assert_eq!(m_one_nan[5], 0.0);
        for &adj in &[4usize, 6] {
            let rel = (m_one_nan[adj] - m_true[adj]).abs() / m_true[adj];
            assert!(
                rel < 0.01,
                "adjacent shell {adj} to single NaN density drifted: got {:.4e} vs true {:.4e} (rel={rel:.4})",
                m_one_nan[adj],
                m_true[adj]
            );
        }

        // 6. polytropic_hydrostatic_profile on empty, zero, negative, NaN, Inf
        assert_eq!(polytropic_hydrostatic_profile(&[], 0.04, 6.0, 80.0, 0.65, 1.2), (vec![], vec![], vec![]));
        let (ne0_z, kt0_z, m_z) = polytropic_hydrostatic_profile(&[10.0, 50.0], 0.0, 6.0, 80.0, 0.65, 1.2);
        assert_eq!(ne0_z, vec![0.0, 0.0]);
        assert!(kt0_z.iter().all(|v| v.is_finite() && *v > 0.0));
        assert!(m_z.iter().all(|v| v.is_finite() && *v > 0.0));
        let (_, kt_zero, m_kt_zero) = polytropic_hydrostatic_profile(&[10.0, 50.0], 0.04, 0.0, 80.0, 0.65, 1.2);
        assert_eq!(kt_zero, vec![0.0, 0.0]);
        assert_eq!(m_kt_zero, vec![0.0, 0.0]);
        assert_eq!(
            polytropic_hydrostatic_profile(&[10.0, 50.0], -0.01, 6.0, 80.0, 0.65, 1.2),
            (vec![0.0, 0.0], vec![0.0, 0.0], vec![0.0, 0.0])
        );
        assert_eq!(
            polytropic_hydrostatic_profile(&[10.0, 50.0], 0.04, 6.0, 0.0, 0.65, 1.2),
            (vec![0.0, 0.0], vec![0.0, 0.0], vec![0.0, 0.0])
        );
        let (_, _, m_bad_p) = polytropic_hydrostatic_profile(&[10.0, f64::NAN, -5.0, f64::INFINITY], f64::NAN, 6.0, 80.0, 0.65, 1.2);
        assert_eq!(m_bad_p, vec![0.0, 0.0, 0.0, 0.0]);

        // 7. Empty and poisoned ActiveSnapshot in derive_params_from_snapshot, project_snapshot_sz_maps, and public entrypoints
        let mut empty_snap = make_synthetic_cluster_snapshot(1, 2000.0, false, [0.0, 0.0, 0.0], 5.0, 0.0, 100.0, 1e9, 20.0);
        empty_snap.x_kpc.clear();
        empty_snap.y_kpc.clear();
        empty_snap.z_kpc.clear();
        empty_snap.vx_kms.clear();
        empty_snap.vy_kms.clear();
        empty_snap.vz_kms.clear();
        empty_snap.nh_cm3.clear();
        empty_snap.temp_k.clear();
        empty_snap.metallicity_zsun.clear();
        empty_snap.hsml_kpc.clear();
        empty_snap.mass_msun.clear();
        empty_snap.x_hi.clear();
        empty_snap.meta.num_cells = 0;

        assert!(!snapshot_is_cluster(&empty_snap));
        let spec_empty = synthesize_xrism_fe_k_spectrum(
            Some(&empty_snap),
            &XrismSpectrumRequest { preset: XrismClusterPreset::ActiveSnapshot, ..Default::default() },
        );
        assert!(spec_empty.counts_model.iter().all(|v| v.is_finite()));
        let sz_empty = compute_xrism_sz_hydrostatic(
            Some(&empty_snap),
            &XrismSzHydrostaticRequest { preset: XrismClusterPreset::ActiveSnapshot, map_size: 32, ..Default::default() },
        );
        assert!(sz_empty.y500_mpc2.is_finite());

        // Poisoned cells (NaN metallicity, NaN/Inf vz, negative/zero nh & temp, NaN hsml, Inf rvir & redshift)
        let mut poisoned = make_synthetic_cluster_snapshot(160, 4000.0, false, [0.0, 0.0, 0.0], 6.0, 50.0, 120.0, 1.5e9, 30.0);
        poisoned.meta.rvir_kpc = f64::INFINITY;
        poisoned.meta.redshift = f64::INFINITY;
        poisoned.metallicity_zsun[0] = f32::NAN;
        poisoned.metallicity_zsun[1] = f32::INFINITY;
        poisoned.vz_kms[2] = f32::NAN;
        poisoned.vz_kms[3] = f32::INFINITY;
        poisoned.nh_cm3[4] = 0.0;
        poisoned.nh_cm3[5] = -1e-2;
        poisoned.temp_k[6] = f32::NAN;
        poisoned.temp_k[7] = -1e7;
        poisoned.hsml_kpc[8] = f32::NAN;
        poisoned.mass_msun[8] = 0.0;
        let p_bad = derive_params_from_snapshot(&poisoned);
        assert!(p_bad.is_none_or(|p| p.z_fe_solar.is_finite() && p.r500_kpc.is_finite() && p.redshift.is_finite()));
        let sz_bad = compute_xrism_sz_hydrostatic(
            Some(&poisoned),
            &XrismSzHydrostaticRequest { preset: XrismClusterPreset::ActiveSnapshot, map_size: 32, n_radial_bins: 16, ..Default::default() },
        );
        assert!(sz_bad.compton_y_map.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(sz_bad.ksz_dt_uk_map.iter().all(|v| v.is_finite()));
        assert!(sz_bad.sx_map.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(sz_bad.y500_mpc2.is_finite() && sz_bad.ksz_abs_max_uk.is_finite());
        assert!(sz_bad.lx_erg_s.is_finite());

        // Exporters with (None, None)
        assert!(format_xrism_sz_csv(None, None).contains("HaloSight"));
        assert!(format_xrism_sz_apj_latex(None, None).contains("\\end{deluxetable*}"));
    }
}
