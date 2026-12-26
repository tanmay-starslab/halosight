//! Dynamic On-Demand $N^3$ Voxelizer + TEMET Derived Thermodynamic Fields & 3D Emission Surface Brightness.
//!
//! Deposits unstructured SPH / Voronoi gas cells (and optional `PartType4` star particles)
//! into 5 concentric nested `raymarch.js` / `tng50-viz/2` cubes (`L0..L4`, `S0..S4`) in exact
//! WebGL2 **x-fastest** order (`index = ix + n * (iy + n * iz)`).
//!
//! Physics & encoding parity with `tngsight/{deposit,volume,stars,vizpack}.py`:
//! - 5 nested half-width fractions `[1.0, 0.25, 0.0625, 0.015625, 0.00375]`
//!   (`400, 100, 25, 6.25, 1.5 kpc` for `half_l0 = 400 kpc`).
//! - Conservative linear extensive deposition for densities (`nH`, ions, SB lines):
//!   `n_vox = sum(n_i * V_i * W_norm) / V_vox` with `h_gas = 2.0 * (3 * V / (4 * pi))^(1/3)`,
//!   `h_min_voxels_gas = 2.0`, `k_max = 16`, plus coarse-lattice trilinear prolongation for
//!   large halo cells (`rad_vox > 16`) so interior levels have 100% volume-filling coverage.
//! - True mass-weighted linear averaging for `T`, `Z`, `vx/vy/vz`, and TEMET fields.
//! - `L0`/`S0` spherical radial mask (`r <= half_l0`).
//! - `stars_gri` packed directly as `RGBA8` `(R=q_i, G=q_r, B=q_g, A=q_dust)` with conservative
//!   `L_AB0 kpc^-3` starlight and SKIRT physical 3D dust opacity `kappa_V` quantized over
//!   `[-4.5, 1.5] -> uint8 1..=254` (`0` = empty, never `255`).

use crate::emissivity::{emissivity_cgs, line_index_by_id, EMISSION_LINES};
use crate::ionization::{ion_number_density, IonId};
use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use crate::sph_deposit::{deposit_cube, CubeParticle, Deposition, SphKernel};
use crate::stretch::{compute_stretch_limits, quantize_with_stretch, StretchMode};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const K_B_KEV: f64 = 8.617333262e-8; // k_B in keV / K
const K_B_ERG: f64 = 1.380649e-16;
const SIGMA_T_CM2: f64 = 6.6524587321e-25;
const ME_C2_ERG: f64 = 8.1871057769e-7;
const PROTON_MASS_G: f64 = 1.67262192369e-24;
const GYR_TO_S: f64 = 3.15576e16;
const MSUN_G: f64 = crate::cosmology::MSUN_G;
const KPC_CM: f64 = crate::universal_import::KPC_CM;
const HYDROGEN_MASS_FRAC: f64 = 0.76;
const INV_8PI: f64 = 1.0 / (8.0 * std::f64::consts::PI);
const COMPTON_Y_PREF: f64 = K_B_ERG * (SIGMA_T_CM2 / ME_C2_ERG) * KPC_CM;
const TCOOL_PREF: f64 = (1.5 * 2.25 * K_B_ERG) / GYR_TO_S;
const CS_SQ_HOT_KMS2: f64 = ((5.0 / 3.0) * K_B_ERG / (0.60 * PROTON_MASS_G)) * 1.0e-10;
const CS_SQ_COOL_KMS2: f64 = ((5.0 / 3.0) * K_B_ERG / (1.22 * PROTON_MASS_G)) * 1.0e-10;
const VOL_KPC3_PER_MSUN_PER_NH: f64 =
    (MSUN_G * HYDROGEN_MASS_FRAC) / (PROTON_MASS_G * KPC_CM * KPC_CM * KPC_CM);
const H_GAS_VOL_SCALE: f64 = 3.0 / (4.0 * std::f64::consts::PI);
const SFR_PREF: f64 =
    ((PROTON_MASS_G / HYDROGEN_MASS_FRAC) * (KPC_CM * KPC_CM * KPC_CM) / MSUN_G) / 2.1e9;

/// Concentric nested half-width fractions for 5-level `raymarch.js` (`tng50-viz/2`) rendering:
/// For `H = 400 kpc`: `L0 = 400`, `L1 = 100`, `L2 = 25`, `L3 = 6.25`, `L4 = 1.5 kpc`.
pub const MULTILEVEL_HALF_FRACTIONS: [f64; 5] = [1.0, 0.25, 0.0625, 0.015625, 0.00375];

/// Default per-level `stars_gri` log10(`L_AB0 kpc^-3`) quantization bounds matching TNG50 `S0..S4`.
pub const STARS_LEVEL_BOUNDS: [(f32, f32); 5] = [
    (-8.6, 6.2),
    (-3.7, 7.7),
    (0.5, 8.8),
    (2.8, 9.4),
    (4.9, 9.9),
];

/// Fixed physical dust log10(`kappa_V / kpc^-1`) bounds expected by `viewer3d.js` `decDust`.
pub const DUST_LOG_VMIN: f32 = -4.5;
pub const DUST_LOG_VMAX: f32 = 1.5;

const GAS_H_MIN_VOX: f32 = 2.0;
const STAR_H_MIN_VOX: f32 = 1.0;
const K_MAX_VOX: f32 = 16.0;
/// Minimum allowed half-width [kpc] so sub-pc zooms (e.g., `box_size_kpc = 0.002`,
/// `L4 half_width = 3.75e-6 kpc`) are not silently clamped back to `1e-3 kpc`.
const MIN_HALF_WIDTH_KPC: f64 = 1e-7;

#[inline]
fn clamp_half_width_kpc(half_width_kpc: f64) -> f64 {
    if half_width_kpc.is_finite() {
        half_width_kpc.max(MIN_HALF_WIDTH_KPC)
    } else {
        MIN_HALF_WIDTH_KPC
    }
}
/// 3D integral of Monaghan M4 cubic spline on `[0, 1]` is `pi / 8`, so norm factor is `8 / pi`.
const M4_3D_NORM: f64 = 8.0 / std::f64::consts::PI;

/// Physical, TEMET thermodynamic, CLOUDY ion, emission, or stellar+dust RGBA8 field to voxelize.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VolumeField {
    /// log10(n_H / cm^-3)
    NH,
    /// Gas mass density: log10(rho / (Msun kpc^-3))
    Rho,
    /// log10(T / K)
    T,
    /// log10(Z / Zsun)
    Z,
    /// v_x [km/s]
    Vx,
    /// v_y [km/s]
    Vy,
    /// v_z [km/s]
    Vz,
    /// Within-voxel mass-weighted velocity dispersion along x: sigma(v_x) [km/s]
    SigVx,
    /// Within-voxel mass-weighted velocity dispersion along y: sigma(v_y) [km/s]
    SigVy,
    /// Within-voxel mass-weighted velocity dispersion along z: sigma(v_z) [km/s]
    SigVz,
    /// TEMET Thermal pressure: log10(n_H * T) [K cm^-3]
    Pth,
    /// TEMET Adiabatic entropy: log10(k_B T / n_e^(2/3)) [keV cm^2]
    K,
    /// TEMET X-ray / cooling emission measure: log10(n_H^2 * T^(1/2))
    EM,
    /// TEMET Radiative cooling time: log10(t_cool / Gyr)
    Tcool,
    /// TEMET Thermal Mach number: |v| / c_s(T)
    Mach,
    /// Multi-messenger magnetic field magnitude: log10(|B| / uG)
    Bmag,
    /// Multi-messenger plasma beta: log10(P_th / P_B) where P_th = n_tot k_B T, P_B = B_G^2 / (8 pi)
    PlasmaBeta,
    /// Multi-messenger thermal SZ Compton-y rate: log10(n_e k_B T_e sigma_T / (m_e c^2)) [kpc^-1]
    ComptonY,
    /// Multi-messenger kinetic SZ signed electron momentum density: n_e v_los [cm^-3 km/s]
    Ksz,
    /// Molecular hydrogen number density via BR06 cell-level partitioning: log10(n_H2 / cm^-3)
    H2,
    /// Star formation rate volume density: log10(SFR / V) [Msun yr^-1 kpc^-3]
    Sfr,
    /// Exact CLOUDY c17.03 ion number density log10(n_ion / cm^-3) (`HI`..`FeXVII`).
    Ion(IonId),
    /// Exact CLOUDY c17.03 line volume emissivity $\epsilon$ [erg s^-1 cm^-3] for line index `0..12`.
    SbLine(usize),
    /// Stellar `i, r, g` luminosity density (RGB) + SKIRT 3D dust `kappa_V` (A) as RGBA8.
    StarsGri,
}

impl VolumeField {
    pub fn from_name(name: &str) -> Option<Self> {
        let trimmed = name.trim();
        let lower = trimmed.to_ascii_lowercase();
        match lower.as_str() {
            "nh" | "log_nh" | "density" => Some(Self::NH),
            "rho" | "mass_density" | "gas_mass_density" | "log_rho" => Some(Self::Rho),
            "t" | "temp" | "temperature" | "log_t" => Some(Self::T),
            "z" | "metallicity" | "log_z" => Some(Self::Z),
            "vx" => Some(Self::Vx),
            "vy" => Some(Self::Vy),
            "vz" => Some(Self::Vz),
            "sigvx" | "sigma_vx" | "velsigma_x" => Some(Self::SigVx),
            "sigvy" | "sigma_vy" | "velsigma_y" => Some(Self::SigVy),
            "sigvz" | "sigma_vz" | "velsigma_z" => Some(Self::SigVz),
            "pth" | "pressure" => Some(Self::Pth),
            "k" | "entropy" => Some(Self::K),
            "em" | "emission_measure" => Some(Self::EM),
            "tcool" | "t_cool" | "cooling_time" => Some(Self::Tcool),
            "mach" => Some(Self::Mach),
            "bmag" | "b" | "bfield" | "b_mag" | "|b|" => Some(Self::Bmag),
            "plasmabeta" | "plasma_beta" | "beta" => Some(Self::PlasmaBeta),
            "comptony" | "compton_y" | "y" | "tsz" | "sz_y" | "szy" => Some(Self::ComptonY),
            "ksz" | "k_sz" | "ne_vlos" => Some(Self::Ksz),
            "h2" | "nh2" | "n_h2" | "molecular_h2" | "log_nh2" => Some(Self::H2),
            "sfr" | "sfrd" | "sfr_density" | "star_formation_rate" => Some(Self::Sfr),
            "stars_gri" | "stars" | "gri" => Some(Self::StarsGri),
            _ => {
                if let Some(line_str) = trimmed
                    .strip_prefix("SB_")
                    .or_else(|| trimmed.strip_prefix("sb_"))
                    .or_else(|| trimmed.strip_prefix("Sb_"))
                {
                    return line_index_by_id(line_str).map(Self::SbLine);
                }
                let compact: String = lower
                    .chars()
                    .filter(|c| !matches!(c, ' ' | '_' | '-'))
                    .collect();
                match compact.as_str() {
                    "hi" => Some(Self::Ion(IonId::HI)),
                    "oi" => Some(Self::Ion(IonId::OI)),
                    "mgii" => Some(Self::Ion(IonId::MgII)),
                    "feii" => Some(Self::Ion(IonId::FeII)),
                    "siii" => Some(Self::Ion(IonId::SiII)),
                    "cii" => Some(Self::Ion(IonId::CII)),
                    "siiii" => Some(Self::Ion(IonId::SiIII)),
                    "ciii" => Some(Self::Ion(IonId::CIII)),
                    "siiv" => Some(Self::Ion(IonId::SiIV)),
                    "civ" => Some(Self::Ion(IonId::CIV)),
                    "nv" => Some(Self::Ion(IonId::NV)),
                    "ovi" => Some(Self::Ion(IonId::OVI)),
                    "neviii" => Some(Self::Ion(IonId::NeVIII)),
                    "ovii" => Some(Self::Ion(IonId::OVII)),
                    "oviii" => Some(Self::Ion(IonId::OVIII)),
                    "fexvii" => Some(Self::Ion(IonId::FeXVII)),
                    _ => None,
                }
            }
        }
    }

    /// [`crate::hih2::SFR_ESTIMATE`] when this field of `snap` is a rate its file does not record.
    pub fn sfr_estimate(&self, snap: &GasSnapshot) -> Option<&'static str> {
        (*self == Self::Sfr).then(|| crate::hih2::sfr_estimate(snap)).flatten()
    }

    pub fn units(&self) -> &'static str {
        match self {
            Self::NH => "log10(cm^-3)",
            Self::Rho => "log10(Msun kpc^-3)",
            Self::T => "log10(K)",
            Self::Z => "log10(Zsun)",
            Self::Vx | Self::Vy | Self::Vz => "km/s",
            Self::SigVx | Self::SigVy | Self::SigVz => "km/s",
            Self::Pth => "log10(K cm^-3)",
            Self::K => "log10(keV cm^2)",
            Self::EM => "log10(cm^-6 K^1/2)",
            Self::Tcool => "log10(Gyr)",
            Self::Mach => "dimensionless",
            Self::Bmag => "log10(uG)",
            Self::PlasmaBeta => "log10(Pth/PB)",
            Self::ComptonY => "log10(kpc^-1)",
            Self::Ksz => "cm^-3 km/s",
            Self::H2 => "log10(cm^-3)",
            Self::Sfr => "log10(Msun yr^-1 kpc^-3)",
            Self::Ion(_) => "log10(cm^-3)",
            Self::SbLine(_) => "erg s^-1 cm^-3",
            Self::StarsGri => "L_AB0 kpc^-3 (RGBA8: i,r,g,dust)",
        }
    }

    pub fn canonical_name(&self) -> String {
        match self {
            Self::NH => "nH".to_string(),
            Self::Rho => "rho".to_string(),
            Self::T => "T".to_string(),
            Self::Z => "Z".to_string(),
            Self::Vx => "vx".to_string(),
            Self::Vy => "vy".to_string(),
            Self::Vz => "vz".to_string(),
            Self::SigVx => "sigvx".to_string(),
            Self::SigVy => "sigvy".to_string(),
            Self::SigVz => "sigvz".to_string(),
            Self::Pth => "Pth".to_string(),
            Self::K => "K".to_string(),
            Self::EM => "EM".to_string(),
            Self::Tcool => "tcool".to_string(),
            Self::Mach => "Mach".to_string(),
            Self::Bmag => "Bmag".to_string(),
            Self::PlasmaBeta => "PlasmaBeta".to_string(),
            Self::ComptonY => "ComptonY".to_string(),
            Self::Ksz => "Ksz".to_string(),
            Self::H2 => "H2".to_string(),
            Self::Sfr => "SFR".to_string(),
            Self::Ion(ion) => ion.spec().name.to_string(),
            Self::SbLine(idx) => EMISSION_LINES
                .get(*idx)
                .map(|s| format!("SB_{}", s.id))
                .unwrap_or_else(|| format!("SB_{idx}")),
            Self::StarsGri => "stars_gri".to_string(),
        }
    }

    pub fn emission_line_spec(&self) -> Option<&'static crate::emissivity::EmissionLineSpec> {
        match self {
            Self::SbLine(idx) => EMISSION_LINES.get(*idx),
            _ => None,
        }
    }

    /// True if this field is a linear volume density / emissivity deposited conservatively as `sum(val * V_cell * W) / V_vox`.
    #[inline]
    pub fn is_extensive_density(&self) -> bool {
        matches!(
            self,
            Self::NH | Self::Rho | Self::ComptonY | Self::H2 | Self::Sfr | Self::Ion(_) | Self::SbLine(_)
        )
    }

    /// True if this field is a signed linear velocity or momentum-density component (`vx, vy, vz, Ksz`).
    #[inline]
    pub fn is_linear_velocity(&self) -> bool {
        matches!(self, Self::Vx | Self::Vy | Self::Vz | Self::Ksz)
    }

    /// True if this field is a non-negative per-voxel velocity dispersion (`sigvx, sigvy, sigvz`).
    #[inline]
    pub fn is_velocity_dispersion(&self) -> bool {
        matches!(self, Self::SigVx | Self::SigVy | Self::SigVz)
    }

    /// Underlying velocity component for a within-voxel velocity dispersion field.
    #[inline]
    pub fn velocity_dispersion_component(&self) -> Option<Self> {
        match self {
            Self::SigVx => Some(Self::Vx),
            Self::SigVy => Some(Self::Vy),
            Self::SigVz => Some(Self::Vz),
            _ => None,
        }
    }

    /// True if this field is stored linearly (not `log10`) in u8 packs (`vx/vy/vz/Ksz/sigvx/sigvy/sigvz`).
    #[inline]
    pub fn is_linear_encoding(&self) -> bool {
        self.is_linear_velocity() || self.is_velocity_dispersion()
    }
}

/// Request parameters for dynamic on-demand $N^3$ voxelization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeRequest {
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    pub resolution: usize,
    pub field: VolumeField,
    pub redshift: Option<f64>,
    /// CLOUDY grid for ion fields (the default model, `c23-fg20`, when omitted).
    #[serde(default)]
    pub model: crate::ionization::IonizationModel,
}

/// Voxelized $N^3$ binary volume cube with metadata and min/max bounds.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeCube {
    pub resolution: usize,
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    pub field: VolumeField,
    pub units: String,
    pub min_val: f32,
    pub max_val: f32,
    pub active_cells_used: usize,
    pub elapsed_ms: f64,
    /// Explicit warning when an emission-line volume cube (`VolumeField::SbLine`) uses the
    /// embedded `z = 0` FG11 UVB CLOUDY emissivity table at `z > 0`.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub uvb_warning: Option<String>,
    /// Flat x-fastest `[ix + N * (iy + N * iz)]` array of length `resolution^3`.
    #[serde(skip_serializing)]
    pub data: Vec<f32>,
}

/// Reference log10 emissivity shift (`-25.0` dex, i.e. scaling linear emissivity by `1e25`)
/// applied to `VolumeField::SbLine` `f32` cubes so `log10(eps) in [-48.0, -12.0]` stays inside
/// normal IEEE-754 `f32` range `[1e-23, 1e13]` without subnormal loss or underflow to `0.0`.
pub const EMISSIVITY_F32_REF_DEX: f32 = -25.0;

impl VolumeCube {
    /// Zero-copy-friendly little-endian `f32` byte stream for HTTP binary responses.
    pub fn to_f32_le_bytes(&self) -> Vec<u8> {
        let mut out = vec![0u8; self.data.len() * 4];
        if self.data.len() >= 65_536 {
            const CHUNK_F32: usize = 65_536;
            out.par_chunks_mut(CHUNK_F32 * 4)
                .zip(self.data.par_chunks(CHUNK_F32))
                .for_each(|(dst, src)| {
                    for (d, &v) in dst.as_chunks_mut::<4>().0.iter_mut().zip(src.iter()) {
                        *d = v.to_le_bytes();
                    }
                });
        } else {
            for (d, &v) in out.as_chunks_mut::<4>().0.iter_mut().zip(self.data.iter()) {
                *d = v.to_le_bytes();
            }
        }
        out
    }

    /// Quantize to `u8` (0..255) for compact WebGL/WebGPU 3D textures.
    ///
    /// Reserves `0` for non-finite (empty) voxels and maps finite values in
    /// `[min_val, max_val]` onto `1..=255` so empty void never collides with
    /// valid `min_val` voxels.
    pub fn to_u8_quantized(&self) -> Vec<u8> {
        let bounds_ok = self.min_val.is_finite() && self.max_val.is_finite();
        let min_f64 = if bounds_ok { self.min_val as f64 } else { 0.0 };
        let max_f64 = if bounds_ok { self.max_val as f64 } else { 1.0 };
        let span = (max_f64 - min_f64).max(1e-300);
        let inv = 254.0 / span;
        let quant = |&v: &f32| -> u8 {
            if !v.is_finite() {
                0u8
            } else {
                (1.0 + (((v as f64) - min_f64) * inv).clamp(0.0, 254.0)).round() as u8
            }
        };
        if self.data.len() >= 65_536 {
            self.data.par_iter().map(quant).collect()
        } else {
            self.data.iter().map(quant).collect()
        }
    }

    /// Quantize to `u8` using an explicit [`StretchMode`], returning `(bytes, z1, z2)`.
    /// Filters strictly finite voxels before computing stretch limits, reserving `0` for
    /// non-finite/empty voxels and mapping finite values onto `1..=255`.
    pub fn to_u8_stretched(
        &self,
        mode: StretchMode,
        manifest_bounds: Option<(f32, f32)>,
    ) -> (Vec<u8>, f32, f32) {
        let (z1, z2) = compute_stretch_limits(
            &self.data,
            mode,
            manifest_bounds.or(Some((self.min_val, self.max_val))),
        );
        let bytes = quantize_with_stretch(&self.data, mode, z1, z2, true);
        (bytes, z1, z2)
    }
}

/// Radiative cooling function $\Lambda(T, Z)$ [erg cm^3 s^-1] (Sutherland & Dopita 1993 / Wiersma+09 fit).
#[inline]
pub fn cooling_lambda_cgs(temp_k: f64, z_zsun: f64) -> f64 {
    const INV_028: f64 = 1.0 / 0.28;
    const INV_035: f64 = 1.0 / 0.35;
    const INV_055: f64 = 1.0 / 0.55;
    const INV_045: f64 = 1.0 / 0.45;

    let t = if temp_k.is_finite() {
        temp_k.clamp(100.0, 1.0e12)
    } else {
        100.0
    };
    let log_t = t.log10();
    let z = if z_zsun.is_finite() {
        z_zsun.clamp(1e-4, 10.0)
    } else {
        1e-4
    };

    let d1 = (log_t - 4.25) * INV_028;
    let d2 = (log_t - 4.95) * INV_035;
    let lambda_prim =
        1e-23 * (2.5 * (-d1 * d1).exp() + 0.35 * (-d2 * d2).exp()) + 1.4e-27 * t.sqrt();

    let d3 = (log_t - 5.30) * INV_055;
    let d4 = (log_t - 6.35) * INV_045;
    let lambda_metal = z * 1e-22 * (4.2 * (-d3 * d3).exp() + 0.65 * (-d4 * d4).exp());

    (lambda_prim + lambda_metal).max(1e-28)
}

/// Evaluate any base, TEMET thermodynamic, or emission surface-brightness field for a gas cell.
/// Returns `log10` for logarithmic fields and linear values for `Vx/Vy/Vz`, `Mach`, and `SbLine`.
#[inline]
#[allow(clippy::too_many_arguments)]
pub fn evaluate_cell_field(
    field: VolumeField,
    nh_cm3: f64,
    temp_k: f64,
    z_zsun: f64,
    vx_kms: f64,
    vy_kms: f64,
    vz_kms: f64,
    redshift: f64,
) -> f64 {
    let nh = if nh_cm3.is_finite() {
        nh_cm3.clamp(1e-12, 1e20)
    } else {
        1e-12
    };
    let t = if temp_k.is_finite() {
        temp_k.clamp(10.0, 1e12)
    } else {
        10.0
    };
    let z = if z_zsun.is_finite() {
        z_zsun.clamp(1e-6, 1e6)
    } else {
        1e-6
    };
    let vx_kms = if vx_kms.is_finite() { vx_kms } else { 0.0 };
    let vy_kms = if vy_kms.is_finite() { vy_kms } else { 0.0 };
    let vz_kms = if vz_kms.is_finite() { vz_kms } else { 0.0 };
    let redshift = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };

    match field {
        VolumeField::NH => nh.log10(),
        VolumeField::Rho => (nh / VOL_KPC3_PER_MSUN_PER_NH).max(1e-30).log10(),
        VolumeField::T => t.log10(),
        VolumeField::Z => z.log10(),
        VolumeField::Vx => vx_kms,
        VolumeField::Vy => vy_kms,
        VolumeField::Vz => vz_kms,
        VolumeField::SigVx | VolumeField::SigVy | VolumeField::SigVz => 0.0,
        VolumeField::Pth => (nh * t).log10(),
        VolumeField::K => {
            let x_e = if t > 1.2e4 {
                1.16
            } else {
                let u = t * (1.0 / 1.2e4);
                0.05 + 1.11 * u * u
            };
            let ne = (nh * x_e).max(1e-12);
            let ne_cbrt = ne.cbrt();
            let k_kev_cm2 = (K_B_KEV * t) / (ne_cbrt * ne_cbrt);
            k_kev_cm2.max(1e-12).log10()
        }
        VolumeField::EM => (nh * nh * t.sqrt()).max(1e-30).log10(),
        VolumeField::Tcool => {
            let lambda = cooling_lambda_cgs(t, z);
            ((TCOOL_PREF * t) / (nh * lambda)).max(1e-6).log10()
        }
        VolumeField::Mach => {
            let cs_sq = if t > 1.5e4 {
                CS_SQ_HOT_KMS2
            } else {
                CS_SQ_COOL_KMS2
            };
            let c_s_kms = (cs_sq * t).sqrt();
            let v_mag = (vx_kms * vx_kms + vy_kms * vy_kms + vz_kms * vz_kms).sqrt();
            v_mag / c_s_kms.max(0.1)
        }
        VolumeField::Bmag => -6.0,
        VolumeField::PlasmaBeta => {
            let ne = nh * 1.16;
            let p_th = (1.0789 * nh + ne) * K_B_ERG * t;
            const P_B_DEFAULT: f64 = 1.0e-24 * INV_8PI;
            (p_th / P_B_DEFAULT).clamp(1e-6, 1e10).log10()
        }
        VolumeField::ComptonY => {
            let ne = nh * 1.16;
            (ne * t * COMPTON_Y_PREF).max(1e-30).log10()
        }
        VolumeField::Ksz => nh * 1.16 * vz_kms,
        VolumeField::H2 => {
            let n_h2 = crate::hih2::cell_n_h2_cm3_br06(nh, t, 0.0, z, redshift);
            n_h2.max(1e-30).log10()
        }
        VolumeField::Sfr => {
            if nh >= 0.10 && t <= 2.5e4 {
                (SFR_PREF * nh * (nh * 10.0).sqrt()).max(1e-30).log10()
            } else {
                -30.0
            }
        }
        VolumeField::Ion(ion) => {
            let n_ion = ion_number_density(ion, nh, t, z, redshift);
            n_ion.max(1e-30).log10()
        }
        VolumeField::SbLine(line_idx) => {
            // shortcut: the emissivity table is z = 0 (FG11) only, so redshift is ignored; upgrade with a z-gridded CLOUDY emissivity table.
            let _ = redshift;
            emissivity_cgs(line_idx, nh.log10(), z.log10(), t.log10())
        }
        VolumeField::StarsGri => {
            let tr = t * (1.0 / 2.5e4);
            let sf_w = 1.0 / (1.0 + tr * tr);
            let lum = (nh.powf(1.4) * sf_w * 1e6 + nh.powf(0.55) * (0.3 + 0.7 * z.min(3.0)) * 1e4)
                .max(1e-12);
            lum.log10()
        }
    }
}

/// Evaluate the **linear** physical quantity for conservative / mass-weighted deposition
/// directly from a [`GasSnapshot`] cell (using real `B`-field and `ne_cm3` when present).
#[inline]
pub fn evaluate_cell_linear_snapshot(
    field: VolumeField,
    snapshot: &GasSnapshot,
    cid: usize,
    redshift: f64,
) -> f64 {
    evaluate_cell_linear_snapshot_with_lut(field, snapshot, cid, redshift, None)
}

/// Evaluate the **linear** physical quantity for conservative / mass-weighted deposition
/// directly from a [`GasSnapshot`] cell, optionally using a pre-sliced [`FixedRedshiftCloudyLut`]
/// to accelerate `VolumeField::Ion` lookups at fixed snapshot redshift.
#[inline]
pub fn evaluate_cell_linear_snapshot_with_lut(
    field: VolumeField,
    snapshot: &GasSnapshot,
    cid: usize,
    redshift: f64,
    cloudy_lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
) -> f64 {
    evaluate_cell_linear_snapshot_with_lut_inner(field, snapshot, cid, redshift, cloudy_lut, None)
}

#[inline]
fn evaluate_cell_linear_snapshot_with_lut_inner(
    field: VolumeField,
    snapshot: &GasSnapshot,
    cid: usize,
    redshift: f64,
    cloudy_lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
    cartesian_hsml_is_dx_override: Option<bool>,
) -> f64 {
    let nh_raw = snapshot.nh_cm3[cid] as f64;
    let t_raw = snapshot.temp_k[cid] as f64;
    let z_raw = snapshot.metallicity_zsun[cid] as f64;
    let nh = if nh_raw.is_finite() {
        nh_raw.clamp(1e-12, 1e20)
    } else {
        1e-12
    };
    let t = if t_raw.is_finite() {
        t_raw.clamp(10.0, 1e12)
    } else {
        10.0
    };
    let z = if z_raw.is_finite() {
        z_raw.clamp(1e-6, 1e6)
    } else {
        1e-6
    };
    let vx_raw = snapshot.vx_kms[cid] as f64;
    let vy_raw = snapshot.vy_kms[cid] as f64;
    let vz_raw = snapshot.vz_kms[cid] as f64;
    let vx_kms = if vx_raw.is_finite() { vx_raw } else { 0.0 };
    let vy_kms = if vy_raw.is_finite() { vy_raw } else { 0.0 };
    let vz_kms = if vz_raw.is_finite() { vz_raw } else { 0.0 };
    let redshift = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };

    match field {
        VolumeField::Rho => {
            let m = snapshot.mass_msun[cid] as f64;
            if !(m.is_finite() && m > 0.0) {
                return 0.0;
            }
            let vol_kpc3 = if snapshot.meta.format.is_cartesian_grid() {
                let hsml_is_dx = cartesian_hsml_is_dx_override
                    .unwrap_or_else(|| cartesian_hsml_is_dx(snapshot));
                cartesian_cell_volume_kpc3(
                    snapshot.mass_msun[cid],
                    snapshot.nh_cm3[cid],
                    snapshot.hsml_kpc[cid],
                    hsml_is_dx,
                )
            } else {
                cell_volume_and_h_kpc(
                    snapshot.mass_msun[cid],
                    snapshot.nh_cm3[cid],
                    snapshot.hsml_kpc[cid],
                )
                .0
            };
            if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
                m / vol_kpc3
            } else {
                0.0
            }
        }
        VolumeField::Bmag => snapshot.b_mag_ug(cid).max(1e-6),
        VolumeField::PlasmaBeta => {
            let ne = snapshot.electron_density(cid);
            let n_tot = 1.0789 * nh + ne;
            let p_th = n_tot * K_B_ERG * t;
            let b_g = snapshot.b_mag_ug(cid).max(1e-6) * 1.0e-6;
            let p_b = (b_g * b_g) * INV_8PI;
            (p_th / p_b.max(1e-36)).clamp(1e-6, 1e10)
        }
        VolumeField::ComptonY => {
            let ne = snapshot.electron_density(cid);
            (ne * t * COMPTON_Y_PREF).max(1e-30)
        }
        VolumeField::Ksz => snapshot.electron_density(cid) * vz_kms,
        VolumeField::K => {
            let ne = snapshot.electron_density(cid).max(1e-12);
            let ne_cbrt = ne.cbrt();
            ((K_B_KEV * t) / (ne_cbrt * ne_cbrt)).max(1e-12)
        }
        VolumeField::H2 => {
            let x_hi = snapshot.neutral_fraction(cid);
            crate::hih2::cell_n_h2_cm3_br06(nh, t, x_hi, z, redshift).max(0.0)
        }
        VolumeField::Sfr => crate::hih2::cell_sfr_density_msun_yr_kpc3(snapshot, cid).max(0.0),
        VolumeField::Ion(ion) => {
            // H I follows the shared rule (`neutral_hydrogen_fraction`): the snapshot's own x_HI
            // when present, else the selected CLOUDY table, exactly as the ray caster does. Metals
            // use tracked element fractions when present, also as the ray caster does.
            let x_hi = if ion == IonId::HI { snapshot.snapshot_x_hi(cid) } else { None };
            let n = if let Some(x) = x_hi {
                nh * x
            } else if let Some(lut) = cloudy_lut {
                lut.ion_number_density(ion, nh, t, z) * snapshot.tracked_abundance_scale(cid, ion, z)
            } else {
                ion_number_density(ion, nh, t, z, redshift) * snapshot.tracked_abundance_scale(cid, ion, z)
            };
            n.max(1e-30)
        }
        _ => {
            let x_hi = snapshot.x_hi.get(cid).copied().unwrap_or(0.0) as f64;
            evaluate_cell_linear(field, nh, t, z, vx_kms, vy_kms, vz_kms, x_hi, redshift)
        }
    }
}

