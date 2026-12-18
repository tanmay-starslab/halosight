//! Mass-conservative SPH kernel deposition onto map pixels and cube voxels.
//!
//! The `fast` paths in [`crate::maps`] and [`crate::volume`] sample the kernel at pixel / voxel
//! centres (with a minimum support of about one pixel) and renormalise the samples. This module
//! adds an `exact` option that integrates the kernel over each pixel or voxel instead:
//!
//! - 2D: the kernel is projected along the line of sight in closed form ([`projected_kernel`]),
//!   then integrated over `pixel ∩ support box` by Gauss-Legendre quadrature.
//! - 3D: the kernel is integrated over `voxel ∩ support box` by Gauss-Legendre quadrature.
//! - Pixels / voxels that hold the centre or are cut by a radius where the kernel changes form are
//!   subdivided until two levels agree (`rect_integral_2d`, `box_integral_3d`).
//! - A particle whose support lies wholly inside the grid has its pixel integrals divided by their
//!   sum, so it deposits exactly its mass (to round-off). A particle that straddles the grid edge
//!   deposits the raw integrals over the pixels inside the grid, which is its in-grid fraction to
//!   quadrature accuracy.
//!
//! Kernels use a compact support radius `H` (`q = r / H`):
//! - cubic spline M4 (Monaghan & Lattanzio 1985, A&A 149, 135): `W = 8 / (pi H^3) w(q)`,
//!   `w = 1 - 6q^2 + 6q^3` for `q <= 1/2`, `2 (1 - q)^3` for `1/2 < q <= 1`;
//! - Wendland C2 (Wendland 1995, Adv. Comput. Math. 4, 389; 3D normalisation as in Dehnen & Aly
//!   2012, MNRAS 425, 1068): `W = 21 / (2 pi H^3) (1 - q)^4 (1 + 4q)`.
//!
//! The normalisations and the closed-form projection are checked against direct numerical
//! integration in the tests below. See `docs/SPH_DEPOSITION.md` for the comparison against
//! pixel-centre (SPLASH-style) rendering.

use serde::{Deserialize, Serialize};
use std::f64::consts::PI;

/// SPH smoothing kernel used by the exact deposition.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SphKernel {
    CubicSpline,
    WendlandC2,
}

/// How cells are spread onto a map or cube.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Default)]
pub enum Deposition {
    /// Kernel sampled at pixel / voxel centres and renormalised (the long-standing default).
    #[default]
    Fast,
    /// Kernel integrated over each pixel / voxel; total deposited mass equals `sum m_i`.
    Exact(SphKernel),
}

impl Deposition {
    pub fn from_name(name: &str) -> Option<Self> {
        match name.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "" | "fast" => Some(Self::Fast),
            "exact" | "exact_cubic" | "cubic" | "cubic_spline" => {
                Some(Self::Exact(SphKernel::CubicSpline))
            }
            "exact_wendland" | "wendland" | "wendland_c2" => {
                Some(Self::Exact(SphKernel::WendlandC2))
            }
            _ => None,
        }
    }

    pub fn name(&self) -> &'static str {
        match self {
            Self::Fast => "fast",
            Self::Exact(SphKernel::CubicSpline) => "exact_cubic",
            Self::Exact(SphKernel::WendlandC2) => "exact_wendland",
        }
    }
}

/// Polynomial pieces `(q_lo, q_hi, c_k)` with `w(q) = sum_k c_k q^k` on `[q_lo, q_hi]`.
fn pieces(kernel: SphKernel) -> &'static [(f64, f64, [f64; 6])] {
    const CUBIC: [(f64, f64, [f64; 6]); 2] = [
        (0.0, 0.5, [1.0, 0.0, -6.0, 6.0, 0.0, 0.0]),
        (0.5, 1.0, [2.0, -6.0, 6.0, -2.0, 0.0, 0.0]),
    ];
    // (1 - q)^4 (1 + 4q) expanded
    const WENDLAND: [(f64, f64, [f64; 6]); 1] = [(0.0, 1.0, [1.0, 0.0, -10.0, 20.0, -15.0, 4.0])];
    match kernel {
        SphKernel::CubicSpline => &CUBIC,
        SphKernel::WendlandC2 => &WENDLAND,
    }
}

fn norm_3d(kernel: SphKernel) -> f64 {
    match kernel {
        SphKernel::CubicSpline => 8.0 / PI,
        SphKernel::WendlandC2 => 21.0 / (2.0 * PI),
    }
}

/// 3D kernel `W(q)` for unit support `H = 1` (multiply by `1 / H^3`).
#[inline]
pub fn kernel_3d(kernel: SphKernel, q: f64) -> f64 {
    if !(0.0..1.0).contains(&q) {
        return 0.0;
    }
    match kernel {
        SphKernel::CubicSpline => {
            let w = if q <= 0.5 {
                1.0 - 6.0 * q * q + 6.0 * q * q * q
            } else {
                let a = 1.0 - q;
                2.0 * a * a * a
            };
            w * (8.0 / PI)
        }
        SphKernel::WendlandC2 => {
            let a = 1.0 - q;
            let a2 = a * a;
            (21.0 / (2.0 * PI)) * a2 * a2 * (1.0 + 4.0 * q)
        }
    }
}

/// Projected (column) kernel `Sigma(R) = int W(sqrt(R^2 + z^2)) dz` for unit support `H = 1`
/// (multiply by `1 / H^2`), in closed form.
///
/// Uses `I_k(z) = int_0^z (R^2 + t^2)^(k/2) dt`, `I_0 = z`,
/// `I_1 = (z r + R^2 asinh(z / R)) / 2` and `I_k = (z r^k + k R^2 I_(k-2)) / (k + 1)`.
pub fn projected_kernel(kernel: SphKernel, r_proj: f64) -> f64 {
    let rr = r_proj.abs();
    if !(rr.is_finite() && rr < 1.0) {
        return 0.0;
    }
    let r2 = rr * rr;
    let prims = |z: f64| -> [f64; 6] {
        let rz = (r2 + z * z).sqrt();
        let mut i = [0.0; 6];
        i[0] = z;
        i[1] = 0.5 * (z * rz + if rr > 0.0 { r2 * (z / rr).asinh() } else { 0.0 });
        let mut rk = rz;
        for k in 2..6 {
            rk *= rz;
            i[k] = (z * rk + k as f64 * r2 * i[k - 2]) / (k as f64 + 1.0);
        }
        i
    };
    let mut total = 0.0;
    for &(q_lo, q_hi, c) in pieces(kernel) {
        if rr >= q_hi {
            continue;
        }
        let z_hi = (q_hi * q_hi - r2).max(0.0).sqrt();
        let z_lo = if rr < q_lo {
            (q_lo * q_lo - r2).sqrt()
        } else {
            0.0
        };
        let (a, b) = (prims(z_hi), prims(z_lo));
        for k in 0..6 {
            total += c[k] * (a[k] - b[k]);
        }
    }
    2.0 * norm_3d(kernel) * total
}

/// Fast O(1) lookup of the line-of-sight projected 3D cubic-spline (M4) kernel normalised so
/// `w(0) = 1` and `w(q >= 1) = 0`, using a 512-bin linear-interpolated table of
/// [`projected_kernel`].
///
/// Replaces the unprojected 2D M4 profile in the `fast` 2D map path so well-resolved cells
/// converge to the exact 3D projected column profile (eliminating the `1 - 20/21 = 4.76%`
/// central bias while preserving O(1) cost per pixel).
#[inline]
pub fn projected_cubic_spline_weight(q: f64) -> f64 {
    const N_BINS: usize = 512;
    static LUT: std::sync::OnceLock<[f64; N_BINS + 1]> = std::sync::OnceLock::new();
    let q = q.abs();
    if !(q.is_finite() && q < 1.0) {
        return 0.0;
    }
    if q == 0.0 {
        return 1.0;
    }
    let lut = LUT.get_or_init(|| {
        let s0 = projected_kernel(SphKernel::CubicSpline, 0.0);
        let mut table = [0.0; N_BINS + 1];
        for (i, slot) in table.iter_mut().enumerate().take(N_BINS) {
            let r = i as f64 / N_BINS as f64;
            *slot = projected_kernel(SphKernel::CubicSpline, r) / s0;
        }
        table[0] = 1.0;
        table[N_BINS] = 0.0;
        table
    });
    let u = q * N_BINS as f64;
    let i = (u as usize).min(N_BINS - 1);
    let t = u - i as f64;
    lut[i] + t * (lut[i + 1] - lut[i])
}

/// Legacy fixed cap on exact 2D `(cell, pixel)` evaluations, from the quadrature-per-pixel
/// implementation (about 1e5 evaluations/s per core). No longer enforced: 2D maps now use the time
/// budget ([`check_exact_2d_time_budget`], [`exact_2d_eval_budget`]). Kept so callers still compile.
pub const DEFAULT_EXACT_2D_EVAL_BUDGET: u64 = 40_000_000;

