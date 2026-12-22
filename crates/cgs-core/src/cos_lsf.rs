//! Tabulated HST/COS FUV line spread functions with their non-Gaussian wings.
//!
//! Tables: STScI COS "Spectral Resolution" page, theoretical LSFs at lifetime position 4
//! (`aa_LSFTable_G130M_1291_LP4_cn.dat`, `aa_LSFTable_G160M_1611_LP4_cn.dat`). Every 4th
//! 5 A wavelength column is kept; each column is the LSF on 321 COS FUV pixels (offsets
//! -160..=160), normalised to unit integral. Provenance in `data/cos_lsf/README.md`.
//! Dispersion per pixel: COS Instrument Handbook, Table 5.1 (G130M 9.97 mA, G160M 12.23 mA).

use serde::{Deserialize, Serialize};
use std::cell::RefCell;
use std::f64::consts::PI;
use std::rc::Rc;
use std::sync::OnceLock;

const C_KMS: f64 = 299_792.458;
const HALF_PIX: usize = 160;

/// Minimum kernel half-width `R` to consider FFT convolution.
/// Below this radius, the 4-wide SIMD direct interior/boundary loop is faster than
/// two radix-2 FFTs regardless of `n`.
const FFT_MIN_RADIUS: usize = 64;

/// Minimum `n * R` work product to switch from direct interior/boundary convolution
/// to cached radix-2 FFT convolution.
const FFT_WORK_THRESHOLD: usize = 65_536;

/// Maximum number of cached FFT kernel spectra retained per thread.
const FFT_KERNEL_CACHE_CAP: usize = 16;

/// Maximum number of cached radix-2 FFT twiddle plans retained per thread.
const FFT_PLAN_CACHE_CAP: usize = 16;

/// Maximum `fft_len` eligible for thread-local caching (plans, kernel spectra, and scratch
/// buffers). Larger grids still use the radix-2 FFT path via temporary buffers dropped on
/// return, preventing unbounded per-thread memory retention.
const FFT_MAX_CACHED_LEN: usize = 1 << 16;

/// Maximum total bytes of cached FFT kernel spectra retained per thread.
const FFT_KERNEL_CACHE_MAX_BYTES: usize = 4 * 1024 * 1024;

/// Maximum kernel half-width in grid pixels used by [`CosLsf::convolve_into`] and `LsfPlan`
/// so narrow windows (`n < radius`) do not drop opposite-edge wing weight while still bounding
/// memory for pathological `dv_kms`.
pub(crate) const MAX_CONVOLVE_RADIUS: usize = 1 << 14;

/// Hard upper bound on `max_radius` in [`CosLsf::kernel`] / `kernel_radius` so `2 * radius + 1`
/// cannot overflow `usize`/`isize` or request an unbounded allocation when callers pass `usize::MAX`.
const MAX_SAFE_KERNEL_RADIUS: usize = 1 << 22;

/// Instrument line spread function used in place of the Gaussian `c/R` kernel.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CosLsf {
    /// HST/COS G130M, cenwave 1291, lifetime position 4.
    CosG130mLp4,
    /// HST/COS G160M, cenwave 1611, lifetime position 4.
    CosG160mLp4,
}

struct LsfTable {
    /// Column centre wavelengths [A], ascending.
    wavelengths: Vec<f64>,
    /// `columns[c][k]` = LSF value at pixel offset `k - 160` for wavelength column `c`.
    columns: Vec<Vec<f64>>,
    /// Dispersion [A / pixel].
    disp_a: f64,
}

fn parse_table(raw: &str, disp_a: f64) -> LsfTable {
    let mut lines = raw.lines().filter(|l| !l.trim().is_empty());
    let wavelengths: Vec<f64> = lines
        .next()
        .expect("COS LSF table header")
        .split_whitespace()
        .map(|t| t.parse().expect("COS LSF wavelength"))
        .collect();
    let mut columns = vec![Vec::with_capacity(2 * HALF_PIX + 1); wavelengths.len()];
    for line in lines {
        for (c, t) in line.split_whitespace().enumerate() {
            columns[c].push(t.parse::<f64>().expect("COS LSF value"));
        }
    }
    assert!(
        columns.iter().all(|c| c.len() == 2 * HALF_PIX + 1),
        "COS LSF table must have 321 rows"
    );
    LsfTable { wavelengths, columns, disp_a }
}

impl CosLsf {
    /// Rest wavelengths [A] the COS FUV channel covers (COS IHB Sect. 5.1: ~900-2150 A); the
    /// tabulated kernel is only applied inside this window, other lines keep the Gaussian.
    pub const FUV_RANGE_A: std::ops::RangeInclusive<f64> = 900.0..=2150.0;

    /// Whether this LSF applies to a line at rest wavelength `lambda_a`.
    pub fn covers(lambda_a: f64) -> bool {
        Self::FUV_RANGE_A.contains(&lambda_a)
    }

    /// Whether `lambda_a` lies inside this grating's tabulated wavelength columns
    /// (G130M/1291: 1134-1430 A, G160M/1611: 1420-1782 A). Outside, [`Self::kernel`] would
    /// clamp to the edge column, so callers with observed-frame wavelengths should gate on this.
    ///
    /// Note that each COS FUV cenwave also has an unilluminated detector segment gap
    /// ([`Self::segment_gap_a`]: 1274-1310 A for G130M/1291, 1580-1617 A for G160M/1611) across
    /// which [`Self::kernel`] interpolates linearly; callers can check [`Self::in_segment_gap`]
    /// to warn when an observed line falls inside the gap.
    pub fn table_covers(self, lambda_a: f64) -> bool {
        if !lambda_a.is_finite() {
            return false;
        }
        let wl = &self.table().wavelengths;
        (wl[0]..=wl[wl.len() - 1]).contains(&lambda_a)
    }

    /// Observed wavelength range `(lo_a, hi_a)` [A] of the COS FUVB/FUVA detector segment gap
    /// for this cenwave (G130M/1291: 1274-1310 A, G160M/1611: 1580-1617 A).
    pub fn segment_gap_a(self) -> (f64, f64) {
        match self {
            CosLsf::CosG130mLp4 => (1274.0, 1310.0),
            CosLsf::CosG160mLp4 => (1580.0, 1617.0),
        }
    }

    /// Whether observed wavelength `lambda_a` [A] falls strictly inside the COS FUVB/FUVA
    /// detector segment gap for this grating/cenwave.
    pub fn in_segment_gap(self, lambda_a: f64) -> bool {
        if !lambda_a.is_finite() {
            return false;
        }
        let (lo, hi) = self.segment_gap_a();
        lambda_a > lo && lambda_a < hi
    }

