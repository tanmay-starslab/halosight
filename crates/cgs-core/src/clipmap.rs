//! Camera-Locked Adaptive Zoom Clipmap Engine (Wave 18 — "Cosmic Nanite").
//!
//! Solves the static-origin blind spot of concentric origin-pinned clipmaps:
//! given an arbitrary camera focus `center_kpc` and zoom radius `half_size_kpc`,
//! selects only the gas cells overlapping `[center - half_size, center + half_size]`
//! and voxelizes a crisp camera-locked $N^3$ brick (`N = 64..128` fast interactive,
//! `256` high-res) via lock-free z-slab-bucketed `rayon` parallel Monaghan M4 cubic-spline
//! splatting with hysteresis so zooming $100\times$ deeper stays razor-sharp at constant VRAM.

use crate::emissivity::emissivity_cgs;
use crate::ionization::{ion_number_density, IonId};
use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use crate::volume::{
    cooling_lambda_cgs, quantize_linear_velocity, quantize_log10_raymarch, VolumeField,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const K_B_KEV: f64 = 8.617333262e-8;
const K_B_ERG: f64 = 1.380649e-16;
const PROTON_MASS_G: f64 = 1.67262192369e-24;
const GYR_TO_S: f64 = 3.15576e16;
const MSUN_G: f64 = 1.98847e33;
const KPC_CM: f64 = 3.08567758e21;
const HYDROGEN_MASS_FRAC: f64 = 0.76;

const GAS_H_MIN_VOX: f32 = 2.0;
const K_MAX_VOX: f32 = 16.0;
const M4_3D_NORM: f64 = 8.0 / std::f64::consts::PI;

/// Hysteresis thresholds controlling when a camera-locked clipmap brick re-voxelizes.
///
/// Defaults match the Cosmic Nanite blueprint (Wave 18 §5.2):
/// rebuild only when camera focus drifts by `> 30%` of the current brick half-size
/// or the zoom scale changes by a factor `> 1.8x`.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct ClipmapHysteresis {
    /// Pan drift threshold as a fraction of the current `half_size_kpc` (default `0.30`).
    pub pan_threshold_frac: f64,
    /// Zoom factor ratio threshold (`max(new/cur, cur/new) > zoom_ratio_threshold`, default `1.8`).
    pub zoom_ratio_threshold: f64,
}

impl Default for ClipmapHysteresis {
    fn default() -> Self {
        Self {
            pan_threshold_frac: 0.30,
            zoom_ratio_threshold: 1.80,
        }
    }
}

impl ClipmapHysteresis {
    /// Returns `true` if moving from `(cur_center, cur_half_size)` to `(new_center, new_half_size)`
    /// exceeds either the pan-drift or zoom-ratio hysteresis bound.
    #[inline]
    pub fn needs_rebuild(
        &self,
        cur_center: [f64; 3],
        cur_half_size: f64,
        new_center: [f64; 3],
        new_half_size: f64,
    ) -> bool {
        let cur_h = cur_half_size.max(1e-9);
        let new_h = new_half_size.max(1e-9);
        let dx = new_center[0] - cur_center[0];
        let dy = new_center[1] - cur_center[1];
        let dz = new_center[2] - cur_center[2];
        let drift = (dx * dx + dy * dy + dz * dz).sqrt();
        if drift > self.pan_threshold_frac * cur_h {
            return true;
        }
        let ratio = (new_h / cur_h).max(cur_h / new_h);
        ratio > self.zoom_ratio_threshold
    }
}

