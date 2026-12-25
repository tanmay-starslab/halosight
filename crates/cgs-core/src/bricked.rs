//! Bricked real-cell packs (`cgs-bricked/1`): real gas cells too big for one in-memory CGS1,
//! served by HTTP range reads.
//!
//! A pack is three files in one folder:
//! - `gas.cgsb`: fixed-size little-endian f32 records, one per gas cell, in Morton (Z) order.
//!   The columns are the CGS1 gas columns (`x y z vx vy vz nh temp met hsml mass xhi`, then
//!   whichever of `ne`, `bx by bz`, `sfr`, `dust`, element mass fractions `c n o nef mg si fe`
//!   and `h` (X_H) the source had), listed in `gas.cgsb.json`. No quantisation: a cell read back
//!   is bit-identical to the source cell.
//! - `gas.cgsb-idx`: the CGSI [`BrickDirectory`] (one shard). A brick is a run of consecutive
//!   records; its bbox is the AABB of the cell *seeds*.
//! - `gas.cgsb.json`: [`BrickedMeta`] (columns, snapshot meta, the full snapshot's ray-clipping
//!   support, per-brick largest cell size).
//!
//! # Exactness
//!
//! The ray caster picks, at each ray point, the nearest cell seed (Voronoi). A cell can only own
//! ray points within `rho` of the ray if it is within `rho` of the ray. So: load every brick that
//! can hold a seed within `rho` of the ray, trace, and measure the largest distance from a ray
//! point to the seed that owns it (`dmax`, convex per segment, so endpoints suffice). If
//! `dmax <= rho`, every ray point's true nearest seed is in the loaded set and the trace is
//! identical to the full snapshot's. Otherwise `rho` grows to `dmax` and the loop repeats. The
//! starting `rho` comes from the largest cell size of the bricks the ray crosses. The certificate
//! is applied per traced segment (each with its own `dmax`), so small cells in dense gas keep a
//! narrow corridor while the few huge outskirt cells widen it only where they sit.
//!
//! Particle data that records its smoothing kernel needs no search: a particle contributes only if
//! the ray passes within its support radius, so the corridor is every brick whose bounding box,
//! grown by the largest support radius in the brick, meets the ray.

use crate::io::brick_index::{morton3_from_pos, BrickDirectory, SpatialBrick};
use crate::kernel_ray::RayEstimator;
use crate::raycast::{IndexSupport, RaySpec, SpatialIndex};
use crate::snapshot::{ElementAbundances, GasSnapshot, HiModel, SnapshotMeta};
use serde::{Deserialize, Serialize};
use std::collections::{BTreeMap, BTreeSet, HashSet};
use std::io::Write;
use std::path::Path;
use std::sync::Arc;

pub const SCHEMA: &str = "cgs-bricked/1";
pub const DATA_FILE: &str = "gas.cgsb";
pub const INDEX_FILE: &str = "gas.cgsb-idx";
pub const META_FILE: &str = "gas.cgsb.json";
pub const DEFAULT_BRICK_CELLS: usize = 256;
const CORE: [&str; 12] = [
    "x", "y", "z", "vx", "vy", "vz", "nh", "temp", "met", "hsml", "mass", "xhi",
];
const ELEMENT_COLS: [&str; 7] = ["c", "n", "o", "nef", "mg", "si", "fe"];
/// Hard cap on certificate passes (each pass only grows `rho`).
const MAX_PASSES: u32 = 24;
/// Cap on the bricks held for one ray (cached and fresh together), bounding assembled memory.
const MAX_CORRIDOR_BYTES: u64 = 2 << 30;
/// Minimum squared direction norm accepted for rays and orthonormal map axes (matches `raycast`).
const MIN_DIR_NORM_SQ: f64 = 1e-24;

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrickedMeta {
    pub schema: String,
    pub n_cells: u64,
    pub columns: Vec<String>,
    pub record_bytes: usize,
    pub brick_cells: usize,
    pub snapshot: SnapshotMeta,
    /// Ray-clipping support and halo centre of the FULL snapshot.
    pub support: IndexSupport,
    /// Per brick: max over cells of `max(hsml, r_eq)` [kpc].
    pub brick_max_size_kpc: Vec<f32>,
    /// Per brick: max over cells of the 2D-map kernel support radius `H` [kpc] (the `h` of
    /// `volume::cell_volume_and_h_kpc`, rounded up to f32). Empty in packs written before maps
    /// were supported; such a pack serves rays only.
    #[serde(default)]
    pub brick_max_map_h_kpc: Vec<f32>,
    /// Bulk gas velocity of the FULL snapshot [km/s]: the kinematic maps subtract it, and a
    /// footprint subset would give another value.
    #[serde(default)]
    pub bulk_velocity_kms: Option<[f64; 3]>,
}

/// Smallest f32 that is `>= v`.
fn f32_ceil(v: f64) -> f32 {
    let f = v as f32;
    if !v.is_finite() || (f as f64) >= v {
        f
    } else if f == 0.0 {
        f32::from_bits(1)
    } else if f > 0.0 {
        f32::from_bits(f.to_bits() + 1)
    } else {
        f32::from_bits(f.to_bits() - 1)
    }
}

fn validate_columns(columns: &[String], record_bytes: usize) -> Result<(), String> {
    let expected_rb = columns
        .len()
        .checked_mul(4)
        .ok_or_else(|| "record_bytes overflows usize".to_string())?;
    if record_bytes != expected_rb || columns.len() < CORE.len() || columns[..CORE.len()] != CORE {
        return Err("pack metadata and brick index disagree".into());
    }
    let mut seen = HashSet::with_capacity(columns.len());
    for c in columns {
        if !seen.insert(c.as_str()) {
            return Err(format!("duplicate column {c:?} in pack metadata"));
        }
    }
    let has_el = ELEMENT_COLS.iter().any(|k| seen.contains(k)) || seen.contains("h");
    if has_el && !ELEMENT_COLS.iter().all(|k| seen.contains(k)) {
        return Err("incomplete element abundance columns in pack metadata".into());
    }
    Ok(())
}

/// Insert fetched bricks into `got`, requiring exact set match with sorted, unique `requested`
/// brick indices, valid spans, and exact byte lengths.
pub(crate) fn insert_fetched(
    pack: &BrickedPack,
    fetched: Fetched,
    requested: &[usize],
    got: &mut BTreeMap<usize, Arc<Vec<u8>>>,
) -> Result<(), String> {
    let n_bricks = pack.dir.bricks.len();
    let mut received = BTreeSet::new();
    for (i, b) in fetched {
        if i >= n_bricks {
            return Err(format!("fetched brick index {i} out of range ({n_bricks} bricks)"));
        }
        if requested.binary_search(&i).is_err() {
            return Err(format!("fetched unexpected brick index {i}"));
        }
        if !received.insert(i) {
            return Err(format!("fetcher returned duplicate brick index {i}"));
        }
        let (a, z) = pack
            .checked_span(i)
            .ok_or_else(|| format!("brick {i} span is invalid or overflows u64"))?;
        let want = z - a;
        if b.len() as u64 != want {
            return Err(format!("brick {i}: {} bytes, expected {want}", b.len()));
        }
        got.insert(i, b);
    }
    if received.len() != requested.len() {
        return Err(format!(
            "fetcher returned {} of {} requested bricks",
            received.len(),
            requested.len()
        ));
    }
    Ok(())
}

