//! Pure-Rust, Allocation-Free `rayon`-Parallel Native Voronoi Super-Resolution Raytracer.
//!
//! Implements Wave 18 ("Cosmic Nanite") exact mesh-free Voronoi bisector projection and
//! focal-plane Voronoi cross-section rendering:
//!
//! - **Camera-Target-Local FP32 Remapping (`LocalVoronoiIndex`):** Translates active frustum
//!   cell centroids into camera-focus-local coordinates `(pos_i - origin_kpc) as f32` in `f64`
//!   before building `kiddo::ImmutableKdTree<f32, 3>`. Preserves full 24-bit FP32 mantissa
//!   precision around the camera focus even at $10^5\times$ deep zoom inside a 50 Mpc box,
//!   eliminating FP32 ULP bisector stalls.
//! - **Allocation-Free Exact SALSA Appendix A Voronoi Bisector Stepping:** Stack-only inner
//!   loop per pixel evaluating only the requested scalar field (`ColumnDensityNh`,
//!   `MassWeightedTemp`, `MassWeightedMetallicity`), parallelized across scanlines with `rayon`.
//! - **Ultra-Fast Focal-Plane Voronoi Slices (`SliceDensity`, `SliceTemp`):** $O(1)$ nearest
//!   Voronoi cell lookup on the camera focal plane resolving crystal-sharp polyhedron faces.
//! - **Progressive Multi-Pass Strides & Atomic Cancellation:** Supports `stride = 4` (1/4x),
//!   `stride = 2` (1/2x), and `stride = 1` (1x full native resolution), checking `cancel_token`
//!   every 16 pixels for `< 5 ms` abort latency when the camera moves.

use crate::snapshot::GasSnapshot;
use kiddo::{ImmutableKdTree, SquaredEuclidean};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::time::Instant;

const KPC_TO_CM: f64 = 3.085677581491367e21;
const SIGMA_T_CM2: f64 = 6.6524587321e-25;
const K_B_ERG_K: f64 = 1.380649e-16;
const ME_C2_ERG: f64 = 8.1871057769e-7;
const C_CMS: f64 = 2.99792458e10;
const T_CMB_K: f64 = 2.72548;
const COMPTON_Y_PREFACTOR: f64 = (SIGMA_T_CM2 / ME_C2_ERG) * K_B_ERG_K * KPC_TO_CM;
const KSZ_PREFACTOR: f64 = -(SIGMA_T_CM2 / C_CMS) * 1.0e5 * KPC_TO_CM * T_CMB_K * 1.0e6;
const INV_8PI_UG2: f64 = 1.0e-12 / (8.0 * std::f64::consts::PI);
const CANCEL_CHECK_PIXELS: usize = 16;

/// Physical scalar field rendered by the native Voronoi super-resolution engine.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub enum VoronoiField {
    /// Projected hydrogen column density `log10(N_H / cm^-2)`.
    ColumnDensityNh,
    /// Density/mass-weighted projected mean temperature `log10(<T>_M / K)`.
    MassWeightedTemp,
    /// Density/mass-weighted projected mean metallicity `log10(<Z>_M / Zsun)`.
    MassWeightedMetallicity,
    /// Exact Voronoi focal-plane slice of hydrogen number density `log10(n_H / cm^-3)`.
    SliceDensity,
    /// Exact Voronoi focal-plane slice of gas temperature `log10(T / K)`.
    SliceTemp,
    /// Mass-weighted projected magnetic field strength `log10(<|B|>_M / uG)`.
    Bmag,
    /// Mass-weighted projected plasma beta `log10(<P_th / P_B>_M)`.
    PlasmaBeta,
    /// Exact Voronoi LOS-integrated thermal SZ Compton-y `log10(y)`.
    ComptonY,
    /// Exact Voronoi LOS-integrated kinetic SZ temperature shift `Delta T_kSZ` [uK] (signed).
    Ksz,
    /// Projected molecular hydrogen column density `log10(N_H2 / cm^-2)` via BR06 partitioning.
    H2,
    /// Projected star formation rate surface density `log10(Sigma_SFR / (Msun yr^-1 kpc^-2))`.
    Sfr,
}

impl VoronoiField {
    /// Parse a field name string (case-insensitive) into a [`VoronoiField`].
    pub fn from_name(name: &str) -> Option<Self> {
        let lower = name.trim().to_ascii_lowercase();
        match lower.as_str() {
            "nh" | "column_nh" | "column_density_nh" | "coldens" | "density" => {
                Some(Self::ColumnDensityNh)
            }
            "t" | "temp" | "temperature" | "mass_weighted_temp" | "mw_temp" => {
                Some(Self::MassWeightedTemp)
            }
            "z" | "metallicity" | "mass_weighted_metallicity" | "mw_z" => {
                Some(Self::MassWeightedMetallicity)
            }
            "slice_nh" | "slice_density" | "voronoi_slice_nh" => Some(Self::SliceDensity),
            "slice_t" | "slice_temp" | "voronoi_slice_t" => Some(Self::SliceTemp),
            "bmag" | "b" | "bfield" | "b_mag" | "|b|" => Some(Self::Bmag),
            "plasmabeta" | "plasma_beta" | "beta" => Some(Self::PlasmaBeta),
            "comptony" | "compton_y" | "y" | "tsz" => Some(Self::ComptonY),
            "ksz" | "k_sz" | "ne_vlos" => Some(Self::Ksz),
            "h2" | "nh2" | "n_h2" | "molecular_h2" => Some(Self::H2),
            "sfr" | "sfrd" | "sfr_density" | "sigma_sfr" => Some(Self::Sfr),
            _ => None,
        }
    }

    /// Canonical identifier string for wire metadata and HUD display.
    pub fn canonical_name(self) -> &'static str {
        match self {
            Self::ColumnDensityNh => "column_density_nh",
            Self::MassWeightedTemp => "mass_weighted_temp",
            Self::MassWeightedMetallicity => "mass_weighted_metallicity",
            Self::SliceDensity => "slice_density",
            Self::SliceTemp => "slice_temp",
            Self::Bmag => "bmag",
            Self::PlasmaBeta => "plasma_beta",
            Self::ComptonY => "compton_y",
            Self::Ksz => "ksz",
            Self::H2 => "h2",
            Self::Sfr => "sfr",
        }
    }

    /// Physical display units of the returned scalar plane.
    pub fn units(self) -> &'static str {
        match self {
            Self::ColumnDensityNh => "log10(cm^-2)",
            Self::MassWeightedTemp => "log10(K)",
            Self::MassWeightedMetallicity => "log10(Zsun)",
            Self::SliceDensity => "log10(cm^-3)",
            Self::SliceTemp => "log10(K)",
            Self::Bmag => "log10(uG)",
            Self::PlasmaBeta => "log10(Pth/PB)",
            Self::ComptonY => "log10(y)",
            Self::Ksz => "uK",
            Self::H2 => "log10(cm^-2)",
            Self::Sfr => "log10(Msun yr^-1 kpc^-2)",
        }
    }

    /// Returns `true` if this field evaluates a single focal-plane Voronoi slice rather than a LOS projection.
    #[inline]
    pub fn is_slice(self) -> bool {
        matches!(self, Self::SliceDensity | Self::SliceTemp)
    }
}

/// Camera and projection specification for native Voronoi frame rendering.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoronoiCamera {
    /// Camera eye position in world coordinates [kpc].
    pub eye_kpc: [f64; 3],
    /// Camera look-at focus point in world coordinates [kpc].
    pub target_kpc: [f64; 3],
    /// World up hint vector (need not be unit-length or strictly orthogonal to view ray).
    pub up: [f64; 3],
    /// Vertical field-of-view in degrees (used when `ortho == false`).
    pub fov_deg: f64,
    /// When `true`, trace parallel orthographic rays instead of perspective rays.
    pub ortho: bool,
    /// Half-height of the orthographic frustum [kpc] (used when `ortho == true`).
    pub ortho_half_height_kpc: f64,
    /// Full-resolution target frame width in pixels.
    pub width: usize,
    /// Full-resolution target frame height in pixels.
    pub height: usize,
    /// Fractional near slab bound along each ray's AABB chord (`0.0..1.0`).
    pub depth_start_frac: f64,
    /// Fractional far slab bound along each ray's AABB chord (`0.0..1.0`).
    pub depth_end_frac: f64,
    /// Physical field / projection mode to render.
    pub field: VoronoiField,
}

impl VoronoiCamera {
    /// Compute orthonormal camera basis `(forward, right, true_up, cam_dist)` in `f64`.
    #[inline]
    fn basis(&self) -> ([f64; 3], [f64; 3], [f64; 3], f64) {
        let raw_fwd = [
            self.target_kpc[0] - self.eye_kpc[0],
            self.target_kpc[1] - self.eye_kpc[1],
            self.target_kpc[2] - self.eye_kpc[2],
        ];
        let dist = norm3(raw_fwd);
        let forward = if dist.is_finite() && dist > 1e-15 {
            [raw_fwd[0] / dist, raw_fwd[1] / dist, raw_fwd[2] / dist]
        } else {
            [0.0, 0.0, -1.0]
        };

        let mut right = cross3(forward, self.up);
        let r_len = norm3(right);
        if r_len.is_finite() && r_len > 1e-12 {
            right = [right[0] / r_len, right[1] / r_len, right[2] / r_len];
        } else {
            let fallback_up = if forward[1].abs() < 0.9 {
                [0.0, 1.0, 0.0]
            } else {
                [1.0, 0.0, 0.0]
            };
            let r2 = cross3(forward, fallback_up);
            let r2_len = norm3(r2);
            right = if r2_len.is_finite() && r2_len > 1e-15 {
                [r2[0] / r2_len, r2[1] / r2_len, r2[2] / r2_len]
            } else {
                [1.0, 0.0, 0.0]
            };
        }

        let true_up_raw = cross3(right, forward);
        let u_len = norm3(true_up_raw);
        let true_up = if u_len.is_finite() && u_len > 1e-15 {
            [
                true_up_raw[0] / u_len,
                true_up_raw[1] / u_len,
                true_up_raw[2] / u_len,
            ]
        } else {
            [0.0, 1.0, 0.0]
        };

        (forward, right, true_up, if dist.is_finite() { dist } else { 0.0 })
    }
}

/// Camera-target-local FP32 Voronoi spatial index (`zoom_remap` precision guard).
///
/// Cell coordinates are subtracted from `origin_kpc` in `f64` before narrowing to `f32`
/// and building an immutable flat-array `kiddo::ImmutableKdTree<f32, 3>`. This gives full
/// 24-bit mantissa precision around the camera target at arbitrary zoom factors ($10^5\times+$)
/// inside 50+ Mpc cosmological boxes.
pub struct LocalVoronoiIndex {
    tree: Option<ImmutableKdTree<f32, 3>>,
    /// Camera-target-local `f32` cell centroid positions `(pos_world - origin_kpc) as f32`.
    local_positions: Vec<[f32; 3]>,
    /// Smoothing length / Voronoi radius proxy [kpc] for each local cell.
    local_hsml: Vec<f32>,
    /// Original cell index into the parent [`GasSnapshot`], or `None` for identity (`0..num_cells`).
    cell_ids: Option<Vec<u32>>,
    /// World-space `f64` origin [kpc] subtracted from all coordinates (typically `cam.target_kpc`).
    pub origin_kpc: [f64; 3],
    /// Minimum corner of the active ray-clipping domain in local coordinates [kpc].
    pub aabb_min_local: [f64; 3],
    /// Maximum corner of the active ray-clipping domain in local coordinates [kpc].
    pub aabb_max_local: [f64; 3],
    /// Maximum smoothing length [kpc] among indexed cells.
    pub max_hsml_kpc: f32,
    /// Number of cells indexed in this local frame.
    pub num_cells: usize,
    /// Wall-clock time [ms] to translate and build the local KD-tree.
    pub build_ms: f64,
}

impl LocalVoronoiIndex {
    /// Compute active cell selection half-bound `h + ghost` with overflow saturation.
    #[inline]
    fn compute_select_bound(h: f64, region_max_hsml: f64) -> f64 {
        let ghost_hsml = region_max_hsml * 2.5;
        let ghost_ext = h * 0.35;
        let ghost = if ghost_hsml.is_finite() {
            ghost_hsml.max(ghost_ext)
        } else if ghost_hsml.is_infinite() && ghost_hsml.is_sign_positive() {
            f64::MAX
        } else {
            ghost_ext
        };
        if (h + ghost).is_finite() {
            h + ghost
        } else {
            f64::MAX
        }
    }

    /// Build a camera-target-local Voronoi index from a [`GasSnapshot`].
    ///
    /// - If `half_extent_kpc` is `Some(h)`, selects active cells inside
    ///   `target_kpc ± (h + ghost_margin)` and sets the active ray-clipping AABB to `[-h, +h]^3`.
    /// - If `half_extent_kpc` is `None`, indexes all cells in the snapshot and uses the
    ///   snapshot box bounds (expanded to include all cell centroids if needed).
    pub fn build(snapshot: &GasSnapshot, target_kpc: [f64; 3], half_extent_kpc: Option<f64>) -> Self {
        Self::build_cancellable(snapshot, target_kpc, half_extent_kpc, None, 0)
            .expect("uncancellable LocalVoronoiIndex::build cannot be cancelled")
    }

    /// Build a camera-target-local Voronoi index from a [`GasSnapshot`], aborting early and
    /// returning `None` if `cancel_token` advances past `seq`.
    pub fn build_cancellable(
        snapshot: &GasSnapshot,
        target_kpc: [f64; 3],
        half_extent_kpc: Option<f64>,
        cancel_token: Option<&AtomicU64>,
        seq: u64,
    ) -> Option<Self> {
        let t0 = Instant::now();
        if is_cancelled(cancel_token, seq) {
            return None;
        }
        let n = snapshot_cell_count(snapshot);
        if n == 0 || !target_kpc.iter().all(|v| v.is_finite()) || u32::try_from(n - 1).is_err() {
            return Some(Self::empty(target_kpc, t0));
        }

        let period = snapshot.periodic_box_kpc();
        let mut local_positions = Vec::new();
        let mut local_hsml = Vec::new();
        let mut cell_ids = Vec::new();
        let mut max_hsml = 0.0_f32;

        if let Some(half_ext) = half_extent_kpc {
            if !half_ext.is_finite() {
                return Some(Self::empty(target_kpc, t0));
            }
            let h = half_ext.max(1e-9);
            // Pass 1: Determine maximum hsml inside or near the region to keep an accurate Voronoi ghost halo.
            let aborted = AtomicBool::new(false);
            let region_max_hsml = if n >= 16_384 {
                const CHUNK: usize = 16_384;
                let n_chunks = n.div_ceil(CHUNK);
                (0..n_chunks)
                    .into_par_iter()
                    .map(|c_idx| {
                        if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                            aborted.store(true, Ordering::Relaxed);
                            return 0.0_f64;
                        }
                        let start = c_idx * CHUNK;
                        let end = (start + CHUNK).min(n);
                        let mut acc = 0.0_f64;
                        for i in start..end {
                            let [lx, ly, lz] = periodic_disp(
                                [
                                    snapshot.x_kpc[i] as f64,
                                    snapshot.y_kpc[i] as f64,
                                    snapshot.z_kpc[i] as f64,
                                ],
                                target_kpc,
                                period,
                            );
                            if !coords_finite_f32(lx, ly, lz) {
                                continue;
                            }
                            if lx.abs() <= h && ly.abs() <= h && lz.abs() <= h {
                                let hi = sanitize_hsml(snapshot.hsml_kpc[i]) as f64;
                                if hi > acc {
                                    acc = hi;
                                }
                            }
                        }
                        acc
                    })
                    .reduce(|| 0.0_f64, f64::max)
            } else {
                let mut acc = 0.0_f64;
                for i in 0..n {
                    let [lx, ly, lz] = periodic_disp(
                        [
                            snapshot.x_kpc[i] as f64,
                            snapshot.y_kpc[i] as f64,
                            snapshot.z_kpc[i] as f64,
                        ],
                        target_kpc,
                        period,
                    );
                    if !coords_finite_f32(lx, ly, lz) {
                        continue;
                    }
                    if lx.abs() <= h && ly.abs() <= h && lz.abs() <= h {
                        let hi = sanitize_hsml(snapshot.hsml_kpc[i]) as f64;
                        if hi > acc {
                            acc = hi;
                        }
                    }
                }
                acc
            };
            if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                return None;
            }
            let select_bound = Self::compute_select_bound(h, region_max_hsml);

