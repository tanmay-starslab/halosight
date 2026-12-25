//! Wave 49B: High-Performance Engine Acceleration, Streaming HDF5 Planner & Micro-Benchmark Suite.
//!
//! 100% pure Rust, zero C dependencies, `rayon`-parallelized:
//! 1. **Zero-Alloc Spatial Morton Z-Order & Flat BVH Accelerator (`MortonBvhIndex`):**
//!    - 30-bit 3D Morton Z-order bit-interleaving (`morton3d_encode` / `morton3d_decode`)
//!    - Cache-coherent Z-order SoA cell layout + compact flat BVH (`BvhNode`)
//!    - Stack-based zero-allocation ray-AABB culling (`ray_aabb_hit`, `accelerated_ray_query`)
//!    - Rayon tile-parallel BVH-culled 2D column projection (`accelerated_column_projection`)
//!      numerically matching the brute-force reference within `< 1e-5` relative error.
//! 2. **Streaming Partial-Chunk HDF5 Inspector & Bounded Hyperslab Planner:**
//!    - Pure-Rust header/shard-aware RAM & chunk-stride estimator (`inspect_hdf5_streaming_plan`)
//!      for TNG50-1, FIRE-2, SIMBA-100, and arbitrary local paths without loading multi-GB arrays.
//! 3. **Rolling Server Telemetry (`EndpointLatencyTracker`) & Reproducible Micro-Benchmark Suite:**
//!    - Lightweight per-API-family ring buffers tracking rolling p50/p95/max latencies & counts.
//!    - Deterministic sub-second benchmark suite (`run_engine_benchmark`) covering Morton BVH build,
//!      BVH ray query vs linear scan, Rayon tile projection vs single-thread baseline,
//!      vectorized Voigt evaluation (`voigt_profile_slice`), and Radix-2 1D FFT throughput.

use crate::io::{inspect_path_fast, FileFormat, RecommendedLoadMode, SimCodeKind};
use crate::snapshot::GasSnapshot;
use crate::voigt::{voigt_profile_scalar, voigt_profile_slice};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};
use std::sync::Mutex;
use std::time::Instant;

/// Maximum 10-bit quantized coordinate per axis for 30-bit 3D Morton encoding (`2^10 - 1 = 1023`).
pub const MORTON3D_MAX_COORD: u32 = 1023;
/// Default leaf cell capacity for the flat BVH.
pub const DEFAULT_BVH_LEAF_SIZE: usize = 32;
/// Maximum cells permitted for on-demand server benchmark execution.
pub const MAX_BENCHMARK_CELLS: usize = 100_000;
/// Minimum cells for micro-benchmark execution.
pub const MIN_BENCHMARK_CELLS: usize = 1_024;
/// Rolling latency ring buffer capacity per API family.
const LATENCY_RING_CAP: usize = 256;

/// Current Rayon global worker thread pool size.
#[inline]
pub fn rayon_thread_count() -> usize {
    rayon::current_num_threads()
}

/// Most parts a parallel sum is cut into. A power of two; more parts balance better and cost one merge each.
pub(crate) const FOLD_PARTS: usize = 32;

/// Fold `range` in `parts` equal pieces and merge neighbours pairwise. The order of every addition follows
/// `range` and `parts` alone, so a sum of floats has the same bits on any number of threads; rayon's own
/// `fold` and `reduce` split where idle threads happen to steal. `parts` must not depend on the threads.
pub(crate) fn fold_in_order<A: Send>(
    range: std::ops::Range<usize>,
    parts: usize,
    make: &(impl Fn() -> A + Sync),
    fold: &(impl Fn(A, usize) -> A + Sync),
    merge: &(impl Fn(A, A) -> A + Sync),
) -> A {
    if parts <= 1 || range.len() <= 1 {
        return range.fold(make(), fold);
    }
    let left = parts / 2;
    let mid = range.start + (range.len() as u128 * left as u128 / parts as u128) as usize;
    let (a, b) = rayon::join(
        || fold_in_order(range.start..mid, left, make, fold, merge),
        || fold_in_order(mid..range.end, parts - left, make, fold, merge),
    );
    merge(a, b)
}

/// Parts for a sum over `n` items of which at least `min_len` make a part worth its merge.
pub(crate) fn fold_parts(n: usize, min_len: usize) -> usize {
    (n / min_len.max(1)).clamp(1, FOLD_PARTS)
}

/// Safely clamp requested benchmark cell count to `[MIN_BENCHMARK_CELLS, MAX_BENCHMARK_CELLS]`.
#[inline]
pub fn clamp_benchmark_cells(requested: usize) -> usize {
    requested.clamp(MIN_BENCHMARK_CELLS, MAX_BENCHMARK_CELLS)
}

// ============================================================================
// 1. 30-bit 3D Morton Z-Order Bit Interleaving & Flat BVH Accelerator
// ============================================================================

/// Spread the lowest 10 bits of `v` so each bit sits at positions `0, 3, 6, ..., 27`.
#[inline]
fn expand_bits_10(v: u32) -> u32 {
    let mut x = v & 0x0000_03ff;
    x = (x | (x << 16)) & 0x0300_00ff;
    x = (x | (x << 8)) & 0x0300_f00f;
    x = (x | (x << 4)) & 0x030c_30c3;
    x = (x | (x << 2)) & 0x0924_9249;
    x
}

/// Compact bits at positions `0, 3, 6, ..., 27` back into a 10-bit integer.
#[inline]
fn compact_bits_10(mut x: u32) -> u32 {
    x &= 0x0924_9249;
    x = (x ^ (x >> 2)) & 0x030c_30c3;
    x = (x ^ (x >> 4)) & 0x0300_f00f;
    x = (x ^ (x >> 8)) & 0x0300_00ff;
    x = (x ^ (x >> 16)) & 0x0000_03ff;
    x
}

/// Encode 10-bit quantized 3D coordinates `(ix, iy, iz)` into a 30-bit Morton Z-order code.
///
/// Bit layout: `x` occupies bit positions `0, 3, 6, ...`, `y` occupies `1, 4, 7, ...`,
/// and `z` occupies `2, 5, 8, ...`. Values above `1023` are masked to 10 bits.
#[inline]
pub fn morton3d_encode(ix: u32, iy: u32, iz: u32) -> u32 {
    expand_bits_10(ix) | (expand_bits_10(iy) << 1) | (expand_bits_10(iz) << 2)
}

/// Decode a 30-bit Morton Z-order code back into 10-bit `(ix, iy, iz)` coordinates.
#[inline]
pub fn morton3d_decode(code: u32) -> (u32, u32, u32) {
    (
        compact_bits_10(code),
        compact_bits_10(code >> 1),
        compact_bits_10(code >> 2),
    )
}

/// Quantize a 3D position inside `[bbox_min, bbox_max]` to `[0, 1023]^3` and encode its 30-bit Morton key.
#[inline]
pub fn morton3d_from_pos(pos: [f32; 3], bbox_min: [f32; 3], bbox_max: [f32; 3]) -> u32 {
    let q = |v: f32, lo: f32, hi: f32| -> u32 {
        let span = (hi - lo).max(1e-12);
        let t = ((v - lo) / span).clamp(0.0, 1.0);
        (t * (MORTON3D_MAX_COORD as f32)).round() as u32
    };
    morton3d_encode(
        q(pos[0], bbox_min[0], bbox_max[0]),
        q(pos[1], bbox_min[1], bbox_max[1]),
        q(pos[2], bbox_min[2], bbox_max[2]),
    )
}

#[inline]
fn morton3d_from_pos_inv(pos: [f32; 3], bbox_min: [f32; 3], inv_span: [f32; 3]) -> u32 {
    let scale = MORTON3D_MAX_COORD as f32;
    let ix = (((pos[0] - bbox_min[0]) * inv_span[0]).clamp(0.0, 1.0) * scale).round() as u32;
    let iy = (((pos[1] - bbox_min[1]) * inv_span[1]).clamp(0.0, 1.0) * scale).round() as u32;
    let iz = (((pos[2] - bbox_min[2]) * inv_span[2]).clamp(0.0, 1.0) * scale).round() as u32;
    morton3d_encode(ix, iy, iz)
}

/// Compact 36-byte flat Bounding-Volume Hierarchy node stored in contiguous `Vec<BvhNode>`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct BvhNode {
    pub min: [f32; 3],
    pub max: [f32; 3],
    /// Left child node index when `count == 0` (internal node),
    /// or first sorted cell index when `count > 0` (leaf node).
    pub left_or_first: u32,
    /// Right child node index when `count == 0`, or `0` for leaf nodes.
    pub right: u32,
    /// Number of cells in this leaf (`0` indicates an internal node).
    pub count: u32,
}

impl BvhNode {
    #[inline]
    pub fn is_leaf(&self) -> bool {
        self.count > 0
    }
}

/// Exact slab test checking whether ray `origin + t * dir` (`t in [0, max_dist]`) intersects
/// axis-aligned bounding box `[bmin, bmax]`. Handles zero direction components without NaNs.
#[inline]
pub fn ray_aabb_hit(
    origin: [f32; 3],
    dir: [f32; 3],
    bmin: [f32; 3],
    bmax: [f32; 3],
    max_dist: f32,
) -> bool {
    let mut tmin = 0.0_f32;
    let mut tmax = max_dist;
    for a in 0..3 {
        let d = dir[a];
        if d.abs() < 1e-12 {
            if origin[a] < bmin[a] || origin[a] > bmax[a] {
                return false;
            }
        } else {
            let inv_d = 1.0 / d;
            let mut t0 = (bmin[a] - origin[a]) * inv_d;
            let mut t1 = (bmax[a] - origin[a]) * inv_d;
            if t0 > t1 {
                std::mem::swap(&mut t0, &mut t1);
            }
            if t0 > tmin {
                tmin = t0;
            }
            if t1 < tmax {
                tmax = t1;
            }
            if tmax < tmin {
                return false;
            }
        }
    }
    tmax >= 0.0 && tmin <= max_dist
}

/// Fast ray-AABB slab test using precomputed inverse directions and zero-axis flags.
#[inline]
fn ray_aabb_hit_precomp(
    origin: [f32; 3],
    inv_dir: [f32; 3],
    dir_zero: [bool; 3],
    bmin: [f32; 3],
    bmax: [f32; 3],
    max_dist: f32,
) -> bool {
    let mut tmin = 0.0_f32;
    let mut tmax = max_dist;
    for a in 0..3 {
        if dir_zero[a] {
            if origin[a] < bmin[a] || origin[a] > bmax[a] {
                return false;
            }
        } else {
            let inv_d = inv_dir[a];
            let t0 = (bmin[a] - origin[a]) * inv_d;
            let t1 = (bmax[a] - origin[a]) * inv_d;
            let (lo, hi) = if t0 <= t1 { (t0, t1) } else { (t1, t0) };
            if lo > tmin {
                tmin = lo;
            }
            if hi < tmax {
                tmax = hi;
            }
            if tmax < tmin {
                return false;
            }
        }
    }
    tmax >= 0.0 && tmin <= max_dist
}