/// Evaluate the **linear** physical quantity for conservative / mass-weighted deposition.
#[inline]
#[allow(clippy::too_many_arguments)]
fn evaluate_cell_linear(
    field: VolumeField,
    nh_cm3: f64,
    temp_k: f64,
    z_zsun: f64,
    vx_kms: f64,
    vy_kms: f64,
    vz_kms: f64,
    x_hi: f64,
    redshift: f64,
) -> f64 {
    let nh = if nh_cm3.is_finite() {
        nh_cm3.clamp(1e-12, 1e20)
    } else {
        1e-12
    };
    let t = if temp_k.is_finite() {
        temp_k.clamp(10.0, 1e12)
    } else {
        10.0
    };
    let z = if z_zsun.is_finite() {
        z_zsun.clamp(1e-6, 1e6)
    } else {
        1e-6
    };
    let vx_kms = if vx_kms.is_finite() { vx_kms } else { 0.0 };
    let vy_kms = if vy_kms.is_finite() { vy_kms } else { 0.0 };
    let vz_kms = if vz_kms.is_finite() { vz_kms } else { 0.0 };
    let redshift = if redshift.is_finite() {
        redshift.max(0.0)
    } else {
        0.0
    };
    match field {
        VolumeField::NH => nh,
        VolumeField::Rho => nh / VOL_KPC3_PER_MSUN_PER_NH,
        VolumeField::T => t,
        VolumeField::Z => z,
        VolumeField::Vx => vx_kms,
        VolumeField::Vy => vy_kms,
        VolumeField::Vz => vz_kms,
        VolumeField::SigVx | VolumeField::SigVy | VolumeField::SigVz => 0.0,
        VolumeField::Pth => nh * t,
        VolumeField::K => {
            let x_e = if t > 1.2e4 {
                1.16
            } else {
                let u = t * (1.0 / 1.2e4);
                0.05 + 1.11 * u * u
            };
            let ne = (nh * x_e).max(1e-12);
            let ne_cbrt = ne.cbrt();
            ((K_B_KEV * t) / (ne_cbrt * ne_cbrt)).max(1e-12)
        }
        VolumeField::EM => (nh * nh * t.sqrt()).max(1e-30),
        VolumeField::Tcool => {
            let lambda = cooling_lambda_cgs(t, z);
            ((TCOOL_PREF * t) / (nh * lambda)).max(1e-6)
        }
        VolumeField::Mach => {
            let cs_sq = if t > 1.5e4 {
                CS_SQ_HOT_KMS2
            } else {
                CS_SQ_COOL_KMS2
            };
            let c_s_kms = (cs_sq * t).sqrt();
            let v_mag = (vx_kms * vx_kms + vy_kms * vy_kms + vz_kms * vz_kms).sqrt();
            v_mag / c_s_kms.max(0.1)
        }
        VolumeField::Bmag => 1e-6,
        VolumeField::PlasmaBeta => 1.0e4,
        VolumeField::ComptonY => {
            let ne = nh * (1.0 - x_hi.clamp(0.0, 1.0)).max(1e-4) * 1.16;
            (ne * t * COMPTON_Y_PREF).max(1e-30)
        }
        VolumeField::Ksz => {
            let ne = nh * (1.0 - x_hi.clamp(0.0, 1.0)).max(1e-4) * 1.16;
            ne * vz_kms
        }
        VolumeField::H2 => crate::hih2::cell_n_h2_cm3_br06(nh, t, x_hi, z, redshift).max(0.0),
        VolumeField::Sfr => {
            if nh >= 0.10 && t <= 2.5e4 {
                (SFR_PREF * nh * (nh * 10.0).sqrt()).max(0.0)
            } else {
                0.0
            }
        }
        VolumeField::Ion(IonId::HI) => {
            (nh * crate::snapshot::neutral_hydrogen_fraction(x_hi, nh, t, z, redshift)).max(1e-30)
        }
        VolumeField::Ion(ion) => ion_number_density(ion, nh, t, z, redshift).max(1e-30),
        VolumeField::SbLine(line_idx) => {
            // shortcut: the emissivity table is z = 0 (FG11) only, so redshift is ignored; upgrade with a z-gridded CLOUDY emissivity table.
            let _ = redshift;
            emissivity_cgs(line_idx, nh.log10(), z.log10(), t.log10()).max(0.0)
        }
        VolumeField::StarsGri => 0.0,
    }
}

/// Gas smoothing length `h_gas = 2.0 * (3 * V / (4 * pi))^(1/3)` [kpc], matching `tngsight/volume.py`.
#[inline]
fn gas_smoothing_length_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    let hsml = hsml_kpc as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let vol_kpc3 = (m / nh) * VOL_KPC3_PER_MSUN_PER_NH;
        let h_gas = 2.0 * (vol_kpc3 * H_GAS_VOL_SCALE).cbrt();
        if h_gas.is_finite() && h_gas > 0.0 {
            if hsml.is_finite() && hsml > 0.0 {
                return h_gas.max(hsml);
            }
            return h_gas;
        }
    }
    if hsml.is_finite() && hsml > 0.0 {
        hsml
    } else {
        0.0
    }
}

/// Smooth Monaghan M4 SPH cubic-spline kernel on normalized radius `q = r / h in [0, 1]`.
#[inline]
#[cfg(test)]
fn sph_cubic_spline(q: f64) -> f64 {
    if q >= 1.0 {
        0.0
    } else if q <= 0.5 {
        1.0 - 6.0 * q * q + 6.0 * q * q * q
    } else {
        let one_m_q = 1.0 - q;
        2.0 * one_m_q * one_m_q * one_m_q
    }
}

/// Branchless SIMD-friendly M4 cubic spline directly from squared normalized radius `q2 in [0, 1]`.
/// Compiles to a single hardware `sqrtss`/`vsqrtps` + branchless select with `< 1e-7` accuracy
/// and zero memory gather stalls, enabling LLVM autovectorization across x-rows.
#[inline(always)]
fn sph_m4_from_q2_fast(q2: f32) -> f32 {
    let q = q2.sqrt();
    let one_m_q = 1.0_f32 - q;
    let inner = 1.0_f32 - 6.0_f32 * q2 + 6.0_f32 * q2 * q;
    let outer = 2.0_f32 * one_m_q * one_m_q * one_m_q;
    if q <= 0.5_f32 {
        inner
    } else {
        outer
    }
}

/// Test-only public door to [`cell_volume_and_h_kpc`] for other crates' brute-force checks.
#[doc(hidden)]
pub fn cell_volume_and_h_kpc_pub(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> (f64, f64) {
    cell_volume_and_h_kpc(mass_msun, nh_cm3, hsml_kpc)
}

/// Combined single-pass computation of cell physical volume `V_cell [kpc^3]` and gas smoothing
/// length `h_gas [kpc]` (eliminates redundant density/volume division per active cell).
#[inline]
pub(crate) fn cell_volume_and_h_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> (f64, f64) {
    cell_volume_and_h_kpc_xh(mass_msun, nh_cm3, hsml_kpc, crate::ionization::X_H_DEFAULT)
}

/// [`cell_volume_and_h_kpc`] for a cell with hydrogen mass fraction `x_h`: `V = m X_H / (n_H m_p)`.
#[inline]
pub(crate) fn cell_volume_and_h_kpc_xh(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32, x_h: f64) -> (f64, f64) {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    let hsml = hsml_kpc as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let vol_kpc3 = (m / nh) * VOL_KPC3_PER_MSUN_PER_NH * (x_h / crate::ionization::X_H_DEFAULT);
        if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            let h_gas = 2.0 * (vol_kpc3 * H_GAS_VOL_SCALE).cbrt();
            let h = if h_gas.is_finite() && h_gas > 0.0 {
                if hsml.is_finite() && hsml > 0.0 {
                    h_gas.max(hsml)
                } else {
                    h_gas
                }
            } else if hsml.is_finite() && hsml > 0.0 {
                hsml
            } else {
                0.0
            };
            return (vol_kpc3, h);
        }
    }
    let h = if hsml.is_finite() && hsml > 0.0 { hsml } else { 0.0 };
    let r = (h * 0.5).max(1e-4);
    ((4.0 / 3.0) * std::f64::consts::PI * r * r * r, h)
}

/// Deterministic, non-aliasing sample index in `[0, n)` that avoids power-of-2 /
/// cubic-grid-stride boundary-plane aliasing on `64^3`, `128^3`, `256^3` grids.
#[inline]
fn sample_index_non_aliasing(k: usize, num_samples: usize, n: usize) -> usize {
    if n <= num_samples {
        k.min(n - 1)
    } else {
        let bucket = n / num_samples;
        let jitter = if bucket > 1 {
            k.wrapping_mul(17) % bucket
        } else {
            0
        };
        (k * bucket + jitter).min(n - 1)
    }
}

/// Chebyshev separation ratio `max(|dx|, |dy|, |dz|) / (0.5 * (hsml_i + hsml_j))` between
/// two distinct cells above the `1.001e-3 kpc` floor (`None` for coincident or floor-clamped
/// cells). Independent of `nh_cm3`, `mass_msun`, and hydrogen fraction `X_H`:
/// - `hsml == dx` grids have face-adjacent ratios `== 1.0` (`>= 1.0` for all disjoint cubes).
/// - `amr_cells_from_yt` (`hsml == (6/pi)^(1/3) * dx`) grids have face-adjacent ratios
///   `== (pi/6)^(1/3) ≈ 0.8060`.
#[inline]
fn cheb_hsml_ratio(snapshot: &GasSnapshot, i: usize, j: usize) -> Option<f64> {
    if i == j {
        return None;
    }
    let hi = snapshot.hsml_kpc[i] as f64;
    let hj = snapshot.hsml_kpc[j] as f64;
    if !(hi.is_finite() && hi > 1.001e-3 && hj.is_finite() && hj > 1.001e-3) {
        return None;
    }
    let xi = snapshot.x_kpc[i] as f64;
    let yi = snapshot.y_kpc[i] as f64;
    let zi = snapshot.z_kpc[i] as f64;
    let xj = snapshot.x_kpc[j] as f64;
    let yj = snapshot.y_kpc[j] as f64;
    let zj = snapshot.z_kpc[j] as f64;
    if !(xi.is_finite()
        && yi.is_finite()
        && zi.is_finite()
        && xj.is_finite()
        && yj.is_finite()
        && zj.is_finite())
    {
        return None;
    }
    let d_cheb = (xi - xj).abs().max((yi - yj).abs()).max((zi - zj).abs());
    let h_mid = 0.5 * (hi + hj);
    if d_cheb.is_finite() && d_cheb > 0.0 && h_mid.is_finite() && h_mid > 0.0 {
        let ratio = d_cheb / h_mid;
        if ratio.is_finite() {
            return Some(ratio);
        }
    }
    None
}

/// Fallback convention check using explicit per-cell `X_H` (`element_abundances.h_frac`)
/// when grid geometry has no face-adjacent neighbors (e.g., single-cell or heavily strided grids).
/// Returns `false` (`amr_cells_from_yt`) when explicit `X_H` is absent so datasets with custom
/// `X_H` overrides (such as Athena++ `X_H = 0.4`) are never misclassified.
fn explicit_xh_hsml_is_dx(snapshot: &GasSnapshot) -> bool {
    let Some(ea) = snapshot.element_abundances.as_ref() else {
        return false;
    };
    if ea.h_frac.is_empty() {
        return false;
    }
    let n = snapshot.len().min(ea.h_frac.len());
    if n == 0 {
        return false;
    }
    const MAX_SAMPLES: usize = 64;
    let probes = n.min(256);
    let mut ratios = Vec::with_capacity(MAX_SAMPLES.min(n));
    for k in 0..probes {
        if ratios.len() >= MAX_SAMPLES {
            break;
        }
        let cid = sample_index_non_aliasing(k, probes, n);
        let m = snapshot.mass_msun[cid] as f64;
        let nh = snapshot.nh_cm3[cid] as f64;
        let hsml = snapshot.hsml_kpc[cid] as f64;
        let xh = ea.h_frac[cid] as f64;
        if m.is_finite()
            && m > 0.0
            && nh.is_finite()
            && nh > 1.01e-12
            && hsml.is_finite()
            && hsml > 1.001e-3
            && xh.is_finite()
            && xh > 0.0
            && xh <= 1.0
        {
            let v_mn = (m / nh) * VOL_KPC3_PER_MSUN_PER_NH * (xh / HYDROGEN_MASS_FRAC);
            let v_cube = hsml * hsml * hsml;
            if v_mn.is_finite() && v_mn > 0.0 && v_cube.is_finite() && v_cube > 0.0 {
                ratios.push(v_mn / v_cube);
            }
        }
    }
    if ratios.is_empty() {
        return false;
    }
    let mid = ratios.len() / 2;
    ratios.select_nth_unstable_by(mid, f64::total_cmp);
    (0.85..=1.15).contains(&ratios[mid])
}

/// Snapshot-level `X_H`-independent detector for whether a Cartesian/AMR snapshot encodes
/// `hsml == dx` (`convert_the_well_ism.py` / Well Athena++ bundles) rather than sphere-equivalent
/// `hsml == (6/pi)^(1/3) * dx` (`amr_cells_from_yt` / RAMSES / Enzo).
///
/// Compares face-adjacent Chebyshev cell spacing to `hsml_kpc` on sampled cells above the
/// `1.001e-3 kpc` floor (`~1.0` for `hsml == dx` vs `(pi/6)^(1/3) ≈ 0.806` for `amr_cells_from_yt`),
/// falling back to explicit per-cell `h_mass_fraction` (never hardcoded `X_H = 0.76`) only when
/// geometry has no adjacent cells.
fn cartesian_hsml_is_dx_with_index(
    snapshot: &GasSnapshot,
    index: Option<&SpatialIndex>,
) -> bool {
    if !snapshot.meta.format.is_cartesian_grid() {
        return false;
    }
    let n = snapshot.len();
    if n < 2 {
        return explicit_xh_hsml_is_dx(snapshot);
    }

    let max_samples = if index.is_some() { 64 } else { 16 };
    let max_probes = n.min(if index.is_some() { 256 } else { 128 });
    let mut sample_ids = Vec::with_capacity(max_samples.min(n));
    for k in 0..max_probes {
        if sample_ids.len() >= max_samples {
            break;
        }
        let cid = sample_index_non_aliasing(k, max_probes, n);
        let h = snapshot.hsml_kpc[cid] as f64;
        if h.is_finite()
            && h > 1.001e-3
            && snapshot.x_kpc[cid].is_finite()
            && snapshot.y_kpc[cid].is_finite()
            && snapshot.z_kpc[cid].is_finite()
        {
            sample_ids.push(cid);
        }
    }
    if sample_ids.is_empty() {
        return false;
    }

    let mut min_ratios = Vec::with_capacity(sample_ids.len());
    if let Some(idx) = index {
        let mut scratch = Vec::with_capacity(12);
        for &cid in &sample_ids {
            idx.nearest_k_into(
                [
                    snapshot.x_kpc[cid],
                    snapshot.y_kpc[cid],
                    snapshot.z_kpc[cid],
                ],
                12,
                &mut scratch,
            );
            let mut best = f64::INFINITY;
            for &(j, _) in &scratch {
                if let Some(r) = cheb_hsml_ratio(snapshot, cid, j) {
                    if r < best {
                        best = r;
                    }
                }
            }
            if best.is_finite() {
                min_ratios.push(best);
            }
        }
    } else {
        for &cid in &sample_ids {
            let lo = cid.saturating_sub(2);
            let hi = (cid + 2).min(n - 1);
            let mut best = f64::INFINITY;
            for j in lo..=hi {
                if let Some(r) = cheb_hsml_ratio(snapshot, cid, j) {
                    if r < best {
                        best = r;
                    }
                }
            }
            if best.is_finite() {
                min_ratios.push(best);
            }
        }
        // If cells are shuffled/transposed so array-local neighbors are not spatially adjacent,
        // scan a bounded sample across the snapshot to recover spatial neighbor spacing.
        let has_tight = min_ratios.iter().any(|&r| (0.72..=1.05).contains(&r));
        if !has_tight {
            min_ratios.clear();
            let scan_n = n.min(2048);
            for &cid in &sample_ids {
                let mut best = f64::INFINITY;
                for s in 0..scan_n {
                    let j = sample_index_non_aliasing(s, scan_n, n);
                    if let Some(r) = cheb_hsml_ratio(snapshot, cid, j) {
                        if r < best {
                            best = r;
                        }
                    }
                }
                if best.is_finite() {
                    min_ratios.push(best);
                }
            }
        }
    }

    let mut n_amr = 0usize;
    let mut n_dx = 0usize;
    for &r in &min_ratios {
        if (0.72..=0.90).contains(&r) {
            n_amr += 1;
        } else if (0.95..=1.05).contains(&r) {
            n_dx += 1;
        }
    }

    if n_amr > 0 && n_amr >= n_dx {
        false
    } else if n_dx > n_amr {
        true
    } else {
        explicit_xh_hsml_is_dx(snapshot)
    }
}

fn cartesian_hsml_is_dx(snapshot: &GasSnapshot) -> bool {
    cartesian_hsml_is_dx_with_index(snapshot, None)
}

/// Recover cubic cell volume `dx^3` for Cartesian/AMR grids under both supported `hsml`
/// conventions: `hsml^3` when `hsml_is_dx` (`convert_the_well_ism.py`) and `(pi/6) * hsml^3`
/// otherwise (`amr_cells_from_yt` sphere-equivalent diameter). Cells at or below the `1.001e-3`
/// floor fall back to `cell_volume_and_h_kpc`.
#[inline]
fn cartesian_cell_volume_kpc3(
    mass_msun: f32,
    nh_cm3: f32,
    hsml_kpc: f32,
    hsml_is_dx: bool,
) -> f64 {
    let hsml = hsml_kpc as f64;
    if hsml.is_finite() && hsml > 1.001e-3 {
        if hsml_is_dx {
            hsml * hsml * hsml
        } else {
            (std::f64::consts::PI / 6.0) * hsml * hsml * hsml
        }
    } else {
        cell_volume_and_h_kpc(mass_msun, nh_cm3, hsml_kpc).0
    }
}

/// Safe signed pre-clamped x-index span `[ix_lo, ix_hi]` inside `[ix0, ix1]` where `|x - gx| <= dx_lim`.
#[inline(always)]
fn clamp_x_span(gx: f32, dx_lim: f32, ix0: usize, ix1: usize) -> Option<(usize, usize)> {
    let lo = ((gx - dx_lim - 0.5).ceil() as isize).max(ix0 as isize);
    let hi = ((gx + dx_lim - 0.5).floor() as isize).min(ix1 as isize);
    if lo > hi {
        None
    } else {
        Some((lo as usize, hi as usize))
    }
}

/// Precomputed constants for [`radial_cosine_taper`] so $N^3$ voxel loops avoid per-voxel
/// squaring and division.
#[derive(Clone, Copy)]
struct RadialTaper {
    r_mask2: f64,
    r_inner: f64,
    r_inner2: f64,
    inv_width: f64,
}

impl RadialTaper {
    #[inline]
    fn new(r_mask: f64) -> Self {
        let r_inner = 0.82 * r_mask;
        Self {
            r_mask2: r_mask * r_mask,
            r_inner,
            r_inner2: r_inner * r_inner,
            inv_width: 1.0 / (r_mask - r_inner),
        }
    }

    #[inline(always)]
    fn eval_r2(self, r2: f64) -> f64 {
        if r2 >= self.r_mask2 {
            return 0.0;
        }
        if r2 <= self.r_inner2 {
            return 1.0;
        }
        let r = r2.sqrt();
        let t = ((r - self.r_inner) * self.inv_width).clamp(0.0, 1.0);
        0.5 * (1.0 + (std::f64::consts::PI * t).cos())
    }
}

/// Smooth raised-cosine radial edge taper on `[0.82 * r_mask, 1.0 * r_mask]`.
/// Returns `1.0` inside `0.82 * r_mask`, smoothly decays to `0.0` at `r_mask`,
/// and `0.0` outside `r_mask` so there is no hard circular boundary ring artifact.
#[inline]
#[cfg(test)]
fn radial_cosine_taper(r2: f64, r_mask: f64) -> f64 {
    RadialTaper::new(r_mask).eval_r2(r2)
}

#[inline(always)]
fn quantize_log10_raymarch_inv(val: f32, lo: f32, inv_span: f32) -> u8 {
    if !val.is_finite() {
        return 0;
    }
    let t = ((val - lo) * inv_span).clamp(0.0, 1.0);
    1u8.saturating_add((t * 254.0).round() as u8)
}

/// Exact `raymarch.js` quantization: `0 = empty`, `1..=255 = linear in [lo, hi]`
/// matching `dec(q, [lo, hi]) = q < 0.5 ? 0 : 10^(lo + (q - 1) * (hi - lo) / 254)`.
#[inline]
pub fn quantize_log10_raymarch(val: f32, lo: f32, hi: f32) -> u8 {
    let inv_span = 1.0 / (hi - lo).max(1e-6);
    quantize_log10_raymarch_inv(val, lo, inv_span)
}

const INV_DUST_SPAN: f32 = 1.0 / (DUST_LOG_VMAX - DUST_LOG_VMIN);

/// Exact `viewer3d.js` 3D dust quantization: `0 = empty`, `1..=254 = log10(kappa_V) in [-4.5, 1.5]`.
/// Never emits `255` (reserved sentinel for no-dust legacy cubes).
#[inline]
pub fn quantize_dust_raymarch(log_kappa_v: f32) -> u8 {
    if !log_kappa_v.is_finite() {
        return 0;
    }
    let t = ((log_kappa_v - DUST_LOG_VMIN) * INV_DUST_SPAN).clamp(0.0, 1.0);
    (1 + (t * 253.0).round() as u16).min(254) as u8
}

#[inline(always)]
fn quantize_linear_velocity_inv(v_kms: f32, cap: f32, inv_2cap: f32) -> u8 {
    if !v_kms.is_finite() {
        return 0;
    }
    let t = ((v_kms.clamp(-cap, cap) + cap) * inv_2cap).clamp(0.0, 1.0);
    1u8.saturating_add((t * 254.0).round() as u8)
}

/// Exact `raymarch.js` linear velocity quantization: `0 = empty`, `1..=255 = linear in [-v_cap, +v_cap]`.
#[inline]
pub fn quantize_linear_velocity(v_kms: f32, v_cap: f32) -> u8 {
    let cap = v_cap.max(1e-3);
    quantize_linear_velocity_inv(v_kms, cap, 1.0 / (2.0 * cap))
}

/// Compute a data-driven symmetric linear u8 velocity cap `[-v_cap, +v_cap]` in km/s from the
/// snapshot's gas velocities so cluster-scale halos (e.g. TNG-Cluster) are never clipped at ±600 km/s.
///
/// Rounds up to the nearest 50 km/s with 5% headroom (floored at 100 km/s, or 600 km/s if all velocities are 0).
pub fn data_driven_velocity_cap_kms(snapshot: &GasSnapshot) -> f64 {
    let mut max_abs = 0.0_f64;
    for i in 0..snapshot.len() {
        for v in [snapshot.vx_kms[i], snapshot.vy_kms[i], snapshot.vz_kms[i]] {
            let a = (v as f64).abs();
            if a.is_finite() && a > max_abs {
                max_abs = a;
            }
        }
    }
    if max_abs <= 0.0 {
        return 600.0;
    }
    let padded = (max_abs * 1.05).max(100.0);
    (padded / 50.0).ceil() * 50.0
}

/// Compute mass-weighted mean velocity along the component of `v_field` (`Vx`/`Vy`/`Vz`) for
/// numerically stable shifted second-moment variance calculation.
fn snapshot_mean_velocity_component(snapshot: &GasSnapshot, v_field: VolumeField) -> f64 {
    let mut sum_mv = 0.0_f64;
    let mut sum_m = 0.0_f64;
    for i in 0..snapshot.len() {
        let m = (snapshot.mass_msun[i] as f64).max(0.0);
        let v = match v_field {
            VolumeField::Vx => snapshot.vx_kms[i] as f64,
            VolumeField::Vy => snapshot.vy_kms[i] as f64,
            VolumeField::Vz => snapshot.vz_kms[i] as f64,
            _ => 0.0,
        };
        if m.is_finite() && m > 0.0 && v.is_finite() {
            sum_mv += m * v;
            sum_m += m;
        }
    }
    if sum_m > 0.0 { sum_mv / sum_m } else { 0.0 }
}

/// Combine deposited mass-weighted `<v - v_shift>` and `<(v - v_shift)^2>` into within-voxel
/// velocity dispersion `sigma = sqrt(max(0, <(v - v_shift)^2> - <v - v_shift>^2))`.
fn combine_velocity_dispersion(raw_m1: RawGasLevel, raw_m2: RawGasLevel) -> RawGasLevel {
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;
    let data: Vec<f32> = raw_m1
        .data
        .iter()
        .zip(raw_m2.data.iter())
        .map(|(&m1, &m2)| {
            if m1.is_finite() && m2.is_finite() {
                let var = (m2 as f64 - (m1 as f64) * (m1 as f64)).max(0.0);
                let sig = var.sqrt() as f32;
                if sig.is_finite() {
                    min_val = min_val.min(sig);
                    max_val = max_val.max(sig);
                }
                sig
            } else {
                f32::NAN
            }
        })
        .collect();
    RawGasLevel {
        level_index: raw_m1.level_index,
        half_width_kpc: raw_m1.half_width_kpc,
        voxel_kpc: raw_m1.voxel_kpc,
        active_cells_used: raw_m1.active_cells_used,
        min_val,
        max_val,
        data,
    }
}

/// Precompute 1D coarse-grid trilinear bracket `(i0, i1, t)` for coordinate `f = idx + 0.5`.
#[inline(always)]
fn coarse_axis_bracket(f: f64, nc: usize, scale: f64) -> (usize, usize, f64) {
    let nc_f = nc as f64;
    let c = (f * scale - 0.5).clamp(0.0, nc_f - 1.0001);
    let i0 = c.floor() as usize;
    let i1 = (i0 + 1).min(nc - 1);
    (i0, i1, c - i0 as f64)
}

/// Trilinearly sample a coarse x-fastest grid (`nc^3`) using pre-hoisted `y/z` row offsets
/// `(b00, b10, b01, b11)` and precomputed `(x0, x1, tx, ty, tz)`.
#[inline(always)]
#[allow(clippy::too_many_arguments)]
fn sample_coarse_trilinear_hoisted(
    grid: &[f64],
    b00: usize,
    b10: usize,
    b01: usize,
    b11: usize,
    x0: usize,
    x1: usize,
    tx: f64,
    ty: f64,
    tz: f64,
) -> f64 {
    let c000 = grid[b00 + x0];
    let c100 = grid[b00 + x1];
    let c010 = grid[b10 + x0];
    let c110 = grid[b10 + x1];
    let c001 = grid[b01 + x0];
    let c101 = grid[b01 + x1];
    let c011 = grid[b11 + x0];
    let c111 = grid[b11 + x1];

    let c00 = c000 + (c100 - c000) * tx;
    let c10 = c010 + (c110 - c010) * tx;
    let c01 = c001 + (c101 - c001) * tx;
    let c11 = c011 + (c111 - c011) * tx;
    let c0 = c00 + (c10 - c00) * ty;
    let c1 = c01 + (c11 - c01) * ty;
    c0 + (c1 - c0) * tz
}

/// Trilinearly sample a coarse x-fastest grid (`nc^3`) at fine voxel coordinate `(fx, fy, fz)`
/// where `fx = ix + 0.5` in `[0, n]`.
#[inline]
#[cfg(test)]
fn sample_coarse_trilinear(grid: &[f64], nc: usize, fx: f64, fy: f64, fz: f64, scale: f64) -> f64 {
    let (x0, x1, tx) = coarse_axis_bracket(fx, nc, scale);
    let (y0, y1, ty) = coarse_axis_bracket(fy, nc, scale);
    let (z0, z1, tz) = coarse_axis_bracket(fz, nc, scale);
    let nc2 = nc * nc;
    sample_coarse_trilinear_hoisted(
        grid,
        nc * y0 + nc2 * z0,
        nc * y1 + nc2 * z0,
        nc * y0 + nc2 * z1,
        nc * y1 + nc2 * z1,
        x0,
        x1,
        tx,
        ty,
        tz,
    )
}

/// Deposit gas cells into an $N^3$ voxel cube around `req.center_kpc` with half-width `req.half_width_kpc`,
/// preserving `f32::NAN` for truly empty voxels so downstream comparators and auto-stretch estimators
/// never confuse empty padding with physical signal.
/// Outputs exact WebGL2 **x-fastest** order `[ix + N * (iy + N * iz)]`.
pub fn voxelize_cube_raw(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &VolumeRequest,
) -> VolumeCube {
    voxelize_cube_raw_with(snapshot, index, req, Deposition::Fast)
}

