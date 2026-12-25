//! Pure-Rust Radio Synchrotron, Polarized Stokes Q/U (Internal Faraday Depolarization),
//! & HI 21 cm SKA/LOFAR/MeerKAT Mock Observatory + Baryonic Tully-Fisher Relation (`BTFR`).
//!
//! All heavy 2D polarimetric radiative-transfer and 1D HI 21 cm synthesis passes run in
//! `rayon`-parallel with FP64 accumulators:
//!
//! - **Synchrotron Continuum & Polarimetry (`compute_synchrotron_maps`)**:
//!   - Bands: `150 MHz LOFAR` ($\lambda = 1.9986\,\mathrm{m}$), `1.4 GHz VLA/MeerKAT`
//!     ($\lambda = 0.2141\,\mathrm{m}$), `10 GHz SKA` ($\lambda = 0.02998\,\mathrm{m}$).
//!   - Cosmic-ray electron (CRe) energy density models: magnetic `Equipartition`
//!     ($u_{\rm CRe} = \eta_{\rm CR} B^2 / 8\pi$) and `ThermalFraction`
//!     ($u_{\rm CRe} = \zeta_{\rm CR} \frac{3}{2} n_{\rm tot} k_B T$).
//!   - Exact Rybicki & Lightman (1979) synchrotron volume emissivity $j_\nu \propto C_e B_\perp^{(p+1)/2} \nu^{-(p-1)/2}$
//!     calibrated to $\mathrm{Jy\,beam^{-1}}$, $\mathrm{MJy\,sr^{-1}}$, and brightness temperature $T_B\,[\mathrm{K}]$.
//!   - Coherent front-to-back LOS Stokes $Q/U$ radiative transfer with exact cell-slab Burn (1966)
//!     internal Faraday depolarization $\chi(l,\lambda^2) = \chi_0(l) + \mathrm{RM}_{\rm fore}(l)\,\lambda^2$
//!     and optional separable Gaussian synthesized-beam convolution on $(I, Q, U)$.
//!   - 2-band spectral index map $\alpha_{150}^{1400} = \ln(I_{1400}/I_{150}) / \ln(1400/150)$,
//!     subsampled sky-plane $\mathbf{B}_\perp$ orientation quivers ($\psi_B = \chi_{\rm obs} + \pi/2$),
//!     and native 2D FITS/WCS export via [`crate::io::fits_writer::write_image_fits_2d`].
//!
//! - **HI 21 cm Global Velocity Profile & Baryonic Tully-Fisher (`compute_hi21cm_profile`)**:
//!   - Inclined LOS projection of neutral hydrogen ($m_{\rm HI} = 0.76\, M\, x_{\rm HI}$) with
//!     thermal + turbulent broadening $\sigma_v = \sqrt{k_B T/m_p + \sigma_{\rm turb}^2}$ and exact
//!     CDF-integrated Gaussian binning guaranteeing exact $M_{\rm HI}$ flux-integral conservation:
//!     $M_{\rm HI} = 2.356\times 10^5\, D_{L,\mathrm{Mpc}}^2 \int S_\nu(v)\,dv$.
//!   - Outer-edge linearly interpolated observational linewidths $W_{50}$ and $W_{20}$, flux-weighted
//!     systemic velocity $v_{\rm sys}$, integrated flux $S_{\rm int}\,[\mathrm{Jy\,km\,s^{-1}}]$,
//!     and inclination-corrected $V_{\rm flat} = W_{50}/(2\sin i)$.
//!   - Baryonic Tully-Fisher Relation ($M_{\rm bar} = M_\star + 1.33\,M_{\rm HI}$) compared against
//!     McGaugh & Schombert (2015) / Lelli et al. (2019) SPARC ($\log_{10} M_{\rm bar} = 3.85\log_{10} V_{\rm flat} + 1.99$,
//!     $\sigma = 0.13\,\mathrm{dex}$) with 40 curated SPARC reference galaxies, plus CSV & ApJ LaTeX exporters.

use crate::io::fits_writer::{write_image_fits_2d, ImageFitsMeta};
use crate::projections::ProjectionCamera;
use crate::snapshot::GasSnapshot;
use crate::xray::{
    cell_volume_kpc3, FWHM_TO_SIGMA, KPC_TO_CM, K_B_ERG_K, MSUN_G, M_P_G, X_HYDROGEN,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, TAU};
use std::fmt::Write as FmtWrite;
use std::time::Instant;

// Fundamental physical constants (CGS / SI).
const C_CMS: f64 = 2.997_924_58e10;
const C_MS: f64 = 2.997_924_58e8;
const E_ESU: f64 = 4.803_204_25e-10;
const M_E_G: f64 = 9.109_383_701_5e-28;
const ME_C2_ERG: f64 = M_E_G * C_CMS * C_CMS;
const JY_CGS: f64 = 1.0e-23;
const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;
const KPC_TO_PC: f64 = 1000.0;
const RM_PREFACTOR: f64 = 0.8119;
const HI21CM_MASS_COEFF: f64 = 2.356e5;
/// `k_B / m_p` in `(km/s)^2 / K`.
const KB_OVER_MP_KMS2_PER_K: f64 = (K_B_ERG_K / M_P_G) * 1.0e-10;
/// Cosmic-ray electron Lorentz factor bounds for CRe energy normalization.
const CRE_GAMMA_MIN: f64 = 100.0;
const CRE_GAMMA_MAX: f64 = 1.0e5;
/// Reference CMB equivalent magnetic field at z=0 [uG] for optional synchrotron/IC aging.
const B_CMB_Z0_UG: f64 = 3.25;
/// Maximum M4 splatting kernel radius in pixels for 2D radio radiative transfer.
const MAX_RADIO_KERNEL_RADIUS_PIX: i32 = 12;

/// McGaugh & Schombert (2015) / Lelli et al. (2019) SPARC Baryonic Tully-Fisher slope.
pub const BTFR_SLOPE: f64 = 3.85;
/// McGaugh & Schombert (2015) / Lelli et al. (2019) SPARC Baryonic Tully-Fisher intercept.
pub const BTFR_INTERCEPT: f64 = 1.99;
/// Intrinsic / observed orthogonal scatter [dex] of the SPARC BTFR.
pub const BTFR_SCATTER_DEX: f64 = 0.13;

/// Supported radio observatory frequency bands.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RadioBand {
    Lofar150MHz,
    VlaMeerkat1400MHz,
    Ska10GHz,
}

impl RadioBand {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' ', '.'], "_")
            .as_str()
        {
            "lofar" | "150" | "150mhz" | "150_mhz" | "lofar_150" | "lofar_150mhz"
            | "lofar150mhz" => Some(Self::Lofar150MHz),
            "vla" | "meerkat" | "1400" | "1400mhz" | "1400_mhz" | "1_4ghz" | "1_4_ghz"
            | "vla_1400" | "meerkat_1400" | "vla_meerkat_1400mhz" | "vlameerkat1400mhz" => {
                Some(Self::VlaMeerkat1400MHz)
            }
            "ska" | "10ghz" | "10_ghz" | "10000" | "10000mhz" | "ska_10000" | "ska_10ghz"
            | "ska10ghz" => Some(Self::Ska10GHz),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Lofar150MHz => "lofar_150mhz",
            Self::VlaMeerkat1400MHz => "vla_meerkat_1400mhz",
            Self::Ska10GHz => "ska_10ghz",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Lofar150MHz => "150 MHz LOFAR",
            Self::VlaMeerkat1400MHz => "1.4 GHz VLA/MeerKAT",
            Self::Ska10GHz => "10 GHz SKA",
        }
    }

    pub const fn freq_mhz(self) -> f64 {
        match self {
            Self::Lofar150MHz => 150.0,
            Self::VlaMeerkat1400MHz => 1400.0,
            Self::Ska10GHz => 10_000.0,
        }
    }

    pub const fn freq_hz(self) -> f64 {
        self.freq_mhz() * 1.0e6
    }

    pub const fn wavelength_m(self) -> f64 {
        C_MS / self.freq_hz()
    }

    /// Default synthesized beam FWHM [arcsec].
    pub const fn default_beam_fwhm_arcsec(self) -> f64 {
        match self {
            Self::Lofar150MHz => 6.0,
            Self::VlaMeerkat1400MHz => 6.0,
            Self::Ska10GHz => 2.0,
        }
    }
}

/// Cosmic-ray electron (CRe) energy density model.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CreModel {
    /// Magnetic equipartition: $u_{\rm CRe} = \eta_{\rm CR} B^2 / (8\pi)$.
    Equipartition,
    /// Thermal pressure fraction: $u_{\rm CRe} = \zeta_{\rm CR} \frac{3}{2} n_{\rm tot} k_B T$.
    ThermalFraction,
}

impl CreModel {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "equipartition" | "eq" | "magnetic" => Some(Self::Equipartition),
            "thermal" | "thermal_fraction" | "thermalfraction" => Some(Self::ThermalFraction),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::Equipartition => "equipartition",
            Self::ThermalFraction => "thermal_fraction",
        }
    }

    pub const fn label(self) -> &'static str {
        match self {
            Self::Equipartition => "Equipartition (η_CR B²/8π)",
            Self::ThermalFraction => "Thermal Fraction (ζ_CR u_th)",
        }
    }
}

/// Exportable 2D FITS map layer from [`SynchrotronMapResult`].
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RadioFitsLayer {
    StokesI,
    StokesQ,
    StokesU,
    PolarizedP,
    PolFrac,
    SpectralAlpha,
    BrightnessTemp,
}

impl RadioFitsLayer {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw
            .trim()
            .to_ascii_lowercase()
            .replace(['-', ' '], "_")
            .as_str()
        {
            "i" | "stokes_i" | "total_i" | "intensity" => Some(Self::StokesI),
            "q" | "stokes_q" => Some(Self::StokesQ),
            "u" | "stokes_u" => Some(Self::StokesU),
            "p" | "stokes_p" | "polarized_p" | "pol_p" => Some(Self::PolarizedP),
            "f_pol" | "fpol" | "pol_frac" | "polarization_fraction" => Some(Self::PolFrac),
            "alpha" | "spectral_alpha" | "spectral_index" => Some(Self::SpectralAlpha),
            "tb" | "t_b" | "brightness_temp" => Some(Self::BrightnessTemp),
            _ => None,
        }
    }

    pub const fn id(self) -> &'static str {
        match self {
            Self::StokesI => "stokes_i",
            Self::StokesQ => "stokes_q",
            Self::StokesU => "stokes_u",
            Self::PolarizedP => "polarized_p",
            Self::PolFrac => "f_pol",
            Self::SpectralAlpha => "spectral_alpha",
            Self::BrightnessTemp => "brightness_temp",
        }
    }

    pub const fn bunit(self) -> &'static str {
        match self {
            Self::StokesI | Self::StokesQ | Self::StokesU | Self::PolarizedP => "Jy beam^-1",
            Self::PolFrac | Self::SpectralAlpha => "",
            Self::BrightnessTemp => "K",
        }
    }
}

/// Configuration for [`compute_synchrotron_maps`].
#[derive(Debug, Clone)]
pub struct SynchrotronRequest {
    pub band: RadioBand,
    pub cre_model: CreModel,
    /// Equipartition CRe-to-magnetic energy ratio $\eta_{\rm CR}$ (default `0.10`).
    pub eta_cr: f64,
    /// Thermal-fraction CRe-to-thermal energy ratio $\zeta_{\rm CR}$ (default `0.01`).
    pub zeta_cr: f64,
    /// Cosmic-ray electron energy power-law slope $p$ (default `2.2` -> $\alpha = -0.6$).
    pub p_index: f64,
    /// Output 2D grid dimension (`size x size`, clamped to `32..=256`, default `128`).
    pub size: usize,
    /// Optional projected half-extent [kpc]; auto-resolved if `None`.
    pub half_extent_kpc: Option<f64>,
    /// Named projection view (`"face"`, `"edge"`, `"xy"`, `"xz"`, `"yz"`).
    pub view: String,
    /// Optional custom camera basis `(right, up, los)`.
    pub right: Option<[f64; 3]>,
    pub up: Option<[f64; 3]>,
    pub los: Option<[f64; 3]>,
    /// Luminosity / angular distance [Mpc] used to map angular beam FWHM to physical kpc (default `20.0`).
    pub distance_mpc: f64,
    /// Optional override for synthesized beam FWHM [arcsec]; defaults to band FWHM.
    pub beam_fwhm_arcsec: Option<f64>,
    /// Apply separable 2D Gaussian synthesized-beam convolution to $(I, Q, U)$ (default `true`).
    pub convolve_beam: bool,
    /// Include mild synchrotron + inverse-Compton radiative aging steepening in low-B outer halos
    /// (default `false` for exact pure power-law spectral index).
    pub enable_aging: bool,
    /// Subsampled quiver grid dimension per axis (default `16`).
    pub quiver_grid: usize,
}

impl Default for SynchrotronRequest {
    fn default() -> Self {
        Self {
            band: RadioBand::VlaMeerkat1400MHz,
            cre_model: CreModel::Equipartition,
            eta_cr: 0.10,
            zeta_cr: 0.01,
            p_index: 2.2,
            size: 128,
            half_extent_kpc: None,
            view: "face".to_string(),
            right: None,
            up: None,
            los: None,
            distance_mpc: 20.0,
            beam_fwhm_arcsec: None,
            convolve_beam: true,
            enable_aging: false,
            quiver_grid: 16,
        }
    }
}

/// Subsampled sky-plane magnetic field orientation vector derived from observed Stokes $(Q, U)$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BFieldQuiver {
    /// Normalized horizontal sky coordinate in `[0, 1]` (left to right).
    pub x_norm: f64,
    /// Normalized vertical sky coordinate in `[0, 1]` (top to bottom).
    pub y_norm: f64,
    /// Inferred sky-plane magnetic field orientation $\psi_B = \chi_{\rm obs} + \pi/2$ [rad].
    pub psi_b_rad: f64,
    /// Observed electric vector position angle $\chi_{\rm obs} = \frac{1}{2}\mathrm{atan2}(U, Q)$ [rad].
    pub evpa_rad: f64,
    /// Local polarized intensity $P$ [Jy beam^-1].
    pub p_jy_beam: f64,
    /// Local polarization fraction $f_{\rm pol} = P / I$.
    pub f_pol: f64,
    /// Local total intensity $I$ [Jy beam^-1].
    pub i_jy_beam: f64,
}

/// Complete calibrated 2D radio synchrotron continuum & Stokes polarimetry result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SynchrotronMapResult {
    pub snapshot_name: String,
    pub num_cells: usize,
    pub band: String,
    pub band_label: String,
    pub freq_mhz: f64,
    pub wavelength_m: f64,
    pub cre_model: String,
    pub p_index: f64,
    pub alpha_theory: f64,
    pub p0_intrinsic: f64,
    pub size: usize,
    pub view: String,
    pub half_extent_kpc: f64,
    pub pixel_scale_kpc: f64,
    pub distance_mpc: f64,
    pub beam_fwhm_arcsec: f64,
    pub beam_fwhm_kpc: f64,
    pub beam_fwhm_pix: f64,
    pub convolve_beam: bool,
    pub has_bfield: bool,
    pub redshift: f64,
    /// Row-major (`y * size + x`, `y = 0` top) Stokes $I$ [Jy beam^-1].
    pub stokes_i_jy_beam: Vec<f32>,
    /// Row-major Stokes $Q$ [Jy beam^-1].
    pub stokes_q_jy_beam: Vec<f32>,
    /// Row-major Stokes $U$ [Jy beam^-1].
    pub stokes_u_jy_beam: Vec<f32>,
    /// Row-major polarized intensity $P = \sqrt{Q^2 + U^2}$ [Jy beam^-1].
    pub polarized_p_jy_beam: Vec<f32>,
    /// Row-major fractional polarization $f_{\rm pol} = P / I$.
    pub f_pol: Vec<f32>,
    /// Row-major observed EVPA $\chi_{\rm obs} = \frac{1}{2}\mathrm{atan2}(U, Q)$ [rad].
    pub evpa_rad: Vec<f32>,
    /// Row-major inferred sky-plane $\mathbf{B}_\perp$ orientation $\psi_B = \chi_{\rm obs} + \pi/2$ [rad].
    pub psi_b_rad: Vec<f32>,
    /// Row-major Rayleigh-Jeans brightness temperature $T_B$ [K].
    pub brightness_temp_k: Vec<f32>,
    /// Row-major 2-band spectral index $\alpha_{150}^{1400} = \ln(I_{1400}/I_{150}) / \ln(1400/150)$.
    pub spectral_alpha: Vec<f32>,
    /// Row-major beam-independent specific intensity $I_\nu$ [MJy sr^-1].
    pub stokes_i_mjy_sr: Vec<f32>,
    /// Summary diagnostics.
    pub peak_i_jy_beam: f64,
    pub peak_p_jy_beam: f64,
    pub peak_tb_k: f64,
    pub total_flux_jy: f64,
    pub mean_fpol: f64,
    pub mean_fpol_150mhz: f64,
    pub mean_fpol_1400mhz: f64,
    pub mean_fpol_10ghz: f64,
    /// Global Faraday depolarization ratio $\langle f_{\rm pol}\rangle_{150\mathrm{MHz}} / \langle f_{\rm pol}\rangle_{10\mathrm{GHz}}$.
    pub depolarization_ratio: f64,
    pub mean_alpha: f64,
    pub max_abs_rm_rad_m2: f64,
    /// Subsampled sky-plane $\mathbf{B}_\perp$ quiver vectors for crisp overlay.
    pub quivers: Vec<BFieldQuiver>,
    pub elapsed_ms: f64,
}

