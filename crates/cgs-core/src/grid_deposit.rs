//! 2D maps of recorded grid cells (`docs/MAPS_API.md`, "Grid cells"): every cell is drawn as its own
//! box, never as a round kernel. Which data are grid cells is read from the record sightlines use
//! ([`crate::kernel_ray::GasKernel`]); nothing is inferred from the cell values.
//!
//! A cell adds to a pixel the length of sight inside its box, averaged over the pixel: the mean of
//! the sightlines (`grid_cell_intersection`) through that pixel.
//!
//! - View along the grid axes: the overlap of two rectangles, exact.
//! - Tilted view: the box projects to a hexagon whose depth is linear between the projected edges of
//!   the cube. Its integral over every pixel is exact too ([`GridDeposit::tilted`]).
//! - Sky projection: sampled by sightlines from the observer ([`GridDeposit::sky`]).

use crate::kernel_ray::CellBoxes;
use crate::maps_sky::SkyGrid;
use crate::projections::ProjectionCamera;
use crate::snapshot::GasSnapshot;

/// `FieldMap::deposition` of a map along the grid axes.
pub(crate) const DEPOSIT_ALIGNED: &str = "grid_cells_exact";
/// `FieldMap::deposition` of a tilted view.
pub(crate) const DEPOSIT_TILTED: &str = "grid_cells_tilted";
/// `FieldMap::deposition` of a sky projection.
pub(crate) const DEPOSIT_SKY: &str = "grid_cells_sky";

/// Tilted cells narrower than this many pixels are clipped to the pixels they touch.
const NARROW_PIX: f64 = 0.1;
/// Rays per cell side, at least, on sky maps; a pixel gets at least two by two.
const SKY_RAYS_PER_SIDE: f64 = 4.0;
/// Half thickness, in cell sides, that stands for a depth window of none.
const THIN: f64 = 1e-6;

/// A face whose normal is this close to the picture plane has no projected area.
const EDGE_ON: f64 = 1e-12;

type V3 = [f64; 3];

fn dot(a: V3, b: V3) -> f64 {
    a[0] * b[0] + a[1] * b[1] + a[2] * b[2]
}

/// Pixel grid and depth window of a map, all lengths in kpc.
pub(crate) struct Frame {
    pub camera: ProjectionCamera,
    /// View centre in the snapshot frame, shift included.
    pub center: V3,
    pub period: Option<f64>,
    pub half_x: f64,
    pub half_y: f64,
    /// Half depth, `INFINITY` for everything; on sky maps the largest distance.
    pub half_depth: f64,
    pub pix: f64,
    /// Pixel height; tilted views and sky maps need square pixels.
    pub pix_y: f64,
    pub gx: usize,
    pub gy: usize,
    /// The caller's grid is followed by entries for blocks of [`BLOCK`] by [`BLOCK`] pixels
    /// ([`GridDeposit::block_entries`]). A block over which the depth of a cell is one linear function
    /// is then given there and not pixel by pixel.
    pub with_blocks: bool,
}

/// Rows of a tilted cell longer than this are filled from edge to edge, not pixel by pixel.
const LONG_ROW: usize = 64;

/// Side of a pixel block.
const BLOCK: usize = 8;

impl Frame {
    /// Blocks per row and in all; those cut by the right or upper side of the map are never used.
    fn blocks(&self) -> (usize, usize) {
        let row = self.gx / BLOCK;
        (row, if self.with_blocks { row * (self.gy / BLOCK) } else { 0 })
    }

    /// The block entry pixel `(x, y)` belongs to, and the pixel's place from the middle of the block.
    pub(crate) fn block_of(&self, x: usize, y: usize) -> Option<(usize, [f64; 2])> {
        let (row, n) = self.blocks();
        let from_mid = |v: usize| (v % BLOCK) as f64 + 0.5 - 0.5 * BLOCK as f64;
        (n > 0 && x / BLOCK < row && y / BLOCK < self.gy / BLOCK)
            .then(|| (self.gx * self.gy + y / BLOCK * row + x / BLOCK, [from_mid(x), from_mid(y)]))
    }
}

enum View {
    /// World axis and sign of right, up and line of sight.
    Aligned([(usize, f64); 3]),
    Tilted(Chord),
    Sky(SkyGrid),
}

pub(crate) struct GridDeposit {
    boxes: CellBoxes,
    pub(crate) f: Frame,
    view: View,
    inv_pix: f64,
    /// Pixel edges closer to a face than this [pixels] are that face up to f64 rounding.
    snap_tol: f64,
}

/// Reused buffers of [`GridDeposit::deposit`].
#[derive(Default)]
pub(crate) struct Scratch {
    ax: Vec<f64>,
    row: Vec<f64>,
    /// Per pixel of a row: its own part, and the depth `a + b x` that starts there and runs to the
    /// end of the row.
    parts: Vec<[f64; 3]>,
    /// The pixels of the row with a part.
    touched: Vec<usize>,
    edges: Vec<Edge>,
    /// The edges of a whole cell in pixels, kept while the cells have the same width.
    scaled: Vec<Edge>,
    scaled_width: f64,
    /// Edges that cross a row of blocks: their lowest and highest x there, and their depth.
    band: Vec<(f64, f64, V3)>,
    /// Pixels of the row that were given as blocks.
    open: Vec<std::ops::Range<usize>>,
}

/// The grid axis `v` runs along, with its sign.
fn grid_axis(v: V3) -> Option<(usize, f64)> {
    let k = (0..3).find(|&k| (v[k].abs() - 1.0).abs() < 1e-12)?;
    (0..3).all(|j| j == k || v[j].abs() < 1e-12).then(|| (k, v[k].signum()))
}

impl GridDeposit {
    pub(crate) fn new(boxes: CellBoxes, f: Frame, sky: bool) -> Self {
        let cam = f.camera;
        let view = if sky {
            View::Sky(SkyGrid::new(f.gx, f.gy))
        } else if let [Some(r), Some(u), Some(l)] = [cam.right, cam.up, cam.los].map(grid_axis) {
            View::Aligned([r, u, l])
        } else {
            View::Tilted(Chord::new(&cam))
        };
        let inv_pix = 1.0 / f.pix;
        let reach = f.center.iter().fold(0.0_f64, |m, c| m.max(c.abs())) + f.half_x.max(f.half_y);
        let snap_tol = (16.0 * f64::EPSILON * reach * inv_pix.max(1.0 / f.pix_y)).min(1e-6);
        Self { boxes, f, view, inv_pix, snap_tol }
    }

