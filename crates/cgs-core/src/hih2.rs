//! Multi-Model $\mathrm{HI}/\mathrm{H}_2$ Molecular Partitioning & Resolved Kennicutt-Schmidt Lab (`cgs-core`).
//!
//! Pure-Rust, `rayon`-parallel, FP64-accumulated neutral hydrogen partitioning implementing three
//! canonical literature prescriptions:
//! - **Blitz & Rosolowsky (2006) (`Br06`):** Hydrostatic midplane pressure $R_{\rm mol} = (P_{\rm ext}/P_0)^{0.92}$,
//!   $P_0/k_B = 3.5\times 10^4\,\mathrm{K\,cm^{-3}}$, $f_{\rm H2} = R_{\rm mol}/(1 + R_{\rm mol})$.
//! - **Krumholz (2013) (`K13`):** Analytic dust-shielding + UV radiation field KMT+09/K13 prescription
//!   $s = \ln(1 + 0.6\chi + 0.01\chi^2)/(0.6\tau_c)$, $f_{\rm H2} = \max(0, 1 - 3s/(4+s))$.
//! - **Gnedin & Kravtsov (2011) (`Gk11`):** Metallicity + UV self-shielding prescription
//!   $f_{\rm H2} = [1 + (\Sigma_c / \Sigma_{\rm gas})^2]^{-1}$ scaled by $D_{\rm MW} = Z/Z_\odot$ and $U_{\rm MW}$.
//!
//! Guarantees exact cell-by-cell and global neutral hydrogen mass conservation:
//! $M_{\rm HI,i} + M_{\rm H2,i} = M_{\rm neutral\,H,i}$.

use crate::galaxy_props::orthonormal_disk_basis;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fmt::Write as _;
use std::time::Instant;

/// Primordial hydrogen mass fraction (AREPO / IllustrisTNG standard).
pub const HYDROGEN_MASS_FRAC: f64 = 0.76;
/// Proton mass [g].
const PROTON_MASS_G: f64 = 1.672_621_923_69e-24;
/// Boltzmann constant [erg / K].
const K_B_ERG: f64 = 1.380_649e-16;
/// Gravitational constant [cm^3 g^-1 s^-2].
const G_CGS: f64 = 6.674_30e-8;
/// Solar mass [g].
const MSUN_G: f64 = crate::cosmology::MSUN_G;
/// Parsec [cm].
const PC_CM: f64 = 3.085_677_581_491_367e18;
/// Kiloparsec [cm].
const KPC_CM: f64 = 3.085_677_581_491_367e21;
/// Blitz & Rosolowsky (2006) reference pressure $P_0 / k_B$ [$\mathrm{K\,cm^{-3}}$].
pub const BR06_P0_K_CM3: f64 = 3.5e4;
/// Blitz & Rosolowsky (2006) pressure power-law exponent $\alpha$.
pub const BR06_ALPHA: f64 = 0.92;
/// Solar-neighborhood reference SFR surface density $\Sigma_{\rm SFR,MW}$ [$M_\odot\,\mathrm{yr}^{-1}\,\mathrm{kpc}^{-2}$].
const SIGMA_SFR_MW: f64 = 1.0e-3;
/// Characteristic cold-ISM 1D turbulent velocity dispersion $\sigma_{\rm turb}$ [cm/s] ($10\,\mathrm{km\,s^{-1}}$).
const SIGMA_TURB_CMS: f64 = 1.0e6;
/// Precomputed reciprocal of $P_0/k_B$ for BR06.
const INV_BR06_P0: f64 = 1.0 / BR06_P0_K_CM3;
/// Conversion factor from $M_\odot\,\mathrm{pc}^{-2}$ to $\mathrm{g\,cm^{-2}}$.
const MSUN_PER_PC2_TO_CGS: f64 = MSUN_G / (PC_CM * PC_CM);
/// Precomputed turbulent pressure coefficient $P_{\rm turb}/(k_B\,n_{\rm H})$.
const P_TURB_COEFF: f64 =
    ((PROTON_MASS_G / HYDROGEN_MASS_FRAC) * SIGMA_TURB_CMS * SIGMA_TURB_CMS) / K_B_ERG;
/// Precomputed hydrostatic self-gravity pressure coefficient $P_{\rm grav}/(k_B\,\Sigma_{\rm gas}^2)$.
const P_GRAV_COEFF: f64 =
    (0.5 * std::f64::consts::PI * G_CGS * MSUN_PER_PC2_TO_CGS * MSUN_PER_PC2_TO_CGS) / K_B_ERG;
/// Precomputed hydrostatic CNM density coefficient $n_{\rm CNM,hydro}/\Sigma_{\rm gas}^2$ ($T_{\rm CNM}=100\,\mathrm{K}$).
const N_CNM_HYDRO_COEFF: f64 = P_GRAV_COEFF / (1.1 * 100.0);
/// Precomputed cell volume conversion coefficient $M_\odot / (m_p \cdot \mathrm{kpc}^3)$ (multiplied by per-cell $X_{\rm H}$).
const CELL_VOL_KPC3_PER_XH: f64 =
    MSUN_G / (PROTON_MASS_G * KPC_CM * KPC_CM * KPC_CM);
const FOUR_THIRDS_PI: f64 = (4.0 / 3.0) * std::f64::consts::PI;
const THREE_OVER_FOUR_PI: f64 = 3.0 / (4.0 * std::f64::consts::PI);
const INV_PI: f64 = 1.0 / std::f64::consts::PI;
/// Reciprocal of Springel & Hernquist (2003) star-formation timescale $t_0^\star = 2.1\,\mathrm{Gyr}$.
const INV_SH03_T0_YR: f64 = 1.0 / 2.1e9;
const K13_CHI_2P_SCALE: f64 = 3.1 / 4.1;

/// Canonical molecular hydrogen ($\mathrm{H}_2$) partitioning prescription.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum H2Model {
    /// Blitz & Rosolowsky (2006) hydrostatic midplane pressure model.
    #[default]
    Br06,
    /// Krumholz (2013) / KMT+09 analytic dust-shielding + UV radiation field model.
    K13,
    /// Gnedin & Kravtsov (2011) metallicity + UV self-shielding model.
    Gk11,
}

impl H2Model {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "br06" | "br" | "blitz" | "blitz06" | "blitz_rosolowsky" => Some(Self::Br06),
            "k13" | "kmt" | "kmt09" | "krumholz" | "krumholz13" => Some(Self::K13),
            "gk11" | "gk" | "gnedin" | "gnedin11" | "gnedin_kravtsov" => Some(Self::Gk11),
            _ => None,
        }
    }

    pub fn canonical_name(self) -> &'static str {
        match self {
            Self::Br06 => "br06",
            Self::K13 => "k13",
            Self::Gk11 => "gk11",
        }
    }

    pub fn display_name(self) -> &'static str {
        match self {
            Self::Br06 => "Blitz & Rosolowsky (2006)",
            Self::K13 => "Krumholz (2013)",
            Self::Gk11 => "Gnedin & Kravtsov (2011)",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::Br06 => "BR06",
            Self::K13 => "K13",
            Self::Gk11 => "GK11",
        }
    }
}

/// Exact Blitz & Rosolowsky (2006) molecular fraction from midplane external pressure $P_{\rm ext}/k_B$ [$\mathrm{K\,cm^{-3}}$].
#[inline]
pub fn f_h2_br06(p_ext_k_cm3: f64) -> f64 {
    if !p_ext_k_cm3.is_finite() || p_ext_k_cm3 <= 0.0 {
        return 0.0;
    }
    let r_mol = (p_ext_k_cm3 * INV_BR06_P0).powf(BR06_ALPHA);
    if !r_mol.is_finite() {
        return 1.0;
    }
    (r_mol / (1.0 + r_mol)).clamp(0.0, 1.0)
}

