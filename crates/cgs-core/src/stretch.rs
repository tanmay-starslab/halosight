//! Pure-Rust IRAF/DS9 `ZScale`, Lupton `Asinh`, and $O(N)$ Robust Percentile Auto-Stretch.
//!
//! Strictly filters finite, non-empty voxels **before** fitting or quantile selection
//! (never replacing NaN/empty sky background with `0.0` before computing contrast limits).

use serde::{Deserialize, Serialize};
use std::cmp::Ordering;

pub const DEFAULT_ZSCALE_CONTRAST: f64 = 0.25;
pub const DEFAULT_ZSCALE_SAMPLES: usize = 1000;
pub const DEFAULT_ZSCALE_MAX_REJECT: f64 = 0.5;
pub const DEFAULT_ZSCALE_K_REJ: f64 = 2.5;
pub const DEFAULT_ASINH_SOFTEN: f64 = 0.1;
pub const DEFAULT_PERCENTILE_LO: f64 = 1.0;
pub const DEFAULT_PERCENTILE_HI: f64 = 99.5;

/// Auto-stretch transfer mode for 3D volume cubes and 2D projections.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum StretchMode {
    /// Fixed physical bounds from manifest / field metadata (fallback: finite min/max).
    #[default]
    Manifest,
    /// Strict finite `[min, max]` data bounds.
    MinMax,
    /// Classic IRAF/DS9 iterative sigma-clipped linear `ZScale` bounds `[z1, z2]`.
    ZScale,
    /// Lupton et al. (2004) `asinh` non-linear transfer function anchored on `ZScale` `[z1, z2]`.
    Asinh,
    /// $O(N)$ `select_nth_unstable_by` robust percentile stretch (`[1.0, 99.5]` default).
    Percentile,
}

impl StretchMode {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "manifest" | "fixed" | "default" => Some(Self::Manifest),
            "minmax" | "min-max" | "linear" => Some(Self::MinMax),
            "zscale" | "ds9" | "iraf" => Some(Self::ZScale),
            "asinh" | "lupton" => Some(Self::Asinh),
            "percentile" | "pct" | "robust" => Some(Self::Percentile),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Manifest => "manifest",
            Self::MinMax => "minmax",
            Self::ZScale => "zscale",
            Self::Asinh => "asinh",
            Self::Percentile => "percentile",
        }
    }
}

/// Extract finite, non-empty voxel values (ignoring `NaN`, `±Inf`, and optional sentinel floor).
#[inline]
pub fn collect_finite_voxels(data: &[f32]) -> Vec<f32> {
    let mut out = Vec::with_capacity(data.len().min(4096));
    for &v in data {
        if v.is_finite() {
            out.push(v);
        }
    }
    out
}

/// Compute strict finite `[min, max]` over `data`, excluding all `NaN` / `±Inf` voxels.
pub fn minmax_limits(data: &[f32]) -> (f32, f32) {
    let mut lo = f32::INFINITY;
    let mut hi = f32::NEG_INFINITY;
    for &v in data {
        if v.is_finite() {
            if v < lo {
                lo = v;
            }
            if v > hi {
                hi = v;
            }
        }
    }
    if !lo.is_finite() || !hi.is_finite() {
        (0.0, 1.0)
    } else if (hi - lo).abs() < 1e-6 {
        (lo, lo + 1.0)
    } else {
        (lo, hi)
    }
}

