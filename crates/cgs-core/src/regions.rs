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
/// Planck 2018 Hubble constant $H_0$ [km s^-1 Mpc^-1] (TT,TE,EE+lowE+lensing+BAO).
pub const PLANCK18_H0: f64 = 67.66;
/// Planck 2018 matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = 0.3111;
/// Planck 2018 dark energy density parameter $\Omega_\Lambda$ (flat $\Lambda$CDM).
pub const PLANCK18_OMEGA_LAMBDA: f64 = 0.6889;
/// Gaussian-consistent MAD-to-RMS scale factor (`1 / Phi^{-1}(0.75)`).
pub const MAD_TO_RMS: f64 = 1.4826;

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
    /// Exact point-in-region test for continuous 0-based image coordinate `(x, y)`.
    pub fn contains_point(&self, x: f64, y: f64) -> bool {
        match self {
            Region2D::Circle { cx, cy, r } => {
                if !r.is_finite() || *r <= 0.0 {
                    return false;
                }
                let dx = x - cx;
                let dy = y - cy;
                dx * dx + dy * dy <= r * r + 1e-12
            }
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                let rin = r_inner.min(*r_outer).max(0.0);
                let rout = r_inner.max(*r_outer);
                if !rout.is_finite() || rout <= 0.0 {
                    return false;
                }
                let dx = x - cx;
                let dy = y - cy;
                let d2 = dx * dx + dy * dy;
                d2 >= rin * rin - 1e-12 && d2 <= rout * rout + 1e-12
            }
            Region2D::Box {
                cx,
                cy,
                width,
                height,
                angle_deg,
            } => {
                let hw = 0.5 * width.abs();
                let hh = 0.5 * height.abs();
                if hw <= 0.0 || hh <= 0.0 {
                    return false;
                }
                let rad = angle_deg.to_radians();
                let cos_a = rad.cos();
                let sin_a = rad.sin();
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
                let dx = x1 - x0;
                let dy = y1 - y0;
                let len = (dx * dx + dy * dy).sqrt();
                if !len.is_finite() || len <= 1e-9 {
                    return false;
                }
                let hw = 0.5 * width_px.abs().max(1.0);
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
    fn pixel_bounds(&self, width: usize, height: usize) -> (usize, usize, usize, usize) {
        if width == 0 || height == 0 {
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
                let rad = angle_deg.to_radians();
                let c = rad.cos().abs();
                let s = rad.sin().abs();
                let rx = 0.5 * (bw.abs() * c + bh.abs() * s);
                let ry = 0.5 * (bw.abs() * s + bh.abs() * c);
                (cx - rx, cx + rx, cy - ry, cy + ry)
            }
            Region2D::Polygon { vertices } => {
                if vertices.is_empty() {
                    return (0, 0, 0, 0);
                }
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
                let pad = 0.5 * width_px.abs().max(1.0) + 1.0;
                (x0.min(*x1) - pad, x0.max(*x1) + pad, y0.min(*y1) - pad, y0.max(*y1) + pad)
            }
        };

        let ix0 = (x0.floor() as isize - 1).clamp(0, width as isize) as usize;
        let ix1 = (x1.ceil() as isize + 1).clamp(0, width as isize) as usize;
        let iy0 = (y0.floor() as isize - 1).clamp(0, height as isize) as usize;
        let iy1 = (y1.ceil() as isize + 1).clamp(0, height as isize) as usize;
        (ix0, ix1, iy0, iy1)
    }
}

