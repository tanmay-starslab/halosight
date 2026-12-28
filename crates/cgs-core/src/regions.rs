//! Pure-Rust CARTA & DS9-Grade 2D Observatory Inspector Engine (`Wave 39B`).
//!
//! Provides:
//! 1. **2D Region Geometries (`Region2D`)**: `Circle`, `Annulus`, rotated `Box`, concave `Polygon`,
//!    and oriented `Slit` with exact pixel membership evaluation.
//! 2. **Exact Region Statistics (`compute_region_stats`)**: pixel count, sum, mean, median,
//!    standard deviation, robust MAD RMS (`1.4826 * MAD`), min/max + peak/min coordinates,
//!    SNR, 64-bin intensity histogram, and azimuthal radial profile.
//! 3. **Position-Velocity (PV) Diagram Extractor (`extract_pv_slice`)**: bilinear spatial
//!    interpolation along any oriented slit `(x0, y0) -> (x1, y1)` averaging perpendicular across
//!    `width_px` for every spectral channel `k`, returning calibrated `(offset_kpc, offset_arcsec,
//!    velocity_kms)` 2D PV arrays and intensity-weighted rotation-curve centroids.
//! 4. **Planck 2018 Angular Diameter Distance & WCS Calibration**: exact flat-$\Lambda$CDM
//!    ($H_0 = 67.66\,\mathrm{km\,s^{-1}\,Mpc^{-1}}$, $\Omega_m = 0.3111$, $\Omega_\Lambda = 0.6889$)
//!    16-point Gauss-Legendre angular diameter distance $D_A(z)$ [Mpc] and `kpc / arcsec`.
//! 5. **DS9 `.reg` Parser & Exporter (`parse_ds9_regions` / `format_ds9_regions`)**: lossless
//!    round-trip for DS9 version 4.1 headers, coordinate frames (`image`, `physical`, `fk5`), and
//!    `circle`, `annulus`, `box`, `polygon`, `line` regions.

use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::fmt::Write as FmtWrite;

/// Speed of light in vacuum [km/s].
pub const C_KMS: f64 = 299_792.458;
/// Arcseconds per radian (`180 * 3600 / pi`).
pub const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;
/// Canonical Planck 2018 Hubble constant $H_0$ [km s^-1 Mpc^-1] (Planck Collaboration VI 2020, Table 2).
pub const PLANCK18_H0: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Canonical Planck 2018 matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Canonical Planck 2018 dark energy density parameter $\Omega_\Lambda$ (flat $\Lambda$CDM).
pub const PLANCK18_OMEGA_LAMBDA: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// Gaussian-consistent MAD-to-RMS scale factor (`1 / Phi^{-1}(0.75)`).
pub const MAD_TO_RMS: f64 = 1.4826;

const MAX_DS9_INPUT_BYTES: usize = 4 * 1024 * 1024;
const MAX_DS9_REGIONS: usize = 10_000;
const MAX_DS9_POLYGON_VERTICES: usize = 4_096;
const MAX_REGION_PREALLOC_ELEMS: usize = 65_536;

fn default_slit_width() -> f64 {
    3.0
}

/// 2D astronomical region geometry in 0-based image pixel coordinates where pixel `(ix, iy)`
/// spans `[ix, ix + 1) x [iy, iy + 1)` with pixel center `(ix + 0.5, iy + 0.5)`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
#[serde(tag = "kind", rename_all = "snake_case")]
pub enum Region2D {
    Circle {
        cx: f64,
        cy: f64,
        r: f64,
    },
    Annulus {
        cx: f64,
        cy: f64,
        r_inner: f64,
        r_outer: f64,
    },
    Box {
        cx: f64,
        cy: f64,
        width: f64,
        height: f64,
        #[serde(default)]
        angle_deg: f64,
    },
    Polygon {
        vertices: Vec<[f64; 2]>,
    },
    Slit {
        x0: f64,
        y0: f64,
        x1: f64,
        y1: f64,
        #[serde(default = "default_slit_width")]
        width_px: f64,
    },
}

impl Region2D {
    fn is_finite_valid(&self) -> bool {
        match self {
            Region2D::Circle { cx, cy, r } => {
                cx.is_finite() && cy.is_finite() && r.is_finite() && *r > 0.0
            }
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                if !(cx.is_finite()
                    && cy.is_finite()
                    && r_inner.is_finite()
                    && r_outer.is_finite())
                {
                    return false;
                }
                r_inner.max(*r_outer) > 0.0
            }
            Region2D::Box {
                cx,
                cy,
                width,
                height,
                angle_deg,
            } => {
                cx.is_finite()
                    && cy.is_finite()
                    && width.is_finite()
                    && height.is_finite()
                    && angle_deg.is_finite()
                    && *width != 0.0
                    && *height != 0.0
            }
            Region2D::Polygon { vertices } => {
                vertices.len() >= 3
                    && vertices
                        .iter()
                        .all(|v| v[0].is_finite() && v[1].is_finite())
            }
            Region2D::Slit {
                x0,
                y0,
                x1,
                y1,
                width_px,
            } => {
                if !(x0.is_finite()
                    && y0.is_finite()
                    && x1.is_finite()
                    && y1.is_finite()
                    && width_px.is_finite()
                    && *width_px > 0.0)
                {
                    return false;
                }
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len = dx.hypot(dy);
                len.is_finite() && len > 1e-9
            }
        }
    }

    /// Exact point-in-region test for continuous 0-based image coordinate `(x, y)`.
    pub fn contains_point(&self, x: f64, y: f64) -> bool {
        if !x.is_finite() || !y.is_finite() {
            return false;
        }
        match self {
            Region2D::Circle { cx, cy, r } => {
                if !cx.is_finite() || !cy.is_finite() || !r.is_finite() || *r <= 0.0 {
                    return false;
                }
                let dx = x - cx;
                let dy = y - cy;
                let r2_eps = r * r + 1e-12;
                if r2_eps.is_finite() {
                    dx * dx + dy * dy <= r2_eps
                } else {
                    dx.hypot(dy) <= *r
                }
            }
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                if !(cx.is_finite()
                    && cy.is_finite()
                    && r_inner.is_finite()
                    && r_outer.is_finite())
                {
                    return false;
                }
                let rin = r_inner.min(*r_outer).max(0.0);
                let rout = r_inner.max(*r_outer);
                if rout <= 0.0 {
                    return false;
                }
                let dx = x - cx;
                let dy = y - cy;
                let rin2_eps = rin * rin - 1e-12;
                let rout2_eps = rout * rout + 1e-12;
                if rin2_eps.is_finite() && rout2_eps.is_finite() {
                    let d2 = dx * dx + dy * dy;
                    d2 >= rin2_eps && d2 <= rout2_eps
                } else {
                    let d = dx.hypot(dy);
                    d >= rin && d <= rout
                }
            }
            Region2D::Box {
                cx,
                cy,
                width,
                height,
                angle_deg,
            } => {
                if !(cx.is_finite()
                    && cy.is_finite()
                    && width.is_finite()
                    && height.is_finite()
                    && angle_deg.is_finite())
                {
                    return false;
                }
                let hw = 0.5 * width.abs();
                let hh = 0.5 * height.abs();
                if hw <= 0.0 || hh <= 0.0 {
                    return false;
                }
                let (sin_a, cos_a) = angle_deg.to_radians().sin_cos();
                let dx = x - cx;
                let dy = y - cy;
                // Rotate point into box local frame by -angle_deg
                let lx = dx * cos_a + dy * sin_a;
                let ly = -dx * sin_a + dy * cos_a;
                lx.abs() <= hw + 1e-12 && ly.abs() <= hh + 1e-12
            }
            Region2D::Polygon { vertices } => point_in_polygon(x, y, vertices),
            Region2D::Slit {
                x0,
                y0,
                x1,
                y1,
                width_px,
            } => {
                if !(x0.is_finite()
                    && y0.is_finite()
                    && x1.is_finite()
                    && y1.is_finite()
                    && width_px.is_finite()
                    && *width_px > 0.0)
                {
                    return false;
                }
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len = dx.hypot(dy);
                if !len.is_finite() || len <= 1e-9 {
                    return false;
                }
                // Discrete pixel-center containment uses at least 1 px half-width so thin slits cover pixels
                let hw = 0.5 * width_px.max(1.0);
                let tx = dx / len;
                let ty = dy / len;
                let px = x - x0;
                let py = y - y0;
                let proj = px * tx + py * ty;
                let perp = (-px * ty + py * tx).abs();
                proj >= -1e-12 && proj <= len + 1e-12 && perp <= hw + 1e-12
            }
        }
    }

    /// Reference center `(cx, cy)` used for azimuthal radial profile binning.
    pub fn center(&self) -> [f64; 2] {
        match self {
            Region2D::Circle { cx, cy, .. }
            | Region2D::Annulus { cx, cy, .. }
            | Region2D::Box { cx, cy, .. } => [*cx, *cy],
            Region2D::Polygon { vertices } => {
                if vertices.is_empty() {
                    [0.0, 0.0]
                } else {
                    let mut sx = 0.0;
                    let mut sy = 0.0;
                    for v in vertices {
                        sx += v[0];
                        sy += v[1];
                    }
                    let inv = 1.0 / (vertices.len() as f64);
                    [sx * inv, sy * inv]
                }
            }
            Region2D::Slit { x0, y0, x1, y1, .. } => [0.5 * (x0 + x1), 0.5 * (y0 + y1)],
        }
    }

    /// Tight integer pixel bounding box `[x_min, x_max_excl, y_min, y_max_excl]` clamped to image.
    pub fn pixel_bounds(&self, width: usize, height: usize) -> (usize, usize, usize, usize) {
        if width == 0 || height == 0 || !self.is_finite_valid() {
            return (0, 0, 0, 0);
        }
        let (x0, x1, y0, y1) = match self {
            Region2D::Circle { cx, cy, r } => (cx - r, cx + r, cy - r, cy + r),
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                let r = r_inner.max(*r_outer);
                (cx - r, cx + r, cy - r, cy + r)
            }
            Region2D::Box {
                cx,
                cy,
                width: bw,
                height: bh,
                angle_deg,
            } => {
                let (s, c) = angle_deg.to_radians().sin_cos();
                let c = c.abs();
                let s = s.abs();
                let rx = 0.5 * (bw.abs() * c + bh.abs() * s);
                let ry = 0.5 * (bw.abs() * s + bh.abs() * c);
                (cx - rx, cx + rx, cy - ry, cy + ry)
            }
            Region2D::Polygon { vertices } => {
                let mut xmin = f64::INFINITY;
                let mut xmax = f64::NEG_INFINITY;
                let mut ymin = f64::INFINITY;
                let mut ymax = f64::NEG_INFINITY;
                for v in vertices {
                    if v[0] < xmin {
                        xmin = v[0];
                    }
                    if v[0] > xmax {
                        xmax = v[0];
                    }
                    if v[1] < ymin {
                        ymin = v[1];
                    }
                    if v[1] > ymax {
                        ymax = v[1];
                    }
                }
                (xmin, xmax, ymin, ymax)
            }
            Region2D::Slit {
                x0,
                y0,
                x1,
                y1,
                width_px,
            } => {
                let pad = 0.5 * width_px.max(1.0) + 1.0;
                (x0.min(*x1) - pad, x0.max(*x1) + pad, y0.min(*y1) - pad, y0.max(*y1) + pad)
            }
        };

        if x0.is_nan() || x1.is_nan() || y0.is_nan() || y1.is_nan() {
            return (0, 0, 0, 0);
        }
        let w_f = width as f64;
        let h_f = height as f64;
        let ix0 = (x0.floor() - 1.0).clamp(0.0, w_f) as usize;
        let ix1 = (x1.ceil() + 1.0).clamp(0.0, w_f) as usize;
        let iy0 = (y0.floor() - 1.0).clamp(0.0, h_f) as usize;
        let iy1 = (y1.ceil() + 1.0).clamp(0.0, h_f) as usize;
        if ix0 >= ix1 || iy0 >= iy1 {
            return (0, 0, 0, 0);
        }
        (ix0.min(width), ix1.min(width), iy0.min(height), iy1.min(height))
    }
}

/// Ray-casting + segment-boundary point-in-polygon test (handles arbitrary concave polygons).
fn point_in_polygon(x: f64, y: f64, vertices: &[[f64; 2]]) -> bool {
    let n = vertices.len();
    if n < 3 || !x.is_finite() || !y.is_finite() {
        return false;
    }
    if !vertices
        .iter()
        .all(|v| v[0].is_finite() && v[1].is_finite())
    {
        return false;
    }
    let mut inside = false;
    let mut j = n - 1;
    for i in 0..n {
        let [xi, yi] = vertices[i];
        let [xj, yj] = vertices[j];
        // Boundary inclusion check (within epsilon of edge segment)
        let dx = xj - xi;
        let dy = yj - yi;
        let seg_len2 = dx * dx + dy * dy;
        if seg_len2.is_finite() && seg_len2 > 1e-18 {
            let t = (((x - xi) * dx + (y - yi) * dy) / seg_len2).clamp(0.0, 1.0);
            let px = xi + t * dx;
            let py = yi + t * dy;
            if (x - px) * (x - px) + (y - py) * (y - py) <= 1e-18 {
                return true;
            }
        }
        // Standard ray crossing test (overflow-safe slope form matching PreparedRegion)
        let intersects = if (yi > y) != (yj > y) {
            let slope = dx / dy;
            let x_int = if slope.is_finite() {
                slope * (y - yi) + xi
            } else {
                (dx * (y - yi)) / dy + xi
            };
            x < x_int
        } else {
            false
        };
        if intersects {
            inside = !inside;
        }
        j = i;
    }
    inside
}

/// Single azimuthal radial-profile ring inside a 2D region.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RadialProfilePoint {
    pub r_px: f64,
    pub mean: f64,
    pub median: f64,
    pub std: f64,
    pub count: usize,
}

/// Exact aperture/region statistics returned by [`compute_region_stats`].
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RegionStats {
    pub pixel_count: usize,
    pub finite_count: usize,
    pub sum: f64,
    pub mean: f64,
    pub median: f64,
    pub std_dev: f64,
    pub mad_rms: f64,
    pub min: f64,
    pub max: f64,
    pub peak_xy: [usize; 2],
    pub min_xy: [usize; 2],
    pub snr: f64,
    pub histogram_64: Vec<u32>,
    pub hist_edges: (f64, f64),
    pub radial_profile: Vec<RadialProfilePoint>,
}

/// Precomputed edge data for fast point-in-polygon testing across pixel bounding boxes.
struct PreparedPolyEdge {
    xi: f64,
    yi: f64,
    yj: f64,
    dx: f64,
    dy: f64,
    inv_seg_len2: f64,
    slope_x_over_y: f64,
}

/// Precomputed region representation that hoists trig, `sqrt`, and divisions out of pixel loops.
enum PreparedRegion {
    Empty,
    Circle {
        cx: f64,
        cy: f64,
        r: f64,
        r2_eps: f64,
    },
    Annulus {
        cx: f64,
        cy: f64,
        rin: f64,
        rout: f64,
        rin2_eps: f64,
        rout2_eps: f64,
    },
    Box {
        cx: f64,
        cy: f64,
        cos_a: f64,
        sin_a: f64,
        hw_eps: f64,
        hh_eps: f64,
    },
    Polygon {
        edges: Vec<PreparedPolyEdge>,
    },
    Slit {
        x0: f64,
        y0: f64,
        tx: f64,
        ty: f64,
        len_eps: f64,
        hw_eps: f64,
    },
}

