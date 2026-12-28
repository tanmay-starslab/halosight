//! Multi-Core KD-Tree / Voronoi-Cell Native 3D Ray Caster.
//!
//! Uses `kiddo::ImmutableKdTree<f32, 3>` + `rayon` to trace arbitrary 3D sightlines
//! directly through 10^5--10^7 unstructured gas cells in < 30 ms, returning exact per-cell
//! `(s_kpc, dl_kpc, v_los_kms, nH_cm3, T_K, Z_Zsun)` and all 16 ion number densities.

use crate::cosmology::FlatLcdmCosmology;
use crate::ionization::NUM_IONS;
use crate::kernel_ray::{EstimatorRecord, KernelIndex, PathElements, RayEstimator};
use crate::snapshot::GasSnapshot;
use kiddo::{ImmutableKdTree, SquaredEuclidean};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085677581491367e21;
const KPC_TO_PC: f64 = 1000.0;
const SIGMA_T_CM2: f64 = 6.6524587321e-25;
const K_B_ERG_K: f64 = 1.380649e-16;
const ME_C2_ERG: f64 = 8.1871057769e-7;
const C_CMS: f64 = 2.99792458e10;
const T_CMB_K: f64 = 2.72548;
/// Exact Faraday rotation prefactor `e^3 / (2 pi m_e^2 c^4) * (pc * uG) = 0.8119 rad m^-2 cm^3 uG^-1 pc^-1`.
const RM_PREFACTOR: f64 = 0.8119;

/// Exact SALSA Voronoi sightline multi-messenger observables integrated in FP64
/// along exact bisector chord lengths `dl_kpc`.
#[derive(Debug, Clone, Copy, Default, Serialize, Deserialize)]
pub struct MultiMessengerIntegrals {
    /// FRB Dispersion Measure `DM = sum(n_e / (1+z) * 1000 * dl_kpc)` [pc cm^-3].
    pub dm_pc_cm3: f64,
    /// Faraday Rotation Measure `RM = 0.8119 * sum(n_e * (B · n_hat) / (1+z)^2 * 1000 * dl_kpc)` [rad m^-2].
    pub rm_rad_m2: f64,
    /// Thermal Sunyaev-Zel'dovich Compton-y parameter `y = (sigma_T / m_e c^2) * sum(n_e * k_B T * dl_cm)`.
    pub compton_y: f64,
    /// Kinetic SZ dimensionless decrement `b_kSZ = -(sigma_T / c) * sum(n_e * (v_los * 1e5) * dl_cm)`.
    pub ksz_b: f64,
    /// Kinetic SZ CMB temperature shift `Delta T_kSZ = b_kSZ * T_CMB * 1e6` [uK].
    pub ksz_dt_uk: f64,
    /// True if the snapshot carries explicit 3D magnetic field vectors `(bx_ug, by_ug, bz_ug)`.
    pub has_bfield: bool,
    /// Nominal sightline length requested by the caller [kpc].
    pub path_length_kpc: f64,
    /// Part of the sightline inside the loaded data region, `sum(dl_kpc)` [kpc].
    #[serde(default)]
    pub covered_path_kpc: f64,
}

/// Minimum cell count before switching from a single serial `ImmutableKdTree` to a
/// rayon-parallel spatially partitioned KD-tree forest.
const PARALLEL_KD_MIN_POINTS: usize = 16_384;
/// Maximum number of spatial KD shards (power of 2; keeps build parallel while
/// minimizing shard-boundary overlap during ray-casting).
const MAX_KD_SHARDS: usize = 8;

struct KdShard {
    aabb_min: [f32; 3],
    aabb_max: [f32; 3],
    tree: ImmutableKdTree<f32, 3>,
    /// Original snapshot cell index for each local index inside `tree`.
    orig_ids: Vec<u32>,
}

enum KdBackend {
    Single(ImmutableKdTree<f32, 3>),
    Partitioned(Vec<KdShard>),
}

#[inline]
fn aabb_dist2(q: [f32; 3], min: [f32; 3], max: [f32; 3]) -> f32 {
    let mut d2 = 0.0_f32;
    for a in 0..3 {
        let d = if q[a] < min[a] {
            min[a] - q[a]
        } else if q[a] > max[a] {
            q[a] - max[a]
        } else {
            0.0
        };
        d2 += d * d;
    }
    d2
}

/// Recursively partition `entries` along the longest AABB axis into `2^depth` balanced
/// spatial shards and build each shard's `ImmutableKdTree` in parallel via `rayon::join`.
fn build_kd_shards(entries: &mut [([f32; 3], u32)], depth: u32) -> Vec<KdShard> {
    if depth == 0 || entries.len() <= 1 {
        // Sort by original cell ID so local tree indices preserve original ID order,
        // allowing `best_n_within(..., 1)` to break exact distance ties identically to `Single`.
        entries.sort_unstable_by_key(|e| e.1);
        let mut aabb_min = [f32::INFINITY; 3];
        let mut aabb_max = [f32::NEG_INFINITY; 3];
        let mut pts = Vec::with_capacity(entries.len());
        let mut orig_ids = Vec::with_capacity(entries.len());
        for &(p, id) in entries.iter() {
            for a in 0..3 {
                aabb_min[a] = aabb_min[a].min(p[a]);
                aabb_max[a] = aabb_max[a].max(p[a]);
            }
            pts.push(p);
            orig_ids.push(id);
        }
        let tree = ImmutableKdTree::new_from_slice(&pts).expect("kd-tree build");
        return vec![KdShard {
            aabb_min,
            aabb_max,
            tree,
            orig_ids,
        }];
    }

    let mut min = [f32::INFINITY; 3];
    let mut max = [f32::NEG_INFINITY; 3];
    for &(p, _) in entries.iter() {
        for a in 0..3 {
            min[a] = min[a].min(p[a]);
            max[a] = max[a].max(p[a]);
        }
    }
    let ext = [max[0] - min[0], max[1] - min[1], max[2] - min[2]];
    let axis = if ext[1] > ext[0] && ext[1] >= ext[2] {
        1
    } else if ext[2] > ext[0] && ext[2] > ext[1] {
        2
    } else {
        0
    };

    let mid = entries.len() / 2;
    entries.select_nth_unstable_by(mid, |a, b| {
        a.0[axis].total_cmp(&b.0[axis]).then_with(|| a.1.cmp(&b.1))
    });
    let (left, right) = entries.split_at_mut(mid);
    let (mut l_shards, r_shards) = rayon::join(
        || build_kd_shards(left, depth - 1),
        || build_kd_shards(right, depth - 1),
    );
    l_shards.extend(r_shards);
    l_shards
}

/// Spatial KD-tree index over all unstructured gas cell centroids in a [`GasSnapshot`].
pub struct SpatialIndex {
    tree: KdBackend,
    pub max_hsml_kpc: f32,
    /// Upper bound on the clipmap/volume deposit kernel radius `max(2 r_eq, hsml)` over all cells [kpc].
    /// Culling with `max_hsml_kpc` alone drops large diffuse cells whose `2 r_eq` exceeds `hsml`.
    pub max_kernel_kpc: f64,
    pub num_cells: usize,
    pub build_ms: f64,
    /// `GasSnapshot::effective_center_kpc()` resolved once at build, reused by every ray.
    pub center_kpc: [f64; 3],
    /// Tight centroid AABB over all cell seeds (without support padding).
    seed_min: [f64; 3],
    seed_max: [f64; 3],
    /// Data support: cell AABB padded by each cell's `max(hsml_kpc, r_eq)` ...
    support_min: [f64; 3],
    support_max: [f64; 3],
    /// ... intersected with the bounding sphere about its midpoint (tight for spherical cutouts).
    support_center: [f64; 3],
    support_radius: f64,
    /// Support spheres of the particles' kernels, or the boxes of cubic grid cells, when the snapshot
    /// records either.
    kernel: Option<KernelIndex>,
}

/// The data-dependent extents of a [`SpatialIndex`] (see [`SpatialIndex::support`]).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IndexSupport {
    pub support_min: [f64; 3],
    pub support_max: [f64; 3],
    pub support_center: [f64; 3],
    pub support_radius: f64,
    pub center_kpc: [f64; 3],
    pub max_hsml_kpc: f32,
    pub max_kernel_kpc: f64,
}

/// Cell half-size used to pad the data support past the outermost seeds.
/// Includes the Voronoi equivalent sphere radius `r_eq = 0.5 * gas_kernel_kpc(vol)` so
/// diffuse outer cells whose `r_eq >> hsml_kpc` are not clipped prematurely, capped at
/// `max_r_eq_cap` (half the box size when known for multi-cell snapshots) so unphysical
/// ultra-low-density dummy cells cannot inflate support past the entire domain.
#[inline]
fn support_pad(hsml: f32, vol_kpc3: f64, max_r_eq_cap: f64) -> f64 {
    let h = if hsml.is_finite() {
        (hsml as f64).max(0.05)
    } else {
        0.05
    };
    let r_eq = 0.5 * crate::clipmap::gas_kernel_kpc(vol_kpc3);
    if r_eq.is_finite() {
        h.max(r_eq.min(max_r_eq_cap))
    } else {
        h
    }
}

/// Compute `(h_floor_kpc, delta_min_kpc, delta_max_kpc)` for adaptive Voronoi bisector
/// ray-marching forward probe steps.
///
/// For galaxy/CGM/ICM boxes (`box_size_kpc >= 1.0`, or unset non-finite / non-positive box
/// sizes), returns the legacy `(0.05, 1e-3, 15.0)` kpc constants bit-for-bit unchanged.
///
/// For sub-kpc ISM/molecular-cloud boxes (`0.0 < box_size_kpc < 1.0`), scales probe bounds
/// linearly with `box_size_kpc` using empirically calibrated heuristic factors `(1e-4, 1e-5,
/// 0.25)` paired with the `0.8 * h_i` Voronoi probe-and-bisect rule so dense clumps are not
/// skipped in a single probe step while staying above floating-point underflow (motivated by
/// cell-resolution / optical-depth adaptive stepping; e.g., Rybicki & Lightman 1979; Harries 2015).
/// On a `0.002 kpc` (`2 pc`) box such as `bundle_dhandha_m57_s1000` (median `hsml = 8.91e-6 kpc`,
/// min `hsml = 2.54e-7 kpc`), this yields `(2.0e-7, 2.0e-8, 5.0e-4)` kpc.
#[inline]
fn voronoi_probe_step_bounds(box_size_kpc: f64) -> (f64, f64, f64) {
    if box_size_kpc.is_finite() && box_size_kpc > 0.0 && box_size_kpc < 1.0 {
        let h_floor = (box_size_kpc * 1e-4).max(1e-12);
        let delta_min = (box_size_kpc * 1e-5).max(1e-12);
        let delta_max = (box_size_kpc * 0.25).min(15.0).max(delta_min);
        (h_floor, delta_min, delta_max)
    } else {
        (0.05, 1e-3, 15.0)
    }
}

impl SpatialIndex {
    /// Build an immutable KD-tree over all cells in the snapshot.
    ///
    /// For snapshots with at least `PARALLEL_KD_MIN_POINTS` cells, recursively partitions
    /// cells along the longest AABB axis into balanced spatial shards and builds each
    /// shard's `ImmutableKdTree` in parallel with `rayon`.
    pub fn build(snapshot: &GasSnapshot) -> Self {
        Self::build_inner(snapshot, true)
    }

    /// Build a single-tree serial `ImmutableKdTree` (used by parity and benchmark tests
    /// to compare against the parallel partitioned build).
    #[doc(hidden)]
    pub fn build_serial_for_parity(snapshot: &GasSnapshot) -> Self {
        Self::build_inner(snapshot, false)
    }

    fn build_inner(snapshot: &GasSnapshot, allow_parallel: bool) -> Self {
        let t0 = Instant::now();
        let n = snapshot.len();
        let use_parallel =
            allow_parallel && n >= PARALLEL_KD_MIN_POINTS && n <= u32::MAX as usize;
        let max_r_eq_cap = if n > 1
            && snapshot.meta.box_size_kpc.is_finite()
            && snapshot.meta.box_size_kpc > 0.0
        {
            0.5 * snapshot.meta.box_size_kpc
        } else {
            f64::INFINITY
        };

        let (max_hsml, max_gas_vol, seed_min, seed_max, support_min, support_max) = if use_parallel {
            (0..n)
                .into_par_iter()
                .fold(
                    || {
                        (
                            0.0_f32,
                            0.0_f64,
                            [f64::INFINITY; 3],
                            [f64::NEG_INFINITY; 3],
                            [f64::INFINITY; 3],
                            [f64::NEG_INFINITY; 3],
                        )
                    },
                    |(mut mh, mut mv, mut cmin, mut cmax, mut smin, mut smax), i| {
                        let p = [snapshot.x_kpc[i], snapshot.y_kpc[i], snapshot.z_kpc[i]];
                        if snapshot.hsml_kpc[i] > mh {
                            mh = snapshot.hsml_kpc[i];
                        }
                        let vol = crate::clipmap::cell_gas_volume_kpc3(
                            snapshot.mass_msun[i],
                            snapshot.nh_cm3[i],
                            snapshot.cell_x_h(i),
                        );
                        mv = mv.max(vol);
                        let h = support_pad(snapshot.hsml_kpc[i], vol, max_r_eq_cap);
                        for a in 0..3 {
                            let pa = p[a] as f64;
                            cmin[a] = cmin[a].min(pa);
                            cmax[a] = cmax[a].max(pa);
                            smin[a] = smin[a].min(pa - h);
                            smax[a] = smax[a].max(pa + h);
                        }
                        (mh, mv, cmin, cmax, smin, smax)
                    },
                )
                .reduce(
                    || {
                        (
                            0.0_f32,
                            0.0_f64,
                            [f64::INFINITY; 3],
                            [f64::NEG_INFINITY; 3],
                            [f64::INFINITY; 3],
                            [f64::NEG_INFINITY; 3],
                        )
                    },
                    |a, b| {
                        (
                            a.0.max(b.0),
                            a.1.max(b.1),
                            [a.2[0].min(b.2[0]), a.2[1].min(b.2[1]), a.2[2].min(b.2[2])],
                            [a.3[0].max(b.3[0]), a.3[1].max(b.3[1]), a.3[2].max(b.3[2])],
                            [a.4[0].min(b.4[0]), a.4[1].min(b.4[1]), a.4[2].min(b.4[2])],
                            [a.5[0].max(b.5[0]), a.5[1].max(b.5[1]), a.5[2].max(b.5[2])],
                        )
                    },
                )
        } else {
            let mut mh = 0.0_f32;
            let mut mv = 0.0_f64;
            let mut cmin = [f64::INFINITY; 3];
            let mut cmax = [f64::NEG_INFINITY; 3];
            let mut smin = [f64::INFINITY; 3];
            let mut smax = [f64::NEG_INFINITY; 3];
            for i in 0..n {
                let p = [snapshot.x_kpc[i], snapshot.y_kpc[i], snapshot.z_kpc[i]];
                if snapshot.hsml_kpc[i] > mh {
                    mh = snapshot.hsml_kpc[i];
                }
                let vol = crate::clipmap::cell_gas_volume_kpc3(
                    snapshot.mass_msun[i],
                    snapshot.nh_cm3[i],
                    snapshot.cell_x_h(i),
                );
                mv = mv.max(vol);
                let h = support_pad(snapshot.hsml_kpc[i], vol, max_r_eq_cap);
                for a in 0..3 {
                    let pa = p[a] as f64;
                    cmin[a] = cmin[a].min(pa);
                    cmax[a] = cmax[a].max(pa);
                    smin[a] = smin[a].min(pa - h);
                    smax[a] = smax[a].max(pa + h);
                }
            }
            (mh, mv, cmin, cmax, smin, smax)
        };

        let support_center: [f64; 3] = if n == 0 {
            [0.0; 3]
        } else {
            std::array::from_fn(|a| 0.5 * (support_min[a] + support_max[a]))
        };

        let (support_radius, tree) = if use_parallel {
            let target_shards = (n / PARALLEL_KD_MIN_POINTS).clamp(2, MAX_KD_SHARDS);
            let depth = target_shards.ilog2().min(3);
            let mut entries: Vec<([f32; 3], u32)> = (0..n)
                .into_par_iter()
                .map(|i| {
                    (
                        [snapshot.x_kpc[i], snapshot.y_kpc[i], snapshot.z_kpc[i]],
                        i as u32,
                    )
                })
                .collect();
            let (sr, shards) = rayon::join(
                || {
                    (0..n)
                        .into_par_iter()
                        .map(|i| {
                            let dx = snapshot.x_kpc[i] as f64 - support_center[0];
                            let dy = snapshot.y_kpc[i] as f64 - support_center[1];
                            let dz = snapshot.z_kpc[i] as f64 - support_center[2];
                            let vol = crate::clipmap::cell_gas_volume_kpc3(
                                snapshot.mass_msun[i],
                                snapshot.nh_cm3[i],
                                snapshot.cell_x_h(i),
                            );
                            (dx * dx + dy * dy + dz * dz).sqrt()
                                + support_pad(snapshot.hsml_kpc[i], vol, max_r_eq_cap)
                        })
                        .reduce(|| 0.0_f64, f64::max)
                },
                || build_kd_shards(&mut entries, depth),
            );
            (sr, KdBackend::Partitioned(shards))
        } else {
            let mut points: Vec<[f32; 3]> = Vec::with_capacity(n);
            for i in 0..n {
                points.push([snapshot.x_kpc[i], snapshot.y_kpc[i], snapshot.z_kpc[i]]);
            }
            let sr = points
                .iter()
                .enumerate()
                .map(|(i, p)| {
                    let d2: f64 = (0..3)
                        .map(|a| (p[a] as f64 - support_center[a]).powi(2))
                        .sum();
                    let vol = crate::clipmap::cell_gas_volume_kpc3(
                        snapshot.mass_msun[i],
                        snapshot.nh_cm3[i],
                        snapshot.cell_x_h(i),
                    );
                    d2.sqrt() + support_pad(snapshot.hsml_kpc[i], vol, max_r_eq_cap)
                })
                .fold(0.0_f64, f64::max);
            (sr, KdBackend::Single(ImmutableKdTree::new_from_slice(&points).expect("kd-tree build")))
        };

        let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
        Self {
            tree,
            max_hsml_kpc: max_hsml,
            max_kernel_kpc: (max_hsml as f64).max(crate::clipmap::gas_kernel_kpc(max_gas_vol)),
            num_cells: n,
            build_ms,
            seed_min,
            seed_max,
            support_min,
            support_max,
            support_center,
            support_radius,
            center_kpc: snapshot.effective_center_kpc(),
            kernel: KernelIndex::build(snapshot),
        }
    }

    /// Data-dependent extents (ray clipping support, halo centre, size bounds) of this index.
    pub fn support(&self) -> IndexSupport {
        IndexSupport {
            support_min: self.support_min,
            support_max: self.support_max,
            support_center: self.support_center,
            support_radius: self.support_radius,
            center_kpc: self.center_kpc,
            max_hsml_kpc: self.max_hsml_kpc,
            max_kernel_kpc: self.max_kernel_kpc,
        }
    }

    /// Replace the data-dependent extents. A bricked subset index uses this to inherit the
    /// support of the full snapshot, so ray clipping is identical to the full-bundle trace.
    pub fn set_support(&mut self, s: &IndexSupport) {
        self.support_min = s.support_min;
        self.support_max = s.support_max;
        self.support_center = s.support_center;
        self.support_radius = s.support_radius;
        self.center_kpc = s.center_kpc;
        self.max_hsml_kpc = s.max_hsml_kpc;
        self.max_kernel_kpc = s.max_kernel_kpc;
    }

    /// Number of spatial KD shards in this index (1 for single-tree builds).
    #[inline]
    pub fn shard_count(&self) -> usize {
        match &self.tree {
            KdBackend::Single(_) => 1,
            KdBackend::Partitioned(shards) => shards.len(),
        }
    }

    /// Clip the ray interval `[0, length_kpc]` to the loaded data support. Returns `None` when
    /// the ray misses the data, so path outside the cutout is never booked to its boundary cells.
    /// `dir` must be unit length (the ray-sphere quadratic and `length_kpc` assume it).
    pub fn clip_to_support(
        &self,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
    ) -> Option<(f64, f64)> {
        let (box_t0, box_t1) =
            crate::voronoi_render::intersect_aabb(origin, dir, self.support_min, self.support_max)?;
        // Ray-sphere intersection with unit `dir`.
        let oc: [f64; 3] = std::array::from_fn(|a| origin[a] - self.support_center[a]);
        let b = oc[0] * dir[0] + oc[1] * dir[1] + oc[2] * dir[2];
        let c = oc[0] * oc[0] + oc[1] * oc[1] + oc[2] * oc[2] - self.support_radius.powi(2);
        let disc = b * b - c;
        if disc.is_nan() || disc <= 0.0 {
            return None;
        }
        let sq = disc.sqrt();
        let t0 = box_t0.max(-b - sq).max(0.0);
        let t1 = box_t1.min(-b + sq).min(length_kpc);
        (t1 > t0).then_some((t0, t1))
    }

    /// Run `trace` on the part of the ray inside the data support, keeping `s` in the
    /// original ray coordinate.
    fn trace_clipped(
        &self,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        trace: impl FnOnce([f64; 3], f64) -> Vec<(usize, f64, f64)>,
    ) -> Vec<(usize, f64, f64)> {
        let Some((t0, t1)) = self.clip_to_support(origin, dir, length_kpc) else {
            return Vec::new();
        };
        let start: [f64; 3] = std::array::from_fn(|a| origin[a] + dir[a] * t0);
        let mut segments = trace(start, t1 - t0);
        for seg in &mut segments {
            seg.1 += t0;
        }
        segments
    }

    /// Find the nearest Voronoi/gas cell index to a 3D point `[x, y, z]` in kpc.
    ///
    /// Returns `None` if the index is empty or `point_kpc` contains non-finite coordinates.
    /// Exact squared-distance ties are broken deterministically by smallest original cell ID
    /// across both single-tree and partitioned-shard backends.
    #[inline]
    pub fn nearest_cell(&self, point_kpc: [f32; 3]) -> Option<(usize, f32)> {
        if self.num_cells == 0 || !point_kpc.iter().all(|v| v.is_finite()) {
            return None;
        }
        let one = std::num::NonZeroUsize::MIN;
        match &self.tree {
            KdBackend::Single(tree) => {
                let nn = tree.query(&point_kpc).nearest_one::<SquaredEuclidean<f32>>().execute();
                let mut best_id = nn.item as usize;
                if best_id != 0 {
                    if let Some(tied) = tree
                        .query(&point_kpc)
.best_n_within::<SquaredEuclidean<f32>>(nn.distance, one)
.execute()
                        .into_iter()
                        .next()
                    {
                        best_id = best_id.min(tied.item as usize);
                    }
                }
                Some((best_id, nn.distance.sqrt()))
            }
            KdBackend::Partitioned(shards) => {
                let ns = shards.len();
                let mut dists = [0.0_f32; MAX_KD_SHARDS];
                let mut closest_idx = 0usize;
                let mut closest_d2 = f32::INFINITY;
                for (i, s) in shards.iter().enumerate() {
                    let d2 = aabb_dist2(point_kpc, s.aabb_min, s.aabb_max);
                    dists[i] = d2;
                    if d2 < closest_d2 {
                        closest_d2 = d2;
                        closest_idx = i;
                    }
                }
                let first = &shards[closest_idx];
                let nn0 = first.tree.query(&point_kpc).nearest_one::<SquaredEuclidean<f32>>().execute();
                let mut best_dist2 = nn0.distance;
                let mut best_id = first.orig_ids[nn0.item as usize] as usize;

                for i in 0..ns {
                    if i == closest_idx || dists[i] > best_dist2 {
                        continue;
                    }
                    let shard = &shards[i];
                    let nn = shard.tree.query(&point_kpc).nearest_one::<SquaredEuclidean<f32>>().execute();
                    let orig = shard.orig_ids[nn.item as usize] as usize;
                    if nn.distance < best_dist2 || (nn.distance == best_dist2 && orig < best_id) {
                        best_dist2 = nn.distance;
                        best_id = orig;
                    }
                }
                if best_id != 0 {
                    for i in 0..ns {
                        if dists[i] > best_dist2 {
                            continue;
                        }
                        let shard = &shards[i];
                        if let Some(tied) = shard
                            .tree
                            .query(&point_kpc)
.best_n_within::<SquaredEuclidean<f32>>(best_dist2, one)
.execute()
                            .into_iter()
                            .next()
                        {
                            let orig = shard.orig_ids[tied.item as usize] as usize;
                            if orig < best_id {
                                best_id = orig;
                            }
                        }
                    }
                }
                Some((best_id, best_dist2.sqrt()))
            }
        }
    }

    /// Find the `k` nearest Voronoi/gas cells `(index, distance_kpc)` to `point_kpc`.
    #[inline]
    pub fn nearest_k(&self, point_kpc: [f32; 3], k: usize) -> Vec<(usize, f32)> {
        let mut out = Vec::with_capacity(k.min(self.num_cells));
        self.nearest_k_into(point_kpc, k, &mut out);
        out
    }

    /// Find the `k` nearest Voronoi/gas cells `(index, distance_kpc)` to `point_kpc`,
    /// writing into a caller-supplied scratch buffer to avoid per-query output allocations.
    #[inline]
    pub fn nearest_k_into(
        &self,
        point_kpc: [f32; 3],
        k: usize,
        out: &mut Vec<(usize, f32)>,
    ) {
        out.clear();
        if self.num_cells == 0 || !point_kpc.iter().all(|v| v.is_finite()) {
            return;
        }
        let qty = k.min(self.num_cells);
        let Some(nz) = std::num::NonZeroUsize::new(qty) else {
            return;
        };
        match &self.tree {
            KdBackend::Single(tree) => {
                out.extend(
                    tree.query(&point_kpc).nearest_n::<SquaredEuclidean<f32>>(nz).execute()
                        .into_iter()
                        .map(|nn| (nn.item as usize, nn.distance.sqrt())),
                );
            }
            KdBackend::Partitioned(shards) => {
                thread_local! {
                    static NEAREST_K_SCRATCH: std::cell::RefCell<Vec<(f32, usize)>> =
                        const { std::cell::RefCell::new(Vec::new()) };
                }
                let ns = shards.len();
                let mut order = [(0.0_f32, 0usize); MAX_KD_SHARDS];
                for (i, s) in shards.iter().enumerate() {
                    order[i] = (aabb_dist2(point_kpc, s.aabb_min, s.aabb_max), i);
                }
                order[..ns].sort_unstable_by(|a, b| a.0.total_cmp(&b.0));

                NEAREST_K_SCRATCH.with(|cell| {
                    let mut best = cell.borrow_mut();
                    best.clear();
                    if best.capacity() < qty * 2 {
                        best.reserve(qty * 2);
                    }
                    let mut threshold = f32::INFINITY;
                    let mut is_sorted = true;
                    for &(shard_d2, si) in &order[..ns] {
                        if shard_d2 > threshold {
                            break;
                        }
                        let shard = &shards[si];
                        let Some(nz_shard) =
                            std::num::NonZeroUsize::new(qty.min(shard.orig_ids.len()))
                        else {
                            continue;
                        };
                        let prev_len = best.len();
                        for nn in shard.tree.query(&point_kpc).nearest_n::<SquaredEuclidean<f32>>(nz_shard).execute() {
                            let orig = shard.orig_ids[nn.item as usize] as usize;
                            if best.len() < qty || nn.distance <= threshold {
                                best.push((nn.distance, orig));
                            }
                        }
                        if best.len() != prev_len {
                            is_sorted = false;
                        }
                        if best.len() > qty {
                            best.sort_unstable_by(|a, b| {
                                a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1))
                            });
                            best.truncate(qty);
                            threshold = best[qty - 1].0;
                            is_sorted = true;
                        } else if best.len() == qty && !is_sorted {
                            best.sort_unstable_by(|a, b| {
                                a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1))
                            });
                            threshold = best[qty - 1].0;
                            is_sorted = true;
                        }
                    }
                    if !is_sorted {
                        best.sort_unstable_by(|a, b| {
                            a.0.total_cmp(&b.0).then_with(|| a.1.cmp(&b.1))
                        });
                    }
                    out.extend(best.drain(..).map(|(d2, id)| (id, d2.sqrt())));
                });
            }
        }
    }

    /// Return all cell indices within `radius_kpc` of `center_kpc`.
    #[inline]
    pub fn within_radius(&self, center_kpc: [f32; 3], radius_kpc: f32) -> Vec<usize> {
        if self.num_cells == 0
            || !radius_kpc.is_finite()
            || radius_kpc < 0.0
            || !center_kpc.iter().all(|v| v.is_finite())
        {
            return Vec::new();
        }
        let r2 = radius_kpc * radius_kpc;
        match &self.tree {
            KdBackend::Single(tree) => tree
                .query(&center_kpc)
.within::<SquaredEuclidean<f32>>(r2)
.unsorted()
.execute()
                .into_iter()
                .map(|nn| nn.item as usize)
                .collect(),
            KdBackend::Partitioned(shards) => {
                let mut out = Vec::new();
                for shard in shards {
                    if aabb_dist2(center_kpc, shard.aabb_min, shard.aabb_max) > r2 {
                        continue;
                    }
                    out.extend(
                        shard
                            .tree
                            .query(&center_kpc)
.within::<SquaredEuclidean<f32>>(r2)
.unsorted()
.execute()
                            .into_iter()
                            .map(|nn| shard.orig_ids[nn.item as usize] as usize),
                    );
                }
                out
            }
        }
    }
}

/// Specification of a 3D sightline through the simulation volume.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RaySpec {
    /// Starting 3D position in kpc.
    pub origin_kpc: [f64; 3],
    /// Ray direction vector (automatically normalized).
    pub direction: [f64; 3],
    /// Total path length in kpc.
    pub length_kpc: f64,
    /// Optional fixed step size in kpc. When `None` (default), uses exact SALSA Voronoi bisector stepping.
    pub step_kpc: Option<f64>,
    /// Number of parallel sample points along the ray when using uniform/high-res sampling (default 512).
    pub num_samples: Option<usize>,
    /// Cosmological redshift for PIE UV background.
    pub redshift: Option<f64>,
    /// Add the Hubble flow `H(z) (s - s_ref)` to `v_los_kms` (redshift space), with `s_ref` the
    /// closest approach to the effective snapshot centre clamped onto the ray. Off by default.
    #[serde(default)]
    pub hubble_flow: bool,
}

/// Physical and ionic state of a single gas cell segment intersected by a ray.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RayCellSample {
    /// Path coordinate along ray [kpc].
    pub s_kpc: f64,
    /// Segment path length through this cell [kpc].
    pub dl_kpc: f64,
    /// Line-of-sight velocity [km/s].
    pub v_los_kms: f64,
    /// Hydrogen number density [cm^-3].
    pub nh_cm3: f64,
    /// Gas temperature [K].
    pub temp_k: f64,
    /// Metallicity [Zsun].
    pub z_zsun: f64,
    /// Index of the Voronoi/SPH cell in the snapshot.
    pub cell_index: usize,
    /// All 16 ion number densities [cm^-3].
    pub ion_densities: [f64; NUM_IONS],
}

/// Maximum number of samples returned in [`RayCastResult::los_profile`].
pub const MAX_LOS_SAMPLES: usize = 256;
/// Maximum number of uniform steps in fixed-step ray-sampling mode (`RaySpec::step_kpc`).
pub const MAX_FIXED_STEPS: usize = 65_536;

/// Compact 1D line-of-sight physical profile sample along a ray,
/// with `s_kpc` centered at closest approach (`0.0`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LosSample {
    pub s_kpc: f64,
    pub log_nh: f64,
    pub log_t: f64,
    pub log_z: f64,
    pub v_los_kms: f64,
    /// Cumulative FRB Dispersion Measure along the ray up to this sample [pc cm^-3].
    #[serde(default)]
    pub dm_cum: f64,
    /// Cumulative Faraday Rotation Measure along the ray up to this sample [rad m^-2].
    #[serde(default)]
    pub rm_cum: f64,
    /// Cumulative thermal SZ Compton-y along the ray up to this sample (dimensionless).
    #[serde(default)]
    pub y_cum: f64,
}

