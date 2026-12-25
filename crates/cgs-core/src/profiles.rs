//! Pure-Rust 3D Spherical & Sector-Decomposed Thermodynamic, Precipitation, and Cool-Core
//! Radial Profile Engine (`cgs-core::profiles`).
//!
//! Computes publication-grade radial shells directly from 3D Voronoi/SPH gas cells using
//! `rayon` parallel FP64 accumulators:
//! - Electron & hydrogen number density ($n_e$, $n_{\rm H}$, volume-weighted + 16/50/84th quantiles)
//! - Mass-weighted temperature $T_{\rm mw}$ and Mazzotta et al. (2004) spectroscopic-like $T_{\rm sl}$
//! - Adiabatic entropy $K(r) = k_B T_e n_e^{-2/3}$ [keV cm$^2$] with 16/84th scatter
//! - Thermal pressure $P_{\rm th}(r)$, NFW+gas enclosed mass $M_{\rm enc}(<r)$, hydrostatic equilibrium
//!   mass $M_{\rm HSE}(<r)$, and hydrostatic mass bias $b_{\rm HSE} = 1 - M_{\rm HSE}/M_{\rm true}$
//! - Radiative cooling time $t_{\rm cool}$ (Sutherland & Dopita 1993 / Wiersma+09), gravitational
//!   free-fall time $t_{\rm ff}$, and Voit et al. (2015) precipitation ratio $t_{\rm cool}/t_{\rm ff}$
//! - Multi-phase radial gas mass flux $\dot{M}_{\rm in/out}$ [$M_\odot\,\mathrm{yr}^{-1}$] separated
//!   into Cold ($T < 10^{4.5}\,\mathrm{K}$), Warm ($10^{4.5} \le T < 10^{5.5}\,\mathrm{K}$), and
//!   Hot ($T \ge 10^{5.5}\,\mathrm{K}$) phases
//! - Cool-Core & Relaxedness Scorecard (Hudson+10, Voit+15, Lehle+24 TNG-Cluster metrics)
//! - RFC-4180 CSV and ApJ/MNRAS `deluxetable` LaTeX exporters

use crate::ionization::{FixedRedshiftCloudyLut, IonId, IonizationModel, NH_MAX, NH_MIN, T_MAX, T_MIN, Z_MAX, Z_MIN};
use crate::snapshot::GasSnapshot;
use crate::volume::cooling_lambda_cgs;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Instant;

/// Boltzmann constant in erg K^-1.
pub const K_B_ERG: f64 = 1.380_649e-16;
/// Boltzmann constant in keV K^-1.
pub const K_B_KEV: f64 = 8.617_333_262e-8;
/// Gravitational constant in cm^3 g^-1 s^-2.
pub const G_CGS: f64 = 6.674_30e-8;
/// Proton mass in g.
pub const M_P_G: f64 = 1.672_621_923_69e-24;
/// Solar mass in g (canonical IAU 2015 Resolution B3 value from [`crate::cosmology::MSUN_G`]).
pub const MSUN_G: f64 = crate::cosmology::MSUN_G;
/// Kiloparsec in cm.
pub const KPC_CM: f64 = 3.085_677_58e21;
/// Megaparsec in cm.
pub const MPC_CM: f64 = 3.085_677_58e24;
/// Julian year in s.
pub const YR_S: f64 = 3.155_76e7;
/// Gigayear in s.
pub const GYR_S: f64 = 3.155_76e16;
/// Primordial hydrogen mass fraction (Planck15 / IllustrisTNG).
pub const HYDROGEN_MASS_FRAC: f64 = 0.76;
/// Nuclear particle-to-hydrogen number ratio $(n_{\rm H} + n_{\rm He}) / n_{\rm H} = 1 + Y/(4X) \approx 1.07895$.
pub const N_NUCLEI_OVER_NH: f64 = 1.0 + (1.0 - HYDROGEN_MASS_FRAC) / (4.0 * HYDROGEN_MASS_FRAC);
/// Fully ionized electron-to-hydrogen number ratio $n_e / n_{\rm H} = 1 + 2 Y/(4X) \approx 1.15789$.
pub const NE_OVER_NH_IONIZED: f64 =
    1.0 + 2.0 * (1.0 - HYDROGEN_MASS_FRAC) / (4.0 * HYDROGEN_MASS_FRAC);
/// Total particle-to-electron number ratio $n_{\rm tot} / n_e = 1 + (n_{\rm nuclei}/n_{\rm H}) / (n_e/n_{\rm H}) \approx 1.93182$.
pub const NTOT_OVER_NE_IONIZED: f64 = 1.0 + N_NUCLEI_OVER_NH / NE_OVER_NH_IONIZED;
/// Temperature threshold for Mazzotta et al. (2004) spectroscopic-like temperature: $0.5\,\mathrm{keV}$.
pub const MAZZOTTA_MIN_TEMP_K: f64 = 0.5 / K_B_KEV;
/// Cold-phase upper temperature boundary: $10^{4.5}\,\mathrm{K}$.
pub const T_COLD_MAX_K: f64 = 31_622.776_601_683_792;
/// Warm-phase upper temperature boundary: $10^{5.5}\,\mathrm{K}$.
pub const T_WARM_MAX_K: f64 = 316_227.766_016_837_9;
/// Conversion factor from $(M_\odot \cdot \mathrm{km\,s^{-1}} / \mathrm{kpc})$ to $M_\odot\,\mathrm{yr}^{-1}$.
pub const MDOT_KMS_OVER_KPC_TO_PER_YR: f64 = (1.0e5 * YR_S) / KPC_CM;

/// Minimum allowed radial bin count.
pub const MIN_PROFILE_BINS: usize = 8;
/// Default radial bin count.
pub const DEFAULT_PROFILE_BINS: usize = 24;
/// Maximum allowed radial bin count.
pub const MAX_PROFILE_BINS: usize = 64;

/// Azimuthal / polar sector selection relative to the galaxy disk plane.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RadialProfileSector {
    /// Full $4\pi$ spherical shells.
    #[default]
    #[serde(alias = "all", alias = "AllSky", alias = "all-sky")]
    AllSky,
    /// Disk / major-axis sector ($|\Phi| < 30^\circ$ from the disk midplane).
    #[serde(alias = "disk", alias = "major", alias = "MajorDisk", alias = "major-disk")]
    MajorDisk,
    /// Biconical outflow / minor-axis sector ($|\Phi| > 60^\circ$ from the disk midplane).
    #[serde(
        alias = "outflow",
        alias = "minor",
        alias = "MinorOutflow",
        alias = "minor-outflow"
    )]
    MinorOutflow,
}

impl RadialProfileSector {
    pub fn as_str(self) -> &'static str {
        match self {
            Self::AllSky => "all_sky",
            Self::MajorDisk => "major_disk",
            Self::MinorOutflow => "minor_outflow",
        }
    }

    pub fn display_label(self) -> &'static str {
        match self {
            Self::AllSky => "All-Sky (4pi)",
            Self::MajorDisk => "Major / Disk (|Phi| < 30 deg)",
            Self::MinorOutflow => "Minor / Outflow (|Phi| > 60 deg)",
        }
    }
}

/// Configuration for 3D spherical / sector-decomposed radial thermodynamic profiling.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialProfileRequest {
    #[serde(default = "default_profile_bins")]
    pub n_bins: usize,
    #[serde(default)]
    pub r_min_kpc: Option<f64>,
    #[serde(default)]
    pub r_max_kpc: Option<f64>,
    #[serde(default)]
    pub sector: RadialProfileSector,
    #[serde(default)]
    pub r200c_kpc: Option<f64>,
    #[serde(default)]
    pub r500c_kpc: Option<f64>,
    #[serde(default)]
    pub m200c_msun: Option<f64>,
    #[serde(default)]
    pub mstar_msun: Option<f64>,
}

fn default_profile_bins() -> usize {
    DEFAULT_PROFILE_BINS
}

impl Default for RadialProfileRequest {
    fn default() -> Self {
        Self {
            n_bins: DEFAULT_PROFILE_BINS,
            r_min_kpc: None,
            r_max_kpc: None,
            sector: RadialProfileSector::AllSky,
            r200c_kpc: None,
            r500c_kpc: None,
            m200c_msun: None,
            mstar_msun: None,
        }
    }
}

/// Per-shell thermodynamic, hydrostatic, precipitation, and multi-phase mass-flux measurements.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialShellBin {
    pub r_inner_kpc: f64,
    pub r_mid_kpc: f64,
    pub r_outer_kpc: f64,
    pub r_over_r200: f64,
    pub r_over_r500: f64,
    pub cell_count: usize,
    /// Volume-weighted electron number density $n_e$ [cm^-3].
    pub ne_cm3: f64,
    /// Median cell electron number density $n_e$ [cm^-3].
    pub ne_median_cm3: f64,
    /// 16th percentile electron number density [cm^-3].
    pub ne_p16: f64,
    /// 84th percentile electron number density [cm^-3].
    pub ne_p84: f64,
    /// Volume-weighted hydrogen number density $n_{\rm H}$ [cm^-3].
    pub nh_cm3: f64,
    /// Mass-weighted temperature $T_{\rm mw}$ [K].
    pub t_mw_k: f64,
    /// Mass-weighted temperature $T_{\rm mw}$ [keV].
    pub t_mw_kev: f64,
    /// Mazzotta et al. (2004) spectroscopic-like temperature $T_{\rm sl}$ [keV] over $T > 0.5\,\mathrm{keV}$.
    pub t_sl_kev: Option<f64>,
    /// Mass-weighted metallicity $Z$ [$Z_\odot$].
    pub z_mw_zsun: f64,
    /// Adiabatic entropy $K(r) = k_B T_e n_e^{-2/3}$ [keV cm^2] (median across shell cells).
    pub entropy_kev_cm2: f64,
    /// 16th percentile adiabatic entropy [keV cm^2].
    pub entropy_p16: f64,
    /// 84th percentile adiabatic entropy [keV cm^2].
    pub entropy_p84: f64,
    /// Volume-weighted thermal pressure $P_{\rm th} = n_{\rm tot} k_B T$ [erg cm^-3].
    pub pth_erg_cm3: f64,
    /// Cumulative full-sky enclosed gas mass $M_{\rm gas}(<r_{\rm mid})$ [$M_\odot$].
    pub m_enc_gas_msun: f64,
    /// Cumulative full-sky enclosed total mass (gas + stars + NFW DM) $M_{\rm enc}(<r_{\rm mid})$ [$M_\odot$].
    pub m_enc_total_msun: f64,
    /// Hydrostatic equilibrium mass $M_{\rm HSE}(<r_{\rm mid})$ [$M_\odot$].
    pub m_hse_msun: Option<f64>,
    /// Hydrostatic mass bias $b_{\rm HSE} = 1 - M_{\rm HSE} / M_{\rm enc,total}$.
    pub b_hse: Option<f64>,
    /// Radiative cooling time $t_{\rm cool}$ [Gyr] (Sutherland & Dopita 1993 / Wiersma+09).
    pub tcool_gyr: f64,
    /// Gravitational free-fall time $t_{\rm ff} = \sqrt{2 r / g(r)}$ [Gyr].
    pub tff_gyr: f64,
    /// Voit et al. (2015) precipitation ratio $t_{\rm cool} / t_{\rm ff}$.
    pub tcool_over_tff: f64,
    /// Cold-phase ($T < 10^{4.5}\,\mathrm{K}$) inward mass flux ($\le 0$) [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_in_cold: f64,
    /// Cold-phase ($T < 10^{4.5}\,\mathrm{K}$) outward mass flux ($\ge 0$) [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_out_cold: f64,
    /// Warm-phase ($10^{4.5} \le T < 10^{5.5}\,\mathrm{K}$) inward mass flux ($\le 0$) [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_in_warm: f64,
    /// Warm-phase ($10^{4.5} \le T < 10^{5.5}\,\mathrm{K}$) outward mass flux ($\ge 0$) [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_out_warm: f64,
    /// Hot-phase ($T \ge 10^{5.5}\,\mathrm{K}$) inward mass flux ($\le 0$) [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_in_hot: f64,
    /// Hot-phase ($T \ge 10^{5.5}\,\mathrm{K}$) outward mass flux ($\ge 0$) [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_out_hot: f64,
    /// Net radial mass flux across all phases [$M_\odot\,\mathrm{yr}^{-1}$].
    pub mdot_net_msun_yr: f64,
}

/// Cool-Core & Dynamical Relaxedness Scorecard (Hudson+10; Voit+15; TNG-Cluster Lehle+24).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CoolCoreScorecard {
    /// Central cooling time $t_{\rm cool,0}$ [Gyr] inside $0.012 R_{500c}$ (or innermost populated bin).
    pub tcool0_gyr: f64,
    /// Central adiabatic entropy $K_0$ [keV cm^2].
    pub k0_kev_cm2: f64,
    /// Central electron number density $n_{e,0}$ [cm^-3].
    pub ne0_cm3: f64,
    /// X-ray surface-brightness concentration $c_{\rm SB} = S_X(<40\,\mathrm{kpc}) / S_X(<400\,\mathrm{kpc})$.
    pub c_sb: f64,
    /// Central electron density cuspiness $\alpha_{\rm SB} = -d\ln n_e / d\ln r$ at $0.04 R_{500c}$.
    pub alpha_sb: f64,
    /// Minimum precipitation ratio $\min(t_{\rm cool}/t_{\rm ff})$ across $0.01\text{–}0.5 R_{200c}$.
    pub min_tcool_tff: f64,
    /// Median hydrostatic mass bias $b_{\rm HSE}$ across well-constrained radial shells.
    pub b_hse_median: Option<f64>,
    /// Human-readable Hudson+10 / Lehle+24 classification.
    pub classification: String,
    /// Short classification code (`"SCC"`, `"WCC"`, or `"NCC"`).
    pub classification_code: String,
    /// 3D gas center-of-mass offset $\Delta r / R_{200c}$ within $R_{200c}$.
    pub com_offset_r200: f64,
    /// Dynamical state (`"Relaxed"` if $\Delta r / R_{200c} < 0.07$ else `"Disturbed"`).
    pub relaxedness_label: String,
}

/// Complete radial thermodynamic, precipitation, and mass-flux profile output.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialProfileResult {
    pub bins: Vec<RadialShellBin>,
    pub sector: RadialProfileSector,
    pub scorecard: CoolCoreScorecard,
    pub source_kind: String,
    pub snapshot_name: String,
    pub num_cells: usize,
    pub r200c_kpc: f64,
    pub r500c_kpc: f64,
    pub m200c_msun: f64,
    pub redshift: f64,
    pub elapsed_ms: f64,
}

/// Halo metadata for generating an analytical Virial NFW + double-$\beta$ reference profile
/// when viewing a hosted catalog object without a locally loaded 3D snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloReferenceMeta {
    #[serde(default)]
    pub name: Option<String>,
    #[serde(default)]
    pub scale: Option<String>,
    #[serde(default)]
    pub m200c: Option<f64>,
    #[serde(default)]
    pub r200c: Option<f64>,
    #[serde(default)]
    pub mstar: Option<f64>,
    #[serde(default)]
    pub redshift: Option<f64>,
}

/// Critical density of the Universe $\rho_{\rm crit}(z)$ in $M_\odot\,\mathrm{kpc}^{-3}$
/// (canonical Planck 2018, delegated to `cosmology::planck18_rho_crit_msun_kpc3`).
#[inline]
pub fn rho_crit_msun_kpc3(redshift: f64) -> f64 {
    crate::cosmology::planck18_rho_crit_msun_kpc3(redshift)
}

/// Infer virial mass $M_{200c}$ [$M_\odot$] from $R_{200c}$ [kpc] and redshift $z$ under
/// an explicit flat $\Lambda$CDM cosmology.
#[inline]
pub fn infer_m200c_from_r200c_cosmo(
    r200c_kpc: f64,
    redshift: f64,
    cosmo: crate::cosmology::FlatLcdmCosmology,
) -> f64 {
    if !r200c_kpc.is_finite() || !redshift.is_finite() {
        return 0.0;
    }
    let r = r200c_kpc.max(0.1);
    let val =
        (4.0 * std::f64::consts::PI / 3.0) * 200.0 * cosmo.rho_crit_msun_kpc3(redshift) * r * r * r;
    if val.is_finite() { val } else { 0.0 }
}

/// Infer virial radius $R_{200c}$ [kpc] from $M_{200c}$ [$M_\odot$] and redshift $z$ under
/// an explicit flat $\Lambda$CDM cosmology.
#[inline]
pub fn infer_r200c_from_m200c_cosmo(
    m200c_msun: f64,
    redshift: f64,
    cosmo: crate::cosmology::FlatLcdmCosmology,
) -> f64 {
    if !m200c_msun.is_finite() || !redshift.is_finite() {
        return 0.0;
    }
    let m = m200c_msun.max(1e6);
    let denom = (4.0 * std::f64::consts::PI / 3.0) * 200.0 * cosmo.rho_crit_msun_kpc3(redshift);
    if !denom.is_finite() || denom <= 0.0 {
        return 0.0;
    }
    let val = (m / denom).cbrt();
    if val.is_finite() { val } else { 0.0 }
}

/// Infer virial mass $M_{200c}$ [$M_\odot$] from $R_{200c}$ [kpc] and redshift $z$ (Planck 2018).
#[inline]
pub fn infer_m200c_from_r200c(r200c_kpc: f64, redshift: f64) -> f64 {
    infer_m200c_from_r200c_cosmo(
        r200c_kpc,
        redshift,
        crate::cosmology::FlatLcdmCosmology::PLANCK18,
    )
}

/// Infer virial radius $R_{200c}$ [kpc] from $M_{200c}$ [$M_\odot$] and redshift $z$ (Planck 2018).
#[inline]
pub fn infer_r200c_from_m200c(m200c_msun: f64, redshift: f64) -> f64 {
    infer_r200c_from_m200c_cosmo(
        m200c_msun,
        redshift,
        crate::cosmology::FlatLcdmCosmology::PLANCK18,
    )
}

/// Dutton & Macciò (2014) NFW halo concentration $c_{200c}(M_{200c}, z)$,
/// delegated to the canonical evolving relation in `dm_halos::dutton_maccio14_c200c`.
#[inline]
pub fn nfw_concentration_c200(m200c_msun: f64, redshift: f64) -> f64 {
    crate::dm_halos::dutton_maccio14_c200c(m200c_msun, redshift)
}

/// Cancellation-free NFW enclosed mass function $f(u) = \ln(1 + u) - u / (1 + u)$.
///
/// Uses a 5-term Taylor series for $u < 10^{-3}$ to avoid catastrophic cancellation
/// of the leading $O(u)$ terms at small radii.
#[inline]
pub(crate) fn nfw_mass_fn(u: f64) -> f64 {
    if !u.is_finite() || u <= 0.0 {
        return 0.0;
    }
    if u < 1.0e-3 {
        u * u * (0.5 + u * (-2.0 / 3.0 + u * (0.75 + u * (-0.8 + u * (5.0 / 6.0)))))
    } else {
        u.ln_1p() - u / (1.0 + u)
    }
}

/// NFW enclosed mass fraction $M_{\rm NFW}(<r) / M_{\rm NFW}(<R_{200c})$.
#[inline]
pub fn nfw_enclosed_fraction(r_kpc: f64, r200c_kpc: f64, c200: f64) -> f64 {
    if !r_kpc.is_finite()
        || !r200c_kpc.is_finite()
        || !c200.is_finite()
        || r_kpc <= 0.0
        || r200c_kpc <= 0.0
    {
        return 0.0;
    }
    let c = c200.max(1.0);
    let rs = r200c_kpc / c;
    let x = r_kpc / rs;
    let fc = nfw_mass_fn(c).max(1e-12);
    nfw_mass_fn(x) / fc
}

/// Soft/hard X-ray band ($0.5\text{–}2\,\mathrm{keV}$) emissivity weighting proxy $\Lambda_X(T, Z)$
/// for computing the Hudson+10 / Lehle+24 X-ray surface-brightness concentration $c_{\rm SB}$.
#[inline]
#[allow(dead_code)]
fn xray_band_lambda_proxy(temp_k: f64, z_zsun: f64) -> f64 {
    if !temp_k.is_finite() {
        return 0.0;
    }
    let kt_kev = temp_k.max(100.0) * K_B_KEV;
    if kt_kev < 0.08 {
        return 0.0;
    }
    // Bremsstrahlung + soft-X-ray Fe-L/O-K line enhancement around 0.5-2 keV
    let brem = kt_kev.sqrt() * (-0.5 / kt_kev).exp();
    let log_kt = kt_kev.log10();
    let z_clamped = if z_zsun.is_finite() {
        z_zsun.clamp(0.01, 5.0)
    } else {
        0.01
    };
    let line_bump = z_clamped * 1.6 * (-((log_kt + 0.05) / 0.35).powi(2)).exp();
    (brem + line_bump).max(0.0)
}