    pub(crate) fn name(&self) -> &'static str {
        match self.view {
            View::Aligned(_) => DEPOSIT_ALIGNED,
            View::Tilted(_) => DEPOSIT_TILTED,
            View::Sky(_) => DEPOSIT_SKY,
        }
    }

    /// Entries the caller's grid needs after its pixels: the share in the middle of each block and, in
    /// tilted views, then its change per pixel along x of each block, then along y.
    pub(crate) fn block_entries(&self) -> usize {
        self.f.blocks().1 * if self.has_slopes() { 3 } else { 1 }
    }

    pub(crate) fn has_slopes(&self) -> bool {
        matches!(self.view, View::Tilted(_))
    }

    /// Share of a pixel `d` from the middle of the block with entry `q`, from the caller's grid.
    pub(crate) fn block_share(&self, grid: &[f64], q: usize, d: [f64; 2]) -> f64 {
        let n = self.f.blocks().1;
        grid[q] + if self.has_slopes() { grid[q + n] * d[0] + grid[q + 2 * n] * d[1] } else { 0.0 }
    }

    /// Give the blocks of block row `by` over which the depth of a tilted cell is one linear function,
    /// and note their pixels in `s.open`. Edges are relative to the cell centre `(cx, cy)` in pixels.
    fn open_blocks(&self, by: usize, (cx, cy): (f64, f64), (noise, scale): (f64, f64), windowed: bool, s: &mut Scratch, row: &mut impl FnMut(usize, &[f64])) {
        let (per_row, count) = self.f.blocks();
        let y0 = (by * BLOCK) as f64 - cy;
        let y1 = y0 + BLOCK as f64;
        s.band.clear();
        for e in if windowed { &s.edges } else { &s.scaled } {
            if e.y0 >= y1 || e.y1 <= y0 {
                continue;
            }
            // a corner of the cell: an edge along the row, which is not in the list, may start here
            if e.y0 > y0 || e.y1 < y1 {
                return;
            }
            let (a, b) = (e.x0 + (y0 - e.y0) * e.dxdy, e.x0 + (y1 - e.y0) * e.dxdy);
            s.band.push((a.min(b), a.max(b), e.f));
        }
        s.band.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
        let (mut right, mut f) = (f64::INFINITY, [0.0; 3]);
        for &(lo, hi, g) in &s.band {
            let first = ((right + cx) / BLOCK as f64).ceil().max(0.0) as usize;
            let end = (((lo + cx) / BLOCK as f64).floor().max(0.0) as usize).min(per_row);
            let at = |b: usize| f[0] + f[1] * ((b * BLOCK) as f64 + 0.5 * BLOCK as f64 - cx) + f[2] * (y0 + 0.5 * BLOCK as f64);
            if first < end && at(first).max(at(end - 1)) > noise {
                let to = self.f.gx * self.f.gy + by * per_row + first;
                s.row.clear();
                s.row.extend((first..end).map(|b| at(b) * scale));
                row(to, &s.row);
                for (k, slope) in [f[1], f[2]].into_iter().enumerate() {
                    s.row.fill(slope * scale);
                    row(to + (k + 1) * count, &s.row);
                }
                s.open.push(first * BLOCK..end * BLOCK);
            }
            right = if right == f64::INFINITY { hi } else { right.max(hi) };
            (0..3).for_each(|k| f[k] += g[k]);
        }
    }

    /// Call `row(first pixel, shares)` for every pixel row cell `i` reaches. A share is the part of
    /// the cell's volume in front of the pixel, so a cell inside the view sums to 1; on sky maps it
    /// is the part per solid angle, for a cell `dist` kpc from the observer. Returns whether the cell reaches the map.
    pub(crate) fn deposit(&self, snap: &GasSnapshot, i: usize, dist: f64, s: &mut Scratch, mut row: impl FnMut(usize, &[f64])) -> bool {
        let Some((side, lo, hi)) = self.boxes.map_box(snap, i) else {
            return false;
        };
        let c = self.f.center;
        let (mut lo, mut hi): (V3, V3) = ([0, 1, 2].map(|a| lo[a] - c[a]), [0, 1, 2].map(|a| hi[a] - c[a]));
        if let Some(l) = self.f.period {
            for a in 0..3 {
                let image = (0.5 * (lo[a] + hi[a]) / l + 0.5).floor() * l;
                lo[a] -= image;
                hi[a] -= image;
            }
        }
        match &self.view {
            View::Aligned(axes) => self.aligned(axes, side, lo, hi, s, &mut row),
            View::Tilted(chord) => {
                let mid: V3 = [0, 1, 2].map(|a| 0.5 * (lo[a] + hi[a]));
                let cam = &self.f.camera;
                self.tilted(chord, side, [dot(mid, cam.right), dot(mid, cam.up), dot(mid, cam.los)], s, &mut row)
            }
            View::Sky(grid) => self.sky(grid, side, dist, [lo, hi], s, &mut row),
        }
    }

    /// Length of the line-of-sight range `[lo, hi]` inside the depth window over the cell side. A
    /// window of no thickness takes the cells its plane cuts, each with its whole face.
    fn depth_share(&self, side: f64, lo: f64, hi: f64) -> f64 {
        let h = self.f.half_depth;
        if h > 0.0 {
            (hi.min(h) - lo.max(-h)).max(0.0) / side
        } else if lo <= 0.0 && 0.0 < hi {
            self.f.pix / side
        } else {
            0.0
        }
    }

    fn aligned(&self, axes: &[(usize, f64); 3], side: f64, lo: V3, hi: V3, s: &mut Scratch, row: &mut impl FnMut(usize, &[f64])) -> bool {
        let range = |(k, sign): (usize, f64)| if sign > 0.0 { (lo[k], hi[k]) } else { (-hi[k], -lo[k]) };
        let (d0, d1) = range(axes[2]);
        let depth = match self.f.period {
            _ if self.f.half_depth == f64::INFINITY => 1.0,
            Some(l) if self.f.half_depth >= 0.5 * l => 1.0,
            Some(l) => [-l, 0.0, l].iter().map(|s| self.depth_share(side, d0 + s, d1 + s)).sum(),
            None => self.depth_share(side, d0, d1),
        };
        if depth <= 0.0 {
            return false;
        }
        let snap_to_edge = |x: f64| if (x - x.round()).abs() < self.snap_tol { x.round() } else { x };
        let inv_y = 1.0 / self.f.pix_y;
        let (width_x, width_y) = (side * self.inv_pix, side * inv_y);
        // A cell cut by the face of a periodic box is in the view on both sides of it.
        let pieces = |(a, b): (f64, f64), half: f64, inv: f64| -> [(f64, f64); 2] {
            let px = |v: f64| snap_to_edge((v + half) * inv);
            match self.f.period {
                Some(l) if b > 0.5 * l => [(px(a), px(0.5 * l)), (px(-0.5 * l), px(b - l))],
                Some(l) if a < -0.5 * l => [(px(-0.5 * l), px(b)), (px(a + l), px(0.5 * l))],
                _ => [(px(a), px(b)), (0.0, 0.0)],
            }
        };
        let span = |(a, b): (f64, f64), n: usize| (a.max(0.0).floor() as usize)..(b.min(n as f64).ceil().max(0.0) as usize);
        let overlap = |(a, b): (f64, f64), p: usize| (b.min((p + 1) as f64) - a.max(p as f64)).max(0.0);
        let (gx, gy) = (self.f.gx, self.f.gy);
        let mut hit = false;
        for x in pieces(range(axes[0]), self.f.half_x, self.inv_pix) {
            let xs = span(x, gx);
            if xs.is_empty() || x.1 <= x.0 {
                continue;
            }
            s.ax.clear();
            s.ax.extend(xs.clone().map(|p| overlap(x, p) / width_x));
            let inside = |(a, b): (f64, f64), n: usize| (a.max(0.0).ceil() as usize).div_ceil(BLOCK)..(b.min(n as f64) as usize) / BLOCK;
            let bx = if self.f.with_blocks { inside(x, gx) } else { 0..0 };
            for y in pieces(range(axes[1]), self.f.half_y, inv_y) {
                let by = if bx.is_empty() { 0..0 } else { inside(y, gy) };
                if !by.is_empty() {
                    s.row.clear();
                    s.row.resize(bx.len(), depth / (width_x * width_y));
                    let per_row = self.f.blocks().0;
                    by.clone().for_each(|b| row(gx * gy + b * per_row + bx.start, &s.row));
                }
                for iy in span(y, gy) {
                    let wy = overlap(y, iy) / width_y * depth;
                    if wy <= 0.0 {
                        continue;
                    }
                    s.row.clear();
                    s.row.extend(s.ax.iter().map(|w| w * wy));
                    let first = iy * gx + xs.start;
                    if by.contains(&(iy / BLOCK)) {
                        row(first, &s.row[..bx.start * BLOCK - xs.start]);
                        row(iy * gx + bx.end * BLOCK, &s.row[bx.end * BLOCK - xs.start..]);
                    } else {
                        row(first, &s.row);
                    }
                    hit = true;
                }
            }
        }
        hit
    }

    /// The depth of the box over the picture plane is linear between its projected edges, so along a
    /// pixel row each edge adds an exact part to the pixels it crosses and a linear run to all pixels
    /// on its right. `mid` is the cell centre along right, up and line of sight.
    fn tilted(&self, chord: &Chord, side: f64, mid: V3, s: &mut Scratch, row: &mut impl FnMut(usize, &[f64])) -> bool {
        let f = &self.f;
        let ext = chord.half.map(|h| h * side);
        if mid[2].abs() - ext[2] >= f.half_depth.max(f64::MIN_POSITIVE) {
            return false;
        }
        let (cx, cy) = ((mid[0] + f.half_x) * self.inv_pix, (mid[1] + f.half_y) * self.inv_pix);
        let (hx, hy) = (ext[0] * self.inv_pix, ext[1] * self.inv_pix);
        let span = |c: f64, h: f64, n: usize| ((c - h).max(0.0).floor() as usize)..((c + h).min(n as f64).ceil().max(0.0) as usize);
        let (xs, ys) = (span(cx, hx, f.gx), span(cy, hy, f.gy));
        if xs.is_empty() || ys.is_empty() {
            return false;
        }
        let width = side * self.inv_pix;
        // depth window about the cell centre, in cell sides; a window of no thickness is a thin one
        let cut = mid[2].abs() + ext[2] > f.half_depth;
        let h = f.half_depth / side;
        let (h, scale) = if h > 0.0 { (h, 1.0) } else { (THIN, f.pix / side / (2.0 * THIN)) };
        let window = cut.then(|| [-mid[2] / side - h, -mid[2] / side + h]);
        if !cut && xs.len() == 1 && ys.len() == 1 && cx - hx >= 0.0 && cy - hy >= 0.0 && cx + hx <= f.gx as f64 && cy + hy <= f.gy as f64 {
            row(ys.start * f.gx + xs.start, &[1.0]);
            return true;
        }
        // what rounding leaves of a pixel the cell does not reach
        let noise = 1e-14 / (width * width) * (1.0 / width).max(1.0);
        let clean = |v: f64| if v > noise { v * scale } else { 0.0 };
        let mut hit = false;
        let mut emit = |iy: usize, shares: &[f64], open: &[std::ops::Range<usize>], row: &mut dyn FnMut(usize, &[f64])| {
            let mut from = xs.start;
            for r in open.iter().cloned().chain(std::iter::once(xs.end..xs.end)) {
                let part = &shares[from - xs.start..r.start - xs.start];
                if part.iter().any(|v| *v > 0.0) {
                    row(iy * f.gx + from, part);
                    hit = true;
                }
                hit |= !r.is_empty();
                from = r.end;
            }
        };
        if !chord.steep || width < NARROW_PIX {
            // Rounding would show in the runs: clip the box to every pixel instead.
            let step = 1.0 / width;
            for iy in ys {
                let y = (iy as f64 - cy) * step;
                s.row.clear();
                s.row.extend(xs.clone().map(|ix| {
                    let x = (ix as f64 - cx) * step;
                    clean(chord.volume([x, x + step, y, y + step], window))
                }));
                emit(iy, &s.row, &[], row);
            }
            return hit;
        }
        let to_pixels = |e: &Edge| Edge {
            x0: e.x0 * width,
            y0: e.y0 * width,
            x1: e.x1 * width,
            y1: e.y1 * width,
            dxdy: e.dxdy,
            dydx: e.dydx,
            f: [e.f[0] / (width * width), e.f[1] / (width * width * width), e.f[2] / (width * width * width)],
        };
        if window.is_some() {
            chord.edges(window, &mut s.edges);
            s.edges.iter_mut().for_each(|e| *e = to_pixels(e));
        } else if s.scaled_width != width {
            s.scaled.clear();
            s.scaled.extend(chord.edges.iter().map(to_pixels));
            s.scaled_width = width;
        }
        let n = xs.len();
        // pixel edges relative to the cell centre
        let left = xs.start as f64 - cx;
        s.parts.clear();
        s.parts.resize(n + 1, [0.0; 3]);
        s.open.clear();
        for iy in ys.clone() {
            if f.with_blocks && n > LONG_ROW && (iy % BLOCK == 0 || iy == ys.start) {
                s.open.clear();
                if iy % BLOCK == 0 && iy + BLOCK <= ys.end {
                    self.open_blocks(iy / BLOCK, (cx, cy), (noise, scale), window.is_some(), s, row);
                }
            }
            let edges = if window.is_some() { &s.edges } else { &s.scaled };
            let (r0, r1) = (iy as f64 - cy, (iy + 1) as f64 - cy);
            for e in edges {
                let (ya, yb) = (e.y0.max(r0), e.y1.min(r1));
                if yb <= ya {
                    continue;
                }
                let (xa, xb) = (e.x0 + (ya - e.y0) * e.dxdy, e.x0 + (yb - e.y0) * e.dxdy);
                let [a, b, c] = e.f;
                // from the lower to the higher x: (x, y) at both ends
                let ((mut x, mut y), q) = if xa <= xb { ((xa, ya), (xb, yb)) } else { ((xb, yb), (xa, ya)) };
                let (px, py) = (x, y);
                let y_at = |x: f64| (py + (x - px) * e.dydx).clamp(ya, yb);
                let run = |to: &mut [f64; 3], ya: f64, yb: f64| {
                    let dy = (yb - ya).abs();
                    to[1] += dy * (a + c * 0.5 * (ya + yb));
                    to[2] += dy * b;
                };
                if x < left {
                    // left of the view: all of the row's pixels are on the right of this part
                    let to = if q.0 <= left { q.1 } else { y_at(left) };
                    s.touched.push(0);
                    run(&mut s.parts[0], y, to);
                    if q.0 <= left {
                        continue;
                    }
                    (x, y) = (left, to);
                }
                let mut k = (x - left) as usize;
                while k < n {
                    if n > LONG_ROW {
                        s.touched.push(k);
                    }
                    let end = left + (k + 1) as f64;
                    let last = q.0 <= end;
                    let (x2, y2) = if last { q } else { (end, y_at(end)) };
                    // Depth times the distance to the right side of pixel k, along the edge: the
                    // integral of a product of two linear functions.
                    let (xm, ym, dx, dy) = (0.5 * (x + x2), 0.5 * (y + y2), x2 - x, y2 - y);
                    let mid = (end - xm) * (a + c * ym + 0.5 * b * (end + xm));
                    s.parts[k][0] += dy.abs() * (mid - dx * (c * dy + 0.5 * b * dx) / 12.0);
                    run(&mut s.parts[k + 1], y, y2);
                    if last {
                        break;
                    }
                    (x, y, k) = (x2, y2, k + 1);
                }
            }
            let (mut a, mut b) = (0.0, 0.0);
            s.row.clear();
            if n <= LONG_ROW {
                s.row.extend(s.parts[..n].iter().enumerate().map(|(k, r)| {
                    (a, b) = (a + r[1], b + r[2]);
                    clean(r[0] + a + b * (left + k as f64 + 0.5))
                }));
                s.parts[..n].fill([0.0; 3]);
            } else {
                // Between two edges the depth is one linear function of the pixel. The run an edge
                // starts lies one pixel on.
                s.touched.sort_unstable();
                for k in s.touched.iter().flat_map(|&k| [k, k + 1]).filter(|&k| k < n) {
                    if k >= s.row.len() {
                        s.row.extend((s.row.len()..k).map(|p| clean(a + b * (left + p as f64 + 0.5))));
                        let r = std::mem::take(&mut s.parts[k]);
                        (a, b) = (a + r[1], b + r[2]);
                        s.row.push(clean(r[0] + a + b * (left + k as f64 + 0.5)));
                    }
                }
                s.row.extend((s.row.len()..n).map(|p| clean(a + b * (left + p as f64 + 0.5))));
            }
            s.touched.clear();
            s.parts[n] = [0.0; 3];
            emit(iy, &s.row, &s.open, row);
        }
        hit
    }

    /// `lo` and `hi` are the corners relative to the observer.
    fn sky(&self, grid: &SkyGrid, side: f64, dist: f64, [lo, hi]: [V3; 2], s: &mut Scratch, row: &mut impl FnMut(usize, &[f64])) -> bool {
        use std::f64::consts::{FRAC_PI_2, PI};
        let cam = &self.f.camera;
        let mid: V3 = [0, 1, 2].map(|a| 0.5 * (lo[a] + hi[a]));
        let r = dot(mid, mid).sqrt();
        let h = 0.75_f64.sqrt() * side;
        if r - h >= self.f.half_depth {
            return false;
        }
        let (nx, ny) = (grid.nx, grid.ny);
        let (dlon, dlat) = (2.0 * PI / nx as f64, PI / ny as f64);
        let (lon0, lat0) = (dot(mid, cam.right).atan2(dot(mid, cam.los)), (dot(mid, cam.up) / r.max(1e-300)).clamp(-1.0, 1.0).asin());
        let reach = if r > h { (h / r).asin() } else { PI };
        // Rays per pixel in latitude and longitude; toward a pole pixels are narrow in longitude.
        let per_side = SKY_RAYS_PER_SIDE * r / side;
        let cos_max = if lat0.abs() <= reach { 1.0 } else { (lat0.abs() - reach).cos() };
        let ny_ray = (per_side * dlat).ceil().max(2.0) as usize;
        let nx_ray = (per_side * dlon * cos_max).ceil().max(2.0) as usize;
        let (slon, slat) = (dlon / nx_ray as f64, dlat / ny_ray as f64);
        let to_row = |lat: f64| ((lat + FRAC_PI_2) / slat).floor().clamp(0.0, (ny * ny_ray - 1) as f64) as usize;
        let rays_y = to_row(lat0 - reach)..=to_row(lat0 + reach);
        let all = (nx * nx_ray) as i64;
        // the longitudes of a cap that does not hold a pole
        let rays_x = if lat0.abs() + reach < FRAC_PI_2 - 1e-9 {
            let dl = (reach.sin() / lat0.cos()).min(1.0).asin();
            let (a, b) = (((lon0 - dl + PI) / slon).floor() as i64, ((lon0 + dl + PI) / slon).floor() as i64);
            if b - a + 1 >= all { 0..=all - 1 } else { a..=b }
        } else {
            0..=all - 1
        };
        let rows = rays_y.start() / ny_ray..=rays_y.end() / ny_ray;
        let col = |x: i64| x.div_euclid(nx_ray as i64);
        let cols = col(*rays_x.start())..=col(*rays_x.end());
        let whole = r + h <= self.f.half_depth && r > 2.0 * side;
        // total share: the cell's volume over distance squared against the squared distance of its centre
        let total = 1.0 + side * side / (12.0 * r * r);
        if whole && rows.start() == rows.end() && cols.start() == cols.end() {
            let p = rows.start() * nx + cols.start().rem_euclid(nx as i64) as usize;
            row(p, &[total / grid.pixel_solid_angle(*rows.start())]);
            return true;
        }
        let share = dist * dist / (side * side * side * (nx_ray * ny_ray) as f64);
        let width = (cols.end() - cols.start() + 1) as usize;
        s.ax.clear();
        for x in rays_x.clone() {
            let (sin, cos) = (-PI + (x as f64 + 0.5) * slon).sin_cos();
            s.ax.extend([sin, cos]);
        }
        s.row.clear();
        s.row.resize(width * (rows.end() - rows.start() + 1), 0.0);
        for y in rays_y {
            let start = (y / ny_ray - rows.start()) * width;
            let (sl, cl) = (-FRAC_PI_2 + (y as f64 + 0.5) * slat).sin_cos();
            for (x, sc) in rays_x.clone().zip(s.ax.as_chunks::<2>().0) {
                let d: V3 = [0, 1, 2].map(|a| cl * (sc[1] * cam.los[a] + sc[0] * cam.right[a]) + sl * cam.up[a]);
                let (mut t0, mut t1) = (0.0_f64, self.f.half_depth);
                for a in 0..3 {
                    if d[a] == 0.0 {
                        if lo[a] > 0.0 || hi[a] <= 0.0 {
                            t1 = 0.0;
                        }
                        continue;
                    }
                    let inv = 1.0 / d[a];
                    let (p, q) = (lo[a] * inv, hi[a] * inv);
                    t0 = t0.max(p.min(q));
                    t1 = t1.min(p.max(q));
                }
                if t1 > t0 {
                    s.row[start + (col(x) - cols.start()) as usize] += (t1 - t0) * share;
                }
            }
        }
        let sum: f64 = rows.clone().zip(s.row.chunks(width)).map(|(iy, r)| r.iter().sum::<f64>() * grid.pixel_solid_angle(iy)).sum();
        if sum <= 0.0 {
            return false;
        }
        // A cell narrower than a few pixels is short of rays: keep its total.
        if whole && nx_ray * ny_ray > 4 {
            s.row.iter_mut().for_each(|v| *v *= total / sum);
        }
        let first = cols.start().rem_euclid(nx as i64) as usize;
        let head = (nx - first).min(width);
        for (iy, r) in rows.zip(s.row.chunks(width)) {
            row(iy * nx + first, &r[..head]);
            if head < width {
                row(iy * nx, &r[head..]);
            }
        }
        true
    }
}