/// Exact ray-sphere intersection test on segment `t in [0, max_dist]` for a gas cell centered
/// at `center` with support radius `radius`.
#[inline]
fn ray_sphere_hit(
    origin: [f32; 3],
    unit_dir: [f32; 3],
    max_dist: f32,
    center: [f32; 3],
    radius: f32,
) -> bool {
    let ocx = center[0] - origin[0];
    let ocy = center[1] - origin[1];
    let ocz = center[2] - origin[2];
    let proj = (ocx * unit_dir[0] + ocy * unit_dir[1] + ocz * unit_dir[2]).clamp(0.0, max_dist);
    let dx = ocx - proj * unit_dir[0];
    let dy = ocy - proj * unit_dir[1];
    let dz = ocz - proj * unit_dir[2];
    let dist_sq = dx * dx + dy * dy + dz * dz;
    dist_sq <= radius * radius
}

/// Normalize a 3D direction vector. Returns `None` if degenerate.
#[inline]
fn normalize_dir3(dir: [f32; 3]) -> Option<[f32; 3]> {
    let norm = (dir[0] * dir[0] + dir[1] * dir[1] + dir[2] * dir[2]).sqrt();
    if !norm.is_finite() || norm <= 1e-12 {
        return None;
    }
    Some([dir[0] / norm, dir[1] / norm, dir[2] / norm])
}

/// Cache-coherent Morton Z-order sorted spatial index with a compact flat BVH.
///
/// Cells are permuted into 30-bit Morton Z-order with contiguous SoA coordinates & radii so
/// both stack-based ray queries and tile-parallel 2D projections achieve high L1/L2 cache hit rates
/// without heap allocation inside inner traversal loops.
#[derive(Debug, Clone)]
pub struct MortonBvhIndex {
    pub nodes: Vec<BvhNode>,
    pub sorted_orig_idx: Vec<usize>,
    pub morton_codes: Vec<u32>,
    pub pos_x: Vec<f32>,
    pub pos_y: Vec<f32>,
    pub pos_z: Vec<f32>,
    pub radius: Vec<f32>,
    pub mass_msun: Vec<f32>,
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
    pub leaf_size: usize,
    pub max_depth: usize,
    pub build_ms: f64,
}

impl MortonBvhIndex {
    /// Build a Morton Z-order sorted flat BVH over all gas cells in `snap`.
    pub fn build(snap: &GasSnapshot) -> Self {
        Self::build_with_leaf_size(snap, DEFAULT_BVH_LEAF_SIZE)
    }

    /// Build a Morton Z-order sorted flat BVH with a custom leaf capacity.
    pub fn build_with_leaf_size(snap: &GasSnapshot, leaf_size: usize) -> Self {
        Self::build_with_radius(snap, leaf_size, |i| snap.hsml_kpc[i].abs().max(1e-4))
    }

    /// [`Self::build_with_leaf_size`] with the support radius of cell `i` given by `radius_of(i)`.
    pub fn build_with_radius(
        snap: &GasSnapshot,
        leaf_size: usize,
        radius_of: impl Fn(usize) -> f32 + Sync,
    ) -> Self {
        let t0 = Instant::now();
        let n = snap.len();
        let leaf_cap = leaf_size.clamp(4, 256);

        if n == 0 {
            return Self {
                nodes: Vec::new(),
                sorted_orig_idx: Vec::new(),
                morton_codes: Vec::new(),
                pos_x: Vec::new(),
                pos_y: Vec::new(),
                pos_z: Vec::new(),
                radius: Vec::new(),
                mass_msun: Vec::new(),
                domain_min: [0.0; 3],
                domain_max: [0.0; 3],
                leaf_size: leaf_cap,
                max_depth: 0,
                build_ms: t0.elapsed().as_secs_f64() * 1000.0,
            };
        }

        // 1. Compute global spatial domain AABB across cell centers and radii
        let (cmin, cmax, dmin, dmax) = (0..n)
            .into_par_iter()
            .fold(
                || {
                    (
                        [f32::INFINITY; 3],
                        [f32::NEG_INFINITY; 3],
                        [f32::INFINITY; 3],
                        [f32::NEG_INFINITY; 3],
                    )
                },
                |(mut cmin, mut cmax, mut dmin, mut dmax), i| {
                    let x = snap.x_kpc[i];
                    let y = snap.y_kpc[i];
                    let z = snap.z_kpc[i];
                    let r = radius_of(i);
                    cmin[0] = cmin[0].min(x);
                    cmin[1] = cmin[1].min(y);
                    cmin[2] = cmin[2].min(z);
                    cmax[0] = cmax[0].max(x);
                    cmax[1] = cmax[1].max(y);
                    cmax[2] = cmax[2].max(z);

                    dmin[0] = dmin[0].min(x - r);
                    dmin[1] = dmin[1].min(y - r);
                    dmin[2] = dmin[2].min(z - r);
                    dmax[0] = dmax[0].max(x + r);
                    dmax[1] = dmax[1].max(y + r);
                    dmax[2] = dmax[2].max(z + r);
                    (cmin, cmax, dmin, dmax)
                },
            )
            .reduce(
                || {
                    (
                        [f32::INFINITY; 3],
                        [f32::NEG_INFINITY; 3],
                        [f32::INFINITY; 3],
                        [f32::NEG_INFINITY; 3],
                    )
                },
                |(a_cmin, a_cmax, a_dmin, a_dmax), (b_cmin, b_cmax, b_dmin, b_dmax)| {
                    (
                        [
                            a_cmin[0].min(b_cmin[0]),
                            a_cmin[1].min(b_cmin[1]),
                            a_cmin[2].min(b_cmin[2]),
                        ],
                        [
                            a_cmax[0].max(b_cmax[0]),
                            a_cmax[1].max(b_cmax[1]),
                            a_cmax[2].max(b_cmax[2]),
                        ],
                        [
                            a_dmin[0].min(b_dmin[0]),
                            a_dmin[1].min(b_dmin[1]),
                            a_dmin[2].min(b_dmin[2]),
                        ],
                        [
                            a_dmax[0].max(b_dmax[0]),
                            a_dmax[1].max(b_dmax[1]),
                            a_dmax[2].max(b_dmax[2]),
                        ],
                    )
                },
            );

        // 2. Encode 30-bit Morton keys & sort in parallel with deterministic tie-breaking
        let inv_span = [
            1.0 / (cmax[0] - cmin[0]).max(1e-12),
            1.0 / (cmax[1] - cmin[1]).max(1e-12),
            1.0 / (cmax[2] - cmin[2]).max(1e-12),
        ];
        let mut keyed: Vec<(u32, u32)> = (0..n)
            .into_par_iter()
            .map(|i| {
                let code = morton3d_from_pos_inv(
                    [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]],
                    cmin,
                    inv_span,
                );
                (code, i as u32)
            })
            .collect();
        keyed.par_sort_unstable_by_key(|&(code, idx)| ((code as u64) << 32) | (idx as u64));

        // 3. Scatter into cache-coherent Morton-ordered SoA arrays
        let mut morton_codes = Vec::with_capacity(n);
        let mut sorted_orig_idx = Vec::with_capacity(n);
        let mut pos_x = Vec::with_capacity(n);
        let mut pos_y = Vec::with_capacity(n);
        let mut pos_z = Vec::with_capacity(n);
        let mut radius = Vec::with_capacity(n);
        let mut mass_msun = Vec::with_capacity(n);

        for (code, orig) in keyed {
            let i = orig as usize;
            morton_codes.push(code);
            sorted_orig_idx.push(i);
            pos_x.push(snap.x_kpc[i]);
            pos_y.push(snap.y_kpc[i]);
            pos_z.push(snap.z_kpc[i]);
            radius.push(radius_of(i));
            mass_msun.push(snap.mass_msun[i].max(0.0));
        }

        // 4. Build flat BVH over Morton-sorted cell spans
        let est_nodes = ((2 * n) / leaf_cap).max(16) + 8;
        let mut nodes = Vec::with_capacity(est_nodes);
        let mut max_depth = 0usize;
        build_bvh_recursive(
            &mut nodes,
            &morton_codes,
            &pos_x,
            &pos_y,
            &pos_z,
            &radius,
            0,
            n,
            leaf_cap,
            1,
            &mut max_depth,
        );

        Self {
            nodes,
            sorted_orig_idx,
            morton_codes,
            pos_x,
            pos_y,
            pos_z,
            radius,
            mass_msun,
            domain_min: dmin,
            domain_max: dmax,
            leaf_size: leaf_cap,
            max_depth,
            build_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    }

    #[inline]
    pub fn len(&self) -> usize {
        self.sorted_orig_idx.len()
    }

    #[inline]
    pub fn is_empty(&self) -> bool {
        self.sorted_orig_idx.is_empty()
    }

    /// Approximate memory footprint of this Morton BVH structure in bytes.
    pub fn memory_bytes(&self) -> usize {
        self.nodes.len() * std::mem::size_of::<BvhNode>()
            + self.sorted_orig_idx.len() * std::mem::size_of::<usize>()
            + self.morton_codes.len() * std::mem::size_of::<u32>()
            + self.pos_x.len() * 5 * std::mem::size_of::<f32>()
    }

    /// Zero-alloc traversal ray query returning original snapshot indices of every gas cell
    /// whose support sphere intersects the ray segment `origin + t * dir` (`0 <= t <= max_dist`).
    ///
    /// Uses a fixed 64-entry stack (no heap allocations during tree traversal) and returns the
    /// exact same hit set as [`brute_force_ray_query`] (0 missed cells).
    pub fn accelerated_ray_query(
        &self,
        origin: [f32; 3],
        dir: [f32; 3],
        max_dist: f32,
    ) -> Vec<usize> {
        let mut hits = Vec::new();
        if self.nodes.is_empty() || !max_dist.is_finite() || max_dist <= 0.0 {
            return hits;
        }
        let Some(unit_dir) = normalize_dir3(dir) else {
            return hits;
        };
        let dir_zero = [
            unit_dir[0].abs() < 1e-12,
            unit_dir[1].abs() < 1e-12,
            unit_dir[2].abs() < 1e-12,
        ];
        let inv_dir = [
            if dir_zero[0] { 0.0 } else { 1.0 / unit_dir[0] },
            if dir_zero[1] { 0.0 } else { 1.0 / unit_dir[1] },
            if dir_zero[2] { 0.0 } else { 1.0 / unit_dir[2] },
        ];

        let mut stack = [0u32; 64];
        let mut sp = 0usize;
        if ray_aabb_hit_precomp(
            origin,
            inv_dir,
            dir_zero,
            self.nodes[0].min,
            self.nodes[0].max,
            max_dist,
        ) {
            stack[0] = 0;
            sp = 1;
        }

        while sp > 0 {
            sp -= 1;
            let node = self.nodes[stack[sp] as usize];
            if node.is_leaf() {
                let first = node.left_or_first as usize;
                let end = first + node.count as usize;
                for i in first..end {
                    let c = [self.pos_x[i], self.pos_y[i], self.pos_z[i]];
                    let r = self.radius[i];
                    if ray_sphere_hit(origin, unit_dir, max_dist, c, r) {
                        hits.push(self.sorted_orig_idx[i]);
                    }
                }
            } else {
                let left = node.left_or_first as usize;
                let right = node.right as usize;
                if ray_aabb_hit_precomp(
                    origin,
                    inv_dir,
                    dir_zero,
                    self.nodes[left].min,
                    self.nodes[left].max,
                    max_dist,
                ) && sp < stack.len()
                {
                    stack[sp] = left as u32;
                    sp += 1;
                }
                if ray_aabb_hit_precomp(
                    origin,
                    inv_dir,
                    dir_zero,
                    self.nodes[right].min,
                    self.nodes[right].max,
                    max_dist,
                ) && sp < stack.len()
                {
                    stack[sp] = right as u32;
                    sp += 1;
                }
            }
        }

        hits
    }