/// Precomputed cubic-Hermite 1D LUT in `u = ln(kT_keV)` for the two temperature-only
/// factors of `xray_band_lambda_proxy`:
/// - `brem_exp(u) = exp(-0.5 / kT_keV)` (multiplied by `t_sqrt * sqrt(K_B_KEV)`)
/// - `line_fn(u)  = 1.6 * exp(-((log10(kT_keV) + 0.05) / 0.35)^2)` (multiplied by `Z_clamped`)
///
/// Achieves < 1e-12 relative accuracy across `[0.08, 100.0] keV` with a single `ln()` and zero `exp()`/`sqrt()`.
struct XrayProxyLut {
    u_min: f64,
    inv_h: f64,
    /// Packed `[brem_val, brem_dh, line_val, line_dh]` per knot.
    knots: Vec<[f64; 4]>,
}

const XRAY_LUT_BINS: usize = 16384;
const XRAY_KT_MIN: f64 = 0.08;
const XRAY_KT_MAX: f64 = 100.0;

fn xray_proxy_lut() -> &'static XrayProxyLut {
    static LUT: OnceLock<XrayProxyLut> = OnceLock::new();
    LUT.get_or_init(|| {
        let u_min = XRAY_KT_MIN.ln();
        let u_max = XRAY_KT_MAX.ln();
        let h = (u_max - u_min) / (XRAY_LUT_BINS as f64);
        let inv_ln10 = 1.0 / std::f64::consts::LN_10;
        let dw_du = inv_ln10 / 0.35;
        let mut knots = Vec::with_capacity(XRAY_LUT_BINS + 1);
        for k in 0..=XRAY_LUT_BINS {
            let u = u_min + (k as f64) * h;
            let kt = u.exp();
            let inv_kt = 1.0 / kt;
            let brem_exp = (-0.5 * inv_kt).exp();
            let brem_du = brem_exp * (0.5 * inv_kt);

            let log_kt = u * inv_ln10;
            let w = (log_kt + 0.05) / 0.35;
            let line_val = 1.6 * (-(w * w)).exp();
            let line_du = line_val * (-2.0 * w * dw_du);

            knots.push([brem_exp, brem_du * h, line_val, line_du * h]);
        }
        XrayProxyLut {
            u_min,
            inv_h: 1.0 / h,
            knots,
        }
    })
}

/// Fast separable evaluation of `xray_band_lambda_proxy(temp_k, z_zsun)` using a
/// caller-hoisted `&XrayProxyLut` (avoiding per-cell `OnceLock` loads inside hot loops).
#[inline]
fn xray_band_lambda_proxy_with_lut(
    lut: &XrayProxyLut,
    temp_k: f64,
    t_sqrt_cached: f64,
    z_zsun: f64,
) -> f64 {
    const SQRT_K_B_KEV: f64 = 0.000_293_552_946_876_709_1; // K_B_KEV.sqrt()
    if !temp_k.is_finite() || !t_sqrt_cached.is_finite() {
        return 0.0;
    }
    let kt_kev = temp_k.max(100.0) * K_B_KEV;
    if kt_kev < XRAY_KT_MIN {
        return 0.0;
    }
    let kt_sqrt = t_sqrt_cached * SQRT_K_B_KEV;
    if kt_kev >= XRAY_KT_MAX {
        return (kt_sqrt * (-0.5 / kt_kev).exp()).max(0.0);
    }
    let pos = ((kt_kev.ln() - lut.u_min) * lut.inv_h).clamp(0.0, XRAY_LUT_BINS as f64);
    let idx = (pos as usize).min(XRAY_LUT_BINS - 1);
    let s = pos - (idx as f64);
    let s2 = s * s;
    let s3 = s2 * s;
    let h00 = 2.0 * s3 - 3.0 * s2 + 1.0;
    let h10 = s3 - 2.0 * s2 + s;
    let h01 = -2.0 * s3 + 3.0 * s2;
    let h11 = s3 - s2;

    let k0 = lut.knots[idx];
    let k1 = lut.knots[idx + 1];
    let brem_exp = h00 * k0[0] + h10 * k0[1] + h01 * k1[0] + h11 * k1[1];
    let line_fn = h00 * k0[2] + h10 * k0[3] + h01 * k1[2] + h11 * k1[3];

    let z_clamped = if z_zsun.is_finite() {
        z_zsun.clamp(0.01, 5.0)
    } else {
        0.01
    };
    (kt_sqrt * brem_exp + z_clamped * line_fn).max(0.0)
}

/// Fast separable evaluation of `xray_band_lambda_proxy(temp_k, z_zsun)` reusing
/// the already-computed `t_sqrt_cached = temp_k.sqrt()` and the 1D cubic-Hermite LUT.
#[inline]
#[cfg(test)]
fn xray_band_lambda_proxy_fast(temp_k: f64, t_sqrt_cached: f64, z_zsun: f64) -> f64 {
    xray_band_lambda_proxy_with_lut(xray_proxy_lut(), temp_k, t_sqrt_cached, z_zsun)
}

