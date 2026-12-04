//! Native-resolution gas packs for hybrid zoom (`cgs-native-pack/1`).
//!
//! A pack is three files written by `scripts/pack_hybrid_zoom.py`:
//! `gas.cgsn` (56-byte records in Morton order, no header), `gas.cgs-idx` (the CGSI v1
//! [`BrickDirectory`], brick bbox = AABB of the kernel supports) and `pack.json` ([`PackMeta`]).
//! A client reads only the byte ranges of the bricks a region touches ([`region_ranges`]),
//! decodes them ([`decode_records`]) and deposits them on an `n^3` cube with the exact
//! kernel integral of [`crate::sph_deposit::deposit_cube`] ([`build_brick`]). The output uses the
//! hosted `log10-u8` encoding, so it composites over the hosted L0-L4 cubes unchanged.

use crate::io::brick_index::BrickDirectory;
use crate::sph_deposit::{deposit_cube, kernel_3d, CubeParticle, SphKernel};
use serde::{Deserialize, Serialize};
use std::io::{Read, Seek, SeekFrom};
use std::sync::atomic::{AtomicBool, Ordering};
use std::time::Instant;

/// Bytes per packed cell record.
pub const RECORD_BYTES: usize = 56;
/// Number of u16 field slots per record.
pub const N_SLOTS: usize = 18;
const KPC_CM: f64 = 3.085_677_581_491_367_3e21;
const QMAX: f64 = 65535.0;
/// Footprint (kernel diameter in voxels) above which a cell goes on a coarser grid, as tngsight.
const K_MAX: f64 = 16.0;
/// Voxel-integral work per deposition chunk; cancellation and the deadline are checked between
/// chunks, so this bounds the cancel latency.
const CHUNK_COST: f64 = 4.0e5;

/// One field of the pack (`pack.json` `fields[]`).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackField {
    pub name: String,
    pub slot: usize,
    /// `extensive` (number density, deposited as `n V`), `intensive` (mass-weighted) or `velocity`.
    pub kind: String,
    pub lo: f64,
    pub hi: f64,
    /// Hosted display range (log10), used for the u8 encoding of built bricks.
    #[serde(default)]
    pub vmin: Option<f64>,
    #[serde(default)]
    pub vmax: Option<f64>,
}

/// The parts of `pack.json` the builder needs; everything else passes through untouched.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PackMeta {
    pub schema: String,
    pub fields: Vec<PackField>,
    pub n_cells: u64,
    #[serde(default)]
    pub brick_r10_kpc: Vec<f32>,
}

impl PackMeta {
    pub fn field(&self, name: &str) -> Option<&PackField> {
        self.fields.iter().find(|f| f.name == name)
    }
}

/// One decoded cell: disk-frame position and support `h` in kpc, mass in Msun, raw u16 slots.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct NativeCell {
    pub pos: [f32; 3],
    pub h: f32,
    pub m: f32,
    pub q: [u16; N_SLOTS],
}

impl NativeCell {
    /// Decoded log10 value of a log-encoded slot (`None` for q = 0, i.e. value <= 0).
    pub fn log_value(&self, f: &PackField) -> Option<f64> {
        let q = self.q[f.slot];
        (q > 0).then(|| f.lo + (q as f64 - 1.0) * (f.hi - f.lo) / (QMAX - 1.0))
    }
    /// Cell volume in cm^3 (`V = 4 pi / 3 (h / 2)^3`).
    pub fn volume_cm3(&self) -> f64 {
        let r = 0.5 * self.h as f64 * KPC_CM;
        4.0 / 3.0 * std::f64::consts::PI * r * r * r
    }
    /// Does the kernel support (AABB `pos +- h`) overlap the box `[lo, hi]`?
    pub fn touches(&self, lo: [f64; 3], hi: [f64; 3]) -> bool {
        (0..3).all(|k| {
            let p = self.pos[k] as f64;
            let h = self.h as f64;
            p + h >= lo[k] && p - h <= hi[k]
        })
    }
}