/// Build a monotonically ordered 1D LOS physical profile centered at closest approach `s_ca_kpc`,
/// cleanly downsampled to at most `max_samples` points while preserving global and local
/// density (`log_nh`) and temperature (`log_t`) extrema.
fn build_los_profile(
    samples: &[RayCellSample],
    cum_mm: &[(f64, f64, f64)],
    s_ca_kpc: f64,
    max_samples: usize,
) -> Vec<LosSample> {
    if samples.is_empty() || max_samples == 0 {
        return Vec::new();
    }

    #[inline]
    fn to_los_sample(
        sample: &RayCellSample,
        cum: (f64, f64, f64),
        s_ca_kpc: f64,
    ) -> LosSample {
        let s_kpc = sample.s_kpc - s_ca_kpc;
        let log_nh = if sample.nh_cm3.is_finite() {
            sample.nh_cm3.max(1e-30).log10()
        } else {
            -30.0
        };
        let log_t = if sample.temp_k.is_finite() {
            sample.temp_k.max(1.0).log10()
        } else {
            0.0
        };
        let log_z = if sample.z_zsun.is_finite() {
            sample.z_zsun.max(1e-10).log10()
        } else {
            -10.0
        };
        let v_los_kms = if sample.v_los_kms.is_finite() {
            sample.v_los_kms
        } else {
            0.0
        };
        LosSample {
            s_kpc,
            log_nh,
            log_t,
            log_z,
            v_los_kms,
            dm_cum: cum.0,
            rm_cum: cum.1,
            y_cum: cum.2,
        }
    }

    let n = samples.len();
    if n <= max_samples {
        return samples
            .iter()
            .enumerate()
            .map(|(i, s)| {
                let cum = cum_mm.get(i).copied().unwrap_or((0.0, 0.0, 0.0));
                to_los_sample(s, cum, s_ca_kpc)
            })
            .collect();
    }

    // Reserve ray endpoints plus global density peak and temperature extrema
    let mut idx_max_nh = 0usize;
    let mut idx_min_t = 0usize;
    let mut idx_max_t = 0usize;
    for (i, s) in samples.iter().enumerate().skip(1) {
        if s.nh_cm3 > samples[idx_max_nh].nh_cm3 {
            idx_max_nh = i;
        }
        if s.temp_k < samples[idx_min_t].temp_k {
            idx_min_t = i;
        }
        if s.temp_k > samples[idx_max_t].temp_k {
            idx_max_t = i;
        }
    }

    let mut chosen: Vec<usize> = Vec::with_capacity(max_samples);
    for idx in [0usize, n - 1, idx_max_nh, idx_min_t, idx_max_t] {
        if !chosen.contains(&idx) && chosen.len() < max_samples {
            chosen.push(idx);
        }
    }

    let remaining = max_samples.saturating_sub(chosen.len());
    let inner_start = 1usize;
    let inner_end = n - 1;
    let inner_len = inner_end.saturating_sub(inner_start);

    if remaining >= 2 && inner_len > 0 {
        let num_buckets = (remaining / 2).min(inner_len);
        for b in 0..num_buckets {
            let lo = inner_start + (b * inner_len) / num_buckets;
            let hi = inner_start + ((b + 1) * inner_len) / num_buckets;
            if lo >= hi {
                continue;
            }
            let mut b_max_nh = lo;
            let mut b_min_t = lo;
            let mut b_max_t = lo;
            let mut min_t_val = samples[lo].temp_k;
            let mut max_t_val = samples[lo].temp_k;
            let mut max_nh_val = samples[lo].nh_cm3;
            let mut ln_t_sum = 0.0_f64;
            for (offset, s) in samples[lo..hi].iter().enumerate() {
                let i = lo + offset;
                if s.nh_cm3 > max_nh_val {
                    max_nh_val = s.nh_cm3;
                    b_max_nh = i;
                }
                if s.temp_k < min_t_val {
                    min_t_val = s.temp_k;
                    b_min_t = i;
                }
                if s.temp_k > max_t_val {
                    max_t_val = s.temp_k;
                    b_max_t = i;
                }
                ln_t_sum += s.temp_k.max(1.0).ln();
            }
            let mean_ln_t = ln_t_sum / ((hi - lo) as f64);
            let dev_min = (mean_ln_t - min_t_val.max(1.0).ln()).abs();
            let dev_max = (max_t_val.max(1.0).ln() - mean_ln_t).abs();
            let b_ext_t = if dev_max >= dev_min { b_max_t } else { b_min_t };

            chosen.push(b_max_nh);
            if b_ext_t != b_max_nh {
                chosen.push(b_ext_t);
            } else {
                let alt = if b_ext_t == b_min_t { b_max_t } else { b_min_t };
                if alt != b_max_nh {
                    chosen.push(alt);
                }
            }
        }
    } else if remaining == 1 && inner_len > 0 {
        chosen.push(inner_start + inner_len / 2);
    }

    chosen.sort_unstable();
    chosen.dedup();
    debug_assert!(chosen.len() <= max_samples);

    chosen
        .into_iter()
        .map(|i| {
            let cum = cum_mm.get(i).copied().unwrap_or((0.0, 0.0, 0.0));
            to_los_sample(&samples[i], cum, s_ca_kpc)
        })
        .collect()
}

/// Result of tracing a 3D ray through a native simulation snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RayCastResult {
    pub samples: Vec<RayCellSample>,
    /// Compact 1D line-of-sight physical profile (<= 256 samples, `s_kpc` centered at closest approach `0.0`).
    pub los_profile: Vec<LosSample>,
    /// Integrated column densities N_ion [cm^-2] for all 16 ions.
    pub column_densities_cm2: [f64; NUM_IONS],
    /// Total neutral+ionized hydrogen column density N_H [cm^-2].
    pub total_nh_cm2: f64,
    /// Exact SALSA Voronoi sightline multi-messenger integrals (FRB DM, Faraday RM, tSZ Compton-y, kSZ).
    #[serde(default)]
    pub multi_messenger: MultiMessengerIntegrals,
    /// Elapsed wall-clock time in milliseconds.
    pub elapsed_ms: f64,
    /// True when fixed-step sampling hit the 65,536-step cap and coarsened `step_kpc`.
    #[serde(default)]
    pub truncated: bool,
    /// Non-fatal diagnostics (e.g., fixed-step coarsening).
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// Estimator the path elements come from. With the kernel integral `dl_kpc` is the length that
    /// turns a particle's density into its column (kernels overlap, so the elements do not tile
    /// the ray) and `s_kpc` is its closest approach.
    #[serde(default)]
    pub estimator: EstimatorRecord,
}

/// Path elements that tile the ray, with their summed length.
fn with_length(segments: PathElements) -> (PathElements, f64) {
    let mut covered = 0.0_f64;
    for s in &segments {
        covered += if s.2.is_finite() && s.2 > 0.0 { s.2 } else { 0.0 };
    }
    (segments, covered)
}

impl SpatialIndex {
    /// Trace a single 3D sightline through the gas with [`RayEstimator::Auto`]: particle data that
    /// records its smoothing kernel is integrated kernel by kernel, and recorded cubic grid cells are
    /// intersected box by box (both [`crate::kernel_ray`]); every other source is traced cell by
    /// cell as follows.
    ///
    /// - When `spec.step_kpc` is `None` (default), uses **exact mesh-free Voronoi bisector
    ///   face-to-face ray-stepping** (SALSA; Nelson et al. 2025, arXiv:2510.19904, Appendix A),
    ///   with analytical cell chord lengths `dl_kpc`. A crossing can be missed only when it is about as
    ///   short as the rounding of an f32 position (docs/SIGHTLINE_ESTIMATORS.md, "Nearest cell").
    /// - When `spec.step_kpc` is `Some(ds)`, uses explicit fixed-step uniform sampling for
    ///   comparison and benchmarking.
    pub fn cast_ray(&self, snapshot: &GasSnapshot, spec: &RaySpec) -> RayCastResult {
        self.cast_ray_with_hi_model(snapshot, spec, crate::snapshot::HiModel::Snapshot)
    }

    /// Trace a single 3D sightline using an explicit [`crate::snapshot::HiModel`] (`Snapshot` or `Cloudy`).
    pub fn cast_ray_with_hi_model(
        &self,
        snapshot: &GasSnapshot,
        spec: &RaySpec,
        hi_model: crate::snapshot::HiModel,
    ) -> RayCastResult {
        self.cast_ray_with_estimator(snapshot, spec, hi_model, RayEstimator::Auto)
    }

    /// [`Self::cast_ray_with_hi_model`] with an explicit estimator. Check the request with
    /// [`EstimatorRecord::select`] first: an estimator the data cannot support is replaced by
    /// [`RayEstimator::Auto`] here, and `RayCastResult::estimator` says which one was used.
    pub fn cast_ray_with_estimator(
        &self,
        snapshot: &GasSnapshot,
        spec: &RaySpec,
        hi_model: crate::snapshot::HiModel,
        estimator: RayEstimator,
    ) -> RayCastResult {
        self.cast_ray_with_options(snapshot, spec, false, hi_model, estimator, None, true)
    }

    /// Trace a single 3D sightline, wrapping across periodic box faces when [`verified_periodic_box`]
    /// succeeds (otherwise behaving identically to [`Self::cast_ray`]).
    pub fn cast_ray_periodic(&self, snapshot: &GasSnapshot, spec: &RaySpec) -> RayCastResult {
        let hi = crate::snapshot::HiModel::Snapshot;
        self.cast_ray_with_options(snapshot, spec, true, hi, RayEstimator::Auto, None, true)
    }

    /// Resolve `requested` against what this index holds.
    pub(crate) fn resolve_estimator(
        &self,
        snapshot: &GasSnapshot,
        requested: RayEstimator,
        fixed_step: bool,
    ) -> EstimatorRecord {
        // A usable record without a tree (attached after the index was built) cannot be integrated.
        let gas = match &self.kernel {
            Some(k) => Some(&k.gas),
            None => snapshot.meta.gas_kernel.as_ref().filter(|g| !g.has_tree()),
        };
        EstimatorRecord::select(requested, gas, fixed_step)
            .or_else(|_| EstimatorRecord::select(RayEstimator::Auto, gas, fixed_step))
            .unwrap_or_default()
    }

    /// Path elements `(cell, s, dl)` of one ray under a resolved estimator, and the path length
    /// with gas. `wrap` continues the ray through the faces of a verified periodic box.
    #[allow(clippy::too_many_arguments)]
    pub(crate) fn trace(
        &self,
        snapshot: &GasSnapshot,
        estimator: &EstimatorRecord,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        wrap: bool,
        period: Option<([f64; 3], f64)>,
    ) -> (PathElements, f64) {
        let kernel = self.kernel.as_ref().filter(|_| estimator.uses_tree());
        if wrap {
            return self.trace_periodic(snapshot, kernel, origin, dir, length_kpc, period);
        }
        let Some(kernel) = kernel else {
            return with_length(self.trace_voronoi_bisector(snapshot, origin, dir, length_kpc));
        };
        // Without wrapping, the part of the ray inside a periodic box still sees the kernels that
        // reach across its faces; outside the box there is no data.
        let Some((lo, l_box)) = period else {
            return kernel.trace(snapshot, origin, dir, length_kpc, None);
        };
        let hi = lo.map(|v| v + l_box);
        let Some((t0, t1)) = crate::voronoi_render::intersect_aabb(origin, dir, lo, hi) else {
            return (Vec::new(), 0.0);
        };
        let (t0, t1) = (t0.max(0.0), t1.min(length_kpc));
        if t1 <= t0 {
            return (Vec::new(), 0.0);
        }
        let start = std::array::from_fn(|a| origin[a] + dir[a] * t0);
        let (mut hits, covered) = kernel.trace(snapshot, start, dir, t1 - t0, Some(l_box));
        hits.iter_mut().for_each(|h| h.1 += t0);
        (hits, covered)
    }

    #[allow(clippy::too_many_arguments)]
    fn cast_ray_with_options(
        &self,
        snapshot: &GasSnapshot,
        spec: &RaySpec,
        periodic: bool,
        hi_model: crate::snapshot::HiModel,
        estimator: RayEstimator,
        shared_lut: Option<&crate::ionization::FixedRedshiftCloudyLut>,
        parallel_samples: bool,
    ) -> RayCastResult {
        let t0 = Instant::now();
        let estimator = self.resolve_estimator(snapshot, estimator, spec.step_kpc.is_some());
        let has_bfield = snapshot.has_bfield();
        let d = spec.direction;
        let dir_norm_sq = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        let invalid_spec = !spec.length_kpc.is_finite()
            || spec.length_kpc <= 0.0
            || !spec.origin_kpc.iter().all(|v| v.is_finite())
            || !d.iter().all(|v| v.is_finite())
            || !dir_norm_sq.is_finite()
            || dir_norm_sq <= 1e-24
            || spec.step_kpc.is_some_and(|ds| !ds.is_finite() || ds <= 0.0)
            || spec.redshift.is_some_and(|z| !z.is_finite() || z < 0.0);
        if snapshot.is_empty() || self.num_cells == 0 || invalid_spec {
            let safe_len = if spec.length_kpc.is_finite() {
                spec.length_kpc.max(0.0)
            } else {
                0.0
            };
            return RayCastResult {
                samples: Vec::new(),
                los_profile: Vec::new(),
                column_densities_cm2: [0.0; NUM_IONS],
                total_nh_cm2: 0.0,
                multi_messenger: MultiMessengerIntegrals {
                    has_bfield,
                    path_length_kpc: safe_len,
                    ..Default::default()
                },
                elapsed_ms: 0.0,
                truncated: false,
                warnings: Vec::new(),
                estimator,
            };
        }

        let norm = dir_norm_sq.sqrt();
        let dir = [d[0] / norm, d[1] / norm, d[2] / norm];
        let z_red = match spec.redshift {
            Some(z) => z,
            None => {
                if snapshot.meta.redshift.is_finite() && snapshot.meta.redshift >= 0.0 {
                    snapshot.meta.redshift
                } else {
                    0.0
                }
            }
        };

        // Coalesced segments: (cell_idx, s_mid_kpc, dl_kpc)
        let mut truncated = false;
        let mut warnings: Vec<String> = Vec::new();
        let (coalesced, covered_path_kpc) = if let Some(ds_req) = spec.step_kpc {
            let mut fixed_truncated = false;
            let mut effective_ds = ds_req;
            let segs = self.trace_clipped(spec.origin_kpc, dir, spec.length_kpc, |o, len| {
                let (s, trunc, ds_eff) = self.trace_fixed_step(o, dir, len, ds_req);
                fixed_truncated = trunc;
                effective_ds = ds_eff;
                s
            });
            if fixed_truncated {
                truncated = true;
                warnings.push(format!(
                    "Fixed-step sampling clamped at {MAX_FIXED_STEPS} steps: requested step {ds_req:.4e} kpc coarsened to {effective_ds:.4e} kpc"
                ));
            }
            with_length(segs)
        } else {
            let period = verified_periodic_box(snapshot, self);
            self.trace(snapshot, &estimator, spec.origin_kpc, dir, spec.length_kpc, periodic, period)
        };

        // Long rays read the slice of their redshift; short ones switch to it by themselves when
        // the redshift repeats, so a ray at a redshift of its own does not pay for one.
        let owned_lut = (shared_lut.is_none() && coalesced.len() >= 512).then(|| {
            crate::ionization::FixedRedshiftCloudyLut::all_ions(
                z_red,
                crate::ionization::IonizationModel::default(),
            )
        });
        let cloudy_lut = shared_lut.or(owned_lut.as_deref());

        // Compute cell physical properties & all 16 ion densities (avoiding nested/short Rayon overhead)
        let eval_segment = |(cell_idx, s_mid, dl_kpc): (usize, f64, f64)| -> RayCellSample {
            let nh = snapshot.nh_cm3[cell_idx] as f64;
            let temp = snapshot.temp_k[cell_idx] as f64;
            let z_met = snapshot.metallicity_zsun[cell_idx] as f64;
            let vx = snapshot.vx_kms[cell_idx] as f64;
            let vy = snapshot.vy_kms[cell_idx] as f64;
            let vz = snapshot.vz_kms[cell_idx] as f64;
            let v_los = vx * dir[0] + vy * dir[1] + vz * dir[2];
            let ion_densities = snapshot.cell_ion_densities_with_hi_model(
                cell_idx,
                z_red,
                cloudy_lut,
                hi_model,
            );

            RayCellSample {
                s_kpc: s_mid,
                dl_kpc,
                v_los_kms: v_los,
                nh_cm3: nh,
                temp_k: temp,
                z_zsun: z_met,
                cell_index: cell_idx,
                ion_densities,
            }
        };
        let mut samples: Vec<RayCellSample> = if parallel_samples && coalesced.len() >= 128 {
            coalesced.into_par_iter().map(eval_segment).collect()
        } else {
            coalesced.into_iter().map(eval_segment).collect()
        };

        // Exact FP64 multi-messenger sightline integration + column densities in path order
        let inv_1pz = 1.0 / (1.0 + z_red.max(0.0));
        let inv_1pz2 = inv_1pz * inv_1pz;
        let tsz_prefactor = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K;
        let ksz_prefactor = -(SIGMA_T_CM2 / C_CMS) * 1.0e5;
        let dm_kpc_pref = inv_1pz * KPC_TO_PC;
        let rm_kpc_pref = RM_PREFACTOR * inv_1pz2 * KPC_TO_PC;
        let y_kpc_pref = tsz_prefactor * KPC_TO_CM;
        let ksz_kpc_pref = ksz_prefactor * KPC_TO_CM;

        let mut column_densities_cm2 = [0.0_f64; NUM_IONS];
        let mut total_nh_cm2 = 0.0_f64;
        let mut dm_acc = 0.0_f64;
        let mut rm_acc = 0.0_f64;
        let mut y_acc = 0.0_f64;
        let mut ksz_b_acc = 0.0_f64;
        let mut cum_mm: Vec<(f64, f64, f64)> = Vec::with_capacity(samples.len());

        for sample in &samples {
            let dl_kpc = if sample.dl_kpc.is_finite() && sample.dl_kpc > 0.0 {
                sample.dl_kpc
            } else {
                0.0
            };
            let dl_cm = dl_kpc * KPC_TO_CM;
            if sample.nh_cm3.is_finite() && sample.nh_cm3 > 0.0 {
                total_nh_cm2 += sample.nh_cm3 * dl_cm;
            }
            for (i, col) in column_densities_cm2.iter_mut().enumerate() {
                let n_ion = sample.ion_densities[i];
                if n_ion.is_finite() && n_ion > 0.0 {
                    *col += n_ion * dl_cm;
                }
            }

            let ne = snapshot.electron_density(sample.cell_index);
            let ne_dl = if ne.is_finite() && ne > 0.0 {
                ne * dl_kpc
            } else {
                0.0
            };
            dm_acc += ne_dl * dm_kpc_pref;
            if has_bfield {
                let b = snapshot.b_field_ug(sample.cell_index);
                let b_par = b[0] * dir[0] + b[1] * dir[1] + b[2] * dir[2];
                if b_par.is_finite() {
                    rm_acc += ne_dl * b_par * rm_kpc_pref;
                }
            }
            let temp_pos = if sample.temp_k.is_finite() && sample.temp_k > 0.0 {
                sample.temp_k
            } else {
                0.0
            };
            y_acc += ne_dl * temp_pos * y_kpc_pref;
            if sample.v_los_kms.is_finite() {
                ksz_b_acc += ne_dl * sample.v_los_kms * ksz_kpc_pref;
            }
            cum_mm.push((dm_acc, rm_acc, y_acc));
        }

        let multi_messenger = MultiMessengerIntegrals {
            dm_pc_cm3: dm_acc,
            rm_rad_m2: rm_acc,
            compton_y: y_acc,
            ksz_b: ksz_b_acc,
            ksz_dt_uk: ksz_b_acc * T_CMB_K * 1.0e6,
            has_bfield,
            path_length_kpc: spec.length_kpc,
            covered_path_kpc,
        };

        // Closest approach along the ray to the snapshot halo center
        let center = self.center_kpc;
        let s_ca_raw = (center[0] - spec.origin_kpc[0]) * dir[0]
            + (center[1] - spec.origin_kpc[1]) * dir[1]
            + (center[2] - spec.origin_kpc[2]) * dir[2];
        let s_ca_kpc = if s_ca_raw.is_finite() {
            s_ca_raw
        } else {
            0.5 * spec.length_kpc
        };
        if spec.hubble_flow {
            // After the kSZ sum on purpose: kSZ needs the peculiar velocity only.
            // Coordinates are physical kpc, so v_H = H(z) [km/s/kpc] * (s - s_ref), with H(z)
            // from the snapshot's own cosmology.
            let cosmo = snapshot.meta.cosmology_or_planck18();
            let h_kms_per_kpc = cosmo.h0_kms_mpc * cosmo.e_z(z_red) * 1.0e-3;
            let s_ref = s_ca_kpc.clamp(0.0, spec.length_kpc);
            for sample in &mut samples {
                sample.v_los_kms += h_kms_per_kpc * (sample.s_kpc - s_ref);
            }
        }
        let los_profile = build_los_profile(&samples, &cum_mm, s_ca_kpc, MAX_LOS_SAMPLES);

        let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
        RayCastResult {
            samples,
            los_profile,
            column_densities_cm2,
            total_nh_cm2,
            multi_messenger,
            elapsed_ms,
            truncated,
            warnings,
            estimator,
        }
    }

    /// Explicit fixed-step uniform ray-sampling mode (for comparison / benchmarking).
    /// Returns `(coalesced_segments, truncated, effective_ds_kpc)`.
    fn trace_fixed_step(
        &self,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        ds_req: f64,
    ) -> (Vec<(usize, f64, f64)>, bool, f64) {
        if self.num_cells == 0
            || !length_kpc.is_finite()
            || length_kpc <= 0.0
            || !ds_req.is_finite()
            || ds_req <= 0.0
        {
            return (Vec::new(), false, ds_req);
        }
        let ds_clamped = ds_req.max(1e-5);
        let raw_steps = (length_kpc / ds_clamped).ceil();
        let truncated = !raw_steps.is_finite() || raw_steps > MAX_FIXED_STEPS as f64;
        let n_steps = if truncated {
            MAX_FIXED_STEPS
        } else {
            (raw_steps as usize).clamp(1, MAX_FIXED_STEPS)
        };
        let ds = length_kpc / (n_steps as f64);

        let raw_hits: Vec<(usize, f64)> = (0..n_steps)
            .into_par_iter()
            .filter_map(|k| {
                let s = (k as f64 + 0.5) * ds;
                let px = (origin[0] + dir[0] * s) as f32;
                let py = (origin[1] + dir[1] * s) as f32;
                let pz = (origin[2] + dir[2] * s) as f32;
                let (cell_idx, _dist) = self.nearest_cell([px, py, pz])?;
                Some((cell_idx, s))
            })
            .collect();

        let mut coalesced: Vec<(usize, f64, f64)> = Vec::with_capacity(raw_hits.len() / 2 + 1);
        for (cell_idx, s) in raw_hits {
            if let Some(last) = coalesced.last_mut() {
                if last.0 == cell_idx {
                    last.2 += ds;
                    continue;
                }
            }
            coalesced.push((cell_idx, s - 0.5 * ds, ds));
        }
        // Convert (cell_idx, s_start, dl) -> (cell_idx, s_mid, dl)
        for seg in &mut coalesced {
            seg.1 += 0.5 * seg.2;
        }
        (coalesced, truncated, ds)
    }

    /// Exact mesh-free Voronoi bisector face-to-face ray-stepping (SALSA, Nelson et al. 2025,
    /// arXiv:2510.19904, Appendix A), clipped to the loaded data support.
    pub(crate) fn trace_voronoi_bisector(
        &self,
        snapshot: &GasSnapshot,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
    ) -> Vec<(usize, f64, f64)> {
        self.trace_clipped(origin, dir, length_kpc, |o, len| {
            self.trace_voronoi_bisector_unclipped(snapshot, o, dir, len, None)
        })
    }

    /// Exact Voronoi bisector ray-stepping that wraps across periodic cube faces when `period` is
    /// `Some((box_origin, l_box))` (from [`verified_periodic_box`]), and otherwise falls back to
    /// [`Self::trace_voronoi_bisector`].
    #[cfg(test)]
    pub(crate) fn trace_voronoi_bisector_periodic(
        &self,
        snapshot: &GasSnapshot,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        period: Option<([f64; 3], f64)>,
    ) -> Vec<(usize, f64, f64)> {
        self.trace_periodic(snapshot, None, origin, dir, length_kpc, period).0
    }

    /// Ray that wraps across the faces of `period`, traced with `kernel` or, without one, cell by
    /// cell. Returns the path elements and the path length with gas.
    fn trace_periodic(
        &self,
        snapshot: &GasSnapshot,
        kernel: Option<&KernelIndex>,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        period: Option<([f64; 3], f64)>,
    ) -> (PathElements, f64) {
        let Some((box_origin, l_box)) = period else {
            return match kernel {
                Some(k) => k.trace(snapshot, origin, dir, length_kpc, None),
                None => with_length(self.trace_voronoi_bisector(snapshot, origin, dir, length_kpc)),
            };
        };
        let dir_norm_sq = dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2];
        if !length_kpc.is_finite()
            || length_kpc <= 0.0
            || !l_box.is_finite()
            || l_box <= 0.0
            || !origin.iter().all(|v| v.is_finite())
            || !dir.iter().all(|v| v.is_finite())
            || !dir_norm_sq.is_finite()
            || dir_norm_sq <= 1e-24
            || !box_origin.iter().all(|&lo| lo.is_finite() && (lo + l_box).is_finite())
        {
            return (Vec::new(), 0.0);
        }
        let mut pos: [f64; 3] = std::array::from_fn(|a| {
            box_origin[a] + (origin[a] - box_origin[a]).rem_euclid(l_box)
        });
        if !pos.iter().all(|v| v.is_finite()) {
            return (Vec::new(), 0.0);
        }
        let max_wraps = (((length_kpc / l_box).ceil() as usize)
            .saturating_mul(4)
            .saturating_add(64))
        .min(MAX_COMPOUND_RAY_SLAB_SEGMENTS);
        let rem_tol = (1e-12 * length_kpc).min(1e-12);

        let mut out: Vec<(usize, f64, f64)> = Vec::new();
        let mut covered = 0.0_f64;
        let mut s_sum = 0.0_f64;
        let mut s_comp = 0.0_f64;

        for _ in 0..max_wraps {
            let remaining = (length_kpc - s_sum) - s_comp;
            if remaining <= rem_tol {
                break;
            }
            let pos_before = pos;
            let Some((seg_origin, seg_len, _seg_exit)) =
                step_periodic_slab(&mut pos, dir, box_origin, l_box, remaining)
            else {
                break;
            };
            let s_comp_before = s_comp;
            let (s_start, s_end) = neumaier_add(&mut s_sum, &mut s_comp, seg_len);
            if s_end <= s_start && pos == pos_before {
                break;
            }
            let (seg_cells, seg_covered) =
                self.trace_box_segment(snapshot, kernel, seg_origin, dir, seg_len, period);
            covered += seg_covered;
            for (cell_idx, local_s_mid, dl_kpc) in seg_cells {
                out.push((cell_idx, s_start + (s_comp_before + local_s_mid), dl_kpc));
            }
        }
        match kernel {
            Some(_) => (out, covered),
            None => with_length(out),
        }
    }

    /// One box crossing of a periodic ray. Cells tile it, so the last one absorbs the rounding of
    /// the sum; kernels that reach across a face are cut there and continue in the next crossing.
    fn trace_box_segment(
        &self,
        snapshot: &GasSnapshot,
        kernel: Option<&KernelIndex>,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        period: Option<([f64; 3], f64)>,
    ) -> (PathElements, f64) {
        if let Some(k) = kernel {
            return k.trace(snapshot, origin, dir, length_kpc, period.map(|p| p.1));
        }
        let mut seg_cells =
            self.trace_voronoi_bisector_unclipped(snapshot, origin, dir, length_kpc, period);
        let seg_sum: f64 = seg_cells.iter().map(|c| c.2).sum();
        if let Some(last) = seg_cells.last_mut() {
            let resid = length_kpc - seg_sum;
            if resid.abs() > 0.0 && resid.abs() < 1e-6 && last.2 + resid > 0.0 {
                last.2 += resid;
                last.1 += 0.5 * resid;
            }
        }
        with_length(seg_cells)
    }

    /// With `period = Some((box_origin, L))` the cell lookup also sees the periodic images of the
    /// seeds across the nearest faces, so face cells own their share of the wrapped Voronoi
    /// tessellation. Internally a cell is the key `idx + n * image` (image 0 = unshifted); the
    /// returned segments carry plain cell indices.
    fn trace_voronoi_bisector_unclipped(
        &self,
        snapshot: &GasSnapshot,
        origin: [f64; 3],
        dir: [f64; 3],
        length_kpc: f64,
        period: Option<([f64; 3], f64)>,
    ) -> Vec<(usize, f64, f64)> {
        #[inline]
        fn ray_point_f32(origin: [f64; 3], dir: [f64; 3], s: f64) -> [f32; 3] {
            [
                (origin[0] + dir[0] * s) as f32,
                (origin[1] + dir[1] * s) as f32,
                (origin[2] + dir[2] * s) as f32,
            ]
        }

        if self.num_cells == 0 || snapshot.is_empty() || !length_kpc.is_finite() || length_kpc <= 0.0 {
            return Vec::new();
        }
        let n = snapshot.len();
        // Image digit per axis: 0 -> no shift, 1 -> +L, 2 -> -L; image = d_x + 3 d_y + 9 d_z.
        let image_shift = |image: usize| -> [f64; 3] {
            let l = period.map_or(0.0, |p| p.1);
            let mut code = image;
            std::array::from_fn(|_| {
                let d = code % 3;
                code /= 3;
                match d {
                    1 => l,
                    2 => -l,
                    _ => 0.0,
                }
            })
        };
        let cell_seed = |key: usize| -> [f64; 3] {
            let idx = key % n;
            let sh = image_shift(key / n);
            [
                snapshot.x_kpc[idx] as f64 + sh[0],
                snapshot.y_kpc[idx] as f64 + sh[1],
                snapshot.z_kpc[idx] as f64 + sh[2],
            ]
        };
        // Nearest seed among the original cells and, near a face, their images across it. An image
        // can only win when the face is closer than the unshifted nearest seed; ties keep image 0.
        let nearest = |p: [f32; 3]| -> Option<(usize, f32)> {
            let (i0, d0) = self.nearest_cell(p)?;
            let Some((bo, l)) = period else {
                return Some((i0, d0));
            };
            let mut opts = [[0usize; 3]; 3];
            let mut n_opts = [1usize; 3];
            for a in 0..3 {
                let pa = p[a] as f64;
                if bo[a] + l - pa < d0 as f64 {
                    opts[a][n_opts[a]] = 1;
                    n_opts[a] += 1;
                }
                if pa - bo[a] < d0 as f64 {
                    opts[a][n_opts[a]] = 2;
                    n_opts[a] += 1;
                }
            }
            let (mut best_key, mut best_d) = (i0, d0);
            for ix in 0..n_opts[0] {
                for iy in 0..n_opts[1] {
                    for iz in 0..n_opts[2] {
                        let image = opts[0][ix] + 3 * opts[1][iy] + 9 * opts[2][iz];
                        if image == 0 {
                            continue;
                        }
                        let sh = image_shift(image);
                        let q = std::array::from_fn(|a| (p[a] as f64 - sh[a]) as f32);
                        let Some((i, d)) = self.nearest_cell(q) else {
                            continue;
                        };
                        if d < best_d {
                            best_d = d;
                            best_key = i + n * image;
                        }
                    }
                }
            }
            Some((best_key, best_d))
        };

        #[inline]
        fn bisector_intersection(
            origin: [f64; 3],
            dir: [f64; 3],
            ri: [f64; 3],
            rj: [f64; 3],
        ) -> Option<f64> {
            let dr = [rj[0] - ri[0], rj[1] - ri[1], rj[2] - ri[2]];
            let denom = dir[0] * dr[0] + dir[1] * dr[1] + dir[2] * dr[2];
            if denom <= 1e-12 {
                return None;
            }
            // Algebraically identical to 0.5*(|rj|^2 - |ri|^2) - origin·(rj - ri),
            // written via midpoint to avoid catastrophic cancellation at large coordinates.
            let mid = [
                0.5 * (ri[0] + rj[0]) - origin[0],
                0.5 * (ri[1] + rj[1]) - origin[1],
                0.5 * (ri[2] + rj[2]) - origin[2],
            ];
            let numer = mid[0] * dr[0] + mid[1] * dr[1] + mid[2] * dr[2];
            Some(numer / denom)
        }

        let mut segments: Vec<(usize, f64, f64)> = Vec::with_capacity(256);

        let mut s_entry = 0.0_f64;
        let Some((mut cell_i, _)) = nearest(ray_point_f32(origin, dir, 0.0)) else {
            return Vec::new();
        };

        // Guard against pathological degenerate inputs (e.g., identical overlapping seeds)
        let max_crossings = (snapshot.len().saturating_mul(4)).clamp(1024, 2_000_000);
        let (h_floor, delta_min, delta_max) =
            voronoi_probe_step_bounds(snapshot.meta.box_size_kpc);

        for _ in 0..max_crossings {
            if s_entry >= length_kpc {
                break;
            }
            let remaining = length_kpc - s_entry;
            if remaining <= 1e-12 {
                break;
            }

            let h_i = (snapshot.hsml_kpc[cell_i % n] as f64).max(h_floor);
            let mut delta = (0.8 * h_i).clamp(delta_min, delta_max).min(remaining);
            let mut s_safe = s_entry;

            // Step 1-3: Adaptive forward probe until we exit cell_i or reach length_kpc
            let mut cell_j = cell_i;
            let mut s_hi = length_kpc;
            loop {
                let s_probe = (s_safe + delta).min(length_kpc);
                let Some((hit, _)) = nearest(ray_point_f32(origin, dir, s_probe)) else {
                    break;
                };
                if hit != cell_i {
                    cell_j = hit;
                    s_hi = s_probe;
                    break;
                }
                if s_probe >= length_kpc - 1e-12 {
                    break;
                }
                s_safe = s_probe;
                delta = (delta * 1.6).min(length_kpc - s_safe);
            }

            // Ray stayed in cell_i all the way to length_kpc
            if cell_j == cell_i {
                let dl = length_kpc - s_entry;
                if dl > 0.0 {
                    if let Some(last) = segments.last_mut() {
                        if last.0 == cell_i {
                            last.2 += dl;
                            last.1 = s_entry + dl - 0.5 * last.2;
                        } else {
                            segments.push((cell_i, s_entry + 0.5 * dl, dl));
                        }
                    } else {
                        segments.push((cell_i, s_entry + 0.5 * dl, dl));
                    }
                }
                break;
            }

            // Step 4: Exact analytical perpendicular bisector plane intersection + intermediate cell check
            let ri = cell_seed(cell_i);
            let mut t_face = length_kpc;
            let mut next_cell = cell_j;
            let mut resolved = false;
            let mut cell_hi = cell_j;

            for _iter in 0..16 {
                let rj = cell_seed(cell_j);
                let Some(t_ij) = bisector_intersection(origin, dir, ri, rj) else {
                    // Degenerate or grazing bisector: fall through to bracketed bisection on
                    // [s_safe, s_hi] so any intermediate Voronoi cells are discovered rather
                    // than skipped by a blind epsilon jump.
                    break;
                };

                if t_ij >= length_kpc {
                    t_face = length_kpc;
                    next_cell = cell_i;
                    resolved = true;
                    break;
                }

                if t_ij <= s_entry {
                    // Already at or behind the face due to f32 rounding on entry
                    t_face = s_entry;
                    // Scale epsilon to remain strictly above f32 ULP at the face coordinates
                    // without imposing a 1.0 kpc floor that would overshoot tiny near-origin cells.
                    let px = (origin[0] + dir[0] * t_ij).abs();
                    let py = (origin[1] + dir[1] * t_ij).abs();
                    let pz = (origin[2] + dir[2] * t_ij).abs();
                    let coord_scale = px.max(py).max(pz);
                    let eps_base = (8.0 * (f32::EPSILON as f64) * coord_scale)
                        .max(f32::MIN_POSITIVE as f64);
                    let s_cap = if s_hi > s_entry {
                        s_hi.min(length_kpc)
                    } else {
                        length_kpc
                    };
                    let n_hit = nearest(ray_point_f32(
                        origin,
                        dir,
                        (s_entry + eps_base).min(s_cap),
                    ))
                    .map_or(cell_j, |(h, _)| h);
                    next_cell = if n_hit != cell_i { n_hit } else { cell_j };
                    resolved = true;
                    break;
                }

                // A cell k that the ray crosses between i and j always holds the point of the face i/j,
                // so look exactly there: a cell shorter than the distance between two lookups on the two
                // sides of the face would be missed. The faces, in f64, decide if k really comes before j.
                let k = nearest(ray_point_f32(origin, dir, t_ij)).map_or(cell_j, |(h, _)| h);
                if k != cell_i
                    && k != cell_j
                    && bisector_intersection(origin, dir, ri, cell_seed(k)).is_some_and(|t| t < t_ij)
                {
                    if t_ij < s_hi {
                        s_hi = t_ij;
                        cell_hi = k;
                    }
                    cell_j = k;
                    continue;
                }

                t_face = t_ij;
                next_cell = cell_j;
                resolved = true;
                break;
            }

            if !resolved {
                // Safe fallback for degenerate/grazing bisectors or when >16 intervening cells
                // exhaust analytical refinement: bisect the guaranteed bracket [s_lo, s_hi] where
                // cell(s_lo) == cell_i and cell(s_hi) == cell_hi != cell_i, so we never leave
                // t_face == length_kpc. Stop only when mid is no longer distinguishable from
                // s_lo/s_hi in f32 sample coordinates (or after 56 steps), so cells near the origin
                // are resolved down to that rounding, also below 1e-7 kpc.
                let mut s_lo = s_safe.max(s_entry);
                if s_hi < s_lo {
                    s_hi = s_lo;
                }
                let mut p_lo = ray_point_f32(origin, dir, s_lo);
                let mut p_hi = ray_point_f32(origin, dir, s_hi);
                for _ in 0..56 {
                    let mid = 0.5 * (s_lo + s_hi);
                    if mid <= s_lo || mid >= s_hi {
                        break;
                    }
                    let p_mid = ray_point_f32(origin, dir, mid);
                    if p_mid == p_lo || p_mid == p_hi {
                        break;
                    }
                    let Some((hit, _)) = nearest(p_mid) else {
                        break;
                    };
                    if hit == cell_i {
                        s_lo = mid;
                        p_lo = p_mid;
                    } else {
                        s_hi = mid;
                        p_hi = p_mid;
                        cell_hi = hit;
                    }
                }
                let r_hi = cell_seed(cell_hi);
                t_face = match bisector_intersection(origin, dir, ri, r_hi) {
                    Some(t_exact) if t_exact >= s_lo && t_exact <= s_hi => t_exact,
                    _ => 0.5 * (s_lo + s_hi),
                };
                // Probe just past t_face (capped at s_hi) rather than unconditionally trusting
                // cell_hi, so a narrow adjacent cell between t_face and s_hi is found.
                let px = (origin[0] + dir[0] * t_face).abs();
                let py = (origin[1] + dir[1] * t_face).abs();
                let pz = (origin[2] + dir[2] * t_face).abs();
                let coord_scale = px.max(py).max(pz);
                let eps_base = (8.0 * (f32::EPSILON as f64) * coord_scale)
                    .max(f32::MIN_POSITIVE as f64);
                let s_cap = s_hi.min(length_kpc);
                let s_plus = (t_face + eps_base).min(s_cap);
                let mut n_hit = nearest(ray_point_f32(origin, dir, s_plus))
                    .map_or(cell_hi, |(h, _)| h);
                if n_hit == cell_i {
                    let s_plus2 = (t_face + 8.0 * eps_base).min(s_cap);
                    let n2 = nearest(ray_point_f32(origin, dir, s_plus2))
                        .map_or(cell_hi, |(h, _)| h);
                    n_hit = if n2 != cell_i { n2 } else { cell_hi };
                }
                next_cell = n_hit;
            }

            let dl = (t_face - s_entry).max(0.0);
            if dl > 0.0 {
                if let Some(last) = segments.last_mut() {
                    if last.0 == cell_i {
                        last.2 += dl;
                        last.1 = t_face - 0.5 * last.2;
                    } else {
                        segments.push((cell_i, s_entry + 0.5 * dl, dl));
                    }
                } else {
                    segments.push((cell_i, s_entry + 0.5 * dl, dl));
                }
            }

            if t_face >= length_kpc - 1e-12 {
                break;
            }
            s_entry = t_face;
            cell_i = next_cell;
        }

        if period.is_some() {
            for seg in &mut segments {
                seg.0 %= n;
            }
        }
        segments
    }

    /// Trace a batch of rays in parallel.
    ///
    /// When multiple sightlines share a common redshift, pre-slices the 4D CLOUDY LUT once
    /// across the batch and evaluates each ray's samples sequentially inside the outer
    /// Rayon ray-parallel loop to avoid nested work-stealing overhead.
    pub fn cast_rays_batch(&self, snapshot: &GasSnapshot, specs: &[RaySpec]) -> Vec<RayCastResult> {
        let snap_z = if snapshot.meta.redshift.is_finite() && snapshot.meta.redshift >= 0.0 {
            snapshot.meta.redshift
        } else {
            0.0
        };
        let mut common_z: Option<f64> = None;
        let mut all_same_z = true;
        for spec in specs {
            let z = match spec.redshift {
                Some(z) if z.is_finite() && z >= 0.0 => z,
                Some(_) => continue,
                None => snap_z,
            };
            match common_z {
                None => common_z = Some(z),
                Some(prev) if prev.to_bits() == z.to_bits() => {}
                Some(_) => {
                    all_same_z = false;
                    break;
                }
            }
        }
        let shared_lut =
            if all_same_z && specs.len() >= 2 && !snapshot.is_empty() && self.num_cells > 0 {
                common_z.map(|z_red| {
                    crate::ionization::FixedRedshiftCloudyLut::all_ions(
                        z_red,
                        crate::ionization::IonizationModel::default(),
                    )
                })
            } else {
                None
            };
        let parallel_samples = specs.len() <= 1;
        specs
            .par_iter()
            .map(|spec| {
                self.cast_ray_with_options(
                    snapshot,
                    spec,
                    false,
                    crate::snapshot::HiModel::Snapshot,
                    RayEstimator::Auto,
                    shared_lut.as_deref(),
                    parallel_samples,
                )
            })
            .collect()
    }
}