/// [`voxelize_cube_raw`] with a selectable kernel deposition (`Exact` integrates the kernel over
/// each voxel, see [`crate::sph_deposit`]).
pub fn voxelize_cube_raw_with(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &VolumeRequest,
    deposition: Deposition,
) -> VolumeCube {
    let t0 = Instant::now();
    let n = req.resolution.clamp(8, 256);
    let hw = clamp_half_width_kpc(req.half_width_kpc);
    let z_red = req.redshift.unwrap_or(snapshot.meta.redshift);
    let raw = match deposition {
        Deposition::Fast => deposit_gas_level(
            snapshot,
            index,
            req.center_kpc,
            hw,
            n,
            req.field,
            z_red,
            1, // no spherical radial mask for arbitrary sub-box request
            req.model,
        ),
        Deposition::Exact(kernel) => deposit_gas_exact(
            snapshot,
            req.center_kpc,
            hw,
            n,
            req.field,
            z_red,
            kernel,
            req.model,
        ),
    };

    let is_emission = matches!(req.field, VolumeField::SbLine(_));
    let mut data = raw.data;
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;
    for v in &mut data {
        if v.is_finite() {
            if is_emission {
                *v = ((*v - EMISSIVITY_F32_REF_DEX) * std::f32::consts::LN_10).exp();
            }
            if *v < min_val {
                min_val = *v;
            }
            if *v > max_val {
                max_val = *v;
            }
        }
    }
    if !min_val.is_finite() {
        min_val = 0.0;
        max_val = 1.0;
    }

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    let uvb_warning = if matches!(req.field, VolumeField::SbLine(_)) {
        crate::emissivity::sb_line_warning(z_red, req.model)
    } else {
        None
    };
    VolumeCube {
        resolution: n,
        center_kpc: req.center_kpc,
        half_width_kpc: hw,
        field: req.field,
        units: req.field.units().to_string(),
        min_val,
        max_val,
        active_cells_used: raw.active_cells_used,
        elapsed_ms,
        uvb_warning,
        data,
    }
}

/// Deposit gas cells into an $N^3$ voxel cube around `req.center_kpc` with half-width `req.half_width_kpc`.
/// Outputs exact WebGL2 **x-fastest** order `[ix + N * (iy + N * iz)]`.
pub fn voxelize_cube(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &VolumeRequest,
) -> VolumeCube {
    voxelize_cube_with(snapshot, index, req, Deposition::Fast)
}

/// [`voxelize_cube`] with a selectable kernel deposition.
pub fn voxelize_cube_with(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &VolumeRequest,
    deposition: Deposition,
) -> VolumeCube {
    let mut cube = voxelize_cube_raw_with(snapshot, index, req, deposition);
    let is_emission = matches!(req.field, VolumeField::SbLine(_));
    let fill = if is_emission { 0.0 } else { cube.min_val };
    for v in &mut cube.data {
        if !v.is_finite() {
            *v = fill;
        }
    }
    if is_emission && cube.min_val > 0.0 {
        cube.min_val = 0.0;
    }
    cube
}

/// Estimate the exact 3D `(cell, voxel)` quadrature evaluation count for a [`VolumeRequest`].
pub fn estimate_exact_cube_evals(snapshot: &GasSnapshot, req: &VolumeRequest) -> u64 {
    let n = req.resolution.clamp(8, 256);
    let hw = clamp_half_width_kpc(req.half_width_kpc);
    let inv_dx = n as f64 / (2.0 * hw);
    let lo = [
        req.center_kpc[0] - hw,
        req.center_kpc[1] - hw,
        req.center_kpc[2] - hw,
    ];
    (0..snapshot.len())
        .into_par_iter()
        .map(|cid| {
            let pos = [snapshot.x_kpc[cid], snapshot.y_kpc[cid], snapshot.z_kpc[cid]];
            let g: [f64; 3] = std::array::from_fn(|k| (pos[k] as f64 - lo[k]) * inv_dx);
            let (_, h_kpc) = cell_volume_and_h_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
            );
            let h = h_kpc * inv_dx;
            if g.iter().any(|&c| !c.is_finite() || c + h < 0.0 || c - h > n as f64) {
                return 0;
            }
            crate::sph_deposit::exact_3d_voxel_evals(g, h, n)
        })
        .reduce(|| 0u64, u64::saturating_add)
}

/// [`voxelize_cube_with`] with pre-flight exact work-budget enforcement (returns `Err` when an
/// exact request exceeds [`crate::sph_deposit::DEFAULT_EXACT_3D_EVAL_BUDGET`]).
pub fn try_voxelize_cube_with(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &VolumeRequest,
    deposition: Deposition,
) -> Result<VolumeCube, String> {
    if matches!(deposition, Deposition::Exact(_)) {
        let evals = estimate_exact_cube_evals(snapshot, req);
        crate::sph_deposit::check_exact_3d_budget(
            evals,
            crate::sph_deposit::DEFAULT_EXACT_3D_EVAL_BUDGET,
        )?;
    }
    Ok(voxelize_cube_with(snapshot, index, req, deposition))
}

/// Request parameters for 5-level concentric nested voxelization in `raymarch.js` (`tng50-viz/2`) format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultilevelVolumeRequest {
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    /// Voxel grid dimension `N` per level (default `128`, high-res `256`, clamped `16..=256`).
    pub resolution: usize,
    pub field: VolumeField,
    pub redshift: Option<f64>,
    /// CLOUDY grid for ion fields (the default model, `c23-fg20`, when omitted).
    #[serde(default)]
    pub model: crate::ionization::IonizationModel,
}

/// Single concentric level (`L0..L4` or `S0..S4`) in `raymarch.js` exact quantized `u8` / `RGBA8` format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultilevelLevel {
    pub level_index: usize,
    pub label: String,
    pub half_width_kpc: f64,
    pub voxel_kpc: f64,
    pub lo: f32,
    pub hi: f32,
    pub active_cells_used: usize,
    pub non_empty_voxels: usize,
    pub byte_length: usize,
    /// Flat **x-fastest** `[ix + N * (iy + N * iz)]` (`N^3` bytes for gas, `4 * N^3` RGBA8 `(i,r,g,dust)` for `stars_gri`).
    #[serde(skip_serializing)]
    pub data: Vec<u8>,
}

/// 5-level concentric nested volume (`L0..L4` / `S0..S4`) for `raymarch.js`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultilevelVolume {
    pub resolution: usize,
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    pub field: VolumeField,
    pub field_name: String,
    pub units: String,
    /// `1` for scalar gas `uint8`, `4` for `stars_gri` `RGBA8`.
    pub channels: usize,
    /// Shared log10 quantization lower bound (`q = 1 -> 10^lo`).
    pub lo: f32,
    /// Shared log10 quantization upper bound (`q = 255 -> 10^hi`).
    pub hi: f32,
    pub elapsed_ms: f64,
    pub levels: Vec<MultilevelLevel>,
}

impl MultilevelVolume {
    /// Concatenate `[L0 | L1 | L2 | L3 | L4]` raw bytes for single-request HTTP binary streaming.
    pub fn to_concatenated_bytes(&self) -> Vec<u8> {
        let total: usize = self.levels.iter().map(|l| l.data.len()).sum();
        let mut out = Vec::with_capacity(total);
        for lvl in &self.levels {
            out.extend_from_slice(&lvl.data);
        }
        out
    }

    /// Consume each level's byte buffer while concatenating `[L0 | L1 | L2 | L3 | L4]`,
    /// freeing per-level buffers incrementally to reduce peak memory on high-res requests.
    pub fn take_concatenated_bytes(&mut self) -> Vec<u8> {
        let total: usize = self.levels.iter().map(|l| l.data.len()).sum();
        let mut out = Vec::with_capacity(total);
        for lvl in &mut self.levels {
            let data = std::mem::take(&mut lvl.data);
            out.extend_from_slice(&data);
        }
        out
    }
}

struct RawGasLevel {
    level_index: usize,
    half_width_kpc: f64,
    voxel_kpc: f64,
    active_cells_used: usize,
    min_val: f32,
    max_val: f32,
    /// Flat x-fastest `[ix + n * (iy + n * iz)]`, NaN where empty.
    data: Vec<f32>,
}

struct ActiveGasCell {
    gx: f32,
    gy: f32,
    gz: f32,
    rad_vox: f32,
    inv_rad_vox: f32,
    /// Pre-multiplied `num * weight_scale`.
    num_w: f64,
    /// Pre-multiplied `den * weight_scale`.
    den_w: f64,
    ix0: usize,
    ix1: usize,
    iy0: usize,
    iy1: usize,
    iz0: usize,
    iz1: usize,
}

/// Build a contiguous flat CSR z-slice index `(offsets, indices)` for `cells` over `0..n_slices`,
/// avoiding `n_slices` separate `Vec` reallocations and improving L1/L2 locality during deposition.
fn build_slice_csr<T>(
    items: &[T],
    n_slices: usize,
    z_range: impl Fn(&T) -> (usize, usize),
) -> (Vec<usize>, Vec<usize>) {
    let mut offsets = vec![0usize; n_slices + 1];
    for item in items {
        let (iz0, iz1) = z_range(item);
        for iz in iz0..=iz1 {
            offsets[iz + 1] += 1;
        }
    }
    for iz in 0..n_slices {
        offsets[iz + 1] += offsets[iz];
    }
    let total = offsets[n_slices];
    let mut indices = vec![0usize; total];
    let mut cursor = offsets[..n_slices].to_vec();
    for (idx, item) in items.iter().enumerate() {
        let (iz0, iz1) = z_range(item);
        for slot in &mut cursor[iz0..=iz1] {
            let pos = *slot;
            indices[pos] = idx;
            *slot = pos + 1;
        }
    }
    (offsets, indices)
}

fn build_z_csr(cells: &[ActiveGasCell], n_slices: usize) -> (Vec<usize>, Vec<usize>) {
    build_slice_csr(cells, n_slices, |c| (c.iz0, c.iz1))
}

struct ActiveGridCell {
    x0: f64,
    x1: f64,
    y0: f64,
    y1: f64,
    z0: f64,
    z1: f64,
    /// Pre-multiplied value per unit voxel-space overlap volume (`val_lin` for extensive fields,
    /// `mass_per_vox * val_lin` for intensive fields).
    num_per_vox: f64,
    /// Mass per unit voxel-space overlap volume (`0.0` for extensive fields).
    den_per_vox: f64,
    ix0: usize,
    ix1: usize,
    iy0: usize,
    iy1: usize,
    iz0: usize,
    iz1: usize,
}

fn build_grid_z_csr(cells: &[ActiveGridCell], n_slices: usize) -> (Vec<usize>, Vec<usize>) {
    let mut offsets = vec![0usize; n_slices + 1];
    for c in cells {
        for iz in c.iz0..=c.iz1 {
            offsets[iz + 1] += 1;
        }
    }
    for iz in 0..n_slices {
        offsets[iz + 1] += offsets[iz];
    }
    let total = offsets[n_slices];
    let mut indices = vec![0usize; total];
    let mut cursor = offsets[..n_slices].to_vec();
    for (idx, c) in cells.iter().enumerate() {
        for slot in &mut cursor[c.iz0..=c.iz1] {
            let pos = *slot;
            indices[pos] = idx;
            *slot = pos + 1;
        }
    }
    (offsets, indices)
}

/// Exact separable cube-voxel overlap deposition for Cartesian/AMR grid cells (`Enzo`, `Ramses`,
/// `AthenaPP`). Avoids the M4 spherical kernel ripple (24% at `h = 1.24 dx`) and the `nc = n/4`
/// coarse lattice without modifying `snapshot.hsml_kpc` (which `raycast.rs` reads for spectra).
#[allow(clippy::too_many_arguments)]
fn deposit_gas_level_cartesian_grid(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    n: usize,
    field: VolumeField,
    redshift: f64,
    level_index: usize,
    model: crate::ionization::IonizationModel,
    vel_moment: Option<(f64, bool)>,
) -> RawGasLevel {
    let n2 = n * n;
    let total_voxels = n * n2;
    let hw = clamp_half_width_kpc(half_width_kpc);
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_dx = 1.0 / cell_size;

    let min_x = center_kpc[0] - hw;
    let min_y = center_kpc[1] - hw;
    let min_z = center_kpc[2] - hw;

    let is_extensive = field.is_extensive_density();
    let is_vel = field.is_linear_velocity();
    let apply_radial_mask = level_index == 0;

    let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + (index.max_hsml_kpc * 2.5).max(hw as f32 * 0.25);
    let candidate_ids = index.within_radius(
        [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
        cull_radius,
    );

    let n_max = (n - 1) as isize;
    let nf = n as f64;
    let cloudy_lut = match field {
        VolumeField::Ion(ion) => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift, model, &[ion],
        )),
        _ => None,
    };
    let hsml_is_dx = cartesian_hsml_is_dx_with_index(snapshot, Some(index));

    let grid_cells: Vec<ActiveGridCell> = candidate_ids
        .par_iter()
        .filter_map(|&cid| {
            // Recover exact cubic cell volume dx^3 under both hsml conventions:
            // hsml^3 for uniform grids storing hsml == dx (Well AthenaPP bundles) or
            // (pi/6) * hsml^3 for amr_cells_from_yt sphere-equivalent hsml > 1.001e-3 kpc
            // (immune to nh_cm3 clamping in ultra-low-density voids).
            let vol_kpc3 = cartesian_cell_volume_kpc3(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
                hsml_is_dx,
            );
            if !(vol_kpc3.is_finite() && vol_kpc3 > 0.0) {
                return None;
            }
            let side_vox = vol_kpc3.cbrt() * inv_dx;
            let half_vox = 0.5 * side_vox;
            if !(half_vox.is_finite() && half_vox > 0.0) {
                return None;
            }

            let gx = (snapshot.x_kpc[cid] as f64 - min_x) * inv_dx;
            let gy = (snapshot.y_kpc[cid] as f64 - min_y) * inv_dx;
            let gz = (snapshot.z_kpc[cid] as f64 - min_z) * inv_dx;
            let x0 = gx - half_vox;
            let x1 = gx + half_vox;
            let y0 = gy - half_vox;
            let y1 = gy + half_vox;
            let z0 = gz - half_vox;
            let z1 = gz + half_vox;
            if x1 <= 0.0 || x0 >= nf || y1 <= 0.0 || y0 >= nf || z1 <= 0.0 || z0 >= nf {
                return None;
            }

            let ix0 = (x0.floor() as isize).clamp(0, n_max) as usize;
            let ix1 = ((x1.ceil() as isize) - 1).clamp(0, n_max) as usize;
            let iy0 = (y0.floor() as isize).clamp(0, n_max) as usize;
            let iy1 = ((y1.ceil() as isize) - 1).clamp(0, n_max) as usize;
            let iz0 = (z0.floor() as isize).clamp(0, n_max) as usize;
            let iz1 = ((z1.ceil() as isize) - 1).clamp(0, n_max) as usize;
            if ix0 > ix1 || iy0 > iy1 || iz0 > iz1 {
                return None;
            }

            let raw_val = evaluate_cell_linear_snapshot_with_lut_inner(
                field,
                snapshot,
                cid,
                redshift,
                cloudy_lut.as_ref(),
                Some(hsml_is_dx),
            );
            let val_lin = match vel_moment {
                Some((shift, false)) => raw_val - shift,
                Some((shift, true)) => {
                    let d = raw_val - shift;
                    d * d
                }
                None => raw_val,
            };
            if !val_lin.is_finite() || (is_extensive && val_lin <= 0.0) {
                return None;
            }

            let (num_per_vox, den_per_vox) = if is_extensive {
                (val_lin, 0.0)
            } else {
                let m = (snapshot.mass_msun[cid] as f64).max(1.0);
                let cell_vox_vol = (side_vox * side_vox * side_vox).max(1e-30);
                let m_per_vox = m / cell_vox_vol;
                (m_per_vox * val_lin, m_per_vox)
            };

            Some(ActiveGridCell {
                x0,
                x1,
                y0,
                y1,
                z0,
                z1,
                num_per_vox,
                den_per_vox,
                ix0,
                ix1,
                iy0,
                iy1,
                iz0,
                iz1,
            })
        })
        .collect();

    let active_cells_used = grid_cells.len();
    let (z_offsets, z_indices) = build_grid_z_csr(&grid_cells, n);

    let half_n = 0.5 * n as f64;
    let taper_cfg = RadialTaper::new(half_n);
    let mut data = vec![f32::NAN; total_voxels];

    let (min_val, max_val) = data
        .par_chunks_mut(n2)
        .enumerate()
        .map_init(
            || {
                (
                    vec![0.0_f64; n2],
                    if is_extensive {
                        Vec::new()
                    } else {
                        vec![0.0_f64; n2]
                    },
                )
            },
            |(num_slab, den_slab), (iz, slab)| {
                num_slab.fill(0.0);
                if !is_extensive {
                    den_slab.fill(0.0);
                }
                let z_lo = iz as f64;
                let z_hi = (iz + 1) as f64;
                let z_bucket = &z_indices[z_offsets[iz]..z_offsets[iz + 1]];

                if is_extensive {
                    for &a_idx in z_bucket {
                        let c = &grid_cells[a_idx];
                        let oz = (c.z1.min(z_hi) - c.z0.max(z_lo)).max(0.0);
                        if oz <= 0.0 {
                            continue;
                        }
                        let ox_first =
                            (c.x1.min((c.ix0 + 1) as f64) - c.x0.max(c.ix0 as f64)).max(0.0);
                        let ox_last = if c.ix1 > c.ix0 {
                            (c.x1.min((c.ix1 + 1) as f64) - c.x0.max(c.ix1 as f64)).max(0.0)
                        } else {
                            0.0
                        };
                        let n_z = c.num_per_vox * oz;
                        for iy in c.iy0..=c.iy1 {
                            let oy =
                                (c.y1.min((iy + 1) as f64) - c.y0.max(iy as f64)).max(0.0);
                            if oy <= 0.0 {
                                continue;
                            }
                            let n_yz = n_z * oy;
                            let row = &mut num_slab[iy * n..iy * n + n];
                            if c.ix0 == c.ix1 {
                                row[c.ix0] += n_yz * ox_first;
                            } else {
                                row[c.ix0] += n_yz * ox_first;
                                for v in &mut row[c.ix0 + 1..c.ix1] {
                                    *v += n_yz;
                                }
                                row[c.ix1] += n_yz * ox_last;
                            }
                        }
                    }
                } else {
                    for &a_idx in z_bucket {
                        let c = &grid_cells[a_idx];
                        let oz = (c.z1.min(z_hi) - c.z0.max(z_lo)).max(0.0);
                        if oz <= 0.0 {
                            continue;
                        }
                        let ox_first =
                            (c.x1.min((c.ix0 + 1) as f64) - c.x0.max(c.ix0 as f64)).max(0.0);
                        let ox_last = if c.ix1 > c.ix0 {
                            (c.x1.min((c.ix1 + 1) as f64) - c.x0.max(c.ix1 as f64)).max(0.0)
                        } else {
                            0.0
                        };
                        let n_z = c.num_per_vox * oz;
                        let d_z = c.den_per_vox * oz;
                        for iy in c.iy0..=c.iy1 {
                            let oy =
                                (c.y1.min((iy + 1) as f64) - c.y0.max(iy as f64)).max(0.0);
                            if oy <= 0.0 {
                                continue;
                            }
                            let n_yz = n_z * oy;
                            let d_yz = d_z * oy;
                            let row_n = &mut num_slab[iy * n..iy * n + n];
                            let row_d = &mut den_slab[iy * n..iy * n + n];
                            if c.ix0 == c.ix1 {
                                row_n[c.ix0] += n_yz * ox_first;
                                row_d[c.ix0] += d_yz * ox_first;
                            } else {
                                row_n[c.ix0] += n_yz * ox_first;
                                row_d[c.ix0] += d_yz * ox_first;
                                for ix in (c.ix0 + 1)..c.ix1 {
                                    row_n[ix] += n_yz;
                                    row_d[ix] += d_yz;
                                }
                                row_n[c.ix1] += n_yz * ox_last;
                                row_d[c.ix1] += d_yz * ox_last;
                            }
                        }
                    }
                }

                let dz_c = (iz as f64 + 0.5) - half_n;
                let dz_c2 = dz_c * dz_c;
                let mut slab_min = f32::INFINITY;
                let mut slab_max = f32::NEG_INFINITY;
                if apply_radial_mask && dz_c2 >= taper_cfg.r_mask2 {
                    return (slab_min, slab_max);
                }

                for iy in 0..n {
                    let dy_c = (iy as f64 + 0.5) - half_n;
                    let dyz_c2 = dz_c2 + dy_c * dy_c;
                    if apply_radial_mask && dyz_c2 >= taper_cfg.r_mask2 {
                        continue;
                    }
                    let row_off = iy * n;
                    for ix in 0..n {
                        let taper = if apply_radial_mask {
                            let dx_c = (ix as f64 + 0.5) - half_n;
                            taper_cfg.eval_r2(dyz_c2 + dx_c * dx_c)
                        } else {
                            1.0
                        };
                        if taper <= 0.0 {
                            continue;
                        }
                        let idx = row_off + ix;
                        let out_val = if is_extensive {
                            let val = num_slab[idx] * taper;
                            if val > 1e-55 && val.is_finite() {
                                Some(val.log10() as f32)
                            } else {
                                None
                            }
                        } else if den_slab[idx] > 0.0 {
                            let mean = num_slab[idx] / den_slab[idx];
                            if is_vel {
                                let v = mean * taper;
                                if v.is_finite() {
                                    Some(v as f32)
                                } else {
                                    None
                                }
                            } else if mean > 1e-55 && mean.is_finite() {
                                Some(mean.log10() as f32)
                            } else {
                                None
                            }
                        } else {
                            None
                        };
                        if let Some(v) = out_val {
                            slab[idx] = v;
                            if v.is_finite() {
                                if v < slab_min {
                                    slab_min = v;
                                }
                                if v > slab_max {
                                    slab_max = v;
                                }
                            }
                        }
                    }
                }
                (slab_min, slab_max)
            },
        )
        .reduce(
            || (f32::INFINITY, f32::NEG_INFINITY),
            |(mn1, mx1), (mn2, mx2)| (mn1.min(mn2), mx1.max(mx2)),
        );

    RawGasLevel {
        level_index,
        half_width_kpc: hw,
        voxel_kpc: cell_size,
        active_cells_used,
        min_val,
        max_val,
        data,
    }
}

