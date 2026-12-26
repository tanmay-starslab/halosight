//! Wave 53A — Simulation-Driven Adaptive Spatial LOD Engine:
//! Sparse Voxel Octree (SVO), Seamless Ghost-Apron GPU Brick Atlas & Frustum-Streaming Ray-Marcher.
//!
//! Replaces center-pinned concentric clipmaps (`r = 0`) with a physics-driven Sparse Voxel Octree
//! that automatically refines anywhere in the 3D domain wherever native simulation resolution
//! (`h_min < alpha * dx_node`) or physical gradients (`|grad log rho|`, `|grad log T|`, shock/Mach
//! or emissivity contrast) demand fine voxels — including cold CGM cloudlets at `r = 150 kpc`,
//! satellite galaxies, ICM bow shocks/cavities at `r = 400 kpc`, and IGM cosmic web filaments.
//!
//! Key guarantees:
//! - **Non-origin-pinned refinement**: Refinement depends strictly on local cell smoothing lengths
//!   and thermodynamic gradients (with an optional `OriginPinned` baseline mode for direct comparison).
//! - **Seamless ghost-apron bricks**: Every logical `B^3` brick (`B = 8` or `16`) is packed with a
//!   1-voxel boundary apron (`(B + 2)^3`, e.g., `18^3 = 5832` voxels) sampled from the exact same
//!   continuous spatial field so hardware 3D trilinear filtering exhibits zero brick-border seams.
//! - **Empty-space skipping & Beer-Lambert step correction**: Per-node `min/max` scalar bounds and
//!   conservative cell-overlap tracking enable exact empty-node skipping while Beer-Lambert
//!   transmittance correction `alpha = 1 - exp(-kappa * rho * ds)` preserves optical depth across
//!   LOD transitions.
//! - **Strict VRAM budget & LRU eviction**: Frustum-culled bricks are prioritized by
//!   `screen_area * gradient_weight / distance` with a configurable boost along active QSO sightlines,
//!   always keeping resident GPU memory `<= vram_budget_mb`.

use crate::io::brick_index::morton3_encode;
use crate::raycast::SpatialIndex;
use crate::snapshot::GasSnapshot;
use crate::volume::{
    evaluate_cell_linear_snapshot, quantize_linear_velocity, quantize_log10_raymarch, VolumeField,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::{Ordering, Reverse};
use std::collections::{BinaryHeap, HashMap};
use std::time::Instant;

const PROTON_MASS_G: f64 = 1.67262192369e-24;
const MSUN_G: f64 = crate::cosmology::MSUN_G;
const KPC_CM: f64 = crate::universal_import::KPC_CM;
const HYDROGEN_MASS_FRAC: f64 = 0.76;
const M4_3D_NORM: f64 = 8.0 / std::f64::consts::PI;

/// GPU brick VRAM bytes per voxel (`R32F` / `RGBA8` atlas slot = 4 bytes/voxel).
pub const BRICK_VRAM_BYTES_PER_VOXEL: usize = 4;

/// Spatial refinement strategy for the Sparse Voxel Octree.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Default, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum RefinementMode {
    /// Physics-driven refinement anywhere in the volume using `h_min < alpha * dx_node`
    /// and local physical gradient contrast (`|grad log rho|`, `|grad log T|`, Mach/emissivity).
    #[default]
    SimulationDriven,
    /// Legacy concentric origin-pinned (`r = 0`) refinement baseline for side-by-side comparison.
    OriginPinned,
}

impl RefinementMode {
    pub fn from_str_loose(raw: &str) -> Self {
        match raw.trim().to_ascii_lowercase().as_str() {
            "origin_pinned" | "origin-pinned" | "origin" | "center_pinned" | "baseline" => {
                Self::OriginPinned
            }
            _ => Self::SimulationDriven,
        }
    }

    pub fn as_str(&self) -> &'static str {
        match self {
            Self::SimulationDriven => "simulation_driven",
            Self::OriginPinned => "origin_pinned",
        }
    }
}

fn default_density_excess_threshold() -> f64 {
    1.25
}

fn default_filament_threshold() -> f64 {
    0.65
}

/// Configuration for building an [`AdaptiveSvo`] from a [`GasSnapshot`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AdaptiveSvoConfig {
    /// Physical field to voxelize and refine on (default `VolumeField::NH`).
    pub field: VolumeField,
    /// Refinement strategy (`SimulationDriven` vs `OriginPinned` baseline).
    pub refinement_mode: RefinementMode,
    /// Maximum octree subdivision depth `1..=6` (default `4`).
    pub max_depth: u8,
    /// Logical brick dimension `B` per axis (`8` or `16`; padded brick is `(B + 2)^3`).
    pub brick_size: usize,
    /// Smoothing-length refinement factor: refine when `h_min < h_alpha * dx_node` (default `1.0`).
    pub h_alpha: f64,
    /// Physical gradient contrast threshold (`|delta log rho| + 0.65 |delta log T| + shock`, default `0.35`).
    pub grad_threshold: f64,
    /// Local density-excess threshold above global mean `log10(n_H)` in dex to trigger non-center-fixed
    /// refinement of dense off-center clumps and satellite halos (default `1.25`).
    #[serde(default = "default_density_excess_threshold")]
    pub density_excess_threshold_dex: f64,
    /// Local 1D filament-anisotropy significance threshold in `[0, 1]` to trigger refinement along
    /// off-center cosmic-web filaments (default `0.65`).
    #[serde(default = "default_filament_threshold")]
    pub filament_threshold: f64,
    /// Minimum overlapping/contained gas cells required to trigger subdivision (default `2`).
    pub min_cells_to_refine: usize,
    /// Optional scalar floor below which a log-density node is treated as empty space.
    /// When `None`, a field-appropriate default is selected via `default_empty_log_threshold`.
    #[serde(default)]
    pub empty_log_threshold: Option<f32>,
    /// Strict GPU brick-atlas VRAM cap in megabytes (default `256.0`).
    pub vram_budget_mb: f64,
    /// Priority multiplier for bricks intersected by an active QSO sightline (default `4.0`).
    pub sightline_boost: f64,
    /// Optional redshift override for ionization/emissivity fields.
    pub redshift: Option<f64>,
}

impl Default for AdaptiveSvoConfig {
    fn default() -> Self {
        Self {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 4,
            brick_size: 16,
            h_alpha: 1.0,
            grad_threshold: 0.35,
            density_excess_threshold_dex: default_density_excess_threshold(),
            filament_threshold: default_filament_threshold(),
            min_cells_to_refine: 2,
            empty_log_threshold: None,
            vram_budget_mb: 256.0,
            sightline_boost: 4.0,
            redshift: None,
        }
    }
}

impl AdaptiveSvoConfig {
    /// Normalized logical brick dimension (`8` or `16`).
    #[inline]
    pub fn normalized_brick_size(&self) -> usize {
        if self.brick_size <= 8 {
            8
        } else {
            16
        }
    }

    /// Padded brick dimension `B + 2` including the 1-voxel ghost apron on each face.
    #[inline]
    pub fn padded_brick_size(&self) -> usize {
        self.normalized_brick_size() + 2
    }

    /// VRAM bytes consumed by one packed ghost-apron brick.
    #[inline]
    pub fn bytes_per_brick(&self) -> usize {
        let p = self.padded_brick_size();
        p.saturating_mul(p)
            .saturating_mul(p)
            .saturating_mul(BRICK_VRAM_BYTES_PER_VOXEL)
    }

    /// Field-appropriate default `log10` empty-space threshold for non-velocity fields.
    #[inline]
    pub fn default_empty_log_threshold(field: VolumeField) -> f32 {
        match field {
            VolumeField::SbLine(_) => -50.0,
            VolumeField::ComptonY => -28.0,
            VolumeField::Ion(_) => -18.0,
            VolumeField::EM => -20.0,
            VolumeField::H2 | VolumeField::Sfr => -18.0,
            VolumeField::NH => -9.5,
            _ => -18.0,
        }
    }

    /// Effective `log10` empty-space threshold (explicit override if finite, else per-field default).
    #[inline]
    pub fn effective_empty_log_threshold(&self) -> f32 {
        match self.empty_log_threshold {
            Some(v) if v.is_finite() => v,
            _ => Self::default_empty_log_threshold(self.field),
        }
    }
}

/// Single node inside the Sparse Voxel Octree page table.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoNode {
    pub id: u32,
    pub parent_id: Option<u32>,
    pub children: [Option<u32>; 8],
    pub is_leaf: bool,
    pub depth: u8,
    pub morton_key: u64,
    pub grid_coord: [u32; 3],
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub voxel_size_kpc: f64,
    pub min_val: f32,
    pub max_val: f32,
    pub mean_val: f32,
    pub empty: bool,
    pub cell_count: u32,
    pub h_min_kpc: f32,
    pub gradient_score: f32,
    /// Local density excess (`max_rho - global_mean_log_rho`) in dex, clamped to `>= 0`.
    #[serde(default)]
    pub density_excess_dex: f32,
    /// Local 1D filamentarity score in `[0, 1]` derived from the spatial covariance anisotropy
    /// of cells inside this node (`0` = isotropic, `1` = thin 1D cosmic-web filament).
    #[serde(default)]
    pub filament_score: f32,
    pub refinement_reason: String,
    /// Indices of simulation gas cells whose smoothing sphere overlaps this node's AABB
    /// (plus a 1-voxel ghost margin for seamless brick packing).
    #[serde(skip)]
    pub overlap_cells: Vec<u32>,
}

/// Per-level octree occupancy and VRAM breakdown.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoLevelStat {
    pub depth: u8,
    pub voxel_size_kpc: f64,
    pub total_nodes: usize,
    pub leaf_nodes: usize,
    pub non_empty_leaves: usize,
    pub empty_leaves: usize,
    pub vram_mb: f64,
}

/// Ranked high-resolution structure detected anywhere in the volume (especially off-center).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RefinementHotspot {
    pub node_id: u32,
    pub morton_key: u64,
    pub depth: u8,
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub radius_kpc: f64,
    pub voxel_size_kpc: f64,
    pub peak_val: f32,
    pub gradient_score: f32,
    pub cell_count: u32,
    pub is_off_center: bool,
    pub classification: String,
}

/// Compact 3D leaf AABB descriptor for WebGL2 wireframe overlay rendering.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct WireframeBrick3D {
    pub node_id: u32,
    pub depth: u8,
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub gradient_score: f32,
    pub peak_val: f32,
    pub is_hotspot: bool,
}

/// 2D brick box intersecting a midplane slice for visual wireframe overlay.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SliceBrickBox {
    pub node_id: u32,
    pub depth: u8,
    /// Normalized `[0, 1]` coordinates along the slice horizontal/vertical axes.
    pub u0: f32,
    pub v0: f32,
    pub u1: f32,
    pub v1: f32,
    pub empty: bool,
    pub gradient_score: f32,
    pub is_hotspot: bool,
}

/// 2D midplane density/field slice + projected octree leaf wireframe boxes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoMidplaneSlice {
    pub axis: String,
    pub resolution: usize,
    pub domain_half_size_kpc: f64,
    pub min_val: f32,
    pub max_val: f32,
    /// Flat row-major `resolution * resolution` scalar values (`NaN` replaced with `min_val - 0.5` if empty).
    pub values: Vec<f32>,
    pub bricks: Vec<SliceBrickBox>,
}

/// Packed `B^3` logical + 1-voxel ghost-apron (`(B + 2)^3`) GPU texture brick.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct GhostApronBrick {
    pub node_id: u32,
    pub depth: u8,
    pub morton_key: u64,
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub logical_dim: usize,
    pub padded_dim: usize,
    pub voxel_size_kpc: f64,
    pub min_val: f32,
    pub max_val: f32,
    pub non_empty_voxels: usize,
    pub vram_bytes: usize,
    /// Flat x-fastest `[px + P * (py + P * pz)]` physical scalar values (`P = logical_dim + 2`).
    #[serde(skip_serializing)]
    pub values: Vec<f32>,
    /// Flat x-fastest `u8` quantized values (`0` = empty, `1..=255` mapped to `[min_val, max_val]`).
    pub quantized_u8: Vec<u8>,
}

impl GhostApronBrick {
    /// Sample a padded voxel `(px, py, pz)` where `0` and `padded_dim - 1` are ghost-apron layers
    /// and `1..=logical_dim` are interior logical voxels.
    #[inline]
    pub fn sample_padded(&self, px: usize, py: usize, pz: usize) -> f32 {
        let p = self.padded_dim;
        if p == 0 || px >= p || py >= p || pz >= p {
            return f32::NAN;
        }
        let Some(idx) = pz
            .checked_mul(p)
            .and_then(|v| v.checked_add(py))
            .and_then(|v| v.checked_mul(p))
            .and_then(|v| v.checked_add(px))
        else {
            return f32::NAN;
        };
        self.values.get(idx).copied().unwrap_or(f32::NAN)
    }
}

/// Perspective camera frustum used for brick culling and screen-space priority scoring.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CameraFrustum {
    #[serde(default = "default_cam_pos")]
    pub position_kpc: [f64; 3],
    #[serde(default = "default_cam_forward")]
    pub forward: [f64; 3],
    #[serde(default = "default_cam_up")]
    pub up: [f64; 3],
    #[serde(default = "default_cam_fov")]
    pub fov_y_deg: f64,
    #[serde(default = "default_cam_aspect")]
    pub aspect: f64,
    #[serde(default = "default_cam_near")]
    pub near_kpc: f64,
    #[serde(default = "default_cam_far")]
    pub far_kpc: f64,
}

fn default_cam_pos() -> [f64; 3] {
    [0.0, 0.0, 520.0]
}
fn default_cam_forward() -> [f64; 3] {
    [0.0, 0.0, -1.0]
}
fn default_cam_up() -> [f64; 3] {
    [0.0, 1.0, 0.0]
}
fn default_cam_fov() -> f64 {
    45.0
}
fn default_cam_aspect() -> f64 {
    16.0 / 9.0
}
fn default_cam_near() -> f64 {
    0.5
}
fn default_cam_far() -> f64 {
    4000.0
}

impl Default for CameraFrustum {
    fn default() -> Self {
        Self {
            position_kpc: default_cam_pos(),
            forward: default_cam_forward(),
            up: default_cam_up(),
            fov_y_deg: default_cam_fov(),
            aspect: default_cam_aspect(),
            near_kpc: default_cam_near(),
            far_kpc: default_cam_far(),
        }
    }
}

impl CameraFrustum {
    /// Orthonormal camera basis `(right, up, forward)`.
    fn basis(&self) -> ([f64; 3], [f64; 3], [f64; 3]) {
        let fwd = normalize3(self.forward, [0.0, 0.0, -1.0]);
        let mut up_hint = normalize3(self.up, [0.0, 1.0, 0.0]);
        if dot3(fwd, up_hint).abs() > 0.995 {
            up_hint = [0.0, 0.0, 1.0];
        }
        let right = normalize3(cross3(fwd, up_hint), [1.0, 0.0, 0.0]);
        let true_up = normalize3(cross3(right, fwd), [0.0, 1.0, 0.0]);
        (right, true_up, fwd)
    }

    /// Conservative AABB-vs-frustum intersection test in camera space.
    pub fn intersects_aabb(&self, center_kpc: [f64; 3], half_size_kpc: f64) -> bool {
        if !self.position_kpc.iter().all(|v| v.is_finite())
            || !center_kpc.iter().all(|v| v.is_finite())
            || !half_size_kpc.is_finite()
            || half_size_kpc < 0.0
        {
            return false;
        }
        let (right, up, fwd) = self.basis();
        let rel = [
            center_kpc[0] - self.position_kpc[0],
            center_kpc[1] - self.position_kpc[1],
            center_kpc[2] - self.position_kpc[2],
        ];
        if !rel.iter().all(|v| v.is_finite()) {
            return false;
        }
        let z = dot3(rel, fwd);
        let x = dot3(rel, right);
        let y = dot3(rel, up);

        // Bounding sphere radius of the cubic brick (exact conservative bound)
        let r = half_size_kpc * 3.0_f64.sqrt();
        if !r.is_finite() || !x.is_finite() || !y.is_finite() || !z.is_finite() {
            return false;
        }
        let near = if self.near_kpc.is_finite() {
            self.near_kpc.max(1e-4)
        } else {
            default_cam_near()
        };
        let far_raw = if self.far_kpc.is_finite() {
            self.far_kpc
        } else {
            default_cam_far()
        };
        let far = far_raw.max(near + 1.0);

        if z + r < near || z - r > far {
            return false;
        }

        let fov_y = if self.fov_y_deg.is_finite() {
            self.fov_y_deg.clamp(5.0, 170.0)
        } else {
            default_cam_fov()
        };
        let half_fov_y = (0.5 * fov_y).to_radians();
        let tan_y = half_fov_y.tan();
        let aspect = if self.aspect.is_finite() {
            self.aspect.clamp(0.25, 4.0)
        } else {
            default_cam_aspect()
        };
        let tan_x = tan_y * aspect;

        let z_eff = z.max(near);
        let max_y = z_eff * tan_y + r / half_fov_y.cos().max(0.05);
        let half_fov_x = tan_x.atan();
        let max_x = z_eff * tan_x + r / half_fov_x.cos().max(0.05);

        y.abs() <= max_y && x.abs() <= max_x
    }

    /// Approximate solid-angle / projected screen area fraction for priority scoring.
    pub fn projected_screen_area(&self, center_kpc: [f64; 3], half_size_kpc: f64) -> f64 {
        if !self.position_kpc.iter().all(|v| v.is_finite())
            || !center_kpc.iter().all(|v| v.is_finite())
            || !half_size_kpc.is_finite()
            || half_size_kpc < 0.0
        {
            return 0.0;
        }
        let dx = center_kpc[0] - self.position_kpc[0];
        let dy = center_kpc[1] - self.position_kpc[1];
        let dz = center_kpc[2] - self.position_kpc[2];
        let raw_dist = (dx * dx + dy * dy + dz * dz).sqrt();
        let dist_euclid = if raw_dist.is_finite() {
            raw_dist
        } else {
            dx.hypot(dy).hypot(dz)
        };
        if !dist_euclid.is_finite() {
            return 0.0;
        }
        let dist = dist_euclid.max(half_size_kpc * 0.5);
        let fov_y = if self.fov_y_deg.is_finite() {
            self.fov_y_deg.clamp(5.0, 170.0)
        } else {
            default_cam_fov()
        };
        let tan_y = (0.5 * fov_y).to_radians().tan();
        let view_h = (2.0 * dist * tan_y).max(1e-3);
        let brick_edge = 2.0 * half_size_kpc;
        let frac = if brick_edge.is_finite() && view_h.is_finite() {
            (brick_edge / view_h).clamp(1e-5, 2.0)
        } else {
            1e-5
        };
        frac * frac
    }

    /// Euclidean distance from camera to brick center [kpc].
    pub fn distance_to(&self, center_kpc: [f64; 3]) -> f64 {
        if !self.position_kpc.iter().all(|v| v.is_finite())
            || !center_kpc.iter().all(|v| v.is_finite())
        {
            return f64::INFINITY;
        }
        let dx = center_kpc[0] - self.position_kpc[0];
        let dy = center_kpc[1] - self.position_kpc[1];
        let dz = center_kpc[2] - self.position_kpc[2];
        let d = (dx * dx + dy * dy + dz * dz).sqrt();
        if d.is_finite() {
            d
        } else {
            dx.hypot(dy).hypot(dz)
        }
    }
}

/// Active QSO sightline ray for priority boosting and ray-march verification.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SightlineRay {
    pub origin_kpc: [f64; 3],
    pub direction: [f64; 3],
}

impl SightlineRay {
    /// Exact ray-AABB slab intersection returning `(t_enter, t_exit)` for `t_exit >= max(0, t_enter)`.
    pub fn intersect_aabb(&self, center_kpc: [f64; 3], half_size_kpc: f64) -> Option<(f64, f64)> {
        if !self.origin_kpc.iter().all(|v| v.is_finite())
            || !self.direction.iter().all(|v| v.is_finite())
            || !center_kpc.iter().all(|v| v.is_finite())
            || !half_size_kpc.is_finite()
            || half_size_kpc < 0.0
        {
            return None;
        }
        let dir = normalize3(self.direction, [0.0, 0.0, 1.0]);
        let mut t_min = f64::NEG_INFINITY;
        let mut t_max = f64::INFINITY;
        for axis in 0..3 {
            let b_min = center_kpc[axis] - half_size_kpc;
            let b_max = center_kpc[axis] + half_size_kpc;
            let o = self.origin_kpc[axis];
            let d = dir[axis];
            if d.abs() < 1e-12 {
                if o < b_min || o > b_max {
                    return None;
                }
            } else {
                let inv_d = 1.0 / d;
                let mut t1 = (b_min - o) * inv_d;
                let mut t2 = (b_max - o) * inv_d;
                if !t1.is_finite() || !t2.is_finite() {
                    return None;
                }
                if t1 > t2 {
                    std::mem::swap(&mut t1, &mut t2);
                }
                t_min = t_min.max(t1);
                t_max = t_max.min(t2);
                if t_min > t_max {
                    return None;
                }
            }
        }
        let t_enter = t_min.max(0.0);
        if !t_enter.is_finite() || !t_max.is_finite() || t_max < 0.0 || t_enter > t_max {
            return None;
        }
        Some((t_enter, t_max))
    }

    #[inline]
    pub fn intersects_aabb(&self, center_kpc: [f64; 3], half_size_kpc: f64) -> bool {
        self.intersect_aabb(center_kpc, half_size_kpc).is_some()
    }
}

/// Precomputed unit-direction + reciprocal ray for zero-division octree AABB traversal.
#[derive(Debug, Clone, Copy)]
struct PreparedSightlineRay {
    origin_kpc: [f64; 3],
    inv_dir: [Option<f64>; 3],
}

impl PreparedSightlineRay {
    #[inline]
    fn new(origin_kpc: [f64; 3], unit_dir: [f64; 3]) -> Option<Self> {
        if !origin_kpc.iter().all(|v| v.is_finite()) || !unit_dir.iter().all(|v| v.is_finite()) {
            return None;
        }
        let inv_dir = [
            if unit_dir[0].abs() < 1e-12 {
                None
            } else {
                Some(1.0 / unit_dir[0])
            },
            if unit_dir[1].abs() < 1e-12 {
                None
            } else {
                Some(1.0 / unit_dir[1])
            },
            if unit_dir[2].abs() < 1e-12 {
                None
            } else {
                Some(1.0 / unit_dir[2])
            },
        ];
        Some(Self {
            origin_kpc,
            inv_dir,
        })
    }

    #[inline]
    fn intersect_aabb(&self, center_kpc: [f64; 3], half_size_kpc: f64) -> Option<(f64, f64)> {
        if !center_kpc.iter().all(|v| v.is_finite())
            || !half_size_kpc.is_finite()
            || half_size_kpc < 0.0
        {
            return None;
        }
        let mut t_min = f64::NEG_INFINITY;
        let mut t_max = f64::INFINITY;
        for axis in 0..3 {
            let b_min = center_kpc[axis] - half_size_kpc;
            let b_max = center_kpc[axis] + half_size_kpc;
            let o = self.origin_kpc[axis];
            match self.inv_dir[axis] {
                None => {
                    if o < b_min || o > b_max {
                        return None;
                    }
                }
                Some(inv_d) => {
                    let mut t1 = (b_min - o) * inv_d;
                    let mut t2 = (b_max - o) * inv_d;
                    if !t1.is_finite() || !t2.is_finite() {
                        return None;
                    }
                    if t1 > t2 {
                        std::mem::swap(&mut t1, &mut t2);
                    }
                    t_min = t_min.max(t1);
                    t_max = t_max.min(t2);
                    if t_min > t_max {
                        return None;
                    }
                }
            }
        }
        let t_enter = t_min.max(0.0);
        if !t_enter.is_finite() || !t_max.is_finite() || t_max < 0.0 || t_enter > t_max {
            return None;
        }
        Some((t_enter, t_max))
    }
}

/// Priority-scheduled streaming brick selection entry.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SelectedBrickEntry {
    pub node_id: u32,
    pub depth: u8,
    pub tier: String,
    pub morton_key: u64,
    pub center_kpc: [f64; 3],
    pub half_size_kpc: f64,
    pub voxel_size_kpc: f64,
    pub priority_score: f64,
    pub intersects_sightline: bool,
    pub beer_lambert_step_scale: f64,
    pub vram_bytes: usize,
}

/// Result of frustum-culled, VRAM-budgeted brick selection with LRU eviction accounting.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrickStreamPlan {
    pub total_non_empty_nodes: usize,
    pub frustum_visible_nodes: usize,
    pub frustum_culled_nodes: usize,
    pub frustum_cull_pct: f64,
    pub progressive_coarse_count: usize,
    pub fine_leaf_count: usize,
    pub vram_budget_bytes: usize,
    pub resident_vram_bytes: usize,
    pub evicted_count: usize,
    pub beer_lambert_step_ref_kpc: f64,
    pub selected: Vec<SelectedBrickEntry>,
}

/// Min-heap entry for O(log B) priority/LRU eviction in [`BrickPool`].
#[derive(Debug, Clone, Copy)]
struct BrickHeapEntry {
    priority: f64,
    tick: u64,
    node_id: u32,
}

impl PartialEq for BrickHeapEntry {
    fn eq(&self, other: &Self) -> bool {
        self.priority.to_bits() == other.priority.to_bits()
            && self.tick == other.tick
            && self.node_id == other.node_id
    }
}

impl Eq for BrickHeapEntry {}

impl PartialOrd for BrickHeapEntry {
    fn partial_cmp(&self, other: &Self) -> Option<Ordering> {
        Some(self.cmp(other))
    }
}

impl Ord for BrickHeapEntry {
    fn cmp(&self, other: &Self) -> Ordering {
        self.priority
            .total_cmp(&other.priority)
            .then_with(|| self.tick.cmp(&other.tick))
            .then_with(|| self.node_id.cmp(&other.node_id))
    }
}

/// LRU GPU Brick Pool enforcing a strict VRAM byte ceiling.
#[derive(Debug, Clone)]
pub struct BrickPool {
    budget_bytes: usize,
    resident_bytes: usize,
    tick: u64,
    evictions: usize,
    /// Map of `node_id -> (last_used_tick, priority, vram_bytes)`.
    entries: HashMap<u32, (u64, f64, usize)>,
    /// Lazy min-heap ordered by `(priority, last_used_tick, node_id)` for O(log B) eviction.
    evict_heap: BinaryHeap<Reverse<BrickHeapEntry>>,
}

#[inline]
fn vram_mb_to_budget_bytes(vram_budget_mb: f64) -> usize {
    let clamped_mb = if vram_budget_mb.is_finite() {
        vram_budget_mb.max(0.001)
    } else if vram_budget_mb.is_sign_positive() && !vram_budget_mb.is_nan() {
        return usize::MAX;
    } else {
        0.001
    };
    let bytes = (clamped_mb * 1024.0 * 1024.0).floor();
    if bytes.is_finite() && bytes >= 0.0 {
        if bytes >= usize::MAX as f64 {
            usize::MAX
        } else {
            bytes as usize
        }
    } else {
        usize::MAX
    }
}