fn columns_of(s: &GasSnapshot) -> Vec<(String, &[f32])> {
    let n = s.x_kpc.len();
    let mut v: Vec<(String, &[f32])> = vec![
        ("x".into(), &s.x_kpc),
        ("y".into(), &s.y_kpc),
        ("z".into(), &s.z_kpc),
        ("vx".into(), &s.vx_kms),
        ("vy".into(), &s.vy_kms),
        ("vz".into(), &s.vz_kms),
        ("nh".into(), &s.nh_cm3),
        ("temp".into(), &s.temp_k),
        ("met".into(), &s.metallicity_zsun),
        ("hsml".into(), &s.hsml_kpc),
        ("mass".into(), &s.mass_msun),
        ("xhi".into(), &s.x_hi),
    ];
    let opt: [(&str, &Vec<f32>); 6] = [
        ("ne", &s.ne_cm3),
        ("bx", &s.bx_ug),
        ("by", &s.by_ug),
        ("bz", &s.bz_ug),
        ("sfr", &s.sfr_msun_yr),
        ("dust", &s.dust_msun),
    ];
    for (k, c) in opt {
        if c.len() == n {
            v.push((k.into(), c));
        }
    }
    if let Some(e) = &s.element_abundances {
        if e.is_valid_for(n) {
            let el: [(&str, &Vec<f32>); 7] = [
                ("c", &e.c_frac),
                ("n", &e.n_frac),
                ("o", &e.o_frac),
                ("nef", &e.ne_frac),
                ("mg", &e.mg_frac),
                ("si", &e.si_frac),
                ("fe", &e.fe_frac),
            ];
            for (k, c) in el {
                v.push((k.into(), c));
            }
            if e.h_frac.len() == n {
                v.push(("h".into(), &e.h_frac));
            }
        }
    }
    v
}

/// Write a bricked pack for `snap` (gas cells only; stars and black holes are not needed by the
/// ray caster) into `dir`. Returns the metadata written.
pub fn write_pack(snap: &GasSnapshot, dir: &Path, brick_cells: usize) -> Result<BrickedMeta, String> {
    let n = snap.x_kpc.len();
    if n == 0 || n > u32::MAX as usize || brick_cells == 0 {
        return Err("empty snapshot, more than 2^32 cells, or zero brick size".into());
    }
    let cols = columns_of(snap);
    for (k, c) in &cols {
        if c.len() != n {
            return Err(format!("column {k} has {} values for {n} cells", c.len()));
        }
    }
    let mut lo = [f32::INFINITY; 3];
    let mut hi = [f32::NEG_INFINITY; 3];
    for i in 0..n {
        for (a, c) in [&snap.x_kpc, &snap.y_kpc, &snap.z_kpc].iter().enumerate() {
            let v = c[i];
            if !v.is_finite() {
                return Err(format!("non-finite coordinate on axis {a} at cell {i}: {v}"));
            }
            lo[a] = lo[a].min(v);
            hi[a] = hi[a].max(v);
        }
    }
    let mut order: Vec<(u64, u32)> = (0..n)
        .map(|i| {
            let p = [snap.x_kpc[i], snap.y_kpc[i], snap.z_kpc[i]];
            (morton3_from_pos(p, lo, hi), i as u32)
        })
        .collect();
    order.sort_unstable();

    let support = SpatialIndex::build(snap).support();
    let size = |i: usize| -> f32 {
        let vol = crate::clipmap::cell_gas_volume_kpc3(snap.mass_msun[i], snap.nh_cm3[i], snap.cell_x_h(i));
        snap.hsml_kpc[i].max((0.5 * crate::clipmap::gas_kernel_kpc(vol)) as f32)
    };

    std::fs::create_dir_all(dir).map_err(|e| e.to_string())?;
    let mut out = std::io::BufWriter::with_capacity(
        1 << 22,
        std::fs::File::create(dir.join(DATA_FILE)).map_err(|e| e.to_string())?,
    );
    let mut bricks = Vec::new();
    let mut max_size = Vec::new();
    let mut max_h = Vec::new();
    let mut cell_offset = 0u64;
    for chunk in order.chunks(brick_cells) {
        let (mut bmin, mut bmax, mut ms, mut mh) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3], 0.0f32, 0.0f32);
        for &(_, i) in chunk {
            let i = i as usize;
            for (_, c) in &cols {
                out.write_all(&c[i].to_le_bytes()).map_err(|e| e.to_string())?;
            }
            for a in 0..3 {
                let p = cols[a].1[i];
                bmin[a] = bmin[a].min(p);
                bmax[a] = bmax[a].max(p);
            }
            let s = size(i);
            if s.is_finite() {
                ms = ms.max(s);
            }
            let (_, h) = crate::volume::cell_volume_and_h_kpc_pub(snap.mass_msun[i], snap.nh_cm3[i], snap.hsml_kpc[i]);
            if h.is_finite() {
                let hc = f32_ceil(h);
                if hc.is_finite() {
                    mh = mh.max(hc);
                }
            }
        }
        let cell_count =
            u32::try_from(chunk.len()).map_err(|_| "brick cell count overflows u32".to_string())?;
        bricks.push(SpatialBrick {
            key: chunk[0].0,
            shard_idx: 0,
            cell_offset,
            cell_count,
            bbox_min: bmin,
            bbox_max: bmax,
        });
        cell_offset = cell_offset
            .checked_add(cell_count as u64)
            .ok_or_else(|| "brick cell offset overflows u64".to_string())?;
        max_size.push(ms);
        max_h.push(mh);
    }
    out.flush().map_err(|e| e.to_string())?;
    let bd = BrickDirectory::new(lo, hi, 1, bricks);
    bd.validate().map_err(|e| e.to_string())?;
    bd.write_to_file(&dir.join(INDEX_FILE)).map_err(|e| e.to_string())?;
    let record_bytes = cols
        .len()
        .checked_mul(4)
        .ok_or_else(|| "record_bytes overflows usize".to_string())?;
    let meta = BrickedMeta {
        schema: SCHEMA.into(),
        n_cells: n as u64,
        columns: cols.iter().map(|(k, _)| k.clone()).collect(),
        record_bytes,
        brick_cells,
        snapshot: snap.meta.clone(),
        support,
        brick_max_size_kpc: max_size,
        brick_max_map_h_kpc: max_h,
        bulk_velocity_kms: Some(snap.bulk_velocity_kms()),
    };
    std::fs::write(dir.join(META_FILE), serde_json::to_vec(&meta).map_err(|e| e.to_string())?)
        .map_err(|e| e.to_string())?;
    Ok(meta)
}

/// What one ray needed.
pub struct Resolved {
    pub snapshot: GasSnapshot,
    pub index: SpatialIndex,
    pub bricks_used: usize,
    pub bricks_total: usize,
    pub bytes: u64,
    /// Certified corridor radius [kpc] and the largest ray-point-to-owner distance found.
    pub radius_kpc: f64,
    pub dmax_kpc: f64,
    pub passes: u32,
}

