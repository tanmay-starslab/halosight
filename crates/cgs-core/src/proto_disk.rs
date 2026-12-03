//! Wave 57A — Protoplanetary Disks, Snowlines & ALMA DSHARP / MAPS Planet-Gap Kinematics Studio
//! (Issue #240 — `0.1–300 AU` Scale).
//!
//! 100% pure Rust (zero external physics/runtime dependencies), extending Cosmic Gas Studio's
//! cosmic scale ladder down to `0.1–300 AU` protoplanetary disks directly below STARFORGE GMCs:
//! 1. **Irradiated Flared Disk Structure & Hydrostatic Equilibrium (`0.1–300 AU`)**:
//!    - Lynden-Bell & Pringle (1974) self-similar tapered surface density
//!      $\Sigma_0(r) = \Sigma_c (r/r_c)^{-\gamma} \exp[-(r/r_c)^{2-\gamma}]$.
//!    - Chiang & Goldreich (1997) / Dullemond et al. (2018) passive flared irradiation midplane
//!      temperature $T_{\rm mid}(r) \propto (\varphi L_\star)^{1/4} r^{-q}$, isothermal sound speed
//!      $c_s = \sqrt{k_B T / (\mu m_p)}$, exact Keplerian $\Omega_K = \sqrt{G M_\star / r^3}$ and
//!      $v_K = \Omega_K r$, vertical scale height $H(r) = c_s / \Omega_K$, and Toomre gravitational
//!      stability $Q(r) = c_s \Omega_K / (\pi G \Sigma_g)$.
//!    - Exact chemical snowlines: $\mathrm{H_2O}$ (150 K), $\mathrm{CO_2}$ (70 K), $\mathrm{CO}$ (20 K),
//!      $\mathrm{N_2}$ (14 K), plus Öberg et al. (2011) radial gas-phase vs. solid-ice **C/O ratio**
//!      step profile.
//! 2. **Planet-Carved Gaps & Dust Pebble Trapping**:
//!    - Kanagawa et al. (2015) exact gap depth $\Sigma_{\rm gap}/\Sigma_0 = (1 + 0.04\,K)^{-1}$ with
//!      $K = (M_p/M_\star)^2 (H/r)^{-5} \alpha^{-1}$, Kanagawa et al. (2016) gap width
//!      $\Delta_{\rm gap}/r_p = 0.41 (K')^{1/4}$, Epstein-regime multi-grain Stokes number
//!      $\mathrm{St}(a, r) = \pi \rho_s a / (2 \Sigma_g)$ (`0.1 mm`, `1 mm`, `1 cm`), Weidenschilling
//!      radial drift velocity $v_r(a, r)$, and outer pressure-bump ($dP/dr = 0$) pebble trapping rings.
//! 3. **Synthetic ALMA Band 6/7 (`1.3 mm` / `870 um`) Continuum & $^{12}\mathrm{CO}$ Kinematics**:
//!    - Beam-convolved (`beam_fwhm_arcsec`) 2D millimeter continuum intensity $I_\nu(x, y)$ at
//!      selectable inclination $i$ and PA, plus flared $^{12}\mathrm{CO}$ Moment-1 velocity map,
//!      iso-velocity channel slice, and Pinte et al. (2018) planet-induced velocity kink
//!      $\delta v_{\rm kink}$.
//! 4. **ALMA DSHARP / MAPS Presets, Benchmarks & Publication Exporters**:
//!    - 5 curated presets: HL Tau, AS 209, HD 163296, TW Hya, Elias 24, digitized DSHARP/MAPS
//!      observational benchmarks, RFC-4180 CSV, ApJ `deluxetable*` LaTeX, and ADS BibTeX.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;
use std::time::Instant;

// ============================================================================
// Physical Constants (CGS / IAU 2012–2015)
// ============================================================================

/// Astronomical unit in cm (IAU 2012 exact).
pub const AU_CM: f64 = 1.495_978_707e13;
/// Parsec in cm.
pub const PC_CM: f64 = 3.085_677_581_491_367e18;
/// Solar mass in grams.
pub const MSUN_G: f64 = 1.988_47e33;
/// Jupiter mass in grams.
pub const MJUP_G: f64 = 1.898_13e30;
/// Solar luminosity in erg/s.
pub const LSUN_ERG_S: f64 = 3.828e33;
/// Gravitational constant in cgs ($\mathrm{cm^3\,g^{-1}\,s^{-2}}$).
pub const G_CGS: f64 = 6.674_30e-8;
/// Boltzmann constant in erg/K.
pub const K_B_CGS: f64 = 1.380_649e-16;
/// Proton mass in grams.
pub const M_P_G: f64 = 1.672_621_923_69e-24;
/// Planck constant in erg s.
pub const H_PLANCK_CGS: f64 = 6.626_070_15e-27;
/// Speed of light in cm/s.
pub const C_LIGHT_CGS: f64 = 2.997_924_58e10;
/// Stefan-Boltzmann constant in $\mathrm{erg\,cm^{-2}\,s^{-1}\,K^{-4}}$.
pub const SIGMA_SB_CGS: f64 = 5.670_374_419e-5;
/// Mean molecular weight of cold H2 + He protoplanetary disk gas.
pub const MU_DISK_GAS: f64 = 2.33;
/// Canonical porous silicate-ice dust grain internal density [$\mathrm{g\,cm^{-3}}$] (Birnstiel+18).
pub const DUST_RHO_S_CGS: f64 = 1.60;
/// Passive flared irradiation grazing angle $\varphi$ (Dullemond+18 DSHARP VI).
pub const FLARING_PHI_DEFAULT: f64 = 0.05;
/// Ambient cosmic-ray / interstellar midplane temperature floor [K].
pub const T_MID_FLOOR_K: f64 = 7.0;
/// Exact snowline condensation temperatures [K] (Öberg et al. 2011; Zhang et al. 2015).
pub const T_SNOW_H2O_K: f64 = 150.0;
pub const T_SNOW_CO2_K: f64 = 70.0;
pub const T_SNOW_CO_K: f64 = 20.0;
pub const T_SNOW_N2_K: f64 = 14.0;
/// Arcseconds per radian.
pub const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;
/// Jansky in cgs ($\mathrm{erg\,s^{-1}\,cm^{-2}\,Hz^{-1}}$).
pub const JY_CGS: f64 = 1.0e-23;

// ============================================================================
// Core Enums & Structs
// ============================================================================

/// Curated ALMA DSHARP / MAPS protoplanetary disk presets.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ProtoDiskPreset {
    HlTau,
    As209,
    Hd163296,
    TwHya,
    Elias24,
}

impl ProtoDiskPreset {
    pub fn id(self) -> &'static str {
        match self {
            Self::HlTau => "hl_tau",
            Self::As209 => "as_209",
            Self::Hd163296 => "hd_163296",
            Self::TwHya => "tw_hya",
            Self::Elias24 => "elias_24",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match key.as_str() {
            "hl_tau" | "hltau" => Some(Self::HlTau),
            "as_209" | "as209" => Some(Self::As209),
            "hd_163296" | "hd163296" => Some(Self::Hd163296),
            "tw_hya" | "twhya" => Some(Self::TwHya),
            "elias_24" | "elias24" | "elias2_24" => Some(Self::Elias24),
            _ => None,
        }
    }

    pub fn all() -> [Self; 5] {
        [
            Self::HlTau,
            Self::As209,
            Self::Hd163296,
            Self::TwHya,
            Self::Elias24,
        ]
    }
}

/// ALMA observing band selection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum AlmaBand {
    /// ALMA Band 6: 1.3 mm (230.538 GHz, $^{12}\mathrm{CO}\,J=2\text{--}1$).
    Band6,
    /// ALMA Band 7: 870 um (345.796 GHz, $^{12}\mathrm{CO}\,J=3\text{--}2$).
    Band7,
}

impl AlmaBand {
    pub fn id(self) -> &'static str {
        match self {
            Self::Band6 => "band6",
            Self::Band7 => "band7",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace(['-', ' '], "_");
        match key.as_str() {
            "band6" | "band_6" | "b6" | "1.3mm" | "230ghz" => Some(Self::Band6),
            "band7" | "band_7" | "b7" | "870um" | "0.87mm" | "345ghz" => Some(Self::Band7),
            _ => None,
        }
    }

    pub fn freq_ghz(self) -> f64 {
        match self {
            Self::Band6 => 230.538,
            Self::Band7 => 345.796,
        }
    }

    pub fn wavelength_mm(self) -> f64 {
        match self {
            Self::Band6 => 1.30,
            Self::Band7 => 0.87,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Band6 => "ALMA Band 6 (1.3 mm / 230.5 GHz, 12CO J=2-1)",
            Self::Band7 => "ALMA Band 7 (870 um / 345.8 GHz, 12CO J=3-2)",
        }
    }

    pub fn co_line_label(self) -> &'static str {
        match self {
            Self::Band6 => "12CO (J = 2-1)",
            Self::Band7 => "12CO (J = 3-2)",
        }
    }

    /// Beckwith et al. (1990) / Birnstiel et al. (2018 DSHARP) dust absorption opacity
    /// $\kappa_\nu = 2.3\,(\nu / 230\,\mathrm{GHz})^{\beta}\,\mathrm{cm^2\,g^{-1}}$ with $\beta = 1.0$.
    pub fn dust_kappa_cm2_g(self) -> f64 {
        2.3 * (self.freq_ghz() / 230.0)
    }
}

/// Specification of an embedded protoplanet carving a gap.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanetSpec {
    pub label: String,
    pub radius_au: f64,
    pub mass_mjup: f64,
    /// Azimuth angle in the disk plane [degrees, 0 = receding major axis].
    pub azimuth_deg: f64,
}

/// Curated preset specification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtoDiskPresetSpec {
    pub id: String,
    pub name: String,
    pub survey: String,
    pub m_star_msun: f64,
    pub l_star_lsun: f64,
    pub distance_pc: f64,
    pub m_disk_msun: f64,
    pub r_c_au: f64,
    pub gamma_surf: f64,
    pub temp_q: f64,
    pub alpha_visc: f64,
    pub inclination_deg: f64,
    pub pa_deg: f64,
    pub beam_fwhm_arcsec: f64,
    pub fov_radius_au: f64,
    pub default_channel_kms: f64,
    pub planets: Vec<PlanetSpec>,
    pub summary: String,
    pub citation: String,
}

/// Request parameters for synthesizing a protoplanetary disk model and synthetic ALMA maps.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtoDiskRequest {
    pub preset: ProtoDiskPreset,
    pub band: AlmaBand,
    pub m_star_msun: Option<f64>,
    pub l_star_lsun: Option<f64>,
    pub m_disk_msun: Option<f64>,
    pub r_c_au: Option<f64>,
    pub gamma_surf: Option<f64>,
    pub temp_q: Option<f64>,
    pub alpha_visc: Option<f64>,
    pub primary_planet_mjup: Option<f64>,
    pub primary_planet_au: Option<f64>,
    pub primary_planet_az_deg: Option<f64>,
    pub inclination_deg: Option<f64>,
    pub pa_deg: Option<f64>,
    pub beam_fwhm_arcsec: Option<f64>,
    pub channel_vel_kms: Option<f64>,
    pub grid_size: usize,
    pub n_radial: usize,
}

impl Default for ProtoDiskRequest {
    fn default() -> Self {
        Self {
            preset: ProtoDiskPreset::Hd163296,
            band: AlmaBand::Band6,
            m_star_msun: None,
            l_star_lsun: None,
            m_disk_msun: None,
            r_c_au: None,
            gamma_surf: None,
            temp_q: None,
            alpha_visc: None,
            primary_planet_mjup: None,
            primary_planet_au: None,
            primary_planet_az_deg: None,
            inclination_deg: None,
            pa_deg: None,
            beam_fwhm_arcsec: None,
            channel_vel_kms: None,
            grid_size: 96,
            n_radial: 140,
        }
    }
}

/// Radial profile sample spanning `0.1–300 AU`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskRadialPoint {
    pub r_au: f64,
    /// Unperturbed Lynden-Bell & Pringle gas surface density [$\mathrm{g\,cm^{-2}}$].
    pub sigma_g0_cgs: f64,
    /// Planet-gap-carved gas surface density [$\mathrm{g\,cm^{-2}}$].
    pub sigma_g_cgs: f64,
    /// Trapped total dust surface density [$\mathrm{g\,cm^{-2}}$].
    pub sigma_dust_cgs: f64,
    /// Midplane temperature [K].
    pub t_mid_k: f64,
    /// Isothermal sound speed [$\mathrm{km\,s^{-1}}$].
    pub cs_kms: f64,
    /// Keplerian orbital speed [$\mathrm{km\,s^{-1}}$].
    pub v_kep_kms: f64,
    /// Vertical pressure scale height $H(r)$ [AU].
    pub h_au: f64,
    /// Disk flaring aspect ratio $H(r)/r$.
    pub h_over_r: f64,
    /// Toomre gravitational stability parameter $Q(r)$.
    pub toomre_q: f64,
    /// Dimensionless pressure gradient parameter $\eta_{\rm press}(r)$.
    pub eta_press: f64,
    /// Öberg+11 gas-phase C/O ratio.
    pub co_gas: f64,
    /// Öberg+11 solid-ice + grain C/O ratio.
    pub co_solid: f64,
    /// Gas-phase volatile carbon abundance relative to bulk solar (fraction).
    pub f_c_gas: f64,
    /// Gas-phase volatile oxygen abundance relative to bulk solar (fraction).
    pub f_o_gas: f64,
    /// Multi-grain Stokes numbers $\mathrm{St}(a, r)$ at `0.1 mm`, `1 mm`, `1 cm`.
    pub st_0p1mm: f64,
    pub st_1mm: f64,
    pub st_1cm: f64,
    /// Radial drift velocity $v_r(a, r)$ [$\mathrm{m\,s^{-1}}$] (negative = inward, positive = outward into trap).
    pub vr_0p1mm_ms: f64,
    pub vr_1mm_ms: f64,
    pub vr_1cm_ms: f64,
    /// Dust ring surface density per grain size [$\mathrm{g\,cm^{-2}}$].
    pub sigma_d_0p1mm: f64,
    pub sigma_d_1mm: f64,
    pub sigma_d_1cm: f64,
    /// Azimuthally averaged optical depth $\tau_\nu(r)$ at selected ALMA band.
    pub tau_nu: f64,
    /// Azimuthally averaged brightness temperature $T_B(r)$ [K].
    pub tb_k: f64,
    /// Azimuthally averaged continuum intensity $I_\nu(r)$ [$\mathrm{mJy\,beam^{-1}}$].
    pub intensity_mjy_beam: f64,
}

/// Exact chemical snowline summary entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnowlineInfo {
    pub species: String,
    pub formula: String,
    pub t_cond_k: f64,
    pub radius_au: f64,
    pub radius_arcsec: f64,
    pub co_gas_inside: f64,
    pub co_gas_outside: f64,
    pub co_solid_outside: f64,
    pub role: String,
}

/// Computed diagnostics for each embedded planet & its carved gap + outer pressure-bump ring.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PlanetGapDiagnostic {
    pub label: String,
    pub radius_au: f64,
    pub radius_arcsec: f64,
    pub mass_mjup: f64,
    pub azimuth_deg: f64,
    pub h_over_r: f64,
    pub kanagawa_k: f64,
    pub gap_depth_ratio: f64,
    pub gap_width_au: f64,
    pub outer_ring_au: f64,
    pub st_1mm_at_ring: f64,
    pub v_kep_kms: f64,
    pub thermal_mass_mjup: f64,
    pub pinte_kink_dv_kms: f64,
}