            // Pass 2: Select all cells inside target_kpc ± select_bound in deterministic ascending cell order
            // without a 2x-RAM intermediate `selected` buffer.
            if n >= 16_384 {
                const CHUNK: usize = 16_384;
                let n_chunks = n.div_ceil(CHUNK);
                let chunk_counts: Vec<usize> = (0..n_chunks)
                    .into_par_iter()
                    .map(|c_idx| {
                        if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                            aborted.store(true, Ordering::Relaxed);
                            return 0usize;
                        }
                        let start = c_idx * CHUNK;
                        let end = (start + CHUNK).min(n);
                        let mut cnt = 0usize;
                        for i in start..end {
                            let [lx, ly, lz] = periodic_disp(
                                [
                                    snapshot.x_kpc[i] as f64,
                                    snapshot.y_kpc[i] as f64,
                                    snapshot.z_kpc[i] as f64,
                                ],
                                target_kpc,
                                period,
                            );
                            if coords_finite_f32(lx, ly, lz)
                                && lx.abs() <= select_bound
                                && ly.abs() <= select_bound
                                && lz.abs() <= select_bound
                            {
                                cnt += 1;
                            }
                        }
                        cnt
                    })
                    .collect();
                if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                    return None;
                }
                let mut offsets = Vec::with_capacity(n_chunks + 1);
                let mut total_sel = 0usize;
                offsets.push(0usize);
                for &cnt in &chunk_counts {
                    total_sel += cnt;
                    offsets.push(total_sel);
                }
                if total_sel > 0 {
                    local_positions = vec![[0.0_f32; 3]; total_sel];
                    local_hsml = vec![0.0_f32; total_sel];
                    cell_ids = vec![0u32; total_sel];
                    let pos_ptr = local_positions.as_mut_ptr() as usize;
                    let hsml_ptr = local_hsml.as_mut_ptr() as usize;
                    let ids_ptr = cell_ids.as_mut_ptr() as usize;
                    max_hsml = (0..n_chunks)
                        .into_par_iter()
                        .map(|c_idx| {
                            if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                                aborted.store(true, Ordering::Relaxed);
                                return 0.0_f32;
                            }
                            let out_start = offsets[c_idx];
                            let out_len = chunk_counts[c_idx];
                            if out_len == 0 {
                                return 0.0_f32;
                            }
                            let start = c_idx * CHUNK;
                            let end = (start + CHUNK).min(n);
                            // SAFETY: Each chunk writes exclusively to its disjoint slice
                            // `[out_start..out_start + out_len]` precomputed via prefix sum.
                            let pos_slice = unsafe {
                                std::slice::from_raw_parts_mut(
                                    (pos_ptr as *mut [f32; 3]).add(out_start),
                                    out_len,
                                )
                            };
                            let hsml_slice = unsafe {
                                std::slice::from_raw_parts_mut(
                                    (hsml_ptr as *mut f32).add(out_start),
                                    out_len,
                                )
                            };
                            let id_slice = unsafe {
                                std::slice::from_raw_parts_mut(
                                    (ids_ptr as *mut u32).add(out_start),
                                    out_len,
                                )
                            };
                            let mut cur = 0usize;
                            let mut chunk_mh = 0.0_f32;
                            for i in start..end {
                                let [lx, ly, lz] = periodic_disp(
                                    [
                                        snapshot.x_kpc[i] as f64,
                                        snapshot.y_kpc[i] as f64,
                                        snapshot.z_kpc[i] as f64,
                                    ],
                                    target_kpc,
                                    period,
                                );
                                if coords_finite_f32(lx, ly, lz)
                                    && lx.abs() <= select_bound
                                    && ly.abs() <= select_bound
                                    && lz.abs() <= select_bound
                                {
                                    let hs = sanitize_hsml(snapshot.hsml_kpc[i]);
                                    if hs > chunk_mh {
                                        chunk_mh = hs;
                                    }
                                    pos_slice[cur] = [lx as f32, ly as f32, lz as f32];
                                    hsml_slice[cur] = hs;
                                    id_slice[cur] = i as u32;
                                    cur += 1;
                                }
                            }
                            chunk_mh
                        })
                        .reduce(|| 0.0_f32, f32::max);
                    if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                        return None;
                    }
                }
            } else {
                for i in 0..n {
                    let [lx, ly, lz] = periodic_disp(
                        [
                            snapshot.x_kpc[i] as f64,
                            snapshot.y_kpc[i] as f64,
                            snapshot.z_kpc[i] as f64,
                        ],
                        target_kpc,
                        period,
                    );
                    if coords_finite_f32(lx, ly, lz)
                        && lx.abs() <= select_bound
                        && ly.abs() <= select_bound
                        && lz.abs() <= select_bound
                    {
                        let hs = sanitize_hsml(snapshot.hsml_kpc[i]);
                        if hs > max_hsml {
                            max_hsml = hs;
                        }
                        local_positions.push([lx as f32, ly as f32, lz as f32]);
                        local_hsml.push(hs);
                        cell_ids.push(i as u32);
                    }
                }
            }

            // If the periodic zoom+ghost box spans more than half the periodic box, also include
            // periodic mirror images (±L) that fall inside [-select_bound, select_bound]^3.
            if let Some(l) = period {
                if select_bound > 0.5 * l - 1e-6 && !local_positions.is_empty() {
                    let n_primary = local_positions.len();
                    for k in 0..n_primary {
                        if (k & 4095) == 0 && is_cancelled(cancel_token, seq) {
                            return None;
                        }
                        let p = local_positions[k];
                        let hs = local_hsml[k];
                        let cid = cell_ids[k];
                        let mut sx_opts = [0.0_f64; 3];
                        let mut nx = 1usize;
                        if (p[0] as f64) + l <= select_bound {
                            sx_opts[nx] = l;
                            nx += 1;
                        }
                        if (p[0] as f64) - l >= -select_bound {
                            sx_opts[nx] = -l;
                            nx += 1;
                        }
                        let mut sy_opts = [0.0_f64; 3];
                        let mut ny = 1usize;
                        if (p[1] as f64) + l <= select_bound {
                            sy_opts[ny] = l;
                            ny += 1;
                        }
                        if (p[1] as f64) - l >= -select_bound {
                            sy_opts[ny] = -l;
                            ny += 1;
                        }
                        let mut sz_opts = [0.0_f64; 3];
                        let mut nz = 1usize;
                        if (p[2] as f64) + l <= select_bound {
                            sz_opts[nz] = l;
                            nz += 1;
                        }
                        if (p[2] as f64) - l >= -select_bound {
                            sz_opts[nz] = -l;
                            nz += 1;
                        }
                        for &sx in &sx_opts[..nx] {
                            for &sy in &sy_opts[..ny] {
                                for &sz in &sz_opts[..nz] {
                                    if sx == 0.0 && sy == 0.0 && sz == 0.0 {
                                        continue;
                                    }
                                    let gx = (p[0] as f64 + sx) as f32;
                                    let gy = (p[1] as f64 + sy) as f32;
                                    let gz = (p[2] as f64 + sz) as f32;
                                    if gx.is_finite() && gy.is_finite() && gz.is_finite() {
                                        local_positions.push([gx, gy, gz]);
                                        local_hsml.push(hs);
                                        cell_ids.push(cid);
                                    }
                                }
                            }
                        }
                    }
                }
            }

            // If no cells fell inside the tight zoom box (e.g., sparse outer halo), include the
            // nearest finite cell so the domain still has a valid Voronoi partition.
            if local_positions.is_empty() {
                let best = if n >= 16_384 {
                    (0..n)
                        .into_par_iter()
                        .fold(
                            || (f64::INFINITY, usize::MAX),
                            |(mut best_d2, mut best_idx), i| {
                                let [lx, ly, lz] = periodic_disp(
                                    [
                                        snapshot.x_kpc[i] as f64,
                                        snapshot.y_kpc[i] as f64,
                                        snapshot.z_kpc[i] as f64,
                                    ],
                                    target_kpc,
                                    period,
                                );
                                if !coords_finite_f32(lx, ly, lz) {
                                    return (best_d2, best_idx);
                                }
                                let d2 = lx * lx + ly * ly + lz * lz;
                                if d2 < best_d2 || (d2 == best_d2 && i < best_idx) {
                                    best_d2 = d2;
                                    best_idx = i;
                                }
                                (best_d2, best_idx)
                            },
                        )
                        .reduce(
                            || (f64::INFINITY, usize::MAX),
                            |a, b| {
                                if a.0 < b.0 || (a.0 == b.0 && a.1 <= b.1) {
                                    a
                                } else {
                                    b
                                }
                            },
                        )
                } else {
                    let mut best_i = usize::MAX;
                    let mut best_d2 = f64::INFINITY;
                    for i in 0..n {
                        let [lx, ly, lz] = periodic_disp(
                            [
                                snapshot.x_kpc[i] as f64,
                                snapshot.y_kpc[i] as f64,
                                snapshot.z_kpc[i] as f64,
                            ],
                            target_kpc,
                            period,
                        );
                        if !coords_finite_f32(lx, ly, lz) {
                            continue;
                        }
                        let d2 = lx * lx + ly * ly + lz * lz;
                        if d2 < best_d2 {
                            best_d2 = d2;
                            best_i = i;
                        }
                    }
                    (best_d2, best_i)
                };
                if best.1 == usize::MAX || !best.0.is_finite() {
                    return Some(Self::empty(target_kpc, t0));
                }
                let best_i = best.1;
                let [lx, ly, lz] = periodic_disp(
                    [
                        snapshot.x_kpc[best_i] as f64,
                        snapshot.y_kpc[best_i] as f64,
                        snapshot.z_kpc[best_i] as f64,
                    ],
                    target_kpc,
                    period,
                );
                max_hsml = sanitize_hsml(snapshot.hsml_kpc[best_i]);
                local_positions.push([lx as f32, ly as f32, lz as f32]);
                local_hsml.push(max_hsml);
                cell_ids.push(best_i as u32);
            }

            if is_cancelled(cancel_token, seq) {
                return None;
            }
            let Ok(built_tree) = ImmutableKdTree::new_from_slice(&local_positions) else {
                return Some(Self::empty(target_kpc, t0));
            };
            let tree = Some(built_tree);
            if is_cancelled(cancel_token, seq) {
                return None;
            }
            let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let num_cells = local_positions.len();
            return Some(Self {
                tree,
                local_positions,
                local_hsml,
                cell_ids: Some(cell_ids),
                origin_kpc: target_kpc,
                aabb_min_local: [-h, -h, -h],
                aabb_max_local: [h, h, h],
                max_hsml_kpc: max_hsml,
                num_cells,
                build_ms,
            });
        }

        // Full-snapshot path: single fused pass for local_positions + AABB + max_hsml,
        // keeping `cell_ids: None` (identity mapping, saving 40 MB for 10M cells) whenever
        // all cells are finite and no periodic ghost seeds are needed.
        let aborted = AtomicBool::new(false);
        local_positions = vec![[0.0_f32; 3]; n];
        let (dmin, dmax, mh, any_nonfinite) = if n >= 16_384 {
            const CHUNK: usize = 16_384;
            local_positions
                .par_chunks_mut(CHUNK)
                .enumerate()
                .map(|(chunk_idx, out_chunk)| {
                    if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                        aborted.store(true, Ordering::Relaxed);
                        return ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0.0_f32, false);
                    }
                    let base = chunk_idx * CHUNK;
                    let mut dmin = [f64::INFINITY; 3];
                    let mut dmax = [f64::NEG_INFINITY; 3];
                    let mut mh = 0.0_f32;
                    let mut nonfinite = false;
                    for (j, dst) in out_chunk.iter_mut().enumerate() {
                        let i = base + j;
                        let lx = snapshot.x_kpc[i] as f64 - target_kpc[0];
                        let ly = snapshot.y_kpc[i] as f64 - target_kpc[1];
                        let lz = snapshot.z_kpc[i] as f64 - target_kpc[2];
                        if !coords_finite_f32(lx, ly, lz) {
                            nonfinite = true;
                            *dst = [f32::NAN; 3];
                            continue;
                        }
                        *dst = [lx as f32, ly as f32, lz as f32];
                        if lx < dmin[0] {
                            dmin[0] = lx;
                        }
                        if ly < dmin[1] {
                            dmin[1] = ly;
                        }
                        if lz < dmin[2] {
                            dmin[2] = lz;
                        }
                        if lx > dmax[0] {
                            dmax[0] = lx;
                        }
                        if ly > dmax[1] {
                            dmax[1] = ly;
                        }
                        if lz > dmax[2] {
                            dmax[2] = lz;
                        }
                        let hs = sanitize_hsml(snapshot.hsml_kpc[i]);
                        if hs > mh {
                            mh = hs;
                        }
                    }
                    (dmin, dmax, mh, nonfinite)
                })
                .reduce(
                    || ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0.0_f32, false),
                    |a, b| {
                        (
                            [a.0[0].min(b.0[0]), a.0[1].min(b.0[1]), a.0[2].min(b.0[2])],
                            [a.1[0].max(b.1[0]), a.1[1].max(b.1[1]), a.1[2].max(b.1[2])],
                            a.2.max(b.2),
                            a.3 || b.3,
                        )
                    },
                )
        } else {
            let mut dmin = [f64::INFINITY; 3];
            let mut dmax = [f64::NEG_INFINITY; 3];
            let mut mh = 0.0_f32;
            let mut nonfinite = false;
            for (i, dst) in local_positions.iter_mut().enumerate() {
                let lx = snapshot.x_kpc[i] as f64 - target_kpc[0];
                let ly = snapshot.y_kpc[i] as f64 - target_kpc[1];
                let lz = snapshot.z_kpc[i] as f64 - target_kpc[2];
                if !coords_finite_f32(lx, ly, lz) {
                    nonfinite = true;
                    *dst = [f32::NAN; 3];
                    continue;
                }
                *dst = [lx as f32, ly as f32, lz as f32];
                if lx < dmin[0] {
                    dmin[0] = lx;
                }
                if ly < dmin[1] {
                    dmin[1] = ly;
                }
                if lz < dmin[2] {
                    dmin[2] = lz;
                }
                if lx > dmax[0] {
                    dmax[0] = lx;
                }
                if ly > dmax[1] {
                    dmax[1] = ly;
                }
                if lz > dmax[2] {
                    dmax[2] = lz;
                }
                let hs = sanitize_hsml(snapshot.hsml_kpc[i]);
                if hs > mh {
                    mh = hs;
                }
            }
            (dmin, dmax, mh, nonfinite)
        };
        if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
            return None;
        }
        let data_min = dmin;
        let data_max = dmax;
        max_hsml = mh;

        let mut cell_ids_opt: Option<Vec<u32>> = None;
        if any_nonfinite {
            let mut kept_pos = Vec::with_capacity(n);
            let mut kept_hsml = Vec::with_capacity(n);
            let mut kept_ids = Vec::with_capacity(n);
            for (i, &p) in local_positions.iter().enumerate() {
                if p[0].is_finite() && p[1].is_finite() && p[2].is_finite() {
                    kept_pos.push(p);
                    kept_hsml.push(sanitize_hsml(snapshot.hsml_kpc[i]));
                    kept_ids.push(i as u32);
                }
            }
            local_positions = kept_pos;
            local_hsml = kept_hsml;
            cell_ids_opt = Some(kept_ids);
        } else {
            local_hsml = snapshot.hsml_kpc[..n]
                .iter()
                .map(|&h| sanitize_hsml(h))
                .collect();
        }

        if local_positions.is_empty()
            || !data_min.iter().all(|v| v.is_finite())
            || !data_max.iter().all(|v| v.is_finite())
        {
            return Some(Self::empty(target_kpc, t0));
        }

        let (aabb_min_local, aabb_max_local) = if let Some(l) = period {
            let data_min_world = [
                data_min[0] + target_kpc[0],
                data_min[1] + target_kpc[1],
                data_min[2] + target_kpc[2],
            ];
            let data_max_world = [
                data_max[0] + target_kpc[0],
                data_max[1] + target_kpc[1],
                data_max[2] + target_kpc[2],
            ];
            let box_origin = periodic_domain_origin(snapshot, data_min_world, data_max_world, l);
            let bmin = [
                box_origin[0] - target_kpc[0],
                box_origin[1] - target_kpc[1],
                box_origin[2] - target_kpc[2],
            ];
            let bmax = [bmin[0] + l, bmin[1] + l, bmin[2] + l];

            // Generate 26-neighbor periodic boundary-band ghost seeds so Voronoi cells near
            // periodic box faces wrap seamlessly instead of extending unphysically to the AABB.
            let n_primary = local_positions.len();
            let mean_sep = l / (n_primary as f64).max(1.0).cbrt();
            let ghost_band = (max_hsml as f64 * 2.5).max(2.0 * mean_sep).min(0.5 * l);
            let mut ghost_pos: Vec<[f32; 3]> = Vec::new();
            let mut ghost_hsml: Vec<f32> = Vec::new();
            let mut ghost_ids: Vec<u32> = Vec::new();
            for k in 0..n_primary {
                if (k & 4095) == 0 && is_cancelled(cancel_token, seq) {
                    return None;
                }
                let p = local_positions[k];
                let px = p[0] as f64;
                let py = p[1] as f64;
                let pz = p[2] as f64;
                let mut sx_opts = [0.0_f64; 3];
                let mut nx = 1usize;
                if px - bmin[0] <= ghost_band {
                    sx_opts[nx] = l;
                    nx += 1;
                }
                if bmax[0] - px <= ghost_band {
                    sx_opts[nx] = -l;
                    nx += 1;
                }
                let mut sy_opts = [0.0_f64; 3];
                let mut ny = 1usize;
                if py - bmin[1] <= ghost_band {
                    sy_opts[ny] = l;
                    ny += 1;
                }
                if bmax[1] - py <= ghost_band {
                    sy_opts[ny] = -l;
                    ny += 1;
                }
                let mut sz_opts = [0.0_f64; 3];
                let mut nz = 1usize;
                if pz - bmin[2] <= ghost_band {
                    sz_opts[nz] = l;
                    nz += 1;
                }
                if bmax[2] - pz <= ghost_band {
                    sz_opts[nz] = -l;
                    nz += 1;
                }
                if nx == 1 && ny == 1 && nz == 1 {
                    continue;
                }
                let hs = local_hsml[k];
                let cid = match &cell_ids_opt {
                    Some(ids) => ids[k],
                    None => k as u32,
                };
                for &sx in &sx_opts[..nx] {
                    for &sy in &sy_opts[..ny] {
                        for &sz in &sz_opts[..nz] {
                            if sx == 0.0 && sy == 0.0 && sz == 0.0 {
                                continue;
                            }
                            let gx = (px + sx) as f32;
                            let gy = (py + sy) as f32;
                            let gz = (pz + sz) as f32;
                            if gx.is_finite() && gy.is_finite() && gz.is_finite() {
                                ghost_pos.push([gx, gy, gz]);
                                ghost_hsml.push(hs);
                                ghost_ids.push(cid);
                            }
                        }
                    }
                }
            }
            if !ghost_pos.is_empty() {
                let mut ids = cell_ids_opt
                    .unwrap_or_else(|| (0..n_primary as u32).collect());
                local_positions.extend(ghost_pos);
                local_hsml.extend(ghost_hsml);
                ids.extend(ghost_ids);
                cell_ids_opt = Some(ids);
            }
            (bmin, bmax)
        } else {
            compute_full_snapshot_aabb(snapshot, target_kpc, data_min, data_max)
        };

        if is_cancelled(cancel_token, seq) {
            return None;
        }
        let Ok(built_tree) = ImmutableKdTree::new_from_slice(&local_positions) else {
            return Some(Self::empty(target_kpc, t0));
        };
        let tree = Some(built_tree);
        if is_cancelled(cancel_token, seq) {
            return None;
        }
        let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let num_cells = local_positions.len();
        Some(Self {
            tree,
            local_positions,
            local_hsml,
            cell_ids: cell_ids_opt,
            origin_kpc: target_kpc,
            aabb_min_local,
            aabb_max_local,
            max_hsml_kpc: max_hsml,
            num_cells,
            build_ms,
        })
    }

    /// Build a camera-target-local Voronoi index directly from high-precision `f64` world
    /// coordinates (e.g., native AREPO/TNG50/FIRE-2 double-precision `Coordinates`).
    ///
    /// Subtracting `target_kpc` in `f64` *before* casting to `f32` preserves full 24-bit
    /// local precision even for sub-parsec structures at `(25_000, 25_000, 25_000) kpc`
    /// where global `f32` ULP would otherwise exceed 2 pc.
    pub fn build_from_f64_coords(
        coords_kpc: &[[f64; 3]],
        hsml_kpc: &[f32],
        target_kpc: [f64; 3],
        half_extent_kpc: Option<f64>,
    ) -> Self {
        let t0 = Instant::now();
        let n = coords_kpc.len().min(hsml_kpc.len());
        if n == 0 || !target_kpc.iter().all(|v| v.is_finite()) || u32::try_from(n - 1).is_err() {
            return Self::empty(target_kpc, t0);
        }

        if let Some(half_ext) = half_extent_kpc {
            if !half_ext.is_finite() {
                return Self::empty(target_kpc, t0);
            }
            let h = half_ext.max(1e-9);
            let region_max_hsml = if n >= 16_384 {
                (0..n)
                    .into_par_iter()
                    .fold(
                        || 0.0_f64,
                        |mut acc, i| {
                            let lx = coords_kpc[i][0] - target_kpc[0];
                            let ly = coords_kpc[i][1] - target_kpc[1];
                            let lz = coords_kpc[i][2] - target_kpc[2];
                            if coords_finite_f32(lx, ly, lz)
                                && lx.abs() <= h
                                && ly.abs() <= h
                                && lz.abs() <= h
                            {
                                let hi = sanitize_hsml(hsml_kpc[i]) as f64;
                                if hi > acc {
                                    acc = hi;
                                }
                            }
                            acc
                        },
                    )
                    .reduce(|| 0.0_f64, f64::max)
            } else {
                let mut acc = 0.0_f64;
                for i in 0..n {
                    let lx = coords_kpc[i][0] - target_kpc[0];
                    let ly = coords_kpc[i][1] - target_kpc[1];
                    let lz = coords_kpc[i][2] - target_kpc[2];
                    if coords_finite_f32(lx, ly, lz)
                        && lx.abs() <= h
                        && ly.abs() <= h
                        && lz.abs() <= h
                    {
                        let hi = sanitize_hsml(hsml_kpc[i]) as f64;
                        if hi > acc {
                            acc = hi;
                        }
                    }
                }
                acc
            };
            let select_bound = Self::compute_select_bound(h, region_max_hsml);

            let (mut local_positions, mut local_hsml, mut cell_ids, mut max_hsml) = if n >= 16_384 {
                const CHUNK: usize = 16_384;
                let n_chunks = n.div_ceil(CHUNK);
                let chunk_counts: Vec<usize> = (0..n_chunks)
                    .into_par_iter()
                    .map(|c_idx| {
                        let start = c_idx * CHUNK;
                        let end = (start + CHUNK).min(n);
                        let mut cnt = 0usize;
                        for c in &coords_kpc[start..end] {
                            let lx = c[0] - target_kpc[0];
                            let ly = c[1] - target_kpc[1];
                            let lz = c[2] - target_kpc[2];
                            if coords_finite_f32(lx, ly, lz)
                                && lx.abs() <= select_bound
                                && ly.abs() <= select_bound
                                && lz.abs() <= select_bound
                            {
                                cnt += 1;
                            }
                        }
                        cnt
                    })
                    .collect();
                let mut offsets = Vec::with_capacity(n_chunks + 1);
                let mut total_sel = 0usize;
                offsets.push(0usize);
                for &cnt in &chunk_counts {
                    total_sel += cnt;
                    offsets.push(total_sel);
                }
                if total_sel == 0 {
                    (Vec::new(), Vec::new(), Vec::new(), 0.0_f32)
                } else {
                    let mut lp = vec![[0.0_f32; 3]; total_sel];
                    let mut lh = vec![0.0_f32; total_sel];
                    let mut ids = vec![0u32; total_sel];
                    let pos_ptr = lp.as_mut_ptr() as usize;
                    let hsml_ptr = lh.as_mut_ptr() as usize;
                    let ids_ptr = ids.as_mut_ptr() as usize;
                    let mh = (0..n_chunks)
                        .into_par_iter()
                        .map(|c_idx| {
                            let out_start = offsets[c_idx];
                            let out_len = chunk_counts[c_idx];
                            if out_len == 0 {
                                return 0.0_f32;
                            }
                            let start = c_idx * CHUNK;
                            let end = (start + CHUNK).min(n);
                            // SAFETY: Disjoint prefix-summed output slices per chunk.
                            let pos_slice = unsafe {
                                std::slice::from_raw_parts_mut(
                                    (pos_ptr as *mut [f32; 3]).add(out_start),
                                    out_len,
                                )
                            };
                            let hsml_slice = unsafe {
                                std::slice::from_raw_parts_mut(
                                    (hsml_ptr as *mut f32).add(out_start),
                                    out_len,
                                )
                            };
                            let id_slice = unsafe {
                                std::slice::from_raw_parts_mut(
                                    (ids_ptr as *mut u32).add(out_start),
                                    out_len,
                                )
                            };
                            let mut cur = 0usize;
                            let mut chunk_mh = 0.0_f32;
                            for i in start..end {
                                let lx = coords_kpc[i][0] - target_kpc[0];
                                let ly = coords_kpc[i][1] - target_kpc[1];
                                let lz = coords_kpc[i][2] - target_kpc[2];
                                if coords_finite_f32(lx, ly, lz)
                                    && lx.abs() <= select_bound
                                    && ly.abs() <= select_bound
                                    && lz.abs() <= select_bound
                                {
                                    let hs = sanitize_hsml(hsml_kpc[i]);
                                    if hs > chunk_mh {
                                        chunk_mh = hs;
                                    }
                                    pos_slice[cur] = [lx as f32, ly as f32, lz as f32];
                                    hsml_slice[cur] = hs;
                                    id_slice[cur] = i as u32;
                                    cur += 1;
                                }
                            }
                            chunk_mh
                        })
                        .reduce(|| 0.0_f32, f32::max);
                    (lp, lh, ids, mh)
                }
            } else {
                let mut lp = Vec::with_capacity(n.min(4096));
                let mut lh = Vec::with_capacity(n.min(4096));
                let mut ids = Vec::with_capacity(n.min(4096));
                let mut mh = 0.0_f32;
                for i in 0..n {
                    let lx = coords_kpc[i][0] - target_kpc[0];
                    let ly = coords_kpc[i][1] - target_kpc[1];
                    let lz = coords_kpc[i][2] - target_kpc[2];
                    if coords_finite_f32(lx, ly, lz)
                        && lx.abs() <= select_bound
                        && ly.abs() <= select_bound
                        && lz.abs() <= select_bound
                    {
                        let hs = sanitize_hsml(hsml_kpc[i]);
                        if hs > mh {
                            mh = hs;
                        }
                        lp.push([lx as f32, ly as f32, lz as f32]);
                        lh.push(hs);
                        ids.push(i as u32);
                    }
                }
                (lp, lh, ids, mh)
            };

            // If no cells fell inside the tight zoom box, include the single nearest finite cell
            // (matching `LocalVoronoiIndex::build`) so the domain still has a valid Voronoi partition.
            if local_positions.is_empty() {
                let best = if n >= 16_384 {
                    (0..n)
                        .into_par_iter()
                        .fold(
                            || (f64::INFINITY, usize::MAX),
                            |(mut best_d2, mut best_idx), i| {
                                let lx = coords_kpc[i][0] - target_kpc[0];
                                let ly = coords_kpc[i][1] - target_kpc[1];
                                let lz = coords_kpc[i][2] - target_kpc[2];
                                if !coords_finite_f32(lx, ly, lz) {
                                    return (best_d2, best_idx);
                                }
                                let d2 = lx * lx + ly * ly + lz * lz;
                                if d2 < best_d2 || (d2 == best_d2 && i < best_idx) {
                                    best_d2 = d2;
                                    best_idx = i;
                                }
                                (best_d2, best_idx)
                            },
                        )
                        .reduce(
                            || (f64::INFINITY, usize::MAX),
                            |a, b| {
                                if a.0 < b.0 || (a.0 == b.0 && a.1 <= b.1) {
                                    a
                                } else {
                                    b
                                }
                            },
                        )
                } else {
                    let mut best_i = usize::MAX;
                    let mut best_d2 = f64::INFINITY;
                    for (i, c) in coords_kpc.iter().enumerate().take(n) {
                        let lx = c[0] - target_kpc[0];
                        let ly = c[1] - target_kpc[1];
                        let lz = c[2] - target_kpc[2];
                        if !coords_finite_f32(lx, ly, lz) {
                            continue;
                        }
                        let d2 = lx * lx + ly * ly + lz * lz;
                        if d2 < best_d2 {
                            best_d2 = d2;
                            best_i = i;
                        }
                    }
                    (best_d2, best_i)
                };
                if best.1 == usize::MAX || !best.0.is_finite() {
                    return Self::empty(target_kpc, t0);
                }
                let best_i = best.1;
                let lx = coords_kpc[best_i][0] - target_kpc[0];
                let ly = coords_kpc[best_i][1] - target_kpc[1];
                let lz = coords_kpc[best_i][2] - target_kpc[2];
                max_hsml = sanitize_hsml(hsml_kpc[best_i]);
                local_positions.push([lx as f32, ly as f32, lz as f32]);
                local_hsml.push(max_hsml);
                cell_ids.push(best_i as u32);
            }

            let Ok(built_tree) = ImmutableKdTree::new_from_slice(&local_positions) else {
                return Self::empty(target_kpc, t0);
            };
            let tree = Some(built_tree);
            let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
            let num_cells = local_positions.len();
            return Self {
                tree,
                local_positions,
                local_hsml,
                cell_ids: Some(cell_ids),
                origin_kpc: target_kpc,
                aabb_min_local: [-h, -h, -h],
                aabb_max_local: [h, h, h],
                max_hsml_kpc: max_hsml,
                num_cells,
                build_ms,
            };
        }

        // Full-snapshot `f64` path: single fused parallel/sequential pass with pre-allocated Vecs
        // and identity `cell_ids: None` when all cells are finite.
        let mut local_positions = vec![[0.0_f32; 3]; n];
        let (data_min, data_max, max_hsml, any_nonfinite) = if n >= 16_384 {
            const CHUNK: usize = 16_384;
            local_positions
                .par_chunks_mut(CHUNK)
                .enumerate()
                .map(|(chunk_idx, out_chunk)| {
                    let base = chunk_idx * CHUNK;
                    let mut dmin = [f64::INFINITY; 3];
                    let mut dmax = [f64::NEG_INFINITY; 3];
                    let mut mh = 0.0_f32;
                    let mut nonfinite = false;
                    for (j, dst) in out_chunk.iter_mut().enumerate() {
                        let i = base + j;
                        let lx = coords_kpc[i][0] - target_kpc[0];
                        let ly = coords_kpc[i][1] - target_kpc[1];
                        let lz = coords_kpc[i][2] - target_kpc[2];
                        if !coords_finite_f32(lx, ly, lz) {
                            nonfinite = true;
                            *dst = [f32::NAN; 3];
                            continue;
                        }
                        *dst = [lx as f32, ly as f32, lz as f32];
                        if lx < dmin[0] {
                            dmin[0] = lx;
                        }
                        if ly < dmin[1] {
                            dmin[1] = ly;
                        }
                        if lz < dmin[2] {
                            dmin[2] = lz;
                        }
                        if lx > dmax[0] {
                            dmax[0] = lx;
                        }
                        if ly > dmax[1] {
                            dmax[1] = ly;
                        }
                        if lz > dmax[2] {
                            dmax[2] = lz;
                        }
                        let hs = sanitize_hsml(hsml_kpc[i]);
                        if hs > mh {
                            mh = hs;
                        }
                    }
                    (dmin, dmax, mh, nonfinite)
                })
                .reduce(
                    || ([f64::INFINITY; 3], [f64::NEG_INFINITY; 3], 0.0_f32, false),
                    |a, b| {
                        (
                            [a.0[0].min(b.0[0]), a.0[1].min(b.0[1]), a.0[2].min(b.0[2])],
                            [a.1[0].max(b.1[0]), a.1[1].max(b.1[1]), a.1[2].max(b.1[2])],
                            a.2.max(b.2),
                            a.3 || b.3,
                        )
                    },
                )
        } else {
            let mut dmin = [f64::INFINITY; 3];
            let mut dmax = [f64::NEG_INFINITY; 3];
            let mut mh = 0.0_f32;
            let mut nonfinite = false;
            for (i, dst) in local_positions.iter_mut().enumerate() {
                let lx = coords_kpc[i][0] - target_kpc[0];
                let ly = coords_kpc[i][1] - target_kpc[1];
                let lz = coords_kpc[i][2] - target_kpc[2];
                if !coords_finite_f32(lx, ly, lz) {
                    nonfinite = true;
                    *dst = [f32::NAN; 3];
                    continue;
                }
                *dst = [lx as f32, ly as f32, lz as f32];
                if lx < dmin[0] {
                    dmin[0] = lx;
                }
                if ly < dmin[1] {
                    dmin[1] = ly;
                }
                if lz < dmin[2] {
                    dmin[2] = lz;
                }
                if lx > dmax[0] {
                    dmax[0] = lx;
                }
                if ly > dmax[1] {
                    dmax[1] = ly;
                }
                if lz > dmax[2] {
                    dmax[2] = lz;
                }
                let hs = sanitize_hsml(hsml_kpc[i]);
                if hs > mh {
                    mh = hs;
                }
            }
            (dmin, dmax, mh, nonfinite)
        };
        let (local_hsml, cell_ids_opt) = if any_nonfinite {
            let mut kept_pos = Vec::with_capacity(n);
            let mut kept_hsml = Vec::with_capacity(n);
            let mut kept_ids = Vec::with_capacity(n);
            for (i, &p) in local_positions.iter().enumerate() {
                if p[0].is_finite() && p[1].is_finite() && p[2].is_finite() {
                    kept_pos.push(p);
                    kept_hsml.push(sanitize_hsml(hsml_kpc[i]));
                    kept_ids.push(i as u32);
                }
            }
            local_positions = kept_pos;
            (kept_hsml, Some(kept_ids))
        } else {
            (
                hsml_kpc[..n].iter().map(|&h| sanitize_hsml(h)).collect(),
                None,
            )
        };
        if local_positions.is_empty()
            || !data_min.iter().all(|v| v.is_finite())
            || !data_max.iter().all(|v| v.is_finite())
        {
            return Self::empty(target_kpc, t0);
        }
        let pad = (max_hsml as f64 * 0.5).max(1e-6);
        let aabb_min_local = [data_min[0] - pad, data_min[1] - pad, data_min[2] - pad];
        let aabb_max_local = [data_max[0] + pad, data_max[1] + pad, data_max[2] + pad];

        let Ok(built_tree) = ImmutableKdTree::new_from_slice(&local_positions) else {
            return Self::empty(target_kpc, t0);
        };
        let tree = Some(built_tree);
        let build_ms = t0.elapsed().as_secs_f64() * 1000.0;
        let num_cells = local_positions.len();
        Self {
            tree,
            local_positions,
            local_hsml,
            cell_ids: cell_ids_opt,
            origin_kpc: target_kpc,
            aabb_min_local,
            aabb_max_local,
            max_hsml_kpc: max_hsml,
            num_cells,
            build_ms,
        }
    }

    /// Override the active ray-clipping AABB using explicit world-space bounds [kpc].
    pub fn with_world_bounds(mut self, min_kpc: [f64; 3], max_kpc: [f64; 3]) -> Self {
        let bmin = [
            min_kpc[0] - self.origin_kpc[0],
            min_kpc[1] - self.origin_kpc[1],
            min_kpc[2] - self.origin_kpc[2],
        ];
        let bmax = [
            max_kpc[0] - self.origin_kpc[0],
            max_kpc[1] - self.origin_kpc[1],
            max_kpc[2] - self.origin_kpc[2],
        ];
        if bmin.iter().all(|v| v.is_finite()) && bmax.iter().all(|v| v.is_finite()) {
            self.aabb_min_local = bmin;
            self.aabb_max_local = bmax;
        } else {
            self.aabb_min_local = [0.0; 3];
            self.aabb_max_local = [0.0; 3];
        }
        self
    }

    fn empty(origin_kpc: [f64; 3], t0: Instant) -> Self {
        Self {
            tree: None,
            local_positions: Vec::new(),
            local_hsml: Vec::new(),
            cell_ids: None,
            origin_kpc,
            aabb_min_local: [0.0; 3],
            aabb_max_local: [0.0; 3],
            max_hsml_kpc: 0.0,
            num_cells: 0,
            build_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    }

    /// Resolve a local index into the original snapshot cell index (identity when `cell_ids` is `None`).
    #[inline]
    fn cell_id(&self, local_idx: usize) -> usize {
        match &self.cell_ids {
            Some(ids) => ids[local_idx] as usize,
            None => local_idx,
        }
    }

    /// Number of active cells indexed in this local frame.
    #[inline]
    pub fn len(&self) -> usize {
        self.num_cells
    }

    /// True if no cells are indexed.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.num_cells == 0 || self.tree.is_none()
    }

    /// Query the nearest local cell index (into `local_positions` / `cell_ids`) for a local `f32` point.
    #[inline]
    fn nearest_local(&self, p_local: [f32; 3]) -> Option<usize> {
        if !p_local[0].is_finite() || !p_local[1].is_finite() || !p_local[2].is_finite() {
            return None;
        }
        let tree = self.tree.as_ref()?;
        let local_idx = tree
            .query(&p_local)
            .nearest_one::<SquaredEuclidean<f32>>()
            .execute()
            .item as usize;
        (local_idx < self.local_positions.len() && local_idx < self.local_hsml.len())
            .then_some(local_idx)
    }

    /// Query the nearest original snapshot cell index and distance [kpc] for a world `f64` point.
    #[inline]
    pub fn nearest_snapshot_cell(&self, point_world_kpc: [f64; 3]) -> Option<(usize, f32)> {
        let tree = self.tree.as_ref()?;
        let lx = point_world_kpc[0] - self.origin_kpc[0];
        let ly = point_world_kpc[1] - self.origin_kpc[1];
        let lz = point_world_kpc[2] - self.origin_kpc[2];
        if !coords_finite_f32(lx, ly, lz) {
            return None;
        }
        let p_local = [lx as f32, ly as f32, lz as f32];
        let nn = tree.query(&p_local).nearest_one::<SquaredEuclidean<f32>>().execute();
        let local_idx = nn.item as usize;
        let cid = match &self.cell_ids {
            Some(ids) => (*ids.get(local_idx)?) as usize,
            None => {
                if local_idx >= self.local_positions.len() {
                    return None;
                }
                local_idx
            }
        };
        let dist = nn.distance.sqrt();
        dist.is_finite().then_some((cid, dist))
    }
}