/// Fetches whole bricks by index; returns `(brick, record bytes)` for each requested brick.
pub type Fetched = Vec<(usize, Arc<Vec<u8>>)>;
pub type Fetch<'a> = dyn FnMut(&[usize]) -> Result<Fetched, String> + 'a;

pub struct BrickedPack {
    pub meta: BrickedMeta,
    pub dir: BrickDirectory,
}

impl BrickedPack {
    pub fn parse(meta_json: &[u8], idx: &[u8]) -> Result<Self, String> {
        let meta: BrickedMeta = serde_json::from_slice(meta_json).map_err(|e| format!("{META_FILE}: {e}"))?;
        if meta.schema != SCHEMA {
            return Err(format!("unsupported pack schema {:?}", meta.schema));
        }
        if meta.brick_cells == 0 {
            return Err("pack brick_cells must be positive".into());
        }
        validate_columns(&meta.columns, meta.record_bytes)?;
        let dir = BrickDirectory::from_bytes(idx).map_err(|e| e.to_string())?;
        dir.validate().map_err(|e| e.to_string())?;
        if dir.shard_count != 1 {
            return Err(format!("expected single-shard brick index (shard_count=1), got {}", dir.shard_count));
        }
        if dir.total_cells != meta.n_cells
            || meta.brick_max_size_kpc.len() != dir.bricks.len()
            || !(meta.brick_max_map_h_kpc.is_empty() || meta.brick_max_map_h_kpc.len() == dir.bricks.len())
        {
            return Err("pack metadata and brick index disagree".into());
        }
        if !meta.brick_max_size_kpc.iter().all(|v| v.is_finite() && *v >= 0.0) {
            return Err("pack brick_max_size_kpc contains negative or non-finite values".into());
        }
        if !meta.brick_max_map_h_kpc.iter().all(|v| v.is_finite() && *v >= 0.0) {
            return Err("pack brick_max_map_h_kpc contains negative or non-finite values".into());
        }
        let s = &meta.support;
        if !s.support_min.iter().all(|v| v.is_finite())
            || !s.support_max.iter().all(|v| v.is_finite())
            || !s.support_center.iter().all(|v| v.is_finite())
            || !s.center_kpc.iter().all(|v| v.is_finite())
            || (0..3).any(|a| s.support_min[a] > s.support_max[a])
            || !s.support_radius.is_finite()
            || s.support_radius < 0.0
            || !s.max_hsml_kpc.is_finite()
            || s.max_hsml_kpc < 0.0
            || !s.max_kernel_kpc.is_finite()
            || s.max_kernel_kpc < 0.0
        {
            return Err("pack support metadata is negative, inverted, or non-finite".into());
        }
        if meta.bulk_velocity_kms.is_some_and(|v| !v.iter().all(|x| x.is_finite())) {
            return Err("pack bulk_velocity_kms contains non-finite values".into());
        }
        let rb_u64 = meta.record_bytes as u64;
        meta.n_cells
            .checked_mul(rb_u64)
            .ok_or_else(|| "total pack byte size overflows u64".to_string())?;
        let mut ranges = Vec::with_capacity(dir.bricks.len());
        for (idx_b, b) in dir.bricks.iter().enumerate() {
            if b.shard_idx != 0 {
                return Err(format!("brick {idx_b} shard_idx {} is invalid for single-shard pack", b.shard_idx));
            }
            let end = b
                .cell_offset
                .checked_add(b.cell_count as u64)
                .ok_or_else(|| format!("brick {idx_b} cell range overflows u64"))?;
            if end > meta.n_cells {
                return Err(format!("brick {idx_b} range [{}, {end}) exceeds n_cells {}", b.cell_offset, meta.n_cells));
            }
            end.checked_mul(rb_u64)
                .ok_or_else(|| format!("brick {idx_b} byte span overflows u64"))?;
            usize::try_from(b.cell_count)
                .ok()
                .and_then(|c| c.checked_mul(meta.record_bytes))
                .ok_or_else(|| format!("brick {idx_b} byte size overflows usize"))?;
            ranges.push((b.cell_offset, end));
        }
        ranges.sort_unstable();
        let mut prev_end = 0u64;
        for (start, end) in ranges {
            if start < prev_end {
                return Err(format!("overlapping brick cell range starting at {start} (previous end {prev_end})"));
            }
            prev_end = end;
        }
        Ok(Self { meta, dir })
    }

    /// Checked byte span `[a, b)` of brick `i` in `gas.cgsb`, or `None` if `i` is out of bounds
    /// or the offset/size arithmetic overflows `u64`.
    pub fn checked_span(&self, i: usize) -> Option<(u64, u64)> {
        let b = self.dir.bricks.get(i)?;
        let rb = self.meta.record_bytes as u64;
        let a = b.cell_offset.checked_mul(rb)?;
        let len = (b.cell_count as u64).checked_mul(rb)?;
        let end = a.checked_add(len)?;
        Some((a, end))
    }

    /// Byte span `[a, b)` of brick `i` in `gas.cgsb`. Returns `(0, 0)` if `i` is out of bounds
    /// or arithmetic overflows (prefer [`Self::checked_span`] for untrusted indices).
    pub fn span(&self, i: usize) -> (u64, u64) {
        self.checked_span(i).unwrap_or((0, 0))
    }

    /// Bricks whose seed bbox, grown by `rho`, meets the segment `origin + t dir`, `t in [0, len]`.
    /// A superset of the bricks holding a seed within `rho` of the segment.
    pub fn corridor(&self, origin: [f64; 3], dir: [f64; 3], len: f64, rho: f64) -> Vec<usize> {
        if !rho.is_finite() || rho < 0.0 {
            return Vec::new();
        }
        self.corridor_by(origin, dir, len, |_| rho)
    }

    /// [`Self::corridor`] with its own radius for every brick.
    fn corridor_by(&self, origin: [f64; 3], dir: [f64; 3], len: f64, rho_of: impl Fn(usize) -> f64) -> Vec<usize> {
        if !origin.iter().all(|v| v.is_finite())
            || !dir.iter().all(|v| v.is_finite())
            || !len.is_finite()
            || len < 0.0
            || dir.iter().all(|v| v.abs() < 1e-300)
        {
            return Vec::new();
        }
        (0..self.dir.bricks.len())
            .filter(|&i| {
                let b = &self.dir.bricks[i];
                let rho = rho_of(i);
                let (mut t0, mut t1) = (0.0f64, len);
                for a in 0..3 {
                    if !b.bbox_min[a].is_finite()
                        || !b.bbox_max[a].is_finite()
                        || b.bbox_min[a] > b.bbox_max[a]
                    {
                        return false;
                    }
                    let (lo, hi) = (b.bbox_min[a] as f64 - rho, b.bbox_max[a] as f64 + rho);
                    if dir[a].abs() < 1e-300 {
                        if origin[a] < lo || origin[a] > hi {
                            return false;
                        }
                    } else {
                        let (u, v) = ((lo - origin[a]) / dir[a], (hi - origin[a]) / dir[a]);
                        if u.is_nan() || v.is_nan() {
                            return false;
                        }
                        t0 = t0.max(u.min(v));
                        t1 = t1.min(u.max(v));
                        if t0 > t1 {
                            return false;
                        }
                    }
                }
                t0 <= t1
            })
            .collect()
    }

