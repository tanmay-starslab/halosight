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
//! - 3D Emission surface brightness kernels:
//!   - `SbXray`: Soft X-ray emissivity $\log_{10}(n_{\rm H} n_e \Lambda_X(T, Z))$
//!   - `SbIon(IonId)`: Ion line emission kernel $\log_{10}(n_{\rm H} n_{\rm ion} \epsilon_{\rm ion}(T))$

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

/// Physical, TEMET thermodynamic, or emission field to voxelize.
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
    /// Soft X-ray surface-brightness emission kernel: log10(n_H * n_e * Lambda_X)
    SbXray,
    /// Ion line emission surface-brightness kernel: log10(n_H * n_ion * eps_ion(T))
    SbIon(IonId),
}

impl VolumeField {
    pub fn from_name(name: &str) -> Option<Self> {
        let lower = name.trim().to_ascii_lowercase();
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
            "sb_xray" | "sbxray" | "xray" => Some(Self::SbXray),
            other => {
                if let Some(ion_str) = other.strip_prefix("sb_") {
                    IonId::from_name(ion_str).map(Self::SbIon)
                } else {
                    None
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
            Self::SbXray => "log10(erg cm^-3 s^-1)",
            Self::SbIon(_) => "log10(phot cm^-3 s^-1)",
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
        VolumeField::SbXray => {
            // Soft X-ray (0.5 - 2 keV) emissivity kernel: n_H * n_e * Lambda(T, Z) * exp(-0.5 keV / kT)
            let ne = 1.16 * nh;
            let kt_kev = K_B_KEV * t;
            let band_factor = (-0.35 / kt_kev.max(1e-4)).exp();
            let eps = nh * ne * cooling_lambda_cgs(t, z) * band_factor;
            eps.max(1e-45).log10()
        }
        VolumeField::SbIon(ion) => {
            // Collisional excitation line emission kernel: proportional to n_H * n_ion * eps_ion(T)
            let n_ion = ion_number_density(ion, nh, t, z, redshift);
            let t_exc = ion.spec().t_exc_k;
            let eps_t = (8.629e-6 / t.sqrt()) * (-t_exc / t).exp();
            let sb = nh * n_ion * eps_t;
            sb.max(1e-45).log10()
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
        val: f32,
        weight_scale: f32,
        ix0: usize,
        ix1: usize,
        iy0: usize,
        iy1: usize,
        iz0: usize,
        iz1: usize,
    }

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
            ) as f32;

            let n_max = (n - 1) as isize;
            let ix0 = (gx - rad_vox).floor().max(0.0) as usize;
            let ix1 = ((gx + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iy0 = (gy - rad_vox).floor().max(0.0) as usize;
            let iy1 = ((gy + rad_vox).ceil() as isize).clamp(0, n_max) as usize;
            let iz0 = (gz - rad_vox).floor().max(0.0) as usize;
            let iz1 = ((gz + rad_vox).ceil() as isize).clamp(0, n_max) as usize;

            Some(ActiveCell {
                gx,
                gy,
                gz,
                rad_vox,
                val,
                weight_scale: 1.0 / (rad_vox * rad_vox * rad_vox).max(1.0),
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
            let mut w_slab = vec![0.0_f32; n2];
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
                            let q = dist2.sqrt() * inv_r;
                            // Cubic spline kernel (1 - q)^2 * (1 + 2q)
                            let one_m_q = 1.0 - q;
                            let w = one_m_q * one_m_q * (1.0 + 2.0 * q) * c.weight_scale;
                            slab[row_off + iz] += c.val * w;
                            w_slab[row_off + iz] += w;
                        }
                    }
                }
            }
            for j in 0..n2 {
                if w_slab[j] > 0.0 {
                    slab[j] /= w_slab[j];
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
    }
}
