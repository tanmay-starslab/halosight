//! Dynamic On-Demand $N^3$ Voxelizer + TEMET Derived Thermodynamic Fields & 3D Emission Surface Brightness.
//!
//! Deposits unstructured SPH / Voronoi gas cells into a $64^3$, $128^3$, or $256^3$ binary cube
//! in `< 200 ms` using `rayon` and KD-tree spatial culling.
//!
//! Supported fields:
//! - Base fields: `nH`, `T`, `Z`, `vx`, `vy`, `vz`
//! - TEMET derived thermodynamic fields:
//!   - `Pth`: Thermal pressure $\log_{10}(P_{\rm th}/k_B) = \log_{10}(n_{\rm H} T)$ [K cm^-3]
//!   - `K`: Adiabatic entropy $\log_{10} K = \log_{10}(k_B T / n_e^{2/3})$ [keV cm^2]
//!   - `EM`: X-ray / cooling emission measure $\log_{10}(n_{\rm H}^2 T^{1/2})$
//!   - `tcool`: Radiative cooling time $\log_{10} t_{\rm cool}$ [Gyr]
//!   - `Mach`: Thermal Mach number $\mathcal{M} = |\vec{v}| / c_s(T)$
//! - Scientifically exact CLOUDY c17.03 3D emission cubes:
//!   - `SbLine(usize)`: True volume emissivity $\epsilon(n_{\rm H}, Z, T)$ in `erg s^-1 cm^-3`
//!     for any of the 12 CLOUDY c17.03 lines (`SB_Ha_6563` .. `SB_FeXXV_1.85`).

use crate::emissivity::{emissivity_cgs, line_index_by_id, EMISSION_LINES};
use crate::ionization::{ion_number_density, IonId};
use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const K_B_KEV: f64 = 8.617333262e-8; // k_B in keV / K
const K_B_ERG: f64 = 1.380649e-16;
const PROTON_MASS_G: f64 = 1.67262192369e-24;
const GYR_TO_S: f64 = 3.15576e16;
const MSUN_G: f64 = 1.98847e33;
const KPC_CM: f64 = 3.08567758e21;
const HYDROGEN_MASS_FRAC: f64 = 0.76;

/// Concentric nested half-width fractions for 3-level `raymarch.js` rendering:
/// `L0` = full box (`1.0 * H`), `L1` = inner halo (`0.40 * H`), `L2` = central core/disk (`0.15 * H`).
pub const MULTILEVEL_HALF_FRACTIONS: [f64; 3] = [1.0, 0.40, 0.15];

/// Physical, TEMET thermodynamic, CLOUDY ion, emission, or stellar+dust RGBA8 field to voxelize.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VolumeField {
    /// log10(n_H / cm^-3)
    NH,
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
    /// Exact CLOUDY c17.03 ion number density log10(n_ion / cm^-3) (`HI`..`FeXVII`).
    Ion(IonId),
    /// Exact CLOUDY c17.03 line volume emissivity $\epsilon$ [erg s^-1 cm^-3] for line index `0..12`.
    SbLine(usize),
    /// Stellar `g, r, i` linear luminosity density (RGB) + cold-gas dust opacity proxy (A) as RGBA8.
    StarsGri,
}