    fn table(self) -> &'static LsfTable {
        static G130M: OnceLock<LsfTable> = OnceLock::new();
        static G160M: OnceLock<LsfTable> = OnceLock::new();
        match self {
            CosLsf::CosG130mLp4 => G130M.get_or_init(|| {
                parse_table(include_str!("../data/cos_lsf/G130M_1291_LP4.txt"), 9.97e-3)
            }),
            CosLsf::CosG160mLp4 => G160M.get_or_init(|| {
                parse_table(include_str!("../data/cos_lsf/G160M_1611_LP4.txt"), 12.23e-3)
            }),
        }
    }

    /// Discrete kernel on a velocity grid of spacing `dv_kms` for a line at `lambda_a`.
    ///
    /// Returns weights for offsets `-radius..=radius` grid pixels, summing to 1. The table
    /// column is linearly interpolated in wavelength; each weight is the LSF area falling in
    /// that velocity bin, so the kernel is area-preserving for any `dv_kms`.
    /// shortcut: wavelengths outside the grating band use the nearest band edge (LSF and
    /// pixel scale), since synthetic lines carry no redshift; add z to place lines properly.
    /// The radius is capped at `max_radius` grid pixels (the wings beyond are truncated and the
    /// kernel renormalised), so a tiny `dv_kms` cannot request an unbounded allocation.
    pub fn kernel(self, lambda_a: f64, dv_kms: f64, max_radius: usize) -> Vec<f64> {
        if !(lambda_a > 0.0 && lambda_a.is_finite())
            || !(dv_kms > 0.0 && dv_kms.is_finite())
            || max_radius == 0
        {
            return vec![1.0];
        }
        let t = self.table();
        let wl = &t.wavelengths;
        let lam = lambda_a.clamp(wl[0], wl[wl.len() - 1]);
        let hi = wl.partition_point(|&w| w < lam).clamp(1, wl.len() - 1);
        let denom = wl[hi] - wl[hi - 1];
        let frac = if denom > 0.0 {
            ((lam - wl[hi - 1]) / denom).clamp(0.0, 1.0)
        } else {
            0.0
        };
        let prof_len = 2 * HALF_PIX + 1;
        let col_lo = &t.columns[hi - 1];
        let col_hi = &t.columns[hi];
        let mut prof = [0.0_f64; 2 * HALF_PIX + 1];
        let mut cdf = [0.0_f64; 2 * HALF_PIX + 2];
        let mut acc = 0.0_f64;
        for k in 0..prof_len {
            let p = (col_lo[k] + frac * (col_hi[k] - col_lo[k])).max(0.0);
            prof[k] = p;
            acc += p;
            cdf[k + 1] = acc;
        }
        let pix_kms = t.disp_a / lam * C_KMS;
        let inv_pix_kms = 1.0 / pix_kms;
        let total = acc;
        if !(total > 0.0 && total.is_finite() && inv_pix_kms.is_finite()) {
            return vec![1.0];
        }
        let area_below = |v_kms: f64| -> f64 {
            let x = v_kms * inv_pix_kms + HALF_PIX as f64 + 0.5;
            if x <= 0.0 {
                return 0.0;
            }
            let i = x.floor() as usize;
            if i >= prof_len {
                return total;
            }
            cdf[i] + (x - i as f64) * prof[i]
        };

        let capped_max = max_radius.min(MAX_SAFE_KERNEL_RADIUS);
        let radius = ((HALF_PIX as f64 + 0.5) * pix_kms / dv_kms)
            .ceil()
            .clamp(1.0, capped_max as f64) as isize;
        let klen = (2 * radius + 1) as usize;
        let mut kernel = Vec::with_capacity(klen);
        let half_dv = 0.5 * dv_kms;
        let mut prev_area = area_below((-radius as f64) * dv_kms - half_dv);
        let mut sum = 0.0_f64;
        for j in -radius..=radius {
            let next_area = area_below((j as f64) * dv_kms + half_dv);
            let w = (next_area - prev_area).max(0.0);
            kernel.push(w);
            sum += w;
            prev_area = next_area;
        }
        if !(sum > 0.0 && sum.is_finite()) {
            return vec![1.0];
        }
        // Divide directly by `sum` instead of multiplying by `1.0 / sum` so subnormal `sum` cannot overflow.
        for w in &mut kernel {
            *w /= sum;
        }
        kernel
    }

    /// Kernel half-width in grid pixels for `lambda_a`, `dv_kms`, capped by `max_radius`.
    #[inline]
    pub(crate) fn kernel_radius(self, lambda_a: f64, dv_kms: f64, max_radius: usize) -> usize {
        if !(lambda_a > 0.0 && lambda_a.is_finite())
            || !(dv_kms > 0.0 && dv_kms.is_finite())
            || max_radius == 0
        {
            return 0;
        }
        let t = self.table();
        let wl = &t.wavelengths;
        let lam = lambda_a.clamp(wl[0], wl[wl.len() - 1]);
        let pix_kms = t.disp_a / lam * C_KMS;
        let capped_max = max_radius.min(MAX_SAFE_KERNEL_RADIUS);
        ((HALF_PIX as f64 + 0.5) * pix_kms / dv_kms)
            .ceil()
            .clamp(1.0, capped_max as f64) as usize
    }

    /// Whether [`Self::convolve`] uses the cached radix-2 FFT path for a grid of `n` pixels
    /// with spacing `dv_kms` at observed wavelength `lambda_a`.
    #[inline]
    pub(crate) fn uses_fft(self, n: usize, dv_kms: f64, lambda_a: f64) -> bool {
        if n < 3 || !(dv_kms > 0.0 && dv_kms.is_finite()) || !(lambda_a > 0.0 && lambda_a.is_finite())
        {
            return false;
        }
        let radius = self.kernel_radius(lambda_a, dv_kms, MAX_CONVOLVE_RADIUS);
        should_use_fft(n, radius)
    }

    /// Convolve a normalised flux array (uniform velocity grid `dv_kms`) with this LSF.
    /// Edges are padded with the boundary value, as in the Gaussian convolver.
    ///
    /// Uses split branchless interior/boundary SIMD-friendly loops for narrow/medium kernels,
    /// and a cached radix-2 FFT convolution when the kernel half-width `R` is wide (`n * R`
    /// above the crossover threshold).
    pub fn convolve(self, flux: &[f64], dv_kms: f64, lambda_a: f64) -> Vec<f64> {
        let mut out = vec![0.0_f64; flux.len()];
        self.convolve_into(flux, dv_kms, lambda_a, &mut out);
        out
    }

    /// Convolve a normalised flux array into a pre-allocated output slice `out` (zero per-call
    /// heap allocations on the cached FFT path).
    pub fn convolve_into(self, flux: &[f64], dv_kms: f64, lambda_a: f64, out: &mut [f64]) {
        let n = flux.len();
        assert_eq!(out.len(), n, "CosLsf::convolve_into output length mismatch");
        if n < 3
            || !(dv_kms > 0.0 && dv_kms.is_finite())
            || !(lambda_a > 0.0 && lambda_a.is_finite())
        {
            out.copy_from_slice(flux);
            return;
        }
        // Keep the full tabulated COS kernel radius (capped only by `MAX_CONVOLVE_RADIUS`)
        // instead of clamping to `n`, because when `flux[0] != flux[n - 1]` on a narrow
        // window, offsets `|k| > n` still weight the opposite boundary value rather than
        // being renormalized onto the core.
        let radius = self.kernel_radius(lambda_a, dv_kms, MAX_CONVOLVE_RADIUS);
        if should_use_fft(n, radius) && flux.iter().all(|v| v.is_finite()) {
            self.convolve_fft_cached_into(flux, dv_kms, lambda_a, radius, out);
            return;
        }
        let kernel = self.kernel(lambda_a, dv_kms, MAX_CONVOLVE_RADIUS);
        let actual_radius = kernel.len() / 2;
        convolve_direct_with_kernel_into(flux, &kernel, actual_radius, out);
    }

    fn convolve_fft_cached_into(
        self,
        flux: &[f64],
        dv_kms: f64,
        lambda_a: f64,
        radius: usize,
        out: &mut [f64],
    ) {
        let n = flux.len();
        let fft_len = (n + 2 * radius).next_power_of_two();
        if fft_len > FFT_MAX_CACHED_LEN {
            self.convolve_fft_uncached_into(flux, dv_kms, lambda_a, radius, out);
            return;
        }
        let key = FftKernelKey {
            lsf: self,
            n,
            dv_bits: dv_kms.to_bits(),
            lambda_bits: lambda_a.to_bits(),
        };
        FFT_CACHE.with(|cell| {
            let mut cache_ref = cell.borrow_mut();
            let cache = &mut *cache_ref;
            // Degenerate ultra-fine `dv_kms` can collapse the CDF integral to `[1.0]` (`radius == 0`);
            // return identity instead of panicking or caching a degenerate FFT entry.
            let Some(entry) = cache.try_get_or_insert(key, || {
                let kernel = self.kernel(lambda_a, dv_kms, MAX_CONVOLVE_RADIUS);
                let actual_radius = kernel.len() / 2;
                if actual_radius == 0 {
                    return None;
                }
                let actual_fft_len = (n + 2 * actual_radius).next_power_of_two();
                Some((kernel, actual_radius, actual_fft_len))
            }) else {
                out.copy_from_slice(flux);
                return;
            };
            convolve_fft_with_cached_kernel_into(
                flux,
                &entry,
                &mut cache.scratch_re,
                &mut cache.scratch_im,
                out,
            );
        });
    }

    fn convolve_fft_uncached_into(
        self,
        flux: &[f64],
        dv_kms: f64,
        lambda_a: f64,
        _radius: usize,
        out: &mut [f64],
    ) {
        let n = flux.len();
        let kernel = self.kernel(lambda_a, dv_kms, MAX_CONVOLVE_RADIUS);
        let actual_radius = kernel.len() / 2;
        if actual_radius == 0 {
            out.copy_from_slice(flux);
            return;
        }
        let fft_len = (n + 2 * actual_radius).next_power_of_two();
        let plan = Radix2Plan::new(fft_len);
        let (k_re, k_im) = build_wrapped_kernel_spectrum(&kernel, &plan);
        let mut buf_re = Vec::new();
        let mut buf_im = Vec::new();
        convolve_fft_with_spectrum_into(
            flux,
            actual_radius,
            &plan,
            &k_re,
            &k_im,
            &mut buf_re,
            &mut buf_im,
            out,
        );
    }

    /// FWHM of the tabulated core [km/s] at `lambda_a` (wings excluded).
    /// Returns `f64::NAN` if `lambda_a` is non-positive, non-finite, or the kernel is degenerate.
    pub fn fwhm_kms(self, lambda_a: f64) -> f64 {
        if !(lambda_a > 0.0 && lambda_a.is_finite()) {
            return f64::NAN;
        }
        let dv = 0.05;
        let k = self.kernel(lambda_a, dv, 1 << 16);
        if k.len() <= 1 {
            return f64::NAN;
        }
        let peak = k.iter().cloned().fold(0.0, f64::max);
        k.iter().filter(|&&w| w >= 0.5 * peak).count() as f64 * dv
    }
}