/// Ray-casting + segment-boundary point-in-polygon test (handles arbitrary concave polygons).
fn point_in_polygon(x: f64, y: f64, vertices: &[[f64; 2]]) -> bool {
    let n = vertices.len();
    if n < 3 {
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
        if seg_len2 > 1e-18 {
            let t = (((x - xi) * dx + (y - yi) * dy) / seg_len2).clamp(0.0, 1.0);
            let px = xi + t * dx;
            let py = yi + t * dy;
            if (x - px) * (x - px) + (y - py) * (y - py) <= 1e-18 {
                return true;
            }
        }
        // Standard ray crossing test
        let intersects = ((yi > y) != (yj > y))
            && (x < (xj - xi) * (y - yi) / (yj - yi) + xi);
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

fn sorted_median(sorted: &[f64]) -> f64 {
    let n = sorted.len();
    if n == 0 {
        return 0.0;
    }
    let mid = n / 2;
    if n % 2 == 1 {
        sorted[mid]
    } else {
        0.5 * (sorted[mid - 1] + sorted[mid])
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
    if width == 0 || height == 0 || data.len() < width.saturating_mul(height) {
        return RegionStats {
            pixel_count: 0,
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
        };
    }

    let (ix0, ix1, iy0, iy1) = region.pixel_bounds(width, height);
    let [rcx, rcy] = region.center();

    let mut pixel_count = 0usize;
    let mut vals: Vec<f64> = Vec::new();
    let mut radial_samples: Vec<(f64, f64)> = Vec::new();
    let mut sum = 0.0_f64;
    let mut min_val = f64::INFINITY;
    let mut max_val = f64::NEG_INFINITY;
    let mut min_xy = [0usize, 0usize];
    let mut peak_xy = [0usize, 0usize];
    let mut max_r = 0.0_f64;

    for iy in iy0..iy1 {
        let py = (iy as f64) + 0.5;
        let row_off = iy * width;
        for ix in ix0..ix1 {
            let px = (ix as f64) + 0.5;
            if !region.contains_point(px, py) {
                continue;
            }
            pixel_count += 1;
            let v = data[row_off + ix];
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
            let r = ((px - rcx).powi(2) + (py - rcy).powi(2)).sqrt();
            if r > max_r {
                max_r = r;
            }
            radial_samples.push((r, v));
        }
    }

    let finite_count = vals.len();
    if finite_count == 0 {
        return RegionStats {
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
        };
    }

    let mean = sum / (finite_count as f64);
    let mut var_sum = 0.0_f64;
    for &v in &vals {
        let d = v - mean;
        var_sum += d * d;
    }
    let std_dev = (var_sum / (finite_count as f64)).sqrt();

    let mut sorted = vals.clone();
    sorted.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let median = sorted_median(&sorted);

    let mut abs_devs: Vec<f64> = sorted.iter().map(|&v| (v - median).abs()).collect();
    abs_devs.sort_unstable_by(|a, b| a.partial_cmp(b).unwrap_or(Ordering::Equal));
    let mad = sorted_median(&abs_devs);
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

    // 64-bin intensity histogram over [min_val, max_val]
    let mut histogram_64 = vec![0u32; 64];
    let span = max_val - min_val;
    let hist_edges = if span.abs() > 1e-30 {
        (min_val, max_val)
    } else {
        (min_val, min_val + 1.0)
    };
    if span.abs() <= 1e-30 {
        histogram_64[0] = finite_count as u32;
    } else {
        let inv_span = 64.0 / span;
        for &v in &vals {
            let b = (((v - min_val) * inv_span).floor() as isize).clamp(0, 63) as usize;
            histogram_64[b] += 1;
        }
    }

    // Azimuthal radial profile (up to 16 bins from region center)
    let mut radial_profile = Vec::new();
    if max_r > 1e-6 && !radial_samples.is_empty() {
        let n_bins = (max_r.ceil() as usize).clamp(4, 16);
        let dr = max_r / (n_bins as f64);
        let mut bins: Vec<Vec<f64>> = vec![Vec::new(); n_bins];
        for (r, v) in radial_samples {
            let b = ((r / dr).floor() as usize).min(n_bins - 1);
            bins[b].push(v);
        }
        for (b, mut bvals) in bins.into_iter().enumerate() {
            if bvals.is_empty() {
                continue;
            }
            let cnt = bvals.len();
            let bmean = bvals.iter().sum::<f64>() / (cnt as f64);
            let bvar = bvals
                .iter()
                .map(|&v| {
                    let d = v - bmean;
                    d * d
                })
                .sum::<f64>()
                / (cnt as f64);
            bvals.sort_unstable_by(|a, b_v| a.partial_cmp(b_v).unwrap_or(Ordering::Equal));
            let bmed = sorted_median(&bvals);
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

/// Convenience wrapper for `&[f32]` 2D images.
pub fn compute_region_stats_f32(
    data: &[f32],
    width: usize,
    height: usize,
    region: &Region2D,
) -> RegionStats {
    let f64_buf: Vec<f64> = data.iter().map(|&v| v as f64).collect();
    compute_region_stats(&f64_buf, width, height, region)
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

/// Bilinearly sample a single channel slice (`nx x ny`, x-fastest) at 0-based pixel coordinate
/// `(px, py)` where pixel `(ix, iy)` center is `(ix + 0.5, iy + 0.5)`.
#[inline]
fn bilinear_sample_slice(slice: &[f32], nx: usize, ny: usize, px: f64, py: f64) -> Option<f64> {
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

    let corners = [
        (slice[x0 + nx * y0] as f64, (1.0 - tx) * (1.0 - ty)),
        (slice[x1 + nx * y0] as f64, tx * (1.0 - ty)),
        (slice[x0 + nx * y1] as f64, (1.0 - tx) * ty),
        (slice[x1 + nx * y1] as f64, tx * ty),
    ];
    let mut w_sum = 0.0_f64;
    let mut v_sum = 0.0_f64;
    for (v, w) in corners {
        if v.is_finite() && w > 0.0 {
            v_sum += v * w;
            w_sum += w;
        }
    }
    if w_sum > 1e-12 {
        Some(v_sum / w_sum)
    } else {
        None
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
    if nx == 0 || ny == 0 || nz == 0 {
        return Err("Cube dimensions nx, ny, nz must all be > 0".to_string());
    }
    let expected = nx
        .checked_mul(ny)
        .and_then(|v| v.checked_mul(nz))
        .ok_or_else(|| "Cube dimensions overflow".to_string())?;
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
    let dx = slit.x1 - slit.x0;
    let dy = slit.y1 - slit.y0;
    let length_px = (dx * dx + dy * dy).sqrt();
    if !length_px.is_finite() || length_px < 1e-3 {
        return Err("PV slit length must be > 0 pixels".to_string());
    }

    let width_px = if slit.width_px.is_finite() {
        slit.width_px.clamp(1.0, 32.0)
    } else {
        3.0
    };
    let n_pos = ((length_px.round() as usize) + 1).clamp(8, 256);
    let tx = dx / length_px;
    let ty = dy / length_px;
    // Unit normal perpendicular to slit
    let norm_x = -ty;
    let norm_y = tx;

    // Transverse midpoint quadrature samples across width_px
    let n_perp = width_px.ceil().max(1.0) as usize;
    let perp_offsets: Vec<f64> = if n_perp == 1 {
        vec![0.0]
    } else {
        (0..n_perp)
            .map(|j| (((j as f64) + 0.5) / (n_perp as f64) - 0.5) * width_px)
            .collect()
    };

    // Precompute all longitudinal sample coordinates
    let mut offset_px = Vec::with_capacity(n_pos);
    let mut sample_coords: Vec<Vec<(f64, f64)>> = Vec::with_capacity(n_pos);
    for ip in 0..n_pos {
        let frac = (ip as f64) / ((n_pos - 1) as f64);
        let s = frac * length_px;
        offset_px.push(s - 0.5 * length_px);
        let base_x = slit.x0 + tx * s;
        let base_y = slit.y0 + ty * s;
        let pts: Vec<(f64, f64)> = perp_offsets
            .iter()
            .map(|&off| (base_x + norm_x * off, base_y + norm_y * off))
            .collect();
        sample_coords.push(pts);
    }

    let stride_z = nx * ny;
    let rows: Vec<Vec<f64>> = (0..nz)
        .into_par_iter()
        .map(|k| {
            let slice = &cube_data[k * stride_z..(k + 1) * stride_z];
            let mut row = Vec::with_capacity(n_pos);
            for pts in &sample_coords {
                let mut acc = 0.0_f64;
                let mut cnt = 0usize;
                for &(px, py) in pts {
                    if let Some(val) = bilinear_sample_slice(slice, nx, ny, px, py) {
                        acc += val;
                        cnt += 1;
                    }
                }
                row.push(if cnt > 0 { acc / (cnt as f64) } else { 0.0 });
            }
            row
        })
        .collect();

    let mut values = Vec::with_capacity(nz * n_pos);
    let mut vmin = f64::INFINITY;
    let mut vmax = f64::NEG_INFINITY;
    for row in rows {
        for v in row {
            if v.is_finite() {
                if v < vmin {
                    vmin = v;
                }
                if v > vmax {
                    vmax = v;
                }
                values.push(v);
            } else {
                values.push(0.0);
            }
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
        if sum_w > 0.0 {
            v_centroid_kms.push(Some(sum_wv / sum_w));
        } else {
            v_centroid_kms.push(None);
        }
    }

    let pix_kpc = if pixel_scale_kpc.is_finite() && pixel_scale_kpc > 0.0 {
        pixel_scale_kpc
    } else {
        1.0
    };
    let kpc_per_arcsec = wcs_kpc_per_arcsec_or_distance(redshift, 20.0);
    let offset_kpc: Vec<f64> = offset_px.iter().map(|&p| p * pix_kpc).collect();
    let offset_arcsec: Vec<f64> = offset_kpc.iter().map(|&k| k / kpc_per_arcsec).collect();
    let slit_pa_deg = dy.atan2(dx).to_degrees();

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
    dc_mpc / (1.0 + z)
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

/// Parsed DS9 `.reg` file representation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct Ds9RegionFile {
    pub coord_frame: String,
    pub regions: Vec<Region2D>,
}

/// Format a slice of [`Region2D`] into standards-compliant SAOImage DS9 v4.1 `.reg` text.
///
/// For the `image` coordinate frame, 0-based pixel coordinates (`x_cgs`) are shifted by `+0.5`
/// so pixel index `(0, 0)` (center `0.5, 0.5`) maps to FITS/DS9 1-based pixel center `(1.0, 1.0)`.
pub fn format_ds9_regions(regions: &[Region2D], coord_frame: &str) -> String {
    let frame = match coord_frame.trim().to_ascii_lowercase().as_str() {
        "physical" => "physical",
        "fk5" => "fk5",
        "icrs" => "icrs",
        "galactic" => "galactic",
        _ => "image",
    };
    let shift = if frame == "image" { 0.5 } else { 0.0 };
    let mut out = String::new();
    out.push_str("# Region file format: DS9 version 4.1\n");
    out.push_str(
        "global color=green dashlist=8 3 width=1 font=\"helvetica 10 normal roman\" select=1 highlite=1 dash=0 fixed=0 edit=1 move=1 delete=1 include=1 source=1\n",
    );
    let _ = writeln!(out, "{frame}");

    for region in regions {
        match region {
            Region2D::Circle { cx, cy, r } => {
                let _ = writeln!(out, "circle({:.6},{:.6},{:.6})", cx + shift, cy + shift, r);
            }
            Region2D::Annulus {
                cx,
                cy,
                r_inner,
                r_outer,
            } => {
                let _ = writeln!(
                    out,
                    "annulus({:.6},{:.6},{:.6},{:.6})",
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
                    "box({:.6},{:.6},{:.6},{:.6},{:.6})",
                    cx + shift,
                    cy + shift,
                    width,
                    height,
                    angle_deg
                );
            }
            Region2D::Polygon { vertices } => {
                if vertices.len() >= 3 {
                    let coords: Vec<String> = vertices
                        .iter()
                        .flat_map(|v| [format!("{:.6}", v[0] + shift), format!("{:.6}", v[1] + shift)])
                        .collect();
                    let _ = writeln!(out, "polygon({})", coords.join(","));
                }
            }
            Region2D::Slit {
                x0,
                y0,
                x1,
                y1,
                width_px,
            } => {
                let _ = writeln!(
                    out,
                    "line({:.6},{:.6},{:.6},{:.6}) # line=0 0 width={:.4}",
                    x0 + shift,
                    y0 + shift,
                    x1 + shift,
                    y1 + shift,
                    width_px
                );
            }
        }
    }
    out
}

fn parse_ds9_numbers(arg_str: &str) -> Result<Vec<f64>, String> {
    let mut nums = Vec::new();
    for tok in arg_str.split([',', ' ', '\t']) {
        let t = tok.trim();
        if t.is_empty() {
            continue;
        }
        // Strip optional DS9 angular/pixel suffixes ("i", "p", "\"", "'", "d")
        let clean = t.trim_end_matches(['i', 'p', '"', '\'', 'd']);
        let val = clean
            .parse::<f64>()
            .map_err(|_| format!("Invalid DS9 numeric coordinate '{t}'"))?;
        if !val.is_finite() {
            return Err(format!("Non-finite DS9 numeric coordinate '{t}'"));
        }
        nums.push(val);
    }
    Ok(nums)
}

fn extract_comment_width(comment: &str) -> Option<f64> {
    for tok in comment.split_whitespace() {
        if let Some(rest) = tok.strip_prefix("width=") {
            if let Ok(w) = rest.parse::<f64>() {
                if w.is_finite() && w > 0.0 {
                    return Some(w);
                }
            }
        }
    }
    None
}

/// Parse SAOImage DS9 `.reg` text into a [`Ds9RegionFile`] containing coordinate frame and
/// `Vec<Region2D>`. Supports `image`, `physical`, `fk5`, `icrs`, `galactic` headers and shapes
/// `circle`, `annulus`, `box`, `polygon`, and `line`.
pub fn parse_ds9_regions(text: &str) -> Result<Ds9RegionFile, String> {
    let mut coord_frame = "image".to_string();
    let mut regions = Vec::new();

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

        let shift = if coord_frame == "image" { 0.5 } else { 0.0 };

        for stmt in code_part.split(';') {
            let s = stmt.trim().trim_start_matches(['+', '-']);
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
            let Some(close_idx) = s.rfind(')') else {
                return Err(format!("Unclosed DS9 region expression: '{s}'"));
            };
            if close_idx <= open_idx {
                return Err(format!("Malformed DS9 region expression: '{s}'"));
            }
            let shape = s[..open_idx].trim().to_ascii_lowercase();
            let args = parse_ds9_numbers(&s[open_idx + 1..close_idx])?;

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
                }
                "polygon" => {
                    if args.len() < 6 || !args.len().is_multiple_of(2) {
                        return Err(format!(
                            "DS9 polygon requires an even number >= 6 of coordinates, got {}",
                            args.len()
                        ));
                    }
                    let vertices: Vec<[f64; 2]> = args
                        .as_chunks::<2>()
                        .0
                        .iter()
                        .map(|pair| [pair[0] - shift, pair[1] - shift])
                        .collect();
                    regions.push(Region2D::Polygon { vertices });
                }
                "line" | "vector" | "slit" => {
                    if args.len() < 4 {
                        return Err(format!("DS9 line requires 4 args, got {}", args.len()));
                    }
                    let width_px = args
                        .get(4)
                        .copied()
                        .or_else(|| extract_comment_width(comment_part))
                        .unwrap_or(3.0);
                    regions.push(Region2D::Slit {
                        x0: args[0] - shift,
                        y0: args[1] - shift,
                        x1: args[2] - shift,
                        y1: args[3] - shift,
                        width_px,
                    });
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
    })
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
}