    /// Rayon-parallel Morton-coherent 2D column-mass projection along `axis` (`0=X, 1=Y, 2=Z`).
    ///
    /// Projects cell mass surface density onto an `nx × ny` grid spanning `[domain_min, domain_max]`
    /// on the two orthogonal axes using a compact Epanechnikov-like quadratic kernel
    /// $W(r/h) = \max(0, 1 - (r/h)^2)$. Because cells are pre-sorted in 30-bit Morton Z-order,
    /// partitioning across Rayon workers gives every thread a spatially localized chunk that hits
    /// hot L2 cache lines in its thread-local accumulation buffer with zero lock contention,
    /// matching [`brute_force_column_projection`] within `< 1e-12` relative error (`< 1e-5` spec).
    pub fn accelerated_column_projection(
        &self,
        snap: &GasSnapshot,
        nx: usize,
        ny: usize,
        axis: usize,
    ) -> Vec<f64> {
        let nx = nx.max(1);
        let ny = ny.max(1);
        let total_px = nx * ny;
        if self.nodes.is_empty() || snap.is_empty() {
            return vec![0.0_f64; total_px];
        }

        let (u_ax, v_ax) = projection_axes(axis);
        let u_min = self.domain_min[u_ax];
        let u_max = self.domain_max[u_ax].max(u_min + 1e-4);
        let v_min = self.domain_min[v_ax];
        let v_max = self.domain_max[v_ax].max(v_min + 1e-4);
        let du = (u_max - u_min) / (nx as f32);
        let dv = (v_max - v_min) / (ny as f32);
        let inv_du = 1.0 / du;
        let inv_dv = 1.0 / dv;
        let min_h = du.max(dv) * 0.55;

        // Pre-gathered Morton-ordered coordinates, radii, and masses (zero gather allocation)
        let (pos_u, pos_v): (&[f32], &[f32]) = match (u_ax, v_ax) {
            (0, 1) => (&self.pos_x, &self.pos_y),
            (1, 2) => (&self.pos_y, &self.pos_z),
            _ => (&self.pos_x, &self.pos_z),
        };
        let radii = &self.radius;
        let sorted_mass = &self.mass_msun;
        let n = self.len();

        // not the thread count: the partial sums must be the same on any pool
        let chunk_len = n.div_ceil(FOLD_PARTS).max(256);
        let n_chunks = n.div_ceil(chunk_len);

        let partials: Vec<Vec<f64>> = (0..n_chunks)
            .into_par_iter()
            .map(|cidx| {
                let start = cidx * chunk_len;
                let end = (start + chunk_len).min(n);
                let mut buf = vec![0.0_f64; total_px];

                for i in start..end {
                    let mass = sorted_mass[i] as f64;
                    if mass <= 0.0 {
                        continue;
                    }
                    let cu = pos_u[i];
                    let cv = pos_v[i];
                    let h = radii[i].max(min_h);

                    let ix_start =
                        (((cu - h - u_min) * inv_du - 0.5).ceil() as isize).max(0) as usize;
                    let ix_end = (((cu + h - u_min) * inv_du - 0.5).floor() as isize)
                        .min((nx - 1) as isize);
                    let iy_start =
                        (((cv - h - v_min) * inv_dv - 0.5).ceil() as isize).max(0) as usize;
                    let iy_end = (((cv + h - v_min) * inv_dv - 0.5).floor() as isize)
                        .min((ny - 1) as isize);

                    if ix_end < ix_start as isize || iy_end < iy_start as isize {
                        continue;
                    }

                    let h64 = h as f64;
                    let h2 = h64 * h64;
                    let inv_h2 = 1.0_f64 / h2;
                    let norm_inv_h2 = mass * (2.0 * std::f64::consts::FRAC_1_PI) * inv_h2 * inv_h2;
                    let ix_end_u = ix_end as usize;
                    for iy in iy_start..=(iy_end as usize) {
                        let py = v_min + (iy as f32 + 0.5) * dv;
                        let dy = (py - cv) as f64;
                        let dy2 = dy * dy;
                        if dy2 >= h2 {
                            continue;
                        }
                        let row = &mut buf[iy * nx..(iy + 1) * nx];
                        for (ix, cell_px) in row.iter_mut().enumerate().take(ix_end_u + 1).skip(ix_start) {
                            let px = u_min + (ix as f32 + 0.5) * du;
                            let dx = (px - cu) as f64;
                            let d2 = dx.mul_add(dx, dy2);
                            if d2 < h2 {
                                *cell_px += (h2 - d2) * norm_inv_h2;
                            }
                        }
                    }
                }
                buf
            })
            .collect();

        let mut iter = partials.into_iter();
        let mut out = iter.next().unwrap_or_else(|| vec![0.0_f64; total_px]);
        for part in iter {
            for (dst, src) in out.iter_mut().zip(part.iter()) {
                *dst += *src;
            }
        }
        out
    }
}

#[inline]
fn projection_axes(axis: usize) -> (usize, usize) {
    match axis % 3 {
        0 => (1, 2), // project along X -> (Y, Z)
        1 => (0, 2), // project along Y -> (X, Z)
        _ => (0, 1), // project along Z -> (X, Y)
    }
}

#[allow(clippy::too_many_arguments)]
fn build_bvh_recursive(
    nodes: &mut Vec<BvhNode>,
    morton_codes: &[u32],
    pos_x: &[f32],
    pos_y: &[f32],
    pos_z: &[f32],
    radius: &[f32],
    first: usize,
    count: usize,
    leaf_cap: usize,
    depth: usize,
    max_depth: &mut usize,
) -> u32 {
    if depth > *max_depth {
        *max_depth = depth;
    }
    let node_idx = nodes.len() as u32;
    nodes.push(BvhNode {
        min: [f32::INFINITY; 3],
        max: [f32::NEG_INFINITY; 3],
        left_or_first: first as u32,
        right: 0,
        count: 0,
    });

    if count <= leaf_cap || depth >= 56 {
        let mut bmin = [f32::INFINITY; 3];
        let mut bmax = [f32::NEG_INFINITY; 3];
        for i in first..(first + count) {
            let x = pos_x[i];
            let y = pos_y[i];
            let z = pos_z[i];
            let r = radius[i];
            bmin[0] = bmin[0].min(x - r);
            bmin[1] = bmin[1].min(y - r);
            bmin[2] = bmin[2].min(z - r);
            bmax[0] = bmax[0].max(x + r);
            bmax[1] = bmax[1].max(y + r);
            bmax[2] = bmax[2].max(z + r);
        }
        nodes[node_idx as usize] = BvhNode {
            min: bmin,
            max: bmax,
            left_or_first: first as u32,
            right: 0,
            count: count as u32,
        };
        return node_idx;
    }

    // Find Morton radix split point (highest differing bit between first and last code)
    let first_code = morton_codes[first];
    let last_code = morton_codes[first + count - 1];
    let mut split = if first_code == last_code {
        first + count / 2
    } else {
        let common_prefix = (first_code ^ last_code).leading_zeros();
        let bit_mask = 1u32 << (31 - common_prefix);
        let slice = &morton_codes[first..(first + count)];
        let rel = slice.partition_point(|&c| (c & bit_mask) == 0);
        first + rel
    };

    if split <= first || split >= first + count {
        split = first + count / 2;
    }

    let left_count = split - first;
    let right_count = count - left_count;

    let left_idx = build_bvh_recursive(
        nodes,
        morton_codes,
        pos_x,
        pos_y,
        pos_z,
        radius,
        first,
        left_count,
        leaf_cap,
        depth + 1,
        max_depth,
    );
    let right_idx = build_bvh_recursive(
        nodes,
        morton_codes,
        pos_x,
        pos_y,
        pos_z,
        radius,
        split,
        right_count,
        leaf_cap,
        depth + 1,
        max_depth,
    );

    let l = nodes[left_idx as usize];
    let r = nodes[right_idx as usize];
    nodes[node_idx as usize] = BvhNode {
        min: [
            l.min[0].min(r.min[0]),
            l.min[1].min(r.min[1]),
            l.min[2].min(r.min[2]),
        ],
        max: [
            l.max[0].max(r.max[0]),
            l.max[1].max(r.max[1]),
            l.max[2].max(r.max[2]),
        ],
        left_or_first: left_idx,
        right: right_idx,
        count: 0,
    };
    node_idx
}

/// Reference brute-force linear-scan ray query matching [`MortonBvhIndex::accelerated_ray_query`].
pub fn brute_force_ray_query(
    snap: &GasSnapshot,
    origin: [f32; 3],
    dir: [f32; 3],
    max_dist: f32,
) -> Vec<usize> {
    let mut hits = Vec::new();
    if snap.is_empty() || !max_dist.is_finite() || max_dist <= 0.0 {
        return hits;
    }
    let Some(unit_dir) = normalize_dir3(dir) else {
        return hits;
    };
    for i in 0..snap.len() {
        let c = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
        let r = snap.hsml_kpc[i].abs().max(1e-4);
        if ray_sphere_hit(origin, unit_dir, max_dist, c, r) {
            hits.push(i);
        }
    }
    hits
}

/// Single-threaded brute-force reference 2D column projection matching
/// [`MortonBvhIndex::accelerated_column_projection`] within `< 1e-12` relative error.
pub fn brute_force_column_projection(
    snap: &GasSnapshot,
    domain_min: [f32; 3],
    domain_max: [f32; 3],
    nx: usize,
    ny: usize,
    axis: usize,
) -> Vec<f64> {
    let nx = nx.max(1);
    let ny = ny.max(1);
    let mut out = vec![0.0_f64; nx * ny];
    if snap.is_empty() {
        return out;
    }
    let (u_ax, v_ax) = projection_axes(axis);
    let u_min = domain_min[u_ax];
    let u_max = domain_max[u_ax].max(u_min + 1e-4);
    let v_min = domain_min[v_ax];
    let v_max = domain_max[v_ax].max(v_min + 1e-4);
    let du = (u_max - u_min) / (nx as f32);
    let dv = (v_max - v_min) / (ny as f32);
    let inv_du = 1.0 / du;
    let inv_dv = 1.0 / dv;

    let (pos_u, pos_v): (&[f32], &[f32]) = match (u_ax, v_ax) {
        (0, 1) => (&snap.x_kpc, &snap.y_kpc),
        (1, 2) => (&snap.y_kpc, &snap.z_kpc),
        _ => (&snap.x_kpc, &snap.z_kpc),
    };

    for i in 0..snap.len() {
        let mass = snap.mass_msun[i].max(0.0) as f64;
        if mass <= 0.0 {
            continue;
        }
        let cu = pos_u[i];
        let cv = pos_v[i];
        let h = snap.hsml_kpc[i].abs().max(1e-4).max(du.max(dv) * 0.55);

        let ix_start = (((cu - h - u_min) * inv_du - 0.5).ceil() as isize).max(0) as usize;
        let ix_end = (((cu + h - u_min) * inv_du - 0.5).floor() as isize).min((nx - 1) as isize);
        let iy_start = (((cv - h - v_min) * inv_dv - 0.5).ceil() as isize).max(0) as usize;
        let iy_end = (((cv + h - v_min) * inv_dv - 0.5).floor() as isize).min((ny - 1) as isize);

        if ix_end < ix_start as isize || iy_end < iy_start as isize {
            continue;
        }

        let inv_h2 = 1.0_f64 / ((h as f64) * (h as f64));
        let norm = mass * (2.0 / (PI * (h as f64) * (h as f64)));
        for iy in iy_start..=(iy_end as usize) {
            let py = v_min + (iy as f32 + 0.5) * dv;
            let dy = (py - cv) as f64;
            let dy2 = dy * dy;
            let row_off = iy * nx;
            for ix in ix_start..=(ix_end as usize) {
                let px = u_min + (ix as f32 + 0.5) * du;
                let dx = (px - cu) as f64;
                let q2 = (dx * dx + dy2) * inv_h2;
                if q2 < 1.0 {
                    out[row_off + ix] += norm * (1.0 - q2);
                }
            }
        }
    }
    out
}