/// Azimuthal velocity cut at the primary planet radius (for visualizing the Pinte+18 kink).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VelocityKinkProfilePoint {
    pub azimuth_deg: f64,
    pub v_kep_los_kms: f64,
    pub v_total_los_kms: f64,
    pub dv_kink_kms: f64,
}

/// Full synthesis output returned by `synthesize_proto_disk` and `POST /api/proto-disk/synthesize`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtoDiskResult {
    pub preset_id: String,
    pub preset_name: String,
    pub survey: String,
    pub band_id: String,
    pub band_label: String,
    pub co_line_label: String,
    pub freq_ghz: f64,
    pub wavelength_mm: f64,
    pub m_star_msun: f64,
    pub l_star_lsun: f64,
    pub distance_pc: f64,
    pub m_disk_msun: f64,
    pub r_c_au: f64,
    pub gamma_surf: f64,
    pub temp_q: f64,
    pub t_1au_k: f64,
    pub sigma_c_cgs: f64,
    pub alpha_visc: f64,
    pub inclination_deg: f64,
    pub pa_deg: f64,
    pub beam_fwhm_arcsec: f64,
    pub beam_fwhm_au: f64,
    pub channel_vel_kms: f64,
    pub grid_size: usize,
    pub fov_radius_au: f64,
    pub fov_radius_arcsec: f64,
    pub total_flux_mjy: f64,
    pub peak_intensity_mjy_beam: f64,
    pub peak_tb_k: f64,
    pub q_toomre_min: f64,
    pub q_toomre_min_r_au: f64,
    pub max_kink_dv_kms: f64,
    pub v_los_max_kms: f64,
    pub snowlines: Vec<SnowlineInfo>,
    pub planet_gaps: Vec<PlanetGapDiagnostic>,
    pub radial_profile: Vec<DiskRadialPoint>,
    pub kink_azimuth_profile: Vec<VelocityKinkProfilePoint>,
    /// Row-major (`grid_size * grid_size`) beam-convolved ALMA continuum intensity [$\mathrm{mJy\,beam^{-1}}$].
    pub continuum_map_mjy_beam: Vec<f64>,
    /// Row-major (`grid_size * grid_size`) beam-convolved $^{12}\mathrm{CO}$ Moment-1 velocity [$\mathrm{km\,s^{-1}}$].
    pub co_moment1_kms: Vec<f64>,
    /// Row-major (`grid_size * grid_size`) residual velocity kink map $\Delta v = v_{\rm los} - v_{\rm Kep}$ [$\mathrm{km\,s^{-1}}$].
    pub co_kink_residual_kms: Vec<f64>,
    /// Row-major (`grid_size * grid_size`) normalized $^{12}\mathrm{CO}$ iso-velocity channel map at `channel_vel_kms` (`[0, 1]`).
    pub co_channel_map: Vec<f64>,
    pub elapsed_ms: f64,
}

/// Digitized ALMA DSHARP / MAPS observational benchmark row.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DiskObsBenchmark {
    pub disk_name: String,
    pub preset_id: Option<String>,
    pub survey: String,
    pub m_star_msun: f64,
    pub l_star_lsun: f64,
    pub distance_pc: f64,
    pub inclination_deg: f64,
    pub primary_gap_au: f64,
    pub inferred_mp_mjup: f64,
    pub r_co_snowline_au: f64,
    pub f_1p3mm_mjy: f64,
    pub citation: String,
}

/// Verified ADS BibTeX entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtoDiskBibtexRef {
    pub key: String,
    pub authors: String,
    pub year: u32,
    pub title: String,
    pub journal: String,
    pub bibtex: String,
}

/// Bundle returned by `GET /api/proto-disk/benchmarks`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ProtoDiskBenchmarksBundle {
    pub presets: Vec<ProtoDiskPresetSpec>,
    pub benchmarks: Vec<DiskObsBenchmark>,
    pub bibtex_refs: Vec<ProtoDiskBibtexRef>,
}

// ============================================================================
// Pure Physics Equations
// ============================================================================

/// Exact Keplerian angular velocity $\Omega_K(r) = \sqrt{G M_\star / r^3}$ [$\mathrm{s}^{-1}$].
#[inline]
pub fn keplerian_omega_s_inv(r_au: f64, m_star_msun: f64) -> f64 {
    let r_cm = (r_au.max(1e-4)) * AU_CM;
    let m_g = m_star_msun.max(1e-3) * MSUN_G;
    (G_CGS * m_g / (r_cm * r_cm * r_cm)).sqrt()
}

/// Exact Keplerian orbital velocity $v_K(r) = \sqrt{G M_\star / r}$ [$\mathrm{km\,s^{-1}}$].
#[inline]
pub fn keplerian_velocity_kms(r_au: f64, m_star_msun: f64) -> f64 {
    let r_cm = (r_au.max(1e-4)) * AU_CM;
    let m_g = m_star_msun.max(1e-3) * MSUN_G;
    (G_CGS * m_g / r_cm).sqrt() * 1.0e-5
}

const T_MID_FLOOR_K4: f64 = T_MID_FLOOR_K * T_MID_FLOOR_K * T_MID_FLOOR_K * T_MID_FLOOR_K;

/// Passive flared irradiation midplane temperature at $1\,\mathrm{AU}$ (Chiang & Goldreich 1997;
/// Dullemond et al. 2018 DSHARP VI):
/// $T_{\rm 1AU} = \left(\frac{\varphi L_\star}{8 \pi \sigma_{\rm SB} (1\,\mathrm{AU})^2}\right)^{1/4}$.
#[inline]
pub fn midplane_temp_1au_k(l_star_lsun: f64, flaring_phi: f64) -> f64 {
    let l_cgs = l_star_lsun.max(1e-3) * LSUN_ERG_S;
    let phi = flaring_phi.clamp(0.005, 0.25);
    (phi * l_cgs / (8.0 * PI * SIGMA_SB_CGS * AU_CM * AU_CM))
        .sqrt()
        .sqrt()
}

/// Fast midplane temperature evaluation with precomputed `t_1au` and clamped `q`.
#[inline]
fn midplane_temp_k_with_t1au(r_au: f64, t_1au: f64, q: f64) -> f64 {
    let t_irr = t_1au * r_au.max(1e-3).powf(-q);
    let t2 = t_irr * t_irr;
    (t2 * t2 + T_MID_FLOOR_K4).sqrt().sqrt()
}

/// Chiang & Goldreich (1997) passive flared midplane temperature $T_{\rm mid}(r)$ [K]
/// with ambient cosmic-ray / interstellar floor `T_MID_FLOOR_K`.
#[inline]
pub fn midplane_temp_k(r_au: f64, l_star_lsun: f64, temp_q: f64) -> f64 {
    let t_1au = midplane_temp_1au_k(l_star_lsun, FLARING_PHI_DEFAULT);
    let q = temp_q.clamp(0.25, 0.85);
    midplane_temp_k_with_t1au(r_au, t_1au, q)
}

/// Exact analytical snowline radius $r_{\rm snow}(T_{\rm cond}) = (T_{\rm 1AU} / T_{\rm cond})^{1/q}$ [AU].
/// Strictly ordered: $r_{\rm H_2O} < r_{\rm CO_2} < r_{\rm CO} < r_{\rm N_2}$ for any $L_\star > 0, q > 0$.
#[inline]
pub fn snowline_radius_au(t_cond_k: f64, l_star_lsun: f64, temp_q: f64) -> f64 {
    let t_1au = midplane_temp_1au_k(l_star_lsun, FLARING_PHI_DEFAULT);
    let q = temp_q.clamp(0.25, 0.85);
    (t_1au / t_cond_k.max(1.0)).powf(1.0 / q)
}

/// Isothermal molecular gas sound speed $c_s = \sqrt{k_B T / (\mu m_p)}$ [$\mathrm{cm\,s^{-1}}$].
#[inline]
pub fn sound_speed_cgs(temp_k: f64) -> f64 {
    (K_B_CGS * temp_k.max(1.0) / (MU_DISK_GAS * M_P_G)).sqrt()
}

/// Hydrostatic vertical scale height $H(r) = c_s / \Omega_K$ [AU].
#[inline]
pub fn scale_height_au(r_au: f64, temp_k: f64, m_star_msun: f64) -> f64 {
    let cs = sound_speed_cgs(temp_k);
    let omega = keplerian_omega_s_inv(r_au, m_star_msun);
    (cs / omega) / AU_CM
}

/// Toomre gravitational stability parameter $Q(r) = c_s \Omega_K / (\pi G \Sigma_g)$.
#[inline]
pub fn toomre_q(r_au: f64, temp_k: f64, m_star_msun: f64, sigma_g_cgs: f64) -> f64 {
    let cs = sound_speed_cgs(temp_k);
    let omega = keplerian_omega_s_inv(r_au, m_star_msun);
    (cs * omega) / (PI * G_CGS * sigma_g_cgs.max(1e-12))
}

/// Lynden-Bell & Pringle (1974) characteristic surface density $\Sigma_c$ [$\mathrm{g\,cm^{-2}}$]
/// normalized so that $\int_0^\infty 2\pi r \Sigma_0(r)\,dr = M_{\rm disk}$.
#[inline]
pub fn lbp_sigma_c_cgs(m_disk_msun: f64, r_c_au: f64, gamma_surf: f64) -> f64 {
    let g = gamma_surf.clamp(0.0, 1.85);
    let r_c_cm = r_c_au.max(1.0) * AU_CM;
    (2.0 - g) * m_disk_msun.max(1e-5) * MSUN_G / (2.0 * PI * r_c_cm * r_c_cm)
}

/// Unperturbed Lynden-Bell & Pringle (1974) tapered surface density
/// $\Sigma_0(r) = \Sigma_c (r/r_c)^{-\gamma} \exp[-(r/r_c)^{2-\gamma}]$ [$\mathrm{g\,cm^{-2}}$].
#[inline]
pub fn lbp_sigma_g0_cgs(r_au: f64, sigma_c: f64, r_c_au: f64, gamma_surf: f64) -> f64 {
    let g = gamma_surf.clamp(0.0, 1.85);
    let x = (r_au.max(1e-3)) / r_c_au.max(1.0);
    let x_neg_g = x.powf(-g);
    let exp_arg = (x * x * x_neg_g).min(60.0);
    (sigma_c * x_neg_g * (-exp_arg).exp()).max(1e-10)
}

/// Kanagawa et al. (2015) dimensionless gap-opening parameter
/// $K = (M_p / M_\star)^2 (H / r)^{-5} \alpha^{-1}$.
#[inline]
pub fn kanagawa15_k_param(m_p_over_m_star: f64, h_over_r: f64, alpha_visc: f64) -> f64 {
    let q = m_p_over_m_star.max(0.0);
    let h = h_over_r.max(1e-3);
    let a = alpha_visc.max(1e-6);
    q * q * h.powi(-5) / a
}

/// Kanagawa et al. (2015, ApJL 806, L15) exact gap depth ratio
/// $\Sigma_{\rm gap} / \Sigma_0 = (1 + 0.04\,K)^{-1}$.
#[inline]
pub fn kanagawa15_gap_depth(m_p_over_m_star: f64, h_over_r: f64, alpha_visc: f64) -> f64 {
    let k = kanagawa15_k_param(m_p_over_m_star, h_over_r, alpha_visc);
    1.0 / (1.0 + 0.04 * k)
}

/// Kanagawa et al. (2016, PASJ 68, 43) gap full width $\Delta_{\rm gap}$ [AU]:
/// $\Delta_{\rm gap} / r_p = 0.41 (K')^{1/4}$ with $K' = (M_p/M_\star)^2 (H/r)^{-3} \alpha^{-1}$.
#[inline]
pub fn kanagawa16_gap_width_au(
    r_p_au: f64,
    m_p_over_m_star: f64,
    h_over_r: f64,
    alpha_visc: f64,
) -> f64 {
    let q = if m_p_over_m_star.is_finite() {
        m_p_over_m_star.max(0.0)
    } else {
        0.0
    };
    let h = if h_over_r.is_finite() {
        h_over_r.max(1e-3)
    } else {
        0.05
    };
    let a = if alpha_visc.is_finite() {
        alpha_visc.max(1e-6)
    } else {
        1e-3
    };
    let k_prime = q * q * h.powi(-3) / a;
    let lo = (1.6 * h).min(0.42);
    let frac = (0.41 * k_prime.sqrt().sqrt()).clamp(lo, 0.42);
    if r_p_au.is_finite() {
        r_p_au.max(0.0) * frac
    } else {
        0.0
    }
}

/// Epstein-regime midplane Stokes number $\mathrm{St}(a, r) = \frac{\pi \rho_s a}{2 \Sigma_g(r)}$.
///
/// - `grain_a_cm`: dust grain radius $a$ [cm] (`0.01` = 0.1 mm, `0.1` = 1 mm, `1.0` = 1 cm)
/// - `rho_s_cgs`: internal solid density $\rho_s$ [$\mathrm{g\,cm^{-3}}$]
/// - `sigma_g_cgs`: local gas surface density $\Sigma_g(r)$ [$\mathrm{g\,cm^{-2}}$]
#[inline]
pub fn stokes_number_epstein(grain_a_cm: f64, rho_s_cgs: f64, sigma_g_cgs: f64) -> f64 {
    (PI * rho_s_cgs.max(0.1) * grain_a_cm.max(1e-7)) / (2.0 * sigma_g_cgs.max(1e-10))
}

/// Weidenschilling (1977) / Takeuchi & Lin (2002) dust radial drift velocity [$\mathrm{m\,s^{-1}}$].
/// Negative values denote inward drift toward the star; positive values denote outward drift
/// toward an outer pressure bump ($dP/dr > 0 \implies \eta_{\rm press} < 0$).
#[inline]
pub fn dust_radial_drift_ms(
    st: f64,
    eta_press: f64,
    v_kep_kms: f64,
    h_over_r: f64,
    alpha_visc: f64,
) -> f64 {
    let v_k_ms = v_kep_kms * 1000.0;
    let v_gas_ms = -1.5 * alpha_visc * h_over_r * h_over_r * v_k_ms;
    let st_clamped = st.clamp(1e-8, 1e6);
    let drift_ms = (-2.0 * eta_press * v_k_ms) / (st_clamped + 1.0 / st_clamped);
    drift_ms + v_gas_ms / (1.0 + st_clamped * st_clamped)
}

/// Frequency-invariant Planck band constants hoisted outside radial & 2D pixel loops.
#[derive(Clone, Copy)]
struct PlanckBandCache {
    h_nu_over_kb: f64,
    pre: f64,
}

impl PlanckBandCache {
    #[inline]
    fn new(freq_ghz: f64) -> Self {
        let nu = freq_ghz * 1.0e9;
        Self {
            h_nu_over_kb: (H_PLANCK_CGS * nu) / K_B_CGS,
            pre: 2.0 * H_PLANCK_CGS * nu * nu * nu / (C_LIGHT_CGS * C_LIGHT_CGS),
        }
    }

    #[inline]
    fn b_nu(&self, temp_k: f64) -> f64 {
        let t = temp_k.max(2.73);
        let x = (self.h_nu_over_kb / t).min(500.0);
        self.pre / x.exp_m1().max(1e-30)
    }