#[allow(clippy::too_many_arguments)]
fn deposit_gas_level(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    n: usize,
    field: VolumeField,
    redshift: f64,
    level_index: usize,
    model: crate::ionization::IonizationModel,
) -> RawGasLevel {
    if let Some(v_field) = field.velocity_dispersion_component() {
        let v_shift = snapshot_mean_velocity_component(snapshot, v_field);
        let raw_m1 = deposit_gas_level_inner(
            snapshot,
            index,
            center_kpc,
            half_width_kpc,
            n,
            v_field,
            redshift,
            level_index,
            model,
            Some((v_shift, false)),
        );
        let raw_m2 = deposit_gas_level_inner(
            snapshot,
            index,
            center_kpc,
            half_width_kpc,
            n,
            v_field,
            redshift,
            level_index,
            model,
            Some((v_shift, true)),
        );
        return combine_velocity_dispersion(raw_m1, raw_m2);
    }
    deposit_gas_level_inner(
        snapshot,
        index,
        center_kpc,
        half_width_kpc,
        n,
        field,
        redshift,
        level_index,
        model,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn deposit_gas_level_inner(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    n: usize,
    field: VolumeField,
    redshift: f64,
    level_index: usize,
    model: crate::ionization::IonizationModel,
    vel_moment: Option<(f64, bool)>,
) -> RawGasLevel {
    if snapshot.meta.format.is_cartesian_grid() {
        return deposit_gas_level_cartesian_grid(
            snapshot,
            index,
            center_kpc,
            half_width_kpc,
            n,
            field,
            redshift,
            level_index,
            model,
            vel_moment,
        );
    }
    let n2 = n * n;
    let total_voxels = n * n2;
    let hw = clamp_half_width_kpc(half_width_kpc);
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_dx = 1.0 / cell_size;
    let v_vox_kpc3 = cell_size * cell_size * cell_size;

    let min_x = center_kpc[0] - hw;
    let min_y = center_kpc[1] - hw;
    let min_z = center_kpc[2] - hw;

    let is_extensive = field.is_extensive_density();
    let is_vel = field.is_linear_velocity();
    let apply_radial_mask = level_index == 0;

    let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + (index.max_hsml_kpc * 2.5).max(hw as f32 * 0.25);
    let candidate_ids = index.within_radius(
        [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
        cull_radius,
    );

    let n_max = (n - 1) as isize;
    let nc = (n / 4).max(16).min(n);
    let nc_max = (nc - 1) as isize;
    let coarse_scale = nc as f64 / n as f64;
    let coarse_v_vox_kpc3 = v_vox_kpc3 / (coarse_scale * coarse_scale * coarse_scale);

    let cloudy_lut = match field {
        VolumeField::Ion(ion) => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift, model, &[ion],
        )),
        _ => None,
    };

    // Split candidates directly into fine cells (rad_vox <= 16) and large halo cells (rad_vox > 16)
    // via parallel fold/reduce (eliminates intermediate Vec<(bool, ActiveGasCell)> double-copy).
    let (fine_cells, coarse_cells): (Vec<ActiveGasCell>, Vec<ActiveGasCell>) = candidate_ids
        .par_iter()
        .fold(
            || (Vec::new(), Vec::new()),
            |mut acc, &cid| {
                let gx = ((snapshot.x_kpc[cid] as f64 - min_x) * inv_dx) as f32;
                let gy = ((snapshot.y_kpc[cid] as f64 - min_y) * inv_dx) as f32;
                let gz = ((snapshot.z_kpc[cid] as f64 - min_z) * inv_dx) as f32;

                let (vol_kpc3, h_kpc) = cell_volume_and_h_kpc(
                    snapshot.mass_msun[cid],
                    snapshot.nh_cm3[cid],
                    snapshot.hsml_kpc[cid],
                );
                let raw_rad_vox = ((h_kpc * inv_dx) as f32).max(GAS_H_MIN_VOX);

                if !gx.is_finite()
                    || !gy.is_finite()
                    || !gz.is_finite()
                    || !raw_rad_vox.is_finite()
                    || gx + raw_rad_vox < 0.0
                    || gx - raw_rad_vox >= n as f32
                    || gy + raw_rad_vox < 0.0
                    || gy - raw_rad_vox >= n as f32
                    || gz + raw_rad_vox < 0.0
                    || gz - raw_rad_vox >= n as f32
                {
                    return acc;
                }

                let raw_val = evaluate_cell_linear_snapshot_with_lut(
                    field,
                    snapshot,
                    cid,
                    redshift,
                    cloudy_lut.as_ref(),
                );
                let val_lin = match vel_moment {
                    Some((shift, false)) => raw_val - shift,
                    Some((shift, true)) => {
                        let d = raw_val - shift;
                        d * d
                    }
                    None => raw_val,
                };
                if !val_lin.is_finite() {
                    return acc;
                }
                if is_extensive && val_lin <= 0.0 {
                    return acc;
                }

                let (num, den) = if is_extensive {
                    (val_lin * vol_kpc3, 1.0)
                } else {
                    let m = (snapshot.mass_msun[cid] as f64).max(1.0);
                    (m * val_lin, m)
                };

                if raw_rad_vox <= K_MAX_VOX {
                    let r_f64 = raw_rad_vox as f64;
                    let weight_scale = M4_3D_NORM / (r_f64 * r_f64 * r_f64);
                    let ix0 = (gx - raw_rad_vox).floor().max(0.0) as usize;
                    let ix1 = ((gx + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                    let iy0 = (gy - raw_rad_vox).floor().max(0.0) as usize;
                    let iy1 = ((gy + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                    let iz0 = (gz - raw_rad_vox).floor().max(0.0) as usize;
                    let iz1 = ((gz + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                    if ix0 > ix1 || iy0 > iy1 || iz0 > iz1 {
                        return acc;
                    }
                    acc.0.push(ActiveGasCell {
                        gx,
                        gy,
                        gz,
                        rad_vox: raw_rad_vox,
                        inv_rad_vox: 1.0 / raw_rad_vox,
                        num_w: num * weight_scale,
                        den_w: den * weight_scale,
                        ix0,
                        ix1,
                        iy0,
                        iy1,
                        iz0,
                        iz1,
                    });
                } else {
                    // Large diffuse halo cell -> deposit on coarse nc^3 lattice and prolongate.
                    // Keep the full physical radius (`>= 1.5`, never capped at `nc`) for kernel
                    // evaluation and normalization (`inv_rad_vox`, `weight_scale`); only clamp the
                    // iteration bounds to `[0, nc_max]` so cells whose M4 kernel spans the whole
                    // zoom cube are deposited with exact weights rather than distorted or dropped.
                    let cgx = (gx as f64 * coarse_scale) as f32;
                    let cgy = (gy as f64 * coarse_scale) as f32;
                    let cgz = (gz as f64 * coarse_scale) as f32;
                    let crad = ((raw_rad_vox as f64 * coarse_scale) as f32).max(1.5);
                    if !(cgx.is_finite() && cgy.is_finite() && cgz.is_finite() && crad.is_finite())
                    {
                        return acc;
                    }
                    let r_f64 = crad as f64;
                    let weight_scale = M4_3D_NORM / (r_f64 * r_f64 * r_f64);
                    let ix0 = (cgx - crad).floor().max(0.0) as usize;
                    let ix1 = ((cgx + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iy0 = (cgy - crad).floor().max(0.0) as usize;
                    let iy1 = ((cgy + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iz0 = (cgz - crad).floor().max(0.0) as usize;
                    let iz1 = ((cgz + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    if ix0 > ix1 || iy0 > iy1 || iz0 > iz1 {
                        return acc;
                    }
                    acc.1.push(ActiveGasCell {
                        gx: cgx,
                        gy: cgy,
                        gz: cgz,
                        rad_vox: crad,
                        inv_rad_vox: 1.0 / crad,
                        num_w: num * weight_scale,
                        den_w: den * weight_scale,
                        ix0,
                        ix1,
                        iy0,
                        iy1,
                        iz0,
                        iz1,
                    });
                }
                acc
            },
        )
        .reduce(
            || (Vec::new(), Vec::new()),
            |mut a, mut b| {
                if a.0.len() < b.0.len() {
                    std::mem::swap(&mut a.0, &mut b.0);
                }
                a.0.extend(b.0);
                if a.1.len() < b.1.len() {
                    std::mem::swap(&mut a.1, &mut b.1);
                }
                a.1.extend(b.1);
                a
            },
        );
    let active_cells_used = fine_cells.len() + coarse_cells.len();

    // 1. Deposit coarse cells on nc^3 x-fastest grid (if any) using flat CSR z-buckets
    let (coarse_num, coarse_den) = if !coarse_cells.is_empty() {
        let nc2 = nc * nc;
        let (c_offsets, c_indices) = build_z_csr(&coarse_cells, nc);
        let mut c_num = vec![0.0_f64; nc * nc2];
        let mut c_den = if is_extensive {
            Vec::new()
        } else {
            vec![0.0_f64; nc * nc2]
        };
        if is_extensive {
            let inv_cv = 1.0 / coarse_v_vox_kpc3;
            c_num
                .par_chunks_mut(nc2)
                .enumerate()
                .for_each(|(iz, num_slab)| {
                    let fz = iz as f32 + 0.5;
                    let mut qx2_buf = [0.0_f32; 68];
                    for &a_idx in &c_indices[c_offsets[iz]..c_offsets[iz + 1]] {
                        let c = &coarse_cells[a_idx];
                        let inv_r = c.inv_rad_vox;
                        let qz = (fz - c.gz) * inv_r;
                        let qz2 = qz * qz;
                        if qz2 >= 1.0 {
                            continue;
                        }
                        let num_w = c.num_w;
                        let x_len = (c.ix1 - c.ix0 + 1).min(qx2_buf.len());
                        for (k, slot) in qx2_buf.iter_mut().enumerate().take(x_len) {
                            let qx = (((c.ix0 + k) as f32 + 0.5) - c.gx) * inv_r;
                            *slot = qx * qx;
                        }
                        for iy in c.iy0..=c.iy1 {
                            let qy = ((iy as f32 + 0.5) - c.gy) * inv_r;
                            let qyz2 = qz2 + qy * qy;
                            if qyz2 >= 1.0 {
                                continue;
                            }
                            let dx_lim = (1.0 - qyz2).sqrt() * c.rad_vox;
                            let Some((ix_lo, ix_hi)) = clamp_x_span(c.gx, dx_lim, c.ix0, c.ix1) else {
                                continue;
                            };
                            let row = &mut num_slab[iy * nc..iy * nc + nc];
                            for ix in ix_lo..=ix_hi {
                                let qx2 = if ix - c.ix0 < x_len {
                                    qx2_buf[ix - c.ix0]
                                } else {
                                    let qx = ((ix as f32 + 0.5) - c.gx) * inv_r;
                                    qx * qx
                                };
                                let q2 = qyz2 + qx2;
                                if q2 < 1.0 {
                                    row[ix] += num_w * sph_m4_from_q2_fast(q2) as f64;
                                }
                            }
                        }
                    }
                    for v in num_slab.iter_mut() {
                        *v *= inv_cv;
                    }
                });
            (Some(c_num), None)
        } else {
            c_num
                .par_chunks_mut(nc2)
                .zip(c_den.par_chunks_mut(nc2))
                .enumerate()
                .for_each(|(iz, (num_slab, den_slab))| {
                    let fz = iz as f32 + 0.5;
                    let mut qx2_buf = [0.0_f32; 68];
                    for &a_idx in &c_indices[c_offsets[iz]..c_offsets[iz + 1]] {
                        let c = &coarse_cells[a_idx];
                        let inv_r = c.inv_rad_vox;
                        let qz = (fz - c.gz) * inv_r;
                        let qz2 = qz * qz;
                        if qz2 >= 1.0 {
                            continue;
                        }
                        let num_w = c.num_w;
                        let den_w = c.den_w;
                        let x_len = (c.ix1 - c.ix0 + 1).min(qx2_buf.len());
                        for (k, slot) in qx2_buf.iter_mut().enumerate().take(x_len) {
                            let qx = (((c.ix0 + k) as f32 + 0.5) - c.gx) * inv_r;
                            *slot = qx * qx;
                        }
                        for iy in c.iy0..=c.iy1 {
                            let qy = ((iy as f32 + 0.5) - c.gy) * inv_r;
                            let qyz2 = qz2 + qy * qy;
                            if qyz2 >= 1.0 {
                                continue;
                            }
                            let dx_lim = (1.0 - qyz2).sqrt() * c.rad_vox;
                            let Some((ix_lo, ix_hi)) = clamp_x_span(c.gx, dx_lim, c.ix0, c.ix1) else {
                                continue;
                            };
                            let row_n = &mut num_slab[iy * nc..iy * nc + nc];
                            let row_d = &mut den_slab[iy * nc..iy * nc + nc];
                            for ix in ix_lo..=ix_hi {
                                let qx2 = if ix - c.ix0 < x_len {
                                    qx2_buf[ix - c.ix0]
                                } else {
                                    let qx = ((ix as f32 + 0.5) - c.gx) * inv_r;
                                    qx * qx
                                };
                                let q2 = qyz2 + qx2;
                                if q2 < 1.0 {
                                    let w = sph_m4_from_q2_fast(q2) as f64;
                                    row_n[ix] += num_w * w;
                                    row_d[ix] += den_w * w;
                                }
                            }
                        }
                    }
                });
            (Some(c_num), Some(c_den))
        }
    } else {
        (None, None)
    };

    // 2. Bucket fine cells by iz slice in contiguous flat CSR for lock-free x-fastest parallel
    //    deposition with thread-local reusable slabs (zero per-slice heap allocations),
    //    precomputed 1D squared offsets & branchless SIMD M4 inner loops
    let (z_offsets, z_indices) = build_z_csr(&fine_cells, n);

    let inv_v_vox = 1.0 / v_vox_kpc3;
    let half_n = 0.5 * n as f64;
    let taper_cfg = RadialTaper::new(half_n);
    let nc2 = nc * nc;
    let vol_ratio = coarse_scale * coarse_scale * coarse_scale;
    // Precompute 1D x-axis trilinear brackets once (<= 256 entries) when coarse cells exist.
    let coarse_x_lut: Vec<(usize, usize, f64)> = if coarse_num.is_some() {
        (0..n)
            .map(|ix| coarse_axis_bracket(ix as f64 + 0.5, nc, coarse_scale))
            .collect()
    } else {
        Vec::new()
    };

    let mut data = vec![f32::NAN; total_voxels];
    let (min_val, max_val) = data
        .par_chunks_mut(n2)
        .enumerate()
        .map_init(
            || {
                (
                    vec![0.0_f64; n2],
                    if is_extensive {
                        Vec::new()
                    } else {
                        vec![0.0_f64; n2]
                    },
                )
            },
            |(num_slab, den_slab), (iz, slab)| {
                num_slab.fill(0.0);
                if !is_extensive {
                    den_slab.fill(0.0);
                }
                let fz = iz as f32 + 0.5;
                let mut qx2_buf = [0.0_f32; 36];
                let z_bucket = &z_indices[z_offsets[iz]..z_offsets[iz + 1]];

                if is_extensive {
                    for &a_idx in z_bucket {
                        let c = &fine_cells[a_idx];
                        let inv_r = c.inv_rad_vox;
                        let qz = (fz - c.gz) * inv_r;
                        let qz2 = qz * qz;
                        if qz2 >= 1.0 {
                            continue;
                        }
                        let num_w = c.num_w;
                        let x_len = (c.ix1 - c.ix0 + 1).min(qx2_buf.len());
                        for (k, slot) in qx2_buf.iter_mut().enumerate().take(x_len) {
                            let qx = (((c.ix0 + k) as f32 + 0.5) - c.gx) * inv_r;
                            *slot = qx * qx;
                        }
                        for iy in c.iy0..=c.iy1 {
                            let qy = ((iy as f32 + 0.5) - c.gy) * inv_r;
                            let qyz2 = qz2 + qy * qy;
                            if qyz2 >= 1.0 {
                                continue;
                            }
                            let dx_lim = (1.0 - qyz2).sqrt() * c.rad_vox;
                            let Some((ix_lo, ix_hi)) = clamp_x_span(c.gx, dx_lim, c.ix0, c.ix1) else {
                                continue;
                            };
                            let row = &mut num_slab[iy * n..iy * n + n];
                            let qx_off = ix_lo - c.ix0;
                            let span = ix_hi - ix_lo + 1;
                            let row_slice = &mut row[ix_lo..=ix_hi];
                            let qx_slice = &qx2_buf[qx_off..qx_off + span];
                            for j in 0..span {
                                let q2 = (qyz2 + qx_slice[j]).min(1.0);
                                row_slice[j] += num_w * sph_m4_from_q2_fast(q2) as f64;
                            }
                        }
                    }
                } else {
                    for &a_idx in z_bucket {
                        let c = &fine_cells[a_idx];
                        let inv_r = c.inv_rad_vox;
                        let qz = (fz - c.gz) * inv_r;
                        let qz2 = qz * qz;
                        if qz2 >= 1.0 {
                            continue;
                        }
                        let num_w = c.num_w;
                        let den_w = c.den_w;
                        let x_len = (c.ix1 - c.ix0 + 1).min(qx2_buf.len());
                        for (k, slot) in qx2_buf.iter_mut().enumerate().take(x_len) {
                            let qx = (((c.ix0 + k) as f32 + 0.5) - c.gx) * inv_r;
                            *slot = qx * qx;
                        }
                        for iy in c.iy0..=c.iy1 {
                            let qy = ((iy as f32 + 0.5) - c.gy) * inv_r;
                            let qyz2 = qz2 + qy * qy;
                            if qyz2 >= 1.0 {
                                continue;
                            }
                            let dx_lim = (1.0 - qyz2).sqrt() * c.rad_vox;
                            let Some((ix_lo, ix_hi)) = clamp_x_span(c.gx, dx_lim, c.ix0, c.ix1) else {
                                continue;
                            };
                            let row_n = &mut num_slab[iy * n + ix_lo..=iy * n + ix_hi];
                            let row_d = &mut den_slab[iy * n + ix_lo..=iy * n + ix_hi];
                            let qx_off = ix_lo - c.ix0;
                            let span = ix_hi - ix_lo + 1;
                            let qx_slice = &qx2_buf[qx_off..qx_off + span];
                            for j in 0..span {
                                let q2 = (qyz2 + qx_slice[j]).min(1.0);
                                let w = sph_m4_from_q2_fast(q2) as f64;
                                row_n[j] += num_w * w;
                                row_d[j] += den_w * w;
                            }
                        }
                    }
                }

                let dz_c = (iz as f64 + 0.5) - half_n;
                let dz_c2 = dz_c * dz_c;
                let mut slab_min = f32::INFINITY;
                let mut slab_max = f32::NEG_INFINITY;
                if apply_radial_mask && dz_c2 >= taper_cfg.r_mask2 {
                    return (slab_min, slab_max);
                }

                let (z0, z1, tz) = if coarse_num.is_some() {
                    coarse_axis_bracket(iz as f64 + 0.5, nc, coarse_scale)
                } else {
                    (0, 0, 0.0)
                };
                let z0_off = nc2 * z0;
                let z1_off = nc2 * z1;

                for iy in 0..n {
                    let dy_c = (iy as f64 + 0.5) - half_n;
                    let dyz_c2 = dz_c2 + dy_c * dy_c;
                    if apply_radial_mask && dyz_c2 >= taper_cfg.r_mask2 {
                        continue;
                    }
                    let (b00, b10, b01, b11, ty) = if coarse_num.is_some() {
                        let (y0, y1, ty) = coarse_axis_bracket(iy as f64 + 0.5, nc, coarse_scale);
                        let y0_off = nc * y0;
                        let y1_off = nc * y1;
                        (
                            z0_off + y0_off,
                            z0_off + y1_off,
                            z1_off + y0_off,
                            z1_off + y1_off,
                            ty,
                        )
                    } else {
                        (0, 0, 0, 0, 0.0)
                    };
                    let row_off = iy * n;
                    #[allow(clippy::needless_range_loop)]
                    for ix in 0..n {
                        let taper = if apply_radial_mask {
                            let dx_c = (ix as f64 + 0.5) - half_n;
                            taper_cfg.eval_r2(dyz_c2 + dx_c * dx_c)
                        } else {
                            1.0
                        };
                        if taper <= 0.0 {
                            continue;
                        }
                        let idx = row_off + ix;
                        let out_val = if is_extensive {
                            let mut val = num_slab[idx] * inv_v_vox;
                            if let Some(ref c_num) = coarse_num {
                                let (x0, x1, tx) = coarse_x_lut[ix];
                                val += sample_coarse_trilinear_hoisted(
                                    c_num, b00, b10, b01, b11, x0, x1, tx, ty, tz,
                                );
                            }
                            val *= taper;
                            if val > 1e-55 && val.is_finite() {
                                Some(val.log10() as f32)
                            } else {
                                None
                            }
                        } else {
                            let mut n_tot = num_slab[idx];
                            let mut d_tot = den_slab[idx];
                            if let (Some(ref c_num), Some(ref c_den)) = (&coarse_num, &coarse_den) {
                                let (x0, x1, tx) = coarse_x_lut[ix];
                                let cn = sample_coarse_trilinear_hoisted(
                                    c_num, b00, b10, b01, b11, x0, x1, tx, ty, tz,
                                );
                                let cd = sample_coarse_trilinear_hoisted(
                                    c_den, b00, b10, b01, b11, x0, x1, tx, ty, tz,
                                );
                                // Weight coarse mass by volume ratio so fine + coarse combine consistently
                                n_tot += cn * vol_ratio;
                                d_tot += cd * vol_ratio;
                            }
                            if d_tot > 0.0 {
                                let mean = n_tot / d_tot;
                                if is_vel {
                                    let v = mean * taper;
                                    if v.is_finite() {
                                        Some(v as f32)
                                    } else {
                                        None
                                    }
                                } else if mean > 1e-55 && mean.is_finite() {
                                    Some(mean.log10() as f32)
                                } else {
                                    None
                                }
                            } else {
                                None
                            }
                        };
                        if let Some(v) = out_val {
                            slab[idx] = v;
                            if v.is_finite() {
                                if v < slab_min {
                                    slab_min = v;
                                }
                                if v > slab_max {
                                    slab_max = v;
                                }
                            }
                        }
                    }
                }
                (slab_min, slab_max)
            },
        )
        .reduce(
            || (f32::INFINITY, f32::NEG_INFINITY),
            |(mn1, mx1), (mn2, mx2)| (mn1.min(mn2), mx1.max(mx2)),
        );

    RawGasLevel {
        level_index,
        half_width_kpc: hw,
        voxel_kpc: cell_size,
        active_cells_used,
        min_val,
        max_val,
        data,
    }
}

/// Exact, mass-conservative counterpart of [`deposit_gas_level`] (no coarse lattice, no radial
/// mask, no minimum kernel size): each cell's kernel (support `h` from [`cell_volume_and_h_kpc`])
/// is integrated over every voxel. Extensive fields keep `sum_vox rho V_vox = sum_i f_i V_i` for
/// cells wholly inside the box; intensive fields are mass-weighted means. Same output convention
/// (log10 or linear velocity, NaN where empty).
#[allow(clippy::too_many_arguments)]
fn deposit_gas_exact(
    snapshot: &GasSnapshot,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    n: usize,
    field: VolumeField,
    redshift: f64,
    kernel: SphKernel,
    model: crate::ionization::IonizationModel,
) -> RawGasLevel {
    if let Some(v_field) = field.velocity_dispersion_component() {
        let v_shift = snapshot_mean_velocity_component(snapshot, v_field);
        let raw_m1 = deposit_gas_exact_inner(
            snapshot,
            center_kpc,
            half_width_kpc,
            n,
            v_field,
            redshift,
            kernel,
            model,
            Some((v_shift, false)),
        );
        let raw_m2 = deposit_gas_exact_inner(
            snapshot,
            center_kpc,
            half_width_kpc,
            n,
            v_field,
            redshift,
            kernel,
            model,
            Some((v_shift, true)),
        );
        return combine_velocity_dispersion(raw_m1, raw_m2);
    }
    deposit_gas_exact_inner(
        snapshot,
        center_kpc,
        half_width_kpc,
        n,
        field,
        redshift,
        kernel,
        model,
        None,
    )
}

#[allow(clippy::too_many_arguments)]
fn deposit_gas_exact_inner(
    snapshot: &GasSnapshot,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    n: usize,
    field: VolumeField,
    redshift: f64,
    kernel: SphKernel,
    model: crate::ionization::IonizationModel,
    vel_moment: Option<(f64, bool)>,
) -> RawGasLevel {
    let hw = clamp_half_width_kpc(half_width_kpc);
    let cell_size = (2.0 * hw) / n as f64;
    let inv_dx = 1.0 / cell_size;
    let lo = [center_kpc[0] - hw, center_kpc[1] - hw, center_kpc[2] - hw];
    let is_extensive = field.is_extensive_density();
    let is_vel = field.is_linear_velocity();
    // same LUT rule as deposit_gas_level, so exact and fast cubes use the same ion fractions
    let cloudy_lut = match field {
        VolumeField::Ion(ion) => Some(crate::ionization::FixedRedshiftCloudyLut::new(
            redshift, model, &[ion],
        )),
        _ => None,
    };
    let hsml_is_dx_override = (field == VolumeField::Rho && snapshot.meta.format.is_cartesian_grid())
        .then(|| cartesian_hsml_is_dx(snapshot));
    let parts: Vec<CubeParticle> = (0..snapshot.len())
        .into_par_iter()
        .filter_map(|cid| {
            let pos = [snapshot.x_kpc[cid], snapshot.y_kpc[cid], snapshot.z_kpc[cid]];
            let g: [f64; 3] = std::array::from_fn(|k| (pos[k] as f64 - lo[k]) * inv_dx);
            let (vol_kpc3, h_kpc) = cell_volume_and_h_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
            );
            let h = h_kpc * inv_dx;
            if g.iter().any(|&c| !c.is_finite() || c + h < 0.0 || c - h > n as f64) {
                return None;
            }
            let raw_val = evaluate_cell_linear_snapshot_with_lut_inner(
                field,
                snapshot,
                cid,
                redshift,
                cloudy_lut.as_ref(),
                hsml_is_dx_override,
            );
            let val = match vel_moment {
                Some((shift, false)) => raw_val - shift,
                Some((shift, true)) => {
                    let d = raw_val - shift;
                    d * d
                }
                None => raw_val,
            };
            if !val.is_finite() || (is_extensive && val <= 0.0) {
                return None;
            }
            let (num, den) = if is_extensive {
                (val * vol_kpc3, 0.0)
            } else {
                let m = snapshot.mass_msun[cid] as f64;
                if !(m.is_finite() && m > 0.0) {
                    return None;
                }
                (m * val, m)
            };
            Some(CubeParticle { g, h, num, den })
        })
        .collect();
    let (num, den) = deposit_cube(kernel, &parts, n, !is_extensive);
    let inv_v_vox = inv_dx * inv_dx * inv_dx;
    let (mut min_val, mut max_val) = (f32::INFINITY, f32::NEG_INFINITY);
    let data: Vec<f32> = (0..num.len())
        .map(|i| {
            let v = if is_extensive {
                let rho = num[i] * inv_v_vox;
                if rho > 1e-55 && rho.is_finite() {
                    rho.log10()
                } else {
                    f64::NAN
                }
            } else if den[i] > 0.0 {
                let mean = num[i] / den[i];
                if is_vel {
                    mean
                } else if mean > 1e-55 && mean.is_finite() {
                    mean.log10()
                } else {
                    f64::NAN
                }
            } else {
                f64::NAN
            };
            let v = v as f32;
            if v.is_finite() {
                min_val = min_val.min(v);
                max_val = max_val.max(v);
            }
            v
        })
        .collect();
    RawGasLevel {
        level_index: 1,
        half_width_kpc: hw,
        voxel_kpc: cell_size,
        active_cells_used: parts.len(),
        min_val,
        max_val,
        data,
    }
}

struct RawStarsLevel {
    level_index: usize,
    half_width_kpc: f64,
    voxel_kpc: f64,
    active_cells_used: usize,
    lo: f32,
    hi: f32,
    /// Interleaved `[i, r, g, kappa_V]` linear values in x-fastest order, length `4 * N^3`.
    rgba_linear: Vec<f32>,
}

struct ActiveStarParticle {
    gx: f32,
    gy: f32,
    gz: f32,
    rad_vox: f32,
    inv_rad_vox: f32,
    l_i: f64,
    l_r: f64,
    l_g: f64,
    weight_scale: f64,
    ix0: usize,
    ix1: usize,
    iy0: usize,
    iy1: usize,
    iz0: usize,
    iz1: usize,
}

struct ActiveDustCell {
    gx: f32,
    gy: f32,
    gz: f32,
    rad_vox: f32,
    inv_rad_vox: f32,
    /// `kappa_V [kpc^-1] * V_cell [kpc^3]`
    kappa_vol: f64,
    weight_scale: f64,
    ix0: usize,
    ix1: usize,
    iy0: usize,
    iy1: usize,
    iz0: usize,
    iz1: usize,
}

/// Fast Rust fallback for adaptive stellar smoothing lengths `[0.02, 25.0] kpc`
/// when `PartType4` stars lack valid per-particle `hsml_kpc` (e.g., all-zero or flat fallback).
/// Scales smoothly with galactocentric radius and stellar particle count.
pub fn estimate_adaptive_star_hsml_kpc(x: &[f32], y: &[f32], z: &[f32]) -> Vec<f32> {
    let n = x.len().min(y.len()).min(z.len());
    if n == 0 {
        return Vec::new();
    }
    if n == 1 {
        return vec![0.35];
    }
    let mut radii = Vec::with_capacity(n);
    for i in 0..n {
        let r = ((x[i] as f64).powi(2) + (y[i] as f64).powi(2) + (z[i] as f64).powi(2)).sqrt();
        radii.push(if r.is_finite() { r } else { 1.0 });
    }
    let mut sorted = radii.clone();
    let (_, med, _) = sorted.select_nth_unstable_by(n / 2, f64::total_cmp);
    let r_med = (*med).max(0.5);
    let n_cbrt = (n as f64).cbrt().max(1.0);
    let h_scale = 0.12 * (r_med / n_cbrt);
    let inv_r_med = 1.0 / r_med;
    radii
        .into_iter()
        .map(|r| {
            let h = h_scale * (1.0 + 3.0 * (r * inv_r_med).powf(1.35));
            h.clamp(0.02, 25.0) as f32
        })
        .collect()
}

fn star_hsml_needs_adaptive_fallback(hsml: &[f32]) -> bool {
    if hsml.len() < 16 {
        return hsml.iter().any(|&v| !v.is_finite() || v <= 0.0);
    }
    let mut min_v = f32::INFINITY;
    let mut max_v = f32::NEG_INFINITY;
    for &v in hsml {
        if !v.is_finite() || v <= 0.0 {
            return true;
        }
        if v < min_v {
            min_v = v;
        }
        if v > max_v {
            max_v = v;
        }
    }
    // Flat constant 0.35 kpc placeholder from legacy loaders -> upgrade to adaptive smoothing
    (max_v - min_v) < 1e-4 && (min_v - 0.35).abs() < 1e-3
}

fn build_stars_and_dust_emitters(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    hw: f64,
    full_half_width_kpc: f64,
    n: usize,
) -> (Vec<ActiveStarParticle>, Vec<ActiveDustCell>) {
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_dx = 1.0 / cell_size;
    let r_scale = (full_half_width_kpc * 0.04).clamp(1.5, 16.0);
    let min_x = center_kpc[0] - hw;
    let min_y = center_kpc[1] - hw;
    let min_z = center_kpc[2] - hw;
    let n_max = (n - 1) as isize;

    // 1. Build stellar emitters: prefer real PartType4 stars; fallback to calibrated gas proxy
    let mut cached_gas_candidates: Option<Vec<usize>> = None;
    let star_emitters: Vec<ActiveStarParticle> = if let Some(stars) = &snapshot.stars {
        let fallback_hsml = if star_hsml_needs_adaptive_fallback(&stars.hsml_kpc) {
            Some(estimate_adaptive_star_hsml_kpc(
                &stars.x_kpc,
                &stars.y_kpc,
                &stars.z_kpc,
            ))
        } else {
            None
        };
        let hsml_slice: &[f32] = fallback_hsml.as_deref().unwrap_or(&stars.hsml_kpc);
        (0..stars.len())
            .into_par_iter()
            .filter_map(|sid| {
                let gx = ((stars.x_kpc[sid] as f64 - min_x) * inv_dx) as f32;
                let gy = ((stars.y_kpc[sid] as f64 - min_y) * inv_dx) as f32;
                let gz = ((stars.z_kpc[sid] as f64 - min_z) * inv_dx) as f32;
                let h_kpc = (hsml_slice[sid] as f64).clamp(0.02, 25.0);
                let rad_vox = ((h_kpc * inv_dx) as f32).clamp(STAR_H_MIN_VOX, K_MAX_VOX);
                if gx + rad_vox < 0.0
                    || gx - rad_vox >= n as f32
                    || gy + rad_vox < 0.0
                    || gy - rad_vox >= n as f32
                    || gz + rad_vox < 0.0
                    || gz - rad_vox >= n as f32
                {
                    return None;
                }
                let l_g = (stars.lum_g[sid] as f64).max(0.0);
                let l_r = (stars.lum_r[sid] as f64).max(0.0);
                let l_i = (stars.lum_i[sid] as f64).max(0.0);
                if l_g + l_r + l_i <= 0.0 {
                    return None;
                }
                let r_f64 = rad_vox as f64;
                Some(ActiveStarParticle {
                    gx,
                    gy,
                    gz,
                    rad_vox,
                    inv_rad_vox: 1.0 / rad_vox,
                    l_i,
                    l_r,
                    l_g,
                    weight_scale: M4_3D_NORM / (r_f64 * r_f64 * r_f64),
                    ix0: (gx - rad_vox).floor().max(0.0) as usize,
                    ix1: ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                    iy0: (gy - rad_vox).floor().max(0.0) as usize,
                    iy1: ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                    iz0: (gz - rad_vox).floor().max(0.0) as usize,
                    iz1: ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                })
            })
            .collect()
    } else {
        // Calibrated conservative gas-to-starlight proxy in L_AB0 (matches TNG50 S0..S4 peak ~10^9.5)
        let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + index.max_hsml_kpc * 2.5;
        let candidate_ids = index.within_radius(
            [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
            cull_radius,
        );
        let emitters = candidate_ids
            .par_iter()
            .filter_map(|&cid| {
                let x = snapshot.x_kpc[cid] as f64;
                let y = snapshot.y_kpc[cid] as f64;
                let z_pos = snapshot.z_kpc[cid] as f64;
                let gx = ((x - min_x) * inv_dx) as f32;
                let gy = ((y - min_y) * inv_dx) as f32;
                let gz = ((z_pos - min_z) * inv_dx) as f32;

                let h_kpc = gas_smoothing_length_kpc(
                    snapshot.mass_msun[cid],
                    snapshot.nh_cm3[cid],
                    snapshot.hsml_kpc[cid],
                );
                let rad_vox = ((h_kpc * inv_dx) as f32).clamp(2.2, K_MAX_VOX);
                if gx + rad_vox < 0.0
                    || gx - rad_vox >= n as f32
                    || gy + rad_vox < 0.0
                    || gy - rad_vox >= n as f32
                    || gz + rad_vox < 0.0
                    || gz - rad_vox >= n as f32
                {
                    return None;
                }

                let nh = (snapshot.nh_cm3[cid] as f64).max(1e-12);
                let temp = (snapshot.temp_k[cid] as f64).max(10.0);
                let mass = (snapshot.mass_msun[cid] as f64).max(1.0);
                let dx_c = x - center_kpc[0];
                let dy_c = y - center_kpc[1];
                let dz_c = z_pos - center_kpc[2];
                let r_kpc = (dx_c * dx_c + dy_c * dy_c + dz_c * dz_c).sqrt();

                let sf_n = ((nh.log10() - (-1.6_f64)) / 1.1_f64).clamp(0.0, 1.0);
                let sf_n_smooth = sf_n * sf_n * (3.0 - 2.0 * sf_n);
                let sf_t = ((4.5_f64 - temp.log10()) / 0.5_f64).clamp(0.0, 1.0);
                let sf_t_smooth = sf_t * sf_t * (3.0 - 2.0 * sf_t);
                let disk_env = (-(r_kpc / (2.0 * r_scale)).powi(2)).exp();
                let sf_w = sf_n_smooth * sf_t_smooth * disk_env * (nh / 0.1).powf(0.75).min(20.0);
                let bulge_w = (-r_kpc / r_scale).exp().powi(2) * (1.0 / (1.0 + (r_kpc / 3.0).powi(2)));
                if sf_w <= 1e-5 && bulge_w <= 1e-4 {
                    return None;
                }

                let l_disk = mass * 1.4e-1 * sf_w;
                let l_bulge = mass * 6.0e-1 * bulge_w;
                let l_g = 1.04 * l_disk + 0.50 * l_bulge;
                let l_r = 1.00 * l_disk + 1.00 * l_bulge;
                let l_i = 0.92 * l_disk + 1.42 * l_bulge;

                let r_f64 = rad_vox as f64;
                Some(ActiveStarParticle {
                    gx,
                    gy,
                    gz,
                    rad_vox,
                    inv_rad_vox: 1.0 / rad_vox,
                    l_i,
                    l_r,
                    l_g,
                    weight_scale: M4_3D_NORM / (r_f64 * r_f64 * r_f64),
                    ix0: (gx - rad_vox).floor().max(0.0) as usize,
                    ix1: ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                    iy0: (gy - rad_vox).floor().max(0.0) as usize,
                    iy1: ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                    iz0: (gz - rad_vox).floor().max(0.0) as usize,
                    iz1: ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                })
            })
            .collect();
        cached_gas_candidates = Some(candidate_ids);
        emitters
    };

    // 2. Build SKIRT physical 3D dust cells: kappa_V = 2.41 * n_H * (Z_mass / 0.02) [kpc^-1]
    //    for cold/star-forming ISM (T < 8000 K or n_H > 0.13 cm^-3).
    //    Reuse the KD-tree radius query when already executed for the gas-proxy stars above.
    let gas_candidates = cached_gas_candidates.unwrap_or_else(|| {
        let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + index.max_hsml_kpc * 2.5;
        index.within_radius(
            [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
            cull_radius,
        )
    });
    let dust_cells: Vec<ActiveDustCell> = gas_candidates
        .par_iter()
        .filter_map(|&cid| {
            let nh = snapshot.nh_cm3[cid] as f64;
            let temp = snapshot.temp_k[cid] as f64;
            if temp >= 2.0e4 && nh <= 0.05 {
                return None;
            }
            let cold_t = ((4.3_f64 - temp.max(10.0).log10()) / 0.45_f64).clamp(0.0, 1.0);
            let dense_n = ((nh.max(1e-12).log10() - (-1.3_f64)) / 0.5_f64).clamp(0.0, 1.0);
            let dust_gate = cold_t.max(dense_n);
            let dust_smooth = dust_gate * dust_gate * (3.0 - 2.0 * dust_gate);
            let z_zsun = (snapshot.metallicity_zsun[cid] as f64).max(1e-5);
            let kappa_v = 2.41 * nh * z_zsun * dust_smooth;
            if kappa_v <= 1e-10 || !kappa_v.is_finite() {
                return None;
            }

            let gx = ((snapshot.x_kpc[cid] as f64 - min_x) * inv_dx) as f32;
            let gy = ((snapshot.y_kpc[cid] as f64 - min_y) * inv_dx) as f32;
            let gz = ((snapshot.z_kpc[cid] as f64 - min_z) * inv_dx) as f32;
            let (vol, h_kpc) = cell_volume_and_h_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
            );
            let rad_vox = ((h_kpc * inv_dx) as f32).clamp(GAS_H_MIN_VOX, K_MAX_VOX);
            if gx + rad_vox < 0.0
                || gx - rad_vox >= n as f32
                || gy + rad_vox < 0.0
                || gy - rad_vox >= n as f32
                || gz + rad_vox < 0.0
                || gz - rad_vox >= n as f32
            {
                return None;
            }

            let r_f64 = rad_vox as f64;
            Some(ActiveDustCell {
                gx,
                gy,
                gz,
                rad_vox,
                inv_rad_vox: 1.0 / rad_vox,
                kappa_vol: kappa_v * vol,
                weight_scale: M4_3D_NORM / (r_f64 * r_f64 * r_f64),
                ix0: (gx - rad_vox).floor().max(0.0) as usize,
                ix1: ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                iy0: (gy - rad_vox).floor().max(0.0) as usize,
                iy1: ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
                iz0: (gz - rad_vox).floor().max(0.0) as usize,
                iz1: ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize,
            })
        })
        .collect();

    (star_emitters, dust_cells)
}

#[allow(clippy::too_many_arguments)]
fn deposit_stars_gri_slab_into(
    iz: usize,
    n: usize,
    star_emitters: &[ActiveStarParticle],
    star_bucket: &[usize],
    dust_cells: &[ActiveDustCell],
    dust_bucket: &[usize],
    i_slab: &mut [f64],
    r_slab: &mut [f64],
    g_slab: &mut [f64],
    d_slab: &mut [f64],
) {
    i_slab.fill(0.0);
    r_slab.fill(0.0);
    g_slab.fill(0.0);
    d_slab.fill(0.0);
    let fz = iz as f32 + 0.5;
    let mut qx2_buf = [0.0_f32; 36];

    for &a_idx in star_bucket {
        let c = &star_emitters[a_idx];
        let inv_r = c.inv_rad_vox;
        let qz = (fz - c.gz) * inv_r;
        let qz2 = qz * qz;
        if qz2 >= 1.0 {
            continue;
        }
        let li_w = c.l_i * c.weight_scale;
        let lr_w = c.l_r * c.weight_scale;
        let lg_w = c.l_g * c.weight_scale;
        let x_len = (c.ix1 - c.ix0 + 1).min(qx2_buf.len());
        for (k, slot) in qx2_buf.iter_mut().enumerate().take(x_len) {
            let qx = (((c.ix0 + k) as f32 + 0.5) - c.gx) * inv_r;
            *slot = qx * qx;
        }
        for iy in c.iy0..=c.iy1 {
            let qy = ((iy as f32 + 0.5) - c.gy) * inv_r;
            let qyz2 = qz2 + qy * qy;
            if qyz2 >= 1.0 {
                continue;
            }
            let dx_lim = (1.0 - qyz2).sqrt() * c.rad_vox;
            let Some((ix_lo, ix_hi)) = clamp_x_span(c.gx, dx_lim, c.ix0, c.ix1) else {
                continue;
            };
            let base = iy * n + ix_lo;
            let span = ix_hi - ix_lo + 1;
            let qx_off = ix_lo - c.ix0;
            let qx_slice = &qx2_buf[qx_off..qx_off + span];
            for (j, &qx2) in qx_slice.iter().enumerate() {
                let q2 = (qyz2 + qx2).min(1.0);
                let w = sph_m4_from_q2_fast(q2) as f64;
                let idx = base + j;
                i_slab[idx] += li_w * w;
                r_slab[idx] += lr_w * w;
                g_slab[idx] += lg_w * w;
            }
        }
    }

    for &a_idx in dust_bucket {
        let c = &dust_cells[a_idx];
        let inv_r = c.inv_rad_vox;
        let qz = (fz - c.gz) * inv_r;
        let qz2 = qz * qz;
        if qz2 >= 1.0 {
            continue;
        }
        let kw = c.kappa_vol * c.weight_scale;
        let x_len = (c.ix1 - c.ix0 + 1).min(qx2_buf.len());
        for (k, slot) in qx2_buf.iter_mut().enumerate().take(x_len) {
            let qx = (((c.ix0 + k) as f32 + 0.5) - c.gx) * inv_r;
            *slot = qx * qx;
        }
        for iy in c.iy0..=c.iy1 {
            let qy = ((iy as f32 + 0.5) - c.gy) * inv_r;
            let qyz2 = qz2 + qy * qy;
            if qyz2 >= 1.0 {
                continue;
            }
            let dx_lim = (1.0 - qyz2).sqrt() * c.rad_vox;
            let Some((ix_lo, ix_hi)) = clamp_x_span(c.gx, dx_lim, c.ix0, c.ix1) else {
                continue;
            };
            let row_d = &mut d_slab[iy * n + ix_lo..=iy * n + ix_hi];
            let qx_off = ix_lo - c.ix0;
            let span = ix_hi - ix_lo + 1;
            let qx_slice = &qx2_buf[qx_off..qx_off + span];
            for j in 0..span {
                let q2 = (qyz2 + qx_slice[j]).min(1.0);
                row_d[j] += kw * sph_m4_from_q2_fast(q2) as f64;
            }
        }
    }
}

/// Low-memory single-pass `stars_gri` deposition + RGBA8 quantization for known per-level bounds
/// (`STARS_LEVEL_BOUNDS`). Avoids the 268 MB intermediate `Vec<f32>` at `256^3` while producing
/// bit-exact identical RGBA8 voxels and `(lo, hi)` log10 bounds to `deposit_stars_gri_level` +
/// `quantize_stars_level`.
#[allow(clippy::too_many_arguments)]
fn deposit_stars_gri_level_quantized_with_minmax(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    full_half_width_kpc: f64,
    n: usize,
    level_index: usize,
    lvl_lo: f32,
    lvl_hi: f32,
) -> (MultilevelLevel, f32, f32) {
    let n2 = n * n;
    let total_voxels = n * n2;
    let hw = clamp_half_width_kpc(half_width_kpc);
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_v_vox = 1.0 / (cell_size * cell_size * cell_size);
    let apply_radial_mask = level_index == 0;
    let taper_dust_edge = level_index == 1;

    let (star_emitters, dust_cells) =
        build_stars_and_dust_emitters(snapshot, index, center_kpc, hw, full_half_width_kpc, n);
    let active_cells_used = star_emitters.len() + dust_cells.len();

    let (star_offsets, star_indices) = build_slice_csr(&star_emitters, n, |c| (c.iz0, c.iz1));
    let (dust_offsets, dust_indices) = build_slice_csr(&dust_cells, n, |c| (c.iz0, c.iz1));

    let half_n = 0.5 * n as f64;
    let taper_cfg = RadialTaper::new(half_n);
    let star_floor = 10.0_f32.powf(lvl_lo).max(1e-12);
    let dust_floor = 10.0_f32.powf(DUST_LOG_VMIN);
    let inv_star_span = 1.0 / (lvl_hi - lvl_lo).max(1e-6);

    let mut out = vec![0u8; total_voxels * 4];
    let (non_empty_total, min_ch, max_ch) = out
        .par_chunks_mut(n2 * 4)
        .enumerate()
        .map_init(
            || {
                (
                    vec![0.0_f64; n2],
                    vec![0.0_f64; n2],
                    vec![0.0_f64; n2],
                    vec![0.0_f64; n2],
                )
            },
            |(i_slab, r_slab, g_slab, d_slab), (iz, slab)| {
                deposit_stars_gri_slab_into(
                    iz,
                    n,
                    &star_emitters,
                    &star_indices[star_offsets[iz]..star_offsets[iz + 1]],
                    &dust_cells,
                    &dust_indices[dust_offsets[iz]..dust_offsets[iz + 1]],
                    i_slab,
                    r_slab,
                    g_slab,
                    d_slab,
                );
                let dz_c = (iz as f64 + 0.5) - half_n;
                let dz_c2 = dz_c * dz_c;
                let mut slab_non_empty = 0usize;
                let mut slab_min = f32::INFINITY;
                let mut slab_max = f32::NEG_INFINITY;
                if apply_radial_mask && dz_c2 >= taper_cfg.r_mask2 {
                    return (slab_non_empty, slab_min, slab_max);
                }
                for iy in 0..n {
                    let dy_c = (iy as f64 + 0.5) - half_n;
                    let dyz_c2 = dz_c2 + dy_c * dy_c;
                    if apply_radial_mask && dyz_c2 >= taper_cfg.r_mask2 {
                        continue;
                    }
                    let row_off = iy * n;
                    #[allow(clippy::needless_range_loop)]
                    for ix in 0..n {
                        let (star_taper, dust_taper) = if apply_radial_mask {
                            let dx_c = (ix as f64 + 0.5) - half_n;
                            let t = taper_cfg.eval_r2(dyz_c2 + dx_c * dx_c);
                            (t, t)
                        } else if taper_dust_edge {
                            let dx_c = (ix as f64 + 0.5) - half_n;
                            (1.0, taper_cfg.eval_r2(dyz_c2 + dx_c * dx_c))
                        } else {
                            (1.0, 1.0)
                        };
                        if star_taper <= 0.0 && dust_taper <= 0.0 {
                            continue;
                        }
                        let j = row_off + ix;
                        let st = star_taper * inv_v_vox;
                        let dt = dust_taper * inv_v_vox;
                        let vi = (i_slab[j] * st) as f32;
                        let vr = (r_slab[j] * st) as f32;
                        let vg = (g_slab[j] * st) as f32;
                        let vd = (d_slab[j] * dt) as f32;
                        for ch in [vi, vr, vg] {
                            if ch > 1e-12 && ch.is_finite() {
                                if ch < slab_min {
                                    slab_min = ch;
                                }
                                if ch > slab_max {
                                    slab_max = ch;
                                }
                            }
                        }
                        let qi = if vi >= star_floor {
                            quantize_log10_raymarch_inv(vi.log10(), lvl_lo, inv_star_span)
                        } else {
                            0
                        };
                        let qr = if vr >= star_floor {
                            quantize_log10_raymarch_inv(vr.log10(), lvl_lo, inv_star_span)
                        } else {
                            0
                        };
                        let qg = if vg >= star_floor {
                            quantize_log10_raymarch_inv(vg.log10(), lvl_lo, inv_star_span)
                        } else {
                            0
                        };
                        let qa = if vd >= dust_floor {
                            quantize_dust_raymarch(vd.log10())
                        } else {
                            0
                        };
                        if qi > 0 || qr > 0 || qg > 0 || qa > 0 {
                            let o = j * 4;
                            slab[o] = qi;
                            slab[o + 1] = qr;
                            slab[o + 2] = qg;
                            slab[o + 3] = qa;
                            slab_non_empty += 1;
                        }
                    }
                }
                (slab_non_empty, slab_min, slab_max)
            },
        )
        .reduce(
            || (0usize, f32::INFINITY, f32::NEG_INFINITY),
            |(c1, mn1, mx1), (c2, mn2, mx2)| (c1 + c2, mn1.min(mn2), mx1.max(mx2)),
        );

    let raw_lo = if min_ch.is_finite() {
        min_ch.log10()
    } else {
        f32::INFINITY
    };
    let raw_hi = if max_ch.is_finite() {
        max_ch.log10()
    } else {
        f32::NEG_INFINITY
    };

    let byte_length = out.len();
    let level = MultilevelLevel {
        level_index,
        label: format!("S{level_index}"),
        half_width_kpc: hw,
        voxel_kpc: cell_size,
        lo: lvl_lo,
        hi: lvl_hi,
        active_cells_used,
        non_empty_voxels: non_empty_total,
        byte_length,
        data: out,
    };
    (level, raw_lo, raw_hi)
}

#[allow(clippy::too_many_arguments)]
fn deposit_stars_gri_level_quantized(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    full_half_width_kpc: f64,
    n: usize,
    level_index: usize,
    lvl_lo: f32,
    lvl_hi: f32,
) -> MultilevelLevel {
    deposit_stars_gri_level_quantized_with_minmax(
        snapshot,
        index,
        center_kpc,
        half_width_kpc,
        full_half_width_kpc,
        n,
        level_index,
        lvl_lo,
        lvl_hi,
    )
    .0
}

fn deposit_stars_gri_level(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    center_kpc: [f64; 3],
    half_width_kpc: f64,
    full_half_width_kpc: f64,
    n: usize,
    level_index: usize,
) -> RawStarsLevel {
    let n2 = n * n;
    let total_voxels = n * n2;
    let hw = clamp_half_width_kpc(half_width_kpc);
    let cell_size = (2.0 * hw) / (n as f64);
    let v_vox_kpc3 = cell_size * cell_size * cell_size;
    let inv_v_vox = 1.0 / v_vox_kpc3;
    let apply_radial_mask = level_index == 0;

    let (star_emitters, dust_cells) =
        build_stars_and_dust_emitters(snapshot, index, center_kpc, hw, full_half_width_kpc, n);
    let active_cells_used = star_emitters.len() + dust_cells.len();

    let (star_offsets, star_indices) = build_slice_csr(&star_emitters, n, |c| (c.iz0, c.iz1));
    let (dust_offsets, dust_indices) = build_slice_csr(&dust_cells, n, |c| (c.iz0, c.iz1));

    let half_n = 0.5 * n as f64;
    let taper_cfg = RadialTaper::new(half_n);
    let taper_dust_edge = level_index == 1;

    // Deposit in x-fastest order: slab[iy * n + ix] corresponds to ix + n*(iy + n*iz).
    // Track linear min/max in parallel per slab and apply monotonic log10 once at the end.
    let mut rgba_linear = vec![0.0_f32; total_voxels * 4];
    let (min_ch, max_ch) = rgba_linear
        .par_chunks_mut(n2 * 4)
        .enumerate()
        .map_init(
            || {
                (
                    vec![0.0_f64; n2],
                    vec![0.0_f64; n2],
                    vec![0.0_f64; n2],
                    vec![0.0_f64; n2],
                )
            },
            |(i_slab, r_slab, g_slab, d_slab), (iz, slab)| {
                deposit_stars_gri_slab_into(
                    iz,
                    n,
                    &star_emitters,
                    &star_indices[star_offsets[iz]..star_offsets[iz + 1]],
                    &dust_cells,
                    &dust_indices[dust_offsets[iz]..dust_offsets[iz + 1]],
                    i_slab,
                    r_slab,
                    g_slab,
                    d_slab,
                );

                let dz_c = (iz as f64 + 0.5) - half_n;
                let dz_c2 = dz_c * dz_c;
                let mut slab_min = f32::INFINITY;
                let mut slab_max = f32::NEG_INFINITY;
                if apply_radial_mask && dz_c2 >= taper_cfg.r_mask2 {
                    return (slab_min, slab_max);
                }
                for iy in 0..n {
                    let dy_c = (iy as f64 + 0.5) - half_n;
                    let dyz_c2 = dz_c2 + dy_c * dy_c;
                    if apply_radial_mask && dyz_c2 >= taper_cfg.r_mask2 {
                        continue;
                    }
                    let row_off = iy * n;
                    #[allow(clippy::needless_range_loop)]
                    for ix in 0..n {
                        let (star_taper, dust_taper) = if apply_radial_mask {
                            let dx_c = (ix as f64 + 0.5) - half_n;
                            let t = taper_cfg.eval_r2(dyz_c2 + dx_c * dx_c);
                            (t, t)
                        } else if taper_dust_edge {
                            let dx_c = (ix as f64 + 0.5) - half_n;
                            (1.0, taper_cfg.eval_r2(dyz_c2 + dx_c * dx_c))
                        } else {
                            (1.0, 1.0)
                        };
                        if star_taper <= 0.0 && dust_taper <= 0.0 {
                            continue;
                        }
                        let j = row_off + ix;
                        let o = j * 4;
                        let st = star_taper * inv_v_vox;
                        let dt = dust_taper * inv_v_vox;
                        let vi = (i_slab[j] * st) as f32;
                        let vr = (r_slab[j] * st) as f32;
                        let vg = (g_slab[j] * st) as f32;
                        let vd = (d_slab[j] * dt) as f32;
                        slab[o] = vi;
                        slab[o + 1] = vr;
                        slab[o + 2] = vg;
                        slab[o + 3] = vd;
                        for ch in [vi, vr, vg] {
                            if ch > 1e-12 && ch.is_finite() {
                                if ch < slab_min {
                                    slab_min = ch;
                                }
                                if ch > slab_max {
                                    slab_max = ch;
                                }
                            }
                        }
                    }
                }
                (slab_min, slab_max)
            },
        )
        .reduce(
            || (f32::INFINITY, f32::NEG_INFINITY),
            |(mn1, mx1), (mn2, mx2)| (mn1.min(mn2), mx1.max(mx2)),
        );

    let lo = if min_ch.is_finite() {
        min_ch.log10()
    } else {
        f32::INFINITY
    };
    let hi = if max_ch.is_finite() {
        max_ch.log10()
    } else {
        f32::NEG_INFINITY
    };

    RawStarsLevel {
        level_index,
        half_width_kpc: hw,
        voxel_kpc: cell_size,
        active_cells_used,
        lo,
        hi,
        rgba_linear,
    }
}

fn quantize_stars_level(rl: RawStarsLevel, lvl_lo: f32, lvl_hi: f32) -> MultilevelLevel {
    let mut out = vec![0u8; rl.rgba_linear.len()];
    let star_floor = 10.0_f32.powf(lvl_lo).max(1e-12);
    let dust_floor = 10.0_f32.powf(DUST_LOG_VMIN);
    let inv_star_span = 1.0 / (lvl_hi - lvl_lo).max(1e-6);
    // Parallelize log10 + quantization across voxel chunks (65,536 RGBA voxels per chunk).
    let chunk_elems = 65_536 * 4;
    let non_empty: usize = out
        .par_chunks_mut(chunk_elems)
        .zip(rl.rgba_linear.par_chunks(chunk_elems))
        .map(|(dst_chunk, src_chunk)| {
            let mut local_non_empty = 0usize;
            for (dst, src) in dst_chunk
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(src_chunk.as_chunks::<4>().0)
            {
                // Exact raymarch.js channel order: R=q_i, G=q_r, B=q_g, A=q_dust (1..=254)
                // Zero out sub-floor tails so tapered edges decay cleanly to 0 without a pedestal ring.
                let qi = if src[0] >= star_floor {
                    quantize_log10_raymarch_inv(src[0].log10(), lvl_lo, inv_star_span)
                } else {
                    0
                };
                let qr = if src[1] >= star_floor {
                    quantize_log10_raymarch_inv(src[1].log10(), lvl_lo, inv_star_span)
                } else {
                    0
                };
                let qg = if src[2] >= star_floor {
                    quantize_log10_raymarch_inv(src[2].log10(), lvl_lo, inv_star_span)
                } else {
                    0
                };
                let qa = if src[3] >= dust_floor {
                    quantize_dust_raymarch(src[3].log10())
                } else {
                    0
                };
                dst[0] = qi;
                dst[1] = qr;
                dst[2] = qg;
                dst[3] = qa;
                if qi > 0 || qr > 0 || qg > 0 || qa > 0 {
                    local_non_empty += 1;
                }
            }
            local_non_empty
        })
        .sum();
    let byte_length = out.len();
    MultilevelLevel {
        level_index: rl.level_index,
        label: format!("S{}", rl.level_index),
        half_width_kpc: rl.half_width_kpc,
        voxel_kpc: rl.voxel_kpc,
        lo: lvl_lo,
        hi: lvl_hi,
        active_cells_used: rl.active_cells_used,
        non_empty_voxels: non_empty,
        byte_length,
        data: out,
    }
}

fn quantize_gas_level(
    rl: RawGasLevel,
    global_lo: f32,
    global_hi: f32,
    is_vel: bool,
) -> MultilevelLevel {
    let v_cap = global_hi.abs().max(global_lo.abs()).max(1.0);
    let inv_2cap = 1.0 / (2.0 * v_cap);
    let inv_span = 1.0 / (global_hi - global_lo).max(1e-6);
    let mut out = vec![0u8; rl.data.len()];
    let non_empty: usize = out
        .par_chunks_mut(65_536)
        .zip(rl.data.par_chunks(65_536))
        .map(|(dst, src)| {
            let mut count = 0usize;
            if is_vel {
                for (d, &v) in dst.iter_mut().zip(src) {
                    let q = quantize_linear_velocity_inv(v, v_cap, inv_2cap);
                    *d = q;
                    if q > 0 {
                        count += 1;
                    }
                }
            } else {
                for (d, &v) in dst.iter_mut().zip(src) {
                    let q = quantize_log10_raymarch_inv(v, global_lo, inv_span);
                    *d = q;
                    if q > 0 {
                        count += 1;
                    }
                }
            }
            count
        })
        .sum();
    let byte_length = out.len();
    MultilevelLevel {
        level_index: rl.level_index,
        label: format!("L{}", rl.level_index),
        half_width_kpc: rl.half_width_kpc,
        voxel_kpc: rl.voxel_kpc,
        lo: global_lo,
        hi: global_hi,
        active_cells_used: rl.active_cells_used,
        non_empty_voxels: non_empty,
        byte_length,
        data: out,
    }
}

/// Generate a single nested level (`level_idx` in `0..5`, corresponding to `L0..L4` or `S0..S4`)
/// in exact `raymarch.js` x-fastest format so callers can stream `L0` immediately while
/// prewarming `L1..L4` asynchronously. Returns `Some((level, elapsed_ms))` for valid `level_idx`.
pub fn voxelize_single_level_with_bounds(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
    level_idx: usize,
    fixed_gas_bounds: Option<(f32, f32)>,
    fixed_star_bounds: Option<&[(f32, f32); 5]>,
) -> Option<(MultilevelLevel, f64)> {
    voxelize_single_level_with_stretch(
        snapshot,
        index,
        req,
        level_idx,
        fixed_gas_bounds,
        fixed_star_bounds,
        StretchMode::Manifest,
    )
}

/// Generate a single nested level (`level_idx` in `0..5`) using an explicit [`StretchMode`].
pub fn voxelize_single_level_with_stretch(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
    level_idx: usize,
    fixed_gas_bounds: Option<(f32, f32)>,
    fixed_star_bounds: Option<&[(f32, f32); 5]>,
    stretch: StretchMode,
) -> Option<(MultilevelLevel, f64)> {
    voxelize_single_level_with_stretch_and_bounds(
        snapshot,
        index,
        req,
        level_idx,
        fixed_gas_bounds,
        fixed_star_bounds,
        stretch,
        None,
    )
}

/// Generate a single nested level (`level_idx` in `0..5`) using an explicit [`StretchMode`]
/// and optional shared global `[z1, z2]` bounds across levels (`stretch_bounds_override`).
#[allow(clippy::too_many_arguments)]
pub fn voxelize_single_level_with_stretch_and_bounds(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
    level_idx: usize,
    fixed_gas_bounds: Option<(f32, f32)>,
    fixed_star_bounds: Option<&[(f32, f32); 5]>,
    stretch: StretchMode,
    stretch_bounds_override: Option<(f32, f32)>,
) -> Option<(MultilevelLevel, f64)> {
    let &frac = MULTILEVEL_HALF_FRACTIONS.get(level_idx)?;
    let t0 = Instant::now();
    let n = req.resolution.clamp(16, 256);
    let hw_full = clamp_half_width_kpc(req.half_width_kpc);
    let z_red = req.redshift.unwrap_or(snapshot.meta.redshift);

    if req.field == VolumeField::StarsGri {
        if let Some(bounds) = fixed_star_bounds {
            let (lvl_lo, lvl_hi) = bounds[level_idx];
            let level = deposit_stars_gri_level_quantized(
                snapshot,
                index,
                req.center_kpc,
                hw_full * frac,
                hw_full,
                n,
                level_idx,
                lvl_lo,
                lvl_hi,
            );
            return Some((level, t0.elapsed().as_secs_f64() * 1000.0));
        }
        let rl = deposit_stars_gri_level(
            snapshot,
            index,
            req.center_kpc,
            hw_full * frac,
            hw_full,
            n,
            level_idx,
        );
        let lo = if rl.lo.is_finite() {
            rl.lo
        } else {
            STARS_LEVEL_BOUNDS[level_idx].0
        };
        let hi = if rl.hi.is_finite() && (rl.hi - lo) >= 1e-4 {
            rl.hi
        } else {
            (lo + 1.0).max(STARS_LEVEL_BOUNDS[level_idx].1)
        };
        let level = quantize_stars_level(rl, lo, hi);
        return Some((level, t0.elapsed().as_secs_f64() * 1000.0));
    }

    let rl = deposit_gas_level(
        snapshot,
        index,
        req.center_kpc,
        hw_full * frac,
        n,
        req.field,
        z_red,
        level_idx,
        req.model,
    );
    let (lo, hi) = match stretch {
        StretchMode::Manifest => {
            if let Some((lo, hi)) = fixed_gas_bounds {
                (lo, hi)
            } else if !rl.min_val.is_finite() || !rl.max_val.is_finite() {
                (0.0, 1.0)
            } else if (rl.max_val - rl.min_val) < 1e-4 {
                (rl.min_val, rl.min_val + 1.0)
            } else {
                (rl.min_val, rl.max_val)
            }
        }
        other_mode => match stretch_bounds_override {
            Some((glo, ghi)) if glo.is_finite() && ghi.is_finite() && ghi > glo => (glo, ghi),
            _ => compute_stretch_limits(&rl.data, other_mode, fixed_gas_bounds),
        },
    };
    let is_vel = req.field.is_linear_velocity();
    let is_linear = req.field.is_linear_encoding();
    let level = if stretch != StretchMode::Manifest && !is_linear {
        let out = quantize_with_stretch(&rl.data, stretch, lo, hi, true);
        let non_empty = out.iter().filter(|&&b| b > 0).count();
        let byte_length = out.len();
        MultilevelLevel {
            level_index: rl.level_index,
            label: format!("L{}", rl.level_index),
            half_width_kpc: rl.half_width_kpc,
            voxel_kpc: rl.voxel_kpc,
            lo,
            hi,
            active_cells_used: rl.active_cells_used,
            non_empty_voxels: non_empty,
            byte_length,
            data: out,
        }
    } else {
        quantize_gas_level(rl, lo, hi, is_vel)
    };
    Some((level, t0.elapsed().as_secs_f64() * 1000.0))
}

/// Generate 5 concentric nested levels (`L0..L4` or `S0..S4`) in exact `raymarch.js` x-fastest
/// format using optional explicit quantization bounds (avoiding double quantization).
pub fn voxelize_multilevel_with_bounds(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
    fixed_gas_bounds: Option<(f32, f32)>,
    fixed_star_bounds: Option<&[(f32, f32); 5]>,
) -> MultilevelVolume {
    voxelize_multilevel_with_stretch(
        snapshot,
        index,
        req,
        fixed_gas_bounds,
        fixed_star_bounds,
        StretchMode::Manifest,
    )
}

/// Generate 5 concentric nested levels (`L0..L4` or `S0..S4`) in exact `raymarch.js` x-fastest
/// format using an explicit [`StretchMode`] (`manifest`, `minmax`, `zscale`, `asinh`, `percentile`).
pub fn voxelize_multilevel_with_stretch(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
    fixed_gas_bounds: Option<(f32, f32)>,
    fixed_star_bounds: Option<&[(f32, f32); 5]>,
    stretch: StretchMode,
) -> MultilevelVolume {
    let t0 = Instant::now();
    let n = req.resolution.clamp(16, 256);
    let hw_full = clamp_half_width_kpc(req.half_width_kpc);
    let z_red = req.redshift.unwrap_or(snapshot.meta.redshift);

    if req.field == VolumeField::StarsGri {
        let mut global_lo = f32::INFINITY;
        let mut global_hi = f32::NEG_INFINITY;

        let levels: Vec<MultilevelLevel> = if let Some(bounds) = fixed_star_bounds {
            // Single-pass quantized deposition per level: eliminates 5 * 268 MB = 1.34 GB
            // intermediate `Vec<f32>` buffers at 256^3 while saturating Rayon across slabs.
            let mut out_levels = Vec::with_capacity(MULTILEVEL_HALF_FRACTIONS.len());
            for (li, &frac) in MULTILEVEL_HALF_FRACTIONS.iter().enumerate() {
                let (lvl_lo, lvl_hi) = bounds[li];
                let (lvl, raw_lo, raw_hi) = deposit_stars_gri_level_quantized_with_minmax(
                    snapshot,
                    index,
                    req.center_kpc,
                    hw_full * frac,
                    hw_full,
                    n,
                    li,
                    lvl_lo,
                    lvl_hi,
                );
                if raw_lo.is_finite() && raw_lo < global_lo {
                    global_lo = raw_lo;
                }
                if raw_hi.is_finite() && raw_hi > global_hi {
                    global_hi = raw_hi;
                }
                out_levels.push(lvl);
            }
            if !global_lo.is_finite() || !global_hi.is_finite() {
                global_lo = STARS_LEVEL_BOUNDS[0].0;
                global_hi = STARS_LEVEL_BOUNDS[4].1;
            } else if (global_hi - global_lo) < 1e-4 {
                global_hi = global_lo + 1.0;
            }
            out_levels
        } else {
            // Deposit and immediately quantize each non-degenerate level one at a time
            // (each level internally parallelizes across slabs and voxel chunks), dropping
            // its 268 MB intermediate `rgba_linear` buffer before moving to the next level.
            let n_levels = MULTILEVEL_HALF_FRACTIONS.len();
            let mut ready: Vec<Option<MultilevelLevel>> = (0..n_levels).map(|_| None).collect();
            let mut deferred: Vec<Option<RawStarsLevel>> = (0..n_levels).map(|_| None).collect();
            for (li, &frac) in MULTILEVEL_HALF_FRACTIONS.iter().enumerate() {
                let rl = deposit_stars_gri_level(
                    snapshot,
                    index,
                    req.center_kpc,
                    hw_full * frac,
                    hw_full,
                    n,
                    li,
                );
                if rl.lo.is_finite() && rl.lo < global_lo {
                    global_lo = rl.lo;
                }
                if rl.hi.is_finite() && rl.hi > global_hi {
                    global_hi = rl.hi;
                }
                if rl.lo.is_finite() && rl.hi.is_finite() && (rl.hi - rl.lo) >= 1e-4 {
                    let (lvl_lo, lvl_hi) = (rl.lo, rl.hi);
                    ready[li] = Some(quantize_stars_level(rl, lvl_lo, lvl_hi));
                } else {
                    deferred[li] = Some(rl);
                }
            }
            if !global_lo.is_finite() || !global_hi.is_finite() {
                global_lo = STARS_LEVEL_BOUNDS[0].0;
                global_hi = STARS_LEVEL_BOUNDS[4].1;
            } else if (global_hi - global_lo) < 1e-4 {
                global_hi = global_lo + 1.0;
            }
            ready
                .into_iter()
                .zip(deferred)
                .map(|(r, d)| match r {
                    Some(lvl) => lvl,
                    None => {
                        let rl = d.expect("either ready or deferred level must be populated");
                        let lo = if rl.lo.is_finite() { rl.lo } else { global_lo };
                        let hi = if rl.hi.is_finite() && (rl.hi - lo) >= 1e-4 {
                            rl.hi
                        } else {
                            (lo + 1.0).max(global_hi)
                        };
                        quantize_stars_level(rl, lo, hi)
                    }
                })
                .collect()
        };

        return MultilevelVolume {
            resolution: n,
            center_kpc: req.center_kpc,
            half_width_kpc: hw_full,
            field: req.field,
            field_name: req.field.canonical_name(),
            units: req.field.units().to_string(),
            channels: 4,
            lo: global_lo,
            hi: global_hi,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            levels,
        };
    }

    // Gas / Ion / Thermodynamic / Emission 5-level parallel deposition
    let raw_levels: Vec<RawGasLevel> = MULTILEVEL_HALF_FRACTIONS
        .par_iter()
        .enumerate()
        .map(|(li, &frac)| {
            deposit_gas_level(
                snapshot,
                index,
                req.center_kpc,
                hw_full * frac,
                n,
                req.field,
                z_red,
                li,
                req.model,
            )
        })
        .collect();

    let (global_lo, global_hi) = match stretch {
        StretchMode::Manifest => {
            if let Some((lo, hi)) = fixed_gas_bounds {
                (lo, hi)
            } else {
                let mut lo = f32::INFINITY;
                let mut hi = f32::NEG_INFINITY;
                for rl in &raw_levels {
                    if rl.min_val.is_finite() && rl.min_val < lo {
                        lo = rl.min_val;
                    }
                    if rl.max_val.is_finite() && rl.max_val > hi {
                        hi = rl.max_val;
                    }
                }
                if !lo.is_finite() || !hi.is_finite() {
                    (0.0, 1.0)
                } else if (hi - lo) < 1e-4 {
                    (lo, lo + 1.0)
                } else {
                    (lo, hi)
                }
            }
        }
        other_mode => {
            // Strictly gather finite non-empty voxels across all levels before fitting stretch bounds
            let mut finite_sample = Vec::with_capacity(raw_levels.len() * 2048);
            for rl in &raw_levels {
                for &v in &rl.data {
                    if v.is_finite() {
                        finite_sample.push(v);
                    }
                }
            }
            compute_stretch_limits(&finite_sample, other_mode, fixed_gas_bounds)
        }
    };

    let is_vel = req.field.is_linear_velocity();
    let use_stretched_quant = stretch != StretchMode::Manifest;

    let levels: Vec<MultilevelLevel> = raw_levels
        .into_par_iter()
        .map(|rl| {
            if use_stretched_quant && !is_vel {
                let out = quantize_with_stretch(&rl.data, stretch, global_lo, global_hi, true);
                let non_empty = out.iter().filter(|&&b| b > 0).count();
                let byte_length = out.len();
                MultilevelLevel {
                    level_index: rl.level_index,
                    label: format!("L{}", rl.level_index),
                    half_width_kpc: rl.half_width_kpc,
                    voxel_kpc: rl.voxel_kpc,
                    lo: global_lo,
                    hi: global_hi,
                    active_cells_used: rl.active_cells_used,
                    non_empty_voxels: non_empty,
                    byte_length,
                    data: out,
                }
            } else {
                quantize_gas_level(rl, global_lo, global_hi, is_vel)
            }
        })
        .collect();

    MultilevelVolume {
        resolution: n,
        center_kpc: req.center_kpc,
        half_width_kpc: hw_full,
        field: req.field,
        field_name: req.field.canonical_name(),
        units: req.field.units().to_string(),
        channels: 1,
        lo: global_lo,
        hi: global_hi,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        levels,
    }
}

/// Generate 5 concentric nested levels (`L0..L4` or `S0..S4`) with automatic dynamic quantization bounds.
pub fn voxelize_multilevel(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
) -> MultilevelVolume {
    voxelize_multilevel_with_bounds(snapshot, index, req, None, None)
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `/api/volume` computes the stretch limits once and quantizes directly; that must
    /// give the same bytes as `to_u8_stretched`, which recomputes them.
    #[test]
    fn single_pass_stretch_matches_to_u8_stretched() {
        let n = 12;
        let data: Vec<f32> = (0..n * n * n)
            .map(|i| {
                let x = i as f32;
                if i % 97 == 0 { f32::NAN } else { (x * 0.37).sin() * 3.0 + (x * 0.011).cos() }
            })
            .collect();
        let finite = data.iter().copied().filter(|v| v.is_finite());
        let (lo, hi) = finite.fold((f32::MAX, f32::MIN), |(a, b), v| (a.min(v), b.max(v)));
        let cube = VolumeCube {
            resolution: n,
            center_kpc: [0.0; 3],
            half_width_kpc: 1.0,
            field: VolumeField::NH,
            units: String::new(),
            min_val: lo,
            max_val: hi,
            active_cells_used: 0,
            elapsed_ms: 0.0,
            uvb_warning: None,
            data,
        };
        for mode in [
            StretchMode::ZScale,
            StretchMode::Percentile,
            StretchMode::HistogramEqualization,
            StretchMode::Asinh,
            StretchMode::Log,
        ] {
            let (z1, z2) = compute_stretch_limits(&cube.data, mode, Some((lo, hi)));
            let single = quantize_with_stretch(&cube.data, mode, z1, z2, true);
            let (twice, _, _) = cube.to_u8_stretched(mode, Some((z1, z2)));
            assert_eq!(single, twice, "{mode:?}");
            // Void NaNs must stay 0 while finite min_val stays >= 1
            for (i, &v) in cube.data.iter().enumerate() {
                if !v.is_finite() {
                    assert_eq!(twice[i], 0, "{mode:?} void voxel must map to 0");
                } else {
                    assert!(twice[i] >= 1, "{mode:?} finite voxel must map to >= 1");
                }
            }
        }
    }

    #[test]
    fn to_u8_quantized_preserves_sub_micro_emissivity_dynamic_range() {
        let mut data = vec![f32::NAN; 64];
        for i in 0..48 {
            let frac = (i as f32) / 47.0;
            data[16 + i] = 1e-24 + (1e-18 - 1e-24) * frac;
        }
        let cube = VolumeCube {
            resolution: 4,
            center_kpc: [0.0; 3],
            half_width_kpc: 10.0,
            field: VolumeField::SbLine(0),
            units: VolumeField::SbLine(0).units().to_string(),
            min_val: 1e-24,
            max_val: 1e-18,
            active_cells_used: 48,
            elapsed_ms: 0.0,
            uvb_warning: None,
            data,
        };
        let q = cube.to_u8_quantized();
        assert!(q[..16].iter().all(|&b| b == 0), "NaN void must remain 0");
        assert_eq!(q[16], 1, "min emissivity must map to 1");
        assert_eq!(q[63], 255, "max emissivity must map to 255");
        assert!(q[40] > 100 && q[40] < 160, "mid emissivity quantized unexpectedly: {}", q[40]);
    }

    #[test]
    fn test_r19_sb_line_f32_no_underflow_and_model_provenance() {
        // Gas cell with low emissivity log10(eps) in [-48.0, -40.0] (previously underflowed to 0.0_f32)
        let log_nh = -6.0_f64;
        let log_z = -2.0_f64;
        let log_t = 4.2_f64;
        let log_eps = crate::emissivity::log10_emissivity(0, log_nh, log_z, log_t);
        assert!(
            (-48.0..=-35.0).contains(&log_eps),
            "Expected faint Ha emissivity in [-48, -35], got {log_eps:.2}"
        );
        let snap = GasSnapshot {
            meta: crate::snapshot::SnapshotMeta {
                name: "faint-sb-test".to_string(),
                format: crate::snapshot::SimFormat::Synthetic,
                num_cells: 1,
                redshift: 0.0,
                box_size_kpc: 40.0,
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                center_kpc: [0.0; 3],
                rvir_kpc: 20.0,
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
            x_kpc: vec![0.0],
            y_kpc: vec![0.0],
            z_kpc: vec![0.0],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            nh_cm3: vec![10.0_f64.powf(log_nh) as f32],
            temp_k: vec![10.0_f64.powf(log_t) as f32],
            metallicity_zsun: vec![10.0_f64.powf(log_z) as f32],
            hsml_kpc: vec![5.0],
            mass_msun: vec![1.0e6],
            x_hi: vec![0.0],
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
        };
        let idx = SpatialIndex::build(&snap);
        let cube = voxelize_cube(
            &snap,
            &idx,
            &VolumeRequest {
                center_kpc: [0.0; 3],
                half_width_kpc: 20.0,
                resolution: 16,
                field: VolumeField::SbLine(0),
                redshift: Some(0.0),
                model: crate::ionization::IonizationModel::Cloudy23Fg20,
            },
        );
        let max_v = cube.data.iter().copied().fold(0.0_f32, f32::max);
        assert!(
            max_v > 0.0 && max_v.is_finite(),
            "Faint SbLine f32 cube must not underflow to 0.0_f32 (log_eps={log_eps:.2}, max_v={max_v:e})"
        );
        let warn = cube
            .uvb_warning
            .as_deref()
            .expect("Requesting c23-fg20 for SbLine must emit provenance warning");
        assert!(
            warn.contains("c23-fg20") && warn.contains("c17.03"),
            "Unexpected SbLine warning: {warn}"
        );
    }

    #[test]
    fn test_temet_thermodynamic_fields_physics() {
        let pth = evaluate_cell_field(VolumeField::Pth, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!((pth - (1e-2_f64 * 5e7).log10()).abs() < 1e-9);

        let k_ent = evaluate_cell_field(VolumeField::K, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!(k_ent > 1.7 && k_ent < 2.2, "ICM entropy log10(K) out of range: {k_ent}");

        let em = evaluate_cell_field(VolumeField::EM, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!((em - (1e-4_f64 * (5e7_f64).sqrt()).log10()).abs() < 1e-9);

        let tcool = evaluate_cell_field(VolumeField::Tcool, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!(tcool > -1.0 && tcool < 1.2, "ICM tcool log10(Gyr) unexpected: {tcool}");

        let mach = evaluate_cell_field(VolumeField::Mach, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!(mach > 0.3 && mach < 0.7, "ICM Mach unexpected: {mach}");
    }

    #[test]
    fn test_on_demand_128_voxelizer() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(40_000, 42);
        snap.apply_eeos_cold_phase();
        let idx = SpatialIndex::build(&snap);

        let req = VolumeRequest {
            center_kpc: [15.0, -10.0, 5.0],
            half_width_kpc: 120.0,
            resolution: 64,
            field: VolumeField::Pth,
            redshift: Some(0.0),
            model: Default::default(),
        };
        let cube = voxelize_cube(&snap, &idx, &req);
        assert_eq!(cube.data.len(), 64 * 64 * 64);
        assert!(cube.active_cells_used > 1000);
        assert!(cube.max_val > cube.min_val);
        assert_eq!(cube.to_f32_le_bytes().len(), 64 * 64 * 64 * 4);

        let sb_field = VolumeField::from_name("SB_Ha_6563").expect("SB_Ha_6563 should parse");
        assert_eq!(sb_field.units(), "erg s^-1 cm^-3");
        let sb_req = VolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 120.0,
            resolution: 32,
            field: sb_field,
            redshift: Some(0.0),
            model: Default::default(),
        };
        let sb_cube = voxelize_cube(&snap, &idx, &sb_req);
        assert_eq!(sb_cube.data.len(), 32 * 32 * 32);
        assert!(sb_cube.min_val >= 0.0);
        assert!(sb_cube.max_val > 0.0);
    }

    #[test]
    fn test_voxelize_extensive_field_conserves_integral() {
        // Extensive fields are deposited as sum(val * V_cell * W) / V_vox, so when every kernel
        // footprint lies inside the box, sum(voxels) * V_vox must equal sum(val * V_cell).
        let snap = GasSnapshot::generate_synthetic_cgm(20_000, 7);
        let idx = SpatialIndex::build(&snap);
        let (n, hw) = (64_usize, 600.0_f64);
        let dx = 2.0 * hw / n as f64;
        let ovi = VolumeField::from_name("OVI").expect("OVI should parse");
        for field in [VolumeField::NH, ovi] {
            let mut expected = 0.0;
            for cid in 0..snap.x_kpc.len() {
                let (vol, h) =
                    cell_volume_and_h_kpc(snap.mass_msun[cid], snap.nh_cm3[cid], snap.hsml_kpc[cid]);
                let reach = h.max(GAS_H_MIN_VOX as f64 * dx) + dx;
                let extent = [snap.x_kpc[cid], snap.y_kpc[cid], snap.z_kpc[cid]]
                    .iter()
                    .fold(0.0_f64, |m, &c| m.max((c as f64).abs()));
                assert!(extent + reach < hw, "cell {cid} footprint leaves the box");
                expected += evaluate_cell_linear_snapshot(field, &snap, cid, 0.0) * vol;
            }
            let req = VolumeRequest {
                center_kpc: [0.0, 0.0, 0.0],
                half_width_kpc: hw,
                resolution: n,
                field,
                redshift: Some(0.0),
                model: Default::default(),
            };
            let cube = voxelize_cube_raw(&snap, &idx, &req);
            let got: f64 = cube
                .data
                .iter()
                .filter(|v| v.is_finite())
                .map(|&v| 10f64.powf(v as f64))
                .sum::<f64>()
                * dx.powi(3);
            let rel = (got / expected - 1.0).abs();
            assert!(rel < 0.03, "{field:?}: voxel integral {got:.4e} vs cells {expected:.4e} ({rel:.4})");
        }
    }

    #[test]
    fn exact_deposition_conserves_extensive_integral() {
        // Exact deposition: sum(voxels) * V_vox == sum(val * V_cell) for footprints inside the box,
        // limited only by the f32 log10 storage of the cube (~1e-6), for any h / voxel.
        let snap = GasSnapshot::generate_synthetic_cgm(2_000, 11);
        let idx = SpatialIndex::build(&snap);
        let (n, hw) = (32_usize, 600.0_f64);
        let dx = 2.0 * hw / n as f64;
        let ovi = VolumeField::from_name("OVI").expect("OVI should parse");
        for field in [VolumeField::NH, ovi] {
            let mut expected = 0.0;
            for cid in 0..snap.x_kpc.len() {
                let (vol, h) =
                    cell_volume_and_h_kpc(snap.mass_msun[cid], snap.nh_cm3[cid], snap.hsml_kpc[cid]);
                let extent = [snap.x_kpc[cid], snap.y_kpc[cid], snap.z_kpc[cid]]
                    .iter()
                    .fold(0.0_f64, |m, &c| m.max((c as f64).abs()));
                assert!(extent + h + dx < hw, "cell {cid} footprint leaves the box");
                let v = evaluate_cell_linear_snapshot(field, &snap, cid, 0.0);
                if v.is_finite() && v > 0.0 {
                    expected += v * vol;
                }
            }
            for kernel in [SphKernel::CubicSpline, SphKernel::WendlandC2] {
                let req = VolumeRequest {
                    center_kpc: [0.0, 0.0, 0.0],
                    half_width_kpc: hw,
                    resolution: n,
                    field,
                    redshift: Some(0.0),
                    model: Default::default(),
                };
                let cube = voxelize_cube_raw_with(&snap, &idx, &req, Deposition::Exact(kernel));
                let got: f64 = cube
                    .data
                    .iter()
                    .filter(|v| v.is_finite())
                    .map(|&v| 10f64.powf(v as f64))
                    .sum::<f64>()
                    * dx.powi(3);
                let rel = (got / expected - 1.0).abs();
                assert!(rel < 1e-5, "{field:?} {kernel:?}: {got:.6e} vs {expected:.6e} ({rel:.2e})");
            }
        }
    }

    #[test]
    fn test_voxelize_multilevel_gas_nested_extents_and_core() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(40_000, 42);
        snap.apply_eeos_cold_phase();
        let idx = SpatialIndex::build(&snap);

        let hw = 400.0;
        let n = 32;
        let req = MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: hw,
            resolution: n,
            field: VolumeField::NH,
            redshift: Some(0.0),
            model: Default::default(),
        };
        let mv = voxelize_multilevel(&snap, &idx, &req);
        assert_eq!(mv.resolution, n);
        assert_eq!(mv.channels, 1);
        assert_eq!(mv.levels.len(), 5);
        assert!(mv.hi > mv.lo, "Expected hi > lo, got [{}, {}]", mv.lo, mv.hi);

        // Verify exact concentric nested extents: 400, 100, 25, 6.25, 1.5 kpc
        for (i, &frac) in MULTILEVEL_HALF_FRACTIONS.iter().enumerate() {
            assert!((mv.levels[i].half_width_kpc - frac * hw).abs() < 1e-9);
            assert_eq!(mv.levels[i].label, format!("L{i}"));
        }

        for lvl in &mv.levels {
            assert_eq!(lvl.data.len(), n * n * n);
            assert_eq!(lvl.byte_length, n * n * n);
            assert!(lvl.active_cells_used > 0, "{} should have active cells", lvl.label);
        }
        // L1 and L2 must have high volume-filling coverage via coarse prolongation
        assert!(
            mv.levels[1].non_empty_voxels > (n * n * n) / 2,
            "L1 should be volume-filling, got {}",
            mv.levels[1].non_empty_voxels
        );

        // Verify central core of L2 is non-empty and dense (x-fastest: c + n*(c + n*c))
        let c = n / 2;
        let center_idx = c + n * (c + n * c);
        let q_center = mv.levels[2].data[center_idx];
        assert!(
            q_center > 0,
            "Central core voxel of L2 must be non-empty (got q={q_center})"
        );
        assert_eq!(mv.to_concatenated_bytes().len(), 5 * n * n * n);

        for name in ["HI", "OVI", "OVIII", "Pth", "SB_Ha_6563"] {
            let f = VolumeField::from_name(name).unwrap_or_else(|| panic!("Failed to parse {name}"));
            let mv_f = voxelize_multilevel(
                &snap,
                &idx,
                &MultilevelVolumeRequest {
                    center_kpc: [0.0, 0.0, 0.0],
                    half_width_kpc: hw,
                    resolution: 16,
                    field: f,
                    redshift: Some(0.0),
                    model: Default::default(),
                },
            );
            assert_eq!(mv_f.levels.len(), 5);
            assert!(
                mv_f.levels[2].non_empty_voxels > 0,
                "{name} L2 core must be non-empty"
            );
        }
    }

    #[test]
    fn test_voxelize_multilevel_stars_gri_rgba8() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(40_000, 42);
        snap.apply_eeos_cold_phase();
        let idx = SpatialIndex::build(&snap);

        let field = VolumeField::from_name("stars_gri").expect("stars_gri should parse");
        assert_eq!(field, VolumeField::StarsGri);

        let n = 24;
        let mv = voxelize_multilevel(
            &snap,
            &idx,
            &MultilevelVolumeRequest {
                center_kpc: [0.0, 0.0, 0.0],
                half_width_kpc: 400.0,
                resolution: n,
                field,
                redshift: Some(0.0),
                model: Default::default(),
            },
        );
        assert_eq!(mv.channels, 4);
        assert_eq!(mv.levels.len(), 5);
        assert_eq!(mv.to_concatenated_bytes().len(), 5 * 4 * n * n * n);
        for lvl in &mv.levels {
            assert_eq!(lvl.data.len(), 4 * n * n * n);
            assert!(lvl.non_empty_voxels > 0);
        }

        // Central core S2 must have non-zero stellar RGB and valid SKIRT 3D dust alpha (1..=254, never 255)
        let s2 = &mv.levels[2];
        let mut max_rgb = 0u8;
        let mut max_alpha = 0u8;
        for px in s2.data.as_chunks::<4>().0 {
            max_rgb = max_rgb.max(px[0]).max(px[1]).max(px[2]);
            max_alpha = max_alpha.max(px[3]);
            assert!(px[3] <= 254, "3D dust alpha must stay in 0..=254 (255 is sentinel)");
        }
        assert!(max_rgb > 10, "S2 stars_gri must have bright RGB starlight");
        assert!(max_alpha > 0, "S2 stars_gri must have non-zero SKIRT dust alpha");
    }

    #[test]
    fn test_radial_cosine_taper_smooth_boundary() {
        let r_mask = 64.0_f64;
        // Flat unity inside 0.82 * r_mask
        assert!((radial_cosine_taper(0.0, r_mask) - 1.0).abs() < 1e-12);
        let r_in = 0.82 * r_mask;
        assert!((radial_cosine_taper(r_in * r_in, r_mask) - 1.0).abs() < 1e-12);
        // Smooth raised-cosine midpoint at 0.91 * r_mask -> 0.5
        let r_mid = 0.91 * r_mask;
        assert!((radial_cosine_taper(r_mid * r_mid, r_mask) - 0.5).abs() < 1e-12);
        // Strictly monotonic decay across [0.82, 1.0] * r_mask
        let mut prev = 1.0_f64;
        for step in 1..=18 {
            let frac = 0.82 + 0.01 * step as f64;
            let r = frac * r_mask;
            let val = radial_cosine_taper(r * r, r_mask);
            assert!(val <= prev + 1e-12, "taper must be non-increasing at frac={frac}");
            prev = val;
        }
        // Zero at and beyond r_mask
        assert_eq!(radial_cosine_taper(r_mask * r_mask, r_mask), 0.0);
        assert_eq!(radial_cosine_taper((1.05 * r_mask).powi(2), r_mask), 0.0);
    }

    #[test]
    fn test_voxelize_single_level_matches_multilevel_with_bounds() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(12_000)).unwrap();
        let idx = SpatialIndex::build(&snap);
        let req = MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: (snap.meta.box_size_kpc * 0.5).max(1.0),
            resolution: 16,
            field: VolumeField::NH,
            redshift: None,
            model: Default::default(),
        };
        let bounds = Some((-6.0_f32, 0.7_f32));
        let full = voxelize_multilevel_with_bounds(&snap, &idx, &req, bounds, None);
        for (li, expected) in full.levels.iter().enumerate().take(5) {
            let (single, _ms) =
                voxelize_single_level_with_bounds(&snap, &idx, &req, li, bounds, None).unwrap();
            assert_eq!(single.label, expected.label);
            assert_eq!(single.data, expected.data);
        }
        assert!(voxelize_single_level_with_bounds(&snap, &idx, &req, 5, bounds, None).is_none());

        // StarsGri parity check
        let star_req = MultilevelVolumeRequest {
            field: VolumeField::StarsGri,
            ..req
        };
        let full_stars =
            voxelize_multilevel_with_bounds(&snap, &idx, &star_req, None, Some(&STARS_LEVEL_BOUNDS));
        let (s0, _ms) = voxelize_single_level_with_bounds(
            &snap,
            &idx,
            &star_req,
            0,
            None,
            Some(&STARS_LEVEL_BOUNDS),
        )
        .unwrap();
        assert_eq!(s0.label, "S0");
        assert_eq!(s0.data, full_stars.levels[0].data);
    }

    #[test]
    fn test_voxelize_multimessenger_fields_bmag_plasmabeta_comptony_ksz() {
        for preset in ["demo-cgm", "demo-icm"] {
            let snap = GasSnapshot::load_preset(preset, Some(15_000)).unwrap();
            assert!(snap.has_bfield());
            let idx = SpatialIndex::build(&snap);
            let hw = (snap.meta.box_size_kpc * 0.45).max(1.0);

            for (name, expected_field) in [
                ("Bmag", VolumeField::Bmag),
                ("PlasmaBeta", VolumeField::PlasmaBeta),
                ("ComptonY", VolumeField::ComptonY),
                ("Ksz", VolumeField::Ksz),
            ] {
                let parsed = VolumeField::from_name(name)
                    .unwrap_or_else(|| panic!("VolumeField::from_name({name}) failed"));
                assert_eq!(parsed, expected_field);
                let cube = voxelize_cube_raw(
                    &snap,
                    &idx,
                    &VolumeRequest {
                        center_kpc: [0.0, 0.0, 0.0],
                        half_width_kpc: hw,
                        resolution: 16,
                        field: parsed,
                        redshift: None,
                        model: Default::default(),
                    },
                );
                let finite_vals: Vec<f32> = cube.data.iter().copied().filter(|v| v.is_finite()).collect();
                assert!(
                    finite_vals.len() > 100,
                    "{preset}/{name}: expected >100 finite voxels, got {}",
                    finite_vals.len()
                );
                assert!(
                    cube.max_val > cube.min_val + 1e-6,
                    "{preset}/{name}: expected non-degenerate range, got [{}, {}]",
                    cube.min_val,
                    cube.max_val
                );
            }
        }
    }

    #[test]
    fn test_voxelize_h2_and_sfr_fields() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(15_000)).unwrap();
        let idx = SpatialIndex::build(&snap);
        for (name, expected_field) in [("H2", VolumeField::H2), ("SFR", VolumeField::Sfr)] {
            let parsed = VolumeField::from_name(name)
                .unwrap_or_else(|| panic!("VolumeField::from_name({name}) failed"));
            assert_eq!(parsed, expected_field);
            assert!(parsed.is_extensive_density());
            let cube = voxelize_cube_raw(
                &snap,
                &idx,
                &VolumeRequest {
                    center_kpc: [0.0, 0.0, 0.0],
                    half_width_kpc: 25.0,
                    resolution: 16,
                    field: parsed,
                    redshift: None,
                    model: Default::default(),
                },
            );
            let finite_vals: Vec<f32> = cube.data.iter().copied().filter(|v| v.is_finite()).collect();
            assert!(
                finite_vals.len() > 20,
                "{name}: expected >20 finite disk voxels, got {}",
                finite_vals.len()
            );
            assert!(
                cube.max_val > cube.min_val + 1e-6,
                "{name}: expected non-degenerate range, got [{}, {}]",
                cube.min_val,
                cube.max_val
            );
        }
    }

    #[test]
    fn test_m4_q2_fast_numerical_equivalence_below_1e5() {
        let mut max_err = 0.0_f64;
        for step in 0..=20_000 {
            let q = (step as f64) / 20_000.0;
            let q2 = (q * q) as f32;
            let exact = sph_cubic_spline(q);
            let fast = sph_m4_from_q2_fast(q2) as f64;
            let err = (fast - exact).abs();
            if err > max_err {
                max_err = err;
            }
            assert!(
                err < 1e-5,
                "M4 fast error {err:.3e} >= 1e-5 at q={q} (fast={fast}, exact={exact})"
            );
        }
        assert!(max_err < 1e-5);
    }

    #[test]
    fn test_adaptive_star_hsml_fallback_and_direct_quantize_parity() {
        use crate::snapshot::StarParticles;

        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let n_stars = 256usize;
        let mut x = Vec::with_capacity(n_stars);
        let mut y = Vec::with_capacity(n_stars);
        let mut z = Vec::with_capacity(n_stars);
        let mut lum_g = Vec::with_capacity(n_stars);
        let mut lum_r = Vec::with_capacity(n_stars);
        let mut lum_i = Vec::with_capacity(n_stars);
        for i in 0..n_stars {
            let t = (i as f32 + 0.5) / (n_stars as f32);
            let r = 0.3 + 40.0 * t * t;
            let phi = i as f32 * 0.71;
            x.push(r * phi.cos());
            y.push(r * phi.sin());
            z.push((t - 0.5) * 1.2);
            lum_g.push(1.2e7);
            lum_r.push(1.0e7);
            lum_i.push(0.9e7);
        }
        let est = estimate_adaptive_star_hsml_kpc(&x, &y, &z);
        assert_eq!(est.len(), n_stars);
        assert!(est.iter().all(|&h| (0.02..=25.0).contains(&h)));
        assert!(
            est[n_stars - 1] > est[0],
            "outer halo star smoothing ({}) should exceed inner disk smoothing ({})",
            est[n_stars - 1],
            est[0]
        );
        // Flat placeholder 0.35 triggers adaptive fallback
        assert!(star_hsml_needs_adaptive_fallback(&vec![0.35_f32; n_stars]));
        assert!(!star_hsml_needs_adaptive_fallback(&est));

        snap.stars = Some(StarParticles {
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            hsml_kpc: est,
            lum_g,
            lum_r,
            lum_i,
            ..Default::default()
        });

        let idx = SpatialIndex::build(&snap);
        let req = MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 200.0,
            resolution: 24,
            field: VolumeField::StarsGri,
            redshift: None,
            model: Default::default(),
        };
        let full =
            voxelize_multilevel_with_bounds(&snap, &idx, &req, None, Some(&STARS_LEVEL_BOUNDS));
        for (li, expected) in full.levels.iter().enumerate().take(5) {
            let (single, _ms) = voxelize_single_level_with_bounds(
                &snap,
                &idx,
                &req,
                li,
                None,
                Some(&STARS_LEVEL_BOUNDS),
            )
            .unwrap();
            assert_eq!(single.data, expected.data, "bit-exact mismatch at S{li}");
            assert_eq!(single.non_empty_voxels, expected.non_empty_voxels);
        }
    }

    #[test]
    fn test_volume_h2_uses_cloudy_neutral_fraction_when_xhi_missing() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        let n = snap.len();
        snap.nh_cm3[0] = 50.0;
        snap.temp_k[0] = 100.0;
        snap.metallicity_zsun[0] = 1.0;
        snap.meta.redshift = 0.0;
        snap.x_hi = vec![0.0; n];

        let f_hi = snap.neutral_fraction(0);
        assert!(f_hi > 0.5, "CLOUDY f_HI = {f_hi}");

        let n_h2_zero = evaluate_cell_linear_snapshot(VolumeField::H2, &snap, 0, 0.0);
        let expected = crate::hih2::cell_n_h2_cm3_br06(50.0, 100.0, f_hi, 1.0, 0.0);
        assert!(n_h2_zero > 0.0, "expected non-zero H2 density when x_hi = 0");
        assert!(
            ((n_h2_zero / expected) - 1.0).abs() < 1.0e-9,
            "volume H2 {n_h2_zero} vs expected {expected}"
        );

        // Also verify empty x_hi vector matches
        snap.x_hi.clear();
        let n_h2_empty = evaluate_cell_linear_snapshot(VolumeField::H2, &snap, 0, 0.0);
        assert!((n_h2_empty - n_h2_zero).abs() < 1.0e-12);
    }

    #[test]
    fn test_stars_gri_multilevel_exact_quantization_equivalence() {
        use crate::snapshot::StarParticles;

        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(2_000)).unwrap();
        let n_stars = 192usize;
        let mut x = Vec::with_capacity(n_stars);
        let mut y = Vec::with_capacity(n_stars);
        let mut z = Vec::with_capacity(n_stars);
        let mut lum_g = Vec::with_capacity(n_stars);
        let mut lum_r = Vec::with_capacity(n_stars);
        let mut lum_i = Vec::with_capacity(n_stars);
        for i in 0..n_stars {
            let t = (i as f32 + 0.5) / (n_stars as f32);
            let r = 0.5 + 35.0 * t * t;
            let phi = i as f32 * 0.83;
            x.push(r * phi.cos());
            y.push(r * phi.sin());
            z.push((t - 0.5) * 1.5);
            lum_g.push(1.4e7 * (1.0 + 0.2 * (i % 5) as f32));
            lum_r.push(1.0e7 * (1.0 + 0.1 * (i % 3) as f32));
            lum_i.push(0.8e7 * (1.0 + 0.15 * (i % 4) as f32));
        }
        let hsml = estimate_adaptive_star_hsml_kpc(&x, &y, &z);
        snap.stars = Some(StarParticles {
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            hsml_kpc: hsml,
            lum_g,
            lum_r,
            lum_i,
            ..Default::default()
        });

        let idx = SpatialIndex::build(&snap);
        let req = MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 200.0,
            resolution: 24,
            field: VolumeField::StarsGri,
            redshift: None,
            model: Default::default(),
        };

        // Reference sequential log10 min/max + sequential quantization from raw linear levels
        let raw_levels: Vec<RawStarsLevel> = MULTILEVEL_HALF_FRACTIONS
            .iter()
            .enumerate()
            .map(|(li, &frac)| {
                deposit_stars_gri_level(
                    &snap,
                    &idx,
                    req.center_kpc,
                    req.half_width_kpc * frac,
                    req.half_width_kpc,
                    req.resolution,
                    li,
                )
            })
            .collect();

        let mut ref_global_lo = f32::INFINITY;
        let mut ref_global_hi = f32::NEG_INFINITY;
        for rl in &raw_levels {
            let mut seq_lo = f32::INFINITY;
            let mut seq_hi = f32::NEG_INFINITY;
            for chunk in rl.rgba_linear.as_chunks::<4>().0 {
                for &ch in &chunk[..3] {
                    if ch > 1e-12 && ch.is_finite() {
                        let lv = ch.log10();
                        seq_lo = seq_lo.min(lv);
                        seq_hi = seq_hi.max(lv);
                    }
                }
            }
            assert_eq!(rl.lo.to_bits(), seq_lo.to_bits(), "linear min/max log10 must be bit-exact");
            assert_eq!(rl.hi.to_bits(), seq_hi.to_bits(), "linear min/max log10 must be bit-exact");
            if seq_lo.is_finite() {
                ref_global_lo = ref_global_lo.min(seq_lo);
            }
            if seq_hi.is_finite() {
                ref_global_hi = ref_global_hi.max(seq_hi);
            }
        }

        // 1. Fixed-bounds path (zero intermediate Vec<f32> buffers)
        let fixed_vol =
            voxelize_multilevel_with_bounds(&snap, &idx, &req, None, Some(&STARS_LEVEL_BOUNDS));
        assert_eq!(fixed_vol.lo.to_bits(), ref_global_lo.to_bits());
        assert_eq!(fixed_vol.hi.to_bits(), ref_global_hi.to_bits());
        for (li, (rl, lvl)) in raw_levels.iter().zip(fixed_vol.levels.iter()).enumerate() {
            let (lvl_lo, lvl_hi) = STARS_LEVEL_BOUNDS[li];
            let star_floor = 10.0_f32.powf(lvl_lo).max(1e-12);
            let dust_floor = 10.0_f32.powf(DUST_LOG_VMIN);
            let mut expected = vec![0u8; rl.rgba_linear.len()];
            let mut exp_non_empty = 0usize;
            for (dst, src) in expected
                .as_chunks_mut::<4>()
                .0
                .iter_mut()
                .zip(rl.rgba_linear.as_chunks::<4>().0)
            {
                dst[0] = if src[0] >= star_floor {
                    quantize_log10_raymarch(src[0].log10(), lvl_lo, lvl_hi)
                } else {
                    0
                };
                dst[1] = if src[1] >= star_floor {
                    quantize_log10_raymarch(src[1].log10(), lvl_lo, lvl_hi)
                } else {
                    0
                };
                dst[2] = if src[2] >= star_floor {
                    quantize_log10_raymarch(src[2].log10(), lvl_lo, lvl_hi)
                } else {
                    0
                };
                dst[3] = if src[3] >= dust_floor {
                    quantize_dust_raymarch(src[3].log10())
                } else {
                    0
                };
                if dst[0] > 0 || dst[1] > 0 || dst[2] > 0 || dst[3] > 0 {
                    exp_non_empty += 1;
                }
            }
            assert_eq!(lvl.data, expected, "fixed-bounds S{li} RGBA8 mismatch");
            assert_eq!(lvl.non_empty_voxels, exp_non_empty);
        }

        // 2. Dynamic-bounds path (immediate per-level quantization & drop)
        let dyn_vol = voxelize_multilevel_with_bounds(&snap, &idx, &req, None, None);
        assert_eq!(dyn_vol.lo.to_bits(), ref_global_lo.to_bits());
        assert_eq!(dyn_vol.hi.to_bits(), ref_global_hi.to_bits());
        for (li, (rl, lvl)) in raw_levels.into_iter().zip(dyn_vol.levels.iter()).enumerate() {
            let lo = if rl.lo.is_finite() { rl.lo } else { ref_global_lo };
            let hi = if rl.hi.is_finite() && (rl.hi - lo) >= 1e-4 {
                rl.hi
            } else {
                (lo + 1.0).max(ref_global_hi)
            };
            let ref_lvl = quantize_stars_level(rl, lo, hi);
            assert_eq!(lvl.data, ref_lvl.data, "dynamic-bounds S{li} RGBA8 mismatch");
            assert_eq!(lvl.non_empty_voxels, ref_lvl.non_empty_voxels);
            assert_eq!(lvl.lo.to_bits(), ref_lvl.lo.to_bits());
            assert_eq!(lvl.hi.to_bits(), ref_lvl.hi.to_bits());
        }
    }

    #[test]
    fn test_batch23_hoisted_trilinear_radial_taper_and_quantize_parity() {
        // 1. Hoisted trilinear sampling must be bit-identical to sample_coarse_trilinear
        let nc = 16usize;
        let n = 64usize;
        let scale = nc as f64 / n as f64;
        let nc2 = nc * nc;
        let grid: Vec<f64> = (0..(nc * nc2))
            .map(|i| ((i as f64) * 0.0137).sin() + 2.0)
            .collect();
        let x_lut: Vec<(usize, usize, f64)> = (0..n)
            .map(|ix| coarse_axis_bracket(ix as f64 + 0.5, nc, scale))
            .collect();
        for iz in (0..n).step_by(7) {
            let (z0, z1, tz) = coarse_axis_bracket(iz as f64 + 0.5, nc, scale);
            for iy in (0..n).step_by(5) {
                let (y0, y1, ty) = coarse_axis_bracket(iy as f64 + 0.5, nc, scale);
                let (b00, b10, b01, b11) = (
                    nc2 * z0 + nc * y0,
                    nc2 * z0 + nc * y1,
                    nc2 * z1 + nc * y0,
                    nc2 * z1 + nc * y1,
                );
                for (ix, &(x0, x1, tx)) in x_lut.iter().enumerate() {
                    let fast = sample_coarse_trilinear_hoisted(
                        &grid, b00, b10, b01, b11, x0, x1, tx, ty, tz,
                    );
                    let ref_v = sample_coarse_trilinear(
                        &grid,
                        nc,
                        ix as f64 + 0.5,
                        iy as f64 + 0.5,
                        iz as f64 + 0.5,
                        scale,
                    );
                    assert_eq!(fast.to_bits(), ref_v.to_bits());
                }
            }
        }

        // 2. RadialTaper must match radial_cosine_taper across interior, taper band, and exterior
        let r_mask = 32.0;
        let taper = RadialTaper::new(r_mask);
        for i in 0..=400 {
            let r = (i as f64) * 0.1;
            let r2 = r * r;
            assert_eq!(taper.eval_r2(r2).to_bits(), radial_cosine_taper(r2, r_mask).to_bits());
        }

        // 3. Parallel deposit_gas_level fused min/max and parallel quantize_gas_level parity
        let snap = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        let idx = SpatialIndex::build(&snap);
        for &(field, is_vel) in &[
            (VolumeField::NH, false),
            (VolumeField::T, false),
            (VolumeField::Vz, true),
        ] {
            let rl = deposit_gas_level(&snap, &idx, [0.0; 3], 150.0, 24, field, 0.0, 0, Default::default());
            let mut seq_min = f32::INFINITY;
            let mut seq_max = f32::NEG_INFINITY;
            for &v in &rl.data {
                if v.is_finite() {
                    seq_min = seq_min.min(v);
                    seq_max = seq_max.max(v);
                }
            }
            assert_eq!(rl.min_val.to_bits(), seq_min.to_bits());
            assert_eq!(rl.max_val.to_bits(), seq_max.to_bits());

            let v_cap = rl.max_val.abs().max(rl.min_val.abs()).max(1.0);
            let expected_q: Vec<u8> = rl
                .data
                .iter()
                .map(|&v| {
                    if is_vel {
                        quantize_linear_velocity(v, v_cap)
                    } else {
                        quantize_log10_raymarch(v, rl.min_val, rl.max_val)
                    }
                })
                .collect();
            let exp_non_empty = expected_q.iter().filter(|&&b| b > 0).count();
            let ql = quantize_gas_level(rl, seq_min, seq_max, is_vel);
            assert_eq!(ql.data, expected_q);
            assert_eq!(ql.non_empty_voxels, exp_non_empty);
        }
    }

    #[test]
    fn test_batch23_adaptive_star_hsml_select_nth_parity() {
        let n = 513usize;
        let x: Vec<f32> = (0..n).map(|i| ((i as f32 * 0.37).sin()) * 40.0).collect();
        let y: Vec<f32> = (0..n).map(|i| ((i as f32 * 0.71).cos()) * 35.0).collect();
        let z: Vec<f32> = (0..n).map(|i| ((i as f32 * 1.13).sin()) * 15.0).collect();
        let got = estimate_adaptive_star_hsml_kpc(&x, &y, &z);

        let mut radii: Vec<f64> = (0..n)
            .map(|i| ((x[i] as f64).powi(2) + (y[i] as f64).powi(2) + (z[i] as f64).powi(2)).sqrt())
            .collect();
        let mut sorted = radii.clone();
        sorted.sort_by(|a, b| a.total_cmp(b));
        let r_med = sorted[n / 2].max(0.5);
        let n_cbrt = (n as f64).cbrt().max(1.0);
        for (i, r) in radii.drain(..).enumerate() {
            let ref_h = (0.12 * (r_med / n_cbrt) * (1.0 + 3.0 * (r / r_med).powf(1.35)))
                .clamp(0.02, 25.0) as f32;
            assert!(
                (got[i] - ref_h).abs() <= 1e-6,
                "star {i}: got={} vs ref={ref_h}",
                got[i]
            );
        }
    }

    #[test]
    fn test_wave108e_volume_batch64_golden_parity() {
        let cases = [
            (1e-4_f64, 2.5e6_f64, 0.3_f64, 120.0_f64, -45.0_f64, 80.0_f64),
            (0.25_f64, 8.0e3_f64, 1.2_f64, -15.0_f64, 25.0_f64, -5.0_f64),
            (5.0_f64, 1.8e4_f64, 0.05_f64, 300.0_f64, 100.0_f64, -200.0_f64),
        ];
        for &(nh, t, z, vx, vy, vz) in &cases {
            // 1. cooling_lambda_cgs parity
            let log_t = t.max(100.0).log10();
            let zc = z.clamp(1e-4, 10.0);
            let lam_ref = (1e-23
                * (2.5 * (-((log_t - 4.25) / 0.28).powi(2)).exp()
                    + 0.35 * (-((log_t - 4.95) / 0.35).powi(2)).exp())
                + 1.4e-27 * t.max(100.0).sqrt()
                + zc * 1e-22
                    * (4.2 * (-((log_t - 5.30) / 0.55).powi(2)).exp()
                        + 0.65 * (-((log_t - 6.35) / 0.45).powi(2)).exp()))
            .max(1e-28);
            let lam_opt = cooling_lambda_cgs(t, z);
            assert!((lam_opt - lam_ref).abs() / lam_ref <= 1e-12);

            // 2. Entropy K (cbrt^2 vs powf(2/3))
            let x_e = if t > 1.2e4 {
                1.16
            } else {
                0.05 + 1.11 * (t / 1.2e4).powi(2)
            };
            let ne = (nh * x_e).max(1e-12);
            let k_ref = ((K_B_KEV * t) / ne.powf(2.0 / 3.0)).max(1e-12);
            let k_opt = evaluate_cell_linear(VolumeField::K, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((k_opt - k_ref).abs() / k_ref <= 1e-12);

            // 3. Tcool & Mach & ComptonY & SFR
            let tcool_ref = ((1.5 * (2.25 * nh) * K_B_ERG * t) / (nh * nh * lam_ref) / GYR_TO_S)
                .max(1e-6);
            let tcool_opt =
                evaluate_cell_linear(VolumeField::Tcool, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((tcool_opt - tcool_ref).abs() / tcool_ref <= 1e-12);

            let mu = if t > 1.5e4 { 0.60 } else { 1.22 };
            let cs_ref = ((5.0 / 3.0) * K_B_ERG * t / (mu * PROTON_MASS_G)).sqrt() * 1e-5;
            let mach_ref = (vx * vx + vy * vy + vz * vz).sqrt() / cs_ref.max(0.1);
            let mach_opt = evaluate_cell_linear(VolumeField::Mach, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((mach_opt - mach_ref).abs() / mach_ref.max(1e-12) <= 1e-12);

            let sfr_ref = if nh >= 0.10 && t <= 2.5e4 {
                let rho = ((nh * PROTON_MASS_G) / HYDROGEN_MASS_FRAC)
                    * (KPC_CM * KPC_CM * KPC_CM)
                    / MSUN_G;
                let t_sfr = 2.1e9 * (nh / 0.10).powf(-0.5);
                (rho / t_sfr).max(0.0)
            } else {
                0.0
            };
            let sfr_opt = evaluate_cell_linear(VolumeField::Sfr, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((sfr_opt - sfr_ref).abs() / sfr_ref.max(1e-30) <= 1e-12);

            // 4. cell_volume_and_h_kpc parity
            let mass = 1.0e5_f32;
            let hsml = 0.2_f32;
            let (v_opt, h_opt) = cell_volume_and_h_kpc(mass, nh as f32, hsml);
            let rho_cgs = ((nh as f32 as f64) * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
            let v_ref = ((mass as f64 * MSUN_G) / rho_cgs) / (KPC_CM * KPC_CM * KPC_CM);
            let h_ref =
                (2.0 * ((3.0 * v_ref) / (4.0 * std::f64::consts::PI)).cbrt()).max(hsml as f64);
            assert!((v_opt - v_ref).abs() / v_ref <= 1e-12);
            assert!((h_opt - h_ref).abs() / h_ref <= 1e-12);
        }
    }

    #[test]
    fn test_wave108a_volume_golden_parity() {
        // 1. Verify optimized cooling_lambda_cgs, K (cbrt^2), Tcool, Mach, ComptonY, PlasmaBeta,
        //    and Sfr cell evaluators match textbook formulas to <= 1e-12.
        for &(nh, t, z, vx, vy, vz) in &[
            (1.0e-4_f64, 2.5e6_f64, 0.3_f64, 120.0_f64, -85.0_f64, 40.0_f64),
            (0.05, 8.0e3, 1.0, 45.0, 20.0, -15.0),
            (2.5, 500.0, 1.8, -30.0, 60.0, 10.0),
        ] {
            let log_t = t.max(100.0).log10();
            let zc = z.clamp(1e-4, 10.0);
            let lam_ref = (1e-23
                * (2.5 * (-((log_t - 4.25) / 0.28).powi(2)).exp()
                    + 0.35 * (-((log_t - 4.95) / 0.35).powi(2)).exp())
                + 1.4e-27 * t.max(100.0).sqrt()
                + zc * 1e-22
                    * (4.2 * (-((log_t - 5.30) / 0.55).powi(2)).exp()
                        + 0.65 * (-((log_t - 6.35) / 0.45).powi(2)).exp()))
            .max(1e-28);
            let lam_opt = cooling_lambda_cgs(t, z);
            assert!((lam_opt - lam_ref).abs() <= 1.0e-12 * lam_ref);

            // Entropy K: ne^(2/3) vs cbrt^2
            let x_e = if t > 1.2e4 { 1.16 } else { 0.05 + 1.11 * (t / 1.2e4).powi(2) };
            let ne = (nh * x_e).max(1e-12);
            let k_ref = ((K_B_KEV * t) / ne.powf(2.0 / 3.0)).max(1e-12);
            let k_opt = evaluate_cell_linear(VolumeField::K, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((k_opt - k_ref).abs() <= 1.0e-12 * k_ref);

            // Tcool
            let tcool_ref = ((1.5 * 2.25 * nh * K_B_ERG * t) / (nh * nh * lam_ref) / GYR_TO_S).max(1e-6);
            let tcool_opt = evaluate_cell_linear(VolumeField::Tcool, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((tcool_opt - tcool_ref).abs() <= 1.0e-12 * tcool_ref);

            // Mach
            let mu = if t > 1.5e4 { 0.60 } else { 1.22 };
            let cs_ref = ((5.0 / 3.0) * K_B_ERG * t / (mu * PROTON_MASS_G)).sqrt() * 1e-5;
            let mach_ref = (vx * vx + vy * vy + vz * vz).sqrt() / cs_ref.max(0.1);
            let mach_opt = evaluate_cell_linear(VolumeField::Mach, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((mach_opt - mach_ref).abs() <= 1.0e-12 * mach_ref.max(1.0));

            // Sfr
            let sfr_ref = if nh >= 0.10 && t <= 2.5e4 {
                let rho = ((nh * PROTON_MASS_G) / HYDROGEN_MASS_FRAC)
                    * (KPC_CM * KPC_CM * KPC_CM)
                    / MSUN_G;
                (rho / (2.1e9 * (nh / 0.10).powf(-0.5))).max(0.0)
            } else {
                0.0
            };
            let sfr_opt = evaluate_cell_linear(VolumeField::Sfr, nh, t, z, vx, vy, vz, 0.0, 0.0);
            assert!((sfr_opt - sfr_ref).abs() <= 1.0e-12 * sfr_ref.max(1.0));
        }

        // 2. Verify flat CSR z-bucket builder matches Vec<Vec<usize>> bucketing exactly
        let cells: Vec<ActiveGasCell> = (0..32)
            .map(|i| ActiveGasCell {
                gx: 4.0,
                gy: 4.0,
                gz: (i % 12) as f32,
                rad_vox: 2.0,
                inv_rad_vox: 0.5,
                num_w: 1.0,
                den_w: 1.0,
                ix0: 0,
                ix1: 2,
                iy0: 0,
                iy1: 2,
                iz0: i % 12,
                iz1: (i % 12 + 3).min(15),
            })
            .collect();
        let (offsets, indices) = build_z_csr(&cells, 16);
        let mut ref_buckets: Vec<Vec<usize>> = vec![Vec::new(); 16];
        for (idx, c) in cells.iter().enumerate() {
            for b in &mut ref_buckets[c.iz0..=c.iz1] {
                b.push(idx);
            }
        }
        for iz in 0..16 {
            assert_eq!(&indices[offsets[iz]..offsets[iz + 1]], &ref_buckets[iz][..]);
        }
    }

    #[test]
    fn test_amr_cube_overlap_eliminates_lattice_ripple() {
        use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};

        // Coarse AMR cells (dx = 12 kpc, covering 4.8 voxels at N=32, hw=40 -> vox=2.5 kpc,
        // and >16 voxels at N=64, hw=20 -> vox=0.625 kpc, which previously hit the nc=n/4 lattice).
        let dx = 12.0_f64;
        let vol_kpc3 = dx * dx * dx;
        let hsml = (2.0 * (3.0 * vol_kpc3 / (4.0 * std::f64::consts::PI)).cbrt()) as f32;
        let nh = 1.0e-4_f32;
        let temp = 2.0e5_f32;
        let mass = ((nh as f64) * vol_kpc3 / VOL_KPC3_PER_MSUN_PER_NH) as f32;

        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        // Tile [-60, 60]^3 with 10x10x10 cells of side 12 kpc (offset from voxel boundaries)
        for iz in 0..10 {
            for iy in 0..10 {
                for ix in 0..10 {
                    x.push((-54.0 + ix as f64 * dx) as f32);
                    y.push((-54.0 + iy as f64 * dx) as f32);
                    z.push((-54.0 + iz as f64 * dx) as f32);
                }
            }
        }
        let n_cells = x.len();
        let make_snap = |format: SimFormat| GasSnapshot {
            meta: SnapshotMeta {
                name: "amr-uniform".into(),
                format,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 120.0,
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                center_kpc: [0.0; 3],
                rvir_kpc: 60.0,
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
            x_kpc: x.clone(),
            y_kpc: y.clone(),
            z_kpc: z.clone(),
            vx_kms: vec![15.0; n_cells],
            vy_kms: vec![-10.0; n_cells],
            vz_kms: vec![5.0; n_cells],
            nh_cm3: vec![nh; n_cells],
            temp_k: vec![temp; n_cells],
            metallicity_zsun: vec![0.3; n_cells],
            hsml_kpc: vec![hsml; n_cells],
            mass_msun: vec![mass; n_cells],
            x_hi: vec![0.0; n_cells],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            element_abundances: None,
            stars: None,
            black_holes: None,
        };

        for fmt in [SimFormat::Enzo, SimFormat::Ramses, SimFormat::AthenaPP] {
            assert!(fmt.is_cartesian_grid());
            let snap = make_snap(fmt);
            let idx = SpatialIndex::build(&snap);
            // N=64, hw=20 -> voxel=0.625 kpc, cell_side=19.2 voxels (previously coarse nc=16 lattice)
            let rl = deposit_gas_level(
                &snap,
                &idx,
                [0.0; 3],
                20.0,
                64,
                VolumeField::NH,
                0.0,
                1,
                Default::default(),
            );
            let target = (nh as f64).log10() as f32;
            let max_err = rl
                .data
                .iter()
                .map(|&v| (v - target).abs())
                .fold(0.0_f32, f32::max);
            assert!(
                max_err < 1.0e-4,
                "{fmt:?} uniform AMR nH ripple too large: max_err={max_err} dex"
            );

            // Intensive field (Temperature) must also be exact
            let rl_t = deposit_gas_level(
                &snap,
                &idx,
                [0.0; 3],
                20.0,
                32,
                VolumeField::T,
                0.0,
                1,
                Default::default(),
            );
            let t_target = (temp as f64).log10() as f32;
            let max_t_err = rl_t
                .data
                .iter()
                .map(|&v| (v - t_target).abs())
                .fold(0.0_f32, f32::max);
            assert!(
                max_t_err < 1.0e-4,
                "{fmt:?} uniform AMR T error too large: max_t_err={max_t_err} dex"
            );
        }

        // Non-grid formats must not use Cartesian grid path
        for fmt in [
            SimFormat::ArepoTng,
            SimFormat::Gadget4,
            SimFormat::GizmoFire,
            SimFormat::Simba,
            SimFormat::Eagle,
            SimFormat::YtGeneric,
            SimFormat::Synthetic,
        ] {
            assert!(!fmt.is_cartesian_grid(), "{fmt:?} should not be Cartesian grid");
        }
    }

    #[test]
    fn test_amr_cube_overlap_across_refinement_boundary_and_conservation() {
        use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};

        // Build a 2-level AMR partition of [-16, 16]^3:
        // x < 0: coarse cells of side 8 kpc; x >= 0: fine cells of side 4 kpc.
        let nh = 1.0e-3_f32;
        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        let mut hsml = Vec::new();
        let mut mass = Vec::new();

        let push_cell = |cx: f64,
                         cy: f64,
                         cz: f64,
                         dx: f64,
                         x: &mut Vec<f32>,
                         y: &mut Vec<f32>,
                         z: &mut Vec<f32>,
                         hsml: &mut Vec<f32>,
                         mass: &mut Vec<f32>| {
            let vol = dx * dx * dx;
            x.push(cx as f32);
            y.push(cy as f32);
            z.push(cz as f32);
            hsml.push((2.0 * (3.0 * vol / (4.0 * std::f64::consts::PI)).cbrt()) as f32);
            mass.push(((nh as f64) * vol / VOL_KPC3_PER_MSUN_PER_NH) as f32);
        };

        // Coarse half x in [-16, 0]
        for ix in 0..2 {
            for iy in 0..4 {
                for iz in 0..4 {
                    push_cell(
                        -12.0 + ix as f64 * 8.0,
                        -12.0 + iy as f64 * 8.0,
                        -12.0 + iz as f64 * 8.0,
                        8.0,
                        &mut x,
                        &mut y,
                        &mut z,
                        &mut hsml,
                        &mut mass,
                    );
                }
            }
        }
        // Fine half x in [0, 16]
        for ix in 0..4 {
            for iy in 0..8 {
                for iz in 0..8 {
                    push_cell(
                        2.0 + ix as f64 * 4.0,
                        -14.0 + iy as f64 * 4.0,
                        -14.0 + iz as f64 * 4.0,
                        4.0,
                        &mut x,
                        &mut y,
                        &mut z,
                        &mut hsml,
                        &mut mass,
                    );
                }
            }
        }
        let n_cells = x.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                name: "amr-refinement".into(),
                format: SimFormat::Enzo,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 32.0,
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                center_kpc: [0.0; 3],
                rvir_kpc: 16.0,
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
            vx_kms: vec![0.0; n_cells],
            vy_kms: vec![0.0; n_cells],
            vz_kms: vec![0.0; n_cells],
            nh_cm3: vec![nh; n_cells],
            temp_k: vec![1.0e5; n_cells],
            metallicity_zsun: vec![0.3; n_cells],
            hsml_kpc: hsml,
            mass_msun: mass,
            x_hi: vec![0.0; n_cells],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            element_abundances: None,
            stars: None,
            black_holes: None,
        };
        let idx = SpatialIndex::build(&snap);
        // Sample inside [-10, 10]^3 with N=25 (voxel = 0.8 kpc, non-aligned with 4 and 8 kpc!)
        let rl = deposit_gas_level(
            &snap,
            &idx,
            [0.0; 3],
            10.0,
            25,
            VolumeField::NH,
            0.0,
            1,
            Default::default(),
        );
        let target = (nh as f64).log10() as f32;
        let max_err = rl
            .data
            .iter()
            .map(|&v| (v - target).abs())
            .fold(0.0_f32, f32::max);
        assert!(
            max_err < 1.0e-4,
            "AMR refinement boundary seam error too large: max_err={max_err} dex"
        );

        // Conservation check: single fractional-offset AMR cell wholly inside box
        let dx_single = 3.7_f64;
        let vol_single = dx_single * dx_single * dx_single;
        let single = GasSnapshot {
            meta: SnapshotMeta {
                name: "amr-single".into(),
                format: SimFormat::Enzo,
                num_cells: 1,
                redshift: 0.0,
                box_size_kpc: 20.0,
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                center_kpc: [0.0; 3],
                rvir_kpc: 10.0,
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
            x_kpc: vec![0.37],
            y_kpc: vec![-1.13],
            z_kpc: vec![0.89],
            vx_kms: vec![0.0],
            vy_kms: vec![0.0],
            vz_kms: vec![0.0],
            nh_cm3: vec![2.5e-2],
            temp_k: vec![1.0e4],
            metallicity_zsun: vec![1.0],
            hsml_kpc: vec![(2.0 * (3.0 * vol_single / (4.0 * std::f64::consts::PI)).cbrt()) as f32],
            mass_msun: vec![((2.5e-2_f64) * vol_single / VOL_KPC3_PER_MSUN_PER_NH) as f32],
            x_hi: vec![0.0],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            element_abundances: None,
            stars: None,
            black_holes: None,
        };
        let s_idx = SpatialIndex::build(&single);
        let s_rl = deposit_gas_level(
            &single,
            &s_idx,
            [0.0; 3],
            10.0,
            24,
            VolumeField::NH,
            0.0,
            1,
            Default::default(),
        );
        let v_vox = s_rl.voxel_kpc.powi(3);
        let integral: f64 = s_rl
            .data
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| 10.0_f64.powf(v as f64) * v_vox)
            .sum();
        let expected = 2.5e-2_f64 * vol_single;
        let rel_err = (integral - expected).abs() / expected;
        assert!(
            rel_err < 1.0e-5,
            "AMR single-cell integral not conserved: got {integral}, expected {expected} (rel_err={rel_err})"
        );
    }

    #[test]
    fn to_u8_quantized_reserves_zero_for_non_finite_and_separates_min_val() {
        let cube = VolumeCube {
            resolution: 2,
            center_kpc: [0.0; 3],
            half_width_kpc: 10.0,
            field: VolumeField::NH,
            units: "log10(cm^-3)".to_string(),
            min_val: -6.0,
            max_val: 2.0,
            active_cells_used: 5,
            elapsed_ms: 0.1,
            uvb_warning: None,
            data: vec![
                f32::NAN,
                f32::INFINITY,
                f32::NEG_INFINITY,
                -6.0,
                -2.0,
                2.0,
                -4.0,
                0.0,
            ],
        };
        let q = cube.to_u8_quantized();
        assert_eq!(q[0], 0, "NaN must map to empty sentinel 0");
        assert_eq!(q[1], 0, "+Inf must map to empty sentinel 0");
        assert_eq!(q[2], 0, "-Inf must map to empty sentinel 0");
        assert_eq!(q[3], 1, "min_val must map to 1 and never collide with empty 0");
        assert_eq!(q[5], 255, "max_val must map to 255");
        assert!(q[4] > 1 && q[4] < 255, "mid-range value must map strictly inside (1, 255)");
    }

    #[test]
    fn take_concatenated_bytes_matches_clone_and_frees_level_buffers() {
        let mut mv = MultilevelVolume {
            resolution: 2,
            center_kpc: [0.0; 3],
            half_width_kpc: 100.0,
            field: VolumeField::NH,
            field_name: "nH".to_string(),
            units: "log10(cm^-3)".to_string(),
            channels: 1,
            lo: -6.0,
            hi: 0.0,
            elapsed_ms: 1.0,
            levels: (0..2)
                .map(|li| MultilevelLevel {
                    level_index: li,
                    label: format!("L{li}"),
                    half_width_kpc: 100.0 / (1 << li) as f64,
                    voxel_kpc: 1.0,
                    lo: -6.0,
                    hi: 0.0,
                    active_cells_used: 4,
                    non_empty_voxels: 4,
                    byte_length: 8,
                    data: vec![(li as u8 + 1) * 10; 8],
                })
                .collect(),
        };
        let expected = mv.to_concatenated_bytes();
        let taken = mv.take_concatenated_bytes();
        assert_eq!(taken, expected);
        assert!(mv.levels.iter().all(|l| l.data.is_empty()));
    }

    #[test]
    fn test_ramses_cartesian_grid_deposition_full_cell_coverage() {
        use crate::universal_import::{
            convert_to_gas_snapshot, inspect_parsed_dataset, parse_ramses_dataset, DEFAULT_XH,
            KPC_CM, M_PROTON_G,
        };

        let unit_l = 10.0 * KPC_CM;
        let target_nh = 0.25_f64;
        let unit_d = target_nh * M_PROTON_G / DEFAULT_XH;
        let unit_t = unit_l / 1.0e7;
        let mut payload = format!(
            "ncpu = 1\nndim = 3\nlevelmin = 1\nlevelmax = 1\nboxlen = 1.0\n\
             aexp = 1.0\nH0 = 1.0\nunit_l = {unit_l:.12e}\nunit_d = {unit_d:.12e}\nunit_t = {unit_t:.12e}\n\
             # HYDRO_TABLE\nx,y,z,rho,P,dx\n"
        );
        // Uniform 2x2x2 grid covering [-0.5, 0.5]^3 (centered at 0) with cell width dx = 0.5 (= 5 kpc).
        for ix in [0, 1] {
            for iy in [0, 1] {
                for iz in [0, 1] {
                    let x = -0.25 + 0.5 * ix as f64;
                    let y = -0.25 + 0.5 * iy as f64;
                    let z = -0.25 + 0.5 * iz as f64;
                    payload.push_str(&format!("{x},{y},{z},1.0,1.0,0.5\n"));
                }
            }
        }
        let raw = parse_ramses_dataset(&payload, "ramses_grid").unwrap();
        let rep = inspect_parsed_dataset(&raw, None, None).unwrap();
        let (snap, _) =
            convert_to_gas_snapshot(&raw, &rep.suggested_mapping, &rep.suggested_units, None)
                .unwrap();

        let index = crate::raycast::SpatialIndex::build(&snap);
        let level = deposit_gas_level_cartesian_grid(
            &snap,
            &index,
            [0.0, 0.0, 0.0],
            5.0,
            8,
            VolumeField::NH,
            0.0,
            1, // non-root level skips radial mask so every voxel in [-5, 5]^3 is tested
            crate::ionization::IonizationModel::default(),
            None,
        );
        let expected_log_nh = target_nh.log10() as f32;
        assert_eq!(level.data.len(), 8 * 8 * 8);
        for (idx, &v) in level.data.iter().enumerate() {
            assert!(
                v.is_finite() && (v - expected_log_nh).abs() < 1e-3,
                "voxel {idx} expected log10(nH)={expected_log_nh} with zero cell-gap shrinkage, got {v}"
            );
        }
    }

    #[test]
    fn rho_velsigma_and_u8_vlos_projection_match_cell_reference() {
        use crate::maps::{render_field_map, FieldMapRequest, MapField, MapMethod};
        use crate::projections::ProjectionCamera;
        use crate::snapshot::{GasSnapshot, SimFormat};

        // Construct a Cartesian slab with two co-located velocity populations per cell
        // plus a cluster-scale velocity gradient (up to 1400 km/s, well above ±600 km/s).
        let n_grid = 16usize;
        let half = 40.0_f64;
        let dx = (2.0 * half) / n_grid as f64;
        let cell_vol = dx * dx * dx;
        let hsml = (cell_vol * 6.0 / std::f64::consts::PI).cbrt() as f32;

        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        let mut vx = Vec::new();
        let mut vy = Vec::new();
        let mut vz = Vec::new();
        let mut nh = Vec::new();
        let mut temp = Vec::new();
        let mut metal = Vec::new();
        let mut mass = Vec::new();
        let mut hsml_vec = Vec::new();

        for iz in 0..n_grid {
            let cz = (-half + (iz as f64 + 0.5) * dx) as f32;
            for iy in 0..n_grid {
                let cy = (-half + (iy as f64 + 0.5) * dx) as f32;
                for ix in 0..n_grid {
                    let cx = (-half + (ix as f64 + 0.5) * dx) as f32;
                    // Base velocity spans [-1200, +1200] km/s across x, plus ±200 km/s internal split
                    let v_base = ((ix as f32 / (n_grid - 1) as f32) * 2.0 - 1.0) * 1200.0;
                    let m_a = if iz < n_grid / 2 { 3.0e6_f32 } else { 1.0e6_f32 };
                    let m_b = m_a;
                    for (m_i, dv) in [(m_a, -200.0_f32), (m_b, 200.0_f32)] {
                        x.push(cx);
                        y.push(cy);
                        z.push(cz);
                        vx.push(0.0);
                        vy.push(0.0);
                        vz.push(v_base + dv);
                        nh.push(1.0e-3);
                        temp.push(1.0e6);
                        metal.push(0.3);
                        mass.push(m_i);
                        hsml_vec.push(hsml);
                    }
                }
            }
        }

        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        snap.meta.name = "cluster-vel-test".to_string();
        snap.meta.format = SimFormat::Ramses;
        snap.meta.rvir_kpc = half;
        snap.meta.box_size_kpc = 2.0 * half;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        snap.x_kpc = x;
        snap.y_kpc = y;
        snap.z_kpc = z;
        snap.vx_kms = vx;
        snap.vy_kms = vy;
        snap.vz_kms = vz;
        snap.nh_cm3 = nh;
        snap.temp_k = temp;
        snap.metallicity_zsun = metal;
        snap.mass_msun = mass;
        snap.hsml_kpc = hsml_vec;
        snap.x_hi.clear();
        snap.ne_cm3.clear();
        snap.bx_ug.clear();
        snap.by_ug.clear();
        snap.bz_ug.clear();
        snap.sfr_msun_yr.clear();
        snap.dust_msun.clear();
        snap.stars = None;

        // 1. Data-driven velocity cap must exceed 1400 km/s (never clipped to ±600 km/s)
        let v_cap = data_driven_velocity_cap_kms(&snap);
        assert!(
            v_cap >= 1450.0,
            "data_driven_velocity_cap_kms must not clip cluster velocities (got {v_cap})"
        );

        let idx = crate::raycast::SpatialIndex::build(&snap);
        // 2. Deposit and quantize rho, vz, and sigvz at level 1 (no radial mask, half_width = half)
        let req_for = |field: VolumeField| MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: half / MULTILEVEL_HALF_FRACTIONS[1],
            resolution: 16,
            field,
            redshift: Some(0.0),
            model: Default::default(),
        };
        let (rho_lvl, _) = voxelize_single_level_with_bounds(
            &snap,
            &idx,
            &req_for(VolumeField::Rho),
            1,
            Some((0.0, 10.0)),
            None,
        )
        .unwrap();
        let (vz_lvl, _) = voxelize_single_level_with_bounds(
            &snap,
            &idx,
            &req_for(VolumeField::Vz),
            1,
            Some((-v_cap as f32, v_cap as f32)),
            None,
        )
        .unwrap();
        let (sig_lvl, _) = voxelize_single_level_with_bounds(
            &snap,
            &idx,
            &req_for(VolumeField::SigVz),
            1,
            Some((0.0, v_cap as f32)),
            None,
        )
        .unwrap();

        let n = 16usize;
        let q_step_v = (2.0 * v_cap) / 254.0;
        let q_step_sig = v_cap / 254.0;

        // 3. Within-voxel dispersion sigvz must match exact 200 km/s split within 1 u8 step
        let mut checked_sig = 0usize;
        for &q in &sig_lvl.data {
            if q > 0 {
                let sig = ((q - 1) as f64 / 254.0) * v_cap;
                assert!(
                    (sig - 200.0).abs() <= q_step_sig + 1e-3,
                    "expected sigvz ~= 200 km/s within u8 step {q_step_sig:.2}, got {sig:.2}"
                );
                checked_sig += 1;
            }
        }
        assert_eq!(checked_sig, n * n * n);

        // 4. Projected mass-weighted v_los from quantized (rho, vz) cubes must match cell-level
        //    reference (`render_field_map` VelLos Weighted) within the u8 quantization step.
        let map_req = FieldMapRequest {
            field: MapField::VelLos,
            method: MapMethod::Weighted,
            weight: crate::maps::MapWeight::Mass,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix: n,
            deposition: Deposition::Exact(SphKernel::CubicSpline),
            model: Default::default(),
        };
        let ref_map = render_field_map(&snap, &map_req).unwrap();

        for iy in 0..n {
            for ix in 0..n {
                let mut sum_m = 0.0_f64;
                let mut sum_mv = 0.0_f64;
                for iz in 0..n {
                    let off = (iz * n + iy) * n + ix;
                    let qr = rho_lvl.data[off];
                    let qv = vz_lvl.data[off];
                    if qr == 0 || qv == 0 {
                        continue;
                    }
                    let log_rho = rho_lvl.lo as f64 + ((qr - 1) as f64 / 254.0) * (rho_lvl.hi - rho_lvl.lo) as f64;
                    let v_val = vz_lvl.lo as f64 + ((qv - 1) as f64 / 254.0) * (vz_lvl.hi - vz_lvl.lo) as f64;
                    let m = 10.0_f64.powf(log_rho);
                    sum_m += m;
                    sum_mv += m * v_val;
                }
                let cube_vlos = sum_mv / sum_m;
                let exact_cell_vlos = ((ix as f64 / (n_grid - 1) as f64) * 2.0 - 1.0) * 1200.0;
                assert!(
                    (cube_vlos - exact_cell_vlos).abs() <= 0.5 * q_step_v + 1e-2,
                    "pixel ({ix},{iy}): cube v_los={cube_vlos:.2} vs exact cell={exact_cell_vlos:.2} (0.5*u8 step={:.2})",
                    0.5 * q_step_v
                );
                if (4..(n - 4)).contains(&ix) && (4..(n - 4)).contains(&iy) {
                    let ref_vlos = ref_map.values[iy * n + ix] as f64;
                    assert!(
                        (cube_vlos - ref_vlos).abs() <= q_step_v + 1.0,
                        "interior pixel ({ix},{iy}): cube v_los={cube_vlos:.2} vs render_field_map={ref_vlos:.2} (u8 step={q_step_v:.2})"
                    );
                }
            }
        }
    }

    #[test]
    fn volume_cube_parallel_quantize_and_le_bytes_exact_parity() {
        let n = 48usize; // 110,592 voxels >= 65,536 parallel threshold
        let data: Vec<f32> = (0..(n * n * n))
            .map(|i| {
                if i % 13 == 0 {
                    f32::NAN
                } else {
                    -5.0 + 7.5 * ((i % 2048) as f32 / 2047.0)
                }
            })
            .collect();
        let cube = VolumeCube {
            field: VolumeField::NH,
            units: "log10(cm^-3)".to_string(),
            resolution: n,
            half_width_kpc: 150.0,
            center_kpc: [0.0, 0.0, 0.0],
            min_val: -5.0,
            max_val: 2.5,
            data: data.clone(),
            active_cells_used: 0,
            uvb_warning: None,
            elapsed_ms: 0.0,
        };

        // Serial reference for to_u8_quantized
        let inv = 254.0 / (2.5_f64 - (-5.0_f64));
        let expected_u8: Vec<u8> = data
            .iter()
            .map(|&v| {
                if !v.is_finite() {
                    0u8
                } else {
                    (1.0 + (((v as f64) - (-5.0_f64)) * inv).clamp(0.0, 254.0)).round() as u8
                }
            })
            .collect();
        assert_eq!(cube.to_u8_quantized(), expected_u8);

        // Serial reference for to_f32_le_bytes
        let mut expected_le = Vec::with_capacity(data.len() * 4);
        for &v in &data {
            expected_le.extend_from_slice(&v.to_le_bytes());
        }
        assert_eq!(cube.to_f32_le_bytes(), expected_le);
    }

    #[test]
    fn stars_gri_flat_csr_matches_vec_buckets_exact() {
        let ranges = [(0usize, 3usize), (2, 7), (0, 0), (5, 7), (1, 4)];
        let n_slices = 8usize;
        let (offsets, indices) = build_slice_csr(&ranges, n_slices, |&(a, b)| (a, b));
        let mut expected: Vec<Vec<usize>> = vec![Vec::new(); n_slices];
        for (idx, &(a, b)) in ranges.iter().enumerate() {
            for bucket in &mut expected[a..=b] {
                bucket.push(idx);
            }
        }
        for iz in 0..n_slices {
            assert_eq!(&indices[offsets[iz]..offsets[iz + 1]], &expected[iz][..]);
        }
    }

    #[test]
    fn cartesian_grid_hsml_eq_dx_conserves_mass_and_preserves_amr_convention() {
        use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};

        // 1. Uniform 8^3 AthenaPP grid modeled on Well turbulence_gravity_cooling bundles:
        //    hsml == dx > 1.001e-3 kpc (here dx = 0.00202 kpc, box = 0.01616 kpc).
        let make_grid = |dx: f64, hsml_eq_dx: bool, fmt: SimFormat, nh_fn: &dyn Fn(usize) -> f64| {
            let n_side = 8usize;
            let box_kpc = dx * n_side as f64;
            let half = 0.5 * box_kpc;
            let vol = dx * dx * dx;
            let hsml = if hsml_eq_dx {
                dx as f32
            } else {
                (2.0 * (3.0 * vol / (4.0 * std::f64::consts::PI)).cbrt()) as f32
            };
            let mut x = Vec::with_capacity(n_side * n_side * n_side);
            let mut y = Vec::with_capacity(x.capacity());
            let mut z = Vec::with_capacity(x.capacity());
            let mut nh = Vec::with_capacity(x.capacity());
            let mut mass = Vec::with_capacity(x.capacity());
            for iz in 0..n_side {
                for iy in 0..n_side {
                    for ix in 0..n_side {
                        let cid = ix + n_side * (iy + n_side * iz);
                        let nh_i = nh_fn(cid);
                        x.push((-half + (ix as f64 + 0.5) * dx) as f32);
                        y.push((-half + (iy as f64 + 0.5) * dx) as f32);
                        z.push((-half + (iz as f64 + 0.5) * dx) as f32);
                        nh.push(nh_i as f32);
                        mass.push((nh_i * vol / VOL_KPC3_PER_MSUN_PER_NH) as f32);
                    }
                }
            }
            let n_cells = x.len();
            GasSnapshot {
                meta: SnapshotMeta {
                    name: "cart-mass-conservation".into(),
                    format: fmt,
                    num_cells: n_cells,
                    redshift: 0.0,
                    box_size_kpc: box_kpc,
                    periodic: false,
                    periodic_origin_kpc: None,
                    crop_radius_kpc: None,
                    center_kpc: [0.0; 3],
                    rvir_kpc: half,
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
                vx_kms: vec![0.0; n_cells],
                vy_kms: vec![0.0; n_cells],
                vz_kms: vec![0.0; n_cells],
                nh_cm3: nh,
                temp_k: vec![100.0; n_cells],
                metallicity_zsun: vec![1.0; n_cells],
                hsml_kpc: vec![hsml; n_cells],
                mass_msun: mass,
                x_hi: vec![0.0; n_cells],
                bx_ug: Vec::new(),
                by_ug: Vec::new(),
                bz_ug: Vec::new(),
                ne_cm3: Vec::new(),
                sfr_msun_yr: Vec::new(),
                dust_msun: Vec::new(),
                eeos_hi: None,
                element_abundances: None,
                stars: None,
                black_holes: None,
            }
        };

        // Well TGC-scale AthenaPP grid: hsml == dx = 0.00202 kpc > 1.001e-3 kpc.
        // Deposit onto 16^3 (2x oversampled): before the fix, (pi/6)*hsml^3 created gaps between
        // every cell and shrank integrated nH/volume by 47.6% while inflating Rho by 1.91x.
        let tgc = make_grid(0.00202, true, SimFormat::AthenaPP, &|i| {
            1.0 + 0.1 * ((i % 7) as f64)
        });
        assert!(cartesian_hsml_is_dx(&tgc));
        let tgc_idx = SpatialIndex::build(&tgc);
        let total_mass_tgc: f64 = tgc.mass_msun.iter().map(|&m| m as f64).sum();
        let expected_nh_vol_tgc: f64 = tgc
            .nh_cm3
            .iter()
            .map(|&n| n as f64 * 0.00202_f64.powi(3))
            .sum();

        let rl_rho = deposit_gas_level(
            &tgc,
            &tgc_idx,
            [0.0; 3],
            tgc.meta.rvir_kpc,
            16,
            VolumeField::Rho,
            0.0,
            1,
            Default::default(),
        );
        assert!(
            rl_rho.data.iter().all(|v| v.is_finite()),
            "hsml == dx oversampled grid must have zero inter-voxel NaN gaps"
        );
        let v_vox = rl_rho.voxel_kpc.powi(3);
        let sum_mass_rho: f64 = rl_rho
            .data
            .iter()
            .map(|&v| 10.0_f64.powf(v as f64) * v_vox)
            .sum();
        let rel_rho = (sum_mass_rho - total_mass_tgc).abs() / total_mass_tgc;
        assert!(
            rel_rho < 1e-4,
            "AthenaPP hsml==dx Rho mass conservation failed: got {sum_mass_rho}, expected {total_mass_tgc} (rel={rel_rho})"
        );
        // Direct cell evaluation must agree with m / dx^3 (not 1.91 * m / dx^3).
        let cell_rho = evaluate_cell_linear_snapshot(VolumeField::Rho, &tgc, 0, 0.0);
        let expected_cell_rho = (tgc.mass_msun[0] as f64) / 0.00202_f64.powi(3);
        assert!((cell_rho - expected_cell_rho).abs() / expected_cell_rho < 1e-5);

        let rl_nh = deposit_gas_level(
            &tgc,
            &tgc_idx,
            [0.0; 3],
            tgc.meta.rvir_kpc,
            16,
            VolumeField::NH,
            0.0,
            1,
            Default::default(),
        );
        let sum_nh_vol: f64 = rl_nh
            .data
            .iter()
            .map(|&v| 10.0_f64.powf(v as f64) * v_vox)
            .sum();
        let rel_nh = (sum_nh_vol - expected_nh_vol_tgc).abs() / expected_nh_vol_tgc;
        assert!(
            rel_nh < 1e-4,
            "AthenaPP hsml==dx nH integral failed: got {sum_nh_vol}, expected {expected_nh_vol_tgc} (rel={rel_nh})"
        );

        // 2. amr_cells_from_yt sphere-equivalent convention (hsml == (6/pi)^(1/3) * dx) on a
        //    CGM-scale 20 kpc box must stay untouched and conserve mass identically.
        let amr = make_grid(2.5, false, SimFormat::AthenaPP, &|_| 1.0e-3);
        assert!(!cartesian_hsml_is_dx(&amr));
        let amr_idx = SpatialIndex::build(&amr);
        let total_mass_amr: f64 = amr.mass_msun.iter().map(|&m| m as f64).sum();
        let rl_amr = deposit_gas_level(
            &amr,
            &amr_idx,
            [0.0; 3],
            amr.meta.rvir_kpc,
            16,
            VolumeField::Rho,
            0.0,
            1,
            Default::default(),
        );
        let v_vox_amr = rl_amr.voxel_kpc.powi(3);
        let sum_mass_amr: f64 = rl_amr
            .data
            .iter()
            .map(|&v| 10.0_f64.powf(v as f64) * v_vox_amr)
            .sum();
        assert!((sum_mass_amr - total_mass_amr).abs() / total_mass_amr < 1e-4);

        // 3. Custom X_H override in amr_cells_from_yt (e.g., X_H = 0.4 via athena_units.py)
        //    scales nh_cm3 by 0.4/0.76 without changing hsml, giving V_mn(0.76)/hsml^3 ≈ 0.995.
        //    Geometry-based detection must still classify this as sphere-equivalent (`false`)
        //    and conserve mass identically (never inflating volume by 6/pi).
        let mut amr_xh04 = amr.clone();
        for nh_i in &mut amr_xh04.nh_cm3 {
            *nh_i *= 0.4 / 0.76;
        }
        let amr_xh04_idx = SpatialIndex::build(&amr_xh04);
        assert!(
            !cartesian_hsml_is_dx(&amr_xh04),
            "amr_cells_from_yt with X_H=0.4 must not be misclassified as hsml==dx"
        );
        assert!(!cartesian_hsml_is_dx_with_index(&amr_xh04, Some(&amr_xh04_idx)));
        let rl_amr_xh04 = deposit_gas_level(
            &amr_xh04,
            &amr_xh04_idx,
            [0.0; 3],
            amr_xh04.meta.rvir_kpc,
            16,
            VolumeField::Rho,
            0.0,
            1,
            Default::default(),
        );
        let sum_mass_amr_xh04: f64 = rl_amr_xh04
            .data
            .iter()
            .map(|&v| 10.0_f64.powf(v as f64) * v_vox_amr)
            .sum();
        assert!(
            (sum_mass_amr_xh04 - total_mass_amr).abs() / total_mass_amr < 1e-4,
            "X_H=0.4 AMR Rho mass conservation failed: got {sum_mass_amr_xh04}, expected {total_mass_amr}"
        );

        // 4. Pure-hydrogen (X_H = 1.0) and void-clamped (nh <= 1e-12) hsml==dx grids must
        //    still be detected as hsml==dx, including direct per-cell Rho evaluations.
        let mut tgc_xh10 = tgc.clone();
        for nh_i in &mut tgc_xh10.nh_cm3 {
            *nh_i *= 1.0 / 0.76;
        }
        tgc_xh10.nh_cm3[0] = 1.0e-12; // void-clamped cell
        let tgc_xh10_idx = SpatialIndex::build(&tgc_xh10);
        assert!(cartesian_hsml_is_dx(&tgc_xh10));
        assert!(cartesian_hsml_is_dx_with_index(&tgc_xh10, Some(&tgc_xh10_idx)));
        let void_rho = evaluate_cell_linear_snapshot(VolumeField::Rho, &tgc_xh10, 0, 0.0);
        let expected_void_rho = (tgc_xh10.mass_msun[0] as f64) / 0.00202_f64.powi(3);
        assert!((void_rho - expected_void_rho).abs() / expected_void_rho < 1e-5);

        // 5. Shuffled cell ordering without a SpatialIndex still detects hsml==dx and AMR
        //    conventions via the bounded spatial scan fallback.
        let mut shuffled_tgc = tgc.clone();
        let n_shuf = shuffled_tgc.len();
        for i in 0..n_shuf {
            let j = (i * 131 + 17) % n_shuf;
            shuffled_tgc.x_kpc.swap(i, j);
            shuffled_tgc.y_kpc.swap(i, j);
            shuffled_tgc.z_kpc.swap(i, j);
            shuffled_tgc.nh_cm3.swap(i, j);
            shuffled_tgc.mass_msun.swap(i, j);
            shuffled_tgc.hsml_kpc.swap(i, j);
        }
        assert!(cartesian_hsml_is_dx(&shuffled_tgc));
        let mut shuffled_amr = amr_xh04.clone();
        for i in 0..n_shuf {
            let j = (i * 131 + 17) % n_shuf;
            shuffled_amr.x_kpc.swap(i, j);
            shuffled_amr.y_kpc.swap(i, j);
            shuffled_amr.z_kpc.swap(i, j);
            shuffled_amr.nh_cm3.swap(i, j);
            shuffled_amr.mass_msun.swap(i, j);
            shuffled_amr.hsml_kpc.swap(i, j);
        }
        assert!(!cartesian_hsml_is_dx(&shuffled_amr));

        // 6. Single-cell fallback: defaults to AMR (`false`) without explicit X_H, and honors
        //    explicit `element_abundances.h_frac` when present.
        let mut single_cell = tgc.clone();
        single_cell.meta.num_cells = 1;
        single_cell.x_kpc.truncate(1);
        single_cell.y_kpc.truncate(1);
        single_cell.z_kpc.truncate(1);
        single_cell.vx_kms.truncate(1);
        single_cell.vy_kms.truncate(1);
        single_cell.vz_kms.truncate(1);
        single_cell.nh_cm3.truncate(1);
        single_cell.temp_k.truncate(1);
        single_cell.metallicity_zsun.truncate(1);
        single_cell.hsml_kpc.truncate(1);
        single_cell.mass_msun.truncate(1);
        single_cell.x_hi.truncate(1);
        assert!(!cartesian_hsml_is_dx(&single_cell));
        single_cell.nh_cm3[0] *= 0.4 / 0.76;
        single_cell.element_abundances = Some(crate::snapshot::ElementAbundances {
            c_frac: vec![0.0],
            n_frac: vec![0.0],
            o_frac: vec![0.0],
            ne_frac: vec![0.0],
            mg_frac: vec![0.0],
            si_frac: vec![0.0],
            fe_frac: vec![0.0],
            h_frac: vec![0.4],
        });
        assert!(cartesian_hsml_is_dx(&single_cell));
    }

    #[test]
    fn subpc_half_width_below_1e_3_is_not_clamped_and_conserves_mass() {
        use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};

        // Guard checks for clamp_half_width_kpc
        assert_eq!(clamp_half_width_kpc(1e-3), 1e-3);
        assert_eq!(clamp_half_width_kpc(150.0), 150.0);
        assert_eq!(clamp_half_width_kpc(2.5e-4), 2.5e-4);
        assert_eq!(clamp_half_width_kpc(3.75e-6), 3.75e-6);
        assert_eq!(clamp_half_width_kpc(0.0), MIN_HALF_WIDTH_KPC);
        assert_eq!(clamp_half_width_kpc(-1.0), MIN_HALF_WIDTH_KPC);
        assert_eq!(clamp_half_width_kpc(f64::NAN), MIN_HALF_WIDTH_KPC);
        assert_eq!(clamp_half_width_kpc(f64::INFINITY), MIN_HALF_WIDTH_KPC);

        // Sub-pc uniform Cartesian grid matching bundle_dhandha_m57_s1000 nested L1 scale:
        // half_width = 2.5e-4 kpc (box = 5e-4 kpc = 0.5 pc), 4^3 cells -> dx = 1.25e-4 kpc.
        // Note: dx <= 1.001e-3 kpc exercises the `cell_volume_and_h_kpc` mass/nH path (the
        // `hsml == dx > 1.001e-3 kpc` branch is covered above at `dx = 0.00202 kpc`).
        let hw = 2.5e-4_f64;
        let n_side = 4usize;
        let dx = (2.0 * hw) / n_side as f64;
        let vol = dx * dx * dx;
        let nh = 1.0e4_f64;
        let mass_i = (nh * vol / VOL_KPC3_PER_MSUN_PER_NH) as f32;
        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        for iz in 0..n_side {
            for iy in 0..n_side {
                for ix in 0..n_side {
                    x.push((-hw + (ix as f64 + 0.5) * dx) as f32);
                    y.push((-hw + (iy as f64 + 0.5) * dx) as f32);
                    z.push((-hw + (iz as f64 + 0.5) * dx) as f32);
                }
            }
        }
        let n_cells = x.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                name: "subpc-hw".into(),
                format: SimFormat::AthenaPP,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 2.0 * hw,
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                center_kpc: [0.0; 3],
                rvir_kpc: hw,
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
            vx_kms: vec![0.0; n_cells],
            vy_kms: vec![0.0; n_cells],
            vz_kms: vec![0.0; n_cells],
            nh_cm3: vec![nh as f32; n_cells],
            temp_k: vec![30.0; n_cells],
            metallicity_zsun: vec![0.38; n_cells],
            hsml_kpc: vec![dx as f32; n_cells],
            mass_msun: vec![mass_i; n_cells],
            x_hi: vec![1.0; n_cells],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            element_abundances: None,
            stars: None,
            black_holes: None,
        };
        let idx = SpatialIndex::build(&snap);
        let req = VolumeRequest {
            center_kpc: [0.0; 3],
            half_width_kpc: hw,
            resolution: 16,
            field: VolumeField::Rho,
            redshift: Some(0.0),
            model: Default::default(),
        };
        let cube = voxelize_cube_raw(&snap, &idx, &req);
        assert!(
            (cube.half_width_kpc - hw).abs() <= 1e-15,
            "sub-pc half_width_kpc was clamped: got {} expected {}",
            cube.half_width_kpc,
            hw
        );
        let expected_mass: f64 = snap.mass_msun.iter().map(|&m| m as f64).sum();
        let v_vox = ((2.0 * cube.half_width_kpc) / cube.resolution as f64).powi(3);
        let got_mass: f64 = cube
            .data
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| 10.0_f64.powf(v as f64) * v_vox)
            .sum();
        let rel = (got_mass - expected_mass).abs() / expected_mass;
        assert!(
            rel < 1e-4,
            "sub-pc Rho mass conservation failed: got {got_mass}, expected {expected_mass} (rel={rel})"
        );
        // Also check multilevel L1..L4 half-widths are preserved without clamping to 1e-3 kpc.
        let mreq = MultilevelVolumeRequest {
            center_kpc: [0.0; 3],
            half_width_kpc: 1.0e-3,
            resolution: 16,
            field: VolumeField::NH,
            redshift: Some(0.0),
            model: Default::default(),
        };
        let (l4, _) = voxelize_single_level_with_bounds(&snap, &idx, &mreq, 4, None, None)
            .expect("L4 level");
        assert!(
            (l4.half_width_kpc - 3.75e-6).abs() <= 1e-15,
            "L4 half_width_kpc was clamped: got {}",
            l4.half_width_kpc
        );

        // Regression guard: unstructured sub-pc zoom where a large nearby cell lies outside the
        // zoom cube (`z = 2.5e-5 kpc`, `gz = 61.333 > n`) yet its physical M4 kernel
        // (`h_gas = 1.804e-4 kpc`, `raw_rad_vox = 384.9`) overlaps the entire L4 cube.
        // Preserving unclamped physical `crad` avoids kernel distortion and silent dropping.
        let mut usnap = snap.clone();
        usnap.meta.format = SimFormat::YtGeneric;
        usnap.meta.num_cells = 1;
        usnap.x_kpc = vec![0.0];
        usnap.y_kpc = vec![0.0];
        usnap.z_kpc = vec![2.5e-5];
        usnap.vx_kms = vec![0.0];
        usnap.vy_kms = vec![0.0];
        usnap.vz_kms = vec![0.0];
        usnap.nh_cm3 = vec![10.0];
        usnap.temp_k = vec![30.0];
        usnap.metallicity_zsun = vec![0.38];
        usnap.hsml_kpc = vec![4.0e-5];
        usnap.mass_msun = vec![1.0e-3];
        usnap.x_hi = vec![1.0];
        let uidx = SpatialIndex::build(&usnap);
        let (ul4, _) = voxelize_single_level_with_bounds(&usnap, &uidx, &mreq, 4, None, None)
            .expect("unstructured L4 level");
        assert!((ul4.half_width_kpc - 3.75e-6).abs() <= 1e-15);
        assert!(
            ul4.data.iter().any(|&v| v > 0),
            "overlapping sub-pc L4 cell must not be silently dropped"
        );

        let raw_ul4 = deposit_gas_level(
            &usnap,
            &uidx,
            [0.0; 3],
            3.75e-6,
            16,
            VolumeField::NH,
            0.0,
            4,
            Default::default(),
        );
        assert!(
            raw_ul4.data.iter().all(|v| v.is_finite()),
            "every voxel in L4 lies well inside h_gas = 1.804e-4 kpc and must be finite"
        );
        // Check deposited value at center voxel (ix=8, iy=8, iz=8) matches analytical M4 kernel
        let (vol_u, h_u) = cell_volume_and_h_kpc(1.0e-3, 10.0, 4.0e-5);
        let dx_u = (2.0 * 3.75e-6_f64) / 16.0;
        let vx = -3.75e-6 + 8.5 * dx_u;
        let vy = -3.75e-6 + 8.5 * dx_u;
        let vz = -3.75e-6 + 8.5 * dx_u - 2.5e-5;
        let q = (vx * vx + vy * vy + vz * vz).sqrt() / h_u;
        let w_q = sph_cubic_spline(q);
        let expected_nh_center = 10.0 * vol_u * (M4_3D_NORM / (h_u * h_u * h_u)) * w_q;
        let got_nh_center = 10.0_f64.powf(raw_ul4.data[8 + 16 * (8 + 16 * 8)] as f64);
        let rel_center = (got_nh_center - expected_nh_center).abs() / expected_nh_center;
        assert!(
            rel_center < 1e-3,
            "L4 coarse-grid M4 deposition distorted: got {got_nh_center}, expected {expected_nh_center} (rel={rel_center})"
        );
        // Voxels closer to z = 2.5e-5 kpc (iz=15) must have strictly higher nH than iz=0
        let nh_z0 = raw_ul4.data[8 + 16 * 8];
        let nh_z15 = raw_ul4.data[8 + 16 * (8 + 16 * 15)];
        assert!(nh_z15 > nh_z0, "expected iz=15 ({nh_z15}) > iz=0 ({nh_z0})");

        // Boundary guard: cell whose outer edge lies just outside the L4 cube (z - h_gas ~ hw)
        // must not panic in build_z_csr even if f32 coarse projection puts cgz - crad near nc.
        usnap.z_kpc = vec![(3.75e-6 + h_u - 1e-10) as f32];
        let uidx_edge = SpatialIndex::build(&usnap);
        let _ = deposit_gas_level(
            &usnap,
            &uidx_edge,
            [0.0; 3],
            3.75e-6,
            16,
            VolumeField::NH,
            0.0,
            4,
            Default::default(),
        );
    }
}