    /// Build the corridor snapshot from fetched bricks (cells keep file order, bricks ascending).
    pub fn assemble(&self, got: &BTreeMap<usize, Arc<Vec<u8>>>) -> Result<GasSnapshot, String> {
        let nc = self.meta.columns.len();
        validate_columns(&self.meta.columns, self.meta.record_bytes)?;
        let mut n = 0usize;
        for (&i, bytes) in got {
            let brick = self
                .dir
                .bricks
                .get(i)
                .ok_or_else(|| format!("brick index {i} out of range ({} bricks)", self.dir.bricks.len()))?;
            let count = usize::try_from(brick.cell_count)
                .map_err(|_| format!("brick {i} cell_count overflows usize"))?;
            let want = count
                .checked_mul(self.meta.record_bytes)
                .ok_or_else(|| format!("brick {i} byte size overflows usize"))?;
            if bytes.len() != want {
                return Err(format!("brick {i}: {} bytes, expected {want}", bytes.len()));
            }
            n = n
                .checked_add(count)
                .ok_or_else(|| "assembled cell count overflows usize".to_string())?;
        }
        let mut cols: Vec<Vec<f32>> = (0..nc).map(|_| Vec::with_capacity(n)).collect();
        for bytes in got.values() {
            for rec in bytes.chunks_exact(self.meta.record_bytes) {
                for (c, &chunk) in cols.iter_mut().zip(rec.as_chunks::<4>().0) {
                    c.push(f32::from_le_bytes(chunk));
                }
            }
        }
        let mut take = |name: &str| -> Vec<f32> {
            match self.meta.columns.iter().position(|c| c == name) {
                Some(k) => std::mem::take(&mut cols[k]),
                None => Vec::new(),
            }
        };
        let mut meta = self.meta.snapshot.clone();
        meta.num_cells = n;
        let mut s = GasSnapshot {
            meta,
            x_kpc: take("x"),
            y_kpc: take("y"),
            z_kpc: take("z"),
            vx_kms: take("vx"),
            vy_kms: take("vy"),
            vz_kms: take("vz"),
            nh_cm3: take("nh"),
            temp_k: take("temp"),
            metallicity_zsun: take("met"),
            hsml_kpc: take("hsml"),
            mass_msun: take("mass"),
            x_hi: take("xhi"),
            bx_ug: take("bx"),
            by_ug: take("by"),
            bz_ug: take("bz"),
            ne_cm3: take("ne"),
            sfr_msun_yr: take("sfr"),
            dust_msun: take("dust"),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };
        if self.meta.columns.iter().any(|c| c == "c") {
            s.element_abundances = Some(ElementAbundances {
                c_frac: take("c"),
                n_frac: take("n"),
                o_frac: take("o"),
                ne_frac: take("nef"),
                mg_frac: take("mg"),
                si_frac: take("si"),
                fe_frac: take("fe"),
                h_frac: take("h"),
            });
        }
        // Packs keep the cells as stored. The rule looks at one cell at a time, so a subset of the
        // bricks gets the state the whole object has.
        s.apply_eeos_cold_phase();
        Ok(s)
    }