impl BrickPool {
    pub fn new(vram_budget_mb: f64) -> Self {
        Self::with_budget_bytes(vram_mb_to_budget_bytes(vram_budget_mb))
    }

    pub fn with_budget_bytes(budget_bytes: usize) -> Self {
        Self {
            budget_bytes,
            resident_bytes: 0,
            tick: 0,
            evictions: 0,
            entries: HashMap::new(),
            evict_heap: BinaryHeap::new(),
        }
    }

    pub fn budget_bytes(&self) -> usize {
        self.budget_bytes
    }

    pub fn resident_bytes(&self) -> usize {
        self.resident_bytes
    }

    pub fn evictions(&self) -> usize {
        self.evictions
    }

    pub fn contains(&self, node_id: u32) -> bool {
        self.entries.contains_key(&node_id)
    }

    /// Insert or refresh a brick in the pool, evicting lowest-priority / oldest LRU entries
    /// so `resident_bytes <= budget_bytes` always holds. Returns `true` if resident after call.
    pub fn touch_or_insert(&mut self, node_id: u32, priority: f64, vram_bytes: usize) -> bool {
        if vram_bytes > self.budget_bytes {
            return false;
        }
        let priority = if priority.is_finite() { priority } else { 0.0 };
        self.tick = self.tick.saturating_add(1);
        let now = self.tick;
        if let Some(entry) = self.entries.get_mut(&node_id) {
            entry.0 = now;
            entry.1 = priority;
            self.evict_heap.push(Reverse(BrickHeapEntry {
                priority,
                tick: now,
                node_id,
            }));
            return true;
        }

        while self
            .resident_bytes
            .checked_add(vram_bytes)
            .is_none_or(|sum| sum > self.budget_bytes)
        {
            // Evict the resident brick with lowest priority (ties broken by oldest LRU tick) in O(log B),
            // never evicting a resident brick whose priority >= incoming priority.
            let mut evicted = false;
            while let Some(Reverse(top)) = self.evict_heap.pop() {
                if let Some(&(live_tick, live_prio, _)) = self.entries.get(&top.node_id) {
                    if live_tick == top.tick {
                        if live_prio >= priority {
                            self.evict_heap.push(Reverse(top));
                            return false;
                        }
                        if let Some((_, _, vbytes)) = self.entries.remove(&top.node_id) {
                            self.resident_bytes = self.resident_bytes.saturating_sub(vbytes);
                            self.evictions = self.evictions.saturating_add(1);
                            evicted = true;
                            break;
                        }
                    }
                }
            }
            if !evicted {
                return false;
            }
        }

        self.entries.insert(node_id, (now, priority, vram_bytes));
        self.evict_heap.push(Reverse(BrickHeapEntry {
            priority,
            tick: now,
            node_id,
        }));
        self.resident_bytes = self.resident_bytes.saturating_add(vram_bytes);
        true
    }
}

/// Spatial zoom regime along the IGM-to-Individual-Galaxy progression (`Mpc -> kpc`).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ZoomScaleRegime {
    /// Cosmological IGM box / cosmic web scale (`>= 1000 kpc`, i.e., `>= 1 Mpc`).
    IgmBox,
    /// Galaxy group / cluster & filament inflow scale (`300..1000 kpc`).
    GroupCluster,
    /// Individual galaxy CGM halo scale (`50..300 kpc`).
    GalaxyHaloCgm,
    /// Inner galaxy disk / ISM core scale (`< 50 kpc`).
    GalaxyDiskCore,
}

impl ZoomScaleRegime {
    /// Classify a viewport physical half-extent `zoom_scale_kpc` into its astrophysical zoom regime.
    pub fn from_scale_kpc(zoom_scale_kpc: f64) -> Self {
        let s = if zoom_scale_kpc.is_finite() {
            zoom_scale_kpc.max(0.0)
        } else {
            1000.0
        };
        if s >= 1000.0 {
            Self::IgmBox
        } else if s >= 300.0 {
            Self::GroupCluster
        } else if s >= 50.0 {
            Self::GalaxyHaloCgm
        } else {
            Self::GalaxyDiskCore
        }
    }
}

fn default_viewport_height_px() -> u32 {
    1080
}

fn default_zoom_sightline_boost() -> f64 {
    4.0
}

/// Request for the deterministic IGM-to-Individual-Galaxy Progressive Zoom-In LOD Planner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IgmZoomRequest {
    /// World-space 3D camera target `(x, y, z)` in kpc (can be any off-center galaxy or halo).
    pub target_kpc: [f64; 3],
    /// Characteristic physical half-extent / zoom scale of the viewport at `target_kpc` in kpc
    /// (e.g., `2000.0` kpc = 2 Mpc for an IGM box down to `25.0` kpc for an individual galaxy).
    pub zoom_scale_kpc: f64,
    /// Optional explicit camera frustum; when `None`, a deterministic perspective frustum
    /// aimed at `target_kpc` at distance derived from `zoom_scale_kpc` and `fov_y_deg` is built.
    #[serde(default)]
    pub camera: Option<CameraFrustum>,
    /// Vertical field of view in degrees when constructing an implicit frustum (default `45.0`).
    #[serde(default = "default_cam_fov")]
    pub fov_y_deg: f64,
    /// Viewport aspect ratio when constructing an implicit frustum (default `16/9`).
    #[serde(default = "default_cam_aspect")]
    pub aspect: f64,
    /// Viewport vertical pixel resolution (default `1080`).
    #[serde(default = "default_viewport_height_px")]
    pub viewport_height_px: u32,
    /// Optional GPU VRAM budget in megabytes; defaults to `svo.config.vram_budget_mb`.
    #[serde(default)]
    pub vram_budget_mb: Option<f64>,
    /// Optional explicit cap on resident brick count (applied in addition to `vram_budget_mb`).
    #[serde(default)]
    pub max_bricks: Option<usize>,
    /// Optional active QSO sightline for priority boosting.
    #[serde(default)]
    pub sightline: Option<SightlineRay>,
    /// Priority multiplier for bricks intersected by `sightline` (default `4.0`).
    #[serde(default = "default_zoom_sightline_boost")]
    pub sightline_boost: f64,
}

impl IgmZoomRequest {
    /// Construct a zoom-in request at `target_kpc` with a physical viewport half-extent in kpc.
    pub fn new(target_kpc: [f64; 3], zoom_scale_kpc: f64) -> Self {
        Self {
            target_kpc,
            zoom_scale_kpc,
            camera: None,
            fov_y_deg: default_cam_fov(),
            aspect: default_cam_aspect(),
            viewport_height_px: default_viewport_height_px(),
            vram_budget_mb: None,
            max_bricks: None,
            sightline: None,
            sightline_boost: default_zoom_sightline_boost(),
        }
    }

    /// Convenience constructor specifying `zoom_scale_mpc` in Mpc (`1 Mpc = 1000 kpc`).
    pub fn from_mpc(target_kpc: [f64; 3], zoom_scale_mpc: f64) -> Self {
        Self::new(target_kpc, zoom_scale_mpc * 1000.0)
    }

    /// Build the effective perspective camera frustum for this zoom request.
    pub fn effective_camera(&self) -> CameraFrustum {
        if let Some(cam) = &self.camera {
            return cam.clone();
        }
        let scale = if self.zoom_scale_kpc.is_finite() {
            self.zoom_scale_kpc.max(0.25)
        } else {
            500.0
        };
        let fov = if self.fov_y_deg.is_finite() {
            self.fov_y_deg.clamp(5.0, 170.0)
        } else {
            default_cam_fov()
        };
        let aspect = if self.aspect.is_finite() {
            self.aspect.clamp(0.25, 4.0)
        } else {
            default_cam_aspect()
        };
        let tan_half = (0.5 * fov).to_radians().tan().max(1e-3);
        let dist_raw = scale / tan_half;
        let dist = if dist_raw.is_finite() && dist_raw > 0.0 {
            dist_raw
        } else {
            1.0e12
        };
        let near = (dist * 1e-3).max(0.05);
        let far_raw = (dist + scale * 8.0).max(dist * 4.0);
        let far = if far_raw.is_finite() {
            far_raw.max(near + 1.0)
        } else {
            (dist * 4.0).min(f64::MAX).max(near + 1.0)
        };
        let target = [
            if self.target_kpc[0].is_finite() {
                self.target_kpc[0]
            } else {
                0.0
            },
            if self.target_kpc[1].is_finite() {
                self.target_kpc[1]
            } else {
                0.0
            },
            if self.target_kpc[2].is_finite() {
                self.target_kpc[2]
            } else {
                0.0
            },
        ];
        let cam_z = target[2] + dist;
        CameraFrustum {
            position_kpc: [
                target[0],
                target[1],
                if cam_z.is_finite() { cam_z } else { dist },
            ],
            forward: [0.0, 0.0, -1.0],
            up: [0.0, 1.0, 0.0],
            fov_y_deg: fov,
            aspect,
            near_kpc: near,
            far_kpc: far,
        }
    }
}

/// Deterministic output of the IGM-to-Individual-Galaxy Progressive Zoom-In LOD Planner.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IgmZoomLodPlan {
    pub target_kpc: [f64; 3],
    pub zoom_scale_kpc: f64,
    pub regime: ZoomScaleRegime,
    /// Target octree LOD depth computed for the requested zoom scale (`1..=max_depth`).
    pub target_lod_depth: u8,
    /// Finest octree depth among all selected resident bricks.
    pub finest_selected_depth: u8,
    /// Finest octree depth selected for a brick covering `target_kpc`.
    pub target_brick_depth: u8,
    /// Effective voxel size [kpc] of the finest selected brick covering `target_kpc`.
    pub target_voxel_size_kpc: f64,
    pub frustum_visible_nodes: usize,
    pub frustum_culled_nodes: usize,
    pub progressive_coarse_count: usize,
    pub fine_target_count: usize,
    pub vram_budget_bytes: usize,
    pub resident_vram_bytes: usize,
    pub evicted_count: usize,
    pub selected: Vec<SelectedBrickEntry>,
}

/// Output of the analytical SVO ray-marcher with empty-space skipping and Beer-Lambert correction.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoRaymarchResult {
    /// Integrated column density $\int n(s)\,ds$ [cm^-2].
    pub column_density_cm2: f64,
    /// Total optical depth $\tau = \int \kappa n(s)\,ds$.
    pub optical_depth: f64,
    /// Beer-Lambert transmittance $T = \exp(-\tau)$.
    pub transmittance: f64,
    /// Accumulated step-corrected opacity $1 - T$.
    pub opacity: f64,
    /// Number of leaf nodes traversed along the ray.
    pub nodes_visited: usize,
    /// Number of empty octree nodes skipped in O(1) without sampling.
    pub nodes_skipped: usize,
    /// Total scalar field evaluations performed along the ray.
    pub voxel_samples: usize,
}

/// Precomputed per-cell metadata used during SVO construction and continuous ghost-apron evaluation.
#[derive(Debug, Clone)]
struct PreparedCell {
    x: f64,
    y: f64,
    z: f64,
    h_kpc: f64,
    h2: f64,
    inv_h: f64,
    norm_num_weight: f64,
    norm_den_weight: f64,
    vol_kpc3: f64,
    log_val: f32,
    log_rho: f32,
    log_temp: f32,
    mach_proxy: f32,
}

/// Complete Simulation-Driven Sparse Voxel Octree (SVO) and Brick Atlas Engine.
#[derive(Debug, Clone)]
pub struct AdaptiveSvo {
    pub config: AdaptiveSvoConfig,
    pub domain_center_kpc: [f64; 3],
    pub domain_half_size_kpc: f64,
    pub nodes: Vec<SvoNode>,
    pub level_histogram: Vec<SvoLevelStat>,
    pub hotspots: Vec<RefinementHotspot>,
    pub total_nodes: usize,
    pub leaf_nodes: usize,
    pub non_empty_leaf_nodes: usize,
    pub empty_leaf_nodes: usize,
    pub empty_space_skip_pct: f64,
    pub effective_uniform_dim: usize,
    pub total_bricks_vram_mb: f64,
    pub uniform_equiv_vram_mb: f64,
    pub memory_savings_factor: f64,
    pub estimated_raymarch_speedup: f64,
    pub build_ms: f64,
    cells: Vec<PreparedCell>,
    is_extensive: bool,
    is_vel: bool,
}

impl AdaptiveSvo {
    /// Build a Simulation-Driven (or Origin-Pinned baseline) Sparse Voxel Octree from any `GasSnapshot`.
    pub fn build(snapshot: &GasSnapshot, config: AdaptiveSvoConfig) -> Self {
        let t0 = Instant::now();
        let max_depth = config.max_depth.clamp(1, 6);
        let brick_size = config.normalized_brick_size();
        let z_red_raw = config
            .redshift
            .filter(|z| z.is_finite())
            .unwrap_or(snapshot.meta.redshift);
        let z_red = if z_red_raw.is_finite() {
            z_red_raw
        } else {
            0.0
        };
        let is_extensive = config.field.is_extensive_density();
        let is_vel = config.field.is_linear_velocity();

        // Determine cubic domain covering the snapshot cleanly
        let (domain_center_kpc, domain_half_size_kpc) = compute_domain_bounds(snapshot);
        let n_cells = snapshot_cell_count(snapshot);

        // Prepare finite-coordinate cells in parallel
        let cells: Vec<PreparedCell> = (0..n_cells)
            .into_par_iter()
            .filter_map(|cid| {
                let x = snapshot.x_kpc[cid] as f64;
                let y = snapshot.y_kpc[cid] as f64;
                let z = snapshot.z_kpc[cid] as f64;
                if !x.is_finite() || !y.is_finite() || !z.is_finite() {
                    return None;
                }
                let nh_raw = snapshot.nh_cm3[cid] as f64;
                let nh = if nh_raw.is_finite() {
                    nh_raw.max(1e-12)
                } else {
                    1e-12
                };
                let temp_raw = snapshot.temp_k[cid] as f64;
                let temp = if temp_raw.is_finite() {
                    temp_raw.max(10.0)
                } else {
                    10.0
                };
                let mass_raw = snapshot.mass_msun[cid] as f64;
                let mass = if mass_raw.is_finite() {
                    mass_raw.max(1.0)
                } else {
                    1.0
                };
                let hsml_raw = snapshot.hsml_kpc[cid] as f64;
                let vol_kpc3 = cell_volume_kpc3(
                    snapshot.mass_msun[cid],
                    snapshot.nh_cm3[cid],
                    snapshot.hsml_kpc[cid],
                );
                let h_from_vol = 2.0 * ((3.0 * vol_kpc3) / (4.0 * std::f64::consts::PI)).cbrt();
                let h_kpc = if hsml_raw.is_finite() && hsml_raw > 0.0 {
                    hsml_raw
                } else if h_from_vol.is_finite() && h_from_vol > 0.0 {
                    h_from_vol
                } else {
                    (domain_half_size_kpc * 0.02).max(0.5)
                };

                let linear_val = evaluate_cell_linear_snapshot(config.field, snapshot, cid, z_red);
                let log_val = if is_vel {
                    if linear_val.is_finite() {
                        linear_val as f32
                    } else {
                        0.0
                    }
                } else if linear_val.is_finite() && linear_val > 1e-55 {
                    linear_val.log10() as f32
                } else {
                    -55.0
                };

                let vx_raw = snapshot.vx_kms[cid] as f64;
                let vy_raw = snapshot.vy_kms[cid] as f64;
                let vz_raw = snapshot.vz_kms[cid] as f64;
                let vx = if vx_raw.is_finite() { vx_raw } else { 0.0 };
                let vy = if vy_raw.is_finite() { vy_raw } else { 0.0 };
                let vz = if vz_raw.is_finite() { vz_raw } else { 0.0 };
                let v_mag_raw = (vx * vx + vy * vy + vz * vz).sqrt();
                let v_mag = if v_mag_raw.is_finite() {
                    v_mag_raw
                } else {
                    vx.hypot(vy).hypot(vz)
                };
                let c_s = (1.380649e-16 * temp / (0.62 * PROTON_MASS_G)).sqrt() * 1e-5;
                let mach_raw = v_mag / c_s.max(5.0);
                let mach_proxy = if mach_raw.is_finite() {
                    mach_raw.min(25.0) as f32
                } else {
                    0.0
                };

                let lin = if linear_val.is_finite() {
                    linear_val
                } else {
                    0.0
                };
                let h_clamped = h_kpc.max(1e-4);
                let h2 = h_clamped * h_clamped;
                let inv_h = 1.0 / h_clamped;
                let kernel_norm_raw = M4_3D_NORM / (h2 * h_clamped);
                let kernel_norm = if kernel_norm_raw.is_finite() {
                    kernel_norm_raw
                } else {
                    0.0
                };
                let num_w_raw = if is_extensive {
                    lin * vol_kpc3 * kernel_norm
                } else {
                    mass * lin * kernel_norm
                };
                let den_w_raw = mass * kernel_norm;
                let norm_num_weight = if num_w_raw.is_finite() {
                    num_w_raw
                } else {
                    0.0
                };
                let norm_den_weight = if den_w_raw.is_finite() {
                    den_w_raw
                } else {
                    0.0
                };

                let log_rho_raw = nh.log10() as f32;
                let log_temp_raw = temp.log10() as f32;
                Some(PreparedCell {
                    x,
                    y,
                    z,
                    h_kpc,
                    h2,
                    inv_h,
                    norm_num_weight,
                    norm_den_weight,
                    vol_kpc3,
                    log_val,
                    log_rho: if log_rho_raw.is_finite() {
                        log_rho_raw
                    } else {
                        -12.0
                    },
                    log_temp: if log_temp_raw.is_finite() {
                        log_temp_raw
                    } else {
                        1.0
                    },
                    mach_proxy,
                })
            })
            .collect();

        let all_ids: Vec<u32> = (0..cells.len() as u32).collect();

        // Compute volume-weighted global mean log10(n_H) once for non-center-fixed local
        // density-excess & filament scoring (avoids Lagrangian equal-mass cell-count bias).
        let global_mean_log_rho: f32 = if cells.is_empty() {
            -5.0
        } else {
            let mut vol_weighted_sum = 0.0_f64;
            let mut vol_total = 0.0_f64;
            let mut unweighted_sum = 0.0_f64;
            let mut cnt = 0usize;
            for c in &cells {
                if c.log_rho.is_finite() {
                    let lr = c.log_rho as f64;
                    unweighted_sum += lr;
                    cnt += 1;
                    if c.vol_kpc3.is_finite() && c.vol_kpc3 > 0.0 {
                        vol_weighted_sum += c.vol_kpc3 * lr;
                        vol_total += c.vol_kpc3;
                    }
                }
            }
            if vol_total.is_finite() && vol_total > 0.0 {
                (vol_weighted_sum / vol_total) as f32
            } else if cnt > 0 {
                (unweighted_sum / cnt as f64) as f32
            } else {
                -5.0
            }
        };

        let mut cfg = config;
        cfg.max_depth = max_depth;
        cfg.brick_size = brick_size;

        let mut nodes: Vec<SvoNode> = Vec::with_capacity(512);
        build_node_recursive(
            &cells,
            None,
            all_ids,
            None,
            0,
            [0, 0, 0],
            domain_center_kpc,
            domain_half_size_kpc,
            &cfg,
            domain_center_kpc,
            domain_half_size_kpc,
            global_mean_log_rho,
            &mut nodes,
        );

        // Compute level histograms & memory/speedup statistics
        let bytes_per_brick = cfg.bytes_per_brick();
        let mb_per_brick = bytes_per_brick as f64 / (1024.0 * 1024.0);
        let mut level_histogram: Vec<SvoLevelStat> = (0..=max_depth)
            .map(|d| {
                let half_d = domain_half_size_kpc / (1u64 << d) as f64;
                SvoLevelStat {
                    depth: d,
                    voxel_size_kpc: (2.0 * half_d) / (brick_size as f64),
                    total_nodes: 0,
                    leaf_nodes: 0,
                    non_empty_leaves: 0,
                    empty_leaves: 0,
                    vram_mb: 0.0,
                }
            })
            .collect();

        let mut leaf_nodes = 0usize;
        let mut non_empty_leaf_nodes = 0usize;
        let mut empty_leaf_nodes = 0usize;
        let mut empty_volume_frac = 0.0_f64;

        for node in &nodes {
            let d = node.depth as usize;
            if let Some(st) = level_histogram.get_mut(d) {
                st.total_nodes += 1;
                if node.is_leaf {
                    leaf_nodes += 1;
                    st.leaf_nodes += 1;
                    if node.empty {
                        empty_leaf_nodes += 1;
                        st.empty_leaves += 1;
                        empty_volume_frac += 1.0 / (8.0_f64.powi(node.depth as i32));
                    } else {
                        non_empty_leaf_nodes += 1;
                        st.non_empty_leaves += 1;
                        st.vram_mb += mb_per_brick;
                    }
                }
            }
        }

        // Empty-space skip percentage combines empty leaf volume and skipped fine capacity
        let empty_space_skip_pct = if leaf_nodes > 0 && empty_volume_frac.is_finite() {
            (empty_volume_frac * 100.0).clamp(0.0, 99.9)
        } else {
            0.0
        };

        // Include coarse interior mip bricks for progressive fallback in total atlas VRAM
        let total_non_empty_bricks = nodes.iter().filter(|n| !n.empty).count().max(1);
        let total_bricks_vram_mb = (total_non_empty_bricks as f64) * mb_per_brick;

        let effective_uniform_dim = brick_size.saturating_mul(1usize << max_depth);
        let uniform_equiv_voxels =
            (effective_uniform_dim as f64).powi(3) * (BRICK_VRAM_BYTES_PER_VOXEL as f64);
        let uniform_equiv_vram_mb = uniform_equiv_voxels / (1024.0 * 1024.0);
        let memory_savings_factor = finite_or(
            uniform_equiv_vram_mb / total_bricks_vram_mb.max(1e-6),
            1.0,
        )
        .max(1.0);

        // Estimate average ray-march step reduction vs marching uniformly at finest resolution
        let weighted_fine_steps: f64 = nodes
            .iter()
            .filter(|n| n.is_leaf)
            .map(|n| {
                let vol_w = 1.0 / 8.0_f64.powi(n.depth as i32);
                if n.empty {
                    // O(1) empty skip costs ~1/brick_size of a fine traversal
                    vol_w * (1.0 / (effective_uniform_dim as f64).max(16.0))
                } else {
                    let step_ratio = 1.0 / (1u64 << max_depth.saturating_sub(n.depth)) as f64;
                    vol_w * step_ratio
                }
            })
            .sum();
        let estimated_raymarch_speedup =
            finite_or(1.0 / weighted_fine_steps.max(0.02), 1.0).clamp(1.0, 50.0);

        let hotspots = detect_refinement_hotspots(
            &nodes,
            domain_center_kpc,
            domain_half_size_kpc,
            max_depth,
            is_vel,
        );

        let total_nodes = nodes.len();
        let build_ms = t0.elapsed().as_secs_f64() * 1000.0;

        Self {
            config: cfg,
            domain_center_kpc,
            domain_half_size_kpc,
            nodes,
            level_histogram,
            hotspots,
            total_nodes,
            leaf_nodes,
            non_empty_leaf_nodes,
            empty_leaf_nodes,
            empty_space_skip_pct,
            effective_uniform_dim,
            total_bricks_vram_mb,
            uniform_equiv_vram_mb,
            memory_savings_factor,
            estimated_raymarch_speedup,
            build_ms,
            cells,
            is_extensive,
            is_vel,
        }
    }

    /// Locate the leaf node containing a world coordinate `pos_kpc`.
    pub fn find_leaf_at(&self, pos_kpc: [f64; 3]) -> Option<&SvoNode> {
        let mut idx = 0usize;
        let root = self.nodes.first()?;
        if !point_in_aabb(pos_kpc, root.center_kpc, root.half_size_kpc) {
            return None;
        }
        loop {
            let node = self.nodes.get(idx)?;
            if node.is_leaf {
                return Some(node);
            }
            let oct = octant_of(pos_kpc, node.center_kpc);
            match node.children[oct] {
                Some(child_id) => {
                    let next = child_id as usize;
                    if next == idx || next >= self.nodes.len() {
                        return Some(node);
                    }
                    idx = next;
                }
                None => return Some(node),
            }
        }
    }

    /// Evaluate the pre-normalized SPH M4 numerator/denominator accumulators at `pos_kpc`
    /// using precomputed per-cell reciprocal kernel constants (zero divisions in the hot loop).
    #[inline]
    fn eval_sph_accum(&self, pos_kpc: [f64; 3], candidate_cells: &[u32]) -> (f64, f64) {
        if !pos_kpc.iter().all(|v| v.is_finite()) {
            return (0.0, 0.0);
        }
        let px = pos_kpc[0];
        let py = pos_kpc[1];
        let pz = pos_kpc[2];
        let cells = &self.cells;
        if self.is_extensive {
            let mut num = 0.0_f64;
            for &cid_u32 in candidate_cells {
                let Some(c) = cells.get(cid_u32 as usize) else {
                    continue;
                };
                let dx = px - c.x;
                let dy = py - c.y;
                let dz = pz - c.z;
                let dist2 = dx * dx + dy * dy + dz * dz;
                if !dist2.is_finite() || dist2 >= c.h2 {
                    continue;
                }
                let w_s = sph_cubic_spline(dist2.sqrt() * c.inv_h);
                let contrib = c.norm_num_weight * w_s;
                if contrib.is_finite() {
                    num += contrib;
                }
            }
            (num, 0.0)
        } else {
            let mut num = 0.0_f64;
            let mut den = 0.0_f64;
            for &cid_u32 in candidate_cells {
                let Some(c) = cells.get(cid_u32 as usize) else {
                    continue;
                };
                let dx = px - c.x;
                let dy = py - c.y;
                let dz = pz - c.z;
                let dist2 = dx * dx + dy * dy + dz * dz;
                if !dist2.is_finite() || dist2 >= c.h2 {
                    continue;
                }
                let w_s = sph_cubic_spline(dist2.sqrt() * c.inv_h);
                let n_contrib = c.norm_num_weight * w_s;
                let d_contrib = c.norm_den_weight * w_s;
                if n_contrib.is_finite() && d_contrib.is_finite() {
                    num += n_contrib;
                    den += d_contrib;
                }
            }
            (num, den)
        }
    }

    #[inline]
    fn finalize_sph_value(&self, num: f64, den: f64) -> f32 {
        if self.is_extensive {
            if num > 1e-55 && num.is_finite() {
                num.log10() as f32
            } else {
                f32::NAN
            }
        } else if den > 0.0 {
            let mean = num / den;
            if self.is_vel {
                if mean.is_finite() {
                    mean as f32
                } else {
                    f32::NAN
                }
            } else if mean > 1e-55 && mean.is_finite() {
                mean.log10() as f32
            } else {
                f32::NAN
            }
        } else {
            f32::NAN
        }
    }

    /// Evaluate the exact continuous SPH M4 scalar field at any world point `pos_kpc`
    /// using `candidate_cells`. Because every brick evaluates the exact same continuous field
    /// formula at shared world coordinates, ghost aprons match adjacent bricks to `< 1e-6`.
    pub fn evaluate_continuous_point(&self, pos_kpc: [f64; 3], candidate_cells: &[u32]) -> f32 {
        let (num, den) = self.eval_sph_accum(pos_kpc, candidate_cells);
        self.finalize_sph_value(num, den)
    }