/// The unit cube about the origin in a tilted camera frame: `(right, up, los)` coordinates.
struct Chord {
    cam: ProjectionCamera,
    /// Half extents along right, up and line of sight.
    half: V3,
    /// Edges of the whole cube, those of its two faces merged.
    edges: Vec<Edge>,
    /// No face is so nearly edge-on that its depth function loses digits.
    steep: bool,
}

/// Projected edge from `(x0, y0)` up to `(x1, y1)`: the depth `f[0] + f[1] x + f[2] y` is added on
/// its right.
#[derive(Clone, Copy)]
struct Edge {
    x0: f64,
    y0: f64,
    x1: f64,
    y1: f64,
    /// Its slope, and the slope's inverse.
    dxdy: f64,
    dydx: f64,
    f: V3,
}

impl Chord {
    fn new(cam: &ProjectionCamera) -> Self {
        let ext = |v: V3| 0.5 * (v[0].abs() + v[1].abs() + v[2].abs());
        let mut chord = Self { cam: *cam, half: [ext(cam.right), ext(cam.up), ext(cam.los)], edges: Vec::new(), steep: cam.los.iter().all(|l| l.abs() < EDGE_ON || l.abs() > 1e-5) };
        let mut all = Vec::new();
        chord.edges(None, &mut all);
        for e in all {
            match chord.edges.iter_mut().find(|o| (o.x0, o.y0, o.x1, o.y1) == (e.x0, e.y0, e.x1, e.y1)) {
                Some(o) => (0..3).for_each(|k| o.f[k] += e.f[k]),
                None => chord.edges.push(e),
            }
        }
        chord
    }