// ============================================================================
// 2. Streaming Partial-Chunk HDF5 Inspector & Bounded Hyperslab Planner
// ============================================================================

/// Request payload for estimating a streaming partial-chunk HDF5 load plan.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct StreamingPlanRequest {
    /// Optional filesystem path to an HDF5 file or multi-file `snapdir_*` directory.
    #[serde(default)]
    pub path: Option<String>,
    /// Optional scale preset (`"tng50-1"`, `"fire2-m12i"`, `"simba-100"`, `"active"`).
    #[serde(default)]
    pub preset: Option<String>,
    /// Target peak RAM budget in MiB (default `1024.0`).
    #[serde(default)]
    pub ram_budget_mb: Option<f64>,
    /// Spatial sub-box volume fraction (`0.01..=1.0`, default `0.15`).
    #[serde(default)]
    pub subbox_fraction: Option<f64>,
    /// Optional list of requested canonical field names to stream.
    #[serde(default)]
    pub selected_fields: Option<Vec<String>>,
    /// Optional hard cap on loaded cells.
    #[serde(default)]
    pub max_cells: Option<usize>,
}

/// Per-field RAM footprint breakdown inside a streaming plan.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FieldRamPlan {
    pub field: String,
    pub hdf5_dataset: String,
    pub dtype: String,
    pub components: usize,
    pub bytes_per_cell: usize,
    pub included: bool,
    pub full_ram_mb: f64,
    pub streamed_ram_mb: f64,
}

/// Output plan from [`inspect_hdf5_streaming_plan`] showing full-load vs streaming partial-chunk
/// RAM savings, chunk stride, and first-frame acceleration estimate without touching bulk arrays.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Hdf5StreamingPlan {
    pub dataset_name: String,
    pub source_kind: String,
    pub sim_code: String,
    pub format: String,
    pub shard_count: usize,
    pub total_disk_gb: f64,
    pub estimated_total_cells: u64,
    pub target_loaded_cells: u64,
    pub subbox_fraction: f64,
    pub ram_budget_mb: f64,
    pub optimal_chunk_cells: usize,
    pub stride_step: usize,
    pub estimated_chunks: u64,
    pub full_load_ram_mb: f64,
    pub streaming_peak_ram_mb: f64,
    pub ram_savings_pct: f64,
    pub first_frame_speedup_x: f64,
    pub recommended_mode: String,
    pub inspect_ms: f64,
    pub fields: Vec<FieldRamPlan>,
    pub notes: Vec<String>,
}

struct FieldSpec {
    key: &'static str,
    hdf5_dataset: &'static str,
    dtype: &'static str,
    components: usize,
    bytes_per_cell: usize,
    default_on: bool,
}

const STANDARD_HDF5_FIELDS: &[FieldSpec] = &[
    FieldSpec {
        key: "coordinates",
        hdf5_dataset: "PartType0/Coordinates",
        dtype: "float64 -> f32",
        components: 3,
        bytes_per_cell: 12,
        default_on: true,
    },
    FieldSpec {
        key: "density",
        hdf5_dataset: "PartType0/Density",
        dtype: "float32",
        components: 1,
        bytes_per_cell: 4,
        default_on: true,
    },
    FieldSpec {
        key: "temperature",
        hdf5_dataset: "PartType0/InternalEnergy + ElectronAbundance",
        dtype: "float32",
        components: 2,
        bytes_per_cell: 8,
        default_on: true,
    },
    FieldSpec {
        key: "metallicity",
        hdf5_dataset: "PartType0/GFM_Metallicity",
        dtype: "float32",
        components: 1,
        bytes_per_cell: 4,
        default_on: true,
    },
    FieldSpec {
        key: "masses",
        hdf5_dataset: "PartType0/Masses + SmoothingLength",
        dtype: "float32",
        components: 2,
        bytes_per_cell: 8,
        default_on: true,
    },
    FieldSpec {
        key: "velocities",
        hdf5_dataset: "PartType0/Velocities",
        dtype: "float32",
        components: 3,
        bytes_per_cell: 12,
        default_on: true,
    },
    FieldSpec {
        key: "bfield",
        hdf5_dataset: "PartType0/MagneticField",
        dtype: "float32",
        components: 3,
        bytes_per_cell: 12,
        default_on: false,
    },
    FieldSpec {
        key: "sfr",
        hdf5_dataset: "PartType0/StarFormationRate + Dust",
        dtype: "float32",
        components: 2,
        bytes_per_cell: 8,
        default_on: false,
    },
    FieldSpec {
        key: "stars",
        hdf5_dataset: "PartType4/Coordinates + StellarPhotometrics",
        dtype: "float32",
        components: 7,
        bytes_per_cell: 10,
        default_on: false,
    },
];

/// Pure-Rust metadata & chunk-stride estimator for multi-GB HDF5 snapshots.
///
/// Inspects real local HDF5/GADGET/AREPO/GIZMO paths via header-only [`inspect_path_fast`] when
/// present on disk, or models canonical survey-scale snapshots (`tng50-1`, `fire2-m12i`,
/// `simba-100`, or active in-memory snapshot cell count) without ever loading multi-GB arrays.
pub fn inspect_hdf5_streaming_plan(
    req: &StreamingPlanRequest,
    active_snapshot_cells: Option<(String, usize)>,
) -> Hdf5StreamingPlan {
    let t0 = Instant::now();
    let ram_budget_mb = req.ram_budget_mb.unwrap_or(1024.0).clamp(64.0, 65_536.0);
    let subbox_fraction = req.subbox_fraction.unwrap_or(0.15).clamp(0.01, 1.0);

    let mut notes = Vec::new();
    let (dataset_name, source_kind, sim_code, format_str, shard_count, total_bytes, est_cells) =
        if let Some(raw_path) = req.path.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let p = Path::new(raw_path);
            match inspect_path_fast(p) {
                Ok(manifest) => {
                    // ~140 raw disk bytes per gas cell across HDF5 PartType0/1/4 datasets
                    let est_cells = (manifest.total_bytes / 140).max(10_000);
                    let fmt = match manifest.format {
                        FileFormat::Hdf5 => "HDF5",
                        FileFormat::Fits => "FITS",
                        FileFormat::Npz => "NPZ",
                        FileFormat::Npy => "NPY",
                        FileFormat::CgsSnap => "CGS1",
                        FileFormat::AmrYt => "yt",
                        FileFormat::Unknown => "Unknown",
                    };
                    let code = match manifest.sim_code {
                        SimCodeKind::ArepoTng => "AREPO / IllustrisTNG",
                        SimCodeKind::GizmoFire => "GIZMO / FIRE-2",
                        SimCodeKind::Simba => "GIZMO-MFM / SIMBA",
                        SimCodeKind::Swift => "SWIFT",
                        SimCodeKind::Eagle => "GADGET / EAGLE",
                        SimCodeKind::FitsCube => "FITS 3D Cube",
                        _ => "HDF5 Particle Snapshot",
                    };
                    if manifest.recommended_mode == RecommendedLoadMode::StreamingSubbox {
                        notes.push(
                            "Multi-file or >1.5 GiB snapshot detected: hyperslab sub-box streaming strongly recommended."
                                .into(),
                        );
                    }
                    (
                        manifest.display_name,
                        "disk_header_inspect".to_string(),
                        code.to_string(),
                        fmt.to_string(),
                        manifest.shard_count.max(1),
                        manifest.total_bytes,
                        est_cells,
                    )
                }
                Err(_) => {
                    notes.push(format!(
                        "Path '{}' not readable on local filesystem; using analytical HDF5 scale model.",
                        raw_path
                    ));
                    preset_dataset_profile(req.preset.as_deref().unwrap_or("tng50-1"))
                }
            }
        } else if req.preset.as_deref() == Some("active") {
            if let Some((name, cells)) = active_snapshot_cells {
                let c = (cells as u64).max(1_024);
                let disk_bytes = c.saturating_mul(140);
                notes.push("Computed directly from currently loaded in-memory snapshot.".into());
                (
                    name,
                    "active_snapshot".to_string(),
                    "Active Studio Snapshot".to_string(),
                    "SoA / HDF5".to_string(),
                    1,
                    disk_bytes,
                    c,
                )
            } else {
                preset_dataset_profile("tng50-1")
            }
        } else {
            preset_dataset_profile(req.preset.as_deref().unwrap_or("tng50-1"))
        };

    let selected_set: Option<Vec<String>> = req.selected_fields.as_ref().map(|list| {
        list.iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .collect()
    });

    // Full-load baseline includes all standard fields + spatial index overhead (~64 B/cell)
    let full_bytes_per_cell: usize = STANDARD_HDF5_FIELDS
        .iter()
        .map(|f| f.bytes_per_cell)
        .sum::<usize>()
        + 64;

    let active_field_bytes_per_cell: usize = STANDARD_HDF5_FIELDS
        .iter()
        .filter(|f| field_included(f, selected_set.as_deref()))
        .map(|f| f.bytes_per_cell)
        .sum::<usize>()
        .max(12);
    // Compact Morton BVH uses ~32 B/cell vs ~64 B/cell for full KD-tree
    let streamed_bytes_per_cell = active_field_bytes_per_cell + 32;

    let spatial_target_cells = ((est_cells as f64) * subbox_fraction).round().max(1_024.0) as u64;
    let budget_bytes = ram_budget_mb * 1024.0 * 1024.0;
    // Reserve 12% of RAM budget for transient hyperslab chunk buffers
    let max_cells_for_budget =
        ((budget_bytes * 0.88) / (streamed_bytes_per_cell as f64)).floor().max(1_024.0) as u64;

    let mut target_loaded_cells = spatial_target_cells.min(max_cells_for_budget).min(est_cells);
    if let Some(cap) = req.max_cells {
        target_loaded_cells = target_loaded_cells.min((cap as u64).max(1_024));
    }

    let stride_step = if target_loaded_cells < spatial_target_cells && target_loaded_cells > 0 {
        ((spatial_target_cells as f64) / (target_loaded_cells as f64)).ceil() as usize
    } else {
        1
    }
    .max(1);

    // Optimal streaming chunk size: keep transient hyperslab slab around 8-32 MiB
    let target_chunk_bytes = (budget_bytes * 0.06).clamp(4.0 * 1024.0 * 1024.0, 32.0 * 1024.0 * 1024.0);
    let optimal_chunk_cells = ((target_chunk_bytes / (active_field_bytes_per_cell as f64)) as usize)
        .clamp(16_384, 524_288);
    let estimated_chunks = est_cells.div_ceil(optimal_chunk_cells as u64).max(1);

    let full_load_ram_mb = (est_cells as f64) * (full_bytes_per_cell as f64) / (1024.0 * 1024.0);
    let chunk_buffer_mb =
        (optimal_chunk_cells as f64) * (active_field_bytes_per_cell as f64) / (1024.0 * 1024.0);
    let streaming_peak_ram_mb = ((target_loaded_cells as f64) * (streamed_bytes_per_cell as f64)
        / (1024.0 * 1024.0)
        + chunk_buffer_mb)
        .min(full_load_ram_mb);

    let ram_savings_pct = if full_load_ram_mb > 0.0 {
        ((1.0 - streaming_peak_ram_mb / full_load_ram_mb) * 100.0).clamp(0.0, 99.9)
    } else {
        0.0
    };

    let field_ratio = (full_bytes_per_cell as f64) / (streamed_bytes_per_cell as f64);
    let shard_cull_factor = if shard_count > 1 {
        (1.0 / subbox_fraction.sqrt()).clamp(1.0, shard_count as f64)
    } else {
        (1.0 / subbox_fraction.powf(0.45)).clamp(1.0, 6.0)
    };
    let first_frame_speedup_x = (field_ratio * shard_cull_factor * (stride_step as f64).sqrt())
        .clamp(1.0, 48.0);

    let recommended_mode = if full_load_ram_mb > ram_budget_mb || shard_count > 1 {
        "StreamingHyperslabSubbox"
    } else {
        "InCoreMortonBvh"
    };

    if stride_step > 1 {
        notes.push(format!(
            "RAM budget ({ram_budget_mb:.0} MiB) enables {stride_step}x uniform hyperslab stride after spatial culling."
        ));
    }
    if shard_count > 1 {
        notes.push(format!(
            "Parallel chunked scan across {shard_count} shards with Morton .cgs-idx brick pruning skips out-of-frustum slabs."
        ));
    }
    notes.push(format!(
        "Transient chunk slab capped at {chunk_buffer_mb:.1} MiB ({optimal_chunk_cells} cells/chunk) to prevent OOM spikes."
    ));

    let fields: Vec<FieldRamPlan> = STANDARD_HDF5_FIELDS
        .iter()
        .map(|f| {
            let included = field_included(f, selected_set.as_deref());
            let full_mb = (est_cells as f64) * (f.bytes_per_cell as f64) / (1024.0 * 1024.0);
            let streamed_mb = if included {
                (target_loaded_cells as f64) * (f.bytes_per_cell as f64) / (1024.0 * 1024.0)
            } else {
                0.0
            };
            FieldRamPlan {
                field: f.key.to_string(),
                hdf5_dataset: f.hdf5_dataset.to_string(),
                dtype: f.dtype.to_string(),
                components: f.components,
                bytes_per_cell: f.bytes_per_cell,
                included,
                full_ram_mb: round2(full_mb),
                streamed_ram_mb: round2(streamed_mb),
            }
        })
        .collect();

    Hdf5StreamingPlan {
        dataset_name,
        source_kind,
        sim_code,
        format: format_str,
        shard_count,
        total_disk_gb: round3((total_bytes as f64) / (1024.0 * 1024.0 * 1024.0)),
        estimated_total_cells: est_cells,
        target_loaded_cells,
        subbox_fraction: round3(subbox_fraction),
        ram_budget_mb: round2(ram_budget_mb),
        optimal_chunk_cells,
        stride_step,
        estimated_chunks,
        full_load_ram_mb: round2(full_load_ram_mb),
        streaming_peak_ram_mb: round2(streaming_peak_ram_mb),
        ram_savings_pct: round2(ram_savings_pct),
        first_frame_speedup_x: round2(first_frame_speedup_x),
        recommended_mode: recommended_mode.to_string(),
        inspect_ms: round3(t0.elapsed().as_secs_f64() * 1000.0),
        fields,
        notes,
    }
}