    /// Evaluate linear density (e.g., `n_H [cm^-3]`) at any world coordinate for exact column-density
    /// integration and Beer-Lambert optical-depth verification.
    pub fn evaluate_continuous_linear(&self, pos_kpc: [f64; 3], candidate_cells: &[u32]) -> f64 {
        let (num, den) = self.eval_sph_accum(pos_kpc, candidate_cells);
        if self.is_extensive {
            num.max(0.0)
        } else if den > 0.0 {
            (num / den).max(0.0)
        } else {
            0.0
        }
    }

    /// Pack a seamless `B^3` logical + 1-voxel ghost-apron (`(B + 2)^3`) GPU texture brick
    /// for node `node_id`.
    ///
    /// Samples the 1-voxel outer apron from the exact same global continuous field so adjacent
    /// bricks share identical values along their interface (`|A_ghost - B_interior| < 1e-5`).
    pub fn pack_ghost_apron_brick(&self, node_id: u32) -> Option<GhostApronBrick> {
        let node = self.nodes.get(node_id as usize)?;
        // Interior nodes at depth >= 2 drop redundant `overlap_cells` to avoid 6x-20x tree
        // memory duplication; fall back to the nearest ancestor retaining `overlap_cells` (depth <= 1).
        if !node.is_leaf && node.overlap_cells.is_empty() && !node.empty {
            let mut cur = node;
            let mut steps = 0usize;
            while let Some(pid) = cur.parent_id {
                steps += 1;
                if steps > self.nodes.len() {
                    break;
                }
                let Some(parent) = self.nodes.get(pid as usize) else {
                    break;
                };
                if !parent.overlap_cells.is_empty() {
                    return Some(self.pack_ghost_apron_brick_from(node, &parent.overlap_cells));
                }
                cur = parent;
            }
        }
        // The build widens every retained `overlap_cells` list by one voxel, so it covers the apron.
        Some(self.pack_ghost_apron_brick_from(node, &node.overlap_cells))
    }

    /// Pack `node`'s brick from `pool`, which must hold every cell touching the padded brick.
    fn pack_ghost_apron_brick_from(&self, node: &SvoNode, pool: &[u32]) -> GhostApronBrick {
        let b = self.config.normalized_brick_size();
        let p = b + 2;
        let p2 = p.saturating_mul(p);
        let total = p.saturating_mul(p2);
        let dx = (2.0 * node.half_size_kpc) / (b as f64);
        let inv_dx = 1.0 / dx;
        let geom_ok = node.half_size_kpc.is_finite()
            && node.half_size_kpc > 0.0
            && node.center_kpc.iter().all(|v| v.is_finite())
            && dx.is_finite()
            && dx > 0.0
            && inv_dx.is_finite();
        let min_x = node.center_kpc[0] - node.half_size_kpc;
        let min_y = node.center_kpc[1] - node.half_size_kpc;
        let min_z = node.center_kpc[2] - node.half_size_kpc;
        let max_idx_f = (p - 1) as f64;

        // Cell-centric scatter into `(B + 2)^3` accumulators: O(sum_c V_c) instead of O(P^3 * C).
        // Iterating cells in pool order preserves exact accumulation order with `eval_sph_accum`.
        let mut num = vec![0.0_f64; total];
        let mut den = if self.is_extensive {
            Vec::new()
        } else {
            vec![0.0_f64; total]
        };

        let is_extensive = self.is_extensive;
        let cells = &self.cells;
        let x0 = min_x - 0.5 * dx;
        let y0 = min_y - 0.5 * dx;
        let z0 = min_z - 0.5 * dx;
        if geom_ok {
            for &cid in pool {
                let Some(c) = cells.get(cid as usize) else {
                    continue;
                };
                if !c.x.is_finite()
                    || !c.y.is_finite()
                    || !c.z.is_finite()
                    || !c.h_kpc.is_finite()
                    || c.h_kpc <= 0.0
                {
                    continue;
                }
                let r_vox = c.h_kpc * inv_dx;
                if !r_vox.is_finite() {
                    continue;
                }

                let gz = (c.z - min_z) * inv_dx + 0.5;
                let z_lo_f = (gz - r_vox).floor();
                let z_hi_f = (gz + r_vox).ceil();
                if !z_lo_f.is_finite() || !z_hi_f.is_finite() || z_hi_f < 0.0 || z_lo_f > max_idx_f {
                    continue;
                }
                let gy = (c.y - min_y) * inv_dx + 0.5;
                let y_lo_f = (gy - r_vox).floor();
                let y_hi_f = (gy + r_vox).ceil();
                if !y_lo_f.is_finite() || !y_hi_f.is_finite() || y_hi_f < 0.0 || y_lo_f > max_idx_f {
                    continue;
                }
                let gx = (c.x - min_x) * inv_dx + 0.5;
                let x_lo_f = (gx - r_vox).floor();
                let x_hi_f = (gx + r_vox).ceil();
                if !x_lo_f.is_finite() || !x_hi_f.is_finite() || x_hi_f < 0.0 || x_lo_f > max_idx_f {
                    continue;
                }

                let iz0 = z_lo_f.max(0.0) as usize;
                let iz1 = (z_hi_f as usize).min(p - 1);
                let iy0 = y_lo_f.max(0.0) as usize;
                let iy1 = (y_hi_f as usize).min(p - 1);
                let ix0 = x_lo_f.max(0.0) as usize;
                let ix1 = (x_hi_f as usize).min(p - 1);

                let cz_rel = z0 - c.z;
                let cy_rel = y0 - c.y;
                let cx_rel = x0 - c.x;
                let h2 = c.h2;
                let inv_h = c.inv_h;
                let nw = c.norm_num_weight;

                if is_extensive {
                    for pz in iz0..=iz1 {
                        let dz = (pz as f64).mul_add(dx, cz_rel);
                        let dz2 = dz * dz;
                        if !dz2.is_finite() || dz2 >= h2 {
                            continue;
                        }
                        let slab_off = pz * p2;
                        for py in iy0..=iy1 {
                            let dy = (py as f64).mul_add(dx, cy_rel);
                            let dyz2 = dy.mul_add(dy, dz2);
                            if !dyz2.is_finite() || dyz2 >= h2 {
                                continue;
                            }
                            let row_off = slab_off + py * p;
                            for px in ix0..=ix1 {
                                let dx_v = (px as f64).mul_add(dx, cx_rel);
                                let dist2 = dx_v.mul_add(dx_v, dyz2);
                                if !dist2.is_finite() || dist2 >= h2 {
                                    continue;
                                }
                                let w_s = sph_cubic_spline(dist2.sqrt() * inv_h);
                                num[row_off + px] += nw * w_s;
                            }
                        }
                    }
                } else {
                    let dw = c.norm_den_weight;
                    for pz in iz0..=iz1 {
                        let dz = (pz as f64).mul_add(dx, cz_rel);
                        let dz2 = dz * dz;
                        if !dz2.is_finite() || dz2 >= h2 {
                            continue;
                        }
                        let slab_off = pz * p2;
                        for py in iy0..=iy1 {
                            let dy = (py as f64).mul_add(dx, cy_rel);
                            let dyz2 = dy.mul_add(dy, dz2);
                            if !dyz2.is_finite() || dyz2 >= h2 {
                                continue;
                            }
                            let row_off = slab_off + py * p;
                            for px in ix0..=ix1 {
                                let dx_v = (px as f64).mul_add(dx, cx_rel);
                                let dist2 = dx_v.mul_add(dx_v, dyz2);
                                if !dist2.is_finite() || dist2 >= h2 {
                                    continue;
                                }
                                let w_s = sph_cubic_spline(dist2.sqrt() * inv_h);
                                let idx = row_off + px;
                                num[idx] += nw * w_s;
                                den[idx] += dw * w_s;
                            }
                        }
                    }
                }
            }
        }

        let mut values = Vec::with_capacity(total);
        let mut min_val = f32::INFINITY;
        let mut max_val = f32::NEG_INFINITY;
        let mut non_empty_voxels = 0usize;
        if is_extensive {
            for &n_val in &num {
                let v = self.finalize_sph_value(n_val, 0.0);
                if v.is_finite() {
                    non_empty_voxels += 1;
                    if v < min_val {
                        min_val = v;
                    }
                    if v > max_val {
                        max_val = v;
                    }
                }
                values.push(v);
            }
        } else {
            for (&n_val, &d_val) in num.iter().zip(den.iter()) {
                let v = self.finalize_sph_value(n_val, d_val);
                if v.is_finite() {
                    non_empty_voxels += 1;
                    if v < min_val {
                        min_val = v;
                    }
                    if v > max_val {
                        max_val = v;
                    }
                }
                values.push(v);
            }
        }
        if !min_val.is_finite() {
            min_val = if node.min_val.is_finite() {
                node.min_val
            } else {
                -6.0
            };
            max_val = if node.max_val.is_finite() {
                node.max_val.max(min_val + 1e-3)
            } else {
                min_val + 1e-3
            };
        }

        let v_cap = max_val.abs().max(min_val.abs()).max(1.0);
        let mut quantized_u8 = Vec::with_capacity(total);
        if self.is_vel {
            for &v in &values {
                quantized_u8.push(quantize_linear_velocity(v, v_cap));
            }
        } else {
            for &v in &values {
                quantized_u8.push(quantize_log10_raymarch(v, min_val, max_val));
            }
        }

        GhostApronBrick {
            node_id: node.id,
            depth: node.depth,
            morton_key: node.morton_key,
            center_kpc: node.center_kpc,
            half_size_kpc: node.half_size_kpc,
            logical_dim: b,
            padded_dim: p,
            voxel_size_kpc: dx,
            min_val,
            max_val,
            non_empty_voxels,
            vram_bytes: self.config.bytes_per_brick(),
            values,
            quantized_u8,
        }
    }

    /// Frustum-cull, prioritize (`screen_area * gradient_weight / distance` + sightline boost),
    /// and schedule progressive coarse-to-fine bricks under a strict VRAM budget via [`BrickPool`].
    pub fn plan_streaming_bricks(
        &self,
        camera: &CameraFrustum,
        sightline: Option<SightlineRay>,
        vram_budget_mb: f64,
        sightline_boost: f64,
    ) -> BrickStreamPlan {
        let bytes_per_brick = self.config.bytes_per_brick().max(1);
        let boost = if sightline_boost.is_finite() {
            sightline_boost.max(1.0)
        } else {
            1.0
        };
        let finest_dx = self
            .level_histogram
            .last()
            .map(|l| l.voxel_size_kpc)
            .filter(|v| v.is_finite())
            .unwrap_or(1.0)
            .max(1e-6);

        let mut total_non_empty = 0usize;
        let mut visible_nodes: Vec<(&SvoNode, f64, bool)> = Vec::new();

        for node in &self.nodes {
            if node.empty {
                continue;
            }
            total_non_empty += 1;
            if !camera.intersects_aabb(node.center_kpc, node.half_size_kpc) {
                continue;
            }
            let area = camera.projected_screen_area(node.center_kpc, node.half_size_kpc);
            let dist = camera.distance_to(node.center_kpc).max(node.half_size_kpc * 0.25);
            let grad_s = if node.gradient_score.is_finite() {
                node.gradient_score.max(0.0) as f64
            } else {
                0.0
            };
            let grad_w = 1.0 + grad_s * 2.5;
            let hits_ray = sightline
                .map(|r| r.intersects_aabb(node.center_kpc, node.half_size_kpc))
                .unwrap_or(false);
            let ray_mult = if hits_ray { boost } else { 1.0 };
            let priority_raw = (area * grad_w / dist) * ray_mult;
            let priority = if priority_raw.is_finite() {
                priority_raw
            } else {
                0.0
            };
            visible_nodes.push((node, priority, hits_ray));
        }

        let frustum_visible_nodes = visible_nodes.len();
        let frustum_culled_nodes = total_non_empty.saturating_sub(frustum_visible_nodes);
        let frustum_cull_pct = if total_non_empty > 0 {
            (frustum_culled_nodes as f64 / total_non_empty as f64) * 100.0
        } else {
            0.0
        };

        // Split into progressive coarse fallback bricks (depth <= 1) and fine bricks (depth >= 2)
        let mut coarse: Vec<(&SvoNode, f64, bool)> = Vec::new();
        let mut fine: Vec<(&SvoNode, f64, bool)> = Vec::new();
        for item in visible_nodes {
            if item.0.depth <= 1 {
                coarse.push(item);
            } else {
                fine.push(item);
            }
        }

        coarse.sort_by(|a, b| {
            a.0.depth
                .cmp(&b.0.depth)
                .then_with(|| b.1.total_cmp(&a.1))
                .then_with(|| a.0.id.cmp(&b.0.id))
        });
        fine.sort_by(|a, b| b.1.total_cmp(&a.1).then_with(|| a.0.id.cmp(&b.0.id)));

        let mut pool = BrickPool::new(vram_budget_mb);
        let mut selected: Vec<SelectedBrickEntry> = Vec::new();

        // First reserve progressive coarse ancestors (guaranteed zero-stutter fallback)
        for (node, priority, hits_ray) in coarse {
            if pool
                .resident_bytes()
                .checked_add(bytes_per_brick)
                .is_none_or(|sum| sum > pool.budget_bytes())
            {
                break;
            }
            // Boost coarse fallback priority slightly above evictable fine leaves unless budget is tiny
            let coarse_prio = priority + if node.depth == 0 { 1e9 } else { 1e6 };
            if pool.touch_or_insert(node.id, coarse_prio, bytes_per_brick) {
                let step_scale = finite_or(node.voxel_size_kpc / finest_dx, 1.0).max(1.0);
                selected.push(SelectedBrickEntry {
                    node_id: node.id,
                    depth: node.depth,
                    tier: "coarse_fallback".to_string(),
                    morton_key: node.morton_key,
                    center_kpc: node.center_kpc,
                    half_size_kpc: node.half_size_kpc,
                    voxel_size_kpc: node.voxel_size_kpc,
                    priority_score: priority,
                    intersects_sightline: hits_ray,
                    beer_lambert_step_scale: step_scale,
                    vram_bytes: bytes_per_brick,
                });
            }
        }

        // Next schedule fine bricks in strict descending priority order while respecting VRAM ceiling.
        // Track `min_resident_fine_prio` in O(1) so saturation terminates immediately without scanning `selected`.
        let mut min_resident_fine_prio = f64::INFINITY;
        for (node, priority, hits_ray) in fine {
            if pool
                .resident_bytes()
                .checked_add(bytes_per_brick)
                .is_none_or(|sum| sum > pool.budget_bytes())
                && priority <= min_resident_fine_prio
            {
                break;
            }
            if pool.touch_or_insert(node.id, priority, bytes_per_brick) {
                min_resident_fine_prio = min_resident_fine_prio.min(priority);
                let step_scale = finite_or(node.voxel_size_kpc / finest_dx, 1.0).max(1.0);
                selected.push(SelectedBrickEntry {
                    node_id: node.id,
                    depth: node.depth,
                    tier: "fine_leaf".to_string(),
                    morton_key: node.morton_key,
                    center_kpc: node.center_kpc,
                    half_size_kpc: node.half_size_kpc,
                    voxel_size_kpc: node.voxel_size_kpc,
                    priority_score: priority,
                    intersects_sightline: hits_ray,
                    beer_lambert_step_scale: step_scale,
                    vram_bytes: bytes_per_brick,
                });
            }
        }

        // Keep only entries still resident in the LRU pool after any evictions
        selected.retain(|s| pool.contains(s.node_id));
        let progressive_coarse_count = selected
            .iter()
            .filter(|s| s.tier == "coarse_fallback")
            .count();
        let fine_leaf_count = selected.iter().filter(|s| s.tier == "fine_leaf").count();

        BrickStreamPlan {
            total_non_empty_nodes: total_non_empty,
            frustum_visible_nodes,
            frustum_culled_nodes,
            frustum_cull_pct,
            progressive_coarse_count,
            fine_leaf_count,
            vram_budget_bytes: pool.budget_bytes(),
            resident_vram_bytes: pool.resident_bytes(),
            evicted_count: pool.evictions(),
            beer_lambert_step_ref_kpc: finest_dx,
            selected,
        }
    }

    /// Deterministically plan the optimal SVO brick set & LOD level for progressive zoom-in
    /// from an IGM box (`Mpc`) into an individual galaxy halo (`kpc`) at `req.target_kpc`,
    /// strictly respecting the GPU VRAM brick budget.
    pub fn plan_igm_to_galaxy_zoom(&self, req: &IgmZoomRequest) -> IgmZoomLodPlan {
        let bytes_per_brick = self.config.bytes_per_brick().max(1);
        let zoom_scale_kpc = if req.zoom_scale_kpc.is_finite() {
            req.zoom_scale_kpc.max(0.25)
        } else {
            self.domain_half_size_kpc.max(1.0)
        };
        let target_kpc = [
            if req.target_kpc[0].is_finite() {
                req.target_kpc[0]
            } else {
                self.domain_center_kpc[0]
            },
            if req.target_kpc[1].is_finite() {
                req.target_kpc[1]
            } else {
                self.domain_center_kpc[1]
            },
            if req.target_kpc[2].is_finite() {
                req.target_kpc[2]
            } else {
                self.domain_center_kpc[2]
            },
        ];
        let regime = ZoomScaleRegime::from_scale_kpc(zoom_scale_kpc);
        let camera = req.effective_camera();
        let boost = if req.sightline_boost.is_finite() {
            req.sightline_boost.max(1.0)
        } else {
            1.0
        };
        let finest_dx = self
            .level_histogram
            .last()
            .map(|l| l.voxel_size_kpc)
            .filter(|v| v.is_finite())
            .unwrap_or(1.0)
            .max(1e-6);

        // Compute monotonic target LOD depth from zoom ratio (domain_half_size / zoom_scale_kpc):
        // At full IGM scale (ratio ~ 1), target_lod_depth = 1 (coarse overview);
        // Each 2x zoom-in increments target_lod_depth by 1 up to max_depth.
        let max_depth = self.config.max_depth.clamp(1, 6);
        let domain_hw = if self.domain_half_size_kpc.is_finite() && self.domain_half_size_kpc > 0.0
        {
            self.domain_half_size_kpc
        } else {
            1.0
        };
        let zoom_ratio = finite_or(domain_hw / zoom_scale_kpc, 1.0).max(1.0);
        let desired_from_zoom = if zoom_ratio <= 1.05 {
            1u8
        } else {
            (1.0 + zoom_ratio.log2().floor()).clamp(1.0, max_depth as f64) as u8
        };
        // Also ensure deep zoom near finest brick scale always reaches max_depth.
        let finest_half = domain_hw / (1u64 << max_depth.min(62)) as f64;
        let target_lod_depth = if zoom_scale_kpc <= finest_half * 2.5 {
            max_depth
        } else {
            desired_from_zoom.clamp(1, max_depth)
        };

        // Compute effective strict VRAM byte budget (combining vram_budget_mb and optional max_bricks)
        let vram_mb = req
            .vram_budget_mb
            .filter(|v| v.is_finite())
            .unwrap_or(self.config.vram_budget_mb);
        let mb_bytes = vram_mb_to_budget_bytes(vram_mb);
        let effective_budget_bytes = match req.max_bricks {
            Some(cap) => mb_bytes.min(cap.saturating_mul(bytes_per_brick)),
            None => mb_bytes,
        };
        let total_brick_slots = effective_budget_bytes / bytes_per_brick;

        let mut total_non_empty = 0usize;
        let mut frustum_visible_nodes = 0usize;
        for node in &self.nodes {
            if node.empty {
                continue;
            }
            total_non_empty += 1;
            if camera.intersects_aabb(node.center_kpc, node.half_size_kpc) {
                frustum_visible_nodes += 1;
            }
        }

        let mut coarse: Vec<(&SvoNode, f64, bool)> = Vec::new();
        let mut fine: Vec<(&SvoNode, f64, bool, bool)> = Vec::new();

        // Top-down octree LOD cut from root so parent-child `local_desired_depth` transitions
        // never drop a visible octant subtree.
        if !self.nodes.is_empty() {
            let mut stack: Vec<u32> = Vec::with_capacity(64);
            stack.push(0);
            while let Some(node_id) = stack.pop() {
                let Some(node) = self.nodes.get(node_id as usize) else {
                    continue;
                };
                if node.empty || !camera.intersects_aabb(node.center_kpc, node.half_size_kpc) {
                    continue;
                }

                let dist_to_target =
                    aabb_point_distance(node.center_kpc, node.half_size_kpc, target_kpc);
                let local_desired_depth = if !dist_to_target.is_finite() {
                    1u8
                } else if dist_to_target <= zoom_scale_kpc * 1.25 {
                    target_lod_depth
                } else {
                    let ratio = (dist_to_target / zoom_scale_kpc).max(1.0);
                    let falloff = if ratio.is_finite() {
                        ratio.log2().floor().max(0.0) as u8
                    } else {
                        target_lod_depth
                    };
                    target_lod_depth.saturating_sub(falloff).max(1)
                };

                let target_focus_w = if dist_to_target.is_finite() {
                    let ratio = dist_to_target / zoom_scale_kpc;
                    let denom = 1.0 + ratio * ratio;
                    if denom.is_finite() {
                        1.0 / denom
                    } else {
                        0.0
                    }
                } else {
                    0.0
                };
                let grad_s = if node.gradient_score.is_finite() {
                    node.gradient_score.max(0.0) as f64
                } else {
                    0.0
                };
                let dens_s = if node.density_excess_dex.is_finite() {
                    node.density_excess_dex.max(0.0) as f64
                } else {
                    0.0
                };
                let fil_s = if node.filament_score.is_finite() {
                    node.filament_score.max(0.0) as f64
                } else {
                    0.0
                };
                let physics_w = 1.0 + grad_s * 2.0 + dens_s * 0.75 + fil_s * 1.5;
                let screen_area = camera.projected_screen_area(node.center_kpc, node.half_size_kpc);
                let cam_dist = camera
                    .distance_to(node.center_kpc)
                    .max(node.half_size_kpc * 0.25);
                let hits_ray = req
                    .sightline
                    .map(|r| r.intersects_aabb(node.center_kpc, node.half_size_kpc))
                    .unwrap_or(false);
                let ray_mult = if hits_ray { boost } else { 1.0 };
                let depth_match_bonus = if node.depth == local_desired_depth {
                    1.5
                } else {
                    1.0
                };
                let priority_raw = (screen_area / cam_dist)
                    * physics_w
                    * (0.25 + 4.0 * target_focus_w)
                    * depth_match_bonus
                    * ray_mult;
                let priority = if priority_raw.is_finite() {
                    priority_raw
                } else {
                    0.0
                };

                if node.depth <= 1 {
                    coarse.push((node, priority, hits_ray));
                    if !node.is_leaf && (node.depth == 0 || local_desired_depth >= 2) {
                        for cid in node.children.into_iter().flatten() {
                            stack.push(cid);
                        }
                    }
                } else if node.is_leaf || node.depth >= local_desired_depth {
                    let contains_target =
                        point_in_aabb(target_kpc, node.center_kpc, node.half_size_kpc);
                    fine.push((node, priority, hits_ray, contains_target));
                } else {
                    for cid in node.children.into_iter().flatten() {
                        stack.push(cid);
                    }
                }
            }
        }

        let frustum_culled_nodes = total_non_empty.saturating_sub(frustum_visible_nodes);

        // Deterministic sort:
        // - coarse by (depth asc, priority desc, id asc)
        // - fine by (contains_target desc, priority desc, depth desc, id asc)
        coarse.sort_by(|a, b| {
            a.0.depth
                .cmp(&b.0.depth)
                .then_with(|| b.1.total_cmp(&a.1))
                .then_with(|| a.0.id.cmp(&b.0.id))
        });
        fine.sort_by(|a, b| {
            b.3.cmp(&a.3)
                .then_with(|| b.1.total_cmp(&a.1))
                .then_with(|| b.0.depth.cmp(&a.0.depth))
                .then_with(|| a.0.id.cmp(&b.0.id))
        });

        // Reserve coarse fallback bricks while always leaving at least one slot for fine target
        // bricks when zoomed in (including the single-slot `total_brick_slots == 1` budget case).
        let coarse_cap = if fine.is_empty() || target_lod_depth <= 1 {
            coarse.len().min(total_brick_slots)
        } else {
            total_brick_slots / 2
        };

        let mut pool = BrickPool::with_budget_bytes(effective_budget_bytes);
        let mut selected: Vec<SelectedBrickEntry> = Vec::new();

        for (node, priority, hits_ray) in coarse.into_iter().take(coarse_cap) {
            if pool
                .resident_bytes()
                .checked_add(bytes_per_brick)
                .is_none_or(|sum| sum > pool.budget_bytes())
            {
                break;
            }
            let coarse_prio = priority + if node.depth == 0 { 1e9 } else { 1e6 };
            if pool.touch_or_insert(node.id, coarse_prio, bytes_per_brick) {
                let step_scale = finite_or(node.voxel_size_kpc / finest_dx, 1.0).max(1.0);
                selected.push(SelectedBrickEntry {
                    node_id: node.id,
                    depth: node.depth,
                    tier: "coarse_fallback".to_string(),
                    morton_key: node.morton_key,
                    center_kpc: node.center_kpc,
                    half_size_kpc: node.half_size_kpc,
                    voxel_size_kpc: node.voxel_size_kpc,
                    priority_score: priority,
                    intersects_sightline: hits_ray,
                    beer_lambert_step_scale: step_scale,
                    vram_bytes: bytes_per_brick,
                });
            }
        }

        let mut min_resident_fine_prio = f64::INFINITY;
        for (node, priority, hits_ray, contains_target) in fine {
            let pool_prio = if contains_target {
                priority + 1e12
            } else {
                priority
            };
            if pool
                .resident_bytes()
                .checked_add(bytes_per_brick)
                .is_none_or(|sum| sum > pool.budget_bytes())
                && pool_prio <= min_resident_fine_prio
            {
                break;
            }
            if pool.touch_or_insert(node.id, pool_prio, bytes_per_brick) {
                min_resident_fine_prio = min_resident_fine_prio.min(pool_prio);
                let step_scale = finite_or(node.voxel_size_kpc / finest_dx, 1.0).max(1.0);
                selected.push(SelectedBrickEntry {
                    node_id: node.id,
                    depth: node.depth,
                    tier: "fine_target".to_string(),
                    morton_key: node.morton_key,
                    center_kpc: node.center_kpc,
                    half_size_kpc: node.half_size_kpc,
                    voxel_size_kpc: node.voxel_size_kpc,
                    priority_score: priority,
                    intersects_sightline: hits_ray,
                    beer_lambert_step_scale: step_scale,
                    vram_bytes: bytes_per_brick,
                });
            }
        }

        selected.retain(|s| pool.contains(s.node_id));

        let progressive_coarse_count = selected
            .iter()
            .filter(|s| s.tier == "coarse_fallback")
            .count();
        let fine_target_count = selected.iter().filter(|s| s.tier == "fine_target").count();
        let finest_selected_depth = selected.iter().map(|s| s.depth).max().unwrap_or(0);

        let mut target_brick_depth = 0u8;
        let mut target_voxel_size_kpc = self
            .nodes
            .first()
            .map(|n| n.voxel_size_kpc)
            .unwrap_or(finest_dx);
        let mut found_target_brick = false;
        for entry in &selected {
            if point_in_aabb(target_kpc, entry.center_kpc, entry.half_size_kpc)
                && (!found_target_brick || entry.depth > target_brick_depth)
            {
                found_target_brick = true;
                target_brick_depth = entry.depth;
                target_voxel_size_kpc = entry.voxel_size_kpc;
            }
        }

        IgmZoomLodPlan {
            target_kpc,
            zoom_scale_kpc,
            regime,
            target_lod_depth,
            finest_selected_depth,
            target_brick_depth,
            target_voxel_size_kpc,
            frustum_visible_nodes,
            frustum_culled_nodes,
            progressive_coarse_count,
            fine_target_count,
            vram_budget_bytes: pool.budget_bytes(),
            resident_vram_bytes: pool.resident_bytes(),
            evicted_count: pool.evictions(),
            selected,
        }
    }

