//! 63-bit Morton (Z-order) spatial brick directory and `.cgs-idx` binary sidecar format.
//!
//! Enables out-of-core frustum/AABB culling across multi-file terabyte snapshots without
//! loading full particle arrays into RAM. Each `SpatialBrick` describes a contiguous
//! chunk-aligned slice inside a single shard file together with its world-space AABB and
//! 63-bit Morton key.

use super::IoError;
use byteorder::{LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::fs::{self, File, OpenOptions};
use std::io::{BufReader, BufWriter, Cursor, Read, Write};
use std::path::Path;
use std::sync::atomic::{AtomicU64, Ordering};

/// Binary magic header for `.cgs-idx` spatial brick sidecar files.
pub const CGS_IDX_MAGIC: &[u8; 4] = b"CGSI";
/// Legacy binary format version (no shard fingerprint table).
pub const CGS_IDX_VERSION_V1: u32 = 1;
/// Binary format version for `.cgs-idx` sidecars (includes shard size/mtime fingerprints).
pub const CGS_IDX_VERSION: u32 = 2;
/// Maximum quantized integer coordinate per axis for 63-bit Morton encoding (`2^21 - 1`).
pub const MORTON3_MAX_COORD: u32 = (1 << 21) - 1;
/// Upper bound on brick entries accepted while decoding a `.cgs-idx` sidecar.
const MAX_BRICK_COUNT: usize = 16_000_000;
/// Upper bound on shard count / fingerprint entries accepted while decoding a `.cgs-idx` sidecar.
const MAX_SHARD_COUNT: usize = 1_048_576;

static IDX_TMP_SEQ: AtomicU64 = AtomicU64::new(1);

/// Per-shard file metadata fingerprint stored in `.cgs-idx` v2 for staleness detection.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
pub struct ShardFingerprint {
    pub size_bytes: u64,
    pub mtime_ns: u64,
}

#[inline]
fn split_by_3(a: u32) -> u64 {
    let mut x = (a as u64) & 0x001f_ffff;
    x = (x | (x << 32)) & 0x001f_0000_0000_ffff;
    x = (x | (x << 16)) & 0x001f_0000_ff00_00ff;
    x = (x | (x << 8)) & 0x100f_00f0_0f00_f00f;
    x = (x | (x << 4)) & 0x10c3_0c30_c30c_30c3;
    x = (x | (x << 2)) & 0x1249_2492_4924_9249;
    x
}

#[inline]
fn compact_by_3(mut x: u64) -> u32 {
    x &= 0x1249_2492_4924_9249;
    x = (x ^ (x >> 2)) & 0x10c3_0c30_c30c_30c3;
    x = (x ^ (x >> 4)) & 0x100f_00f0_0f00_f00f;
    x = (x ^ (x >> 8)) & 0x001f_0000_ff00_00ff;
    x = (x ^ (x >> 16)) & 0x001f_0000_0000_ffff;
    x = (x ^ (x >> 32)) & 0x001f_ffff;
    x as u32
}

/// Encode 21-bit quantized 3D integer coordinates `(ix, iy, iz)` into a 63-bit Morton
/// (Z-order) key (`x` at bit offsets `0, 3, 6, ...`, `y` at `1, 4, 7, ...`, `z` at `2, 5, 8, ...`).
///
/// Coordinates above `MORTON3_MAX_COORD` (`2_097_151`) are masked to 21 bits.
#[inline]
pub fn morton3_encode(ix: u32, iy: u32, iz: u32) -> u64 {
    split_by_3(ix) | (split_by_3(iy) << 1) | (split_by_3(iz) << 2)
}

/// Inverse of [`morton3_encode`], extracting the 21-bit `(ix, iy, iz)` integer coordinates.
#[inline]
pub fn morton3_decode(key: u64) -> (u32, u32, u32) {
    (compact_by_3(key), compact_by_3(key >> 1), compact_by_3(key >> 2))
}

/// Quantize a 3D world-space coordinate inside `[domain_min, domain_max]` to `[0, 2^21 - 1]^3`
/// and encode its 63-bit Morton key.
#[inline]
pub fn morton3_from_pos(pos: [f32; 3], domain_min: [f32; 3], domain_max: [f32; 3]) -> u64 {
    if !domain_min.iter().all(|v| v.is_finite()) || !domain_max.iter().all(|v| v.is_finite()) {
        return 0;
    }
    let quantize = |p: f32, lo: f32, hi: f32| -> u32 {
        if p.is_nan() {
            return 0;
        }
        if p.is_infinite() {
            return if p.is_sign_positive() {
                MORTON3_MAX_COORD
            } else {
                0
            };
        }
        let span = (hi as f64 - lo as f64).max(1e-12);
        let t = ((p as f64 - lo as f64) / span).clamp(0.0, 1.0);
        ((t * (MORTON3_MAX_COORD as f64)).round() as u32).min(MORTON3_MAX_COORD)
    };
    morton3_encode(
        quantize(pos[0], domain_min[0], domain_max[0]),
        quantize(pos[1], domain_min[1], domain_max[1]),
        quantize(pos[2], domain_min[2], domain_max[2]),
    )
}

#[inline]
fn f32_rounding_margin(v: f32) -> f64 {
    let bits = v.abs().to_bits();
    if bits == 0x7f7f_ffff {
        (f32::from_bits(bits) as f64) - (f32::from_bits(bits - 1) as f64)
    } else {
        (f32::from_bits(bits + 1) as f64) - (f32::from_bits(bits) as f64)
    }
}

#[inline]
fn widen_f32_lower(v: f32) -> f64 {
    if v.is_finite() {
        (v as f64) - f32_rounding_margin(v)
    } else {
        v as f64
    }
}

#[inline]
fn widen_f32_upper(v: f32) -> f64 {
    if v.is_finite() {
        (v as f64) + f32_rounding_margin(v)
    } else {
        v as f64
    }
}

/// Contiguous spatial brick inside one snapshot shard file.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct SpatialBrick {
    pub key: u64,
    pub shard_idx: u32,
    pub cell_offset: u64,
    pub cell_count: u32,
    pub bbox_min: [f32; 3],
    pub bbox_max: [f32; 3],
}

impl SpatialBrick {
    /// Axis-aligned bounding-box intersection test (inclusive of shared boundaries).
    #[inline]
    pub fn intersects_aabb(&self, min: [f32; 3], max: [f32; 3]) -> bool {
        (0..3).all(|a| {
            self.bbox_min[a].is_finite()
                && self.bbox_max[a].is_finite()
                && self.bbox_min[a] <= self.bbox_max[a]
                && min[a].is_finite()
                && max[a].is_finite()
                && self.bbox_min[a] <= max[a]
                && self.bbox_max[a] >= min[a]
        })
    }

    /// Geometric center of this brick's bounding box.
    #[inline]
    pub fn center(&self) -> [f32; 3] {
        [
            ((self.bbox_min[0] as f64 + self.bbox_max[0] as f64) * 0.5) as f32,
            ((self.bbox_min[1] as f64 + self.bbox_max[1] as f64) * 0.5) as f32,
            ((self.bbox_min[2] as f64 + self.bbox_max[2] as f64) * 0.5) as f32,
        ]
    }