fn field_included(spec: &FieldSpec, selected: Option<&[String]>) -> bool {
    if spec.key == "coordinates" {
        return true;
    }
    match selected {
        Some(list) if !list.is_empty() => list.iter().any(|s| s == spec.key),
        _ => spec.default_on,
    }
}

fn preset_dataset_profile(
    preset: &str,
) -> (String, String, String, String, usize, u64, u64) {
    match preset.trim().to_ascii_lowercase().as_str() {
        "fire2" | "fire2-m12i" | "fire-2" | "snapdir_600" => (
            "FIRE-2 Latte m12i (snapdir_600, 8 shards)".to_string(),
            "preset_profile".to_string(),
            "GIZMO-MFM / FIRE-2".to_string(),
            "HDF5 Multi-File".to_string(),
            8,
            8_960_000_000, // ~8.35 GiB
            58_600_000,
        ),
        "simba" | "simba-100" | "simba100" | "m50n512" => (
            "SIMBA-100 Full Box (snap_m50n512_143.hdf5)".to_string(),
            "preset_profile".to_string(),
            "GIZMO-MFM / SIMBA".to_string(),
            "HDF5 Full Box".to_string(),
            1,
            33_285_996_544, // ~31.0 GiB
            134_217_728,    // 512^3 gas resolution elements
        ),
        "tng50-cutout" | "cutout_590218" => (
            "IllustrisTNG50-1 Cutout #590218 (z = 0)".to_string(),
            "preset_profile".to_string(),
            "AREPO / IllustrisTNG".to_string(),
            "HDF5 Cutout".to_string(),
            1,
            245_000_000,
            417_504,
        ),
        _ => (
            "IllustrisTNG50-1 Halo + CGM Snapshot (z = 0, 16 shards)".to_string(),
            "preset_profile".to_string(),
            "AREPO / IllustrisTNG".to_string(),
            "HDF5 Multi-File".to_string(),
            16,
            19_800_000_000, // ~18.4 GiB
            96_000_000,
        ),
    }
}

// ============================================================================
// 3. Rolling Server Telemetry (`EndpointLatencyTracker`)
// ============================================================================

/// High-level API endpoint families tracked in the Profiler Studio waterfall.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum ApiFamily {
    Render,
    Spectrum,
    Profiles,
    Labs,
    Catalog,
    Io,
}

impl ApiFamily {
    pub const ALL: [ApiFamily; 6] = [
        ApiFamily::Render,
        ApiFamily::Spectrum,
        ApiFamily::Profiles,
        ApiFamily::Labs,
        ApiFamily::Catalog,
        ApiFamily::Io,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::Render => "render",
            Self::Spectrum => "spectrum",
            Self::Profiles => "profiles",
            Self::Labs => "labs",
            Self::Catalog => "catalog",
            Self::Io => "io",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Render => "3D Render & Volume",
            Self::Spectrum => "Ray-Cast & Spectra",
            Self::Profiles => "Profiles & Cloudy",
            Self::Labs => "Astrophysics Labs",
            Self::Catalog => "Catalog & Surveys",
            Self::Io => "Snapshot & File I/O",
        }
    }

    /// Classify an HTTP request path into its telemetry API family.
    pub fn classify_path(path: &str) -> Self {
        let p = path.trim();
        if p.starts_with("/api/volume")
            || p.starts_with("/api/local-viz")
            || p.starts_with("/api/projections")
            || p.starts_with("/api/compare")
            || p.starts_with("/api/timeseries")
        {
            Self::Render
        } else if p.starts_with("/api/ray")
            || p.starts_with("/api/spectrum")
            || p.starts_with("/api/voigt")
            || p.starts_with("/api/roi")
            || p.starts_with("/api/hosted/spectrum")
        {
            Self::Spectrum
        } else if p.starts_with("/api/analysis")
            || p.starts_with("/api/cloudy")
            || p.starts_with("/api/kinematics")
            || p.starts_with("/api/ions")
            || p.starts_with("/api/emission-lines")
            || p.starts_with("/api/regions")
            || p.starts_with("/api/selection")
        {
            Self::Profiles
        } else if p.starts_with("/api/catalog")
            || p.starts_with("/api/hosted/catalog")
            || p.starts_with("/api/obs")
            || p.starts_with("/api/tng")
            || p.starts_with("/api/history")
        {
            Self::Catalog
        } else if p.starts_with("/api/simulation")
            || p.starts_with("/api/snapshot")
            || p.starts_with("/api/hdf5")
            || p.starts_with("/api/fs")
            || p.starts_with("/api/hf")
            || p.starts_with("/api/ifu")
            || p.starts_with("/api/trident")
            || p.starts_with("/api/cache")
            || p.starts_with("/api/vo")
            || p.starts_with("/api/samp")
            || p.starts_with("/api/session")
            || p.starts_with("/api/export")
            || p.starts_with("/api/remote")
        {
            Self::Io
        } else {
            Self::Labs
        }
    }
}

#[derive(Debug)]
struct FamilyRing {
    samples: [f64; LATENCY_RING_CAP],
    cursor: usize,
    filled: usize,
}

impl Default for FamilyRing {
    fn default() -> Self {
        Self {
            samples: [0.0; LATENCY_RING_CAP],
            cursor: 0,
            filled: 0,
        }
    }
}

impl FamilyRing {
    fn push(&mut self, ms: f64) {
        if !ms.is_finite() || ms < 0.0 {
            return;
        }
        self.samples[self.cursor] = ms;
        self.cursor = (self.cursor + 1) % LATENCY_RING_CAP;
        if self.filled < LATENCY_RING_CAP {
            self.filled += 1;
        }
    }

    fn recent(&self, limit: usize) -> Vec<f64> {
        let take = self.filled.min(limit);
        let mut out = Vec::with_capacity(take);
        if take == 0 {
            return out;
        }
        let start = (self.cursor + LATENCY_RING_CAP - take) % LATENCY_RING_CAP;
        for k in 0..take {
            out.push(round3(self.samples[(start + k) % LATENCY_RING_CAP]));
        }
        out
    }

    fn stats(&self) -> (f64, f64, f64, f64) {
        if self.filled == 0 {
            return (0.0, 0.0, 0.0, 0.0);
        }
        let mut sorted = Vec::with_capacity(self.filled);
        let mut sum = 0.0;
        let mut max_v = 0.0_f64;
        for &v in self.samples.iter().take(self.filled) {
            sorted.push(v);
            sum += v;
            if v > max_v {
                max_v = v;
            }
        }
        sorted.sort_by(|a, b| a.total_cmp(b));
        let p50 = quantile_sorted(&sorted, 0.50);
        let p95 = quantile_sorted(&sorted, 0.95);
        let mean = sum / (self.filled as f64);
        (round3(p50), round3(p95), round3(max_v), round3(mean))
    }
}

fn quantile_sorted(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let pos = q.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    if lo == hi {
        sorted[lo]
    } else {
        let f = pos - (lo as f64);
        sorted[lo] * (1.0 - f) + sorted[hi] * f
    }
}