/// Decode a run of packed records (`bytes.len()` must be a multiple of 56).
pub fn decode_records(bytes: &[u8]) -> Result<Vec<NativeCell>, String> {
    if !bytes.len().is_multiple_of(RECORD_BYTES) {
        return Err(format!(
            "{} bytes is not a whole number of 56-byte records",
            bytes.len()
        ));
    }
    let f32_at = |r: &[u8], i: usize| f32::from_le_bytes([r[i], r[i + 1], r[i + 2], r[i + 3]]);
    Ok(bytes
        .as_chunks::<RECORD_BYTES>()
        .0
        .iter()
        .map(|r| {
            let r: &[u8] = r;
            NativeCell {
                pos: [f32_at(r, 0), f32_at(r, 4), f32_at(r, 8)],
                h: f32_at(r, 12),
                m: f32_at(r, 16),
                q: std::array::from_fn(|k| u16::from_le_bytes([r[20 + 2 * k], r[21 + 2 * k]])),
            }
        })
        .collect())
}

/// Merged byte ranges `[start, end)` of `gas.cgsn` covering every brick whose bbox overlaps
/// `[lo, hi]`. Ranges closer than `gap_bytes` are merged (fewer HTTP Range requests).
pub fn region_ranges(
    dir: &BrickDirectory,
    lo: [f32; 3],
    hi: [f32; 3],
    gap_bytes: u64,
) -> Vec<(u64, u64)> {
    let mut spans: Vec<(u64, u64)> = dir
        .query_frustum_aabb(lo, hi)
        .into_iter()
        .map(|b| {
            let a = b.cell_offset * RECORD_BYTES as u64;
            (a, a + b.cell_count as u64 * RECORD_BYTES as u64)
        })
        .collect();
    spans.sort_unstable();
    let mut out: Vec<(u64, u64)> = Vec::with_capacity(spans.len());
    for (a, b) in spans {
        match out.last_mut() {
            Some(last) if a <= last.1 + gap_bytes => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out
}

/// Read byte ranges from any seekable source (a local `gas.cgsn`).
pub fn read_ranges<R: Read + Seek>(src: &mut R, ranges: &[(u64, u64)]) -> std::io::Result<Vec<u8>> {
    let total: u64 = ranges.iter().map(|(a, b)| b - a).sum();
    let mut out = Vec::with_capacity(total as usize);
    for &(a, b) in ranges {
        src.seek(SeekFrom::Start(a))?;
        let start = out.len();
        out.resize(start + (b - a) as usize, 0);
        src.read_exact(&mut out[start..])?;
    }
    Ok(out)
}

/// Cells of the decoded ranges whose support touches the cube `center +- half`.
pub fn cells_in_region(cells: &[NativeCell], center: [f64; 3], half: f64) -> Vec<NativeCell> {
    let lo = center.map(|c| c - half);
    let hi = center.map(|c| c + half);
    cells
        .iter()
        .filter(|c| c.touches(lo, hi))
        .copied()
        .collect()
}

/// A brick request: field (and optional weight field) on an `n^3` cube `center +- half` (kpc).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BrickRequest {
    pub field: String,
    #[serde(default)]
    pub weight: Option<String>,
    pub center_kpc: [f64; 3],
    pub half_kpc: f64,
    pub n: usize,
    /// `exact` (kernel integral per voxel, #1492; default) or `fast` (kernel sampled at voxel
    /// centres and renormalised per cell; same totals, far cheaper, for the first frame).
    #[serde(default)]
    pub deposition: Option<String>,
}

#[derive(Debug, Clone, PartialEq)]
pub enum BuildError {
    BadRequest(String),
    Cancelled,
    Budget,
}

impl std::fmt::Display for BuildError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        match self {
            Self::BadRequest(m) => write!(f, "bad request: {m}"),
            Self::Cancelled => write!(f, "cancelled"),
            Self::Budget => write!(f, "time budget exceeded"),
        }
    }
}

/// A built brick: `rg` is `n^3 x 2` bytes, x-fastest, R = field, G = weight (0 when absent),
/// both `log10-u8` over the hosted vmin/vmax. `field`/`weight` keep the f64 values (per cm^3
/// for extensive fields, the mass-weighted mean for intensive ones; 0 = empty).
#[derive(Debug, Clone)]
pub struct Brick {
    pub n: usize,
    pub rg: Vec<u8>,
    pub field: Vec<f64>,
    pub weight: Option<Vec<f64>>,
    pub cells: usize,
}