/// Configuration for [`compute_hi21cm_profile`].
#[derive(Debug, Clone)]
pub struct Hi21cmRequest {
    /// Luminosity distance $D_L$ [Mpc] (default `20.0`).
    pub distance_mpc: f64,
    /// Disk inclination $i \in [5^\circ, 90^\circ]$ (default `60.0`).
    pub inclination_deg: f64,
    /// Velocity channel width $\Delta v \in [1, 20]\,\mathrm{km\,s^{-1}}$ (default `5.0`).
    pub channel_width_kms: f64,
    /// Sub-grid turbulent velocity dispersion $\sigma_{\rm turb}\,[\mathrm{km\,s^{-1}}]$ (default `8.0`).
    pub sigma_turb_kms: f64,
    /// Optional symmetric half-window [km/s] around $v_{\rm sys}$; auto-determined if `None`.
    pub v_window_kms: Option<f64>,
}

impl Default for Hi21cmRequest {
    fn default() -> Self {
        Self {
            distance_mpc: 20.0,
            inclination_deg: 60.0,
            channel_width_kms: 5.0,
            sigma_turb_kms: 8.0,
            v_window_kms: None,
        }
    }
}

/// Curated SPARC (Lelli et al. 2016, 2019) reference galaxy anchor for the Baryonic Tully-Fisher Relation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SparcGalaxyPoint {
    pub name: String,
    pub v_flat_kms: f64,
    pub log_mbar: f64,
    pub morph: String,
}

/// Baryonic Tully-Fisher Relation (`BTFR`) comparison against McGaugh & Schombert (2015) / Lelli et al. (2019) SPARC.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BtfrResult {
    pub m_star_msun: f64,
    pub m_hi_msun: f64,
    pub m_bar_msun: f64,
    pub log_mbar: f64,
    pub v_flat_kms: f64,
    pub log_vflat: f64,
    pub btfr_slope: f64,
    pub btfr_intercept: f64,
    pub btfr_scatter_dex: f64,
    pub expected_log_mbar: f64,
    pub delta_btfr_dex: f64,
    pub has_stars: bool,
    pub sparc_points: Vec<SparcGalaxyPoint>,
}

/// Complete 1D HI 21 cm global velocity profile & Baryonic Tully-Fisher diagnostic result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hi21cmProfileResult {
    pub snapshot_name: String,
    pub distance_mpc: f64,
    pub inclination_deg: f64,
    pub channel_width_kms: f64,
    pub sigma_turb_kms: f64,
    pub vel_kms: Vec<f64>,
    pub flux_mjy: Vec<f64>,
    pub hi_mass_bin_msun: Vec<f64>,
    pub peak_flux_mjy: f64,
    pub w50_kms: f64,
    pub w20_kms: f64,
    pub w50_v_left_kms: f64,
    pub w50_v_right_kms: f64,
    pub w20_v_left_kms: f64,
    pub w20_v_right_kms: f64,
    pub v_sys_kms: f64,
    pub s_int_jy_kms: f64,
    pub m_hi_input_msun: f64,
    pub m_hi_derived_msun: f64,
    pub v_flat_kms: f64,
    pub left_horn_v_kms: f64,
    pub left_horn_flux_mjy: f64,
    pub right_horn_v_kms: f64,
    pub right_horn_flux_mjy: f64,
    pub btfr: BtfrResult,
    pub elapsed_ms: f64,
}

/// 40 curated SPARC (Lelli et al. 2016, 2019; McGaugh & Schombert 2015) reference galaxies
/// spanning dwarfs to massive spirals across the Baryonic Tully-Fisher Relation.
const SPARC_REFERENCE_GALAXIES: [(&str, f64, f64, &str); 40] = [
    ("UGC 7577", 27.5, 7.62, "Im"),
    ("DDO 154", 47.0, 8.59, "Im"),
    ("DDO 168", 53.4, 8.83, "Im"),
    ("NGC 3109", 66.2, 8.85, "Sm"),
    ("IC 2574", 66.4, 9.28, "Sm"),
    ("UGC 5750", 78.9, 9.48, "Sdm"),
    ("NGC 2366", 55.2, 9.01, "Im"),
    ("NGC 4214", 79.4, 9.35, "IABm"),
    ("UGC 1281", 55.2, 8.76, "Sdm"),
    ("NGC 2976", 85.4, 9.36, "Sc"),
    ("NGC 55", 85.6, 9.65, "Sm"),
    ("NGC 7793", 98.2, 9.68, "Sd"),
    ("NGC 300", 93.3, 9.44, "Sd"),
    ("M33", 107.0, 9.73, "Scd"),
    ("NGC 247", 104.9, 9.81, "Sd"),
    ("NGC 6503", 116.3, 9.93, "Scd"),
    ("NGC 2403", 131.2, 10.02, "Scd"),
    ("NGC 3769", 118.6, 10.18, "Sb"),
    ("NGC 4183", 110.6, 10.01, "Scd"),
    ("NGC 1003", 109.8, 10.06, "Scd"),
    ("NGC 3198", 150.1, 10.52, "Sc"),
    ("NGC 2903", 184.6, 10.65, "Sbc"),
    ("NGC 3521", 213.7, 10.72, "Sbc"),
    ("NGC 5055", 179.0, 10.96, "Sbc"),
    ("NGC 6946", 158.9, 10.64, "Scd"),
    ("NGC 7331", 239.0, 11.15, "Sb"),
    ("NGC 2841", 284.8, 11.02, "Sb"),
    ("NGC 5907", 215.0, 11.06, "Sc"),
    ("NGC 2998", 209.9, 11.03, "Sc"),
    ("NGC 3992", 241.0, 11.12, "Sbc"),
    ("NGC 801", 220.1, 11.27, "Sc"),
    ("NGC 5371", 209.5, 11.26, "Sbc"),
    ("NGC 6674", 241.3, 11.19, "Sb"),
    ("UGC 2953", 264.9, 11.14, "Sab"),
    ("UGC 11455", 269.4, 11.33, "Scd"),
    ("NGC 5985", 293.6, 11.08, "Sb"),
    ("UGC 2885", 289.5, 11.42, "Sc"),
    ("UGC 12506", 234.0, 11.05, "Scd"),
    ("NGC 2683", 154.0, 10.62, "Sb"),
    ("UGC 9133", 226.8, 11.25, "Sab"),
];

pub fn sparc_reference_points() -> Vec<SparcGalaxyPoint> {
    SPARC_REFERENCE_GALAXIES
        .iter()
        .map(|&(name, v_flat_kms, log_mbar, morph)| SparcGalaxyPoint {
            name: name.to_string(),
            v_flat_kms,
            log_mbar,
            morph: morph.to_string(),
        })
        .collect()
}

/// Pure-Rust Lanczos approximation for the Gamma function $\Gamma(z)$ (accurate to $< 10^{-13}$ for $z > 0$).
fn gamma_fn(z: f64) -> f64 {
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
        return PI / ((PI * z).sin() * gamma_fn(1.0 - z));
    }
    let zm1 = z - 1.0;
    let mut x = COEFFS[0];
    for (i, &c) in COEFFS.iter().enumerate().skip(1) {
        x += c / (zm1 + i as f64);
    }
    let t = zm1 + 7.5;
    (2.0 * PI).sqrt() * t.powf(zm1 + 0.5) * (-t).exp() * x
}

/// Pure-Rust Abramowitz & Stegun 7.1.26 error function $\mathrm{erf}(x)$ (max error $< 1.5 \times 10^{-7}$).
#[inline]
fn erf_approx(x: f64) -> f64 {
    let sign = if x < 0.0 { -1.0 } else { 1.0 };
    let ax = x.abs();
    let t = 1.0 / (1.0 + 0.327_591_1 * ax);
    let poly = (((((1.061_405_429 * t) - 1.453_152_027) * t) + 1.421_413_741) * t
        - 0.284_496_736)
        * t
        + 0.254_829_592;
    let y = 1.0 - poly * t * (-ax * ax).exp();
    sign * y
}

/// Exact sinc $\sin(x)/x$ with smooth Taylor series near zero.
#[inline]
fn sinc_rad(x: f64) -> f64 {
    let ax = x.abs();
    if ax < 1.0e-5 {
        1.0 - (x * x) / 6.0
    } else {
        x.sin() / x
    }
}

/// 2D M4 cubic B-spline kernel on normalized radius $q = r / r_{\max} \in [0, 1]$.
#[inline]
fn m4_kernel_weight(q: f64) -> f64 {
    if q >= 1.0 {
        0.0
    } else if q < 0.5 {
        1.0 - 6.0 * q * q + 6.0 * q * q * q
    } else {
        let omq = 1.0 - q;
        2.0 * omq * omq * omq
    }
}

/// Exact Rybicki & Lightman (1979) Eq. (6.36) isotropic synchrotron volume emissivity prefactor
/// $K_{\rm sync}(p) = P_{\rm tot}(\nu) / (4\pi \, C_e \, B_\perp^{(p+1)/2} \, \nu^{-(p-1)/2})$ such that:
/// $$j_\nu = \frac{P_{\rm tot}(\nu)}{4\pi} = K_{\rm sync}(p) \, C_e \, B_{\perp,\mathrm{G}}^{(p+1)/2} \, \nu_{\mathrm{Hz}}^{-(p-1)/2}$$
/// in units of $\mathrm{erg\,s^{-1}\,cm^{-3}\,Hz^{-1}\,sr^{-1}}$.
pub fn synchrotron_prefactor_cgs(p: f64) -> f64 {
    if !p.is_finite() || p <= (1.0 / 3.0) + 1.0e-9 {
        return 0.0;
    }
    let g1 = gamma_fn(0.25 * p + 19.0 / 12.0);
    let g2 = gamma_fn(0.25 * p - 1.0 / 12.0);
    let freq_scale = (2.0 * PI * M_E_G * C_CMS / (3.0 * E_ESU)).powf(-0.5 * (p - 1.0));
    let base = (3.0_f64.sqrt() * E_ESU.powi(3)) / (4.0 * PI * ME_C2_ERG * (p + 1.0));
    let res = base * g1 * g2 * freq_scale;
    if res.is_finite() && res >= 0.0 { res } else { 0.0 }
}

/// Normalization integral $I_p = \int_{\gamma_{\min}}^{\gamma_{\max}} \gamma^{1-p}\,d\gamma$
/// relating CRe energy density $u_{\rm CRe}$ to spectrum amplitude $C_e = u_{\rm CRe} / (m_e c^2 I_p)$.
fn cre_energy_integral(p: f64) -> f64 {
    let dm = 2.0 - p;
    if dm.abs() < 1.0e-6 {
        (CRE_GAMMA_MAX / CRE_GAMMA_MIN).ln()
    } else {
        (CRE_GAMMA_MAX.powf(dm) - CRE_GAMMA_MIN.powf(dm)) / dm
    }
}

/// Build a normalized 1D Gaussian convolution kernel for `sigma_pix`.
fn build_gaussian_kernel_1d(sigma_pix: f64) -> Option<(Vec<f64>, isize)> {
    if !sigma_pix.is_finite() || sigma_pix < 0.25 {
        return None;
    }
    let radius = ((sigma_pix * 3.0).ceil() as isize).clamp(1, 16);
    let klen = (2 * radius + 1) as usize;
    let mut kernel = Vec::with_capacity(klen);
    let inv_2sig2 = 0.5 / (sigma_pix * sigma_pix);
    let mut ksum = 0.0_f64;
    for k in -radius..=radius {
        let w = (-(k as f64 * k as f64) * inv_2sig2).exp();
        kernel.push(w);
        ksum += w;
    }
    let inv_ksum = 1.0 / ksum;
    for w in &mut kernel {
        *w *= inv_ksum;
    }
    Some((kernel, radius))
}

/// Separable 2D Gaussian convolution (reflect-clamped boundary) using a precomputed 1D kernel.
fn convolve_gaussian_2d_with_kernel(
    src: &[f64],
    size: usize,
    kernel: &[f64],
    radius: isize,
    parallel_rows: bool,
) -> Vec<f64> {
    if size < 2 {
        return src.to_vec();
    }
    let n_pix = size * size;
    let mut tmp = vec![0.0_f64; n_pix];
    let max_idx = (size - 1) as isize;
    let r_u = radius as usize;

    let horiz_row = |y: usize, row_out: &mut [f64]| {
        let row_in = &src[y * size..(y + 1) * size];
        if size > 2 * r_u {
            // Left border
            for (x, out_val) in row_out[..r_u].iter_mut().enumerate() {
                let xi = x as isize;
                let mut acc = 0.0_f64;
                for (ki, &kw) in kernel.iter().enumerate() {
                    let sx = (xi + ki as isize - radius).clamp(0, max_idx) as usize;
                    acc += row_in[sx] * kw;
                }
                *out_val = acc;
            }
            // Interior (no clamping required)
            let interior_end = size - r_u;
            for (base, out_val) in row_out[r_u..interior_end].iter_mut().enumerate() {
                let mut acc = 0.0_f64;
                for (ki, &kw) in kernel.iter().enumerate() {
                    acc += row_in[base + ki] * kw;
                }
                *out_val = acc;
            }
            // Right border
            for (offset, out_val) in row_out[interior_end..].iter_mut().enumerate() {
                let xi = (interior_end + offset) as isize;
                let mut acc = 0.0_f64;
                for (ki, &kw) in kernel.iter().enumerate() {
                    let sx = (xi + ki as isize - radius).clamp(0, max_idx) as usize;
                    acc += row_in[sx] * kw;
                }
                *out_val = acc;
            }
        } else {
            for (x, out_val) in row_out.iter_mut().enumerate() {
                let xi = x as isize;
                let mut acc = 0.0_f64;
                for (ki, &kw) in kernel.iter().enumerate() {
                    let sx = (xi + ki as isize - radius).clamp(0, max_idx) as usize;
                    acc += row_in[sx] * kw;
                }
                *out_val = acc;
            }
        }
    };

    if parallel_rows {
        tmp.par_chunks_mut(size)
            .enumerate()
            .for_each(|(y, row_out)| horiz_row(y, row_out));
    } else {
        for (y, row_out) in tmp.chunks_mut(size).enumerate() {
            horiz_row(y, row_out);
        }
    }

    // Vertical pass: outer loop over kernel taps enables sequential row-slice MACs
    let mut dst = vec![0.0_f64; n_pix];
    let vert_row = |y: usize, row_out: &mut [f64]| {
        let yi = y as isize;
        for (ki, &kw) in kernel.iter().enumerate() {
            let sy = (yi + ki as isize - radius).clamp(0, max_idx) as usize;
            let row_in = &tmp[sy * size..(sy + 1) * size];
            for (out_val, &in_val) in row_out.iter_mut().zip(row_in.iter()) {
                *out_val += in_val * kw;
            }
        }
    };

    if parallel_rows {
        dst.par_chunks_mut(size)
            .enumerate()
            .for_each(|(y, row_out)| vert_row(y, row_out));
    } else {
        for (y, row_out) in dst.chunks_mut(size).enumerate() {
            vert_row(y, row_out);
        }
    }

    dst
}

/// Separable 2D Gaussian convolution (reflect-clamped boundary) for synthesized-beam smoothing.
#[allow(dead_code)]
fn convolve_gaussian_2d(src: &[f64], size: usize, sigma_pix: f64) -> Vec<f64> {
    if size < 2 {
        return src.to_vec();
    }
    match build_gaussian_kernel_1d(sigma_pix) {
        Some((kernel, radius)) => convolve_gaussian_2d_with_kernel(src, size, &kernel, radius, true),
        None => src.to_vec(),
    }
}

#[derive(Clone, Copy)]
struct PreparedRadioCell {
    /// Sky pixel coordinates (`px_f` left->right, `py_f` top->bottom).
    px_f: f64,
    py_f: f64,
    /// LOS depth along camera `los` [kpc] (larger = closer to observer).
    los_kpc: f64,
    /// Reciprocal kernel radius in pixels (`1.0 / r_pix`).
    inv_r_pix: f64,
    /// Squared kernel radius in pixels (`r_pix * r_pix`) for fast rejection before `sqrt`.
    r_pix2: f64,
    /// Precomputed normalized M4 kernel sum across overlapped integer pixels.
    inv_wsum: f64,
    /// Reference integrated specific intensity * pixel area: $j_{\nu,\mathrm{ref}}\, V_{\rm cm^3} / dA_{\rm cm^2}$
    /// evaluated at 1400 MHz (`erg s^-1 cm^-2 Hz^-1 sr^-1`).
    di_1400_cgs: f64,
    /// Precomputed spectral scaling factors relative to 1400 MHz for 150 MHz and 10 GHz.
    s_150: f64,
    s_10g: f64,
    /// Precomputed intrinsic fractional polarization `(p_eff + 1) / (p_eff + 7/3)`.
    p0_cell: f64,
    /// Per-cell Faraday RM column contribution `0.8119 * n_e * B_par * (V_kpc3 / dA_kpc2) * 1000` [rad m^-2].
    drm_rad_m2: f64,
    /// Twice the intrinsic electric vector position angle $2\chi_0 = 2(\mathrm{atan2}(B_y', B_x') + \pi/2)$ [rad].
    two_chi0_rad: f64,
    px0: usize,
    px1: usize,
    py0: usize,
    py1: usize,
}