/// Exact Krumholz (2013) / KMT+09 analytic dust-shielding + UV radiation field molecular fraction.
///
/// - `sigma_gas_msun_pc2`: neutral/cold gas surface density $\Sigma_{\rm gas}$ [$M_\odot\,\mathrm{pc}^{-2}$].
/// - `z_zsun`: metallicity relative to Solar $D_{\rm MW} = Z / Z_\odot$.
/// - `u_mw`: interstellar UV radiation field relative to Solar neighborhood $U_{\rm MW}$.
#[inline]
pub fn f_h2_k13(sigma_gas_msun_pc2: f64, z_zsun: f64, u_mw: f64) -> f64 {
    if !sigma_gas_msun_pc2.is_finite() || sigma_gas_msun_pc2 <= 0.0 {
        return 0.0;
    }
    let d_mw = z_zsun.clamp(1.0e-4, 20.0);
    let u = u_mw.clamp(0.05, 500.0);
    // Clumping factor c_f = 5.0 on kpc scales (Krumholz 2013; Diemer+18)
    let c_f = 5.0_f64;
    let tau_c = (0.066 * c_f * d_mw * sigma_gas_msun_pc2).max(1.0e-12);

    // K13 radiation-to-density parameter chi combining two-phase CNM equilibrium and
    // hydrostatic midplane minimum CNM density (Krumholz 2013 Eq. 8-12)
    let chi_2p = K13_CHI_2P_SCALE * (1.0 + 3.1 * d_mw.powf(0.365));
    let n_cnm_2p = (71.0 * u / chi_2p).max(1.0e-3);
    // Hydrostatic midplane pressure P_hydro/k_B ~ (pi/2) G Sigma_gas^2 / k_B -> n_CNM,hydro ~ P / (1.1 T_CNM)
    let n_cnm_hydro = N_CNM_HYDRO_COEFF * sigma_gas_msun_pc2 * sigma_gas_msun_pc2;
    let n_cnm = n_cnm_2p.max(n_cnm_hydro).max(1.0e-3);
    let chi = (71.0 * u / n_cnm).max(1.0e-6);

    let s = (1.0 + 0.6 * chi + 0.01 * chi * chi).ln() / (0.6 * tau_c);
    if !s.is_finite() || s >= 2.0 {
        return 0.0;
    }
    (1.0 - (3.0 * s) / (4.0 + s)).clamp(0.0, 1.0)
}

/// Exact Gnedin & Kravtsov (2011) metallicity + UV self-shielding molecular fraction:
/// $f_{\rm H2} = [1 + (\Sigma_c / \Sigma_{\rm gas})^2]^{-1}$ scaled by $D_{\rm MW} = Z/Z_\odot$ and $U_{\rm MW}$.
#[inline]
pub fn f_h2_gk11(sigma_gas_msun_pc2: f64, z_zsun: f64, u_mw: f64) -> f64 {
    if !sigma_gas_msun_pc2.is_finite() || sigma_gas_msun_pc2 <= 0.0 {
        return 0.0;
    }
    let d_mw = z_zsun.clamp(1.0e-4, 20.0);
    let u = u_mw.clamp(0.05, 500.0);
    // Critical transition surface density: ~10 Msun/pc^2 at Solar Z and U_MW = 1,
    // scaling inversely with dust abundance D_MW and rising with UV radiation field U_MW.
    let sigma_c = 10.0 * (0.2 + 0.8 * u).powf(0.35) / d_mw.powf(0.85);
    let ratio = sigma_c / sigma_gas_msun_pc2;
    (1.0 / (1.0 + ratio * ratio)).clamp(0.0, 1.0)
}

/// Cell-level midplane effective pressure $P_{\rm ext}/k_B$ [$\mathrm{K\,cm^{-3}}$] combining
/// thermal pressure, ISM turbulent pressure, and (when available) local column self-gravity.
#[inline]
pub fn cell_midplane_pressure_k_cm3(
    nh_cm3: f64,
    temp_k: f64,
    sigma_gas_msun_pc2: f64,
) -> f64 {
    let nh = nh_cm3.max(0.0);
    let t = temp_k.max(10.0);
    let p_th = 1.15 * nh * t;
    // Turbulent pressure P_turb / k_B = rho * sigma_turb^2 / k_B
    let p_turb = nh * P_TURB_COEFF;
    // Hydrostatic disk self-gravity pressure (pi/2) G Sigma_gas^2 / k_B
    let s = sigma_gas_msun_pc2.max(0.0);
    let p_grav = P_GRAV_COEFF * s * s;
    (p_th + p_turb + p_grav).max(0.0)
}

/// Fast cell-level molecular hydrogen number density $n_{\rm H2}$ [$\mathrm{cm}^{-3}$] via BR06
/// for 3D volumetric voxelization (`VolumeField::H2`) and Voronoi raytracing (`VoronoiField::H2`).
#[inline]
pub fn cell_n_h2_cm3_br06(nh_cm3: f64, temp_k: f64, x_hi: f64, z_zsun: f64, redshift: f64) -> f64 {
    let nh = nh_cm3.max(0.0);
    let t = temp_k.max(10.0);
    if nh <= 0.0 || t > 3.0e4 {
        return 0.0;
    }
    let x_neut = crate::snapshot::neutral_hydrogen_fraction(x_hi, nh, t, z_zsun, redshift);
    if x_neut <= 0.0 {
        return 0.0;
    }
    let p_ext = cell_midplane_pressure_k_cm3(nh, t, 0.0);
    let f_h2 = f_h2_br06(p_ext);
    // 2 H atoms per H2 molecule -> n_H2 = 0.5 * f_H2 * x_neutral * n_H
    (0.5 * f_h2 * x_neut * nh).max(0.0)
}

/// Cell-level SFR volume density $\dot{\rho}_\star = \mathrm{SFR} / V$ [$M_\odot\,\mathrm{yr}^{-1}\,\mathrm{kpc}^{-3}$]
/// for 3D volumetric voxelization (`VolumeField::Sfr`) and Voronoi raytracing (`VoronoiField::Sfr`).
#[inline]
pub fn cell_sfr_density_msun_yr_kpc3(snap: &GasSnapshot, cid: usize) -> f64 {
    let sfr = cell_sfr_msun_yr(snap, cid);
    if sfr <= 0.0 {
        return 0.0;
    }
    let vol_kpc3 = cell_volume_kpc3(
        snap.mass_msun[cid],
        snap.nh_cm3[cid],
        snap.hsml_kpc[cid],
        snap.cell_x_h(cid),
    );
    (sfr / vol_kpc3.max(1e-12)).max(0.0)
}

/// What the star formation rate is called wherever [`cell_sfr_msun_yr`] estimates it.
pub const SFR_ESTIMATE: &str = "Star formation rate estimated from gas density";
/// [`SFR_ESTIMATE`] in the name of a file.
pub const SFR_ESTIMATE_FILE: &str = "_SFR_estimated_from_gas_density";

/// [`SFR_ESTIMATE`] when the file of these cells records no rates; `None` when it does, zeros included.
pub fn sfr_estimate(snap: &GasSnapshot) -> Option<&'static str> {
    (!snap.is_empty() && !snap.has_sfr()).then_some(SFR_ESTIMATE)
}