/// Hosted `log10-u8` encoding: 0 empty (v <= 0 or not finite), else
/// `1 + rint((log10 v - vmin) / (vmax - vmin) * 254)` clipped to `[1, 255]`.
pub fn encode_u8(v: f64, vmin: f64, vmax: f64) -> u8 {
    if !(v > 0.0 && v.is_finite()) {
        return 0;
    }
    let s = (v.log10() - vmin) / (vmax - vmin) * 254.0;
    (1.0 + s.round_ties_even()).clamp(1.0, 255.0) as u8
}

/// Conservative minmod prolongation of per-voxel totals `(m^3) -> ((2m)^3)`, a port of
/// `tngsight.deposit.prolong2`: child `sigma in {+-1}^3` gets `(u + sigma . s / 4) / 8`.
pub fn prolong2(u: &[f64], m: usize) -> Vec<f64> {
    let idx = |i: usize, j: usize, k: usize| i + m * (j + m * k);
    let mm = |a: f64, b: f64| {
        if a * b > 0.0 {
            a.abs().min(b.abs()).copysign(a)
        } else {
            0.0
        }
    };
    let slope = |i: usize, j: usize, k: usize, ax: usize| -> f64 {
        let c = [i, j, k];
        if c[ax] == 0 || c[ax] + 1 == m {
            return 0.0;
        }
        let mut lo = c;
        let mut hi = c;
        lo[ax] -= 1;
        hi[ax] += 1;
        let u0 = u[idx(c[0], c[1], c[2])];
        mm(
            u0 - u[idx(lo[0], lo[1], lo[2])],
            u[idx(hi[0], hi[1], hi[2])] - u0,
        )
    };
    let m2 = 2 * m;
    let mut out = vec![0.0; m2 * m2 * m2];
    for k in 0..m {
        for j in 0..m {
            for i in 0..m {
                let u0 = u[idx(i, j, k)];
                let s = [slope(i, j, k, 0), slope(i, j, k, 1), slope(i, j, k, 2)];
                for (c, sz) in [-1.0f64, 1.0].iter().enumerate() {
                    for (b, sy) in [-1.0f64, 1.0].iter().enumerate() {
                        for (a, sx) in [-1.0f64, 1.0].iter().enumerate() {
                            let v = (u0 + (sx * s[0] + sy * s[1] + sz * s[2]) / 4.0) / 8.0;
                            out[(2 * i + a) + m2 * ((2 * j + b) + m2 * (2 * k + c))] = v;
                        }
                    }
                }
            }
        }
    }
    out
}