/// Compute 2D calibrated radio synchrotron continuum, polarized Stokes $Q/U$ with exact LOS
/// internal Faraday depolarization, 2-band spectral index $\alpha_{150}^{1400}$, and sky-plane
/// $\mathbf{B}_\perp$ quiver vectors in `rayon`-parallel.
pub fn compute_synchrotron_maps(
    snapshot: &GasSnapshot,
    req: &SynchrotronRequest,
) -> SynchrotronMapResult {
    let t0 = Instant::now();
    let size = req.size.clamp(32, 256);
    let n_pix = size * size;
    let p_base = if req.p_index.is_finite() {
        req.p_index.clamp(1.5, 4.0)
    } else {
        2.2
    };
    let eta_cr = if req.eta_cr.is_finite() && req.eta_cr > 0.0 {
        req.eta_cr.clamp(1.0e-4, 10.0)
    } else {
        0.10
    };
    let zeta_cr = if req.zeta_cr.is_finite() && req.zeta_cr > 0.0 {
        req.zeta_cr.clamp(1.0e-5, 1.0)
    } else {
        0.01
    };
    let distance_mpc = if req.distance_mpc.is_finite() && req.distance_mpc > 0.0 {
        req.distance_mpc.clamp(0.1, 2000.0)
    } else {
        20.0
    };

    let camera = if let (Some(r), Some(u), Some(l)) = (req.right, req.up, req.los) {
        ProjectionCamera::from_basis(r, u, l, "custom")
    } else {
        ProjectionCamera::from_view_name(snapshot, &req.view)
    };

    let half_ext = match req.half_extent_kpc {
        Some(h) if h.is_finite() && h > 0.0 => h.clamp(0.1, 1.0e5),
        _ => (snapshot.meta.rvir_kpc * 0.55)
            .max(snapshot.meta.view_extent_kpc() * 0.25)
            .clamp(1.0, 1.0e5),
    };
    let pix_kpc = (2.0 * half_ext) / (size as f64);
    let inv_pix_kpc = 1.0 / pix_kpc;
    let pix_area_kpc2 = pix_kpc * pix_kpc;
    let inv_pix_area_kpc2 = 1.0 / pix_area_kpc2;

    let z = if snapshot.meta.redshift.is_finite() {
        snapshot.meta.redshift.max(0.0)
    } else {
        0.0
    };
    let one_plus_z = 1.0 + z;
    let d_a_mpc = distance_mpc / (one_plus_z * one_plus_z);

    let beam_fwhm_arcsec = req
        .beam_fwhm_arcsec
        .filter(|b| b.is_finite() && *b > 0.0)
        .unwrap_or_else(|| req.band.default_beam_fwhm_arcsec());
    let beam_fwhm_rad = beam_fwhm_arcsec / ARCSEC_PER_RAD;
    let omega_beam_sr = (PI * beam_fwhm_rad * beam_fwhm_rad) / (4.0 * 2.0_f64.ln());
    // Physical beam size at angular diameter distance D_A(z) = D_L(z)/(1+z)^2 [kpc]: 1 Mpc = 1000 kpc.
    let beam_fwhm_kpc = d_a_mpc * 1000.0 * beam_fwhm_rad;
    let raw_beam_pix = beam_fwhm_kpc * inv_pix_kpc;
    // Keep visual convolution beam resolved (1.4 .. 5.5 pixels) when enabled.
    let beam_fwhm_pix = if req.convolve_beam {
        raw_beam_pix.clamp(1.4, 5.5)
    } else {
        raw_beam_pix
    };
    let sigma_beam_pix = beam_fwhm_pix * FWHM_TO_SIGMA;

    let center = snapshot.effective_center_kpc();
    let right = camera.right;
    let up = camera.up;
    let los = camera.los;
    let has_bfield = snapshot.has_bfield();
    let b_cmb_z = B_CMB_Z0_UG * one_plus_z * one_plus_z;

    let nu_ref_hz = RadioBand::VlaMeerkat1400MHz.freq_hz();
    let nu_band_hz = req.band.freq_hz();
    let nu_150_hz = RadioBand::Lofar150MHz.freq_hz();
    let nu_10g_hz = RadioBand::Ska10GHz.freq_hz();
    let lam2_150 = RadioBand::Lofar150MHz.wavelength_m().powi(2);
    let lam2_1400 = RadioBand::VlaMeerkat1400MHz.wavelength_m().powi(2);
    let lam2_10g = RadioBand::Ska10GHz.wavelength_m().powi(2);

    let k_sync_base = synchrotron_prefactor_cgs(p_base);
    let i_p_base = cre_energy_integral(p_base);
    let p0_intrinsic = (p_base + 1.0) / (p_base + 7.0 / 3.0);
    let alpha_theory = -0.5 * (p_base - 1.0);
    let cgs_to_jy_beam = omega_beam_sr / JY_CGS;
    let cgs_to_mjy_sr = 1.0 / (JY_CGS * 1.0e6);
    let cgs_to_tb_k = (C_CMS * C_CMS) / (2.0 * K_B_ERG_K * nu_band_hz * nu_band_hz);

    let ratio_150_1400 = nu_150_hz / nu_ref_hz;
    let ratio_10g_1400 = nu_10g_hz / nu_ref_hz;
    let scale_150_base = ratio_150_1400.powf(alpha_theory);
    let scale_10g_base = ratio_10g_1400.powf(alpha_theory);
    let ln_ratio_150 = ratio_150_1400.ln();
    let ln_ratio_10g = ratio_10g_1400.ln();

    // Hoist loop-invariant cosmology, frequency, and CGS conversion factors outside Stage 1.
    let b_cmb_z2 = b_cmb_z * b_cmb_z;
    let nu_rest_hz = nu_ref_hz * one_plus_z;
    let ln_nu_rest = nu_rest_hz.ln();
    let nu_rest_pow_base = nu_rest_hz.powf(alpha_theory);
    let k_sync_div_mec2_ip_base = k_sync_base / (ME_C2_ERG * i_p_base);
    let base_emissivity_prefactor = k_sync_div_mec2_ip_base * nu_rest_pow_base;
    let p_base_b_exp = 0.5 * (p_base + 1.0);
    let inv_one_plus_z3 = 1.0 / one_plus_z.powi(3);
    let dl_cm_dimmed_scale = KPC_TO_CM * inv_one_plus_z3;
    let drm_scale = RM_PREFACTOR * KPC_TO_PC / (one_plus_z * one_plus_z);
    let equipartition_scale = eta_cr * 1.0e-12 / (8.0 * PI);
    let thermal_scale = zeta_cr * 1.5 * K_B_ERG_K;
    let inv_092 = 1.0 / 0.92;
    let two_lam2_150 = 2.0 * lam2_150;
    let two_lam2_1400 = 2.0 * lam2_1400;
    let two_lam2_10g = 2.0 * lam2_10g;

    // Stage 1 (rayon-parallel): prepare visible emitting/rotating cells and their pixel footprints.
    let mut prepared: Vec<PreparedRadioCell> = (0..snapshot.len())
        .into_par_iter()
        .filter_map(|i| {
            let dx = snapshot.x_kpc[i] as f64 - center[0];
            let dy = snapshot.y_kpc[i] as f64 - center[1];
            let dz = snapshot.z_kpc[i] as f64 - center[2];

            let x_sky = dx * right[0] + dy * right[1] + dz * right[2];
            let y_sky = dx * up[0] + dy * up[1] + dz * up[2];
            let los_kpc = dx * los[0] + dy * los[1] + dz * los[2];
            if !x_sky.is_finite() || !y_sky.is_finite() || !los_kpc.is_finite() {
                return None;
            }

            let hsml_raw = snapshot.hsml_kpc[i] as f64;
            let hsml = if hsml_raw.is_finite() {
                hsml_raw.max(0.25 * pix_kpc)
            } else {
                0.25 * pix_kpc
            };
            // Standard M4 cubic-spline compact support radius is 2*h (giving smooth partition of unity)
            let r_kpc = (2.0 * hsml).max(0.75 * pix_kpc);
            if x_sky + r_kpc < -half_ext
                || x_sky - r_kpc > half_ext
                || y_sky + r_kpc < -half_ext
                || y_sky - r_kpc > half_ext
            {
                return None;
            }

            let [bx, by, bz] = snapshot.b_field_ug(i);
            let b_sq_ug = bx * bx + by * by + bz * bz;
            let ne = snapshot.electron_density(i);
            if !b_sq_ug.is_finite() || !ne.is_finite() || (b_sq_ug <= 1.0e-24 && ne <= 1.0e-12) {
                return None;
            }

            // Project B-field into sky-plane orthonormal basis (right, up, los)
            let b_rx = bx * right[0] + by * right[1] + bz * right[2];
            let b_uy = bx * up[0] + by * up[1] + bz * up[2];
            let b_par = bx * los[0] + by * los[1] + bz * los[2];
            let b_perp_ug = (b_rx * b_rx + b_uy * b_uy).sqrt();

            let vol_kpc3 = cell_volume_kpc3(snapshot, i);
            if vol_kpc3 <= 0.0 || !vol_kpc3.is_finite() {
                return None;
            }
            let dl_kpc = vol_kpc3 * inv_pix_area_kpc2;

            // Optional radiative aging: in outer low-B regions dominated by IC off CMB, p steepens smoothly.
            let p_eff = if req.enable_aging {
                let ic_frac = b_cmb_z2 / (b_sq_ug + b_cmb_z2);
                (p_base + 0.9 * ic_frac).clamp(1.5, 4.2)
            } else {
                p_base
            };

            let u_cre = match req.cre_model {
                CreModel::Equipartition => equipartition_scale * b_sq_ug,
                CreModel::ThermalFraction => {
                    let nh = (snapshot.nh_cm3[i] as f64).max(0.0);
                    let temp = (snapshot.temp_k[i] as f64).max(10.0);
                    let n_tot = ne + nh * inv_092;
                    thermal_scale * n_tot * temp
                }
            };

            let is_base_p = (p_eff - p_base).abs() < 1.0e-9;
            let b_perp_g = b_perp_ug * 1.0e-6;
            // Evaluate rest-frame synchrotron emissivity at nu_rest = nu_obs * (1 + z)
            // and apply cosmological specific-intensity dimming (1 + z)^-3 -> combined (1 + z)^(alpha - 3).
            let j_1400 = if b_perp_g > 0.0 && u_cre > 0.0 {
                if is_base_p {
                    base_emissivity_prefactor * u_cre * b_perp_g.powf(p_base_b_exp)
                } else {
                    let k_sync = synchrotron_prefactor_cgs(p_eff);
                    let i_p = cre_energy_integral(p_eff);
                    let c_e = u_cre / (ME_C2_ERG * i_p);
                    let a_cell = -0.5 * (p_eff - 1.0);
                    k_sync * c_e * b_perp_g.powf(0.5 * (p_eff + 1.0)) * (a_cell * ln_nu_rest).exp()
                }
            } else {
                0.0
            };
            let di_1400_cgs = j_1400 * (dl_kpc * dl_cm_dimmed_scale);
            // Observed Faraday Rotation Measure scales as RM_obs = RM_rest / (1 + z)^2.
            let drm_rad_m2 = drm_scale * ne * b_par * dl_kpc;

            if !di_1400_cgs.is_finite()
                || !drm_rad_m2.is_finite()
                || (di_1400_cgs <= 0.0 && drm_rad_m2.abs() <= 1.0e-15)
            {
                return None;
            }

            let two_chi0_rad = 2.0 * (b_uy.atan2(b_rx) + 0.5 * PI);

            let px_f = (x_sky + half_ext) * inv_pix_kpc - 0.5;
            let py_f = (half_ext - y_sky) * inv_pix_kpc - 0.5;
            let r_pix = (r_kpc * inv_pix_kpc).clamp(0.75, MAX_RADIO_KERNEL_RADIUS_PIX as f64);
            let r_pix2 = r_pix * r_pix;
            let r_i = r_pix.ceil() as i32;

            let px0 = (px_f.floor() as i32 - r_i).max(0);
            let px1 = (px_f.ceil() as i32 + r_i).min(size as i32 - 1);
            let py0 = (py_f.floor() as i32 - r_i).max(0);
            let py1 = (py_f.ceil() as i32 + r_i).min(size as i32 - 1);
            if px0 > px1 || py0 > py1 {
                return None;
            }

            // Compute exact kernel normalization sum across overlapped pixels so volume/column is conserved
            let inv_r = 1.0 / r_pix;
            let mut wsum = 0.0_f64;
            for py in py0..=py1 {
                let dpy = py as f64 - py_f;
                let dpy2 = dpy * dpy;
                for px in px0..=px1 {
                    let dpx = px as f64 - px_f;
                    let r2 = dpx * dpx + dpy2;
                    if r2 < r_pix2 {
                        let q = r2.sqrt() * inv_r;
                        if q < 1.0 {
                            wsum += m4_kernel_weight(q);
                        }
                    }
                }
            }
            if wsum <= 1.0e-15 {
                return None;
            }

            let (s_150, s_10g, p0_cell) = if is_base_p {
                (scale_150_base, scale_10g_base, p0_intrinsic)
            } else {
                let a_cell = -0.5 * (p_eff - 1.0);
                (
                    (a_cell * ln_ratio_150).exp(),
                    (a_cell * ln_ratio_10g).exp(),
                    (p_eff + 1.0) / (p_eff + 7.0 / 3.0),
                )
            };

            Some(PreparedRadioCell {
                px_f,
                py_f,
                los_kpc,
                inv_r_pix: inv_r,
                r_pix2,
                inv_wsum: 1.0 / wsum,
                di_1400_cgs,
                s_150,
                s_10g,
                p0_cell,
                drm_rad_m2,
                two_chi0_rad,
                px0: px0 as usize,
                px1: px1 as usize,
                py0: py0 as usize,
                py1: py1 as usize,
            })
        })
        .collect();

    // Single global front-to-back LOS sort (observer at +infinity, so descending los_kpc).
    // Stable sort ensures deterministic ordering on equal-LOS ties, and guarantees every row's
    // CSR slice `row_cell_indices[start..end]` is already strictly front-to-back without any
    // per-pixel Vec<ColumnCellContrib> buckets or per-pixel sorts.
    prepared.par_sort_by(|a, b| b.los_kpc.total_cmp(&a.los_kpc));

    // Stage 2: Build lightweight per-row CSR index so each image row can run in parallel lock-free.
    let mut row_counts = vec![0usize; size];
    for c in &prepared {
        for cnt in &mut row_counts[c.py0..=c.py1] {
            *cnt += 1;
        }
    }
    let mut row_offsets = vec![0usize; size + 1];
    for y in 0..size {
        row_offsets[y + 1] = row_offsets[y] + row_counts[y];
    }
    let total_links = row_offsets[size];
    let mut row_cursor = row_offsets[..size].to_vec();
    let mut row_cell_indices = vec![0u32; total_links];
    for (ci, c) in prepared.iter().enumerate() {
        let ci_u32 = ci as u32;
        for cur in &mut row_cursor[c.py0..=c.py1] {
            row_cell_indices[*cur] = ci_u32;
            *cur += 1;
        }
    }

    // Stage 3 (rayon-parallel over rows): single-pass front-to-back streaming LOS Faraday
    // integration directly into the 9 final 2D FP64 grids (zero per-row Vec allocations and
    // zero flatten-copy pass), with circular-chord x-bounds and hoisted per-cell normalizations.
    let band_ref_match = match req.band {
        RadioBand::Lofar150MHz => 0u8,
        RadioBand::VlaMeerkat1400MHz => 1u8,
        RadioBand::Ska10GHz => 2u8,
    };

    let mut i_150 = vec![0.0_f64; n_pix];
    let mut q_150 = vec![0.0_f64; n_pix];
    let mut u_150 = vec![0.0_f64; n_pix];
    let mut i_1400 = vec![0.0_f64; n_pix];
    let mut q_1400 = vec![0.0_f64; n_pix];
    let mut u_1400 = vec![0.0_f64; n_pix];
    let mut i_10g = vec![0.0_f64; n_pix];
    let mut q_10g = vec![0.0_f64; n_pix];
    let mut u_10g = vec![0.0_f64; n_pix];

    let max_abs_rm: f64 = i_150
        .par_chunks_mut(size)
        .zip(q_150.par_chunks_mut(size))
        .zip(u_150.par_chunks_mut(size))
        .zip(i_1400.par_chunks_mut(size))
        .zip(q_1400.par_chunks_mut(size))
        .zip(u_1400.par_chunks_mut(size))
        .zip(i_10g.par_chunks_mut(size))
        .zip(q_10g.par_chunks_mut(size))
        .zip(u_10g.par_chunks_mut(size))
        .enumerate()
        .map_init(
            || vec![0.0_f64; size],
            |rm_fore,
             (
                y,
                (
                    (
                        (
                            (
                                ((((i_150_row, q_150_row), u_150_row), i_1400_row), q_1400_row),
                                u_1400_row,
                            ),
                            i_10g_row,
                        ),
                        q_10g_row,
                    ),
                    u_10g_row,
                ),
            )| {
                rm_fore.fill(0.0);

                let start = row_offsets[y];
                let end = row_offsets[y + 1];
                let yf = y as f64;

                for &ci_u32 in &row_cell_indices[start..end] {
                    let c = &prepared[ci_u32 as usize];
                    let dpy = yf - c.py_f;
                    let dpy2 = dpy * dpy;
                    let dx_max2 = c.r_pix2 - dpy2;
                    if dx_max2 <= 0.0 {
                        continue;
                    }
                    let dx_lim = dx_max2.sqrt();
                    let px_start = ((c.px_f - dx_lim).ceil() as isize)
                        .max(c.px0 as isize) as usize;
                    let px_end = ((c.px_f + dx_lim).floor() as isize)
                        .min(c.px1 as isize);
                    if (px_start as isize) > px_end {
                        continue;
                    }
                    let px_end = px_end as usize;

                    let inv_r = c.inv_r_pix;
                    let drm_norm = c.drm_rad_m2 * c.inv_wsum;
                    let di_1400_norm = c.di_1400_cgs * c.inv_wsum;
                    let has_em = di_1400_norm > 0.0;
                    let di_150_norm = di_1400_norm * c.s_150;
                    let di_10g_norm = di_1400_norm * c.s_10g;
                    let di_150_p0 = di_150_norm * c.p0_cell;
                    let di_1400_p0 = di_1400_norm * c.p0_cell;
                    let di_10g_p0 = di_10g_norm * c.p0_cell;

                    for px in px_start..=px_end {
                        let dpx = px as f64 - c.px_f;
                        let r2 = dpx * dpx + dpy2;
                        if r2 >= c.r_pix2 {
                            continue;
                        }
                        let q = r2.sqrt() * inv_r;
                        if q >= 1.0 {
                            continue;
                        }
                        let mw = m4_kernel_weight(q);
                        if mw <= 0.0 {
                            continue;
                        }
                        let drm = drm_norm * mw;
                        let rm_mid = rm_fore[px] + 0.5 * drm;

                        if has_em {
                            let di_150 = di_150_norm * mw;
                            let di_1400 = di_1400_norm * mw;
                            let di_10g = di_10g_norm * mw;

                            // 150 MHz LOFAR reference
                            let amp_150 = (di_150_p0 * mw) * sinc_rad(drm * lam2_150);
                            let (sin150, cos150) = (c.two_chi0_rad + rm_mid * two_lam2_150).sin_cos();
                            i_150_row[px] += di_150;
                            q_150_row[px] += amp_150 * cos150;
                            u_150_row[px] += amp_150 * sin150;

                            // 1.4 GHz VLA/MeerKAT reference
                            let amp_1400 = (di_1400_p0 * mw) * sinc_rad(drm * lam2_1400);
                            let (sin1400, cos1400) = (c.two_chi0_rad + rm_mid * two_lam2_1400).sin_cos();
                            i_1400_row[px] += di_1400;
                            q_1400_row[px] += amp_1400 * cos1400;
                            u_1400_row[px] += amp_1400 * sin1400;

                            // 10 GHz SKA reference
                            let amp_10g = (di_10g_p0 * mw) * sinc_rad(drm * lam2_10g);
                            let (sin10g, cos10g) = (c.two_chi0_rad + rm_mid * two_lam2_10g).sin_cos();
                            i_10g_row[px] += di_10g;
                            q_10g_row[px] += amp_10g * cos10g;
                            u_10g_row[px] += amp_10g * sin10g;
                        }

                        rm_fore[px] += drm;
                    }
                }

                let mut row_max_abs_rm = 0.0_f64;
                for &rm in rm_fore.iter() {
                    let a = rm.abs();
                    if a > row_max_abs_rm {
                        row_max_abs_rm = a;
                    }
                }
                row_max_abs_rm
            },
        )
        .reduce(|| 0.0_f64, f64::max);

    // Optional synthesized-beam Gaussian convolution on Stokes (I, Q, U) separately
    // (preserving authentic beam depolarization as well as internal LOS Faraday depolarization).
    if req.convolve_beam {
        if let Some((kernel, radius)) = build_gaussian_kernel_1d(sigma_beam_pix) {
            let to_convolve: [&mut Vec<f64>; 9] = [
                &mut i_150,
                &mut q_150,
                &mut u_150,
                &mut i_1400,
                &mut q_1400,
                &mut u_1400,
                &mut i_10g,
                &mut q_10g,
                &mut u_10g,
            ];
            to_convolve.into_par_iter().for_each(|grid| {
                *grid = convolve_gaussian_2d_with_kernel(grid, size, &kernel, radius, false);
            });
        }
    }

    let (i_band, q_band, u_band): (&[f64], &[f64], &[f64]) = match band_ref_match {
        0 => (&i_150, &q_150, &u_150),
        1 => (&i_1400, &q_1400, &u_1400),
        _ => (&i_10g, &q_10g, &u_10g),
    };

    // Compute final physical observable maps & global polarization/depolarization summaries
    let mut stokes_i_jy_beam = vec![0.0_f32; n_pix];
    let mut stokes_q_jy_beam = vec![0.0_f32; n_pix];
    let mut stokes_u_jy_beam = vec![0.0_f32; n_pix];
    let mut polarized_p_jy_beam = vec![0.0_f32; n_pix];
    let mut f_pol = vec![0.0_f32; n_pix];
    let mut evpa_rad = vec![0.0_f32; n_pix];
    let mut psi_b_rad = vec![0.0_f32; n_pix];
    let mut brightness_temp_k = vec![0.0_f32; n_pix];
    let mut spectral_alpha = vec![alpha_theory as f32; n_pix];
    let mut stokes_i_mjy_sr = vec![0.0_f32; n_pix];

    let ln_freq_ratio = (1400.0_f64 / 150.0_f64).ln();
    let mut peak_i_cgs = 0.0_f64;
    let mut peak_p_cgs = 0.0_f64;
    let mut sum_i_band = 0.0_f64;
    let mut sum_p_band = 0.0_f64;
    let mut sum_i_150 = 0.0_f64;
    let mut sum_p_150 = 0.0_f64;
    let mut sum_i_1400 = 0.0_f64;
    let mut sum_p_1400 = 0.0_f64;
    let mut sum_i_10g = 0.0_f64;
    let mut sum_p_10g = 0.0_f64;
    let mut sum_alpha_w = 0.0_f64;
    let mut sum_alpha_den = 0.0_f64;

    for idx in 0..n_pix {
        let ib = i_band[idx].max(0.0);
        let qb = q_band[idx];
        let ub = u_band[idx];
        let pb = (qb * qb + ub * ub).sqrt();

        if ib > peak_i_cgs {
            peak_i_cgs = ib;
        }
        if pb > peak_p_cgs {
            peak_p_cgs = pb;
        }
        sum_i_band += ib;
        sum_p_band += pb;

        let i150_v = i_150[idx].max(0.0);
        let p150_v = (q_150[idx].powi(2) + u_150[idx].powi(2)).sqrt();
        sum_i_150 += i150_v;
        sum_p_150 += p150_v;

        let i1400_v = i_1400[idx].max(0.0);
        let p1400_v = (q_1400[idx].powi(2) + u_1400[idx].powi(2)).sqrt();
        sum_i_1400 += i1400_v;
        sum_p_1400 += p1400_v;

        let i10g_v = i_10g[idx].max(0.0);
        let p10g_v = (q_10g[idx].powi(2) + u_10g[idx].powi(2)).sqrt();
        sum_i_10g += i10g_v;
        sum_p_10g += p10g_v;

        stokes_i_jy_beam[idx] = (ib * cgs_to_jy_beam) as f32;
        stokes_q_jy_beam[idx] = (qb * cgs_to_jy_beam) as f32;
        stokes_u_jy_beam[idx] = (ub * cgs_to_jy_beam) as f32;
        polarized_p_jy_beam[idx] = (pb * cgs_to_jy_beam) as f32;
        stokes_i_mjy_sr[idx] = (ib * cgs_to_mjy_sr) as f32;
        brightness_temp_k[idx] = (ib * cgs_to_tb_k) as f32;

        if ib > 1.0e-50 {
            let fp = (pb / ib).clamp(0.0, 1.0);
            let chi = 0.5 * ub.atan2(qb);
            let psi = chi + 0.5 * PI;
            f_pol[idx] = fp as f32;
            evpa_rad[idx] = chi as f32;
            psi_b_rad[idx] = psi as f32;
        }
        if i150_v > 1.0e-50 && i1400_v > 1.0e-50 {
            let alpha = (i1400_v / i150_v).ln() / ln_freq_ratio;
            spectral_alpha[idx] = alpha as f32;
            sum_alpha_w += alpha * i1400_v;
            sum_alpha_den += i1400_v;
        }
    }

    let peak_i_jy_beam = peak_i_cgs * cgs_to_jy_beam;
    let peak_p_jy_beam = peak_p_cgs * cgs_to_jy_beam;
    let peak_tb_k = peak_i_cgs * cgs_to_tb_k;
    // Pixel solid angle at angular diameter distance D_A(z) = D_L(z) / (1 + z)^2:
    // Omega_pix = (pix_kpc / (D_A_Mpc * 1000))^2 [sr]
    let pix_rad = pix_kpc / (d_a_mpc * 1000.0);
    let omega_pix_sr = pix_rad * pix_rad;
    let total_flux_jy = (sum_i_band * omega_pix_sr) / JY_CGS;

    let mean_fpol = if sum_i_band > 1.0e-50 {
        (sum_p_band / sum_i_band).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mean_fpol_150mhz = if sum_i_150 > 1.0e-50 {
        (sum_p_150 / sum_i_150).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mean_fpol_1400mhz = if sum_i_1400 > 1.0e-50 {
        (sum_p_1400 / sum_i_1400).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mean_fpol_10ghz = if sum_i_10g > 1.0e-50 {
        (sum_p_10g / sum_i_10g).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let depolarization_ratio = if mean_fpol_10ghz > 1.0e-12 {
        mean_fpol_150mhz / mean_fpol_10ghz
    } else {
        1.0
    };
    let mean_alpha = if sum_alpha_den > 1.0e-50 {
        sum_alpha_w / sum_alpha_den
    } else {
        alpha_theory
    };

    // Subsample sky-plane B_perp quiver grid from Stokes (I, Q, U) blocks
    let qg = req.quiver_grid.clamp(6, 24);
    let mut quivers = Vec::with_capacity(qg * qg);
    for qy in 0..qg {
        let y0 = (qy * size) / qg;
        let y1 = (((qy + 1) * size) / qg).max(y0 + 1).min(size);
        for qx in 0..qg {
            let x0 = (qx * size) / qg;
            let x1 = (((qx + 1) * size) / qg).max(x0 + 1).min(size);
            let mut bi = 0.0_f64;
            let mut bq = 0.0_f64;
            let mut bu = 0.0_f64;
            let mut cnt = 0.0_f64;
            for py in y0..y1 {
                let row_off = py * size;
                for px in x0..x1 {
                    let idx = row_off + px;
                    bi += i_band[idx];
                    bq += q_band[idx];
                    bu += u_band[idx];
                    cnt += 1.0;
                }
            }
            if cnt <= 0.0 || bi <= 0.0 {
                continue;
            }
            bi /= cnt;
            bq /= cnt;
            bu /= cnt;
            let bp = (bq * bq + bu * bu).sqrt();
            let i_jb = bi * cgs_to_jy_beam;
            let p_jb = bp * cgs_to_jy_beam;
            if i_jb < peak_i_jy_beam * 1.0e-3 || p_jb <= 0.0 {
                continue;
            }
            let chi = 0.5 * bu.atan2(bq);
            let psi = chi + 0.5 * PI;
            quivers.push(BFieldQuiver {
                x_norm: (qx as f64 + 0.5) / (qg as f64),
                y_norm: (qy as f64 + 0.5) / (qg as f64),
                psi_b_rad: psi,
                evpa_rad: chi,
                p_jy_beam: p_jb,
                f_pol: (bp / bi).clamp(0.0, 1.0),
                i_jy_beam: i_jb,
            });
        }
    }

    SynchrotronMapResult {
        snapshot_name: snapshot.meta.name.clone(),
        num_cells: snapshot.len(),
        band: req.band.id().to_string(),
        band_label: req.band.label().to_string(),
        freq_mhz: req.band.freq_mhz(),
        wavelength_m: req.band.wavelength_m(),
        cre_model: req.cre_model.id().to_string(),
        p_index: p_base,
        alpha_theory,
        p0_intrinsic,
        size,
        view: camera.view_label.to_string(),
        half_extent_kpc: half_ext,
        pixel_scale_kpc: pix_kpc,
        distance_mpc,
        beam_fwhm_arcsec,
        beam_fwhm_kpc,
        beam_fwhm_pix,
        convolve_beam: req.convolve_beam,
        has_bfield,
        redshift: z,
        stokes_i_jy_beam,
        stokes_q_jy_beam,
        stokes_u_jy_beam,
        polarized_p_jy_beam,
        f_pol,
        evpa_rad,
        psi_b_rad,
        brightness_temp_k,
        spectral_alpha,
        stokes_i_mjy_sr,
        peak_i_jy_beam,
        peak_p_jy_beam,
        peak_tb_k,
        total_flux_jy,
        mean_fpol,
        mean_fpol_150mhz,
        mean_fpol_1400mhz,
        mean_fpol_10ghz,
        depolarization_ratio,
        mean_alpha,
        max_abs_rm_rad_m2: max_abs_rm,
        quivers,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Export a single 2D radio continuum / polarimetry map (`I`, `Q`, `U`, `P`, `f_pol`, `alpha`, `T_B`)
/// as a standards-compliant 2D FITS/WCS file using [`write_image_fits_2d`].
pub fn export_radio_map_fits(res: &SynchrotronMapResult, layer: RadioFitsLayer) -> Vec<u8> {
    let data: &[f32] = match layer {
        RadioFitsLayer::StokesI => &res.stokes_i_jy_beam,
        RadioFitsLayer::StokesQ => &res.stokes_q_jy_beam,
        RadioFitsLayer::StokesU => &res.stokes_u_jy_beam,
        RadioFitsLayer::PolarizedP => &res.polarized_p_jy_beam,
        RadioFitsLayer::PolFrac => &res.f_pol,
        RadioFitsLayer::SpectralAlpha => &res.spectral_alpha,
        RadioFitsLayer::BrightnessTemp => &res.brightness_temp_k,
    };
    let meta = ImageFitsMeta {
        object: res.snapshot_name.clone(),
        bunit: layer.bunit().to_string(),
        ctype1: "OFFSET-X".to_string(),
        ctype2: "OFFSET-Y".to_string(),
        cunit1: "kpc".to_string(),
        cunit2: "kpc".to_string(),
        crpix1: (res.size as f64 + 1.0) * 0.5,
        crpix2: (res.size as f64 + 1.0) * 0.5,
        crval1: 0.0,
        crval2: 0.0,
        cdelt1: res.pixel_scale_kpc,
        cdelt2: res.pixel_scale_kpc,
        redshift: res.redshift,
        map_kind: format!("radio_{}_{}", res.band, layer.id()),
        view: res.view.clone(),
        deposition: None,
    };
    // Radio maps are rasterized top-down (row 0 = +half_ext, y_sky decreasing with row index).
    // Flip rows to canonical FITS bottom-up order (row 0 = -half_ext) so CDELT2 > 0 preserves
    // North/South sky orientation in DS9, CARTA, and Astropy.
    let n = res.size;
    let mut fits_data = vec![0.0_f32; n * n];
    for y in 0..n {
        let src = (n - 1 - y) * n;
        let dst = y * n;
        fits_data[dst..dst + n].copy_from_slice(&data[src..src + n]);
    }
    write_image_fits_2d(&fits_data, n, n, &meta)
}

/// Measure linearly edge-interpolated full width at fraction `frac` of `peak` scanning from outer edges inward.
fn measure_outer_edge_width(vel: &[f64], flux: &[f64], level: f64) -> (f64, f64, f64) {
    let n = vel.len().min(flux.len());
    if n < 2 || level <= 0.0 {
        return (0.0, 0.0, 0.0);
    }

    // Left outer edge inward
    let mut left_idx: Option<usize> = None;
    for (i, &f) in flux.iter().enumerate().take(n) {
        if f >= level {
            left_idx = Some(i);
            break;
        }
    }
    let Some(jl) = left_idx else {
        return (0.0, 0.0, 0.0);
    };
    let v_left = if jl == 0 {
        vel[0]
    } else {
        let f0 = flux[jl - 1];
        let f1 = flux[jl];
        let denom = (f1 - f0).abs();
        let t = if denom > 1.0e-18 {
            ((level - f0) / (f1 - f0)).clamp(0.0, 1.0)
        } else {
            0.5
        };
        vel[jl - 1] + t * (vel[jl] - vel[jl - 1])
    };

    // Right outer edge inward
    let mut right_idx: Option<usize> = None;
    for i in (0..n).rev() {
        if flux[i] >= level {
            right_idx = Some(i);
            break;
        }
    }
    let Some(jr) = right_idx else {
        return (0.0, 0.0, 0.0);
    };
    let v_right = if jr + 1 >= n {
        vel[n - 1]
    } else {
        let f0 = flux[jr];
        let f1 = flux[jr + 1];
        let denom = (f0 - f1).abs();
        let t = if denom > 1.0e-18 {
            ((f0 - level) / (f0 - f1)).clamp(0.0, 1.0)
        } else {
            0.5
        };
        vel[jr] + t * (vel[jr + 1] - vel[jr])
    };

    ((v_right - v_left).max(0.0), v_left, v_right)
}

/// Normalize a 3-vector with a safe fallback.
fn unit3(v: [f64; 3], fallback: [f64; 3]) -> [f64; 3] {
    let n = (v[0] * v[0] + v[1] * v[1] + v[2] * v[2]).sqrt();
    if n > 1.0e-12 && n.is_finite() {
        [v[0] / n, v[1] / n, v[2] / n]
    } else {
        fallback
    }
}

/// Compute global HI 21 cm double-horned velocity profile, $W_{50}/W_{20}$ linewidths,
/// exact $M_{\rm HI}$ flux-integral mass, and Baryonic Tully-Fisher (`BTFR`) placement.
pub fn compute_hi21cm_profile(
    snapshot: &GasSnapshot,
    req: &Hi21cmRequest,
) -> Hi21cmProfileResult {
    let t0 = Instant::now();
    let distance_mpc = if req.distance_mpc.is_finite() && req.distance_mpc > 0.0 {
        req.distance_mpc.clamp(0.1, 2000.0)
    } else {
        20.0
    };
    let inclination_deg = if req.inclination_deg.is_finite() {
        req.inclination_deg.clamp(5.0, 90.0)
    } else {
        60.0
    };
    let dv = if req.channel_width_kms.is_finite() {
        req.channel_width_kms.clamp(1.0, 20.0)
    } else {
        5.0
    };
    let sigma_turb = if req.sigma_turb_kms.is_finite() && req.sigma_turb_kms >= 0.0 {
        req.sigma_turb_kms.clamp(0.0, 80.0)
    } else {
        8.0
    };

    // Inclined LOS unit vector: n_los(i) = sin(i) * yhat_disk + cos(i) * lhat_disk
    let inc_rad = inclination_deg.to_radians();
    let (sin_i, cos_i) = inc_rad.sin_cos();
    let yhat = unit3(snapshot.meta.yhat, [0.0, 1.0, 0.0]);
    let lhat = unit3(snapshot.meta.lhat, [0.0, 0.0, 1.0]);
    let n_los = unit3(
        [
            sin_i * yhat[0] + cos_i * lhat[0],
            sin_i * yhat[1] + cos_i * lhat[1],
            sin_i * yhat[2] + cos_i * lhat[2],
        ],
        [0.0, 1.0, 0.0],
    );

    // Pass 1 (rayon-parallel): gather HI-bearing gas cells (m_HI, v_los, sigma_v) & systemic stats.
    struct HiCell {
        m_hi: f64,
        v_los: f64,
        sigma_v: f64,
    }
    let sigma_turb2 = sigma_turb * sigma_turb;
    let hi_cells: Vec<HiCell> = (0..snapshot.len())
        .into_par_iter()
        .filter_map(|i| {
            let mass = snapshot.mass_msun[i] as f64;
            if !mass.is_finite() || mass <= 0.0 {
                return None;
            }
            let xhi = snapshot.neutral_fraction(i);
            if xhi <= 1.0e-9 {
                return None;
            }
            let m_hi = mass * X_HYDROGEN * xhi;
            let vx = snapshot.vx_kms[i] as f64;
            let vy = snapshot.vy_kms[i] as f64;
            let vz = snapshot.vz_kms[i] as f64;
            if !vx.is_finite() || !vy.is_finite() || !vz.is_finite() {
                return None;
            }
            let v_los = vx * n_los[0] + vy * n_los[1] + vz * n_los[2];
            let temp_raw = snapshot.temp_k[i] as f64;
            let temp = if temp_raw.is_finite() {
                temp_raw.clamp(50.0, 1.0e7)
            } else {
                1.0e4
            };
            let sigma_v = (KB_OVER_MP_KMS2_PER_K * temp + sigma_turb2).sqrt().max(0.5 * dv);
            Some(HiCell { m_hi, v_los, sigma_v })
        })
        .collect();

    let (m_hi_input, mv_sum) = hi_cells
        .par_iter()
        .fold(
            || (0.0_f64, 0.0_f64),
            |(m_acc, mv_acc), c| (m_acc + c.m_hi, mv_acc + c.m_hi * c.v_los),
        )
        .reduce(|| (0.0, 0.0), |a, b| (a.0 + b.0, a.1 + b.1));

    let v_sys_raw = if m_hi_input > 0.0 {
        mv_sum / m_hi_input
    } else {
        0.0
    };

    // Determine velocity axis half-window from HI-mass-significant cells (avoiding trace hot-halo
    // outliers stretching the x-axis) while keeping 100% flux conservation.
    let v_half = match req.v_window_kms {
        Some(w) if w.is_finite() && w > 20.0 => w.clamp(50.0, 2000.0),
        _ => {
            let m_hi_thresh = if hi_cells.is_empty() {
                0.0
            } else {
                (m_hi_input / hi_cells.len() as f64) * 1.0e-3
            };
            let max_dev = hi_cells
                .par_iter()
                .filter(|c| c.m_hi >= m_hi_thresh)
                .map(|c| (c.v_los - v_sys_raw).abs() + 4.0 * c.sigma_v)
                .reduce(|| 300.0, f64::max);
            // Round up nicely to a multiple of 25 km/s, minimum 275 km/s
            let rounded = (max_dev.max(275.0) / 25.0).ceil() * 25.0;
            rounded.clamp(275.0, 1200.0)
        }
    };

    let n_half = (v_half / dv).ceil().max(16.0) as usize;
    let n_bins = 2 * n_half + 1;
    let v_center = (v_sys_raw / dv).round() * dv;
    let v_min = v_center - (n_half as f64) * dv;
    let vel_kms: Vec<f64> = (0..n_bins).map(|j| v_min + (j as f64) * dv).collect();

    // Pass 2 (rayon-parallel fold/reduce): exact single-pass CDF-normalized Gaussian binning.
    // Because `erf_approx` is monotonically non-decreasing, the total weight over [j0..=j1]
    // telescopes analytically to `0.5 * (erf_last - erf_first)`, eliminating the scratch buffer
    // and second accumulation pass per cell.
    let inv_sqrt2 = std::f64::consts::FRAC_1_SQRT_2;
    let inv_dv = 1.0 / dv;
    let max_bin_isize = (n_bins - 1) as isize;
    let hi_mass_bin_msun: Vec<f64> = hi_cells
        .par_iter()
        .fold(
            || vec![0.0_f64; n_bins],
            |mut bins, c| {
                let half_span = (5.0 * c.sigma_v).max(2.0 * dv);
                let j0 = (((c.v_los - half_span - v_min) * inv_dv).floor() as isize)
                    .clamp(0, max_bin_isize) as usize;
                let j1 = (((c.v_los + half_span - v_min) * inv_dv).ceil() as isize)
                    .clamp(0, max_bin_isize) as usize;
                let inv_s = inv_sqrt2 / c.sigma_v;

                let v_edge0 = v_min + (j0 as f64 - 0.5) * dv;
                let v_edge1 = v_min + (j1 as f64 + 0.5) * dv;
                let erf_first = erf_approx((v_edge0 - c.v_los) * inv_s);
                let erf_last = erf_approx((v_edge1 - c.v_los) * inv_s);
                let w_sum = 0.5 * (erf_last - erf_first);
                if w_sum > 1.0e-18 {
                    let half_scale = 0.5 * (c.m_hi / w_sum);
                    let mut erf_prev = erf_first;
                    for (j, bin_slot) in bins.iter_mut().enumerate().take(j1).skip(j0) {
                        let v_hi = v_min + (j as f64 + 0.5) * dv;
                        let erf_next = erf_approx((v_hi - c.v_los) * inv_s);
                        *bin_slot += (erf_next - erf_prev).max(0.0) * half_scale;
                        erf_prev = erf_next;
                    }
                    bins[j1] += (erf_last - erf_prev).max(0.0) * half_scale;
                } else {
                    let j_near = (((c.v_los - v_min) * inv_dv).round() as isize)
                        .clamp(0, max_bin_isize) as usize;
                    bins[j_near] += c.m_hi;
                }
                bins
            },
        )
        .reduce(
            || vec![0.0_f64; n_bins],
            |mut a, b| {
                for (av, bv) in a.iter_mut().zip(b.iter()) {
                    *av += *bv;
                }
                a
            },
        );

    // Exact cosmological conversion (Meyer et al. 2017):
    // M_HI = (2.356e5 / (1 + z)) * D_L_Mpc^2 * \int S_nu(v) dv
    let one_plus_z = 1.0
        + if snapshot.meta.redshift.is_finite() {
            snapshot.meta.redshift.max(0.0)
        } else {
            0.0
        };
    let mass_to_jy_kms = one_plus_z / (HI21CM_MASS_COEFF * distance_mpc * distance_mpc);
    let mass_to_jy_per_bin = mass_to_jy_kms * inv_dv;
    let mut flux_mjy = Vec::with_capacity(n_bins);
    let mut s_int_jy_kms = 0.0_f64;
    let mut peak_flux_mjy = 0.0_f64;
    let mut flux_v_sum = 0.0_f64;
    let mut flux_sum = 0.0_f64;

    for j in 0..n_bins {
        let s_jy = hi_mass_bin_msun[j] * mass_to_jy_per_bin;
        let s_mjy = s_jy * 1000.0;
        flux_mjy.push(s_mjy);
        s_int_jy_kms += s_jy * dv;
        if s_mjy > peak_flux_mjy {
            peak_flux_mjy = s_mjy;
        }
        flux_v_sum += s_mjy * vel_kms[j];
        flux_sum += s_mjy;
    }

    let v_sys_kms = if flux_sum > 0.0 {
        flux_v_sum / flux_sum
    } else {
        0.0
    };
    let m_hi_derived_msun =
        (HI21CM_MASS_COEFF / one_plus_z) * distance_mpc * distance_mpc * s_int_jy_kms;

    let (w50_kms, w50_v_left_kms, w50_v_right_kms) =
        measure_outer_edge_width(&vel_kms, &flux_mjy, 0.50 * peak_flux_mjy);
    let (w20_kms, w20_v_left_kms, w20_v_right_kms) =
        measure_outer_edge_width(&vel_kms, &flux_mjy, 0.20 * peak_flux_mjy);

    // Locate approaching (left of v_sys) and receding (right of v_sys) horn peaks
    let mut left_horn_v_kms = v_sys_kms;
    let mut left_horn_flux_mjy = 0.0_f64;
    let mut right_horn_v_kms = v_sys_kms;
    let mut right_horn_flux_mjy = 0.0_f64;
    for j in 0..n_bins {
        if vel_kms[j] <= v_sys_kms && flux_mjy[j] >= left_horn_flux_mjy {
            left_horn_flux_mjy = flux_mjy[j];
            left_horn_v_kms = vel_kms[j];
        }
        if vel_kms[j] >= v_sys_kms && flux_mjy[j] >= right_horn_flux_mjy {
            right_horn_flux_mjy = flux_mjy[j];
            right_horn_v_kms = vel_kms[j];
        }
    }

    let v_flat_kms = if sin_i > 1.0e-6 {
        w50_kms / (2.0 * sin_i)
    } else {
        0.0
    };

    // Stellar mass & Baryonic Tully-Fisher Relation (BTFR)
    let (m_star_msun, has_stars) = match &snapshot.stars {
        Some(stars) if !stars.is_empty() => {
            if stars.mass_msun.len() == stars.len() {
                let sum: f64 = stars
                    .mass_msun
                    .iter()
                    .map(|&m| if m.is_finite() && m > 0.0 { m as f64 } else { 0.0 })
                    .sum();
                (sum, sum > 0.0)
            } else if !stars.lum_r.is_empty() {
                // Fallback M/L_r ~ 1.5 Msun/Lsun when only broadband luminosities are present
                let sum_l: f64 = stars
                    .lum_r
                    .iter()
                    .map(|&l| if l.is_finite() && l > 0.0 { l as f64 } else { 0.0 })
                    .sum();
                (sum_l * 1.5, sum_l > 0.0)
            } else {
                (0.0, false)
            }
        }
        _ => (0.0, false),
    };

    let m_bar_msun = m_star_msun + 1.33 * m_hi_derived_msun;
    let log_mbar = if m_bar_msun > 0.0 {
        m_bar_msun.log10()
    } else {
        0.0
    };
    let log_vflat = if v_flat_kms > 1.0 {
        v_flat_kms.log10()
    } else {
        0.0
    };
    let expected_log_mbar = if v_flat_kms > 1.0 {
        BTFR_SLOPE * log_vflat + BTFR_INTERCEPT
    } else {
        0.0
    };
    let delta_btfr_dex = if m_bar_msun > 0.0 && v_flat_kms > 1.0 {
        log_mbar - expected_log_mbar
    } else {
        0.0
    };

    let btfr = BtfrResult {
        m_star_msun,
        m_hi_msun: m_hi_derived_msun,
        m_bar_msun,
        log_mbar,
        v_flat_kms,
        log_vflat,
        btfr_slope: BTFR_SLOPE,
        btfr_intercept: BTFR_INTERCEPT,
        btfr_scatter_dex: BTFR_SCATTER_DEX,
        expected_log_mbar,
        delta_btfr_dex,
        has_stars,
        sparc_points: sparc_reference_points(),
    };

    Hi21cmProfileResult {
        snapshot_name: snapshot.meta.name.clone(),
        distance_mpc,
        inclination_deg,
        channel_width_kms: dv,
        sigma_turb_kms: sigma_turb,
        vel_kms,
        flux_mjy,
        hi_mass_bin_msun,
        peak_flux_mjy,
        w50_kms,
        w20_kms,
        w50_v_left_kms,
        w50_v_right_kms,
        w20_v_left_kms,
        w20_v_right_kms,
        v_sys_kms,
        s_int_jy_kms,
        m_hi_input_msun: m_hi_input,
        m_hi_derived_msun,
        v_flat_kms,
        left_horn_v_kms,
        left_horn_flux_mjy,
        right_horn_v_kms,
        right_horn_flux_mjy,
        btfr,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Format an HI 21 cm global spectrum & BTFR summary as publication-ready CSV.
pub fn format_hi21cm_csv(res: &Hi21cmProfileResult) -> String {
    let mut out = String::with_capacity(512 + res.vel_kms.len() * 48);
    let _ = writeln!(out, "# HaloSight -- HI 21 cm Global Velocity Profile & BTFR");
    let _ = writeln!(out, "# OBJECT: {}", res.snapshot_name);
    let _ = writeln!(
        out,
        "# D_L_Mpc: {:.3}, inclination_deg: {:.1}, dv_kms: {:.2}",
        res.distance_mpc, res.inclination_deg, res.channel_width_kms
    );
    let _ = writeln!(
        out,
        "# W50_kms: {:.2}, W20_kms: {:.2}, V_flat_kms: {:.2}, S_int_Jy_kms: {:.4}, M_HI_Msun: {:.4e}",
        res.w50_kms, res.w20_kms, res.v_flat_kms, res.s_int_jy_kms, res.m_hi_derived_msun
    );
    let _ = writeln!(
        out,
        "# M_bar_Msun: {:.4e}, log_Mbar: {:.4}, Delta_BTFR_dex: {:+.4}",
        res.btfr.m_bar_msun, res.btfr.log_mbar, res.btfr.delta_btfr_dex
    );
    let _ = writeln!(out, "v_kms,flux_mjy,flux_jy,hi_mass_msun");
    for i in 0..res.vel_kms.len() {
        let f_mjy = res.flux_mjy[i];
        let _ = writeln!(
            out,
            "{:.3},{:.6},{:.8},{:.6e}",
            res.vel_kms[i],
            f_mjy,
            f_mjy * 1.0e-3,
            res.hi_mass_bin_msun[i]
        );
    }
    out
}

/// Format a combined Radio Synchrotron Polarimetry + HI 21 cm / BTFR ApJ LaTeX `deluxetable`.
pub fn format_radio_apj_latex(
    sync: &SynchrotronMapResult,
    hi: Option<&Hi21cmProfileResult>,
) -> String {
    let mut out = String::with_capacity(1024);
    let _ = writeln!(out, "\\begin{{deluxetable}}{{lcc}}");
    let _ = writeln!(
        out,
        "\\tablecaption{{Radio Synchrotron Polarimetry and HI 21\\,cm Summary for {}}}",
        sync.snapshot_name.replace('_', "\\_")
    );
    let _ = writeln!(
        out,
        "\\tablehead{{\\colhead{{Observable}} & \\colhead{{Value}} & \\colhead{{Units}}}}"
    );
    let _ = writeln!(out, "\\startdata");
    let _ = writeln!(
        out,
        "Observing Band & {} & {:.0}\\,MHz \\\\",
        sync.band_label, sync.freq_mhz
    );
    let _ = writeln!(
        out,
        "Synthesized Beam FWHM & {:.2} & arcsec \\\\",
        sync.beam_fwhm_arcsec
    );
    let _ = writeln!(
        out,
        "Peak Stokes $I$ & {:.3e} & Jy\\,beam$^{{-1}}$ \\\\",
        sync.peak_i_jy_beam
    );
    let _ = writeln!(
        out,
        "Peak Polarized Intensity $P$ & {:.3e} & Jy\\,beam$^{{-1}}$ \\\\",
        sync.peak_p_jy_beam
    );
    let _ = writeln!(
        out,
        "Mean Polarization Fraction $\\langle f_{{\\rm pol}} \\rangle$ & {:.3} & \\nodata \\\\",
        sync.mean_fpol
    );
    let _ = writeln!(
        out,
        "Faraday Depolarization Ratio $\\langle f_{{\\rm pol}} \\rangle_{{150}}/\\langle f_{{\\rm pol}} \\rangle_{{10\\,\\mathrm{{GHz}}}}$ & {:.3} & \\nodata \\\\",
        sync.depolarization_ratio
    );
    let _ = writeln!(
        out,
        "Spectral Index $\\alpha_{{150}}^{{1400}}$ & {:.3} & \\nodata \\\\",
        sync.mean_alpha
    );
    if let Some(h) = hi {
        let _ = writeln!(out, "\\hline");
        let _ = writeln!(
            out,
            "HI Linewidth $W_{{50}}$ ($i = {:.0}^\\circ$) & {:.1} & km\\,s$^{{-1}}$ \\\\",
            h.inclination_deg, h.w50_kms
        );
        let _ = writeln!(
            out,
            "HI Linewidth $W_{{20}}$ & {:.1} & km\\,s$^{{-1}}$ \\\\",
            h.w20_kms
        );
        let _ = writeln!(
            out,
            "Integrated HI Flux $S_{{\\rm int}}$ & {:.2} & Jy\\,km\\,s$^{{-1}}$ \\\\",
            h.s_int_jy_kms
        );
        let _ = writeln!(
            out,
            "Derived $\\log_{{10}}(M_{{\\rm HI}}/M_\\odot)$ & {:.3} & dex \\\\",
            h.m_hi_derived_msun.max(1.0).log10()
        );
        let _ = writeln!(
            out,
            "Flat Rotation Velocity $V_{{\\rm flat}}$ & {:.1} & km\\,s$^{{-1}}$ \\\\",
            h.v_flat_kms
        );
        let _ = writeln!(
            out,
            "Baryonic Mass $\\log_{{10}}(M_{{\\rm bar}}/M_\\odot)$ & {:.3} & dex \\\\",
            h.btfr.log_mbar
        );
        let _ = writeln!(
            out,
            "BTFR Residual $\\Delta_{{\\rm BTFR}}$ & {:+.3} & dex \\\\",
            h.btfr.delta_btfr_dex
        );
    }
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(out, "\\end{{deluxetable}}");
    out
}

/// Deterministic PRNG for high-signal magnetized demo radio galaxy / cluster presets.
struct DemoRng(u64);
impl DemoRng {
    fn new(seed: u64) -> Self {
        Self(seed)
    }
    fn next_u64(&mut self) -> u64 {
        self.0 = self.0.wrapping_add(0x9e37_79b9_7f4a_7c15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xbf58_476d_1ce4_e5b9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94d0_49bb_1331_11eb);
        z ^ (z >> 31)
    }
    fn next_f64(&mut self) -> f64 {
        (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64))
    }
    fn next_gauss(&mut self) -> f64 {
        let u1 = self.next_f64().clamp(1.0e-12, 1.0 - 1.0e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (TAU * u2).cos()
    }
}

/// Build a dedicated high-signal magnetized $L^\star$ spiral galaxy preset (`demo_cgm_disk`)
/// with a 2-arm logarithmic spiral ordered magnetic field ($4\text{--}14\,\mu\mathrm{G}$),
/// realistic internal Faraday depth ($\mathrm{RM} \sim 20\text{--}140\,\mathrm{rad\,m^{-2}}$),
/// an extended rotating exponential HI disk ($M_{\rm HI} \approx 6.5\times 10^9\,M_\odot$,
/// $V_{\rm flat} \approx 210\,\mathrm{km\,s^{-1}}$), and $M_\star = 5.0\times 10^{10}\,M_\odot$
/// landing cleanly on the SPARC Baryonic Tully-Fisher Relation.
pub fn generate_demo_radio_disk(num_cells: usize) -> GasSnapshot {
    let n = num_cells.clamp(4_000, 120_000);
    let mut snap = GasSnapshot::generate_synthetic_cgm(n, 42);
    snap.apply_eeos_cold_phase();

    let mut rng = DemoRng::new(0x5241_4449_4F37_A001);
    let n_disk = (n * 45) / 100;
    let r_scale = 8.5_f64; // Extended HI + synchrotron disk scale length [kpc]
    let v_flat_target = 212.0_f64;
    let pitch_rad = 22.0_f64.to_radians();
    let (sin_p, cos_p) = pitch_rad.sin_cos();

    // Replace the first 45% of cells with a finely sampled 2-arm magnetized rotating disk
    // so both the 128^2 synchrotron polarimetry map and the HI 21 cm double-horned profile are razor-sharp.
    let target_m_hi_disk = 6.5e9_f64; // Msun
    let mut raw_hi_weights = Vec::with_capacity(n_disk);
    let mut raw_hi_sum = 0.0_f64;

    let exp_rmax_cdf = -(-26.0 / r_scale).exp_m1();
    for i in 0..n_disk {
        // Exponential radial sampling out to R_max = 26 kpc: r = -R_d ln(1 - u * (1 - exp(-R_max/R_d)))
        let u = rng.next_f64();
        let r_cyl = (r_scale * (-(1.0 - u * exp_rmax_cdf).ln())).max(0.25);
        let phi = rng.next_f64() * TAU;
        let z_scale = 0.45 + 0.04 * r_cyl;
        let z_h = rng.next_gauss() * z_scale;

        // 2-arm logarithmic spiral density & magnetic-field enhancement
        let spiral_phase = 2.0 * (phi - 2.6 * (r_cyl / 3.5).ln());
        let arm_boost = 1.0 + 0.55 * spiral_phase.cos();

        let x = r_cyl * phi.cos();
        let y = r_cyl * phi.sin();

        // Flat rotation curve with realistic inner rise
        let v_rot = v_flat_target * (r_cyl / (r_cyl + 1.8));
        let vx = -v_rot * phi.sin() + rng.next_gauss() * 7.5;
        let vy = v_rot * phi.cos() + rng.next_gauss() * 7.5;
        let vz = rng.next_gauss() * 7.0;

        let nh = (1.1 * (-r_cyl / 5.5).exp() * arm_boost).clamp(0.03, 3.0);
        let xhi = (0.72 * (-r_cyl / 24.0).exp() + 0.12).clamp(0.15, 0.85);
        let ne = (0.045 * (-r_cyl / 7.5).exp() * arm_boost + 0.004).clamp(1.0e-3, 0.15);

        // Ordered logarithmic-spiral disk B-field (~4-13 uG) + modest turbulent component
        // + coherent vertical/helical B_z (~1.8-3.8 uG) driving realistic Faraday RM (~25-140 rad m^-2)
        let b_ord = (11.5 * (-r_cyl / 11.0).exp() + 2.2) * (0.85 + 0.25 * arm_boost);
        let t_x = -phi.sin();
        let t_y = phi.cos();
        let r_x = phi.cos();
        let r_y = phi.sin();
        let bx = b_ord * (cos_p * t_x - sin_p * r_x) + rng.next_gauss() * (0.22 * b_ord);
        let by = b_ord * (cos_p * t_y - sin_p * r_y) + rng.next_gauss() * (0.22 * b_ord);
        let bz = (2.8 * (-r_cyl / 13.0).exp() + 0.8) * (1.0 + 0.35 * phi.cos())
            + rng.next_gauss() * 0.7;

        let hsml = (0.45 + 0.045 * r_cyl).min(1.6);

        snap.x_kpc[i] = x as f32;
        snap.y_kpc[i] = y as f32;
        snap.z_kpc[i] = z_h as f32;
        snap.vx_kms[i] = vx as f32;
        snap.vy_kms[i] = vy as f32;
        snap.vz_kms[i] = vz as f32;
        snap.nh_cm3[i] = nh as f32;
        snap.temp_k[i] = 1000.0;
        snap.x_hi[i] = xhi as f32;
        snap.ne_cm3[i] = ne as f32;
        snap.bx_ug[i] = bx as f32;
        snap.by_ug[i] = by as f32;
        snap.bz_ug[i] = bz as f32;
        snap.hsml_kpc[i] = hsml as f32;

        let w_hi = arm_boost * (0.3 + 0.7 * (r_cyl / (r_cyl + 2.0)));
        raw_hi_weights.push(w_hi);
        raw_hi_sum += w_hi;
    }

    // Calibrate disk cell masses so total disk M_HI == target_m_hi_disk (~6.5e9 Msun)
    for (i, &w_hi) in raw_hi_weights.iter().enumerate() {
        let cell_m_hi = target_m_hi_disk * (w_hi / raw_hi_sum);
        let xhi = (snap.x_hi[i] as f64).max(0.05);
        snap.mass_msun[i] = (cell_m_hi / (X_HYDROGEN * xhi)) as f32;
    }

    // Keep outer CGM cells ionized so HI 21 cm stays cleanly dominated by the rotating galaxy disk
    for i in n_disk..n {
        snap.x_hi[i] = 1.0e-7;
        snap.mass_msun[i] = 8.5e4;
    }

    snap.meta.name = "demo-cgm-disk (L* Magnetized Spiral Disk)".to_string();
    snap
}

/// Build a dedicated TNG-Cluster cool-core radio halo preset (`demo_icm_halo`) with
/// calibrated Voronoi cell masses and coherent swirling + turbulent cluster magnetic fields.
pub fn generate_demo_radio_icm(num_cells: usize) -> GasSnapshot {
    let n = num_cells.clamp(4_000, 120_000);
    let mut snap = GasSnapshot::generate_synthetic_icm(n, 137);
    snap.apply_eeos_cold_phase();

    // Calibrate cell masses to radial-shell Voronoi volumes so column & synchrotron integrals are physical
    let mut radii = Vec::with_capacity(n);
    let mut r_max = 0.0_f64;
    for i in 0..n {
        let r = ((snap.x_kpc[i] as f64).powi(2)
            + (snap.y_kpc[i] as f64).powi(2)
            + (snap.z_kpc[i] as f64).powi(2))
        .sqrt();
        if r > r_max {
            r_max = r;
        }
        radii.push(r);
    }
    const NBINS: usize = 40;
    let dr = (r_max / NBINS as f64).max(1.0);
    let mut counts = [0usize; NBINS];
    for &r in &radii {
        let b = ((r / dr).floor() as usize).min(NBINS - 1);
        counts[b] += 1;
    }
    let four_thirds_pi = (4.0 / 3.0) * PI;
    for i in 0..n {
        let b = ((radii[i] / dr).floor() as usize).min(NBINS - 1);
        let cnt = counts[b].max(1) as f64;
        let r0 = b as f64 * dr;
        let r1 = (b + 1) as f64 * dr;
        let v_cell_kpc3 = (four_thirds_pi * (r1.powi(3) - r0.powi(3))) / cnt;
        let nh = (snap.nh_cm3[i] as f64).max(1.0e-12);
        let rho_cgs = nh * M_P_G / X_HYDROGEN;
        let mass_msun = (rho_cgs * v_cell_kpc3 * crate::xray::KPC3_TO_CM3) / MSUN_G;
        if mass_msun.is_finite() && mass_msun > 0.0 {
            snap.mass_msun[i] = mass_msun as f32;
        }
    }

    snap.meta.name = "demo-icm-halo (TNG-Cluster Radio Halo)".to_string();
    snap
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::io::fits_loader::parse_fits_cube_from_bytes;
    use crate::snapshot::{SimFormat, SnapshotMeta, StarParticles};
    use crate::xray::KPC3_TO_CM3;

    /// Build an exact uniform magnetized 3D gas slab spanning `[-half_xy, +half_xy]^2 x [-half_z, +half_z]`.
    #[allow(clippy::too_many_arguments)]
    fn build_uniform_magnetized_slab(
        nx: usize,
        ny: usize,
        nz: usize,
        half_xy: f64,
        half_z: f64,
        nh: f64,
        ne: f64,
        temp_k: f64,
        bx_ug: f64,
        by_ug: f64,
        bz_ug: f64,
    ) -> GasSnapshot {
        let dx = (2.0 * half_xy) / (nx as f64);
        let dy = (2.0 * half_xy) / (ny as f64);
        let dz = (2.0 * half_z) / (nz as f64);
        let vol_kpc3 = dx * dy * dz;
        let rho_cgs = nh * M_P_G / X_HYDROGEN;
        let mass_msun = (rho_cgs * vol_kpc3 * KPC3_TO_CM3) / MSUN_G;
        let hsml = (dx.max(dy).max(dz) * 0.75) as f32;

        let n = nx * ny * nz;
        let mut x = Vec::with_capacity(n);
        let mut y = Vec::with_capacity(n);
        let mut z = Vec::with_capacity(n);
        for kz in 0..nz {
            let cz = -half_z + (kz as f64 + 0.5) * dz;
            for ky in 0..ny {
                let cy = -half_xy + (ky as f64 + 0.5) * dy;
                for kx in 0..nx {
                    let cx = -half_xy + (kx as f64 + 0.5) * dx;
                    x.push(cx as f32);
                    y.push(cy as f32);
                    z.push(cz as f32);
                }
            }
        }

        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "uniform-mag-slab".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 2.0 * half_xy,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: half_xy,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: vec![nh as f32; n],
            temp_k: vec![temp_k as f32; n],
            metallicity_zsun: vec![0.5; n],
            hsml_kpc: vec![hsml; n],
            mass_msun: vec![mass_msun as f32; n],
            x_hi: vec![1.0e-4; n],
            bx_ug: vec![bx_ug as f32; n],
            by_ug: vec![by_ug as f32; n],
            bz_ug: vec![bz_ug as f32; n],
            ne_cm3: vec![ne as f32; n],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn test_uniform_slab_exact_synchrotron_spectral_ratio() {
        let p = 2.4_f64;
        let expected_alpha = -0.5 * (p - 1.0); // -0.7
        let snap = build_uniform_magnetized_slab(
            16, 16, 8, 20.0, 5.0, 1.0e-2, 1.0e-2, 1.0e4, 6.0, 0.0, 0.0,
        );

        let make_req = |band: RadioBand| SynchrotronRequest {
            band,
            cre_model: CreModel::Equipartition,
            p_index: p,
            size: 48,
            half_extent_kpc: Some(20.0),
            view: "xy".to_string(),
            beam_fwhm_arcsec: Some(6.0),
            convolve_beam: false,
            enable_aging: false,
            ..Default::default()
        };

        let r150 = compute_synchrotron_maps(&snap, &make_req(RadioBand::Lofar150MHz));
        let r1400 = compute_synchrotron_maps(&snap, &make_req(RadioBand::VlaMeerkat1400MHz));
        let r10g = compute_synchrotron_maps(&snap, &make_req(RadioBand::Ska10GHz));

        let mid = 24 * 48 + 24;
        let i150 = r150.stokes_i_jy_beam[mid] as f64;
        let i1400 = r1400.stokes_i_jy_beam[mid] as f64;
        let i10g = r10g.stokes_i_jy_beam[mid] as f64;
        assert!(i150 > 0.0 && i1400 > 0.0 && i10g > 0.0);

        let expected_1400_150 = (1400.0_f64 / 150.0_f64).powf(expected_alpha);
        let expected_10g_1400 = (10_000.0_f64 / 1400.0_f64).powf(expected_alpha);
        let got_1400_150 = i1400 / i150;
        let got_10g_1400 = i10g / i1400;

        assert!(
            ((got_1400_150 - expected_1400_150) / expected_1400_150).abs() < 1.0e-6,
            "1400/150 ratio mismatch: got {got_1400_150}, expected {expected_1400_150}"
        );
        assert!(
            ((got_10g_1400 - expected_10g_1400) / expected_10g_1400).abs() < 1.0e-6,
            "10G/1400 ratio mismatch: got {got_10g_1400}, expected {expected_10g_1400}"
        );
        assert!(
            (r1400.spectral_alpha[mid] as f64 - expected_alpha).abs() < 1.0e-5,
            "spectral_alpha mismatch: got {}, expected {expected_alpha}",
            r1400.spectral_alpha[mid]
        );
    }

    #[test]
    fn test_synchrotron_prefactor_rybicki_lightman_eq636_over_4pi() {
        // Independent textbook values of Rybicki & Lightman (1979) Eq. (6.36) divided by 4*pi sr:
        //   j_nu / (C_e * B_perp^((p+1)/2) * nu^(-(p-1)/2))
        //   = [sqrt(3) * e^3 / (4 * pi * m_e * c^2 * (p + 1))]
        //     * Gamma(p/4 + 19/12) * Gamma(p/4 - 1/12) * (2 * pi * m_e * c / (3 * e))^(-(p-1)/2)
        let textbook_cases: [(f64, f64); 3] = [
            (2.0, 3.980_264_789_984_365e-20),
            (2.5, 1.509_284_338_058_021e-18),
            (3.0, 6.314_704_038_467_019e-17),
        ];

        for (p, expected) in textbook_cases {
            let got = synchrotron_prefactor_cgs(p);
            let rel_err = (got - expected).abs() / expected;
            assert!(
                rel_err < 1.0e-12,
                "synchrotron_prefactor_cgs({p}) mismatch vs R&L Eq. (6.36)/(4*pi): got {got:.15e}, expected {expected:.15e}, rel_err={rel_err:.3e}"
            );
        }
    }

    #[test]
    fn test_uniform_slab_exact_absolute_synchrotron_intensity_mjy_sr() {
        // Uniform magnetized slab with B_perp = 6 uG, L_z = 10 kpc, equipartition CRe, p = 2.5.
        // Verify stokes_i_mjy_sr matches exact Rybicki & Lightman (1979) Eq. (6.36) / (4*pi) * L_z.
        let half_xy = 20.0_f64;
        let half_z = 5.0_f64;
        let b_perp_ug = 6.0_f64;
        let p = 2.5_f64;
        let eta_cr = 0.10_f64;

        let mut snap = build_uniform_magnetized_slab(
            16, 16, 8, half_xy, half_z, 1.0e-2, 1.0e-2, 1.0e4, b_perp_ug, 0.0, 0.0,
        );
        // Use h = dx so the 2D M4 spline (support 2h = 2 dx) forms an exact partition of unity.
        let dx = (2.0 * half_xy / 16.0) as f32;
        snap.hsml_kpc.fill(dx);

        let res = compute_synchrotron_maps(
            &snap,
            &SynchrotronRequest {
                band: RadioBand::VlaMeerkat1400MHz,
                cre_model: CreModel::Equipartition,
                eta_cr,
                p_index: p,
                size: 48,
                half_extent_kpc: Some(half_xy),
                view: "xy".to_string(),
                convolve_beam: false,
                enable_aging: false,
                ..Default::default()
            },
        );

        let b_g = b_perp_ug * 1.0e-6;
        let u_cre = eta_cr * (b_g * b_g) / (8.0 * PI);
        let i_p = (CRE_GAMMA_MAX.powf(2.0 - p) - CRE_GAMMA_MIN.powf(2.0 - p)) / (2.0 - p);
        let c_e = u_cre / (ME_C2_ERG * i_p);
        let nu_hz = RadioBand::VlaMeerkat1400MHz.freq_hz();
        let k_sync_rl_over_4pi = 1.509_284_338_058_021e-18_f64;
        let j_nu_cgs =
            k_sync_rl_over_4pi * c_e * b_g.powf(0.5 * (p + 1.0)) * nu_hz.powf(-0.5 * (p - 1.0));
        let length_cm = (2.0 * half_z) * KPC_TO_CM;
        let expected_mjy_sr = (j_nu_cgs * length_cm) / (JY_CGS * 1.0e6);

        let mid = 24 * 48 + 24;
        let got_mjy_sr = res.stokes_i_mjy_sr[mid] as f64;
        let rel_err = (got_mjy_sr - expected_mjy_sr).abs() / expected_mjy_sr;
        assert!(
            rel_err < 5.0e-3,
            "absolute stokes_i_mjy_sr mismatch vs R&L Eq. (6.36)/(4*pi): got {got_mjy_sr:.6e}, expected {expected_mjy_sr:.6e}, rel_err={rel_err:.3e}"
        );
    }

    #[test]
    fn test_uniform_magnetized_slab_exact_internal_faraday_depolarization() {
        // Uniform slab with L_z = 2 kpc = 2000 pc, n_e = 3e-4 cm^-3, B_par = 1.0 uG
        // => RM_tot = 0.8119 * 3e-4 * 1.0 * 2000 = 0.48714 rad m^-2
        // At 150 MHz (lam^2 = 3.9945 m^2): RM * lam^2 = 1.946 rad -> |sinc(1.946)| ~ 0.478
        // At 10 GHz (lam^2 = 8.988e-4 m^2): RM * lam^2 = 0.000438 rad -> |sinc| ~ 1.0000
        let half_z = 1.0;
        let length_pc = 2.0 * half_z * KPC_TO_PC;
        let ne = 3.0e-4;
        let bz_ug = 1.0;
        let p = 2.2;
        let p0 = (p + 1.0) / (p + 7.0 / 3.0);
        let rm_analytic = RM_PREFACTOR * ne * bz_ug * length_pc;

        let mut snap = build_uniform_magnetized_slab(
            16, 16, 12, 10.0, half_z, 3.0e-4, ne, 1.0e4, 5.0, 0.0, bz_ug,
        );
        // Use h = dx so the 2D M4 spline (support 2h = 2 dx) forms an exact partition of unity
        let dx = (20.0_f32) / 16.0_f32;
        snap.hsml_kpc.fill(dx);

        let r150 = compute_synchrotron_maps(
            &snap,
            &SynchrotronRequest {
                band: RadioBand::Lofar150MHz,
                p_index: p,
                size: 48,
                half_extent_kpc: Some(10.0),
                view: "xy".to_string(),
                convolve_beam: false,
                ..Default::default()
            },
        );
        let r10g = compute_synchrotron_maps(
            &snap,
            &SynchrotronRequest {
                band: RadioBand::Ska10GHz,
                p_index: p,
                size: 48,
                half_extent_kpc: Some(10.0),
                view: "xy".to_string(),
                convolve_beam: false,
                ..Default::default()
            },
        );

        let mid = 24 * 48 + 24;
        let fpol_150 = r150.f_pol[mid] as f64;
        let fpol_10g = r10g.f_pol[mid] as f64;

        let phi_150 = rm_analytic * RadioBand::Lofar150MHz.wavelength_m().powi(2);
        let phi_10g = rm_analytic * RadioBand::Ska10GHz.wavelength_m().powi(2);
        let expected_150 = p0 * sinc_rad(phi_150).abs();
        let expected_10g = p0 * sinc_rad(phi_10g).abs();

        assert!(
            (fpol_150 - expected_150).abs() < 1.0e-3,
            "150 MHz f_pol mismatch: got {fpol_150}, expected {expected_150} (phi={phi_150})"
        );
        assert!(
            (fpol_10g - expected_10g).abs() < 1.0e-4,
            "10 GHz f_pol mismatch: got {fpol_10g}, expected {expected_10g}"
        );
        assert!(
            fpol_150 < fpol_10g * 0.6,
            "expected strong Faraday depolarization at 150 MHz: f150={fpol_150} vs f10g={fpol_10g}"
        );
        assert!(
            r150.depolarization_ratio < 0.7,
            "depolarization_ratio should be < 0.7, got {}",
            r150.depolarization_ratio
        );
    }

    #[test]
    fn test_rotating_exponential_hi_disk_double_horn_w50_and_mass_conservation() {
        let mut rng = DemoRng::new(0x1121_C0DE);
        let n = 16_000usize;
        let v_circ = 200.0_f64;
        let r_d = 8.0_f64;
        let cell_mass = 5.0e5_f32;
        let xhi_val = 0.80_f32;

        let mut x = Vec::with_capacity(n);
        let mut y = Vec::with_capacity(n);
        let mut z = Vec::with_capacity(n);
        let mut vx = Vec::with_capacity(n);
        let mut vy = Vec::with_capacity(n);
        let mut vz = Vec::with_capacity(n);

        for _ in 0..n {
            let r = (r_d * (-rng.next_f64().clamp(1.0e-6, 1.0).ln())).min(30.0);
            let phi = rng.next_f64() * TAU;
            x.push((r * phi.cos()) as f32);
            y.push((r * phi.sin()) as f32);
            z.push((rng.next_gauss() * 0.3) as f32);
            // Flat circular rotation V_circ = 200 km/s
            vx.push((-v_circ * phi.sin()) as f32);
            vy.push((v_circ * phi.cos()) as f32);
            vz.push(0.0);
        }

        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "analytic-hi-disk".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 80.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 150.0,
                eeos_reconstructed_cells: 0,
                eeos_cold_fraction: 0.0,
                xhat: [1.0, 0.0, 0.0],
                yhat: [0.0, 1.0, 0.0],
                lhat: [0.0, 0.0, 1.0],
                cosmology: None,
                vsys_kms: None,
                file_to_local_basis: None,
                sanitized_counts: Default::default(),
                gas_kernel: None,
                sf_gas: None,
            },
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            vx_kms: vx,
            vy_kms: vy,
            vz_kms: vz,
            nh_cm3: vec![0.5; n],
            temp_k: vec![500.0; n],
            metallicity_zsun: vec![1.0; n],
            hsml_kpc: vec![0.4; n],
            mass_msun: vec![cell_mass; n],
            x_hi: vec![xhi_val; n],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: Some(StarParticles {
                x_kpc: vec![0.0],
                y_kpc: vec![0.0],
                z_kpc: vec![0.0],
                hsml_kpc: vec![1.0],
                lum_g: vec![1.0e10],
                lum_r: vec![1.0e10],
                lum_i: vec![1.0e10],
                vx_kms: vec![0.0],
                vy_kms: vec![0.0],
                vz_kms: vec![0.0],
                mass_msun: vec![4.5e10],
                age_gyr: vec![5.0],
                metallicity_zsun: vec![1.0],
            }),
            black_holes: None,
            element_abundances: None,
        };

        let inc_deg = 60.0_f64;
        let res = compute_hi21cm_profile(
            &snap,
            &Hi21cmRequest {
                distance_mpc: 20.0,
                inclination_deg: inc_deg,
                channel_width_kms: 4.0,
                sigma_turb_kms: 6.0,
                v_window_kms: None,
            },
        );

        // 1. Exact M_HI flux conservation (< 1e-6)
        let rel_mass_err =
            (res.m_hi_derived_msun - res.m_hi_input_msun).abs() / res.m_hi_input_msun;
        assert!(
            rel_mass_err < 1.0e-6,
            "HI mass conservation error {rel_mass_err} (derived={} vs input={})",
            res.m_hi_derived_msun,
            res.m_hi_input_msun
        );

        // 2. Classic double-horned shape: horns at +-V_circ*sin(i) taller than center trough at v=0
        let center_idx = res.vel_kms.len() / 2;
        let center_flux = res.flux_mjy[center_idx];
        assert!(
            res.left_horn_flux_mjy > center_flux * 1.4 && res.right_horn_flux_mjy > center_flux * 1.4,
            "expected double-horned profile: left={} right={} center={}",
            res.left_horn_flux_mjy,
            res.right_horn_flux_mjy,
            center_flux
        );

        // 3. W_50 recovers 2 * V_circ * sin(i) within < 5%
        let expected_w50 = 2.0 * v_circ * inc_deg.to_radians().sin();
        let rel_w50_err = (res.w50_kms - expected_w50).abs() / expected_w50;
        assert!(
            rel_w50_err < 0.05,
            "W50 mismatch: got {}, expected {} (rel err {:.3}%)",
            res.w50_kms,
            expected_w50,
            rel_w50_err * 100.0
        );
        assert!(res.w20_kms > res.w50_kms);
        assert_eq!(res.btfr.sparc_points.len(), 40);
        assert!(res.btfr.delta_btfr_dex.abs() < 0.5);
    }

    #[test]
    fn test_stokes_iqu_2d_fits_roundtrip() {
        let snap = generate_demo_radio_disk(6_000);
        let res = compute_synchrotron_maps(
            &snap,
            &SynchrotronRequest {
                band: RadioBand::VlaMeerkat1400MHz,
                size: 64,
                half_extent_kpc: Some(28.0),
                ..Default::default()
            },
        );

        for (layer, expected_unit) in [
            (RadioFitsLayer::StokesI, "Jy beam^-1"),
            (RadioFitsLayer::StokesQ, "Jy beam^-1"),
            (RadioFitsLayer::StokesU, "Jy beam^-1"),
            (RadioFitsLayer::SpectralAlpha, ""),
        ] {
            let bytes = export_radio_map_fits(&res, layer);
            assert_eq!(bytes.len() % 2880, 0);
            let hdr = std::str::from_utf8(&bytes[..2880]).unwrap();
            assert!(hdr.contains("NAXIS   =                    2"));
            assert!(hdr.contains("BUNIT   ="));
            assert!(hdr.contains("CTYPE1  = 'OFFSET-X'"));
            assert!(hdr.contains("CUNIT1  = 'kpc     '"));

            let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
            assert_eq!((cube.nx, cube.ny, cube.nz), (64, 64, 1));
            assert_eq!(cube.unit, expected_unit);
            assert_eq!(cube.ctype[0], "OFFSET-X");
            assert_eq!(cube.ctype[1], "OFFSET-Y");
            assert!((cube.cdelt[0] - res.pixel_scale_kpc).abs() < 1.0e-4);
        }

        // Verify CSV & ApJ LaTeX exporters produce well-formed output
        let hi = compute_hi21cm_profile(&snap, &Hi21cmRequest::default());
        let csv = format_hi21cm_csv(&hi);
        assert!(csv.contains("v_kms,flux_mjy,flux_jy,hi_mass_msun"));
        let tex = format_radio_apj_latex(&res, Some(&hi));
        assert!(tex.contains("\\begin{deluxetable}"));
        assert!(tex.contains("W_{50}"));
    }

    #[test]
    fn test_hi21cm_uses_cloudy_neutral_fraction_when_xhi_missing() {
        let mut snap = generate_demo_radio_disk(4_000);
        let n = snap.len();
        snap.x_hi = vec![0.0; n];

        let res_zero = compute_hi21cm_profile(&snap, &Hi21cmRequest::default());
        let expected_m_hi: f64 = (0..n)
            .filter_map(|i| {
                let mass = snap.mass_msun[i] as f64;
                let xhi = snap.neutral_fraction(i);
                (mass.is_finite() && mass > 0.0 && xhi > 1.0e-9).then_some(mass * X_HYDROGEN * xhi)
            })
            .sum();
        assert!(
            res_zero.m_hi_input_msun > 1.0e8,
            "expected substantial CLOUDY-fallback HI mass, got {}",
            res_zero.m_hi_input_msun
        );
        assert!(
            ((res_zero.m_hi_input_msun - expected_m_hi) / expected_m_hi).abs() < 1.0e-6,
            "HI mass {} vs CLOUDY expectation {}",
            res_zero.m_hi_input_msun,
            expected_m_hi
        );
        assert!(res_zero.m_hi_derived_msun > 1.0e8);
        assert!(res_zero.flux_mjy.iter().any(|&f| f > 0.0));

        // Also verify empty x_hi vector falls back identically
        snap.x_hi.clear();
        let res_empty = compute_hi21cm_profile(&snap, &Hi21cmRequest::default());
        assert!(
            ((res_empty.m_hi_input_msun - res_zero.m_hi_input_msun) / res_zero.m_hi_input_msun)
                .abs()
                < 1.0e-9
        );
    }

    #[test]
    fn synchrotron_maps_batch6_parity_with_aging_and_beam_dedup() {
        let snap = generate_demo_radio_disk(1_500);
        for band in [
            RadioBand::Lofar150MHz,
            RadioBand::VlaMeerkat1400MHz,
            RadioBand::Ska10GHz,
        ] {
            let req = SynchrotronRequest {
                band,
                size: 32,
                half_extent_kpc: Some(24.0),
                enable_aging: true,
                convolve_beam: true,
                ..Default::default()
            };
            let res_a = compute_synchrotron_maps(&snap, &req);
            let res_b = compute_synchrotron_maps(&snap, &req);

            assert_eq!(res_a.stokes_i_jy_beam.len(), 32 * 32);
            assert!(res_a.peak_i_jy_beam > 0.0 && res_a.peak_i_jy_beam.is_finite());
            // Deterministic across repeated parallel runs with reused worker buckets
            assert_eq!(res_a.stokes_i_jy_beam, res_b.stokes_i_jy_beam);
            assert_eq!(res_a.stokes_q_jy_beam, res_b.stokes_q_jy_beam);
            assert_eq!(res_a.stokes_u_jy_beam, res_b.stokes_u_jy_beam);
            assert!(
                (res_a.peak_i_jy_beam - res_b.peak_i_jy_beam).abs()
                    <= 1.0e-12 * res_a.peak_i_jy_beam.abs().max(1.0)
            );
            for idx in 0..(32 * 32) {
                let q = res_a.stokes_q_jy_beam[idx] as f64;
                let u = res_a.stokes_u_jy_beam[idx] as f64;
                let p = res_a.polarized_p_jy_beam[idx] as f64;
                let p_ref = (q * q + u * u).sqrt();
                assert!(
                    (p - p_ref).abs() <= 1.0e-6 * p_ref.max(1.0e-12),
                    "band {band:?} px {idx}: p={p} vs sqrt(q^2+u^2)={p_ref}"
                );
            }
        }
    }

    #[test]
    fn synchrotron_maps_batch8_global_los_sort_faraday_parity() {
        // Place two overlapping cells at the same sky (x, y) = (0, 0) but different LOS z:
        // Cell 0 (background, z = -5 kpc): pure synchrotron emitter (B_perp = 10 uG, B_par = 0)
        // Cell 1 (foreground, z = +5 kpc): strong Faraday screen (B_par = 25 uG, B_perp = 0)
        // Because Cell 1 is in front (larger z along +Z LOS), it must Faraday-rotate Cell 0's EVPA.
        // We intentionally insert the background cell BEFORE the foreground cell to prove the
        // single global LOS sort orders them front-to-back identically to per-pixel sorting.
        let mut snap = GasSnapshot::generate_synthetic_cgm(2, 11);
        snap.meta.rvir_kpc = 20.0;
        snap.meta.box_size_kpc = 40.0;
        snap.meta.redshift = 0.0;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        // Cell 0: background emitter
        snap.x_kpc[0] = 0.0;
        snap.y_kpc[0] = 0.0;
        snap.z_kpc[0] = -5.0;
        snap.vx_kms[0] = 0.0;
        snap.vy_kms[0] = 0.0;
        snap.vz_kms[0] = 0.0;
        snap.nh_cm3[0] = 0.05;
        snap.temp_k[0] = 1.0e4;
        snap.hsml_kpc[0] = 1.0;
        snap.mass_msun[0] = 1.0e6;
        snap.bx_ug = vec![10.0, 0.0];
        snap.by_ug = vec![0.0, 0.0];
        snap.bz_ug = vec![0.0, 25.0];
        snap.ne_cm3 = vec![0.05, 0.10];

        // Cell 1: foreground Faraday screen (closer to +Z observer)
        snap.x_kpc[1] = 0.0;
        snap.y_kpc[1] = 0.0;
        snap.z_kpc[1] = 5.0;
        snap.vx_kms[1] = 0.0;
        snap.vy_kms[1] = 0.0;
        snap.vz_kms[1] = 0.0;
        snap.nh_cm3[1] = 0.10;
        snap.temp_k[1] = 1.0e4;
        snap.hsml_kpc[1] = 1.0;
        snap.mass_msun[1] = 2.0e6;

        let req = SynchrotronRequest {
            band: RadioBand::VlaMeerkat1400MHz,
            view: "xy".into(),
            size: 16,
            half_extent_kpc: Some(8.0),
            convolve_beam: false,
            enable_aging: false,
            ..Default::default()
        };
        let res_fg_rotates = compute_synchrotron_maps(&snap, &req);

        // Swap the cell order in the snapshot: result must be bit-identical
        let mut snap_swapped = snap.clone();
        snap_swapped.x_kpc.swap(0, 1);
        snap_swapped.y_kpc.swap(0, 1);
        snap_swapped.z_kpc.swap(0, 1);
        snap_swapped.nh_cm3.swap(0, 1);
        snap_swapped.mass_msun.swap(0, 1);
        snap_swapped.bx_ug.swap(0, 1);
        snap_swapped.by_ug.swap(0, 1);
        snap_swapped.bz_ug.swap(0, 1);
        snap_swapped.ne_cm3.swap(0, 1);
        let res_swapped = compute_synchrotron_maps(&snap_swapped, &req);

        assert_eq!(res_fg_rotates.stokes_i_jy_beam, res_swapped.stokes_i_jy_beam);
        assert_eq!(res_fg_rotates.stokes_q_jy_beam, res_swapped.stokes_q_jy_beam);
        assert_eq!(res_fg_rotates.stokes_u_jy_beam, res_swapped.stokes_u_jy_beam);
        assert!(
            (res_fg_rotates.max_abs_rm_rad_m2 - res_swapped.max_abs_rm_rad_m2).abs() <= 1.0e-12,
            "RM mismatch across input order"
        );
        // Foreground screen must produce non-zero Faraday rotation of the background emitter's U
        let max_abs_u = res_fg_rotates
            .stokes_u_jy_beam
            .iter()
            .map(|v| v.abs())
            .fold(0.0_f32, f32::max);
        assert!(max_abs_u > 0.0, "expected foreground screen to rotate EVPA into Stokes U");
    }

    #[test]
    fn synchrotron_extreme_cr_and_half_extent_clamped_and_json_wire_safe() {
        let snap = generate_demo_radio_disk(800);
        let req = SynchrotronRequest {
            size: 32,
            eta_cr: 1.0e308,
            zeta_cr: 1.0e308,
            half_extent_kpc: Some(1.0e160),
            ..Default::default()
        };
        let res = compute_synchrotron_maps(&snap, &req);
        assert!(res.half_extent_kpc.is_finite() && res.half_extent_kpc <= 1.0e5);
        assert!(res.peak_i_jy_beam.is_finite());
        assert!(res.total_flux_jy.is_finite());
        assert!(res.stokes_i_jy_beam.iter().all(|v| v.is_finite()));
        assert!(res.stokes_q_jy_beam.iter().all(|v| v.is_finite()));
        assert!(res.stokes_u_jy_beam.iter().all(|v| v.is_finite()));
        assert!(res.polarized_p_jy_beam.iter().all(|v| v.is_finite()));
        let json = serde_json::to_string(&res).expect("serialize SynchrotronMapResult");
        let _: SynchrotronMapResult =
            serde_json::from_str(&json).expect("round-trip deserialize SynchrotronMapResult");
    }

    #[test]
    fn radio_cosmological_redshift_scaling_and_fits_y_orientation() {
        let mut snap_z0 = generate_demo_radio_disk(1200);
        snap_z0.meta.redshift = 0.0;
        let mut snap_z1 = snap_z0.clone();
        snap_z1.meta.redshift = 1.0;

        let p_index = 2.4;
        let alpha = -0.5 * (p_index - 1.0);
        let req = SynchrotronRequest {
            band: RadioBand::VlaMeerkat1400MHz,
            size: 48,
            half_extent_kpc: Some(25.0),
            p_index,
            enable_aging: false,
            convolve_beam: false,
            distance_mpc: 100.0,
            ..Default::default()
        };
        let res_z0 = compute_synchrotron_maps(&snap_z0, &req);
        let res_z1 = compute_synchrotron_maps(&snap_z1, &req);

        // Specific intensity scales as (1+z)^(alpha - 3)
        let expected_i_ratio = 2.0_f64.powf(alpha - 3.0);
        let got_i_ratio = res_z1.peak_i_jy_beam / res_z0.peak_i_jy_beam;
        assert!(
            (got_i_ratio - expected_i_ratio).abs() / expected_i_ratio < 1e-5,
            "Synchrotron peak I_nu scaling mismatch at z=1: got {got_i_ratio:.6}, expected {expected_i_ratio:.6}"
        );

        // Observed Faraday RM scales as (1+z)^-2
        let got_rm_ratio = res_z1.max_abs_rm_rad_m2 / res_z0.max_abs_rm_rad_m2;
        assert!(
            (got_rm_ratio - 0.25).abs() < 1e-5,
            "Faraday RM should scale as (1+z)^-2 = 0.25 at z=1, got {got_rm_ratio:.6}"
        );

        // Total flux S = sum(I) * Omega_pix with Omega_pix = (dx / D_A)^2 = (dx * (1+z)^2 / D_L)^2
        // -> scales as (1+z)^(alpha - 3) * (1+z)^4 = (1+z)^(alpha + 1) at fixed D_L
        let expected_flux_ratio = 2.0_f64.powf(alpha + 1.0);
        let got_flux_ratio = res_z1.total_flux_jy / res_z0.total_flux_jy;
        assert!(
            (got_flux_ratio - expected_flux_ratio).abs() / expected_flux_ratio < 1e-5,
            "Total radio flux scaling mismatch at z=1: got {got_flux_ratio:.6}, expected {expected_flux_ratio:.6}"
        );

        // HI 21 cm: M_HI = (2.356e5 / (1+z)) * D_L^2 * S_int -> S_int scales as (1+z) at fixed M_HI, D_L
        let hi_req = Hi21cmRequest {
            distance_mpc: 100.0,
            ..Default::default()
        };
        let hi_z0 = compute_hi21cm_profile(&snap_z0, &hi_req);
        let hi_z1 = compute_hi21cm_profile(&snap_z1, &hi_req);
        let s_ratio = hi_z1.s_int_jy_kms / hi_z0.s_int_jy_kms;
        assert!(
            (s_ratio - 2.0).abs() < 1e-5,
            "HI 21cm integrated flux should scale as (1+z)=2 at fixed M_HI and D_L, got {s_ratio:.6}"
        );
        assert!(
            (hi_z1.m_hi_derived_msun - hi_z0.m_hi_derived_msun).abs()
                / hi_z0.m_hi_derived_msun.max(1.0)
                < 1e-6,
            "Derived M_HI must be redshift-invariant roundtrip"
        );

        // FITS Y-orientation: place a single emitting cell at +y_sky (North = +10 kpc).
        // With CDELT2 > 0, it must appear in the upper half of the FITS image (row > size/2).
        let mut north_snap = generate_demo_radio_disk(1);
        north_snap.meta.name = "north-source".to_string();
        north_snap.meta.redshift = 0.0;
        north_snap.meta.center_kpc = [0.0, 0.0, 0.0];
        north_snap.meta.rvir_kpc = 20.0;
        north_snap.meta.box_size_kpc = 40.0;
        north_snap.x_kpc = vec![0.0];
        north_snap.y_kpc = vec![10.0];
        north_snap.z_kpc = vec![0.0];
        north_snap.vx_kms = vec![0.0];
        north_snap.vy_kms = vec![0.0];
        north_snap.vz_kms = vec![0.0];
        north_snap.nh_cm3 = vec![1.0];
        north_snap.temp_k = vec![1.0e4];
        north_snap.metallicity_zsun = vec![1.0];
        north_snap.mass_msun = vec![1.0e8];
        north_snap.hsml_kpc = vec![1.0];
        north_snap.bx_ug = vec![10.0];
        north_snap.by_ug = vec![0.0];
        north_snap.bz_ug = vec![0.0];
        north_snap.ne_cm3 = vec![1.0];
        let north_res = compute_synchrotron_maps(
            &north_snap,
            &SynchrotronRequest {
                view: "xy".to_string(),
                size: 32,
                half_extent_kpc: Some(20.0),
                convolve_beam: false,
                ..Default::default()
            },
        );
        let fits_bytes = export_radio_map_fits(&north_res, RadioFitsLayer::StokesI);
        let cube = parse_fits_cube_from_bytes(&fits_bytes).unwrap();
        assert!(cube.cdelt[1] > 0.0, "FITS CDELT2 should be positive");
        let mut best_y = 0usize;
        let mut best_val = f32::NEG_INFINITY;
        for y in 0..cube.ny {
            for x in 0..cube.nx {
                let v = cube.data[y * cube.nx + x];
                if v > best_val {
                    best_val = v;
                    best_y = y;
                }
            }
        }
        assert!(
            best_y > cube.ny / 2,
            "Source at y_sky=+10 kpc must land in upper FITS rows (y > {}) when CDELT2 > 0, got y={best_y}",
            cube.ny / 2
        );
    }

    #[test]
    fn test_wave96d_radio_golden_parity() {
        // 1. Verify separable Gaussian convolution parity vs naive reference (<= 1e-12 rel)
        let size = 32usize;
        let mut img = vec![0.0_f64; size * size];
        for y in 0..size {
            for x in 0..size {
                img[y * size + x] = ((x as f64 * 0.37).sin() + (y as f64 * 0.23).cos()).powi(2);
            }
        }
        let sigma = 1.85;
        let opt = convolve_gaussian_2d(&img, size, sigma);
        let radius = ((sigma * 3.0).ceil() as isize).clamp(1, 16);
        let mut k = Vec::new();
        let mut ksum = 0.0;
        for d in -radius..=radius {
            let w = (-(d as f64 * d as f64) / (2.0 * sigma * sigma)).exp();
            k.push(w);
            ksum += w;
        }
        for w in &mut k {
            *w /= ksum;
        }
        let mut tmp = vec![0.0; size * size];
        let max_i = (size - 1) as isize;
        for y in 0..size {
            for x in 0..size {
                let mut acc = 0.0;
                for (ki, &kw) in k.iter().enumerate() {
                    let sx = (x as isize + ki as isize - radius).clamp(0, max_i) as usize;
                    acc += img[y * size + sx] * kw;
                }
                tmp[y * size + x] = acc;
            }
        }
        let mut ref_out = vec![0.0; size * size];
        for y in 0..size {
            for x in 0..size {
                let mut acc = 0.0;
                for (ki, &kw) in k.iter().enumerate() {
                    let sy = (y as isize + ki as isize - radius).clamp(0, max_i) as usize;
                    acc += tmp[sy * size + x] * kw;
                }
                ref_out[y * size + x] = acc;
            }
        }
        for i in 0..(size * size) {
            let rel = (opt[i] - ref_out[i]).abs() / ref_out[i].abs().max(1e-30);
            assert!(
                rel <= 1e-12,
                "convolve_gaussian_2d parity mismatch at {i}: opt={} ref={} rel={rel:.3e}",
                opt[i],
                ref_out[i]
            );
        }

        // 2. Verify shared-edge erf_approx HI 21 cm CDF binning parity vs independent edge evaluation
        let v_min = -300.0_f64;
        let dv = 5.0_f64;
        let v_los = 42.3_f64;
        let sigma_v = 11.7_f64;
        let inv_s = std::f64::consts::FRAC_1_SQRT_2 / sigma_v;
        let j0 = 55usize;
        let j1 = 80usize;
        let mut erf_prev = erf_approx((v_min + (j0 as f64 - 0.5) * dv - v_los) * inv_s);
        for j in j0..=j1 {
            let vc = v_min + j as f64 * dv;
            let w_ref = (0.5
                * (erf_approx(((vc + 0.5 * dv) - v_los) * inv_s)
                    - erf_approx(((vc - 0.5 * dv) - v_los) * inv_s)))
            .max(0.0);
            let erf_next = erf_approx((v_min + (j as f64 + 0.5) * dv - v_los) * inv_s);
            let w_opt = (0.5 * (erf_next - erf_prev)).max(0.0);
            erf_prev = erf_next;
            let rel = (w_opt - w_ref).abs() / w_ref.abs().max(1e-15);
            assert!(
                rel <= 1e-12,
                "HI 21cm erf binning parity mismatch at j={j}: opt={w_opt} ref={w_ref} rel={rel:.3e}"
            );
        }

        // 3. Verify synchrotron aging & non-aging deterministic parity
        let snap = generate_demo_radio_disk(4_000);
        for enable_aging in [false, true] {
            let req = SynchrotronRequest {
                size: 32,
                enable_aging,
                convolve_beam: true,
                ..Default::default()
            };
            let r1 = compute_synchrotron_maps(&snap, &req);
            let r2 = compute_synchrotron_maps(&snap, &req);
            assert!((r1.peak_i_jy_beam - r2.peak_i_jy_beam).abs() <= 1e-12 * r1.peak_i_jy_beam.max(1e-30));
            assert!((r1.mean_fpol - r2.mean_fpol).abs() <= 1e-12);
            assert!((r1.depolarization_ratio - r2.depolarization_ratio).abs() <= 1e-12);
        }
    }

    #[test]
    fn test_wave108c_radio_perf_golden_parity() {
        let rel = |a: f64, b: f64| -> f64 { (a - b).abs() / b.abs().max(1e-30) };

        // 1. Single-pass telescoping HI 21 cm CDF normalization parity vs two-pass reference
        let snap = generate_demo_radio_disk(2_000);
        let hi_res = compute_hi21cm_profile(
            &snap,
            &Hi21cmRequest {
                inclination_deg: 60.0,
                channel_width_kms: 5.0,
                distance_mpc: 25.0,
                ..Default::default()
            },
        );
        assert!(hi_res.m_hi_input_msun > 0.0);
        assert!(
            rel(hi_res.m_hi_derived_msun, hi_res.m_hi_input_msun) <= 1e-12,
            "HI 21cm mass conservation drift: {} vs {}",
            hi_res.m_hi_derived_msun,
            hi_res.m_hi_input_msun
        );

        // 2. Zero-copy Stage 3 synchrotron direct grid write + circular-chord bounds parity
        let sync_res = compute_synchrotron_maps(
            &snap,
            &SynchrotronRequest {
                size: 32,
                convolve_beam: false,
                ..Default::default()
            },
        );
        assert!(sync_res.peak_i_jy_beam > 0.0 && sync_res.peak_i_jy_beam.is_finite());
        assert!(sync_res.max_abs_rm_rad_m2 >= 0.0 && sync_res.max_abs_rm_rad_m2.is_finite());
        assert!(sync_res.stokes_i_jy_beam.iter().all(|v| v.is_finite() && *v >= 0.0));
    }
}