/// Default cap on exact 3D `(cell, voxel)` quadrature evaluations per cube request.
/// At ~180k evals/s in a release build (`exact_cubic` on FIRE-2 `m11i`), 6M evals caps worst-case
/// runtime at ~33 s.
pub const DEFAULT_EXACT_3D_EVAL_BUDGET: u64 = 6_000_000;

/// Count the `(cell, pixel)` quadrature evaluations that [`pixel_fractions`] will perform for one
/// particle at `(px, py)` with support `h` (both in pixel units) on an `n x n` map.
#[inline]
pub fn exact_2d_pixel_evals(px: f64, py: f64, h: f64, n: usize) -> u64 {
    exact_2d_pixel_evals_rect(px, py, h, n, n)
}

/// [`exact_2d_pixel_evals`] on an `nx x ny` grid.
pub fn exact_2d_pixel_evals_rect(px: f64, py: f64, h: f64, gx: usize, gy: usize) -> u64 {
    let (lx, ly) = (gx as i64 - 1, gy as i64 - 1);
    if lx < 0 || ly < 0 || !(px.is_finite() && py.is_finite()) {
        return 0;
    }
    if !(h.is_finite() && h > 1e-9) {
        let (ix, iy) = (px.floor() as i64, py.floor() as i64);
        return u64::from((0..=lx).contains(&ix) && (0..=ly).contains(&iy));
    }
    let (x0, x1) = cell_span(px, h);
    let (y0, y1) = cell_span(py, h);
    let nx = (x1.min(lx) - x0.max(0) + 1).max(0) as u64;
    let ny = (y1.min(ly) - y0.max(0) + 1).max(0) as u64;
    nx.saturating_mul(ny)
}

/// Count the `(cell, voxel)` quadrature evaluations that [`deposit_cube`] will perform for one
/// particle at `g` with support `h` (both in voxel units) on an `n^3` cube.
#[inline]
pub fn exact_3d_voxel_evals(g: [f64; 3], h: f64, n: usize) -> u64 {
    let last = n as i64 - 1;
    if last < 0 || g.iter().any(|c| !c.is_finite()) {
        return 0;
    }
    if !(h.is_finite() && h > 1e-9) {
        let inside = g.iter().all(|&c| {
            let i = c.floor() as i64;
            (0..=last).contains(&i)
        });
        return u64::from(inside);
    }
    let mut prod = 1u64;
    for &c in &g {
        let (lo, hi) = cell_span(c, h);
        let span = (hi.min(last) - lo.max(0) + 1).max(0) as u64;
        if span == 0 {
            return 0;
        }
        prod = prod.saturating_mul(span);
    }
    prod
}

/// Check an exact 2D map's estimated `(cell, pixel)` evaluation count against `budget`.
pub fn check_exact_2d_budget(evals: u64, budget: u64) -> Result<(), String> {
    if evals > budget {
        return Err(format!(
            "Exact 2D deposition work budget exceeded: {evals} pixel-cell evaluations (limit {budget}). \
             Reduce n_pix, widen the field of view, or use deposition='fast'."
        ));
    }
    Ok(())
}

/// Check an exact 3D cube's estimated `(cell, voxel)` evaluation count against `budget`.
pub fn check_exact_3d_budget(evals: u64, budget: u64) -> Result<(), String> {
    if evals > budget {
        return Err(format!(
            "Exact 3D deposition work budget exceeded: {evals} voxel-cell evaluations (limit {budget}). \
             Reduce grid resolution, widen the box, or use deposition='fast'."
        ));
    }
    Ok(())
}

/// Table resolution: cells per unit support radius.
const FT_N: usize = 512;
/// Padded row length (one extra node below zero and two above one).
const FT_W: usize = FT_N + 3;

/// Cumulative projected kernel `F(x, y) = int_0^x int_0^y Sigma(sqrt(s^2 + t^2)) ds dt` in units of
/// the support radius, normalised so `4 F(1, 1) = 1`. `Sigma` is even, so `F` is odd in each
/// argument and constant outside the unit square; the table holds the first quadrant padded by
/// one node below zero (odd extension) and two above one (flat), interpolated by 4-point Lagrange.
/// A pixel's mass fraction is the four-corner difference of `F`.
struct FTable(Vec<f64>);

/// One axis position prepared for [`FTable::eval`].
struct FAxis {
    base: usize,
    w: [f64; 4],
    sign: f64,
}

impl FAxis {
    #[inline]
    fn new(t: f64) -> Self {
        let a = t.abs().min(1.0) * FT_N as f64;
        let idx = (a.floor() as usize).min(FT_N - 1);
        let s = a - idx as f64;
        let (a1, b, c, d) = (s + 1.0, s, s - 1.0, s - 2.0);
        FAxis {
            base: idx,
            w: [-b * c * d / 6.0, a1 * c * d / 2.0, -a1 * b * d / 2.0, a1 * b * c / 6.0],
            sign: if t < 0.0 { -1.0 } else { 1.0 },
        }
    }
}

impl FTable {
    #[inline]
    fn eval(&self, x: &FAxis, y: &FAxis) -> f64 {
        let mut acc = 0.0;
        for (a, wy) in y.w.iter().enumerate() {
            let row = &self.0[(y.base + a) * FT_W + x.base..][..4];
            acc += wy * (x.w[0] * row[0] + x.w[1] * row[1] + x.w[2] * row[2] + x.w[3] * row[3]);
        }
        x.sign * y.sign * acc
    }

    fn build(kernel: SphKernel) -> (Self, f64) {
        // serial on purpose: this runs inside a OnceLock that rayon workers may be waiting on, so
        // it must not need a worker itself (a parallel build here can deadlock the pool)
        let (gx, gw) = gauss_legendre(4);
        let d = 1.0 / FT_N as f64;
        // integral of Sigma over each table cell; Sigma(x, y) = Sigma(y, x) so fill i <= j only
        let rows: Vec<Vec<f64>> = (0..FT_N)
            .map(|j| {
                (0..FT_N)
                    .map(|i| {
                        if i > j {
                            return 0.0;
                        }
                        let (mut acc, c0) = (0.0, (i as f64 + 0.5) * d);
                        let c1 = (j as f64 + 0.5) * d;
                        for (ty, wy) in gx.iter().zip(&gw) {
                            let y = c1 + 0.5 * d * ty;
                            for (tx, wx) in gx.iter().zip(&gw) {
                                let x = c0 + 0.5 * d * tx;
                                acc += wx * wy * projected_kernel(kernel, (x * x + y * y).sqrt());
                            }
                        }
                        acc * 0.25 * d * d
                    })
                    .collect()
            })
            .collect();
        let cell = |i: usize, j: usize| if i <= j { rows[j][i] } else { rows[i][j] };
        // F at nodes 0..=N by 2D prefix sum
        let mut f = vec![0.0; (FT_N + 1) * (FT_N + 1)];
        for j in 1..=FT_N {
            let mut run = 0.0;
            for i in 1..=FT_N {
                run += cell(i - 1, j - 1);
                f[j * (FT_N + 1) + i] = f[(j - 1) * (FT_N + 1) + i] + run;
            }
        }
        let total = 4.0 * f[(FT_N + 1) * (FT_N + 1) - 1];
        let node = |i: i64, j: i64| {
            let s = (i.signum() * j.signum()) as f64;
            let (ia, ja) = ((i.unsigned_abs() as usize).min(FT_N), (j.unsigned_abs() as usize).min(FT_N));
            s * f[ja * (FT_N + 1) + ia] / total
        };
        let mut t = vec![0.0; FT_W * FT_W];
        for pj in 0..FT_W {
            for pi in 0..FT_W {
                t[pj * FT_W + pi] = node(pi as i64 - 1, pj as i64 - 1);
            }
        }
        (FTable(t), total)
    }
}

/// Table for `kernel`, built on first use (serial, then cached).
fn ftable(kernel: SphKernel) -> &'static FTable {
    static CUBIC: std::sync::OnceLock<FTable> = std::sync::OnceLock::new();
    static WENDLAND: std::sync::OnceLock<FTable> = std::sync::OnceLock::new();
    match kernel {
        SphKernel::CubicSpline => CUBIC.get_or_init(|| FTable::build(kernel).0),
        SphKernel::WendlandC2 => WENDLAND.get_or_init(|| FTable::build(kernel).0),
    }
}

/// Environment variable holding the exact 2D time budget in seconds.
pub const EXACT_BUDGET_ENV: &str = "CGS_MAP_EXACT_BUDGET";
/// Default exact 2D time budget in seconds when [`EXACT_BUDGET_ENV`] is unset or invalid.
pub const DEFAULT_EXACT_2D_TIME_BUDGET_S: f64 = 30.0;
/// Assumed parallel efficiency of the per-cell fold when more than one thread is available.
const PAR_EFFICIENCY: f64 = 0.8;

