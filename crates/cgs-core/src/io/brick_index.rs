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
/// Binary format version for `.cgs-idx` sidecars.
pub const CGS_IDX_VERSION: u32 = 1;
/// Maximum quantized integer coordinate per axis for 63-bit Morton encoding (`2^21 - 1`).
pub const MORTON3_MAX_COORD: u32 = (1 << 21) - 1;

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
        }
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
            .filter(|b| {
                let mut dist2 = 0.0f32;
                for axis in 0..3 {
                    let c = center[axis];
                    if c < b.bbox_min[axis] {
                        let d = b.bbox_min[axis] - c;
                        dist2 += d * d;
                    } else if c > b.bbox_max[axis] {
                        let d = c - b.bbox_max[axis];
                        dist2 += d * d;
                    }
                }
                dist2 <= r2
            })
            .collect()
    }

    /// Serialize this brick directory into the compact little-endian `.cgs-idx` binary format.
    pub fn to_bytes(&self) -> Result<Vec<u8>, IoError> {
        let brick_count = u32::try_from(self.bricks.len()).map_err(|_| {
            IoError::InvalidIndex("brick count exceeds u32::MAX for .cgs-idx format".into())
        })?;
        let mut buf = Vec::with_capacity(48 + self.bricks.len() * 48);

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
        if version != CGS_IDX_VERSION {
            return Err(IoError::InvalidIndex(format!(
                "unsupported .cgs-idx version {version} (expected {CGS_IDX_VERSION})"
            )));
        }

        let shard_count = reader.read_u32::<LittleEndian>()?;
        let brick_count = reader.read_u32::<LittleEndian>()? as usize;
        let total_cells = reader.read_u64::<LittleEndian>()?;

        let mut domain_min = [0.0f32; 3];
        let mut domain_max = [0.0f32; 3];
        for v in &mut domain_min {
            *v = reader.read_f32::<LittleEndian>()?;
        }
        for v in &mut domain_max {
            *v = reader.read_f32::<LittleEndian>()?;
        }

        let mut bricks = Vec::with_capacity(brick_count);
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

        Ok(Self {
            version,
            domain_min,
            domain_max,
            total_cells,
            shard_count,
            bricks,
        })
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
}
