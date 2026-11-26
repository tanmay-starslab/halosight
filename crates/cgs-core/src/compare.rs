//! Pure-Rust Locked-Bounds Dual-Field / Dual-Snapshot Comparator & 2D Whitened Sub-Pixel Phase Correlation.
//!
//! Computes:
//! - Joint locked normalization bounds `[lo_shared, hi_shared]` across both input cubes (eliminating
//!   per-frame brightness flashing during Blink / Swipe Curtain comparison).
//! - Strict NaN / empty non-overlap preservation (`NaN` in `f32`, `0` in quantized `u8`).
//! - Three differential maps:
//!   - `Diff`: $B - A$
//!   - `LogRatio`: $\Delta\log_{10}(B / A)$ (direct `B - A` when inputs are already log10, or `log10(B) - log10(A)` for positive linear cubes)
//!   - `RobustSignificance`: $(B - A) / (1.4826 \cdot \mathrm{MAD})$
//! - Optional 2D whitened sub-pixel FFT/DFT phase correlation shift estimator (`estimate_subpixel_shift_2d`).

use crate::stretch::{compute_stretch_limits, quantize_with_stretch, StretchMode};
use serde::{Deserialize, Serialize};
use std::cmp::Ordering;
use std::f64::consts::PI;

/// Differential comparison metric between two aligned 3D cubes `A` (reference) and `B` (active).
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize, Default)]
#[serde(rename_all = "snake_case")]
pub enum CompareMode {
    /// Direct signed difference `B - A`.
    #[default]
    Diff,
    /// Log10 ratio `log10(B / A)` (or `B - A` when inputs are already log10-encoded).
    LogRatio,
    /// Robust significance map `(B - A) / (1.4826 * MAD(B - A))`.
    RobustSignificance,
}

impl CompareMode {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().as_str() {
            "" | "diff" | "delta" | "b-a" => Some(Self::Diff),
            "log_ratio" | "logratio" | "log-ratio" | "ratio" => Some(Self::LogRatio),
            "robust_significance" | "significance" | "sigma" | "mad" | "zscore" => {
                Some(Self::RobustSignificance)
            }
            _ => None,
        }
    }

    pub fn as_str(self) -> &'static str {
        match self {
            Self::Diff => "diff",
            Self::LogRatio => "log_ratio",
            Self::RobustSignificance => "robust_significance",
        }
    }
}

/// Complete locked-bounds comparison result across two equal-shape 3D cubes `A` and `B`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CompareResult {
    pub mode: CompareMode,
    pub stretch: StretchMode,
    pub resolution: usize,
    /// Locked shared lower display bound across union(A, B).
    pub lo_shared: f32,
    /// Locked shared upper display bound across union(A, B).
    pub hi_shared: f32,
    /// Minimum finite value of the output differential cube.
    pub delta_min: f32,
    /// Maximum finite value of the output differential cube.
    pub delta_max: f32,
    /// Symmetric quantization bound `[-delta_abs_max, +delta_abs_max]` used for `quantized_delta`.
    pub delta_abs_max: f32,
    /// Median of raw `(B - A)` over valid overlapping voxels.
    pub delta_median: f32,
    /// Median Absolute Deviation `MAD = median(|d - median(d)|)` over valid overlapping voxels.
    pub delta_mad: f32,
    /// Robust Gaussian-equivalent standard deviation `1.4826 * MAD`.
    pub sigma_mad: f32,
    /// Count of voxels where both `A` and `B` are finite.
    pub overlap_voxels: usize,
    /// Count of voxels where only `A` or only `B` is finite (non-overlap preserved as NaN / 0).
    pub non_overlap_voxels: usize,
    /// Count of voxels where neither `A` nor `B` is finite.
    pub empty_both_voxels: usize,
    /// Float32 output differential cube (`NaN` wherever A or B is non-finite or invalid for LogRatio).
    #[serde(skip_serializing)]
    pub data: Vec<f32>,
    /// Cube `A` quantized to `u8` (`0 = empty`, `1..=255`) using locked `[lo_shared, hi_shared]`.
    #[serde(skip_serializing)]
    pub quantized_a: Vec<u8>,
    /// Cube `B` quantized to `u8` (`0 = empty`, `1..=255`) using locked `[lo_shared, hi_shared]`.
    #[serde(skip_serializing)]
    pub quantized_b: Vec<u8>,
    /// Signed differential cube quantized to `u8` (`0 = non-overlap/empty`, `1..=255` centered at `128`).
    #[serde(skip_serializing)]
    pub quantized_delta: Vec<u8>,
}