/// Measured cost of one `(cell, pixel)` evaluation on one thread, in nanoseconds (calibrated once
/// per process on a typical 49 x 49 pixel footprint; the minimum of three runs).
pub fn exact_2d_ns_per_eval() -> f64 {
    static NS: std::sync::OnceLock<f64> = std::sync::OnceLock::new();
    *NS.get_or_init(|| {
        let mut out = Vec::new();
        let mut best = f64::INFINITY;
        pixel_fractions_rect(SphKernel::CubicSpline, 40.3, 40.7, 24.0, 81, 81, &mut out); // builds the table
        for _ in 0..3 {
            let t = std::time::Instant::now();
            let mut evals = 0u64;
            for k in 0..40 {
                let off = k as f64 * 0.013;
                evals += exact_2d_pixel_evals(40.3 + off, 40.7 - off, 24.0, 81);
                pixel_fractions_rect(SphKernel::CubicSpline, 40.3 + off, 40.7 - off, 24.0, 81, 81, &mut out);
            }
            best = best.min(t.elapsed().as_secs_f64() * 1e9 / evals as f64);
        }
        best.max(0.5)
    })
}

/// Time budget in seconds: [`EXACT_BUDGET_ENV`] if it parses to a positive number, else the default.
pub fn exact_2d_time_budget_s() -> f64 {
    #[cfg(test)]
    if let Some(s) = TEST_BUDGET.with(|b| b.get()) {
        return s;
    }
    parse_budget(std::env::var(EXACT_BUDGET_ENV).ok().as_deref())
}

fn parse_budget(v: Option<&str>) -> f64 {
    v.and_then(|v| v.trim().parse::<f64>().ok())
        .filter(|s| s.is_finite() && *s > 0.0)
        .unwrap_or(DEFAULT_EXACT_2D_TIME_BUDGET_S)
}

#[cfg(test)]
thread_local! {
    static TEST_BUDGET: std::cell::Cell<Option<f64>> = const { std::cell::Cell::new(None) };
}

/// Run `f` with the exact 2D time budget forced to `secs` on this thread (tests only).
#[cfg(test)]
pub fn with_exact_budget_s<R>(secs: f64, f: impl FnOnce() -> R) -> R {
    TEST_BUDGET.with(|b| b.set(Some(secs)));
    let r = f();
    TEST_BUDGET.with(|b| b.set(None));
    r
}

/// Estimated wall seconds for `evals` `(cell, pixel)` evaluations on the current rayon pool.
pub fn estimate_exact_2d_seconds(evals: u64) -> f64 {
    let threads = rayon::current_num_threads().max(1) as f64;
    let eff = if threads > 1.0 { PAR_EFFICIENCY } else { 1.0 };
    evals as f64 * exact_2d_ns_per_eval() * 1e-9 / (threads * eff)
}

/// The time budget expressed as an evaluation count on the current pool (what the server reports).
pub fn exact_2d_eval_budget() -> u64 {
    let threads = rayon::current_num_threads().max(1) as f64;
    let eff = if threads > 1.0 { PAR_EFFICIENCY } else { 1.0 };
    (exact_2d_time_budget_s() * 1e9 * threads * eff / exact_2d_ns_per_eval()).min(u64::MAX as f64) as u64
}

/// Check an exact 2D map's `(cell, pixel)` evaluation count against the time budget
/// ([`exact_2d_time_budget_s`]) using the calibrated cost per evaluation.
pub fn check_exact_2d_time_budget(evals: u64) -> Result<(), String> {
    let budget = exact_2d_time_budget_s();
    let est = estimate_exact_2d_seconds(evals);
    if est > budget {
        return Err(format!(
            "Exact 2D deposition work budget exceeded: {evals} pixel-cell evaluations \
             (estimated {est:.1} s on {} threads, limit {budget:.1} s; set {EXACT_BUDGET_ENV} to change). \
             Reduce n_pix, widen the field of view, or use deposition='fast'.",
            rayon::current_num_threads()
        ));
    }
    Ok(())
}

/// Gauss-Legendre nodes and weights on `[-1, 1]` (Newton iteration on `P_n`).
fn gauss_legendre(n: usize) -> (Vec<f64>, Vec<f64>) {
    let mut x = vec![0.0; n];
    let mut w = vec![0.0; n];
    for i in 0..n.div_ceil(2) {
        let mut z = (PI * (i as f64 + 0.75) / (n as f64 + 0.5)).cos();
        let mut dp = 1.0;
        for _ in 0..100 {
            let (mut p0, mut p1) = (1.0, 0.0);
            for j in 0..n {
                let p2 = p1;
                p1 = p0;
                p0 = ((2 * j + 1) as f64 * z * p1 - j as f64 * p2) / (j + 1) as f64;
            }
            dp = n as f64 * (z * p0 - p1) / (z * z - 1.0);
            let dz = p0 / dp;
            z -= dz;
            if dz.abs() < 1e-15 {
                break;
            }
        }
        x[i] = -z;
        x[n - 1 - i] = z;
        w[i] = 2.0 / ((1.0 - z * z) * dp * dp);
        w[n - 1 - i] = w[i];
    }
    (x, w)
}

const GL_MAX: usize = 8;

/// Cached Gauss-Legendre rules `1..=GL_MAX`.
fn gl_rule(n: usize) -> &'static (Vec<f64>, Vec<f64>) {
    static RULES: std::sync::OnceLock<Vec<(Vec<f64>, Vec<f64>)>> = std::sync::OnceLock::new();
    &RULES.get_or_init(|| (1..=GL_MAX).map(gauss_legendre).collect())[n.clamp(1, GL_MAX) - 1]
}

/// Quadrature order for an interval of length `len` against support radius `h`.
#[inline]
fn gl_order(len: f64, h: f64, max: usize) -> usize {
    ((2.0 + 3.0 * len / h).ceil() as usize).clamp(2, max)
}

/// Grid-cell index range `[lo, hi]` touched by `[c - h, c + h]` (cell `i` spans `[i, i + 1]`).
#[inline]
fn cell_span(c: f64, h: f64) -> (i64, i64) {
    let lo = (c - h).floor() as i64;
    let hi = ((c + h).ceil() as i64 - 1).max(lo);
    (lo, hi)
}

/// Maximum subdivision depth of [`rect_integral_2d`].
const ADAPT_MAX_DEPTH: u32 = 5;
/// Absolute tolerance of [`rect_integral_2d`] in units of the particle's mass fraction.
const ADAPT_TOL: f64 = 1e-8;
/// Minimum Gauss-Legendre order per axis on subdivided rectangles.
const ADAPT_MIN_ORDER: usize = 4;

/// True when the kernel is not smooth inside `rect = [xa, xb, ya, yb]`: it holds the particle
/// centre (where `Sigma` has `R^4 ln R` terms) or is cut by a circle where the piecewise kernel
/// changes form (`R = H`, and `R = H / 2` for the cubic spline).
fn rect_is_singular(kernel: SphKernel, px: f64, py: f64, h: f64, r: [f64; 4]) -> bool {
    let (dx, dy) = (px.clamp(r[0], r[1]) - px, py.clamp(r[2], r[3]) - py);
    let d_min = (dx * dx + dy * dy).sqrt();
    if d_min <= 0.0 {
        return true;
    }
    let fx = (r[0] - px).abs().max((r[1] - px).abs());
    let fy = (r[2] - py).abs().max((r[3] - py).abs());
    let d_max = (fx * fx + fy * fy).sqrt();
    pieces(kernel)
        .iter()
        .any(|&(_, q_hi, _)| d_min < q_hi * h && q_hi * h < d_max)
}

/// Tensor Gauss-Legendre integral of the projected kernel `Sigma(r / h)` over `rect`.
fn rect_gl_2d(kernel: SphKernel, px: f64, py: f64, h: f64, r: [f64; 4], min_order: usize) -> f64 {
    // near the support edge the kernel falls as a power of (H - R): resolve that scale
    let (ex, ey) = (px.clamp(r[0], r[1]) - px, py.clamp(r[2], r[3]) - py);
    let scale = (h - (ex * ex + ey * ey).sqrt()).clamp(1e-3 * h, h);
    let (gx_x, gx_w) = gl_rule(gl_order(r[1] - r[0], scale, GL_MAX).max(min_order));
    let (gy_x, gy_w) = gl_rule(gl_order(r[3] - r[2], scale, GL_MAX).max(min_order));
    let (cx, hx, cy, hy) = (
        0.5 * (r[0] + r[1]),
        0.5 * (r[1] - r[0]),
        0.5 * (r[2] + r[3]),
        0.5 * (r[3] - r[2]),
    );
    let inv_h = 1.0 / h;
    let mut acc = 0.0;
    for (&ty, &wy) in gy_x.iter().zip(gy_w) {
        let dy = cy + hy * ty - py;
        for (&tx, &wx) in gx_x.iter().zip(gx_w) {
            let dx = cx + hx * tx - px;
            acc += wx * wy * projected_kernel(kernel, (dx * dx + dy * dy).sqrt() * inv_h);
        }
    }
    acc * hx * hy
}