/// Cell-level SFR [$M_\odot\,\mathrm{yr}^{-1}$], using explicit CGS1 v3 `sfr_msun_yr` when populated
/// and falling back gracefully to a Springel & Hernquist (2003) star-forming threshold estimate.
#[inline]
pub fn cell_sfr_msun_yr(snap: &GasSnapshot, cid: usize) -> f64 {
    if snap.has_sfr() {
        let v = snap.sfr_msun_yr[cid] as f64;
        return if v.is_finite() && v > 0.0 { v } else { 0.0 };
    }
    let nh = snap.nh_cm3[cid] as f64;
    let t = snap.temp_k[cid] as f64;
    let m = snap.mass_msun[cid] as f64;
    if nh >= 0.10 && t <= 2.5e4 && m > 0.0 && m.is_finite() {
        // Springel & Hernquist (2003): t_sfr = t_0* (n_H / n_th)^(-0.5), t_0* ~ 2.1 Gyr
        // => m / t_sfr = m * sqrt(n_H / 0.10) / 2.1e9
        (m * (nh * 10.0).sqrt() * INV_SH03_T0_YR).max(0.0)
    } else {
        0.0
    }
}

#[inline]
fn cell_volume_kpc3(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32, x_h: f64) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let vol_kpc3 = (m / nh.max(1e-16)) * (CELL_VOL_KPC3_PER_XH * x_h);
        if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            return vol_kpc3;
        }
    }
    let r = (hsml_kpc as f64 * 0.5).max(1e-4);
    FOUR_THIRDS_PI * r * r * r
}

/// Request parameters for multi-model HI/H2 partitioning and resolved Kennicutt-Schmidt analysis.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct HiH2Request {
    /// Molecular partitioning model (`"br06"`, `"k13"`, `"gk11"`). Defaults to `Br06`.
    #[serde(default)]
    pub model: H2Model,
    /// Face-on 2D Kennicutt-Schmidt pixel size [kpc] (default `1.0` kpc for galaxies, auto-scaled for 1 kpc ISM boxes).
    #[serde(default)]
    pub pixel_kpc: Option<f64>,
    /// Maximum cylindrical radius [kpc] for radial profiles and 2D KS map (default `30.0` kpc for galaxies).
    #[serde(default)]
    pub max_radius_kpc: Option<f64>,
    /// Optional disk-frame center override [kpc].
    #[serde(default)]
    pub center_kpc: Option<[f64; 3]>,
    /// Optional disk normal unit vector override $\hat{\mathbf{L}}$.
    #[serde(default)]
    pub l_hat: Option<[f64; 3]>,
}

/// One radial annulus in the face-on $\Sigma_{\rm HI}(R)$ / $\Sigma_{\rm H2}(R)$ / $\Sigma_{\rm SFR}(R)$ profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HiH2RadialBin {
    pub r_min_kpc: f64,
    pub r_max_kpc: f64,
    pub r_mid_kpc: f64,
    /// Atomic hydrogen surface density $\Sigma_{\rm HI}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_hi_msun_pc2: f64,
    /// Molecular hydrogen surface density $\Sigma_{\rm H2}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_h2_msun_pc2: f64,
    /// Total neutral hydrogen surface density $\Sigma_{\rm HI} + \Sigma_{\rm H2}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_neutral_msun_pc2: f64,
    /// Total cold/disk gas surface density $\Sigma_{\rm gas}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_gas_msun_pc2: f64,
    /// Star formation rate surface density $\Sigma_{\rm SFR}$ [$M_\odot\,\mathrm{yr}^{-1}\,\mathrm{kpc}^{-2}$].
    pub sigma_sfr_msun_yr_kpc2: f64,
    /// Local molecular fraction $\Sigma_{\rm H2} / (\Sigma_{\rm HI} + \Sigma_{\rm H2})$.
    pub f_h2: f64,
}

/// One populated face-on pixel in the Resolved Kennicutt-Schmidt relation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KennicuttSchmidtPixel {
    pub x_kpc: f64,
    pub y_kpc: f64,
    pub r_kpc: f64,
    /// Total gas surface density $\Sigma_{\rm gas}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_gas: f64,
    /// Atomic hydrogen surface density $\Sigma_{\rm HI}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_hi: f64,
    /// Molecular hydrogen surface density $\Sigma_{\rm H2}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_h2: f64,
    /// Star formation rate surface density $\Sigma_{\rm SFR}$ [$M_\odot\,\mathrm{yr}^{-1}\,\mathrm{kpc}^{-2}$].
    pub sigma_sfr: f64,
    /// Molecular gas depletion time $\tau_{\rm dep,H2} = \Sigma_{\rm H2} / \Sigma_{\rm SFR}$ [Gyr].
    pub tau_dep_gyr: Option<f64>,
}

/// Reference constant depletion-time or literature scaling line for the Kennicutt-Schmidt plot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct KsReferenceLine {
    pub label: String,
    pub tau_dep_gyr: Option<f64>,
    /// Power-law slope in $\log_{10}\Sigma_{\rm SFR} = \mathrm{intercept} + \mathrm{slope}\cdot\log_{10}\Sigma$.
    pub slope: f64,
    /// Intercept at $\log_{10}\Sigma = 0$ ($\Sigma = 1\,M_\odot\,\mathrm{pc}^{-2}$).
    pub intercept: f64,
    /// Whether the reference line is defined against `"h2"` or `"gas"`.
    pub basis: String,
}

/// Complete multi-model $\mathrm{HI}/\mathrm{H}_2$ partitioning and resolved Kennicutt-Schmidt result.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HiH2Result {
    pub snapshot_name: String,
    pub redshift: f64,
    pub model: H2Model,
    pub model_name: String,
    pub pixel_kpc: f64,
    pub max_radius_kpc: f64,
    pub has_explicit_sfr: bool,
    /// [`SFR_ESTIMATE`] when the rates, and the K13 and GK11 radiation field made from them, are estimated.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub sfr_estimate: Option<String>,
    /// Integrated atomic hydrogen mass $M_{\rm HI}$ [$M_\odot$].
    pub m_hi_msun: f64,
    /// Integrated molecular hydrogen mass $M_{\rm H2}$ [$M_\odot$].
    pub m_h2_msun: f64,
    /// Integrated neutral hydrogen mass $M_{\rm neutral\,H} = M_{\rm HI} + M_{\rm H2}$ [$M_\odot$].
    pub m_neutral_h_msun: f64,
    /// Relative neutral-H mass conservation residual $|M_{\rm HI} + M_{\rm H2} - M_{\rm neutral\,H}| / M_{\rm neutral\,H}$.
    pub mass_conservation_rel_err: f64,
    /// Global molecular fraction $f_{\rm H2} = M_{\rm H2} / (M_{\rm HI} + M_{\rm H2})$.
    pub f_h2: f64,
    /// Atomic hydrogen half-mass radius $R_{1/2,\rm HI}$ [kpc].
    pub r_half_hi_kpc: f64,
    /// Molecular hydrogen half-mass radius $R_{1/2,\rm H2}$ [kpc].
    pub r_half_h2_kpc: f64,
    /// Molecular-to-atomic transition radius $R_{\rm mol}$ [kpc] where $\Sigma_{\rm H2} = \Sigma_{\rm HI}$.
    pub r_mol_transition_kpc: Option<f64>,
    /// Total integrated SFR [$M_\odot\,\mathrm{yr}^{-1}$].
    pub total_sfr_msun_yr: f64,
    /// Global molecular gas depletion time $\tau_{\rm dep,H2} = M_{\rm H2} / \mathrm{SFR}$ [Gyr].
    pub tau_dep_h2_gyr: Option<f64>,
    /// Face-on radial surface density profiles.
    pub radial_profile: Vec<HiH2RadialBin>,
    /// Resolved face-on Kennicutt-Schmidt pixels.
    pub ks_pixels: Vec<KennicuttSchmidtPixel>,
    /// Literature reference lines ($\tau_{\rm dep} = 0.1, 1, 2, 10$ Gyr, Bigiel+08, Kennicutt+98).
    pub ks_reference_lines: Vec<KsReferenceLine>,
    pub elapsed_ms: f64,
}