    #[inline]
    fn min_axis_dists_periodic_f64(
        &self,
        center: [f64; 3],
        box_size: Option<f64>,
        widen_f32_bounds: bool,
    ) -> Option<[f64; 3]> {
        let periodic = box_size.filter(|l| l.is_finite() && *l > 0.0);
        let mut dists = [0.0f64; 3];
        for axis in 0..3 {
            let c = center[axis];
            let lo_f32 = self.bbox_min[axis];
            let hi_f32 = self.bbox_max[axis];
            if !c.is_finite() || !lo_f32.is_finite() || !hi_f32.is_finite() || lo_f32 > hi_f32 {
                return None;
            }
            let (lo, hi) = if widen_f32_bounds {
                (widen_f32_lower(lo_f32), widen_f32_upper(hi_f32))
            } else {
                (lo_f32 as f64, hi_f32 as f64)
            };
            dists[axis] = if let Some(l) = periodic {
                let b_span = hi - lo;
                if !b_span.is_finite() || b_span >= l {
                    0.0
                } else {
                    let c_w = c.rem_euclid(l);
                    let b_lo_w = lo.rem_euclid(l);
                    if b_lo_w >= c_w {
                        let gap = b_lo_w - c_w;
                        let wrap_end = l - gap;
                        if wrap_end <= b_span {
                            0.0
                        } else {
                            gap.min(wrap_end - b_span)
                        }
                    } else {
                        let gap = c_w - b_lo_w;
                        if gap <= b_span {
                            0.0
                        } else {
                            (gap - b_span).min(l - gap)
                        }
                    }
                }
            } else if c < lo {
                lo - c
            } else if c > hi {
                c - hi
            } else {
                0.0
            };
        }
        Some(dists)
    }

    #[inline]
    fn min_dist_sq_periodic_f64(&self, center: [f64; 3], box_size: Option<f64>) -> Option<f64> {
        let [dx, dy, dz] = self.min_axis_dists_periodic_f64(center, box_size, false)?;
        Some(dx * dx + dy * dy + dz * dz)
    }

    #[inline]
    fn intersects_sphere_f64(
        &self,
        center: [f64; 3],
        radius: f64,
        box_size: Option<f64>,
        widen_f32_bounds: bool,
    ) -> bool {
        let Some([dx, dy, dz]) =
            self.min_axis_dists_periodic_f64(center, box_size, widen_f32_bounds)
        else {
            return false;
        };
        let r2 = radius * radius;
        if r2.is_finite() {
            dx * dx + dy * dy + dz * dz <= r2
        } else {
            dx.hypot(dy).hypot(dz) <= radius
        }
    }

    /// Squared minimum Euclidean distance from `center` to this brick's AABB,
    /// respecting optional cubic periodic boundary conditions of side `box_size`.
    #[inline]
    pub fn min_dist_sq_periodic(&self, center: [f32; 3], box_size: Option<f32>) -> f32 {
        self.min_dist_sq_periodic_f64(
            [center[0] as f64, center[1] as f64, center[2] as f64],
            box_size.map(|l| l as f64),
        )
        .unwrap_or(f64::INFINITY) as f32
    }
}

/// Morton-ordered out-of-core spatial directory of bricks across all shards of a simulation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BrickDirectory {
    pub version: u32,
    pub domain_min: [f32; 3],
    pub domain_max: [f32; 3],
    pub total_cells: u64,
    pub shard_count: u32,
    pub bricks: Vec<SpatialBrick>,
    /// Optional per-shard `(size_bytes, mtime_ns)` fingerprints (`.cgs-idx` v2) used to detect
    /// modified or replaced snapshot shards before trusting cached brick offsets.
    #[serde(default)]
    pub shard_fingerprints: Vec<ShardFingerprint>,
}

impl BrickDirectory {
    /// Construct a Morton-sorted `BrickDirectory` from a list of bricks.
    pub fn new(
        domain_min: [f32; 3],
        domain_max: [f32; 3],
        shard_count: u32,
        mut bricks: Vec<SpatialBrick>,
    ) -> Self {
        bricks.sort_by_key(|b| (b.key, b.shard_idx, b.cell_offset));
        let total_cells = bricks
            .iter()
            .fold(0u64, |acc, b| acc.saturating_add(b.cell_count as u64));
        Self {
            version: CGS_IDX_VERSION,
            domain_min,
            domain_max,
            total_cells,
            shard_count,
            bricks,
            shard_fingerprints: Vec::new(),
        }
    }

    /// Attach per-shard `(size_bytes, mtime_ns)` fingerprints for staleness validation.
    pub fn with_shard_fingerprints(mut self, fingerprints: Vec<ShardFingerprint>) -> Self {
        self.shard_fingerprints = fingerprints;
        self
    }

    /// Validate structural and geometric invariants of this brick directory.
    pub fn validate(&self) -> Result<(), IoError> {
        if self.version != CGS_IDX_VERSION_V1 && self.version != CGS_IDX_VERSION {
            return Err(IoError::InvalidIndex(format!(
                "unsupported .cgs-idx version {} (expected {CGS_IDX_VERSION_V1} or {CGS_IDX_VERSION})",
                self.version
            )));
        }
        if self.version == CGS_IDX_VERSION_V1 && !self.shard_fingerprints.is_empty() {
            return Err(IoError::InvalidIndex(
                "v1 .cgs-idx cannot carry shard_fingerprints".into(),
            ));
        }
        for axis in 0..3 {
            let lo = self.domain_min[axis];
            let hi = self.domain_max[axis];
            if !lo.is_finite() || !hi.is_finite() {
                return Err(IoError::InvalidIndex(format!(
                    "non-finite domain bounds on axis {axis}: [{lo}, {hi}]"
                )));
            }
            if lo > hi {
                return Err(IoError::InvalidIndex(format!(
                    "inverted domain bounds on axis {axis}: {lo} > {hi}"
                )));
            }
        }
        if !self.shard_fingerprints.is_empty()
            && self.shard_fingerprints.len() != self.shard_count as usize
        {
            return Err(IoError::InvalidIndex(format!(
                "shard_fingerprints length {} does not match shard_count {}",
                self.shard_fingerprints.len(),
                self.shard_count
            )));
        }
        let mut cell_sum = 0u64;
        for (idx, b) in self.bricks.iter().enumerate() {
            if b.shard_idx >= self.shard_count {
                return Err(IoError::InvalidIndex(format!(
                    "brick {idx} shard_idx {} out of range (shard_count={})",
                    b.shard_idx, self.shard_count
                )));
            }
            if b.cell_offset.checked_add(b.cell_count as u64).is_none() {
                return Err(IoError::InvalidIndex(format!(
                    "brick {idx} cell range overflows u64 (offset={}, count={})",
                    b.cell_offset, b.cell_count
                )));
            }
            for axis in 0..3 {
                let lo = b.bbox_min[axis];
                let hi = b.bbox_max[axis];
                if !lo.is_finite() || !hi.is_finite() {
                    return Err(IoError::InvalidIndex(format!(
                        "brick {idx} has non-finite bbox on axis {axis}: [{lo}, {hi}]"
                    )));
                }
                if lo > hi {
                    return Err(IoError::InvalidIndex(format!(
                        "brick {idx} has inverted bbox on axis {axis}: {lo} > {hi}"
                    )));
                }
            }
            cell_sum = cell_sum.checked_add(b.cell_count as u64).ok_or_else(|| {
                IoError::InvalidIndex("sum of brick cell_counts overflows u64".into())
            })?;
        }
        if cell_sum != self.total_cells {
            return Err(IoError::InvalidIndex(format!(
                "total_cells header ({}) disagrees with sum of brick cell_counts ({cell_sum})",
                self.total_cells
            )));
        }
        Ok(())
    }

    /// Number of indexed spatial bricks.
    #[inline]
    pub fn len(&self) -> usize {
        self.bricks.len()
    }

    /// Returns `true` if the directory contains no bricks.
    #[inline]
    pub fn is_empty(&self) -> bool {
        self.bricks.is_empty()
    }

    /// Return all spatial bricks overlapping the axis-aligned query box `[min, max]`,
    /// preserving Morton Z-order for cache-friendly streaming.
    pub fn query_frustum_aabb(&self, min: [f32; 3], max: [f32; 3]) -> Vec<&SpatialBrick> {
        if !min.iter().all(|v| v.is_finite()) || !max.iter().all(|v| v.is_finite()) {
            return Vec::new();
        }
        let qmin = [min[0].min(max[0]), min[1].min(max[1]), min[2].min(max[2])];
        let qmax = [min[0].max(max[0]), min[1].max(max[1]), min[2].max(max[2])];

        // Fast domain reject
        if (0..3).any(|a| {
            !self.domain_min[a].is_finite()
                || !self.domain_max[a].is_finite()
                || self.domain_min[a] > self.domain_max[a]
                || self.domain_min[a] > qmax[a]
                || self.domain_max[a] < qmin[a]
        }) {
            return Vec::new();
        }

        self.bricks
            .iter()
            .filter(|b| b.intersects_aabb(qmin, qmax))
            .collect()
    }