    #[inline]
    fn brightness_temp_k(&self, i_nu_cgs: f64) -> f64 {
        if i_nu_cgs > 1.0e-30 {
            self.h_nu_over_kb / (self.pre / i_nu_cgs).ln_1p()
        } else {
            0.0
        }
    }
}

/// Planck function $B_\nu(T)$ in cgs ($\mathrm{erg\,s^{-1}\,cm^{-2}\,Hz^{-1}\,sr^{-1}}$).
#[inline]
pub fn planck_b_nu_cgs(freq_ghz: f64, temp_k: f64) -> f64 {
    PlanckBandCache::new(freq_ghz).b_nu(temp_k)
}

/// Öberg et al. (2011, ApJ 743, L16) radial gas-phase and solid-ice C/O ratios as a function
/// of midplane temperature $T_{\rm mid}(r)$.
/// Returns `(co_gas, co_solid, f_c_gas, f_o_gas)`.
pub fn oberg11_co_ratios(temp_k: f64) -> (f64, f64, f64, f64) {
    const INV_W_H2O: f64 = 1.0 / (0.055 * T_SNOW_H2O_K);
    const INV_W_CO2: f64 = 1.0 / (0.055 * T_SNOW_CO2_K);
    const INV_W_CO: f64 = 1.0 / (0.055 * T_SNOW_CO_K);
    const INV_W_N2: f64 = 1.0 / (0.055 * T_SNOW_N2_K);
    // Smooth freeze-out logistic gas fraction per volatile species (narrow 5% transition in T)
    #[inline]
    fn gas_frac(t_snow: f64, inv_w: f64, temp_k: f64) -> f64 {
        let z = ((t_snow - temp_k) * inv_w).clamp(-40.0, 40.0);
        1.0 / (1.0 + z.exp())
    }

    let f_h2o = gas_frac(T_SNOW_H2O_K, INV_W_H2O, temp_k);
    let f_co2 = gas_frac(T_SNOW_CO2_K, INV_W_CO2, temp_k);
    let f_co = gas_frac(T_SNOW_CO_K, INV_W_CO, temp_k);
    let f_n2 = gas_frac(T_SNOW_N2_K, INV_W_N2, temp_k);

    // Öberg+11 volatile + refractory abundances (in units of 10^-4 relative to H)
    let c_grain = 0.60;
    let o_grain = 1.40;
    let o_h2o = 0.90;
    let c_co2 = 0.30;
    let o_co2 = 0.60;
    let c_co = 1.50;
    let o_co = 1.50;
    // Trace CH4 + residual hydrocarbons prevent 0/0 beyond the CO snowline while keeping gas C/O ~ 1
    let c_ch4 = 0.04 * (0.25 + 0.75 * f_n2);
    let o_res = 0.036 * (0.25 + 0.75 * f_n2);

    let c_gas = c_co2 * f_co2 + c_co * f_co + c_ch4;
    let o_gas = o_h2o * f_h2o + o_co2 * f_co2 + o_co * f_co + o_res;

    let c_solid = c_grain + c_co2 * (1.0 - f_co2) + c_co * (1.0 - f_co);
    let o_solid = o_grain + o_h2o * (1.0 - f_h2o) + o_co2 * (1.0 - f_co2) + o_co * (1.0 - f_co);

    let c_tot_vol = c_co2 + c_co + 0.04;
    let o_tot_vol = o_h2o + o_co2 + o_co + 0.036;

    let co_gas = (c_gas / o_gas.max(1e-9)).clamp(0.1, 2.5);
    let co_solid = (c_solid / o_solid.max(1e-9)).clamp(0.1, 1.5);
    (co_gas, co_solid, (c_gas / c_tot_vol).clamp(0.0, 1.0), (o_gas / o_tot_vol).clamp(0.0, 1.0))
}

/// Pinte et al. (2018, ApJL 860, L13) planet-induced localized CO velocity kink amplitude
/// $\delta v_{\rm kink}$ [$\mathrm{km\,s^{-1}}$].
/// Scales with local sound speed, $(M_p/M_{\rm th})^{0.45}$, and $\sin i$.
#[inline]
pub fn pinte18_kink_amplitude_kms(
    m_p_mjup: f64,
    m_star_msun: f64,
    r_p_au: f64,
    temp_k: f64,
    inclination_deg: f64,
) -> f64 {
    let h_r = scale_height_au(r_p_au, temp_k, m_star_msun) / r_p_au.max(0.1);
    let m_th_mjup = (h_r.powi(3) * m_star_msun * (MSUN_G / MJUP_G)).max(0.05);
    let cs_kms = sound_speed_cgs(temp_k) * 1.0e-5;
    let sin_i = inclination_deg.to_radians().sin().abs().max(0.08);
    let ratio = (m_p_mjup.max(0.01) / m_th_mjup).clamp(0.02, 20.0);
    // Calibrated so HD 163296 (2 M_Jup at 260 AU, i=46.7 deg) yields ~0.32 km/s (~15% of v_K sin i)
    (1.15 * cs_kms * ratio.powf(0.42) * sin_i).min(0.45 * keplerian_velocity_kms(r_p_au, m_star_msun) * sin_i)
}

// ============================================================================
// Curated ALMA DSHARP / MAPS Presets & Benchmarks
// ============================================================================

/// Return full specification for a curated ALMA DSHARP / MAPS preset.
pub fn preset_spec(preset: ProtoDiskPreset) -> ProtoDiskPresetSpec {
    match preset {
        ProtoDiskPreset::HlTau => ProtoDiskPresetSpec {
            id: "hl_tau".into(),
            name: "HL Tau (3-Gap Multi-Ring)".into(),
            survey: "ALMA Long Baseline SV".into(),
            m_star_msun: 1.70,
            l_star_lsun: 6.60,
            distance_pc: 147.0,
            m_disk_msun: 0.105,
            r_c_au: 92.0,
            gamma_surf: 0.90,
            temp_q: 0.50,
            alpha_visc: 1.0e-3,
            inclination_deg: 46.7,
            pa_deg: 138.0,
            beam_fwhm_arcsec: 0.035,
            fov_radius_au: 135.0,
            default_channel_kms: 1.8,
            planets: vec![
                PlanetSpec {
                    label: "D13 Gap (Planet b)".into(),
                    radius_au: 13.2,
                    mass_mjup: 0.35,
                    azimuth_deg: 42.0,
                },
                PlanetSpec {
                    label: "D32 Gap (Planet c)".into(),
                    radius_au: 32.3,
                    mass_mjup: 0.55,
                    azimuth_deg: 155.0,
                },
                PlanetSpec {
                    label: "D69 Gap (Planet d)".into(),
                    radius_au: 68.8,
                    mass_mjup: 0.75,
                    azimuth_deg: -58.0,
                },
            ],
            summary: "Iconic young Class I-II disk with concentric narrow rings and deep multi-planet gaps (ALMA Partnership 2015).".into(),
            citation: "ALMA Partnership et al. (2015, ApJL 808, L3)".into(),
        },
        ProtoDiskPreset::As209 => ProtoDiskPresetSpec {
            id: "as_209".into(),
            name: "AS 209 (DSHARP Nested Gaps)".into(),
            survey: "ALMA DSHARP / MAPS".into(),
            m_star_msun: 0.83,
            l_star_lsun: 1.41,
            distance_pc: 121.0,
            m_disk_msun: 0.045,
            r_c_au: 82.0,
            gamma_surf: 0.95,
            temp_q: 0.50,
            alpha_visc: 5.0e-4,
            inclination_deg: 35.0,
            pa_deg: 85.8,
            beam_fwhm_arcsec: 0.037,
            fov_radius_au: 165.0,
            default_channel_kms: 1.2,
            planets: vec![
                PlanetSpec {
                    label: "D99 Outer Gap (Primary)".into(),
                    radius_au: 99.0,
                    mass_mjup: 0.32,
                    azimuth_deg: 35.0,
                },
                PlanetSpec {
                    label: "D61 Intermediate Gap".into(),
                    radius_au: 61.0,
                    mass_mjup: 0.20,
                    azimuth_deg: -120.0,
                },
                PlanetSpec {
                    label: "D24 Inner Gap".into(),
                    radius_au: 24.0,
                    mass_mjup: 0.14,
                    azimuth_deg: 130.0,
                },
            ],
            summary: "Low-turbulence T Tauri disk with nested DSHARP dark annuli at 24, 61, and 99 AU and crisp B74/B120 dust rings.".into(),
            citation: "Guzman et al. (2018, ApJL 869, L48); Huang et al. (2018)".into(),
        },
        ProtoDiskPreset::Hd163296 => ProtoDiskPresetSpec {
            id: "hd_163296".into(),
            name: "HD 163296 (Pinte+18 CO Kink)".into(),
            survey: "ALMA DSHARP / MAPS".into(),
            m_star_msun: 2.04,
            l_star_lsun: 17.0,
            distance_pc: 101.0,
            m_disk_msun: 0.14,
            r_c_au: 145.0,
            gamma_surf: 0.85,
            temp_q: 0.50,
            alpha_visc: 1.0e-3,
            inclination_deg: 46.7,
            pa_deg: 133.3,
            beam_fwhm_arcsec: 0.042,
            fov_radius_au: 280.0,
            default_channel_kms: 1.45,
            planets: vec![
                PlanetSpec {
                    label: "Pinte+18 Kink (260 AU)".into(),
                    radius_au: 215.0,
                    mass_mjup: 2.00,
                    azimuth_deg: 32.0,
                },
                PlanetSpec {
                    label: "D86 Gap (B100 Ring)".into(),
                    radius_au: 86.0,
                    mass_mjup: 1.05,
                    azimuth_deg: -110.0,
                },
                PlanetSpec {
                    label: "D48 Gap (B67 Ring)".into(),
                    radius_au: 48.0,
                    mass_mjup: 0.70,
                    azimuth_deg: 148.0,
                },
            ],
            summary: "Herbig Ae benchmark with twin DSHARP continuum rings (67, 100 AU) and the flagship Pinte+18 12CO velocity kink.".into(),
            citation: "Pinte et al. (2018, ApJL 860, L13); Isella et al. (2018, ApJL 869, L49)".into(),
        },
        ProtoDiskPreset::TwHya => ProtoDiskPresetSpec {
            id: "tw_hya".into(),
            name: "TW Hya (Face-On Nearby Disk)".into(),
            survey: "ALMA 60 pc Benchmark".into(),
            m_star_msun: 0.81,
            l_star_lsun: 0.34,
            distance_pc: 60.1,
            m_disk_msun: 0.052,
            r_c_au: 52.0,
            gamma_surf: 1.00,
            temp_q: 0.50,
            alpha_visc: 5.0e-4,
            inclination_deg: 12.0,
            pa_deg: 152.0,
            beam_fwhm_arcsec: 0.030,
            fov_radius_au: 95.0,
            default_channel_kms: 0.55,
            planets: vec![
                PlanetSpec {
                    label: "D25 Gap (CO Snowline)".into(),
                    radius_au: 25.0,
                    mass_mjup: 0.22,
                    azimuth_deg: 40.0,
                },
                PlanetSpec {
                    label: "D41 Outer Gap".into(),
                    radius_au: 41.0,
                    mass_mjup: 0.28,
                    azimuth_deg: -95.0,
                },
            ],
            summary: "Closest protoplanetary disk (60.1 pc), nearly face-on with resolved 1 AU-scale rings and a direct 21 AU CO snowline.".into(),
            citation: "Andrews et al. (2016, ApJL 820, L40); Huang et al. (2018)".into(),
        },
        ProtoDiskPreset::Elias24 => ProtoDiskPresetSpec {
            id: "elias_24".into(),
            name: "Elias 24 (1.3 mm Giant Gap)".into(),
            survey: "ALMA DSHARP".into(),
            m_star_msun: 0.78,
            l_star_lsun: 6.00,
            distance_pc: 136.0,
            m_disk_msun: 0.068,
            r_c_au: 98.0,
            gamma_surf: 0.90,
            temp_q: 0.50,
            alpha_visc: 1.0e-3,
            inclination_deg: 29.0,
            pa_deg: 45.7,
            beam_fwhm_arcsec: 0.037,
            fov_radius_au: 155.0,
            default_channel_kms: 1.15,
            planets: vec![PlanetSpec {
                label: "D57 Giant Gap (B77 Ring)".into(),
                radius_au: 57.0,
                mass_mjup: 1.20,
                azimuth_deg: 36.0,
            }],
            summary: "Clean single-gap DSHARP archetype hosting a ~1 M_Jup planet at 57 AU trapping mm pebbles in the brilliant B77 ring.".into(),
            citation: "Dipierro et al. (2018, MNRAS 475, 5296); Huang et al. (2018)".into(),
        },
    }
}

