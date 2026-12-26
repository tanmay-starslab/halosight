//! Exact FP64 Faddeeva / Voigt Profile Synthesizer, Gaussian LSF Convolver,
//! Deterministic Seeded Photon Noise, and Fast Multi-Component Voigt Fitter.
//!
//! Uses Weideman (1994) 40-term rational expansion of the Faddeeva function $w(z)$
//! with an absolute error below $3 \times 10^{-15}$ against mpmath ($a$ from $10^{-8}$ to 10, $u$ up to $10^4$).
//! The relative error is below $10^{-12}$ for $a > 0.01$ and grows to $10^{-6}$ at $a = 10^{-8}$, where $H < 10^{-6}$.

use crate::voigt_fit::fit_check::{check_column, weaker_lines, ColumnCheck, GasComparison};
use crate::ionization::{band_of_wavelength, IonId, IonSpec, IonizationModel, ALL_IONS};
use crate::line_catalog::{GammaKind, LineSpec, LINE_LIST_ID};
use crate::raycast::RayCellSample;
use crate::snapshot::GasSnapshot;
use crate::stage_table::{stage_table, StageRow};
use crate::snapshot::SplitMix64;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::f64::consts::{PI, SQRT_2};
use std::sync::OnceLock;

const KPC_TO_CM: f64 = 3.085677581491367e21;
const C_KMS: f64 = 299_792.458;
const K_B_ERG: f64 = 1.380649e-16;
pub const AMU_G: f64 = 1.66053906660e-24;
/// Classical absorption prefactor sqrt(pi) e^2 / (m_e c) [cm^2 s^-1]; the single definition
/// shared by synthesis, fitting, kinematics and the line finder.
/// Derived from CODATA 2018 (Tiesinga et al. 2021, Rev. Mod. Phys. 93, 025010): e = 1.602176634e-19 C,
/// eps0 = 8.8541878128e-12 F/m, m_e = 9.1093837015e-31 kg, c = 299792458 m/s; value 0.01497364151 cm^2 s^-1
/// (CODATA 2022 gives 0.01497364148, 2e-9 lower). The earlier 0.01497358506 was 3.8e-6 too low.
pub const SQRT_PI_E2_OVER_MEC: f64 = 0.014_973_641_512;

const WEIDEMAN_N: usize = 40;

struct WeidemanCoeffs {
    l_param: f64,
    /// Polynomial coefficients in descending order for Horner evaluation: c[0] = a_N, ..., c[N-1] = a_1.
    coeffs_desc: [f64; WEIDEMAN_N],
}

fn weideman_table() -> &'static WeidemanCoeffs {
    static TABLE: OnceLock<WeidemanCoeffs> = OnceLock::new();
    TABLE.get_or_init(|| {
        let n = WEIDEMAN_N;
        let m = 2 * n;
        let l = ((n as f64) / SQRT_2).sqrt();
        let l2 = l * l;

        let mut f_vals = [0.0_f64; 2 * WEIDEMAN_N];
        f_vals[0] = l2;
        let pi_over_m = PI / (m as f64);
        for (k, fv) in f_vals.iter_mut().enumerate().skip(1) {
            let theta = (k as f64) * pi_over_m;
            let t = l * (0.5 * theta).tan();
            let t2 = t * t;
            *fv = (-t2).exp() * (l2 + t2);
        }

        // a_j = (1 / (2M)) * [ f(0) + 2 * sum_{k=1}^{M-1} f(k) cos(j * k * pi / M) ] for j = 1..=N
        let mut coeffs_desc = [0.0_f64; WEIDEMAN_N];
        let inv_2m = 1.0 / ((2 * m) as f64);
        for j in 1..=n {
            let j_pi_over_m = (j as f64) * pi_over_m;
            let mut sum = f_vals[0];
            for (k, &fv) in f_vals.iter().enumerate().skip(1) {
                let angle = (k as f64) * j_pi_over_m;
                sum += 2.0 * fv * angle.cos();
            }
            coeffs_desc[n - j] = sum * inv_2m;
        }

        WeidemanCoeffs {
            l_param: l,
            coeffs_desc,
        }
    })
}

/// Exact FP64 Voigt function $H(a, u) = \operatorname{Re}[w(u + i a)]$ for $a \ge 0$, $u \in \mathbb{R}$.
///
/// Combines:
/// 1. Exact 4-term real 8-point Gauss-Hermite wing quadrature for $|z|^2 = u^2 + a^2 \ge 100$
///    ($< 1.2 \times 10^{-15}$ max abs error, $< 4.1 \times 10^{-13}$ max rel error).
/// 2. 2×-unrolled real-coefficient Goertzel / Clenshaw recurrence over the Weideman (1994)
///    40-term rational expansion in the core ($< 3 \times 10^{-15}$ absolute error).
#[inline]
pub fn faddeeva_voigt_h(a: f64, u: f64) -> f64 {
    if !a.is_finite() || !u.is_finite() {
        return 0.0;
    }
    let a = a.abs();
    let u = u.abs();
    if a == 0.0 {
        return (-u * u).exp();
    }

    let u2 = u * u;
    let a2 = a * a;
    let r2 = u2 + a2;

    // Fast exact 8-point Gauss-Hermite wing path when |z|^2 = u^2 + a^2 >= 100 (|z| >= 10)
    if r2 >= 100.0 {
        // Guard against intermediate squaring overflow (|z| >= 1e75 -> d_k^2 > 1e300, |z| >= 1.34e154 -> r2 = Inf).
        // For r2 > 1e150, the next asymptotic term is O(1/r2) < 1e-150, so the leading term is exact to 0.5 ULP.
        if r2 > 1.0e150 {
            if !r2.is_finite() {
                if !a.is_finite() || !u.is_finite() {
                    return 0.0;
                }
                let m = a.max(u);
                let a_hat = a / m;
                let u_hat = u / m;
                return (INV_SQRT_PI * a_hat / (a_hat * a_hat + u_hat * u_hat)) / m;
            }
            return INV_SQRT_PI * a / r2;
        }

        let sr = u2 - a2;
        let si2 = 4.0 * a2 * u2;

        let d0 = sr - GH8_T2[0];
        let d1 = sr - GH8_T2[1];
        let d2 = sr - GH8_T2[2];
        let d3 = sr - GH8_T2[3];

        let s = GH8_C[0] * (r2 + GH8_T2[0]) / (d0 * d0 + si2)
            + GH8_C[1] * (r2 + GH8_T2[1]) / (d1 * d1 + si2)
            + GH8_C[2] * (r2 + GH8_T2[2]) / (d2 * d2 + si2)
            + GH8_C[3] * (r2 + GH8_T2[3]) / (d3 * d3 + si2);
        return a * s;
    }

    let tbl = weideman_table();
    let l = tbl.l_param;

    // z = u + i*a  =>  i*z = -a + i*u
    // L - i*z = (L + a) - i*u
    // L + i*z = (L - a) + i*u
    let dr = l + a;
    let inv_denom = 1.0 / (dr * dr + u2);
    let inv_d_re = dr * inv_denom;
    let inv_d_im = u * inv_denom;

    // Z = (L + i*z) / (L - i*z)
    let nr = l - a;
    let zr = nr * inv_d_re - u * inv_d_im;
    let zi = nr * inv_d_im + u * inv_d_re;

    // 2x-unrolled real-coefficient Goertzel / Clenshaw recurrence for p(Z)
    let p2 = 2.0 * zr;
    let neg_z2 = -(zr * zr + zi * zi);
    let c0 = tbl.coeffs_desc[0];
    let c1 = tbl.coeffs_desc[1];
    let mut b0 = c0;
    let mut b1 = c1 + p2 * c0;

    let coeffs = &tbl.coeffs_desc[2..];
    let mut j = 0usize;
    while j < 38 {
        b0 = p2 * b1 + neg_z2 * b0 + coeffs[j];
        b1 = p2 * b0 + neg_z2 * b1 + coeffs[j + 1];
        j += 2;
    }

    let pr = b1 - zr * b0;
    let pi = zi * b0;

    // 1 / (L - i*z)^2
    let inv_d2_re = inv_d_re * inv_d_re - inv_d_im * inv_d_im;
    let inv_d2_im = 2.0 * inv_d_re * inv_d_im;

    // Re[ 2 * p(Z) / (L - i*z)^2 + (1 / sqrt(pi)) / (L - i*z) ]
    let term1_re = 2.0 * (pr * inv_d2_re - pi * inv_d2_im);
    let term2_re = INV_SQRT_PI * inv_d_re;
    (term1_re + term2_re).max(0.0)
}

const INV_SQRT_PI: f64 = 0.564_189_583_547_756_3;

/// Real and imaginary parts `(H, L)` of the Faddeeva function `w(u + i a) = H + i L`, for `a > 0`
/// and any real `u`, from the same 40-term Weideman expansion as [`faddeeva_voigt_h`] (no wing
/// shortcut, so `L` is available everywhere). Used for the analytic Voigt derivatives
/// `dH/du = -2 (u H - a L)` and `dH/da = 2 (u L + a H) - 2 / sqrt(pi)`.
pub fn faddeeva_w_parts(a: f64, u: f64) -> (f64, f64) {
    if !a.is_finite() || !u.is_finite() {
        return (0.0, 0.0);
    }
    let a = a.max(1e-14);
    let tbl = weideman_table();
    let l = tbl.l_param;
    let u2 = u * u;
    let dr = l + a;
    let inv_denom = 1.0 / (dr * dr + u2);
    let inv_d_re = dr * inv_denom;
    let inv_d_im = u * inv_denom;
    let nr = l - a;
    let zr = nr * inv_d_re - u * inv_d_im;
    let zi = nr * inv_d_im + u * inv_d_re;
    let p2 = 2.0 * zr;
    let neg_z2 = -(zr * zr + zi * zi);
    let mut b0 = tbl.coeffs_desc[0];
    let mut b1 = tbl.coeffs_desc[1] + p2 * b0;
    let coeffs = &tbl.coeffs_desc[2..];
    let mut j = 0usize;
    while j < 38 {
        b0 = p2 * b1 + neg_z2 * b0 + coeffs[j];
        b1 = p2 * b0 + neg_z2 * b1 + coeffs[j + 1];
        j += 2;
    }
    let pr = b1 - zr * b0;
    let pi = zi * b0;
    let inv_d2_re = inv_d_re * inv_d_re - inv_d_im * inv_d_im;
    let inv_d2_im = 2.0 * inv_d_re * inv_d_im;
    let h = 2.0 * (pr * inv_d2_re - pi * inv_d2_im) + INV_SQRT_PI * inv_d_re;
    let lv = 2.0 * (pr * inv_d2_im + pi * inv_d2_re) + INV_SQRT_PI * inv_d_im;
    (h, lv)
}

/// Exact 8-point Gauss-Hermite positive nodes $t_k^2$ and weights $c_k = 2 w_k / \pi$.
/// For $|z|^2 = x^2 + a^2 \ge 100$ (i.e. $|z| \ge 10$), the strictly-positive 4-term real sum
/// $H(x, a) = \sum_{k=0}^{3} c_k \frac{a (r^2 + t_k^2)}{(x^2 - a^2 - t_k^2)^2 + 4 a^2 x^2}$
/// achieves $< 1.2 \times 10^{-15}$ max absolute error and $< 4.1 \times 10^{-13}$ max relative
/// error across the entire upper half-plane with zero catastrophic cancellation.
const GH8_T2: [f64; 4] = [
    1.453_035_215_033_170_7e-1,
    1.339_097_288_126_361_4e0,
    3.926_963_501_358_287_5e0,
    8.588_635_689_012_035e0,
];
const GH8_C: [f64; 4] = [
    4.208_992_606_363_341_5e-1,
    1.322_910_693_577_304e-1,
    1.087_218_165_467_698_4e-2,
    1.270_718_990_148_432_6e-4,
];

/// Exact scalar FP64 Voigt reference profile $H(x, a) = \operatorname{Re}[w(x + i a)]$.
/// Identical to `faddeeva_voigt_h(a, x)` with `(x, a)` argument order.
#[inline]
pub fn voigt_profile_scalar(x: f64, a: f64) -> f64 {
    faddeeva_voigt_h(a, x)
}

/// 4-wide SoA 8-point Gauss-Hermite evaluator for $|z|^2 = x^2 + a^2 \ge 100$.
/// Purely real, strictly positive, branchless, and autovectorizes to AVX2/NEON/SSE2.
#[inline(always)]
fn voigt_gh8_batch4(u: [f64; 4], a: f64) -> [f64; 4] {
    let a2 = a * a;
    let r2_0 = u[0] * u[0] + a2;
    let r2_1 = u[1] * u[1] + a2;
    let r2_2 = u[2] * u[2] + a2;
    let r2_3 = u[3] * u[3] + a2;
    // Guard against intermediate squaring overflow (|z| >= 1e75 -> d_k^2 > f64::MAX,
    // |z| >= 1.34e154 -> r2 = Inf), delegating to the rescaled asymptotic scalar path.
    if r2_0 > 1.0e150 || r2_1 > 1.0e150 || r2_2 > 1.0e150 || r2_3 > 1.0e150 {
        return [
            faddeeva_voigt_h(a, u[0]),
            faddeeva_voigt_h(a, u[1]),
            faddeeva_voigt_h(a, u[2]),
            faddeeva_voigt_h(a, u[3]),
        ];
    }

    let four_a2 = 4.0 * a2;
    let mut out = [0.0_f64; 4];
    for k in 0..4 {
        let u2 = u[k] * u[k];
        let r2 = u2 + a2;
        let sr = u2 - a2;
        let si2 = four_a2 * u2;

        let d0 = sr - GH8_T2[0];
        let d1 = sr - GH8_T2[1];
        let d2 = sr - GH8_T2[2];
        let d3 = sr - GH8_T2[3];

        let s = GH8_C[0] * (r2 + GH8_T2[0]) / (d0 * d0 + si2)
            + GH8_C[1] * (r2 + GH8_T2[1]) / (d1 * d1 + si2)
            + GH8_C[2] * (r2 + GH8_T2[2]) / (d2 * d2 + si2)
            + GH8_C[3] * (r2 + GH8_T2[3]) / (d3 * d3 + si2);
        out[k] = a * s;
    }
    out
}

/// 4-wide SoA autovectorized FP64 Faddeeva Voigt kernel $H(x_k, a)$ for $k \in \{0,1,2,3\}$.
///
/// Combines:
/// 1. Exact 4-term real 8-point Gauss-Hermite quadrature when all 4 lanes satisfy $x_k^2 + a^2 \ge 100$
///    ($< 1.2 \times 10^{-15}$ abs, $< 4.1 \times 10^{-13}$ rel, ~10× fewer FLOPs than 40-term Weideman).
/// 2. 2×-unrolled branchless 4-lane Goertzel/Clenshaw real-coefficient polynomial evaluation over the
///    precomputed 40-term Weideman (1994) expansion (zero `libm::fma` calls, clean SIMD autovectorization,
///    $< 3 \times 10^{-15}$ absolute error). Lanes that straddle $|z| = 10$ all take it, so there the wing has its
///    relative error.
#[inline]
pub fn voigt_profile_batch4(xs: [f64; 4], a: f64) -> [f64; 4] {
    if !a.is_finite() {
        return [0.0; 4];
    }
    let a = a.abs();
    if a == 0.0 {
        return [
            if xs[0].is_finite() { (-xs[0] * xs[0]).exp() } else { 0.0 },
            if xs[1].is_finite() { (-xs[1] * xs[1]).exp() } else { 0.0 },
            if xs[2].is_finite() { (-xs[2] * xs[2]).exp() } else { 0.0 },
            if xs[3].is_finite() { (-xs[3] * xs[3]).exp() } else { 0.0 },
        ];
    }

    let u0 = xs[0].abs();
    let u1 = xs[1].abs();
    let u2 = xs[2].abs();
    let u3 = xs[3].abs();
    let a2 = a * a;

    // Fast exact 8-point Gauss-Hermite path when all 4 lanes have |z|^2 >= 100 (|z| >= 10)
    if (u0 * u0 + a2) >= 100.0
        && (u1 * u1 + a2) >= 100.0
        && (u2 * u2 + a2) >= 100.0
        && (u3 * u3 + a2) >= 100.0
    {
        return voigt_gh8_batch4([u0, u1, u2, u3], a);
    }

    weideman_lanes([u0, u1, u2, u3], a)
}

/// The 40-term Weideman branch of [`voigt_profile_batch4`] for `N` points `u >= 0`, `a > 0`. Each point sees the same
/// operations for every `N`. The recurrence is one long dependency chain, so a wide `N` costs little more than 4.
#[inline(always)]
fn weideman_lanes<const N: usize>(u: [f64; N], a: f64) -> [f64; N] {
    let tbl = weideman_table();
    let l = tbl.l_param;
    let dr = l + a;
    let dr2 = dr * dr;
    let nr = l - a;

    let mut inv_d_re = [0.0_f64; N];
    let mut inv_d_im = [0.0_f64; N];
    let mut zr = [0.0_f64; N];
    let mut zi = [0.0_f64; N];
    let mut p2 = [0.0_f64; N];
    let mut neg_z2 = [0.0_f64; N];

    for k in 0..N {
        let uk = u[k];
        let inv_denom = 1.0 / (dr2 + uk * uk);
        let idr = dr * inv_denom;
        let idi = uk * inv_denom;
        inv_d_re[k] = idr;
        inv_d_im[k] = idi;

        let zrk = nr * idr - uk * idi;
        let zik = nr * idi + uk * idr;
        zr[k] = zrk;
        zi[k] = zik;
        p2[k] = 2.0 * zrk;
        neg_z2[k] = -(zrk * zrk + zik * zik);
    }

    // 2x-unrolled real-coefficient Goertzel / Clenshaw recurrence across the lanes
    // (pure `*` and `+` avoids slow libc `fma()` calls on baseline x86_64 and autovectorizes cleanly).
    let c0 = tbl.coeffs_desc[0];
    let c1 = tbl.coeffs_desc[1];
    let mut b0 = [c0; N];
    let mut b1: [f64; N] = std::array::from_fn(|k| c1 + p2[k] * c0);

    // Remaining 38 coefficients processed in 19 even/odd pairs with zero state swaps:
    // After each pair: b0 = b_{j}, b1 = b_{j+1}, so at exit b1 = b_{N-1}, b0 = b_{N-2}.
    let coeffs = &tbl.coeffs_desc[2..];
    let mut j = 0usize;
    while j < 38 {
        let ce = coeffs[j];
        let co = coeffs[j + 1];
        for k in 0..N {
            b0[k] = p2[k] * b1[k] + neg_z2[k] * b0[k] + ce;
        }
        for k in 0..N {
            b1[k] = p2[k] * b0[k] + neg_z2[k] * b1[k] + co;
        }
        j += 2;
    }

    let mut out = [0.0_f64; N];
    for k in 0..N {
        let pr = b1[k] - zr[k] * b0[k];
        let pi = zi[k] * b0[k];
        let idr = inv_d_re[k];
        let idi = inv_d_im[k];
        let inv_d2_re = idr * idr - idi * idi;
        let inv_d2_im = 2.0 * idr * idi;
        let term1_re = 2.0 * (pr * inv_d2_re - pi * inv_d2_im);
        let term2_re = INV_SQRT_PI * idr;
        out[k] = (term1_re + term2_re).max(0.0);
    }
    out
}

/// Defines `$name`, which runs `$body` compiled for AVX2 where the CPU has it. Rust never fuses `*` and `+`, so both
/// builds give the same bits.
macro_rules! with_avx2 {
    ($(#[$doc:meta])* $vis:vis fn $name:ident = $body:ident($($arg:ident: $ty:ty),*)) => {
        $(#[$doc])*
        $vis fn $name($($arg: $ty),*) {
            #[cfg(target_arch = "x86_64")]
            {
                #[target_feature(enable = "avx2")]
                unsafe fn avx2($($arg: $ty),*) {
                    $body($($arg),*)
                }
                if std::arch::is_x86_feature_detected!("avx2") {
                    // SAFETY: the CPU has AVX2, checked on the line above.
                    return unsafe { avx2($($arg),*) };
                }
            }
            $body($($arg),*)
        }
    };
}

pub(crate) use with_avx2;

with_avx2! {
    /// Evaluate the FP64 Voigt profile $H(x_i, a)$ across a contiguous slice `xs` into `out`: the values of
    /// [`voigt_profile_batch4`] on each run of four points (the last run padded with zeros), to the bit. The absolute
    /// error is below 3e-15.
    pub fn voigt_profile_slice = voigt_slice_body(xs: &[f64], a: f64, out: &mut [f64])
}

#[inline(always)]
fn voigt_slice_body(xs: &[f64], a: f64, out: &mut [f64]) {
    let n = xs.len().min(out.len());
    if n == 0 {
        return;
    }
    if !a.is_finite() {
        out[..n].fill(0.0);
        return;
    }
    let a = a.abs();
    if a == 0.0 {
        for i in 0..n {
            let x = xs[i];
            out[i] = if x.is_finite() { (-x * x).exp() } else { 0.0 };
        }
        return;
    }

    let a2 = a * a;
    let full = n - n % 4;
    // Runs of four near the core wait here until there are six of them.
    let (mut core, mut start, mut waiting) = ([0.0_f64; 24], [0usize; 6], 0usize);
    for i in (0..full).step_by(4) {
        let u: [f64; 4] = std::array::from_fn(|k| xs[i + k].abs());
        if u.iter().all(|&u| u * u + a2 >= 100.0) {
            out[i..i + 4].copy_from_slice(&voigt_gh8_batch4(u, a));
        } else {
            core[4 * waiting..4 * waiting + 4].copy_from_slice(&u);
            start[waiting] = i;
            waiting += 1;
        }
        if waiting == 6 {
            let h = weideman_lanes(core, a);
            for (h, &i) in h.as_chunks::<4>().0.iter().zip(&start) {
                out[i..i + 4].copy_from_slice(h);
            }
            waiting = 0;
        }
    }
    for (u, &i) in core.as_chunks::<4>().0.iter().zip(&start[..waiting]) {
        out[i..i + 4].copy_from_slice(&weideman_lanes(*u, a));
    }
    if full < n {
        let tail = std::array::from_fn(|k| xs.get(full + k).copied().unwrap_or(0.0));
        out[full..n].copy_from_slice(&voigt_profile_batch4(tail, a)[..n - full]);
    }
}

with_avx2! {
    /// `out[i] = sum_j src[i + j] * kernel[j]`, each sum in the order of `j`.
    fn dot_each_into = dot_each_body(src: &[f64], kernel: &[f64], out: &mut [f64])
}

#[inline(always)]
fn dot_each_body(src: &[f64], kernel: &[f64], out: &mut [f64]) {
    const N: usize = 16;
    let n = out.len();
    let mut i = 0;
    while i + N <= n {
        let mut acc = [0.0_f64; N];
        for (f, &w) in src[i..].windows(N).zip(kernel) {
            for k in 0..N {
                acc[k] += f[k] * w;
            }
        }
        out[i..i + N].copy_from_slice(&acc);
        i += N;
    }
    for i in i..n {
        out[i] = src[i..].iter().zip(kernel).fold(0.0, |acc, (&f, &w)| acc + f * w);
    }
}

with_avx2! {
    /// Normal matrix `h = J^T J` and gradient `g = J^T r`; `jac` holds one row of `g.len()` derivatives per pixel.
    pub(crate) fn normal_equations_into = normal_equations_body(jac: &[f64], res: &[f64], h: &mut [f64], g: &mut [f64])
}

#[inline(always)]
fn normal_equations_body(jac: &[f64], res: &[f64], h: &mut [f64], g: &mut [f64]) {
    h.fill(0.0);
    g.fill(0.0);
    let n = g.len();
    for (row, &r) in jac.chunks_exact(n).zip(res) {
        for (p, &jp) in row.iter().enumerate() {
            g[p] += jp * r;
            for (h, &jq) in h[p * n..(p + 1) * n].iter_mut().zip(row) {
                *h += jp * jq;
            }
        }
    }
}

/// Default turbulent broadening b_turb [km/s]: none. A simulation does not predict the motions below
/// its own resolution, so a spectrum carries only thermal widths and the resolved velocities unless
/// the caller sets a value. This is the single source: the survey file, the Python client, the MCP
/// tools and the UI are pinned to it by `scripts/tests/test_contributor_docs_parity.py`.
pub const DEFAULT_B_TURB_KMS: f64 = 0.0;

fn default_b_turb_kms() -> f64 {
    DEFAULT_B_TURB_KMS
}

/// Configuration for synthesizing 16-ion absorption spectra.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SynthesisConfig {
    /// Minimum velocity [km/s] (default -600).
    pub v_min_kms: f64,
    /// Maximum velocity [km/s] (default +600).
    pub v_max_kms: f64,
    /// Number of spectral velocity pixels (default 601).
    pub num_pixels: usize,
    /// Turbulent Doppler broadening b_turb [km/s], added in quadrature to the thermal width of every
    /// cell (default [`DEFAULT_B_TURB_KMS`]).
    #[serde(default = "default_b_turb_kms")]
    pub b_turb_kms: f64,
    /// Spectrograph resolving power R = lambda / FWHM (300 -- 150,000; 0 or None disables LSF).
    pub resolving_power: Option<f64>,
    /// Tabulated instrument LSF (HST/COS); when set it replaces the Gaussian `resolving_power` kernel
    /// whenever the observed-frame line wavelength `(1 + redshift) * lambda_rest` lies inside the
    /// grating's tabulated coverage ([`crate::cos_lsf::CosLsf::table_covers`]).
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lsf: Option<crate::cos_lsf::CosLsf>,
    /// Absorber redshift `z` used to map rest-frame transition wavelengths into the observed frame
    /// `(1 + z) * lambda_rest` when gating and evaluating tabulated instrument LSFs (default `0.0`).
    #[serde(default, alias = "z_obs")]
    pub redshift: f64,
    /// Resolving power for EUV lines (100--912 A); None falls back to `resolving_power`.
    #[serde(default)]
    pub resolving_power_euv: Option<f64>,
    /// Resolving power for X-ray lines (< 100 A); None falls back to `resolving_power`.
    #[serde(default)]
    pub resolving_power_xray: Option<f64>,
    /// Continuum S/N per resolution element (FWHM = c/R, or the COS core FWHM), converted to per-pixel S/N with
    /// [`snr_per_pixel`] before noise is drawn (clamped to [`SNR_RESEL_RANGE`], 1 -- 1e4; the UI
    /// offers 2 -- 100; None or <= 0 disables noise). See [`SynthesisConfig::snr_pixel_for`].
    pub snr: Option<f64>,
    /// Deterministic RNG seed for photon noise.
    pub noise_seed: u64,
    /// Whether to run fast multi-component Voigt fitting on each detected ion.
    pub run_voigt_fit: bool,
}

impl Default for SynthesisConfig {
    fn default() -> Self {
        Self {
            v_min_kms: -600.0,
            v_max_kms: 600.0,
            num_pixels: 601,
            b_turb_kms: DEFAULT_B_TURB_KMS,
            resolving_power: Some(20_000.0),
            lsf: None,
            redshift: 0.0,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: Some(30.0),
            noise_seed: 2026,
            run_voigt_fit: false,
        }
    }
}

/// Largest spectral grid a synthesis request may ask for. The LSF kernel can span
/// half the grid, so the per-ion cost grows as n^2; 16k keeps a worst-case request
/// to about a second while staying 4x above the GET endpoint's 4096 clamp.
pub const MAX_SYNTHESIS_PIXELS: usize = 16_384;
/// Largest sub-sampled grid optical depths are evaluated on. Over the widest window
/// ([`MAX_SYNTHESIS_SPAN_KMS`]) it steps about 0.08 km/s, finer than the narrowest line synthesis makes
/// (b = 0.1 km/s), so tau dv is conserved for every line on every grid a request can ask for.
pub const MAX_FINE_PIXELS: usize = 262_144;
/// Widest velocity window a synthesis request may ask for [km/s].
pub const MAX_SYNTHESIS_SPAN_KMS: f64 = 20_000.0;
/// Most pixels per LSF sigma a synthesis grid may use. The direct-sum LSF kernel spans
/// 8 sigma, so this caps it at 257 taps and keeps `convolve_lsf` O(n); 32 px/sigma is
/// ~75 px per FWHM, far beyond Nyquist, so no physical resolution is lost.
pub const MAX_LSF_PIXELS_PER_SIGMA: f64 = 32.0;
/// Pixel cap when `run_voigt_fit` is on: the fitter evaluates the convolved model
/// ~180 times per ion, so it gets the GET endpoint's 4096 limit.
pub const MAX_FIT_PIXELS: usize = 4096;
/// Upper bound on the tabulated COS kernel half-width [km/s]: 160.5 COS pixels of at most
/// 2.64 km/s (G130M at its 1134 A table edge), i.e. <= 423 km/s, plus margin.
pub const COS_LSF_HALF_WIDTH_KMS: f64 = 435.0;
/// Most grid pixels the tabulated COS kernel may span on each side, so `CosLsf::convolve`
/// stays O(n): 1024 px over 435 km/s is 0.42 km/s per pixel, ~35 px per COS FWHM.
pub const MAX_COS_LSF_RADIUS: f64 = 1024.0;

impl SynthesisConfig {
    /// Resolving power applied to a line in `band` ("UV", "EUV" or "X-ray").
    pub fn resolving_power_for(&self, band: &str) -> Option<f64> {
        match band {
            "EUV" => self.resolving_power_euv.or(self.resolving_power),
            "X-ray" => self.resolving_power_xray.or(self.resolving_power),
            _ => self.resolving_power,
        }
    }

    /// Bound user-supplied values so a request cannot exhaust memory or CPU:
    /// pixel count, velocity window, b_turb and R are clamped to their documented
    /// ranges and non-finite values fall back to defaults.
    pub fn sanitized(&self) -> Self {
        let d = Self::default();
        let span = self.v_max_kms - self.v_min_kms;
        let window_ok = self.v_min_kms.is_finite()
            && self.v_max_kms.is_finite()
            && span > 0.0
            && span <= MAX_SYNTHESIS_SPAN_KMS;
        let (v_min_kms, v_max_kms) = if window_ok {
            (self.v_min_kms, self.v_max_kms)
        } else {
            (d.v_min_kms, d.v_max_kms)
        };
        // R <= 10 already meant "no LSF" in the synthesis path; keep that.
        let sanitize_r = |opt: Option<f64>| {
            opt.filter(|r| r.is_finite() && *r > 10.0)
                .map(|r| r.clamp(RESOLVING_POWER_RANGE.0, RESOLVING_POWER_RANGE.1))
        };
        let resolving_power = sanitize_r(self.resolving_power);
        let resolving_power_euv = sanitize_r(self.resolving_power_euv);
        let resolving_power_xray = sanitize_r(self.resolving_power_xray);
        let mut max_pix = if self.run_voigt_fit { MAX_FIT_PIXELS } else { MAX_SYNTHESIS_PIXELS };
        if let Some(r) = [resolving_power, resolving_power_euv, resolving_power_xray]
            .into_iter()
            .flatten()
            .reduce(f64::max)
        {
            // Coarsen grids that oversample the finest requested LSF so high-R UV lines keep
            // their full grid while broader per-band LSFs are bounded inside `convolve_lsf`.
            let sigma_kms = C_KMS / r / 2.354_820_045;
            let n_lsf = 1.0 + (v_max_kms - v_min_kms) * MAX_LSF_PIXELS_PER_SIGMA / sigma_kms;
            max_pix = max_pix.min(n_lsf as usize);
        }
        if self.lsf.is_some() {
            let n_cos = 1.0 + (v_max_kms - v_min_kms) * MAX_COS_LSF_RADIUS / COS_LSF_HALF_WIDTH_KMS;
            max_pix = max_pix.min(n_cos as usize);
        }
        Self {
            v_min_kms,
            v_max_kms,
            num_pixels: self.num_pixels.min(max_pix).max(16),
            b_turb_kms: if self.b_turb_kms.is_finite() {
                self.b_turb_kms.clamp(0.0, 500.0)
            } else {
                d.b_turb_kms
            },
            resolving_power,
            resolving_power_euv,
            resolving_power_xray,
            lsf: self.lsf,
            redshift: if self.redshift.is_finite() {
                self.redshift.max(0.0)
            } else {
                0.0
            },
            snr: self.snr.filter(|s| s.is_finite()),
            noise_seed: self.noise_seed,
            run_voigt_fit: self.run_voigt_fit,
        }
    }

    /// Resolving power that defines one resolution element for a line at rest wavelength `lambda_a`:
    /// the tabulated COS core FWHM when that LSF's grating table covers the observed-frame
    /// wavelength `(1 + redshift) * lambda_a`, otherwise the band-specific resolving power
    /// (`resolving_power_xray` / `resolving_power_euv` / `resolving_power`).
    pub fn resel_resolving_power(&self, lambda_a: f64) -> Option<f64> {
        let z = if self.redshift.is_finite() {
            self.redshift.max(0.0)
        } else {
            0.0
        };
        let lambda_obs_a = lambda_a * (1.0 + z);
        match self.lsf {
            Some(lsf) if lsf.table_covers(lambda_obs_a) => {
                Some(C_KMS / lsf.fwhm_kms(lambda_obs_a))
            }
            _ => {
                let band = if lambda_a < 100.0 {
                    "X-ray"
                } else if lambda_a < 912.0 {
                    "EUV"
                } else {
                    "UV"
                };
                self.resolving_power_for(band)
            }
        }
    }

    /// Per-pixel continuum S/N that synthesis draws noise at for a line at `lambda_a` on a
    /// grid of pixel width `dv_kms`, or `None` when noise is off (`snr` absent or <= 0).
    /// Sanitizes first and clamps to [`SNR_RESEL_RANGE`], so noise and reported errors agree.
    pub fn snr_pixel_for(&self, lambda_a: f64, dv_kms: f64) -> Option<f64> {
        let cfg = self.sanitized();
        let snr = cfg.snr.filter(|&s| s > 0.0)?;
        Some(snr_per_pixel(
            snr.clamp(SNR_RESEL_RANGE.0, SNR_RESEL_RANGE.1),
            dv_kms,
            cfg.resel_resolving_power(lambda_a),
        ))
    }
}

/// A single fitted Voigt absorption component.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct VoigtComponent {
    pub log10_n_cm2: f64,
    pub b_kms: f64,
    pub v_center_kms: f64,
}