/// Deposit `(num, den)` carried by the cells onto `n^3` (voxel `dx` kpc, origin `lo` kpc),
/// putting cells with a footprint `2h/dx > K_MAX` on coarser grids and prolonging them back,
/// as the hosted pipeline does. Checks `cancel` and `deadline` between chunks.
#[allow(clippy::too_many_arguments)]
pub fn deposit_levels(
    cells: &[NativeCell],
    carry: &dyn Fn(&NativeCell) -> (f64, f64),
    lo: [f64; 3],
    dx: f64,
    n: usize,
    with_den: bool,
    fast: bool,
    cancel: &AtomicBool,
    deadline: Option<Instant>,
) -> Result<(Vec<f64>, Vec<f64>), BuildError> {
    let max_m = (n.trailing_zeros() as usize).saturating_sub(2); // keep the coarsest grid >= 4^3
    let mut per_level: Vec<Vec<(CubeParticle, f64)>> = vec![Vec::new(); max_m + 1];
    for c in cells {
        let (num, den) = carry(c);
        if num == 0.0 && den == 0.0 {
            continue;
        }
        let hv = c.h as f64 / dx;
        let k0 = 2.0 * hv;
        let m = if k0 <= K_MAX {
            0
        } else {
            ((k0 / K_MAX).log2().ceil() as usize).min(max_m)
        };
        let s = (1u64 << m) as f64;
        let g = std::array::from_fn(|k| (c.pos[k] as f64 - lo[k]) / dx / s);
        let nm = (n >> m) as f64;
        let cost = (2.0 * hv / s + 1.0).powi(3).min(nm * nm * nm);
        per_level[m].push((
            CubeParticle {
                g,
                h: hv / s,
                num,
                den,
            },
            cost,
        ));
    }
    let check = || -> Result<(), BuildError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(BuildError::Cancelled);
        }
        if deadline.is_some_and(|d| Instant::now() > d) {
            return Err(BuildError::Budget);
        }
        Ok(())
    };
    let mut num = vec![0.0; n * n * n];
    let mut den = if with_den {
        vec![0.0; n * n * n]
    } else {
        Vec::new()
    };
    for (m, parts) in per_level.iter().enumerate().rev() {
        if parts.is_empty() {
            continue;
        }
        let nm = n >> m;
        let mut lnum = vec![0.0; nm * nm * nm];
        let mut lden = if with_den {
            vec![0.0; nm * nm * nm]
        } else {
            Vec::new()
        };
        let mut start = 0;
        while start < parts.len() {
            check()?;
            let mut end = start;
            let mut acc = 0.0;
            while end < parts.len() && (end == start || acc + parts[end].1 <= CHUNK_COST) {
                acc += parts[end].1;
                end += 1;
            }
            let chunk: Vec<CubeParticle> = parts[start..end].iter().map(|p| p.0).collect();
            let (a, b) = if fast {
                deposit_cube_fast(&chunk, nm, with_den)
            } else {
                deposit_cube(SphKernel::CubicSpline, &chunk, nm, with_den)
            };
            lnum.iter_mut().zip(&a).for_each(|(x, y)| *x += y);
            lden.iter_mut().zip(&b).for_each(|(x, y)| *x += y);
            start = end;
        }
        check()?;
        let mut size = nm;
        while size < n {
            lnum = prolong2(&lnum, size);
            if with_den {
                lden = prolong2(&lden, size);
            }
            size *= 2;
        }
        num.iter_mut().zip(&lnum).for_each(|(x, y)| *x += y);
        den.iter_mut().zip(&lden).for_each(|(x, y)| *x += y);
    }
    Ok((num, den))
}

/// Centre-sampled cubic-spline deposit with per-cell renormalisation (the hosted "fast" rule):
/// each cell's weights are normalised over its whole (unclipped) footprint, so the in-grid part of
/// its total lands on the grid; a cell whose footprint holds no voxel centre goes to its voxel.
pub fn deposit_cube_fast(parts: &[CubeParticle], n: usize, with_den: bool) -> (Vec<f64>, Vec<f64>) {
    let mut num = vec![0.0; n * n * n];
    let mut den = if with_den {
        vec![0.0; n * n * n]
    } else {
        Vec::new()
    };
    let last = n as i64 - 1;
    let inside = |i: i64| (0..=last).contains(&i);
    let mut w = Vec::new();
    for p in parts {
        let h = p.h.max(1e-9);
        let lo: [i64; 3] = std::array::from_fn(|k| (p.g[k] - h - 0.5).ceil() as i64);
        let hi: [i64; 3] = std::array::from_fn(|k| (p.g[k] + h - 0.5).floor() as i64);
        w.clear();
        let mut sum = 0.0;
        for iz in lo[2]..=hi[2] {
            for iy in lo[1]..=hi[1] {
                for ix in lo[0]..=hi[0] {
                    let d = [ix, iy, iz].map(|i| i as f64 + 0.5);
                    let r2: f64 = (0..3).map(|k| (d[k] - p.g[k]).powi(2)).sum();
                    let k = kernel_3d(SphKernel::CubicSpline, r2.sqrt() / h);
                    if k > 0.0 {
                        sum += k;
                        if inside(ix) && inside(iy) && inside(iz) {
                            w.push((ix as usize + n * (iy as usize + n * iz as usize), k));
                        }
                    }
                }
            }
        }
        if sum <= 0.0 {
            let i = p.g.map(|g| g.floor() as i64);
            if i.iter().all(|v| inside(*v)) {
                w.push((i[0] as usize + n * (i[1] as usize + n * i[2] as usize), 1.0));
                sum = 1.0;
            }
        }
        for &(v, k) in &w {
            num[v] += p.num * k / sum;
            if with_den {
                den[v] += p.den * k / sum;
            }
        }
    }
    (num, den)
}

