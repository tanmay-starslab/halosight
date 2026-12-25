//! Interactive 3D Region-of-Interest (ROI) Probe & `n×n` 16-Ion Sightline Bundle Engine.
//!
//! Computes:
//! - Log-binned 2D/3D gas distributions (`log n_H`, `log T`, `log Z/Z_sun`) with exact
//!   `sample_count`, `median`, `p16`, `p84`, IQR, and iterative `3σ` sigma-clipped statistics.
//! - Multi-sightline `n×n` absorption bundle ensembles across all 16 UV/EUV/X-ray ions
//!   (`HI` through `FeXVII`), yielding per-velocity-bin `median_flux`, `p16_flux`, `p84_flux`,
//!   `median_tau`, `covering_fraction`, and `median_log_n`.
//! - Optional snapshot-level `rayon`-parallel ROI cell extraction and `n×n` SALSA Voronoi
//!   ray-bundle synthesis helpers for `cgs-server`.

use crate::ionization::{FixedRedshiftCloudyLut, IonId, IonizationModel};
use crate::raycast::{RaySpec, SpatialIndex};
use crate::snapshot::GasSnapshot;
use crate::voigt::{synthesize_ion_spectrum, SynthesisConfig};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::time::Instant;

const MAX_HISTOGRAM_BINS: usize = 4096;

/// Axis-aligned sky ROI rectangle (`[x0_kpc, x1_kpc] × [y0_kpc, y1_kpc]`) combined with
/// a normalized line-of-sight depth slab `[depth_start_frac, depth_end_frac]` in `[0, 1]`.
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct RoiBox {
    pub x0_kpc: f64,
    pub y0_kpc: f64,
    pub x1_kpc: f64,
    pub y1_kpc: f64,
    pub depth_start_frac: f64,
    pub depth_end_frac: f64,
}

impl RoiBox {
    /// True when all coordinates and depth fractions are finite and the ROI has strictly positive
    /// sky area and depth span (after clamping depth fractions into `[0.0, 1.0]`).
    pub fn is_valid(&self) -> bool {
        if !(self.x0_kpc.is_finite()
            && self.y0_kpc.is_finite()
            && self.x1_kpc.is_finite()
            && self.y1_kpc.is_finite()
            && self.depth_start_frac.is_finite()
            && self.depth_end_frac.is_finite())
        {
            return false;
        }
        let ds = self.depth_start_frac.clamp(0.0, 1.0);
        let de = self.depth_end_frac.clamp(0.0, 1.0);
        let dx = self.x1_kpc - self.x0_kpc;
        let dy = self.y1_kpc - self.y0_kpc;
        dx.is_finite()
            && dy.is_finite()
            && dx.abs() > 0.0
            && dy.abs() > 0.0
            && (de - ds).abs() > 0.0
    }

    /// Return a canonicalized ROI box with `x0 <= x1`, `y0 <= y1`, and depth fractions
    /// clamped into `[0.0, 1.0]` with `depth_start_frac <= depth_end_frac`.
    /// Non-finite coordinates are sanitized to `0.0` (depth fractions to `0.0` / `1.0`).
    pub fn normalized(&self) -> Self {
        let sx0 = if self.x0_kpc.is_finite() { self.x0_kpc } else { 0.0 };
        let sx1 = if self.x1_kpc.is_finite() { self.x1_kpc } else { 0.0 };
        let sy0 = if self.y0_kpc.is_finite() { self.y0_kpc } else { 0.0 };
        let sy1 = if self.y1_kpc.is_finite() { self.y1_kpc } else { 0.0 };
        let (x0, x1) = if sx0 <= sx1 { (sx0, sx1) } else { (sx1, sx0) };
        let (y0, y1) = if sy0 <= sy1 { (sy0, sy1) } else { (sy1, sy0) };
        let ds = if self.depth_start_frac.is_finite() {
            self.depth_start_frac.clamp(0.0, 1.0)
        } else {
            0.0
        };
        let de = if self.depth_end_frac.is_finite() {
            self.depth_end_frac.clamp(0.0, 1.0)
        } else {
            1.0
        };
        let (depth_start_frac, depth_end_frac) = if ds <= de { (ds, de) } else { (de, ds) };
        Self {
            x0_kpc: x0,
            y0_kpc: y0,
            x1_kpc: x1,
            y1_kpc: y1,
            depth_start_frac,
            depth_end_frac,
        }
    }

    #[inline]
    pub fn width_kpc(&self) -> f64 {
        let w = (self.x1_kpc - self.x0_kpc).abs();
        if w.is_finite() {
            w
        } else {
            0.0
        }
    }

    /// Generate `n_grid × n_grid` cell-centered sky coordinates `(x_kpc, y_kpc)` spanning the ROI.
    pub fn grid_points(&self, n_grid: usize) -> Vec<[f64; 2]> {
        let n = n_grid.clamp(1, 32);
        let b = self.normalized();
        let span_x = b.x1_kpc - b.x0_kpc;
        let span_y = b.y1_kpc - b.y0_kpc;
        let n_f = n as f64;
        let inv_n = 1.0 / n_f;
        let dx = span_x / n_f;
        let dy = span_y / n_f;
        let mut pts = Vec::with_capacity(n * n);
        for iy in 0..n {
            let y = if span_y.is_finite() {
                b.y0_kpc + ((iy as f64) + 0.5) * dy
            } else {
                let ty = ((iy as f64) + 0.5) * inv_n;
                b.y0_kpc * (1.0 - ty) + b.y1_kpc * ty
            };
            for ix in 0..n {
                let x = if span_x.is_finite() {
                    b.x0_kpc + ((ix as f64) + 0.5) * dx
                } else {
                    let tx = ((ix as f64) + 0.5) * inv_n;
                    b.x0_kpc * (1.0 - tx) + b.x1_kpc * tx
                };
                pts.push([x, y]);
            }
        }
        pts
    }
}

/// Summary statistics and uniform histogram bins for a single log10-transformed gas field.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct HistogramDist {
    pub field: String,
    pub unit: String,
    pub bin_edges: Vec<f64>,
    pub bin_centers: Vec<f64>,
    pub counts: Vec<u64>,
    pub sample_count: usize,
    pub min: f64,
    pub max: f64,
    pub median: f64,
    pub p16: f64,
    pub p84: f64,
    pub iqr: f64,
    pub sigma_clipped_mean: f64,
    pub sigma_clipped_std: f64,
}

/// Combined 3D gas cell log-histogram distributions for `log n_H`, `log T`, and `log Z/Z_sun`.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RoiHistogramResult {
    pub sample_count: usize,
    pub n_bins: usize,
    pub log_nh: HistogramDist,
    pub log_t: HistogramDist,
    pub log_z: HistogramDist,
    /// Primary summary quantities mirrored from `log_nh` for direct access.
    pub median: f64,
    pub p16: f64,
    pub p84: f64,
    pub sigma_clipped_mean: f64,
}

/// Ensemble statistics across an `n×n` bundle of absorption spectra for any of the 16 ions.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct BundleSummary {
    pub ion_name: String,
    pub ion_label: String,
    pub wavelength_a: f64,
    pub v_kms: Vec<f64>,
    pub median_flux: Vec<f64>,
    pub p16_flux: Vec<f64>,
    pub p84_flux: Vec<f64>,
    pub median_tau: Vec<f64>,
    pub p16_tau: Vec<f64>,
    pub p84_tau: Vec<f64>,
    pub n_rays: usize,
    pub covering_fraction: f64,
    pub log_n_thresh: f64,
    pub median_log_n: f64,
    pub p16_log_n: f64,
    pub p84_log_n: f64,
    pub mean_log_n: f64,
}

/// Full result of casting an `n×n` parallel sightline bundle through a `GasSnapshot`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct RayBundleResult {
    pub summary: BundleSummary,
    pub grid_n: usize,
    pub ray_coords_kpc: Vec<[f64; 2]>,
    pub ray_fluxes: Vec<Vec<f64>>,
    pub ray_taus: Vec<Vec<f64>>,
    pub ray_log_ns: Vec<f64>,
    /// Ionization model id the ion densities come from.
    #[serde(default)]
    pub model: String,
    /// Sightline estimator of every ray in the bundle.
    #[serde(default)]
    pub estimator: crate::kernel_ray::EstimatorRecord,
    /// Turbulent broadening of every spectrum in the bundle [km/s].
    #[serde(default)]
    pub b_turb_kms: f64,
    pub elapsed_ms: f64,
}