    /// Return all spatial bricks intersecting a sphere `(center, radius)`.
    pub fn query_sphere(&self, center: [f32; 3], radius: f32) -> Vec<&SpatialBrick> {
        if !center.iter().all(|v| v.is_finite()) || !radius.is_finite() || radius < 0.0 {
            return Vec::new();
        }
        let c64 = [center[0] as f64, center[1] as f64, center[2] as f64];
        let r64 = radius as f64;
        let qmin = [center[0] - radius, center[1] - radius, center[2] - radius];
        let qmax = [center[0] + radius, center[1] + radius, center[2] + radius];

        if qmin.iter().all(|v| v.is_finite()) && qmax.iter().all(|v| v.is_finite()) {
            self.query_frustum_aabb(qmin, qmax)
                .into_iter()
                .filter(|b| b.intersects_sphere_f64(c64, r64, None, false))
                .collect()
        } else {
            self.bricks
                .iter()
                .filter(|b| b.intersects_sphere_f64(c64, r64, None, false))
                .collect()
        }
    }

    /// Return all spatial bricks intersecting a sphere `(center, radius)`, handling
    /// cubic periodic box wrapping when `box_size` is `Some(L)` with `L > 0`.
    pub fn query_sphere_periodic(
        &self,
        center: [f32; 3],
        radius: f32,
        box_size: Option<f32>,
    ) -> Vec<&SpatialBrick> {
        if !center.iter().all(|v| v.is_finite()) || !radius.is_finite() || radius < 0.0 {
            return Vec::new();
        }
        let periodic = box_size.filter(|l| l.is_finite() && *l > 0.0);
        if periodic.is_none() {
            return self.query_sphere(center, radius);
        }
        let c64 = [center[0] as f64, center[1] as f64, center[2] as f64];
        let r64 = radius as f64;
        let periodic64 = periodic.map(|l| l as f64);
        self.bricks
            .iter()
            .filter(|b| b.intersects_sphere_f64(c64, r64, periodic64, false))
            .collect()
    }

    /// Query matching bricks and sorted unique shard indices intersecting a sphere
    /// `(center_kpc, radius_kpc)` with optional periodic `box_size_kpc`.
    pub fn query_shards_for_sphere(
        &self,
        center_kpc: [f64; 3],
        radius_kpc: f64,
        box_size_kpc: Option<f64>,
    ) -> (Vec<u32>, Vec<SpatialBrick>) {
        if !center_kpc.iter().all(|v| v.is_finite())
            || !radius_kpc.is_finite()
            || radius_kpc < 0.0
        {
            return (Vec::new(), Vec::new());
        }
        let periodic64 = box_size_kpc.filter(|l| l.is_finite() && *l > 0.0);
        let hits: Vec<SpatialBrick> = self
            .bricks
            .iter()
            .filter(|b| b.intersects_sphere_f64(center_kpc, radius_kpc, periodic64, true))
            .copied()
            .collect();
        let mut shard_ids: Vec<u32> = hits.iter().map(|b| b.shard_idx).collect();
        shard_ids.sort_unstable();
        shard_ids.dedup();
        (shard_ids, hits)
    }

    /// Return all spatial bricks overlapping an axis-aligned box `[xmin, ymin, zmin, xmax, ymax, zmax]`,
    /// handling periodic wrapping when `box_size` is `Some(L)` with `L > 0` (including wrapped
    /// intervals where `min > max`).
    pub fn query_frustum_aabb_periodic(
        &self,
        bbox: [f64; 6],
        box_size: Option<f64>,
    ) -> Vec<&SpatialBrick> {
        if !bbox.iter().all(|v| v.is_finite()) {
            return Vec::new();
        }
        let periodic = box_size.filter(|l| l.is_finite() && *l > 0.0);
        let Some(l) = periodic else {
            if bbox[0] > bbox[3] || bbox[1] > bbox[4] || bbox[2] > bbox[5] {
                return Vec::new();
            }
            if (0..3).any(|a| {
                let dmin = self.domain_min[a];
                let dmax = self.domain_max[a];
                !dmin.is_finite()
                    || !dmax.is_finite()
                    || dmin > dmax
                    || widen_f32_lower(dmin) > bbox[a + 3]
                    || widen_f32_upper(dmax) < bbox[a]
            }) {
                return Vec::new();
            }
            return self
                .bricks
                .iter()
                .filter(|b| {
                    (0..3).all(|a| {
                        let lo = b.bbox_min[a];
                        let hi = b.bbox_max[a];
                        lo.is_finite()
                            && hi.is_finite()
                            && lo <= hi
                            && widen_f32_lower(lo) <= bbox[a + 3]
                            && widen_f32_upper(hi) >= bbox[a]
                    })
                })
                .collect();
        };

        let axis_overlaps = |b_lo_f32: f32, b_hi_f32: f32, q_lo: f64, q_hi: f64| -> bool {
            if !b_lo_f32.is_finite() || !b_hi_f32.is_finite() || b_hi_f32 < b_lo_f32 {
                return false;
            }
            let b_lo = widen_f32_lower(b_lo_f32);
            let b_hi = widen_f32_upper(b_hi_f32);
            let span = if q_lo <= q_hi {
                let diff = q_hi - q_lo;
                if !diff.is_finite() || diff >= l {
                    return true;
                }
                diff
            } else {
                (q_hi.rem_euclid(l) - q_lo.rem_euclid(l)).rem_euclid(l)
            };
            let b_span = b_hi - b_lo;
            if !b_span.is_finite() || b_span >= l {
                return true;
            }
            let lo_w = q_lo.rem_euclid(l);
            let b_lo_w = b_lo.rem_euclid(l);
            if b_lo_w >= lo_w {
                let gap = b_lo_w - lo_w;
                gap <= span || (l - gap) <= b_span
            } else {
                let gap = lo_w - b_lo_w;
                gap <= b_span || (l - gap) <= span
            }
        };

        self.bricks
            .iter()
            .filter(|b| {
                (0..3).all(|axis| {
                    axis_overlaps(
                        b.bbox_min[axis],
                        b.bbox_max[axis],
                        bbox[axis],
                        bbox[axis + 3],
                    )
                })
            })
            .collect()
    }

    /// Query matching bricks and sorted unique shard indices intersecting a bounding box
    /// `[xmin, ymin, zmin, xmax, ymax, zmax]` with optional periodic `box_size_kpc`.
    pub fn query_shards_for_bbox(
        &self,
        bbox: [f64; 6],
        box_size_kpc: Option<f64>,
    ) -> (Vec<u32>, Vec<SpatialBrick>) {
        let hits: Vec<SpatialBrick> = self
            .query_frustum_aabb_periodic(bbox, box_size_kpc)
            .into_iter()
            .copied()
            .collect();
        let mut shard_ids: Vec<u32> = hits.iter().map(|b| b.shard_idx).collect();
        shard_ids.sort_unstable();
        shard_ids.dedup();
        (shard_ids, hits)
    }

