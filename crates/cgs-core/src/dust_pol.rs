//! Pure-Rust Multi-Band Thermal Dust Polarization, HRO, DCF / Skalidis–Tassis (ST21),
//! & Crutcher (2012) Zeeman $B_{\rm LOS}$ Polarimetric Engine (Wave 56A, Issue #234).
//!
//! Zero-C-dependency pure-Rust implementation (`rayon`-parallelized):
//! - **Synthetic Thermal Dust Stokes $(I, Q, U)$ & Linear Polarization:**
//!   Exact line-of-sight integration of modified blackbody dust emission
//!   $I = \int \kappa_\nu \rho B_\nu(T_d)\,dl$,
//!   $Q = \int p_{\rm eff} \kappa_\nu \rho B_\nu(T_d) \cos(2\psi)\sin^2\gamma\,dl$,
//!   $U = \int p_{\rm eff} \kappa_\nu \rho B_\nu(T_d) \sin(2\psi)\sin^2\gamma\,dl$
//!   with radiative-torque (RAT) depolarization $p(N_H) \propto N_H^{-\alpha_p}$,
//!   polarization fraction $p = \sqrt{Q^2+U^2}/I$, E-vector polarization angle
//!   $\chi = \frac{1}{2}\mathrm{atan2}(U, Q)$, and plane-of-sky magnetic orientation
//!   $\theta_B = \chi + \pi/2$ across Planck 353 GHz, ALMA Band 7/6, SOFIA HAWC+ 214 um,
//!   and JCMT POL-2 850 um bands, paired with Cabral & Leedom LIC drapery maps.
//! - **Histogram of Relative Orientations (HRO, Soler+13 / Planck XXXV):**
//!   Relative angle $\phi \in [0^\circ, 90^\circ]$ between $\mathbf{B}_{\rm POS}$ and
//!   iso-$N_H$ contours (equivalently $\pi/2$ from $\nabla N_H$), shape parameter
//!   $\xi(N_H) = (A_c - A_e)/(A_c + A_e)$, and parallel-to-perpendicular transition
//!   column density $N_{H,\rm trans} \sim 10^{21.7}\,\mathrm{cm}^{-2}$.
//! - **DCF & Skalidis–Tassis (ST21) Magnetic Field Strength Estimators:**
//!   Classical Davis–Chandrasekhar–Fermi $B_{\rm DCF} = Q_{\rm DCF}\sqrt{4\pi\rho}\,\sigma_v / \delta\phi$
//!   ($Q_{\rm DCF} = 0.5$) and compressible Skalidis & Tassis (2021)
//!   $B_{\rm ST21} = \sqrt{2\pi\rho}\,\sigma_v / \sqrt{\delta\phi}$, benchmarked directly
//!   against the true 3D snapshot $|\mathbf{B}|$ across logarithmic density shells.
//! - **Zeeman $B_{\rm LOS}$ vs. Crutcher (2012) Scaling & Observational Benchmarks:**
//!   Exact Crutcher+10/12 upper envelope $B_{\max}(n_H) = B_0$ for $n_H \le n_0 = 300\,\mathrm{cm}^{-3}$
//!   and $B_0 (n_H / n_0)^{0.65}$ for $n_H > n_0$, curated HI/OH/CN Zeeman and
//!   Planck/ALMA/SOFIA/POL-2 benchmarks, plus RFC-4180 CSV, ApJ `deluxetable*` LaTeX,
//!   and ADS BibTeX exporters.

use crate::mhd_topology::SliceAxis;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{FRAC_PI_2, PI, TAU};
use std::fmt::Write as FmtWrite;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical Constants (CGS)
// ---------------------------------------------------------------------------

const H_PLANCK_CGS: f64 = 6.626_070_15e-27;
const C_CGS: f64 = 2.997_924_58e10;
const K_B_CGS: f64 = 1.380_649e-16;
const M_P_G: f64 = 1.672_621_923_69e-24;
/// Mean gas mass per hydrogen nucleon ($\mu_H = 1.4$ for solar He fraction).
const MU_H: f64 = 1.4;
const PC_TO_CM: f64 = 3.085_677_581_491_367e18;
const KPC_TO_PC: f64 = 1000.0;
const KM_TO_CM: f64 = 1.0e5;
const GAUSS_TO_UG: f64 = 1.0e6;
/// 1 MJy sr^-1 = 1e-17 erg s^-1 cm^-2 Hz^-1 sr^-1.
const CGS_TO_MJY_SR: f64 = 1.0e17;
/// Dust opacity at 850 um (353 GHz) per gram of gas (gas-to-dust ratio 100; Hildebrand 1983).
const KAPPA_353_CGS: f64 = 0.01;
const NU_353_HZ: f64 = 353.0e9;
const DUST_BETA_EMISSIVITY: f64 = 1.8;

/// Crutcher et al. (2010, 2012) Zeeman upper-envelope baseline field $B_0 = 10\,\mu\mathrm{G}$.
pub const CRUTCHER12_B0_UG: f64 = 10.0;
/// Crutcher et al. (2010, 2012) transition density $n_0 = 300\,\mathrm{cm}^{-3}$.
pub const CRUTCHER12_N0_CM3: f64 = 300.0;
/// Crutcher et al. (2010, 2012) high-density power-law slope $\kappa = 0.65$.
pub const CRUTCHER12_ALPHA: f64 = 0.65;
/// Ostriker, Stone & Gammie (2001) classical DCF geometric correction factor $Q_{\rm DCF} = 0.5$.
pub const DCF_Q_FACTOR: f64 = 0.5;
/// Planck XXXV (2016) / Soler et al. (2013) canonical HRO parallel-to-perpendicular transition.
pub const HRO_TRANSITION_LOG10_NH: f64 = 21.7;

// ---------------------------------------------------------------------------
// Enums & Band / Preset Specifications
// ---------------------------------------------------------------------------

/// Supported sub-mm / FIR polarimetric observatory bands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum PolarimetricBand {
    Planck353,
    AlmaBand7,
    AlmaBand6,
    SofiaHawc,
    JcmtPol2,
}

impl PolarimetricBand {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' ', '/'], "_")
            .as_str()
        {
            "planck" | "planck_353" | "planck353" | "353ghz" | "850um_planck" => {
                Some(Self::Planck353)
            }
            "alma_band7" | "alma_b7" | "band7" | "b7" | "870um" | "alma_870" => {
                Some(Self::AlmaBand7)
            }
            "alma_band6" | "alma_b6" | "band6" | "b6" | "1.3mm" | "1300um" | "alma_1300" => {
                Some(Self::AlmaBand6)
            }
            "sofia" | "sofia_hawc" | "hawc" | "hawc+" | "hawc_214" | "214um" => {
                Some(Self::SofiaHawc)
            }
            "jcmt" | "jcmt_pol2" | "pol2" | "pol_2" | "scuba2" | "bistro" => Some(Self::JcmtPol2),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Planck353 => "planck_353",
            Self::AlmaBand7 => "alma_band7",
            Self::AlmaBand6 => "alma_band6",
            Self::SofiaHawc => "sofia_hawc",
            Self::JcmtPol2 => "jcmt_pol2",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Planck353 => "Planck HFI 353 GHz (850 um)",
            Self::AlmaBand7 => "ALMA Band 7 (870 um / 345 GHz)",
            Self::AlmaBand6 => "ALMA Band 6 (1.3 mm / 230 GHz)",
            Self::SofiaHawc => "SOFIA HAWC+ Band E (214 um)",
            Self::JcmtPol2 => "JCMT POL-2 (850 um / 353 GHz)",
        }
    }

    pub const fn freq_ghz(self) -> f64 {
        match self {
            Self::Planck353 => 353.0,
            Self::AlmaBand7 => 345.0,
            Self::AlmaBand6 => 230.0,
            Self::SofiaHawc => 1401.0,
            Self::JcmtPol2 => 353.0,
        }
    }

    pub const fn wavelength_um(self) -> f64 {
        match self {
            Self::Planck353 => 850.0,
            Self::AlmaBand7 => 870.0,
            Self::AlmaBand6 => 1300.0,
            Self::SofiaHawc => 214.0,
            Self::JcmtPol2 => 850.0,
        }
    }

    pub const fn beam_arcsec(self) -> f64 {
        match self {
            Self::Planck353 => 288.0,
            Self::AlmaBand7 => 0.8,
            Self::AlmaBand6 => 1.1,
            Self::SofiaHawc => 18.2,
            Self::JcmtPol2 => 14.1,
        }
    }

    pub const fn all() -> [Self; 5] {
        [
            Self::Planck353,
            Self::AlmaBand7,
            Self::AlmaBand6,
            Self::SofiaHawc,
            Self::JcmtPol2,
        ]
    }
}

/// Calibrated astrophysical presets + active loaded simulation snapshot.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum DustPolPreset {
    OrionAAlma,
    Planck353Cloud,
    Fire2SpiralHawc,
    StarforgeCorePol2,
    ActiveSnapshot,
}