/// Per-voxel values of one log-encoded field: number density (cm^-3) for extensive fields,
/// mass-weighted mean for intensive ones. 0 = empty.
#[allow(clippy::too_many_arguments)]
fn field_values(
    cells: &[NativeCell],
    f: &PackField,
    lo: [f64; 3],
    dx: f64,
    n: usize,
    cancel: &AtomicBool,
    fast: bool,
    deadline: Option<Instant>,
) -> Result<Vec<f64>, BuildError> {
    let intensive = f.kind == "intensive";
    let carry = |c: &NativeCell| -> (f64, f64) {
        match c.log_value(f) {
            None => (0.0, if intensive { c.m as f64 } else { 0.0 }),
            Some(lv) if intensive => (c.m as f64 * 10f64.powf(lv), c.m as f64),
            Some(lv) => (10f64.powf(lv) * c.volume_cm3(), 0.0),
        }
    };
    let (num, den) = deposit_levels(cells, &carry, lo, dx, n, intensive, fast, cancel, deadline)?;
    if intensive {
        Ok(num
            .iter()
            .zip(&den)
            .map(|(a, b)| if *b > 0.0 { a / b } else { 0.0 })
            .collect())
    } else {
        let vvox = (dx * KPC_CM).powi(3);
        Ok(num.iter().map(|a| a / vvox).collect())
    }
}