impl PreparedRegion {
    fn from_region(region: &Region2D) -> Self {
        match region {
            Region2D::Circle { cx, cy, r } => {
                if !cx.is_finite() || !cy.is_finite() || !r.is_finite() || *r <= 0.0 {
                    Self::Empty
                } else {
                    Self::Circle {
                        cx: *cx,
                        cy: *cy,
                        r: *r,
                        r2_eps: r * r + 1e-12,
                    }
                }
            }
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                if !(cx.is_finite()
                    && cy.is_finite()
                    && r_inner.is_finite()
                    && r_outer.is_finite())
                {
                    return Self::Empty;
                }
                let rin = r_inner.min(*r_outer).max(0.0);
                let rout = r_inner.max(*r_outer);
                if rout <= 0.0 {
                    Self::Empty
                } else {
                    Self::Annulus {
                        cx: *cx,
                        cy: *cy,
                        rin,
                        rout,
                        rin2_eps: rin * rin - 1e-12,
                        rout2_eps: rout * rout + 1e-12,
                    }
                }
            }
            Region2D::Box {
                cx,
                cy,
                width,
                height,
                angle_deg,
            } => {
                if !(cx.is_finite()
                    && cy.is_finite()
                    && width.is_finite()
                    && height.is_finite()
                    && angle_deg.is_finite())
                {
                    return Self::Empty;
                }
                let hw = 0.5 * width.abs();
                let hh = 0.5 * height.abs();
                if hw <= 0.0 || hh <= 0.0 {
                    Self::Empty
                } else {
                    let (sin_a, cos_a) = angle_deg.to_radians().sin_cos();
                    Self::Box {
                        cx: *cx,
                        cy: *cy,
                        cos_a,
                        sin_a,
                        hw_eps: hw + 1e-12,
                        hh_eps: hh + 1e-12,
                    }
                }
            }
            Region2D::Polygon { vertices } => {
                let n = vertices.len();
                if n < 3
                    || !vertices
                        .iter()
                        .all(|v| v[0].is_finite() && v[1].is_finite())
                {
                    Self::Empty
                } else {
                    let mut edges = Vec::with_capacity(n);
                    let mut j = n - 1;
                    for i in 0..n {
                        let [xi, yi] = vertices[i];
                        let [xj, yj] = vertices[j];
                        let dx = xj - xi;
                        let dy = yj - yi;
                        let seg_len2 = dx * dx + dy * dy;
                        let inv_seg_len2 = if seg_len2.is_finite() && seg_len2 > 1e-18 {
                            1.0 / seg_len2
                        } else {
                            0.0
                        };
                        let slope_x_over_y = if dy != 0.0 { dx / dy } else { 0.0 };
                        edges.push(PreparedPolyEdge {
                            xi,
                            yi,
                            yj,
                            dx,
                            dy,
                            inv_seg_len2,
                            slope_x_over_y,
                        });
                        j = i;
                    }
                    Self::Polygon { edges }
                }
            }
            Region2D::Slit {
                x0,
                y0,
                x1,
                y1,
                width_px,
            } => {
                if !(x0.is_finite()
                    && y0.is_finite()
                    && x1.is_finite()
                    && y1.is_finite()
                    && width_px.is_finite()
                    && *width_px > 0.0)
                {
                    return Self::Empty;
                }
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len = dx.hypot(dy);
                if !len.is_finite() || len <= 1e-9 {
                    Self::Empty
                } else {
                    let inv_len = 1.0 / len;
                    Self::Slit {
                        x0: *x0,
                        y0: *y0,
                        tx: dx * inv_len,
                        ty: dy * inv_len,
                        len_eps: len + 1e-12,
                        hw_eps: 0.5 * width_px.max(1.0) + 1e-12,
                    }
                }
            }
        }
    }

    #[inline]
    fn contains_point(&self, x: f64, y: f64) -> bool {
        if !x.is_finite() || !y.is_finite() {
            return false;
        }
        match self {
            Self::Empty => false,
            Self::Circle { cx, cy, r, r2_eps } => {
                let dx = x - cx;
                let dy = y - cy;
                if r2_eps.is_finite() {
                    dx * dx + dy * dy <= *r2_eps
                } else {
                    dx.hypot(dy) <= *r
                }
            }
            Self::Annulus {
                cx,
                cy,
                rin,
                rout,
                rin2_eps,
                rout2_eps,
            } => {
                let dx = x - cx;
                let dy = y - cy;
                if rin2_eps.is_finite() && rout2_eps.is_finite() {
                    let d2 = dx * dx + dy * dy;
                    d2 >= *rin2_eps && d2 <= *rout2_eps
                } else {
                    let d = dx.hypot(dy);
                    d >= *rin && d <= *rout
                }
            }
            Self::Box {
                cx,
                cy,
                cos_a,
                sin_a,
                hw_eps,
                hh_eps,
            } => {
                let dx = x - cx;
                let dy = y - cy;
                let lx = dx * cos_a + dy * sin_a;
                let ly = -dx * sin_a + dy * cos_a;
                lx.abs() <= *hw_eps && ly.abs() <= *hh_eps
            }
            Self::Polygon { edges } => {
                let mut inside = false;
                for e in edges {
                    if e.inv_seg_len2 > 0.0 {
                        let t = (((x - e.xi) * e.dx + (y - e.yi) * e.dy) * e.inv_seg_len2)
                            .clamp(0.0, 1.0);
                        let rx = x - (e.xi + t * e.dx);
                        let ry = y - (e.yi + t * e.dy);
                        if rx * rx + ry * ry <= 1e-18 {
                            return true;
                        }
                    }
                    if (e.yi > y) != (e.yj > y) {
                        let x_int = if e.slope_x_over_y.is_finite() {
                            e.slope_x_over_y * (y - e.yi) + e.xi
                        } else {
                            (e.dx * (y - e.yi)) / e.dy + e.xi
                        };
                        if x < x_int {
                            inside = !inside;
                        }
                    }
                }
                inside
            }
            Self::Slit {
                x0,
                y0,
                tx,
                ty,
                len_eps,
                hw_eps,
            } => {
                let px = x - x0;
                let py = y - y0;
                let proj = px * tx + py * ty;
                let perp = (-px * ty + py * tx).abs();
                proj >= -1e-12 && proj <= *len_eps && perp <= *hw_eps
            }
        }
    }
}

/// O(N) in-place median via `select_nth_unstable_by` (avoids O(N log N) full sort).
fn select_median_in_place(vals: &mut [f64]) -> f64 {
    let n = vals.len();
    if n == 0 {
        return 0.0;
    }
    let mid = n / 2;
    let (_, &mut hi, _) = vals.select_nth_unstable_by(mid, f64::total_cmp);
    if n % 2 == 1 {
        hi
    } else {
        let (_, &mut lo, _) = vals[..mid].select_nth_unstable_by(mid - 1, f64::total_cmp);
        let avg = 0.5 * (lo + hi);
        if avg.is_finite() {
            avg
        } else {
            0.5 * lo + 0.5 * hi
        }
    }
}

fn empty_region_stats(pixel_count: usize) -> RegionStats {
    RegionStats {
        pixel_count,
        finite_count: 0,
        sum: 0.0,
        mean: 0.0,
        median: 0.0,
        std_dev: 0.0,
        mad_rms: 0.0,
        min: 0.0,
        max: 0.0,
        peak_xy: [0, 0],
        min_xy: [0, 0],
        snr: 0.0,
        histogram_64: vec![0; 64],
        hist_edges: (0.0, 1.0),
        radial_profile: Vec::new(),
    }
}

/// [`compute_region_stats`] for a `width x height` map whose pixel `(ix, iy)` is `get_val(ix, iy)`.
/// Only pixels inside [`Region2D::pixel_bounds`] are read.
pub fn compute_region_stats_with<F>(
    width: usize,
    height: usize,
    region: &Region2D,
    get_val: F,
) -> RegionStats
where
    F: Fn(usize, usize) -> f64,
{
    if width == 0 || height == 0 {
        return empty_region_stats(0);
    }
    let prepared = PreparedRegion::from_region(region);
    if matches!(prepared, PreparedRegion::Empty) {
        return empty_region_stats(0);
    }
    let (ix0, ix1, iy0, iy1) = region.pixel_bounds(width, height);
    if ix0 >= ix1 || iy0 >= iy1 {
        return empty_region_stats(0);
    }
    let [rcx, rcy] = region.center();
    let bbox_est = (ix1.saturating_sub(ix0))
        .saturating_mul(iy1.saturating_sub(iy0))
        .min(MAX_REGION_PREALLOC_ELEMS);

    let mut pixel_count = 0usize;
    let mut vals: Vec<f64> = Vec::with_capacity(bbox_est);
    let mut radial_samples: Vec<(f64, f64)> = Vec::with_capacity(bbox_est);
    let mut sum = 0.0_f64;
    let mut min_val = f64::INFINITY;
    let mut max_val = f64::NEG_INFINITY;
    let mut min_xy = [0usize, 0usize];
    let mut peak_xy = [0usize, 0usize];
    let mut max_r2 = 0.0_f64;

    for iy in iy0..iy1 {
        let py = (iy as f64) + 0.5;
        let dy_c = py - rcy;
        let dy_c2 = dy_c * dy_c;
        for ix in ix0..ix1 {
            let px = (ix as f64) + 0.5;
            if !prepared.contains_point(px, py) {
                continue;
            }
            pixel_count += 1;
            let v = get_val(ix, iy);
            if !v.is_finite() {
                continue;
            }
            vals.push(v);
            sum += v;
            if v < min_val {
                min_val = v;
                min_xy = [ix, iy];
            }
            if v > max_val {
                max_val = v;
                peak_xy = [ix, iy];
            }
            let dx_c = px - rcx;
            let r2 = dx_c * dx_c + dy_c2;
            if r2 > max_r2 {
                max_r2 = r2;
            }
            radial_samples.push((r2.sqrt(), v));
        }
    }

    let finite_count = vals.len();
    if finite_count == 0 {
        return empty_region_stats(pixel_count);
    }

    let inv_finite = 1.0 / (finite_count as f64);
    let raw_mean = sum * inv_finite;
    let mean = if raw_mean.is_finite() {
        raw_mean
    } else {
        vals.iter().map(|&v| v * inv_finite).sum::<f64>()
    };
    let mut var_sum = 0.0_f64;
    for &v in &vals {
        let d = v - mean;
        var_sum += d * d;
    }
    let std_dev = (var_sum * inv_finite).sqrt();

    // 64-bin intensity histogram over [min_val, max_val] (computed before in-place median selection)
    let mut histogram_64 = vec![0u32; 64];
    let span = max_val - min_val;
    let hist_edges = if !span.is_finite() || span.abs() > 1e-30 {
        (min_val, max_val)
    } else {
        (min_val, min_val + 1.0)
    };
    if span.is_finite() && span.abs() <= 1e-30 {
        histogram_64[0] = u32::try_from(finite_count).unwrap_or(u32::MAX);
    } else if span.is_finite() {
        let inv_span = 64.0 / span;
        for &v in &vals {
            let b = (((v - min_val) * inv_span).floor()).clamp(0.0, 63.0) as usize;
            histogram_64[b] = histogram_64[b].saturating_add(1);
        }
    } else {
        let half_span = 0.5 * max_val - 0.5 * min_val;
        for &v in &vals {
            let b = ((((0.5 * v - 0.5 * min_val) / half_span) * 64.0).floor())
                .clamp(0.0, 63.0) as usize;
            histogram_64[b] = histogram_64[b].saturating_add(1);
        }
    }

    // In-place O(N) median and MAD (zero clone, zero abs_devs allocation)
    let median = select_median_in_place(&mut vals);
    for v in &mut vals {
        *v = (*v - median).abs();
    }
    let mad = select_median_in_place(&mut vals);
    let mad_rms = MAD_TO_RMS * mad;

    let snr = if mad_rms > 1e-30 {
        let delta = (max_val - median).max(0.0);
        if delta > 0.0 {
            delta / mad_rms
        } else {
            max_val.abs() / mad_rms
        }
    } else if std_dev > 1e-30 {
        let delta = (max_val - mean).max(0.0);
        if delta > 0.0 {
            delta / std_dev
        } else {
            max_val.abs() / std_dev
        }
    } else {
        0.0
    };

    // Azimuthal radial profile (up to 16 bins from region center)
    let max_r = max_r2.sqrt();
    let mut radial_profile = Vec::new();
    if max_r.is_finite() && max_r > 1e-6 && !radial_samples.is_empty() {
        let n_bins = (max_r.ceil() as usize).clamp(4, 16);
        let dr = max_r / (n_bins as f64);
        let inv_dr = 1.0 / dr;
        let mut bins: Vec<Vec<f64>> = vec![Vec::new(); n_bins];
        for (r, v) in radial_samples {
            let b = ((r * inv_dr).floor() as usize).min(n_bins - 1);
            bins[b].push(v);
        }
        radial_profile.reserve(n_bins);
        for (b, mut bvals) in bins.into_iter().enumerate() {
            if bvals.is_empty() {
                continue;
            }
            let cnt = bvals.len();
            let inv_cnt = 1.0 / (cnt as f64);
            let raw_bmean = bvals.iter().sum::<f64>() * inv_cnt;
            let bmean = if raw_bmean.is_finite() {
                raw_bmean
            } else {
                bvals.iter().map(|&v| v * inv_cnt).sum::<f64>()
            };
            let bvar = bvals
                .iter()
                .map(|&v| {
                    let d = v - bmean;
                    d * d
                })
                .sum::<f64>()
                * inv_cnt;
            let bmed = select_median_in_place(&mut bvals);
            radial_profile.push(RadialProfilePoint {
                r_px: ((b as f64) + 0.5) * dr,
                mean: bmean,
                median: bmed,
                std: bvar.sqrt(),
                count: cnt,
            });
        }
    }

    RegionStats {
        pixel_count,
        finite_count,
        sum,
        mean,
        median,
        std_dev,
        mad_rms,
        min: min_val,
        max: max_val,
        peak_xy,
        min_xy,
        snr: if snr.is_finite() { snr } else { 0.0 },
        histogram_64,
        hist_edges,
        radial_profile,
    }
}

/// Compute exact aperture statistics, 64-bin intensity histogram, and azimuthal radial profile
/// over all pixels belonging to `region` inside a row-major `width x height` 2D map.
pub fn compute_region_stats(
    data: &[f64],
    width: usize,
    height: usize,
    region: &Region2D,
) -> RegionStats {
    if width.checked_mul(height).is_none_or(|n| data.len() < n) {
        return empty_region_stats(0);
    }
    compute_region_stats_with(width, height, region, |ix, iy| data[iy * width + ix])
}

/// Convenience wrapper for `&[f32]` 2D images (zero full-image `Vec<f64>` copy).
pub fn compute_region_stats_f32(
    data: &[f32],
    width: usize,
    height: usize,
    region: &Region2D,
) -> RegionStats {
    if width.checked_mul(height).is_none_or(|n| data.len() < n) {
        return empty_region_stats(0);
    }
    compute_region_stats_with(width, height, region, |ix, iy| data[iy * width + ix] as f64)
}

/// Oriented Position-Velocity (PV) slit definition in 0-based image pixel coordinates.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct PvSlit {
    pub x0: f64,
    pub y0: f64,
    pub x1: f64,
    pub y1: f64,
    #[serde(default = "default_slit_width")]
    pub width_px: f64,
}