/// Output of fast multi-component Voigt fitting.
#[derive(Debug, Clone, Default, Serialize, Deserialize)]
pub struct VoigtFitResult {
    pub components: Vec<VoigtComponent>,
    pub model_flux: Vec<f64>,
    pub reduced_chi2: f64,
    /// What the fit could not establish, e.g. the b of an unresolved line.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// Whether the summed column is a measurement or a lower limit, from the spectra alone.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<ColumnCheck>,
    /// The fit against the true column of the gas. Synthetic spectra only; never used by the fit.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub gas: Option<GasComparison>,
}

/// Synthesized absorption spectrum and summary observables for one ion.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IonSpectrum {
    pub ion: IonId,
    pub name: String,
    pub label: String,
    /// Observing band ("UV", "EUV" or "X-ray") that selected the resolving power.
    #[serde(default)]
    pub band: String,
    pub lambda_a: f64,
    /// Turbulent broadening the spectrum was made with [km/s]; `None` in a record that predates it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b_turb_kms: Option<f64>,
    pub velocity_kms: Vec<f64>,
    /// Pixel-mean optical depth (tau on the sub-sampled grid, box-averaged). For lines
    /// narrower than a pixel the peak is lower than the line-centre tau.
    pub tau: Vec<f64>,
    /// Pixel-mean exp(-tau); not exp(-`tau`) where a line is narrower than a pixel.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flux_true: Vec<f64>,
    /// `flux_true` convolved with the LSF on the output grid.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flux_lsf: Vec<f64>,
    pub flux_observed: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub log10_n_cm2: f64,
    pub ew_angstrom: f64,
    pub v_centroid_kms: f64,
    pub dv90_kms: f64,
    pub voigt_fit: Option<VoigtFitResult>,
    /// Explicit warning when a requested tabulated COS LSF does not cover the observed-frame
    /// wavelength `(1 + z) * lambda_rest` and synthesis fell back to the Gaussian LSF.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lsf_warning: Option<String>,
}