/// Output `R32F` scalar frame from the native Voronoi super-resolution renderer.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoronoiFrame {
    /// Width of the rendered scalar plane in pixels (`cam.width.div_ceil(stride)`).
    pub width: usize,
    /// Height of the rendered scalar plane in pixels (`cam.height.div_ceil(stride)`).
    pub height: usize,
    /// Rendered physical field.
    pub field: VoronoiField,
    /// Row-major (`py * width + px`) `log10` physical scalar values (`NaN` where empty).
    #[serde(skip_serializing)]
    pub values: Vec<f32>,
    /// Minimum finite pixel value in `values`.
    pub vmin: f32,
    /// Maximum finite pixel value in `values`.
    pub vmax: f32,
    /// Robust sigma-clipped display minimum (`>= vmin`).
    pub sigma_clip_vmin: f32,
    /// Robust sigma-clipped display maximum (`<= vmax`).
    pub sigma_clip_vmax: f32,
    /// Total Voronoi cell segments / queries evaluated across all pixels in this frame.
    pub cells_visited: u64,
    /// Wall-clock render time in milliseconds.
    pub elapsed_ms: f64,
    /// Progressive pass stride (`4` = 1/4x, `2` = 1/2x, `1` = 1x native resolution).
    pub stride: usize,
}