/// Snapshot of rolling latency statistics for one API family.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EndpointFamilyLatency {
    pub family: String,
    pub label: String,
    pub count: u64,
    pub window_samples: usize,
    pub p50_ms: f64,
    pub p95_ms: f64,
    pub max_ms: f64,
    pub mean_ms: f64,
    pub recent_ms: Vec<f64>,
}

/// Lightweight per-family rolling latency tracker backed by fixed-size ring buffers.
#[derive(Debug)]
pub struct EndpointLatencyTracker {
    rings: [Mutex<FamilyRing>; 6],
    counts: [AtomicU64; 6],
}

impl Default for EndpointLatencyTracker {
    fn default() -> Self {
        Self::new()
    }
}

impl EndpointLatencyTracker {
    pub fn new() -> Self {
        Self {
            rings: std::array::from_fn(|_| Mutex::new(FamilyRing::default())),
            counts: std::array::from_fn(|_| AtomicU64::new(0)),
        }
    }

    #[inline]
    fn idx(family: ApiFamily) -> usize {
        match family {
            ApiFamily::Render => 0,
            ApiFamily::Spectrum => 1,
            ApiFamily::Profiles => 2,
            ApiFamily::Labs => 3,
            ApiFamily::Catalog => 4,
            ApiFamily::Io => 5,
        }
    }

    /// Record a completed request latency (in ms) for `family`.
    pub fn record(&self, family: ApiFamily, latency_ms: f64) {
        let i = Self::idx(family);
        self.counts[i].fetch_add(1, Ordering::Relaxed);
        if let Ok(mut guard) = self.rings[i].lock() {
            guard.push(latency_ms);
        }
    }

    /// Record a completed HTTP request automatically classified by URI path.
    pub fn record_path(&self, path: &str, latency_ms: f64) {
        self.record(ApiFamily::classify_path(path), latency_ms);
    }

    /// Snapshot rolling p50/p95/max/mean latencies across all 6 API families.
    pub fn snapshot(&self) -> Vec<EndpointFamilyLatency> {
        ApiFamily::ALL
            .iter()
            .map(|&fam| {
                let i = Self::idx(fam);
                let count = self.counts[i].load(Ordering::Relaxed);
                let (window_samples, p50_ms, p95_ms, max_ms, mean_ms, recent_ms) =
                    match self.rings[i].lock() {
                        Ok(guard) => {
                            let (p50, p95, max_v, mean) = guard.stats();
                            (guard.filled, p50, p95, max_v, mean, guard.recent(24))
                        }
                        Err(_) => (0, 0.0, 0.0, 0.0, 0.0, Vec::new()),
                    };
                EndpointFamilyLatency {
                    family: fam.id().to_string(),
                    label: fam.label().to_string(),
                    count,
                    window_samples,
                    p50_ms,
                    p95_ms,
                    max_ms,
                    mean_ms,
                    recent_ms,
                }
            })
            .collect()
    }

    /// Total recorded requests across all API families.
    pub fn total_requests(&self) -> u64 {
        self.counts
            .iter()
            .map(|c| c.load(Ordering::Relaxed))
            .sum()
    }
}

// ============================================================================
// 4. Reproducible Pure-Rust Micro-Benchmark Suite
// ============================================================================

/// Result for a single stage of the reproducible micro-benchmark suite.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkStage {
    pub id: String,
    pub name: String,
    pub category: String,
    pub accelerated_ms: f64,
    pub baseline_ms: f64,
    pub speedup_x: f64,
    pub throughput_value: f64,
    pub throughput_unit: String,
    pub detail: String,
}

/// Complete report returned by [`run_engine_benchmark`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkReport {
    pub n_cells: usize,
    pub rayon_threads: usize,
    pub total_elapsed_ms: f64,
    pub geometric_speedup_x: f64,
    pub bvh_nodes: usize,
    pub bvh_depth: usize,
    pub bvh_memory_kb: f64,
    pub verification_passed: bool,
    pub max_projection_rel_diff: f64,
    pub missed_ray_cells: usize,
    pub stages: Vec<BenchmarkStage>,
}

/// Pure-Rust in-place Cooley-Tukey Radix-2 1D FFT (`n` must be a power of two).
pub fn fft1d_radix2_inplace(re: &mut [f64], im: &mut [f64], inverse: bool) {
    let n = re.len();
    debug_assert_eq!(n, im.len());
    debug_assert!(n.is_power_of_two());
    if n <= 1 {
        return;
    }

    // Bit-reversal permutation
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while j & bit != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            re.swap(i, j);
            im.swap(i, j);
        }
    }

    let sign = if inverse { 1.0 } else { -1.0 };

    // Stage len = 2: twiddle is always (1, 0) — zero trig, zero complex multiplies
    for start in (0..n).step_by(2) {
        let ur = re[start];
        let ui = im[start];
        let vr = re[start + 1];
        let vi = im[start + 1];
        re[start] = ur + vr;
        im[start] = ui + vi;
        re[start + 1] = ur - vr;
        im[start + 1] = ui - vi;
    }

    // Stage len = 4: twiddles are (1, 0) and (0, sign) — zero trig, zero complex multiplies
    if n >= 4 {
        for start in (0..n).step_by(4) {
            let ur0 = re[start];
            let ui0 = im[start];
            let vr0 = re[start + 2];
            let vi0 = im[start + 2];
            re[start] = ur0 + vr0;
            im[start] = ui0 + vi0;
            re[start + 2] = ur0 - vr0;
            im[start + 2] = ui0 - vi0;

            // (re[i1] + i*im[i1]) * (0 + i*sign) = (-sign*im[i1]) + i*(sign*re[i1])
            let ur1 = re[start + 1];
            let ui1 = im[start + 1];
            let tr1 = -sign * im[start + 3];
            let ti1 = sign * re[start + 3];
            re[start + 1] = ur1 + tr1;
            im[start + 1] = ui1 + ti1;
            re[start + 3] = ur1 - tr1;
            im[start + 3] = ui1 - ti1;
        }
    }

    // Stages len >= 8: precompute half twiddle factors once per stage (stack for half <= 256)
    const STACK_TWIDDLES: usize = 256;
    let mut stack_tw = [(0.0_f64, 0.0_f64); STACK_TWIDDLES];
    let mut heap_tw: Vec<(f64, f64)> = Vec::new();
    let mut len = 8usize;
    while len <= n {
        let half = len >> 1;
        let ang_step = sign * 2.0 * PI / (len as f64);
        let twiddles: &[(f64, f64)] = if half <= STACK_TWIDDLES {
            for (k, slot) in stack_tw[..half].iter_mut().enumerate() {
                let (s, c) = (ang_step * (k as f64)).sin_cos();
                *slot = (c, s);
            }
            &stack_tw[..half]
        } else {
            heap_tw.clear();
            heap_tw.reserve(half.saturating_sub(heap_tw.capacity()));
            for k in 0..half {
                let (s, c) = (ang_step * (k as f64)).sin_cos();
                heap_tw.push((c, s));
            }
            &heap_tw[..half]
        };

        for start in (0..n).step_by(len) {
            for (k, &(wr, wi)) in twiddles.iter().enumerate() {
                let i0 = start + k;
                let i1 = i0 + half;
                let r1 = re[i1];
                let m1 = im[i1];
                let tr = r1.mul_add(wr, -m1 * wi);
                let ti = r1.mul_add(wi, m1 * wr);
                let ur = re[i0];
                let ui = im[i0];
                re[i0] = ur + tr;
                im[i0] = ui + ti;
                re[i1] = ur - tr;
                im[i1] = ui - ti;
            }
        }
        len <<= 1;
    }

    if inverse {
        let inv_n = 1.0 / (n as f64);
        for (r, i) in re.iter_mut().zip(im.iter_mut()) {
            *r *= inv_n;
            *i *= inv_n;
        }
    }
}