    /// Serialize this brick directory into the compact little-endian `.cgs-idx` binary format.
    pub fn to_bytes(&self) -> Result<Vec<u8>, IoError> {
        let brick_count = u32::try_from(self.bricks.len()).map_err(|_| {
            IoError::InvalidIndex("brick count exceeds u32::MAX for .cgs-idx format".into())
        })?;
        let fp_count = u32::try_from(self.shard_fingerprints.len()).map_err(|_| {
            IoError::InvalidIndex("shard fingerprint count exceeds u32::MAX".into())
        })?;
        let extra = if self.version >= CGS_IDX_VERSION {
            self.shard_fingerprints
                .len()
                .checked_mul(16)
                .and_then(|n| n.checked_add(4))
                .ok_or_else(|| IoError::InvalidIndex(".cgs-idx trailer size overflows usize".into()))?
        } else {
            0
        };
        let total_cap = self
            .bricks
            .len()
            .checked_mul(48)
            .and_then(|n| n.checked_add(48))
            .and_then(|n| n.checked_add(extra))
            .ok_or_else(|| IoError::InvalidIndex(".cgs-idx buffer size overflows usize".into()))?;
        let mut buf = Vec::with_capacity(total_cap);

        buf.write_all(CGS_IDX_MAGIC)?;
        buf.write_u32::<LittleEndian>(self.version)?;
        buf.write_u32::<LittleEndian>(self.shard_count)?;
        buf.write_u32::<LittleEndian>(brick_count)?;
        buf.write_u64::<LittleEndian>(self.total_cells)?;
        for &v in &self.domain_min {
            buf.write_f32::<LittleEndian>(v)?;
        }
        for &v in &self.domain_max {
            buf.write_f32::<LittleEndian>(v)?;
        }

        for b in &self.bricks {
            buf.write_u64::<LittleEndian>(b.key)?;
            buf.write_u32::<LittleEndian>(b.shard_idx)?;
            buf.write_u32::<LittleEndian>(b.cell_count)?;
            buf.write_u64::<LittleEndian>(b.cell_offset)?;
            for &v in &b.bbox_min {
                buf.write_f32::<LittleEndian>(v)?;
            }
            for &v in &b.bbox_max {
                buf.write_f32::<LittleEndian>(v)?;
            }
        }

        if self.version >= CGS_IDX_VERSION {
            buf.write_u32::<LittleEndian>(fp_count)?;
            for fp in &self.shard_fingerprints {
                buf.write_u64::<LittleEndian>(fp.size_bytes)?;
                buf.write_u64::<LittleEndian>(fp.mtime_ns)?;
            }
        }

        Ok(buf)
    }

    /// Deserialize a `BrickDirectory` from `.cgs-idx` bytes.
    pub fn from_bytes(bytes: &[u8]) -> Result<Self, IoError> {
        let mut cur = Cursor::new(bytes);
        Self::read_from_reader(&mut cur)
    }

    /// Write `.cgs-idx` sidecar atomically to disk via a temp file and rename in the same directory.
    pub fn write_to_file(&self, path: &Path) -> Result<(), IoError> {
        let raw_bytes = path.as_os_str().as_encoded_bytes();
        if raw_bytes.ends_with(b"/") || (cfg!(windows) && raw_bytes.ends_with(b"\\")) {
            return Err(IoError::InvalidIndex(format!(
                "invalid .cgs-idx output path: {}",
                path.display()
            )));
        }
        let Some(file_name) = path.file_name().filter(|n| !n.is_empty()) else {
            return Err(IoError::InvalidIndex(format!(
                "invalid .cgs-idx output path: {}",
                path.display()
            )));
        };
        if path.is_dir() {
            return Err(IoError::InvalidIndex(format!(
                ".cgs-idx output path is a directory: {}",
                path.display()
            )));
        }
        let bytes = self.to_bytes()?;
        let parent = match path.parent() {
            Some(p) if !p.as_os_str().is_empty() => p,
            _ => Path::new("."),
        };
        let pid = std::process::id();
        let mut tmp_path = None;
        let mut tmp_file = None;
        for _ in 0..16 {
            let seq = IDX_TMP_SEQ.fetch_add(1, Ordering::Relaxed);
            let mut tmp_name = file_name.to_os_string();
            tmp_name.push(format!(".tmp.{pid}.{seq}"));
            let candidate = parent.join(tmp_name);
            match OpenOptions::new()
                .write(true)
                .create_new(true)
                .open(&candidate)
            {
                Ok(f) => {
                    tmp_path = Some(candidate);
                    tmp_file = Some(f);
                    break;
                }
                Err(err) if err.kind() == std::io::ErrorKind::AlreadyExists => continue,
                Err(err) => return Err(err.into()),
            }
        }
        let (Some(tmp_path), Some(file)) = (tmp_path, tmp_file) else {
            return Err(IoError::InvalidIndex(
                "failed to allocate unique temporary file for .cgs-idx write".into(),
            ));
        };

        let write_result = (|| -> Result<(), IoError> {
            let mut writer = BufWriter::new(file);
            writer.write_all(&bytes)?;
            writer.flush()?;
            drop(writer);
            fs::rename(&tmp_path, path)?;
            Ok(())
        })();
        if write_result.is_err() {
            let _ = fs::remove_file(&tmp_path);
        }
        write_result
    }

    /// Read `.cgs-idx` sidecar from disk.
    pub fn read_from_file(path: &Path) -> Result<Self, IoError> {
        if path.is_dir() {
            return Err(IoError::InvalidIndex(format!(
                ".cgs-idx path is not a regular file: {}",
                path.display()
            )));
        }
        let file = File::open(path)?;
        if !file.metadata()?.is_file() {
            return Err(IoError::InvalidIndex(format!(
                ".cgs-idx path is not a regular file: {}",
                path.display()
            )));
        }
        let mut reader = BufReader::new(file);
        Self::read_from_reader(&mut reader)
    }