impl CompareResult {
    /// Little-endian `f32` byte stream of the differential cube.
    pub fn to_f32_le_bytes(&self) -> Vec<u8> {
        let mut out = Vec::with_capacity(self.data.len() * 4);
        for &v in &self.data {
            out.extend_from_slice(&v.to_le_bytes());
        }
        out
    }
}

/// Compute the median of a mutable slice in $O(N)$ expected time via `select_nth_unstable_by`.
fn median_in_place(vals: &mut [f32]) -> f32 {
    let n = vals.len();
    if n == 0 {
        return 0.0;
    }
    let cmp = |a: &f32, b: &f32| a.partial_cmp(b).unwrap_or(Ordering::Equal);
    let mid = n / 2;
    let (_, &mut hi, _) = vals.select_nth_unstable_by(mid, cmp);
    if n % 2 == 1 {
        hi
    } else {
        let (_, &mut lo, _) = vals[..mid].select_nth_unstable_by(mid - 1, cmp);
        0.5 * (lo + hi)
    }
}

/// Compute joint locked bounds `[lo_shared, hi_shared]` across the union of strictly finite
/// voxels from `a` and `b`.
pub fn locked_joint_bounds(a: &[f32], b: &[f32], stretch: StretchMode) -> (f32, f32) {
    let mut joint = Vec::with_capacity((a.len() + b.len()).min(16384));
    for &v in a {
        if v.is_finite() {
            joint.push(v);
        }
    }
    for &v in b {
        if v.is_finite() {
            joint.push(v);
        }
    }
    let eff_mode = if stretch == StretchMode::Manifest {
        StretchMode::MinMax
    } else {
        stretch
    };
    compute_stretch_limits(&joint, eff_mode, None)
}