    /// Plan a progressive zoom-in trajectory from IGM scales (`Mpc`) down to an individual
    /// galaxy (`kpc`) at `target_kpc` across a sequence of `zoom_scales_kpc`.
    pub fn plan_igm_zoom_sequence(
        &self,
        target_kpc: [f64; 3],
        zoom_scales_kpc: &[f64],
        vram_budget_mb: Option<f64>,
    ) -> Vec<IgmZoomLodPlan> {
        zoom_scales_kpc
            .iter()
            .map(|&scale_kpc| {
                let mut req = IgmZoomRequest::new(target_kpc, scale_kpc);
                req.vram_budget_mb = vram_budget_mb;
                self.plan_igm_to_galaxy_zoom(&req)
            })
            .collect()
    }

    /// Analytical SVO Ray-Marcher with **empty-space skipping** and **Beer-Lambert step-size
    /// opacity correction** (`alpha = 1 - exp(-kappa * n * ds)`) across LOD boundaries.
    pub fn raymarch_svo(
        &self,
        ray: SightlineRay,
        kappa_cm2: f64,
        step_subdivisions: usize,
    ) -> SvoRaymarchResult {
        let dir = normalize3(ray.direction, [0.0, 0.0, 1.0]);
        let mut leaf_spans: Vec<(f64, f64, u32)> = Vec::with_capacity(64);
        if let Some(prep_ray) = PreparedSightlineRay::new(ray.origin_kpc, dir) {
            self.collect_ray_leaves(0, prep_ray, &mut leaf_spans);
        }
        // Sort front-to-back; on shared coplanar boundary edges (identical t0), prefer non-empty leaves first
        leaf_spans.sort_by(|a, b| {
            a.0.total_cmp(&b.0).then_with(|| {
                let ea = self.nodes.get(a.2 as usize).is_none_or(|n| n.empty);
                let eb = self.nodes.get(b.2 as usize).is_none_or(|n| n.empty);
                ea.cmp(&eb)
            })
        });

        let sub = step_subdivisions.clamp(1, 8) as f64;
        let kappa = if kappa_cm2.is_finite() {
            kappa_cm2.max(0.0)
        } else {
            0.0
        };
        let mut column_cm2 = 0.0_f64;
        let mut nodes_visited = 0usize;
        let mut nodes_skipped = 0usize;
        let mut voxel_samples = 0usize;
        let mut t_cursor = 0.0_f64;

        for (t0, t1, node_id) in leaf_spans {
            let seg_start = t0.max(t_cursor);
            if t1 <= seg_start + 1e-12 {
                continue;
            }
            let Some(node) = self.nodes.get(node_id as usize) else {
                continue;
            };
            nodes_visited += 1;
            t_cursor = t1;
            if node.empty {
                nodes_skipped += 1;
                continue;
            }

            const MAX_SVO_RAYMARCH_STEPS: usize = 262_144;
            let seg_len = t1 - seg_start;
            if !seg_len.is_finite() || seg_len <= 0.0 {
                continue;
            }
            let ds_target = (node.voxel_size_kpc / sub).max(1e-4);
            let raw_steps = (seg_len / ds_target).ceil();
            let n_steps = if raw_steps.is_finite() {
                (raw_steps as usize).clamp(1, MAX_SVO_RAYMARCH_STEPS)
            } else {
                MAX_SVO_RAYMARCH_STEPS
            };
            let ds = seg_len / (n_steps as f64);
            let ds_cm = ds * KPC_CM;
            let mut seg_val_sum = 0.0_f64;

            for i in 0..n_steps {
                let t = seg_start + (i as f64 + 0.5) * ds;
                let pos = [
                    ray.origin_kpc[0] + dir[0] * t,
                    ray.origin_kpc[1] + dir[1] * t,
                    ray.origin_kpc[2] + dir[2] * t,
                ];
                let v = self.evaluate_continuous_linear(pos, &node.overlap_cells);
                if v.is_finite() {
                    seg_val_sum += v;
                }
            }
            voxel_samples += n_steps;
            let seg_col = seg_val_sum * ds_cm;
            if seg_col.is_finite() {
                let sum = column_cm2 + seg_col;
                column_cm2 = if sum.is_finite() { sum } else { f64::MAX };
            }
        }

        // Exact Beer-Lambert step-size-invariant transmittance: prod exp(-d_tau_i) == exp(-sum d_tau_i)
        if !column_cm2.is_finite() || column_cm2 < 0.0 {
            column_cm2 = 0.0;
        }
        let tau = if kappa > 0.0 && column_cm2 > 0.0 {
            (kappa * column_cm2).min(f64::MAX)
        } else {
            0.0
        };
        let transmittance = (-tau).exp();

        SvoRaymarchResult {
            column_density_cm2: column_cm2,
            optical_depth: tau,
            transmittance,
            opacity: 1.0 - transmittance,
            nodes_visited,
            nodes_skipped,
            voxel_samples,
        }
    }

    /// Uniform dense baseline ray-marcher (no empty-space skipping) for exact accuracy validation.
    pub fn raymarch_dense_baseline(
        &self,
        ray: SightlineRay,
        kappa_cm2: f64,
        step_kpc: f64,
    ) -> SvoRaymarchResult {
        let dir = normalize3(ray.direction, [0.0, 0.0, 1.0]);
        let norm_ray = SightlineRay {
            origin_kpc: ray.origin_kpc,
            direction: dir,
        };
        let empty_res = SvoRaymarchResult {
            column_density_cm2: 0.0,
            optical_depth: 0.0,
            transmittance: 1.0,
            opacity: 0.0,
            nodes_visited: 0,
            nodes_skipped: 0,
            voxel_samples: 0,
        };
        let Some(root) = self.nodes.first() else {
            return empty_res;
        };
        let Some((t0, t1)) = norm_ray.intersect_aabb(self.domain_center_kpc, self.domain_half_size_kpc) else {
            return empty_res;
        };

        const MAX_DENSE_RAYMARCH_STEPS: usize = 262_144;
        let seg_len = t1 - t0;
        if !seg_len.is_finite() || seg_len <= 0.0 {
            return empty_res;
        }
        let ds_target = if step_kpc.is_finite() {
            step_kpc.max(1e-3)
        } else {
            1.0
        };
        let raw_steps = (seg_len / ds_target).ceil();
        let n_steps = if raw_steps.is_finite() {
            (raw_steps as usize).clamp(1, MAX_DENSE_RAYMARCH_STEPS)
        } else {
            MAX_DENSE_RAYMARCH_STEPS
        };
        let ds = seg_len / (n_steps as f64);
        let ds_cm = ds * KPC_CM;
        let all_cells = &root.overlap_cells;

        let val_sum: f64 = if n_steps >= 64 && n_steps.saturating_mul(all_cells.len()) >= 16_384 {
            // Deterministic chunked parallel summation in fixed chunk order
            let n_threads = rayon::current_num_threads().max(1);
            let chunk_size = n_steps.div_ceil(n_threads).max(16);
            let n_chunks = n_steps.div_ceil(chunk_size);
            let partials: Vec<f64> = (0..n_chunks)
                .into_par_iter()
                .map(|c| {
                    let start = c * chunk_size;
                    let end = (start + chunk_size).min(n_steps);
                    let mut acc = 0.0_f64;
                    for i in start..end {
                        let t = t0 + (i as f64 + 0.5) * ds;
                        let pos = [
                            norm_ray.origin_kpc[0] + dir[0] * t,
                            norm_ray.origin_kpc[1] + dir[1] * t,
                            norm_ray.origin_kpc[2] + dir[2] * t,
                        ];
                        let v = self.evaluate_continuous_linear(pos, all_cells);
                        if v.is_finite() {
                            acc += v;
                        }
                    }
                    acc
                })
                .collect();
            partials.iter().sum()
        } else {
            let mut acc = 0.0_f64;
            for i in 0..n_steps {
                let t = t0 + (i as f64 + 0.5) * ds;
                let pos = [
                    norm_ray.origin_kpc[0] + dir[0] * t,
                    norm_ray.origin_kpc[1] + dir[1] * t,
                    norm_ray.origin_kpc[2] + dir[2] * t,
                ];
                let v = self.evaluate_continuous_linear(pos, all_cells);
                if v.is_finite() {
                    acc += v;
                }
            }
            acc
        };

        let mut column_cm2 = val_sum * ds_cm;
        if !column_cm2.is_finite() {
            column_cm2 = if val_sum.is_finite() && val_sum > 0.0 && ds_cm > 0.0 {
                f64::MAX
            } else {
                0.0
            };
        } else if column_cm2 < 0.0 {
            column_cm2 = 0.0;
        }
        let kappa = if kappa_cm2.is_finite() {
            kappa_cm2.max(0.0)
        } else {
            0.0
        };
        let tau = if kappa > 0.0 && column_cm2 > 0.0 {
            (kappa * column_cm2).min(f64::MAX)
        } else {
            0.0
        };
        let transmittance = (-tau).exp();

        SvoRaymarchResult {
            column_density_cm2: column_cm2,
            optical_depth: tau,
            transmittance,
            opacity: 1.0 - transmittance,
            nodes_visited: 1,
            nodes_skipped: 0,
            voxel_samples: n_steps,
        }
    }

    fn collect_ray_leaves(
        &self,
        node_idx: usize,
        ray: PreparedSightlineRay,
        out: &mut Vec<(f64, f64, u32)>,
    ) {
        let Some(node) = self.nodes.get(node_idx) else {
            return;
        };
        let Some((t0, t1)) = ray.intersect_aabb(node.center_kpc, node.half_size_kpc) else {
            return;
        };
        if node.is_leaf {
            out.push((t0, t1, node.id));
            return;
        }
        for child_opt in node.children.iter().flatten() {
            let next = *child_opt as usize;
            if next == node_idx {
                continue;
            }
            self.collect_ray_leaves(next, ray, out);
        }
    }

    /// Generate a 2D midplane diagnostic slice (`z = center_z`, `y = center_y`, or `x = center_x`)
    /// together with the projected octree leaf brick rectangles intersecting that plane.
    pub fn render_midplane_slice(&self, axis: &str, resolution: usize) -> SvoMidplaneSlice {
        let res = resolution.clamp(32, 192);
        let (ax, ax_idx): (&'static str, u8) = match axis.trim().to_ascii_lowercase().as_str() {
            "x" => ("x", 0),
            "y" => ("y", 1),
            _ => ("z", 2),
        };
        let hw = self.domain_half_size_kpc;
        let c = self.domain_center_kpc;
        let span = 2.0 * hw;
        let inv_span = 1.0 / span;
        let total = res * res;
        let dx_pix = span / (res as f64);
        let inv_dx_pix = 1.0 / dx_pix;
        if !hw.is_finite()
            || hw <= 0.0
            || !c.iter().all(|v| v.is_finite())
            || !span.is_finite()
            || !inv_span.is_finite()
            || !dx_pix.is_finite()
            || dx_pix <= 0.0
            || !inv_dx_pix.is_finite()
        {
            return SvoMidplaneSlice {
                axis: ax.to_string(),
                resolution: res,
                domain_half_size_kpc: 1.0,
                min_val: -6.0,
                max_val: 0.0,
                values: vec![-6.5; total],
                bricks: Vec::new(),
            };
        }
        let max_idx_f = (res - 1) as f64;
        let coords: Vec<f64> = (0..res)
            .map(|i| -hw + ((i as f64 + 0.5) / (res as f64)) * span)
            .collect();

        let hotspot_ids: std::collections::HashSet<u32> =
            self.hotspots.iter().map(|h| h.node_id).collect();

        let mut bricks = Vec::new();
        let mut has_empty_leaf_with_overlap = false;
        for node in &self.nodes {
            if !node.is_leaf
                || !node.half_size_kpc.is_finite()
                || node.half_size_kpc < 0.0
                || !node.center_kpc.iter().all(|v| v.is_finite())
            {
                continue;
            }
            let (plane_c, u_c, v_c) = match ax_idx {
                0 => (
                    node.center_kpc[0] - c[0],
                    node.center_kpc[1] - c[1],
                    node.center_kpc[2] - c[2],
                ),
                1 => (
                    node.center_kpc[1] - c[1],
                    node.center_kpc[0] - c[0],
                    node.center_kpc[2] - c[2],
                ),
                _ => (
                    node.center_kpc[2] - c[2],
                    node.center_kpc[0] - c[0],
                    node.center_kpc[1] - c[1],
                ),
            };
            if !plane_c.is_finite() || plane_c.abs() > node.half_size_kpc + 1e-9 {
                continue;
            }
            if node.empty && !node.overlap_cells.is_empty() {
                has_empty_leaf_with_overlap = true;
            }
            let u0 = (((u_c - node.half_size_kpc) + hw) * inv_span).clamp(0.0, 1.0) as f32;
            let u1 = (((u_c + node.half_size_kpc) + hw) * inv_span).clamp(0.0, 1.0) as f32;
            let v0 = (((v_c - node.half_size_kpc) + hw) * inv_span).clamp(0.0, 1.0) as f32;
            let v1 = (((v_c + node.half_size_kpc) + hw) * inv_span).clamp(0.0, 1.0) as f32;
            bricks.push(SliceBrickBox {
                node_id: node.id,
                depth: node.depth,
                u0,
                v0,
                u1,
                v1,
                empty: node.empty,
                gradient_score: node.gradient_score,
                is_hotspot: hotspot_ids.contains(&node.id),
            });
        }

        // Cell-centric 2D scatter: reject cells that do not cross the midplane in O(1),
        // then scatter each crossing cell's 2D footprint onto the slice in parallel.
        let is_extensive = self.is_extensive;
        let scatter_chunk = |chunk: &[PreparedCell], num: &mut [f64], den: &mut [f64]| {
            for cell in chunk {
                if !cell.x.is_finite()
                    || !cell.y.is_finite()
                    || !cell.z.is_finite()
                    || !cell.h2.is_finite()
                    || cell.h2 <= 0.0
                {
                    continue;
                }
                let (p_diff, u_rel, v_rel) = match ax_idx {
                    0 => (c[0] - cell.x, cell.y - c[1], cell.z - c[2]),
                    1 => (c[1] - cell.y, cell.x - c[0], cell.z - c[2]),
                    _ => (c[2] - cell.z, cell.x - c[0], cell.y - c[1]),
                };
                let dp2 = p_diff * p_diff;
                if !dp2.is_finite() || dp2 >= cell.h2 {
                    continue;
                }
                let r_pix = (cell.h2 - dp2).sqrt() * inv_dx_pix;
                if !r_pix.is_finite() {
                    continue;
                }
                let v_center_pix = (v_rel + hw) * inv_dx_pix - 0.5;
                let v_lo_f = (v_center_pix - r_pix).floor();
                let v_hi_f = (v_center_pix + r_pix).ceil();
                if !v_lo_f.is_finite() || !v_hi_f.is_finite() || v_hi_f < 0.0 || v_lo_f > max_idx_f {
                    continue;
                }
                let u_center_pix = (u_rel + hw) * inv_dx_pix - 0.5;
                let u_lo_f = (u_center_pix - r_pix).floor();
                let u_hi_f = (u_center_pix + r_pix).ceil();
                if !u_lo_f.is_finite() || !u_hi_f.is_finite() || u_hi_f < 0.0 || u_lo_f > max_idx_f {
                    continue;
                }
                let v0 = v_lo_f.max(0.0) as usize;
                let v1 = (v_hi_f as usize).min(res - 1);
                let u0 = u_lo_f.max(0.0) as usize;
                let u1 = (u_hi_f as usize).min(res - 1);
                let h2 = cell.h2;
                let inv_h = cell.inv_h;
                let nw = cell.norm_num_weight;

                if is_extensive {
                    for row in v0..=v1 {
                        let dv = coords[row] - v_rel;
                        let dpv2 = dv.mul_add(dv, dp2);
                        if !dpv2.is_finite() || dpv2 >= h2 {
                            continue;
                        }
                        let row_off = row * res;
                        for (col, &u_coord) in coords.iter().enumerate().take(u1 + 1).skip(u0) {
                            let du = u_coord - u_rel;
                            let dist2 = du.mul_add(du, dpv2);
                            if !dist2.is_finite() || dist2 >= h2 {
                                continue;
                            }
                            let w_s = sph_cubic_spline(dist2.sqrt() * inv_h);
                            num[row_off + col] += nw * w_s;
                        }
                    }
                } else {
                    let dw = cell.norm_den_weight;
                    for row in v0..=v1 {
                        let dv = coords[row] - v_rel;
                        let dpv2 = dv.mul_add(dv, dp2);
                        if !dpv2.is_finite() || dpv2 >= h2 {
                            continue;
                        }
                        let row_off = row * res;
                        for (col, &u_coord) in coords.iter().enumerate().take(u1 + 1).skip(u0) {
                            let du = u_coord - u_rel;
                            let dist2 = du.mul_add(du, dpv2);
                            if !dist2.is_finite() || dist2 >= h2 {
                                continue;
                            }
                            let w_s = sph_cubic_spline(dist2.sqrt() * inv_h);
                            let idx = row_off + col;
                            num[idx] += nw * w_s;
                            den[idx] += dw * w_s;
                        }
                    }
                }
            }
        };

        let (num, den) = if self.cells.len() >= 1_024 {
            self.cells
                .par_chunks(1_024)
                .fold(
                    || {
                        (
                            vec![0.0_f64; total],
                            if is_extensive {
                                Vec::new()
                            } else {
                                vec![0.0_f64; total]
                            },
                        )
                    },
                    |(mut num_acc, mut den_acc), chunk| {
                        scatter_chunk(chunk, &mut num_acc, &mut den_acc);
                        (num_acc, den_acc)
                    },
                )
                .reduce(
                    || {
                        (
                            vec![0.0_f64; total],
                            if is_extensive {
                                Vec::new()
                            } else {
                                vec![0.0_f64; total]
                            },
                        )
                    },
                    |(mut na, mut da), (nb, db)| {
                        for (a, b) in na.iter_mut().zip(nb.iter()) {
                            *a += *b;
                        }
                        if !is_extensive {
                            for (a, b) in da.iter_mut().zip(db.iter()) {
                                *a += *b;
                            }
                        }
                        (na, da)
                    },
                )
        } else {
            let mut num = vec![0.0_f64; total];
            let mut den = if is_extensive {
                Vec::new()
            } else {
                vec![0.0_f64; total]
            };
            scatter_chunk(&self.cells, &mut num, &mut den);
            (num, den)
        };

        let mut values = vec![f32::NAN; total];
        let mut min_val = f32::INFINITY;
        let mut max_val = f32::NEG_INFINITY;
        for (row, &v_world) in coords.iter().enumerate() {
            let row_off = row * res;
            for (col, &u_world) in coords.iter().enumerate() {
                let idx = row_off + col;
                let n_val = num[idx];
                let d_val = if is_extensive { 0.0 } else { den[idx] };
                if n_val == 0.0 && d_val == 0.0 {
                    continue;
                }
                if has_empty_leaf_with_overlap {
                    let pos = match ax_idx {
                        0 => [c[0], c[1] + u_world, c[2] + v_world],
                        1 => [c[0] + u_world, c[1], c[2] + v_world],
                        _ => [c[0] + u_world, c[1] + v_world, c[2]],
                    };
                    if self.find_leaf_at(pos).is_none_or(|leaf| leaf.empty) {
                        continue;
                    }
                }
                let val = self.finalize_sph_value(n_val, d_val);
                if val.is_finite() {
                    if val < min_val {
                        min_val = val;
                    }
                    if val > max_val {
                        max_val = val;
                    }
                }
                values[idx] = val;
            }
        }
        if !min_val.is_finite() {
            min_val = -6.0;
            max_val = 0.0;
        }
        if !max_val.is_finite() || (max_val - min_val).abs() < 1e-4 {
            max_val = min_val + 1.0;
        }
        let empty_sentinel = min_val - 0.5;
        for v in &mut values {
            if !v.is_finite() {
                *v = empty_sentinel;
            }
        }

        SvoMidplaneSlice {
            axis: ax.to_string(),
            resolution: res,
            domain_half_size_kpc: hw,
            min_val,
            max_val,
            values,
            bricks,
        }
    }

    /// Return a compact list of 3D non-empty leaf bounding boxes for the WebGL2 wireframe overlay.
    pub fn wireframe_bricks_3d(&self, max_count: usize) -> Vec<WireframeBrick3D> {
        let hotspot_ids: std::collections::HashSet<u32> =
            self.hotspots.iter().map(|h| h.node_id).collect();
        let mut items: Vec<WireframeBrick3D> = self
            .nodes
            .iter()
            .filter(|n| n.is_leaf && !n.empty)
            .map(|n| WireframeBrick3D {
                node_id: n.id,
                depth: n.depth,
                center_kpc: n.center_kpc,
                half_size_kpc: n.half_size_kpc,
                gradient_score: n.gradient_score,
                peak_val: n.max_val,
                is_hotspot: hotspot_ids.contains(&n.id),
            })
            .collect();

        // Prioritize hotspots and highest-depth/gradient bricks so the 3D wireframe highlights key features
        items.sort_by(|a, b| {
            b.is_hotspot
                .cmp(&a.is_hotspot)
                .then_with(|| b.depth.cmp(&a.depth))
                .then_with(|| b.gradient_score.total_cmp(&a.gradient_score))
        });
        items.truncate(max_count.max(1));
        items
    }
}

/// Convenience helper: build an [`AdaptiveSvo`] and optionally a [`SpatialIndex`] isn't needed
/// because the SVO builds its own exact octree overlap index in a single pass.
pub fn build_adaptive_svo(
    snapshot: &GasSnapshot,
    _index: Option<&SpatialIndex>,
    config: AdaptiveSvoConfig,
) -> AdaptiveSvo {
    AdaptiveSvo::build(snapshot, config)
}

/// Configuration for the deterministic Adaptive Spatial SVO micro-benchmark (`POST /api/svo/benchmark`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoBenchmarkConfig {
    /// Physical scalar field to voxelize and benchmark (default `VolumeField::NH`).
    pub field: VolumeField,
    /// Maximum octree depth `1..=5` (default `4`).
    pub max_depth: u8,
    /// Logical brick dimension `8` or `16` (default `16`).
    pub brick_size: usize,
    /// Maximum number of active leaf bricks to voxelize in parallel via Rayon (default `16`, `1..=32`).
    pub brick_count: usize,
    /// Number of deterministic sightline rays to trace through SVO vs. dense baseline (default `16`).
    pub ray_count: usize,
    /// Smoothing-length refinement factor (default `1.0`).
    pub h_alpha: f64,
    /// Physical gradient contrast threshold (default `0.35`).
    pub grad_threshold: f64,
}

impl Default for SvoBenchmarkConfig {
    fn default() -> Self {
        Self {
            field: VolumeField::NH,
            max_depth: 4,
            brick_size: 16,
            brick_count: 16,
            ray_count: 16,
            h_alpha: 1.0,
            grad_threshold: 0.35,
        }
    }
}

/// Deterministic wall-clock & compression benchmark report for the Adaptive Spatial SVO engine.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SvoBenchmarkReport {
    pub source_label: String,
    pub snapshot_cells: usize,
    pub field: String,
    pub max_depth: u8,
    pub brick_size: usize,
    pub padded_brick_size: usize,
    pub effective_uniform_dim: usize,
    pub rayon_threads: usize,
    pub octree_build_ms: f64,
    pub brick_build_ms: f64,
    pub brick_mcells_per_sec: f64,
    pub sampled_bricks: usize,
    pub voxels_per_brick: usize,
    pub total_voxels_built: usize,
    pub total_nodes: usize,
    pub total_leaf_bricks: usize,
    pub active_leaf_bricks: usize,
    pub empty_leaf_bricks: usize,
    pub empty_space_skip_fraction: f64,
    pub empty_space_skip_pct: f64,
    pub dense_equivalent_mb: f64,
    pub svo_sparse_mb: f64,
    pub memory_compression_ratio: f64,
    pub ray_count: usize,
    pub sightline_traversal_us: f64,
    pub dense_traversal_us: f64,
    pub traversal_speedup_x: f64,
    pub svo_voxel_samples: usize,
    pub dense_voxel_samples: usize,
    pub ray_nodes_visited: usize,
    pub ray_nodes_skipped: usize,
    pub column_density_rel_diff: f64,
    pub total_elapsed_ms: f64,
}

#[inline]
fn finite_or(val: f64, fallback: f64) -> f64 {
    if val.is_finite() {
        val
    } else {
        fallback
    }
}

