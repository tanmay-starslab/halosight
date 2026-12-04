//! Camera-Locked Adaptive Zoom Clipmap Engine (Wave 18 — "Cosmic Nanite").
//!
//! Solves the static-origin blind spot of concentric origin-pinned clipmaps:
//! given an arbitrary camera focus `center_kpc` and zoom radius `half_size_kpc`,
//! selects only the gas cells overlapping `[center - half_size, center + half_size]`
//! and voxelizes a crisp camera-locked $N^3$ brick (`N = 64..128` fast interactive,
//! `256` high-res) via lock-free z-slab-bucketed `rayon` parallel Monaghan M4 cubic-spline
//! splatting with hysteresis so zooming $100\times$ deeper stays razor-sharp at constant VRAM.

use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use crate::volume::{quantize_linear_velocity, quantize_log10_raymarch, VolumeField};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const PROTON_MASS_G: f64 = 1.67262192369e-24;
const MSUN_G: f64 = 1.98847e33;
const KPC_CM: f64 = 3.08567758e21;
const HYDROGEN_MASS_FRAC: f64 = 0.76;
const PROTON_OVER_XH: f64 = PROTON_MASS_G / HYDROGEN_MASS_FRAC;
const MSUN_OVER_KPC3: f64 = MSUN_G / (KPC_CM * KPC_CM * KPC_CM);
const THREE_OVER_FOUR_PI: f64 = 3.0 / (4.0 * std::f64::consts::PI);

const GAS_H_MIN_VOX: f32 = 2.0;
const K_MAX_VOX: f32 = 16.0;
const M4_3D_NORM: f64 = 8.0 / std::f64::consts::PI;