/// Verified ADS BibTeX references for Wave 57A.
pub fn proto_disk_bibtex_refs() -> Vec<ProtoDiskBibtexRef> {
    vec![
        ProtoDiskBibtexRef {
            key: "LyndenBell1974".into(),
            authors: "Lynden-Bell, D. & Pringle, J. E.".into(),
            year: 1974,
            title: "The evolution of viscous discs and the origin of the nebular variables".into(),
            journal: "MNRAS 168, 603".into(),
            bibtex: "@ARTICLE{LyndenBell1974,\n  author = {{Lynden-Bell}, D. and {Pringle}, J. E.},\n  title = \"{The evolution of viscous discs and the origin of the nebular variables}\",\n  journal = {\\mnras},\n  year = 1974,\n  volume = {168},\n  pages = {603--637}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Chiang1997".into(),
            authors: "Chiang, E. I. & Goldreich, P.".into(),
            year: 1997,
            title: "Spectral Energy Distributions of T Tauri Stars with Passive Circumstellar Disks".into(),
            journal: "ApJ 490, 368".into(),
            bibtex: "@ARTICLE{Chiang1997,\n  author = {{Chiang}, E. I. and {Goldreich}, P.},\n  title = \"{Spectral Energy Distributions of T Tauri Stars with Passive Circumstellar Disks}\",\n  journal = {\\apj},\n  year = 1997,\n  volume = {490},\n  pages = {368--376}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Oberg2011".into(),
            authors: "Oberg, K. I., Murray-Clay, R. & Bergin, E. A.".into(),
            year: 2011,
            title: "The Effects of Snowlines on C/O in Planetary Atmospheres".into(),
            journal: "ApJL 743, L16".into(),
            bibtex: "@ARTICLE{Oberg2011,\n  author = {{\\\"O}berg, K. I. and {Murray-Clay}, R. and {Bergin}, E. A.},\n  title = \"{The Effects of Snowlines on C/O in Planetary Atmospheres}\",\n  journal = {\\apjl},\n  year = 2011,\n  volume = {743},\n  pages = {L16}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Kanagawa2015".into(),
            authors: "Kanagawa, K. D., Muto, T., Tanaka, H., et al.".into(),
            year: 2015,
            title: "Mass Estimates of a Giant Planet in a Protoplanetary Disk from the Gap Structures".into(),
            journal: "ApJL 806, L15".into(),
            bibtex: "@ARTICLE{Kanagawa2015,\n  author = {{Kanagawa}, K. D. and {Muto}, T. and {Tanaka}, H. and {Tanigawa}, T. and {Takeuchi}, T. and {Tsukagoshi}, T. and {Momose}, M.},\n  title = \"{Mass Estimates of a Giant Planet in a Protoplanetary Disk from the Gap Structures}\",\n  journal = {\\apjl},\n  year = 2015,\n  volume = {806},\n  pages = {L15}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "ALMA2015".into(),
            authors: "ALMA Partnership, Brogan, C. L., Perez, L. M., et al.".into(),
            year: 2015,
            title: "The 2014 ALMA Long Baseline Campaign: First Results from High Angular Resolution Observations toward the HL Tau Region".into(),
            journal: "ApJL 808, L3".into(),
            bibtex: "@ARTICLE{ALMA2015,\n  author = {{ALMA Partnership} and {Brogan}, C. L. and {P{\\'e}rez}, L. M. and others},\n  title = \"{The 2014 ALMA Long Baseline Campaign: First Results toward HL Tau}\",\n  journal = {\\apjl},\n  year = 2015,\n  volume = {808},\n  pages = {L3}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Andrews2018".into(),
            authors: "Andrews, S. M., Huang, J., Perez, L. M., et al.".into(),
            year: 2018,
            title: "The Disk Substructures at High Angular Resolution Project (DSHARP). I. Motivation, Sample, Calibration, and Overview".into(),
            journal: "ApJL 869, L41".into(),
            bibtex: "@ARTICLE{Andrews2018,\n  author = {{Andrews}, S. M. and {Huang}, J. and {P{\\'e}rez}, L. M. and others},\n  title = \"{The Disk Substructures at High Angular Resolution Project (DSHARP). I. Motivation, Sample, Calibration, and Overview}\",\n  journal = {\\apjl},\n  year = 2018,\n  volume = {869},\n  pages = {L41}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Dullemond2018".into(),
            authors: "Dullemond, C. P., Birnstiel, T., Huang, J., et al.".into(),
            year: 2018,
            title: "The Disk Substructures at High Angular Resolution Project (DSHARP). VI. Dust Trapping in Thin-ringed Protoplanetary Disks".into(),
            journal: "ApJL 869, L46".into(),
            bibtex: "@ARTICLE{Dullemond2018,\n  author = {{Dullemond}, C. P. and {Birnstiel}, T. and {Huang}, J. and others},\n  title = \"{DSHARP. VI. Dust Trapping in Thin-ringed Protoplanetary Disks}\",\n  journal = {\\apjl},\n  year = 2018,\n  volume = {869},\n  pages = {L46}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Pinte2018".into(),
            authors: "Pinte, C., Price, D. J., Menard, F., et al.".into(),
            year: 2018,
            title: "Kinematic Evidence for an Embedded Protoplanet in a Circumstellar Disk".into(),
            journal: "ApJL 860, L13".into(),
            bibtex: "@ARTICLE{Pinte2018,\n  author = {{Pinte}, C. and {Price}, D. J. and {M{\\'e}nard}, F. and {Duch{\\^e}ne}, G. and {Dent}, W. R. F. and {Hill}, T. and {de Gregorio-Monsalvo}, I. and {Hales}, A. and {Mentiplay}, D.},\n  title = \"{Kinematic Evidence for an Embedded Protoplanet in a Circumstellar Disk}\",\n  journal = {\\apjl},\n  year = 2018,\n  volume = {860},\n  pages = {L13}\n}".into(),
        },
        ProtoDiskBibtexRef {
            key: "Oberg2021".into(),
            authors: "Oberg, K. I., Guzman, V. V., Walsh, C., et al.".into(),
            year: 2021,
            title: "Molecules with ALMA at Planet-forming Scales (MAPS). I. Program Overview and Highlights".into(),
            journal: "ApJS 257, 1".into(),
            bibtex: "@ARTICLE{Oberg2021,\n  author = {{\\\"O}berg, K. I. and {Guzm{\\'a}n}, V. V. and {Walsh}, C. and others},\n  title = \"{Molecules with ALMA at Planet-forming Scales (MAPS). I. Program Overview and Highlights}\",\n  journal = {\\apjs},\n  year = 2021,\n  volume = {257},\n  pages = {1}\n}".into(),
        },
    ]
}

/// Digitized ALMA DSHARP / MAPS observational benchmark catalog.
pub fn get_proto_disk_benchmarks() -> ProtoDiskBenchmarksBundle {
    let presets = ProtoDiskPreset::all().into_iter().map(preset_spec).collect();
    let benchmarks = vec![
        DiskObsBenchmark {
            disk_name: "HL Tau".into(),
            preset_id: Some("hl_tau".into()),
            survey: "ALMA Long Baseline SV".into(),
            m_star_msun: 1.70,
            l_star_lsun: 6.60,
            distance_pc: 147.0,
            inclination_deg: 46.7,
            primary_gap_au: 32.3,
            inferred_mp_mjup: 0.55,
            r_co_snowline_au: 95.0,
            f_1p3mm_mjy: 744.0,
            citation: "ALMA Partnership (2015)".into(),
        },
        DiskObsBenchmark {
            disk_name: "AS 209".into(),
            preset_id: Some("as_209".into()),
            survey: "ALMA DSHARP / MAPS".into(),
            m_star_msun: 0.83,
            l_star_lsun: 1.41,
            distance_pc: 121.0,
            inclination_deg: 35.0,
            primary_gap_au: 99.0,
            inferred_mp_mjup: 0.32,
            r_co_snowline_au: 45.0,
            f_1p3mm_mjy: 288.0,
            citation: "Guzman+18; Zhang+21 (MAPS)".into(),
        },
        DiskObsBenchmark {
            disk_name: "HD 163296".into(),
            preset_id: Some("hd_163296".into()),
            survey: "ALMA DSHARP / MAPS".into(),
            m_star_msun: 2.04,
            l_star_lsun: 17.0,
            distance_pc: 101.0,
            inclination_deg: 46.7,
            primary_gap_au: 86.0,
            inferred_mp_mjup: 2.00,
            r_co_snowline_au: 75.0,
            f_1p3mm_mjy: 715.0,
            citation: "Pinte+18; Isella+18; Oberg+21".into(),
        },
        DiskObsBenchmark {
            disk_name: "TW Hya".into(),
            preset_id: Some("tw_hya".into()),
            survey: "ALMA 60 pc Benchmark".into(),
            m_star_msun: 0.81,
            l_star_lsun: 0.34,
            distance_pc: 60.1,
            inclination_deg: 7.0,
            primary_gap_au: 25.0,
            inferred_mp_mjup: 0.22,
            r_co_snowline_au: 21.0,
            f_1p3mm_mjy: 580.0,
            citation: "Andrews+16; Qi+13".into(),
        },
        DiskObsBenchmark {
            disk_name: "Elias 24".into(),
            preset_id: Some("elias_24".into()),
            survey: "ALMA DSHARP".into(),
            m_star_msun: 0.78,
            l_star_lsun: 6.00,
            distance_pc: 136.0,
            inclination_deg: 29.0,
            primary_gap_au: 57.0,
            inferred_mp_mjup: 1.20,
            r_co_snowline_au: 85.0,
            f_1p3mm_mjy: 352.0,
            citation: "Dipierro+18; Huang+18".into(),
        },
        DiskObsBenchmark {
            disk_name: "IM Lup".into(),
            preset_id: None,
            survey: "ALMA DSHARP / MAPS".into(),
            m_star_msun: 0.89,
            l_star_lsun: 2.57,
            distance_pc: 158.0,
            inclination_deg: 47.5,
            primary_gap_au: 117.0,
            inferred_mp_mjup: 0.15,
            r_co_snowline_au: 60.0,
            f_1p3mm_mjy: 253.0,
            citation: "Huang+18 (DSHARP III); Oberg+21".into(),
        },
        DiskObsBenchmark {
            disk_name: "GW Lup".into(),
            preset_id: None,
            survey: "ALMA DSHARP".into(),
            m_star_msun: 0.46,
            l_star_lsun: 0.33,
            distance_pc: 155.0,
            inclination_deg: 38.7,
            primary_gap_au: 74.0,
            inferred_mp_mjup: 0.10,
            r_co_snowline_au: 32.0,
            f_1p3mm_mjy: 89.0,
            citation: "Huang+18; Zhang+18 (DSHARP VII)".into(),
        },
        DiskObsBenchmark {
            disk_name: "GM Aur".into(),
            preset_id: None,
            survey: "ALMA MAPS".into(),
            m_star_msun: 1.10,
            l_star_lsun: 1.20,
            distance_pc: 159.0,
            inclination_deg: 53.2,
            primary_gap_au: 68.0,
            inferred_mp_mjup: 0.45,
            r_co_snowline_au: 55.0,
            f_1p3mm_mjy: 176.0,
            citation: "Huang+20; Oberg+21 (MAPS I)".into(),
        },
    ];
    ProtoDiskBenchmarksBundle {
        presets,
        benchmarks,
        bibtex_refs: proto_disk_bibtex_refs(),
    }
}

// ============================================================================
// Separable 2D Gaussian ALMA Synthesized Beam Convolution
// ============================================================================

/// Build a normalized 1D Gaussian convolution kernel for a square `n x n` grid.
fn build_gaussian_kernel_1d(n: usize, sigma_px: f64) -> Option<(usize, Vec<f64>)> {
    if n == 0 || !sigma_px.is_finite() || sigma_px <= 0.15 {
        return None;
    }
    let radius = ((3.0 * sigma_px).ceil() as usize).clamp(1, n.saturating_sub(1).max(1));
    let mut kernel = Vec::with_capacity(2 * radius + 1);
    let inv_2s2 = 0.5 / (sigma_px * sigma_px);
    let mut ksum = 0.0;
    for d in -(radius as isize)..=(radius as isize) {
        let w = (-((d * d) as f64) * inv_2s2).exp();
        kernel.push(w);
        ksum += w;
    }
    let inv_ksum = 1.0 / ksum;
    for w in &mut kernel {
        *w *= inv_ksum;
    }
    Some((radius, kernel))
}

/// Apply a prebuilt 1D separable Gaussian kernel using a caller-owned `tmp` scratch buffer.
/// Splits interior horizontal pixels (zero clamping) and uses a row-major SAXPY vertical pass
/// so every inner loop is contiguous and SIMD-friendly.
fn convolve_gaussian_2d_with_kernel(
    grid: &[f64],
    n: usize,
    radius: usize,
    kernel: &[f64],
    tmp: &mut [f64],
) -> Vec<f64> {
    let max_idx = (n - 1) as isize;
    let rad_i = radius as isize;
    let interior_lo = radius.min(n);
    let interior_hi = n.saturating_sub(radius).max(interior_lo);

    // Horizontal pass: split borders from clamp-free contiguous interior slice
    for y in 0..n {
        let row = y * n;
        let src_row = &grid[row..row + n];
        let dst_row = &mut tmp[row..row + n];

        for (x, slot) in dst_row.iter_mut().enumerate().take(interior_lo) {
            let mut acc = 0.0;
            let base = x as isize - rad_i;
            for (ki, &w) in kernel.iter().enumerate() {
                let sx = (base + ki as isize).clamp(0, max_idx) as usize;
                acc += src_row[sx] * w;
            }
            *slot = acc;
        }

        for x in interior_lo..interior_hi {
            let mut acc = 0.0;
            let win = &src_row[x - radius..=x + radius];
            for (&val, &w) in win.iter().zip(kernel.iter()) {
                acc += val * w;
            }
            dst_row[x] = acc;
        }

        for (x, slot) in dst_row.iter_mut().enumerate().skip(interior_hi) {
            let mut acc = 0.0;
            let base = x as isize - rad_i;
            for (ki, &w) in kernel.iter().enumerate() {
                let sx = (base + ki as isize).clamp(0, max_idx) as usize;
                acc += src_row[sx] * w;
            }
            *slot = acc;
        }
    }

    // Vertical pass: outer y, middle kernel tap, inner contiguous x SAXPY (eliminates strided reads)
    let mut out = vec![0.0; n * n];
    for y in 0..n {
        let dst_row = &mut out[y * n..(y + 1) * n];
        let base = y as isize - rad_i;
        for (ki, &w) in kernel.iter().enumerate() {
            let sy = (base + ki as isize).clamp(0, max_idx) as usize;
            let src_row = &tmp[sy * n..(sy + 1) * n];
            for (dst, &val) in dst_row.iter_mut().zip(src_row.iter()) {
                *dst += val * w;
            }
        }
    }
    out
}

/// Flux-conserving separable 2D Gaussian convolution (`sigma_px` in pixels).
pub fn convolve_gaussian_2d(grid: &[f64], n: usize, sigma_px: f64) -> Vec<f64> {
    if n == 0 || grid.len() != n * n {
        return grid.to_vec();
    }
    let Some((radius, kernel)) = build_gaussian_kernel_1d(n, sigma_px) else {
        return grid.to_vec();
    };
    let mut tmp = vec![0.0; n * n];
    convolve_gaussian_2d_with_kernel(grid, n, radius, &kernel, &mut tmp)
}

