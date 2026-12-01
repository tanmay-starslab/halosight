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
        let t = self.table();
        let wl = &t.wavelengths;
        let lam = lambda_a.clamp(wl[0], wl[wl.len() - 1]);
        let hi = wl.partition_point(|&w| w < lam).clamp(1, wl.len() - 1);
        let frac = ((lam - wl[hi - 1]) / (wl[hi] - wl[hi - 1])).clamp(0.0, 1.0);
        let prof: Vec<f64> = t.columns[hi - 1]
            .iter()
            .zip(&t.columns[hi])
            .map(|(a, b)| (a + frac * (b - a)).max(0.0))
            .collect();
        let pix_kms = t.disp_a / lam * C_KMS;

        // Cumulative area at pixel edges; pixel k spans [k - 0.5, k + 0.5] in pixel units.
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
            .clamp(1.0, max_radius.max(1) as f64) as isize;
        let mut kernel: Vec<f64> = (-radius..=radius)
            .map(|j| {
                let v = j as f64 * dv_kms;
                area_below(v + 0.5 * dv_kms) - area_below(v - 0.5 * dv_kms)
            })
            .collect();
        let sum: f64 = kernel.iter().sum();
        for w in &mut kernel {
            *w /= sum;
        }
        kernel
    }

    /// Kernel half-width in grid pixels for `lambda_a`, `dv_kms`, capped by `max_radius`.
    #[inline]
    fn kernel_radius(self, lambda_a: f64, dv_kms: f64, max_radius: usize) -> usize {
        let t = self.table();
        let wl = &t.wavelengths;
        let lam = lambda_a.clamp(wl[0], wl[wl.len() - 1]);
        let pix_kms = t.disp_a / lam * C_KMS;
        ((HALF_PIX as f64 + 0.5) * pix_kms / dv_kms)
            .ceil()
            .clamp(1.0, max_radius.max(1) as f64) as usize
    }

    /// Convolve a normalised flux array (uniform velocity grid `dv_kms`) with this LSF.
    /// Edges are padded with the boundary value, as in the Gaussian convolver.
    ///
    /// Uses split branchless interior/boundary SIMD-friendly loops for narrow/medium kernels,
    /// and a cached radix-2 FFT convolution when the kernel half-width `R` is wide (`n * R`
    /// above the crossover threshold).
    pub fn convolve(self, flux: &[f64], dv_kms: f64, lambda_a: f64) -> Vec<f64> {
        let n = flux.len();
        if n < 3 || !(dv_kms > 0.0 && dv_kms.is_finite()) || !lambda_a.is_finite() {
            return flux.to_vec();
        }
        // Edge padding makes offsets beyond n pixels redundant, so n bounds the kernel.
        let radius = self.kernel_radius(lambda_a, dv_kms, n);
        if should_use_fft(n, radius) {
            return self.convolve_fft_cached(flux, dv_kms, lambda_a, radius);
        }
        let kernel = self.kernel(lambda_a, dv_kms, n);
        let actual_radius = kernel.len() / 2;
        convolve_direct_with_kernel(flux, &kernel, actual_radius)
    }

    fn convolve_fft_cached(
        self,
        flux: &[f64],
        dv_kms: f64,
        lambda_a: f64,
        radius: usize,
    ) -> Vec<f64> {
        let n = flux.len();
        let key = FftKernelKey {
            lsf: self,
            n,
            dv_bits: dv_kms.to_bits(),
            lambda_bits: lambda_a.to_bits(),
        };
        FFT_CACHE.with(|cell| {
            let mut cache_ref = cell.borrow_mut();
            let cache = &mut *cache_ref;
            let entry = cache.get_or_insert(key, || {
                let kernel = self.kernel(lambda_a, dv_kms, n);
                let actual_radius = kernel.len() / 2;
                debug_assert_eq!(actual_radius, radius);
                let fft_len = (n + 2 * actual_radius).next_power_of_two();
                (kernel, actual_radius, fft_len)
            });
            convolve_fft_with_cached_kernel(
                flux,
                &entry,
                &mut cache.scratch_re,
                &mut cache.scratch_im,
            )
        })
    }

    /// FWHM of the tabulated core [km/s] at `lambda_a` (wings excluded).
    pub fn fwhm_kms(self, lambda_a: f64) -> f64 {
        let dv = 0.05;
        let k = self.kernel(lambda_a, dv, 1 << 16);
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

/// Direct edge-clamped 1D convolution split into branchless interior and boundary regions.
///
/// The interior (`radius..n-radius`) runs a contiguous slice dot product per pixel with no
/// clamping branches. Left and right boundaries collapse clamped edge taps into `O(1)`
/// prefix/suffix kernel weight multiplies plus a single contiguous in-bounds slice dot product.
fn convolve_direct_with_kernel(flux: &[f64], kernel: &[f64], radius: usize) -> Vec<f64> {
    let n = flux.len();
    let klen = kernel.len();
    debug_assert_eq!(klen, 2 * radius + 1);
    let mut out = vec![0.0_f64; n];

    let left_end = radius.min(n);
    let right_start = n.saturating_sub(radius).max(left_end);

    // Prefix sums of `kernel` (`prefix[k] = sum(kernel[0..k])`) and suffix sums
    // (`suffix[k] = sum(kernel[k..klen])`) avoid per-tap clamping on boundaries.
    let mut prefix = Vec::with_capacity(klen + 1);
    let mut acc = 0.0_f64;
    prefix.push(0.0);
    for &w in kernel {
        acc += w;
        prefix.push(acc);
    }
    let mut suffix = vec![0.0_f64; klen + 1];
    let mut s_acc = 0.0_f64;
    for j in (0..klen).rev() {
        s_acc += kernel[j];
        suffix[j] = s_acc;
    }

    let first_val = flux[0];
    let last_val = flux[n - 1];

    // Left boundary: `i < radius` (may also overlap right boundary when `2 * radius >= n`).
    for (i, slot) in out.iter_mut().enumerate().take(left_end) {
        let left_clamp = radius - i;
        let right_clamp_j = (radius + n - i).min(klen);
        let in_len = right_clamp_j - left_clamp;
        *slot = first_val * prefix[left_clamp]
            + dot_product(&flux[..in_len], &kernel[left_clamp..right_clamp_j])
            + last_val * suffix[right_clamp_j];
    }

    // Interior: completely branchless contiguous slice dot products.
    for i in left_end..right_start {
        out[i] = dot_product(&flux[(i - radius)..=(i + radius)], kernel);
    }

    // Right boundary: `i >= n - radius` (and `i >= left_end`, so `i >= radius`).
    for (i, slot) in out.iter_mut().enumerate().skip(right_start) {
        let flux_lo = i - radius;
        let right_clamp_j = radius + n - i;
        let in_len = right_clamp_j;
        *slot = dot_product(&flux[flux_lo..(flux_lo + in_len)], &kernel[..right_clamp_j])
            + last_val * suffix[right_clamp_j];
    }

    out
}

/// Precomputed radix-2 Cooley-Tukey FFT plan with exact per-stage trig twiddles.
struct Radix2Plan {
    n: usize,
    bit_rev: Vec<usize>,
    tw_re: Vec<f64>,
    tw_im: Vec<f64>,
}

impl Radix2Plan {
    fn new(n: usize) -> Self {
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

    fn fft_inplace<const INVERSE: bool>(&self, re: &mut [f64], im: &mut [f64]) {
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

    fn get_or_build_plan(&mut self, fft_len: usize) -> Rc<Radix2Plan> {
        if let Some(pos) = self.plans.iter().position(|p| p.n == fft_len) {
            let plan = self.plans.remove(pos);
            self.plans.push(Rc::clone(&plan));
            return plan;
        }
        let plan = Rc::new(Radix2Plan::new(fft_len));
        if self.plans.len() >= FFT_PLAN_CACHE_CAP {
            self.plans.remove(0);
        }
        self.plans.push(Rc::clone(&plan));
        plan
    }

    fn get_or_insert<F>(&mut self, key: FftKernelKey, build_kernel: F) -> Rc<CachedFftKernel>
    where
        F: FnOnce() -> (Vec<f64>, usize, usize),
    {
        if let Some(pos) = self.kernels.iter().position(|e| e.key == key) {
            let entry = self.kernels.remove(pos);
            self.kernels.push(Rc::clone(&entry));
            return entry;
        }

        let (kernel, radius, fft_len) = build_kernel();
        let plan = self.get_or_build_plan(fft_len);

        // Place reversed kernel in circular order so circular convolution computes
        // `out[i] = sum_{j=0}^{2*radius} x[i + j] * kernel[j]` without wrap-around:
        // `b[0] = kernel[0]`, `b[fft_len - j] = kernel[j]` for `j = 1..=2*radius`.
        let mut k_re = vec![0.0_f64; fft_len];
        let mut k_im = vec![0.0_f64; fft_len];
        k_re[0] = kernel[0];
        for (j, &w) in kernel.iter().enumerate().skip(1) {
            k_re[fft_len - j] = w;
        }
        plan.fft_inplace::<false>(&mut k_re, &mut k_im);

        let entry = Rc::new(CachedFftKernel {
            key,
            radius,
            plan,
            k_re,
            k_im,
        });
        if self.kernels.len() >= FFT_KERNEL_CACHE_CAP {
            self.kernels.remove(0);
        }
        self.kernels.push(Rc::clone(&entry));
        entry
    }
}

thread_local! {
    static FFT_CACHE: RefCell<FftCache> = RefCell::new(FftCache::new());
}

/// Edge-clamped linear convolution via cached radix-2 FFT.
///
/// Pads `flux` on the left by `radius` copies of `flux[0]` and on the right by `radius`
/// copies of `flux[n - 1]`, zero-pads to `fft_len >= n + 2 * radius`, multiplies by the
/// precomputed wrapped kernel spectrum, and inverse-transforms.
fn convolve_fft_with_cached_kernel(
    flux: &[f64],
    cached: &CachedFftKernel,
    buf_re: &mut Vec<f64>,
    buf_im: &mut Vec<f64>,
) -> Vec<f64> {
    let n = flux.len();
    let radius = cached.radius;
    let fft_len = cached.plan.n;
    debug_assert!(fft_len >= n + 2 * radius);

    buf_re.resize(fft_len, 0.0);
    buf_im.resize(fft_len, 0.0);

    let first_val = flux[0];
    let last_val = flux[n - 1];
    buf_re[..radius].fill(first_val);
    buf_re[radius..radius + n].copy_from_slice(flux);
    buf_re[radius + n..n + 2 * radius].fill(last_val);
    buf_re[n + 2 * radius..fft_len].fill(0.0);
    buf_im[..fft_len].fill(0.0);

    cached.plan.fft_inplace::<false>(&mut buf_re[..fft_len], &mut buf_im[..fft_len]);

    let k_re = &cached.k_re;
    let k_im = &cached.k_im;
    for k in 0..fft_len {
        let ar = buf_re[k];
        let ai = buf_im[k];
        let br = k_re[k];
        let bi = k_im[k];
        buf_re[k] = ar * br - ai * bi;
        buf_im[k] = ar * bi + ai * br;
    }

    cached.plan.fft_inplace::<true>(&mut buf_re[..fft_len], &mut buf_im[..fft_len]);

    buf_re[..n].to_vec()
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

    /// Reference O(n * R) clamped-gather convolution matching the original implementation.
    fn convolve_reference(flux: &[f64], kernel: &[f64]) -> Vec<f64> {
        let n = flux.len();
        let radius = (kernel.len() / 2) as isize;
        let last = n as isize - 1;
        (0..n as isize)
            .map(|i| {
                kernel
                    .iter()
                    .enumerate()
                    .map(|(j, &w)| flux[(i + j as isize - radius).clamp(0, last) as usize] * w)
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
            let kernel = lsf.kernel(lam, dv, n);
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
            let kernel = lsf.kernel(lam, dv, n);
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
        let mut k_re = vec![0.0_f64; fft_len];
        let mut k_im = vec![0.0_f64; fft_len];
        k_re[0] = kernel[0];
        for (j, &w) in kernel.iter().enumerate().skip(1) {
            k_re[fft_len - j] = w;
        }
        plan.fft_inplace::<false>(&mut k_re, &mut k_im);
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
}
