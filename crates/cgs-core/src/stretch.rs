//! Pure-Rust IRAF/DS9 `ZScale`, Lupton `Asinh`, and $O(N)$ Robust Percentile Auto-Stretch.
//!
//! Strictly filters finite, non-empty voxels **before** fitting or quantile selection
//! (never replacing NaN/empty sky background with `0.0` before computing contrast limits).

use serde::{Deserialize, Serialize};

pub const DEFAULT_ZSCALE_CONTRAST: f64 = 0.25;
pub const DEFAULT_ZSCALE_SAMPLES: usize = 1000;
pub const DEFAULT_ZSCALE_MAX_REJECT: f64 = 0.5;
pub const DEFAULT_ZSCALE_K_REJ: f64 = 2.5;
pub const DEFAULT_ASINH_SOFTEN: f64 = 0.1;
pub const DEFAULT_LOG_ALPHA: f64 = 1000.0;
pub const DEFAULT_PERCENTILE_LO: f64 = 1.0;
pub const DEFAULT_PERCENTILE_HI: f64 = 99.5;
pub const DEFAULT_CONTRAST: f64 = 1.0;
pub const DEFAULT_BIAS: f64 = 0.5;
const MIN_SPAN_F32: f32 = 1e-38;
const MIN_SPAN_F64: f64 = 1e-300;

/// Auto-stretch transfer mode for 3D volume cubes and 2D projections.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "lowercase")]
pub enum StretchMode {
    /// Fixed physical bounds from manifest / field metadata (fallback: finite min/max).
    #[default]
    Manifest,
    /// Strict finite `[min, max]` data bounds (linear transfer).
    MinMax,
    /// Logarithmic transfer function `ln(1 + a*u) / ln(1 + a)` over `[z1, z2]`.
    Log,
    /// Square-root transfer function `sqrt(u)` over `[z1, z2]`.
    Sqrt,
    /// Classic IRAF/DS9 iterative sigma-clipped linear `ZScale` bounds `[z1, z2]`.
    ZScale,
    /// Lupton et al. (2004) `asinh` non-linear transfer function anchored on `ZScale` `[z1, z2]`.
    Asinh,
    /// $O(N)$ `select_nth_unstable_by` robust percentile stretch (`[1.0, 99.5]` default).
    Percentile,
    /// Empirical CDF histogram equalization over finite pixels in `[z1, z2]`.
    #[serde(alias = "hist_eq", alias = "histeq", alias = "hist-eq")]
    HistogramEqualization,
}

impl StretchMode {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "manifest" | "fixed" | "default" => Some(Self::Manifest),
            "minmax" | "min-max" | "linear" => Some(Self::MinMax),
            "log" | "logarithmic" => Some(Self::Log),
            "sqrt" | "square-root" | "square_root" => Some(Self::Sqrt),
            "zscale" | "ds9" | "iraf" => Some(Self::ZScale),
            "asinh" | "lupton" => Some(Self::Asinh),
            "percentile" | "pct" | "robust" => Some(Self::Percentile),
            "hist_eq" | "histeq" | "hist-eq" | "histogram_equalization"
            | "histogramequalization" | "equalize" => Some(Self::HistogramEqualization),
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Manifest => "manifest",
            Self::MinMax => "minmax",
            Self::Log => "log",
            Self::Sqrt => "sqrt",
            Self::ZScale => "zscale",
            Self::Asinh => "asinh",
            Self::Percentile => "percentile",
            Self::HistogramEqualization => "hist_eq",
        }
    }
}

/// Extract finite, non-empty voxel values (ignoring `NaN`, `±Inf`, and optional sentinel floor).
#[inline]
pub fn collect_finite_voxels(data: &[f32]) -> Vec<f32> {
    // Size from the exact finite count so sparse NaN/Inf-padded astronomical volumes
    // avoid over-allocating while dense volumes still perform a single allocation.
    let finite_count = data.iter().filter(|v| v.is_finite()).count();
    let mut out = Vec::with_capacity(finite_count);
    for &v in data {
        if v.is_finite() {
            out.push(v);
        }
    }
    out
}

/// Expand a degenerate finite `f32` anchor into a strictly ordered finite pair `(lo, hi)` with
/// `hi > lo`, preserving `(v, v + 1.0)` when `f32` precision allows and shifting relatively for
/// large magnitudes where `v + 1.0 == v` or overflows.
#[inline]
fn non_degenerate_pair_f32(v: f32) -> (f32, f32) {
    let hi = v + 1.0;
    if hi.is_finite() && hi > v {
        return (v, hi);
    }
    let step = v.abs() * 1.0e-6;
    let hi_rel = v + step;
    if hi_rel.is_finite() && hi_rel > v {
        return (v, hi_rel);
    }
    if v > 0.0 {
        let lo_rel = v * (1.0 - 1.0e-6);
        if lo_rel.is_finite() && lo_rel < v {
            (lo_rel, v)
        } else {
            (0.0, v)
        }
    } else {
        let hi_shrunk = v * (1.0 - 1.0e-6);
        if hi_shrunk.is_finite() && hi_shrunk > v {
            (v, hi_shrunk)
        } else {
            (v, 0.0)
        }
    }
}