/// `int_rect Sigma(r / h) dx dy`. Rectangles where the kernel is smooth use one Gauss-Legendre
/// rule; the others are split in four until two levels agree to `ADAPT_TOL h^2`.
fn rect_integral_2d(kernel: SphKernel, px: f64, py: f64, h: f64, r: [f64; 4]) -> f64 {
    rect_adapt_2d(kernel, px, py, h, r, rect_gl_2d(kernel, px, py, h, r, 2), 0)
}

fn rect_adapt_2d(
    kernel: SphKernel,
    px: f64,
    py: f64,
    h: f64,
    r: [f64; 4],
    whole: f64,
    depth: u32,
) -> f64 {
    if depth >= ADAPT_MAX_DEPTH || !rect_is_singular(kernel, px, py, h, r) {
        return whole;
    }
    let (mx, my) = (0.5 * (r[0] + r[1]), 0.5 * (r[2] + r[3]));
    let kids = [
        [r[0], mx, r[2], my],
        [mx, r[1], r[2], my],
        [r[0], mx, my, r[3]],
        [mx, r[1], my, r[3]],
    ];
    let parts = kids.map(|k| rect_gl_2d(kernel, px, py, h, k, ADAPT_MIN_ORDER));
    let split: f64 = parts.iter().sum();
    if (split - whole).abs() <= ADAPT_TOL * h * h {
        return split;
    }
    kids.iter()
        .zip(parts)
        .map(|(&k, w)| rect_adapt_2d(kernel, px, py, h, k, w, depth + 1))
        .sum()
}

/// Mass fractions of one particle over the pixels of an `n x n` map.
///
/// `(px, py)` is the particle position and `h` its support radius, both in pixel units (pixel
/// `(ix, iy)` spans `[ix, ix + 1] x [iy, iy + 1]`). Appends `(iy * n + ix, fraction)` to `out`.
pub fn pixel_fractions(
    kernel: SphKernel,
    px: f64,
    py: f64,
    h: f64,
    n: usize,
    out: &mut Vec<(usize, f64)>,
) {
    pixel_fractions_rect(kernel, px, py, h, n, n, out)
}

/// [`pixel_fractions`] on an `gx x gy` grid (row-major `iy * gx + ix`).
///
/// Uses the tabulated cumulative projected kernel ([`FTable`]): every pixel integral is a
/// four-corner difference, so a cell costs one table lookup per pixel corner. A cell wholly inside
/// the grid deposits its mass exactly (the corner differences telescope).
pub fn pixel_fractions_rect(
    kernel: SphKernel,
    px: f64,
    py: f64,
    h: f64,
    gx: usize,
    gy: usize,
    out: &mut Vec<(usize, f64)>,
) {
    out.clear();
    let (lx, ly) = (gx as i64 - 1, gy as i64 - 1);
    if !(px.is_finite() && py.is_finite()) {
        return;
    }
    if !(h.is_finite() && h > 1e-9) {
        let (ix, iy) = (px.floor() as i64, py.floor() as i64);
        if (0..=lx).contains(&ix) && (0..=ly).contains(&iy) {
            out.push((iy as usize * gx + ix as usize, 1.0));
        }
        return;
    }
    let (x0, x1) = cell_span(px, h);
    let (y0, y1) = cell_span(py, h);
    let inside = x0 >= 0 && y0 >= 0 && x1 <= lx && y1 <= ly;
    let (xa, xb, ya, yb) = (x0.max(0), x1.min(lx), y0.max(0), y1.min(ly));
    if xa > xb || ya > yb {
        return;
    }
    let tab = ftable(kernel);
    let inv_h = 1.0 / h;
    let axis = |lo: i64, hi: i64, c: f64| -> Vec<FAxis> {
        (lo..=hi + 1).map(|i| FAxis::new((i as f64 - c) * inv_h)).collect()
    };
    let (ax, ay) = (axis(xa, xb, px), axis(ya, yb, py));
    let nx = ax.len();
    // distance from the cell centre to the nearest point of each pixel column / row: a pixel whose
    // nearest point is outside the support holds exactly nothing (also keeps masks symmetric)
    let near = |lo: i64, n: usize, c: f64| -> Vec<f64> {
        (0..n - 1).map(|k| (c.clamp((lo + k as i64) as f64, (lo + k as i64 + 1) as f64) - c).abs()).collect()
    };
    let (nxs, nys) = (near(xa, nx, px), near(ya, ay.len(), py));
    let h2 = h * h;
    let (mut prev, mut cur) = (vec![0.0; nx], vec![0.0; nx]);
    for (r, wy) in ay.iter().enumerate() {
        for (c, wx) in ax.iter().enumerate() {
            cur[c] = tab.eval(wx, wy);
        }
        if r > 0 {
            let iy = (ya + r as i64 - 1) as usize;
            let dy2 = nys[r - 1] * nys[r - 1];
            for c in 0..nx - 1 {
                if nxs[c] * nxs[c] + dy2 >= h2 {
                    continue;
                }
                // below ~1e-15 the table's rounding noise is all that is left of a pixel
                let f = cur[c + 1] - cur[c] - prev[c + 1] + prev[c];
                if f > 1e-15 {
                    out.push((iy * gx + (xa as usize + c), f));
                }
            }
        }
        std::mem::swap(&mut prev, &mut cur);
    }
    if inside {
        let sum: f64 = out.iter().map(|e| e.1).sum();
        if sum > 0.0 {
            let inv = 1.0 / sum;
            for e in out.iter_mut() {
                e.1 *= inv;
            }
        }
    }
}

/// Reference implementation of [`pixel_fractions_rect`]: adaptive Gauss-Legendre quadrature of the
/// closed-form projected kernel over every pixel. Slow (`O(footprint)` closed-form evaluations
/// with adaptive refinement); kept as the oracle the table version is validated against.
pub fn pixel_fractions_rect_adaptive(
    kernel: SphKernel,
    px: f64,
    py: f64,
    h: f64,
    gx: usize,
    gy: usize,
    out: &mut Vec<(usize, f64)>,
) {
    out.clear();
    let (lx, ly) = (gx as i64 - 1, gy as i64 - 1);
    if !(px.is_finite() && py.is_finite()) {
        return;
    }
    if !(h.is_finite() && h > 1e-9) {
        let (ix, iy) = (px.floor() as i64, py.floor() as i64);
        if (0..=lx).contains(&ix) && (0..=ly).contains(&iy) {
            out.push((iy as usize * gx + ix as usize, 1.0));
        }
        return;
    }
    let (x0, x1) = cell_span(px, h);
    let (y0, y1) = cell_span(py, h);
    let inside = x0 >= 0 && y0 >= 0 && x1 <= lx && y1 <= ly;
    let inv_h = 1.0 / h;
    let inv_h2 = inv_h * inv_h;
    let mut sum = 0.0;
    for iy in y0.max(0)..=y1.min(ly) {
        let (ya, yb) = ((iy as f64).max(py - h), ((iy + 1) as f64).min(py + h));
        let dy_near = (py.clamp(ya, yb) - py).abs();
        for ix in x0.max(0)..=x1.min(lx) {
            let (xa, xb) = ((ix as f64).max(px - h), ((ix + 1) as f64).min(px + h));
            let dx_near = (px.clamp(xa, xb) - px).abs();
            if dx_near * dx_near + dy_near * dy_near >= h * h {
                continue;
            }
            let acc = rect_integral_2d(kernel, px, py, h, [xa, xb, ya, yb]);
            let f = acc * inv_h2;
            if f > 0.0 {
                sum += f;
                out.push((iy as usize * gx + ix as usize, f));
            }
        }
    }
    if inside && sum > 0.0 {
        let inv = 1.0 / sum;
        for e in out.iter_mut() {
            e.1 *= inv;
        }
    }
}

/// Integral of the 3D kernel over the box `[xa, xb] x [ya, yb] x [za, zb]` (voxel units) for a
/// particle at `(gx, gy, gz)` with support `h`.
fn box_gl_3d(kernel: SphKernel, g: [f64; 3], h: f64, b: [[f64; 2]; 3]) -> f64 {
    const GL3_MAX: usize = 6;
    let e2: f64 = (0..3)
        .map(|k| (g[k].clamp(b[k][0], b[k][1]) - g[k]).powi(2))
        .sum();
    let scale = (h - e2.sqrt()).clamp(1e-3 * h, h);
    let rule = |k: usize| gl_rule(gl_order(b[k][1] - b[k][0], scale, GL3_MAX));
    let (rx, ry, rz) = (rule(0), rule(1), rule(2));
    let c: [f64; 3] = std::array::from_fn(|k| 0.5 * (b[k][0] + b[k][1]));
    let hw: [f64; 3] = std::array::from_fn(|k| 0.5 * (b[k][1] - b[k][0]));
    let inv_h = 1.0 / h;
    let mut acc = 0.0;
    for (&tz, &wz) in rz.0.iter().zip(&rz.1) {
        let dz = c[2] + hw[2] * tz - g[2];
        for (&ty, &wy) in ry.0.iter().zip(&ry.1) {
            let dy = c[1] + hw[1] * ty - g[1];
            let dyz2 = dy * dy + dz * dz;
            for (&tx, &wx) in rx.0.iter().zip(&rx.1) {
                let dx = c[0] + hw[0] * tx - g[0];
                acc += wx * wy * wz * kernel_3d(kernel, (dx * dx + dyz2).sqrt() * inv_h);
            }
        }
    }
    acc * hw[0] * hw[1] * hw[2] * inv_h * inv_h * inv_h
}

