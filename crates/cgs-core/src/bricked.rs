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

use crate::io::brick_index::{morton3_from_pos, BrickDirectory, SpatialBrick};
use crate::raycast::{IndexSupport, RaySpec, SpatialIndex};
use crate::snapshot::{ElementAbundances, GasSnapshot, HiModel, SnapshotMeta};
use serde::{Deserialize, Serialize};
use std::collections::BTreeMap;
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
/// Hard cap on certificate passes (each pass only grows `rho`).
const MAX_PASSES: u32 = 24;
/// Cap on the bricks held for one ray (cached and fresh together), bounding assembled memory.
const MAX_CORRIDOR_BYTES: u64 = 2 << 30;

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
    if (f as f64) >= v { f } else { f32::from_bits(f.to_bits() + 1) }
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
            lo[a] = lo[a].min(c[i]);
            hi[a] = hi[a].max(c[i]);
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
    for (bi, chunk) in order.chunks(brick_cells).enumerate() {
        let (mut bmin, mut bmax, mut ms, mut mh) = ([f32::INFINITY; 3], [f32::NEG_INFINITY; 3], 0.0f32, 0.0f32);
        for &(_, i) in chunk {
            let i = i as usize;
            for (k, (_, c)) in cols.iter().enumerate() {
                let _ = k;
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
                mh = mh.max(f32_ceil(h));
            }
        }
        bricks.push(SpatialBrick {
            key: chunk[0].0,
            shard_idx: 0,
            cell_offset: (bi * brick_cells) as u64,
            cell_count: chunk.len() as u32,
            bbox_min: bmin,
            bbox_max: bmax,
        });
        max_size.push(ms);
        max_h.push(mh);
    }
    out.flush().map_err(|e| e.to_string())?;
    let bd = BrickDirectory::new(lo, hi, 1, bricks);
    bd.validate().map_err(|e| e.to_string())?;
    bd.write_to_file(&dir.join(INDEX_FILE)).map_err(|e| e.to_string())?;
    let meta = BrickedMeta {
        schema: SCHEMA.into(),
        n_cells: n as u64,
        columns: cols.iter().map(|(k, _)| k.clone()).collect(),
        record_bytes: 4 * cols.len(),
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
        let dir = BrickDirectory::from_bytes(idx).map_err(|e| e.to_string())?;
        dir.validate().map_err(|e| e.to_string())?;
        if dir.total_cells != meta.n_cells
            || meta.record_bytes != 4 * meta.columns.len()
            || meta.brick_max_size_kpc.len() != dir.bricks.len()
            || !(meta.brick_max_map_h_kpc.is_empty() || meta.brick_max_map_h_kpc.len() == dir.bricks.len())
            || meta.columns.len() < CORE.len()
            || meta.columns[..CORE.len()] != CORE
        {
            return Err("pack metadata and brick index disagree".into());
        }
        Ok(Self { meta, dir })
    }

    /// Byte span `[a, b)` of brick `i` in `gas.cgsb`.
    pub fn span(&self, i: usize) -> (u64, u64) {
        let b = &self.dir.bricks[i];
        let a = b.cell_offset * self.meta.record_bytes as u64;
        (a, a + b.cell_count as u64 * self.meta.record_bytes as u64)
    }

    /// Bricks whose seed bbox, grown by `rho`, meets the segment `origin + t dir`, `t in [0, len]`.
    /// A superset of the bricks holding a seed within `rho` of the segment.
    pub fn corridor(&self, origin: [f64; 3], dir: [f64; 3], len: f64, rho: f64) -> Vec<usize> {
        (0..self.dir.bricks.len())
            .filter(|&i| {
                let b = &self.dir.bricks[i];
                let (mut t0, mut t1) = (0.0f64, len);
                for a in 0..3 {
                    let (lo, hi) = (b.bbox_min[a] as f64 - rho, b.bbox_max[a] as f64 + rho);
                    if dir[a].abs() < 1e-300 {
                        if origin[a] < lo || origin[a] > hi {
                            return false;
                        }
                    } else {
                        let (u, v) = ((lo - origin[a]) / dir[a], (hi - origin[a]) / dir[a]);
                        t0 = t0.max(u.min(v));
                        t1 = t1.min(u.max(v));
                    }
                }
                t0 <= t1
            })
            .collect()
    }

    /// Build the corridor snapshot from fetched bricks (cells keep file order, bricks ascending).
    pub fn assemble(&self, got: &BTreeMap<usize, Arc<Vec<u8>>>) -> Result<GasSnapshot, String> {
        let nc = self.meta.columns.len();
        let n: usize = got.keys().map(|&i| self.dir.bricks[i].cell_count as usize).sum();
        let mut cols: Vec<Vec<f32>> = (0..nc).map(|_| Vec::with_capacity(n)).collect();
        for (&i, bytes) in got {
            let want = self.dir.bricks[i].cell_count as usize * self.meta.record_bytes;
            if bytes.len() != want {
                return Err(format!("brick {i}: {} bytes, expected {want}", bytes.len()));
            }
            for rec in bytes.chunks_exact(self.meta.record_bytes) {
                for (k, c) in cols.iter_mut().enumerate() {
                    c.push(f32::from_le_bytes(rec[4 * k..4 * k + 4].try_into().unwrap()));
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
        Ok(s)
    }

    /// Fetch the bricks `ray` needs and return the certified corridor snapshot and index.
    pub fn resolve_ray(&self, spec: &RaySpec, hi: HiModel, fetch: &mut Fetch) -> Result<Resolved, String> {
        let nrm = spec.direction.iter().map(|v| v * v).sum::<f64>().sqrt();
        if nrm <= 0.0 || !nrm.is_finite() || spec.length_kpc <= 0.0 || spec.length_kpc.is_nan() {
            return Err("invalid ray".into());
        }
        let dir = spec.direction.map(|v| v / nrm);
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
        let mut got: BTreeMap<usize, Arc<Vec<u8>>> = BTreeMap::new();
        // Start from the largest cell size among the bricks the ray itself crosses.
        let mut rho = self
            .corridor(o, dir, len, 0.0)
            .iter()
            .map(|&i| 2.0 * self.meta.brick_max_size_kpc[i] as f64)
            .fold(0.25, f64::max);
        // f32 ULP at the coordinate scale (IGM boxes reach 1e5 kpc).
        let coord = o.iter().chain(&spec.direction).fold(0.0f64, |m, v| m.max(v.abs())) + len;
        let slack = 1e-3 + 8.0 * (f32::EPSILON as f64) * coord;
        let held = |got: &BTreeMap<usize, Arc<Vec<u8>>>| -> Result<(), String> {
            let b: u64 = got.keys().map(|&i| self.span(i).1 - self.span(i).0).sum();
            if b > MAX_CORRIDOR_BYTES {
                return Err(format!("sightline corridor holds {b} bytes of bricks, above the {MAX_CORRIDOR_BYTES} cap"));
            }
            Ok(())
        };
        for pass in 1..=MAX_PASSES {
            let need: Vec<usize> = self.corridor(o, dir, len, rho).into_iter().filter(|i| !got.contains_key(i)).collect();
            if !need.is_empty() {
                for (i, b) in fetch(&need)? {
                    got.insert(i, b);
                }
                held(&got)?;
            }
            if got.is_empty() {
                // The ray is inside the support but no brick is near it yet: widen, never certify
                // an empty load.
                rho *= 2.0;
                continue;
            }
            let snapshot = self.assemble(&got)?;
            let mut index = SpatialIndex::build(&snapshot);
            index.set_support(&self.meta.support);
            let rc = index.cast_ray_with_hi_model(&snapshot, spec, hi);
            // Per traced segment: r = largest distance from a point of the segment to its owner
            // seed (convex, so the ends suffice). Every seed within r of that piece must be loaded.
            let mut need: Vec<usize> = Vec::new();
            let mut dmax = 0.0f64;
            for s in &rc.samples {
                let c = s.cell_index;
                let seed = [snapshot.x_kpc[c] as f64, snapshot.y_kpc[c] as f64, snapshot.z_kpc[c] as f64];
                let (ta, tb) = (s.s_kpc - 0.5 * s.dl_kpc, s.s_kpc + 0.5 * s.dl_kpc);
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
                need.extend(self.corridor(at(ta), dir, tb - ta, r).into_iter().filter(|i| !got.contains_key(i)));
            }
            need.sort_unstable();
            need.dedup();
            if need.is_empty() {
                return Ok(Resolved {
                    bricks_used: got.len(),
                    bricks_total: self.dir.bricks.len(),
                    bytes: got.keys().map(|&i| self.span(i).1 - self.span(i).0).sum(),
                    snapshot,
                    index,
                    radius_kpc: rho,
                    dmax_kpc: dmax,
                    passes: pass,
                });
            }
            for (i, b) in fetch(&need)? {
                got.insert(i, b);
            }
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
            let r = pack.resolve_ray(&spec, HiModel::Snapshot, &mut fetch).unwrap();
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
}