/// Classic IRAF/DS9 `ZScale` interval estimator with iterative sigma-clipped linear fitting.
///
/// Strictly filters finite, non-empty voxels **before** subsampling and sorting, preventing
/// empty background padding from distorting the fitted slope or median.
///
/// Parameters:
/// - `contrast`: DS9 contrast divisor (`0.25` default; smaller -> wider dynamic range).
/// - `n_samples`: maximum uniformly strided finite samples (`1000` default).
/// - `max_reject`: maximum fraction of samples allowed to be rejected (`0.5` default).
/// - `k_rej`: sigma-clipping threshold (`2.5` default).
pub fn zscale_limits(
    data: &[f32],
    contrast: f64,
    n_samples: usize,
    max_reject: f64,
    k_rej: f64,
) -> (f32, f32) {
    let finite = collect_finite_voxels(data);
    if finite.is_empty() {
        return (0.0, 1.0);
    }
    if finite.len() == 1 {
        let v = finite[0];
        return (v, v + 1.0);
    }

    let max_n = n_samples.max(16);
    let mut samples: Vec<f32> = if finite.len() <= max_n {
        finite
    } else {
        let mut sub = Vec::with_capacity(max_n);
        let step = (finite.len() as f64) / (max_n as f64);
        for k in 0..max_n {
            let idx = ((k as f64) * step).floor() as usize;
            sub.push(finite[idx.min(finite.len() - 1)]);
        }
        sub
    };

    samples.sort_unstable_by(f32::total_cmp);
    let npix = samples.len();
    let zmin_data = samples[0] as f64;
    let zmax_data = samples[npix - 1] as f64;
    if (zmax_data - zmin_data).abs() < 1e-12 {
        return (zmin_data as f32, (zmin_data + 1.0) as f32);
    }

    let midpoint = npix / 2;
    let median = if npix % 2 == 1 {
        samples[midpoint] as f64
    } else {
        0.5 * (samples[midpoint - 1] as f64 + samples[midpoint] as f64)
    };

    let min_pix = 5usize.max(((npix as f64) * (1.0 - max_reject.clamp(0.0, 0.95))).round() as usize);
    let x_mid = midpoint as f64;
    let k_thresh = k_rej.max(0.5);
    let mut active = vec![true; npix];
    let mut slope = 0.0_f64;
    let mut fit_ok = false;

    for _iter in 0..5 {
        let mut count = 0usize;
        let mut sum_x = 0.0_f64;
        let mut sum_y = 0.0_f64;
        for (i, &val) in samples.iter().enumerate() {
            if !active[i] {
                continue;
            }
            let x = (i as f64) - x_mid;
            let y = val as f64;
            sum_x += x;
            sum_y += y;
            count += 1;
        }
        if count < min_pix {
            fit_ok = false;
            break;
        }

        let n_f = count as f64;
        let mean_x = sum_x / n_f;
        let mean_y = sum_y / n_f;

        let mut sxx = 0.0_f64;
        let mut sxy = 0.0_f64;
        for (i, &val) in samples.iter().enumerate() {
            if !active[i] {
                continue;
            }
            let dx = ((i as f64) - x_mid) - mean_x;
            let dy = (val as f64) - mean_y;
            sxx += dx * dx;
            sxy += dx * dy;
        }
        if sxx <= 1e-12 {
            fit_ok = false;
            break;
        }

        let b = sxy / sxx;
        let a = mean_y - b * mean_x;
        slope = b;
        fit_ok = true;

        let mut rss = 0.0_f64;
        for (i, &val) in samples.iter().enumerate() {
            if !active[i] {
                continue;
            }
            let x = (i as f64) - x_mid;
            let resid = (val as f64) - (a + b * x);
            rss += resid * resid;
        }
        let sigma = (rss / n_f).sqrt();
        if !sigma.is_finite() || sigma <= 1e-12 {
            break;
        }

        let cut = k_thresh * sigma;
        let mut rejected_now = 0usize;
        for (i, &val) in samples.iter().enumerate() {
            if !active[i] {
                continue;
            }
            let x = (i as f64) - x_mid;
            let resid = ((val as f64) - (a + b * x)).abs();
            if resid > cut {
                active[i] = false;
                rejected_now += 1;
            }
        }
        if rejected_now == 0 {
            break;
        }
    }

    if !fit_ok || !slope.is_finite() || slope <= 0.0 {
        return (zmin_data as f32, zmax_data as f32);
    }

    let c = contrast.clamp(1e-3, 10.0);
    let adj_slope = slope / c;
    let z1 = (median - adj_slope * (midpoint as f64)).max(zmin_data);
    let z2 = (median + adj_slope * ((npix - 1 - midpoint) as f64)).min(zmax_data);

    if !z1.is_finite() || !z2.is_finite() || (z2 - z1) < 1e-6 {
        (zmin_data as f32, zmax_data as f32)
    } else {
        (z1 as f32, z2 as f32)
    }
}

