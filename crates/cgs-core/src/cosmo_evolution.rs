//! Multi-Snapshot Cosmological Assembly, Halo Gas-Cycle Evolution & Redshift
//! Time-Slider Engine (`z = 10 -> 0`) — Pure-Rust Core (Wave 61B, Issue #265).
//!
//! Implements physically grounded, deterministic, zero-NaN cosmological galaxy
//! and circumgalactic medium (CGM) evolution across cosmic time (`t in [0.47, 13.79] Gyr`):
//! - **Fakhouri, Ma & Boylan-Kolchin (2010)** mean dark matter halo mass accretion
//!   rate integrated across 90 cosmic-time steps (`z = 10.0 -> 0.0`), with Bryan &
//!   Norman (1998) virial radii `R_vir(z)`, circular velocities `V_vir(z)`, virial
//!   temperatures `T_vir(z)`, and dimensionless accretion rate `Gamma(z) = d ln M_vir / d ln a`.
//! - **Dekel & Birnboim (2006)** shock-heating transition (`M_shock ~ 10^11.8 M_sun`)
//!   governing smooth cold-stream vs. hot virial-shocked accretion fraction `f_cold(M_vir, z)`.
//! - **Coupled 5-Reservoir Multiphase Baryon-Cycle & Metal-Retention ODE**:
//!   simultaneously evolves cold ISM `M_ISM`, cool CGM `M_CGM,cool` (`10^4 - 10^5 K`),
//!   hot CGM `M_CGM,hot` (`> 10^5.5 K`), stellar mass `M_star` (with instantaneous
//!   recycling `R = 0.43`), SMBH mass `M_BH`, ejected IGM baryons `M_eject`, and
//!   **Peeples et al. (2014) / Tumlinson et al. (2017)** halo metal retention `f_Z(z)`.
//! - **Observational Benchmarks**: Speagle et al. (2014) & Popesso et al. (2023)
//!   Star-Forming Main Sequence (SFMS), evolving quenching threshold `sSFR < 0.2 / t_H(z)`,
//!   and Behroozi et al. (2019) / Moster et al. (2018) Stellar-to-Halo Mass Ratio (SHMR).
//! - **Safe Multi-Snapshot HDF5 Directory Auto-Scanner** (`scan_snapshot_sequence`):
//!   non-recursive 1-level scanner with path-traversal protection and bounded file limit
//!   detecting FIRE-2, TNG50/AREPO, SIMBA, and Gadget/SWIFT snapshot sequences.

use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::path::{Component, Path};
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Planck 2018 Flat Lambda-CDM Cosmological Constants
// ---------------------------------------------------------------------------

pub const COSMO_H0_KMS_MPC: f64 = 67.36;
pub const COSMO_OMEGA_M: f64 = 0.3153;
pub const COSMO_OMEGA_L: f64 = 1.0 - COSMO_OMEGA_M;
pub const COSMO_OMEGA_B: f64 = 0.0493;
pub const COSMO_F_BARYON: f64 = COSMO_OMEGA_B / COSMO_OMEGA_M; // ~0.15636
pub const COSMO_RECYCLING_R: f64 = 0.43;
pub const COSMO_METAL_YIELD_Y: f64 = 0.032; // Peeples+14 fiducial metal yield per locked-up M_star
pub const DEFAULT_LOG10_M_SHOCK: f64 = 11.8;
pub const COSMO_N_STEPS: usize = 90;
pub const COSMO_Z_START: f64 = 10.0;
pub const COSMO_Z_END: f64 = 0.0;

/// Gravitational constant G in kpc (km/s)^2 / M_sun.
const G_KPC_KMS2_MSUN: f64 = 4.300_917_27e-6;
/// H_0 in Gyr^-1: 67.36 km/s/Mpc = 0.0688894 Gyr^-1.
const H0_GYR_INV: f64 = COSMO_H0_KMS_MPC * 1.022_712_165e-3;
/// Conversion from kpc / (km/s) to Gyr.
const KPC_PER_KMS_TO_GYR: f64 = 0.977_792_22;
/// Maximum entries examined in a 1-level directory scan.
pub const MAX_SNAPSHOT_SCAN_ENTRIES: usize = 512;
/// Maximum matched snapshot records returned.
pub const MAX_SNAPSHOT_MATCHES: usize = 256;

// ---------------------------------------------------------------------------
// Cosmology & Virial Helper Functions
// ---------------------------------------------------------------------------

/// Dimensionless Hubble expansion factor `E(z) = H(z) / H_0`.
#[inline]
pub fn cosmo_e_z(z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    (COSMO_OMEGA_M * zp1 * zp1 * zp1 + COSMO_OMEGA_L).sqrt()
}

/// Hubble parameter `H(z)` in `Gyr^-1`.
#[inline]
pub fn hubble_gyr_inv(z: f64) -> f64 {
    H0_GYR_INV * cosmo_e_z(z)
}

/// Exact flat Lambda-CDM cosmic age `t_univ(z)` in Gyr (`z = 10 -> 0.472 Gyr`, `z = 0 -> 13.79 Gyr`).
#[inline]
pub fn cosmic_time_gyr(z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    let arg = (COSMO_OMEGA_L / (COSMO_OMEGA_M * zp1 * zp1 * zp1)).sqrt();
    let pref = 2.0 / (3.0 * H0_GYR_INV * COSMO_OMEGA_L.sqrt());
    pref * arg.asinh()
}

/// Exact inverse flat Lambda-CDM redshift `z(t)` for cosmic time `t` in Gyr.
#[inline]
pub fn redshift_from_cosmic_time_gyr(t_gyr: f64) -> f64 {
    let t_max = cosmic_time_gyr(0.0);
    let t = t_gyr.clamp(1.0e-4, t_max);
    let s = (1.5 * H0_GYR_INV * COSMO_OMEGA_L.sqrt() * t).sinh();
    let zp1_cubed = COSMO_OMEGA_L / (COSMO_OMEGA_M * s * s);
    (zp1_cubed.cbrt() - 1.0).max(0.0)
}

/// Bryan & Norman (1998) virial overdensity `Delta_vir(z)` relative to critical density.
#[inline]
pub fn bryan_norman_delta_vir(z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    let ez2 = COSMO_OMEGA_M * zp1 * zp1 * zp1 + COSMO_OMEGA_L;
    let omega_m_z = (COSMO_OMEGA_M * zp1 * zp1 * zp1) / ez2;
    let x = omega_m_z - 1.0;
    18.0 * std::f64::consts::PI * std::f64::consts::PI + 82.0 * x - 39.0 * x * x
}

const RHO_CRIT0_MSUN_KPC3: f64 =
    277.536_627 * (COSMO_H0_KMS_MPC / 100.0) * (COSMO_H0_KMS_MPC / 100.0);
const OMEGA_L_OVER_OMEGA_M: f64 = COSMO_OMEGA_L / COSMO_OMEGA_M;
const EIGHTEEN_PI_SQ: f64 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;

/// Exact inverse flat Lambda-CDM redshift `z(t)` using precomputed `t_max` and `1.5 * H0 * sqrt(Omega_L)`.
#[inline]
fn redshift_from_cosmic_time_cached(t_gyr: f64, t_max: f64, sinh_scale: f64) -> f64 {
    let t = t_gyr.clamp(1.0e-4, t_max);
    let s = (sinh_scale * t).sinh();
    let zp1_cubed = OMEGA_L_OVER_OMEGA_M / (s * s);
    (zp1_cubed.cbrt() - 1.0).max(0.0)
}

/// Critical density `rho_crit(z)` in `M_sun kpc^-3`.
#[inline]
pub fn rho_crit_msun_kpc3(z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    let ez2 = COSMO_OMEGA_M * zp1 * zp1 * zp1 + COSMO_OMEGA_L;
    RHO_CRIT0_MSUN_KPC3 * ez2
}

/// Virial radius `R_vir(M_vir, z)` in kpc.
#[inline]
pub fn virial_radius_kpc(m_vir_msun: f64, z: f64) -> f64 {
    let zp1 = (1.0 + z.max(0.0)).max(1.0);
    let om_zp1_3 = COSMO_OMEGA_M * zp1 * zp1 * zp1;
    let ez2 = om_zp1_3 + COSMO_OMEGA_L;
    let x = om_zp1_3 / ez2 - 1.0;
    let delta = EIGHTEEN_PI_SQ + 82.0 * x - 39.0 * x * x;
    let rho_c = RHO_CRIT0_MSUN_KPC3 * ez2;
    let vol = (3.0 * m_vir_msun.max(1.0)) / (4.0 * std::f64::consts::PI * delta * rho_c);
    vol.cbrt()
}

/// Virial circular velocity `V_vir = sqrt(G M_vir / R_vir)` in km/s.
#[inline]
pub fn virial_velocity_kms(m_vir_msun: f64, r_vir_kpc: f64) -> f64 {
    ((G_KPC_KMS2_MSUN * m_vir_msun.max(1.0)) / r_vir_kpc.max(1.0e-6)).sqrt()
}

/// Virial temperature `T_vir = mu m_p V_vir^2 / (2 k_B)` in K.
#[inline]
pub fn virial_temp_k(v_vir_kms: f64) -> f64 {
    crate::cosmology::virial_temperature_from_v_kms(v_vir_kms)
}

/// Fakhouri, Ma & Boylan-Kolchin (2010) Eq. (2) mean dark matter halo accretion rate in `M_sun / yr`.
#[inline]
pub fn fakhouri10_mdot_msun_yr(m_vir_msun: f64, z: f64) -> f64 {
    let m12 = (m_vir_msun / 1.0e12).max(1.0e-8);
    46.1 * m12.powf(1.1) * (1.0 + 1.11 * z.max(0.0)) * cosmo_e_z(z)
}

/// Dekel & Birnboim (2006) cold-stream accretion fraction `f_cold(M_vir, z) in (0, 1)`.
///
/// Below `M_shock ~ 10^11.8 M_sun`, accretion is cold-mode dominated (`f_cold -> 1`).
/// Above `M_shock`, a stable virial shock heats infalling gas (`f_cold -> 0`), except
/// at high redshift (`z > 1.8`) where narrow cold filaments penetrate hot halos up to
/// `M_stream(z)` (Dekel & Birnboim 2006 Fig. 7).
#[inline]
fn dekel_birnboim_high_z_boost(z: f64) -> f64 {
    let z_pos = z.max(0.0);
    // High-z cold-stream penetration shift above z ~ 1.8
    if z_pos > 1.5 {
        let dz = (z_pos - 1.5).min(6.0);
        let zr = z_pos * (1.0 / 2.2);
        0.34 * dz * (1.0 - (-(zr * zr)).exp())
    } else {
        0.0
    }
}

#[inline]
fn dekel_birnboim_f_cold_from_boost(log_m: f64, high_z_boost: f64, log10_m_shock: f64) -> f64 {
    let eff_log_m_shock = log10_m_shock + high_z_boost;
    let x = ((log_m - eff_log_m_shock) * (1.0 / 0.30)).clamp(-30.0, 30.0);
    1.0 / (1.0 + x.exp())
}

#[inline]
fn dekel_birnboim_f_cold_from_logm(log_m: f64, z: f64, log10_m_shock: f64) -> f64 {
    dekel_birnboim_f_cold_from_boost(log_m, dekel_birnboim_high_z_boost(z), log10_m_shock)
}

#[inline]
pub fn dekel_birnboim_f_cold(m_vir_msun: f64, z: f64, log10_m_shock: f64) -> f64 {
    dekel_birnboim_f_cold_from_logm(m_vir_msun.max(1.0).log10(), z, log10_m_shock)
}

/// Speagle et al. (2014) Eq. (28) Star-Forming Main Sequence `log10(SFR / [M_sun yr^-1])`.
#[inline]
pub fn speagle14_log10_sfr(log10_m_star: f64, t_univ_gyr: f64) -> f64 {
    let t = t_univ_gyr.clamp(0.3, 14.0);
    let m = log10_m_star.clamp(6.0, 12.5);
    (0.84 - 0.026 * t) * m - (6.51 - 0.11 * t)
}

/// Popesso et al. (2023) Eq. (10) bent Star-Forming Main Sequence `log10(SFR / [M_sun yr^-1])`.
#[inline]
pub fn popesso23_log10_sfr(log10_m_star: f64, t_univ_gyr: f64) -> f64 {
    let t = t_univ_gyr.clamp(0.3, 14.0);
    let m = log10_m_star.clamp(6.0, 12.5);
    let a0 = 2.693;
    let a1 = -0.186;
    let a2 = 10.85;
    let a3 = -0.0729;
    let a4 = 0.99;
    let log_m0 = a2 + a3 * t;
    let ratio_pow = 10.0_f64.powf((-a4 * (m - log_m0)).clamp(-12.0, 12.0));
    a0 + a1 * t - (1.0 + ratio_pow).log10()
}

/// Behroozi et al. (2019) / UniverseMachine-calibrated SHMR baryon conversion efficiency
/// `M_star / (f_b M_vir)` as a function of `(M_vir, z)`.
#[inline]
pub fn behroozi19_shmr_efficiency(m_vir_msun: f64, z: f64) -> f64 {
    let a = 1.0 / (1.0 + z.max(0.0));
    let nu = (-4.0 * a * a).exp();
    let log_m1 = 11.92 + (-0.28 * (a - 1.0) - 0.14 * z.min(6.0) * nu);
    let n_norm = 0.0365 * (1.0 - 0.05 * z.min(6.0) * 0.4).max(0.018);
    let beta = (1.38 - 0.06 * z.min(6.0)).max(0.95);
    let gamma = (0.61 + 0.04 * z.min(6.0)).min(0.90);
    let x = (m_vir_msun.max(1.0e6) / 10.0_f64.powf(log_m1)).clamp(1.0e-5, 1.0e5);
    let mstar_over_mvir = 2.0 * n_norm / (x.powf(-beta) + x.powf(gamma));
    (mstar_over_mvir / COSMO_F_BARYON).clamp(1.0e-4, 0.95)
}