/// Crossover decision between direct split interior/boundary convolution and cached radix-2 FFT.
#[inline]
fn should_use_fft(n: usize, radius: usize) -> bool {
    radius >= FFT_MIN_RADIUS && n.saturating_mul(radius) >= FFT_WORK_THRESHOLD
}

/// 4-wide unrolled dot product with independent accumulators so LLVM auto-vectorizes
/// the reduction into packed SIMD FMAs without a serial floating-point dependency chain.
#[inline]
fn dot_product(a: &[f64], b: &[f64]) -> f64 {
    debug_assert_eq!(a.len(), b.len());
    let mut s0 = 0.0_f64;
    let mut s1 = 0.0_f64;
    let mut s2 = 0.0_f64;
    let mut s3 = 0.0_f64;
    let (a_chunks, a_rem) = a.as_chunks::<4>();
    let (b_chunks, b_rem) = b.as_chunks::<4>();
    for (ac, bc) in a_chunks.iter().zip(b_chunks.iter()) {
        s0 += ac[0] * bc[0];
        s1 += ac[1] * bc[1];
        s2 += ac[2] * bc[2];
        s3 += ac[3] * bc[3];
    }
    let mut rem = 0.0_f64;
    for (&x, &y) in a_rem.iter().zip(b_rem.iter()) {
        rem += x * y;
    }
    (s0 + s1) + (s2 + s3) + rem
}

/// Maximum kernel length (`2 * radius + 1`) handled on the stack in direct convolution
/// with zero heap allocations.
const DIRECT_STACK_MAX_KLEN: usize = 257;

fn convolve_direct_with_buffers(
    flux: &[f64],
    k_rev: &[f64],
    prefix: &[f64],
    suffix: &[f64],
    radius: usize,
    out: &mut [f64],
) {
    let n = flux.len();
    let klen = k_rev.len();
    let left_end = radius.min(n);
    let right_start = n.saturating_sub(radius).max(left_end);

    let first_val = flux[0];
    let last_val = flux[n - 1];

    // Left boundary: `i < radius` (may also overlap right boundary when `2 * radius >= n`).
    for (i, slot) in out.iter_mut().enumerate().take(left_end) {
        let left_clamp = radius - i;
        let right_clamp_j = (radius + n - i).min(klen);
        let in_len = right_clamp_j - left_clamp;
        let mut sum = first_val * prefix[left_clamp]
            + dot_product(&flux[..in_len], &k_rev[left_clamp..right_clamp_j]);
        if right_clamp_j < klen {
            sum += last_val * suffix[right_clamp_j];
        }
        *slot = sum;
    }

    // Interior: completely branchless contiguous slice dot products.
    for i in left_end..right_start {
        out[i] = dot_product(&flux[(i - radius)..=(i + radius)], k_rev);
    }

    // Right boundary: `i >= n - radius` (and `i >= left_end`, so `i >= radius`).
    for (i, slot) in out.iter_mut().enumerate().skip(right_start) {
        let flux_lo = i - radius;
        let right_clamp_j = radius + n - i;
        let in_len = right_clamp_j;
        *slot = dot_product(&flux[flux_lo..(flux_lo + in_len)], &k_rev[..right_clamp_j])
            + last_val * suffix[right_clamp_j];
    }
}

/// Direct edge-clamped 1D convolution split into branchless interior and boundary regions,
/// writing into a pre-allocated output slice `out`.
fn convolve_direct_with_kernel_into(
    flux: &[f64],
    kernel: &[f64],
    radius: usize,
    out: &mut [f64],
) {
    let n = flux.len();
    let klen = kernel.len();
    if radius == 0 || klen <= 1 {
        out.copy_from_slice(flux);
        return;
    }
    debug_assert_eq!(klen, 2 * radius + 1);
    debug_assert_eq!(out.len(), n);

    // True convolution computes `out[i] = sum_{j=0}^{klen-1} flux[i - (j - radius)] * kernel[j]`,
    // which equals `sum_{m=0}^{klen-1} flux[i + m - radius] * k_rev[m]` with
    // `k_rev[m] = kernel[klen - 1 - m]`. Reversing `kernel` preserves asymmetric COS LSF wing
    // orientation while keeping contiguous forward dot products.
    if klen <= DIRECT_STACK_MAX_KLEN {
        let mut k_rev = [0.0_f64; DIRECT_STACK_MAX_KLEN];
        let mut prefix = [0.0_f64; DIRECT_STACK_MAX_KLEN + 1];
        let mut suffix = [0.0_f64; DIRECT_STACK_MAX_KLEN + 1];
        let mut p_acc = 0.0_f64;
        for (m, &w) in kernel.iter().rev().enumerate() {
            k_rev[m] = w;
            p_acc += w;
            prefix[m + 1] = p_acc;
        }
        let mut s_acc = 0.0_f64;
        for j in (0..klen).rev() {
            s_acc += k_rev[j];
            suffix[j] = s_acc;
        }
        convolve_direct_with_buffers(
            flux,
            &k_rev[..klen],
            &prefix[..=klen],
            &suffix[..=klen],
            radius,
            out,
        );
        return;
    }

    let k_rev: Vec<f64> = kernel.iter().rev().copied().collect();
    let mut prefix = Vec::with_capacity(klen + 1);
    let mut acc = 0.0_f64;
    prefix.push(0.0);
    for &w in &k_rev {
        acc += w;
        prefix.push(acc);
    }
    let mut suffix = vec![0.0_f64; klen + 1];
    let mut s_acc = 0.0_f64;
    for j in (0..klen).rev() {
        s_acc += k_rev[j];
        suffix[j] = s_acc;
    }
    convolve_direct_with_buffers(flux, &k_rev, &prefix, &suffix, radius, out);
}

#[cfg(test)]
fn convolve_direct_with_kernel(flux: &[f64], kernel: &[f64], radius: usize) -> Vec<f64> {
    let mut out = vec![0.0_f64; flux.len()];
    convolve_direct_with_kernel_into(flux, kernel, radius, &mut out);
    out
}

/// Precomputed radix-2 Cooley-Tukey FFT plan with exact per-stage trig twiddles.
pub(crate) struct Radix2Plan {
    n: usize,
    bit_rev: Vec<usize>,
    tw_re: Vec<f64>,
    tw_im: Vec<f64>,
}

impl Radix2Plan {
    pub(crate) fn new(n: usize) -> Self {
        debug_assert!(n.is_power_of_two() && n >= 2);
        let shift = n.trailing_zeros();
        let mut bit_rev = vec![0usize; n];
        for (i, slot) in bit_rev.iter_mut().enumerate() {
            *slot = i.reverse_bits() >> (usize::BITS - shift);
        }
        let mut tw_re = Vec::with_capacity(n - 1);
        let mut tw_im = Vec::with_capacity(n - 1);
        let mut half = 1usize;
        while half < n {
            let len = half << 1;
            let step = -2.0 * PI / (len as f64);
            for k in 0..half {
                let ang = step * (k as f64);
                tw_re.push(ang.cos());
                tw_im.push(ang.sin());
            }
            half = len;
        }
        Self {
            n,
            bit_rev,
            tw_re,
            tw_im,
        }
    }