/// Run a deterministic wall-clock micro-benchmark of the Adaptive Spatial SVO engine on `snapshot`:
/// 1. Fresh octree construction (`octree_build_ms`)
/// 2. Rayon-parallel ghost-apron brick voxelization on up to `brick_count` active leaf bricks
///    (`brick_build_ms`, `brick_mcells_per_sec`)
/// 3. Sparse VRAM compression & empty-space skip accounting (`memory_compression_ratio`,
///    `empty_space_skip_fraction`, `dense_equivalent_mb`, `svo_sparse_mb`)
/// 4. 16-ray sightline traversal benchmark comparing SVO empty-space skipping against dense baseline
///    (`sightline_traversal_us`, `dense_traversal_us`, `traversal_speedup_x`, `column_density_rel_diff`).
pub fn run_svo_benchmark(snapshot: &GasSnapshot, config: SvoBenchmarkConfig) -> SvoBenchmarkReport {
    let t_total = Instant::now();
    let max_depth = config.max_depth.clamp(1, 5);
    let brick_size = if config.brick_size <= 8 { 8 } else { 16 };
    let target_bricks = config.brick_count.clamp(1, 32);
    let ray_count = config.ray_count.clamp(4, 64);

    let svo_cfg = AdaptiveSvoConfig {
        field: config.field,
        refinement_mode: RefinementMode::SimulationDriven,
        max_depth,
        brick_size,
        h_alpha: finite_or(config.h_alpha, 1.0).clamp(0.1, 4.0),
        grad_threshold: finite_or(config.grad_threshold, 0.35).clamp(0.05, 3.0),
        ..Default::default()
    };

    // 1. Fresh Adaptive SVO octree construction
    let t_octree = Instant::now();
    let svo = AdaptiveSvo::build(snapshot, svo_cfg);
    let octree_build_ms = (t_octree.elapsed().as_secs_f64() * 1000.0).max(1e-3);

    // 2. Deterministic selection of top active fine leaf bricks + Rayon-parallel brick voxelization
    let mut active_leaf_ids: Vec<(u8, f32, u32)> = svo
        .nodes
        .iter()
        .filter(|n| n.is_leaf && !n.empty)
        .map(|n| (n.depth, n.gradient_score, n.id))
        .collect();
    active_leaf_ids.sort_by(|a, b| {
        b.0.cmp(&a.0)
            .then_with(|| b.1.total_cmp(&a.1))
            .then_with(|| a.2.cmp(&b.2))
    });
    let mut sample_ids: Vec<u32> = active_leaf_ids
        .into_iter()
        .take(target_bricks)
        .map(|(_, _, id)| id)
        .collect();
    if sample_ids.is_empty() && !svo.nodes.is_empty() {
        sample_ids.push(0);
    }

    let t_bricks = Instant::now();
    let packed_bricks: Vec<GhostApronBrick> = sample_ids
        .par_iter()
        .filter_map(|&nid| svo.pack_ghost_apron_brick(nid))
        .collect();
    let brick_build_ms = (t_bricks.elapsed().as_secs_f64() * 1000.0).max(1e-3);

    let padded_dim = svo.config.padded_brick_size();
    let voxels_per_brick = padded_dim.saturating_mul(padded_dim).saturating_mul(padded_dim);
    let sampled_bricks = packed_bricks.len();
    let total_voxels_built = sampled_bricks.saturating_mul(voxels_per_brick);
    let brick_mcells_per_sec = finite_or(
        (total_voxels_built as f64) / ((brick_build_ms / 1000.0).max(1e-6) * 1.0e6),
        0.0,
    )
    .max(1e-4);

    // 3. Exact occupancy & memory compression metrics
    let active_leaf_bricks = svo.non_empty_leaf_nodes;
    let empty_space_skip_pct = finite_or(svo.empty_space_skip_pct, 0.0).clamp(0.0, 100.0);
    let empty_space_skip_fraction = (empty_space_skip_pct / 100.0).clamp(0.0, 1.0);
    let dense_equivalent_mb = finite_or(svo.uniform_equiv_vram_mb, 1.0).max(1e-4);
    let svo_sparse_mb = finite_or(svo.total_bricks_vram_mb, 1e-4).max(1e-4);
    let memory_compression_ratio =
        finite_or(dense_equivalent_mb / svo_sparse_mb, 1.0).max(1.0);

    // 4. Deterministic 16-ray sightline traversal benchmark: SVO vs. dense baseline
    let side = (ray_count as f64).sqrt().ceil().max(2.0) as usize;
    let c = svo.domain_center_kpc;
    let hw = svo.domain_half_size_kpc.max(1.0);
    let mut rays: Vec<SightlineRay> = Vec::with_capacity(ray_count);
    'outer: for iy in 0..side {
        let fy = if side > 1 {
            -0.65 + 1.30 * (iy as f64) / ((side - 1) as f64)
        } else {
            0.0
        };
        for ix in 0..side {
            let fx = if side > 1 {
                -0.65 + 1.30 * (ix as f64) / ((side - 1) as f64)
            } else {
                0.0
            };
            rays.push(SightlineRay {
                origin_kpc: [c[0] + fx * hw, c[1] + fy * hw, c[2] - 1.10 * hw],
                direction: [0.0, 0.0, 1.0],
            });
            if rays.len() >= ray_count {
                break 'outer;
            }
        }
    }

    let kappa_cm2 = 1.0e-21;
    let t_svo_rays = Instant::now();
    let svo_ray_results: Vec<SvoRaymarchResult> = rays
        .iter()
        .map(|&ray| svo.raymarch_svo(ray, kappa_cm2, 1))
        .collect();
    let svo_rays_us_total = (t_svo_rays.elapsed().as_secs_f64() * 1.0e6).max(0.1);
    let sightline_traversal_us =
        finite_or(svo_rays_us_total / (rays.len().max(1) as f64), 1.0).max(0.01);

    let dense_step_kpc = (2.0 * hw) / 48.0;
    let t_dense_rays = Instant::now();
    let dense_ray_results: Vec<SvoRaymarchResult> = rays
        .iter()
        .map(|&ray| svo.raymarch_dense_baseline(ray, kappa_cm2, dense_step_kpc))
        .collect();
    let dense_rays_us_total = (t_dense_rays.elapsed().as_secs_f64() * 1.0e6).max(0.1);
    let dense_traversal_us =
        finite_or(dense_rays_us_total / (rays.len().max(1) as f64), 1.0).max(0.01);
    let traversal_speedup_x =
        finite_or(dense_traversal_us / sightline_traversal_us.max(1e-3), 1.0).clamp(0.01, 10_000.0);

    let svo_voxel_samples: usize = svo_ray_results.iter().map(|r| r.voxel_samples).sum();
    let dense_voxel_samples: usize = dense_ray_results.iter().map(|r| r.voxel_samples).sum();
    let ray_nodes_visited: usize = svo_ray_results.iter().map(|r| r.nodes_visited).sum();
    let ray_nodes_skipped: usize = svo_ray_results.iter().map(|r| r.nodes_skipped).sum();

    let mut rel_diff_sum = 0.0_f64;
    let mut rel_diff_n = 0usize;
    for (s_res, d_res) in svo_ray_results.iter().zip(dense_ray_results.iter()) {
        let denom = d_res.column_density_cm2.max(s_res.column_density_cm2);
        if denom > 1.0e10 {
            let diff = (s_res.column_density_cm2 - d_res.column_density_cm2).abs() / denom;
            if diff.is_finite() {
                rel_diff_sum += diff;
                rel_diff_n += 1;
            }
        }
    }
    let column_density_rel_diff = if rel_diff_n > 0 {
        finite_or(rel_diff_sum / (rel_diff_n as f64), 0.0).clamp(0.0, 10.0)
    } else {
        0.0
    };

    let total_elapsed_ms = (t_total.elapsed().as_secs_f64() * 1000.0).max(1e-3);

    SvoBenchmarkReport {
        source_label: snapshot.meta.name.clone(),
        snapshot_cells: snapshot.len(),
        field: svo.config.field.canonical_name(),
        max_depth: svo.config.max_depth,
        brick_size: svo.config.normalized_brick_size(),
        padded_brick_size: padded_dim,
        effective_uniform_dim: svo.effective_uniform_dim,
        rayon_threads: rayon::current_num_threads(),
        octree_build_ms: finite_or(octree_build_ms, 0.01),
        brick_build_ms: finite_or(brick_build_ms, 0.01),
        brick_mcells_per_sec,
        sampled_bricks,
        voxels_per_brick,
        total_voxels_built,
        total_nodes: svo.total_nodes,
        total_leaf_bricks: svo.leaf_nodes,
        active_leaf_bricks,
        empty_leaf_bricks: svo.empty_leaf_nodes,
        empty_space_skip_fraction,
        empty_space_skip_pct,
        dense_equivalent_mb,
        svo_sparse_mb,
        memory_compression_ratio,
        ray_count: rays.len(),
        sightline_traversal_us,
        dense_traversal_us,
        traversal_speedup_x,
        svo_voxel_samples,
        dense_voxel_samples,
        ray_nodes_visited,
        ray_nodes_skipped,
        column_density_rel_diff,
        total_elapsed_ms: finite_or(total_elapsed_ms, 0.01),
    }
}

#[allow(clippy::too_many_arguments)]
fn build_node_recursive(
    cells: &[PreparedCell],
    contained_opt: Option<&[u32]>,
    overlap: Vec<u32>,
    parent_id: Option<u32>,
    depth: u8,
    grid_coord: [u32; 3],
    center_kpc: [f64; 3],
    half_size_kpc: f64,
    cfg: &AdaptiveSvoConfig,
    domain_center: [f64; 3],
    domain_half_size: f64,
    global_mean_log_rho: f32,
    nodes: &mut Vec<SvoNode>,
) -> u32 {
    let id = u32::try_from(nodes.len()).unwrap_or(u32::MAX);
    let max_depth = cfg.max_depth.clamp(1, 6);
    let brick_size = cfg.normalized_brick_size();
    let geom_ok = half_size_kpc.is_finite()
        && half_size_kpc > 0.0
        && center_kpc.iter().all(|v| v.is_finite());
    let voxel_size_kpc = if geom_ok {
        (2.0 * half_size_kpc) / (brick_size as f64)
    } else {
        0.0
    };

    let (
        min_val,
        max_val,
        mean_val,
        empty,
        cell_count,
        h_min_f32,
        gradient_score,
        density_excess_dex,
        filament_score,
        should_refine,
        refinement_reason,
        child_contained,
    ) = {
        let contained: &[u32] = contained_opt.unwrap_or(&overlap);

        let is_touching = |c: &PreparedCell| -> bool {
            let margin = half_size_kpc + c.h_kpc;
            (c.x - center_kpc[0]).abs() <= margin
                && (c.y - center_kpc[1]).abs() <= margin
                && (c.z - center_kpc[2]).abs() <= margin
        };

        let mut min_val = f32::INFINITY;
        let mut max_val = f32::NEG_INFINITY;
        let mut sum_val = 0.0_f64;
        let mut h_min = f64::INFINITY;
        let mut min_rho = f32::INFINITY;
        let mut max_rho = f32::NEG_INFINITY;
        let mut min_temp = f32::INFINITY;
        let mut max_temp = f32::NEG_INFINITY;
        let mut max_mach = 0.0_f32;
        let mut finite_count = 0usize;

        let empty_threshold = cfg.effective_empty_log_threshold();

        // `overlap` below the root includes the one-voxel ghost-apron margin; compute touching
        // counts and local statistics inline without allocating a temporary `touching_cells` Vec.
        let mut accum_cell = |c: &PreparedCell| -> bool {
            let mut above_threshold = false;
            if c.log_val.is_finite() {
                finite_count += 1;
                if c.log_val < min_val {
                    min_val = c.log_val;
                }
                if c.log_val > max_val {
                    max_val = c.log_val;
                }
                sum_val += c.log_val as f64;
                if cfg.field.is_linear_velocity() || c.log_val > empty_threshold {
                    above_threshold = true;
                }
            }
            if c.h_kpc.is_finite() && c.h_kpc > 0.0 && c.h_kpc < h_min {
                h_min = c.h_kpc;
            }
            if c.log_rho.is_finite() {
                if c.log_rho < min_rho {
                    min_rho = c.log_rho;
                }
                if c.log_rho > max_rho {
                    max_rho = c.log_rho;
                }
            }
            if c.log_temp.is_finite() {
                if c.log_temp < min_temp {
                    min_temp = c.log_temp;
                }
                if c.log_temp > max_temp {
                    max_temp = c.log_temp;
                }
            }
            if c.mach_proxy.is_finite() && c.mach_proxy > max_mach {
                max_mach = c.mach_proxy;
            }
            above_threshold
        };

        let touching_count: usize = if !contained.is_empty() {
            let mut any_above_threshold = false;
            for &cid in contained {
                if accum_cell(&cells[cid as usize]) {
                    any_above_threshold = true;
                }
            }
            // If contained cells alone look empty/sub-threshold, check touching overlap cells
            // whose smoothing spheres reach into this node so dense neighbors are never skipped.
            let mut overlap_touching = 0usize;
            if !any_above_threshold {
                for &cid in &overlap {
                    let c = &cells[cid as usize];
                    if is_touching(c) {
                        overlap_touching += 1;
                        accum_cell(c);
                    }
                }
            }
            if depth == 0 {
                overlap.len()
            } else if contained.len() >= 2 {
                // Every contained cell is within `half_size_kpc <= half_size_kpc + h_kpc`, so
                // `touching_count >= contained.len() >= 2`.
                contained.len().max(overlap_touching)
            } else if overlap_touching > 0 {
                overlap_touching
            } else {
                // `contained.len() == 1`: we only need to know whether `touching_count >= 2`.
                let mut count = 0usize;
                for &cid in &overlap {
                    if is_touching(&cells[cid as usize]) {
                        count += 1;
                        if count >= 2 {
                            break;
                        }
                    }
                }
                count
            }
        } else if depth == 0 {
            for &cid in &overlap {
                accum_cell(&cells[cid as usize]);
            }
            overlap.len()
        } else {
            let mut count = 0usize;
            for &cid in &overlap {
                let c = &cells[cid as usize];
                if is_touching(c) {
                    count += 1;
                    accum_cell(c);
                }
            }
            count
        };

        let empty = touching_count == 0
            || finite_count == 0
            || (!cfg.field.is_linear_velocity() && max_val <= empty_threshold);

        if empty || !min_val.is_finite() {
            min_val = empty_threshold;
            max_val = empty_threshold;
        }
        let mean_val = if finite_count > 0 {
            let m = (sum_val / finite_count as f64) as f32;
            if m.is_finite() { m } else { min_val }
        } else {
            min_val
        };

        let delta_rho = if max_rho.is_finite() && min_rho.is_finite() {
            (max_rho - min_rho).max(0.0)
        } else {
            0.0
        };
        let delta_temp = if max_temp.is_finite() && min_temp.is_finite() {
            (max_temp - min_temp).max(0.0)
        } else {
            0.0
        };
        let shock_term = ((max_mach - 2.0).max(0.0) * 0.12).min(1.5);
        // Gradient contrast score combining density contrast, thermal phase transition, and shocks
        let gradient_score_raw = if contained.len() >= 2 || (!empty && touching_count >= 2) {
            delta_rho + 0.65 * delta_temp + shock_term
        } else {
            0.0
        };
        let gradient_score = if gradient_score_raw.is_finite() {
            gradient_score_raw
        } else {
            0.0
        };

        // Non-center-fixed local density excess above global mean log10(n_H) [dex]
        let density_excess_dex = if !empty && max_rho.is_finite() && !contained.is_empty() {
            let ex = (max_rho - global_mean_log_rho).max(0.0);
            if ex.is_finite() { ex } else { 0.0 }
        } else {
            0.0
        };

        // Non-center-fixed 1D cosmic-web filamentarity score in [0, 1] from spatial covariance
        // of overdense cells inside this node (filtering out diffuse background cells so a
        // filament embedded in a coarse halo still triggers refinement at every octree level).
        let filament_score = if !empty && contained.len() >= 3 && density_excess_dex > 0.1 {
            compute_filament_anisotropy(cells, contained, global_mean_log_rho)
        } else {
            0.0
        };

        let h_min_f32 = if h_min.is_finite() {
            h_min as f32
        } else if geom_ok {
            let fallback_h = (2.0 * half_size_kpc) as f32;
            if fallback_h.is_finite() { fallback_h } else { 0.0 }
        } else {
            0.0
        };

        let child_half = half_size_kpc * 0.5;
        let can_subdivide = geom_ok && child_half.is_finite() && child_half > 0.0;

        // Determine whether this node should subdivide
        let (should_refine, refinement_reason) = if empty {
            (false, "empty".to_string())
        } else if !can_subdivide {
            (false, "min_scale".to_string())
        } else if depth >= max_depth {
            (false, "max_depth".to_string())
        } else {
            match cfg.refinement_mode {
                RefinementMode::SimulationDriven => {
                    // Only subdivide if at least min_cells_to_refine cells lie inside (or overlap if small)
                    let enough_cells = contained.len() >= cfg.min_cells_to_refine
                        || (depth == 0 && overlap.len() >= cfg.min_cells_to_refine);
                    if !enough_cells {
                        (false, "coarse".to_string())
                    } else {
                        // Purely local, non-center-fixed physical significance triggers
                        let h_trigger =
                            cfg.h_alpha.is_finite() && h_min < cfg.h_alpha * voxel_size_kpc;
                        let grad_trigger = cfg.grad_threshold.is_finite()
                            && (gradient_score as f64) >= cfg.grad_threshold;
                        let density_trigger = cfg.density_excess_threshold_dex.is_finite()
                            && (density_excess_dex as f64) >= cfg.density_excess_threshold_dex;
                        let filament_trigger = cfg.filament_threshold.is_finite()
                            && (filament_score as f64) >= cfg.filament_threshold;
                        match (h_trigger, grad_trigger, density_trigger, filament_trigger) {
                            (true, true, _, _) => (true, "h+gradient".to_string()),
                            (true, false, _, _) => (true, "h_resolution".to_string()),
                            (false, true, _, _) => (true, "gradient".to_string()),
                            (false, false, _, true) => (true, "filament".to_string()),
                            (false, false, true, false) => (true, "density_excess".to_string()),
                            (false, false, false, false) => (false, "coarse".to_string()),
                        }
                    }
                }
                RefinementMode::OriginPinned => {
                    // Concentric origin-pinned baseline: refine nodes overlapping an inner shell around r = 0
                    let dx = center_kpc[0] - domain_center[0];
                    let dy = center_kpc[1] - domain_center[1];
                    let dz = center_kpc[2] - domain_center[2];
                    let dist_to_origin = (dx * dx + dy * dy + dz * dz).sqrt();
                    let target_r = domain_half_size * 0.55_f64.powi(depth as i32);
                    let near_origin = dist_to_origin - half_size_kpc * 1.25 <= target_r;
                    if depth == 0 || near_origin {
                        (true, "origin_pinned".to_string())
                    } else {
                        (false, "coarse".to_string())
                    }
                }
            }
        };

        let mut child_contained: [Vec<u32>; 8] = Default::default();
        if should_refine {
            for &cid in contained {
                let c = &cells[cid as usize];
                let oct = octant_of([c.x, c.y, c.z], center_kpc);
                child_contained[oct].push(cid);
            }
        }

        (
            min_val,
            max_val,
            mean_val,
            empty,
            u32::try_from(contained.len()).unwrap_or(u32::MAX),
            h_min_f32,
            gradient_score,
            density_excess_dex,
            filament_score,
            should_refine,
            refinement_reason,
            child_contained,
        )
    };

    // Pack level-prefixed 63-bit Morton key
    let morton_local = morton3_encode(grid_coord[0], grid_coord[1], grid_coord[2]);
    let morton_key = ((depth as u64) << 56) | (morton_local & 0x00ff_ffff_ffff_ffff);

    if !should_refine {
        nodes.push(SvoNode {
            id,
            parent_id,
            children: [None; 8],
            is_leaf: true,
            depth,
            morton_key,
            grid_coord,
            center_kpc,
            half_size_kpc,
            voxel_size_kpc,
            min_val,
            max_val,
            mean_val,
            empty,
            cell_count,
            h_min_kpc: h_min_f32,
            gradient_score,
            density_excess_dex,
            filament_score,
            refinement_reason,
            overlap_cells: overlap,
        });
        return id;
    }

    let child_half = half_size_kpc * 0.5;
    let child_pad = child_half + (2.0 * child_half) / (brick_size as f64);

    // Single-pass classification of parent `overlap` into all 8 child octants (avoids 8x random cell lookups).
    let cx_lo = center_kpc[0] - child_half;
    let cx_hi = center_kpc[0] + child_half;
    let cy_lo = center_kpc[1] - child_half;
    let cy_hi = center_kpc[1] + child_half;
    let cz_lo = center_kpc[2] - child_half;
    let cz_hi = center_kpc[2] + child_half;

    let mut child_overlaps: [Vec<u32>; 8] = Default::default();
    for &cid in &overlap {
        let c = &cells[cid as usize];
        // One extra child voxel so the list also covers the ghost apron; same float
        // expression as pack_ghost_apron_brick's `padded_half + h`.
        let margin = child_pad + c.h_kpc;
        let x_lo = (c.x - cx_lo).abs() <= margin;
        let x_hi = (c.x - cx_hi).abs() <= margin;
        if !(x_lo || x_hi) {
            continue;
        }
        let y_lo = (c.y - cy_lo).abs() <= margin;
        let y_hi = (c.y - cy_hi).abs() <= margin;
        if !(y_lo || y_hi) {
            continue;
        }
        let z_lo = (c.z - cz_lo).abs() <= margin;
        let z_hi = (c.z - cz_hi).abs() <= margin;
        if !(z_lo || z_hi) {
            continue;
        }
        let x_mask = u8::from(x_lo) | (u8::from(x_hi) << 1);
        let y_mask = u8::from(y_lo) | (u8::from(y_hi) << 1);
        let z_mask = u8::from(z_lo) | (u8::from(z_hi) << 1);
        for oz in 0..2usize {
            if (z_mask & (1 << oz)) == 0 {
                continue;
            }
            for oy in 0..2usize {
                if (y_mask & (1 << oy)) == 0 {
                    continue;
                }
                for ox in 0..2usize {
                    if (x_mask & (1 << ox)) == 0 {
                        continue;
                    }
                    child_overlaps[(oz << 2) | (oy << 1) | ox].push(cid);
                }
            }
        }
    }

    // Retain `overlap_cells` only on root/coarse fallback interior nodes (depth <= 1);
    // drop redundant interior overlap lists at depth >= 2 to prevent 6x-20x memory duplication.
    let overlap_len = overlap.len();
    let retained_overlap = if depth <= 1 { overlap } else { Vec::new() };
    let should_parallel = depth <= 2 || overlap_len >= 16_384;

    if should_parallel {
        let child_inputs: Vec<(usize, Vec<u32>, Vec<u32>)> = child_contained
            .into_iter()
            .zip(child_overlaps)
            .enumerate()
            .map(|(oct, (cc, co))| (oct, cc, co))
            .collect();

        // Rayon-parallelize the 8 octree branches into independent local node arrays,
        // then merge in deterministic octant order so node IDs and layout match sequential DFS.
        let subtrees: Vec<Vec<SvoNode>> = child_inputs
            .into_par_iter()
            .map(|(oct, oct_contained, child_overlap)| {
                let ox = (oct & 1) as u32;
                let oy = ((oct >> 1) & 1) as u32;
                let oz = ((oct >> 2) & 1) as u32;
                let child_center = [
                    if ox == 1 { cx_hi } else { cx_lo },
                    if oy == 1 { cy_hi } else { cy_lo },
                    if oz == 1 { cz_hi } else { cz_lo },
                ];
                let child_coord = [
                    (grid_coord[0] << 1) | ox,
                    (grid_coord[1] << 1) | oy,
                    (grid_coord[2] << 1) | oz,
                ];

                let mut sub_nodes = Vec::with_capacity(64);
                build_node_recursive(
                    cells,
                    Some(&oct_contained),
                    child_overlap,
                    None,
                    depth + 1,
                    child_coord,
                    child_center,
                    child_half,
                    cfg,
                    domain_center,
                    domain_half_size,
                    global_mean_log_rho,
                    &mut sub_nodes,
                );
                sub_nodes
            })
            .collect();

        nodes.push(SvoNode {
            id,
            parent_id,
            children: [None; 8],
            is_leaf: false,
            depth,
            morton_key,
            grid_coord,
            center_kpc,
            half_size_kpc,
            voxel_size_kpc,
            min_val,
            max_val,
            mean_val,
            empty,
            cell_count,
            h_min_kpc: h_min_f32,
            gradient_score,
            density_excess_dex,
            filament_score,
            refinement_reason,
            overlap_cells: retained_overlap,
        });

        let mut child_ids = [None; 8];
        for (oct, sub_nodes) in subtrees.into_iter().enumerate() {
            let Some(base_offset) = u32::try_from(nodes.len()).ok() else {
                continue;
            };
            let fits = u32::try_from(sub_nodes.len())
                .ok()
                .and_then(|n| base_offset.checked_add(n))
                .is_some();
            if !fits {
                continue;
            }
            child_ids[oct] = Some(base_offset);
            nodes.reserve(sub_nodes.len());
            for mut sn in sub_nodes {
                sn.id = sn.id.checked_add(base_offset).unwrap_or(sn.id);
                sn.parent_id = match sn.parent_id {
                    None => Some(id),
                    Some(p) => p.checked_add(base_offset),
                };
                for cid in &mut sn.children {
                    *cid = cid.and_then(|c| c.checked_add(base_offset));
                }
                nodes.push(sn);
            }
        }
        if let Some(node_mut) = nodes.get_mut(id as usize) {
            node_mut.children = child_ids;
        }
        return id;
    }

    // Reserve slot for this interior node.
    nodes.push(SvoNode {
        id,
        parent_id,
        children: [None; 8],
        is_leaf: false,
        depth,
        morton_key,
        grid_coord,
        center_kpc,
        half_size_kpc,
        voxel_size_kpc,
        min_val,
        max_val,
        mean_val,
        empty,
        cell_count,
        h_min_kpc: h_min_f32,
        gradient_score,
        density_excess_dex,
        filament_score,
        refinement_reason,
        overlap_cells: retained_overlap,
    });

    let mut child_ids = [None; 8];
    for (oct, (oct_contained, child_overlap)) in
        child_contained.into_iter().zip(child_overlaps).enumerate()
    {
        let ox = (oct & 1) as u32;
        let oy = ((oct >> 1) & 1) as u32;
        let oz = ((oct >> 2) & 1) as u32;
        let child_center = [
            if ox == 1 { cx_hi } else { cx_lo },
            if oy == 1 { cy_hi } else { cy_lo },
            if oz == 1 { cz_hi } else { cz_lo },
        ];
        let child_coord = [
            (grid_coord[0] << 1) | ox,
            (grid_coord[1] << 1) | oy,
            (grid_coord[2] << 1) | oz,
        ];

        let cid = build_node_recursive(
            cells,
            Some(&oct_contained),
            child_overlap,
            Some(id),
            depth + 1,
            child_coord,
            child_center,
            child_half,
            cfg,
            domain_center,
            domain_half_size,
            global_mean_log_rho,
            nodes,
        );
        child_ids[oct] = Some(cid);
    }

    if let Some(node_mut) = nodes.get_mut(id as usize) {
        node_mut.children = child_ids;
    }
    id
}