/// Calibrated 2D Position-Velocity diagram extracted along an oriented slit from a 3D spectral cube.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PvSliceResult {
    pub n_pos: usize,
    pub n_vel: usize,
    /// Offset along slit relative to slit midpoint [pixels].
    pub offset_px: Vec<f64>,
    /// Physical offset along slit relative to slit midpoint [kpc].
    pub offset_kpc: Vec<f64>,
    /// Angular offset along slit relative to slit midpoint [arcsec].
    pub offset_arcsec: Vec<f64>,
    /// Spectral velocity coordinate [km/s].
    pub velocity_kms: Vec<f64>,
    /// Row-major `[iv * n_pos + ip]` flux matrix.
    pub values: Vec<f64>,
    /// Intensity-weighted centroid velocity [km/s] at each slit position bin.
    pub v_centroid_kms: Vec<Option<f64>>,
    pub vmin: f64,
    pub vmax: f64,
    pub slit_length_px: f64,
    pub slit_length_kpc: f64,
    pub slit_pa_deg: f64,
    pub width_px: f64,
}

/// Precomputed bilinear interpolation stencil for a single `(px, py)` sample across all channels.
#[derive(Clone, Copy)]
struct BilinearStencil {
    idx00: usize,
    idx10: usize,
    idx01: usize,
    idx11: usize,
    w00: f64,
    w10: f64,
    w01: f64,
    w11: f64,
}

impl BilinearStencil {
    #[inline]
    fn build(nx: usize, ny: usize, px: f64, py: f64) -> Option<Self> {
        if nx == 0 || ny == 0 || !px.is_finite() || !py.is_finite() {
            return None;
        }
        let fx = px - 0.5;
        let fy = py - 0.5;
        if fx < -0.5 || fy < -0.5 || fx > (nx as f64) - 0.5 || fy > (ny as f64) - 0.5 {
            return None;
        }
        let fx_c = fx.clamp(0.0, (nx.saturating_sub(1)) as f64);
        let fy_c = fy.clamp(0.0, (ny.saturating_sub(1)) as f64);
        let x0 = fx_c.floor() as usize;
        let y0 = fy_c.floor() as usize;
        let x1 = (x0 + 1).min(nx - 1);
        let y1 = (y0 + 1).min(ny - 1);
        let tx = fx_c - (x0 as f64);
        let ty = fy_c - (y0 as f64);
        let omt_x = 1.0 - tx;
        let omt_y = 1.0 - ty;
        let row0 = nx * y0;
        let row1 = nx * y1;
        Some(Self {
            idx00: x0 + row0,
            idx10: x1 + row0,
            idx01: x0 + row1,
            idx11: x1 + row1,
            w00: omt_x * omt_y,
            w10: tx * omt_y,
            w01: omt_x * ty,
            w11: tx * ty,
        })
    }

    #[inline]
    fn sample(&self, slice: &[f32]) -> Option<f64> {
        let v00 = slice[self.idx00] as f64;
        let v10 = slice[self.idx10] as f64;
        let v01 = slice[self.idx01] as f64;
        let v11 = slice[self.idx11] as f64;
        let mut w_sum = 0.0_f64;
        let mut v_sum = 0.0_f64;
        if v00.is_finite() && self.w00 > 0.0 {
            v_sum += v00 * self.w00;
            w_sum += self.w00;
        }
        if v10.is_finite() && self.w10 > 0.0 {
            v_sum += v10 * self.w10;
            w_sum += self.w10;
        }
        if v01.is_finite() && self.w01 > 0.0 {
            v_sum += v01 * self.w01;
            w_sum += self.w01;
        }
        if v11.is_finite() && self.w11 > 0.0 {
            v_sum += v11 * self.w11;
            w_sum += self.w11;
        }
        if w_sum > 1e-12 {
            Some(v_sum / w_sum)
        } else {
            None
        }
    }
}

/// Compute slit Position Angle in `[0, 360)` degrees measured clockwise from `+Y` (`0° = +Y`, `90° = +X`).
#[inline]
pub fn slit_position_angle_deg(x0: f64, y0: f64, x1: f64, y1: f64) -> f64 {
    let dx = x1 - x0;
    let dy = y1 - y0;
    let pa = dx.atan2(dy).to_degrees().rem_euclid(360.0);
    if !pa.is_finite() || pa.abs() < 1e-12 || (pa - 360.0).abs() < 1e-12 {
        0.0
    } else {
        pa
    }
}

/// Extract a calibrated Position-Velocity (PV) diagram along an oriented slit `(x0, y0) -> (x1, y1)`
/// from a 3D datacube (`data[x + nx * (y + ny * k)]`), bilinearly sampling and averaging
/// perpendicular across `width_px` for every spectral channel `k`.
#[allow(clippy::too_many_arguments)]
pub fn extract_pv_slice(
    cube_data: &[f32],
    nx: usize,
    ny: usize,
    nz: usize,
    v_axis: &[f64],
    slit: &PvSlit,
    pixel_scale_kpc: f64,
    redshift: f64,
) -> Result<PvSliceResult, String> {
    extract_pv_slice_with_distance(
        cube_data,
        nx,
        ny,
        nz,
        v_axis,
        slit,
        pixel_scale_kpc,
        redshift,
        20.0,
    )
}

/// Extract a calibrated Position-Velocity (PV) diagram with an explicit `z = 0` fallback distance [Mpc].
#[allow(clippy::too_many_arguments)]
pub fn extract_pv_slice_with_distance(
    cube_data: &[f32],
    nx: usize,
    ny: usize,
    nz: usize,
    v_axis: &[f64],
    slit: &PvSlit,
    pixel_scale_kpc: f64,
    redshift: f64,
    fallback_distance_mpc: f64,
) -> Result<PvSliceResult, String> {
    if nx == 0 || ny == 0 || nz == 0 {
        return Err("Cube dimensions nx, ny, nz must all be > 0".to_string());
    }
    let expected = nx
        .checked_mul(ny)
        .and_then(|v| v.checked_mul(nz))
        .ok_or_else(|| "Cube dimensions overflow".to_string());
    let expected = expected?;
    if cube_data.len() < expected {
        return Err(format!(
            "Cube data length {} smaller than nx*ny*nz = {expected}",
            cube_data.len()
        ));
    }
    if v_axis.len() != nz {
        return Err(format!(
            "Velocity axis length {} does not match nz = {nz}",
            v_axis.len()
        ));
    }
    if let Some((idx, &bad)) = v_axis.iter().enumerate().find(|(_, v)| !v.is_finite()) {
        return Err(format!(
            "Velocity axis entry at index {idx} is non-finite ({bad})"
        ));
    }
    if !slit.x0.is_finite() || !slit.y0.is_finite() || !slit.x1.is_finite() || !slit.y1.is_finite() {
        return Err("PV slit coordinates must be finite".to_string());
    }
    let dx = slit.x1 - slit.x0;
    let dy = slit.y1 - slit.y0;
    let length_px = dx.hypot(dy);
    if !length_px.is_finite() || length_px < 1e-3 {
        return Err("PV slit length must be > 0 pixels".to_string());
    }
    if !slit.width_px.is_finite() || slit.width_px <= 0.0 {
        return Err("PV slit width_px must be finite and > 0".to_string());
    }
    let width_px = slit.width_px.min(256.0);
    let n_pos = (length_px.round().clamp(7.0, 255.0) as usize) + 1;
    let tx = dx / length_px;
    let ty = dy / length_px;
    // Unit normal perpendicular to slit
    let norm_x = -ty;
    let norm_y = tx;

    // Transverse midpoint quadrature samples across width_px (preserves sub-pixel rescaled widths > 0)
    let n_perp = (width_px.ceil() as usize).clamp(1, 256);
    let perp_offsets: Vec<f64> = if n_perp == 1 {
        vec![0.0]
    } else {
        (0..n_perp)
            .map(|j| (((j as f64) + 0.5) / (n_perp as f64) - 0.5) * width_px)
            .collect()
    };

    // Precompute flat bilinear stencils once across all spectral channels
    let mut offset_px = Vec::with_capacity(n_pos);
    let mut stencils: Vec<Option<BilinearStencil>> = Vec::with_capacity(n_pos * n_perp);
    let inv_n_pos_m1 = 1.0 / ((n_pos - 1) as f64);
    for ip in 0..n_pos {
        let s = ((ip as f64) * inv_n_pos_m1) * length_px;
        offset_px.push(s - 0.5 * length_px);
        let base_x = slit.x0 + tx * s;
        let base_y = slit.y0 + ty * s;
        for &off in &perp_offsets {
            stencils.push(BilinearStencil::build(
                nx,
                ny,
                base_x + norm_x * off,
                base_y + norm_y * off,
            ));
        }
    }

    let stride_z = nx * ny;
    let values_len = nz
        .checked_mul(n_pos)
        .ok_or_else(|| "PV output dimensions overflow".to_string())?;
    let mut values = vec![0.0_f64; values_len];
    values
        .par_chunks_mut(n_pos)
        .enumerate()
        .for_each(|(k, row)| {
            let slice = &cube_data[k * stride_z..(k + 1) * stride_z];
            for (ip, slot) in row.iter_mut().enumerate() {
                let st_slice = &stencils[ip * n_perp..(ip + 1) * n_perp];
                let mut acc = 0.0_f64;
                let mut cnt = 0usize;
                for st in st_slice.iter().flatten() {
                    if let Some(val) = st.sample(slice) {
                        acc += val;
                        cnt += 1;
                    }
                }
                let val = if cnt > 0 { acc / (cnt as f64) } else { 0.0 };
                *slot = if val.is_finite() { val } else { 0.0 };
            }
        });

    let mut vmin = f64::INFINITY;
    let mut vmax = f64::NEG_INFINITY;
    for &v in &values {
        if v < vmin {
            vmin = v;
        }
        if v > vmax {
            vmax = v;
        }
    }
    if !vmin.is_finite() || !vmax.is_finite() {
        vmin = 0.0;
        vmax = 1.0;
    }

    // Compute intensity-weighted centroid velocity at each position bin
    let mut v_centroid_kms = Vec::with_capacity(n_pos);
    let global_floor = (vmax - vmin).max(0.0) * 0.08;
    for ip in 0..n_pos {
        let mut col_peak = f64::NEG_INFINITY;
        for iv in 0..nz {
            let v = values[iv * n_pos + ip];
            if v > col_peak {
                col_peak = v;
            }
        }
        let thresh = (col_peak * 0.25).max(global_floor);
        if !col_peak.is_finite() || col_peak <= thresh {
            v_centroid_kms.push(None);
            continue;
        }
        let mut sum_w = 0.0_f64;
        let mut sum_wv = 0.0_f64;
        for (iv, &vel) in v_axis.iter().enumerate() {
            let f = values[iv * n_pos + ip];
            if f > thresh {
                sum_w += f;
                sum_wv += f * vel;
            }
        }
        if sum_w.is_finite() && sum_w > 0.0 && sum_wv.is_finite() {
            let centroid = sum_wv / sum_w;
            v_centroid_kms.push(if centroid.is_finite() {
                Some(centroid)
            } else {
                None
            });
        } else {
            v_centroid_kms.push(None);
        }
    }

    let pix_kpc = if pixel_scale_kpc.is_finite() && pixel_scale_kpc > 0.0 {
        pixel_scale_kpc
    } else {
        1.0
    };
    let kpc_per_arcsec = wcs_kpc_per_arcsec_or_distance(redshift, fallback_distance_mpc);
    let offset_kpc: Vec<f64> = offset_px.iter().map(|&p| p * pix_kpc).collect();
    let offset_arcsec: Vec<f64> = if kpc_per_arcsec.is_finite() && kpc_per_arcsec > 1e-12 {
        let inv_kpc_per_arcsec = 1.0 / kpc_per_arcsec;
        if inv_kpc_per_arcsec.is_finite() {
            offset_kpc.iter().map(|&k| k * inv_kpc_per_arcsec).collect()
        } else {
            offset_kpc.iter().map(|&k| k / kpc_per_arcsec).collect()
        }
    } else {
        vec![0.0; n_pos]
    };
    let slit_pa_deg = slit_position_angle_deg(slit.x0, slit.y0, slit.x1, slit.y1);

    Ok(PvSliceResult {
        n_pos,
        n_vel: nz,
        offset_px,
        offset_kpc,
        offset_arcsec,
        velocity_kms: v_axis.to_vec(),
        values,
        v_centroid_kms,
        vmin,
        vmax,
        slit_length_px: length_px,
        slit_length_kpc: length_px * pix_kpc,
        slit_pa_deg,
        width_px,
    })
}

/// 16-point Gauss-Legendre nodes and weights on `[-1, 1]` (exact for polynomials up to degree 31).
const GL16_NODES: [f64; 16] = [
    -0.989_400_934_991_649_9,
    -0.944_575_023_073_232_6,
    -0.865_631_202_387_831_8,
    -0.755_404_408_355_003,
    -0.617_876_244_402_643_8,
    -0.458_016_777_657_227_4,
    -0.281_603_550_779_258_9,
    -0.095_012_509_837_637_44,
    0.095_012_509_837_637_44,
    0.281_603_550_779_258_9,
    0.458_016_777_657_227_4,
    0.617_876_244_402_643_8,
    0.755_404_408_355_003,
    0.865_631_202_387_831_8,
    0.944_575_023_073_232_6,
    0.989_400_934_991_649_9,
];

const GL16_WEIGHTS: [f64; 16] = [
    0.027_152_459_411_754_095,
    0.062_253_523_938_647_89,
    0.095_158_511_682_492_79,
    0.124_628_971_255_533_87,
    0.149_595_988_816_576_73,
    0.169_156_519_395_002_54,
    0.182_603_415_044_923_59,
    0.189_450_610_455_068_5,
    0.189_450_610_455_068_5,
    0.182_603_415_044_923_59,
    0.169_156_519_395_002_54,
    0.149_595_988_816_576_73,
    0.124_628_971_255_533_87,
    0.095_158_511_682_492_79,
    0.062_253_523_938_647_89,
    0.027_152_459_411_754_095,
];

/// Exact Planck 2018 flat-$\Lambda$CDM ($H_0 = 67.66$, $\Omega_m = 0.3111$, $\Omega_\Lambda = 0.6889$)
/// angular diameter distance $D_A(z)$ in Mpc via 16-point Gauss-Legendre quadrature.
pub fn planck18_angular_diameter_distance_mpc(z: f64) -> f64 {
    if !z.is_finite() || z <= 0.0 {
        return 0.0;
    }
    let half = 0.5 * z;
    let mut integral = 0.0_f64;
    for i in 0..16 {
        let zp = half * (GL16_NODES[i] + 1.0);
        let one_plus_z = 1.0 + zp;
        let ez = (PLANCK18_OMEGA_M * one_plus_z * one_plus_z * one_plus_z + PLANCK18_OMEGA_LAMBDA)
            .sqrt();
        integral += GL16_WEIGHTS[i] / ez;
    }
    let dc_mpc = (C_KMS / PLANCK18_H0) * half * integral;
    let da_mpc = dc_mpc / (1.0 + z);
    if da_mpc.is_finite() && da_mpc > 0.0 {
        da_mpc
    } else {
        0.0
    }
}

/// Physical-to-angular transverse scale `kpc / arcsec` under Planck 2018 flat-$\Lambda$CDM.
pub fn wcs_kpc_per_arcsec(z: f64) -> f64 {
    let da_mpc = planck18_angular_diameter_distance_mpc(z);
    (da_mpc * 1000.0) / ARCSEC_PER_RAD
}

/// Physical-to-angular transverse scale `kpc / arcsec`, falling back to a fiducial local distance
/// `fallback_distance_mpc` (e.g., `20.0` Mpc) when `z <= 1e-4` so $z=0$ local snapshots still
/// show a calibrated angular scalebar.
pub fn wcs_kpc_per_arcsec_or_distance(z: f64, fallback_distance_mpc: f64) -> f64 {
    if z.is_finite() && z > 1e-4 {
        wcs_kpc_per_arcsec(z)
    } else {
        let d_mpc = if fallback_distance_mpc.is_finite() && fallback_distance_mpc > 0.0 {
            fallback_distance_mpc
        } else {
            20.0
        };
        (d_mpc * 1000.0) / ARCSEC_PER_RAD
    }
}