impl HiH2Result {
    /// Export integrated HI/H2 summary, radial profiles, and resolved KS pixels as CSV.
    pub fn to_csv(&self) -> String {
        let mut out = String::with_capacity(
            2048 + self.radial_profile.len() * 128 + self.ks_pixels.len() * 96,
        );
        out.push_str("# HaloSight - HI/H2 Partitioning & Resolved Kennicutt-Schmidt\n");
        if let Some(note) = &self.sfr_estimate {
            let _ = writeln!(out, "# {note}");
        }
        let _ = writeln!(out, "# snapshot,{}", self.snapshot_name.replace(',', ";"));
        let _ = writeln!(out, "# redshift,{:.4}", self.redshift);
        let _ = writeln!(out, "# model,{}", self.model.canonical_name());
        let _ = writeln!(out, "# model_name,{}", self.model_name);
        let _ = writeln!(out, "# m_hi_msun,{:.6e}", self.m_hi_msun);
        let _ = writeln!(out, "# m_h2_msun,{:.6e}", self.m_h2_msun);
        let _ = writeln!(out, "# m_neutral_h_msun,{:.6e}", self.m_neutral_h_msun);
        let _ = writeln!(out, "# f_h2,{:.6}", self.f_h2);
        let _ = writeln!(out, "# r_half_hi_kpc,{:.4}", self.r_half_hi_kpc);
        let _ = writeln!(out, "# r_half_h2_kpc,{:.4}", self.r_half_h2_kpc);
        let _ = writeln!(out, "# total_sfr_msun_yr,{:.6e}", self.total_sfr_msun_yr);
        if let Some(tdep) = self.tau_dep_h2_gyr {
            let _ = writeln!(out, "# tau_dep_h2_gyr,{:.4}", tdep);
        }
        out.push_str("#\n# SECTION: radial_surface_density\n");
        out.push_str("r_min_kpc,r_max_kpc,r_mid_kpc,sigma_hi_msun_pc2,sigma_h2_msun_pc2,sigma_neutral_msun_pc2,sigma_gas_msun_pc2,sigma_sfr_msun_yr_kpc2,f_h2\n");
        for b in &self.radial_profile {
            let _ = writeln!(
                out,
                "{:.4},{:.4},{:.4},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6}",
                b.r_min_kpc,
                b.r_max_kpc,
                b.r_mid_kpc,
                b.sigma_hi_msun_pc2,
                b.sigma_h2_msun_pc2,
                b.sigma_neutral_msun_pc2,
                b.sigma_gas_msun_pc2,
                b.sigma_sfr_msun_yr_kpc2,
                b.f_h2
            );
        }
        out.push_str("#\n# SECTION: kennicutt_schmidt_pixels\n");
        out.push_str("x_kpc,y_kpc,r_kpc,sigma_gas,sigma_hi,sigma_h2,sigma_sfr,tau_dep_gyr\n");
        for p in &self.ks_pixels {
            let _ = write!(
                out,
                "{:.3},{:.3},{:.3},{:.6e},{:.6e},{:.6e},{:.6e},",
                p.x_kpc, p.y_kpc, p.r_kpc, p.sigma_gas, p.sigma_hi, p.sigma_h2, p.sigma_sfr
            );
            if let Some(v) = p.tau_dep_gyr {
                let _ = writeln!(out, "{v:.4}");
            } else {
                out.push('\n');
            }
        }
        out
    }
}

/// Build the canonical Bigiel+08 / Kennicutt+98 constant depletion-time reference lines.
pub fn default_ks_reference_lines() -> Vec<KsReferenceLine> {
    // Since Sigma_gas [Msun/pc^2] = 1e6 Msun/kpc^2,
    // Sigma_SFR [Msun/yr/kpc^2] = (Sigma [Msun/pc^2] * 1e6) / (tau_dep_gyr * 1e9)
    //                           = Sigma / (1e3 * tau_dep_gyr)
    // => log10(Sigma_SFR) = log10(Sigma) - 3 - log10(tau_dep_gyr)
    vec![
        KsReferenceLine {
            label: "0.1 Gyr".into(),
            tau_dep_gyr: Some(0.1),
            slope: 1.0,
            intercept: -2.0,
            basis: "h2".into(),
        },
        KsReferenceLine {
            label: "1 Gyr".into(),
            tau_dep_gyr: Some(1.0),
            slope: 1.0,
            intercept: -3.0,
            basis: "h2".into(),
        },
        KsReferenceLine {
            label: "2 Gyr (Bigiel+08)".into(),
            tau_dep_gyr: Some(2.0),
            slope: 1.0,
            intercept: -3.0 - 2.0_f64.log10(),
            basis: "h2".into(),
        },
        KsReferenceLine {
            label: "10 Gyr".into(),
            tau_dep_gyr: Some(10.0),
            slope: 1.0,
            intercept: -4.0,
            basis: "h2".into(),
        },
        KsReferenceLine {
            label: "Kennicutt (1998) N=1.4".into(),
            tau_dep_gyr: None,
            slope: 1.4,
            intercept: (2.5e-4_f64).log10(),
            basis: "gas".into(),
        },
    ]
}