impl VoronoiFrame {
    /// Pack the scalar plane as little-endian `R32F` bytes for direct WebSocket / WebGL2 upload.
    pub fn to_f32_le_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.values.len().saturating_mul(4));
        for &v in &self.values {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }
}

/// Render a native Voronoi ray-traced (or exact focal-plane slice) frame in parallel via `rayon`.
///
/// - `pass_stride`: `4` (1/4x preview), `2` (1/2x refined), or `1` (1x full native resolution).
///   Clamped to `>= 1`. Output plane dimensions are `(cam.width.div_ceil(stride), cam.height.div_ceil(stride))`.
/// - `cancel_token` / `seq`: When `cancel_token` is `Some(tok)` and `tok.load(Relaxed) > seq`,
///   aborts cleanly within `< 5 ms` and returns `None`.
pub fn render_voronoi_frame(
    index: &LocalVoronoiIndex,
    snapshot: &GasSnapshot,
    cam: &VoronoiCamera,
    pass_stride: usize,
    cancel_token: Option<&AtomicU64>,
    seq: u64,
) -> Option<VoronoiFrame> {
    render_voronoi_frame_with_row_hook(index, snapshot, cam, pass_stride, cancel_token, seq, |_| {})
}

/// Internal/test hook variant of [`render_voronoi_frame`] that invokes `on_row_start(py)`
/// after entering a non-cancelled scanline so tests can synchronize mid-render cancellation
/// deterministically without wall-clock sleeps.
#[doc(hidden)]
pub fn render_voronoi_frame_with_row_hook<F>(
    index: &LocalVoronoiIndex,
    snapshot: &GasSnapshot,
    cam: &VoronoiCamera,
    pass_stride: usize,
    cancel_token: Option<&AtomicU64>,
    seq: u64,
    on_row_start: F,
) -> Option<VoronoiFrame>
where
    F: Fn(usize) + Sync,
{
    if is_cancelled(cancel_token, seq) {
        return None;
    }

    let t0 = Instant::now();
    const MAX_VORONOI_FRAME_DIM: usize = 4096;
    let stride = pass_stride.max(1);
    if cam.width == 0 || cam.height == 0 {
        let out_w = cam.width.min(MAX_VORONOI_FRAME_DIM).div_ceil(stride);
        let out_h = cam.height.min(MAX_VORONOI_FRAME_DIM).div_ceil(stride);
        return Some(VoronoiFrame {
            width: out_w,
            height: out_h,
            field: cam.field,
            values: Vec::new(),
            vmin: 0.0,
            vmax: 1.0,
            sigma_clip_vmin: 0.0,
            sigma_clip_vmax: 1.0,
            cells_visited: 0,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
            stride,
        });
    }
    let full_w = cam.width.clamp(1, MAX_VORONOI_FRAME_DIM);
    let full_h = cam.height.clamp(1, MAX_VORONOI_FRAME_DIM);
    let out_w = full_w.div_ceil(stride);
    let out_h = full_h.div_ceil(stride);
    let pixel_count = out_w.checked_mul(out_h)?;

    let empty_frame = || VoronoiFrame {
        width: out_w,
        height: out_h,
        field: cam.field,
        values: vec![f32::NAN; pixel_count],
        vmin: 0.0,
        vmax: 1.0,
        sigma_clip_vmin: 0.0,
        sigma_clip_vmax: 1.0,
        cells_visited: 0,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        stride,
    };

    if index.is_empty() || snapshot.is_empty() {
        return Some(empty_frame());
    }

    let bmin = index.aabb_min_local;
    let bmax = index.aabb_max_local;
    if !bmin.iter().all(|v| v.is_finite())
        || !bmax.iter().all(|v| v.is_finite())
        || bmax[0] <= bmin[0]
        || bmax[1] <= bmin[1]
        || bmax[2] <= bmin[2]
    {
        return Some(empty_frame());
    }

    let (forward, right, true_up, cam_dist) = cam.basis();
    let aspect = full_w as f64 / full_h as f64;
    let fov_deg = if cam.fov_deg.is_finite() {
        cam.fov_deg.clamp(1.0, 175.0)
    } else {
        45.0
    };
    let fov_rad = fov_deg.to_radians();
    let tan_half = (0.5 * fov_rad).tan();
    let ortho_half_h = if cam.ortho_half_height_kpc.is_finite() {
        cam.ortho_half_height_kpc.max(1e-9)
    } else {
        1.0
    };
    let ortho_half_w = ortho_half_h * aspect;

    // Camera eye & target transformed into LocalVoronoiIndex's f64-subtracted local frame
    let eye_local = [
        cam.eye_kpc[0] - index.origin_kpc[0],
        cam.eye_kpc[1] - index.origin_kpc[1],
        cam.eye_kpc[2] - index.origin_kpc[2],
    ];
    let target_local = [
        cam.target_kpc[0] - index.origin_kpc[0],
        cam.target_kpc[1] - index.origin_kpc[1],
        cam.target_kpc[2] - index.origin_kpc[2],
    ];

    let depth_start = if cam.depth_start_frac.is_finite() {
        cam.depth_start_frac.clamp(0.0, 1.0)
    } else {
        0.0
    };
    let depth_end = if cam.depth_end_frac.is_finite() {
        cam.depth_end_frac.clamp(depth_start, 1.0)
    } else {
        1.0
    };
    let field = cam.field;
    let is_slice = field.is_slice();

    // Focal-plane half extents for perspective slice mode
    let persp_focal_half_h = cam_dist * tan_half;
    let persp_focal_half_w = persp_focal_half_h * aspect;

    let box_diag = (bmax[0] - bmin[0])
        .hypot(bmax[1] - bmin[1])
        .hypot(bmax[2] - bmin[2]);
    let ortho_pullback = cam_dist.max(box_diag + 1.0);
    let ortho_eye_local = [
        target_local[0] - forward[0] * ortho_pullback,
        target_local[1] - forward[1] * ortho_pullback,
        target_local[2] - forward[2] * ortho_pullback,
    ];
    if !box_diag.is_finite()
        || (is_slice
            && (!target_local.iter().all(|v| v.is_finite())
                || !(if cam.ortho { ortho_half_w } else { persp_focal_half_w }).is_finite()
                || !(if cam.ortho { ortho_half_h } else { persp_focal_half_h }).is_finite()))
        || (!is_slice
            && cam.ortho
            && (!ortho_eye_local.iter().all(|v| v.is_finite()) || !ortho_half_w.is_finite()))
        || (!is_slice && !cam.ortho && !eye_local.iter().all(|v| v.is_finite()))
    {
        return Some(empty_frame());
    }

    let mut values = vec![f32::NAN; pixel_count];
    let aborted = AtomicBool::new(false);
    let total_cells_visited = AtomicU64::new(0);
    let inv_out_w = 1.0 / (out_w as f64);
    let inv_out_h = 1.0 / (out_h as f64);
    // Precompute frame-invariant scaled basis vectors so the per-pixel inner loop avoids
    // redundant scalar-vector multiplies across every scanline.
    let slice_half_w = if cam.ortho { ortho_half_w } else { persp_focal_half_w };
    let slice_half_h = if cam.ortho { ortho_half_h } else { persp_focal_half_h };
    let slice_right = [
        right[0] * slice_half_w,
        right[1] * slice_half_w,
        right[2] * slice_half_w,
    ];
    let slice_up = [
        true_up[0] * slice_half_h,
        true_up[1] * slice_half_h,
        true_up[2] * slice_half_h,
    ];
    let ortho_right = [
        right[0] * ortho_half_w,
        right[1] * ortho_half_w,
        right[2] * ortho_half_w,
    ];
    let ortho_up = [
        true_up[0] * ortho_half_h,
        true_up[1] * ortho_half_h,
        true_up[2] * ortho_half_h,
    ];
    let persp_scale_x = aspect * tan_half;
    let persp_right = [
        right[0] * persp_scale_x,
        right[1] * persp_scale_x,
        right[2] * persp_scale_x,
    ];
    let persp_up = [
        true_up[0] * tan_half,
        true_up[1] * tan_half,
        true_up[2] * tan_half,
    ];

    values
        .par_chunks_mut(out_w)
        .enumerate()
        .for_each(|(py, row)| {
            if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
                aborted.store(true, Ordering::Relaxed);
                return;
            }
            on_row_start(py);

            let v = 1.0 - ((py as f64 + 0.5) * inv_out_h) * 2.0;
            let mut row_visited = 0u64;

            if is_slice {
                let slice_row_base = [
                    target_local[0] + slice_up[0] * v,
                    target_local[1] + slice_up[1] * v,
                    target_local[2] + slice_up[2] * v,
                ];
                let is_slice_density = field == VoronoiField::SliceDensity;
                let is_slice_temp = field == VoronoiField::SliceTemp;
                for (px, pixel_out) in row.iter_mut().enumerate() {
                    if (px & (CANCEL_CHECK_PIXELS - 1)) == 0
                        && (aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq))
                    {
                        aborted.store(true, Ordering::Relaxed);
                        return;
                    }
                    let u = ((px as f64 + 0.5) * inv_out_w) * 2.0 - 1.0;
                    let p0 = slice_row_base[0] + slice_right[0] * u;
                    let p1 = slice_row_base[1] + slice_right[1] * u;
                    let p2 = slice_row_base[2] + slice_right[2] * u;
                    if p0 >= bmin[0]
                        && p0 <= bmax[0]
                        && p1 >= bmin[1]
                        && p1 <= bmax[1]
                        && p2 >= bmin[2]
                        && p2 <= bmax[2]
                        && coords_finite_f32(p0, p1, p2)
                    {
                        let Some(local_idx) =
                            index.nearest_local([p0 as f32, p1 as f32, p2 as f32])
                        else {
                            continue;
                        };
                        let cid = index.cell_id(local_idx);
                        *pixel_out = if is_slice_density {
                            match snapshot.nh_cm3.get(cid) {
                                Some(&raw) if raw.is_finite() => {
                                    (raw as f64).max(1e-30).log10() as f32
                                }
                                _ => f32::NAN,
                            }
                        } else if is_slice_temp {
                            match snapshot.temp_k.get(cid) {
                                Some(&raw) if raw.is_finite() => {
                                    (raw as f64).max(1.0).log10() as f32
                                }
                                _ => f32::NAN,
                            }
                        } else {
                            f32::NAN
                        };
                        row_visited += 1;
                    }
                }
            } else if cam.ortho {
                let ortho_row_base = [
                    ortho_eye_local[0] + ortho_up[0] * v,
                    ortho_eye_local[1] + ortho_up[1] * v,
                    ortho_eye_local[2] + ortho_up[2] * v,
                ];
                for (px, pixel_out) in row.iter_mut().enumerate() {
                    if (px & (CANCEL_CHECK_PIXELS - 1)) == 0
                        && (aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq))
                    {
                        aborted.store(true, Ordering::Relaxed);
                        return;
                    }
                    let u = ((px as f64 + 0.5) * inv_out_w) * 2.0 - 1.0;
                    let ray_origin = [
                        ortho_row_base[0] + ortho_right[0] * u,
                        ortho_row_base[1] + ortho_right[1] * u,
                        ortho_row_base[2] + ortho_right[2] * u,
                    ];
                    let Some((t_box_near, t_box_far)) =
                        intersect_aabb(ray_origin, forward, bmin, bmax)
                    else {
                        continue;
                    };
                    let box_chord = t_box_far - t_box_near;
                    let t_entry = t_box_near + depth_start * box_chord;
                    let t_exit = t_box_near + depth_end * box_chord;
                    if t_exit <= t_entry {
                        continue;
                    }
                    let (val, visited) = trace_voronoi_bisector_accum(
                        index, snapshot, ray_origin, forward, t_entry, t_exit, field,
                    );
                    *pixel_out = val;
                    row_visited += visited;
                }
            } else {
                let persp_row_base = [
                    forward[0] + persp_up[0] * v,
                    forward[1] + persp_up[1] * v,
                    forward[2] + persp_up[2] * v,
                ];
                for (px, pixel_out) in row.iter_mut().enumerate() {
                    if (px & (CANCEL_CHECK_PIXELS - 1)) == 0
                        && (aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq))
                    {
                        aborted.store(true, Ordering::Relaxed);
                        return;
                    }
                    let u = ((px as f64 + 0.5) * inv_out_w) * 2.0 - 1.0;
                    let dx = persp_row_base[0] + persp_right[0] * u;
                    let dy = persp_row_base[1] + persp_right[1] * u;
                    let dz = persp_row_base[2] + persp_right[2] * u;
                    let inv_len = 1.0 / (dx * dx + dy * dy + dz * dz).sqrt().max(1e-15);
                    let ray_dir = [dx * inv_len, dy * inv_len, dz * inv_len];
                    let Some((t_box_near, t_box_far)) =
                        intersect_aabb(eye_local, ray_dir, bmin, bmax)
                    else {
                        continue;
                    };
                    let box_chord = t_box_far - t_box_near;
                    let t_entry = t_box_near + depth_start * box_chord;
                    let t_exit = t_box_near + depth_end * box_chord;
                    if t_exit <= t_entry {
                        continue;
                    }
                    let (val, visited) = trace_voronoi_bisector_accum(
                        index, snapshot, eye_local, ray_dir, t_entry, t_exit, field,
                    );
                    *pixel_out = val;
                    row_visited += visited;
                }
            }

            total_cells_visited.fetch_add(row_visited, Ordering::Relaxed);
        });

    if aborted.load(Ordering::Relaxed) || is_cancelled(cancel_token, seq) {
        return None;
    }

    let (vmin, vmax, sigma_clip_vmin, sigma_clip_vmax) = compute_frame_stats(&values);
    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;

    Some(VoronoiFrame {
        width: out_w,
        height: out_h,
        field,
        values,
        vmin,
        vmax,
        sigma_clip_vmin,
        sigma_clip_vmax,
        cells_visited: total_cells_visited.load(Ordering::Relaxed),
        elapsed_ms,
        stride,
    })
}