/// Synthesize a single ion's exact FP64 Voigt absorption spectrum from ray cell samples
/// using the 4-wide SoA autovectorized Faddeeva kernel (`voigt_profile_slice`).
pub fn synthesize_ion_spectrum(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> IonSpectrum {
    synthesize_ion_spectrum_impl(ion, samples, cfg, true, None)
}

/// Scalar reference version of [`synthesize_ion_spectrum`] calling `faddeeva_voigt_h` per pixel.
/// Used for accuracy verification and `cgs bench` scalar-vs-SIMD speedup benchmarking.
pub fn synthesize_ion_spectrum_scalar(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> IonSpectrum {
    synthesize_ion_spectrum_impl(ion, samples, cfg, false, None)
}

/// The four numbers of a transition that set its optical depth.
#[derive(Debug, Clone, Copy, PartialEq)]
pub struct LineAtom {
    /// Vacuum rest wavelength [Angstrom].
    pub lambda_a: f64,
    /// Absorption oscillator strength.
    pub f_osc: f64,
    /// Radiative damping constant [s^-1].
    pub gamma_s: f64,
    /// Atomic mass [amu].
    pub mass_amu: f64,
}

impl From<&IonSpec> for LineAtom {
    fn from(spec: &IonSpec) -> Self {
        Self {
            lambda_a: spec.lambda_a,
            f_osc: spec.f_osc,
            gamma_s: spec.gamma_s,
            mass_amu: spec.mass_amu,
        }
    }
}

impl From<&LineSpec> for LineAtom {
    fn from(line: &LineSpec) -> Self {
        Self {
            lambda_a: line.lambda_a,
            f_osc: line.f_osc,
            gamma_s: line.gamma_s,
            mass_amu: line.mass_amu,
        }
    }
}

/// Line parameters `(v0 [km/s], b [km/s], a, tau_0)` of every cell that absorbs in `ion`,
/// plus the total column of the ion along the ray [cm^-2].
fn ion_lines(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> (Vec<(f64, f64, f64, f64)>, f64) {
    let ion_idx = ion.index();
    line_params(
        ion.spec().into(),
        samples,
        |_, cell| cell.ion_densities[ion_idx],
        cfg,
    )
}

/// [`ion_lines`] for any transition: `density(i, cell)` is the absorber density [cm^-3] of
/// sample `i`.
fn line_params(
    atom: LineAtom,
    samples: &[RayCellSample],
    density: impl Fn(usize, &RayCellSample) -> f64,
    cfg: &SynthesisConfig,
) -> (Vec<(f64, f64, f64, f64)>, f64) {
    let lambda_cm = atom.lambda_a * 1e-8;
    let coeff_tau = SQRT_PI_E2_OVER_MEC * atom.f_osc * lambda_cm;
    let a_prefactor = (atom.gamma_s * lambda_cm) / (4.0 * PI);
    let two_kb_over_m = (2.0 * K_B_ERG) / (atom.mass_amu * AMU_G);
    let b_turb_cms = if cfg.b_turb_kms.is_finite() {
        cfg.b_turb_kms.max(0.0)
    } else {
        0.0
    } * 1e5;
    let b_turb_sq = b_turb_cms * b_turb_cms;
    let mut total_col = 0.0_f64;
    let mut lines: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(samples.len());
    for (i, cell) in samples.iter().enumerate() {
        let n_ion = density(i, cell);
        if !(n_ion.is_finite()
            && n_ion > 0.0
            && cell.dl_kpc.is_finite()
            && cell.dl_kpc > 0.0
            && cell.v_los_kms.is_finite()
            && cell.temp_k.is_finite())
        {
            continue;
        }
        let n_col = n_ion * cell.dl_kpc * KPC_TO_CM;
        if !n_col.is_finite() {
            continue;
        }
        total_col += n_col;
        if n_col < 1e7 {
            continue;
        }

        // Thermal + turbulent Doppler parameter b [cm/s] without redundant sqrt/square round-trip
        let b_therm_sq = two_kb_over_m * cell.temp_k.max(10.0);
        let b_cms = (b_therm_sq + b_turb_sq).sqrt().max(1e4);
        if !b_cms.is_finite() {
            continue;
        }
        let inv_b_cms = 1.0 / b_cms;

        // Damping parameter a = Gamma * lambda / (4 * pi * b)
        let a_damp = a_prefactor * inv_b_cms;
        let tau_0 = coeff_tau * n_col * inv_b_cms;

        // Skip negligible cells
        if !a_damp.is_finite() || !tau_0.is_finite() || tau_0 < 1e-7 {
            continue;
        }
        lines.push((cell.v_los_kms, b_cms * 1e-5, a_damp, tau_0));
    }
    (lines, total_col)
}

/// Smallest odd k for which `dv / k <= b / 3`, with `n_pix * k` at most `max_fine`.
pub(crate) fn subsample_factor(dv: f64, b_kms: f64, n_pix: usize, max_fine: usize) -> usize {
    if !b_kms.is_finite() || b_kms <= 0.0 || dv <= 0.0 {
        return 1;
    }
    let k_max = ((max_fine / n_pix.max(1)).max(1) - 1) | 1;
    (((dv / (b_kms / 3.0)).ceil() as usize).max(1) | 1).min(k_max)
}

/// Odd sub-sampling factor k for tau: fine enough to resolve the narrowest line (b/3), with the
/// fine grid capped at [`MAX_FINE_PIXELS`].
fn oversample_k(lines: &[(f64, f64, f64, f64)], dv: f64, n_pix: usize) -> usize {
    let b_min = lines.iter().map(|l| l.1).fold(f64::INFINITY, f64::min);
    subsample_factor(dv, b_min, n_pix, MAX_FINE_PIXELS)
}

/// Smallest `1 + v/c` used: a pixel at or beyond `v = -c` has no wavelength and absorbs nothing.
const MIN_STRETCH: f64 = 1e-6;

/// Distance of the pixel at `v` from the rest frequency, as a velocity: `c (1 - nu/nu_0)` [km/s].
///
/// The velocity axis is linear in wavelength, `lambda = lambda_0 (1 + v/c)`, and gas moving at `v0` absorbs at
/// `lambda_0 (1 + v0/c)`. The Voigt profile is symmetric in the frequency the gas sees,
/// `nu' = nu_0 (1 + v0/c) / (1 + v/c)`, so its argument is `(nu_0 - nu') / dnu_D = (v - v0) / (b (1 + v/c))`.
/// That equals `(x(v) - x(v0)) (1 + v0/c) / b` with this function as `x`: [`line_in_frequency`] gives the last
/// two terms, and a grid mapped once serves every line. Using `(v - v0) / b` instead is off by `2 v/c` of tau in
/// a damping wing (0.008 of the continuum at log N(H I) = 21.5, 0.015 at 22).
#[inline]
pub(crate) fn frequency_offset(v_kms: f64) -> f64 {
    v_kms / (1.0 + v_kms / C_KMS).max(MIN_STRETCH)
}

/// Centre and inverse Doppler width [km/s] of a line at `v0_kms` on the axis of [`frequency_offset`].
#[inline]
pub(crate) fn line_in_frequency(v0_kms: f64, b_kms: f64) -> (f64, f64) {
    let stretch = (1.0 + v0_kms / C_KMS).max(MIN_STRETCH);
    (v0_kms / stretch, stretch / b_kms)
}

/// Where one line is evaluated.
enum LineSpan {
    /// Fine points `lo..=hi`.
    Fine(usize, usize),
    /// Every fine point of the pixels `core`, and one point at the centre of every other pixel.
    Split { core: std::ops::Range<usize> },
}

/// Pixel grid (`n_pix` pixels of `dv` from `v_min`) with `k` fine points per pixel.
#[derive(Clone, Copy)]
struct FineGrid {
    v_min: f64,
    dv: f64,
    n_pix: usize,
    k: usize,
}

impl FineGrid {
    fn n_fine(&self) -> usize {
        (self.n_pix - 1) * self.k + 1
    }

    /// First and last fine point of pixel `p`.
    fn fine_of(&self, p: usize) -> (usize, usize) {
        let half_k = (self.k - 1) / 2;
        ((p * self.k).saturating_sub(half_k), (p * self.k + half_k).min(self.n_fine() - 1))
    }

    /// Weak lines are evaluated within 12 b and strong ones everywhere. On a grid of more than
    /// [`MAX_SYNTHESIS_PIXELS`] fine points that would cost up to 16 times an un-sampled grid, so there a
    /// strong line has only its core on the fine points (12 b, at least 8 pixels). Its damping wing is
    /// smooth across a pixel (to 1/(4 * 8^2) = 0.4% at the join, falling as 1/v^2) and takes one point
    /// per pixel. The wing is not cut: the tails of a hundred cells add up. `None`: outside the grid.
    fn span(&self, v0: f64, b_kms: f64, a_damp: f64, tau_0: f64) -> Option<LineSpan> {
        let n_fine = self.n_fine();
        let strong = tau_0 * a_damp > 1e-4 || tau_0 > 5.0;
        if strong && n_fine <= MAX_SYNTHESIS_PIXELS {
            return Some(LineSpan::Fine(0, n_fine - 1));
        }
        if !strong {
            let inv_dv_f = 1.0 / (self.dv / self.k as f64);
            return voigt_window_bounds(v0, 12.0 * b_kms, self.v_min, inv_dv_f, n_fine)
                .map(|(lo, hi)| LineSpan::Fine(lo, hi));
        }
        let half = (12.0 * b_kms).max(8.0 * self.dv);
        let at = |v: f64| ((v - self.v_min) / self.dv).clamp(0.0, self.n_pix as f64);
        let end = (at(v0 + half) + 1.0).floor().min(self.n_pix as f64) as usize;
        Some(LineSpan::Split { core: (at(v0 - half).ceil() as usize).min(end)..end })
    }
}

/// Distance from line centre [km/s] beyond which tau < 4e-7: 12 b, or the damping wing if wider.
pub(crate) fn wing_half_width(b_kms: f64, a_damp: f64, tau_0: f64) -> f64 {
    b_kms * (tau_0 * a_damp * INV_SQRT_PI / 4e-7).sqrt().max(12.0)
}

/// Reusable per-cell optical-depth evaluator for [`crate::tau_attribution::attribute_tau`].
///
/// Shares the exact line physics, oversampling factor `k`, fine-grid velocity spacing,
/// and 12-b / damping-wing windowing of [`synthesize_ion_spectrum`], while avoiding per-cell
/// full-spectrum allocations, discarded `exp()`/`flux`/EW calculations, and out-of-window cells.
pub(crate) struct CellTauEvaluator {
    ion_idx: usize,
    coeff_tau: f64,
    a_prefactor: f64,
    two_kb_over_m: f64,
    b_turb_sq: f64,
    fine: FineGrid,
    k: usize,
    pub(crate) grid: Vec<f64>,
    pub(crate) pix: Vec<usize>,
    fine_win_lo: usize,
    fine_win_hi: usize,
    offset_f_win: Vec<f64>,
    u_buf: Vec<f64>,
    h_buf: Vec<f64>,
}

#[inline]
fn voigt_window_bounds(
    v0: f64,
    half_w: f64,
    v_min_kms: f64,
    inv_dv_f: f64,
    n_fine: usize,
) -> Option<(usize, usize)> {
    if n_fine == 0 {
        return None;
    }
    let p_min_f = (((v0 - half_w) - v_min_kms) * inv_dv_f).floor();
    let p_max_f = (((v0 + half_w) - v_min_kms) * inv_dv_f).ceil();
    if !p_min_f.is_finite() || !p_max_f.is_finite() || p_max_f < 0.0 || p_min_f >= n_fine as f64 {
        return None;
    }
    let p_min = p_min_f.max(0.0) as usize;
    let p_max = p_max_f.min((n_fine - 1) as f64) as usize;
    if p_min > p_max || p_min >= n_fine {
        return None;
    }
    Some((p_min, p_max))
}

impl CellTauEvaluator {
    pub(crate) fn new(
        ion: IonId,
        samples: &[RayCellSample],
        cfg: &SynthesisConfig,
        v_lo: f64,
        v_hi: f64,
    ) -> Self {
        let cell_cfg = SynthesisConfig {
            resolving_power: None,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: None,
            run_voigt_fit: false,
            // Sanitise with R first so the grid matches the spectrum's (R caps num_pixels).
            ..cfg.sanitized()
        };
        let cfg = &cell_cfg;
        let spec = ion.spec();
        let lambda_cm = spec.lambda_a * 1e-8;
        let coeff_tau = SQRT_PI_E2_OVER_MEC * spec.f_osc * lambda_cm;
        let a_prefactor = (spec.gamma_s * lambda_cm) / (4.0 * PI);
        let two_kb_over_m = (2.0 * K_B_ERG) / (spec.mass_amu * AMU_G);
        let b_turb_cms = if cfg.b_turb_kms.is_finite() {
            cfg.b_turb_kms.max(0.0)
        } else {
            0.0
        } * 1e5;
        let b_turb_sq = b_turb_cms * b_turb_cms;

        let n_pix = cfg.num_pixels;
        let dv = (cfg.v_max_kms - cfg.v_min_kms) / ((n_pix - 1) as f64);
        let grid: Vec<f64> = (0..n_pix)
            .map(|i| cfg.v_min_kms + (i as f64) * dv)
            .collect();
        let pix: Vec<usize> = (0..n_pix)
            .filter(|&p| grid[p] >= v_lo && grid[p] <= v_hi)
            .collect();

        // One sub-sampling factor for the whole ray, as in the spectrum, so per-cell tau sums to it.
        let k = oversample_k(&ion_lines(ion, samples, cfg).0, dv, n_pix);
        let half_k = (k - 1) / 2;
        let n_fine = (n_pix - 1) * k + 1;
        let dv_f = dv / k as f64;

        let (fine_win_lo, fine_win_hi, offset_f_win) = if let (Some(&p_first), Some(&p_last)) =
            (pix.first(), pix.last())
        {
            let lo = (p_first * k).saturating_sub(half_k);
            let hi = (p_last * k + half_k).min(n_fine - 1);
            let vf: Vec<f64> = (lo..=hi)
                .map(|j| frequency_offset(cfg.v_min_kms + (j as f64) * dv_f))
                .collect();
            (lo, hi, vf)
        } else {
            (1, 0, Vec::new())
        };
        let win_len = offset_f_win.len();

        Self {
            ion_idx: ion.index(),
            coeff_tau,
            a_prefactor,
            two_kb_over_m,
            b_turb_sq,
            fine: FineGrid { v_min: cfg.v_min_kms, dv, n_pix, k },
            k,
            grid,
            pix,
            fine_win_lo,
            fine_win_hi,
            offset_f_win,
            u_buf: vec![0.0_f64; win_len],
            h_buf: vec![0.0_f64; win_len],
        }
    }

    /// Evaluate a single cell's optical depth over `self.pix` into `out_tau` (length `self.pix.len()`).
    /// Returns `true` if the cell's line profile overlaps the attribution window and `out_tau` was
    /// populated; returns `false` if the cell has zero contribution (leaving `out_tau` untouched).
    pub(crate) fn eval_cell_into(&mut self, cell: &RayCellSample, out_tau: &mut [f64]) -> bool {
        if self.pix.is_empty() {
            return false;
        }
        let n_ion = cell.ion_densities[self.ion_idx];
        if !(n_ion.is_finite()
            && n_ion > 0.0
            && cell.dl_kpc.is_finite()
            && cell.dl_kpc > 0.0
            && cell.v_los_kms.is_finite()
            && cell.temp_k.is_finite())
        {
            return false;
        }
        let n_col = n_ion * cell.dl_kpc * KPC_TO_CM;
        if !n_col.is_finite() || n_col < 1e7 {
            return false;
        }

        let b_therm_sq = self.two_kb_over_m * cell.temp_k.max(10.0);
        let b_cms = (b_therm_sq + self.b_turb_sq).sqrt().max(1e4);
        if !b_cms.is_finite() {
            return false;
        }
        let inv_b_cms = 1.0 / b_cms;
        let a_damp = self.a_prefactor * inv_b_cms;
        let tau_0 = self.coeff_tau * n_col * inv_b_cms;
        if !a_damp.is_finite() || !tau_0.is_finite() || tau_0 < 1e-7 {
            return false;
        }

        let v0 = cell.v_los_kms;
        let b_kms = b_cms * 1e-5;
        let (x0, inv_b) = line_in_frequency(v0, b_kms);
        let (p_start, p_end) = match self.fine.span(v0, b_kms, a_damp, tau_0) {
            None => return false,
            Some(LineSpan::Fine(lo, hi)) => (lo, hi),
            Some(LineSpan::Split { core }) => {
                self.eval_split_into(x0, inv_b, a_damp, tau_0, core, out_tau);
                return true;
            }
        };

        let eval_start = p_start.max(self.fine_win_lo);
        let eval_end = p_end.min(self.fine_win_hi);
        if eval_start > eval_end {
            return false;
        }

        let span = eval_end - eval_start + 1;
        let vf_off = eval_start - self.fine_win_lo;
        let x_slice = &self.offset_f_win[vf_off..vf_off + span];
        let u_slice = &mut self.u_buf[..span];
        let h_slice = &mut self.h_buf[..span];
        for j in 0..span {
            u_slice[j] = (x_slice[j] - x0) * inv_b;
        }
        voigt_profile_slice(u_slice, a_damp, h_slice);

        if self.k == 1 {
            for (idx, &p) in self.pix.iter().enumerate() {
                out_tau[idx] = if p >= eval_start && p <= eval_end {
                    tau_0 * h_slice[p - eval_start]
                } else {
                    0.0
                };
            }
        } else {
            let k = self.k;
            let tau0_over_k = tau_0 / (k as f64);
            for (idx, &p) in self.pix.iter().enumerate() {
                let (lo, hi) = self.fine.fine_of(p);
                let ov_lo = lo.max(eval_start);
                let ov_hi = hi.min(eval_end);
                if ov_lo <= ov_hi {
                    let mut acc = 0.0_f64;
                    for &h in &h_slice[(ov_lo - eval_start)..=(ov_hi - eval_start)] {
                        acc += h;
                    }
                    let cnt = hi - lo + 1;
                    out_tau[idx] = if cnt == k {
                        acc * tau0_over_k
                    } else {
                        acc * (tau_0 / cnt as f64)
                    };
                } else {
                    out_tau[idx] = 0.0;
                }
            }
        }
        true
    }
}

impl CellTauEvaluator {
    /// [`LineSpan::Split`] for [`Self::eval_cell_into`].
    fn eval_split_into(
        &mut self,
        x0: f64,
        inv_b: f64,
        a_damp: f64,
        tau_0: f64,
        core: std::ops::Range<usize>,
        out_tau: &mut [f64],
    ) {
        for (out, &p) in out_tau.iter_mut().zip(&self.pix) {
            if core.contains(&p) {
                let (lo, hi) = self.fine.fine_of(p);
                let n = hi - lo + 1;
                let x = &self.offset_f_win[lo - self.fine_win_lo..=hi - self.fine_win_lo];
                for (u, &x) in self.u_buf.iter_mut().zip(x) {
                    *u = (x - x0) * inv_b;
                }
                voigt_profile_slice(&self.u_buf[..n], a_damp, &mut self.h_buf[..n]);
                *out = tau_0 * self.h_buf[..n].iter().sum::<f64>() / n as f64;
            } else {
                let mut h = [0.0];
                voigt_profile_slice(&[(frequency_offset(self.grid[p]) - x0) * inv_b], a_damp, &mut h);
                *out = tau_0 * h[0];
            }
        }
    }
}

/// Sub-sampling factor [`synthesize_ion_spectrum`] uses for `ion` over all of `samples`.
/// Per-cell syntheses must reuse it so their tau sums to the full spectrum's tau.
pub(crate) fn oversample_factor(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> usize {
    let cfg = cfg.sanitized();
    let dv = (cfg.v_max_kms - cfg.v_min_kms) / ((cfg.num_pixels - 1) as f64);
    oversample_k(&ion_lines(ion, samples, &cfg).0, dv, cfg.num_pixels)
}

/// [`synthesize_ion_spectrum`] with a fixed sub-sampling factor `k` (odd), for callers that
/// synthesise subsets of a ray and need the same fine grid as the whole ray.
pub(crate) fn synthesize_ion_spectrum_with_k(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
    k: usize,
) -> IonSpectrum {
    synthesize_ion_spectrum_impl(ion, samples, cfg, true, Some(k | 1))
}

fn synthesize_ion_spectrum_impl(
    ion: IonId,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
    use_batch_simd: bool,
    k_fixed: Option<usize>,
) -> IonSpectrum {
    // Every caller (HTTP, chat, live RPC) reaches this point, so bound the request here.
    let cfg = &cfg.sanitized();
    let spec = ion.spec();
    // Pass 1: line parameters (v0, b [km/s], a, tau_0) of every cell that contributes.
    let (lines, total_col) = ion_lines(ion, samples, cfg);
    let noise_seed = cfg
        .noise_seed
        .wrapping_add((ion.index() as u64 + 1).wrapping_mul(0x517C_C1B7_2722_0A95));
    let s = synthesize_from_lines(
        spec.lambda_a,
        lines,
        total_col,
        noise_seed,
        cfg,
        use_batch_simd,
        k_fixed,
    );
    let voigt_fit = if cfg.run_voigt_fit && s.ew_angstrom > 1e-4 {
        let mut fit = fit_voigt_components_with_lsf_at_z(
            ion,
            &s.velocity_kms,
            &s.flux_observed,
            &s.flux_err,
            s.r_line,
            s.cos_lsf,
            cfg.redshift,
            6,
        );
        check_fit(&mut fit, ion, samples, &s, cfg);
        Some(fit)
    } else {
        None
    };
    IonSpectrum {
        ion,
        name: spec.name.to_string(),
        label: spec.label.to_string(),
        band: s.band.to_string(),
        lambda_a: spec.lambda_a,
        b_turb_kms: Some(cfg.b_turb_kms),
        velocity_kms: s.velocity_kms,
        tau: s.tau,
        flux_true: s.flux_true,
        flux_lsf: s.flux_lsf,
        flux_observed: s.flux_observed,
        flux_err: s.flux_err,
        log10_n_cm2: s.log10_n_cm2,
        ew_angstrom: s.ew_angstrom,
        v_centroid_kms: s.v_centroid_kms,
        dv90_kms: s.dv90_kms,
        voigt_fit,
        lsf_warning: s.lsf_warning,
    }
}

/// Fill in what the fitted column is worth ([`crate::voigt_fit::fit_check`]) and how it compares with the gas.
/// The weaker line is the one [`synthesize_lines`] would give for the same ray, noise included.
fn check_fit(
    fit: &mut VoigtFitResult,
    ion: IonId,
    samples: &[RayCellSample],
    s: &SynthesizedLine,
    cfg: &SynthesisConfig,
) {
    if fit.components.is_empty() {
        return;
    }
    let spectrum = |atom: LineAtom, id: Option<&str>, s: &SynthesizedLine| crate::voigt_fit::TransitionSpectrumInput {
        line_id: id.map(String::from),
        label: id.map(|i| i.replace('_', " ")),
        lambda_rest_a: Some(atom.lambda_a),
        f_osc: Some(atom.f_osc),
        gamma_s: Some(atom.gamma_s),
        vel_kms: s.velocity_kms.clone(),
        flux: s.flux_observed.clone(),
        flux_err: s.flux_err.clone(),
        resolving_power: s.r_line,
        lsf: s.cos_lsf,
        redshift: Some(cfg.redshift),
    };
    let spec = ion.spec();
    let weaker = weaker_lines(spec.name, spec.lambda_a, spec.f_osc).into_iter().map(|line| {
        let atom = LineAtom::from(line);
        let (lines, total) = line_params(atom, samples, |_, cell| cell.ion_densities[ion.index()], cfg);
        let seed = cfg.noise_seed.wrapping_add(fnv1a64(line.id));
        spectrum(atom, Some(line.id), &synthesize_from_lines(atom.lambda_a, lines, total, seed, cfg, true, None))
    });
    let components: Vec<_> = fit.components.iter().map(|c| (c.v_center_kms, c.log10_n_cm2, c.b_kms)).collect();
    let column = check_column(&spectrum(spec.into(), None, s), &components, weaker);
    fit.warnings.splice(0..0, column.reasons.iter().cloned());
    fit.gas = GasComparison::new(column.log10_n_fit, s.log10_n_cm2);
    fit.column = Some(column);
}

/// What [`synthesize_from_lines`] returns: the arrays and observables of one transition.
struct SynthesizedLine {
    band: &'static str,
    r_line: Option<f64>,
    cos_lsf: Option<crate::cos_lsf::CosLsf>,
    velocity_kms: Vec<f64>,
    tau: Vec<f64>,
    flux_true: Vec<f64>,
    flux_lsf: Vec<f64>,
    flux_observed: Vec<f64>,
    flux_err: Vec<f64>,
    log10_n_cm2: f64,
    ew_angstrom: f64,
    v_centroid_kms: f64,
    dv90_kms: f64,
    lsf_warning: Option<String>,
}

/// Optical depth, flux, LSF, noise and observables of one transition at `lambda_a` from its
/// per-cell line parameters. `cfg` is already sanitized; `noise_seed` is the final seed.
fn synthesize_from_lines(
    lambda_a: f64,
    lines: Vec<(f64, f64, f64, f64)>,
    total_col: f64,
    noise_seed: u64,
    cfg: &SynthesisConfig,
    use_batch_simd: bool,
    k_fixed: Option<usize>,
) -> SynthesizedLine {
    let band = band_of_wavelength(lambda_a);
    let r_ion = cfg.resolving_power_for(band);
    let n_pix = cfg.num_pixels;
    let dv = (cfg.v_max_kms - cfg.v_min_kms) / ((n_pix - 1) as f64);
    let velocity_kms: Vec<f64> = (0..n_pix)
        .map(|i| cfg.v_min_kms + (i as f64) * dv)
        .collect();

    // tau is evaluated on a grid k times finer than the output and box-averaged onto the
    // output pixels; k is odd so each output pixel averages exactly k centred fine samples.
    let k = k_fixed.unwrap_or_else(|| oversample_k(&lines, dv, n_pix));
    let half_k = (k - 1) / 2;
    let n_fine = (n_pix - 1) * k + 1;
    let dv_f = dv / k as f64;
    let offset_kms: Vec<f64> = velocity_kms.iter().map(|&v| frequency_offset(v)).collect();
    let offset_f_owned: Option<Vec<f64>> = if k == 1 || lines.is_empty() {
        None
    } else {
        Some((0..n_fine).map(|j| frequency_offset(cfg.v_min_kms + (j as f64) * dv_f)).collect())
    };
    let offset_f: &[f64] = offset_f_owned.as_deref().unwrap_or(&offset_kms);

    let grid = FineGrid { v_min: cfg.v_min_kms, dv, n_pix, k };

    // Add one line's tau to the fine points and, for a split line, its wing to `wing` (one value per
    // pixel). `add` evaluates the profile at the given frequency offsets.
    let add_line = |&(v0, b_kms, a_damp, tau_0): &(f64, f64, f64, f64),
                    tau_acc: &mut [f64],
                    wing: &mut [f64],
                    add: &mut dyn FnMut(&[f64], &mut [f64])| {
        match grid.span(v0, b_kms, a_damp, tau_0) {
            None => {}
            Some(LineSpan::Fine(lo, hi)) => add(&offset_f[lo..=hi], &mut tau_acc[lo..=hi]),
            Some(LineSpan::Split { core }) => {
                if !core.is_empty() {
                    let (lo, hi) = (grid.fine_of(core.start).0, grid.fine_of(core.end - 1).1);
                    add(&offset_f[lo..=hi], &mut tau_acc[lo..=hi]);
                }
                for side in [0..core.start, core.end..n_pix] {
                    if !side.is_empty() {
                        add(&offset_kms[side.clone()], &mut wing[side]);
                    }
                }
            }
        }
    };

    // Accumulate a slice of lines into `tau_acc` using caller-owned scratch buffers.
    let accumulate_lines_simd =
        |chunk: &[(f64, f64, f64, f64)],
         tau_acc: &mut [f64],
         wing: &mut [f64],
         u_buf: &mut [f64],
         h_buf: &mut [f64]| {
            for line in chunk {
                let &(v0, b_kms, a_damp, tau_0) = line;
                let (x0, inv_b) = line_in_frequency(v0, b_kms);
                add_line(line, tau_acc, wing, &mut |x, acc| {
                    let (u, h) = (&mut u_buf[..x.len()], &mut h_buf[..x.len()]);
                    for (u, &x) in u.iter_mut().zip(x) {
                        *u = (x - x0) * inv_b;
                    }
                    voigt_profile_slice(u, a_damp, h);
                    for (t, &h) in acc.iter_mut().zip(h.iter()) {
                        *t += tau_0 * h;
                    }
                });
            }
        };
    let mut tau_wing = vec![0.0_f64; if n_fine > MAX_SYNTHESIS_PIXELS { n_pix } else { 0 }];

    let mut tau_f = if lines.is_empty() {
        vec![0.0_f64; n_fine]
    } else if use_batch_simd {
        // Not on the finest grids: one buffer set per thread would cost several MB each, for each ion.
        if lines.len() >= 64
            && n_fine <= MAX_SYNTHESIS_PIXELS
            && lines.len().saturating_mul(n_fine) >= 131_072
        {
            // Deterministic chunked parallel reduction: adopt the first chunk's optical-depth
            // buffer directly and accumulate remaining chunks in fixed order (avoids allocating
            // and summing into an extra `vec![0.0; n_fine]`).
            // The chunk size ignores the thread count: the partial sums, and so the bits, are the same on any pool.
            let chunk_size = lines.len().div_ceil(crate::perf_accel::FOLD_PARTS).max(16);
            let partials: Vec<Vec<f64>> = lines
                .par_chunks(chunk_size)
                .map(|chunk| {
                    let mut local_tau = vec![0.0_f64; n_fine];
                    let mut u_buf = vec![0.0_f64; n_fine];
                    let mut h_buf = vec![0.0_f64; n_fine];
                    accumulate_lines_simd(chunk, &mut local_tau, &mut [], &mut u_buf, &mut h_buf);
                    local_tau
                })
                .collect();
            let mut iter = partials.into_iter();
            let mut acc = iter.next().unwrap_or_else(|| vec![0.0_f64; n_fine]);
            for partial in iter {
                for (dst, &src) in acc.iter_mut().zip(partial.iter()) {
                    *dst += src;
                }
            }
            acc
        } else {
            let mut acc = vec![0.0_f64; n_fine];
            let mut u_buf = vec![0.0_f64; n_fine];
            let mut h_buf = vec![0.0_f64; n_fine];
            accumulate_lines_simd(&lines, &mut acc, &mut tau_wing, &mut u_buf, &mut h_buf);
            acc
        }
    } else {
        let mut acc = vec![0.0_f64; n_fine];
        for line in &lines {
            let &(v0, b_kms, a_damp, tau_0) = line;
            let (x0, inv_b) = line_in_frequency(v0, b_kms);
            add_line(line, &mut acc, &mut tau_wing, &mut |x, acc| {
                for (t, &x) in acc.iter_mut().zip(x) {
                    *t += tau_0 * faddeeva_voigt_h(a_damp, (x - x0) * inv_b);
                }
            });
        }
        acc
    };
    for (p, &t) in tau_wing.iter().enumerate() {
        let (lo, hi) = grid.fine_of(p);
        for fine in &mut tau_f[lo..=hi] {
            *fine += t;
        }
    }

    // Fuse exp(-tau), equivalent width integration, and disjoint box-averaging onto the output
    // grid so k > 1 avoids allocating an intermediate `flux_true_f: Vec<f64>` of length `n_fine`.
    // Use `-(-t).exp_m1()` for EW accumulation to avoid catastrophic cancellation when tau << 1.
    let (tau, flux_true, ew_sum) = if k == 1 {
        let mut flux_true = Vec::with_capacity(n_fine);
        let mut ew_sum = 0.0_f64;
        let mut tau_out = tau_f;
        for t in &mut tau_out {
            let t_safe = if t.is_finite() {
                t.max(0.0)
            } else if t.is_sign_positive() {
                f64::MAX
            } else {
                0.0
            };
            *t = t_safe;
            let t_exp = t_safe.min(500.0);
            let f = (-t_exp).exp();
            ew_sum += -((-t_exp).exp_m1());
            flux_true.push(f);
        }
        (tau_out, flux_true, ew_sum)
    } else {
        let mut tau = Vec::with_capacity(n_pix);
        let mut flux_true = Vec::with_capacity(n_pix);
        let mut ew_sum = 0.0_f64;
        let n_fine_last = n_fine - 1;
        let inv_k = 1.0 / (k as f64);
        for i in 0..n_pix {
            let lo = (i * k).saturating_sub(half_k);
            let hi = (i * k + half_k).min(n_fine_last);
            let mut t_acc = 0.0_f64;
            let mut f_acc = 0.0_f64;
            for &t in &tau_f[lo..=hi] {
                let t_safe = if t.is_finite() {
                    t.max(0.0)
                } else if t.is_sign_positive() {
                    f64::MAX
                } else {
                    0.0
                };
                let t_exp = t_safe.min(500.0);
                let f = (-t_exp).exp();
                t_acc += t_safe;
                f_acc += f;
                ew_sum += -((-t_exp).exp_m1());
            }
            let cnt = hi - lo + 1;
            let inv_cnt = if cnt == k { inv_k } else { 1.0 / cnt as f64 };
            let mean_t = t_acc * inv_cnt;
            tau.push(if mean_t.is_finite() { mean_t } else { f64::MAX });
            flux_true.push((f_acc * inv_cnt).clamp(0.0, 1.0));
        }
        (tau, flux_true, ew_sum)
    };
    let ew_angstrom = ew_sum * (dv_f * (lambda_a / C_KMS));

    // The LSF runs on the output grid, as in Trident: its cost stays within the `sanitized()`
    // bounds and the UI's re-convolution of `flux_true` (ui/src/lib/lsf.ts) reproduces it exactly.
    // Gate tabulated COS LSFs on the observed-frame wavelength `(1 + z) * lambda_rest` against
    // the grating's actual tabulated coverage (`table_covers`), falling back to Gaussian LSF
    // with an explicit warning rather than silently clamping to a band-edge column.
    let lambda_obs_a = lambda_a * (1.0 + cfg.redshift);
    let cos_lsf = cfg.lsf.filter(|lsf| lsf.table_covers(lambda_obs_a));
    let lsf_warning = match (cfg.lsf, cos_lsf) {
        (Some(req_lsf), None) => Some(format!(
            "Requested COS LSF {:?} does not cover observed wavelength {:.2} A \
             (rest {:.2} A at z={:.4}); fell back to Gaussian LSF.",
            req_lsf, lambda_obs_a, lambda_a, cfg.redshift
        )),
        _ => None,
    };
    let flux_lsf = match (cos_lsf, r_ion) {
        (Some(lsf), _) => lsf.convolve(&flux_true, dv, lambda_obs_a),
        (None, Some(r)) if r > 10.0 => convolve_lsf(&flux_true, dv, r),
        _ => flux_true.clone(),
    };

    // Deterministic seeded photon noise
    let (flux_observed, flux_err) = match cfg.snr_pixel_for(lambda_a, dv) {
        Some(snr_pix) => apply_photon_noise(&flux_lsf, snr_pix, noise_seed),
        _ => (flux_lsf.clone(), vec![0.01; n_pix]),
    };

    // Apparent-optical-depth-weighted velocity centroid and Delta v_90 on the LSF-convolved
    // spectrum (matching `kinematics.rs::compute_kinematics_with_continuum_err`).
    let tau_lsf: Vec<f64> = flux_lsf
        .iter()
        .map(|&f| -(f.clamp(1.0e-3, 1.0)).ln())
        .collect();
    let (v_centroid_kms, dv90_kms) = compute_kinematics(&velocity_kms, &tau_lsf);

    SynthesizedLine {
        band,
        r_line: r_ion,
        cos_lsf,
        velocity_kms,
        tau,
        flux_true,
        flux_lsf,
        flux_observed,
        flux_err,
        log10_n_cm2: if total_col.is_finite() && total_col > 0.0 {
            total_col.log10()
        } else if total_col.is_infinite() && total_col.is_sign_positive() {
            f64::MAX.log10()
        } else {
            0.0
        },
        ew_angstrom,
        v_centroid_kms,
        dv90_kms,
        lsf_warning,
    }
}

/// Synthesize all 16 ions in parallel using `rayon` and the 4-wide SoA Voigt batch kernel.
pub fn synthesize_all_16_ions(
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> Vec<IonSpectrum> {
    ALL_IONS
        .par_iter()
        .map(|&ion| synthesize_ion_spectrum(ion, samples, cfg))
        .collect()
}

/// Scalar reference version of [`synthesize_all_16_ions`] for benchmark comparison.
pub fn synthesize_all_16_ions_scalar(
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> Vec<IonSpectrum> {
    ALL_IONS
        .par_iter()
        .map(|&ion| synthesize_ion_spectrum_scalar(ion, samples, cfg))
        .collect()
}

/// Most lines one request may synthesise beyond the 16 ions.
pub const MAX_LINES_PER_REQUEST: usize = 64;

/// `abundance_source` of a line: the cell's own element mass fraction (C, N, O, Ne, Mg, Si, Fe).
pub const LINE_ABUNDANCE_TRACKED: &str = "tracked";
/// `abundance_source` of a line: GASS10 solar ratio times the cell metallicity.
pub const LINE_ABUNDANCE_SOLAR_SCALED: &str = "solar_scaled";
/// `abundance_source` of a hydrogen line: the cell's hydrogen density itself.
pub const LINE_ABUNDANCE_HYDROGEN: &str = "hydrogen";

/// Solar log10 (n_X / n_H) per metal, one cited row each: Grevesse, Asplund, Sauval & Scott (2010,
/// Ap&SS 328, 179), photospheric, copied by `scripts/build_solar_abundances.py` from the file
/// CLOUDY's `abundances GASS10` reads. Elements with an engine ion take
/// `IonSpec::solar_abundance`, so a line and its engine ion share one number.
/// shortcut: metals only (every entry scales with Z); the list has no helium line. A helium
/// line needs He/H without the Z factor before it is added there.
const SOLAR_ABUNDANCES_TSV: &str = include_str!("../data/solar_abundances_gass10.tsv");

/// How a line of the list gets its absorber density.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LineDensitySource {
    /// One of the 16 engine ions: the ray's own density of that ion, so a doublet partner has
    /// the column of the engine line and the Lyman series follows the H I rule. Either model.
    EngineIon(IonId),
    /// `n_H (n_X / n_H) f_stage` from the all-stage CLOUDY c23.01 / FG20 table.
    StageTable(StageRow),
}

impl LineDensitySource {
    /// `engine_ion` or `stage_table`, as written in API responses.
    pub const fn id(self) -> &'static str {
        match self {
            Self::EngineIon(_) => "engine_ion",
            Self::StageTable(_) => "stage_table",
        }
    }
}

/// Engine ion with exactly this name (`SIII` is S III, never `SiII`).
fn engine_ion_named(name: &str) -> Option<IonId> {
    ALL_IONS.into_iter().find(|ion| ion.spec().name == name)
}

/// A metal engine ion of `element`: it carries the element's solar abundance and its
/// tracked-abundance rule. `None` for hydrogen and for elements without an engine ion.
fn engine_ion_of_element(element: &str) -> Option<IonId> {
    ALL_IONS.into_iter().find(|ion| {
        let spec = ion.spec();
        spec.scales_with_z
            && spec
                .name
                .strip_prefix(element)
                .is_some_and(|rest| !rest.starts_with(|c: char| c.is_ascii_lowercase()))
    })
}

/// GASS10 number abundance `n_X / n_H` at solar metallicity, `None` when not on file.
fn solar_abundance_of(element: &str) -> Option<f64> {
    engine_ion_of_element(element)
        .map(|ion| ion.spec().solar_abundance)
        .or_else(|| {
            SOLAR_ABUNDANCES_TSV
                .lines()
                .find_map(|row| row.strip_prefix(element)?.strip_prefix('\t'))
                .and_then(|rest| rest.split('\t').next()?.parse::<f64>().ok())
                .map(|log_a| 10f64.powf(log_a))
        })
}

/// Stages the table holds but lines do not use, with the reason a request gets. Ni II: the largest
/// column changes on the validation rays (`scripts/trace_ni2_ion_balance.py`; 0.95 dex is for the
/// upper limit of the reverse rate). The other 20 solar-scaled ions move by at most 0.15 dex.
const UNRELIABLE_STAGES: [(&str, u8, &str); 1] = [(
    "Ni",
    2,
    "the Ni II fraction rests on one estimated rate, charge exchange of Ni III with H: a factor of 3 in it moves the column by up to 0.56 dex, and the reverse rate CLOUDY lacks could lower it by up to 0.95 dex",
)];

/// Where `line` takes its density under `model`, or the plain reason it cannot be synthesised.
/// The reason is what the API returns with status 400: the model is never switched silently.
pub fn line_density_source(
    line: &LineSpec,
    model: IonizationModel,
) -> Result<LineDensitySource, String> {
    if !line.from_ground_level() {
        return Err(format!(
            "{} absorbs from an excited level ({} cm^-1 above the ground level); level populations are not modeled",
            line.id, line.e_lower_cm1
        ));
    }
    if let Some(ion) = engine_ion_named(line.ion()) {
        return Ok(LineDensitySource::EngineIon(ion));
    }
    let table = stage_table();
    let Some(row) = table.row(line.element, line.stage) else {
        return Err(format!(
            "{} needs the ionization fraction of {} stage {}, which no shipped table holds",
            line.id, line.element, line.stage
        ));
    };
    if let Some((_, _, why)) = UNRELIABLE_STAGES
        .iter()
        .find(|(el, stage, _)| *el == line.element && *stage == line.stage)
    {
        return Err(format!("{}: {why}", line.id));
    }
    if solar_abundance_of(line.element).is_none() {
        return Err(format!(
            "{}: no solar abundance on file for {}",
            line.id, line.element
        ));
    }
    if model != table.model() {
        return Err(format!(
            "{} needs the ionization fraction of {} stage {}, which only the {} model has; {} holds 16 ions. Request model={}",
            line.id,
            line.element,
            line.stage,
            table.model().id(),
            model.id(),
            table.model().id()
        ));
    }
    Ok(LineDensitySource::StageTable(row))
}

/// Resolve requested line ids against the line list `line_list` (only `halosight-v1` exists).
/// Errors are plain sentences for a 400 response: too many lines, an unknown list, an unknown
/// or repeated id, or a line `model` cannot provide.
pub fn resolve_lines(
    ids: &[String],
    line_list: Option<&str>,
    model: IonizationModel,
) -> Result<Vec<(&'static LineSpec, LineDensitySource)>, String> {
    if let Some(list) = line_list.map(str::trim).filter(|l| !l.is_empty()) {
        if list != LINE_LIST_ID {
            let shown: String = list.chars().take(64).collect();
            return Err(format!(
                "Unknown line_list '{shown}'. Supported: {LINE_LIST_ID}"
            ));
        }
    }
    if ids.len() > MAX_LINES_PER_REQUEST {
        return Err(format!(
            "{} lines requested; at most {MAX_LINES_PER_REQUEST} per request",
            ids.len()
        ));
    }
    let mut out: Vec<(&'static LineSpec, LineDensitySource)> = Vec::with_capacity(ids.len());
    for raw in ids {
        let id = raw.trim();
        let Some(line) = crate::line_catalog::find_line(id) else {
            let shown: String = id.chars().take(64).collect();
            let ion = id.split('_').next().unwrap_or("");
            let near: Vec<&str> = crate::line_catalog::line_catalog()
                .iter()
                .filter(|l| l.ion() == ion)
                .map(|l| l.id)
                .take(12)
                .collect();
            return Err(if near.is_empty() {
                format!("Unknown line '{shown}' in {LINE_LIST_ID}; GET /api/lines lists every id")
            } else {
                format!(
                    "Unknown line '{shown}' in {LINE_LIST_ID}. Lines of {ion}: {}",
                    near.join(", ")
                )
            });
        };
        if out.iter().any(|(l, _)| l.id == line.id) {
            return Err(format!("Line {} is listed twice", line.id));
        }
        out.push((line, line_density_source(line, model)?));
    }
    Ok(out)
}

/// Absorber density of one line along a ray, with the labels its spectrum must carry.
#[derive(Debug, Clone, PartialEq)]
pub struct LineDensities {
    /// Density [cm^-3] per ray sample.
    pub n_cm3: Vec<f64>,
    /// One of the `LINE_ABUNDANCE_*` labels.
    pub abundance_source: &'static str,
    /// Caveats that apply to this line on this ray (`density_follows_hi_source`,
    /// `no_dust_depletion`, `strongly_depleted`, `below_chianti_warm_gas`, `below_grid_T`,
    /// `gamma_lower_limit`, `multiplet_mean`).
    pub notes: Vec<&'static str>,
}

/// Caveats that hold for `line` on every ray; `GET /api/lines` lists them.
pub fn line_notes(line: &LineSpec) -> Vec<&'static str> {
    let mut notes = Vec::new();
    // H I is the snapshot's own neutral fraction unless the request set `hi_model`; the ion
    // model does not decide it. The response's `hi_source` says which.
    if line.element == "H" {
        notes.push("density_follows_hi_source");
    }
    if line.gamma_kind == GammaKind::SingleBranch {
        notes.push("gamma_lower_limit");
    }
    if line.multiplet {
        notes.push("multiplet_mean");
    }
    // The tables keep every atom in the gas phase. The second group is mostly in grains in cool
    // gas (Jenkins 2009 for Ti, Cr, Mn, Fe and Ni), so its real columns can be much lower.
    if matches!(line.element, "Mg" | "Si" | "Na" | "P" | "Ar" | "Zn") {
        notes.push("no_dust_depletion");
    } else if matches!(line.element, "Al" | "Ca" | "Ti" | "Cr" | "Mn" | "Fe" | "Ni") {
        notes.extend(["no_dust_depletion", "strongly_depleted"]);
    }
    // 0.85, 2.21 and 0.74 dex below CHIANTI at log T = 4.5 in dense gas, cause not traced
    // (`docs/IONS_AND_LINES.md`, section 5).
    if matches!((line.element, line.stage), ("Ti" | "Cr" | "Zn", 2)) {
        notes.push("below_chianti_warm_gas");
    }
    notes
}

/// Density of `line` in every sample of a ray cast at `redshift`.
///
/// `source` comes from [`line_density_source`]. `snapshot` is the snapshot the ray was cast
/// on; with it a tracked element (C, N, O, Ne, Mg, Si, Fe) uses the cell's own abundance,
/// exactly as the 16 ions do. The samples must already carry the densities of the model the
/// request asked for.
pub fn line_number_densities(
    line: &LineSpec,
    source: LineDensitySource,
    samples: &[RayCellSample],
    snapshot: Option<&GasSnapshot>,
    redshift: f64,
) -> LineDensities {
    let tracked_snapshot = snapshot
        .filter(|s| s.abundance_source() == crate::snapshot::ABUNDANCE_SOURCE_TRACKED);
    let element_ion = engine_ion_of_element(line.element);
    let abundance_source = if line.element == "H" {
        LINE_ABUNDANCE_HYDROGEN
    } else if element_ion.is_some() && tracked_snapshot.is_some() {
        LINE_ABUNDANCE_TRACKED
    } else {
        LINE_ABUNDANCE_SOLAR_SCALED
    };
    let n_cm3: Vec<f64> = match source {
        LineDensitySource::EngineIon(ion) => {
            let idx = ion.index();
            samples.iter().map(|s| s.ion_densities[idx]).collect()
        }
        LineDensitySource::StageTable(row) => {
            let slice = stage_table().at_redshift(row, redshift);
            let solar = solar_abundance_of(line.element).unwrap_or(0.0);
            samples
                .iter()
                .map(|s| {
                    if !(s.nh_cm3.is_finite() && s.nh_cm3 > 0.0) {
                        return 0.0;
                    }
                    let z = if s.z_zsun.is_finite() {
                        s.z_zsun.max(0.0)
                    } else {
                        0.0
                    };
                    let f = slice.fraction(0, s.nh_cm3, s.temp_k, s.z_zsun);
                    let mut n = s.nh_cm3 * solar * z * f;
                    if let (Some(ion), Some(snap)) = (element_ion, tracked_snapshot) {
                        if s.cell_index < snap.len() {
                            // Same rule as `GasSnapshot::apply_tracked_abundances`.
                            n *= snap.tracked_abundance_scale(
                                s.cell_index,
                                ion,
                                snap.metallicity_zsun[s.cell_index] as f64,
                            );
                        }
                    }
                    n
                })
                .collect()
        }
    };
    let mut notes = line_notes(line);
    // The grids stop at 1e3 K; colder gas is evaluated at the grid edge.
    if samples
        .iter()
        .zip(&n_cm3)
        .any(|(s, n)| *n > 0.0 && s.temp_k < 1.0e3)
    {
        notes.push("below_grid_T");
    }
    LineDensities {
        n_cm3,
        abundance_source,
        notes,
    }
}

/// Synthesized absorption spectrum of one line of the line list, with its provenance.
///
/// Same arrays as [`IonSpectrum`], one velocity panel per line: a blend with a different line
/// is not modeled, and no Voigt fit is run.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LineSpectrum {
    /// Line id in `line_list` (`OVI_1037`).
    pub line_id: String,
    pub line_list: String,
    /// Ion in the engine's spelling (`OVI`).
    pub ion: String,
    pub element: String,
    /// Spectroscopic stage: 1 is the neutral atom.
    pub stage: u8,
    pub band: String,
    pub lambda_a: f64,
    pub f_osc: f64,
    pub gamma_s: f64,
    /// Citation of the table the atomic data were copied from.
    pub atomic_source: String,
    /// Ionisation model id (`c23-fg20`) the densities come from.
    pub ion_model: String,
    /// `engine_ion` or `stage_table` ([`LineDensitySource::id`]).
    pub density_source: String,
    /// `tracked`, `solar_scaled` or `hydrogen`.
    pub abundance_source: String,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub notes: Vec<String>,
    /// Turbulent broadening the spectrum was made with [km/s]; `None` in a record that predates it.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub b_turb_kms: Option<f64>,
    pub velocity_kms: Vec<f64>,
    pub tau: Vec<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flux_true: Vec<f64>,
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub flux_lsf: Vec<f64>,
    pub flux_observed: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub log10_n_cm2: f64,
    pub ew_angstrom: f64,
    pub v_centroid_kms: f64,
    pub dv90_kms: f64,
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub lsf_warning: Option<String>,
}

fn fnv1a64(text: &str) -> u64 {
    text.bytes().fold(0xcbf2_9ce4_8422_2325, |h, b| {
        (h ^ b as u64).wrapping_mul(0x0000_0100_0000_01b3)
    })
}

/// Synthesize one line from its per-sample densities ([`line_number_densities`]) with the same
/// kernel, sub-sampling, LSF and noise as [`synthesize_ion_spectrum`]. The noise seed is
/// `cfg.noise_seed` plus a hash of the line id, so each line has its own fixed noise.
pub fn synthesize_line_spectrum(
    line: &LineSpec,
    source: LineDensitySource,
    model: IonizationModel,
    densities: &LineDensities,
    samples: &[RayCellSample],
    cfg: &SynthesisConfig,
) -> LineSpectrum {
    let cfg = &cfg.sanitized();
    let (lines, total_col) = line_params(
        line.into(),
        samples,
        |i, _| densities.n_cm3.get(i).copied().unwrap_or(0.0),
        cfg,
    );
    let s = synthesize_from_lines(
        line.lambda_a,
        lines,
        total_col,
        cfg.noise_seed.wrapping_add(fnv1a64(line.id)),
        cfg,
        true,
        None,
    );
    LineSpectrum {
        line_id: line.id.to_string(),
        line_list: LINE_LIST_ID.to_string(),
        ion: line.ion().to_string(),
        element: line.element.to_string(),
        stage: line.stage,
        band: s.band.to_string(),
        lambda_a: line.lambda_a,
        f_osc: line.f_osc,
        gamma_s: line.gamma_s,
        atomic_source: line.source.citation().to_string(),
        ion_model: model.id().to_string(),
        density_source: source.id().to_string(),
        abundance_source: densities.abundance_source.to_string(),
        notes: densities.notes.iter().map(|n| n.to_string()).collect(),
        b_turb_kms: Some(cfg.b_turb_kms),
        velocity_kms: s.velocity_kms,
        tau: s.tau,
        flux_true: s.flux_true,
        flux_lsf: s.flux_lsf,
        flux_observed: s.flux_observed,
        flux_err: s.flux_err,
        log10_n_cm2: s.log10_n_cm2,
        ew_angstrom: s.ew_angstrom,
        v_centroid_kms: s.v_centroid_kms,
        dv90_kms: s.dv90_kms,
        lsf_warning: s.lsf_warning,
    }
}

/// Synthesize every resolved line ([`resolve_lines`]) of a ray in parallel, in request order.
/// `samples` must carry the 16-ion densities of `model`; `redshift` is the one the ray used.
pub fn synthesize_lines(
    lines: &[(&'static LineSpec, LineDensitySource)],
    model: IonizationModel,
    samples: &[RayCellSample],
    snapshot: Option<&GasSnapshot>,
    redshift: f64,
    cfg: &SynthesisConfig,
) -> Vec<LineSpectrum> {
    lines
        .par_iter()
        .map(|&(line, source)| {
            let densities = line_number_densities(line, source, samples, snapshot, redshift);
            synthesize_line_spectrum(line, source, model, &densities, samples, cfg)
        })
        .collect()
}

/// Convolve a normalized flux array with a Gaussian Line Spread Function (LSF)
/// of resolving power $R = \lambda / \text{FWHM}$ (`R = 300 -- 150,000`).
pub fn convolve_lsf(flux: &[f64], dv_kms: f64, resolving_power: f64) -> Vec<f64> {
    let n = flux.len();
    if n < 3
        || !(dv_kms > 0.0 && dv_kms.is_finite())
        || !(resolving_power > 0.0 && resolving_power.is_finite())
    {
        return flux.to_vec();
    }
    let fwhm_kms = C_KMS / resolving_power;
    let sigma_pix = (fwhm_kms / 2.354_820_045) / dv_kms;
    if sigma_pix < 0.15 {
        return flux.to_vec();
    }
    if sigma_pix > MAX_LSF_PIXELS_PER_SIGMA {
        // When a low-R band (e.g. X-ray) shares a fine UV velocity grid, box-average onto a
        // grid with <= MAX_LSF_PIXELS_PER_SIGMA px/sigma, convolve there in O(n), and linearly
        // interpolate back (smooth over >= 16 coarse pixels per sigma).
        let stride = (sigma_pix / MAX_LSF_PIXELS_PER_SIGMA).ceil() as usize;
        let m = ((n - 1) as f64 / stride as f64).ceil() as usize + 1;
        if m >= 3 && m < n {
            let step = (n - 1) as f64 / (m - 1) as f64;
            let inv_step = 1.0 / step;
            let (kernel, radius) = build_gaussian_lsf_kernel(m, sigma_pix * inv_step);
            let mut out = vec![0.0_f64; n];
            COARSE_LSF_SCRATCH.with(|cell| {
                let mut scratch = cell.borrow_mut();
                let (coarse, coarse_lsf) = &mut *scratch;
                coarse.resize(m, 0.0);
                coarse_lsf.resize(m, 0.0);
                for (j, slot) in coarse.iter_mut().enumerate().take(m) {
                    let lo = ((j as f64 - 0.5) * step).ceil().max(0.0) as usize;
                    let hi = ((j as f64 + 0.5) * step).floor().min((n - 1) as f64) as usize;
                    *slot = if lo <= hi {
                        flux[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64
                    } else {
                        flux[((j as f64) * step).round().clamp(0.0, (n - 1) as f64) as usize]
                    };
                }
                convolve_lsf_with_kernel_into(&coarse[..m], &kernel, radius, &mut coarse_lsf[..m]);
                for (i, slot) in out.iter_mut().enumerate().take(n) {
                    let t = (i as f64) * inv_step;
                    let j0 = (t.floor() as usize).min(m - 2);
                    let frac = (t - j0 as f64).clamp(0.0, 1.0);
                    *slot = coarse_lsf[j0] * (1.0 - frac) + coarse_lsf[j0 + 1] * frac;
                }
            });
            return out;
        }
    }
    convolve_lsf_direct(flux, sigma_pix)
}

fn build_gaussian_lsf_kernel(n: usize, sigma_pix: f64) -> (Vec<f64>, usize) {
    let radius = ((4.0 * sigma_pix).ceil() as usize).clamp(1, n / 2);
    let len = 2 * radius + 1;
    let mut kernel = vec![0.0_f64; len];
    let neg_half_inv_s2 = -0.5 / (sigma_pix * sigma_pix);
    kernel[radius] = 1.0;
    let mut ksum = 1.0;
    for k in 1..=radius {
        let kf = k as f64;
        let w = (neg_half_inv_s2 * kf * kf).exp();
        kernel[radius - k] = w;
        kernel[radius + k] = w;
        ksum += 2.0 * w;
    }
    let inv_ksum = 1.0 / ksum;
    for w in &mut kernel {
        *w *= inv_ksum;
    }
    (kernel, radius)
}

fn convolve_lsf_with_kernel_into(flux: &[f64], kernel: &[f64], radius: usize, out: &mut [f64]) {
    let n = flux.len();
    debug_assert_eq!(out.len(), n);
    debug_assert_eq!(kernel.len(), 2 * radius + 1);
    let left_end = radius.min(n);
    let right_start = n.saturating_sub(radius).max(left_end);
    let max_idx = (n - 1) as isize;
    let r_isize = radius as isize;

    // Left boundary (clamped)
    for (i, slot) in out.iter_mut().enumerate().take(left_end) {
        let mut acc = 0.0;
        for (j, &w) in kernel.iter().enumerate() {
            let idx = (i as isize + j as isize - r_isize).clamp(0, max_idx) as usize;
            acc += flux[idx] * w;
        }
        *slot = acc;
    }

    if right_start > left_end {
        dot_each_into(&flux[left_end - radius..], kernel, &mut out[left_end..right_start]);
    }

    // Right boundary (clamped)
    for (i, slot) in out.iter_mut().enumerate().skip(right_start) {
        let mut acc = 0.0;
        for (j, &w) in kernel.iter().enumerate() {
            let idx = (i as isize + j as isize - r_isize).clamp(0, max_idx) as usize;
            acc += flux[idx] * w;
        }
        *slot = acc;
    }
}

fn convolve_lsf_direct(flux: &[f64], sigma_pix: f64) -> Vec<f64> {
    let n = flux.len();
    let (kernel, radius) = build_gaussian_lsf_kernel(n, sigma_pix);
    let mut out = vec![0.0_f64; n];
    convolve_lsf_with_kernel_into(flux, &kernel, radius, &mut out);
    out
}

thread_local! {
    static COARSE_LSF_SCRATCH: std::cell::RefCell<(Vec<f64>, Vec<f64>)> =
        const { std::cell::RefCell::new((Vec::new(), Vec::new())) };
    static COS_PADDED_LSF_SCRATCH: std::cell::RefCell<Vec<f64>> =
        const { std::cell::RefCell::new(Vec::new()) };
}

/// Precomputed LSF convolution plan for repeated forward-model evaluations inside Voigt fitters.
///
/// Precomputes either a tabulated HST/COS kernel (`CosLsf::kernel`), a direct Gaussian kernel,
/// or a coarse-grid Gaussian kernel once per fit so every trial evaluation and Jacobian
/// finite-difference step performs zero kernel rebuilds and zero per-call heap allocations.
#[derive(Debug, Clone)]
pub(crate) enum LsfPlan {
    None,
    /// Precomputed discrete kernel (tabulated HST/COS LSF or direct Gaussian LSF).
    Direct { kernel: Vec<f64>, radius: usize },
    /// Cached radix-2 FFT convolution for wide tabulated HST/COS LSF kernels on fine grids,
    /// preserving the exact full kernel (up to `n` pixels) in O(n log n) time without truncation.
    CosFft {
        lsf: crate::cos_lsf::CosLsf,
        dv: f64,
        lambda_a: f64,
    },
    /// Precomputed coarse-grid Gaussian LSF when `sigma_pix > MAX_LSF_PIXELS_PER_SIGMA`.
    Coarse {
        n_expected: usize,
        m: usize,
        step: f64,
        inv_step: f64,
        /// Precomputed `(lo, hi)` inclusive fine-grid slice bounds per coarse bin `0..m`.
        bins: Vec<(usize, usize)>,
        kernel: Vec<f64>,
        radius: usize,
    },
}

#[inline]
fn build_coarse_lsf_bins(n: usize, m: usize, step: f64) -> Vec<(usize, usize)> {
    let n_last_f = (n - 1) as f64;
    let mut bins = Vec::with_capacity(m);
    for j in 0..m {
        let lo = ((j as f64 - 0.5) * step).ceil().max(0.0) as usize;
        let hi = ((j as f64 + 0.5) * step).floor().min(n_last_f) as usize;
        if lo <= hi {
            bins.push((lo, hi));
        } else {
            let idx = ((j as f64) * step).round().clamp(0.0, n_last_f) as usize;
            bins.push((idx, idx));
        }
    }
    bins
}

/// Extend a uniform velocity grid `vel` by `pad` pixels of spacing `dv` on each side so
/// optical depth `tau(v)` can be evaluated beyond the window edges before LSF convolution.
pub(crate) fn build_padded_vel_grid(vel: &[f64], dv: f64, pad: usize) -> Vec<f64> {
    let n = vel.len();
    if pad == 0 || n == 0 {
        return vel.to_vec();
    }
    let mut out = Vec::with_capacity(n + 2 * pad);
    let (first, last) = (vel[0], vel[n - 1]);
    let step = if n >= 2 && last < first {
        -dv.abs()
    } else {
        dv.abs()
    };
    for k in (1..=pad).rev() {
        out.push(first - (k as f64) * step);
    }
    out.extend_from_slice(vel);
    for k in 1..=pad {
        out.push(last + (k as f64) * step);
    }
    out
}

/// `k` centred sub-pixel velocities for every pixel of `vel` (`k` odd; 1 returns `vel` itself).
pub(crate) fn subpixel_grid(vel: &[f64], k: usize) -> Vec<f64> {
    if k <= 1 || vel.len() < 2 {
        return vel.to_vec();
    }
    let n = vel.len();
    let half = (k / 2) as f64;
    let mut out = Vec::with_capacity(n * k);
    for i in 0..n {
        let (lo, hi) = (i.saturating_sub(1), (i + 1).min(n - 1));
        let step = (vel[hi] - vel[lo]) / ((hi - lo) * k) as f64;
        out.extend((0..k).map(|j| vel[i] + (j as f64 - half) * step));
    }
    out
}

/// Replace each run of `k` sub-pixel values by its mean, in place; returns the pixel values.
pub(crate) fn bin_subpixels(values: &mut [f64], k: usize) -> &[f64] {
    let n = values.len() / k.max(1);
    if k > 1 {
        for i in 0..n {
            values[i] = values[i * k..(i + 1) * k].iter().sum::<f64>() / k as f64;
        }
    }
    &values[..n]
}

impl LsfPlan {
    /// Build a reusable LSF plan matching [`synthesize_ion_spectrum`]'s exact precedence:
    /// when `cos_lsf` is `Some(lsf)` and [`crate::cos_lsf::CosLsf::table_covers`] the
    /// observed-frame wavelength `lambda_obs_a = (1 + z) * lambda_rest_a`, the tabulated COS
    /// kernel replaces the Gaussian `resolving_power` kernel; otherwise falls back to the
    /// Gaussian `resolving_power` kernel (if `> 10.0`).
    pub(crate) fn build(
        n: usize,
        dv: f64,
        lambda_obs_a: f64,
        resolving_power: Option<f64>,
        cos_lsf: Option<crate::cos_lsf::CosLsf>,
    ) -> Self {
        if n < 3 || !(dv > 0.0 && dv.is_finite()) {
            return Self::None;
        }
        if let Some(lsf) = cos_lsf {
            if lambda_obs_a.is_finite() && lsf.table_covers(lambda_obs_a) {
                if lsf.uses_fft(n, dv, lambda_obs_a) {
                    return Self::CosFft { lsf, dv, lambda_a: lambda_obs_a };
                }
                let mut kernel =
                    lsf.kernel(lambda_obs_a, dv, crate::cos_lsf::MAX_CONVOLVE_RADIUS);
                let radius = kernel.len() / 2;
                // Reverse asymmetric COS LSF kernel so `convolve_lsf_with_kernel_into`
                // computes true convolution `sum_k flux[i - k] * L(k * dv)` matching `CosLsf`.
                kernel.reverse();
                return Self::Direct { kernel, radius };
            }
        }
        if let Some(r) = resolving_power {
            if r.is_finite() && r > 10.0 {
                let sigma_pix = (C_KMS / r / 2.354_820_045) / dv;
                if sigma_pix < 0.15 {
                    return Self::None;
                } else if sigma_pix > MAX_LSF_PIXELS_PER_SIGMA {
                    let stride = (sigma_pix / MAX_LSF_PIXELS_PER_SIGMA).ceil() as usize;
                    let m = ((n - 1) as f64 / stride as f64).ceil() as usize + 1;
                    if m >= 3 && m < n {
                        let step = (n - 1) as f64 / (m - 1) as f64;
                        let inv_step = 1.0 / step;
                        let bins = build_coarse_lsf_bins(n, m, step);
                        let (kernel, radius) = build_gaussian_lsf_kernel(m, sigma_pix * inv_step);
                        return Self::Coarse {
                            n_expected: n,
                            m,
                            step,
                            inv_step,
                            bins,
                            kernel,
                            radius,
                        };
                    }
                    let (kernel, radius) = build_gaussian_lsf_kernel(n, sigma_pix);
                    return Self::Direct { kernel, radius };
                } else {
                    let (kernel, radius) = build_gaussian_lsf_kernel(n, sigma_pix);
                    return Self::Direct { kernel, radius };
                }
            }
        }
        Self::None
    }

    /// Extra velocity pixels needed on each side of a data grid so `tau(v)` can be evaluated
    /// beyond the window edges before LSF convolution (0 when no LSF or coarse-grid Gaussian).
    #[inline]
    pub(crate) fn pad_radius(&self) -> usize {
        match self {
            Self::None | Self::Coarse { .. } => 0,
            Self::Direct { radius, .. } => *radius,
            Self::CosFft { lsf, dv, lambda_a } => {
                lsf.kernel_radius(*lambda_a, *dv, crate::cos_lsf::MAX_CONVOLVE_RADIUS)
            }
        }
    }

    /// Valid-mode convolution of `padded_flux` (length `out.len() + 2 * self.pad_radius()`)
    /// into `out`, avoiding edge-clamping bias when absorption falls near the window boundary.
    #[inline]
    pub(crate) fn convolve_padded_into(&self, padded_flux: &[f64], out: &mut [f64]) {
        let n = out.len();
        let pad = self.pad_radius();
        if pad == 0 || padded_flux.len() != n + 2 * pad {
            self.convolve_into(&padded_flux[..n], out);
            return;
        }
        match self {
            Self::Direct { kernel, .. } => {
                dot_each_into(padded_flux, kernel, out);
            }
            Self::CosFft { lsf, dv, lambda_a } => {
                COS_PADDED_LSF_SCRATCH.with(|cell| {
                    let mut tmp = cell.borrow_mut();
                    tmp.resize(padded_flux.len(), 0.0);
                    lsf.convolve_into(padded_flux, *dv, *lambda_a, &mut tmp[..padded_flux.len()]);
                    out.copy_from_slice(&tmp[pad..pad + n]);
                });
            }
            _ => self.convolve_into(&padded_flux[..n], out),
        }
    }

    /// Convolve `flux` into `out` using the precomputed plan (zero per-call heap allocations
    /// across `None`, `Direct`, cached `CosFft`, and `Coarse`).
    #[inline]
    pub(crate) fn convolve_into(&self, flux: &[f64], out: &mut [f64]) {
        match self {
            Self::None => out.copy_from_slice(flux),
            Self::Direct { kernel, radius } => {
                convolve_lsf_with_kernel_into(flux, kernel, *radius, out);
            }
            Self::CosFft { lsf, dv, lambda_a } => {
                lsf.convolve_into(flux, *dv, *lambda_a, out);
            }
            Self::Coarse {
                n_expected,
                m,
                step,
                inv_step,
                bins,
                kernel,
                radius,
            } => {
                let n = flux.len();
                let m = *m;
                let step = *step;
                let inv_step = if n == *n_expected {
                    *inv_step
                } else {
                    (m - 1) as f64 / (n.saturating_sub(1).max(1)) as f64
                };
                COARSE_LSF_SCRATCH.with(|cell| {
                    let mut scratch = cell.borrow_mut();
                    let (coarse, coarse_lsf) = &mut *scratch;
                    coarse.resize(m, 0.0);
                    coarse_lsf.resize(m, 0.0);
                    if n == *n_expected {
                        for (slot, &(lo, hi)) in coarse[..m].iter_mut().zip(bins.iter()) {
                            *slot = if lo == hi {
                                flux[lo]
                            } else {
                                flux[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64
                            };
                        }
                    } else {
                        let step_rt = (n - 1) as f64 / (m - 1) as f64;
                        let n_last_f = (n - 1) as f64;
                        for (j, slot) in coarse.iter_mut().enumerate().take(m) {
                            let lo = ((j as f64 - 0.5) * step_rt).ceil().max(0.0) as usize;
                            let hi = ((j as f64 + 0.5) * step_rt).floor().min(n_last_f) as usize;
                            *slot = if lo <= hi {
                                flux[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64
                            } else {
                                flux[((j as f64) * step_rt).round().clamp(0.0, n_last_f) as usize]
                            };
                        }
                    }
                    let _ = step;
                    convolve_lsf_with_kernel_into(&coarse[..m], kernel, *radius, &mut coarse_lsf[..m]);
                    let m_minus_2 = m - 2;
                    for (i, slot) in out.iter_mut().enumerate().take(n) {
                        let t = (i as f64) * inv_step;
                        let j0 = (t.floor() as usize).min(m_minus_2);
                        let frac = (t - j0 as f64).clamp(0.0, 1.0);
                        *slot = coarse_lsf[j0] * (1.0 - frac) + coarse_lsf[j0 + 1] * frac;
                    }
                });
            }
        }
    }
}

/// S/N per resolution element honoured by the synthesis; requests outside are clamped.
pub const SNR_RESEL_RANGE: (f64, f64) = (1.0, 1e4);
/// Resolving powers honoured by the synthesis: `R <= 10` disables the LSF, other values are
/// clamped to this range.
pub const RESOLVING_POWER_RANGE: (f64, f64) = (300.0, 150_000.0);

/// Per-pixel S/N for a pixel of width `dv_kms` given S/N per resolution element (FWHM = c/R).
/// Noise adds in quadrature over the FWHM / dv pixels of one element, so
/// S/N_pix = S/N_res * sqrt(dv / FWHM). Pixels wider than the FWHM, or no LSF, keep S/N_res.
pub fn snr_per_pixel(snr_res: f64, dv_kms: f64, resolving_power: Option<f64>) -> f64 {
    match resolving_power {
        Some(r) if r > 10.0 && dv_kms > 0.0 => snr_res * (dv_kms * r / C_KMS).min(1.0).sqrt(),
        _ => snr_res,
    }
}

/// Apply deterministic seeded photon + readout noise for a target continuum S/N per pixel.
/// Per-pixel S/N legitimately falls below 1 when a low S/N per resolution element is spread
/// over many pixels (low R), so only a tiny positive floor guards the division; callers clamp
/// the per-resolution-element value instead.
pub fn apply_photon_noise(flux: &[f64], snr: f64, seed: u64) -> (Vec<f64>, Vec<f64>) {
    let mut rng = SplitMix64::new(seed);
    let snr_safe = if snr.is_finite() {
        snr.clamp(1e-3, 1e4)
    } else if snr.is_infinite() && snr.is_sign_positive() {
        1e4
    } else {
        1e-3
    };
    let inv_snr = 1.0 / snr_safe;
    const SIGMA_BG_SQ: f64 = 0.15 * 0.15;
    // Normalise so the continuum (F = 1) gets exactly sigma = 1/snr: S/N is defined on the
    // continuum, and the background floor only shapes how sigma falls inside absorption.
    let inv_norm = 1.0 / (1.0 + SIGMA_BG_SQ);
    let mut noisy = Vec::with_capacity(flux.len());
    let mut errs = Vec::with_capacity(flux.len());
    for &f in flux {
        let f_safe = if f.is_finite() { f } else { 0.0 };
        let sigma = ((f_safe.max(0.0) + SIGMA_BG_SQ) * inv_norm).sqrt() * inv_snr;
        let val = f_safe + rng.next_gaussian() * sigma;
        noisy.push(val);
        errs.push(sigma);
    }
    (noisy, errs)
}

fn compute_kinematics(v: &[f64], tau: &[f64]) -> (f64, f64) {
    let n = v.len().min(tau.len());
    if n == 0 {
        return (0.0, 0.0);
    }
    if n == 1 {
        return if tau[0] > 1e-12 { (v[0], 0.0) } else { (0.0, 0.0) };
    }
    // Trapezoidal weights and integral (matching `kinematics.rs::compute_spectrum_kinematics`)
    let mut total = 0.0_f64;
    let mut v_weighted = 0.0_f64;
    for i in 0..n {
        let w = if i == 0 {
            0.5 * (v[1] - v[0]).abs()
        } else if i == n - 1 {
            0.5 * (v[n - 1] - v[n - 2]).abs()
        } else {
            0.5 * (v[i + 1] - v[i - 1]).abs()
        };
        let tdv = tau[i] * w;
        total += tdv;
        v_weighted += v[i] * tdv;
    }
    if !total.is_finite() || total <= 1e-12 {
        return (0.0, 0.0);
    }
    let v_cen = v_weighted / total;

    // Cumulative trapezoidal CDF with linear sub-pixel interpolation for v05 and v95
    let mut cum = 0.0_f64;
    let mut v05 = v[0];
    let mut v95 = v[n - 1];
    let mut found_05 = false;
    for i in 0..(n - 1) {
        let seg_dv = (v[i + 1] - v[i]).abs();
        let seg_frac = (0.5 * (tau[i] + tau[i + 1]) * seg_dv) / total;
        let next_cum = cum + seg_frac;
        if !found_05 && next_cum >= 0.05 {
            let alpha = if seg_frac > 0.0 {
                ((0.05 - cum) / seg_frac).clamp(0.0, 1.0)
            } else {
                0.0
            };
            v05 = v[i] + alpha * (v[i + 1] - v[i]);
            found_05 = true;
        }
        if next_cum >= 0.95 {
            let alpha = if seg_frac > 0.0 {
                ((0.95 - cum) / seg_frac).clamp(0.0, 1.0)
            } else {
                0.0
            };
            v95 = v[i] + alpha * (v[i + 1] - v[i]);
            break;
        }
        cum = next_cum;
    }
    (v_cen, (v95 - v05).abs())
}

/// Evaluate a single Voigt component's optical depth into `out_tau` at the [`frequency_offset`]s `offset_kms`.
#[inline]
fn eval_component_tau_into(
    a_prefactor: f64,
    coeff_tau: f64,
    offset_kms: &[f64],
    comp: &VoigtComponent,
    u_buf: &mut [f64],
    h_buf: &mut [f64],
    out_tau: &mut [f64],
) {
    if !comp.log10_n_cm2.is_finite() || !comp.b_kms.is_finite() || !comp.v_center_kms.is_finite() {
        out_tau.fill(0.0);
        return;
    }
    let n_col = 10.0_f64.powf(comp.log10_n_cm2.clamp(8.0, crate::voigt_fit::LOG_N_MAX));
    let b_kms = comp.b_kms.clamp(crate::voigt_fit::B_KMS_MIN, 300.0);
    let (x0, inv_b) = line_in_frequency(comp.v_center_kms, b_kms);
    let inv_b_cms = 1e-5 / b_kms;
    let a_damp = a_prefactor * inv_b_cms;
    let tau_0 = coeff_tau * n_col * inv_b_cms;
    for (u, &x) in u_buf.iter_mut().zip(offset_kms) {
        *u = (x - x0) * inv_b;
    }
    voigt_profile_slice(u_buf, a_damp, h_buf);
    for (t, &h) in out_tau.iter_mut().zip(h_buf.iter()) {
        *t = tau_0 * h;
    }
}

/// Evaluate a multi-component Voigt model flux (optionally convolved with LSF).
#[cfg_attr(not(test), allow(dead_code))]
fn eval_voigt_model(
    ion: IonId,
    v_grid: &[f64],
    components: &[VoigtComponent],
    resolving_power: Option<f64>,
) -> Vec<f64> {
    let spec = ion.spec();
    let lambda_cm = spec.lambda_a * 1e-8;
    let a_prefactor = (spec.gamma_s * lambda_cm) / (4.0 * PI);
    let coeff_tau = SQRT_PI_E2_OVER_MEC * spec.f_osc * lambda_cm;
    let (plan, v_model) = if let Some(r) = resolving_power {
        if r > 10.0 && v_grid.len() >= 3 {
            let dv = (v_grid[1] - v_grid[0]).abs();
            let plan = LsfPlan::build(v_grid.len(), dv, spec.lambda_a, Some(r), None);
            let v_model = build_padded_vel_grid(v_grid, dv, plan.pad_radius());
            (plan, v_model)
        } else {
            (LsfPlan::None, v_grid.to_vec())
        }
    } else {
        (LsfPlan::None, v_grid.to_vec())
    };
    let offset_kms: Vec<f64> = v_model.iter().map(|&v| frequency_offset(v)).collect();
    let n_m = v_model.len();
    let mut tau = vec![0.0_f64; n_m];
    let mut u_buf = vec![0.0_f64; n_m];
    let mut h_buf = vec![0.0_f64; n_m];
    let mut comp_tau = vec![0.0_f64; n_m];

    for comp in components {
        eval_component_tau_into(
            a_prefactor,
            coeff_tau,
            &offset_kms,
            comp,
            &mut u_buf,
            &mut h_buf,
            &mut comp_tau,
        );
        for (t, &ct) in tau.iter_mut().zip(comp_tau.iter()) {
            *t += ct;
        }
    }
    let flux: Vec<f64> = tau.into_iter().map(|t| (-t.min(500.0)).exp()).collect();
    if v_grid.len() >= 3 && !matches!(plan, LsfPlan::None) {
        let mut out = vec![0.0_f64; v_grid.len()];
        plan.convolve_padded_into(&flux, &mut out);
        return out;
    }
    flux
}

/// Fast automatic multi-component Voigt fitter (Gaussian LSF wrapper):
/// 1. Detects distinct absorption peaks in apparent optical depth $\tau_a(v) = -\ln F(v)$.
/// 2. Refines $(\log_{10} N_k, b_k, v_k)$ via coordinate-wise damped Gauss-Newton / Nelder-style steps.
///
/// For spectra convolved with a tabulated HST/COS LSF, use [`fit_voigt_components_with_lsf`].
pub fn fit_voigt_components(
    ion: IonId,
    v_grid: &[f64],
    flux_obs: &[f64],
    flux_err: &[f64],
    resolving_power: Option<f64>,
    max_components: usize,
) -> VoigtFitResult {
    fit_voigt_components_with_lsf(
        ion,
        v_grid,
        flux_obs,
        flux_err,
        resolving_power,
        None,
        max_components,
    )
}

/// Fast automatic multi-component Voigt fitter with optional tabulated HST/COS LSF support
/// at `z = 0`. For non-zero absorber redshift, use [`fit_voigt_components_with_lsf_at_z`].
pub fn fit_voigt_components_with_lsf(
    ion: IonId,
    v_grid: &[f64],
    flux_obs: &[f64],
    flux_err: &[f64],
    resolving_power: Option<f64>,
    lsf: Option<crate::cos_lsf::CosLsf>,
    max_components: usize,
) -> VoigtFitResult {
    fit_voigt_components_with_lsf_at_z(
        ion,
        v_grid,
        flux_obs,
        flux_err,
        resolving_power,
        lsf,
        0.0,
        max_components,
    )
}

/// Fast automatic multi-component Voigt fitter with optional tabulated HST/COS LSF support
/// gated on the observed-frame wavelength `(1 + redshift) * lambda_rest`.
///
/// When `lsf` is `Some(cos_lsf)` and [`crate::cos_lsf::CosLsf::table_covers`] the observed-frame
/// wavelength, the tabulated COS LSF kernel is precomputed once before coordinate refinement and
/// replaces the Gaussian `resolving_power` kernel (matching [`synthesize_ion_spectrum`]).
#[allow(clippy::too_many_arguments)]
pub fn fit_voigt_components_with_lsf_at_z(
    ion: IonId,
    v_grid: &[f64],
    flux_obs: &[f64],
    flux_err: &[f64],
    resolving_power: Option<f64>,
    lsf: Option<crate::cos_lsf::CosLsf>,
    redshift: f64,
    max_components: usize,
) -> VoigtFitResult {
    let n = v_grid.len().min(flux_obs.len()).min(flux_err.len());
    if n < 5 {
        return VoigtFitResult {
            components: Vec::new(),
            model_flux: flux_obs[..n].to_vec(),
            reduced_chi2: 0.0,
            ..Default::default()
        };
    }

    // Ensure ascending velocity order before convolution so asymmetric COS LSF wings are never
    // mirror-flipped when a caller passes a descending grid (even if endpoints are NaN).
    let first_finite_v = v_grid[..n].iter().copied().find(|v| v.is_finite());
    let last_finite_v = v_grid[..n].iter().rev().copied().find(|v| v.is_finite());
    let descending = match (first_finite_v, last_finite_v) {
        (Some(a), Some(b)) => a > b,
        _ => false,
    };
    let (v_owned, f_owned, e_owned): (Vec<f64>, Vec<f64>, Vec<f64>);
    let (v_slice, flux_in, err_in): (&[f64], &[f64], &[f64]) = if descending {
        v_owned = v_grid[..n].iter().rev().copied().collect();
        f_owned = flux_obs[..n].iter().rev().copied().collect();
        e_owned = flux_err[..n].iter().rev().copied().collect();
        (&v_owned, &f_owned, &e_owned)
    } else {
        (&v_grid[..n], &flux_obs[..n], &flux_err[..n])
    };
    let mut v_lo = f64::INFINITY;
    let mut v_hi = f64::NEG_INFINITY;
    let mut n_finite = 0usize;
    for &v in v_slice {
        if v.is_finite() {
            v_lo = v_lo.min(v);
            v_hi = v_hi.max(v);
            n_finite += 1;
        }
    }
    if n_finite == 0 || !v_lo.is_finite() || !v_hi.is_finite() || v_lo > v_hi {
        return VoigtFitResult {
            components: Vec::new(),
            model_flux: vec![1.0; n],
            reduced_chi2: 0.0,
            ..Default::default()
        };
    }

    let clean_flux: Vec<f64> = flux_in
        .iter()
        .map(|&f| if f.is_finite() { f } else { 1.0 })
        .collect();
    let clean_err: Vec<f64> = err_in
        .iter()
        .map(|&e| if e.is_finite() && e > 0.0 { e } else { 0.05 })
        .collect();
    let masked_thresh = crate::voigt_fit::MASKED_FLUX_ERR * 0.5;
    let continuum_reduced_chi2 = || -> f64 {
        let mut c2 = 0.0_f64;
        let mut cnt = 0usize;
        for i in 0..n {
            if !v_slice[i].is_finite() || clean_err[i] >= masked_thresh {
                continue;
            }
            let r = (clean_flux[i] - 1.0) / clean_err[i].max(0.005);
            c2 += r * r;
            cnt += 1;
        }
        c2 / (cnt.max(1) as f64)
    };
    if max_components == 0 {
        return VoigtFitResult {
            components: Vec::new(),
            model_flux: vec![1.0; n],
            reduced_chi2: continuum_reduced_chi2(),
            ..Default::default()
        };
    }

    let all_v_finite = n_finite == n;
    let v_eval_owned: Option<Vec<f64>> = if all_v_finite {
        None
    } else {
        Some(
            v_slice
                .iter()
                .map(|&v| if v.is_finite() { v } else { v_lo })
                .collect(),
        )
    };
    let v_eval: &[f64] = v_eval_owned.as_deref().unwrap_or(v_slice);

    let spec = ion.spec();
    let lambda_cm = spec.lambda_a * 1e-8;
    let coeff_tau = SQRT_PI_E2_OVER_MEC * spec.f_osc * lambda_cm;

    // 1. Apparent optical depth peak detection (5-pixel boxcar over valid unmasked pixels,
    // aligned with `voigt_fit::auto_seed_components`).
    let valid_px: Vec<bool> = (0..n)
        .map(|i| v_slice[i].is_finite() && clean_err[i] < masked_thresh)
        .collect();
    let tau_raw: Vec<f64> = (0..n)
        .map(|i| {
            if valid_px[i] {
                -(clean_flux[i].clamp(0.005, 1.0)).ln()
            } else {
                0.0
            }
        })
        .collect();
    let mut tau_app = vec![0.0_f64; n];
    for (i, slot) in tau_app.iter_mut().enumerate() {
        let i0 = i.saturating_sub(2);
        let i1 = (i + 2).min(n - 1);
        let mut s = 0.0;
        let mut cnt = 0usize;
        for j in i0..=i1 {
            if valid_px[j] {
                s += tau_raw[j];
                cnt += 1;
            }
        }
        *slot = if cnt > 0 { s / (cnt as f64) } else { 0.0 };
    }

    let mut peaks: Vec<(usize, f64)> = Vec::with_capacity((n / 4).min(64));
    for i in 2..(n - 2) {
        if !valid_px[i] {
            continue;
        }
        let thresh = (3.5 * clean_err[i]).max(0.10);
        if tau_app[i] > thresh
            && tau_app[i] >= tau_app[i - 1]
            && tau_app[i] >= tau_app[i + 1]
            && tau_app[i] >= tau_app[i - 2]
            && tau_app[i] >= tau_app[i + 2]
        {
            peaks.push((i, tau_app[i]));
        }
    }
    peaks.sort_by(|a, b| b.1.partial_cmp(&a.1).unwrap_or(std::cmp::Ordering::Equal));

    // Enforce minimum velocity separation of 18 km/s between initial components
    let mut components: Vec<VoigtComponent> = Vec::with_capacity(max_components.min(16));
    for (idx, peak_tau) in peaks {
        let vc = v_slice[idx];
        if !vc.is_finite() || components.iter().any(|c| (c.v_center_kms - vc).abs() < 18.0) {
            continue;
        }
        let b_init = 18.0_f64;
        let n_init = (peak_tau * (b_init * 1e5) / coeff_tau).max(1e10);
        components.push(VoigtComponent {
            log10_n_cm2: n_init
                .log10()
                .clamp(crate::voigt_fit::LOG_N_MIN, crate::voigt_fit::LOG_N_MAX),
            b_kms: b_init,
            v_center_kms: vc,
        });
        if components.len() >= max_components {
            break;
        }
    }

    // Weak-line fallback: if no smoothed peak cleared the 0.10 floor but the deepest valid pixel
    // is a genuine >3-sigma absorption trough, seed 1 component there (matching `voigt_fit`).
    if components.is_empty() {
        if let Some((min_idx, &min_f)) = clean_flux
            .iter()
            .enumerate()
            .filter(|&(i, _)| valid_px[i])
            .min_by(|a, b| a.1.partial_cmp(b.1).unwrap_or(std::cmp::Ordering::Equal))
        {
            if (1.0 - min_f) > 3.0 * clean_err[min_idx].max(0.005) {
                let tau_pk = (-(min_f.clamp(0.005, 0.99)).ln()).max(0.05);
                let b_init = 18.0_f64;
                let n_init = (tau_pk * (b_init * 1e5) / coeff_tau).max(1e10);
                components.push(VoigtComponent {
                    log10_n_cm2: n_init
                        .log10()
                        .clamp(crate::voigt_fit::LOG_N_MIN, crate::voigt_fit::LOG_N_MAX),
                    b_kms: b_init,
                    v_center_kms: v_slice[min_idx],
                });
            }
        }
    }

    // Delegate well-formed single-ion fits to `voigt_fit::fit_voigt_lm` so both fitters share
    // identical bounds, LSF convolution, and Levenberg-Marquardt convergence (handling DLAs
    // up to logN=22.5 and narrow cold-ISM lines down to b=1 km/s).
    let z_eff = if redshift.is_finite() { redshift.max(0.0) } else { 0.0 };
    if all_v_finite
        && n <= MAX_FIT_PIXELS
        && components.len() <= crate::voigt_fit::MAX_VOIGT_COMPONENTS
        && valid_px.contains(&true)
    {
        let err_for_lm: Vec<f64> = clean_err
            .iter()
            .map(|&e| {
                if e >= masked_thresh {
                    crate::voigt_fit::MASKED_FLUX_ERR
                } else {
                    e.max(0.005)
                }
            })
            .collect();
        let line = crate::voigt_fit::TransitionSpectrumInput {
            line_id: None,
            label: Some(spec.label.to_string()),
            lambda_rest_a: Some(spec.lambda_a),
            f_osc: Some(spec.f_osc),
            gamma_s: Some(spec.gamma_s),
            vel_kms: v_slice.to_vec(),
            // a masked pixel starts no component
            flux: (0..n).map(|i| if valid_px[i] { clean_flux[i] } else { 1.0 }).collect(),
            flux_err: err_for_lm,
            resolving_power,
            lsf,
            redshift: Some(z_eff),
        };
        let observed_order = |mut flux: Vec<f64>| {
            if descending {
                flux.reverse();
            }
            flux
        };
        let components_of = |fitted: Vec<(f64, f64, f64)>| {
            let component = |(v_center_kms, log10_n_cm2, b_kms)| VoigtComponent { log10_n_cm2, b_kms, v_center_kms };
            fitted.into_iter().map(component).collect()
        };
        // The deblender's own search, for the spectra this fit is not made for.
        let search = || {
            let d = crate::blind_finder::deblend_line(&line, max_components).ok()?;
            let reasons = d.column.map_or(0, |c| c.reasons.len());
            Some(VoigtFitResult {
                components: components_of(d.components.iter().map(|c| (c.v_center_kms, c.log10_n_cm2, c.b_kms)).collect()),
                model_flux: observed_order(d.transitions.into_iter().next()?.model_flux),
                reduced_chi2: d.chi2_red,
                // the caller judges the column with the weaker lines
                warnings: d.warnings.into_iter().skip(reasons).collect(),
                ..Default::default()
            })
        };
        // Peaks say nothing where the flux is zero, in a damped trough.
        if crate::voigt_fit::damped_start(&line).is_some() {
            if let Some(found) = search() {
                return found;
            }
        }
        // The peaks can be noise: one component from the deepest point is the simpler model, and the BIC decides
        // between them. That one must beat no absorption at all, as in the deblender.
        let fit = |initial_components, max_iterations| {
            crate::voigt_fit::fit_voigt_lm(&crate::voigt_fit::VoigtLmRequest {
                transitions: vec![line.clone()],
                initial_components,
                resolving_power,
                lsf,
                redshift: Some(z_eff),
                v_fit_min_kms: None,
                v_fit_max_kms: None,
                max_iterations: Some(max_iterations),
                object_name: None,
            })
            .ok()
        };
        // chi^2 a component must be worth
        let price = 3.0 * (valid_px.iter().filter(|&&v| v).count() as f64).ln();
        let bic = |r: &crate::voigt_fit::VoigtLmResult| r.chi2 + r.components.len() as f64 * price;
        let none: f64 =
            (0..n).filter(|&i| valid_px[i]).map(|i| ((line.flux[i] - 1.0) / line.flux_err[i]).powi(2)).sum();
        let must_gain = crate::blind_finder::DEFAULT_DELTA_BIC_THRESHOLD;
        // A few iterations tell the clear cases, noise and blends; only the others need the whole fit.
        let start = crate::blind_finder::deepest_start(&line);
        let probe = fit(vec![start.clone()], 12);
        let noise = probe.as_ref().is_some_and(|p| none - p.chi2 < 0.5 * (price + must_gain));
        let peaks = (components.len() > 1 && !noise).then(|| {
            let guess = |c: &VoigtComponent| crate::voigt_fit::VoigtComponentGuess {
                v_center_kms: c.v_center_kms,
                log10_n_cm2: c.log10_n_cm2,
                b_kms: c.b_kms,
                ..crate::voigt_fit::FREE_COMPONENT
            };
            fit(components.iter().map(guess).collect(), 80)
        });
        let peaks = peaks.flatten();
        let blend = probe.as_ref().zip(peaks.as_ref()).is_some_and(|(p, k)| bic(p) > bic(k) + 50.0);
        // From the start again: continued from the probe, it stops elsewhere where N and b are degenerate. The probe is
        // the whole fit if no pass on a finer grid could have reached its limit.
        let single = match probe {
            _ if noise || blend => None,
            Some(p) if p.iterations < 12 => Some(p),
            _ => fit(vec![start], 80),
        };
        if noise || single.as_ref().is_some_and(|r| bic(r) > none - must_gain) {
            return VoigtFitResult {
                model_flux: vec![1.0; n],
                reduced_chi2: continuum_reduced_chi2(),
                ..Default::default()
            };
        }
        if let Some(lm_res) = single.into_iter().chain(peaks).min_by(|a, b| bic(a).total_cmp(&bic(b))) {
            let fitted: Vec<_> = lm_res.components.iter().map(|c| (c.v_center_kms, c.log10_n_cm2, c.b_kms)).collect();
            if crate::voigt_fit::fit_check::fit_in_doubt(&line, &fitted) {
                if let Some(found) = search() {
                    return found;
                }
            }
            if let Some(tr_out) = lm_res.transitions.into_iter().next() {
                return VoigtFitResult {
                    components: components_of(fitted),
                    model_flux: observed_order(tr_out.model_flux),
                    reduced_chi2: lm_res.chi2_red,
                    warnings: lm_res.warnings,
                    ..Default::default()
                };
            }
        }
    }

    if components.is_empty() {
        return VoigtFitResult {
            components,
            model_flux: vec![1.0; n],
            reduced_chi2: continuum_reduced_chi2(),
            ..Default::default()
        };
    }

    // Precompute LSF convolution plan (tabulated COS or Gaussian) once for the fallback loop.
    let dv_raw = (v_slice[1] - v_slice[0]).abs();
    let dv = if dv_raw.is_finite() && dv_raw > 0.0 {
        dv_raw
    } else {
        (v_hi - v_lo) / ((n - 1) as f64)
    };
    let lambda_obs_a = spec.lambda_a * (1.0 + z_eff);
    let lsf_plan = LsfPlan::build(n, dv, lambda_obs_a, resolving_power, lsf);
    let pad = if all_v_finite {
        lsf_plan.pad_radius()
    } else {
        0
    };
    let v_model = build_padded_vel_grid(v_eval, dv, pad);
    let offset_kms: Vec<f64> = v_model.iter().map(|&v| frequency_offset(v)).collect();
    let n_model = v_model.len();

    // Pre-allocate reusable scratch buffers and per-component optical depth cache so the
    // coordinate-refinement loop performs zero per-trial heap allocations and only recomputes
    // the single component being perturbed (and rescales linearly for log10_N trials).
    let mut u_buf = vec![0.0_f64; n_model];
    let mut h_buf = vec![0.0_f64; n_model];
    let mut other_tau = vec![0.0_f64; n_model];
    let mut cand_tau = vec![0.0_f64; n_model];
    let mut flux_buf = vec![0.0_f64; n_model];
    let mut model_buf = vec![0.0_f64; n];
    let inv_err: Vec<f64> = clean_err.iter().map(|&e| 1.0 / e.max(0.005)).collect();

    let a_prefactor = (spec.gamma_s * lambda_cm) / (4.0 * PI);
    let mut comp_taus: Vec<Vec<f64>> = components
        .iter()
        .map(|comp| {
            let mut ct = vec![0.0_f64; n_model];
            eval_component_tau_into(
                a_prefactor,
                coeff_tau,
                &offset_kms,
                comp,
                &mut u_buf,
                &mut h_buf,
                &mut ct,
            );
            if !all_v_finite {
                for p in 0..n {
                    if !v_slice[p].is_finite() {
                        ct[p] = 0.0;
                    }
                }
            }
            ct
        })
        .collect();

    let eval_flux_and_chi2 = |flux_buf: &[f64], model_buf: &mut [f64]| -> f64 {
        lsf_plan.convolve_padded_into(flux_buf, model_buf);
        let mut c2 = 0.0;
        if all_v_finite {
            for i in 0..n {
                let r = (clean_flux[i] - model_buf[i]) * inv_err[i];
                c2 += r * r;
            }
        } else {
            for i in 0..n {
                if !v_slice[i].is_finite() {
                    continue;
                }
                let r = (clean_flux[i] - model_buf[i]) * inv_err[i];
                c2 += r * r;
            }
        }
        c2
    };

    // Initial total optical depth, model flux, and chi^2
    for p in 0..n_model {
        let mut t = 0.0;
        for ct in &comp_taus {
            t += ct[p];
        }
        flux_buf[p] = (-t.min(500.0)).exp();
    }
    let mut best_model = vec![0.0_f64; n];
    let mut best_chi2 = eval_flux_and_chi2(&flux_buf, &mut best_model);

    // 2. Fast multi-scale coordinate pattern refinement (5 sweeps, shrinking steps)
    let step_scales = [1.0, 0.5, 0.25, 0.12, 0.05];
    let n_comp = components.len();

    for &scale in &step_scales {
        let dn = 0.35 * scale;
        let db = 10.0 * scale;
        let dv_step = 12.0 * scale;

        for k in 0..n_comp {
            // Sum all other components' optical depths once for component k
            if n_comp == 2 {
                other_tau.copy_from_slice(&comp_taus[1 - k]);
            } else if n_comp > 2 {
                other_tau.fill(0.0);
                for (m, ct) in comp_taus.iter().enumerate() {
                    if m != k {
                        for (o, &c) in other_tau.iter_mut().zip(ct.iter()) {
                            *o += c;
                        }
                    }
                }
            }

            // Refine log10_N: tau scales linearly with N, so no Voigt re-evaluation is needed
            for dir in [-1.0, 1.0] {
                let orig = components[k].log10_n_cm2;
                let cand = (orig + dir * dn)
                    .clamp(crate::voigt_fit::LOG_N_MIN, crate::voigt_fit::LOG_N_MAX);
                if (cand - orig).abs() == 0.0 {
                    continue;
                }
                let n_scale = 10.0_f64.powf(cand - orig);
                let ct_k = &comp_taus[k];
                if n_comp == 1 {
                    for p in 0..n_model {
                        flux_buf[p] = (-(ct_k[p] * n_scale).min(500.0)).exp();
                    }
                } else {
                    for p in 0..n_model {
                        flux_buf[p] = (-(other_tau[p] + ct_k[p] * n_scale).min(500.0)).exp();
                    }
                }
                let c2 = eval_flux_and_chi2(&flux_buf, &mut model_buf);
                if c2 < best_chi2 {
                    best_chi2 = c2;
                    components[k].log10_n_cm2 = cand;
                    for v in &mut comp_taus[k] {
                        *v *= n_scale;
                    }
                    std::mem::swap(&mut best_model, &mut model_buf);
                }
            }

            // Refine b_kms: re-evaluate only component k
            for dir in [-1.0, 1.0] {
                let orig = components[k].b_kms;
                let cand = (orig + dir * db)
                    .clamp(crate::voigt_fit::B_KMS_MIN, crate::voigt_fit::B_KMS_MAX);
                if (cand - orig).abs() == 0.0 {
                    continue;
                }
                components[k].b_kms = cand;
                eval_component_tau_into(
                    a_prefactor,
                    coeff_tau,
                    &offset_kms,
                    &components[k],
                    &mut u_buf,
                    &mut h_buf,
                    &mut cand_tau,
                );
                if all_v_finite {
                    if n_comp == 1 {
                        for p in 0..n_model {
                            flux_buf[p] = (-cand_tau[p].min(500.0)).exp();
                        }
                    } else {
                        for p in 0..n_model {
                            flux_buf[p] = (-(other_tau[p] + cand_tau[p]).min(500.0)).exp();
                        }
                    }
                } else {
                    for p in 0..n {
                        if !v_slice[p].is_finite() {
                            cand_tau[p] = 0.0;
                        }
                        let tot = if n_comp == 1 {
                            cand_tau[p]
                        } else {
                            other_tau[p] + cand_tau[p]
                        };
                        flux_buf[p] = (-tot.min(500.0)).exp();
                    }
                }
                let c2 = eval_flux_and_chi2(&flux_buf, &mut model_buf);
                if c2 < best_chi2 {
                    best_chi2 = c2;
                    std::mem::swap(&mut comp_taus[k], &mut cand_tau);
                    std::mem::swap(&mut best_model, &mut model_buf);
                } else {
                    components[k].b_kms = orig;
                }
            }

            // Refine v_center_kms: re-evaluate only component k
            for dir in [-1.0, 1.0] {
                let orig = components[k].v_center_kms;
                let cand = (orig + dir * dv_step).clamp(v_lo, v_hi);
                if (cand - orig).abs() == 0.0 {
                    continue;
                }
                components[k].v_center_kms = cand;
                eval_component_tau_into(
                    a_prefactor,
                    coeff_tau,
                    &offset_kms,
                    &components[k],
                    &mut u_buf,
                    &mut h_buf,
                    &mut cand_tau,
                );
                if all_v_finite {
                    if n_comp == 1 {
                        for p in 0..n_model {
                            flux_buf[p] = (-cand_tau[p].min(500.0)).exp();
                        }
                    } else {
                        for p in 0..n_model {
                            flux_buf[p] = (-(other_tau[p] + cand_tau[p]).min(500.0)).exp();
                        }
                    }
                } else {
                    for p in 0..n {
                        if !v_slice[p].is_finite() {
                            cand_tau[p] = 0.0;
                        }
                        let tot = if n_comp == 1 {
                            cand_tau[p]
                        } else {
                            other_tau[p] + cand_tau[p]
                        };
                        flux_buf[p] = (-tot.min(500.0)).exp();
                    }
                }
                let c2 = eval_flux_and_chi2(&flux_buf, &mut model_buf);
                if c2 < best_chi2 {
                    best_chi2 = c2;
                    std::mem::swap(&mut comp_taus[k], &mut cand_tau);
                    std::mem::swap(&mut best_model, &mut model_buf);
                } else {
                    components[k].v_center_kms = orig;
                }
            }
        }
    }

    if descending {
        best_model.reverse();
    }
    let dof = (n_finite as isize - (3 * components.len()) as isize).max(1) as f64;
    VoigtFitResult {
        components,
        model_flux: best_model,
        reduced_chi2: best_chi2 / dof,
        ..Default::default()
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    /// `ion_lines` as it was before it was split into [`line_params`], kept verbatim: the
    /// any-line path must hand the 16 ions the same bits on every platform.
    fn frozen_ion_lines(
        ion: IonId,
        samples: &[RayCellSample],
        cfg: &SynthesisConfig,
    ) -> (Vec<(f64, f64, f64, f64)>, f64) {
        let spec = ion.spec();
        let lambda_cm = spec.lambda_a * 1e-8;
        let coeff_tau = SQRT_PI_E2_OVER_MEC * spec.f_osc * lambda_cm;
        let a_prefactor = (spec.gamma_s * lambda_cm) / (4.0 * PI);
        let two_kb_over_m = (2.0 * K_B_ERG) / (spec.mass_amu * AMU_G);
        let b_turb_cms = if cfg.b_turb_kms.is_finite() {
            cfg.b_turb_kms.max(0.0)
        } else {
            0.0
        } * 1e5;
        let b_turb_sq = b_turb_cms * b_turb_cms;
        let ion_idx = ion.index();
        let mut total_col = 0.0_f64;
        let mut lines: Vec<(f64, f64, f64, f64)> = Vec::with_capacity(samples.len());
        for cell in samples {
            let n_ion = cell.ion_densities[ion_idx];
            if !(n_ion.is_finite()
                && n_ion > 0.0
                && cell.dl_kpc.is_finite()
                && cell.dl_kpc > 0.0
                && cell.v_los_kms.is_finite()
                && cell.temp_k.is_finite())
            {
                continue;
            }
            let n_col = n_ion * cell.dl_kpc * KPC_TO_CM;
            if !n_col.is_finite() {
                continue;
            }
            total_col += n_col;
            if n_col < 1e7 {
                continue;
            }
            let b_therm_sq = two_kb_over_m * cell.temp_k.max(10.0);
            let b_cms = (b_therm_sq + b_turb_sq).sqrt().max(1e4);
            if !b_cms.is_finite() {
                continue;
            }
            let inv_b_cms = 1.0 / b_cms;
            let a_damp = a_prefactor * inv_b_cms;
            let tau_0 = coeff_tau * n_col * inv_b_cms;
            if !a_damp.is_finite() || !tau_0.is_finite() || tau_0 < 1e-7 {
                continue;
            }
            lines.push((cell.v_los_kms, b_cms * 1e-5, a_damp, tau_0));
        }
        (lines, total_col)
    }

    #[test]
    fn line_params_match_the_frozen_ion_lines() {
        let samples: Vec<RayCellSample> = (0..40)
            .map(|i| {
                let x = i as f64;
                let (nh_cm3, temp_k, z_zsun) = (
                    10f64.powf(-5.0 + 0.11 * x),
                    10f64.powf(3.9 + 0.06 * x),
                    0.05 + 0.02 * x,
                );
                let mut ion_densities = crate::ionization::all_16_ion_densities_with_model(
                    nh_cm3,
                    temp_k,
                    z_zsun,
                    0.3,
                    IonizationModel::Cloudy23Fg20,
                );
                // Cells the old loop skipped must still be skipped.
                if i == 7 {
                    ion_densities[3] = f64::NAN;
                }
                RayCellSample {
                    s_kpc: x,
                    dl_kpc: if i == 11 { 0.0 } else { 0.3 + 0.05 * x },
                    v_los_kms: if i == 13 { f64::INFINITY } else { -180.0 + 9.0 * x },
                    nh_cm3,
                    temp_k,
                    z_zsun,
                    cell_index: i,
                    ion_densities,
                }
            })
            .collect();
        let mut absorbing = 0;
        for cfg in [
            SynthesisConfig::default(),
            SynthesisConfig { b_turb_kms: f64::NAN, ..SynthesisConfig::default() },
        ] {
            for ion in ALL_IONS {
                let (old, old_col) = frozen_ion_lines(ion, &samples, &cfg);
                let (new, new_col) = ion_lines(ion, &samples, &cfg);
                assert_eq!(old_col.to_bits(), new_col.to_bits(), "{ion:?} column");
                assert_eq!(old.len(), new.len(), "{ion:?} line count");
                for (a, b) in old.iter().zip(&new) {
                    for (x, y) in [(a.0, b.0), (a.1, b.1), (a.2, b.2), (a.3, b.3)] {
                        assert_eq!(x.to_bits(), y.to_bits(), "{ion:?}");
                    }
                }
                absorbing += usize::from(!new.is_empty());
            }
        }
        assert!(absorbing >= 20, "only {absorbing} ion and config pairs absorb");
    }

    #[test]
    fn engine_ion_lookup_is_exact_and_never_confuses_sulfur_with_silicon() {
        assert_eq!(engine_ion_named("SiII"), Some(IonId::SiII));
        assert_eq!(engine_ion_named("SIII"), None, "S III is not Si II");
        assert_eq!(engine_ion_named("siii"), None);
        assert_eq!(engine_ion_of_element("S"), None, "sulfur has no engine ion");
        assert_eq!(engine_ion_of_element("H"), None);
        assert_eq!(engine_ion_of_element("N"), Some(IonId::NV));
        assert_eq!(engine_ion_of_element("Ne"), Some(IonId::NeVIII));
        for (el, ion) in [("C", IonId::CII), ("O", IonId::OI), ("Si", IonId::SiII)] {
            assert_eq!(engine_ion_of_element(el), Some(ion));
        }
        // Every line that names an engine ion has that ion's element and stage, and no line
        // of the same element and stage is spelled differently.
        for ion in ALL_IONS {
            let name = ion.spec().name;
            let mine: Vec<_> = crate::line_catalog::line_catalog()
                .iter()
                .filter(|l| l.ion() == name)
                .collect();
            assert!(!mine.is_empty(), "{name} has no line in the list");
            let (el, st) = (mine[0].element, mine[0].stage);
            for l in crate::line_catalog::line_catalog() {
                assert_eq!(
                    l.ion() == name,
                    l.element == el && l.stage == st,
                    "{} against {name}",
                    l.id
                );
            }
        }
        // GASS10, photospheric: the eight elements of LOG_ABUND_GASS10 in
        // scripts/cloudy_c23_fg20_grid.py, then the ten that only the stage table holds. The
        // meteoritic values differ by 0.02 dex or more for all of these ten but Cr.
        for (el, log_a) in [
            ("C", -3.57),
            ("N", -4.17),
            ("O", -3.31),
            ("Ne", -4.07),
            ("Mg", -4.40),
            ("Si", -4.49),
            ("S", -4.88),
            ("Fe", -4.50),
            ("Na", -5.76),
            ("Al", -5.55),
            ("P", -6.59),
            ("Ar", -5.60),
            ("Ca", -5.66),
            ("Ti", -7.05),
            ("Cr", -6.36),
            ("Mn", -6.57),
            ("Ni", -5.78),
            ("Zn", -7.44),
        ] {
            let a = solar_abundance_of(el).unwrap();
            assert!((a.log10() - log_a).abs() < 0.003, "{el}: {a:e} against 10^{log_a}");
        }
        for l in crate::line_catalog::line_catalog() {
            assert!(l.element == "H" || solar_abundance_of(l.element).is_some(), "{}", l.id);
        }
        assert_eq!(solar_abundance_of("He"), None, "helium must not be scaled with Z");
        assert_eq!(solar_abundance_of("K"), None, "not on file");
    }

    /// tau_0 = sqrt(pi) e^2 f lambda N / (m_e c b) (e.g. Draine 2011, eq. 9.10).
    /// N = 1e14 cm^-2, f = 1, lambda = 1000 A, b = 10 km/s gives tau_0 = 14.974.
    #[test]
    fn test_voigt_prefactor_tau0() {
        let tau0 = SQRT_PI_E2_OVER_MEC * 1.0 * 1000.0e-8 * 1.0e14 / 10.0e5;
        assert!((tau0 / 14.974 - 1.0).abs() < 1e-4, "tau0 = {tau0}");
        // CODATA 2018 in SI: e^2_cgs = e^2 / (4 pi eps0) [J m]; x1e4 converts m^2 s^-1 to cm^2 s^-1.
        let (e, eps0, m_e, c) = (1.602_176_634e-19_f64, 8.854_187_812_8e-12_f64, 9.109_383_701_5e-31_f64, 299_792_458.0_f64);
        let exact = PI.sqrt() * e * e / (4.0 * PI * eps0) / (m_e * c) * 1.0e4;
        assert!((SQRT_PI_E2_OVER_MEC / exact - 1.0).abs() < 1e-9, "{SQRT_PI_E2_OVER_MEC} vs {exact}");
    }

    /// Direct high-accuracy numerical quadrature of the exact Voigt integral:
    /// $H(a, u) = \frac{a}{\pi} \int_{-\infty}^{\infty} \frac{e^{-t^2}}{(u - t)^2 + a^2} dt$.
    fn voigt_exact_quadrature(a: f64, u: f64) -> f64 {
        let t_max = 8.0_f64;
        let steps = 8000usize;
        let dt = (2.0 * t_max) / (steps as f64);
        let mut sum = 0.0;
        for i in 0..=steps {
            let t = -t_max + (i as f64) * dt;
            let w = if i == 0 || i == steps { 0.5 } else { 1.0 };
            let d = u - t;
            sum += w * (-t * t).exp() / (d * d + a * a);
        }
        (a / PI) * sum * dt
    }

    #[test]
    fn test_faddeeva_voigt_accuracy_better_than_1e6() {
        let a_vals = [0.0, 1e-4, 1e-2, 0.1, 0.5, 1.0, 3.0, 10.0];
        let u_vals = [0.0, 0.25, 1.0, 2.5, 5.0, 12.0, 30.0];

        for &a in &a_vals {
            for &u in &u_vals {
                let approx = faddeeva_voigt_h(a, u);
                let exact = if a == 0.0 {
                    (-u * u).exp()
                } else if a < 1e-3 && u == 0.0 {
                    // Exact erfcx(a) = exp(a^2) * erfc(a) ~ 1 - 2a/sqrt(pi) + a^2
                    1.0 - 2.0 * a / PI.sqrt() + a * a
                } else if a < 1e-3 {
                    // Skip trapezoidal quadrature singularity at tiny a; verify symmetry & wing
                    continue;
                } else {
                    voigt_exact_quadrature(a, u)
                };
                let err = (approx - exact).abs();
                assert!(
                    err < 1e-6,
                    "Voigt H(a={a}, u={u}) error {err:.3e} >= 1e-6 (approx={approx}, exact={exact})"
                );
            }
        }

        // Verify Lorentzian far-wing asymptote H(a, u) ~ a / (sqrt(pi) * u^2) for u >> 1
        let a = 1e-3;
        let u = 100.0;
        let h = faddeeva_voigt_h(a, u);
        let asym = a / (PI.sqrt() * u * u);
        let rel_err = ((h - asym) / asym).abs();
        assert!(rel_err < 1e-3, "Far-wing Lorentzian relative error {rel_err}");
    }

    #[test]
    fn synthesis_config_is_bounded_before_allocation() {
        let hostile = SynthesisConfig {
            v_min_kms: 5.0,
            v_max_kms: 5.0,
            num_pixels: usize::MAX,
            b_turb_kms: f64::NAN,
            resolving_power: Some(11.0),
            snr: Some(f64::INFINITY),
            ..SynthesisConfig::default()
        };
        let s = hostile.sanitized();
        // R = 300 over 1200 km/s at 32 px per LSF sigma (424 km/s): 1 + 1200 * 32 / 424.
        assert_eq!(s.num_pixels, 91);
        assert_eq!((s.v_min_kms, s.v_max_kms), (-600.0, 600.0));
        assert_eq!(s.b_turb_kms, DEFAULT_B_TURB_KMS);
        assert_eq!(s.resolving_power, Some(300.0));
        assert_eq!(s.snr, None);
        let bands = SynthesisConfig {
            resolving_power_euv: Some(1e9),
            resolving_power_xray: Some(f64::NAN),
            ..SynthesisConfig::default()
        }
        .sanitized();
        assert_eq!((bands.resolving_power_euv, bands.resolving_power_xray), (Some(150_000.0), None));

        // Defaults pass through unchanged, and R <= 10 still disables the LSF.
        let d = SynthesisConfig::default().sanitized();
        assert_eq!(d.num_pixels, 601);
        assert_eq!(d.resolving_power, Some(20_000.0));
        let off = SynthesisConfig { resolving_power: Some(0.0), ..SynthesisConfig::default() };
        assert_eq!(off.sanitized().resolving_power, None);

        // The synthesis path itself never allocates more than the cap (LSF off to keep
        // the debug-build test fast).
        let no_lsf = SynthesisConfig { resolving_power: None, ..hostile };
        let spec = synthesize_ion_spectrum(IonId::CIV, &[], &no_lsf);
        assert_eq!(spec.velocity_kms.len(), MAX_SYNTHESIS_PIXELS);
        assert!(spec.velocity_kms.iter().all(|v| v.is_finite()));
    }

    #[test]
    fn synthesis_work_is_bounded_with_lsf_and_fit() {
        // Direct-sum LSF taps per convolve_lsf call, mirroring its kernel radius.
        fn lsf_taps(c: &SynthesisConfig) -> usize {
            let n = c.num_pixels;
            let Some(r) = c.resolving_power else { return n };
            let dv = (c.v_max_kms - c.v_min_kms) / (n - 1) as f64;
            let sigma_pix = C_KMS / r / 2.354_820_045 / dv;
            let radius = ((4.0 * sigma_pix).ceil() as usize).clamp(1, n / 2);
            n * (2 * radius + 1)
        }
        let kernel = 2 * (4.0 * MAX_LSF_PIXELS_PER_SIGMA) as usize + 1;
        // Review case: 16k px, R = 300, 3000 km/s window (was 0.5 s per LSF call, 69 s per fit).
        for r in [300.0, 2_000.0, 20_000.0, 150_000.0] {
            for span in [100.0, 3_000.0, MAX_SYNTHESIS_SPAN_KMS] {
                for fit in [false, true] {
                    let c = SynthesisConfig {
                        v_min_kms: -span / 2.0,
                        v_max_kms: span / 2.0,
                        num_pixels: usize::MAX,
                        resolving_power: Some(r),
                        run_voigt_fit: fit,
                        ..SynthesisConfig::default()
                    }
                    .sanitized();
                    let cap = if fit { MAX_FIT_PIXELS } else { MAX_SYNTHESIS_PIXELS };
                    assert!(c.num_pixels <= cap, "R={r} span={span} fit={fit}: {}", c.num_pixels);
                    let taps = lsf_taps(&c);
                    assert!(taps <= cap * kernel, "R={r} span={span} fit={fit}: {taps} taps");
                }
            }
        }
        // Tabulated COS kernel: same bound, measured on the real kernel at the coarsest
        // COS pixel scale (lines below the table edge use the 1134 A column).
        for cos in [crate::cos_lsf::CosLsf::CosG130mLp4, crate::cos_lsf::CosLsf::CosG160mLp4] {
            for span in [100.0, 3_000.0, MAX_SYNTHESIS_SPAN_KMS] {
                let c = SynthesisConfig {
                    v_min_kms: -span / 2.0,
                    v_max_kms: span / 2.0,
                    num_pixels: usize::MAX,
                    lsf: Some(cos),
                    ..SynthesisConfig::default()
                }
                .sanitized();
                let dv = (c.v_max_kms - c.v_min_kms) / (c.num_pixels - 1) as f64;
                let k = cos.kernel(1032.0, dv, c.num_pixels).len();
                assert!(k <= 2 * MAX_COS_LSF_RADIUS as usize + 1, "{cos:?} span={span}: {k} taps");
            }
        }
        // Grids that resolve the LSF sensibly are untouched.
        let hi_res = SynthesisConfig { num_pixels: 4_000, ..SynthesisConfig::default() };
        assert_eq!(hi_res.sanitized().num_pixels, 4_000);
    }

    #[test]
    fn test_lsf_convolution_and_voigt_fitter() {
        // Synthesize a clean 2-component CIV absorber and recover it with fit_voigt_components
        let v_grid: Vec<f64> = (-300..=300).map(|i| i as f64 * 1.0).collect();
        let true_comps = vec![
            VoigtComponent {
                log10_n_cm2: 13.8,
                b_kms: 16.0,
                v_center_kms: -45.0,
            },
            VoigtComponent {
                log10_n_cm2: 14.1,
                b_kms: 22.0,
                v_center_kms: 35.0,
            },
        ];
        let flux_clean = eval_voigt_model(IonId::CIV, &v_grid, &true_comps, Some(30_000.0));
        let (flux_obs, flux_err) = apply_photon_noise(&flux_clean, 50.0, 99);
        let fit = fit_voigt_components(IonId::CIV, &v_grid, &flux_obs, &flux_err, Some(30_000.0), 4);

        assert_eq!(fit.components.len(), 2, "Should detect 2 CIV components");
        assert!(fit.reduced_chi2 < 2.5, "Reduced chi2 too high: {}", fit.reduced_chi2);
        assert_components_recovered(&fit, &true_comps, 0.1, 3.0, 2.0);

        // Noiseless spectrum: the fitter must land on the truth much more tightly.
        let err = vec![0.01; v_grid.len()];
        let fit = fit_voigt_components(IonId::CIV, &v_grid, &flux_clean, &err, Some(30_000.0), 4);
        assert_eq!(fit.components.len(), 2);
        assert_components_recovered(&fit, &true_comps, 0.02, 0.5, 0.5);
    }

    fn assert_components_recovered(
        fit: &VoigtFitResult,
        truth: &[VoigtComponent],
        tol_logn: f64,
        tol_b: f64,
        tol_v: f64,
    ) {
        let mut got = fit.components.clone();
        assert_eq!(
            got.len(),
            truth.len(),
            "component count mismatch: got {got:?} vs truth {truth:?}"
        );
        got.sort_by(|a, b| a.v_center_kms.total_cmp(&b.v_center_kms));
        for (g, t) in got.iter().zip(truth) {
            assert!(
                (g.log10_n_cm2 - t.log10_n_cm2).abs() < tol_logn
                    && (g.b_kms - t.b_kms).abs() < tol_b
                    && (g.v_center_kms - t.v_center_kms).abs() < tol_v,
                "fit {g:?} vs truth {t:?} (tol {tol_logn} dex, {tol_b} km/s, {tol_v} km/s)"
            );
        }
    }

    /// One ray cell at v = 0 holding only `ion`, with column `n_cm2` spread over `dl_kpc`.
    fn single_ion_cell(ion: IonId, n_cm2: f64, dl_kpc: f64) -> RayCellSample {
        let mut ion_densities = [0.0; crate::ionization::NUM_IONS];
        ion_densities[ion.index()] = n_cm2 / (dl_kpc * KPC_TO_CM);
        RayCellSample {
            s_kpc: 0.0,
            dl_kpc,
            v_los_kms: 0.0,
            nh_cm3: 1.0,
            temp_k: 1e4,
            z_zsun: 1.0,
            cell_index: 0,
            ion_densities,
        }
    }

    fn clean_cfg() -> SynthesisConfig {
        SynthesisConfig {
            v_min_kms: -600.0,
            v_max_kms: 600.0,
            num_pixels: 2401, // 0.5 km/s
            b_turb_kms: 5.0,
            resolving_power: None,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: None,
            noise_seed: 0,
            run_voigt_fit: false,
            lsf: None,
            redshift: 0.0,
        }
    }

    #[test]
    fn test_synthesis_optically_thin_ew_and_column_match_closed_form() {
        let cfg = clean_cfg();
        let dv = (cfg.v_max_kms - cfg.v_min_kms) / (cfg.num_pixels - 1) as f64;
        // N = 1e10 keeps tau_0 < 0.01 even for Mg II, so 1 - exp(-tau) = tau to < 0.5%.
        let n = 1e10;
        for ion in [IonId::HI, IonId::OVI, IonId::MgII, IonId::CIV] {
            let spec = ion.spec();
            let out = synthesize_ion_spectrum(ion, &[single_ion_cell(ion, n, 1.0)], &cfg);
            // Linear curve of growth W = (pi e^2 / m_e c^2) N f lambda^2 = 8.8528e-21 N f lambda_A^2 [A]
            // (Spitzer 1978, Physical Processes in the ISM, eq. 3-48; Draine 2011, eq. 9.15).
            let w_thin = 8.8528e-21 * n * spec.f_osc * spec.lambda_a * spec.lambda_a;
            let rel = (out.ew_angstrom / w_thin - 1.0).abs();
            assert!(rel < 0.01, "{}: EW {} vs thin {w_thin} (rel {rel:.2e})", spec.name, out.ew_angstrom);

            assert!((out.log10_n_cm2 - n.log10()).abs() < 1e-10, "{}: log N {}", spec.name, out.log10_n_cm2);

            // integral tau dv = (pi e^2 / m_e c) f lambda N, pi e^2 / m_e c = 0.026540 cm^2 s^-1
            // (Morton 2003, ApJS 149, 205, eq. 1), independent of b.
            let int_tau_cms: f64 = out.tau.iter().sum::<f64>() * dv * 1e5;
            let n_rec = int_tau_cms / (0.026_540 * spec.f_osc * spec.lambda_a * 1e-8);
            assert!((n_rec / n - 1.0).abs() < 5e-3, "{}: N from integral tau = {n_rec:.4e}", spec.name);
        }
    }

    #[test]
    fn test_synthesis_split_cell_matches_single_cell() {
        let cfg = clean_cfg();
        for ion in [IonId::HI, IonId::CIV] {
            let n = 3e13;
            let one = synthesize_ion_spectrum(ion, &[single_ion_cell(ion, n, 1.0)], &cfg);
            let half = single_ion_cell(ion, 0.5 * n, 0.5);
            let two = synthesize_ion_spectrum(ion, &[half.clone(), half], &cfg);
            assert!((one.ew_angstrom / two.ew_angstrom - 1.0).abs() < 1e-10);
            for (&a, &b) in one.tau.iter().zip(&two.tau) {
                assert!((a - b).abs() <= 1e-10 * a.abs().max(1e-30));
            }
        }
    }

    #[test]
    fn test_convolve_lsf_conserves_ew_and_has_fwhm_c_over_r() {
        let r = 20_000.0;
        let dv = 1.0;
        let v: Vec<f64> = (0..2001).map(|i| -1000.0 + i as f64 * dv).collect();
        let flux: Vec<f64> = v.iter().map(|&x| 1.0 - 0.05 * (-0.5 * (x / 10.0).powi(2)).exp()).collect();
        let conv = convolve_lsf(&flux, dv, r);
        let ew = |f: &[f64]| f.iter().map(|&x| 1.0 - x).sum::<f64>();
        assert!((ew(&conv) / ew(&flux) - 1.0).abs() < 1e-3);

        // A one-pixel dip spreads into the LSF itself: its half-max width is c/R.
        let mut delta = vec![1.0; 2001];
        delta[1000] = 1.0 - 1e-3;
        let conv = convolve_lsf(&delta, dv, r);
        let depth: Vec<f64> = conv.iter().map(|&x| 1.0 - x).collect();
        let peak = depth.iter().cloned().fold(0.0, f64::max);
        let width_pix = depth.iter().filter(|&&d| d >= 0.5 * peak).count() as f64;
        let fwhm_pix = C_KMS / r / dv;
        assert!((width_pix - fwhm_pix).abs() <= 1.0, "half-max width {width_pix} px vs c/R {fwhm_pix} px");
    }

    #[test]
    fn wide_kernels_give_the_bits_of_the_plain_loops() {
        // Runs of four around |x| = 10, where the two Voigt branches meet, and every length of the last run.
        let xs: Vec<f64> = (0..403).map(|i| ((i * 37) % 403) as f64 * 0.06 - 12.0).collect();
        for n in [1, 4, 7, 24, 97, 402, 403] {
            for a in [0.0, 1e-4, 0.3, 11.0] {
                let mut out = vec![0.0; n];
                voigt_profile_slice(&xs[..n], a, &mut out);
                for (xs, out) in xs[..n].chunks(4).zip(out.chunks(4)) {
                    let one = voigt_profile_batch4(std::array::from_fn(|k| xs.get(k).copied().unwrap_or(0.0)), a);
                    assert_eq!(out, &one[..out.len()], "n = {n}, a = {a}");
                }
            }
        }
        let mut out = vec![0.0; 403 - 26];
        dot_each_into(&xs, &xs[100..127], &mut out);
        for (i, &o) in out.iter().enumerate() {
            assert_eq!(o, (0..27).fold(0.0, |sum, j| sum + xs[i + j] * xs[100 + j]));
        }
        let (mut h, mut g) = ([0.0; 9], [0.0; 3]);
        normal_equations_into(&xs[..300], &xs[300..400], &mut h, &mut g);
        for p in 0..3 {
            assert_eq!(g[p], (0..100).fold(0.0, |sum, k| sum + xs[3 * k + p] * xs[300 + k]));
            for q in 0..3 {
                assert_eq!(h[3 * p + q], (0..100).fold(0.0, |sum, k| sum + xs[3 * k + p] * xs[3 * k + q]));
            }
        }
    }

    #[test]
    fn test_voigt_batch4_and_slice_accuracy_below_1e12_full_plane() {
        let a_vals = [
            0.0, 1e-6, 1e-5, 1e-4, 1e-3, 1e-2, 0.05, 0.1, 0.25, 0.49, 0.5, 1.0, 2.5, 5.0, 10.0,
        ];
        let mut x_vals = Vec::new();
        for i in 0..=40 {
            x_vals.push(i as f64 * 0.25);
        }
        for x in [
            12.0, 15.0, 20.0, 24.9, 25.0, 25.1, 30.0, 50.0, 75.0, 100.0, 150.0, 200.0, -0.5, -3.7,
            -28.5, -120.0,
        ] {
            x_vals.push(x);
        }

        let mut max_abs_err = 0.0_f64;
        let mut max_rel_err = 0.0_f64;
        let mut out_slice = vec![0.0_f64; x_vals.len()];

        for &a in &a_vals {
            voigt_profile_slice(&x_vals, a, &mut out_slice);
            for (i, &x) in x_vals.iter().enumerate() {
                let ref_val = voigt_profile_scalar(x, a);
                let got_val = out_slice[i];
                let abs_err = (got_val - ref_val).abs();
                let rel_err = if ref_val > 1e-4 {
                    abs_err / ref_val
                } else {
                    0.0
                };
                if abs_err > max_abs_err {
                    max_abs_err = abs_err;
                }
                if rel_err > max_rel_err {
                    max_rel_err = rel_err;
                }
                assert!(
                    abs_err < 1e-12,
                    "Voigt batch abs error {abs_err:.3e} >= 1e-12 at x={x}, a={a} (got={got_val}, ref={ref_val})"
                );
                assert!(
                    rel_err < 1e-12,
                    "Voigt batch rel error {rel_err:.3e} >= 1e-12 at x={x}, a={a} (got={got_val}, ref={ref_val})"
                );
            }
        }
        assert!(max_abs_err < 1e-12);
        assert!(max_rel_err < 1e-12);
    }

    #[test]
    fn test_cos_lsf_only_applies_to_fuv_lines() {
        let snap = crate::snapshot::GasSnapshot::load_preset("demo-cgm", Some(12_000)).unwrap();
        let idx = crate::raycast::SpatialIndex::build(&snap);
        let rc = idx.cast_ray(
            &snap,
            &crate::raycast::RaySpec {
                origin_kpc: [25.0, 5.0, -200.0],
                direction: [0.0, 0.0, 1.0],
                length_kpc: 400.0,
                step_kpc: None,
                num_samples: Some(256),
                redshift: Some(0.0),
                hubble_flow: false,
            },
        );
        let gauss = SynthesisConfig { snr: None, ..SynthesisConfig::default() };
        let cos = SynthesisConfig { lsf: Some(crate::cos_lsf::CosLsf::CosG130mLp4), ..gauss.clone() };
        for (g, c) in synthesize_all_16_ions(&rc.samples, &gauss)
            .iter()
            .zip(synthesize_all_16_ions(&rc.samples, &cos).iter())
        {
            if !crate::cos_lsf::CosLsf::covers(g.lambda_a) {
                assert_eq!(g.flux_lsf, c.flux_lsf, "{} must keep the Gaussian LSF", g.name);
            }
        }
    }

    #[test]
    fn test_synthesize_all_16_ions_batch_matches_scalar() {
        let snap = crate::snapshot::GasSnapshot::load_preset("demo-cgm", Some(12_000)).unwrap();
        let idx = crate::raycast::SpatialIndex::build(&snap);
        let rc = idx.cast_ray(
            &snap,
            &crate::raycast::RaySpec {
                origin_kpc: [25.0, 5.0, -200.0],
                direction: [0.0, 0.0, 1.0],
                length_kpc: 400.0,
                step_kpc: None,
                num_samples: Some(256),
                redshift: Some(0.0),
                hubble_flow: false,
            },
        );
        let cfg = SynthesisConfig::default();
        let batch = synthesize_all_16_ions(&rc.samples, &cfg);
        let scalar = synthesize_all_16_ions_scalar(&rc.samples, &cfg);
        assert_eq!(batch.len(), scalar.len());
        for (b, s) in batch.iter().zip(scalar.iter()) {
            assert_eq!(b.ion, s.ion);
            for (&tb, &ts) in b.tau.iter().zip(s.tau.iter()) {
                let err = (tb - ts).abs();
                assert!(
                    err < 1e-10 * ts.max(1.0),
                    "Ion {} tau mismatch: batch={tb}, scalar={ts}, err={err:.3e}",
                    b.name
                );
            }
        }
    }

    #[test]
    fn test_fit_voigt_and_kinematics_edge_inputs_never_panic() {
        // Empty and tiny velocity grids must return safely without panicking
        let res_empty = fit_voigt_components(IonId::HI, &[], &[], &[], Some(20_000.0), 3);
        assert!(res_empty.components.is_empty());

        let res_short = fit_voigt_components(
            IonId::OVI,
            &[-10.0, 0.0, 10.0],
            &[1.0, 0.4, 1.0],
            &[0.05, 0.05, 0.05],
            Some(18_000.0),
            2,
        );
        assert!(res_short.components.is_empty());

        // Reversed velocity grid should clamp cleanly without panic
        let v_rev: Vec<f64> = (0..41).map(|i| 200.0 - 10.0 * (i as f64)).collect();
        let mut f_rev = vec![1.0; v_rev.len()];
        f_rev[20] = 0.25;
        f_rev[19] = 0.55;
        f_rev[21] = 0.55;
        let e_rev = vec![0.03; v_rev.len()];
        let res_rev = fit_voigt_components(IonId::OVI, &v_rev, &f_rev, &e_rev, Some(20_000.0), 2);
        assert!(res_rev.reduced_chi2.is_finite());

        // Empty and single-element kinematics must never panic
        assert_eq!(compute_kinematics(&[], &[]), (0.0, 0.0));
        let (vc, dv) = compute_kinematics(&[42.0], &[1.5]);
        assert!((vc - 42.0).abs() < 1e-12);
        assert!((dv - 0.0).abs() < 1e-12);
    }

    /// One cell holding `log_n` of each listed ion at velocity `v0`, b = sqrt(b_th(10 K)^2 + 4^2).
    fn single_cell(ions: &[IonId], log_n: f64, v0: f64) -> Vec<RayCellSample> {
        let mut ion_densities = [0.0; crate::ionization::NUM_IONS];
        for ion in ions {
            ion_densities[ion.index()] = 10f64.powf(log_n) / KPC_TO_CM;
        }
        vec![RayCellSample {
            s_kpc: 0.0,
            dl_kpc: 1.0,
            v_los_kms: v0,
            nh_cm3: 1e-3,
            temp_k: 10.0,
            z_zsun: 1.0,
            cell_index: 0,
            ion_densities,
        }]
    }

    /// A b = 4 km/s Mg II line on 10 km/s output pixels: tau must be resolved on a finer grid,
    /// so the EW matches the curve of growth and does not depend on where the line falls.
    #[test]
    fn test_narrow_line_ew_independent_of_pixel_phase() {
        let cfg = SynthesisConfig {
            v_min_kms: -1200.0,
            v_max_kms: 1200.0,
            num_pixels: 241,
            b_turb_kms: 4.0,
            resolving_power: None,
            snr: None,
            ..SynthesisConfig::default()
        };
        let ion = IonId::MgII;
        let spec = ion.spec();
        let b_kms = ((2.0 * K_B_ERG * 10.0 / (spec.mass_amu * AMU_G)).sqrt() * 1e-5).hypot(4.0);
        let log_n = 12.7; // tau_0 ~ 3, near saturation
        let cog = crate::kinematics::curve_of_growth_ew_ma(log_n, b_kms, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let ew_mid = synthesize_ion_spectrum(ion, &single_cell(&[ion], log_n, 5.0), &cfg).ew_angstrom * 1e3;
        let ew_ctr = synthesize_ion_spectrum(ion, &single_cell(&[ion], log_n, 0.0), &cfg).ew_angstrom * 1e3;
        assert!((ew_mid / cog - 1.0).abs() < 0.01, "EW {ew_mid} mA vs curve of growth {cog} mA");
        assert!((ew_mid / ew_ctr - 1.0).abs() < 0.005, "EW depends on pixel phase: {ew_mid} vs {ew_ctr}");
    }

    /// The UI rebuilds `flux_lsf` from the binned `flux_true` with a port of `convolve_lsf`
    /// (ui/src/lib/lsf.ts); with a sub-sampled tau grid (k > 1) the server must still match it.
    #[test]
    fn test_flux_lsf_is_output_grid_convolution_of_flux_true() {
        let cfg = SynthesisConfig {
            v_min_kms: -600.0,
            v_max_kms: 600.0,
            num_pixels: 121, // 10 km/s pixels
            b_turb_kms: 0.0,
            resolving_power: Some(18_000.0),
            snr: None,
            ..SynthesisConfig::default()
        };
        let mut samples = single_cell(&[IonId::MgII], 12.7, 3.0);
        samples[0].temp_k = 1e4;
        assert!(oversample_factor(IonId::MgII, &samples, &cfg) > 1);
        let s = synthesize_ion_spectrum(IonId::MgII, &samples, &cfg);
        assert_eq!(s.flux_lsf, convolve_lsf(&s.flux_true, 10.0, 18_000.0));
        assert_ne!(s.flux_lsf, s.flux_true);
    }

    /// The sub-sampled grid never exceeds MAX_FINE_PIXELS, and in the cold-gas worst case (b at its
    /// 0.1 km/s floor) it still steps finer than the line on every grid.
    #[test]
    fn oversampling_is_bounded_for_cold_gas_on_large_grids() {
        let mut samples = single_cell(&[IonId::MgII, IonId::CIV, IonId::OVI], 14.0, 0.0);
        samples[0].temp_k = 10.0;
        for n in [16, 241, 601, 4_097, 8_193, MAX_SYNTHESIS_PIXELS] {
            for lsf in [None, Some(crate::cos_lsf::CosLsf::CosG130mLp4)] {
                let cfg = SynthesisConfig {
                    v_min_kms: -MAX_SYNTHESIS_SPAN_KMS / 2.0,
                    v_max_kms: MAX_SYNTHESIS_SPAN_KMS / 2.0,
                    num_pixels: n,
                    b_turb_kms: 0.0,
                    lsf,
                    resolving_power: None,
                    ..SynthesisConfig::default()
                };
                let n_pix = cfg.sanitized().num_pixels;
                for ion in [IonId::MgII, IonId::CIV, IonId::OVI] {
                    let k = oversample_factor(ion, &samples, &cfg);
                    assert!(k % 2 == 1 && (n_pix - 1) * k < MAX_FINE_PIXELS, "n={n_pix} k={k}");
                    let dv = MAX_SYNTHESIS_SPAN_KMS / (n_pix - 1) as f64;
                    assert!(dv / k as f64 <= 0.1, "n={n_pix} k={k}: step {} km/s", dv / k as f64);
                }
            }
        }
    }

    /// A damped H I line (log N = 19) on 10 km/s pixels: the b/3 sub-grid gives the same EW as
    /// a 1 km/s grid that resolves b directly (k = 1), at any pixel phase. (The curve of growth
    /// is not the reference here: the window clips ~2% of the damping wings on both grids.)
    #[test]
    fn test_damped_line_ew_on_coarse_pixels() {
        let coarse = SynthesisConfig {
            v_min_kms: -5000.0,
            v_max_kms: 5000.0,
            num_pixels: 1001,
            b_turb_kms: 4.0,
            resolving_power: None,
            snr: None,
            ..SynthesisConfig::default()
        };
        let fine = SynthesisConfig { num_pixels: 10_001, ..coarse.clone() };
        let ion = IonId::HI;
        let at = |cfg: &SynthesisConfig, v0: f64| {
            let cell = single_cell(&[ion], 19.0, v0);
            (oversample_factor(ion, &cell, cfg), synthesize_ion_spectrum(ion, &cell, cfg).ew_angstrom)
        };
        let ((k_c, ew_c), (k_f, ew_f), (_, ew_ctr)) = (at(&coarse, 5.0), at(&fine, 5.0), at(&coarse, 0.0));
        assert!(k_c > 1 && k_f == 1);
        assert!((ew_c / ew_f - 1.0).abs() < 1e-3, "EW {ew_c} A vs fine-grid {ew_f} A");
        assert!((ew_c / ew_ctr - 1.0).abs() < 1e-3, "EW depends on pixel phase: {ew_c} vs {ew_ctr}");
    }

    /// Each line is convolved at its own band's resolving power; UV lines ignore EUV/X-ray R.
    #[test]
    fn test_per_band_resolving_power() {
        let ions = [IonId::HI, IonId::CIV, IonId::NV, IonId::OVI, IonId::NeVIII, IonId::OVII];
        let samples = single_cell(&ions, 14.0, 0.0);
        let uv_only = SynthesisConfig {
            resolving_power: Some(18_000.0),
            snr: None,
            ..SynthesisConfig::default()
        };
        let per_band = SynthesisConfig {
            resolving_power_euv: Some(5_000.0),
            resolving_power_xray: Some(2_500.0),
            ..uv_only.clone()
        };
        let a = synthesize_all_16_ions(&samples, &uv_only);
        let b = synthesize_all_16_ions(&samples, &per_band);
        let get = |v: &[IonSpectrum], ion: IonId| v.iter().find(|s| s.ion == ion).unwrap().clone();
        assert_eq!(get(&b, IonId::NV).band, "UV");
        assert_eq!(get(&b, IonId::OVI).band, "UV");
        assert_eq!(get(&b, IonId::NeVIII).band, "EUV");
        assert_eq!(get(&b, IonId::OVII).band, "X-ray");
        assert_eq!(get(&a, IonId::HI).flux_lsf, get(&b, IonId::HI).flux_lsf);
        assert_eq!(get(&a, IonId::OVI).flux_lsf, get(&b, IonId::OVI).flux_lsf);
        let min = |f: &[f64]| f.iter().cloned().fold(f64::INFINITY, f64::min);
        let fwhm = |s: &IonSpectrum| {
            let half = 0.5 * (1.0 - min(&s.flux_lsf));
            let lo = s.velocity_kms.iter().zip(&s.flux_lsf).find(|&(_, &f)| 1.0 - f >= half).unwrap().0;
            let hi = s.velocity_kms.iter().zip(&s.flux_lsf).rev().find(|&(_, &f)| 1.0 - f >= half).unwrap().0;
            hi - lo
        };
        let (ne8_uv, ne8_euv) = (get(&a, IonId::NeVIII), get(&b, IonId::NeVIII));
        assert!(
            min(&ne8_euv.flux_lsf) > min(&ne8_uv.flux_lsf) + 1e-3,
            "Ne VIII must be smeared by R_euv = 5000"
        );
        assert!(
            (fwhm(&ne8_euv) - 60.0).abs() < 15.0,
            "Ne VIII FWHM at R=5000 should be ~60 km/s, got {}",
            fwhm(&ne8_euv)
        );
        assert!(
            fwhm(&ne8_euv) > fwhm(&ne8_uv) * 2.0,
            "Ne VIII at R=5000 must be broader than at R=18000"
        );
        let (o7_uv, o7_x) = (get(&a, IonId::OVII), get(&b, IonId::OVII));
        assert!(min(&o7_x.flux_lsf) > min(&o7_uv.flux_lsf) + 1e-3, "O VII must be smeared by R = 2500");
        assert!(
            (fwhm(&o7_x) - 120.0).abs() < 25.0,
            "O VII FWHM at R=2500 should be ~120 km/s, got {}",
            fwhm(&o7_x)
        );
        assert!(
            fwhm(&o7_x) > fwhm(&o7_uv) * 3.0,
            "O VII at R=2500 must be much broader than at R=18000"
        );
    }

    #[test]
    fn test_low_xray_r_does_not_crush_uv_num_pixels() {
        let cfg = SynthesisConfig {
            resolving_power: Some(18_000.0),
            resolving_power_xray: Some(500.0),
            v_min_kms: -200.0,
            v_max_kms: 200.0,
            num_pixels: 241,
            ..SynthesisConfig::default()
        };
        assert_eq!(cfg.sanitized().num_pixels, 241);
    }

    /// A narrow cold line (b = 4 km/s) with a broad X-ray LSF (R = 1000, dv = 5 km/s):
    /// tau is subsampled (k > 1), then box-averaged before coarse-grid LSF convolution,
    /// matching a fine-grid reference profile and EW within 1%.
    #[test]
    fn test_narrow_line_with_broad_xray_lsf_matches_reference() {
        let ion = IonId::OVII;
        let samples = single_cell(&[ion], 15.5, 0.0);
        let coarse_cfg = SynthesisConfig {
            v_min_kms: -1000.0,
            v_max_kms: 1000.0,
            num_pixels: 401, // dv = 5 km/s
            b_turb_kms: 4.0,
            resolving_power: Some(18_000.0),
            resolving_power_xray: Some(1_000.0),
            snr: None,
            ..SynthesisConfig::default()
        };
        let fine_cfg = SynthesisConfig {
            num_pixels: 4_001, // dv = 0.5 km/s (resolves b = 4 km/s directly with k = 1)
            ..coarse_cfg.clone()
        };
        let coarse = synthesize_ion_spectrum(ion, &samples, &coarse_cfg);
        let fine = synthesize_ion_spectrum(ion, &samples, &fine_cfg);

        assert_eq!(coarse.velocity_kms.len(), 401);
        assert!(
            (coarse.ew_angstrom / fine.ew_angstrom - 1.0).abs() < 0.01,
            "EW mismatch: coarse={} vs fine={}",
            coarse.ew_angstrom,
            fine.ew_angstrom
        );
        // Every coarse pixel (dv = 5 km/s) aligns with every 10th fine pixel (dv = 0.5 km/s).
        let max_depth = fine
            .flux_lsf
            .iter()
            .map(|&f| 1.0 - f)
            .fold(0.0_f64, f64::max);
        assert!(max_depth > 1e-3, "expected visible O VII absorption");
        let max_diff = coarse
            .flux_lsf
            .iter()
            .enumerate()
            .map(|(i, &fc)| (fc - fine.flux_lsf[i * 10]).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_diff < 0.01 * max_depth,
            "coarse LSF profile max_diff={max_diff:.3e} exceeds 1% of line depth {max_depth:.3e}"
        );
    }

    /// The UI re-convolves `flux_true` on R / S/N changes with a port of `convolve_lsf` and
    /// `apply_photon_noise` (ui/src/lib/lsf.ts). This fixture is the shared reference for both
    /// sides; if this test fails, update the TS port too, then rerun with
    /// `CGS_BLESS_LSF_FIXTURE=1` to rewrite the fixture.
    #[test]
    fn test_lsf_noise_matches_ui_port_fixture() {
        let path = concat!(
            env!("CARGO_MANIFEST_DIR"),
            "/../../ui/src/lib/__tests__/fixtures/server_lsf_noise.json"
        );
        // Seed above 2^53, like GasSnapshot::hash_object_seed, so the UI must parse it as BigInt.
        let (n_pix, v_min, v_max, base_seed) =
            (241usize, -500.0_f64, 500.0_f64, 0xD1B5_4A32_D192_ED03_u64);
        let dv = (v_max - v_min) / ((n_pix - 1) as f64);
        let velocity: Vec<f64> = (0..n_pix).map(|i| v_min + i as f64 * dv).collect();
        let flux_true: Vec<f64> = velocity
            .iter()
            .map(|&v| {
                let tau = 3.0 * (-((v - 20.0) / 15.0).powi(2)).exp()
                    + 0.8 * (-((v + 150.0) / 30.0).powi(2)).exp();
                (-tau).exp()
            })
            .collect();
        // R = 300 puts sigma above MAX_LSF_PIXELS_PER_SIGMA, exercising the coarse-grid branch.
        let cases: Vec<serde_json::Value> = [
            (20_000.0_f64, 30.0_f64, IonId::CIV),
            (3_000.0, 8.0, IonId::OVI),
            (300.0, 10.0, IonId::OVII),
        ]
            .iter()
            .map(|&(r, snr, ion)| {
                // Same seed derivation as synthesize_ion_spectrum.
                let seed = base_seed
                    .wrapping_add((ion.index() as u64 + 1).wrapping_mul(0x517C_C1B7_2722_0A95));
                let lsf = convolve_lsf(&flux_true, dv, r);
                let snr_pix = snr_per_pixel(snr.clamp(1.0, 1e4), dv, Some(r));
                let (obs, _) = apply_photon_noise(&lsf, snr_pix, seed);
                serde_json::json!({
                    "resolving_power": r, "snr": snr, "ion_index": ion.index(),
                    "ion": ion.spec().name,
                    "flux_lsf": lsf, "flux_observed": obs,
                })
            })
            .collect();
        let fresh = serde_json::json!({
            "noise_seed": base_seed.to_string(), "velocity_kms": velocity, "flux_true": flux_true, "cases": cases,
        });
        if std::env::var_os("CGS_BLESS_LSF_FIXTURE").is_some() {
            std::fs::write(path, serde_json::to_string(&fresh).unwrap()).unwrap();
        }
        let stored: serde_json::Value =
            serde_json::from_str(&std::fs::read_to_string(path).expect("fixture missing")).unwrap();
        assert_eq!(stored["cases"].as_array().unwrap().len(), cases.len());
        assert_eq!(stored["noise_seed"], fresh["noise_seed"]);
        for (s, f) in stored["cases"].as_array().unwrap().iter().zip(cases.iter()) {
            assert_eq!((&s["ion"], &s["ion_index"]), (&f["ion"], &f["ion_index"]));
        }
        for key in ["flux_lsf", "flux_observed"] {
            for (s, f) in stored["cases"].as_array().unwrap().iter().zip(cases.iter()) {
                let (sa, fa) = (s[key].as_array().unwrap(), f[key].as_array().unwrap());
                assert_eq!(sa.len(), fa.len(), "{key} length drifted from UI fixture");
                for (a, b) in sa.iter().zip(fa) {
                    let (a, b) = (a.as_f64().unwrap(), b.as_f64().unwrap());
                    assert!((a - b).abs() < 1e-12, "{key} drifted from UI fixture: {a} vs {b}");
                }
            }
        }
    }

    #[test]
    fn test_convolve_lsf_direct_matches_clamped_reference_within_1e15() {
        for &(n, sigma) in &[(4usize, 1.5_f64), (5, 2.0), (17, 1.2), (128, 3.7), (257, 8.5)] {
            let flux: Vec<f64> = (0..n)
                .map(|i| 1.0 - 0.7 * (0.17 * i as f64).sin().powi(2))
                .collect();
            let (kernel, radius) = build_gaussian_lsf_kernel(n, sigma);
            let mut fast = vec![0.0_f64; n];
            convolve_lsf_with_kernel_into(&flux, &kernel, radius, &mut fast);

            // Reference clamped convolution
            let mut max_diff = 0.0_f64;
            for (i, &fast_val) in fast.iter().enumerate() {
                let mut ref_acc = 0.0;
                for (j, &w) in kernel.iter().enumerate() {
                    let idx =
                        (i as isize + j as isize - radius as isize).clamp(0, (n - 1) as isize)
                            as usize;
                    ref_acc += flux[idx] * w;
                }
                max_diff = max_diff.max((fast_val - ref_acc).abs());
            }
            assert!(
                max_diff < 1e-15,
                "convolve_lsf_with_kernel_into(n={n}, sigma={sigma}) max_diff={max_diff:.3e}"
            );
        }
    }

    #[test]
    fn test_fit_voigt_cached_tau_matches_eval_voigt_model_within_1e12() {
        let n = 401usize;
        let v_grid: Vec<f64> = (0..n).map(|i| -400.0 + 2.0 * (i as f64)).collect();
        let truth = vec![
            VoigtComponent {
                log10_n_cm2: 15.2,
                b_kms: 24.0,
                v_center_kms: -65.0,
            },
            VoigtComponent {
                log10_n_cm2: 14.8,
                b_kms: 16.0,
                v_center_kms: 45.0,
            },
        ];
        // Exercises LsfPlan::None, LsfPlan::Direct (R=20k), and LsfPlan::Coarse (R=1500, sigma_pix=42.5 > 32)
        for r_opt in [None, Some(20_000.0), Some(1_500.0)] {
            let flux_obs = eval_voigt_model(IonId::OVI, &v_grid, &truth, r_opt);
            let flux_err = vec![0.02; n];
            let fit = fit_voigt_components(IonId::OVI, &v_grid, &flux_obs, &flux_err, r_opt, 4);
            assert!(!fit.components.is_empty());

            // Below 3 pixels (R = 1500 leaves b free) the fit averages its model over each pixel and
            // drops tau < 4e-7, so the reference is the public evaluator, which averages too.
            let narrow = fit.components.iter().any(|c| c.b_kms < 6.0);
            let (ref_model, tol) = if narrow {
                let s = IonId::OVI.spec();
                let comps: Vec<_> =
                    fit.components.iter().map(|c| (c.v_center_kms, c.log10_n_cm2, c.b_kms)).collect();
                let f = crate::voigt_fit::evaluate_voigt_transition_flux(
                    s.lambda_a, s.f_osc, s.gamma_s, &v_grid, &comps, r_opt,
                );
                (f, 1e-5)
            } else {
                (eval_voigt_model(IonId::OVI, &v_grid, &fit.components, r_opt), 1e-12)
            };
            let mut max_diff = 0.0_f64;
            for (&a, &b) in fit.model_flux.iter().zip(ref_model.iter()) {
                max_diff = max_diff.max((a - b).abs());
            }
            assert!(
                max_diff < tol,
                "fit_voigt_components(R={r_opt:?}) model_flux max_diff={max_diff:.3e} >= {tol:.0e}"
            );

            let ref_chi2: f64 = flux_obs
                .iter()
                .zip(ref_model.iter())
                .zip(flux_err.iter())
                .map(|((&o, &m), &e)| {
                    let r = (o - m) / e.max(0.005);
                    r * r
                })
                .sum();
            let dof = (n as isize - (3 * fit.components.len()) as isize).max(1) as f64;
            let ref_red = ref_chi2 / dof;
            assert!(
                (fit.reduced_chi2 - ref_red).abs() < tol,
                "fit_voigt_components(R={r_opt:?}) reduced_chi2 mismatch: {} vs {}",
                fit.reduced_chi2,
                ref_red
            );
        }
    }

    /// Measured continuum S/N per resolution element: per-pixel RMS scaled by sqrt(FWHM / dv).
    fn measured_snr_per_resel(v_half_kms: f64, num_pixels: usize, r: f64) -> f64 {
        let cfg = SynthesisConfig {
            v_min_kms: -v_half_kms,
            v_max_kms: v_half_kms,
            num_pixels,
            resolving_power: Some(r),
            snr: Some(20.0),
            run_voigt_fit: false,
            ..SynthesisConfig::default()
        };
        let sp = synthesize_ion_spectrum(IonId::OVI, &[], &cfg);
        let n = sp.flux_observed.len() as f64;
        let rms = (sp.flux_observed.iter().map(|f| (f - 1.0).powi(2)).sum::<f64>() / n).sqrt();
        let dv = 2.0 * v_half_kms / (num_pixels - 1) as f64;
        (C_KMS / r / dv).sqrt() / rms
    }

    #[test]
    fn test_snr_is_per_resolution_element_independent_of_pixel_grid() {
        // R = 18000 (FWHM 16.7 km/s) sampled at 5, 2 and 0.3 km/s must all give S/N_res = 20.
        let want = 20.0;
        for (v_half, n_pix) in [(1500.0, 601), (600.0, 601), (300.0, 2001)] {
            let got = measured_snr_per_resel(v_half, n_pix, 18_000.0);
            assert!(
                (got / want - 1.0).abs() < 0.08,
                "v_half={v_half} n={n_pix}: S/N_res {got:.2} vs {want:.2}"
            );
        }
        let pix = snr_per_pixel(20.0, 5.0, Some(18_000.0));
        assert!((pix - 20.0 * (5.0 * 18_000.0 / C_KMS).sqrt()).abs() < 1e-12);
        assert_eq!(snr_per_pixel(20.0, 50.0, Some(18_000.0)), 20.0);
        assert_eq!(snr_per_pixel(20.0, 5.0, None), 20.0);
    }

    #[test]
    fn test_low_r_low_snr_is_not_clamped_per_pixel() {
        // Server grid (241 px over +/-600 km/s, dv = 5 km/s) at R = 300 and R = 2500 with
        // S/N_res = 3: per-pixel S/N is 0.21 and 0.61, both below the old floor of 1.
        let want = 3.0;
        for r in [300.0, 2500.0] {
            let cfg = SynthesisConfig {
                v_min_kms: -600.0,
                v_max_kms: 600.0,
                num_pixels: 241,
                resolving_power: Some(r),
                snr: Some(3.0),
                run_voigt_fit: false,
                ..SynthesisConfig::default()
            };
            let sp = synthesize_ion_spectrum(IonId::OVI, &[], &cfg);
            let dv = (sp.velocity_kms[1] - sp.velocity_kms[0]).abs();
            let snr_pix = snr_per_pixel(3.0, dv, Some(r));
            assert!(snr_pix < 0.7, "R={r}: expected per-pixel S/N < 0.7, got {snr_pix}");
            let n = sp.flux_observed.len() as f64;
            let rms =
                (sp.flux_observed.iter().map(|f| (f - 1.0).powi(2)).sum::<f64>() / n).sqrt();
            let got = (C_KMS / r / dv).sqrt() / rms;
            assert!((got / want - 1.0).abs() < 0.15, "R={r}: S/N_res {got:.2} vs {want:.2}");
            let err_pix = sp.flux_err[0];
            let want_err = 1.0 / snr_pix;
            assert!((err_pix / want_err - 1.0).abs() < 1e-9, "R={r}: err {err_pix} vs {want_err}");
        }
    }

    #[test]
    fn test_photon_noise_delivers_requested_continuum_snr() {
        // S/N is the continuum flux over its noise (SynthesisConfig::snr): at F = 1 the error
        // must be exactly 1/snr, not sqrt(1 + 0.15^2)/snr (1.1% low S/N before this fix).
        let snr = 25.0;
        let n = 200_000;
        let (noisy, errs) = apply_photon_noise(&vec![1.0; n], snr, 7);
        assert!(errs.iter().all(|e| (e * snr - 1.0).abs() < 1e-12));
        let rms = (noisy.iter().map(|f| (f - 1.0).powi(2)).sum::<f64>() / n as f64).sqrt();
        // Sampling error of an RMS over n draws is 1/sqrt(2n) = 0.16%.
        assert!((rms * snr - 1.0).abs() < 0.01, "measured S/N {:.3}", 1.0 / rms);
        // Saturated pixels keep the background floor, scaled by the same normalisation.
        let (_, e0) = apply_photon_noise(&[0.0], snr, 7);
        assert!((e0[0] - 0.15 / (1.0_f64 + 0.15 * 0.15).sqrt() / snr).abs() < 1e-15);
    }

    #[test]
    fn test_reported_errors_match_scatter_inside_absorption() {
        // sigma depends on F, so chi2 against the noiseless profile must be ~1 everywhere,
        // including the saturated trough, not only on the continuum.
        let n = 200_000;
        let lsf: Vec<f64> = (0..n).map(|i| i as f64 / (n - 1) as f64).collect();
        let (obs, err) = apply_photon_noise(&lsf, 25.0, 11);
        let chi2 = |keep: &dyn Fn(f64) -> bool| {
            let r: Vec<f64> = (0..n)
                .filter(|&i| keep(lsf[i]))
                .map(|i| ((obs[i] - lsf[i]) / err[i]).powi(2))
                .collect();
            r.iter().sum::<f64>() / r.len() as f64
        };
        assert!((chi2(&|_| true) - 1.0).abs() < 0.01);
        assert!((chi2(&|f| f < 0.3) - 1.0).abs() < 0.02);
    }

    #[test]
    fn test_pixel_wider_than_fwhm_keeps_resel_snr() {
        // R = 20000 (FWHM 15 km/s) on 601 px over 20000 km/s (dv = 33 km/s): one pixel already
        // holds a whole resolution element, so its S/N is the per-resel S/N.
        let cfg = SynthesisConfig {
            v_min_kms: -10_000.0,
            v_max_kms: 10_000.0,
            num_pixels: 601,
            resolving_power: Some(20_000.0),
            snr: Some(25.0),
            run_voigt_fit: false,
            ..SynthesisConfig::default()
        };
        let sp = synthesize_ion_spectrum(IonId::OVI, &[], &cfg);
        assert!((sp.velocity_kms[1] - sp.velocity_kms[0]) > C_KMS / 20_000.0);
        assert!((sp.flux_err[0] - 1.0 / 25.0).abs() < 1e-15, "err {}", sp.flux_err[0]);
    }

    #[test]
    fn test_snr_pixel_for_matches_the_drawn_noise() {
        // Unsanitized R and S/N: noise and the helper must both use R -> 300, S/N -> 1.
        let cfg = SynthesisConfig {
            resolving_power: Some(100.0),
            snr: Some(0.5),
            ..SynthesisConfig::default()
        };
        let sp = synthesize_ion_spectrum(IonId::OVI, &[], &cfg);
        let dv = sp.velocity_kms[1] - sp.velocity_kms[0];
        let lam = IonId::OVI.spec().lambda_a;
        let pix = cfg.snr_pixel_for(lam, dv).unwrap();
        assert!((pix - snr_per_pixel(1.0, dv, Some(300.0))).abs() < 1e-15);
        assert!((sp.flux_err[0] * pix - 1.0).abs() < 1e-12);
        for snr in [None, Some(0.0), Some(f64::NAN)] {
            assert_eq!(SynthesisConfig { snr, ..cfg.clone() }.snr_pixel_for(lam, dv), None);
        }
    }

    #[test]
    fn test_cos_lsf_sets_the_resolution_element() {
        // With the COS LSF on and observed-frame wavelength inside G130M (O VI 1032 at z=0.2 => 1238 A),
        // R is ignored for in-band FUV lines, so it must not set the noise either.
        let cos = crate::cos_lsf::CosLsf::CosG130mLp4;
        let lam = IonId::OVI.spec().lambda_a;
        let z = 0.2;
        let lam_obs = lam * (1.0 + z);
        let fwhm = cos.fwhm_kms(lam_obs);
        let cfg = SynthesisConfig {
            resolving_power: Some(3000.0),
            lsf: Some(cos),
            redshift: z,
            snr: Some(10.0),
            ..SynthesisConfig::default()
        };
        assert_eq!(cfg.resel_resolving_power(lam), Some(C_KMS / fwhm));
        assert_eq!(cfg.resel_resolving_power(2796.4), Some(3000.0));
        let sp = synthesize_ion_spectrum(IonId::OVI, &[], &cfg);
        assert!(sp.lsf_warning.is_none());
        let want_err = 1.0 / (10.0 * (2.0 / fwhm).sqrt());
        let got = sp.flux_err[0];
        assert!((got / want_err - 1.0).abs() < 1e-9, "{got} vs {want_err}");
    }

    #[test]
    fn test_voigt_fitter_uses_tabulated_cos_lsf_for_ovi_and_lya() {
        // Issue #446: synthesize HST/COS G130M O VI 1032 and H I Ly-alpha 1216 absorption profiles
        // with tabulated CosLsf::CosG130mLp4 and verify that:
        //   1. fit_voigt_components_with_lsf recovers (log10_N, b, v0) accurately with tight chi2_red
        //      for both Mode 1 (resolving_power = None) and Mode 2 (resolving_power = Some(20_000)),
        //      and produces identical model_flux matching CosLsf::convolve to machine precision.
        //   2. Fitting the exact same COS-convolved spectrum with a mismatched Gaussian LSF
        //      (R = 20_000) or no LSF inflates Doppler b and degrades reduced_chi2 significantly.
        //   3. synthesize_ion_spectrum with cfg.lsf = Some(CosG130mLp4) and run_voigt_fit = true
        //      automatically wires CosLsf into the fitter (and falls back to Gaussian for non-FUV).
        let cos = crate::cos_lsf::CosLsf::CosG130mLp4;
        let n = 301usize;
        let v_grid: Vec<f64> = (0..n).map(|i| -300.0 + 2.0 * (i as f64)).collect();
        let dv = 2.0;

        let cases = [
            // z=0.2 shifts O VI 1031.93 A to 1238.31 A (inside G130M LP4: 1134 - 1430 A).
            (IonId::OVI, 0.2_f64, VoigtComponent { log10_n_cm2: 14.35, b_kms: 18.0, v_center_kms: 15.0 }),
            // z=0.0 keeps H I Ly-alpha 1215.67 A inside G130M LP4.
            (IonId::HI, 0.0_f64, VoigtComponent { log10_n_cm2: 13.75, b_kms: 22.0, v_center_kms: -20.0 }),
        ];

        for (ion, z, truth) in cases {
            let spec = ion.spec();
            let lam_obs = spec.lambda_a * (1.0 + z);
            let flux_true = eval_voigt_model(ion, &v_grid, std::slice::from_ref(&truth), None);
            let flux_cos = cos.convolve(&flux_true, dv, lam_obs);
            let flux_err = vec![0.008; n];

            // Mode 1: cfg.lsf = Some(CosG130mLp4), resolving_power = None
            let fit_mode1 = fit_voigt_components_with_lsf_at_z(
                ion,
                &v_grid,
                &flux_cos,
                &flux_err,
                None,
                Some(cos),
                z,
                4,
            );
            // Mode 2: cfg.lsf = Some(CosG130mLp4), resolving_power = Some(20_000.0)
            let fit_mode2 = fit_voigt_components_with_lsf_at_z(
                ion,
                &v_grid,
                &flux_cos,
                &flux_err,
                Some(20_000.0),
                Some(cos),
                z,
                4,
            );
            // Mismatched baselines: Gaussian R=20_000 and no LSF
            let fit_gauss_mismatch = fit_voigt_components(
                ion,
                &v_grid,
                &flux_cos,
                &flux_err,
                Some(20_000.0),
                4,
            );
            let fit_no_lsf = fit_voigt_components(ion, &v_grid, &flux_cos, &flux_err, None, 4);

            assert_eq!(fit_mode1.components.len(), 1, "{ion:?} mode1 component count");
            assert_eq!(fit_mode2.components.len(), 1, "{ion:?} mode2 component count");
            // Mode 1 and Mode 2 must be identical because CosLsf replaces Gaussian R for in-band lines
            assert!(
                (fit_mode1.reduced_chi2 - fit_mode2.reduced_chi2).abs() < 1e-12,
                "{ion:?}: mode1 chi2 ({}) != mode2 chi2 ({})",
                fit_mode1.reduced_chi2,
                fit_mode2.reduced_chi2
            );

            // Model flux inside the fitter must match padded CosLsf::convolve to machine precision
            let plan_ref = LsfPlan::build(n, dv, lam_obs, None, Some(cos));
            let v_pad = build_padded_vel_grid(&v_grid, dv, plan_ref.pad_radius());
            let fitted_true = eval_voigt_model(ion, &v_pad, &fit_mode1.components, None);
            let mut expected_model = vec![0.0_f64; n];
            plan_ref.convolve_padded_into(&fitted_true, &mut expected_model);
            let max_model_diff = fit_mode1
                .model_flux
                .iter()
                .zip(expected_model.iter())
                .map(|(a, b)| (a - b).abs())
                .fold(0.0_f64, f64::max);
            assert!(
                max_model_diff < 1e-12,
                "{ion:?}: COS fitter model_flux max_diff={max_model_diff:.3e} >= 1e-12"
            );

            let c = &fit_mode1.components[0];
            assert!(
                (c.log10_n_cm2 - truth.log10_n_cm2).abs() < 0.04,
                "{ion:?}: logN={:.3} vs truth {:.3}",
                c.log10_n_cm2,
                truth.log10_n_cm2
            );
            assert!(
                (c.b_kms - truth.b_kms).abs() < 1.2,
                "{ion:?}: b={:.2} vs truth {:.2}",
                c.b_kms,
                truth.b_kms
            );
            assert!(
                (c.v_center_kms - truth.v_center_kms).abs() < 1.0,
                "{ion:?}: v0={:.2} vs truth {:.2}",
                c.v_center_kms,
                truth.v_center_kms
            );
            assert!(
                fit_mode1.reduced_chi2 < 0.05,
                "{ion:?}: noiseless COS fit reduced_chi2={:.4} too high",
                fit_mode1.reduced_chi2
            );
            assert!(
                fit_mode1.reduced_chi2 * 5.0 < fit_gauss_mismatch.reduced_chi2,
                "{ion:?}: COS fit chi2 ({:.4}) must be >5x tighter than Gaussian mismatch ({:.4})",
                fit_mode1.reduced_chi2,
                fit_gauss_mismatch.reduced_chi2
            );
            assert!(
                fit_mode1.reduced_chi2 * 10.0 < fit_no_lsf.reduced_chi2,
                "{ion:?}: COS fit chi2 ({:.4}) must be >10x tighter than no-LSF ({:.4})",
                fit_mode1.reduced_chi2,
                fit_no_lsf.reduced_chi2
            );
            let b_err_cos = (c.b_kms - truth.b_kms).abs();
            let b_err_gauss = (fit_gauss_mismatch.components[0].b_kms - truth.b_kms).abs();
            assert!(
                b_err_cos < b_err_gauss,
                "{ion:?}: COS b error ({b_err_cos:.2}) must beat Gaussian mismatch ({b_err_gauss:.2})"
            );
        }

        // End-to-end synthesize_ion_spectrum wiring check:
        // Build a single uniform gas cell producing an optically intermediate O VI absorber.
        let mut sample = single_ion_cell(IonId::OVI, 10.0_f64.powf(14.35), 1.0);
        sample.temp_k = 2.8e5;
        sample.v_los_kms = 12.0;
        let z_ovi = 0.2;
        let cfg = SynthesisConfig {
            v_min_kms: -300.0,
            v_max_kms: 300.0,
            num_pixels: 301,
            b_turb_kms: 5.0,
            resolving_power: None,
            lsf: Some(cos),
            redshift: z_ovi,
            snr: None,
            run_voigt_fit: true,
            ..SynthesisConfig::default()
        };
        let sp = synthesize_ion_spectrum(IonId::OVI, &[sample], &cfg);
        assert!(sp.lsf_warning.is_none());
        let fit = sp.voigt_fit.as_ref().expect("voigt_fit must be present");
        let lam_obs_sp = sp.lambda_a * (1.0 + z_ovi);
        let plan_ref = LsfPlan::build(sp.velocity_kms.len(), 2.0, lam_obs_sp, None, Some(cos));
        let v_pad = build_padded_vel_grid(&sp.velocity_kms, 2.0, plan_ref.pad_radius());
        let fitted_true = eval_voigt_model(IonId::OVI, &v_pad, &fit.components, None);
        let mut expected_cos = vec![0.0_f64; sp.velocity_kms.len()];
        plan_ref.convolve_padded_into(&fitted_true, &mut expected_cos);
        let max_diff = fit
            .model_flux
            .iter()
            .zip(expected_cos.iter())
            .map(|(a, b)| (a - b).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_diff < 1e-12,
            "synthesize_ion_spectrum O VI voigt_fit must use CosLsf (max_diff={max_diff:.3e})"
        );
        assert!(
            fit.reduced_chi2 < 0.05,
            "synthesize_ion_spectrum O VI COS voigt_fit reduced_chi2={:.4}",
            fit.reduced_chi2
        );

        // Non-FUV line (Mg II 2796 A): CosLsf::covers is false -> falls back to Gaussian R.
        let mg_truth = VoigtComponent { log10_n_cm2: 13.0, b_kms: 15.0, v_center_kms: 0.0 };
        let mg_gauss = eval_voigt_model(IonId::MgII, &v_grid, &[mg_truth], Some(20_000.0));
        let mg_err = vec![0.01; n];
        let mg_with_cos = fit_voigt_components_with_lsf(
            IonId::MgII,
            &v_grid,
            &mg_gauss,
            &mg_err,
            Some(20_000.0),
            Some(cos),
            4,
        );
        let mg_plain = fit_voigt_components(
            IonId::MgII,
            &v_grid,
            &mg_gauss,
            &mg_err,
            Some(20_000.0),
            4,
        );
        assert!(
            (mg_with_cos.reduced_chi2 - mg_plain.reduced_chi2).abs() < 1e-12,
            "Mg II (non-FUV) must ignore CosLsf and fall back to Gaussian R"
        );
    }

    #[test]
    fn test_faddeeva_voigt_h_gh8_and_goertzel_equivalence() {
        // Standalone reference complex-Horner 40-term Weideman evaluator
        let ref_weideman_horner = |a_in: f64, u_in: f64| -> f64 {
            let a = a_in.abs();
            let u = u_in.abs();
            if a == 0.0 {
                return (-u * u).exp();
            }
            let tbl = weideman_table();
            let l = tbl.l_param;
            let dr = l + a;
            let di = -u;
            let denom = dr * dr + di * di;
            let inv_d_re = dr / denom;
            let inv_d_im = -di / denom;
            let nr = l - a;
            let ni = u;
            let zr = nr * inv_d_re - ni * inv_d_im;
            let zi = nr * inv_d_im + ni * inv_d_re;
            let mut pr = 0.0_f64;
            let mut pi = 0.0_f64;
            for &c in &tbl.coeffs_desc {
                let next_r = pr * zr - pi * zi + c;
                let next_i = pr * zi + pi * zr;
                pr = next_r;
                pi = next_i;
            }
            let inv_d2_re = inv_d_re * inv_d_re - inv_d_im * inv_d_im;
            let inv_d2_im = 2.0 * inv_d_re * inv_d_im;
            let term1_re = 2.0 * (pr * inv_d2_re - pi * inv_d2_im);
            let term2_re = (1.0 / PI.sqrt()) * inv_d_re;
            (term1_re + term2_re).max(0.0)
        };

        let a_vals = [
            0.0, 1e-6, 1e-4, 1e-2, 0.1, 0.5, 1.0, 5.0, 9.99, 10.0, 10.01, 25.0, 100.0, -0.5,
        ];
        let u_vals = [
            0.0, 0.1, 0.5, 1.0, 3.0, 8.0, 9.99, 10.0, 10.01, 20.0, 100.0, 1000.0, -3.5, -25.0,
        ];

        let mut max_abs_err = 0.0_f64;
        let mut max_rel_err = 0.0_f64;
        for &a in &a_vals {
            for &u in &u_vals {
                let got = faddeeva_voigt_h(a, u);
                let expected = ref_weideman_horner(a, u);
                let abs_err = (got - expected).abs();
                max_abs_err = max_abs_err.max(abs_err);
                assert!(
                    abs_err < 1e-12,
                    "faddeeva_voigt_h({a}, {u}) abs_err={abs_err:.3e} (got={got:.15e}, ref={expected:.15e})"
                );
                if expected >= 1e-6 {
                    let rel_err = abs_err / expected;
                    max_rel_err = max_rel_err.max(rel_err);
                    assert!(
                        rel_err < 1e-11,
                        "faddeeva_voigt_h({a}, {u}) rel_err={rel_err:.3e} (got={got:.15e}, ref={expected:.15e})"
                    );
                }
            }
            // Verify scalar faddeeva_voigt_h matches 4-wide voigt_profile_batch4 to < 1e-14
            let batch = voigt_profile_batch4([0.2, 5.0, 10.5, 50.0], a);
            for (k, &x) in [0.2, 5.0, 10.5, 50.0].iter().enumerate() {
                let s = faddeeva_voigt_h(a, x);
                assert!(
                    (s - batch[k]).abs() < 1e-14,
                    "scalar vs batch4 mismatch at a={a}, x={x}: {s} vs {}",
                    batch[k]
                );
            }
        }
        assert!(max_abs_err < 1e-12);
        assert!(max_rel_err < 1e-11);
    }

    #[test]
    fn test_faddeeva_voigt_h_large_argument_no_overflow() {
        // Regime 1: |z| >= 1.34e77 (r2 > 1e150, finite r2, where GH8 d_k^2 would overflow to Inf)
        for &(a, u) in &[(1.0, 1.0e80), (1.0e80, 1.0), (1.0e80, 1.0e80), (1.0, 1.0e120)] {
            let got = faddeeva_voigt_h(a, u);
            let expected = INV_SQRT_PI * a / (a * a + u * u);
            assert!(
                got.is_finite() && got >= 0.0,
                "faddeeva_voigt_h({a:.3e}, {u:.3e}) not finite/non-negative: {got}"
            );
            let rel_err = (got - expected).abs() / expected.max(f64::MIN_POSITIVE);
            assert!(
                rel_err < 1.0e-14,
                "faddeeva_voigt_h({a:.3e}, {u:.3e}) asymptotic mismatch: got={got:.15e}, exp={expected:.15e}"
            );
        }

        // Regime 2: |z| >= 1.34e154 (u^2 + a^2 overflows to Inf) — must return finite value, never NaN
        for &(a, u) in &[
            (1.0, 1.0e160),
            (1.0e160, 1.0),
            (1.0e200, 1.0e200),
            (1.0e300, 1.0e300),
            (1.0, f64::MAX / 2.0),
        ] {
            let got = faddeeva_voigt_h(a, u);
            assert!(
                got.is_finite() && got >= 0.0,
                "faddeeva_voigt_h({a:.3e}, {u:.3e}) overflowed to non-finite: {got}"
            );
        }
        // Rescaled asymptotic accuracy at (1e200, 1e200)
        let diag = faddeeva_voigt_h(1.0e200, 1.0e200);
        let diag_exp = (INV_SQRT_PI / 2.0) / 1.0e200;
        assert!((diag - diag_exp).abs() / diag_exp < 1.0e-14);

        // Continuity across the r2 = 1e150 GH8 -> asymptotic handoff
        let below = faddeeva_voigt_h(1.0, 0.999e75);
        let above = faddeeva_voigt_h(1.0, 1.001e75);
        assert!(below.is_finite() && above.is_finite() && below > 0.0 && above > 0.0);
        assert!((below / above - (1.001_f64 / 0.999_f64).powi(2)).abs() < 1.0e-12);

        // Non-finite inputs: Inf -> 0.0; NaN matches existing Weideman `.max(0.0)` clamping -> 0.0
        assert_eq!(faddeeva_voigt_h(1.0, f64::INFINITY), 0.0);
        assert_eq!(faddeeva_voigt_h(f64::INFINITY, 1.0), 0.0);
        assert_eq!(faddeeva_voigt_h(f64::NAN, 1.0), 0.0);
        assert_eq!(faddeeva_voigt_h(1.0, f64::NAN), 0.0);
    }

    #[test]
    fn test_ion_lines_and_cell_tau_evaluator_skip_non_finite_cells() {
        let ion = IonId::OVI;
        let mut good_dens = [0.0_f64; crate::ionization::NUM_IONS];
        good_dens[ion.index()] = 1e-7;
        let good_cell = RayCellSample {
            s_kpc: 10.0,
            dl_kpc: 2.0,
            v_los_kms: 15.0,
            nh_cm3: 1e-4,
            temp_k: 3.0e5,
            z_zsun: 0.3,
            cell_index: 0,
            ion_densities: good_dens,
        };

        let mut bad_cells = Vec::new();
        for bad_n in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -1.0] {
            let mut c = good_cell.clone();
            c.ion_densities[ion.index()] = bad_n;
            bad_cells.push(c);
        }
        for bad_dl in [f64::NAN, f64::INFINITY, 0.0, -2.0] {
            let mut c = good_cell.clone();
            c.dl_kpc = bad_dl;
            bad_cells.push(c);
        }
        for bad_v in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut c = good_cell.clone();
            c.v_los_kms = bad_v;
            bad_cells.push(c);
        }
        for bad_t in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let mut c = good_cell.clone();
            c.temp_k = bad_t;
            bad_cells.push(c);
        }

        let cfg = SynthesisConfig {
            num_pixels: 101,
            v_min_kms: -200.0,
            v_max_kms: 200.0,
            snr: None,
            run_voigt_fit: false,
            ..Default::default()
        };

        let mut mixed = vec![good_cell.clone()];
        mixed.extend(bad_cells.clone());
        let spec_clean = synthesize_ion_spectrum(ion, std::slice::from_ref(&good_cell), &cfg);
        let spec_mixed = synthesize_ion_spectrum(ion, &mixed, &cfg);

        assert!(spec_mixed.tau.iter().all(|t| t.is_finite()));
        assert!(spec_mixed.flux_true.iter().all(|f| f.is_finite()));
        assert!((spec_mixed.log10_n_cm2 - spec_clean.log10_n_cm2).abs() < 1e-12);
        for (a, b) in spec_mixed.tau.iter().zip(&spec_clean.tau) {
            assert!((a - b).abs() < 1e-12);
        }

        let mut eval = CellTauEvaluator::new(ion, &mixed, &cfg, -200.0, 200.0);
        let mut out_tau = vec![0.0_f64; eval.pix.len()];
        assert!(eval.eval_cell_into(&good_cell, &mut out_tau));
        assert!(out_tau.iter().all(|t| t.is_finite()));
        for bad in &bad_cells {
            assert!(
                !eval.eval_cell_into(bad, &mut out_tau),
                "expected CellTauEvaluator to skip corrupted cell"
            );
        }
    }

    #[test]
    fn test_convolve_lsf_guards_non_finite_and_non_positive_params() {
        let flux = vec![1.0, 0.8, 0.4, 0.8, 1.0];
        for bad_dv in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -2.0] {
            assert_eq!(convolve_lsf(&flux, bad_dv, 20_000.0), flux);
        }
        for bad_r in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, 0.0, -1000.0] {
            assert_eq!(convolve_lsf(&flux, 2.0, bad_r), flux);
        }
    }

    #[test]
    fn test_fit_voigt_components_with_lsf_handles_mismatched_and_non_finite_inputs() {
        // 1. Mismatched slice lengths (shorter flux_obs / flux_err than v_grid) must not panic
        let v_long: Vec<f64> = (-30..=30).map(|i| i as f64 * 4.0).collect();
        let flux_short = vec![1.0, 1.0, 0.9, 0.4, 0.2, 0.4, 0.9, 1.0, 1.0];
        let err_short = vec![0.02; 7];
        let res = fit_voigt_components_with_lsf(
            IonId::OVI,
            &v_long,
            &flux_short,
            &err_short,
            Some(20_000.0),
            None,
            2,
        );
        assert_eq!(res.model_flux.len(), 7);
        assert!(res.reduced_chi2.is_finite());

        // 2. NaN endpoints in v_grid and NaN in flux_obs/flux_err must not panic or produce NaN
        let mut v_nan = vec![-100.0, -80.0, -60.0, -40.0, -20.0, 0.0, 20.0, 40.0, 60.0, 80.0, 100.0];
        v_nan[0] = f64::NAN;
        v_nan[10] = f64::NAN;
        let mut flux_nan = vec![1.0, 1.0, 0.95, 0.7, 0.4, 0.25, 0.4, 0.7, 0.95, 1.0, 1.0];
        flux_nan[1] = f64::NAN;
        let mut err_nan = vec![0.02; 11];
        err_nan[2] = f64::NAN;
        let res_nan = fit_voigt_components_with_lsf(
            IonId::OVI,
            &v_nan,
            &flux_nan,
            &err_nan,
            Some(20_000.0),
            None,
            2,
        );
        assert!(res_nan.reduced_chi2.is_finite());
        assert!(res_nan.model_flux.iter().all(|f| f.is_finite()));

        // 3. All-NaN v_grid returns cleanly with empty components
        let all_nan = vec![f64::NAN; 11];
        let res_all_nan = fit_voigt_components_with_lsf(
            IonId::OVI,
            &all_nan,
            &flux_nan,
            &err_nan,
            None,
            None,
            2,
        );
        assert!(res_all_nan.components.is_empty());
        assert!(res_all_nan.reduced_chi2.is_finite());

        // 4. Reduced chi-square DOF counts only finite v_grid pixels (not NaN entries)
        let mut v_many_nan: Vec<f64> = (-5..=5).map(|i| i as f64 * 20.0).collect();
        let mut f_many_nan = vec![0.9; v_many_nan.len()]; // flat offset from continuum=1.0 -> non-zero chi2
        let mut e_many_nan = vec![0.1; v_many_nan.len()];
        let res_clean = fit_voigt_components_with_lsf(
            IonId::OVI,
            &v_many_nan,
            &f_many_nan,
            &e_many_nan,
            None,
            None,
            0,
        );
        // Append 100 NaN velocity pixels: reduced_chi2 must remain identical
        v_many_nan.extend(std::iter::repeat_n(f64::NAN, 100));
        f_many_nan.extend(std::iter::repeat_n(0.9, 100));
        e_many_nan.extend(std::iter::repeat_n(0.1, 100));
        let res_padded = fit_voigt_components_with_lsf(
            IonId::OVI,
            &v_many_nan,
            &f_many_nan,
            &e_many_nan,
            None,
            None,
            0,
        );
        assert!(
            (res_padded.reduced_chi2 - res_clean.reduced_chi2).abs() < 1e-12,
            "reduced_chi2 was diluted by NaN pixels: padded={} vs clean={}",
            res_padded.reduced_chi2,
            res_clean.reduced_chi2
        );
    }

    #[test]
    fn test_voigt_12b_window_skips_cells_left_of_v_min() {
        let ion = IonId::OVI;
        let mut cell = RayCellSample {
            cell_index: 0,
            s_kpc: 1.0,
            dl_kpc: 1.0,
            nh_cm3: 1e-4,
            temp_k: 3e5,
            z_zsun: 0.3,
            v_los_kms: -1200.0, // far left of v_min_kms = -200.0 (12*b ~ 212 km/s -> v0 + 12b ~ -988)
            ion_densities: [0.0; 16],
        };
        cell.ion_densities[ion.index()] = 1e-8; // weak line: use_full == false

        let cfg = SynthesisConfig {
            num_pixels: 101,
            v_min_kms: -200.0,
            v_max_kms: 200.0,
            snr: None,
            resolving_power: None,
            run_voigt_fit: false,
            ..Default::default()
        };

        let spec_simd = synthesize_ion_spectrum(ion, std::slice::from_ref(&cell), &cfg);
        let spec_scalar = synthesize_ion_spectrum_scalar(ion, std::slice::from_ref(&cell), &cfg);
        assert_eq!(spec_simd.tau[0], 0.0, "SIMD must skip cell left of v_min_kms");
        assert_eq!(spec_scalar.tau[0], 0.0, "scalar must skip cell left of v_min_kms");

        let mut eval = CellTauEvaluator::new(ion, std::slice::from_ref(&cell), &cfg, -200.0, 200.0);
        let mut out_tau = vec![0.0_f64; eval.pix.len()];
        assert!(
            !eval.eval_cell_into(&cell, &mut out_tau),
            "CellTauEvaluator must return false for cell completely left of v_min_kms"
        );
    }

    #[test]
    fn test_voigt_batch4_large_z_overflow_guard_matches_scalar() {
        let xs = [1.0e76_f64, 1.0e80, 1.0e155, 1.0e200];
        let a = 1.0;
        let batch = voigt_profile_batch4(xs, a);
        for (k, &x) in xs.iter().enumerate() {
            let expected = faddeeva_voigt_h(a, x);
            assert!(
                batch[k].is_finite(),
                "lane {k} (x={x:e}) must be finite, got {}",
                batch[k]
            );
            assert_eq!(
                batch[k], expected,
                "lane {k} (x={x:e}) diverged from scalar: batch={} vs scalar={}",
                batch[k], expected
            );
        }
        // For x = 1e76, a = 1.0, H(x, a) ~ INV_SQRT_PI * 1e-152 > 0 (must not underflow to 0.0)
        assert!(batch[0] > 0.0 && batch[1] > 0.0);

        // Also test huge damping parameter a = 1e160
        let xs_large_a = [0.0, 10.0, 1.0e80, 1.0e160];
        let batch_a = voigt_profile_batch4(xs_large_a, 1.0e160);
        for (k, &x) in xs_large_a.iter().enumerate() {
            let expected = faddeeva_voigt_h(1.0e160, x);
            assert!(batch_a[k].is_finite() && batch_a[k] > 0.0);
            assert_eq!(batch_a[k], expected);
        }
    }

    #[test]
    fn test_lsf_plan_coarse_matches_convolve_lsf_parity() {
        let n = 1024usize;
        let dv = 2.0;
        let r = 1500.0; // sigma_pix ~ 42.4 > MAX_LSF_PIXELS_PER_SIGMA (32)
        let flux: Vec<f64> = (0..n)
            .map(|i| {
                let x = (i as f64 - 512.0) / 18.0;
                1.0 - 0.75 * (-0.5 * x * x).exp()
            })
            .collect();
        let plan = LsfPlan::build(n, dv, 1215.67, Some(r), None);
        assert!(
            matches!(plan, LsfPlan::Coarse { .. }),
            "expected LsfPlan::Coarse for R={r}, dv={dv}"
        );
        let expected = convolve_lsf(&flux, dv, r);
        let mut got = vec![0.0; n];
        plan.convolve_into(&flux, &mut got);
        for i in 0..n {
            assert!(
                (got[i] - expected[i]).abs() <= 1e-13,
                "Coarse LsfPlan mismatch at i={i}: got={} vs expected={}",
                got[i],
                expected[i]
            );
        }
    }

    #[test]
    fn test_lsf_plan_cos_direct_matches_cos_lsf_true_convolution_orientation() {
        let lsf = crate::cos_lsf::CosLsf::CosG130mLp4;
        let lam = 1260.4;
        let n = 256usize;
        let dv = 10.0; // Direct COS LSF path
        assert!(!lsf.uses_fft(n, dv, lam));

        let mut impulse = vec![1.0_f64; n];
        impulse[128] = 0.1; // Sharp asymmetric-wing-sensitive absorption spike
        let expected = lsf.convolve(&impulse, dv, lam);

        let plan = LsfPlan::build(n, dv, lam, None, Some(lsf));
        assert!(matches!(plan, LsfPlan::Direct { .. }));
        let mut got = vec![0.0_f64; n];
        plan.convolve_into(&impulse, &mut got);

        for i in 0..n {
            assert!(
                (got[i] - expected[i]).abs() < 1e-12,
                "LsfPlan::Direct COS mismatch at i={i}: got={} vs expected={}",
                got[i],
                expected[i]
            );
        }
    }

    #[test]
    fn test_batch23_voigt_oversampled_synthesis_and_kinematics_parity() {
        // Verify fused k > 1 box-averaging + EW integration + kinematics against an unfused
        // reference evaluation on the fine grid, plus k == 1 and empty-sample edge cases.
        let cfg_over = SynthesisConfig {
            v_min_kms: -400.0,
            v_max_kms: 400.0,
            num_pixels: 81, // 10 km/s pixels -> forces k > 1 for narrow MgII
            b_turb_kms: 2.0,
            resolving_power: None,
            snr: None,
            ..SynthesisConfig::default()
        };
        let mut s1 = single_cell(&[IonId::MgII], 13.1, -37.5);
        s1[0].temp_k = 1500.0;
        let mut s2 = single_cell(&[IonId::MgII], 12.6, 52.3);
        s2[0].temp_k = 4000.0;
        let samples = vec![s1[0].clone(), s2[0].clone()];

        let k = oversample_factor(IonId::MgII, &samples, &cfg_over);
        assert!(k > 1, "expected oversampling k > 1, got {k}");

        let got = synthesize_ion_spectrum(IonId::MgII, &samples, &cfg_over);
        let got_scalar = synthesize_ion_spectrum_scalar(IonId::MgII, &samples, &cfg_over);

        // Reference: synthesize directly on the fine grid (k_fixed = 1, n_fine pixels) and box-average.
        let n_pix = cfg_over.num_pixels;
        let n_fine = (n_pix - 1) * k + 1;
        let half_k = (k - 1) / 2;
        let cfg_fine = SynthesisConfig {
            num_pixels: n_fine,
            ..cfg_over.clone()
        };
        let fine = synthesize_ion_spectrum_with_k(IonId::MgII, &samples, &cfg_fine, 1);

        assert!(
            (got.ew_angstrom - fine.ew_angstrom).abs() <= 1e-13 * fine.ew_angstrom.max(1.0),
            "EW parity mismatch: got={} vs fine={}",
            got.ew_angstrom,
            fine.ew_angstrom
        );
        for i in 0..n_pix {
            let lo = (i * k).saturating_sub(half_k);
            let hi = (i * k + half_k).min(n_fine - 1);
            let ref_tau = fine.tau[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64;
            let ref_flux = fine.flux_true[lo..=hi].iter().sum::<f64>() / (hi - lo + 1) as f64;
            assert!(
                (got.tau[i] - ref_tau).abs() <= 1e-13 * ref_tau.max(1.0),
                "tau[{i}] mismatch: got={} vs ref={ref_tau}",
                got.tau[i]
            );
            assert!(
                (got.flux_true[i] - ref_flux).abs() <= 1e-13,
                "flux_true[{i}] mismatch: got={} vs ref={ref_flux}",
                got.flux_true[i]
            );
            assert!(
                (got.tau[i] - got_scalar.tau[i]).abs() <= 1e-11 * got_scalar.tau[i].max(1.0),
                "SIMD vs scalar tau[{i}] mismatch"
            );
        }

        // Verify compute_kinematics parity against kinematics.rs on LSF-convolved flux
        let spec_ovi = IonId::OVI.spec();
        let kin_ref = crate::kinematics::compute_kinematics(
            &got.velocity_kms,
            &got.flux_lsf,
            spec_ovi.lambda_a,
            spec_ovi.f_osc,
            100.0,
        );
        assert!((got.v_centroid_kms - kin_ref.v_centroid_kms).abs() <= 1e-6);
        assert!((got.dv90_kms - kin_ref.dv90_kms).abs() <= 1e-6);

        // Empty-line fast path must return exact continuum
        let empty = synthesize_ion_spectrum(IonId::OVI, &[], &cfg_over);
        assert_eq!(empty.ew_angstrom, 0.0);
        assert!(empty.tau.iter().all(|&t| t == 0.0));
        assert!(empty.flux_true.iter().all(|&f| f == 1.0));
    }

    #[test]
    fn test_batch23_gaussian_lsf_symmetry_and_coarse_scratch_parity() {
        // Symmetric kernel builder must match the full -radius..=radius reference to <= 1e-15
        for &(n, sigma) in &[(64usize, 1.7_f64), (257, 8.35), (1024, 31.9)] {
            let (k_fast, r_fast) = build_gaussian_lsf_kernel(n, sigma);
            let r_ref = ((4.0 * sigma).ceil() as usize).clamp(1, n / 2);
            assert_eq!(r_fast, r_ref);
            let mut k_ref = Vec::with_capacity(2 * r_ref + 1);
            let mut sum = 0.0;
            for k in -(r_ref as isize)..=(r_ref as isize) {
                let x = (k as f64) / sigma;
                let w = (-0.5 * x * x).exp();
                k_ref.push(w);
                sum += w;
            }
            for w in &mut k_ref {
                *w /= sum;
            }
            for (i, (&a, &b)) in k_fast.iter().zip(&k_ref).enumerate() {
                assert!(
                    (a - b).abs() <= 1e-15,
                    "kernel[{i}] mismatch for n={n}, sigma={sigma}: {a} vs {b}"
                );
            }
        }

        // Coarse convolve_lsf path (sigma_pix > MAX_LSF_PIXELS_PER_SIGMA) must match LsfPlan::Coarse
        let n = 512usize;
        let dv = 1.5;
        let r = 1_000.0;
        let flux: Vec<f64> = (0..n)
            .map(|i| {
                let v = (i as f64 - 256.0) * dv;
                1.0 - 0.7 * (-0.5 * (v / 28.0).powi(2)).exp()
            })
            .collect();
        let out_direct_call = convolve_lsf(&flux, dv, r);
        let plan = LsfPlan::build(n, dv, 1215.67, Some(r), None);
        assert!(matches!(plan, LsfPlan::Coarse { .. }));
        let mut out_plan = vec![0.0_f64; n];
        plan.convolve_into(&flux, &mut out_plan);
        for i in 0..n {
            assert!(
                (out_direct_call[i] - out_plan[i]).abs() <= 1e-14,
                "coarse convolve_lsf mismatch at {i}: {} vs {}",
                out_direct_call[i],
                out_plan[i]
            );
        }
    }

    #[test]
    fn wave112b_voigt_golden_parity() {
        // 1. Parallel Rayon first-partial adoption (>64 cells * n_fine >= 131_072) + k > 1 inv_k parity
        let mut cells = Vec::with_capacity(80);
        for idx in 0..80usize {
            let v0 = -280.0 + (idx as f64) * 7.1;
            let mut c = single_cell(&[IonId::MgII, IonId::OVI], 12.4 + 0.01 * (idx % 5) as f64, v0);
            c[0].temp_k = 2_500.0 + 300.0 * (idx % 7) as f64;
            cells.push(c.pop().unwrap());
        }
        let cfg_par = SynthesisConfig {
            v_min_kms: -450.0,
            v_max_kms: 450.0,
            num_pixels: 451, // 2 km/s pixels -> k >= 5 -> n_fine >= 2251 -> 80 * 2251 = 180,080 >= 131,072
            b_turb_kms: 1.5,
            resolving_power: Some(25_000.0),
            snr: Some(35.0),
            noise_seed: 2026112,
            run_voigt_fit: false,
            ..SynthesisConfig::default()
        };
        let simd_spec = synthesize_ion_spectrum(IonId::MgII, &cells, &cfg_par);
        let scalar_spec = synthesize_ion_spectrum_scalar(IonId::MgII, &cells, &cfg_par);
        assert!(
            (simd_spec.ew_angstrom - scalar_spec.ew_angstrom).abs()
                <= 1e-11 * scalar_spec.ew_angstrom.max(1.0)
        );
        for (&tb, &ts) in simd_spec.tau.iter().zip(scalar_spec.tau.iter()) {
            assert!((tb - ts).abs() <= 1e-10 * ts.max(1.0));
        }

        // Verify CellTauEvaluator sum over all cells matches spectrum tau on k > 1 grid
        let cfg_no_lsf = SynthesisConfig {
            resolving_power: None,
            snr: None,
            ..cfg_par.clone()
        };
        let full_no_lsf = synthesize_ion_spectrum(IonId::MgII, &cells, &cfg_no_lsf);
        let mut eval = CellTauEvaluator::new(IonId::MgII, &cells, &cfg_no_lsf, -200.0, 200.0);
        let pix_indices = eval.pix.clone();
        let mut cell_sum = vec![0.0_f64; pix_indices.len()];
        let mut cell_buf = vec![0.0_f64; pix_indices.len()];
        for cell in &cells {
            if eval.eval_cell_into(cell, &mut cell_buf) {
                for (acc, &val) in cell_sum.iter_mut().zip(cell_buf.iter()) {
                    *acc += val;
                }
            }
        }
        for (j, &p) in pix_indices.iter().enumerate() {
            assert!(
                (cell_sum[j] - full_no_lsf.tau[p]).abs() <= 1e-12 * full_no_lsf.tau[p].max(1.0),
                "CellTauEvaluator mismatch at pixel {p}: {} vs {}",
                cell_sum[j],
                full_no_lsf.tau[p]
            );
        }

        // 2. LsfPlan::Coarse precomputed bins + inv_step bit-exact parity against convolve_lsf
        let n_grid = 640usize;
        let dv_grid = 1.2;
        let r_low = 900.0;
        let test_flux: Vec<f64> = (0..n_grid)
            .map(|i| {
                let v = (i as f64 - 320.0) * dv_grid;
                1.0 - 0.65 * (-0.5 * (v / 22.0).powi(2)).exp()
            })
            .collect();
        let expected_coarse = convolve_lsf(&test_flux, dv_grid, r_low);
        let plan_coarse = LsfPlan::build(n_grid, dv_grid, 1548.20, Some(r_low), None);
        assert!(matches!(plan_coarse, LsfPlan::Coarse { .. }));
        let mut got_coarse = vec![0.0_f64; n_grid];
        plan_coarse.convolve_into(&test_flux, &mut got_coarse);
        for i in 0..n_grid {
            assert_eq!(got_coarse[i].to_bits(), expected_coarse[i].to_bits());
        }

        // 3. 5-slot stack ring tau_app + 1/2/3-component Voigt fitter recovery parity
        let v_grid: Vec<f64> = (-250..=250).map(|i| i as f64).collect();
        let err = vec![0.01; v_grid.len()];
        for truth in [
            vec![VoigtComponent {
                log10_n_cm2: 13.9,
                b_kms: 18.0,
                v_center_kms: -12.0,
            }],
            vec![
                VoigtComponent {
                    log10_n_cm2: 13.7,
                    b_kms: 15.0,
                    v_center_kms: -65.0,
                },
                VoigtComponent {
                    log10_n_cm2: 14.0,
                    b_kms: 21.0,
                    v_center_kms: 42.0,
                },
            ],
            vec![
                VoigtComponent {
                    log10_n_cm2: 13.6,
                    b_kms: 14.0,
                    v_center_kms: -95.0,
                },
                VoigtComponent {
                    log10_n_cm2: 13.9,
                    b_kms: 17.0,
                    v_center_kms: 0.0,
                },
                VoigtComponent {
                    log10_n_cm2: 13.8,
                    b_kms: 19.0,
                    v_center_kms: 92.0,
                },
            ],
        ] {
            let f_clean = eval_voigt_model(IonId::CIV, &v_grid, &truth, Some(25_000.0));
            let fit = fit_voigt_components(IonId::CIV, &v_grid, &f_clean, &err, Some(25_000.0), 5);
            assert_components_recovered(&fit, &truth, 0.03, 0.8, 0.8);
        }
    }

    #[test]
    fn r13_fit_voigt_components_descending_v_grid_parity_with_cos_g160m() {
        let v_asc: Vec<f64> = (-150..=150).map(|i| i as f64 * 2.0).collect();
        let truth = vec![VoigtComponent {
            log10_n_cm2: 14.3,
            b_kms: 15.0,
            v_center_kms: 10.0,
        }];
        let f_true = eval_voigt_model(IonId::CIV, &v_asc, &truth, None);
        let f_asc = crate::cos_lsf::CosLsf::CosG160mLp4.convolve(
            &f_true,
            2.0,
            IonId::CIV.spec().lambda_a,
        );
        let err = vec![0.01; v_asc.len()];

        let v_desc: Vec<f64> = v_asc.iter().rev().copied().collect();
        let f_desc: Vec<f64> = f_asc.iter().rev().copied().collect();

        let fit_asc = fit_voigt_components_with_lsf(
            IonId::CIV,
            &v_asc,
            &f_asc,
            &err,
            Some(18_000.0),
            Some(crate::cos_lsf::CosLsf::CosG160mLp4),
            3,
        );
        let fit_desc = fit_voigt_components_with_lsf(
            IonId::CIV,
            &v_desc,
            &f_desc,
            &err,
            Some(18_000.0),
            Some(crate::cos_lsf::CosLsf::CosG160mLp4),
            3,
        );

        assert_eq!(fit_asc.components.len(), fit_desc.components.len());
        for (a, d) in fit_asc.components.iter().zip(&fit_desc.components) {
            assert!((a.log10_n_cm2 - d.log10_n_cm2).abs() < 1e-12);
            assert!((a.b_kms - d.b_kms).abs() < 1e-12);
            assert!((a.v_center_kms - d.v_center_kms).abs() < 1e-12);
        }
        let model_desc_rev: Vec<f64> = fit_desc.model_flux.iter().rev().copied().collect();
        for (i, (&a, &d)) in fit_asc.model_flux.iter().zip(&model_desc_rev).enumerate() {
            assert!((a - d).abs() < 1e-12, "model_flux[{i}]: {a} vs {d}");
        }
    }

    #[test]
    fn r24_cross_fitter_parity_dla_narrow_weak_zero_and_endpoint_nan() {
        // 1. DLA (logN = 21.8 > 21.5) must NOT be capped at 21.5
        let v_dla: Vec<f64> = (-600..=600).map(|i| i as f64 * 8.0).collect();
        let dla_truth = vec![VoigtComponent {
            log10_n_cm2: 21.8,
            b_kms: 20.0,
            v_center_kms: 0.0,
        }];
        let f_dla = eval_voigt_model(IonId::HI, &v_dla, &dla_truth, Some(20_000.0));
        let e_dla = vec![0.02; v_dla.len()];
        let fit_dla = fit_voigt_components_with_lsf_at_z(
            IonId::HI,
            &v_dla,
            &f_dla,
            &e_dla,
            Some(20_000.0),
            None,
            0.0,
            1,
        );
        assert_eq!(fit_dla.components.len(), 1);
        assert!(
            (fit_dla.components[0].log10_n_cm2 - 21.8).abs() < 0.05,
            "DLA logN was capped or inaccurate: {}",
            fit_dla.components[0].log10_n_cm2
        );

        // 2. Narrow cold-ISM line (b = 1.8 < 3.0) must NOT be capped at 3.0
        let v_narrow: Vec<f64> = (-200..=200).map(|i| i as f64 * 0.4).collect();
        let narrow_truth = vec![VoigtComponent {
            log10_n_cm2: 12.6,
            b_kms: 1.8,
            v_center_kms: 5.0,
        }];
        let f_narrow = eval_voigt_model(IonId::MgII, &v_narrow, &narrow_truth, None);
        let e_narrow = vec![0.01; v_narrow.len()];
        let fit_narrow = fit_voigt_components_with_lsf_at_z(
            IonId::MgII,
            &v_narrow,
            &f_narrow,
            &e_narrow,
            None,
            None,
            0.0,
            2,
        );
        assert_eq!(fit_narrow.components.len(), 1);
        assert!(
            (fit_narrow.components[0].b_kms - 1.8).abs() < 0.15,
            "narrow cold-ISM b was capped or inaccurate: {}",
            fit_narrow.components[0].b_kms
        );

        // 3. Weak line (tau ~ 0.11, below old 0.12 floor) must be detected and fitted
        let v_weak: Vec<f64> = (-120..=120).map(|i| i as f64 * 2.0).collect();
        let weak_truth = vec![VoigtComponent {
            log10_n_cm2: 13.05,
            b_kms: 18.0,
            v_center_kms: -10.0,
        }];
        let f_weak = eval_voigt_model(IonId::OVI, &v_weak, &weak_truth, Some(20_000.0));
        let min_f = f_weak.iter().copied().fold(f64::INFINITY, f64::min);
        let peak_tau = -min_f.ln();
        assert!(peak_tau > 0.08 && peak_tau < 0.14, "sanity peak_tau={peak_tau}");
        let e_weak = vec![0.01; v_weak.len()];
        let fit_weak = fit_voigt_components_with_lsf_at_z(
            IonId::OVI,
            &v_weak,
            &f_weak,
            &e_weak,
            Some(20_000.0),
            None,
            0.0,
            2,
        );
        assert_eq!(fit_weak.components.len(), 1, "weak tau~0.11 line must be seeded");
        assert!((fit_weak.components[0].v_center_kms - (-10.0)).abs() < 1.0);

        // 4. max_components == 0 must return 0 components and actual continuum reduced_chi2 (not hardcoded 1.0)
        let fit_zero = fit_voigt_components_with_lsf_at_z(
            IonId::OVI,
            &v_weak,
            &f_weak,
            &e_weak,
            Some(20_000.0),
            None,
            0.0,
            0,
        );
        assert!(fit_zero.components.is_empty(), "max_components == 0 must return 0 components");
        let expected_c2: f64 = f_weak
            .iter()
            .zip(e_weak.iter())
            .map(|(&f, &e)| ((f - 1.0) / e).powi(2))
            .sum::<f64>()
            / (v_weak.len() as f64);
        assert!(
            (fit_zero.reduced_chi2 - expected_c2).abs() < 1e-10,
            "max_components == 0 reduced_chi2={} vs expected={expected_c2}",
            fit_zero.reduced_chi2
        );

        // 5. Descending grid with NaN endpoint must still detect descending order
        let v_asc: Vec<f64> = (-120..=120).map(|i| i as f64 * 2.0).collect();
        let truth_cos = vec![VoigtComponent {
            log10_n_cm2: 14.2,
            b_kms: 16.0,
            v_center_kms: 10.0,
        }];
        let f_cos_raw = eval_voigt_model(IonId::CIV, &v_asc, &truth_cos, None);
        let f_cos_asc = crate::cos_lsf::CosLsf::CosG160mLp4.convolve(
            &f_cos_raw,
            2.0,
            IonId::CIV.spec().lambda_a,
        );
        let mut v_nan_desc: Vec<f64> = v_asc.iter().rev().copied().collect();
        let f_nan_desc: Vec<f64> = f_cos_asc.iter().rev().copied().collect();
        v_nan_desc[0] = f64::NAN;
        let err_cos = vec![0.01; v_asc.len()];
        let fit_nan_desc = fit_voigt_components_with_lsf_at_z(
            IonId::CIV,
            &v_nan_desc,
            &f_nan_desc,
            &err_cos,
            Some(18_000.0),
            Some(crate::cos_lsf::CosLsf::CosG160mLp4),
            0.0,
            2,
        );
        assert_eq!(fit_nan_desc.components.len(), 1);
        assert!((fit_nan_desc.components[0].v_center_kms - 10.0).abs() < 1.5);
        assert!(fit_nan_desc.reduced_chi2.is_finite());
    }

    #[test]
    fn cos_fft_padded_lsf_plan_reuses_scratch_exact_parity() {
        let lsf = crate::cos_lsf::CosLsf::CosG130mLp4;
        let dv = 0.25_f64;
        let lambda_obs_a = 1215.67_f64;
        let n = 4096usize;
        let plan = LsfPlan::build(n, dv, lambda_obs_a, None, Some(lsf));
        assert!(
            matches!(plan, LsfPlan::CosFft { .. }),
            "expected CosFft plan for fine grid dv={dv}"
        );
        let pad = plan.pad_radius();
        let padded_len = n + 2 * pad;
        let padded_flux: Vec<f64> = (0..padded_len)
            .map(|i| {
                let x = (i as f64 - 0.5 * padded_len as f64) * dv;
                1.0 - 0.7 * (-((x / 20.0).powi(2))).exp()
            })
            .collect();

        let ref_full = lsf.convolve(&padded_flux, dv, lambda_obs_a);
        let ref_slice = &ref_full[pad..pad + n];

        let mut out1 = vec![0.0_f64; n];
        let mut out2 = vec![0.0_f64; n];
        plan.convolve_padded_into(&padded_flux, &mut out1);
        plan.convolve_padded_into(&padded_flux, &mut out2);

        assert_eq!(out1, out2, "repeated scratch-reusing calls must be bit-identical");
        for i in 0..n {
            let rel = (out1[i] - ref_slice[i]).abs() / ref_slice[i].abs().max(1e-30);
            assert!(
                rel <= 1e-12,
                "pixel {i}: got={:.15e} vs ref={:.15e} (rel={:.3e})",
                out1[i],
                ref_slice[i],
                rel
            );
        }
    }
}