/// Electron number density from hydrogen number density and neutral fraction:
/// $n_e = n_{\rm H} \cdot \max(1 - x_{\rm HI}, 10^{-4}) \cdot 1.16$.
#[inline]
pub fn electron_density_cm3(nh_cm3: f64, x_hi: f64) -> f64 {
    if !nh_cm3.is_finite() {
        return 0.0;
    }
    let x = if x_hi.is_finite() {
        x_hi.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let ion_frac = (1.0 - x).max(1.0e-4);
    nh_cm3.max(1.0e-12) * ion_frac * NE_OVER_NH_IONIZED
}

/// Partition finite values to the front of `vals` in-place (zero allocation, leaving
/// all-finite slices untouched in their original order).
fn partition_finite_f64(vals: &mut [f64]) -> &mut [f64] {
    let mut valid = 0usize;
    for i in 0..vals.len() {
        if vals[i].is_finite() {
            if i != valid {
                vals.swap(i, valid);
            }
            valid += 1;
        }
    }
    &mut vals[..valid]
}

/// Partition finite values to the front of `vals` in-place (zero allocation, leaving
/// all-finite slices untouched in their original order).
fn partition_finite_f32(vals: &mut [f32]) -> &mut [f32] {
    let mut valid = 0usize;
    for i in 0..vals.len() {
        if vals[i].is_finite() {
            if i != valid {
                vals.swap(i, valid);
            }
            valid += 1;
        }
    }
    &mut vals[..valid]
}

#[inline]
fn finite_or_zero(x: f64) -> f64 {
    if x.is_finite() { x } else { 0.0 }
}

/// Linear-time $O(N)$ quantile extraction on a mutable slice of `f64` values,
/// ignoring any non-finite (`NaN`/`Inf`) entries and returning `0.0` if empty or `q` is non-finite.
fn fast_quantile(vals: &mut [f64], q: f64) -> f64 {
    if !q.is_finite() {
        return 0.0;
    }
    let vals = partition_finite_f64(vals);
    let n = vals.len();
    if n == 0 {
        return 0.0;
    }
    if n == 1 {
        return vals[0];
    }
    let idx = ((n - 1) as f64 * q.clamp(0.0, 1.0)).round() as usize;
    let (_, mid, _) = vals.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
    *mid
}

/// Linear-time $O(N)$ quantile extraction on a mutable slice of `f32` values,
/// ignoring any non-finite (`NaN`/`Inf`) entries and returning `0.0` if empty or `q` is non-finite.
#[cfg(test)]
fn fast_quantile_f32(vals: &mut [f32], q: f64) -> f64 {
    if !q.is_finite() {
        return 0.0;
    }
    let vals = partition_finite_f32(vals);
    let n = vals.len();
    if n == 0 {
        return 0.0;
    }
    if n == 1 {
        return vals[0] as f64;
    }
    let idx = ((n - 1) as f64 * q.clamp(0.0, 1.0)).round() as usize;
    let (_, mid, _) = vals.select_nth_unstable_by(idx, |a, b| a.total_cmp(b));
    *mid as f64
}

/// Extract `(p16, p50, p84)` quantiles in a single divide-and-conquer pass over `vals`,
/// ignoring any non-finite (`NaN`/`Inf`) entries, partitioning at `i50` first, then
/// partitioning only `..i50` for `p16` and `i50+1..` for `p84`.
fn fast_quantiles_16_50_84_f32(vals: &mut [f32]) -> (f64, f64, f64) {
    let vals = partition_finite_f32(vals);
    let n = vals.len();
    if n == 0 {
        return (0.0, 0.0, 0.0);
    }
    if n == 1 {
        let v = vals[0] as f64;
        return (v, v, v);
    }
    let last = (n - 1) as f64;
    let i16 = (last * 0.16).round() as usize;
    let i50 = (last * 0.50).round() as usize;
    let i84 = (last * 0.84).round() as usize;

    let (left, mid50, right) = vals.select_nth_unstable_by(i50, |a, b| a.total_cmp(b));
    let p50 = *mid50 as f64;

    let p16 = if i16 < i50 {
        let (_, m16, _) = left.select_nth_unstable_by(i16, |a, b| a.total_cmp(b));
        *m16 as f64
    } else {
        p50
    };

    let p84 = if i84 > i50 {
        let (_, m84, _) = right.select_nth_unstable_by(i84 - i50 - 1, |a, b| a.total_cmp(b));
        *m84 as f64
    } else {
        p50
    };

    (p16, p50, p84)
}

/// Classify Cool-Core state using Hudson et al. (2010) and Lehle et al. (2024) thresholds:
/// - Strong Cool Core (SCC): $t_{\rm cool,0} < 1\,\mathrm{Gyr}$ or $K_0 < 30\,\mathrm{keV\,cm^2}$
/// - Weak Cool Core (WCC): $1 \le t_{\rm cool,0} \le 7.7\,\mathrm{Gyr}$
/// - Non-Cool Core (NCC): $t_{\rm cool,0} > 7.7\,\mathrm{Gyr}$
pub fn classify_cool_core(tcool0_gyr: f64, k0_kev_cm2: f64) -> (&'static str, &'static str) {
    if tcool0_gyr < 1.0 || k0_kev_cm2 < 30.0 {
        ("Strong Cool Core (SCC)", "SCC")
    } else if tcool0_gyr <= 7.7 {
        ("Weak Cool Core (WCC)", "WCC")
    } else {
        ("Non-Cool Core (NCC)", "NCC")
    }
}

/// Thread-local accumulator for a single radial shell during the `rayon` parallel scan.
#[derive(Default, Clone)]
struct ShellAccum {
    cell_count: usize,
    sum_vol: f64,
    sum_ne_vol: f64,
    sum_nh_vol: f64,
    sum_pth_vol: f64,
    sum_mass: f64,
    sum_mass_t: f64,
    sum_mass_z: f64,
    sum_tsl_num: f64,
    sum_tsl_den: f64,
    mdot_in_cold: f64,
    mdot_out_cold: f64,
    mdot_in_warm: f64,
    mdot_out_warm: f64,
    mdot_in_hot: f64,
    mdot_out_hot: f64,
    ne_samples: Vec<f32>,
    k_samples: Vec<f32>,
}

impl ShellAccum {
    fn merge(&mut self, mut other: Self) {
        self.cell_count += other.cell_count;
        self.sum_vol += other.sum_vol;
        self.sum_ne_vol += other.sum_ne_vol;
        self.sum_nh_vol += other.sum_nh_vol;
        self.sum_pth_vol += other.sum_pth_vol;
        self.sum_mass += other.sum_mass;
        self.sum_mass_t += other.sum_mass_t;
        self.sum_mass_z += other.sum_mass_z;
        self.sum_tsl_num += other.sum_tsl_num;
        self.sum_tsl_den += other.sum_tsl_den;
        self.mdot_in_cold += other.mdot_in_cold;
        self.mdot_out_cold += other.mdot_out_cold;
        self.mdot_in_warm += other.mdot_in_warm;
        self.mdot_out_warm += other.mdot_out_warm;
        self.mdot_in_hot += other.mdot_in_hot;
        self.mdot_out_hot += other.mdot_out_hot;
        if self.ne_samples.len() < other.ne_samples.len() {
            std::mem::swap(&mut self.ne_samples, &mut other.ne_samples);
            std::mem::swap(&mut self.k_samples, &mut other.k_samples);
        }
        self.ne_samples.extend_from_slice(&other.ne_samples);
        self.k_samples.extend_from_slice(&other.k_samples);
    }
}

/// Thread-local global reduction state across all cells.
struct PassAccum {
    shells: Vec<ShellAccum>,
    /// Full-sky gas mass per shell (for gravity $M_{\rm enc}(<r)$ even in sector mode).
    all_sky_shell_mass: Vec<f64>,
    /// Full-sky gas mass inside `r_min_kpc`.
    all_sky_inner_mass: f64,
    /// Full-sky gas mass inside `r200c_kpc`.
    all_sky_mass_r200: f64,
    /// Gas center-of-mass accumulators inside `r200c_kpc`.
    com_mx: f64,
    com_my: f64,
    com_mz: f64,
    com_m: f64,
    /// Core aperture ($r < 0.012 R_{500c}$) accumulators for Cool-Core scorecard.
    core_count: usize,
    core_vol: f64,
    core_ne_vol: f64,
    core_nh_vol: f64,
    core_mass: f64,
    core_mass_t: f64,
    core_mass_z: f64,
    /// X-ray surface brightness concentration accumulators ($< r_{\rm inner\_sb}$ vs $< r_{\rm outer\_sb}$).
    sx_inner_xray: f64,
    sx_outer_xray: f64,
    sx_inner_bol: f64,
    sx_outer_bol: f64,
}

impl PassAccum {
    fn new(n_bins: usize) -> Self {
        Self {
            shells: vec![ShellAccum::default(); n_bins],
            all_sky_shell_mass: vec![0.0; n_bins],
            all_sky_inner_mass: 0.0,
            all_sky_mass_r200: 0.0,
            com_mx: 0.0,
            com_my: 0.0,
            com_mz: 0.0,
            com_m: 0.0,
            core_count: 0,
            core_vol: 0.0,
            core_ne_vol: 0.0,
            core_nh_vol: 0.0,
            core_mass: 0.0,
            core_mass_t: 0.0,
            core_mass_z: 0.0,
            sx_inner_xray: 0.0,
            sx_outer_xray: 0.0,
            sx_inner_bol: 0.0,
            sx_outer_bol: 0.0,
        }
    }

    fn merge(mut self, other: Self) -> Self {
        for (a, b) in self.shells.iter_mut().zip(other.shells) {
            a.merge(b);
        }
        for (a, b) in self
            .all_sky_shell_mass
            .iter_mut()
            .zip(other.all_sky_shell_mass)
        {
            *a += b;
        }
        self.all_sky_inner_mass += other.all_sky_inner_mass;
        self.all_sky_mass_r200 += other.all_sky_mass_r200;
        self.com_mx += other.com_mx;
        self.com_my += other.com_my;
        self.com_mz += other.com_mz;
        self.com_m += other.com_m;
        self.core_count += other.core_count;
        self.core_vol += other.core_vol;
        self.core_ne_vol += other.core_ne_vol;
        self.core_nh_vol += other.core_nh_vol;
        self.core_mass += other.core_mass;
        self.core_mass_t += other.core_mass_t;
        self.core_mass_z += other.core_mass_z;
        self.sx_inner_xray += other.sx_inner_xray;
        self.sx_outer_xray += other.sx_outer_xray;
        self.sx_inner_bol += other.sx_inner_bol;
        self.sx_outer_bol += other.sx_outer_bol;
        self
    }
}

/// Normalize a 3D direction vector, falling back to `[0, 0, 1]` if degenerate.
#[inline]
fn normalize_axis(v: [f64; 3]) -> [f64; 3] {
    let n2 = v[0] * v[0] + v[1] * v[1] + v[2] * v[2];
    if n2.is_finite() && n2 > 1.0e-12 {
        let inv = 1.0 / n2.sqrt();
        [v[0] * inv, v[1] * inv, v[2] * inv]
    } else {
        [0.0, 0.0, 1.0]
    }
}

/// Compute 3D spherical or sector-decomposed thermodynamic, precipitation, hydrostatic,
/// and multi-phase mass-flux radial profiles directly from a `GasSnapshot`.
pub fn compute_radial_profiles(
    snap: &GasSnapshot,
    req: &RadialProfileRequest,
) -> RadialProfileResult {
    let t0 = Instant::now();
    let n_bins = req.n_bins.clamp(MIN_PROFILE_BINS, MAX_PROFILE_BINS);
    let n_cells = snap.len();
    let redshift = if snap.meta.redshift.is_finite() && snap.meta.redshift >= 0.0 {
        snap.meta.redshift
    } else {
        0.0
    };
    let center = snap.effective_center_kpc();
    let v_bulk = snap.bulk_velocity_kms();
    let lhat = normalize_axis(snap.meta.lhat);

    // Determine R200c, R500c, M200c
    let r200c_kpc = req
        .r200c_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| {
            if snap.meta.rvir_kpc.is_finite() && snap.meta.rvir_kpc > 0.0 {
                snap.meta.rvir_kpc
            } else if snap.meta.view_extent_kpc().is_finite() && snap.meta.view_extent_kpc() > 0.0 {
                snap.meta.view_extent_kpc() * 0.42
            } else {
                220.0
            }
        });
    let r500c_kpc = req
        .r500c_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.65 * r200c_kpc);
    let cosmo = snap.meta.cosmology_or_planck18();
    let m200c_msun = req
        .m200c_msun
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| infer_m200c_from_r200c_cosmo(r200c_kpc, redshift, cosmo));

    // Determine radial bounds: default 0.01 * R200c .. 1.5 * R200c (or snapshot extent)
    let r_min_default = (0.01 * r200c_kpc).max(1.0e-3);
    let r_min_kpc = req
        .r_min_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(r_min_default);
    let r_max_default = if (r_min_kpc * 10.0).is_finite() {
        (1.5 * r200c_kpc).max(r_min_kpc * 10.0)
    } else {
        r_min_kpc
    };
    let r_max_kpc = req
        .r_max_kpc
        .filter(|v| v.is_finite() && *v > r_min_kpc && v.ln() > r_min_kpc.ln())
        .unwrap_or(r_max_default);

    let ln_rmin = r_min_kpc.ln();
    let ln_rmax = r_max_kpc.ln();
    let dlnr = (ln_rmax - ln_rmin) / (n_bins as f64);
    let inv_dlnr = if dlnr.is_finite() && dlnr > 0.0 {
        1.0 / dlnr
    } else {
        0.0
    };

    // Precompute shell edges
    let mut r_edges = Vec::with_capacity(n_bins + 1);
    for i in 0..=n_bins {
        r_edges.push((ln_rmin + (i as f64) * dlnr).exp());
    }

    // Core aperture for Cool-Core scorecard: r < 0.012 * R500c (Hudson+10 / Lehle+24)
    let r_core_kpc = (0.012 * r500c_kpc).max(1.0e-4);

    // X-ray surface brightness concentration apertures: 40 kpc / 400 kpc (scaled for sub-kpc ISM boxes)
    let (r_sb_inner_kpc, r_sb_outer_kpc) = if r_max_kpc >= 80.0 {
        (40.0, 400.0)
    } else {
        (0.1 * r_max_kpc, r_max_kpc)
    };

    // Sector squared-sine thresholds: (r . lhat)^2 vs sin^2(Phi) * r^2
    // avoids calling r2.sqrt() for cells rejected by the sector filter.
    const SIN_30_SQ: f64 = 0.25;
    const SIN_60_SQ: f64 = 0.75;
    let sector = req.sector;

    // Parallel single-pass FP64 accumulation over all gas cells
    const CHUNK: usize = 8192;
    let n_chunks = n_cells.div_ceil(CHUNK);

    let x_slice = &snap.x_kpc;
    let y_slice = &snap.y_kpc;
    let z_slice = &snap.z_kpc;
    let vx_slice = &snap.vx_kms;
    let vy_slice = &snap.vy_kms;
    let vz_slice = &snap.vz_kms;
    let nh_slice = &snap.nh_cm3;
    let t_slice = &snap.temp_k;
    let met_slice = &snap.metallicity_zsun;
    let mass_slice = &snap.mass_msun;

    // Hoist optional electron/neutral-H slices, X-ray LUT, and fixed-redshift HI LUT outside
    // the parallel cell scan to eliminate per-cell OnceLock loads and 16-corner 4D CLOUDY lookups.
    let ne_slice: Option<&[f32]> = if snap.ne_cm3.len() == n_cells {
        Some(&snap.ne_cm3)
    } else {
        None
    };
    let x_hi_slice: &[f32] = &snap.x_hi;
    let xray_lut = xray_proxy_lut();
    let hi_lut: Option<FixedRedshiftCloudyLut> = if ne_slice.is_none() && n_cells > 0 {
        Some(FixedRedshiftCloudyLut::new(
            redshift,
            IonizationModel::default(),
            &[IonId::HI],
        ))
    } else {
        None
    };

    // Precompute squared radial thresholds & log-radius binning constants so cells outside
    // all active apertures or rejected by sector filters skip r2.sqrt() entirely.
    let ln_rmin_sq = 2.0 * ln_rmin;
    let half_inv_dlnr = 0.5 * inv_dlnr;
    let r200c_sq = r200c_kpc * r200c_kpc;
    let r_sb_outer_sq = r_sb_outer_kpc * r_sb_outer_kpc;
    let r_sb_inner_sq = r_sb_inner_kpc * r_sb_inner_kpc;
    let r_core_sq = r_core_kpc * r_core_kpc;
    let r_min_sq = r_min_kpc * r_min_kpc;
    let r_max_sq = r_max_kpc * r_max_kpc;
    let r_active_max_sq = r200c_sq
        .max(r_sb_outer_sq)
        .max(r_core_sq)
        .max(r_max_sq);

    let acc = (0..n_chunks)
        .into_par_iter()
        .fold(
            || PassAccum::new(n_bins),
            |mut local, chunk_idx| {
                let start = chunk_idx * CHUNK;
                let end = (start + CHUNK).min(n_cells);
                for i in start..end {
                    let [dx, dy, dz] = snap.delta_kpc(
                        [x_slice[i] as f64, y_slice[i] as f64, z_slice[i] as f64],
                        center,
                    );
                    let r2 = dx * dx + dy * dy + dz * dz;
                    if !r2.is_finite() || r2 <= 0.0 || r2 > r_active_max_sq {
                        continue;
                    }
                    let nh_raw = nh_slice[i] as f64;
                    let temp_raw = t_slice[i] as f64;
                    let mass_raw = mass_slice[i] as f64;
                    // Reject non-finite or non-positive n_H, T, or mass BEFORE flooring so
                    // NaN / -Inf / 0.0 cannot silently become 1e-12 cm^-3 or 10 K via f64::max.
                    if !nh_raw.is_finite()
                        || !temp_raw.is_finite()
                        || !mass_raw.is_finite()
                        || nh_raw <= 0.0
                        || temp_raw <= 0.0
                        || mass_raw <= 0.0
                    {
                        continue;
                    }
                    let nh = nh_raw.max(1.0e-12);
                    let temp = temp_raw.max(10.0);
                    let met_raw = met_slice[i] as f64;
                    let z_met = if met_raw.is_finite() {
                        met_raw.clamp(1.0e-4, 20.0)
                    } else {
                        1.0e-4
                    };
                    let mass = mass_raw;
                    // Loaded n_e when the bridge filled ne_cm3, else derived via hoisted 3D HI LUT.
                    let ne = if let Some(ns) = ne_slice {
                        let v = ns[i] as f64;
                        if v.is_finite() && v >= 0.0 {
                            v.max(1.0e-16)
                        } else {
                            snap.electron_density(i).max(1.0e-16)
                        }
                    } else {
                        let x_hi_raw = x_hi_slice.get(i).copied().unwrap_or(0.0) as f64;
                        let x_hi = if x_hi_raw.is_finite() && x_hi_raw > 0.0 {
                            x_hi_raw.min(1.0)
                        } else if let Some(ref lut) = hi_lut {
                            let log_nh = nh.log10().clamp(NH_MIN, NH_MAX);
                            let log_z = if met_raw.is_finite() {
                                met_raw.max(1.0e-6).log10().clamp(Z_MIN, Z_MAX)
                            } else {
                                Z_MIN
                            };
                            let log_t = temp.log10().clamp(T_MIN, T_MAX);
                            let frac = lut.ion_fraction_from_log(IonId::HI, log_nh, log_z, log_t);
                            if frac.is_finite() {
                                frac.clamp(0.0, 1.0)
                            } else {
                                0.0
                            }
                        } else {
                            snap.neutral_fraction(i)
                        };
                        let x_hi = if x_hi.is_finite() {
                            x_hi.clamp(0.0, 1.0)
                        } else {
                            0.0
                        };
                        (nh_raw.max(0.0) * (1.0 - x_hi).max(1.0e-4) * NE_OVER_NH_IONIZED)
                            .max(1.0e-16)
                    };
                    // Cell volume proxy V_i = m_i / rho_i proportional to m_i / n_H
                    let vol = mass / nh;

                    // Full-sky mass inside R200c & COM offset
                    if r2 <= r200c_sq {
                        local.all_sky_mass_r200 += mass;
                        local.com_mx += mass * dx;
                        local.com_my += mass * dy;
                        local.com_mz += mass * dz;
                        local.com_m += mass;
                    }

                    // X-ray surface brightness concentration proxy (< 40 kpc / < 400 kpc)
                    let mut t_sqrt_cached = 0.0_f64;
                    if r2 <= r_sb_outer_sq {
                        let ne2_vol = ne * ne * vol;
                        t_sqrt_cached = temp.sqrt();
                        let em_b = ne2_vol * t_sqrt_cached;
                        local.sx_outer_bol += em_b;
                        let em_x = if temp > 9.3e5 {
                            ne2_vol
                                * xray_band_lambda_proxy_with_lut(
                                    xray_lut,
                                    temp,
                                    t_sqrt_cached,
                                    z_met,
                                )
                        } else {
                            0.0
                        };
                        local.sx_outer_xray += em_x;
                        if r2 <= r_sb_inner_sq {
                            local.sx_inner_xray += em_x;
                            local.sx_inner_bol += em_b;
                        }
                    }

                    // Core aperture (< 0.012 R500c) for Cool-Core scorecard
                    if r2 <= r_core_sq {
                        local.core_count += 1;
                        local.core_vol += vol;
                        local.core_ne_vol += ne * vol;
                        local.core_nh_vol += nh * vol;
                        local.core_mass += mass;
                        local.core_mass_t += mass * temp;
                        local.core_mass_z += mass * z_met;
                    }

                    // Full-sky radial mass accounting for gravity M_enc(<r)
                    if r2 < r_min_sq {
                        local.all_sky_inner_mass += mass;
                        continue;
                    }
                    if r2 >= r_max_sq {
                        continue;
                    }
                    let bin_f = (r2.ln() - ln_rmin_sq) * half_inv_dlnr;
                    if !bin_f.is_finite() {
                        continue;
                    }
                    let bin_idx = (bin_f.max(0.0) as usize).min(n_bins - 1);
                    local.all_sky_shell_mass[bin_idx] += mass;

                    // Sector filter in squared space (avoids r2.sqrt() for rejected cells)
                    if sector != RadialProfileSector::AllSky {
                        let dot = dx * lhat[0] + dy * lhat[1] + dz * lhat[2];
                        let dot2 = dot * dot;
                        let in_sector = match sector {
                            RadialProfileSector::AllSky => true,
                            RadialProfileSector::MajorDisk => dot2 < SIN_30_SQ * r2,
                            RadialProfileSector::MinorOutflow => dot2 > SIN_60_SQ * r2,
                        };
                        if !in_sector {
                            continue;
                        }
                    }

                    let sh = &mut local.shells[bin_idx];
                    sh.cell_count += 1;
                    sh.sum_vol += vol;
                    sh.sum_ne_vol += ne * vol;
                    sh.sum_nh_vol += nh * vol;
                    let n_tot = ne + N_NUCLEI_OVER_NH * nh;
                    let pth = n_tot * K_B_ERG * temp;
                    sh.sum_pth_vol += pth * vol;
                    sh.sum_mass += mass;
                    sh.sum_mass_t += mass * temp;
                    sh.sum_mass_z += mass * z_met;

                    // Mazzotta et al. (2004) spectroscopic-like temperature over T > 0.5 keV
                    if temp > MAZZOTTA_MIN_TEMP_K {
                        // T_sl = sum(m * rho * T^0.25) / sum(m * rho * T^-0.75); rho proportional to nH
                        let w_mr = mass * nh;
                        let t_sqrt = if t_sqrt_cached > 0.0 {
                            t_sqrt_cached
                        } else {
                            temp.sqrt()
                        };
                        let t_025 = t_sqrt.sqrt();
                        let t_m075 = t_025 / temp;
                        sh.sum_tsl_num += w_mr * t_025;
                        sh.sum_tsl_den += w_mr * t_m075;
                    }

                    // Per-cell entropy K = k_B T n_e^{-2/3} [keV cm^2]
                    let ne_cbrt = ne.cbrt();
                    let k_cell = (K_B_KEV * temp) / (ne_cbrt * ne_cbrt);
                    let ne_f32 = ne as f32;
                    if ne_f32.is_finite() {
                        sh.ne_samples.push(ne_f32);
                    }
                    let k_f32 = k_cell as f32;
                    if k_f32.is_finite() {
                        sh.k_samples.push(k_f32);
                    }

                    // Radial velocity & multi-phase mass flux (halo rest frame)
                    let vx = vx_slice[i] as f64 - v_bulk[0];
                    let vy = vy_slice[i] as f64 - v_bulk[1];
                    let vz = vz_slice[i] as f64 - v_bulk[2];
                    let v_rad = (dx * vx + dy * vy + dz * vz) / r2.sqrt();
                    if v_rad.is_finite() {
                        let mv = mass * v_rad;
                        if mv.is_finite() {
                            if temp < T_COLD_MAX_K {
                                if mv >= 0.0 {
                                    sh.mdot_out_cold += mv;
                                } else {
                                    sh.mdot_in_cold += mv;
                                }
                            } else if temp < T_WARM_MAX_K {
                                if mv >= 0.0 {
                                    sh.mdot_out_warm += mv;
                                } else {
                                    sh.mdot_in_warm += mv;
                                }
                            } else if mv >= 0.0 {
                                sh.mdot_out_hot += mv;
                            } else {
                                sh.mdot_in_hot += mv;
                            }
                        }
                    }
                }
                local
            },
        )
        .reduce(|| PassAccum::new(n_bins), PassAccum::merge);

    // Optional stellar enclosed mass profile (when mstar_msun is provided or stars are loaded)
    let mstar_total = req.mstar_msun.filter(|v| v.is_finite() && *v > 0.0).unwrap_or(0.0);
    let mut star_shell_frac = vec![0.0_f64; n_bins];
    let mut star_inner_frac = 0.0_f64;
    if mstar_total > 0.0 {
        if let Some(stars) = &snap.stars {
            if !stars.is_empty() {
                let n_stars = stars
                    .len()
                    .min(stars.x_kpc.len())
                    .min(stars.y_kpc.len())
                    .min(stars.z_kpc.len())
                    .min(stars.lum_r.len());
                let (total_w, inner_w, mut shells_w) = if n_stars >= CHUNK {
                    let n_star_chunks = n_stars.div_ceil(CHUNK);
                    (0..n_star_chunks)
                        .into_par_iter()
                        .fold(
                            || (0.0_f64, 0.0_f64, vec![0.0_f64; n_bins]),
                            |mut acc_s, chunk_idx| {
                                let start = chunk_idx * CHUNK;
                                let end = (start + CHUNK).min(n_stars);
                                for i in start..end {
                                    let dx = stars.x_kpc[i] as f64 - center[0];
                                    let dy = stars.y_kpc[i] as f64 - center[1];
                                    let dz = stars.z_kpc[i] as f64 - center[2];
                                    let r2 = dx * dx + dy * dy + dz * dz;
                                    let w_raw = stars.lum_r[i] as f64;
                                    if !r2.is_finite() || !w_raw.is_finite() {
                                        continue;
                                    }
                                    let w = w_raw.max(1.0e-12);
                                    if r2 < r_min_sq {
                                        acc_s.0 += w;
                                        acc_s.1 += w;
                                    } else if r2 < r_max_sq {
                                        let bf = (r2.ln() - ln_rmin_sq) * half_inv_dlnr;
                                        if bf.is_finite() {
                                            let b = (bf.max(0.0) as usize).min(n_bins - 1);
                                            acc_s.0 += w;
                                            acc_s.2[b] += w;
                                        }
                                    } else {
                                        acc_s.0 += w;
                                    }
                                }
                                acc_s
                            },
                        )
                        .reduce(
                            || (0.0_f64, 0.0_f64, vec![0.0_f64; n_bins]),
                            |mut a, b| {
                                a.0 += b.0;
                                a.1 += b.1;
                                for (va, vb) in a.2.iter_mut().zip(b.2.iter()) {
                                    *va += *vb;
                                }
                                a
                            },
                        )
                } else {
                    let mut total_w = 0.0_f64;
                    let mut inner_w = 0.0_f64;
                    let mut shells_w = vec![0.0_f64; n_bins];
                    for i in 0..n_stars {
                        let dx = stars.x_kpc[i] as f64 - center[0];
                        let dy = stars.y_kpc[i] as f64 - center[1];
                        let dz = stars.z_kpc[i] as f64 - center[2];
                        let r2 = dx * dx + dy * dy + dz * dz;
                        let w_raw = stars.lum_r[i] as f64;
                        if !r2.is_finite() || !w_raw.is_finite() {
                            continue;
                        }
                        let w = w_raw.max(1.0e-12);
                        if r2 < r_min_sq {
                            total_w += w;
                            inner_w += w;
                        } else if r2 < r_max_sq {
                            let bf = (r2.ln() - ln_rmin_sq) * half_inv_dlnr;
                            if bf.is_finite() {
                                let b = (bf.max(0.0) as usize).min(n_bins - 1);
                                total_w += w;
                                shells_w[b] += w;
                            }
                        } else {
                            total_w += w;
                        }
                    }
                    (total_w, inner_w, shells_w)
                };
                if total_w.is_finite() && total_w > 0.0 {
                    star_inner_frac = inner_w / total_w;
                    for v in &mut shells_w {
                        *v /= total_w;
                    }
                    star_shell_frac = shells_w;
                }
            }
        }
    }

    // NFW DM scaling: M_DM(<R200c) = max(0, M200c - M_gas(<R200c) - M_star)
    let c200 = nfw_concentration_c200(m200c_msun, redshift);
    let m_dm_200 = (m200c_msun - acc.all_sky_mass_r200 - mstar_total).max(0.0);
    let c200_eff = c200.max(1.0);
    let inv_rs = c200_eff / r200c_kpc;
    let m_dm_norm = m_dm_200 / nfw_mass_fn(c200_eff).max(1e-12);

    // Precompute cumulative full-sky enclosed gas & total masses at each shell midpoint
    let mut m_enc_gas_at_mid = Vec::with_capacity(n_bins);
    let mut m_enc_total_at_mid = Vec::with_capacity(n_bins);
    let mut cum_gas = acc.all_sky_inner_mass;
    let mut cum_star_f = star_inner_frac;
    let has_star_particles = snap.stars.as_ref().is_some_and(|s| !s.is_empty());
    let a_hernquist = (0.015 * r200c_kpc).max(1.5);

    for i in 0..n_bins {
        let r_in = r_edges[i];
        let r_out = r_edges[i + 1];
        let r_mid = (r_in * r_out).sqrt();
        let shell_gas = acc.all_sky_shell_mass[i];
        let gas_mid = cum_gas + 0.5 * shell_gas;
        cum_gas += shell_gas;

        let star_mid = if mstar_total > 0.0 {
            if has_star_particles {
                let sf = cum_star_f + 0.5 * star_shell_frac[i];
                cum_star_f += star_shell_frac[i];
                mstar_total * sf
            } else {
                // Smooth Hernquist bulge/disk enclosed stellar mass fallback
                let frac = (r_mid / (r_mid + a_hernquist)).powi(2);
                mstar_total * frac
            }
        } else {
            0.0
        };

        let dm_mid = m_dm_norm * nfw_mass_fn(r_mid * inv_rs);
        m_enc_gas_at_mid.push(gas_mid);
        m_enc_total_at_mid.push((gas_mid + star_mid + dm_mid).max(1.0));
    }

    // Finalize per-shell statistics in parallel (including linear-time quantiles)
    let mut shells_acc = acc.shells;
    let mut bins: Vec<RadialShellBin> = shells_acc
        .par_iter_mut()
        .enumerate()
        .map(|(i, sh)| {
            let r_in = r_edges[i];
            let r_out = r_edges[i + 1];
            let r_mid = (r_in * r_out).sqrt();
            let dr_kpc = (r_out - r_in).max(1.0e-9);
            let m_enc_gas = m_enc_gas_at_mid[i];
            let m_enc_tot = m_enc_total_at_mid[i];

            // Gravitational free-fall time t_ff(r) = sqrt(2 r / g(r)) = sqrt(2 r^3 / (G M_enc))
            let r_cm = r_mid * KPC_CM;
            let g_cgs = G_CGS * (m_enc_tot * MSUN_G) / (r_cm * r_cm);
            let tff_gyr = if g_cgs.is_finite() && g_cgs > 0.0 {
                finite_or_zero((2.0 * r_cm / g_cgs).sqrt() / GYR_S)
            } else {
                0.0
            };

            if sh.cell_count == 0
                || !sh.sum_vol.is_finite()
                || sh.sum_vol <= 0.0
                || !sh.sum_mass.is_finite()
                || sh.sum_mass <= 0.0
            {
                return RadialShellBin {
                    r_inner_kpc: r_in,
                    r_mid_kpc: r_mid,
                    r_outer_kpc: r_out,
                    r_over_r200: r_mid / r200c_kpc,
                    r_over_r500: r_mid / r500c_kpc,
                    cell_count: 0,
                    ne_cm3: 0.0,
                    ne_median_cm3: 0.0,
                    ne_p16: 0.0,
                    ne_p84: 0.0,
                    nh_cm3: 0.0,
                    t_mw_k: 0.0,
                    t_mw_kev: 0.0,
                    t_sl_kev: None,
                    z_mw_zsun: 0.0,
                    entropy_kev_cm2: 0.0,
                    entropy_p16: 0.0,
                    entropy_p84: 0.0,
                    pth_erg_cm3: 0.0,
                    m_enc_gas_msun: m_enc_gas,
                    m_enc_total_msun: m_enc_tot,
                    m_hse_msun: None,
                    b_hse: None,
                    tcool_gyr: 0.0,
                    tff_gyr,
                    tcool_over_tff: 0.0,
                    mdot_in_cold: 0.0,
                    mdot_out_cold: 0.0,
                    mdot_in_warm: 0.0,
                    mdot_out_warm: 0.0,
                    mdot_in_hot: 0.0,
                    mdot_out_hot: 0.0,
                    mdot_net_msun_yr: 0.0,
                };
            }

            let ne_vw = finite_or_zero(sh.sum_ne_vol / sh.sum_vol);
            let nh_vw = finite_or_zero(sh.sum_nh_vol / sh.sum_vol);
            let pth_vw = finite_or_zero(sh.sum_pth_vol / sh.sum_vol);
            let t_mw_k = finite_or_zero(sh.sum_mass_t / sh.sum_mass);
            let t_mw_kev = finite_or_zero(t_mw_k * K_B_KEV);
            let z_mw_zsun = finite_or_zero(sh.sum_mass_z / sh.sum_mass);

            let t_sl_kev = if sh.sum_tsl_den.is_finite()
                && sh.sum_tsl_den > 0.0
                && sh.sum_tsl_num.is_finite()
                && sh.sum_tsl_num > 0.0
            {
                let v = (sh.sum_tsl_num / sh.sum_tsl_den) * K_B_KEV;
                if v.is_finite() && v > 0.0 {
                    Some(v)
                } else {
                    None
                }
            } else {
                None
            };

            let (ne_p16, ne_median_cm3, ne_p84) = fast_quantiles_16_50_84_f32(&mut sh.ne_samples);
            let (entropy_p16, entropy_med, entropy_p84) =
                fast_quantiles_16_50_84_f32(&mut sh.k_samples);

            // Radiative cooling time t_cool = (3/2) * n_tot * k_B * T / (n_e * n_H * Lambda(T, Z))
            let n_tot = ne_vw + N_NUCLEI_OVER_NH * nh_vw;
            let lambda = cooling_lambda_cgs(t_mw_k, z_mw_zsun);
            let denom = ne_vw * nh_vw * lambda;
            let tcool_gyr = if denom.is_finite() && denom > 0.0 {
                finite_or_zero((1.5 * n_tot * K_B_ERG * t_mw_k / denom) / GYR_S)
            } else {
                0.0
            };
            let tcool_over_tff = if tff_gyr.is_finite() && tff_gyr > 0.0 && tcool_gyr.is_finite() {
                finite_or_zero(tcool_gyr / tff_gyr)
            } else {
                0.0
            };

            // Multi-phase radial mass flux [Msun / yr]
            let flux_scale = MDOT_KMS_OVER_KPC_TO_PER_YR / dr_kpc;
            let mdot_in_cold = finite_or_zero(sh.mdot_in_cold * flux_scale);
            let mdot_out_cold = finite_or_zero(sh.mdot_out_cold * flux_scale);
            let mdot_in_warm = finite_or_zero(sh.mdot_in_warm * flux_scale);
            let mdot_out_warm = finite_or_zero(sh.mdot_out_warm * flux_scale);
            let mdot_in_hot = finite_or_zero(sh.mdot_in_hot * flux_scale);
            let mdot_out_hot = finite_or_zero(sh.mdot_out_hot * flux_scale);
            let mdot_net_msun_yr = finite_or_zero(
                mdot_in_cold
                    + mdot_out_cold
                    + mdot_in_warm
                    + mdot_out_warm
                    + mdot_in_hot
                    + mdot_out_hot,
            );

            RadialShellBin {
                r_inner_kpc: r_in,
                r_mid_kpc: r_mid,
                r_outer_kpc: r_out,
                r_over_r200: r_mid / r200c_kpc,
                r_over_r500: r_mid / r500c_kpc,
                cell_count: sh.cell_count,
                ne_cm3: ne_vw,
                ne_median_cm3,
                ne_p16,
                ne_p84,
                nh_cm3: nh_vw,
                t_mw_k,
                t_mw_kev,
                t_sl_kev,
                z_mw_zsun,
                entropy_kev_cm2: entropy_med,
                entropy_p16,
                entropy_p84,
                pth_erg_cm3: pth_vw,
                m_enc_gas_msun: m_enc_gas,
                m_enc_total_msun: m_enc_tot,
                m_hse_msun: None,
                b_hse: None,
                tcool_gyr,
                tff_gyr,
                tcool_over_tff,
                mdot_in_cold,
                mdot_out_cold,
                mdot_in_warm,
                mdot_out_warm,
                mdot_in_hot,
                mdot_out_hot,
                mdot_net_msun_yr,
            }
        })
        .collect();

    // Hydrostatic equilibrium mass M_HSE(<r) = -(r * P_th / (G * rho_gas)) * (d ln P_th / d ln r)
    // using centered log-log derivatives across populated shells.
    let populated: Vec<usize> = bins
        .iter()
        .enumerate()
        .filter(|(_, b)| {
            b.cell_count > 0
                && b.r_mid_kpc.is_finite()
                && b.r_mid_kpc > 0.0
                && b.pth_erg_cm3.is_finite()
                && b.pth_erg_cm3 > 0.0
                && b.nh_cm3.is_finite()
                && b.nh_cm3 > 0.0
        })
        .map(|(idx, _)| idx)
        .collect();

    let mut b_hse_values: Vec<f64> = Vec::with_capacity(populated.len());
    for pos in 0..populated.len() {
        let i = populated[pos];
        let dlnp_dlnr = if populated.len() >= 2 {
            let (i_lo, i_hi) = if pos == 0 {
                (populated[0], populated[1])
            } else if pos + 1 == populated.len() {
                (populated[pos - 1], populated[pos])
            } else {
                (populated[pos - 1], populated[pos + 1])
            };
            let dr_ln = bins[i_hi].r_mid_kpc.ln() - bins[i_lo].r_mid_kpc.ln();
            if dr_ln.is_finite() && dr_ln.abs() > 1.0e-12 {
                let slope = (bins[i_hi].pth_erg_cm3.ln() - bins[i_lo].pth_erg_cm3.ln()) / dr_ln;
                slope.is_finite().then_some(slope)
            } else {
                None
            }
        } else {
            None
        };

        if let Some(slope) = dlnp_dlnr {
            let r_cm = bins[i].r_mid_kpc * KPC_CM;
            let rho_gas_cgs = bins[i].nh_cm3 * M_P_G / HYDROGEN_MASS_FRAC;
            let m_hse_g = -(r_cm * bins[i].pth_erg_cm3 / (G_CGS * rho_gas_cgs)) * slope;
            let m_hse_msun = m_hse_g / MSUN_G;
            if m_hse_msun.is_finite() && m_hse_msun > 0.0 {
                let b_hse = 1.0 - m_hse_msun / bins[i].m_enc_total_msun.max(1.0);
                if b_hse.is_finite() {
                    bins[i].m_hse_msun = Some(m_hse_msun);
                    bins[i].b_hse = Some(b_hse);
                    if bins[i].r_over_r200 >= 0.05 && bins[i].r_over_r200 <= 1.0 {
                        b_hse_values.push(b_hse);
                    }
                }
            }
        }
    }
    if b_hse_values.is_empty() {
        for b in &bins {
            if let Some(bh) = b.b_hse {
                b_hse_values.push(bh);
            }
        }
    }
    let b_hse_median = if b_hse_values.is_empty() {
        None
    } else {
        Some(fast_quantile(&mut b_hse_values, 0.50))
    };

    // Cool-Core & Relaxedness Scorecard (Hudson+10 & TNG-Cluster Lehle+24)
    let (ne0_cm3, k0_kev_cm2, tcool0_gyr) = if acc.core_count > 0
        && acc.core_vol.is_finite()
        && acc.core_vol > 0.0
        && acc.core_mass.is_finite()
        && acc.core_mass > 0.0
    {
        let ne0 = finite_or_zero(acc.core_ne_vol / acc.core_vol);
        let nh0 = finite_or_zero(acc.core_nh_vol / acc.core_vol);
        let t0_k = finite_or_zero(acc.core_mass_t / acc.core_mass);
        let z0 = finite_or_zero(acc.core_mass_z / acc.core_mass);
        let ne0_cbrt = ne0.max(1.0e-12).cbrt();
        let k0 = finite_or_zero((K_B_KEV * t0_k) / (ne0_cbrt * ne0_cbrt));
        let n_tot0 = ne0 + N_NUCLEI_OVER_NH * nh0;
        let lam0 = cooling_lambda_cgs(t0_k, z0);
        let core_denom = ne0 * nh0 * lam0;
        let tc0 = if core_denom.is_finite() {
            finite_or_zero((1.5 * n_tot0 * K_B_ERG * t0_k / core_denom.max(1.0e-60)) / GYR_S)
        } else {
            0.0
        };
        (ne0, k0, tc0)
    } else if let Some(first) = bins.iter().find(|b| b.cell_count > 0) {
        (first.ne_cm3, first.entropy_kev_cm2, first.tcool_gyr)
    } else {
        (0.0, 0.0, 0.0)
    };

    // X-ray surface brightness concentration c_SB = S_X(<40 kpc) / S_X(<400 kpc)
    let c_sb = if acc.sx_outer_xray.is_finite()
        && acc.sx_outer_xray > 0.0
        && acc.sx_inner_xray.is_finite()
    {
        (acc.sx_inner_xray / acc.sx_outer_xray).clamp(0.0, 1.0)
    } else if acc.sx_outer_bol.is_finite()
        && acc.sx_outer_bol > 0.0
        && acc.sx_inner_bol.is_finite()
    {
        (acc.sx_inner_bol / acc.sx_outer_bol).clamp(0.0, 1.0)
    } else {
        0.0
    };

    // Central density cuspiness alpha_SB = -d ln n_e / d ln r at 0.04 R500c
    let alpha_sb = compute_cuspiness_alpha(&bins, 0.04 * r500c_kpc);

    // Minimum precipitation ratio min(t_cool / t_ff) across 0.01 - 0.5 R200c
    let mut min_tcool_tff = f64::INFINITY;
    for b in &bins {
        if b.cell_count > 0
            && b.tcool_over_tff > 0.0
            && b.tcool_over_tff.is_finite()
            && b.r_over_r200 >= 0.01
            && b.r_over_r200 <= 0.5
        {
            min_tcool_tff = min_tcool_tff.min(b.tcool_over_tff);
        }
    }
    if !min_tcool_tff.is_finite() {
        for b in &bins {
            if b.cell_count > 0 && b.tcool_over_tff > 0.0 && b.tcool_over_tff.is_finite() {
                min_tcool_tff = min_tcool_tff.min(b.tcool_over_tff);
            }
        }
    }
    if !min_tcool_tff.is_finite() {
        min_tcool_tff = 0.0;
    }

    let (classification_str, classification_code) = classify_cool_core(tcool0_gyr, k0_kev_cm2);

    // Gas center-of-mass offset Delta r / R200c
    let com_offset_r200 = if acc.com_m.is_finite() && acc.com_m > 0.0 && r200c_kpc > 0.0 {
        let cx = acc.com_mx / acc.com_m;
        let cy = acc.com_my / acc.com_m;
        let cz = acc.com_mz / acc.com_m;
        finite_or_zero((cx * cx + cy * cy + cz * cz).sqrt() / r200c_kpc)
    } else {
        0.0
    };
    let relaxedness_label = if com_offset_r200 < 0.07 {
        "Relaxed"
    } else {
        "Disturbed"
    };

    let scorecard = CoolCoreScorecard {
        tcool0_gyr,
        k0_kev_cm2,
        ne0_cm3,
        c_sb,
        alpha_sb,
        min_tcool_tff,
        b_hse_median,
        classification: classification_str.to_string(),
        classification_code: classification_code.to_string(),
        com_offset_r200,
        relaxedness_label: relaxedness_label.to_string(),
    };

    let source_kind = match snap.meta.format {
        crate::snapshot::SimFormat::Synthetic => "Synthetic Preset (3D Voronoi)",
        _ => "Local Snapshot (3D Voronoi)",
    };

    RadialProfileResult {
        bins,
        sector,
        scorecard,
        source_kind: source_kind.to_string(),
        snapshot_name: snap.meta.name.clone(),
        num_cells: n_cells,
        r200c_kpc,
        r500c_kpc,
        m200c_msun,
        redshift,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// Evaluate central electron density cuspiness $\alpha_{\rm SB} = -d\ln n_e / d\ln r$ at `target_r_kpc`.
fn compute_cuspiness_alpha(bins: &[RadialShellBin], target_r_kpc: f64) -> f64 {
    // Zero-allocation single-pass scan tracking the populated bin nearest target_r_kpc
    // in log-radius together with its immediate populated left/right neighbors.
    let target = target_r_kpc.max(1.0e-6);
    let mut pop_count = 0usize;
    let mut prev_idx: Option<usize> = None;
    let mut best_idx: Option<usize> = None;
    let mut best_prev: Option<usize> = None;
    let mut best_next: Option<usize> = None;
    let mut best_ratio = f64::INFINITY;

    for (idx, b) in bins.iter().enumerate() {
        if b.cell_count == 0
            || !b.ne_cm3.is_finite()
            || b.ne_cm3 <= 0.0
            || !b.r_mid_kpc.is_finite()
            || b.r_mid_kpc <= 0.0
        {
            continue;
        }
        pop_count += 1;
        if let Some(bi) = best_idx {
            if best_next.is_none() && idx > bi {
                best_next = Some(idx);
            }
        }
        // Minimizing |ln(r) - ln(target)| is equivalent to minimizing max(r/target, target/r)
        let ratio = if b.r_mid_kpc >= target {
            b.r_mid_kpc / target
        } else {
            target / b.r_mid_kpc
        };
        if ratio < best_ratio {
            best_ratio = ratio;
            best_prev = prev_idx;
            best_idx = Some(idx);
            best_next = None;
        }
        prev_idx = Some(idx);
    }

    if pop_count < 2 {
        return 0.0;
    }
    let bi = best_idx.unwrap();
    let (b_lo, b_hi) = match (best_prev, best_next) {
        (None, Some(ni)) => (&bins[bi], &bins[ni]),
        (Some(pi), None) => (&bins[pi], &bins[bi]),
        (Some(pi), Some(ni)) => (&bins[pi], &bins[ni]),
        (None, None) => return 0.0,
    };
    let dlnr = (b_hi.r_mid_kpc / b_lo.r_mid_kpc).ln();
    if !dlnr.is_finite() || dlnr.abs() < 1.0e-12 {
        return 0.0;
    }
    finite_or_zero(-(b_hi.ne_cm3 / b_lo.ne_cm3).ln() / dlnr)
}

/// Exact dimensionless double-$\beta$ spherical volume integral over $[x_{\mathrm{lo}}, x_{\mathrm{hi}}]$
/// where $x = r / R_{200c}$:
/// $$I_{\mathrm{vol}}(x_{\mathrm{lo}}, x_{\mathrm{hi}}) = \int_{x_{\mathrm{lo}}}^{x_{\mathrm{hi}}} 3 x^2 \left[(1 + (x/0.035)^2)^{-0.95} + 0.04 (1 + (x/0.22)^2)^{-0.85}\right] dx$$
/// Evaluated via 8-point Gauss-Legendre quadrature split at core-radius knots so enclosed gas mass
/// is grid-independent and strictly monotonic across coarse or custom radial grids.
fn double_beta_vol_integral(x_lo: f64, x_hi: f64) -> f64 {
    const GL8_X: [f64; 8] = [
        -0.960_289_856_497_536_2,
        -0.796_666_477_413_626_7,
        -0.525_532_409_916_329,
        -0.183_434_642_495_649_8,
        0.183_434_642_495_649_8,
        0.525_532_409_916_329,
        0.796_666_477_413_626_7,
        0.960_289_856_497_536_2,
    ];
    const GL8_W: [f64; 8] = [
        0.101_228_536_290_376_26,
        0.222_381_034_453_374_47,
        0.313_706_645_877_887_3,
        0.362_683_783_378_362,
        0.362_683_783_378_362,
        0.313_706_645_877_887_3,
        0.222_381_034_453_374_47,
        0.101_228_536_290_376_26,
    ];
    const INV_XC1: f64 = 1.0 / 0.035;
    const INV_XC2: f64 = 1.0 / 0.22;
    const INV_XC1_SQ: f64 = INV_XC1 * INV_XC1;
    const INV_XC2_SQ: f64 = INV_XC2 * INV_XC2;

    if !x_lo.is_finite() || !x_hi.is_finite() || x_hi <= x_lo {
        return 0.0;
    }

    let gl8_panel = |a: f64, b: f64| -> f64 {
        let mid = 0.5 * (a + b);
        let half = 0.5 * (b - a);
        let mut acc = 0.0;
        for k in 0..8 {
            let x = mid + half * GL8_X[k];
            let x2 = x * x;
            let integrand =
                x2 * ((1.0 + x2 * INV_XC1_SQ).powf(-0.95) + 0.04 * (1.0 + x2 * INV_XC2_SQ).powf(-0.85));
            acc += GL8_W[k] * integrand;
        }
        3.0 * half * acc
    };

    let mut knots = [0.0_f64; 5];
    let mut n_knots = 0usize;
    knots[n_knots] = x_lo;
    n_knots += 1;
    for k in [0.035_f64, 0.22_f64, 1.0_f64] {
        if x_lo < k && k < x_hi {
            knots[n_knots] = k;
            n_knots += 1;
        }
    }
    knots[n_knots] = x_hi;
    n_knots += 1;

    let mut total = 0.0;
    for i in 0..(n_knots - 1) {
        total += gl8_panel(knots[i], knots[i + 1]);
    }
    total
}

/// Generate a physically calibrated analytical NFW + double-$\beta$ thermodynamic reference profile
/// for hosted catalog objects when no local 3D Voronoi snapshot is loaded.
pub fn compute_virial_reference_profile(
    meta: &HaloReferenceMeta,
    req: &RadialProfileRequest,
) -> RadialProfileResult {
    let t0 = Instant::now();
    let n_bins = req.n_bins.clamp(MIN_PROFILE_BINS, MAX_PROFILE_BINS);
    let redshift = meta.redshift.filter(|v| v.is_finite() && *v >= 0.0).unwrap_or(0.0);
    let scale_upper = meta
        .scale
        .as_deref()
        .unwrap_or("CGM")
        .trim()
        .to_ascii_uppercase();

    let (default_m200, default_r200) = match scale_upper.as_str() {
        "ICM" => (4.5e14, 1550.0),
        "ISM" => (1.0e10, 45.0),
        "IGM" => (2.0e13, 550.0),
        _ => (1.2e12, 220.0),
    };

    let m200c_msun = req
        .m200c_msun
        .or(meta.m200c)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| {
            if let Some(r) = req.r200c_kpc.or(meta.r200c).filter(|v| v.is_finite() && *v > 0.0) {
                infer_m200c_from_r200c(r, redshift)
            } else {
                default_m200
            }
        });
    let r200c_kpc = req
        .r200c_kpc
        .or(meta.r200c)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| {
            if meta.m200c.is_some() || req.m200c_msun.is_some() {
                infer_r200c_from_m200c(m200c_msun, redshift)
            } else {
                default_r200
            }
        });
    let r500c_kpc = req
        .r500c_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.65 * r200c_kpc);
    let mstar_msun = req
        .mstar_msun
        .or(meta.mstar)
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or(0.03 * m200c_msun);

    let r_min_kpc = req
        .r_min_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or((0.01 * r200c_kpc).max(0.5));
    let r_max_default = if (r_min_kpc * 10.0).is_finite() {
        (1.5 * r200c_kpc).max(r_min_kpc * 10.0)
    } else {
        r_min_kpc
    };
    let r_max_kpc = req
        .r_max_kpc
        .filter(|v| v.is_finite() && *v > r_min_kpc && v.ln() > r_min_kpc.ln())
        .unwrap_or(r_max_default);

    let ln_rmin = r_min_kpc.ln();
    let ln_rmax = r_max_kpc.ln();
    let dlnr = (ln_rmax - ln_rmin) / (n_bins as f64);
    let c200 = nfw_concentration_c200(m200c_msun, redshift);
    let f_b = 0.157;
    let is_cluster = m200c_msun >= 5.0e13 || scale_upper == "ICM";

    // Canonical T_200c = mu m_p G M_200c / (2 k_B R_200c), preserving the resolved (M_200c, R_200c) pair
    let v200_kms =
        (crate::cosmology::G_KPC_KMS2_MSUN * m200c_msun / r200c_kpc.max(1.0e-6)).sqrt();
    let t_vir_k = crate::cosmology::virial_temperature_from_v_kms(v200_kms);

    // Sector modulation (disk has denser cool gas & inflow; outflow has hotter enriched wind)
    let (ne_sec, t_sec, z_sec, out_boost, in_boost) = match req.sector {
        RadialProfileSector::AllSky => (1.0, 1.0, 1.0, 1.0, 1.0),
        RadialProfileSector::MajorDisk => (1.35, 0.72, 1.15, 0.35, 1.85),
        RadialProfileSector::MinorOutflow => (0.82, 1.28, 1.45, 2.35, 0.40),
    };

    // Double-beta electron density profile calibrated to Milky Way CGM & TNG-Cluster ICM.
    // Normalize the all-sky amplitude using the same double-beta volume integral as m_enc_gas
    // so spherical baryonic mass inside R_200c obeys M_gas(<R_200c) + M_star(<R_200c) <= f_b * M_200c
    // for any radial binning (Audit A56C-14).
    static DOUBLE_BETA_R200_INTEGRAL: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    let double_beta_r200_vol_integral =
        *DOUBLE_BETA_R200_INTEGRAL.get_or_init(|| double_beta_vol_integral(0.0, 1.0));
    let rc1 = 0.035 * r200c_kpc;
    let rc2 = 0.22 * r200c_kpc;

    // Hoist radial-grid, NFW, mass-flux, and aperture invariants outside the shell loop.
    let inv_r200 = 1.0 / r200c_kpc;
    let inv_r500 = 1.0 / r500c_kpc;
    let inv_rc1 = 1.0 / rc1;
    let inv_rc2 = 1.0 / rc2;
    let inv_rc1_sq = inv_rc1 * inv_rc1;
    let inv_rc2_sq = inv_rc2 * inv_rc2;
    const INV_008: f64 = 1.0 / 0.08;
    const INV_06_SQ: f64 = 1.0 / (0.6 * 0.6);
    const INV_025_SQ: f64 = 1.0 / (0.25 * 0.25);
    const INV_GYR_S: f64 = 1.0 / GYR_S;
    let inv_ne_over_nh = 1.0 / NE_OVER_NH_IONIZED;
    let c200_eff = c200.max(1.0);
    let inv_rs = c200_eff * inv_r200;
    let m_dm_norm = (m200c_msun * (1.0 - f_b)) / nfw_mass_fn(c200_eff).max(1e-12);
    let mdot_scale = (m200c_msun / 1.0e12).powf(0.85);
    let shell_mass_prefactor =
        (4.0 * std::f64::consts::PI / 3.0) * KPC_CM.powi(3) * (M_P_G / HYDROGEN_MASS_FRAC) / MSUN_G;
    let a_hernq = (0.015 * r200c_kpc).max(1.5);
    let h_r200 = r200c_kpc / (r200c_kpc + a_hernq);
    let h_r200_sq = h_r200 * h_r200;
    // Cap effective stellar mass so stars alone cannot exhaust or exceed the cosmic baryon budget
    // f_b * M_200c inside R_200c, preserving a positive gas budget for well-conditioned thermodynamics.
    let max_mstar_r200 = 0.95 * f_b * m200c_msun;
    let mstar_eff_msun = mstar_msun.min(max_mstar_r200 / h_r200_sq);
    let m_star_r200 = mstar_eff_msun * h_r200_sq;
    let m_gas_budget = (f_b * m200c_msun - m_star_r200).max(0.0);
    let ne0_raw = if is_cluster { 0.032 } else { 0.008 };
    let r200c_cubed_pref = r200c_kpc.powi(3) * shell_mass_prefactor;
    let m_gas_raw_r200 = (ne0_raw * inv_ne_over_nh) * r200c_cubed_pref * double_beta_r200_vol_integral;
    let ne0_allsky = if m_gas_raw_r200 > m_gas_budget {
        ne0_raw * (m_gas_budget / m_gas_raw_r200)
    } else {
        ne0_raw
    };
    let gas_mass_norm = (ne0_allsky * inv_ne_over_nh) * r200c_cubed_pref;
    let (r_sb_in, r_sb_out) = if r_max_kpc >= 80.0 {
        (40.0, 400.0)
    } else {
        (0.1 * r_max_kpc, r_max_kpc)
    };
    let step_r = dlnr.exp();
    let half_step_r = (0.5 * dlnr).exp();

    let mut bins = Vec::with_capacity(n_bins);
    let mut ln_pth_bins = Vec::with_capacity(n_bins);
    let mut cum_vol_integral = 0.0_f64;
    let mut x200_prev = 0.0_f64;
    let mut sx_in = 0.0_f64;
    let mut sx_out = 0.0_f64;
    let mut r_in = r_min_kpc;

    for i in 0..n_bins {
        let r_out = if i + 1 == n_bins {
            r_max_kpc
        } else {
            r_in * step_r
        };
        let r_mid = r_in * half_step_r;
        let x200 = r_mid * inv_r200;
        let x500 = r_mid * inv_r500;

        let r_mid_sq = r_mid * r_mid;
        let ne_allsky = ne0_allsky
            * ((1.0 + r_mid_sq * inv_rc1_sq).powf(-0.95)
                + 0.04 * (1.0 + r_mid_sq * inv_rc2_sq).powf(-0.85));
        let nh_allsky = ne_allsky * inv_ne_over_nh;
        let ne = ne_allsky * ne_sec;
        let nh = nh_allsky * ne_sec;

        // Vikhlinin+06 / cool-core radial temperature profile (compute u_cool once)
        let u_cool = (x200 * INV_008).powf(1.4);
        let t_cool_dip = (0.38 + u_cool) / (1.0 + u_cool);
        let x200_sq = x200 * x200;
        let t_outer_roll = (1.0 + x200_sq * INV_06_SQ).powf(-0.28);
        let t_mw_k = (t_vir_k * 1.15 * t_cool_dip * t_outer_roll * t_sec).clamp(1.0e4, 3.0e8);
        let t_mw_kev = t_mw_k * K_B_KEV;
        let t_sl_kev = if t_mw_k > MAZZOTTA_MIN_TEMP_K {
            Some(t_mw_kev * 0.92)
        } else {
            None
        };
        let z_mw_zsun = ((0.65 * (1.0 + x200_sq * INV_025_SQ).powf(-0.35)) * z_sec).clamp(0.05, 2.5);

        let ne_cbrt = ne.cbrt();
        let entropy = if ne > 0.0 {
            finite_or_zero((K_B_KEV * t_mw_k) / (ne_cbrt * ne_cbrt))
        } else {
            0.0
        };
        let pth = finite_or_zero(NTOT_OVER_NE_IONIZED * ne * K_B_ERG * t_mw_k);
        ln_pth_bins.push(if pth > 0.0 { pth.ln() } else { f64::NEG_INFINITY });

        // Analytical enclosed gas mass inside r_mid from the unmodulated all-sky double-beta
        // profile so spherical gravity g(r), t_ff(r), and M_enc_total(<r) are both sector-invariant
        // and grid-independent (consistent with analytical m_star_enc and m_dm_enc).
        let shell_r3 = r_out * r_out * r_out - r_in * r_in * r_in;
        cum_vol_integral += double_beta_vol_integral(x200_prev, x200);
        x200_prev = x200;
        let m_enc_gas = gas_mass_norm * cum_vol_integral;

        let h_frac = r_mid / (r_mid + a_hernq);
        let m_star_enc = mstar_eff_msun * h_frac * h_frac;
        let m_dm_enc = m_dm_norm * nfw_mass_fn(r_mid * inv_rs);
        let m_enc_total = (m_enc_gas + m_star_enc + m_dm_enc).max(1.0);

        let r_cm = r_mid * KPC_CM;
        let g_cgs = G_CGS * (m_enc_total * MSUN_G) / (r_cm * r_cm);
        let tff_gyr = if g_cgs.is_finite() && g_cgs > 0.0 {
            finite_or_zero((2.0 * r_cm / g_cgs).sqrt() * INV_GYR_S)
        } else {
            0.0
        };
        let lam = cooling_lambda_cgs(t_mw_k, z_mw_zsun);
        let cool_denom = nh * lam;
        let tcool_gyr = if cool_denom.is_finite() && cool_denom > 0.0 {
            finite_or_zero((1.5 * NTOT_OVER_NE_IONIZED * K_B_ERG * t_mw_k / cool_denom) * INV_GYR_S)
        } else {
            0.0
        };
        let tcool_over_tff = if tff_gyr.is_finite() && tff_gyr > 0.0 && tcool_gyr.is_finite() {
            finite_or_zero(tcool_gyr / tff_gyr)
        } else {
            0.0
        };

        // Accumulate analytical c_SB reusing `lam` and `shell_r3`
        if r_mid <= r_sb_out {
            let w = ne * ne * lam * shell_r3;
            sx_out += w;
            if r_mid <= r_sb_in {
                sx_in += w;
            }
        }

        // Calibrated multi-phase inflow/outflow fluxes scaled by halo mass
        let env_arg = (x200.max(0.01).ln() + 1.2) / 1.1;
        let radial_env = (-(env_arg * env_arg)).exp();
        let mdot_in_cold = -2.4 * mdot_scale * radial_env * in_boost * (1.0 + 0.3 / (x200 + 0.05)).min(3.5);
        let mdot_out_cold = 0.65 * mdot_scale * radial_env * out_boost;
        let mdot_in_warm = -1.6 * mdot_scale * radial_env * in_boost;
        let mdot_out_warm = 1.9 * mdot_scale * radial_env * out_boost;
        let mdot_in_hot = -1.1 * mdot_scale * (0.35 + 0.65 * x200) * in_boost;
        let mdot_out_hot = 3.2 * mdot_scale * radial_env * out_boost;
        let mdot_net =
            mdot_in_cold + mdot_out_cold + mdot_in_warm + mdot_out_warm + mdot_in_hot + mdot_out_hot;

        bins.push(RadialShellBin {
            r_inner_kpc: r_in,
            r_mid_kpc: r_mid,
            r_outer_kpc: r_out,
            r_over_r200: x200,
            r_over_r500: x500,
            cell_count: 1024,
            ne_cm3: ne,
            ne_median_cm3: ne * 0.94,
            ne_p16: ne * 0.62,
            ne_p84: ne * 1.48,
            nh_cm3: nh,
            t_mw_k,
            t_mw_kev,
            t_sl_kev,
            z_mw_zsun,
            entropy_kev_cm2: entropy,
            entropy_p16: entropy * 0.68,
            entropy_p84: entropy * 1.45,
            pth_erg_cm3: pth,
            m_enc_gas_msun: m_enc_gas,
            m_enc_total_msun: m_enc_total,
            m_hse_msun: None,
            b_hse: None,
            tcool_gyr,
            tff_gyr,
            tcool_over_tff,
            mdot_in_cold,
            mdot_out_cold,
            mdot_in_warm,
            mdot_out_warm,
            mdot_in_hot,
            mdot_out_hot,
            mdot_net_msun_yr: mdot_net,
        });
        r_in = r_out;
    }

    // Compute HSE mass & bias via centered log-log derivative using precomputed ln(P_th) and dlnr
    let mut b_hse_vals = Vec::with_capacity(n_bins);
    for i in 0..bins.len() {
        let (i_lo, i_hi) = if i == 0 {
            (0, 1)
        } else if i + 1 == bins.len() {
            (i - 1, i)
        } else {
            (i - 1, i + 1)
        };
        let slope = (ln_pth_bins[i_hi] - ln_pth_bins[i_lo]) / (((i_hi - i_lo) as f64) * dlnr);
        let r_cm = bins[i].r_mid_kpc * KPC_CM;
        let rho_gas_cgs = bins[i].nh_cm3 * M_P_G / HYDROGEN_MASS_FRAC;
        let m_hse_msun = (-(r_cm * bins[i].pth_erg_cm3 / (G_CGS * rho_gas_cgs)) * slope) / MSUN_G;
        if m_hse_msun.is_finite() && m_hse_msun > 0.0 {
            let b_hse = 1.0 - m_hse_msun / bins[i].m_enc_total_msun.max(1.0);
            if b_hse.is_finite() {
                bins[i].m_hse_msun = Some(m_hse_msun);
                bins[i].b_hse = Some(b_hse);
                if bins[i].r_over_r200 >= 0.05 && bins[i].r_over_r200 <= 1.0 {
                    b_hse_vals.push(b_hse);
                }
            }
        }
    }

    let (tcool0_gyr, k0_kev_cm2, ne0_cm3, first_ratio) = (
        bins[0].tcool_gyr,
        bins[0].entropy_kev_cm2,
        bins[0].ne_cm3,
        bins[0].tcool_over_tff,
    );
    let (classification_str, classification_code) = classify_cool_core(tcool0_gyr, k0_kev_cm2);
    let alpha_sb = compute_cuspiness_alpha(&bins, 0.04 * r500c_kpc);
    let min_tcool_tff = bins
        .iter()
        .filter(|b| {
            b.r_over_r200 >= 0.01
                && b.r_over_r200 <= 0.5
                && b.tcool_over_tff > 0.0
                && b.tcool_over_tff.is_finite()
        })
        .map(|b| b.tcool_over_tff)
        .fold(f64::INFINITY, f64::min);

    let c_sb = if sx_out > 0.0 {
        (sx_in / sx_out).clamp(0.0, 1.0)
    } else {
        0.0
    };

    let b_hse_median = if b_hse_vals.is_empty() {
        None
    } else {
        Some(fast_quantile(&mut b_hse_vals, 0.50))
    };

    RadialProfileResult {
        bins,
        sector: req.sector,
        scorecard: CoolCoreScorecard {
            tcool0_gyr,
            k0_kev_cm2,
            ne0_cm3,
            c_sb,
            alpha_sb,
            min_tcool_tff: if min_tcool_tff.is_finite() {
                min_tcool_tff
            } else {
                first_ratio
            },
            b_hse_median,
            classification: classification_str.to_string(),
            classification_code: classification_code.to_string(),
            com_offset_r200: 0.025,
            relaxedness_label: "Relaxed".to_string(),
        },
        source_kind: "Virial NFW+Beta Reference".to_string(),
        snapshot_name: meta
            .name
            .clone()
            .unwrap_or_else(|| format!("Virial {scale_upper} Halo Reference")),
        num_cells: 0,
        r200c_kpc,
        r500c_kpc,
        m200c_msun,
        redshift,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

fn escape_latex(s: &str) -> String {
    let mut out = String::with_capacity(s.len());
    for ch in s.chars() {
        match ch {
            '\\' => out.push_str("\\textbackslash{}"),
            '_' => out.push_str("\\_"),
            '%' => out.push_str("\\%"),
            '&' => out.push_str("\\&"),
            '#' => out.push_str("\\#"),
            '$' => out.push_str("\\$"),
            '{' => out.push_str("\\{"),
            '}' => out.push_str("\\}"),
            '^' => out.push_str("\\^{}"),
            '~' => out.push_str("\\~{}"),
            _ => out.push(ch),
        }
    }
    out
}

impl RadialProfileResult {
    /// Export radial thermodynamic, precipitation, hydrostatic, and multi-phase mass-flux
    /// profiles as an RFC-4180 CSV table.
    pub fn to_csv(&self) -> String {
        let mut lines = Vec::with_capacity(self.bins.len() + 2);
        lines.push(
            "r_inner_kpc,r_mid_kpc,r_outer_kpc,r_over_r200,r_over_r500,cell_count,ne_cm3,ne_median_cm3,ne_p16,ne_p84,nh_cm3,t_mw_k,t_mw_kev,t_sl_kev,z_mw_zsun,entropy_kev_cm2,entropy_p16,entropy_p84,pth_erg_cm3,m_enc_gas_msun,m_enc_total_msun,m_hse_msun,b_hse,tcool_gyr,tff_gyr,tcool_over_tff,mdot_in_cold,mdot_out_cold,mdot_in_warm,mdot_out_warm,mdot_in_hot,mdot_out_hot,mdot_net_msun_yr"
                .to_string(),
        );
        let fmt_opt = |v: Option<f64>| v.map(|x| format!("{x:.6e}")).unwrap_or_default();
        let fmt_opt_f = |v: Option<f64>| v.map(|x| format!("{x:.4}")).unwrap_or_default();
        for b in &self.bins {
            lines.push(format!(
                "{:.4},{:.4},{:.4},{:.5},{:.5},{},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.5},{},{:.4},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{},{},{:.6e},{:.6e},{:.4},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5},{:.5}",
                b.r_inner_kpc,
                b.r_mid_kpc,
                b.r_outer_kpc,
                b.r_over_r200,
                b.r_over_r500,
                b.cell_count,
                b.ne_cm3,
                b.ne_median_cm3,
                b.ne_p16,
                b.ne_p84,
                b.nh_cm3,
                b.t_mw_k,
                b.t_mw_kev,
                fmt_opt_f(b.t_sl_kev),
                b.z_mw_zsun,
                b.entropy_kev_cm2,
                b.entropy_p16,
                b.entropy_p84,
                b.pth_erg_cm3,
                b.m_enc_gas_msun,
                b.m_enc_total_msun,
                fmt_opt(b.m_hse_msun),
                fmt_opt_f(b.b_hse),
                b.tcool_gyr,
                b.tff_gyr,
                b.tcool_over_tff,
                b.mdot_in_cold,
                b.mdot_out_cold,
                b.mdot_in_warm,
                b.mdot_out_warm,
                b.mdot_in_hot,
                b.mdot_out_hot,
                b.mdot_net_msun_yr,
            ));
        }
        format!("{}\n", lines.join("\n"))
    }

    /// Export publication-ready ApJ/MNRAS `deluxetable` LaTeX table.
    pub fn to_apj_latex(&self) -> String {
        let name_esc = escape_latex(&self.snapshot_name);
        let sector_esc = escape_latex(self.sector.display_label());
        let class_esc = escape_latex(&self.scorecard.classification);
        let mut lines = Vec::with_capacity(self.bins.len() + 20);
        lines.push(
            "% Generated by HaloSight (ApJ/MNRAS deluxetable thermodynamic radial profile)"
                .to_string(),
        );
        lines.push("\\begin{deluxetable}{rrcccccccc}".to_string());
        lines.push(format!(
            "\\tablecaption{{Radial Thermodynamic, Precipitation, and Mass-Flux Profile for {name_esc} ({sector_esc}) \\label{{tab:radial_thermo}}}}"
        ));
        lines.push("\\tablehead{".to_string());
        lines.push(
            "\\colhead{$r$} & \\colhead{$r/R_{200c}$} & \\colhead{$n_e$} & \\colhead{$T_{\\rm mw}$} & \\colhead{$T_{\\rm sl}$} & \\colhead{$K$} & \\colhead{$t_{\\rm cool}/t_{\\rm ff}$} & \\colhead{$b_{\\rm HSE}$} & \\colhead{$\\dot{M}_{\\rm net}$} & \\colhead{$N_{\\rm cell}$} \\\\"
                .to_string(),
        );
        lines.push(
            "\\colhead{(kpc)} & \\colhead{} & \\colhead{($\\mathrm{cm}^{-3}$)} & \\colhead{(K)} & \\colhead{(keV)} & \\colhead{($\\mathrm{keV\\,cm}^2$)} & \\colhead{} & \\colhead{} & \\colhead{($M_\\odot\\,\\mathrm{yr}^{-1}$)} & \\colhead{}"
                .to_string(),
        );
        lines.push("}".to_string());
        lines.push("\\startdata".to_string());

        for b in &self.bins {
            if b.cell_count == 0 {
                lines.push(format!(
                    "${:.2}$ & ${:.3}$ & \\nodata & \\nodata & \\nodata & \\nodata & \\nodata & \\nodata & \\nodata & 0 \\\\",
                    b.r_mid_kpc, b.r_over_r200
                ));
            } else {
                let tsl = b
                    .t_sl_kev
                    .map(|v| format!("${v:.2}$"))
                    .unwrap_or_else(|| "\\nodata".to_string());
                let bhse = b
                    .b_hse
                    .map(|v| format!("${v:+.2}$"))
                    .unwrap_or_else(|| "\\nodata".to_string());
                lines.push(format!(
                    "${:.2}$ & ${:.3}$ & ${:.2e}$ & ${:.2e}$ & {} & ${:.1}$ & ${:.2}$ & {} & ${:+.2}$ & {} \\\\",
                    b.r_mid_kpc,
                    b.r_over_r200,
                    b.ne_cm3,
                    b.t_mw_k,
                    tsl,
                    b.entropy_kev_cm2,
                    b.tcool_over_tff,
                    bhse,
                    b.mdot_net_msun_yr,
                    b.cell_count,
                ));
            }
        }

        lines.push("\\enddata".to_string());
        lines.push(format!(
            "\\tablecomments{{Cool-core state: {class_esc} ($K_0 = {:.1}\\,\\mathrm{{keV\\,cm}}^2$, $t_{{\\rm cool,0}} = {:.2}\\,\\mathrm{{Gyr}}$, $c_{{\\rm SB}} = {:.3}$, $\\alpha_{{\\rm SB}} = {:.2}$, $\\min(t_{{\\rm cool}}/t_{{\\rm ff}}) = {:.2}$, $\\Delta r/R_{{200c}} = {:.3}$ [{}, {}]). Methodology follows Mazzotta et al. (2004), Hudson et al. (2010), Voit et al. (2015), and Lehle et al. (2024).}}",
            self.scorecard.k0_kev_cm2,
            self.scorecard.tcool0_gyr,
            self.scorecard.c_sb,
            self.scorecard.alpha_sb,
            self.scorecard.min_tcool_tff,
            self.scorecard.com_offset_r200,
            escape_latex(&self.scorecard.relaxedness_label),
            escape_latex(&self.source_kind),
        ));
        lines.push("\\end{deluxetable}".to_string());
        lines.join("\n")
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    fn make_empty_snapshot(name: &str, rvir_kpc: f64) -> GasSnapshot {
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: name.to_string(),
                format: SimFormat::Synthetic,
                num_cells: 0,
                redshift: 0.0,
                box_size_kpc: rvir_kpc * 3.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc,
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
            x_kpc: Vec::new(),
            y_kpc: Vec::new(),
            z_kpc: Vec::new(),
            vx_kms: Vec::new(),
            vy_kms: Vec::new(),
            vz_kms: Vec::new(),
            nh_cm3: Vec::new(),
            temp_k: Vec::new(),
            metallicity_zsun: Vec::new(),
            hsml_kpc: Vec::new(),
            mass_msun: Vec::new(),
            x_hi: Vec::new(),
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn test_analytical_isothermal_hydrostatic_sphere() {
        // Construct an exact isothermal hydrostatic gas atmosphere inside an NFW dark matter halo.
        // In HSE: d ln P / dr = -(G M_NFW(<r) / r^2) / c_s^2
        // Integrating analytically for NFW potential Phi(r) = -4 pi G rho_s r_s^2 * ln(1+x)/x:
        // ln(n_H(r) / n_H0) = (G M_200 / (r_s * f(c200) * c_s^2)) * (ln(1+x)/x - 1)
        let r200c = 1000.0_f64;
        let m200c = 1.0e14_f64;
        let c200 = nfw_concentration_c200(m200c, 0.0);
        let rs_kpc = r200c / c200;
        let fc = nfw_mass_fn(c200);
        let t_iso_k = 3.5e7_f64; // ~3.02 keV isothermal ICM
        let mu = 1.0 / (NTOT_OVER_NE_IONIZED * NE_OVER_NH_IONIZED * HYDROGEN_MASS_FRAC);
        let cs2_cgs = K_B_ERG * t_iso_k / (mu * M_P_G);
        let beta_nfw = (G_CGS * (m200c * MSUN_G)) / ((rs_kpc * KPC_CM) * fc * cs2_cgs);

        let mut snap = make_empty_snapshot("isothermal-hse-nfw", r200c);
        // Sample the continuous isothermal NFW atmosphere densely across 480 log-spaced shells
        // (20 radial sub-shells per profile bin, eliminating radial aliasing).
        let n_shells = 480usize;
        let r_lo = 10.0_f64;
        let r_hi = 1400.0_f64;
        let dirs: [[f64; 3]; 6] = [
            [1.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
            [0.0, 0.0, -1.0],
        ];
        for s in 0..n_shells {
            let f = (s as f64 + 0.5) / (n_shells as f64);
            let r = (r_lo.ln() + f * (r_hi.ln() - r_lo.ln())).exp();
            let x = r / rs_kpc;
            let ln1p_over_x_minus_1 = if x < 1.0e-3 {
                x * (-0.5 + x * (1.0 / 3.0 + x * (-0.25 + x * (0.2 - x / 6.0))))
            } else {
                x.ln_1p() / x - 1.0
            };
            let nh = 0.05 * (beta_nfw * ln1p_over_x_minus_1).exp();
            // Scale tracer cell mass proportional to nh * r^3 (physical shell volume element)
            // while keeping total gas mass << M200c so the NFW halo dominates M_enc(<r).
            let m_cell = (nh * (r / 100.0).powi(3) * 1.0e2).max(1.0e-6);
            for d in &dirs {
                snap.x_kpc.push((r * d[0]) as f32);
                snap.y_kpc.push((r * d[1]) as f32);
                snap.z_kpc.push((r * d[2]) as f32);
                snap.vx_kms.push(0.0);
                snap.vy_kms.push(0.0);
                snap.vz_kms.push(0.0);
                snap.nh_cm3.push(nh as f32);
                snap.temp_k.push(t_iso_k as f32);
                snap.metallicity_zsun.push(0.3);
                snap.hsml_kpc.push(5.0);
                snap.mass_msun.push(m_cell as f32);
                snap.x_hi.push(0.0);
            }
        }
        snap.meta.num_cells = snap.len();
        snap.meta.vsys_kms = Some([0.0, 0.0, 0.0]);

        let req = RadialProfileRequest {
            n_bins: 24,
            r_min_kpc: Some(12.0),
            r_max_kpc: Some(1300.0),
            sector: RadialProfileSector::AllSky,
            r200c_kpc: Some(r200c),
            r500c_kpc: Some(0.65 * r200c),
            m200c_msun: Some(m200c),
            mstar_msun: None,
        };
        let res = compute_radial_profiles(&snap, &req);

        // Verify K(r), t_ff(r), and b_HSE ~ 0 across interior bins
        let mut checked = 0usize;
        for b in &res.bins[2..res.bins.len() - 2] {
            assert!(b.cell_count > 0);
            // Exact entropy K = k_B T n_e^{-2/3}
            let expected_k = K_B_KEV * t_iso_k * b.ne_cm3.powf(-2.0 / 3.0);
            assert!(
                ((b.entropy_kev_cm2 - expected_k) / expected_k).abs() < 0.03,
                "Entropy mismatch at r={:.1}: got {}, expected {}",
                b.r_mid_kpc,
                b.entropy_kev_cm2,
                expected_k
            );
            // Exact free-fall time t_ff = sqrt(2 r^3 / (G M_enc))
            let r_cm = b.r_mid_kpc * KPC_CM;
            let expected_tff =
                (2.0 * r_cm.powi(3) / (G_CGS * b.m_enc_total_msun * MSUN_G)).sqrt() / GYR_S;
            assert!(
                ((b.tff_gyr - expected_tff) / expected_tff).abs() < 1.0e-6,
                "t_ff mismatch at r={:.1}",
                b.r_mid_kpc
            );
            // Hydrostatic equilibrium recovery: |b_hse| < 0.08
            let bhse = b.b_hse.expect("expected valid b_hse");
            assert!(
                bhse.abs() < 0.08,
                "Expected |b_hse| < 0.08 for isothermal NFW HSE sphere at r={:.1} kpc, got {:.4}",
                b.r_mid_kpc,
                bhse
            );
            checked += 1;
        }
        assert!(checked >= 16);
    }

    #[test]
    fn test_mazzotta_tsl_exact_two_phase_plasma() {
        // Two-phase hot plasma inside one shell:
        // Phase A: m1 = 2e6, nH1 = 1e-2, T1 = 1.0 keV
        // Phase B: m2 = 3e6, nH2 = 2e-3, T2 = 5.0 keV
        // Plus a cold cloud T3 = 1e4 K (< 0.5 keV) which MUST be excluded from T_sl!
        let t1_k = 1.0 / K_B_KEV;
        let t2_k = 5.0 / K_B_KEV;
        let m1 = 2.0e6_f64;
        let m2 = 3.0e6_f64;
        let nh1 = 1.0e-2_f64;
        let nh2 = 2.0e-3_f64;

        let expected_tsl_kev = ((m1 * nh1 * t1_k.powf(0.25) + m2 * nh2 * t2_k.powf(0.25))
            / (m1 * nh1 * t1_k.powf(-0.75) + m2 * nh2 * t2_k.powf(-0.75)))
            * K_B_KEV;

        let mut snap = make_empty_snapshot("mazzotta-2phase", 500.0);
        for (r, nh, t, m) in [
            (100.0_f32, nh1 as f32, t1_k as f32, m1 as f32),
            (100.0_f32, nh2 as f32, t2_k as f32, m2 as f32),
            (100.0_f32, 0.5_f32, 1.0e4_f32, 1.0e6_f32),
        ] {
            snap.x_kpc.push(r);
            snap.y_kpc.push(0.0);
            snap.z_kpc.push(0.0);
            snap.vx_kms.push(0.0);
            snap.vy_kms.push(0.0);
            snap.vz_kms.push(0.0);
            snap.nh_cm3.push(nh);
            snap.temp_k.push(t);
            snap.metallicity_zsun.push(0.5);
            snap.hsml_kpc.push(2.0);
            snap.mass_msun.push(m);
            snap.x_hi.push(0.0);
        }
        snap.meta.num_cells = snap.len();
        snap.meta.vsys_kms = Some([0.0, 0.0, 0.0]);

        let res = compute_radial_profiles(
            &snap,
            &RadialProfileRequest {
                n_bins: 8,
                r_min_kpc: Some(10.0),
                r_max_kpc: Some(500.0),
                ..Default::default()
            },
        );
        let bin = res
            .bins
            .iter()
            .find(|b| b.cell_count == 3)
            .expect("bin containing all 3 test cells");
        let got_tsl = bin.t_sl_kev.expect("expected Some(t_sl_kev)");
        assert!(
            (got_tsl - expected_tsl_kev).abs() < 1.0e-4,
            "Mazzotta T_sl mismatch: got {got_tsl:.6} keV, expected {expected_tsl_kev:.6} keV"
        );
        // Verify Mazzotta T_sl is strictly lower than mass-weighted hot average (1*2+5*3)/5 = 3.4 keV
        assert!(got_tsl < 2.5, "Expected T_sl weighted toward cooler X-ray phase, got {got_tsl}");
    }

    #[test]
    fn test_cool_core_classification_thresholds() {
        assert_eq!(classify_cool_core(0.45, 18.0), ("Strong Cool Core (SCC)", "SCC"));
        assert_eq!(classify_cool_core(2.50, 22.0), ("Strong Cool Core (SCC)", "SCC"));
        assert_eq!(classify_cool_core(3.20, 65.0), ("Weak Cool Core (WCC)", "WCC"));
        assert_eq!(classify_cool_core(12.4, 240.0), ("Non-Cool Core (NCC)", "NCC"));
    }

    #[test]
    fn test_multiphase_mdot_exact_sign_and_flux() {
        let mut snap = make_empty_snapshot("mdot-exact", 200.0);
        // Single bin spanning r_in .. r_out containing r = 50 kpc
        // Cold inflowing cell: m = 1e7 Msun, v_r = -100 km/s, T = 1e4 K
        // Warm outflowing cell: m = 2e6 Msun, v_r = +50 km/s, T = 1e5 K
        // Hot outflowing cell: m = 5e6 Msun, v_r = +300 km/s, T = 2e6 K
        for (pos, vel, temp, mass) in [
            ([50.0_f32, 0.0, 0.0], [-100.0_f32, 0.0, 0.0], 1.0e4_f32, 1.0e7_f32),
            ([0.0, 50.0, 0.0], [0.0, 50.0, 0.0], 1.0e5, 2.0e6),
            ([0.0, 0.0, 50.0], [0.0, 0.0, 300.0], 2.0e6, 5.0e6),
        ] {
            snap.x_kpc.push(pos[0]);
            snap.y_kpc.push(pos[1]);
            snap.z_kpc.push(pos[2]);
            snap.vx_kms.push(vel[0]);
            snap.vy_kms.push(vel[1]);
            snap.vz_kms.push(vel[2]);
            snap.nh_cm3.push(1.0e-3);
            snap.temp_k.push(temp);
            snap.metallicity_zsun.push(0.5);
            snap.hsml_kpc.push(1.0);
            snap.mass_msun.push(mass);
            snap.x_hi.push(0.0);
        }
        snap.meta.num_cells = snap.len();
        snap.meta.vsys_kms = Some([0.0, 0.0, 0.0]);

        let res = compute_radial_profiles(
            &snap,
            &RadialProfileRequest {
                n_bins: 8,
                r_min_kpc: Some(10.0),
                r_max_kpc: Some(200.0),
                ..Default::default()
            },
        );
        let b = res.bins.iter().find(|b| b.cell_count == 3).unwrap();
        let dr = b.r_outer_kpc - b.r_inner_kpc;
        let exp_in_cold = (-100.0 * 1.0e7 / dr) * MDOT_KMS_OVER_KPC_TO_PER_YR;
        let exp_out_warm = (50.0 * 2.0e6 / dr) * MDOT_KMS_OVER_KPC_TO_PER_YR;
        let exp_out_hot = (300.0 * 5.0e6 / dr) * MDOT_KMS_OVER_KPC_TO_PER_YR;
        let exp_net = exp_in_cold + exp_out_warm + exp_out_hot;

        assert!(b.mdot_in_cold < 0.0);
        assert!((b.mdot_in_cold - exp_in_cold).abs() < 1.0e-9);
        assert_eq!(b.mdot_out_cold, 0.0);
        assert!((b.mdot_out_warm - exp_out_warm).abs() < 1.0e-9);
        assert_eq!(b.mdot_in_warm, 0.0);
        assert!((b.mdot_out_hot - exp_out_hot).abs() < 1.0e-9);
        assert_eq!(b.mdot_in_hot, 0.0);
        assert!((b.mdot_net_msun_yr - exp_net).abs() < 1.0e-9);

        // Also verify sector decomposition separates disk (z=0) vs outflow (z=50)
        let disk = compute_radial_profiles(
            &snap,
            &RadialProfileRequest {
                n_bins: 8,
                r_min_kpc: Some(10.0),
                r_max_kpc: Some(200.0),
                sector: RadialProfileSector::MajorDisk,
                ..Default::default()
            },
        );
        let outflow = compute_radial_profiles(
            &snap,
            &RadialProfileRequest {
                n_bins: 8,
                r_min_kpc: Some(10.0),
                r_max_kpc: Some(200.0),
                sector: RadialProfileSector::MinorOutflow,
                ..Default::default()
            },
        );
        let b_disk = disk.bins.iter().find(|x| x.cell_count > 0).unwrap();
        let b_out = outflow.bins.iter().find(|x| x.cell_count > 0).unwrap();
        assert_eq!(b_disk.cell_count, 2);
        assert_eq!(b_out.cell_count, 1);
        assert!(b_out.mdot_out_hot > 0.0 && b_out.mdot_in_cold == 0.0);
    }

    #[test]
    fn test_exporters_csv_and_apj_latex() {
        let snap = GasSnapshot::load_preset("demo-icm", Some(10_000)).unwrap();
        let res = compute_radial_profiles(&snap, &RadialProfileRequest::default());
        let csv = res.to_csv();
        assert!(csv.starts_with("r_inner_kpc,r_mid_kpc,r_outer_kpc,"));
        assert_eq!(csv.lines().count(), res.bins.len() + 1);

        let tex = res.to_apj_latex();
        assert!(tex.contains("\\begin{deluxetable}"));
        assert!(tex.contains("\\end{deluxetable}"));
        assert!(tex.contains("Mazzotta et al. (2004)"));
        assert!(tex.contains("Lehle et al. (2024)"));
    }

    #[test]
    fn test_hdf5_recentered_cells_with_cosmological_meta_center() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(4_000, 7);
        // Simulate HDF5 bridge: cells are centered at [0, 0, 0] while meta.center_kpc holds
        // the cosmological box position (~35 Mpc).
        snap.meta.center_kpc = [31395.65, 39069.73, 35321.87];
        let res = compute_radial_profiles(&snap, &RadialProfileRequest::default());
        let populated = res.bins.iter().filter(|b| b.cell_count > 0).count();
        assert!(
            populated >= 16,
            "Expected >= 16 populated shells after recentered-frame detection, got {populated}"
        );
        assert!(res.scorecard.ne0_cm3 > 0.0);
        assert!(res.scorecard.min_tcool_tff > 0.0);
    }

    #[test]
    fn test_500k_cell_performance() {
        let snap = GasSnapshot::generate_synthetic_cgm(500_000, 42);
        let res = compute_radial_profiles(&snap, &RadialProfileRequest::default());
        assert_eq!(res.num_cells, 500_000);
        assert_eq!(res.bins.len(), DEFAULT_PROFILE_BINS);
        assert!(res.bins.iter().any(|b| b.cell_count > 1000));
        // Enforce < 150 ms in release builds (debug builds lack SIMD/inlining optimizations)
        if !cfg!(debug_assertions) {
            crate::perf_accel::budget::check_ms("500k-cell radial profile", res.elapsed_ms, 150.0);
        }
    }

    #[test]
    fn test_squared_radius_culling_and_parallel_stars_parity() {
        let mut snap = make_empty_snapshot("stars-and-culling", 2000.0);
        // Add gas cells: inside r_min (2 kpc), inside shell (50 kpc, hot X-ray), and outside all apertures (900 kpc)
        for &(r, t, m) in &[
            (2.0_f32, 1.0e5_f32, 1.0e7_f32),
            (50.0_f32, 2.0e7_f32, 3.0e8_f32),
            (900.0_f32, 1.0e6_f32, 9.0e9_f32),
        ] {
            snap.x_kpc.push(r);
            snap.y_kpc.push(0.0);
            snap.z_kpc.push(0.0);
            snap.vx_kms.push(10.0);
            snap.vy_kms.push(0.0);
            snap.vz_kms.push(0.0);
            snap.nh_cm3.push(1.0e-3);
            snap.temp_k.push(t);
            snap.metallicity_zsun.push(0.3);
            snap.mass_msun.push(m);
        }

        // Populate 10,000 star particles (> CHUNK=8192) to exercise the parallel Rayon stellar loop
        let n_stars = 10_000usize;
        let mut sx = Vec::with_capacity(n_stars);
        let mut sy = Vec::with_capacity(n_stars);
        let mut sz = Vec::with_capacity(n_stars);
        let mut lum = Vec::with_capacity(n_stars);
        for i in 0..n_stars {
            // Mix of stars inside r_min (5 kpc), inside [10, 300) kpc, and outside r_max (500 kpc)
            let r = match i % 3 {
                0 => 5.0_f32,
                1 => 10.0_f32 + ((i % 250) as f32),
                _ => 500.0_f32,
            };
            sx.push(r);
            sy.push(0.0);
            sz.push(0.0);
            lum.push(1.0 + (i % 7) as f32);
        }
        snap.stars = Some(crate::snapshot::StarParticles {
            x_kpc: sx.clone(),
            y_kpc: sy.clone(),
            z_kpc: sz.clone(),
            hsml_kpc: vec![1.0; n_stars],
            lum_g: lum.clone(),
            lum_r: lum.clone(),
            lum_i: lum.clone(),
            vx_kms: Vec::new(),
            vy_kms: Vec::new(),
            vz_kms: Vec::new(),
            mass_msun: Vec::new(),
            age_gyr: Vec::new(),
            metallicity_zsun: Vec::new(),
        });

        let req = RadialProfileRequest {
            n_bins: 10,
            r_min_kpc: Some(10.0),
            r_max_kpc: Some(300.0),
            r200c_kpc: Some(250.0),
            r500c_kpc: Some(160.0),
            m200c_msun: Some(1.0e12),
            mstar_msun: Some(5.0e10),
            sector: RadialProfileSector::AllSky,
        };
        let res = compute_radial_profiles(&snap, &req);

        // Sequential reference for stellar shell fractions
        let ln_rmin = 10.0_f64.ln();
        let inv_dlnr = 10.0 / (300.0_f64.ln() - ln_rmin);
        let mut ref_total = 0.0_f64;
        let mut ref_inner = 0.0_f64;
        let mut ref_shells = [0.0_f64; 10];
        for i in 0..n_stars {
            let r = sx[i] as f64;
            let w = (lum[i] as f64).max(1e-12);
            ref_total += w;
            if r < 10.0 {
                ref_inner += w;
            } else if r < 300.0 {
                let b = (((r.ln() - ln_rmin) * inv_dlnr) as usize).min(9);
                ref_shells[b] += w;
            }
        }
        // Verify far-outside gas cell (900 kpc) was culled and didn't enter any bin
        let total_binned_cells: usize = res.bins.iter().map(|b| b.cell_count).sum();
        assert_eq!(total_binned_cells, 1);

        // Verify exact stellar enclosed mass contribution in every shell <= 1e-12
        let mut cum_sf = ref_inner / ref_total;
        let c200 = nfw_concentration_c200(1.0e12, 0.0);
        let m_dm_200 = (1.0e12 - (1.0e7 + 3.0e8) - 5.0e10_f64).max(0.0);
        for (i, bin) in res.bins.iter().enumerate() {
            let sf_mid = cum_sf + 0.5 * (ref_shells[i] / ref_total);
            cum_sf += ref_shells[i] / ref_total;
            let star_mid = 5.0e10 * sf_mid;
            let dm_mid = m_dm_200 * nfw_enclosed_fraction(bin.r_mid_kpc, 250.0, c200);
            let expected_tot = bin.m_enc_gas_msun + star_mid + dm_mid;
            let rel = (bin.m_enc_total_msun - expected_tot).abs() / expected_tot;
            assert!(
                rel <= 1e-12,
                "bin {i}: m_enc_total_msun rel err {rel:e} > 1e-12"
            );
        }
    }

    #[test]
    fn radial_profiles_and_virial_ref_enforce_rmax_gt_rmin() {
        let snap = GasSnapshot::generate_synthetic_cgm(256, 23);
        let r200 = 200.0;
        let meta = HaloReferenceMeta {
            name: Some("test-halo".to_string()),
            scale: Some("CGM".to_string()),
            m200c: Some(1.0e12),
            r200c: Some(r200),
            mstar: Some(5.0e10),
            redshift: Some(0.0),
        };
        // r_min_kpc >= 1.5 * r200c_kpc (= 300.0) with omitted and invalid r_max_kpc
        for r_max_opt in [None, Some(300.0), Some(100.0)] {
            let req = RadialProfileRequest {
                n_bins: 12,
                r_min_kpc: Some(300.0),
                r_max_kpc: r_max_opt,
                r200c_kpc: Some(r200),
                r500c_kpc: Some(130.0),
                m200c_msun: Some(1.0e12),
                mstar_msun: Some(5.0e10),
                sector: RadialProfileSector::AllSky,
            };
            let res = compute_radial_profiles(&snap, &req);
            assert_eq!(res.bins.len(), 12);
            assert!(res.bins.last().unwrap().r_outer_kpc > res.bins[0].r_inner_kpc);
            for b in &res.bins {
                assert!(b.r_outer_kpc > b.r_inner_kpc);
                assert!(b.mdot_net_msun_yr.is_finite());
            }

            let vref = compute_virial_reference_profile(&meta, &req);
            assert_eq!(vref.bins.len(), 12);
            assert!(vref.bins.last().unwrap().r_outer_kpc > vref.bins[0].r_inner_kpc);
            for b in &vref.bins {
                assert!(b.r_outer_kpc > b.r_inner_kpc);
                assert!(b.m_enc_gas_msun.is_finite() && b.m_enc_gas_msun >= 0.0);
                assert!(b.entropy_kev_cm2.is_finite());
            }
            assert!(vref.scorecard.tcool0_gyr.is_finite());
            assert!(vref.scorecard.k0_kev_cm2.is_finite());
            assert!(vref.scorecard.c_sb.is_finite());
            assert!(vref.scorecard.alpha_sb.is_finite());
        }
    }

    #[test]
    fn radial_profiles_nan_metallicity_does_not_poison_cooling_or_scorecard() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(256, 41);
        // Place a core cell with NaN metallicity inside r_core and r_sb_inner
        snap.x_kpc[0] = 1.0;
        snap.y_kpc[0] = 0.0;
        snap.z_kpc[0] = 0.0;
        snap.nh_cm3[0] = 0.05;
        snap.temp_k[0] = 2.0e7;
        snap.mass_msun[0] = 1.0e7;
        snap.metallicity_zsun[0] = f32::NAN;

        let req = RadialProfileRequest {
            n_bins: 16,
            r_min_kpc: Some(0.5),
            r_max_kpc: Some(250.0),
            r200c_kpc: Some(220.0),
            r500c_kpc: Some(140.0),
            m200c_msun: Some(1.0e12),
            mstar_msun: Some(5.0e10),
            sector: RadialProfileSector::AllSky,
        };
        let res = compute_radial_profiles(&snap, &req);
        assert!(res.scorecard.tcool0_gyr.is_finite());
        assert!(res.scorecard.c_sb.is_finite());
        for b in &res.bins {
            assert!(b.z_mw_zsun.is_finite(), "z_mw_zsun non-finite");
            assert!(b.tcool_gyr.is_finite(), "tcool_gyr non-finite");
        }
    }

    #[test]
    fn xray_proxy_fast_lut_and_combined_quantiles_parity() {
        // 1. X-ray proxy LUT parity (<= 1e-12 relative error across all hot temperatures & Z,
        //    including the top LUT interval right below XRAY_KT_MAX = 100 keV)
        let z_vals = [0.001, 0.01, 0.1, 0.3, 1.0, 3.0, 5.0, 10.0];
        let mut temps: Vec<f64> = (0..=2000)
            .map(|step| 10.0_f64.powf(5.5 + (step as f64) * (9.5 - 5.5) / 2000.0))
            .collect();
        temps.push(99.99 / K_B_KEV);
        temps.push(99.999 / K_B_KEV);
        for temp in temps {
            let t_sqrt = temp.sqrt();
            for &z in &z_vals {
                let ref_val = xray_band_lambda_proxy(temp, z);
                let fast_val = xray_band_lambda_proxy_fast(temp, t_sqrt, z);
                if ref_val == 0.0 {
                    assert_eq!(fast_val, 0.0);
                } else {
                    let rel = (fast_val - ref_val).abs() / ref_val.abs();
                    assert!(
                        rel <= 1e-12,
                        "xray_band_lambda_proxy_fast mismatch at T={temp:.3e}, Z={z}: fast={fast_val} vs ref={ref_val} (rel={rel:.3e})"
                    );
                }
            }
        }

        // 2. Combined (p16, p50, p84) quantile partitioner bit-exact parity
        for &n in &[0usize, 1, 2, 3, 4, 5, 7, 16, 101, 1024] {
            let base: Vec<f32> = (0..n)
                .map(|i| {
                    // Deterministic pseudo-random unsorted sequence with duplicates
                    let x = ((i as u64).wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407) >> 33) as f32;
                    (x * 1e-6) % 13.7
                })
                .collect();
            let mut v_comb = base.clone();
            let (c16, c50, c84) = fast_quantiles_16_50_84_f32(&mut v_comb);

            let mut v16 = base.clone();
            let mut v50 = base.clone();
            let mut v84 = base;
            let r16 = fast_quantile_f32(&mut v16, 0.16);
            let r50 = fast_quantile_f32(&mut v50, 0.50);
            let r84 = fast_quantile_f32(&mut v84, 0.84);

            assert_eq!(c16.to_bits(), r16.to_bits(), "p16 mismatch at n={n}");
            assert_eq!(c50.to_bits(), r50.to_bits(), "p50 mismatch at n={n}");
            assert_eq!(c84.to_bits(), r84.to_bits(), "p84 mismatch at n={n}");
        }
    }

    #[test]
    fn nfw_mass_fn_accurate_at_small_u_and_continuous() {
        // At u = 1e-8, naive (1+u).ln() - u/(1+u) collapses to 0.0; Taylor gives u^2/2 accurately.
        let u_tiny = 1.0e-8_f64;
        let expected_tiny = 0.5 * u_tiny * u_tiny * (1.0 - (4.0 / 3.0) * u_tiny);
        let got_tiny = nfw_mass_fn(u_tiny);
        let rel_tiny = (got_tiny - expected_tiny).abs() / expected_tiny;
        assert!(
            got_tiny > 0.0 && rel_tiny < 1.0e-12,
            "nfw_mass_fn(1e-8)={got_tiny:e} vs {expected_tiny:e} (rel={rel_tiny:e})"
        );

        // Continuity across the u = 1e-3 switchover
        let u_lo = 1.0e-3 * (1.0 - 1.0e-9);
        let u_hi = 1.0e-3 * (1.0 + 1.0e-9);
        let rel_jump = (nfw_mass_fn(u_hi) - nfw_mass_fn(u_lo)).abs() / nfw_mass_fn(u_hi);
        assert!(rel_jump < 1.0e-8, "switchover jump too large: {rel_jump:e}");

        // Exact match with ln_1p - u/(1+u) at O(1)
        for &u in &[0.1_f64, 1.0, 10.0] {
            let expected = u.ln_1p() - u / (1.0 + u);
            assert!((nfw_mass_fn(u) - expected).abs() < 1.0e-14);
        }
    }

    #[test]
    fn virial_reference_profile_preserves_supplied_r200c_in_t_vir() {
        let meta = HaloReferenceMeta {
            name: Some("cluster-test".to_string()),
            scale: Some("ICM".to_string()),
            m200c: None,
            r200c: None,
            mstar: Some(5.0e11),
            redshift: Some(0.0),
        };
        let req_wide = RadialProfileRequest {
            n_bins: 16,
            r_min_kpc: None,
            r_max_kpc: None,
            r200c_kpc: Some(1500.0),
            r500c_kpc: None,
            m200c_msun: Some(1.0e14),
            mstar_msun: Some(5.0e11),
            sector: RadialProfileSector::AllSky,
        };
        let req_compact = RadialProfileRequest {
            r200c_kpc: Some(750.0),
            ..req_wide.clone()
        };
        let prof_wide = compute_virial_reference_profile(&meta, &req_wide);
        let prof_compact = compute_virial_reference_profile(&meta, &req_compact);
        let mid = prof_wide.bins.len() / 2;
        let ratio = prof_compact.bins[mid].t_mw_k / prof_wide.bins[mid].t_mw_k;
        assert!(
            (ratio - 2.0).abs() < 1.0e-6,
            "Halving supplied r200c_kpc at fixed m200c_msun must double T_vir(x200), got ratio={ratio:.6}"
        );
    }

    #[test]
    fn neutral_gas_shell_preserves_atomic_particle_density_pressure_and_tcool() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(256, 7201);
        // Set every cell to cold neutral atomic gas (x_HI = 0.9999, T = 5000 K, n_H = 0.1 cm^-3)
        // and clear explicit ne_cm3 so electron_density() derives ne from x_hi.
        snap.ne_cm3.clear();
        let n = snap.len();
        let nh_val = 0.1_f32;
        let t_val = 5_000.0_f32;
        for i in 0..n {
            snap.nh_cm3[i] = nh_val;
            snap.temp_k[i] = t_val;
            snap.x_hi[i] = 0.9999;
        }
        let req = RadialProfileRequest {
            n_bins: 12,
            r_min_kpc: Some(10.0),
            r_max_kpc: Some(200.0),
            r200c_kpc: Some(200.0),
            r500c_kpc: Some(130.0),
            m200c_msun: Some(1.0e12),
            mstar_msun: Some(5.0e10),
            sector: RadialProfileSector::AllSky,
        };
        let prof = compute_radial_profiles(&snap, &req);
        let populated: Vec<&RadialShellBin> =
            prof.bins.iter().filter(|b| b.cell_count > 0).collect();
        assert!(!populated.is_empty());

        for bin in populated {
            let expected_ntot = bin.ne_cm3 + N_NUCLEI_OVER_NH * bin.nh_cm3;
            let expected_pth = expected_ntot * K_B_ERG * (t_val as f64);
            let rel_pth = (bin.pth_erg_cm3 - expected_pth).abs() / expected_pth;
            assert!(
                rel_pth < 1.0e-4,
                "neutral shell P_th mismatch: got={:.4e}, expected={:.4e} (rel={rel_pth:.3e})",
                bin.pth_erg_cm3,
                expected_pth
            );
            // Must NOT drop by ~4800x to 1.92 * ne * k_B * T
            assert!(
                bin.pth_erg_cm3 > 1000.0 * (NTOT_OVER_NE_IONIZED * bin.ne_cm3 * K_B_ERG * t_val as f64),
                "neutral shell P_th appears to use ionized-only 1.92*ne"
            );
            let lam = cooling_lambda_cgs(bin.t_mw_k, bin.z_mw_zsun);
            if lam > 0.0 {
                let expected_tcool =
                    (1.5 * expected_ntot * K_B_ERG * bin.t_mw_k / (bin.ne_cm3 * bin.nh_cm3 * lam))
                        / GYR_S;
                let rel_tc = (bin.tcool_gyr - expected_tcool).abs() / expected_tcool;
                assert!(
                    rel_tc < 1.0e-4,
                    "neutral shell t_cool mismatch: got={:.4e}, expected={:.4e}",
                    bin.tcool_gyr,
                    expected_tcool
                );
            }
        }
    }

    #[test]
    fn batch24_hoisted_hi_lut_sector_and_virial_profile_parity() {
        // 1. Verify compute_radial_profiles without explicit ne_cm3 (triggering hoisted 3D HI LUT)
        //    produces identical ne_cm3, pth_erg_cm3, and sector counts to snap.electron_density().
        let mut snap = make_empty_snapshot("batch24_hi_lut_parity", 220.0);
        snap.meta.redshift = 0.75;
        snap.meta.lhat = [0.0, 0.0, 1.0];
        let angles = [0.0_f64, 0.25, 0.78, 1.25, 1.50]; // covers disk (<30 deg), mid, and outflow (>60 deg)
        for (k, &phi) in angles.iter().enumerate() {
            for r in [15.0_f64, 45.0, 110.0, 210.0] {
                let x = (r * phi.cos()) as f32;
                let y = 0.0_f32;
                let z = (r * phi.sin()) as f32;
                snap.x_kpc.push(x);
                snap.y_kpc.push(y);
                snap.z_kpc.push(z);
                snap.vx_kms.push(40.0 * ((k as f32) - 2.0));
                snap.vy_kms.push(0.0);
                snap.vz_kms.push(25.0);
                snap.nh_cm3.push(1.0e-3 * (1.0 + k as f32));
                snap.temp_k.push(if k % 2 == 0 { 2.0e4 } else { 2.5e6 });
                snap.metallicity_zsun.push(0.35);
                snap.mass_msun.push(1.0e6);
                // x_hi = 0.0 forces CLOUDY HI lookup path; ne_cm3 left empty
                snap.x_hi.push(0.0);
            }
        }

        // Compare against explicit ne_cm3 prefilled from snap.electron_density(i)
        let mut snap_explicit = snap.clone();
        snap_explicit.ne_cm3 = (0..snap.len())
            .map(|i| snap.electron_density(i) as f32)
            .collect();

        for sector in [
            RadialProfileSector::AllSky,
            RadialProfileSector::MajorDisk,
            RadialProfileSector::MinorOutflow,
        ] {
            let req = RadialProfileRequest {
                n_bins: 12,
                sector,
                r_min_kpc: Some(5.0),
                r_max_kpc: Some(300.0),
                ..Default::default()
            };
            let p_lut = compute_radial_profiles(&snap, &req);
            let p_exp = compute_radial_profiles(&snap_explicit, &req);
            assert_eq!(p_lut.bins.len(), p_exp.bins.len());
            for (a, b) in p_lut.bins.iter().zip(p_exp.bins.iter()) {
                assert_eq!(a.cell_count, b.cell_count, "sector={sector:?} count mismatch");
                if a.cell_count > 0 {
                    let rel_ne = (a.ne_cm3 - b.ne_cm3).abs() / b.ne_cm3.max(1e-30);
                    assert!(
                        rel_ne < 1e-6,
                        "sector={sector:?} ne_cm3 mismatch: {} vs {} (rel={rel_ne:.3e})",
                        a.ne_cm3,
                        b.ne_cm3
                    );
                    let rel_pth = (a.pth_erg_cm3 - b.pth_erg_cm3).abs() / b.pth_erg_cm3.max(1e-30);
                    assert!(rel_pth < 1e-6, "sector={sector:?} pth mismatch");
                    let rel_tc = (a.tcool_gyr - b.tcool_gyr).abs() / b.tcool_gyr.max(1e-30);
                    assert!(rel_tc < 1e-6, "sector={sector:?} tcool mismatch");
                }
            }
            assert!(
                (p_lut.scorecard.alpha_sb - p_exp.scorecard.alpha_sb).abs() < 1e-5,
                "alpha_sb mismatch"
            );
        }

        // 2. Verify virial reference profile matches exact unhoisted NFW + double-beta + c_SB
        let meta = HaloReferenceMeta {
            name: Some("Batch24-ICM".to_string()),
            scale: Some("ICM".to_string()),
            m200c: Some(4.5e14),
            r200c: Some(1550.0),
            mstar: Some(2.0e12),
            redshift: Some(0.2),
        };
        let req = RadialProfileRequest {
            n_bins: 24,
            sector: RadialProfileSector::AllSky,
            ..Default::default()
        };
        let prof = compute_virial_reference_profile(&meta, &req);
        assert_eq!(prof.bins.len(), 24);
        let mut sx_in_ref = 0.0_f64;
        let mut sx_out_ref = 0.0_f64;
        for b in &prof.bins {
            let k_ref = K_B_KEV * b.t_mw_k * b.ne_cm3.powf(-2.0 / 3.0);
            assert!(
                (b.entropy_kev_cm2 - k_ref).abs() / k_ref < 1e-13,
                "entropy parity mismatch"
            );
            if b.r_mid_kpc <= 400.0 {
                let sv = b.r_outer_kpc.powi(3) - b.r_inner_kpc.powi(3);
                let w = b.ne_cm3 * b.ne_cm3 * cooling_lambda_cgs(b.t_mw_k, b.z_mw_zsun) * sv;
                sx_out_ref += w;
                if b.r_mid_kpc <= 40.0 {
                    sx_in_ref += w;
                }
            }
        }
        let c_sb_ref = (sx_in_ref / sx_out_ref).clamp(0.0, 1.0);
        assert!(
            (prof.scorecard.c_sb - c_sb_ref).abs() < 1e-13,
            "virial c_SB parity mismatch: {} vs {}",
            prof.scorecard.c_sb,
            c_sb_ref
        );
    }

    #[test]
    fn virial_reference_profile_sector_invariant_gravity_and_baryon_cap() {
        // Audit A56C-14:
        // 1. Spherical gravitational mass M_enc_gas, M_enc_total, and t_ff must be invariant
        //    across AllSky / MajorDisk / MinorOutflow sectors (unmodulated all-sky density).
        // 2. Default ICM cluster double-beta density must be normalized so
        //    M_gas(<R_200c) + M_star(<R_200c) <= f_b * M_200c and M_enc_total(<R_200c) <= M_200c.
        let icm_meta = HaloReferenceMeta {
            name: Some("A56C-14-ICM".to_string()),
            scale: Some("ICM".to_string()),
            m200c: Some(4.5e14),
            r200c: Some(1550.0),
            mstar: None, // defaults to 0.03 * M_200c
            redshift: Some(0.0),
        };
        let req_all = RadialProfileRequest {
            n_bins: 24,
            sector: RadialProfileSector::AllSky,
            ..Default::default()
        };
        let req_disk = RadialProfileRequest {
            sector: RadialProfileSector::MajorDisk,
            ..req_all.clone()
        };
        let req_out = RadialProfileRequest {
            sector: RadialProfileSector::MinorOutflow,
            ..req_all.clone()
        };

        let p_all = compute_virial_reference_profile(&icm_meta, &req_all);
        let p_disk = compute_virial_reference_profile(&icm_meta, &req_disk);
        let p_out = compute_virial_reference_profile(&icm_meta, &req_out);

        let f_b = 0.157_f64;
        let m200 = 4.5e14_f64;
        let r200 = 1550.0_f64;
        let mstar = 0.03 * m200;
        let a_hernq = (0.015 * r200).max(1.5);

        for i in 0..p_all.bins.len() {
            let a = &p_all.bins[i];
            let d = &p_disk.bins[i];
            let o = &p_out.bins[i];

            // Spherical enclosed gas mass, total mass, and free-fall time are sector-invariant
            assert!(
                (d.m_enc_gas_msun - a.m_enc_gas_msun).abs() <= 1e-12 * a.m_enc_gas_msun.max(1.0),
                "MajorDisk m_enc_gas shifted at bin {i}: {} vs {}",
                d.m_enc_gas_msun,
                a.m_enc_gas_msun
            );
            assert!(
                (o.m_enc_gas_msun - a.m_enc_gas_msun).abs() <= 1e-12 * a.m_enc_gas_msun.max(1.0),
                "MinorOutflow m_enc_gas shifted at bin {i}: {} vs {}",
                o.m_enc_gas_msun,
                a.m_enc_gas_msun
            );
            assert!(
                (d.m_enc_total_msun - a.m_enc_total_msun).abs()
                    <= 1e-12 * a.m_enc_total_msun.max(1.0),
                "MajorDisk m_enc_total shifted at bin {i}"
            );
            assert!(
                (o.m_enc_total_msun - a.m_enc_total_msun).abs()
                    <= 1e-12 * a.m_enc_total_msun.max(1.0),
                "MinorOutflow m_enc_total shifted at bin {i}"
            );
            assert!(
                (d.tff_gyr - a.tff_gyr).abs() <= 1e-12 * a.tff_gyr.max(1e-12),
                "MajorDisk t_ff shifted at bin {i}: {} vs {}",
                d.tff_gyr,
                a.tff_gyr
            );
            assert!(
                (o.tff_gyr - a.tff_gyr).abs() <= 1e-12 * a.tff_gyr.max(1e-12),
                "MinorOutflow t_ff shifted at bin {i}: {} vs {}",
                o.tff_gyr,
                a.tff_gyr
            );

            // Local sector electron density modulation still applies to thermodynamics
            assert!(
                ((d.ne_cm3 / a.ne_cm3) - 1.35).abs() < 1e-12,
                "MajorDisk ne modulation expected 1.35, got {}",
                d.ne_cm3 / a.ne_cm3
            );
            assert!(
                ((o.ne_cm3 / a.ne_cm3) - 0.82).abs() < 1e-12,
                "MinorOutflow ne modulation expected 0.82, got {}",
                o.ne_cm3 / a.ne_cm3
            );

            // Baryon & total mass conservation inside R_200c
            if a.r_mid_kpc <= r200 {
                let h_frac = a.r_mid_kpc / (a.r_mid_kpc + a_hernq);
                let m_star_enc = mstar * h_frac * h_frac;
                let m_baryon = a.m_enc_gas_msun + m_star_enc;
                assert!(
                    m_baryon <= f_b * m200 * (1.0 + 1e-9),
                    "ICM baryonic mass exceeds f_b * M_200c at r={:.1} kpc: {:.3e} > {:.3e}",
                    a.r_mid_kpc,
                    m_baryon,
                    f_b * m200
                );
                assert!(
                    a.m_enc_total_msun <= m200 * (1.0 + 1e-9),
                    "ICM total enclosed mass exceeds M_200c at r={:.1} kpc: {:.3e} > {:.3e}",
                    a.r_mid_kpc,
                    a.m_enc_total_msun,
                    m200
                );
            }
        }
    }

    #[test]
    fn virial_reference_profile_coarse_grid_and_excessive_mstar_baryon_cap() {
        let icm_meta = HaloReferenceMeta {
            name: Some("A56C-14-ICM-Coarse".to_string()),
            scale: Some("ICM".to_string()),
            m200c: Some(4.5e14),
            r200c: Some(1550.0),
            mstar: None,
            redshift: Some(0.0),
        };
        let f_b = 0.157_f64;
        let m200 = 4.5e14_f64;
        let r200 = 1550.0_f64;
        let mstar = 0.03 * m200;
        let a_hernq = (0.015 * r200).max(1.5);

        // 1. Coarse custom grid (n_bins = 8, r_min_kpc = 0.5) must still strictly obey the baryon cap
        let coarse_req = RadialProfileRequest {
            n_bins: 8,
            r_min_kpc: Some(0.5),
            sector: RadialProfileSector::AllSky,
            ..Default::default()
        };
        let p_coarse = compute_virial_reference_profile(&icm_meta, &coarse_req);
        for b in &p_coarse.bins {
            if b.r_mid_kpc <= r200 {
                let h_frac = b.r_mid_kpc / (b.r_mid_kpc + a_hernq);
                let m_star_enc = mstar * h_frac * h_frac;
                let m_baryon = b.m_enc_gas_msun + m_star_enc;
                assert!(
                    m_baryon <= f_b * m200 * (1.0 + 1e-9),
                    "Coarse grid baryonic mass exceeds f_b * M_200c at r={:.1} kpc: {:.3e} > {:.3e}",
                    b.r_mid_kpc,
                    m_baryon,
                    f_b * m200
                );
                assert!(
                    b.m_enc_total_msun <= m200 * (1.0 + 1e-9),
                    "Coarse grid total mass exceeds M_200c at r={:.1} kpc: {:.3e} > {:.3e}",
                    b.r_mid_kpc,
                    b.m_enc_total_msun,
                    m200
                );
            }
        }

        // 2. Caller supplying mstar_msun > f_b * M_200c (e.g. 0.2 * M_200c) must be normalized so
        //    total enclosed mass stays <= M_200c inside R_200c and gas thermodynamics do not collapse.
        let excess_mstar_req = RadialProfileRequest {
            n_bins: 24,
            mstar_msun: Some(0.20 * m200),
            sector: RadialProfileSector::AllSky,
            ..Default::default()
        };
        let p_excess = compute_virial_reference_profile(&icm_meta, &excess_mstar_req);
        for b in &p_excess.bins {
            assert!(
                b.ne_cm3.is_finite() && b.ne_cm3 > 0.0,
                "Expected positive finite ne_cm3, got {}",
                b.ne_cm3
            );
            assert!(
                b.entropy_kev_cm2.is_finite() && b.entropy_kev_cm2 > 0.0,
                "Expected positive finite entropy, got {}",
                b.entropy_kev_cm2
            );
            assert!(
                b.tcool_gyr.is_finite() && b.tcool_gyr > 0.0 && b.tff_gyr.is_finite() && b.tff_gyr > 0.0,
                "Expected positive finite timescales"
            );
            if b.r_mid_kpc <= r200 {
                assert!(
                    b.m_enc_total_msun <= m200 * (1.0 + 1e-9),
                    "Excess-mstar total mass exceeds M_200c at r={:.1} kpc: {:.3e} > {:.3e}",
                    b.r_mid_kpc,
                    b.m_enc_total_msun,
                    m200
                );
            }
        }
        // Core gas density must remain physically non-collapsed (at least 1% of raw cluster core)
        assert!(
            p_excess.bins[0].ne_cm3 > 1.0e-4,
            "Excess-mstar gas density collapsed unexpectedly: {}",
            p_excess.bins[0].ne_cm3
        );
    }

    #[test]
    fn perf_b53_profiles_double_beta_quadrature_and_virial_hoisting_parity() {
        // 1. Verify hoisted double_beta_vol_integral matches direct panel formula to <= 1e-13
        let got_full = double_beta_vol_integral(0.0, 1.0);
        let got_split = double_beta_vol_integral(0.0, 0.035)
            + double_beta_vol_integral(0.035, 0.22)
            + double_beta_vol_integral(0.22, 1.0);
        assert!(
            (got_full - got_split).abs() <= 1e-14 * got_full.abs(),
            "double_beta_vol_integral additivity mismatch: full={got_full}, split={got_split}"
        );

        // 2. Verify cbrt-based core entropy K0 matches powf(-2/3) to <= 1e-13
        for &(ne0, t0_k) in &[(1.0e-4_f64, 2.0e6), (0.035, 4.5e7), (1.0e-12, 1.0e4)] {
            let ref_k0 = K_B_KEV * t0_k * ne0.max(1.0e-12).powf(-2.0 / 3.0);
            let c = ne0.max(1.0e-12).cbrt();
            let fast_k0 = (K_B_KEV * t0_k) / (c * c);
            assert!(
                (fast_k0 - ref_k0).abs() <= 1e-13 * ref_k0.abs(),
                "K0 cbrt parity mismatch at ne0={ne0}: fast={fast_k0}, ref={ref_k0}"
            );
        }

        // 3. End-to-end virial reference profile check
        let meta = HaloReferenceMeta {
            name: Some("batch53-cluster".to_string()),
            scale: None,
            m200c: Some(5.0e14),
            r200c: Some(1650.0),
            mstar: Some(1.2e12),
            redshift: Some(0.2),
        };
        let req = RadialProfileRequest::default();
        let res = compute_virial_reference_profile(&meta, &req);
        assert!(!res.bins.is_empty());
        for b in &res.bins {
            assert!(b.ne_cm3.is_finite() && b.ne_cm3 > 0.0);
            assert!(b.t_mw_k.is_finite() && b.t_mw_k > 0.0);
            assert!(b.tcool_gyr.is_finite() && b.tff_gyr.is_finite());
        }
    }

    #[test]
    fn radial_profiles_invariant_under_bulk_velocity_boost() {
        let mut base = make_empty_snapshot("vbulk-base", 200.0);
        // Symmetric 6-axis shell at r = 50 kpc with pure radial outflow (+120 km/s)
        for &(pos, vel) in &[
            ([50.0_f32, 0.0, 0.0], [120.0_f32, 0.0, 0.0]),
            ([-50.0, 0.0, 0.0], [-120.0, 0.0, 0.0]),
            ([0.0, 50.0, 0.0], [0.0, 120.0, 0.0]),
            ([0.0, -50.0, 0.0], [0.0, -120.0, 0.0]),
            ([0.0, 0.0, 50.0], [0.0, 0.0, 120.0]),
            ([0.0, 0.0, -50.0], [0.0, 0.0, -120.0]),
        ] {
            base.x_kpc.push(pos[0]);
            base.y_kpc.push(pos[1]);
            base.z_kpc.push(pos[2]);
            base.vx_kms.push(vel[0]);
            base.vy_kms.push(vel[1]);
            base.vz_kms.push(vel[2]);
            base.nh_cm3.push(1.0e-3);
            base.temp_k.push(1.0e6);
            base.metallicity_zsun.push(0.3);
            base.hsml_kpc.push(2.0);
            base.mass_msun.push(1.0e7);
            base.x_hi.push(0.0);
        }
        base.meta.num_cells = base.len();

        let mut boosted = base.clone();
        let v_bulk = [250.0_f32, -150.0, 80.0];
        for i in 0..boosted.len() {
            boosted.vx_kms[i] += v_bulk[0];
            boosted.vy_kms[i] += v_bulk[1];
            boosted.vz_kms[i] += v_bulk[2];
        }

        let req = RadialProfileRequest {
            n_bins: 8,
            r_min_kpc: Some(10.0),
            r_max_kpc: Some(200.0),
            ..Default::default()
        };
        let r0 = compute_radial_profiles(&base, &req);
        let r1 = compute_radial_profiles(&boosted, &req);
        for (b0, b1) in r0.bins.iter().zip(r1.bins.iter()) {
            assert!((b0.mdot_in_hot - b1.mdot_in_hot).abs() < 1e-6);
            assert!((b0.mdot_out_hot - b1.mdot_out_hot).abs() < 1e-6);
            assert!((b0.mdot_net_msun_yr - b1.mdot_net_msun_yr).abs() < 1e-6);
        }
    }

    #[test]
    fn r23_compute_radial_profiles_respects_snapshot_cosmology() {
        let mut snap_p18 = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        snap_p18.meta.redshift = 0.0;
        snap_p18.meta.rvir_kpc = 220.0;
        snap_p18.meta.cosmology = Some(crate::cosmology::FlatLcdmCosmology::PLANCK18);

        let mut snap_h73 = snap_p18.clone();
        snap_h73.meta.cosmology =
            crate::cosmology::FlatLcdmCosmology::from_header(0.73, 0.25, 0.75);

        let req = RadialProfileRequest {
            n_bins: 10,
            m200c_msun: None,
            r200c_kpc: Some(220.0),
            ..Default::default()
        };
        let res_p18 = compute_radial_profiles(&snap_p18, &req);
        let res_h73 = compute_radial_profiles(&snap_h73, &req);

        let expected_ratio = (73.0_f64 / crate::cosmology::PLANCK18_H0_KMS_MPC).powi(2);
        let actual_ratio = res_h73.m200c_msun / res_p18.m200c_msun;
        assert!(
            (actual_ratio - expected_ratio).abs() / expected_ratio < 1e-12,
            "expected m200c ratio (73/67.36)^2 = {expected_ratio:.8}, got {actual_ratio:.8}"
        );
    }

    #[test]
    fn profiles_empty_snapshot_and_degenerate_inputs_stay_finite() {
        let empty = make_empty_snapshot("empty-halo", 220.0);
        let res = compute_radial_profiles(&empty, &RadialProfileRequest::default());
        assert_eq!(res.num_cells, 0);
        assert_eq!(res.bins.len(), DEFAULT_PROFILE_BINS);
        assert!(res.bins.iter().all(|b| b.cell_count == 0));
        assert!(res.bins.iter().all(|b| b.m_hse_msun.is_none() && b.b_hse.is_none() && b.t_sl_kev.is_none()));
        assert!(res.bins.iter().all(|b| b.tcool_gyr == 0.0 && b.tcool_over_tff == 0.0 && b.tff_gyr.is_finite()));
        assert_eq!(res.scorecard.ne0_cm3, 0.0);
        assert_eq!(res.scorecard.k0_kev_cm2, 0.0);
        assert_eq!(res.scorecard.tcool0_gyr, 0.0);
        assert_eq!(res.scorecard.c_sb, 0.0);
        assert_eq!(res.scorecard.alpha_sb, 0.0);
        assert_eq!(res.scorecard.min_tcool_tff, 0.0);
        assert!(res.scorecard.b_hse_median.is_none());
        let csv = res.to_csv();
        assert_eq!(csv.lines().count(), DEFAULT_PROFILE_BINS + 1);
        assert!(res.to_apj_latex().contains("\\nodata"));

        // Non-positive, NaN, and Inf request radii/masses/redshift must fall back cleanly
        let mut bad_meta = empty;
        bad_meta.meta.redshift = f64::INFINITY;
        bad_meta.meta.rvir_kpc = -50.0;
        for &bad in &[0.0, -10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let req = RadialProfileRequest {
                n_bins: 0,
                r_min_kpc: Some(bad),
                r_max_kpc: Some(bad),
                r200c_kpc: Some(bad),
                r500c_kpc: Some(bad),
                m200c_msun: Some(bad),
                mstar_msun: Some(bad),
                sector: RadialProfileSector::AllSky,
            };
            let prof = compute_radial_profiles(&bad_meta, &req);
            assert_eq!(prof.bins.len(), MIN_PROFILE_BINS);
            assert!(prof.r200c_kpc.is_finite() && prof.r200c_kpc > 0.0);
            assert!(prof.r500c_kpc.is_finite() && prof.r500c_kpc > 0.0);
            assert!(prof.m200c_msun.is_finite() && prof.m200c_msun > 0.0);
            assert!(prof.redshift.is_finite() && prof.redshift >= 0.0);
            for b in &prof.bins {
                assert!(b.r_outer_kpc > b.r_inner_kpc);
                assert!(b.tff_gyr.is_finite());
            }

            let vmeta = HaloReferenceMeta {
                name: Some("bad-meta".to_string()),
                scale: Some("CGM".to_string()),
                m200c: Some(bad),
                r200c: Some(bad),
                mstar: Some(bad),
                redshift: Some(bad),
            };
            let vprof = compute_virial_reference_profile(&vmeta, &req);
            assert_eq!(vprof.bins.len(), MIN_PROFILE_BINS);
            for b in &vprof.bins {
                assert!(b.ne_cm3.is_finite() && b.t_mw_k.is_finite());
                assert!(b.entropy_kev_cm2.is_finite() && b.tcool_gyr.is_finite() && b.tff_gyr.is_finite());
                assert!(b.tcool_over_tff.is_finite() && b.mdot_net_msun_yr.is_finite());
            }
            assert!(vprof.scorecard.tcool0_gyr.is_finite());
            assert!(vprof.scorecard.k0_kev_cm2.is_finite());
            assert!(vprof.scorecard.c_sb.is_finite());
            assert!(vprof.scorecard.alpha_sb.is_finite());
        }
    }

    #[test]
    fn profiles_skip_zero_mass_non_positive_and_non_finite_cells() {
        let mut snap = make_empty_snapshot("corrupt-cells", 200.0);
        snap.meta.vsys_kms = Some([0.0, 0.0, 0.0]);
        let mut push_cell = |pos: [f32; 3], vel: [f32; 3], nh: f32, t: f32, z: f32, m: f32| {
            snap.x_kpc.push(pos[0]);
            snap.y_kpc.push(pos[1]);
            snap.z_kpc.push(pos[2]);
            snap.vx_kms.push(vel[0]);
            snap.vy_kms.push(vel[1]);
            snap.vz_kms.push(vel[2]);
            snap.nh_cm3.push(nh);
            snap.temp_k.push(t);
            snap.metallicity_zsun.push(z);
            snap.hsml_kpc.push(1.0);
            snap.mass_msun.push(m);
            snap.x_hi.push(0.0);
        };

        // Valid baseline cell at r = 50 kpc with T = 1e6 K, nH = 1e-2 cm^-3, v_r = +100 km/s
        push_cell([50.0, 0.0, 0.0], [100.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, 1.0e6);
        // Valid cell at r = 50 kpc with NaN velocity: MUST contribute to thermodynamics, NOT mdot
        push_cell([0.0, 50.0, 0.0], [f32::NAN, f32::INFINITY, 0.0], 1.0e-2, 1.0e6, 0.5, 1.0e6);
        // Cell at exact origin r = 0 (must be skipped safely)
        push_cell([0.0, 0.0, 0.0], [0.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, 1.0e7);
        // Corrupt cells that MUST be skipped without fabricating 1e-12 cm^-3 or 10 K
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, 0.0);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, -1.0e5);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, f32::NAN);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, f32::INFINITY);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 0.0, 1.0e6, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], -1.0e-2, 1.0e6, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], f32::NAN, 1.0e6, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], f32::NEG_INFINITY, 1.0e6, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], f32::INFINITY, 1.0e6, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, 0.0, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, -500.0, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, f32::NAN, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, f32::NEG_INFINITY, 0.5, 1.0e9);
        push_cell([50.0, 0.0, 0.0], [50.0, 0.0, 0.0], 1.0e-2, f32::INFINITY, 0.5, 1.0e9);
        push_cell([f32::NAN, 50.0, 0.0], [0.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, 1.0e9);
        push_cell([f32::INFINITY, 0.0, 0.0], [0.0, 0.0, 0.0], 1.0e-2, 1.0e6, 0.5, 1.0e9);
        snap.meta.num_cells = snap.len();

        let req = RadialProfileRequest {
            n_bins: 8,
            r_min_kpc: Some(10.0),
            r_max_kpc: Some(200.0),
            ..Default::default()
        };
        let res = compute_radial_profiles(&snap, &req);
        let total_cells: usize = res.bins.iter().map(|b| b.cell_count).sum();
        assert_eq!(total_cells, 2, "only the 2 valid cells should be binned");
        let b = res.bins.iter().find(|b| b.cell_count == 2).unwrap();
        assert!((b.nh_cm3 - 1.0e-2).abs() < 1.0e-8, "corrupt cells poisoned nh_cm3: {}", b.nh_cm3);
        assert!((b.t_mw_k - 1.0e6).abs() < 1.0, "corrupt cells poisoned t_mw_k: {}", b.t_mw_k);
        assert!((b.m_enc_gas_msun - 1.0e6).abs() < 1.0e-3, "mid-shell gas mass should reflect only 2e6 Msun");
        let dr = b.r_outer_kpc - b.r_inner_kpc;
        let expected_mdot = (100.0 * 1.0e6 / dr) * MDOT_KMS_OVER_KPC_TO_PER_YR;
        assert!((b.mdot_out_hot - expected_mdot).abs() < 1.0e-9);
        assert_eq!(b.mdot_in_hot, 0.0);
        assert!(b.mdot_net_msun_yr.is_finite());

        // Extreme f32::MAX-scale temperature with tiny n_e must not overflow entropy quantiles to Inf
        let mut ext = make_empty_snapshot("extreme-entropy", 200.0);
        ext.x_kpc = vec![50.0];
        ext.y_kpc = vec![0.0];
        ext.z_kpc = vec![0.0];
        ext.vx_kms = vec![0.0];
        ext.vy_kms = vec![0.0];
        ext.vz_kms = vec![0.0];
        ext.nh_cm3 = vec![1.0e-12];
        ext.ne_cm3 = vec![1.0e-16];
        ext.temp_k = vec![1.0e36];
        ext.metallicity_zsun = vec![0.3];
        ext.hsml_kpc = vec![1.0];
        ext.mass_msun = vec![1.0e6];
        ext.x_hi = vec![0.0];
        ext.meta.num_cells = 1;
        let ext_res = compute_radial_profiles(&ext, &req);
        let eb = ext_res.bins.iter().find(|b| b.cell_count == 1).unwrap();
        assert!(eb.entropy_kev_cm2.is_finite());
        assert!(eb.entropy_p16.is_finite());
        assert!(eb.entropy_p84.is_finite());
        assert!(eb.ne_median_cm3.is_finite());
    }

    #[test]
    fn profiles_star_particles_ignore_non_finite_positions_and_luminosities() {
        let mut snap = make_empty_snapshot("bad-stars", 250.0);
        snap.x_kpc = vec![50.0];
        snap.y_kpc = vec![0.0];
        snap.z_kpc = vec![0.0];
        snap.vx_kms = vec![0.0];
        snap.vy_kms = vec![0.0];
        snap.vz_kms = vec![0.0];
        snap.nh_cm3 = vec![1.0e-3];
        snap.temp_k = vec![1.0e6];
        snap.metallicity_zsun = vec![0.3];
        snap.mass_msun = vec![1.0e7];
        snap.x_hi = vec![0.0];
        snap.meta.num_cells = 1;

        for &n_stars in &[4usize, 9_000usize] {
            let mut sx = vec![5.0_f32; n_stars];
            let sy = vec![0.0_f32; n_stars];
            let sz = vec![0.0_f32; n_stars];
            let mut lum = vec![2.0_f32; n_stars];
            sx[0] = f32::NAN;
            sx[1] = f32::INFINITY;
            lum[2] = f32::NAN;
            lum[3] = f32::INFINITY;
            snap.stars = Some(crate::snapshot::StarParticles {
                x_kpc: sx,
                y_kpc: sy,
                z_kpc: sz,
                hsml_kpc: vec![1.0; n_stars],
                lum_g: lum.clone(),
                lum_r: lum.clone(),
                lum_i: lum,
                vx_kms: Vec::new(),
                vy_kms: Vec::new(),
                vz_kms: Vec::new(),
                mass_msun: Vec::new(),
                age_gyr: Vec::new(),
                metallicity_zsun: Vec::new(),
            });
            let res = compute_radial_profiles(
                &snap,
                &RadialProfileRequest {
                    n_bins: 8,
                    r_min_kpc: Some(10.0),
                    r_max_kpc: Some(250.0),
                    r200c_kpc: Some(250.0),
                    m200c_msun: Some(1.0e12),
                    mstar_msun: Some(5.0e10),
                    ..Default::default()
                },
            );
            for b in &res.bins {
                assert!(b.m_enc_total_msun.is_finite() && b.m_enc_total_msun > 0.0);
                assert!(b.tff_gyr.is_finite() && b.tff_gyr > 0.0);
            }
            if n_stars == 4 {
                // All 4 stars were corrupt -> stellar enclosed contribution must be 0
                let c200 = nfw_concentration_c200(1.0e12, 0.0);
                let dm0 = (1.0e12 - 1.0e7 - 5.0e10_f64)
                    * nfw_enclosed_fraction(res.bins[0].r_mid_kpc, 250.0, c200);
                assert!((res.bins[0].m_enc_total_msun - dm0).abs() / dm0 < 1e-12);
            }
        }
    }

    #[test]
    fn profiles_quantile_cuspiness_and_quadrature_edge_cases() {
        // fast_quantile (f64)
        assert_eq!(fast_quantile(&mut [], 0.5), 0.0);
        assert_eq!(fast_quantile(&mut [42.0], 0.5), 42.0);
        assert_eq!(fast_quantile(&mut [f64::NAN], 0.5), 0.0);
        assert_eq!(fast_quantile(&mut [f64::INFINITY], 0.5), 0.0);
        assert_eq!(fast_quantile(&mut [3.5, 3.5, 3.5, 3.5], 0.16), 3.5);
        assert_eq!(fast_quantile(&mut [3.5, 3.5, 3.5, 3.5], 0.84), 3.5);
        assert_eq!(fast_quantile(&mut [f64::NAN, 10.0, f64::INFINITY, 2.0, f64::NEG_INFINITY, 6.0], 0.5), 6.0);
        assert_eq!(fast_quantile(&mut [f64::NAN, f64::INFINITY], 0.5), 0.0);
        assert_eq!(fast_quantile(&mut [1.0, 2.0, 3.0], f64::NAN), 0.0);
        assert_eq!(fast_quantile(&mut [1.0, 2.0, 3.0], f64::INFINITY), 0.0);

        // fast_quantile_f32 and fast_quantiles_16_50_84_f32
        assert_eq!(fast_quantile_f32(&mut [], 0.5), 0.0);
        assert_eq!(fast_quantile_f32(&mut [7.0], 0.5), 7.0);
        assert_eq!(fast_quantile_f32(&mut [f32::NAN], 0.5), 0.0);
        assert_eq!(fast_quantile_f32(&mut [1.0, 2.0, 3.0], f64::NAN), 0.0);
        assert_eq!(fast_quantiles_16_50_84_f32(&mut []), (0.0, 0.0, 0.0));
        assert_eq!(fast_quantiles_16_50_84_f32(&mut [9.0]), (9.0, 9.0, 9.0));
        assert_eq!(fast_quantiles_16_50_84_f32(&mut [f32::NAN, f32::INFINITY]), (0.0, 0.0, 0.0));
        assert_eq!(fast_quantiles_16_50_84_f32(&mut [4.25, 4.25, 4.25, 4.25]), (4.25, 4.25, 4.25));
        assert_eq!(
            fast_quantiles_16_50_84_f32(&mut [f32::NAN, 10.0, f32::NEG_INFINITY, 2.0, 6.0, f32::INFINITY]),
            (2.0, 6.0, 10.0)
        );

        // double_beta_vol_integral non-finite and inverted bounds
        assert_eq!(double_beta_vol_integral(f64::NAN, 1.0), 0.0);
        assert_eq!(double_beta_vol_integral(0.0, f64::INFINITY), 0.0);
        assert_eq!(double_beta_vol_integral(0.5, 0.2), 0.0);
        assert_eq!(double_beta_vol_integral(0.5, 0.5), 0.0);

        // compute_cuspiness_alpha empty, single-bin, and non-finite bin guards
        assert_eq!(compute_cuspiness_alpha(&[], 10.0), 0.0);
        let empty_prof = compute_radial_profiles(&make_empty_snapshot("cusp-empty", 200.0), &RadialProfileRequest::default());
        assert_eq!(compute_cuspiness_alpha(&empty_prof.bins, 10.0), 0.0);
        let mut bad_bins = empty_prof.bins;
        bad_bins[0].cell_count = 1;
        bad_bins[0].ne_cm3 = 1.0e-2;
        bad_bins[1].cell_count = 1;
        bad_bins[1].ne_cm3 = f64::NAN;
        bad_bins[2].cell_count = 1;
        bad_bins[2].ne_cm3 = 0.0;
        bad_bins[3].cell_count = 1;
        bad_bins[3].r_mid_kpc = f64::NAN;
        bad_bins[3].ne_cm3 = 1.0e-3;
        assert_eq!(compute_cuspiness_alpha(&bad_bins, 10.0), 0.0);
    }
}