/// Camera-locked adaptive $N^3$ voxel brick centered on the active camera focus.
///
/// Memory footprint is strictly constant (`N^3` `u8` VRAM bytes, `4 * N^3` `f32` host bytes)
/// regardless of zoom depth — zooming $100\times$ deeper yields $100\times$ finer spatial
/// voxel resolution `voxel_size_kpc` at identical GPU memory cost.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdaptiveClipmapBrick {
    /// Brick center in world coordinates [kpc].
    pub center_kpc: [f64; 3],
    /// Brick half-extent [kpc] (`[center - half_size, center + half_size]`).
    pub half_size_kpc: f64,
    /// Voxel grid dimension `N` per axis (`16..=256`, typically `64`, `128`, or `256`).
    pub resolution: usize,
    /// Physical edge length of a single voxel `(2 * half_size_kpc) / resolution` [kpc].
    pub voxel_size_kpc: f64,
    /// Physical field voxelized into this brick.
    pub field: VolumeField,
    /// Number of simulation gas cells overlapping this brick.
    pub active_cells_used: usize,
    /// Number of non-empty (finite) voxels in the brick.
    pub non_empty_voxels: usize,
    /// Minimum finite voxel value (`log10` for log fields, linear for velocity/Mach).
    pub min_val: f32,
    /// Maximum finite voxel value.
    pub max_val: f32,
    /// Wall-clock voxelization time [ms].
    pub elapsed_ms: f64,
    /// Flat WebGL2 **x-fastest** `[ix + N * (iy + N * iz)]` physical scalar brick (`NaN` where empty).
    #[serde(skip_serializing)]
    pub values: Vec<f32>,
    /// Flat WebGL2 **x-fastest** `raymarch.js` `u8` texture (`0 = empty`, `1..=255` mapped to `[min_val, max_val]`).
    #[serde(skip_serializing)]
    pub quantized_u8: Vec<u8>,
}