    fn read_from_reader<R: Read>(reader: &mut R) -> Result<Self, IoError> {
        let mut magic = [0u8; 4];
        reader
            .read_exact(&mut magic)
            .map_err(|_| IoError::InvalidIndex("truncated .cgs-idx header magic".into()))?;
        if &magic != CGS_IDX_MAGIC {
            return Err(IoError::InvalidIndex(format!(
                "invalid .cgs-idx magic: expected {:?}, got {:?}",
                CGS_IDX_MAGIC, magic
            )));
        }

        let version = reader.read_u32::<LittleEndian>()?;
        if version != CGS_IDX_VERSION_V1 && version != CGS_IDX_VERSION {
            return Err(IoError::InvalidIndex(format!(
                "unsupported .cgs-idx version {version} (expected {CGS_IDX_VERSION_V1} or {CGS_IDX_VERSION})"
            )));
        }

        let shard_count = reader.read_u32::<LittleEndian>()?;
        let shard_count_usize = usize::try_from(shard_count).map_err(|_| {
            IoError::InvalidIndex(format!("shard_count {shard_count} overflows usize"))
        })?;
        if shard_count_usize > MAX_SHARD_COUNT {
            return Err(IoError::InvalidIndex(format!(
                "shard_count {shard_count} exceeds maximum allowed ({MAX_SHARD_COUNT})"
            )));
        }
        let brick_count = usize::try_from(reader.read_u32::<LittleEndian>()?).map_err(|_| {
            IoError::InvalidIndex("brick_count overflows usize".into())
        })?;
        if brick_count > MAX_BRICK_COUNT {
            return Err(IoError::InvalidIndex(format!(
                "brick_count {brick_count} exceeds maximum allowed ({MAX_BRICK_COUNT})"
            )));
        }
        let total_cells = reader.read_u64::<LittleEndian>()?;

        let mut domain_min = [0.0f32; 3];
        let mut domain_max = [0.0f32; 3];
        for v in &mut domain_min {
            *v = reader.read_f32::<LittleEndian>()?;
        }
        for v in &mut domain_max {
            *v = reader.read_f32::<LittleEndian>()?;
        }

        let mut bricks = Vec::with_capacity(brick_count.min(4096));
        for _ in 0..brick_count {
            let key = reader.read_u64::<LittleEndian>()?;
            let shard_idx = reader.read_u32::<LittleEndian>()?;
            let cell_count = reader.read_u32::<LittleEndian>()?;
            let cell_offset = reader.read_u64::<LittleEndian>()?;
            let mut bbox_min = [0.0f32; 3];
            let mut bbox_max = [0.0f32; 3];
            for v in &mut bbox_min {
                *v = reader.read_f32::<LittleEndian>()?;
            }
            for v in &mut bbox_max {
                *v = reader.read_f32::<LittleEndian>()?;
            }
            bricks.push(SpatialBrick {
                key,
                shard_idx,
                cell_offset,
                cell_count,
                bbox_min,
                bbox_max,
            });
        }

        let shard_fingerprints = if version >= CGS_IDX_VERSION {
            let fp_count = usize::try_from(reader.read_u32::<LittleEndian>()?).map_err(|_| {
                IoError::InvalidIndex("shard_fingerprints count overflows usize".into())
            })?;
            if fp_count > MAX_SHARD_COUNT {
                return Err(IoError::InvalidIndex(format!(
                    "shard_fingerprints count {fp_count} exceeds maximum allowed ({MAX_SHARD_COUNT})"
                )));
            }
            if fp_count != 0 && fp_count != shard_count_usize {
                return Err(IoError::InvalidIndex(format!(
                    "shard_fingerprints count {fp_count} does not match shard_count {shard_count}"
                )));
            }
            let mut fps = Vec::with_capacity(fp_count.min(4096));
            for _ in 0..fp_count {
                let size_bytes = reader.read_u64::<LittleEndian>()?;
                let mtime_ns = reader.read_u64::<LittleEndian>()?;
                fps.push(ShardFingerprint {
                    size_bytes,
                    mtime_ns,
                });
            }
            fps
        } else {
            Vec::new()
        };

        let mut trailing = [0u8; 1];
        loop {
            match reader.read(&mut trailing) {
                Ok(0) => break,
                Ok(_) => {
                    return Err(IoError::InvalidIndex(
                        "unexpected trailing bytes after .cgs-idx payload".into(),
                    ));
                }
                Err(err) if err.kind() == std::io::ErrorKind::Interrupted => continue,
                Err(err) => return Err(err.into()),
            }
        }

        let dir = Self {
            version,
            domain_min,
            domain_max,
            total_cells,
            shard_count,
            bricks,
            shard_fingerprints,
        };
        dir.validate()?;
        Ok(dir)
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_morton3_bit_interleaving_and_roundtrip() {
        assert_eq!(morton3_encode(0, 0, 0), 0);
        assert_eq!(morton3_encode(1, 0, 0), 0b001);
        assert_eq!(morton3_encode(0, 1, 0), 0b010);
        assert_eq!(morton3_encode(0, 0, 1), 0b100);
        assert_eq!(morton3_encode(1, 1, 1), 0b111);
        assert_eq!(
            morton3_encode(MORTON3_MAX_COORD, MORTON3_MAX_COORD, MORTON3_MAX_COORD),
            0x7fff_ffff_ffff_ffff
        );

        // Verify every single bit position 0..21 independently on each axis
        for bit in 0..21u32 {
            let v = 1u32 << bit;
            assert_eq!(morton3_encode(v, 0, 0), 1u64 << (3 * bit));
            assert_eq!(morton3_encode(0, v, 0), 1u64 << (3 * bit + 1));
            assert_eq!(morton3_encode(0, 0, v), 1u64 << (3 * bit + 2));
            assert_eq!(morton3_decode(morton3_encode(v, 0, 0)), (v, 0, 0));
            assert_eq!(morton3_decode(morton3_encode(0, v, 0)), (0, v, 0));
            assert_eq!(morton3_decode(morton3_encode(0, 0, v)), (0, 0, v));
        }

        let cases = [
            (0, 0, 0),
            (42, 1337, 65535),
            (1_048_575, 524_287, 2_097_151),
            (123_456, 789_012, 345_678),
        ];
        for (x, y, z) in cases {
            let key = morton3_encode(x, y, z);
            assert_eq!(key >> 63, 0, "must fit in 63 bits");
            assert_eq!(morton3_decode(key), (x, y, z));
        }
    }

    #[test]
    fn test_brick_directory_aabb_query_and_cgs_idx_roundtrip() {
        let domain_min = [0.0, 0.0, 0.0];
        let domain_max = [100.0, 100.0, 100.0];

        let mut bricks = Vec::new();
        let mut offset = 0u64;
        for iz in 0..4u32 {
            for iy in 0..4u32 {
                for ix in 0..4u32 {
                    let bmin = [ix as f32 * 25.0, iy as f32 * 25.0, iz as f32 * 25.0];
                    let bmax = [bmin[0] + 25.0, bmin[1] + 25.0, bmin[2] + 25.0];
                    let center = [bmin[0] + 12.5, bmin[1] + 12.5, bmin[2] + 12.5];
                    bricks.push(SpatialBrick {
                        key: morton3_from_pos(center, domain_min, domain_max),
                        shard_idx: iz % 2,
                        cell_offset: offset,
                        cell_count: 1024,
                        bbox_min: bmin,
                        bbox_max: bmax,
                    });
                    offset += 1024;
                }
            }
        }

        let dir = BrickDirectory::new(domain_min, domain_max, 2, bricks);
        assert_eq!(dir.len(), 64);
        assert_eq!(dir.total_cells, 64 * 1024);

        // Verify Morton ordering is monotonically non-decreasing
        for w in dir.bricks.windows(2) {
            assert!(w[0].key <= w[1].key);
        }

        // Query interior of single brick (ix=1, iy=2, iz=3) -> [25..50, 50..75, 75..100]
        let single = dir.query_frustum_aabb([30.0, 55.0, 80.0], [45.0, 70.0, 95.0]);
        assert_eq!(single.len(), 1);
        assert_eq!(single[0].bbox_min, [25.0, 50.0, 75.0]);

        // Query crossing a 2x2x2 corner at (50, 50, 50)
        let octant = dir.query_frustum_aabb([49.0, 49.0, 49.0], [51.0, 51.0, 51.0]);
        assert_eq!(octant.len(), 8);

        // Disjoint query outside domain
        let empty = dir.query_frustum_aabb([120.0, 120.0, 120.0], [150.0, 150.0, 150.0]);
        assert!(empty.is_empty());

        // Binary .cgs-idx roundtrip
        let bytes = dir.to_bytes().unwrap();
        assert_eq!(&bytes[..4], CGS_IDX_MAGIC);
        let decoded = BrickDirectory::from_bytes(&bytes).unwrap();
        assert_eq!(decoded, dir);
    }

    #[test]
    fn test_brick_directory_periodic_sphere_and_shard_culling() {
        let domain_min = [0.0, 0.0, 0.0];
        let domain_max = [1000.0, 1000.0, 1000.0];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos([25.0, 500.0, 500.0], domain_min, domain_max),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 500,
                bbox_min: [0.0, 450.0, 450.0],
                bbox_max: [50.0, 550.0, 550.0],
            },
            SpatialBrick {
                key: morton3_from_pos([975.0, 500.0, 500.0], domain_min, domain_max),
                shard_idx: 3,
                cell_offset: 0,
                cell_count: 500,
                bbox_min: [950.0, 450.0, 450.0],
                bbox_max: [1000.0, 550.0, 550.0],
            },
            SpatialBrick {
                key: morton3_from_pos([500.0, 500.0, 500.0], domain_min, domain_max),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 500,
                bbox_min: [450.0, 450.0, 450.0],
                bbox_max: [550.0, 550.0, 550.0],
            },
        ];
        let dir = BrickDirectory::new(domain_min, domain_max, 4, bricks);

        // Non-periodic query near x=10 only hits shard 0
        let (non_periodic_shards, _) = dir.query_shards_for_sphere([10.0, 500.0, 500.0], 40.0, None);
        assert_eq!(non_periodic_shards, vec![0]);