/// Compute exact linear-interpolated quantile `q in [0, 1]` on a non-empty sorted slice.
#[inline]
pub fn sorted_quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() || q.is_nan() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let q_clamped = q.clamp(0.0, 1.0);
    let pos = q_clamped * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = pos.ceil() as usize;
    if lo == hi {
        sorted[lo]
    } else {
        let frac = pos - (lo as f64);
        let val = sorted[lo] * (1.0 - frac) + sorted[hi] * frac;
        if val.is_finite() {
            val
        } else {
            sorted[lo]
        }
    }
}

/// Compute exact median of `|v - med|` for a non-empty sorted slice in O(N) time with zero
/// heap allocations by merging the two monotonically ordered halves radiating outward from `med`.
#[inline]
fn sorted_mad(sorted: &[f64], med: f64) -> f64 {
    let n = sorted.len();
    if n <= 1 {
        return 0.0;
    }
    let pos = 0.5 * ((n - 1) as f64);
    let target_lo = pos.floor() as usize;
    let target_hi = pos.ceil() as usize;

    let split = sorted.partition_point(|&v| v <= med);
    let mut left = split; // next left index is left - 1
    let mut right = split; // next right index is right

    let mut val_lo = 0.0_f64;
    let mut val_hi = 0.0_f64;
    for k in 0..=target_hi {
        let next_dev = match (left > 0, right < n) {
            (true, true) => {
                let dl = (sorted[left - 1] - med).abs();
                let dr = (sorted[right] - med).abs();
                if dl <= dr {
                    left -= 1;
                    dl
                } else {
                    right += 1;
                    dr
                }
            }
            (true, false) => {
                left -= 1;
                (sorted[left] - med).abs()
            }
            (false, true) => {
                let dr = (sorted[right] - med).abs();
                right += 1;
                dr
            }
            (false, false) => 0.0,
        };
        if k == target_lo {
            val_lo = next_dev;
        }
        if k == target_hi {
            val_hi = next_dev;
        }
    }
    if target_lo == target_hi {
        val_lo
    } else {
        let frac = pos - (target_lo as f64);
        val_lo * (1.0 - frac) + val_hi * frac
    }
}

#[inline]
fn mean_and_std_finite(active: &[f64]) -> (f64, f64) {
    let inv_m = 1.0 / (active.len() as f64);
    let raw_mean = active.iter().sum::<f64>() * inv_m;
    let mean = if raw_mean.is_finite() {
        raw_mean
    } else {
        active.iter().map(|&v| v * inv_m).sum::<f64>()
    };
    let var = active
        .iter()
        .map(|&v| {
            let d = v - mean;
            d * d
        })
        .sum::<f64>()
        * inv_m;
    (mean, var.sqrt())
}

fn sigma_clipped_mean_std_finite(sorted: &[f64], sigma_clip: f64, max_iters: usize) -> (f64, f64) {
    let n = sorted.len();
    if n == 0 {
        return (0.0, 0.0);
    }
    if n == 1 {
        return (sorted[0], 0.0);
    }
    if sigma_clip.is_nan() {
        return (0.0, 0.0);
    }
    if !sigma_clip.is_finite() && sigma_clip.is_sign_positive() {
        return mean_and_std_finite(sorted);
    }

    let sigma_k = sigma_clip.max(0.5);
    let mut active: &[f64] = sorted;

    // Pass 0: robust median + MAD rejection via O(N) zero-alloc MAD and O(log N) slice bounds
    let med = sorted_quantile(active, 0.5);
    let mad = sorted_mad(active, med);
    let robust_sigma = 1.4826 * mad;
    if robust_sigma.is_finite() && robust_sigma > 0.0 {
        let bound = sigma_k * robust_sigma;
        if bound.is_finite() {
            let lo = active.partition_point(|&v| v < med && (v - med).abs() > bound);
            let hi = active.partition_point(|&v| v <= med || (v - med).abs() <= bound);
            let kept = hi.saturating_sub(lo);
            if kept * 2 >= active.len() && kept > 0 {
                active = &active[lo..hi];
            }
        }
    }

    // Iterative mean + standard deviation clipping on contiguous sub-slices (zero heap allocations)
    for _ in 0..max_iters.max(1) {
        let m = active.len();
        if m <= 2 {
            break;
        }
        let (mean, std) = mean_and_std_finite(active);
        if !std.is_finite() || std <= 0.0 {
            return (mean, std);
        }
        let bound = sigma_k * std;
        if !bound.is_finite() {
            return (mean, std);
        }
        let lo = active.partition_point(|&v| v < mean && (v - mean).abs() > bound);
        let hi = active.partition_point(|&v| v <= mean || (v - mean).abs() <= bound);
        let kept = hi.saturating_sub(lo);
        if kept == 0 || kept == m {
            return (mean, std);
        }
        active = &active[lo..hi];
    }

    mean_and_std_finite(active)
}

/// Compute robust iterative `sigma`-clipped `(mean, std)` on a sorted finite slice.
///
/// Pass 0 anchors on the median and MAD-scaled dispersion (`1.4826 * MAD`) when the MAD
/// is strictly positive so severe extreme outliers cannot inflate the initial standard
/// deviation and mask themselves. Subsequent passes refine iteratively around the mean
/// until convergence (up to `max_iters`).
pub fn sigma_clipped_mean_std(sorted: &[f64], sigma_clip: f64, max_iters: usize) -> (f64, f64) {
    if sorted.is_empty() || sigma_clip.is_nan() {
        return (0.0, 0.0);
    }
    if sorted.iter().all(|v| v.is_finite()) {
        sigma_clipped_mean_std_finite(sorted, sigma_clip, max_iters)
    } else {
        let mut clean: Vec<f64> = sorted.iter().copied().filter(|v| v.is_finite()).collect();
        clean.sort_unstable_by(|a, b| a.total_cmp(b));
        sigma_clipped_mean_std_finite(&clean, sigma_clip, max_iters)
    }
}

fn compute_histogram_from_owned_finite(
    field: &str,
    unit: &str,
    mut sorted: Vec<f64>,
    n_bins: usize,
) -> HistogramDist {
    let bins = n_bins.clamp(1, MAX_HISTOGRAM_BINS);
    if sorted.is_empty() {
        let inv_bins = 1.0 / (bins as f64);
        let bin_edges: Vec<f64> = (0..=bins).map(|i| (i as f64) * inv_bins).collect();
        let bin_centers: Vec<f64> = (0..bins)
            .map(|i| 0.5 * (bin_edges[i] + bin_edges[i + 1]))
            .collect();
        return HistogramDist {
            field: field.to_string(),
            unit: unit.to_string(),
            bin_edges,
            bin_centers,
            counts: vec![0; bins],
            sample_count: 0,
            min: 0.0,
            max: 0.0,
            median: 0.0,
            p16: 0.0,
            p84: 0.0,
            iqr: 0.0,
            sigma_clipped_mean: 0.0,
            sigma_clipped_std: 0.0,
        };
    }

    sorted.sort_unstable_by(|a, b| a.total_cmp(b));
    let sample_count = sorted.len();
    let min_val = sorted[0];
    let max_val = sorted[sample_count - 1];

    let raw_diff = max_val - min_val;
    let (lo, hi) = if raw_diff.is_finite() && raw_diff.abs() < 1e-12 {
        (min_val - 0.5, max_val + 0.5)
    } else {
        (min_val, max_val)
    };
    let span = hi - lo;
    let bins_f = bins as f64;

    let mut bin_edges = Vec::with_capacity(bins + 1);
    let mut bin_centers = Vec::with_capacity(bins);
    let mut counts = vec![0u64; bins];
    let last_bin = bins - 1;

    if span.is_finite() {
        let width = span / bins_f;
        for i in 0..=bins {
            bin_edges.push(lo + (i as f64) * width);
        }
        for i in 0..bins {
            bin_centers.push(lo + ((i as f64) + 0.5) * width);
        }
        for &v in &sorted {
            let raw_idx = ((v - lo) / width).floor();
            let idx = if raw_idx <= 0.0 {
                0
            } else {
                (raw_idx as usize).min(last_bin)
            };
            counts[idx] = counts[idx].saturating_add(1);
        }
    } else if bins == 1 {
        bin_edges.push(lo);
        bin_edges.push(hi);
        bin_centers.push(0.5 * lo + 0.5 * hi);
        counts[0] = sample_count as u64;
    } else {
        let width = hi / bins_f - lo / bins_f;
        for i in 0..=bins {
            let t = (i as f64) / bins_f;
            bin_edges.push(lo * (1.0 - t) + hi * t);
        }
        for i in 0..bins {
            bin_centers.push(0.5 * bin_edges[i] + 0.5 * bin_edges[i + 1]);
        }
        let lo_over_w = lo / width;
        for &v in &sorted {
            let raw_idx = ((v / width) - lo_over_w).floor();
            let idx = if !raw_idx.is_finite() || raw_idx <= 0.0 {
                0
            } else {
                (raw_idx as usize).min(last_bin)
            };
            counts[idx] = counts[idx].saturating_add(1);
        }
    }

    let median = sorted_quantile(&sorted, 0.5);
    let p16 = sorted_quantile(&sorted, 0.16);
    let p84 = sorted_quantile(&sorted, 0.84);
    let raw_iqr = p84 - p16;
    let iqr = if raw_iqr.is_finite() { raw_iqr } else { 0.0 };
    let (sigma_clipped_mean, sigma_clipped_std) = sigma_clipped_mean_std_finite(&sorted, 3.0, 5);

    HistogramDist {
        field: field.to_string(),
        unit: unit.to_string(),
        bin_edges,
        bin_centers,
        counts,
        sample_count,
        min: min_val,
        max: max_val,
        median,
        p16,
        p84,
        iqr,
        sigma_clipped_mean,
        sigma_clipped_std,
    }
}