impl AdaptiveClipmapBrick {
    /// Build a camera-locked $N^3$ voxel brick around `center_kpc` with half-width `half_size_kpc`.
    ///
    /// Selects only gas cells whose smoothing spheres intersect `[center - half_size, center + half_size]`
    /// and deposits them in parallel across `rayon` workers. Large diffuse halo cells (`rad_vox > 16`)
    /// are deposited on a coarse `nc^3` lattice and trilinearly prolonged so arbitrarily deep zooms
    /// remain 100% volume-filling without holes.
    pub fn build(
        snapshot: &GasSnapshot,
        index: Option<&SpatialIndex>,
        center_kpc: [f64; 3],
        half_size_kpc: f64,
        resolution: usize,
        field: VolumeField,
        redshift: Option<f64>,
    ) -> Self {
        let t0 = Instant::now();
        let n = resolution.clamp(16, 256);
        let n2 = n * n;
        let total_voxels = n * n2;
        let hw = half_size_kpc.max(1e-6);
        let voxel_size_kpc = (2.0 * hw) / (n as f64);
        let inv_dx = 1.0 / voxel_size_kpc;
        let v_vox_kpc3 = voxel_size_kpc * voxel_size_kpc * voxel_size_kpc;
        let z_red = redshift.unwrap_or(snapshot.meta.redshift);

        let min_x = center_kpc[0] - hw;
        let min_y = center_kpc[1] - hw;
        let min_z = center_kpc[2] - hw;

        let is_extensive = field.is_extensive_density();
        let is_vel = field.is_linear_velocity();

        // Candidate cell culling: use SpatialIndex radius query when available, else parallel scan.
        let candidate_ids: Vec<usize> = if let Some(idx) = index {
            let cull_r = (hw * 3.0_f64.sqrt()) as f32
                + (idx.max_hsml_kpc * 2.5).max(hw as f32 * 0.25);
            idx.within_radius(
                [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
                cull_r,
            )
        } else {
            (0..snapshot.len())
                .into_par_iter()
                .filter(|&cid| {
                    let h_kpc = gas_smoothing_length_kpc(
                        snapshot.mass_msun[cid],
                        snapshot.nh_cm3[cid],
                        snapshot.hsml_kpc[cid],
                    );
                    let margin = hw + h_kpc.max(2.0 * voxel_size_kpc);
                    let dx = (snapshot.x_kpc[cid] as f64 - center_kpc[0]).abs();
                    let dy = (snapshot.y_kpc[cid] as f64 - center_kpc[1]).abs();
                    let dz = (snapshot.z_kpc[cid] as f64 - center_kpc[2]).abs();
                    dx <= margin && dy <= margin && dz <= margin
                })
                .collect()
        };

        let n_max = (n - 1) as isize;
        let nc = (n / 4).max(16);
        let nc_max = (nc - 1) as isize;
        let coarse_scale = nc as f64 / n as f64;
        let coarse_v_vox_kpc3 = v_vox_kpc3 / (coarse_scale * coarse_scale * coarse_scale);

        let classified: Vec<(bool, ActiveBrickCell)> = candidate_ids
            .par_iter()
            .filter_map(|&cid| {
                let gx = ((snapshot.x_kpc[cid] as f64 - min_x) * inv_dx) as f32;
                let gy = ((snapshot.y_kpc[cid] as f64 - min_y) * inv_dx) as f32;
                let gz = ((snapshot.z_kpc[cid] as f64 - min_z) * inv_dx) as f32;

                let h_kpc = gas_smoothing_length_kpc(
                    snapshot.mass_msun[cid],
                    snapshot.nh_cm3[cid],
                    snapshot.hsml_kpc[cid],
                );
                let raw_rad_vox = ((h_kpc * inv_dx) as f32).max(GAS_H_MIN_VOX);

                if gx + raw_rad_vox < 0.0
                    || gx - raw_rad_vox >= n as f32
                    || gy + raw_rad_vox < 0.0
                    || gy - raw_rad_vox >= n as f32
                    || gz + raw_rad_vox < 0.0
                    || gz - raw_rad_vox >= n as f32
                {
                    return None;
                }

                let val_lin = evaluate_cell_linear(
                    field,
                    snapshot.nh_cm3[cid] as f64,
                    snapshot.temp_k[cid] as f64,
                    snapshot.metallicity_zsun[cid] as f64,
                    snapshot.vx_kms[cid] as f64,
                    snapshot.vy_kms[cid] as f64,
                    snapshot.vz_kms[cid] as f64,
                    snapshot.x_hi[cid] as f64,
                    z_red,
                );
                if !val_lin.is_finite() || (is_extensive && val_lin <= 0.0) {
                    return None;
                }

                let (num, den) = if is_extensive {
                    let vol = cell_volume_kpc3(
                        snapshot.mass_msun[cid],
                        snapshot.nh_cm3[cid],
                        snapshot.hsml_kpc[cid],
                    );
                    (val_lin * vol, 1.0)
                } else {
                    let m = (snapshot.mass_msun[cid] as f64).max(1.0);
                    (m * val_lin, m)
                };

                if raw_rad_vox <= K_MAX_VOX {
                    let r_f64 = raw_rad_vox as f64;
                    let ix0 = ((gx - raw_rad_vox).floor() as isize).clamp(0, n_max) as usize;
                    let ix1 = ((gx + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                    let iy0 = ((gy - raw_rad_vox).floor() as isize).clamp(0, n_max) as usize;
                    let iy1 = ((gy + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                    let iz0 = ((gz - raw_rad_vox).floor() as isize).clamp(0, n_max) as usize;
                    let iz1 = ((gz + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                    if ix0 > ix1 || iy0 > iy1 || iz0 > iz1 {
                        return None;
                    }
                    Some((
                        false,
                        ActiveBrickCell {
                            gx,
                            gy,
                            gz,
                            rad_vox: raw_rad_vox,
                            num,
                            den,
                            weight_scale: M4_3D_NORM / (r_f64 * r_f64 * r_f64),
                            ix0,
                            ix1,
                            iy0,
                            iy1,
                            iz0,
                            iz1,
                        },
                    ))
                } else {
                    let cgx = (gx as f64 * coarse_scale) as f32;
                    let cgy = (gy as f64 * coarse_scale) as f32;
                    let cgz = (gz as f64 * coarse_scale) as f32;
                    let crad = ((raw_rad_vox as f64 * coarse_scale) as f32).max(1.5);
                    if cgx + crad < 0.0
                        || cgx - crad >= nc as f32
                        || cgy + crad < 0.0
                        || cgy - crad >= nc as f32
                        || cgz + crad < 0.0
                        || cgz - crad >= nc as f32
                    {
                        return None;
                    }
                    let r_f64 = crad as f64;
                    let ix0 = ((cgx - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let ix1 = ((cgx + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iy0 = ((cgy - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let iy1 = ((cgy + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iz0 = ((cgz - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let iz1 = ((cgz + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    if ix0 > ix1 || iy0 > iy1 || iz0 > iz1 {
                        return None;
                    }
                    Some((
                        true,
                        ActiveBrickCell {
                            gx: cgx,
                            gy: cgy,
                            gz: cgz,
                            rad_vox: crad,
                            num,
                            den,
                            weight_scale: M4_3D_NORM / (r_f64 * r_f64 * r_f64),
                            ix0,
                            ix1,
                            iy0,
                            iy1,
                            iz0,
                            iz1,
                        },
                    ))
                }
            })
            .collect();

        let mut fine_cells = Vec::with_capacity(classified.len());
        let mut coarse_cells = Vec::new();
        for (is_coarse, c) in classified {
            if is_coarse {
                coarse_cells.push(c);
            } else {
                fine_cells.push(c);
            }
        }
        let active_cells_used = fine_cells.len() + coarse_cells.len();

        // 1. Deposit oversized halo cells onto coarse nc^3 lattice (if any)
        let (coarse_num, coarse_den) = if !coarse_cells.is_empty() {
            let nc2 = nc * nc;
            let mut c_buckets: Vec<Vec<usize>> = vec![Vec::new(); nc];
            for (idx, c) in coarse_cells.iter().enumerate() {
                for bucket in &mut c_buckets[c.iz0..=c.iz1] {
                    bucket.push(idx);
                }
            }
            let mut c_num = vec![0.0_f64; nc * nc2];
            let mut c_den = vec![0.0_f64; nc * nc2];
            c_num
                .par_chunks_mut(nc2)
                .zip(c_den.par_chunks_mut(nc2))
                .enumerate()
                .for_each(|(iz, (num_slab, den_slab))| {
                    let fz = iz as f32 + 0.5;
                    for &a_idx in &c_buckets[iz] {
                        let c = &coarse_cells[a_idx];
                        let dz = fz - c.gz;
                        let dz2 = dz * dz;
                        let r2 = c.rad_vox * c.rad_vox;
                        if dz2 >= r2 {
                            continue;
                        }
                        let inv_r = 1.0 / c.rad_vox;
                        for iy in c.iy0..=c.iy1 {
                            let dy = (iy as f32 + 0.5) - c.gy;
                            let dyz2 = dz2 + dy * dy;
                            if dyz2 >= r2 {
                                continue;
                            }
                            let row_off = iy * nc;
                            for ix in c.ix0..=c.ix1 {
                                let dx = (ix as f32 + 0.5) - c.gx;
                                let dist2 = dyz2 + dx * dx;
                                if dist2 < r2 {
                                    let q = (dist2.sqrt() * inv_r) as f64;
                                    let w = sph_cubic_spline(q) * c.weight_scale;
                                    if w > 0.0 {
                                        let idx = row_off + ix;
                                        num_slab[idx] += c.num * w;
                                        if !is_extensive {
                                            den_slab[idx] += c.den * w;
                                        }
                                    }
                                }
                            }
                        }
                    }
                    if is_extensive {
                        let inv_cv = 1.0 / coarse_v_vox_kpc3;
                        for v in num_slab.iter_mut() {
                            *v *= inv_cv;
                        }
                    }
                });
            (Some(c_num), Some(c_den))
        } else {
            (None, None)
        };

        // 2. Bucket fine cells by iz slice for lock-free x-fastest parallel splatting
        let mut z_buckets: Vec<Vec<usize>> = vec![Vec::new(); n];
        for (idx, c) in fine_cells.iter().enumerate() {
            for bucket in &mut z_buckets[c.iz0..=c.iz1] {
                bucket.push(idx);
            }
        }

        let inv_v_vox = 1.0 / v_vox_kpc3;
        let mut values = vec![f32::NAN; total_voxels];

        values.par_chunks_mut(n2).enumerate().for_each(|(iz, slab)| {
            let mut num_slab = vec![0.0_f64; n2];
            let mut den_slab = if is_extensive {
                Vec::new()
            } else {
                vec![0.0_f64; n2]
            };
            let fz = iz as f32 + 0.5;
            for &a_idx in &z_buckets[iz] {
                let c = &fine_cells[a_idx];
                let dz = fz - c.gz;
                let dz2 = dz * dz;
                let r2 = c.rad_vox * c.rad_vox;
                if dz2 >= r2 {
                    continue;
                }
                let inv_r = 1.0 / c.rad_vox;
                for iy in c.iy0..=c.iy1 {
                    let dy = (iy as f32 + 0.5) - c.gy;
                    let dyz2 = dz2 + dy * dy;
                    if dyz2 >= r2 {
                        continue;
                    }
                    let row_off = iy * n;
                    for ix in c.ix0..=c.ix1 {
                        let dx = (ix as f32 + 0.5) - c.gx;
                        let dist2 = dyz2 + dx * dx;
                        if dist2 < r2 {
                            let q = (dist2.sqrt() * inv_r) as f64;
                            let w = sph_cubic_spline(q) * c.weight_scale;
                            if w > 0.0 {
                                let idx = row_off + ix;
                                num_slab[idx] += c.num * w;
                                if !is_extensive {
                                    den_slab[idx] += c.den * w;
                                }
                            }
                        }
                    }
                }
            }

            let vol_ratio = coarse_scale * coarse_scale * coarse_scale;
            for iy in 0..n {
                let row_off = iy * n;
                for ix in 0..n {
                    let idx = row_off + ix;
                    if is_extensive {
                        let mut val = num_slab[idx] * inv_v_vox;
                        if let Some(ref c_num) = coarse_num {
                            val += sample_coarse_trilinear(
                                c_num,
                                nc,
                                ix as f64 + 0.5,
                                iy as f64 + 0.5,
                                iz as f64 + 0.5,
                                coarse_scale,
                            );
                        }
                        if val > 1e-55 && val.is_finite() {
                            slab[idx] = val.log10() as f32;
                        }
                    } else {
                        let mut n_tot = num_slab[idx];
                        let mut d_tot = den_slab[idx];
                        if let (Some(ref c_num), Some(ref c_den)) = (&coarse_num, &coarse_den) {
                            let cn = sample_coarse_trilinear(
                                c_num,
                                nc,
                                ix as f64 + 0.5,
                                iy as f64 + 0.5,
                                iz as f64 + 0.5,
                                coarse_scale,
                            );
                            let cd = sample_coarse_trilinear(
                                c_den,
                                nc,
                                ix as f64 + 0.5,
                                iy as f64 + 0.5,
                                iz as f64 + 0.5,
                                coarse_scale,
                            );
                            n_tot += cn * vol_ratio;
                            d_tot += cd * vol_ratio;
                        }
                        if d_tot > 0.0 {
                            let mean = n_tot / d_tot;
                            if is_vel {
                                if mean.is_finite() {
                                    slab[idx] = mean as f32;
                                }
                            } else if mean > 1e-55 && mean.is_finite() {
                                slab[idx] = mean.log10() as f32;
                            }
                        }
                    }
                }
            }
        });

        let mut min_val = f32::INFINITY;
        let mut max_val = f32::NEG_INFINITY;
        let mut non_empty_voxels = 0usize;
        for &v in &values {
            if v.is_finite() {
                non_empty_voxels += 1;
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

        let v_cap = max_val.abs().max(min_val.abs()).max(1.0);
        let quantized_u8: Vec<u8> = values
            .par_iter()
            .map(|&v| {
                if is_vel {
                    quantize_linear_velocity(v, v_cap)
                } else {
                    quantize_log10_raymarch(v, min_val, max_val)
                }
            })
            .collect();

        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

        Self {
            center_kpc,
            half_size_kpc: hw,
            resolution: n,
            voxel_size_kpc,
            field,
            active_cells_used,
            non_empty_voxels,
            min_val,
            max_val,
            elapsed_ms,
            values,
            quantized_u8,
        }
    }

    /// Check whether a new camera focus or zoom radius crosses the hysteresis threshold.
    #[inline]
    pub fn needs_rebuild(
        &self,
        new_center_kpc: [f64; 3],
        new_half_size_kpc: f64,
        hysteresis: &ClipmapHysteresis,
    ) -> bool {
        hysteresis.needs_rebuild(
            self.center_kpc,
            self.half_size_kpc,
            new_center_kpc,
            new_half_size_kpc,
        )
    }

    /// Re-voxelize this brick in place **only** if camera pan/zoom exceeds `hysteresis`.
    /// Returns `true` if a rebuild occurred, or `false` if the cached brick was reused.
    pub fn update_if_needed(
        &mut self,
        snapshot: &GasSnapshot,
        index: Option<&SpatialIndex>,
        new_center_kpc: [f64; 3],
        new_half_size_kpc: f64,
        hysteresis: &ClipmapHysteresis,
        redshift: Option<f64>,
    ) -> bool {
        if !self.needs_rebuild(new_center_kpc, new_half_size_kpc, hysteresis) {
            return false;
        }
        *self = Self::build(
            snapshot,
            index,
            new_center_kpc,
            new_half_size_kpc,
            self.resolution,
            self.field,
            redshift,
        );
        true
    }

    /// Read a voxel `(ix, iy, iz)` in WebGL2 x-fastest order.
    #[inline]
    pub fn sample_voxel(&self, ix: usize, iy: usize, iz: usize) -> f32 {
        let n = self.resolution;
        self.values[ix + n * (iy + n * iz)]
    }

    /// GPU 3D texture VRAM footprint in bytes (`N^3` bytes for scalar `R8` texture).
    #[inline]
    pub fn vram_bytes(&self) -> usize {
        self.quantized_u8.len()
    }

    /// Total host memory footprint of this brick's `f32` + `u8` voxel buffers in bytes.
    #[inline]
    pub fn memory_bytes(&self) -> usize {
        self.values.len() * std::mem::size_of::<f32>() + self.quantized_u8.len()
    }
}

/// 3-level camera-locked floating clipmap cascade (`L2`, `L3`, `L4`) per Wave 18 §5.2.
///
/// Half-widths scale dynamically with camera distance `d_cam` and `fov_deg`:
/// `H2 = min(0.25 * H_global, 1.2 * d_cam * tan(fov/2))`, `H3 = 0.25 * H2`, `H4 = 0.0625 * H2`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdaptiveClipmapCascade {
    /// Dynamic camera-locked levels `[L2, L3, L4]` from coarsest to finest.
    pub levels: [AdaptiveClipmapBrick; 3],
    /// Hysteresis policy applied to the outer dynamic anchor (`L2`).
    pub hysteresis: ClipmapHysteresis,
}

impl AdaptiveClipmapCascade {
    /// Compute the target half-widths `[H2, H3, H4]` [kpc] for a given camera distance and FOV.
    #[inline]
    pub fn compute_level_half_sizes(
        global_half_width_kpc: f64,
        cam_dist_kpc: f64,
        fov_deg: f64,
    ) -> [f64; 3] {
        let tan_half = (0.5 * fov_deg.clamp(1.0, 175.0).to_radians()).tan();
        let max_h2 = (0.25 * global_half_width_kpc).max(1e-4);
        let h2 = (1.2 * cam_dist_kpc.max(1e-4) * tan_half).clamp(1e-4, max_h2);
        [h2, 0.25 * h2, 0.0625 * h2]
    }

    /// Build all 3 camera-locked levels (`L2, L3, L4`) centered on `focus_kpc`.
    #[allow(clippy::too_many_arguments)]
    pub fn build(
        snapshot: &GasSnapshot,
        index: Option<&SpatialIndex>,
        focus_kpc: [f64; 3],
        global_half_width_kpc: f64,
        cam_dist_kpc: f64,
        fov_deg: f64,
        resolution: usize,
        field: VolumeField,
        hysteresis: ClipmapHysteresis,
        redshift: Option<f64>,
    ) -> Self {
        let [h2, h3, h4] = Self::compute_level_half_sizes(global_half_width_kpc, cam_dist_kpc, fov_deg);
        let l2 = AdaptiveClipmapBrick::build(snapshot, index, focus_kpc, h2, resolution, field, redshift);
        let l3 = AdaptiveClipmapBrick::build(snapshot, index, focus_kpc, h3, resolution, field, redshift);
        let l4 = AdaptiveClipmapBrick::build(snapshot, index, focus_kpc, h4, resolution, field, redshift);
        Self {
            levels: [l2, l3, l4],
            hysteresis,
        }
    }

    /// Re-voxelize `L2..L4` if the camera focus or zoom scale crosses hysteresis on `L2`.
    #[allow(clippy::too_many_arguments)]
    pub fn update_if_needed(
        &mut self,
        snapshot: &GasSnapshot,
        index: Option<&SpatialIndex>,
        new_focus_kpc: [f64; 3],
        global_half_width_kpc: f64,
        new_cam_dist_kpc: f64,
        fov_deg: f64,
        redshift: Option<f64>,
    ) -> bool {
        let [h2, h3, h4] =
            Self::compute_level_half_sizes(global_half_width_kpc, new_cam_dist_kpc, fov_deg);
        if !self.levels[0].needs_rebuild(new_focus_kpc, h2, &self.hysteresis) {
            return false;
        }
        let res = self.levels[0].resolution;
        let field = self.levels[0].field;
        self.levels = [
            AdaptiveClipmapBrick::build(snapshot, index, new_focus_kpc, h2, res, field, redshift),
            AdaptiveClipmapBrick::build(snapshot, index, new_focus_kpc, h3, res, field, redshift),
            AdaptiveClipmapBrick::build(snapshot, index, new_focus_kpc, h4, res, field, redshift),
        ];
        true
    }

    /// Total GPU VRAM footprint across `L2..L4` in bytes (strictly constant across all zooms).
    #[inline]
    pub fn total_vram_bytes(&self) -> usize {
        self.levels.iter().map(AdaptiveClipmapBrick::vram_bytes).sum()
    }
}

struct ActiveBrickCell {
    gx: f32,
    gy: f32,
    gz: f32,
    rad_vox: f32,
    num: f64,
    den: f64,
    weight_scale: f64,
    ix0: usize,
    ix1: usize,
    iy0: usize,
    iy1: usize,
    iz0: usize,
    iz1: usize,
}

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
    let nh = nh_cm3.max(1e-12);
    let t = temp_k.max(10.0);
    let z = z_zsun.max(1e-6);
    match field {
        VolumeField::NH => nh,
        VolumeField::T => t,
        VolumeField::Z => z,
        VolumeField::Vx => vx_kms,
        VolumeField::Vy => vy_kms,
        VolumeField::Vz => vz_kms,
        VolumeField::Pth => nh * t,
        VolumeField::K => {
            let x_e = if t > 1.2e4 {
                1.16
            } else {
                0.05 + 1.11 * (t / 1.2e4).powi(2)
            };
            let ne = (nh * x_e).max(1e-12);
            ((K_B_KEV * t) / ne.powf(2.0 / 3.0)).max(1e-12)
        }
        VolumeField::EM => (nh * nh * t.sqrt()).max(1e-30),
        VolumeField::Tcool => {
            let n_tot = 2.25 * nh;
            let lambda = cooling_lambda_cgs(t, z);
            ((1.5 * n_tot * K_B_ERG * t) / (nh * nh * lambda) / GYR_TO_S).max(1e-6)
        }
        VolumeField::Mach => {
            let mu = if t > 1.5e4 { 0.60 } else { 1.22 };
            let c_s_kms = ((5.0 / 3.0) * K_B_ERG * t / (mu * PROTON_MASS_G)).sqrt() * 1e-5;
            let v_mag = (vx_kms * vx_kms + vy_kms * vy_kms + vz_kms * vz_kms).sqrt();
            v_mag / c_s_kms.max(0.1)
        }
        VolumeField::Ion(IonId::HI) => {
            if x_hi > 0.0 && x_hi.is_finite() {
                (nh * x_hi.clamp(0.0, 1.0)).max(1e-30)
            } else {
                ion_number_density(IonId::HI, nh, t, z, redshift).max(1e-30)
            }
        }
        VolumeField::Ion(ion) => ion_number_density(ion, nh, t, z, redshift).max(1e-30),
        VolumeField::SbLine(line_idx) => {
            let _ = redshift;
            emissivity_cgs(line_idx, nh.log10(), z.log10(), t.log10()).max(0.0)
        }
        VolumeField::StarsGri => 0.0,
    }
}

#[inline]
fn cell_volume_kpc3(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let rho_cgs = (nh * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
        let vol_cm3 = (m * MSUN_G) / rho_cgs.max(1e-40);
        let vol_kpc3 = vol_cm3 / (KPC_CM * KPC_CM * KPC_CM);
        if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            return vol_kpc3;
        }
    }
    let r = (hsml_kpc as f64 * 0.5).max(1e-4);
    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
}

#[inline]
fn gas_smoothing_length_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    let hsml = hsml_kpc as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let rho_cgs = (nh * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
        let vol_cm3 = (m * MSUN_G) / rho_cgs.max(1e-40);
        let vol_kpc3 = vol_cm3 / (KPC_CM * KPC_CM * KPC_CM);
        let h_gas = 2.0 * ((3.0 * vol_kpc3) / (4.0 * std::f64::consts::PI)).cbrt();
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

#[inline]
fn sample_coarse_trilinear(
    grid: &[f64],
    nc: usize,
    fx: f64,
    fy: f64,
    fz: f64,
    scale: f64,
) -> f64 {
    let nc_f = nc as f64;
    let cx = (fx * scale - 0.5).clamp(0.0, nc_f - 1.0001);
    let cy = (fy * scale - 0.5).clamp(0.0, nc_f - 1.0001);
    let cz = (fz * scale - 0.5).clamp(0.0, nc_f - 1.0001);

    let x0 = cx.floor() as usize;
    let y0 = cy.floor() as usize;
    let z0 = cz.floor() as usize;
    let x1 = (x0 + 1).min(nc - 1);
    let y1 = (y0 + 1).min(nc - 1);
    let z1 = (z0 + 1).min(nc - 1);

    let tx = cx - x0 as f64;
    let ty = cy - y0 as f64;
    let tz = cz - z0 as f64;

    let nc2 = nc * nc;
    let c000 = grid[x0 + nc * y0 + nc2 * z0];
    let c100 = grid[x1 + nc * y0 + nc2 * z0];
    let c010 = grid[x0 + nc * y1 + nc2 * z0];
    let c110 = grid[x1 + nc * y1 + nc2 * z0];
    let c001 = grid[x0 + nc * y0 + nc2 * z1];
    let c101 = grid[x1 + nc * y0 + nc2 * z1];
    let c011 = grid[x0 + nc * y1 + nc2 * z1];
    let c111 = grid[x1 + nc * y1 + nc2 * z1];

    let c00 = c000 + (c100 - c000) * tx;
    let c10 = c010 + (c110 - c010) * tx;
    let c01 = c001 + (c101 - c001) * tx;
    let c11 = c011 + (c111 - c011) * tx;
    let c0 = c00 + (c10 - c00) * ty;
    let c1 = c01 + (c11 - c01) * ty;
    c0 + (c1 - c0) * tz
}