/// Allocation-free exact SALSA Appendix A Voronoi bisector ray-stepping accumulator.
///
/// Operates entirely in camera-target-local coordinates with scale-invariant epsilons
/// so sub-parsec deep zooms and 50 Mpc full boxes are equally exact and stall-free.
#[inline]
fn trace_voronoi_bisector_accum(
    index: &LocalVoronoiIndex,
    snapshot: &GasSnapshot,
    origin: [f64; 3],
    dir: [f64; 3],
    t_entry: f64,
    t_exit: f64,
    field: VoronoiField,
) -> (f32, u64) {
    if !t_entry.is_finite()
        || !t_exit.is_finite()
        || t_exit <= t_entry
        || !origin.iter().all(|v| v.is_finite())
        || !dir.iter().all(|v| v.is_finite())
    {
        return (f32::NAN, 0);
    }

    let domain_scale = (t_exit - t_entry).max(1e-12);
    let min_seg_len = domain_scale * 1e-11;

    let mut s_entry = t_entry;
    let Some(p_start) = try_ray_point_f32(origin, dir, s_entry) else {
        return (f32::NAN, 0);
    };
    let Some(mut local_i) = index.nearest_local(p_start) else {
        return (f32::NAN, 0);
    };

    let mut acc_num = 0.0_f64;
    let mut acc_den = 0.0_f64;
    let mut visited = 0u64;

    let max_crossings = (index.len().saturating_mul(4)).clamp(512, 32_768);
    let mut stalled_steps = 0u32;

    for _ in 0..max_crossings {
        let remaining = t_exit - s_entry;
        if !remaining.is_finite() || remaining <= min_seg_len {
            break;
        }

        let h_i = index.local_hsml[local_i] as f64;
        let mut delta = if h_i.is_finite() && h_i > 0.0 {
            let min_d = (domain_scale * 1e-5).min(0.25 * h_i).max(domain_scale * 1e-7);
            let max_d = (domain_scale * 0.25).max(min_d);
            (1.55 * h_i).clamp(min_d, max_d).min(remaining)
        } else {
            (domain_scale * 0.02).min(remaining)
        };

        let mut s_safe = s_entry;
        let mut local_j = local_i;
        let mut s_hit_probe = t_exit;

        // Step 1-3: Adaptive forward probe until we exit local_i or reach t_exit
        loop {
            let s_probe = (s_safe + delta).min(t_exit);
            if !s_probe.is_finite() || s_probe <= s_safe {
                break;
            }
            let Some(p_probe) = try_ray_point_f32(origin, dir, s_probe) else {
                break;
            };
            let Some(hit) = index.nearest_local(p_probe) else {
                break;
            };
            if hit != local_i {
                local_j = hit;
                s_hit_probe = s_probe;
                break;
            }
            let rem_probe = t_exit - s_probe;
            if !rem_probe.is_finite() || rem_probe <= min_seg_len {
                break;
            }
            s_safe = s_probe;
            delta = (delta * 2.0).min(t_exit - s_safe);
        }

        // Ray remained in local_i all the way to t_exit
        if local_j == local_i {
            let dl = t_exit - s_entry;
            if dl > min_seg_len {
                accumulate_segment(
                    snapshot,
                    index.cell_id(local_i),
                    dl,
                    dir,
                    field,
                    &mut acc_num,
                    &mut acc_den,
                );
                visited += 1;
            }
            break;
        }

        // Step 4: Exact analytical perpendicular bisector intersection + intermediate cell check
        let ri = f32_to_f64_3(index.local_positions[local_i]);
        let mut t_face = t_exit;
        let mut next_local = local_j;
        let mut resolved = false;
        let mut s_hi = s_hit_probe;
        let mut local_hi = local_j;

        for _iter in 0..16 {
            let rj = f32_to_f64_3(index.local_positions[local_j]);
            let Some(t_ij) = bisector_intersection(origin, dir, ri, rj) else {
                // Grazing/parallel face or duplicate site: defer to bounded bracket bisection
                // over [s_safe, s_hi] so no intermediate cells along the probe chord are skipped.
                break;
            };

            if t_ij >= t_exit {
                t_face = t_exit;
                next_local = local_i;
                resolved = true;
                break;
            }

            let p_face = [
                (origin[0] + dir[0] * t_ij).abs(),
                (origin[1] + dir[1] * t_ij).abs(),
                (origin[2] + dir[2] * t_ij).abs(),
            ];
            let coord_mag = p_face[0].max(p_face[1]).max(p_face[2]);
            let eps_base =
                (8.0 * (f32::EPSILON as f64) * coord_mag.max(domain_scale * 1e-4))
                    .max(domain_scale * 1e-7);

            if t_ij <= s_entry {
                t_face = s_entry;
                let s_cap = if s_hi > s_entry {
                    s_hi.min(t_exit)
                } else {
                    t_exit
                };
                let s_nudge = (s_entry + eps_base).min(s_cap);
                let n_hit = try_ray_point_f32(origin, dir, s_nudge)
                    .and_then(|p| index.nearest_local(p))
                    .unwrap_or(local_j);
                next_local = if n_hit != local_i { n_hit } else { local_j };
                resolved = true;
                break;
            }

            let eps_minus = eps_base.min(0.25 * (t_ij - s_entry));
            let s_minus = (t_ij - eps_minus).max(s_entry);
            let Some(m) = try_ray_point_f32(origin, dir, s_minus)
                .and_then(|p| index.nearest_local(p))
            else {
                break;
            };

            if m != local_i && m != local_j {
                if s_minus < s_hi {
                    s_hi = s_minus;
                    local_hi = m;
                }
                local_j = m;
                continue;
            }

            // When `m == local_i`, cell `local_i` is strictly nearest immediately before the exact
            // bisector `t_ij`, so by Voronoi convexity `local_j` is the immediate successor across
            // the face (any measure-zero triple-vertex tie is handled cleanly on the next step).
            if m == local_i {
                t_face = t_ij;
                next_local = local_j;
                resolved = true;
                break;
            }

            let s_cap = if s_hi > t_ij {
                s_hi.min(t_exit)
            } else {
                t_exit
            };
            let s_plus = (t_ij + eps_base).min(s_cap);
            let mut n = try_ray_point_f32(origin, dir, s_plus)
                .and_then(|p| index.nearest_local(p))
                .unwrap_or(local_j);
            if n == local_i {
                let s_plus2 = (t_ij + 8.0 * eps_base).min(s_cap);
                let n2 = try_ray_point_f32(origin, dir, s_plus2)
                    .and_then(|p| index.nearest_local(p))
                    .unwrap_or(local_j);
                n = if n2 != local_i { n2 } else { local_j };
            }

            t_face = t_ij;
            next_local = n;
            resolved = true;
            break;
        }

        if !resolved {
            // Safe fallback when >16 intervening cells exhaust analytical refinement or a
            // grazing/duplicate-site bisector returns None: bisect the guaranteed bracket
            // [s_lo, s_hi] where cell(s_lo) == local_i and cell(s_hi) == local_hi != local_i
            // so we never leave t_face == t_exit and never truncate or skip cells.
            let mut s_lo = s_safe.max(s_entry);
            if s_hi < s_lo {
                s_hi = s_lo;
            }
            let (Some(mut p_lo), Some(mut p_hi)) = (
                try_ray_point_f32(origin, dir, s_lo),
                try_ray_point_f32(origin, dir, s_hi),
            ) else {
                break;
            };
            for _ in 0..56 {
                let mid = s_lo + 0.5 * (s_hi - s_lo);
                if mid <= s_lo || mid >= s_hi {
                    break;
                }
                let Some(p_mid) = try_ray_point_f32(origin, dir, mid) else {
                    break;
                };
                if p_mid == p_lo || p_mid == p_hi {
                    break;
                }
                let Some(hit) = index.nearest_local(p_mid) else {
                    break;
                };
                if hit == local_i {
                    s_lo = mid;
                    p_lo = p_mid;
                } else {
                    s_hi = mid;
                    p_hi = p_mid;
                    local_hi = hit;
                }
            }
            let r_hi = f32_to_f64_3(index.local_positions[local_hi]);
            t_face = match bisector_intersection(origin, dir, ri, r_hi) {
                Some(t_exact) if t_exact >= s_lo && t_exact <= s_hi => t_exact,
                _ => s_lo + 0.5 * (s_hi - s_lo),
            };
            next_local = local_hi;
        }

        let dl = (t_face - s_entry).max(0.0);
        if dl > min_seg_len {
            accumulate_segment(
                snapshot,
                index.cell_id(local_i),
                dl,
                dir,
                field,
                &mut acc_num,
                &mut acc_den,
            );
            visited += 1;
            stalled_steps = 0;
        } else {
            stalled_steps += 1;
            if stalled_steps >= 4 {
                // Stuck-ray guard: step past degenerate vertex / duplicate centroid
                let p_cur = [
                    (origin[0] + dir[0] * s_entry).abs(),
                    (origin[1] + dir[1] * s_entry).abs(),
                    (origin[2] + dir[2] * s_entry).abs(),
                ];
                let coord_mag = p_cur[0].max(p_cur[1]).max(p_cur[2]);
                let eps_adv = (16.0 * (f32::EPSILON as f64) * coord_mag.max(domain_scale * 1e-4))
                    .max(domain_scale * 1e-6);
                let s_new = (s_entry + eps_adv).min(t_exit);
                let dl_adv = s_new - s_entry;
                if dl_adv > min_seg_len {
                    accumulate_segment(
                        snapshot,
                        index.cell_id(local_i),
                        dl_adv,
                        dir,
                        field,
                        &mut acc_num,
                        &mut acc_den,
                    );
                    visited += 1;
                }
                s_entry = s_new;
                let Some(next_i) = try_ray_point_f32(origin, dir, s_entry)
                    .and_then(|p| index.nearest_local(p))
                else {
                    break;
                };
                local_i = next_i;
                stalled_steps = 0;
                continue;
            }
        }

        if t_exit - t_face <= min_seg_len {
            break;
        }
        s_entry = t_face;
        local_i = next_local;
    }

    let scalar = match field {
        VoronoiField::ColumnDensityNh
        | VoronoiField::ComptonY
        | VoronoiField::H2
        | VoronoiField::Sfr => {
            if acc_num > 0.0 && acc_num.is_finite() {
                acc_num.log10() as f32
            } else {
                f32::NAN
            }
        }
        VoronoiField::MassWeightedTemp
        | VoronoiField::MassWeightedMetallicity
        | VoronoiField::Bmag
        | VoronoiField::PlasmaBeta => {
            if acc_den > 0.0 && acc_num > 0.0 && acc_num.is_finite() && acc_den.is_finite() {
                (acc_num / acc_den).log10() as f32
            } else {
                f32::NAN
            }
        }
        VoronoiField::Ksz => {
            if visited > 0 && acc_num.is_finite() {
                acc_num as f32
            } else {
                f32::NAN
            }
        }
        VoronoiField::SliceDensity | VoronoiField::SliceTemp => f32::NAN,
    };

    (scalar, visited)
}

#[inline]
fn snapshot_cell_count(snapshot: &GasSnapshot) -> usize {
    snapshot
        .x_kpc
        .len()
        .min(snapshot.y_kpc.len())
        .min(snapshot.z_kpc.len())
        .min(snapshot.hsml_kpc.len())
}

#[inline]
fn has_cell(snapshot: &GasSnapshot, cid: usize) -> bool {
    cid < snapshot.x_kpc.len()
        && cid < snapshot.nh_cm3.len()
        && cid < snapshot.temp_k.len()
        && cid < snapshot.metallicity_zsun.len()
        && cid < snapshot.vx_kms.len()
        && cid < snapshot.vy_kms.len()
        && cid < snapshot.vz_kms.len()
        && cid < snapshot.mass_msun.len()
        && cid < snapshot.hsml_kpc.len()
}

#[inline]
fn accumulate_segment(
    snapshot: &GasSnapshot,
    cid: usize,
    dl_kpc: f64,
    dir: [f64; 3],
    field: VoronoiField,
    acc_num: &mut f64,
    acc_den: &mut f64,
) {
    if !dl_kpc.is_finite() || dl_kpc <= 0.0 || !has_cell(snapshot, cid) {
        return;
    }
    let nh_raw = snapshot.nh_cm3[cid] as f64;
    let nh = if nh_raw.is_finite() && nh_raw > 0.0 {
        nh_raw
    } else {
        0.0
    };
    match field {
        VoronoiField::ColumnDensityNh => {
            if nh > 0.0 {
                let contrib = nh * (dl_kpc * KPC_TO_CM);
                if contrib.is_finite() {
                    *acc_num += contrib;
                }
            }
        }
        VoronoiField::MassWeightedTemp => {
            // Constant KPC_TO_CM cancels in acc_num / acc_den.
            let t = snapshot.temp_k[cid] as f64;
            if nh > 0.0 && t.is_finite() && t > 0.0 {
                let w = nh * dl_kpc;
                let tw = t * w;
                if w.is_finite() && tw.is_finite() {
                    *acc_num += tw;
                    *acc_den += w;
                }
            }
        }
        VoronoiField::MassWeightedMetallicity => {
            let z = snapshot.metallicity_zsun[cid] as f64;
            if nh > 0.0 && z.is_finite() && z >= 0.0 {
                let w = nh * dl_kpc;
                let zw = z * w;
                if w.is_finite() && zw.is_finite() {
                    *acc_num += zw;
                    *acc_den += w;
                }
            }
        }
        VoronoiField::Bmag => {
            let b_raw = snapshot.b_mag_ug(cid);
            if nh > 0.0 && b_raw.is_finite() {
                let w = nh * dl_kpc;
                let bw = b_raw.max(1e-6) * w;
                if w.is_finite() && bw.is_finite() {
                    *acc_num += bw;
                    *acc_den += w;
                }
            }
        }
        VoronoiField::PlasmaBeta => {
            let ne = snapshot.electron_density(cid);
            let t_raw = snapshot.temp_k[cid] as f64;
            let b_raw = snapshot.b_mag_ug(cid);
            if nh > 0.0 && ne.is_finite() && ne >= 0.0 && t_raw.is_finite() && b_raw.is_finite() {
                let w = nh * dl_kpc;
                let n_tot = 1.0789 * nh + ne;
                let t = t_raw.max(10.0);
                let p_th = n_tot * K_B_ERG_K * t;
                let b_ug = b_raw.max(1e-6);
                let p_b = (b_ug * b_ug) * INV_8PI_UG2;
                let beta = (p_th / p_b.max(1e-36)).clamp(1e-6, 1e10);
                let betaw = beta * w;
                if w.is_finite() && betaw.is_finite() {
                    *acc_num += betaw;
                    *acc_den += w;
                }
            }
        }
        VoronoiField::ComptonY => {
            let ne = snapshot.electron_density(cid);
            let t = snapshot.temp_k[cid] as f64;
            if ne.is_finite() && ne > 0.0 && t.is_finite() && t > 0.0 {
                let contrib = COMPTON_Y_PREFACTOR * ne * t * dl_kpc;
                if contrib.is_finite() {
                    *acc_num += contrib;
                }
            }
        }
        VoronoiField::Ksz => {
            let ne = snapshot.electron_density(cid);
            let vx = snapshot.vx_kms[cid] as f64;
            let vy = snapshot.vy_kms[cid] as f64;
            let vz = snapshot.vz_kms[cid] as f64;
            if ne.is_finite() && ne > 0.0 && vx.is_finite() && vy.is_finite() && vz.is_finite() {
                let v_los = vx * dir[0] + vy * dir[1] + vz * dir[2];
                let contrib = KSZ_PREFACTOR * ne * v_los * dl_kpc;
                if contrib.is_finite() {
                    *acc_num += contrib;
                }
            }
        }
        VoronoiField::H2 => {
            let t_raw = snapshot.temp_k[cid] as f64;
            let z_raw = snapshot.metallicity_zsun[cid] as f64;
            let x_hi = snapshot.neutral_fraction(cid);
            if nh > 0.0 && t_raw.is_finite() && z_raw.is_finite() && x_hi.is_finite() {
                let t = t_raw.max(10.0);
                let z = z_raw.max(1e-4);
                let n_h2 = crate::hih2::cell_n_h2_cm3_br06(nh, t, x_hi, z, snapshot.meta.redshift);
                if n_h2.is_finite() && n_h2 > 0.0 {
                    let contrib = n_h2 * (dl_kpc * KPC_TO_CM);
                    if contrib.is_finite() {
                        *acc_num += contrib;
                    }
                }
            }
        }
        VoronoiField::Sfr => {
            let sfr_dens = crate::hih2::cell_sfr_density_msun_yr_kpc3(snapshot, cid);
            if sfr_dens.is_finite() && sfr_dens > 0.0 {
                let contrib = sfr_dens * dl_kpc;
                if contrib.is_finite() {
                    *acc_num += contrib;
                }
            }
        }
        VoronoiField::SliceDensity | VoronoiField::SliceTemp => {}
    }
}