/// Same test as [`rect_is_singular`] for a voxel box: holds the particle centre or is cut by a
/// sphere where the piecewise kernel changes form.
fn box_is_singular(kernel: SphKernel, g: [f64; 3], h: f64, b: [[f64; 2]; 3]) -> bool {
    let (mut d_min2, mut d_max2) = (0.0, 0.0);
    for k in 0..3 {
        let d = g[k].clamp(b[k][0], b[k][1]) - g[k];
        let f = (b[k][0] - g[k]).abs().max((b[k][1] - g[k]).abs());
        d_min2 += d * d;
        d_max2 += f * f;
    }
    let (d_min, d_max) = (d_min2.sqrt(), d_max2.sqrt());
    d_min <= 0.0
        || pieces(kernel)
            .iter()
            .any(|&(_, q_hi, _)| d_min < q_hi * h && q_hi * h < d_max)
}

/// Kernel mass fraction inside box `b`: one Gauss-Legendre rule where the kernel is smooth,
/// otherwise split in eight until two levels agree to `ADAPT_TOL`.
fn box_integral_3d(kernel: SphKernel, g: [f64; 3], h: f64, b: [[f64; 2]; 3]) -> f64 {
    box_adapt_3d(kernel, g, h, b, box_gl_3d(kernel, g, h, b), 0)
}

fn box_adapt_3d(
    kernel: SphKernel,
    g: [f64; 3],
    h: f64,
    b: [[f64; 2]; 3],
    whole: f64,
    depth: u32,
) -> f64 {
    const MAX_DEPTH_3D: u32 = 3;
    if depth >= MAX_DEPTH_3D || !box_is_singular(kernel, g, h, b) {
        return whole;
    }
    let m: [f64; 3] = std::array::from_fn(|k| 0.5 * (b[k][0] + b[k][1]));
    let kids: [[[f64; 2]; 3]; 8] = std::array::from_fn(|i| {
        std::array::from_fn(|k| {
            if (i >> k) & 1 == 0 {
                [b[k][0], m[k]]
            } else {
                [m[k], b[k][1]]
            }
        })
    });
    let parts = kids.map(|c| box_gl_3d(kernel, g, h, c));
    let split: f64 = parts.iter().sum();
    if (split - whole).abs() <= ADAPT_TOL {
        return split;
    }
    kids.iter()
        .zip(parts)
        .map(|(&c, w)| box_adapt_3d(kernel, g, h, c, w, depth + 1))
        .sum()
}

/// One particle for [`deposit_cube`]: position and support in voxel units, plus the two quantities
/// it carries (`num` is deposited as a total; `den` is the weight for intensive fields).
#[derive(Debug, Clone, Copy)]
pub struct CubeParticle {
    pub g: [f64; 3],
    pub h: f64,
    pub num: f64,
    pub den: f64,
}

/// Deposit particles on an `n^3` x-fastest grid (`ix + n * (iy + n * iz)`, voxel `i` spans
/// `[i, i + 1]` per axis). Returns per-voxel totals `(sum num_i f_i, sum den_i f_i)` where `f_i` is
/// the particle's exact voxel fraction. `den` is empty when `with_den` is false.
pub fn deposit_cube(
    kernel: SphKernel,
    parts: &[CubeParticle],
    n: usize,
    with_den: bool,
) -> (Vec<f64>, Vec<f64>) {
    use rayon::prelude::*;
    let last = n as i64 - 1;
    let n2 = n * n;
    let spans = |p: &CubeParticle| -> [(i64, i64); 3] {
        std::array::from_fn(|k| cell_span(p.g[k], p.h.max(1e-9)))
    };
    let bounds = |p: &CubeParticle, i: [i64; 3]| -> Option<[[f64; 2]; 3]> {
        let mut b = [[0.0; 2]; 3];
        let mut d2 = 0.0;
        for k in 0..3 {
            b[k] = [
                (i[k] as f64).max(p.g[k] - p.h),
                ((i[k] + 1) as f64).min(p.g[k] + p.h),
            ];
            let d = p.g[k].clamp(b[k][0], b[k][1]) - p.g[k];
            d2 += d * d;
        }
        (d2 < p.h * p.h).then_some(b)
    };
    // Pass 1: normaliser (sum of voxel integrals) for particles wholly inside the grid.
    let norm: Vec<f64> = parts
        .par_iter()
        .map(|p| {
            if p.h.is_nan() || p.h <= 1e-9 {
                return 1.0;
            }
            let s = spans(p);
            if s.iter().any(|&(lo, hi)| lo < 0 || hi > last) {
                return 1.0;
            }
            let mut sum = 0.0;
            for iz in s[2].0..=s[2].1 {
                for iy in s[1].0..=s[1].1 {
                    for ix in s[0].0..=s[0].1 {
                        if let Some(b) = bounds(p, [ix, iy, iz]) {
                            sum += box_integral_3d(kernel, p.g, p.h, b);
                        }
                    }
                }
            }
            if sum > 0.0 {
                sum
            } else {
                1.0
            }
        })
        .collect();
    let mut num = vec![0.0; n * n2];
    let mut den = if with_den {
        vec![0.0; n * n2]
    } else {
        Vec::new()
    };
    // Pass 2: z-slab parallel accumulation.
    let fill = |iz: usize, num_s: &mut [f64], mut den_s: Option<&mut [f64]>| {
        let izi = iz as i64;
        for (p, &nm) in parts.iter().zip(&norm) {
            if p.h.is_nan() || p.h <= 1e-9 {
                let i: [i64; 3] = std::array::from_fn(|k| p.g[k].floor() as i64);
                if i[2] == izi && (0..=last).contains(&i[0]) && (0..=last).contains(&i[1]) {
                    let v = i[0] as usize + n * i[1] as usize;
                    num_s[v] += p.num;
                    if let Some(d) = den_s.as_deref_mut() {
                        d[v] += p.den;
                    }
                }
                continue;
            }
            let s = spans(p);
            if izi < s[2].0 || izi > s[2].1 {
                continue;
            }
            let inv = 1.0 / nm;
            for iy in s[1].0.max(0)..=s[1].1.min(last) {
                for ix in s[0].0.max(0)..=s[0].1.min(last) {
                    if let Some(b) = bounds(p, [ix, iy, izi]) {
                        let f = box_integral_3d(kernel, p.g, p.h, b) * inv;
                        let v = ix as usize + n * iy as usize;
                        num_s[v] += p.num * f;
                        if let Some(d) = den_s.as_deref_mut() {
                            d[v] += p.den * f;
                        }
                    }
                }
            }
        }
    };
    if with_den {
        num.par_chunks_mut(n2)
            .zip(den.par_chunks_mut(n2))
            .enumerate()
            .for_each(|(iz, (a, d))| fill(iz, a, Some(d)));
    } else {
        num.par_chunks_mut(n2)
            .enumerate()
            .for_each(|(iz, a)| fill(iz, a, None));
    }
    (num, den)
}

#[cfg(test)]
mod tests {
    use super::*;

    const KERNELS: [SphKernel; 2] = [SphKernel::CubicSpline, SphKernel::WendlandC2];

    /// Composite Simpson on `[a, b]` with `m` (even) intervals.
    fn simpson(f: impl Fn(f64) -> f64, a: f64, b: f64, m: usize) -> f64 {
        let h = (b - a) / m as f64;
        let mut s = f(a) + f(b);
        for i in 1..m {
            s += f(a + i as f64 * h) * if i % 2 == 1 { 4.0 } else { 2.0 };
        }
        s * h / 3.0
    }

    #[test]
    fn kernels_are_normalised_in_3d_and_2d() {
        for k in KERNELS {
            let m3 = simpson(|r| 4.0 * PI * r * r * kernel_3d(k, r), 0.0, 1.0, 20_000);
            assert!((m3 - 1.0).abs() < 1e-10, "{k:?} 3D norm {m3}");
            let m2 = simpson(|r| 2.0 * PI * r * projected_kernel(k, r), 0.0, 1.0, 20_000);
            assert!((m2 - 1.0).abs() < 1e-9, "{k:?} 2D norm {m2}");
        }
    }

    #[test]
    fn projected_kernel_matches_direct_line_integral_and_central_values() {
        // Central columns: Sigma(0) = 6 / pi (cubic), 7 / pi (Wendland C2), for H = 1.
        assert!((projected_kernel(SphKernel::CubicSpline, 0.0) - 6.0 / PI).abs() < 1e-13);
        assert!((projected_kernel(SphKernel::WendlandC2, 0.0) - 7.0 / PI).abs() < 1e-13);
        for k in KERNELS {
            for &r in &[1e-6, 0.1, 0.3, 0.49, 0.5, 0.51, 0.7, 0.95, 0.999] {
                let zmax = (1.0f64 - r * r).sqrt();
                let direct =
                    2.0 * simpson(|z| kernel_3d(k, (r * r + z * z).sqrt()), 0.0, zmax, 200_000);
                let closed = projected_kernel(k, r);
                assert!(
                    (closed - direct).abs() < 1e-9 * (1.0 + direct),
                    "{k:?} R={r}: closed {closed} direct {direct}"
                );
            }
        }
    }