/// Compare two equal-length 3D cubes `cube_a` (reference) and `cube_b` (active) with locked
/// joint normalization bounds and strict NaN / empty non-overlap preservation.
///
/// Set `inputs_are_log10 = true` when both cubes already hold log10 values (e.g. `nH`, `T`, `HI`,
/// `OVI`); set `false` for linear positive fields (e.g. `SB_*` emissivity cubes) so `LogRatio`
/// computes `log10(B) - log10(A)`.
pub fn compare_cubes(
    cube_a: &[f32],
    cube_b: &[f32],
    resolution: usize,
    mode: CompareMode,
    stretch: StretchMode,
    inputs_are_log10: bool,
) -> Result<CompareResult, String> {
    if cube_a.len() != cube_b.len() {
        return Err(format!(
            "Cube length mismatch: cube_a has {} voxels, cube_b has {} voxels",
            cube_a.len(),
            cube_b.len()
        ));
    }

    let n = cube_a.len();
    let (lo_shared, hi_shared) = locked_joint_bounds(cube_a, cube_b, stretch);

    let mut raw_diff = vec![f32::NAN; n];
    let mut valid_diffs = Vec::with_capacity(n / 2);
    let mut overlap_voxels = 0usize;
    let mut non_overlap_voxels = 0usize;
    let mut empty_both_voxels = 0usize;

    for i in 0..n {
        let va = cube_a[i];
        let vb = cube_b[i];
        match (va.is_finite(), vb.is_finite()) {
            (true, true) => {
                overlap_voxels += 1;
                let d = vb - va;
                raw_diff[i] = d;
                valid_diffs.push(d);
            }
            (true, false) | (false, true) => {
                non_overlap_voxels += 1;
            }
            (false, false) => {
                empty_both_voxels += 1;
            }
        }
    }

    let (delta_median, delta_mad, sigma_mad) = if valid_diffs.is_empty() {
        (0.0_f32, 0.0_f32, 0.0_f32)
    } else {
        let med = median_in_place(&mut valid_diffs);
        let mut abs_dev: Vec<f32> = valid_diffs.iter().map(|&d| (d - med).abs()).collect();
        let mad = median_in_place(&mut abs_dev);
        let sigma = (1.4826_f64 * (mad as f64)) as f32;
        (med, mad, sigma)
    };

    // Fallback robust scale if MAD == 0 (e.g. piecewise constant region) so RobustSignificance never divides by 0
    let robust_denom = if sigma_mad > 1e-12 {
        sigma_mad as f64
    } else if !valid_diffs.is_empty() {
        let mean = valid_diffs.iter().map(|&v| v as f64).sum::<f64>() / (valid_diffs.len() as f64);
        let var = valid_diffs
            .iter()
            .map(|&v| {
                let d = (v as f64) - mean;
                d * d
            })
            .sum::<f64>()
            / (valid_diffs.len() as f64);
        let std_dev = var.sqrt();
        if std_dev > 1e-12 {
            std_dev
        } else {
            1.0
        }
    } else {
        1.0
    };

    let mut data = vec![f32::NAN; n];
    let mut delta_min = f32::INFINITY;
    let mut delta_max = f32::NEG_INFINITY;

    for i in 0..n {
        let va = cube_a[i];
        let vb = cube_b[i];
        if !va.is_finite() || !vb.is_finite() {
            continue;
        }
        let val = match mode {
            CompareMode::Diff => vb - va,
            CompareMode::LogRatio => {
                if inputs_are_log10 {
                    vb - va
                } else if va > 0.0 && vb > 0.0 {
                    ((vb as f64).log10() - (va as f64).log10()) as f32
                } else {
                    f32::NAN
                }
            }
            CompareMode::RobustSignificance => (((vb - va) as f64) / robust_denom) as f32,
        };
        if val.is_finite() {
            data[i] = val;
            if val < delta_min {
                delta_min = val;
            }
            if val > delta_max {
                delta_max = val;
            }
        }
    }

    if !delta_min.is_finite() || !delta_max.is_finite() {
        delta_min = 0.0;
        delta_max = 0.0;
    }

    // Symmetric bound around 0 so diverging colormaps keep 0.0 anchored at u8 = 128
    let delta_abs_max = delta_min.abs().max(delta_max.abs()).max(1e-6);

    let quantized_a = quantize_with_stretch(cube_a, stretch, lo_shared, hi_shared, true);
    let quantized_b = quantize_with_stretch(cube_b, stretch, lo_shared, hi_shared, true);

    // 0 = non-overlap / empty; 1..=255 = [-delta_abs_max, +delta_abs_max] with 128 = 0.0
    let inv_sym = 127.0 / (delta_abs_max as f64);
    let quantized_delta: Vec<u8> = data
        .iter()
        .map(|&v| {
            if !v.is_finite() {
                0u8
            } else {
                let q = 128.0 + (v as f64) * inv_sym;
                q.round().clamp(1.0, 255.0) as u8
            }
        })
        .collect();

    Ok(CompareResult {
        mode,
        stretch,
        resolution,
        lo_shared,
        hi_shared,
        delta_min,
        delta_max,
        delta_abs_max,
        delta_median,
        delta_mad,
        sigma_mad,
        overlap_voxels,
        non_overlap_voxels,
        empty_both_voxels,
        data,
        quantized_a,
        quantized_b,
        quantized_delta,
    })
}

/// Result of 2D whitened sub-pixel FFT/DFT phase-correlation shift estimation.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct SubpixelShift2D {
    /// Sub-pixel shift in X (`img_b(x, y) ≈ img_a(x - dx, y - dy)`).
    pub dx: f64,
    /// Sub-pixel shift in Y (`img_b(x, y) ≈ img_a(x - dx, y - dy)`).
    pub dy: f64,
    /// Peak whitened phase-correlation surface value at the shift maximum.
    pub peak_correlation: f64,
    pub width: usize,
    pub height: usize,
}

#[derive(Clone, Copy, Default)]
struct Complex {
    re: f64,
    im: f64,
}

impl Complex {
    #[inline]
    fn new(re: f64, im: f64) -> Self {
        Self { re, im }
    }
    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.re + o.re, self.im + o.im)
    }
    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.re - o.re, self.im - o.im)
    }
    #[inline]
    fn mul(self, o: Self) -> Self {
        Self::new(
            self.re * o.re - self.im * o.im,
            self.re * o.im + self.im * o.re,
        )
    }
    #[inline]
    fn conj(self) -> Self {
        Self::new(self.re, -self.im)
    }
    #[inline]
    fn norm(self) -> f64 {
        self.re.hypot(self.im)
    }
}

