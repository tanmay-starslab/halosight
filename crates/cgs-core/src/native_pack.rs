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
/// Hard safety cap on bytes read in a single [`read_ranges`] call (512 MiB).
const MAX_READ_RANGE_BYTES: u64 = 512 << 20;
/// Hard safety cap on output voxel count for [`prolong2`] (`256^3`).
const MAX_PROLONG_VOXELS: usize = 256 * 256 * 256;
/// Hard safety cap on unclipped kernel-sample iterations per particle in [`deposit_cube_fast`].
/// Above this threshold, the exact analytic unit integral (`h^3`) is used to normalize the
/// clipped in-grid voxels so huge corrupt smoothing lengths cannot hang the process.
const MAX_FAST_FOOTPRINT_EVALS: u128 = 16_777_216;
/// Expected pack metadata schema tag.
const NATIVE_PACK_SCHEMA: &str = "cgs-native-pack/1";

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
    /// Decoded log10 value of a log-encoded slot (`None` for q = 0, i.e. value <= 0,
    /// out-of-range slot index, or invalid/non-finite field bounds).
    pub fn log_value(&self, f: &PackField) -> Option<f64> {
        let q = *self.q.get(f.slot)?;
        if q == 0 || !f.lo.is_finite() || !f.hi.is_finite() || f.hi < f.lo {
            return None;
        }
        let val = f.lo + (q as f64 - 1.0) * (f.hi - f.lo) / (QMAX - 1.0);
        val.is_finite().then_some(val)
    }
    /// Cell volume in cm^3 (`V = 4 pi / 3 (h / 2)^3`), or `0.0` if `h` is non-positive/non-finite.
    pub fn volume_cm3(&self) -> f64 {
        if !(self.h > 0.0 && self.h.is_finite()) {
            return 0.0;
        }
        let r = 0.5 * self.h as f64 * KPC_CM;
        let v = 4.0 / 3.0 * std::f64::consts::PI * r * r * r;
        if v.is_finite() && v >= 0.0 {
            v
        } else {
            0.0
        }
    }
    /// Does the kernel support (AABB `pos +- h`) overlap the box `[lo, hi]`?
    pub fn touches(&self, lo: [f64; 3], hi: [f64; 3]) -> bool {
        if !self.h.is_finite()
            || self.h < 0.0
            || self.pos.iter().any(|v| !v.is_finite())
            || lo.iter().any(|v| !v.is_finite())
            || hi.iter().any(|v| !v.is_finite())
        {
            return false;
        }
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
    let count = bytes.len() / RECORD_BYTES;
    let mut out = Vec::new();
    out.try_reserve_exact(count)
        .map_err(|_| format!("failed to allocate buffer for {count} native pack records"))?;
    let f32_at = |r: &[u8], i: usize| f32::from_le_bytes([r[i], r[i + 1], r[i + 2], r[i + 3]]);
    for (idx, r) in bytes.as_chunks::<RECORD_BYTES>().0.iter().enumerate() {
        let r: &[u8] = r;
        let pos = [f32_at(r, 0), f32_at(r, 4), f32_at(r, 8)];
        let h = f32_at(r, 12);
        let m = f32_at(r, 16);
        if pos.iter().any(|v| !v.is_finite()) {
            return Err(format!("record {idx} has non-finite position"));
        }
        if !h.is_finite() || h < 0.0 {
            return Err(format!("record {idx} has invalid smoothing length h={h}"));
        }
        if !m.is_finite() || m < 0.0 {
            return Err(format!("record {idx} has invalid mass m={m}"));
        }
        out.push(NativeCell {
            pos,
            h,
            m,
            q: std::array::from_fn(|k| u16::from_le_bytes([r[20 + 2 * k], r[21 + 2 * k]])),
        });
    }
    Ok(out)
}