    pub(crate) fn fft_inplace<const INVERSE: bool>(&self, re: &mut [f64], im: &mut [f64]) {
        let n = self.n;
        debug_assert_eq!(re.len(), n);
        debug_assert_eq!(im.len(), n);

        for (i, &j) in self.bit_rev.iter().enumerate() {
            if i < j {
                re.swap(i, j);
                im.swap(i, j);
            }
        }

        let mut half = 1usize;
        while half < n {
            let len = half << 1;
            let offset = half - 1;
            let stage_re = &self.tw_re[offset..offset + half];
            let stage_im = &self.tw_im[offset..offset + half];
            let mut start = 0usize;
            while start < n {
                let (re_lo, re_hi) = re[start..start + len].split_at_mut(half);
                let (im_lo, im_hi) = im[start..start + len].split_at_mut(half);
                for k in 0..half {
                    let wr = stage_re[k];
                    let wi = if INVERSE { -stage_im[k] } else { stage_im[k] };
                    let xr = re_hi[k];
                    let xi = im_hi[k];
                    let tr = xr * wr - xi * wi;
                    let ti = xr * wi + xi * wr;
                    let ur = re_lo[k];
                    let ui = im_lo[k];
                    re_lo[k] = ur + tr;
                    im_lo[k] = ui + ti;
                    re_hi[k] = ur - tr;
                    im_hi[k] = ui - ti;
                }
                start += len;
            }
            half = len;
        }

        if INVERSE {
            let inv_n = 1.0 / (n as f64);
            for k in 0..n {
                re[k] *= inv_n;
                im[k] *= inv_n;
            }
        }
    }
}

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
struct FftKernelKey {
    lsf: CosLsf,
    n: usize,
    dv_bits: u64,
    lambda_bits: u64,
}

struct CachedFftKernel {
    key: FftKernelKey,
    radius: usize,
    plan: Rc<Radix2Plan>,
    k_re: Vec<f64>,
    k_im: Vec<f64>,
}

impl CachedFftKernel {
    fn approx_bytes(&self) -> usize {
        (self.k_re.len() + self.k_im.len()) * std::mem::size_of::<f64>()
    }
}

fn build_wrapped_kernel_spectrum(kernel: &[f64], plan: &Radix2Plan) -> (Vec<f64>, Vec<f64>) {
    let fft_len = plan.n;
    let klen = kernel.len();
    if klen == 0 {
        return (vec![0.0_f64; fft_len], vec![0.0_f64; fft_len]);
    }
    // Place `k_rev[m] = kernel[klen - 1 - m]` in circular order so circular convolution on
    // the left-padded array `x[i + m] = flux[i + m - radius]` computes true convolution
    // `out[i] = sum_{k=-radius}^{+radius} flux[i - k] * kernel[k + radius]` without wrap-around:
    // `b[0] = k_rev[0] = kernel[klen - 1]`, `b[fft_len - m] = k_rev[m] = kernel[klen - 1 - m]`.
    let mut k_re = vec![0.0_f64; fft_len];
    let mut k_im = vec![0.0_f64; fft_len];
    k_re[0] = kernel[klen - 1];
    for m in 1..klen {
        k_re[fft_len - m] = kernel[klen - 1 - m];
    }
    plan.fft_inplace::<false>(&mut k_re, &mut k_im);
    (k_re, k_im)
}

struct FftCache {
    plans: Vec<Rc<Radix2Plan>>,
    kernels: Vec<Rc<CachedFftKernel>>,
    scratch_re: Vec<f64>,
    scratch_im: Vec<f64>,
}

impl FftCache {
    fn new() -> Self {
        Self {
            plans: Vec::new(),
            kernels: Vec::new(),
            scratch_re: Vec::new(),
            scratch_im: Vec::new(),
        }
    }

    fn cached_kernel_bytes(&self) -> usize {
        self.kernels.iter().map(|e| e.approx_bytes()).sum()
    }

    fn get_or_build_plan(&mut self, fft_len: usize) -> Rc<Radix2Plan> {
        if let Some(pos) = self.plans.iter().position(|p| p.n == fft_len) {
            let plan = self.plans.remove(pos);
            self.plans.push(Rc::clone(&plan));
            return plan;
        }
        let plan = Rc::new(Radix2Plan::new(fft_len));
        if fft_len <= FFT_MAX_CACHED_LEN {
            if self.plans.len() >= FFT_PLAN_CACHE_CAP {
                self.plans.remove(0);
            }
            self.plans.push(Rc::clone(&plan));
        }
        plan
    }

    fn try_get_or_insert<F>(
        &mut self,
        key: FftKernelKey,
        build_kernel: F,
    ) -> Option<Rc<CachedFftKernel>>
    where
        F: FnOnce() -> Option<(Vec<f64>, usize, usize)>,
    {
        if let Some(pos) = self.kernels.iter().position(|e| e.key == key) {
            let entry = self.kernels.remove(pos);
            self.kernels.push(Rc::clone(&entry));
            return Some(entry);
        }

        let (kernel, radius, fft_len) = build_kernel()?;
        let plan = self.get_or_build_plan(fft_len);
        let (k_re, k_im) = build_wrapped_kernel_spectrum(&kernel, &plan);

        let entry = Rc::new(CachedFftKernel {
            key,
            radius,
            plan,
            k_re,
            k_im,
        });
        let entry_bytes = entry.approx_bytes();
        if fft_len <= FFT_MAX_CACHED_LEN && entry_bytes <= FFT_KERNEL_CACHE_MAX_BYTES {
            while !self.kernels.is_empty()
                && (self.kernels.len() >= FFT_KERNEL_CACHE_CAP
                    || self.cached_kernel_bytes() + entry_bytes > FFT_KERNEL_CACHE_MAX_BYTES)
            {
                self.kernels.remove(0);
            }
            self.kernels.push(Rc::clone(&entry));
        }
        Some(entry)
    }
}

thread_local! {
    static FFT_CACHE: RefCell<FftCache> = RefCell::new(FftCache::new());
}

/// Edge-clamped linear convolution via cached radix-2 FFT, writing into `out`.
fn convolve_fft_with_cached_kernel_into(
    flux: &[f64],
    cached: &CachedFftKernel,
    buf_re: &mut Vec<f64>,
    buf_im: &mut Vec<f64>,
    out: &mut [f64],
) {
    convolve_fft_with_spectrum_into(
        flux,
        cached.radius,
        &cached.plan,
        &cached.k_re,
        &cached.k_im,
        buf_re,
        buf_im,
        out,
    );
}

#[cfg(test)]
fn convolve_fft_with_cached_kernel(
    flux: &[f64],
    cached: &CachedFftKernel,
    buf_re: &mut Vec<f64>,
    buf_im: &mut Vec<f64>,
) -> Vec<f64> {
    let mut out = vec![0.0_f64; flux.len()];
    convolve_fft_with_cached_kernel_into(flux, cached, buf_re, buf_im, &mut out);
    out
}