    #[test]
    fn gauss_legendre_integrates_polynomials_exactly() {
        for n in 1..=GL_MAX {
            let (x, w) = gl_rule(n);
            for p in 0..(2 * n) {
                let got: f64 = x
                    .iter()
                    .zip(w)
                    .map(|(&xi, &wi)| wi * xi.powi(p as i32))
                    .sum();
                let want = if p % 2 == 0 {
                    2.0 / (p as f64 + 1.0)
                } else {
                    0.0
                };
                assert!((got - want).abs() < 1e-13, "n={n} p={p}");
            }
        }
    }

    #[test]
    fn pixel_fractions_conserve_mass_for_any_h_over_pixel() {
        let mut out = Vec::new();
        for k in KERNELS {
            for &h in &[0.05_f64, 0.1, 0.37, 1.0, 2.6, 10.0, 31.0] {
                let n = (2.0 * h).ceil() as usize + 8;
                let c = 0.5 * n as f64 + 0.123;
                pixel_fractions(k, c, c - 0.31, h, n, &mut out);
                let s: f64 = out.iter().map(|e| e.1).sum();
                assert!((s - 1.0).abs() < 1e-12, "{k:?} h={h}: {s}");
            }
            // Particle centred on the left map edge keeps half its mass (by symmetry), to quadrature
            // accuracy (edge particles are not renormalised).
            pixel_fractions(k, 0.0, 20.5, 4.0, 41, &mut out);
            let s: f64 = out.iter().map(|e| e.1).sum();
            assert!((s - 0.5).abs() < 1e-5, "{k:?} edge half: {s}");
        }
    }

    /// Brute-force pixel integral of the projected kernel on an `m x m` midpoint grid.
    fn brute_pixel(k: SphKernel, px: f64, py: f64, h: f64, ix: i64, iy: i64, m: usize) -> f64 {
        let d = 1.0 / m as f64;
        let mut s = 0.0;
        for a in 0..m {
            let y = iy as f64 + (a as f64 + 0.5) * d - py;
            for b in 0..m {
                let x = ix as f64 + (b as f64 + 0.5) * d - px;
                s += projected_kernel(k, (x * x + y * y).sqrt() / h);
            }
        }
        s * d * d / (h * h)
    }

    #[test]
    fn isolated_wendland_column_matches_analytic_within_0p1_percent() {
        let k = SphKernel::WendlandC2;
        let mut out = Vec::new();
        for &h in &[0.1_f64, 1.0, 10.0, 100.0] {
            let n = (2.0 * h).ceil() as usize + 4;
            let c = 0.5 * n as f64 + 0.25;
            pixel_fractions(k, c, c, h, n, &mut out);
            let ic = c.floor() as i64;
            let got = out
                .iter()
                .find(|e| e.0 == ic as usize * n + ic as usize)
                .map_or(0.0, |e| e.1);
            // Reference: the analytic Sigma integrated over the pixel by brute force. For a
            // pixel much smaller than H this tends to the central column 7 / (pi H^2).
            let want = if h >= 100.0 {
                7.0 / (PI * h * h)
            } else {
                brute_pixel(k, c, c, h, ic, ic, 1000)
            };
            assert!(
                (got - want).abs() <= 1e-3 * want,
                "h/pix={h}: got {got} want {want}"
            );
        }
    }

    #[test]
    fn deposit_cube_conserves_mass_and_keeps_edge_fraction() {
        let n = 24;
        let mut parts = Vec::new();
        let mut want = 0.0;
        for (i, &h) in [0.2, 0.9, 1.7, 3.3, 6.0, 0.0].iter().enumerate() {
            let m = 1.0 + i as f64;
            want += m;
            let c = 12.0 + 0.37 * i as f64;
            parts.push(CubeParticle {
                g: [c, c - 0.5, c + 0.2],
                h,
                num: m,
                den: 2.0 * m,
            });
        }
        for k in KERNELS {
            let (num, den) = deposit_cube(k, &parts, n, true);
            let s: f64 = num.iter().sum();
            let sd: f64 = den.iter().sum();
            assert!((s - want).abs() < 1e-10 * want, "{k:?}: {s} vs {want}");
            assert!((sd - 2.0 * want).abs() < 1e-10 * want);
            // Particle centred on a face keeps half its mass.
            let edge = [CubeParticle {
                g: [0.0, 12.0, 12.0],
                h: 3.0,
                num: 1.0,
                den: 0.0,
            }];
            let (e, _) = deposit_cube(k, &edge, n, false);
            let se: f64 = e.iter().sum();
            assert!((se - 0.5).abs() < 1e-4, "{k:?} edge: {se}");
        }
    }

    /// Comparison against pixel-centre rendering; numbers quoted in `docs/SPH_DEPOSITION.md`
    /// (`cargo test -p cgs-core --lib splash_style_comparison -- --nocapture`).
    #[test]
    fn splash_style_comparison() {
        let k = SphKernel::CubicSpline;
        let mut out = Vec::new();
        println!("H/pix  exact_sum  centre_sum  centre_pix_err  fast_pix_err");
        for &h in &[0.1_f64, 0.25, 0.5, 1.0, 2.0, 5.0, 20.0] {
            let n = (2.0 * h).ceil() as usize + 6;
            let (px, py) = (0.5 * n as f64 + 0.3, 0.5 * n as f64 + 0.2);
            pixel_fractions(k, px, py, h, n, &mut out);
            let exact = |p: usize| out.iter().find(|e| e.0 == p).map_or(0.0, |e| e.1);
            let exact_sum: f64 = out.iter().map(|e| e.1).sum();
            // SPLASH-style: projected kernel sampled at pixel centres, times the pixel area.
            let centre = |ix: usize, iy: usize| {
                let (dx, dy) = (ix as f64 + 0.5 - px, iy as f64 + 0.5 - py);
                projected_kernel(k, (dx * dx + dy * dy).sqrt() / h) / (h * h)
            };
            // Repo fast map path: 2D M4 weights on support max(H, 1.35 pix), renormalised.
            let r = h.max(1.35);
            let m4 = |ix: usize, iy: usize| {
                let (dx, dy) = (ix as f64 + 0.5 - px, iy as f64 + 0.5 - py);
                crate::projections::m4_kernel_weight((dx * dx + dy * dy).sqrt() / r)
            };
            let (mut c_sum, mut f_sum) = (0.0, 0.0);
            for iy in 0..n {
                for ix in 0..n {
                    c_sum += centre(ix, iy);
                    f_sum += m4(ix, iy);
                }
            }
            let (ic, jc) = (px.floor() as usize, py.floor() as usize);
            let e = exact(jc * n + ic);
            let c_err = centre(ic, jc) / e - 1.0;
            let f_err = m4(ic, jc) / f_sum / e - 1.0;
            println!("{h:5}  {exact_sum:.12}  {c_sum:10.6}  {c_err:+14.4e}  {f_err:+12.4e}");
            assert!((exact_sum - 1.0).abs() < 1e-12);
            if h <= 0.25 {
                // no pixel centre inside the support: pixel-centre sampling drops the particle
                assert_eq!(c_sum, 0.0);
            }
            if h >= 20.0 {
                // Projected 3D M4 lookup eliminates the 4.8% (1 - 20/21) central bias of 2D M4.
                assert!(
                    f_err.abs() < 5e-3,
                    "fast_pix_err at H/pix={h} should be <0.5%, got {f_err:+.4e}"
                );
            }
        }
    }

    #[test]
    fn projected_cubic_spline_weight_matches_closed_form_and_budget_checks() {
        let s0 = projected_kernel(SphKernel::CubicSpline, 0.0);
        assert_eq!(projected_cubic_spline_weight(0.0), 1.0);
        assert_eq!(projected_cubic_spline_weight(1.0), 0.0);
        assert_eq!(projected_cubic_spline_weight(1.5), 0.0);
        for i in 0..=100 {
            let q = i as f64 / 100.0;
            let exact = projected_kernel(SphKernel::CubicSpline, q) / s0;
            let got = projected_cubic_spline_weight(q);
            assert!(
                (got - exact).abs() < 1e-5,
                "q={q}: got {got}, exact {exact}"
            );
        }
        assert!(check_exact_2d_budget(100, DEFAULT_EXACT_2D_EVAL_BUDGET).is_ok());
        assert!(check_exact_2d_budget(DEFAULT_EXACT_2D_EVAL_BUDGET + 1, DEFAULT_EXACT_2D_EVAL_BUDGET).is_err());
        assert!(check_exact_3d_budget(100, DEFAULT_EXACT_3D_EVAL_BUDGET).is_ok());
        assert!(check_exact_3d_budget(DEFAULT_EXACT_3D_EVAL_BUDGET + 1, DEFAULT_EXACT_3D_EVAL_BUDGET).is_err());
    }