/// Merged byte ranges `[start, end)` of `gas.cgsn` covering every brick whose bbox overlaps
/// `[lo, hi]`. Ranges closer than `gap_bytes` are merged (fewer HTTP Range requests).
pub fn region_ranges(
    dir: &BrickDirectory,
    lo: [f32; 3],
    hi: [f32; 3],
    gap_bytes: u64,
) -> Vec<(u64, u64)> {
    let rec = RECORD_BYTES as u64;
    let mut spans: Vec<(u64, u64)> = dir
        .query_frustum_aabb(lo, hi)
        .into_iter()
        .filter_map(|b| {
            let a = b.cell_offset.checked_mul(rec)?;
            let len = (b.cell_count as u64).checked_mul(rec)?;
            let end = a.checked_add(len)?;
            Some((a, end))
        })
        .collect();
    spans.sort_unstable();
    let mut out: Vec<(u64, u64)> = Vec::with_capacity(spans.len());
    for (a, b) in spans {
        match out.last_mut() {
            Some(last) if a <= last.1.saturating_add(gap_bytes) => last.1 = last.1.max(b),
            _ => out.push((a, b)),
        }
    }
    out
}

/// Read byte ranges from any seekable source (a local `gas.cgsn`).
pub fn read_ranges<R: Read + Seek>(src: &mut R, ranges: &[(u64, u64)]) -> std::io::Result<Vec<u8>> {
    if ranges.is_empty() {
        return Ok(Vec::new());
    }
    let mut total = 0u64;
    for &(a, b) in ranges {
        let len = b.checked_sub(a).ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                format!("inverted byte range [{a}, {b})"),
            )
        })?;
        total = total.checked_add(len).ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "total byte range length overflows u64",
            )
        })?;
    }
    if total > MAX_READ_RANGE_BYTES {
        return Err(std::io::Error::new(
            std::io::ErrorKind::InvalidData,
            format!("total byte range {total} exceeds cap {MAX_READ_RANGE_BYTES}"),
        ));
    }
    let file_len = src.seek(SeekFrom::End(0))?;
    for &(a, b) in ranges {
        if b > file_len {
            return Err(std::io::Error::new(
                std::io::ErrorKind::UnexpectedEof,
                format!("byte range [{a}, {b}) exceeds file length {file_len}"),
            ));
        }
    }
    let total_usize = usize::try_from(total).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::InvalidInput,
            "total byte range exceeds platform usize",
        )
    })?;
    let mut out = Vec::new();
    out.try_reserve_exact(total_usize).map_err(|_| {
        std::io::Error::new(
            std::io::ErrorKind::OutOfMemory,
            "failed to allocate buffer for byte ranges",
        )
    })?;
    for &(a, b) in ranges {
        src.seek(SeekFrom::Start(a))?;
        let len = (b - a) as usize;
        let start = out.len();
        let new_len = start.checked_add(len).ok_or_else(|| {
            std::io::Error::new(
                std::io::ErrorKind::InvalidInput,
                "range buffer length overflow",
            )
        })?;
        out.resize(new_len, 0);
        src.read_exact(&mut out[start..new_len])?;
    }
    Ok(out)
}

/// Cells of the decoded ranges whose support touches the cube `center +- half`.
pub fn cells_in_region(cells: &[NativeCell], center: [f64; 3], half: f64) -> Vec<NativeCell> {
    if !half.is_finite() || half < 0.0 || center.iter().any(|c| !c.is_finite()) {
        return Vec::new();
    }
    let lo = center.map(|c| c - half);
    let hi = center.map(|c| c + half);
    if lo.iter().any(|v| !v.is_finite()) || hi.iter().any(|v| !v.is_finite()) {
        return Vec::new();
    }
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
    if !(v > 0.0 && v.is_finite() && vmin.is_finite() && vmax.is_finite() && vmax > vmin) {
        return 0;
    }
    let s = (v.log10() - vmin) / (vmax - vmin) * 254.0;
    if !s.is_finite() {
        return if s.is_nan() {
            0
        } else if s.is_sign_positive() {
            255
        } else {
            1
        };
    }
    (1.0 + s.round_ties_even()).clamp(1.0, 255.0) as u8
}

