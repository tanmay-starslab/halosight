//! Camera-Locked Adaptive Zoom Clipmap Engine (Wave 18 — "Cosmic Nanite").
//!
//! Solves the static-origin blind spot of concentric origin-pinned clipmaps:
//! given an arbitrary camera focus `center_kpc` and zoom radius `half_size_kpc`,
//! selects only the gas cells overlapping `[center - half_size, center + half_size]`
//! and voxelizes a crisp camera-locked $N^3$ brick (`N = 64..128` fast interactive,
//! `256` high-res) via lock-free z-slab-bucketed `rayon` parallel Monaghan M4 cubic-spline
//! splatting with hysteresis so zooming $100\times$ deeper stays razor-sharp at constant VRAM.

use crate::io::multifile::periodic_delta;
use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use crate::volume::{quantize_linear_velocity, quantize_log10_raymarch, VolumeField};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const PROTON_MASS_G: f64 = 1.67262192369e-24;
const MSUN_G: f64 = crate::cosmology::MSUN_G;
const KPC_CM: f64 = crate::universal_import::KPC_CM;
const MSUN_OVER_KPC3: f64 = MSUN_G / (KPC_CM * KPC_CM * KPC_CM);
const THREE_OVER_FOUR_PI: f64 = 3.0 / (4.0 * std::f64::consts::PI);