/// Calibrated Planck 2018 WCS scale metadata for 2D sky maps.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct WcsScaleInfo {
    pub redshift: f64,
    pub d_a_mpc: f64,
    pub kpc_per_arcsec: f64,
    pub arcsec_per_kpc: f64,
}

pub fn wcs_scale_info(z: f64, fallback_distance_mpc: f64) -> WcsScaleInfo {
    let z_clean = if z.is_finite() && z >= 0.0 { z } else { 0.0 };
    let d_a_mpc = if z_clean > 1e-4 {
        planck18_angular_diameter_distance_mpc(z_clean)
    } else if fallback_distance_mpc.is_finite() && fallback_distance_mpc > 0.0 {
        fallback_distance_mpc
    } else {
        20.0
    };
    let kpc_per_arcsec = (d_a_mpc * 1000.0) / ARCSEC_PER_RAD;
    let arcsec_per_kpc = if kpc_per_arcsec > 1e-12 {
        1.0 / kpc_per_arcsec
    } else {
        0.0
    };
    WcsScaleInfo {
        redshift: z_clean,
        d_a_mpc,
        kpc_per_arcsec,
        arcsec_per_kpc,
    }
}

/// Per-region DS9 `.reg` display and inclusion metadata.
#[derive(Debug, Clone, Default, PartialEq, Eq, Serialize, Deserialize)]
pub struct Ds9RegionMeta {
    #[serde(default)]
    pub exclude: bool,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub color: Option<String>,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub text: Option<String>,
}

/// Parsed DS9 `.reg` file representation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Ds9RegionFile {
    pub coord_frame: String,
    pub regions: Vec<Region2D>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub metadata: Vec<Ds9RegionMeta>,
}

/// Format a slice of [`Region2D`] into standards-compliant SAOImage DS9 v4.1 `.reg` text.
///
/// For the `image` coordinate frame, 0-based pixel coordinates (`x_cgs`) are shifted by `+0.5`
/// so pixel index `(0, 0)` (center `0.5, 0.5`) maps to FITS/DS9 1-based pixel center `(1.0, 1.0)`.
pub fn format_ds9_regions(regions: &[Region2D], coord_frame: &str) -> String {
    format_ds9_regions_with_meta(regions, &[], coord_frame)
}

/// Format [`Region2D`] slices with optional per-region `exclude`, `color`, and `text` DS9 metadata.
pub fn format_ds9_regions_with_meta(
    regions: &[Region2D],
    metadata: &[Ds9RegionMeta],
    coord_frame: &str,
) -> String {
    let frame = match coord_frame.trim().to_ascii_lowercase().as_str() {
        "physical" => "physical",
        "fk5" => "fk5",
        "icrs" => "icrs",
        "galactic" => "galactic",
        _ => "image",
    };
    let shift = if frame == "image" { 0.5 } else { 0.0 };
    let mut out = String::with_capacity(256 + regions.len() * 64);
    out.push_str("# Region file format: DS9 version 4.1\n");
    out.push_str(
        "global color=green dashlist=8 3 width=1 font=\"helvetica 10 normal roman\" select=1 highlite=1 dash=0 fixed=0 edit=1 move=1 delete=1 include=1 source=1\n",
    );
    let _ = writeln!(out, "{frame}");

    for (idx, region) in regions.iter().enumerate() {
        if !region.is_finite_valid() {
            continue;
        }
        let meta = metadata.get(idx);
        let prefix = if meta.is_some_and(|m| m.exclude) { "-" } else { "" };
        let mut comment_parts: Vec<String> = Vec::new();
        if let Region2D::Slit { width_px, .. } = region {
            comment_parts.push(format!("line=0 0 width={width_px:.4}"));
        }
        if let Some(m) = meta {
            if let Some(ref c) = m.color {
                let sanitized_c: String = c
                    .chars()
                    .take_while(|&ch| !matches!(ch, '\r' | '\n' | '\0' | '#'))
                    .filter(|ch| !ch.is_whitespace() && !ch.is_control())
                    .collect();
                if !sanitized_c.is_empty() && !sanitized_c.eq_ignore_ascii_case("green") {
                    comment_parts.push(format!("color={sanitized_c}"));
                }
            }
            if let Some(ref t) = m.text {
                let sanitized: String = t
                    .chars()
                    .map(|ch| {
                        if matches!(ch, '\r' | '\n' | '\0' | '{' | '}') || ch.is_control() {
                            ' '
                        } else {
                            ch
                        }
                    })
                    .collect::<String>()
                    .trim()
                    .to_string();
                if !sanitized.is_empty() {
                    comment_parts.push(format!("text={{{sanitized}}}"));
                }
            }
        }
        let comment_suffix = if comment_parts.is_empty() {
            String::new()
        } else {
            format!(" # {}", comment_parts.join(" "))
        };

        match region {
            Region2D::Circle { cx, cy, r } => {
                let _ = writeln!(
                    out,
                    "{prefix}circle({:.6},{:.6},{:.6}){comment_suffix}",
                    cx + shift,
                    cy + shift,
                    r
                );
            }
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                let _ = writeln!(
                    out,
                    "{prefix}annulus({:.6},{:.6},{:.6},{:.6}){comment_suffix}",
                    cx + shift,
                    cy + shift,
                    r_inner,
                    r_outer
                );
            }
            Region2D::Box {
                cx,
                cy,
                width,
                height,
                angle_deg,
            } => {
                let _ = writeln!(
                    out,
                    "{prefix}box({:.6},{:.6},{:.6},{:.6},{:.6}){comment_suffix}",
                    cx + shift,
                    cy + shift,
                    width,
                    height,
                    angle_deg
                );
            }
            Region2D::Polygon { vertices } => {
                if vertices.len() >= 3 {
                    out.push_str(prefix);
                    out.push_str("polygon(");
                    for (vi, v) in vertices.iter().enumerate() {
                        if vi > 0 {
                            out.push(',');
                        }
                        let _ = write!(out, "{:.6},{:.6}", v[0] + shift, v[1] + shift);
                    }
                    out.push(')');
                    out.push_str(&comment_suffix);
                    out.push('\n');
                }
            }
            Region2D::Slit {
                x0,
                y0,
                x1,
                y1,
                width_px: _,
            } => {
                let _ = writeln!(
                    out,
                    "{prefix}line({:.6},{:.6},{:.6},{:.6}){comment_suffix}",
                    x0 + shift,
                    y0 + shift,
                    x1 + shift,
                    y1 + shift
                );
            }
        }
    }
    out
}

fn parse_sexagesimal_hms(tok: &str) -> Result<f64, String> {
    let s = tok.trim();
    let replaced_raw = s.replace(['h', 'H', 'm', 'M', 's', 'S'], ":");
    let replaced = replaced_raw.strip_suffix(':').unwrap_or(&replaced_raw);
    let parts: Vec<&str> = replaced.split(':').map(str::trim).collect();
    if !(2..=3).contains(&parts.len()) || parts.iter().any(|p| p.is_empty()) {
        return Err(format!("Invalid DS9 RA sexagesimal coordinate '{tok}'"));
    }
    let h: f64 = parts[0]
        .parse()
        .map_err(|_| format!("Invalid DS9 RA sexagesimal coordinate '{tok}'"))?;
    let m: f64 = parts[1]
        .parse()
        .map_err(|_| format!("Invalid DS9 RA sexagesimal coordinate '{tok}'"))?;
    let sec: f64 = if parts.len() == 3 {
        parts[2]
            .parse()
            .map_err(|_| format!("Invalid DS9 RA sexagesimal coordinate '{tok}'"))?
    } else {
        0.0
    };
    if !h.is_finite()
        || !m.is_finite()
        || !sec.is_finite()
        || parts[0].starts_with(['+', '-'])
        || parts[1].starts_with(['+', '-'])
        || parts.get(2).is_some_and(|p| p.starts_with(['+', '-']))
        || !(0.0..24.0).contains(&h)
        || !(0.0..60.0).contains(&m)
        || !(0.0..60.0).contains(&sec)
    {
        return Err(format!("Out-of-range DS9 RA sexagesimal coordinate '{tok}'"));
    }
    Ok((h + m / 60.0 + sec / 3600.0) * 15.0)
}

fn parse_sexagesimal_dms(tok: &str) -> Result<f64, String> {
    let s = tok.trim();
    let (sign, unsigned) = if let Some(rest) = s.strip_prefix('-') {
        (-1.0, rest)
    } else if let Some(rest) = s.strip_prefix('+') {
        (1.0, rest)
    } else {
        (1.0, s)
    };
    let replaced_raw = unsigned.replace(['d', 'D', 'm', 'M', 's', 'S', '\'', '"'], ":");
    let replaced = replaced_raw.strip_suffix(':').unwrap_or(&replaced_raw);
    let parts: Vec<&str> = replaced.split(':').map(str::trim).collect();
    if !(2..=3).contains(&parts.len()) || parts.iter().any(|p| p.is_empty()) {
        return Err(format!("Invalid DS9 Dec sexagesimal coordinate '{tok}'"));
    }
    let d: f64 = parts[0]
        .parse()
        .map_err(|_| format!("Invalid DS9 Dec sexagesimal coordinate '{tok}'"))?;
    let m: f64 = parts[1]
        .parse()
        .map_err(|_| format!("Invalid DS9 Dec sexagesimal coordinate '{tok}'"))?;
    let sec: f64 = if parts.len() == 3 {
        parts[2]
            .parse()
            .map_err(|_| format!("Invalid DS9 Dec sexagesimal coordinate '{tok}'"))?
    } else {
        0.0
    };
    if !d.is_finite()
        || !m.is_finite()
        || !sec.is_finite()
        || parts[0].starts_with(['+', '-'])
        || parts[1].starts_with(['+', '-'])
        || parts.get(2).is_some_and(|p| p.starts_with(['+', '-']))
        || d < 0.0
        || !(0.0..60.0).contains(&m)
        || !(0.0..60.0).contains(&sec)
    {
        return Err(format!("Out-of-range DS9 Dec sexagesimal coordinate '{tok}'"));
    }
    let val = sign * (d + m / 60.0 + sec / 3600.0);
    if !(-90.0..=90.0).contains(&val) {
        return Err(format!("Out-of-range DS9 Dec sexagesimal coordinate '{tok}'"));
    }
    Ok(val)
}

fn is_ra_arg_slot(shape: &str, idx: usize) -> bool {
    match shape {
        "polygon" => idx.is_multiple_of(2),
        "line" | "vector" | "slit" => idx == 0 || idx == 2,
        _ => idx == 0,
    }
}

fn is_dec_arg_slot(shape: &str, idx: usize) -> bool {
    match shape {
        "polygon" => !idx.is_multiple_of(2),
        "line" | "vector" | "slit" => idx == 1 || idx == 3,
        _ => idx == 1,
    }
}

fn parse_ds9_numbers_for_shape(
    shape: &str,
    arg_str: &str,
    coord_frame: &str,
) -> Result<Vec<f64>, String> {
    let is_sky = matches!(
        coord_frame,
        "fk5" | "fk4" | "icrs" | "galactic" | "j2000"
    );
    let mut nums = Vec::new();
    for tok in arg_str.split([',', ' ', '\t']) {
        let t = tok.trim();
        if t.is_empty() {
            continue;
        }
        let idx = nums.len();
        if is_sky && is_ra_arg_slot(shape, idx) && (t.contains(':') || t.contains(['h', 'H'])) {
            nums.push(parse_sexagesimal_hms(t)?);
            continue;
        }
        if is_sky
            && is_dec_arg_slot(shape, idx)
            && (t.contains(':') || (t.contains(['d', 'D']) && t.contains(['m', 'M', '\''])))
        {
            nums.push(parse_sexagesimal_dms(t)?);
            continue;
        }
        let (clean, unit_scale) = if let Some(s) = t.strip_suffix('"') {
            (s, if is_sky { 1.0 / 3600.0 } else { 1.0 })
        } else if let Some(s) = t.strip_suffix('\'') {
            (s, if is_sky { 1.0 / 60.0 } else { 1.0 })
        } else {
            (t.trim_end_matches(['i', 'p', 'd', 'D']), 1.0)
        };
        let val = clean
            .parse::<f64>()
            .map_err(|_| format!("Invalid DS9 numeric coordinate '{t}'"))?;
        if !val.is_finite() {
            return Err(format!("Non-finite DS9 numeric coordinate '{t}'"));
        }
        nums.push(val * unit_scale);
    }
    Ok(nums)
}

fn extract_comment_meta(comment: &str) -> (Option<f64>, Option<String>, Option<String>) {
    let mut width = None;
    let mut color = None;
    for tok in comment.split_whitespace() {
        if let Some(rest) = tok.strip_prefix("width=") {
            if let Ok(w) = rest.parse::<f64>() {
                if w.is_finite() && w > 0.0 {
                    width = Some(w);
                }
            }
        } else if let Some(rest) = tok.strip_prefix("color=") {
            let trimmed = rest.trim();
            if !trimmed.is_empty() {
                color = Some(trimmed.to_string());
            }
        }
    }
    let text = comment.find("text=").and_then(|idx| {
        let rest = comment[idx + 5..].trim_start();
        if let Some(inner) = rest.strip_prefix('{') {
            inner.find('}').map(|end| inner[..end].to_string())
        } else if let Some(inner) = rest.strip_prefix('"') {
            inner.find('"').map(|end| inner[..end].to_string())
        } else if let Some(inner) = rest.strip_prefix('\'') {
            inner.find('\'').map(|end| inner[..end].to_string())
        } else {
            rest.split_whitespace().next().map(str::to_string)
        }
    });
    (width, color, text)
}