    #[test]
    fn every_pixel_matches_brute_force_integral() {
        // Off-centre pixels, including those cut by the support circle and (cubic) by R = H/2,
        // against a fine midpoint integral of the closed-form projected kernel.
        let mut out = Vec::new();
        for k in KERNELS {
            for &(h, m) in &[(0.05_f64, 400_usize), (0.3, 400), (1.6, 400), (3.0, 300)] {
                let n = (2.0 * h).ceil() as usize + 6;
                let (px, py) = (0.5 * n as f64 + 0.13, 0.5 * n as f64 + 0.71);
                pixel_fractions(k, px, py, h, n, &mut out);
                for &(p, f) in &out {
                    let (ix, iy) = ((p % n) as i64, (p / n) as i64);
                    // midpoint rule over pixel ∩ support box, so the grid resolves small kernels
                    let r = [
                        (ix as f64).max(px - h),
                        ((ix + 1) as f64).min(px + h),
                        (iy as f64).max(py - h),
                        ((iy + 1) as f64).min(py + h),
                    ];
                    let (dx, dy) = ((r[1] - r[0]) / m as f64, (r[3] - r[2]) / m as f64);
                    let mut want = 0.0;
                    for a in 0..m {
                        let y = r[2] + (a as f64 + 0.5) * dy - py;
                        for c in 0..m {
                            let x = r[0] + (c as f64 + 0.5) * dx - px;
                            want += projected_kernel(k, (x * x + y * y).sqrt() / h);
                        }
                    }
                    want *= dx * dy / (h * h);
                    assert!(
                        (f - want).abs() < 1e-5,
                        "{k:?} h={h} pix ({ix},{iy}): {f} vs {want}"
                    );
                    if want > 1e-3 {
                        assert!(
                            (f / want - 1.0).abs() < 2e-4,
                            "{k:?} h={h} ({ix},{iy}): {f} vs {want}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn voxel_integrals_match_brute_force() {
        let g = [5.13, 5.71, 5.5];
        for k in KERNELS {
            let h = 1.0;
            for iz in 4..7_i64 {
                for iy in 4..7_i64 {
                    for ix in 4..7_i64 {
                        let b: [[f64; 2]; 3] = std::array::from_fn(|q| {
                            let i = [ix, iy, iz][q] as f64;
                            [i.max(g[q] - h), (i + 1.0).min(g[q] + h)]
                        });
                        let got = box_integral_3d(k, g, h, b);
                        let brute = |m: usize| {
                            let d: [f64; 3] =
                                std::array::from_fn(|q| (b[q][1] - b[q][0]) / m as f64);
                            let mut s = 0.0;
                            for a in 0..m {
                                let z = b[2][0] + (a as f64 + 0.5) * d[2] - g[2];
                                for c in 0..m {
                                    let y = b[1][0] + (c as f64 + 0.5) * d[1] - g[1];
                                    for e in 0..m {
                                        let x = b[0][0] + (e as f64 + 0.5) * d[0] - g[0];
                                        s += kernel_3d(k, (x * x + y * y + z * z).sqrt() / h);
                                    }
                                }
                            }
                            s * d[0] * d[1] * d[2] / (h * h * h)
                        };
                        // Richardson-extrapolated midpoint rule (removes the O(step^2) term)
                        let want = (4.0 * brute(80) - brute(40)) / 3.0;
                        assert!(
                            (got - want).abs() < 2e-4 * want.max(1e-2),
                            "{k:?} ({ix},{iy},{iz}): {got} vs {want}"
                        );
                    }
                }
            }
        }
    }

    /// Midpoint integral of the projected kernel over one pixel (`m x m` samples), in mass fraction.
    fn brute_pixel_clipped(k: SphKernel, px: f64, py: f64, h: f64, ix: i64, iy: i64, m: usize) -> f64 {
        let r = [
            (ix as f64).max(px - h),
            ((ix + 1) as f64).min(px + h),
            (iy as f64).max(py - h),
            ((iy + 1) as f64).min(py + h),
        ];
        if r[1] <= r[0] || r[3] <= r[2] {
            return 0.0;
        }
        let (dx, dy) = ((r[1] - r[0]) / m as f64, (r[3] - r[2]) / m as f64);
        let mut s = 0.0;
        for a in 0..m {
            let y = r[2] + (a as f64 + 0.5) * dy - py;
            for c in 0..m {
                let x = r[0] + (c as f64 + 0.5) * dx - px;
                s += projected_kernel(k, (x * x + y * y).sqrt() / h);
            }
        }
        s * dx * dy / (h * h)
    }

    #[test]
    fn table_total_is_unity_before_normalisation() {
        for k in KERNELS {
            let (_, total) = FTable::build(k);
            assert!((total - 1.0).abs() < 1e-8, "{k:?}: projected kernel integrates to {total}");
        }
    }

    #[test]
    fn projected_kernel_equals_line_of_sight_integral_of_3d_kernel() {
        // analytic check of the projection itself: Gauss-Legendre over z of kernel_3d
        let (gx, gw) = gauss_legendre(8);
        for k in KERNELS {
            for &r in &[0.0_f64, 0.1, 0.37, 0.5, 0.63, 0.9, 0.999] {
                let zmax = (1.0 - r * r).sqrt();
                let mut s = 0.0;
                // split at the cubic-spline break R^2 + z^2 = 1/4 so each piece is smooth
                let mut cuts = vec![0.0, zmax];
                if r < 0.5 {
                    cuts.insert(1, (0.25 - r * r).sqrt());
                }
                for w in cuts.windows(2) {
                    let (c, hw) = (0.5 * (w[0] + w[1]), 0.5 * (w[1] - w[0]));
                    for (t, wt) in gx.iter().zip(&gw) {
                        let z = c + hw * t;
                        s += wt * hw * kernel_3d(k, (r * r + z * z).sqrt());
                    }
                }
                let want = 2.0 * s;
                let got = projected_kernel(k, r);
                assert!((got - want).abs() < 1e-8 * want.max(1e-3), "{k:?} R={r}: {got} vs {want}");
            }
        }
    }

    #[test]
    fn table_matches_adaptive_quadrature_and_direct_integration() {
        let mut fast = Vec::new();
        let mut slow = Vec::new();
        let mut worst = 0.0_f64;
        for k in KERNELS {
            for &h in &[0.05_f64, 0.3, 0.9, 1.6, 3.0, 11.0] {
                let n = (2.0 * h).ceil() as usize + 6;
                let (px, py) = (0.5 * n as f64 + 0.13, 0.5 * n as f64 + 0.71);
                pixel_fractions_rect(k, px, py, h, n, n, &mut fast);
                pixel_fractions_rect_adaptive(k, px, py, h, n, n, &mut slow);
                let peak = slow.iter().map(|e| e.1).fold(0.0, f64::max);
                let get = |v: &[(usize, f64)], p: usize| v.iter().find(|e| e.0 == p).map_or(0.0, |e| e.1);
                for p in 0..n * n {
                    let (a, b) = (get(&fast, p), get(&slow, p));
                    if b > 1e-3 * peak {
                        let rel = (a / b - 1.0).abs();
                        worst = worst.max(rel);
                        assert!(rel < 1e-4, "{k:?} h={h} p={p}: {a} vs {b} (rel {rel:.2e})");
                    }
                    // the adaptive reference is itself off by up to ~4e-6 per pixel (checked against an 800^2
                    // midpoint integral: the table is the closer of the two)
                    assert!((a - b).abs() < 2e-5 * peak.max(1e-3), "{k:?} h={h} p={p}: {a} vs {b}");
                }
            }
        }
        println!("table vs adaptive: worst relative error {worst:.3e}");
    }

    #[test]
    fn huge_footprints_match_direct_integration_at_sampled_pixels() {
        // support up to 1024 pixels: pixel / support = 1/1024 and finer
        let mut out = Vec::new();
        let mut worst = 0.0_f64;
        for k in KERNELS {
            for &h in &[40.0_f64, 200.0, 1024.0] {
                let n = (2.0 * h).ceil() as usize + 4;
                let (px, py) = (0.5 * n as f64 + 0.37, 0.5 * n as f64 - 0.21);
                pixel_fractions_rect(k, px, py, h, n, n, &mut out);
                let peak = out.iter().map(|e| e.1).fold(0.0, f64::max);
                for &(dx, dy) in &[(0.0, 0.0), (3.0, -2.0), (0.3 * h, 0.1 * h), (-0.5 * h, 0.2 * h), (0.8 * h, -0.4 * h)] {
                    let (ix, iy) = ((px + dx).floor() as i64, (py + dy).floor() as i64);
                    let want = brute_pixel_clipped(k, px, py, h, ix, iy, 24);
                    let got = out.iter().find(|e| e.0 == iy as usize * n + ix as usize).map_or(0.0, |e| e.1);
                    if want > 1e-2 * peak {
                        let rel = (got / want - 1.0).abs();
                        worst = worst.max(rel);
                        assert!(rel < 1e-4, "{k:?} h={h} ({dx},{dy}): {got} vs {want} (rel {rel:.2e})");
                    }
                }
            }
        }
        println!("table vs direct integration, h up to 1024 px: worst relative error {worst:.3e}");
    }

    #[test]
    fn every_inside_cell_conserves_mass_to_rounding() {
        // random positions and sizes from sub-pixel to 300 pixels, wholly inside the grid
        let mut state = 0x9e3779b97f4a7c15_u64;
        let mut rnd = move || {
            state ^= state << 13;
            state ^= state >> 7;
            state ^= state << 17;
            (state >> 11) as f64 / (1u64 << 53) as f64
        };
        let mut out = Vec::new();
        for k in KERNELS {
            for _ in 0..200 {
                let h = 10f64.powf(-2.0 + 4.5 * rnd());
                let n = (2.0 * h).ceil() as usize + 8;
                let (px, py) = (h + 2.0 + rnd() * (n as f64 - 2.0 * h - 4.0).max(0.0), h + 2.0 + rnd() * (n as f64 - 2.0 * h - 4.0).max(0.0));
                pixel_fractions_rect(k, px, py, h, n, n, &mut out);
                let sum: f64 = out.iter().map(|e| e.1).sum();
                assert!((sum - 1.0).abs() < 1e-10, "{k:?} h={h}: sum {sum} (summation of up to 1e6 terms)");
                assert!(out.iter().all(|e| e.1 > 0.0));
            }
        }
    }

    #[test]
    fn edge_cells_deposit_their_in_grid_fraction() {
        // a cell straddling the grid edge keeps the true in-grid mass (no renormalisation)
        let k = SphKernel::CubicSpline;
        let (mut cut, mut full) = (Vec::new(), Vec::new());
        let (n, h) = (20usize, 6.0);
        // same cell on a big grid: reference total, and the part that falls in x < 20
        pixel_fractions_rect(k, 17.3, 30.2, h, 80, 80, &mut full);
        pixel_fractions_rect(k, 17.3, 30.2, h, n, 80, &mut cut);
        let in_grid: f64 = full.iter().filter(|e| e.0 % 80 < n).map(|e| e.1).sum();
        let got: f64 = cut.iter().map(|e| e.1).sum();
        assert!(got < 1.0 - 1e-3 && (got - in_grid).abs() < 1e-12, "{got} vs {in_grid}");
    }

    #[test]
    fn single_cell_column_density_is_the_analytic_projection() {
        // pixel fraction / pixel area == int rho dz = M * Sigma(R/H) / H^2 for pixels small against H
        let (h, n) = (50.0_f64, 140usize);
        let (px, py) = (70.0, 70.0);
        let mut out = Vec::new();
        for k in KERNELS {
            pixel_fractions_rect(k, px, py, h, n, n, &mut out);
            let mut checked = 0;
            for &(p, f) in &out {
                let (cx, cy) = ((p % n) as f64 + 0.5 - px, (p / n) as f64 + 0.5 - py);
                let r = (cx * cx + cy * cy).sqrt() / h;
                let analytic = projected_kernel(k, r) / (h * h);
                if analytic > 0.2 * projected_kernel(k, 0.0) / (h * h) {
                    // midpoint of a pixel vs its integral differs at O(pixel^2) curvature
                    assert!((f / analytic - 1.0).abs() < 5e-4, "{k:?} R/H={r}: {f} vs {analytic}");
                    checked += 1;
                }
            }
            assert!(checked > 1000);
        }
    }

    #[test]
    fn budget_is_time_based_and_configurable() {
        assert_eq!(parse_budget(None), DEFAULT_EXACT_2D_TIME_BUDGET_S);
        assert_eq!(parse_budget(Some(" 7.5 ")), 7.5);
        for bad in ["0", "-3", "abc", "nan", "inf", ""] {
            assert_eq!(parse_budget(Some(bad)), DEFAULT_EXACT_2D_TIME_BUDGET_S, "{bad}");
        }
        assert!(exact_2d_ns_per_eval() > 0.5);
        // The old refusal (2.5e8 evaluations at 512^2) passes once the budget covers the measured cost
        // (the check is time based, so the test must not assume how fast this machine is: a slow shared CI
        // runner calibrates more ns per evaluation and failed the earlier fixed 30 s assertion); huge work still fails.
        let need_s = estimate_exact_2d_seconds(250_000_000); // includes the pool size and parallel efficiency the check uses
        assert!(with_exact_budget_s(need_s * 2.0 + 1.0, || check_exact_2d_time_budget(250_000_000)).is_ok());
        assert!(with_exact_budget_s(need_s * 0.5, || check_exact_2d_time_budget(250_000_000)).is_err());
        let err = with_exact_budget_s(30.0, || check_exact_2d_time_budget(u64::MAX / 4)).unwrap_err();
        assert!(err.contains("work budget exceeded") && err.contains(EXACT_BUDGET_ENV), "{err}");
        assert!(with_exact_budget_s(1e-9, || check_exact_2d_time_budget(1_000_000)).is_err());
        // the count form agrees with the time form to rounding
        let b = with_exact_budget_s(30.0, exact_2d_eval_budget);
        assert!(with_exact_budget_s(30.0, || check_exact_2d_time_budget(b - b / 100)).is_ok());
        assert!(with_exact_budget_s(30.0, || check_exact_2d_time_budget(b + b / 100)).is_err());
    }

    #[test]
    fn no_pixel_outside_the_support_circle_gets_mass() {
        // corner pixels of the support box lie outside the circle: they must stay empty so that
        // masks are symmetric under rotation and `cells_used` / coverage are not polluted by noise
        let mut out = Vec::new();
        for k in KERNELS {
            for &h in &[2.5_f64, 7.3, 40.0] {
                let n = (2.0 * h).ceil() as usize + 6;
                let (px, py) = (0.5 * n as f64 + 0.21, 0.5 * n as f64 + 0.43);
                pixel_fractions_rect(k, px, py, h, n, n, &mut out);
                let mut corners = 0;
                for iy in 0..n {
                    for ix in 0..n {
                        let nx = px.clamp(ix as f64, ix as f64 + 1.0) - px;
                        let ny = py.clamp(iy as f64, iy as f64 + 1.0) - py;
                        if nx * nx + ny * ny >= h * h {
                            corners += 1;
                            assert!(out.iter().all(|e| e.0 != iy * n + ix), "{k:?} h={h} ({ix},{iy}) outside support got mass");
                        }
                    }
                }
                assert!(corners > 4);
            }
        }
    }

    #[test]
    fn eval_count_is_the_support_box_clipped_to_the_grid() {
        // x span 7..=12 (6 columns), y span 8..=13 (6 rows)
        assert_eq!(exact_2d_pixel_evals(10.3, 10.6, 2.5, 40), 36);
        // clipped by the left edge: columns 0..=2 only (3), rows unchanged
        assert_eq!(exact_2d_pixel_evals_rect(0.4, 10.6, 2.5, 40, 40), 3 * 6);
        // wholly outside the grid
        assert_eq!(exact_2d_pixel_evals(-9.0, 10.0, 2.5, 40), 0);
        // never fewer evaluations than pixels that receive mass
        let mut out = Vec::new();
        pixel_fractions_rect(SphKernel::CubicSpline, 10.3, 10.6, 2.5, 40, 40, &mut out);
        assert!(out.len() as u64 <= 36);
    }

    #[test]
    fn table_build_needs_no_rayon_worker() {
        // Every worker of the global pool is parked; the build must still finish. A parallel build
        // deadlocks here (and in the server, where workers wait on the table's OnceLock).
        use std::sync::mpsc;
        use std::time::Duration;
        let n = rayon::current_num_threads();
        let (release_tx, release_rx) = mpsc::channel::<()>();
        let release_rx = std::sync::Arc::new(std::sync::Mutex::new(release_rx));
        let (parked_tx, parked_rx) = mpsc::channel::<()>();
        for _ in 0..n {
            let (rx, p) = (release_rx.clone(), parked_tx.clone());
            rayon::spawn(move || {
                p.send(()).unwrap();
                // one worker at a time waits for the release signal, the rest wait on the lock
                let _ = rx.lock().unwrap().recv_timeout(Duration::from_secs(60));
            });
        }
        for _ in 0..n {
            parked_rx.recv_timeout(Duration::from_secs(30)).expect("workers parked");
        }
        let (done_tx, done_rx) = mpsc::channel();
        std::thread::spawn(move || {
            let (_, total) = FTable::build(SphKernel::CubicSpline);
            let _ = done_tx.send(total);
        });
        let got = done_rx.recv_timeout(Duration::from_secs(30));
        for _ in 0..n {
            let _ = release_tx.send(());
        }
        let total = got.expect("FTable::build waited for a rayon worker");
        assert!((total - 1.0).abs() < 1e-8);
    }
}