/// Smallest brick half-width [kpc] `AdaptiveClipmapBrick::build` honours; smaller requests are clamped.
pub const MIN_HALF_SIZE_KPC: f64 = 1e-6;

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
        let drift_thresh = self.pan_threshold_frac * cur_h;
        if drift_thresh < 0.0 || dx * dx + dy * dy + dz * dz > drift_thresh * drift_thresh {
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
        let hw = half_size_kpc.max(MIN_HALF_SIZE_KPC);
        let voxel_size_kpc = (2.0 * hw) / (n as f64);
        let inv_dx = 1.0 / voxel_size_kpc;
        let v_vox_kpc3 = voxel_size_kpc * voxel_size_kpc * voxel_size_kpc;
        let z_red = redshift.unwrap_or(snapshot.meta.redshift);

        let min_x = center_kpc[0] - hw;
        let min_y = center_kpc[1] - hw;
        let min_z = center_kpc[2] - hw;

        let is_extensive = field.is_extensive_density();
        let is_vel = field.is_linear_velocity();

        let n_max = (n - 1) as isize;
        let n_f32 = n as f32;
        let nc = (n / 4).max(16);
        let nc_max = (nc - 1) as isize;
        let nc_f32 = nc as f32;
        let coarse_scale = nc as f64 / n as f64;
        let coarse_v_vox_kpc3 = v_vox_kpc3 / (coarse_scale * coarse_scale * coarse_scale);

        let classify_cell = |fine: &mut Vec<ActiveBrickCell>,
                             coarse: &mut Vec<ActiveBrickCell>,
                             cid: usize| {
            let gx = ((snapshot.x_kpc[cid] as f64 - min_x) * inv_dx) as f32;
            let gy = ((snapshot.y_kpc[cid] as f64 - min_y) * inv_dx) as f32;
            let gz = ((snapshot.z_kpc[cid] as f64 - min_z) * inv_dx) as f32;

            let (vol_opt, h_kpc) = cell_volume_and_hsml_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
            );
            let raw_rad_vox = ((h_kpc * inv_dx) as f32).max(GAS_H_MIN_VOX);

            if !(gx + raw_rad_vox >= 0.0
                && gx - raw_rad_vox < n_f32
                && gy + raw_rad_vox >= 0.0
                && gy - raw_rad_vox < n_f32
                && gz + raw_rad_vox >= 0.0
                && gz - raw_rad_vox < n_f32)
            {
                return;
            }

            // Intensive fields are mass-weighted: a cell without a finite positive mass has no weight.
            let m = snapshot.mass_msun[cid] as f64;
            if !is_extensive && !(m > 0.0 && m.is_finite()) {
                return;
            }
            let val_lin =
                crate::volume::evaluate_cell_linear_snapshot(field, snapshot, cid, z_red);
            if !val_lin.is_finite() || (is_extensive && val_lin <= 0.0) {
                return;
            }

            let (num, den) = if is_extensive {
                let vol = vol_opt.unwrap_or_else(|| {
                    let r = (snapshot.hsml_kpc[cid] as f64 * 0.5).max(1e-4);
                    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
                });
                (val_lin * vol, 1.0)
            } else {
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
                if ix0 <= ix1 && iy0 <= iy1 && iz0 <= iz1 {
                    fine.push(ActiveBrickCell {
                        cid,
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
                    });
                }
            } else {
                let cgx = (gx as f64 * coarse_scale) as f32;
                let cgy = (gy as f64 * coarse_scale) as f32;
                let cgz = (gz as f64 * coarse_scale) as f32;
                let crad = ((raw_rad_vox as f64 * coarse_scale) as f32).max(1.5);
                if cgx + crad >= 0.0
                    && cgx - crad < nc_f32
                    && cgy + crad >= 0.0
                    && cgy - crad < nc_f32
                    && cgz + crad >= 0.0
                    && cgz - crad < nc_f32
                {
                    let r_f64 = crad as f64;
                    let ix0 = ((cgx - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let ix1 = ((cgx + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iy0 = ((cgy - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let iy1 = ((cgy + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iz0 = ((cgz - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let iz1 = ((cgz + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    if ix0 <= ix1 && iy0 <= iy1 && iz0 <= iz1 {
                        coarse.push(ActiveBrickCell {
                            cid,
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
                        });
                    }
                }
            }
        };

        let merge_pair = |(mut f1, mut c1): (Vec<ActiveBrickCell>, Vec<ActiveBrickCell>),
                          (mut f2, mut c2): (Vec<ActiveBrickCell>, Vec<ActiveBrickCell>)| {
            if f1.len() < f2.len() {
                std::mem::swap(&mut f1, &mut f2);
            }
            f1.append(&mut f2);
            if c1.len() < c2.len() {
                std::mem::swap(&mut c1, &mut c2);
            }
            c1.append(&mut c2);
            (f1, c1)
        };

        // Candidate cell culling + classification: use SpatialIndex radius query when available,
        // otherwise fuse culling and classification into a single parallel pass (zero candidate_ids
        // Vec allocation and zero duplicate cbrt() calls).
        let (mut fine_cells, mut coarse_cells): (Vec<ActiveBrickCell>, Vec<ActiveBrickCell>) =
            if let Some(idx) = index {
                // classify_cell accepts a cell whose centre lies in the brick grown by its deposit
                // radius max(h, GAS_H_MIN_VOX voxels) on every axis, i.e. within sqrt(3)(hw + rad)
                // of the centre; one extra voxel absorbs f32 rounding. Over-inclusion is harmless
                // because classify_cell re-tests every candidate. The query centre is rounded to f32,
                // so far from the origin also add that rounding (|c| * f32::EPSILON per axis).
                let max_rad = idx.max_kernel_kpc.max(GAS_H_MIN_VOX as f64 * voxel_size_kpc);
                let c_abs = center_kpc.iter().fold(0.0_f64, |a, c| a.max(c.abs()));
                let cull_r = (3.0_f64.sqrt() * (hw + max_rad + c_abs * f32::EPSILON as f64)
                    * (1.0 + 1e-5)
                    + voxel_size_kpc) as f32;
                let candidate_ids = idx.within_radius(
                    [center_kpc[0] as f32, center_kpc[1] as f32, center_kpc[2] as f32],
                    cull_r,
                );
                candidate_ids
                    .par_iter()
                    .fold(
                        || (Vec::new(), Vec::new()),
                        |(mut fine, mut coarse), &cid| {
                            classify_cell(&mut fine, &mut coarse, cid);
                            (fine, coarse)
                        },
                    )
                    .reduce(|| (Vec::new(), Vec::new()), merge_pair)
            } else {
                (0..snapshot.len())
                    .into_par_iter()
                    .fold(
                        || (Vec::new(), Vec::new()),
                        |(mut fine, mut coarse), cid| {
                            classify_cell(&mut fine, &mut coarse, cid);
                            (fine, coarse)
                        },
                    )
                    .reduce(|| (Vec::new(), Vec::new()), merge_pair)
            };
        // Deposit in cell-index order so the f64 sums, and hence the brick, are bit-identical
        // between the index and full-scan paths and across rayon work splits.
        fine_cells.par_sort_unstable_by_key(|c| c.cid);
        coarse_cells.par_sort_unstable_by_key(|c| c.cid);
        let active_cells_used = fine_cells.len() + coarse_cells.len();

        // 1. Deposit oversized halo cells onto coarse nc^3 lattice (if any)
        let (coarse_num, coarse_den) = if !coarse_cells.is_empty() {
            let nc2 = nc * nc;
            let (c_offsets, c_indices) = build_z_buckets_csr(&coarse_cells, nc);
            let mut c_num = vec![0.0_f64; nc * nc2];
            let mut c_den = vec![0.0_f64; nc * nc2];
            c_num
                .par_chunks_mut(nc2)
                .zip(c_den.par_chunks_mut(nc2))
                .enumerate()
                .for_each(|(iz, (num_slab, den_slab))| {
                    let fz = iz as f32 + 0.5;
                    let bucket = &c_indices[c_offsets[iz]..c_offsets[iz + 1]];
                    if is_extensive {
                        for &a_idx in bucket {
                            let c = &coarse_cells[a_idx as usize];
                            let dz = fz - c.gz;
                            let dz2 = dz * dz;
                            let r2 = c.rad_vox * c.rad_vox;
                            if dz2 >= r2 {
                                continue;
                            }
                            let inv_r = 1.0 / c.rad_vox;
                            let num_w = c.num * c.weight_scale;
                            let ix0_i = c.ix0 as isize;
                            let ix1_i = c.ix1 as isize;
                            for iy in c.iy0..=c.iy1 {
                                let dy = (iy as f32 + 0.5) - c.gy;
                                let dyz2 = dz2 + dy * dy;
                                if dyz2 >= r2 {
                                    continue;
                                }
                                let x_span = (r2 - dyz2).sqrt();
                                let ix_lo = ((c.gx - x_span - 0.5).floor() as isize).max(ix0_i);
                                let ix_hi = ((c.gx + x_span - 0.5).ceil() as isize).min(ix1_i);
                                if ix_lo > ix_hi {
                                    continue;
                                }
                                let row_off = iy * nc;
                                for ix in (ix_lo as usize)..=(ix_hi as usize) {
                                    let dx = (ix as f32 + 0.5) - c.gx;
                                    let dist2 = dyz2 + dx * dx;
                                    if dist2 < r2 {
                                        let q = (dist2.sqrt() * inv_r) as f64;
                                        num_slab[row_off + ix] += num_w * sph_cubic_spline(q);
                                    }
                                }
                            }
                        }
                        let inv_cv = 1.0 / coarse_v_vox_kpc3;
                        for v in num_slab.iter_mut() {
                            *v *= inv_cv;
                        }
                    } else {
                        for &a_idx in bucket {
                            let c = &coarse_cells[a_idx as usize];
                            let dz = fz - c.gz;
                            let dz2 = dz * dz;
                            let r2 = c.rad_vox * c.rad_vox;
                            if dz2 >= r2 {
                                continue;
                            }
                            let inv_r = 1.0 / c.rad_vox;
                            let num_w = c.num * c.weight_scale;
                            let den_w = c.den * c.weight_scale;
                            let ix0_i = c.ix0 as isize;
                            let ix1_i = c.ix1 as isize;
                            for iy in c.iy0..=c.iy1 {
                                let dy = (iy as f32 + 0.5) - c.gy;
                                let dyz2 = dz2 + dy * dy;
                                if dyz2 >= r2 {
                                    continue;
                                }
                                let x_span = (r2 - dyz2).sqrt();
                                let ix_lo = ((c.gx - x_span - 0.5).floor() as isize).max(ix0_i);
                                let ix_hi = ((c.gx + x_span - 0.5).ceil() as isize).min(ix1_i);
                                if ix_lo > ix_hi {
                                    continue;
                                }
                                let row_off = iy * nc;
                                for ix in (ix_lo as usize)..=(ix_hi as usize) {
                                    let dx = (ix as f32 + 0.5) - c.gx;
                                    let dist2 = dyz2 + dx * dx;
                                    if dist2 < r2 {
                                        let q = (dist2.sqrt() * inv_r) as f64;
                                        let sp = sph_cubic_spline(q);
                                        let idx = row_off + ix;
                                        num_slab[idx] += num_w * sp;
                                        den_slab[idx] += den_w * sp;
                                    }
                                }
                            }
                        }
                    }
                });
            (Some(c_num), Some(c_den))
        } else {
            (None, None)
        };

        // 2. Bucket fine cells by iz slice into a flat pre-sized CSR u32 buffer
        let (z_offsets, z_indices) = build_z_buckets_csr(&fine_cells, n);

        let inv_v_vox = 1.0 / v_vox_kpc3;
        let vol_ratio = coarse_scale * coarse_scale * coarse_scale;
        let mut values = vec![f32::NAN; total_voxels];

        // Precompute 1D coarse-axis trilinear index/weight LUT once for all x/y/z prolongation axes.
        let coarse_axis_lut: Vec<(usize, usize, f64)> = if coarse_num.is_some() {
            let max_c = (nc as f64) - 1.0001;
            let nc_last = nc - 1;
            (0..n)
                .map(|i| {
                    let c = ((i as f64 + 0.5) * coarse_scale - 0.5).clamp(0.0, max_c);
                    let i0 = c.floor() as usize;
                    let i1 = (i0 + 1).min(nc_last);
                    (i0, i1, c - i0 as f64)
                })
                .collect()
        } else {
            Vec::new()
        };
        let nc2 = nc * nc;

        // Reuse one contiguous scratch slab buffer per Rayon worker thread instead of
        // allocating 512 KB–1 MB per z-slice, hoist all invariant branches out of
        // the inner splat and writeout loops, and fuse (min_val, max_val, non_empty_voxels)
        // reduction into the same parallel z-slice pass.
        let (mut min_val, mut max_val, non_empty_voxels) = values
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
                    let fz = iz as f32 + 0.5;
                    let bucket = &z_indices[z_offsets[iz]..z_offsets[iz + 1]];

                    let mut slab_min = f32::INFINITY;
                    let mut slab_max = f32::NEG_INFINITY;
                    let mut slab_non_empty = 0usize;

                    if is_extensive {
                        for &a_idx in bucket {
                            let c = &fine_cells[a_idx as usize];
                            let dz = fz - c.gz;
                            let dz2 = dz * dz;
                            let r2 = c.rad_vox * c.rad_vox;
                            if dz2 >= r2 {
                                continue;
                            }
                            let inv_r = 1.0 / c.rad_vox;
                            let num_w = c.num * c.weight_scale;
                            let ix0_i = c.ix0 as isize;
                            let ix1_i = c.ix1 as isize;
                            for iy in c.iy0..=c.iy1 {
                                let dy = (iy as f32 + 0.5) - c.gy;
                                let dyz2 = dz2 + dy * dy;
                                if dyz2 >= r2 {
                                    continue;
                                }
                                let x_span = (r2 - dyz2).sqrt();
                                let ix_lo = ((c.gx - x_span - 0.5).floor() as isize).max(ix0_i);
                                let ix_hi = ((c.gx + x_span - 0.5).ceil() as isize).min(ix1_i);
                                if ix_lo > ix_hi {
                                    continue;
                                }
                                let row_off = iy * n;
                                for ix in (ix_lo as usize)..=(ix_hi as usize) {
                                    let dx = (ix as f32 + 0.5) - c.gx;
                                    let dist2 = dyz2 + dx * dx;
                                    if dist2 < r2 {
                                        let q = (dist2.sqrt() * inv_r) as f64;
                                        num_slab[row_off + ix] += num_w * sph_cubic_spline(q);
                                    }
                                }
                            }
                        }

                        if let Some(ref c_num) = coarse_num {
                            let (z0, z1, tz) = coarse_axis_lut[iz];
                            let z0_off = nc2 * z0;
                            let z1_off = nc2 * z1;
                            for iy in 0..n {
                                let row_off = iy * n;
                                let (y0, y1, ty) = coarse_axis_lut[iy];
                                let off00 = nc * y0 + z0_off;
                                let off10 = nc * y1 + z0_off;
                                let off01 = nc * y0 + z1_off;
                                let off11 = nc * y1 + z1_off;
                                for (ix, &(x0, x1, tx)) in coarse_axis_lut.iter().enumerate() {
                                    let idx = row_off + ix;
                                    let cn = sample_trilinear_hoisted(
                                        c_num, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                                    );
                                    let val = num_slab[idx] * inv_v_vox + cn;
                                    if val > 1e-55 && val.is_finite() {
                                        let out_v = val.log10() as f32;
                                        slab[idx] = out_v;
                                        if out_v.is_finite() {
                                            slab_non_empty += 1;
                                            slab_min = slab_min.min(out_v);
                                            slab_max = slab_max.max(out_v);
                                        }
                                    }
                                }
                            }
                        } else {
                            for (dst, &ns) in slab.iter_mut().zip(num_slab.iter()) {
                                let val = ns * inv_v_vox;
                                if val > 1e-55 && val.is_finite() {
                                    let out_v = val.log10() as f32;
                                    *dst = out_v;
                                    if out_v.is_finite() {
                                        slab_non_empty += 1;
                                        slab_min = slab_min.min(out_v);
                                        slab_max = slab_max.max(out_v);
                                    }
                                }
                            }
                        }
                    } else {
                        den_slab.fill(0.0);
                        for &a_idx in bucket {
                            let c = &fine_cells[a_idx as usize];
                            let dz = fz - c.gz;
                            let dz2 = dz * dz;
                            let r2 = c.rad_vox * c.rad_vox;
                            if dz2 >= r2 {
                                continue;
                            }
                            let inv_r = 1.0 / c.rad_vox;
                            let num_w = c.num * c.weight_scale;
                            let den_w = c.den * c.weight_scale;
                            let ix0_i = c.ix0 as isize;
                            let ix1_i = c.ix1 as isize;
                            for iy in c.iy0..=c.iy1 {
                                let dy = (iy as f32 + 0.5) - c.gy;
                                let dyz2 = dz2 + dy * dy;
                                if dyz2 >= r2 {
                                    continue;
                                }
                                let x_span = (r2 - dyz2).sqrt();
                                let ix_lo = ((c.gx - x_span - 0.5).floor() as isize).max(ix0_i);
                                let ix_hi = ((c.gx + x_span - 0.5).ceil() as isize).min(ix1_i);
                                if ix_lo > ix_hi {
                                    continue;
                                }
                                let row_off = iy * n;
                                for ix in (ix_lo as usize)..=(ix_hi as usize) {
                                    let dx = (ix as f32 + 0.5) - c.gx;
                                    let dist2 = dyz2 + dx * dx;
                                    if dist2 < r2 {
                                        let q = (dist2.sqrt() * inv_r) as f64;
                                        let sp = sph_cubic_spline(q);
                                        let idx = row_off + ix;
                                        num_slab[idx] += num_w * sp;
                                        den_slab[idx] += den_w * sp;
                                    }
                                }
                            }
                        }

                        if let (Some(ref c_num), Some(ref c_den)) = (&coarse_num, &coarse_den) {
                            let (z0, z1, tz) = coarse_axis_lut[iz];
                            let z0_off = nc2 * z0;
                            let z1_off = nc2 * z1;
                            if is_vel {
                                for iy in 0..n {
                                    let row_off = iy * n;
                                    let (y0, y1, ty) = coarse_axis_lut[iy];
                                    let off00 = nc * y0 + z0_off;
                                    let off10 = nc * y1 + z0_off;
                                    let off01 = nc * y0 + z1_off;
                                    let off11 = nc * y1 + z1_off;
                                    for (ix, &(x0, x1, tx)) in coarse_axis_lut.iter().enumerate() {
                                        let idx = row_off + ix;
                                        let cn = sample_trilinear_hoisted(
                                            c_num, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                                        );
                                        let cd = sample_trilinear_hoisted(
                                            c_den, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                                        );
                                        let d_tot = den_slab[idx] + cd * vol_ratio;
                                        if d_tot > 0.0 {
                                            let mean = (num_slab[idx] + cn * vol_ratio) / d_tot;
                                            if mean.is_finite() {
                                                let out_v = mean as f32;
                                                slab[idx] = out_v;
                                                if out_v.is_finite() {
                                                    slab_non_empty += 1;
                                                    slab_min = slab_min.min(out_v);
                                                    slab_max = slab_max.max(out_v);
                                                }
                                            }
                                        }
                                    }
                                }
                            } else {
                                for iy in 0..n {
                                    let row_off = iy * n;
                                    let (y0, y1, ty) = coarse_axis_lut[iy];
                                    let off00 = nc * y0 + z0_off;
                                    let off10 = nc * y1 + z0_off;
                                    let off01 = nc * y0 + z1_off;
                                    let off11 = nc * y1 + z1_off;
                                    for (ix, &(x0, x1, tx)) in coarse_axis_lut.iter().enumerate() {
                                        let idx = row_off + ix;
                                        let cn = sample_trilinear_hoisted(
                                            c_num, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                                        );
                                        let cd = sample_trilinear_hoisted(
                                            c_den, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                                        );
                                        let d_tot = den_slab[idx] + cd * vol_ratio;
                                        if d_tot > 0.0 {
                                            let mean = (num_slab[idx] + cn * vol_ratio) / d_tot;
                                            if mean > 1e-55 && mean.is_finite() {
                                                let out_v = mean.log10() as f32;
                                                slab[idx] = out_v;
                                                if out_v.is_finite() {
                                                    slab_non_empty += 1;
                                                    slab_min = slab_min.min(out_v);
                                                    slab_max = slab_max.max(out_v);
                                                }
                                            }
                                        }
                                    }
                                }
                            }
                        } else if is_vel {
                            for ((dst, &ns), &ds) in
                                slab.iter_mut().zip(num_slab.iter()).zip(den_slab.iter())
                            {
                                if ds > 0.0 {
                                    let mean = ns / ds;
                                    if mean.is_finite() {
                                        let out_v = mean as f32;
                                        *dst = out_v;
                                        if out_v.is_finite() {
                                            slab_non_empty += 1;
                                            slab_min = slab_min.min(out_v);
                                            slab_max = slab_max.max(out_v);
                                        }
                                    }
                                }
                            }
                        } else {
                            for ((dst, &ns), &ds) in
                                slab.iter_mut().zip(num_slab.iter()).zip(den_slab.iter())
                            {
                                if ds > 0.0 {
                                    let mean = ns / ds;
                                    if mean > 1e-55 && mean.is_finite() {
                                        let out_v = mean.log10() as f32;
                                        *dst = out_v;
                                        if out_v.is_finite() {
                                            slab_non_empty += 1;
                                            slab_min = slab_min.min(out_v);
                                            slab_max = slab_max.max(out_v);
                                        }
                                    }
                                }
                            }
                        }
                    }
                    (slab_min, slab_max, slab_non_empty)
                },
            )
            .reduce(
                || (f32::INFINITY, f32::NEG_INFINITY, 0usize),
                |(mn1, mx1, c1), (mn2, mx2, c2)| (mn1.min(mn2), mx1.max(mx2), c1 + c2),
            );
        if !min_val.is_finite() {
            min_val = 0.0;
            max_val = 1.0;
        }

        let v_cap = max_val.abs().max(min_val.abs()).max(1.0);
        let quantized_u8: Vec<u8> = if is_vel {
            values
                .par_iter()
                .map(|&v| quantize_linear_velocity(v, v_cap))
                .collect()
        } else {
            values
                .par_iter()
                .map(|&v| quantize_log10_raymarch(v, min_val, max_val))
                .collect()
        };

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
    /// Hysteresis policy applied to each level against its own half-size.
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

    /// Re-voxelize each of `L2..L4` whose own hysteresis bound is crossed. A pan that is small
    /// against `H2` can still exceed `0.3 H4`, so gating every level on `L2` leaves `L4` stale.
    /// Returns `true` if any level was rebuilt.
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
        let halves =
            Self::compute_level_half_sizes(global_half_width_kpc, new_cam_dist_kpc, fov_deg);
        let hysteresis = self.hysteresis;
        let mut any = false;
        for (level, h) in self.levels.iter_mut().zip(halves) {
            any |= level.update_if_needed(snapshot, index, new_focus_kpc, h, &hysteresis, redshift);
        }
        any
    }

    /// Total GPU VRAM footprint across `L2..L4` in bytes (strictly constant across all zooms).
    #[inline]
    pub fn total_vram_bytes(&self) -> usize {
        self.levels.iter().map(AdaptiveClipmapBrick::vram_bytes).sum()
    }
}

struct ActiveBrickCell {
    cid: usize,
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

/// Build a flat pre-sized CSR/prefix-sum `u32` z-bucket index `(offsets, indices)` for `cells`
/// spanning `0..num_slices`, avoiding per-bucket Vec reallocations and halving bucket RAM vs `usize`.
fn build_z_buckets_csr(cells: &[ActiveBrickCell], num_slices: usize) -> (Vec<usize>, Vec<u32>) {
    let counts = if cells.len() >= 16_384 {
        cells
            .par_chunks(8_192)
            .map(|chunk| {
                let mut local = vec![0usize; num_slices];
                for c in chunk {
                    for slot in &mut local[c.iz0..=c.iz1] {
                        *slot += 1;
                    }
                }
                local
            })
            .reduce(
                || vec![0usize; num_slices],
                |mut a, b| {
                    for (dst, src) in a.iter_mut().zip(b.iter()) {
                        *dst += *src;
                    }
                    a
                },
            )
    } else {
        let mut local = vec![0usize; num_slices];
        for c in cells {
            for slot in &mut local[c.iz0..=c.iz1] {
                *slot += 1;
            }
        }
        local
    };

    let mut offsets = Vec::with_capacity(num_slices + 1);
    let mut total = 0usize;
    offsets.push(0);
    for &cnt in &counts {
        total += cnt;
        offsets.push(total);
    }

    let mut indices = vec![0u32; total];
    let mut cursor = offsets[..num_slices].to_vec();
    for (idx, c) in cells.iter().enumerate() {
        let idx_u32 = idx as u32;
        for pos in &mut cursor[c.iz0..=c.iz1] {
            indices[*pos] = idx_u32;
            *pos += 1;
        }
    }
    (offsets, indices)
}

#[inline]
fn cell_volume_and_hsml_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> (Option<f64>, f64) {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    let hsml = hsml_kpc as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let rho_cgs = (nh * PROTON_OVER_XH).max(1e-40);
        let vol_kpc3 = (m * MSUN_OVER_KPC3) / rho_cgs;
        let vol_opt = if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            Some(vol_kpc3)
        } else {
            None
        };
        let h_gas = gas_kernel_kpc(vol_kpc3);
        if h_gas.is_finite() && h_gas > 0.0 {
            let h = if hsml.is_finite() && hsml > 0.0 {
                h_gas.max(hsml)
            } else {
                h_gas
            };
            return (vol_opt, h);
        }
        return (vol_opt, if hsml.is_finite() && hsml > 0.0 { hsml } else { 0.0 });
    }
    (None, if hsml.is_finite() && hsml > 0.0 { hsml } else { 0.0 })
}

/// Cell volume `m / rho` [kpc^3], evaluated exactly as in `cell_volume_and_hsml_kpc` (same
/// validity checks, density floor and operation order), or `0` for a cell without a gas kernel.
/// Rounding is monotone, so `gas_kernel_kpc` of the maximum bounds every cell's `h_gas` exactly.
#[inline]
pub(crate) fn cell_gas_volume_kpc3(mass_msun: f32, nh_cm3: f32) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() {
        let vol_kpc3 = (m * MSUN_OVER_KPC3) / (nh * PROTON_OVER_XH).max(1e-40);
        if vol_kpc3.is_finite() {
            return vol_kpc3;
        }
    }
    0.0
}

/// Gas kernel radius `2 r_eq` [kpc] of a cell with volume `vol_kpc3`; monotone in its argument.
#[inline]
pub(crate) fn gas_kernel_kpc(vol_kpc3: f64) -> f64 {
    2.0 * (vol_kpc3 * THREE_OVER_FOUR_PI).cbrt()
}

#[cfg(test)]
#[inline]
fn cell_volume_kpc3(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    let (vol_opt, _) = cell_volume_and_hsml_kpc(mass_msun, nh_cm3, hsml_kpc);
    if let Some(v) = vol_opt {
        return v;
    }
    let r = (hsml_kpc as f64 * 0.5).max(1e-4);
    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
}

#[cfg(test)]
#[inline]
fn gas_smoothing_length_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32) -> f64 {
    cell_volume_and_hsml_kpc(mass_msun, nh_cm3, hsml_kpc).1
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
#[allow(clippy::too_many_arguments)]
fn sample_trilinear_hoisted(
    grid: &[f64],
    off00: usize,
    off10: usize,
    off01: usize,
    off11: usize,
    x0: usize,
    x1: usize,
    tx: f64,
    ty: f64,
    tz: f64,
) -> f64 {
    let c000 = grid[x0 + off00];
    let c100 = grid[x1 + off00];
    let c010 = grid[x0 + off10];
    let c110 = grid[x1 + off10];
    let c001 = grid[x0 + off01];
    let c101 = grid[x1 + off01];
    let c011 = grid[x0 + off11];
    let c111 = grid[x1 + off11];

    let c00 = c000 + (c100 - c000) * tx;
    let c10 = c010 + (c110 - c010) * tx;
    let c01 = c001 + (c101 - c001) * tx;
    let c11 = c011 + (c111 - c011) * tx;
    let c0 = c00 + (c10 - c00) * ty;
    let c1 = c01 + (c11 - c01) * ty;
    c0 + (c1 - c0) * tz
}

#[cfg(test)]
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

#[cfg(test)]
mod tests {
    use super::*;

    fn make_mixed_fine_coarse_snapshot() -> GasSnapshot {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(48)).unwrap();
        let n = snap.len();
        for i in 0..n {
            let fi = i as f32;
            snap.x_kpc[i] = (fi * 7.3).sin() * 22.0;
            snap.y_kpc[i] = (fi * 11.1).cos() * 22.0;
            snap.z_kpc[i] = (fi * 5.7).sin() * 22.0;
            snap.vx_kms[i] = (fi * 3.1).sin() * 120.0;
            snap.vy_kms[i] = (fi * 4.7).cos() * 90.0;
            snap.vz_kms[i] = (fi * 2.3).sin() * 150.0;
            snap.nh_cm3[i] = 1e-4 * (1.0 + (i % 7) as f32);
            snap.temp_k[i] = 1e4 * (1.0 + (i % 5) as f32 * 5.0);
            snap.metallicity_zsun[i] = 0.25;
            // Every 8th cell is an oversized halo cell triggering the coarse prolongation path
            snap.hsml_kpc[i] = if i % 8 == 0 {
                60.0
            } else {
                4.5 + (i % 4) as f32 * 1.5
            };
            snap.mass_msun[i] = 1e5 * (1.0 + (i % 3) as f32);
        }
        snap
    }

    #[test]
    fn test_adaptive_clipmap_slab_reuse_and_hoisted_splat_equivalence() {
        let snap = make_mixed_fine_coarse_snapshot();
        let center = [0.0, 0.0, 0.0];
        let half_size = 25.0;
        let res = 16usize;

        // Verify all 3 code paths: extensive (NH), intensive log (T), intensive linear (Vz)
        for field in [VolumeField::NH, VolumeField::T, VolumeField::Vz] {
            let brick =
                AdaptiveClipmapBrick::build(&snap, None, center, half_size, res, field, None);
            assert_eq!(brick.values.len(), res * res * res);
            assert!(
                brick.non_empty_voxels > 0,
                "expected non-empty voxels for {field:?}"
            );

            // Recompute every voxel via unhoisted reference splat in f64 for equivalence check
            let n = res;
            let hw = half_size;
            let origin = [center[0] - hw, center[1] - hw, center[2] - hw];
            let voxel_size = (2.0 * hw) / (n as f64);
            let inv_dx = 1.0 / voxel_size;
            let v_vox = voxel_size * voxel_size * voxel_size;
            let is_extensive = field.is_extensive_density();
            let is_vel = field.is_linear_velocity();
            let nc = (n / 4).max(16);
            let coarse_scale = (nc as f64) / (n as f64);
            let coarse_v_vox = v_vox / (coarse_scale * coarse_scale * coarse_scale);
            let z_red = snap.meta.redshift;

            let mut ref_c_num = vec![0.0_f64; nc * nc * nc];
            let mut ref_c_den = vec![0.0_f64; nc * nc * nc];
            let mut ref_f_num = vec![0.0_f64; n * n * n];
            let mut ref_f_den = vec![0.0_f64; n * n * n];
            let mut has_coarse = false;

            for cid in 0..snap.len() {
                let gx = ((snap.x_kpc[cid] as f64 - origin[0]) * inv_dx) as f32;
                let gy = ((snap.y_kpc[cid] as f64 - origin[1]) * inv_dx) as f32;
                let gz = ((snap.z_kpc[cid] as f64 - origin[2]) * inv_dx) as f32;
                let h_kpc = gas_smoothing_length_kpc(
                    snap.mass_msun[cid],
                    snap.nh_cm3[cid],
                    snap.hsml_kpc[cid],
                );
                let raw_rad_vox = ((h_kpc * inv_dx) as f32).max(GAS_H_MIN_VOX);
                if gx + raw_rad_vox < 0.0
                    || gx - raw_rad_vox >= n as f32
                    || gy + raw_rad_vox < 0.0
                    || gy - raw_rad_vox >= n as f32
                    || gz + raw_rad_vox < 0.0
                    || gz - raw_rad_vox >= n as f32
                {
                    continue;
                }
                let val_lin =
                    crate::volume::evaluate_cell_linear_snapshot(field, &snap, cid, z_red);
                if !val_lin.is_finite() || (is_extensive && val_lin <= 0.0) {
                    continue;
                }
                let (num, den) = if is_extensive {
                    let vol = cell_volume_kpc3(
                        snap.mass_msun[cid],
                        snap.nh_cm3[cid],
                        snap.hsml_kpc[cid],
                    );
                    (val_lin * vol, 1.0)
                } else {
                    let m = snap.mass_msun[cid] as f64;
                    if !(m > 0.0 && m.is_finite()) {
                        continue;
                    }
                    (m * val_lin, m)
                };

                if raw_rad_vox <= K_MAX_VOX {
                    let r_f64 = raw_rad_vox as f64;
                    let w_scale = M4_3D_NORM / (r_f64 * r_f64 * r_f64);
                    let r2 = raw_rad_vox * raw_rad_vox;
                    let inv_r = 1.0 / raw_rad_vox;
                    for iz in 0..n {
                        let dz = (iz as f32 + 0.5) - gz;
                        let dz2 = dz * dz;
                        for iy in 0..n {
                            let dy = (iy as f32 + 0.5) - gy;
                            let dyz2 = dz2 + dy * dy;
                            for ix in 0..n {
                                let dx = (ix as f32 + 0.5) - gx;
                                let d2 = dyz2 + dx * dx;
                                if d2 < r2 {
                                    let w = sph_cubic_spline((d2.sqrt() * inv_r) as f64) * w_scale;
                                    if w > 0.0 {
                                        let idx = ix + n * (iy + n * iz);
                                        ref_f_num[idx] += num * w;
                                        if !is_extensive {
                                            ref_f_den[idx] += den * w;
                                        }
                                    }
                                }
                            }
                        }
                    }
                } else {
                    has_coarse = true;
                    let cgx = (gx as f64 * coarse_scale) as f32;
                    let cgy = (gy as f64 * coarse_scale) as f32;
                    let cgz = (gz as f64 * coarse_scale) as f32;
                    let crad = ((raw_rad_vox as f64 * coarse_scale) as f32).max(1.5);
                    let r_f64 = crad as f64;
                    let w_scale = M4_3D_NORM / (r_f64 * r_f64 * r_f64);
                    let r2 = crad * crad;
                    let inv_r = 1.0 / crad;
                    for iz in 0..nc {
                        let dz = (iz as f32 + 0.5) - cgz;
                        let dz2 = dz * dz;
                        for iy in 0..nc {
                            let dy = (iy as f32 + 0.5) - cgy;
                            let dyz2 = dz2 + dy * dy;
                            for ix in 0..nc {
                                let dx = (ix as f32 + 0.5) - cgx;
                                let d2 = dyz2 + dx * dx;
                                if d2 < r2 {
                                    let w = sph_cubic_spline((d2.sqrt() * inv_r) as f64) * w_scale;
                                    if w > 0.0 {
                                        let idx = ix + nc * (iy + nc * iz);
                                        ref_c_num[idx] += num * w;
                                        if !is_extensive {
                                            ref_c_den[idx] += den * w;
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
            if has_coarse && is_extensive {
                for v in &mut ref_c_num {
                    *v /= coarse_v_vox;
                }
            }

            let vol_ratio = coarse_scale.powi(3);
            for iz in 0..n {
                for iy in 0..n {
                    for ix in 0..n {
                        let idx = ix + n * (iy + n * iz);
                        let expected = if is_extensive {
                            let mut val = ref_f_num[idx] / v_vox;
                            if has_coarse {
                                val += sample_coarse_trilinear(
                                    &ref_c_num,
                                    nc,
                                    ix as f64 + 0.5,
                                    iy as f64 + 0.5,
                                    iz as f64 + 0.5,
                                    coarse_scale,
                                );
                            }
                            if val > 1e-55 && val.is_finite() {
                                val.log10() as f32
                            } else {
                                f32::NAN
                            }
                        } else {
                            let mut nt = ref_f_num[idx];
                            let mut dt = ref_f_den[idx];
                            if has_coarse {
                                nt += sample_coarse_trilinear(
                                    &ref_c_num,
                                    nc,
                                    ix as f64 + 0.5,
                                    iy as f64 + 0.5,
                                    iz as f64 + 0.5,
                                    coarse_scale,
                                ) * vol_ratio;
                                dt += sample_coarse_trilinear(
                                    &ref_c_den,
                                    nc,
                                    ix as f64 + 0.5,
                                    iy as f64 + 0.5,
                                    iz as f64 + 0.5,
                                    coarse_scale,
                                ) * vol_ratio;
                            }
                            if dt > 0.0 {
                                let mean = nt / dt;
                                if is_vel {
                                    mean as f32
                                } else if mean > 1e-55 && mean.is_finite() {
                                    mean.log10() as f32
                                } else {
                                    f32::NAN
                                }
                            } else {
                                f32::NAN
                            }
                        };
                        let got = brick.values[idx];
                        if expected.is_nan() {
                            assert!(got.is_nan(), "expected NaN at ({ix},{iy},{iz}), got {got}");
                        } else {
                            let diff = (got as f64 - expected as f64).abs();
                            assert!(
                                diff < 1e-11,
                                "voxel ({ix},{iy},{iz}) mismatch for {field:?}: got={got}, expected={expected}, diff={diff:.3e}"
                            );
                        }
                    }
                }
            }
            // Also verify fused parallel (min_val, max_val, non_empty_voxels) matches exact scan
            let mut ref_min = f32::INFINITY;
            let mut ref_max = f32::NEG_INFINITY;
            let mut ref_non_empty = 0usize;
            for &v in &brick.values {
                if v.is_finite() {
                    ref_non_empty += 1;
                    ref_min = ref_min.min(v);
                    ref_max = ref_max.max(v);
                }
            }
            if !ref_min.is_finite() {
                ref_min = 0.0;
                ref_max = 1.0;
            }
            assert_eq!(brick.non_empty_voxels, ref_non_empty);
            assert_eq!(brick.min_val.to_bits(), ref_min.to_bits());
            assert_eq!(brick.max_val.to_bits(), ref_max.to_bits());
        }
    }

    #[test]
    fn clipmap_wave103c_golden_parity() {
        // Verify fused cell_volume_and_hsml_kpc, hoisted trilinear LUT, and hysteresis parity.
        let snap = make_mixed_fine_coarse_snapshot();
        for i in 0..snap.len() {
            let m = snap.mass_msun[i];
            let nh = snap.nh_cm3[i];
            let h = snap.hsml_kpc[i];
            let (vol_opt, h_got) = cell_volume_and_hsml_kpc(m, nh, h);
            let rho_ref = (nh as f64 * PROTON_MASS_G) / HYDROGEN_MASS_FRAC;
            let vol_ref = (m as f64 * MSUN_G) / rho_ref.max(1e-40) / (KPC_CM * KPC_CM * KPC_CM);
            let h_ref = (2.0 * ((3.0 * vol_ref) / (4.0 * std::f64::consts::PI)).cbrt()).max(h as f64);
            let vol_got = vol_opt.unwrap();
            assert!((vol_got - vol_ref).abs() <= 1e-12 * vol_ref.abs().max(1.0));
            assert!((h_got - h_ref).abs() <= 1e-12 * h_ref.abs().max(1.0));
        }

        // Verify hoisted trilinear LUT matches sample_coarse_trilinear to <= 1e-12 across a 24^3 grid.
        let n = 24usize;
        let nc = 16usize;
        let nc2 = nc * nc;
        let scale = nc as f64 / n as f64;
        let grid: Vec<f64> = (0..nc * nc2)
            .map(|i| (i as f64 * 0.13).sin() * 2.5 + 4.0)
            .collect();
        let max_c = (nc as f64) - 1.0001;
        let lut: Vec<(usize, usize, f64)> = (0..n)
            .map(|i| {
                let c = ((i as f64 + 0.5) * scale - 0.5).clamp(0.0, max_c);
                let i0 = c.floor() as usize;
                (i0, (i0 + 1).min(nc - 1), c - i0 as f64)
            })
            .collect();
        for iz in 0..n {
            let (z0, z1, tz) = lut[iz];
            let z0_off = nc2 * z0;
            let z1_off = nc2 * z1;
            for iy in 0..n {
                let (y0, y1, ty) = lut[iy];
                let off00 = nc * y0 + z0_off;
                let off10 = nc * y1 + z0_off;
                let off01 = nc * y0 + z1_off;
                let off11 = nc * y1 + z1_off;
                for (ix, &(x0, x1, tx)) in lut.iter().enumerate() {
                    let got = sample_trilinear_hoisted(
                        &grid, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                    );
                    let exp = sample_coarse_trilinear(
                        &grid,
                        nc,
                        ix as f64 + 0.5,
                        iy as f64 + 0.5,
                        iz as f64 + 0.5,
                        scale,
                    );
                    assert!(
                        (got - exp).abs() <= 1e-12 * exp.abs().max(1.0),
                        "({ix},{iy},{iz}): {got} vs {exp}"
                    );
                }
            }
        }

        // Verify squared-drift hysteresis boundary matches Euclidean drift.
        let hyst = ClipmapHysteresis::default();
        assert!(!hyst.needs_rebuild([0.0, 0.0, 0.0], 100.0, [29.9, 0.0, 0.0], 100.0));
        assert!(hyst.needs_rebuild([0.0, 0.0, 0.0], 100.0, [30.1, 0.0, 0.0], 100.0));

        // Verify NaN-coordinate cells are culled when SpatialIndex is None.
        let mut snap_nan = make_mixed_fine_coarse_snapshot();
        let baseline = AdaptiveClipmapBrick::build(
            &snap_nan,
            None,
            [0.0, 0.0, 0.0],
            60.0,
            24,
            VolumeField::NH,
            None,
        );
        snap_nan.x_kpc.push(f32::NAN);
        snap_nan.y_kpc.push(0.0);
        snap_nan.z_kpc.push(0.0);
        snap_nan.vx_kms.push(0.0);
        snap_nan.vy_kms.push(0.0);
        snap_nan.vz_kms.push(0.0);
        snap_nan.nh_cm3.push(1e-2);
        snap_nan.temp_k.push(1e4);
        snap_nan.metallicity_zsun.push(0.3);
        snap_nan.mass_msun.push(1e5);
        snap_nan.hsml_kpc.push(1.0);
        let with_nan = AdaptiveClipmapBrick::build(
            &snap_nan,
            None,
            [0.0, 0.0, 0.0],
            60.0,
            24,
            VolumeField::NH,
            None,
        );
        assert_eq!(with_nan.active_cells_used, baseline.active_cells_used);
        assert_eq!(with_nan.non_empty_voxels, baseline.non_empty_voxels);
    }

    /// `n` identical cells at the origin; callers overwrite the fields they test.
    fn uniform_snapshot(n: usize) -> GasSnapshot {
        let mut snap = GasSnapshot::generate_synthetic_cgm(n, 7);
        assert_eq!(snap.len(), n);
        snap.meta.redshift = 0.0;
        for i in 0..n {
            snap.x_kpc[i] = 0.0;
            snap.y_kpc[i] = 0.0;
            snap.z_kpc[i] = 0.0;
            snap.vx_kms[i] = 0.0;
            snap.vy_kms[i] = 0.0;
            snap.vz_kms[i] = 0.0;
            snap.nh_cm3[i] = 1e-2;
            snap.temp_k[i] = 1e4;
            snap.metallicity_zsun[i] = 0.3;
            snap.hsml_kpc[i] = 1.0;
            snap.mass_msun[i] = 1e5;
        }
        snap
    }

    /// Small dense cells near the origin, one diffuse cell 30 kpc away whose gas kernel
    /// `2 r_eq ~ 39 kpc` reaches the brick although its `hsml` is only 0.1 kpc, and one in the
    /// corner shell (`|x| = |y| = |z| = 40 kpc`) that `classify_cell`'s per-axis test accepts.
    fn diffuse_cell_snapshot() -> GasSnapshot {
        let n = 65;
        let mut snap = uniform_snapshot(n);
        for i in 0..n - 2 {
            let fi = i as f32;
            snap.x_kpc[i] = (fi * 1.7).sin() * 4.0;
            snap.y_kpc[i] = (fi * 2.3).cos() * 4.0;
            snap.z_kpc[i] = (fi * 0.9).sin() * 4.0;
            snap.vz_kms[i] = (fi * 3.1).sin() * 80.0;
            snap.temp_k[i] = 1e4 * (1.0 + (i % 5) as f32);
            snap.hsml_kpc[i] = 0.5;
        }
        let d = n - 2;
        snap.x_kpc[d] = 30.0;
        snap.nh_cm3[d] = 1e-6;
        snap.mass_msun[d] = 1e6;
        snap.temp_k[d] = 2e6;
        snap.vz_kms[d] = -150.0;
        snap.hsml_kpc[d] = 0.1;
        let c = n - 1;
        snap.x_kpc[c] = 40.0;
        snap.y_kpc[c] = 40.0;
        snap.z_kpc[c] = 40.0;
        snap.nh_cm3[c] = 1e-6;
        snap.mass_msun[c] = 1e6;
        snap.temp_k[c] = 3e6;
        snap.hsml_kpc[c] = 0.1;
        snap
    }

    #[test]
    fn index_kernel_bound_covers_every_cell() {
        for snap in [
            make_mixed_fine_coarse_snapshot(),
            diffuse_cell_snapshot(),
            GasSnapshot::generate_synthetic_cgm(4096, 11),
        ] {
            let idx = SpatialIndex::build(&snap);
            for i in 0..snap.len() {
                let (_, h) =
                    cell_volume_and_hsml_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
                assert!(h <= idx.max_kernel_kpc, "cell {i}: h={h} > bound {}", idx.max_kernel_kpc);
            }
        }
        let snap = diffuse_cell_snapshot();
        let idx = SpatialIndex::build(&snap);
        assert!(idx.max_kernel_kpc > 30.0, "diffuse cell kernel {}", idx.max_kernel_kpc);
        assert!((idx.max_hsml_kpc as f64) < 1.0);
    }

    #[test]
    fn index_and_full_scan_bricks_are_bit_identical() {
        let cases = [
            (diffuse_cell_snapshot(), [0.0, 0.0, 0.0], 5.0, 32usize),
            (make_mixed_fine_coarse_snapshot(), [3.0, -2.0, 1.0], 25.0, 17usize),
        ];
        for (snap, center, hw, n) in cases {
            let idx = SpatialIndex::build(&snap);
            for field in [VolumeField::NH, VolumeField::T, VolumeField::Vz] {
                let a = AdaptiveClipmapBrick::build(&snap, Some(&idx), center, hw, n, field, None);
                let b = AdaptiveClipmapBrick::build(&snap, None, center, hw, n, field, None);
                assert_eq!(a.active_cells_used, b.active_cells_used, "{field:?}");
                assert_eq!(a.non_empty_voxels, b.non_empty_voxels, "{field:?}");
                assert_eq!(a.min_val.to_bits(), b.min_val.to_bits(), "{field:?}");
                assert_eq!(a.max_val.to_bits(), b.max_val.to_bits(), "{field:?}");
                assert!(
                    a.values.iter().zip(&b.values).all(|(x, y)| x.to_bits() == y.to_bits()),
                    "{field:?}: index and full-scan bricks differ"
                );
                assert_eq!(a.quantized_u8, b.quantized_u8, "{field:?}");
            }
        }
        // The diffuse cell fills the whole 5 kpc brick, so no voxel is empty.
        let snap = diffuse_cell_snapshot();
        let idx = SpatialIndex::build(&snap);
        let brick =
            AdaptiveClipmapBrick::build(&snap, Some(&idx), [0.0; 3], 5.0, 32, VolumeField::NH, None);
        assert_eq!(brick.non_empty_voxels, 32 * 32 * 32);
    }

    #[test]
    fn intensive_fields_use_raw_cell_mass_without_floor() {
        // Two co-located cells with the same kernel (hsml dominates 2 r_eq): the voxel holds
        // exactly the mass-weighted mean, log10(sum m T / sum m).
        let mut snap = uniform_snapshot(4);
        snap.mass_msun[0] = 1e-3;
        snap.temp_k[0] = 1e6;
        snap.mass_msun[1] = 1e-1;
        snap.temp_k[1] = 1e4;
        // Cells without a finite positive mass carry no weight.
        snap.mass_msun[2] = 0.0;
        snap.temp_k[2] = 1e8;
        snap.mass_msun[3] = f32::NAN;
        snap.temp_k[3] = 1e8;
        let brick =
            AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 2.0, 16, VolumeField::T, None);
        assert_eq!(brick.active_cells_used, 2);
        let (m0, m1) = (1e-3_f32 as f64, 1e-1_f32 as f64);
        let expected = ((m0 * 1e6 + m1 * 1e4) / (m0 + m1)).log10();
        assert!((expected - 4.296_71).abs() < 1e-5);
        for (ix, iy, iz) in [(7, 7, 7), (8, 8, 8), (6, 9, 7)] {
            let got = brick.sample_voxel(ix, iy, iz) as f64;
            assert!((got - expected).abs() < 1e-5, "({ix},{iy},{iz}): {got} vs {expected}");
        }
        let idx = SpatialIndex::build(&snap);
        let with_index =
            AdaptiveClipmapBrick::build(&snap, Some(&idx), [0.0; 3], 2.0, 16, VolumeField::T, None);
        assert_eq!(with_index.values.len(), brick.values.len());
        assert!(with_index.values.iter().zip(&brick.values).all(|(a, b)| a.to_bits() == b.to_bits()));
    }

    #[test]
    fn extensive_brick_conserves_total_hydrogen() {
        // Kernels >= 4.8 voxels in radius and fully inside the brick: sum(n_H dV) over voxels
        // must equal sum(n_H V) over cells.
        let n_cells = 40;
        let mut snap = uniform_snapshot(n_cells);
        let mut truth = 0.0_f64;
        for i in 0..n_cells {
            let fi = i as f32;
            snap.x_kpc[i] = (fi * 1.3).sin() * 5.0;
            snap.y_kpc[i] = (fi * 2.9).cos() * 5.0;
            snap.z_kpc[i] = (fi * 0.7).sin() * 5.0;
            snap.nh_cm3[i] = 1e-3 * (1.0 + (i % 6) as f32);
            snap.mass_msun[i] = 1e4 * (1.0 + (i % 4) as f32);
            snap.hsml_kpc[i] = 3.0;
            let (vol, h) =
                cell_volume_and_hsml_kpc(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            assert!((h - 3.0).abs() < 1e-12, "hsml must set the kernel, got {h}");
            truth += snap.nh_cm3[i] as f64 * vol.unwrap();
        }
        let n = 32usize;
        let brick =
            AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 10.0, n, VolumeField::NH, None);
        let dv = brick.voxel_size_kpc.powi(3);
        let total: f64 = brick
            .values
            .iter()
            .filter(|v| v.is_finite())
            .map(|&v| 10f64.powf(v as f64) * dv)
            .sum();
        let rel = (total / truth - 1.0).abs();
        assert!(rel < 1e-3, "hydrogen not conserved: rel error {rel:.3e}");
    }

    #[test]
    fn brick_far_from_all_cells_is_empty() {
        let snap = make_mixed_fine_coarse_snapshot();
        let idx = SpatialIndex::build(&snap);
        for index in [None, Some(&idx)] {
            let brick = AdaptiveClipmapBrick::build(
                &snap,
                index,
                [1e4, 0.0, 0.0],
                5.0,
                16,
                VolumeField::NH,
                None,
            );
            assert_eq!(brick.active_cells_used, 0);
            assert_eq!(brick.non_empty_voxels, 0);
            assert!(brick.values.iter().all(|v| v.is_nan()));
            assert!(brick.quantized_u8.iter().all(|&q| q == 0));
            assert_eq!((brick.min_val, brick.max_val), (0.0, 1.0));
        }
    }

    #[test]
    fn index_path_keeps_cells_when_far_centre_rounds_in_f32() {
        // Box coordinates near 25 Mpc: the f32 spacing there (1.95e-3 kpc) exceeds a 1 pc brick.
        // The f64 centre sits 0.98e-3 kpc off the cells on every axis and rounds to the next f32
        // value, so the kd-tree query centre lands sqrt(3) * 1.95e-3 kpc from the cells.
        let mut snap = uniform_snapshot(4);
        for i in 0..4 {
            snap.x_kpc[i] = 25_000.0;
            snap.y_kpc[i] = 25_000.0;
            snap.z_kpc[i] = 25_000.0;
            snap.nh_cm3[i] = 1e3;
            snap.mass_msun[i] = 1.0;
            snap.hsml_kpc[i] = 1e-4;
        }
        let c = 25_000.000_98_f64;
        assert_eq!(c as f32, 25_000.002_f32);
        let idx = SpatialIndex::build(&snap);
        let a = AdaptiveClipmapBrick::build(&snap, Some(&idx), [c; 3], 1e-3, 16, VolumeField::NH, None);
        let b = AdaptiveClipmapBrick::build(&snap, None, [c; 3], 1e-3, 16, VolumeField::NH, None);
        assert_eq!(b.active_cells_used, 4);
        assert_eq!(a.active_cells_used, b.active_cells_used);
        assert!(a.values.iter().zip(&b.values).all(|(x, y)| x.to_bits() == y.to_bits()));
    }

    #[test]
    fn half_size_below_minimum_is_clamped() {
        let snap = make_mixed_fine_coarse_snapshot();
        let brick =
            AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 1e-9, 16, VolumeField::NH, None);
        assert_eq!(brick.half_size_kpc, MIN_HALF_SIZE_KPC);
        assert_eq!(brick.voxel_size_kpc, 2.0 * MIN_HALF_SIZE_KPC / 16.0);
    }

    #[test]
    fn cascade_rechecks_hysteresis_per_level() {
        let snap = make_mixed_fine_coarse_snapshot();
        let hyst = ClipmapHysteresis::default();
        let (global_hw, cam, fov) = (400.0, 80.0, 45.0);
        let mut cascade = AdaptiveClipmapCascade::build(
            &snap,
            None,
            [0.0; 3],
            global_hw,
            cam,
            fov,
            16,
            VolumeField::NH,
            hyst,
            None,
        );
        let [h2, h3, h4] = AdaptiveClipmapCascade::compute_level_half_sizes(global_hw, cam, fov);
        // 0.29 H2 stays inside L2's 0.30 H2 band but is 1.16 H3 and 4.64 H4.
        let pan = [0.29 * h2, 0.0, 0.0];
        assert!(!hyst.needs_rebuild([0.0; 3], h2, pan, h2));
        assert!(hyst.needs_rebuild([0.0; 3], h3, pan, h3));
        assert!(hyst.needs_rebuild([0.0; 3], h4, pan, h4));
        let before_l2 = cascade.levels[0].values.clone();
        assert!(cascade.update_if_needed(&snap, None, pan, global_hw, cam, fov, None));
        assert_eq!(cascade.levels[0].center_kpc, [0.0; 3]);
        assert!(cascade.levels[0].values.iter().zip(&before_l2).all(|(a, b)| a.to_bits() == b.to_bits()));
        assert_eq!(cascade.levels[1].center_kpc, pan);
        assert_eq!(cascade.levels[2].center_kpc, pan);
        // A second identical update is a no-op.
        assert!(!cascade.update_if_needed(&snap, None, pan, global_hw, cam, fov, None));
    }
}