/// Moster, Naab & White (2018) EMERGE SHMR baryon conversion efficiency `M_star / (f_b M_vir)`.
#[inline]
pub fn moster18_shmr_efficiency(m_vir_msun: f64, z: f64) -> f64 {
    let a = 1.0 / (1.0 + z.max(0.0));
    let log_m1 = 11.88 + 0.25 * (1.0 - a);
    let n_norm = 0.0345 - 0.008 * (1.0 - a);
    let beta = 1.45 - 0.20 * (1.0 - a);
    let gamma = 0.58 + 0.15 * (1.0 - a);
    let x = (m_vir_msun.max(1.0e6) / 10.0_f64.powf(log_m1)).clamp(1.0e-5, 1.0e5);
    let mstar_over_mvir = 2.0 * n_norm / (x.powf(-beta) + x.powf(gamma));
    (mstar_over_mvir / COSMO_F_BARYON).clamp(1.0e-4, 0.95)
}

// ---------------------------------------------------------------------------
// Curated Multi-Simulation Evolution Presets
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CosmoEvoPreset {
    Fire2M12iMw,
    Tng50MwSubhalo,
    SimbaAgnQuenched,
    DwarfFire2M11,
    ClusterBcg14,
}

impl CosmoEvoPreset {
    pub const ALL: [CosmoEvoPreset; 5] = [
        CosmoEvoPreset::Fire2M12iMw,
        CosmoEvoPreset::Tng50MwSubhalo,
        CosmoEvoPreset::SimbaAgnQuenched,
        CosmoEvoPreset::DwarfFire2M11,
        CosmoEvoPreset::ClusterBcg14,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Fire2M12iMw => "fire2_m12i_mw",
            Self::Tng50MwSubhalo => "tng50_mw_subhalo",
            Self::SimbaAgnQuenched => "simba_agn_quenched",
            Self::DwarfFire2M11 => "dwarf_fire2_m11",
            Self::ClusterBcg14 => "cluster_bcg_14",
        }
    }

    pub fn from_name(raw: &str) -> Option<Self> {
        let key = raw.trim().to_ascii_lowercase().replace('-', "_");
        match key.as_str() {
            "fire2_m12i_mw" | "fire2_mw" | "m12i" | "fire2" => Some(Self::Fire2M12iMw),
            "tng50_mw_subhalo" | "tng50_mw" | "tng50" => Some(Self::Tng50MwSubhalo),
            "simba_agn_quenched" | "simba_agn" | "simba" => Some(Self::SimbaAgnQuenched),
            "dwarf_fire2_m11" | "fire2_m11" | "m11" | "dwarf" => Some(Self::DwarfFire2M11),
            "cluster_bcg_14" | "cluster_bcg" | "cluster" | "bcg" => Some(Self::ClusterBcg14),
            _ => None,
        }
    }

    pub fn spec(self) -> CosmoEvoPresetSpec {
        match self {
            Self::Fire2M12iMw => CosmoEvoPresetSpec {
                id: self.id().to_string(),
                name: "FIRE-2 m12i Milky Way Analog".to_string(),
                suite: "FIRE-2 / GIZMO".to_string(),
                log10_m_vir_z0: 12.08, // 1.2e12 M_sun
                eta_m_norm: 1.85,
                agn_feedback_strength: 0.10,
                agn_eject_strength: 0.05,
                log10_m_shock: 11.80,
                burstiness: 0.58,
                t_dep_z0_gyr: 1.55,
                v_esc_wind_kms: 112.0,
                bh_seed_eff: 0.0008,
                tagline: "Bursty high-z star formation settling into a cold disk at z ~ 1 with high halo baryon retention.".to_string(),
                reference: "Hopkins et al. (2018, MNRAS 480, 800); Wetzel et al. (2016)".to_string(),
            },
            Self::Tng50MwSubhalo => CosmoEvoPresetSpec {
                id: self.id().to_string(),
                name: "IllustrisTNG TNG50-1 Milky Way".to_string(),
                suite: "IllustrisTNG / AREPO".to_string(),
                log10_m_vir_z0: 12.11, // 1.3e12 M_sun
                eta_m_norm: 2.10,
                agn_feedback_strength: 0.55,
                agn_eject_strength: 0.30,
                log10_m_shock: 11.80,
                burstiness: 0.14,
                t_dep_z0_gyr: 1.80,
                v_esc_wind_kms: 125.0,
                bh_seed_eff: 0.0018,
                tagline: "Smooth star-forming disk with kinetic SMBH feedback heating the inner CGM below z ~ 1.".to_string(),
                reference: "Nelson et al. (2019, ComAC 6, 2); Pillepich et al. (2019)".to_string(),
            },
            Self::SimbaAgnQuenched => CosmoEvoPresetSpec {
                id: self.id().to_string(),
                name: "SIMBA Massive Group / AGN Jet Quenched".to_string(),
                suite: "SIMBA / GIZMO".to_string(),
                log10_m_vir_z0: 12.70, // 5.0e12 M_sun
                eta_m_norm: 2.00,
                agn_feedback_strength: 1.55,
                agn_eject_strength: 1.75,
                log10_m_shock: 11.78,
                burstiness: 0.18,
                t_dep_z0_gyr: 1.30,
                v_esc_wind_kms: 145.0,
                bh_seed_eff: 0.0022,
                tagline: "Bipolar AGN jet heating quenches SFR by z ~ 1.2 and expels hot CGM baryons beyond the virial radius.".to_string(),
                reference: "Davé et al. (2019, MNRAS 486, 2827); Sorini et al. (2022)".to_string(),
            },
            Self::DwarfFire2M11 => CosmoEvoPresetSpec {
                id: self.id().to_string(),
                name: "FIRE-2 m11 Dwarf Galaxy".to_string(),
                suite: "FIRE-2 / GIZMO".to_string(),
                log10_m_vir_z0: 11.00, // 1.0e11 M_sun
                eta_m_norm: 3.10,
                agn_feedback_strength: 0.0,
                agn_eject_strength: 0.0,
                log10_m_shock: 11.80,
                burstiness: 0.72,
                t_dep_z0_gyr: 2.20,
                v_esc_wind_kms: 130.0,
                bh_seed_eff: 0.0002,
                tagline: "Pure cold-mode filament accretion with strong superwind mass loading and metal-poor CGM.".to_string(),
                reference: "Muratov et al. (2015, MNRAS 454, 2691); El-Badry et al. (2018)".to_string(),
            },
            Self::ClusterBcg14 => CosmoEvoPresetSpec {
                id: self.id().to_string(),
                name: "Massive Cluster BCG (10¹⁴ M☉)".to_string(),
                suite: "Cluster ICM / Radio-Mode AGN".to_string(),
                log10_m_vir_z0: 14.00, // 1.0e14 M_sun
                eta_m_norm: 0.90,
                agn_feedback_strength: 1.95,
                agn_eject_strength: 0.12,
                log10_m_shock: 11.80,
                burstiness: 0.15,
                t_dep_z0_gyr: 0.75,
                v_esc_wind_kms: 105.0,
                bh_seed_eff: 0.0014,
                tagline: "Early z ~ 3 starburst followed by virial shock heating, radio-mode AGN quenching, and hot X-ray ICM.".to_string(),
                reference: "Dekel & Birnboim (2006); Weinberger et al. (2017); McNamara & Nulsen (2012)".to_string(),
            },
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmoEvoPresetSpec {
    pub id: String,
    pub name: String,
    pub suite: String,
    pub log10_m_vir_z0: f64,
    pub eta_m_norm: f64,
    pub agn_feedback_strength: f64,
    pub agn_eject_strength: f64,
    pub log10_m_shock: f64,
    pub burstiness: f64,
    pub t_dep_z0_gyr: f64,
    pub v_esc_wind_kms: f64,
    pub bh_seed_eff: f64,
    pub tagline: String,
    pub reference: String,
}

// ---------------------------------------------------------------------------
// Request & Output Data Structures
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmoEvoRequest {
    pub preset: CosmoEvoPreset,
    /// Optional override for target `z = 0` halo virial mass `log10(M_vir,0 / M_sun)` in `[9.8, 15.0]`.
    pub log10_m_vir_z0: Option<f64>,
    /// Optional override for stellar wind mass-loading normalization `eta_M(150 km/s)` in `[0.2, 12.0]`.
    pub eta_m_norm: Option<f64>,
    /// Optional override for preventative AGN kinetic/radio feedback strength in `[0.0, 3.5]`.
    pub agn_feedback_strength: Option<f64>,
    /// Optional override for Dekel & Birnboim shock mass `log10(M_shock / M_sun)` in `[11.2, 12.4]`.
    pub log10_m_shock: Option<f64>,
    /// Optional override for high-z star-formation burstiness amplitude in `[0.0, 1.0]`.
    pub burstiness: Option<f64>,
    /// Optional override for AGN hot-CGM ejection efficiency in `[0.0, 3.0]`.
    pub agn_eject_strength: Option<f64>,
}

impl Default for CosmoEvoRequest {
    fn default() -> Self {
        Self {
            preset: CosmoEvoPreset::Fire2M12iMw,
            log10_m_vir_z0: None,
            eta_m_norm: None,
            agn_feedback_strength: None,
            log10_m_shock: None,
            burstiness: None,
            agn_eject_strength: None,
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmoEvoStep {
    pub step_idx: usize,
    pub z: f64,
    pub t_univ_gyr: f64,
    pub lookback_gyr: f64,
    pub t_hubble_gyr: f64,
    pub m_vir_msun: f64,
    pub log10_m_vir: f64,
    pub r_vir_kpc: f64,
    pub v_vir_kms: f64,
    pub t_vir_k: f64,
    pub log10_t_vir_k: f64,
    pub mdot_vir_msun_yr: f64,
    pub gamma_acc: f64,
    pub f_cold: f64,
    pub mdot_cold_msun_yr: f64,
    pub mdot_hot_msun_yr: f64,
    pub m_ism_msun: f64,
    pub m_cgm_cool_msun: f64,
    pub m_cgm_hot_msun: f64,
    pub m_star_msun: f64,
    pub m_bh_msun: f64,
    pub m_eject_msun: f64,
    pub log10_m_ism: f64,
    pub log10_m_cgm_cool: f64,
    pub log10_m_cgm_hot: f64,
    pub log10_m_star: f64,
    pub log10_m_bh: f64,
    pub log10_m_eject: f64,
    pub f_ism: f64,
    pub f_cgm_cool: f64,
    pub f_cgm_hot: f64,
    pub f_star: f64,
    pub f_eject: f64,
    pub f_baryon_halo_over_fb: f64,
    pub baryon_closure_ratio: f64,
    pub sfr_msun_yr: f64,
    pub ssfr_gyr_inv: f64,
    pub sfms_speagle14_sfr: f64,
    pub sfms_popesso23_sfr: f64,
    pub delta_log_ssfr_s14: f64,
    pub is_quenched: bool,
    pub shmr_fstar: f64,
    pub shmr_behroozi19: f64,
    pub shmr_moster18: f64,
    pub eta_m_eff: f64,
    pub agn_suppression: f64,
    pub f_z_retained: f64,
    pub f_z_stars: f64,
    pub f_z_ism: f64,
    pub f_z_cgm: f64,
    pub f_z_lost: f64,
    pub z_cgm_solar: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ShmrBenchmarkCurvePoint {
    pub log10_m_vir: f64,
    pub behroozi19_z0: f64,
    pub behroozi19_z2: f64,
    pub moster18_z0: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PresetComparisonRow {
    pub preset_id: String,
    pub name: String,
    pub suite: String,
    pub log10_m_vir_z0: f64,
    pub log10_m_star_z0: f64,
    pub sfr_z0: f64,
    pub ssfr_z0_gyr_inv: f64,
    pub z_quench: Option<f64>,
    pub f_cold_z0: f64,
    pub f_baryon_halo_over_fb: f64,
    pub f_cgm_hot_z0: f64,
    pub f_z_retained_z0: f64,
    pub shmr_z0: f64,
    pub log10_m_bh_z0: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Peeples14ReferenceBudget {
    pub label: String,
    pub f_z_stars: f64,
    pub f_z_ism_dust: f64,
    pub f_z_cgm: f64,
    pub f_z_lost: f64,
    pub f_z_retained_total: f64,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmoEvoBibtexRef {
    pub key: String,
    pub citation: String,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmoEvoResult {
    pub preset_id: String,
    pub preset_name: String,
    pub suite: String,
    pub target_log10_m_vir_z0: f64,
    pub actual_log10_m_vir_z0: f64,
    pub eta_m_norm: f64,
    pub agn_feedback_strength: f64,
    pub agn_eject_strength: f64,
    pub log10_m_shock: f64,
    pub burstiness: f64,
    pub cosmic_f_baryon: f64,
    pub recycling_fraction_r: f64,
    pub z_shock_crossing: Option<f64>,
    pub z_quench: Option<f64>,
    pub peak_sfr_msun_yr: f64,
    pub z_peak_sfr: f64,
    pub final_m_vir_msun: f64,
    pub final_m_star_msun: f64,
    pub final_sfr_msun_yr: f64,
    pub final_f_cold: f64,
    pub final_f_baryon_halo_over_fb: f64,
    pub final_f_z_retained: f64,
    pub max_baryon_conservation_err: f64,
    pub steps: Vec<CosmoEvoStep>,
    pub shmr_curve: Vec<ShmrBenchmarkCurvePoint>,
    pub peeples14_budget: Peeples14ReferenceBudget,
    pub preset_comparison: Vec<PresetComparisonRow>,
    pub elapsed_ms: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmoEvoBenchmarksBundle {
    pub presets: Vec<CosmoEvoPresetSpec>,
    pub preset_comparison: Vec<PresetComparisonRow>,
    pub shmr_curve: Vec<ShmrBenchmarkCurvePoint>,
    pub peeples14_budget: Peeples14ReferenceBudget,
    pub bibtex_refs: Vec<CosmoEvoBibtexRef>,
}

// ---------------------------------------------------------------------------
// Multi-Snapshot HDF5 Directory Auto-Scanner
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotSequenceEntry {
    pub epoch_order: usize,
    pub snap_num: u32,
    pub filename: String,
    pub is_dir: bool,
    pub size_mb: f64,
    pub format_guess: String,
    pub approx_z: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SnapshotScanResult {
    pub directory: String,
    pub total_scanned: usize,
    pub matched_count: usize,
    pub truncated: bool,
    pub detected_suite: String,
    pub total_size_mb: f64,
    pub entries: Vec<SnapshotSequenceEntry>,
}

// ---------------------------------------------------------------------------
// Core Integrator Implementation
// ---------------------------------------------------------------------------

fn build_cosmic_time_grid(n_steps: usize) -> Vec<(f64, f64)> {
    let n = n_steps.max(10);
    let t_start = cosmic_time_gyr(COSMO_Z_START);
    let t_end = cosmic_time_gyr(COSMO_Z_END);
    let sinh_scale = 1.5 * H0_GYR_INV * COSMO_OMEGA_L.sqrt();
    let mut grid = Vec::with_capacity(n);
    // Smoothly stretched cosmic-time grid: denser at high-z (z=10->2) while still
    // covering late cosmic epochs cleanly, hitting exact z=10.0 and z=0.0 endpoints.
    let p = 1.35;
    let inv_n_minus_1 = 1.0 / ((n - 1) as f64);
    for i in 0..n {
        let u = (i as f64) * inv_n_minus_1;
        let t = t_start + (t_end - t_start) * u.powf(p);
        let z = if i == 0 {
            COSMO_Z_START
        } else if i + 1 == n {
            COSMO_Z_END
        } else {
            redshift_from_cosmic_time_cached(t, t_end, sinh_scale)
        };
        grid.push((t, z));
    }
    grid
}

const RK4_SUBSTEPS: usize = 12;
const ODE_SUBSTEPS: usize = 20;

#[derive(Clone, Copy)]
struct OdeSubstepBg {
    r_vir_pref: f64,
    high_z_boost: f64,
    zp1_neg082: f64,
    settle_burst: f64,
}

struct CosmoBackgroundTables {
    t_z0: f64,
    grid: Vec<(f64, f64)>,
    rk4_steps: Vec<(f64, [(f64, f64); RK4_SUBSTEPS])>,
    ode_substeps: Vec<[OdeSubstepBg; ODE_SUBSTEPS]>,
}

fn cosmo_background_tables() -> &'static CosmoBackgroundTables {
    static BG: OnceLock<CosmoBackgroundTables> = OnceLock::new();
    BG.get_or_init(|| {
        let grid = build_cosmic_time_grid(COSMO_N_STEPS);
        let t_z0 = cosmic_time_gyr(0.0);
        let sinh_scale = 1.5 * H0_GYR_INV * COSMO_OMEGA_L.sqrt();
        let fakhouri_z_coeff = |z: f64| -> f64 {
            46.1e9 * (1.0 + 1.11 * z.max(0.0)) * cosmo_e_z(z)
        };

        let n_intervals = grid.len().saturating_sub(1);
        let mut rk4_steps = Vec::with_capacity(n_intervals);
        let mut ode_substeps = Vec::with_capacity(n_intervals);
        let inv_ode = 1.0 / (ODE_SUBSTEPS as f64);

        for i in 0..n_intervals {
            let t_lo = grid[i].0;
            let t_hi = grid[i + 1].0;
            let dt = (t_hi - t_lo) / (RK4_SUBSTEPS as f64);
            let half_dt = 0.5 * dt;

            let z_start = redshift_from_cosmic_time_cached(t_hi, t_z0, sinh_scale);
            let zf_start = fakhouri_z_coeff(z_start);
            let mut sub_rk4 = [(0.0_f64, 0.0_f64); RK4_SUBSTEPS];
            for (s, slot) in sub_rk4.iter_mut().enumerate() {
                let t1 = t_hi - (s as f64) * dt;
                let zm = redshift_from_cosmic_time_cached(t1 - half_dt, t_z0, sinh_scale);
                let z2 = redshift_from_cosmic_time_cached(t1 - dt, t_z0, sinh_scale);
                *slot = (fakhouri_z_coeff(zm), fakhouri_z_coeff(z2));
            }
            rk4_steps.push((zf_start, sub_rk4));

            let dt_span = t_hi - t_lo;
            let mut sub_ode = [OdeSubstepBg {
                r_vir_pref: 0.0,
                high_z_boost: 0.0,
                zp1_neg082: 0.0,
                settle_burst: 0.0,
            }; ODE_SUBSTEPS];
            for (s, slot) in sub_ode.iter_mut().enumerate() {
                let frac = (s as f64 + 0.5) * inv_ode;
                let t_mid = t_lo + dt_span * frac;
                let z_mid = redshift_from_cosmic_time_cached(t_mid, t_z0, sinh_scale);

                let zp1 = (1.0 + z_mid.max(0.0)).max(1.0);
                let om_zp1_3 = COSMO_OMEGA_M * zp1 * zp1 * zp1;
                let ez2 = om_zp1_3 + COSMO_OMEGA_L;
                let x = om_zp1_3 / ez2 - 1.0;
                let delta = EIGHTEEN_PI_SQ + 82.0 * x - 39.0 * x * x;
                let rho_c = RHO_CRIT0_MSUN_KPC3 * ez2;
                let r_vir_pref =
                    (3.0 / (4.0 * std::f64::consts::PI * delta * rho_c)).cbrt();

                let high_z_boost = dekel_birnboim_high_z_boost(z_mid);
                let zp1_neg082 = (1.0 + z_mid).powf(-0.82);
                let settle = 1.0 / (1.0 + (-(z_mid - 1.1) * (1.0 / 0.35)).exp());
                let burst_wave =
                    0.65 * (5.2 * t_mid).sin() + 0.35 * (11.7 * t_mid + 0.9).cos();

                *slot = OdeSubstepBg {
                    r_vir_pref,
                    high_z_boost,
                    zp1_neg082,
                    settle_burst: settle * burst_wave,
                };
            }
            ode_substeps.push(sub_ode);
        }

        CosmoBackgroundTables {
            t_z0,
            grid,
            rk4_steps,
            ode_substeps,
        }
    })
}

/// Integrate Fakhouri, Ma & Boylan-Kolchin (2010) dark matter halo mass accretion
/// backward from `M_vir,0` at `z = 0` to `z = 10` using RK4 sub-stepping and cached
/// cosmological background coefficients so `M_vir(z)` is strictly monotonic and hits
/// `M_vir,0` to `< 1e-6`.
fn integrate_halo_assembly_history_cached(m_vir_z0: f64, bg: &CosmoBackgroundTables) -> Vec<f64> {
    let n = bg.grid.len();
    let mut masses = vec![m_vir_z0; n];

    for i in (0..(n - 1)).rev() {
        let t_hi = bg.grid[i + 1].0;
        let t_lo = bg.grid[i].0;
        let dt = (t_hi - t_lo) / (RK4_SUBSTEPS as f64); // positive Gyr
        let half_dt = 0.5 * dt;
        let sixth_dt = dt * (1.0 / 6.0);
        let mut m = masses[i + 1];

        let (zf_start, ref sub_rk4) = bg.rk4_steps[i];
        let mut zf1 = zf_start;

        for &(zfm, zf2) in sub_rk4 {
            // Convert M_sun/yr -> M_sun/Gyr (factor 1e9 already folded into zf*)
            let k1 = zf1 * (m * 1.0e-12).max(1.0e-8).powf(1.1);
            let m2 = (m - half_dt * k1).max(1.0e5);
            let k2 = zfm * (m2 * 1.0e-12).max(1.0e-8).powf(1.1);
            let m3 = (m - half_dt * k2).max(1.0e5);
            let k3 = zfm * (m3 * 1.0e-12).max(1.0e-8).powf(1.1);
            let m4 = (m - dt * k3).max(1.0e5);
            let k4 = zf2 * (m4 * 1.0e-12).max(1.0e-8).powf(1.1);

            let dm = sixth_dt * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
            // Enforce strict monotonic increase forward in time (decrease backward)
            m = (m - dm).max(1.0e5).min(m * 0.9999);
            zf1 = zf2;
        }
        masses[i] = m;
    }
    masses
}

struct ResolvedCosmoParams {
    preset: CosmoEvoPreset,
    spec: CosmoEvoPresetSpec,
    log10_m_vir_z0: f64,
    eta_m_norm: f64,
    agn_feedback_strength: f64,
    agn_eject_strength: f64,
    log10_m_shock: f64,
    burstiness: f64,
}

fn resolve_params(req: &CosmoEvoRequest) -> ResolvedCosmoParams {
    let spec = req.preset.spec();
    ResolvedCosmoParams {
        preset: req.preset,
        log10_m_vir_z0: req
            .log10_m_vir_z0
            .filter(|v| v.is_finite())
            .unwrap_or(spec.log10_m_vir_z0)
            .clamp(9.8, 15.0),
        eta_m_norm: req
            .eta_m_norm
            .filter(|v| v.is_finite())
            .unwrap_or(spec.eta_m_norm)
            .clamp(0.2, 12.0),
        agn_feedback_strength: req
            .agn_feedback_strength
            .filter(|v| v.is_finite())
            .unwrap_or(spec.agn_feedback_strength)
            .clamp(0.0, 3.5),
        agn_eject_strength: req
            .agn_eject_strength
            .filter(|v| v.is_finite())
            .unwrap_or(spec.agn_eject_strength)
            .clamp(0.0, 3.0),
        log10_m_shock: req
            .log10_m_shock
            .filter(|v| v.is_finite())
            .unwrap_or(spec.log10_m_shock)
            .clamp(11.2, 12.4),
        burstiness: req
            .burstiness
            .filter(|v| v.is_finite())
            .unwrap_or(spec.burstiness)
            .clamp(0.0, 1.0),
        spec,
    }
}

fn simulate_single_history(p: &ResolvedCosmoParams) -> (Vec<CosmoEvoStep>, Option<f64>, Option<f64>, f64) {
    let bg = cosmo_background_tables();
    let grid = &bg.grid;
    let t_z0 = bg.t_z0;
    let m_vir_target = 10.0_f64.powf(p.log10_m_vir_z0);
    let m_vir_track = integrate_halo_assembly_history_cached(m_vir_target, bg);

    // Initialize baryon reservoirs at z = 10 with exact closure sum = f_b * M_vir(0)
    let b0 = COSMO_F_BARYON * m_vir_track[0];
    let mut m_star = 0.015 * b0;
    let mut m_ism = 0.365 * b0;
    let mut m_cgm_cool = 0.470 * b0;
    let mut m_cgm_hot = 0.100 * b0;
    let mut m_eject = 0.050 * b0;
    let mut m_bh = (1.0e-4 * m_star).max(1.0e4);

    // Initialize metal reservoirs consistently (early Pop III / initial enrichment)
    let z_init_floor = 1.0e-4;
    let mut mz_star = m_star * z_init_floor;
    let mut mz_ism = m_ism * (2.0 * z_init_floor);
    let mut mz_cgm_cool = m_cgm_cool * (0.5 * z_init_floor);
    let mut mz_cgm_hot = m_cgm_hot * (0.4 * z_init_floor);
    let mut mz_eject = m_eject * (0.5 * z_init_floor);
    let mut mz_produced = mz_star + mz_ism + mz_cgm_cool + mz_cgm_hot + mz_eject;

    let mut steps = Vec::with_capacity(COSMO_N_STEPS);
    let mut z_shock_crossing: Option<f64> = None;
    let mut max_baryon_err: f64 = 0.0;

    // Helper closure to compute instantaneous diagnostics & rates at state
    let eval_step_diagnostics = |idx: usize,
                                 t_gyr: f64,
                                 z: f64,
                                 m_vir: f64,
                                 m_ism: f64,
                                 m_cgm_cool: f64,
                                 m_cgm_hot: f64,
                                 m_star: f64,
                                 m_bh: f64,
                                 m_eject: f64,
                                 mz_star: f64,
                                 mz_ism: f64,
                                 mz_cgm_cool: f64,
                                 mz_cgm_hot: f64,
                                 mz_produced: f64,
                                 sfr_msun_yr: f64,
                                 eta_m_eff: f64,
                                 agn_suppression: f64| -> CosmoEvoStep {
        let hz = hubble_gyr_inv(z);
        let t_h = 1.0 / hz;
        let r_vir = virial_radius_kpc(m_vir, z);
        let v_vir = virial_velocity_kms(m_vir, r_vir);
        let t_vir = virial_temp_k(v_vir);
        let mdot_vir_yr = fakhouri10_mdot_msun_yr(m_vir, z);
        let gamma_acc = (mdot_vir_yr * 1.0e9) / (m_vir.max(1.0) * hz);
        let f_cold = dekel_birnboim_f_cold(m_vir, z, p.log10_m_shock);
        let mdot_b_yr = COSMO_F_BARYON * mdot_vir_yr;
        let mdot_cold_yr = f_cold * mdot_b_yr;
        let mdot_hot_yr = (1.0 - f_cold) * mdot_b_yr;

        let fb_mvir = (COSMO_F_BARYON * m_vir).max(1.0);
        let inv_fb_mvir = 1.0 / fb_mvir;
        let total_b = m_ism + m_cgm_cool + m_cgm_hot + m_star + m_eject;
        let closure = total_b * inv_fb_mvir;
        let halo_b = m_ism + m_cgm_cool + m_cgm_hot + m_star;

        let log_m_star = m_star.max(1.0).log10();
        let inv_m_star = 1.0 / m_star.max(1.0);
        let ssfr_gyr = (sfr_msun_yr * 1.0e9) * inv_m_star;
        let sfms_s14 = 10.0_f64.powf(speagle14_log10_sfr(log_m_star, t_gyr));
        let sfms_p23 = 10.0_f64.powf(popesso23_log10_sfr(log_m_star, t_gyr));
        let ssfr_s14_gyr = (sfms_s14 * 1.0e9) * inv_m_star;
        let delta_log_ssfr =
            (ssfr_gyr.max(1.0e-6)).log10() - (ssfr_s14_gyr.max(1.0e-6)).log10();
        let is_quenched = ssfr_gyr < (0.2 / t_h);

        let shmr_fstar = (m_star * inv_fb_mvir).clamp(1.0e-5, 1.0);
        let shmr_b19 = behroozi19_shmr_efficiency(m_vir, z);
        let shmr_m18 = moster18_shmr_efficiency(m_vir, z);

        let inv_mz_prod = 1.0 / mz_produced.max(1.0e-6);
        let mz_cgm = mz_cgm_cool + mz_cgm_hot;
        let f_z_stars = (mz_star * inv_mz_prod).clamp(0.0, 1.0);
        let f_z_ism = (mz_ism * inv_mz_prod).clamp(0.0, 1.0);
        let f_z_cgm = (mz_cgm * inv_mz_prod).clamp(0.0, 1.0);
        let f_z_retained = (f_z_stars + f_z_ism + f_z_cgm).clamp(0.0, 1.0);
        let f_z_lost = (1.0 - f_z_retained).clamp(0.0, 1.0);
        let z_cgm_solar = ((mz_cgm / (m_cgm_cool + m_cgm_hot).max(1.0))
            / crate::cosmology::Z_SOLAR_ASPLUND09_PHOTOSPHERIC)
            .clamp(1.0e-4, 5.0);

        CosmoEvoStep {
            step_idx: idx,
            z,
            t_univ_gyr: t_gyr,
            lookback_gyr: (t_z0 - t_gyr).max(0.0),
            t_hubble_gyr: t_h,
            m_vir_msun: m_vir,
            log10_m_vir: m_vir.max(1.0).log10(),
            r_vir_kpc: r_vir,
            v_vir_kms: v_vir,
            t_vir_k: t_vir,
            log10_t_vir_k: t_vir.max(10.0).log10(),
            mdot_vir_msun_yr: mdot_vir_yr,
            gamma_acc,
            f_cold,
            mdot_cold_msun_yr: mdot_cold_yr,
            mdot_hot_msun_yr: mdot_hot_yr,
            m_ism_msun: m_ism,
            m_cgm_cool_msun: m_cgm_cool,
            m_cgm_hot_msun: m_cgm_hot,
            m_star_msun: m_star,
            m_bh_msun: m_bh,
            m_eject_msun: m_eject,
            log10_m_ism: m_ism.max(1.0).log10(),
            log10_m_cgm_cool: m_cgm_cool.max(1.0).log10(),
            log10_m_cgm_hot: m_cgm_hot.max(1.0).log10(),
            log10_m_star: log_m_star,
            log10_m_bh: m_bh.max(1.0).log10(),
            log10_m_eject: m_eject.max(1.0).log10(),
            f_ism: (m_ism * inv_fb_mvir).clamp(0.0, 1.0),
            f_cgm_cool: (m_cgm_cool * inv_fb_mvir).clamp(0.0, 1.0),
            f_cgm_hot: (m_cgm_hot * inv_fb_mvir).clamp(0.0, 1.0),
            f_star: (m_star * inv_fb_mvir).clamp(0.0, 1.0),
            f_eject: (m_eject * inv_fb_mvir).clamp(0.0, 1.0),
            f_baryon_halo_over_fb: (halo_b * inv_fb_mvir).clamp(0.0, 1.05),
            baryon_closure_ratio: closure,
            sfr_msun_yr,
            ssfr_gyr_inv: ssfr_gyr,
            sfms_speagle14_sfr: sfms_s14,
            sfms_popesso23_sfr: sfms_p23,
            delta_log_ssfr_s14: delta_log_ssfr,
            is_quenched,
            shmr_fstar,
            shmr_behroozi19: shmr_b19,
            shmr_moster18: shmr_m18,
            eta_m_eff,
            agn_suppression,
            f_z_retained,
            f_z_stars,
            f_z_ism,
            f_z_cgm,
            f_z_lost,
            z_cgm_solar,
        }
    };

    // Instantaneous rates using precomputed (1+z)^(-0.82) and settle*burst_wave factors
    let compute_rates_from_bg =
        |zp1_neg082: f64, settle_burst: f64, v_vir: f64, log_m_vir: f64, m_ism: f64, log_mbh: f64|
         -> (f64, f64, f64, f64) {
            let t_dep = p.spec.t_dep_z0_gyr * zp1_neg082;
            let burst_factor = (1.0 + p.burstiness * settle_burst).clamp(0.32, 2.15);

            // AGN kinetic / radio-mode activation once M_BH crosses ~10^7.15 M_sun & halo nears M_shock
            let bh_gate = 1.0 / (1.0 + (-(log_mbh - 7.15) * (1.0 / 0.28)).exp());
            let halo_gate =
                1.0 / (1.0 + (-(log_m_vir - (p.log10_m_shock - 0.22)) * (1.0 / 0.26)).exp());
            let agn_active = p.agn_feedback_strength * bh_gate * halo_gate;
            let agn_sq = agn_active * agn_active;
            let agn_suppression = 1.0 / (1.0 + 5.5 * agn_active + 14.0 * agn_sq);

            // Star formation rate in M_sun / yr (ISM gas divided by depletion time; AGN turbulence/X-ray suppression)
            let ism_agn_mod = 1.0 / (1.0 + 3.2 * agn_sq);
            let sfr_gyr = (m_ism / t_dep.max(0.08)) * burst_factor * ism_agn_mod;
            let sfr_yr = (sfr_gyr * 1.0e-9).max(1.0e-5);

            // Muratov+15 / FIRE-2 wind mass-loading scaling with V_vir
            let eta_m = (p.eta_m_norm * (v_vir * (1.0 / 150.0)).powf(-1.75)).clamp(0.15, 32.0);
            (sfr_yr, eta_m, agn_active, agn_suppression)
        };

    let compute_rates = |t_gyr: f64, z: f64, m_vir: f64, m_ism: f64, m_bh: f64| -> (f64, f64, f64, f64) {
        let r_vir = virial_radius_kpc(m_vir, z);
        let v_vir = virial_velocity_kms(m_vir, r_vir);
        let zp1_neg082 = (1.0 + z).powf(-0.82);
        let settle = 1.0 / (1.0 + (-(z - 1.1) * (1.0 / 0.35)).exp());
        let burst_wave = 0.65 * (5.2 * t_gyr).sin() + 0.35 * (11.7 * t_gyr + 0.9).cos();
        compute_rates_from_bg(
            zp1_neg082,
            settle * burst_wave,
            v_vir,
            m_vir.max(1.0).log10(),
            m_ism,
            m_bh.max(1.0e4).log10(),
        )
    };

    let (sfr0, eta0, _agn0, agn_sup0) = compute_rates(grid[0].0, grid[0].1, m_vir_track[0], m_ism, m_bh);
    let step0 = eval_step_diagnostics(
        0,
        grid[0].0,
        grid[0].1,
        m_vir_track[0],
        m_ism,
        m_cgm_cool,
        m_cgm_hot,
        m_star,
        m_bh,
        m_eject,
        mz_star,
        mz_ism,
        mz_cgm_cool,
        mz_cgm_hot,
        mz_produced,
        sfr0,
        eta0,
        agn_sup0,
    );
    max_baryon_err = max_baryon_err.max((step0.baryon_closure_ratio - 1.0).abs());
    steps.push(step0);

    let inv_ode_substeps = 1.0 / (ODE_SUBSTEPS as f64);
    let inv_m_115 = 1.0 / 10.0_f64.powf(11.5);
    let inv_v_esc_wind = 1.0 / p.spec.v_esc_wind_kms.max(30.0);
    let agn_ism_eject_fac = 1.4 * (0.35 + 0.65 * p.agn_eject_strength);
    let bh_hot_fac = 4.0e-5 * (1.0 + 0.5 * p.agn_feedback_strength);
    let inv_salpeter_gyr = 1.0 / 0.045;

    for i in 0..(COSMO_N_STEPS - 1) {
        let t_a = grid[i].0;
        let t_b = grid[i + 1].0;
        let m_a = m_vir_track[i];
        let m_b = m_vir_track[i + 1];
        let dt_span = t_b - t_a;
        let dm_span = m_b - m_a;
        let dt_sub = dt_span * inv_ode_substeps;
        let dm_vir_sub = dm_span * inv_ode_substeps; // guarantees exact delta(f_b M_vir)
        let db_in = COSMO_F_BARYON * dm_vir_sub.max(0.0);
        let dt_over_salpeter = dt_sub * inv_salpeter_gyr;
        let sub_bgs = &bg.ode_substeps[i];

        for (s, sub_bg) in sub_bgs.iter().enumerate() {
            let frac = (s as f64 + 0.5) * inv_ode_substeps;
            let m_vir_mid = m_a + dm_span * frac;

            let r_vir = m_vir_mid.max(1.0).cbrt() * sub_bg.r_vir_pref;
            let v_vir = virial_velocity_kms(m_vir_mid, r_vir);
            let t_dyn = (r_vir / v_vir.max(5.0)) * KPC_PER_KMS_TO_GYR;
            let log_m_vir = m_vir_mid.max(1.0).log10();
            let log_mbh = m_bh.max(1.0e4).log10();

            let f_cold =
                dekel_birnboim_f_cold_from_boost(log_m_vir, sub_bg.high_z_boost, p.log10_m_shock);

            let (sfr_yr, eta_m, agn_active, agn_supp) = compute_rates_from_bg(
                sub_bg.zp1_neg082,
                sub_bg.settle_burst,
                v_vir,
                log_m_vir,
                m_ism,
                log_mbh,
            );
            let sfr_gyr = sfr_yr * 1.0e9;

            // Current metallicities (clamped safely)
            let z_ism = (mz_ism / m_ism.max(1.0)).clamp(0.0, 0.20);
            let z_cool = (mz_cgm_cool / m_cgm_cool.max(1.0)).clamp(0.0, 0.20);
            let z_hot = (mz_cgm_hot / m_cgm_hot.max(1.0)).clamp(0.0, 0.20);
            let z_ej = (mz_eject / m_eject.max(1.0)).clamp(0.0, 0.20);
            let z_igm_in = 1.0e-4; // nearly pristine cosmological IGM inflow

            // 1. Cosmological inflow (cold streams + hot virial-shocked inflow)
            // AGN jet pressure prevents part of cold streams from penetrating directly to ISM
            let agn_sq = agn_active * agn_active;
            let f_direct_ism = 0.62 / (1.0 + 3.5 * agn_sq);
            let d_cold_in = f_cold * db_in;
            let d_hot_in = (1.0 - f_cold) * db_in;
            let d_in_ism = f_direct_ism * d_cold_in;
            let d_in_cool = (1.0 - f_direct_ism) * d_cold_in;
            let d_in_hot = d_hot_in;

            // 2. Cool CGM -> ISM precipitation & AGN heating of cool CGM -> hot CGM
            let t_precip = (0.28 * t_dyn * (1.0 + 3.0 * agn_active)).max(0.03);
            let d_precip = (m_cgm_cool * (dt_sub / t_precip)).min(0.60 * m_cgm_cool);
            let agn_heat_rate = (2.8 * agn_sq) / t_dyn.max(0.04);
            let d_cool_to_hot =
                (m_cgm_cool * agn_heat_rate * dt_sub).min(0.45 * (m_cgm_cool - d_precip).max(0.0));

            // 3. Hot CGM radiative cooling -> Cool CGM (suppressed by preventative AGN feedback)
            let m115 = (m_vir_mid * inv_m_115).max(0.05);
            let t_cool = (1.45 * t_dyn * m115.powf(0.58)).max(0.05);
            let d_hot_to_cool =
                (m_cgm_hot * (dt_sub / t_cool) * agn_supp).min(0.50 * m_cgm_hot);

            // 4. AGN kinetic / jet ejection of hot CGM -> Ejected IGM & ISM X-ray/jet clearing -> Hot CGM
            let bh_ej_gate = 1.0 / (1.0 + (-(log_mbh - 7.20) * (1.0 / 0.26)).exp());
            let vr = 220.0 / v_vir.max(40.0);
            let v_pot_resist = (vr * vr).clamp(0.08, 3.0);
            let inv_t_dyn_05 = 1.0 / t_dyn.max(0.05);
            let agn_ej_rate = (0.75 * p.agn_eject_strength * bh_ej_gate * v_pot_resist) * inv_t_dyn_05;
            let d_agn_ej = (m_cgm_hot * agn_ej_rate * dt_sub)
                .min(0.45 * (m_cgm_hot - d_hot_to_cool).max(0.0));
            // SIMBA-style X-ray/jet heating sweeps residual ISM into hot CGM when AGN is in jet mode
            let agn_ism_heat_rate = (agn_ism_eject_fac * agn_sq) * inv_t_dyn_05;
            let d_ism_to_hot_agn =
                (m_ism * agn_ism_heat_rate * dt_sub).min(0.35 * m_ism);

            // 5. Ejected IGM re-accretion -> Hot CGM (suppressed during strong AGN jet mode)
            let t_reacc = (3.8 * t_dyn * (1.0 + 4.0 * p.agn_eject_strength * bh_ej_gate)).max(0.25);
            let d_reacc = (m_eject * (dt_sub / t_reacc)).min(0.35 * m_eject);

            // 6. Star formation & stellar wind outflows (jointly clamped to available M_ISM)
            let sfr_dt = sfr_gyr * dt_sub;
            let raw_lock = (1.0 - COSMO_RECYCLING_R) * sfr_dt;
            let raw_wind = eta_m * sfr_dt;
            let max_ism_out = 0.65 * (m_ism + d_in_ism + d_precip - d_ism_to_hot_agn).max(0.0);
            let raw_sum = raw_lock + raw_wind;
            let ism_scale = if raw_sum > max_ism_out && raw_sum > 0.0 {
                max_ism_out / raw_sum
            } else {
                1.0
            };
            let d_star = raw_lock * ism_scale;
            let d_wind = raw_wind * ism_scale;

            // Wind escape fraction: high for low-V_vir dwarfs, low for massive halos
            let f_esc_wind = 1.0 / (1.0 + (v_vir * inv_v_esc_wind).powf(2.15));
            let d_wind_ej = f_esc_wind * d_wind;
            let d_wind_cool = 0.60 * (1.0 - f_esc_wind) * d_wind;
            let d_wind_hot = 0.40 * (1.0 - f_esc_wind) * d_wind;

            // Update gas & stellar reservoirs conservatively
            m_star += d_star;
            m_ism = (m_ism + d_in_ism + d_precip - d_star - d_wind - d_ism_to_hot_agn).max(0.0);
            m_cgm_cool =
                (m_cgm_cool + d_in_cool + d_hot_to_cool + d_wind_cool - d_precip - d_cool_to_hot)
                    .max(0.0);
            m_cgm_hot = (m_cgm_hot
                + d_in_hot
                + d_wind_hot
                + d_cool_to_hot
                + d_ism_to_hot_agn
                + d_reacc
                - d_hot_to_cool
                - d_agn_ej)
                .max(0.0);
            m_eject = (m_eject + d_wind_ej + d_agn_ej - d_reacc).max(0.0);

            // Update SMBH mass (Eddington-capped accretion tied to SF + hot-halo Bondi growth)
            let d_bh_sf = p.spec.bh_seed_eff * d_star * (m_vir_mid * 1.0e-12).powf(0.45).clamp(0.15, 6.0);
            let d_bh_hot = bh_hot_fac * d_hot_to_cool;
            let d_bh_edd = m_bh * dt_over_salpeter; // Salpeter timescale 45 Myr
            m_bh += (d_bh_sf + d_bh_hot).min(d_bh_edd).max(0.0);

            // Update metal reservoirs conservatively
            let dmz_new = COSMO_METAL_YIELD_Y * d_star;
            let dmz_in_ism = d_in_ism * z_igm_in;
            let dmz_in_cool = d_in_cool * z_igm_in;
            let dmz_in_hot = d_in_hot * z_igm_in;
            mz_produced += dmz_new + dmz_in_ism + dmz_in_cool + dmz_in_hot;

            // Metal-enriched supernova ejecta split: direct wind loading carries enhanced metals
            let f_direct_z = (0.35 + 0.45 * (eta_m / (eta_m + 2.5))).clamp(0.25, 0.85);
            let dmz_new_ism = (1.0 - f_direct_z) * dmz_new;
            let dmz_new_wind = f_direct_z * dmz_new;

            let dmz_star_lock = (d_star * z_ism).min(mz_ism + dmz_new_ism);
            let dmz_wind_ambient = (d_wind * z_ism).min((mz_ism + dmz_new_ism - dmz_star_lock).max(0.0));
            let dmz_ism_to_hot_agn = (d_ism_to_hot_agn * z_ism)
                .min((mz_ism + dmz_new_ism - dmz_star_lock - dmz_wind_ambient).max(0.0));
            let dmz_wind_tot = dmz_new_wind + dmz_wind_ambient;

            let dmz_wind_ej = f_esc_wind * dmz_wind_tot;
            let dmz_wind_cool = 0.60 * (1.0 - f_esc_wind) * dmz_wind_tot;
            let dmz_wind_hot = 0.40 * (1.0 - f_esc_wind) * dmz_wind_tot;

            let dmz_precip = (d_precip * z_cool).min(mz_cgm_cool);
            let dmz_cool_to_hot =
                (d_cool_to_hot * z_cool).min((mz_cgm_cool - dmz_precip).max(0.0));
            let dmz_hot_to_cool = (d_hot_to_cool * z_hot).min(mz_cgm_hot);
            let dmz_agn_ej = (d_agn_ej * z_hot).min((mz_cgm_hot - dmz_hot_to_cool).max(0.0));
            let dmz_reacc = (d_reacc * z_ej).min(mz_eject);

            mz_star += dmz_star_lock;
            mz_ism = (mz_ism + dmz_in_ism + dmz_new_ism + dmz_precip
                - dmz_star_lock
                - dmz_wind_ambient
                - dmz_ism_to_hot_agn)
                .max(0.0);
            mz_cgm_cool = (mz_cgm_cool + dmz_in_cool + dmz_hot_to_cool + dmz_wind_cool
                - dmz_precip
                - dmz_cool_to_hot)
                .max(0.0);
            mz_cgm_hot = (mz_cgm_hot
                + dmz_in_hot
                + dmz_wind_hot
                + dmz_cool_to_hot
                + dmz_ism_to_hot_agn
                + dmz_reacc
                - dmz_hot_to_cool
                - dmz_agn_ej)
                .max(0.0);
            mz_eject = (mz_eject + dmz_wind_ej + dmz_agn_ej - dmz_reacc).max(0.0);
        }

        let (sfr_end, eta_end, _agn_end, agn_sup_end) =
            compute_rates(t_b, grid[i + 1].1, m_b, m_ism, m_bh);
        let step = eval_step_diagnostics(
            i + 1,
            t_b,
            grid[i + 1].1,
            m_b,
            m_ism,
            m_cgm_cool,
            m_cgm_hot,
            m_star,
            m_bh,
            m_eject,
            mz_star,
            mz_ism,
            mz_cgm_cool,
            mz_cgm_hot,
            mz_produced,
            sfr_end,
            eta_end,
            agn_sup_end,
        );
        if z_shock_crossing.is_none() && step.f_cold <= 0.50 {
            if let Some(prev) = steps.last() {
                let df = (prev.f_cold - step.f_cold).max(1.0e-6);
                let frac = ((prev.f_cold - 0.50) / df).clamp(0.0, 1.0);
                z_shock_crossing = Some(prev.z + frac * (step.z - prev.z));
            } else {
                z_shock_crossing = Some(step.z);
            }
        }
        max_baryon_err = max_baryon_err.max((step.baryon_closure_ratio - 1.0).abs());
        steps.push(step);
    }

    // Determine exact quenching redshift z_quench: galaxy must be quenched at z = 0;
    // walk backward from z = 0 to find the transition where sSFR crossed 0.2 / t_H(z).
    let z_quench = if steps.last().is_some_and(|s| s.is_quenched) {
        let mut q_idx = steps.len() - 1;
        while q_idx > 0 && steps[q_idx - 1].is_quenched {
            q_idx -= 1;
        }
        if q_idx == 0 {
            Some(steps[0].z)
        } else {
            let a = &steps[q_idx - 1];
            let b = &steps[q_idx];
            let d_a = a.ssfr_gyr_inv - (0.2 / a.t_hubble_gyr);
            let d_b = b.ssfr_gyr_inv - (0.2 / b.t_hubble_gyr);
            let denom = (d_a - d_b).abs().max(1.0e-9);
            let frac = (d_a / denom).clamp(0.0, 1.0);
            Some(a.z + frac * (b.z - a.z))
        }
    } else {
        None
    };

    (steps, z_shock_crossing, z_quench, max_baryon_err)
}

/// Build benchmark Behroozi+19 and Moster+18 SHMR curves across `log10(M_vir) in [10.0, 14.5]`.
pub fn build_shmr_benchmark_curve() -> Vec<ShmrBenchmarkCurvePoint> {
    let n = 46usize;
    let mut out = Vec::with_capacity(n);
    for i in 0..n {
        let log_m = 10.0 + (i as f64) * 0.10;
        let m_vir = 10.0_f64.powf(log_m);
        out.push(ShmrBenchmarkCurvePoint {
            log10_m_vir: log_m,
            behroozi19_z0: behroozi19_shmr_efficiency(m_vir, 0.0),
            behroozi19_z2: behroozi19_shmr_efficiency(m_vir, 2.0),
            moster18_z0: moster18_shmr_efficiency(m_vir, 0.0),
        });
    }
    out
}

/// Peeples et al. (2014) canonical L* galaxy metal retention budget (`M_star ~ 10^10.5 M_sun`).
pub fn peeples14_reference_budget() -> Peeples14ReferenceBudget {
    Peeples14ReferenceBudget {
        label: "Peeples+14 L* Star-Forming Halo Budget".to_string(),
        f_z_stars: 0.22,
        f_z_ism_dust: 0.11,
        f_z_cgm: 0.39,
        f_z_lost: 0.28,
        f_z_retained_total: 0.72,
        reference: "Peeples et al. (2014, ApJ 786, 54); Tumlinson, Peeples & Werk (2017, ARA&A 55, 389)".to_string(),
    }
}

/// Compute summary comparison rows for all 5 curated simulation presets.
pub fn compute_preset_comparison() -> Vec<PresetComparisonRow> {
    CosmoEvoPreset::ALL
        .iter()
        .map(|&preset| {
            let req = CosmoEvoRequest {
                preset,
                ..CosmoEvoRequest::default()
            };
            let params = resolve_params(&req);
            let (steps, _z_shock, z_quench, _err) = simulate_single_history(&params);
            let last = steps.last().expect("90 evolution steps");
            PresetComparisonRow {
                preset_id: preset.id().to_string(),
                name: params.spec.name,
                suite: params.spec.suite,
                log10_m_vir_z0: last.log10_m_vir,
                log10_m_star_z0: last.log10_m_star,
                sfr_z0: last.sfr_msun_yr,
                ssfr_z0_gyr_inv: last.ssfr_gyr_inv,
                z_quench,
                f_cold_z0: last.f_cold,
                f_baryon_halo_over_fb: last.f_baryon_halo_over_fb,
                f_cgm_hot_z0: last.f_cgm_hot,
                f_z_retained_z0: last.f_z_retained,
                shmr_z0: last.shmr_fstar,
                log10_m_bh_z0: last.log10_m_bh,
            }
        })
        .collect()
}

/// Run the full Cosmological Halo Assembly & Multiphase Baryon-Cycle integration (`z = 10 -> 0`).
pub fn analyze_cosmo_evolution(req: &CosmoEvoRequest) -> CosmoEvoResult {
    let t0 = Instant::now();
    let params = resolve_params(req);
    let (steps, z_shock_crossing, z_quench, max_baryon_err) = simulate_single_history(&params);

    let mut peak_sfr = 0.0_f64;
    let mut z_peak_sfr = 0.0_f64;
    for st in &steps {
        if st.sfr_msun_yr > peak_sfr {
            peak_sfr = st.sfr_msun_yr;
            z_peak_sfr = st.z;
        }
    }

    let last = steps.last().expect("non-empty steps").clone();
    let shmr_curve = build_shmr_benchmark_curve();
    let peeples14_budget = peeples14_reference_budget();
    let preset_comparison = compute_preset_comparison();
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    CosmoEvoResult {
        preset_id: params.preset.id().to_string(),
        preset_name: params.spec.name,
        suite: params.spec.suite,
        target_log10_m_vir_z0: params.log10_m_vir_z0,
        actual_log10_m_vir_z0: last.log10_m_vir,
        eta_m_norm: params.eta_m_norm,
        agn_feedback_strength: params.agn_feedback_strength,
        agn_eject_strength: params.agn_eject_strength,
        log10_m_shock: params.log10_m_shock,
        burstiness: params.burstiness,
        cosmic_f_baryon: COSMO_F_BARYON,
        recycling_fraction_r: COSMO_RECYCLING_R,
        z_shock_crossing,
        z_quench,
        peak_sfr_msun_yr: peak_sfr,
        z_peak_sfr,
        final_m_vir_msun: last.m_vir_msun,
        final_m_star_msun: last.m_star_msun,
        final_sfr_msun_yr: last.sfr_msun_yr,
        final_f_cold: last.f_cold,
        final_f_baryon_halo_over_fb: last.f_baryon_halo_over_fb,
        final_f_z_retained: last.f_z_retained,
        max_baryon_conservation_err: max_baryon_err,
        steps,
        shmr_curve,
        peeples14_budget,
        preset_comparison,
        elapsed_ms,
    }
}

/// Return all 5 curated presets, comparison summary, SHMR curves, Peeples+14 budget, and ADS BibTeX.
pub fn get_cosmo_evo_benchmarks() -> CosmoEvoBenchmarksBundle {
    CosmoEvoBenchmarksBundle {
        presets: CosmoEvoPreset::ALL.iter().map(|p| p.spec()).collect(),
        preset_comparison: compute_preset_comparison(),
        shmr_curve: build_shmr_benchmark_curve(),
        peeples14_budget: peeples14_reference_budget(),
        bibtex_refs: cosmo_evo_bibtex_refs(),
    }
}

// ---------------------------------------------------------------------------
// Safe Multi-Snapshot HDF5 Directory Auto-Scanner
// ---------------------------------------------------------------------------

fn parse_trailing_number(stem: &str) -> Option<u32> {
    let digits: String = stem
        .chars()
        .rev()
        .take_while(|c| c.is_ascii_digit())
        .collect::<String>()
        .chars()
        .rev()
        .collect();
    if digits.is_empty() {
        None
    } else {
        digits.parse::<u32>().ok()
    }
}

fn match_snapshot_name(name: &str, is_dir: bool) -> Option<(u32, &'static str)> {
    let lower = name.to_ascii_lowercase();

    if is_dir {
        if let Some(rest) = lower.strip_prefix("snapdir_") {
            if let Some(idx) = parse_trailing_number(rest) {
                let guess = if idx >= 200 || lower.contains("fire") {
                    "FIRE-2"
                } else {
                    "TNG50/AREPO"
                };
                return Some((idx, guess));
            }
        }
        return None;
    }

    if !lower.ends_with(".hdf5") && !lower.ends_with(".h5") {
        return None;
    }
    let stem = lower
        .strip_suffix(".hdf5")
        .or_else(|| lower.strip_suffix(".h5"))
        .unwrap_or(&lower);

    if stem.starts_with("cutout_") {
        let idx = parse_trailing_number(stem).unwrap_or(0);
        return Some((idx, "TNG50/AREPO"));
    }

    if stem.starts_with("snap_") {
        let idx = parse_trailing_number(stem)?;
        let guess = if stem.contains("m50n512")
            || stem.contains("m100n1024")
            || stem.contains("m25n512")
            || stem.contains("simba")
        {
            "SIMBA"
        } else if stem.contains("fire") {
            "FIRE-2"
        } else {
            "TNG50/AREPO"
        };
        return Some((idx, guess));
    }

    if stem.starts_with("snapshot_") {
        let idx = parse_trailing_number(stem)?;
        let guess = if stem.contains("fire") || idx >= 300 {
            "FIRE-2"
        } else if stem.contains("simba") {
            "SIMBA"
        } else {
            "Gadget/SWIFT"
        };
        return Some((idx, guess));
    }

    None
}

const SANITIZED_SCAN_ERR: &str = "Invalid or inaccessible snapshot directory.";

fn dir_hdf5_size_bytes_bounded(dir: &Path) -> u64 {
    let Ok(rd) = std::fs::read_dir(dir) else {
        return 0;
    };
    let mut sum = 0u64;
    for entry in rd.take(128).flatten() {
        let Ok(meta) = std::fs::symlink_metadata(entry.path()) else {
            continue;
        };
        if meta.file_type().is_symlink() || !meta.is_file() {
            continue;
        }
        let name = entry.file_name().to_string_lossy().to_ascii_lowercase();
        if name.ends_with(".hdf5") || name.ends_with(".h5") {
            sum = sum.saturating_add(meta.len());
        }
    }
    sum
}

/// Safely scan a local directory (non-recursive 1-level, bounded file limit, rejecting `..`
/// traversal and symlinks) for ordered cosmological simulation snapshot sequences (`snapdir_NNN`,
/// `snap_*_NNN.hdf5`, `snapshot_NNN.hdf5`, `cutout_*.hdf5`).
///
/// All filesystem validation failures return a uniform sanitized error message without leaking
/// host filesystem structure.
pub fn scan_snapshot_sequence(dir_str: &str) -> Result<SnapshotScanResult, String> {
    scan_snapshot_sequence_impl(dir_str, None)
}

/// Root-confined variant of [`scan_snapshot_sequence`] that additionally requires the canonicalized
/// target directory to reside inside at least one of `allowed_roots`.
pub fn scan_snapshot_sequence_under_roots<P: AsRef<Path>>(
    dir_str: &str,
    allowed_roots: &[P],
) -> Result<SnapshotScanResult, String> {
    let roots: Vec<&Path> = allowed_roots.iter().map(AsRef::as_ref).collect();
    scan_snapshot_sequence_impl(dir_str, Some(&roots))
}

fn scan_snapshot_sequence_impl(
    dir_str: &str,
    allowed_roots: Option<&[&Path]>,
) -> Result<SnapshotScanResult, String> {
    let trimmed = dir_str.trim();
    if trimmed.is_empty() || trimmed.contains('\0') {
        return Err(SANITIZED_SCAN_ERR.to_string());
    }

    let path = Path::new(trimmed);
    for comp in path.components() {
        if matches!(comp, Component::ParentDir) {
            return Err(SANITIZED_SCAN_ERR.to_string());
        }
    }

    // Use symlink_metadata so symlink targets cannot be followed or probed.
    let meta = std::fs::symlink_metadata(path).map_err(|_| SANITIZED_SCAN_ERR.to_string())?;
    if meta.file_type().is_symlink() || !meta.is_dir() {
        return Err(SANITIZED_SCAN_ERR.to_string());
    }

    let canonical = std::fs::canonicalize(path).map_err(|_| SANITIZED_SCAN_ERR.to_string())?;
    if let Some(roots) = allowed_roots {
        let within_allowed_root = roots
            .iter()
            .filter_map(|r| std::fs::canonicalize(r).ok())
            .any(|root| canonical.starts_with(&root));
        if !within_allowed_root {
            return Err(SANITIZED_SCAN_ERR.to_string());
        }
    }

    let rd = std::fs::read_dir(&canonical).map_err(|_| SANITIZED_SCAN_ERR.to_string())?;

    let mut total_scanned = 0usize;
    let mut truncated = false;
    let mut raw_matches: Vec<(u32, String, bool, f64, &'static str)> = Vec::new();

    for entry_res in rd {
        if total_scanned >= MAX_SNAPSHOT_SCAN_ENTRIES {
            truncated = true;
            break;
        }
        total_scanned += 1;
        let Ok(entry) = entry_res else {
            continue;
        };
        let entry_path = entry.path();
        let Ok(entry_meta) = std::fs::symlink_metadata(&entry_path) else {
            continue;
        };
        if entry_meta.file_type().is_symlink() {
            continue;
        }
        let is_dir = entry_meta.is_dir();
        let is_file = entry_meta.is_file();
        if !is_dir && !is_file {
            continue;
        }
        let fname = entry.file_name().to_string_lossy().to_string();
        if let Some((snap_num, guess)) = match_snapshot_name(&fname, is_dir) {
            if raw_matches.len() >= MAX_SNAPSHOT_MATCHES {
                truncated = true;
                continue;
            }
            let bytes = if is_dir {
                dir_hdf5_size_bytes_bounded(&entry_path)
            } else {
                entry_meta.len()
            };
            let size_mb = (bytes as f64) / (1024.0 * 1024.0);
            raw_matches.push((snap_num, fname, is_dir, size_mb, guess));
        }
    }

    raw_matches.sort_by(|a, b| a.0.cmp(&b.0).then_with(|| a.1.cmp(&b.1)));

    let n = raw_matches.len();
    let min_idx = raw_matches.first().map_or(0, |r| r.0);
    let max_idx = raw_matches.last().map_or(0, |r| r.0);
    let idx_span = max_idx.saturating_sub(min_idx);

    let mut fire_cnt = 0usize;
    let mut tng_cnt = 0usize;
    let mut simba_cnt = 0usize;
    let mut gadget_cnt = 0usize;
    let mut total_size_mb = 0.0_f64;

    let entries: Vec<SnapshotSequenceEntry> = raw_matches
        .into_iter()
        .enumerate()
        .map(|(i, (snap_num, filename, is_dir, size_mb, guess))| {
            total_size_mb += size_mb;
            match guess {
                "FIRE-2" => fire_cnt += 1,
                "TNG50/AREPO" => tng_cnt += 1,
                "SIMBA" => simba_cnt += 1,
                _ => gadget_cnt += 1,
            }
            // Approximate monotonic redshift order across detected sequence
            let frac = if n <= 1 {
                1.0
            } else if idx_span > 0 {
                (snap_num.saturating_sub(min_idx) as f64) / (idx_span as f64)
            } else {
                (i as f64) / ((n - 1) as f64)
            };
            let approx_z = ((1.0 - frac).powf(1.6) * 6.0).max(0.0);
            SnapshotSequenceEntry {
                epoch_order: i + 1,
                snap_num,
                filename,
                is_dir,
                size_mb,
                format_guess: guess.to_string(),
                approx_z,
            }
        })
        .collect();

    let detected_suite = if entries.is_empty() {
        "None Detected".to_string()
    } else if simba_cnt >= fire_cnt && simba_cnt >= tng_cnt && simba_cnt >= gadget_cnt {
        "SIMBA".to_string()
    } else if fire_cnt >= tng_cnt && fire_cnt >= gadget_cnt {
        "FIRE-2".to_string()
    } else if tng_cnt >= gadget_cnt {
        "TNG50/AREPO".to_string()
    } else {
        "Gadget/SWIFT".to_string()
    };

    Ok(SnapshotScanResult {
        directory: trimmed.to_string(),
        total_scanned,
        matched_count: entries.len(),
        truncated,
        detected_suite,
        total_size_mb,
        entries,
    })
}

// ---------------------------------------------------------------------------
// Exporters: RFC-4180 CSV, ApJ deluxetable* LaTeX, ADS BibTeX
// ---------------------------------------------------------------------------

pub fn format_cosmo_evo_csv(res: &CosmoEvoResult) -> String {
    let mut out = String::with_capacity(res.steps.len() * 190 + 320);
    out.push_str(
        "step_idx,z,t_univ_gyr,lookback_gyr,log10_m_vir,r_vir_kpc,v_vir_kms,log10_t_vir_k,\
gamma_acc,f_cold,mdot_cold_msun_yr,mdot_hot_msun_yr,log10_m_star,log10_m_ism,\
log10_m_cgm_cool,log10_m_cgm_hot,log10_m_eject,log10_m_bh,sfr_msun_yr,ssfr_gyr_inv,\
delta_log_ssfr_s14,shmr_fstar,shmr_behroozi19,f_baryon_halo_over_fb,f_z_retained\r\n",
    );
    for s in &res.steps {
        let _ = write!(
            out,
            "{},{:.4},{:.4},{:.4},{:.4},{:.2},{:.2},{:.4},{:.4},{:.4},{:.4},{:.4},\
{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.5},{:.5},{:.4},{:.5},{:.5},{:.4},{:.4}\r\n",
            s.step_idx,
            s.z,
            s.t_univ_gyr,
            s.lookback_gyr,
            s.log10_m_vir,
            s.r_vir_kpc,
            s.v_vir_kms,
            s.log10_t_vir_k,
            s.gamma_acc,
            s.f_cold,
            s.mdot_cold_msun_yr,
            s.mdot_hot_msun_yr,
            s.log10_m_star,
            s.log10_m_ism,
            s.log10_m_cgm_cool,
            s.log10_m_cgm_hot,
            s.log10_m_eject,
            s.log10_m_bh,
            s.sfr_msun_yr,
            s.ssfr_gyr_inv,
            s.delta_log_ssfr_s14,
            s.shmr_fstar,
            s.shmr_behroozi19,
            s.f_baryon_halo_over_fb,
            s.f_z_retained,
        );
    }
    out
}

pub fn format_cosmo_evo_apj_latex(res: &CosmoEvoResult) -> String {
    let mut s = String::with_capacity(2800);
    s.push_str("\\begin{deluxetable*}{lccccccccc}\n");
    s.push_str("\\tablecaption{Cosmological Halo Assembly \\& Multiphase Baryon-Cycle Summary ($z = 10 \\rightarrow 0$)\\label{tab:cosmo_evo}}\n");
    s.push_str("\\tablehead{\n");
    s.push_str("  \\colhead{Simulation Preset} &\n");
    s.push_str("  \\colhead{$\\log_{10} M_{\\rm vir,0}$} &\n");
    s.push_str("  \\colhead{$\\log_{10} M_{\\star,0}$} &\n");
    s.push_str("  \\colhead{$\\mathrm{SFR}_0$} &\n");
    s.push_str("  \\colhead{$z_{\\rm quench}$} &\n");
    s.push_str("  \\colhead{$f_{\\rm cold,0}$} &\n");
    s.push_str("  \\colhead{$f_{b,\\rm halo}/f_b$} &\n");
    s.push_str("  \\colhead{$f_{\\rm CGM,hot}$} &\n");
    s.push_str("  \\colhead{$f_{Z,\\rm ret}$} &\n");
    s.push_str("  \\colhead{$M_\\star / (f_b M_{\\rm vir})$}\n");
    s.push_str("}\n");
    s.push_str("\\startdata\n");
    for row in &res.preset_comparison {
        let safe_name = row
            .name
            .replace('&', "\\&")
            .replace('_', "\\_")
            .replace("10¹⁴ M☉", "$10^{14}\\,M_\\odot$");
        let _ = write!(
            s,
            "{} & {:.2} & {:.2} & {:.2} & ",
            safe_name, row.log10_m_vir_z0, row.log10_m_star_z0, row.sfr_z0,
        );
        match row.z_quench {
            Some(zq) => {
                let _ = write!(s, "{zq:.2}");
            }
            None => s.push_str("\\nodata"),
        }
        let _ = writeln!(
            s,
            " & {:.2} & {:.2} & {:.2} & {:.2} & {:.3} \\\\",
            row.f_cold_z0,
            row.f_baryon_halo_over_fb,
            row.f_cgm_hot_z0,
            row.f_z_retained_z0,
            row.shmr_z0,
        );
    }
    s.push_str("\\enddata\n");
    let _ = writeln!(
        s,
        "\\tablecomments{{Active model: {} ($\\log_{{10}} M_{{\\rm vir,0}} = {:.2}$, $\\eta_{{M,150}} = {:.2}$, \
$f_{{\\rm AGN}} = {:.2}$, $\\log_{{10}} M_{{\\rm shock}} = {:.2}$, cosmic $f_b = {:.3}$, recycling $R = {:.2}$). \
Halo growth follows Fakhouri et al. (2010), cold/hot transition follows Dekel \\& Birnboim (2006), \
SFMS follows Speagle et al. (2014) / Popesso et al. (2023), SHMR compares against Behroozi et al. (2019), \
and metal retention compares against Peeples et al. (2014) / Tumlinson et al. (2017).}}",
        res.preset_name
            .replace('&', "\\&")
            .replace("10¹⁴ M☉", "$10^{14}\\,M_\\odot$"),
        res.actual_log10_m_vir_z0,
        res.eta_m_norm,
        res.agn_feedback_strength,
        res.log10_m_shock,
        res.cosmic_f_baryon,
        res.recycling_fraction_r,
    );
    s.push_str("\\end{deluxetable*}\n");
    s
}

pub fn cosmo_evo_bibtex_refs() -> Vec<CosmoEvoBibtexRef> {
    vec![
        CosmoEvoBibtexRef {
            key: "Fakhouri2010".to_string(),
            citation: "Fakhouri, Ma & Boylan-Kolchin (2010), MNRAS 406, 2267".to_string(),
            bibtex: "@ARTICLE{Fakhouri2010,\n  author = {{Fakhouri}, O. and {Ma}, C.-P. and {Boylan-Kolchin}, M.},\n  title = \"{The merger rates and mass assembly histories of dark matter haloes in the two Millennium simulations}\",\n  journal = {\\mnras},\n  year = 2010,\n  volume = {406},\n  pages = {2267-2278},\n  doi = {10.1111/j.1365-2966.2010.16859.x}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Dekel2006".to_string(),
            citation: "Dekel & Birnboim (2006), MNRAS 368, 2".to_string(),
            bibtex: "@ARTICLE{Dekel2006,\n  author = {{Dekel}, A. and {Birnboim}, Y.},\n  title = \"{Galaxy bimodality due to cold flows and shock heating}\",\n  journal = {\\mnras},\n  year = 2006,\n  volume = {368},\n  pages = {2-20},\n  doi = {10.1111/j.1365-2966.2006.10145.x}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Behroozi2019".to_string(),
            citation: "Behroozi et al. (2019), MNRAS 488, 3143".to_string(),
            bibtex: "@ARTICLE{Behroozi2019,\n  author = {{Behroozi}, P. and {Wechsler}, R.~H. and {Hearin}, A.~P. and {Conroy}, C.},\n  title = \"{UNIVERSEMACHINE: The correlation between galaxy growth and dark matter halo assembly from z = 0-10}\",\n  journal = {\\mnras},\n  year = 2019,\n  volume = {488},\n  pages = {3143-3194},\n  doi = {10.1093/mnras/stz1182}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Moster2018".to_string(),
            citation: "Moster, Naab & White (2018), MNRAS 477, 1822".to_string(),
            bibtex: "@ARTICLE{Moster2018,\n  author = {{Moster}, B.~P. and {Naab}, T. and {White}, S.~D.~M.},\n  title = \"{EMERGE - an empirical model for the formation of galaxies since z ~ 10}\",\n  journal = {\\mnras},\n  year = 2018,\n  volume = {477},\n  pages = {1822-1852},\n  doi = {10.1093/mnras/sty655}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Speagle2014".to_string(),
            citation: "Speagle et al. (2014), ApJS 214, 15".to_string(),
            bibtex: "@ARTICLE{Speagle2014,\n  author = {{Speagle}, J.~S. and {Steinhardt}, C.~L. and {Capak}, P.~L. and {Silverman}, J.~D.},\n  title = \"{A Highly Consistent Framework for the Evolution of the Star-Forming Main Sequence from z ~ 0-6}\",\n  journal = {\\apjs},\n  year = 2014,\n  volume = {214},\n  pages = {15},\n  doi = {10.1088/0067-0049/214/2/15}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Popesso2023".to_string(),
            citation: "Popesso et al. (2023), MNRAS 519, 1526".to_string(),
            bibtex: "@ARTICLE{Popesso2023,\n  author = {{Popesso}, P. and {Concas}, A. and {Cresci}, G. and others},\n  title = \"{The main sequence of star-forming galaxies across cosmic times}\",\n  journal = {\\mnras},\n  year = 2023,\n  volume = {519},\n  pages = {1526-1544},\n  doi = {10.1093/mnras/stac3214}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Hopkins2018".to_string(),
            citation: "Hopkins et al. (2018), MNRAS 480, 800 (FIRE-2)".to_string(),
            bibtex: "@ARTICLE{Hopkins2018,\n  author = {{Hopkins}, P.~F. and {Wetzel}, A. and {Kere{\\v{s}}}, D. and others},\n  title = \"{FIRE-2 simulations: physics versus numerics in galaxy formation}\",\n  journal = {\\mnras},\n  year = 2018,\n  volume = {480},\n  pages = {800-863},\n  doi = {10.1093/mnras/sty1690}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Nelson2019".to_string(),
            citation: "Nelson et al. (2019), ComAC 6, 2 (IllustrisTNG TNG50)".to_string(),
            bibtex: "@ARTICLE{Nelson2019,\n  author = {{Nelson}, D. and {Springel}, V. and {Pillepich}, A. and others},\n  title = \"{The IllustrisTNG simulations: public data release}\",\n  journal = {Computational Astrophysics and Cosmology},\n  year = 2019,\n  volume = {6},\n  pages = {2},\n  doi = {10.1186/s40668-019-0028-x}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Dave2019".to_string(),
            citation: "Davé et al. (2019), MNRAS 486, 2827 (SIMBA)".to_string(),
            bibtex: "@ARTICLE{Dave2019,\n  author = {{Dav{\\'e}}, R. and {Angl{\\'e}s-Alc{\\'a}zar}, D. and {Narayanan}, D. and others},\n  title = \"{SIMBA: Cosmological simulations with black hole growth and feedback}\",\n  journal = {\\mnras},\n  year = 2019,\n  volume = {486},\n  pages = {2827-2849},\n  doi = {10.1093/mnras/stz937}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Peeples2014".to_string(),
            citation: "Peeples et al. (2014), ApJ 786, 54".to_string(),
            bibtex: "@ARTICLE{Peeples2014,\n  author = {{Peeples}, M.~S. and {Werk}, J.~K. and {Tumlinson}, J. and others},\n  title = \"{A Budget and Accounting of Metals at z ~ 0: Results from the COS-Halos Survey}\",\n  journal = {\\apj},\n  year = 2014,\n  volume = {786},\n  pages = {54},\n  doi = {10.1088/0004-637X/786/1/54}\n}".to_string(),
        },
        CosmoEvoBibtexRef {
            key: "Tumlinson2017".to_string(),
            citation: "Tumlinson, Peeples & Werk (2017), ARA&A 55, 389".to_string(),
            bibtex: "@ARTICLE{Tumlinson2017,\n  author = {{Tumlinson}, J. and {Peeples}, M.~S. and {Werk}, J.~K.},\n  title = \"{The Circumgalactic Medium}\",\n  journal = {\\araa},\n  year = 2017,\n  volume = {55},\n  pages = {389-432},\n  doi = {10.1146/annurev-astro-091916-055240}\n}".to_string(),
        },
    ]
}

pub fn format_cosmo_evo_bibtex() -> String {
    cosmo_evo_bibtex_refs()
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
    fn test_halo_mass_monotonic_and_hits_target_within_2pct() {
        for &preset in &CosmoEvoPreset::ALL {
            let res = analyze_cosmo_evolution(&CosmoEvoRequest {
                preset,
                ..CosmoEvoRequest::default()
            });
            assert_eq!(res.steps.len(), COSMO_N_STEPS);
            assert!((res.steps[0].z - 10.0).abs() < 1e-6);
            assert!(res.steps[COSMO_N_STEPS - 1].z.abs() < 1e-6);
            assert!(res.steps[0].t_univ_gyr > 0.45 && res.steps[0].t_univ_gyr < 0.50);
            assert!(res.steps[COSMO_N_STEPS - 1].t_univ_gyr > 13.70 && res.steps[COSMO_N_STEPS - 1].t_univ_gyr < 13.90);

            for w in res.steps.windows(2) {
                assert!(
                    w[1].m_vir_msun > w[0].m_vir_msun,
                    "M_vir not monotonic for {:?} at step {}",
                    preset,
                    w[1].step_idx
                );
                assert!(w[1].t_univ_gyr > w[0].t_univ_gyr);
                assert!(w[1].z < w[0].z);
            }

            let target = 10.0_f64.powf(res.target_log10_m_vir_z0);
            let rel_err = (res.final_m_vir_msun - target).abs() / target;
            assert!(
                rel_err < 0.02,
                "Preset {:?} missed target M_vir,0 by {:.3}%",
                preset,
                rel_err * 100.0
            );
        }
    }

    #[test]
    fn test_baryon_mass_conservation_within_5pct() {
        for &preset in &CosmoEvoPreset::ALL {
            let res = analyze_cosmo_evolution(&CosmoEvoRequest {
                preset,
                ..CosmoEvoRequest::default()
            });
            assert!(
                res.max_baryon_conservation_err < 0.05,
                "Baryon conservation error {:.4} exceeded 5% for {:?}",
                res.max_baryon_conservation_err,
                preset
            );
            for st in &res.steps {
                let sum = st.m_ism_msun
                    + st.m_cgm_cool_msun
                    + st.m_cgm_hot_msun
                    + st.m_star_msun
                    + st.m_eject_msun;
                let expected = COSMO_F_BARYON * st.m_vir_msun;
                let rel = (sum - expected).abs() / expected;
                assert!(
                    rel < 0.05,
                    "Step {} baryon conservation mismatch {:.4} for {:?}",
                    st.step_idx,
                    rel,
                    preset
                );
            }
        }
    }

    #[test]
    fn test_dwarf_cold_dominated_vs_cluster_hot_shocked() {
        let dwarf = analyze_cosmo_evolution(&CosmoEvoRequest {
            preset: CosmoEvoPreset::DwarfFire2M11,
            ..CosmoEvoRequest::default()
        });
        let cluster = analyze_cosmo_evolution(&CosmoEvoRequest {
            preset: CosmoEvoPreset::ClusterBcg14,
            ..CosmoEvoRequest::default()
        });

        // Dwarf halo remains cold-accretion dominated all the way to z = 0
        assert!(
            dwarf.final_f_cold > 0.85,
            "Expected dwarf f_cold(0) > 0.85, got {:.3}",
            dwarf.final_f_cold
        );
        assert!(dwarf.z_shock_crossing.is_none());

        // Cluster transitions early into hot virial-shocked ICM-dominated mode
        assert!(
            cluster.final_f_cold < 0.05,
            "Expected cluster f_cold(0) < 0.05, got {:.4}",
            cluster.final_f_cold
        );
        assert!(
            cluster.z_shock_crossing.is_some_and(|zs| zs > 2.0),
            "Expected cluster shock crossing at z > 2, got {:?}",
            cluster.z_shock_crossing
        );
        let cluster_last = cluster.steps.last().unwrap();
        assert!(
            cluster_last.f_cgm_hot > 0.60,
            "Expected cluster hot ICM fraction > 0.60, got {:.3}",
            cluster_last.f_cgm_hot
        );
    }

    #[test]
    fn test_simba_agn_quenches_earlier_and_retains_fewer_baryons_than_fire2_mw() {
        let fire2 = analyze_cosmo_evolution(&CosmoEvoRequest {
            preset: CosmoEvoPreset::Fire2M12iMw,
            ..CosmoEvoRequest::default()
        });
        let simba = analyze_cosmo_evolution(&CosmoEvoRequest {
            preset: CosmoEvoPreset::SimbaAgnQuenched,
            ..CosmoEvoRequest::default()
        });

        assert!(
            simba.z_quench.is_some_and(|zq| zq > 0.4),
            "Expected SIMBA AGN preset to quench at z > 0.4, got {:?}",
            simba.z_quench
        );
        let fire2_zq = fire2.z_quench.unwrap_or(-1.0);
        let simba_zq = simba.z_quench.unwrap_or(-1.0);
        assert!(
            simba_zq > fire2_zq,
            "Expected SIMBA z_quench ({simba_zq:.2}) > FIRE-2 MW z_quench ({fire2_zq:.2})"
        );
        assert!(
            simba.final_f_baryon_halo_over_fb < fire2.final_f_baryon_halo_over_fb,
            "Expected SIMBA halo baryon retention ({:.3}) < FIRE-2 MW ({:.3})",
            simba.final_f_baryon_halo_over_fb,
            fire2.final_f_baryon_halo_over_fb
        );
    }

    #[test]
    fn test_scan_snapshot_sequence_orders_and_blocks_traversal() {
        let base = std::env::temp_dir().join(format!(
            "cgs-w61b-scan-test-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        std::fs::create_dir_all(base.join("snapdir_600")).unwrap();
        std::fs::create_dir_all(base.join("snapdir_050")).unwrap();
        std::fs::write(base.join("snapdir_600").join("snapshot_600.0.hdf5"), vec![0u8; 4096]).unwrap();
        std::fs::write(base.join("snapdir_050").join("snapshot_050.0.hdf5"), vec![0u8; 2048]).unwrap();
        std::fs::write(base.join("snap_m50n512_143.hdf5"), vec![0u8; 8192]).unwrap();
        std::fs::write(base.join("notes.txt"), b"ignore me").unwrap();

        let res = scan_snapshot_sequence(base.to_str().unwrap()).unwrap();
        assert_eq!(res.matched_count, 3);
        assert_eq!(res.entries[0].snap_num, 50);
        assert_eq!(res.entries[0].filename, "snapdir_050");
        assert_eq!(res.entries[1].snap_num, 143);
        assert_eq!(res.entries[1].filename, "snap_m50n512_143.hdf5");
        assert_eq!(res.entries[1].format_guess, "SIMBA");
        assert_eq!(res.entries[2].snap_num, 600);
        assert_eq!(res.entries[2].filename, "snapdir_600");
        assert_eq!(res.entries[2].format_guess, "FIRE-2");

        // Reject traversal
        let bad = scan_snapshot_sequence("/tmp/../etc");
        assert!(bad.is_err());

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn test_all_presets_and_exporters_finite_and_nan_free() {
        let bm = get_cosmo_evo_benchmarks();
        assert_eq!(bm.presets.len(), 5);
        assert_eq!(bm.preset_comparison.len(), 5);
        assert!(bm.bibtex_refs.len() >= 9);

        for &preset in &CosmoEvoPreset::ALL {
            let res = analyze_cosmo_evolution(&CosmoEvoRequest {
                preset,
                ..CosmoEvoRequest::default()
            });
            for st in &res.steps {
                let vals = [
                    st.z,
                    st.t_univ_gyr,
                    st.m_vir_msun,
                    st.r_vir_kpc,
                    st.v_vir_kms,
                    st.t_vir_k,
                    st.gamma_acc,
                    st.f_cold,
                    st.m_ism_msun,
                    st.m_cgm_cool_msun,
                    st.m_cgm_hot_msun,
                    st.m_star_msun,
                    st.m_bh_msun,
                    st.m_eject_msun,
                    st.sfr_msun_yr,
                    st.ssfr_gyr_inv,
                    st.delta_log_ssfr_s14,
                    st.shmr_fstar,
                    st.f_z_retained,
                ];
                for v in vals {
                    assert!(v.is_finite(), "Non-finite value in {:?} step {}", preset, st.step_idx);
                }
            }

            let csv = format_cosmo_evo_csv(&res);
            let tex = format_cosmo_evo_apj_latex(&res);
            let bib = format_cosmo_evo_bibtex();
            for doc in [&csv, &tex, &bib] {
                assert!(!doc.is_empty());
                assert!(!doc.contains("NaN") && !doc.contains("inf") && !doc.contains("Infinity"));
            }
            assert!(csv.lines().count() == COSMO_N_STEPS + 1);
            assert!(tex.contains("\\begin{deluxetable*}"));
            assert!(bib.contains("@ARTICLE{Fakhouri2010"));
            assert!(bib.contains("@ARTICLE{Dekel2006"));
            assert!(bib.contains("@ARTICLE{Tumlinson2017"));
        }
    }

    #[test]
    fn test_resolve_params_filters_non_finite_overrides() {
        let spec = CosmoEvoPreset::Fire2M12iMw.spec();
        let req = CosmoEvoRequest {
            preset: CosmoEvoPreset::Fire2M12iMw,
            log10_m_vir_z0: Some(f64::NAN),
            eta_m_norm: Some(f64::INFINITY),
            agn_feedback_strength: Some(f64::NEG_INFINITY),
            agn_eject_strength: Some(f64::NAN),
            log10_m_shock: Some(f64::INFINITY),
            burstiness: Some(f64::NAN),
        };
        let p = resolve_params(&req);
        assert!((p.log10_m_vir_z0 - spec.log10_m_vir_z0).abs() < 1e-12);
        assert!((p.eta_m_norm - spec.eta_m_norm).abs() < 1e-12);
        assert!((p.agn_feedback_strength - spec.agn_feedback_strength).abs() < 1e-12);
        assert!((p.agn_eject_strength - spec.agn_eject_strength).abs() < 1e-12);
        assert!((p.log10_m_shock - spec.log10_m_shock).abs() < 1e-12);
        assert!((p.burstiness - spec.burstiness).abs() < 1e-12);

        let res = analyze_cosmo_evolution(&req);
        assert!(res.steps.iter().all(|s| s.m_vir_msun.is_finite() && s.sfr_msun_yr.is_finite()));
    }

    #[test]
    fn test_scan_snapshot_sequence_blocks_symlinks_escapes_and_sanitizes_errors() {
        let base = std::env::temp_dir().join(format!(
            "cgs-w46a-scan-sec-{}",
            std::process::id()
        ));
        let _ = std::fs::remove_dir_all(&base);
        let allowed = base.join("allowed");
        let outside = base.join("outside");
        std::fs::create_dir_all(&allowed).unwrap();
        std::fs::create_dir_all(&outside).unwrap();
        std::fs::write(outside.join("snap_m50n512_001.hdf5"), vec![0u8; 512]).unwrap();
        std::fs::write(allowed.join("snap_m50n512_002.hdf5"), vec![0u8; 512]).unwrap();

        #[cfg(unix)]
        {
            std::os::unix::fs::symlink(&outside, base.join("link_to_outside")).unwrap();
            std::os::unix::fs::symlink(
                outside.join("snap_m50n512_001.hdf5"),
                allowed.join("snap_m50n512_001.hdf5"),
            )
            .unwrap();
            std::os::unix::fs::symlink(&outside, allowed.join("snapdir_009")).unwrap();

            // Direct symlink target must be rejected with uniform sanitized error
            let link_err = scan_snapshot_sequence(base.join("link_to_outside").to_str().unwrap())
                .expect_err("symlink target dir must be rejected");
            assert_eq!(link_err, SANITIZED_SCAN_ERR);

            // Symlink entries inside a valid dir must be skipped (only real file matched)
            let ok = scan_snapshot_sequence_under_roots(
                allowed.to_str().unwrap(),
                std::slice::from_ref(&allowed),
            )
            .expect("allowed dir should scan");
            assert_eq!(ok.matched_count, 1);
            assert_eq!(ok.entries[0].filename, "snap_m50n512_002.hdf5");
        }

        // Root confinement must reject outside directory with the exact same sanitized error
        let outside_err = scan_snapshot_sequence_under_roots(
            outside.to_str().unwrap(),
            std::slice::from_ref(&allowed),
        )
        .expect_err("outside dir must be rejected");
        let missing_err = scan_snapshot_sequence("/nonexistent_cgs_probe_dir_xyz")
            .expect_err("missing dir must be rejected");
        let file_err = scan_snapshot_sequence(
            allowed.join("snap_m50n512_002.hdf5").to_str().unwrap(),
        )
        .expect_err("file path must be rejected");
        assert_eq!(outside_err, SANITIZED_SCAN_ERR);
        assert_eq!(missing_err, SANITIZED_SCAN_ERR);
        assert_eq!(file_err, SANITIZED_SCAN_ERR);
        assert!(!missing_err.contains("nonexistent_cgs_probe_dir_xyz"));

        let _ = std::fs::remove_dir_all(&base);
    }

    #[test]
    fn wave92b_cosmo_evolution_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);

        // 1. Combined virial_radius_kpc & rho_crit_msun_kpc3 parity vs explicit Bryan-Norman + E(z)
        for &z in &[0.0, 0.5, 2.0, 6.0, 10.0] {
            let h = COSMO_H0_KMS_MPC / 100.0;
            let ez = cosmo_e_z(z);
            let rho_ref = 277.536_627 * h * h * ez * ez;
            assert!(rel(rho_crit_msun_kpc3(z), rho_ref) <= 1e-12);

            let delta = bryan_norman_delta_vir(z);
            let r_ref = ((3.0 * 1.0e12) / (4.0 * std::f64::consts::PI * delta * rho_ref)).cbrt();
            assert!(rel(virial_radius_kpc(1.0e12, z), r_ref) <= 1e-12);
        }

        // 2. Cached redshift inverse parity vs public redshift_from_cosmic_time_gyr
        let t_max = cosmic_time_gyr(0.0);
        let sinh_scale = 1.5 * H0_GYR_INV * COSMO_OMEGA_L.sqrt();
        for &t in &[0.5, 1.5, 4.0, 8.5, 13.0] {
            let z_ref = redshift_from_cosmic_time_gyr(t);
            let z_opt = redshift_from_cosmic_time_cached(t, t_max, sinh_scale);
            assert!(rel(z_opt, z_ref) <= 1e-12);
        }

        // 3. Full evolution + CSV/LaTeX exporter parity
        let res = analyze_cosmo_evolution(&CosmoEvoRequest::default());
        assert_eq!(res.steps.len(), COSMO_N_STEPS);
        assert!(res
            .steps
            .iter()
            .all(|s| (s.baryon_closure_ratio - 1.0).abs() < 1.0e-6));
        let csv = format_cosmo_evo_csv(&res);
        assert_eq!(csv.lines().count(), 1 + COSMO_N_STEPS);
        let tex = format_cosmo_evo_apj_latex(&res);
        assert!(tex.contains("\\begin{deluxetable*}") && tex.contains("\\end{deluxetable*}"));
    }

    #[test]
    fn wave104c_cosmo_evolution_cached_background_golden_parity() {
        let rel = |a: f64, b: f64| (a - b).abs() / b.abs().max(1e-30);
        let bg = cosmo_background_tables();
        assert_eq!(bg.grid.len(), COSMO_N_STEPS);
        assert_eq!(bg.rk4_steps.len(), COSMO_N_STEPS - 1);
        assert_eq!(bg.ode_substeps.len(), COSMO_N_STEPS - 1);

        // 1. Verify cached RK4 halo assembly history matches direct uncached RK4 <= 1e-12
        let m_z0 = 1.2e12_f64;
        let fast_track = integrate_halo_assembly_history_cached(m_z0, bg);
        let t_max = cosmic_time_gyr(0.0);
        let sinh_scale = 1.5 * H0_GYR_INV * COSMO_OMEGA_L.sqrt();
        let mut ref_track = vec![m_z0; COSMO_N_STEPS];
        for i in (0..(COSMO_N_STEPS - 1)).rev() {
            let t_hi = bg.grid[i + 1].0;
            let t_lo = bg.grid[i].0;
            let dt = (t_hi - t_lo) / (RK4_SUBSTEPS as f64);
            let mut m = ref_track[i + 1];
            for s in 0..RK4_SUBSTEPS {
                let t1 = t_hi - (s as f64) * dt;
                let z1 = redshift_from_cosmic_time_cached(t1, t_max, sinh_scale);
                let zm = redshift_from_cosmic_time_cached(t1 - 0.5 * dt, t_max, sinh_scale);
                let z2 = redshift_from_cosmic_time_cached(t1 - dt, t_max, sinh_scale);
                let k1 = fakhouri10_mdot_msun_yr(m, z1) * 1.0e9;
                let k2 = fakhouri10_mdot_msun_yr((m - 0.5 * dt * k1).max(1.0e5), zm) * 1.0e9;
                let k3 = fakhouri10_mdot_msun_yr((m - 0.5 * dt * k2).max(1.0e5), zm) * 1.0e9;
                let k4 = fakhouri10_mdot_msun_yr((m - dt * k3).max(1.0e5), z2) * 1.0e9;
                m = (m - (dt / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4))
                    .max(1.0e5)
                    .min(m * 0.9999);
            }
            ref_track[i] = m;
        }
        for i in 0..COSMO_N_STEPS {
            assert!(
                rel(fast_track[i], ref_track[i]) <= 1e-12,
                "RK4 halo mass step {i}: fast={} ref={}",
                fast_track[i],
                ref_track[i]
            );
        }

        // 2. Verify cached ODE substep virial-radius prefactor and Dekel-Birnboim boost <= 1e-12
        for &i in &[0usize, 15, 45, COSMO_N_STEPS - 2] {
            let t_a = bg.grid[i].0;
            let dt_span = bg.grid[i + 1].0 - t_a;
            for s in [0usize, 9, 19] {
                let frac = (s as f64 + 0.5) / (ODE_SUBSTEPS as f64);
                let t_mid = t_a + dt_span * frac;
                let z_mid = redshift_from_cosmic_time_gyr(t_mid);
                let sub = &bg.ode_substeps[i][s];
                let m_test = 3.5e11_f64;
                let r_fast = m_test.cbrt() * sub.r_vir_pref;
                let r_ref = virial_radius_kpc(m_test, z_mid);
                assert!(rel(r_fast, r_ref) <= 1e-12, "r_vir parity ({i},{s})");

                let f_fast = dekel_birnboim_f_cold_from_boost(m_test.log10(), sub.high_z_boost, 11.8);
                let f_ref = dekel_birnboim_f_cold(m_test, z_mid, 11.8);
                assert!(rel(f_fast, f_ref) <= 1e-12, "f_cold parity ({i},{s})");
            }
        }

        // 3. Verify all 5 presets run cleanly with cached background tables
        let rows = compute_preset_comparison();
        assert_eq!(rows.len(), CosmoEvoPreset::ALL.len());
        assert!(rows.iter().all(|r| r.log10_m_star_z0.is_finite() && r.sfr_z0 > 0.0));
    }
}