    /// Fetch the bricks `ray` needs and return the certified corridor snapshot and index.
    pub fn resolve_ray(
        &self,
        spec: &RaySpec,
        hi: HiModel,
        estimator: RayEstimator,
        fetch: &mut Fetch,
    ) -> Result<Resolved, String> {
        let d = spec.direction;
        let dir_norm_sq = d[0] * d[0] + d[1] * d[1] + d[2] * d[2];
        if !spec.origin_kpc.iter().all(|v| v.is_finite())
            || !d.iter().all(|v| v.is_finite())
            || !dir_norm_sq.is_finite()
            || dir_norm_sq <= MIN_DIR_NORM_SQ
            || !spec.length_kpc.is_finite()
            || spec.length_kpc <= 0.0
            || spec.step_kpc.is_some_and(|ds| !ds.is_finite() || ds <= 0.0)
            || spec.redshift.is_some_and(|z| !z.is_finite() || z < 0.0)
        {
            return Err("invalid ray".into());
        }
        if self.meta.brick_max_size_kpc.len() != self.dir.bricks.len()
            || !self.meta.brick_max_size_kpc.iter().all(|v| v.is_finite() && *v >= 0.0)
        {
            return Err("pack metadata brick_max_size_kpc is missing or invalid".into());
        }
        let nrm = dir_norm_sq.sqrt();
        let dir = d.map(|v| v / nrm);
        // Only the part of the ray inside the full data support is traced; clip exactly as the
        // full-bundle trace does, and fetch only for that part.
        let mut index0 = SpatialIndex::build(&self.assemble(&BTreeMap::new())?);
        index0.set_support(&self.meta.support);
        let Some((t0, t1)) = index0.clip_to_support(spec.origin_kpc, dir, spec.length_kpc) else {
            let snapshot = self.assemble(&BTreeMap::new())?;
            return Ok(Resolved {
                snapshot,
                index: index0,
                bricks_used: 0,
                bricks_total: self.dir.bricks.len(),
                bytes: 0,
                radius_kpc: 0.0,
                dmax_kpc: 0.0,
                passes: 0,
            });
        };
        let o: [f64; 3] = std::array::from_fn(|a| spec.origin_kpc[a] + dir[a] * t0);
        let len = t1 - t0;
        if !o.iter().all(|v| v.is_finite()) || !len.is_finite() || len <= 0.0 {
            return Err("invalid ray".into());
        }
        let mut got: BTreeMap<usize, Arc<Vec<u8>>> = BTreeMap::new();
        let empty = self.assemble(&got)?;
        let est = index0.resolve_estimator(&empty, estimator, spec.step_kpc.is_some());
        if let Some(gas) = est.gas_kernel.as_ref().filter(|_| est.uses_tree()) {
            let to_h = gas.radius_per_hsml() * (1.0 + 1e-6);
            let reach = |i: usize| self.meta.brick_max_size_kpc[i] as f64 * to_h;
            let need = self.corridor_by(spec.origin_kpc, dir, spec.length_kpc, reach);
            let bytes = need.iter().try_fold(0u64, |sum, &i| {
                let (a, z) = self.checked_span(i).ok_or_else(|| format!("brick {i} span is invalid"))?;
                sum.checked_add(z - a).ok_or_else(|| "corridor byte total overflows u64".to_string())
            })?;
            if bytes > MAX_CORRIDOR_BYTES {
                return Err(format!("sightline corridor holds {bytes} bytes of bricks, above the {MAX_CORRIDOR_BYTES} cap"));
            }
            if !need.is_empty() {
                insert_fetched(self, fetch(&need)?, &need, &mut got)?;
            }
            let snapshot = self.assemble(&got)?;
            let mut index = SpatialIndex::build(&snapshot);
            index.set_support(&self.meta.support);
            let radius_kpc = need.iter().map(|&i| reach(i)).fold(0.0, f64::max);
            return Ok(Resolved {
                bricks_used: got.len(),
                bricks_total: self.dir.bricks.len(),
                bytes,
                snapshot,
                index,
                radius_kpc,
                dmax_kpc: radius_kpc,
                passes: 1,
            });
        }
        // Start from the largest cell size among the bricks the ray itself crosses.
        let mut rho = self
            .corridor(o, dir, len, 0.0)
            .iter()
            .map(|&i| 2.0 * self.meta.brick_max_size_kpc[i] as f64)
            .fold(0.25, f64::max);
        // f32 ULP at the coordinate scale (IGM boxes reach 1e5 kpc).
        let coord = o.iter().chain(&spec.direction).fold(0.0f64, |m, v| m.max(v.abs())) + len;
        let slack = 1e-3 + 8.0 * (f32::EPSILON as f64) * coord;
        if !rho.is_finite() || !slack.is_finite() {
            return Err("invalid ray".into());
        }
        let total_bytes = |got: &BTreeMap<usize, Arc<Vec<u8>>>| -> Result<u64, String> {
            got.keys().try_fold(0u64, |acc, &i| {
                let (a, z) = self
                    .checked_span(i)
                    .ok_or_else(|| format!("brick {i} span is invalid or overflows u64"))?;
                acc.checked_add(z - a)
                    .ok_or_else(|| "corridor byte total overflows u64".to_string())
            })
        };
        let held = |got: &BTreeMap<usize, Arc<Vec<u8>>>| -> Result<u64, String> {
            let b = total_bytes(got)?;
            if b > MAX_CORRIDOR_BYTES {
                return Err(format!("sightline corridor holds {b} bytes of bricks, above the {MAX_CORRIDOR_BYTES} cap"));
            }
            Ok(b)
        };
        for pass in 1..=MAX_PASSES {
            let need: Vec<usize> = self.corridor(o, dir, len, rho).into_iter().filter(|i| !got.contains_key(i)).collect();
            if !need.is_empty() {
                insert_fetched(self, fetch(&need)?, &need, &mut got)?;
                held(&got)?;
            }
            if got.is_empty() {
                // The ray is inside the support but no brick is near it yet: widen, never certify
                // an empty load.
                rho *= 2.0;
                if !rho.is_finite() {
                    return Err("corridor radius overflowed while searching for bricks".into());
                }
                continue;
            }
            let snapshot = self.assemble(&got)?;
            let mut index = SpatialIndex::build(&snapshot);
            index.set_support(&self.meta.support);
            let rc = index.cast_ray_with_estimator(&snapshot, spec, hi, estimator);
            // Per traced segment: r = largest distance from a point of the segment to its owner
            // seed (convex, so the ends suffice). Every seed within r of that piece must be loaded.
            let mut need: Vec<usize> = Vec::new();
            let mut dmax = 0.0f64;
            for s in &rc.samples {
                let c = s.cell_index;
                if c >= snapshot.x_kpc.len() {
                    return Err(format!("ray sample cell index {c} out of range ({})", snapshot.x_kpc.len()));
                }
                let seed = [snapshot.x_kpc[c] as f64, snapshot.y_kpc[c] as f64, snapshot.z_kpc[c] as f64];
                let (ta, tb) = (s.s_kpc - 0.5 * s.dl_kpc, s.s_kpc + 0.5 * s.dl_kpc);
                if !ta.is_finite() || !tb.is_finite() || tb < ta {
                    return Err("non-finite or inverted ray segment during corridor verification".into());
                }
                let at = |t: f64| -> [f64; 3] { std::array::from_fn(|a| spec.origin_kpc[a] + dir[a] * t) };
                let r = [ta, tb]
                    .iter()
                    .map(|&t| {
                        let p = at(t);
                        (0..3).map(|a| (p[a] - seed[a]).powi(2)).sum::<f64>().sqrt()
                    })
                    .fold(0.0, f64::max);
                dmax = dmax.max(r);
                let r = r * (1.0 + 1e-5) + slack;
                if !r.is_finite() {
                    return Err("non-finite corridor radius during verification".into());
                }
                need.extend(self.corridor(at(ta), dir, tb - ta, r).into_iter().filter(|i| !got.contains_key(i)));
            }
            need.sort_unstable();
            need.dedup();
            if need.is_empty() {
                let bytes = total_bytes(&got)?;
                return Ok(Resolved {
                    bricks_used: got.len(),
                    bricks_total: self.dir.bricks.len(),
                    bytes,
                    snapshot,
                    index,
                    radius_kpc: rho,
                    dmax_kpc: dmax,
                    passes: pass,
                });
            }
            insert_fetched(self, fetch(&need)?, &need, &mut got)?;
            held(&got)?;
        }
        Err(format!("corridor radius did not converge in {MAX_PASSES} passes (rho {rho:.3} kpc)"))
    }
}

#[cfg(test)]
pub(crate) mod tests {
    use super::*;