const GAS_H_MIN_VOX: f32 = 2.0;
/// Kernel radius band [voxels] over which a cell hands over linearly from the fine grid to the
/// coarse grid, so the field changes continuously as zoom changes the radius.
const BLEND_LO_VOX: f32 = 12.0;
const BLEND_HI_VOX: f32 = 20.0;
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
        if !self.pan_threshold_frac.is_finite()
            || !self.zoom_ratio_threshold.is_finite()
            || !cur_half_size.is_finite()
            || !new_half_size.is_finite()
            || !cur_center.iter().all(|v| v.is_finite())
            || !new_center.iter().all(|v| v.is_finite())
        {
            return true;
        }
        let cur_h = cur_half_size.max(1e-9);
        let new_h = new_half_size.max(1e-9);
        let dx = new_center[0] - cur_center[0];
        let dy = new_center[1] - cur_center[1];
        let dz = new_center[2] - cur_center[2];
        if !dx.is_finite() || !dy.is_finite() || !dz.is_finite() {
            return true;
        }
        let drift_thresh = self.pan_threshold_frac * cur_h;
        if drift_thresh < 0.0 || !drift_thresh.is_finite() {
            return true;
        }
        let drift_sq = dx * dx + dy * dy + dz * dz;
        let thresh_sq = drift_thresh * drift_thresh;
        let pan_exceeded = if drift_sq.is_finite() && thresh_sq.is_finite() {
            drift_sq > thresh_sq
        } else {
            let drift = dx.hypot(dy).hypot(dz);
            !drift.is_finite() || drift > drift_thresh
        };
        if pan_exceeded {
            return true;
        }
        let ratio = (new_h / cur_h).max(cur_h / new_h);
        !ratio.is_finite() || ratio > self.zoom_ratio_threshold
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
    /// and deposits them in parallel across `rayon` workers. Cells with kernels above 20 voxels are
    /// deposited on a coarse `nc^3` lattice and trilinearly prolonged, cells between 12 and 20 voxels
    /// are shared linearly between both grids, so deep zooms stay volume-filling and continuous.
    /// Each voxel is the kernel-normalised mean (volume-weighted for densities, mass-weighted
    /// otherwise). With `meta.periodic`, cells are placed at their image nearest the centre.
    fn empty_brick(
        center_kpc: [f64; 3],
        half_size_kpc: f64,
        resolution: usize,
        voxel_size_kpc: f64,
        field: VolumeField,
        t0: Instant,
    ) -> Self {
        let total_voxels = resolution
            .checked_mul(resolution)
            .and_then(|n2| n2.checked_mul(resolution))
            .unwrap_or(0);
        Self {
            center_kpc,
            half_size_kpc,
            resolution,
            voxel_size_kpc,
            field,
            active_cells_used: 0,
            non_empty_voxels: 0,
            min_val: 0.0,
            max_val: 1.0,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            values: vec![f32::NAN; total_voxels],
            quantized_u8: vec![0; total_voxels],
        }
    }

    /// Validate brick geometry and return `(hw, voxel_size_kpc, inv_dx, [min_x, min_y, min_z])`.
    #[inline]
    fn validate_brick_geometry(
        center_kpc: [f64; 3],
        half_size_kpc: f64,
        resolution: usize,
    ) -> Option<(f64, f64, f64, [f64; 3])> {
        if resolution == 0
            || !center_kpc.iter().all(|v| v.is_finite())
            || !half_size_kpc.is_finite()
            || half_size_kpc <= 0.0
        {
            return None;
        }
        let hw = half_size_kpc.max(MIN_HALF_SIZE_KPC);
        let span_kpc = 2.0 * hw;
        let voxel_size_kpc = span_kpc / (resolution as f64);
        let inv_dx = 1.0 / voxel_size_kpc;
        let min_x = center_kpc[0] - hw;
        let min_y = center_kpc[1] - hw;
        let min_z = center_kpc[2] - hw;
        let max_x = center_kpc[0] + hw;
        let max_y = center_kpc[1] + hw;
        let max_z = center_kpc[2] + hw;
        if !span_kpc.is_finite()
            || !voxel_size_kpc.is_finite()
            || voxel_size_kpc <= 0.0
            || !inv_dx.is_finite()
            || inv_dx <= 0.0
            || !min_x.is_finite()
            || !min_y.is_finite()
            || !min_z.is_finite()
            || !max_x.is_finite()
            || !max_y.is_finite()
            || !max_z.is_finite()
        {
            return None;
        }
        Some((hw, voxel_size_kpc, inv_dx, [min_x, min_y, min_z]))
    }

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
        let Some(n2) = n.checked_mul(n) else {
            return Self::empty_brick(center_kpc, 0.0, 0, 0.0, field, t0);
        };
        let Some(total_voxels) = n.checked_mul(n2) else {
            return Self::empty_brick(center_kpc, 0.0, 0, 0.0, field, t0);
        };
        if !half_size_kpc.is_finite() || half_size_kpc <= 0.0 {
            return Self::empty_brick(center_kpc, 0.0, n, 0.0, field, t0);
        }
        let raw_z_red = redshift.unwrap_or(snapshot.meta.redshift);
        let z_red = if raw_z_red.is_finite() {
            raw_z_red.max(0.0)
        } else {
            0.0
        };

        let Some((hw, voxel_size_kpc, inv_dx, [min_x, min_y, min_z])) =
            Self::validate_brick_geometry(center_kpc, half_size_kpc, n)
        else {
            return Self::empty_brick(
                center_kpc,
                half_size_kpc.max(MIN_HALF_SIZE_KPC),
                n,
                0.0,
                field,
                t0,
            );
        };

        let n_snap = snapshot_cell_count(snapshot);
        if n_snap == 0 {
            return Self::empty_brick(center_kpc, hw, n, voxel_size_kpc, field, t0);
        }

        let is_extensive = field.is_extensive_density();
        let is_vel = field.is_linear_velocity();

        let n_max = (n - 1) as isize;
        let n_f32 = n as f32;
        let nc = (n / 4).max(16);
        let nc_max = (nc - 1) as isize;
        let nc_f32 = nc as f32;
        let coarse_scale = nc as f64 / n as f64;

        // Periodic box: every cell is placed at its image nearest the brick centre.
        let period_kpc = snapshot.meta.box_size_kpc;
        let periodic = snapshot.meta.periodic && period_kpc.is_finite() && period_kpc > 0.0;
        let image = |pos: f32, centre: f64| -> f64 {
            if periodic {
                centre + periodic_delta(pos as f64 - centre, period_kpc)
            } else {
                pos as f64
            }
        };

        let classify_cell = |fine: &mut Vec<ActiveBrickCell>,
                             coarse: &mut Vec<ActiveBrickCell>,
                             cid: usize| {
            if cid >= n_snap {
                return;
            }
            let gx = ((image(snapshot.x_kpc[cid], center_kpc[0]) - min_x) * inv_dx) as f32;
            let gy = ((image(snapshot.y_kpc[cid], center_kpc[1]) - min_y) * inv_dx) as f32;
            let gz = ((image(snapshot.z_kpc[cid], center_kpc[2]) - min_z) * inv_dx) as f32;
            if !gx.is_finite() || !gy.is_finite() || !gz.is_finite() {
                return;
            }

            let (vol_opt, h_kpc) = cell_volume_and_hsml_kpc(
                snapshot.mass_msun[cid],
                snapshot.nh_cm3[cid],
                snapshot.hsml_kpc[cid],
                snapshot.cell_x_h(cid),
            );
            let raw_rad_vox = ((h_kpc * inv_dx) as f32).max(GAS_H_MIN_VOX);
            if !raw_rad_vox.is_finite() || raw_rad_vox <= 0.0 {
                return;
            }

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
            // A zero density (no star formation, no H2) still carries volume weight, so it
            // dilutes its neighbours instead of letting them fill its space.
            if !val_lin.is_finite() || (is_extensive && val_lin < 0.0) {
                return;
            }

            // Every voxel holds sum(w f W) / sum(w W), the kernel-normalised (Shepard) estimate,
            // with w = V for densities and w = m for intensive fields. Normalising by the summed
            // weight makes a uniform medium exact at any kernel overlap, where the unnormalised
            // sum ripples by about 0.2 dex with the ~8 neighbours of h = 2 r_eq.
            let (num, den) = if is_extensive {
                let vol = vol_opt.unwrap_or_else(|| {
                    let h_raw = snapshot.hsml_kpc[cid] as f64;
                    let r = if h_raw.is_finite() && h_raw > 0.0 {
                        (h_raw * 0.5).max(1e-4)
                    } else {
                        1e-4
                    };
                    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
                });
                (val_lin * vol, vol)
            } else {
                (m * val_lin, m)
            };
            if !num.is_finite() || !den.is_finite() || den <= 0.0 {
                return;
            }

            // Share of the cell on the coarse grid: 0 below BLEND_LO_VOX, 1 above BLEND_HI_VOX.
            let t = ((raw_rad_vox - BLEND_LO_VOX) / (BLEND_HI_VOX - BLEND_LO_VOX)).clamp(0.0, 1.0)
                as f64;
            let mut in_fine = false;
            if t < 1.0 {
                let r_f64 = raw_rad_vox as f64;
                let weight_scale = M4_3D_NORM / (r_f64 * r_f64 * r_f64);
                let ix0 = ((gx - raw_rad_vox).floor() as isize).clamp(0, n_max) as usize;
                let ix1 = ((gx + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                let iy0 = ((gy - raw_rad_vox).floor() as isize).clamp(0, n_max) as usize;
                let iy1 = ((gy + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                let iz0 = ((gz - raw_rad_vox).floor() as isize).clamp(0, n_max) as usize;
                let iz1 = ((gz + raw_rad_vox).ceil() as isize).clamp(0, n_max) as usize;
                if ix0 <= ix1 && iy0 <= iy1 && iz0 <= iz1 && weight_scale.is_finite() {
                    in_fine = true;
                    fine.push(ActiveBrickCell {
                        cid,
                        blended: false,
                        gx,
                        gy,
                        gz,
                        rad_vox: raw_rad_vox,
                        num: num * (1.0 - t),
                        den: den * (1.0 - t),
                        weight_scale,
                        ix0,
                        ix1,
                        iy0,
                        iy1,
                        iz0,
                        iz1,
                    });
                }
            }
            if t > 0.0 {
                let cgx = (gx as f64 * coarse_scale) as f32;
                let cgy = (gy as f64 * coarse_scale) as f32;
                let cgz = (gz as f64 * coarse_scale) as f32;
                let crad = ((raw_rad_vox as f64 * coarse_scale) as f32).max(1.5);
                if cgx.is_finite()
                    && cgy.is_finite()
                    && cgz.is_finite()
                    && crad.is_finite()
                    && crad > 0.0
                    && cgx + crad >= 0.0
                    && cgx - crad < nc_f32
                    && cgy + crad >= 0.0
                    && cgy - crad < nc_f32
                    && cgz + crad >= 0.0
                    && cgz - crad < nc_f32
                {
                    let r_f64 = crad as f64;
                    let weight_scale = M4_3D_NORM / (r_f64 * r_f64 * r_f64);
                    let ix0 = ((cgx - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let ix1 = ((cgx + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iy0 = ((cgy - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let iy1 = ((cgy + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    let iz0 = ((cgz - crad).floor() as isize).clamp(0, nc_max) as usize;
                    let iz1 = ((cgz + crad).ceil() as isize).clamp(0, nc_max) as usize;
                    if ix0 <= ix1 && iy0 <= iy1 && iz0 <= iz1 && weight_scale.is_finite() {
                        coarse.push(ActiveBrickCell {
                            cid,
                            blended: in_fine,
                            gx: cgx,
                            gy: cgy,
                            gz: cgz,
                            rad_vox: crad,
                            num: num * t,
                            den: den * t,
                            weight_scale,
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
            if let Some(idx) = index.filter(|idx| {
                idx.max_kernel_kpc.is_finite()
                    && idx.max_kernel_kpc >= 0.0
                    && idx.center_kpc.iter().all(|v| v.is_finite())
            }) {
                // classify_cell accepts a cell whose centre lies in the brick grown by its deposit
                // radius max(h, GAS_H_MIN_VOX voxels) on every axis, i.e. within sqrt(3)(hw + rad)
                // of the centre; one extra voxel absorbs f32 rounding. Over-inclusion is harmless
                // because classify_cell re-tests every candidate. The query centre is rounded to f32,
                // so far from the origin also add that rounding (|c| * f32::EPSILON per axis).
                let max_rad = idx.max_kernel_kpc.max(GAS_H_MIN_VOX as f64 * voxel_size_kpc);
                // Periodic queries wrap center_kpc into the same period as idx.center_kpc so
                // the 27 [-1, 0, 1]*L shifts cover every cell even when center_kpc is shifted by
                // multiple box lengths from the stored coordinates.
                let query_center = if periodic {
                    [
                        center_kpc[0]
                            - ((center_kpc[0] - idx.center_kpc[0]) / period_kpc).round()
                                * period_kpc,
                        center_kpc[1]
                            - ((center_kpc[1] - idx.center_kpc[1]) / period_kpc).round()
                                * period_kpc,
                        center_kpc[2]
                            - ((center_kpc[2] - idx.center_kpc[2]) / period_kpc).round()
                                * period_kpc,
                    ]
                } else {
                    center_kpc
                };
                let shift_max = if periodic { period_kpc } else { 0.0 };
                let c_abs =
                    query_center.iter().fold(0.0_f64, |a, c| a.max(c.abs())) + shift_max;
                let cull_r = (3.0_f64.sqrt() * (hw + max_rad + c_abs * f32::EPSILON as f64)
                    * (1.0 + 1e-5)
                    + voxel_size_kpc) as f32;
                let shifts_ok = if periodic {
                    query_center.iter().all(|&c| {
                        (c as f32).is_finite()
                            && ((c - period_kpc) as f32).is_finite()
                            && ((c + period_kpc) as f32).is_finite()
                    })
                } else {
                    query_center.iter().all(|&c| (c as f32).is_finite())
                };
                let query_ok = query_center.iter().all(|v| v.is_finite())
                    && cull_r.is_finite()
                    && (cull_r * cull_r).is_finite()
                    && cull_r >= 0.0
                    && shifts_ok;
                if query_ok {
                    let query = |shift: [f64; 3]| -> Vec<usize> {
                        let qx = (query_center[0] + shift[0]) as f32;
                        let qy = (query_center[1] + shift[1]) as f32;
                        let qz = (query_center[2] + shift[2]) as f32;
                        if qx.is_finite() && qy.is_finite() && qz.is_finite() {
                            idx.within_radius([qx, qy, qz], cull_r)
                        } else {
                            Vec::new()
                        }
                    };
                    let candidate_ids = if periodic {
                        // A cell reaches the brick through image p + kL iff p lies within cull_r of
                        // centre - kL; the 27 shifts cover cells stored within one period of the centre.
                        let mut ids = Vec::new();
                        for kx in [-1.0, 0.0, 1.0] {
                            for ky in [-1.0, 0.0, 1.0] {
                                for kz in [-1.0, 0.0, 1.0] {
                                    let l = period_kpc;
                                    ids.extend(query([kx * l, ky * l, kz * l]));
                                }
                            }
                        }
                        ids.sort_unstable();
                        ids.dedup();
                        ids
                    } else {
                        query([0.0; 3])
                    };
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
                    (0..n_snap)
                        .into_par_iter()
                        .fold(
                            || (Vec::new(), Vec::new()),
                            |(mut fine, mut coarse), cid| {
                                classify_cell(&mut fine, &mut coarse, cid);
                                (fine, coarse)
                            },
                        )
                        .reduce(|| (Vec::new(), Vec::new()), merge_pair)
                }
            } else {
                (0..n_snap)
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
        // A cell in the blend band sits in both lists; count it once.
        let active_cells_used =
            fine_cells.len() + coarse_cells.iter().filter(|c| !c.blended).count();

        // 1. Deposit large-kernel cells onto the coarse nc^3 lattice (if any)
        let (coarse_num, coarse_den) = if !coarse_cells.is_empty() {
            let Some(nc2) = nc.checked_mul(nc) else {
                return Self::empty_brick(center_kpc, hw, n, voxel_size_kpc, field, t0);
            };
            let Some(nc3) = nc.checked_mul(nc2) else {
                return Self::empty_brick(center_kpc, hw, n, voxel_size_kpc, field, t0);
            };
            let (c_offsets, c_indices) = build_z_buckets_csr(&coarse_cells, nc);
            let mut c_num = vec![0.0_f64; nc3];
            let mut c_den = vec![0.0_f64; nc3];
            c_num
                .par_chunks_mut(nc2)
                .zip(c_den.par_chunks_mut(nc2))
                .enumerate()
                .for_each(|(iz, (num_slab, den_slab))| {
                    let bucket = &c_indices[c_offsets[iz]..c_offsets[iz + 1]];
                    splat_slab(&coarse_cells, bucket, iz, nc, num_slab, den_slab);
                });
            (Some(c_num), Some(c_den))
        } else {
            (None, None)
        };

        // 2. Bucket fine cells by iz slice into a flat pre-sized CSR u32 buffer
        let (z_offsets, z_indices) = build_z_buckets_csr(&fine_cells, n);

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
                || (vec![0.0_f64; n2], vec![0.0_f64; n2]),
                |(num_slab, den_slab), (iz, slab)| {
                    num_slab.fill(0.0);
                    den_slab.fill(0.0);
                    let bucket = &z_indices[z_offsets[iz]..z_offsets[iz + 1]];
                    splat_slab(&fine_cells, bucket, iz, n, num_slab, den_slab);

                    if let (Some(c_num), Some(c_den)) = (&coarse_num, &coarse_den) {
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
                                let cd = sample_trilinear_hoisted(
                                    c_den, off00, off10, off01, off11, x0, x1, tx, ty, tz,
                                );
                                num_slab[idx] += cn * vol_ratio;
                                den_slab[idx] += cd * vol_ratio;
                            }
                        }
                    }

                    let mut slab_min = f32::INFINITY;
                    let mut slab_max = f32::NEG_INFINITY;
                    let mut slab_non_empty = 0usize;
                    for ((dst, &ns), &ds) in
                        slab.iter_mut().zip(num_slab.iter()).zip(den_slab.iter())
                    {
                        if ds <= 0.0 {
                            continue;
                        }
                        let mean = ns / ds;
                        let out_v = if is_vel {
                            mean as f32
                        } else if mean > 1e-55 && mean.is_finite() {
                            mean.log10() as f32
                        } else {
                            continue;
                        };
                        if out_v.is_finite() {
                            *dst = out_v;
                            slab_non_empty += 1;
                            slab_min = slab_min.min(out_v);
                            slab_max = slab_max.max(out_v);
                        }
                    }
                    (slab_min, slab_max, slab_non_empty)
                },
            )
            .reduce(
                || (f32::INFINITY, f32::NEG_INFINITY, 0usize),
                |(mn1, mx1, c1), (mn2, mx2, c2)| (mn1.min(mn2), mx1.max(mx2), c1 + c2),
            );
        if !min_val.is_finite() || !max_val.is_finite() {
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
        if Self::validate_brick_geometry(
            new_center_kpc,
            new_half_size_kpc,
            self.resolution.clamp(16, 256),
        )
        .is_none()
        {
            return false;
        }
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
    /// Returns `NaN` if any coordinate is out of bounds or indexing overflows.
    #[inline]
    pub fn sample_voxel(&self, ix: usize, iy: usize, iz: usize) -> f32 {
        let n = self.resolution;
        if ix >= n || iy >= n || iz >= n {
            return f32::NAN;
        }
        let Some(idx) = iz
            .checked_mul(n)
            .and_then(|v| v.checked_add(iy))
            .and_then(|v| v.checked_mul(n))
            .and_then(|v| v.checked_add(ix))
        else {
            return f32::NAN;
        };
        self.values.get(idx).copied().unwrap_or(f32::NAN)
    }

    /// GPU 3D texture VRAM footprint in bytes (`N^3` bytes for scalar `R8` texture).
    #[inline]
    pub fn vram_bytes(&self) -> usize {
        self.quantized_u8.len()
    }

    /// Total host memory footprint of this brick's `f32` + `u8` voxel buffers in bytes.
    #[inline]
    pub fn memory_bytes(&self) -> usize {
        self.values
            .len()
            .saturating_mul(std::mem::size_of::<f32>())
            .saturating_add(self.quantized_u8.len())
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
        let fov = if fov_deg.is_finite() {
            fov_deg.clamp(1.0, 175.0)
        } else {
            45.0
        };
        let tan_half = (0.5 * fov).to_radians().tan();
        let max_h2 = if global_half_width_kpc.is_finite() {
            (0.25 * global_half_width_kpc).max(1e-4)
        } else {
            1e-4
        };
        let h2 = if cam_dist_kpc.is_infinite() && cam_dist_kpc.is_sign_positive() {
            max_h2
        } else {
            let dist = if cam_dist_kpc.is_finite() {
                cam_dist_kpc.max(1e-4)
            } else {
                1e-4
            };
            let h2_raw = 1.2 * dist * tan_half;
            if h2_raw.is_finite() {
                h2_raw.clamp(1e-4, max_h2)
            } else {
                max_h2
            }
        };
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
        if !new_focus_kpc.iter().all(|v| v.is_finite())
            || !global_half_width_kpc.is_finite()
            || !new_cam_dist_kpc.is_finite()
            || !fov_deg.is_finite()
        {
            return false;
        }
        let halves =
            Self::compute_level_half_sizes(global_half_width_kpc, new_cam_dist_kpc, fov_deg);
        if self.levels.iter().zip(halves).any(|(level, h)| {
            AdaptiveClipmapBrick::validate_brick_geometry(
                new_focus_kpc,
                h,
                level.resolution.clamp(16, 256),
            )
            .is_none()
        }) {
            return false;
        }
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
    /// Coarse share of a cell that also has a fine share (blend band).
    blended: bool,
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

/// Add the M4 kernel weights of `cells[bucket]` that reach z-slice `iz` of an `n x n` slab to
/// `num_slab` (`num * W`) and `den_slab` (`den * W`).
fn splat_slab(
    cells: &[ActiveBrickCell],
    bucket: &[u32],
    iz: usize,
    n: usize,
    num_slab: &mut [f64],
    den_slab: &mut [f64],
) {
    let Some(slab_len) = n.checked_mul(n) else {
        return;
    };
    if iz >= n || num_slab.len() < slab_len || den_slab.len() < slab_len {
        return;
    }
    let fz = iz as f32 + 0.5;
    for &a_idx in bucket {
        let Some(c) = cells.get(a_idx as usize) else {
            continue;
        };
        if !c.gx.is_finite()
            || !c.gy.is_finite()
            || !c.gz.is_finite()
            || !c.rad_vox.is_finite()
            || c.rad_vox <= 0.0
            || c.iy1 >= n
            || c.ix1 >= n
        {
            continue;
        }
        let dz = fz - c.gz;
        let dz2 = dz * dz;
        let r2 = c.rad_vox * c.rad_vox;
        if !r2.is_finite() || dz2 >= r2 {
            continue;
        }
        let inv_r = 1.0 / c.rad_vox;
        let num_w = c.num * c.weight_scale;
        let den_w = c.den * c.weight_scale;
        if !inv_r.is_finite() || !num_w.is_finite() || !den_w.is_finite() {
            continue;
        }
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
                    let sp = sph_cubic_spline((dist2.sqrt() * inv_r) as f64);
                    let idx = row_off + ix;
                    num_slab[idx] += num_w * sp;
                    den_slab[idx] += den_w * sp;
                }
            }
        }
    }
}

/// Build a flat pre-sized CSR/prefix-sum `u32` z-bucket index `(offsets, indices)` for `cells`
/// spanning `0..num_slices`, avoiding per-bucket Vec reallocations and halving bucket RAM vs `usize`.
fn build_z_buckets_csr(cells: &[ActiveBrickCell], num_slices: usize) -> (Vec<usize>, Vec<u32>) {
    if num_slices == 0 || cells.is_empty() || u32::try_from(cells.len() - 1).is_err() {
        return (vec![0usize; num_slices.saturating_add(1)], Vec::new());
    }
    let counts = if cells.len() >= 16_384 {
        cells
            .par_chunks(8_192)
            .map(|chunk| {
                let mut local = vec![0usize; num_slices];
                for c in chunk {
                    if c.iz0 <= c.iz1 && c.iz1 < num_slices {
                        for slot in &mut local[c.iz0..=c.iz1] {
                            *slot += 1;
                        }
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
            if c.iz0 <= c.iz1 && c.iz1 < num_slices {
                for slot in &mut local[c.iz0..=c.iz1] {
                    *slot += 1;
                }
            }
        }
        local
    };

    let mut offsets = Vec::with_capacity(num_slices.saturating_add(1));
    let mut total = 0usize;
    offsets.push(0);
    for &cnt in &counts {
        let Some(next) = total.checked_add(cnt) else {
            return (vec![0usize; num_slices.saturating_add(1)], Vec::new());
        };
        total = next;
        offsets.push(total);
    }

    let mut indices = vec![0u32; total];
    let mut cursor = offsets[..num_slices].to_vec();
    for (idx, c) in cells.iter().enumerate() {
        if c.iz0 <= c.iz1 && c.iz1 < num_slices {
            let idx_u32 = idx as u32;
            for pos in &mut cursor[c.iz0..=c.iz1] {
                indices[*pos] = idx_u32;
                *pos += 1;
            }
        }
    }
    (offsets, indices)
}

#[inline]
fn snapshot_cell_count(snapshot: &GasSnapshot) -> usize {
    snapshot
        .x_kpc
        .len()
        .min(snapshot.y_kpc.len())
        .min(snapshot.z_kpc.len())
        .min(snapshot.nh_cm3.len())
        .min(snapshot.temp_k.len())
        .min(snapshot.metallicity_zsun.len())
        .min(snapshot.vx_kms.len())
        .min(snapshot.vy_kms.len())
        .min(snapshot.vz_kms.len())
        .min(snapshot.mass_msun.len())
        .min(snapshot.hsml_kpc.len())
}

#[inline]
fn cell_volume_and_hsml_kpc(
    mass_msun: f32,
    nh_cm3: f32,
    hsml_kpc: f32,
    x_h: f64,
) -> (Option<f64>, f64) {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    let hsml = hsml_kpc as f64;
    let valid_hsml = if hsml.is_finite() && hsml > 0.0 {
        hsml
    } else {
        0.0
    };
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() && x_h.is_finite() && x_h > 0.0 {
        let rho_cgs = (nh * PROTON_MASS_G / x_h).max(1e-40);
        let vol_kpc3 = (m * MSUN_OVER_KPC3) / rho_cgs;
        let vol_opt = if vol_kpc3.is_finite() && vol_kpc3 > 0.0 {
            Some(vol_kpc3)
        } else {
            None
        };
        let h_gas = gas_kernel_kpc(vol_kpc3);
        if h_gas.is_finite() && h_gas > 0.0 {
            return (vol_opt, h_gas.max(valid_hsml));
        }
        return (vol_opt, valid_hsml);
    }
    (None, valid_hsml)
}

/// Cell volume `m / rho` [kpc^3] using per-cell hydrogen mass fraction `x_h`, evaluated exactly
/// as in `cell_volume_and_hsml_kpc` (same validity checks, density floor and operation order),
/// or `0` for a cell without a gas kernel.
/// Rounding is monotone, so `gas_kernel_kpc` of the maximum bounds every cell's `h_gas` exactly.
#[inline]
pub(crate) fn cell_gas_volume_kpc3(mass_msun: f32, nh_cm3: f32, x_h: f64) -> f64 {
    let m = mass_msun as f64;
    let nh = nh_cm3 as f64;
    if m > 0.0 && m.is_finite() && nh > 0.0 && nh.is_finite() && x_h.is_finite() && x_h > 0.0 {
        let vol_kpc3 = (m * MSUN_OVER_KPC3) / (nh * PROTON_MASS_G / x_h).max(1e-40);
        if vol_kpc3.is_finite() {
            return vol_kpc3;
        }
    }
    0.0
}

/// Gas kernel radius `2 r_eq` [kpc] of a cell with volume `vol_kpc3`; monotone in its argument.
#[inline]
pub(crate) fn gas_kernel_kpc(vol_kpc3: f64) -> f64 {
    if !vol_kpc3.is_finite() || vol_kpc3 <= 0.0 {
        return 0.0;
    }
    2.0 * (vol_kpc3 * THREE_OVER_FOUR_PI).cbrt()
}

#[cfg(test)]
#[inline]
fn cell_volume_kpc3(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32, x_h: f64) -> f64 {
    let (vol_opt, _) = cell_volume_and_hsml_kpc(mass_msun, nh_cm3, hsml_kpc, x_h);
    if let Some(v) = vol_opt {
        return v;
    }
    let r = (hsml_kpc as f64 * 0.5).max(1e-4);
    (4.0 / 3.0) * std::f64::consts::PI * r * r * r
}

#[cfg(test)]
#[inline]
fn gas_smoothing_length_kpc(mass_msun: f32, nh_cm3: f32, hsml_kpc: f32, x_h: f64) -> f64 {
    cell_volume_and_hsml_kpc(mass_msun, nh_cm3, hsml_kpc, x_h).1
}

#[inline]
fn sph_cubic_spline(q: f64) -> f64 {
    if !q.is_finite() || q < 0.0 || q >= 1.0 {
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
    use crate::ionization::X_H_DEFAULT;
    use crate::snapshot::ElementAbundances;

    const PROTON_OVER_XH_DEFAULT: f64 = PROTON_MASS_G / X_H_DEFAULT;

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
            let is_extensive = field.is_extensive_density();
            let is_vel = field.is_linear_velocity();
            let nc = (n / 4).max(16);
            let coarse_scale = (nc as f64) / (n as f64);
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
                    snap.cell_x_h(cid),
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
                if !val_lin.is_finite() || (is_extensive && val_lin < 0.0) {
                    continue;
                }
                let (num, den) = if is_extensive {
                    let vol = cell_volume_kpc3(
                        snap.mass_msun[cid],
                        snap.nh_cm3[cid],
                        snap.hsml_kpc[cid],
                        snap.cell_x_h(cid),
                    );
                    (val_lin * vol, vol)
                } else {
                    let m = snap.mass_msun[cid] as f64;
                    if !(m > 0.0 && m.is_finite()) {
                        continue;
                    }
                    (m * val_lin, m)
                };

                let t = ((raw_rad_vox - BLEND_LO_VOX) / (BLEND_HI_VOX - BLEND_LO_VOX))
                    .clamp(0.0, 1.0) as f64;
                if t < 1.0 {
                    let (num, den) = (num * (1.0 - t), den * (1.0 - t));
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
                                        ref_f_den[idx] += den * w;
                                    }
                                }
                            }
                        }
                    }
                }
                if t > 0.0 {
                    let (num, den) = (num * t, den * t);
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
                                        ref_c_den[idx] += den * w;
                                    }
                                }
                            }
                        }
                    }
                }
            }

            let vol_ratio = coarse_scale.powi(3);
            for iz in 0..n {
                for iy in 0..n {
                    for ix in 0..n {
                        let idx = ix + n * (iy + n * iz);
                        let expected = {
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
            let (vol_opt, h_got) = cell_volume_and_hsml_kpc(m, nh, h, snap.cell_x_h(i));
            let rho_ref = (nh as f64 * PROTON_MASS_G) / X_H_DEFAULT;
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
                let (_, h) = cell_volume_and_hsml_kpc(
                    snap.mass_msun[i],
                    snap.nh_cm3[i],
                    snap.hsml_kpc[i],
                    snap.cell_x_h(i),
                );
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

    /// `k^3` cells on a lattice of spacing `s` kpc whose first cell centre is `origin`. Cell
    /// `(i, j, l)` has volume `vol(i + j + l)` and density `nh(i + j + l)`; `hsml = 0`, so the
    /// kernel is the gas kernel 2 r_eq.
    fn lattice_snapshot(
        k: usize,
        s: f64,
        origin: [f64; 3],
        vol: impl Fn(usize) -> f64,
        nh: impl Fn(usize) -> f64,
    ) -> GasSnapshot {
        let mut snap = uniform_snapshot(k * k * k);
        for l in 0..k {
            for j in 0..k {
                for i in 0..k {
                    let c = i + k * (j + k * l);
                    let parity = i + j + l;
                    snap.x_kpc[c] = (origin[0] + i as f64 * s) as f32;
                    snap.y_kpc[c] = (origin[1] + j as f64 * s) as f32;
                    snap.z_kpc[c] = (origin[2] + l as f64 * s) as f32;
                    snap.nh_cm3[c] = nh(parity) as f32;
                    snap.mass_msun[c] =
                        (vol(parity) * nh(parity) * PROTON_OVER_XH_DEFAULT / MSUN_OVER_KPC3) as f32;
                    snap.hsml_kpc[c] = 0.0;
                }
            }
        }
        snap
    }

    fn worst_dex(brick: &AdaptiveClipmapBrick, truth_log: f64) -> f64 {
        brick.values.iter().map(|&v| (v as f64 - truth_log).abs()).fold(0.0, f64::max)
    }

    #[test]
    fn uniform_lattice_reads_truth_in_every_voxel_at_every_level() {
        // Audit probe: 20^3 lattice at 5 kpc, n_H = 1e-3, h = 2 r_eq = 1.24 spacings (~8
        // neighbours). The unnormalised sum read -3.23..-2.84 at L2 and -3.19 on average at L4.
        let s = 5.0;
        let snap = lattice_snapshot(20, s, [-47.5; 3], |_| s * s * s, |_| 1e-3);
        let truth = (1e-3_f32 as f64).log10();
        let focus = [1.3, -2.1, 0.7];
        let n = 32;
        let hyst = ClipmapHysteresis::default();
        let cascade = AdaptiveClipmapCascade::build(
            &snap, None, focus, 160.0, 80.0, 45.0, n, VolumeField::NH, hyst, None,
        );
        // Kernel radius: L2 2.5 voxels, L3 10, L4 40 (coarse grid); hw = 6 kpc puts it at 16.5,
        // inside the fine/coarse blend band.
        let blend = AdaptiveClipmapBrick::build(&snap, None, focus, 6.0, n, VolumeField::NH, None);
        for brick in cascade.levels.iter().chain(std::iter::once(&blend)) {
            let hw = brick.half_size_kpc;
            assert_eq!(brick.non_empty_voxels, n * n * n, "hw {hw} kpc has empty voxels");
            let worst = worst_dex(brick, truth);
            // Uniform medium must be flat to f32 machine precision (no kernel ripple or deep-zoom drop).
            assert!(
                worst < 1e-5,
                "hw {hw} kpc: worst |d log n_H| = {worst:.3e} (expected < 1e-5)"
            );
        }
    }

    #[test]
    fn uniform_lattice_reads_truth_for_every_field_kind() {
        // Any field that is uniform across the cells must come back uniform: another density
        // (Compton-y), a log intensive field (T) and a linear velocity (v_z).
        let s = 5.0;
        let mut snap = lattice_snapshot(12, s, [-27.5; 3], |_| s * s * s, |_| 2e-3);
        snap.ne_cm3 = vec![2.4e-3; snap.len()];
        for i in 0..snap.len() {
            snap.temp_k[i] = 3e6;
            snap.vz_kms[i] = -120.0;
        }
        for field in [VolumeField::ComptonY, VolumeField::T, VolumeField::Vz] {
            let lin = crate::volume::evaluate_cell_linear_snapshot(field, &snap, 0, 0.0);
            let truth = if field.is_linear_velocity() { lin } else { lin.log10() };
            assert!(truth.is_finite(), "{field:?}");
            let brick = AdaptiveClipmapBrick::build(&snap, None, [0.4; 3], 9.0, 24, field, None);
            assert_eq!(brick.non_empty_voxels, 24 * 24 * 24, "{field:?}");
            let worst = worst_dex(&brick, truth);
            let tol = if field.is_linear_velocity() { 1e-3 } else { 1e-4 };
            assert!(worst < tol, "{field:?}: worst deviation {worst} from {truth}");
        }
    }

    /// Checkerboard lattice: even cells have volume 0.5 s^3, odd cells 1.5 s^3, so the gas still
    /// fills space. At n = 64 and hw = 10 kpc their kernels are 15.8 voxels (blend band) and
    /// 22.7 voxels (coarse grid only), so every voxel mixes the fine and coarse grids.
    fn two_path_lattice(nh_even: f64, nh_odd: f64) -> GasSnapshot {
        let s = 5.0;
        let vol = move |p: usize| if p.is_multiple_of(2) { 0.5 * s * s * s } else { 1.5 * s * s * s };
        let nh = move |p: usize| if p.is_multiple_of(2) { nh_even } else { nh_odd };
        lattice_snapshot(10, s, [-22.5; 3], vol, nh)
    }

    #[test]
    fn fine_and_coarse_cells_mix_without_bias() {
        let n = 64;
        let snap = two_path_lattice(1e-3, 1e-3);
        let brick = AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 10.0, n, VolumeField::NH, None);
        assert_eq!(brick.non_empty_voxels, n * n * n);
        let worst = worst_dex(&brick, (1e-3_f32 as f64).log10());
        assert!(worst < 1e-4, "uniform two-path lattice: worst {worst} dex");
    }

    #[test]
    fn extensive_brick_keeps_volume_mean_in_space_filling_gas() {
        // The brick spans two checkerboard periods, so its volume-averaged n_H should be the
        // volume-weighted mean (3e-3 * 0.5 + 1e-3 * 1.5) / 2 = 1.5e-3. Normalised deposition is
        // exact for uniform gas but not conservative: for this 3:1 contrast at h = 2 r_eq it reads
        // about 3% low at every resolution (the old unnormalised sum conserved the total but
        // rippled by 0.2 dex), and an isolated cell reads its own n_H over its whole kernel.
        let mean_nh = |n: usize| {
            let snap = two_path_lattice(3e-3, 1e-3);
            let brick =
                AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 10.0, n, VolumeField::NH, None);
            assert_eq!(brick.non_empty_voxels, n * n * n);
            brick.values.iter().map(|&v| 10f64.powf(v as f64)).sum::<f64>()
                / brick.values.len() as f64
        };
        // n = 32: both kernels on the fine grid (7.9 and 11.4 voxels). n = 64: blend band and
        // coarse grid. A unit error between the grids would pull the n = 64 mean towards 1e-3
        // or 3e-3; the two agree to 0.3% (measured).
        let (fine, mixed) = (mean_nh(32), mean_nh(64));
        assert!((mixed / fine - 1.0).abs() < 0.01, "fine-grid mean {fine:.4e}, mixed {mixed:.4e}");
        let rel = mixed / 1.5e-3 - 1.0;
        assert!(rel.abs() < 0.05, "mean n_H {mixed:.4e}, rel error {rel:.3e}");
    }

    #[test]
    fn zero_valued_cells_dilute_densities_instead_of_vanishing() {
        // Checkerboard of star-forming (SFR 1e-3 Msun/yr) and non-star-forming cells of equal
        // volume: the zero cells must enter the normalisation, so the volume mean is half the
        // star-forming density. Dropping them made every voxel read the full density.
        let s = 5.0;
        let k = 12;
        let mut snap = lattice_snapshot(k, s, [-27.5; 3], |_| s * s * s, |_| 1e-3);
        snap.sfr_msun_yr = (0..snap.len())
            .map(|c| if (c % k + (c / k) % k + c / (k * k)).is_multiple_of(2) { 1e-3 } else { 0.0 })
            .collect();
        let rho_sf = crate::volume::evaluate_cell_linear_snapshot(VolumeField::Sfr, &snap, 0, 0.0);
        assert!((rho_sf / (1e-3 / (s * s * s)) - 1.0).abs() < 1e-3, "rho_sf {rho_sf}");
        assert_eq!(crate::volume::evaluate_cell_linear_snapshot(VolumeField::Sfr, &snap, 1, 0.0), 0.0);
        let brick = AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 10.0, 32, VolumeField::Sfr, None);
        assert_eq!(brick.non_empty_voxels, 32 * 32 * 32);
        let mean = brick.values.iter().map(|&v| 10f64.powf(v as f64)).sum::<f64>()
            / brick.values.len() as f64;
        let ratio = mean / rho_sf;
        assert!((ratio - 0.5).abs() < 0.05, "volume mean / rho_sf = {ratio}");
    }

    /// Lattice medium (2 kpc spacing, n_H = 1e-3) plus one cell of n_H = 1e-2 whose `hsml`
    /// sets its kernel radius in voxels of a 1 kpc brick.
    fn medium_with_big_cell(hsml_kpc: f32, with_medium: bool) -> GasSnapshot {
        let s = 2.0;
        let mut snap = lattice_snapshot(20, s, [-19.0; 3], |_| s * s * s, |_| 1e-3);
        if !with_medium {
            snap = uniform_snapshot(1);
            snap.x_kpc[0] = 1e4; // far outside the brick
        }
        // r_eq = 7.5 kpc, so hsml in 15..17 kpc sets the kernel.
        let vol = 4.0 / 3.0 * std::f64::consts::PI * 7.5_f64.powi(3);
        snap.x_kpc.push(0.3);
        snap.y_kpc.push(-0.2);
        snap.z_kpc.push(0.1);
        snap.vx_kms.push(0.0);
        snap.vy_kms.push(0.0);
        snap.vz_kms.push(0.0);
        snap.nh_cm3.push(1e-2);
        snap.temp_k.push(1e4);
        snap.metallicity_zsun.push(0.3);
        snap.mass_msun.push((vol * 1e-2 * PROTON_OVER_XH_DEFAULT / MSUN_OVER_KPC3) as f32);
        snap.hsml_kpc.push(hsml_kpc);
        snap
    }

    fn brick_1kpc(snap: &GasSnapshot) -> AdaptiveClipmapBrick {
        AdaptiveClipmapBrick::build(snap, None, [0.0; 3], 16.0, 32, VolumeField::NH, None)
    }

    #[test]
    fn field_is_continuous_as_a_kernel_crosses_the_fine_coarse_split() {
        // Audit probe: at rad_vox 15.9 -> 16.1 the old hard switch moved the cell's peak by
        // 0.12 dex and its footprint by 74%.
        let max_step = |h0: f32, h1: f32| {
            let a = brick_1kpc(&medium_with_big_cell(h0, true));
            let b = brick_1kpc(&medium_with_big_cell(h1, true));
            a.values.iter().zip(&b.values).map(|(x, y)| (x - y).abs() as f64).fold(0.0, f64::max)
        };
        // Same 1.3% kernel change on the coarse grid alone: the step any kernel change makes.
        let across_lo = max_step(11.9, 12.1);
        let across_mid = max_step(15.9, 16.1);
        let across_hi = max_step(19.9, 20.1);
        let coarse_only = max_step(21.9, 22.1);
        for (label, step) in [
            ("11.9->12.1 (enter blend)", across_lo),
            ("15.9->16.1 (mid blend)", across_mid),
            ("19.9->20.1 (leave blend)", across_hi),
        ] {
            assert!(
                step < 0.01 && step < 1.5 * coarse_only,
                "{label}: step {step} dex, coarse-only step {coarse_only} dex"
            );
        }
        // Cell count stays invariant across all blend regimes (no double-counting in the blend band).
        let active_lo = brick_1kpc(&medium_with_big_cell(11.9, true)).active_cells_used;
        let active_mid = brick_1kpc(&medium_with_big_cell(16.0, true)).active_cells_used;
        let active_hi = brick_1kpc(&medium_with_big_cell(20.1, true)).active_cells_used;
        assert_eq!(active_lo, active_mid);
        assert_eq!(active_mid, active_hi);

        // Isolated cell: its value is constant over the footprint, and the physical footprint
        // grows only as the kernel volume does.
        let a = brick_1kpc(&medium_with_big_cell(15.9, false));
        let b = brick_1kpc(&medium_with_big_cell(16.1, false));
        let truth = (1e-2_f32 as f64).log10();
        assert!(worst_dex(&a, truth).max(worst_dex(&b, truth)) < 1e-5);
        let growth = b.non_empty_voxels as f64 / a.non_empty_voxels as f64;
        let kernel_growth = (16.1_f64 / 15.9).powi(3);
        assert!(
            (growth / kernel_growth - 1.0).abs() < 0.01,
            "footprint {} -> {} voxels, ratio {growth:.4} vs kernel {kernel_growth:.4}",
            a.non_empty_voxels,
            b.non_empty_voxels
        );
    }

    #[test]
    fn periodic_box_wraps_cells_at_faces_and_corners() {
        // Audit probe: without the wrap a brick at a face kept 50% of the gas, at a corner 12.5%.
        let (s, box_kpc) = (5.0, 100.0);
        let mut snap = lattice_snapshot(20, s, [2.5; 3], |_| s * s * s, |_| 1e-3);
        snap.meta.box_size_kpc = box_kpc;
        let truth = (1e-3_f32 as f64).log10();
        let n = 32;
        let centres = [
            [50.0, 50.0, 50.0],
            [0.0, 50.0, 50.0],
            [0.0, 0.0, 0.0],
            [100.0, 99.0, 1.0],
            [200.0, -100.0, 50.0],
            [-100.0, 200.0, 200.0],
        ];
        for periodic in [true, false] {
            snap.meta.periodic = periodic;
            let idx = SpatialIndex::build(&snap);
            for c in centres {
                let a = AdaptiveClipmapBrick::build(&snap, Some(&idx), c, 10.0, n, VolumeField::NH, None);
                let b = AdaptiveClipmapBrick::build(&snap, None, c, 10.0, n, VolumeField::NH, None);
                assert_eq!(a.active_cells_used, b.active_cells_used, "{c:?} periodic={periodic}");
                assert!(
                    a.values.iter().zip(&b.values).all(|(x, y)| x.to_bits() == y.to_bits()),
                    "{c:?} periodic={periodic}: index and full-scan bricks differ"
                );
                let full = a.non_empty_voxels == n * n * n;
                if periodic {
                    assert!(full, "{c:?}: {} empty voxels", n * n * n - a.non_empty_voxels);
                    assert!(worst_dex(&a, truth) < 1e-5, "{c:?}");
                } else if c != [50.0, 50.0, 50.0] {
                    // Same bricks without the wrap: part of each lies outside the gas.
                    assert!(!full, "{c:?} should be partly empty without periodic wrap");
                }
            }
        }
    }

    fn attach_h_frac(snap: &mut GasSnapshot, h_frac: Vec<f32>) {
        let n = snap.len();
        snap.element_abundances = Some(ElementAbundances {
            c_frac: vec![0.0; n],
            n_frac: vec![0.0; n],
            o_frac: vec![0.0; n],
            ne_frac: vec![0.0; n],
            mg_frac: vec![0.0; n],
            si_frac: vec![0.0; n],
            fe_frac: vec![0.0; n],
            h_frac,
        });
    }

    #[test]
    fn per_cell_x_h_removes_fixed_076_volume_and_mixing_bias() {
        // Issue #1580 item 3: V = m / (n_H m_p / X_H) must use each cell's own X_H.
        // For X_H = 0.70, using a fixed 0.76 inflates V by 0.76 / 0.70 = 1.0857 (+8.6%).
        let vol_true = 125.0_f64;
        let nh0 = 2e-3_f64;
        let xh0 = 0.70_f64;
        let m0 = (vol_true * nh0 * (PROTON_MASS_G / xh0) / MSUN_OVER_KPC3) as f32;
        let (vol_got, _) = cell_volume_and_hsml_kpc(m0, nh0 as f32, 0.0, xh0);
        let rel_vol_err = (vol_got.unwrap() / vol_true - 1.0).abs();
        assert!(rel_vol_err < 1e-6, "exact X_H=0.70 volume rel err {rel_vol_err:.3e}");

        // Two co-located cells of identical physical volume V_0 and identical hsml (dominating
        // 2 r_eq), but different X_H (0.70 vs 0.76) and n_H (2e-3 vs 1e-3).
        // Exact volume-weighted mean is (2e-3 + 1e-3) / 2 = 1.5e-3; fixed X_H = 0.76 would bias
        // the X_H = 0.70 cell's volume weight by +8.6%, giving 1.5205e-3 (+0.0059 dex).
        let mut snap = uniform_snapshot(2);
        let v0 = 8.0_f64;
        let nh1 = 1e-3_f64;
        let xh1 = 0.76_f64;
        snap.nh_cm3[0] = nh0 as f32;
        snap.mass_msun[0] = (v0 * nh0 * (PROTON_MASS_G / xh0) / MSUN_OVER_KPC3) as f32;
        snap.hsml_kpc[0] = 6.0;
        snap.nh_cm3[1] = nh1 as f32;
        snap.mass_msun[1] = (v0 * nh1 * (PROTON_MASS_G / xh1) / MSUN_OVER_KPC3) as f32;
        snap.hsml_kpc[1] = 6.0;
        attach_h_frac(&mut snap, vec![xh0 as f32, xh1 as f32]);

        let brick = AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 2.0, 16, VolumeField::NH, None);
        assert_eq!(brick.non_empty_voxels, 16 * 16 * 16);
        let expected_mean = (0.5 * (nh0 as f32 as f64 + nh1 as f32 as f64)).log10();
        let worst = worst_dex(&brick, expected_mean);
        assert!(worst < 1e-5, "mixed X_H volume-weighted mean deviation {worst:.3e} dex");

        // VolumeField::Sfr on an X_H = 0.70 cell must also recover exact SFR / V_0.
        snap.sfr_msun_yr = vec![1e-2, 1e-2];
        let sfr_brick =
            AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 2.0, 16, VolumeField::Sfr, None);
        let expected_sfr = (1e-2_f32 as f64 / v0).log10();
        let sfr_worst = worst_dex(&sfr_brick, expected_sfr);
        assert!(sfr_worst < 1e-5, "X_H=0.70 SFR density deviation {sfr_worst:.3e} dex");

        // Cell with X_H = 0.95 (> 0.76) has a larger gas kernel than X_H = 0.76 would predict;
        // SpatialIndex::max_kernel_kpc must still bound it and match full-scan bit-for-bit.
        let mut high_xh = uniform_snapshot(2);
        high_xh.x_kpc[0] = 0.0;
        high_xh.x_kpc[1] = 35.0;
        high_xh.nh_cm3[1] = 1e-6;
        high_xh.mass_msun[1] = 1e6;
        high_xh.hsml_kpc[1] = 0.1;
        attach_h_frac(&mut high_xh, vec![0.76, 0.95]);
        let idx = SpatialIndex::build(&high_xh);
        let (_, h_cell1) = cell_volume_and_hsml_kpc(
            high_xh.mass_msun[1],
            high_xh.nh_cm3[1],
            high_xh.hsml_kpc[1],
            high_xh.cell_x_h(1),
        );
        assert!(
            h_cell1 <= idx.max_kernel_kpc,
            "X_H=0.95 kernel {h_cell1} exceeded SpatialIndex bound {}",
            idx.max_kernel_kpc
        );
        let a = AdaptiveClipmapBrick::build(&high_xh, Some(&idx), [0.0; 3], 5.0, 16, VolumeField::NH, None);
        let b = AdaptiveClipmapBrick::build(&high_xh, None, [0.0; 3], 5.0, 16, VolumeField::NH, None);
        assert_eq!(a.active_cells_used, b.active_cells_used);
        assert!(a.values.iter().zip(&b.values).all(|(x, y)| x.to_bits() == y.to_bits()));

        // Invalid or absent X_H falls back cleanly to X_H_DEFAULT (0.76).
        let mut fb = uniform_snapshot(4);
        assert_eq!(fb.cell_x_h(0), X_H_DEFAULT);
        attach_h_frac(&mut fb, vec![f32::NAN, 0.05, 1.25, 0.70]);
        assert_eq!(fb.cell_x_h(0), X_H_DEFAULT);
        assert_eq!(fb.cell_x_h(1), X_H_DEFAULT);
        assert_eq!(fb.cell_x_h(2), X_H_DEFAULT);
        assert!((fb.cell_x_h(3) - 0.70_f32 as f64).abs() < 1e-12);
    }

    #[test]
    fn uniform_medium_with_varying_x_h_is_flat_to_machine_precision() {
        let s = 5.0;
        let mut snap = lattice_snapshot(12, s, [-27.5; 3], |_| s * s * s, |_| 1e-3);
        let mut h_frac = Vec::with_capacity(snap.len());
        for (i, mass) in snap.mass_msun.iter_mut().enumerate() {
            let xh = 0.68 + 0.10 * ((i % 5) as f64 / 4.0);
            h_frac.push(xh as f32);
            *mass = ((s * s * s) * 1e-3 * (PROTON_MASS_G / xh) / MSUN_OVER_KPC3) as f32;
        }
        attach_h_frac(&mut snap, h_frac);
        let truth = (1e-3_f32 as f64).log10();
        let brick = AdaptiveClipmapBrick::build(&snap, None, [0.5; 3], 9.0, 24, VolumeField::NH, None);
        assert_eq!(brick.non_empty_voxels, 24 * 24 * 24);
        let worst = worst_dex(&brick, truth);
        assert!(worst < 1e-5, "uniform n_H with varying X_H: worst {worst:.3e} dex");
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

    #[test]
    fn r8_clipmap_invalid_resolution_bounds_and_zero_size() {
        let snap = make_mixed_fine_coarse_snapshot();

        // resolution 0 clamps to 16; oversized resolution clamps to 256 (fast empty-snapshot path).
        let low = AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 20.0, 0, VolumeField::NH, None);
        assert_eq!(low.resolution, 16);
        assert_eq!(low.values.len(), 16 * 16 * 16);
        assert_eq!(low.quantized_u8.len(), 16 * 16 * 16);

        let mut empty_snap = uniform_snapshot(1);
        empty_snap.x_kpc.clear();
        empty_snap.y_kpc.clear();
        empty_snap.z_kpc.clear();
        let high = AdaptiveClipmapBrick::build(
            &empty_snap,
            None,
            [0.0; 3],
            20.0,
            512,
            VolumeField::NH,
            None,
        );
        assert_eq!(high.resolution, 256);
        assert_eq!(high.active_cells_used, 0);
        assert_eq!(high.non_empty_voxels, 0);
        assert_eq!(high.values.len(), 256 * 256 * 256);
        assert_eq!(high.quantized_u8.len(), 256 * 256 * 256);
        assert_eq!((high.min_val, high.max_val), (0.0, 1.0));

        // Truncated/mismatched snapshot columns do not panic.
        let mut trunc = uniform_snapshot(4);
        trunc.temp_k.truncate(2);
        let trunc_brick =
            AdaptiveClipmapBrick::build(&trunc, None, [0.0; 3], 5.0, 16, VolumeField::T, None);
        assert!(trunc_brick.active_cells_used <= 2);

        // Zero, negative, non-finite, and overflowing clip bounds return empty bricks safely.
        for bad_hw in [
            0.0,
            -0.0,
            -10.0,
            f64::NAN,
            f64::INFINITY,
            f64::NEG_INFINITY,
            1e308,
        ] {
            let b = AdaptiveClipmapBrick::build(
                &snap,
                None,
                [0.0; 3],
                bad_hw,
                16,
                VolumeField::NH,
                None,
            );
            assert_eq!(b.active_cells_used, 0, "bad_hw={bad_hw}");
            assert_eq!(b.non_empty_voxels, 0, "bad_hw={bad_hw}");
            assert!(b.values.iter().all(|v| v.is_nan()), "bad_hw={bad_hw}");
            assert!(b.quantized_u8.iter().all(|&q| q == 0), "bad_hw={bad_hw}");
            assert!(b.half_size_kpc.is_finite(), "bad_hw={bad_hw}");
            assert!(b.voxel_size_kpc.is_finite(), "bad_hw={bad_hw}");
            assert_eq!((b.min_val, b.max_val), (0.0, 1.0), "bad_hw={bad_hw}");
        }

        // Out-of-range sample_voxel returns NaN without panicking or aliasing rows.
        assert!(low.sample_voxel(16, 0, 0).is_nan());
        assert!(low.sample_voxel(0, 16, 0).is_nan());
        assert!(low.sample_voxel(0, 0, 16).is_nan());
        assert!(low.sample_voxel(usize::MAX, usize::MAX, usize::MAX).is_nan());
        assert_eq!(low.memory_bytes(), low.values.len() * 4 + low.quantized_u8.len());
    }

    #[test]
    fn r8_clipmap_nonfinite_camera_origin_and_hysteresis() {
        let snap = make_mixed_fine_coarse_snapshot();
        let hyst = ClipmapHysteresis::default();

        // Non-finite centers and center ± half_size overflow return empty bricks.
        for (center, hw) in [
            ([f64::NAN, 0.0, 0.0], 20.0),
            ([0.0, f64::INFINITY, 0.0], 20.0),
            ([0.0, 0.0, f64::NEG_INFINITY], 20.0),
            ([-1e308, 0.0, 0.0], 1e308),
        ] {
            let b =
                AdaptiveClipmapBrick::build(&snap, None, center, hw, 16, VolumeField::NH, None);
            assert_eq!(b.active_cells_used, 0);
            assert_eq!(b.non_empty_voxels, 0);
            assert!(b.values.iter().all(|v| v.is_nan()));
            assert!(b.quantized_u8.iter().all(|&q| q == 0));
        }

        // Non-finite redshift sanitizes cleanly without poisoning voxel values.
        let z_nan = AdaptiveClipmapBrick::build(
            &snap,
            None,
            [0.0; 3],
            25.0,
            16,
            VolumeField::NH,
            Some(f64::NAN),
        );
        let z_inf = AdaptiveClipmapBrick::build(
            &snap,
            None,
            [0.0; 3],
            25.0,
            16,
            VolumeField::NH,
            Some(f64::INFINITY),
        );
        assert!(z_nan.non_empty_voxels > 0);
        assert_eq!(z_nan.non_empty_voxels, z_inf.non_empty_voxels);

        // Hysteresis returns true for non-finite inputs and handles extreme finite half-size.
        assert!(hyst.needs_rebuild([f64::NAN, 0.0, 0.0], 10.0, [0.0; 3], 10.0));
        assert!(hyst.needs_rebuild([0.0; 3], 10.0, [0.0, f64::INFINITY, 0.0], 10.0));
        assert!(hyst.needs_rebuild([0.0; 3], f64::NAN, [0.0; 3], 10.0));
        assert!(hyst.needs_rebuild([0.0; 3], 10.0, [0.0; 3], f64::INFINITY));
        assert!(!hyst.needs_rebuild([0.0; 3], 1e200, [0.0; 3], 1e200));
        let nan_hyst = ClipmapHysteresis {
            pan_threshold_frac: f64::NAN,
            zoom_ratio_threshold: f64::NAN,
        };
        assert!(nan_hyst.needs_rebuild([0.0; 3], 10.0, [0.0; 3], 10.0));

        // update_if_needed refuses to overwrite cached bricks/cascades with invalid requests.
        let mut brick =
            AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 25.0, 16, VolumeField::NH, None);
        let before = brick.values.clone();
        assert!(!brick.update_if_needed(&snap, None, [f64::NAN, 0.0, 0.0], 25.0, &hyst, None));
        assert!(!brick.update_if_needed(&snap, None, [0.0; 3], 0.0, &hyst, None));
        assert!(!brick.update_if_needed(&snap, None, [0.0; 3], f64::INFINITY, &hyst, None));
        assert!(!brick.update_if_needed(&snap, None, [0.0; 3], 1e308, &hyst, None));
        assert!(!brick.update_if_needed(&snap, None, [-1e308, 0.0, 0.0], 1e308, &hyst, None));
        assert!(brick
            .values
            .iter()
            .zip(&before)
            .all(|(a, b)| a.to_bits() == b.to_bits()));

        let mut cascade = AdaptiveClipmapCascade::build(
            &snap,
            None,
            [0.0; 3],
            200.0,
            60.0,
            45.0,
            16,
            VolumeField::NH,
            hyst,
            None,
        );
        let cascade_before: Vec<Vec<f32>> =
            cascade.levels.iter().map(|l| l.values.clone()).collect();
        assert!(!cascade.update_if_needed(&snap, None, [f64::NAN, 0.0, 0.0], 200.0, 60.0, 45.0, None));
        assert!(!cascade.update_if_needed(&snap, None, [0.0; 3], f64::INFINITY, 60.0, 45.0, None));
        assert!(!cascade.update_if_needed(&snap, None, [0.0; 3], 200.0, f64::NAN, 45.0, None));
        assert!(!cascade.update_if_needed(&snap, None, [0.0; 3], 200.0, 60.0, f64::NAN, None));
        assert!(!cascade.update_if_needed(
            &snap,
            None,
            [-1.7e308, 0.0, 0.0],
            1e308,
            1e308,
            90.0,
            None,
        ));
        for (lvl, prev) in cascade.levels.iter().zip(&cascade_before) {
            assert!(lvl.voxel_size_kpc > 0.0);
            assert!(lvl
                .values
                .iter()
                .zip(prev)
                .all(|(a, b)| a.to_bits() == b.to_bits()));
        }

        // Positive infinite cam_dist saturates h2 directly to max_h2 regardless of small FOV.
        assert_eq!(
            AdaptiveClipmapCascade::compute_level_half_sizes(400.0, f64::INFINITY, 1.0),
            [100.0, 25.0, 6.25]
        );

        // compute_level_half_sizes always returns ordered finite positive bounds.
        for (gw, dist, fov) in [
            (f64::NAN, 80.0, 45.0),
            (f64::INFINITY, 80.0, 45.0),
            (-10.0, -5.0, f64::NAN),
            (400.0, f64::INFINITY, f64::INFINITY),
            (400.0, f64::NEG_INFINITY, f64::NEG_INFINITY),
            (0.0, 0.0, 0.0),
        ] {
            let [h2, h3, h4] = AdaptiveClipmapCascade::compute_level_half_sizes(gw, dist, fov);
            assert!(h2.is_finite() && h3.is_finite() && h4.is_finite());
            assert!(h2 > 0.0 && h2 >= h3 && h3 >= h4);
        }
    }

    #[test]
    fn r8_clipmap_malformed_cells_and_helpers() {
        // Invalid x_h, mass, nh, hsml, vol, q never yield NaN/Inf.
        for bad_xh in [0.0, -0.5, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert_eq!(cell_gas_volume_kpc3(1e5, 1e-2, bad_xh), 0.0);
            let (vol, h) = cell_volume_and_hsml_kpc(1e5, 1e-2, 2.0, bad_xh);
            assert!(vol.is_none());
            assert_eq!(h, 2.0);
        }
        assert_eq!(cell_volume_and_hsml_kpc(f32::NAN, 1e-2, f32::INFINITY, 0.76), (None, 0.0));
        assert_eq!(cell_volume_and_hsml_kpc(1e5, -1.0, -5.0, 0.76), (None, 0.0));
        assert_eq!(gas_kernel_kpc(0.0), 0.0);
        assert_eq!(gas_kernel_kpc(-1.0), 0.0);
        assert_eq!(gas_kernel_kpc(f64::NAN), 0.0);
        assert_eq!(gas_kernel_kpc(f64::INFINITY), 0.0);
        for bad_q in [-0.5, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 1.0, 2.0] {
            assert_eq!(sph_cubic_spline(bad_q), 0.0);
        }

        // Empty / zero-slice CSR buckets and invalid splat_slab calls are safe no-ops.
        let (off, idx) = build_z_buckets_csr(&[], 0);
        assert_eq!(off, vec![0]);
        assert!(idx.is_empty());
        let mut num_slab = vec![0.0_f64; 16];
        let mut den_slab = vec![0.0_f64; 16];
        let bad_cell = ActiveBrickCell {
            cid: 0,
            blended: false,
            gx: f32::NAN,
            gy: 0.0,
            gz: 0.0,
            rad_vox: f32::INFINITY,
            num: f64::INFINITY,
            den: 1.0,
            weight_scale: 1.0,
            ix0: 0,
            ix1: 3,
            iy0: 0,
            iy1: 3,
            iz0: 0,
            iz1: 3,
        };
        splat_slab(&[bad_cell], &[0, 99], 0, 4, &mut num_slab, &mut den_slab);
        splat_slab(&[], &[], 4, 4, &mut num_slab, &mut den_slab);
        assert!(num_slab.iter().all(|&v| v == 0.0));
        assert!(den_slab.iter().all(|&v| v == 0.0));

        // Pathological cell with hsml = 1e30 (f32::MAX-scale) and Inf/NaN fields must not poison valid gas.
        let mut snap = uniform_snapshot(4);
        snap.nh_cm3[0] = 1e-2;
        snap.hsml_kpc[0] = 8.0;
        snap.x_kpc[1] = f32::INFINITY;
        snap.hsml_kpc[1] = f32::MAX;
        snap.nh_cm3[2] = f32::INFINITY;
        snap.hsml_kpc[2] = f32::MAX;
        snap.mass_msun[3] = f32::MAX;
        snap.nh_cm3[3] = f32::MIN_POSITIVE;
        snap.hsml_kpc[3] = f32::INFINITY;
        let b = AdaptiveClipmapBrick::build(&snap, None, [0.0; 3], 4.0, 16, VolumeField::NH, None);
        assert!(b.non_empty_voxels > 0);
        assert!(b.min_val.is_finite() && b.max_val.is_finite());
        assert!(b.values.iter().all(|v| v.is_nan() || v.is_finite()));

        // Corrupted SpatialIndex bounds fall back cleanly to full scan.
        let baseline = AdaptiveClipmapBrick::build(
            &make_mixed_fine_coarse_snapshot(),
            None,
            [0.0; 3],
            25.0,
            16,
            VolumeField::NH,
            None,
        );
        let clean_snap = make_mixed_fine_coarse_snapshot();
        let mut bad_idx = SpatialIndex::build(&clean_snap);
        bad_idx.max_kernel_kpc = f64::INFINITY;
        let with_bad_idx = AdaptiveClipmapBrick::build(
            &clean_snap,
            Some(&bad_idx),
            [0.0; 3],
            25.0,
            16,
            VolumeField::NH,
            None,
        );
        assert_eq!(with_bad_idx.active_cells_used, baseline.active_cells_used);
        assert_eq!(with_bad_idx.non_empty_voxels, baseline.non_empty_voxels);
        bad_idx.max_kernel_kpc = -1.0;
        let with_neg_idx = AdaptiveClipmapBrick::build(
            &clean_snap,
            Some(&bad_idx),
            [0.0; 3],
            25.0,
            16,
            VolumeField::NH,
            None,
        );
        assert_eq!(with_neg_idx.active_cells_used, baseline.active_cells_used);
        assert_eq!(with_neg_idx.non_empty_voxels, baseline.non_empty_voxels);
    }
}