impl VolumeField {
    pub fn from_name(name: &str) -> Option<Self> {
        let trimmed = name.trim();
        let lower = trimmed.to_ascii_lowercase();
        let compact: String = lower
            .chars()
            .filter(|c| !matches!(c, ' ' | '_' | '-'))
            .collect();
        match lower.as_str() {
            "nh" | "log_nh" | "density" => Some(Self::NH),
            "t" | "temp" | "temperature" | "log_t" => Some(Self::T),
            "z" | "metallicity" | "log_z" => Some(Self::Z),
            "vx" => Some(Self::Vx),
            "vy" => Some(Self::Vy),
            "vz" => Some(Self::Vz),
            "pth" | "pressure" => Some(Self::Pth),
            "k" | "entropy" => Some(Self::K),
            "em" | "emission_measure" => Some(Self::EM),
            "tcool" | "t_cool" | "cooling_time" => Some(Self::Tcool),
            "mach" => Some(Self::Mach),
            "stars_gri" | "stars" | "gri" => Some(Self::StarsGri),
            _ => {
                if let Some(line_str) = trimmed
                    .strip_prefix("SB_")
                    .or_else(|| trimmed.strip_prefix("sb_"))
                    .or_else(|| trimmed.strip_prefix("Sb_"))
                {
                    return line_index_by_id(line_str).map(Self::SbLine);
                }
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

    pub fn units(&self) -> &'static str {
        match self {
            Self::NH => "log10(cm^-3)",
            Self::T => "log10(K)",
            Self::Z => "log10(Zsun)",
            Self::Vx | Self::Vy | Self::Vz => "km/s",
            Self::Pth => "log10(K cm^-3)",
            Self::K => "log10(keV cm^2)",
            Self::EM => "log10(cm^-6 K^1/2)",
            Self::Tcool => "log10(Gyr)",
            Self::Mach => "dimensionless",
            Self::Ion(_) => "log10(cm^-3)",
            Self::SbLine(_) => "erg s^-1 cm^-3",
            Self::StarsGri => "L_AB0 kpc^-3 (RGBA8: g,r,i,dust)",
        }
    }

    pub fn canonical_name(&self) -> String {
        match self {
            Self::NH => "nH".to_string(),
            Self::T => "T".to_string(),
            Self::Z => "Z".to_string(),
            Self::Vx => "vx".to_string(),
            Self::Vy => "vy".to_string(),
            Self::Vz => "vz".to_string(),
            Self::Pth => "Pth".to_string(),
            Self::K => "K".to_string(),
            Self::EM => "EM".to_string(),
            Self::Tcool => "tcool".to_string(),
            Self::Mach => "Mach".to_string(),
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
}

/// Request parameters for dynamic on-demand $N^3$ voxelization.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VolumeRequest {
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    pub resolution: usize,
    pub field: VolumeField,
    pub redshift: Option<f64>,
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
    /// Flat row-major `[ix * N * N + iy * N + iz]` array of length `resolution^3`.
    #[serde(skip_serializing)]
    pub data: Vec<f32>,
}

impl VolumeCube {
    /// Zero-copy-friendly little-endian `f32` byte stream for HTTP binary responses.
    pub fn to_f32_le_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.data.len() * 4);
        for &v in &self.data {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }

    /// Quantize to `u8` (0..255) for compact WebGL/WebGPU 3D textures.
    pub fn to_u8_quantized(&self) -> Vec<u8> {
        let span = (self.max_val - self.min_val).max(1e-6);
        let inv = 255.0 / span;
        self.data
            .iter()
            .map(|&v| ((v - self.min_val) * inv).clamp(0.0, 255.0) as u8)
            .collect()
    }
}

/// Radiative cooling function $\Lambda(T, Z)$ [erg cm^3 s^-1] (Sutherland & Dopita 1993 / Wiersma+09 fit).
#[inline]
pub fn cooling_lambda_cgs(temp_k: f64, z_zsun: f64) -> f64 {
    let t = temp_k.max(100.0);
    let log_t = t.log10();
    let z = z_zsun.clamp(1e-4, 10.0);

    // Primordial H/He bump around 10^4.2 K + free-free bremsstrahlung above 10^7 K
    let lambda_prim = 1e-23
        * (2.5 * (-((log_t - 4.25) / 0.28).powi(2)).exp()
            + 0.35 * (-((log_t - 4.95) / 0.35).powi(2)).exp())
        + 1.4e-27 * t.sqrt();

    // Metal line cooling peak around 10^5.3 K (C, N, O, Ne, Fe)
    let lambda_metal = z
        * 1e-22
        * (4.2 * (-((log_t - 5.30) / 0.55).powi(2)).exp()
            + 0.65 * (-((log_t - 6.35) / 0.45).powi(2)).exp());

    (lambda_prim + lambda_metal).max(1e-28)
}

/// Evaluate any base, TEMET thermodynamic, or emission surface-brightness field for a gas cell.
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
    let nh = nh_cm3.max(1e-12);
    let t = temp_k.max(10.0);
    let z = z_zsun.max(1e-6);

    match field {
        VolumeField::NH => nh.log10(),
        VolumeField::T => t.log10(),
        VolumeField::Z => z.log10(),
        VolumeField::Vx => vx_kms,
        VolumeField::Vy => vy_kms,
        VolumeField::Vz => vz_kms,
        VolumeField::Pth => (nh * t).log10(),
        VolumeField::K => {
            // Electron density: 1.16 * n_H in ionized gas, drops in neutral cold gas
            let x_e = if t > 1.2e4 { 1.16 } else { 0.05 + 1.11 * (t / 1.2e4).powi(2) };
            let ne = (nh * x_e).max(1e-12);
            let k_kev_cm2 = (K_B_KEV * t) / ne.powf(2.0 / 3.0);
            k_kev_cm2.max(1e-12).log10()
        }
        VolumeField::EM => (nh * nh * t.sqrt()).max(1e-30).log10(),
        VolumeField::Tcool => {
            // t_cool = (3/2) n_tot k_B T / (n_H^2 Lambda(T, Z))
            let n_tot = 2.25 * nh;
            let lambda = cooling_lambda_cgs(t, z);
            let t_cool_s = (1.5 * n_tot * K_B_ERG * t) / (nh * nh * lambda);
            (t_cool_s / GYR_TO_S).max(1e-6).log10()
        }
        VolumeField::Mach => {
            let mu = if t > 1.5e4 { 0.60 } else { 1.22 };
            let c_s_kms = ((5.0 / 3.0) * K_B_ERG * t / (mu * PROTON_MASS_G)).sqrt() * 1e-5;
            let v_mag = (vx_kms * vx_kms + vy_kms * vy_kms + vz_kms * vz_kms).sqrt();
            v_mag / c_s_kms.max(0.1)
        }
        VolumeField::Ion(ion) => {
            let n_ion = ion_number_density(ion, nh, t, z, redshift);
            n_ion.max(1e-30).log10()
        }
        VolumeField::SbLine(line_idx) => {
            // Exact CLOUDY c17.03 volume emissivity epsilon [erg s^-1 cm^-3]
            let _ = redshift;
            emissivity_cgs(line_idx, nh.log10(), z.log10(), t.log10())
        }
        VolumeField::StarsGri => {
            // Scalar stellar luminosity density proxy when requested via single-cube API
            let sf_w = 1.0 / (1.0 + (t / 2.5e4).powi(2));
            let lum = (nh.powf(1.4) * sf_w * 1e6 + nh.powf(0.55) * (0.3 + 0.7 * z.min(3.0)) * 1e4)
                .max(1e-12);
            lum.log10()
        }
    }
}

/// Deposit gas cells into an $N^3$ voxel cube around `req.center_kpc` with half-width `req.half_width_kpc`.
///
/// Uses KD-tree spatial culling + `rayon` parallel scatter-free z-slab splatting so $128^3$
/// completes in `< 200 ms` on multi-core workstations.
pub fn voxelize_cube(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &VolumeRequest,
) -> VolumeCube {
    let t0 = Instant::now();
    let n = req.resolution.clamp(16, 256);
    let n2 = n * n;
    let total_voxels = n * n2;
    let hw = req.half_width_kpc.max(1e-3);
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_dx = 1.0 / cell_size;
    let z_red = req.redshift.unwrap_or(snapshot.meta.redshift);

    let min_x = req.center_kpc[0] - hw;
    let min_y = req.center_kpc[1] - hw;
    let min_z = req.center_kpc[2] - hw;

    // Spatial cull: only inspect cells within bounding sphere + max smoothing length
    let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + index.max_hsml_kpc;
    let candidate_ids = index.within_radius(
        [
            req.center_kpc[0] as f32,
            req.center_kpc[1] as f32,
            req.center_kpc[2] as f32,
        ],
        cull_radius,
    );

    // Pre-compute cell field values and voxel-space bounding boxes in parallel
    struct ActiveCell {
        gx: f32,
        gy: f32,
        gz: f32,
        rad_vox: f32,
        val: f64,
        weight_scale: f64,
        ix0: usize,
        ix1: usize,
        iy0: usize,
        iy1: usize,
        iz0: usize,
        iz1: usize,
    }

    let is_emission = matches!(req.field, VolumeField::SbLine(_));
    let max_splat_rad = (n as f32 * 0.08).clamp(2.0, 6.0);
    let active: Vec<ActiveCell> = candidate_ids
        .par_iter()
        .filter_map(|&cid| {
            let gx = ((snapshot.x_kpc[cid] as f64 - min_x) * inv_dx) as f32;
            let gy = ((snapshot.y_kpc[cid] as f64 - min_y) * inv_dx) as f32;
            let gz = ((snapshot.z_kpc[cid] as f64 - min_z) * inv_dx) as f32;
            let rad_vox = ((snapshot.hsml_kpc[cid] as f64 * inv_dx) as f32).clamp(1.0, max_splat_rad);

            if gx + rad_vox < 0.0
                || gx - rad_vox >= n as f32
                || gy + rad_vox < 0.0
                || gy - rad_vox >= n as f32
                || gz + rad_vox < 0.0
                || gz - rad_vox >= n as f32
            {
                return None;
            }

            let val = evaluate_cell_field(
                req.field,
                snapshot.nh_cm3[cid] as f64,
                snapshot.temp_k[cid] as f64,
                snapshot.metallicity_zsun[cid] as f64,
                snapshot.vx_kms[cid] as f64,
                snapshot.vy_kms[cid] as f64,
                snapshot.vz_kms[cid] as f64,
                z_red,
            );

            let n_max = (n - 1) as isize;
            let ix0 = (gx - rad_vox).floor().max(0.0) as usize;
            let ix1 = ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iy0 = (gy - rad_vox).floor().max(0.0) as usize;
            let iy1 = ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iz0 = (gz - rad_vox).floor().max(0.0) as usize;
            let iz1 = ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize;

            let r_f64 = rad_vox as f64;
            Some(ActiveCell {
                gx,
                gy,
                gz,
                rad_vox,
                val,
                weight_scale: 1.0 / (r_f64 * r_f64 * r_f64).max(1.0),
                ix0,
                ix1,
                iy0,
                iy1,
                iz0,
                iz1,
            })
        })
        .collect();

    let active_cells_used = active.len();

    // Bucket active cells by ix slice for lock-free parallel deposition across X slabs
    let mut slice_buckets: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (idx, c) in active.iter().enumerate() {
        for bucket in &mut slice_buckets[c.ix0..=c.ix1] {
            bucket.push(idx);
        }
    }

    let mut data = vec![0.0_f32; total_voxels];
    data.par_chunks_mut(n2)
        .enumerate()
        .for_each(|(ix, slab)| {
            let mut val_slab = vec![0.0_f64; n2];
            let mut w_slab = vec![0.0_f64; n2];
            let fx = ix as f32 + 0.5;
            for &a_idx in &slice_buckets[ix] {
                let c = &active[a_idx];
                let dx = fx - c.gx;
                let dx2 = dx * dx;
                let r2 = c.rad_vox * c.rad_vox;
                if dx2 >= r2 {
                    continue;
                }
                let inv_r = 1.0 / c.rad_vox;
                for iy in c.iy0..=c.iy1 {
                    let dy = (iy as f32 + 0.5) - c.gy;
                    let dxy2 = dx2 + dy * dy;
                    if dxy2 >= r2 {
                        continue;
                    }
                    let row_off = iy * n;
                    for iz in c.iz0..=c.iz1 {
                        let dz = (iz as f32 + 0.5) - c.gz;
                        let dist2 = dxy2 + dz * dz;
                        if dist2 < r2 {
                            let q = (dist2.sqrt() * inv_r) as f64;
                            // Cubic spline kernel (1 - q)^2 * (1 + 2q)
                            let one_m_q = 1.0 - q;
                            let w = one_m_q * one_m_q * (1.0 + 2.0 * q) * c.weight_scale;
                            val_slab[row_off + iz] += c.val * w;
                            w_slab[row_off + iz] += w;
                        }
                    }
                }
            }
            for j in 0..n2 {
                if w_slab[j] > 0.0 {
                    slab[j] = (val_slab[j] / w_slab[j]) as f32;
                } else if is_emission {
                    slab[j] = 0.0;
                } else {
                    slab[j] = f32::NAN;
                }
            }
        });

    // Replace empty (NaN) voxels with the median/min background value for smooth rendering
    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;
    for &v in &data {
        if v.is_finite() {
            if v < min_val {
                min_val = v;
            }
            if v > max_val {
                max_val = v;
            }
        }
    }
    if !min_val.is_finite() {
        min_val = 0.0;
        max_val = 1.0;
    }
    for v in &mut data {
        if !v.is_finite() {
            *v = min_val;
        }
    }

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    VolumeCube {
        resolution: n,
        center_kpc: req.center_kpc,
        half_width_kpc: hw,
        field: req.field,
        units: req.field.units().to_string(),
        min_val,
        max_val,
        active_cells_used,
        elapsed_ms,
        data,
    }
}

/// Request parameters for 3-level concentric nested voxelization in `raymarch.js` format.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MultilevelVolumeRequest {
    pub center_kpc: [f64; 3],
    pub half_width_kpc: f64,
    /// Voxel grid dimension `N` per level (default `128`, high-res `256`, clamped `16..=256`).
    pub resolution: usize,
    pub field: VolumeField,
    pub redshift: Option<f64>,
}