    /// Deterministic cloud of `n` cells with element fractions, ne, and varied sizes.
    pub(crate) fn cloud(n: usize) -> GasSnapshot {
        let mut s = 12345u64;
        let mut r = move || {
            s = s.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            ((s >> 33) as f64 / (1u64 << 31) as f64) as f32
        };
        let mut g = GasSnapshot {
            meta: SnapshotMeta {
                name: "cloud".into(),
                format: crate::snapshot::SimFormat::ArepoTng,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 100.0,
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: Some(50.0),
                center_kpc: [0.0; 3],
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
            x_kpc: vec![],
            y_kpc: vec![],
            z_kpc: vec![],
            vx_kms: vec![],
            vy_kms: vec![],
            vz_kms: vec![],
            nh_cm3: vec![],
            temp_k: vec![],
            metallicity_zsun: vec![],
            hsml_kpc: vec![],
            mass_msun: vec![],
            x_hi: vec![],
            bx_ug: vec![],
            by_ug: vec![],
            bz_ug: vec![],
            ne_cm3: vec![],
            sfr_msun_yr: vec![],
            dust_msun: vec![],
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: Some(ElementAbundances::default()),
        };
        for _ in 0..n {
            // density falls with radius so cell sizes vary like a halo
            let p = [r() * 100.0 - 50.0, r() * 100.0 - 50.0, r() * 100.0 - 50.0];
            let rad = (p[0] * p[0] + p[1] * p[1] + p[2] * p[2]).sqrt();
            let h = 0.5 + rad * 0.05;
            g.x_kpc.push(p[0]);
            g.y_kpc.push(p[1]);
            g.z_kpc.push(p[2]);
            g.vx_kms.push(r() * 100.0);
            g.vy_kms.push(r() * 100.0);
            g.vz_kms.push(r() * 100.0);
            g.nh_cm3.push(1e-2 / (1.0 + rad * rad / 100.0));
            g.temp_k.push(1e4 + r() * 1e6);
            g.metallicity_zsun.push(r());
            g.hsml_kpc.push(h);
            g.mass_msun.push(1e5 * h * h * h);
            g.x_hi.push(r() * 1e-3);
            g.ne_cm3.push(1e-3 * r());
            let e = g.element_abundances.as_mut().unwrap();
            e.c_frac.push(2e-3 * r());
            e.n_frac.push(1e-3 * r());
            e.o_frac.push(5e-3 * r());
            e.ne_frac.push(1e-3 * r());
            e.mg_frac.push(6e-4 * r());
            e.si_frac.push(7e-4 * r());
            e.fe_frac.push(1e-3 * r());
            e.h_frac.push(0.7 + 0.05 * r());
        }
        g
    }

    #[test]
    fn bricked_trace_equals_full_trace() {
        let full = cloud(40_000);
        let dir = std::env::temp_dir().join(format!("cgsb_test_{}", std::process::id()));
        write_pack(&full, &dir, 512).unwrap();
        let pack = BrickedPack::parse(
            &std::fs::read(dir.join(META_FILE)).unwrap(),
            &std::fs::read(dir.join(INDEX_FILE)).unwrap(),
        )
        .unwrap();
        let data = std::fs::read(dir.join(DATA_FILE)).unwrap();
        let full_index = SpatialIndex::build(&full);
        for (o, d, length) in [
            ([-80.0, 3.0, 2.0], [1.0, 0.0, 0.0], 160.0),
            ([-60.0, -40.0, 30.0], [0.7, 0.5, -0.3], 160.0),
            ([10.0, 70.0, -5.0], [0.0, -1.0, 0.1], 160.0),
            // short off-centre ray in the outskirts (the UI allows 20 kpc)
            ([40.0, 38.0, -20.0], [0.0, 0.6, 0.8], 20.0),
            // starts outside the support and ends inside it
            ([-120.0, 10.0, 10.0], [1.0, 0.0, 0.0], 100.0),
        ] {
            let spec = RaySpec {
                origin_kpc: o,
                direction: d,
                length_kpc: length,
                step_kpc: None,
                num_samples: Some(256),
                redshift: Some(0.0),
                hubble_flow: false,
            };
            let want = full_index.cast_ray_with_hi_model(&full, &spec, HiModel::Snapshot);
            let mut fetch = |ids: &[usize]| -> Result<Fetched, String> {
                Ok(ids
                    .iter()
                    .map(|&i| {
                        let (a, b) = pack.span(i);
                        (i, Arc::new(data[a as usize..b as usize].to_vec()))
                    })
                    .collect())
            };
            let r = pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut fetch).unwrap();
            let got = r.index.cast_ray_with_hi_model(&r.snapshot, &spec, HiModel::Snapshot);
            assert_eq!(want.samples.len(), got.samples.len(), "segment count");
            assert!(want.samples.len() > 10);
            for (w, g) in want.samples.iter().zip(&got.samples) {
                assert_eq!(w.s_kpc, g.s_kpc);
                assert_eq!(w.dl_kpc, g.dl_kpc);
                assert_eq!(w.ion_densities, g.ion_densities);
                assert_eq!(
                    [full.x_kpc[w.cell_index], full.y_kpc[w.cell_index], full.z_kpc[w.cell_index]],
                    [r.snapshot.x_kpc[g.cell_index], r.snapshot.y_kpc[g.cell_index], r.snapshot.z_kpc[g.cell_index]]
                );
            }
            assert_eq!(want.column_densities_cm2, got.column_densities_cm2);
            assert!(r.bricks_used < r.bricks_total, "corridor should be a strict subset");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    /// Particle data: the corridor holds every particle whose kernel the ray crosses, so columns
    /// equal those of the full snapshot, with stored and with volume-derived support radii. The same
    /// for grid cells and the boxes the ray crosses.
    #[test]
    fn kernel_corridor_equals_the_full_snapshot() {
        use crate::kernel_ray::{GasKernel, KernelRadius, SmoothingKernel};
        for (kernel, radius, n_ngb, id) in [
            (SmoothingKernel::CubicSpline, KernelRadius::Stored, None, "kernel_integral"),
            (SmoothingKernel::CubicSpline, KernelRadius::FromVolume, Some(64.0), "kernel_integral"),
            (SmoothingKernel::Cube, KernelRadius::CellSide, None, "grid_cell_intersection"),
        ] {
            let mut full = cloud(8000);
            // One large element beside the ray: its seed is far, its extent is not.
            (full.x_kpc[0], full.y_kpc[0], full.z_kpc[0], full.hsml_kpc[0]) = (0.0, 50.0, 0.0, 110.0);
            full.meta.gas_kernel = Some(GasKernel {
                code: "test".into(),
                kernel,
                radius,
                neighbour_number: n_ngb,
                sampling_factor: 1.0,
                lattice: None,
                source: "test".into(),
            });
            let dir = std::env::temp_dir().join(format!("cgsb_kernel_{}_{radius:?}", std::process::id()));
            write_pack(&full, &dir, 64).unwrap();
            let read = |f: &str| std::fs::read(dir.join(f)).unwrap();
            let pack = BrickedPack::parse(&read(META_FILE), &read(INDEX_FILE)).unwrap();
            let data = read(DATA_FILE);
            let _ = std::fs::remove_dir_all(&dir);
            let index = SpatialIndex::build(&full);
            for (o, d) in [([-80.0, 3.0, 2.0], [1.0, 0.0, 0.0]), ([-60.0, -40.0, 30.0], [0.7, 0.5, -0.3])] {
                let spec = RaySpec {
                    origin_kpc: o,
                    direction: d,
                    length_kpc: 160.0,
                    step_kpc: None,
                    num_samples: None,
                    redshift: Some(0.0),
                    hubble_flow: false,
                };
                let mut fetch = |ids: &[usize]| -> Result<Fetched, String> {
                    let span = |i: usize| pack.span(i);
                    Ok(ids.iter().map(|&i| (i, Arc::new(data[span(i).0 as usize..span(i).1 as usize].to_vec()))).collect())
                };
                let want = index.cast_ray(&full, &spec);
                let r = pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut fetch).unwrap();
                let got = r.index.cast_ray(&r.snapshot, &spec);
                assert_eq!(got.estimator.id, id);
                assert_eq!(want.samples.len(), got.samples.len());
                assert!((want.total_nh_cm2 / got.total_nh_cm2 - 1.0).abs() < 1e-12);
                assert!(r.bricks_used < r.bricks_total);
                // The nearest-cell option of the same pack still certifies its own corridor.
                let cells = pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::NearestCell, &mut fetch).unwrap();
                let near = |i: &SpatialIndex, s: &GasSnapshot| {
                    i.cast_ray_with_estimator(s, &spec, HiModel::Snapshot, RayEstimator::NearestCell).total_nh_cm2
                };
                assert_eq!(near(&cells.index, &cells.snapshot), near(&index, &full));
            }
        }
    }