/// Parse SAOImage DS9 `.reg` text into a [`Ds9RegionFile`] containing coordinate frame,
/// `Vec<Region2D>`, and per-region [`Ds9RegionMeta`] (`exclude`, `color`, `text`).
/// Supports `image`, `physical`, `fk5`, `icrs`, `galactic` headers, sexagesimal `fk5`/`icrs`
/// coordinates, `-` exclusion prefixes, and `circle`, `annulus`, `box`, `polygon`, `line` regions.
pub fn parse_ds9_regions(text: &str) -> Result<Ds9RegionFile, String> {
    if text.len() > MAX_DS9_INPUT_BYTES {
        return Err(format!(
            "DS9 region file exceeds maximum supported size ({MAX_DS9_INPUT_BYTES} bytes)"
        ));
    }
    let mut coord_frame = "image".to_string();
    let mut regions = Vec::new();
    let mut metadata = Vec::new();

    for raw_line in text.lines() {
        let trimmed = raw_line.trim();
        if trimmed.is_empty() || trimmed.starts_with('#') {
            continue;
        }
        let lower = trimmed.to_ascii_lowercase();
        if lower.starts_with("global ") || lower == "global" {
            continue;
        }
        if matches!(
            lower.as_str(),
            "image" | "physical" | "fk5" | "fk4" | "icrs" | "galactic" | "linear"
        ) {
            coord_frame = lower;
            continue;
        }

        // Split multiple semicolon-separated statements on one line while preserving inline # comments
        let (code_part, comment_part) = match trimmed.split_once('#') {
            Some((c, m)) => (c.trim(), m.trim()),
            None => (trimmed, ""),
        };

        let (comment_width, comment_color, comment_text) = extract_comment_meta(comment_part);

        for stmt in code_part.split(';') {
            let trimmed_stmt = stmt.trim();
            if trimmed_stmt.is_empty() {
                continue;
            }
            let (exclude, s) = if let Some(rest) = trimmed_stmt.strip_prefix('-') {
                (true, rest.trim_start())
            } else if let Some(rest) = trimmed_stmt.strip_prefix('+') {
                (false, rest.trim_start())
            } else {
                (false, trimmed_stmt)
            };
            if s.is_empty() {
                continue;
            }
            let s_lower = s.to_ascii_lowercase();
            if matches!(
                s_lower.as_str(),
                "image" | "physical" | "fk5" | "fk4" | "icrs" | "galactic" | "linear"
            ) {
                coord_frame = s_lower;
                continue;
            }
            let Some(open_idx) = s.find('(') else {
                continue;
            };
            let Some(close_idx) = s.find(')') else {
                return Err(format!("Unclosed DS9 region expression: '{s}'"));
            };
            if close_idx <= open_idx || !s[close_idx + 1..].trim().is_empty() {
                return Err(format!("Malformed DS9 region expression: '{s}'"));
            }
            if regions.len() >= MAX_DS9_REGIONS {
                return Err(format!(
                    "DS9 region file exceeds maximum region count ({MAX_DS9_REGIONS})"
                ));
            }
            let shift = if coord_frame == "image" { 0.5 } else { 0.0 };
            let shape = s[..open_idx].trim().to_ascii_lowercase();
            let args = parse_ds9_numbers_for_shape(
                &shape,
                &s[open_idx + 1..close_idx],
                &coord_frame,
            )?;
            let meta = Ds9RegionMeta {
                exclude,
                color: comment_color.clone(),
                text: comment_text.clone(),
            };

            match shape.as_str() {
                "circle" => {
                    if args.len() < 3 {
                        return Err(format!("DS9 circle requires 3 args, got {}", args.len()));
                    }
                    regions.push(Region2D::Circle {
                        cx: args[0] - shift,
                        cy: args[1] - shift,
                        r: args[2].abs(),
                    });
                    metadata.push(meta);
                }
                "annulus" => {
                    if args.len() < 4 {
                        return Err(format!("DS9 annulus requires 4 args, got {}", args.len()));
                    }
                    regions.push(Region2D::Annulus {
                        cx: args[0] - shift,
                        cy: args[1] - shift,
                        r_inner: args[2].abs().min(args[3].abs()),
                        r_outer: args[2].abs().max(args[3].abs()),
                    });
                    metadata.push(meta);
                }
                "box" => {
                    if args.len() < 4 {
                        return Err(format!("DS9 box requires 4 or 5 args, got {}", args.len()));
                    }
                    let angle_deg = args.get(4).copied().unwrap_or(0.0);
                    regions.push(Region2D::Box {
                        cx: args[0] - shift,
                        cy: args[1] - shift,
                        width: args[2].abs(),
                        height: args[3].abs(),
                        angle_deg,
                    });
                    metadata.push(meta);
                }
                "polygon" => {
                    if args.len() < 6 || !args.len().is_multiple_of(2) {
                        return Err(format!(
                            "DS9 polygon requires an even number >= 6 of coordinates, got {}",
                            args.len()
                        ));
                    }
                    if args.len() / 2 > MAX_DS9_POLYGON_VERTICES {
                        return Err(format!(
                            "DS9 polygon exceeds maximum vertex count ({MAX_DS9_POLYGON_VERTICES})"
                        ));
                    }
                    let vertices: Vec<[f64; 2]> = args
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|pair| [pair[0] - shift, pair[1] - shift])
                        .collect();
                    regions.push(Region2D::Polygon { vertices });
                    metadata.push(meta);
                }
                "line" | "vector" | "slit" => {
                    if args.len() < 4 {
                        return Err(format!("DS9 line requires 4 args, got {}", args.len()));
                    }
                    let width_px = args
                        .get(4)
                        .copied()
                        .or(comment_width)
                        .unwrap_or(3.0);
                    if !width_px.is_finite() || width_px <= 0.0 {
                        return Err(format!(
                            "DS9 line width_px must be finite and > 0, got {width_px}"
                        ));
                    }
                    regions.push(Region2D::Slit {
                        x0: args[0] - shift,
                        y0: args[1] - shift,
                        x1: args[2] - shift,
                        y1: args[3] - shift,
                        width_px,
                    });
                    metadata.push(meta);
                }
                _ => {
                    // Ignore unrecognized DS9 annotation primitives (e.g. text/point/ruler)
                }
            }
        }
    }

    Ok(Ds9RegionFile {
        coord_frame,
        regions,
        metadata,
    })
}

/// Extracted iso-contour polylines for a single scalar level.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct IsoContourLevel {
    /// Scalar threshold value for this contour level.
    pub level: f64,
    /// Connected polylines in 0-based image coordinates where pixel `(ix, iy)` has center `(ix + 0.5, iy + 0.5)`.
    pub polylines: Vec<Vec<[f64; 2]>>,
    /// Parallel flag indicating whether each polyline forms a closed loop.
    pub closed: Vec<bool>,
    /// Total raw Marching-Squares segments extracted at this level before stitching.
    pub segment_count: usize,
}

/// Peak-preserving min/max envelope decimated 1D profile.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct DecimatedProfile {
    pub x: Vec<f64>,
    pub y: Vec<f64>,
    pub original_len: usize,
    pub decimated: bool,
}

/// NaN-safe normalized separable Gaussian pre-smoothing on a 2D row-major grid.
/// Non-finite pixels remain `NaN` and do not contaminate neighboring finite pixels.
pub fn smooth_grid_gaussian(grid: &[f32], width: usize, height: usize, sigma_px: f64) -> Vec<f64> {
    let Some(n) = width.checked_mul(height) else {
        return Vec::new();
    };
    if n == 0 || grid.len() < n {
        return Vec::new();
    }
    if !sigma_px.is_finite() || sigma_px <= 1e-6 {
        return grid[..n]
            .iter()
            .map(|&v| if v.is_finite() { f64::from(v) } else { f64::NAN })
            .collect();
    }

    let sigma = sigma_px.clamp(0.0, 12.0);
    let radius = (3.0 * sigma).ceil() as isize;
    let klen = (2 * radius + 1) as usize;
    let inv_2s2 = 1.0 / (2.0 * sigma * sigma);
    let mut kernel = Vec::with_capacity(klen);
    for d in -radius..=radius {
        let df = d as f64;
        kernel.push((-df * df * inv_2s2).exp());
    }

    // Horizontal pass (clamp kernel range once per ix to avoid per-tap bounds checks)
    let r_usize = radius as usize;
    let mut horiz = vec![f64::NAN; n];
    for iy in 0..height {
        let row = iy * width;
        for ix in 0..width {
            if !grid[row + ix].is_finite() {
                continue;
            }
            let x_lo = ix.saturating_sub(r_usize);
            let x_hi = (ix + r_usize).min(width - 1);
            let k_start = r_usize - (ix - x_lo);
            let mut sum = 0.0;
            let mut wsum = 0.0;
            for (offset, nx) in (x_lo..=x_hi).enumerate() {
                let val = grid[row + nx];
                if val.is_finite() {
                    let kw = kernel[k_start + offset];
                    sum += kw * f64::from(val);
                    wsum += kw;
                }
            }
            if wsum > 0.0 {
                horiz[row + ix] = sum / wsum;
            }
        }
    }

    // Vertical pass (clamp kernel range once per iy outside the inner ix loop)
    let mut out = vec![f64::NAN; n];
    for iy in 0..height {
        let row = iy * width;
        let y_lo = iy.saturating_sub(r_usize);
        let y_hi = (iy + r_usize).min(height - 1);
        let k_start = r_usize - (iy - y_lo);
        for ix in 0..width {
            if !grid[row + ix].is_finite() {
                continue;
            }
            let mut sum = 0.0;
            let mut wsum = 0.0;
            for (offset, ny) in (y_lo..=y_hi).enumerate() {
                let val = horiz[ny * width + ix];
                if val.is_finite() {
                    let kw = kernel[k_start + offset];
                    sum += kw * val;
                    wsum += kw;
                }
            }
            if wsum > 0.0 {
                out[row + ix] = sum / wsum;
            }
        }
    }
    out
}

/// Compute automatic contour levels for a 2D scalar grid.
/// Supported modes: `"sigma"` (3σ, 5σ, 10σ above median using MAD RMS), `"log"`, and `"linear"`.
pub fn compute_auto_contour_levels(grid: &[f32], mode: &str, count: usize) -> Vec<f64> {
    let mut finite: Vec<f64> = grid
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .map(f64::from)
        .collect();
    if finite.is_empty() {
        return Vec::new();
    }
    finite.sort_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let n = finite.len();
    let vmin = finite[0];
    let vmax = finite[n - 1];
    if (vmax - vmin).abs() <= 1e-30 {
        return Vec::new();
    }
    let k = count.clamp(1, 32);

    let linear_fallback = |lo: f64, hi: f64, m: usize| -> Vec<f64> {
        let span = hi - lo;
        if span <= 1e-30 {
            return Vec::new();
        }
        (0..m)
            .map(|i| lo + span * ((i + 1) as f64) / ((m + 1) as f64))
            .collect()
    };

    match mode.trim().to_ascii_lowercase().as_str() {
        "sigma" => {
            let median = if n % 2 == 1 {
                finite[n / 2]
            } else {
                0.5 * (finite[n / 2 - 1] + finite[n / 2])
            };
            for v in &mut finite {
                *v = (*v - median).abs();
            }
            let mad = select_median_in_place(&mut finite);
            let sigma = MAD_TO_RMS * mad;
            if sigma > 1e-30 {
                let multipliers: &[f64] = match k {
                    1 => &[3.0],
                    2 => &[3.0, 5.0],
                    3 => &[3.0, 5.0, 10.0],
                    4 => &[2.0, 3.0, 5.0, 10.0],
                    5 => &[2.0, 3.0, 5.0, 10.0, 20.0],
                    _ => &[1.5, 2.0, 3.0, 5.0, 10.0, 20.0, 40.0],
                };
                let levels: Vec<f64> = multipliers
                    .iter()
                    .take(k)
                    .map(|&m| median + m * sigma)
                    .filter(|&lv| lv > vmin && lv < vmax)
                    .collect();
                if !levels.is_empty() {
                    return levels;
                }
            }
            linear_fallback(vmin, vmax, k)
        }
        "log" => {
            let min_pos = finite.iter().copied().find(|&v| v > 0.0);
            if let Some(mp) = min_pos {
                if vmax > mp * 1.01 {
                    let lo = mp.max(vmax * 1e-4);
                    let hi = vmax * 0.92;
                    if hi > lo * 1.01 {
                        let log_lo = lo.log10();
                        let log_hi = hi.log10();
                        return (0..k)
                            .map(|i| {
                                let f = if k == 1 {
                                    0.5
                                } else {
                                    (i as f64) / ((k - 1) as f64)
                                };
                                10.0_f64.powf(log_lo + f * (log_hi - log_lo))
                            })
                            .collect();
                    }
                }
            }
            linear_fallback(vmin, vmax, k)
        }
        _ => {
            // "linear"
            let p10 = finite[(n as f64 * 0.10) as usize];
            let p95 = finite[((n - 1) as f64 * 0.95) as usize];
            if p95 > p10 + 1e-30 {
                linear_fallback(p10, p95, k)
            } else {
                linear_fallback(vmin, vmax, k)
            }
        }
    }
}

/// Exact Marching-Squares iso-contour extraction with linear edge interpolation,
/// Nielson-Hamann asymptotic decider saddle disambiguation, NaN-safe Gaussian pre-smoothing,
/// and topological edge-key polyline stitching.
pub fn extract_iso_contours(
    grid: &[f32],
    width: usize,
    height: usize,
    levels: &[f64],
    smooth_sigma_px: f64,
) -> Vec<IsoContourLevel> {
    let Some(total) = width.checked_mul(height) else {
        return Vec::new();
    };
    if width < 2 || height < 2 || grid.len() < total || levels.is_empty() {
        return Vec::new();
    }

    let field = smooth_grid_gaussian(grid, width, height, smooth_sigma_px);

    // Canonical topological edge key:
    // kind = 0 => horizontal edge between (ix, iy) and (ix + 1, iy)
    // kind = 1 => vertical edge between (ix, iy) and (ix, iy + 1)
    type EdgeKey = (u8, usize, usize);

    let interp_edge = |edge: u8,
                       ix: usize,
                       iy: usize,
                       v00: f64,
                       v10: f64,
                       v11: f64,
                       v01: f64,
                       level: f64|
     -> (EdgeKey, [f64; 2]) {
        let fx = ix as f64 + 0.5;
        let fy = iy as f64 + 0.5;
        let frac = |va: f64, vb: f64| -> f64 {
            let denom = vb - va;
            if denom.abs() <= 1e-30 {
                0.5
            } else {
                ((level - va) / denom).clamp(0.0, 1.0)
            }
        };
        match edge {
            0 => {
                // bottom: c0(fx, fy) -> c1(fx+1, fy)
                let t = frac(v00, v10);
                ((0, ix, iy), [fx + t, fy])
            }
            1 => {
                // right: c1(fx+1, fy) -> c2(fx+1, fy+1)
                let t = frac(v10, v11);
                ((1, ix + 1, iy), [fx + 1.0, fy + t])
            }
            2 => {
                // top: c3(fx, fy+1) -> c2(fx+1, fy+1)
                let t = frac(v01, v11);
                ((0, ix, iy + 1), [fx + t, fy + 1.0])
            }
            _ => {
                // left: c0(fx, fy) -> c3(fx, fy+1)
                let t = frac(v00, v01);
                ((1, ix, iy), [fx, fy + t])
            }
        }
    };

    let mut out = Vec::with_capacity(levels.len());
    for &level in levels {
        if !level.is_finite() {
            continue;
        }

        // Map each crossed grid edge to a compact vertex ID
        let mut edge_to_vid: std::collections::HashMap<EdgeKey, usize> =
            std::collections::HashMap::new();
        let mut coords: Vec<[f64; 2]> = Vec::new();
        let mut segments: Vec<(usize, usize)> = Vec::new();

        let mut add_seg = |ea: (EdgeKey, [f64; 2]), eb: (EdgeKey, [f64; 2])| {
            if !ea.1[0].is_finite()
                || !ea.1[1].is_finite()
                || !eb.1[0].is_finite()
                || !eb.1[1].is_finite()
            {
                return;
            }
            let va = *edge_to_vid.entry(ea.0).or_insert_with(|| {
                let id = coords.len();
                coords.push(ea.1);
                id
            });
            let vb = *edge_to_vid.entry(eb.0).or_insert_with(|| {
                let id = coords.len();
                coords.push(eb.1);
                id
            });
            if va != vb {
                segments.push((va, vb));
            }
        };

        for iy in 0..(height - 1) {
            let row0 = iy * width;
            let row1 = (iy + 1) * width;
            for ix in 0..(width - 1) {
                let v00 = field[row0 + ix];
                let v10 = field[row0 + ix + 1];
                let v11 = field[row1 + ix + 1];
                let v01 = field[row1 + ix];
                if !(v00.is_finite() && v10.is_finite() && v11.is_finite() && v01.is_finite()) {
                    continue;
                }

                let mut mask = 0u8;
                if v00 >= level {
                    mask |= 1;
                }
                if v10 >= level {
                    mask |= 2;
                }
                if v11 >= level {
                    mask |= 4;
                }
                if v01 >= level {
                    mask |= 8;
                }
                if mask == 0 || mask == 15 {
                    continue;
                }

                let pt = |e: u8| interp_edge(e, ix, iy, v00, v10, v11, v01, level);
                match mask {
                    1 | 14 => add_seg(pt(3), pt(0)),
                    2 | 13 => add_seg(pt(0), pt(1)),
                    3 | 12 => add_seg(pt(3), pt(1)),
                    4 | 11 => add_seg(pt(1), pt(2)),
                    6 | 9 => add_seg(pt(0), pt(2)),
                    7 | 8 => add_seg(pt(3), pt(2)),
                    5 => {
                        // Nielson-Hamann asymptotic decider for bilinear saddle
                        let det = (v00 - level) * (v11 - level) - (v10 - level) * (v01 - level);
                        if det >= 0.0 {
                            add_seg(pt(0), pt(1));
                            add_seg(pt(2), pt(3));
                        } else {
                            add_seg(pt(3), pt(0));
                            add_seg(pt(1), pt(2));
                        }
                    }
                    10 => {
                        let det = (v00 - level) * (v11 - level) - (v10 - level) * (v01 - level);
                        if det <= 0.0 {
                            add_seg(pt(3), pt(0));
                            add_seg(pt(1), pt(2));
                        } else {
                            add_seg(pt(0), pt(1));
                            add_seg(pt(2), pt(3));
                        }
                    }
                    _ => {}
                }
            }
        }

        let segment_count = segments.len();
        if segment_count == 0 {
            out.push(IsoContourLevel {
                level,
                polylines: Vec::new(),
                closed: Vec::new(),
                segment_count: 0,
            });
            continue;
        }

        // Build adjacency list of (neighbor_vertex, segment_idx)
        let n_verts = coords.len();
        let mut adj: Vec<Vec<(usize, usize)>> = vec![Vec::new(); n_verts];
        for (si, &(a, b)) in segments.iter().enumerate() {
            adj[a].push((b, si));
            adj[b].push((a, si));
        }
        let mut used = vec![false; segment_count];
        let mut polylines: Vec<Vec<[f64; 2]>> = Vec::new();
        let mut closed_flags: Vec<bool> = Vec::new();

        // Pass 1: trace open chains starting from vertices with degree != 2
        for start in 0..n_verts {
            if adj[start].len() == 2 {
                continue;
            }
            for &(next_v, seg_idx) in &adj[start] {
                if used[seg_idx] {
                    continue;
                }
                used[seg_idx] = true;
                let mut chain = vec![coords[start], coords[next_v]];
                let mut cur = next_v;
                loop {
                    let mut advanced = false;
                    for &(nb, si) in &adj[cur] {
                        if !used[si] {
                            used[si] = true;
                            chain.push(coords[nb]);
                            cur = nb;
                            advanced = true;
                            break;
                        }
                    }
                    if !advanced {
                        break;
                    }
                }
                if chain.len() >= 2 {
                    let is_closed = cur == start && chain.len() >= 4;
                    polylines.push(chain);
                    closed_flags.push(is_closed);
                }
            }
        }

        // Pass 2: trace remaining closed loops
        for seg_idx in 0..segment_count {
            if used[seg_idx] {
                continue;
            }
            let (start, next_v) = segments[seg_idx];
            used[seg_idx] = true;
            let mut chain = vec![coords[start], coords[next_v]];
            let mut cur = next_v;
            loop {
                let mut advanced = false;
                for &(nb, si) in &adj[cur] {
                    if !used[si] {
                        used[si] = true;
                        chain.push(coords[nb]);
                        cur = nb;
                        advanced = true;
                        break;
                    }
                }
                if !advanced {
                    break;
                }
            }
            if chain.len() >= 2 {
                let is_closed = cur == start && chain.len() >= 4;
                polylines.push(chain);
                closed_flags.push(is_closed);
            }
        }

        out.push(IsoContourLevel {
            level,
            polylines,
            closed: closed_flags,
            segment_count,
        });
    }

    out
}