    /// The six faces, the far ones positive: the depth between two faces is their sum. `at` gives
    /// `(right, up, depth)`.
    fn faces_of_cube(&self) -> impl Iterator<Item = (usize, f64, Polygon)> + '_ {
        (0..3).filter(|&k| self.cam.los[k].abs() >= EDGE_ON).flat_map(move |k| {
            [1.0, -1.0].map(|sign| {
                let at = |i: f64, j: f64| {
                    let mut p = [0.0; 3];
                    (p[k], p[(k + 1) % 3], p[(k + 2) % 3]) = (0.5 * sign * self.cam.los[k].signum(), i, j);
                    [dot(p, self.cam.right), dot(p, self.cam.up), dot(p, self.cam.los)]
                };
                (k, sign, Polygon::new([at(-0.5, -0.5), at(0.5, -0.5), at(0.5, 0.5), at(-0.5, 0.5)]))
            })
        })
    }

    /// Edges of the cube, or of its part between the two depths of `window`.
    fn edges(&self, window: Option<[f64; 2]>, out: &mut Vec<Edge>) {
        out.clear();
        for (k, sign, face) in self.faces_of_cube() {
            let l = self.cam.los[k];
            // depth of the face's plane at (x, y)
            let plane = [0.5 * sign / l.abs(), -self.cam.right[k] / l, -self.cam.up[k] / l];
            let mut add = |p: Polygon, f: V3| {
                let turn = p.turn();
                for i in 0..p.n {
                    let (a, b) = (p.p[i], p.p[(i + 1) % p.n]);
                    // going up the depth starts on the left side of the polygon, which is on the right
                    // of an edge that goes down in a counter-clockwise turn
                    let s = if b[1] > a[1] { -turn * sign } else { turn * sign };
                    let (a, b) = if b[1] > a[1] { (a, b) } else { (b, a) };
                    if b[1] > a[1] {
                        let dxdy = (b[0] - a[0]) / (b[1] - a[1]);
                        out.push(Edge { x0: a[0], y0: a[1], x1: b[0], y1: b[1], dxdy, dydx: 1.0 / dxdy, f: f.map(|v| v * s) });
                    }
                }
            };
            match window {
                None => add(face, plane),
                Some([lo, hi]) => {
                    // Far and near faces cover the same hexagon, so depths may count from any level:
                    // from the side of the window that cuts, where the part beyond it adds nothing.
                    let base = if lo > -self.half[2] { lo } else { hi };
                    let (below, above) = face.p[..4].iter().fold((false, false), |m, p| (m.0 || p[2] < lo, m.1 || p[2] > hi));
                    let mut part = face;
                    if below {
                        part = part.clip(2, lo, 1.0);
                    }
                    if above {
                        if base == lo {
                            add(part.clip(2, hi, 1.0), [hi - base, 0.0, 0.0]);
                        }
                        part = part.clip(2, hi, -1.0);
                    }
                    add(part, [plane[0] - base, plane[1], plane[2]]);
                }
            }
        }
    }

    /// Where the line of sight at `(x, y)` enters and leaves the cube, and the two faces.
    fn faces(&self, x: f64, y: f64) -> Option<(f64, f64, usize, usize)> {
        let (mut a, mut b, mut fa, mut fb) = (f64::NEG_INFINITY, f64::INFINITY, 0, 0);
        for k in 0..3 {
            let p = x * self.cam.right[k] + y * self.cam.up[k];
            let l = self.cam.los[k];
            if l.abs() < EDGE_ON {
                if p.abs() >= 0.5 {
                    return None;
                }
                continue;
            }
            let (t, h) = (-p / l, 0.5 / l.abs());
            if t - h > a {
                (a, fa) = (t - h, k);
            }
            if t + h < b {
                (b, fb) = (t + h, k);
            }
        }
        (b > a).then_some((a, b, fa, fb))
    }

    /// Volume of the cube in front of the rectangle `[x0, x1] x [y0, y1]`, exact, and only between the
    /// two depths of `window` where one is given.
    fn volume(&self, r: [f64; 4], window: Option<[f64; 2]>) -> f64 {
        let [x0, x1, y0, y1] = r;
        // The depth of either end is linear where one face, or one side of the window, bounds it, and
        // the region where both ends keep theirs is convex: four like corners make the whole
        // rectangle linear. Not so where both ends lie beyond the same side of the window.
        let ends = |x: f64, y: f64| {
            let (mut a, mut b, mut fa, mut fb) = self.faces(x, y)?;
            if let Some([lo, hi]) = window {
                (a, fa) = if a < lo { (lo, 3) } else if a > hi { (hi, 4) } else { (a, fa) };
                (b, fb) = if b < lo { (lo, 3) } else if b > hi { (hi, 4) } else { (b, fb) };
            }
            Some((b - a, (fa, fb)))
        };
        let corners = [(x0, y0), (x1, y0), (x0, y1), (x1, y1)].map(|(x, y)| ends(x, y));
        if let [Some(p), Some(q), Some(s), Some(t)] = corners {
            if p.1 == q.1 && p.1 == s.1 && p.1 == t.1 && (p.1.0 != p.1.1 || p.1.0 < 3) {
                return 0.25 * (p.0 + q.0 + s.0 + t.0) * (x1 - x0) * (y1 - y0);
            }
        }
        // Volume = depth integrated over the three far faces minus over the three near ones.
        let mut v = 0.0;
        // the rectangle's sides that cut the cube
        let sides = [(0, x0, 1.0), (0, x1, -1.0), (1, y0, 1.0), (1, y1, -1.0)];
        let sides = sides.iter().filter(|(axis, bound, keep)| bound * keep > -self.half[*axis]);
        for (_, sign, mut poly) in self.faces_of_cube() {
            for &(axis, bound, keep) in sides.clone() {
                poly = poly.clip(axis, bound, keep);
            }
            v += sign
                * match window {
                    None => poly.moments().1,
                    Some([lo, hi]) => {
                        lo * poly.clip(2, lo, -1.0).moments().0
                            + poly.clip(2, lo, 1.0).clip(2, hi, -1.0).moments().1
                            + hi * poly.clip(2, hi, 1.0).moments().0
                    }
                };
        }
        v.max(0.0)
    }
}

/// A convex polygon in a plane: a square cut by at most six planes.
#[derive(Clone, Copy)]
struct Polygon {
    n: usize,
    p: [V3; 11],
}

impl Polygon {
    fn new(q: [V3; 4]) -> Self {
        let mut p = [[0.0; 3]; 11];
        p[..4].copy_from_slice(&q);
        Self { n: 4, p }
    }

    /// The part where `keep * (p[axis] - bound) >= 0`.
    fn clip(&self, axis: usize, bound: f64, keep: f64) -> Self {
        let mut out = Self { n: 0, p: [[0.0; 3]; 11] };
        for i in 0..self.n {
            let (p, q) = (self.p[i], self.p[(i + 1) % self.n]);
            let (dp, dq) = (keep * (p[axis] - bound), keep * (q[axis] - bound));
            if dp >= 0.0 && out.n < 11 {
                out.p[out.n] = p;
                out.n += 1;
            }
            if ((dp > 0.0 && dq < 0.0) || (dp < 0.0 && dq > 0.0)) && out.n < 11 {
                let t = dp / (dp - dq);
                let mut m: V3 = [0, 1, 2].map(|k| p[k] + t * (q[k] - p[k]));
                m[axis] = bound;
                out.p[out.n] = m;
                out.n += 1;
            }
        }
        out
    }

    /// 1 when the projected corners turn counter-clockwise, else -1.
    fn turn(&self) -> f64 {
        let a = self.p[0];
        (1..self.n.max(2) - 1)
            .map(|i| (self.p[i][0] - a[0]) * (self.p[i + 1][1] - a[1]) - (self.p[i][1] - a[1]) * (self.p[i + 1][0] - a[0]))
            .sum::<f64>()
            .signum()
    }