/// Build a uniform-width histogram and summary statistics from already-transformed finite values
/// (e.g. `log10` values or projected 2D pixel intensities).
pub fn compute_histogram_from_values(
    field: &str,
    unit: &str,
    values: &[f64],
    n_bins: usize,
) -> HistogramDist {
    let sorted: Vec<f64> = values.iter().copied().filter(|v| v.is_finite()).collect();
    compute_histogram_from_owned_finite(field, unit, sorted, n_bins)
}

/// Compute log10-binned distributions for 3D intersected gas cells (`n_H [cm^-3]`, `T [K]`,
/// `Z [Z_sun]`) along with exact `sample_count`, `median`, `p16`, `p84`, and `3σ` sigma-clipped
/// mean/std.
///
/// Non-finite and non-positive `n_H` / `T` entries are ignored; primordial zero-metallicity cells
/// (`Z == 0.0`) are floored at `1e-6 Z_sun` (`log10 Z = -6.0`) while negative/non-finite entries
/// are ignored.
pub fn compute_roi_3d_histogram(
    cells_nh: &[f64],
    cells_t: &[f64],
    cells_z: &[f64],
    n_bins: usize,
) -> RoiHistogramResult {
    let bins = n_bins.clamp(1, MAX_HISTOGRAM_BINS);

    let mut log_nh_vals = Vec::with_capacity(cells_nh.len());
    for &v in cells_nh {
        if v.is_finite() && v > 0.0 {
            log_nh_vals.push(v.log10());
        }
    }

    let mut log_t_vals = Vec::with_capacity(cells_t.len());
    for &v in cells_t {
        if v.is_finite() && v > 0.0 {
            log_t_vals.push(v.log10());
        }
    }

    let mut log_z_vals = Vec::with_capacity(cells_z.len());
    for &v in cells_z {
        if v.is_finite() && v >= 0.0 {
            log_z_vals.push(v.max(1e-6).log10());
        }
    }

    build_roi_histogram_from_logs(log_nh_vals, log_t_vals, log_z_vals, bins)
}

fn build_roi_histogram_from_logs(
    log_nh_vals: Vec<f64>,
    log_t_vals: Vec<f64>,
    log_z_vals: Vec<f64>,
    bins: usize,
) -> RoiHistogramResult {
    let log_nh = compute_histogram_from_owned_finite("log_nh", "log10(cm^-3)", log_nh_vals, bins);
    let log_t = compute_histogram_from_owned_finite("log_t", "log10(K)", log_t_vals, bins);
    let log_z = compute_histogram_from_owned_finite("log_z", "log10(Z/Zsun)", log_z_vals, bins);

    let sample_count = log_nh
        .sample_count
        .max(log_t.sample_count)
        .max(log_z.sample_count);

    RoiHistogramResult {
        sample_count,
        n_bins: bins,
        median: log_nh.median,
        p16: log_nh.p16,
        p84: log_nh.p84,
        sigma_clipped_mean: log_nh.sigma_clipped_mean,
        log_nh,
        log_t,
        log_z,
    }
}

/// Compute per-velocity-bin ensemble statistics (`median_flux`, `p16_flux`, `p84_flux`,
/// `median_tau`, `p16_tau`, `p84_tau`) plus `n_rays`, `covering_fraction`, and `median_log_n`
/// across any `n×n` bundle of spectra for any of the 16 UV/EUV/X-ray ions.
pub fn compute_bundle_summary(
    ion_name: &str,
    v_kms: &[f64],
    fluxes: &[Vec<f64>],
    log_ns: &[f64],
    log_n_thresh: f64,
) -> BundleSummary {
    let (resolved_name, ion_label, wavelength_a) = match IonId::from_name(ion_name) {
        Some(id) => {
            let spec = id.spec();
            (
                spec.name.to_string(),
                spec.label.to_string(),
                spec.lambda_a,
            )
        }
        None => (ion_name.trim().to_string(), ion_name.trim().to_string(), 0.0),
    };

    let n_vel = v_kms.len();
    let n_rays = if !fluxes.is_empty() {
        fluxes.len()
    } else {
        log_ns.len()
    };

    let mut median_flux = Vec::with_capacity(n_vel);
    let mut p16_flux = Vec::with_capacity(n_vel);
    let mut p84_flux = Vec::with_capacity(n_vel);
    let mut median_tau = Vec::with_capacity(n_vel);
    let mut p16_tau = Vec::with_capacity(n_vel);
    let mut p84_tau = Vec::with_capacity(n_vel);

    // Exact tau(f) = -ln(clamp(f, 1e-6, 1.0)) is monotonically non-increasing in f, so the
    // sorted tau array is the exact reverse of sorted `col_flux` mapped through `flux_to_tau`.
    // Evaluating `ln` only at the quantile endpoints eliminates O(n_rays) `ln()` calls and
    // a second full sort per velocity bin.
    #[inline]
    fn flux_to_tau(f: f64) -> f64 {
        -f.clamp(1e-6, 1.0).ln()
    }
    #[inline]
    fn sorted_tau_quantile_from_flux(sorted_flux: &[f64], q: f64) -> f64 {
        let len = sorted_flux.len();
        if len == 0 {
            return 0.0;
        }
        if len == 1 {
            return flux_to_tau(sorted_flux[0]);
        }
        let pos = q.clamp(0.0, 1.0) * ((len - 1) as f64);
        let lo = pos.floor() as usize;
        let hi = pos.ceil() as usize;
        let tau_lo = flux_to_tau(sorted_flux[len - 1 - lo]);
        if lo == hi {
            tau_lo
        } else {
            let tau_hi = flux_to_tau(sorted_flux[len - 1 - hi]);
            let frac = pos - (lo as f64);
            tau_lo * (1.0 - frac) + tau_hi * frac
        }
    }

    let mut col_flux = Vec::with_capacity(fluxes.len());

    for vi in 0..n_vel {
        col_flux.clear();
        for ray in fluxes {
            if let Some(&f_raw) = ray.get(vi) {
                if f_raw.is_finite() {
                    col_flux.push(f_raw.clamp(0.0, 1.5));
                }
            }
        }
        if col_flux.is_empty() {
            median_flux.push(1.0);
            p16_flux.push(1.0);
            p84_flux.push(1.0);
            median_tau.push(0.0);
            p16_tau.push(0.0);
            p84_tau.push(0.0);
        } else {
            col_flux.sort_unstable_by(|a, b| a.total_cmp(b));
            median_flux.push(sorted_quantile(&col_flux, 0.5));
            p16_flux.push(sorted_quantile(&col_flux, 0.16));
            p84_flux.push(sorted_quantile(&col_flux, 0.84));
            median_tau.push(sorted_tau_quantile_from_flux(&col_flux, 0.5));
            p16_tau.push(sorted_tau_quantile_from_flux(&col_flux, 0.16));
            p84_tau.push(sorted_tau_quantile_from_flux(&col_flux, 0.84));
        }
    }

    let mut valid_log_ns: Vec<f64> = log_ns.iter().copied().filter(|v| v.is_finite()).collect();
    valid_log_ns.sort_unstable_by(|a, b| a.total_cmp(b));

    let (covering_fraction, median_log_n, p16_log_n, p84_log_n, mean_log_n) =
        if valid_log_ns.is_empty() {
            (0.0, 0.0, 0.0, 0.0, 0.0)
        } else {
            let inv_len = 1.0 / (valid_log_ns.len() as f64);
            let covered = if log_n_thresh.is_nan() {
                0
            } else {
                let first_covered = valid_log_ns.partition_point(|&v| v < log_n_thresh);
                valid_log_ns.len() - first_covered
            };
            let fc = (covered as f64) * inv_len;
            let raw_mean = valid_log_ns.iter().sum::<f64>() * inv_len;
            let mean = if raw_mean.is_finite() {
                raw_mean
            } else {
                valid_log_ns.iter().map(|&v| v * inv_len).sum::<f64>()
            };
            (
                fc,
                sorted_quantile(&valid_log_ns, 0.5),
                sorted_quantile(&valid_log_ns, 0.16),
                sorted_quantile(&valid_log_ns, 0.84),
                mean,
            )
        };

    BundleSummary {
        ion_name: resolved_name,
        ion_label,
        wavelength_a,
        v_kms: v_kms.to_vec(),
        median_flux,
        p16_flux,
        p84_flux,
        median_tau,
        p16_tau,
        p84_tau,
        n_rays,
        covering_fraction,
        log_n_thresh,
        median_log_n,
        p16_log_n,
        p84_log_n,
        mean_log_n,
    }
}