fn detect_refinement_hotspots(
    nodes: &[SvoNode],
    domain_center: [f64; 3],
    domain_half_size: f64,
    max_depth: u8,
    is_vel: bool,
) -> Vec<RefinementHotspot> {
    let min_depth = max_depth.saturating_sub(1).max(1);
    let mut candidates: Vec<(&SvoNode, f64, f64)> = nodes
        .iter()
        .filter(|n| n.is_leaf && !n.empty && n.depth >= min_depth && n.cell_count > 0)
        .map(|n| {
            let dx = n.center_kpc[0] - domain_center[0];
            let dy = n.center_kpc[1] - domain_center[1];
            let dz = n.center_kpc[2] - domain_center[2];
            let r = (dx * dx + dy * dy + dz * dz).sqrt();
            let off_bonus = if r > 0.14 * domain_half_size { 1.35 } else { 0.85 };
            let peak_term = if is_vel {
                (n.max_val.abs() as f64) * 0.01
            } else {
                (n.max_val as f64 + 6.0).max(0.0)
            };
            let score = ((n.depth as f64) * 2.0 + (n.gradient_score as f64) * 3.0 + peak_term) * off_bonus;
            (n, r, score)
        })
        .collect();

    candidates.sort_by(|a, b| b.2.total_cmp(&a.2));

    let min_sep = (domain_half_size * 0.16).max(8.0);
    let mut selected: Vec<RefinementHotspot> = Vec::new();
    for (n, r, _) in candidates {
        if selected.len() >= 10 {
            break;
        }
        let too_close = selected.iter().any(|h| {
            let dx = h.center_kpc[0] - n.center_kpc[0];
            let dy = h.center_kpc[1] - n.center_kpc[1];
            let dz = h.center_kpc[2] - n.center_kpc[2];
            (dx * dx + dy * dy + dz * dz).sqrt() < min_sep
        });
        if too_close {
            continue;
        }
        let r_frac = r / domain_half_size.max(1e-6);
        let is_off_center = r_frac > 0.14;
        let classification = if !is_off_center {
            "Galactic Core".to_string()
        } else if n.filament_score >= 0.65 {
            "Cosmic-Web Filament".to_string()
        } else if n.gradient_score > 1.8 && r_frac > 0.45 {
            "Outer Shock / Front".to_string()
        } else if n.max_val > -2.5 && !is_vel {
            "Cold CGM Cloud / Satellite".to_string()
        } else if n.gradient_score > 0.9 {
            "Multiphase Interface".to_string()
        } else {
            "Off-Center Filament".to_string()
        };

        selected.push(RefinementHotspot {
            node_id: n.id,
            morton_key: n.morton_key,
            depth: n.depth,
            center_kpc: n.center_kpc,
            half_size_kpc: n.half_size_kpc,
            radius_kpc: r,
            voxel_size_kpc: n.voxel_size_kpc,
            peak_val: n.max_val,
            gradient_score: n.gradient_score,
            cell_count: n.cell_count,
            is_off_center,
            classification,
        });
    }

    selected
}

#[inline]
fn snapshot_cell_count(snapshot: &GasSnapshot) -> usize {
    snapshot
        .x_kpc
        .len()
        .min(snapshot.y_kpc.len())
        .min(snapshot.z_kpc.len())
        .min(snapshot.vx_kms.len())
        .min(snapshot.vy_kms.len())
        .min(snapshot.vz_kms.len())
        .min(snapshot.nh_cm3.len())
        .min(snapshot.temp_k.len())
        .min(snapshot.metallicity_zsun.len())
        .min(snapshot.hsml_kpc.len())
        .min(snapshot.mass_msun.len())
        .min(u32::MAX as usize)
}

fn compute_domain_bounds(snapshot: &GasSnapshot) -> ([f64; 3], f64) {
    let mut center = snapshot.effective_center_kpc();
    if !center[0].is_finite() || !center[1].is_finite() || !center[2].is_finite() {
        center = [0.0, 0.0, 0.0];
    }

    let n_xyz = snapshot
        .x_kpc
        .len()
        .min(snapshot.y_kpc.len())
        .min(snapshot.z_kpc.len());
    let mut max_abs = 0.0_f64;
    for i in 0..n_xyz {
        let dx = (snapshot.x_kpc[i] as f64 - center[0]).abs();
        let dy = (snapshot.y_kpc[i] as f64 - center[1]).abs();
        let dz = (snapshot.z_kpc[i] as f64 - center[2]).abs();
        let m = dx.max(dy).max(dz);
        if m.is_finite() && m > max_abs {
            max_abs = m;
        }
    }

    let view_extent = snapshot.meta.view_extent_kpc();
    let meta_half = if view_extent.is_finite() && view_extent > 0.0 {
        0.5 * view_extent
    } else if snapshot.meta.rvir_kpc.is_finite() && snapshot.meta.rvir_kpc > 0.0 {
        snapshot.meta.rvir_kpc * 1.25
    } else {
        200.0
    };

    let padded_max = max_abs * 1.05;
    let half_size = if padded_max.is_finite() {
        meta_half.max(padded_max).max(1.0)
    } else {
        meta_half.max(1.0)
    };
    (
        center,
        if half_size.is_finite() && half_size >= 1.0 {
            half_size
        } else {
            200.0
        },
    )
}

#[inline]
fn point_in_aabb(p: [f64; 3], center: [f64; 3], half: f64) -> bool {
    half.is_finite()
        && half >= 0.0
        && (p[0] - center[0]).abs() <= half + 1e-9
        && (p[1] - center[1]).abs() <= half + 1e-9
        && (p[2] - center[2]).abs() <= half + 1e-9
}

/// Shortest Euclidean distance from `point` to the cubic AABB `(center, half_size)` (`0.0` if inside).
#[inline]
fn aabb_point_distance(center: [f64; 3], half: f64, point: [f64; 3]) -> f64 {
    if !point.iter().all(|v| v.is_finite())
        || !center.iter().all(|v| v.is_finite())
        || !half.is_finite()
        || half < 0.0
    {
        return f64::INFINITY;
    }
    let dx = ((point[0] - center[0]).abs() - half).max(0.0);
    let dy = ((point[1] - center[1]).abs() - half).max(0.0);
    let dz = ((point[2] - center[2]).abs() - half).max(0.0);
    let d = (dx * dx + dy * dy + dz * dz).sqrt();
    if d.is_finite() {
        d
    } else {
        dx.hypot(dy).hypot(dz)
    }
}

/// Translation- and rotation-invariant 1D filamentarity index in `[0, 1]` derived from
/// the 3x3 spatial covariance matrix `C` of overdense (`log_rho > global_mean_log_rho + 0.1`)
/// cells inside a node:
/// `F = clamp((3 * tr(C^2) / tr(C)^2 - 1) / 2, 0, 1)`.
/// Equals `0.0` for an isotropic 3D distribution, `0.25` for a thin sheet, and `1.0` for a thin 1D filament.
fn compute_filament_anisotropy(
    cells: &[PreparedCell],
    contained: &[u32],
    global_mean_log_rho: f32,
) -> f32 {
    if !global_mean_log_rho.is_finite() {
        return 0.0;
    }
    let rho_cut = global_mean_log_rho + 0.1;
    let mut n = 0usize;
    let mut mx = 0.0_f64;
    let mut my = 0.0_f64;
    let mut mz = 0.0_f64;
    for &cid in contained {
        let Some(c) = cells.get(cid as usize) else {
            continue;
        };
        if c.log_rho.is_finite()
            && c.log_rho > rho_cut
            && c.x.is_finite()
            && c.y.is_finite()
            && c.z.is_finite()
        {
            mx += c.x;
            my += c.y;
            mz += c.z;
            n += 1;
        }
    }
    if n < 3 {
        return 0.0;
    }
    let inv_n = 1.0 / (n as f64);
    mx *= inv_n;
    my *= inv_n;
    mz *= inv_n;
    if !mx.is_finite() || !my.is_finite() || !mz.is_finite() {
        return 0.0;
    }

    let mut sxx = 0.0_f64;
    let mut syy = 0.0_f64;
    let mut szz = 0.0_f64;
    let mut sxy = 0.0_f64;
    let mut sxz = 0.0_f64;
    let mut syz = 0.0_f64;
    for &cid in contained {
        let Some(c) = cells.get(cid as usize) else {
            continue;
        };
        if !c.log_rho.is_finite()
            || c.log_rho <= rho_cut
            || !c.x.is_finite()
            || !c.y.is_finite()
            || !c.z.is_finite()
        {
            continue;
        }
        let dx = c.x - mx;
        let dy = c.y - my;
        let dz = c.z - mz;
        sxx += dx * dx;
        syy += dy * dy;
        szz += dz * dz;
        sxy += dx * dy;
        sxz += dx * dz;
        syz += dy * dz;
    }
    let trace = sxx + syy + szz;
    if !trace.is_finite() || trace <= 1e-12 {
        return 0.0;
    }
    // tr(C^2) = sxx^2 + syy^2 + szz^2 + 2*(sxy^2 + sxz^2 + syz^2)
    let tr_c2 =
        sxx * sxx + syy * syy + szz * szz + 2.0 * (sxy * sxy + sxz * sxz + syz * syz);
    let trace_sq = trace * trace;
    if !tr_c2.is_finite() || !trace_sq.is_finite() || trace_sq <= 0.0 {
        return 0.0;
    }
    let ratio = tr_c2 / trace_sq;
    if !ratio.is_finite() {
        return 0.0;
    }
    let filamentarity = ((3.0 * ratio - 1.0) * 0.5).clamp(0.0, 1.0);
    if filamentarity.is_finite() {
        filamentarity as f32
    } else {
        0.0
    }
}

#[inline]
fn octant_of(p: [f64; 3], center: [f64; 3]) -> usize {
    let mut oct = 0usize;
    if p[0] >= center[0] {
        oct |= 1;
    }
    if p[1] >= center[1] {
        oct |= 2;
    }
    if p[2] >= center[2] {
        oct |= 4;
    }
    oct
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
    let h = if hsml_kpc.is_finite() {
        hsml_kpc as f64
    } else {
        0.0
    };
    let r = (h * 0.5).max(1e-4);
    let v = (4.0 / 3.0) * std::f64::consts::PI * r * r * r;
    if v.is_finite() && v > 0.0 {
        v
    } else {
        1.0
    }
}

#[inline]
fn sph_cubic_spline(q: f64) -> f64 {
    if !q.is_finite() || q >= 1.0 {
        return 0.0;
    }
    let q = q.max(0.0);
    if q <= 0.5 {
        1.0 - 6.0 * q * q + 6.0 * q * q * q
    } else {
        let one_m_q = 1.0 - q;
        2.0 * one_m_q * one_m_q * one_m_q
    }
}

use crate::math_util::{cross3, dot3, normalize3_or as normalize3};

#[cfg(test)]
mod tests {
    use super::*;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    /// Build a synthetic CGM halo snapshot with a uniform diffuse halo plus a compact,
    /// dense, cold CGM cloudlet centered at `(140, 0, 0) kpc` (far from `r = 0`).
    fn build_off_center_cloud_snapshot() -> GasSnapshot {
        let mut x_kpc = Vec::new();
        let mut y_kpc = Vec::new();
        let mut z_kpc = Vec::new();
        let mut vx_kms = Vec::new();
        let mut vy_kms = Vec::new();
        let mut vz_kms = Vec::new();
        let mut nh_cm3 = Vec::new();
        let mut temp_k = Vec::new();
        let mut metallicity_zsun = Vec::new();
        let mut hsml_kpc = Vec::new();
        let mut mass_msun = Vec::new();
        let mut x_hi = Vec::new();

        // 1. Uniform diffuse low-density warm-hot halo on a coarse 4x4x4 lattice (large hsml = 65 kpc)
        for iz in 0..4 {
            for iy in 0..4 {
                for ix in 0..4 {
                    let x = -150.0 + ix as f32 * 100.0;
                    let y = -150.0 + iy as f32 * 100.0;
                    let z = -150.0 + iz as f32 * 100.0;
                    // Leave the negative-x octant completely sparse/empty for empty-space tests
                    if x < -120.0 && y < -120.0 {
                        continue;
                    }
                    x_kpc.push(x);
                    y_kpc.push(y);
                    z_kpc.push(z);
                    vx_kms.push(10.0);
                    vy_kms.push(0.0);
                    vz_kms.push(0.0);
                    nh_cm3.push(1.0e-5);
                    temp_k.push(1.5e6);
                    metallicity_zsun.push(0.2);
                    hsml_kpc.push(65.0);
                    mass_msun.push(5.0e6);
                    x_hi.push(1.0e-5);
                }
            }
        }

        // 2. Dense compact cold CGM cloudlet at (140, 0, 0) kpc (small hsml = 0.8 kpc, high density, cold T)
        for iz in -2..=2 {
            for iy in -2..=2 {
                for ix in -2..=2 {
                    let ox = ix as f32 * 1.1;
                    let oy = iy as f32 * 1.1;
                    let oz = iz as f32 * 1.1;
                    let r2 = ox * ox + oy * oy + oz * oz;
                    let core = (-r2 / 4.0).exp();
                    x_kpc.push(140.0 + ox);
                    y_kpc.push(oy);
                    z_kpc.push(oz);
                    vx_kms.push(-180.0);
                    vy_kms.push(45.0);
                    vz_kms.push(20.0);
                    nh_cm3.push(1.0e-3 + 0.08 * core);
                    temp_k.push(1.2e4 + 5.0e4 * (1.0 - core));
                    metallicity_zsun.push(0.65);
                    hsml_kpc.push(0.8);
                    mass_msun.push(2.0e4);
                    x_hi.push(0.45);
                }
            }
        }

        let num_cells = x_kpc.len();
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test-off-center-cgm-cloud".into(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.2,
                box_size_kpc: 400.0,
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
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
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
    fn test_off_center_cloud_refines_without_origin_bias() {
        let snap = build_off_center_cloud_snapshot();
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 4,
            brick_size: 16,
            h_alpha: 1.0,
            grad_threshold: 0.35,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        // Leaf at the off-center cold cloudlet (140, 0, 0) MUST refine to max_depth = 4!
        let cloud_leaf = svo
            .find_leaf_at([140.0, 0.0, 0.0])
            .expect("cloudlet leaf must exist");
        assert_eq!(
            cloud_leaf.depth, 4,
            "Off-center cold cloud at (140, 0, 0) kpc should refine to max depth 4, got {}",
            cloud_leaf.depth
        );
        assert!(!cloud_leaf.empty);

        // Uniform diffuse halo far from the cloudlet (e.g. (-100, 100, 100)) must stay coarse!
        let halo_leaf = svo
            .find_leaf_at([-100.0, 100.0, 100.0])
            .expect("halo leaf must exist");
        assert!(
            halo_leaf.depth <= 2,
            "Uniform diffuse halo should remain coarse (depth <= 2), got {}",
            halo_leaf.depth
        );

        // Verify off-center hotspot detector finds the r ~ 140 kpc cloud!
        assert!(
            svo.hotspots
                .iter()
                .any(|h| h.is_off_center && (h.radius_kpc - 140.0).abs() < 25.0),
            "Hotspot detector should flag the off-center cloudlet at r ~ 140 kpc: {:?}",
            svo.hotspots
        );

        // Compare directly against OriginPinned baseline: SimulationDriven resolves the cloudlet strictly finer!
        let origin_svo = AdaptiveSvo::build(
            &snap,
            AdaptiveSvoConfig {
                refinement_mode: RefinementMode::OriginPinned,
                max_depth: 4,
                brick_size: 16,
                ..Default::default()
            },
        );
        let origin_cloud_leaf = origin_svo.find_leaf_at([140.0, 0.0, 0.0]).unwrap();
        assert!(
            cloud_leaf.voxel_size_kpc < origin_cloud_leaf.voxel_size_kpc,
            "Simulation-driven LOD ({:.3} kpc) must resolve off-center cloud finer than origin-pinned ({:.3} kpc)",
            cloud_leaf.voxel_size_kpc,
            origin_cloud_leaf.voxel_size_kpc
        );
    }

    #[test]
    fn test_ghost_apron_boundary_continuity() {
        let snap = build_off_center_cloud_snapshot();
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 3,
            brick_size: 8,
            h_alpha: 1.0,
            grad_threshold: 0.25,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        // Find two same-depth adjacent non-empty sibling bricks sharing an X-face
        let mut checked_pairs = 0usize;
        let mut max_diff = 0.0_f32;
        for parent in &svo.nodes {
            if parent.is_leaf {
                continue;
            }
            // Sibling pairs along +X: (0, 1), (2, 3), (4, 5), (6, 7)
            for base in [0usize, 2, 4, 6] {
                let (Some(id_a), Some(id_b)) = (parent.children[base], parent.children[base + 1]) else {
                    continue;
                };
                let na = &svo.nodes[id_a as usize];
                let nb = &svo.nodes[id_b as usize];
                if na.is_leaf && nb.is_leaf && !na.empty && !nb.empty {
                    let brick_a = svo.pack_ghost_apron_brick(id_a).unwrap();
                    let brick_b = svo.pack_ghost_apron_brick(id_b).unwrap();
                    assert_eq!(brick_a.padded_dim, 10);
                    assert_eq!(brick_a.values.len(), 1000);

                    let b = brick_a.logical_dim;
                    // Right ghost face of A (px = b + 1) must match first interior face of B (px = 1)
                    // Left ghost face of B (px = 0) must match last interior face of A (px = b)
                    for pz in 1..=b {
                        for py in 1..=b {
                            let va_ghost = brick_a.sample_padded(b + 1, py, pz);
                            let vb_inner = brick_b.sample_padded(1, py, pz);
                            if va_ghost.is_finite() || vb_inner.is_finite() {
                                let diff = (va_ghost - vb_inner).abs();
                                assert!(
                                    diff < 1e-5,
                                    "Right ghost mismatch at ({py},{pz}): A_ghost={va_ghost} vs B_inner={vb_inner} (diff={diff})"
                                );
                                max_diff = max_diff.max(diff);
                            }

                            let vb_ghost = brick_b.sample_padded(0, py, pz);
                            let va_inner = brick_a.sample_padded(b, py, pz);
                            if vb_ghost.is_finite() || va_inner.is_finite() {
                                let diff = (vb_ghost - va_inner).abs();
                                assert!(
                                    diff < 1e-5,
                                    "Left ghost mismatch at ({py},{pz}): B_ghost={vb_ghost} vs A_inner={va_inner} (diff={diff})"
                                );
                                max_diff = max_diff.max(diff);
                            }
                        }
                    }
                    checked_pairs += 1;
                }
            }
        }
        assert!(
            checked_pairs > 0,
            "Expected at least one adjacent non-empty sibling leaf pair to validate ghost apron"
        );
        assert!(max_diff < 1e-5);
    }

    #[test]
    fn test_ghost_apron_brick_from_own_list_matches_root_list() {
        let snap = build_off_center_cloud_snapshot();
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 3,
            brick_size: 8,
            h_alpha: 1.0,
            grad_threshold: 0.25,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);
        let root_list = &svo.nodes[0].overlap_cells;
        let mut deep_nodes = 0usize;
        for node in svo.nodes.iter().filter(|n| !n.empty) {
            // Each node's own list must be far smaller than the root's below depth 0 ...
            if node.depth >= 2 {
                deep_nodes += 1;
                assert!(node.overlap_cells.len() < root_list.len());
            }
            // ... and still pack the exact brick the full root list gives.
            let own = svo.pack_ghost_apron_brick(node.id).unwrap();
            let full = svo.pack_ghost_apron_brick_from(node, root_list);
            assert!(
                own.values.iter().zip(&full.values).all(|(a, b)| a.to_bits() == b.to_bits()),
                "node {} brick differs from the root-list brick",
                node.id
            );
        }
        assert!(deep_nodes > 0);
    }

    #[test]
    fn test_empty_space_skipping_preserves_column_density() {
        // Snapshot with one dense cloud at (+100, 0, 0) and completely empty negative-x half-space
        let mut x_kpc = Vec::new();
        let mut y_kpc = Vec::new();
        let mut z_kpc = Vec::new();
        let mut nh_cm3 = Vec::new();
        let mut temp_k = Vec::new();
        let mut hsml_kpc = Vec::new();
        let mut mass_msun = Vec::new();

        for iz in -1..=1 {
            for iy in -1..=1 {
                for ix in -1..=1 {
                    x_kpc.push(100.0 + ix as f32 * 4.0);
                    y_kpc.push(iy as f32 * 4.0);
                    z_kpc.push(iz as f32 * 4.0);
                    nh_cm3.push(0.05);
                    temp_k.push(1.0e4);
                    hsml_kpc.push(12.0);
                    mass_msun.push(1.0e5);
                }
            }
        }
        let n = x_kpc.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test-empty-skip".into(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 400.0,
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
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3,
            temp_k,
            metallicity_zsun: vec![0.5; n],
            hsml_kpc,
            mass_msun,
            x_hi: vec![0.5; n],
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

        let svo = AdaptiveSvo::build(
            &snap,
            AdaptiveSvoConfig {
                field: VolumeField::NH,
                refinement_mode: RefinementMode::SimulationDriven,
                max_depth: 3,
                brick_size: 16,
                ..Default::default()
            },
        );

        // Ray passes through the completely empty negative-x side AND right through the (+100, 0, 0) cloud
        let ray = SightlineRay {
            origin_kpc: [-220.0, 0.0, 0.0],
            direction: [1.0, 0.0, 0.0],
        };
        let kappa = 1.0e-21; // cm^2
        let svo_res = svo.raymarch_svo(ray, kappa, 4);
        let dense_res = svo.raymarch_dense_baseline(ray, kappa, 0.5);

        assert!(
            svo_res.nodes_skipped > 0,
            "SVO ray-marcher must skip empty octree nodes in the empty half-space"
        );
        assert!(svo_res.column_density_cm2 > 1.0e18);
        assert!(
            svo_res.voxel_samples < dense_res.voxel_samples,
            "Empty-space skipping should evaluate fewer samples ({}) than dense baseline ({})",
            svo_res.voxel_samples,
            dense_res.voxel_samples
        );

        let rel_err = (svo_res.column_density_cm2 - dense_res.column_density_cm2).abs()
            / dense_res.column_density_cm2.max(1e-30);
        assert!(
            rel_err < 1e-4,
            "Column density relative error with empty-space skipping must be < 1e-4, got {rel_err:.3e} (svo={:.6e}, dense={:.6e})",
            svo_res.column_density_cm2,
            dense_res.column_density_cm2
        );

        // Beer-Lambert transmittance must match exp(-tau) to machine precision
        let expected_t = (-svo_res.optical_depth).exp();
        assert!(
            (svo_res.transmittance - expected_t).abs() < 1e-12,
            "Beer-Lambert transmittance mismatch: {} vs {}",
            svo_res.transmittance,
            expected_t
        );
    }

    #[test]
    fn test_vram_budget_cap_and_sightline_priority() {
        let snap = build_off_center_cloud_snapshot();
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 4,
            brick_size: 16, // 18^3 * 4 B = 23,328 B per brick
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        let camera = CameraFrustum {
            position_kpc: [0.0, 0.0, 500.0],
            forward: [0.0, 0.0, -1.0],
            up: [0.0, 1.0, 0.0],
            fov_y_deg: 60.0,
            aspect: 1.5,
            near_kpc: 1.0,
            far_kpc: 2000.0,
        };

        // Sightline passing directly through the off-center cloudlet at (140, 0, 0)
        let sightline = SightlineRay {
            origin_kpc: [140.0, 0.0, -250.0],
            direction: [0.0, 0.0, 1.0],
        };

        // Tight budget that holds ~12 bricks (12 * 23,328 B ~ 0.267 MB)
        let tight_budget_mb = 0.28;
        let plan = svo.plan_streaming_bricks(&camera, Some(sightline), tight_budget_mb, 8.0);

        assert!(
            plan.resident_vram_bytes <= plan.vram_budget_bytes,
            "Resident VRAM ({}) must strictly stay <= budget ({})",
            plan.resident_vram_bytes,
            plan.vram_budget_bytes
        );
        assert!(
            plan.progressive_coarse_count >= 1,
            "Must include coarse ancestor fallback brick(s)"
        );

        // Coarse fallback bricks must appear before fine leaf bricks for progressive zero-stutter streaming
        let first_fine_idx = plan.selected.iter().position(|b| b.tier == "fine_leaf");
        let last_coarse_idx = plan.selected.iter().rposition(|b| b.tier == "coarse_fallback");
        if let (Some(ff), Some(lc)) = (first_fine_idx, last_coarse_idx) {
            assert!(
                lc < ff,
                "Coarse fallback bricks must precede fine leaf bricks"
            );
        }

        // Verify sightline-intersecting bricks are prioritized into the tight budget
        let sightline_hits = plan.selected.iter().filter(|b| b.intersects_sightline).count();
        assert!(
            sightline_hits > 0,
            "Tight VRAM budget must prioritize bricks intersecting the active sightline"
        );
    }

    #[test]
    fn test_run_svo_benchmark_metrics_and_finite() {
        let snap = build_off_center_cloud_snapshot();
        let report = run_svo_benchmark(
            &snap,
            SvoBenchmarkConfig {
                max_depth: 4,
                brick_size: 8,
                brick_count: 8,
                ray_count: 16,
                ..Default::default()
            },
        );
        assert!(report.octree_build_ms.is_finite() && report.octree_build_ms > 0.0);
        assert!(report.brick_build_ms.is_finite() && report.brick_build_ms > 0.0);
        assert!(report.brick_mcells_per_sec.is_finite() && report.brick_mcells_per_sec > 0.0);
        assert!(report.active_leaf_bricks > 0);
        assert!(report.sampled_bricks > 0 && report.sampled_bricks <= 8);
        assert!(
            report.empty_space_skip_fraction >= 0.0 && report.empty_space_skip_fraction <= 1.0
        );
        assert!(report.dense_equivalent_mb > 0.0 && report.svo_sparse_mb > 0.0);
        assert!(report.memory_compression_ratio >= 1.0);
        assert_eq!(report.ray_count, 16);
        assert!(report.sightline_traversal_us.is_finite() && report.sightline_traversal_us > 0.0);
        assert!(report.dense_traversal_us.is_finite() && report.dense_traversal_us > 0.0);
        assert!(report.column_density_rel_diff.is_finite() && report.column_density_rel_diff >= 0.0);
    }