/// $O(N)$ robust percentile limits using `slice::select_nth_unstable_by` on strictly finite voxels.
pub fn percentile_limits(data: &[f32], lo_pct: f64, hi_pct: f64) -> (f32, f32) {
    let mut finite = collect_finite_voxels(data);
    if finite.is_empty() {
        return (0.0, 1.0);
    }
    if finite.len() == 1 {
        let v = finite[0];
        return (v, v + 1.0);
    }

    let p_lo = lo_pct.clamp(0.0, 100.0);
    let p_hi = hi_pct.clamp(p_lo, 100.0);
    let last = finite.len() - 1;
    let idx_lo = ((p_lo / 100.0) * (last as f64)).round() as usize;
    let idx_hi = ((p_hi / 100.0) * (last as f64)).round() as usize;
    let idx_lo = idx_lo.min(last);
    let idx_hi = idx_hi.min(last);

    let cmp = |a: &f32, b: &f32| a.partial_cmp(b).unwrap_or(Ordering::Equal);
    let (_, &mut z1, right) = finite.select_nth_unstable_by(idx_lo, cmp);
    let z2 = if idx_hi <= idx_lo {
        z1
    } else {
        let rel_hi = idx_hi - idx_lo - 1;
        let (_, &mut hi_val, _) = right.select_nth_unstable_by(rel_hi, cmp);
        hi_val
    };

    if (z2 - z1).abs() < 1e-6 {
        minmax_limits(&finite)
    } else {
        (z1, z2)
    }
}

/// Lupton et al. (2004) normalized `asinh` stretch mapping `[z1, z2] -> [0.0, 1.0]`.
///
/// `soften` controls the linear-to-logarithmic transition scale (`0.1` default; smaller ->
/// stronger faint-structure amplification).
#[inline]
pub fn asinh_stretch(x: f64, z1: f64, z2: f64, soften: f64) -> f64 {
    if !x.is_finite() || !z1.is_finite() || !z2.is_finite() {
        return 0.0;
    }
    let span = (z2 - z1).max(1e-12);
    let u = ((x - z1) / span).clamp(0.0, 1.0);
    let s = soften.clamp(1e-6, 1e3);
    let denom = (1.0 / s).asinh();
    if denom <= 1e-12 {
        return u;
    }
    ((u / s).asinh() / denom).clamp(0.0, 1.0)
}

/// Resolve `[z1, z2]` display/quantization limits for a requested [`StretchMode`].
pub fn compute_stretch_limits(
    data: &[f32],
    mode: StretchMode,
    manifest_bounds: Option<(f32, f32)>,
) -> (f32, f32) {
    match mode {
        StretchMode::Manifest => manifest_bounds.unwrap_or_else(|| minmax_limits(data)),
        StretchMode::MinMax => minmax_limits(data),
        StretchMode::ZScale | StretchMode::Asinh => zscale_limits(
            data,
            DEFAULT_ZSCALE_CONTRAST,
            DEFAULT_ZSCALE_SAMPLES,
            DEFAULT_ZSCALE_MAX_REJECT,
            DEFAULT_ZSCALE_K_REJ,
        ),
        StretchMode::Percentile => {
            percentile_limits(data, DEFAULT_PERCENTILE_LO, DEFAULT_PERCENTILE_HI)
        }
    }
}