/// CARTA-style O(N) peak-preserving min/max envelope decimation for 1D spectral profiles.
///
/// Partitions `(x, y)` into `max_buckets` contiguous buckets and emits the exact finite
/// `(min, max)` pair per bucket in index order, guaranteeing that narrow absorption troughs
/// and emission spikes are never aliased away when `x.len() > 2 * max_buckets`.
pub fn decimate_minmax_envelope(x: &[f64], y: &[f64], max_buckets: usize) -> DecimatedProfile {
    let n = x.len().min(y.len());
    if n == 0 {
        return DecimatedProfile {
            x: Vec::new(),
            y: Vec::new(),
            original_len: 0,
            decimated: false,
        };
    }

    if max_buckets == 0 || n <= max_buckets.saturating_mul(2) {
        let mut ox = Vec::with_capacity(n);
        let mut oy = Vec::with_capacity(n);
        for i in 0..n {
            if x[i].is_finite() && y[i].is_finite() {
                ox.push(x[i]);
                oy.push(y[i]);
            }
        }
        return DecimatedProfile {
            x: ox,
            y: oy,
            original_len: n,
            decimated: false,
        };
    }

    let mut ox = Vec::with_capacity(max_buckets * 2);
    let mut oy = Vec::with_capacity(max_buckets * 2);

    for b in 0..max_buckets {
        let start = ((b as u128) * (n as u128) / (max_buckets as u128)) as usize;
        let end = (((b + 1) as u128) * (n as u128) / (max_buckets as u128)) as usize;
        if start >= end {
            continue;
        }
        let mut min_idx: Option<usize> = None;
        let mut max_idx: Option<usize> = None;
        let mut min_val = f64::INFINITY;
        let mut max_val = f64::NEG_INFINITY;

        for i in start..end {
            let xi = x[i];
            let yi = y[i];
            if !xi.is_finite() || !yi.is_finite() {
                continue;
            }
            if yi < min_val {
                min_val = yi;
                min_idx = Some(i);
            }
            if yi > max_val {
                max_val = yi;
                max_idx = Some(i);
            }
        }

        match (min_idx, max_idx) {
            (Some(i_min), Some(i_max)) => {
                if i_min < i_max {
                    ox.push(x[i_min]);
                    oy.push(y[i_min]);
                    ox.push(x[i_max]);
                    oy.push(y[i_max]);
                } else if i_max < i_min {
                    ox.push(x[i_max]);
                    oy.push(y[i_max]);
                    ox.push(x[i_min]);
                    oy.push(y[i_min]);
                } else {
                    ox.push(x[i_min]);
                    oy.push(y[i_min]);
                }
            }
            (Some(idx), None) | (None, Some(idx)) => {
                ox.push(x[idx]);
                oy.push(y[idx]);
            }
            (None, None) => {}
        }
    }

    DecimatedProfile {
        x: ox,
        y: oy,
        original_len: n,
        decimated: true,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_circle_annulus_box_polygon_stats_exact() {
        let w = 100usize;
        let h = 100usize;
        // Uniform unit image for exact geometric area verification
        let ones = vec![1.0_f64; w * h];

        // Circle r = 10 -> area ~ pi * 100 = 314.16
        let circle = Region2D::Circle {
            cx: 50.0,
            cy: 50.0,
            r: 10.0,
        };
        let cs = compute_region_stats(&ones, w, h, &circle);
        let expected_circle = std::f64::consts::PI * 100.0;
        assert!(
            ((cs.pixel_count as f64) - expected_circle).abs() / expected_circle < 0.02,
            "circle area mismatch: got {} vs {expected_circle}",
            cs.pixel_count
        );
        assert!((cs.sum - cs.pixel_count as f64).abs() < 1e-9);
        assert!((cs.mean - 1.0).abs() < 1e-9);
        assert!((cs.median - 1.0).abs() < 1e-9);
        assert!(cs.mad_rms.abs() < 1e-9);
        assert_eq!(cs.histogram_64.iter().sum::<u32>() as usize, cs.finite_count);
        assert!(!cs.radial_profile.is_empty());

        // Annulus r_in = 5, r_out = 10 -> area ~ pi * (100 - 25) = 235.62
        let ann = Region2D::Annulus {
            cx: 50.0,
            cy: 50.0,
            r_inner: 5.0,
            r_outer: 10.0,
        };
        let anns = compute_region_stats(&ones, w, h, &ann);
        let expected_ann = std::f64::consts::PI * (100.0 - 25.0);
        assert!(
            ((anns.pixel_count as f64) - expected_ann).abs() / expected_ann < 0.03,
            "annulus area mismatch: got {} vs {expected_ann}",
            anns.pixel_count
        );

        // Axis-aligned Box 12 x 8 -> exact 96 pixels
        let box_aligned = Region2D::Box {
            cx: 50.0,
            cy: 50.0,
            width: 12.0,
            height: 8.0,
            angle_deg: 0.0,
        };
        let bs0 = compute_region_stats(&ones, w, h, &box_aligned);
        assert_eq!(bs0.pixel_count, 96);

        // Rotated Box 20 x 10 at 37 deg -> area ~ 200 pixels
        let box_rot = Region2D::Box {
            cx: 50.0,
            cy: 50.0,
            width: 20.0,
            height: 10.0,
            angle_deg: 37.0,
        };
        let bs_rot = compute_region_stats(&ones, w, h, &box_rot);
        assert!(
            ((bs_rot.pixel_count as f64) - 200.0).abs() / 200.0 < 0.03,
            "rotated box area mismatch: got {} vs 200",
            bs_rot.pixel_count
        );

        // Concave L-shaped Polygon: 20x20 square minus 10x10 top-right cutout = 300 exact pixels!
        let l_poly = Region2D::Polygon {
            vertices: vec![
                [20.0, 20.0],
                [40.0, 20.0],
                [40.0, 30.0],
                [30.0, 30.0],
                [30.0, 40.0],
                [20.0, 40.0],
            ],
        };
        let ps = compute_region_stats(&ones, w, h, &l_poly);
        assert_eq!(
            ps.pixel_count, 300,
            "concave L-polygon should cover exactly 300 pixels"
        );
    }

    #[test]
    fn test_region_stats_median_mad_rms_and_peak() {
        // Construct a 20x20 image with known linear + outlier distribution inside a 10x10 box
        let w = 20usize;
        let h = 20usize;
        let mut data = vec![0.0_f64; w * h];
        // Fill box [5..15) x [5..15) with values alternating 10.0 - 2.0 and 10.0 + 2.0 -> median=10, MAD=2, mad_rms=2.9652
        for iy in 5..15 {
            for ix in 5..15 {
                let idx = iy * w + ix;
                data[idx] = if (ix + iy) % 2 == 0 { 8.0 } else { 12.0 };
            }
        }
        // Single bright peak at (10, 10)
        data[10 * w + 10] = 40.0;
        let region = Region2D::Box {
            cx: 10.0,
            cy: 10.0,
            width: 10.0,
            height: 10.0,
            angle_deg: 0.0,
        };
        let st = compute_region_stats(&data, w, h, &region);
        assert_eq!(st.pixel_count, 100);
        assert_eq!(st.peak_xy, [10, 10]);
        assert!((st.max - 40.0).abs() < 1e-9);
        assert!((st.min - 8.0).abs() < 1e-9);
        assert!((st.median - 12.0).abs() <= 2.0);
        // MAD of 49 values at 8, 50 values at 12, 1 value at 40: median=12, |x-12| has 50 zeros, 49 fours, 1 twenty-eight => MAD = 2.0? Wait: sorted |x-12| has 50 zeros (idx 0..49) and 49 fours (idx 50..98) => mid=50 -> 0.5*(0+4)=2.0 => mad_rms = 2.9652!
        assert!(
            (st.mad_rms - 2.0 * MAD_TO_RMS).abs() < 1e-6,
            "expected MAD RMS ~ {}, got {}",
            2.0 * MAD_TO_RMS,
            st.mad_rms
        );
        assert!(st.snr > 8.0, "expected high peak SNR, got {}", st.snr);
    }

    #[test]
    fn test_pv_slice_recovers_rotating_disk_velocity_gradient() {
        // Synthetic 3D rotating disk cube (32x32x41) with exact linear velocity gradient v(x) = 10 * (x - cx) km/s
        let nx = 32usize;
        let ny = 32usize;
        let nz = 41usize;
        let v_axis: Vec<f64> = (0..nz).map(|k| -200.0 + (k as f64) * 10.0).collect();
        let cx = 16.0_f64;
        let cy = 16.0_f64;
        let slope_kms_per_px = 10.0_f64;
        let sigma_v = 18.0_f64;

        let mut cube = vec![0.0_f32; nx * ny * nz];
        for y in 0..ny {
            let py = (y as f64) + 0.5;
            for x in 0..nx {
                let px = (x as f64) + 0.5;
                let r = ((px - cx).powi(2) + (py - cy).powi(2)).sqrt();
                let amp = 10.0 * (-(r / 12.0).powi(2)).exp();
                let v_rot = slope_kms_per_px * (px - cx);
                for (k, &v) in v_axis.iter().enumerate() {
                    let g = amp * (-0.5 * ((v - v_rot) / sigma_v).powi(2)).exp();
                    cube[x + nx * (y + ny * k)] = g as f32;
                }
            }
        }

        // Major-axis slit across disk center: (4, 16) -> (28, 16)
        let slit = PvSlit {
            x0: 4.0,
            y0: 16.0,
            x1: 28.0,
            y1: 16.0,
            width_px: 3.0,
        };
        let pv = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &slit, 0.5, 0.05).unwrap();
        assert_eq!(pv.n_vel, nz);
        assert!(pv.n_pos >= 25);
        assert!((pv.slit_length_px - 24.0).abs() < 1e-6);
        assert!((pv.slit_length_kpc - 12.0).abs() < 1e-6);

        // Verify linear velocity gradient v_centroid(offset_px) == slope * offset_px across inner disk
        let mut checked = 0usize;
        for (ip, &off) in pv.offset_px.iter().enumerate() {
            if off.abs() <= 10.0 {
                let vc = pv.v_centroid_kms[ip].expect("inner disk centroid should be finite");
                let expected = slope_kms_per_px * off;
                assert!(
                    (vc - expected).abs() < 3.0,
                    "PV centroid mismatch at offset={off}: got {vc} vs expected {expected}"
                );
                checked += 1;
            }
        }
        assert!(checked >= 15);
    }

    #[test]
    fn test_planck18_kpc_per_arcsec_accuracy() {
        // Exact flat-LCDM Planck18 (H0=67.66, Om=0.3111, OL=0.6889) benchmark values
        let cases = [
            (0.05, 1.0113),
            (0.50, 6.2772),
            (1.00, 8.2294),
            (2.00, 8.5906),
        ];
        for (z, expected) in cases {
            let got = wcs_kpc_per_arcsec(z);
            let rel_err = (got - expected).abs() / expected;
            assert!(
                rel_err < 0.01,
                "Planck18 kpc/arcsec at z={z}: got {got:.4}, expected {expected:.4} (rel_err={rel_err:.4})"
            );
        }
        assert_eq!(planck18_angular_diameter_distance_mpc(0.0), 0.0);
        // Angular diameter distance peaks around z ~ 1.6 (turnover check)
        let da1 = planck18_angular_diameter_distance_mpc(1.0);
        let da16 = planck18_angular_diameter_distance_mpc(1.6);
        let da3 = planck18_angular_diameter_distance_mpc(3.0);
        assert!(da16 > da1 && da16 > da3, "D_A(z) should peak near z~1.6");
    }

    #[test]
    fn test_ds9_regions_lossless_roundtrip() {
        let regions = vec![
            Region2D::Circle {
                cx: 64.25,
                cy: 32.75,
                r: 14.5,
            },
            Region2D::Annulus {
                cx: 50.0,
                cy: 50.0,
                r_inner: 8.0,
                r_outer: 16.0,
            },
            Region2D::Box {
                cx: 40.5,
                cy: 60.5,
                width: 24.0,
                height: 12.0,
                angle_deg: 33.5,
            },
            Region2D::Polygon {
                vertices: vec![[10.0, 10.0], [22.5, 12.0], [18.0, 28.0], [8.5, 21.0]],
            },
            Region2D::Slit {
                x0: 12.0,
                y0: 30.0,
                x1: 52.0,
                y1: 36.0,
                width_px: 5.0,
            },
        ];

        for frame in ["image", "physical", "fk5"] {
            let text = format_ds9_regions(&regions, frame);
            assert!(text.contains("# Region file format: DS9 version 4.1"));
            assert!(text.contains(&format!("\n{frame}\n")));
            let parsed = parse_ds9_regions(&text).expect("DS9 round-trip parse must succeed");
            assert_eq!(parsed.coord_frame, frame);
            assert_eq!(parsed.regions.len(), regions.len());
            for (orig, got) in regions.iter().zip(parsed.regions.iter()) {
                match (orig, got) {
                    (
                        Region2D::Circle { cx: a, cy: b, r: c },
                        Region2D::Circle { cx: x, cy: y, r: z },
                    ) => {
                        assert!((a - x).abs() < 1e-5 && (b - y).abs() < 1e-5 && (c - z).abs() < 1e-5);
                    }
                    (
                        Region2D::Annulus {
                            cx: a,
                            cy: b,
                            r_inner: c,
                            r_outer: d,
                        },
                        Region2D::Annulus {
                            cx: x,
                            cy: y,
                            r_inner: z,
                            r_outer: w,
                        },
                    ) => {
                        assert!(
                            (a - x).abs() < 1e-5
                                && (b - y).abs() < 1e-5
                                && (c - z).abs() < 1e-5
                                && (d - w).abs() < 1e-5
                        );
                    }
                    (
                        Region2D::Box {
                            cx: a,
                            cy: b,
                            width: c,
                            height: d,
                            angle_deg: e,
                        },
                        Region2D::Box {
                            cx: x,
                            cy: y,
                            width: z,
                            height: w,
                            angle_deg: ang,
                        },
                    ) => {
                        assert!(
                            (a - x).abs() < 1e-5
                                && (b - y).abs() < 1e-5
                                && (c - z).abs() < 1e-5
                                && (d - w).abs() < 1e-5
                                && (e - ang).abs() < 1e-5
                        );
                    }
                    (Region2D::Polygon { vertices: va }, Region2D::Polygon { vertices: vb }) => {
                        assert_eq!(va.len(), vb.len());
                        for (pa, pb) in va.iter().zip(vb.iter()) {
                            assert!((pa[0] - pb[0]).abs() < 1e-5 && (pa[1] - pb[1]).abs() < 1e-5);
                        }
                    }
                    (
                        Region2D::Slit {
                            x0: a,
                            y0: b,
                            x1: c,
                            y1: d,
                            width_px: e,
                        },
                        Region2D::Slit {
                            x0: x,
                            y0: y,
                            x1: z,
                            y1: w,
                            width_px: wp,
                        },
                    ) => {
                        assert!(
                            (a - x).abs() < 1e-5
                                && (b - y).abs() < 1e-5
                                && (c - z).abs() < 1e-5
                                && (d - w).abs() < 1e-5
                                && (e - wp).abs() < 1e-3
                        );
                    }
                    _ => panic!("Mismatched region variant after DS9 round-trip"),
                }
            }
        }
    }

    #[test]
    fn test_extract_iso_contours_gaussian_subpixel_radius_and_finite() {
        let w = 64usize;
        let h = 64usize;
        let cx = 32.0_f64;
        let cy = 32.0_f64;
        let sigma = 10.0_f64;
        let mut grid = vec![0.0_f32; w * h];
        for iy in 0..h {
            let py = iy as f64 + 0.5;
            for ix in 0..w {
                let px = ix as f64 + 0.5;
                let r2 = (px - cx).powi(2) + (py - cy).powi(2);
                grid[iy * w + ix] = (-0.5 * r2 / (sigma * sigma)).exp() as f32;
            }
        }

        // Exact analytical radii for levels exp(-0.5 * (r/sigma)^2):
        // r = sigma * sqrt(-2 * ln(level))
        let levels = [0.2_f64, 0.5_f64, 0.8_f64];
        let contours = extract_iso_contours(&grid, w, h, &levels, 0.0);
        assert_eq!(contours.len(), 3);

        for (ci, iso) in contours.iter().enumerate() {
            let expected_r = sigma * (-2.0 * levels[ci].ln()).sqrt();
            assert_eq!(
                iso.polylines.len(),
                1,
                "Gaussian level {} should stitch into a single closed loop, got {}",
                levels[ci],
                iso.polylines.len()
            );
            assert!(iso.closed[0], "Gaussian contour at {} must be closed", levels[ci]);
            let poly = &iso.polylines[0];
            assert!(poly.len() >= 16);
            let mut max_err = 0.0_f64;
            for &[x, y] in poly {
                assert!(x.is_finite() && y.is_finite(), "Non-finite contour coord");
                let r = ((x - cx).powi(2) + (y - cy).powi(2)).sqrt();
                max_err = max_err.max((r - expected_r).abs());
            }
            assert!(
                max_err < 0.15,
                "Sub-pixel radius accuracy violated at level {}: max_err={max_err:.4} px (expected r={expected_r:.3})",
                levels[ci]
            );
        }
    }

    #[test]
    fn test_extract_iso_contours_saddle_disambiguation() {
        // Case 5 with positive saddle center (v00=2, v11=2, v10=-1, v01=-1, level=0)
        // High corners c0,c2 are connected => segments separate low corners c1 (0-1) and c3 (2-3).
        let grid_connected = vec![2.0_f32, -1.0, -1.0, 2.0];
        let res_conn = extract_iso_contours(&grid_connected, 2, 2, &[0.0], 0.0);
        assert_eq!(res_conn.len(), 1);
        assert_eq!(res_conn[0].segment_count, 2);
        assert_eq!(res_conn[0].polylines.len(), 2);

        // Case 5 with negative saddle center (v00=1, v11=1, v10=-2, v01=-2, level=0)
        // High corners c0,c2 are disconnected => segments separate high corners c0 (3-0) and c2 (1-2).
        let grid_split = vec![1.0_f32, -2.0, -2.0, 1.0];
        let res_split = extract_iso_contours(&grid_split, 2, 2, &[0.0], 0.0);
        assert_eq!(res_split.len(), 1);
        assert_eq!(res_split[0].segment_count, 2);
        assert_eq!(res_split[0].polylines.len(), 2);

        // Verify the two saddle topologies produce distinct endpoint pairings
        assert_ne!(res_conn[0].polylines, res_split[0].polylines);
    }

    #[test]
    fn test_extract_iso_contours_nan_masking_and_smoothing() {
        let w = 32usize;
        let h = 32usize;
        let mut grid = vec![0.0_f32; w * h];
        for iy in 0..h {
            for ix in 0..w {
                let dx = ix as f64 - 16.0;
                let dy = iy as f64 - 16.0;
                grid[iy * w + ix] = (-(dx * dx + dy * dy) / 50.0).exp() as f32;
            }
        }
        // Inject a NaN mask wedge across the right half of the contour ring
        for iy in 12..20 {
            for ix in 18..28 {
                grid[iy * w + ix] = f32::NAN;
            }
        }

        let contours = extract_iso_contours(&grid, w, h, &[0.3, 0.6], 1.0);
        assert_eq!(contours.len(), 2);
        for iso in &contours {
            assert!(iso.segment_count > 0);
            for poly in &iso.polylines {
                for &[x, y] in poly {
                    assert!(x.is_finite() && y.is_finite(), "NaN leaked into contour");
                    assert!(x >= 0.0 && x <= w as f64 && y >= 0.0 && y <= h as f64);
                }
            }
        }
        // Outer contour intersects NaN wedge so it must open cleanly
        assert!(contours[0].closed.iter().any(|&c| !c));
    }

    #[test]
    fn test_compute_auto_contour_levels_modes() {
        let w = 48usize;
        let h = 48usize;
        let mut grid = vec![0.0_f32; w * h];
        for iy in 0..h {
            for ix in 0..w {
                let dx = ix as f64 - 24.0;
                let dy = iy as f64 - 24.0;
                // Background ripple + bright core so MAD > 0 and 3σ/5σ/10σ lie in range
                let bg = 0.05 * ((ix as f64 * 0.7).sin() + (iy as f64 * 0.5).cos());
                let core = 5.0 * (-(dx * dx + dy * dy) / 36.0).exp();
                grid[iy * w + ix] = (1.0 + bg + core) as f32;
            }
        }

        let sig = compute_auto_contour_levels(&grid, "sigma", 3);
        assert_eq!(sig.len(), 3);
        assert!(sig[0] < sig[1] && sig[1] < sig[2]);

        let lin = compute_auto_contour_levels(&grid, "linear", 4);
        assert_eq!(lin.len(), 4);
        assert!(lin.windows(2).all(|w| w[0] < w[1]));

        let log = compute_auto_contour_levels(&grid, "log", 4);
        assert_eq!(log.len(), 4);
        assert!(log.windows(2).all(|w| w[0] < w[1] && w[0] > 0.0));
    }

    #[test]
    fn test_decimate_minmax_envelope_preserves_narrow_spikes() {
        let n = 10_000usize;
        let x: Vec<f64> = (0..n).map(|i| -500.0 + (i as f64) * 0.1).collect();
        let mut y = vec![1.0_f64; n];
        // Inject a 1-channel narrow absorption trough and a 1-channel emission spike
        let trough_idx = 2_347;
        let spike_idx = 7_891;
        y[trough_idx] = 0.04;
        y[spike_idx] = 4.75;

        let dec = decimate_minmax_envelope(&x, &y, 200);
        assert!(dec.decimated);
        assert_eq!(dec.original_len, n);
        assert!(dec.x.len() <= 400 && dec.x.len() == dec.y.len());

        // Exact extrema must be preserved without any aliasing
        let min_y = dec.y.iter().copied().fold(f64::INFINITY, f64::min);
        let max_y = dec.y.iter().copied().fold(f64::NEG_INFINITY, f64::max);
        assert!((min_y - 0.04).abs() < 1e-12, "Narrow absorption trough aliased: min_y={min_y}");
        assert!((max_y - 4.75).abs() < 1e-12, "Narrow emission spike aliased: max_y={max_y}");
        // Output x must stay monotonically non-decreasing
        assert!(dec.x.windows(2).all(|w| w[0] <= w[1]));

        // Small input passes through undecimated
        let small = decimate_minmax_envelope(&x[..50], &y[..50], 200);
        assert!(!small.decimated);
        assert_eq!(small.x.len(), 50);
    }

    #[test]
    fn test_wave98a_regions_golden_parity() {
        let (w, h) = (40, 36);
        let data_f64: Vec<f64> = (0..(w * h))
            .map(|i| {
                let x = (i % w) as f64;
                let y = (i / w) as f64;
                2.5 + 0.4 * (x * 0.21).sin() + 0.3 * (y * 0.17).cos() + 0.01 * x * y
            })
            .collect();
        let data_f32: Vec<f32> = data_f64.iter().map(|&v| v as f32).collect();

        let test_regions = [
            Region2D::Circle { cx: 20.0, cy: 18.0, r: 9.5 },
            Region2D::Annulus { cx: 20.0, cy: 18.0, r_inner: 4.0, r_outer: 11.0 },
            Region2D::Box { cx: 19.5, cy: 17.5, width: 14.0, height: 8.0, angle_deg: 33.0 },
            Region2D::Polygon {
                vertices: vec![[10.0, 8.0], [28.0, 10.0], [31.0, 26.0], [18.0, 20.0], [9.0, 25.0]],
            },
            Region2D::Slit { x0: 6.0, y0: 7.0, x1: 33.0, y1: 29.0, width_px: 4.5 },
        ];

        for reg in &test_regions {
            let prep = PreparedRegion::from_region(reg);
            for iy in 0..h {
                for ix in 0..w {
                    let px = ix as f64 + 0.5;
                    let py = iy as f64 + 0.5;
                    assert_eq!(
                        prep.contains_point(px, py),
                        reg.contains_point(px, py),
                        "PreparedRegion mismatch at ({px}, {py}) for {reg:?}"
                    );
                }
            }
            let st64 = compute_region_stats(&data_f64, w, h, reg);
            let st32 = compute_region_stats_f32(&data_f32, w, h, reg);
            assert_eq!(st64.pixel_count, st32.pixel_count);
            assert!((st64.mean - st32.mean).abs() < 1e-5);
            assert!((st64.median - st32.median).abs() < 1e-5);
            assert!((st64.mad_rms - st32.mad_rms).abs() < 1e-5);
        }

        // Verify DS9 polygon formatting parity without intermediate Vec<String>
        let ds9 = format_ds9_regions(&test_regions, "image");
        let parsed = parse_ds9_regions(&ds9).expect("parse ds9");
        assert_eq!(parsed.regions.len(), test_regions.len());
    }

    #[test]
    fn test_pv_slice_off_cube_and_partial_overlap() {
        let nx = 16usize;
        let ny = 16usize;
        let nz = 11usize;
        let v_axis: Vec<f64> = (0..nz).map(|k| -100.0 + (k as f64) * 20.0).collect();
        let mut cube = vec![0.0_f32; nx * ny * nz];
        for y in 0..ny {
            for x in 0..nx {
                // Peak at v = +40 km/s (k = 7) inside cube
                cube[x + nx * (y + ny * 7)] = 10.0;
            }
        }

        // Completely outside cube: succeeds with zero flux and all-None centroids
        let off_slit = PvSlit {
            x0: 40.0,
            y0: 40.0,
            x1: 56.0,
            y1: 40.0,
            width_px: 3.0,
        };
        let off_pv = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &off_slit, 0.5, 0.05).unwrap();
        assert!(off_pv.values.iter().all(|&v| v == 0.0));
        assert!(off_pv.v_centroid_kms.iter().all(|c| c.is_none()));

        // Partially outside cube: x from -4 to +12 at y = 8
        let part_slit = PvSlit {
            x0: -4.0,
            y0: 8.0,
            x1: 12.0,
            y1: 8.0,
            width_px: 2.0,
        };
        let part_pv = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &part_slit, 0.5, 0.05).unwrap();
        assert!(part_pv.v_centroid_kms[0].is_none(), "outside end must have None centroid");
        let last_c = part_pv.v_centroid_kms[part_pv.n_pos - 1].expect("inside end must recover centroid");
        assert!((last_c - 40.0).abs() < 1e-6);
    }

    #[test]
    fn test_pv_slice_invalid_geometry_width_and_v_axis() {
        let nx = 16usize;
        let ny = 16usize;
        let nz = 5usize;
        let v_axis = vec![-100.0, -50.0, 0.0, 50.0, 100.0];
        let cube = vec![1.0_f32; nx * ny * nz];

        // Zero-length / sub-epsilon slit rejected
        let zero_slit = PvSlit {
            x0: 8.0,
            y0: 8.0,
            x1: 8.0,
            y1: 8.0001,
            width_px: 3.0,
        };
        assert!(extract_pv_slice(&cube, nx, ny, nz, &v_axis, &zero_slit, 0.5, 0.05).is_err());

        // Non-positive or non-finite width_px rejected
        for bad_w in [0.0, -2.5, f64::NAN, f64::INFINITY] {
            let s = PvSlit {
                x0: 2.0,
                y0: 8.0,
                x1: 14.0,
                y1: 8.0,
                width_px: bad_w,
            };
            assert!(
                extract_pv_slice(&cube, nx, ny, nz, &v_axis, &s, 0.5, 0.05).is_err(),
                "expected error for width_px={bad_w}"
            );
            let reg = Region2D::Slit {
                x0: 2.0,
                y0: 8.0,
                x1: 14.0,
                y1: 8.0,
                width_px: bad_w,
            };
            assert!(!reg.contains_point(8.0, 8.0));
        }

        // Sub-pixel rescaled width_px = 0.75 must NOT be inflated to 1.0
        let sub_slit = PvSlit {
            x0: 2.0,
            y0: 8.0,
            x1: 14.0,
            y1: 8.0,
            width_px: 0.75,
        };
        let sub_pv = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &sub_slit, 0.5, 0.05).unwrap();
        assert!((sub_pv.width_px - 0.75).abs() < 1e-12);

        // Wide slit > nx (and > 32 px) succeeds without artificial 32.0 cap
        let wide_slit = PvSlit {
            x0: 2.0,
            y0: 8.0,
            x1: 14.0,
            y1: 8.0,
            width_px: 40.0,
        };
        let wide_pv = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &wide_slit, 0.5, 0.05).unwrap();
        assert!((wide_pv.width_px - 40.0).abs() < 1e-12);

        // Non-finite v_axis rejected so NaN never leaks into v_centroid_kms
        let bad_v = vec![-100.0, -50.0, f64::NAN, 50.0, 100.0];
        let good_slit = PvSlit {
            x0: 2.0,
            y0: 8.0,
            x1: 14.0,
            y1: 8.0,
            width_px: 3.0,
        };
        assert!(extract_pv_slice(&cube, nx, ny, nz, &bad_v, &good_slit, 0.5, 0.05).is_err());
    }

    #[test]
    fn test_pv_slice_descending_and_nonuniform_v_axis() {
        let nx = 24usize;
        let ny = 24usize;
        let nz = 15usize;
        // Descending non-uniform logarithmic velocity grid (simulating FREQ / WAVE-LOG)
        let v_axis: Vec<f64> = (0..nz)
            .rev()
            .map(|k| {
                -200.0
                    + 400.0
                        * ((1.0_f64 + (k as f64) * 0.25).ln() / (1.0_f64 + 14.0 * 0.25).ln())
            })
            .collect();
        let mut cube = vec![0.0_f32; nx * ny * nz];
        for y in 0..ny {
            for x in 0..nx {
                let v_target = 15.0 * ((x as f64 + 0.5) - 12.0);
                for (k, &v) in v_axis.iter().enumerate() {
                    cube[x + nx * (y + ny * k)] =
                        (10.0 * (-0.5 * ((v - v_target) / 25.0).powi(2)).exp()) as f32;
                }
            }
        }
        let slit = PvSlit {
            x0: 4.0,
            y0: 12.0,
            x1: 20.0,
            y1: 12.0,
            width_px: 3.0,
        };
        let pv = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &slit, 0.5, 0.05).unwrap();
        assert_eq!(pv.velocity_kms, v_axis);
        for (ip, &off) in pv.offset_px.iter().enumerate() {
            if off.abs() <= 6.0 {
                let vc = pv.v_centroid_kms[ip].expect("centroid finite");
                let expected = 15.0 * off;
                assert!(
                    (vc - expected).abs() < 12.0,
                    "descending/non-uniform PV centroid mismatch at off={off}: got {vc} vs {expected}"
                );
            }
        }
    }

    #[test]
    fn test_pv_slice_z_zero_vs_high_z_scaling_and_pa() {
        let nx = 16usize;
        let ny = 16usize;
        let nz = 5usize;
        let v_axis = vec![-100.0, -50.0, 0.0, 50.0, 100.0];
        let cube = vec![1.0_f32; nx * ny * nz];
        let slit = PvSlit {
            x0: 2.0,
            y0: 8.0,
            x1: 14.0,
            y1: 8.0,
            width_px: 2.0,
        };

        // z=0 with distance 20 Mpc vs 40 Mpc: offset_arcsec halves at 40 Mpc for same kpc
        let pv_20 = extract_pv_slice_with_distance(&cube, nx, ny, nz, &v_axis, &slit, 0.5, 0.0, 20.0).unwrap();
        let pv_40 = extract_pv_slice_with_distance(&cube, nx, ny, nz, &v_axis, &slit, 0.5, 0.0, 40.0).unwrap();
        let a20 = pv_20.offset_arcsec.last().unwrap().abs();
        let a40 = pv_40.offset_arcsec.last().unwrap().abs();
        assert!((a20 - 2.0 * a40).abs() < 1e-6);

        // z=0.5 vs z=2.0 Planck18 scaling
        let pv_z05 = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &slit, 1.0, 0.5).unwrap();
        let pv_z20 = extract_pv_slice(&cube, nx, ny, nz, &v_axis, &slit, 1.0, 2.0).unwrap();
        assert!(pv_z05.offset_arcsec.last().unwrap().abs() > pv_z20.offset_arcsec.last().unwrap().abs());

        // PA conventions: 0=+Y, 90=+X, 180=-Y, 270=-X
        assert!((slit_position_angle_deg(0.0, 0.0, 0.0, 10.0) - 0.0).abs() < 1e-9);
        assert!((slit_position_angle_deg(0.0, 0.0, 10.0, 0.0) - 90.0).abs() < 1e-9);
        assert!((slit_position_angle_deg(0.0, 0.0, 0.0, -10.0) - 180.0).abs() < 1e-9);
        assert!((slit_position_angle_deg(0.0, 0.0, -10.0, 0.0) - 270.0).abs() < 1e-9);
    }

    #[test]
    fn test_ds9_sexagesimal_fk5_icrs_and_exclude_color_text_roundtrip() {
        let reg_text = "\
# Region file format: DS9 version 4.1
fk5
-line(12:21:54.900,+04:28:25.10,12:21:55.100,+04:28:27.30) # line=0 0 width=4.50 color=cyan text={MajorAxis}
-circle(12h21m54.9s,+04d28m25.1s,18\") # color=red text={Mask}
";
        let parsed = parse_ds9_regions(reg_text).expect("sexagesimal fk5 DS9 parse must succeed");
        assert_eq!(parsed.coord_frame, "fk5");
        assert_eq!(parsed.regions.len(), 2);
        assert_eq!(parsed.metadata.len(), 2);
        assert!(parsed.metadata[0].exclude);
        assert_eq!(parsed.metadata[0].color.as_deref(), Some("cyan"));
        assert_eq!(parsed.metadata[0].text.as_deref(), Some("MajorAxis"));
        assert!(parsed.metadata[1].exclude);
        assert_eq!(parsed.metadata[1].color.as_deref(), Some("red"));
        assert_eq!(parsed.metadata[1].text.as_deref(), Some("Mask"));

        match &parsed.regions[0] {
            Region2D::Slit { x0, y0, width_px, .. } => {
                let expected_ra = (12.0 + 21.0 / 60.0 + 54.9 / 3600.0) * 15.0;
                let expected_dec = 4.0 + 28.0 / 60.0 + 25.1 / 3600.0;
                assert!((x0 - expected_ra).abs() < 1e-6);
                assert!((y0 - expected_dec).abs() < 1e-6);
                assert!((width_px - 4.5).abs() < 1e-6);
            }
            other => panic!("expected Slit, got {other:?}"),
        }
        match &parsed.regions[1] {
            Region2D::Circle { r, .. } => {
                assert!((r - (18.0 / 3600.0)).abs() < 1e-8);
            }
            other => panic!("expected Circle, got {other:?}"),
        }

        let formatted = format_ds9_regions_with_meta(&parsed.regions, &parsed.metadata, "fk5");
        assert!(formatted.contains("-line("));
        assert!(formatted.contains("color=cyan"));
        assert!(formatted.contains("text={MajorAxis}"));
        assert!(formatted.contains("-circle("));
        let reparsed = parse_ds9_regions(&formatted).expect("re-parse must succeed");
        assert_eq!(reparsed.metadata, parsed.metadata);
    }

    #[test]
    fn test_regions_nan_inf_huge_bounds_and_overflow_safe() {
        let data = vec![1.0_f64; 16 * 16];
        let bad_regions = [
            Region2D::Annulus {
                cx: 8.0,
                cy: 8.0,
                r_inner: f64::NAN,
                r_outer: 5.0,
            },
            Region2D::Annulus {
                cx: 8.0,
                cy: 8.0,
                r_inner: 2.0,
                r_outer: f64::INFINITY,
            },
            Region2D::Circle {
                cx: f64::NEG_INFINITY,
                cy: 8.0,
                r: 5.0,
            },
            Region2D::Box {
                cx: 8.0,
                cy: 8.0,
                width: f64::INFINITY,
                height: 4.0,
                angle_deg: 0.0,
            },
            Region2D::Box {
                cx: 8.0,
                cy: 8.0,
                width: 4.0,
                height: 4.0,
                angle_deg: f64::NAN,
            },
            Region2D::Polygon {
                vertices: vec![[0.0, 0.0], [f64::NAN, 10.0], [10.0, 10.0]],
            },
            Region2D::Slit {
                x0: 0.0,
                y0: 0.0,
                x1: f64::INFINITY,
                y1: 5.0,
                width_px: 2.0,
            },
        ];

        for reg in &bad_regions {
            assert!(!reg.contains_point(8.0, 8.0), "invalid region matched: {reg:?}");
            assert!(!PreparedRegion::from_region(reg).contains_point(8.0, 8.0));
            let st = compute_region_stats(&data, 16, 16, reg);
            assert_eq!(st.pixel_count, 0, "expected 0 pixels for {reg:?}");
            assert_eq!(st.finite_count, 0);
        }

        // Huge finite bounds must not overflow isize or r*r
        let huge_circle = Region2D::Circle {
            cx: 8.0,
            cy: 8.0,
            r: 1e200,
        };
        assert!(huge_circle.contains_point(8.0, 8.0));
        assert!(!huge_circle.contains_point(1e201, 8.0));
        assert_eq!(compute_region_stats(&data, 16, 16, &huge_circle).pixel_count, 256);

        let far_circle = Region2D::Circle {
            cx: -1e300,
            cy: 1e300,
            r: 5.0,
        };
        assert_eq!(compute_region_stats(&data, 16, 16, &far_circle).pixel_count, 0);

        // Extreme finite pixel values [-1e308, 1e308] keep histogram finite
        let extreme = vec![-1e308, 0.0, 1e308, 1e308];
        let ext_st = compute_region_stats(
            &extreme,
            2,
            2,
            &Region2D::Box {
                cx: 1.0,
                cy: 1.0,
                width: 4.0,
                height: 4.0,
                angle_deg: 0.0,
            },
        );
        assert_eq!(ext_st.finite_count, 4);
        assert_eq!(ext_st.histogram_64.iter().sum::<u32>(), 4);
        assert!(ext_st.snr.is_finite());

        // Dimension overflow and short buffer return empty stats honestly
        let box_ok = Region2D::Box {
            cx: 1.0,
            cy: 1.0,
            width: 2.0,
            height: 2.0,
            angle_deg: 0.0,
        };
        assert_eq!(compute_region_stats(&data, usize::MAX, 2, &box_ok).pixel_count, 0);
        assert_eq!(compute_region_stats(&data[..4], 8, 8, &box_ok).pixel_count, 0);
        assert!(smooth_grid_gaussian(&[1.0_f32; 4], usize::MAX, 2, 1.0).is_empty());
        assert!(extract_iso_contours(&[1.0_f32; 4], usize::MAX, 2, &[0.5], 0.0).is_empty());
    }

    #[test]
    fn test_pv_slice_extreme_and_cosmology_edge_cases() {
        let cube = vec![1.0_f32; 8 * 8 * 4];
        let v_axis = vec![-100.0, -50.0, 50.0, 100.0];
        let huge_slit = PvSlit {
            x0: 0.0,
            y0: 0.0,
            x1: 1e150,
            y1: 0.0,
            width_px: 2.0,
        };
        let pv = extract_pv_slice_with_distance(&cube, 8, 8, 4, &v_axis, &huge_slit, 0.5, 0.0, 1e-308)
            .expect("finite huge slit should not panic");
        assert_eq!(pv.n_pos, 256);
        assert!(pv.offset_arcsec.iter().all(|v| v.is_finite()));
        assert!(BilinearStencil::build(8, 8, f64::NAN, 1.0).is_none());
        assert!(BilinearStencil::build(0, 8, 1.0, 1.0).is_none());
        assert_eq!(planck18_angular_diameter_distance_mpc(1e200), 0.0);

        // Overflowing cube dims and huge cube values stay safe
        let huge_vals = vec![1e38_f32; 4 * 4 * 2];
        let ok_slit = PvSlit {
            x0: 0.0,
            y0: 2.0,
            x1: 3.0,
            y1: 2.0,
            width_px: 1.0,
        };
        let pv_big = extract_pv_slice(&huge_vals, 4, 4, 2, &[-10.0, 10.0], &ok_slit, 1.0, 0.1).unwrap();
        assert!(pv_big.values.iter().all(|v| v.is_finite()));
        assert!(pv_big
            .v_centroid_kms
            .iter()
            .flatten()
            .all(|v| v.is_finite()));
        assert!(extract_pv_slice(&cube, usize::MAX, 2, 2, &[-1.0, 1.0], &ok_slit, 1.0, 0.1).is_err());
    }

    #[test]
    fn test_ds9_and_decimation_edge_cases() {
        // Oversized DS9 input
        let oversized = "#".repeat(MAX_DS9_INPUT_BYTES + 1);
        assert!(parse_ds9_regions(&oversized).is_err());

        // Too many regions
        let many = "circle(1,1,1)\n".repeat(MAX_DS9_REGIONS + 1);
        assert!(parse_ds9_regions(&many).is_err());

        // Oversized polygon
        let mut poly = String::from("polygon(");
        for i in 0..=MAX_DS9_POLYGON_VERTICES {
            if i > 0 {
                poly.push(',');
            }
            let _ = write!(poly, "{i},{i}");
        }
        poly.push(')');
        assert!(parse_ds9_regions(&poly).is_err());

        // Malformed double sign, double trailing colon, double exclusion prefix, non-positive width
        assert!(parse_ds9_regions("fk5\ncircle(12:00:00,--00:30:00,10\")").is_err());
        assert!(parse_ds9_regions("fk5\ncircle(12:00::,+04:00:00,10\")").is_err());
        assert!(parse_ds9_regions("line(1,2,3,4,0)").is_err());
        assert!(parse_ds9_regions("line(1,2,3,4,-2.5)").is_err());
        assert!(parse_ds9_regions("circle(1,2,3)extra").is_err());
        let double_neg = parse_ds9_regions("--circle(10,10,5)").unwrap();
        assert!(double_neg.regions.is_empty());

        // format_ds9_regions_with_meta sanitizes color injection and skips non-finite regions
        let regs = vec![
            Region2D::Circle { cx: f64::NAN, cy: 1.0, r: 2.0 },
            Region2D::Circle { cx: 5.0, cy: 5.0, r: 2.0 },
        ];
        let meta = vec![
            Ds9RegionMeta::default(),
            Ds9RegionMeta {
                exclude: false,
                color: Some("red\x1b\ncircle(1,1,9)#inj".to_string()),
                text: Some("hi\0\x1bthere{x}".to_string()),
            },
        ];
        let text = format_ds9_regions_with_meta(&regs, &meta, "image");
        assert!(!text.contains("NaN"));
        assert!(!text.contains("circle(1,1,9)"));
        assert!(text.contains("color=red"));
        assert!(!text.contains('\x1b'));
        assert!(!text.contains('\0'));

        // Decimation edge cases
        let empty = decimate_minmax_envelope(&[], &[], 10);
        assert!(empty.x.is_empty() && !empty.decimated);
        let all_nan = decimate_minmax_envelope(&[1.0, 2.0, 3.0, 4.0], &[f64::NAN; 4], 1);
        assert!(all_nan.x.is_empty() && all_nan.decimated);
        let zero_buckets = decimate_minmax_envelope(&[1.0, 2.0], &[3.0, 4.0], 0);
        assert_eq!(zero_buckets.x, vec![1.0, 2.0]);
    }
}