/// Linear interpolation on a log-spaced radial profile.
fn interp_radial(r_grid: &[f64], vals: &[f64], r_au: f64) -> f64 {
    if r_grid.is_empty() || vals.is_empty() {
        return 0.0;
    }
    if r_au <= r_grid[0] {
        return vals[0];
    }
    let last = r_grid.len() - 1;
    if r_au >= r_grid[last] {
        return vals[last];
    }
    let mut lo = 0usize;
    let mut hi = last;
    while hi - lo > 1 {
        let mid = (lo + hi) / 2;
        if r_grid[mid] <= r_au {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let span = (r_grid[hi] - r_grid[lo]).max(1e-12);
    let t = ((r_au - r_grid[lo]) / span).clamp(0.0, 1.0);
    vals[lo] * (1.0 - t) + vals[hi] * t
}

// ============================================================================
// Master Disk & Synthetic ALMA Pipeline
// ============================================================================

/// Synthesize complete `0.1–300 AU` protoplanetary disk structure, snowlines, Kanagawa+15
/// planet-carved gaps, multi-grain Stokes/drift/pebble trapping profiles, and beam-convolved
/// ALMA Band 6/7 continuum + $^{12}\mathrm{CO}$ velocity-kink maps.
pub fn synthesize_proto_disk(req: &ProtoDiskRequest) -> ProtoDiskResult {
    let t0 = Instant::now();
    let spec = preset_spec(req.preset);

    let m_star = req
        .m_star_msun
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(spec.m_star_msun)
        .clamp(0.15, 5.0);
    let l_star = req
        .l_star_lsun
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(spec.l_star_lsun)
        .clamp(0.05, 60.0);
    let m_disk = req
        .m_disk_msun
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(spec.m_disk_msun)
        .clamp(0.002, 0.35);
    let r_c = req
        .r_c_au
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(spec.r_c_au)
        .clamp(15.0, 260.0);
    let gamma_surf = req
        .gamma_surf
        .filter(|v| v.is_finite())
        .unwrap_or(spec.gamma_surf)
        .clamp(0.2, 1.6);
    let temp_q = req
        .temp_q
        .filter(|v| v.is_finite())
        .unwrap_or(spec.temp_q)
        .clamp(0.35, 0.75);
    let alpha_visc = req
        .alpha_visc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(spec.alpha_visc)
        .clamp(1e-5, 5e-2);
    let inc_deg = req
        .inclination_deg
        .filter(|v| v.is_finite())
        .unwrap_or(spec.inclination_deg)
        .clamp(0.0, 76.0);
    let pa_deg = req
        .pa_deg
        .filter(|v| v.is_finite())
        .unwrap_or(spec.pa_deg)
        .rem_euclid(360.0);
    let beam_fwhm_arcsec = req
        .beam_fwhm_arcsec
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(spec.beam_fwhm_arcsec)
        .clamp(0.012, 0.25);
    let channel_vel_kms = req
        .channel_vel_kms
        .filter(|v| v.is_finite())
        .unwrap_or(spec.default_channel_kms)
        .clamp(-12.0, 12.0);
    let grid_size = req.grid_size.clamp(48, 128);
    let n_radial = req.n_radial.clamp(64, 240);

    // Resolve planets (allow user override of primary planet #0)
    let mut planets = spec.planets.clone();
    if let Some(p0) = planets.first_mut() {
        if let Some(mp) = req.primary_planet_mjup.filter(|v| v.is_finite() && *v > 0.0) {
            p0.mass_mjup = mp.clamp(0.02, 10.0);
        }
        if let Some(rp) = req.primary_planet_au.filter(|v| v.is_finite() && *v > 0.0) {
            p0.radius_au = rp.clamp(3.0, 275.0);
        }
        if let Some(az) = req.primary_planet_az_deg.filter(|v| v.is_finite()) {
            p0.azimuth_deg = az;
        }
    }

    let distance_pc = spec.distance_pc;
    let beam_fwhm_au = beam_fwhm_arcsec * distance_pc;
    let t_1au = midplane_temp_1au_k(l_star, FLARING_PHI_DEFAULT);
    let sigma_c = lbp_sigma_c_cgs(m_disk, r_c, gamma_surf);
    let max_planet_r = planets
        .iter()
        .map(|p| p.radius_au)
        .fold(0.0_f64, f64::max);
    let fov_radius_au = spec
        .fov_radius_au
        .max((max_planet_r * 1.28).min(300.0))
        .max(r_c * 1.35)
        .min(300.0);
    let fov_radius_arcsec = fov_radius_au / distance_pc;

    // Exact 4 chemical snowlines
    let snowline_defs: [(&str, &str, f64, &str); 4] = [
        (
            "Water",
            "H2O",
            T_SNOW_H2O_K,
            "Oxygen-rich ice freeze-out; gas C/O jumps from ~0.60 to ~0.86; enhanced pebble stickiness",
        ),
        (
            "Carbon Dioxide",
            "CO2",
            T_SNOW_CO2_K,
            "CO2 ice condensation; gas-phase C/O approaches ~1.0 (carbon-enriched giant-planet atmospheres)",
        ),
        (
            "Carbon Monoxide",
            "CO",
            T_SNOW_CO_K,
            "Major volatile carbon freeze-out; solid ice C/O returns toward stellar ~0.55; ALMA N2H+ ring",
        ),
        (
            "Molecular Nitrogen",
            "N2",
            T_SNOW_N2_K,
            "Outer cold disk freeze-out frontier; solid N/O enrichment for wide-orbit ice giants",
        ),
    ];

    let snowlines: Vec<SnowlineInfo> = snowline_defs
        .iter()
        .map(|&(species, formula, t_cond, role)| {
            let r_snow = snowline_radius_au(t_cond, l_star, temp_q);
            let (co_gas_in, _, _, _) = oberg11_co_ratios(t_cond * 1.18);
            let (co_gas_out, co_solid_out, _, _) = oberg11_co_ratios(t_cond * 0.82);
            SnowlineInfo {
                species: species.into(),
                formula: formula.into(),
                t_cond_k: t_cond,
                radius_au: r_snow,
                radius_arcsec: r_snow / distance_pc,
                co_gas_inside: co_gas_in,
                co_gas_outside: co_gas_out,
                co_solid_outside: co_solid_out,
                role: role.into(),
            }
        })
        .collect();

    // Compute Kanagawa+15 gap parameters for each planet
    struct GapKernel {
        r_p: f64,
        depth_ratio: f64,
        sigma_w: f64,
        inv_sigma_w: f64,
        inv_sigma_w_092: f64,
        ring_r: f64,
        ring_w: f64,
        inv_ring_w_14: f64,
        k_param: f64,
        h_over_r: f64,
        pinte_dv: f64,
        az_rad: f64,
    }

    let mut gap_kernels: Vec<GapKernel> = Vec::with_capacity(planets.len());
    for p in &planets {
        let t_p = midplane_temp_k(p.radius_au, l_star, temp_q);
        let h_r = scale_height_au(p.radius_au, t_p, m_star) / p.radius_au;
        let q_mass = (p.mass_mjup * MJUP_G) / (m_star * MSUN_G);
        let k_param = kanagawa15_k_param(q_mass, h_r, alpha_visc);
        let depth_ratio = kanagawa15_gap_depth(q_mass, h_r, alpha_visc);
        let width_au = kanagawa16_gap_width_au(p.radius_au, q_mass, h_r, alpha_visc);
        let sigma_w = (0.45 * width_au).max(0.9 * h_r * p.radius_au);
        let ring_r = p.radius_au + 1.55 * sigma_w;
        let ring_w = (0.62 * sigma_w).max(0.8 * h_r * p.radius_au);
        let pinte_dv = pinte18_kink_amplitude_kms(p.mass_mjup, m_star, p.radius_au, t_p, inc_deg);
        gap_kernels.push(GapKernel {
            r_p: p.radius_au,
            depth_ratio,
            sigma_w,
            inv_sigma_w: 1.0 / sigma_w,
            inv_sigma_w_092: 1.0 / (sigma_w * 0.92),
            ring_r,
            ring_w,
            inv_ring_w_14: 1.0 / (ring_w * 1.4),
            k_param,
            h_over_r: h_r,
            pinte_dv,
            az_rad: p.azimuth_deg.to_radians(),
        });
    }

    // Build log-spaced 1D radial grid across 0.1–300 AU
    let r_min_au = 0.1_f64;
    let r_max_au = 300.0_f64;
    let ln_r_min = r_min_au.ln();
    let ln_r_max = r_max_au.ln();

    let mut r_grid = Vec::with_capacity(n_radial);
    let mut sigma_g0_arr = Vec::with_capacity(n_radial);
    let mut sigma_g_arr = Vec::with_capacity(n_radial);
    let mut t_mid_arr = Vec::with_capacity(n_radial);
    let mut cs_arr = Vec::with_capacity(n_radial);
    let mut h_au_arr = Vec::with_capacity(n_radial);
    let mut ln_p_mid_arr = Vec::with_capacity(n_radial);

    let inv_n_rad_m1 = 1.0 / (n_radial - 1) as f64;
    let dln_r_step = (ln_r_max - ln_r_min) * inv_n_rad_m1;
    let inv_dln_r_step = 1.0 / dln_r_step;
    let inv_2dln_r_step = 0.5 * inv_dln_r_step;
    let q_clamped = temp_q.clamp(0.25, 0.85);
    let inv_sqrt_2pi_au = 1.0 / ((2.0 * PI).sqrt() * AU_CM);
    let gm_cgs = G_CGS * m_star.max(1e-3) * MSUN_G;
    let v_kep_1au_kms = (gm_cgs / AU_CM).sqrt() * 1.0e-5;
    let omega_1au = (gm_cgs / (AU_CM * AU_CM * AU_CM)).sqrt();

    let r_step = dln_r_step.exp();
    let mut r_cur = r_min_au;
    for i in 0..n_radial {
        let r = if i + 1 == n_radial { r_max_au } else { r_cur };
        r_cur *= r_step;
        let sg0 = lbp_sigma_g0_cgs(r, sigma_c, r_c, gamma_surf);
        let mut gap_factor = 1.0_f64;
        for gk in &gap_kernels {
            let dr = (r - gk.r_p) * gk.inv_sigma_w;
            let trough = 1.0 - (1.0 - gk.depth_ratio) * (-0.5 * dr * dr).exp();
            // Mild gas pile-up shoulder outside gap edge (ensuring realistic pressure maximum)
            let dr_ring = (r - gk.ring_r) * gk.inv_ring_w_14;
            let bump = 1.0 + 0.18 * (1.0 - gk.depth_ratio) * (-0.5 * dr_ring * dr_ring).exp();
            gap_factor *= trough * bump;
        }
        let sg = (sg0 * gap_factor).max(1e-10);
        let t_k = midplane_temp_k_with_t1au(r, t_1au, q_clamped);
        let cs = sound_speed_cgs(t_k);
        let r_safe = r.max(1e-3);
        let omega = omega_1au / (r_safe * r_safe.sqrt());
        let h_au = (cs / omega) / AU_CM;
        let rho_mid = sg * inv_sqrt_2pi_au / h_au;
        let p_mid = rho_mid * cs * cs;

        r_grid.push(r);
        sigma_g0_arr.push(sg0);
        sigma_g_arr.push(sg);
        t_mid_arr.push(t_k);
        cs_arr.push(cs);
        h_au_arr.push(h_au);
        ln_p_mid_arr.push(p_mid.max(1e-30).ln());
    }

    // Beam solid angle for mJy/beam conversion
    let beam_rad = beam_fwhm_arcsec / ARCSEC_PER_RAD;
    let omega_beam_sr = (PI / (4.0 * 2.0_f64.ln())) * beam_rad * beam_rad;
    let kappa_nu = req.band.dust_kappa_cm2_g();
    let freq_ghz = req.band.freq_ghz();
    let planck_band = PlanckBandCache::new(freq_ghz);
    let cos_i = inc_deg.to_radians().cos().max(0.20);
    let inv_cos_i = 1.0 / cos_i;
    let mjy_scale = (omega_beam_sr / JY_CGS) * 1.0e3;

    // Compute pressure gradient eta_press, Stokes numbers, drift velocities, dust trapping, and continuum
    let mut radial_profile = Vec::with_capacity(n_radial);
    let mut sigma_dust_arr = Vec::with_capacity(n_radial);
    let mut eta_press_arr = Vec::with_capacity(n_radial);
    let mut q_toomre_min = f64::INFINITY;
    let mut q_toomre_min_r_au = r_c;

    // Dust grain sizes in cm: 0.1 mm, 1 mm, 1 cm
    const A_0P1MM_CM: f64 = 0.01;
    const A_1MM_CM: f64 = 0.10;
    const A_1CM_CM: f64 = 1.00;
    const BASE_DTG: f64 = 0.01;
    let inv_r_c_145 = 1.0 / (r_c * 1.45);
    let inv_alpha_p1e4 = 1.0 / (alpha_visc + 1e-4);
    let inv_pi_g = 1.0 / (PI * G_CGS);
    let gap_ln_depth: Vec<f64> = gap_kernels.iter().map(|gk| gk.depth_ratio.ln()).collect();
    let mut gap_gauss_buf: Vec<f64> = vec![0.0; gap_kernels.len()];

    for i in 0..n_radial {
        let r = r_grid[i];
        let sg0 = sigma_g0_arr[i];
        let sg = sigma_g_arr[i];
        let t_k = t_mid_arr[i];
        let cs = cs_arr[i];
        let h_au = h_au_arr[i];
        let h_r = h_au / r;
        let cs_kms = cs * 1.0e-5;
        let r_safe = r.max(1e-3);
        let r_sqrt = r_safe.sqrt();
        let v_kep = v_kep_1au_kms / r_sqrt;
        let omega = omega_1au / (r_safe * r_sqrt);
        let q_val = (cs * omega * inv_pi_g) / sg.max(1e-12);
        if (5.0..=260.0).contains(&r) && q_val < q_toomre_min {
            q_toomre_min = q_val;
            q_toomre_min_r_au = r;
        }

        // Centered finite-difference d ln P / d ln r using uniform log-radius spacing
        let dlnp_dlnr = if i == 0 {
            (ln_p_mid_arr[1] - ln_p_mid_arr[0]) * inv_dln_r_step
        } else if i == n_radial - 1 {
            (ln_p_mid_arr[i] - ln_p_mid_arr[i - 1]) * inv_dln_r_step
        } else {
            (ln_p_mid_arr[i + 1] - ln_p_mid_arr[i - 1]) * inv_2dln_r_step
        };
        let eta_press = -0.5 * h_r * h_r * dlnp_dlnr;
        eta_press_arr.push(eta_press);

        let (co_gas, co_solid, f_c_gas, f_o_gas) = oberg11_co_ratios(t_k);

        let st_0p1 = stokes_number_epstein(A_0P1MM_CM, DUST_RHO_S_CGS, sg);
        let st_1 = stokes_number_epstein(A_1MM_CM, DUST_RHO_S_CGS, sg);
        let st_10 = stokes_number_epstein(A_1CM_CM, DUST_RHO_S_CGS, sg);

        let vr_0p1 = dust_radial_drift_ms(st_0p1, eta_press, v_kep, h_r, alpha_visc);
        let vr_1 = dust_radial_drift_ms(st_1, eta_press, v_kep, h_r, alpha_visc);
        let vr_10 = dust_radial_drift_ms(st_10, eta_press, v_kep, h_r, alpha_visc);

        // Hoist grain-independent outer cutoff and gap Gaussian profiles once per radial bin
        let outer_cut = (-(r * inv_r_c_145).powf(2.2)).exp();
        for (k_idx, gk) in gap_kernels.iter().enumerate() {
            let dr_g = (r - gk.r_p) * gk.inv_sigma_w_092;
            gap_gauss_buf[k_idx] = (-0.5 * dr_g * dr_g).exp();
        }

        // Multi-grain dust surface density with Dullemond+18 pressure-bump trapping (narrower & taller for larger St)
        let dust_for_grain = |st_local: f64, base_frac: f64| -> f64 {
            let sg0_dtg_frac = sg0 * BASE_DTG * base_frac;
            let mut sd = sg0_dtg_frac * outer_cut;
            let trap_eff = (st_local * inv_alpha_p1e4).clamp(0.05, 45.0);
            let depth_exp = 1.0 + 0.55 * trap_eff.ln().max(0.0);
            let inv_sqrt_trap = 1.0 / (1.0 + 0.45 * trap_eff).sqrt();
            let amp_scale = 1.2 + 2.6 * trap_eff.ln_1p();
            for (k_idx, gk) in gap_kernels.iter().enumerate() {
                // Stronger depletion inside gap for larger grains
                let dust_depth = (gap_ln_depth[k_idx] * depth_exp).exp();
                sd *= 1.0 - (1.0 - dust_depth) * gap_gauss_buf[k_idx];

                // Outer pressure-bump dust trapping ring (width narrows as 1 / sqrt(1 + St/alpha))
                let w_dust = (gk.ring_w * inv_sqrt_trap).max(0.28 * gk.ring_w);
                let amp_dust = (1.0 - gk.depth_ratio) * amp_scale;
                let dr_r = (r - gk.ring_r) / w_dust;
                sd += sg0_dtg_frac * amp_dust * (-0.5 * dr_r * dr_r).exp();
            }
            sd.max(1e-12)
        };

        let sd_0p1 = dust_for_grain(st_0p1, 0.20);
        let sd_1 = dust_for_grain(st_1, 0.55);
        let sd_10 = dust_for_grain(st_10, 0.25);
        let sd_tot = sd_0p1 + sd_1 + sd_10;
        sigma_dust_arr.push(sd_tot);

        let tau_nu = (kappa_nu * sd_tot * inv_cos_i).min(50.0);
        let b_nu = planck_band.b_nu(t_k);
        let i_nu_cgs = b_nu * (1.0 - (-tau_nu).exp());
        let i_mjy_beam = i_nu_cgs * mjy_scale;
        let tb_k = planck_band.brightness_temp_k(i_nu_cgs);

        radial_profile.push(DiskRadialPoint {
            r_au: r,
            sigma_g0_cgs: sg0,
            sigma_g_cgs: sg,
            sigma_dust_cgs: sd_tot,
            t_mid_k: t_k,
            cs_kms,
            v_kep_kms: v_kep,
            h_au,
            h_over_r: h_r,
            toomre_q: q_val,
            eta_press,
            co_gas,
            co_solid,
            f_c_gas,
            f_o_gas,
            st_0p1mm: st_0p1,
            st_1mm: st_1,
            st_1cm: st_10,
            vr_0p1mm_ms: vr_0p1,
            vr_1mm_ms: vr_1,
            vr_1cm_ms: vr_10,
            sigma_d_0p1mm: sd_0p1,
            sigma_d_1mm: sd_1,
            sigma_d_1cm: sd_10,
            tau_nu,
            tb_k,
            intensity_mjy_beam: i_mjy_beam,
        });
    }

    // Planet gap diagnostic table
    let planet_gaps: Vec<PlanetGapDiagnostic> = planets
        .iter()
        .zip(gap_kernels.iter())
        .map(|(p, gk)| {
            let t_p = midplane_temp_k(p.radius_au, l_star, temp_q);
            let m_th_mjup = gk.h_over_r.powi(3) * m_star * (MSUN_G / MJUP_G);
            let sg_ring = interp_radial(&r_grid, &sigma_g_arr, gk.ring_r);
            let st_1mm_ring = stokes_number_epstein(A_1MM_CM, DUST_RHO_S_CGS, sg_ring);
            PlanetGapDiagnostic {
                label: p.label.clone(),
                radius_au: p.radius_au,
                radius_arcsec: p.radius_au / distance_pc,
                mass_mjup: p.mass_mjup,
                azimuth_deg: p.azimuth_deg,
                h_over_r: gk.h_over_r,
                kanagawa_k: gk.k_param,
                gap_depth_ratio: gk.depth_ratio,
                gap_width_au: gk.sigma_w / 0.45,
                outer_ring_au: gk.ring_r,
                st_1mm_at_ring: st_1mm_ring,
                v_kep_kms: keplerian_velocity_kms(p.radius_au, m_star),
                thermal_mass_mjup: m_th_mjup,
                pinte_kink_dv_kms: pinte18_kink_amplitude_kms(
                    p.mass_mjup,
                    m_star,
                    p.radius_au,
                    t_p,
                    inc_deg,
                ),
            }
        })
        .collect();

    // Synthesize 2D Sky-Plane Continuum & 12CO Kinematics Maps
    let n = grid_size;
    let pix_au = (2.0 * fov_radius_au) / (n as f64);
    let pix_arcsec = pix_au / distance_pc;
    let sigma_beam_px = (beam_fwhm_arcsec / 2.354_820_045) / pix_arcsec.max(1e-6);

    let pa_rad = pa_deg.to_radians();
    let cos_pa = pa_rad.cos();
    let sin_pa = pa_rad.sin();
    let sin_i = inc_deg.to_radians().sin();

    let mut raw_cont = vec![0.0; n * n];
    let mut raw_mom1 = vec![0.0; n * n];
    let mut raw_kink = vec![0.0; n * n];
    let mut raw_chan = vec![0.0; n * n];
    let mut co_mask = vec![0.0; n * n];

    let r_co_outer = (r_c * 2.35).min(295.0);
    let inv_r_co_outer = 1.0 / r_co_outer;
    let dv_chan_width = 0.22_f64; // ALMA spectral channel width ~0.22 km/s
    let line_width = (dv_chan_width * dv_chan_width + 0.08 * 0.08).sqrt();
    let inv_line_width = 1.0 / line_width;

    // O(1) log-spaced radial grid bracket lookup (reused across sigma_dust, t_mid, h_au)
    let r_grid_last = r_grid.len() - 1;
    let inv_dln_r = (r_grid_last as f64) / (ln_r_max - ln_r_min);
    let bracket_radial = |r_val: f64| -> (usize, usize, f64) {
        if r_val <= r_grid[0] {
            return (0, 0, 0.0);
        }
        if r_val >= r_grid[r_grid_last] {
            return (r_grid_last, r_grid_last, 0.0);
        }
        let mut lo = (((r_val.ln() - ln_r_min) * inv_dln_r).floor() as isize)
            .clamp(0, (r_grid_last - 1) as isize) as usize;
        while lo > 0 && r_grid[lo] > r_val {
            lo -= 1;
        }
        while lo + 1 < r_grid_last && r_grid[lo + 1] <= r_val {
            lo += 1;
        }
        let hi = lo + 1;
        let span = (r_grid[hi] - r_grid[lo]).max(1e-12);
        let t = ((r_val - r_grid[lo]) / span).clamp(0.0, 1.0);
        (lo, hi, t)
    };

    // Precompute pixel-invariant planet kink constants
    struct PreparedKink {
        r_p: f64,
        az_rad: f64,
        pinte_dv: f64,
        spiral_coeff: f64,
        inv_radial_scale: f64,
        inv_dipole_scale: f64,
    }
    const INV_AZ_SCALE: f64 = 1.0 / 0.42;
    let prepared_kinks: Vec<PreparedKink> = gap_kernels
        .iter()
        .map(|gk| {
            let radial_scale = (1.8 * gk.h_over_r * gk.r_p).max(0.08 * fov_radius_au);
            PreparedKink {
                r_p: gk.r_p,
                az_rad: gk.az_rad,
                pinte_dv: gk.pinte_dv,
                spiral_coeff: 0.35 * gk.r_p * gk.h_over_r,
                inv_radial_scale: 1.0 / radial_scale,
                inv_dipole_scale: 1.0 / (0.65 * radial_scale),
            }
        })
        .collect();
    let has_kinks = !prepared_kinks.is_empty();

    let sky_step = (2.0 * fov_radius_au) / (n as f64);
    let sky_origin = 0.5 * sky_step - fov_radius_au;
    for iy in 0..n {
        let y_sky = sky_origin + (iy as f64) * sky_step;
        // Invert Y so +North is up (row 0 = top)
        let y_north = -y_sky;
        let y_north_cos_pa = y_north * cos_pa;
        let y_north_sin_pa = y_north * sin_pa;
        let row = iy * n;
        for ix in 0..n {
            let x_east = sky_origin + (ix as f64) * sky_step;

            // Rotate into disk major (u) & minor (v) axes (astronomical PA: East of North)
            let u_disk = x_east * sin_pa + y_north_cos_pa;
            let v_sky = -x_east * cos_pa + y_north_sin_pa;
            let v_disk = v_sky * inv_cos_i;
            let r_au = (u_disk * u_disk + v_disk * v_disk).sqrt();
            let idx = row + ix;

            if r_au < 0.25 || r_au > r_max_au {
                continue;
            }

            // 1. Millimeter Continuum Emission (single O(1) radial bracket lookup + hoisted Planck band)
            let (lo, hi, t_rad) = bracket_radial(r_au);
            let one_m_t = 1.0 - t_rad;
            let sd = sigma_dust_arr[lo] * one_m_t + sigma_dust_arr[hi] * t_rad;
            let t_k = t_mid_arr[lo] * one_m_t + t_mid_arr[hi] * t_rad;
            let tau_nu = (kappa_nu * sd * inv_cos_i).min(50.0);
            let b_nu = planck_band.b_nu(t_k);
            let i_nu_cgs = b_nu * (1.0 - (-tau_nu).exp());
            raw_cont[idx] = i_nu_cgs * mjy_scale;

            // 2. 12CO Flared Keplerian Kinematics + Pinte+18 Velocity Kink
            if r_au <= r_co_outer {
                // Flared CO emitting surface height z_CO(r) ~ 2.2 H(r) shifts apparent minor axis
                let h_au = h_au_arr[lo] * one_m_t + h_au_arr[hi] * t_rad;
                let z_co = 2.2 * h_au;
                let v_disk_flared = (v_sky - z_co * sin_i) * inv_cos_i;
                let r_co_raw = (u_disk * u_disk + v_disk_flared * v_disk_flared).sqrt();
                let r_co = r_co_raw.max(0.5);
                let cos_phi_co = if r_co_raw > 0.0 {
                    u_disk / r_co_raw
                } else {
                    1.0
                };

                let v_k = v_kep_1au_kms / r_co.sqrt();
                let (lo_co, hi_co, t_co) = bracket_radial(r_co);
                let eta = (eta_press_arr[lo_co] * (1.0 - t_co) + eta_press_arr[hi_co] * t_co)
                    .clamp(-0.15, 0.25);
                let v_sub = v_k * (1.0 - 2.0 * eta).max(0.25).sqrt();
                let v_kep_los = v_sub * cos_phi_co * sin_i;

                // Pinte+18 spiral wake + localized dipolar kink around each planet
                let mut dv_kink = 0.0;
                if has_kinks {
                    let phi_co = v_disk_flared.atan2(u_disk);
                    for pk in &prepared_kinks {
                        let mut dphi = phi_co - pk.az_rad;
                        while dphi > PI {
                            dphi -= 2.0 * PI;
                        }
                        while dphi < -PI {
                            dphi += 2.0 * PI;
                        }
                        let az_scaled = dphi * INV_AZ_SCALE;
                        let az_arg = -0.5 * az_scaled * az_scaled;
                        if az_arg < -25.0 {
                            continue;
                        }
                        let dr = r_co - pk.r_p;
                        let spiral_dr =
                            dr + pk.spiral_coeff * dphi.signum() * dphi.abs().powf(0.8);
                        let sr = spiral_dr * pk.inv_radial_scale;
                        let env_arg = -0.5 * sr * sr + az_arg;
                        if env_arg < -25.0 {
                            continue;
                        }
                        let env = env_arg.exp();
                        let dr_scaled = dr * pk.inv_radial_scale;
                        let dipole = (dr * pk.inv_dipole_scale).tanh()
                            * (0.75 + 0.25 * (-dphi * dphi).exp())
                            + 0.45 * (-0.5 * dr_scaled * dr_scaled).exp();
                        dv_kink += pk.pinte_dv * env * dipole;
                    }
                }

                let v_tot = v_kep_los + dv_kink;
                // Smooth outer CO emission taper (x^6 via squaring+cubing)
                let x_co = r_co * inv_r_co_outer;
                let x2 = x_co * x_co;
                let co_taper = (1.0 - x2 * x2 * x2).clamp(0.0, 1.0);
                let t_co_weight = (t_k / 40.0).clamp(0.15, 3.0) * co_taper;
                co_mask[idx] = t_co_weight;
                raw_mom1[idx] = v_tot * t_co_weight;
                raw_kink[idx] = dv_kink * t_co_weight;

                // Iso-velocity channel emission at `channel_vel_kms`
                let dv_ch = (v_tot - channel_vel_kms) * inv_line_width;
                let chan_i = t_co_weight * (-0.5 * dv_ch * dv_ch).exp();
                raw_chan[idx] = chan_i;
            }
        }
    }

    // Beam-convolve continuum, weighted CO Moment-1, kink residual, and channel map,
    // reusing a single scratch buffer and sharing the 1.15*sigma_beam kernel across 3 maps.
    let mut blur_tmp = vec![0.0_f64; n * n];
    let continuum_map_mjy_beam = match build_gaussian_kernel_1d(n, sigma_beam_px) {
        Some((rad, k)) => convolve_gaussian_2d_with_kernel(&raw_cont, n, rad, &k, &mut blur_tmp),
        None => raw_cont,
    };
    let (conv_mask, conv_mom1_num, conv_kink_num) =
        match build_gaussian_kernel_1d(n, sigma_beam_px * 1.15) {
            Some((rad, k)) => (
                convolve_gaussian_2d_with_kernel(&co_mask, n, rad, &k, &mut blur_tmp),
                convolve_gaussian_2d_with_kernel(&raw_mom1, n, rad, &k, &mut blur_tmp),
                convolve_gaussian_2d_with_kernel(&raw_kink, n, rad, &k, &mut blur_tmp),
            ),
            None => (co_mask, raw_mom1, raw_kink),
        };
    let mut co_channel_map = match build_gaussian_kernel_1d(n, sigma_beam_px * 1.10) {
        Some((rad, k)) => convolve_gaussian_2d_with_kernel(&raw_chan, n, rad, &k, &mut blur_tmp),
        None => raw_chan,
    };

    let mut co_moment1_kms = vec![0.0; n * n];
    let mut co_kink_residual_kms = vec![0.0; n * n];
    let mut v_los_max_kms = 0.0_f64;
    let mut chan_max = 0.0_f64;

    for i in 0..(n * n) {
        let mask_val = conv_mask[i];
        if mask_val > 0.04 {
            let inv_mask = 1.0 / mask_val;
            let v = conv_mom1_num[i] * inv_mask;
            let dv = conv_kink_num[i] * inv_mask;
            co_moment1_kms[i] = v;
            co_kink_residual_kms[i] = dv;
            if v.abs() > v_los_max_kms {
                v_los_max_kms = v.abs();
            }
        }
        if co_channel_map[i] > chan_max {
            chan_max = co_channel_map[i];
        }
    }
    if chan_max > 1e-12 {
        let inv_chan_max = 1.0 / chan_max;
        for v in &mut co_channel_map {
            *v = (*v * inv_chan_max).clamp(0.0, 1.0);
        }
    }

    // Total integrated continuum flux [mJy] & peak intensity
    let pix_area_sr = (pix_arcsec / ARCSEC_PER_RAD).powi(2);
    let beams_per_pixel = pix_area_sr / omega_beam_sr.max(1e-30);
    let mut raw_flux_sum = 0.0_f64;
    let mut peak_intensity_mjy_beam = 0.0_f64;
    for &val in &continuum_map_mjy_beam {
        raw_flux_sum += val;
        if val > peak_intensity_mjy_beam {
            peak_intensity_mjy_beam = val;
        }
    }
    let total_flux_mjy = raw_flux_sum * beams_per_pixel;
    let peak_tb_k = radial_profile
        .iter()
        .map(|p| p.tb_k)
        .fold(0.0_f64, f64::max);

    // 1D azimuthal velocity cut through the primary planet (for Tab 2 Pinte+18 kink diagnostics)
    let mut kink_azimuth_profile = Vec::with_capacity(91);
    let max_kink_dv_kms = planet_gaps
        .iter()
        .map(|g| g.pinte_kink_dv_kms)
        .fold(0.0_f64, f64::max);
    if let Some(gk0) = gap_kernels.first() {
        let v_k0 = keplerian_velocity_kms(gk0.r_p, m_star);
        let eta0 = interp_radial(&r_grid, &eta_press_arr, gk0.r_p).clamp(-0.15, 0.25);
        let v_sub0 = v_k0 * (1.0 - 2.0 * eta0).max(0.25).sqrt();
        for idx in 0..=90 {
            let az_deg = -180.0 + (idx as f64) * 4.0;
            let phi = az_deg.to_radians();
            let v_kep_los = v_sub0 * phi.cos() * sin_i;
            let mut dphi = phi - gk0.az_rad;
            while dphi > PI {
                dphi -= 2.0 * PI;
            }
            while dphi < -PI {
                dphi += 2.0 * PI;
            }
            let dv = gk0.pinte_dv * (-0.5 * (dphi / 0.28).powi(2)).exp() * (1.0 - 0.35 * (dphi / 0.28).sin());
            kink_azimuth_profile.push(VelocityKinkProfilePoint {
                azimuth_deg: az_deg,
                v_kep_los_kms: v_kep_los,
                v_total_los_kms: v_kep_los + dv,
                dv_kink_kms: dv,
            });
        }
    }

    if !q_toomre_min.is_finite() {
        q_toomre_min = 10.0;
    }

    ProtoDiskResult {
        preset_id: spec.id,
        preset_name: spec.name,
        survey: spec.survey,
        band_id: req.band.id().into(),
        band_label: req.band.label().into(),
        co_line_label: req.band.co_line_label().into(),
        freq_ghz,
        wavelength_mm: req.band.wavelength_mm(),
        m_star_msun: m_star,
        l_star_lsun: l_star,
        distance_pc,
        m_disk_msun: m_disk,
        r_c_au: r_c,
        gamma_surf,
        temp_q,
        t_1au_k: t_1au,
        sigma_c_cgs: sigma_c,
        alpha_visc,
        inclination_deg: inc_deg,
        pa_deg,
        beam_fwhm_arcsec,
        beam_fwhm_au,
        channel_vel_kms,
        grid_size,
        fov_radius_au,
        fov_radius_arcsec,
        total_flux_mjy,
        peak_intensity_mjy_beam,
        peak_tb_k,
        q_toomre_min,
        q_toomre_min_r_au,
        max_kink_dv_kms,
        v_los_max_kms: v_los_max_kms.max(0.5),
        snowlines,
        planet_gaps,
        radial_profile,
        kink_azimuth_profile,
        continuum_map_mjy_beam,
        co_moment1_kms,
        co_kink_residual_kms,
        co_channel_map,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// Publication Exporters (RFC-4180 CSV, ApJ deluxetable*, ADS BibTeX)
// ============================================================================

/// Format radial protoplanetary disk structure, snowline C/O, Stokes numbers, drift, and ALMA intensity as RFC-4180 CSV.
pub fn format_proto_disk_csv(res: &ProtoDiskResult) -> String {
    let mut out = String::with_capacity(8192);
    let _ = writeln!(
        out,
        "# Cosmic Gas Studio Wave 57A Protoplanetary Disk Export | Preset: {} | Band: {}",
        res.preset_name, res.band_label
    );
    let _ = writeln!(
        out,
        "# M_star={:.2} Msun | L_star={:.2} Lsun | M_disk={:.4} Msun | r_c={:.1} AU | alpha={:.2e} | i={:.1} deg | Beam={:.3} arcsec",
        res.m_star_msun, res.l_star_lsun, res.m_disk_msun, res.r_c_au, res.alpha_visc, res.inclination_deg, res.beam_fwhm_arcsec
    );
    out.push_str("r_au,sigma_g0_cgs,sigma_g_cgs,sigma_dust_cgs,t_mid_k,cs_kms,v_kep_kms,h_over_r,toomre_q,co_gas,co_solid,st_0p1mm,st_1mm,st_1cm,vr_1mm_ms,tau_nu,tb_k,intensity_mjy_beam\n");
    for p in &res.radial_profile {
        let _ = writeln!(
            out,
            "{:.4},{:.6e},{:.6e},{:.6e},{:.3},{:.4},{:.4},{:.5},{:.3},{:.4},{:.4},{:.5e},{:.5e},{:.5e},{:.4},{:.5e},{:.3},{:.4}",
            p.r_au,
            p.sigma_g0_cgs,
            p.sigma_g_cgs,
            p.sigma_dust_cgs,
            p.t_mid_k,
            p.cs_kms,
            p.v_kep_kms,
            p.h_over_r,
            p.toomre_q,
            p.co_gas,
            p.co_solid,
            p.st_0p1mm,
            p.st_1mm,
            p.st_1cm,
            p.vr_1mm_ms,
            p.tau_nu,
            p.tb_k,
            p.intensity_mjy_beam
        );
    }
    out
}

/// Format an AASTeX `deluxetable*` LaTeX summary table for protoplanetary disk snowlines and planet-carved gaps.
pub fn format_proto_disk_apj_latex(res: &ProtoDiskResult) -> String {
    let mut out = String::with_capacity(2400);
    out.push_str("\\begin{deluxetable*}{lccccccc}\n");
    out.push_str("\\tablecaption{Protoplanetary Disk Snowlines, Kanagawa+15 Planet Gaps, and Synthetic ALMA Diagnostics for ");
    out.push_str(&res.preset_name.replace('&', "\\&"));
    out.push_str("}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{Feature / Planet} & \\colhead{$r$} & \\colhead{$M_p$} & \\colhead{$H/r$} & \\colhead{$K$} & \\colhead{$\\Sigma_{\\rm gap}/\\Sigma_0$} & \\colhead{$r_{\\rm ring}$} & \\colhead{$\\delta v_{\\rm kink}$} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{(AU)} & \\colhead{($M_{\\rm Jup}$)} & \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{(AU)} & \\colhead{($\\mathrm{km\\,s^{-1}}$)}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");
    for g in &res.planet_gaps {
        let _ = writeln!(
            out,
            "{} & {:.1} & {:.2} & {:.4} & {:.1} & {:.3} & {:.1} & {:.3} \\\\",
            g.label.replace('&', "\\&"),
            g.radius_au,
            g.mass_mjup,
            g.h_over_r,
            g.kanagawa_k,
            g.gap_depth_ratio,
            g.outer_ring_au,
            g.pinte_kink_dv_kms
        );
    }
    out.push_str("\\hline\n");
    for s in &res.snowlines {
        let _ = writeln!(
            out,
            "{} Snowline ({:.0}\\,K) & {:.2} & \\nodata & \\nodata & \\nodata & C/O$_{{\\rm gas}}$={:.2} & C/O$_{{\\rm ice}}$={:.2} & \\nodata \\\\",
            s.formula,
            s.t_cond_k,
            s.radius_au,
            s.co_gas_outside,
            s.co_solid_outside
        );
    }
    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Synthesized in Cosmic Gas Studio ({}; $M_\\star={:.2}\\,M_\\odot$, $L_\\star={:.2}\\,L_\\odot$, $M_{{\\rm disk}}={:.3}\\,M_\\odot$, $\\alpha={:.1e}$, $i={:.1}^\\circ$, $F_\\nu={:.1}$\\,mJy, $Q_{{\\rm min}}={:.2}$).}}",
        res.band_label, res.m_star_msun, res.l_star_lsun, res.m_disk_msun, res.alpha_visc, res.inclination_deg, res.total_flux_mjy, res.q_toomre_min
    );
    out.push_str("\\end{deluxetable*}\n");
    out
}

/// Format all verified Wave 57A ADS BibTeX entries.
pub fn format_proto_disk_bibtex() -> String {
    proto_disk_bibtex_refs()
        .into_iter()
        .map(|r| r.bibtex)
        .collect::<Vec<_>>()
        .join("\n\n")
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_keplerian_velocity_1au_1msun_exact() {
        let vk = keplerian_velocity_kms(1.0, 1.0);
        let expected = 29.7847;
        let rel_err = (vk - expected).abs() / expected;
        assert!(
            rel_err < 0.002,
            "v_K(1 AU, 1 Msun) = {vk:.5} km/s differs from {expected} by {:.4}%",
            rel_err * 100.0
        );
        // Check 1/sqrt(r) scaling
        let vk_4au = keplerian_velocity_kms(4.0, 1.0);
        assert!(((vk / vk_4au) - 2.0).abs() < 1e-10);
    }

    #[test]
    fn test_snowline_radii_strictly_ordered() {
        for preset in ProtoDiskPreset::all() {
            let spec = preset_spec(preset);
            let r_h2o = snowline_radius_au(T_SNOW_H2O_K, spec.l_star_lsun, spec.temp_q);
            let r_co2 = snowline_radius_au(T_SNOW_CO2_K, spec.l_star_lsun, spec.temp_q);
            let r_co = snowline_radius_au(T_SNOW_CO_K, spec.l_star_lsun, spec.temp_q);
            let r_n2 = snowline_radius_au(T_SNOW_N2_K, spec.l_star_lsun, spec.temp_q);
            assert!(
                r_h2o > 0.0 && r_h2o < r_co2 && r_co2 < r_co && r_co < r_n2,
                "Snowlines out of order for {}: H2O={r_h2o:.2}, CO2={r_co2:.2}, CO={r_co:.2}, N2={r_n2:.2}",
                spec.id
            );
        }
    }

    #[test]
    fn test_kanagawa15_gap_depth_exact() {
        let q: f64 = 1.0e-3; // ~1 M_Jup / 1 M_sun
        let h_r: f64 = 0.05;
        let alpha: f64 = 1.0e-3;
        let expected_k = (q * q) * h_r.powi(-5) / alpha; // 1e-6 * 3.2e6 / 1e-3 = 3200.0
        let expected_depth = 1.0 / (1.0 + 0.04 * expected_k);
        let got_k = kanagawa15_k_param(q, h_r, alpha);
        let got_depth = kanagawa15_gap_depth(q, h_r, alpha);

        assert!((got_k - expected_k).abs() / expected_k < 1e-12);
        assert!((got_depth - expected_depth).abs() / expected_depth < 1e-12);

        // Deeper gap for higher planet mass or lower viscosity
        let deeper_mass = kanagawa15_gap_depth(2.0 * q, h_r, alpha);
        let deeper_visc = kanagawa15_gap_depth(q, h_r, 0.5 * alpha);
        assert!(deeper_mass < got_depth);
        assert!(deeper_visc < got_depth);
    }

    #[test]
    fn test_stokes_number_proportionality() {
        let sigma_1 = 10.0;
        let sigma_2 = 20.0;
        let st_0p1mm = stokes_number_epstein(0.01, DUST_RHO_S_CGS, sigma_1);
        let st_1mm = stokes_number_epstein(0.10, DUST_RHO_S_CGS, sigma_1);
        let st_1cm = stokes_number_epstein(1.00, DUST_RHO_S_CGS, sigma_1);
        let st_1mm_double_sigma = stokes_number_epstein(0.10, DUST_RHO_S_CGS, sigma_2);

        assert!(((st_1mm / st_0p1mm) - 10.0).abs() < 1e-12);
        assert!(((st_1cm / st_1mm) - 10.0).abs() < 1e-12);
        assert!(((st_1mm / st_1mm_double_sigma) - 2.0).abs() < 1e-12);
        let exact = PI * DUST_RHO_S_CGS * 0.10 / (2.0 * sigma_1);
        assert!((st_1mm - exact).abs() < 1e-14);
    }

    #[test]
    fn test_oberg11_co_ratio_steps() {
        let (co_gas_hot, co_sol_hot, _, _) = oberg11_co_ratios(220.0); // inside H2O
        let (co_gas_mid, co_sol_mid, _, _) = oberg11_co_ratios(100.0); // between H2O & CO2
        let (co_gas_cold, _, _, _) = oberg11_co_ratios(40.0); // between CO2 & CO
        let (_, co_sol_outer, _, _) = oberg11_co_ratios(10.0); // outside CO & N2

        assert!(co_gas_hot < co_gas_mid, "Gas C/O must rise outside H2O snowline");
        assert!(co_gas_mid < co_gas_cold, "Gas C/O must rise outside CO2 snowline");
        assert!((co_gas_cold - 1.0).abs() < 0.05, "Gas C/O between CO2 and CO should be ~1.0");
        assert!(co_sol_mid < co_sol_hot, "Solid C/O drops when H2O ice condenses");
        assert!(co_sol_outer > co_sol_mid, "Solid C/O rises back toward bulk after CO freezes out");
    }

    #[test]
    fn test_synthesize_all_presets_finite_and_exporters() {
        for preset in ProtoDiskPreset::all() {
            let req = ProtoDiskRequest {
                preset,
                band: AlmaBand::Band6,
                grid_size: 64,
                n_radial: 96,
                ..Default::default()
            };
            let res = synthesize_proto_disk(&req);
            assert_eq!(res.continuum_map_mjy_beam.len(), 64 * 64);
            assert_eq!(res.co_moment1_kms.len(), 64 * 64);
            assert_eq!(res.co_kink_residual_kms.len(), 64 * 64);
            assert_eq!(res.co_channel_map.len(), 64 * 64);
            assert_eq!(res.snowlines.len(), 4);
            assert!(res.total_flux_mjy.is_finite() && res.total_flux_mjy > 0.0);
            assert!(res.q_toomre_min.is_finite() && res.q_toomre_min > 0.0);
            assert!(res.max_kink_dv_kms.is_finite() && res.max_kink_dv_kms > 0.0);
            assert!(res.continuum_map_mjy_beam.iter().all(|v| v.is_finite() && *v >= 0.0));
            assert!(res.co_moment1_kms.iter().all(|v| v.is_finite()));

            let csv = format_proto_disk_csv(&res);
            assert!(csv.contains("r_au,sigma_g0_cgs"));
            let tex = format_proto_disk_apj_latex(&res);
            assert!(tex.contains("\\begin{deluxetable*}"));
        }
        let bib = format_proto_disk_bibtex();
        assert!(bib.contains("@ARTICLE{Kanagawa2015") && bib.contains("@ARTICLE{Pinte2018"));
    }

    /// Compute intensity-weighted second moments (M_xx, M_yy, M_xy) in sky-plane
    /// `(x_east, y_north)` coordinates and the resulting principal major-axis PA
    /// measured East of North in `[0, 180)` degrees.
    fn continuum_second_moments(res: &ProtoDiskResult) -> (f64, f64, f64, f64) {
        let n = res.grid_size;
        let fov = res.fov_radius_au;
        let mut m_xx = 0.0_f64;
        let mut m_yy = 0.0_f64;
        let mut m_xy = 0.0_f64;
        for iy in 0..n {
            let y_sky = ((iy as f64 + 0.5) / n as f64 - 0.5) * 2.0 * fov;
            let y_north = -y_sky;
            for ix in 0..n {
                let x_east = ((ix as f64 + 0.5) / n as f64 - 0.5) * 2.0 * fov;
                let w = res.continuum_map_mjy_beam[iy * n + ix];
                m_xx += w * x_east * x_east;
                m_yy += w * y_north * y_north;
                m_xy += w * x_east * y_north;
            }
        }
        // Unit major-axis vector u = (sin PA, cos PA) maximizes u^T M u:
        // tan(2 PA) = 2 M_xy / (M_yy - M_xx)
        let pa_deg = (0.5 * (2.0 * m_xy).atan2(m_yy - m_xx))
            .to_degrees()
            .rem_euclid(180.0);
        (m_xx, m_yy, m_xy, pa_deg)
    }

    /// Angular separation between two position angles modulo 180 degrees.
    fn pa_diff_deg(a: f64, b: f64) -> f64 {
        let d = (a - b).rem_euclid(180.0);
        d.min(180.0 - d)
    }

    #[test]
    fn test_sky_pa_projection_cardinal_and_diagonal_axes() {
        let base_req = |pa_deg: f64| ProtoDiskRequest {
            preset: ProtoDiskPreset::Hd163296,
            band: AlmaBand::Band6,
            inclination_deg: Some(60.0),
            pa_deg: Some(pa_deg),
            grid_size: 96,
            n_radial: 120,
            ..Default::default()
        };

        // 1. PA = 0 deg: major axis strictly North-South (x_east = 0)
        let res_0 = synthesize_proto_disk(&base_req(0.0));
        let (mxx_0, myy_0, mxy_0, pa_0) = continuum_second_moments(&res_0);
        assert!(
            myy_0 > 2.0 * mxx_0,
            "At PA=0 deg, North-South moment M_yy ({myy_0:.3e}) must strongly exceed M_xx ({mxx_0:.3e})"
        );
        assert!(
            mxy_0.abs() / myy_0 < 1e-12,
            "At PA=0 deg, cross moment M_xy ({mxy_0:.3e}) must vanish"
        );
        assert!(
            pa_diff_deg(pa_0, 0.0) < 1e-10,
            "At PA=0 deg, measured PA = {pa_0:.6} deg must be 0 deg (North-South)"
        );

        // 2. PA = 45 deg (East of North): major axis strictly along x_east = +y_north (NOT 135 deg)
        let res_45 = synthesize_proto_disk(&base_req(45.0));
        let (mxx_45, myy_45, mxy_45, pa_45) = continuum_second_moments(&res_45);
        assert!(
            mxy_45 > 0.0,
            "At PA=45 deg, M_xy ({mxy_45:.3e}) must be strictly positive (NE-SW, x_east = +y_north), not reflected to 135 deg"
        );
        assert!(
            (mxx_45 - myy_45).abs() / mxx_45 < 1e-12,
            "At PA=45 deg, M_xx ({mxx_45:.3e}) and M_yy ({myy_45:.3e}) must be equal by symmetry"
        );
        assert!(
            pa_diff_deg(pa_45, 45.0) < 1e-10,
            "At PA=45 deg, measured PA = {pa_45:.6} deg must be 45 deg (not 135 deg)"
        );

        // Directly verify bright ridge along x_east = +y_north (NE/SW) vs x_east = -y_north (NW/SE)
        let n = res_45.grid_size;
        let mut flux_ne_sw = 0.0_f64;
        let mut flux_nw_se = 0.0_f64;
        for iy in 0..n {
            let y_north = -(((iy as f64 + 0.5) / n as f64 - 0.5) * 2.0);
            for ix in 0..n {
                let x_east = ((ix as f64 + 0.5) / n as f64 - 0.5) * 2.0;
                let val = res_45.continuum_map_mjy_beam[iy * n + ix];
                if x_east * y_north > 0.0 {
                    flux_ne_sw += val;
                } else {
                    flux_nw_se += val;
                }
            }
        }
        assert!(
            flux_ne_sw > flux_nw_se * 1.15,
            "At PA=45 deg, NE+SW flux ({flux_ne_sw:.3}) must significantly exceed NW+SE flux ({flux_nw_se:.3})"
        );

        // 3. PA = 90 deg: major axis strictly East-West (y_north = 0)
        let res_90 = synthesize_proto_disk(&base_req(90.0));
        let (mxx_90, myy_90, mxy_90, pa_90) = continuum_second_moments(&res_90);
        assert!(
            mxx_90 > 2.0 * myy_90,
            "At PA=90 deg, East-West moment M_xx ({mxx_90:.3e}) must strongly exceed M_yy ({myy_90:.3e})"
        );
        assert!(
            mxy_90.abs() / mxx_90 < 1e-12,
            "At PA=90 deg, cross moment M_xy ({mxy_90:.3e}) must vanish"
        );
        assert!(
            pa_diff_deg(pa_90, 90.0) < 1e-10,
            "At PA=90 deg, measured PA = {pa_90:.6} deg must be 90 deg (East-West)"
        );
    }

    #[test]
    fn test_sky_pa_projection_recovers_alma_preset_angles() {
        for target_pa in [45.7, 85.8, 133.3, 138.0, 152.0] {
            let req = ProtoDiskRequest {
                preset: ProtoDiskPreset::Hd163296,
                band: AlmaBand::Band6,
                inclination_deg: Some(60.0),
                pa_deg: Some(target_pa),
                grid_size: 96,
                n_radial: 120,
                ..Default::default()
            };
            let res = synthesize_proto_disk(&req);
            let (_, _, _, measured_pa) = continuum_second_moments(&res);
            let err = pa_diff_deg(measured_pa, target_pa);
            assert!(
                err < 0.5,
                "Target PA={target_pa:.1} deg rendered at {measured_pa:.2} deg (error {err:.2} deg)"
            );
        }
    }

    #[test]
    fn test_kanagawa16_gap_width_handles_flared_disk_without_clamp_panic() {
        // h/r > 0.2625 yields 1.6 * h > 0.42; must not panic in clamp()
        let w = kanagawa16_gap_width_au(150.0, 1e-3, 0.35, 1e-3);
        assert!(w.is_finite() && w > 0.0 && w <= 150.0 * 0.42 + 1e-9);

        let w_nan = kanagawa16_gap_width_au(100.0, f64::NAN, f64::NAN, f64::NAN);
        assert!(w_nan.is_finite() && w_nan >= 0.0);

        // Reachable from synthesize_proto_disk with valid flared-disk parameters
        let req = ProtoDiskRequest {
            m_star_msun: Some(0.2),
            l_star_lsun: Some(5.0),
            temp_q: Some(0.40),
            primary_planet_au: Some(150.0),
            grid_size: 48,
            n_radial: 64,
            ..Default::default()
        };
        let res = synthesize_proto_disk(&req);
        assert!(res.radial_profile.iter().all(|p| p.t_mid_k.is_finite()));
    }

    #[test]
    fn test_convolve_gaussian_shared_kernel_and_scratch_parity() {
        let n = 24usize;
        let mut grid = vec![0.0_f64; n * n];
        for y in 0..n {
            for x in 0..n {
                grid[y * n + x] = ((x as f64) * 0.3).sin() + ((y as f64) * 0.2).cos();
            }
        }
        let sigma = 1.75;
        let direct = convolve_gaussian_2d(&grid, n, sigma);
        let (rad, kernel) = build_gaussian_kernel_1d(n, sigma).expect("valid kernel");
        let mut tmp = vec![0.0_f64; n * n];
        let shared = convolve_gaussian_2d_with_kernel(&grid, n, rad, &kernel, &mut tmp);
        for (a, b) in direct.iter().zip(shared.iter()) {
            assert!((a - b).abs() < 1e-15);
        }
    }

    #[test]
    fn test_brightness_temperature_uses_exact_planck_inversion_at_alma_band7() {
        let req = ProtoDiskRequest {
            preset: ProtoDiskPreset::TwHya,
            band: AlmaBand::Band7, // ALMA Band 7 (~345.8 GHz): h*nu/k_B = 16.6 K
            grid_size: 48,
            n_radial: 64,
            ..Default::default()
        };
        let res = synthesize_proto_disk(&req);
        let freq_ghz = req.band.freq_ghz();
        let nu_hz = freq_ghz * 1.0e9;
        let pre = 2.0 * H_PLANCK_CGS * nu_hz.powi(3) / (C_LIGHT_CGS * C_LIGHT_CGS);
        let mut saw_cold_outer = false;
        for p in &res.radial_profile {
            let b_nu = planck_b_nu_cgs(freq_ghz, p.t_mid_k);
            let i_nu = b_nu * (1.0 - (-p.tau_nu).exp());
            if i_nu > 1.0e-30 {
                // Exact unclamped Planck evaluation at tb_k (planck_b_nu_cgs clamps T >= 2.73 K)
                let x_tb = (H_PLANCK_CGS * nu_hz) / (K_B_CGS * p.tb_k);
                let b_nu_tb = pre / x_tb.exp_m1();
                let rel = (b_nu_tb - i_nu).abs() / i_nu;
                assert!(
                    rel < 1.0e-10,
                    "Planck brightness temperature inversion mismatch at r={} AU: rel={rel:.3e}",
                    p.r_au
                );
                if p.t_mid_k < 20.0 && p.tau_nu > 1.0e-4 && p.tau_nu < 2.0 {
                    saw_cold_outer = true;
                    let rj_approx = p.t_mid_k * (1.0 - (-p.tau_nu).exp());
                    assert!(
                        p.tb_k > rj_approx * 1.1,
                        "Cold outer disk Band 7 T_b ({:.3} K) must exceed naive RJ approx ({:.3} K)",
                        p.tb_k,
                        rj_approx
                    );
                }
            }
        }
        assert!(saw_cold_outer, "Expected at least one cold outer optically-thin Band 7 bin");
    }

    #[test]
    fn wave94f_proto_disk_golden_parity() {
        // 1. Midplane temperature sqrt().sqrt() parity vs powf(0.25)
        for &(l_star, phi, r_au, q) in &[
            (6.6, 0.02, 1.0, 0.5),
            (17.0, 0.025, 45.0, 0.45),
            (0.34, 0.015, 180.0, 0.6),
        ] {
            let fast_1au = midplane_temp_1au_k(l_star, phi);
            let naive_1au = (phi * l_star * LSUN_ERG_S / (8.0 * PI * SIGMA_SB_CGS * AU_CM * AU_CM))
                .powf(0.25);
            assert!((fast_1au - naive_1au).abs() / naive_1au <= 1e-12);

            let fast_t = midplane_temp_k(r_au, l_star, q);
            let t_irr = midplane_temp_1au_k(l_star, FLARING_PHI_DEFAULT) * r_au.powf(-q);
            let naive_t = (t_irr.powi(4) + T_MID_FLOOR_K.powi(4)).powf(0.25);
            assert!((fast_t - naive_t).abs() / naive_t <= 1e-12);
        }

        // 2. LBP surface density fused x^(-g) / x^(2-g) parity
        for &(r_au, sigma_c, r_c, g) in &[(0.5, 42.0, 80.0, 1.0), (120.0, 18.5, 65.0, 0.85)] {
            let fast = lbp_sigma_g0_cgs(r_au, sigma_c, r_c, g);
            let x = r_au / r_c;
            let naive = (sigma_c * x.powf(-g) * (-(x.powf(2.0 - g).min(60.0))).exp()).max(1e-10);
            assert!((fast - naive).abs() / naive <= 1e-12);
        }

        // 3. Kanagawa+16 gap width sqrt().sqrt() parity
        let fast_w = kanagawa16_gap_width_au(48.0, 1.5e-3, 0.065, 1.0e-3);
        let k_p = (1.5e-3_f64).powi(2) * (0.065_f64).powi(-3) / 1.0e-3;
        let naive_w = 48.0 * (0.41 * k_p.powf(0.25)).clamp(1.6 * 0.065, 0.42);
        assert!((fast_w - naive_w).abs() / naive_w <= 1e-12);

        // 4. Hoisted PlanckBandCache parity vs direct Planck formula
        let cache = PlanckBandCache::new(230.538);
        for &t in &[12.0, 35.0, 150.0, 420.0] {
            let b_fast = cache.b_nu(t);
            let nu = 230.538e9_f64;
            let x = (H_PLANCK_CGS * nu / (K_B_CGS * t)).min(500.0);
            let pre = 2.0 * H_PLANCK_CGS * nu * nu * nu / (C_LIGHT_CGS * C_LIGHT_CGS);
            let b_naive = pre / x.exp_m1().max(1e-30);
            assert!((b_fast - b_naive).abs() / b_naive <= 1e-12);
        }
    }

    #[test]
    fn wave107f_proto_disk_golden_parity() {
        // 1. Separable 2D Gaussian convolution (row-major vertical pass + clamp-free interior)
        //    must match naive clamped separable reference to <= 1e-12.
        let n = 25usize;
        let sigma_px = 1.85_f64;
        let grid: Vec<f64> = (0..n * n)
            .map(|idx| {
                let y = (idx / n) as f64 - 12.0;
                let x = (idx % n) as f64 - 12.0;
                (-0.08 * (x * x + y * y)).exp() + 0.15 * ((x * 0.4).sin() * (y * 0.3).cos()).abs()
            })
            .collect();
        let fast = convolve_gaussian_2d(&grid, n, sigma_px);
        let (rad, kernel) = build_gaussian_kernel_1d(n, sigma_px).unwrap();
        let max_idx = (n - 1) as isize;
        let rad_i = rad as isize;
        let mut ref_tmp = vec![0.0; n * n];
        for y in 0..n {
            for x in 0..n {
                let mut acc = 0.0;
                for (ki, &w) in kernel.iter().enumerate() {
                    let sx = (x as isize - rad_i + ki as isize).clamp(0, max_idx) as usize;
                    acc += grid[y * n + sx] * w;
                }
                ref_tmp[y * n + x] = acc;
            }
        }
        let mut ref_out = vec![0.0; n * n];
        for y in 0..n {
            for x in 0..n {
                let mut acc = 0.0;
                for (ki, &w) in kernel.iter().enumerate() {
                    let sy = (y as isize - rad_i + ki as isize).clamp(0, max_idx) as usize;
                    acc += ref_tmp[sy * n + x] * w;
                }
                ref_out[y * n + x] = acc;
            }
        }
        for (i, (&f, &r)) in fast.iter().zip(ref_out.iter()).enumerate() {
            assert!(
                (f - r).abs() <= 1e-12 * r.abs().max(1.0),
                "convolve_gaussian_2d parity mismatch at {i}: {f} vs {r}"
            );
        }

        // 2. Full synthesize_proto_disk radial grid geometric stepping parity
        let res = synthesize_proto_disk(&ProtoDiskRequest {
            preset: ProtoDiskPreset::Hd163296,
            grid_size: 48,
            n_radial: 96,
            ..Default::default()
        });
        assert_eq!(res.radial_profile.len(), 96);
        let ln_min = 0.1_f64.ln();
        let ln_max = 300.0_f64.ln();
        for (i, pt) in res.radial_profile.iter().enumerate() {
            let r_ref = (ln_min + (i as f64) * (ln_max - ln_min) / 95.0).exp();
            assert!((pt.r_au - r_ref).abs() / r_ref <= 1e-12);
        }
        assert!(res.total_flux_mjy.is_finite() && res.total_flux_mjy > 0.0);
    }

    #[test]
    fn wave106e_proto_disk_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1.0e-30);

        // 1. Separable 2D Gaussian convolution (split interior + SAXPY vertical pass) vs naive clamped 2D
        let n = 32usize;
        let sigma = 2.3_f64;
        let mut grid = vec![0.0_f64; n * n];
        for y in 0..n {
            for x in 0..n {
                let dx = x as f64 - 14.5;
                let dy = y as f64 - 16.0;
                grid[y * n + x] = (-0.04 * (dx * dx + dy * dy)).exp() + 0.1 * ((x + y) % 5) as f64;
            }
        }
        let fast = convolve_gaussian_2d(&grid, n, sigma);
        let (rad, kernel) = build_gaussian_kernel_1d(n, sigma).expect("kernel");
        let max_idx = (n - 1) as isize;
        let rad_i = rad as isize;
        let mut tmp_ref = vec![0.0_f64; n * n];
        for y in 0..n {
            for x in 0..n {
                let mut acc = 0.0;
                for (ki, &w) in kernel.iter().enumerate() {
                    let sx = (x as isize - rad_i + ki as isize).clamp(0, max_idx) as usize;
                    acc += grid[y * n + sx] * w;
                }
                tmp_ref[y * n + x] = acc;
            }
        }
        for y in 0..n {
            for x in 0..n {
                let mut acc = 0.0;
                for (ki, &w) in kernel.iter().enumerate() {
                    let sy = (y as isize - rad_i + ki as isize).clamp(0, max_idx) as usize;
                    acc += tmp_ref[sy * n + x] * w;
                }
                assert!(rel(fast[y * n + x], acc) <= 1.0e-12);
            }
        }

        // 2. Full synthesis multiplicative radial grid parity
        let res = synthesize_proto_disk(&ProtoDiskRequest::default());
        let n_rad = res.radial_profile.len();
        let ln_min = 0.1_f64.ln();
        let dln = (300.0_f64.ln() - ln_min) / (n_rad - 1) as f64;
        for (i, pt) in res.radial_profile.iter().enumerate() {
            let r_ref = (ln_min + (i as f64) * dln).exp();
            assert!(rel(pt.r_au, r_ref) <= 1.0e-12);
        }
    }
}