#[inline]
fn sanitize_hsml(h: f32) -> f32 {
    if h.is_finite() && h >= 0.0 {
        h
    } else {
        0.0
    }
}

#[inline]
fn coords_finite_f32(lx: f64, ly: f64, lz: f64) -> bool {
    lx.is_finite()
        && ly.is_finite()
        && lz.is_finite()
        && (lx as f32).is_finite()
        && (ly as f32).is_finite()
        && (lz as f32).is_finite()
}

#[inline]
fn periodic_disp(pos: [f64; 3], target: [f64; 3], period: Option<f64>) -> [f64; 3] {
    if let Some(l) = period {
        if pos.iter().all(|v| v.is_finite()) && target.iter().all(|v| v.is_finite()) {
            crate::io::multifile::periodic_displacement(pos, target, l)
        } else {
            [f64::NAN; 3]
        }
    } else {
        [pos[0] - target[0], pos[1] - target[1], pos[2] - target[2]]
    }
}

fn periodic_domain_origin(
    snapshot: &GasSnapshot,
    data_min_world: [f64; 3],
    data_max_world: [f64; 3],
    l: f64,
) -> [f64; 3] {
    let tol = 0.05 * l;
    let in_zero_to_l = (0..3).all(|a| {
        data_min_world[a].is_finite()
            && data_max_world[a].is_finite()
            && data_min_world[a] >= -tol
            && data_max_world[a] <= l + tol
    });
    let has_negative_interior = (0..3).any(|a| data_min_world[a] < -1e-3);
    let has_upper_half = (0..3).any(|a| data_max_world[a] > 0.5 * l + 1e-3);
    if in_zero_to_l && (!has_negative_interior || has_upper_half) {
        return [0.0, 0.0, 0.0];
    }
    let in_centered = (0..3).all(|a| {
        data_min_world[a].is_finite()
            && data_max_world[a].is_finite()
            && data_min_world[a] >= -0.5 * l - tol
            && data_max_world[a] <= 0.5 * l + tol
    });
    if in_centered {
        return [-0.5 * l, -0.5 * l, -0.5 * l];
    }
    let c = snapshot.meta.center_kpc;
    if c.iter().all(|v| v.is_finite()) {
        [c[0] - 0.5 * l, c[1] - 0.5 * l, c[2] - 0.5 * l]
    } else {
        [0.0, 0.0, 0.0]
    }
}

#[inline]
fn try_ray_point_f32(origin: [f64; 3], dir: [f64; 3], s: f64) -> Option<[f32; 3]> {
    let x = origin[0] + dir[0] * s;
    let y = origin[1] + dir[1] * s;
    let z = origin[2] + dir[2] * s;
    coords_finite_f32(x, y, z).then_some([x as f32, y as f32, z as f32])
}

#[inline]
fn f32_to_f64_3(v: [f32; 3]) -> [f64; 3] {
    [v[0] as f64, v[1] as f64, v[2] as f64]
}

#[inline]
fn bisector_intersection(
    origin: [f64; 3],
    dir: [f64; 3],
    ri: [f64; 3],
    rj: [f64; 3],
) -> Option<f64> {
    let dr0 = rj[0] - ri[0];
    let dr1 = rj[1] - ri[1];
    let dr2 = rj[2] - ri[2];
    let dr_sq = dr0 * dr0 + dr1 * dr1 + dr2 * dr2;
    if !dr_sq.is_finite() || dr_sq <= 1e-30 {
        return None;
    }
    let denom = dir[0] * dr0 + dir[1] * dr1 + dir[2] * dr2;
    if !denom.is_finite() || denom <= 0.0 || denom * denom <= 1e-24 * dr_sq {
        return None;
    }
    let mid0 = 0.5 * (ri[0] + rj[0]) - origin[0];
    let mid1 = 0.5 * (ri[1] + rj[1]) - origin[1];
    let mid2 = 0.5 * (ri[2] + rj[2]) - origin[2];
    let numer = mid0 * dr0 + mid1 * dr1 + mid2 * dr2;
    let t = numer / denom;
    t.is_finite().then_some(t)
}

#[inline]
pub(crate) fn intersect_aabb(
    origin: [f64; 3],
    dir: [f64; 3],
    bmin: [f64; 3],
    bmax: [f64; 3],
) -> Option<(f64, f64)> {
    if !origin.iter().all(|v| v.is_finite())
        || !dir.iter().all(|v| v.is_finite())
        || !bmin.iter().all(|v| v.is_finite())
        || !bmax.iter().all(|v| v.is_finite())
    {
        return None;
    }
    let mut t_min = f64::NEG_INFINITY;
    let mut t_max = f64::INFINITY;
    for a in 0..3 {
        if dir[a].abs() < 1e-15 {
            if origin[a] < bmin[a] || origin[a] > bmax[a] {
                return None;
            }
        } else {
            let inv_d = 1.0 / dir[a];
            let mut t0 = (bmin[a] - origin[a]) * inv_d;
            let mut t1 = (bmax[a] - origin[a]) * inv_d;
            if !t0.is_finite() || !t1.is_finite() {
                return None;
            }
            if t0 > t1 {
                std::mem::swap(&mut t0, &mut t1);
            }
            if t0 > t_min {
                t_min = t0;
            }
            if t1 < t_max {
                t_max = t1;
            }
            if t_max <= t_min {
                return None;
            }
        }
    }
    let t_near = t_min.max(0.0);
    if !t_near.is_finite() || !t_max.is_finite() || t_max <= t_near {
        return None;
    }
    Some((t_near, t_max))
}

fn compute_full_snapshot_aabb(
    snapshot: &GasSnapshot,
    origin_kpc: [f64; 3],
    data_min: [f64; 3],
    data_max: [f64; 3],
) -> ([f64; 3], [f64; 3]) {
    if snapshot.meta.view_extent_kpc().is_finite() && snapshot.meta.view_extent_kpc() > 0.0 {
        let half = 0.5 * snapshot.meta.view_extent_kpc();
        // Standard CGS1/HDF5 bridge snapshots already subtract the galaxy center so gas cells live
        // around [0, 0, 0] while `meta.center_kpc` records the original cosmological box coordinate.
        // Delegate to `effective_center_kpc()` so we never stretch the ray-clipping AABB out to
        // 10-50 Mpc cosmological coordinates.
        let box_center = snapshot.effective_center_kpc();
        let centered_at_origin = box_center[0].abs() < 1.0e-9
            && box_center[1].abs() < 1.0e-9
            && box_center[2].abs() < 1.0e-9;
        let box_min = [
            box_center[0] - half - origin_kpc[0],
            box_center[1] - half - origin_kpc[1],
            box_center[2] - half - origin_kpc[2],
        ];
        let box_max = [
            box_center[0] + half - origin_kpc[0],
            box_center[1] + half - origin_kpc[1],
            box_center[2] + half - origin_kpc[2],
        ];
        if centered_at_origin {
            // Exact [-half, +half]^3 box matching local_viz L0 & raymarch.js slab(o, d, uHalf.x)
            if box_min.iter().all(|v| v.is_finite()) && box_max.iter().all(|v| v.is_finite()) {
                return (box_min, box_max);
            }
        } else {
            // Honor the exact simulation box when it encloses the cells; otherwise expand minimally.
            let aabb_min = [
                box_min[0].min(data_min[0]),
                box_min[1].min(data_min[1]),
                box_min[2].min(data_min[2]),
            ];
            let aabb_max = [
                box_max[0].max(data_max[0]),
                box_max[1].max(data_max[1]),
                box_max[2].max(data_max[2]),
            ];
            if aabb_min.iter().all(|v| v.is_finite()) && aabb_max.iter().all(|v| v.is_finite()) {
                return (aabb_min, aabb_max);
            }
        }
    }

    let pad = 1e-3;
    (
        [data_min[0] - pad, data_min[1] - pad, data_min[2] - pad],
        [data_max[0] + pad, data_max[1] + pad, data_max[2] + pad],
    )
}

#[inline]
fn is_cancelled(cancel_token: Option<&AtomicU64>, seq: u64) -> bool {
    match cancel_token {
        Some(tok) => tok.load(Ordering::Relaxed) > seq,
        None => false,
    }
}

use crate::math_util::{cross3, norm3};

#[inline]
fn combine_welford(a: (u64, f64, f64), b: (u64, f64, f64)) -> (u64, f64, f64) {
    let (na, ma, m2a) = a;
    let (nb, mb, m2b) = b;
    if na == 0 {
        return b;
    }
    if nb == 0 {
        return a;
    }
    let n = na + nb;
    let delta = mb - ma;
    let nf = n as f64;
    let mean = ma + delta * (nb as f64 / nf);
    let m2 = m2a + m2b + delta * delta * ((na as f64) * (nb as f64) / nf);
    (n, mean, m2)
}

