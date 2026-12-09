//! 63-bit Morton (Z-order) spatial brick directory and `.cgs-idx` binary sidecar format.
//!
//! Enables out-of-core frustum/AABB culling across multi-file terabyte snapshots without
//! loading full particle arrays into RAM. Each `SpatialBrick` describes a contiguous
//! chunk-aligned slice inside a single shard file together with its world-space AABB and
//! 63-bit Morton key.

use super::IoError;
use byteorder::{LittleEndian, ReadBytesExt, WriteBytesExt};
use serde::{Deserialize, Serialize};
use std::fs::File;
use std::io::{BufReader, BufWriter, Cursor, Read, Write};
use std::path::Path;

/// Binary magic header for `.cgs-idx` spatial brick sidecar files.
pub const CGS_IDX_MAGIC: &[u8; 4] = b"CGSI";
/// Legacy binary format version (no shard fingerprint table).
pub const CGS_IDX_VERSION_V1: u32 = 1;
/// Binary format version for `.cgs-idx` sidecars (includes shard size/mtime fingerprints).
pub const CGS_IDX_VERSION: u32 = 2;
/// Maximum quantized integer coordinate per axis for 63-bit Morton encoding (`2^21 - 1`).
pub const MORTON3_MAX_COORD: u32 = (1 << 21) - 1;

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
    let quantize = |p: f32, lo: f32, hi: f32| -> u32 {
        let span = (hi - lo).max(1e-12);
        let t = ((p - lo) / span).clamp(0.0, 1.0);
        (t * (MORTON3_MAX_COORD as f32)).round() as u32
    };
    morton3_encode(
        quantize(pos[0], domain_min[0], domain_max[0]),
        quantize(pos[1], domain_min[1], domain_max[1]),
        quantize(pos[2], domain_min[2], domain_max[2]),
    )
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
        self.bbox_min[0] <= max[0]
            && self.bbox_max[0] >= min[0]
            && self.bbox_min[1] <= max[1]
            && self.bbox_max[1] >= min[1]
            && self.bbox_min[2] <= max[2]
            && self.bbox_max[2] >= min[2]
    }

    /// Geometric center of this brick's bounding box.
    #[inline]
    pub fn center(&self) -> [f32; 3] {
        [
            0.5 * (self.bbox_min[0] + self.bbox_max[0]),
            0.5 * (self.bbox_min[1] + self.bbox_max[1]),
            0.5 * (self.bbox_min[2] + self.bbox_max[2]),
        ]
    }

    /// Squared minimum Euclidean distance from `center` to this brick's AABB,
    /// respecting optional cubic periodic boundary conditions of side `box_size`.
    #[inline]
    pub fn min_dist_sq_periodic(&self, center: [f32; 3], box_size: Option<f32>) -> f32 {
        let periodic = box_size.filter(|l| l.is_finite() && *l > 0.0);
        let mut dist2 = 0.0f32;
        for axis in 0..3 {
            let c = center[axis];
            let lo = self.bbox_min[axis];
            let hi = self.bbox_max[axis];
            let d = if let Some(l) = periodic {
                let b_span = (hi - lo).max(0.0);
                if b_span >= l {
                    0.0
                } else {
                    let c_w = c.rem_euclid(l);
                    let b_lo_w = lo.rem_euclid(l);
                    let b_hi_w = b_lo_w + b_span;
                    let axis_dist = |shift: f32| -> f32 {
                        let s_lo = b_lo_w + shift;
                        let s_hi = b_hi_w + shift;
                        if c_w < s_lo {
                            s_lo - c_w
                        } else if c_w > s_hi {
                            c_w - s_hi
                        } else {
                            0.0
                        }
                    };
                    axis_dist(0.0).min(axis_dist(l)).min(axis_dist(-l))
                }
            } else if c < lo {
                lo - c
            } else if c > hi {
                c - hi
            } else {
                0.0
            };
            dist2 += d * d;
        }
        dist2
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
            cell_sum = cell_sum.saturating_add(b.cell_count as u64);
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
        let qmin = [min[0].min(max[0]), min[1].min(max[1]), min[2].min(max[2])];
        let qmax = [min[0].max(max[0]), min[1].max(max[1]), min[2].max(max[2])];

        // Fast domain reject
        if self.domain_min[0] > qmax[0]
            || self.domain_max[0] < qmin[0]
            || self.domain_min[1] > qmax[1]
            || self.domain_max[1] < qmin[1]
            || self.domain_min[2] > qmax[2]
            || self.domain_max[2] < qmin[2]
        {
            return Vec::new();
        }

        self.bricks
            .iter()
            .filter(|b| b.intersects_aabb(qmin, qmax))
            .collect()
    }

    /// Return all spatial bricks intersecting a sphere `(center, radius)`.
    pub fn query_sphere(&self, center: [f32; 3], radius: f32) -> Vec<&SpatialBrick> {
        let r = radius.max(0.0);
        let r2 = r * r;
        let qmin = [center[0] - r, center[1] - r, center[2] - r];
        let qmax = [center[0] + r, center[1] + r, center[2] + r];

        self.query_frustum_aabb(qmin, qmax)
            .into_iter()
            .filter(|b| b.min_dist_sq_periodic(center, None) <= r2)
            .collect()
    }

    /// Return all spatial bricks intersecting a sphere `(center, radius)`, handling
    /// cubic periodic box wrapping when `box_size` is `Some(L)` with `L > 0`.
    pub fn query_sphere_periodic(
        &self,
        center: [f32; 3],
        radius: f32,
        box_size: Option<f32>,
    ) -> Vec<&SpatialBrick> {
        let periodic = box_size.filter(|l| l.is_finite() && *l > 0.0);
        if periodic.is_none() {
            return self.query_sphere(center, radius);
        }
        let r = radius.max(0.0);
        let r2 = r * r;
        self.bricks
            .iter()
            .filter(|b| b.min_dist_sq_periodic(center, periodic) <= r2)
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
        let periodic64 = box_size_kpc.filter(|l| l.is_finite() && *l > 0.0);
        let wrap_axis = |v: f64| -> f32 {
            match periodic64 {
                Some(l) => v.rem_euclid(l) as f32,
                None => v as f32,
            }
        };
        let c32 = [
            wrap_axis(center_kpc[0]),
            wrap_axis(center_kpc[1]),
            wrap_axis(center_kpc[2]),
        ];
        let r32 = radius_kpc.max(0.0) as f32;
        let box32 = periodic64.map(|l| l as f32);
        let hits: Vec<SpatialBrick> = self
            .query_sphere_periodic(c32, r32, box32)
            .into_iter()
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
            return self.query_frustum_aabb(
                [bbox[0] as f32, bbox[1] as f32, bbox[2] as f32],
                [bbox[3] as f32, bbox[4] as f32, bbox[5] as f32],
            );
        };

        let axis_overlaps = |b_lo: f64, b_hi: f64, q_lo: f64, q_hi: f64| -> bool {
            let span = if q_lo <= q_hi {
                q_hi - q_lo
            } else {
                (q_hi - q_lo).rem_euclid(l)
            };
            if span >= l {
                return true;
            }
            let lo_w = q_lo.rem_euclid(l);
            let hi_w = lo_w + span;
            let b_lo_w = b_lo.rem_euclid(l);
            let b_span = (b_hi - b_lo).max(0.0);
            if b_span >= l {
                return true;
            }
            let b_hi_w = b_lo_w + b_span;
            for shift in [-l, 0.0, l] {
                if b_lo_w <= hi_w + shift && b_hi_w >= lo_w + shift {
                    return true;
                }
            }
            false
        };

        self.bricks
            .iter()
            .filter(|b| {
                (0..3).all(|axis| {
                    axis_overlaps(
                        b.bbox_min[axis] as f64,
                        b.bbox_max[axis] as f64,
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
            4 + self.shard_fingerprints.len() * 16
        } else {
            0
        };
        let mut buf = Vec::with_capacity(48 + self.bricks.len() * 48 + extra);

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

    /// Write `.cgs-idx` sidecar directly to disk.
    pub fn write_to_file(&self, path: &Path) -> Result<(), IoError> {
        let bytes = self.to_bytes()?;
        let file = File::create(path)?;
        let mut writer = BufWriter::new(file);
        writer.write_all(&bytes)?;
        writer.flush()?;
        Ok(())
    }

    /// Read `.cgs-idx` sidecar from disk.
    pub fn read_from_file(path: &Path) -> Result<Self, IoError> {
        let file = File::open(path)?;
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

        const MAX_BRICK_COUNT: usize = 16_000_000;

        let shard_count = reader.read_u32::<LittleEndian>()?;
        let brick_count = reader.read_u32::<LittleEndian>()? as usize;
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
            let fp_count = reader.read_u32::<LittleEndian>()? as usize;
            if fp_count != 0 && fp_count != shard_count as usize {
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
}