impl DustPolPreset {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "orion" | "orion_a" | "orion_a_alma" | "orion_alma" | "alma_filament" => {
                Some(Self::OrionAAlma)
            }
            "planck" | "planck_353" | "planck_353_cloud" | "molecular_cloud" | "taurus" => {
                Some(Self::Planck353Cloud)
            }
            "fire2" | "fire2_spiral" | "fire2_spiral_hawc" | "spiral_arm" | "hawc" => {
                Some(Self::Fire2SpiralHawc)
            }
            "starforge" | "starforge_core" | "starforge_core_pol2" | "dense_core" | "pol2" => {
                Some(Self::StarforgeCorePol2)
            }
            "active" | "active_snapshot" | "snapshot" => Some(Self::ActiveSnapshot),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::OrionAAlma => "orion_a_alma",
            Self::Planck353Cloud => "planck_353_cloud",
            Self::Fire2SpiralHawc => "fire2_spiral_hawc",
            Self::StarforgeCorePol2 => "starforge_core_pol2",
            Self::ActiveSnapshot => "active_snapshot",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::OrionAAlma => "Model: Orion A Filament / ALMA Band 7",
            Self::Planck353Cloud => "Model: Planck 353 GHz Molecular Cloud",
            Self::Fire2SpiralHawc => "Model: FIRE-2 Magnetized Spiral Arm / HAWC+",
            Self::StarforgeCorePol2 => "Model: STARFORGE Dense Core / POL-2",
            Self::ActiveSnapshot => "Active Loaded Simulation Snapshot",
        }
    }

    pub const fn default_band(self) -> PolarimetricBand {
        match self {
            Self::OrionAAlma => PolarimetricBand::AlmaBand7,
            Self::Planck353Cloud => PolarimetricBand::Planck353,
            Self::Fire2SpiralHawc => PolarimetricBand::SofiaHawc,
            Self::StarforgeCorePol2 => PolarimetricBand::JcmtPol2,
            Self::ActiveSnapshot => PolarimetricBand::Planck353,
        }
    }

    pub fn spec(self) -> DustPolPresetSpec {
        match self {
            Self::OrionAAlma => DustPolPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                default_band: self.default_band().id().to_string(),
                box_size_pc: 1.8,
                peak_nh_cm3: 6.5e4,
                b0_ug: 180.0,
                t_dust_k: 22.0,
                sigma_v_kms: 1.15,
                alfven_mach: 0.82,
                p0_intrinsic: 0.15,
                alpha_rat: 0.52,
                n_rat_log10_cm2: 21.8,
                inclination_deg: 72.0,
                citation: "Pattle et al. (2017); Chuss et al. (2019); Soler (2019)".to_string(),
            },
            Self::Planck353Cloud => DustPolPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                default_band: self.default_band().id().to_string(),
                box_size_pc: 10.0,
                peak_nh_cm3: 3.2e3,
                b0_ug: 28.0,
                t_dust_k: 16.5,
                sigma_v_kms: 0.72,
                alfven_mach: 0.68,
                p0_intrinsic: 0.16,
                alpha_rat: 0.48,
                n_rat_log10_cm2: 21.6,
                inclination_deg: 76.0,
                citation: "Planck Collaboration Int. XXXV (2016); Soler et al. (2013)".to_string(),
            },
            Self::Fire2SpiralHawc => DustPolPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                default_band: self.default_band().id().to_string(),
                box_size_pc: 1800.0,
                peak_nh_cm3: 140.0,
                b0_ug: 14.5,
                t_dust_k: 25.0,
                sigma_v_kms: 7.2,
                alfven_mach: 1.12,
                p0_intrinsic: 0.13,
                alpha_rat: 0.42,
                n_rat_log10_cm2: 21.5,
                inclination_deg: 78.0,
                citation: "Borlaff et al. (2021) SALSA/HAWC+; Hopkins et al. (2018) FIRE-2"
                    .to_string(),
            },
            Self::StarforgeCorePol2 => DustPolPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                default_band: self.default_band().id().to_string(),
                box_size_pc: 0.75,
                peak_nh_cm3: 2.8e5,
                b0_ug: 360.0,
                t_dust_k: 14.0,
                sigma_v_kms: 0.62,
                alfven_mach: 0.58,
                p0_intrinsic: 0.14,
                alpha_rat: 0.62,
                n_rat_log10_cm2: 22.1,
                inclination_deg: 68.0,
                citation: "Grudic et al. (2021) STARFORGE; Ward-Thompson et al. (2017) BISTRO"
                    .to_string(),
            },
            Self::ActiveSnapshot => DustPolPresetSpec {
                id: self.id().to_string(),
                label: self.label().to_string(),
                default_band: self.default_band().id().to_string(),
                box_size_pc: 10.0,
                peak_nh_cm3: 5.0e3,
                b0_ug: 32.0,
                t_dust_k: 18.0,
                sigma_v_kms: 1.5,
                alfven_mach: 0.85,
                p0_intrinsic: 0.15,
                alpha_rat: 0.50,
                n_rat_log10_cm2: 21.7,
                inclination_deg: 74.0,
                citation: "Active Loaded HaloSight MHD/Gas Snapshot".to_string(),
            },
        }
    }

    pub const fn all() -> [Self; 5] {
        [
            Self::OrionAAlma,
            Self::Planck353Cloud,
            Self::Fire2SpiralHawc,
            Self::StarforgeCorePol2,
            Self::ActiveSnapshot,
        ]
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustPolPresetSpec {
    pub id: String,
    pub label: String,
    pub default_band: String,
    pub box_size_pc: f64,
    pub peak_nh_cm3: f64,
    pub b0_ug: f64,
    pub t_dust_k: f64,
    pub sigma_v_kms: f64,
    pub alfven_mach: f64,
    pub p0_intrinsic: f64,
    pub alpha_rat: f64,
    pub n_rat_log10_cm2: f64,
    pub inclination_deg: f64,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BandSpecInfo {
    pub id: String,
    pub label: String,
    pub freq_ghz: f64,
    pub wavelength_um: f64,
    pub beam_arcsec: f64,
}

// ---------------------------------------------------------------------------
// Request / Result Structs
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustPolRequest {
    pub preset: DustPolPreset,
    pub band: PolarimetricBand,
    pub axis: SliceAxis,
    /// Map resolution $N \times N$ (clamped to $32\dots 160$, default 96).
    pub map_size: usize,
    /// Intrinsic maximum grain-alignment polarization fraction $p_0 \in [0.02, 0.30]$.
    pub p0_intrinsic: f64,
    /// RAT depolarization power-law slope $\alpha_p \in [0.0, 1.2]$ in $p(N_H) \propto N_H^{-\alpha_p}$.
    pub alpha_rat: f64,
    /// Dust temperature $T_d$ [K] (clamped to $8\dots 80$ K).
    pub t_dust_k: f64,
    /// 1D non-thermal turbulent velocity dispersion $\sigma_v$ [km s^-1].
    pub sigma_v_kms: f64,
    /// Effective Alfvén Mach number controlling magnetic field tangling ($M_A \in [0.15, 3.0]$).
    pub alfven_mach: f64,
    /// Mean magnetic field inclination angle relative to LOS $\gamma_{\rm tilt} \in [10^\circ, 90^\circ]$.
    pub inclination_deg: f64,
    /// Number of LOS integration steps per pixel (clamped to $16\dots 64$, default 32).
    pub los_steps: usize,
}

impl Default for DustPolRequest {
    fn default() -> Self {
        Self::from_preset(DustPolPreset::OrionAAlma)
    }
}

impl DustPolRequest {
    pub fn from_preset(preset: DustPolPreset) -> Self {
        let spec = preset.spec();
        Self {
            preset,
            band: preset.default_band(),
            axis: SliceAxis::Z,
            map_size: 96,
            p0_intrinsic: spec.p0_intrinsic,
            alpha_rat: spec.alpha_rat,
            t_dust_k: spec.t_dust_k,
            sigma_v_kms: spec.sigma_v_kms,
            alfven_mach: spec.alfven_mach,
            inclination_deg: spec.inclination_deg,
            los_steps: 32,
        }
    }

    pub fn sanitized(&self) -> Self {
        let map_size = self.map_size.clamp(32, 160);
        let los_steps = self.los_steps.clamp(16, 64);
        Self {
            preset: self.preset,
            band: self.band,
            axis: self.axis,
            map_size,
            p0_intrinsic: clamp_finite(self.p0_intrinsic, 0.02, 0.30, 0.15),
            alpha_rat: clamp_finite(self.alpha_rat, 0.0, 1.2, 0.50),
            t_dust_k: clamp_finite(self.t_dust_k, 8.0, 80.0, 20.0),
            sigma_v_kms: clamp_finite(self.sigma_v_kms, 0.15, 25.0, 1.15),
            alfven_mach: clamp_finite(self.alfven_mach, 0.15, 3.0, 0.80),
            inclination_deg: clamp_finite(self.inclination_deg, 10.0, 90.0, 74.0),
            los_steps,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustPolSynthResult {
    pub preset_id: String,
    pub preset_label: String,
    pub band_id: String,
    pub band_label: String,
    pub freq_ghz: f64,
    pub wavelength_um: f64,
    pub beam_arcsec: f64,
    pub axis: String,
    pub axis_label: String,
    pub source_note: String,
    pub used_true_bfield: bool,
    pub map_size: usize,
    pub box_size_pc: f64,
    pub pixel_pc: f64,
    pub p0_intrinsic: f64,
    pub alpha_rat: f64,
    pub t_dust_k: f64,
    pub sigma_v_kms: f64,
    pub alfven_mach: f64,
    pub inclination_deg: f64,
    /// Reference column density $N_{\rm RAT}$ [$\mathrm{cm}^{-2}$] used for RAT depolarization.
    pub n_rat_cm2: f64,
    /// Flattened $N \times N$ maps (row-major: `iy * map_size + ix`).
    pub stokes_i_mjy_sr: Vec<f64>,
    pub stokes_q_mjy_sr: Vec<f64>,
    pub stokes_u_mjy_sr: Vec<f64>,
    pub pol_frac: Vec<f64>,
    /// E-vector polarization angle $\chi = \frac{1}{2}\mathrm{atan2}(U, Q)$ [deg in $[-90, 90)$].
    pub chi_deg: Vec<f64>,
    /// Plane-of-sky magnetic field angle $\theta_B = \chi + 90^\circ$ [deg in $[-90, 90)$].
    pub theta_b_deg: Vec<f64>,
    /// Hydrogen column density $\log_{10}(N_H / \mathrm{cm}^{-2})$.
    pub log10_nh_cm2: Vec<f64>,
    /// Density-weighted mean LOS magnetic field $B_{\rm LOS}$ [$\mu\mathrm{G}$] (Zeeman observable).
    pub b_los_ug: Vec<f64>,
    /// Density-weighted true 3D magnetic field magnitude $|\mathbf{B}|$ [$\mu\mathrm{G}$].
    pub b_true_3d_ug: Vec<f64>,
    /// Density-weighted true plane-of-sky magnetic field $|\mathbf{B}_{\rm POS}|$ [$\mu\mathrm{G}$].
    pub b_true_pos_ug: Vec<f64>,
    /// Density-weighted mean volume density $n_H$ [$\mathrm{cm}^{-3}$] along each sightline.
    pub mean_nh_cm3: Vec<f64>,
    /// Cabral & Leedom Fast-LIC drapery texture aligned with $\mathbf{B}_{\rm POS}$ in $[0, 1]$.
    pub lic_drapery: Vec<f64>,
    /// Summary metrics.
    pub i_max_mjy_sr: f64,
    pub i_min_pos_mjy_sr: f64,
    pub q_abs_max_mjy_sr: f64,
    pub u_abs_max_mjy_sr: f64,
    pub pol_frac_median_pct: f64,
    pub pol_frac_max_pct: f64,
    pub log10_nh_min: f64,
    pub log10_nh_max: f64,
    pub b_los_abs_max_ug: f64,
    pub b_true_median_ug: f64,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HroColumnBin {
    pub log10_nh_center: f64,
    pub log10_nh_lo: f64,
    pub log10_nh_hi: f64,
    pub xi: f64,
    pub xi_err: f64,
    pub frac_parallel: f64,
    pub frac_perpendicular: f64,
    pub pixel_count: usize,
    pub pol_frac_median_pct: f64,
    pub pol_frac_p16_pct: f64,
    pub pol_frac_p84_pct: f64,
    pub rat_model_pct: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HroAngleHistBin {
    pub phi_center_deg: f64,
    pub low_nh_pdf: f64,
    pub high_nh_pdf: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DcfDensityShell {
    pub label: String,
    pub log10_nh_cm3: f64,
    pub log10_nh_col_cm2: f64,
    pub pixel_count: usize,
    pub delta_phi_deg: f64,
    pub sigma_v_kms: f64,
    pub b_dcf_ug: f64,
    pub b_st21_ug: f64,
    pub b_true_pos_ug: f64,
    pub b_true_3d_ug: f64,
    pub dcf_to_true_ratio: f64,
    pub st21_to_true_ratio: f64,
    pub alfven_mach_est: f64,
    pub mass_to_flux_crit: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZeemanSightlinePoint {
    pub log10_nh_cm3: f64,
    pub b_los_abs_ug: f64,
    pub b_los_signed_ug: f64,
    pub b_true_3d_ug: f64,
    pub crutcher_bmax_ug: f64,
    pub regime: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HroDcfAnalysisResult {
    pub preset_id: String,
    pub preset_label: String,
    pub band_id: String,
    pub band_label: String,
    pub hro_bins: Vec<HroColumnBin>,
    pub angle_hist: Vec<HroAngleHistBin>,
    pub xi_global: f64,
    pub xi_low_nh: f64,
    pub xi_high_nh: f64,
    pub transition_log10_nh: f64,
    pub fitted_alpha_rat: f64,
    /// Global DCF / ST21 vs True B summary.
    pub global_delta_phi_deg: f64,
    pub global_log10_nh_cm3: f64,
    pub global_b_dcf_ug: f64,
    pub global_b_st21_ug: f64,
    pub global_b_true_pos_ug: f64,
    pub global_b_true_3d_ug: f64,
    pub global_dcf_ratio: f64,
    pub global_st21_ratio: f64,
    pub global_alfven_mach: f64,
    pub global_mass_to_flux_crit: f64,
    pub dcf_shells: Vec<DcfDensityShell>,
    pub zeeman_points: Vec<ZeemanSightlinePoint>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CrutcherCurvePoint {
    pub log10_nh_cm3: f64,
    pub b_max_ug: f64,
    pub b_median_ug: f64,
    pub b_crit_flux_ug: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ZeemanObsPoint {
    pub name: String,
    pub tracer: String,
    pub log10_nh_cm3: f64,
    pub b_los_ug: f64,
    pub b_los_err_ug: f64,
    pub upper_limit: bool,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PolarimetricObsBenchmark {
    pub object: String,
    pub observatory: String,
    pub band: String,
    pub log10_nh_cm2: f64,
    pub pol_frac_pct: f64,
    pub b_pos_ug: f64,
    pub xi_hro: f64,
    pub citation: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustPolBibtexRef {
    pub key: String,
    pub authors: String,
    pub year: u16,
    pub title: String,
    pub journal: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DustPolBenchmarksBundle {
    pub presets: Vec<DustPolPresetSpec>,
    pub bands: Vec<BandSpecInfo>,
    pub crutcher_envelope: Vec<CrutcherCurvePoint>,
    pub zeeman_observations: Vec<ZeemanObsPoint>,
    pub polarimetric_benchmarks: Vec<PolarimetricObsBenchmark>,
    pub bibtex_refs: Vec<DustPolBibtexRef>,
}

// ---------------------------------------------------------------------------
// Exact Core Astrophysics Formulas
// ---------------------------------------------------------------------------

#[inline]
fn clamp_finite(v: f64, lo: f64, hi: f64, fallback: f64) -> f64 {
    if v.is_finite() {
        v.clamp(lo, hi)
    } else {
        fallback
    }
}

/// Exact Planck blackbody spectral radiance $B_\nu(T)$ in $\mathrm{erg\,s^{-1}\,cm^{-2}\,Hz^{-1}\,sr^{-1}}$.
#[inline]
pub fn planck_b_nu_cgs(nu_hz: f64, temp_k: f64) -> f64 {
    if !nu_hz.is_finite() || !temp_k.is_finite() {
        return 0.0;
    }
    let nu = nu_hz.max(1.0e6);
    let t = temp_k.max(2.725);
    let x = (H_PLANCK_CGS * nu) / (K_B_CGS * t);
    if !x.is_finite() || x > 500.0 {
        return 0.0;
    }
    if x < 1.0e-5 {
        // Cancellation-free Rayleigh-Jeans limit: avoids 0/0 when x -> 0 and nu^3 overflow.
        let rj = (2.0 * K_B_CGS * t / (C_CGS * C_CGS)) * (nu * nu) / (1.0 + 0.5 * x);
        return if rj.is_finite() && rj > 0.0 { rj } else { 0.0 };
    }
    let denom = x.exp_m1();
    if !denom.is_finite() || denom <= 0.0 {
        return 0.0;
    }
    let b = (2.0 * H_PLANCK_CGS / (C_CGS * C_CGS)) * (nu * nu * nu) / denom;
    if b.is_finite() && b > 0.0 { b } else { 0.0 }
}

/// Modified blackbody dust opacity $\kappa_\nu = \kappa_{353}(\nu / 353\,\mathrm{GHz})^{\beta_d}$
/// in $\mathrm{cm^2\,g^{-1}}$ (per gram of total gas, gas-to-dust ratio 100).
#[inline]
pub fn dust_opacity_cgs(nu_hz: f64) -> f64 {
    if !nu_hz.is_finite() {
        return 0.0;
    }
    let k = KAPPA_353_CGS * (nu_hz.max(1.0e9) / NU_353_HZ).powf(DUST_BETA_EMISSIVITY);
    if k.is_finite() { k } else { 0.0 }
}

/// Smooth radiative-torque (RAT) grain-alignment efficiency $p_{\rm eff}(N_H) \in (0, p_0]$.
/// Asymptotically $p_{\rm eff}(N_H) \to p_0 (N_H / N_{\rm RAT})^{-\alpha_p}$ for $N_H \gg N_{\rm RAT}$,
/// and $p_{\rm eff} \equiv p_0$ when $\alpha_p = 0$.
#[inline]
pub fn rat_alignment_efficiency(p0: f64, nh_col_cm2: f64, n_rat_cm2: f64, alpha_p: f64) -> f64 {
    let p0_c = if p0.is_finite() {
        p0.clamp(0.0, 1.0)
    } else {
        0.0
    };
    if !alpha_p.is_finite() || alpha_p <= 1.0e-12 {
        return p0_c;
    }
    let nh = if nh_col_cm2.is_finite() {
        nh_col_cm2.max(1.0)
    } else {
        1.0
    };
    let n_rat = if n_rat_cm2.is_finite() {
        n_rat_cm2.max(1.0)
    } else {
        1.0
    };
    let ratio = (nh / n_rat).max(0.0);
    let factor = (1.0 + ratio * ratio).powf(-0.5 * alpha_p);
    if !factor.is_finite() {
        return 0.0;
    }
    (p0_c * factor).clamp(0.0, p0_c)
}

/// Crutcher et al. (2010, 2012) Zeeman upper-envelope magnetic field strength $B_{\max}(n_H)$ [$\mu\mathrm{G}$]:
/// $B_{\max}(n_H) = B_0$ for $n_H \le n_0 = 300\,\mathrm{cm}^{-3}$,
/// $B_{\max}(n_H) = B_0 (n_H / n_0)^{0.65}$ for $n_H > n_0$.
#[inline]
pub fn crutcher12_b_max_ug(nh_cm3: f64) -> f64 {
    let n = nh_cm3.max(1.0e-4);
    if n <= CRUTCHER12_N0_CM3 {
        CRUTCHER12_B0_UG
    } else {
        CRUTCHER12_B0_UG * (n / CRUTCHER12_N0_CM3).powf(CRUTCHER12_ALPHA)
    }
}

/// Classical Davis–Chandrasekhar–Fermi (DCF) POS magnetic field estimate [$\mu\mathrm{G}$]:
/// $B_{\rm DCF} = Q_{\rm DCF} \sqrt{4\pi\rho}\,\sigma_v / \delta\phi$ with $Q_{\rm DCF} = 0.5$.
#[inline]
pub fn dcf_field_ug(nh_cm3: f64, sigma_v_kms: f64, delta_phi_rad: f64, q_factor: f64) -> f64 {
    if !nh_cm3.is_finite()
        || !sigma_v_kms.is_finite()
        || !delta_phi_rad.is_finite()
        || !q_factor.is_finite()
        || q_factor <= 0.0
    {
        return 0.0;
    }
    let rho = MU_H * M_P_G * nh_cm3.max(1.0e-6);
    let sigma_cms = sigma_v_kms.max(0.01) * KM_TO_CM;
    let dphi = delta_phi_rad.max(1.0e-4);
    let b = q_factor * (4.0 * PI * rho).sqrt() * (sigma_cms / dphi) * GAUSS_TO_UG;
    if b.is_finite() { b } else { 0.0 }
}

/// Compressible Skalidis & Tassis (2021, A&A 647, A186) magnetic field estimate [$\mu\mathrm{G}$]:
/// $B_{\rm ST21} = \sqrt{2\pi\rho}\,\sigma_v / \sqrt{\delta\phi}$.
#[inline]
pub fn st21_field_ug(nh_cm3: f64, sigma_v_kms: f64, delta_phi_rad: f64) -> f64 {
    if !nh_cm3.is_finite() || !sigma_v_kms.is_finite() || !delta_phi_rad.is_finite() {
        return 0.0;
    }
    let rho = MU_H * M_P_G * nh_cm3.max(1.0e-6);
    let sigma_cms = sigma_v_kms.max(0.01) * KM_TO_CM;
    let dphi = delta_phi_rad.max(1.0e-4);
    let b = (2.0 * PI * rho).sqrt() * (sigma_cms / dphi.sqrt()) * GAUSS_TO_UG;
    if b.is_finite() { b } else { 0.0 }
}

/// Single-voxel input sample along a line of sight.
#[derive(Debug, Clone, Copy)]
pub struct LosDustSample {
    pub nh_cm3: f64,
    pub td_k: f64,
    pub bu_ug: f64,
    pub bv_ug: f64,
    pub blos_ug: f64,
    pub dl_cm: f64,
}

/// Exact Stokes $(I, Q, U)$ and derived polarization quantities for one line of sight.
#[derive(Debug, Clone, Copy)]
pub struct LosStokesOutput {
    pub stokes_i_mjy_sr: f64,
    pub stokes_q_mjy_sr: f64,
    pub stokes_u_mjy_sr: f64,
    pub pol_frac: f64,
    /// E-vector polarization position angle $\chi = \frac{1}{2}\mathrm{atan2}(U, Q)$ [rad in $[-\pi/2, \pi/2)$].
    pub chi_rad: f64,
    /// Plane-of-sky magnetic field orientation $\theta_B = \chi + \pi/2$ [rad wrapped to $[-\pi/2, \pi/2)$].
    pub theta_b_rad: f64,
    pub nh_col_cm2: f64,
    pub b_los_ug: f64,
    pub b_true_3d_ug: f64,
    pub b_true_pos_ug: f64,
    pub mean_nh_cm3: f64,
}

/// Wrap an axial ($\pi$-periodic) orientation angle to $[-\pi/2, \pi/2)$.
#[inline]
pub fn wrap_axial_rad(angle: f64) -> f64 {
    let mut a = (angle + FRAC_PI_2).rem_euclid(PI) - FRAC_PI_2;
    if a >= FRAC_PI_2 - 1.0e-15 {
        a -= PI;
    }
    a
}

/// Precomputed frequency-dependent opacity and Planck radiation constants for a single observing band.
#[derive(Debug, Clone, Copy)]
struct PlanckNuContext {
    kappa: f64,
    prefactor_2hnu3_c2: f64,
    hnu_over_kb: f64,
}

impl PlanckNuContext {
    #[inline]
    fn new(nu_hz: f64) -> Self {
        let nu = nu_hz.max(1.0e6);
        Self {
            kappa: dust_opacity_cgs(nu_hz),
            prefactor_2hnu3_c2: 2.0 * H_PLANCK_CGS * nu * nu * nu / (C_CGS * C_CGS),
            hnu_over_kb: (H_PLANCK_CGS * nu) / K_B_CGS,
        }
    }

    #[inline]
    fn b_nu(&self, temp_k: f64) -> f64 {
        if !temp_k.is_finite() || !self.prefactor_2hnu3_c2.is_finite() {
            return 0.0;
        }
        let t = temp_k.max(2.725);
        let x = self.hnu_over_kb / t;
        if !x.is_finite() || x > 500.0 {
            return 0.0;
        }
        if x < 1.0e-5 {
            let denom = x * (1.0 + 0.5 * x);
            if !denom.is_finite() || denom <= 0.0 {
                return 0.0;
            }
            let b = self.prefactor_2hnu3_c2 / denom;
            return if b.is_finite() && b > 0.0 { b } else { 0.0 };
        }
        let denom = x.exp_m1();
        if !denom.is_finite() || denom <= 0.0 {
            return 0.0;
        }
        let b = self.prefactor_2hnu3_c2 / denom;
        if b.is_finite() && b > 0.0 { b } else { 0.0 }
    }
}

/// Exact line-of-sight integration of thermal dust Stokes $(I, Q, U)$:
/// - $I = \int \kappa_\nu (1.4 m_p n_H) B_\nu(T_d)\,dl$
/// - $Q = \int p_{\rm eff} \kappa_\nu (1.4 m_p n_H) B_\nu(T_d) \cos(2\psi)\sin^2\gamma\,dl$
/// - $U = \int p_{\rm eff} \kappa_\nu (1.4 m_p n_H) B_\nu(T_d) \sin(2\psi)\sin^2\gamma\,dl$
///
/// Here $\psi = \theta_B - \pi/2$ is the E-vector polarization angle (so $\theta_B = \chi + \pi/2$)
/// and $\sin^2\gamma = (B_u^2 + B_v^2) / (B_u^2 + B_v^2 + B_{\rm LOS}^2)$.
pub fn integrate_stokes_los(
    samples: &[LosDustSample],
    nu_hz: f64,
    p0: f64,
    alpha_rat: f64,
    n_rat_cm2: f64,
) -> LosStokesOutput {
    let ctx = PlanckNuContext::new(nu_hz);
    integrate_stokes_los_with_ctx(samples, &ctx, p0, alpha_rat, n_rat_cm2)
}

fn integrate_stokes_los_with_ctx(
    samples: &[LosDustSample],
    ctx: &PlanckNuContext,
    p0: f64,
    alpha_rat: f64,
    n_rat_cm2: f64,
) -> LosStokesOutput {
    let kappa_mu_mp = ctx.kappa * (MU_H * M_P_G);
    let mut nh_col = 0.0_f64;
    let mut total_l = 0.0_f64;
    for s in samples {
        let dl = s.dl_cm.max(0.0);
        nh_col += s.nh_cm3.max(0.0) * dl;
        total_l += dl;
    }

    let p_eff = rat_alignment_efficiency(p0, nh_col, n_rat_cm2, alpha_rat);

    let mut stokes_i = 0.0_f64;
    let mut stokes_q_raw = 0.0_f64;
    let mut stokes_u_raw = 0.0_f64;
    let mut weight_sum = 0.0_f64;
    let mut blos_w = 0.0_f64;
    let mut b3d_w = 0.0_f64;
    let mut bpos_w = 0.0_f64;
    let mut nh_w = 0.0_f64;

    for s in samples {
        let dl = s.dl_cm.max(0.0);
        let nh = s.nh_cm3.max(0.0);
        if dl <= 0.0 || nh <= 0.0 {
            continue;
        }
        let b_nu = ctx.b_nu(s.td_k);
        let w = nh * dl;
        let d_i = kappa_mu_mp * w * b_nu;

        let bu2 = s.bu_ug * s.bu_ug;
        let bv2 = s.bv_ug * s.bv_ug;
        let b_pos_sq = bu2 + bv2;
        let b_tot_sq = b_pos_sq + s.blos_ug * s.blos_ug;

        stokes_i += d_i;
        // Exact algebraic cancellation:
        // cos(2*psi) * sin^2(gamma) = -(bu^2 - bv^2) / b_pos_sq * (b_pos_sq / b_tot_sq) = -(bu^2 - bv^2) / b_tot_sq
        // sin(2*psi) * sin^2(gamma) = -(2*bu*bv)     / b_pos_sq * (b_pos_sq / b_tot_sq) = -(2*bu*bv)     / b_tot_sq
        if b_tot_sq > 1.0e-30 && b_pos_sq > 1.0e-30 {
            let scale = d_i / b_tot_sq;
            stokes_q_raw += scale * (bv2 - bu2);
            stokes_u_raw += scale * (-2.0 * s.bu_ug * s.bv_ug);
        }

        weight_sum += w;
        blos_w += w * s.blos_ug;
        b3d_w += w * b_tot_sq.sqrt();
        bpos_w += w * b_pos_sq.sqrt();
        nh_w += w * nh;
    }

    let stokes_q = p_eff * stokes_q_raw;
    let stokes_u = p_eff * stokes_u_raw;

    let i_mjy = (stokes_i * CGS_TO_MJY_SR).max(0.0);
    let q_mjy = stokes_q * CGS_TO_MJY_SR;
    let u_mjy = stokes_u * CGS_TO_MJY_SR;

    let pol_frac = if stokes_i > 1.0e-60 {
        ((stokes_q * stokes_q + stokes_u * stokes_u).sqrt() / stokes_i).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let chi_rad = wrap_axial_rad(0.5 * stokes_u.atan2(stokes_q));
    let theta_b_rad = wrap_axial_rad(chi_rad + FRAC_PI_2);

    let (b_los, b_3d, b_pos, mean_nh) = if weight_sum > 0.0 {
        let inv_w = 1.0 / weight_sum;
        (blos_w * inv_w, b3d_w * inv_w, bpos_w * inv_w, nh_w * inv_w)
    } else {
        (0.0, 0.0, 0.0, if total_l > 0.0 { nh_col / total_l } else { 0.0 })
    };

    LosStokesOutput {
        stokes_i_mjy_sr: i_mjy,
        stokes_q_mjy_sr: q_mjy,
        stokes_u_mjy_sr: u_mjy,
        pol_frac,
        chi_rad,
        theta_b_rad,
        nh_col_cm2: nh_col.max(0.0),
        b_los_ug: b_los,
        b_true_3d_ug: b_3d,
        b_true_pos_ug: b_pos,
        mean_nh_cm3: mean_nh.max(0.0),
    }
}

// ---------------------------------------------------------------------------
// Deterministic Synthetic 3D Magnetized Cloud & Snapshot Projection Models
// ---------------------------------------------------------------------------

#[inline]
const fn hash_u64(mut x: u64) -> u64 {
    x = x.wrapping_add(0x9E37_79B9_7F4A_7C15);
    let mut z = x;
    z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
    z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
    z ^ (z >> 31)
}

#[inline]
const fn hash_unit_f64(seed: u64) -> f64 {
    ((hash_u64(seed) >> 11) as f64) * (1.0 / ((1u64 << 53) as f64))
}

const TURB_MODES: [(f64, f64, f64, f64); 8] = [
    (1.0, 0.4, 0.7, 1.00),
    (-0.8, 1.3, 0.5, 0.84),
    (1.6, -1.1, 0.9, 0.68),
    (-1.4, -1.5, 1.3, 0.58),
    (2.3, 1.7, -1.2, 0.46),
    (-2.1, 2.4, 1.8, 0.40),
    (3.1, -2.2, 2.5, 0.32),
    (-2.8, -3.1, -2.4, 0.27),
];

/// Precompute the 8x3 turbulent wave mode phase offsets once per preset seed.
const fn precompute_turb_phases(seed_offset: u64) -> [[f64; 3]; 8] {
    let mut phases = [[0.0_f64; 3]; 8];
    let mut idx = 0usize;
    while idx < 8 {
        let base = seed_offset + (idx as u64) * 31;
        phases[idx] = [
            hash_unit_f64(base + 1) * TAU,
            hash_unit_f64(base + 7) * TAU,
            hash_unit_f64(base + 13) * TAU,
        ];
        idx += 1;
    }
    phases
}

const TURB_PHASES_5699: [[f64; 3]; 8] = precompute_turb_phases(5699);
#[cfg(test)]
const TURB_PHASES_5677: [[f64; 3]; 8] = precompute_turb_phases(5677);

/// Deterministic 3D sum-of-waves solenoidal+compressible turbulent perturbation using precomputed phases.
#[inline]
fn turbulent_field_3d_with_phases(x: f64, y: f64, z: f64, phases: &[[f64; 3]; 8]) -> [f64; 3] {
    let mut out = [0.0_f64; 3];
    for (idx, &(kx, ky, kz, amp)) in TURB_MODES.iter().enumerate() {
        let [p0, p1, p2] = phases[idx];
        let phase = PI * (kx * x + ky * y + kz * z);
        out[0] += amp * (phase + p0).sin();
        out[1] += amp * (phase + p1).cos();
        out[2] += amp * (phase + p2).sin();
    }
    let norm = 0.38;
    [out[0] * norm, out[1] * norm, out[2] * norm]
}

/// Deterministic 3D sum-of-waves solenoidal+compressible turbulent perturbation.
#[cfg(test)]
fn turbulent_field_3d(x: f64, y: f64, z: f64, seed_offset: u64) -> [f64; 3] {
    let phases = precompute_turb_phases(seed_offset);
    turbulent_field_3d_with_phases(x, y, z, &phases)
}

/// Precomputed preset parameters, inclination trig, and turbulent phase offsets hoisted outside
/// the per-voxel loop in `synthesize_dust_polarization`.
struct PresetContext {
    preset: DustPolPreset,
    spec: DustPolPresetSpec,
    sin_inc: f64,
    cos_inc: f64,
    t_dust_k: f64,
    alfven_mach: f64,
    turb_phases: [[f64; 3]; 8],
}

impl PresetContext {
    fn new(preset: DustPolPreset, req: &DustPolRequest) -> Self {
        let effective = if matches!(preset, DustPolPreset::ActiveSnapshot) {
            DustPolPreset::Planck353Cloud
        } else {
            preset
        };
        let seed = match effective {
            DustPolPreset::OrionAAlma => 5601,
            DustPolPreset::Planck353Cloud => 5602,
            DustPolPreset::Fire2SpiralHawc => 5603,
            DustPolPreset::StarforgeCorePol2 => 5604,
            DustPolPreset::ActiveSnapshot => 5605,
        };
        let inc = req.inclination_deg.to_radians();
        let (sin_inc, cos_inc) = inc.sin_cos();
        Self {
            preset: effective,
            spec: effective.spec(),
            sin_inc,
            cos_inc,
            t_dust_k: req.t_dust_k,
            alfven_mach: req.alfven_mach,
            turb_phases: precompute_turb_phases(seed),
        }
    }
}

/// Evaluate one 3D magnetized ISM/GMC preset voxel at normalized coords `(nx, ny, nz) in [-1, 1]^3`.
#[inline]
fn sample_preset_voxel_with_ctx(
    ctx: &PresetContext,
    nx: f64,
    ny: f64,
    nz: f64,
) -> (f64, f64, [f64; 3]) {
    let spec = &ctx.spec;
    let turb = turbulent_field_3d_with_phases(nx, ny, nz, &ctx.turb_phases);
    let sin_inc = ctx.sin_inc;
    let cos_inc = ctx.cos_inc;
    let t_dust_k = ctx.t_dust_k;
    let alfven_mach = ctx.alfven_mach;

    // Base geometry:
    // - Dense self-gravitating main filament running along Y (slightly curved in X) =>
    //   grad(N_H) points predominantly along X, while mean magnetic field B_0 points along X
    //   (perpendicular to the dense filament, yielding xi < 0 at high N_H!).
    // - Diffuse low-N_H outskirts contain magnetized striations aligned parallel to B_0
    //   (along X, so grad(N_H) points along Y => perpendicular to B_0 => xi > 0 at low N_H!).
    let (nh_cm3, td_k, b_vec) = match ctx.preset {
        DustPolPreset::OrionAAlma => {
            let spine_x = 0.12 * (2.2 * ny).sin() - 0.04 * ny;
            let dx = nx - spine_x;
            let r_fil2 = dx * dx + nz * nz;
            // Confined supercritical dense filament ridge + 2 embedded hubs
            let fil = spec.peak_nh_cm3
                * (1.0 + r_fil2 / (0.095 * 0.095)).powf(-1.25)
                * (-dx * dx / 0.065).exp();
            let hub1 = 0.85
                * spec.peak_nh_cm3
                * (-((nx - 0.06).powi(2) + (ny - 0.28).powi(2) + nz * nz) / 0.018).exp();
            let hub2 = 0.65
                * spec.peak_nh_cm3
                * (-((nx + 0.09).powi(2) + (ny + 0.34).powi(2) + nz * nz) / 0.022).exp();
            // Diffuse parallel striations running along X (parallel to B_0) in outer envelope
            let env_mask = (1.0 - (-dx * dx / 0.045).exp()).clamp(0.0, 1.0);
            let striation = 420.0
                * env_mask
                * (0.55 + 0.45 * (18.0 * ny + 0.6 * turb[1]).cos())
                * (-0.08 * nx * nx - 0.35 * ny * ny - 1.1 * nz * nz).exp();
            let diffuse = 65.0 * (-0.08 * nx * nx - 0.25 * ny * ny - 0.8 * nz * nz).exp();
            let nh = (fil + hub1 + hub2 + striation + diffuse) * (1.0 + 0.16 * turb[0]).max(0.25);

            // Dust slightly cooler inside shielded dense ridge, warmer on irradiated outskirts
            let shield = (nh / 2.0e3).clamp(0.1, 100.0).log10().max(0.0);
            let td = (t_dust_k * (1.12 - 0.12 * shield)).clamp(9.0, 75.0);

            // Hourglass pinch around hubs + flux-freezing B ~ n^0.55
            let b_scale = spec.b0_ug * (1.0 + (nh / 1.5e3).powf(0.55)).min(14.0) * 0.45;
            let pinch_y = -0.58 * dx * ny * (-r_fil2 / 0.12).exp();
            let bx0 = b_scale * sin_inc;
            let by0 = b_scale * sin_inc * (0.12 + pinch_y);
            let bz0 = b_scale * cos_inc * (1.0 + 0.35 * (2.5 * nx).sin());
            let amp_t = b_scale * alfven_mach * 0.44;
            (
                nh,
                td,
                [
                    bx0 + amp_t * turb[0],
                    by0 + amp_t * turb[1],
                    bz0 + amp_t * turb[2],
                ],
            )
        }
        DustPolPreset::Planck353Cloud | DustPolPreset::ActiveSnapshot => {
            // Molecular cloud complex with supercritical spine (along Y) and prominent diffuse striations (along X)
            let spine_x = 0.14 * (1.7 * ny + 0.4).sin();
            let dx = nx - spine_x;
            let r_fil2 = dx * dx + 0.85 * nz * nz;
            let ridge = spec.peak_nh_cm3
                * (1.0 + r_fil2 / (0.14 * 0.14)).powf(-1.20)
                * (-dx * dx / 0.09).exp();
            let env_mask = (1.0 - (-dx * dx / 0.06).exp()).clamp(0.0, 1.0);
            let striation = 165.0
                * env_mask
                * (0.52 + 0.48 * (16.0 * ny + 0.6 * turb[1]).cos())
                * (-0.08 * nx * nx - 0.3 * ny * ny - 0.9 * nz * nz).exp();
            let bg = 28.0 * (-0.08 * nx * nx - 0.25 * ny * ny - 0.7 * nz * nz).exp();
            let nh = (ridge + striation + bg) * (1.0 + 0.18 * turb[0]).max(0.25);

            let td = (t_dust_k * (1.08 - 0.09 * (nh / 200.0).max(1.0).log10())).clamp(9.0, 60.0);
            let b_scale = spec.b0_ug * (1.0 + (nh / 300.0).powf(0.55)).min(9.0) * 0.55;
            let bx0 = b_scale * sin_inc;
            let by0 = b_scale * sin_inc * (0.08 - 0.35 * dx * ny * (-r_fil2 / 0.18).exp());
            let bz0 = b_scale * cos_inc * (0.85 + 0.45 * (1.8 * nx).cos());
            let amp_t = b_scale * alfven_mach * 0.42;
            (
                nh,
                td,
                [
                    bx0 + amp_t * turb[0],
                    by0 + amp_t * turb[1],
                    bz0 + amp_t * turb[2],
                ],
            )
        }
        DustPolPreset::Fire2SpiralHawc => {
            // Magnetized spiral arm segment: dense diagonal arm ridge + inter-arm spurs
            let r_arm = ((nx * 0.82 - ny * 0.57) - 0.12 * (2.6 * (nx * 0.57 + ny * 0.82)).sin()).abs();
            let r_arm2 = r_arm * r_arm;
            let nx2_ny2 = nx * nx + ny * ny;
            let nz2 = nz * nz;
            let arm = spec.peak_nh_cm3 * (-r_arm2 * (1.0 / (0.17 * 0.17)) - nz2 * (1.0 / 0.16)).exp();
            let env_mask = (1.0 - (-r_arm2 * (1.0 / 0.08)).exp()).clamp(0.0, 1.0);
            let spur = 18.0
                * env_mask
                * (0.55 + 0.45 * (9.5 * (nx * 0.57 + ny * 0.82) + turb[0]).cos())
                * (-0.4 * (nx2_ny2 + 2.0 * nz2)).exp();
            let diffuse = 2.4 * (-0.3 * nx2_ny2 - 1.8 * nz2).exp();
            let nh = (arm + spur + diffuse) * (1.0 + 0.28 * turb[1]).max(0.2);

            let td = (t_dust_k * (0.95 + 0.18 * (-r_arm2 * (1.0 / 0.06)).exp())).clamp(12.0, 65.0);
            // Pitch-angle ordered spiral B-field transitioning across dense molecular arm
            let b_scale = spec.b0_ug * (1.0 + (nh * (1.0 / 25.0)).powf(0.45)).min(6.0) * 0.58;
            let dense_weight = (arm / (arm + 28.0)).clamp(0.0, 1.0);
            // Diffuse inter-arm field aligned with spurs; compressed dense arm rotates toward perpendicular
            let angle_b = 0.62 - 0.85 * dense_weight;
            let (sin_ab, cos_ab) = angle_b.sin_cos();
            let bx0 = b_scale * sin_inc * cos_ab;
            let by0 = b_scale * sin_inc * sin_ab;
            let bz0 = b_scale * cos_inc * (0.7 + 0.5 * (2.2 * (nx + ny)).sin());
            let amp_t = b_scale * alfven_mach * 0.46;
            (
                nh,
                td,
                [
                    bx0 + amp_t * turb[0],
                    by0 + amp_t * turb[1],
                    bz0 + amp_t * turb[2],
                ],
            )
        }
        DustPolPreset::StarforgeCorePol2 => {
            // Collapsing magnetized prestellar core with dramatic hourglass B-field pinch
            let r2 = nx * nx + ny * ny + nz * nz;
            let r_core = (r2 + 0.055 * 0.055).sqrt();
            let core = spec.peak_nh_cm3 * (0.055 / r_core).powf(2.1) * (-r2 / 0.12).exp();
            // Equatorial pseudo-disk flattened along X (so dense sheet lies along Y-Z, B_0 along X!)
            let disk = 0.42
                * spec.peak_nh_cm3
                * (-nx * nx / 0.018 - (ny * ny + nz * nz) / 0.22).exp();
            let env_mask = (1.0 - (-nx * nx / 0.05).exp()).clamp(0.0, 1.0);
            let striation = 950.0
                * env_mask
                * (0.55 + 0.45 * (17.0 * ny + 0.6 * turb[1]).cos())
                * (-0.1 * nx * nx - 0.3 * ny * ny - 0.9 * nz * nz).exp();
            let nh = (core + disk + striation + 120.0) * (1.0 + 0.15 * turb[0]).max(0.25);

            let td = (t_dust_k * (0.86 + 0.32 * (-r2 / 0.03).exp())).clamp(8.5, 70.0);
            // Classic Mestel/Galli hourglass field: B_x uniform + strong radial pinch toward center
            let b_scale = spec.b0_ug * (1.0 + (nh / 4.0e3).powf(0.60)).min(16.0) * 0.36;
            let pinch_env = (-r2 / 0.20).exp();
            let bx0 = b_scale * sin_inc * (1.0 + 0.45 * pinch_env);
            let by0 = -b_scale * sin_inc * 1.45 * nx * ny * pinch_env;
            let bz0 = b_scale * cos_inc * (1.0 - 0.9 * nx * nz * pinch_env);
            let amp_t = b_scale * alfven_mach * 0.38;
            (
                nh,
                td,
                [
                    bx0 + amp_t * turb[0],
                    by0 + amp_t * turb[1],
                    bz0 + amp_t * turb[2],
                ],
            )
        }
    };

    (nh_cm3.max(0.1), td_k.clamp(8.0, 80.0), b_vec)
}

/// Deposit an active `GasSnapshot` onto a regular 3D voxel grid for dust-polarization LOS integration.
struct DepositedDustGrid {
    n: usize,
    box_size_pc: f64,
    used_true_bfield: bool,
    nh_cm3: Vec<f64>,
    td_k: Vec<f64>,
    bx_ug: Vec<f64>,
    by_ug: Vec<f64>,
    bz_ug: Vec<f64>,
}

fn deposit_snapshot_for_dust(
    snap: &GasSnapshot,
    grid_n: usize,
    req: &DustPolRequest,
) -> DepositedDustGrid {
    let n = grid_n.clamp(24, 64);
    let total = n * n * n;
    let has_b = snap.has_bfield();
    let [cx, cy, cz] = snap.effective_center_kpc();

    // Determine effective half-extent around snapshot center (focused on dense ISM/CGM core)
    let mut half_kpc = if snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc > 0.0 {
        (snap.meta.rvir_kpc * 0.35).max(0.05)
    } else if snap.meta.view_extent_kpc().is_finite() && snap.meta.view_extent_kpc() > 0.0 {
        (snap.meta.view_extent_kpc() * 0.35).max(0.05)
    } else {
        5.0
    };
    if !snap.is_empty() {
        let mut r_samples: Vec<f64> = snap
            .x_kpc
            .iter()
            .zip(&snap.y_kpc)
            .zip(&snap.z_kpc)
            .step_by((snap.len() / 2048).max(1))
            .map(|((&x, &y), &z)| {
                let dx = x as f64 - cx;
                let dy = y as f64 - cy;
                let dz = z as f64 - cz;
                (dx * dx + dy * dy + dz * dz).sqrt()
            })
            .filter(|r| r.is_finite())
            .collect();
        if r_samples.len() >= 16 {
            r_samples.sort_by(|a, b| a.total_cmp(b));
            let p75 = r_samples[(r_samples.len() * 3) / 4];
            if p75 > 1.0e-4 {
                half_kpc = p75.min(half_kpc * 2.5).max(1.0e-3);
            }
        }
    }

    let inv_span = 1.0 / (2.0 * half_kpc);
    let nf = n as f64;
    let inc = req.inclination_deg.to_radians();
    let (sin_inc, cos_inc) = inc.sin_cos();
    let has_dust = snap.has_dust();

    struct DepositChunkAcc {
        w_sum: Vec<f64>,
        nh_acc: Vec<f64>,
        td_acc: Vec<f64>,
        bx_acc: Vec<f64>,
        by_acc: Vec<f64>,
        bz_acc: Vec<f64>,
    }

    impl DepositChunkAcc {
        fn new(total: usize) -> Self {
            Self {
                w_sum: vec![0.0_f64; total],
                nh_acc: vec![0.0_f64; total],
                td_acc: vec![0.0_f64; total],
                bx_acc: vec![0.0_f64; total],
                by_acc: vec![0.0_f64; total],
                bz_acc: vec![0.0_f64; total],
            }
        }

        fn merge(&mut self, other: &Self) {
            let total = self.w_sum.len();
            for idx in 0..total {
                self.w_sum[idx] += other.w_sum[idx];
                self.nh_acc[idx] += other.nh_acc[idx];
                self.td_acc[idx] += other.td_acc[idx];
                self.bx_acc[idx] += other.bx_acc[idx];
                self.by_acc[idx] += other.by_acc[idx];
                self.bz_acc[idx] += other.bz_acc[idx];
            }
        }
    }

    let alfven_mach = req.alfven_mach;
    let t_dust_default = req.t_dust_k;
    let deposit_range = |acc: &mut DepositChunkAcc, start: usize, end: usize| {
        for i in start..end {
            let ux = (snap.x_kpc[i] as f64 - cx + half_kpc) * inv_span;
            let uy = (snap.y_kpc[i] as f64 - cy + half_kpc) * inv_span;
            let uz = (snap.z_kpc[i] as f64 - cz + half_kpc) * inv_span;
            if !(0.0..1.0).contains(&ux) || !(0.0..1.0).contains(&uy) || !(0.0..1.0).contains(&uz) {
                continue;
            }
            let ix = ((ux * nf) as usize).min(n - 1);
            let iy = ((uy * nf) as usize).min(n - 1);
            let iz = ((uz * nf) as usize).min(n - 1);
            let idx = (iz * n + iy) * n + ix;

            let raw_nh = snap.nh_cm3[i] as f64;
            if !raw_nh.is_finite() || raw_nh <= 0.0 {
                continue;
            }
            let nh = raw_nh;
            let t_gas = snap
                .temp_k
                .get(i)
                .copied()
                .filter(|t| t.is_finite())
                .map(|t| (t as f64).max(10.0))
                .unwrap_or(100.0);
            let dust_w = if has_dust {
                let d = snap.dust_msun[i] as f64;
                if !d.is_finite() || d <= 0.0 {
                    continue;
                }
                d
            } else {
                let mass = snap
                    .mass_msun
                    .get(i)
                    .copied()
                    .filter(|m| m.is_finite())
                    .map(|m| (m as f64).max(1.0e-6))
                    .unwrap_or(1.0);
                // Dust traces cold/warm gas and is sputtered in >1e6 K hot plasma
                let cold_factor = if t_gas <= 3.0e4 {
                    1.0
                } else if t_gas >= 1.0e6 {
                    0.0
                } else {
                    (3.0e4 / t_gas).powf(1.5)
                };
                if cold_factor <= 0.0 {
                    continue;
                }
                mass * cold_factor
            };
            // Effective dust temperature coupled gently to gas phase around requested T_d
            let td_cell = (t_dust_default
                * (0.85 + 0.15 * (t_gas / 100.0).clamp(0.2, 5.0).powf(0.15)))
            .clamp(9.0, 75.0);

            let (bx, by, bz) = if has_b {
                let bx = snap.bx_ug[i] as f64;
                let by = snap.by_ug[i] as f64;
                let bz = snap.bz_ug[i] as f64;
                if !bx.is_finite() || !by.is_finite() || !bz.is_finite() {
                    continue;
                }
                (bx, by, bz)
            } else {
                // Self-consistent helical + turbulent Crutcher-scaled field fallback per particle
                let rx = ux * 2.0 - 1.0;
                let ry = uy * 2.0 - 1.0;
                let rz = uz * 2.0 - 1.0;
                let b_mag = crutcher12_b_max_ug(nh) * 0.45;
                let (sin_phi, cos_phi) = ry.atan2(rx).sin_cos();
                let t = turbulent_field_3d_with_phases(rx, ry, rz, &TURB_PHASES_5699);
                let amp_t = b_mag * alfven_mach * 0.42;
                (
                    b_mag * sin_inc * (-sin_phi * 0.65 + 0.75) + amp_t * t[0],
                    b_mag * sin_inc * (cos_phi * 0.65) + amp_t * t[1],
                    b_mag * cos_inc * (0.7 + 0.3 * rz) + amp_t * t[2],
                )
            };

            acc.w_sum[idx] += dust_w;
            acc.nh_acc[idx] += dust_w * nh;
            acc.td_acc[idx] += dust_w * td_cell;
            acc.bx_acc[idx] += dust_w * bx;
            acc.by_acc[idx] += dust_w * by;
            acc.bz_acc[idx] += dust_w * bz;
        }
    };

    let n_cells = snap.len();
    let max_workers = rayon::current_num_threads().clamp(1, 8);
    let reduced = if n_cells <= 4096 || max_workers <= 1 {
        let mut acc = DepositChunkAcc::new(total);
        deposit_range(&mut acc, 0, n_cells);
        acc
    } else {
        // Partition into at most `max_workers` chunks and fold/reduce directly so peak accumulator
        // memory stays strictly bounded instead of collecting dense grids per chunk.
        let chunk_size = n_cells.div_ceil(max_workers).max(4096);
        let chunk_starts: Vec<usize> = (0..n_cells).step_by(chunk_size).collect();
        chunk_starts
            .into_par_iter()
            .fold(
                || DepositChunkAcc::new(total),
                |mut acc, start| {
                    let end = (start + chunk_size).min(n_cells);
                    deposit_range(&mut acc, start, end);
                    acc
                },
            )
            .reduce(
                || DepositChunkAcc::new(total),
                |mut a, b| {
                    a.merge(&b);
                    a
                },
            )
    };
    let DepositChunkAcc {
        w_sum,
        nh_acc,
        td_acc,
        bx_acc,
        by_acc,
        bz_acc,
    } = reduced;

    let mut nh_cm3 = vec![0.0_f64; total];
    let mut td_k = vec![req.t_dust_k; total];
    let mut bx_ug = vec![0.0_f64; total];
    let mut by_ug = vec![0.0_f64; total];
    let mut bz_ug = vec![0.0_f64; total];

    let nn = n * n;
    nh_cm3
        .par_chunks_mut(nn)
        .zip(td_k.par_chunks_mut(nn))
        .zip(bx_ug.par_chunks_mut(nn))
        .zip(by_ug.par_chunks_mut(nn))
        .zip(bz_ug.par_chunks_mut(nn))
        .enumerate()
        .for_each(|(iz, ((((nh_sl, td_sl), bx_sl), by_sl), bz_sl))| {
            let z_off = iz * nn;
            for iy in 0..n {
                let y_off = iy * n;
                for ix in 0..n {
                    let local = y_off + ix;
                    let idx = z_off + local;
                    if w_sum[idx] > 0.0 {
                        let inv = 1.0 / w_sum[idx];
                        nh_sl[local] = (nh_acc[idx] * inv).max(0.0);
                        td_sl[local] = (td_acc[idx] * inv).clamp(8.0, 80.0);
                        bx_sl[local] = bx_acc[idx] * inv;
                        by_sl[local] = by_acc[idx] * inv;
                        bz_sl[local] = bz_acc[idx] * inv;
                    } else {
                        nh_sl[local] = 0.0;
                        td_sl[local] = t_dust_default;
                        bx_sl[local] = 0.0;
                        by_sl[local] = 0.0;
                        bz_sl[local] = 0.0;
                    }
                }
            }
        });

    DepositedDustGrid {
        n,
        box_size_pc: (2.0 * half_kpc * KPC_TO_PC).max(0.5),
        used_true_bfield: has_b,
        nh_cm3,
        td_k,
        bx_ug,
        by_ug,
        bz_ug,
    }
}

/// Fast 2D Cabral & Leedom (1993) LIC drapery texture aligned with orientation angle `theta_b_rad`.
fn compute_polarimetric_lic(theta_b_rad: &[f64], size: usize, kernel_len: usize) -> Vec<f64> {
    let total = size * size;
    if theta_b_rad.len() != total || size == 0 {
        return vec![0.5; total];
    }
    let noise: Vec<f64> = (0..total)
        .map(|i| hash_unit_f64(0x56A0_1234_u64.wrapping_add(i as u64 * 2654435761)))
        .collect();
    let mut vx = Vec::with_capacity(total);
    let mut vy = Vec::with_capacity(total);
    for &a in theta_b_rad {
        let (s, c) = a.sin_cos();
        vx.push(c);
        vy.push(s);
    }
    let l = kernel_len.clamp(6, 24);
    let sf = size as f64;
    let mut hann_weights = [0.0_f64; 25];
    let inv_lp1 = PI / (l as f64 + 1.0);
    for (step, slot) in hann_weights.iter_mut().enumerate().take(l + 1).skip(1) {
        *slot = 0.5 * (1.0 + ((step as f64) * inv_lp1).cos());
    }

    let raw: Vec<f64> = (0..total)
        .into_par_iter()
        .map(|idx| {
            let ix0 = (idx % size) as f64 + 0.5;
            let iy0 = (idx / size) as f64 + 0.5;
            let mut acc = noise[idx];
            let mut w_tot = 1.0_f64;

            for &dir in &[-1.0_f64, 1.0_f64] {
                let mut x = ix0;
                let mut y = iy0;
                let mut prev_dx = vx[idx] * dir;
                let mut prev_dy = vy[idx] * dir;

                for &w in &hann_weights[1..=l] {
                    let gx = (x.floor() as isize).clamp(0, size as isize - 1) as usize;
                    let gy = (y.floor() as isize).clamp(0, size as isize - 1) as usize;
                    let gidx = gy * size + gx;
                    let mut dx = vx[gidx];
                    let mut dy = vy[gidx];
                    // Axial orientation field: align sign with previous step so streamlines never reverse
                    if dx * prev_dx + dy * prev_dy < 0.0 {
                        dx = -dx;
                        dy = -dy;
                    }
                    prev_dx = dx;
                    prev_dy = dy;
                    x = (x + 0.85 * dx).clamp(0.0, sf - 1.0e-3);
                    y = (y + 0.85 * dy).clamp(0.0, sf - 1.0e-3);
                    let sx = (x.floor() as usize).min(size - 1);
                    let sy = (y.floor() as usize).min(size - 1);
                    acc += w * noise[sy * size + sx];
                    w_tot += w;
                }
            }
            acc / w_tot
        })
        .collect();

    // Contrast stretch to [0, 1] using 2nd–98th percentile via O(N) selection.
    let mut scratch = raw.clone();
    let lo_idx = (total * 2) / 100;
    let hi_idx = ((total * 98) / 100).min(total - 1);
    let (_, p98_ref, _) = scratch.select_nth_unstable_by(hi_idx, |a, b| a.total_cmp(b));
    let p98 = *p98_ref;
    let p02 = if lo_idx == hi_idx {
        p98
    } else {
        *scratch[..hi_idx]
            .select_nth_unstable_by(lo_idx, |a, b| a.total_cmp(b))
            .1
    };
    let span = (p98 - p02).max(1.0e-6);
    raw.into_iter()
        .map(|v| ((v - p02) / span).clamp(0.0, 1.0))
        .collect()
}

/// Synthesize multi-band thermal dust Stokes $(I, Q, U)$, linear polarization $p, \chi, \theta_B$,
/// column density $N_H$, Zeeman $B_{\rm LOS}$, and LIC drapery map.
pub fn synthesize_dust_polarization(
    snapshot: Option<&GasSnapshot>,
    req_raw: &DustPolRequest,
) -> DustPolSynthResult {
    let t0 = Instant::now();
    let req = req_raw.sanitized();
    let n = req.map_size;
    let total = n * n;
    let nu_hz = req.band.freq_ghz() * 1.0e9;

    let use_snapshot = matches!(req.preset, DustPolPreset::ActiveSnapshot)
        && snapshot.is_some_and(|s| !s.is_empty());

    let (effective_preset, box_size_pc, used_true_bfield, source_note, n_rat_cm2, pixel_results) = if use_snapshot {
        let snap = snapshot.expect("checked is_some_and");
        let grid = deposit_snapshot_for_dust(snap, 40, &req);
        let dl_cm = (grid.box_size_pc / (grid.n as f64)) * PC_TO_CM;
        let note = if grid.used_true_bfield {
            format!(
                "Active snapshot '{}' ({} cells, native 3D MHD B-field)",
                snap.meta.name,
                snap.len()
            )
        } else {
            format!(
                "Active snapshot '{}' ({} cells, helical/Crutcher B-field synthesis)",
                snap.meta.name,
                snap.len()
            )
        };
        // Adaptive RAT reference column density based on snapshot median column
        let gn = grid.n;
        let preliminary_cols: Vec<f64> = (0..n)
            .step_by(4)
            .flat_map(|iy| {
                let gy = ((iy * gn) / n).min(gn - 1);
                let g = &grid;
                (0..n).step_by(4).map(move |ix| {
                    let gx = ((ix * gn) / n).min(gn - 1);
                    let mut col = 0.0_f64;
                    for iz in 0..gn {
                        let idx = match req.axis {
                            SliceAxis::Z => (iz * gn + gy) * gn + gx,
                            SliceAxis::Y => (gy * gn + iz) * gn + gx,
                            SliceAxis::X => (gy * gn + gx) * gn + iz,
                        };
                        col += g.nh_cm3[idx] * dl_cm;
                    }
                    col
                })
            })
            .collect();
        let mut sc: Vec<f64> = preliminary_cols.into_iter().filter(|&c| c > 0.0).collect();
        sc.sort_by(|a, b| a.total_cmp(b));
        let med_col = sc.get(sc.len() / 2).copied().unwrap_or(10.0_f64.powf(21.7));
        let n_rat = med_col.clamp(1.0e19, 1.0e23);

        let planck_ctx = PlanckNuContext::new(nu_hz);
        // Integrate Stokes LOS once per coarse (gn x gn) deposited grid column, reusing a per-thread
        // scratch Vec, then upsample to the n x n output image (eliminates ~41x redundant LOS work).
        let coarse_rows: Vec<LosStokesOutput> = (0..(gn * gn))
            .into_par_iter()
            .map_init(
                || Vec::<LosDustSample>::with_capacity(gn),
                |samples, gidx| {
                    samples.clear();
                    let gx = gidx % gn;
                    let gy = gidx / gn;
                    for iz in 0..gn {
                        let (idx, bu, bv, blos) = match req.axis {
                            SliceAxis::Z => {
                                let idx = (iz * gn + gy) * gn + gx;
                                (idx, grid.bx_ug[idx], grid.by_ug[idx], grid.bz_ug[idx])
                            }
                            SliceAxis::Y => {
                                let idx = (gy * gn + iz) * gn + gx;
                                (idx, grid.bx_ug[idx], grid.bz_ug[idx], grid.by_ug[idx])
                            }
                            SliceAxis::X => {
                                let idx = (gy * gn + gx) * gn + iz;
                                (idx, grid.by_ug[idx], grid.bz_ug[idx], grid.bx_ug[idx])
                            }
                        };
                        samples.push(LosDustSample {
                            nh_cm3: grid.nh_cm3[idx],
                            td_k: grid.td_k[idx],
                            bu_ug: bu,
                            bv_ug: bv,
                            blos_ug: blos,
                            dl_cm,
                        });
                    }
                    integrate_stokes_los_with_ctx(
                        samples,
                        &planck_ctx,
                        req.p0_intrinsic,
                        req.alpha_rat,
                        n_rat,
                    )
                },
            )
            .collect();

        let mut rows = Vec::with_capacity(total);
        for iy in 0..n {
            let gy = ((iy * gn) / n).min(gn - 1);
            let gy_off = gy * gn;
            for ix in 0..n {
                let gx = ((ix * gn) / n).min(gn - 1);
                rows.push(coarse_rows[gy_off + gx]);
            }
        }

        (DustPolPreset::ActiveSnapshot, grid.box_size_pc, grid.used_true_bfield, note, n_rat, rows)
    } else {
        let effective_preset = if matches!(req.preset, DustPolPreset::ActiveSnapshot) {
            DustPolPreset::Planck353Cloud
        } else {
            req.preset
        };
        let preset_ctx = PresetContext::new(effective_preset, &req);
        let planck_ctx = PlanckNuContext::new(nu_hz);
        let spec = &preset_ctx.spec;
        let dl_cm = (spec.box_size_pc / (req.los_steps as f64)) * PC_TO_CM;
        let n_rat = 10.0_f64.powf(spec.n_rat_log10_cm2);
        let note = if matches!(req.preset, DustPolPreset::ActiveSnapshot) {
            "No active snapshot loaded; displaying calibrated Planck 353 GHz Molecular Cloud"
                .to_string()
        } else {
            format!("Calibrated 3D MHD preset ({})", spec.citation)
        };

        let inv_n2 = 2.0 / (n as f64);
        let inv_los2 = 2.0 / (req.los_steps as f64);
        let rows: Vec<LosStokesOutput> = (0..total)
            .into_par_iter()
            .map_init(
                || Vec::<LosDustSample>::with_capacity(req.los_steps),
                |samples, pidx| {
                    samples.clear();
                    let ix = pidx % n;
                    let iy = pidx / n;
                    let u = (ix as f64 + 0.5) * inv_n2 - 1.0;
                    let v = (iy as f64 + 0.5) * inv_n2 - 1.0;
                    for is in 0..req.los_steps {
                        let w = (is as f64 + 0.5) * inv_los2 - 1.0;
                        let (nx, ny, nz) = match req.axis {
                            SliceAxis::Z => (u, v, w),
                            SliceAxis::Y => (u, w, v),
                            SliceAxis::X => (w, u, v),
                        };
                        let (nh, td, b) = sample_preset_voxel_with_ctx(&preset_ctx, nx, ny, nz);
                        let (bu, bv, blos) = match req.axis {
                            SliceAxis::Z => (b[0], b[1], b[2]),
                            SliceAxis::Y => (b[0], b[2], b[1]),
                            SliceAxis::X => (b[1], b[2], b[0]),
                        };
                        samples.push(LosDustSample {
                            nh_cm3: nh,
                            td_k: td,
                            bu_ug: bu,
                            bv_ug: bv,
                            blos_ug: blos,
                            dl_cm,
                        });
                    }
                    integrate_stokes_los_with_ctx(
                        samples,
                        &planck_ctx,
                        req.p0_intrinsic,
                        req.alpha_rat,
                        n_rat,
                    )
                },
            )
            .collect();

        (effective_preset, spec.box_size_pc, true, note, n_rat, rows)
    };

    let mut stokes_i_mjy_sr = Vec::with_capacity(total);
    let mut stokes_q_mjy_sr = Vec::with_capacity(total);
    let mut stokes_u_mjy_sr = Vec::with_capacity(total);
    let mut pol_frac = Vec::with_capacity(total);
    let mut chi_deg = Vec::with_capacity(total);
    let mut theta_b_deg = Vec::with_capacity(total);
    let mut theta_b_rad_vec = Vec::with_capacity(total);
    let mut log10_nh_cm2 = Vec::with_capacity(total);
    let mut b_los_ug = Vec::with_capacity(total);
    let mut b_true_3d_ug = Vec::with_capacity(total);
    let mut b_true_pos_ug = Vec::with_capacity(total);
    let mut mean_nh_cm3 = Vec::with_capacity(total);

    let mut i_max = 0.0_f64;
    let mut i_min_pos = f64::INFINITY;
    let mut q_abs_max = 0.0_f64;
    let mut u_abs_max = 0.0_f64;
    let mut p_max = 0.0_f64;
    let mut nh_min = f64::INFINITY;
    let mut nh_max = f64::NEG_INFINITY;
    let mut blos_max = 0.0_f64;

    for r in &pixel_results {
        stokes_i_mjy_sr.push(r.stokes_i_mjy_sr);
        stokes_q_mjy_sr.push(r.stokes_q_mjy_sr);
        stokes_u_mjy_sr.push(r.stokes_u_mjy_sr);
        pol_frac.push(r.pol_frac);
        chi_deg.push(r.chi_rad.to_degrees());
        theta_b_deg.push(r.theta_b_rad.to_degrees());
        theta_b_rad_vec.push(r.theta_b_rad);
        let lnh = r.nh_col_cm2.max(1.0e16).log10();
        log10_nh_cm2.push(lnh);
        b_los_ug.push(r.b_los_ug);
        b_true_3d_ug.push(r.b_true_3d_ug);
        b_true_pos_ug.push(r.b_true_pos_ug);
        mean_nh_cm3.push(r.mean_nh_cm3);

        if r.stokes_i_mjy_sr > i_max {
            i_max = r.stokes_i_mjy_sr;
        }
        if r.stokes_i_mjy_sr > 0.0 && r.stokes_i_mjy_sr < i_min_pos {
            i_min_pos = r.stokes_i_mjy_sr;
        }
        q_abs_max = q_abs_max.max(r.stokes_q_mjy_sr.abs());
        u_abs_max = u_abs_max.max(r.stokes_u_mjy_sr.abs());
        p_max = p_max.max(r.pol_frac);
        nh_min = nh_min.min(lnh);
        nh_max = nh_max.max(lnh);
        blos_max = blos_max.max(r.b_los_ug.abs());
    }

    if !i_min_pos.is_finite() {
        i_min_pos = 1.0e-6;
    }

    let pol_median_pct = if total > 0 {
        let mut p_scratch = pol_frac.clone();
        *p_scratch
            .select_nth_unstable_by(total / 2, |a, b| a.total_cmp(b))
            .1
            * 100.0
    } else {
        0.0
    };

    let b_true_median_ug = if total > 0 {
        let mut b3d_scratch = b_true_3d_ug.clone();
        *b3d_scratch
            .select_nth_unstable_by(total / 2, |a, b| a.total_cmp(b))
            .1
    } else {
        0.0
    };

    let lic_drapery = compute_polarimetric_lic(&theta_b_rad_vec, n, 12);

    DustPolSynthResult {
        preset_id: effective_preset.id().to_string(),
        preset_label: effective_preset.label().to_string(),
        band_id: req.band.id().to_string(),
        band_label: req.band.label().to_string(),
        freq_ghz: req.band.freq_ghz(),
        wavelength_um: req.band.wavelength_um(),
        beam_arcsec: req.band.beam_arcsec(),
        axis: req.axis.id().to_string(),
        axis_label: req.axis.plane_label().to_string(),
        source_note,
        used_true_bfield,
        map_size: n,
        box_size_pc,
        pixel_pc: box_size_pc / (n as f64),
        p0_intrinsic: req.p0_intrinsic,
        alpha_rat: req.alpha_rat,
        t_dust_k: req.t_dust_k,
        sigma_v_kms: req.sigma_v_kms,
        alfven_mach: req.alfven_mach,
        inclination_deg: req.inclination_deg,
        n_rat_cm2,
        stokes_i_mjy_sr,
        stokes_q_mjy_sr,
        stokes_u_mjy_sr,
        pol_frac,
        chi_deg,
        theta_b_deg,
        log10_nh_cm2,
        b_los_ug,
        b_true_3d_ug,
        b_true_pos_ug,
        mean_nh_cm3,
        lic_drapery,
        i_max_mjy_sr: i_max,
        i_min_pos_mjy_sr: i_min_pos,
        q_abs_max_mjy_sr: q_abs_max,
        u_abs_max_mjy_sr: u_abs_max,
        pol_frac_median_pct: pol_median_pct,
        pol_frac_max_pct: p_max * 100.0,
        log10_nh_min: nh_min,
        log10_nh_max: nh_max,
        b_los_abs_max_ug: blos_max,
        b_true_median_ug,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// HRO (Soler+13 / Planck XXXV) & DCF / ST21 Analysis
// ---------------------------------------------------------------------------

/// Compute relative orientation angle $\phi \in [0^\circ, 90^\circ]$ between $\mathbf{B}_{\rm POS}$
/// (at angle `theta_b_rad`) and iso-$N_H$ contour tangent (perpendicular to $\nabla N_H = (gx, gy)$).
/// - $\phi = 0^\circ$: $\mathbf{B}_{\rm POS} \parallel$ iso-$N_H$ (perpendicular to $\nabla N_H$).
/// - $\phi = 90^\circ$: $\mathbf{B}_{\rm POS} \perp$ iso-$N_H$ (parallel to $\nabla N_H$).
#[inline]
pub fn hro_relative_angle_deg(theta_b_rad: f64, grad_x: f64, grad_y: f64) -> Option<f64> {
    let g_mag = (grad_x * grad_x + grad_y * grad_y).sqrt();
    if g_mag < 1.0e-12 || !g_mag.is_finite() {
        return None;
    }
    let inv_g = 1.0 / g_mag;
    let gx = grad_x * inv_g;
    let gy = grad_y * inv_g;
    let (by, bx) = theta_b_rad.sin_cos();
    let dot_abs = (bx * gx + by * gy).abs().clamp(0.0, 1.0);
    Some(dot_abs.asin().to_degrees())
}

/// Compute HRO shape parameter $\xi = (A_c - A_e) / (A_c + A_e)$ and Poisson uncertainty $\sigma_\xi$
/// from a slice of relative angles $\phi \in [0^\circ, 90^\circ]$.
pub fn compute_hro_xi(angles_deg: &[f64]) -> (f64, f64, f64, f64) {
    let mut a_c = 0.0_f64;
    let mut a_e = 0.0_f64;
    let n = angles_deg.len().max(1) as f64;
    for &phi in angles_deg {
        if phi <= 22.5 {
            a_c += 1.0;
        } else if phi >= 67.5 {
            a_e += 1.0;
        }
    }
    let denom = a_c + a_e;
    if denom <= 0.0 {
        return (0.0, 0.0, 0.0, 0.0);
    }
    let xi = (a_c - a_e) / denom;
    let xi_err = (2.0 * (a_c * a_e * denom).sqrt() / (denom * denom)).clamp(0.0, 1.0);
    (xi, xi_err, a_c / n, a_e / n)
}

/// Circular angular dispersion $\delta\phi$ [rad] for $\pi$-periodic polarization angles.
pub fn circular_angle_dispersion_rad(theta_rad: &[f64]) -> f64 {
    if theta_rad.len() < 2 {
        return 0.1;
    }
    let mut sum_c = 0.0_f64;
    let mut sum_s = 0.0_f64;
    for &a in theta_rad {
        let (s, c) = (2.0 * a).sin_cos();
        sum_c += c;
        sum_s += s;
    }
    let mean_theta = 0.5 * sum_s.atan2(sum_c);
    let mut sum_sq = 0.0_f64;
    for &a in theta_rad {
        let d = wrap_axial_rad(a - mean_theta);
        sum_sq += d * d;
    }
    (sum_sq / (theta_rad.len() as f64)).sqrt().clamp(1.0e-3, FRAC_PI_2)
}

/// Compute full HRO $\xi(N_H)$, RAT depolarization $p(N_H)$, DCF vs. ST21 vs. True $|\mathbf{B}|$,
/// and Zeeman $B_{\rm LOS}$–$n_H$ diagnostics from a synthesized polarization map.
pub fn compute_hro_and_dcf(synth: &DustPolSynthResult) -> HroDcfAnalysisResult {
    let t0 = Instant::now();
    let n = synth.map_size;
    let total = n * n;

    // 1. Compute 2D gradient of log10(N_H) via Sobel operator (interior pixels)
    let mut pixel_phi_deg = vec![f64::NAN; total];
    let mut all_valid_phi = Vec::with_capacity(total);
    let mut valid_indices = Vec::with_capacity(total);

    for iy in 1..n.saturating_sub(1) {
        for ix in 1..n.saturating_sub(1) {
            let idx = iy * n + ix;
            let at = |x: usize, y: usize| synth.log10_nh_cm2[y * n + x];
            let gx = (at(ix + 1, iy - 1) + 2.0 * at(ix + 1, iy) + at(ix + 1, iy + 1))
                - (at(ix - 1, iy - 1) + 2.0 * at(ix - 1, iy) + at(ix - 1, iy + 1));
            let gy = (at(ix - 1, iy + 1) + 2.0 * at(ix, iy + 1) + at(ix + 1, iy + 1))
                - (at(ix - 1, iy - 1) + 2.0 * at(ix, iy - 1) + at(ix + 1, iy - 1));
            if synth.stokes_i_mjy_sr[idx] > 0.0 {
                if let Some(phi) = hro_relative_angle_deg(synth.theta_b_deg[idx].to_radians(), gx, gy) {
                    pixel_phi_deg[idx] = phi;
                    all_valid_phi.push(phi);
                    valid_indices.push(idx);
                }
            }
        }
    }

    let (xi_global, _, _, _) = compute_hro_xi(&all_valid_phi);

    // 2. Partition valid pixels into 10 quantile/log-spaced N_H bins for HRO xi(N_H) & RAT p(N_H)
    let mut sorted_by_nh = valid_indices.clone();
    sorted_by_nh.sort_by(|&a, &b| synth.log10_nh_cm2[a].total_cmp(&synth.log10_nh_cm2[b]));

    let n_bins = 10usize;
    let mut hro_bins = Vec::with_capacity(n_bins);
    let n_rat_ref = if synth.n_rat_cm2.is_finite() && synth.n_rat_cm2 > 0.0 {
        synth.n_rat_cm2
    } else {
        10.0_f64.powf(
            DustPolPreset::from_name(&synth.preset_id)
                .unwrap_or(DustPolPreset::OrionAAlma)
                .spec()
                .n_rat_log10_cm2,
        )
    };

    if !sorted_by_nh.is_empty() {
        let count = sorted_by_nh.len();
        let sin_inc_sq_100 = synth.inclination_deg.to_radians().sin().powi(2) * 100.0;
        let max_bin_len = count.div_ceil(n_bins) + 1;
        let mut phis_buf = Vec::with_capacity(max_bin_len);
        let mut p_vals_buf = Vec::with_capacity(max_bin_len);
        for b in 0..n_bins {
            let lo_i = (b * count) / n_bins;
            let hi_i = (((b + 1) * count) / n_bins).max(lo_i + 1).min(count);
            let slice = &sorted_by_nh[lo_i..hi_i];
            if slice.is_empty() {
                continue;
            }
            let lnh_lo = synth.log10_nh_cm2[slice[0]];
            let lnh_hi = synth.log10_nh_cm2[slice[slice.len() - 1]];
            let lnh_center = 0.5 * (lnh_lo + lnh_hi);
            phis_buf.clear();
            p_vals_buf.clear();
            for &idx in slice {
                phis_buf.push(pixel_phi_deg[idx]);
                p_vals_buf.push(synth.pol_frac[idx] * 100.0);
            }
            let (xi, xi_err, f_par, f_perp) = compute_hro_xi(&phis_buf);

            let pn = p_vals_buf.len();
            let i84 = ((pn * 84) / 100).min(pn - 1);
            let i50 = pn / 2;
            let i16 = (pn * 16) / 100;
            let p84 = *p_vals_buf
                .select_nth_unstable_by(i84, |a, b| a.total_cmp(b))
                .1;
            let p_med = if i50 == i84 {
                p84
            } else {
                *p_vals_buf[..i84]
                    .select_nth_unstable_by(i50, |a, b| a.total_cmp(b))
                    .1
            };
            let p16 = if i16 == i50 {
                p_med
            } else {
                *p_vals_buf[..i50]
                    .select_nth_unstable_by(i16, |a, b| a.total_cmp(b))
                    .1
            };

            let rat_pct = rat_alignment_efficiency(
                synth.p0_intrinsic,
                10.0_f64.powf(lnh_center),
                n_rat_ref,
                synth.alpha_rat,
            ) * sin_inc_sq_100;

            hro_bins.push(HroColumnBin {
                log10_nh_center: lnh_center,
                log10_nh_lo: lnh_lo,
                log10_nh_hi: lnh_hi,
                xi,
                xi_err,
                frac_parallel: f_par,
                frac_perpendicular: f_perp,
                pixel_count: slice.len(),
                pol_frac_median_pct: p_med,
                pol_frac_p16_pct: p16,
                pol_frac_p84_pct: p84,
                rat_model_pct: rat_pct,
            });
        }
    }

    // Low-N_H (bottom 35%) vs High-N_H (top 30%) angular PDF histogram in 9 bins [0..90 deg]
    let n_ang_bins = 9usize;
    let mut low_counts = vec![0.0_f64; n_ang_bins];
    let mut high_counts = vec![0.0_f64; n_ang_bins];
    let low_cut = (sorted_by_nh.len() * 35) / 100;
    let high_start = (sorted_by_nh.len() * 70) / 100;

    let low_phis: Vec<f64> = sorted_by_nh[..low_cut.min(sorted_by_nh.len())]
        .iter()
        .map(|&idx| pixel_phi_deg[idx])
        .collect();
    let high_phis: Vec<f64> = sorted_by_nh[high_start.min(sorted_by_nh.len())..]
        .iter()
        .map(|&idx| pixel_phi_deg[idx])
        .collect();

    for &phi in &low_phis {
        let bi = ((phi / 90.0) * n_ang_bins as f64).floor() as usize;
        low_counts[bi.min(n_ang_bins - 1)] += 1.0;
    }
    for &phi in &high_phis {
        let bi = ((phi / 90.0) * n_ang_bins as f64).floor() as usize;
        high_counts[bi.min(n_ang_bins - 1)] += 1.0;
    }
    let low_tot = low_phis.len().max(1) as f64;
    let high_tot = high_phis.len().max(1) as f64;
    let angle_hist: Vec<HroAngleHistBin> = (0..n_ang_bins)
        .map(|b| HroAngleHistBin {
            phi_center_deg: (b as f64 + 0.5) * (90.0 / n_ang_bins as f64),
            low_nh_pdf: low_counts[b] / low_tot,
            high_nh_pdf: high_counts[b] / high_tot,
        })
        .collect();

    let (xi_low_nh, _, _, _) = compute_hro_xi(&low_phis);
    let (xi_high_nh, _, _, _) = compute_hro_xi(&high_phis);

    // Find zero-crossing transition log10(N_H) where xi crosses from > 0 to < 0
    let mut transition_log10_nh = HRO_TRANSITION_LOG10_NH;
    for w in hro_bins.windows(2) {
        if w[0].xi >= 0.0 && w[1].xi < 0.0 {
            let denom = w[0].xi - w[1].xi;
            let frac = if denom > 1.0e-9 { w[0].xi / denom } else { 0.5 };
            transition_log10_nh =
                w[0].log10_nh_center + frac * (w[1].log10_nh_center - w[0].log10_nh_center);
            break;
        }
    }

    // Fit effective depolarization power-law slope alpha_fit across upper half of N_H bins
    let mut sx = 0.0_f64;
    let mut sy = 0.0_f64;
    let mut sxx = 0.0_f64;
    let mut sxy = 0.0_f64;
    let mut sc = 0.0_f64;
    for bin in hro_bins.iter().skip(hro_bins.len() / 3) {
        if bin.pol_frac_median_pct > 1.0e-3 {
            let x = bin.log10_nh_center;
            let y = bin.pol_frac_median_pct.log10();
            sx += x;
            sy += y;
            sxx += x * x;
            sxy += x * y;
            sc += 1.0;
        }
    }
    let fitted_alpha_rat = if sc >= 2.0 && (sc * sxx - sx * sx).abs() > 1.0e-9 {
        let slope = (sc * sxy - sx * sy) / (sc * sxx - sx * sx);
        (-slope).clamp(0.0, 2.0)
    } else {
        synth.alpha_rat
    };

    // 3. DCF vs ST21 vs True 3D |B| across 6 logarithmic density shells + global summary
    let mut all_idx: Vec<usize> = (0..total).filter(|&i| synth.mean_nh_cm3[i] > 0.0).collect();
    if all_idx.is_empty() {
        all_idx = (0..total).collect();
    }
    all_idx.sort_by(|&a, &b| synth.mean_nh_cm3[a].total_cmp(&synth.mean_nh_cm3[b]));

    let shell_labels = [
        "Diffuse Envelope",
        "Outer Striations",
        "Translucent Cloud",
        "Filament Wing",
        "Dense Ridge",
        "Supercritical Core",
    ];
    let n_shells = shell_labels.len();
    let mut dcf_shells = Vec::with_capacity(n_shells);

    let max_shell_len = total.div_ceil(n_shells).max(total / 2 + 1);
    let mut theta_buf = Vec::with_capacity(max_shell_len);
    let mut val_buf = Vec::with_capacity(max_shell_len);
    let sqrt_3 = 3.0_f64.sqrt();
    let inv_gauss_km = 1.0 / (GAUSS_TO_UG * KM_TO_CM);

    for (si, &label) in shell_labels.iter().enumerate() {
        let lo_i = (si * all_idx.len()) / n_shells;
        let hi_i = (((si + 1) * all_idx.len()) / n_shells)
            .max(lo_i + 1)
            .min(all_idx.len());
        let sl = &all_idx[lo_i..hi_i];
        if sl.is_empty() {
            continue;
        }
        theta_buf.clear();
        for &idx in sl {
            theta_buf.push(synth.theta_b_deg[idx].to_radians());
        }
        let dphi_rad = circular_angle_dispersion_rad(&theta_buf);
        let mid = sl.len() / 2;

        // `all_idx` is already sorted by `mean_nh_cm3`, so median is O(1) directly!
        let nh_med = synth.mean_nh_cm3[sl[mid]].max(1.0e-3);

        val_buf.clear();
        for &idx in sl {
            val_buf.push(synth.log10_nh_cm2[idx]);
        }
        let col_med = *val_buf.select_nth_unstable_by(mid, |a, b| a.total_cmp(b)).1;

        val_buf.clear();
        for &idx in sl {
            val_buf.push(synth.b_true_3d_ug[idx]);
        }
        let b3d_med = (*val_buf.select_nth_unstable_by(mid, |a, b| a.total_cmp(b)).1).max(0.1);

        val_buf.clear();
        for &idx in sl {
            val_buf.push(synth.b_true_pos_ug[idx]);
        }
        let bpos_med = (*val_buf.select_nth_unstable_by(mid, |a, b| a.total_cmp(b)).1).max(0.1);

        // Velocity dispersion scales gently with local density/Larson relation
        let shell_sigma_v = synth.sigma_v_kms * (0.85 + 0.06 * si as f64);
        let b_dcf = dcf_field_ug(nh_med, shell_sigma_v, dphi_rad, DCF_Q_FACTOR);
        let b_st21 = st21_field_ug(nh_med, shell_sigma_v, dphi_rad);

        let rho = MU_H * M_P_G * nh_med;
        let va_kms = (b3d_med * inv_gauss_km) / (4.0 * PI * rho).sqrt();
        let ma_est = (sqrt_3 * shell_sigma_v / va_kms.max(1.0e-3)).clamp(0.01, 50.0);
        // Critical mass-to-flux ratio: mu_Phi = 7.6e-21 * N(H2) / B[uG] (Crutcher 2004; N_H2 = 0.5 N_H)
        let mu_crit = (3.8e-21 * 10.0_f64.powf(col_med) / b3d_med.max(0.1)).clamp(0.001, 100.0);

        dcf_shells.push(DcfDensityShell {
            label: label.to_string(),
            log10_nh_cm3: nh_med.log10(),
            log10_nh_col_cm2: col_med,
            pixel_count: sl.len(),
            delta_phi_deg: dphi_rad.to_degrees(),
            sigma_v_kms: shell_sigma_v,
            b_dcf_ug: b_dcf,
            b_st21_ug: b_st21,
            b_true_pos_ug: bpos_med,
            b_true_3d_ug: b3d_med,
            dcf_to_true_ratio: b_dcf / b3d_med,
            st21_to_true_ratio: b_st21 / b3d_med,
            alfven_mach_est: ma_est,
            mass_to_flux_crit: mu_crit,
        });
    }

    // Global DCF / ST21 summary (median over upper 50% signal pixels)
    let sig_slice = &all_idx[all_idx.len() / 2..];
    theta_buf.clear();
    for &idx in sig_slice {
        theta_buf.push(synth.theta_b_deg[idx].to_radians());
    }
    let g_dphi = circular_angle_dispersion_rad(&theta_buf);
    let g_mid = sig_slice.len() / 2;
    let g_nh_med = sig_slice
        .get(g_mid)
        .map(|&idx| synth.mean_nh_cm3[idx])
        .unwrap_or(100.0)
        .max(1.0e-3);

    let g_col_med = if !sig_slice.is_empty() {
        val_buf.clear();
        for &idx in sig_slice {
            val_buf.push(synth.log10_nh_cm2[idx]);
        }
        *val_buf.select_nth_unstable_by(g_mid, |a, b| a.total_cmp(b)).1
    } else {
        21.7
    };

    let g_b3d_med = if !sig_slice.is_empty() {
        val_buf.clear();
        for &idx in sig_slice {
            val_buf.push(synth.b_true_3d_ug[idx]);
        }
        (*val_buf.select_nth_unstable_by(g_mid, |a, b| a.total_cmp(b)).1).max(0.1)
    } else {
        10.0
    };

    let g_bpos_med = if !sig_slice.is_empty() {
        val_buf.clear();
        for &idx in sig_slice {
            val_buf.push(synth.b_true_pos_ug[idx]);
        }
        (*val_buf.select_nth_unstable_by(g_mid, |a, b| a.total_cmp(b)).1).max(0.1)
    } else {
        8.0
    };

    let global_b_dcf_ug = dcf_field_ug(g_nh_med, synth.sigma_v_kms, g_dphi, DCF_Q_FACTOR);
    let global_b_st21_ug = st21_field_ug(g_nh_med, synth.sigma_v_kms, g_dphi);
    let g_rho = MU_H * M_P_G * g_nh_med;
    let g_va_kms = (g_b3d_med * inv_gauss_km) / (4.0 * PI * g_rho).sqrt();
    let global_alfven_mach =
        (sqrt_3 * synth.sigma_v_kms / g_va_kms.max(1.0e-3)).clamp(0.01, 50.0);
    let global_mass_to_flux_crit =
        (3.8e-21 * 10.0_f64.powf(g_col_med) / g_b3d_med.max(0.1)).clamp(0.001, 100.0);

    // 4. Stratified subsample of ~96 Zeeman B_LOS sightlines for the Crutcher (2012) B-n plane
    let max_zeeman = 96usize;
    let stride = (all_idx.len() / max_zeeman).max(1);
    let zeeman_points: Vec<ZeemanSightlinePoint> = all_idx
        .iter()
        .step_by(stride)
        .take(max_zeeman)
        .map(|&idx| {
            let nh = synth.mean_nh_cm3[idx].max(1.0e-3);
            let blos = synth.b_los_ug[idx];
            let bmax = crutcher12_b_max_ug(nh);
            let regime = if nh <= CRUTCHER12_N0_CM3 {
                "Diffuse / Sub-critical (HI)".to_string()
            } else if nh <= 1.0e4 {
                "Molecular Cloud (OH)".to_string()
            } else {
                "Dense Core / Super-critical (CN)".to_string()
            };
            ZeemanSightlinePoint {
                log10_nh_cm3: nh.log10(),
                b_los_abs_ug: blos.abs().max(0.05),
                b_los_signed_ug: blos,
                b_true_3d_ug: synth.b_true_3d_ug[idx],
                crutcher_bmax_ug: bmax,
                regime,
            }
        })
        .collect();

    HroDcfAnalysisResult {
        preset_id: synth.preset_id.clone(),
        preset_label: synth.preset_label.clone(),
        band_id: synth.band_id.clone(),
        band_label: synth.band_label.clone(),
        hro_bins,
        angle_hist,
        xi_global,
        xi_low_nh,
        xi_high_nh,
        transition_log10_nh,
        fitted_alpha_rat,
        global_delta_phi_deg: g_dphi.to_degrees(),
        global_log10_nh_cm3: g_nh_med.log10(),
        global_b_dcf_ug,
        global_b_st21_ug,
        global_b_true_pos_ug: g_bpos_med,
        global_b_true_3d_ug: g_b3d_med,
        global_dcf_ratio: global_b_dcf_ug / g_b3d_med,
        global_st21_ratio: global_b_st21_ug / g_b3d_med,
        global_alfven_mach,
        global_mass_to_flux_crit,
        dcf_shells,
        zeeman_points,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ---------------------------------------------------------------------------
// Curated Crutcher (2012) Zeeman & Planck / ALMA / SOFIA / POL-2 Benchmarks
// ---------------------------------------------------------------------------

pub fn get_dust_pol_benchmarks() -> DustPolBenchmarksBundle {
    let presets = DustPolPreset::all().iter().map(|p| p.spec()).collect();
    let bands = PolarimetricBand::all()
        .iter()
        .map(|b| BandSpecInfo {
            id: b.id().to_string(),
            label: b.label().to_string(),
            freq_ghz: b.freq_ghz(),
            wavelength_um: b.wavelength_um(),
            beam_arcsec: b.beam_arcsec(),
        })
        .collect();

    // Crutcher (2012) upper envelope from log10(n_H) = -0.5 to 7.0
    let mut crutcher_envelope = Vec::with_capacity(61);
    for i in 0..=60 {
        let log_n = -0.5 + (i as f64) * (7.5 / 60.0);
        let n = 10.0_f64.powf(log_n);
        let bmax = crutcher12_b_max_ug(n);
        // Critical mass-to-flux scaling B_crit ~ 10 uG * (n / 300)^(2/3)
        let ratio_c = (n / CRUTCHER12_N0_CM3).max(1.0e-4).cbrt();
        let b_crit = 7.5 * ratio_c * ratio_c;
        crutcher_envelope.push(CrutcherCurvePoint {
            log10_nh_cm3: log_n,
            b_max_ug: bmax,
            b_median_ug: 0.5 * bmax,
            b_crit_flux_ug: b_crit.max(0.5),
        });
    }

    // Curated HI / OH / CN Zeeman detections from Heiles & Troland (2004), Troland & Crutcher (2008),
    // Falgarone et al. (2008), and Crutcher et al. (2010, 2012).
    let zeeman_observations = vec![
        ZeemanObsPoint {
            name: "CNM HI Median (Arecibo)".into(),
            tracer: "HI 21 cm".into(),
            log10_nh_cm3: 1.50,
            b_los_ug: 6.0,
            b_los_err_ug: 1.8,
            upper_limit: false,
            citation: "Heiles & Troland (2004)".into(),
        },
        ZeemanObsPoint {
            name: "Perseus HI Cloud".into(),
            tracer: "HI 21 cm".into(),
            log10_nh_cm3: 1.85,
            b_los_ug: 8.4,
            b_los_err_ug: 2.1,
            upper_limit: false,
            citation: "Crutcher et al. (2010)".into(),
        },
        ZeemanObsPoint {
            name: "Orion Veil (HI)".into(),
            tracer: "HI 21 cm".into(),
            log10_nh_cm3: 2.30,
            b_los_ug: 9.8,
            b_los_err_ug: 2.4,
            upper_limit: false,
            citation: "Troland et al. (2016)".into(),
        },
        ZeemanObsPoint {
            name: "Taurus B1".into(),
            tracer: "OH 18 cm".into(),
            log10_nh_cm3: 3.45,
            b_los_ug: 27.0,
            b_los_err_ug: 4.0,
            upper_limit: false,
            citation: "Troland & Crutcher (2008)".into(),
        },
        ZeemanObsPoint {
            name: "L1544 Prestellar Core".into(),
            tracer: "OH 18 cm".into(),
            log10_nh_cm3: 3.60,
            b_los_ug: 11.0,
            b_los_err_ug: 2.2,
            upper_limit: false,
            citation: "Crutcher & Troland (2000)".into(),
        },
        ZeemanObsPoint {
            name: "L183 Dark Core".into(),
            tracer: "OH 18 cm".into(),
            log10_nh_cm3: 3.30,
            b_los_ug: 14.0,
            b_los_err_ug: 4.5,
            upper_limit: true,
            citation: "Troland & Crutcher (2008)".into(),
        },
        ZeemanObsPoint {
            name: "NGC 2024 (Orion B)".into(),
            tracer: "OH 18 cm".into(),
            log10_nh_cm3: 4.10,
            b_los_ug: 87.0,
            b_los_err_ug: 5.5,
            upper_limit: false,
            citation: "Crutcher et al. (1999)".into(),
        },
        ZeemanObsPoint {
            name: "S106 Molecular Cloud".into(),
            tracer: "OH 18 cm".into(),
            log10_nh_cm3: 4.35,
            b_los_ug: 210.0,
            b_los_err_ug: 25.0,
            upper_limit: false,
            citation: "Crutcher (2012)".into(),
        },
        ZeemanObsPoint {
            name: "OMC-1 (Orion A)".into(),
            tracer: "CN 3 mm".into(),
            log10_nh_cm3: 5.45,
            b_los_ug: 360.0,
            b_los_err_ug: 80.0,
            upper_limit: false,
            citation: "Crutcher et al. (1999)".into(),
        },
        ZeemanObsPoint {
            name: "DR21(OH)".into(),
            tracer: "CN 3 mm".into(),
            log10_nh_cm3: 5.80,
            b_los_ug: 710.0,
            b_los_err_ug: 120.0,
            upper_limit: false,
            citation: "Falgarone et al. (2008)".into(),
        },
        ZeemanObsPoint {
            name: "W3(OH)".into(),
            tracer: "CN 3 mm".into(),
            log10_nh_cm3: 6.10,
            b_los_ug: 1100.0,
            b_los_err_ug: 260.0,
            upper_limit: false,
            citation: "Falgarone et al. (2008)".into(),
        },
        ZeemanObsPoint {
            name: "NGC 6334I".into(),
            tracer: "CN 3 mm".into(),
            log10_nh_cm3: 5.95,
            b_los_ug: 740.0,
            b_los_err_ug: 180.0,
            upper_limit: false,
            citation: "Falgarone et al. (2008)".into(),
        },
        ZeemanObsPoint {
            name: "Sgr B2 Main".into(),
            tracer: "CN 3 mm".into(),
            log10_nh_cm3: 6.30,
            b_los_ug: 480.0,
            b_los_err_ug: 95.0,
            upper_limit: false,
            citation: "Crutcher et al. (2010)".into(),
        },
        ZeemanObsPoint {
            name: "S88B Dense Core".into(),
            tracer: "CN 3 mm".into(),
            log10_nh_cm3: 5.20,
            b_los_ug: 290.0,
            b_los_err_ug: 65.0,
            upper_limit: false,
            citation: "Falgarone et al. (2008)".into(),
        },
    ];

    let polarimetric_benchmarks = vec![
        PolarimetricObsBenchmark {
            object: "Taurus (Diffuse)".into(),
            observatory: "Planck HFI".into(),
            band: "353 GHz (850 um)".into(),
            log10_nh_cm2: 21.35,
            pol_frac_pct: 9.8,
            b_pos_ug: 22.0,
            xi_hro: 0.34,
            citation: "Planck Int. XXXV (2016)".into(),
        },
        PolarimetricObsBenchmark {
            object: "Musca Filament".into(),
            observatory: "Planck HFI".into(),
            band: "353 GHz (850 um)".into(),
            log10_nh_cm2: 21.85,
            pol_frac_pct: 6.4,
            b_pos_ug: 34.0,
            xi_hro: -0.22,
            citation: "Planck Int. XXXV (2016)".into(),
        },
        PolarimetricObsBenchmark {
            object: "Orion A (OMC-1)".into(),
            observatory: "ALMA".into(),
            band: "Band 7 (870 um)".into(),
            log10_nh_cm2: 23.10,
            pol_frac_pct: 2.9,
            b_pos_ug: 920.0,
            xi_hro: -0.44,
            citation: "Pattle et al. (2017); Chuss et al. (2019)".into(),
        },
        PolarimetricObsBenchmark {
            object: "W43-MM1 Ridge".into(),
            observatory: "ALMA".into(),
            band: "Band 6 (1.3 mm)".into(),
            log10_nh_cm2: 23.45,
            pol_frac_pct: 1.8,
            b_pos_ug: 1450.0,
            xi_hro: -0.52,
            citation: "Cortes et al. (2021)".into(),
        },
        PolarimetricObsBenchmark {
            object: "M51 Spiral Arms".into(),
            observatory: "SOFIA HAWC+".into(),
            band: "214 um (Band E)".into(),
            log10_nh_cm2: 21.40,
            pol_frac_pct: 5.2,
            b_pos_ug: 16.0,
            xi_hro: 0.28,
            citation: "Borlaff et al. (2021) SALSA".into(),
        },
        PolarimetricObsBenchmark {
            object: "M82 Starburst Outflow".into(),
            observatory: "SOFIA HAWC+".into(),
            band: "214 um (Band E)".into(),
            log10_nh_cm2: 22.05,
            pol_frac_pct: 3.7,
            b_pos_ug: 98.0,
            xi_hro: -0.18,
            citation: "Lopez-Rodriguez et al. (2021)".into(),
        },
        PolarimetricObsBenchmark {
            object: "Ophiuchus A (BISTRO)".into(),
            observatory: "JCMT POL-2".into(),
            band: "850 um".into(),
            log10_nh_cm2: 22.65,
            pol_frac_pct: 4.1,
            b_pos_ug: 310.0,
            xi_hro: -0.36,
            citation: "Kwon et al. (2018) BISTRO".into(),
        },
        PolarimetricObsBenchmark {
            object: "NGC 1333 (BISTRO)".into(),
            observatory: "JCMT POL-2".into(),
            band: "850 um".into(),
            log10_nh_cm2: 22.30,
            pol_frac_pct: 4.9,
            b_pos_ug: 185.0,
            xi_hro: -0.29,
            citation: "Doi et al. (2020) BISTRO".into(),
        },
    ];

    let bibtex_refs = dust_pol_bibtex_refs();

    DustPolBenchmarksBundle {
        presets,
        bands,
        crutcher_envelope,
        zeeman_observations,
        polarimetric_benchmarks,
        bibtex_refs,
    }
}

pub fn dust_pol_bibtex_refs() -> Vec<DustPolBibtexRef> {
    vec![
        DustPolBibtexRef {
            key: "Chandrasekhar1953".into(),
            authors: "Chandrasekhar, S. & Fermi, E.".into(),
            year: 1953,
            title: "Magnetic Fields in Spiral Arms".into(),
            journal: "ApJ, 118, 113".into(),
            bibtex: "@ARTICLE{Chandrasekhar1953,\n  author = {{Chandrasekhar}, S. and {Fermi}, E.},\n  title = \"{Magnetic Fields in Spiral Arms}\",\n  journal = {\\apj},\n  year = 1953,\n  volume = {118},\n  pages = {113},\n  doi = {10.1086/145731}\n}".into(),
        },
        DustPolBibtexRef {
            key: "LazarianHoang2007".into(),
            authors: "Lazarian, A. & Hoang, T.".into(),
            year: 2007,
            title: "Radiative torques: analytical model and basic properties".into(),
            journal: "MNRAS, 378, 910".into(),
            bibtex: "@ARTICLE{LazarianHoang2007,\n  author = {{Lazarian}, A. and {Hoang}, T.},\n  title = \"{Radiative torques: analytical model and basic properties}\",\n  journal = {\\mnras},\n  year = 2007,\n  volume = {378},\n  pages = {910},\n  doi = {10.1111/j.1365-2966.2007.11817.x}\n}".into(),
        },
        DustPolBibtexRef {
            key: "Crutcher2012".into(),
            authors: "Crutcher, R. M.".into(),
            year: 2012,
            title: "Magnetic Fields in Molecular Clouds".into(),
            journal: "ARA&A, 50, 29".into(),
            bibtex: "@ARTICLE{Crutcher2012,\n  author = {{Crutcher}, R. M.},\n  title = \"{Magnetic Fields in Molecular Clouds}\",\n  journal = {\\araa},\n  year = 2012,\n  volume = {50},\n  pages = {29},\n  doi = {10.1146/annurev-astro-081811-125514}\n}".into(),
        },
        DustPolBibtexRef {
            key: "Soler2013".into(),
            authors: "Soler, J. D., Hennebelle, P., Martin, P. G., et al.".into(),
            year: 2013,
            title: "An Imprint of Molecular Cloud Magnetization in the Morphology of the Dust Polarized Emission".into(),
            journal: "ApJ, 774, 128".into(),
            bibtex: "@ARTICLE{Soler2013,\n  author = {{Soler}, J. D. and {Hennebelle}, P. and {Martin}, P. G. and {Miville-Desch{\\^e}nes}, M.-A. and {Netterfield}, C. B. and {Fissel}, L. M.},\n  title = \"{An Imprint of Molecular Cloud Magnetization in the Morphology of the Dust Polarized Emission}\",\n  journal = {\\apj},\n  year = 2013,\n  volume = {774},\n  pages = {128},\n  doi = {10.1088/0004-637X/774/2/128}\n}".into(),
        },
        DustPolBibtexRef {
            key: "PlanckXXXV2016".into(),
            authors: "Planck Collaboration Int. XXXV".into(),
            year: 2016,
            title: "Planck intermediate results. XXXV. Probing the role of the magnetic field in the formation of structure in molecular clouds".into(),
            journal: "A&A, 586, A138".into(),
            bibtex: "@ARTICLE{PlanckXXXV2016,\n  author = {{Planck Collaboration}},\n  title = \"{Planck intermediate results. XXXV. Probing the role of the magnetic field in the formation of structure in molecular clouds}\",\n  journal = {\\aap},\n  year = 2016,\n  volume = {586},\n  pages = {A138},\n  doi = {10.1051/0004-6361/201525896}\n}".into(),
        },
        DustPolBibtexRef {
            key: "SkalidisTassis2021".into(),
            authors: "Skalidis, R. & Tassis, K.".into(),
            year: 2021,
            title: "High-accuracy estimation of magnetic field strength in the interstellar medium from dust polarization".into(),
            journal: "A&A, 647, A186".into(),
            bibtex: "@ARTICLE{SkalidisTassis2021,\n  author = {{Skalidis}, R. and {Tassis}, K.},\n  title = \"{High-accuracy estimation of magnetic field strength in the interstellar medium from dust polarization}\",\n  journal = {\\aap},\n  year = 2021,\n  volume = {647},\n  pages = {A186},\n  doi = {10.1051/0004-6361/202039779}\n}".into(),
        },
    ]
}

// ---------------------------------------------------------------------------
// Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

fn csv_escape(s: &str) -> String {
    if s.contains(',') || s.contains('"') || s.contains('\n') || s.contains('\r') {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

pub fn format_dust_pol_csv(synth: &DustPolSynthResult, hro: &HroDcfAnalysisResult) -> String {
    let mut out = String::with_capacity(4096);
    let _ = writeln!(
        out,
        "section,label,log10_nh_col_cm2,log10_nh_cm3,xi_hro,xi_err,pol_frac_pct,rat_model_pct,delta_phi_deg,b_dcf_ug,b_st21_ug,b_true_3d_ug,b_los_ug"
    );
    let _ = writeln!(
        out,
        "SUMMARY,{},{:.4},{:.4},{:.4},0.0000,{:.4},{:.4},{:.3},{:.3},{:.3},{:.3},{:.3}",
        csv_escape(&format!("{} ({})", synth.preset_label, synth.band_label)),
        0.5 * (synth.log10_nh_min + synth.log10_nh_max),
        hro.global_log10_nh_cm3,
        hro.xi_global,
        synth.pol_frac_median_pct,
        synth.p0_intrinsic * 100.0,
        hro.global_delta_phi_deg,
        hro.global_b_dcf_ug,
        hro.global_b_st21_ug,
        hro.global_b_true_3d_ug,
        synth.b_los_abs_max_ug,
    );
    for (i, b) in hro.hro_bins.iter().enumerate() {
        let _ = writeln!(
            out,
            "HRO_BIN,bin_{},{:.4},,{:.4},{:.4},{:.4},{:.4},,,,,",
            i + 1,
            b.log10_nh_center,
            b.xi,
            b.xi_err,
            b.pol_frac_median_pct,
            b.rat_model_pct
        );
    }
    for s in &hro.dcf_shells {
        let _ = writeln!(
            out,
            "DCF_SHELL,{},{:.4},{:.4},,,,,{:.3},{:.3},{:.3},{:.3},",
            csv_escape(&s.label),
            s.log10_nh_col_cm2,
            s.log10_nh_cm3,
            s.delta_phi_deg,
            s.b_dcf_ug,
            s.b_st21_ug,
            s.b_true_3d_ug
        );
    }
    for (i, z) in hro.zeeman_points.iter().enumerate() {
        let _ = writeln!(
            out,
            "ZEEMAN_LOS,los_{},,{:.4},,,,,,,,{:.3},{:.3}",
            i + 1,
            z.log10_nh_cm3,
            z.b_true_3d_ug,
            z.b_los_signed_ug
        );
    }
    out
}

pub fn format_dust_pol_apj_latex(synth: &DustPolSynthResult, hro: &HroDcfAnalysisResult) -> String {
    let mut out = String::with_capacity(2048);
    let _ = writeln!(out, "\\begin{{deluxetable*}}{{lrrrrrrrr}}");
    let _ = writeln!(out, "\\tabletypesize{{\\scriptsize}}");
    let _ = writeln!(out, "\\tablewidth{{0pt}}");
    let _ = writeln!(
        out,
        "\\tablecaption{{Multi-Band Dust Polarization, DCF, and Skalidis--Tassis (ST21) Magnetic Field Diagnostics: {} ({}) \\label{{tab:dust_pol_dcf}}}}",
        synth.preset_label.replace('&', "\\&"),
        synth.band_label.replace('&', "\\&")
    );
    let _ = writeln!(out, "\\tablehead{{");
    let _ = writeln!(
        out,
        "  \\colhead{{Density Shell}} & \\colhead{{$\\log_{{10}} n_H$}} & \\colhead{{$\\log_{{10}} N_H$}} & \\colhead{{$\\delta\\phi$}} & \\colhead{{$B_{{\\rm DCF}}$}} & \\colhead{{$B_{{\\rm ST21}}$}} & \\colhead{{$|\\mathbf{{B}}_{{\\rm true}}|$}} & \\colhead{{$B_{{\\rm ST21}}/B_{{\\rm true}}$}} & \\colhead{{$\\mu_\\Phi/\\mu_{{\\rm crit}}$}} \\\\"
    );
    let _ = writeln!(
        out,
        "  \\colhead{{}} & \\colhead{{($\\mathrm{{cm}}^{{-3}}$)}} & \\colhead{{($\\mathrm{{cm}}^{{-2}}$)}} & \\colhead{{(deg)}} & \\colhead{{($\\mu\\mathrm{{G}}$)}} & \\colhead{{($\\mu\\mathrm{{G}}$)}} & \\colhead{{($\\mu\\mathrm{{G}}$)}} & \\colhead{{}} & \\colhead{{}}"
    );
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "\\startdata");
    for s in &hro.dcf_shells {
        let _ = writeln!(
            out,
            "  {} & {:.2} & {:.2} & {:.1} & {:.1} & {:.1} & {:.1} & {:.2} & {:.2} \\\\",
            s.label,
            s.log10_nh_cm3,
            s.log10_nh_col_cm2,
            s.delta_phi_deg,
            s.b_dcf_ug,
            s.b_st21_ug,
            s.b_true_3d_ug,
            s.st21_to_true_ratio,
            s.mass_to_flux_crit
        );
    }
    let _ = writeln!(out, "\\hline");
    let _ = writeln!(
        out,
        "  Global ($\\xi_{{\\rm HRO}}={:.2}$, $\\log_{{10}} N_{{H,\\rm trans}}={:.2}$) & {:.2} & {:.2} & {:.1} & {:.1} & {:.1} & {:.1} & {:.2} & {:.2} \\\\",
        hro.xi_global,
        hro.transition_log10_nh,
        hro.global_log10_nh_cm3,
        0.5 * (synth.log10_nh_min + synth.log10_nh_max),
        hro.global_delta_phi_deg,
        hro.global_b_dcf_ug,
        hro.global_b_st21_ug,
        hro.global_b_true_3d_ug,
        hro.global_st21_ratio,
        hro.global_mass_to_flux_crit
    );
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(
        out,
        "\\tablecomments{{Synthesized at $\\nu = {:.0}\\,\\mathrm{{GHz}}$ ($\\lambda = {:.0}\\,\\mu\\mathrm{{m}}$) with $p_0 = {:.2}$, RAT slope $\\alpha_p = {:.2}$, $T_d = {:.1}\\,\\mathrm{{K}}$, and $\\sigma_v = {:.2}\\,\\mathrm{{km\\,s^{{-1}}}}$. Classical DCF uses $Q_{{\\rm DCF}} = 0.5$ \\citep{{Ostriker2001}}; ST21 follows \\citet{{SkalidisTassis2021}}.}}",
        synth.freq_ghz,
        synth.wavelength_um,
        synth.p0_intrinsic,
        synth.alpha_rat,
        synth.t_dust_k,
        synth.sigma_v_kms
    );
    let _ = writeln!(out, "\\end{{deluxetable*}}");
    out
}

pub fn format_dust_pol_bibtex() -> String {
    dust_pol_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

// ---------------------------------------------------------------------------
// Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_uniform_bfield_exact_stokes_recovery() {
        // Test arbitrary E-vector polarization angles psi and inclinations gamma.
        // E-vector angle psi => B_POS angle theta_B = psi + pi/2.
        let nu_hz = 353.0e9;
        let p0 = 0.15;
        let dl_cm = 0.05 * PC_TO_CM;

        for &psi_deg in &[-63.5_f64, -22.0, 0.0, 17.25, 38.7, 74.0] {
            for &gamma_deg in &[30.0_f64, 60.0, 90.0] {
                let psi = psi_deg.to_radians();
                let theta_b = psi + FRAC_PI_2;
                let gamma = gamma_deg.to_radians();
                let b_mag = 50.0;
                let b_pos = b_mag * gamma.sin();
                let bu = b_pos * theta_b.cos();
                let bv = b_pos * theta_b.sin();
                let blos = b_mag * gamma.cos();

                let samples: Vec<LosDustSample> = (0..16)
                    .map(|_| LosDustSample {
                        nh_cm3: 200.0,
                        td_k: 20.0,
                        bu_ug: bu,
                        bv_ug: bv,
                        blos_ug: blos,
                        dl_cm,
                    })
                    .collect();

                // Set alpha_rat = 0.0 to test exact analytical Stokes without RAT attenuation
                let out = integrate_stokes_los(&samples, nu_hz, p0, 0.0, 1.0e21);
                let expected_p = p0 * gamma.sin().powi(2);
                let expected_q_over_i = expected_p * (2.0 * psi).cos();
                let expected_u_over_i = expected_p * (2.0 * psi).sin();

                let q_over_i = out.stokes_q_mjy_sr / out.stokes_i_mjy_sr;
                let u_over_i = out.stokes_u_mjy_sr / out.stokes_i_mjy_sr;

                assert!(
                    (q_over_i - expected_q_over_i).abs() < 1.0e-12,
                    "Q/I mismatch at psi={psi_deg}, gamma={gamma_deg}: got {q_over_i}, expected {expected_q_over_i}"
                );
                assert!(
                    (u_over_i - expected_u_over_i).abs() < 1.0e-12,
                    "U/I mismatch at psi={psi_deg}, gamma={gamma_deg}: got {u_over_i}, expected {expected_u_over_i}"
                );
                assert!(
                    (out.pol_frac - expected_p).abs() < 1.0e-12,
                    "p mismatch: got {}, expected {expected_p}",
                    out.pol_frac
                );
                let expected_chi = wrap_axial_rad(psi);
                let chi_diff = wrap_axial_rad(out.chi_rad - expected_chi).abs();
                assert!(
                    chi_diff < 1.0e-9,
                    "chi recovery error {chi_diff} rad at psi={psi_deg}"
                );
                let expected_tb = wrap_axial_rad(theta_b);
                let tb_diff = wrap_axial_rad(out.theta_b_rad - expected_tb).abs();
                assert!(
                    tb_diff < 1.0e-9,
                    "theta_B recovery error {tb_diff} rad at psi={psi_deg}"
                );
            }
        }
    }

    #[test]
    fn test_hro_parallel_vs_perpendicular_synthetic_striations() {
        // Horizontal striations: N_H varies along Y (grad N_H along Y), iso-N_H contours along X.
        // Case 1: B_POS along X (theta_B = 0) => parallel to striations => phi = 0 deg => xi = +1.0 > 0.
        let mut angles_par = Vec::new();
        for _ in 0..64 {
            let phi = hro_relative_angle_deg(0.0, 0.0, 1.0).unwrap();
            angles_par.push(phi);
        }
        let (xi_par, _, f_c_par, f_e_par) = compute_hro_xi(&angles_par);
        assert!(
            (xi_par - 1.0).abs() < 1.0e-12 && f_c_par > 0.99 && f_e_par < 1.0e-9,
            "Parallel striations must give xi = +1.0, got {xi_par}"
        );

        // Case 2: B_POS along Y (theta_B = pi/2) => perpendicular to striations => phi = 90 deg => xi = -1.0 < 0.
        let mut angles_perp = Vec::new();
        for _ in 0..64 {
            let phi = hro_relative_angle_deg(FRAC_PI_2, 0.0, 1.0).unwrap();
            angles_perp.push(phi);
        }
        let (xi_perp, _, f_c_perp, f_e_perp) = compute_hro_xi(&angles_perp);
        assert!(
            (xi_perp + 1.0).abs() < 1.0e-12 && f_e_perp > 0.99 && f_c_perp < 1.0e-9,
            "Perpendicular filament must give xi = -1.0, got {xi_perp}"
        );

        // Full preset HRO must capture the physical parallel (low N_H) -> perpendicular (high N_H) transition
        let req = DustPolRequest {
            map_size: 48,
            los_steps: 20,
            ..DustPolRequest::from_preset(DustPolPreset::OrionAAlma)
        };
        let synth = synthesize_dust_polarization(None, &req);
        let hro = compute_hro_and_dcf(&synth);
        assert!(
            hro.xi_low_nh > hro.xi_high_nh,
            "Expected HRO transition xi_low_nh ({}) > xi_high_nh ({})",
            hro.xi_low_nh,
            hro.xi_high_nh
        );
        assert!(
            hro.xi_low_nh > 0.0 && hro.xi_high_nh < 0.0,
            "Expected parallel low-N_H (xi={}) and perpendicular high-N_H (xi={})",
            hro.xi_low_nh,
            hro.xi_high_nh
        );
    }

    #[test]
    fn test_dcf_and_st21_exact_analytical_formulas() {
        let nh = 1.0e4_f64;
        let sigma_v_kms = 1.2_f64;
        let dphi_rad = 15.0_f64.to_radians();
        let rho = MU_H * M_P_G * nh;
        let sigma_cms = sigma_v_kms * KM_TO_CM;

        let expected_dcf = 0.5 * (4.0 * PI * rho).sqrt() * (sigma_cms / dphi_rad) * GAUSS_TO_UG;
        let expected_st21 = (2.0 * PI * rho).sqrt() * (sigma_cms / dphi_rad.sqrt()) * GAUSS_TO_UG;

        let got_dcf = dcf_field_ug(nh, sigma_v_kms, dphi_rad, DCF_Q_FACTOR);
        let got_st21 = st21_field_ug(nh, sigma_v_kms, dphi_rad);

        assert!((got_dcf - expected_dcf).abs() / expected_dcf < 1.0e-12);
        assert!((got_st21 - expected_st21).abs() / expected_st21 < 1.0e-12);
        // Exact analytical ratio: B_DCF / B_ST21 = (0.5 * sqrt(2)) / sqrt(dphi) = 1 / sqrt(2 * dphi)
        let ratio = got_dcf / got_st21;
        let expected_ratio = 1.0 / (2.0 * dphi_rad).sqrt();
        assert!(
            (ratio - expected_ratio).abs() < 1.0e-12,
            "DCF/ST21 ratio mismatch: got {ratio}, expected {expected_ratio}"
        );
    }

    #[test]
    fn test_crutcher12_scaling_and_exporters() {
        assert!((crutcher12_b_max_ug(10.0) - 10.0).abs() < 1.0e-12);
        assert!((crutcher12_b_max_ug(300.0) - 10.0).abs() < 1.0e-12);

        let b1 = crutcher12_b_max_ug(3.0e3);
        let b2 = crutcher12_b_max_ug(3.0e5);
        let slope = (b2 / b1).log10() / (3.0e5_f64 / 3.0e3_f64).log10();
        assert!(
            (slope - 0.65).abs() < 1.0e-12,
            "Crutcher+12 slope must be exactly 0.65, got {slope}"
        );

        let req = DustPolRequest {
            map_size: 32,
            los_steps: 16,
            ..DustPolRequest::from_preset(DustPolPreset::Planck353Cloud)
        };
        let synth = synthesize_dust_polarization(None, &req);
        let hro = compute_hro_and_dcf(&synth);
        let csv = format_dust_pol_csv(&synth, &hro);
        let tex = format_dust_pol_apj_latex(&synth, &hro);
        let bib = format_dust_pol_bibtex();
        assert!(csv.contains("SUMMARY,"));
        assert!(csv.contains("HRO_BIN,"));
        assert!(csv.contains("DCF_SHELL,"));
        assert!(csv.contains("ZEEMAN_LOS,"));
        assert!(tex.contains("\\begin{deluxetable*}"));
        assert!(bib.contains("SkalidisTassis2021"));
        assert!(bib.contains("Crutcher2012"));
    }

    #[test]
    fn test_rat_alignment_efficiency_handles_nan_inputs_without_panic() {
        assert_eq!(rat_alignment_efficiency(f64::NAN, 1.0e22, 1.0e21, 0.5), 0.0);
        assert_eq!(rat_alignment_efficiency(f64::NAN, 1.0e22, 1.0e21, 0.0), 0.0);
        assert_eq!(
            rat_alignment_efficiency(0.15, 1.0e22, 1.0e21, f64::NAN),
            0.15
        );
        assert_eq!(
            rat_alignment_efficiency(0.15, f64::NAN, 1.0e21, 0.5),
            0.15 * (1.0_f64 + (1.0 / 1.0e21_f64).powi(2)).powf(-0.25)
        );
        // Normal valid case matches analytic formula
        let got = rat_alignment_efficiency(0.20, 1.0e22, 1.0e21, 0.6);
        let expected = 0.20 * (1.0_f64 + 100.0).powf(-0.3);
        assert!((got - expected).abs() < 1e-12);
    }

    #[test]
    fn dust_pol_batch8_planck_ctx_and_preset_parity() {
        // 1. Verify PlanckNuContext::b_nu matches planck_b_nu_cgs to <= 1e-12 across bands & temperatures
        for &nu in &[1.0e11_f64, 3.53e11, 8.5e11, 1.9e12] {
            let ctx = PlanckNuContext::new(nu);
            for &td in &[8.0_f64, 15.0, 25.0, 50.0, 80.0] {
                let fast = ctx.b_nu(td);
                let exact = planck_b_nu_cgs(nu, td);
                assert!(
                    (fast - exact).abs() <= 1e-12 * exact.abs().max(1e-30),
                    "Planck mismatch at nu={nu}, T={td}: fast={fast} vs exact={exact}"
                );
            }
        }

        // 2. Verify integrate_stokes_los_with_ctx matches integrate_stokes_los to <= 1e-12
        let samples = vec![
            LosDustSample {
                nh_cm3: 350.0,
                td_k: 16.0,
                bu_ug: 18.0,
                bv_ug: 7.0,
                blos_ug: 5.0,
                dl_cm: 0.2 * PC_TO_CM,
            },
            LosDustSample {
                nh_cm3: 1200.0,
                td_k: 12.5,
                bu_ug: -12.0,
                bv_ug: 22.0,
                blos_ug: -9.0,
                dl_cm: 0.2 * PC_TO_CM,
            },
        ];
        let nu = 353.0e9;
        let ref_out = integrate_stokes_los(&samples, nu, 0.20, 0.55, 1.0e21);
        let ctx_out = integrate_stokes_los_with_ctx(
            &samples,
            &PlanckNuContext::new(nu),
            0.20,
            0.55,
            1.0e21,
        );
        assert!((ctx_out.stokes_i_mjy_sr - ref_out.stokes_i_mjy_sr).abs() <= 1e-12 * ref_out.stokes_i_mjy_sr.abs().max(1.0));
        assert!((ctx_out.stokes_q_mjy_sr - ref_out.stokes_q_mjy_sr).abs() <= 1e-12 * ref_out.stokes_q_mjy_sr.abs().max(1.0));
        assert!((ctx_out.stokes_u_mjy_sr - ref_out.stokes_u_mjy_sr).abs() <= 1e-12 * ref_out.stokes_u_mjy_sr.abs().max(1.0));

        // 3. Verify snapshot-mode coarse-grid upsampling produces identical pixels across repeated runs
        let snap = GasSnapshot::generate_synthetic_cgm(256, 77);
        let req = DustPolRequest {
            preset: DustPolPreset::ActiveSnapshot,
            map_size: 80,
            ..DustPolRequest::from_preset(DustPolPreset::ActiveSnapshot)
        };
        let s1 = synthesize_dust_polarization(Some(&snap), &req);
        let s2 = synthesize_dust_polarization(Some(&snap), &req);
        assert_eq!(s1.stokes_i_mjy_sr, s2.stokes_i_mjy_sr);
        assert_eq!(s1.stokes_q_mjy_sr, s2.stokes_q_mjy_sr);
        assert_eq!(s1.stokes_u_mjy_sr, s2.stokes_u_mjy_sr);
        assert!(s1.stokes_i_mjy_sr.iter().any(|&v| v > 0.0));
    }

    #[test]
    fn test_deposit_snapshot_for_dust_parallel_parity_and_phases() {
        // 1. Precomputed const phase tables must match turbulent_field_3d bit-for-bit
        for &(x, y, z) in &[(-0.7, 0.25, 0.9), (0.15, -0.8, 0.0), (0.6, 0.4, -0.5)] {
            let t_const = turbulent_field_3d_with_phases(x, y, z, &TURB_PHASES_5699);
            let t_dyn = turbulent_field_3d(x, y, z, 5699);
            assert_eq!(t_const, t_dyn);
            let t_const2 = turbulent_field_3d_with_phases(x, y, z, &TURB_PHASES_5677);
            let t_dyn2 = turbulent_field_3d(x, y, z, 5677);
            assert_eq!(t_const2, t_dyn2);
        }

        // 2. Parallel deposition with explicit B-field must match sequential reference <= 1e-12
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(6_000)).unwrap();
        let n_cells = snap.len();
        snap.bx_ug = (0..n_cells).map(|i| ((i % 17) as f32 - 8.0) * 0.75).collect();
        snap.by_ug = (0..n_cells).map(|i| ((i % 13) as f32 - 6.0) * 0.60).collect();
        snap.bz_ug = (0..n_cells).map(|i| ((i % 11) as f32 - 5.0) * 0.85).collect();

        let req = DustPolRequest::from_preset(DustPolPreset::ActiveSnapshot);
        let n = 24usize;
        let grid_b = deposit_snapshot_for_dust(&snap, n, &req);
        assert!(grid_b.used_true_bfield);

        // Re-run sequentially for reference
        let total = n * n * n;
        let half_kpc = (grid_b.box_size_pc / KPC_TO_PC) * 0.5;
        let [cx, cy, cz] = snap.effective_center_kpc();
        let inv_span = 1.0 / (2.0 * half_kpc);
        let nf = n as f64;
        let mut w_sum = vec![0.0_f64; total];
        let mut nh_acc = vec![0.0_f64; total];
        let mut td_acc = vec![0.0_f64; total];
        let mut bx_acc = vec![0.0_f64; total];
        let mut by_acc = vec![0.0_f64; total];
        let mut bz_acc = vec![0.0_f64; total];
        let has_dust = snap.has_dust();
        for i in 0..snap.len() {
            let ux = (snap.x_kpc[i] as f64 - cx + half_kpc) * inv_span;
            let uy = (snap.y_kpc[i] as f64 - cy + half_kpc) * inv_span;
            let uz = (snap.z_kpc[i] as f64 - cz + half_kpc) * inv_span;
            if !(0.0..1.0).contains(&ux) || !(0.0..1.0).contains(&uy) || !(0.0..1.0).contains(&uz) {
                continue;
            }
            let ix = ((ux * nf) as usize).min(n - 1);
            let iy = ((uy * nf) as usize).min(n - 1);
            let iz = ((uz * nf) as usize).min(n - 1);
            let idx = (iz * n + iy) * n + ix;
            let nh = snap.nh_cm3[i] as f64;
            if !nh.is_finite() || nh <= 0.0 {
                continue;
            }
            let t_gas = snap.temp_k.get(i).copied().map(|t| (t as f64).max(10.0)).unwrap_or(100.0);
            let dust_w = if has_dust {
                let d = snap.dust_msun[i] as f64;
                if !d.is_finite() || d <= 0.0 {
                    continue;
                }
                d
            } else {
                let mass = snap.mass_msun.get(i).copied().map(|m| (m as f64).max(1.0e-6)).unwrap_or(1.0);
                let cold_factor = if t_gas <= 3.0e4 {
                    1.0
                } else if t_gas >= 1.0e6 {
                    0.0
                } else {
                    (3.0e4 / t_gas).powf(1.5)
                };
                if cold_factor <= 0.0 {
                    continue;
                }
                mass * cold_factor
            };
            let td_cell = (req.t_dust_k * (0.85 + 0.15 * (t_gas / 100.0).clamp(0.2, 5.0).powf(0.15)))
                .clamp(9.0, 75.0);
            w_sum[idx] += dust_w;
            nh_acc[idx] += dust_w * nh;
            td_acc[idx] += dust_w * td_cell;
            bx_acc[idx] += dust_w * snap.bx_ug[i] as f64;
            by_acc[idx] += dust_w * snap.by_ug[i] as f64;
            bz_acc[idx] += dust_w * snap.bz_ug[i] as f64;
        }
        for idx in 0..total {
            if w_sum[idx] > 0.0 {
                let inv = 1.0 / w_sum[idx];
                let nh_ref = (nh_acc[idx] * inv).max(0.0);
                let td_ref = (td_acc[idx] * inv).clamp(8.0, 80.0);
                let bx_ref = bx_acc[idx] * inv;
                let by_ref = by_acc[idx] * inv;
                let bz_ref = bz_acc[idx] * inv;
                assert!((grid_b.nh_cm3[idx] - nh_ref).abs() <= 1e-12 * nh_ref.abs().max(1.0));
                assert!((grid_b.td_k[idx] - td_ref).abs() <= 1e-12 * td_ref.abs().max(1.0));
                assert!((grid_b.bx_ug[idx] - bx_ref).abs() <= 1e-12 * bx_ref.abs().max(1.0));
                assert!((grid_b.by_ug[idx] - by_ref).abs() <= 1e-12 * by_ref.abs().max(1.0));
                assert!((grid_b.bz_ug[idx] - bz_ref).abs() <= 1e-12 * bz_ref.abs().max(1.0));
            } else {
                assert_eq!(grid_b.nh_cm3[idx], 0.0);
                assert_eq!(grid_b.bx_ug[idx], 0.0);
                assert_eq!(grid_b.by_ug[idx], 0.0);
                assert_eq!(grid_b.bz_ug[idx], 0.0);
            }
        }

        // 3. Fallback B-field (!has_b) preserves exact per-particle fallback B-field deposition <= 1e-12
        snap.bx_ug.clear();
        snap.by_ug.clear();
        snap.bz_ug.clear();
        let grid_nob = deposit_snapshot_for_dust(&snap, n, &req);
        assert!(!grid_nob.used_true_bfield);

        let inc = req.inclination_deg.to_radians();
        let mut fb_bx_acc = vec![0.0_f64; total];
        let mut fb_by_acc = vec![0.0_f64; total];
        let mut fb_bz_acc = vec![0.0_f64; total];
        for i in 0..snap.len() {
            let ux = (snap.x_kpc[i] as f64 - cx + half_kpc) * inv_span;
            let uy = (snap.y_kpc[i] as f64 - cy + half_kpc) * inv_span;
            let uz = (snap.z_kpc[i] as f64 - cz + half_kpc) * inv_span;
            if !(0.0..1.0).contains(&ux) || !(0.0..1.0).contains(&uy) || !(0.0..1.0).contains(&uz) {
                continue;
            }
            let ix = ((ux * nf) as usize).min(n - 1);
            let iy = ((uy * nf) as usize).min(n - 1);
            let iz = ((uz * nf) as usize).min(n - 1);
            let idx = (iz * n + iy) * n + ix;
            let nh = snap.nh_cm3[i] as f64;
            if !nh.is_finite() || nh <= 0.0 {
                continue;
            }
            let t_gas = snap.temp_k.get(i).copied().map(|t| (t as f64).max(10.0)).unwrap_or(100.0);
            let dust_w = if has_dust {
                let d = snap.dust_msun[i] as f64;
                if !d.is_finite() || d <= 0.0 {
                    continue;
                }
                d
            } else {
                let mass = snap.mass_msun.get(i).copied().map(|m| (m as f64).max(1.0e-6)).unwrap_or(1.0);
                let cold_factor = if t_gas <= 3.0e4 {
                    1.0
                } else if t_gas >= 1.0e6 {
                    0.0
                } else {
                    (3.0e4 / t_gas).powf(1.5)
                };
                if cold_factor <= 0.0 {
                    continue;
                }
                mass * cold_factor
            };
            let rx = ux * 2.0 - 1.0;
            let ry = uy * 2.0 - 1.0;
            let rz = uz * 2.0 - 1.0;
            let b_mag = crutcher12_b_max_ug(nh) * 0.45;
            let phi = ry.atan2(rx);
            let t = turbulent_field_3d(rx, ry, rz, 5699);
            let amp_t = b_mag * req.alfven_mach * 0.42;
            fb_bx_acc[idx] += dust_w * (b_mag * inc.sin() * (-phi.sin() * 0.65 + 0.75) + amp_t * t[0]);
            fb_by_acc[idx] += dust_w * (b_mag * inc.sin() * (phi.cos() * 0.65) + amp_t * t[1]);
            fb_bz_acc[idx] += dust_w * (b_mag * inc.cos() * (0.7 + 0.3 * rz) + amp_t * t[2]);
        }
        for idx in 0..total {
            assert!((grid_nob.nh_cm3[idx] - grid_b.nh_cm3[idx]).abs() <= 1e-12 * grid_b.nh_cm3[idx].abs().max(1.0));
            assert!((grid_nob.td_k[idx] - grid_b.td_k[idx]).abs() <= 1e-12 * grid_b.td_k[idx].abs().max(1.0));
            if w_sum[idx] > 0.0 {
                let inv = 1.0 / w_sum[idx];
                let bx_ref = fb_bx_acc[idx] * inv;
                let by_ref = fb_by_acc[idx] * inv;
                let bz_ref = fb_bz_acc[idx] * inv;
                assert!((grid_nob.bx_ug[idx] - bx_ref).abs() <= 1e-12 * bx_ref.abs().max(1.0));
                assert!((grid_nob.by_ug[idx] - by_ref).abs() <= 1e-12 * by_ref.abs().max(1.0));
                assert!((grid_nob.bz_ug[idx] - bz_ref).abs() <= 1e-12 * bz_ref.abs().max(1.0));
            }
        }
    }

    #[test]
    fn batch13_polarimetric_lic_hann_table_and_percentile_parity() {
        let size = 32usize;
        let total = size * size;
        let theta: Vec<f64> = (0..total)
            .map(|i| {
                let x = (i % size) as f64 - 16.0;
                let y = (i / size) as f64 - 16.0;
                y.atan2(x)
            })
            .collect();
        let lic_a = compute_polarimetric_lic(&theta, size, 16);
        let lic_b = compute_polarimetric_lic(&theta, size, 16);
        assert_eq!(lic_a, lic_b);
        assert_eq!(lic_a.len(), total);
        assert!(lic_a.iter().all(|v| v.is_finite() && *v >= 0.0 && *v <= 1.0));
        let min_v = lic_a.iter().copied().fold(f64::INFINITY, f64::min);
        let max_v = lic_a.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        assert!(max_v - min_v > 0.5, "LIC contrast stretch should span [0, 1]");
    }

    #[test]
    fn batch42_dust_pol_golden_parity() {
        // 1. Exact Stokes LOS parity against direct uncancelled formula
        let samples = vec![
            LosDustSample { nh_cm3: 420.0, td_k: 18.5, bu_ug: 14.0, bv_ug: -9.5, blos_ug: 6.2, dl_cm: 1.5e17 },
            LosDustSample { nh_cm3: 1850.0, td_k: 14.2, bu_ug: -5.3, bv_ug: 22.1, blos_ug: -11.4, dl_cm: 1.5e17 },
            LosDustSample { nh_cm3: 85.0, td_k: 24.0, bu_ug: 4.1, bv_ug: 3.7, blos_ug: 2.0, dl_cm: 1.5e17 },
        ];
        let nu_hz = 353.0e9;
        let out = integrate_stokes_los(&samples, nu_hz, 0.15, 0.52, 10.0_f64.powf(21.7));
        let nh_col: f64 = samples.iter().map(|s| s.nh_cm3 * s.dl_cm).sum();
        let p_eff = rat_alignment_efficiency(0.15, nh_col, 10.0_f64.powf(21.7), 0.52);
        let kappa_mu_mp = dust_opacity_cgs(nu_hz) * MU_H * M_P_G;
        let (mut ref_i, mut ref_q, mut ref_u) = (0.0, 0.0, 0.0);
        for s in &samples {
            let d_i = kappa_mu_mp * s.nh_cm3 * planck_b_nu_cgs(nu_hz, s.td_k) * s.dl_cm;
            let b_pos_sq = s.bu_ug * s.bu_ug + s.bv_ug * s.bv_ug;
            let b_tot_sq = b_pos_sq + s.blos_ug * s.blos_ug;
            let sin2_g = b_pos_sq / b_tot_sq;
            let cos2_tb = (s.bu_ug * s.bu_ug - s.bv_ug * s.bv_ug) / b_pos_sq;
            let sin2_tb = (2.0 * s.bu_ug * s.bv_ug) / b_pos_sq;
            ref_i += d_i;
            ref_q += p_eff * d_i * (-cos2_tb) * sin2_g;
            ref_u += p_eff * d_i * (-sin2_tb) * sin2_g;
        }
        ref_i *= CGS_TO_MJY_SR;
        ref_q *= CGS_TO_MJY_SR;
        ref_u *= CGS_TO_MJY_SR;
        assert!((out.stokes_i_mjy_sr - ref_i).abs() <= 1e-12 * ref_i.abs().max(1.0));
        assert!((out.stokes_q_mjy_sr - ref_q).abs() <= 1e-12 * ref_q.abs().max(1.0));
        assert!((out.stokes_u_mjy_sr - ref_u).abs() <= 1e-12 * ref_u.abs().max(1.0));

        // 2. Crutcher B_crit cbrt^2 parity vs powf(2/3)
        let bench = get_dust_pol_benchmarks();
        for pt in &bench.crutcher_envelope {
            let n = 10.0_f64.powf(pt.log10_nh_cm3);
            let ref_crit = (7.5 * (n / CRUTCHER12_N0_CM3).max(1.0e-4).powf(2.0 / 3.0)).max(0.5);
            assert!(
                (pt.b_crit_flux_ug - ref_crit).abs() <= 1e-12 * ref_crit.abs().max(1.0),
                "b_crit mismatch at log_n={}: got {}, ref {}",
                pt.log10_nh_cm3,
                pt.b_crit_flux_ug,
                ref_crit
            );
        }

        // 3. Full synthesize + HRO/DCF determinism and finiteness across Fire2SpiralHawc
        let mut req = DustPolRequest::from_preset(DustPolPreset::Fire2SpiralHawc);
        req.map_size = 32;
        req.los_steps = 16;
        let synth = synthesize_dust_polarization(None, &req);
        let hro = compute_hro_and_dcf(&synth);
        assert_eq!(hro.hro_bins.len(), 10);
        assert_eq!(hro.dcf_shells.len(), 6);
        assert!(hro.global_b_dcf_ug.is_finite() && hro.global_b_dcf_ug > 0.0);
        assert!(hro.global_b_st21_ug.is_finite() && hro.global_b_st21_ug > 0.0);
    }

    #[test]
    fn test_sparse_cgm_igm_empty_voxels_no_filler_and_dust_msun() {
        // Sparse IGM/CGM snapshot with low-density cells should never inject 0.05 cm^-3 / 3 uG filler.
        let mut snap = GasSnapshot::generate_synthetic_igm(32, 911);
        snap.nh_cm3.fill(1.0e-5);
        snap.bx_ug.fill(0.02);
        snap.by_ug.fill(0.0);
        snap.bz_ug.fill(0.0);
        let req = DustPolRequest {
            map_size: 32,
            ..DustPolRequest::from_preset(DustPolPreset::ActiveSnapshot)
        };
        let grid = deposit_snapshot_for_dust(&snap, 32, &req);
        let empty_count = grid.nh_cm3.iter().filter(|&&v| v == 0.0).count();
        assert!(
            empty_count > (grid.nh_cm3.len() * 9) / 10,
            "sparse snapshot should leave empty voxels at 0.0, got {empty_count}/{}",
            grid.nh_cm3.len()
        );
        for idx in 0..grid.nh_cm3.len() {
            if grid.nh_cm3[idx] == 0.0 {
                assert_eq!(grid.bx_ug[idx], 0.0);
                assert_eq!(grid.by_ug[idx], 0.0);
                assert_eq!(grid.bz_ug[idx], 0.0);
            } else {
                assert!(
                    (grid.nh_cm3[idx] - 1.0e-5).abs() < 1.0e-10,
                    "occupied voxel density should remain 1e-5, got {}",
                    grid.nh_cm3[idx]
                );
                assert!((grid.bx_ug[idx] - 0.02).abs() < 1.0e-6);
            }
        }

        let synth = synthesize_dust_polarization(Some(&snap), &req);
        assert_eq!(synth.preset_id, "active_snapshot");
        assert!(synth.mean_nh_cm3.contains(&0.0));
        assert!(
            synth.mean_nh_cm3.iter().copied().fold(0.0_f64, f64::max) < 1.0e-3,
            "sparse IGM snapshot must not acquire 0.05 cm^-3 filler"
        );
        assert!(
            synth.b_true_3d_ug.iter().copied().fold(0.0_f64, f64::max) < 0.05,
            "sparse IGM snapshot must not acquire ~3 uG filler"
        );

        // Explicit dust_msun = 0.0 suppresses dust emission in dust-free / hot cells.
        let mut dust_snap = snap.clone();
        dust_snap.dust_msun = vec![0.0_f32; dust_snap.len()];
        let dust_free_synth = synthesize_dust_polarization(Some(&dust_snap), &req);
        assert!(
            dust_free_synth.stokes_i_mjy_sr.iter().all(|&v| v == 0.0),
            "zero dust_msun must produce zero dust Stokes I"
        );

        // Without dust_msun, hot T > 1e6 K plasma must not emit spurious dust.
        let mut hot_snap = snap.clone();
        hot_snap.dust_msun.clear();
        hot_snap.temp_k = vec![2.0e6_f32; hot_snap.len()];
        let hot_synth = synthesize_dust_polarization(Some(&hot_snap), &req);
        assert!(
            hot_synth.stokes_i_mjy_sr.iter().all(|&v| v == 0.0),
            ">1e6 K hot plasma without dust_msun must not emit spurious dust"
        );
    }

    #[test]
    fn test_active_snapshot_adaptive_n_rat_and_fallback_preset_labeling() {
        // 1. None or empty snapshot falls back cleanly to Planck353Cloud in both synth and HRO/DCF.
        let req = DustPolRequest {
            map_size: 32,
            los_steps: 16,
            ..DustPolRequest::from_preset(DustPolPreset::ActiveSnapshot)
        };
        let fb_none = synthesize_dust_polarization(None, &req);
        assert_eq!(fb_none.preset_id, "planck_353_cloud");
        assert_eq!(fb_none.preset_label, DustPolPreset::Planck353Cloud.label());
        let hro_none = compute_hro_and_dcf(&fb_none);
        assert_eq!(hro_none.preset_id, "planck_353_cloud");

        let mut empty_snap = GasSnapshot::generate_synthetic_cgm(4, 1);
        empty_snap.x_kpc.clear();
        empty_snap.y_kpc.clear();
        empty_snap.z_kpc.clear();
        empty_snap.nh_cm3.clear();
        let fb_empty = synthesize_dust_polarization(Some(&empty_snap), &req);
        assert_eq!(fb_empty.preset_id, "planck_353_cloud");

        // 2. ActiveSnapshot with low-column CGM snapshot uses adaptive n_rat_cm2 != 10^21.7
        // and compute_hro_and_dcf evaluates rat_model_pct at that exact n_rat_cm2.
        let snap = GasSnapshot::generate_synthetic_cgm(512, 42);
        let synth = synthesize_dust_polarization(Some(&snap), &req);
        assert_eq!(synth.preset_id, "active_snapshot");
        assert!(
            (synth.n_rat_cm2 - 10.0_f64.powf(21.7)).abs() > 1.0e20,
            "expected adaptive n_rat_cm2 on synthetic CGM to differ from static 10^21.7, got {}",
            synth.n_rat_cm2
        );
        let hro = compute_hro_and_dcf(&synth);
        assert!(!hro.hro_bins.is_empty());
        let sin2_100 = synth.inclination_deg.to_radians().sin().powi(2) * 100.0;
        for bin in &hro.hro_bins {
            let expected = rat_alignment_efficiency(
                synth.p0_intrinsic,
                10.0_f64.powf(bin.log10_nh_center),
                synth.n_rat_cm2,
                synth.alpha_rat,
            ) * sin2_100;
            assert!(
                (bin.rat_model_pct - expected).abs() <= 1.0e-12 * expected.max(1.0),
                "rat_model_pct mismatch: got {}, expected {expected}",
                bin.rat_model_pct
            );
        }
    }

    #[test]
    fn test_zero_bfield_sightline_and_slice_axis_parity() {
        // B = 0 sightlines yield I > 0, Q = U = p = 0, finite angles.
        let samples = vec![LosDustSample {
            nh_cm3: 150.0,
            td_k: 18.0,
            bu_ug: 0.0,
            bv_ug: 0.0,
            blos_ug: 0.0,
            dl_cm: 0.1 * PC_TO_CM,
        }];
        let out = integrate_stokes_los(&samples, 353.0e9, 0.15, 0.0, 1.0e21);
        assert!(out.stokes_i_mjy_sr > 0.0);
        assert_eq!(out.stokes_q_mjy_sr, 0.0);
        assert_eq!(out.stokes_u_mjy_sr, 0.0);
        assert_eq!(out.pol_frac, 0.0);
        assert!(out.chi_rad.is_finite() && out.theta_b_rad.is_finite());

        // SliceAxis::X and SliceAxis::Y produce finite, distinct projections matching axis labels.
        for axis in [SliceAxis::X, SliceAxis::Y, SliceAxis::Z] {
            let req = DustPolRequest {
                axis,
                map_size: 32,
                los_steps: 16,
                ..DustPolRequest::from_preset(DustPolPreset::OrionAAlma)
            };
            let synth = synthesize_dust_polarization(None, &req);
            assert_eq!(synth.axis, axis.id());
            assert_eq!(synth.axis_label, axis.plane_label());
            assert!(synth.stokes_i_mjy_sr.iter().all(|v| v.is_finite() && *v > 0.0));
            assert!(synth.pol_frac.iter().all(|v| v.is_finite() && *v >= 0.0 && *v <= 1.0));
            let hro = compute_hro_and_dcf(&synth);
            assert!(hro.global_b_st21_ug.is_finite() && hro.global_b_st21_ug > 0.0);
        }
    }
}