    /// Projected area, and the integral of the third coordinate over it.
    fn moments(&self) -> (f64, f64) {
        let a = self.p[0];
        (1..self.n.max(2) - 1).fold((0.0, 0.0), |m, i| {
            let (b, c) = (self.p[i], self.p[i + 1]);
            let area = 0.5 * ((b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])).abs();
            (m.0 + area, m.1 + area * (a[2] + b[2] + c[2]) / 3.0)
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::kernel_ray::{CellLattice, GasKernel, KernelRadius, SmoothingKernel};
    use crate::maps::*;
    use crate::maps_sky::Projection;
    use crate::maps_support::SupportRule;
    use crate::raycast::{RaySpec, SpatialIndex};
    use crate::sph_deposit::{Deposition, SphKernel};
    use crate::volume::VolumeField;

    const KPC_CM: f64 = 3.0856775814913673e21;

    struct Lcg(u64);
    impl Lcg {
        fn next(&mut self) -> f64 {
            self.0 = self.0.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            (self.0 >> 11) as f64 / (1u64 << 53) as f64
        }
    }

    /// Leaf cells `(lower corner, side)`: `m^3` roots of side `dx` from `lo`, each split with
    /// probability `split`, up to three times.
    fn octree(m: usize, dx: f64, lo: V3, split: f64, seed: u64) -> Vec<(V3, f64)> {
        let mut r = Lcg(seed);
        let mut todo: Vec<(V3, f64, u32)> =
            (0..m * m * m).map(|i| ([i % m, i / m % m, i / (m * m)], dx, 0)).map(|(k, d, l)| ([0, 1, 2].map(|a| lo[a] + k[a] as f64 * dx), d, l)).collect();
        let mut out = Vec::new();
        while let Some((c, side, level)) = todo.pop() {
            if level < 3 && r.next() < split {
                let h = 0.5 * side;
                todo.extend((0..8).map(|k| ([c[0] + (k & 1) as f64 * h, c[1] + (k >> 1 & 1) as f64 * h, c[2] + (k >> 2) as f64 * h], h, level + 1)));
            } else {
                out.push((c, side));
            }
        }
        out
    }

    /// The cells as a reader stores them, with density `nh(cell number)`.
    fn snapshot(cells: &[(V3, f64)], origin: V3, unit: f64, nh: impl Fn(usize) -> f32) -> GasSnapshot {
        let mut s = crate::bricked::tests::cloud(cells.len());
        s.meta.vsys_kms = None;
        s.meta.center_kpc = [0.0; 3];
        for (i, (c, side)) in cells.iter().enumerate() {
            (s.x_kpc[i], s.y_kpc[i], s.z_kpc[i]) = ((c[0] + 0.5 * side) as f32, (c[1] + 0.5 * side) as f32, (c[2] + 0.5 * side) as f32);
            s.hsml_kpc[i] = *side as f32;
            s.nh_cm3[i] = nh(i);
            let rho = nh(i) as f64 * crate::xray::M_P_G / s.cell_x_h(i);
            s.mass_msun[i] = (rho * side.powi(3) * crate::xray::KPC3_TO_CM3 / crate::xray::MSUN_G) as f32;
        }
        s.meta.gas_kernel = Some(GasKernel {
            code: "test".into(),
            kernel: SmoothingKernel::Cube,
            radius: KernelRadius::CellSide,
            neighbour_number: None,
            sampling_factor: 1.0,
            lattice: Some(CellLattice::At { origin_kpc: origin, unit_kpc: unit }),
            source: "test".into(),
        });
        s
    }

    fn face() -> ProjectionCamera {
        ProjectionCamera { right: [1.0, 0.0, 0.0], up: [0.0, 1.0, 0.0], los: [0.0, 0.0, 1.0], view_label: "face" }
    }

    fn frame(camera: ProjectionCamera, center: V3, half: f64, n: usize) -> Frame {
        let pix = 2.0 * half / n as f64;
        Frame { camera, center, period: None, half_x: half, half_y: half, half_depth: f64::INFINITY, pix, pix_y: pix, gx: n, gy: n, with_blocks: true }
    }

    /// `sum n V share / pixel area` in f64: density times path [cm^-3 kpc].
    fn column(s: &GasSnapshot, mut f: Frame, sky: bool) -> Vec<f64> {
        f.with_blocks &= !sky;
        let boxes = CellBoxes::of(s).unwrap();
        let (n, area) = (f.gx * f.gy, f.pix * f.pix);
        let c = f.center;
        let grid = GridDeposit::new(boxes.clone(), f, sky);
        let mut out = vec![0.0; n + grid.block_entries()];
        let mut buf = Scratch::default();
        for i in 0..s.len() {
            let r = [s.x_kpc[i] as f64 - c[0], s.y_kpc[i] as f64 - c[1], s.z_kpc[i] as f64 - c[2]];
            let dist = dot(r, r).sqrt().max(1e-9);
            let w = s.nh_cm3[i] as f64 * boxes.side(s, i).unwrap().powi(3) / if sky { dist * dist } else { area };
            grid.deposit(s, i, dist, &mut buf, |p, shares| out[p..p + shares.len()].iter_mut().zip(shares).for_each(|(o, f)| *o += w * f));
        }
        for p in 0..n {
            if let Some((q, d)) = grid.f.block_of(p % grid.f.gx, p / grid.f.gx) {
                out[p] += grid.block_share(&out, q, d);
            }
        }
        out.truncate(n);
        out
    }

    fn request(camera: ProjectionCamera, half: f64, n: usize) -> MapRequest {
        MapRequest {
            field: MapField::Cell(VolumeField::NH),
            weight: MapWeight::Mass,
            method: MapMethod::Column,
            camera,
            half_extent_kpc: half,
            box_rvir: None,
            depth_kpc: None,
            n_pix: n,
            deposition: Deposition::Fast,
            model: Default::default(),
        }
    }

    fn at(center: V3) -> MapOpts {
        MapOpts { center_kpc: Some(center), max_pix: 4096, ..Default::default() }
    }

    /// The cause of the dot pattern: a box of one density, drawn with round kernels, is not flat, with
    /// the period of the cells, for Fast and Exact alike. Drawn as boxes it is, on any pixel size and
    /// with refinement.
    #[test]
    fn a_uniform_box_is_flat() {
        for split in [0.0, 0.3] {
            let cells = octree(12, 1.0, [-6.0; 3], split, 7);
            let s = snapshot(&cells, [-6.0; 3], 1.0, |_| 0.01);
            let want = 0.01_f32 as f64 * 12.0;
            for (center, half, n) in [([0.0; 3], 6.0, 96), ([0.0; 3], 6.0, 77), ([0.0; 3], 6.0, 1000), ([0.31, -0.77, 0.2], 4.7, 333), ([0.1; 3], 0.9, 128)] {
                let worst = column(&s, frame(face(), center, half, n), false).iter().fold(0.0_f64, |m, v| m.max((v / want - 1.0).abs()));
                assert!(worst < 1e-12, "split {split}, {n} pixels over {half}: {worst:e}");
            }
            let mut dots = Vec::new();
            for deposition in [Deposition::Fast, Deposition::Exact(SphKernel::CubicSpline)] {
                let mut req = request(face(), 3.0, 96);
                req.deposition = deposition;
                // no kernel, so the time limit of Exact does not apply
                let flat = crate::sph_deposit::with_exact_budget_s(1e-6, || render_field_map_opts(&s, &req, &at([0.0; 3]))).unwrap();
                assert!(flat.max - flat.min < 1e-6 && flat.deposition == DEPOSIT_ALIGNED && flat.deposition_reason.is_none());
                assert!((flat.max - (want * KPC_CM).log10()).abs() < 2e-6);
                let round = render_field_map_opts(&s, &req, &MapOpts { support: SupportRule::Cell, ..at([0.0; 3]) }).unwrap();
                assert!(round.deposition == deposition.name() && round.deposition_reason.unwrap().contains("preset"));
                dots.push(round.max - round.min);
                if split == 0.0 {
                    // 16 pixels per cell: the pattern repeats with the cells
                    let row = &round.values[40 * 96..41 * 96];
                    assert!((0..80).all(|x| (row[x] - row[x + 16]).abs() < 1e-3 * round.p99.abs() as f32));
                    assert!((row[8] - row[0]).abs() > 0.02);
                }
            }
            println!("split {split}: round kernels vary by {dots:?} dex over a uniform box, boxes by none");
            assert!(dots.iter().all(|d| *d > 0.05));
        }
    }

    /// Pixels that are the cells hold the sums of the cells, and one off-lattice pixel size does not
    /// change the mass.
    #[test]
    fn uniform_grids_give_the_cell_sums() {
        let (m, dx) = (16, 1.0 / 3.0);
        let lo = [-8.0 * dx; 3];
        let cells = octree(m, dx, lo, 0.0, 1);
        let mut r = Lcg(3);
        let nh: Vec<f32> = cells.iter().map(|_| 10f64.powf(-6.0 + 8.0 * r.next()) as f32).collect();
        let s = snapshot(&cells, lo, dx, |i| nh[i]);
        let mut want = vec![0.0; m * m];
        for ((c, _), n) in cells.iter().zip(&nh) {
            let k = [0, 1].map(|a| ((c[a] - lo[a]) / dx).round() as usize);
            want[k[1] * m + k[0]] += *n as f64 * dx;
        }
        let got = column(&s, frame(face(), [0.0; 3], 8.0 * dx, m), false);
        for (g, w) in got.iter().zip(&want) {
            assert!((g / w - 1.0).abs() < 1e-14, "{g} {w}");
        }
        let map = render_field_map_opts(&s, &request(face(), 8.0 * dx, m), &at([0.0; 3])).unwrap();
        assert!(map.values.iter().zip(&want).all(|(g, w)| (*g as f64 - (w * KPC_CM).log10()).abs() < 2e-6));
    }

    /// Masses at a hydrogen fraction the file does not state: columns take the side of the cell, gas
    /// surface densities its mass.
    #[test]
    fn columns_use_the_side_and_gas_maps_the_mass() {
        let cells = octree(8, 1.0, [-4.0; 3], 0.3, 37);
        let mut s = snapshot(&cells, [-4.0; 3], 1.0, |_| 0.5);
        s.mass_msun.iter_mut().for_each(|m| *m *= 1.0643);
        for cam in [face(), tilts()[2]] {
            let draw = |field: &str| {
                let req = MapRequest { field: MapField::from_name(field).unwrap(), ..request(cam, 9.0, 180) };
                let map = render_field_map_opts(&s, &req, &at([0.0; 3])).unwrap();
                map.values.iter().filter(|v| v.is_finite()).map(|v| 10f64.powf(*v as f64)).sum::<f64>() * map.pixel_scale_kpc.powi(2)
            };
            let volume = 512.0;
            assert!((draw("nH") / (0.5 * volume * KPC_CM) - 1.0).abs() < 5e-6);
            let mass: f64 = s.mass_msun.iter().map(|m| *m as f64).sum();
            assert!((draw("sigma_gas") / mass - 1.0).abs() < 5e-6);
        }
    }

    fn tilts() -> Vec<ProjectionCamera> {
        [(0.0, 90.0), (33.0, 0.0), (17.0, 41.0), (45.0, 35.264), (0.2, 0.1), (61.0, 89.0)]
            .map(|(inc, az)| tilt_camera(face(), inc, az))
            .to_vec()
    }

    #[test]
    fn mass_is_kept_in_every_view() {
        let cells = octree(6, 2.0, [-6.0; 3], 0.35, 11);
        let mut r = Lcg(5);
        let nh: Vec<f32> = cells.iter().map(|_| 10f64.powf(-5.0 + 5.0 * r.next()) as f32).collect();
        let s = snapshot(&cells, [-6.0; 3], 2.0, |i| nh[i]);
        let want: f64 = cells.iter().zip(&nh).map(|((_, d), n)| *n as f64 * d.powi(3)).sum();
        for cam in tilts() {
            for n in [16, 100, 301] {
                let f = frame(cam, [0.4, 0.3, -0.2], 12.0, n);
                let area = f.pix * f.pix;
                let mass = column(&s, f, false).iter().sum::<f64>() * area;
                assert!((mass / want - 1.0).abs() < 1e-10, "{:?} {n}: {:e}", cam.los, mass / want - 1.0);
            }
        }
    }

    /// The scanline integral against the volume of the box clipped to each pixel, depth window or not.
    #[test]
    fn tilted_shares_match_the_clipped_volume() {
        let mut r = Lcg(9);
        for cam in tilts().into_iter().filter(|c| grid_axis(c.los).is_none()) {
            let chord = Chord::new(&cam);
            let whole = chord.volume([-1.0, 1.0, -1.0, 1.0], None);
            assert!((whole - 1.0).abs() < 1e-12, "{whole}");
            for width in [0.02, 0.7, 3.0, 20.0, 60.0, 100.0] {
                for depth in [f64::INFINITY, 0.9, 0.05] {
                    let mut worst = 0.0_f64;
                    for _ in 0..4 {
                        let c = [0, 1, 2].map(|_| 0.9 * (r.next() - 0.5));
                        let s = snapshot(&[([-0.5; 3], 1.0)], [-0.5; 3], 1.0, |_| 1.0);
                        // the smaller maps cut the cell at their edges
                        let n = (1.3 * width) as usize + 16;
                        let f = Frame { half_depth: 0.5 * depth, ..frame(cam, c, 0.5 * n as f64 / width, n) };
                        let (pix, half) = (f.pix, f.half_x);
                        let (u, v, d) = (dot(c, cam.right), dot(c, cam.up), dot(c, cam.los));
                        let window = (depth < 9.0).then_some([d - 0.5 * depth, d + 0.5 * depth]);
                        for (p, got) in column(&s, f, false).iter().enumerate() {
                            let (x, y) = ((p % n) as f64 * pix - half + u, (p / n) as f64 * pix - half + v);
                            // mean path in the pixel, in cell sides
                            let want = chord.volume([x, x + pix, y, y + pix], window) / (pix * pix);
                            assert!(want > 0.0 || *got == 0.0, "gas outside the cell: {got:e}");
                            worst = worst.max((got - want).abs());
                        }
                    }
                    assert!(worst < 1e-10, "los {:?} width {width} depth {depth}: {worst:e}", cam.los);
                }
            }
        }
    }

    /// A small map pixel and the `grid_cell_intersection` sightline through its centre.
    #[test]
    fn pixels_agree_with_sightlines() {
        let cells = octree(6, 2.0, [-6.0; 3], 0.35, 13);
        let mut r = Lcg(8);
        let nh: Vec<f32> = cells.iter().map(|_| 10f64.powf(-5.0 + 4.0 * r.next()) as f32).collect();
        let s = snapshot(&cells, [-6.0; 3], 2.0, |i| nh[i]);
        let index = SpatialIndex::build(&s);
        for cam in tilts() {
            let mut worst = 0.0_f64;
            for _ in 0..8 {
                let c = [0, 1, 2].map(|_| 4.0 * (r.next() - 0.5));
                for depth in [None, Some(3.0)] {
                    let len = depth.unwrap_or(60.0);
                    let origin_kpc = [0, 1, 2].map(|k| c[k] - 0.5 * len * cam.los[k]);
                    let rc = index.cast_ray(&s, &RaySpec { origin_kpc, direction: cam.los, length_kpc: len, step_kpc: None, num_samples: None, redshift: None, hubble_flow: false });
                    assert_eq!(rc.estimator.id, "grid_cell_intersection");
                    let req = MapRequest { depth_kpc: depth, ..request(cam, 17.0 * 1e-5, 17) };
                    let map = render_field_map_opts(&s, &req, &at(c)).unwrap();
                    worst = worst.max((map.values[8 * 17 + 8] as f64 - rc.total_nh_cm2.log10()).abs());
                }
            }
            assert!(worst < 3e-6, "{:?}: {worst} dex", cam.los);
        }
    }

    /// The depth window cuts cells: a uniform box gives the window's own depth in every view, a slab
    /// of random cells the sum of the cut boxes.
    #[test]
    fn depth_windows_cut_the_cells() {
        let cells = octree(8, 2.0, [-8.0; 3], 0.3, 17);
        let s = snapshot(&cells, [-8.0; 3], 2.0, |_| 1.0);
        for cam in tilts() {
            for depth in [0.3, 1.7, 4.0] {
                let f = Frame { half_depth: 0.5 * depth, ..frame(cam, [0.13, 0.21, -0.17], 3.0, 40) };
                let worst = column(&s, f, false).iter().fold(0.0_f64, |m, v| m.max((v / depth - 1.0).abs()));
                let tol = 1e-10;
                assert!(worst < tol, "{:?} depth {depth}: {worst:e}", cam.los);
            }
        }
        // slice of no thickness: the cells its plane cuts, nothing else
        let s = snapshot(&cells, [-8.0; 3], 2.0, |i| 1e-3 * (1 + i % 50) as f32);
        let req = MapRequest { method: MapMethod::Slice { thickness_kpc: 0.0 }, weight: MapWeight::Volume, ..request(face(), 7.9, 64) };
        let map = render_field_map_opts(&s, &req, &at([0.0, 0.0, 0.1])).unwrap();
        let pix = 2.0 * 7.9 / 64.0;
        for (p, v) in map.values.iter().enumerate() {
            let q = [((p % 64) as f64 + 0.5) * pix - 7.9, ((p / 64) as f64 + 0.5) * pix - 7.9, 0.1];
            let near: Vec<f64> = (0..cells.len())
                .filter(|&i| (0..2).all(|a| q[a] + 0.5 * pix > cells[i].0[a] && q[a] - 0.5 * pix < cells[i].0[a] + cells[i].1) && q[2] >= cells[i].0[2] && q[2] < cells[i].0[2] + cells[i].1)
                .map(|i| (s.nh_cm3[i] as f64).log10())
                .collect();
            let (a, b) = near.iter().fold((f64::MAX, f64::MIN), |m, v| (m.0.min(*v), m.1.max(*v)));
            assert!(*v as f64 >= a - 1e-6 && *v as f64 <= b + 1e-6, "pixel {p}: {v} outside {a}..{b}");
        }
    }

    /// Weighted means and extremes against a direct sum over every box and pixel.
    #[test]
    fn weighted_and_extreme_maps_match_a_direct_sum() {
        let cells = octree(4, 2.0, [-4.0; 3], 0.4, 19);
        let mut s = snapshot(&cells, [-4.0; 3], 2.0, |i| 1e-3 * (1 + i % 37) as f32);
        s.temp_k = (0..cells.len()).map(|i| 1e4 * (1 + i * 7 % 91) as f32).collect();
        s.vz_kms = (0..cells.len()).map(|i| (i * 13 % 101) as f32).collect();
        let (half, depth) = (3.7, 3.1);
        let over = |a: f64, b: f64, c: f64, d: f64| (b.min(d) - a.max(c)).max(0.0);
        let t = MapField::Cell(VolumeField::T);
        // the finer map holds blocks of pixels inside the larger cells
        for (n, field, method, weight) in [
            (45, t, MapMethod::Weighted, MapWeight::Mass),
            (45, t, MapMethod::Slice { thickness_kpc: depth }, MapWeight::Volume),
            (150, t, MapMethod::Weighted, MapWeight::None),
            (45, t, MapMethod::MaxIp, MapWeight::Mass),
            (150, t, MapMethod::MaxIp, MapWeight::Mass),
            (150, t, MapMethod::MinIp, MapWeight::Mass),
            (45, MapField::VelSigmaLos, MapMethod::Weighted, MapWeight::Mass),
            (150, MapField::VelSigmaLos, MapMethod::Weighted, MapWeight::Mass),
        ] {
            let pix = 2.0 * half / n as f64;
            let sigma = field == MapField::VelSigmaLos;
            for deposition in [Deposition::Fast, Deposition::Exact(SphKernel::CubicSpline)] {
                let req = MapRequest { field, method, weight, deposition, depth_kpc: Some(depth), ..request(face(), half, n) };
                let map = render_field_map_opts(&s, &req, &at([0.0; 3])).unwrap();
                assert_eq!(map.deposition, DEPOSIT_ALIGNED);
                for (p, v) in map.values.iter().enumerate() {
                    let (x, y) = ((p % n) as f64 * pix - half, (p / n) as f64 * pix - half);
                    let (mut num, mut sq, mut den, mut lo, mut hi) = (0.0, 0.0, 0.0, f64::MAX, 0.0_f64);
                    for (i, (c, d)) in cells.iter().enumerate() {
                        let part = over(c[0], c[0] + d, x, x + pix) * over(c[1], c[1] + d, y, y + pix) * over(c[2], c[2] + d, -0.5 * depth, 0.5 * depth);
                        if part > 1e-12 {
                            let w = part * match weight {
                                MapWeight::Mass => s.mass_msun[i] as f64 / d.powi(3),
                                MapWeight::None => d.powi(-3),
                                _ => 1.0,
                            };
                            let t = if sigma { s.vz_kms[i] } else { s.temp_k[i] } as f64;
                            (num, sq, den, lo, hi) = (num + w * t, sq + w * t * t, den + w, lo.min(t), hi.max(t));
                        }
                    }
                    let want = match method {
                        MapMethod::MaxIp => hi,
                        MapMethod::MinIp => lo,
                        _ if sigma => 10f64.powf((sq / den - (num / den).powi(2)).max(0.0).sqrt()),
                        _ => num / den,
                    };
                    assert!((*v as f64 - want.log10()).abs() < if sigma { 1e-3 } else { 1e-6 }, "{field:?} {method:?} {weight:?} pixel {p}: {v} {}", want.log10());
                }
            }
        }
    }

    /// Tilted means and extremes against a direct sum over the clipped cells, on pixels like the
    /// smallest cells and on pixels so small that the wide cells are drawn by blocks. A cell that only
    /// grazes a pixel may or may not count in an extreme.
    #[test]
    fn tilted_means_and_extremes_match_a_direct_sum() {
        let cells = octree(4, 2.0, [-4.0; 3], 0.4, 19);
        let mut s = snapshot(&cells, [-4.0; 3], 2.0, |i| 1e-3 * (1 + i % 37) as f32);
        s.temp_k = (0..cells.len()).map(|i| 1e4 * (1 + i * 7 % 91) as f32).collect();
        let cam = tilts()[2];
        let chord = Chord::new(&cam);
        s.vx_kms = vec![0.0; cells.len()];
        s.vy_kms = vec![0.0; cells.len()];
        s.vz_kms = (0..cells.len()).map(|i| (i * 13 % 101) as f32).collect();
        // a dispersion, which is not linear in the depth of a cell, on pixels far smaller than the cells
        let req = MapRequest { field: MapField::VelSigmaLos, method: MapMethod::Weighted, ..request(cam, 1.6, 100) };
        let map = render_field_map_opts(&s, &req, &at([0.0; 3])).unwrap();
        for (p, v) in map.values.iter().enumerate() {
            let (x, y) = ((p % 100) as f64 * 0.032 - 1.6, (p / 100) as f64 * 0.032 - 1.6);
            let (mut w0, mut w1, mut w2) = (0.0, 0.0, 0.0);
            for (i, (c, d)) in cells.iter().enumerate() {
                let m = c.map(|v| v + 0.5 * d);
                let (u, w) = (dot(m, cam.right), dot(m, cam.up));
                if (x - u).abs().max((y - w).abs()) > d + 0.032 {
                    continue;
                }
                let mass = chord.volume([(x - u) / d, (x + 0.032 - u) / d, (y - w) / d, (y + 0.032 - w) / d], None) * s.mass_msun[i] as f64;
                let vel = s.vz_kms[i] as f64 * cam.los[2];
                (w0, w1, w2) = (w0 + mass, w1 + mass * vel, w2 + mass * vel * vel);
            }
            let want = (w2 / w0 - (w1 / w0).powi(2)).sqrt();
            assert!((*v as f64 - want.log10()).abs() < 1e-3 || (*v as f64 - want).abs() < 1e-3, "sigma pixel {p}: {v} {want}");
        }
        for (method, half, n) in [MapMethod::MaxIp, MapMethod::MinIp, MapMethod::Weighted].into_iter().flat_map(|m| [(m, 7.5, 44), (m, 1.6, 100)]) {
            let pix = 2.0 * half / n as f64;
            let req = MapRequest { field: MapField::Cell(VolumeField::T), method, ..request(cam, half, n) };
            let map = render_field_map_opts(&s, &req, &at([0.0; 3])).unwrap();
            let pick = if method == MapMethod::MinIp { f64::min } else { f64::max };
            for (p, v) in map.values.iter().enumerate() {
                let (x, y) = ((p % n) as f64 * pix - half, (p / n) as f64 * pix - half);
                // over the cells well inside the pixel, and over all that touch it
                let (mut sure, mut all, mut num, mut den) = (f64::NAN, f64::NAN, 0.0, 0.0);
                for (i, (c, d)) in cells.iter().enumerate() {
                    let m = c.map(|v| v + 0.5 * d);
                    let (u, w) = (dot(m, cam.right), dot(m, cam.up));
                    if (x + 0.5 * pix - u).abs().max((y + 0.5 * pix - w).abs()) > d + pix {
                        continue;
                    }
                    let part = |e: f64| chord.volume([(x - u - e) / d, (x + pix - u + e) / d, (y - w - e) / d, (y + pix - w + e) / d], None);
                    let (share, t) = (part(0.0), (s.temp_k[i] as f64).log10());
                    (num, den) = (num + share * s.mass_msun[i] as f64 * s.temp_k[i] as f64, den + share * s.mass_msun[i] as f64);
                    if share > 1e-9 {
                        sure = pick(sure, t);
                    }
                    if part(1e-3 * pix) > 0.0 {
                        all = pick(all, t);
                    }
                }
                let v = *v as f64;
                if method == MapMethod::Weighted {
                    assert!(den < 1e-9 || (v - (num / den).log10()).abs() < 1e-6, "{n} pixel {p}: {v} {}", (num / den).log10());
                } else if v.is_finite() {
                    assert!((v - pick(v, sure)).abs() < 1e-6 && (v - pick(v, all)).abs() <= (sure - all).abs().max(0.0) + 1e-6, "{method:?} {n} pixel {p}: {v}, {sure} {all}");
                } else {
                    assert!(sure.is_nan(), "{method:?} {n} pixel {p} is empty, {sure}");
                }
            }
        }
    }

    /// Maps that share an edge are the parts of the one that covers them all.
    #[test]
    fn tiles_make_the_whole_map() {
        let cells = octree(6, 2.0, [-6.0; 3], 0.35, 41);
        let s = snapshot(&cells, [-6.0; 3], 2.0, |i| 1e-3 * (1 + i % 50) as f32);
        for cam in [face(), tilts()[0], tilts()[2]] {
            for (field, method) in [("nH", MapMethod::Column), ("temperature", MapMethod::Weighted), ("temperature", MapMethod::MaxIp)] {
                let draw = |half: f64, n: usize, shift: V3| {
                    let req = MapRequest { field: MapField::from_name(field).unwrap(), method, depth_kpc: Some(7.0), ..request(cam, half, n) };
                    render_field_map_opts(&s, &req, &MapOpts { shift_kpc: shift, ..at([0.0; 3]) }).unwrap().values
                };
                let whole = draw(5.0, 128, [0.0; 3]);
                for (tx, ty) in [(0, 0), (1, 0), (0, 1), (1, 1)] {
                    let tile = draw(2.5, 64, [5.0 * tx as f64 - 2.5, 5.0 * ty as f64 - 2.5, 0.0]);
                    let worst = (0..64 * 64).map(|p| (tile[p] - whole[(p / 64 + 64 * ty) * 128 + p % 64 + 64 * tx]).abs()).fold(0.0, f32::max);
                    assert!(worst < 4e-6, "{field} {method:?} tile {tx} {ty}: {worst}");
                }
            }
        }
    }

    /// Cells smaller than a pixel of the sky, wherever they fall on it, keep their total.
    #[test]
    fn small_cells_keep_their_total_on_the_sky() {
        let mut r = Lcg(43);
        let grid = SkyGrid::new(64, 32);
        for side in [0.05, 0.3, 0.9] {
            for _ in 0..40 {
                let (lon, z, dist) = (std::f64::consts::TAU * r.next(), 1.9 * (r.next() - 0.5), 5.0 + 5.0 * r.next());
                let q = (1.0_f64 - z * z).sqrt();
                let c: V3 = [q * lon.cos(), q * lon.sin(), z].map(|v| dist * v - 0.5 * side);
                let s = snapshot(&[(c, side)], [0.0; 3], 1.0, |_| 1.0);
                let map = column(&s, Frame { gx: 64, gy: 32, ..frame(face(), [0.0; 3], 1.0, 64) }, true);
                let sum: f64 = map.iter().enumerate().map(|(p, v)| v * grid.pixel_solid_angle(p / 64)).sum();
                let c = [s.x_kpc[0], s.y_kpc[0], s.z_kpc[0]].map(f64::from);
                let r2 = dot(c, c);
                let want = side.powi(3) / r2 * (1.0 + side * side / (12.0 * r2));
                // the sides are stored in f32
                assert!((sum / want - 1.0).abs() < 1e-6, "side {side}: {}", sum / want - 1.0);
            }
        }
    }

    /// An observer inside a uniform box sees the density times the depth in every direction.
    #[test]
    fn sky_maps_of_a_uniform_box_are_flat() {
        let cells = octree(10, 2.0, [-10.0; 3], 0.3, 23);
        let s = snapshot(&cells, [-10.0; 3], 2.0, |_| 1.0);
        for (nx, tol) in [(64, 0.08), (512, 0.04)] {
            let f = Frame { half_depth: 8.0, gx: nx, gy: nx / 2, ..frame(tilt_camera(face(), 20.0, 30.0), [0.3, 0.1, -0.2], 1.0, nx) };
            let map = column(&s, f, true);
            let worst = map.iter().fold(0.0_f64, |m, v| m.max((v / 8.0 - 1.0).abs()));
            let rms = (map.iter().map(|v| (v / 8.0 - 1.0).powi(2)).sum::<f64>() / map.len() as f64).sqrt();
            let req = MapRequest { depth_kpc: Some(16.0), ..request(tilt_camera(face(), 20.0, 30.0), 5.0, nx) };
            let opts = MapOpts { support: SupportRule::Cell, projection: Projection::Equirectangular, n_pix_y: Some(nx / 2), ..at([0.3, 0.1, -0.2]) };
            let round = render_field_map_opts(&s, &req, &opts).unwrap();
            let kernels = round.values.iter().map(|v| (10f64.powf(*v as f64) / (8.0 * KPC_CM) - 1.0).powi(2)).sum::<f64>() / map.len() as f64;
            println!("sky {nx}: worst {worst:.2e}, rms {rms:.2e}; round kernels rms {:.2e}", kernels.sqrt());
            assert!(worst < tol, "{nx}: {worst}");
        }
        let opts = MapOpts { projection: Projection::Mollweide, n_pix_y: Some(64), ..at([0.3, 0.1, -0.2]) };
        let map = render_field_map_opts(&s, &MapRequest { depth_kpc: Some(16.0), ..request(face(), 5.0, 128) }, &opts).unwrap();
        assert_eq!(map.deposition, DEPOSIT_SKY);
        let want = (8.0 * KPC_CM).log10();
        assert!(map.values.iter().filter(|v| v.is_finite()).all(|v| (*v as f64 - want).abs() < 0.03));
    }

    /// A periodic box seen whole, about any centre, holds every part of every cell once.
    #[test]
    fn periodic_boxes_wrap_the_cells_they_cut() {
        let cells = octree(6, 2.0, [0.0; 3], 0.3, 29);
        let mut s = snapshot(&cells, [0.0; 3], 2.0, |_| 1.0);
        (s.meta.periodic, s.meta.box_size_kpc) = (true, 12.0);
        for center in [[6.0; 3], [1.3, 7.9, 0.2]] {
            let f = Frame { period: Some(12.0), ..frame(face(), center, 6.0, 50) };
            assert!(column(&s, f, false).iter().all(|v| (v / 12.0 - 1.0).abs() < 1e-12));
            for depth in [11.7, 12.0, 30.0] {
                let f = Frame { period: Some(12.0), half_depth: 0.5 * depth, ..frame(face(), center, 6.0, 50) };
                assert!(column(&s, f, false).iter().all(|v| (v / depth.min(12.0) - 1.0).abs() < 1e-12), "depth {depth}");
            }
        }
    }

    /// Every other 2D product of the same cells: panels, X-ray and SZ maps, quick FITS along each axis.
    #[test]
    fn other_products_draw_the_same_boxes() {
        use crate::fits_export::{project_snapshot_2d_fits_field, Fits2DField, FitsProjectionAxis};
        use crate::projections::*;
        let cells = octree(8, 2.0, [-8.0; 3], 0.3, 31);
        let s = snapshot(&cells, [-8.0; 3], 2.0, |i| 1e-3 * (1 + i % 50) as f32);
        let center = s.effective_center_kpc();
        let req = request(face(), 6.0, 64);
        let one = render_field_map_opts(&s, &req, &at(center)).unwrap();
        let panel = PanelGridRequest {
            panels: vec![PanelKind::Field { field: req.field, weight: req.weight, method: req.method }],
            camera: req.camera, half_extent_kpc: 6.0, box_rvir: None, depth_kpc: None, resolution: 64, deposition: req.deposition, model: req.model,
        };
        let PanelGridItem::Field(p) = &render_panel_grid(&s, &panel).unwrap().panels[0] else { panic!("a field panel") };
        assert!(p.values == one.values && p.deposition == DEPOSIT_ALIGNED);
        let fits = project_snapshot_2d_fits_field(&s, Fits2DField::NH, FitsProjectionAxis::Z, 64, 64, 6.0, center, 0.0);
        assert!(fits.iter().zip(&one.values).all(|(a, b)| (a.log10() - b).abs() < 2e-6));
        let wide = project_snapshot_2d_fits_field(&s, Fits2DField::NH, FitsProjectionAxis::Z, 64, 32, 6.0, center, 0.0);
        for (p, w) in wide.iter().enumerate() {
            let two = 0.5 * (fits[p / 64 * 128 + p % 64] + fits[p / 64 * 128 + 64 + p % 64]);
            assert!((w / two - 1.0).abs() < 1e-6);
        }
        // the other two axes, on cells whose pattern has no symmetry
        for (axis, right, up, los) in [(FitsProjectionAxis::X, [0.0, 1.0, 0.0], [0.0, 0.0, 1.0], [1.0, 0.0, 0.0]), (FitsProjectionAxis::Y, [1.0, 0.0, 0.0], [0.0, 0.0, 1.0], [0.0, -1.0, 0.0])] {
            let side = render_field_map_opts(&s, &request(ProjectionCamera { right, up, los, view_label: "side" }, 6.0, 64), &at(center)).unwrap();
            let fits = project_snapshot_2d_fits_field(&s, Fits2DField::NH, axis, 64, 64, 6.0, center, 0.0);
            assert!(fits.iter().zip(&side.values).all(|(a, b)| (a.log10() - b).abs() < 2e-6), "{axis:?}");
        }
        for (camera, name) in [(face(), DEPOSIT_ALIGNED), (tilts()[2], DEPOSIT_TILTED)] {
            let cfg = ProjectionConfig { camera, half_extent_kpc: 6.0, size: 64, maps: vec![ProjectionMapKind::HiColumn], ionization_model: Default::default() };
            let exact = Deposition::Exact(SphKernel::CubicSpline);
            let x = crate::sph_deposit::with_exact_budget_s(1e-6, || try_project_multi_messenger_maps_with(&s, &cfg, exact)).unwrap();
            assert_eq!(x.deposition, name);
            let hi = render_field_map_opts(&s, &MapRequest { field: MapField::from_name("HI").unwrap(), camera, ..req }, &at(center)).unwrap();
            let apart = x.maps[0].values.iter().zip(&hi.values).filter(|v| v.1.is_finite()).map(|(a, b)| (a.log10() - b).abs()).fold(0.0, f32::max);
            assert!(apart < 2e-5, "{name}: {apart}");
        }
    }

    /// The dust screen of a uniform box dims a star by the same factor wherever it stands.
    #[test]
    fn the_dust_screen_of_a_uniform_box_is_flat() {
        let mut s = snapshot(&octree(8, 2.0, [-8.0; 3], 0.3, 31), [-8.0; 3], 2.0, |_| 0.03);
        s.metallicity_zsun.fill(1.0);
        for camera in [face(), tilts()[2]] {
            let mut left = Vec::new();
            for x in [-1.9_f32, -0.6, 0.3, 1.4] {
                let one = |v: f32| vec![v];
                s.stars = Some(crate::snapshot::StarParticles { x_kpc: one(x), y_kpc: one(0.7 * x), z_kpc: one(0.0), hsml_kpc: one(0.15), lum_g: one(1e8), lum_r: one(1e8), lum_i: one(1e8), ..Default::default() });
                let flux = |dust_screen| {
                    let req = StellarCompositeRequest { camera, half_extent_kpc: 3.0, box_rvir: None, depth_kpc: Some(4.0), n_pix: 120, dust_screen, asinh_q: 0.0, stretch: 0.0, minimum: 0.0 };
                    render_stellar_composite(&s, &req).unwrap().total_flux
                };
                left.push(flux(true) / flux(false));
            }
            assert!(left[0] < 0.99 && left.iter().all(|v| (v / left[0] - 1.0).abs() < 1e-9), "{:?}: {left:?}", camera.los);
        }
    }

    /// Centres stored from face to face (The Well): the cells tile the box, and only maps use it.
    #[test]
    fn stretched_centres_are_put_back() {
        let l = 0.06;
        let cells = octree(16, l / 16.0, [-0.5 * l; 3], 0.0, 1);
        let mut s = snapshot(&cells, [0.0; 3], 1.0, |i| 1e-3 * (1 + i % 50) as f32);
        let want = column(&{
            let mut s = s.clone();
            s.meta.gas_kernel.as_mut().unwrap().lattice = Some(CellLattice::At { origin_kpc: [-0.5 * l; 3], unit_kpc: l });
            s
        }, frame(face(), [0.0; 3], 0.5 * l, 50), false);
        for x in [&mut s.x_kpc, &mut s.y_kpc, &mut s.z_kpc] {
            x.iter_mut().for_each(|v| *v = (*v as f64 * 16.0 / 15.0) as f32);
        }
        s.meta.box_size_kpc = l;
        let g = s.meta.gas_kernel.as_mut().unwrap();
        (g.radius, g.lattice) = (KernelRadius::Unknown, Some(CellLattice::CentresToFaces));
        assert!(g.has_map_boxes() && !g.is_grid() && !g.has_tree());
        let got = column(&s, frame(face(), [0.0; 3], 0.5 * l, 50), false);
        assert!(got.iter().zip(&want).all(|(a, b)| (a / b - 1.0).abs() < 1e-12));
        // zooms that cut the outer cells, up to half a side from their stored centres, lose nothing
        let mut place = Lcg(47);
        let mut truth = s.clone();
        truth.meta.gas_kernel.as_mut().unwrap().radius = KernelRadius::CellSide;
        truth.meta.gas_kernel.as_mut().unwrap().lattice = Some(CellLattice::At { origin_kpc: [-0.5 * l; 3], unit_kpc: l });
        for x in [&mut truth.x_kpc, &mut truth.y_kpc, &mut truth.z_kpc] {
            x.iter_mut().for_each(|v| *v = (*v as f64 * 15.0 / 16.0) as f32);
        }
        for cam in tilts() {
            for depth_kpc in [None, Some(0.1 * l)] {
                for _ in 0..6 {
                    let c = [0, 1, 2].map(|_| (place.next() - 0.5) * l);
                    let req = MapRequest { depth_kpc, ..request(cam, 0.11 * l, 24) };
                    let [a, b] = [&s, &truth].map(|s| render_field_map_opts(s, &req, &at(c)).unwrap());
                    assert!(a.values.iter().zip(&b.values).all(|(a, b)| (a - b).abs() < 1e-5 || a.is_nan() && b.is_nan()), "{:?} {c:?} {depth_kpc:?}", cam.los);
                }
            }
        }
        // a file written with the true centres is off that lattice, and keeps them
        s.x_kpc.iter_mut().for_each(|v| *v = (*v as f64 * 15.0 / 16.0) as f32);
        s.y_kpc.iter_mut().for_each(|v| *v = (*v as f64 * 15.0 / 16.0) as f32);
        s.z_kpc.iter_mut().for_each(|v| *v = (*v as f64 * 15.0 / 16.0) as f32);
        let got = column(&s, frame(face(), [0.0; 3], 0.5 * l, 50), false);
        assert!(got.iter().zip(&want).all(|(a, b)| (a / b - 1.0).abs() < 1e-5));
    }

    /// What still gets a kernel, and says why.
    #[test]
    fn kernels_on_request_and_unknown_cells() {
        let cells = octree(6, 1.0, [-3.0; 3], 0.0, 1);
        let mut s = snapshot(&cells, [-3.0; 3], 1.0, |_| 1.0);
        let draw = |s: &GasSnapshot, req: MapRequest, fac: f64| render_field_map_opts(s, &req, &MapOpts { hsml_fac: fac, ..at([0.0; 3]) }).unwrap();
        let m = draw(&s, request(face(), 2.0, 32), 1.25);
        assert!(m.deposition == "fast" && m.deposition_reason.unwrap().contains("smoothing"));
        for method in [MapMethod::Histo, MapMethod::TemetMaxIp, MapMethod::VoronoiSlice] {
            let m = draw(&s, MapRequest { method, ..request(face(), 2.0, 32) }, 1.0);
            assert!(!m.deposition.starts_with("grid_cells") && m.deposition_reason.is_none());
        }
        s.meta.gas_kernel.as_mut().unwrap().radius = KernelRadius::Unknown;
        s.meta.gas_kernel.as_mut().unwrap().source = "the sides differ".into();
        let m = draw(&s, request(face(), 2.0, 32), 1.0);
        assert!(m.deposition == "fast" && m.deposition_reason.unwrap().contains("the sides differ"));
        s.meta.gas_kernel = None;
        let m = draw(&s, request(face(), 2.0, 32), 1.0);
        assert!(m.deposition == "fast" && m.deposition_reason.is_none());
    }
}