// ---------------------------------------------------------------------------
// Compound Periodic Cosmological Light-Rays (yt / Trident `make_compound_ray`)
// ---------------------------------------------------------------------------

/// Speed of light in km/s (exact SI).
const C_LIGHT_KMS: f64 = 299_792.458;

/// 16-point Gauss–Legendre positive nodes and weights on `[-1, 1]` (symmetric pairs).
pub(crate) const GL16_HALF_NODES: [f64; 8] = [
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_39,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
];
pub(crate) const GL16_HALF_WEIGHTS: [f64; 8] = [
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_59,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_73,
    0.124_628_971_255_533_87,
    0.095_158_511_682_492_78,
    0.062_253_523_938_647_89,
    0.027_152_459_411_754_09,
];

/// Flat-$\Lambda$CDM dimensionless absorption path length
/// $\Delta X(z_1, z_2) = \int_{z_1}^{z_2} \frac{(1 + z)^2}{E(z)}\,dz$
/// (Bahcall & Peebles 1969, ApJ, 156, L7), integrated via 16-point Gauss–Legendre quadrature.
///
/// Returns `0.0` if `z2 <= z1` or either input is non-finite.
pub fn absorption_path_length_dx(cosmo: FlatLcdmCosmology, z1: f64, z2: f64) -> f64 {
    if !z1.is_finite() || !z2.is_finite() {
        return 0.0;
    }
    let lo = z1.max(0.0);
    let hi = z2.max(0.0);
    if hi <= lo {
        return 0.0;
    }
    let mid = 0.5 * (lo + hi);
    let half = 0.5 * (hi - lo);
    let mut sum = 0.0_f64;
    for i in 0..8 {
        let dx = half * GL16_HALF_NODES[i];
        let zp = mid + dx;
        let zm = mid - dx;
        let fp = cosmo.dx_dz(zp);
        let fm = cosmo.dx_dz(zm);
        sum += GL16_HALF_WEIGHTS[i] * (fp + fm);
    }
    half * sum
}

/// Advance cosmological redshift from `z_start` along a comoving path length `dl_comoving_kpc`
/// [comoving kpc] by integrating $dz / d\chi = H(z) / c = (H_0 / c) E(z)$ with 4th-order
/// Runge–Kutta (flat $\Lambda$CDM `cosmo`), capped at [`Z_HORIZON_MAX`] like
/// [`advance_redshift_proper`].
pub fn advance_redshift_comoving(cosmo: FlatLcdmCosmology, z_start: f64, dl_comoving_kpc: f64) -> f64 {
    if !cosmo.h0_kms_mpc.is_finite() || cosmo.h0_kms_mpc <= 0.0 {
        return if z_start.is_finite() {
            z_start.clamp(0.0, Z_HORIZON_MAX)
        } else {
            0.0
        };
    }
    let h0_over_c_per_kpc = (cosmo.h0_kms_mpc * 1.0e-3) / C_LIGHT_KMS;
    // Sub-step every <= 25 Mpc so RK4 maintains < 1e-12 relative accuracy even for Gpc rays
    advance_redshift_capped(z_start, dl_comoving_kpc, 25_000.0, |z| h0_over_c_per_kpc * cosmo.e_z(z))
}

/// RK4 integration of `dz/dl` over `dl_kpc` in sub-steps of at most `max_step_kpc`, saturating at
/// [`Z_HORIZON_MAX`] instead of running to `Inf`/`NaN` near the lookback horizon.
fn advance_redshift_capped(z_start: f64, dl_kpc: f64, max_step_kpc: f64, dz_dl: impl Fn(f64) -> f64) -> f64 {
    if !z_start.is_finite() {
        return 0.0;
    }
    let z_init = z_start.clamp(0.0, Z_HORIZON_MAX);
    if !dl_kpc.is_finite() || dl_kpc <= 0.0 || z_init >= Z_HORIZON_MAX {
        return z_init;
    }
    let n_steps = ((dl_kpc / max_step_kpc).ceil() as usize).clamp(1, 100_000);
    let h = dl_kpc / (n_steps as f64);
    let ok = |z: f64| z.is_finite() && z < Z_HORIZON_MAX;
    let mut z = z_init;
    for _ in 0..n_steps {
        let k1 = dz_dl(z);
        let z2 = z + 0.5 * h * k1;
        if !ok(z2) {
            return Z_HORIZON_MAX;
        }
        let k2 = dz_dl(z2);
        let z3 = z + 0.5 * h * k2;
        if !ok(z3) {
            return Z_HORIZON_MAX;
        }
        let k3 = dz_dl(z3);
        let z4 = z + h * k3;
        if !ok(z4) {
            return Z_HORIZON_MAX;
        }
        let k4 = dz_dl(z4);
        let z_next = z + (h / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
        if !ok(z_next) {
            return Z_HORIZON_MAX;
        }
        z = z_next;
    }
    z
}

/// Advance cosmological redshift from `z_start` along a physical (proper) path length
/// `dl_proper_kpc` [proper kpc] by integrating
/// $dz / dl_{\mathrm{prop}} = (1 + z)\,H(z) / c = (H_0 / c)(1 + z)\,E(z)$
/// with 4th-order Runge–Kutta (flat $\Lambda$CDM `cosmo`; Bahcall & Peebles 1969, ApJ, 156, L7).
///
/// Since comoving and proper path elements satisfy $d\chi = (1 + z)\,dl_{\mathrm{prop}}$ and
/// $dX = [(1 + z)^2 / E(z)]\,dz$, combining this integrator with [`absorption_path_length_dx`]
/// gives the exact differential absorption path length
/// $dX / dl_{\mathrm{prop}} = (H_0 / c)(1 + z)^3$.
/// Maximum finite redshift ceiling for proper-distance RK4 integration, preventing
/// finite-time blowup to `Inf`/`NaN` at the cosmic lookback horizon $c\,t_{\mathrm{univ}}(z_0)$.
const Z_HORIZON_MAX: f64 = 1000.0;

/// Compute the maximum physical (proper) path length [kpc] from `z_start` to the
/// cosmological lookback horizon ceiling [`Z_HORIZON_MAX`]:
///
/// $$L_{\max}(z_0) = \frac{c}{H_0} \int_{z_0}^{Z_{\max}} \frac{dz}{(1 + z)\,E(z)}
///   = \frac{c}{H_0} \int_{\ln(1 + z_0)}^{\ln(1 + Z_{\max})} \frac{du}{E(e^u - 1)}.$$
///
/// Uses composite Simpson quadrature in $u = \ln(1 + z)$ (machine precision in $< 5\,\mu\text{s}$).
pub fn max_proper_length_to_horizon_kpc(cosmo: FlatLcdmCosmology, z_start: f64) -> f64 {
    horizon_integral_kpc(cosmo, z_start, |_| 1.0)
}

/// Comoving distance [kpc] from `z_start` to [`Z_HORIZON_MAX`],
/// $\chi_{\max}(z_0) = \frac{c}{H_0} \int_{z_0}^{Z_{\max}} \frac{dz}{E(z)}$
/// (same $u = \ln(1 + z)$ Simpson rule as [`max_proper_length_to_horizon_kpc`], weight $1 + z$).
pub fn max_comoving_length_to_horizon_kpc(cosmo: FlatLcdmCosmology, z_start: f64) -> f64 {
    horizon_integral_kpc(cosmo, z_start, |u| u.exp())
}

/// $\frac{c}{H_0} \int_{\ln(1 + z_0)}^{\ln(1 + Z_{\max})} \frac{w(u)}{E(e^u - 1)}\,du$.
fn horizon_integral_kpc(cosmo: FlatLcdmCosmology, z_start: f64, w: impl Fn(f64) -> f64) -> f64 {
    if !z_start.is_finite() || !cosmo.h0_kms_mpc.is_finite() || cosmo.h0_kms_mpc <= 0.0 {
        return 0.0;
    }
    let z0 = z_start.max(0.0);
    if z0 >= Z_HORIZON_MAX {
        return 0.0;
    }
    let u0 = z0.ln_1p();
    let u1 = Z_HORIZON_MAX.ln_1p();
    const N_PANELS: usize = 512; // 1024 sub-intervals
    let n = 2 * N_PANELS;
    let du = (u1 - u0) / (n as f64);
    let f = |u: f64| -> f64 {
        let ez = cosmo.e_z(u.exp_m1());
        if ez.is_finite() && ez > 0.0 {
            w(u) / ez
        } else {
            0.0
        }
    };

    let mut sum = f(u0) + f(u1);
    for i in 1..n {
        let u = u0 + (i as f64) * du;
        sum += if i % 2 == 1 { 4.0 } else { 2.0 } * f(u);
    }
    let c_over_h0_kpc = C_LIGHT_KMS / (cosmo.h0_kms_mpc * 1.0e-3);
    let res = c_over_h0_kpc * (du / 3.0) * sum;
    if res.is_finite() { res } else { 0.0 }
}

pub fn advance_redshift_proper(cosmo: FlatLcdmCosmology, z_start: f64, dl_proper_kpc: f64) -> f64 {
    if !cosmo.h0_kms_mpc.is_finite() || cosmo.h0_kms_mpc <= 0.0 {
        return if z_start.is_finite() {
            z_start.clamp(0.0, Z_HORIZON_MAX)
        } else {
            0.0
        };
    }
    let h0_over_c_per_kpc = (cosmo.h0_kms_mpc * 1.0e-3) / C_LIGHT_KMS;
    // Sub-step every <= 10 proper Mpc so RK4 maintains < 1e-12 relative accuracy even for Gpc rays
    advance_redshift_capped(z_start, dl_proper_kpc, 10_000.0, |z| {
        h0_over_c_per_kpc * (1.0 + z) * cosmo.e_z(z)
    })
}

/// Precomputed monotonic cubic-Hermite lookup table for cosmological redshift $z(s)$ along the
/// box path coordinate $s \in [0, L_{\mathrm{total}}]$ [kpc], replacing $O(N_{\mathrm{cells}} \cdot L_{\mathrm{total}})$
/// redundant RK4 integrations with a single $O(L_{\mathrm{total}})$ RK4 sweep + $O(1)$ evaluation.
///
/// `s` is snapshot box length (proper kpc at the snapshot redshift), so the light-ray comoving
/// distance is $\chi = (1 + z_{\mathrm{snap}})\,s$ and $dz/ds = (1 + z_{\mathrm{snap}})(H_0/c)E(z)$,
/// as yt/Trident `LightRay` do with the comoving segment length (`Mpccm/h`).
struct RedshiftLut {
    cosmo: FlatLcdmCosmology,
    /// Comoving kpc per box kpc, $1 + z_{\mathrm{snap}}$.
    chi_per_s: f64,
    z0: f64,
    total_len: f64,
    step_kpc: f64,
    inv_step_kpc: f64,
    use_rk4_fallback: bool,
    z_nodes: Vec<f64>,
    dz_ds_nodes: Vec<f64>,
}

impl RedshiftLut {
    fn new(cosmo: FlatLcdmCosmology, z_start: f64, total_length_kpc: f64, chi_per_s: f64) -> Self {
        let z0 = if z_start.is_finite() {
            z_start.clamp(0.0, Z_HORIZON_MAX)
        } else {
            0.0
        };
        if !total_length_kpc.is_finite() || total_length_kpc <= 0.0 {
            return Self {
                cosmo,
                chi_per_s,
                z0,
                total_len: 0.0,
                step_kpc: 1.0,
                inv_step_kpc: 1.0,
                use_rk4_fallback: false,
                z_nodes: vec![z0],
                dz_ds_nodes: vec![0.0],
            };
        }

        let h0_over_c_per_kpc = (cosmo.h0_kms_mpc * 1.0e-3) / C_LIGHT_KMS;
        let dz_dl = |z: f64| -> f64 { chi_per_s * h0_over_c_per_kpc * cosmo.e_z(z) };

        // Step <= 500 box kpc so cubic-Hermite interpolation maintains < 1e-13 accuracy
        // across all cosmological redshifts (z = 0..10+) while keeping table size tiny (~32 KB/Gpc).
        let n_steps = ((total_length_kpc / 500.0).ceil() as usize).clamp(1, 200_000);
        let h = total_length_kpc / (n_steps as f64);
        let use_rk4_fallback = h > 2_000.0;

        let mut z_nodes = Vec::with_capacity(n_steps + 1);
        let mut dz_ds_nodes = Vec::with_capacity(n_steps + 1);
        let mut z = z0;
        z_nodes.push(z);
        dz_ds_nodes.push(if z >= Z_HORIZON_MAX { 0.0 } else { dz_dl(z) });

        for _ in 0..n_steps {
            if z >= Z_HORIZON_MAX {
                z = Z_HORIZON_MAX;
                z_nodes.push(z);
                dz_ds_nodes.push(0.0);
                continue;
            }
            let k1 = dz_dl(z);
            let z2 = z + 0.5 * h * k1;
            let z_next = if !z2.is_finite() || z2 >= Z_HORIZON_MAX {
                Z_HORIZON_MAX
            } else {
                let k2 = dz_dl(z2);
                let z3 = z + 0.5 * h * k2;
                if !z3.is_finite() || z3 >= Z_HORIZON_MAX {
                    Z_HORIZON_MAX
                } else {
                    let k3 = dz_dl(z3);
                    let z4 = z + h * k3;
                    if !z4.is_finite() || z4 >= Z_HORIZON_MAX {
                        Z_HORIZON_MAX
                    } else {
                        let k4 = dz_dl(z4);
                        let cand = z + (h / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
                        if !cand.is_finite() || cand >= Z_HORIZON_MAX {
                            Z_HORIZON_MAX
                        } else {
                            cand
                        }
                    }
                }
            };
            z = z_next;
            z_nodes.push(z);
            dz_ds_nodes.push(if z >= Z_HORIZON_MAX { 0.0 } else { dz_dl(z) });
        }

        Self {
            cosmo,
            chi_per_s,
            z0,
            total_len: total_length_kpc,
            step_kpc: h,
            inv_step_kpc: 1.0 / h,
            use_rk4_fallback,
            z_nodes,
            dz_ds_nodes,
        }
    }

    #[inline]
    fn eval(&self, s_kpc: f64) -> f64 {
        if !s_kpc.is_finite() || s_kpc <= 0.0 || self.z_nodes.len() <= 1 {
            return self.z0;
        }
        if s_kpc >= self.total_len {
            return *self.z_nodes.last().unwrap_or(&self.z0);
        }
        let u = s_kpc * self.inv_step_kpc;
        let max_idx = self.z_nodes.len() - 2;
        let idx = (u as usize).min(max_idx);
        let z_a = self.z_nodes[idx];
        let z_b = self.z_nodes[idx + 1];
        if self.use_rk4_fallback {
            let ds = (s_kpc - (idx as f64) * self.step_kpc).max(0.0);
            return advance_redshift_comoving(self.cosmo, z_a, self.chi_per_s * ds).clamp(z_a, z_b);
        }
        let t = (u - idx as f64).clamp(0.0, 1.0);
        let t2 = t * t;
        let t3 = t2 * t;
        let h00 = 2.0 * t3 - 3.0 * t2 + 1.0;
        let h10 = t3 - 2.0 * t2 + t;
        let h01 = -2.0 * t3 + 3.0 * t2;
        let h11 = t3 - t2;
        let m_a = self.step_kpc * self.dz_ds_nodes[idx];
        let m_b = self.step_kpc * self.dz_ds_nodes[idx + 1];
        let val = h00 * z_a + h10 * m_a + h01 * z_b + h11 * m_b;
        if val.is_finite() {
            val.clamp(z_a, z_b)
        } else {
            z_b
        }
    }

    #[inline]
    fn z_end(&self) -> f64 {
        *self.z_nodes.last().unwrap_or(&self.z0)
    }
}

/// Metadata for one periodic box traversal segment of a compound cosmological light-ray.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CompoundRaySegment {
    /// Zero-based periodic wrap index (`0, 1, 2, ...`).
    pub wrap_index: usize,
    /// Wrapped entry coordinates inside the periodic simulation box [kpc].
    pub origin_kpc: [f64; 3],
    /// Exit coordinates at the periodic box boundary (or ray endpoint) [kpc].
    pub exit_kpc: [f64; 3],
    /// Cumulative physical (proper) path coordinate at segment start [kpc].
    pub s_start_kpc: f64,
    /// Cumulative physical (proper) path coordinate at segment end [kpc].
    pub s_end_kpc: f64,
    /// Exact segment length `s_end_kpc - s_start_kpc` [kpc].
    pub length_kpc: f64,
    /// Cosmological redshift at segment start.
    pub z_start: f64,
    /// Cosmological redshift at segment end.
    pub z_end: f64,
    /// Absorption path length $\Delta X$ accumulated across this segment.
    pub delta_x: f64,
    /// Number of Voronoi cells intersected in this segment.
    pub num_cells: usize,
}

/// Complete result of casting a compound periodic cosmological light-ray across
/// $N_{\mathrm{wrap}}$ periodic simulation box traversals.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompoundRayResult {
    /// Starting cosmological redshift at `s = 0`.
    pub z_start: f64,
    /// Ending cosmological redshift at `s = total_length_kpc`.
    pub z_end: f64,
    /// Total cosmological redshift interval `z_end - z_start`.
    pub delta_z: f64,
    /// Total Bahcall & Peebles (1969, ApJ, 156, L7) absorption path length $\Delta X(z_{\mathrm{start}}, z_{\mathrm{end}})$.
    pub delta_x: f64,
    /// Traced total path length in box coordinates (proper kpc at the snapshot redshift) [kpc].
    pub total_length_kpc: f64,
    /// Sum of all Voronoi cell chord lengths $\sum \Delta l$ [kpc] (conserved to $< 10^{-10}$ kpc).
    pub covered_length_kpc: f64,
    /// Periodic box side length $L_{\mathrm{box}}$ [kpc].
    pub box_size_kpc: f64,
    /// Periodic box origin `[x0, y0, z0]` [kpc] (`[0, 0, 0]` for canonical `[0, L_box)^3` boxes).
    pub box_origin_kpc: [f64; 3],
    /// Number of periodic box traversal segments ($N_{\mathrm{wrap}}$).
    pub n_wraps: usize,
    /// Whether cosmological Hubble flow was added to `v_los_kms`.
    pub hubble_flow: bool,
    /// Whether the ray was tiled through periodic images (see [`verified_periodic_box`]).
    #[serde(default)]
    pub periodic: bool,
    /// The ray is shorter than requested because of the lookback horizon or the slab-segment cap.
    #[serde(default)]
    pub truncated: bool,
    /// Plain-language notes on truncation, a refused periodic flag, or `z_start` differing from
    /// the snapshot redshift.
    #[serde(default)]
    pub warnings: Vec<String>,
    /// Cosmology used for $z(s)$, $\Delta X$ and the horizon cut (snapshot header, else Planck 2018).
    #[serde(default)]
    pub cosmology: FlatLcdmCosmology,
    /// Per-wrap segment provenance and redshift/$\Delta X$ progression.
    pub segments: Vec<CompoundRaySegment>,
    /// Cosmological redshift $z(s_i)$ evaluated at each sample midpoint (1:1 with `ray.samples`).
    pub sample_redshifts: Vec<f64>,
    /// Stitched raycast samples, 16-ion column densities, LOS profile, and multi-messenger integrals.
    pub ray: RayCastResult,
    /// Total wall-clock elapsed time in milliseconds.
    pub elapsed_ms: f64,
}

/// Neumaier compensated summation step: adds `delta` to `sum + comp` without losing sub-ULP
/// increments, returning `(prev_sum, next_sum)`.
#[inline]
fn neumaier_add(sum: &mut f64, comp: &mut f64, delta: f64) -> (f64, f64) {
    let prev = *sum;
    let y = delta + *comp;
    let next = prev + y;
    *comp = if prev.abs() >= y.abs() {
        (prev - next) + y
    } else {
        (y - next) + prev
    };
    *sum = next;
    (prev, next)
}

/// Coordinate tolerance for snapping a periodic ray coordinate to a cubic box face
/// `[box_origin_a, box_origin_a + l_box)`. Scales with IEEE 754 `f64` rounding at the
/// boundary coordinates (so 100–300 Mpc or shifted-origin boxes never emit phantom sub-ULP
/// micro-segments) while staying bounded by `1e-6 * l_box` (so sub-pc boxes never collapse).
#[inline]
fn periodic_face_snap_tol(box_origin_a: f64, l_box: f64) -> f64 {
    let scale = box_origin_a
        .abs()
        .max((box_origin_a + l_box).abs())
        .max(l_box);
    (64.0 * f64::EPSILON * scale).min(1e-6 * l_box)
}

/// Compute the next exact slab-intersection segment `(seg_origin, seg_len, seg_exit)` and wrap
/// `pos` across the periodic cubic boundary `[box_origin, box_origin + l_box)^3`.
/// Returns `None` if no strictly positive finite exit distance exists.
#[inline]
fn step_periodic_slab(
    pos: &mut [f64; 3],
    dir: [f64; 3],
    box_origin: [f64; 3],
    l_box: f64,
    remaining: f64,
) -> Option<([f64; 3], f64, [f64; 3])> {
    let mut t_exit = f64::INFINITY;
    for a in 0..3 {
        let da = dir[a];
        let lo = box_origin[a];
        let hi = lo + l_box;
        let tol = periodic_face_snap_tol(lo, l_box);
        if da > 1e-15 {
            if pos[a] >= hi - tol {
                pos[a] = lo;
            }
            let t_a = (hi - pos[a]) / da;
            if t_a < t_exit {
                t_exit = t_a;
            }
        } else if da < -1e-15 {
            if pos[a] <= lo + tol {
                pos[a] = hi;
            }
            let t_a = (lo - pos[a]) / da;
            if t_a < t_exit {
                t_exit = t_a;
            }
        }
    }
    if !t_exit.is_finite() || t_exit <= 0.0 {
        return None;
    }
    let seg_len = t_exit.min(remaining);
    if !seg_len.is_finite() || seg_len <= 0.0 {
        return None;
    }
    let seg_origin = *pos;
    let seg_exit: [f64; 3] = std::array::from_fn(|a| {
        (seg_origin[a] + dir[a] * seg_len).clamp(box_origin[a], box_origin[a] + l_box)
    });
    for a in 0..3 {
        let lo = box_origin[a];
        let hi = lo + l_box;
        let tol = periodic_face_snap_tol(lo, l_box);
        let next_coord = seg_origin[a] + dir[a] * seg_len;
        if dir[a] > 1e-15 && next_coord >= hi - tol {
            pos[a] = lo;
        } else if dir[a] < -1e-15 && next_coord <= lo + tol {
            pos[a] = hi;
        } else {
            pos[a] = lo + (next_coord - lo).rem_euclid(l_box);
        }
    }
    Some((seg_origin, seg_len, seg_exit))
}

/// Resolve the periodic cubic box `(box_origin, l_box)` for a snapshot.
/// Uses canonical `[0, L_box)^3` when cell support lies in `[0, L_box]^3`;
/// otherwise centers `[center - L_box/2, center + L_box/2)^3` around `index.center_kpc`.
fn resolve_periodic_box(snapshot: &GasSnapshot, index: &SpatialIndex) -> ([f64; 3], f64) {
    let support_span = (0..3)
        .map(|a| (index.support_max[a] - index.support_min[a]).max(0.0))
        .fold(0.0_f64, f64::max);
    let l_box = if snapshot.meta.box_size_kpc.is_finite() && snapshot.meta.box_size_kpc > 0.0 {
        snapshot.meta.box_size_kpc
    } else if support_span.is_finite() {
        support_span.max(1.0)
    } else {
        1.0
    };
    let tol = 0.05 * l_box;
    let is_zero_origin = (0..3).all(|a| {
        index.seed_min[a] >= -tol && index.seed_max[a] <= l_box + tol
    });
    let box_origin = if is_zero_origin {
        [0.0, 0.0, 0.0]
    } else {
        [
            index.center_kpc[0] - 0.5 * l_box,
            index.center_kpc[1] - 0.5 * l_box,
            index.center_kpc[2] - 0.5 * l_box,
        ]
    };
    (box_origin, l_box)
}

/// The periodic cube `(origin, L)` when the snapshot is a genuine full periodic box: `meta.periodic`
/// set, a recorded `box_size_kpc`, and the data inside `[origin, origin + L]^3` (padded by 5% for
/// cell support), where `origin` is `meta.periodic_origin_kpc.unwrap_or([0.0; 3])`.
/// Returns `None` when the period or origin would have to be inferred, so such snapshots are never
/// tiled with a guessed box (#1460).
pub fn verified_periodic_box(snapshot: &GasSnapshot, index: &SpatialIndex) -> Option<([f64; 3], f64)> {
    let l_box = snapshot.meta.box_size_kpc;
    if snapshot.is_empty()
        || index.num_cells == 0
        || !snapshot.meta.periodic
        || !l_box.is_finite()
        || l_box <= 0.0
    {
        return None;
    }
    let origin = match snapshot.meta.periodic_origin_kpc {
        Some(o) if o.iter().all(|v| v.is_finite()) => o,
        Some(_) => return None,
        None => [0.0; 3],
    };
    let tol = 0.05 * l_box;
    if !tol.is_finite() {
        return None;
    }
    (0..3)
        .all(|a| {
            let lo = origin[a];
            let hi = lo + l_box;
            lo.is_finite()
                && hi.is_finite()
                && (lo - tol).is_finite()
                && (hi + tol).is_finite()
                && index.seed_min[a].is_finite()
                && index.seed_max[a].is_finite()
                && index.seed_min[a] >= lo - tol
                && index.seed_max[a] <= hi + tol
        })
        .then_some((origin, l_box))
}

/// Maximum effective periodic wrap ratio (`total_length_kpc / box_size_kpc`) allowed for API requests.
pub const MAX_COMPOUND_RAY_BOX_WRAPS: usize = 256;
/// Hard ceiling on periodic slab-intersection wrap segments inside compound raycasting.
pub const MAX_COMPOUND_RAY_SLAB_SEGMENTS: usize = 1_024;