/// Normalize finite `x` onto `[0.0, 1.0]` relative to finite `[z1, z2]`, rescaling by `0.5`
/// when `z2 - z1` overflows `f64`.
#[inline]
fn normalized_u(x: f64, z1: f64, z2: f64) -> f64 {
    if x <= z1 {
        return 0.0;
    }
    if z2 <= z1 || x >= z2 {
        return 1.0;
    }
    let span = z2 - z1;
    if span.is_finite() {
        ((x - z1) / span.max(MIN_SPAN_F64)).clamp(0.0, 1.0)
    } else {
        let half_span = (z2 * 0.5) - (z1 * 0.5);
        if half_span.is_finite() && half_span > 0.0 {
            (((x * 0.5) - (z1 * 0.5)) / half_span).clamp(0.0, 1.0)
        } else {
            0.0
        }
    }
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
    } else if (hi - lo).abs() < MIN_SPAN_F32 {
        non_degenerate_pair_f32(lo)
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
        return non_degenerate_pair_f32(finite[0]);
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
    if (zmax_data - zmin_data).abs() < MIN_SPAN_F32 as f64 {
        return non_degenerate_pair_f32(zmin_data as f32);
    }

    let midpoint = npix / 2;
    let median = if npix % 2 == 1 {
        samples[midpoint] as f64
    } else {
        0.5 * (samples[midpoint - 1] as f64 + samples[midpoint] as f64)
    };

    let max_rej = if max_reject.is_finite() {
        max_reject.clamp(0.0, 0.95)
    } else {
        DEFAULT_ZSCALE_MAX_REJECT
    };
    let min_pix = 5usize.max(((npix as f64) * (1.0 - max_rej)).round() as usize);
    let x_mid = midpoint as f64;
    let k_thresh = if k_rej.is_finite() {
        k_rej.max(0.5)
    } else {
        DEFAULT_ZSCALE_K_REJ
    };
    // Compact active (x, y) buffer eliminates repeated index->f64 conversion and bool mask branching.
    let mut active_pts: Vec<(f64, f64)> = samples
        .iter()
        .enumerate()
        .map(|(i, &val)| ((i as f64) - x_mid, val as f64))
        .collect();
    let mut slope = 0.0_f64;
    let mut fit_ok = false;

    for _iter in 0..5 {
        let count = active_pts.len();
        if count < min_pix {
            fit_ok = false;
            break;
        }

        let mut sum_x = 0.0_f64;
        let mut sum_y = 0.0_f64;
        for &(x, y) in &active_pts {
            sum_x += x;
            sum_y += y;
        }

        let inv_n = 1.0 / (count as f64);
        let mean_x = sum_x * inv_n;
        let mean_y = sum_y * inv_n;

        let mut sxx = 0.0_f64;
        let mut sxy = 0.0_f64;
        for &(x, y) in &active_pts {
            let dx = x - mean_x;
            let dy = y - mean_y;
            sxx += dx * dx;
            sxy += dx * dy;
        }
        if !sxx.is_finite() || sxx <= 1e-12 {
            fit_ok = false;
            break;
        }

        let b = sxy / sxx;
        let a = mean_y - b * mean_x;
        if !b.is_finite() || !a.is_finite() {
            fit_ok = false;
            break;
        }
        slope = b;
        fit_ok = true;

        let mut rss = 0.0_f64;
        for &(x, y) in &active_pts {
            let resid = y - (a + b * x);
            rss += resid * resid;
        }
        let sigma = (rss * inv_n).sqrt();
        if !sigma.is_finite() || sigma <= MIN_SPAN_F64 {
            break;
        }

        let cut = k_thresh * sigma;
        let prev_len = active_pts.len();
        active_pts.retain(|&(x, y)| (y - (a + b * x)).abs() <= cut);
        if active_pts.len() == prev_len {
            break;
        }
    }

    if !fit_ok || !slope.is_finite() || slope <= 0.0 {
        return (zmin_data as f32, zmax_data as f32);
    }

    let c = if contrast.is_finite() {
        contrast.clamp(1e-3, 10.0)
    } else {
        DEFAULT_ZSCALE_CONTRAST
    };
    let adj_slope = slope / c;
    let z1 = (median - adj_slope * (midpoint as f64)).max(zmin_data);
    let z2 = (median + adj_slope * ((npix - 1 - midpoint) as f64)).min(zmax_data);

    let fallback = {
        let zmin_f32 = zmin_data as f32;
        let zmax_f32 = zmax_data as f32;
        if zmin_f32.is_finite() && zmax_f32.is_finite() && (zmax_f32 - zmin_f32) >= MIN_SPAN_F32 {
            (zmin_f32, zmax_f32)
        } else {
            non_degenerate_pair_f32(zmin_f32)
        }
    };
    if !z1.is_finite() || !z2.is_finite() || (z2 - z1) < MIN_SPAN_F32 as f64 {
        fallback
    } else {
        let z1_f32 = z1 as f32;
        let z2_f32 = z2 as f32;
        if !z1_f32.is_finite() || !z2_f32.is_finite() || (z2_f32 - z1_f32) < MIN_SPAN_F32 {
            fallback
        } else {
            (z1_f32, z2_f32)
        }
    }
}