/// Build the brick for `req` from the cells of its region (see [`cells_in_region`]).
pub fn build_brick(
    cells: &[NativeCell],
    meta: &PackMeta,
    req: &BrickRequest,
    cancel: &AtomicBool,
    deadline: Option<Instant>,
) -> Result<Brick, BuildError> {
    let n = req.n;
    if !(n.is_power_of_two() && (8..=256).contains(&n)) {
        return Err(BuildError::BadRequest(format!(
            "n = {n} must be a power of two in [8, 256]"
        )));
    }
    if !(req.half_kpc.is_finite() && req.half_kpc > 0.0 && req.half_kpc <= 400.0)
        || req
            .center_kpc
            .iter()
            .any(|c| !c.is_finite() || c.abs() > 1000.0)
    {
        return Err(BuildError::BadRequest("region out of range".into()));
    }
    let lookup = |name: &str| -> Result<&PackField, BuildError> {
        let f = meta
            .field(name)
            .ok_or_else(|| BuildError::BadRequest(format!("unknown field {name:?}")))?;
        if f.kind == "velocity" {
            return Err(BuildError::BadRequest(format!(
                "{name} is a velocity field (not composited in v1)"
            )));
        }
        if f.vmin.is_none() || f.vmax.is_none() {
            return Err(BuildError::BadRequest(format!(
                "{name} has no hosted vmin/vmax"
            )));
        }
        Ok(f)
    };
    let fld = lookup(&req.field)?;
    let wf = match req.weight.as_deref() {
        Some(w) if !w.is_empty() => Some(lookup(w)?),
        _ => None,
    };
    let lo = req.center_kpc.map(|c| c - req.half_kpc);
    let dx = 2.0 * req.half_kpc / n as f64;
    let sel = cells_in_region(cells, req.center_kpc, req.half_kpc);
    let fast = match req.deposition.as_deref().unwrap_or("exact") {
        "exact" | "exact_cubic" => false,
        "fast" => true,
        d => {
            return Err(BuildError::BadRequest(format!(
                "deposition {d:?} must be exact or fast"
            )))
        }
    };
    let field = field_values(&sel, fld, lo, dx, n, cancel, fast, deadline)?;
    let weight = match wf {
        Some(w) if w.name == fld.name => Some(field.clone()),
        Some(w) => Some(field_values(&sel, w, lo, dx, n, cancel, fast, deadline)?),
        None => None,
    };
    let (fv0, fv1) = (fld.vmin.unwrap(), fld.vmax.unwrap());
    let mut rg = vec![0u8; 2 * n * n * n];
    for (i, v) in field.iter().enumerate() {
        rg[2 * i] = encode_u8(*v, fv0, fv1);
    }
    if let (Some(w), Some(wv)) = (wf, weight.as_ref()) {
        let (w0, w1) = (w.vmin.unwrap(), w.vmax.unwrap());
        for (i, v) in wv.iter().enumerate() {
            rg[2 * i + 1] = encode_u8(*v, w0, w1);
        }
    }
    Ok(Brick {
        n,
        rg,
        field,
        weight,
        cells: sel.len(),
    })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sph_deposit::pixel_fractions;
    use std::path::PathBuf;

    fn fixture() -> (PathBuf, PackMeta, BrickDirectory, Vec<NativeCell>) {
        let dir = PathBuf::from(env!("CARGO_MANIFEST_DIR")).join("tests/data/native_pack");
        let meta: PackMeta =
            serde_json::from_slice(&std::fs::read(dir.join("pack.json")).unwrap()).unwrap();
        let idx = BrickDirectory::read_from_file(&dir.join("gas.cgs-idx")).unwrap();
        let cells = decode_records(&std::fs::read(dir.join("gas.cgsn")).unwrap()).unwrap();
        (dir, meta, idx, cells)
    }

    #[test]
    fn python_written_pack_parses_and_bricks_tile_the_records() {
        let (_, meta, idx, cells) = fixture();
        assert_eq!(meta.schema, "cgs-native-pack/1");
        assert_eq!(idx.total_cells, meta.n_cells);
        assert_eq!(cells.len() as u64, meta.n_cells);
        assert_eq!(meta.brick_r10_kpc.len(), idx.len());
        let mut next = 0u64;
        for b in &idx.bricks {
            assert_eq!(
                b.cell_offset, next,
                "bricks must be contiguous in Morton order"
            );
            next += b.cell_count as u64;
            for c in &cells[b.cell_offset as usize..next as usize] {
                for k in 0..3 {
                    assert!(c.pos[k] - c.h >= b.bbox_min[k] && c.pos[k] + c.h <= b.bbox_max[k]);
                }
            }
        }
        assert_eq!(next, meta.n_cells);
    }

    #[test]
    fn range_read_returns_exactly_the_cells_touching_a_region() {
        let (dir, _, idx, cells) = fixture();
        let mut f = std::fs::File::open(dir.join("gas.cgsn")).unwrap();
        let regions = [
            ([60.0, -30.0, 10.0], 2.0),
            ([0.0, 0.0, 0.0], 5.0),
            ([25.0, 10.0, -15.0], 3.0),
            ([300.0, 300.0, 300.0], 1.0),
            ([-12.0, 7.0, 3.0], 0.25),
        ];
        for (center, half) in regions {
            let lo = center.map(|c: f64| (c - half) as f32);
            let hi = center.map(|c: f64| (c + half) as f32);
            let ranges = region_ranges(&idx, lo, hi, 0);
            let got = cells_in_region(
                &decode_records(&read_ranges(&mut f, &ranges).unwrap()).unwrap(),
                center,
                half,
            );
            let want = cells_in_region(&cells, center, half);
            assert_eq!(got, want, "region {center:?} +- {half}");
            // merging with a gap never loses cells
            let merged = region_ranges(&idx, lo, hi, 1 << 20);
            assert!(merged.len() <= ranges.len().max(1));
            let got2 = cells_in_region(
                &decode_records(&read_ranges(&mut f, &merged).unwrap()).unwrap(),
                center,
                half,
            );
            assert_eq!(got2, want);
        }
    }

    #[test]
    fn prolong2_conserves_totals() {
        let m = 4;
        let u: Vec<f64> = (0..m * m * m)
            .map(|i| ((i * 37) % 11) as f64 + 0.5)
            .collect();
        let p = prolong2(&u, m);
        let (a, b): (f64, f64) = (u.iter().sum(), p.iter().sum());
        assert!((a - b).abs() < 1e-12 * a);
        assert!(p.iter().all(|v| *v > 0.0));
    }

    #[test]
    fn brick_matches_exact_projection_and_conserves_totals() {
        let (_, meta, _, cells) = fixture();
        let f = meta.field("nH").unwrap();
        let (center, half, n) = ([60.0, -30.0, 10.0], 4.0, 16usize);
        let dx = 2.0 * half / n as f64;
        let lo = center.map(|c: f64| c - half);
        // cells wholly inside the cube, so the z-sum of the brick is the full column
        let inside: Vec<NativeCell> = cells
            .iter()
            .filter(|c| {
                (0..3).all(|k| {
                    (c.pos[k] - c.h) as f64 > lo[k]
                        && ((c.pos[k] + c.h) as f64) < lo[k] + 2.0 * half
                })
            })
            .copied()
            .collect();
        assert!(
            inside.len() > 20,
            "fixture clump should have cells inside, got {}",
            inside.len()
        );
        let never = AtomicBool::new(false);
        let rho = field_values(&inside, f, lo, dx, n, &never, false, None).unwrap();
        // the fast (centre-sampled) path conserves the same total
        let rho_fast = field_values(&inside, f, lo, dx, n, &never, true, None).unwrap();
        let fast_total: f64 = rho_fast.iter().sum::<f64>() * (dx * KPC_CM).powi(3);
        let vvox = (dx * KPC_CM).powi(3);
        let mut col = vec![0.0; n * n];
        for k in 0..n {
            for j in 0..n {
                for i in 0..n {
                    col[i + n * j] += rho[i + n * (j + n * k)] * vvox;
                }
            }
        }
        let mut want = vec![0.0; n * n];
        let mut fr = Vec::new();
        let mut total = 0.0;
        for c in &inside {
            let nv = c
                .log_value(f)
                .map_or(0.0, |lv| 10f64.powf(lv) * c.volume_cm3());
            total += nv;
            let (px, py) = (
                (c.pos[0] as f64 - lo[0]) / dx,
                (c.pos[1] as f64 - lo[1]) / dx,
            );
            pixel_fractions(SphKernel::CubicSpline, px, py, c.h as f64 / dx, n, &mut fr);
            for (p, w) in &fr {
                want[*p] += nv * w; // pixel index iy * n + ix, same as col
            }
        }
        let got_total: f64 = col.iter().sum();
        assert!(
            (got_total - total).abs() <= 1e-5 * total,
            "total {got_total} vs {total}"
        );
        assert!(
            (fast_total - total).abs() <= 1e-9 * total,
            "fast {fast_total} vs {total}"
        );
        let peak = want.iter().cloned().fold(0.0, f64::max);
        for (g, w) in col.iter().zip(&want) {
            if *w > 1e-3 * peak {
                assert!((g - w).abs() <= 1e-3 * w, "pixel {g} vs exact {w}");
            }
        }
    }

    #[test]
    fn cancellation_and_budget_stop_the_build() {
        let (_, meta, _, cells) = fixture();
        let req = BrickRequest {
            field: "T".into(),
            weight: Some("nH".into()),
            center_kpc: [0.0, 0.0, 0.0],
            half_kpc: 30.0,
            n: 32,
            deposition: None,
        };
        let stop = AtomicBool::new(true);
        let t = Instant::now();
        assert_eq!(
            build_brick(&cells, &meta, &req, &stop, None).unwrap_err(),
            BuildError::Cancelled
        );
        assert!(t.elapsed().as_millis() < 100);
        let go = AtomicBool::new(false);
        let past = Some(Instant::now() - std::time::Duration::from_millis(1));
        assert_eq!(
            build_brick(&cells, &meta, &req, &go, past).unwrap_err(),
            BuildError::Budget
        );
        let bad = BrickRequest {
            field: "vx".into(),
            ..req.clone()
        };
        assert!(matches!(
            build_brick(&cells, &meta, &bad, &go, None),
            Err(BuildError::BadRequest(_))
        ));
    }

    /// Timings on a real pack: `CGS_NATIVE_PACK_DIR=<pack> cargo test --release -p cgs-core --lib
    /// native_pack::tests::real_pack_timings -- --ignored --nocapture`.
    #[test]
    #[ignore]
    fn real_pack_timings() {
        let Ok(dir) = std::env::var("CGS_NATIVE_PACK_DIR") else {
            return;
        };
        let dir = PathBuf::from(dir);
        let meta: PackMeta =
            serde_json::from_slice(&std::fs::read(dir.join("pack.json")).unwrap()).unwrap();
        let idx = BrickDirectory::read_from_file(&dir.join("gas.cgs-idx")).unwrap();
        let mut f = std::fs::File::open(dir.join("gas.cgsn")).unwrap();
        let regions: [([f64; 3], f64, &str); 4] = [
            ([94.8, 93.1, 74.7], 5.0, "satellite +-5"),
            ([94.8, 93.1, 74.7], 20.0, "satellite +-20"),
            ([150.0, 0.0, 0.0], 25.0, "(150,0,0) +-25"),
            ([60.0, 0.0, 30.0], 10.0, "(60,0,30) +-10"),
        ];
        for (center, half, name) in regions {
            let lo = center.map(|c| (c - half) as f32);
            let hi = center.map(|c| (c + half) as f32);
            let t = Instant::now();
            let ranges = region_ranges(&idx, lo, hi, 64 * 1024);
            let bytes = read_ranges(&mut f, &ranges).unwrap();
            let cells = cells_in_region(&decode_records(&bytes).unwrap(), center, half);
            let read_ms = t.elapsed().as_secs_f64() * 1e3;
            for n in [64usize, 128] {
                let dep =
                    std::env::var("CGS_NATIVE_PACK_DEPOSITION").unwrap_or_else(|_| "fast".into());
                for (field, weight) in [("nH", None), ("T", Some("nH"))] {
                    let req = BrickRequest {
                        field: field.into(),
                        weight: weight.map(String::from),
                        center_kpc: center,
                        half_kpc: half,
                        n,
                        deposition: Some(dep.clone()),
                    };
                    let t = Instant::now();
                    let b =
                        build_brick(&cells, &meta, &req, &AtomicBool::new(false), None).unwrap();
                    let nz = b.rg.iter().step_by(2).filter(|q| **q > 0).count();
                    println!(
                        "{name}: ranges {} bytes {} cells {} read {read_ms:.1} ms | n {n} {dep} {field}{} build {:.0} ms nonempty {nz}",
                        ranges.len(),
                        bytes.len(),
                        cells.len(),
                        weight.map(|w| format!("/{w}")).unwrap_or_default(),
                        t.elapsed().as_secs_f64() * 1e3
                    );
                }
            }
        }
        // cancellation latency on the largest build: flip the flag from another thread after 200 ms
        let (center, half) = ([94.8, 93.1, 74.7], 20.0);
        let bytes = read_ranges(
            &mut f,
            &region_ranges(
                &idx,
                center.map(|c| (c - half) as f32),
                center.map(|c| (c + half) as f32),
                65536,
            ),
        )
        .unwrap();
        let cells = cells_in_region(&decode_records(&bytes).unwrap(), center, half);
        let req = BrickRequest {
            field: "T".into(),
            weight: Some("nH".into()),
            center_kpc: center,
            half_kpc: half,
            n: 128,
            deposition: None,
        };
        let flag = std::sync::Arc::new(AtomicBool::new(false));
        let f2 = flag.clone();
        let set_at = std::sync::Arc::new(std::sync::Mutex::new(None));
        let s2 = set_at.clone();
        std::thread::spawn(move || {
            std::thread::sleep(std::time::Duration::from_millis(200));
            *s2.lock().unwrap() = Some(Instant::now());
            f2.store(true, Ordering::Relaxed);
        });
        let r = build_brick(&cells, &meta, &req, &flag, None);
        let done = Instant::now();
        let flagged_at = *set_at.lock().unwrap();
        if let Some(at) = flagged_at {
            println!(
                "cancel: {:?} {:.1} ms after the flag",
                r.as_ref().err(),
                (done - at).as_secs_f64() * 1e3
            );
        } else {
            println!("cancel: build finished before the flag ({:?})", r.is_ok());
        }
    }

    #[test]
    fn encode_u8_matches_hosted_convention() {
        assert_eq!(encode_u8(0.0, -6.0, 0.7), 0);
        assert_eq!(encode_u8(1e-9, -6.0, 0.7), 1);
        assert_eq!(encode_u8(10f64.powf(0.7), -6.0, 0.7), 255);
        assert_eq!(encode_u8(1e3, -6.0, 0.7), 255);
        assert_eq!(encode_u8(1e-6, -6.0, 0.7), 1);
    }
}