/// Return the resolved periodic box side length [kpc] for `snapshot` and `index`.
pub fn periodic_box_size_kpc(snapshot: &GasSnapshot, index: &SpatialIndex) -> f64 {
    resolve_periodic_box(snapshot, index).1
}

/// Comoving kpc per snapshot box kpc, $1 + z_{\mathrm{snap}}$ (box coordinates are proper at the
/// snapshot redshift). Falls back to `z_fallback` when the snapshot redshift is unknown.
pub fn compound_chi_per_box_kpc(snapshot_redshift: f64, z_fallback: f64) -> f64 {
    let z = if snapshot_redshift.is_finite() && snapshot_redshift >= 0.0 {
        snapshot_redshift
    } else if z_fallback.is_finite() {
        z_fallback
    } else {
        0.0
    };
    1.0 + z.clamp(0.0, Z_HORIZON_MAX)
}

/// Return the horizon-truncated ray length [box kpc] for a compound ray starting at `z_start` in a
/// snapshot at redshift `snapshot_redshift`: the comoving distance to [`Z_HORIZON_MAX`] divided by
/// $1 + z_{\mathrm{snap}}$.
pub fn effective_compound_ray_length_kpc(
    cosmo: FlatLcdmCosmology,
    z_start: f64,
    snapshot_redshift: f64,
    total_length_kpc: f64,
) -> f64 {
    let z0 = if z_start.is_finite() {
        z_start.clamp(0.0, Z_HORIZON_MAX)
    } else {
        0.0
    };
    if total_length_kpc.is_finite() && total_length_kpc > 0.0 {
        let chi_per_s = compound_chi_per_box_kpc(snapshot_redshift, z0);
        total_length_kpc.min(max_comoving_length_to_horizon_kpc(cosmo, z0) / chi_per_s)
    } else {
        0.0
    }
}

/// Redshift reached after `length_kpc` box kpc from `z_start` (same $z(s)$ as the compound ray).
pub fn compound_ray_z_end(cosmo: FlatLcdmCosmology, z_start: f64, snapshot_redshift: f64, length_kpc: f64) -> f64 {
    let chi_per_s = compound_chi_per_box_kpc(snapshot_redshift, z_start);
    advance_redshift_comoving(cosmo, z_start, chi_per_s * length_kpc)
}

/// Cast a compound cosmological light-ray that wraps across periodic cubic simulation
/// boundaries via exact slab intersection (`yt` / `Trident` `make_compound_ray`).
///
/// Preserves exact path length $|\sum \Delta l - L| < 10^{-10}\,\mathrm{kpc}$ across arbitrary
/// numbers of box wraps. Lengths are box coordinates (proper kpc at the snapshot redshift), so
/// columns use them directly, while $z(s)$ follows the comoving distance
/// $\chi = (1 + z_{\mathrm{snap}})\,s$ with $dz / d\chi = H(z) / c$ in the snapshot cosmology
/// ([`crate::snapshot::SnapshotMeta::cosmology_or_planck18`]), as in yt/Trident `LightRay`.
/// Computes the absorption path length $\Delta X(z_{\mathrm{start}}, z_{\mathrm{end}})$
/// (Bahcall & Peebles 1969, ApJ, 156, L7) and optionally the Hubble-flow velocity, composed with
/// the peculiar Doppler shift as $1 + z_{\mathrm{eff}} = (1 + z_{\mathrm{cos}})(1 + z_{\mathrm{dopp}})$
/// (Peacock 1999, eq. 3.75; Trident `light_ray.py`).
///
/// Only snapshots passing [`verified_periodic_box`] are wrapped, with periodic images of the
/// face cells. Any other snapshot (crop, cutout, NPZ, synthetic halo) gets one chord through its
/// data support, with `s = 0` at the entry point.
pub fn cast_compound_periodic_ray(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    origin_kpc: [f64; 3],
    direction: [f64; 3],
    total_length_kpc: f64,
    z_start: f64,
    hubble_flow: bool,
) -> CompoundRayResult {
    cast_compound_periodic_ray_cancellable(
        snapshot,
        index,
        origin_kpc,
        direction,
        total_length_kpc,
        z_start,
        hubble_flow,
        RayEstimator::Auto,
        None,
    )
    .expect("uncancellable compound raycast should never return None")
}