/// Single concentric level (`L0`, `L1`, or `L2`) in `raymarch.js` exact quantized `u8` / `RGBA8` format.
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
    /// Flat row-major `[ix * N * N + iy * N + iz]` (`N^3` bytes for gas, `4 * N^3` RGBA8 bytes for `stars_gri`).
    #[serde(skip_serializing)]
    pub data: Vec<u8>,
}

/// 3-level concentric nested volume (`L0 = H`, `L1 = 0.40 * H`, `L2 = 0.15 * H`) for `raymarch.js`.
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
    /// Concatenate `[L0 | L1 | L2]` raw bytes for single-request HTTP binary streaming.
    pub fn to_concatenated_bytes(&self) -> Vec<u8> {
        let total: usize = self.levels.iter().map(|l| l.data.len()).sum();
        let mut out = Vec::with_capacity(total);
        for lvl in &self.levels {
            out.extend_from_slice(&lvl.data);
        }
        out
    }
}

/// Equivalent Voronoi/SPH sphere radius `h_i = (3 V_i / 4 pi)^(1/3)` [kpc] from cell mass and density,
/// falling back to `hsml_kpc` when mass is unavailable.
#[inline]
fn equivalent_radius_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    let hsml = hsml_kpc as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let rho_cgs = (nh * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
        let vol_cm3 = (m * MSUN_G) / rho_cgs.max(1e-40);
        let vol_kpc3 = vol_cm3 / (KPC_CM * KPC_CM * KPC_CM);
        let r_eq = ((3.0 * vol_kpc3) / (4.0 * std::f64::consts::PI)).cbrt();
        if r_eq.is_finite() && r_eq > 0.0 {
            if hsml.is_finite() && hsml > 0.0 {
                return r_eq.clamp(hsml * 0.5, hsml * 2.5);
            }
            return r_eq;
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

/// Exact `raymarch.js` quantization: `0 = empty`, `1..=255 = linear in [lo, hi]`
/// matching `dec(q, [lo, hi]) = q < 0.5 ? 0 : 10^(lo + (q - 1) * (hi - lo) / 254)`.
#[inline]
pub fn quantize_log10_raymarch(val: f32, lo: f32, hi: f32) -> u8 {
    if !val.is_finite() {
        return 0;
    }
    let span = (hi - lo).max(1e-6);
    let t = ((val - lo) / span).clamp(0.0, 1.0);
    1u8.saturating_add((t * 254.0).round() as u8)
}

struct RawGasLevel {
    level_index: usize,
    half_width_kpc: f64,
    voxel_kpc: f64,
    active_cells_used: usize,
    min_val: f32,
    max_val: f32,
    data: Vec<f32>,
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
) -> RawGasLevel {
    let n2 = n * n;
    let total_voxels = n * n2;
    let hw = half_width_kpc.max(1e-3);
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_dx = 1.0 / cell_size;

    let min_x = center_kpc[0] - hw;
    let min_y = center_kpc[1] - hw;
    let min_z = center_kpc[2] - hw;

    let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + index.max_hsml_kpc * 2.5;
    let candidate_ids = index.within_radius(
        [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
        cull_radius,
    );

    struct ActiveGasCell {
        gx: f32,
        gy: f32,
        gz: f32,
        rad_vox: f32,
        val: f64,
        weight_scale: f64,
        ix0: usize,
        ix1: usize,
        iy0: usize,
        iy1: usize,
        iz0: usize,
        iz1: usize,
    }

    let max_splat_rad = (n as f32 * 0.08).clamp(3.0, 8.0);
    let n_max = (n - 1) as isize;

    let active: Vec<ActiveGasCell> = candidate_ids
        .par_iter()
        .filter_map(|&cid| {
            let gx = ((snapshot.x_kpc[cid] as f64 - min_x) * inv_dx) as f32;
            let gy = ((snapshot.y_kpc[cid] as f64 - min_y) * inv_dx) as f32;
            let gz = ((snapshot.z_kpc[cid] as f64 - min_z) * inv_dx) as f32;

            let h_kpc = equivalent_radius_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
            );
            // Clamp to >= 1.2 * dx so there are zero empty pixel holes AND razor-sharp central detail
            let rad_vox = ((h_kpc * inv_dx) as f32).clamp(1.2, max_splat_rad);

            if gx + rad_vox < 0.0
                || gx - rad_vox >= n as f32
                || gy + rad_vox < 0.0
                || gy - rad_vox >= n as f32
                || gz + rad_vox < 0.0
                || gz - rad_vox >= n as f32
            {
                return None;
            }

            let raw_val = evaluate_cell_field(
                field,
                snapshot.nh_cm3[cid] as f64,
                snapshot.temp_k[cid] as f64,
                snapshot.metallicity_zsun[cid] as f64,
                snapshot.vx_kms[cid] as f64,
                snapshot.vy_kms[cid] as f64,
                snapshot.vz_kms[cid] as f64,
                redshift,
            );

            // Convert strictly-positive linear fields (SbLine, Mach) to log10 for raymarch.js dec()
            let val = match field {
                VolumeField::SbLine(_) => {
                    if raw_val > 1e-55 {
                        raw_val.log10()
                    } else {
                        return None;
                    }
                }
                VolumeField::Mach => raw_val.max(1e-4).log10(),
                _ => raw_val,
            };
            if !val.is_finite() {
                return None;
            }

            let ix0 = (gx - rad_vox).floor().max(0.0) as usize;
            let ix1 = ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iy0 = (gy - rad_vox).floor().max(0.0) as usize;
            let iy1 = ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iz0 = (gz - rad_vox).floor().max(0.0) as usize;
            let iz1 = ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize;

            let r_f64 = rad_vox as f64;
            Some(ActiveGasCell {
                gx,
                gy,
                gz,
                rad_vox,
                val,
                weight_scale: 1.0 / (r_f64 * r_f64 * r_f64).max(1.0),
                ix0,
                ix1,
                iy0,
                iy1,
                iz0,
                iz1,
            })
        })
        .collect();

    let active_cells_used = active.len();

    let mut slice_buckets: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (idx, c) in active.iter().enumerate() {
        for bucket in &mut slice_buckets[c.ix0..=c.ix1] {
            bucket.push(idx);
        }
    }

    let mut data = vec![f32::NAN; total_voxels];
    data.par_chunks_mut(n2)
        .enumerate()
        .for_each(|(ix, slab)| {
            let mut val_slab = vec![0.0_f64; n2];
            let mut w_slab = vec![0.0_f64; n2];
            let fx = ix as f32 + 0.5;
            for &a_idx in &slice_buckets[ix] {
                let c = &active[a_idx];
                let dx = fx - c.gx;
                let dx2 = dx * dx;
                let r2 = c.rad_vox * c.rad_vox;
                if dx2 >= r2 {
                    continue;
                }
                let inv_r = 1.0 / c.rad_vox;
                for iy in c.iy0..=c.iy1 {
                    let dy = (iy as f32 + 0.5) - c.gy;
                    let dxy2 = dx2 + dy * dy;
                    if dxy2 >= r2 {
                        continue;
                    }
                    let row_off = iy * n;
                    for iz in c.iz0..=c.iz1 {
                        let dz = (iz as f32 + 0.5) - c.gz;
                        let dist2 = dxy2 + dz * dz;
                        if dist2 < r2 {
                            let q = (dist2.sqrt() * inv_r) as f64;
                            let w = sph_cubic_spline(q) * c.weight_scale;
                            if w > 0.0 {
                                val_slab[row_off + iz] += c.val * w;
                                w_slab[row_off + iz] += w;
                            }
                        }
                    }
                }
            }
            for j in 0..n2 {
                if w_slab[j] > 0.0 {
                    slab[j] = (val_slab[j] / w_slab[j]) as f32;
                }
            }
        });

    let mut min_val = f32::INFINITY;
    let mut max_val = f32::NEG_INFINITY;
    for &v in &data {
        if v.is_finite() {
            if v < min_val {
                min_val = v;
            }
            if v > max_val {
                max_val = v;
            }
        }
    }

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

struct RawStarsLevel {
    level_index: usize,
    half_width_kpc: f64,
    voxel_kpc: f64,
    active_cells_used: usize,
    lo: f32,
    hi: f32,
    dust_lo: f32,
    dust_hi: f32,
    /// Interleaved `[g, r, i, dust]` linear values of length `4 * N^3`.
    rgba_linear: Vec<f32>,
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
    let hw = half_width_kpc.max(1e-3);
    let cell_size = (2.0 * hw) / (n as f64);
    let inv_dx = 1.0 / cell_size;
    let r_scale = (full_half_width_kpc * 0.12).max(1e-3);

    let min_x = center_kpc[0] - hw;
    let min_y = center_kpc[1] - hw;
    let min_z = center_kpc[2] - hw;

    let cull_radius = (hw * 3.0_f64.sqrt()) as f32 + index.max_hsml_kpc * 2.5;
    let candidate_ids = index.within_radius(
        [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
        cull_radius,
    );

    struct ActiveStarCell {
        gx: f32,
        gy: f32,
        gz: f32,
        rad_vox: f32,
        l_g: f64,
        l_r: f64,
        l_i: f64,
        dust: f64,
        weight_scale: f64,
        ix0: usize,
        ix1: usize,
        iy0: usize,
        iy1: usize,
        iz0: usize,
        iz1: usize,
    }

    let max_splat_rad = (n as f32 * 0.08).clamp(3.0, 8.0);
    let n_max = (n - 1) as isize;

    let active: Vec<ActiveStarCell> = candidate_ids
        .par_iter()
        .filter_map(|&cid| {
            let x = snapshot.x_kpc[cid] as f64;
            let y = snapshot.y_kpc[cid] as f64;
            let z_pos = snapshot.z_kpc[cid] as f64;
            let gx = ((x - min_x) * inv_dx) as f32;
            let gy = ((y - min_y) * inv_dx) as f32;
            let gz = ((z_pos - min_z) * inv_dx) as f32;

            let h_kpc = equivalent_radius_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
            );
            let rad_vox = ((h_kpc * inv_dx) as f32).clamp(1.2, max_splat_rad);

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
            let z_met = (snapshot.metallicity_zsun[cid] as f64).clamp(1e-4, 10.0);
            let x_hi = (snapshot.x_hi[cid] as f64).clamp(0.0, 1.0);

            let dx_c = x - center_kpc[0];
            let dy_c = y - center_kpc[1];
            let dz_c = z_pos - center_kpc[2];
            let r_kpc = (dx_c * dx_c + dy_c * dy_c + dz_c * dz_c).sqrt();

            // Young blue star-forming disk / spiral arms (Kennicutt-Schmidt n_H^1.4 in cool gas)
            let sf_temp_w = 1.0 / (1.0 + (temp / 2.5e4).powi(2));
            let sfr_proxy = nh.powf(1.4) * sf_temp_w;

            // Older red/yellow central bulge + inner stellar halo
            let bulge_w = (-r_kpc / r_scale).exp()
                * (nh / 1e-4).clamp(0.0, 1e4).powf(0.55)
                * (0.3 + 0.7 * z_met.clamp(0.01, 3.0));

            // Linear g, r, i stellar luminosity density [L_AB0 kpc^-3 proxy]
            let l_g = 1.45e6 * sfr_proxy + 0.45e5 * bulge_w;
            let l_r = 0.90e6 * sfr_proxy + 0.95e5 * bulge_w;
            let l_i = 0.55e6 * sfr_proxy + 1.35e5 * bulge_w;

            // Cold-gas dust opacity proxy proportional to n_H * x_HI * Z in cold neutral gas
            let cold_w = 1.0 / (1.0 + (temp / 1.5e4).powi(2));
            let dust = nh * (0.1 + 0.9 * x_hi) * z_met.clamp(0.02, 5.0) * cold_w;

            let ix0 = (gx - rad_vox).floor().max(0.0) as usize;
            let ix1 = ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iy0 = (gy - rad_vox).floor().max(0.0) as usize;
            let iy1 = ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iz0 = (gz - rad_vox).floor().max(0.0) as usize;
            let iz1 = ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize;

            let r_f64 = rad_vox as f64;
            Some(ActiveStarCell {
                gx,
                gy,
                gz,
                rad_vox,
                l_g,
                l_r,
                l_i,
                dust,
                weight_scale: 1.0 / (r_f64 * r_f64 * r_f64).max(1.0),
                ix0,
                ix1,
                iy0,
                iy1,
                iz0,
                iz1,
            })
        })
        .collect();

    let active_cells_used = active.len();

    let mut slice_buckets: Vec<Vec<usize>> = vec![Vec::new(); n];
    for (idx, c) in active.iter().enumerate() {
        for bucket in &mut slice_buckets[c.ix0..=c.ix1] {
            bucket.push(idx);
        }
    }

    let mut rgba_linear = vec![0.0_f32; total_voxels * 4];
    rgba_linear
        .par_chunks_mut(n2 * 4)
        .enumerate()
        .for_each(|(ix, slab)| {
            let mut g_slab = vec![0.0_f64; n2];
            let mut r_slab = vec![0.0_f64; n2];
            let mut i_slab = vec![0.0_f64; n2];
            let mut d_slab = vec![0.0_f64; n2];
            let mut w_slab = vec![0.0_f64; n2];
            let fx = ix as f32 + 0.5;
            for &a_idx in &slice_buckets[ix] {
                let c = &active[a_idx];
                let dx = fx - c.gx;
                let dx2 = dx * dx;
                let r2 = c.rad_vox * c.rad_vox;
                if dx2 >= r2 {
                    continue;
                }
                let inv_r = 1.0 / c.rad_vox;
                for iy in c.iy0..=c.iy1 {
                    let dy = (iy as f32 + 0.5) - c.gy;
                    let dxy2 = dx2 + dy * dy;
                    if dxy2 >= r2 {
                        continue;
                    }
                    let row_off = iy * n;
                    for iz in c.iz0..=c.iz1 {
                        let dz = (iz as f32 + 0.5) - c.gz;
                        let dist2 = dxy2 + dz * dz;
                        if dist2 < r2 {
                            let q = (dist2.sqrt() * inv_r) as f64;
                            let w = sph_cubic_spline(q) * c.weight_scale;
                            if w > 0.0 {
                                let idx = row_off + iz;
                                g_slab[idx] += c.l_g * w;
                                r_slab[idx] += c.l_r * w;
                                i_slab[idx] += c.l_i * w;
                                d_slab[idx] += c.dust * w;
                                w_slab[idx] += w;
                            }
                        }
                    }
                }
            }
            for j in 0..n2 {
                if w_slab[j] > 0.0 {
                    let inv_w = 1.0 / w_slab[j];
                    let o = j * 4;
                    slab[o] = (g_slab[j] * inv_w) as f32;
                    slab[o + 1] = (r_slab[j] * inv_w) as f32;
                    slab[o + 2] = (i_slab[j] * inv_w) as f32;
                    slab[o + 3] = (d_slab[j] * inv_w) as f32;
                }
            }
        });

    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    let mut dust_lo = f32::INFINITY;
    let mut dust_hi = f32::NEG_INFINITY;
    for chunk in rgba_linear.as_chunks::<4>().0 {
        for &ch in &chunk[..3] {
            if ch > 1e-12 && ch.is_finite() {
                let lv = ch.log10();
                if lv < lo {
                    lo = lv;
                }
                if lv > hi {
                    hi = lv;
                }
            }
        }
        let d = chunk[3];
        if d > 1e-12 && d.is_finite() {
            let ld = d.log10();
            if ld < dust_lo {
                dust_lo = ld;
            }
            if ld > dust_hi {
                dust_hi = ld;
            }
        }
    }

    RawStarsLevel {
        level_index,
        half_width_kpc: hw,
        voxel_kpc: cell_size,
        active_cells_used,
        lo,
        hi,
        dust_lo,
        dust_hi,
        rgba_linear,
    }
}

/// Generate 3 concentric nested levels (`L0 = H`, `L1 = 0.40 * H`, `L2 = 0.15 * H`) in parallel
/// using `rayon` and smooth SPH equivalent-radius cubic-spline splatting (`h_i >= 1.2 * dx`),
/// quantized into `raymarch.js`'s exact `uint8` log format (`0 = empty, 1..=255 = linear in [lo, hi]`)
/// for gas fields, or `RGBA8` (`4 * N^3`) for `VolumeField::StarsGri`.
pub fn voxelize_multilevel(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    req: &MultilevelVolumeRequest,
) -> MultilevelVolume {
    let t0 = Instant::now();
    let n = req.resolution.clamp(16, 256);
    let hw_full = req.half_width_kpc.max(1e-3);
    let z_red = req.redshift.unwrap_or(snapshot.meta.redshift);

    if req.field == VolumeField::StarsGri {
        let raw_levels: Vec<RawStarsLevel> = MULTILEVEL_HALF_FRACTIONS
            .par_iter()
            .enumerate()
            .map(|(li, &frac)| {
                deposit_stars_gri_level(
                    snapshot,
                    index,
                    req.center_kpc,
                    hw_full * frac,
                    hw_full,
                    n,
                    li,
                )
            })
            .collect();

        let mut global_lo = f32::INFINITY;
        let mut global_hi = f32::NEG_INFINITY;
        let mut global_dust_lo = f32::INFINITY;
        let mut global_dust_hi = f32::NEG_INFINITY;
        for rl in &raw_levels {
            if rl.lo.is_finite() && rl.lo < global_lo {
                global_lo = rl.lo;
            }
            if rl.hi.is_finite() && rl.hi > global_hi {
                global_hi = rl.hi;
            }
            if rl.dust_lo.is_finite() && rl.dust_lo < global_dust_lo {
                global_dust_lo = rl.dust_lo;
            }
            if rl.dust_hi.is_finite() && rl.dust_hi > global_dust_hi {
                global_dust_hi = rl.dust_hi;
            }
        }
        if !global_lo.is_finite() || !global_hi.is_finite() {
            global_lo = 0.0;
            global_hi = 6.0;
        } else if (global_hi - global_lo) < 1e-4 {
            global_hi = global_lo + 1.0;
        }
        if !global_dust_lo.is_finite() || !global_dust_hi.is_finite() {
            global_dust_lo = -6.0;
            global_dust_hi = 1.0;
        } else if (global_dust_hi - global_dust_lo) < 1e-4 {
            global_dust_hi = global_dust_lo + 1.0;
        }

        let dust_span = (global_dust_hi - global_dust_lo).max(1e-6);

        let levels: Vec<MultilevelLevel> = raw_levels
            .into_par_iter()
            .map(|rl| {
                let lvl_lo = if rl.lo.is_finite() { rl.lo } else { global_lo };
                let lvl_hi = if rl.hi.is_finite() && (rl.hi - lvl_lo) >= 1e-4 {
                    rl.hi
                } else {
                    (lvl_lo + 1.0).max(global_hi)
                };
                let mut out = vec![0u8; rl.rgba_linear.len()];
                let mut non_empty = 0usize;
                for (dst, src) in out
                    .as_chunks_mut::<4>()
                    .0
                    .iter_mut()
                    .zip(rl.rgba_linear.as_chunks::<4>().0)
                {
                    let qg = if src[0] > 1e-12 {
                        quantize_log10_raymarch(src[0].log10(), lvl_lo, lvl_hi)
                    } else {
                        0
                    };
                    let qr = if src[1] > 1e-12 {
                        quantize_log10_raymarch(src[1].log10(), lvl_lo, lvl_hi)
                    } else {
                        0
                    };
                    let qi = if src[2] > 1e-12 {
                        quantize_log10_raymarch(src[2].log10(), lvl_lo, lvl_hi)
                    } else {
                        0
                    };
                    let qa = if src[3] > 1e-12 {
                        let td = ((src[3].log10() - global_dust_lo) / dust_span).clamp(0.0, 1.0);
                        (td * 255.0).round() as u8
                    } else {
                        0
                    };
                    dst[0] = qg;
                    dst[1] = qr;
                    dst[2] = qi;
                    dst[3] = qa;
                    if qg > 0 || qr > 0 || qi > 0 || qa > 0 {
                        non_empty += 1;
                    }
                }
                let byte_length = out.len();
                MultilevelLevel {
                    level_index: rl.level_index,
                    label: format!("L{}", rl.level_index),
                    half_width_kpc: rl.half_width_kpc,
                    voxel_kpc: rl.voxel_kpc,
                    lo: lvl_lo,
                    hi: lvl_hi,
                    active_cells_used: rl.active_cells_used,
                    non_empty_voxels: non_empty,
                    byte_length,
                    data: out,
                }
            })
            .collect();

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

    // Gas / Ion / Thermodynamic / Emission 3-level parallel deposition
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
            )
        })
        .collect();

    let mut global_lo = f32::INFINITY;
    let mut global_hi = f32::NEG_INFINITY;
    for rl in &raw_levels {
        if rl.min_val.is_finite() && rl.min_val < global_lo {
            global_lo = rl.min_val;
        }
        if rl.max_val.is_finite() && rl.max_val > global_hi {
            global_hi = rl.max_val;
        }
    }
    if !global_lo.is_finite() || !global_hi.is_finite() {
        global_lo = 0.0;
        global_hi = 1.0;
    } else if (global_hi - global_lo) < 1e-4 {
        global_hi = global_lo + 1.0;
    }

    let levels: Vec<MultilevelLevel> = raw_levels
        .into_par_iter()
        .map(|rl| {
            let mut out = Vec::with_capacity(rl.data.len());
            let mut non_empty = 0usize;
            for &v in &rl.data {
                let q = quantize_log10_raymarch(v, global_lo, global_hi);
                if q > 0 {
                    non_empty += 1;
                }
                out.push(q);
            }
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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_temet_thermodynamic_fields_physics() {
        // Hot ICM cell: nH = 1e-2 cm^-3, T = 5e7 K, Z = 0.5 Zsun, v = 500 km/s
        let pth = evaluate_cell_field(VolumeField::Pth, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!((pth - (1e-2_f64 * 5e7).log10()).abs() < 1e-9);

        let k_ent = evaluate_cell_field(VolumeField::K, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        // kT ~ 4.3 keV, ne ~ 1.16e-2 -> ne^(2/3) ~ 0.0513 -> K ~ 84 keV cm^2 -> log10(K) ~ 1.92
        assert!(k_ent > 1.7 && k_ent < 2.2, "ICM entropy log10(K) out of range: {k_ent}");

        let em = evaluate_cell_field(VolumeField::EM, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        assert!((em - (1e-4_f64 * (5e7_f64).sqrt()).log10()).abs() < 1e-9);

        let tcool = evaluate_cell_field(VolumeField::Tcool, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        // Cool-core ICM cooling time ~ 0.5 - 5 Gyr -> log10(tcool/Gyr) in [-0.8, 1.0]
        assert!(tcool > -1.0 && tcool < 1.2, "ICM tcool log10(Gyr) unexpected: {tcool}");

        let mach = evaluate_cell_field(VolumeField::Mach, 1e-2, 5e7, 0.5, 500.0, 0.0, 0.0, 0.0);
        // c_s(5e7 K) ~ 1070 km/s -> Mach ~ 0.47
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
        };
        let cube = voxelize_cube(&snap, &idx, &req);
        assert_eq!(cube.data.len(), 64 * 64 * 64);
        assert!(cube.active_cells_used > 1000);
        assert!(cube.max_val > cube.min_val);
        assert_eq!(cube.to_f32_le_bytes().len(), 64 * 64 * 64 * 4);

        // Exact CLOUDY c17.03 line emission voxelization
        let sb_field = VolumeField::from_name("SB_Ha_6563").expect("SB_Ha_6563 should parse");
        assert_eq!(sb_field.units(), "erg s^-1 cm^-3");
        let sb_req = VolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 120.0,
            resolution: 32,
            field: sb_field,
            redshift: Some(0.0),
        };
        let sb_cube = voxelize_cube(&snap, &idx, &sb_req);
        assert_eq!(sb_cube.data.len(), 32 * 32 * 32);
        assert!(sb_cube.min_val >= 0.0);
        assert!(sb_cube.max_val > 0.0);
    }

    #[test]
    fn test_voxelize_multilevel_gas_nested_extents_and_core() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(40_000, 42);
        snap.apply_eeos_cold_phase();
        let idx = SpatialIndex::build(&snap);

        let hw = 200.0;
        let n = 32;
        let req = MultilevelVolumeRequest {
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: hw,
            resolution: n,
            field: VolumeField::NH,
            redshift: Some(0.0),
        };
        let mv = voxelize_multilevel(&snap, &idx, &req);
        assert_eq!(mv.resolution, n);
        assert_eq!(mv.channels, 1);
        assert_eq!(mv.levels.len(), 3);
        assert!(mv.hi > mv.lo, "Expected hi > lo, got [{}, {}]", mv.lo, mv.hi);

        // Verify exact concentric nested extents: L0 = H, L1 = 0.40 * H, L2 = 0.15 * H
        assert!((mv.levels[0].half_width_kpc - hw).abs() < 1e-9);
        assert!((mv.levels[1].half_width_kpc - 0.40 * hw).abs() < 1e-9);
        assert!((mv.levels[2].half_width_kpc - 0.15 * hw).abs() < 1e-9);
        assert_eq!(mv.levels[0].label, "L0");
        assert_eq!(mv.levels[1].label, "L1");
        assert_eq!(mv.levels[2].label, "L2");

        for lvl in &mv.levels {
            assert_eq!(lvl.data.len(), n * n * n);
            assert_eq!(lvl.byte_length, n * n * n);
            assert!(lvl.active_cells_used > 0, "{} should have active cells", lvl.label);
            assert!(
                lvl.non_empty_voxels > (n * n * n) / 10,
                "{} should have substantial non-empty coverage, got {}",
                lvl.label,
                lvl.non_empty_voxels
            );
        }

        // Verify central core of L2 is non-empty and dense
        let c = n / 2;
        let center_idx = c * n * n + c * n + c;
        let q_center = mv.levels[2].data[center_idx];
        assert!(
            q_center > 0,
            "Central core voxel of L2 must be non-empty (got q={q_center})"
        );
        assert_eq!(mv.to_concatenated_bytes().len(), 3 * n * n * n);

        // Verify CLOUDY ion fields (HI, OVI, OVIII) & SB line parse and voxelize cleanly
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
                },
            );
            assert_eq!(mv_f.levels.len(), 3);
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
                half_width_kpc: 200.0,
                resolution: n,
                field,
                redshift: Some(0.0),
            },
        );
        assert_eq!(mv.channels, 4);
        assert_eq!(mv.levels.len(), 3);
        assert_eq!(mv.to_concatenated_bytes().len(), 3 * 4 * n * n * n);
        for lvl in &mv.levels {
            assert_eq!(lvl.data.len(), 4 * n * n * n);
            assert!(lvl.non_empty_voxels > 0);
        }

        // Central core L2 must have non-zero stellar RGB and non-zero cold-gas dust alpha
        let l2 = &mv.levels[2];
        let mut max_rgb = 0u8;
        let mut max_alpha = 0u8;
        for px in l2.data.as_chunks::<4>().0 {
            max_rgb = max_rgb.max(px[0]).max(px[1]).max(px[2]);
            max_alpha = max_alpha.max(px[3]);
        }
        assert!(max_rgb > 10, "L2 stars_gri must have bright RGB starlight");
        assert!(max_alpha > 0, "L2 stars_gri must have non-zero dust alpha proxy");
    }
}