/// Compute `(vmin, vmax, sigma_clip_vmin, sigma_clip_vmax)` over finite scalar pixels
/// via fast $O(N)$ iterative $3\sigma$ clipping fused into 3 parallel Welford/Chan passes.
fn compute_frame_stats(values: &[f32]) -> (f32, f32, f32, f32) {
    const PAR_THRESHOLD: usize = 32_768;
    const CHUNK: usize = 16_384;

    let (vmin, vmax, count, mut mean, m2) = if values.len() >= PAR_THRESHOLD {
        values
            .par_chunks(CHUNK)
            .map(|chunk| {
                let mut mn = f32::INFINITY;
                let mut mx = f32::NEG_INFINITY;
                let mut n = 0u64;
                let mut mu = 0.0_f64;
                let mut m2 = 0.0_f64;
                for &v in chunk {
                    if v.is_finite() {
                        if v < mn {
                            mn = v;
                        }
                        if v > mx {
                            mx = v;
                        }
                        let x = v as f64;
                        n += 1;
                        let delta = x - mu;
                        mu += delta / (n as f64);
                        let delta2 = x - mu;
                        m2 += delta * delta2;
                    }
                }
                (mn, mx, n, mu, m2)
            })
            .reduce(
                || (f32::INFINITY, f32::NEG_INFINITY, 0u64, 0.0_f64, 0.0_f64),
                |a, b| {
                    let (n, mu, m2) = combine_welford((a.2, a.3, a.4), (b.2, b.3, b.4));
                    (a.0.min(b.0), a.1.max(b.1), n, mu, m2)
                },
            )
    } else {
        let mut mn = f32::INFINITY;
        let mut mx = f32::NEG_INFINITY;
        let mut n = 0u64;
        let mut mu = 0.0_f64;
        let mut m2 = 0.0_f64;
        for &v in values {
            if v.is_finite() {
                if v < mn {
                    mn = v;
                }
                if v > mx {
                    mx = v;
                }
                let x = v as f64;
                n += 1;
                let delta = x - mu;
                mu += delta / (n as f64);
                let delta2 = x - mu;
                m2 += delta * delta2;
            }
        }
        (mn, mx, n, mu, m2)
    };

    if count == 0 || !vmin.is_finite() || !vmax.is_finite() || !m2.is_finite() {
        return (0.0, 1.0, 0.0, 1.0);
    }

    let mut sigma = (m2 / (count as f64)).max(0.0).sqrt();
    if !sigma.is_finite() {
        return (vmin, vmax, vmin, vmax);
    }

    // Two iterations of 3-sigma clipping for robust display stretch (1 fused pass each)
    for _ in 0..2 {
        if sigma <= 1e-7 {
            break;
        }
        let lo = mean - 3.0 * sigma;
        let hi = mean + 3.0 * sigma;
        let (c_cnt, new_mean, c_m2) = if values.len() >= PAR_THRESHOLD {
            values
                .par_chunks(CHUNK)
                .map(|chunk| {
                    let mut n = 0u64;
                    let mut mu = 0.0_f64;
                    let mut m2 = 0.0_f64;
                    for &v in chunk {
                        if v.is_finite() {
                            let x = v as f64;
                            if x >= lo && x <= hi {
                                n += 1;
                                let delta = x - mu;
                                mu += delta / (n as f64);
                                let delta2 = x - mu;
                                m2 += delta * delta2;
                            }
                        }
                    }
                    (n, mu, m2)
                })
                .reduce(|| (0u64, 0.0_f64, 0.0_f64), combine_welford)
        } else {
            let mut n = 0u64;
            let mut mu = 0.0_f64;
            let mut m2 = 0.0_f64;
            for &v in values {
                if v.is_finite() {
                    let x = v as f64;
                    if x >= lo && x <= hi {
                        n += 1;
                        let delta = x - mu;
                        mu += delta / (n as f64);
                        let delta2 = x - mu;
                        m2 += delta * delta2;
                    }
                }
            }
            (n, mu, m2)
        };
        if c_cnt == 0 || !c_m2.is_finite() || !new_mean.is_finite() {
            break;
        }
        mean = new_mean;
        sigma = (c_m2 / (c_cnt as f64)).max(0.0).sqrt();
        if !sigma.is_finite() {
            return (vmin, vmax, vmin, vmax);
        }
    }

    if sigma <= 1e-6 {
        return (vmin, vmax, vmin, vmax);
    }

    let sc_min = ((mean - 2.5 * sigma) as f32).clamp(vmin, vmax);
    let sc_max = ((mean + 3.0 * sigma) as f32).clamp(sc_min, vmax);
    (vmin, vmax, sc_min, sc_max)
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::GasSnapshot;

    #[test]
    fn test_voronoi_h2_uses_cloudy_neutral_fraction_when_xhi_missing() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        let n = snap.len();
        snap.nh_cm3[0] = 50.0;
        snap.temp_k[0] = 100.0;
        snap.metallicity_zsun[0] = 1.0;
        snap.meta.redshift = 0.0;
        snap.x_hi = vec![0.0; n];

        let f_hi = snap.neutral_fraction(0);
        assert!(f_hi > 0.5, "expected cool dense cell to be mostly neutral, got {f_hi}");

        let dl_kpc = 1.0;
        let mut acc_num = 0.0;
        let mut acc_den = 0.0;
        accumulate_segment(
            &snap,
            0,
            dl_kpc,
            [0.0, 0.0, 1.0],
            VoronoiField::H2,
            &mut acc_num,
            &mut acc_den,
        );
        let expected_n_h2 =
            crate::hih2::cell_n_h2_cm3_br06(50.0, 100.0, f_hi, 1.0, 0.0);
        assert!(expected_n_h2 > 0.0);
        assert!(
            ((acc_num / (expected_n_h2 * dl_kpc * KPC_TO_CM)) - 1.0).abs() < 1.0e-9,
            "Voronoi H2 accumulation {} vs expected {}",
            acc_num,
            expected_n_h2 * dl_kpc * KPC_TO_CM
        );

        // Also verify empty x_hi vector matches
        snap.x_hi.clear();
        let mut acc_num_empty = 0.0;
        let mut acc_den_empty = 0.0;
        accumulate_segment(
            &snap,
            0,
            dl_kpc,
            [0.0, 0.0, 1.0],
            VoronoiField::H2,
            &mut acc_num_empty,
            &mut acc_den_empty,
        );
        assert!((acc_num_empty - acc_num).abs() < 1.0e-9);
    }

    #[test]
    fn test_local_voronoi_index_zoomed_parallel_equivalence() {
        // n = 20_000 >= 16_384 exercises the Rayon parallel zoomed-cache-miss path
        let n = 20_000usize;
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(n)).unwrap();
        let mut state = 0x1234_5678_9abc_def0_u64;
        let mut next_f32 = || -> f32 {
            state = state
                .wrapping_mul(6364136223846793005)
                .wrapping_add(1442695040888963407);
            ((state >> 40) as f32) / ((1u64 << 24) as f32)
        };
        for i in 0..n {
            snap.x_kpc[i] = (next_f32() - 0.5) * 400.0;
            snap.y_kpc[i] = (next_f32() - 0.5) * 400.0;
            snap.z_kpc[i] = (next_f32() - 0.5) * 400.0;
            snap.hsml_kpc[i] = 0.5 + next_f32() * 6.0;
        }

        // Case 1: populated zoomed region
        let target = [15.25, -22.75, 8.5];
        let h = 25.0_f64;
        let idx = LocalVoronoiIndex::build(&snap, target, Some(h));

        let mut ref_region_max = 0.0_f64;
        for i in 0..n {
            let lx = snap.x_kpc[i] as f64 - target[0];
            let ly = snap.y_kpc[i] as f64 - target[1];
            let lz = snap.z_kpc[i] as f64 - target[2];
            if lx.abs() <= h && ly.abs() <= h && lz.abs() <= h {
                let hi = snap.hsml_kpc[i] as f64;
                if hi.is_finite() && hi > ref_region_max {
                    ref_region_max = hi;
                }
            }
        }
        let select_bound = h + (ref_region_max * 2.5).max(h * 0.35);
        let mut ref_pos = Vec::new();
        let mut ref_hsml = Vec::new();
        let mut ref_ids = Vec::new();
        let mut ref_max_hsml = 0.0_f32;
        for i in 0..n {
            let lx = snap.x_kpc[i] as f64 - target[0];
            let ly = snap.y_kpc[i] as f64 - target[1];
            let lz = snap.z_kpc[i] as f64 - target[2];
            if lx.abs() <= select_bound && ly.abs() <= select_bound && lz.abs() <= select_bound {
                let hs = snap.hsml_kpc[i];
                if hs > ref_max_hsml {
                    ref_max_hsml = hs;
                }
                ref_pos.push([lx as f32, ly as f32, lz as f32]);
                ref_hsml.push(hs);
                ref_ids.push(i as u32);
            }
        }

        assert_eq!(idx.num_cells, ref_ids.len());
        assert_eq!(idx.cell_ids.as_deref(), Some(ref_ids.as_slice()));
        assert_eq!(idx.local_hsml, ref_hsml);
        assert_eq!(idx.local_positions, ref_pos);
        assert!((idx.max_hsml_kpc as f64 - ref_max_hsml as f64).abs() < 1e-11);

        // Case 2: empty zoomed region (nearest-cell parallel fallback)
        let far_target = [5000.0, 5000.0, 5000.0];
        let far_idx = LocalVoronoiIndex::build(&snap, far_target, Some(0.1));
        let mut best_i = 0usize;
        let mut best_d2 = f64::INFINITY;
        for i in 0..n {
            let lx = snap.x_kpc[i] as f64 - far_target[0];
            let ly = snap.y_kpc[i] as f64 - far_target[1];
            let lz = snap.z_kpc[i] as f64 - far_target[2];
            let d2 = lx * lx + ly * ly + lz * lz;
            if d2 < best_d2 {
                best_d2 = d2;
                best_i = i;
            }
        }
        assert_eq!(far_idx.num_cells, 1);
        assert_eq!(far_idx.cell_id(0), best_i);
    }

    #[test]
    fn test_intersect_aabb_and_trace_reject_nan_origin() {
        let bmin = [-10.0, -10.0, -10.0];
        let bmax = [10.0, 10.0, 10.0];
        assert_eq!(
            intersect_aabb([f64::NAN, 0.0, 0.0], [1.0, 0.0, 0.0], bmin, bmax),
            None
        );
        assert_eq!(
            intersect_aabb([0.0, 0.0, 0.0], [f64::NAN, 1.0, 0.0], bmin, bmax),
            None
        );
        assert_eq!(
            intersect_aabb([f64::INFINITY, 0.0, 0.0], [1.0, 0.0, 0.0], bmin, bmax),
            None
        );

        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], Some(50.0));
        let (val, visited) = trace_voronoi_bisector_accum(
            &idx,
            &snap,
            [f64::NAN, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            f64::NAN,
            f64::INFINITY,
            VoronoiField::ColumnDensityNh,
        );
        assert!(val.is_nan());
        assert_eq!(visited, 0);
    }

    #[test]
    fn test_render_voronoi_frame_sanitizes_nan_depth_and_clamps_dimensions() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], Some(50.0));
        let cam = VoronoiCamera {
            eye_kpc: [0.0, 0.0, 80.0],
            target_kpc: [0.0, 0.0, 0.0],
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho: false,
            ortho_half_height_kpc: 50.0,
            width: 16,
            height: 16,
            depth_start_frac: f64::NAN,
            depth_end_frac: f64::NAN,
            field: VoronoiField::ColumnDensityNh,
        };

        let frame = render_voronoi_frame(&idx, &snap, &cam, 1, None, 0)
            .expect("NaN depth_start_frac/depth_end_frac must sanitize instead of panicking");
        assert_eq!(frame.width, 16);
        assert_eq!(frame.height, 16);
        assert_eq!(frame.values.len(), 256);

        // Huge caller-controlled dimensions must clamp safely rather than overflowing or OOMing
        let huge_cam = VoronoiCamera {
            eye_kpc: [f64::NAN, 0.0, 80.0],
            width: usize::MAX,
            height: usize::MAX,
            ..cam
        };
        // Use pass_stride = 256 so the clamped 4096x4096 frame renders as a fast 16x16 pass
        let huge_frame = render_voronoi_frame(&idx, &snap, &huge_cam, 256, None, 0)
            .expect("clamped huge dimensions must not overflow or panic");
        assert_eq!(huge_frame.width, 16);
        assert_eq!(huge_frame.height, 16);
        assert_eq!(huge_frame.values.len(), 256);
    }

    #[test]
    fn test_build_from_f64_coords_parallel_and_identity_cell_ids_parity() {
        let n = 20_000usize;
        let target = [25_000.0, -12_000.0, 8_000.0];
        let mut coords = Vec::with_capacity(n);
        let mut hsml = Vec::with_capacity(n);
        for i in 0..n {
            let t = i as f64;
            coords.push([
                target[0] + (t * 0.13).sin() * 60.0,
                target[1] + (t * 0.29).cos() * 60.0,
                target[2] + (t * 0.07).sin() * 60.0,
            ]);
            hsml.push(0.5 + (i % 17) as f32 * 0.25);
        }

        // Full snapshot: identity `cell_ids: None`
        let full = LocalVoronoiIndex::build_from_f64_coords(&coords, &hsml, target, None);
        assert_eq!(full.num_cells, n);
        assert!(full.cell_ids.is_none());
        assert_eq!(full.cell_id(12_345), 12_345);
        let (nearest_id, dist) = full.nearest_snapshot_cell(coords[777]).unwrap();
        assert_eq!(nearest_id, 777);
        assert!(dist < 1e-4);

        // Zoom box: parallel count + prefix sum + fill preserves ascending cell IDs
        let zoom = LocalVoronoiIndex::build_from_f64_coords(&coords, &hsml, target, Some(20.0));
        assert!(zoom.num_cells > 0 && zoom.num_cells < n);
        let ids = zoom.cell_ids.as_ref().expect("zoom box stores cell_ids");
        assert!(ids.windows(2).all(|w| w[0] < w[1]));
    }

    #[test]
    fn test_compute_frame_stats_parallel_welford_parity() {
        let n = 65_536usize;
        let mut values = Vec::with_capacity(n);
        for i in 0..n {
            if i % 997 == 0 {
                values.push(f32::NAN);
            } else if i % 4093 == 0 {
                values.push(150.0); // outlier to exercise 3-sigma clipping
            } else {
                values.push(10.0 + ((i as f32) * 0.017).sin() * 2.5 + ((i % 29) as f32) * 0.05);
            }
        }
        let (vmin, vmax, sc_min, sc_max) = compute_frame_stats(&values);

        // Reference 6-pass sequential computation
        let mut r_min = f32::INFINITY;
        let mut r_max = f32::NEG_INFINITY;
        let mut sum = 0.0_f64;
        let mut cnt = 0u64;
        for &v in &values {
            if v.is_finite() {
                r_min = r_min.min(v);
                r_max = r_max.max(v);
                sum += v as f64;
                cnt += 1;
            }
        }
        let mut mean = sum / cnt as f64;
        let mut var = 0.0_f64;
        for &v in &values {
            if v.is_finite() {
                let d = v as f64 - mean;
                var += d * d;
            }
        }
        let mut sigma = (var / cnt as f64).sqrt();
        for _ in 0..2 {
            let lo = mean - 3.0 * sigma;
            let hi = mean + 3.0 * sigma;
            let (mut cs, mut cc) = (0.0_f64, 0u64);
            for &v in &values {
                if v.is_finite() && (v as f64) >= lo && (v as f64) <= hi {
                    cs += v as f64;
                    cc += 1;
                }
            }
            let nm = cs / cc as f64;
            let mut cv = 0.0_f64;
            for &v in &values {
                if v.is_finite() && (v as f64) >= lo && (v as f64) <= hi {
                    let d = v as f64 - nm;
                    cv += d * d;
                }
            }
            mean = nm;
            sigma = (cv / cc as f64).sqrt();
        }
        let r_sc_min = ((mean - 2.5 * sigma) as f32).clamp(r_min, r_max);
        let r_sc_max = ((mean + 3.0 * sigma) as f32).clamp(r_sc_min, r_max);

        assert_eq!(vmin.to_bits(), r_min.to_bits());
        assert_eq!(vmax.to_bits(), r_max.to_bits());
        assert!((sc_min - r_sc_min).abs() <= 1e-5);
        assert!((sc_max - r_sc_max).abs() <= 1e-5);
    }

    #[test]
    fn test_local_voronoi_index_with_world_bounds() {
        let snap = GasSnapshot::generate_synthetic_cgm(64, 11);
        let idx = LocalVoronoiIndex::build(&snap, [10.0, -5.0, 2.0], None)
            .with_world_bounds([0.0, -20.0, -10.0], [30.0, 15.0, 22.0]);
        assert_eq!(idx.aabb_min_local, [-10.0, -15.0, -12.0]);
        assert_eq!(idx.aabb_max_local, [20.0, 20.0, 20.0]);
    }

    #[test]
    fn voronoi_render_wave103c_golden_parity() {
        // 1. Verify zero-sqrt bisector_intersection matches sqrt reference to <= 1e-12.
        let origin = [-12.5, 4.2, -30.0];
        let dir_raw = [0.25, -0.15, 0.9565563234854495];
        let dir_len = norm3(dir_raw);
        let dir = [dir_raw[0] / dir_len, dir_raw[1] / dir_len, dir_raw[2] / dir_len];
        for i in 0..32usize {
            let f = i as f64;
            let ri = [(f * 1.3).sin() * 10.0, (f * 2.1).cos() * 10.0, -5.0 + f * 0.4];
            let rj = [ri[0] + 0.5 + (f * 0.7).cos(), ri[1] - 0.3, ri[2] + 1.8];
            let got = bisector_intersection(origin, dir, ri, rj);
            let dr = [rj[0] - ri[0], rj[1] - ri[1], rj[2] - ri[2]];
            let dr_len = (dr[0] * dr[0] + dr[1] * dr[1] + dr[2] * dr[2]).sqrt();
            let denom = dir[0] * dr[0] + dir[1] * dr[1] + dir[2] * dr[2];
            let exp = if dr_len <= 1e-15 || denom <= 1e-12 * dr_len {
                None
            } else {
                let mid = [
                    0.5 * (ri[0] + rj[0]) - origin[0],
                    0.5 * (ri[1] + rj[1]) - origin[1],
                    0.5 * (ri[2] + rj[2]) - origin[2],
                ];
                Some((mid[0] * dr[0] + mid[1] * dr[1] + mid[2] * dr[2]) / denom)
            };
            match (got, exp) {
                (Some(a), Some(b)) => assert!((a - b).abs() <= 1e-12 * b.abs().max(1.0)),
                (None, None) => {}
                _ => panic!("bisector mismatch at i={i}: {got:?} vs {exp:?}"),
            }
        }

        // 2. Verify hoisted prefactors in accumulate_segment match exact formulas to <= 1e-12.
        let snap = GasSnapshot::generate_synthetic_cgm(32, 103);
        let dl_kpc = 2.75_f64;
        let dl_cm = dl_kpc * KPC_TO_CM;
        for field in [
            VoronoiField::ColumnDensityNh,
            VoronoiField::MassWeightedTemp,
            VoronoiField::MassWeightedMetallicity,
            VoronoiField::Bmag,
            VoronoiField::PlasmaBeta,
            VoronoiField::ComptonY,
            VoronoiField::Ksz,
        ] {
            let (mut num, mut den) = (0.0_f64, 0.0_f64);
            let (mut r_num, mut r_den) = (0.0_f64, 0.0_f64);
            for cid in 0..snap.len() {
                accumulate_segment(&snap, cid, dl_kpc, dir, field, &mut num, &mut den);
                let nh = (snap.nh_cm3[cid] as f64).max(0.0);
                match field {
                    VoronoiField::ColumnDensityNh => r_num += nh * dl_cm,
                    VoronoiField::MassWeightedTemp => {
                        let w = nh * dl_cm;
                        r_num += (snap.temp_k[cid] as f64).max(0.0) * w;
                        r_den += w;
                    }
                    VoronoiField::MassWeightedMetallicity => {
                        let w = nh * dl_cm;
                        r_num += (snap.metallicity_zsun[cid] as f64).max(0.0) * w;
                        r_den += w;
                    }
                    VoronoiField::Bmag => {
                        let w = nh * dl_cm;
                        r_num += snap.b_mag_ug(cid).max(1e-6) * w;
                        r_den += w;
                    }
                    VoronoiField::PlasmaBeta => {
                        let w = nh * dl_cm;
                        let ne = snap.electron_density(cid);
                        let p_th = (1.0789 * nh + ne) * K_B_ERG_K * (snap.temp_k[cid] as f64).max(10.0);
                        let b_g = snap.b_mag_ug(cid).max(1e-6) * 1e-6;
                        let p_b = (b_g * b_g) / (8.0 * std::f64::consts::PI);
                        r_num += (p_th / p_b.max(1e-36)).clamp(1e-6, 1e10) * w;
                        r_den += w;
                    }
                    VoronoiField::ComptonY => {
                        let ne = snap.electron_density(cid);
                        r_num += (SIGMA_T_CM2 / ME_C2_ERG)
                            * ne
                            * K_B_ERG_K
                            * (snap.temp_k[cid] as f64).max(0.0)
                            * dl_cm;
                    }
                    VoronoiField::Ksz => {
                        let ne = snap.electron_density(cid);
                        let v_los = (snap.vx_kms[cid] as f64) * dir[0]
                            + (snap.vy_kms[cid] as f64) * dir[1]
                            + (snap.vz_kms[cid] as f64) * dir[2];
                        r_num += -(SIGMA_T_CM2 / C_CMS)
                            * ne
                            * (v_los * 1.0e5)
                            * dl_cm
                            * T_CMB_K
                            * 1.0e6;
                    }
                    _ => {}
                }
            }
            if r_den > 0.0 {
                let got_ratio = num / den;
                let exp_ratio = r_num / r_den;
                assert!(
                    (got_ratio - exp_ratio).abs() <= 1e-12 * exp_ratio.abs().max(1.0),
                    "{field:?}: {got_ratio} vs {exp_ratio}"
                );
            } else {
                assert!(
                    (num - r_num).abs() <= 1e-12 * r_num.abs().max(1e-30),
                    "{field:?}: {num} vs {r_num}"
                );
            }
        }
    }

    #[test]
    fn test_trace_voronoi_bisector_over_16_nested_cells_no_truncation() {
        // 24 seeds along x with exponentially shrinking spacing toward x = 0 so a large initial
        // hsml on cell 0 jumps across >16 intermediate cells in one probe.
        let n_cells = 24usize;
        let mut x = Vec::with_capacity(n_cells);
        let mut hsml = Vec::with_capacity(n_cells);
        let mut nh = Vec::with_capacity(n_cells);
        // Cell 0 at x = 0.0 with large hsml = 50.0 so the initial forward probe jumps near t_exit.
        x.push(0.0_f32);
        hsml.push(50.0_f32);
        nh.push(1.0_f32);
        // 23 nested cells from x = 0.2 up to x = 40.0 with increasing spacing so probing from x=0
        // to x=40 hits cell 23 first and must walk backwards through >16 intermediate cells.
        for k in 1..n_cells {
            let frac = (k as f64) / ((n_cells - 1) as f64);
            let xk = (0.2 + 39.8 * frac * frac * frac) as f32;
            x.push(xk);
            hsml.push(0.05_f32);
            nh.push((k + 1) as f32);
        }

        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(n_cells)).unwrap();
        snap.meta.periodic = false;
        snap.x_kpc = x;
        snap.y_kpc = vec![0.0; n_cells];
        snap.z_kpc = vec![0.0; n_cells];
        snap.hsml_kpc = hsml;
        snap.nh_cm3 = nh;
        snap.temp_k = vec![1e4; n_cells];
        snap.metallicity_zsun = vec![1.0; n_cells];
        snap.vx_kms = vec![0.0; n_cells];
        snap.vy_kms = vec![0.0; n_cells];
        snap.vz_kms = vec![0.0; n_cells];
        snap.mass_msun = vec![1e5; n_cells];
        snap.x_hi = vec![0.5; n_cells];

        let index = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], None);
        let (log_nh, visited) = trace_voronoi_bisector_accum(
            &index,
            &snap,
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            0.0,
            40.0,
            VoronoiField::ColumnDensityNh,
        );
        assert!(
            visited >= n_cells as u64,
            "expected all {n_cells} cells along chord to be visited without >16 truncation, got {visited}"
        );
        // Analytical 1D Voronoi column density along [0, 40]:
        let mut expected_nh_kpc = 0.0_f64;
        for k in 0..n_cells {
            let left = if k == 0 {
                0.0
            } else {
                0.5 * (snap.x_kpc[k - 1] as f64 + snap.x_kpc[k] as f64)
            };
            let right = if k + 1 == n_cells {
                40.0
            } else {
                0.5 * (snap.x_kpc[k] as f64 + snap.x_kpc[k + 1] as f64)
            };
            expected_nh_kpc += (snap.nh_cm3[k] as f64) * (right - left);
        }
        let expected_log_nh = (expected_nh_kpc * KPC_TO_CM).log10() as f32;
        assert!(
            (log_nh - expected_log_nh).abs() < 1e-3,
            "column density mismatch (truncated ray?): got {log_nh}, expected {expected_log_nh}"
        );
    }

    #[test]
    fn test_periodic_voronoi_wrapping_and_full_box_aabb() {
        // Periodic [0, 100)^3 box with meta.center_kpc == [0,0,0] and a dense clump at x = 1.
        let coords: &[[f32; 3]] = &[
            [1.0, 50.0, 50.0],
            [25.0, 50.0, 50.0],
            [50.0, 50.0, 50.0],
            [75.0, 50.0, 50.0],
            [85.0, 50.0, 50.0],
        ];
        let nhs: &[f32] = &[100.0, 1e-3, 1e-3, 1e-3, 1e-3];
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(coords.len())).unwrap();
        snap.meta.periodic = true;
        snap.meta.box_size_kpc = 100.0;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];
        for (i, c) in coords.iter().enumerate() {
            snap.x_kpc[i] = c[0];
            snap.y_kpc[i] = c[1];
            snap.z_kpc[i] = c[2];
            snap.hsml_kpc[i] = 5.0;
            snap.nh_cm3[i] = nhs[i];
            snap.temp_k[i] = 1e4;
            snap.metallicity_zsun[i] = 1.0;
            snap.vx_kms[i] = 0.0;
            snap.vy_kms[i] = 0.0;
            snap.vz_kms[i] = 0.0;
            snap.mass_msun[i] = 1e5;
            snap.x_hi[i] = 0.5;
        }

        // 1. Full-snapshot index must anchor AABB at [0, 100]^3 (not shifted to centroid)
        //    and mirror cell 0 across x=100 so x=99.5 belongs to cell 0!
        let full_idx = LocalVoronoiIndex::build(&snap, [50.0, 50.0, 50.0], None);
        assert!(
            (full_idx.aabb_min_local[0] - (-50.0)).abs() < 1e-6
                && (full_idx.aabb_max_local[0] - 50.0).abs() < 1e-6,
            "periodic full-box AABB must be exact [0, 100]^3 around origin, got {:?}..{:?}",
            full_idx.aabb_min_local,
            full_idx.aabb_max_local
        );
        let (near_cid, near_dist) = full_idx
            .nearest_snapshot_cell([99.5, 50.0, 50.0])
            .expect("nearest cell near x=99.5");
        assert_eq!(
            near_cid, 0,
            "periodic mirror of clump at x=1 must own x=99.5 (dist 1.5 vs 14.5), got cell {near_cid} at dist {near_dist}"
        );
        assert!((near_dist - 1.5).abs() < 1e-3);

        // 2. Zoomed index centered on the periodic seam x = 0 (looking across x = 99 -> 1)
        //    must include the clump at x=1 and render high column density across the seam.
        let seam_idx = LocalVoronoiIndex::build(&snap, [0.0, 50.0, 50.0], Some(10.0));
        let cam = VoronoiCamera {
            eye_kpc: [-15.0, 50.0, 50.0],
            target_kpc: [0.0, 50.0, 50.0],
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho: true,
            ortho_half_height_kpc: 5.0,
            width: 8,
            height: 8,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
            field: VoronoiField::ColumnDensityNh,
        };
        let frame = render_voronoi_frame(&seam_idx, &snap, &cam, 1, None, 0)
            .expect("periodic seam frame");
        let center_px = frame.values[4 * 8 + 4];
        assert!(
            center_px.is_finite() && center_px > 23.0,
            "expected high-density clump at x=1 to dominate seam column across x=99->1, got {center_px}"
        );
    }

    #[test]
    fn test_voronoi_nonfinite_coords_hsml_velocities_and_nh_do_not_poison_frame() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(64)).unwrap();
        // Inject pathological cells: NaN velocity, Inf nh, Inf coord, Inf hsml
        snap.vx_kms[0] = f32::NAN;
        snap.nh_cm3[1] = f32::INFINITY;
        snap.x_kpc[2] = f32::INFINITY;
        snap.hsml_kpc[3] = f32::INFINITY;

        let idx = LocalVoronoiIndex::build(&snap, [0.0, 0.0, 0.0], None);
        assert!(!idx.is_empty());
        assert!(idx.aabb_min_local.iter().all(|v| v.is_finite()));
        assert!(idx.aabb_max_local.iter().all(|v| v.is_finite()));
        assert!(idx.max_hsml_kpc.is_finite());

        for field in [
            VoronoiField::ColumnDensityNh,
            VoronoiField::MassWeightedTemp,
            VoronoiField::Ksz,
        ] {
            let cam = VoronoiCamera {
                eye_kpc: [0.0, 0.0, 200.0],
                target_kpc: [0.0, 0.0, 0.0],
                up: [0.0, 1.0, 0.0],
                fov_deg: 45.0,
                ortho: true,
                ortho_half_height_kpc: 80.0,
                width: 16,
                height: 16,
                depth_start_frac: 0.0,
                depth_end_frac: 1.0,
                field,
            };
            let frame = render_voronoi_frame(&idx, &snap, &cam, 1, None, 0)
                .expect("frame should render");
            let finite_count = frame.values.iter().filter(|v| v.is_finite()).count();
            assert!(
                finite_count > 128,
                "{field:?}: non-finite particle inputs poisoned frame (only {finite_count}/256 finite)"
            );
        }
    }

    #[test]
    fn test_build_from_f64_coords_empty_zoom_box_nearest_cell_fallback() {
        let coords = vec![[100.0_f64, 0.0, 0.0], [200.0, 0.0, 0.0], [f64::NAN, 0.0, 0.0]];
        let hsml = vec![1.0_f32, 1.0, f32::INFINITY];
        let idx = LocalVoronoiIndex::build_from_f64_coords(&coords, &hsml, [0.0, 0.0, 0.0], Some(5.0));
        assert_eq!(idx.len(), 1, "empty zoom box should fall back to single nearest finite cell");
        let (cid, _) = idx.nearest_snapshot_cell([0.0, 0.0, 0.0]).unwrap();
        assert_eq!(cid, 0);
    }

    #[test]
    fn test_build_cancellable_aborts_when_token_advances() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(128)).unwrap();
        let tok = AtomicU64::new(5);
        assert!(LocalVoronoiIndex::build_cancellable(&snap, [0.0; 3], None, Some(&tok), 4).is_none());
        assert!(LocalVoronoiIndex::build_cancellable(&snap, [0.0; 3], None, Some(&tok), 5).is_some());
    }

    #[test]
    fn r8_voronoi_zero_dimensions_and_empty_inputs() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(32)).unwrap();
        let idx = LocalVoronoiIndex::build(&snap, [0.0; 3], Some(50.0));
        let base_cam = VoronoiCamera {
            eye_kpc: [0.0, 0.0, 80.0],
            target_kpc: [0.0, 0.0, 0.0],
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho: false,
            ortho_half_height_kpc: 50.0,
            width: 0,
            height: 0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
            field: VoronoiField::ColumnDensityNh,
        };

        let f00 = render_voronoi_frame(&idx, &snap, &base_cam, 1, None, 0).expect("0x0 frame");
        assert_eq!((f00.width, f00.height, f00.cells_visited), (0, 0, 0));
        assert!(f00.values.is_empty());
        assert!(f00.to_f32_le_bytes().is_empty());

        let f0h = render_voronoi_frame(
            &idx,
            &snap,
            &VoronoiCamera {
                width: 0,
                height: 16,
                ..base_cam.clone()
            },
            2,
            None,
            0,
        )
        .expect("0x16 frame");
        assert_eq!((f0h.width, f0h.height), (0, 8));
        assert!(f0h.values.is_empty());

        // pass_stride = 0 clamps to 1 without dividing by zero.
        let fw0 = render_voronoi_frame(
            &idx,
            &snap,
            &VoronoiCamera {
                width: 16,
                height: 0,
                ..base_cam.clone()
            },
            0,
            None,
            0,
        )
        .expect("16x0 stride-0 frame");
        assert_eq!((fw0.width, fw0.height, fw0.stride), (16, 0, 1));
        assert!(fw0.values.is_empty());

        // Empty snapshot and empty f64 coords.
        let mut empty_snap = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        empty_snap.x_kpc.clear();
        empty_snap.y_kpc.clear();
        empty_snap.z_kpc.clear();
        let empty_idx = LocalVoronoiIndex::build(&empty_snap, [0.0; 3], None);
        assert!(empty_idx.is_empty());
        assert_eq!(empty_idx.len(), 0);
        assert_eq!(empty_idx.nearest_snapshot_cell([0.0; 3]), None);
        let empty_f64 = LocalVoronoiIndex::build_from_f64_coords(&[], &[], [0.0; 3], Some(10.0));
        assert!(empty_f64.is_empty());

        let ef = render_voronoi_frame(
            &empty_idx,
            &empty_snap,
            &VoronoiCamera {
                width: 8,
                height: 8,
                ..base_cam
            },
            1,
            None,
            0,
        )
        .expect("empty snapshot frame");
        assert_eq!(ef.values.len(), 64);
        assert!(ef.values.iter().all(|v| v.is_nan()));
        assert_eq!((ef.vmin, ef.vmax, ef.cells_visited), (0.0, 1.0, 0));

        // Truncated snapshot columns & OOB cid in accumulate_segment never panic.
        let mut trunc_snap = snap.clone();
        trunc_snap.hsml_kpc.truncate(4);
        let trunc_idx = LocalVoronoiIndex::build(&trunc_snap, [0.0; 3], None);
        assert_eq!(trunc_idx.len(), 4);
        let (mut num, mut den) = (0.0_f64, 0.0_f64);
        accumulate_segment(
            &trunc_snap,
            999,
            1.0,
            [0.0, 0.0, 1.0],
            VoronoiField::ColumnDensityNh,
            &mut num,
            &mut den,
        );
        assert_eq!((num, den), (0.0, 0.0));

        assert_eq!(compute_frame_stats(&[]), (0.0, 1.0, 0.0, 1.0));
        assert_eq!(
            compute_frame_stats(&[f32::NAN, f32::INFINITY, f32::NEG_INFINITY]),
            (0.0, 1.0, 0.0, 1.0)
        );
    }

    #[test]
    fn r8_voronoi_nonfinite_camera_bounds_and_coords() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(32)).unwrap();

        // Non-finite target or half_extent yields empty index.
        assert!(LocalVoronoiIndex::build(&snap, [f64::NAN, 0.0, 0.0], None).is_empty());
        assert!(LocalVoronoiIndex::build(&snap, [0.0; 3], Some(f64::NAN)).is_empty());
        assert!(LocalVoronoiIndex::build(&snap, [0.0; 3], Some(f64::INFINITY)).is_empty());
        assert!(LocalVoronoiIndex::build(&snap, [0.0; 3], Some(f64::NEG_INFINITY)).is_empty());
        assert!(
            LocalVoronoiIndex::build_from_f64_coords(&[[0.0; 3]], &[1.0], [0.0; 3], Some(f64::NAN))
                .is_empty()
        );
        assert!(
            LocalVoronoiIndex::build_from_f64_coords(&[[0.0; 3]], &[1.0], [0.0; 3], Some(f64::INFINITY))
                .is_empty()
        );

        // Huge finite half_extent does not overflow select_bound into Inf/panic.
        let huge_ext = LocalVoronoiIndex::build(&snap, [0.0; 3], Some(1e308));
        assert!(!huge_ext.is_empty());

        // All non-finite / f32-overflowing coordinates produce an empty index.
        let bad_coords = [
            [f64::NAN, 0.0, 0.0],
            [f64::INFINITY, 0.0, 0.0],
            [1e40, 0.0, 0.0],
        ];
        let bad_hsml = [1.0_f32, 1.0, 1.0];
        assert!(LocalVoronoiIndex::build_from_f64_coords(&bad_coords, &bad_hsml, [0.0; 3], None).is_empty());
        assert!(LocalVoronoiIndex::build_from_f64_coords(&bad_coords, &bad_hsml, [0.0; 3], Some(10.0)).is_empty());

        // Non-finite with_world_bounds collapses cleanly to [0.0; 3].
        let idx = LocalVoronoiIndex::build(&snap, [0.0; 3], Some(50.0))
            .with_world_bounds([f64::NEG_INFINITY; 3], [f64::INFINITY; 3]);
        assert_eq!(idx.aabb_min_local, [0.0; 3]);
        assert_eq!(idx.aabb_max_local, [0.0; 3]);
        let slice_cam = VoronoiCamera {
            eye_kpc: [0.0, 0.0, 80.0],
            target_kpc: [0.0; 3],
            up: [0.0, 1.0, 0.0],
            fov_deg: 45.0,
            ortho: true,
            ortho_half_height_kpc: 50.0,
            width: 8,
            height: 8,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
            field: VoronoiField::SliceDensity,
        };
        let sf = render_voronoi_frame(&idx, &snap, &slice_cam, 1, None, 0).expect("zero AABB slice");
        assert!(sf.values.iter().all(|v| v.is_nan()));
        assert_eq!(sf.cells_visited, 0);

        // nearest_snapshot_cell rejects NaN/Inf and f32-overflowing queries.
        let valid_idx = LocalVoronoiIndex::build(&snap, [0.0; 3], Some(50.0));
        assert_eq!(valid_idx.nearest_snapshot_cell([f64::NAN, 0.0, 0.0]), None);
        assert_eq!(valid_idx.nearest_snapshot_cell([f64::INFINITY, 0.0, 0.0]), None);
        assert_eq!(valid_idx.nearest_snapshot_cell([1e40, 0.0, 0.0]), None);

        // Camera basis stays finite and orthonormal for extreme eye/target separation & NaN up.
        let bad_cam = VoronoiCamera {
            eye_kpc: [-1e308, 0.0, 0.0],
            target_kpc: [1e308, 0.0, 0.0],
            up: [f64::NAN, f64::INFINITY, 0.0],
            fov_deg: f64::NAN,
            ortho: true,
            ortho_half_height_kpc: 1e308,
            width: 8,
            height: 8,
            depth_start_frac: f64::INFINITY,
            depth_end_frac: f64::NEG_INFINITY,
            field: VoronoiField::ColumnDensityNh,
        };
        let (fwd, right, up, dist) = bad_cam.basis();
        assert!(fwd.iter().chain(&right).chain(&up).all(|v| v.is_finite()));
        assert!(dist.is_finite());
        let bad_frame = render_voronoi_frame(&valid_idx, &snap, &bad_cam, 1, None, 0)
            .expect("non-finite camera renders empty frame safely");
        assert!(bad_frame.values.iter().all(|v| v.is_nan()));
        assert!(bad_frame.vmin.is_finite() && bad_frame.vmax.is_finite());

        // bisector_intersection rejects identical, NaN, Inf, and overflowing points.
        assert_eq!(
            bisector_intersection([0.0; 3], [1.0, 0.0, 0.0], [1.0; 3], [1.0; 3]),
            None
        );
        assert_eq!(
            bisector_intersection([0.0; 3], [1.0, 0.0, 0.0], [0.0; 3], [1e200, 0.0, 0.0]),
            None
        );
        assert_eq!(
            bisector_intersection([f64::NAN, 0.0, 0.0], [1.0, 0.0, 0.0], [0.0; 3], [1.0, 0.0, 0.0]),
            None
        );
        let (ov_val, ov_vis) = trace_voronoi_bisector_accum(
            &valid_idx,
            &snap,
            [1e40, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            0.0,
            10.0,
            VoronoiField::ColumnDensityNh,
        );
        assert!(ov_val.is_nan());
        assert_eq!(ov_vis, 0);
    }

    #[test]
    fn r8_voronoi_nonfinite_densities_temps_and_duplicate_sites() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(16)).unwrap();
        snap.meta.periodic = false;
        // Duplicate sites + NaN/Inf/negative densities, temperatures, metallicities, and hsml.
        for i in 0..snap.len() {
            snap.x_kpc[i] = 0.0;
            snap.y_kpc[i] = 0.0;
            snap.z_kpc[i] = 0.0;
            snap.nh_cm3[i] = match i % 4 {
                0 => f32::NAN,
                1 => f32::INFINITY,
                2 => -1.0,
                _ => f32::NEG_INFINITY,
            };
            snap.temp_k[i] = f32::NAN;
            snap.metallicity_zsun[i] = f32::INFINITY;
            snap.hsml_kpc[i] = if i % 2 == 0 { f32::NAN } else { -5.0 };
            snap.mass_msun[i] = f32::NAN;
            snap.vx_kms[i] = f32::INFINITY;
            snap.vy_kms[i] = f32::NAN;
            snap.vz_kms[i] = f32::NEG_INFINITY;
        }
        let idx = LocalVoronoiIndex::build(&snap, [0.0; 3], Some(10.0));
        assert!(!idx.is_empty());
        assert!(idx.max_hsml_kpc.is_finite() && idx.max_hsml_kpc >= 0.0);

        for field in [
            VoronoiField::ColumnDensityNh,
            VoronoiField::MassWeightedTemp,
            VoronoiField::MassWeightedMetallicity,
            VoronoiField::SliceDensity,
            VoronoiField::SliceTemp,
            VoronoiField::Bmag,
            VoronoiField::PlasmaBeta,
            VoronoiField::ComptonY,
            VoronoiField::Ksz,
            VoronoiField::H2,
            VoronoiField::Sfr,
        ] {
            let cam = VoronoiCamera {
                eye_kpc: [0.0, 0.0, 20.0],
                target_kpc: [0.0; 3],
                up: [0.0, 1.0, 0.0],
                fov_deg: 45.0,
                ortho: false,
                ortho_half_height_kpc: 10.0,
                width: 8,
                height: 8,
                depth_start_frac: 0.0,
                depth_end_frac: 1.0,
                field,
            };
            let frame = render_voronoi_frame(&idx, &snap, &cam, 1, None, 0)
                .expect("malformed fields must not panic");
            assert!(
                frame.values.iter().all(|v| v.is_nan() || v.is_finite()),
                "{field:?} emitted Inf"
            );
            assert!(frame.vmin.is_finite() && frame.vmax.is_finite());
        }
    }
}