/// Run the bounded, deterministic 5-stage pure-Rust engine micro-benchmark suite.
///
/// Safely clamps `n_cells` to `[1_024, 100_000]` and executes all 5 stages in sub-second time:
/// 1. Morton Z-Order + Flat BVH Build
/// 2. BVH-Culled Multi-Sightline Ray Query vs. Linear Scan (with 0-missed-cell check)
/// 3. Rayon Tile-Parallel Column Projection vs. Single-Thread Baseline (with `< 1e-5` rel diff check)
/// 4. Vectorized 4-Wide Faddeeva/Voigt Evaluation vs. Scalar Baseline
/// 5. Rayon-Parallel Radix-2 1D FFT Batch vs. Single-Thread Baseline
pub fn run_engine_benchmark(n_cells: usize) -> BenchmarkReport {
    let total_t0 = Instant::now();
    let n = n_cells.clamp(MIN_BENCHMARK_CELLS, MAX_BENCHMARK_CELLS);
    let rayon_threads = rayon::current_num_threads();

    let snap = GasSnapshot::generate_synthetic_cgm(n, 49_001);

    // ------------------------------------------------------------------------
    // Stage 1: Morton Z-Order + Flat BVH Build
    // ------------------------------------------------------------------------
    let t_bvh = Instant::now();
    let index = MortonBvhIndex::build(&snap);
    let bvh_ms = t_bvh.elapsed().as_secs_f64() * 1000.0;
    let bvh_mcells_s = safe_throughput(n as f64, bvh_ms);

    // ------------------------------------------------------------------------
    // Stage 2: BVH-Culled Multi-Sightline Ray Query vs. Linear Scan
    // ------------------------------------------------------------------------
    let n_rays = 64usize;
    let r_span = (index.domain_max[0] - index.domain_min[0]).max(100.0);
    let max_dist = r_span * 1.5;
    let rays: Vec<([f32; 3], [f32; 3])> = (0..n_rays)
        .map(|k| {
            let phi = (k as f32) * 2.399_963_2; // golden angle
            let b_frac = 0.05 + 0.42 * (((k as f32) + 0.5) / (n_rays as f32));
            let b = b_frac * r_span * 0.5;
            let ox = b * phi.cos();
            let oy = b * phi.sin();
            let oz = index.domain_min[2] - 5.0;
            ([ox, oy, oz], [0.0, 0.0, 1.0])
        })
        .collect();

    let t_ray_acc = Instant::now();
    let acc_hits: Vec<Vec<usize>> = rays
        .par_iter()
        .map(|&(orig, dir)| index.accelerated_ray_query(orig, dir, max_dist))
        .collect();
    let ray_acc_ms = t_ray_acc.elapsed().as_secs_f64() * 1000.0;

    let t_ray_base = Instant::now();
    let base_hits: Vec<Vec<usize>> = rays
        .iter()
        .map(|&(orig, dir)| brute_force_ray_query(&snap, orig, dir, max_dist))
        .collect();
    let ray_base_ms = t_ray_base.elapsed().as_secs_f64() * 1000.0;

    let mut missed_ray_cells = 0usize;
    let mut total_hits = 0usize;
    for (acc, base) in acc_hits.iter().zip(base_hits.iter()) {
        total_hits += acc.len();
        let mut a = acc.clone();
        let mut b = base.clone();
        a.sort_unstable();
        b.sort_unstable();
        if a != b {
            for cell in &b {
                if a.binary_search(cell).is_err() {
                    missed_ray_cells += 1;
                }
            }
        }
    }
    let ray_speedup = safe_speedup_x(ray_base_ms, ray_acc_ms);
    let ray_mcells_s = safe_throughput((n_rays * n) as f64, ray_acc_ms);

    // ------------------------------------------------------------------------
    // Stage 3: Rayon Tile-Parallel Column Projection vs. Single-Thread Baseline
    // ------------------------------------------------------------------------
    let grid_n = 128usize;
    let t_proj_acc = Instant::now();
    let acc_proj = index.accelerated_column_projection(&snap, grid_n, grid_n, 2);
    let proj_acc_ms = t_proj_acc.elapsed().as_secs_f64() * 1000.0;

    let t_proj_base = Instant::now();
    let base_proj =
        brute_force_column_projection(&snap, index.domain_min, index.domain_max, grid_n, grid_n, 2);
    let proj_base_ms = t_proj_base.elapsed().as_secs_f64() * 1000.0;

    let mut max_proj_rel_diff = 0.0_f64;
    for (&a, &b) in acc_proj.iter().zip(base_proj.iter()) {
        let denom = b.abs().max(1e-12);
        let rel = (a - b).abs() / denom;
        if rel > max_proj_rel_diff {
            max_proj_rel_diff = rel;
        }
    }
    let proj_speedup = safe_speedup_x(proj_base_ms, proj_acc_ms);
    let proj_mcells_s = safe_throughput(n as f64, proj_acc_ms);

    // ------------------------------------------------------------------------
    // Stage 4: Vectorized 4-Wide Voigt Evaluation vs. Scalar Reference
    // ------------------------------------------------------------------------
    let n_voigt = (n * 2).clamp(16_384, 131_072);
    let xs: Vec<f64> = (0..n_voigt)
        .map(|i| -20.0 + 40.0 * (i as f64) / (n_voigt as f64))
        .collect();
    let a_damp = 0.035_f64;

    let t_voigt_acc = Instant::now();
    let mut voigt_acc_out = vec![0.0_f64; n_voigt];
    let chunk = (n_voigt / rayon_threads.max(1)).clamp(2048, 32768);
    voigt_acc_out
        .par_chunks_mut(chunk)
        .enumerate()
        .for_each(|(ci, out_slice)| {
            let start = ci * chunk;
            let end = start + out_slice.len();
            voigt_profile_slice(&xs[start..end], a_damp, out_slice);
        });
    let voigt_acc_ms = t_voigt_acc.elapsed().as_secs_f64() * 1000.0;

    let t_voigt_base = Instant::now();
    let mut voigt_scalar_sum = 0.0_f64;
    for &x in &xs {
        voigt_scalar_sum += voigt_profile_scalar(x, a_damp);
    }
    let voigt_base_ms = t_voigt_base.elapsed().as_secs_f64() * 1000.0;
    // Prevent dead-code elimination while verifying consistency
    let voigt_acc_sum: f64 = voigt_acc_out.iter().sum();
    let voigt_rel = (voigt_acc_sum - voigt_scalar_sum).abs() / voigt_scalar_sum.abs().max(1e-12);
    let voigt_speedup = safe_speedup_x(voigt_base_ms, voigt_acc_ms);
    let voigt_mpts_s = safe_throughput(n_voigt as f64, voigt_acc_ms);

    // ------------------------------------------------------------------------
    // Stage 5: Radix-2 1D FFT Batch Throughput (Rayon vs. Single-Thread)
    // ------------------------------------------------------------------------
    let fft_len = 2048usize;
    let n_batches = (n / 1024).clamp(16, 96);
    let init_re: Vec<f64> = (0..fft_len)
        .map(|k| (0.05 * k as f64).sin() + 0.3 * (0.21 * k as f64).cos())
        .collect();

    let t_fft_acc = Instant::now();
    let fft_acc_chk: f64 = (0..n_batches)
        .into_par_iter()
        .map(|b| {
            let mut re = init_re.clone();
            let mut im = vec![0.0_f64; fft_len];
            re[0] += (b as f64) * 1e-4;
            fft1d_radix2_inplace(&mut re, &mut im, false);
            fft1d_radix2_inplace(&mut re, &mut im, true);
            re[0]
        })
        .sum();
    let fft_acc_ms = t_fft_acc.elapsed().as_secs_f64() * 1000.0;

    let t_fft_base = Instant::now();
    let mut fft_base_chk = 0.0_f64;
    for b in 0..n_batches {
        let mut re = init_re.clone();
        let mut im = vec![0.0_f64; fft_len];
        re[0] += (b as f64) * 1e-4;
        fft1d_radix2_inplace(&mut re, &mut im, false);
        fft1d_radix2_inplace(&mut re, &mut im, true);
        fft_base_chk += re[0];
    }
    let fft_base_ms = t_fft_base.elapsed().as_secs_f64() * 1000.0;
    let fft_rel = (fft_acc_chk - fft_base_chk).abs() / fft_base_chk.abs().max(1e-12);
    let fft_speedup = safe_speedup_x(fft_base_ms, fft_acc_ms);
    let fft_total_pts = (n_batches * fft_len * 2) as f64; // forward + inverse
    let fft_mpts_s = safe_throughput(fft_total_pts, fft_acc_ms);

    let stages = vec![
        BenchmarkStage {
            id: "morton_bvh_build".into(),
            name: "Morton Z-Order + Flat BVH Build".into(),
            category: "Spatial Index".into(),
            accelerated_ms: round3(bvh_ms),
            baseline_ms: round3(bvh_ms),
            speedup_x: 1.0,
            throughput_value: round3_positive(bvh_mcells_s),
            throughput_unit: "Mcells/s".into(),
            detail: format!(
                "{} nodes, depth {}, leaf {} cells",
                index.nodes.len(),
                index.max_depth,
                index.leaf_size
            ),
        },
        BenchmarkStage {
            id: "bvh_ray_query".into(),
            name: "BVH Multi-Sightline Ray Query".into(),
            category: "Ray-Casting".into(),
            accelerated_ms: round3(ray_acc_ms),
            baseline_ms: round3(ray_base_ms),
            speedup_x: round2_positive(ray_speedup),
            throughput_value: round3_positive(ray_mcells_s),
            throughput_unit: "Mcells/s".into(),
            detail: format!(
                "{n_rays} rays, {total_hits} intersections, {missed_ray_cells} missed cells"
            ),
        },
        BenchmarkStage {
            id: "tile_column_projection".into(),
            name: "Rayon Tile-Parallel Projection".into(),
            category: "2D Projection".into(),
            accelerated_ms: round3(proj_acc_ms),
            baseline_ms: round3(proj_base_ms),
            speedup_x: round2_positive(proj_speedup),
            throughput_value: round3_positive(proj_mcells_s),
            throughput_unit: "Mcells/s".into(),
            detail: format!(
                "{grid_n}x{grid_n} Morton-coherent Rayon, max rel diff {:.2e}",
                max_proj_rel_diff
            ),
        },
        BenchmarkStage {
            id: "vectorized_voigt".into(),
            name: "Vectorized 4-Wide Voigt Profile".into(),
            category: "Spectroscopy".into(),
            accelerated_ms: round3(voigt_acc_ms),
            baseline_ms: round3(voigt_base_ms),
            speedup_x: round2_positive(voigt_speedup),
            throughput_value: round3_positive(voigt_mpts_s),
            throughput_unit: "Mpts/s".into(),
            detail: format!("{n_voigt} Faddeeva/GH8 evals, rel diff {:.2e}", voigt_rel),
        },
        BenchmarkStage {
            id: "radix2_fft_1d".into(),
            name: "Radix-2 1D FFT Round-Trip".into(),
            category: "Spectral / Lensing".into(),
            accelerated_ms: round3(fft_acc_ms),
            baseline_ms: round3(fft_base_ms),
            speedup_x: round2_positive(fft_speedup),
            throughput_value: round3_positive(fft_mpts_s),
            throughput_unit: "Mpts/s".into(),
            detail: format!(
                "{n_batches}x{fft_len}-pt fwd+inv transforms, rel diff {:.2e}",
                fft_rel
            ),
        },
    ];

    let accel_ratios = [ray_speedup, proj_speedup, voigt_speedup, fft_speedup];
    let log_sum: f64 = accel_ratios.iter().map(|&r| r.max(1e-3).ln()).sum();
    let geometric_speedup_x = (log_sum / (accel_ratios.len() as f64)).exp();

    let verification_passed =
        missed_ray_cells == 0 && max_proj_rel_diff < 1e-5 && voigt_rel < 1e-8 && fft_rel < 1e-8;

    BenchmarkReport {
        n_cells: n,
        rayon_threads,
        total_elapsed_ms: round2_positive(total_t0.elapsed().as_secs_f64() * 1000.0),
        geometric_speedup_x: round2_positive(geometric_speedup_x),
        bvh_nodes: index.nodes.len(),
        bvh_depth: index.max_depth,
        bvh_memory_kb: round2((index.memory_bytes() as f64) / 1024.0),
        verification_passed,
        max_projection_rel_diff: max_proj_rel_diff,
        missed_ray_cells,
        stages,
    }
}

/// Minimum stage duration floor [ms] so sub-microsecond timings never yield `0.0`, `NaN`, or `inf`.
const MIN_STAGE_MS: f64 = 1e-6;

#[inline]
fn safe_speedup_x(baseline_ms: f64, accelerated_ms: f64) -> f64 {
    let base = if baseline_ms.is_finite() {
        baseline_ms.max(MIN_STAGE_MS)
    } else {
        MIN_STAGE_MS
    };
    let acc = if accelerated_ms.is_finite() {
        accelerated_ms.max(MIN_STAGE_MS)
    } else {
        MIN_STAGE_MS
    };
    (base / acc).clamp(MIN_STAGE_MS, 1e9)
}

#[inline]
fn safe_throughput(work_units: f64, elapsed_ms: f64) -> f64 {
    let ms = if elapsed_ms.is_finite() {
        elapsed_ms.max(MIN_STAGE_MS)
    } else {
        MIN_STAGE_MS
    };
    let work = if work_units.is_finite() {
        work_units.max(MIN_STAGE_MS)
    } else {
        MIN_STAGE_MS
    };
    (work / (ms * 1_000.0)).clamp(MIN_STAGE_MS, 1e12)
}

#[inline]
fn round2(v: f64) -> f64 {
    (v * 100.0).round() / 100.0
}

#[inline]
fn round3(v: f64) -> f64 {
    (v * 1000.0).round() / 1000.0
}

#[inline]
fn round2_positive(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.01;
    }
    round2(v).max(0.01)
}

#[inline]
fn round3_positive(v: f64) -> f64 {
    if !v.is_finite() {
        return 0.001;
    }
    round3(v).max(0.001)
}

/// Opt-in wall-clock budgets for tests.
///
/// Wall-clock bounds fail on shared or loaded machines (a 2 s bound took 3.37 s on a busy runner), so
/// tests enforce them only when `CGS_PERF_ASSERTS=1`. The rest of each test always runs. Run them on a quiet
/// machine with:
///
/// ```text
/// CGS_PERF_ASSERTS=1 cargo test --release --workspace
/// ```
pub mod budget {
    /// True when `CGS_PERF_ASSERTS=1`.
    pub fn enabled() -> bool {
        std::env::var("CGS_PERF_ASSERTS").is_ok_and(|v| v == "1")
    }