/// Cancellable variant of [`cast_compound_periodic_ray`].
///
/// Periodically checks `cancelled` across wrap batches and before cell physics evaluation;
/// returns `None` immediately when cancellation is observed.
#[allow(clippy::too_many_arguments)]
pub fn cast_compound_periodic_ray_cancellable(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    origin_kpc: [f64; 3],
    direction: [f64; 3],
    total_length_kpc: f64,
    z_start: f64,
    hubble_flow: bool,
    estimator: RayEstimator,
    cancelled: Option<&std::sync::atomic::AtomicBool>,
) -> Option<CompoundRayResult> {
    let is_cancelled = || {
        cancelled
            .map(|c| c.load(std::sync::atomic::Ordering::Acquire))
            .unwrap_or(false)
    };
    if is_cancelled() {
        return None;
    }
    let t0 = Instant::now();
    let has_bfield = snapshot.has_bfield();
    let z0 = if z_start.is_finite() {
        z_start.clamp(0.0, Z_HORIZON_MAX)
    } else if snapshot.meta.redshift.is_finite() {
        snapshot.meta.redshift.clamp(0.0, Z_HORIZON_MAX)
    } else {
        0.0
    };
    let estimator = index.resolve_estimator(snapshot, estimator, false);
    let verified_box = verified_periodic_box(snapshot, index);
    let (box_origin, l_box) = verified_box.unwrap_or_else(|| resolve_periodic_box(snapshot, index));
    let cosmo = snapshot.meta.cosmology_or_planck18();
    let z_snap = snapshot.meta.redshift;
    let chi_per_s = compound_chi_per_box_kpc(z_snap, z0);
    let mut warnings: Vec<String> = Vec::new();
    let mut truncated = false;
    if snapshot.meta.periodic && verified_box.is_none() {
        warnings.push(
            "Snapshot is marked periodic but its box size or origin is not recorded, so the ray was not wrapped"
                .to_string(),
        );
    }
    if z_snap.is_finite() && (z0 - z_snap).abs() > 1e-6 {
        warnings.push(format!(
            "z_start {z0:.4} differs from the snapshot redshift {z_snap:.4}; gas positions and densities are those at the snapshot redshift"
        ));
    }

    // Truncate the ray at the comoving distance to Z_HORIZON_MAX so gas columns and
    // multi-messenger integrals never accumulate past the beginning of the universe.
    let effective_length_kpc = effective_compound_ray_length_kpc(cosmo, z0, z_snap, total_length_kpc);
    if total_length_kpc.is_finite() && effective_length_kpc < total_length_kpc {
        truncated = true;
        warnings.push(format!(
            "Ray cut at the lookback horizon: {effective_length_kpc:.1} of {total_length_kpc:.1} kpc"
        ));
    }

    let dir_norm_sq = direction[0] * direction[0]
        + direction[1] * direction[1]
        + direction[2] * direction[2];
    let initial_wrapped_pos: Option<[f64; 3]> = verified_box.map(|(bo, lb)| {
        std::array::from_fn(|a| bo[a] + (origin_kpc[a] - bo[a]).rem_euclid(lb))
    });
    let wrap_overflow = initial_wrapped_pos.is_some_and(|p| !p.iter().all(|v| v.is_finite()));
    let invalid_ray = !origin_kpc.iter().all(|v| v.is_finite())
        || !direction.iter().all(|v| v.is_finite())
        || !dir_norm_sq.is_finite()
        || dir_norm_sq <= 1e-24
        || wrap_overflow;

    if snapshot.is_empty() || effective_length_kpc <= 0.0 || invalid_ray {
        return Some(CompoundRayResult {
            z_start: z0,
            z_end: z0,
            delta_z: 0.0,
            delta_x: 0.0,
            total_length_kpc: effective_length_kpc,
            covered_length_kpc: 0.0,
            box_size_kpc: l_box,
            box_origin_kpc: box_origin,
            n_wraps: 0,
            hubble_flow,
            periodic: verified_box.is_some(),
            truncated,
            warnings,
            cosmology: cosmo,
            segments: Vec::new(),
            sample_redshifts: Vec::new(),
            ray: RayCastResult {
                samples: Vec::new(),
                los_profile: Vec::new(),
                column_densities_cm2: [0.0; NUM_IONS],
                total_nh_cm2: 0.0,
                multi_messenger: MultiMessengerIntegrals {
                    has_bfield,
                    path_length_kpc: effective_length_kpc,
                    ..Default::default()
                },
                elapsed_ms: 0.0,
                truncated: false,
                warnings: Vec::new(),
                estimator,
            },
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    }

    let norm = (direction[0] * direction[0]
        + direction[1] * direction[1]
        + direction[2] * direction[2])
        .sqrt()
        .max(1e-12);
    let dir = [
        direction[0] / norm,
        direction[1] / norm,
        direction[2] / norm,
    ];

    let periodic = verified_box.is_some();
    let mut pos: [f64; 3] = initial_wrapped_pos.unwrap_or([0.0; 3]);

    let max_wraps = if periodic {
        (((effective_length_kpc / l_box).ceil() as usize)
            .saturating_mul(4)
            .saturating_add(64))
        .min(MAX_COMPOUND_RAY_SLAB_SEGMENTS)
    } else {
        0
    };
    let rem_tol = (1e-12 * effective_length_kpc).min(1e-12);

    // 1. Precompute periodic slab-intersection segment geometry sequentially (O(N_wraps) arithmetic).
    struct WrapSpec {
        wrap_index: usize,
        origin_kpc: [f64; 3],
        exit_kpc: [f64; 3],
        s_start_kpc: f64,
        s_end_kpc: f64,
        length_kpc: f64,
    }

    let mut wrap_specs: Vec<WrapSpec> = Vec::new();
    let mut s_sum = 0.0_f64;
    let mut s_comp = 0.0_f64;

    if !periodic {
        // Crops, cutouts and synthetic halos have no periodic images: trace only the one chord of
        // the unwrapped ray through the data support (same clipping as a plain sightline), with
        // s = 0, z_start and the Hubble-flow zero at the entry point.
        if let Some((t0, t1)) = index.clip_to_support(origin_kpc, dir, effective_length_kpc) {
            let at = |t: f64| -> [f64; 3] { std::array::from_fn(|a| origin_kpc[a] + dir[a] * t) };
            wrap_specs.push(WrapSpec {
                wrap_index: 0,
                origin_kpc: at(t0),
                exit_kpc: at(t1),
                s_start_kpc: 0.0,
                s_end_kpc: t1 - t0,
                length_kpc: t1 - t0,
            });
            s_sum = t1 - t0;
        }
    }

    for wrap_idx in 0..max_wraps {
        let remaining = (effective_length_kpc - s_sum) - s_comp;
        if remaining <= rem_tol {
            break;
        }

        // Exact slab intersection with periodic cube [box_origin, box_origin + l_box)
        let pos_before = pos;
        let Some((seg_origin, seg_len, seg_exit)) =
            step_periodic_slab(&mut pos, dir, box_origin, l_box, remaining)
        else {
            break;
        };
        let (s_start, s_end) = neumaier_add(&mut s_sum, &mut s_comp, seg_len);
        if s_end <= s_start && pos == pos_before {
            break;
        }

        wrap_specs.push(WrapSpec {
            wrap_index: wrap_idx,
            origin_kpc: seg_origin,
            exit_kpc: seg_exit,
            s_start_kpc: s_start,
            s_end_kpc: s_end,
            length_kpc: seg_len,
        });
    }

    // Use the actual traced cumulative length `s_sum` for cosmology and summary metrics so that
    // if `MAX_COMPOUND_RAY_SLAB_SEGMENTS` caps a direct core call, `total_length_kpc`, `z_end`,
    // `delta_z`, `delta_x`, and `multi_messenger.path_length_kpc` stay consistent with the
    // segments and column densities actually integrated.
    let actual_length_kpc = s_sum;
    if periodic && actual_length_kpc < effective_length_kpc - 1e-9 * effective_length_kpc.max(1.0) {
        truncated = true;
        warnings.push(format!(
            "Ray stopped after {} box segments: {actual_length_kpc:.1} of {effective_length_kpc:.1} kpc",
            wrap_specs.len()
        ));
    }

    const WRAP_TRACE_BATCH_SIZE: usize = 32;

    // 2. Precompute monotonic z(s) lookup table once (O(L_total)) and trace all periodic-wrap
    //    KD-tree segments in bounded parallel batches so per-wrap trace buffers are drained and
    //    released per batch instead of accumulating simultaneously across all wraps.
    let (z_lut, traced_opt) = rayon::join(
        || RedshiftLut::new(cosmo, z0, actual_length_kpc, chi_per_s),
        || {
            let mut covered_path_kpc = 0.0_f64;
            let mut raw_cells: Vec<(usize, f64, f64)> = Vec::new();
            let mut wrap_cell_counts: Vec<usize> = Vec::with_capacity(wrap_specs.len());
            for batch in wrap_specs.chunks(WRAP_TRACE_BATCH_SIZE) {
                if is_cancelled() {
                    return None;
                }
                let batch_traced: Vec<(PathElements, f64)> = batch
                    .par_iter()
                    .map(|spec| {
                        if is_cancelled() {
                            return (Vec::new(), 0.0);
                        }
                        let kernel = index.kernel.as_ref().filter(|_| estimator.uses_tree());
                        index.trace_box_segment(
                            snapshot,
                            kernel,
                            spec.origin_kpc,
                            dir,
                            spec.length_kpc,
                            verified_box,
                        )
                    })
                    .collect();

                if is_cancelled() {
                    return None;
                }
                let batch_cells: usize = batch_traced.iter().map(|t| t.0.len()).sum();
                raw_cells.reserve(batch_cells);
                for (spec, (seg_cells, seg_covered)) in batch.iter().zip(batch_traced) {
                    covered_path_kpc += seg_covered;
                    wrap_cell_counts.push(seg_cells.len());
                    for (cell_idx, local_s_mid, dl_kpc) in seg_cells {
                        raw_cells.push((cell_idx, spec.s_start_kpc + local_s_mid, dl_kpc));
                    }
                }
            }
            Some((raw_cells, wrap_cell_counts, covered_path_kpc))
        },
    );

    let (raw_cells, wrap_cell_counts, traced_path_kpc) = traced_opt?;
    if is_cancelled() {
        return None;
    }

    let mut segments: Vec<CompoundRaySegment> = Vec::with_capacity(wrap_specs.len());

    for (spec, n_seg_cells) in wrap_specs.into_iter().zip(wrap_cell_counts) {
        let z_seg_start = z_lut.eval(spec.s_start_kpc);
        let z_seg_end = z_lut.eval(spec.s_end_kpc);
        let seg_dx = absorption_path_length_dx(cosmo, z_seg_start, z_seg_end);

        segments.push(CompoundRaySegment {
            wrap_index: spec.wrap_index,
            origin_kpc: spec.origin_kpc,
            exit_kpc: spec.exit_kpc,
            s_start_kpc: spec.s_start_kpc,
            s_end_kpc: spec.s_end_kpc,
            length_kpc: spec.length_kpc,
            z_start: z_seg_start,
            z_end: z_seg_end,
            delta_x: seg_dx,
            num_cells: n_seg_cells,
        });
    }

    // Evaluate cell physics, O(1) monotonic cosmological redshift z(s), and 16 ion densities in parallel,
    // unzipping directly into (samples, sample_redshifts) to avoid an intermediate Vec<(RayCellSample, f64)> copy.
    let (mut samples, sample_redshifts): (Vec<RayCellSample>, Vec<f64>) = raw_cells
        .into_par_iter()
        .map(|(cell_idx, s_mid, dl_kpc)| {
            if is_cancelled() {
                // Cheap placeholder; the whole result is discarded below.
                return (
                    RayCellSample {
                        s_kpc: s_mid,
                        dl_kpc,
                        v_los_kms: 0.0,
                        nh_cm3: 0.0,
                        temp_k: 0.0,
                        z_zsun: 0.0,
                        cell_index: cell_idx,
                        ion_densities: [0.0; NUM_IONS],
                    },
                    z0,
                );
            }
            let nh = snapshot.nh_cm3[cell_idx] as f64;
            let temp = snapshot.temp_k[cell_idx] as f64;
            let z_met = snapshot.metallicity_zsun[cell_idx] as f64;
            let vx = snapshot.vx_kms[cell_idx] as f64;
            let vy = snapshot.vy_kms[cell_idx] as f64;
            let vz = snapshot.vz_kms[cell_idx] as f64;
            let v_pec = vx * dir[0] + vy * dir[1] + vz * dir[2];
            let z_cell = z_lut.eval(s_mid);
            let ion_densities = snapshot.cell_ion_densities(cell_idx, z_cell, None);

            (
                RayCellSample {
                    s_kpc: s_mid,
                    dl_kpc,
                    v_los_kms: v_pec,
                    nh_cm3: nh,
                    temp_k: temp,
                    z_zsun: z_met,
                    cell_index: cell_idx,
                    ion_densities,
                },
                z_cell,
            )
        })
        .unzip();
    if is_cancelled() {
        return None;
    }

    // Integrate column densities & multi-messenger observables (with local 1/(1+z(s)) weighting)
    let tsz_prefactor = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K;
    let ksz_prefactor = -(SIGMA_T_CM2 / C_CMS) * 1.0e5;
    let rm_kpc_base = RM_PREFACTOR * KPC_TO_PC;
    let y_kpc_pref = tsz_prefactor * KPC_TO_CM;
    let ksz_kpc_pref = ksz_prefactor * KPC_TO_CM;

    let mut column_densities_cm2 = [0.0_f64; NUM_IONS];
    let mut total_nh_cm2 = 0.0_f64;
    let mut dm_acc = 0.0_f64;
    let mut rm_acc = 0.0_f64;
    let mut y_acc = 0.0_f64;
    let mut ksz_b_acc = 0.0_f64;
    let mut covered_path_kpc = 0.0_f64;
    let mut cum_mm: Vec<(f64, f64, f64)> = Vec::with_capacity(samples.len());

    for (sample, &z_cell) in samples.iter().zip(sample_redshifts.iter()) {
        let dl_kpc = if sample.dl_kpc.is_finite() && sample.dl_kpc > 0.0 {
            sample.dl_kpc
        } else {
            0.0
        };
        let dl_cm = dl_kpc * KPC_TO_CM;
        let z_eff = if z_cell.is_finite() {
            z_cell.max(0.0)
        } else {
            0.0
        };
        let inv_1pz = 1.0 / (1.0 + z_eff);

        covered_path_kpc += dl_kpc;
        if sample.nh_cm3.is_finite() && sample.nh_cm3 > 0.0 {
            total_nh_cm2 += sample.nh_cm3 * dl_cm;
        }
        for (i, col) in column_densities_cm2.iter_mut().enumerate() {
            let n_ion = sample.ion_densities[i];
            if n_ion.is_finite() && n_ion > 0.0 {
                *col += n_ion * dl_cm;
            }
        }

        let ne = snapshot.electron_density(sample.cell_index);
        let ne_dl = if ne.is_finite() && ne > 0.0 {
            ne * dl_kpc
        } else {
            0.0
        };
        dm_acc += ne_dl * inv_1pz * KPC_TO_PC;
        if has_bfield {
            let b = snapshot.b_field_ug(sample.cell_index);
            let b_par = b[0] * dir[0] + b[1] * dir[1] + b[2] * dir[2];
            if b_par.is_finite() {
                rm_acc += ne_dl * b_par * (inv_1pz * inv_1pz) * rm_kpc_base;
            }
        }
        let temp_pos = if sample.temp_k.is_finite() && sample.temp_k > 0.0 {
            sample.temp_k
        } else {
            0.0
        };
        y_acc += ne_dl * temp_pos * y_kpc_pref;
        if sample.v_los_kms.is_finite() {
            ksz_b_acc += ne_dl * sample.v_los_kms * ksz_kpc_pref;
        }
        cum_mm.push((dm_acc, rm_acc, y_acc));
    }

    if hubble_flow {
        // After kSZ (peculiar-only): velocity offset from z_start of the effective redshift
        // 1 + z_eff = (1 + z(s)) (1 + z_dopp), with the relativistic Doppler shift
        // 1 + z_dopp = (1 + v_los / c) / sqrt(1 - |v|^2 / c^2) (Peacock 1999, eq. 3.75; Trident
        // light_ray.py), so v = c [(1 + z_eff) / (1 + z_start) - 1].
        // Clamp beta^2 below 1 - 1e-12 so corrupted/tachyonic cell velocities (|v| >= c) never
        // produce NaN or Inf.
        const MAX_BETA2: f64 = 1.0 - 1.0e-12;
        let max_beta_los = MAX_BETA2.sqrt();
        let inv_1pz0 = 1.0 / (1.0 + z0);
        for (sample, &z_cell) in samples.iter_mut().zip(sample_redshifts.iter()) {
            let i = sample.cell_index;
            let v2 = (snapshot.vx_kms[i] as f64).powi(2)
                + (snapshot.vy_kms[i] as f64).powi(2)
                + (snapshot.vz_kms[i] as f64).powi(2);
            let beta2 = if v2.is_finite() {
                (v2 / (C_LIGHT_KMS * C_LIGHT_KMS)).clamp(0.0, MAX_BETA2)
            } else {
                0.0
            };
            let beta_los = if sample.v_los_kms.is_finite() {
                (sample.v_los_kms / C_LIGHT_KMS).clamp(-max_beta_los, max_beta_los)
            } else {
                0.0
            };
            let one_p_zdopp = (1.0 + beta_los) / (1.0 - beta2).sqrt();
            sample.v_los_kms = C_LIGHT_KMS * ((1.0 + z_cell) * one_p_zdopp * inv_1pz0 - 1.0);
        }
    }

    let z_end = z_lut.z_end();
    // all_16_ion_densities clamps z to the CLOUDY UVB grid; say so when the ray leaves it.
    let z_table_max = crate::ionization::REDSHIFT_GRID[crate::ionization::Z_RED_LEN - 1];
    if !samples.is_empty() && z_end > z_table_max {
        warnings.push(format!(
            "Ray reaches z = {z_end:.2}; ion fractions beyond z = {z_table_max} use the z = {z_table_max} CLOUDY table"
        ));
    }
    let delta_z = (z_end - z0).max(0.0);
    let delta_x = absorption_path_length_dx(cosmo, z0, z_end);
    let los_profile = build_los_profile(&samples, &cum_mm, 0.0, MAX_LOS_SAMPLES);
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    let multi_messenger = MultiMessengerIntegrals {
        dm_pc_cm3: dm_acc,
        rm_rad_m2: rm_acc,
        compton_y: y_acc,
        ksz_b: ksz_b_acc,
        ksz_dt_uk: ksz_b_acc * T_CMB_K * 1.0e6,
        has_bfield,
        path_length_kpc: actual_length_kpc,
        covered_path_kpc: if estimator.is_kernel() { traced_path_kpc } else { covered_path_kpc },
    };

    Some(CompoundRayResult {
        z_start: z0,
        z_end,
        delta_z,
        delta_x,
        total_length_kpc: actual_length_kpc,
        covered_length_kpc: covered_path_kpc,
        box_size_kpc: l_box,
        box_origin_kpc: box_origin,
        n_wraps: segments.len(),
        hubble_flow,
        periodic,
        truncated,
        warnings,
        cosmology: cosmo,
        segments,
        sample_redshifts,
        ray: RayCastResult {
            samples,
            los_profile,
            column_densities_cm2,
            total_nh_cm2,
            multi_messenger,
            elapsed_ms,
            truncated: false,
            warnings: Vec::new(),
            estimator,
        },
        elapsed_ms,
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::cosmo_evolution::{cosmo_e_z, COSMO_H0_KMS_MPC};
    const P18: FlatLcdmCosmology = FlatLcdmCosmology::PLANCK18;
    use crate::ionization::IonId;

    #[test]
    fn test_kdtree_raycast_through_synthetic_cgm() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(50_000, 42);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let ray = RaySpec {
            origin_kpc: [25.0, 0.0, -220.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 440.0,
            step_kpc: None,
            num_samples: Some(512),
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &ray);
        assert!(!res.samples.is_empty());
        assert!(res.total_nh_cm2 > 1e18, "CGM sightline should have realistic N_H: {}", res.total_nh_cm2);
        assert!(res.column_densities_cm2[IonId::OVI.index()] > 1e11);
        assert!(res.column_densities_cm2[IonId::OVII.index()] > 1e13);
        // Booked path equals the covered part of the ray, never more than the nominal length
        let total_dl: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!((total_dl - res.multi_messenger.covered_path_kpc).abs() < 1e-9);
        assert!(total_dl <= 440.0 + 1e-6);
        assert_eq!(res.multi_messenger.path_length_kpc, 440.0);
    }

    /// Cubic lattice of `m^3` cells with spacing `h` kpc (centres at `(i + 0.5) h`, so the
    /// Voronoi cells tile exactly `[0, m h]^3`), uniform density `nh`, keeping only cells for
    /// which `keep(centre)` holds.
    fn lattice_snapshot(m: usize, h: f32, nh: f32, keep: impl Fn([f32; 3]) -> bool) -> GasSnapshot {
        use crate::snapshot::{SimFormat, SnapshotMeta};
        let (mut x, mut y, mut z) = (Vec::new(), Vec::new(), Vec::new());
        for i in 0..m {
            for j in 0..m {
                for k in 0..m {
                    let p = [
                        (i as f32 + 0.5) * h,
                        (j as f32 + 0.5) * h,
                        (k as f32 + 0.5) * h,
                    ];
                    if keep(p) {
                        x.push(p[0]);
                        y.push(p[1]);
                        z.push(p[2]);
                    }
                }
            }
        }
        let n = x.len();
        let side = m as f64 * h as f64;
        GasSnapshot {
            meta: SnapshotMeta {
                // Full cubic lattice on [0, side)^3 is a genuine periodic box; a filtered one is not.
                periodic: n == m * m * m,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "lattice".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: side,
                center_kpc: [0.5 * side; 3],
                rvir_kpc: 0.5 * side,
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
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: vec![nh; n],
            temp_k: vec![1.0e5; n],
            metallicity_zsun: vec![0.1; n],
            hsml_kpc: vec![0.5 * h; n],
            mass_msun: vec![1.0e4; n],
            x_hi: vec![0.0; n],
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

    /// The `demo-cgm` preset folded into `[0, l)^3` with small smoothing lengths, so it is a
    /// genuine periodic box that passes [`verified_periodic_box`] (non-uniform gas at every face).
    fn periodic_demo(n: usize, l: f32) -> GasSnapshot {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(n)).unwrap();
        for v in snap.x_kpc.iter_mut().chain(snap.y_kpc.iter_mut()).chain(snap.z_kpc.iter_mut()) {
            *v = v.rem_euclid(l).min(l * (1.0 - f32::EPSILON));
        }
        for h in snap.hsml_kpc.iter_mut() {
            *h = h.min(0.01 * l);
        }
        snap.meta.box_size_kpc = l as f64;
        snap.meta.periodic = true;
        snap
    }

    #[test]
    fn test_ray_longer_than_data_books_only_covered_path() {
        // Uniform cube of side L = 10 kpc; a 3L ray through the centre must give N_H = n L,
        // not n 3L (the excess used to be booked to the two boundary cells).
        let (m, h, nh) = (5usize, 2.0_f32, 1.0e-3_f32);
        let side = m as f64 * h as f64;
        let snap = lattice_snapshot(m, h, nh, |_| true);
        let index = SpatialIndex::build(&snap);
        let expected = nh as f64 * side * KPC_TO_CM;
        for step_kpc in [None, Some(0.01)] {
            let ray = RaySpec {
                origin_kpc: [-side, 0.5 * side, 0.5 * side],
                direction: [1.0, 0.0, 0.0],
                length_kpc: 3.0 * side,
                step_kpc,
                num_samples: None,
                redshift: Some(0.0),
                hubble_flow: false,
            };
            let res = index.cast_ray(&snap, &ray);
            let rel = (res.total_nh_cm2 - expected).abs() / expected;
            assert!(
                rel < 1e-6,
                "step {step_kpc:?}: N_H {} vs {expected} (rel {rel})",
                res.total_nh_cm2
            );
            assert!((res.multi_messenger.covered_path_kpc - side).abs() < 1e-6);
            assert_eq!(res.multi_messenger.path_length_kpc, 3.0 * side);
            // s stays in the original ray coordinate: the data starts at s = L
            let s_min = res
                .samples
                .iter()
                .map(|s| s.s_kpc - 0.5 * s.dl_kpc)
                .fold(f64::MAX, f64::min);
            assert!(
                (s_min - side).abs() < 1e-6,
                "first segment starts at {s_min}"
            );
        }

        // A ray that misses the data entirely books nothing.
        let miss = RaySpec {
            origin_kpc: [-side, 2.0 * side, 0.5 * side],
            direction: [1.0, 0.0, 0.0],
            length_kpc: 3.0 * side,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &miss);
        assert_eq!(res.total_nh_cm2, 0.0);
        assert!(res.samples.is_empty());
    }

    #[test]
    fn test_spherical_cutout_clips_to_sphere_not_box() {
        // Sphere of radius R = 20 kpc cut from a 2 kpc lattice. A ray at b = 16 kpc has a chord of
        // 2 sqrt(R^2 - b^2) = 24 kpc inside the data, against 42 kpc across the bounding box.
        let (m, h) = (21usize, 2.0_f32);
        let c = 0.5 * m as f32 * h;
        let r = 20.0_f32;
        let snap = lattice_snapshot(m, h, 1.0e-4, |p| {
            (p[0] - c).powi(2) + (p[1] - c).powi(2) + (p[2] - c).powi(2) <= r * r
        });
        let index = SpatialIndex::build(&snap);
        let b = 16.0;
        let ray = RaySpec {
            origin_kpc: [-50.0, c as f64 + b, c as f64],
            direction: [1.0, 0.0, 0.0],
            length_kpc: 200.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let covered = index.cast_ray(&snap, &ray).multi_messenger.covered_path_kpc;
        // Support edge is good to about one cell (h = 2 kpc).
        assert!(
            (20.0..=28.0).contains(&covered),
            "covered path {covered} kpc, expected ~24"
        );
    }

    #[test]
    fn test_los_profile_closest_approach_with_bridge_meta_center() {
        // HDF5 bridge (CGS1) snapshots: cells centred on [0, 0, 0], meta.center_kpc in box coords.
        let mut snap = GasSnapshot::generate_synthetic_cgm(20_000, 11);
        snap.meta.center_kpc = [31395.65, 39069.73, 35321.87];
        let index = SpatialIndex::build(&snap);
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, -220.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 440.0,
            step_kpc: None,
            num_samples: Some(512),
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &ray);
        assert!(!res.los_profile.is_empty());
        // s = 0 is the closest approach to the halo centre, i.e. z = 0 on this ray.
        for s in &res.los_profile {
            assert!(
                s.s_kpc.abs() <= 221.0,
                "LOS s_kpc {} outside the ray",
                s.s_kpc
            );
        }
        let s_min = res
            .los_profile
            .iter()
            .map(|s| s.s_kpc.abs())
            .fold(f64::INFINITY, f64::min);
        assert!(
            s_min < 20.0,
            "no LOS sample near closest approach, min |s| = {s_min}"
        );
    }

    #[test]
    fn test_salsa_exact_voronoi_bisector_tiny_subkpc_cloud() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // Construct an analytical Voronoi tessellation in a 100 kpc box with a tiny
        // embedded cold cloud of radius r = 0.05 kpc (exact chord length = 0.10 kpc)
        // at z = 50.0 kpc, bounded by 6 symmetric guard cells at +/- 0.10 kpc.
        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        let mut nh = Vec::new();
        let mut temp = Vec::new();
        let mut z_met = Vec::new();
        let mut hsml = Vec::new();

        let mut push_cell = |cx: f32, cy: f32, cz: f32, n: f32, t: f32, h: f32| {
            x.push(cx);
            y.push(cy);
            z.push(cz);
            nh.push(n);
            temp.push(t);
            z_met.push(1.0_f32);
            hsml.push(h);
        };

        // Cell 0: tiny sub-kpc cold cloud (r = 0.05 kpc -> exact z-extent [49.95, 50.05])
        let cloud_idx = 0usize;
        push_cell(0.0, 0.0, 50.0, 1.0, 1.0e4, 0.05);

        // 6 guard cells defining exact cube Voronoi faces at +/- 0.05 kpc around the cloud
        let d_guard = 0.10_f32;
        push_cell(0.0, 0.0, 50.0 - d_guard, 1.0e-4, 2.0e6, 0.10);
        push_cell(0.0, 0.0, 50.0 + d_guard, 1.0e-4, 2.0e6, 0.10);
        push_cell(-d_guard, 0.0, 50.0, 1.0e-4, 2.0e6, 0.10);
        push_cell(d_guard, 0.0, 50.0, 1.0e-4, 2.0e6, 0.10);
        push_cell(0.0, -d_guard, 50.0, 1.0e-4, 2.0e6, 0.10);
        push_cell(0.0, d_guard, 50.0, 1.0e-4, 2.0e6, 0.10);

        // Large hot-CGM background cells spanning the 100 kpc box (hsml = 15 kpc)
        for &bz in &[5.0_f32, 20.0, 35.0, 65.0, 80.0, 95.0] {
            push_cell(0.0, 0.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(30.0, 0.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(-30.0, 0.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(0.0, 30.0, bz, 1.0e-4, 2.0e6, 15.0);
            push_cell(0.0, -30.0, bz, 1.0e-4, 2.0e6, 15.0);
        }

        let n = x.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "analytic-voronoi-cloud".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 100.0,
                center_kpc: [0.0, 0.0, 50.0],
                rvir_kpc: 50.0,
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
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: nh,
            temp_k: temp,
            metallicity_zsun: z_met,
            hsml_kpc: hsml,
            mass_msun: vec![1.0e4; n],
            x_hi: vec![0.0; n],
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

        let index = SpatialIndex::build(&snap);
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, 0.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 100.0,
            step_kpc: None, // Exact SALSA Voronoi bisector mode
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };

        let res = index.cast_ray(&snap, &ray);

        // 1. Exact total path length conservation to < 1e-6 kpc
        let total_dl: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            (total_dl - 100.0).abs() < 1e-6,
            "Total path length mismatch: got {total_dl:.9}, expected 100.0"
        );

        // 2. Must hit the tiny r = 0.05 kpc cold cloud and recover exact 0.10 kpc chord to < 1e-4 kpc
        let cloud_hit = res
            .samples
            .iter()
            .find(|s| s.cell_index == cloud_idx)
            .expect("SALSA bisector raycaster must hit the embedded r=0.05 kpc cold cloud");
        assert!(
            (cloud_hit.dl_kpc - 0.10).abs() < 1e-4,
            "Cloud chord length mismatch: got {:.8} kpc, expected 0.10000000 kpc",
            cloud_hit.dl_kpc
        );
        assert!(
            (cloud_hit.s_kpc - 50.0).abs() < 1e-4,
            "Cloud midpoint mismatch: got {:.8} kpc, expected 50.0",
            cloud_hit.s_kpc
        );

        // 3. Verify explicit fixed-step mode still works for comparison
        let fixed_ray = RaySpec {
            step_kpc: Some(100.0 / 512.0),
            ..ray
        };
        let fixed_res = index.cast_ray(&snap, &fixed_ray);
        let fixed_total_dl: f64 = fixed_res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!((fixed_total_dl - 100.0).abs() < 1e-6);
    }

    #[test]
    fn test_los_profile_monotonic_s_kpc_and_closest_approach() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(50_000, 77);
        snap.apply_eeos_cold_phase();
        let index = SpatialIndex::build(&snap);

        let ray = RaySpec {
            origin_kpc: [35.0, -15.0, -200.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 400.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &ray);
        assert!(
            !res.los_profile.is_empty(),
            "LOS profile should be populated for a non-empty ray"
        );
        assert!(res.los_profile.len() <= MAX_LOS_SAMPLES);

        // Monotonic strictly increasing s_kpc centered around closest approach 0.0
        for pair in res.los_profile.windows(2) {
            assert!(
                pair[1].s_kpc > pair[0].s_kpc,
                "los_profile s_kpc must be strictly monotonically increasing: {} <= {}",
                pair[1].s_kpc,
                pair[0].s_kpc
            );
        }
        assert!(
            res.los_profile.first().unwrap().s_kpc < 0.0
                && res.los_profile.last().unwrap().s_kpc > 0.0,
            "s_kpc should span negative to positive across closest approach 0.0 (got [{:.2}, {:.2}])",
            res.los_profile.first().unwrap().s_kpc,
            res.los_profile.last().unwrap().s_kpc
        );

        for sample in &res.los_profile {
            assert!(sample.s_kpc.is_finite());
            assert!(sample.log_nh.is_finite());
            assert!(sample.log_t.is_finite());
            assert!(sample.log_z.is_finite());
            assert!(sample.v_los_kms.is_finite());
        }
    }

    #[test]
    fn test_los_profile_caps_at_256_and_preserves_extrema() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // Construct a 600-cell 1D chain of Voronoi slabs along z in [-300, +300] kpc
        // with an embedded extreme cold dense clump and an extreme hot shock.
        let n = 600usize;
        let mut x = Vec::with_capacity(n);
        let mut y = Vec::with_capacity(n);
        let mut z = Vec::with_capacity(n);
        let mut vx = vec![0.0_f32; n];
        let mut vy = vec![0.0_f32; n];
        let mut vz = Vec::with_capacity(n);
        let mut nh = Vec::with_capacity(n);
        let mut temp = Vec::with_capacity(n);
        let mut z_met = Vec::with_capacity(n);
        let mut hsml = Vec::with_capacity(n);

        let cold_clump_idx = 217usize;
        let hot_shock_idx = 431usize;

        for i in 0..n {
            x.push(0.0_f32);
            y.push(0.0_f32);
            z.push(-299.5_f32 + i as f32);
            hsml.push(0.5_f32);
            if i == cold_clump_idx {
                nh.push(5.0_f32);
                temp.push(1.0e3_f32);
                z_met.push(2.0_f32);
                vz.push(-185.0_f32);
            } else if i == hot_shock_idx {
                nh.push(2.0e-5_f32);
                temp.push(5.0e7_f32);
                z_met.push(0.05_f32);
                vz.push(320.0_f32);
            } else {
                nh.push(1.0e-4_f32 * (1.0 + 0.05 * ((i % 7) as f32)));
                temp.push(1.5e6_f32 * (1.0 + 0.05 * ((i % 5) as f32)));
                z_met.push(0.3_f32);
                vz.push((i as f32 - 300.0) * 0.2);
            }
        }
        vx[cold_clump_idx] = 0.0;
        vy[cold_clump_idx] = 0.0;

        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "long-600-cell-los".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 600.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 200.0,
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
            vx_kms: vx,
            vy_kms: vy,
            vz_kms: vz,
            nh_cm3: nh,
            temp_k: temp,
            metallicity_zsun: z_met,
            hsml_kpc: hsml,
            mass_msun: vec![1.0e5; n],
            x_hi: vec![0.0; n],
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

        let index = SpatialIndex::build(&snap);
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, -300.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 600.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };

        let res = index.cast_ray(&snap, &ray);
        assert!(
            res.samples.len() > MAX_LOS_SAMPLES,
            "Test ray must intersect > 256 cells (got {})",
            res.samples.len()
        );
        assert!(
            res.los_profile.len() <= MAX_LOS_SAMPLES,
            "los_profile length {} exceeded cap {}",
            res.los_profile.len(),
            MAX_LOS_SAMPLES
        );
        assert!(
            res.los_profile.len() >= 200,
            "Downsampled profile should retain high spatial fidelity (got {})",
            res.los_profile.len()
        );

        // Monotonicity preserved after downsampling
        for pair in res.los_profile.windows(2) {
            assert!(pair[1].s_kpc > pair[0].s_kpc);
        }

        // Peak density (cold clump) and peak temperature (hot shock) must survive downsampling
        let peak_nh = res
            .los_profile
            .iter()
            .max_by(|a, b| a.log_nh.total_cmp(&b.log_nh))
            .unwrap();
        assert!((peak_nh.log_nh - 5.0_f64.log10()).abs() < 1e-5);
        assert!((peak_nh.log_t - 3.0).abs() < 1e-5);
        assert!((peak_nh.v_los_kms - (-185.0)).abs() < 1e-4);

        let peak_t = res
            .los_profile
            .iter()
            .max_by(|a, b| a.log_t.total_cmp(&b.log_t))
            .unwrap();
        assert!((peak_t.log_t - 5.0e7_f64.log10()).abs() < 1e-5);
        assert!((peak_t.log_nh - 2.0e-5_f64.log10()).abs() < 1e-5);
        assert!((peak_t.v_los_kms - 320.0).abs() < 1e-4);
    }

    #[test]
    fn test_los_profile_matches_intersected_voronoi_cells_accurately() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // 5 equal Voronoi slabs of width 20 kpc along z in [-50, +50] kpc,
        // centered at z = -40, -20, 0, +20, +40 kpc with distinct physical properties.
        let centers_z = [-40.0_f32, -20.0, 0.0, 20.0, 40.0];
        let nh_vals = [1.0e-5_f32, 3.0e-3, 0.25, 1.5e-2, 4.0e-5];
        let temp_vals = [3.0e6_f32, 2.0e5, 8.0e3, 6.0e4, 1.8e6];
        let z_vals = [0.1_f32, 0.4, 1.5, 0.8, 0.05];
        let vx_vals = [10.0_f32, -30.0, 50.0, 20.0, -15.0];
        let vy_vals = [0.0_f32, 0.0, 0.0, 0.0, 0.0];
        let vz_vals = [-120.0_f32, -45.0, 12.5, 95.0, 210.0];
        let n = centers_z.len();

        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "five-slab-voronoi".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 100.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 50.0,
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
            x_kpc: vec![0.0; n],
            y_kpc: vec![0.0; n],
            z_kpc: centers_z.to_vec(),
            vx_kms: vx_vals.to_vec(),
            vy_kms: vy_vals.to_vec(),
            vz_kms: vz_vals.to_vec(),
            nh_cm3: nh_vals.to_vec(),
            temp_k: temp_vals.to_vec(),
            metallicity_zsun: z_vals.to_vec(),
            hsml_kpc: vec![10.0; n],
            mass_msun: vec![1.0e6; n],
            x_hi: vec![0.0; n],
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

        let index = SpatialIndex::build(&snap);
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, -50.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 100.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };

        let res = index.cast_ray(&snap, &ray);
        assert_eq!(res.samples.len(), n);
        assert_eq!(res.los_profile.len(), n);

        for (i, sample) in res.los_profile.iter().enumerate() {
            assert!(
                (sample.s_kpc - centers_z[i] as f64).abs() < 1e-4,
                "slab {i} s_kpc mismatch: got {}, expected {}",
                sample.s_kpc,
                centers_z[i]
            );
            assert!(
                (sample.log_nh - (nh_vals[i] as f64).log10()).abs() < 1e-5,
                "slab {i} log_nh mismatch"
            );
            assert!(
                (sample.log_t - (temp_vals[i] as f64).log10()).abs() < 1e-5,
                "slab {i} log_t mismatch"
            );
            assert!(
                (sample.log_z - (z_vals[i] as f64).log10()).abs() < 1e-5,
                "slab {i} log_z mismatch"
            );
            assert!(
                (sample.v_los_kms - vz_vals[i] as f64).abs() < 1e-5,
                "slab {i} v_los_kms mismatch"
            );
        }

        // Verify oblique direction projects 3D velocity onto unit ray direction (v · d_hat)
        let diag_dir = [3.0_f64, 0.0, 4.0]; // norm = 5 -> unit = [0.6, 0.0, 0.8]
        let diag_ray = RaySpec {
            origin_kpc: [-30.0, 0.0, -40.0],
            direction: diag_dir,
            length_kpc: 100.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let diag_res = index.cast_ray(&snap, &diag_ray);
        assert!(!diag_res.los_profile.is_empty());
        // Center slab (z = 0, vx = 50, vz = 12.5) should have v_los = 0.6*50 + 0.8*12.5 = 40.0 km/s
        let center_sample = diag_res
            .los_profile
            .iter()
            .min_by(|a, b| a.s_kpc.abs().total_cmp(&b.s_kpc.abs()))
            .unwrap();
        assert!(
            (center_sample.v_los_kms - 40.0).abs() < 1e-4,
            "Oblique v_los_kms mismatch: got {}, expected 40.0",
            center_sample.v_los_kms
        );

        // Zero-length ray returns empty los_profile cleanly
        let empty_res = index.cast_ray(
            &snap,
            &RaySpec {
                length_kpc: 0.0,
                ..ray
            },
        );
        assert!(empty_res.los_profile.is_empty());
    }

    #[test]
    fn test_hubble_flow_adds_linear_redshift_space_velocity() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // 21 cells every 50 kpc along z, uniform peculiar vz = 20 km/s, halo centre at origin.
        let n = 21;
        let z_kpc: Vec<f32> = (0..n).map(|i| -500.0 + 50.0 * i as f32).collect();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "hubble-line".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 1000.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 200.0,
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
            x_kpc: vec![0.0; n],
            y_kpc: vec![0.0; n],
            z_kpc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![20.0; n],
            nh_cm3: vec![1.0e-3; n],
            temp_k: vec![1.0e5; n],
            metallicity_zsun: vec![0.3; n],
            hsml_kpc: vec![30.0; n],
            mass_msun: vec![1.0e6; n],
            x_hi: vec![0.0; n],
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
        let index = SpatialIndex::build(&snap);
        let off = RaySpec {
            origin_kpc: [0.0, 0.0, -500.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 1000.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let on = RaySpec {
            hubble_flow: true,
            ..off.clone()
        };
        let res_off = index.cast_ray(&snap, &off);
        let res_on = index.cast_ray(&snap, &on);
        assert_eq!(res_off.samples.len(), res_on.samples.len());
        assert!(res_on.samples.len() >= n);

        // H0 = 67.36 km/s/Mpc (Planck 2018 VI, A&A 641, A6, Table 2) -> 0.06736 km/s per physical kpc.
        let h_kms_per_kpc = 0.06736;
        for (a, b) in res_off.samples.iter().zip(&res_on.samples) {
            assert_eq!(
                a.v_los_kms.to_bits(),
                20.0_f64.to_bits(),
                "flag off must stay byte-identical to peculiar-only velocity"
            );
            let expect = 20.0 + h_kms_per_kpc * (a.s_kpc - 500.0);
            assert!(
                (b.v_los_kms - expect).abs() < 1e-9,
                "s = {}: v_los {} != {}",
                a.s_kpc,
                b.v_los_kms,
                expect
            );
        }
        let v_first = res_on.samples.first().unwrap().v_los_kms;
        let v_last = res_on.samples.last().unwrap().v_los_kms;
        assert!(v_last - v_first > 60.0, "1 Mpc ray spans ~67 km/s of Hubble flow");

        // At z = 1.0, H(z) = H0 * sqrt(Omega_m * (1+z)^3 + Omega_L) (Planck 2018 VI, Table 2).
        let res_z1 = index.cast_ray(
            &snap,
            &RaySpec {
                redshift: Some(1.0),
                ..on.clone()
            },
        );
        let h_z1_kms_per_kpc =
            0.06736 * (0.3153_f64 * 8.0 + (1.0 - 0.3153_f64)).sqrt();
        for s in &res_z1.samples {
            let expect = 20.0 + h_z1_kms_per_kpc * (s.s_kpc - 500.0);
            assert!(
                (s.v_los_kms - expect).abs() < 1e-6,
                "z=1 s = {}: v_los {} != {}",
                s.s_kpc,
                s.v_los_kms,
                expect
            );
        }

        // kSZ is a peculiar-velocity observable and must not pick up the Hubble term.
        assert_eq!(res_off.multi_messenger.ksz_b, res_on.multi_messenger.ksz_b);

        // Serde default must keep hubble_flow = false for backwards compatibility.
        let parsed: RaySpec = serde_json::from_str(
            r#"{"origin_kpc":[0,0,0],"direction":[0,0,1],"length_kpc":100.0,"step_kpc":null,"num_samples":null,"redshift":null}"#,
        )
        .unwrap();
        assert!(!parsed.hubble_flow);
    }

    #[test]
    fn test_multimessenger_uniform_slab_closed_form_dm_rm_tsz_ksz() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // Uniform 200 kpc slab along +z tiled by 10 Voronoi cells of width 20 kpc each.
        let n = 10usize;
        let ne_val = 2.5e-3_f32;
        let temp_val = 4.0e7_f32;
        let vz_val = 350.0_f32; // receding -> negative kSZ Delta T
        let bz_val = 4.5_f32; // +4.5 uG parallel to +z
        let z_red = 0.5_f64;
        let l_kpc = 200.0_f64;

        let mut z_centers = Vec::with_capacity(n);
        for i in 0..n {
            z_centers.push(-90.0_f32 + (i as f32) * 20.0);
        }

        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "uniform-mm-slab".into(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: z_red,
                box_size_kpc: l_kpc,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 100.0,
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
            x_kpc: vec![0.0; n],
            y_kpc: vec![0.0; n],
            z_kpc: z_centers,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![vz_val; n],
            nh_cm3: vec![ne_val / 1.16; n],
            temp_k: vec![temp_val; n],
            metallicity_zsun: vec![0.3; n],
            hsml_kpc: vec![10.0; n],
            mass_msun: vec![1.0e7; n],
            x_hi: vec![0.0; n],
            bx_ug: vec![1.2; n],
            by_ug: vec![-0.7; n],
            bz_ug: vec![bz_val; n],
            ne_cm3: vec![ne_val; n],
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };

        let index = SpatialIndex::build(&snap);
        // 1. Ray along +z (+B_parallel, +v_los)
        let ray_pos = RaySpec {
            origin_kpc: [0.0, 0.0, -100.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: l_kpc,
            step_kpc: None,
            num_samples: None,
            redshift: None, // inherits snapshot.meta.redshift = 0.5
            hubble_flow: false,
        };
        let res_pos = index.cast_ray(&snap, &ray_pos);
        let mm = res_pos.multi_messenger;
        assert!(mm.has_bfield);

        let ne64 = ne_val as f64;
        let t64 = temp_val as f64;
        let v64 = vz_val as f64;
        let bz64 = bz_val as f64;
        let l_pc = l_kpc * 1000.0;
        let l_cm = l_kpc * KPC_TO_CM;

        let expected_dm = ne64 * l_pc / (1.0 + z_red);
        let expected_rm = RM_PREFACTOR * ne64 * bz64 * l_pc / ((1.0 + z_red) * (1.0 + z_red));
        let expected_y = (SIGMA_T_CM2 / ME_C2_ERG) * ne64 * K_B_ERG_K * t64 * l_cm;
        let expected_ksz_b = -(SIGMA_T_CM2 / C_CMS) * ne64 * (v64 * 1.0e5) * l_cm;
        let expected_ksz_uk = expected_ksz_b * T_CMB_K * 1.0e6;

        assert!(
            ((mm.dm_pc_cm3 - expected_dm) / expected_dm).abs() < 1e-6,
            "DM mismatch: got {}, expected {}",
            mm.dm_pc_cm3,
            expected_dm
        );
        assert!(
            ((mm.rm_rad_m2 - expected_rm) / expected_rm).abs() < 1e-6,
            "RM (+B_par) mismatch: got {}, expected {}",
            mm.rm_rad_m2,
            expected_rm
        );
        assert!(
            ((mm.compton_y - expected_y) / expected_y).abs() < 1e-6,
            "Compton-y mismatch: got {}, expected {}",
            mm.compton_y,
            expected_y
        );
        assert!(
            ((mm.ksz_dt_uk - expected_ksz_uk) / expected_ksz_uk).abs() < 1e-6,
            "kSZ Delta T mismatch: got {}, expected {}",
            mm.ksz_dt_uk,
            expected_ksz_uk
        );
        assert!(mm.ksz_dt_uk < 0.0, "Receding gas (v_los > 0) must yield negative kSZ Delta T");

        // Cumulative LOS profile endpoints must match totals
        let last_los = res_pos.los_profile.last().unwrap();
        assert!(((last_los.dm_cum - expected_dm) / expected_dm).abs() < 1e-6);
        assert!(((last_los.rm_cum - expected_rm) / expected_rm).abs() < 1e-6);
        assert!(((last_los.y_cum - expected_y) / expected_y).abs() < 1e-6);

        // 2. Reversed ray along -z (-B_parallel, -v_los) -> exact opposite RM and kSZ signs, identical DM & y
        let ray_neg = RaySpec {
            origin_kpc: [0.0, 0.0, 100.0],
            direction: [0.0, 0.0, -1.0],
            length_kpc: l_kpc,
            step_kpc: None,
            num_samples: None,
            redshift: Some(z_red),
            hubble_flow: false,
        };
        let res_neg = index.cast_ray(&snap, &ray_neg);
        let mm_neg = res_neg.multi_messenger;
        assert!(((mm_neg.dm_pc_cm3 - expected_dm) / expected_dm).abs() < 1e-6);
        assert!(((mm_neg.rm_rad_m2 + expected_rm) / expected_rm).abs() < 1e-6);
        assert!(((mm_neg.compton_y - expected_y) / expected_y).abs() < 1e-6);
        assert!(((mm_neg.ksz_dt_uk + expected_ksz_uk) / expected_ksz_uk).abs() < 1e-6);
        assert!(mm_neg.rm_rad_m2 < 0.0);
        assert!(mm_neg.ksz_dt_uk > 0.0);

        // 3. Cosmological (1+z)^-2 scaling check at z = 0 vs z = 0.5
        let res_z0 = index.cast_ray(
            &snap,
            &RaySpec {
                redshift: Some(0.0),
                hubble_flow: false,
                ..ray_pos
            },
        );
        let rm_ratio = res_z0.multi_messenger.rm_rad_m2 / mm.rm_rad_m2;
        assert!(
            ((rm_ratio - (1.0 + z_red).powi(2)) / (1.0 + z_red).powi(2)).abs() < 1e-6,
            "RM redshift scaling ratio mismatch: got {rm_ratio}, expected {}",
            (1.0 + z_red).powi(2)
        );
    }

    #[test]
    fn test_absorption_path_length_dx_planck18_analytical() {
        use crate::cosmo_evolution::COSMO_OMEGA_M;

        // Exact analytical closed form for flat Lambda-CDM:
        // d/dz [ (2 / (3 Omega_m)) * E(z) ] = (1 + z)^2 / E(z)
        let exact_dx = |z1: f64, z2: f64| -> f64 {
            (2.0 / (3.0 * COSMO_OMEGA_M)) * (cosmo_e_z(z2) - cosmo_e_z(z1))
        };

        // Edge cases
        assert_eq!(absorption_path_length_dx(P18, 0.5, 0.5), 0.0);
        assert_eq!(absorption_path_length_dx(P18, 1.0, 0.5), 0.0);
        assert_eq!(absorption_path_length_dx(P18, f64::NAN, 1.0), 0.0);

        // Planck 2018 analytical verification across cosmic epochs including (0.0, 1.0)
        for &(z1, z2) in &[(0.0, 1.0), (0.0, 0.5), (0.5, 2.0), (2.0, 4.0), (0.0, 6.0)] {
            let num = absorption_path_length_dx(P18, z1, z2);
            let ana = exact_dx(z1, z2);
            let rel = (num - ana).abs() / ana;
            assert!(
                rel < 1e-12,
                "Delta X({z1}, {z2}) mismatch: GL16={num:.15}, exact={ana:.15}, rel={rel:.3e}"
            );
        }

        // Known Planck 2018 anchor: Delta X(0, 1) ~= 1.67214
        let dx01 = absorption_path_length_dx(P18, 0.0, 1.0);
        assert!((dx01 - 1.672_139_5).abs() < 1e-5, "Delta X(0, 1) = {dx01}");

        // Additivity: Delta X(z1, z2) + Delta X(z2, z3) == Delta X(z1, z3)
        let split = absorption_path_length_dx(P18, 0.2, 1.3) + absorption_path_length_dx(P18, 1.3, 3.1);
        let full = absorption_path_length_dx(P18, 0.2, 3.1);
        assert!((split - full).abs() < 1e-13);
    }

    #[test]
    fn test_advance_redshift_comoving_matches_planck18_comoving_distance() {
        // Integrate from z=0 by the Planck 2018 comoving distance to z=1 (~3396 Mpc)
        let d_c_z1_mpc = crate::lensing::comoving_distance_mpc(1.0);
        let z_recovered = advance_redshift_comoving(P18, 0.0, d_c_z1_mpc * 1000.0);
        assert!(
            (z_recovered - 1.0).abs() < 1e-5,
            "Comoving RK4 z(D_C(1)) = {z_recovered:.9}, expected 1.0"
        );

        // Strictly monotonic with comoving distance
        let mut z_prev = 0.25;
        for step in 1..=10 {
            let z_next = advance_redshift_comoving(P18, 0.25, step as f64 * 10_000.0);
            assert!(z_next > z_prev, "z(l) must increase strictly");
            z_prev = z_next;
        }
    }

    #[test]
    fn test_advance_redshift_proper_and_dx_per_proper_kpc_z0_z1_z2() {
        // Bahcall & Peebles (1969, ApJ, 156, L7) + Planck 2018 flat Lambda-CDM:
        //   dz / dl_prop = (1 + z) H(z) / c = (H0 / c) (1 + z) E(z)
        //   dX / dz      = (1 + z)^2 / E(z)
        //   dX / dl_prop = (H0 / c) (1 + z)^3
        let h0_over_c_per_kpc = (COSMO_H0_KMS_MPC * 1.0e-3) / C_LIGHT_KMS;
        let dl_prop_kpc = 0.1_f64; // small proper step so O(dz) variation < 2e-7

        // Edge cases
        assert_eq!(advance_redshift_proper(P18, 1.0, 0.0), 1.0);
        assert_eq!(advance_redshift_proper(P18, 1.0, -5.0), 1.0);
        assert_eq!(advance_redshift_proper(P18, 1.0, f64::NAN), 1.0);

        let mut dx_per_kpc_vals = [0.0_f64; 3];
        for (idx, &z0) in [0.0_f64, 1.0, 2.0].iter().enumerate() {
            let z_end = advance_redshift_proper(P18, z0, dl_prop_kpc);
            let dz = z_end - z0;
            let expected_dz_dl = h0_over_c_per_kpc * (1.0 + z0) * cosmo_e_z(z0);
            let rel_dz = ((dz / dl_prop_kpc) - expected_dz_dl).abs() / expected_dz_dl;
            assert!(
                rel_dz < 1e-6,
                "z={z0}: dz/dl_prop mismatch: got {:.12e}, expected {:.12e}, rel={rel_dz:.3e}",
                dz / dl_prop_kpc,
                expected_dz_dl
            );

            let dx = absorption_path_length_dx(P18, z0, z_end);
            let dx_per_kpc = dx / dl_prop_kpc;
            let expected_dx_dl = h0_over_c_per_kpc * (1.0 + z0).powi(3);
            let rel_dx = (dx_per_kpc - expected_dx_dl).abs() / expected_dx_dl;
            assert!(
                rel_dx < 1e-6,
                "z={z0}: dX/dl_prop mismatch: got {:.12e}, expected {:.12e}, rel={rel_dx:.3e}",
                dx_per_kpc,
                expected_dx_dl
            );

            // Must also agree with column_stats::absorption_path_per_kpc(z0)
            let col_stats_dx = crate::column_stats::absorption_path_per_kpc(COSMO_H0_KMS_MPC, z0);
            let rel_cs = (dx_per_kpc - col_stats_dx).abs() / col_stats_dx;
            assert!(
                rel_cs < 1e-6,
                "z={z0}: dX/dl_prop disagrees with column_stats ({col_stats_dx:.12e}), rel={rel_cs:.3e}"
            );

            dx_per_kpc_vals[idx] = dx_per_kpc;
        }

        // Exact (1 + z)^3 scaling relative to z = 0: 8x at z = 1, 27x at z = 2
        let ratio_z1 = dx_per_kpc_vals[1] / dx_per_kpc_vals[0];
        let ratio_z2 = dx_per_kpc_vals[2] / dx_per_kpc_vals[0];
        assert!(
            ((ratio_z1 - 8.0) / 8.0).abs() < 1e-6,
            "z=1 / z=0 dX/dl_prop ratio must be 8.0, got {ratio_z1:.10}"
        );
        assert!(
            ((ratio_z2 - 27.0) / 27.0).abs() < 1e-6,
            "z=2 / z=0 dX/dl_prop ratio must be 27.0, got {ratio_z2:.10}"
        );

        // Compound periodic ray through a z = 2 snapshot: chi = (1 + z_snap) s, so
        // dX/ds = (H0/c)(1 + z)^2 (1 + z_snap) and v_H(s) ~= H(z0) s at z_start = z_snap.
        let mut snap = lattice_snapshot(4, 25.0, 1.0e-3, |_| true); // 100 proper kpc box
        snap.meta.redshift = 2.0;
        let index = SpatialIndex::build(&snap);
        let total_len = 250.0_f64;
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [10.0, 50.0, 50.0],
            [1.0, 0.0, 0.0],
            total_len,
            2.0,
            true,
        );
        assert!(res.warnings.is_empty(), "z_start == z_snap must not warn: {:?}", res.warnings);
        let z_mid = 0.5 * (res.z_start + res.z_end);
        let expected_dx_mid = h0_over_c_per_kpc * (1.0 + z_mid).powi(2) * 3.0 * total_len;
        let rel_compound = (res.delta_x - expected_dx_mid).abs() / expected_dx_mid;
        assert!(
            rel_compound < 1e-6,
            "Compound ray delta_x at z=2 mismatch: got {:.12e}, expected {:.12e}, rel={rel_compound:.3e}",
            res.delta_x,
            expected_dx_mid
        );
        // Check Hubble flow slope v_H / s_prop ~= H(z=2) [km/s/kpc] on zero-peculiar lattice
        let expected_hz_per_kpc = COSMO_H0_KMS_MPC * cosmo_e_z(2.0) * 1.0e-3;
        let last = res.ray.samples.last().expect("compound ray has samples");
        let h_eff = last.v_los_kms / last.s_kpc;
        let rel_h = (h_eff - expected_hz_per_kpc).abs() / expected_hz_per_kpc;
        assert!(
            rel_h < 1e-3,
            "Compound ray Hubble flow H_eff={h_eff:.6e} km/s/kpc vs H(z=2)={expected_hz_per_kpc:.6e}, rel={rel_h:.3e}"
        );
    }

    #[test]
    fn test_snapshot_cosmology_drives_hubble_flow_z_of_s_and_dx() {
        // TNG runs use Planck 2015 (h = 0.6774, Omega_m = 0.3089, Omega_L = 0.6911; Planck
        // Collaboration XIII 2016, A&A 594, A13; Nelson et al. 2019, ComAC 6, 2). Rays through a
        // snapshot carrying that header must use it, not the Planck 2018 fallback.
        use crate::merger_tree::{PLANCK15_H0, PLANCK15_OMEGA_L, PLANCK15_OMEGA_M};
        let tng = FlatLcdmCosmology::from_header(PLANCK15_H0 / 100.0, PLANCK15_OMEGA_M, PLANCK15_OMEGA_L)
            .unwrap();
        let z0 = 2.0;
        let mut snap = lattice_snapshot(4, 25.0, 1.0e-3, |_| true); // zero peculiar velocity
        snap.meta.cosmology = Some(tng);
        snap.meta.redshift = z0;
        let index = SpatialIndex::build(&snap);
        let h_tng = tng.h0_kms_mpc * tng.e_z(z0) * 1.0e-3; // km/s per proper kpc

        // Single ray: v_H = H(z) (s - s_ref).
        let spec = RaySpec {
            origin_kpc: [1.0, 50.0, 50.0],
            direction: [1.0, 0.0, 0.0],
            length_kpc: 98.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(z0),
            hubble_flow: true,
        };
        let res = index.cast_ray(&snap, &spec);
        let (a, b) = (&res.samples[0], res.samples.last().unwrap());
        let slope = (b.v_los_kms - a.v_los_kms) / (b.s_kpc - a.s_kpc);
        assert!((slope / h_tng - 1.0).abs() < 1e-12, "slope {slope} vs H_TNG {h_tng}");
        let h_p18 = P18.h0_kms_mpc * P18.e_z(z0) * 1.0e-3;
        assert!((slope / h_p18 - 1.0).abs() > 2e-3, "must differ from Planck 2018 (0.35% at z = 2)");

        // Compound ray: z(s), dX and the reported cosmology follow the header.
        let total_len = 250.0;
        let c = cast_compound_periodic_ray(&snap, &index, [10.0, 50.0, 50.0], [1.0, 0.0, 0.0], total_len, z0, true);
        assert_eq!(c.cosmology, tng);
        let chi = (1.0 + z0) * total_len;
        assert!((c.z_end - advance_redshift_comoving(tng, z0, chi)).abs() < 1e-12);
        assert!((c.z_end - advance_redshift_comoving(P18, z0, chi)).abs() > 1e-9);
        let z_mid = 0.5 * (c.z_start + c.z_end);
        let dx_mid = tng.h0_kms_mpc * 1.0e-3 / C_LIGHT_KMS * (1.0 + z_mid).powi(2) * chi;
        assert!((c.delta_x / dx_mid - 1.0).abs() < 1e-6);

        // No header cosmology keeps the documented Planck 2018 fallback.
        snap.meta.cosmology = None;
        let c18 = cast_compound_periodic_ray(&snap, &index, [10.0, 50.0, 50.0], [1.0, 0.0, 0.0], total_len, z0, true);
        assert_eq!(c18.cosmology, P18);
    }

    #[test]
    fn test_compound_periodic_ray_conservation_wraps_and_hubble_flow() {
        // Uniform periodic cubic box [0, 100)^3 kpc with 5^3 Voronoi lattice cells
        let (m, h, nh) = (5usize, 20.0_f32, 1.0e-3_f32);
        let side = m as f64 * h as f64; // 100 kpc
        let snap = lattice_snapshot(m, h, nh, |_| true);
        let index = SpatialIndex::build(&snap);

        // 1. Axis-aligned ray spanning 3.5 periodic box lengths (350 kpc -> 4 segments / 3 wraps)
        let total_len = 3.5 * side;
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [10.0, 50.0, 50.0],
            [1.0, 0.0, 0.0],
            total_len,
            0.2,
            true,
        );
        assert_eq!(res.box_origin_kpc, [0.0, 0.0, 0.0]);
        assert!((res.box_size_kpc - side).abs() < 1e-12);
        assert!(res.n_wraps >= 4, "3.5 box lengths from x=10 must span 4 segments, got {}", res.n_wraps);

        // Exact path-length conservation |sum(dl) - L| < 1e-10 kpc (Invariant C3)
        let sum_dl: f64 = res.ray.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            (sum_dl - total_len).abs() < 1e-10,
            "Path length not conserved: sum_dl={sum_dl:.15}, L={total_len:.15}"
        );
        assert!((res.covered_length_kpc - total_len).abs() < 1e-10);

        // Exact column density scaling on uniform periodic box: N_H = n_H * L_total
        let expected_nh = nh as f64 * total_len * KPC_TO_CM;
        assert!(
            ((res.ray.total_nh_cm2 - expected_nh) / expected_nh).abs() < 1e-10,
            "Periodic N_H mismatch: got {:.6e}, expected {:.6e}",
            res.ray.total_nh_cm2,
            expected_nh
        );

        // Segment continuity: s_end[k] == s_start[k+1], z_end[k] == z_start[k+1], sum(dx) == total dx
        let mut seg_dx_sum = 0.0;
        let mut seg_len_sum = 0.0;
        for w in res.segments.windows(2) {
            assert!((w[0].s_end_kpc - w[1].s_start_kpc).abs() < 1e-12);
            assert!((w[0].z_end - w[1].z_start).abs() < 1e-12);
            assert!(w[1].z_end > w[0].z_end);
        }
        for seg in &res.segments {
            seg_dx_sum += seg.delta_x;
            seg_len_sum += seg.length_kpc;
        }
        assert!((seg_len_sum - total_len).abs() < 1e-10);
        assert!((seg_dx_sum - res.delta_x).abs() < 1e-12);
        assert!(res.delta_z > 0.0 && res.delta_x > 0.0);

        // Strict monotonic redshift & Hubble-flow v_los progression across samples
        assert_eq!(res.sample_redshifts.len(), res.ray.samples.len());
        for pair in res.sample_redshifts.windows(2) {
            assert!(pair[1] > pair[0], "sample_redshifts must be strictly increasing");
        }
        for pair in res.ray.samples.windows(2) {
            assert!(
                pair[1].v_los_kms > pair[0].v_los_kms,
                "hubble_flow=true on zero-peculiar lattice must yield strictly increasing v_los"
            );
        }

        // 2. Oblique 3D ray with negative components spanning > 4 box lengths
        let oblique_len = 425.0;
        let res_oblique = cast_compound_periodic_ray(
            &snap,
            &index,
            [23.0, 77.0, 15.0],
            [0.6, -0.5, 0.624_499_8],
            oblique_len,
            0.5,
            false,
        );
        assert!(res_oblique.n_wraps >= 5, "oblique 425 kpc ray in 100 kpc box must wrap >= 5 times, got {}", res_oblique.n_wraps);
        let sum_dl_oblique: f64 = res_oblique.ray.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            (sum_dl_oblique - oblique_len).abs() < 1e-10,
            "Oblique periodic path conservation failed: {sum_dl_oblique:.15} vs {oblique_len:.15}"
        );
        // With hubble_flow = false on zero-velocity lattice, v_los must remain exactly 0.0
        assert!(res_oblique.ray.samples.iter().all(|s| s.v_los_kms == 0.0));
    }

    #[test]
    fn test_voronoi_bisector_refinement_exceeding_16_cells_no_truncation() {
        // Coarse diffuse CGM cell at origin (hsml = 50 kpc -> initial forward probe
        // delta = 15.0 kpc) bordering 20 dense fine cells placed at geometric spacing
        // x_k = 15.0 * 2^{-k} for k = 0..20 along the +x ray, plus a trailing cell at
        // x = 20.0. On the first step from cell 0, each analytical bisector halves x
        // (15 -> 7.5 -> 3.75 -> ...), so >16 intervening cells exhaust the 16-iteration
        // refinement loop. The raycaster must fall back safely via bisection without
        // leaving t_face == length_kpc or silently truncating the sightline.
        let n_fine = 20usize;
        let n_cells = 1 + n_fine + 1;
        let mut x_kpc = Vec::with_capacity(n_cells);
        let mut nh_cm3 = Vec::with_capacity(n_cells);
        let mut hsml_kpc = Vec::with_capacity(n_cells);

        // Cell 0: diffuse coarse CGM cell at x = 0
        x_kpc.push(0.0_f32);
        nh_cm3.push(1.0e-5_f32);
        hsml_kpc.push(50.0_f32);

        // Cells 1..=20: fine dense cells from x = 15 * 2^-19 up to x = 15.0
        let mut fine_xs: Vec<f64> = (0..n_fine)
            .map(|k| 15.0_f64 * 2.0_f64.powi(-((n_fine - 1 - k) as i32)))
            .collect();
        fine_xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for &fx in &fine_xs {
            x_kpc.push(fx as f32);
            nh_cm3.push(1.0_f32);
            hsml_kpc.push(0.05_f32);
        }

        // Trailing cell at x = 20.0
        x_kpc.push(20.0_f32);
        nh_cm3.push(1.0e-2_f32);
        hsml_kpc.push(1.0_f32);

        use crate::snapshot::{SimFormat, SnapshotMeta};
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test_voronoi_gt16_refinement".into(),
                format: SimFormat::Synthetic,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 40.0,
                center_kpc: [10.0, 0.0, 0.0],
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
            x_kpc,
            y_kpc: vec![0.0_f32; n_cells],
            z_kpc: vec![0.0_f32; n_cells],
            vx_kms: vec![0.0_f32; n_cells],
            vy_kms: vec![0.0_f32; n_cells],
            vz_kms: vec![0.0_f32; n_cells],
            nh_cm3,
            temp_k: vec![1.0e4_f32; n_cells],
            metallicity_zsun: vec![0.3_f32; n_cells],
            hsml_kpc,
            mass_msun: vec![1.0e4_f32; n_cells],
            x_hi: vec![0.0_f32; n_cells],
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

        let index = SpatialIndex::build(&snap);
        let length_kpc = 20.0_f64;
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, 0.0],
            direction: [1.0, 0.0, 0.0],
            length_kpc,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &ray);

        // 1. Exact path-length conservation: sum(dl) == length_kpc
        let sum_dl: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            (sum_dl - length_kpc).abs() < 1e-8,
            "path length not conserved: sum_dl={sum_dl:.12}, expected {length_kpc:.12}"
        );
        assert!(
            (res.multi_messenger.covered_path_kpc - length_kpc).abs() < 1e-8,
            "covered_path_kpc={:.12} != {length_kpc:.12}",
            res.multi_messenger.covered_path_kpc
        );

        // 2. Ray must traverse all 22 Voronoi cells (not truncate after cell 0)
        assert_eq!(
            res.samples.len(),
            n_cells,
            "expected ray to traverse all {n_cells} Voronoi cells without truncation, got {}",
            res.samples.len()
        );

        // 3. Exact analytical per-cell column density conservation
        // Exact 1D Voronoi boundaries are midpoints between consecutive seeds:
        //   cell 0: [0, 0.5 * x_1]
        //   cell k (1..=20): [0.5 * (x_{k-1} + x_k), 0.5 * (x_k + x_{k+1})]
        //   cell 21 (x=20): [0.5 * (15 + 20) = 17.5, 20.0]
        let seeds: Vec<f64> = snap.x_kpc.iter().map(|&v| v as f64).collect();
        let mut expected_nh_cm2 = 0.0_f64;
        for i in 0..n_cells {
            let s_lo = if i == 0 {
                0.0
            } else {
                0.5 * (seeds[i - 1] + seeds[i])
            };
            let s_hi = if i + 1 == n_cells {
                length_kpc
            } else {
                0.5 * (seeds[i] + seeds[i + 1])
            };
            let exact_dl = s_hi - s_lo;
            expected_nh_cm2 += (snap.nh_cm3[i] as f64) * exact_dl * KPC_TO_CM;
            assert!(
                (res.samples[i].dl_kpc - exact_dl).abs() < 1e-5,
                "cell {i} path length mismatch: got {:.8}, exact {exact_dl:.8}",
                res.samples[i].dl_kpc
            );
        }
        let rel_nh_err = (res.total_nh_cm2 - expected_nh_cm2).abs() / expected_nh_cm2;
        assert!(
            rel_nh_err < 1e-5,
            "total column density mismatch: got {:.6e}, expected {:.6e} (rel={rel_nh_err:.3e})",
            res.total_nh_cm2,
            expected_nh_cm2
        );
    }

    /// A cell 0.2 pc long on the ray, 200 kpc from the origin: up to 0.9.5 it fell between the two
    /// lookups 0.19 pc before and after the face of its neighbours.
    #[test]
    fn a_crossing_shorter_than_the_f32_step_far_from_the_origin_is_found() {
        // Seeds at 199, 200 and 201 kpc. The middle one stands h off the ray, so it owns 1 - h^2.
        let h = 0.9999_f32;
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(3)).unwrap();
        snap.meta.box_size_kpc = 1000.0;
        (snap.x_kpc, snap.y_kpc, snap.z_kpc) = (vec![199.0, 200.0, 201.0], vec![0.0, h, 0.0], vec![0.0; 3]);
        snap.hsml_kpc = vec![1.0; 3];
        let index = SpatialIndex::build(&snap);
        let segs = index.trace_voronoi_bisector_unclipped(&snap, [199.0, 0.0, 0.0], [1.0, 0.0, 0.0], 2.0, None);
        assert_eq!(segs.iter().map(|s| s.0).collect::<Vec<_>>(), [0, 1, 2]);
        let want = 1.0 - (h as f64).powi(2);
        assert!((segs[1].2 - want).abs() < 1e-12, "{} kpc instead of {want}", segs[1].2);
        assert!((segs.iter().map(|s| s.2).sum::<f64>() - 2.0).abs() < 1e-12);
    }

    #[test]
    fn test_voronoi_bisector_refinement_32_narrow_near_origin_cells_zero_skips() {
        // Regression test for near-origin f32 distinguishability & forward-probe overshoot:
        // n_fine = 32 geometrically spaced cells x_k = 15 * 2^{-k} (smallest seed ~6.98e-9 kpc,
        // well below 1e-7 kpc and narrower than a 1e-6 kpc probe). Both the bisection fallback
        // and the analytical refinement loop must resolve every f32-distinct cell with zero
        // skipped cells and exact path-length & column-density conservation.
        let n_fine = 32usize;
        let n_cells = 1 + n_fine + 1;
        let mut x_kpc = Vec::with_capacity(n_cells);
        let mut nh_cm3 = Vec::with_capacity(n_cells);
        let mut hsml_kpc = Vec::with_capacity(n_cells);

        // Cell 0: coarse diffuse CGM cell at origin
        x_kpc.push(0.0_f32);
        nh_cm3.push(1.0e-5_f32);
        hsml_kpc.push(50.0_f32);

        // Cells 1..=32: narrow geometrically spaced cells from 15 * 2^-31 (~6.98e-9 kpc) to 15.0 kpc
        let mut fine_xs: Vec<f64> = (0..n_fine)
            .map(|k| 15.0_f64 * 2.0_f64.powi(-((n_fine - 1 - k) as i32)))
            .collect();
        fine_xs.sort_by(|a, b| a.partial_cmp(b).unwrap());
        for (idx, &fx) in fine_xs.iter().enumerate() {
            x_kpc.push(fx as f32);
            nh_cm3.push(1.0_f32 + 0.05_f32 * (idx as f32));
            hsml_kpc.push(0.05_f32);
        }

        // Trailing cell at x = 20.0
        x_kpc.push(20.0_f32);
        nh_cm3.push(1.0e-2_f32);
        hsml_kpc.push(1.0_f32);

        use crate::snapshot::{SimFormat, SnapshotMeta};
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test_voronoi_32_narrow_near_origin".into(),
                format: SimFormat::Synthetic,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: 40.0,
                center_kpc: [10.0, 0.0, 0.0],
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
            x_kpc,
            y_kpc: vec![0.0_f32; n_cells],
            z_kpc: vec![0.0_f32; n_cells],
            vx_kms: vec![0.0_f32; n_cells],
            vy_kms: vec![0.0_f32; n_cells],
            vz_kms: vec![0.0_f32; n_cells],
            nh_cm3,
            temp_k: vec![1.0e4_f32; n_cells],
            metallicity_zsun: vec![0.3_f32; n_cells],
            hsml_kpc,
            mass_msun: vec![1.0e4_f32; n_cells],
            x_hi: vec![0.0_f32; n_cells],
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

        let index = SpatialIndex::build(&snap);
        let length_kpc = 20.0_f64;
        let ray = RaySpec {
            origin_kpc: [0.0, 0.0, 0.0],
            direction: [1.0, 0.0, 0.0],
            length_kpc,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &ray);

        // 1. Exact path-length conservation
        let sum_dl: f64 = res.samples.iter().map(|s| s.dl_kpc).sum();
        assert!(
            (sum_dl - length_kpc).abs() < 1e-10,
            "path length not conserved: sum_dl={sum_dl:.15}, expected {length_kpc:.15}"
        );
        assert!(
            (res.multi_messenger.covered_path_kpc - length_kpc).abs() < 1e-10,
            "covered_path_kpc={:.15} != {length_kpc:.15}",
            res.multi_messenger.covered_path_kpc
        );

        // 2. Zero skipped cells: all 34 Voronoi cells must be visited
        assert_eq!(
            res.samples.len(),
            n_cells,
            "expected all {n_cells} cells traversed with zero skips, got {}",
            res.samples.len()
        );

        // 3. Exact per-cell path length (including sub-1e-8 kpc near-origin cells) and identity
        let seeds: Vec<f64> = snap.x_kpc.iter().map(|&v| v as f64).collect();
        let mut expected_nh_cm2 = 0.0_f64;
        for i in 0..n_cells {
            let s_lo = if i == 0 {
                0.0
            } else {
                0.5 * (seeds[i - 1] + seeds[i])
            };
            let s_hi = if i + 1 == n_cells {
                length_kpc
            } else {
                0.5 * (seeds[i] + seeds[i + 1])
            };
            let exact_dl = s_hi - s_lo;
            expected_nh_cm2 += (snap.nh_cm3[i] as f64) * exact_dl * KPC_TO_CM;

            assert!(
                (res.samples[i].nh_cm3 - snap.nh_cm3[i] as f64).abs() < 1e-6,
                "cell {i} identity mismatch: got nh={}, expected {}",
                res.samples[i].nh_cm3,
                snap.nh_cm3[i]
            );
            let rel_dl_err = (res.samples[i].dl_kpc - exact_dl).abs() / exact_dl;
            assert!(
                rel_dl_err < 1e-6,
                "cell {i} (x={:.3e}) path length mismatch: got {:.12e}, exact {exact_dl:.12e} (rel={rel_dl_err:.3e})",
                seeds[i],
                res.samples[i].dl_kpc
            );
        }
        let rel_nh_err = (res.total_nh_cm2 - expected_nh_cm2).abs() / expected_nh_cm2;
        assert!(
            rel_nh_err < 1e-10,
            "total column density mismatch: got {:.12e}, expected {:.12e} (rel={rel_nh_err:.3e})",
            res.total_nh_cm2,
            expected_nh_cm2
        );
    }

    #[test]
    fn test_compound_periodic_ray_lut_and_parallel_equivalence() {
        // 1. Verify RedshiftLut matches both exact fine-step RK4 (< 1e-12 across Gpc rays)
        //    and advance_redshift_comoving (< 1e-11) while remaining strictly monotonic.
        //    The snapshot is at z_start, so chi = (1 + z0) s.
        let fine_rk4 = |z_start: f64, dl_kpc: f64| -> f64 {
            if dl_kpc <= 0.0 {
                return z_start;
            }
            let h0_over_c = (COSMO_H0_KMS_MPC * 1.0e-3) / C_LIGHT_KMS;
            let dz_dl = |z: f64| -> f64 { (1.0 + z_start) * h0_over_c * cosmo_e_z(z) };
            let n_steps = ((dl_kpc / 100.0).ceil() as usize).max(1);
            let h = dl_kpc / (n_steps as f64);
            let mut z = z_start;
            for _ in 0..n_steps {
                let k1 = dz_dl(z);
                let k2 = dz_dl(z + 0.5 * h * k1);
                let k3 = dz_dl(z + 0.5 * h * k2);
                let k4 = dz_dl(z + h * k3);
                z += (h / 6.0) * (k1 + 2.0 * k2 + 2.0 * k3 + k4);
            }
            z
        };

        // Physically valid cosmological rays spanning z = 0..~10 (within the finite lookback horizon)
        for &(z0, total_len) in &[
            (0.0, 50_000.0),
            (0.0, 500_000.0),
            (0.0, 1_500_000.0),
            (0.5, 500_000.0),
            (0.5, 1_000_000.0),
            (2.0, 400_000.0),
            (5.0, 100_000.0),
        ] {
            let lut = RedshiftLut::new(P18, z0, total_len, 1.0 + z0);
            let mut prev_z = z0;
            for k in 0..=200 {
                let s = total_len * (k as f64) / 200.0;
                let z_lut = lut.eval(s);
                let z_exact = fine_rk4(z0, s);
                let exact_rel_err = (z_lut - z_exact).abs() / z_exact.max(1.0);
                assert!(
                    exact_rel_err < 1e-11,
                    "RedshiftLut vs fine RK4 mismatch at z0={z0}, L={total_len}, s={s}: lut={z_lut:.15}, exact={z_exact:.15}, rel_err={exact_rel_err:.3e}"
                );
                if z0 <= 1.0 && total_len <= 500_000.0 {
                    let z_ref = advance_redshift_comoving(P18, z0, (1.0 + z0) * s);
                    let rel_err = (z_lut - z_ref).abs() / z_ref.max(1.0);
                    assert!(
                        rel_err < 1e-11,
                        "RedshiftLut vs advance_redshift_comoving mismatch at z0={z0}, L={total_len}, s={s}: lut={z_lut:.15}, ref={z_ref:.15}, rel_err={rel_err:.3e}"
                    );
                }
                if k > 0 {
                    assert!(
                        z_lut >= prev_z,
                        "RedshiftLut non-monotonic at k={k}: {z_lut} < {prev_z}"
                    );
                }
                prev_z = z_lut;
            }
            let z_end_exact = fine_rk4(z0, total_len);
            assert!((lut.z_end() - z_end_exact).abs() / z_end_exact.max(1.0) < 1e-11);
        }

        // 2. Verify cast_compound_periodic_ray across multiple periodic wraps preserves
        //    exact path length and < 1e-11 redshift equivalence against direct RK4.
        let l_box = 200.0;
        let snap = periodic_demo(1024, l_box as f32);
        let index = SpatialIndex::build(&snap);
        let total_len = 4.35 * l_box;
        let z0 = 0.75;
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [12.3, 45.6, 78.9],
            [0.61, 0.53, 0.59],
            total_len,
            z0,
            true,
        );
        assert!(res.n_wraps >= 4, "expected >= 4 wraps, got {}", res.n_wraps);
        assert!(
            (res.covered_length_kpc - total_len).abs() < 1e-9,
            "path length mismatch: {} vs {}",
            res.covered_length_kpc,
            total_len
        );
        assert!(res.periodic);
        let chi = compound_chi_per_box_kpc(snap.meta.redshift, z0);
        let z_at = |s: f64| advance_redshift_comoving(P18, z0, chi * s);
        for (sample, &z_cell) in res.ray.samples.iter().zip(res.sample_redshifts.iter()) {
            let z_ref = z_at(sample.s_kpc);
            let err = (z_cell - z_ref).abs();
            assert!(
                err < 1e-11,
                "sample redshift mismatch at s={}: got {z_cell:.15}, ref {z_ref:.15}, err={err:.3e}",
                sample.s_kpc
            );
        }
        for seg in &res.segments {
            assert!((seg.z_start - z_at(seg.s_start_kpc)).abs() < 1e-11);
            assert!((seg.z_end - z_at(seg.s_end_kpc)).abs() < 1e-11);
        }
        assert!((res.z_end - z_at(total_len)).abs() < 1e-11);
    }

    #[test]
    fn test_compound_periodic_ray_multi_batch_wrap_consistency() {
        // Exercise > 256 periodic wraps so batched parallel tracing drains multiple batches
        // cleanly without losing wrap ordering, cell counts, or path conservation.
        let l_box = 200.0;
        let snap = periodic_demo(128, l_box as f32);
        let index = SpatialIndex::build(&snap);
        let total_len = 280.3 * l_box;
        let z0 = 0.25;
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [17.5, 31.2, 64.8],
            [0.98, 0.14, 0.14],
            total_len,
            z0,
            true,
        );
        assert!(
            res.n_wraps > 256,
            "expected > 256 wraps to span multiple trace batches, got {}",
            res.n_wraps
        );
        assert_eq!(res.segments.len(), res.n_wraps);
        assert!(
            (res.covered_length_kpc - total_len).abs() < 1e-6,
            "multi-batch path conservation mismatch: {} vs {}",
            res.covered_length_kpc,
            total_len
        );
        let seg_cell_sum: usize = res.segments.iter().map(|s| s.num_cells).sum();
        assert_eq!(seg_cell_sum, res.ray.samples.len());
        for (i, seg) in res.segments.iter().enumerate() {
            assert_eq!(seg.wrap_index, i);
            if i > 0 {
                assert!(
                    (seg.s_start_kpc - res.segments[i - 1].s_end_kpc).abs() < 1e-9,
                    "segment discontinuity at wrap {i}"
                );
            }
        }
        for w in res.ray.samples.windows(2) {
            assert!(
                w[1].s_kpc >= w[0].s_kpc,
                "samples out of order across batches: {} < {}",
                w[1].s_kpc,
                w[0].s_kpc
            );
        }
    }

    #[test]
    fn test_cast_ray_rejects_invalid_and_degenerate_specs() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let index = SpatialIndex::build(&snap);
        let mk = |origin_kpc: [f64; 3], direction: [f64; 3], length_kpc: f64| RaySpec {
            origin_kpc,
            direction,
            length_kpc,
            step_kpc: None,
            num_samples: None,
            redshift: None,
            hubble_flow: false,
        };
        let invalid_specs = [
            mk([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], f64::NAN),
            mk([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], f64::INFINITY),
            mk([0.0, 0.0, 0.0], [1.0, 0.0, 0.0], -10.0),
            mk([f64::NAN, 0.0, 0.0], [1.0, 0.0, 0.0], 100.0),
            mk([0.0, 0.0, 0.0], [f64::INFINITY, 0.0, 0.0], 100.0),
            mk([0.0, 0.0, 0.0], [0.0, 0.0, 0.0], 100.0),
            mk([0.0, 0.0, 0.0], [1e-13, 0.0, 0.0], 100.0),
        ];

        for spec in &invalid_specs {
            let res = index.cast_ray(&snap, spec);
            assert!(res.samples.is_empty(), "expected empty samples for {spec:?}");
            assert!(res.los_profile.is_empty());
            assert_eq!(res.total_nh_cm2, 0.0);
            assert!(res.multi_messenger.path_length_kpc.is_finite());
        }
    }

    #[test]
    fn test_advance_redshift_proper_and_lut_cap_at_horizon_without_inf_or_nan() {
        // Beyond the cosmic lookback horizon c * t_univ(0) ~ 4.2e6 kpc
        for &dl in &[5.0e6, 5.0e7, 1.0e12] {
            let z = advance_redshift_proper(P18, 0.0, dl);
            assert!(z.is_finite(), "advance_redshift_proper(P18, 0, {dl}) must be finite, got {z}");
            assert!(
                (0.0..=Z_HORIZON_MAX).contains(&z),
                "expected z in [0, {Z_HORIZON_MAX}], got {z}"
            );
            assert!(
                (z - Z_HORIZON_MAX).abs() < 1e-12,
                "expected horizon saturation at Z_HORIZON_MAX for dl={dl}, got {z}"
            );

            let zc = advance_redshift_comoving(P18, 0.0, dl * 10.0);
            assert!(zc.is_finite() && (zc - Z_HORIZON_MAX).abs() < 1e-12, "comoving cap: {zc}");
            let lut = RedshiftLut::new(P18, 0.0, dl, 1.0);
            assert!(lut.z_end().is_finite() && lut.z_end() <= Z_HORIZON_MAX);
            for frac in [0.0, 0.25, 0.5, 0.85, 0.99, 1.0, 1.5] {
                let s = frac * dl;
                let z_eval = lut.eval(s);
                assert!(
                    z_eval.is_finite() && (0.0..=Z_HORIZON_MAX).contains(&z_eval),
                    "RedshiftLut::eval({s}) produced non-finite or out-of-range {z_eval}"
                );
            }
        }

        // Non-finite inputs must also remain finite
        assert_eq!(advance_redshift_proper(P18, f64::NAN, 100.0), 0.0);
        assert_eq!(advance_redshift_proper(P18, f64::INFINITY, 100.0), 0.0);
        assert_eq!(advance_redshift_proper(P18, 0.5, f64::INFINITY), 0.5);
        assert_eq!(advance_redshift_proper(P18, 0.5, f64::NAN), 0.5);
    }

    #[test]
    fn test_cast_compound_periodic_ray_truncates_at_cosmic_horizon() {
        let horizon_z0 = max_proper_length_to_horizon_kpc(P18, 0.0);
        let horizon_z20 = max_proper_length_to_horizon_kpc(P18, 20.0);
        assert!(
            (4.0e6..=4.5e6).contains(&horizon_z0),
            "expected c*t_univ(z=0) ~ 4.2e6 kpc, got {horizon_z0}"
        );
        assert!(
            (5.0e4..=6.0e4).contains(&horizon_z20),
            "expected c*t_univ(z=20) ~ 5.5e4 kpc, got {horizon_z20}"
        );
        assert_eq!(max_proper_length_to_horizon_kpc(P18, Z_HORIZON_MAX), 0.0);
        assert_eq!(max_proper_length_to_horizon_kpc(P18, f64::NAN), 0.0);

        // 10 Mpc periodic box (8 cells) at z_snap = 20: the comoving distance from z = 20 to
        // Z_HORIZON_MAX (~3 Gpc) is ~143 box Mpc, so a 500 Mpc request is cut.
        let mut snap = lattice_snapshot(2, 5_000.0, 1.0e-3, |_| true);
        snap.meta.redshift = 20.0;
        let index = SpatialIndex::build(&snap);
        let horizon_z20 = max_comoving_length_to_horizon_kpc(P18, 20.0) / 21.0;
        let requested_len = 500_000.0_f64;
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [1_000.0, 5_000.0, 5_000.0],
            [1.0, 0.0, 0.0],
            requested_len,
            20.0,
            true,
        );

        // Must truncate to the lookback horizon instead of continuing 445 Mpc past Big Bang at z=1000
        assert!(
            (res.total_length_kpc - horizon_z20).abs() < 1e-6,
            "expected truncated total_length_kpc={}, got {}",
            horizon_z20,
            res.total_length_kpc
        );
        assert!(
            res.total_length_kpc < 0.5 * requested_len,
            "ray was not truncated at cosmic horizon: {}",
            res.total_length_kpc
        );
        assert!(res.truncated && res.warnings.iter().any(|w| w.contains("horizon")));
        assert!(
            (res.covered_length_kpc - res.total_length_kpc).abs() < 1e-6,
            "covered_length_kpc={} must match truncated total_length_kpc={}",
            res.covered_length_kpc,
            res.total_length_kpc
        );
        assert!(res.z_end.is_finite() && res.z_end <= Z_HORIZON_MAX);
        assert!(res.ray.samples.iter().all(|s| s.s_kpc <= res.total_length_kpc + 1e-6));
        assert!(res.sample_redshifts.iter().all(|&z| z.is_finite() && (20.0..=Z_HORIZON_MAX).contains(&z)));
        assert!(res.ray.total_nh_cm2.is_finite() && res.ray.total_nh_cm2 > 0.0);

        // Starting at or beyond Z_HORIZON_MAX yields an empty 0-length ray
        let at_horizon = cast_compound_periodic_ray(
            &snap,
            &index,
            [1_000.0, 5_000.0, 5_000.0],
            [1.0, 0.0, 0.0],
            50_000.0,
            Z_HORIZON_MAX,
            true,
        );
        assert_eq!(at_horizon.total_length_kpc, 0.0);
        assert_eq!(at_horizon.covered_length_kpc, 0.0);
        assert!(at_horizon.ray.samples.is_empty());
        assert!(at_horizon.segments.is_empty());
    }

    #[test]
    fn test_cast_compound_periodic_ray_rejects_nan_origin_and_zero_direction() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let index = SpatialIndex::build(&snap);
        for (origin, dir) in [
            ([f64::NAN, 0.0, 0.0], [0.0, 1.0, 0.0]),
            ([f64::INFINITY, 0.0, 0.0], [1.0, 0.0, 0.0]),
            ([0.0, 0.0, 0.0], [0.0, 0.0, 0.0]),
            ([0.0, 0.0, 0.0], [f64::NAN, 1.0, 0.0]),
        ] {
            let res = cast_compound_periodic_ray(&snap, &index, origin, dir, 500.0, 0.0, false);
            assert_eq!(res.n_wraps, 0);
            assert_eq!(res.covered_length_kpc, 0.0);
            assert!(res.segments.is_empty());
            assert!(res.ray.samples.is_empty());
            assert_eq!(res.ray.total_nh_cm2, 0.0);
        }
    }

    #[test]
    fn test_cast_compound_periodic_ray_slab_cap_keeps_metrics_consistent() {
        let snap = periodic_demo(64, 100.0);
        let index = SpatialIndex::build(&snap);
        // Request 200,000 kpc in a 100 kpc box (2,000 axis-aligned wraps > MAX_COMPOUND_RAY_SLAB_SEGMENTS = 1,024).
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [10.0, 20.0, 30.0],
            [1.0, 0.0, 0.0],
            200_000.0,
            0.0,
            false,
        );
        assert_eq!(res.n_wraps, MAX_COMPOUND_RAY_SLAB_SEGMENTS);
        assert!(res.truncated, "slab-cap truncation must be flagged");
        assert!(res.warnings.iter().any(|w| w.contains("box segments")), "{:?}", res.warnings);
        let seg_sum: f64 = res.segments.iter().map(|s| s.length_kpc).sum();
        assert!(
            (res.total_length_kpc - seg_sum).abs() < 1e-6,
            "total_length_kpc ({}) must equal actual traced segment sum ({seg_sum})",
            res.total_length_kpc
        );
        assert!(
            (res.ray.multi_messenger.path_length_kpc - res.total_length_kpc).abs() < 1e-6,
            "multi_messenger.path_length_kpc must match actual traced total_length_kpc"
        );
        assert!(
            (res.covered_length_kpc - res.total_length_kpc).abs() / res.total_length_kpc.max(1.0)
                < 1e-3,
            "covered_length_kpc ({}) must match actual traced total_length_kpc ({})",
            res.covered_length_kpc,
            res.total_length_kpc
        );
        let chi = compound_chi_per_box_kpc(snap.meta.redshift, 0.0);
        let expected_z_end = RedshiftLut::new(P18, 0.0, res.total_length_kpc, chi).z_end();
        assert!(
            (res.z_end - expected_z_end).abs() < 1e-9,
            "z_end ({}) must match redshift at actual traced length ({expected_z_end})",
            res.z_end
        );
    }

    #[test]
    fn test_cast_rays_batch_matches_single_ray_casts() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let index = SpatialIndex::build(&snap);
        let specs = vec![
            RaySpec {
                origin_kpc: [-50.0, 10.0, 0.0],
                direction: [1.0, 0.0, 0.0],
                length_kpc: 100.0,
                step_kpc: None,
                num_samples: Some(32),
                redshift: Some(0.0),
                hubble_flow: false,
            },
            RaySpec {
                origin_kpc: [0.0, -50.0, 15.0],
                direction: [0.0, 1.0, 0.0],
                length_kpc: 100.0,
                step_kpc: None,
                num_samples: Some(32),
                redshift: Some(0.0),
                hubble_flow: false,
            },
        ];
        let batch = index.cast_rays_batch(&snap, &specs);
        assert_eq!(batch.len(), specs.len());
        for (res, spec) in batch.iter().zip(specs.iter()) {
            let single = index.cast_ray(&snap, spec);
            assert_eq!(res.samples.len(), single.samples.len());
            assert!((res.total_nh_cm2 - single.total_nh_cm2).abs() <= 1e-12 * single.total_nh_cm2.max(1.0));
        }
    }

    #[test]
    fn perf_b53_raycast_hoisted_mm_unzip_and_los_profile_parity() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(1024)).unwrap();
        let index = SpatialIndex::build(&snap);
        let z_red = 0.35;
        let spec = RaySpec {
            origin_kpc: [-60.0, 12.0, -8.0],
            direction: [1.0, 0.05, 0.02],
            length_kpc: 120.0,
            step_kpc: Some(0.3),
            num_samples: None,
            redshift: Some(z_red),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &spec);
        assert!(res.samples.len() > 6);

        // Exercise bucketed ln(T) extremum selection in build_los_profile with a small cap
        let dummy_cum = vec![(0.0, 0.0, 0.0); res.samples.len()];
        let compact_los = build_los_profile(&res.samples, &dummy_cum, 0.0, 6);
        assert!(!compact_los.is_empty() && compact_los.len() <= 6);

        // Verify hoisted multi-messenger integrals match unhoisted reference formula to <= 1e-12
        let inv_1pz = 1.0 / (1.0 + z_red);
        let tsz_pref = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K;
        let ksz_pref = -(SIGMA_T_CM2 / C_CMS) * 1.0e5;
        let mut dm_ref = 0.0;
        let mut y_ref = 0.0;
        let mut ksz_ref = 0.0;
        for s in &res.samples {
            let ne = snap.electron_density(s.cell_index);
            dm_ref += ne * inv_1pz * (s.dl_kpc * KPC_TO_PC);
            y_ref += tsz_pref * ne * s.temp_k.max(0.0) * (s.dl_kpc * KPC_TO_CM);
            ksz_ref += ksz_pref * ne * s.v_los_kms * (s.dl_kpc * KPC_TO_CM);
        }
        assert!((res.multi_messenger.dm_pc_cm3 - dm_ref).abs() <= 1e-12 * dm_ref.abs().max(1.0));
        assert!((res.multi_messenger.compton_y - y_ref).abs() <= 1e-12 * y_ref.abs().max(1e-30));
        assert!((res.multi_messenger.ksz_b - ksz_ref).abs() <= 1e-12 * ksz_ref.abs().max(1e-30));

        // Verify compound periodic ray unzip preserves lengths, redshifts, and DM integral
        let compound = cast_compound_periodic_ray(
            &snap,
            &index,
            [-40.0, 10.0, 5.0],
            [1.0, 0.15, 0.05],
            0.2,
            250.0,
            false,
        );
        assert_eq!(compound.ray.samples.len(), compound.sample_redshifts.len());
        assert!(!compound.ray.samples.is_empty());
        let mut dm_comp_ref = 0.0;
        for (s, &zc) in compound
            .ray
            .samples
            .iter()
            .zip(compound.sample_redshifts.iter())
        {
            let ne = snap.electron_density(s.cell_index);
            dm_comp_ref += ne * (1.0 / (1.0 + zc.max(0.0))) * (s.dl_kpc * KPC_TO_PC);
        }
        assert!(
            (compound.ray.multi_messenger.dm_pc_cm3 - dm_comp_ref).abs()
                <= 1e-12 * dm_comp_ref.abs().max(1.0)
        );
    }

    #[test]
    fn test_compound_ray_wraps_full_periodic_box_but_never_tiles_a_cropped_sphere() {
        // A spherical crop reports box_size_kpc = 2r. Tiling it re-counted the same gas once per
        // "box" crossing (up to MAX_COMPOUND_RAY_BOX_WRAPS = 256 times).
        let (m, h, nh) = (10usize, 10.0_f32, 1.0e-3_f32);
        let side = m as f64 * h as f64; // 100 kpc
        let full = lattice_snapshot(m, h, nh, |_| true);
        assert!(full.meta.periodic);
        let full_index = SpatialIndex::build(&full);

        // Full periodic box: the ray wraps and N_H = n_H * L_total exactly.
        let total_len = 3.5 * side;
        let wrapped = cast_compound_periodic_ray(
            &full,
            &full_index,
            [10.0, 50.0, 50.0],
            [1.0, 0.0, 0.0],
            total_len,
            0.2,
            false,
        );
        assert!(wrapped.n_wraps > 1, "periodic box must wrap, got {}", wrapped.n_wraps);
        let expected_nh = nh as f64 * total_len * KPC_TO_CM;
        assert!(((wrapped.ray.total_nh_cm2 - expected_nh) / expected_nh).abs() < 1e-10);

        // Cropped sphere through the real subvolume filter: no longer periodic.
        let radius = 30.0;
        let (crop, _) = full.filter_subvolume(&crate::io::SubvolumeFilter {
            center_kpc: Some([50.0, 50.0, 50.0]),
            radius_kpc: Some(radius),
            max_cells: None,
        });
        assert!(!crop.meta.periodic);
        assert_eq!(crop.meta.crop_radius_kpc, Some(radius));
        assert!((crop.meta.view_extent_kpc() - 2.0 * radius).abs() < 1e-9);
        assert!((crop.meta.box_size_kpc - full.meta.box_size_kpc).abs() < 1e-9);
        assert!(!crop.is_empty() && crop.len() < full.len());
        let index = SpatialIndex::build(&crop);
        let c = index.support_center;
        let origin = [c[0] - 100.0, c[1] + 3.0, c[2] - 2.0];
        let dir = [1.0, 0.0, 0.0];
        let plain = index.cast_ray(
            &crop,
            &RaySpec {
                origin_kpc: origin,
                direction: dir,
                length_kpc: 200.0,
                step_kpc: None,
                num_samples: None,
                redshift: Some(0.2),
                hubble_flow: false,
            },
        );
        assert!(plain.total_nh_cm2 > 0.0);
        for len in [200.0, 2_000.0, 20_000.0] {
            let res = cast_compound_periodic_ray(&crop, &index, origin, dir, len, 0.2, false);
            assert_eq!(res.n_wraps, 1, "crop must give one chord at L={len}");
            let rel = (res.ray.total_nh_cm2 - plain.total_nh_cm2).abs() / plain.total_nh_cm2;
            assert!(rel < 1e-9, "crop N_H at L={len} differs from the plain sightline by {rel:e}");
            assert!(
                (res.covered_length_kpc - plain.multi_messenger.covered_path_kpc).abs() < 1e-6
            );
            assert!(res.total_length_kpc <= 2.0 * index.support_radius + 1e-9);
        }

        // A ray that misses the crop entirely: empty, finite result, no wrap into other images.
        let miss = cast_compound_periodic_ray(
            &crop,
            &index,
            [c[0] - 100.0, c[1] + 10.0 * radius, c[2]],
            dir,
            5_000.0,
            0.2,
            true,
        );
        assert_eq!(miss.n_wraps, 0);
        assert!(miss.ray.samples.is_empty());
        assert_eq!(miss.ray.total_nh_cm2, 0.0);
        assert_eq!(miss.covered_length_kpc, 0.0);
        assert!(miss.z_end.is_finite() && miss.delta_x.is_finite() && miss.delta_z.is_finite());
    }

    /// Golden z_end values for the comoving convention. `exact` solves
    /// chi(z_end) - chi(z_start) = (1 + z_snap) L with scipy.integrate.quad (epsrel 1e-13) and
    /// brentq; `yt` uses yt 4.4.0 `Cosmology(0.6736, 0.3153, 0.6847, omega_radiation=0)
    /// .comoving_radial_distance` with the same root solve (yt's own quadrature is good to ~1e-5,
    /// hence the looser tolerance). Trident 1.4.2 `LightRay` advances z with this comoving length
    /// (`light_ray.py`, `segment_length.in_units("Mpccm / h")`). The old proper-length rule gave
    /// 2.222690 for the first case.
    const COMOVING_GOLDEN: [(f64, f64, f64, f64, f64); 4] = [
        // (z_snap, z_start, L [proper Mpc], exact, yt)
        (2.0, 2.0, 100.0, 2.214_558_051_582_606_4, 2.214_570_403_685_655_3),
        (0.0, 0.0, 500.0, 0.115_562_133_571_031_97, 0.115_574_335_691_176_32),
        (2.0, 2.0, 500.0, 3.332_724_531_576_851, 3.332_802_165_280_554),
        (0.0, 3.0, 100.0, 3.104_574_479_887_646_5, f64::NAN),
    ];

    #[test]
    fn test_compound_z_of_s_matches_yt_trident_comoving_golden() {
        for &(z_snap, z_start, l_mpc, exact, yt) in &COMOVING_GOLDEN {
            let z = compound_ray_z_end(P18, z_start, z_snap, l_mpc * 1000.0);
            assert!((z - exact).abs() < 1e-9, "z_snap={z_snap} L={l_mpc}: {z:.12} vs exact {exact:.12}");
            if yt.is_finite() {
                assert!((z - yt).abs() < 1e-4 * (1.0 + yt), "z_snap={z_snap} L={l_mpc}: {z:.8} vs yt {yt:.8}");
            }
        }

        // Interior z(s) of the lookup table at the top of the route's range (z_start = 19, up to
        // z = 20) matches direct RK4 from z_start.
        let lut = RedshiftLut::new(P18, 19.0, 75_000.0, 1.0);
        assert!(lut.z_end() > 19.8 && lut.z_end() < 20.5, "{}", lut.z_end());
        for k in 1..=40 {
            let s = 75_000.0 * k as f64 / 40.0 - 137.0;
            let direct = advance_redshift_comoving(P18, 19.0, s);
            assert!((lut.eval(s) - direct).abs() < 1e-8 * (1.0 + direct), "s={s}: {} vs {direct}", lut.eval(s));
        }

        // Full compound rays through a 100 Mpc periodic lattice reproduce the same z_end.
        for &(z_snap, z_start, l_mpc, exact, _) in &COMOVING_GOLDEN {
            let mut snap = lattice_snapshot(4, 25_000.0, 1.0e-7, |_| true);
            snap.meta.redshift = z_snap;
            let index = SpatialIndex::build(&snap);
            let res = cast_compound_periodic_ray(
                &snap,
                &index,
                [3_000.0, 12_500.0, 12_500.0],
                [1.0, 0.0, 0.0],
                l_mpc * 1000.0,
                z_start,
                false,
            );
            assert!(res.periodic);
            assert!((res.total_length_kpc - l_mpc * 1000.0).abs() < 1e-6);
            assert!((res.z_end - exact).abs() < 1e-9, "compound z_end {:.12} vs {exact:.12}", res.z_end);
            // z_start != z_snap is allowed but reported (Trident warns the same way).
            let warned = res.warnings.iter().any(|w| w.contains("differs from the snapshot redshift"));
            assert_eq!(warned, z_start != z_snap, "{:?}", res.warnings);
            // Past the grid end (z = 3) the ion-table clamp is reported.
            let clamped = res.warnings.iter().any(|w| w.contains("CLOUDY table"));
            assert_eq!(clamped, exact > 3.0, "{:?}", res.warnings);
        }
    }

    #[test]
    fn test_compound_hubble_flow_composes_with_relativistic_doppler() {
        // Every cell moves with v = (300, 400, 0) km/s: |v| = 500, v_los = +300 along +x.
        let mut snap = lattice_snapshot(4, 25_000.0, 1.0e-7, |_| true);
        snap.vx_kms.iter_mut().for_each(|v| *v = 300.0);
        snap.vy_kms.iter_mut().for_each(|v| *v = 400.0);
        let index = SpatialIndex::build(&snap);
        let len = 500_000.0;
        let res = cast_compound_periodic_ray(&snap, &index, [3_000.0, 12_500.0, 12_500.0], [1.0, 0.0, 0.0], len, 0.0, true);
        let c = C_LIGHT_KMS;
        let beta2 = (500.0 / c) * (500.0 / c);
        for (smp, &z) in res.ray.samples.iter().zip(&res.sample_redshifts) {
            // 1 + z_eff = (1 + z_cos)(1 + v_los/c)/sqrt(1 - |v|^2/c^2); z_start = 0.
            let closed = c * ((1.0 + z) * (1.0 + 300.0 / c) / (1.0 - beta2).sqrt() - 1.0);
            assert!((smp.v_los_kms - closed).abs() < 1e-6, "{} vs {closed}", smp.v_los_kms);
        }
        // The linear sum v_pec + c z misses the cross term c z v_pec / c = z v_pec (~35 km/s here).
        let (last, z_last) = (res.ray.samples.last().unwrap(), *res.sample_redshifts.last().unwrap());
        let cross = last.v_los_kms - (300.0 + c * z_last);
        assert!((cross - z_last * 300.0).abs() < 1.0, "cross term {cross} vs {}", z_last * 300.0);
        assert!(cross > 30.0);
        // Reversed ray: v_los = -300, so the Doppler factor is below 1 at the start.
        let back = cast_compound_periodic_ray(&snap, &index, [3_000.0, 12_500.0, 12_500.0], [-1.0, 0.0, 0.0], 1_000.0, 0.0, true);
        let first = &back.ray.samples[0];
        let closed = c * ((1.0 + back.sample_redshifts[0]) * (1.0 - 300.0 / c) / (1.0 - beta2).sqrt() - 1.0);
        assert!((first.v_los_kms - closed).abs() < 1e-6 && first.v_los_kms < -250.0, "{} vs {closed}", first.v_los_kms);
        // hubble_flow = false keeps the plain peculiar velocity, as cast_ray does.
        let plain = cast_compound_periodic_ray(&snap, &index, [3_000.0, 12_500.0, 12_500.0], [1.0, 0.0, 0.0], 1_000.0, 0.0, false);
        assert!(plain.ray.samples.iter().all(|s| (s.v_los_kms - 300.0).abs() < 1e-9));
    }

    #[test]
    fn test_compound_ray_face_cells_own_their_periodic_voronoi_share() {
        // 4^3 lattice in a 100 kpc box with the x-layer i = 0 moved from x = 12.5 to x = 1 and
        // given n_H = 1 (all other cells ~0). Periodic Voronoi: layer 0 owns x in [0, 19.25]
        // (bisector with x = 37.5) and [94.25, 100) (bisector with the image of x = 87.5 at
        // -12.5), 25 kpc in total. A non-periodic lookup gives only 19.25 kpc.
        let mut snap = lattice_snapshot(4, 25.0, 1.0e-12, |_| true);
        for i in 0..snap.len() {
            if (snap.x_kpc[i] - 12.5).abs() < 1e-3 {
                snap.x_kpc[i] = 1.0;
                snap.nh_cm3[i] = 1.0;
                snap.hsml_kpc[i] = 1.0;
            }
        }
        let index = SpatialIndex::build(&snap);
        assert!(verified_periodic_box(&snap, &index).is_some());
        let res = cast_compound_periodic_ray(&snap, &index, [0.5, 12.5, 12.5], [1.0, 0.0, 0.0], 100.0, 0.0, false);
        let layer0_kpc: f64 = res.ray.samples.iter().filter(|s| s.nh_cm3 > 0.5).map(|s| s.dl_kpc).sum();
        assert!((layer0_kpc - 25.0).abs() < 1e-6, "layer 0 path {layer0_kpc} kpc, periodic truth 25");
        assert!((res.covered_length_kpc - 100.0).abs() < 1e-9);
        // Same along -x, starting just inside the upper face.
        let back = cast_compound_periodic_ray(&snap, &index, [99.5, 12.5, 12.5], [-1.0, 0.0, 0.0], 100.0, 0.0, false);
        let back0: f64 = back.ray.samples.iter().filter(|s| s.nh_cm3 > 0.5).map(|s| s.dl_kpc).sum();
        assert!((back0 - 25.0).abs() < 1e-6, "reverse layer 0 path {back0} kpc");
    }

    #[test]
    fn test_compound_ray_oblique_cells_match_brute_force_periodic_nearest_seed() {
        // Jittered 5^3 seeds in a 100 kpc box, oblique ray crossing x, y, z faces, edges and
        // corners: every sample's cell must be the nearest seed over all 27 periodic images.
        let l = 100.0_f64;
        let mut snap = lattice_snapshot(5, 20.0, 1.0e-3, |_| true);
        let mut state = 0x2545_f491_4f6c_dd1d_u64;
        let mut jitter = || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            ((state >> 11) as f64 / (1u64 << 53) as f64 - 0.5) * 18.0
        };
        for v in snap.x_kpc.iter_mut().chain(snap.y_kpc.iter_mut()).chain(snap.z_kpc.iter_mut()) {
            *v = ((*v as f64 + jitter()).rem_euclid(l) as f32).min((l * (1.0 - 1e-6)) as f32);
        }
        snap.hsml_kpc.iter_mut().for_each(|h| *h = 4.0);
        let index = SpatialIndex::build(&snap);
        assert!(verified_periodic_box(&snap, &index).is_some());
        let origin = [3.0, 97.0, 50.0];
        let dir = {
            let d = [0.61_f64, -0.47, 0.64];
            let n = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
            [d[0] / n, d[1] / n, d[2] / n]
        };
        let res = cast_compound_periodic_ray(&snap, &index, origin, dir, 700.0, 0.0, false);
        assert!(res.periodic && res.n_wraps > 10);
        assert!((res.covered_length_kpc - 700.0).abs() < 1e-6);
        let dist = |p: [f64; 3], i: usize| -> f64 {
            let s = [snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64];
            let mut best = f64::INFINITY;
            for img in 0..27 {
                let sh = [(img % 3) as f64 - 1.0, ((img / 3) % 3) as f64 - 1.0, (img / 9) as f64 - 1.0];
                let d2: f64 = (0..3).map(|a| (p[a] - s[a] - sh[a] * l).powi(2)).sum();
                best = best.min(d2);
            }
            best.sqrt()
        };
        for smp in &res.ray.samples {
            let p: [f64; 3] = std::array::from_fn(|a| (origin[a] + dir[a] * smp.s_kpc).rem_euclid(l));
            let truth = (0..snap.len()).map(|i| dist(p, i)).fold(f64::INFINITY, f64::min);
            let got = dist(p, smp.cell_index);
            assert!(got - truth < 1e-3, "s={:.3}: cell {} at {got:.4} kpc, nearest {truth:.4}", smp.s_kpc, smp.cell_index);
        }
    }

    #[test]
    fn test_compound_ray_refuses_unverified_periodic_flag() {
        // Flagged periodic but no recorded box size: one chord, not tiled with a guessed period.
        let mut snap = lattice_snapshot(4, 25.0, 1.0e-3, |_| true);
        snap.meta.box_size_kpc = 0.0;
        let index = SpatialIndex::build(&snap);
        assert!(verified_periodic_box(&snap, &index).is_none());
        let res = cast_compound_periodic_ray(&snap, &index, [10.0, 50.0, 50.0], [1.0, 0.0, 0.0], 350.0, 0.0, false);
        assert!(!res.periodic && res.n_wraps == 1);
        assert!(res.covered_length_kpc < 100.0 + 1e-9);
        assert!(res.warnings.iter().any(|w| w.contains("not wrapped")));

        // Flagged periodic with the data centred on the origin (not in [0, L)^3) and no recorded
        // periodic_origin_kpc: refused.
        let mut centred = lattice_snapshot(4, 25.0, 1.0e-3, |_| true);
        for v in centred.x_kpc.iter_mut().chain(centred.y_kpc.iter_mut()).chain(centred.z_kpc.iter_mut()) {
            *v -= 50.0;
        }
        let index = SpatialIndex::build(&centred);
        assert!(verified_periodic_box(&centred, &index).is_none());
        let res = cast_compound_periodic_ray(&centred, &index, [-40.0, 0.0, 0.0], [1.0, 0.0, 0.0], 350.0, 0.0, false);
        assert!(!res.periodic && res.n_wraps == 1);

        // Recording the exact origin [-L/2, -L/2, -L/2] enables exact wrapping on [-L/2, L/2)^3 (#1460).
        centred.meta.periodic_origin_kpc = Some([-50.0, -50.0, -50.0]);
        assert_eq!(
            verified_periodic_box(&centred, &index),
            Some(([-50.0, -50.0, -50.0], 100.0))
        );
        let dir = {
            let d = [0.6_f64, 0.5, -0.62];
            let n = (d[0] * d[0] + d[1] * d[1] + d[2] * d[2]).sqrt();
            [d[0] / n, d[1] / n, d[2] / n]
        };
        let wrapped = cast_compound_periodic_ray(&centred, &index, [-40.0, 10.0, -20.0], dir, 350.0, 0.0, false);
        assert!(wrapped.periodic && wrapped.n_wraps >= 4);
        assert!((wrapped.covered_length_kpc - 350.0).abs() < 1e-6);
        let expected_nh = 1.0e-3 * 350.0 * crate::universal_import::KPC_CM;
        assert!(
            ((wrapped.ray.total_nh_cm2 - expected_nh) / expected_nh).abs() < 1e-5,
            "centred periodic N_H={} vs expected {}",
            wrapped.ray.total_nh_cm2,
            expected_nh
        );
    }

    #[test]
    fn test_compound_ray_cancel_flag_returns_none() {
        let snap = periodic_demo(256, 100.0);
        let index = SpatialIndex::build(&snap);
        let flag = std::sync::atomic::AtomicBool::new(true);
        let res = cast_compound_periodic_ray_cancellable(&snap, &index, [10.0, 20.0, 30.0], [1.0, 0.3, 0.2], 2_000.0, 0.0, false, RayEstimator::Auto, Some(&flag));
        assert!(res.is_none());
        flag.store(false, std::sync::atomic::Ordering::Release);
        let res = cast_compound_periodic_ray_cancellable(&snap, &index, [10.0, 20.0, 30.0], [1.0, 0.3, 0.2], 2_000.0, 0.0, false, RayEstimator::Auto, Some(&flag));
        assert!(res.is_some_and(|r| (r.covered_length_kpc - 2_000.0).abs() < 1e-6));
    }

    #[test]
    fn test_empty_spatial_index_nearest_cell_and_within_radius_no_panic() {
        let empty = lattice_snapshot(0, 1.0, 1.0e-3, |_| true);
        assert!(empty.is_empty());

        for idx in [
            SpatialIndex::build(&empty),
            SpatialIndex::build_serial_for_parity(&empty),
        ] {
            assert_eq!(idx.num_cells, 0);
            assert_eq!(idx.nearest_cell([0.0, 0.0, 0.0]), None);
            assert!(idx.within_radius([0.0, 0.0, 0.0], 10.0).is_empty());
            assert!(idx.nearest_k([0.0, 0.0, 0.0], 8).is_empty());

            let ray = RaySpec {
                origin_kpc: [0.0, 0.0, 0.0],
                direction: [1.0, 0.0, 0.0],
                length_kpc: 10.0,
                step_kpc: None,
                num_samples: None,
                redshift: Some(0.0),
                hubble_flow: false,
            };
            let res = idx.cast_ray(&empty, &ray);
            assert!(res.samples.is_empty());
            assert_eq!(res.multi_messenger.covered_path_kpc, 0.0);
            assert!(!res.truncated);
        }

        // Non-finite query points or negative/non-finite radii on a non-empty index are safe.
        let snap = lattice_snapshot(3, 5.0, 1.0e-3, |_| true);
        let idx = SpatialIndex::build(&snap);
        assert_eq!(idx.nearest_cell([f32::NAN, 0.0, 0.0]), None);
        assert_eq!(idx.nearest_cell([0.0, f32::INFINITY, 0.0]), None);
        assert!(idx.within_radius([f32::NAN, 0.0, 0.0], 10.0).is_empty());
        assert!(idx.within_radius([5.0, 5.0, 5.0], -1.0).is_empty());
        assert!(idx.within_radius([5.0, 5.0, 5.0], f32::NAN).is_empty());
        assert!(idx.within_radius([5.0, 5.0, 5.0], f32::INFINITY).is_empty());
    }

    #[test]
    fn test_spatial_index_deterministic_tie_breaking_across_shard_threshold() {
        // 26^3 = 17,576 >= PARALLEL_KD_MIN_POINTS (16,384) so `build` uses Partitioned shards
        // while `build_serial_for_parity` uses Single.
        let m = 26usize;
        let h = 2.0_f32;
        let snap = lattice_snapshot(m, h, 1.0e-3, |_| true);
        assert!(snap.len() >= PARALLEL_KD_MIN_POINTS);
        let idx_par = SpatialIndex::build(&snap);
        let idx_ser = SpatialIndex::build_serial_for_parity(&snap);
        assert!(idx_par.shard_count() > 1);
        assert_eq!(idx_ser.shard_count(), 1);

        // Exact face (2-way), edge (4-way), and corner (8-way) equidistant tie points
        // spanning interior and shard-boundary planes.
        let mut tie_queries: Vec<[f32; 3]> = Vec::new();
        for ix in [1usize, 6, 12, 13, 19, 24] {
            for iy in [1usize, 12, 13, 24] {
                let iz = 13usize;
                // Face tie along x: between (ix-1, iy, iz) and (ix, iy, iz)
                tie_queries.push([
                    ix as f32 * h,
                    (iy as f32 + 0.5) * h,
                    (iz as f32 + 0.5) * h,
                ]);
                // Edge tie along x & y (4-way)
                tie_queries.push([ix as f32 * h, iy as f32 * h, (iz as f32 + 0.5) * h]);
                // Corner tie along x, y & z (8-way)
                tie_queries.push([ix as f32 * h, iy as f32 * h, iz as f32 * h]);
            }
        }

        for &q in &tie_queries {
            let par = idx_par.nearest_cell(q).expect("non-empty parallel index");
            let ser = idx_ser.nearest_cell(q).expect("non-empty serial index");
            assert_eq!(
                par.0, ser.0,
                "tie-broken cell ID diverged across shard boundary at q={q:?}: par={par:?} ser={ser:?}"
            );
            assert_eq!(par.1.to_bits(), ser.1.to_bits());

            // Verify against exact brute-force minimum-ID tie-breaker.
            let mut best_d2 = f32::INFINITY;
            let mut best_id = usize::MAX;
            for i in 0..snap.len() {
                let dx = snap.x_kpc[i] - q[0];
                let dy = snap.y_kpc[i] - q[1];
                let dz = snap.z_kpc[i] - q[2];
                let d2 = dx * dx + dy * dy + dz * dz;
                if d2 < best_d2 || (d2 == best_d2 && i < best_id) {
                    best_d2 = d2;
                    best_id = i;
                }
            }
            assert_eq!(
                par.0, best_id,
                "nearest_cell did not pick smallest tied cell ID at q={q:?}: got {} expected {best_id}",
                par.0
            );
        }
    }

    /// Exact analytical 1D Voronoi intervals along a ray `p(s) = origin + dir * s` on `[0, len]`:
    /// each cell `i` owns `{s in [0, len] : |p(s) - r_i|^2 <= |p(s) - r_j|^2 for all j}`.
    fn brute_force_voronoi_intervals(
        snap: &GasSnapshot,
        origin: [f64; 3],
        dir: [f64; 3],
        len: f64,
    ) -> Vec<(usize, f64, f64)> {
        let mut intervals: Vec<(usize, f64, f64)> = Vec::new();
        for i in 0..snap.len() {
            let ri = [snap.x_kpc[i] as f64, snap.y_kpc[i] as f64, snap.z_kpc[i] as f64];
            let mut lo = 0.0_f64;
            let mut hi = len;
            let mut valid = true;
            for j in 0..snap.len() {
                if i == j {
                    continue;
                }
                let rj = [snap.x_kpc[j] as f64, snap.y_kpc[j] as f64, snap.z_kpc[j] as f64];
                // Condition |p(s) - ri|^2 <= |p(s) - rj|^2  <=>  2 s (dir · (rj - ri)) <= |rj|^2 - |ri|^2 - 2 origin · (rj - ri)
                let dr = [rj[0] - ri[0], rj[1] - ri[1], rj[2] - ri[2]];
                let a = dir[0] * dr[0] + dir[1] * dr[1] + dir[2] * dr[2];
                let mid = [
                    0.5 * (ri[0] + rj[0]) - origin[0],
                    0.5 * (ri[1] + rj[1]) - origin[1],
                    0.5 * (ri[2] + rj[2]) - origin[2],
                ];
                let b = mid[0] * dr[0] + mid[1] * dr[1] + mid[2] * dr[2];
                if a.abs() <= 1e-12 {
                    // Parallel bisector: cell i loses if b < 0, or if tied (b == 0) and j < i.
                    if b < -1e-12 || (b.abs() <= 1e-12 && j < i) {
                        valid = false;
                        break;
                    }
                } else if a > 0.0 {
                    hi = hi.min(b / a);
                } else {
                    lo = lo.max(b / a);
                }
                if hi <= lo + 1e-12 {
                    valid = false;
                    break;
                }
            }
            if valid && hi > lo + 1e-12 {
                intervals.push((i, lo, hi));
            }
        }
        intervals.sort_by(|a, b| a.1.total_cmp(&b.1));
        intervals
    }

    fn custom_seeds_snapshot(seeds: &[([f32; 3], f32)]) -> GasSnapshot {
        use crate::snapshot::{SimFormat, SnapshotMeta};
        let n = seeds.len();
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "custom-voronoi".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 0.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 50.0,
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
            x_kpc: seeds.iter().map(|s| s.0[0]).collect(),
            y_kpc: seeds.iter().map(|s| s.0[1]).collect(),
            z_kpc: seeds.iter().map(|s| s.0[2]).collect(),
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: vec![1.0e-3; n],
            temp_k: vec![1.0e5; n],
            metallicity_zsun: vec![0.1; n],
            hsml_kpc: seeds.iter().map(|s| s.1).collect(),
            mass_msun: vec![1.0e2; n],
            x_hi: vec![0.0; n],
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
    fn test_voronoi_grazing_bisector_and_narrow_cell_matches_exact_intervals() {
        // Cell 0 at (0, -2, 0) and Cell 1 at (0, +2, 0): ray along +x at y=0 grazes their
        // perpendicular bisector (dir · (r1 - r0) == 0). Narrow intermediate cells along the ray
        // must be discovered rather than skipped by a blind epsilon jump.
        let seeds = vec![
            ([0.0, -2.0, 0.0], 5.0),
            ([0.0, 2.0, 0.0], 5.0),
            ([3.0, 0.0, 0.0], 0.2),
            ([3.04, 0.0, 0.0], 0.02),
            ([3.08, 0.0, 0.0], 0.02),
            ([8.0, 0.0, 0.0], 2.0),
        ];
        let snap = custom_seeds_snapshot(&seeds);
        let index = SpatialIndex::build(&snap);

        let origin = [0.0, 0.0, 0.0];
        let dir = [1.0, 0.0, 0.0];
        let len = 8.0;
        let segs = index.trace_voronoi_bisector_unclipped(&snap, origin, dir, len, None);
        let truth = brute_force_voronoi_intervals(&snap, origin, dir, len);

        let got_ids: Vec<usize> = segs.iter().map(|s| s.0).collect();
        let truth_ids: Vec<usize> = truth.iter().map(|t| t.0).collect();
        assert_eq!(got_ids, truth_ids, "grazing bisector visited cells mismatch");

        let covered: f64 = segs.iter().map(|s| s.2).sum();
        assert!((covered - len).abs() < 1e-6, "covered={covered} vs {len}");
        for (seg, tr) in segs.iter().zip(truth.iter()) {
            let expected_dl = tr.2 - tr.1;
            assert!(
                (seg.2 - expected_dl).abs() < 1e-4,
                "cell {}: dl={} vs exact {}",
                seg.0,
                seg.2,
                expected_dl
            );
        }
    }

    #[test]
    fn test_voronoi_bisector_fallback_exceeding_16_cells_no_skip_exact_intervals() {
        // First cell has large hsml (15 kpc) so the initial probe jumps past a cluster of 24
        // stacked thin slabs, exhausting the 16-iteration analytical loop and hitting the
        // bisection fallback. Every thin slab must be visited with exact chord length.
        let mut seeds: Vec<([f32; 3], f32)> = vec![([0.0, 0.0, 0.0], 15.0)];
        for k in 0..24 {
            let x = 2.0 + (k as f32) * 0.05;
            seeds.push(([x, 0.0, 0.0], 0.02));
        }
        seeds.push(([10.0, 0.0, 0.0], 5.0));

        let snap = custom_seeds_snapshot(&seeds);
        let index = SpatialIndex::build(&snap);

        let origin = [0.0, 0.0, 0.0];
        let dir = [1.0, 0.0, 0.0];
        let len = 10.0;
        let segs = index.trace_voronoi_bisector_unclipped(&snap, origin, dir, len, None);
        let truth = brute_force_voronoi_intervals(&snap, origin, dir, len);

        let got_ids: Vec<usize> = segs.iter().map(|s| s.0).collect();
        let truth_ids: Vec<usize> = truth.iter().map(|t| t.0).collect();
        assert_eq!(
            got_ids, truth_ids,
            ">16 thin-slab fallback skipped or misordered cells"
        );
        let covered: f64 = segs.iter().map(|s| s.2).sum();
        assert!((covered - len).abs() < 1e-6, "covered={covered} vs {len}");
        for (seg, tr) in segs.iter().zip(truth.iter()) {
            let expected_dl = tr.2 - tr.1;
            assert!(
                (seg.2 - expected_dl).abs() < 1e-4,
                "cell {}: dl={} vs exact {}",
                seg.0,
                seg.2,
                expected_dl
            );
        }
    }

    #[test]
    fn test_cast_ray_validates_step_kpc_redshift_and_flags_fixed_step_truncation() {
        let mut snap = lattice_snapshot(4, 25.0, 1.0e-3, |_| true);
        let index = SpatialIndex::build(&snap);

        // Invalid step_kpc values (NaN, Inf, 0, negative) return clean empty finite results.
        for bad_step in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -0.5] {
            let res = index.cast_ray(
                &snap,
                &RaySpec {
                    origin_kpc: [10.0, 50.0, 50.0],
                    direction: [1.0, 0.0, 0.0],
                    length_kpc: 80.0,
                    step_kpc: Some(bad_step),
                    num_samples: None,
                    redshift: Some(0.0),
                    hubble_flow: false,
                },
            );
            assert!(res.samples.is_empty(), "bad_step={bad_step} must produce empty samples");
            assert!(res.total_nh_cm2.is_finite() && res.total_nh_cm2 == 0.0);
            assert!(!res.truncated);
        }

        // Invalid redshift values (NaN, Inf, negative) return clean empty finite results.
        for bad_z in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -0.1] {
            let res = index.cast_ray(
                &snap,
                &RaySpec {
                    origin_kpc: [10.0, 50.0, 50.0],
                    direction: [1.0, 0.0, 0.0],
                    length_kpc: 80.0,
                    step_kpc: None,
                    num_samples: None,
                    redshift: Some(bad_z),
                    hubble_flow: true,
                },
            );
            assert!(res.samples.is_empty(), "bad_z={bad_z} must produce empty samples");
            assert!(res.total_nh_cm2.is_finite());
        }

        // Non-finite snapshot metadata redshift with spec.redshift = None must not produce NaN.
        snap.meta.redshift = f64::NAN;
        let res_nan_meta = index.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [10.0, 50.0, 50.0],
                direction: [1.0, 0.0, 0.0],
                length_kpc: 80.0,
                step_kpc: None,
                num_samples: None,
                redshift: None,
                hubble_flow: true,
            },
        );
        assert!(!res_nan_meta.samples.is_empty());
        assert!(res_nan_meta.samples.iter().all(|s| s.v_los_kms.is_finite()));
        assert!(res_nan_meta.total_nh_cm2.is_finite());
        snap.meta.redshift = 0.0;

        // Valid tiny fixed step exceeding MAX_FIXED_STEPS flags `truncated` and emits a warning.
        let res_trunc = index.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [10.0, 50.0, 50.0],
                direction: [1.0, 0.0, 0.0],
                length_kpc: 80.0,
                step_kpc: Some(1.0e-4),
                num_samples: None,
                redshift: Some(0.0),
                hubble_flow: false,
            },
        );
        assert!(res_trunc.truncated, "clamped fixed-step ray must set truncated=true");
        assert!(
            res_trunc.warnings.iter().any(|w| w.contains("65536")),
            "expected truncation warning, got {:?}",
            res_trunc.warnings
        );
        assert!((res_trunc.multi_messenger.covered_path_kpc - 80.0).abs() < 1e-6);

        // Normal fixed step does not flag truncation or emit warnings.
        let res_ok = index.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [10.0, 50.0, 50.0],
                direction: [1.0, 0.0, 0.0],
                length_kpc: 80.0,
                step_kpc: Some(1.0),
                num_samples: None,
                redshift: Some(0.0),
                hubble_flow: false,
            },
        );
        assert!(!res_ok.truncated);
        assert!(res_ok.warnings.is_empty());
    }

    #[test]
    fn test_compound_ray_clamps_tachyonic_and_nan_velocities_no_nan() {
        let mut snap = lattice_snapshot(4, 25.0, 1.0e-3, |_| true);
        for (i, vx) in snap.vx_kms.iter_mut().enumerate() {
            *vx = match i % 3 {
                0 => 400_000.0,         // |v| > c (tachyonic)
                1 => C_LIGHT_KMS as f32, // |v| == c
                _ => f32::NAN,           // corrupted NaN velocity
            };
        }
        let index = SpatialIndex::build(&snap);
        let res = cast_compound_periodic_ray(
            &snap,
            &index,
            [10.0, 12.5, 12.5],
            [1.0, 0.0, 0.0],
            250.0,
            0.0,
            true,
        );
        assert!(!res.ray.samples.is_empty());
        assert!(
            res.ray.samples.iter().all(|s| s.v_los_kms.is_finite()),
            "tachyonic/NaN cell velocities must yield finite v_los_kms"
        );
        assert!(
            res.ray.los_profile.iter().all(|s| s.v_los_kms.is_finite()),
            "los_profile velocities must be finite"
        );
    }

    #[test]
    fn test_support_pad_includes_voronoi_equivalent_radius_for_diffuse_boundary_cell() {
        // Single diffuse low-density Voronoi cell at the origin with tiny hsml_kpc = 0.5 kpc
        // but mass = 1e6 Msun and n_H = 1e-5 cm^-3, giving r_eq ~ 9 kpc >> hsml_kpc.
        let mut snap = custom_seeds_snapshot(&[([0.0, 0.0, 0.0], 0.5)]);
        snap.nh_cm3[0] = 1.0e-5;
        snap.mass_msun[0] = 1.0e6;
        let vol = crate::clipmap::cell_gas_volume_kpc3(
            snap.mass_msun[0],
            snap.nh_cm3[0],
            snap.cell_x_h(0),
        );
        let r_eq = 0.5 * crate::clipmap::gas_kernel_kpc(vol);
        assert!(r_eq > 5.0, "expected diffuse r_eq > 5 kpc, got {r_eq}");

        let index = SpatialIndex::build(&snap);
        // Ray passes at impact parameter b = 3.0 kpc (outside hsml_kpc = 0.5, inside r_eq).
        let ray = RaySpec {
            origin_kpc: [-20.0, 3.0, 0.0],
            direction: [1.0, 0.0, 0.0],
            length_kpc: 40.0,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = index.cast_ray(&snap, &ray);
        assert!(
            !res.samples.is_empty(),
            "diffuse outer Voronoi cell with r_eq={r_eq:.2} kpc must not be clipped at b=3 kpc"
        );
        let expected_chord = 2.0 * (r_eq * r_eq - 9.0).sqrt();
        assert!(
            (res.multi_messenger.covered_path_kpc - expected_chord).abs() < 1e-4,
            "covered={} vs expected spherical chord {expected_chord}",
            res.multi_messenger.covered_path_kpc
        );
    }

    #[test]
    fn cast_rays_batch_shared_lut_matches_cast_ray_within_1e12() {
        let snap = GasSnapshot::generate_synthetic_cgm(4096, 159);
        let idx = SpatialIndex::build(&snap);
        let specs: Vec<RaySpec> = (0..16)
            .map(|i| {
                let angle = (i as f64) * 2.0 * std::f64::consts::PI / 16.0;
                let b = 15.0 + (i % 4) as f64 * 25.0;
                RaySpec {
                    origin_kpc: [b * angle.cos(), b * angle.sin(), -200.0],
                    direction: [0.0, 0.0, 1.0],
                    length_kpc: 400.0,
                    step_kpc: None,
                    num_samples: None,
                    redshift: Some(0.35),
                    hubble_flow: false,
                }
            })
            .collect();

        let batch = idx.cast_rays_batch(&snap, &specs);
        assert_eq!(batch.len(), specs.len());
        for (ray_i, (spec, got)) in specs.iter().zip(batch.iter()).enumerate() {
            let expected = idx.cast_ray(&snap, spec);
            assert_eq!(got.samples.len(), expected.samples.len(), "ray {ray_i}");
            let nh_rel = (got.total_nh_cm2 - expected.total_nh_cm2).abs()
                / expected.total_nh_cm2.abs().max(1e-30);
            assert!(nh_rel <= 1e-12, "ray {ray_i} total_nh rel err {nh_rel}");
            for ion_i in 0..NUM_IONS {
                let a = got.column_densities_cm2[ion_i];
                let b = expected.column_densities_cm2[ion_i];
                let rel = (a - b).abs() / b.abs().max(1e-30);
                assert!(
                    rel <= 1e-12,
                    "ray {ray_i} ion {ion_i}: batch={a:.15e} vs single={b:.15e} (rel={rel:.3e})"
                );
            }
        }

        // Mixed-redshift batch must fall back cleanly without sharing a mismatched LUT.
        let mut mixed = specs[..4].to_vec();
        mixed[1].redshift = Some(1.25);
        mixed[2].redshift = None;
        let mixed_batch = idx.cast_rays_batch(&snap, &mixed);
        for (ray_i, (spec, got)) in mixed.iter().zip(mixed_batch.iter()).enumerate() {
            let expected = idx.cast_ray(&snap, spec);
            for ion_i in 0..NUM_IONS {
                let a = got.column_densities_cm2[ion_i];
                let b = expected.column_densities_cm2[ion_i];
                let rel = (a - b).abs() / b.abs().max(1e-30);
                assert!(rel <= 1e-12, "mixed ray {ray_i} ion {ion_i} rel={rel:.3e}");
            }
        }
    }

    #[test]
    fn voronoi_probe_step_bounds_scales_subpc_and_preserves_cgm() {
        // Legacy galaxy/CGM/ICM boxes (>= 1.0 kpc) and unset/invalid sizes stay exact.
        for b in [1.0, 4.0, 40.0, 300.0, 100_000.0, 0.0, -5.0, f64::NAN, f64::INFINITY] {
            assert_eq!(voronoi_probe_step_bounds(b), (0.05, 1e-3, 15.0), "box={b}");
        }

        // Sub-pc box (bundle_dhandha_m57_s1000: box_size_kpc = 0.002, hsml_med = 8.907e-6 kpc)
        let (h_floor, d_min, d_max) = voronoi_probe_step_bounds(0.002);
        assert!((h_floor - 2.0e-7).abs() < 1e-18, "h_floor={h_floor}");
        assert!((d_min - 2.0e-8).abs() < 1e-19, "d_min={d_min}");
        assert!((d_max - 5.0e-4).abs() < 1e-18, "d_max={d_max}");
        assert!(h_floor < 2.535e-7 && d_min < 8.907e-6 && 0.8 * 8.907e-6 < d_max);

        // Well boxes stay resolved without jumping over cells.
        for b in [0.060, 0.129266, 0.278495] {
            let (hf, dm, dx) = voronoi_probe_step_bounds(b);
            let cell_dx = b / 64.0;
            assert!(hf < cell_dx && dm < 0.8 * cell_dx && 0.8 * cell_dx < dx);
        }
    }

    #[test]
    fn subpc_box_voronoi_raycast_resolves_all_cells_accurately() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        // 0.002 kpc (2 pc) box with 41 cells placed every 5e-5 kpc along x in [-0.001, 0.001]
        // plus a thin high-density molecular clump at x = 0 flanked by ~8.9e-6 kpc neighbors.
        let box_kpc = 0.002_f64;
        let xs: Vec<f64> = {
            let mut v = Vec::new();
            let mut x = -0.000_95_f64;
            while x <= 0.000_95 + 1e-12 {
                if x.abs() > 4.0e-5 {
                    v.push(x);
                }
                x += 5.0e-5;
            }
            // Insert tightly spaced sub-10mpc cells around origin (~8.9e-6 kpc spacing)
            for k in -3..=3 {
                v.push(k as f64 * 8.9e-6);
            }
            v.sort_by(f64::total_cmp);
            v
        };
        let n_cells = xs.len();
        let nh_vals: Vec<f32> = xs
            .iter()
            .map(|&x| {
                if x.abs() < 1e-6 {
                    1.0e7_f32 // dense core cell (clump)
                } else if x.abs() < 3.0e-5 {
                    1.0e5_f32 // envelope
                } else {
                    1.0e2_f32 // diffuse background
                }
            })
            .collect();
        let hsml_vals: Vec<f32> = xs
            .iter()
            .map(|&x| if x.abs() < 3.0e-5 { 8.907e-6 } else { 5.0e-5 })
            .collect();

        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "subpc_dhandha_like".into(),
                format: SimFormat::YtGeneric,
                num_cells: n_cells,
                redshift: 0.0,
                box_size_kpc: box_kpc,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 0.5 * box_kpc,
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
            x_kpc: xs.iter().map(|&x| x as f32).collect(),
            y_kpc: vec![0.0_f32; n_cells],
            z_kpc: vec![0.0_f32; n_cells],
            vx_kms: vec![0.0_f32; n_cells],
            vy_kms: vec![0.0_f32; n_cells],
            vz_kms: vec![0.0_f32; n_cells],
            nh_cm3: nh_vals.clone(),
            temp_k: vec![28.0_f32; n_cells],
            metallicity_zsun: vec![0.3785_f32; n_cells],
            hsml_kpc: hsml_vals,
            mass_msun: vec![1.0e-2_f32; n_cells],
            x_hi: vec![1.0_f32; n_cells],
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

        // Analytical 1D Voronoi column across [-0.001, 0.001]
        let s_start = -0.001_f64;
        let s_end = 0.001_f64;
        let mut expected_nh = 0.0_f64;
        for i in 0..n_cells {
            let left = if i == 0 {
                s_start
            } else {
                0.5 * (xs[i - 1] + xs[i])
            };
            let right = if i + 1 == n_cells {
                s_end
            } else {
                0.5 * (xs[i] + xs[i + 1])
            };
            expected_nh += (nh_vals[i] as f64) * (right - left) * KPC_TO_CM;
        }

        let idx = SpatialIndex::build(&snap);
        let segs = idx.trace_voronoi_bisector_unclipped(
            &snap,
            [s_start, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            box_kpc,
            None,
        );
        assert_eq!(segs.len(), n_cells, "ray skipped or merged Voronoi cells in 2 pc box");
        let dl_sum: f64 = segs.iter().map(|s| s.2).sum();
        assert!((dl_sum - box_kpc).abs() <= 1e-12, "dl_sum={dl_sum} != {box_kpc}");

        let spec = RaySpec {
            origin_kpc: [s_start, 0.0, 0.0],
            direction: [1.0, 0.0, 0.0],
            length_kpc: box_kpc,
            step_kpc: None,
            num_samples: None,
            redshift: Some(0.0),
            hubble_flow: false,
        };
        let res = idx.cast_ray(&snap, &spec);
        assert!(res.total_nh_cm2.is_finite() && res.total_nh_cm2 > 0.0);
        let rel_err = (res.total_nh_cm2 - expected_nh).abs() / expected_nh;
        assert!(
            rel_err < 1e-5,
            "sub-pc column mismatch: got {:.6e}, expected {:.6e} (rel_err={:.3e})",
            res.total_nh_cm2,
            expected_nh,
            rel_err
        );
    }

    #[test]
    fn cgm_300kpc_box_voronoi_raycast_matches_legacy_exact_integration() {
        use crate::snapshot::{SimFormat, SnapshotMeta};

        let box_kpc = 300.0_f64;
        let centers: Vec<f64> = (0..12).map(|i| -137.5 + i as f64 * 25.0).collect();
        let n_cells = centers.len();
        let nh_vals: Vec<f32> = (0..n_cells)
            .map(|i| if i == 5 || i == 6 { 1.0e-3 } else { 1.0e-4 })
            .collect();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "cgm_300kpc".into(),
                format: SimFormat::ArepoTng,
                num_cells: n_cells,
                redshift: 0.2,
                box_size_kpc: box_kpc,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 150.0,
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
            x_kpc: centers.iter().map(|&x| x as f32).collect(),
            y_kpc: vec![0.0_f32; n_cells],
            z_kpc: vec![0.0_f32; n_cells],
            vx_kms: vec![0.0_f32; n_cells],
            vy_kms: vec![0.0_f32; n_cells],
            vz_kms: vec![0.0_f32; n_cells],
            nh_cm3: nh_vals.clone(),
            temp_k: vec![2.0e5_f32; n_cells],
            metallicity_zsun: vec![0.3_f32; n_cells],
            hsml_kpc: vec![12.5_f32; n_cells],
            mass_msun: vec![1.0e6_f32; n_cells],
            x_hi: vec![0.0_f32; n_cells],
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

        assert_eq!(voronoi_probe_step_bounds(snap.meta.box_size_kpc), (0.05, 1e-3, 15.0));
        let idx = SpatialIndex::build(&snap);
        let segs = idx.trace_voronoi_bisector_unclipped(
            &snap,
            [-150.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            box_kpc,
            None,
        );
        assert_eq!(segs.len(), n_cells);
        for (seg_i, &(_, mid, dl)) in segs.iter().enumerate() {
            assert!((dl - 25.0).abs() <= 1e-12, "cell {seg_i} dl={dl}");
            let expected_mid = (seg_i as f64 + 0.5) * 25.0;
            assert!((mid - expected_mid).abs() <= 1e-12, "cell {seg_i} mid={mid}");
        }

        let expected_nh: f64 = nh_vals.iter().map(|&n| n as f64 * 25.0 * KPC_TO_CM).sum();
        let res = idx.cast_ray(
            &snap,
            &RaySpec {
                origin_kpc: [-150.0, 0.0, 0.0],
                direction: [1.0, 0.0, 0.0],
                length_kpc: box_kpc,
                step_kpc: None,
                num_samples: None,
                redshift: Some(0.2),
                hubble_flow: false,
            },
        );
        let rel_err = (res.total_nh_cm2 - expected_nh).abs() / expected_nh;
        assert!(rel_err < 1e-12, "CGM 300 kpc rel_err={rel_err:.3e}");
    }

    #[test]
    fn test_compound_periodic_ray_wrap_boundary_continuity_and_no_microsegments() {
        let (m, h, nh) = (4usize, 25.0_f32, 1.0e-3_f32);
        let side = m as f64 * h as f64; // 100 kpc
        let snap = lattice_snapshot(m, h, nh, |_| true);
        let index = SpatialIndex::build(&snap);

        // Face, edge, corner, negative/multi-box outside origins, and sub-1e-12 near-face origins
        let cases: &[([f64; 3], [f64; 3], f64, usize)] = &[
            ([0.0, 50.0, 50.0], [1.0, 0.0, 0.0], 3.0 * side, 3),
            ([side, 50.0, 50.0], [-1.0, 0.0, 0.0], 3.0 * side, 3),
            ([side - 1e-13, 50.0, 50.0], [1.0, 0.0, 0.0], 3.0 * side, 3),
            ([1e-13, 50.0, 50.0], [-1.0, 0.0, 0.0], 3.0 * side, 3),
            ([-1e-17, 50.0, 50.0], [1.0, 0.0, 0.0], 3.0 * side, 3),
            ([0.0, side, 0.0], [0.0, 1.0, 0.0], 4.0 * side, 4),
            ([side, side, 0.0], [0.0, 0.0, -1.0], 4.0 * side, 4),
            ([-10.0, 110.0, 250.0], [1.0, 0.0, 0.0], 3.0 * side, 4),
            ([50.0, 50.0, 50.0], [1.0, 1.0, 0.0], 2.5 * side * std::f64::consts::SQRT_2, 3),
        ];

        for &(origin, dir, len, expected_wraps) in cases {
            let res = cast_compound_periodic_ray(&snap, &index, origin, dir, len, 0.1, true);
            assert!(res.periodic && !res.truncated, "case {origin:?} {dir:?}");
            assert_eq!(
                res.n_wraps, expected_wraps,
                "wrap count mismatch for origin={origin:?} dir={dir:?}: got {}, expected {expected_wraps}",
                res.n_wraps
            );
            assert!(
                (res.covered_length_kpc - len).abs() < 1e-9,
                "path length mismatch for origin={origin:?} dir={dir:?}: {} vs {len}",
                res.covered_length_kpc
            );
            let expected_nh = nh as f64 * len * KPC_TO_CM;
            assert!(
                ((res.ray.total_nh_cm2 - expected_nh) / expected_nh).abs() < 1e-10,
                "N_H mismatch for origin={origin:?} dir={dir:?}"
            );
            for (i, seg) in res.segments.iter().enumerate() {
                assert_eq!(seg.wrap_index, i);
                assert!(
                    seg.length_kpc > 1e-6,
                    "phantom micro-segment detected for origin={origin:?} dir={dir:?}: seg {i} len={}",
                    seg.length_kpc
                );
                assert!(seg.origin_kpc.iter().chain(&seg.exit_kpc).all(|v| v.is_finite()));
            }
            let dx_sum: f64 = res.segments.iter().map(|s| s.delta_x).sum();
            assert!((dx_sum - res.delta_x).abs() < 1e-12);
            for w in res.segments.windows(2) {
                assert!((w[0].s_end_kpc - w[1].s_start_kpc).abs() < 1e-12);
                assert!((w[0].z_end - w[1].z_start).abs() < 1e-12);
                for a in 0..3 {
                    let delta = (w[0].exit_kpc[a] - w[1].origin_kpc[a]).abs();
                    assert!(
                        delta < 1e-9 || (delta - side).abs() < 1e-9,
                        "torus discontinuity axis {a}: exit={} next_origin={} side={side}",
                        w[0].exit_kpc[a],
                        w[1].origin_kpc[a]
                    );
                }
            }
        }

        // Large cosmological box (300 Mpc, TNG300 scale) and shifted origin:
        // scaled face-snap tolerance must suppress sub-ULP phantom micro-segments.
        let big_l = 300_000.0_f64;
        let big_snap = lattice_snapshot(2, (big_l * 0.5) as f32, 1.0e-6, |_| true);
        let big_idx = SpatialIndex::build(&big_snap);
        let big_len = 3.5 * big_l;
        let big_res = cast_compound_periodic_ray(
            &big_snap,
            &big_idx,
            [big_l - 1e-10, 0.25 * big_l, 0.5 * big_l],
            [0.6, 0.8, 0.0],
            big_len,
            0.0,
            false,
        );
        assert!(big_res.periodic && !big_res.truncated);
        assert!(
            big_res.segments.iter().all(|s| s.length_kpc > 1.0),
            "unexpected sub-ULP micro-segment in 300 Mpc box: {:?}",
            big_res.segments.iter().map(|s| s.length_kpc).collect::<Vec<_>>()
        );
        assert!((big_res.covered_length_kpc - big_len).abs() < 1e-6);

        // Shifted periodic box [100_000, 100_100) x [-200_000, -199_900) x [50_000, 50_100)
        let shift = [100_000.0_f64, -200_000.0_f64, 50_000.0_f64];
        let mut shifted_snap = lattice_snapshot(2, 50.0, 1.0e-3, |_| true);
        shifted_snap.meta.periodic_origin_kpc = Some(shift);
        for i in 0..shifted_snap.len() {
            shifted_snap.x_kpc[i] += shift[0] as f32;
            shifted_snap.y_kpc[i] += shift[1] as f32;
            shifted_snap.z_kpc[i] += shift[2] as f32;
        }
        let shifted_idx = SpatialIndex::build(&shifted_snap);
        assert_eq!(verified_periodic_box(&shifted_snap, &shifted_idx), Some((shift, 100.0)));
        let shifted_len = 500.0;
        let shifted_res = cast_compound_periodic_ray(
            &shifted_snap,
            &shifted_idx,
            [shift[0] + 100.0 - 1e-11, shift[1] + 25.0, shift[2] + 25.0],
            [1.0, 0.0, 0.0],
            shifted_len,
            0.0,
            false,
        );
        assert_eq!(shifted_res.n_wraps, 5);
        assert!(shifted_res.segments.iter().all(|s| (s.length_kpc - 100.0).abs() < 1e-9));
        assert!((shifted_res.covered_length_kpc - shifted_len).abs() < 1e-9);
    }

    #[test]
    fn test_compound_periodic_ray_256_wrap_ceiling_and_degenerate_axis_parallel_termination() {
        let l_box = 100.0_f64;
        let snap = lattice_snapshot(2, 50.0, 1.0e-3, |_| true);
        let index = SpatialIndex::build(&snap);

        // Exact MAX_COMPOUND_RAY_BOX_WRAPS (256) axis-parallel wraps complete without truncation.
        let len_256 = (MAX_COMPOUND_RAY_BOX_WRAPS as f64) * l_box;
        for (origin, dir) in [
            ([0.0, 50.0, 50.0], [1.0, 0.0, 0.0]),
            ([l_box, l_box, 0.0], [-1.0, 0.0, 0.0]),
            ([0.0, 0.0, 0.0], [0.0, 1.0, 0.0]),
            ([50.0, l_box, l_box], [0.0, 0.0, -1.0]),
        ] {
            let res = cast_compound_periodic_ray(&snap, &index, origin, dir, len_256, 0.0, false);
            assert!(res.periodic && !res.truncated);
            assert_eq!(res.n_wraps, MAX_COMPOUND_RAY_BOX_WRAPS);
            assert!((res.covered_length_kpc - len_256).abs() < 1e-6);
            assert!(res.segments.iter().all(|s| (s.length_kpc - l_box).abs() < 1e-9));
        }

        // 256.5 box lengths along oblique 3D diagonal stays below MAX_COMPOUND_RAY_SLAB_SEGMENTS.
        let diag_len = 256.5 * l_box;
        let diag = cast_compound_periodic_ray(
            &snap,
            &index,
            [12.0, 34.0, 56.0],
            [1.0, 1.0, 1.0],
            diag_len,
            0.0,
            false,
        );
        assert!(diag.periodic && !diag.truncated);
        assert!(diag.n_wraps > MAX_COMPOUND_RAY_BOX_WRAPS);
        assert!(diag.n_wraps < MAX_COMPOUND_RAY_SLAB_SEGMENTS);
        assert!((diag.covered_length_kpc - diag_len).abs() < 1e-6);

        // Degenerate face/edge/corner axis-parallel and near-axis-parallel rays requesting 2,000 wraps
        // terminate cleanly at MAX_COMPOUND_RAY_SLAB_SEGMENTS with consistent metrics.
        let huge_len = 2_000.0 * l_box;
        for (origin, dir) in [
            ([0.0, l_box, 0.0], [1.0, 0.0, 0.0]),
            ([l_box, l_box, l_box], [-1.0, 0.0, 0.0]),
            ([0.0, 0.0, 0.0], [1.0, 1e-14, 0.0]),
            ([0.0, l_box - 1e-15, 0.0], [1.0, 1e-16, 0.0]),
            ([l_box, 0.0, l_box], [-1.0, -1e-15, 1e-16]),
        ] {
            let res = cast_compound_periodic_ray(&snap, &index, origin, dir, huge_len, 0.0, false);
            assert!(res.truncated);
            assert_eq!(res.n_wraps, MAX_COMPOUND_RAY_SLAB_SEGMENTS);
            let seg_sum: f64 = res.segments.iter().map(|s| s.length_kpc).sum();
            assert!((res.total_length_kpc - seg_sum).abs() < 1e-6);
            assert!((res.covered_length_kpc - res.total_length_kpc).abs() < 1e-6);
            assert!(res.z_end.is_finite() && res.delta_x.is_finite());
            assert!(res.segments.windows(2).all(|w| w[1].s_start_kpc >= w[0].s_start_kpc));
        }
    }

    #[test]
    fn test_compound_periodic_ray_degenerate_direction_overflow_and_negative_box_size() {
        let snap = lattice_snapshot(2, 50.0, 1.0e-3, |_| true);
        let index = SpatialIndex::build(&snap);

        // Zero, signed-zero, sub-threshold, overflow, NaN, and Inf directions
        let bad_dirs = [
            [0.0, 0.0, 0.0],
            [-0.0, 0.0, 0.0],
            [1e-13, 0.0, 0.0],
            [f64::MIN_POSITIVE, 0.0, 0.0],
            [1e200, 0.0, 0.0],
            [1e154, 1e154, 0.0],
            [f64::NAN, 0.0, 0.0],
            [f64::INFINITY, 1.0, 0.0],
            [f64::NEG_INFINITY, 0.0, 0.0],
        ];
        for dir in bad_dirs {
            let res = cast_compound_periodic_ray(&snap, &index, [25.0, 25.0, 25.0], dir, 500.0, 0.0, false);
            assert_eq!(res.n_wraps, 0, "dir={dir:?}");
            assert_eq!(res.covered_length_kpc, 0.0, "dir={dir:?}");
            assert!(res.segments.is_empty(), "dir={dir:?}");
            assert!(res.ray.samples.is_empty(), "dir={dir:?}");
            assert!(res.z_end.is_finite() && res.delta_x.is_finite());
        }

        // Zero, negative, NaN, and Inf requested lengths
        for bad_len in [0.0, -100.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let res = cast_compound_periodic_ray(&snap, &index, [25.0, 25.0, 25.0], [1.0, 0.0, 0.0], bad_len, 0.0, false);
            assert_eq!(res.n_wraps, 0, "len={bad_len}");
            assert_eq!(res.total_length_kpc, 0.0, "len={bad_len}");
            assert_eq!(res.covered_length_kpc, 0.0, "len={bad_len}");
            assert!(res.segments.is_empty(), "len={bad_len}");
        }

        // Origin subtraction overflow: box passes verified_periodic_box, then origin - box_origin
        // overflows to +Inf -> rem_euclid yields NaN -> wrap_overflow rejects the ray.
        let mut ovf_snap = snap.clone();
        ovf_snap.meta.box_size_kpc = 1.7e308;
        ovf_snap.meta.periodic_origin_kpc = Some([-1e307, 0.0, 0.0]);
        assert!(verified_periodic_box(&ovf_snap, &index).is_some());
        let res_ovf = cast_compound_periodic_ray(
            &ovf_snap,
            &index,
            [1.7e308, 25.0, 25.0],
            [0.6, 0.8, 0.0],
            500.0,
            0.0,
            false,
        );
        assert!(res_ovf.periodic);
        assert_eq!(res_ovf.n_wraps, 0);
        assert!(res_ovf.segments.is_empty());
        assert!(res_ovf.ray.samples.is_empty());
        assert_eq!(res_ovf.covered_length_kpc, 0.0);

        // Negative, zero, NaN, Inf, and overflow box_size_kpc never wrap/tile
        for bad_box in [-100.0, -0.0, 0.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY, f64::MAX] {
            let mut bad_snap = snap.clone();
            bad_snap.meta.box_size_kpc = bad_box;
            assert!(
                verified_periodic_box(&bad_snap, &index).is_none(),
                "box_size_kpc={bad_box} must fail verified_periodic_box"
            );
            let resolved_box = periodic_box_size_kpc(&bad_snap, &index);
            assert!(resolved_box.is_finite() && resolved_box > 0.0, "box_size_kpc={bad_box}");
            let res = cast_compound_periodic_ray(
                &bad_snap,
                &index,
                [10.0, 25.0, 25.0],
                [1.0, 0.0, 0.0],
                500.0,
                0.0,
                false,
            );
            assert!(!res.periodic, "box_size_kpc={bad_box}");
            assert!(res.n_wraps <= 1, "box_size_kpc={bad_box} must not wrap, got {}", res.n_wraps);
            assert!(res.warnings.iter().any(|w| w.contains("not wrapped")));
            assert!(res.covered_length_kpc.is_finite() && res.z_end.is_finite());
        }

        // Empty snapshot marked periodic must not pass verified_periodic_box
        let mut empty = lattice_snapshot(0, 10.0, 1.0e-3, |_| true);
        empty.meta.periodic = true;
        empty.meta.box_size_kpc = 100.0;
        let empty_idx = SpatialIndex::build(&empty);
        assert!(verified_periodic_box(&empty, &empty_idx).is_none());
        let empty_res = cast_compound_periodic_ray(&empty, &empty_idx, [10.0, 10.0, 10.0], [1.0, 0.0, 0.0], 500.0, 0.0, false);
        assert!(!empty_res.periodic && empty_res.n_wraps == 0 && empty_res.segments.is_empty());

        // Direct trace_voronoi_bisector_periodic guards
        assert!(index.trace_voronoi_bisector_periodic(&snap, [10.0, 10.0, 10.0], [1.0, 0.0, 0.0], 100.0, Some(([0.0; 3], -50.0))).is_empty());
        assert!(index.trace_voronoi_bisector_periodic(&snap, [10.0, 10.0, 10.0], [1.0, 0.0, 0.0], 100.0, Some(([f64::NAN, 0.0, 0.0], 100.0))).is_empty());
        assert!(index.trace_voronoi_bisector_periodic(&snap, [1e308, 10.0, 10.0], [1.0, 0.0, 0.0], 100.0, Some(([-1e308, 0.0, 0.0], 100.0))).is_empty());
        assert!(index.trace_voronoi_bisector_periodic(&snap, [10.0, 10.0, 10.0], [0.0, 0.0, 0.0], 100.0, Some(([0.0; 3], 100.0))).is_empty());
        assert!(index.trace_voronoi_bisector_periodic(&snap, [10.0, 10.0, 10.0], [1.0, 0.0, 0.0], 100.0, Some(([1e308, 0.0, 0.0], 100.0))).is_empty());

        // Tiny sub-pc periodic box does not collapse under face-snap tolerance
        let tiny_l = 0.002_f64;
        let tiny_snap = lattice_snapshot(2, (tiny_l * 0.5) as f32, 1.0e2, |_| true);
        let tiny_idx = SpatialIndex::build(&tiny_snap);
        let tiny_res = cast_compound_periodic_ray(
            &tiny_snap,
            &tiny_idx,
            [0.0, 0.5 * tiny_l, 0.5 * tiny_l],
            [1.0, 0.0, 0.0],
            3.5 * tiny_l,
            0.0,
            false,
        );
        assert!(tiny_res.periodic && tiny_res.n_wraps == 4);
        assert!((tiny_res.covered_length_kpc - 3.5 * tiny_l).abs() < 1e-12);
    }

    #[test]
    fn test_compound_periodic_ray_sub_ulp_grazing_slab_continues() {
        // Regression for sub-ULP corner/edge slabs rounding away in s_cum + seg_len:
        // both cast_compound_periodic_ray and trace_voronoi_bisector_periodic must continue
        // wrapping across the periodic box instead of truncating prematurely.
        let l_100 = 100.0_f64;
        let snap_100 = lattice_snapshot(2, 50.0, 1.0e-3, |_| true);
        let idx_100 = SpatialIndex::build(&snap_100);
        let origin_100 = [0.0, 3.0000000000000003e-13, 50.0];
        let dir_raw: [f64; 3] = [1.0, 0.2, 0.0];
        let norm = (dir_raw[0] * dir_raw[0] + dir_raw[1] * dir_raw[1]).sqrt();
        let dir_unit = [dir_raw[0] / norm, dir_raw[1] / norm, 0.0];
        let len_100 = 25_600.0_f64;

        let res_100 = cast_compound_periodic_ray(
            &snap_100,
            &idx_100,
            origin_100,
            dir_raw,
            len_100,
            0.0,
            false,
        );
        assert!(res_100.periodic && !res_100.truncated);
        assert!((res_100.total_length_kpc - len_100).abs() < 1e-9);
        assert!((res_100.covered_length_kpc - len_100).abs() < 1e-6);

        let vor_100 = idx_100.trace_voronoi_bisector_periodic(
            &snap_100,
            origin_100,
            dir_unit,
            len_100,
            Some(([0.0; 3], l_100)),
        );
        let vor_100_len: f64 = vor_100.iter().map(|c| c.2).sum();
        assert!(
            (vor_100_len - len_100).abs() < 1e-6,
            "100 kpc Voronoi grazing ray truncated: {vor_100_len} vs {len_100}"
        );

        // Large 300 Mpc box case where sub-ULP slab occurs around 67.3 Mpc.
        let l_300m = 300_000.0_f64;
        let snap_300m = lattice_snapshot(2, (l_300m * 0.5) as f32, 1.0e-6, |_| true);
        let idx_300m = SpatialIndex::build(&snap_300m);
        let origin_300m = [0.0, 1e-9, 150_000.0];
        let len_300m = 76_800_000.0_f64;
        let vor_300m = idx_300m.trace_voronoi_bisector_periodic(
            &snap_300m,
            origin_300m,
            dir_unit,
            len_300m,
            Some(([0.0; 3], l_300m)),
        );
        let vor_300m_len: f64 = vor_300m.iter().map(|c| c.2).sum();
        assert!(
            (vor_300m_len - len_300m).abs() < 1e-2,
            "300 Mpc Voronoi grazing ray truncated: {vor_300m_len} vs {len_300m}"
        );
    }
}