    fn small_pack(n: usize, brick_cells: usize, tag: &str) -> (BrickedPack, Vec<u8>, Vec<u8>, Vec<u8>) {
        let full = cloud(n);
        let dir = std::env::temp_dir().join(format!("cgsb_unit_{}_{tag}", std::process::id()));
        let _ = std::fs::remove_dir_all(&dir);
        write_pack(&full, &dir, brick_cells).unwrap();
        let meta_bytes = std::fs::read(dir.join(META_FILE)).unwrap();
        let idx_bytes = std::fs::read(dir.join(INDEX_FILE)).unwrap();
        let data_bytes = std::fs::read(dir.join(DATA_FILE)).unwrap();
        let _ = std::fs::remove_dir_all(&dir);
        let pack = BrickedPack::parse(&meta_bytes, &idx_bytes).unwrap();
        (pack, meta_bytes, idx_bytes, data_bytes)
    }

    fn basic_ray() -> RaySpec {
        RaySpec {
            origin_kpc: [-80.0, 0.0, 0.0],
            direction: [1.0, 0.0, 0.0],
            length_kpc: 160.0,
            step_kpc: None,
            num_samples: Some(32),
            redshift: Some(0.0),
            hubble_flow: false,
        }
    }

    #[test]
    fn f32_ceil_handles_boundaries_and_non_finite() {
        assert!(f32_ceil(f64::NAN).is_nan());
        assert_eq!(f32_ceil(f64::INFINITY), f32::INFINITY);
        assert_eq!(f32_ceil(f64::NEG_INFINITY), f32::NEG_INFINITY);
        assert_eq!(f32_ceil(0.0), 0.0);
        assert_eq!(f32_ceil(1e-50), f32::from_bits(1));
        assert!(f32_ceil(-1e-50) >= -0.0);
        assert!((f32_ceil(-1.49999999) as f64) >= -1.49999999);
        assert_eq!(f32_ceil((f32::MAX as f64) * 1.001), f32::INFINITY);
        assert_eq!(f32_ceil(-1e40), -f32::MAX);
    }

    #[test]
    fn write_pack_rejects_empty_zero_brick_and_non_finite_coords() {
        let dir = std::env::temp_dir().join(format!("cgsb_wp_err_{}", std::process::id()));
        let g = cloud(16);
        assert!(write_pack(&g, &dir, 0).is_err());
        let mut empty = g.clone();
        empty.x_kpc.clear();
        assert!(write_pack(&empty, &dir, 4).is_err());
        for bad in [f32::NAN, f32::INFINITY, f32::NEG_INFINITY] {
            let mut corrupted = g.clone();
            corrupted.y_kpc[3] = bad;
            assert!(write_pack(&corrupted, &dir, 4).is_err(), "expected error for y={bad}");
        }
        let _ = std::fs::remove_dir_all(&dir);
    }

    #[test]
    fn parse_rejects_corrupt_headers_index_and_metadata() {
        let (pack, meta_bytes, idx_bytes, _) = small_pack(32, 8, "parse");
        let base_meta: BrickedMeta = serde_json::from_slice(&meta_bytes).unwrap();
        let meta_of = |m: &BrickedMeta| serde_json::to_vec(m).unwrap();

        // Corrupt JSON & wrong schema
        assert!(BrickedPack::parse(b"{not json", &idx_bytes).is_err());
        let mut m = base_meta.clone();
        m.schema = "cgs-bricked/999".into();
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        // Truncated, bad magic, bad version, trailing garbage in .cgsb-idx
        assert!(BrickedPack::parse(&meta_bytes, &[]).is_err());
        assert!(BrickedPack::parse(&meta_bytes, &idx_bytes[..3]).is_err());
        assert!(BrickedPack::parse(&meta_bytes, &idx_bytes[..idx_bytes.len() - 1]).is_err());
        let mut bad_magic = idx_bytes.clone();
        bad_magic[0] = b'X';
        assert!(BrickedPack::parse(&meta_bytes, &bad_magic).is_err());
        let mut bad_ver = idx_bytes.clone();
        bad_ver[4..8].copy_from_slice(&99u32.to_le_bytes());
        assert!(BrickedPack::parse(&meta_bytes, &bad_ver).is_err());
        let mut trailing = idx_bytes.clone();
        trailing.push(0);
        assert!(BrickedPack::parse(&meta_bytes, &trailing).is_err());

        // Zero brick_cells, mismatched record_bytes, missing core, duplicate, incomplete elements
        let mut m = base_meta.clone();
        m.brick_cells = 0;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.record_bytes += 4;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.columns.pop(); // drop optional "h"; element columns c..fe remain valid
        m.record_bytes = m.columns.len() * 4;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_ok());