    /// Fail when `elapsed_ms >= budget_ms` and perf asserts are on; otherwise only report the timing.
    #[track_caller]
    pub fn check_ms(what: &str, elapsed_ms: f64, budget_ms: f64) {
        if enabled() {
            assert!(
                elapsed_ms < budget_ms,
                "{what} took {elapsed_ms:.2} ms (budget < {budget_ms:.0} ms)"
            );
        } else if elapsed_ms >= budget_ms {
            eprintln!("[perf] {what} took {elapsed_ms:.2} ms (budget < {budget_ms:.0} ms, not enforced; set CGS_PERF_ASSERTS=1)");
        }
    }

    /// [`check_ms`] for a [`std::time::Duration`].
    #[track_caller]
    pub fn check(what: &str, elapsed: std::time::Duration, budget: std::time::Duration) {
        check_ms(what, elapsed.as_secs_f64() * 1e3, budget.as_secs_f64() * 1e3);
    }
}

// ============================================================================
// Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn morton3d_round_trip_and_spatial_locality() {
        let samples = [
            (0u32, 0u32, 0u32),
            (1, 0, 0),
            (0, 1, 0),
            (0, 0, 1),
            (512, 255, 1023),
            (1023, 1023, 1023),
            (37, 619, 842),
            (1024, 2048, 4095), // masks cleanly to 10 bits
        ];
        for &(ix, iy, iz) in &samples {
            let code = morton3d_encode(ix, iy, iz);
            assert_eq!(code >> 30, 0, "30-bit Morton code must clear top 2 bits");
            let (dx, dy, dz) = morton3d_decode(code);
            assert_eq!((dx, dy, dz), (ix & 0x3ff, iy & 0x3ff, iz & 0x3ff));
        }

        // Spatial locality & axis monotonicity: increasing along any single axis increases code
        for step in 0..1023u32 {
            assert!(morton3d_encode(step, 42, 99) < morton3d_encode(step + 1, 42, 99));
            assert!(morton3d_encode(42, step, 99) < morton3d_encode(42, step + 1, 99));
            assert!(morton3d_encode(42, 99, step) < morton3d_encode(42, 99, step + 1));
        }

        // Octant locality: two points in the same octant [0..511]^3 are closer in Morton space
        // than a point in the far octant [512..1023]^3
        let c_a = morton3d_encode(120, 130, 140);
        let c_b = morton3d_encode(125, 132, 141);
        let c_far = morton3d_encode(900, 910, 920);
        assert!(c_a.abs_diff(c_b) < c_a.abs_diff(c_far));
    }

    #[test]
    fn bvh_ray_query_matches_brute_force_with_zero_missed_cells() {
        let snap = GasSnapshot::generate_synthetic_cgm(4_096, 777);
        let idx = MortonBvhIndex::build(&snap);
        assert_eq!(idx.len(), 4_096);
        assert!(!idx.nodes.is_empty());

        let rays = [
            ([0.0, 0.0, -400.0], [0.0, 0.0, 1.0]),
            ([25.0, -18.0, -400.0], [0.0, 0.0, 1.0]),
            ([-400.0, 15.0, 10.0], [1.0, 0.0, 0.0]),
            ([-250.0, -250.0, -250.0], [1.0, 1.0, 1.0]),
            ([45.0, 35.0, -350.0], [-0.15, -0.1, 0.98]),
        ];

        for &(orig, dir) in &rays {
            let mut acc = idx.accelerated_ray_query(orig, dir, 900.0);
            let mut brute = brute_force_ray_query(&snap, orig, dir, 900.0);
            acc.sort_unstable();
            brute.sort_unstable();
            assert_eq!(
                acc, brute,
                "BVH ray query must return identical hit cells to brute-force scan"
            );
            assert!(!acc.is_empty(), "halo sightline should intersect gas cells");
        }
    }

    #[test]
    fn accelerated_column_projection_matches_brute_force_within_1e5() {
        let snap = GasSnapshot::generate_synthetic_cgm(3_072, 1337);
        let idx = MortonBvhIndex::build(&snap);

        for axis in 0..3 {
            let acc = idx.accelerated_column_projection(&snap, 48, 48, axis);
            let brute = brute_force_column_projection(
                &snap,
                idx.domain_min,
                idx.domain_max,
                48,
                48,
                axis,
            );
            assert_eq!(acc.len(), 48 * 48);
            let mut max_rel = 0.0_f64;
            let mut total_mass_px = 0.0_f64;
            for (&a, &b) in acc.iter().zip(brute.iter()) {
                total_mass_px += b;
                let rel = (a - b).abs() / b.abs().max(1e-12);
                if rel > max_rel {
                    max_rel = rel;
                }
            }
            assert!(total_mass_px > 0.0, "projection along axis {axis} must be non-zero");
            assert!(
                max_rel < 1e-5,
                "axis {axis} max relative error {max_rel:.3e} exceeded 1e-5"
            );
        }
    }

    #[test]
    fn safe_speedup_and_throughput_handle_zero_and_extreme_timings() {
        let edge_pairs = [
            (0.0, 0.0),
            (0.0, 5.0),
            (5.0, 0.0),
            (1e-12, 1e-12),
            (0.01, 500.0), // heavy CI thread contention -> raw ratio 2e-5 < 0.005
            (f64::NAN, 1.0),
            (1.0, f64::NAN),
            (f64::INFINITY, 1.0),
            (1.0, f64::INFINITY),
            (-1.0, 2.0),
        ];
        for (base_ms, acc_ms) in edge_pairs {
            let s = round2_positive(safe_speedup_x(base_ms, acc_ms));
            assert!(
                s.is_finite() && s > 0.0,
                "safe_speedup_x({base_ms}, {acc_ms}) produced non-positive/non-finite {s}"
            );
            let tp = round3_positive(safe_throughput(16_384.0, acc_ms));
            assert!(
                tp.is_finite() && tp > 0.0,
                "safe_throughput(16384, {acc_ms}) produced non-positive/non-finite {tp}"
            );
        }
        assert_eq!(round2_positive(safe_speedup_x(10.0, 2.5)), 4.0);
        assert_eq!(round2_positive(safe_speedup_x(0.0, 0.0)), 1.0);
    }

    #[test]
    fn engine_benchmark_16k_produces_finite_positive_metrics() {
        let report = run_engine_benchmark(16_384);
        assert_eq!(report.n_cells, 16_384);
        assert!(report.rayon_threads >= 1);
        assert!(report.total_elapsed_ms.is_finite() && report.total_elapsed_ms > 0.0);
        assert!(report.geometric_speedup_x.is_finite() && report.geometric_speedup_x > 0.0);
        assert!(report.verification_passed);
        assert_eq!(report.missed_ray_cells, 0);
        assert!(report.max_projection_rel_diff < 1e-5);
        assert_eq!(report.stages.len(), 5);
        for st in &report.stages {
            assert!(st.accelerated_ms.is_finite() && st.accelerated_ms >= 0.0);
            assert!(st.throughput_value.is_finite() && st.throughput_value > 0.0);
            assert!(st.speedup_x.is_finite() && st.speedup_x > 0.0);
        }
    }

    #[test]
    fn streaming_hdf5_plan_and_latency_tracker_work_cleanly() {
        let plan = inspect_hdf5_streaming_plan(
            &StreamingPlanRequest {
                preset: Some("simba-100".into()),
                ram_budget_mb: Some(1024.0),
                subbox_fraction: Some(0.10),
                ..Default::default()
            },
            None,
        );
        assert!(plan.full_load_ram_mb > 10_000.0);
        assert!(plan.streaming_peak_ram_mb < plan.full_load_ram_mb);
        assert!(plan.ram_savings_pct > 80.0);
        assert!(plan.first_frame_speedup_x > 1.5);
        assert!(!plan.fields.is_empty());

        let tracker = EndpointLatencyTracker::new();
        for v in [1.0, 2.0, 3.0, 4.0, 5.0, 20.0] {
            tracker.record_path("/api/ray/cast", v);
        }
        tracker.record_path("/api/volume/voxelize", 12.5);
        let snap = tracker.snapshot();
        assert_eq!(snap.len(), 6);
        let spec = snap.iter().find(|s| s.family == "spectrum").unwrap();
        assert_eq!(spec.count, 6);
        assert!(spec.p50_ms >= 3.0 && spec.p50_ms <= 4.0);
        assert!(spec.p95_ms >= 15.0);
        assert_eq!(tracker.total_requests(), 7);
    }

    #[test]
    fn wave111d_perf_accel_golden_parity() {
        // 1. Morton BVH build + accelerated_column_projection vs brute_force_column_projection
        let snap = GasSnapshot::load_preset("demo-cgm", Some(1024)).expect("demo-cgm");
        let bvh = MortonBvhIndex::build_with_leaf_size(&snap, 16);
        assert_eq!(bvh.len(), snap.len());
        for axis in 0..3 {
            let accel = bvh.accelerated_column_projection(&snap, 32, 32, axis);
            let brute =
                brute_force_column_projection(&snap, bvh.domain_min, bvh.domain_max, 32, 32, axis);
            assert_eq!(accel.len(), brute.len());
            let max_ref = brute.iter().copied().fold(0.0_f64, f64::max).max(1e-30);
            for (a, b) in accel.iter().zip(brute.iter()) {
                assert!(
                    (a - b).abs() <= 1e-11 * max_ref + 1e-15,
                    "axis={axis} accel={a} brute={b}"
                );
            }
        }

        // 2. fft1d_radix2_inplace forward + inverse vs direct O(N^2) DFT across stack & heap sizes
        for n in [2usize, 4, 8, 64, 512, 1024] {
            let orig_re: Vec<f64> = (0..n)
                .map(|k| ((k as f64) * 0.37).sin() + 0.5 * ((k as f64) * 1.13).cos())
                .collect();
            let orig_im: Vec<f64> = (0..n)
                .map(|k| ((k as f64) * 0.71).cos() - 0.25 * ((k as f64) * 0.19).sin())
                .collect();

            let mut re = orig_re.clone();
            let mut im = orig_im.clone();
            fft1d_radix2_inplace(&mut re, &mut im, false);

            // Check against direct DFT for small sizes
            if n <= 64 {
                for k in 0..n {
                    let mut sum_r = 0.0_f64;
                    let mut sum_i = 0.0_f64;
                    for j in 0..n {
                        let ang = -2.0 * PI * ((j * k) as f64) / (n as f64);
                        let (s, c) = ang.sin_cos();
                        sum_r += orig_re[j] * c - orig_im[j] * s;
                        sum_i += orig_re[j] * s + orig_im[j] * c;
                    }
                    assert!(
                        (re[k] - sum_r).abs() < 1e-10 && (im[k] - sum_i).abs() < 1e-10,
                        "DFT mismatch at n={n} k={k}: got=({}, {}) ref=({sum_r}, {sum_i})",
                        re[k],
                        im[k]
                    );
                }
            }

            // Round-trip inverse FFT must recover original signal to < 1e-11
            fft1d_radix2_inplace(&mut re, &mut im, true);
            for k in 0..n {
                assert!(
                    (re[k] - orig_re[k]).abs() < 1e-11 && (im[k] - orig_im[k]).abs() < 1e-11,
                    "IFFT round-trip mismatch at n={n} k={k}"
                );
            }
        }
    }
}