/// In-place 1D radix-2 Cooley-Tukey FFT (requires `buf.len().is_power_of_two()`).
fn fft_1d_radix2(buf: &mut [Complex], inverse: bool) {
    let n = buf.len();
    if n <= 1 {
        return;
    }
    // Bit-reversal permutation
    let mut j = 0usize;
    for i in 1..n {
        let mut bit = n >> 1;
        while (j & bit) != 0 {
            j ^= bit;
            bit >>= 1;
        }
        j ^= bit;
        if i < j {
            buf.swap(i, j);
        }
    }

    let sign = if inverse { 1.0 } else { -1.0 };
    let mut len = 2usize;
    while len <= n {
        let ang = sign * 2.0 * PI / (len as f64);
        let wlen = Complex::new(ang.cos(), ang.sin());
        let half = len >> 1;
        for chunk in buf.chunks_exact_mut(len) {
            let mut w = Complex::new(1.0, 0.0);
            for k in 0..half {
                let u = chunk[k];
                let v = chunk[k + half].mul(w);
                chunk[k] = u.add(v);
                chunk[k + half] = u.sub(v);
                w = w.mul(wlen);
            }
        }
        len <<= 1;
    }

    if inverse {
        let inv_n = 1.0 / (n as f64);
        for c in buf.iter_mut() {
            c.re *= inv_n;
            c.im *= inv_n;
        }
    }
}

/// Exact 1D DFT fallback for non-power-of-two dimensions.
fn dft_1d(buf: &mut [Complex], inverse: bool) {
    let n = buf.len();
    if n <= 1 {
        return;
    }
    if n.is_power_of_two() {
        fft_1d_radix2(buf, inverse);
        return;
    }
    let sign = if inverse { 1.0 } else { -1.0 };
    let scale = if inverse { 1.0 / (n as f64) } else { 1.0 };
    let mut out = vec![Complex::default(); n];
    for (k, out_k) in out.iter_mut().enumerate() {
        let mut sum = Complex::default();
        let base_ang = sign * 2.0 * PI * (k as f64) / (n as f64);
        for (t, &x) in buf.iter().enumerate() {
            let ang = base_ang * (t as f64);
            sum = sum.add(x.mul(Complex::new(ang.cos(), ang.sin())));
        }
        *out_k = Complex::new(sum.re * scale, sum.im * scale);
    }
    buf.copy_from_slice(&out);
}

fn fft_2d(grid: &mut [Complex], width: usize, height: usize, inverse: bool) {
    // Transform rows
    for y in 0..height {
        let row = &mut grid[y * width..(y + 1) * width];
        dft_1d(row, inverse);
    }
    // Transform columns
    let mut col = vec![Complex::default(); height];
    for x in 0..width {
        for y in 0..height {
            col[y] = grid[y * width + x];
        }
        dft_1d(&mut col, inverse);
        for y in 0..height {
            grid[y * width + x] = col[y];
        }
    }
}