/// $O(N)$ robust percentile limits using `slice::select_nth_unstable_by` on strictly finite voxels.
pub fn percentile_limits(data: &[f32], lo_pct: f64, hi_pct: f64) -> (f32, f32) {
    let mut finite = collect_finite_voxels(data);
    if finite.is_empty() {
        return (0.0, 1.0);
    }
    if finite.len() == 1 {
        return non_degenerate_pair_f32(finite[0]);
    }

    let p_lo = if lo_pct.is_finite() {
        lo_pct.clamp(0.0, 100.0)
    } else {
        0.0
    };
    let p_hi = if hi_pct.is_finite() {
        hi_pct.clamp(p_lo, 100.0)
    } else {
        100.0
    };
    let last = finite.len() - 1;
    let idx_lo = ((p_lo / 100.0) * (last as f64)).round() as usize;
    let idx_hi = ((p_hi / 100.0) * (last as f64)).round() as usize;
    let idx_lo = idx_lo.min(last);
    let idx_hi = idx_hi.min(last);

    let (_, &mut z1, right) = finite.select_nth_unstable_by(idx_lo, f32::total_cmp);
    let z2 = if idx_hi <= idx_lo {
        z1
    } else {
        let rel_hi = idx_hi - idx_lo - 1;
        let (_, &mut hi_val, _) = right.select_nth_unstable_by(rel_hi, f32::total_cmp);
        hi_val
    };

    if (z2 - z1).abs() < MIN_SPAN_F32 {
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
    let u = normalized_u(x, z1, z2);
    let s = if soften.is_finite() {
        soften.clamp(1e-6, 1e3)
    } else {
        DEFAULT_ASINH_SOFTEN
    };
    let denom = (1.0 / s).asinh();
    if !denom.is_finite() || denom <= 1e-12 {
        return u;
    }
    let scaled = (u / s).asinh() / denom;
    if scaled.is_finite() {
        scaled.clamp(0.0, 1.0)
    } else {
        u
    }
}

/// Logarithmic stretch mapping `[z1, z2] -> [0.0, 1.0]` via `ln(1 + a*u) / ln(1 + a)`.
#[inline]
pub fn log_stretch(x: f64, z1: f64, z2: f64, alpha: f64) -> f64 {
    if !x.is_finite() || !z1.is_finite() || !z2.is_finite() {
        return 0.0;
    }
    let u = normalized_u(x, z1, z2);
    let a = if alpha.is_finite() {
        alpha.clamp(1.0, 1e6)
    } else {
        DEFAULT_LOG_ALPHA
    };
    let num_arg = 1.0 + a * u;
    let den_arg = 1.0 + a;
    if !num_arg.is_finite() || num_arg <= 0.0 || !den_arg.is_finite() || den_arg <= 1.0 {
        return u;
    }
    let denom = den_arg.ln();
    if !denom.is_finite() || denom <= 0.0 {
        return u;
    }
    (num_arg.ln() / denom).clamp(0.0, 1.0)
}

/// Square-root stretch mapping `[z1, z2] -> [0.0, 1.0]`.
#[inline]
pub fn sqrt_stretch(x: f64, z1: f64, z2: f64) -> f64 {
    if !x.is_finite() || !z1.is_finite() || !z2.is_finite() {
        return 0.0;
    }
    let u = normalized_u(x, z1, z2);
    u.sqrt().clamp(0.0, 1.0)
}

/// DS9/CARTA contrast and bias transfer function applied to a stretched `[0.0, 1.0]` value.
///
/// Default identity parameters are `contrast = 1.0`, `bias = 0.5`.
#[inline]
pub fn apply_contrast_bias(t: f64, contrast: f64, bias: f64) -> f64 {
    if !t.is_finite() {
        return 0.0;
    }
    let c = if contrast.is_finite() {
        contrast.clamp(0.05, 10.0)
    } else {
        DEFAULT_CONTRAST
    };
    let b = if bias.is_finite() {
        bias.clamp(0.0, 1.0)
    } else {
        DEFAULT_BIAS
    };
    ((t - b) * c + 0.5).clamp(0.0, 1.0)
}

/// Exact rank-order empirical CDF histogram equalization over finite pixels in `data`,
/// mapping onto `[0.0, 1.0]` with tie averaging.
///
/// Works cleanly across arbitrary multi-decade astrophysical dynamic ranges (unlike fixed linear
/// histogram bins which collapse faint tails into bin 0). Non-finite voxels map to `0.0`.
pub fn histogram_equalize(data: &[f32], z1: f32, z2: f32) -> Vec<f64> {
    let mut indexed: Vec<(f32, usize)> = Vec::with_capacity(data.len());
    let lo = z1.min(z2);
    let hi = z1.max(z2);
    let clamp_bounds = lo.is_finite() && hi.is_finite() && hi > lo;
    if clamp_bounds {
        for (i, &v) in data.iter().enumerate() {
            if v.is_finite() {
                indexed.push((v.clamp(lo, hi), i));
            }
        }
    } else {
        for (i, &v) in data.iter().enumerate() {
            if v.is_finite() {
                indexed.push((v, i));
            }
        }
    }

    let mut out = vec![0.0_f64; data.len()];
    let n = indexed.len();
    if n == 0 {
        return out;
    }
    if n == 1 {
        out[indexed[0].1] = 1.0;
        return out;
    }

    indexed.sort_unstable_by(|a, b| a.0.total_cmp(&b.0));
    let inv_denom = 1.0 / ((n - 1) as f64);
    let mut i = 0usize;
    while i < n {
        let mut j = i + 1;
        while j < n && indexed[j].0 == indexed[i].0 {
            j += 1;
        }
        let avg_rank = 0.5 * ((i + j - 1) as f64);
        let eq_val = (avg_rank * inv_denom).clamp(0.0, 1.0);
        for &(_, orig_idx) in &indexed[i..j] {
            out[orig_idx] = eq_val;
        }
        i = j;
    }
    out
}

/// Resolve `[z1, z2]` display/quantization limits for a requested [`StretchMode`].
pub fn compute_stretch_limits(
    data: &[f32],
    mode: StretchMode,
    manifest_bounds: Option<(f32, f32)>,
) -> (f32, f32) {
    match mode {
        StretchMode::Manifest => match manifest_bounds {
            Some((lo, hi)) if lo.is_finite() && hi.is_finite() && (hi - lo) >= MIN_SPAN_F32 => {
                (lo, hi)
            }
            Some((lo, hi)) if lo.is_finite() && hi.is_finite() && hi >= lo => {
                non_degenerate_pair_f32(lo)
            }
            _ => minmax_limits(data),
        },
        StretchMode::MinMax | StretchMode::Log | StretchMode::Sqrt | StretchMode::HistogramEqualization => {
            minmax_limits(data)
        }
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

/// Quantize a `f32` volume/image slice to `u8` under `mode`, `[z1, z2]`, and DS9 `contrast`/`bias`.
pub fn quantize_with_stretch_and_transfer(
    data: &[f32],
    mode: StretchMode,
    z1: f32,
    z2: f32,
    contrast: f64,
    bias: f64,
    reserve_zero_empty: bool,
) -> Vec<u8> {
    let z1_f64 = z1 as f64;
    let z2_f64 = z2 as f64;
    let bounds_finite = z1_f64.is_finite() && z2_f64.is_finite();
    let inv_span = 1.0 / (z2_f64 - z1_f64).max(MIN_SPAN_F64);
    // Hoist contrast/bias clamping and quantization scaling out of the per-voxel loop.
    let c = if contrast.is_finite() {
        contrast.clamp(0.05, 10.0)
    } else {
        DEFAULT_CONTRAST
    };
    let b = if bias.is_finite() {
        bias.clamp(0.0, 1.0)
    } else {
        DEFAULT_BIAS
    };
    let (offset, scale, lo_u8) = if reserve_zero_empty {
        (1.0_f64, 254.0_f64, 1.0_f64)
    } else {
        (0.0_f64, 255.0_f64, 0.0_f64)
    };
    let to_u8 = |base: f64| -> u8 {
        let t = if base.is_finite() {
            ((base - b) * c + 0.5).clamp(0.0, 1.0)
        } else {
            0.0
        };
        (offset + t * scale).round().clamp(lo_u8, 255.0) as u8
    };

    let mut out = Vec::with_capacity(data.len());
    match mode {
        StretchMode::Asinh => {
            if !bounds_finite {
                let q0 = to_u8(0.0);
                for &v in data {
                    out.push(if v.is_finite() { q0 } else { 0u8 });
                }
            } else {
                let inv_s = 1.0 / DEFAULT_ASINH_SOFTEN.clamp(1e-6, 1e3);
                let denom = inv_s.asinh();
                if denom <= 1e-12 {
                    for &v in data {
                        if !v.is_finite() {
                            out.push(0u8);
                        } else {
                            let u = (((v as f64) - z1_f64) * inv_span).clamp(0.0, 1.0);
                            out.push(to_u8(u));
                        }
                    }
                } else {
                    let inv_denom = 1.0 / denom;
                    for &v in data {
                        if !v.is_finite() {
                            out.push(0u8);
                        } else {
                            let u = (((v as f64) - z1_f64) * inv_span).clamp(0.0, 1.0);
                            let base = ((u * inv_s).asinh() * inv_denom).clamp(0.0, 1.0);
                            out.push(to_u8(base));
                        }
                    }
                }
            }
        }
        StretchMode::Log => {
            if !bounds_finite {
                let q0 = to_u8(0.0);
                for &v in data {
                    out.push(if v.is_finite() { q0 } else { 0u8 });
                }
            } else {
                let a = DEFAULT_LOG_ALPHA.clamp(1.0, 1e6);
                let inv_ln_1p_a = 1.0 / (1.0 + a).ln();
                for &v in data {
                    if !v.is_finite() {
                        out.push(0u8);
                    } else {
                        let u = (((v as f64) - z1_f64) * inv_span).clamp(0.0, 1.0);
                        let base = ((1.0 + a * u).ln() * inv_ln_1p_a).clamp(0.0, 1.0);
                        out.push(to_u8(base));
                    }
                }
            }
        }
        StretchMode::Sqrt => {
            if !bounds_finite {
                let q0 = to_u8(0.0);
                for &v in data {
                    out.push(if v.is_finite() { q0 } else { 0u8 });
                }
            } else {
                for &v in data {
                    if !v.is_finite() {
                        out.push(0u8);
                    } else {
                        let u = (((v as f64) - z1_f64) * inv_span).clamp(0.0, 1.0);
                        out.push(to_u8(u.sqrt().clamp(0.0, 1.0)));
                    }
                }
            }
        }
        StretchMode::HistogramEqualization => {
            let hist_vals = histogram_equalize(data, z1, z2);
            for (&v, &h) in data.iter().zip(hist_vals.iter()) {
                if !v.is_finite() {
                    out.push(0u8);
                } else {
                    out.push(to_u8(h));
                }
            }
        }
        StretchMode::Manifest
        | StretchMode::MinMax
        | StretchMode::ZScale
        | StretchMode::Percentile => {
            if !bounds_finite {
                let q0 = to_u8(0.0);
                for &v in data {
                    out.push(if v.is_finite() { q0 } else { 0u8 });
                }
            } else {
                let span = (z2_f64 - z1_f64).max(MIN_SPAN_F64);
                let inv_lin_span = 1.0 / span;
                for &v in data {
                    if !v.is_finite() {
                        out.push(0u8);
                    } else {
                        let base = (((v as f64) - z1_f64) * inv_lin_span).clamp(0.0, 1.0);
                        out.push(to_u8(base));
                    }
                }
            }
        }
    }
    out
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
    quantize_with_stretch_and_transfer(
        data,
        mode,
        z1,
        z2,
        DEFAULT_CONTRAST,
        DEFAULT_BIAS,
        reserve_zero_empty,
    )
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

    #[test]
    fn test_sqrt_log_hist_eq_and_contrast_bias_stretch() {
        assert!((sqrt_stretch(0.0, 0.0, 100.0) - 0.0).abs() < 1e-12);
        assert!((sqrt_stretch(25.0, 0.0, 100.0) - 0.5).abs() < 1e-12);
        assert!((sqrt_stretch(100.0, 0.0, 100.0) - 1.0).abs() < 1e-12);

        let l10 = log_stretch(10.0, 0.0, 100.0, DEFAULT_LOG_ALPHA);
        let l50 = log_stretch(50.0, 0.0, 100.0, DEFAULT_LOG_ALPHA);
        assert!(l10 > 0.5 && l10 < l50 && l50 < 1.0);

        // Contrast/bias identity at (1.0, 0.5)
        assert!((apply_contrast_bias(0.37, 1.0, 0.5) - 0.37).abs() < 1e-12);
        assert!((apply_contrast_bias(0.75, 2.0, 0.5) - 1.0).abs() < 1e-12);

        // Histogram equalization spreads a strongly skewed power-law distribution uniformly
        let skewed: Vec<f32> = (0..1000)
            .map(|i| {
                let u = (i as f32) / 999.0;
                u * u * u * 100.0
            })
            .collect();
        let eq = histogram_equalize(&skewed, 0.0, 100.0);
        // Median index (500) has raw value ~12.5 (12.5% of range) but equalized value ~0.50!
        assert!(
            (eq[500] - 0.5).abs() < 0.03,
            "hist-eq median should map near 0.5, got {}",
            eq[500]
        );
        assert!((eq[999] - 1.0).abs() < 1e-6);

        // Quantize with Sqrt and HistogramEqualization
        let q_sqrt = quantize_with_stretch(&skewed, StretchMode::Sqrt, 0.0, 100.0, false);
        assert_eq!(q_sqrt[0], 0);
        assert_eq!(q_sqrt[999], 255);
        assert!(q_sqrt[500] > 80 && q_sqrt[500] < 105);

        let q_eq = quantize_with_stretch(
            &skewed,
            StretchMode::HistogramEqualization,
            0.0,
            100.0,
            false,
        );
        assert!((q_eq[500] as i32 - 128).abs() <= 8);
    }

    #[test]
    fn test_percentile_limits_handles_nan_and_out_of_range_bounds() {
        let data = [1.0f32, 2.0, 3.0, 4.0, 5.0];
        for (lo, hi) in [
            (f64::NAN, 99.0),
            (1.0, f64::NAN),
            (f64::NAN, f64::NAN),
            (150.0, 50.0),
            (f64::INFINITY, f64::NEG_INFINITY),
        ] {
            let (z1, z2) = percentile_limits(&data, lo, hi);
            assert!(z1.is_finite() && z2.is_finite() && z1 <= z2);
        }
    }

    #[test]
    fn wave103d_stretch_hoisted_quantize_and_zscale_golden_parity() {
        // Deterministic multi-decade astronomical image with non-finite sentinels & bright outliers
        let mut data = Vec::with_capacity(2048);
        for i in 0..2048usize {
            if i % 97 == 0 {
                data.push(f32::NAN);
            } else if i % 131 == 0 {
                data.push(f32::INFINITY);
            } else {
                let u = (i as f64) / 2047.0;
                let base = 1.5 + 0.08 * ((i as f64) * 0.37).sin() + 40.0 * u.powi(4);
                let spike = if i % 173 == 0 { 250.0 } else { 0.0 };
                data.push((base + spike) as f32);
            }
        }
        let (z1, z2) = zscale_limits(&data, 0.25, 1000, 0.5, 2.5);
        assert!(z1.is_finite() && z2.is_finite() && z2 > z1);

        // Sparse NaN-padded volume must not reserve capacity for non-finite padding
        let mut sparse = vec![f32::NAN; 10_000];
        sparse[42] = 1.25;
        sparse[9_000] = -3.5;
        let finite = collect_finite_voxels(&sparse);
        assert_eq!(finite, vec![1.25, -3.5]);
        assert!(
            finite.capacity() <= 16,
            "sparse collect_finite_voxels over-allocated: cap={}",
            finite.capacity()
        );

        // Verify hoisted quantize_with_stretch_and_transfer matches per-pixel scalar reference identically
        let modes = [
            StretchMode::Asinh,
            StretchMode::Log,
            StretchMode::Sqrt,
            StretchMode::HistogramEqualization,
            StretchMode::MinMax,
            StretchMode::ZScale,
        ];
        let hist_ref = histogram_equalize(&data, z1, z2);
        for mode in modes {
            for &reserve_zero in &[false, true] {
                let got = quantize_with_stretch_and_transfer(
                    &data,
                    mode,
                    z1,
                    z2,
                    1.35,
                    0.42,
                    reserve_zero,
                );
                assert_eq!(got.len(), data.len());
                let span = ((z2 - z1) as f64).max(1e-12);
                for (idx, (&v, &q)) in data.iter().zip(got.iter()).enumerate() {
                    let expected = if !v.is_finite() {
                        0u8
                    } else {
                        let base = match mode {
                            StretchMode::Asinh => {
                                asinh_stretch(v as f64, z1 as f64, z2 as f64, DEFAULT_ASINH_SOFTEN)
                            }
                            StretchMode::Log => {
                                log_stretch(v as f64, z1 as f64, z2 as f64, DEFAULT_LOG_ALPHA)
                            }
                            StretchMode::Sqrt => sqrt_stretch(v as f64, z1 as f64, z2 as f64),
                            StretchMode::HistogramEqualization => hist_ref[idx],
                            _ => (((v as f64) - (z1 as f64)) / span).clamp(0.0, 1.0),
                        };
                        let t = apply_contrast_bias(base, 1.35, 0.42);
                        if reserve_zero {
                            (1.0 + t * 254.0).round().clamp(1.0, 255.0) as u8
                        } else {
                            (t * 255.0).round().clamp(0.0, 255.0) as u8
                        }
                    };
                    assert_eq!(
                        q, expected,
                        "stretch parity mismatch at idx={idx}, mode={mode:?}, reserve_zero={reserve_zero}"
                    );
                }
            }
        }
    }

    #[test]
    fn test_stretch_perf_batch46_golden_parity() {
        // Build deterministic multi-decade synthetic image with NaNs, ties, and bright outliers
        let mut data = Vec::with_capacity(2048);
        for i in 0..2048usize {
            if i % 17 == 0 {
                data.push(f32::NAN);
            } else if i % 53 == 0 {
                data.push(f32::NEG_INFINITY);
            } else if i % 97 == 0 {
                data.push(42.0 + (i % 7) as f32 * 3.5);
            } else if i % 11 == 0 {
                data.push(-2.5); // repeated tie value
            } else {
                let u = (i as f32) / 2047.0;
                data.push(-4.0 + 6.0 * u * u);
            }
        }

        // Reference unoptimized ZScale (bool active mask + explicit multi-pass)
        let ref_zscale = |vals: &[f32]| -> (f32, f32) {
            let finite = collect_finite_voxels(vals);
            let max_n = DEFAULT_ZSCALE_SAMPLES.max(16);
            let mut samples: Vec<f32> = if finite.len() <= max_n {
                finite
            } else {
                let step = (finite.len() as f64) / (max_n as f64);
                (0..max_n)
                    .map(|k| finite[((k as f64) * step).floor() as usize])
                    .collect()
            };
            samples.sort_unstable_by(f32::total_cmp);
            let npix = samples.len();
            let zmin_data = samples[0] as f64;
            let zmax_data = samples[npix - 1] as f64;
            let midpoint = npix / 2;
            let median = if npix % 2 == 1 {
                samples[midpoint] as f64
            } else {
                0.5 * (samples[midpoint - 1] as f64 + samples[midpoint] as f64)
            };
            let min_pix =
                5usize.max(((npix as f64) * (1.0 - DEFAULT_ZSCALE_MAX_REJECT)).round() as usize);
            let x_mid = midpoint as f64;
            let mut active = vec![true; npix];
            let mut slope = 0.0_f64;
            let mut fit_ok = false;
            for _ in 0..5 {
                let mut count = 0usize;
                let mut sx = 0.0;
                let mut sy = 0.0;
                for (i, &v) in samples.iter().enumerate() {
                    if active[i] {
                        sx += (i as f64) - x_mid;
                        sy += v as f64;
                        count += 1;
                    }
                }
                if count < min_pix {
                    fit_ok = false;
                    break;
                }
                let nf = count as f64;
                let mx = sx / nf;
                let my = sy / nf;
                let (mut sxx, mut sxy) = (0.0, 0.0);
                for (i, &v) in samples.iter().enumerate() {
                    if active[i] {
                        let dx = ((i as f64) - x_mid) - mx;
                        let dy = (v as f64) - my;
                        sxx += dx * dx;
                        sxy += dx * dy;
                    }
                }
                if sxx <= 1e-12 {
                    fit_ok = false;
                    break;
                }
                let b = sxy / sxx;
                let a = my - b * mx;
                slope = b;
                fit_ok = true;
                let mut rss = 0.0;
                for (i, &v) in samples.iter().enumerate() {
                    if active[i] {
                        let r = (v as f64) - (a + b * ((i as f64) - x_mid));
                        rss += r * r;
                    }
                }
                let sigma = (rss / nf).sqrt();
                if !sigma.is_finite() || sigma <= 1e-12 {
                    break;
                }
                let cut = DEFAULT_ZSCALE_K_REJ * sigma;
                let mut rej = 0usize;
                for (i, &v) in samples.iter().enumerate() {
                    if active[i] && ((v as f64) - (a + b * ((i as f64) - x_mid))).abs() > cut {
                        active[i] = false;
                        rej += 1;
                    }
                }
                if rej == 0 {
                    break;
                }
            }
            assert!(fit_ok && slope > 0.0);
            let adj = slope / DEFAULT_ZSCALE_CONTRAST;
            let z1 = (median - adj * (midpoint as f64)).max(zmin_data);
            let z2 = (median + adj * ((npix - 1 - midpoint) as f64)).min(zmax_data);
            (z1 as f32, z2 as f32)
        };

        let (z1_opt, z2_opt) = zscale_limits(
            &data,
            DEFAULT_ZSCALE_CONTRAST,
            DEFAULT_ZSCALE_SAMPLES,
            DEFAULT_ZSCALE_MAX_REJECT,
            DEFAULT_ZSCALE_K_REJ,
        );
        let (z1_ref, z2_ref) = ref_zscale(&data);
        assert!(
            ((z1_opt as f64) - (z1_ref as f64)).abs() <= 1e-12 * (z1_ref as f64).abs().max(1.0),
            "zscale z1 mismatch: opt={z1_opt}, ref={z1_ref}"
        );
        assert!(
            ((z2_opt as f64) - (z2_ref as f64)).abs() <= 1e-12 * (z2_ref as f64).abs().max(1.0),
            "zscale z2 mismatch: opt={z2_opt}, ref={z2_ref}"
        );

        // Reference per-pixel scalar quantizer across all modes
        let modes = [
            StretchMode::Manifest,
            StretchMode::MinMax,
            StretchMode::Log,
            StretchMode::Sqrt,
            StretchMode::ZScale,
            StretchMode::Asinh,
            StretchMode::Percentile,
            StretchMode::HistogramEqualization,
        ];
        let contrast = 1.45;
        let bias = 0.42;
        for &mode in &modes {
            for &reserve_zero in &[false, true] {
                let got = quantize_with_stretch_and_transfer(
                    &data,
                    mode,
                    z1_opt,
                    z2_opt,
                    contrast,
                    bias,
                    reserve_zero,
                );
                let hist = if mode == StretchMode::HistogramEqualization {
                    Some(histogram_equalize(&data, z1_opt, z2_opt))
                } else {
                    None
                };
                let span = ((z2_opt - z1_opt) as f64).max(1e-12);
                let expected: Vec<u8> = data
                    .iter()
                    .enumerate()
                    .map(|(idx, &v)| {
                        if !v.is_finite() {
                            return 0u8;
                        }
                        let base = match mode {
                            StretchMode::Asinh => asinh_stretch(
                                v as f64,
                                z1_opt as f64,
                                z2_opt as f64,
                                DEFAULT_ASINH_SOFTEN,
                            ),
                            StretchMode::Log => log_stretch(
                                v as f64,
                                z1_opt as f64,
                                z2_opt as f64,
                                DEFAULT_LOG_ALPHA,
                            ),
                            StretchMode::Sqrt => sqrt_stretch(v as f64, z1_opt as f64, z2_opt as f64),
                            StretchMode::HistogramEqualization => hist.as_ref().unwrap()[idx],
                            _ => (((v as f64) - (z1_opt as f64)) / span).clamp(0.0, 1.0),
                        };
                        let t = apply_contrast_bias(base, contrast, bias);
                        if reserve_zero {
                            (1.0 + t * 254.0).round().clamp(1.0, 255.0) as u8
                        } else {
                            (t * 255.0).round().clamp(0.0, 255.0) as u8
                        }
                    })
                    .collect();
                assert_eq!(
                    got, expected,
                    "quantize mismatch for mode={mode:?}, reserve_zero={reserve_zero}"
                );
            }
        }
    }

    #[test]
    fn test_wave102b_stretch_golden_parity() {
        let data: Vec<f32> = (0..256)
            .map(|i| match i {
                0 => f32::NAN,
                1 => f32::INFINITY,
                2 => f32::NEG_INFINITY,
                _ => {
                    let u = (i as f32) / 255.0;
                    -2.5 + 15.0 * u * u
                }
            })
            .collect();
        let z1 = -2.0_f32;
        let z2 = 12.0_f32;
        let modes = [
            StretchMode::Manifest,
            StretchMode::MinMax,
            StretchMode::ZScale,
            StretchMode::Percentile,
            StretchMode::Asinh,
            StretchMode::Log,
            StretchMode::Sqrt,
            StretchMode::HistogramEqualization,
        ];
        let hist_ref = histogram_equalize(&data, z1, z2);
        for &mode in &modes {
            for &reserve_zero in &[false, true] {
                for &(contrast, bias) in &[(1.0, 0.5), (1.75, 0.35), (0.6, 0.7)] {
                    let got = quantize_with_stretch_and_transfer(
                        &data,
                        mode,
                        z1,
                        z2,
                        contrast,
                        bias,
                        reserve_zero,
                    );
                    let span = ((z2 - z1) as f64).max(1e-12);
                    for (idx, &v) in data.iter().enumerate() {
                        let expected = if !v.is_finite() {
                            0u8
                        } else {
                            let base = match mode {
                                StretchMode::Asinh => {
                                    asinh_stretch(v as f64, z1 as f64, z2 as f64, DEFAULT_ASINH_SOFTEN)
                                }
                                StretchMode::Log => {
                                    log_stretch(v as f64, z1 as f64, z2 as f64, DEFAULT_LOG_ALPHA)
                                }
                                StretchMode::Sqrt => sqrt_stretch(v as f64, z1 as f64, z2 as f64),
                                StretchMode::HistogramEqualization => hist_ref[idx],
                                StretchMode::Manifest
                                | StretchMode::MinMax
                                | StretchMode::ZScale
                                | StretchMode::Percentile => {
                                    (((v as f64) - (z1 as f64)) / span).clamp(0.0, 1.0)
                                }
                            };
                            let t = apply_contrast_bias(base, contrast, bias);
                            if reserve_zero {
                                (1.0 + t * 254.0).round().clamp(1.0, 255.0) as u8
                            } else {
                                (t * 255.0).round().clamp(0.0, 255.0) as u8
                            }
                        };
                        assert_eq!(
                            got[idx], expected,
                            "parity mismatch mode={mode:?} reserve={reserve_zero} idx={idx}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn test_sub_micro_linear_emissivity_span_not_crushed() {
        let mut data = vec![f32::NAN; 128];
        for (i, slot) in data.iter_mut().enumerate().skip(16) {
            let frac = ((i - 16) as f32) / 111.0;
            *slot = 1e-24 + (1e-18 - 1e-24) * frac * frac;
        }
        let (lo_mm, hi_mm) = minmax_limits(&data);
        assert!(lo_mm > 0.0 && lo_mm < 1e-22, "unexpected minmax lo={lo_mm:e}");
        assert!((hi_mm - 1e-18).abs() < 1e-22, "unexpected minmax hi={hi_mm:e}");

        let (lo_zs, hi_zs) = zscale_limits(
            &data,
            DEFAULT_ZSCALE_CONTRAST,
            DEFAULT_ZSCALE_SAMPLES,
            DEFAULT_ZSCALE_MAX_REJECT,
            DEFAULT_ZSCALE_K_REJ,
        );
        assert!(hi_zs > lo_zs && hi_zs <= 1e-18, "zscale crushed or bloated: ({lo_zs:e}, {hi_zs:e})");

        let (lo_pct, hi_pct) = percentile_limits(&data, 1.0, 99.0);
        assert!(hi_pct > lo_pct && hi_pct <= 1e-18, "percentile crushed: ({lo_pct:e}, {hi_pct:e})");

        for mode in [
            StretchMode::MinMax,
            StretchMode::ZScale,
            StretchMode::Asinh,
            StretchMode::Log,
            StretchMode::Sqrt,
            StretchMode::Percentile,
        ] {
            let (z1, z2) = compute_stretch_limits(&data, mode, Some((lo_mm, hi_mm)));
            let q = quantize_with_stretch(&data, mode, z1, z2, true);
            assert!(q[..16].iter().all(|&b| b == 0), "{mode:?}: NaN voxels must map to 0");
            let finite_q = &q[16..];
            let min_q = *finite_q.iter().min().unwrap();
            let max_q = *finite_q.iter().max().unwrap();
            assert!(
                min_q >= 1 && max_q == 255 && max_q > min_q + 50,
                "{mode:?}: sub-1e-6 dynamic range collapsed: min_q={min_q}, max_q={max_q}"
            );
        }
    }

    #[test]
    fn test_compute_stretch_limits_manifest_sanitization_and_constant_modes() {
        let constant = vec![5.0_f32; 32];
        // Equal manifest bounds must expand to hi > lo
        let (z1_eq, z2_eq) = compute_stretch_limits(&constant, StretchMode::Manifest, Some((5.0, 5.0)));
        assert!(z1_eq == 5.0 && z2_eq > z1_eq);

        // NaN or inverted manifest bounds must fall back cleanly
        let data = vec![2.0_f32, 4.0, 6.0, 8.0];
        let (z1_nan, z2_nan) =
            compute_stretch_limits(&data, StretchMode::Manifest, Some((f32::NAN, 5.0)));
        assert_eq!((z1_nan, z2_nan), (2.0, 8.0));
        let (z1_inv, z2_inv) =
            compute_stretch_limits(&data, StretchMode::Manifest, Some((9.0, 1.0)));
        assert_eq!((z1_inv, z2_inv), (2.0, 8.0));

        // Constant fields across nonlinear modes must remain finite without NaN/panics
        for mode in [StretchMode::Asinh, StretchMode::Log, StretchMode::Sqrt] {
            let (z1, z2) = compute_stretch_limits(&constant, mode, None);
            assert!(z1.is_finite() && z2.is_finite() && z2 > z1);
            let q = quantize_with_stretch(&constant, mode, z1, z2, true);
            assert!(q.iter().all(|&b| b >= 1));
        }
    }

    #[test]
    fn r8_t1w11_limits_handle_large_constant_empty_and_non_finite_data() {
        for empty_or_bad in [
            vec![],
            vec![f32::NAN, f32::INFINITY, f32::NEG_INFINITY],
        ] {
            assert_eq!(minmax_limits(&empty_or_bad), (0.0, 1.0));
            assert_eq!(
                zscale_limits(&empty_or_bad, 0.25, 1000, 0.5, 2.5),
                (0.0, 1.0)
            );
            assert_eq!(percentile_limits(&empty_or_bad, 1.0, 99.0), (0.0, 1.0));
        }

        // Large constant f32 values where `v + 1.0 == v` or overflows must remain strictly ordered and finite.
        for &val in &[1.0e10_f32, f32::MAX, -f32::MAX] {
            let single = [val];
            let repeated = vec![val; 32];
            for data in [&single[..], &repeated[..]] {
                let (lo_mm, hi_mm) = minmax_limits(data);
                assert!(lo_mm.is_finite() && hi_mm.is_finite() && hi_mm > lo_mm, "minmax {val:e}: ({lo_mm:e}, {hi_mm:e})");

                let (lo_zs, hi_zs) = zscale_limits(data, 0.25, 1000, 0.5, 2.5);
                assert!(lo_zs.is_finite() && hi_zs.is_finite() && hi_zs > lo_zs, "zscale {val:e}: ({lo_zs:e}, {hi_zs:e})");

                let (lo_p, hi_p) = percentile_limits(data, 1.0, 99.0);
                assert!(lo_p.is_finite() && hi_p.is_finite() && hi_p > lo_p, "pct {val:e}: ({lo_p:e}, {hi_p:e})");
            }
            let (lo_mf, hi_mf) =
                compute_stretch_limits(&repeated, StretchMode::Manifest, Some((val, val)));
            assert!(lo_mf.is_finite() && hi_mf.is_finite() && hi_mf > lo_mf, "manifest {val:e}: ({lo_mf:e}, {hi_mf:e})");
        }

        // Full-range finite f32 bounds remain finite.
        let extreme = [-f32::MAX, 0.0, f32::MAX];
        assert_eq!(minmax_limits(&extreme), (-f32::MAX, f32::MAX));
    }

    #[test]
    fn r8_t1w11_zscale_non_finite_parameters_and_extreme_n_samples() {
        let data: Vec<f32> = (0..500).map(|i| -2.0 + 0.01 * (i as f32)).collect();
        let (ref_z1, ref_z2) = zscale_limits(
            &data,
            DEFAULT_ZSCALE_CONTRAST,
            DEFAULT_ZSCALE_SAMPLES,
            DEFAULT_ZSCALE_MAX_REJECT,
            DEFAULT_ZSCALE_K_REJ,
        );
        for (contrast, n_samples, max_reject, k_rej) in [
            (f64::NAN, 0, f64::NAN, f64::NAN),
            (f64::INFINITY, usize::MAX, f64::INFINITY, f64::INFINITY),
            (f64::NEG_INFINITY, 1, f64::NEG_INFINITY, f64::NEG_INFINITY),
            (-1.0, 16, -2.0, -5.0),
            (0.0, 16, 2.0, 0.0),
        ] {
            let (z1, z2) = zscale_limits(&data, contrast, n_samples, max_reject, k_rej);
            assert!(
                z1.is_finite() && z2.is_finite() && z2 > z1,
                "bad zscale ({contrast}, {n_samples}, {max_reject}, {k_rej}) -> ({z1}, {z2})"
            );
        }
        // NaN parameters fall back to defaults instead of collapsing ZScale.
        let (nan_z1, nan_z2) = zscale_limits(&data, f64::NAN, 1000, f64::NAN, f64::NAN);
        assert_eq!((nan_z1, nan_z2), (ref_z1, ref_z2));
    }

    #[test]
    fn r8_t1w11_transfer_functions_non_finite_and_extreme_bounds() {
        // NaN/Inf/zero/negative soften & alpha must return finite outputs in [0, 1].
        for s in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -1.0] {
            let v = asinh_stretch(25.0, 0.0, 100.0, s);
            assert!(v.is_finite() && (0.0..=1.0).contains(&v), "asinh soften={s}: {v}");
        }
        for a in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -5.0] {
            let v = log_stretch(25.0, 0.0, 100.0, a);
            assert!(v.is_finite() && (0.0..=1.0).contains(&v), "log alpha={a}: {v}");
        }
        assert_eq!(asinh_stretch(25.0, 0.0, 100.0, f64::NAN), asinh_stretch(25.0, 0.0, 100.0, DEFAULT_ASINH_SOFTEN));
        assert_eq!(log_stretch(25.0, 0.0, 100.0, f64::NAN), log_stretch(25.0, 0.0, 100.0, DEFAULT_LOG_ALPHA));

        // Overflowing f64 span [-1e308, 1e308] must not produce NaN or collapse midpoint to 0.0.
        assert_eq!(sqrt_stretch(1.0e308, -1.0e308, 1.0e308), 1.0);
        assert!((sqrt_stretch(0.0, -1.0e308, 1.0e308) - 0.5_f64.sqrt()).abs() < 1e-12);
        assert_eq!(asinh_stretch(1.0e308, -1.0e308, 1.0e308, 0.1), 1.0);
        assert!(asinh_stretch(0.0, -1.0e308, 1.0e308, 0.1) > 0.5);
        assert_eq!(log_stretch(1.0e308, -1.0e308, 1.0e308, 1000.0), 1.0);
        assert!(log_stretch(0.0, -1.0e308, 1.0e308, 1000.0) > 0.5);

        // Non-finite inputs, equal bounds, and inverted bounds never panic or emit NaN.
        for (x, z1, z2) in [
            (f64::NAN, 0.0, 1.0),
            (0.5, f64::NAN, 1.0),
            (0.5, 0.0, f64::INFINITY),
            (5.0, 5.0, 5.0),
            (6.0, 5.0, 5.0),
            (4.0, 5.0, 5.0),
            (5.0, 10.0, 0.0),
        ] {
            for v in [
                asinh_stretch(x, z1, z2, 0.1),
                log_stretch(x, z1, z2, 1000.0),
                sqrt_stretch(x, z1, z2),
            ] {
                assert!(v.is_finite() && (0.0..=1.0).contains(&v));
            }
        }

        // apply_contrast_bias guards non-finite parameters.
        assert_eq!(apply_contrast_bias(f64::NAN, 1.0, 0.5), 0.0);
        assert_eq!(apply_contrast_bias(f64::INFINITY, 1.0, 0.5), 0.0);
        assert!((apply_contrast_bias(0.3, f64::NAN, f64::NAN) - 0.3).abs() < 1e-12);
    }

    #[test]
    fn r8_t1w11_quantize_non_finite_bounds_consistent_across_modes() {
        let data = [f32::NAN, f32::INFINITY, -5.0, 0.0, 5.0];
        // With bias = 0.0 and contrast = 1.0, to_u8(0.0) yields t = 0.5 -> 128 (or 128 with reserve_zero).
        let modes = [
            StretchMode::Manifest,
            StretchMode::MinMax,
            StretchMode::ZScale,
            StretchMode::Percentile,
            StretchMode::Asinh,
            StretchMode::Log,
            StretchMode::Sqrt,
        ];
        for (z1, z2) in [(f32::NAN, 1.0), (0.0, f32::INFINITY), (f32::NEG_INFINITY, f32::INFINITY)] {
            for mode in modes {
                let q = quantize_with_stretch_and_transfer(&data, mode, z1, z2, 1.0, 0.0, true);
                assert_eq!(q[0], 0, "{mode:?} NaN voxel must stay 0");
                assert_eq!(q[1], 0, "{mode:?} Inf voxel must stay 0");
                assert!(q[2..].iter().all(|&b| b == 128), "{mode:?} bounds=({z1}, {z2}) got {q:?}");
            }
        }
        // Histogram equalization on degenerate/all-non-finite inputs stays finite in [0, 1].
        assert!(histogram_equalize(&[], 0.0, 1.0).is_empty());
        assert_eq!(histogram_equalize(&[f32::NAN, f32::INFINITY], 0.0, 1.0), vec![0.0, 0.0]);
        assert_eq!(histogram_equalize(&[f32::NAN, 7.0], 7.0, 7.0), vec![0.0, 1.0]);
        assert_eq!(histogram_equalize(&[5.0, 5.0, 5.0], f32::NAN, 1.0), vec![0.5, 0.5, 0.5]);
    }
}