        // Periodic query near x=10 with L=1000 wraps across x=0/1000 to include shard 3, while skipping shard 1 & 2!
        let (periodic_shards, hits) =
            dir.query_shards_for_sphere([10.0, 500.0, 500.0], 40.0, Some(1000.0));
        assert_eq!(periodic_shards, vec![0, 3]);
        assert_eq!(hits.len(), 2);
    }

    #[test]
    fn test_brick_directory_rejects_excessive_brick_count_and_truncation() {
        let make_header = |brick_count: u32| -> Vec<u8> {
            let mut buf = Vec::new();
            buf.extend_from_slice(CGS_IDX_MAGIC);
            buf.write_u32::<LittleEndian>(CGS_IDX_VERSION).unwrap();
            buf.write_u32::<LittleEndian>(1).unwrap(); // shard_count
            buf.write_u32::<LittleEndian>(brick_count).unwrap();
            buf.write_u64::<LittleEndian>(0).unwrap(); // total_cells
            for _ in 0..6 {
                buf.write_f32::<LittleEndian>(0.0).unwrap();
            }
            buf
        };

        // 1. brick_count > MAX_BRICK_COUNT (16_000_000) returns IoError::InvalidIndex
        let too_many = make_header(16_000_001);
        let err = BrickDirectory::from_bytes(&too_many).unwrap_err();
        assert!(matches!(err, IoError::InvalidIndex(_)), "got {err:?}");

        // 2. Large valid brick_count on truncated stream fails cleanly without huge preallocation
        let truncated = make_header(1_000_000);
        let err = BrickDirectory::from_bytes(&truncated).unwrap_err();
        assert!(matches!(err, IoError::Io(_)), "got {err:?}");
    }

    #[test]
    fn test_brick_directory_rejects_corrupt_bounds_and_shard_idx() {
        let valid_brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 100,
            bbox_min: [0.0, 0.0, 0.0],
            bbox_max: [10.0, 10.0, 10.0],
        };

        // NaN domain
        let mut dir = BrickDirectory::new([f32::NAN, 0.0, 0.0], [10.0; 3], 1, vec![valid_brick]);
        let bytes = dir.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&bytes), Err(IoError::InvalidIndex(_))));

        // Inverted domain
        dir = BrickDirectory::new([20.0, 0.0, 0.0], [10.0, 10.0, 10.0], 1, vec![valid_brick]);
        let bytes = dir.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&bytes), Err(IoError::InvalidIndex(_))));

        // Inverted brick bbox
        let mut bad_brick = valid_brick;
        bad_brick.bbox_min = [5.0, 0.0, 0.0];
        bad_brick.bbox_max = [2.0, 10.0, 10.0];
        dir = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![bad_brick]);
        let bytes = dir.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&bytes), Err(IoError::InvalidIndex(_))));

        // Non-finite brick bbox
        bad_brick = valid_brick;
        bad_brick.bbox_max[1] = f32::INFINITY;
        dir = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![bad_brick]);
        let bytes = dir.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&bytes), Err(IoError::InvalidIndex(_))));

        // Out-of-range shard_idx
        bad_brick = valid_brick;
        bad_brick.shard_idx = 2;
        dir = BrickDirectory::new([0.0; 3], [10.0; 3], 2, vec![bad_brick]);
        let bytes = dir.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&bytes), Err(IoError::InvalidIndex(_))));

        // Valid v2 with shard fingerprints roundtrips cleanly
        let ok = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![valid_brick])
            .with_shard_fingerprints(vec![ShardFingerprint {
                size_bytes: 4096,
                mtime_ns: 1_700_000_000_000_000_000,
            }]);
        let bytes = ok.to_bytes().unwrap();
        let decoded = BrickDirectory::from_bytes(&bytes).unwrap();
        assert_eq!(decoded, ok);
    }

    #[test]
    fn test_brick_directory_periodic_wrapped_bbox_query() {
        let dmin = [0.0, 0.0, 0.0];
        let dmax = [100.0, 100.0, 100.0];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos([2.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 10,
                bbox_min: [0.0, 40.0, 40.0],
                bbox_max: [6.0, 60.0, 60.0],
            },
            SpatialBrick {
                key: morton3_from_pos([50.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 10,
                bbox_min: [40.0, 40.0, 40.0],
                bbox_max: [60.0, 60.0, 60.0],
            },
            SpatialBrick {
                key: morton3_from_pos([98.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 2,
                cell_offset: 0,
                cell_count: 10,
                bbox_min: [94.0, 40.0, 40.0],
                bbox_max: [100.0, 60.0, 60.0],
            },
        ];
        let dir = BrickDirectory::new(dmin, dmax, 3, bricks);

        // Wrapped periodic bbox [95, 0, 0, 5, 100, 100] with L=100 hits shards 0 and 2, skips shard 1
        let (shards, hits) = dir.query_shards_for_bbox([95.0, 0.0, 0.0, 5.0, 100.0, 100.0], Some(100.0));
        assert_eq!(shards, vec![0, 2]);
        assert_eq!(hits.len(), 2);

        // Non-periodic inverted bbox returns empty
        let (np_shards, np_hits) = dir.query_shards_for_bbox([95.0, 0.0, 0.0, 5.0, 100.0, 100.0], None);
        assert!(np_shards.is_empty());
        assert!(np_hits.is_empty());
    }

    #[test]
    fn test_brick_directory_periodic_sphere_above_1_5_box_and_below_neg_0_5_box() {
        let dmin = [0.0, 0.0, 0.0];
        let dmax = [100.0, 100.0, 100.0];
        let bricks = vec![
            SpatialBrick {
                key: morton3_from_pos([2.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 0,
                cell_offset: 0,
                cell_count: 10,
                bbox_min: [0.0, 40.0, 40.0],
                bbox_max: [6.0, 60.0, 60.0],
            },
            SpatialBrick {
                key: morton3_from_pos([98.0, 50.0, 50.0], dmin, dmax),
                shard_idx: 1,
                cell_offset: 0,
                cell_count: 10,
                bbox_min: [94.0, 40.0, 40.0],
                bbox_max: [100.0, 60.0, 60.0],
            },
        ];
        let dir = BrickDirectory::new(dmin, dmax, 2, bricks);

        // Center at 2.0 * L + 1.0 (> 1.5 * L) wraps to x = 1.0, radius 4.0 hits both shards 0 and 1
        let (shards_hi, hits_hi) = dir.query_shards_for_sphere([201.0, 50.0, 50.0], 4.0, Some(100.0));
        assert_eq!(shards_hi, vec![0, 1]);
        assert_eq!(hits_hi.len(), 2);

        // Center at 1.6 * L = 160.0 wraps to x = 60.0 -> far from [0,6] and [94,100]
        let (shards_mid, _) = dir.query_shards_for_sphere([160.0, 50.0, 50.0], 4.0, Some(100.0));
        assert!(shards_mid.is_empty());

        // Center at -0.99 * L = -99.0 (< -0.5 * L) wraps to x = 1.0 -> hits both shards
        let (shards_lo, hits_lo) = dir.query_shards_for_sphere([-99.0, 50.0, 50.0], 4.0, Some(100.0));
        assert_eq!(shards_lo, vec![0, 1]);
        assert_eq!(hits_lo.len(), 2);
    }

    #[test]
    fn test_morton3_from_pos_handles_nan_inf_and_extreme_f32_ranges() {
        let dmin = [0.0, 0.0, 0.0];
        let dmax = [100.0, 100.0, 100.0];
        assert_eq!(
            morton3_decode(morton3_from_pos([f32::NAN, f32::INFINITY, f32::NEG_INFINITY], dmin, dmax)),
            (0, MORTON3_MAX_COORD, 0)
        );
        assert_eq!(
            morton3_from_pos([1.0, 2.0, 3.0], [f32::NAN, 0.0, 0.0], dmax),
            0
        );
        assert_eq!(
            morton3_from_pos([1.0, 2.0, 3.0], dmin, [f32::INFINITY, 10.0, 10.0]),
            0
        );
        // Full f32 range overflows (hi - lo) in f32 but succeeds cleanly in f64.
        let wide_key = morton3_from_pos([0.0, 0.0, 0.0], [-f32::MAX; 3], [f32::MAX; 3]);
        let (ix, iy, iz) = morton3_decode(wide_key);
        let mid = MORTON3_MAX_COORD / 2;
        assert!(ix.abs_diff(mid) <= 1 && iy.abs_diff(mid) <= 1 && iz.abs_diff(mid) <= 1);
    }

    #[test]
    fn test_spatial_brick_center_and_min_dist_reject_overflow_and_nan() {
        let huge = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 1,
            bbox_min: [2.0e38, -2.0e38, 0.0],
            bbox_max: [3.0e38, -1.0e38, 10.0],
        };
        let c = huge.center();
        assert!(c.iter().all(|v| v.is_finite()), "center overflowed: {c:?}");
        assert!((c[0] - 2.5e38).abs() < 1.0e32);

        let normal = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 1,
            bbox_min: [10.0, 10.0, 10.0],
            bbox_max: [20.0, 20.0, 20.0],
        };
        assert!(normal.min_dist_sq_periodic([f32::NAN, 15.0, 15.0], None).is_infinite());
        assert!(normal.min_dist_sq_periodic([f32::INFINITY, 15.0, 15.0], None).is_infinite());
        assert!(normal.min_dist_sq_periodic([f32::NAN, 15.0, 15.0], Some(100.0)).is_infinite());
        assert!(normal.min_dist_sq_periodic([f32::INFINITY, 15.0, 15.0], Some(100.0)).is_infinite());

        let nan_brick = SpatialBrick {
            bbox_min: [f32::NAN, 0.0, 0.0],
            bbox_max: [10.0, 10.0, 10.0],
            ..normal
        };
        assert!(nan_brick.min_dist_sq_periodic([5.0, 5.0, 5.0], None).is_infinite());
        assert!(nan_brick.min_dist_sq_periodic([5.0, 5.0, 5.0], Some(100.0)).is_infinite());
    }

    #[test]
    fn test_queries_reject_nan_inf_and_negative_radius_and_handle_huge_f64_bbox() {
        let brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 4,
            bbox_min: [0.0, 0.0, 0.0],
            bbox_max: [10.0, 10.0, 10.0],
        };
        let dir = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![brick]);

        // NaN in query_frustum_aabb must not collapse via f32::NAN.min/max to a valid point.
        assert!(dir.query_frustum_aabb([f32::NAN, 0.0, 0.0], [5.0, 5.0, 5.0]).is_empty());
        assert!(dir.query_frustum_aabb([0.0, 0.0, 0.0], [f32::INFINITY, 5.0, 5.0]).is_empty());

        // NaN/Inf/negative radius or center must return empty across all sphere queries.
        assert!(dir.query_sphere([5.0, 5.0, 5.0], f32::NAN).is_empty());
        assert!(dir.query_sphere([5.0, 5.0, 5.0], f32::INFINITY).is_empty());
        assert!(dir.query_sphere([5.0, 5.0, 5.0], -1.0).is_empty());
        assert!(dir.query_sphere([f32::NAN, 5.0, 5.0], 5.0).is_empty());
        assert!(dir.query_sphere_periodic([5.0, 5.0, 5.0], f32::NAN, Some(100.0)).is_empty());
        assert!(dir.query_sphere_periodic([5.0, 5.0, 5.0], -1.0, Some(100.0)).is_empty());
        assert!(dir.query_shards_for_sphere([5.0, 5.0, 5.0], f64::NAN, Some(100.0)).1.is_empty());
        assert!(dir.query_shards_for_sphere([f64::INFINITY, 5.0, 5.0], 10.0, Some(100.0)).1.is_empty());

        // Huge finite radius where center +/- r overflows f32 still matches finite brick.
        assert_eq!(dir.query_sphere([5.0, 5.0, 5.0], f32::MAX).len(), 1);
        // Huge finite f64 bbox exceeding f32::MAX still matches finite brick on non-periodic path.
        assert_eq!(
            dir.query_frustum_aabb_periodic([-1.0e50, -1.0e50, -1.0e50, 1.0e50, 1.0e50, 1.0e50], None)
                .len(),
            1
        );
        // Wrapped periodic bbox with huge opposite-sign bounds avoids (q_hi - q_lo) underflow to -Inf.
        assert_eq!(
            dir.query_frustum_aabb_periodic([1.0e308, 0.0, 0.0, -1.0e308, 10.0, 10.0], Some(1.0e308))
                .len(),
            1
        );
        // Corrupt directory containing a NaN brick must not match finite queries.
        let corrupt = BrickDirectory::new(
            [0.0; 3],
            [10.0; 3],
            1,
            vec![SpatialBrick {
                bbox_min: [f32::NAN, 0.0, 0.0],
                ..brick
            }],
        );
        assert!(corrupt.query_sphere([5.0, 5.0, 5.0], f32::MAX).is_empty());
        assert!(corrupt.query_frustum_aabb_periodic([0.0, 0.0, 0.0, 10.0, 10.0, 10.0], Some(100.0)).is_empty());
    }

    #[test]
    fn test_validate_and_decode_reject_overflows_bad_headers_and_trailing_bytes() {
        let valid_brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 10,
            bbox_min: [0.0; 3],
            bbox_max: [10.0; 3],
        };

        // Bad magic & unsupported version
        assert!(matches!(BrickDirectory::from_bytes(b"NOPE"), Err(IoError::InvalidIndex(_))));
        let mut bad_ver = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![valid_brick]);
        bad_ver.version = 99;
        assert!(matches!(bad_ver.validate(), Err(IoError::InvalidIndex(_))));
        let bad_ver_bytes = bad_ver.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&bad_ver_bytes), Err(IoError::InvalidIndex(_))));

        // v1 carrying shard_fingerprints
        let mut v1_fp = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![valid_brick])
            .with_shard_fingerprints(vec![ShardFingerprint {
                size_bytes: 1,
                mtime_ns: 2,
            }]);
        v1_fp.version = CGS_IDX_VERSION_V1;
        assert!(matches!(v1_fp.validate(), Err(IoError::InvalidIndex(_))));

        // cell_offset + cell_count u64 overflow
        let overflow_brick = SpatialBrick {
            cell_offset: u64::MAX - 2,
            cell_count: 10,
            ..valid_brick
        };
        let overflow_dir = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![overflow_brick]);
        assert!(matches!(overflow_dir.validate(), Err(IoError::InvalidIndex(_))));
        let overflow_bytes = overflow_dir.to_bytes().unwrap();
        assert!(matches!(BrickDirectory::from_bytes(&overflow_bytes), Err(IoError::InvalidIndex(_))));

        // Excessive shard_count header
        let mut bad_shards = Vec::new();
        bad_shards.extend_from_slice(CGS_IDX_MAGIC);
        bad_shards.write_u32::<LittleEndian>(CGS_IDX_VERSION).unwrap();
        bad_shards.write_u32::<LittleEndian>((MAX_SHARD_COUNT as u32) + 1).unwrap();
        bad_shards.write_u32::<LittleEndian>(0).unwrap();
        bad_shards.write_u64::<LittleEndian>(0).unwrap();
        for _ in 0..6 {
            bad_shards.write_f32::<LittleEndian>(0.0).unwrap();
        }
        assert!(matches!(BrickDirectory::from_bytes(&bad_shards), Err(IoError::InvalidIndex(_))));

        // Excessive fp_count trailer
        let mut bad_fp = BrickDirectory::new([0.0; 3], [10.0; 3], 1, Vec::new()).to_bytes().unwrap();
        let len = bad_fp.len();
        bad_fp[len - 4..].copy_from_slice(&((MAX_SHARD_COUNT as u32) + 1).to_le_bytes());
        assert!(matches!(BrickDirectory::from_bytes(&bad_fp), Err(IoError::InvalidIndex(_))));

        // Trailing garbage bytes after valid v2 payload
        let mut trailing = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![valid_brick])
            .to_bytes()
            .unwrap();
        trailing.push(0xAB);
        assert!(matches!(BrickDirectory::from_bytes(&trailing), Err(IoError::InvalidIndex(_))));

        // Truncated v2 fingerprint trailer (missing fp_count u32)
        let mut trunc_fp = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![valid_brick])
            .to_bytes()
            .unwrap();
        trunc_fp.truncate(trunc_fp.len() - 2);
        assert!(matches!(BrickDirectory::from_bytes(&trunc_fp), Err(IoError::Io(_))));
    }

    #[test]
    fn test_write_and_read_file_atomic_and_path_safety() {
        let dir = std::env::temp_dir().join(format!(
            "cgs-brick-idx-test-{}-{}",
            std::process::id(),
            IDX_TMP_SEQ.fetch_add(1, Ordering::Relaxed)
        ));
        fs::create_dir_all(&dir).unwrap();

        let brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 16,
            bbox_min: [0.0; 3],
            bbox_max: [10.0; 3],
        };
        let bdir = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![brick]);

        // Rejects directory / empty / parent-only / trailing-separator paths cleanly.
        assert!(matches!(bdir.write_to_file(&dir), Err(IoError::InvalidIndex(_))));
        assert!(matches!(bdir.write_to_file(Path::new("")), Err(IoError::InvalidIndex(_))));
        assert!(matches!(bdir.write_to_file(Path::new("..")), Err(IoError::InvalidIndex(_))));
        let trailing_slash = format!("{}/snap.cgs-idx/", dir.display());
        assert!(matches!(
            bdir.write_to_file(Path::new(&trailing_slash)),
            Err(IoError::InvalidIndex(_))
        ));
        assert!(matches!(BrickDirectory::read_from_file(&dir), Err(IoError::InvalidIndex(_))));

        // Atomic write roundtrip leaves no leftover .tmp files.
        let idx_path = dir.join("snap.cgs-idx");
        bdir.write_to_file(&idx_path).unwrap();
        assert_eq!(BrickDirectory::read_from_file(&idx_path).unwrap(), bdir);
        let leftovers: Vec<_> = fs::read_dir(&dir)
            .unwrap()
            .flatten()
            .filter(|e| e.file_name().to_string_lossy().contains(".tmp."))
            .collect();
        assert!(leftovers.is_empty(), "unexpected tmp files: {leftovers:?}");

        let _ = fs::remove_dir_all(&dir);
    }

    #[test]
    fn test_f64_queries_compensate_f32_rounded_bounds_including_f32_max() {
        // Cell at (100.000001, 0, 0) rounds to 100.0f32 in upper bound;
        // cell at (9.9999996, 0, 0) rounds to 10.0f32 in lower bound.
        assert_eq!(100.000001_f64 as f32, 100.0_f32);
        assert_eq!(9.9999996_f64 as f32, 10.0_f32);
        let brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 10,
            bbox_min: [10.0f32, 0.0, 0.0],
            bbox_max: [100.0f32, 1.0, 1.0],
        };
        let dir = BrickDirectory::new([10.0f32, 0.0, 0.0], [100.0f32, 1.0, 1.0], 1, vec![brick]);

        // Upper boundary: sphere at (101.000001, 0, 0), radius 1.0 (non-periodic and periodic)
        assert_eq!(
            dir.query_shards_for_sphere([101.000001, 0.0, 0.0], 1.0, None).0,
            vec![0]
        );
        assert_eq!(
            dir.query_shards_for_sphere([101.000001, 0.0, 0.0], 1.0, Some(200.0)).0,
            vec![0]
        );
        // Non-periodic and periodic AABB starting at 100.000001
        assert_eq!(
            dir.query_frustum_aabb_periodic([100.000001, 0.0, 0.0, 102.0, 1.0, 1.0], None)
                .len(),
            1
        );
        assert_eq!(
            dir.query_frustum_aabb_periodic([100.000001, 0.0, 0.0, 102.0, 1.0, 1.0], Some(200.0))
                .len(),
            1
        );

        // Lower boundary: sphere at (8.9999996, 0, 0), radius 1.0 and AABB ending at 9.9999996
        assert_eq!(
            dir.query_shards_for_sphere([8.9999996, 0.0, 0.0], 1.0, None).0,
            vec![0]
        );
        assert_eq!(
            dir.query_frustum_aabb_periodic([8.0, 0.0, 0.0, 9.9999996, 1.0, 1.0], None)
                .len(),
            1
        );
        assert_eq!(
            dir.query_frustum_aabb_periodic([8.0, 0.0, 0.0, 9.9999996, 1.0, 1.0], Some(200.0))
                .len(),
            1
        );

        // Outside the 1-ULP rounding margin still rejects
        assert!(
            dir.query_shards_for_sphere([101.001, 0.0, 0.0], 1.0, None)
                .1
                .is_empty()
        );
        assert!(
            dir.query_frustum_aabb_periodic([100.001, 0.0, 0.0, 102.0, 1.0, 1.0], None)
                .is_empty()
        );

        // Widened ±f32::MAX bounds stay finite in f64 and match queries at ±f32::MAX
        assert!(widen_f32_lower(-f32::MAX).is_finite());
        assert!(widen_f32_upper(f32::MAX).is_finite());
        let extreme_brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 1,
            bbox_min: [-f32::MAX, 0.0, 0.0],
            bbox_max: [f32::MAX, 1.0, 1.0],
        };
        let extreme_dir = BrickDirectory::new(
            [-f32::MAX, 0.0, 0.0],
            [f32::MAX, 1.0, 1.0],
            1,
            vec![extreme_brick],
        );
        assert_eq!(
            extreme_dir
                .query_shards_for_sphere([f32::MAX as f64, 0.5, 0.5], 1.0, None)
                .0,
            vec![0]
        );
        assert_eq!(
            extreme_dir
                .query_frustum_aabb_periodic(
                    [f32::MAX as f64, 0.0, 0.0, (f32::MAX as f64) * 2.0, 1.0, 1.0],
                    None,
                )
                .len(),
            1
        );
    }

    #[test]
    fn test_query_shards_for_sphere_huge_radius_and_inverted_bricks() {
        let valid_brick = SpatialBrick {
            key: 0,
            shard_idx: 0,
            cell_offset: 0,
            cell_count: 4,
            bbox_min: [0.0, 0.0, 0.0],
            bbox_max: [10.0, 10.0, 10.0],
        };
        let dir = BrickDirectory::new([0.0; 3], [10.0; 3], 1, vec![valid_brick]);

        // Huge finite radius where radius^2 overflows f64::MAX must NOT match distant valid bricks
        assert!(
            dir.query_shards_for_sphere([1.0e308, 0.0, 0.0], 1.0e200, None)
                .1
                .is_empty()
        );
        assert!(
            dir.query_shards_for_sphere([1.5e308, 1.5e308, 0.0], f64::MAX, None)
                .1
                .is_empty()
        );
        // Valid brick within huge finite radius still matches
        assert_eq!(
            dir.query_shards_for_sphere([1.0e200, 0.0, 0.0], 1.0e200, None)
                .0,
            vec![0]
        );

        // Corrupt bricks (NaN or inverted bbox) must NEVER match even with radius = f64::MAX
        let corrupt_nan = BrickDirectory::new(
            [0.0; 3],
            [10.0; 3],
            1,
            vec![SpatialBrick {
                bbox_min: [f32::NAN, 0.0, 0.0],
                ..valid_brick
            }],
        );
        assert!(
            corrupt_nan
                .query_shards_for_sphere([5.0, 5.0, 5.0], 1.0e200, None)
                .1
                .is_empty()
        );
        assert!(
            corrupt_nan
                .query_shards_for_sphere([5.0, 5.0, 5.0], f64::MAX, Some(100.0))
                .1
                .is_empty()
        );

        let corrupt_inverted = BrickDirectory::new(
            [0.0; 3],
            [10.0; 3],
            1,
            vec![SpatialBrick {
                bbox_min: [20.0, 0.0, 0.0],
                bbox_max: [10.0, 10.0, 10.0],
                ..valid_brick
            }],
        );
        assert!(
            corrupt_inverted
                .query_shards_for_sphere([15.0, 5.0, 5.0], f64::MAX, None)
                .1
                .is_empty()
        );
        assert!(
            corrupt_inverted
                .query_frustum_aabb([0.0, 0.0, 0.0], [30.0, 10.0, 10.0])
                .is_empty()
        );
    }
}