/// Estimate 2D sub-pixel translational shift `(dx, dy)` between two aligned projections `img_a`
/// and `img_b` via **whitened FFT/DFT phase correlation** + 3-point parabolic sub-pixel peak
/// interpolation.
///
/// Sign convention: if `img_b` is shifted by `(+dx, +dy)` pixels relative to `img_a`
/// (`img_b(x, y) ≈ img_a(x - dx, y - dy)`), the returned shift is `(+dx, +dy)`.
pub fn estimate_subpixel_shift_2d(
    img_a: &[f32],
    img_b: &[f32],
    width: usize,
    height: usize,
) -> Result<SubpixelShift2D, String> {
    let expected = width.saturating_mul(height);
    if width < 4 || height < 4 || img_a.len() != expected || img_b.len() != expected {
        return Err(format!(
            "Invalid 2D image dimensions ({width}x{height}): len_a={}, len_b={}",
            img_a.len(),
            img_b.len()
        ));
    }

    let mean_finite = |arr: &[f32]| -> f64 {
        let mut s = 0.0_f64;
        let mut c = 0usize;
        for &v in arr {
            if v.is_finite() {
                s += v as f64;
                c += 1;
            }
        }
        if c > 0 {
            s / (c as f64)
        } else {
            0.0
        }
    };

    let mean_a = mean_finite(img_a);
    let mean_b = mean_finite(img_b);

    let mut fa: Vec<Complex> = img_a
        .iter()
        .map(|&v| Complex::new(if v.is_finite() { (v as f64) - mean_a } else { 0.0 }, 0.0))
        .collect();
    let mut fb: Vec<Complex> = img_b
        .iter()
        .map(|&v| Complex::new(if v.is_finite() { (v as f64) - mean_b } else { 0.0 }, 0.0))
        .collect();

    fft_2d(&mut fa, width, height, false);
    fft_2d(&mut fb, width, height, false);

    // Cross-power spectrum R = (F_b * conj(F_a)) / (|F_b * conj(F_a)| + eps)
    let mut cross = vec![Complex::default(); expected];
    let mut max_mag = 0.0_f64;
    for i in 0..expected {
        let prod = fb[i].mul(fa[i].conj());
        let mag = prod.norm();
        if mag > max_mag {
            max_mag = mag;
        }
        cross[i] = prod;
    }

    if max_mag <= 1e-18 {
        return Ok(SubpixelShift2D {
            dx: 0.0,
            dy: 0.0,
            peak_correlation: 0.0,
            width,
            height,
        });
    }

    let eps = max_mag * 1e-9;
    for c in &mut cross {
        let denom = c.norm() + eps;
        c.re /= denom;
        c.im /= denom;
    }

    fft_2d(&mut cross, width, height, true);

    // Locate integer peak in real part of phase-correlation surface
    let mut best_x = 0usize;
    let mut best_y = 0usize;
    let mut best_val = f64::NEG_INFINITY;
    for y in 0..height {
        for x in 0..width {
            let v = cross[y * width + x].re;
            if v > best_val {
                best_val = v;
                best_x = x;
                best_y = y;
            }
        }
    }

    // 3-point parabolic sub-pixel refinement along x and y (with periodic wrap)
    let xm = (best_x + width - 1) % width;
    let xp = (best_x + 1) % width;
    let ym = (best_y + height - 1) % height;
    let yp = (best_y + 1) % height;

    let rx_m = cross[best_y * width + xm].re;
    let rx_0 = cross[best_y * width + best_x].re;
    let rx_p = cross[best_y * width + xp].re;
    let denom_x = rx_m - 2.0 * rx_0 + rx_p;
    let sub_x = if denom_x.abs() > 1e-12 {
        (0.5 * (rx_m - rx_p) / denom_x).clamp(-0.5, 0.5)
    } else {
        0.0
    };

    let ry_m = cross[ym * width + best_x].re;
    let ry_0 = rx_0;
    let ry_p = cross[yp * width + best_x].re;
    let denom_y = ry_m - 2.0 * ry_0 + ry_p;
    let sub_y = if denom_y.abs() > 1e-12 {
        (0.5 * (ry_m - ry_p) / denom_y).clamp(-0.5, 0.5)
    } else {
        0.0
    };

    let signed_x = if best_x > width / 2 {
        (best_x as f64) - (width as f64)
    } else {
        best_x as f64
    };
    let signed_y = if best_y > height / 2 {
        (best_y as f64) - (height as f64)
    } else {
        best_y as f64
    };

    // Convention: F_b * conj(F_a) = exp(-i 2pi (u*dx/W + v*dy/H)) => IFFT peaks at (+dx, +dy)
    Ok(SubpixelShift2D {
        dx: signed_x + sub_x,
        dy: signed_y + sub_y,
        peak_correlation: best_val,
        width,
        height,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_compare_locked_bounds_and_nan_non_overlap() {
        // Cube A has lower range [-5, -1] plus a NaN at index 0
        // Cube B has higher range [-3, +2] plus a NaN at index 1
        // Index 2 is NaN in both
        let a = vec![f32::NAN, -4.0, f32::NAN, -5.0, -3.0, -1.0, -2.0, -2.5];
        let b = vec![1.0, f32::NAN, f32::NAN, -3.0, -1.0, 2.0, 0.0, -0.5];

        let res = compare_cubes(&a, &b, 2, CompareMode::Diff, StretchMode::MinMax, true)
            .expect("compare_cubes should succeed");

        assert!((res.lo_shared - (-5.0)).abs() < 1e-6);
        assert!((res.hi_shared - 2.0).abs() < 1e-6);
        assert_eq!(res.overlap_voxels, 5);
        assert_eq!(res.non_overlap_voxels, 2);
        assert_eq!(res.empty_both_voxels, 1);

        // Strict NaN / 0 preservation for non-overlap & both-empty voxels
        assert!(res.data[0].is_nan());
        assert!(res.data[1].is_nan());
        assert!(res.data[2].is_nan());
        assert_eq!(res.quantized_delta[0], 0);
        assert_eq!(res.quantized_delta[1], 0);
        assert_eq!(res.quantized_delta[2], 0);

        // Locked quantization must preserve empty=0 independently on A and B
        assert_eq!(res.quantized_a[0], 0);
        assert!(res.quantized_b[0] > 0);
        assert!(res.quantized_a[1] > 0);
        assert_eq!(res.quantized_b[1], 0);

        // Valid diffs: b - a = [2, 2, 3, 2, 2]
        assert!((res.data[3] - 2.0).abs() < 1e-6);
        assert!((res.data[5] - 3.0).abs() < 1e-6);
        assert!(res.quantized_delta[5] == 255);
    }

    #[test]
    fn test_compare_log_ratio_and_robust_significance() {
        let a = vec![1.0_f32, 10.0, 100.0, 10.0, 10.0, 10.0, 10.0, 10.0];
        let b = vec![10.0_f32, 100.0, 10.0, 11.0, 9.0, 10.5, 9.5, 25.0];

        let lr = compare_cubes(&a, &b, 2, CompareMode::LogRatio, StretchMode::MinMax, false)
            .expect("log_ratio");
        assert!((lr.data[0] - 1.0).abs() < 1e-5);
        assert!((lr.data[1] - 1.0).abs() < 1e-5);
        assert!((lr.data[2] - (-1.0)).abs() < 1e-5);

        let sig = compare_cubes(
            &a,
            &b,
            2,
            CompareMode::RobustSignificance,
            StretchMode::MinMax,
            false,
        )
        .expect("robust_significance");
        assert!(sig.delta_mad > 0.0 && sig.sigma_mad > 0.0);
        // Strong outlier at index 1 (+90) should have much higher significance than index 3 (+1)
        assert!(
            sig.data[1].abs() > 10.0 * sig.data[3].abs(),
            "expected outlier significance >> core: {} vs {}",
            sig.data[1],
            sig.data[3]
        );
    }

    #[test]
    fn test_subpixel_phase_correlation_shift_2d() {
        let w = 32usize;
        let h = 32usize;
        let true_dx = 2.35_f64;
        let true_dy = -1.65_f64;

        let make_gaussian = |cx: f64, cy: f64| -> Vec<f32> {
            let mut img = vec![0.0_f32; w * h];
            for y in 0..h {
                for x in 0..w {
                    let dx = (x as f64) - cx;
                    let dy = (y as f64) - cy;
                    let g1 = (-((dx * dx + dy * dy) / (2.0 * 2.8 * 2.8))).exp();
                    let dx2 = (x as f64) - (cx - 5.0);
                    let dy2 = (y as f64) - (cy + 4.0);
                    let g2 = 0.6 * (-((dx2 * dx2 + dy2 * dy2) / (2.0 * 1.9 * 1.9))).exp();
                    img[y * w + x] = (g1 + g2) as f32;
                }
            }
            img
        };

        let img_a = make_gaussian(16.0, 16.0);
        let img_b = make_gaussian(16.0 + true_dx, 16.0 + true_dy);

        let est = estimate_subpixel_shift_2d(&img_a, &img_b, w, h).expect("phase corr");
        assert!(
            (est.dx - true_dx).abs() < 0.12,
            "dx mismatch: got {}, expected {}",
            est.dx,
            true_dx
        );
        assert!(
            (est.dy - true_dy).abs() < 0.12,
            "dy mismatch: got {}, expected {}",
            est.dy,
            true_dy
        );
        assert!(est.peak_correlation > 0.1);
    }
}