/// Quantize a `f32` volume/image slice to `u8` under `mode` and `[z1, z2]`.
///
/// When `reserve_zero_empty` is `true`, non-finite voxels map strictly to `0` (`raymarch.js`
/// empty sentinel) and finite voxels map onto `1..=255`.
pub fn quantize_with_stretch(
    data: &[f32],
    mode: StretchMode,
    z1: f32,
    z2: f32,
    reserve_zero_empty: bool,
) -> Vec<u8> {
    let span = ((z2 - z1) as f64).max(1e-12);
    let use_asinh = mode == StretchMode::Asinh;
    let z1_f64 = z1 as f64;
    let z2_f64 = z2 as f64;

    data.iter()
        .map(|&v| {
            if !v.is_finite() {
                return 0u8;
            }
            let t = if use_asinh {
                asinh_stretch(v as f64, z1_f64, z2_f64, DEFAULT_ASINH_SOFTEN)
            } else {
                (((v as f64) - z1_f64) / span).clamp(0.0, 1.0)
            };
            if reserve_zero_empty {
                (1.0 + t * 254.0).round().clamp(1.0, 255.0) as u8
            } else {
                (t * 255.0).round().clamp(0.0, 255.0) as u8
            }
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_zscale_ignores_nan_and_outliers() {
        // Synthetic distribution: Gaussian-like core around -3.0 ± 0.4 + 2% bright outliers + 30% NaN sky
        let mut data = Vec::with_capacity(4000);
        for i in 0..1200 {
            data.push(if i % 2 == 0 {
                f32::NAN
            } else {
                f32::NEG_INFINITY
            });
        }
        // Core signal linearly spanning [-3.6, -2.4]
        for i in 0..2720 {
            let frac = (i as f32) / 2719.0;
            data.push(-3.6 + 1.2 * frac);
        }
        // Extreme bright outliers (e.g. dense starburst core / cosmic ray spikes)
        for i in 0..80 {
            data.push(2.0 + (i as f32) * 0.1);
        }

        let (z1, z2) = zscale_limits(
            &data,
            DEFAULT_ZSCALE_CONTRAST,
            DEFAULT_ZSCALE_SAMPLES,
            DEFAULT_ZSCALE_MAX_REJECT,
            DEFAULT_ZSCALE_K_REJ,
        );
        // ZScale must NOT be dragged up to 9.9 by the 2% bright outliers or dragged to 0.0 by NaNs
        assert!(
            (-3.65..=-2.9).contains(&z1),
            "z1 should stay near lower core bound, got {z1}"
        );
        assert!(
            (-2.9..=0.5).contains(&z2),
            "z2 should reject extreme +10 outliers and stay near core, got {z2}"
        );
        assert!(z2 > z1, "z2 must exceed z1: z1={z1}, z2={z2}");
    }

    #[test]
    fn test_zscale_bimodal_with_nan_padding() {
        // Bimodal CGM phase (cool clump + warm halo) heavily padded with NaNs
        let mut data = vec![f32::NAN; 5000];
        for i in 0..1500 {
            data.push(4.0 + 0.25 * ((i as f32) / 1499.0));
        }
        for i in 0..1500 {
            data.push(5.8 + 0.35 * ((i as f32) / 1499.0));
        }
        let (z1, z2) = zscale_limits(&data, 0.25, 1000, 0.5, 2.5);
        assert!((3.9..=4.5).contains(&z1), "bimodal z1 unexpected: {z1}");
        assert!((5.5..=6.2).contains(&z2), "bimodal z2 unexpected: {z2}");
    }

    #[test]
    fn test_percentile_limits_o_n_exact() {
        let mut vals: Vec<f32> = (0..=1000).map(|i| i as f32).collect();
        vals.push(f32::NAN);
        vals.push(f32::INFINITY);
        vals.push(f32::NEG_INFINITY);
        // Reverse so input is unsorted
        vals.reverse();

        let (p1, p99) = percentile_limits(&vals, 1.0, 99.0);
        assert!((p1 - 10.0).abs() <= 1.0, "expected p1 ~ 10, got {p1}");
        assert!((p99 - 990.0).abs() <= 1.0, "expected p99 ~ 990, got {p99}");
    }

    #[test]
    fn test_asinh_stretch_monotonic_and_faint_boost() {
        let z1 = 0.0;
        let z2 = 100.0;
        let a0 = asinh_stretch(0.0, z1, z2, 0.1);
        let a10 = asinh_stretch(10.0, z1, z2, 0.1);
        let a50 = asinh_stretch(50.0, z1, z2, 0.1);
        let a100 = asinh_stretch(100.0, z1, z2, 0.1);

        assert!((a0 - 0.0).abs() < 1e-12);
        assert!((a100 - 1.0).abs() < 1e-12);
        assert!(a10 > 0.10, "asinh must boost faint 10% level above linear 0.10, got {a10}");
        assert!(a10 < a50 && a50 < a100, "asinh must be strictly monotonic");
        assert_eq!(asinh_stretch(f64::NAN, z1, z2, 0.1), 0.0);
    }

    #[test]
    fn test_quantize_with_stretch_preserves_zero_empty() {
        let data = [f32::NAN, f32::NEG_INFINITY, -4.0, -2.0, 0.0];
        let q = quantize_with_stretch(&data, StretchMode::Asinh, -4.0, 0.0, true);
        assert_eq!(q[0], 0);
        assert_eq!(q[1], 0);
        assert_eq!(q[2], 1);
        assert!(q[3] > 128, "asinh midpoint should exceed linear midpoint: {}", q[3]);
        assert_eq!(q[4], 255);
    }
}