    #[test]
    fn test_scatter_brick_and_midplane_exact_equivalence_to_gather() {
        let snap = build_off_center_cloud_snapshot();
        for field in [VolumeField::NH, VolumeField::T, VolumeField::Vz] {
            let cfg = AdaptiveSvoConfig {
                field,
                refinement_mode: RefinementMode::SimulationDriven,
                max_depth: 3,
                brick_size: 8,
                ..Default::default()
            };
            let svo = AdaptiveSvo::build(&snap, cfg.clone());
            let svo2 = AdaptiveSvo::build(&snap, cfg);

            // Deterministic parallel octree build invariants
            assert_eq!(svo.nodes.len(), svo2.nodes.len());
            for (idx, (a, b)) in svo.nodes.iter().zip(svo2.nodes.iter()).enumerate() {
                assert_eq!(a.id as usize, idx);
                assert_eq!(a.id, b.id);
                assert_eq!(a.parent_id, b.parent_id);
                assert_eq!(a.children, b.children);
                assert_eq!(a.morton_key, b.morton_key);
                assert_eq!(a.overlap_cells, b.overlap_cells);
                for &cid in a.children.iter().flatten() {
                    assert_eq!(svo.nodes[cid as usize].parent_id, Some(a.id));
                }
            }

            // Brick scatter vs reference point-gather equivalence
            let sample_leaves: Vec<&SvoNode> = svo
                .nodes
                .iter()
                .filter(|n| n.is_leaf && !n.empty)
                .take(6)
                .collect();
            assert!(!sample_leaves.is_empty());
            for node in sample_leaves {
                let brick = svo.pack_ghost_apron_brick(node.id).unwrap();
                let b = svo.config.normalized_brick_size();
                let p = b + 2;
                let dx = (2.0 * node.half_size_kpc) / (b as f64);
                let min_x = node.center_kpc[0] - node.half_size_kpc;
                let min_y = node.center_kpc[1] - node.half_size_kpc;
                let min_z = node.center_kpc[2] - node.half_size_kpc;

                for pz in 0..p {
                    let wz = min_z + (pz as f64 - 0.5) * dx;
                    for py in 0..p {
                        let wy = min_y + (py as f64 - 0.5) * dx;
                        for px in 0..p {
                            let wx = min_x + (px as f64 - 0.5) * dx;
                            let expected =
                                svo.evaluate_continuous_point([wx, wy, wz], &node.overlap_cells);
                            let actual = brick.values[pz * p * p + py * p + px];
                            if expected.is_nan() {
                                assert!(
                                    actual.is_nan(),
                                    "{field:?}: expected NaN at ({px},{py},{pz}), got {actual}"
                                );
                            } else {
                                assert!(
                                    (actual - expected).abs() <= 1e-6 * expected.abs().max(1.0),
                                    "{field:?}: brick mismatch at ({px},{py},{pz}): {actual} vs {expected}"
                                );
                            }
                        }
                    }
                }
            }

            // Midplane 2D scatter vs reference per-pixel 3D gather equivalence
            let res = 40usize;
            let hw = svo.domain_half_size_kpc;
            let c = svo.domain_center_kpc;
            let span = 2.0 * hw;
            for ax in ["x", "y", "z"] {
                let slice = svo.render_midplane_slice(ax, res);
                let mut ref_raw = vec![f32::NAN; res * res];
                for row in 0..res {
                    let v_world = -hw + ((row as f64 + 0.5) / res as f64) * span;
                    for col in 0..res {
                        let u_world = -hw + ((col as f64 + 0.5) / res as f64) * span;
                        let pos = match ax {
                            "x" => [c[0], c[1] + u_world, c[2] + v_world],
                            "y" => [c[0] + u_world, c[1], c[2] + v_world],
                            _ => [c[0] + u_world, c[1] + v_world, c[2]],
                        };
                        if let Some(leaf) = svo.find_leaf_at(pos) {
                            if !leaf.empty {
                                ref_raw[row * res + col] =
                                    svo.evaluate_continuous_point(pos, &leaf.overlap_cells);
                            }
                        }
                    }
                }
                let mut min_v = f32::INFINITY;
                let mut max_v = f32::NEG_INFINITY;
                for &v in &ref_raw {
                    if v.is_finite() {
                        min_v = min_v.min(v);
                        max_v = max_v.max(v);
                    }
                }
                if !min_v.is_finite() {
                    min_v = -6.0;
                    max_v = 0.0;
                }
                if (max_v - min_v).abs() < 1e-4 {
                    max_v = min_v + 1.0;
                }
                let sentinel = min_v - 0.5;
                assert!((slice.min_val - min_v).abs() <= 1e-5 * min_v.abs().max(1.0));
                assert!((slice.max_val - max_v).abs() <= 1e-5 * max_v.abs().max(1.0));
                for (i, (&actual, &r)) in slice.values.iter().zip(ref_raw.iter()).enumerate() {
                    let expected = if r.is_finite() { r } else { sentinel };
                    assert!(
                        (actual - expected).abs() <= 1e-5 * expected.abs().max(1.0),
                        "{field:?} axis={ax} pix={i}: actual={actual} vs expected={expected}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_sightline_ray_intersect_aabb_and_raymarch_reject_nan() {
        let nan_ray = SightlineRay {
            origin_kpc: [f64::NAN, 0.0, 0.0],
            direction: [1.0, 0.0, 0.0],
        };
        assert_eq!(nan_ray.intersect_aabb([0.0, 0.0, 0.0], 50.0), None);
        assert_eq!(
            SightlineRay {
                origin_kpc: [0.0, 0.0, 0.0],
                direction: [f64::NAN, 1.0, 0.0],
            }
            .intersect_aabb([0.0, 0.0, 0.0], 50.0),
            None
        );

        let snap = GasSnapshot::load_preset("demo-cgm", Some(128)).unwrap();
        let svo = AdaptiveSvo::build(
            &snap,
            AdaptiveSvoConfig {
                max_depth: 2,
                brick_size: 8,
                ..Default::default()
            },
        );
        let res_svo = svo.raymarch_svo(nan_ray, 1e-21, 1);
        assert_eq!(res_svo.voxel_samples, 0);
        assert_eq!(res_svo.column_density_cm2, 0.0);

        let res_dense = svo.raymarch_dense_baseline(nan_ray, 1e-21, 1.0);
        assert_eq!(res_dense.voxel_samples, 0);
        assert_eq!(res_dense.column_density_cm2, 0.0);
    }

    #[test]
    fn test_svo_default_empty_threshold_preserves_sbline_compton_y_and_ions() {
        use crate::ionization::IonId;

        let snap = GasSnapshot::load_preset("demo-cgm", Some(256)).unwrap();
        for field in [
            VolumeField::ComptonY,
            VolumeField::SbLine(0),
            VolumeField::Ion(IonId::OVI),
        ] {
            let cfg = AdaptiveSvoConfig {
                field,
                max_depth: 2,
                brick_size: 8,
                ..Default::default()
            };
            let svo = AdaptiveSvo::build(&snap, cfg);
            assert!(
                !svo.nodes[0].empty,
                "root SVO node must not be falsely marked empty for {field:?}"
            );
            assert!(
                svo.nodes.iter().any(|n| n.is_leaf && !n.empty),
                "expected at least one non-empty leaf node for {field:?}"
            );
        }
    }

    #[test]
    fn test_interior_nodes_depth_ge_2_drop_overlap_cells_and_pack_parity() {
        let snap = build_off_center_cloud_snapshot();
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 4,
            brick_size: 8,
            h_alpha: 1.0,
            grad_threshold: 0.2,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);
        let root_list = &svo.nodes[0].overlap_cells;
        let mut checked_deep_interior = 0usize;
        for node in &svo.nodes {
            if !node.is_leaf && node.depth >= 2 {
                checked_deep_interior += 1;
                assert!(
                    node.overlap_cells.is_empty(),
                    "interior node {} at depth {} must not retain redundant overlap_cells",
                    node.id,
                    node.depth
                );
                if !node.empty {
                    let packed = svo.pack_ghost_apron_brick(node.id).unwrap();
                    let full = svo.pack_ghost_apron_brick_from(node, root_list);
                    assert!(
                        packed
                            .values
                            .iter()
                            .zip(&full.values)
                            .all(|(a, b)| a.to_bits() == b.to_bits()),
                        "deep interior node {} brick differs from root-list brick",
                        node.id
                    );
                }
            }
        }
        assert!(checked_deep_interior > 0);
    }

    #[test]
    fn test_brick_pool_min_heap_eviction_order_and_refresh() {
        // Budget fits exactly 3 bricks of 100_000 bytes (~0.30 MB)
        let mut pool = BrickPool::new(300_000.0 / (1024.0 * 1024.0));
        let b = 100_000usize;
        assert!(pool.touch_or_insert(1, 10.0, b)); // tick 1
        assert!(pool.touch_or_insert(2, 10.0, b)); // tick 2
        assert!(pool.touch_or_insert(3, 5.0, b)); // tick 3 (lowest prio)
        // Refresh node 3 to higher priority (tick 4), making node 1 the lowest-prio/oldest victim
        assert!(pool.touch_or_insert(3, 20.0, b));
        assert_eq!(pool.evictions(), 0);
        // Inserting node 4 must evict node 1 (prio 10.0, tick 1 < tick 2 of node 2)
        assert!(pool.touch_or_insert(4, 15.0, b));
        assert_eq!(pool.evictions(), 1);
        assert!(!pool.contains(1));
        assert!(pool.contains(2));
        assert!(pool.contains(3));
        assert!(pool.contains(4));
    }

    #[test]
    fn test_render_midplane_slice_parallel_scatter_parity() {
        // >= 1024 cells triggers the parallel fold-reduce midplane scatter path
        let snap = GasSnapshot::load_preset("demo-cgm", Some(1_536)).unwrap();
        for field in [VolumeField::NH, VolumeField::T] {
            let svo = AdaptiveSvo::build(
                &snap,
                AdaptiveSvoConfig {
                    field,
                    max_depth: 3,
                    brick_size: 8,
                    ..Default::default()
                },
            );
            let res = 32usize;
            let slice = svo.render_midplane_slice("z", res);
            assert_eq!(slice.values.len(), res * res);

            // Compare against direct point-gather reference on the midplane
            let hw = svo.domain_half_size_kpc;
            let c = svo.domain_center_kpc;
            let span = 2.0 * hw;
            let mut finite_checked = 0usize;
            for row in 0..res {
                let v_world = -hw + ((row as f64 + 0.5) / res as f64) * span;
                for col in 0..res {
                    let u_world = -hw + ((col as f64 + 0.5) / res as f64) * span;
                    let pos = [c[0] + u_world, c[1] + v_world, c[2]];
                    let expected = match svo.find_leaf_at(pos) {
                        Some(leaf) if !leaf.empty => {
                            svo.evaluate_continuous_point(pos, &leaf.overlap_cells)
                        }
                        _ => f32::NAN,
                    };
                    let actual = slice.values[row * res + col];
                    if expected.is_finite() {
                        finite_checked += 1;
                        assert!(actual.is_finite());
                        let rel = ((actual - expected).abs() as f64)
                            / (expected.abs().max(1.0) as f64);
                        assert!(
                            rel <= 1e-5,
                            "{field:?} parallel midplane mismatch at ({col},{row}): {actual} vs {expected}"
                        );
                    } else {
                        let expected_sentinel = slice.min_val - 0.5;
                        assert!(
                            (actual - expected_sentinel).abs() <= 1e-5,
                            "{field:?} expected empty sentinel {expected_sentinel} at ({col},{row}), got {actual}"
                        );
                    }
                }
            }
            assert!(finite_checked > 0);
        }
    }

    /// Helper: build a synthetic multi-scale IGM box (`box_size = 4000 kpc = 4 Mpc`,
    /// `domain_half_size = 2000 kpc`) with:
    /// - an off-center galaxy/CGM clump at normalized `(0.7, -0.5, 0.3)` -> `(1400, -1000, 600) kpc`
    /// - a second off-center galaxy at `(-1200, 900, -500) kpc`
    /// - a sparse background leaving the `(-0.6, -0.6, 0.6)` octant an empty void.
    fn build_igm_multiscale_offcenter_snapshot() -> GasSnapshot {
        let mut x_kpc = Vec::new();
        let mut y_kpc = Vec::new();
        let mut z_kpc = Vec::new();
        let mut nh_cm3 = Vec::new();
        let mut temp_k = Vec::new();
        let mut hsml_kpc = Vec::new();
        let mut mass_msun = Vec::new();

        // 1. Coarse uniform diffuse IGM background (skipping the empty void octant x < 0, y < 0, z > 0)
        for iz in 0..4 {
            for iy in 0..4 {
                for ix in 0..4 {
                    let x = -1500.0 + ix as f32 * 1000.0;
                    let y = -1500.0 + iy as f32 * 1000.0;
                    let z = -1500.0 + iz as f32 * 1000.0;
                    if x < 0.0 && y < 0.0 && z > 0.0 {
                        continue;
                    }
                    x_kpc.push(x);
                    y_kpc.push(y);
                    z_kpc.push(z);
                    nh_cm3.push(1.0e-6);
                    temp_k.push(2.0e6);
                    hsml_kpc.push(400.0);
                    mass_msun.push(5.0e8);
                }
            }
        }

        // 2. Dense off-center Galaxy A / CGM clump at normalized (0.7, -0.5, 0.3) -> (1400, -1000, 600) kpc
        for iz in -2..=2 {
            for iy in -2..=2 {
                for ix in -2..=2 {
                    let ox = ix as f32 * 5.0;
                    let oy = iy as f32 * 5.0;
                    let oz = iz as f32 * 5.0;
                    let r2 = ox * ox + oy * oy + oz * oz;
                    let core = (-r2 / 80.0).exp();
                    x_kpc.push(1400.0 + ox);
                    y_kpc.push(-1000.0 + oy);
                    z_kpc.push(600.0 + oz);
                    nh_cm3.push(2.0e-3 + 0.08 * core);
                    temp_k.push(1.0e4 + 4.0e4 * (1.0 - core));
                    hsml_kpc.push(4.0);
                    mass_msun.push(1.0e6);
                }
            }
        }

        // 3. Second off-center Galaxy B at (-1200, 900, -500) kpc
        for iz in -1..=1 {
            for iy in -1..=1 {
                for ix in -1..=1 {
                    let ox = ix as f32 * 6.0;
                    let oy = iy as f32 * 6.0;
                    let oz = iz as f32 * 6.0;
                    x_kpc.push(-1200.0 + ox);
                    y_kpc.push(900.0 + oy);
                    z_kpc.push(-500.0 + oz);
                    nh_cm3.push(3.0e-2);
                    temp_k.push(1.5e4);
                    hsml_kpc.push(5.0);
                    mass_msun.push(1.0e6);
                }
            }
        }

        let n = x_kpc.len();
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test-wave88c-igm-multiscale".into(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.25,
                box_size_kpc: 4000.0,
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
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3,
            temp_k,
            metallicity_zsun: vec![0.3; n],
            hsml_kpc,
            mass_msun,
            x_hi: vec![0.2; n],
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
    fn test_off_center_clump_at_normalized_07_neg05_03_refines_to_max_depth_while_voids_stay_coarse()
    {
        let snap = build_igm_multiscale_offcenter_snapshot();
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 4,
            brick_size: 16,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg.clone());
        let svo_repeat = AdaptiveSvo::build(&snap, cfg);

        // Exact determinism across repeated builds
        assert_eq!(svo.nodes.len(), svo_repeat.nodes.len());
        for (a, b) in svo.nodes.iter().zip(svo_repeat.nodes.iter()) {
            assert_eq!(a.id, b.id);
            assert_eq!(a.depth, b.depth);
            assert_eq!(a.morton_key, b.morton_key);
        }

        // Convert normalized (0.7, -0.5, 0.3) to world coordinates
        let hw = svo.domain_half_size_kpc;
        let c = svo.domain_center_kpc;
        let clump_world = [c[0] + 0.7 * hw, c[1] - 0.5 * hw, c[2] + 0.3 * hw];
        let clump_leaf = svo
            .find_leaf_at(clump_world)
            .expect("off-center clump leaf at (0.7, -0.5, 0.3) must exist");
        assert_eq!(
            clump_leaf.depth, 4,
            "Off-center clump at normalized (0.7, -0.5, 0.3) must refine to max_depth 4, got {}",
            clump_leaf.depth
        );
        assert!(!clump_leaf.empty);
        assert!(
            clump_leaf.density_excess_dex > 0.0,
            "Off-center dense clump must register positive density excess"
        );

        // Empty void at normalized (-0.6, -0.6, 0.6) must stay coarse and marked empty
        let void_world = [c[0] - 0.6 * hw, c[1] - 0.6 * hw, c[2] + 0.6 * hw];
        let void_leaf = svo
            .find_leaf_at(void_world)
            .expect("empty void leaf must exist");
        assert!(void_leaf.empty, "Void octant must be marked empty");
        assert!(
            void_leaf.depth <= 1,
            "Empty void must stay coarse (depth <= 1), got {}",
            void_leaf.depth
        );
    }

    #[test]
    fn test_noncenter_filament_significance_refines_off_center_filament() {
        let mut x_kpc = Vec::new();
        let mut y_kpc = Vec::new();
        let mut z_kpc = Vec::new();
        let mut nh_cm3 = Vec::new();
        let mut temp_k = Vec::new();
        let mut hsml_kpc = Vec::new();
        let mut mass_msun = Vec::new();

        // Coarse uniform isotropic background (excluding void corner)
        for iz in 0..4 {
            for iy in 0..4 {
                for ix in 0..4 {
                    let x = -750.0 + ix as f32 * 500.0;
                    let y = -750.0 + iy as f32 * 500.0;
                    let z = -750.0 + iz as f32 * 500.0;
                    if x < -400.0 && y < -400.0 && z < -400.0 {
                        continue;
                    }
                    x_kpc.push(x);
                    y_kpc.push(y);
                    z_kpc.push(z);
                    nh_cm3.push(1.0e-6);
                    temp_k.push(1.0e6);
                    hsml_kpc.push(250.0);
                    mass_msun.push(1.0e8);
                }
            }
        }

        // Thin 1D off-center cosmic-web filament with uniform internal density & large hsml
        // (so ONLY filament significance drives refinement, not h_min or internal gradient!)
        for i in 0..24 {
            let t = i as f32 / 23.0;
            x_kpc.push(350.0 + 350.0 * t);
            y_kpc.push(550.0 + 0.5 * (i % 2) as f32);
            z_kpc.push(-450.0);
            nh_cm3.push(8.0e-6); // ~0.9 dex above 1e-6 background (< 1.25 dex density_excess threshold)
            temp_k.push(1.0e6);
            hsml_kpc.push(220.0);
            mass_msun.push(5.0e7);
        }

        let n = x_kpc.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test-wave88c-offcenter-filament".into(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.5,
                box_size_kpc: 2000.0,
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
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3,
            temp_k,
            metallicity_zsun: vec![0.1; n],
            hsml_kpc,
            mass_msun,
            x_hi: vec![1.0e-3; n],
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

        let svo = AdaptiveSvo::build(
            &snap,
            AdaptiveSvoConfig {
                field: VolumeField::NH,
                refinement_mode: RefinementMode::SimulationDriven,
                max_depth: 3,
                brick_size: 8,
                h_alpha: 0.1,                      // disable h_min trigger
                grad_threshold: 5.0,               // disable gradient trigger
                density_excess_threshold_dex: 5.0, // disable density-excess trigger
                filament_threshold: 0.65,          // ONLY filament anisotropy trigger active
                ..Default::default()
            },
        );

        let fil_leaf = svo
            .find_leaf_at([525.0, 550.0, -450.0])
            .expect("filament leaf must exist");
        assert!(
            fil_leaf.depth >= 2,
            "Off-center 1D filament must refine via filament significance (depth >= 2), got {}",
            fil_leaf.depth
        );
        assert!(
            svo.nodes
                .iter()
                .any(|n| n.filament_score >= 0.65 && n.refinement_reason == "filament"),
            "Expected at least one node refined specifically by filament significance"
        );

        // Void corner stays coarse
        let void_leaf = svo.find_leaf_at([-700.0, -700.0, -700.0]).unwrap();
        assert!(void_leaf.depth <= 1);
    }

    #[test]
    fn test_igm_to_galaxy_progressive_zoom_in_and_vram_budget_enforcement() {
        let snap = build_igm_multiscale_offcenter_snapshot();
        let svo = AdaptiveSvo::build(
            &snap,
            AdaptiveSvoConfig {
                field: VolumeField::NH,
                refinement_mode: RefinementMode::SimulationDriven,
                max_depth: 4,
                brick_size: 16,
                ..Default::default()
            },
        );

        let galaxy_a = [1400.0, -1000.0, 600.0];
        let scales_kpc = [2000.0, 500.0, 150.0, 25.0];
        let plans = svo.plan_igm_zoom_sequence(galaxy_a, &scales_kpc, Some(64.0));
        assert_eq!(plans.len(), 4);

        // Regimes progress from IGM box -> Group/Cluster -> Galaxy CGM Halo -> Galaxy Disk Core
        assert_eq!(plans[0].regime, ZoomScaleRegime::IgmBox);
        assert_eq!(plans[1].regime, ZoomScaleRegime::GroupCluster);
        assert_eq!(plans[2].regime, ZoomScaleRegime::GalaxyHaloCgm);
        assert_eq!(plans[3].regime, ZoomScaleRegime::GalaxyDiskCore);

        // Target LOD depth and target brick depth increase monotonically as we zoom in (Mpc -> kpc)
        for w in plans.windows(2) {
            assert!(
                w[1].target_lod_depth >= w[0].target_lod_depth,
                "target_lod_depth must be monotonic across zoom-in: {} -> {}",
                w[0].target_lod_depth,
                w[1].target_lod_depth
            );
            assert!(
                w[1].target_brick_depth >= w[0].target_brick_depth,
                "target_brick_depth must be monotonic across zoom-in: {} -> {}",
                w[0].target_brick_depth,
                w[1].target_brick_depth
            );
            assert!(
                w[1].target_voxel_size_kpc <= w[0].target_voxel_size_kpc,
                "target_voxel_size_kpc must not coarsen during zoom-in: {} -> {}",
                w[0].target_voxel_size_kpc,
                w[1].target_voxel_size_kpc
            );
        }

        // At galaxy-core scale (25 kpc), the planner must select a max_depth brick covering Galaxy A
        let zoomed = &plans[3];
        assert_eq!(
            zoomed.target_brick_depth, 4,
            "Zooming into Galaxy A at 25 kpc must select max_depth=4 brick covering Galaxy A, got {}",
            zoomed.target_brick_depth
        );
        assert!(
            zoomed.target_voxel_size_kpc < plans[0].target_voxel_size_kpc,
            "Galaxy zoom-in must strictly sharpen voxel resolution vs IGM overview ({:.3} vs {:.3} kpc)",
            zoomed.target_voxel_size_kpc,
            plans[0].target_voxel_size_kpc
        );

        // Verify strict VRAM & brick-count budget enforcement + determinism
        let mut tight_req = IgmZoomRequest::new(galaxy_a, 25.0);
        tight_req.vram_budget_mb = Some(0.12); // ~5 bricks at 23,328 B/brick
        tight_req.max_bricks = Some(4);
        let tight_a = svo.plan_igm_to_galaxy_zoom(&tight_req);
        let tight_b = svo.plan_igm_to_galaxy_zoom(&tight_req);

        assert!(
            tight_a.resident_vram_bytes <= tight_a.vram_budget_bytes,
            "Resident VRAM ({}) must not exceed budget ({})",
            tight_a.resident_vram_bytes,
            tight_a.vram_budget_bytes
        );
        assert!(
            tight_a.selected.len() <= 4,
            "Selected brick count ({}) must respect max_bricks=4",
            tight_a.selected.len()
        );
        assert!(
            tight_a.target_brick_depth >= 3,
            "Even under tight 4-brick budget, target Galaxy A must be prioritized at fine depth (got {})",
            tight_a.target_brick_depth
        );

        // Exact determinism check
        let ids_a: Vec<u32> = tight_a.selected.iter().map(|s| s.node_id).collect();
        let ids_b: Vec<u32> = tight_b.selected.iter().map(|s| s.node_id).collect();
        assert_eq!(ids_a, ids_b);
        assert_eq!(tight_a.resident_vram_bytes, tight_b.resident_vram_bytes);

        // Single-slot deep-zoom regression check: `max_bricks = Some(1)` must reserve the sole
        // slot for the requested fine LOD brick covering the target rather than a coarse fallback.
        let mut one_slot_req = IgmZoomRequest::new(galaxy_a, 25.0);
        one_slot_req.max_bricks = Some(1);
        let one_slot = svo.plan_igm_to_galaxy_zoom(&one_slot_req);
        assert_eq!(one_slot.selected.len(), 1);
        assert!(one_slot.resident_vram_bytes <= one_slot.vram_budget_bytes);
        assert_eq!(one_slot.fine_target_count, 1);
        assert_eq!(one_slot.progressive_coarse_count, 0);
        assert_eq!(
            one_slot.target_brick_depth, 4,
            "Single-slot deep zoom must prioritize the max_depth=4 brick covering target, got {}",
            one_slot.target_brick_depth
        );

        // Convenience Mpc constructor matches kpc constructor
        let mpc_plan = svo.plan_igm_to_galaxy_zoom(&IgmZoomRequest::from_mpc(galaxy_a, 2.0));
        assert_eq!(mpc_plan.regime, ZoomScaleRegime::IgmBox);
        assert_eq!(mpc_plan.target_lod_depth, plans[0].target_lod_depth);
    }

    #[test]
    fn test_wave95c_lagrangian_volume_weighted_global_mean_log_rho() {
        // A61A-02: In Lagrangian equal-mass snapshots, dense ISM core cells outnumber diffuse
        // CGM/IGM cells by count while occupying <0.1% of the volume. Volume-weighted
        // global_mean_log_rho must reflect the diffuse background so off-center CGM filaments
        // retain strong density_excess_dex and filament_score.
        let mut x = Vec::new();
        let mut y = Vec::new();
        let mut z = Vec::new();
        let mut nh = Vec::new();
        let mut temp = Vec::new();
        let mut z_sun = Vec::new();
        let mut mass = Vec::new();
        let mut hsml = Vec::new();
        let mut vx = Vec::new();
        let mut vy = Vec::new();
        let mut vz = Vec::new();

        // 500 dense equal-mass ISM core cells near origin (n_H = 10 cm^-3, tiny volume)
        for i in 0..500 {
            let t = i as f32;
            x.push(((t * 1.7).sin()) * 2.0);
            y.push(((t * 2.3).cos()) * 2.0);
            z.push(((t * 3.1).sin()) * 2.0);
            nh.push(10.0);
            temp.push(1.0e4);
            z_sun.push(1.0);
            mass.push(1.0e5);
            hsml.push(0.15);
            vx.push(0.0);
            vy.push(0.0);
            vz.push(0.0);
        }

        // 48 diffuse volume-filling CGM/IGM background cells (n_H = 1e-5 cm^-3, huge volume)
        for ix in 0..4 {
            for iy in 0..4 {
                for iz in 0..3 {
                    x.push(-90.0 + ix as f32 * 60.0);
                    y.push(-90.0 + iy as f32 * 60.0);
                    z.push(-60.0 + iz as f32 * 60.0);
                    nh.push(1.0e-5);
                    temp.push(1.0e6);
                    z_sun.push(0.1);
                    mass.push(1.0e5);
                    hsml.push(35.0);
                    vx.push(0.0);
                    vy.push(0.0);
                    vz.push(0.0);
                }
            }
        }

        // 24 off-center CGM filament cells along x in [60, 95] kpc at log n_H = -2.5
        for i in 0..24 {
            let f = i as f32 / 23.0;
            x.push(60.0 + 35.0 * f);
            y.push(45.0 + ((i % 3) as f32 - 1.0) * 0.25);
            z.push(45.0 + (((i + 1) % 3) as f32 - 1.0) * 0.25);
            nh.push(10.0_f32.powf(-2.5));
            temp.push(5.0e4);
            z_sun.push(0.3);
            mass.push(1.0e5);
            hsml.push(1.5);
            vx.push(0.0);
            vy.push(0.0);
            vz.push(0.0);
        }

        let num_cells = x.len();
        let snap = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "lagrangian-bias-test".to_string(),
                format: SimFormat::Synthetic,
                num_cells,
                redshift: 0.0,
                box_size_kpc: 220.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 110.0,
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
            metallicity_zsun: z_sun,
            hsml_kpc: hsml,
            mass_msun: mass,
            x_hi: vec![0.0; num_cells],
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

        let cfg = AdaptiveSvoConfig {
            max_depth: 3,
            brick_size: 4,
            min_cells_to_refine: 4,
            refinement_mode: RefinementMode::SimulationDriven,
            ..AdaptiveSvoConfig::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        // Find the node(s) covering the off-center filament at (77.5, 45.0, 45.0) kpc
        let filament_nodes: Vec<&SvoNode> = svo
            .nodes
            .iter()
            .filter(|n| {
                n.depth >= 1
                    && (n.center_kpc[0] - 77.5).abs() <= n.half_size_kpc
                    && (n.center_kpc[1] - 45.0).abs() <= n.half_size_kpc
                    && (n.center_kpc[2] - 45.0).abs() <= n.half_size_kpc
            })
            .collect();
        assert!(
            !filament_nodes.is_empty(),
            "Off-center CGM filament must be covered by refined SVO nodes"
        );
        let max_excess = filament_nodes
            .iter()
            .map(|n| n.density_excess_dex)
            .fold(0.0_f32, f32::max);
        let max_fil = filament_nodes
            .iter()
            .map(|n| n.filament_score)
            .fold(0.0_f32, f32::max);
        assert!(
            max_excess > 2.0,
            "Off-center log n_H=-2.5 filament above -5.0 background must have density_excess_dex > 2.0, got {max_excess}"
        );
        assert!(
            max_fil > 0.5,
            "Off-center 1D CGM filament must have filament_score > 0.5, got {max_fil}"
        );
    }

    #[test]
    fn test_wave95c_brick_pool_never_evicts_higher_priority_and_coarse_respects_budget() {
        // A61A-05: BrickPool::touch_or_insert must not evict a higher-or-equal priority resident brick,
        // and coarse loops in plan_streaming_bricks / plan_igm_to_galaxy_zoom must stop once full.
        let b = 100_000usize;
        let mut pool = BrickPool::with_budget_bytes(3 * b);
        assert!(pool.touch_or_insert(1, 100.0, b));
        assert!(pool.touch_or_insert(2, 50.0, b));
        assert!(pool.touch_or_insert(3, 20.0, b));
        assert_eq!(pool.evictions(), 0);

        // Lower-priority and equal-priority insertions must be rejected without eviction churn
        assert!(!pool.touch_or_insert(4, 10.0, b));
        assert!(!pool.touch_or_insert(5, 20.0, b));
        assert_eq!(pool.evictions(), 0);
        assert!(pool.contains(1));
        assert!(pool.contains(2));
        assert!(pool.contains(3));
        assert!(!pool.contains(4));
        assert!(!pool.contains(5));

        // Higher-priority insertion still evicts the lowest-priority resident brick (node 3, prio 20)
        assert!(pool.touch_or_insert(6, 75.0, b));
        assert_eq!(pool.evictions(), 1);
        assert!(pool.contains(1));
        assert!(pool.contains(2));
        assert!(pool.contains(6));
        assert!(!pool.contains(3));

        // Verify coarse-only streaming plan under tight budget (3 slots when >3 coarse nodes exist)
        // keeps root + highest-priority coarse bricks with zero eviction churn.
        let snap = GasSnapshot::load_preset("demo-igm", Some(1200)).expect("demo-igm");
        let cfg = AdaptiveSvoConfig {
            max_depth: 3,
            brick_size: 8,
            ..AdaptiveSvoConfig::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);
        let bytes_per_brick = svo.config.bytes_per_brick();
        let tight_mb = (3 * bytes_per_brick) as f64 / (1024.0 * 1024.0);
        let mut req = IgmZoomRequest::new([0.0, 0.0, 0.0], 1500.0); // IgmBox -> target_lod_depth <= 1
        req.vram_budget_mb = Some(tight_mb);
        let plan = svo.plan_igm_to_galaxy_zoom(&req);
        assert!(plan.selected.len() <= 3);
        assert_eq!(
            plan.evicted_count, 0,
            "Coarse-only planning under tight budget must not churn-evict higher-priority coarse bricks"
        );
        assert!(
            plan.selected.iter().any(|s| s.depth == 0),
            "Root depth=0 brick must remain resident and never be evicted by lower-priority coarse bricks"
        );
    }

    #[test]
    fn wave111d_adaptive_svo_golden_parity() {
        let snap = GasSnapshot::load_preset("demo-cgm", Some(600)).expect("demo-cgm");
        for field in [VolumeField::NH, VolumeField::T, VolumeField::Vz] {
            let cfg = AdaptiveSvoConfig {
                field,
                max_depth: 3,
                brick_size: 8,
                ..AdaptiveSvoConfig::default()
            };
            let svo = AdaptiveSvo::build(&snap, cfg);

            // 1. PreparedSightlineRay vs SightlineRay::intersect_aabb bit-exact parity
            let ray = SightlineRay {
                origin_kpc: [-120.0, 15.0, -90.0],
                direction: [1.0, -0.15, 0.75],
            };
            let unit_dir = normalize3(ray.direction, [0.0, 0.0, 1.0]);
            let prep = PreparedSightlineRay::new(ray.origin_kpc, unit_dir).expect("prepared ray");
            for node in &svo.nodes {
                assert_eq!(
                    prep.intersect_aabb(node.center_kpc, node.half_size_kpc),
                    ray.intersect_aabb(node.center_kpc, node.half_size_kpc)
                );
            }

            // 2. pack_ghost_apron_brick vs direct evaluate_continuous_point parity
            let leaf = svo.nodes.iter().find(|n| n.is_leaf && !n.empty).expect("non-empty leaf");
            let brick = svo.pack_ghost_apron_brick(leaf.id).expect("packed brick");
            let b = brick.logical_dim;
            let p = brick.padded_dim;
            let dx = brick.voxel_size_kpc;
            let min_x = leaf.center_kpc[0] - leaf.half_size_kpc;
            let min_y = leaf.center_kpc[1] - leaf.half_size_kpc;
            let min_z = leaf.center_kpc[2] - leaf.half_size_kpc;
            for pz in [0, 1, p / 2, p - 1] {
                for py in [0, 1, p / 2, p - 1] {
                    for px in [0, 1, b, p - 1] {
                        let pos = [
                            min_x + (px as f64 - 0.5) * dx,
                            min_y + (py as f64 - 0.5) * dx,
                            min_z + (pz as f64 - 0.5) * dx,
                        ];
                        let ref_val = svo.evaluate_continuous_point(pos, &leaf.overlap_cells);
                        let got_val = brick.sample_padded(px, py, pz);
                        if ref_val.is_nan() {
                            assert!(got_val.is_nan());
                        } else {
                            assert!(
                                (got_val - ref_val).abs() < 1e-5,
                                "field={field:?} ({px},{py},{pz}): got={got_val} ref={ref_val}"
                            );
                        }
                    }
                }
            }

            // 3. Midplane slice parity on all 3 axes
            for ax in ["x", "y", "z"] {
                let slice = svo.render_midplane_slice(ax, 32);
                assert_eq!(slice.values.len(), 32 * 32);
                assert!(slice.values.iter().all(|v| v.is_finite()));
                assert!(slice.max_val > slice.min_val);
            }
        }
    }

    #[test]
    fn plan_igm_to_galaxy_zoom_does_not_drop_octants_across_depth_transitions() {
        // Build a well-populated snapshot across [-200, 200]^3 so depth 2..4 nodes exist.
        let snap = GasSnapshot::generate_for_object(
            "native-tng50-472",
            Some("CGM"),
            Some("TNG50-1"),
            Some(400.0),
            6000,
        );
        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            refinement_mode: RefinementMode::SimulationDriven,
            max_depth: 4,
            brick_size: 8,
            h_alpha: 1.5,
            grad_threshold: 0.15,
            vram_budget_mb: 512.0,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        // Target offset near a depth-2 boundary so parent P at depth=2 has dist <= 1.25*zoom_scale
        // (local_desired_depth = 4) while a far child C at depth=3 has local_desired_depth = 2.
        let zoom_scale_kpc = 25.0;
        let target_kpc = [35.0, 35.0, 35.0];
        let mut req = IgmZoomRequest::new(target_kpc, zoom_scale_kpc);
        req.vram_budget_mb = Some(512.0);
        let plan = svo.plan_igm_to_galaxy_zoom(&req);
        assert!(
            plan.target_lod_depth >= 3,
            "expected deep target_lod_depth, got {}",
            plan.target_lod_depth
        );

        let camera = req.effective_camera();
        let fine_nodes: Vec<&SvoNode> = plan
            .selected
            .iter()
            .filter(|s| s.tier == "fine_target")
            .filter_map(|s| svo.nodes.get(s.node_id as usize))
            .collect();
        assert!(!fine_nodes.is_empty(), "expected fine_target bricks");

        // Every visible non-empty depth-2 node whose depth-1 parent had local_desired_depth >= 2
        // must be covered (either selected itself or every visible non-empty child covered by fine_nodes).
        let covered_by_fine = |pt: [f64; 3]| -> bool {
            fine_nodes
                .iter()
                .any(|n| point_in_aabb(pt, n.center_kpc, n.half_size_kpc))
        };

        for node in &svo.nodes {
            if node.empty || !node.is_leaf || node.depth < 2 {
                continue;
            }
            if !camera.intersects_aabb(node.center_kpc, node.half_size_kpc) {
                continue;
            }
            // Check whether this leaf's depth-1 ancestor was zoomed into (local_desired_depth >= 2).
            let d1_dist = aabb_point_distance(
                [
                    if node.center_kpc[0] >= svo.domain_center_kpc[0] {
                        svo.domain_center_kpc[0] + svo.domain_half_size_kpc * 0.5
                    } else {
                        svo.domain_center_kpc[0] - svo.domain_half_size_kpc * 0.5
                    },
                    if node.center_kpc[1] >= svo.domain_center_kpc[1] {
                        svo.domain_center_kpc[1] + svo.domain_half_size_kpc * 0.5
                    } else {
                        svo.domain_center_kpc[1] - svo.domain_half_size_kpc * 0.5
                    },
                    if node.center_kpc[2] >= svo.domain_center_kpc[2] {
                        svo.domain_center_kpc[2] + svo.domain_half_size_kpc * 0.5
                    } else {
                        svo.domain_center_kpc[2] - svo.domain_half_size_kpc * 0.5
                    },
                ],
                svo.domain_half_size_kpc * 0.5,
                target_kpc,
            );
            let d1_desired = if d1_dist <= zoom_scale_kpc * 1.25 {
                plan.target_lod_depth
            } else {
                let falloff = (d1_dist / zoom_scale_kpc).log2().floor().max(0.0) as u8;
                plan.target_lod_depth.saturating_sub(falloff).max(1)
            };
            if d1_desired >= 2 {
                assert!(
                    covered_by_fine(node.center_kpc),
                    "visible non-empty leaf node_id={} depth={} center={:?} was dropped by LOD cut",
                    node.id,
                    node.depth,
                    node.center_kpc
                );
            }
        }
    }

    #[test]
    fn build_node_recursive_marks_subthreshold_contained_cell_with_dense_overlap_non_empty() {
        // Construct a minimal snapshot on [-100, 100]^3 with:
        // - Cell 0 at (20, 20, 20): sub-threshold density (nH = 1e-12, log10 = -12 <= empty_threshold -8.5)
        // - Cell 1 at (-5, 20, 20): dense neighbor (nH = 1e-1, log10 = -1) with large h_kpc = 40
        //   whose smoothing sphere overlaps the [+x, +y, +z] octant containing Cell 0.
        // - Anchor corners at (-100, -100, -100) and (100, 100, 100) to fix domain bounds.
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        // Truncate/overwrite to 4 deterministic cells on [-100, 100]^3
        snap.x_kpc = vec![20.0, -5.0, -100.0, 100.0];
        snap.y_kpc = vec![20.0, 20.0, -100.0, 100.0];
        snap.z_kpc = vec![20.0, 20.0, -100.0, 100.0];
        snap.vx_kms = vec![0.0; 4];
        snap.vy_kms = vec![0.0; 4];
        snap.vz_kms = vec![0.0; 4];
        snap.nh_cm3 = vec![1e-12, 1e-1, 1e-12, 1e-12];
        snap.temp_k = vec![1e4; 4];
        snap.metallicity_zsun = vec![0.1, 1.0, 0.1, 0.1];
        snap.mass_msun = vec![1e2, 1e6, 1e2, 1e2];
        snap.hsml_kpc = vec![5.0, 40.0, 2.0, 2.0];
        snap.x_hi = vec![0.1; 4];
        snap.meta.box_size_kpc = 200.0;
        snap.meta.center_kpc = [0.0, 0.0, 0.0];

        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            max_depth: 2,
            brick_size: 8,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);

        // Locate the leaf covering (20, 20, 20): it must NOT be classified as empty.
        let leaf = svo
            .nodes
            .iter()
            .find(|n| n.is_leaf && point_in_aabb([20.0, 20.0, 20.0], n.center_kpc, n.half_size_kpc))
            .expect("leaf covering (20,20,20)");
        assert!(
            !leaf.empty,
            "node with sub-threshold contained cell overlapped by dense neighbor must not be empty"
        );

        // Ray through (15, 20, z) inside the [+x, +y, +z] octant must match dense baseline
        let ray = SightlineRay {
            origin_kpc: [15.0, 20.0, -90.0],
            direction: [0.0, 0.0, 1.0],
        };
        let kappa = 1e-21;
        let svo_ray = svo.raymarch_svo(ray, kappa, 4);
        let dense_ray = svo.raymarch_dense_baseline(ray, kappa, 0.5);
        assert!(
            svo_ray.optical_depth > 0.0,
            "raymarch_svo must not skip overlapped non-empty octant"
        );
        assert!(
            (svo_ray.optical_depth - dense_ray.optical_depth).abs()
                <= 0.20 * dense_ray.optical_depth.max(1e-6),
            "svo tau={} vs dense tau={}",
            svo_ray.optical_depth,
            dense_ray.optical_depth
        );
    }

    #[test]
    fn adaptive_svo_handles_nonzero_domain_center_kpc() {
        let mut snap = GasSnapshot::generate_for_object(
            "native-tng50-472",
            Some("CGM"),
            Some("TNG50-1"),
            Some(200.0),
            1200,
        );
        // Shift all coordinates to an uncentered [0, 200]^3 box (center = [100, 100, 100])
        for i in 0..snap.len() {
            snap.x_kpc[i] += 100.0;
            snap.y_kpc[i] += 100.0;
            snap.z_kpc[i] += 100.0;
        }
        snap.meta.center_kpc = [100.0, 100.0, 100.0];

        let cfg = AdaptiveSvoConfig {
            field: VolumeField::NH,
            max_depth: 3,
            brick_size: 8,
            ..Default::default()
        };
        let svo = AdaptiveSvo::build(&snap, cfg);
        for (axis, &center) in svo.domain_center_kpc.iter().enumerate() {
            assert!(
                (center - 100.0).abs() < 15.0,
                "expected domain_center_kpc[{axis}] near 100, got {center}",
            );
        }
        assert!(svo.nodes.iter().any(|n| n.is_leaf && !n.empty));
        let ray = SightlineRay {
            origin_kpc: [
                svo.domain_center_kpc[0],
                svo.domain_center_kpc[1],
                svo.domain_center_kpc[2] - svo.domain_half_size_kpc * 1.2,
            ],
            direction: [0.0, 0.0, 1.0],
        };
        let res = svo.raymarch_svo(ray, 1e-21, 4);
        assert!(res.optical_depth > 0.0);
    }

    #[test]
    fn r8_svo_empty_truncated_and_extreme_depth_configs() {
        let mut empty_snap = GasSnapshot::generate_synthetic_cgm(0, 1);
        empty_snap.x_kpc.clear();
        empty_snap.y_kpc.clear();
        empty_snap.z_kpc.clear();
        empty_snap.vx_kms.clear();
        empty_snap.vy_kms.clear();
        empty_snap.vz_kms.clear();
        empty_snap.nh_cm3.clear();
        empty_snap.temp_k.clear();
        empty_snap.metallicity_zsun.clear();
        empty_snap.hsml_kpc.clear();
        empty_snap.mass_msun.clear();
        empty_snap.x_hi.clear();
        empty_snap.meta.num_cells = 0;

        let mut svo = AdaptiveSvo::build(
            &empty_snap,
            AdaptiveSvoConfig {
                field: VolumeField::NH,
                max_depth: 0,
                brick_size: 0,
                vram_budget_mb: f64::NAN,
                sightline_boost: f64::INFINITY,
                redshift: Some(f64::NAN),
                ..Default::default()
            },
        );
        assert_eq!(svo.config.max_depth, 1);
        assert_eq!(svo.config.normalized_brick_size(), 8);
        assert_eq!(svo.nodes.len(), 1);
        assert!(svo.nodes[0].empty);
        assert!(svo.nodes[0].is_leaf);
        assert!(svo.hotspots.is_empty());
        assert!(svo.wireframe_bricks_3d(16).is_empty());

        let brick = svo.pack_ghost_apron_brick(0).expect("empty root brick");
        assert_eq!(brick.non_empty_voxels, 0);
        assert!(brick.quantized_u8.iter().all(|&v| v == 0));
        assert!(svo.pack_ghost_apron_brick(999_999).is_none());
        assert!(svo.evaluate_continuous_point([0.0; 3], &[999_999]).is_nan());
        assert_eq!(svo.evaluate_continuous_linear([0.0; 3], &[999_999]), 0.0);

        let cam = CameraFrustum::default();
        let stream_plan = svo.plan_streaming_bricks(&cam, None, f64::NAN, f64::INFINITY);
        assert!(stream_plan.selected.is_empty());
        assert!(stream_plan.resident_vram_bytes <= stream_plan.vram_budget_bytes);

        let zoom_plan = svo.plan_igm_to_galaxy_zoom(&IgmZoomRequest::new([0.0; 3], 100.0));
        assert!(zoom_plan.selected.is_empty());
        assert!(zoom_plan.resident_vram_bytes <= zoom_plan.vram_budget_bytes);

        let ray = SightlineRay {
            origin_kpc: [0.0, 0.0, -500.0],
            direction: [0.0, 0.0, 1.0],
        };
        for kappa in [0.0, 1e-21, f64::INFINITY, f64::NAN] {
            let r_svo = svo.raymarch_svo(ray, kappa, 2);
            assert_eq!(r_svo.column_density_cm2, 0.0);
            assert!(r_svo.optical_depth.is_finite() && r_svo.optical_depth == 0.0);
            assert_eq!(r_svo.transmittance, 1.0);
            assert_eq!(r_svo.opacity, 0.0);

            let r_dense = svo.raymarch_dense_baseline(ray, kappa, 10.0);
            assert_eq!(r_dense.column_density_cm2, 0.0);
            assert!(r_dense.optical_depth.is_finite() && r_dense.optical_depth == 0.0);
            assert_eq!(r_dense.transmittance, 1.0);
        }

        let slice = svo.render_midplane_slice("z", 32);
        assert!(slice.values.iter().all(|v| v.is_finite()));

        let report = run_svo_benchmark(
            &empty_snap,
            SvoBenchmarkConfig {
                max_depth: 255,
                brick_size: usize::MAX,
                brick_count: usize::MAX,
                ray_count: usize::MAX,
                h_alpha: f64::NAN,
                grad_threshold: f64::NAN,
                ..Default::default()
            },
        );
        assert!(report.octree_build_ms.is_finite());
        assert!(report.memory_compression_ratio.is_finite());
        assert!(report.column_density_rel_diff.is_finite());

        // Extreme max_depth / brick_size clamp cleanly without overflow.
        let clamped_svo = AdaptiveSvo::build(
            &empty_snap,
            AdaptiveSvoConfig {
                max_depth: 255,
                brick_size: usize::MAX,
                ..Default::default()
            },
        );
        assert_eq!(clamped_svo.config.max_depth, 6);
        assert_eq!(clamped_svo.config.normalized_brick_size(), 16);
        assert_eq!(clamped_svo.config.bytes_per_brick(), 18 * 18 * 18 * 4);

        // Truncated parallel arrays in snapshot must not panic.
        let mut trunc_snap = GasSnapshot::generate_synthetic_cgm(4, 7);
        trunc_snap.y_kpc.truncate(2);
        trunc_snap.z_kpc.truncate(1);
        trunc_snap.hsml_kpc.clear();
        let trunc_svo = AdaptiveSvo::build(&trunc_snap, AdaptiveSvoConfig::default());
        assert!(trunc_svo.total_nodes >= 1);

        // Simulated empty node table must not panic on query/raymarch/pack methods.
        svo.nodes.clear();
        assert!(svo.find_leaf_at([0.0; 3]).is_none());
        assert!(svo.pack_ghost_apron_brick(0).is_none());
        assert_eq!(svo.raymarch_svo(ray, 1e-21, 1).voxel_samples, 0);
        assert_eq!(svo.raymarch_dense_baseline(ray, 1e-21, 1.0).voxel_samples, 0);
    }

    #[test]
    fn r8_svo_nan_inf_coords_fields_and_camera_guards() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(8, 11);
        snap.meta.box_size_kpc = f64::NAN;
        snap.meta.rvir_kpc = f64::INFINITY;
        snap.meta.center_kpc = [f64::NAN, f64::INFINITY, 0.0];
        // Cell 0 is valid; cells 1..6 carry NaN/Inf positions and thermodynamic fields.
        snap.x_kpc[0] = 0.0;
        snap.y_kpc[0] = 0.0;
        snap.z_kpc[0] = 0.0;
        snap.nh_cm3[0] = 1e-2;
        snap.temp_k[0] = 1e4;
        snap.mass_msun[0] = 1e5;
        snap.hsml_kpc[0] = 80.0;
        snap.x_kpc[1] = f32::NAN;
        snap.y_kpc[2] = f32::INFINITY;
        snap.z_kpc[3] = f32::NEG_INFINITY;
        snap.nh_cm3[4] = f32::INFINITY;
        snap.temp_k[5] = f32::NAN;
        snap.mass_msun[6] = f32::INFINITY;
        snap.hsml_kpc[6] = f32::INFINITY;
        snap.vx_kms[7] = f32::INFINITY;
        snap.vy_kms[7] = f32::NAN;

        let svo = AdaptiveSvo::build(
            &snap,
            AdaptiveSvoConfig {
                max_depth: 3,
                brick_size: 8,
                ..Default::default()
            },
        );
        assert!(svo.domain_center_kpc.iter().all(|v| v.is_finite()));
        assert!(svo.domain_half_size_kpc.is_finite() && svo.domain_half_size_kpc >= 1.0);
        for n in &svo.nodes {
            assert!(n.min_val.is_finite());
            assert!(n.max_val.is_finite());
            assert!(n.mean_val.is_finite());
            assert!(n.h_min_kpc.is_finite());
            assert!(n.gradient_score.is_finite());
            assert!(n.density_excess_dex.is_finite());
            assert!(n.filament_score.is_finite());
        }

        let root_brick = svo.pack_ghost_apron_brick(0).expect("root brick");
        assert!(root_brick.non_empty_voxels > 0);
        assert!(root_brick.sample_padded(root_brick.padded_dim, 0, 0).is_nan());
        assert!(root_brick.sample_padded(0, usize::MAX, 0).is_nan());
        let malformed_brick = GhostApronBrick {
            padded_dim: usize::MAX,
            values: vec![1.0],
            ..root_brick
        };
        assert!(malformed_brick.sample_padded(1, 1, 1).is_nan());

        let slice = svo.render_midplane_slice("y", 32);
        assert!(slice.values.iter().all(|v| v.is_finite()));

        // CameraFrustum malformed inputs
        let bad_cam = CameraFrustum {
            position_kpc: [f64::NAN, 0.0, 500.0],
            forward: [f64::NAN, 0.0, -1.0],
            up: [0.0, f64::INFINITY, 0.0],
            fov_y_deg: f64::NAN,
            aspect: f64::INFINITY,
            near_kpc: f64::NAN,
            far_kpc: f64::NEG_INFINITY,
        };
        assert!(!bad_cam.intersects_aabb([0.0; 3], 50.0));
        assert_eq!(bad_cam.projected_screen_area([0.0; 3], 50.0), 0.0);
        assert_eq!(bad_cam.distance_to([0.0; 3]), f64::INFINITY);

        let odd_fov_cam = CameraFrustum {
            fov_y_deg: f64::NAN,
            aspect: f64::NAN,
            near_kpc: f64::INFINITY,
            far_kpc: f64::NAN,
            ..Default::default()
        };
        assert!(!odd_fov_cam.intersects_aabb([0.0; 3], f64::NAN));
        assert!(!odd_fov_cam.intersects_aabb([0.0; 3], -1.0));
        assert!(!odd_fov_cam.intersects_aabb([0.0; 3], f64::INFINITY));
        assert!(odd_fov_cam.projected_screen_area([0.0; 3], 50.0).is_finite());

        let stream_plan =
            svo.plan_streaming_bricks(&CameraFrustum::default(), None, f64::NEG_INFINITY, f64::INFINITY);
        assert!(stream_plan.resident_vram_bytes <= stream_plan.vram_budget_bytes);
        assert!(stream_plan.selected.iter().all(|s| s.priority_score.is_finite()));

        let mut bad_zoom = IgmZoomRequest::new([f64::NAN, f64::INFINITY, 0.0], f64::INFINITY);
        bad_zoom.vram_budget_mb = Some(f64::NAN);
        bad_zoom.sightline_boost = f64::INFINITY;
        let zoom_plan = svo.plan_igm_to_galaxy_zoom(&bad_zoom);
        assert!(zoom_plan.target_kpc.iter().all(|v| v.is_finite()));
        assert!(zoom_plan.resident_vram_bytes <= zoom_plan.vram_budget_bytes);
        assert!(zoom_plan.selected.iter().all(|s| s.priority_score.is_finite()));
    }

    #[test]
    fn r8_svo_brick_pool_checked_arithmetic_and_nan_priority() {
        let nan_pool = BrickPool::new(f64::NAN);
        let neg_pool = BrickPool::new(-10.0);
        assert_eq!(nan_pool.budget_bytes(), neg_pool.budget_bytes());
        assert!(nan_pool.budget_bytes() > 0);

        // Overflow guard when resident_bytes + vram_bytes would exceed usize::MAX.
        let mut inf_pool = BrickPool::new(f64::INFINITY);
        assert!(inf_pool.touch_or_insert(1, 10.0, usize::MAX - 4));
        assert!(!inf_pool.touch_or_insert(2, 5.0, 16));
        assert_eq!(inf_pool.evictions(), 0);
        assert!(inf_pool.touch_or_insert(3, 20.0, 16));
        assert_eq!(inf_pool.evictions(), 1);
        assert!(!inf_pool.contains(1));
        assert!(inf_pool.contains(3));
        assert_eq!(inf_pool.resident_bytes(), 16);

        // NaN priority must be sanitized to 0.0 rather than pinned above finite priorities.
        let mut pool = BrickPool::with_budget_bytes(200);
        assert!(pool.touch_or_insert(1, f64::NAN, 100));
        assert!(pool.touch_or_insert(2, 10.0, 100));
        assert!(pool.touch_or_insert(3, 5.0, 100));
        assert!(!pool.contains(1));
        assert!(pool.contains(2));
        assert!(pool.contains(3));

        // Scalar helper guards.
        assert_eq!(sph_cubic_spline(f64::NAN), 0.0);
        assert_eq!(sph_cubic_spline(f64::INFINITY), 0.0);
        assert_eq!(sph_cubic_spline(-0.2), 1.0);
        let vol = cell_volume_kpc3(f32::NAN, f32::NAN, f32::INFINITY);
        assert!(vol.is_finite() && vol > 0.0);
        assert!(!point_in_aabb([0.0; 3], [0.0; 3], f64::INFINITY));
        assert!(!point_in_aabb([0.0; 3], [0.0; 3], -1.0));
        assert_eq!(aabb_point_distance([0.0; 3], 10.0, [f64::NAN, 0.0, 0.0]), f64::INFINITY);
        assert_eq!(compute_filament_anisotropy(&[], &[999_999], f32::NAN), 0.0);
    }
}