#[allow(clippy::too_many_arguments)]
fn convolve_fft_with_spectrum_into(
    flux: &[f64],
    radius: usize,
    plan: &Radix2Plan,
    k_re: &[f64],
    k_im: &[f64],
    buf_re: &mut Vec<f64>,
    buf_im: &mut Vec<f64>,
    out: &mut [f64],
) {
    let n = flux.len();
    let fft_len = plan.n;
    debug_assert!(fft_len >= n + 2 * radius);
    debug_assert_eq!(out.len(), n);

    buf_re.resize(fft_len, 0.0);
    buf_im.resize(fft_len, 0.0);

    let first_val = flux[0];
    let last_val = flux[n - 1];
    buf_re[..radius].fill(first_val);
    buf_re[radius..radius + n].copy_from_slice(flux);
    buf_re[radius + n..n + 2 * radius].fill(last_val);
    buf_re[n + 2 * radius..fft_len].fill(0.0);
    buf_im[..fft_len].fill(0.0);

    plan.fft_inplace::<false>(&mut buf_re[..fft_len], &mut buf_im[..fft_len]);

    for k in 0..fft_len {
        let ar = buf_re[k];
        let ai = buf_im[k];
        let br = k_re[k];
        let bi = k_im[k];
        buf_re[k] = ar * br - ai * bi;
        buf_im[k] = ar * bi + ai * br;
    }

    plan.fft_inplace::<true>(&mut buf_re[..fft_len], &mut buf_im[..fft_len]);

    out.copy_from_slice(&buf_re[..n]);
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn raw_columns_integrate_to_one() {
        for lsf in [CosLsf::CosG130mLp4, CosLsf::CosG160mLp4] {
            for col in &lsf.table().columns {
                let s: f64 = col.iter().sum();
                assert!((s - 1.0).abs() < 2e-3, "{lsf:?} column sum {s}");
            }
        }
    }

    #[test]
    fn kernel_is_normalised_and_centred() {
        for dv in [0.5, 2.0, 7.5] {
            let k = CosLsf::CosG130mLp4.kernel(1260.4, dv, 1 << 16);
            assert_eq!(k.len() % 2, 1);
            assert!((k.iter().sum::<f64>() - 1.0).abs() < 1e-12);
            let peak = k.iter().cloned().fold(0.0, f64::max);
            assert_eq!(k[k.len() / 2], peak, "peak at zero offset for dv={dv}");
        }
    }

    #[test]
    fn core_matches_published_resolution_and_wings_carry_power() {
        // Core FWHM of the STScI LP4 tables (COS IHB Table 5.1 quotes R ~ 12,000-20,000):
        // 20.2 km/s for G130M at 1300 A and 19.5 km/s for G160M at 1550 A.
        for (lsf, lam, want) in
            [(CosLsf::CosG130mLp4, 1300.0, 20.2), (CosLsf::CosG160mLp4, 1550.0, 19.5)]
        {
            let fwhm = lsf.fwhm_kms(lam);
            assert!((fwhm - want).abs() < 1.0, "{lsf:?} FWHM {fwhm} km/s, want {want}");
            // Power beyond +-1 FWHM: a Gaussian keeps ~2%; the raw COS tables give ~20%.
            let dv = 0.25;
            let k = lsf.kernel(lam, dv, 1 << 16);
            let mid = (k.len() / 2) as f64;
            let outside: f64 = k
                .iter()
                .enumerate()
                .filter(|(j, _)| ((*j as f64 - mid) * dv).abs() > fwhm)
                .map(|(_, w)| w)
                .sum();
            assert!(outside > 0.12, "{lsf:?} wing power {outside}");
        }
    }

    #[test]
    fn convolution_conserves_weak_line_equivalent_width() {
        let dv = 1.0;
        let flux: Vec<f64> = (0..1201)
            .map(|i| {
                let v = (i as f64 - 600.0) * dv;
                1.0 - 0.05 * (-(v / 10.0).powi(2)).exp()
            })
            .collect();
        let ew = |f: &[f64]| f.iter().map(|x| 1.0 - x).sum::<f64>();
        let out = CosLsf::CosG160mLp4.convolve(&flux, dv, 1548.2);
        let rel = (ew(&out) - ew(&flux)).abs() / ew(&flux);
        assert!(rel < 1e-6, "EW change {rel}");
        let min = |f: &[f64]| f.iter().cloned().fold(1.0, f64::min);
        assert!(min(&out) > min(&flux), "LSF must make the line shallower");
    }

    #[test]
    fn out_of_band_wavelength_uses_band_edge() {
        let edge = CosLsf::CosG130mLp4.kernel(1134.0, 2.0, 1 << 16);
        assert_eq!(CosLsf::CosG130mLp4.kernel(1031.9, 2.0, 1 << 16), edge);
    }

    #[test]
    fn fuv_window_excludes_euv_xray_and_nuv_lines() {
        assert!(CosLsf::covers(1031.9) && CosLsf::covers(1548.2));
        for lam in [770.4, 21.6, 2796.4] {
            assert!(!CosLsf::covers(lam), "{lam} A is outside COS FUV");
        }
    }

    #[test]
    fn table_covers_matches_each_grating_table_extent() {
        let (g130, g160) = (CosLsf::CosG130mLp4, CosLsf::CosG160mLp4);
        assert!(g130.table_covers(1134.0) && g130.table_covers(1430.0));
        assert!(!g130.table_covers(1133.9) && !g130.table_covers(1430.1));
        assert!(g160.table_covers(1420.0) && g160.table_covers(1782.0));
        assert!(!g160.table_covers(1215.67) && !g160.table_covers(1922.0));
    }

    #[test]
    fn tiny_dv_kernel_stays_bounded() {
        // A near-zero velocity step would ask for ~1e11 taps without the cap.
        let k = CosLsf::CosG130mLp4.kernel(1300.0, 1e-9, 601);
        assert_eq!(k.len(), 2 * 601 + 1);
        assert!((k.iter().sum::<f64>() - 1.0).abs() < 1e-12);
        let flux = vec![1.0; 601];
        let out = CosLsf::CosG130mLp4.convolve(&flux, 1e-9, 1300.0);
        assert_eq!(out.len(), 601);
        assert!(out.iter().all(|f| (f - 1.0).abs() < 1e-12));
        assert_eq!(CosLsf::CosG130mLp4.convolve(&flux, f64::NAN, 1300.0), flux);
    }

    #[test]
    fn serde_names() {
        let s = serde_json::to_string(&CosLsf::CosG130mLp4).unwrap();
        assert_eq!(s, "\"cos_g130m_lp4\"");
        let back: CosLsf = serde_json::from_str("\"cos_g160m_lp4\"").unwrap();
        assert_eq!(back, CosLsf::CosG160mLp4);
    }

    /// Reference O(n * R) clamped-gather true convolution:
    /// `out[i] = sum_{j=0}^{2*R} flux[i - (j - R)] * kernel[j]`.
    fn convolve_reference(flux: &[f64], kernel: &[f64]) -> Vec<f64> {
        let n = flux.len();
        let radius = (kernel.len() / 2) as isize;
        let last = n as isize - 1;
        (0..n as isize)
            .map(|i| {
                kernel
                    .iter()
                    .enumerate()
                    .map(|(j, &w)| flux[(i - (j as isize - radius)).clamp(0, last) as usize] * w)
                    .sum()
            })
            .collect()
    }

    fn synthetic_asymmetric_flux(n: usize) -> Vec<f64> {
        (0..n)
            .map(|i| {
                let x = i as f64 / (n.saturating_sub(1).max(1) as f64);
                // Non-constant boundaries (left ~0.35, right ~1.18), multi-component absorption,
                // and high-frequency ripple to stress asymmetric LSF wings and edge clamping.
                let continuum = 0.35 + 0.83 * x;
                let line1 = 0.65 * (-((x - 0.18) / 0.015).powi(2)).exp();
                let line2 = 0.45 * (-((x - 0.52) / 0.04).powi(2)).exp();
                let edge_dip = 0.25 * (-((x - 0.96) / 0.012).powi(2)).exp();
                let ripple = 0.04 * (37.0 * x).sin();
                continuum - line1 - line2 - edge_dip + ripple
            })
            .collect()
    }

    #[test]
    fn direct_and_fft_match_reference_across_narrow_medium_and_wide_kernels() {
        // Cases spanning narrow (direct), medium (around crossover), and wide (cached FFT)
        // kernels for both G130M and G160M, including odd/even lengths and band edges.
        let cases: &[(CosLsf, f64, f64, usize, bool)] = &[
            // Narrow kernels (direct path)
            (CosLsf::CosG130mLp4, 1260.4, 40.0, 257, false),
            (CosLsf::CosG160mLp4, 1548.2, 25.0, 512, false),
            (CosLsf::CosG130mLp4, 1134.0, 15.0, 400, false),
            // Medium kernels (direct path near crossover)
            (CosLsf::CosG130mLp4, 1300.0, 6.0, 700, false),
            (CosLsf::CosG160mLp4, 1600.0, 5.0, 800, false),
            // Wide kernels (cached radix-2 FFT path)
            (CosLsf::CosG130mLp4, 1215.67, 2.0, 1024, true),
            (CosLsf::CosG160mLp4, 1548.2, 1.0, 1501, true),
            (CosLsf::CosG130mLp4, 1334.5, 0.5, 2048, true),
            (CosLsf::CosG160mLp4, 1670.8, 0.4, 2500, true),
        ];

        for &(lsf, lam, dv, n, expect_fft) in cases {
            let radius = lsf.kernel_radius(lam, dv, n);
            let kernel = lsf.kernel(lam, dv, MAX_CONVOLVE_RADIUS);
            assert_eq!(radius, kernel.len() / 2, "radius mismatch for {lsf:?} lam={lam} dv={dv}");
            assert_eq!(
                should_use_fft(n, radius),
                expect_fft,
                "path selection mismatch for {lsf:?} n={n} R={radius}"
            );

            let flux = synthetic_asymmetric_flux(n);
            let ref_out = convolve_reference(&flux, &kernel);
            let got = lsf.convolve(&flux, dv, lam);
            assert_eq!(got.len(), n);

            let max_diff = got
                .iter()
                .zip(&ref_out)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f64, f64::max);
            assert!(
                max_diff < 1e-12,
                "{lsf:?} lam={lam} dv={dv} n={n} R={radius} fft={expect_fft}: max_diff={max_diff:.3e}"
            );

            // Also cross-check the direct split-loop path explicitly on wide kernels.
            if expect_fft {
                let direct_out = convolve_direct_with_kernel(&flux, &kernel, radius);
                let direct_diff = direct_out
                    .iter()
                    .zip(&ref_out)
                    .map(|(a, b)| (a - b).abs())
                    .fold(0.0_f64, f64::max);
                assert!(
                    direct_diff < 1e-12,
                    "direct split loop mismatch for n={n} R={radius}: {direct_diff:.3e}"
                );
            }
        }
    }

    #[test]
    fn boundary_and_large_radius_edge_cases_match_reference() {
        // Test tiny arrays and `2 * R >= n` / `R == n` where left and right boundaries overlap.
        for &(n, dv) in &[
            (3, 50.0),
            (3, 0.1),
            (4, 1.0),
            (7, 0.5),
            (17, 0.2),
            (65, 0.5),
            (300, 0.2), // R == 300 == n, n * R = 90_000 -> FFT with R == n
        ] {
            let lsf = CosLsf::CosG130mLp4;
            let lam = 1260.4;
            let flux = synthetic_asymmetric_flux(n);
            let kernel = lsf.kernel(lam, dv, MAX_CONVOLVE_RADIUS);
            let ref_out = convolve_reference(&flux, &kernel);
            let got = lsf.convolve(&flux, dv, lam);

            let max_diff = got
                .iter()
                .zip(&ref_out)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f64, f64::max);
            assert!(
                max_diff < 1e-12,
                "edge case n={n} dv={dv} R={}: max_diff={max_diff:.3e}",
                kernel.len() / 2
            );
        }
    }

    #[test]
    fn asymmetric_kernel_orientation_preserved_in_direct_and_fft() {
        // Strongly asymmetric synthetic kernel: catches any sign/reversal bug in FFT wrapping
        // or direct boundary indexing immediately.
        let radius = 80usize;
        let klen = 2 * radius + 1;
        let mut kernel = vec![0.0_f64; klen];
        for (j, w) in kernel.iter_mut().enumerate() {
            let d = j as f64 - radius as f64;
            *w = if d < 0.0 {
                0.2 * (d / 12.0).exp()
            } else {
                1.0 * (-d / 28.0).exp()
            };
        }
        let sum: f64 = kernel.iter().sum();
        for w in &mut kernel {
            *w /= sum;
        }

        let n = 1024usize;
        let mut flux = vec![0.25_f64; n];
        flux[0] = 0.9;
        flux[300] = 2.5;
        flux[n - 1] = 0.7;

        let ref_out = convolve_reference(&flux, &kernel);
        let direct_out = convolve_direct_with_kernel(&flux, &kernel, radius);

        let fft_len = (n + 2 * radius).next_power_of_two();
        let plan = Rc::new(Radix2Plan::new(fft_len));
        let (k_re, k_im) = build_wrapped_kernel_spectrum(&kernel, &plan);
        let cached = CachedFftKernel {
            key: FftKernelKey {
                lsf: CosLsf::CosG130mLp4,
                n,
                dv_bits: 1.0_f64.to_bits(),
                lambda_bits: 1300.0_f64.to_bits(),
            },
            radius,
            plan,
            k_re,
            k_im,
        };
        let mut buf_re = Vec::new();
        let mut buf_im = Vec::new();
        let fft_out = convolve_fft_with_cached_kernel(&flux, &cached, &mut buf_re, &mut buf_im);

        let direct_diff = direct_out
            .iter()
            .zip(&ref_out)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        let fft_diff = fft_out
            .iter()
            .zip(&ref_out)
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);

        assert!(direct_diff < 1e-12, "asymmetric direct_diff={direct_diff:.3e}");
        assert!(fft_diff < 1e-12, "asymmetric fft_diff={fft_diff:.3e}");
    }

    #[test]
    fn fft_cache_hit_and_eviction_are_deterministic() {
        let n = 1024usize;
        let flux = synthetic_asymmetric_flux(n);
        let dv = 1.0;

        // First call populates cache; second call hits cache and must match bit-for-bit.
        let first = CosLsf::CosG130mLp4.convolve(&flux, dv, 1260.4);
        let second = CosLsf::CosG130mLp4.convolve(&flux, dv, 1260.4);
        assert_eq!(first, second);

        // Exceed FFT_KERNEL_CACHE_CAP to exercise LRU eviction without error.
        for k in 0..(FFT_KERNEL_CACHE_CAP + 4) {
            let lam = 1150.0 + k as f64 * 10.0;
            let out = CosLsf::CosG130mLp4.convolve(&flux, dv, lam);
            assert_eq!(out.len(), n);
        }

        // Recomputing after eviction must still match the original output bit-for-bit.
        let after_evict = CosLsf::CosG130mLp4.convolve(&flux, dv, 1260.4);
        assert_eq!(first, after_evict);
    }

    fn assert_matches_reference_with_non_finite(got: &[f64], ref_out: &[f64], label: &str) {
        assert_eq!(got.len(), ref_out.len(), "{label}: length mismatch");
        for (i, (&g, &r)) in got.iter().zip(ref_out.iter()).enumerate() {
            if r.is_finite() {
                assert!(
                    g.is_finite() && (g - r).abs() < 1e-12,
                    "{label} idx={i}: expected finite {r}, got {g} (diff={:.3e})",
                    (g - r).abs()
                );
            } else {
                // Collapsed boundary prefix/suffix sums turn `Inf * w + Inf * 0.0` into
                // `Inf * (w + 0.0) = Inf`, so non-finite taps within +-radius may yield
                // either Inf or NaN while finite pixels outside +-radius must match exactly.
                assert!(
                    !g.is_finite(),
                    "{label} idx={i}: expected non-finite (ref={r}), got finite {g}"
                );
            }
        }
    }

    #[test]
    fn non_finite_flux_matches_reference_in_direct_and_fft_regimes() {
        let lsf = CosLsf::CosG130mLp4;
        let lam = 1260.4;

        // 1. Direct regime (2 * R < n): non-finite at flux[n - 1] must NOT poison 0..R.
        let n_direct = 257usize;
        let dv_direct = 25.0;
        let r_direct = lsf.kernel_radius(lam, dv_direct, n_direct);
        assert!(!should_use_fft(n_direct, r_direct));
        assert!(2 * r_direct < n_direct);
        let k_direct = lsf.kernel(lam, dv_direct, n_direct);

        for (bad_idx, bad_val) in [
            (n_direct - 1, f64::INFINITY),
            (n_direct - 1, f64::NEG_INFINITY),
            (n_direct - 1, f64::NAN),
            (0, f64::INFINITY),
            (n_direct / 2, f64::NAN),
            (n_direct / 2, f64::INFINITY),
        ] {
            let mut flux = synthetic_asymmetric_flux(n_direct);
            flux[bad_idx] = bad_val;
            let ref_out = convolve_reference(&flux, &k_direct);
            let got = lsf.convolve(&flux, dv_direct, lam);
            assert_matches_reference_with_non_finite(
                &got,
                &ref_out,
                &format!("direct bad_idx={bad_idx} bad_val={bad_val}"),
            );
            // Explicitly assert left boundary stays finite when only flux[n - 1] is non-finite.
            if bad_idx == n_direct - 1 {
                assert!(
                    got[..r_direct].iter().all(|v| v.is_finite()),
                    "left boundary poisoned by flux[n-1]={bad_val}"
                );
            }
        }

        // 2. Wide-kernel FFT-eligible regime: non-finite flux must fall back to direct
        //    so NaN/Inf stays localized to +-radius instead of poisoning the whole array.
        let n_wide = 1024usize;
        let dv_wide = 2.0;
        let r_wide = lsf.kernel_radius(lam, dv_wide, n_wide);
        assert!(should_use_fft(n_wide, r_wide));
        assert!(2 * r_wide < n_wide);
        let k_wide = lsf.kernel(lam, dv_wide, n_wide);

        for (bad_idx, bad_val) in [
            (n_wide - 1, f64::INFINITY),
            (n_wide - 1, f64::NAN),
            (n_wide / 2, f64::NAN),
            (n_wide / 2, f64::NEG_INFINITY),
        ] {
            let mut flux = synthetic_asymmetric_flux(n_wide);
            flux[bad_idx] = bad_val;
            let ref_out = convolve_reference(&flux, &k_wide);
            let got = lsf.convolve(&flux, dv_wide, lam);
            assert_matches_reference_with_non_finite(
                &got,
                &ref_out,
                &format!("wide bad_idx={bad_idx} bad_val={bad_val}"),
            );
            // Pixels strictly beyond +-radius of bad_idx must remain finite.
            if bad_idx == n_wide - 1 {
                assert!(got[..r_wide].iter().all(|v| v.is_finite()));
            } else {
                assert!(got[0].is_finite() && got[n_wide - 1].is_finite());
            }
        }
    }

    #[test]
    fn fft_cache_bounds_memory_for_oversized_and_many_large_grids() {
        // Run on a dedicated thread so FFT_CACHE starts clean.
        std::thread::spawn(|| {
            let lsf = CosLsf::CosG130mLp4;
            let lam = 1260.4;
            let dv = 5.0;

            // Oversized grid: n == FFT_MAX_CACHED_LEN, so n + 2*R > FFT_MAX_CACHED_LEN
            // and fft_len == 2 * FFT_MAX_CACHED_LEN. Must still use FFT accurately without
            // caching the plan/kernel or growing thread-local scratch buffers.
            let n_big = FFT_MAX_CACHED_LEN;
            let r_big = lsf.kernel_radius(lam, dv, n_big);
            assert!(should_use_fft(n_big, r_big));
            assert!((n_big + 2 * r_big).next_power_of_two() > FFT_MAX_CACHED_LEN);

            let flux_big = synthetic_asymmetric_flux(n_big);
            let got_big = lsf.convolve(&flux_big, dv, lam);
            let k_big = lsf.kernel(lam, dv, n_big);
            let direct_big = convolve_direct_with_kernel(&flux_big, &k_big, r_big);
            let max_diff = got_big
                .iter()
                .zip(&direct_big)
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f64, f64::max);
            assert!(max_diff < 1e-12, "oversized uncached FFT diff={max_diff:.3e}");

            FFT_CACHE.with(|cell| {
                let cache = cell.borrow();
                assert!(cache.plans.is_empty(), "oversized plan must not be cached");
                assert!(cache.kernels.is_empty(), "oversized kernel must not be cached");
                assert_eq!(cache.scratch_re.capacity(), 0, "oversized scratch_re retained");
                assert_eq!(cache.scratch_im.capacity(), 0, "oversized scratch_im retained");
            });

            // Many max-cacheable grids (fft_len == FFT_MAX_CACHED_LEN, 1 MiB per kernel):
            // byte budget must cap retained kernel memory and scratch buffers.
            let n_max_cached = 40_000usize;
            let r_cached = lsf.kernel_radius(lam, dv, n_max_cached);
            assert!(should_use_fft(n_max_cached, r_cached));
            assert_eq!(
                (n_max_cached + 2 * r_cached).next_power_of_two(),
                FFT_MAX_CACHED_LEN
            );
            let flux_cached = synthetic_asymmetric_flux(n_max_cached);
            for k in 0..8 {
                let out = lsf.convolve(&flux_cached, dv, 1150.0 + k as f64 * 15.0);
                assert_eq!(out.len(), n_max_cached);
            }

            FFT_CACHE.with(|cell| {
                let cache = cell.borrow();
                assert!(
                    cache.cached_kernel_bytes() <= FFT_KERNEL_CACHE_MAX_BYTES,
                    "kernel cache bytes {} exceeded budget {}",
                    cache.cached_kernel_bytes(),
                    FFT_KERNEL_CACHE_MAX_BYTES
                );
                assert!(cache.kernels.len() <= FFT_KERNEL_CACHE_CAP);
                assert!(cache.plans.iter().all(|p| p.n <= FFT_MAX_CACHED_LEN));
                assert!(cache.scratch_re.capacity() <= FFT_MAX_CACHED_LEN);
                assert!(cache.scratch_im.capacity() <= FFT_MAX_CACHED_LEN);
            });
        })
        .join()
        .expect("fft cache memory-bound test thread panicked");
    }

    #[test]
    fn test_convolve_into_matches_convolve_direct_and_fft() {
        let lsf = CosLsf::CosG130mLp4;
        let lam = 1260.4;
        // Direct path (coarse dv)
        let flux_direct = synthetic_asymmetric_flux(256);
        let expected_direct = lsf.convolve(&flux_direct, 5.0, lam);
        let mut got_direct = vec![0.0; flux_direct.len()];
        lsf.convolve_into(&flux_direct, 5.0, lam, &mut got_direct);
        assert_eq!(got_direct, expected_direct);

        // Cached FFT path (fine dv)
        let flux_fft = synthetic_asymmetric_flux(2048);
        assert!(lsf.uses_fft(flux_fft.len(), 0.25, lam));
        let expected_fft = lsf.convolve(&flux_fft, 0.25, lam);
        let mut got_fft = vec![0.0; flux_fft.len()];
        lsf.convolve_into(&flux_fft, 0.25, lam, &mut got_fft);
        assert_eq!(got_fft, expected_fft);
    }

    #[test]
    fn delta_impulse_preserves_asymmetric_cos_lsf_wing_orientation() {
        // True convolution of a delta spike at i0 with kernel L(k * dv) must place
        // L(+k * dv) = kernel[radius + k] at out[i0 + k], NOT mirror-flipped L(-k * dv).
        let radius = 40usize;
        let klen = 2 * radius + 1;
        let mut kernel = vec![0.0_f64; klen];
        for (j, w) in kernel.iter_mut().enumerate() {
            let d = j as f64 - radius as f64;
            // Strong positive-offset wing, weak negative-offset wing
            *w = if d < 0.0 {
                0.1 * (d / 6.0).exp()
            } else {
                1.0 * (-d / 18.0).exp()
            };
        }
        let sum: f64 = kernel.iter().sum();
        for w in &mut kernel {
            *w /= sum;
        }

        let n = 512usize;
        let i0 = 256usize;
        let mut impulse = vec![0.0_f64; n];
        impulse[i0] = 1.0;

        // Direct path
        let direct = convolve_direct_with_kernel(&impulse, &kernel, radius);
        // FFT path
        let fft_len = (n + 2 * radius).next_power_of_two();
        let plan = Rc::new(Radix2Plan::new(fft_len));
        let (k_re, k_im) = build_wrapped_kernel_spectrum(&kernel, &plan);
        let cached = CachedFftKernel {
            key: FftKernelKey {
                lsf: CosLsf::CosG130mLp4,
                n,
                dv_bits: 1.0_f64.to_bits(),
                lambda_bits: 1260.4_f64.to_bits(),
            },
            radius,
            plan,
            k_re,
            k_im,
        };
        let mut buf_re = Vec::new();
        let mut buf_im = Vec::new();
        let fft = convolve_fft_with_cached_kernel(&impulse, &cached, &mut buf_re, &mut buf_im);

        for k in -(radius as isize)..=(radius as isize) {
            let idx = (i0 as isize + k) as usize;
            let expected = kernel[(radius as isize + k) as usize];
            assert!(
                (direct[idx] - expected).abs() < 1e-13,
                "direct impulse mismatch at k={k}: got={} vs expected={expected}",
                direct[idx]
            );
            assert!(
                (fft[idx] - expected).abs() < 1e-13,
                "fft impulse mismatch at k={k}: got={} vs expected={expected}",
                fft[idx]
            );
        }
        // Confirm positive wing is strictly larger than negative wing (not mirror-flipped)
        assert!(direct[i0 + 10] > 3.0 * direct[i0 - 10]);
        assert!(fft[i0 + 10] > 3.0 * fft[i0 - 10]);
    }

    #[test]
    fn golden_parity_kernel_and_direct_convolve_within_1e12() {
        for (lsf, lam) in [
            (CosLsf::CosG130mLp4, 1260.4221),
            (CosLsf::CosG160mLp4, 1548.195),
        ] {
            for dv_kms in [5.0, 2.0, 0.75] {
                let got_k = lsf.kernel(lam, dv_kms, 256);

                // Unoptimized reference kernel evaluation (two area_below calls per bin).
                let t = lsf.table();
                let wl = &t.wavelengths;
                let lam_c = lam.clamp(wl[0], wl[wl.len() - 1]);
                let hi = wl.partition_point(|&w| w < lam_c).clamp(1, wl.len() - 1);
                let frac = ((lam_c - wl[hi - 1]) / (wl[hi] - wl[hi - 1])).clamp(0.0, 1.0);
                let prof: Vec<f64> = t.columns[hi - 1]
                    .iter()
                    .zip(&t.columns[hi])
                    .map(|(a, b)| (a + frac * (b - a)).max(0.0))
                    .collect();
                let pix_kms = t.disp_a / lam_c * C_KMS;
                let mut cdf = Vec::with_capacity(prof.len() + 1);
                cdf.push(0.0);
                for p in &prof {
                    cdf.push(cdf[cdf.len() - 1] + p);
                }
                let total = cdf[prof.len()];
                let area_below = |v_kms: f64| -> f64 {
                    let x = v_kms / pix_kms + HALF_PIX as f64 + 0.5;
                    if x <= 0.0 {
                        return 0.0;
                    }
                    let i = x.floor() as usize;
                    if i >= prof.len() {
                        return total;
                    }
                    cdf[i] + (x - i as f64) * prof[i]
                };
                let radius = ((HALF_PIX as f64 + 0.5) * pix_kms / dv_kms)
                    .ceil()
                    .clamp(1.0, 256.0) as isize;
                let mut ref_k: Vec<f64> = (-radius..=radius)
                    .map(|j| {
                        let v = j as f64 * dv_kms;
                        area_below(v + 0.5 * dv_kms) - area_below(v - 0.5 * dv_kms)
                    })
                    .collect();
                let sum: f64 = ref_k.iter().sum();
                for w in &mut ref_k {
                    *w /= sum;
                }

                assert_eq!(got_k.len(), ref_k.len());
                for (i, (&g, &r)) in got_k.iter().zip(ref_k.iter()).enumerate() {
                    let err = (g - r).abs() / r.abs().max(1.0);
                    assert!(
                        err <= 1e-12,
                        "{lsf:?} dv={dv_kms} kernel[{i}] rel err {err} (got={g}, ref={r})"
                    );
                }

                // Compare direct convolution (exercises stack buffer path for klen <= 257 and
                // heap fallback for klen > 257) against naive edge-clamped O(N*K) convolution.
                let flux = synthetic_asymmetric_flux(256);
                let got_conv = convolve_direct_with_kernel(&flux, &got_k, got_k.len() / 2);
                let r_i = (ref_k.len() / 2) as isize;
                let n = flux.len() as isize;
                for (i, &got_val) in got_conv.iter().enumerate() {
                    let mut ref_val = 0.0_f64;
                    for (j, &kw) in ref_k.iter().enumerate() {
                        let src = (i as isize - (j as isize - r_i)).clamp(0, n - 1) as usize;
                        ref_val += flux[src] * kw;
                    }
                    let err = (got_val - ref_val).abs() / ref_val.abs().max(1.0);
                    assert!(
                        err <= 1e-12,
                        "{lsf:?} dv={dv_kms} conv[{i}] rel err {err} (got={got_val}, ref={ref_val})"
                    );
                }
            }
        }
    }

    #[test]
    fn kernel_and_fwhm_guard_non_finite_and_non_positive_inputs() {
        for lsf in [CosLsf::CosG130mLp4, CosLsf::CosG160mLp4] {
            assert_eq!(lsf.kernel(f64::NAN, 2.0, 256), vec![1.0]);
            assert_eq!(lsf.kernel(f64::INFINITY, 2.0, 256), vec![1.0]);
            assert_eq!(lsf.kernel(1215.67, 0.0, 256), vec![1.0]);
            assert_eq!(lsf.kernel(1215.67, -2.0, 256), vec![1.0]);
            assert_eq!(lsf.kernel(1215.67, f64::NAN, 256), vec![1.0]);
            assert_eq!(lsf.kernel(1215.67, f64::INFINITY, 256), vec![1.0]);
            assert!(lsf.fwhm_kms(f64::NAN).is_nan());
            assert!(lsf.fwhm_kms(f64::INFINITY).is_nan());
            assert!(!lsf.table_covers(f64::NAN));
            assert!(!lsf.in_segment_gap(f64::NAN));
        }
    }

    #[test]
    fn segment_gap_metadata_matches_cos_fuv_tables() {
        assert_eq!(CosLsf::CosG130mLp4.segment_gap_a(), (1274.0, 1310.0));
        assert_eq!(CosLsf::CosG160mLp4.segment_gap_a(), (1580.0, 1617.0));

        // O I 1302.17 A at z = 0 falls inside the G130M/1291 FUVB/FUVA detector gap.
        assert!(CosLsf::CosG130mLp4.in_segment_gap(1302.1685));
        assert!(!CosLsf::CosG130mLp4.in_segment_gap(1274.0));
        assert!(!CosLsf::CosG130mLp4.in_segment_gap(1310.0));
        assert!(!CosLsf::CosG130mLp4.in_segment_gap(1215.6701));

        // G160M/1611 gap covers 1580..1617 A.
        assert!(CosLsf::CosG160mLp4.in_segment_gap(1600.0));
        assert!(!CosLsf::CosG160mLp4.in_segment_gap(1580.0));
        assert!(!CosLsf::CosG160mLp4.in_segment_gap(1617.0));
        assert!(!CosLsf::CosG160mLp4.in_segment_gap(1548.2040));
    }

    #[test]
    fn narrow_window_preserves_full_opposite_edge_weight_when_edges_differ() {
        // On a +-100 km/s window (n = 101, dv = 2 km/s), the full COS G130M kernel has
        // radius ~200 > n. When flux[0] != flux[n - 1], clamping max_radius to n would drop
        // |k| > n weight on the opposite boundary and bias out[0] by ~0.95%.
        let lsf = CosLsf::CosG130mLp4;
        let lam = 1215.67;
        let dv = 2.0;
        let n = 101usize;
        let mut flux = vec![1.0_f64; n];
        for (i, slot) in flux.iter_mut().enumerate() {
            if i < 20 {
                *slot = 0.0;
            }
        }
        let got = lsf.convolve(&flux, dv, lam);
        let full_k = lsf.kernel(lam, dv, MAX_CONVOLVE_RADIUS);
        let r = (full_k.len() / 2) as isize;
        assert!(
            (r as usize) > n,
            "test requires full COS kernel radius ({r}) > n ({n})"
        );
        for (i, &g) in got.iter().enumerate() {
            let mut expected = 0.0_f64;
            for (j, &kw) in full_k.iter().enumerate() {
                let src = (i as isize - (j as isize - r)).clamp(0, (n - 1) as isize) as usize;
                expected += flux[src] * kw;
            }
            assert!(
                (g - expected).abs() < 1e-12,
                "narrow-window pixel {i}: got {g}, expected {expected}"
            );
        }
    }

    #[test]
    fn degenerate_kernels_and_non_positive_wavelength_never_panic() {
        for lsf in [CosLsf::CosG130mLp4, CosLsf::CosG160mLp4] {
            for bad_lam in [0.0, -1215.67, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
                assert_eq!(lsf.kernel(bad_lam, 2.0, 256), vec![1.0]);
                assert_eq!(lsf.kernel_radius(bad_lam, 2.0, 256), 0);
                assert!(!lsf.uses_fft(512, 2.0, bad_lam));
                assert!(!lsf.table_covers(bad_lam));
                assert!(!lsf.in_segment_gap(bad_lam));
                assert!(lsf.fwhm_kms(bad_lam).is_nan());
                let flux = vec![0.4, 0.8, 1.0, 0.6];
                assert_eq!(lsf.convolve(&flux, 2.0, bad_lam), flux);
            }
            assert_eq!(lsf.kernel(1300.0, 2.0, 0), vec![1.0]);
            assert_eq!(lsf.kernel_radius(1300.0, 2.0, 0), 0);
            // Overflowing dv_kms + usize::MAX cap must stay bounded and return identity.
            assert_eq!(lsf.kernel(1300.0, 1e-320, usize::MAX), vec![1.0]);
            assert_eq!(lsf.kernel_radius(1300.0, 1e-320, usize::MAX), MAX_SAFE_KERNEL_RADIUS);
        }

        // Regression: ultra-fine dv_kms collapses the CDF integral to `[1.0]` (`actual_radius == 0`)
        // on the FFT-eligible branch; must return identity cleanly without panicking or caching.
        std::thread::spawn(|| {
            let lsf = CosLsf::CosG130mLp4;
            let flux = synthetic_asymmetric_flux(256);
            for tiny_dv in [1e-18, f64::MIN_POSITIVE] {
                assert!(lsf.uses_fft(flux.len(), tiny_dv, 1260.4));
                let out = lsf.convolve(&flux, tiny_dv, 1260.4);
                assert_eq!(out, flux);
            }
            FFT_CACHE.with(|cell| {
                let cache = cell.borrow();
                assert!(cache.kernels.is_empty(), "degenerate kernel must not be cached");
                assert!(cache.plans.is_empty(), "degenerate plan must not be cached");
            });

            // Uncached FFT branch (n == FFT_MAX_CACHED_LEN) with degenerate dv_kms also returns identity.
            let big_flux = vec![0.5_f64; FFT_MAX_CACHED_LEN];
            let mut big_out = vec![0.0_f64; FFT_MAX_CACHED_LEN];
            lsf.convolve_into(&big_flux, 1e-18, 1260.4, &mut big_out);
            assert_eq!(big_out, big_flux);

            // Empty flux returns empty output without panicking.
            assert!(lsf.convolve(&[], 2.0, 1260.4).is_empty());
        })
        .join()
        .expect("degenerate cos_lsf test thread panicked");
    }
}