/// Conservative minmod prolongation of per-voxel totals `(m^3) -> ((2m)^3)`, a port of
/// `tngsight.deposit.prolong2`: child `sigma in {+-1}^3` gets `(u + sigma . s / 4) / 8`.
pub fn prolong2(u: &[f64], m: usize) -> Vec<f64> {
    if m == 0 {
        return Vec::new();
    }
    let Some(m3) = m.checked_mul(m).and_then(|v| v.checked_mul(m)) else {
        return Vec::new();
    };
    if u.len() < m3 {
        return Vec::new();
    }
    let Some(m2) = m.checked_mul(2) else {
        return Vec::new();
    };
    let Some(m2_3) = m2.checked_mul(m2).and_then(|v| v.checked_mul(m2)) else {
        return Vec::new();
    };
    if m2_3 > MAX_PROLONG_VOXELS {
        return Vec::new();
    }
    let idx = |i: usize, j: usize, k: usize| i + m * (j + m * k);
    let mm = |a: f64, b: f64| {
        if a.is_finite() && b.is_finite() && a * b > 0.0 {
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
    let mut out = Vec::new();
    if out.try_reserve_exact(m2_3).is_err() {
        return Vec::new();
    }
    out.resize(m2_3, 0.0);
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
    if !(n.is_power_of_two() && (4..=256).contains(&n)) {
        return Err(BuildError::BadRequest(format!(
            "n = {n} must be a power of two in [4, 256]"
        )));
    }
    if !(dx.is_finite() && dx > 0.0) || lo.iter().any(|v| !v.is_finite()) {
        return Err(BuildError::BadRequest("invalid grid origin or spacing".into()));
    }
    let n3 = n
        .checked_mul(n)
        .and_then(|v| v.checked_mul(n))
        .ok_or_else(|| BuildError::BadRequest("grid size overflow".into()))?;
    let check = || -> Result<(), BuildError> {
        if cancel.load(Ordering::Relaxed) {
            return Err(BuildError::Cancelled);
        }
        if deadline.is_some_and(|d| Instant::now() > d) {
            return Err(BuildError::Budget);
        }
        Ok(())
    };
    check()?;
    let max_m = (n.trailing_zeros() as usize).saturating_sub(2); // keep the coarsest grid >= 4^3
    let mut per_level: Vec<Vec<(CubeParticle, f64)>> = vec![Vec::new(); max_m + 1];
    for c in cells {
        if !c.h.is_finite() || c.h < 0.0 || c.pos.iter().any(|v| !v.is_finite()) {
            continue;
        }
        let (num, den) = carry(c);
        if !num.is_finite() || !den.is_finite() || (num == 0.0 && den == 0.0) {
            continue;
        }
        let hv = c.h as f64 / dx;
        if !hv.is_finite() || hv < 0.0 {
            continue;
        }
        let k0 = 2.0 * hv;
        let m = if k0 <= K_MAX {
            0
        } else {
            let ratio = k0 / K_MAX;
            if ratio.is_finite() {
                (ratio.log2().ceil() as usize).min(max_m)
            } else {
                max_m
            }
        };
        let s = (1u64 << m) as f64;
        let g = std::array::from_fn(|k| (c.pos[k] as f64 - lo[k]) / dx / s);
        if g.iter().any(|v| !v.is_finite()) {
            continue;
        }
        let nm = (n >> m) as f64;
        let cost = (2.0 * hv / s + 1.0).powi(3).min(nm * nm * nm);
        per_level[m].push((
            CubeParticle {
                g,
                h: hv / s,
                num,
                den,
            },
            if cost.is_finite() && cost >= 0.0 {
                cost
            } else {
                nm * nm * nm
            },
        ));
    }
    let alloc_f64 = |len: usize| -> Result<Vec<f64>, BuildError> {
        let mut v = Vec::new();
        v.try_reserve_exact(len)
            .map_err(|_| BuildError::BadRequest("grid buffer allocation failed".into()))?;
        v.resize(len, 0.0);
        Ok(v)
    };
    let mut num = alloc_f64(n3)?;
    let mut den = if with_den {
        alloc_f64(n3)?
    } else {
        Vec::new()
    };
    for (m, parts) in per_level.iter().enumerate().rev() {
        if parts.is_empty() {
            continue;
        }
        let nm = n >> m;
        let nm3 = nm * nm * nm;
        let mut lnum = alloc_f64(nm3)?;
        let mut lden = if with_den {
            alloc_f64(nm3)?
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
            if a.len() != nm3 || (with_den && b.len() != nm3) {
                return Err(BuildError::BadRequest("deposit buffer allocation failed".into()));
            }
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
            let expected = size * size * size;
            if lnum.len() != expected || (with_den && lden.len() != expected) {
                return Err(BuildError::BadRequest("prolongation failed".into()));
            }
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
    if n == 0 {
        return (Vec::new(), Vec::new());
    }
    let Some(n3) = n.checked_mul(n).and_then(|v| v.checked_mul(n)) else {
        return (Vec::new(), Vec::new());
    };
    let mut num = Vec::new();
    if num.try_reserve_exact(n3).is_err() {
        return (Vec::new(), Vec::new());
    }
    num.resize(n3, 0.0);
    let mut den = if with_den {
        let mut d = Vec::new();
        if d.try_reserve_exact(n3).is_err() {
            return (Vec::new(), Vec::new());
        }
        d.resize(n3, 0.0);
        d
    } else {
        Vec::new()
    };
    let last = n as i64 - 1;
    let inside = |i: i64| (0..=last).contains(&i);
    let mut w = Vec::new();
    for p in parts {
        if !p.h.is_finite()
            || p.h < 0.0
            || !p.num.is_finite()
            || !p.den.is_finite()
            || p.g.iter().any(|v| !v.is_finite())
        {
            continue;
        }
        let h = p.h.max(1e-9);
        let lo: [i64; 3] = std::array::from_fn(|k| (p.g[k] - h - 0.5).ceil() as i64);
        let hi: [i64; 3] = std::array::from_fn(|k| (p.g[k] + h - 0.5).floor() as i64);
        let evals = (0..3).fold(1u128, |acc, k| {
            let span = (hi[k] as i128 - lo[k] as i128 + 1).max(0) as u128;
            acc.saturating_mul(span)
        });
        let use_analytic_norm = evals > MAX_FAST_FOOTPRINT_EVALS;
        let h3 = if use_analytic_norm {
            let h3 = h * h * h;
            if !(h3 > 0.0 && h3.is_finite()) {
                continue;
            }
            h3
        } else {
            0.0
        };
        w.clear();
        let mut sum = 0.0;
        let (loop_lo, loop_hi) = if use_analytic_norm {
            (lo.map(|v| v.max(0)), hi.map(|v| v.min(last)))
        } else {
            (lo, hi)
        };
        if evals > 0 && (0..3).all(|k| loop_lo[k] <= loop_hi[k]) {
            for iz in loop_lo[2]..=loop_hi[2] {
                for iy in loop_lo[1]..=loop_hi[1] {
                    for ix in loop_lo[0]..=loop_hi[0] {
                        let d = [ix, iy, iz].map(|i| i as f64 + 0.5);
                        let r2: f64 = (0..3).map(|k| (d[k] - p.g[k]).powi(2)).sum();
                        let k = kernel_3d(SphKernel::CubicSpline, r2.sqrt() / h);
                        if k > 0.0 {
                            if use_analytic_norm {
                                let v = ix as usize + n * (iy as usize + n * iz as usize);
                                num[v] += p.num * k / h3;
                                if with_den {
                                    den[v] += p.den * k / h3;
                                }
                            } else {
                                sum += k;
                                if inside(ix) && inside(iy) && inside(iz) {
                                    w.push((ix as usize + n * (iy as usize + n * iz as usize), k));
                                }
                            }
                        }
                    }
                }
            }
        }
        if !use_analytic_norm {
            if sum <= 0.0 {
                let i = p.g.map(|g| g.floor() as i64);
                if i.iter().all(|v| inside(*v)) {
                    w.push((i[0] as usize + n * (i[1] as usize + n * i[2] as usize), 1.0));
                    sum = 1.0;
                }
            }
            if sum > 0.0 && sum.is_finite() {
                for &(v, k) in &w {
                    num[v] += p.num * k / sum;
                    if with_den {
                        den[v] += p.den * k / sum;
                    }
                }
            }
        }
    }
    (num, den)
}

fn validate_pack_meta(meta: &PackMeta) -> Result<(), BuildError> {
    if meta.schema != NATIVE_PACK_SCHEMA {
        return Err(BuildError::BadRequest(format!(
            "unsupported pack schema {:?}",
            meta.schema
        )));
    }
    let mut seen_names = std::collections::BTreeSet::new();
    for f in &meta.fields {
        if f.name.trim().is_empty() || f.name.chars().any(char::is_control) {
            return Err(BuildError::BadRequest(format!(
                "invalid field name {:?}",
                f.name
            )));
        }
        if !seen_names.insert(f.name.as_str()) {
            return Err(BuildError::BadRequest(format!(
                "duplicate field name {:?}",
                f.name
            )));
        }
        if f.slot >= N_SLOTS {
            return Err(BuildError::BadRequest(format!(
                "field {:?} slot {} out of range [0, {})",
                f.name, f.slot, N_SLOTS
            )));
        }
        if !matches!(f.kind.as_str(), "extensive" | "intensive" | "velocity") {
            return Err(BuildError::BadRequest(format!(
                "field {:?} has unknown kind {:?}",
                f.name, f.kind
            )));
        }
        if !f.lo.is_finite() || !f.hi.is_finite() || f.hi < f.lo {
            return Err(BuildError::BadRequest(format!(
                "field {:?} has invalid bounds [lo={}, hi={}]",
                f.name, f.lo, f.hi
            )));
        }
        if f.vmin.is_some_and(|v| !v.is_finite()) || f.vmax.is_some_and(|v| !v.is_finite()) {
            return Err(BuildError::BadRequest(format!(
                "field {:?} has non-finite vmin/vmax",
                f.name
            )));
        }
    }
    Ok(())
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
        if !c.m.is_finite() || c.m < 0.0 {
            return (0.0, 0.0);
        }
        match c.log_value(f) {
            None => (0.0, if intensive { c.m as f64 } else { 0.0 }),
            Some(lv) if intensive => {
                let phys = 10f64.powf(lv);
                let num = c.m as f64 * phys;
                if phys.is_finite() && num.is_finite() {
                    (num, c.m as f64)
                } else {
                    (0.0, 0.0)
                }
            }
            Some(lv) => {
                let phys = 10f64.powf(lv);
                let num = phys * c.volume_cm3();
                if phys.is_finite() && num.is_finite() {
                    (num, 0.0)
                } else {
                    (0.0, 0.0)
                }
            }
        }
    };
    let (num, den) = deposit_levels(cells, &carry, lo, dx, n, intensive, fast, cancel, deadline)?;
    if intensive {
        Ok(num
            .iter()
            .zip(&den)
            .map(|(a, b)| {
                if *b > 0.0 && a.is_finite() && b.is_finite() {
                    let v = a / b;
                    if v.is_finite() { v } else { 0.0 }
                } else {
                    0.0
                }
            })
            .collect())
    } else {
        let vvox = (dx * KPC_CM).powi(3);
        if !(vvox > 0.0 && vvox.is_finite()) {
            return Err(BuildError::BadRequest("invalid voxel volume".into()));
        }
        Ok(num
            .iter()
            .map(|a| {
                let v = a / vvox;
                if v.is_finite() { v } else { 0.0 }
            })
            .collect())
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
    validate_pack_meta(meta)?;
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
    let lookup = |name: &str| -> Result<(&PackField, f64, f64), BuildError> {
        let f = meta
            .field(name)
            .ok_or_else(|| BuildError::BadRequest(format!("unknown field {name:?}")))?;
        if f.kind == "velocity" {
            return Err(BuildError::BadRequest(format!(
                "{name} is a velocity field (not composited in v1)"
            )));
        }
        let (Some(v0), Some(v1)) = (f.vmin, f.vmax) else {
            return Err(BuildError::BadRequest(format!(
                "{name} has no hosted vmin/vmax"
            )));
        };
        if !(v0.is_finite() && v1.is_finite() && v1 > v0) {
            return Err(BuildError::BadRequest(format!(
                "{name} has invalid vmin/vmax [{v0}, {v1}]"
            )));
        }
        Ok((f, v0, v1))
    };
    let (fld, fv0, fv1) = lookup(&req.field)?;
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
        Some((w, _, _)) if w.name == fld.name => Some(field.clone()),
        Some((w, _, _)) => Some(field_values(&sel, w, lo, dx, n, cancel, fast, deadline)?),
        None => None,
    };
    let n3 = n
        .checked_mul(n)
        .and_then(|v| v.checked_mul(n))
        .ok_or_else(|| BuildError::BadRequest("brick size overflow".into()))?;
    let rg_len = n3
        .checked_mul(2)
        .ok_or_else(|| BuildError::BadRequest("brick RG byte length overflow".into()))?;
    let mut rg = Vec::new();
    rg.try_reserve_exact(rg_len)
        .map_err(|_| BuildError::BadRequest("brick RG buffer allocation failed".into()))?;
    rg.resize(rg_len, 0u8);
    for (i, v) in field.iter().enumerate() {
        rg[2 * i] = encode_u8(*v, fv0, fv1);
    }
    if let (Some((_, w0, w1)), Some(wv)) = (wf, weight.as_ref()) {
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
        assert_eq!(encode_u8(f64::NAN, -6.0, 0.7), 0);
        assert_eq!(encode_u8(f64::INFINITY, -6.0, 0.7), 0);
        assert_eq!(encode_u8(1.0, 2.0, 2.0), 0);
        assert_eq!(encode_u8(1.0, 2.0, 1.0), 0);
        assert_eq!(encode_u8(1.0, f64::NAN, 1.0), 0);
        assert_eq!(encode_u8(1e100, 0.0, f64::MIN_POSITIVE), 255);
    }

    #[test]
    fn decode_records_rejects_malformed_and_supports_unaligned() {
        let make_rec = |x: f32, y: f32, z: f32, h: f32, m: f32| -> [u8; RECORD_BYTES] {
            let mut r = [0u8; RECORD_BYTES];
            r[0..4].copy_from_slice(&x.to_le_bytes());
            r[4..8].copy_from_slice(&y.to_le_bytes());
            r[8..12].copy_from_slice(&z.to_le_bytes());
            r[12..16].copy_from_slice(&h.to_le_bytes());
            r[16..20].copy_from_slice(&m.to_le_bytes());
            r
        };
        assert!(decode_records(&[]).unwrap().is_empty());
        assert!(decode_records(&[0u8; 55]).is_err());
        assert!(decode_records(&make_rec(f32::NAN, 0.0, 0.0, 1.0, 1.0)).is_err());
        assert!(decode_records(&make_rec(0.0, f32::INFINITY, 0.0, 1.0, 1.0)).is_err());
        assert!(decode_records(&make_rec(0.0, 0.0, 0.0, -0.1, 1.0)).is_err());
        assert!(decode_records(&make_rec(0.0, 0.0, 0.0, f32::NAN, 1.0)).is_err());
        assert!(decode_records(&make_rec(0.0, 0.0, 0.0, 1.0, -1.0)).is_err());
        assert!(decode_records(&make_rec(0.0, 0.0, 0.0, 1.0, f32::INFINITY)).is_err());

        let valid = make_rec(-1.5, 2.5, 3.5, 0.5, 10.0);
        let mut unaligned = vec![0xAAu8];
        unaligned.extend_from_slice(&valid);
        let decoded = decode_records(&unaligned[1..]).expect("unaligned decode");
        assert_eq!(decoded.len(), 1);
        assert_eq!(decoded[0].pos, [-1.5, 2.5, 3.5]);
    }

    #[test]
    fn ranges_and_cell_helpers_guard_overflow_and_non_finite() {
        use crate::io::brick_index::SpatialBrick;

        // Inverted range, sum overflow, cap exceeded, and EOF check
        let mut cursor = std::io::Cursor::new(vec![0u8; 56]);
        assert!(read_ranges(&mut cursor, &[]).unwrap().is_empty());
        assert!(read_ranges(&mut cursor, &[(10, 5)]).is_err());
        assert!(read_ranges(&mut cursor, &[(0, u64::MAX), (0, 2)]).is_err());
        assert!(read_ranges(&mut cursor, &[(0, MAX_READ_RANGE_BYTES + 1)]).is_err());
        assert!(read_ranges(&mut cursor, &[(0, 112)]).is_err());

        // region_ranges survives gap_bytes = u64::MAX, NaN bounds, and overflowing brick metadata
        let mut dir = BrickDirectory {
            version: 1,
            domain_min: [-10.0; 3],
            domain_max: [10.0; 3],
            total_cells: 0,
            shard_count: 1,
            shard_fingerprints: vec![],
            bricks: vec![
                SpatialBrick {
                    key: 0,
                    shard_idx: 0,
                    cell_offset: u64::MAX,
                    cell_count: 10,
                    bbox_min: [-1.0; 3],
                    bbox_max: [1.0; 3],
                },
                SpatialBrick {
                    key: 1,
                    shard_idx: 0,
                    cell_offset: 0,
                    cell_count: 2,
                    bbox_min: [-1.0; 3],
                    bbox_max: [1.0; 3],
                },
                SpatialBrick {
                    key: 2,
                    shard_idx: 0,
                    cell_offset: 5,
                    cell_count: 1,
                    bbox_min: [-1.0; 3],
                    bbox_max: [1.0; 3],
                },
            ],
        };
        let merged = region_ranges(&dir, [-2.0; 3], [2.0; 3], u64::MAX);
        assert_eq!(merged, vec![(0, 6 * RECORD_BYTES as u64)]);
        assert!(region_ranges(&dir, [f32::NAN; 3], [2.0; 3], 0).is_empty());
        dir.bricks[1].cell_offset = u64::MAX / 2;
        assert_eq!(
            region_ranges(&dir, [-2.0; 3], [2.0; 3], 0),
            vec![(5 * RECORD_BYTES as u64, 6 * RECORD_BYTES as u64)]
        );

        // NativeCell safety for out-of-range slot, invalid bounds, negative/non-finite h
        let cell = NativeCell {
            pos: [0.0, 0.0, 0.0],
            h: -1.0,
            m: 1.0,
            q: [100; N_SLOTS],
        };
        let bad_slot = PackField {
            name: "bad".into(),
            slot: N_SLOTS + 5,
            kind: "extensive".into(),
            lo: -1.0,
            hi: 1.0,
            vmin: Some(-1.0),
            vmax: Some(1.0),
        };
        assert_eq!(cell.log_value(&bad_slot), None);
        let reversed_bounds = PackField {
            slot: 0,
            lo: 2.0,
            hi: 1.0,
            ..bad_slot.clone()
        };
        assert_eq!(cell.log_value(&reversed_bounds), None);
        assert_eq!(cell.volume_cm3(), 0.0);
        assert!(!cell.touches([-5.0; 3], [5.0; 3]));
        assert!(cells_in_region(&[cell], [0.0; 3], f64::NAN).is_empty());
        assert!(cells_in_region(&[cell], [f64::MAX, 0.0, 0.0], f64::MAX).is_empty());
    }

    #[test]
    fn prolong2_deposit_and_build_brick_reject_invalid_inputs() {
        // prolong2 bounds & NaN slope safety
        assert!(prolong2(&[], 0).is_empty());
        assert!(prolong2(&[1.0; 7], 2).is_empty());
        assert!(prolong2(&[1.0; 8], usize::MAX).is_empty());
        assert!(prolong2(&[1.0; 8], 512).is_empty());
        let p_nan = prolong2(&[f64::INFINITY, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0, 1.0], 2);
        assert_eq!(p_nan.len(), 64);

        // deposit_cube_fast handles n=0, non-finite inputs, and huge h without hanging
        assert!(deposit_cube_fast(&[], 0, true).0.is_empty());
        let bad_and_huge = [
            CubeParticle {
                g: [f64::NAN, 4.0, 4.0],
                h: 1.0,
                num: 1.0,
                den: 1.0,
            },
            CubeParticle {
                g: [4.0, 4.0, 4.0],
                h: -1.0,
                num: 1.0,
                den: 1.0,
            },
            CubeParticle {
                g: [4.0, 4.0, 4.0],
                h: f64::INFINITY,
                num: 1.0,
                den: 1.0,
            },
            CubeParticle {
                g: [4.0, 4.0, 4.0],
                h: 1.0,
                num: f64::NAN,
                den: 1.0,
            },
            CubeParticle {
                g: [4.0, 4.0, 4.0],
                h: 1e6,
                num: 10.0,
                den: 2.0,
            },
        ];
        let (num, den) = deposit_cube_fast(&bad_and_huge, 8, true);
        assert_eq!(num.len(), 512);
        assert!(num.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(den.iter().all(|v| v.is_finite() && *v >= 0.0));

        // Analytic-norm path with h^3 = +inf must short-circuit before the n^3 loop even at n=256
        let overflow_h = [CubeParticle {
            g: [128.0, 128.0, 128.0],
            h: 1e120,
            num: 1.0,
            den: 1.0,
        }];
        let (num256, den256) = deposit_cube_fast(&overflow_h, 256, false);
        assert_eq!(num256.len(), 256 * 256 * 256);
        assert!(den256.is_empty());
        assert!(num256.iter().all(|&v| v == 0.0));

        // Finite analytic-norm path (evals > MAX_FAST_FOOTPRINT_EVALS) deposits directly without w
        let huge_finite = [CubeParticle {
            g: [4.0, 4.0, 4.0],
            h: 200.0,
            num: 10.0,
            den: 2.0,
        }];
        let (num_an, den_an) = deposit_cube_fast(&huge_finite, 8, true);
        assert_eq!(num_an.len(), 512);
        assert!(num_an.iter().any(|&v| v > 0.0) && num_an.iter().all(|v| v.is_finite()));
        assert!(den_an.iter().any(|&v| v > 0.0) && den_an.iter().all(|v| v.is_finite()));

        // deposit_levels validates grid params and skips bad cells
        let go = AtomicBool::new(false);
        assert!(matches!(
            deposit_levels(&[], &|_| (1.0, 1.0), [0.0; 3], 1.0, 0, false, true, &go, None),
            Err(BuildError::BadRequest(_))
        ));
        assert!(matches!(
            deposit_levels(&[], &|_| (1.0, 1.0), [0.0; 3], 0.0, 8, false, true, &go, None),
            Err(BuildError::BadRequest(_))
        ));
        assert!(matches!(
            deposit_levels(
                &[],
                &|_| (1.0, 1.0),
                [f64::NAN, 0.0, 0.0],
                1.0,
                8,
                false,
                true,
                &go,
                None
            ),
            Err(BuildError::BadRequest(_))
        ));
        let bad_cell = NativeCell {
            pos: [0.0, 0.0, 0.0],
            h: f32::NAN,
            m: 1.0,
            q: [100; N_SLOTS],
        };
        let (ln, _) =
            deposit_levels(&[bad_cell], &|_| (1.0, 0.0), [-4.0; 3], 1.0, 8, false, true, &go, None)
                .unwrap();
        assert!(ln.iter().all(|v| *v == 0.0));

        // build_brick rejects corrupt PackMeta variants and handles overflowed 10^lv cleanly
        let (_, base_meta, _, cells) = fixture();
        let base_req = BrickRequest {
            field: "nH".into(),
            weight: None,
            center_kpc: [0.0; 3],
            half_kpc: 5.0,
            n: 8,
            deposition: Some("fast".into()),
        };

        let mut bad_schema = base_meta.clone();
        bad_schema.schema = "wrong-schema/99".into();
        assert!(matches!(
            build_brick(&cells, &bad_schema, &base_req, &go, None),
            Err(BuildError::BadRequest(_))
        ));

        let mut dup_field = base_meta.clone();
        dup_field.fields.push(dup_field.fields[0].clone());
        assert!(matches!(
            build_brick(&cells, &dup_field, &base_req, &go, None),
            Err(BuildError::BadRequest(_))
        ));

        let mut bad_name = base_meta.clone();
        bad_name.fields[0].name = "  ".into();
        assert!(matches!(
            build_brick(&cells, &bad_name, &base_req, &go, None),
            Err(BuildError::BadRequest(_))
        ));

        let mut bad_slot = base_meta.clone();
        bad_slot.fields[0].slot = N_SLOTS;
        assert!(matches!(
            build_brick(&cells, &bad_slot, &base_req, &go, None),
            Err(BuildError::BadRequest(_))
        ));

        let mut bad_kind = base_meta.clone();
        bad_kind.fields[0].kind = "bogus".into();
        assert!(matches!(
            build_brick(&cells, &bad_kind, &base_req, &go, None),
            Err(BuildError::BadRequest(_))
        ));

        let mut bad_vmin_vmax = base_meta.clone();
        bad_vmin_vmax.fields[0].vmin = Some(1.0);
        bad_vmin_vmax.fields[0].vmax = Some(1.0);
        assert!(matches!(
            build_brick(&cells, &bad_vmin_vmax, &base_req, &go, None),
            Err(BuildError::BadRequest(_))
        ));

        let mut overflow_meta = base_meta.clone();
        overflow_meta.fields[0].lo = 1e4;
        overflow_meta.fields[0].hi = 2e4;
        let overflow_brick = build_brick(&cells, &overflow_meta, &base_req, &go, None).unwrap();
        assert!(overflow_brick.field.iter().all(|v| v.is_finite()));
    }
}