/// Extract all 3D gas cells inside `roi` from a [`GasSnapshot`] (relative to its effective centre)
/// and compute log-binned distributions for `log n_H`, `log T`, and `log Z/Z_sun`.
pub fn extract_roi_3d_histogram_from_snapshot(
    snapshot: &GasSnapshot,
    roi: &RoiBox,
    n_bins: usize,
) -> RoiHistogramResult {
    let bins = n_bins.clamp(1, MAX_HISTOGRAM_BINS);
    if !roi.is_valid()
        || snapshot.x_kpc.len() != snapshot.y_kpc.len()
        || snapshot.x_kpc.len() != snapshot.z_kpc.len()
    {
        return build_roi_histogram_from_logs(Vec::new(), Vec::new(), Vec::new(), bins);
    }
    let b = roi.normalized();
    let center = snapshot.effective_center_kpc();
    if !center[0].is_finite() || !center[1].is_finite() || !center[2].is_finite() {
        return build_roi_histogram_from_logs(Vec::new(), Vec::new(), Vec::new(), bins);
    }
    let half = snapshot.effective_half_span_kpc(center);
    if !half.is_finite() || half < 0.0 {
        return build_roi_histogram_from_logs(Vec::new(), Vec::new(), Vec::new(), bins);
    }

    let span = 2.0 * half;
    let dz_lo = if span.is_finite() {
        -half + b.depth_start_frac * span
    } else {
        half * (2.0 * b.depth_start_frac - 1.0)
    };
    let dz_hi = if span.is_finite() {
        -half + b.depth_end_frac * span
    } else {
        half * (2.0 * b.depth_end_frac - 1.0)
    };

    let n = snapshot
        .len()
        .min(snapshot.x_kpc.len())
        .min(snapshot.y_kpc.len())
        .min(snapshot.z_kpc.len());
    let (log_nh_vals, log_t_vals, log_z_vals) = (0..n)
        .into_par_iter()
        .fold(
            || (Vec::new(), Vec::new(), Vec::new()),
            |(mut lnh, mut lt, mut lz), i| {
                let [dx, dy, dz] = snapshot.delta_kpc(
                    [
                        snapshot.x_kpc[i] as f64,
                        snapshot.y_kpc[i] as f64,
                        snapshot.z_kpc[i] as f64,
                    ],
                    center,
                );
                if dx.is_finite()
                    && dy.is_finite()
                    && dz.is_finite()
                    && dx >= b.x0_kpc
                    && dx <= b.x1_kpc
                    && dy >= b.y0_kpc
                    && dy <= b.y1_kpc
                    && dz >= dz_lo
                    && dz <= dz_hi
                {
                    if let Some(&nh_raw) = snapshot.nh_cm3.get(i) {
                        let nh = nh_raw as f64;
                        if nh.is_finite() && nh > 0.0 {
                            lnh.push(nh.log10());
                        }
                    }
                    if let Some(&t_raw) = snapshot.temp_k.get(i) {
                        let t = t_raw as f64;
                        if t.is_finite() && t > 0.0 {
                            lt.push(t.log10());
                        }
                    }
                    if let Some(&z_raw) = snapshot.metallicity_zsun.get(i) {
                        let zv = z_raw as f64;
                        if zv.is_finite() && zv >= 0.0 {
                            lz.push(zv.max(1e-6).log10());
                        }
                    }
                }
                (lnh, lt, lz)
            },
        )
        .reduce(
            || (Vec::new(), Vec::new(), Vec::new()),
            |(mut a_nh, mut a_t, mut a_z), (b_nh, b_t, b_z)| {
                a_nh.extend(b_nh);
                a_t.extend(b_t);
                a_z.extend(b_z);
                (a_nh, a_t, a_z)
            },
        );

    build_roi_histogram_from_logs(log_nh_vals, log_t_vals, log_z_vals, bins)
}

/// Cast a `rayon`-parallel `grid_n × grid_n` sightline bundle through `roi` along the `+z`
/// source-to-observer axis and synthesize absorption profiles for any of the 16 ions.
pub fn cast_ion_bundle_from_snapshot(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    roi: &RoiBox,
    grid_n: usize,
    ion: IonId,
    log_n_thresh: f64,
    cfg: &SynthesisConfig,
) -> RayBundleResult {
    let model = IonizationModel::default();
    cast_ion_bundle_from_snapshot_with_model(snapshot, index, roi, grid_n, ion, log_n_thresh, cfg, model)
}