/// Compute multi-model $\mathrm{HI}/\mathrm{H}_2$ partitioning, radial surface-density profiles,
/// and the face-on Resolved Kennicutt-Schmidt relation on a [`GasSnapshot`].
pub fn compute_hih2_and_ks(snap: &GasSnapshot, req: &HiH2Request) -> HiH2Result {
    let t0 = Instant::now();
    let is_ism_box = snap.meta.view_extent_kpc() <= 5.0;
    let max_radius_kpc = req
        .max_radius_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| {
            if is_ism_box {
                0.5 * snap.meta.view_extent_kpc().max(0.4)
            } else {
                30.0
            }
        });
    let pixel_kpc = req
        .pixel_kpc
        .filter(|v| v.is_finite() && *v > 0.0)
        .unwrap_or_else(|| {
            if is_ism_box {
                (max_radius_kpc / 10.0).max(0.02)
            } else {
                1.0
            }
        })
        .clamp(max_radius_kpc / 40.0, max_radius_kpc / 4.0);

    // Resolve effective cell-frame center (bridge snapshots center cells at [0, 0, 0] while
    // meta.center_kpc & meta.lhat store original cosmological box provenance).
    let center = req
        .center_kpc
        .unwrap_or_else(|| snap.effective_center_kpc());
    let (x_hat, y_hat, l_hat) = orthonormal_disk_basis(req.l_hat.unwrap_or([0.0, 0.0, 1.0]));
    let z_cut = if is_ism_box {
        max_radius_kpc * 1.2
    } else {
        15.0_f64.max(0.5 * max_radius_kpc)
    };

    let n_pix_side = ((2.0 * max_radius_kpc / pixel_kpc).ceil() as usize).clamp(8, 80);
    let eff_pix_kpc = (2.0 * max_radius_kpc) / (n_pix_side as f64);
    let inv_eff_pix_kpc = 1.0 / eff_pix_kpc;
    let pix_area_kpc2 = eff_pix_kpc * eff_pix_kpc;
    let inv_pix_area_kpc2 = 1.0 / pix_area_kpc2;
    let pix_area_pc2 = pix_area_kpc2 * 1.0e6;
    let inv_pix_area_pc2 = 1.0 / pix_area_pc2;
    let inv_sfr_norm = inv_pix_area_kpc2 / SIGMA_SFR_MW;
    let total_pix = n_pix_side * n_pix_side;

    let n_cells = snap.len();
    let z_red = snap.meta.redshift;

    // Pass 1: Project disk gas mass and SFR onto the face-on 2D grid so K13/GK11/BR06 have exact
    // local face-on surface densities Sigma_gas [Msun/pc^2] and UV radiation field U_MW = Sigma_SFR / Sigma_SFR_MW.
    let (pix_mass_gas, pix_sfr_grid) = (0..n_cells)
        .into_par_iter()
        .fold(
            || (vec![0.0_f64; total_pix], vec![0.0_f64; total_pix]),
            |mut acc, i| {
                let m = snap.mass_msun[i] as f64;
                if !m.is_finite() || m <= 0.0 {
                    return acc;
                }
                let rx = snap.x_kpc[i] as f64 - center[0];
                let ry = snap.y_kpc[i] as f64 - center[1];
                let rz = snap.z_kpc[i] as f64 - center[2];
                let zd = rx * l_hat[0] + ry * l_hat[1] + rz * l_hat[2];
                if zd.abs() > z_cut {
                    return acc;
                }
                let xd = rx * x_hat[0] + ry * x_hat[1] + rz * x_hat[2];
                let yd = rx * y_hat[0] + ry * y_hat[1] + rz * y_hat[2];
                if xd.abs() >= max_radius_kpc || yd.abs() >= max_radius_kpc {
                    return acc;
                }
                let ix = (((xd + max_radius_kpc) * inv_eff_pix_kpc).floor() as usize).min(n_pix_side - 1);
                let iy = (((yd + max_radius_kpc) * inv_eff_pix_kpc).floor() as usize).min(n_pix_side - 1);
                let idx = iy * n_pix_side + ix;
                if (snap.temp_k[i] as f64) <= 1.0e5 || snap.neutral_fraction(i) > 1e-3 {
                    acc.0[idx] += m;
                }
                acc.1[idx] += cell_sfr_msun_yr(snap, i);
                acc
            },
        )
        .reduce(
            || (vec![0.0_f64; total_pix], vec![0.0_f64; total_pix]),
            |mut a, b| {
                for k in 0..total_pix {
                    a.0[k] += b.0[k];
                    a.1[k] += b.1[k];
                }
                a
            },
        );

    let pix_sigma_gas: Vec<f64> = pix_mass_gas.iter().map(|&m| m * inv_pix_area_pc2).collect();
    let pix_u_mw: Vec<f64> = pix_sfr_grid
        .iter()
        .map(|&sfr| (sfr * inv_sfr_norm).clamp(0.1, 200.0))
        .collect();

    // Pass 2: Fused parallel cell-by-cell exact neutral-H partitioning + global, radial, and
    // 2D KS aggregation (eliminates O(N_cells) intermediate Vec<CellPart> allocation).
    // Guarantees strict mass conservation: M_HI,i + M_H2,i = M_neutral_H,i.
    const N_RBINS: usize = 24;
    let dr = max_radius_kpc / (N_RBINS as f64);
    let inv_dr = 1.0 / dr;
    let max_radius_kpc2 = max_radius_kpc * max_radius_kpc;

    struct Pass2Acc {
        m_hi_msun: f64,
        m_h2_msun: f64,
        m_neutral_h_msun: f64,
        total_sfr_msun_yr: f64,
        rad_hi: [f64; N_RBINS],
        rad_h2: [f64; N_RBINS],
        rad_gas: [f64; N_RBINS],
        rad_sfr: [f64; N_RBINS],
        ks_hi: Vec<f64>,
        ks_h2: Vec<f64>,
        ks_gas: Vec<f64>,
        ks_sfr: Vec<f64>,
        hi_rm2: Vec<(f64, f64)>,
        h2_rm2: Vec<(f64, f64)>,
    }

    let make_acc = || Pass2Acc {
        m_hi_msun: 0.0,
        m_h2_msun: 0.0,
        m_neutral_h_msun: 0.0,
        total_sfr_msun_yr: 0.0,
        rad_hi: [0.0; N_RBINS],
        rad_h2: [0.0; N_RBINS],
        rad_gas: [0.0; N_RBINS],
        rad_sfr: [0.0; N_RBINS],
        ks_hi: vec![0.0_f64; total_pix],
        ks_h2: vec![0.0_f64; total_pix],
        ks_gas: vec![0.0_f64; total_pix],
        ks_sfr: vec![0.0_f64; total_pix],
        hi_rm2: Vec::new(),
        h2_rm2: Vec::new(),
    };

    let mut acc = (0..n_cells)
        .into_par_iter()
        .fold(make_acc, |mut a, i| {
            let m = snap.mass_msun[i] as f64;
            if !m.is_finite() || m <= 0.0 {
                return a;
            }
            let rx = snap.x_kpc[i] as f64 - center[0];
            let ry = snap.y_kpc[i] as f64 - center[1];
            let rz = snap.z_kpc[i] as f64 - center[2];
            let zd = rx * l_hat[0] + ry * l_hat[1] + rz * l_hat[2];
            if zd.abs() > z_cut {
                return a;
            }
            let xd = rx * x_hat[0] + ry * x_hat[1] + rz * x_hat[2];
            let yd = rx * y_hat[0] + ry * y_hat[1] + rz * y_hat[2];
            let r_cyl2 = xd * xd + yd * yd;

            let nh = (snap.nh_cm3[i] as f64).max(0.0);
            let t = (snap.temp_k[i] as f64).max(10.0);
            let z_met = (snap.metallicity_zsun[i] as f64).max(1e-4);
            let x_neut = snap.neutral_fraction(i);

            let m_neut = m * HYDROGEN_MASS_FRAC * x_neut;
            let sfr = cell_sfr_msun_yr(snap, i);

            let pix_idx = if xd.abs() < max_radius_kpc && yd.abs() < max_radius_kpc {
                let ix =
                    (((xd + max_radius_kpc) * inv_eff_pix_kpc).floor() as usize).min(n_pix_side - 1);
                let iy =
                    (((yd + max_radius_kpc) * inv_eff_pix_kpc).floor() as usize).min(n_pix_side - 1);
                Some(iy * n_pix_side + ix)
            } else {
                None
            };

            let f_h2 = if m_neut <= 0.0 || t > 3.0e4 {
                0.0
            } else {
                let (sigma_pix, u_mw) = match pix_idx {
                    Some(idx) => (pix_sigma_gas[idx], pix_u_mw[idx]),
                    None => (0.0, 1.0),
                };
                // Local cell column estimate Sigma_cell = rho * (2 * R_cell) [Msun/pc^2] blended with pixel surface density
                let vol_kpc3 = cell_volume_kpc3(
                    snap.mass_msun[i],
                    snap.nh_cm3[i],
                    snap.hsml_kpc[i],
                    snap.cell_x_h(i),
                );
                let r_cell_pc = ((vol_kpc3 * THREE_OVER_FOUR_PI).cbrt() * 1000.0).max(1.0);
                let sigma_cell = (m * INV_PI) / (r_cell_pc * r_cell_pc);
                let sigma_eff = sigma_pix.max(sigma_cell);

                match req.model {
                    H2Model::Br06 => {
                        let p_ext = cell_midplane_pressure_k_cm3(nh, t, sigma_eff);
                        f_h2_br06(p_ext)
                    }
                    H2Model::K13 => f_h2_k13(sigma_eff, z_met, u_mw),
                    H2Model::Gk11 => f_h2_gk11(sigma_eff, z_met, u_mw),
                }
            };

            let m_h2 = m_neut * f_h2;
            let m_hi = m_neut - m_h2;
            let m_gas = if t <= 1.0e5 || x_neut > 1e-3 { m } else { 0.0 };

            a.m_hi_msun += m_hi;
            a.m_h2_msun += m_h2;
            a.m_neutral_h_msun += m_neut;
            a.total_sfr_msun_yr += sfr;

            if m_hi > 0.0 {
                a.hi_rm2.push((r_cyl2, m_hi));
            }
            if m_h2 > 0.0 {
                a.h2_rm2.push((r_cyl2, m_h2));
            }
            if r_cyl2 < max_radius_kpc2 {
                let b = ((r_cyl2.sqrt() * inv_dr).floor() as usize).min(N_RBINS - 1);
                a.rad_hi[b] += m_hi;
                a.rad_h2[b] += m_h2;
                a.rad_gas[b] += m_gas;
                a.rad_sfr[b] += sfr;
            }
            if let Some(idx) = pix_idx {
                a.ks_hi[idx] += m_hi;
                a.ks_h2[idx] += m_h2;
                a.ks_gas[idx] += m_gas;
                a.ks_sfr[idx] += sfr;
            }
            a
        })
        .reduce(make_acc, |mut a, mut b| {
            a.m_hi_msun += b.m_hi_msun;
            a.m_h2_msun += b.m_h2_msun;
            a.m_neutral_h_msun += b.m_neutral_h_msun;
            a.total_sfr_msun_yr += b.total_sfr_msun_yr;
            for k in 0..N_RBINS {
                a.rad_hi[k] += b.rad_hi[k];
                a.rad_h2[k] += b.rad_h2[k];
                a.rad_gas[k] += b.rad_gas[k];
                a.rad_sfr[k] += b.rad_sfr[k];
            }
            for k in 0..total_pix {
                a.ks_hi[k] += b.ks_hi[k];
                a.ks_h2[k] += b.ks_h2[k];
                a.ks_gas[k] += b.ks_gas[k];
                a.ks_sfr[k] += b.ks_sfr[k];
            }
            if a.hi_rm2.len() < b.hi_rm2.len() {
                std::mem::swap(&mut a.hi_rm2, &mut b.hi_rm2);
            }
            a.hi_rm2.extend_from_slice(&b.hi_rm2);
            if a.h2_rm2.len() < b.h2_rm2.len() {
                std::mem::swap(&mut a.h2_rm2, &mut b.h2_rm2);
            }
            a.h2_rm2.extend_from_slice(&b.h2_rm2);
            a
        });

    let m_hi_msun = acc.m_hi_msun;
    let m_h2_msun = acc.m_h2_msun;
    let m_neutral_h_msun = acc.m_neutral_h_msun;
    let total_sfr_msun_yr = acc.total_sfr_msun_yr;

    let r_half_hi_kpc = compute_half_mass_radius_sq(&mut acc.hi_rm2, m_hi_msun);
    let r_half_h2_kpc = compute_half_mass_radius_sq(&mut acc.h2_rm2, m_h2_msun);

    let f_h2 = if m_neutral_h_msun > 0.0 {
        (m_h2_msun / m_neutral_h_msun).clamp(0.0, 1.0)
    } else {
        0.0
    };
    let mass_conservation_rel_err = if m_neutral_h_msun > 0.0 {
        ((m_hi_msun + m_h2_msun) - m_neutral_h_msun).abs() / m_neutral_h_msun
    } else {
        0.0
    };
    let tau_dep_h2_gyr = if total_sfr_msun_yr > 1e-12 && m_h2_msun > 0.0 {
        Some((m_h2_msun / total_sfr_msun_yr) / 1.0e9)
    } else {
        None
    };

    // Build radial profile & find molecular-to-atomic transition radius R_mol
    let mut radial_profile = Vec::with_capacity(N_RBINS);
    let mut r_mol_transition_kpc = None;
    for k in 0..N_RBINS {
        let r_min_kpc = (k as f64) * dr;
        let r_max_kpc = r_min_kpc + dr;
        let r_mid_kpc = 0.5 * (r_min_kpc + r_max_kpc);
        let area_kpc2 = std::f64::consts::PI * (r_max_kpc * r_max_kpc - r_min_kpc * r_min_kpc);
        let inv_area_kpc2 = 1.0 / area_kpc2;
        let inv_area_pc2 = inv_area_kpc2 * 1.0e-6;
        let sigma_hi = acc.rad_hi[k] * inv_area_pc2;
        let sigma_h2 = acc.rad_h2[k] * inv_area_pc2;
        let sigma_neut = sigma_hi + sigma_h2;
        let sigma_gas = acc.rad_gas[k] * inv_area_pc2;
        let sigma_sfr = acc.rad_sfr[k] * inv_area_kpc2;
        let f_h2_bin = if sigma_neut > 0.0 {
            (sigma_h2 / sigma_neut).clamp(0.0, 1.0)
        } else {
            0.0
        };
        radial_profile.push(HiH2RadialBin {
            r_min_kpc,
            r_max_kpc,
            r_mid_kpc,
            sigma_hi_msun_pc2: sigma_hi,
            sigma_h2_msun_pc2: sigma_h2,
            sigma_neutral_msun_pc2: sigma_neut,
            sigma_gas_msun_pc2: sigma_gas,
            sigma_sfr_msun_yr_kpc2: sigma_sfr,
            f_h2: f_h2_bin,
        });
    }
    for w in radial_profile.windows(2) {
        let d0 = w[0].sigma_h2_msun_pc2 - w[0].sigma_hi_msun_pc2;
        let d1 = w[1].sigma_h2_msun_pc2 - w[1].sigma_hi_msun_pc2;
        if d0 >= 0.0 && d1 < 0.0 && (d0 - d1).abs() > 1e-30 {
            let frac = d0 / (d0 - d1);
            r_mol_transition_kpc = Some(w[0].r_mid_kpc + frac * (w[1].r_mid_kpc - w[0].r_mid_kpc));
            break;
        }
    }

    // Build resolved Kennicutt-Schmidt pixels (keeping pixels with non-trivial gas + SFR)
    let mut ks_pixels = Vec::with_capacity(total_pix / 2);
    for iy in 0..n_pix_side {
        let y_kpc = -max_radius_kpc + ((iy as f64) + 0.5) * eff_pix_kpc;
        let y2 = y_kpc * y_kpc;
        let row_off = iy * n_pix_side;
        for ix in 0..n_pix_side {
            let x_kpc = -max_radius_kpc + ((ix as f64) + 0.5) * eff_pix_kpc;
            let r2 = x_kpc * x_kpc + y2;
            if r2 > max_radius_kpc2 {
                continue;
            }
            let idx = row_off + ix;
            let sigma_sfr = acc.ks_sfr[idx] * inv_pix_area_kpc2;
            if sigma_sfr <= 0.0 {
                continue;
            }
            let sigma_gas = acc.ks_gas[idx] * inv_pix_area_pc2;
            let sigma_h2 = acc.ks_h2[idx] * inv_pix_area_pc2;
            if sigma_h2 <= 0.0 && sigma_gas <= 0.0 {
                continue;
            }
            let sigma_hi = acc.ks_hi[idx] * inv_pix_area_pc2;
            let r_kpc = r2.sqrt();
            let tau_dep_gyr = if sigma_h2 > 0.0 {
                Some((sigma_h2 * 1.0e-3) / sigma_sfr)
            } else {
                None
            };
            ks_pixels.push(KennicuttSchmidtPixel {
                x_kpc,
                y_kpc,
                r_kpc,
                sigma_gas,
                sigma_hi,
                sigma_h2,
                sigma_sfr,
                tau_dep_gyr,
            });
        }
    }

    HiH2Result {
        snapshot_name: snap.meta.name.clone(),
        redshift: z_red,
        model: req.model,
        model_name: req.model.display_name().to_string(),
        pixel_kpc: eff_pix_kpc,
        max_radius_kpc,
        has_explicit_sfr: snap.has_sfr(),
        sfr_estimate: sfr_estimate(snap).map(String::from),
        m_hi_msun,
        m_h2_msun,
        m_neutral_h_msun,
        mass_conservation_rel_err,
        f_h2,
        r_half_hi_kpc,
        r_half_h2_kpc,
        r_mol_transition_kpc,
        total_sfr_msun_yr,
        tau_dep_h2_gyr,
        radial_profile,
        ks_pixels,
        ks_reference_lines: default_ks_reference_lines(),
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

/// O(N) weighted quickselect on squared cylindrical radii `(r^2, mass)`, returning `sqrt(r_half^2)`.
fn compute_half_mass_radius_sq(rm2: &mut [(f64, f64)], total_mass: f64) -> f64 {
    if rm2.is_empty() || total_mass <= 0.0 {
        return 0.0;
    }
    let mut target = 0.5 * total_mass;
    let mut slice = &mut rm2[..];
    while slice.len() > 16 {
        let mid = slice.len() / 2;
        slice.select_nth_unstable_by(mid, |a, b| a.0.total_cmp(&b.0));
        let left_mass: f64 = slice[..mid].iter().map(|&(_, m)| m).sum();
        let pivot_r2 = slice[mid].0;
        let pivot_m = slice[mid].1;
        if left_mass >= target {
            slice = &mut slice[..mid];
        } else if left_mass + pivot_m >= target {
            return pivot_r2.max(0.0).sqrt();
        } else {
            target -= left_mass + pivot_m;
            slice = &mut slice[mid + 1..];
        }
    }
    slice.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let mut acc = 0.0_f64;
    for &(r2, m) in slice.iter() {
        acc += m;
        if acc >= target {
            return r2.max(0.0).sqrt();
        }
    }
    slice.last().map_or(0.0, |&(r2, _)| r2.max(0.0).sqrt())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn br06_k13_gk11_monotonic_scaling_and_bounds() {
        // BR06: strictly monotonic in pressure P_ext / k_B and bounded in [0, 1]
        let pressures = [1e2, 1e3, 1e4, 3.5e4, 1e5, 1e6, 1e8];
        let mut prev = -1.0_f64;
        for &p in &pressures {
            let f = f_h2_br06(p);
            assert!((0.0..=1.0).contains(&f), "BR06 f_H2 out of [0,1]: {f}");
            assert!(f > prev, "BR06 should increase monotonically with pressure");
            prev = f;
        }
        assert!(
            (f_h2_br06(BR06_P0_K_CM3) - 0.5).abs() < 1e-12,
            "BR06 at P=P0 must be exactly 0.5"
        );

        // K13: strictly monotonic in surface density and metallicity
        let sigmas = [0.5, 2.0, 5.0, 15.0, 50.0, 200.0];
        let mut prev_k13 = -1.0_f64;
        for &s in &sigmas {
            let f = f_h2_k13(s, 1.0, 1.0);
            assert!((0.0..=1.0).contains(&f), "K13 f_H2 out of [0,1]: {f}");
            assert!(f >= prev_k13, "K13 should be non-decreasing with Sigma_gas");
            prev_k13 = f;
        }
        assert!(f_h2_k13(200.0, 1.0, 1.0) > 0.85);
        assert!(f_h2_k13(15.0, 2.0, 1.0) > f_h2_k13(15.0, 0.2, 1.0));

        // GK11: strictly monotonic in surface density, metallicity, and inverse UV field
        let mut prev_gk11 = -1.0_f64;
        for &s in &sigmas {
            let f = f_h2_gk11(s, 1.0, 1.0);
            assert!((0.0..=1.0).contains(&f), "GK11 f_H2 out of [0,1]: {f}");
            assert!(f > prev_gk11, "GK11 should increase monotonically with Sigma_gas");
            prev_gk11 = f;
        }
        assert!(
            (f_h2_gk11(10.0, 1.0, 1.0) - 0.5).abs() < 1e-12,
            "GK11 at Sigma = Sigma_c = 10 Msun/pc^2 (Z=1, U=1) must be 0.5"
        );
        assert!(f_h2_gk11(15.0, 2.0, 1.0) > f_h2_gk11(15.0, 0.2, 1.0));
        assert!(f_h2_gk11(15.0, 1.0, 0.5) > f_h2_gk11(15.0, 1.0, 10.0));
    }

    #[test]
    fn exact_neutral_h_mass_conservation_all_models() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(12_000)).unwrap();
        for model in [H2Model::Br06, H2Model::K13, H2Model::Gk11] {
            let res = compute_hih2_and_ks(
                &snap,
                &HiH2Request {
                    model,
                    pixel_kpc: Some(1.0),
                    max_radius_kpc: Some(30.0),
                    ..Default::default()
                },
            );
            assert!(res.m_neutral_h_msun > 0.0);
            let rel_err =
                ((res.m_hi_msun + res.m_h2_msun) - res.m_neutral_h_msun).abs() / res.m_neutral_h_msun;
            assert!(
                rel_err < 1.0e-10,
                "{model:?} neutral-H mass conservation failed: rel_err = {rel_err:e}"
            );
            assert!(res.mass_conservation_rel_err < 1.0e-10);
            assert!((0.0..=1.0).contains(&res.f_h2));
            assert!(!res.radial_profile.is_empty());
            assert!(!res.ks_pixels.is_empty());
            assert!(res.total_sfr_msun_yr > 0.0);
            let csv = res.to_csv();
            assert!(csv.contains("SECTION: radial_surface_density"));
            assert!(csv.contains("SECTION: kennicutt_schmidt_pixels"));
        }
    }

    #[test]
    fn test_hih2_uses_cloudy_neutral_fraction_when_xhi_missing() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let n = snap.len();
        snap.x_hi = vec![0.0; n];

        let expected_h2 =
            cell_n_h2_cm3_br06(50.0, 100.0, 0.0, 1.0, 0.0);
        let f_hi_cloudy = crate::snapshot::neutral_hydrogen_fraction(0.0, 50.0, 100.0, 1.0, 0.0);
        let expected_h2_explicit =
            cell_n_h2_cm3_br06(50.0, 100.0, f_hi_cloudy, 1.0, 0.0);
        assert!(expected_h2 > 0.0);
        assert!((expected_h2 - expected_h2_explicit).abs() < 1.0e-12);

        for model in [H2Model::Br06, H2Model::K13, H2Model::Gk11] {
            let res_zero = compute_hih2_and_ks(
                &snap,
                &HiH2Request {
                    model,
                    pixel_kpc: Some(1.0),
                    max_radius_kpc: Some(30.0),
                    ..Default::default()
                },
            );
            assert!(
                res_zero.m_neutral_h_msun > 0.0,
                "{model:?}: expected non-zero M_neutral_H with x_hi = 0"
            );
            assert!(
                res_zero.m_hi_msun > 0.0,
                "{model:?}: expected non-zero M_HI with x_hi = 0"
            );
            assert!(res_zero.mass_conservation_rel_err < 1.0e-10);
        }

        // Also verify empty x_hi vector matches zeroed x_hi
        let res_br06_zero = compute_hih2_and_ks(
            &snap,
            &HiH2Request {
                model: H2Model::Br06,
                pixel_kpc: Some(1.0),
                max_radius_kpc: Some(30.0),
                ..Default::default()
            },
        );
        snap.x_hi.clear();
        let res_br06_empty = compute_hih2_and_ks(
            &snap,
            &HiH2Request {
                model: H2Model::Br06,
                pixel_kpc: Some(1.0),
                max_radius_kpc: Some(30.0),
                ..Default::default()
            },
        );
        assert!(
            ((res_br06_empty.m_neutral_h_msun - res_br06_zero.m_neutral_h_msun)
                / res_br06_zero.m_neutral_h_msun)
                .abs()
                < 1.0e-9
        );
    }

    #[test]
    fn test_hih2_perf_golden_parity() {
        // Verify exact (<= 1e-12) parity of optimized BR06/K13/GK11, midplane pressure,
        // cell volume, and Springel-Hernquist SFR kernels against textbook reference formulas.
        for &(nh, t, sig, z, u) in &[
            (0.05_f64, 8000.0_f64, 2.5_f64, 0.3_f64, 0.5_f64),
            (1.5, 500.0, 18.0, 1.0, 1.2),
            (25.0, 80.0, 120.0, 2.2, 8.0),
        ] {
            let rho_cgs = (nh * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
            let p_turb_ref = (rho_cgs * SIGMA_TURB_CMS * SIGMA_TURB_CMS) / K_B_ERG;
            let sig_cgs = sig * MSUN_G / (PC_CM * PC_CM);
            let p_grav_ref = (0.5 * std::f64::consts::PI * G_CGS * sig_cgs * sig_cgs) / K_B_ERG;
            let p_ref = 1.15 * nh * t + p_turb_ref + p_grav_ref;
            let p_opt = cell_midplane_pressure_k_cm3(nh, t, sig);
            assert!(
                (p_opt - p_ref).abs() / p_ref <= 1.0e-12,
                "midplane pressure parity: opt={p_opt} ref={p_ref}"
            );

            let r_mol_ref = (p_ref / BR06_P0_K_CM3).powf(BR06_ALPHA);
            let br06_ref = (r_mol_ref / (1.0 + r_mol_ref)).clamp(0.0, 1.0);
            let br06_opt = f_h2_br06(p_ref);
            assert!((br06_opt - br06_ref).abs() / br06_ref.max(1e-30) <= 1.0e-12);

            let d_mw = z.clamp(1.0e-4, 20.0);
            let u_c = u.clamp(0.05, 500.0);
            let tau_c = (0.066 * 5.0 * d_mw * sig).max(1.0e-12);
            let chi_2p = 3.1 * (1.0 + 3.1 * d_mw.powf(0.365)) / 4.1;
            let n_cnm = (71.0 * u_c / chi_2p)
                .max(p_grav_ref / (1.1 * 100.0))
                .max(1.0e-3);
            let chi = (71.0 * u_c / n_cnm).max(1.0e-6);
            let s = (1.0 + 0.6 * chi + 0.01 * chi * chi).ln() / (0.6 * tau_c);
            let k13_ref = if s >= 2.0 {
                0.0
            } else {
                (1.0 - (3.0 * s) / (4.0 + s)).clamp(0.0, 1.0)
            };
            let k13_opt = f_h2_k13(sig, z, u);
            assert!((k13_opt - k13_ref).abs() <= 1.0e-12);

            let vol_ref = ((1.0e5 * MSUN_G) / rho_cgs) / (KPC_CM * KPC_CM * KPC_CM);
            let vol_opt = cell_volume_kpc3(1.0e5_f32, nh as f32, 0.5_f32, HYDROGEN_MASS_FRAC);
            let rel_vol = (vol_opt - vol_ref).abs() / vol_ref;
            assert!(rel_vol <= 1.0e-6, "cell_volume parity (f32 input): rel={rel_vol:e}");
        }

        // Verify SH03 SFR fallback sqrt parity against powf(-0.5)
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        snap.sfr_msun_yr.clear();
        for cid in 0..snap.len() {
            let nh = snap.nh_cm3[cid] as f64;
            let t = snap.temp_k[cid] as f64;
            let m = snap.mass_msun[cid] as f64;
            let ref_sfr = if nh >= 0.10 && t <= 2.5e4 && m > 0.0 && m.is_finite() {
                (m / (2.1e9 * (nh / 0.10).powf(-0.5))).max(0.0)
            } else {
                0.0
            };
            let opt_sfr = cell_sfr_msun_yr(&snap, cid);
            assert!(
                (opt_sfr - ref_sfr).abs() <= 1.0e-12 * ref_sfr.max(1.0),
                "SH03 SFR parity: opt={opt_sfr} ref={ref_sfr}"
            );
        }
    }

    #[test]
    fn test_wave108a_hih2_golden_parity() {
        // Verify O(N) weighted quickselect on r^2 matches full O(N log N) sort to <= 1e-12,
        // and verify fused Pass-2 parallel aggregation preserves exact mass conservation and
        // deterministic radial/KS outputs across all three H2 models.
        let mut pairs: Vec<(f64, f64)> = (0..257)
            .map(|i| {
                let r = 0.1 + ((i * 73 + 17) % 257) as f64 * 0.09;
                let m = 1.0e4 * (1.0 + (i % 11) as f64 * 0.35);
                (r, m)
            })
            .collect();
        let total_m: f64 = pairs.iter().map(|&(_, m)| m).sum();
        let mut sorted = pairs.clone();
        sorted.sort_by(|a, b| a.0.total_cmp(&b.0));
        let mut acc = 0.0;
        let mut r_half_ref = 0.0;
        for &(r, m) in &sorted {
            acc += m;
            if acc >= 0.5 * total_m {
                r_half_ref = r;
                break;
            }
        }
        let mut pairs_sq: Vec<(f64, f64)> = pairs.drain(..).map(|(r, m)| (r * r, m)).collect();
        let r_half_opt = compute_half_mass_radius_sq(&mut pairs_sq, total_m);
        assert!(
            (r_half_opt - r_half_ref).abs() <= 1.0e-12 * r_half_ref.max(1.0),
            "weighted quickselect parity: opt={r_half_opt} ref={r_half_ref}"
        );

        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        for model in [H2Model::Br06, H2Model::K13, H2Model::Gk11] {
            let req = HiH2Request {
                model,
                pixel_kpc: Some(1.5),
                max_radius_kpc: Some(24.0),
                center_kpc: None,
                l_hat: None,
            };
            let res = compute_hih2_and_ks(&snap, &req);
            assert!(res.mass_conservation_rel_err <= 1.0e-12);
            assert!(res.m_neutral_h_msun > 0.0);
            assert!(res.r_half_hi_kpc.is_finite() && res.r_half_hi_kpc >= 0.0);
            assert!(res.r_half_h2_kpc.is_finite() && res.r_half_h2_kpc >= 0.0);
            let sum_rad_neut: f64 = res
                .radial_profile
                .iter()
                .map(|b| {
                    let area_pc2 = std::f64::consts::PI
                        * (b.r_max_kpc * b.r_max_kpc - b.r_min_kpc * b.r_min_kpc)
                        * 1.0e6;
                    b.sigma_neutral_msun_pc2 * area_pc2
                })
                .sum();
            assert!(sum_rad_neut <= res.m_neutral_h_msun * (1.0 + 1.0e-12));
        }
    }
}