        let mut m = base_meta.clone();
        m.columns.retain(|c| !ELEMENT_COLS.contains(&c.as_str())); // keep "h" without c..fe
        m.record_bytes = m.columns.len() * 4;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.columns.retain(|c| c != "fe");
        m.record_bytes = m.columns.len() * 4;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.columns.push("ne".into());
        m.record_bytes = m.columns.len() * 4;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.columns.truncate(CORE.len() - 1);
        m.record_bytes = m.columns.len() * 4;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        // Legacy empty brick_max_map_h_kpc is allowed; wrong len or negative is rejected
        let mut m = base_meta.clone();
        m.brick_max_map_h_kpc.clear();
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_ok());

        let mut m = base_meta.clone();
        m.brick_max_map_h_kpc.pop();
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.brick_max_map_h_kpc[0] = -0.5;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.brick_max_size_kpc.pop();
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.brick_max_size_kpc[0] = -1.0;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        // Invalid/inverted support bounds
        let mut m = base_meta.clone();
        m.support.support_min[0] = m.support.support_max[0] + 1.0;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        let mut m = base_meta.clone();
        m.support.support_radius = -1.0;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        // Mismatched n_cells
        let mut m = base_meta.clone();
        m.n_cells += 1;
        assert!(BrickedPack::parse(&meta_of(&m), &idx_bytes).is_err());

        // Multi-shard index is rejected
        let mut multi = pack.dir.clone();
        multi.shard_count = 2;
        assert!(BrickedPack::parse(&meta_bytes, &multi.to_bytes().unwrap()).is_err());

        // Brick byte-span overflow (passes BrickDirectory::validate()!)
        let mut overflow = pack.dir.clone();
        overflow.bricks[0].cell_offset = u64::MAX - 100;
        overflow.validate().unwrap();
        assert!(BrickedPack::parse(&meta_bytes, &overflow.to_bytes().unwrap()).is_err());

        // Overlapping brick ranges (passes BrickDirectory::validate()!)
        let mut overlap = pack.dir.clone();
        let off0 = overlap.bricks[0].cell_offset;
        overlap.bricks[1].cell_offset = off0;
        overlap.validate().unwrap();
        assert!(BrickedPack::parse(&meta_bytes, &overlap.to_bytes().unwrap()).is_err());

        // Brick range exceeding n_cells (passes BrickDirectory::validate()!)
        let mut oob_range = pack.dir.clone();
        oob_range.bricks[0].cell_offset = base_meta.n_cells;
        oob_range.validate().unwrap();
        assert!(BrickedPack::parse(&meta_bytes, &oob_range.to_bytes().unwrap()).is_err());
    }

    #[test]
    fn span_and_checked_span_guard_oob_and_overflow() {
        let (mut pack, _, _, _) = small_pack(16, 8, "span");
        assert!(pack.checked_span(0).is_some());
        assert_eq!(pack.checked_span(pack.dir.bricks.len()), None);
        assert_eq!(pack.span(pack.dir.bricks.len()), (0, 0));
        pack.dir.bricks[0].cell_offset = u64::MAX;
        assert_eq!(pack.checked_span(0), None);
        assert_eq!(pack.span(0), (0, 0));
    }

    #[test]
    fn corridor_rejects_non_finite_negative_zero_dir_and_corrupt_bbox() {
        let (mut pack, _, _, _) = small_pack(64, 16, "corridor");
        let o = [-80.0, 0.0, 0.0];
        let d = [1.0, 0.0, 0.0];
        assert!(!pack.corridor(o, d, 160.0, 10.0).is_empty());
        for bad_o in [
            [f64::NAN, 0.0, 0.0],
            [f64::INFINITY, 0.0, 0.0],
            [0.0, f64::NEG_INFINITY, 0.0],
        ] {
            assert!(pack.corridor(bad_o, d, 160.0, 10.0).is_empty());
        }
        for bad_d in [
            [0.0, 0.0, 0.0],
            [1e-310, 0.0, 0.0],
            [f64::NAN, 0.0, 0.0],
            [f64::INFINITY, 0.0, 0.0],
        ] {
            assert!(pack.corridor(o, bad_d, 160.0, 10.0).is_empty());
        }
        for bad in [-1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            assert!(pack.corridor(o, d, bad, 10.0).is_empty());
            assert!(pack.corridor(o, d, 160.0, bad).is_empty());
        }
        // len == 0.0 point query at brick center hits that brick
        let b0 = pack.dir.bricks[0].center();
        let p0 = [b0[0] as f64, b0[1] as f64, b0[2] as f64];
        assert!(pack.corridor(p0, d, 0.0, 0.1).contains(&0));
        // Corrupted in-memory bbox is skipped without panic
        pack.dir.bricks[0].bbox_min[0] = f32::NAN;
        assert!(!pack.corridor(p0, d, 0.0, 10.0).contains(&0));
        pack.dir.bricks[1].bbox_min[0] = pack.dir.bricks[1].bbox_max[0] + 5.0;
        assert!(!pack.corridor(o, d, 160.0, 100.0).contains(&1));
    }

    #[test]
    fn assemble_guards_oob_index_size_mismatch_and_overflow() {
        let (mut pack, _, _, _) = small_pack(16, 8, "assemble");
        let mut got = BTreeMap::new();
        got.insert(999, Arc::new(Vec::new()));
        assert!(pack.assemble(&got).is_err());

        let mut got = BTreeMap::new();
        let (a, b) = pack.span(0);
        got.insert(0, Arc::new(vec![0u8; (b - a - 1) as usize]));
        assert!(pack.assemble(&got).is_err());
        got.insert(0, Arc::new(vec![0u8; (b - a + 4) as usize]));
        assert!(pack.assemble(&got).is_err());

        // Huge cell_count must fail byte-length check before trying to allocate
        pack.dir.bricks[0].cell_count = u32::MAX;
        got.insert(0, Arc::new(vec![0u8; 4]));
        assert!(pack.assemble(&got).is_err());

        // Corrupted record_bytes is rejected
        pack.meta.record_bytes += 1;
        assert!(pack.assemble(&BTreeMap::new()).is_err());
    }

    #[test]
    fn resolve_ray_rejects_invalid_rays_and_untrusted_fetchers() {
        let (pack, _, _, data) = small_pack(64, 16, "resolve");
        let mut ok_fetch = |ids: &[usize]| -> Result<Fetched, String> {
            Ok(ids
                .iter()
                .map(|&i| {
                    let (a, b) = pack.span(i);
                    (i, Arc::new(data[a as usize..b as usize].to_vec()))
                })
                .collect())
        };
        let mut bad_specs = Vec::new();
        for o in [[f64::NAN, 0.0, 0.0], [f64::INFINITY, 0.0, 0.0]] {
            let mut s = basic_ray();
            s.origin_kpc = o;
            bad_specs.push(s);
        }
        for d in [
            [0.0, 0.0, 0.0],
            [1e-13, 0.0, 0.0],
            [f64::NAN, 1.0, 0.0],
            [f64::INFINITY, 0.0, 0.0],
            [1e200, 0.0, 0.0],
        ] {
            let mut s = basic_ray();
            s.direction = d;
            bad_specs.push(s);
        }
        for len in [0.0, -5.0, f64::NAN, f64::INFINITY] {
            let mut s = basic_ray();
            s.length_kpc = len;
            bad_specs.push(s);
        }
        let mut s = basic_ray();
        s.step_kpc = Some(-1.0);
        bad_specs.push(s);
        let mut s = basic_ray();
        s.redshift = Some(-0.1);
        bad_specs.push(s);
        for spec in &bad_specs {
            assert!(
                pack.resolve_ray(spec, HiModel::Snapshot, RayEstimator::Auto, &mut ok_fetch).is_err(),
                "expected invalid ray error for {spec:?}"
            );
        }

        // Ray missing support returns empty resolved result with zero fetches
        let mut miss = basic_ray();
        miss.origin_kpc = [500.0, 500.0, 500.0];
        let mut called = false;
        let mut track = |_: &[usize]| -> Result<Fetched, String> {
            called = true;
            Ok(Vec::new())
        };
        let empty = pack.resolve_ray(&miss, HiModel::Snapshot, RayEstimator::Auto, &mut track).unwrap();
        assert_eq!((empty.bricks_used, empty.bytes, called), (0, 0, false));

        // Untrusted fetchers: out-of-bounds, unexpected, duplicate, missing, short buffer
        let spec = basic_ray();
        let mut f_oob = |_: &[usize]| -> Result<Fetched, String> { Ok(vec![(999, Arc::new(Vec::new()))]) };
        assert!(pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut f_oob).is_err());

        let mut f_missing = |_: &[usize]| -> Result<Fetched, String> { Ok(Vec::new()) };
        assert!(pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut f_missing).is_err());

        let mut f_dup = |ids: &[usize]| -> Result<Fetched, String> {
            let i = ids[0];
            let (a, b) = pack.span(i);
            let buf = Arc::new(data[a as usize..b as usize].to_vec());
            Ok(vec![(i, buf.clone()), (i, buf)])
        };
        assert!(pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut f_dup).is_err());

        let mut f_unexpected = |ids: &[usize]| -> Result<Fetched, String> {
            let extra = (0..pack.dir.bricks.len()).find(|j| !ids.contains(j));
            match extra {
                Some(j) => {
                    let (a, b) = pack.span(j);
                    Ok(vec![(j, Arc::new(data[a as usize..b as usize].to_vec()))])
                }
                None => Ok(Vec::new()),
            }
        };
        assert!(pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut f_unexpected).is_err());

        let mut f_short = |ids: &[usize]| -> Result<Fetched, String> {
            Ok(ids.iter().map(|&i| (i, Arc::new(vec![0u8; 3]))).collect())
        };
        assert!(pack.resolve_ray(&spec, HiModel::Snapshot, RayEstimator::Auto, &mut f_short).is_err());
    }
}