/// [`cast_ion_bundle_from_snapshot`] with the ion densities of `model`.
#[allow(clippy::too_many_arguments)]
pub fn cast_ion_bundle_from_snapshot_with_model(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    roi: &RoiBox,
    grid_n: usize,
    ion: IonId,
    log_n_thresh: f64,
    cfg: &SynthesisConfig,
    model: IonizationModel,
) -> RayBundleResult {
    let t0 = Instant::now();
    let clamped_n = grid_n.clamp(1, 12);
    let empty_bundle = || {
        let summary = compute_bundle_summary(ion.spec().name, &[], &[], &[], log_n_thresh);
        RayBundleResult {
            summary,
            grid_n: clamped_n,
            ray_coords_kpc: Vec::new(),
            ray_fluxes: Vec::new(),
            ray_taus: Vec::new(),
            ray_log_ns: Vec::new(),
            model: model.id().to_string(),
            estimator: index.resolve_estimator(snapshot, Default::default(), false),
            b_turb_kms: cfg.sanitized().b_turb_kms,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        }
    };
    if !roi.is_valid()
        || snapshot.x_kpc.len() != snapshot.y_kpc.len()
        || snapshot.x_kpc.len() != snapshot.z_kpc.len()
    {
        return empty_bundle();
    }
    let b = roi.normalized();
    let ray_coords_kpc = b.grid_points(clamped_n);

    let center = snapshot.effective_center_kpc();
    let [cx, cy, cz] = center;
    if !cx.is_finite() || !cy.is_finite() || !cz.is_finite() {
        return empty_bundle();
    }
    let half = snapshot.effective_half_span_kpc(center);
    if !half.is_finite() || half < 0.0 {
        return empty_bundle();
    }
    let span = 2.0 * half;
    let z_start = if span.is_finite() {
        cz - half + b.depth_start_frac * span
    } else {
        cz + half * (2.0 * b.depth_start_frac - 1.0)
    };
    let z_len = if span.is_finite() {
        ((b.depth_end_frac - b.depth_start_frac) * span).max(1e-3)
    } else {
        (((b.depth_end_frac - b.depth_start_frac) * 2.0) * half).max(1e-3)
    };
    if !z_start.is_finite() || !z_len.is_finite() {
        return empty_bundle();
    }

    struct BundleRayData {
        coord_kpc: [f64; 2],
        v_kms: Vec<f64>,
        flux: Vec<f64>,
        tau: Vec<f64>,
        log_n: f64,
    }

    let z_red = snapshot.meta.redshift;
    // The cast itself evaluates the default model.
    let other_lut = (model != IonizationModel::default())
        .then(|| FixedRedshiftCloudyLut::all_ions(z_red, model));
    let per_ray: Vec<BundleRayData> = ray_coords_kpc
        .par_iter()
        .enumerate()
        .filter_map(|(ray_idx, &[x_rel, y_rel])| {
            let origin_kpc = [cx + x_rel, cy + y_rel, z_start];
            if !origin_kpc[0].is_finite()
                || !origin_kpc[1].is_finite()
                || !origin_kpc[2].is_finite()
            {
                return None;
            }
            let ray_spec = RaySpec {
                origin_kpc,
                direction: [0.0, 0.0, 1.0],
                length_kpc: z_len,
                step_kpc: None,
                num_samples: None,
                redshift: Some(z_red),
                hubble_flow: false,
            };
            let mut cast = index.cast_ray(snapshot, &ray_spec);
            if other_lut.is_some() {
                for s in &mut cast.samples {
                    s.ion_densities = snapshot.cell_ion_densities(s.cell_index, z_red, other_lut.as_deref());
                }
            }
            let mut ray_cfg = cfg.clone();
            ray_cfg.noise_seed = cfg
                .noise_seed
                .wrapping_add((ray_idx as u64 + 1).wrapping_mul(0x9E37_79B9_7F4A_7C15));
            ray_cfg.run_voigt_fit = false;
            let spec = synthesize_ion_spectrum(ion, &cast.samples, &ray_cfg);
            Some(BundleRayData {
                coord_kpc: [x_rel, y_rel],
                v_kms: spec.velocity_kms,
                flux: spec.flux_true,
                tau: spec.tau,
                log_n: spec.log10_n_cm2,
            })
        })
        .collect();

    let v_kms = per_ray
        .first()
        .map(|r| r.v_kms.clone())
        .unwrap_or_default();
    let mut kept_coords_kpc = Vec::with_capacity(per_ray.len());
    let mut ray_fluxes = Vec::with_capacity(per_ray.len());
    let mut ray_taus = Vec::with_capacity(per_ray.len());
    let mut ray_log_ns = Vec::with_capacity(per_ray.len());
    for r in per_ray {
        kept_coords_kpc.push(r.coord_kpc);
        ray_fluxes.push(r.flux);
        ray_taus.push(r.tau);
        ray_log_ns.push(r.log_n);
    }

    let summary = compute_bundle_summary(
        ion.spec().name,
        &v_kms,
        &ray_fluxes,
        &ray_log_ns,
        log_n_thresh,
    );

    RayBundleResult {
        summary,
        grid_n: clamped_n,
        ray_coords_kpc: kept_coords_kpc,
        ray_fluxes,
        ray_taus,
        ray_log_ns,
        model: model.id().to_string(),
        estimator: index.resolve_estimator(snapshot, Default::default(), false),
        b_turb_kms: cfg.sanitized().b_turb_kms,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::ALL_IONS;
    use crate::snapshot::{SimFormat, SnapshotMeta};

    #[test]
    fn test_roi_histogram_conservation_and_bins() {
        let cells_nh: Vec<f64> = (0..200)
            .map(|i| 10f64.powf(-5.0 + 4.0 * (i as f64) / 199.0))
            .collect();
        let cells_t: Vec<f64> = (0..200)
            .map(|i| 10f64.powf(4.0 + 3.0 * (i as f64) / 199.0))
            .collect();
        let cells_z: Vec<f64> = (0..200)
            .map(|i| 10f64.powf(-2.5 + 2.5 * (i as f64) / 199.0))
            .collect();

        let res = compute_roi_3d_histogram(&cells_nh, &cells_t, &cells_z, 32);

        assert_eq!(res.sample_count, 200);
        assert_eq!(res.n_bins, 32);

        for dist in [&res.log_nh, &res.log_t, &res.log_z] {
            assert_eq!(dist.sample_count, 200);
            assert_eq!(dist.bin_edges.len(), 33);
            assert_eq!(dist.bin_centers.len(), 32);
            assert_eq!(dist.counts.len(), 32);
            let total: u64 = dist.counts.iter().sum();
            assert_eq!(total as usize, dist.sample_count);
            for w in dist.bin_edges.windows(2) {
                assert!(w[1] > w[0], "bin edges must be strictly increasing");
            }
        }
    }

    #[test]
    fn test_roi_histogram_exact_median_and_iqr() {
        // 101 linearly spaced log10 values: log10(nH) in [-5.0, 0.0] with step 0.05
        let cells_nh: Vec<f64> = (0..=100)
            .map(|i| 10f64.powf(-5.0 + 0.05 * (i as f64)))
            .collect();
        let cells_t: Vec<f64> = (0..=100)
            .map(|i| 10f64.powf(4.0 + 0.02 * (i as f64)))
            .collect();
        let cells_z: Vec<f64> = (0..=100)
            .map(|i| 10f64.powf(-2.0 + 0.02 * (i as f64)))
            .collect();

        let res = compute_roi_3d_histogram(&cells_nh, &cells_t, &cells_z, 20);

        // Exact quantiles on 0..=100: p50 = idx 50 (-2.5), p16 = idx 16 (-4.2), p84 = idx 84 (-0.8)
        assert!((res.log_nh.median - (-2.5)).abs() < 1e-9);
        assert!((res.log_nh.p16 - (-4.2)).abs() < 1e-9);
        assert!((res.log_nh.p84 - (-0.8)).abs() < 1e-9);
        assert!((res.log_nh.iqr - 3.4).abs() < 1e-9);
        assert!((res.median - res.log_nh.median).abs() < 1e-12);
        assert!((res.p16 - res.log_nh.p16).abs() < 1e-12);
        assert!((res.p84 - res.log_nh.p84).abs() < 1e-12);

        // T: [4.0, 6.0] -> median = 5.0, p16 = 4.32, p84 = 5.68
        assert!((res.log_t.median - 5.0).abs() < 1e-9);
        assert!((res.log_t.p16 - 4.32).abs() < 1e-9);
        assert!((res.log_t.p84 - 5.68).abs() < 1e-9);
    }

    #[test]
    fn test_roi_histogram_sigma_clipping_outlier_robustness() {
        // 100 core cells tightly centered at log10(nH) = -3.0 (spread +-0.10 dex)
        // plus 4 extreme outliers 8 orders of magnitude higher (+5.0 dex)
        let mut cells_nh: Vec<f64> = (0..100)
            .map(|i| {
                let offset = -0.10 + 0.20 * (i as f64) / 99.0;
                10f64.powf(-3.0 + offset)
            })
            .collect();
        cells_nh.extend([1e5, 1e6, 1e7, 1e8]);

        let cells_t = vec![1e5; cells_nh.len()];
        let cells_z = vec![0.3; cells_nh.len()];

        let res = compute_roi_3d_histogram(&cells_nh, &cells_t, &cells_z, 24);

        let raw_mean: f64 = cells_nh.iter().map(|v| v.log10()).sum::<f64>() / (cells_nh.len() as f64);
        assert!(
            (raw_mean - (-3.0)).abs() > 0.30,
            "unclipped mean should be noticeably pulled by outliers: raw_mean={raw_mean}"
        );
        assert!(
            (res.sigma_clipped_mean - (-3.0)).abs() < 0.02,
            "3-sigma clipped mean should recover core mean -3.0, got {}",
            res.sigma_clipped_mean
        );
        assert_eq!(res.log_nh.counts.iter().sum::<u64>() as usize, cells_nh.len());
    }

    #[test]
    fn test_roi_histogram_empty_and_degenerate_inputs() {
        let empty = compute_roi_3d_histogram(&[], &[], &[], 16);
        assert_eq!(empty.sample_count, 0);
        assert_eq!(empty.log_nh.counts.len(), 16);
        assert_eq!(empty.log_nh.counts.iter().sum::<u64>(), 0);

        // Constant values + NaN + non-positive filtering + primordial zero Z
        let nh = vec![1e-3, 1e-3, f64::NAN, -1.0, 0.0, 1e-3];
        let t = vec![1e5, 1e5, 1e5, 1e5];
        let z = vec![0.0, 0.0, f64::INFINITY, -0.5];
        let res = compute_roi_3d_histogram(&nh, &t, &z, 10);

        assert_eq!(res.log_nh.sample_count, 3);
        assert_eq!(res.log_nh.counts.iter().sum::<u64>(), 3);
        assert!((res.log_nh.median - (-3.0)).abs() < 1e-12);
        assert!((res.log_nh.sigma_clipped_mean - (-3.0)).abs() < 1e-12);
        assert_eq!(res.log_z.sample_count, 2);
        assert!((res.log_z.median - (-6.0)).abs() < 1e-12);
    }

    #[test]
    fn test_bundle_summary_covering_fraction_and_median_flux() {
        let v_kms = vec![-100.0, 0.0, 100.0];
        // 9 rays (3x3 bundle) with deterministic fluxes at v=0 ranging 0.1..=0.9
        let fluxes: Vec<Vec<f64>> = (1..=9)
            .map(|k| {
                let f0 = (k as f64) * 0.1;
                vec![0.95, f0, 0.98]
            })
            .collect();
        // 6 of 9 rays exceed log_n_thresh = 13.5 => covering_fraction = 6/9 = 2/3
        let log_ns = vec![12.8, 13.1, 13.4, 13.5, 13.8, 14.0, 14.2, 14.5, 14.9];

        let summary = compute_bundle_summary("OVI", &v_kms, &fluxes, &log_ns, 13.5);

        assert_eq!(summary.ion_name, "OVI");
        assert_eq!(summary.ion_label, "OVI 1032");
        assert!((summary.wavelength_a - 1031.9261).abs() < 0.01);
        assert_eq!(summary.n_rays, 9);
        assert!((summary.covering_fraction - (6.0 / 9.0)).abs() < 1e-12);
        assert!((summary.median_log_n - 13.8).abs() < 1e-12);

        // At v = 0 (index 1), sorted fluxes are [0.1, 0.2, ..., 0.9] -> median = 0.5
        assert!((summary.median_flux[1] - 0.5).abs() < 1e-12);
        assert!((summary.median_tau[1] - (-(0.5_f64).ln())).abs() < 1e-12);
        assert!(summary.p16_flux[1] < summary.median_flux[1]);
        assert!(summary.p84_flux[1] > summary.median_flux[1]);
    }

    #[test]
    fn test_bundle_summary_all_16_ions_supported() {
        let v_kms = vec![-200.0, -50.0, 0.0, 50.0, 200.0];
        let fluxes = vec![
            vec![1.0, 0.85, 0.40, 0.90, 1.0],
            vec![1.0, 0.70, 0.20, 0.80, 1.0],
            vec![1.0, 0.95, 0.60, 0.95, 1.0],
            vec![1.0, 0.80, 0.30, 0.85, 1.0],
        ];
        let log_ns = vec![13.2, 14.1, 13.8, 14.5];

        assert_eq!(ALL_IONS.len(), 16);
        for ion in ALL_IONS {
            let s = compute_bundle_summary(ion.spec().name, &v_kms, &fluxes, &log_ns, 13.5);
            assert_eq!(s.ion_name, ion.spec().name);
            assert_eq!(s.ion_label, ion.spec().label);
            assert!(s.wavelength_a > 1.0);
            assert_eq!(s.n_rays, 4);
            assert!((s.covering_fraction - 0.75).abs() < 1e-12);
            assert_eq!(s.median_flux.len(), 5);
            assert_eq!(s.median_tau.len(), 5);
            for (mf, mt) in s.median_flux.iter().zip(s.median_tau.iter()) {
                assert!(*mf > 0.0 && *mf <= 1.0);
                assert!(*mt >= 0.0);
            }
        }
    }

    #[test]
    fn test_snapshot_roi_histogram_and_bundle_end_to_end() {
        // Build a compact 3D grid snapshot (6x6x6 = 216 cells) covering [-60, +60]^3 kpc
        // with a warm CIV-bearing cloud near the center moving toward the observer (v_z = -80 km/s).
        let mut x_kpc = Vec::new();
        let mut y_kpc = Vec::new();
        let mut z_kpc = Vec::new();
        let mut vx_kms = Vec::new();
        let mut vy_kms = Vec::new();
        let mut vz_kms = Vec::new();
        let mut nh_cm3 = Vec::new();
        let mut temp_k = Vec::new();
        let mut metallicity_zsun = Vec::new();
        let mut hsml_kpc = Vec::new();
        let mut mass_msun = Vec::new();
        let mut x_hi = Vec::new();

        for ix in 0..6 {
            for iy in 0..6 {
                for iz in 0..6 {
                    let x = -50.0 + 20.0 * (ix as f32);
                    let y = -50.0 + 20.0 * (iy as f32);
                    let z = -50.0 + 20.0 * (iz as f32);
                    let in_core = x.abs() <= 30.0 && y.abs() <= 30.0 && z.abs() <= 30.0;
                    x_kpc.push(x);
                    y_kpc.push(y);
                    z_kpc.push(z);
                    vx_kms.push(0.0);
                    vy_kms.push(0.0);
                    vz_kms.push(if in_core { -80.0 } else { 20.0 });
                    nh_cm3.push(if in_core { 1e-3 } else { 1e-5 });
                    temp_k.push(if in_core { 1.1e5 } else { 2e6 });
                    metallicity_zsun.push(if in_core { 0.5 } else { 0.05 });
                    hsml_kpc.push(12.0);
                    mass_msun.push(1e6);
                    x_hi.push(1e-4);
                }
            }
        }

        let snapshot = GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "roi-unit-test".into(),
                format: SimFormat::Synthetic,
                num_cells: x_kpc.len(),
                redshift: 0.0,
                box_size_kpc: 120.0,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: 100.0,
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
            x_kpc,
            y_kpc,
            z_kpc,
            vx_kms,
            vy_kms,
            vz_kms,
            nh_cm3,
            temp_k,
            metallicity_zsun,
            hsml_kpc,
            mass_msun,
            x_hi,
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: Vec::new(),
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        };
        let index = SpatialIndex::build(&snapshot);

        // Core ROI covering [-35, +35]^2 kpc and middle depth slab [0.2, 0.8] -> z in [-36, +36]
        let roi = RoiBox {
            x0_kpc: -35.0,
            y0_kpc: -35.0,
            x1_kpc: 35.0,
            y1_kpc: 35.0,
            depth_start_frac: 0.2,
            depth_end_frac: 0.8,
        };

        let hist = extract_roi_3d_histogram_from_snapshot(&snapshot, &roi, 16);
        assert_eq!(hist.sample_count, 64); // 4 x 4 x 4 cells inside [-30, +30]^3
        assert!((hist.log_nh.median - (-3.0)).abs() < 1e-4);

        let cfg = SynthesisConfig {
            v_min_kms: -300.0,
            v_max_kms: 300.0,
            num_pixels: 121,
            b_turb_kms: 8.0,
            resolving_power: None,
            lsf: None,
            redshift: 0.0,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: None,
            noise_seed: 42,
            run_voigt_fit: false,
        };
        let bundle = cast_ion_bundle_from_snapshot(
            &snapshot,
            &index,
            &roi,
            3,
            IonId::CIV,
            13.0,
            &cfg,
        );
        assert_eq!(bundle.grid_n, 3);
        assert_eq!((bundle.b_turb_kms, bundle.estimator.id.as_str()), (8.0, "nearest_cell"));
        assert_eq!(bundle.summary.n_rays, 9);
        assert_eq!(bundle.summary.ion_name, "CIV");
        assert!(bundle.summary.covering_fraction > 0.5);

        // Verify source -> observer velocity sign parity: absorption trough must sit at v < 0
        // (around -80 km/s, toward observer) rather than mirrored at +80 km/s!
        let (min_idx, _) = bundle
            .summary
            .median_flux
            .iter()
            .enumerate()
            .min_by(|(_, a), (_, b)| a.total_cmp(b))
            .unwrap();
        let v_trough = bundle.summary.v_kms[min_idx];
        assert!(
            v_trough < -40.0 && v_trough > -120.0,
            "expected CIV trough near -80 km/s (toward observer), got {v_trough} km/s"
        );

        // HDF5 bridge (CGS1) snapshots keep cells near the origin but store the cosmological
        // box coordinate in meta.center_kpc; ROI and bundle must still land on the cells.
        let mut bridged = snapshot.clone();
        bridged.meta.center_kpc = [31395.65, 39069.73, 35321.87];
        let hist_b = extract_roi_3d_histogram_from_snapshot(&bridged, &roi, 16);
        assert_eq!(hist_b.sample_count, 64);
        let bundle_b =
            cast_ion_bundle_from_snapshot(&bridged, &index, &roi, 3, IonId::CIV, 13.0, &cfg);
        assert_eq!(bundle_b.ray_log_ns.len(), bundle.ray_log_ns.len());
        for (a, b) in bundle.ray_log_ns.iter().zip(&bundle_b.ray_log_ns) {
            assert!(
                (a - b).abs() < 1e-9,
                "bridged bundle log N {b} != recentred {a}"
            );
        }
    }

    #[test]
    fn test_wave101a_roi_golden_parity() {
        // Verify zero-alloc sigma_clipped_mean_std against reference explicit-filter implementation
        let mut sorted: Vec<f64> = (0..120)
            .map(|i| -3.0 + 0.02 * (i as f64) + 0.003 * ((i * 7) % 11) as f64)
            .collect();
        sorted.extend_from_slice(&[-25.0, -18.5, 42.0, 99.0]);
        sorted.sort_by(|a, b| a.total_cmp(b));

        let (opt_mean, opt_std) = sigma_clipped_mean_std(&sorted, 3.0, 5);

        // Reference explicit-vector implementation
        let ref_sigma_clip = |s: &[f64], sigma_clip: f64, max_iters: usize| -> (f64, f64) {
            let mut active = s.to_vec();
            let med = sorted_quantile(&active, 0.5);
            let mut devs: Vec<f64> = active.iter().map(|&v| (v - med).abs()).collect();
            devs.sort_by(|a, b| a.total_cmp(b));
            let robust_sigma = 1.4826 * sorted_quantile(&devs, 0.5);
            if robust_sigma > 0.0 {
                let bound = sigma_clip * robust_sigma;
                let filtered: Vec<f64> = active
                    .iter()
                    .copied()
                    .filter(|&v| (v - med).abs() <= bound)
                    .collect();
                if filtered.len() * 2 >= active.len() && !filtered.is_empty() {
                    active = filtered;
                }
            }
            for _ in 0..max_iters {
                let m = active.len();
                if m <= 2 {
                    break;
                }
                let mean = active.iter().sum::<f64>() / (m as f64);
                let var = active.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / (m as f64);
                let std = var.sqrt();
                if std <= 0.0 {
                    return (mean, 0.0);
                }
                let next: Vec<f64> = active
                    .iter()
                    .copied()
                    .filter(|&v| (v - mean).abs() <= sigma_clip * std)
                    .collect();
                if next.is_empty() || next.len() == m {
                    return (mean, std);
                }
                active = next;
            }
            let m = active.len() as f64;
            let mean = active.iter().sum::<f64>() / m;
            let var = active.iter().map(|&v| (v - mean).powi(2)).sum::<f64>() / m;
            (mean, var.sqrt())
        };
        let (ref_mean, ref_std) = ref_sigma_clip(&sorted, 3.0, 5);
        assert!(
            (opt_mean - ref_mean).abs() <= 1e-12 * ref_mean.abs().max(1.0),
            "sigma-clipped mean drift: opt={opt_mean} ref={ref_mean}"
        );
        assert!(
            (opt_std - ref_std).abs() <= 1e-12 * ref_std.abs().max(1.0),
            "sigma-clipped std drift: opt={opt_std} ref={ref_std}"
        );

        // Verify monotonic-reverse tau quantiles in compute_bundle_summary match explicit sorted tau
        let v_kms = vec![-100.0, -50.0, 0.0, 50.0, 100.0];
        let fluxes = vec![
            vec![0.95, 0.42, 0.08, 0.61, 0.99],
            vec![0.98, 0.71, 0.25, 0.80, 1.02],
            vec![0.90, 0.15, 1e-7, 0.33, 0.92],
            vec![1.10, 0.55, 0.12, 0.75, 0.97],
            vec![0.88, 0.30, 0.04, 0.50, 0.95],
            vec![0.93, 0.62, 0.19, 0.68, 0.96],
        ];
        let log_ns = vec![13.1, 13.8, 14.5, 12.9, 14.1, 13.5];
        let summary = compute_bundle_summary("OVI", &v_kms, &fluxes, &log_ns, 13.5);
        for vi in 0..v_kms.len() {
            let mut ref_taus: Vec<f64> = fluxes
                .iter()
                .map(|r| -r[vi].clamp(0.0, 1.5).clamp(1e-6, 1.0).ln())
                .collect();
            ref_taus.sort_by(|a, b| a.total_cmp(b));
            let ref_med = sorted_quantile(&ref_taus, 0.5);
            let ref_p16 = sorted_quantile(&ref_taus, 0.16);
            let ref_p84 = sorted_quantile(&ref_taus, 0.84);
            assert!((summary.median_tau[vi] - ref_med).abs() <= 1e-12 * ref_med.abs().max(1.0));
            assert!((summary.p16_tau[vi] - ref_p16).abs() <= 1e-12 * ref_p16.abs().max(1.0));
            assert!((summary.p84_tau[vi] - ref_p84).abs() <= 1e-12 * ref_p84.abs().max(1.0));
        }
        assert!((summary.covering_fraction - 4.0 / 6.0).abs() <= 1e-12);

        // Regression: NaN threshold must report 0.0 covering fraction, not 1.0
        let nan_summary = compute_bundle_summary("OVI", &v_kms, &fluxes, &log_ns, f64::NAN);
        assert_eq!(nan_summary.covering_fraction, 0.0);

        // Regression (Codex P2): exact bin-edge membership preserved without reciprocal drift
        let edge_hist =
            compute_histogram_from_values("edge_test", "u", &[0.0, 500_000_000.5, 1_000_000_001.0], 2);
        assert_eq!(edge_hist.counts, vec![1, 2]);
    }

    #[test]
    fn roi_box_validation_and_cutout_depth_span() {
        assert!(!RoiBox {
            x0_kpc: f64::NAN,
            y0_kpc: -10.0,
            x1_kpc: 10.0,
            y1_kpc: 10.0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        }
        .is_valid());
        assert!(!RoiBox {
            x0_kpc: 5.0,
            y0_kpc: -10.0,
            x1_kpc: 5.0,
            y1_kpc: 10.0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        }
        .is_valid());
        assert!(!RoiBox {
            x0_kpc: -5.0,
            y0_kpc: -5.0,
            x1_kpc: 5.0,
            y1_kpc: 5.0,
            depth_start_frac: 0.5,
            depth_end_frac: 0.5,
        }
        .is_valid());

        // Cutout with parent simulation box_size_kpc = 51_653 kpc but cells in [-100, 100] kpc
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(8)).unwrap();
        snap.meta.periodic = false;
        snap.meta.box_size_kpc = 51_653.0;
        snap.meta.center_kpc = [0.0; 3];
        for i in 0..snap.len() {
            snap.x_kpc[i] = 0.0;
            snap.y_kpc[i] = 0.0;
            snap.z_kpc[i] = if i < 4 { 0.0 } else { 100.0 };
            snap.nh_cm3[i] = 1.0e-2;
            snap.temp_k[i] = 1.0e5;
            snap.metallicity_zsun[i] = 0.5;
        }
        // Depth slab [0.45, 0.55] around z = 0 should include z = 0 cells and exclude z = 100 cells
        let roi = RoiBox {
            x0_kpc: -10.0,
            y0_kpc: -10.0,
            x1_kpc: 10.0,
            y1_kpc: 10.0,
            depth_start_frac: 0.45,
            depth_end_frac: 0.55,
        };
        let hist = extract_roi_3d_histogram_from_snapshot(&snap, &roi, 8);
        assert_eq!(hist.sample_count, 4, "cutout depth slab must use loaded extent, not 51.6 Mpc parent box");
    }

    #[test]
    fn test_roi_overflow_nan_oversized_bins_and_ragged_snapshot() {
        let huge_roi = RoiBox {
            x0_kpc: -1e308,
            y0_kpc: -1e308,
            x1_kpc: 1e308,
            y1_kpc: 1e308,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        };
        assert!(!huge_roi.is_valid());
        assert_eq!(huge_roi.width_kpc(), 0.0);
        let pts = huge_roi.grid_points(3);
        assert_eq!(pts.len(), 9);
        assert!(pts.iter().all(|p| p[0].is_finite() && p[1].is_finite()));

        assert_eq!(sorted_quantile(&[], 0.5), 0.0);
        assert_eq!(sorted_quantile(&[1.0, 2.0, 3.0], f64::NAN), 0.0);
        assert_eq!(sorted_quantile(&[1.0, 2.0, 3.0], f64::NEG_INFINITY), 1.0);
        assert_eq!(sorted_quantile(&[1.0, 2.0, 3.0], f64::INFINITY), 3.0);

        let (m_nan, s_nan) = sigma_clipped_mean_std(&[1.0, f64::NAN, 3.0], 3.0, 3);
        assert!((m_nan - 2.0).abs() < 1e-12 && (s_nan - 1.0).abs() < 1e-12);
        assert_eq!(sigma_clipped_mean_std(&[1.0, 2.0], f64::NAN, 3), (0.0, 0.0));
        let (m_inf, s_inf) = sigma_clipped_mean_std(&[1.0, 2.0, 100.0], f64::INFINITY, 3);
        assert!(m_inf.is_finite() && s_inf.is_finite() && m_inf > 30.0);
        let (m_big, s_big) = sigma_clipped_mean_std(&[1e308, 1e308], 3.0, 3);
        assert!((m_big - 1e308).abs() < 1e293 && s_big == 0.0);

        // Oversized n_bins clamped safely and extreme finite span stays valid (including n_bins = 1)
        let ext_one = compute_histogram_from_values("x", "u", &[-1e308, 1e308], 1);
        assert_eq!(ext_one.counts, vec![2]);
        assert!(ext_one.bin_edges.iter().all(|v| v.is_finite()));
        assert!(ext_one.bin_centers.iter().all(|v| v.is_finite()));

        let ext = compute_histogram_from_values("x", "u", &[-1e308, 0.0, 1e308, 1e308], usize::MAX);
        assert_eq!(ext.counts.len(), MAX_HISTOGRAM_BINS);
        assert_eq!(ext.counts.iter().sum::<u64>(), 4);
        assert!(ext.bin_edges.iter().all(|v| v.is_finite()));
        assert!(ext.iqr.is_finite());

        // Extreme log_ns in bundle summary + mismatched ray lengths
        let bs = compute_bundle_summary(
            "OVI",
            &[0.0, 10.0],
            &[vec![0.5], vec![f64::NAN, f64::INFINITY]],
            &[1e308, 1e308],
            13.5,
        );
        assert!((bs.mean_log_n - 1e308).abs() < 1e293);
        assert!((bs.median_flux[0] - 0.5).abs() < 1e-12);
        assert!((bs.median_flux[1] - 1.0).abs() < 1e-12);

        // Invalid ROI and ragged snapshot columns must not panic
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        let index = SpatialIndex::build(&snap);
        let nan_roi = RoiBox {
            x0_kpc: f64::NAN,
            y0_kpc: -10.0,
            x1_kpc: 10.0,
            y1_kpc: 10.0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        };
        assert_eq!(extract_roi_3d_histogram_from_snapshot(&snap, &nan_roi, 0).sample_count, 0);
        let cfg = SynthesisConfig::default();
        let empty_bundle = cast_ion_bundle_from_snapshot(&snap, &index, &nan_roi, 2, IonId::OVI, 13.5, &cfg);
        assert_eq!(empty_bundle.summary.n_rays, 0);

        snap.meta.center_kpc = [0.0; 3];
        let saved_y = snap.y_kpc.clone();
        snap.nh_cm3.truncate(1);
        snap.temp_k.clear();
        snap.metallicity_zsun.truncate(2);
        snap.y_kpc.truncate(2);
        let valid_roi = RoiBox {
            x0_kpc: -1000.0,
            y0_kpc: -1000.0,
            x1_kpc: 1000.0,
            y1_kpc: 1000.0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        };
        assert_eq!(
            extract_roi_3d_histogram_from_snapshot(&snap, &valid_roi, 8).sample_count,
            0
        );
        assert_eq!(
            cast_ion_bundle_from_snapshot(&snap, &index, &valid_roi, 2, IonId::OVI, 13.5, &cfg)
                .summary
                .n_rays,
            0
        );

        snap.y_kpc = saved_y;
        let ragged_hist = extract_roi_3d_histogram_from_snapshot(&snap, &valid_roi, usize::MAX);
        assert_eq!(ragged_hist.n_bins, MAX_HISTOGRAM_BINS);
        assert!(ragged_hist.log_nh.sample_count <= 1);
        assert_eq!(ragged_hist.log_t.sample_count, 0);
    }

    #[test]
    fn test_cast_ion_bundle_ray_coords_lockstep_and_overflow_zlen() {
        let mut snap = GasSnapshot::load_preset("demo-cgm", Some(4)).unwrap();
        snap.x_kpc.clear();
        snap.y_kpc.clear();
        snap.z_kpc.clear();
        snap.stars = None;
        snap.meta.periodic = false;
        snap.meta.center_kpc = [1.7e308, 0.0, 0.0];
        snap.meta.box_size_kpc = 200.0;
        let index = SpatialIndex::build(&snap);
        let cfg = SynthesisConfig::default();

        // x0=-5e307, x1=5e307 has finite span (1e308) and grid_n=2 gives x_rel in {-2.5e307, 2.5e307};
        // cx + 2.5e307 overflows to +inf and is filtered, while cx - 2.5e307 stays finite.
        let half_overflow_roi = RoiBox {
            x0_kpc: -5e307,
            y0_kpc: -10.0,
            x1_kpc: 5e307,
            y1_kpc: 10.0,
            depth_start_frac: 0.2,
            depth_end_frac: 0.8,
        };
        let bundle = cast_ion_bundle_from_snapshot(
            &snap,
            &index,
            &half_overflow_roi,
            2,
            IonId::OVI,
            13.5,
            &cfg,
        );
        assert_eq!(bundle.summary.n_rays, 2);
        assert_eq!(bundle.ray_coords_kpc.len(), bundle.summary.n_rays);
        assert_eq!(bundle.ray_fluxes.len(), bundle.summary.n_rays);
        assert_eq!(bundle.ray_taus.len(), bundle.summary.n_rays);
        assert_eq!(bundle.ray_log_ns.len(), bundle.summary.n_rays);
        assert!(bundle.ray_coords_kpc.iter().all(|c| c[0] < 0.0));

        // When 2 * half overflows (half = f64::MAX > f64::MAX / 2), full-depth z_len overflows cleanly -> empty_bundle()
        let mut huge_snap = GasSnapshot::load_preset("demo-cgm", Some(2)).unwrap();
        huge_snap.x_kpc.clear();
        huge_snap.y_kpc.clear();
        huge_snap.z_kpc.clear();
        huge_snap.stars = None;
        huge_snap.meta.periodic = false;
        huge_snap.meta.center_kpc = [0.0, 0.0, 0.0];
        huge_snap.meta.crop_radius_kpc = Some(f64::MAX);
        let huge_index = SpatialIndex::build(&huge_snap);
        let unit_roi = RoiBox {
            x0_kpc: -10.0,
            y0_kpc: -10.0,
            x1_kpc: 10.0,
            y1_kpc: 10.0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        };
        let overflow_bundle = cast_ion_bundle_from_snapshot(
            &huge_snap,
            &huge_index,
            &unit_roi,
            2,
            IonId::OVI,
            13.5,
            &cfg,
        );
        assert_eq!(overflow_bundle.summary.n_rays, 0);
        assert!(overflow_bundle.ray_coords_kpc.is_empty());

        // Narrow depth slab (0.25 * 2 * half = 0.5 * half) remains finite and runs
        let narrow_roi = RoiBox {
            x0_kpc: -10.0,
            y0_kpc: -10.0,
            x1_kpc: 10.0,
            y1_kpc: 10.0,
            depth_start_frac: 0.4,
            depth_end_frac: 0.65,
        };
        let narrow_bundle = cast_ion_bundle_from_snapshot(
            &huge_snap,
            &huge_index,
            &narrow_roi,
            2,
            IonId::OVI,
            13.5,
            &cfg,
        );
        assert_eq!(narrow_bundle.summary.n_rays, 4);
        assert_eq!(narrow_bundle.ray_coords_kpc.len(), 4);
    }

    /// A bundle uses the requested model and names it, so it can stand next to a spectrum cast
    /// with that model.
    #[test]
    fn bundle_uses_and_names_the_requested_ionization_model() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(4000, 7);
        snap.meta.redshift = 0.3;
        let index = SpatialIndex::build(&snap);
        let roi = RoiBox {
            x0_kpc: 10.0,
            y0_kpc: 10.0,
            x1_kpc: 30.0,
            y1_kpc: 30.0,
            depth_start_frac: 0.0,
            depth_end_frac: 1.0,
        };
        let cfg = SynthesisConfig::default();
        let cast = |model| {
            cast_ion_bundle_from_snapshot_with_model(&snap, &index, &roi, 2, IonId::OVI, 13.0, &cfg, model)
        };
        let (c17, c23) = (cast(IonizationModel::Cloudy17Fg11), cast(IonizationModel::Cloudy23Fg20));
        let plain = cast_ion_bundle_from_snapshot(&snap, &index, &roi, 2, IonId::OVI, 13.0, &cfg);
        assert_eq!((c17.model.as_str(), c23.model.as_str()), ("c17-fg11", "c23-fg20"));
        assert_eq!((&plain.model, &plain.ray_taus), (&c23.model, &c23.ray_taus));
        assert_eq!(c17.ray_log_ns.len(), 4);
        for (k, &log_n) in c17.ray_log_ns.iter().enumerate() {
            let [x, y] = c17.ray_coords_kpc[k];
            let center = snap.effective_center_kpc();
            let half = snap.effective_half_span_kpc(center);
            let ray = index.cast_ray(
                &snap,
                &RaySpec {
                    origin_kpc: [center[0] + x, center[1] + y, center[2] - half],
                    direction: [0.0, 0.0, 1.0],
                    length_kpc: 2.0 * half,
                    step_kpc: None,
                    num_samples: None,
                    redshift: Some(0.3),
                    hubble_flow: false,
                },
            );
            let lut = FixedRedshiftCloudyLut::new(0.3, IonizationModel::Cloudy17Fg11, &ALL_IONS);
            let want: f64 = ray
                .samples
                .iter()
                .map(|s| {
                    snap.cell_ion_densities(s.cell_index, 0.3, Some(&lut))[IonId::OVI.index()]
                        * s.dl_kpc
                        * 3.085677581491367e21
                })
                .sum();
            assert!((log_n - want.log10()).abs() < 1e-9, "ray {k}: {log_n} against {}", want.log10());
            assert!((log_n - c23.ray_log_ns[k]).abs() > 1e-4, "ray {k}: c17-fg11 equals c23-fg20");
        }
    }
}
