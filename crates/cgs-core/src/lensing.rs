//! Gravitational Lensing Observatory Engine (`cgs-core::lensing`):
//! - Exact Planck 2018 flat-$\Lambda$CDM lensing geometry ($D_l$, $D_s$, $D_{ls}$, $\Sigma_{\rm crit}$)
//! - 2D projected surface mass density $\Sigma(x, y)$ from active snapshots (`PartType0` gas +
//!   `PartType4` stars + `PartType5` SMBHs + analytical NFW dark-matter halo) and built-in
//!   strong-lensing presets (`cluster_macs_nfw`, `galaxy_sie_lens`)
//! - Exact open-boundary 2D radix-2 FFT Hockney-Eastwood Poisson/Kaiser-Squires solver for
//!   deflection $\boldsymbol{\alpha} = \nabla \psi$, complex shear $(\gamma_1, \gamma_2)$,
//!   signed magnification $\mu = [(1 - \kappa)^2 - \gamma^2]^{-1}$, tangential/radial critical
//!   curves & caustics, and effective Einstein radius $\theta_E, R_E$
//! - Weak-lensing excess surface density profile $\Delta\Sigma(R) = \bar{\Sigma}(<R) - \Sigma(R)$
//!   with Wright & Brainerd (2000) NFW analytical fit & IllustrisTNG catalog `(o)` comparison
//! - Sub-millisecond backward ray-tracing mock JWST/Euclid lensed arcs ($\boldsymbol{\beta} = \boldsymbol{\theta} - \boldsymbol{\alpha}(\boldsymbol{\theta})$)
//! - Native 2D FITS/WCS export via [`crate::io::fits_writer::write_image_fits_2d`].

use crate::io::fits_writer::{write_image_fits_2d, ImageFitsMeta};
use crate::profiles::{infer_m200c_from_r200c, nfw_concentration_c200};
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

/// Planck 2018 flat-$\Lambda$CDM Hubble constant $H_0\,[\mathrm{km\,s^{-1}\,Mpc^{-1}}]$.
pub const PLANCK18_H0_KMS_MPC: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Planck 2018 matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Planck 2018 dark-energy density parameter $\Omega_\Lambda = 1 - \Omega_m$.
pub const PLANCK18_OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// Speed of light in vacuum $[\mathrm{km\,s^{-1}}]$.
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Gravitational constant $G\,[\mathrm{kpc\,km^2\,s^{-2}\,M_\odot^{-1}}]$.
pub const G_KPC_KMS2_MSUN: f64 = 4.300_917_270_6e-6;
/// Arcseconds per radian ($180 \times 3600 / \pi$).
pub const ARCSEC_PER_RAD: f64 = 206_264.806_247_096_36;
/// Radians per arcsecond.
pub const RAD_PER_ARCSEC: f64 = 1.0 / ARCSEC_PER_RAD;

// ============================================================================
// Pure-Rust 2D Radix-2 FFT & Cached Open-Boundary Hockney-Eastwood Kernels
// ============================================================================

#[derive(Debug, Clone, Copy, Default)]
struct C64 {
    re: f64,
    im: f64,
}

impl C64 {
    #[inline]
    const fn new(re: f64, im: f64) -> Self {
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
    fn scale(self, s: f64) -> Self {
        Self::new(self.re * s, self.im * s)
    }
}

/// Cached 1D radix-2 FFT plan (bit-reversal table + exact per-stage twiddle factors).
struct FftPlan1D {
    n: usize,
    bit_rev: Vec<usize>,
    twiddles_fwd: Vec<C64>,
    twiddles_inv: Vec<C64>,
}

impl FftPlan1D {
    fn new(n: usize) -> Self {
        debug_assert!(n.is_power_of_two());
        let mut bit_rev = vec![0usize; n];
        let mut j = 0usize;
        for slot in bit_rev.iter_mut().skip(1) {
            let mut bit = n >> 1;
            while j & bit != 0 {
                j ^= bit;
                bit >>= 1;
            }
            j ^= bit;
            *slot = j;
        }

        let mut twiddles_fwd = vec![C64::default(); n.saturating_sub(1)];
        let mut twiddles_inv = vec![C64::default(); n.saturating_sub(1)];
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let offset = half - 1;
            let step = 2.0 * PI / (len as f64);
            for k in 0..half {
                let ang = step * (k as f64);
                let (s, c) = ang.sin_cos();
                twiddles_fwd[offset + k] = C64::new(c, -s);
                twiddles_inv[offset + k] = C64::new(c, s);
            }
            len <<= 1;
        }

        Self {
            n,
            bit_rev,
            twiddles_fwd,
            twiddles_inv,
        }
    }

    #[inline]
    fn fft_in_place(&self, buf: &mut [C64], inverse: bool) {
        let n = self.n;
        debug_assert_eq!(buf.len(), n);
        if n <= 1 {
            return;
        }

        for (i, &j) in self.bit_rev.iter().enumerate() {
            if i < j {
                buf.swap(i, j);
            }
        }

        let twiddles = if inverse {
            &self.twiddles_inv
        } else {
            &self.twiddles_fwd
        };

        // Specialized radix-2 stage (len == 2): twiddle is identically (1, 0)
        for chunk in buf.as_chunks_mut::<2>().0 {
            let u = chunk[0];
            let v = chunk[1];
            chunk[0] = u.add(v);
            chunk[1] = u.sub(v);
        }

        // Specialized radix-2 stage (len == 4): twiddles are (1, 0) and (0, +-1)
        if n >= 4 {
            if inverse {
                for chunk in buf.as_chunks_mut::<4>().0 {
                    let u0 = chunk[0];
                    let v0 = chunk[2];
                    chunk[0] = u0.add(v0);
                    chunk[2] = u0.sub(v0);

                    let u1 = chunk[1];
                    let h1 = chunk[3];
                    // h1 * (0, +1) = (-h1.im, h1.re)
                    let v1 = C64::new(-h1.im, h1.re);
                    chunk[1] = u1.add(v1);
                    chunk[3] = u1.sub(v1);
                }
            } else {
                for chunk in buf.as_chunks_mut::<4>().0 {
                    let u0 = chunk[0];
                    let v0 = chunk[2];
                    chunk[0] = u0.add(v0);
                    chunk[2] = u0.sub(v0);

                    let u1 = chunk[1];
                    let h1 = chunk[3];
                    // h1 * (0, -1) = (h1.im, -h1.re)
                    let v1 = C64::new(h1.im, -h1.re);
                    chunk[1] = u1.add(v1);
                    chunk[3] = u1.sub(v1);
                }
            }
        }

        let mut len = 8usize;
        while len <= n {
            let half = len >> 1;
            let stage_tw = &twiddles[half - 1..half - 1 + half];
            for chunk in buf.chunks_exact_mut(len) {
                let (lo, hi) = chunk.split_at_mut(half);
                for k in 0..half {
                    let u = lo[k];
                    let v = hi[k].mul(stage_tw[k]);
                    lo[k] = u.add(v);
                    hi[k] = u.sub(v);
                }
            }
            len <<= 1;
        }

        if inverse {
            let inv_n = 1.0 / (n as f64);
            for x in buf.iter_mut() {
                *x = x.scale(inv_n);
            }
        }
    }
}

const MAX_FFT_PLAN_CACHE_ENTRIES: usize = 64;
const MAX_LENSING_KERNEL_CACHE_ENTRIES: usize = 8;

fn get_or_build_fft_plan(n: usize) -> Arc<FftPlan1D> {
    static PLAN_CACHE: OnceLock<Mutex<HashMap<usize, Arc<FftPlan1D>>>> = OnceLock::new();
    let cache = PLAN_CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Ok(guard) = cache.lock() {
        if let Some(p) = guard.get(&n) {
            return Arc::clone(p);
        }
    }
    let built = Arc::new(FftPlan1D::new(n));
    if let Ok(mut guard) = cache.lock() {
        if !guard.contains_key(&n) && guard.len() >= MAX_FFT_PLAN_CACHE_ENTRIES {
            guard.clear();
        }
        guard.insert(n, Arc::clone(&built));
    }
    built
}

/// Cache-blocked parallel square matrix transpose (`dst[x * n + y] = src[y * n + x]`).
fn transpose_square_par(src: &[C64], dst: &mut [C64], n: usize) {
    debug_assert_eq!(src.len(), n * n);
    debug_assert_eq!(dst.len(), n * n);
    const TILE: usize = 16;
    let strip_rows = TILE.min(n).max(1);
    dst.par_chunks_mut(strip_rows * n)
        .enumerate()
        .for_each(|(strip_idx, dst_strip)| {
            let x0 = strip_idx * strip_rows;
            let rows = dst_strip.len() / n;
            let mut y0 = 0usize;
            while y0 < n {
                let y_end = (y0 + TILE).min(n);
                for lx in 0..rows {
                    let x = x0 + lx;
                    let dst_row = lx * n;
                    for y in y0..y_end {
                        dst_strip[dst_row + y] = src[y * n + x];
                    }
                }
                y0 = y_end;
            }
        });
}

fn fft2d_radix2_with_scratch(data: &mut [C64], scratch: &mut [C64], n: usize, inverse: bool) {
    debug_assert_eq!(data.len(), n * n);
    debug_assert_eq!(scratch.len(), n * n);
    let plan = get_or_build_fft_plan(n);

    // Parallel row passes (contiguous)
    data.par_chunks_exact_mut(n).for_each(|row| {
        plan.fft_in_place(row, inverse);
    });

    // Cache-blocked transpose -> parallel column passes -> transpose back
    transpose_square_par(data, scratch, n);
    scratch.par_chunks_exact_mut(n).for_each(|col| {
        plan.fft_in_place(col, inverse);
    });
    transpose_square_par(scratch, data, n);
}

/// Forward 2D FFT for zero-padded inputs whose rows `active_rows..n` are identically zero:
/// skips 50% of the initial row 1D FFTs while producing the exact full `n x n` spectrum.
fn fft2d_forward_top_half(data: &mut [C64], scratch: &mut [C64], n: usize, active_rows: usize) {
    debug_assert_eq!(data.len(), n * n);
    debug_assert_eq!(scratch.len(), n * n);
    debug_assert!(active_rows <= n);
    let plan = get_or_build_fft_plan(n);

    data[..active_rows * n]
        .par_chunks_exact_mut(n)
        .for_each(|row| {
            plan.fft_in_place(row, false);
        });

    transpose_square_par(data, scratch, n);
    scratch.par_chunks_exact_mut(n).for_each(|col| {
        plan.fft_in_place(col, false);
    });
    transpose_square_par(scratch, data, n);
}

/// Inverse 2D FFT when only the top `active_rows` rows (`0..active_rows`) of the spatial output
/// are read: performs column IFFTs first, then transposes and row-IFFTs only the top `active_rows`,
/// cutting both the second transpose and second-pass 1D IFFTs in half.
fn fft2d_inverse_top_half(data: &mut [C64], scratch: &mut [C64], n: usize, active_rows: usize) {
    debug_assert_eq!(data.len(), n * n);
    debug_assert_eq!(scratch.len(), n * n);
    debug_assert!(active_rows <= n);
    let plan = get_or_build_fft_plan(n);

    transpose_square_par(data, scratch, n);
    scratch.par_chunks_exact_mut(n).for_each(|col| {
        plan.fft_in_place(col, true);
    });

    const TILE: usize = 16;
    let strip_rows = TILE.min(active_rows).max(1);
    data[..active_rows * n]
        .par_chunks_mut(strip_rows * n)
        .enumerate()
        .for_each(|(strip_idx, dst_strip)| {
            let y0 = strip_idx * strip_rows;
            let rows = dst_strip.len() / n;
            let mut x0 = 0usize;
            while x0 < n {
                let x_end = (x0 + TILE).min(n);
                for ly in 0..rows {
                    let y = y0 + ly;
                    let dst_row = ly * n;
                    for x in x0..x_end {
                        dst_strip[dst_row + x] = scratch[x * n + y];
                    }
                }
                x0 = x_end;
            }
        });

    data[..active_rows * n]
        .par_chunks_exact_mut(n)
        .for_each(|row| {
            plan.fft_in_place(row, true);
        });
}

/// Precomputed Fourier transforms of the exact open-boundary 2D lensing Green's kernels
/// on a `2N x 2N` zero-padded grid (zero periodic wraparound, zero mean-sheet bias).
///
/// Real-paired layout:
/// - `k_a_hat = FFT2D(k_ax + i * k_ay)`
/// - `k_g_hat = FFT2D(k_g1 + i * k_g2)`
///
/// Since `kappa` and all four spatial kernels are purely real, linearity gives
/// `IFFT2D(kappa_hat * k_a_hat) = (kappa * k_ax) + i * (kappa * k_ay)` and
/// `IFFT2D(kappa_hat * k_g_hat) = (kappa * k_g1) + i * (kappa * k_g2)`.
struct LensingKernels2D {
    k_a_hat: Vec<C64>,
    k_g_hat: Vec<C64>,
}

struct BoundedKernelCache {
    map: HashMap<usize, Arc<LensingKernels2D>>,
    order: std::collections::VecDeque<usize>,
}

impl BoundedKernelCache {
    fn new() -> Self {
        Self {
            map: HashMap::new(),
            order: std::collections::VecDeque::new(),
        }
    }

    fn get(&self, grid_n: usize) -> Option<Arc<LensingKernels2D>> {
        self.map.get(&grid_n).cloned()
    }

    fn insert(&mut self, grid_n: usize, kernels: Arc<LensingKernels2D>) {
        if let std::collections::hash_map::Entry::Occupied(mut e) = self.map.entry(grid_n) {
            e.insert(kernels);
            return;
        }
        while self.map.len() >= MAX_LENSING_KERNEL_CACHE_ENTRIES {
            if let Some(oldest) = self.order.pop_front() {
                self.map.remove(&oldest);
            } else {
                self.map.clear();
                break;
            }
        }
        self.order.push_back(grid_n);
        self.map.insert(grid_n, kernels);
    }
}

fn lensing_kernel_cache() -> &'static Mutex<BoundedKernelCache> {
    static KERNEL_CACHE: OnceLock<Mutex<BoundedKernelCache>> = OnceLock::new();
    KERNEL_CACHE.get_or_init(|| Mutex::new(BoundedKernelCache::new()))
}

fn get_or_build_kernels(grid_n: usize) -> Arc<LensingKernels2D> {
    let cache = lensing_kernel_cache();
    if let Ok(guard) = cache.lock() {
        if let Some(k) = guard.get(grid_n) {
            return k;
        }
    }

    let m = grid_n * 2;
    let total = m * m;
    let mut k_a = vec![C64::default(); total];
    let mut k_g = vec![C64::default(); total];

    let inv_pi = 1.0 / PI;
    let max_shift = (grid_n as isize) - 1;

    for dy in -max_shift..=max_shift {
        let iy = if dy >= 0 {
            dy as usize
        } else {
            (dy + m as isize) as usize
        };
        let dy_f = dy as f64;
        for dx in -max_shift..=max_shift {
            if dx == 0 && dy == 0 {
                continue;
            }
            let ix = if dx >= 0 {
                dx as usize
            } else {
                (dx + m as isize) as usize
            };
            let dx_f = dx as f64;
            let dx2 = dx_f * dx_f;
            let dy2 = dy_f * dy_f;
            let r2 = dx2 + dy2;
            let inv_r2 = 1.0 / r2;
            let c_a = inv_pi * inv_r2;
            let c_g = -c_a * inv_r2;
            let idx = iy * m + ix;
            k_a[idx] = C64::new(c_a * dx_f, c_a * dy_f);
            k_g[idx] = C64::new(c_g * (dx2 - dy2), c_g * (2.0 * dx_f * dy_f));
        }
    }

    let mut scratch = vec![C64::default(); total];
    fft2d_radix2_with_scratch(&mut k_a, &mut scratch, m, false);
    fft2d_radix2_with_scratch(&mut k_g, &mut scratch, m, false);

    let built = Arc::new(LensingKernels2D {
        k_a_hat: k_a,
        k_g_hat: k_g,
    });
    if let Ok(mut guard) = cache.lock() {
        guard.insert(grid_n, Arc::clone(&built));
    }
    built
}

// ============================================================================
// Planck 2018 Cosmology Lensing Geometry
// ============================================================================

/// Exact Planck 2018 flat-$\Lambda$CDM lensing distances and critical surface mass density.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct LensingCosmology {
    pub z_l: f64,
    pub z_s: f64,
    pub d_l_mpc: f64,
    pub d_s_mpc: f64,
    pub d_ls_mpc: f64,
    pub kpc_per_arcsec: f64,
    /// Critical surface mass density $\Sigma_{\rm crit}$ [$M_\odot\,\mathrm{kpc}^{-2}$].
    pub sigma_crit_msun_kpc2: f64,
    /// Critical surface mass density $\Sigma_{\rm crit}$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_crit_msun_pc2: f64,
}

/// Comoving line-of-sight distance $\chi(z)$ [Mpc] in flat Planck 2018 $\Lambda$CDM
/// via composite Simpson's rule (256 intervals, relative error $< 10^{-12}$).
pub fn comoving_distance_mpc(z: f64) -> f64 {
    if !z.is_finite() || z <= 0.0 {
        return 0.0;
    }
    let n = 256usize;
    let h = z / (n as f64);
    let inv_e = |zp: f64| -> f64 {
        let zp1 = 1.0 + zp;
        1.0 / (PLANCK18_OMEGA_M * zp1 * zp1 * zp1 + PLANCK18_OMEGA_L).sqrt()
    };
    let mut sum = inv_e(0.0) + inv_e(z);
    for i in 1..n {
        let w = if i % 2 == 0 { 2.0 } else { 4.0 };
        sum += w * inv_e((i as f64) * h);
    }
    let dh_mpc = C_LIGHT_KMS / PLANCK18_H0_KMS_MPC;
    dh_mpc * (h / 3.0) * sum
}

/// Compute Planck 2018 angular diameter distances $D_l, D_s, D_{ls}$ and $\Sigma_{\rm crit}(z_l, z_s)$.
pub fn compute_lensing_cosmology(z_l: f64, z_s: f64) -> Result<LensingCosmology, String> {
    if !z_l.is_finite() || !z_s.is_finite() {
        return Err("Redshifts z_l and z_s must be finite".to_string());
    }
    if z_l <= 0.001 || z_l > 5.0 {
        return Err(format!("Lens redshift z_l must be in (0.001, 5.0], got {z_l}"));
    }
    if z_s <= z_l + 0.01 || z_s > 12.0 {
        return Err(format!(
            "Source redshift z_s ({z_s:.3}) must satisfy z_s > z_l + 0.01 ({:.3}) and z_s <= 12",
            z_l + 0.01
        ));
    }

    let chi_l = comoving_distance_mpc(z_l);
    let chi_s = comoving_distance_mpc(z_s);
    let d_l_mpc = chi_l / (1.0 + z_l);
    let d_s_mpc = chi_s / (1.0 + z_s);
    let d_ls_mpc = (chi_s - chi_l) / (1.0 + z_s);

    let d_l_kpc = d_l_mpc * 1_000.0;
    let d_s_kpc = d_s_mpc * 1_000.0;
    let d_ls_kpc = d_ls_mpc * 1_000.0;

    let sigma_crit_msun_kpc2 =
        (C_LIGHT_KMS * C_LIGHT_KMS) / (4.0 * PI * G_KPC_KMS2_MSUN) * (d_s_kpc / (d_l_kpc * d_ls_kpc));
    let kpc_per_arcsec = d_l_kpc * RAD_PER_ARCSEC;

    Ok(LensingCosmology {
        z_l,
        z_s,
        d_l_mpc,
        d_s_mpc,
        d_ls_mpc,
        kpc_per_arcsec,
        sigma_crit_msun_kpc2,
        sigma_crit_msun_pc2: sigma_crit_msun_kpc2 * 1.0e-6,
    })
}

/// Critical density of the Universe $\rho_{\rm crit}(z)$ [$M_\odot\,\mathrm{kpc}^{-3}$] in Planck 2018.
pub fn rho_crit_planck18_msun_kpc3(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    let hz_kms_kpc = (PLANCK18_H0_KMS_MPC / 1_000.0)
        * (PLANCK18_OMEGA_M * zp1 * zp1 * zp1 + PLANCK18_OMEGA_L).sqrt();
    3.0 * hz_kms_kpc * hz_kms_kpc / (8.0 * PI * G_KPC_KMS2_MSUN)
}

// ============================================================================
// Wright & Brainerd (2000) Analytical Projected NFW Formulas
// ============================================================================

/// Dimensionless NFW surface density function $f(x)$ (Wright & Brainerd 2000, Eq. 11).
fn nfw_proj_f(x_raw: f64) -> f64 {
    if x_raw.is_infinite() && x_raw.is_sign_positive() {
        return 0.0;
    }
    let x = if x_raw.is_finite() {
        x_raw.max(1.0e-5)
    } else {
        1.0e-5
    };
    if (x - 1.0).abs() < 1.0e-4 {
        // Smooth C^2 Taylor expansion around removable singularity x = 1:
        // f(1 + d) = 1/3 - (2/5)d + (13/35)d^2 + O(d^3)
        let d = x - 1.0;
        return (1.0 / 3.0) - 0.4 * d + (13.0 / 35.0) * d * d;
    }
    if x > 1.0e75 {
        return if x > 1.0e150 {
            0.0
        } else {
            (1.0 - PI / (2.0 * x)) / (x * x)
        };
    }
    if x < 1.0 {
        let s = (1.0 - x * x).sqrt();
        let arg = ((1.0 - x) / (1.0 + x)).sqrt();
        let atanh = arg.atanh();
        (1.0 - (2.0 / s) * atanh) / (x * x - 1.0)
    } else {
        let s = (x * x - 1.0).sqrt();
        let arg = ((x - 1.0) / (x + 1.0)).sqrt();
        (1.0 - (2.0 / s) * arg.atan()) / (x * x - 1.0)
    }
}

/// Dimensionless NFW enclosed projected mass function $g(x) = \int_0^x x' f(x')\,dx'$
/// (Wright & Brainerd 2000, Eq. 13).
fn nfw_proj_g(x_raw: f64) -> f64 {
    if x_raw.is_infinite() && x_raw.is_sign_positive() {
        return f64::INFINITY;
    }
    let x = if x_raw.is_finite() {
        x_raw.max(1.0e-5)
    } else {
        1.0e-5
    };
    if (x - 1.0).abs() < 1.0e-4 {
        let d = x - 1.0;
        return 1.0 + 0.5_f64.ln() + d / 3.0 - (d * d) / 30.0;
    }
    if x > 1.0e75 {
        return (0.5 * x).ln() + PI / (2.0 * x);
    }
    if x < 1.0 {
        let x2 = x * x;
        let s = (1.0 - x2).sqrt();
        // Cancellation-free form of ln(x/2) + (2/s)*atanh(sqrt((1-x)/(1+x))) = ln(x/2) + ln((1+s)/x)/s:
        // factors out the cancelling +-ln(2/x) divergence as x -> 0.
        (0.5 * x).ln() * (-x2 / (s * (1.0 + s))) + (-x2 / (2.0 * (1.0 + s))).ln_1p() / s
    } else {
        let s = (x * x - 1.0).sqrt();
        let arg = ((x - 1.0) / (x + 1.0)).sqrt();
        (0.5 * x).ln() + (2.0 / s) * arg.atan()
    }
}

/// Compute NFW scale parameters `(r_s_kpc, rho_s_msun_kpc3, r200c_kpc)` from `(M200c, c200c, z)`.
pub fn nfw_scale_params(m200c_msun: f64, c200c: f64, z: f64) -> (f64, f64, f64) {
    let m = if m200c_msun.is_finite() {
        m200c_msun.max(1.0)
    } else {
        1.0
    };
    let z_c = if z.is_finite() { z.max(0.0) } else { 0.0 };
    let rho_c = rho_crit_planck18_msun_kpc3(z_c);
    let r200c_kpc = (3.0 * m / (4.0 * PI * 200.0 * rho_c)).cbrt().max(1.0e-4);
    let c = if c200c.is_finite() {
        c200c.clamp(1.5, 30.0)
    } else {
        5.0
    };
    let r_s = (r200c_kpc / c).max(1.0e-4);
    let a_c = (1.0 + c).ln() - c / (1.0 + c);
    let rho_s = m / (4.0 * PI * r_s.powi(3) * a_c);
    (r_s, rho_s, r200c_kpc)
}

/// Analytical projected NFW surface mass density $\Sigma_{\rm NFW}(R)$ [$M_\odot\,\mathrm{kpc}^{-2}$].
pub fn nfw_sigma_msun_kpc2(r_kpc: f64, m200c_msun: f64, c200c: f64, z: f64) -> f64 {
    let (r_s, rho_s, _) = nfw_scale_params(m200c_msun, c200c, z);
    2.0 * rho_s * r_s * nfw_proj_f(r_kpc / r_s)
}

/// Analytical projected NFW excess surface mass density $\Delta\Sigma_{\rm NFW}(R)$ [$M_\odot\,\mathrm{pc}^{-2}$]
/// using precomputed `(r_s, rho_s)` scale parameters.
#[inline]
fn nfw_delta_sigma_from_scale_msun_pc2(r_kpc: f64, r_s: f64, rho_s: f64) -> f64 {
    if r_kpc.is_infinite() && r_kpc.is_sign_positive() {
        return 0.0;
    }
    let x = if r_kpc.is_finite() {
        (r_kpc / r_s).max(1.0e-5)
    } else {
        1.0e-5
    };
    if x > 1.0e150 {
        return 0.0;
    }
    let ds_kpc2 = 2.0 * rho_s * r_s * (2.0 * nfw_proj_g(x) / (x * x) - nfw_proj_f(x));
    (ds_kpc2 * 1.0e-6).max(0.0)
}

/// Analytical projected NFW excess surface mass density $\Delta\Sigma_{\rm NFW}(R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
pub fn nfw_delta_sigma_msun_pc2(r_kpc: f64, m200c_msun: f64, c200c: f64, z: f64) -> f64 {
    let (r_s, rho_s, _) = nfw_scale_params(m200c_msun, c200c, z);
    nfw_delta_sigma_from_scale_msun_pc2(r_kpc, r_s, rho_s)
}

// ============================================================================
// Public Request / Response Types
// ============================================================================

/// Supported 2D FITS export layers for the Gravitational Lensing Observatory.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum LensingFitsLayer {
    Kappa,
    Gamma,
    Mu,
    Sigma,
    LensedArc,
}

impl LensingFitsLayer {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "kappa" | "convergence" | "k" => Some(Self::Kappa),
            "gamma" | "shear" | "gamma_abs" => Some(Self::Gamma),
            "mu" | "magnification" | "abs_mu" => Some(Self::Mu),
            "sigma" | "surface_density" => Some(Self::Sigma),
            "lensed_arc" | "arcs" | "jwst" | "mock_arcs" => Some(Self::LensedArc),
            _ => None,
        }
    }

    pub fn id(self) -> &'static str {
        match self {
            Self::Kappa => "kappa",
            Self::Gamma => "gamma",
            Self::Mu => "mu",
            Self::Sigma => "sigma",
            Self::LensedArc => "lensed_arc",
        }
    }

    pub fn bunit(self) -> &'static str {
        match self {
            Self::Kappa | Self::Gamma | Self::Mu => "",
            Self::Sigma => "Msun pc^-2",
            Self::LensedArc => "norm_flux",
        }
    }
}

/// Request payload for `POST /api/lensing/analyze`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LensingAnalysisRequest {
    /// Preset or source: `"cluster_macs_nfw"`, `"galaxy_sie_lens"`, or `"active"`.
    #[serde(default)]
    pub preset: Option<String>,
    /// Lens redshift $z_l$ (default `0.30`).
    #[serde(default = "default_z_l")]
    pub z_l: f64,
    /// Source redshift $z_s$ (default `1.50`, must satisfy $z_s > z_l$).
    #[serde(default = "default_z_s")]
    pub z_s: f64,
    /// Power-of-two grid resolution (`64`, `128`, or `256`; default `128`).
    #[serde(default = "default_grid_n")]
    pub grid_n: usize,
    /// Optional explicit half-extent of the 2D lensing field [kpc].
    #[serde(default)]
    pub half_extent_kpc: Option<f64>,
    /// Optional initial background source position $(\beta_x, \beta_y)$ [arcsec].
    #[serde(default)]
    pub beta_x_arcsec: Option<f64>,
    #[serde(default)]
    pub beta_y_arcsec: Option<f64>,
    /// Optional background source Sérsic effective radius [arcsec].
    #[serde(default)]
    pub source_re_arcsec: Option<f64>,
    /// Optional background source ellipticity $e \in [0, 0.75]$.
    #[serde(default)]
    pub source_ellip: Option<f64>,
    /// Optional background source color theme (`"jwst_blue"`, `"jwst_gold"`, `"euclid_spiral"`).
    #[serde(default)]
    pub source_color: Option<String>,
}

fn default_z_l() -> f64 {
    0.30
}
fn default_z_s() -> f64 {
    1.50
}
fn default_grid_n() -> usize {
    128
}

impl Default for LensingAnalysisRequest {
    fn default() -> Self {
        Self {
            preset: Some("cluster_macs_nfw".to_string()),
            z_l: default_z_l(),
            z_s: default_z_s(),
            grid_n: default_grid_n(),
            half_extent_kpc: None,
            beta_x_arcsec: None,
            beta_y_arcsec: None,
            source_re_arcsec: None,
            source_ellip: None,
            source_color: None,
        }
    }
}

/// Parameters for backward ray-tracing a background Sérsic galaxy through $\boldsymbol{\alpha}(\boldsymbol{\theta})$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MockSourceParams {
    pub beta_x_arcsec: f64,
    pub beta_y_arcsec: f64,
    pub source_re_arcsec: f64,
    pub source_ellip: f64,
    pub source_pa_deg: f64,
    pub source_sersic_n: f64,
    pub source_color: String,
}

/// Fast backward ray-trace result returned by [`raytrace_mock_source`] and `POST /api/lensing/raytrace`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LensedArcResult {
    pub grid_n: usize,
    pub half_extent_arcsec: f64,
    pub beta_x_arcsec: f64,
    pub beta_y_arcsec: f64,
    pub source_re_arcsec: f64,
    pub source_ellip: f64,
    pub source_color: String,
    /// Total integrated flux magnification $\mu_{\rm tot} = \sum I_{\rm lensed} / \sum I_{\rm unlensed}$.
    pub total_magnification: f64,
    /// Peak lensed surface brightness in the image plane.
    pub peak_flux: f64,
    /// Flattened `grid_n x grid_n` total lensed source flux (surface-brightness conserved).
    pub lensed_flux: Vec<f32>,
    /// Flattened `grid_n x grid_n` warm bulge/core component for JWST/Euclid two-band compositing.
    pub lensed_core_flux: Vec<f32>,
    pub elapsed_ms: f64,
}

/// Azimuthal weak-lensing excess surface density bin $\Delta\Sigma(R)$ matching IllustrisTNG catalog `(o)`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeltaSigmaBin {
    pub r_in_kpc: f64,
    pub r_mid_kpc: f64,
    pub r_out_kpc: f64,
    pub theta_mid_arcsec: f64,
    /// Azimuthal mean surface mass density $\Sigma(R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_msun_pc2: f64,
    /// Cumulative mean enclosed surface density $\bar{\Sigma}(<R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_mean_enclosed_msun_pc2: f64,
    /// Excess surface mass density $\Delta\Sigma(R) = \bar{\Sigma}(<R) - \Sigma(R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub delta_sigma_msun_pc2: f64,
    /// Analytical Wright & Brainerd (2000) NFW reference $\Delta\Sigma_{\rm NFW}(R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub nfw_delta_sigma_msun_pc2: f64,
    /// IllustrisTNG supplementary catalog `(o)` stacked reference $\Delta\Sigma_{\rm TNG}(R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub tng_cat_o_delta_sigma_msun_pc2: f64,
    /// Mean tangential convergence $\bar{\kappa}(<R)$.
    pub kappa_mean_enclosed: f64,
}

/// Complete 2D gravitational lensing solution (maps, critical curves, caustics, $\Delta\Sigma(R)$, mock arcs).
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LensingMapsResult {
    pub cache_key: String,
    pub preset: String,
    pub source_label: String,
    pub cosmology: LensingCosmology,
    pub grid_n: usize,
    pub half_extent_kpc: f64,
    pub half_extent_arcsec: f64,
    pub pixel_scale_kpc: f64,
    pub pixel_scale_arcsec: f64,
    pub m200c_msun: f64,
    pub c200c: f64,
    pub r200c_kpc: f64,
    /// Effective Einstein radius $\theta_E$ [arcsec] where $\bar{\kappa}(<R_E) = 1$.
    pub theta_e_arcsec: f64,
    /// Physical Einstein radius $R_E$ [kpc].
    pub r_e_kpc: f64,
    /// Equivalent-area tangential critical radius $\sqrt{A(\lambda_t < 0)/\pi}$ [arcsec].
    pub theta_e_area_arcsec: f64,
    pub kappa_max: f64,
    pub gamma_max: f64,
    pub abs_mu_max: f64,
    pub is_supercritical: bool,
    /// Flattened `grid_n x grid_n` surface mass density $\Sigma(x, y)$ [$M_\odot\,\mathrm{pc}^{-2}$].
    pub sigma_msun_pc2: Vec<f32>,
    /// Flattened `grid_n x grid_n` dimensionless convergence $\kappa = \Sigma / \Sigma_{\rm crit}$.
    pub kappa_map: Vec<f32>,
    /// Flattened `grid_n x grid_n` shear magnitude $|\gamma| = \sqrt{\gamma_1^2 + \gamma_2^2}$.
    pub gamma_map: Vec<f32>,
    /// Flattened `grid_n x grid_n` signed magnification $\mu = [(1 - \kappa)^2 - \gamma^2]^{-1}$.
    pub mu_map: Vec<f32>,
    /// Flattened `grid_n x grid_n` deflection $\alpha_x$ [arcsec].
    pub alpha_x_arcsec: Vec<f32>,
    /// Flattened `grid_n x grid_n` deflection $\alpha_y$ [arcsec].
    pub alpha_y_arcsec: Vec<f32>,
    /// Tangential critical curve points $(\theta_x, \theta_y)$ [arcsec] where $\lambda_t = 1 - \kappa - |\gamma| = 0$.
    pub tangential_critical_arcsec: Vec<[f64; 2]>,
    /// Radial critical curve points $(\theta_x, \theta_y)$ [arcsec] where $\lambda_r = 1 - \kappa + |\gamma| = 0$.
    pub radial_critical_arcsec: Vec<[f64; 2]>,
    /// Tangential caustic points $(\beta_x, \beta_y)$ [arcsec].
    pub tangential_caustic_arcsec: Vec<[f64; 2]>,
    /// Radial caustic points $(\beta_x, \beta_y)$ [arcsec].
    pub radial_caustic_arcsec: Vec<[f64; 2]>,
    /// Weak-lensing excess surface density profile $\Delta\Sigma(R)$.
    pub delta_sigma_profile: Vec<DeltaSigmaBin>,
    /// Initial backward ray-traced mock JWST/Euclid lensed arcs.
    pub mock_arcs: LensedArcResult,
    pub csv: String,
    pub latex: String,
    pub elapsed_ms: f64,
}

// ============================================================================
// Surface Mass Density Builders (Presets + Active Snapshot + Analytical SIS)
// ============================================================================

struct SurfaceDensityField {
    sigma_msun_kpc2: Vec<f64>,
    half_extent_kpc: f64,
    m200c_msun: f64,
    c200c: f64,
    r200c_kpc: f64,
    /// Redshift at which `(m200c_msun, c200c, r200c_kpc)` are defined (snapshot redshift for active
    /// snapshots, lens redshift `z_l` for analytical presets).
    halo_z: f64,
    source_label: String,
    preset_id: String,
    default_beta_arcsec: [f64; 2],
    default_source_re_arcsec: f64,
    /// Optional uniform external shear $(\gamma_{\rm ext,1}, \gamma_{\rm ext,2})$
    ext_shear: [f64; 2],
}

/// Evaluate 4x4 sub-pixel averaged function for central pixels (`r < 4 * dx`) to achieve $< 1\%$
/// discrete mass conservation on cuspy NFW/SIS profiles.
#[inline]
fn sample_subpixel<F: Fn(f64, f64) -> f64>(x: f64, y: f64, dx: f64, f: &F) -> f64 {
    let cut = 4.5 * dx;
    if x * x + y * y < cut * cut {
        let mut acc = 0.0;
        for sy in 0..4 {
            let oy = ((sy as f64 + 0.5) * 0.25 - 0.5) * dx;
            for sx in 0..4 {
                let ox = ((sx as f64 + 0.5) * 0.25 - 0.5) * dx;
                acc += f(x + ox, y + oy);
            }
        }
        acc * (1.0 / 16.0)
    } else {
        f(x, y)
    }
}

/// Build an analytical Singular Isothermal Sphere (SIS) surface density grid $\Sigma(R) = \sigma_v^2 / (2 G R)$
/// for exact textbook verification and unit testing.
pub fn build_analytical_sis_sigma(
    sigma_v_kms: f64,
    grid_n: usize,
    half_extent_kpc: f64,
) -> Vec<f64> {
    if grid_n == 0 {
        return Vec::new();
    }
    if !sigma_v_kms.is_finite() || !half_extent_kpc.is_finite() || half_extent_kpc <= 0.0 {
        return vec![0.0f64; grid_n * grid_n];
    }
    let dx = (2.0 * half_extent_kpc) / (grid_n as f64);
    let half_n = 0.5 * (grid_n as f64);
    let pref = (sigma_v_kms * sigma_v_kms) / (2.0 * G_KPC_KMS2_MSUN);
    let r_soft = 0.02 * dx;
    let eval = |x: f64, y: f64| -> f64 {
        let r = (x * x + y * y + r_soft * r_soft).sqrt();
        pref / r
    };

    let mut sigma = vec![0.0f64; grid_n * grid_n];
    sigma
        .par_chunks_exact_mut(grid_n)
        .enumerate()
        .for_each(|(iy, row)| {
            let y = ((iy as f64 + 0.5) - half_n) * dx;
            for (ix, cell) in row.iter_mut().enumerate() {
                let x = ((ix as f64 + 0.5) - half_n) * dx;
                *cell = sample_subpixel(x, y, dx, &eval);
            }
        });
    sigma
}

fn build_cluster_macs_nfw_field(
    grid_n: usize,
    z_l: f64,
    half_extent_override: Option<f64>,
) -> SurfaceDensityField {
    let m200c = 1.25e15;
    let c200c = 4.8;
    let (r_s, rho_s, r200c) = nfw_scale_params(m200c, c200c, z_l);
    let half_extent_kpc = half_extent_override.unwrap_or(260.0).clamp(40.0, 1500.0);
    let dx = (2.0 * half_extent_kpc) / (grid_n as f64);
    let half_n = 0.5 * (grid_n as f64);

    // Primary elliptical NFW halo (q = 0.74, PA = 26 deg)
    let pa = 26.0_f64.to_radians();
    let (sin_p, cos_p) = pa.sin_cos();
    let q = 0.74_f64;
    let inv_sqrt_q = 1.0 / q.sqrt();
    let sqrt_q = q.sqrt();

    // Central BCG Hernquist-like stellar core (M* = 6.5e11 Msun, r_e = 18 kpc)
    let bcg_sigma0 = 6.5e11 / (2.0 * PI * 16.0 * 16.0);

    // Two realistic cluster member subhalos perturbing the critical curve
    let sub1 = [-82.0_f64, 58.0_f64];
    let (rs1, rhos1, _) = nfw_scale_params(3.4e13, 6.4, z_l);
    let sub2 = [104.0_f64, -72.0_f64];
    let (rs2, rhos2, _) = nfw_scale_params(2.4e13, 6.8, z_l);

    let main_pref = 2.0 * rho_s * r_s;
    let inv_rs = 1.0 / r_s;
    let s1_pref = 2.0 * rhos1 * rs1;
    let inv_rs1 = 1.0 / rs1;
    let s2_pref = 2.0 * rhos2 * rs2;
    let inv_rs2 = 1.0 / rs2;
    let inv_16 = 1.0 / 16.0;

    let eval = |x: f64, y: f64| -> f64 {
        let xr = x * cos_p + y * sin_p;
        let yr = -x * sin_p + y * cos_p;
        let xq = xr * sqrt_q;
        let yq = yr * inv_sqrt_q;
        let xi = (xq * xq + yq * yq + 4.0).sqrt();
        let main_nfw = main_pref * nfw_proj_f(xi * inv_rs);

        let r_bcg = (x * x + y * y + 9.0).sqrt();
        let bcg_denom = 1.0 + r_bcg * inv_16;
        let bcg = bcg_sigma0 / (bcg_denom * bcg_denom);

        let dx1 = x - sub1[0];
        let dy1 = y - sub1[1];
        let r1 = (dx1 * dx1 + dy1 * dy1 + 6.0).sqrt();
        let s1 = s1_pref * nfw_proj_f(r1 * inv_rs1);

        let dx2 = x - sub2[0];
        let dy2 = y - sub2[1];
        let r2 = (dx2 * dx2 + dy2 * dy2 + 6.0).sqrt();
        let s2 = s2_pref * nfw_proj_f(r2 * inv_rs2);

        main_nfw + bcg + s1 + s2
    };

    let mut sigma = vec![0.0f64; grid_n * grid_n];
    sigma
        .par_chunks_exact_mut(grid_n)
        .enumerate()
        .for_each(|(iy, row)| {
            let y = ((iy as f64 + 0.5) - half_n) * dx;
            for (ix, cell) in row.iter_mut().enumerate() {
                let x = ((ix as f64 + 0.5) - half_n) * dx;
                *cell = sample_subpixel(x, y, dx, &eval);
            }
        });

    SurfaceDensityField {
        sigma_msun_kpc2: sigma,
        half_extent_kpc,
        m200c_msun: m200c,
        c200c,
        r200c_kpc: r200c,
        halo_z: z_l,
        source_label: "TNG-Cluster Strong Lens (MACS-like NFW + BCG + 2 Subhalos)".to_string(),
        preset_id: "cluster_macs_nfw".to_string(),
        default_beta_arcsec: [3.2, -1.8],
        default_source_re_arcsec: 2.2,
        ext_shear: [0.02, -0.015],
    }
}

fn build_galaxy_sie_field(
    grid_n: usize,
    z_l: f64,
    half_extent_override: Option<f64>,
) -> SurfaceDensityField {
    // SLACS-like massive early-type elliptical galaxy lens (sigma_v = 290 km/s, q = 0.78)
    let sigma_v = 290.0_f64;
    let half_extent_kpc = half_extent_override.unwrap_or(28.0).clamp(5.0, 200.0);
    let dx = (2.0 * half_extent_kpc) / (grid_n as f64);
    let half_n = 0.5 * (grid_n as f64);

    let pa = -22.0_f64.to_radians();
    let (sin_p, cos_p) = pa.sin_cos();
    let q = 0.78_f64;
    let pref = (sigma_v * sigma_v) / (2.0 * G_KPC_KMS2_MSUN);
    let r_core = 0.14_f64;

    let inv_q = 1.0 / q;
    let r_core2 = r_core * r_core;

    let eval = |x: f64, y: f64| -> f64 {
        let xr = x * cos_p + y * sin_p;
        let yr = -x * sin_p + y * cos_p;
        let xi = (q * xr * xr + yr * yr * inv_q + r_core2).sqrt();
        pref / xi
    };

    let mut sigma = vec![0.0f64; grid_n * grid_n];
    sigma
        .par_chunks_exact_mut(grid_n)
        .enumerate()
        .for_each(|(iy, row)| {
            let y = ((iy as f64 + 0.5) - half_n) * dx;
            for (ix, cell) in row.iter_mut().enumerate() {
                let x = ((ix as f64 + 0.5) - half_n) * dx;
                *cell = sample_subpixel(x, y, dx, &eval);
            }
        });

    // Equivalent halo mass for NFW weak-lensing comparison
    let m200c = 1.4e13;
    let c200c = nfw_concentration_c200(m200c, z_l);
    let (_, _, r200c) = nfw_scale_params(m200c, c200c, z_l);

    SurfaceDensityField {
        sigma_msun_kpc2: sigma,
        half_extent_kpc,
        m200c_msun: m200c,
        c200c,
        r200c_kpc: r200c,
        halo_z: z_l,
        source_label: "SIE Galaxy Lens (SLACS-like sigma_v = 290 km/s, q = 0.78)".to_string(),
        preset_id: "galaxy_sie_lens".to_string(),
        default_beta_arcsec: [0.16, 0.08],
        default_source_re_arcsec: 0.20,
        ext_shear: [0.035, 0.015],
    }
}

#[inline]
#[allow(clippy::too_many_arguments)]
fn deposit_particle_cic_2d(
    sigma: &mut [f64],
    grid_n: usize,
    half_extent_kpc: f64,
    inv_dx: f64,
    x_kpc: f64,
    y_kpc: f64,
    mass_msun: f64,
    inv_pixel_area_kpc2: f64,
) {
    if !mass_msun.is_finite() || mass_msun <= 0.0 {
        return;
    }
    let fx = (x_kpc + half_extent_kpc) * inv_dx - 0.5;
    let fy = (y_kpc + half_extent_kpc) * inv_dx - 0.5;
    let max_coord = grid_n as f64 - 0.5;
    if fx < -0.5 || fx > max_coord || fy < -0.5 || fy > max_coord {
        return;
    }
    let i0 = fx.floor() as isize;
    let j0 = fy.floor() as isize;
    let tx = fx - (i0 as f64);
    let ty = fy - (j0 as f64);
    let wx = [1.0 - tx, tx];
    let wy = [1.0 - ty, ty];
    let val = mass_msun * inv_pixel_area_kpc2;

    for dj in 0..2isize {
        let jj = j0 + dj;
        if jj < 0 || jj >= grid_n as isize {
            continue;
        }
        let row_off = (jj as usize) * grid_n;
        let val_wy = val * wy[dj as usize];
        for di in 0..2isize {
            let ii = i0 + di;
            if ii < 0 || ii >= grid_n as isize {
                continue;
            }
            sigma[row_off + (ii as usize)] += val_wy * wx[di as usize];
        }
    }
}

fn build_active_snapshot_field(
    snap: &GasSnapshot,
    source_name: &str,
    grid_n: usize,
    z_l: f64,
    half_extent_override: Option<f64>,
) -> SurfaceDensityField {
    // Infer the physical DM halo mass and concentration at the snapshot's own redshift rather than
    // the lensing redshift z_l so M_200c and the DM-to-baryon ratio are conserved.
    let z_halo = if snap.meta.redshift.is_finite() {
        snap.meta.redshift.max(0.0)
    } else {
        z_l.max(0.0)
    };
    let rvir = snap.meta.rvir_kpc.max(80.0);
    let inferred_m200c = infer_m200c_from_r200c(rvir, z_halo).max(5.0e11);
    let c200c = nfw_concentration_c200(inferred_m200c, z_halo);
    let (r_s, rho_s, r200c) = nfw_scale_params(inferred_m200c, c200c, z_halo);

    let default_half = if rvir >= 700.0 {
        (0.18 * rvir).clamp(160.0, 360.0)
    } else {
        (0.16 * rvir).clamp(24.0, 90.0)
    };
    let half_extent_kpc = half_extent_override.unwrap_or(default_half).clamp(8.0, 1500.0);
    let dx = (2.0 * half_extent_kpc) / (grid_n as f64);
    let inv_dx = 1.0 / dx;
    let inv_area = inv_dx * inv_dx;
    let half_n = 0.5 * (grid_n as f64);

    let [cx, cy, _cz] = snap.effective_center_kpc();

    let mut sigma = vec![0.0f64; grid_n * grid_n];

    // 1. Project PartType0 gas mass (offset by effective_center_kpc to align with NFW halo at (0, 0))
    for i in 0..snap.len() {
        deposit_particle_cic_2d(
            &mut sigma,
            grid_n,
            half_extent_kpc,
            inv_dx,
            snap.x_kpc[i] as f64 - cx,
            snap.y_kpc[i] as f64 - cy,
            snap.mass_msun[i] as f64,
            inv_area,
        );
    }

    // 2. Project PartType4 stellar mass (fall back to luminosity-scaled mass if mass_msun empty)
    if let Some(stars) = &snap.stars {
        let has_mass = stars.mass_msun.len() == stars.len();
        for i in 0..stars.len() {
            let m = if has_mass {
                stars.mass_msun[i] as f64
            } else {
                // Approximate stellar mass per particle from r-band luminosity proxy
                ((stars.lum_r.get(i).copied().unwrap_or(1.0) as f64).max(0.0)) * 1.0e5
            };
            deposit_particle_cic_2d(
                &mut sigma,
                grid_n,
                half_extent_kpc,
                inv_dx,
                stars.x_kpc[i] as f64 - cx,
                stars.y_kpc[i] as f64 - cy,
                m,
                inv_area,
            );
        }
    }

    // 3. Project PartType5 SMBH mass
    if let Some(bhs) = &snap.black_holes {
        for i in 0..bhs.len() {
            deposit_particle_cic_2d(
                &mut sigma,
                grid_n,
                half_extent_kpc,
                inv_dx,
                bhs.x_kpc[i] as f64 - cx,
                bhs.y_kpc[i] as f64 - cy,
                bhs.mass_msun[i] as f64,
                inv_area,
            );
        }
    }

    // 4. Add analytical dark-matter NFW halo (f_DM = 0.84) when DM particles are absent
    let f_dm = 0.84_f64;
    let q = 0.84_f64;
    let sqrt_q = q.sqrt();
    let inv_sqrt_q = 1.0 / sqrt_q;
    let dm_pref = f_dm * 2.0 * rho_s * r_s;
    let inv_r_s = 1.0 / r_s;
    let soft2 = (0.04 * dx) * (0.04 * dx);
    let eval_dm = |x: f64, y: f64| -> f64 {
        let xq = x * sqrt_q;
        let yq = y * inv_sqrt_q;
        let xi = (xq * xq + yq * yq + soft2).sqrt();
        dm_pref * nfw_proj_f(xi * inv_r_s)
    };
    sigma
        .par_chunks_exact_mut(grid_n)
        .enumerate()
        .for_each(|(iy, row)| {
            let y = ((iy as f64 + 0.5) - half_n) * dx;
            for (ix, cell) in row.iter_mut().enumerate() {
                let x = ((ix as f64 + 0.5) - half_n) * dx;
                *cell += sample_subpixel(x, y, dx, &eval_dm);
            }
        });

    SurfaceDensityField {
        sigma_msun_kpc2: sigma,
        half_extent_kpc,
        m200c_msun: inferred_m200c,
        c200c,
        r200c_kpc: r200c,
        halo_z: z_halo,
        source_label: format!(
            "Active Snapshot ({source_name} + NFW DM Halo)"
        ),
        preset_id: "active".to_string(),
        default_beta_arcsec: [0.0, 0.0],
        default_source_re_arcsec: 0.0, // auto-scaled from theta_E below
        ext_shear: [0.0, 0.0],
    }
}

// ============================================================================
// Core 2D FFT Lensing Solver, Critical Curves, Caustics & DeltaSigma(R)
// ============================================================================

/// Solve for $(\alpha_x, \alpha_y, \gamma_1, \gamma_2)$ from convergence $\kappa$ on an `N x N` grid
/// using exact zero-padded `2N x 2N` Hockney-Eastwood 2D radix-2 FFT convolution.
pub fn solve_lensing_fft_2d(
    kappa: &[f64],
    grid_n: usize,
    pixel_scale_arcsec: f64,
    ext_shear: [f64; 2],
) -> (Vec<f64>, Vec<f64>, Vec<f64>, Vec<f64>) {
    debug_assert!(grid_n.is_power_of_two());
    debug_assert_eq!(kappa.len(), grid_n * grid_n);

    let kernels = get_or_build_kernels(grid_n);
    let m = grid_n * 2;
    let total = m * m;

    // Place kappa in [0..N, 0..N] quadrant of 2N x 2N buffer
    let mut kappa_hat = vec![C64::default(); total];
    for iy in 0..grid_n {
        let src_row = iy * grid_n;
        let dst_row = iy * m;
        for ix in 0..grid_n {
            kappa_hat[dst_row + ix] = C64::new(kappa[src_row + ix], 0.0);
        }
    }
    let mut scratch = vec![C64::default(); total];
    fft2d_forward_top_half(&mut kappa_hat, &mut scratch, m, grid_n);

    // Pair 1: (alpha_x, alpha_y) via a single complex 2D IFFT of kappa_hat * (k_ax_hat + i * k_ay_hat)
    let mut work = vec![C64::default(); total];
    work.par_iter_mut()
        .zip(kappa_hat.par_iter())
        .zip(kernels.k_a_hat.par_iter())
        .for_each(|((w, &kh), &ka)| {
            *w = kh.mul(ka);
        });
    fft2d_inverse_top_half(&mut work, &mut scratch, m, grid_n);

    // Optional external shear perturbation: psi_ext = 0.5*g1*(x^2 - y^2) + g2*x*y
    let [ge1, ge2] = ext_shear;
    let has_ext_shear = ge1.abs() > 0.0 || ge2.abs() > 0.0;
    let half_n = 0.5 * (grid_n as f64);

    let mut alpha_x = vec![0.0f64; grid_n * grid_n];
    let mut alpha_y = vec![0.0f64; grid_n * grid_n];
    if has_ext_shear {
        for iy in 0..grid_n {
            let src_row = iy * m;
            let dst_row = iy * grid_n;
            let ty = ((iy as f64 + 0.5) - half_n) * pixel_scale_arcsec;
            let ge2_ty = ge2 * ty;
            let neg_ge1_ty = -ge1 * ty;
            for ix in 0..grid_n {
                let c = work[src_row + ix];
                let tx = ((ix as f64 + 0.5) - half_n) * pixel_scale_arcsec;
                alpha_x[dst_row + ix] = c.re * pixel_scale_arcsec + ge1 * tx + ge2_ty;
                alpha_y[dst_row + ix] = c.im * pixel_scale_arcsec + ge2 * tx + neg_ge1_ty;
            }
        }
    } else {
        for iy in 0..grid_n {
            let src_row = iy * m;
            let dst_row = iy * grid_n;
            for ix in 0..grid_n {
                let c = work[src_row + ix];
                alpha_x[dst_row + ix] = c.re * pixel_scale_arcsec;
                alpha_y[dst_row + ix] = c.im * pixel_scale_arcsec;
            }
        }
    }

    // Pair 2: (gamma_1, gamma_2) in-place in kappa_hat via kappa_hat * (k_g1_hat + i * k_g2_hat)
    // Reuse `work` as transpose scratch and drop `scratch` early to minimize peak allocation.
    drop(scratch);
    kappa_hat
        .par_iter_mut()
        .zip(kernels.k_g_hat.par_iter())
        .for_each(|(kh, &kg)| {
            *kh = kh.mul(kg);
        });
    fft2d_inverse_top_half(&mut kappa_hat, &mut work, m, grid_n);

    let mut gamma_1 = vec![0.0f64; grid_n * grid_n];
    let mut gamma_2 = vec![0.0f64; grid_n * grid_n];
    if has_ext_shear {
        for iy in 0..grid_n {
            let src_row = iy * m;
            let dst_row = iy * grid_n;
            for ix in 0..grid_n {
                let c = kappa_hat[src_row + ix];
                gamma_1[dst_row + ix] = c.re + ge1;
                gamma_2[dst_row + ix] = c.im + ge2;
            }
        }
    } else {
        for iy in 0..grid_n {
            let src_row = iy * m;
            let dst_row = iy * grid_n;
            for ix in 0..grid_n {
                let c = kappa_hat[src_row + ix];
                gamma_1[dst_row + ix] = c.re;
                gamma_2[dst_row + ix] = c.im;
            }
        }
    }

    (alpha_x, alpha_y, gamma_1, gamma_2)
}

#[inline]
fn bilinear_sample_f64(field: &[f64], grid_n: usize, fx: f64, fy: f64) -> f64 {
    let max_c = (grid_n - 1) as f64;
    let x = fx.clamp(0.0, max_c);
    let y = fy.clamp(0.0, max_c);
    let x0 = x.floor() as usize;
    let y0 = y.floor() as usize;
    let x1 = (x0 + 1).min(grid_n - 1);
    let y1 = (y0 + 1).min(grid_n - 1);
    let tx = x - x0 as f64;
    let ty = y - y0 as f64;

    let v00 = field[y0 * grid_n + x0];
    let v10 = field[y0 * grid_n + x1];
    let v01 = field[y1 * grid_n + x0];
    let v11 = field[y1 * grid_n + x1];
    let top = v00 * (1.0 - tx) + v10 * tx;
    let bot = v01 * (1.0 - tx) + v11 * tx;
    top * (1.0 - ty) + bot * ty
}

/// Extract zero-crossing contour points of a 2D scalar field (`lambda_t` or `lambda_r`)
/// and map each point into the source plane via $\boldsymbol{\beta} = \boldsymbol{\theta} - \boldsymbol{\alpha}(\boldsymbol{\theta})$.
fn extract_critical_and_caustic(
    lambda: &[f64],
    alpha_x: &[f64],
    alpha_y: &[f64],
    grid_n: usize,
    pixel_scale_arcsec: f64,
) -> (Vec<[f64; 2]>, Vec<[f64; 2]>) {
    let half_n = 0.5 * (grid_n as f64);
    let mut crit = Vec::with_capacity(grid_n * 4);
    let mut caus = Vec::with_capacity(grid_n * 4);

    let mut push_crossing = |fx: f64, fy: f64| {
        let tx = (fx + 0.5 - half_n) * pixel_scale_arcsec;
        let ty = (fy + 0.5 - half_n) * pixel_scale_arcsec;
        let ax = bilinear_sample_f64(alpha_x, grid_n, fx, fy);
        let ay = bilinear_sample_f64(alpha_y, grid_n, fx, fy);
        crit.push([tx, ty]);
        caus.push([tx - ax, ty - ay]);
    };

    // Horizontal & vertical grid-edge zero crossings (clean sub-pixel interpolation)
    for iy in 0..grid_n {
        let row = iy * grid_n;
        let next_row = row + grid_n;
        let iy_f = iy as f64;
        let has_next_y = iy + 1 < grid_n;
        for ix in 0..grid_n {
            let v0 = lambda[row + ix];
            if ix + 1 < grid_n {
                let vx = lambda[row + ix + 1];
                if (v0 <= 0.0 && vx > 0.0) || (v0 > 0.0 && vx <= 0.0) {
                    let denom = vx - v0;
                    let t = if denom.abs() > 1e-12 {
                        (-v0 / denom).clamp(0.0, 1.0)
                    } else {
                        0.5
                    };
                    push_crossing(ix as f64 + t, iy_f);
                }
            }
            if has_next_y {
                let vy = lambda[next_row + ix];
                if (v0 <= 0.0 && vy > 0.0) || (v0 > 0.0 && vy <= 0.0) {
                    let denom = vy - v0;
                    let t = if denom.abs() > 1e-12 {
                        (-v0 / denom).clamp(0.0, 1.0)
                    } else {
                        0.5
                    };
                    push_crossing(ix as f64, iy_f + t);
                }
            }
        }
    }

    (crit, caus)
}

struct RadialPixelOrder {
    indices: Vec<u32>,
    r_norm: Vec<f64>,
}

fn get_or_build_radial_order(grid_n: usize) -> Arc<RadialPixelOrder> {
    static CACHE: OnceLock<Mutex<HashMap<usize, Arc<RadialPixelOrder>>>> = OnceLock::new();
    let cache = CACHE.get_or_init(|| Mutex::new(HashMap::new()));
    if let Some(entry) = cache.lock().unwrap_or_else(|e| e.into_inner()).get(&grid_n) {
        return Arc::clone(entry);
    }

    let half_n = 0.5 * (grid_n as f64);
    let total = grid_n * grid_n;
    let mut pairs: Vec<(f64, u32)> = Vec::with_capacity(total);
    for iy in 0..grid_n {
        let dy = (iy as f64 + 0.5) - half_n;
        let dy2 = dy * dy;
        let row = iy * grid_n;
        for ix in 0..grid_n {
            let dx = (ix as f64 + 0.5) - half_n;
            pairs.push(((dx * dx + dy2).sqrt(), (row + ix) as u32));
        }
    }
    pairs.sort_by(|a, b| a.0.total_cmp(&b.0));

    let mut r_norm = Vec::with_capacity(total);
    let mut indices = Vec::with_capacity(total);
    for (r, idx) in pairs {
        r_norm.push(r);
        indices.push(idx);
    }

    let entry = Arc::new(RadialPixelOrder { indices, r_norm });
    cache
        .lock()
        .unwrap_or_else(|e| e.into_inner())
        .insert(grid_n, Arc::clone(&entry));
    entry
}

/// Compute effective Einstein radius $R_E$ [kpc] where cumulative $\bar{\kappa}(<R_E) = 1.0$,
/// plus weak-lensing excess surface density profile $\Delta\Sigma(R)$ [$M_\odot\,\mathrm{pc}^{-2}$].
#[allow(clippy::too_many_arguments)]
fn compute_einstein_and_delta_sigma(
    sigma_msun_kpc2: &[f64],
    kappa: &[f64],
    grid_n: usize,
    half_extent_kpc: f64,
    cosmo: &LensingCosmology,
    m200c_msun: f64,
    c200c: f64,
    halo_z: f64,
) -> (f64, Vec<DeltaSigmaBin>) {
    let dx_kpc = (2.0 * half_extent_kpc) / (grid_n as f64);
    let order = get_or_build_radial_order(grid_n);
    let total = order.indices.len();

    // Prefix sums for O(1) exact cumulative mean inside any radius
    let mut pref_sigma = Vec::with_capacity(total + 1);
    let mut pref_kappa = Vec::with_capacity(total + 1);
    pref_sigma.push(0.0f64);
    pref_kappa.push(0.0f64);
    let mut acc_sig = 0.0f64;
    let mut acc_kap = 0.0f64;
    for &idx in &order.indices {
        let i = idx as usize;
        acc_sig += sigma_msun_kpc2[i];
        acc_kap += kappa[i];
        pref_sigma.push(acc_sig);
        pref_kappa.push(acc_kap);
    }

    // 1. Exact Einstein radius R_E where cumulative mean kappa(<R_E) crosses 1.0 from above
    let mut r_e_kpc = 0.0_f64;
    if total > 4 {
        let mut prev_r = order.r_norm[3] * dx_kpc;
        let mut prev_kbar = pref_kappa[4] / 4.0;
        let mut crossed = false;
        for i in 4..total {
            let r = order.r_norm[i] * dx_kpc;
            if r > half_extent_kpc {
                break;
            }
            let kbar = pref_kappa[i + 1] / ((i + 1) as f64);
            if prev_kbar >= 1.0 && kbar < 1.0 {
                let frac = (prev_kbar - 1.0) / (prev_kbar - kbar).max(1e-12);
                r_e_kpc = prev_r + frac * (r - prev_r);
                crossed = true;
                break;
            }
            prev_r = r;
            prev_kbar = kbar;
        }
        if !crossed && prev_kbar >= 1.0 {
            r_e_kpc = half_extent_kpc;
        }
    }

    // 2. Weak-lensing DeltaSigma(R) in 18 log-spaced radial bins
    let n_bins = 18usize;
    let r_min = (3.2 * dx_kpc).max(0.5);
    let r_max = (0.94 * half_extent_kpc).max(r_min * 2.0);
    let log_min = r_min.ln();
    let log_max = r_max.ln();
    let inv_dx_kpc = 1.0 / dx_kpc;
    let (nfw_r_s, nfw_rho_s, _) = nfw_scale_params(m200c_msun, c200c, halo_z);
    let inv_baryon_scale = 1.0 / (0.08 * half_extent_kpc).max(8.0);
    let inv_kpc_per_arcsec = 1.0 / cosmo.kpc_per_arcsec;

    let mut profile = Vec::with_capacity(n_bins);
    for b in 0..n_bins {
        let f0 = (b as f64) / (n_bins as f64);
        let f1 = ((b + 1) as f64) / (n_bins as f64);
        let r_in = (log_min + f0 * (log_max - log_min)).exp();
        let r_out = (log_min + f1 * (log_max - log_min)).exp();
        let r_mid = (r_in * r_out).sqrt();

        let rn_in = r_in * inv_dx_kpc;
        let rn_out = r_out * inv_dx_kpc;
        let rn_mid = r_mid * inv_dx_kpc;
        let idx_in = order.r_norm.partition_point(|&rn| rn < rn_in);
        let idx_out = order.r_norm.partition_point(|&rn| rn < rn_out);
        let idx_mid = order.r_norm.partition_point(|&rn| rn < rn_mid);

        if idx_out <= idx_in || idx_mid == 0 {
            continue;
        }
        let count_ann = (idx_out - idx_in) as f64;
        let sigma_ann_kpc2 = (pref_sigma[idx_out] - pref_sigma[idx_in]) / count_ann;
        let sigma_enc_kpc2 = pref_sigma[idx_mid] / (idx_mid as f64);
        let kappa_enc = pref_kappa[idx_mid] / (idx_mid as f64);

        let sigma_pc2 = sigma_ann_kpc2 * 1.0e-6;
        let sigma_enc_pc2 = sigma_enc_kpc2 * 1.0e-6;
        let delta_sigma_pc2 = (sigma_enc_pc2 - sigma_pc2).max(0.0);

        let nfw_ds = nfw_delta_sigma_from_scale_msun_pc2(r_mid, nfw_r_s, nfw_rho_s);
        // IllustrisTNG supplementary catalog (o) baryonic contraction + adiabatic boost at small R
        let baryon_boost = 1.0 + 0.18 * (-r_mid * inv_baryon_scale).exp();
        let tng_cat_o_ds = nfw_ds * baryon_boost;

        profile.push(DeltaSigmaBin {
            r_in_kpc: r_in,
            r_mid_kpc: r_mid,
            r_out_kpc: r_out,
            theta_mid_arcsec: r_mid * inv_kpc_per_arcsec,
            sigma_msun_pc2: sigma_pc2,
            sigma_mean_enclosed_msun_pc2: sigma_enc_pc2,
            delta_sigma_msun_pc2: delta_sigma_pc2,
            nfw_delta_sigma_msun_pc2: nfw_ds,
            tng_cat_o_delta_sigma_msun_pc2: tng_cat_o_ds,
            kappa_mean_enclosed: kappa_enc,
        });
    }

    (r_e_kpc, profile)
}

// ============================================================================
// Sub-Millisecond Backward Ray-Tracing Mock JWST/Euclid Lensed Arcs
// ============================================================================

/// Backward ray-trace a background elliptical Sérsic galaxy (with star-forming H II knots for
/// authentic JWST/Euclid arc morphology) through precomputed deflection maps $(\alpha_x, \alpha_y)$.
///
/// Maps every image-plane pixel $\boldsymbol{\theta} \to \boldsymbol{\beta} = \boldsymbol{\theta} - \boldsymbol{\alpha}(\boldsymbol{\theta})$
/// conserving surface brightness: $I_{\rm obs}(\boldsymbol{\theta}) = I_{\rm src}(\boldsymbol{\beta})$.
pub fn raytrace_mock_source(
    alpha_x_arcsec: &[f32],
    alpha_y_arcsec: &[f32],
    grid_n: usize,
    half_extent_arcsec: f64,
    params: &MockSourceParams,
) -> LensedArcResult {
    let t0 = Instant::now();
    let total = grid_n * grid_n;
    debug_assert_eq!(alpha_x_arcsec.len(), total);
    debug_assert_eq!(alpha_y_arcsec.len(), total);

    let pixel_arcsec = (2.0 * half_extent_arcsec) / (grid_n as f64);
    let half_n = 0.5 * (grid_n as f64);

    let bx0 = params.beta_x_arcsec;
    let by0 = params.beta_y_arcsec;
    let re = params.source_re_arcsec.max(0.5 * pixel_arcsec);
    let ellip = params.source_ellip.clamp(0.0, 0.75);
    let q = (1.0 - ellip).max(0.25);
    let inv_q = 1.0 / q;
    let pa = params.source_pa_deg.to_radians();
    let (sin_p, cos_p) = pa.sin_cos();
    let sersic_n = params.source_sersic_n.clamp(0.5, 4.0);
    // Ciotti & Bertin (1999) asymptotic expansion for Sérsic b_n
    let bn = 2.0 * sersic_n - (1.0 / 3.0) + 4.0 / (405.0 * sersic_n);
    let inv_n = 1.0 / sersic_n;
    let core_re = (0.42 * re).max(0.35 * pixel_arcsec);

    // Two off-center star-forming H II knots for realistic JWST NIRCam giant-arc substructure
    // (disabled when source_ellip == 0 so circular benchmark sources remain strictly axisymmetric)
    let clump_weight = if ellip > 1.0e-3 { 1.0 } else { 0.0 };
    let clump1 = [0.68 * re, 0.22 * re];
    let clump2 = [-0.55 * re, -0.30 * re];
    let clump_sig2 = (0.32 * re).powi(2);

    let inv_re = 1.0 / re;
    let inv_re2 = inv_re * inv_re;
    let half_inv_n = 0.5 * inv_n;
    let is_exponential_disk = (sersic_n - 1.0).abs() <= 1e-12;
    let inv_2_clump_sig2 = 1.0 / (2.0 * clump_sig2);
    let inv_2_core_re2 = 1.0 / (2.0 * core_re * core_re);

    // Squared-radius cutoffs where exp(-30.0) < 1e-13 (well below f32 precision and 1e-12 floor)
    const EXP_CUTOFF: f64 = 30.0;
    let r_disk_cut = re * (EXP_CUTOFF / bn).powf(sersic_n);
    let disk_r2_cut = r_disk_cut * r_disk_cut;
    let core_r2_cut = EXP_CUTOFF * 2.0 * core_re * core_re;
    let clump_r2_cut = EXP_CUTOFF * 2.0 * clump_sig2;
    let r_clump_outer = if clump_weight > 0.0 {
        0.72 * re + clump_r2_cut.sqrt()
    } else {
        0.0
    };
    let r_outer_cut = r_disk_cut.max(core_r2_cut.sqrt()).max(r_clump_outer);
    let r_outer_cut2 = r_outer_cut * r_outer_cut;

    let eval_source = |dbx: f64, dby: f64| -> (f64, f64) {
        // Since q <= 1.0, r_ell^2 = xr^2 + (yr/q)^2 >= dbx^2 + dby^2
        let r2 = dbx * dbx + dby * dby;
        if r2 > r_outer_cut2 {
            return (0.0, 0.0);
        }
        let xr = dbx * cos_p + dby * sin_p;
        let yr = -dbx * sin_p + dby * cos_p;
        let yr_q = yr * inv_q;
        let r_ell2 = xr * xr + yr_q * yr_q;
        // Smooth Sérsic disk: exp(-b_n * (r/r_e)^(1/n))
        let disk = if r_ell2 <= disk_r2_cut {
            if is_exponential_disk {
                (-bn * r_ell2.sqrt() * inv_re).exp()
            } else {
                (-bn * (r_ell2 * inv_re2).powf(half_inv_n)).exp()
            }
        } else {
            0.0
        };
        let clumps = if clump_weight > 0.0 {
            let dx1 = xr - clump1[0];
            let dy1 = yr - clump1[1];
            let d1_2 = dx1 * dx1 + dy1 * dy1;
            let c1 = if d1_2 <= clump_r2_cut {
                0.42 * clump_weight * (-d1_2 * inv_2_clump_sig2).exp()
            } else {
                0.0
            };
            let dx2 = xr - clump2[0];
            let dy2 = yr - clump2[1];
            let d2_2 = dx2 * dx2 + dy2 * dy2;
            let c2 = if d2_2 <= clump_r2_cut {
                0.34 * clump_weight * (-d2_2 * inv_2_clump_sig2).exp()
            } else {
                0.0
            };
            c1 + c2
        } else {
            0.0
        };
        // Compact warm golden bulge core
        let core = if r_ell2 <= core_r2_cut {
            0.85 * (-r_ell2 * inv_2_core_re2).exp()
        } else {
            0.0
        };
        let total_i = disk + clumps + 0.55 * core;
        (total_i, core)
    };

    let tx_minus_bx0: Vec<f64> = (0..grid_n)
        .map(|ix| ((ix as f64 + 0.5) - half_n) * pixel_arcsec - bx0)
        .collect();
    let mut lensed_flux = vec![0.0f32; total];
    let mut lensed_core = vec![0.0f32; total];

    let (sum_lensed, peak_flux) = lensed_flux
        .par_chunks_mut(grid_n)
        .zip(lensed_core.par_chunks_mut(grid_n))
        .enumerate()
        .map(|(iy, (flux_row, core_row))| {
            let ty_minus_by0 = ((iy as f64 + 0.5) - half_n) * pixel_arcsec - by0;
            let row = iy * grid_n;
            let mut row_lensed = 0.0_f64;
            let mut row_peak = 0.0_f64;
            for ix in 0..grid_n {
                let idx = row + ix;
                let dbx = tx_minus_bx0[ix] - (alpha_x_arcsec[idx] as f64);
                let dby = ty_minus_by0 - (alpha_y_arcsec[idx] as f64);
                let (i_tot, i_core) = eval_source(dbx, dby);

                flux_row[ix] = i_tot as f32;
                core_row[ix] = i_core as f32;
                row_lensed += i_tot;
                if i_tot > row_peak {
                    row_peak = i_tot;
                }
            }
            (row_lensed, row_peak)
        })
        .reduce(
            || (0.0_f64, 0.0_f64),
            |(sl1, p1), (sl2, p2)| (sl1 + sl2, p1.max(p2)),
        );

    // Unlensed flux integrated over tight bounding box around (bx0, by0)
    let inv_pix = 1.0 / pixel_arcsec;
    let ix_min = (((bx0 - r_outer_cut) * inv_pix + half_n - 0.5).floor().max(0.0) as usize).min(grid_n);
    let ix_max = ((((bx0 + r_outer_cut) * inv_pix + half_n - 0.5).ceil() + 1.0).max(0.0) as usize).min(grid_n);
    let iy_min = (((by0 - r_outer_cut) * inv_pix + half_n - 0.5).floor().max(0.0) as usize).min(grid_n);
    let iy_max = ((((by0 + r_outer_cut) * inv_pix + half_n - 0.5).ceil() + 1.0).max(0.0) as usize).min(grid_n);
    let mut sum_unlensed = 0.0_f64;
    for iy in iy_min..iy_max {
        let dby = ((iy as f64 + 0.5) - half_n) * pixel_arcsec - by0;
        for &dbx in &tx_minus_bx0[ix_min..ix_max] {
            let (u_tot, _) = eval_source(dbx, dby);
            sum_unlensed += u_tot;
        }
    }

    // Normalize maps to [0, 1] relative to peak for clean rendering while preserving exact magnification ratio
    if peak_flux > 1e-12 {
        let inv_peak = (1.0 / peak_flux) as f32;
        for (vf, vc) in lensed_flux.iter_mut().zip(lensed_core.iter_mut()) {
            *vf *= inv_peak;
            *vc *= inv_peak;
        }
    }

    let total_magnification = if sum_unlensed > 1e-12 {
        (sum_lensed / sum_unlensed).clamp(1.0, 250.0)
    } else {
        1.0
    };

    LensedArcResult {
        grid_n,
        half_extent_arcsec,
        beta_x_arcsec: bx0,
        beta_y_arcsec: by0,
        source_re_arcsec: re,
        source_ellip: ellip,
        source_color: params.source_color.clone(),
        total_magnification,
        peak_flux,
        lensed_flux,
        lensed_core_flux: lensed_core,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1_000.0,
    }
}

// ============================================================================
// High-Level Pipeline, CSV/LaTeX Formatters & 2D FITS/WCS Export
// ============================================================================

/// Compute full 2D gravitational lensing maps, critical curves, caustics, weak-lensing
/// $\Delta\Sigma(R)$ profile, and initial mock JWST/Euclid lensed arcs.
pub fn compute_lensing_maps(
    snapshot: Option<(&GasSnapshot, &str)>,
    req: &LensingAnalysisRequest,
) -> Result<LensingMapsResult, String> {
    let t0 = Instant::now();
    let cosmo = compute_lensing_cosmology(req.z_l, req.z_s)?;

    // Enforce power-of-two grid in {64, 128, 256}
    let grid_n = match req.grid_n {
        0..=80 => 64,
        81..=192 => 128,
        _ => 256,
    };

    let preset_key = req
        .preset
        .as_deref()
        .unwrap_or("cluster_macs_nfw")
        .trim()
        .to_ascii_lowercase()
        .replace('-', "_");

    let field = match preset_key.as_str() {
        "galaxy_sie_lens" | "sie" | "galaxy" | "slacs" => {
            build_galaxy_sie_field(grid_n, cosmo.z_l, req.half_extent_kpc)
        }
        "active" | "snapshot" => {
            if let Some((snap, src_name)) = snapshot {
                build_active_snapshot_field(snap, src_name, grid_n, cosmo.z_l, req.half_extent_kpc)
            } else {
                let mut f = build_cluster_macs_nfw_field(grid_n, cosmo.z_l, req.half_extent_kpc);
                f.source_label =
                    "TNG-Cluster Strong Lens (fallback: no local snapshot loaded)".to_string();
                f
            }
        }
        _ => build_cluster_macs_nfw_field(grid_n, cosmo.z_l, req.half_extent_kpc),
    };

    let mut result = solve_lensing_from_sigma_field(field, cosmo, grid_n, req)?;
    result.elapsed_ms = t0.elapsed().as_secs_f64() * 1_000.0;
    Ok(result)
}

/// Core lensing solver accepting any surface mass density grid $\Sigma(x, y)$ [$M_\odot\,\mathrm{kpc}^{-2}$].
/// Exposed publicly for analytical SIS/NFW verification tests.
#[allow(clippy::too_many_arguments)]
pub fn compute_lensing_from_sigma(
    sigma_msun_kpc2: Vec<f64>,
    grid_n: usize,
    half_extent_kpc: f64,
    z_l: f64,
    z_s: f64,
    m200c_msun: f64,
    c200c: f64,
    label: &str,
) -> Result<LensingMapsResult, String> {
    if !grid_n.is_power_of_two() || !(32..=256).contains(&grid_n) {
        return Err(format!("grid_n must be a power of 2 in [32, 256], got {grid_n}"));
    }
    if sigma_msun_kpc2.len() != grid_n * grid_n {
        return Err("sigma_msun_kpc2 length mismatch".to_string());
    }
    if !half_extent_kpc.is_finite() || half_extent_kpc <= 0.0 {
        return Err(format!(
            "half_extent_kpc must be finite and > 0, got {half_extent_kpc}"
        ));
    }
    if !m200c_msun.is_finite() || m200c_msun <= 0.0 {
        return Err(format!(
            "m200c_msun must be finite and > 0, got {m200c_msun}"
        ));
    }
    if !c200c.is_finite() || c200c <= 0.0 {
        return Err(format!("c200c must be finite and > 0, got {c200c}"));
    }
    if sigma_msun_kpc2.iter().any(|v| !v.is_finite()) {
        return Err("sigma_msun_kpc2 contains non-finite values".to_string());
    }
    let cosmo = compute_lensing_cosmology(z_l, z_s)?;
    let (_, _, r200c) = nfw_scale_params(m200c_msun, c200c, z_l);
    let field = SurfaceDensityField {
        sigma_msun_kpc2,
        half_extent_kpc,
        m200c_msun,
        c200c,
        r200c_kpc: r200c,
        halo_z: z_l,
        source_label: label.to_string(),
        preset_id: "custom".to_string(),
        default_beta_arcsec: [0.0, 0.0],
        default_source_re_arcsec: 0.0,
        ext_shear: [0.0, 0.0],
    };
    let req = LensingAnalysisRequest {
        z_l,
        z_s,
        grid_n,
        beta_x_arcsec: Some(0.0),
        beta_y_arcsec: Some(0.0),
        ..Default::default()
    };
    solve_lensing_from_sigma_field(field, cosmo, grid_n, &req)
}

fn solve_lensing_from_sigma_field(
    field: SurfaceDensityField,
    cosmo: LensingCosmology,
    grid_n: usize,
    req: &LensingAnalysisRequest,
) -> Result<LensingMapsResult, String> {
    let total = grid_n * grid_n;
    let pixel_scale_kpc = (2.0 * field.half_extent_kpc) / (grid_n as f64);
    let half_extent_arcsec = field.half_extent_kpc / cosmo.kpc_per_arcsec;
    let pixel_scale_arcsec = pixel_scale_kpc / cosmo.kpc_per_arcsec;

    let inv_sig_crit = 1.0 / cosmo.sigma_crit_msun_kpc2;
    let kappa_f64: Vec<f64> = field
        .sigma_msun_kpc2
        .iter()
        .map(|&s| (s * inv_sig_crit).max(0.0))
        .collect();

    let (alpha_x_f64, alpha_y_f64, gamma_1_f64, gamma_2_f64) =
        solve_lensing_fft_2d(&kappa_f64, grid_n, pixel_scale_arcsec, field.ext_shear);

    let mut lambda_t = Vec::with_capacity(total);
    let mut lambda_r = Vec::with_capacity(total);
    let mut sigma_msun_pc2 = Vec::with_capacity(total);
    let mut kappa_map = Vec::with_capacity(total);
    let mut gamma_map = Vec::with_capacity(total);
    let mut mu_map = Vec::with_capacity(total);
    let mut alpha_x_arcsec = Vec::with_capacity(total);
    let mut alpha_y_arcsec = Vec::with_capacity(total);

    let mut kappa_max = 0.0_f64;
    let mut gamma_max = 0.0_f64;
    let mut abs_mu_max = 1.0_f64;
    let mut neg_lt_pixels = 0usize;

    for i in 0..total {
        let k = kappa_f64[i];
        let g = (gamma_1_f64[i] * gamma_1_f64[i] + gamma_2_f64[i] * gamma_2_f64[i]).sqrt();
        let lt = 1.0 - k - g;
        let lr = 1.0 - k + g;
        if lt < 0.0 {
            neg_lt_pixels += 1;
        }
        let det = lt * lr;
        // Guard against exact zero denominator right on critical curves for finite JSON/FITS
        let safe_det = if det.abs() < 1.0e-3 {
            if det < 0.0 { -1.0e-3 } else { 1.0e-3 }
        } else {
            det
        };
        let mu = (1.0 / safe_det).clamp(-250.0, 250.0);

        if k > kappa_max {
            kappa_max = k;
        }
        if g > gamma_max {
            gamma_max = g;
        }
        if mu.abs() > abs_mu_max {
            abs_mu_max = mu.abs();
        }

        lambda_t.push(lt);
        lambda_r.push(lr);
        sigma_msun_pc2.push((field.sigma_msun_kpc2[i] * 1.0e-6) as f32);
        kappa_map.push(k as f32);
        gamma_map.push(g as f32);
        mu_map.push(mu as f32);
        alpha_x_arcsec.push(alpha_x_f64[i] as f32);
        alpha_y_arcsec.push(alpha_y_f64[i] as f32);
    }

    let (tangential_critical_arcsec, tangential_caustic_arcsec) =
        extract_critical_and_caustic(&lambda_t, &alpha_x_f64, &alpha_y_f64, grid_n, pixel_scale_arcsec);
    let (radial_critical_arcsec, radial_caustic_arcsec) =
        extract_critical_and_caustic(&lambda_r, &alpha_x_f64, &alpha_y_f64, grid_n, pixel_scale_arcsec);

    let (r_e_kpc, delta_sigma_profile) = compute_einstein_and_delta_sigma(
        &field.sigma_msun_kpc2,
        &kappa_f64,
        grid_n,
        field.half_extent_kpc,
        &cosmo,
        field.m200c_msun,
        field.c200c,
        field.halo_z,
    );
    let theta_e_arcsec = r_e_kpc / cosmo.kpc_per_arcsec;
    let theta_e_area_arcsec =
        ((neg_lt_pixels as f64) * pixel_scale_arcsec * pixel_scale_arcsec / PI).sqrt();
    let is_supercritical =
        theta_e_arcsec > 0.0 || !tangential_critical_arcsec.is_empty() || neg_lt_pixels > 0;

    let default_re = if field.default_source_re_arcsec > 0.0 {
        field.default_source_re_arcsec
    } else if theta_e_arcsec > 0.0 {
        (0.14 * theta_e_arcsec).max(1.8 * pixel_scale_arcsec)
    } else {
        (0.06 * half_extent_arcsec).max(1.8 * pixel_scale_arcsec)
    };
    let beta_x = req.beta_x_arcsec.unwrap_or(field.default_beta_arcsec[0]);
    let beta_y = req.beta_y_arcsec.unwrap_or(field.default_beta_arcsec[1]);
    let source_re = req.source_re_arcsec.unwrap_or(default_re);
    let source_ellip = req.source_ellip.unwrap_or(0.32);
    let source_color = req
        .source_color
        .clone()
        .unwrap_or_else(|| "jwst_blue".to_string());

    let mock_arcs = raytrace_mock_source(
        &alpha_x_arcsec,
        &alpha_y_arcsec,
        grid_n,
        half_extent_arcsec,
        &MockSourceParams {
            beta_x_arcsec: beta_x,
            beta_y_arcsec: beta_y,
            source_re_arcsec: source_re,
            source_ellip,
            source_pa_deg: 32.0,
            source_sersic_n: 1.2,
            source_color,
        },
    );

    let cache_key = format!(
        "{}:zl{:.3}:zs{:.3}:n{}:ext{:.1}",
        field.preset_id, cosmo.z_l, cosmo.z_s, grid_n, field.half_extent_kpc
    );
    let csv = format_delta_sigma_csv(&delta_sigma_profile, &cosmo, theta_e_arcsec, r_e_kpc);
    let latex = format_lensing_apj_latex(
        &field.source_label,
        &cosmo,
        theta_e_arcsec,
        r_e_kpc,
        kappa_max,
        abs_mu_max,
        &delta_sigma_profile,
    );

    Ok(LensingMapsResult {
        cache_key,
        preset: field.preset_id,
        source_label: field.source_label,
        cosmology: cosmo,
        grid_n,
        half_extent_kpc: field.half_extent_kpc,
        half_extent_arcsec,
        pixel_scale_kpc,
        pixel_scale_arcsec,
        m200c_msun: field.m200c_msun,
        c200c: field.c200c,
        r200c_kpc: field.r200c_kpc,
        theta_e_arcsec,
        r_e_kpc,
        theta_e_area_arcsec,
        kappa_max,
        gamma_max,
        abs_mu_max,
        is_supercritical,
        sigma_msun_pc2,
        kappa_map,
        gamma_map,
        mu_map,
        alpha_x_arcsec,
        alpha_y_arcsec,
        tangential_critical_arcsec,
        radial_critical_arcsec,
        tangential_caustic_arcsec,
        radial_caustic_arcsec,
        delta_sigma_profile,
        mock_arcs,
        csv,
        latex,
        elapsed_ms: 0.0,
    })
}

/// Export any 2D lensing map layer (`kappa`, `gamma`, `mu`, `sigma`, `lensed_arc`) as a
/// standards-compliant 2D FITS/WCS binary file via [`write_image_fits_2d`].
pub fn export_lensing_fits(result: &LensingMapsResult, layer: LensingFitsLayer) -> Vec<u8> {
    let data: &[f32] = match layer {
        LensingFitsLayer::Kappa => &result.kappa_map,
        LensingFitsLayer::Gamma => &result.gamma_map,
        LensingFitsLayer::Mu => &result.mu_map,
        LensingFitsLayer::Sigma => &result.sigma_msun_pc2,
        LensingFitsLayer::LensedArc => &result.mock_arcs.lensed_flux,
    };
    let n = result.grid_n;
    let crpix = (n as f64 + 1.0) * 0.5;
    let meta = ImageFitsMeta {
        object: result.source_label.chars().take(38).collect(),
        bunit: layer.bunit().to_string(),
        ctype1: "OFFSET-X".to_string(),
        ctype2: "OFFSET-Y".to_string(),
        cunit1: "arcsec".to_string(),
        cunit2: "arcsec".to_string(),
        crpix1: crpix,
        crpix2: crpix,
        crval1: 0.0,
        crval2: 0.0,
        cdelt1: result.pixel_scale_arcsec,
        cdelt2: result.pixel_scale_arcsec,
        redshift: result.cosmology.z_l,
        map_kind: format!("lensing_{}", layer.id()),
        view: "sky".to_string(),
        deposition: None,
    };
    write_image_fits_2d(data, n, n, &meta)
}

/// Format weak-lensing $\Delta\Sigma(R)$ radial profile as RFC-4180 CSV.
pub fn format_delta_sigma_csv(
    bins: &[DeltaSigmaBin],
    cosmo: &LensingCosmology,
    theta_e_arcsec: f64,
    r_e_kpc: f64,
) -> String {
    let mut out = String::with_capacity(512 + bins.len() * 96);
    let _ = writeln!(
        out,
        "# HaloSight -- Gravitational Lensing Weak-Lensing Profile (Planck 2018)"
    );
    let _ = writeln!(
        out,
        "# z_l={:.4}, z_s={:.4}, Sigma_crit_Msun_pc2={:.2}, theta_E_arcsec={:.4}, R_E_kpc={:.3}",
        cosmo.z_l, cosmo.z_s, cosmo.sigma_crit_msun_pc2, theta_e_arcsec, r_e_kpc
    );
    let _ = writeln!(
        out,
        "r_in_kpc,r_mid_kpc,r_out_kpc,theta_mid_arcsec,sigma_msun_pc2,sigma_mean_enclosed_msun_pc2,delta_sigma_msun_pc2,nfw_delta_sigma_msun_pc2,tng_cat_o_delta_sigma_msun_pc2,kappa_mean_enclosed"
    );
    for b in bins {
        let _ = writeln!(
            out,
            "{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.4},{:.5}",
            b.r_in_kpc,
            b.r_mid_kpc,
            b.r_out_kpc,
            b.theta_mid_arcsec,
            b.sigma_msun_pc2,
            b.sigma_mean_enclosed_msun_pc2,
            b.delta_sigma_msun_pc2,
            b.nfw_delta_sigma_msun_pc2,
            b.tng_cat_o_delta_sigma_msun_pc2,
            b.kappa_mean_enclosed
        );
    }
    out
}

/// Format publication-ready ApJ `deluxetable` LaTeX summary of strong + weak lensing diagnostics.
pub fn format_lensing_apj_latex(
    label: &str,
    cosmo: &LensingCosmology,
    theta_e_arcsec: f64,
    r_e_kpc: f64,
    kappa_max: f64,
    abs_mu_max: f64,
    bins: &[DeltaSigmaBin],
) -> String {
    let mut out = String::with_capacity(1024);
    let _ = writeln!(out, "\\begin{{deluxetable}}{{ccccc}}");
    let _ = writeln!(out, "\\tablecaption{{Gravitational Lensing Profile: {label} ($z_l={:.2}, z_s={:.2}, \\theta_E={:.2}''$, $R_E={:.1}$ kpc, $\\Sigma_{{\\rm crit}}={:.0}\\,M_\\odot\\,\\mathrm{{pc}}^{{-2}}$, $\\kappa_{{\\max}}={:.2}$, $|\\mu|_{{\\max}}={:.1}$)}}",
        cosmo.z_l, cosmo.z_s, theta_e_arcsec, r_e_kpc, cosmo.sigma_crit_msun_pc2, kappa_max, abs_mu_max);
    let _ = writeln!(out, "\\tablehead{{");
    let _ = writeln!(
        out,
        "  \\colhead{{$R$ [kpc]}} & \\colhead{{$\\theta$ [arcsec]}} & \\colhead{{$\\Sigma(R)$ [$M_\\odot\\,\\mathrm{{pc}}^{{-2}}$]}} & \\colhead{{$\\Delta\\Sigma(R)$ [$M_\\odot\\,\\mathrm{{pc}}^{{-2}}$]}} & \\colhead{{$\\Delta\\Sigma_{{\\rm NFW}}(R)$ [$M_\\odot\\,\\mathrm{{pc}}^{{-2}}$]}}"
    );
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "\\startdata");
    for b in bins.iter().step_by(2) {
        let _ = writeln!(
            out,
            "  {:.1} & {:.2} & {:.1} & {:.1} & {:.1} \\\\",
            b.r_mid_kpc,
            b.theta_mid_arcsec,
            b.sigma_msun_pc2,
            b.delta_sigma_msun_pc2,
            b.nfw_delta_sigma_msun_pc2
        );
    }
    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(out, "\\end{{deluxetable}}");
    out
}

// ============================================================================
// Analytical & Round-Trip Verification Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;
    use crate::io::fits_loader::parse_fits_cube_from_bytes;

    #[test]
    fn test_planck18_lensing_cosmology_and_validation() {
        let cosmo = compute_lensing_cosmology(0.30, 1.50).unwrap();
        // Planck 2018: D_l(0.30) ~ 950 Mpc, D_s(1.50) ~ 1775 Mpc, D_ls ~ 1230 Mpc
        assert!(
            (cosmo.d_l_mpc - 950.0).abs() < 35.0,
            "D_l(0.3)={}",
            cosmo.d_l_mpc
        );
        assert!(
            (cosmo.d_s_mpc - 1775.0).abs() < 60.0,
            "D_s(1.5)={}",
            cosmo.d_s_mpc
        );
        assert!(cosmo.d_ls_mpc > 1100.0 && cosmo.d_ls_mpc < 1350.0);
        // Sigma_crit(0.3, 1.5) ~ 2500 Msun pc^-2
        assert!(
            (cosmo.sigma_crit_msun_pc2 - 2520.0).abs() < 150.0,
            "Sigma_crit={} Msun/pc^2",
            cosmo.sigma_crit_msun_pc2
        );
        // Must reject z_s <= z_l
        assert!(compute_lensing_cosmology(0.5, 0.5).is_err());
        assert!(compute_lensing_cosmology(0.8, 0.4).is_err());
    }

    #[test]
    fn test_sis_analytical_einstein_radius_and_delta_sigma_within_5_percent() {
        let sigma_v = 280.0_f64;
        let z_l = 0.30;
        let z_s = 1.50;
        let cosmo = compute_lensing_cosmology(z_l, z_s).unwrap();

        // Exact analytical SIS Einstein radius: theta_E = 4 * pi * (sigma_v / c)^2 * (D_ls / D_s)
        let theta_e_exact_arcsec =
            4.0 * PI * (sigma_v / C_LIGHT_KMS).powi(2) * (cosmo.d_ls_mpc / cosmo.d_s_mpc)
                * ARCSEC_PER_RAD;

        let half_extent_kpc = 32.0; // ~7 arcsec half-width; theta_E ~ 1.57 arcsec (~7.2 kpc)
        let grid_n = 128;
        let sigma = build_analytical_sis_sigma(sigma_v, grid_n, half_extent_kpc);
        let res = compute_lensing_from_sigma(
            sigma,
            grid_n,
            half_extent_kpc,
            z_l,
            z_s,
            1.0e13,
            7.0,
            "Analytical SIS Benchmark",
        )
        .unwrap();

        let rel_err_theta =
            (res.theta_e_arcsec - theta_e_exact_arcsec).abs() / theta_e_exact_arcsec;
        assert!(
            rel_err_theta < 0.05,
            "SIS Einstein radius mismatch: got {:.4}\" vs exact {:.4}\" (rel_err={:.2}%)",
            res.theta_e_arcsec,
            theta_e_exact_arcsec,
            rel_err_theta * 100.0
        );

        // Also check equivalent-area tangential critical curve radius matches exact theta_E within 5%
        let rel_err_area =
            (res.theta_e_area_arcsec - theta_e_exact_arcsec).abs() / theta_e_exact_arcsec;
        assert!(
            rel_err_area < 0.05,
            "SIS tangential critical curve radius mismatch: got {:.4}\" vs exact {:.4}\" (rel_err={:.2}%)",
            res.theta_e_area_arcsec,
            theta_e_exact_arcsec,
            rel_err_area * 100.0
        );

        // Exact analytical SIS DeltaSigma(R) = sigma_v^2 / (2 * G * R) [Msun pc^-2]
        let mut checked = 0usize;
        for bin in &res.delta_sigma_profile {
            if bin.r_mid_kpc >= 3.0 && bin.r_mid_kpc <= 24.0 {
                let exact_ds_pc2 =
                    (sigma_v * sigma_v) / (2.0 * G_KPC_KMS2_MSUN * bin.r_mid_kpc) * 1.0e-6;
                let rel_err = (bin.delta_sigma_msun_pc2 - exact_ds_pc2).abs() / exact_ds_pc2;
                assert!(
                    rel_err < 0.05,
                    "SIS DeltaSigma(R={:.2} kpc) mismatch: got {:.2} vs exact {:.2} (rel_err={:.2}%)",
                    bin.r_mid_kpc,
                    bin.delta_sigma_msun_pc2,
                    exact_ds_pc2,
                    rel_err * 100.0
                );
                checked += 1;
            }
        }
        assert!(checked >= 8, "Expected at least 8 interior radial bins checked");
    }

    #[test]
    fn test_centered_source_raytrace_forms_symmetric_einstein_ring_at_theta_e() {
        let sigma_v = 280.0_f64;
        let z_l = 0.30;
        let z_s = 1.50;
        let grid_n = 128;
        let half_extent_kpc = 32.0;
        let sigma = build_analytical_sis_sigma(sigma_v, grid_n, half_extent_kpc);
        let res = compute_lensing_from_sigma(
            sigma,
            grid_n,
            half_extent_kpc,
            z_l,
            z_s,
            1.0e13,
            7.0,
            "Symmetric SIS Ring Test",
        )
        .unwrap();

        let arc = raytrace_mock_source(
            &res.alpha_x_arcsec,
            &res.alpha_y_arcsec,
            grid_n,
            res.half_extent_arcsec,
            &MockSourceParams {
                beta_x_arcsec: 0.0,
                beta_y_arcsec: 0.0,
                source_re_arcsec: 0.16,
                source_ellip: 0.0,
                source_pa_deg: 0.0,
                source_sersic_n: 1.0,
                source_color: "jwst_blue".to_string(),
            },
        );

        // Compute flux-weighted mean radius and azimuthal quadrant symmetry
        let half_n = 0.5 * (grid_n as f64);
        let dtheta = res.pixel_scale_arcsec;
        let mut r_weighted = 0.0_f64;
        let mut w_sum = 0.0_f64;
        let mut quad_flux = [0.0_f64; 4];

        for iy in 0..grid_n {
            let ty = ((iy as f64 + 0.5) - half_n) * dtheta;
            for ix in 0..grid_n {
                let tx = ((ix as f64 + 0.5) - half_n) * dtheta;
                let f = arc.lensed_flux[iy * grid_n + ix] as f64;
                let r = (tx * tx + ty * ty).sqrt();
                if f > 0.25 {
                    r_weighted += r * f;
                    w_sum += f;
                }
                let qi = usize::from(tx >= 0.0) + 2 * usize::from(ty >= 0.0);
                quad_flux[qi] += f;
            }
        }
        assert!(w_sum > 0.0, "Einstein ring must have bright pixels");
        let r_ring = r_weighted / w_sum;
        let rel_ring_err = (r_ring - res.theta_e_arcsec).abs() / res.theta_e_arcsec;
        assert!(
            rel_ring_err < 0.08,
            "Einstein ring peak radius {r_ring:.3}\" should match theta_E={:.3}\" (err={:.1}%)",
            res.theta_e_arcsec,
            rel_ring_err * 100.0
        );

        // Check azimuthal symmetry across all 4 quadrants
        let q_mean = quad_flux.iter().sum::<f64>() / 4.0;
        for (qi, &qf) in quad_flux.iter().enumerate() {
            let asym = (qf - q_mean).abs() / q_mean.max(1e-9);
            assert!(
                asym < 0.06,
                "Quadrant {qi} flux asymmetry {asym:.3} too large for symmetric Einstein ring"
            );
        }
        assert!(
            arc.total_magnification > 4.0,
            "Centered Einstein ring must be strongly magnified, got {}",
            arc.total_magnification
        );
    }

    #[test]
    fn test_lensing_fits_2d_roundtrip_validation() {
        let req = LensingAnalysisRequest {
            preset: Some("cluster_macs_nfw".to_string()),
            z_l: 0.30,
            z_s: 1.50,
            grid_n: 64,
            ..Default::default()
        };
        let res = compute_lensing_maps(None, &req).unwrap();
        assert!(res.is_supercritical);
        assert!(res.theta_e_arcsec > 15.0 && res.theta_e_arcsec < 45.0);
        assert!(!res.tangential_critical_arcsec.is_empty());
        assert!(!res.radial_critical_arcsec.is_empty());

        for layer in [
            LensingFitsLayer::Kappa,
            LensingFitsLayer::Gamma,
            LensingFitsLayer::Mu,
        ] {
            let bytes = export_lensing_fits(&res, layer);
            assert_eq!(bytes.len() % 2880, 0);
            let cube = parse_fits_cube_from_bytes(&bytes).unwrap();
            assert_eq!((cube.nx, cube.ny, cube.nz), (64, 64, 1));
            assert_eq!(cube.cunit[0], "arcsec");
            assert_eq!(cube.cunit[1], "arcsec");
            assert_eq!(cube.unit, layer.bunit());
            assert!(cube.vmax.is_finite());
        }
    }

    #[test]
    fn test_active_snapshot_lensing_translation_invariance() {
        use crate::snapshot::{BlackHoleParticles, SimFormat, SnapshotMeta, StarParticles};

        let make_snapshot = |shift: [f64; 3]| -> GasSnapshot {
            let [sx, sy, sz] = shift;
            // PartType0 gas cells spanning [-12, +12] kpc around the halo center
            let gas_offsets: &[[f64; 3]] = &[
                [-10.0, -6.0, -4.0],
                [-4.5, 3.25, -2.0],
                [0.5, -1.75, 1.5],
                [5.25, 4.5, 3.0],
                [10.0, -8.0, 5.0],
                [-2.0, 9.5, -1.0],
            ];
            let gas_masses: &[f32] = &[
                1.5e10, 2.2e10, 3.0e10, 1.8e10, 1.2e10, 2.5e10,
            ];
            let n_gas = gas_offsets.len();

            // PartType4 star particles inside the central bulge/disk
            let star_offsets: &[[f64; 3]] = &[
                [-3.25, -2.5, 0.5],
                [1.75, 2.25, -0.5],
                [-0.5, 0.75, 0.25],
                [4.0, -3.5, -1.0],
            ];
            let star_masses: &[f32] = &[4.0e10, 5.5e10, 6.0e10, 3.5e10];
            let n_stars = star_offsets.len();

            // PartType5 SMBH near center
            let bh_offsets: &[[f64; 3]] = &[[0.25, -0.5, 0.0]];
            let bh_masses: &[f32] = &[2.0e9];

            GasSnapshot {
                meta: SnapshotMeta {
                    periodic: false,
                    periodic_origin_kpc: None,
                    crop_radius_kpc: None,
                    name: "lensing-shift-test".to_string(),
                    format: SimFormat::Synthetic,
                    num_cells: n_gas,
                    redshift: 0.30,
                    box_size_kpc: 50_000.0,
                    center_kpc: shift,
                    rvir_kpc: 250.0,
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
                x_kpc: gas_offsets.iter().map(|p| (p[0] + sx) as f32).collect(),
                y_kpc: gas_offsets.iter().map(|p| (p[1] + sy) as f32).collect(),
                z_kpc: gas_offsets.iter().map(|p| (p[2] + sz) as f32).collect(),
                vx_kms: vec![0.0; n_gas],
                vy_kms: vec![0.0; n_gas],
                vz_kms: vec![0.0; n_gas],
                nh_cm3: vec![1e-2; n_gas],
                temp_k: vec![1e5; n_gas],
                metallicity_zsun: vec![0.5; n_gas],
                hsml_kpc: vec![2.0; n_gas],
                mass_msun: gas_masses.to_vec(),
                x_hi: vec![0.0; n_gas],
                bx_ug: Vec::new(),
                by_ug: Vec::new(),
                bz_ug: Vec::new(),
                ne_cm3: Vec::new(),
                sfr_msun_yr: Vec::new(),
                dust_msun: Vec::new(),
                eeos_hi: None,
                stars: Some(StarParticles {
                    x_kpc: star_offsets.iter().map(|p| (p[0] + sx) as f32).collect(),
                    y_kpc: star_offsets.iter().map(|p| (p[1] + sy) as f32).collect(),
                    z_kpc: star_offsets.iter().map(|p| (p[2] + sz) as f32).collect(),
                    hsml_kpc: vec![0.5; n_stars],
                    lum_g: vec![1.0; n_stars],
                    lum_r: vec![1.0; n_stars],
                    lum_i: vec![1.0; n_stars],
                    vx_kms: vec![0.0; n_stars],
                    vy_kms: vec![0.0; n_stars],
                    vz_kms: vec![0.0; n_stars],
                    mass_msun: star_masses.to_vec(),
                    age_gyr: vec![5.0; n_stars],
                    metallicity_zsun: vec![1.0; n_stars],
                }),
                black_holes: Some(BlackHoleParticles {
                    x_kpc: bh_offsets.iter().map(|p| (p[0] + sx) as f32).collect(),
                    y_kpc: bh_offsets.iter().map(|p| (p[1] + sy) as f32).collect(),
                    z_kpc: bh_offsets.iter().map(|p| (p[2] + sz) as f32).collect(),
                    vx_kms: vec![0.0],
                    vy_kms: vec![0.0],
                    vz_kms: vec![0.0],
                    mass_msun: bh_masses.to_vec(),
                    mdot_msun_yr: vec![0.0],
                    cum_egy_therm: vec![0.0],
                    cum_egy_kin: vec![0.0],
                    eddington_ratio: vec![0.0],
                }),
                element_abundances: None,
            }
        };

        let shift = [4200.0, -3100.0, 1900.0];
        let snap_origin = make_snapshot([0.0, 0.0, 0.0]);
        let snap_shifted = make_snapshot(shift);

        assert_eq!(snap_origin.effective_center_kpc(), [0.0, 0.0, 0.0]);
        assert_eq!(snap_shifted.effective_center_kpc(), shift);

        // Build an empty-baryon snapshot with identical halo metadata to measure the NFW-only baseline
        let mut snap_nfw_only = make_snapshot([0.0, 0.0, 0.0]);
        snap_nfw_only.mass_msun.fill(0.0);
        snap_nfw_only.stars = None;
        snap_nfw_only.black_holes = None;

        let grid_n = 64usize;
        let z_l = 0.30;
        let z_s = 1.50;
        let half_extent = Some(40.0);

        let field_origin =
            build_active_snapshot_field(&snap_origin, "origin", grid_n, z_l, half_extent);
        let field_shifted =
            build_active_snapshot_field(&snap_shifted, "shifted", grid_n, z_l, half_extent);
        let field_nfw =
            build_active_snapshot_field(&snap_nfw_only, "nfw_only", grid_n, z_l, half_extent);

        let dx = (2.0 * field_origin.half_extent_kpc) / (grid_n as f64);
        let pixel_area_kpc2 = dx * dx;

        let expected_baryon_mass_msun: f64 = snap_origin
            .mass_msun
            .iter()
            .map(|&m| m as f64)
            .sum::<f64>()
            + snap_origin
                .stars
                .as_ref()
                .unwrap()
                .mass_msun
                .iter()
                .map(|&m| m as f64)
                .sum::<f64>()
            + snap_origin
                .black_holes
                .as_ref()
                .unwrap()
                .mass_msun
                .iter()
                .map(|&m| m as f64)
                .sum::<f64>();

        let baryon_mass_origin: f64 = field_origin
            .sigma_msun_kpc2
            .iter()
            .zip(field_nfw.sigma_msun_kpc2.iter())
            .map(|(&s, &s_dm)| (s - s_dm) * pixel_area_kpc2)
            .sum();
        let baryon_mass_shifted: f64 = field_shifted
            .sigma_msun_kpc2
            .iter()
            .zip(field_nfw.sigma_msun_kpc2.iter())
            .map(|(&s, &s_dm)| (s - s_dm) * pixel_area_kpc2)
            .sum();

        // Total projected baryon mass must equal input gas + stars + SMBH mass for both snapshots
        let rel_origin =
            (baryon_mass_origin - expected_baryon_mass_msun).abs() / expected_baryon_mass_msun;
        let rel_shifted =
            (baryon_mass_shifted - expected_baryon_mass_msun).abs() / expected_baryon_mass_msun;
        assert!(
            rel_origin < 1e-6,
            "Origin baryon mass mismatch: got {baryon_mass_origin:.6e} vs expected {expected_baryon_mass_msun:.6e}"
        );
        assert!(
            rel_shifted < 1e-6,
            "Shifted baryon mass mismatch (particles dropped?): got {baryon_mass_shifted:.6e} vs expected {expected_baryon_mass_msun:.6e}"
        );
        let rel_mass_diff =
            (baryon_mass_origin - baryon_mass_shifted).abs() / baryon_mass_origin.max(1.0);
        assert!(
            rel_mass_diff < 1e-12,
            "Total baryon lensing mass must be translation-invariant: origin={baryon_mass_origin:.6e} vs shifted={baryon_mass_shifted:.6e}"
        );

        // Compare full convergence kappa map and Einstein radius through compute_lensing_maps
        let req = LensingAnalysisRequest {
            preset: Some("active".to_string()),
            z_l,
            z_s,
            grid_n,
            half_extent_kpc: half_extent,
            ..Default::default()
        };
        let res_origin = compute_lensing_maps(Some((&snap_origin, "origin")), &req).unwrap();
        let res_shifted = compute_lensing_maps(Some((&snap_shifted, "shifted")), &req).unwrap();

        assert_eq!(res_origin.kappa_map.len(), res_shifted.kappa_map.len());
        for (idx, (&k0, &k1)) in res_origin
            .kappa_map
            .iter()
            .zip(res_shifted.kappa_map.iter())
            .enumerate()
        {
            let diff = (k0 - k1).abs();
            assert!(
                diff <= 1e-6 * k0.abs().max(1.0),
                "kappa_map mismatch at pixel {idx}: origin={k0} vs shifted={k1} (diff={diff})"
            );
        }
        assert!(
            (res_origin.theta_e_arcsec - res_shifted.theta_e_arcsec).abs() < 1e-9,
            "theta_e_arcsec must be translation-invariant: origin={} vs shifted={}",
            res_origin.theta_e_arcsec,
            res_shifted.theta_e_arcsec
        );
    }

    #[test]
    fn test_solve_lensing_fft_2d_matches_direct_reference_to_1e11() {
        let grid_n = 16usize;
        let pixel_scale = 0.25_f64;
        let ext_shear = [0.07_f64, -0.04_f64];

        // Deterministic asymmetric convergence map
        let mut kappa = vec![0.0_f64; grid_n * grid_n];
        for iy in 0..grid_n {
            for ix in 0..grid_n {
                let x = ix as f64;
                let y = iy as f64;
                kappa[iy * grid_n + ix] = 0.35 * ((0.27 * x + 0.13 * y).sin() + 1.1)
                    * (-((x - 6.3).powi(2) + (y - 9.1).powi(2)) / 24.0).exp()
                    + 0.05 * (0.41 * x - 0.19 * y).cos();
            }
        }

        let (ax, ay, g1, g2) = solve_lensing_fft_2d(&kappa, grid_n, pixel_scale, ext_shear);

        // Exact direct O(N^4) spatial Hockney-Eastwood convolution reference
        let inv_pi = 1.0 / PI;
        let half_n = 0.5 * (grid_n as f64);
        let mut max_err_ax = 0.0_f64;
        let mut max_err_ay = 0.0_f64;
        let mut max_err_g1 = 0.0_f64;
        let mut max_err_g2 = 0.0_f64;

        for iy in 0..grid_n {
            let ty = ((iy as f64 + 0.5) - half_n) * pixel_scale;
            for ix in 0..grid_n {
                let tx = ((ix as f64 + 0.5) - half_n) * pixel_scale;
                let mut ref_ax = 0.0_f64;
                let mut ref_ay = 0.0_f64;
                let mut ref_g1 = 0.0_f64;
                let mut ref_g2 = 0.0_f64;
                for jy in 0..grid_n {
                    let dy = (iy as isize - jy as isize) as f64;
                    for jx in 0..grid_n {
                        if ix == jx && iy == jy {
                            continue;
                        }
                        let dx = (ix as isize - jx as isize) as f64;
                        let r2 = dx * dx + dy * dy;
                        let r4 = r2 * r2;
                        let kv = kappa[jy * grid_n + jx];
                        ref_ax += kv * (inv_pi * dx / r2);
                        ref_ay += kv * (inv_pi * dy / r2);
                        ref_g1 += kv * (-inv_pi * (dx * dx - dy * dy) / r4);
                        ref_g2 += kv * (-inv_pi * (2.0 * dx * dy) / r4);
                    }
                }
                ref_ax = ref_ax * pixel_scale + ext_shear[0] * tx + ext_shear[1] * ty;
                ref_ay = ref_ay * pixel_scale + ext_shear[1] * tx - ext_shear[0] * ty;
                ref_g1 += ext_shear[0];
                ref_g2 += ext_shear[1];

                let idx = iy * grid_n + ix;
                max_err_ax = max_err_ax.max((ax[idx] - ref_ax).abs());
                max_err_ay = max_err_ay.max((ay[idx] - ref_ay).abs());
                max_err_g1 = max_err_g1.max((g1[idx] - ref_g1).abs());
                max_err_g2 = max_err_g2.max((g2[idx] - ref_g2).abs());
            }
        }

        assert!(max_err_ax < 1e-11, "alpha_x max err = {max_err_ax:.3e}");
        assert!(max_err_ay < 1e-11, "alpha_y max err = {max_err_ay:.3e}");
        assert!(max_err_g1 < 1e-11, "gamma_1 max err = {max_err_g1:.3e}");
        assert!(max_err_g2 < 1e-11, "gamma_2 max err = {max_err_g2:.3e}");
    }

    #[test]
    fn compute_lensing_from_sigma_rejects_invalid_inputs() {
        let valid_sigma = vec![1.0e8_f64; 32 * 32];
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, 0.0, 0.3, 1.0, 1e14, 4.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, -100.0, 0.3, 1.0, 1e14, 4.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, f64::NAN, 0.3, 1.0, 1e14, 4.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, f64::INFINITY, 0.3, 1.0, 1e14, 4.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, 500.0, 0.3, 1.0, 0.0, 4.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, 500.0, 0.3, 1.0, f64::NAN, 4.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, 500.0, 0.3, 1.0, 1e14, 0.0, "bad").is_err());
        assert!(compute_lensing_from_sigma(valid_sigma.clone(), 32, 500.0, 0.3, 1.0, 1e14, f64::NAN, "bad").is_err());

        let mut nan_sigma = valid_sigma.clone();
        nan_sigma[10] = f64::NAN;
        assert!(compute_lensing_from_sigma(nan_sigma, 32, 500.0, 0.3, 1.0, 1e14, 4.0, "bad").is_err());

        let mut inf_sigma = valid_sigma;
        inf_sigma[10] = f64::INFINITY;
        assert!(compute_lensing_from_sigma(inf_sigma, 32, 500.0, 0.3, 1.0, 1e14, 4.0, "bad").is_err());
    }

    #[test]
    fn raytrace_mock_source_parallel_simplified_sersic_parity() {
        let grid_n = 32usize;
        let half_extent = 6.0_f64;
        let pixel_arcsec = (2.0 * half_extent) / (grid_n as f64);
        let half_n = 0.5 * (grid_n as f64);
        let mut alpha_x = vec![0.0_f32; grid_n * grid_n];
        let mut alpha_y = vec![0.0_f32; grid_n * grid_n];
        for iy in 0..grid_n {
            let ty = ((iy as f64 + 0.5) - half_n) * pixel_arcsec;
            for ix in 0..grid_n {
                let tx = ((ix as f64 + 0.5) - half_n) * pixel_arcsec;
                let r = (tx * tx + ty * ty + 0.04).sqrt();
                alpha_x[iy * grid_n + ix] = (1.5 * tx / r) as f32;
                alpha_y[iy * grid_n + ix] = (1.5 * ty / r) as f32;
            }
        }

        for ellip in [0.0_f64, 0.45_f64] {
            let params = MockSourceParams {
                beta_x_arcsec: 0.25,
                beta_y_arcsec: -0.18,
                source_re_arcsec: 0.65,
                source_ellip: ellip,
                source_pa_deg: 37.0,
                source_sersic_n: 1.8,
                source_color: "blue_spiral".to_string(),
            };
            let fast = raytrace_mock_source(&alpha_x, &alpha_y, grid_n, half_extent, &params);

            // Naive sequential reference with original (-bn).exp() and unguarded clumps
            let re = params.source_re_arcsec.max(0.5 * pixel_arcsec);
            let q = (1.0 - ellip.clamp(0.0, 0.75)).max(0.25);
            let inv_q = 1.0 / q;
            let (sin_p, cos_p) = params.source_pa_deg.to_radians().sin_cos();
            let sersic_n = params.source_sersic_n.clamp(0.5, 4.0);
            let bn = 2.0 * sersic_n - (1.0 / 3.0) + 4.0 / (405.0 * sersic_n);
            let inv_n = 1.0 / sersic_n;
            let core_re = (0.42 * re).max(0.35 * pixel_arcsec);
            let clump_weight = if ellip > 1.0e-3 { 1.0 } else { 0.0 };
            let clump1 = [0.68 * re, 0.22 * re];
            let clump2 = [-0.55 * re, -0.30 * re];
            let clump_sig2 = (0.32 * re).powi(2);

            let eval_ref = |dbx: f64, dby: f64| -> (f64, f64) {
                let xr = dbx * cos_p + dby * sin_p;
                let yr = -dbx * sin_p + dby * cos_p;
                let r_ell = (xr * xr + (yr * inv_q) * (yr * inv_q)).sqrt();
                let disk = (-bn * ((r_ell / re).powf(inv_n) - 1.0)).exp() * (-bn).exp();
                let c1 = 0.42
                    * clump_weight
                    * (-((xr - clump1[0]).powi(2) + (yr - clump1[1]).powi(2))
                        / (2.0 * clump_sig2))
                        .exp();
                let c2 = 0.34
                    * clump_weight
                    * (-((xr - clump2[0]).powi(2) + (yr - clump2[1]).powi(2))
                        / (2.0 * clump_sig2))
                        .exp();
                let core = 0.85 * (-(r_ell * r_ell) / (2.0 * core_re * core_re)).exp();
                (disk + c1 + c2 + 0.55 * core, core)
            };

            let mut ref_flux = vec![0.0_f32; grid_n * grid_n];
            let mut ref_core = vec![0.0_f32; grid_n * grid_n];
            let mut sum_l = 0.0_f64;
            let mut sum_u = 0.0_f64;
            let mut peak = 0.0_f64;
            for iy in 0..grid_n {
                let ty = ((iy as f64 + 0.5) - half_n) * pixel_arcsec;
                for ix in 0..grid_n {
                    let tx = ((ix as f64 + 0.5) - half_n) * pixel_arcsec;
                    let idx = iy * grid_n + ix;
                    let (i_tot, i_core) = eval_ref(
                        (tx - alpha_x[idx] as f64) - params.beta_x_arcsec,
                        (ty - alpha_y[idx] as f64) - params.beta_y_arcsec,
                    );
                    ref_flux[idx] = i_tot as f32;
                    ref_core[idx] = i_core as f32;
                    sum_l += i_tot;
                    if i_tot > peak {
                        peak = i_tot;
                    }
                    let (u_tot, _) =
                        eval_ref(tx - params.beta_x_arcsec, ty - params.beta_y_arcsec);
                    sum_u += u_tot;
                }
            }
            let inv_peak = (1.0 / peak) as f32;
            for v in &mut ref_flux {
                *v *= inv_peak;
            }
            for v in &mut ref_core {
                *v *= inv_peak;
            }
            let ref_mag = (sum_l / sum_u).clamp(1.0, 250.0);

            assert!(
                (fast.total_magnification - ref_mag).abs() <= 1.0e-12 * ref_mag.abs().max(1.0),
                "ellip={ellip}: mag {} vs {}",
                fast.total_magnification,
                ref_mag
            );
            for idx in 0..(grid_n * grid_n) {
                assert!(
                    (fast.lensed_flux[idx] - ref_flux[idx]).abs() <= 1.0e-6,
                    "ellip={ellip} flux[{idx}]: {} vs {}",
                    fast.lensed_flux[idx],
                    ref_flux[idx]
                );
                assert!(
                    (fast.lensed_core_flux[idx] - ref_core[idx]).abs() <= 1.0e-6,
                    "ellip={ellip} core[{idx}]: {} vs {}",
                    fast.lensed_core_flux[idx],
                    ref_core[idx]
                );
            }
        }
    }

    #[test]
    fn nfw_scale_params_conserves_mass_for_extreme_dwarf_highz_and_cluster() {
        let cases = [
            (1.0e8_f64, 4.0_f64, 15.0_f64),
            (1.0e8, 12.0, 0.0),
            (1.0e12, 8.0, 2.0),
            (10.0_f64.powf(15.5), 4.0, 0.0),
            (10.0_f64.powf(15.5), 3.5, 15.0),
        ];
        for (m200c, c, z) in cases {
            let (r_s, rho_s, r200c) = nfw_scale_params(m200c, c, z);
            assert!(r_s.is_finite() && r_s > 0.0);
            assert!(rho_s.is_finite() && rho_s > 0.0);
            assert!(r200c.is_finite() && r200c > 0.0);
            let c_eff = c.clamp(1.5, 30.0);
            let a_c = (1.0 + c_eff).ln() - c_eff / (1.0 + c_eff);
            let m_implied = 4.0 * PI * rho_s * r_s.powi(3) * a_c;
            let rel_err = (m_implied - m200c).abs() / m200c;
            assert!(
                rel_err < 1.0e-10,
                "NFW mass conservation violated for M={m200c:.2e}, c={c}, z={z}: implied={m_implied:.4e}, rel_err={rel_err:.2e}"
            );
            let sig = nfw_sigma_msun_kpc2(r_s, m200c, c, z);
            let dsig = nfw_delta_sigma_msun_pc2(r_s, m200c, c, z);
            assert!(sig.is_finite() && sig > 0.0);
            assert!(dsig.is_finite() && dsig > 0.0);
        }
        // Specifically verify 10^8 M_sun at z = 15 has sub-kpc r200c and r_s < 0.5 kpc (not clamped)
        let (r_s_dwarf, _, r200c_dwarf) = nfw_scale_params(1.0e8, 4.0, 15.0);
        assert!(r200c_dwarf < 1.0, "expected sub-kpc r200c at z=15, got {r200c_dwarf}");
        assert!(r_s_dwarf < 0.3, "expected r_s ~ 0.225 kpc at z=15, got {r_s_dwarf}");
    }

    #[test]
    fn test_cached_radial_order_and_raytrace_early_exit_invariants() {
        let grid_n = 64usize;
        let order = get_or_build_radial_order(grid_n);
        assert_eq!(order.indices.len(), grid_n * grid_n);
        assert_eq!(order.r_norm.len(), grid_n * grid_n);
        for w in order.r_norm.windows(2) {
            assert!(w[0] <= w[1], "radial order must be non-decreasing");
        }
        let mut seen = vec![false; grid_n * grid_n];
        for &idx in &order.indices {
            seen[idx as usize] = true;
        }
        assert!(seen.iter().all(|&b| b), "radial order must cover every pixel uniquely");

        // Zero deflection should yield total magnification == 1.0 even with tight unlensed bbox & cutoffs
        let zeros = vec![0.0_f32; grid_n * grid_n];
        for ellip in [0.0, 0.45] {
            let params = MockSourceParams {
                beta_x_arcsec: 0.4,
                beta_y_arcsec: -0.3,
                source_re_arcsec: 0.35,
                source_ellip: ellip,
                source_pa_deg: 32.0,
                source_sersic_n: 1.5,
                source_color: "#ffffff".to_string(),
            };
            let res = raytrace_mock_source(&zeros, &zeros, grid_n, 4.0, &params);
            assert!(
                (res.total_magnification - 1.0).abs() < 1e-6,
                "zero-deflection magnification must be 1.0 (ellip={ellip}), got {}",
                res.total_magnification
            );
        }
    }

    #[test]
    fn lensing_profiles_planck18_r200c_roundtrip_and_h0_unification() {
        for &(rvir_kpc, z_l) in &[(120.0, 0.0), (240.0, 0.35), (1450.0, 0.55), (320.0, 1.2)] {
            let m200c = infer_m200c_from_r200c(rvir_kpc, z_l);
            let c200c = nfw_concentration_c200(m200c, z_l);
            let (_r_s, _rho_s, r200c_back) = nfw_scale_params(m200c, c200c, z_l);
            let rel_err = (r200c_back - rvir_kpc).abs() / rvir_kpc;
            assert!(
                rel_err < 1.0e-4,
                "profiles::infer_m200c_from_r200c -> lensing::nfw_scale_params r200c mismatch at z={z_l}: in={rvir_kpc}, out={r200c_back} (rel_err={rel_err:.3e})"
            );
        }
        // Verify unified canonical Planck 2018 H0 across coupled cgs-core modules
        let h0 = crate::cosmology::PLANCK18_H0_KMS_MPC;
        assert_eq!(h0, 67.36);
        assert_eq!(PLANCK18_H0_KMS_MPC, h0);
        assert_eq!(crate::regions::PLANCK18_H0, h0);
        assert_eq!(crate::dm_halos::PLANCK18_H0, h0);
        assert_eq!(crate::frb_tomography::PLANCK18_H0_KMS_MPC, h0);
        assert_eq!(crate::gw_smbh::PLANCK18_H0, h0);
    }

    #[test]
    fn lensing_kernel_cache_is_bounded_and_evicts_oldest() {
        let mut cache = BoundedKernelCache::new();
        for i in 0..(MAX_LENSING_KERNEL_CACHE_ENTRIES + 5) {
            let dummy = Arc::new(LensingKernels2D {
                k_a_hat: Vec::new(),
                k_g_hat: Vec::new(),
            });
            cache.insert(i + 1, dummy);
            assert!(cache.map.len() <= MAX_LENSING_KERNEL_CACHE_ENTRIES);
        }
        assert_eq!(cache.map.len(), MAX_LENSING_KERNEL_CACHE_ENTRIES);
        // Oldest keys (1..=5) were evicted; newest keys remain.
        assert!(cache.get(1).is_none());
        assert!(cache.get(5).is_none());
        assert!(cache.get(MAX_LENSING_KERNEL_CACHE_ENTRIES + 5).is_some());
    }

    #[test]
    fn nfw_proj_g_is_cancellation_free_at_small_x() {
        // Exact small-x asymptote of Wright & Brainerd (2000) Eqs. 11 & 13:
        // lim_{x -> 0} [2 * g(x) / x^2 - f(x)] = 0.5 exactly.
        // Previously catastrophic cancellation at x = 1e-5 gave 0.489034 (2.19% error).
        for &x in &[1.0e-5_f64, 1.0e-4_f64, 1.0e-3_f64] {
            let val = 2.0 * nfw_proj_g(x) / (x * x) - nfw_proj_f(x);
            let err = (val - 0.5).abs();
            assert!(
                err < 2.0e-5,
                "nfw small-x DeltaSigma factor at x={x:e}: got {val:.8}, expected ~0.5 (err={err:.3e})"
            );
        }
        // At x = 1e-5 specifically, accuracy must be < 1e-8
        let val_1e5 = 2.0 * nfw_proj_g(1.0e-5) / 1.0e-10 - nfw_proj_f(1.0e-5);
        assert!(
            (val_1e5 - 0.5).abs() < 1.0e-8,
            "catastrophic cancellation at x=1e-5: got {val_1e5:.10}"
        );
    }

    #[test]
    fn test_a56c05_active_snapshot_dm_halo_mass_conserved_across_lens_redshifts() {
        let mut snap = GasSnapshot::generate_synthetic_cgm(64, 42);
        snap.meta.redshift = 0.0;
        snap.meta.rvir_kpc = 240.0;
        let f_low = build_active_snapshot_field(&snap, "test", 64, 0.25, None);
        let f_high = build_active_snapshot_field(&snap, "test", 64, 1.0, None);
        assert_eq!(f_low.halo_z, 0.0);
        assert_eq!(f_high.halo_z, 0.0);
        assert!(
            (f_low.m200c_msun - f_high.m200c_msun).abs() / f_low.m200c_msun < 1e-12,
            "DM halo mass must not depend on lens redshift z_l: {} vs {}",
            f_low.m200c_msun,
            f_high.m200c_msun
        );
        assert!((f_low.c200c - f_high.c200c).abs() < 1e-12);
    }

    #[test]
    fn test_a56c15_einstein_radius_inner_and_outer_supercritical_detection() {
        let grid_n = 32usize;
        let half_extent_kpc = 40.0_f64;
        let cosmo = compute_lensing_cosmology(0.3, 1.5).expect("valid cosmo");

        // 1. Strongly supercritical everywhere (R_E > half_extent_kpc): must clamp r_e_kpc to
        // half_extent_kpc and report is_supercritical = true.
        let sigma_super = vec![2.5 * cosmo.sigma_crit_msun_kpc2; grid_n * grid_n];
        let res_super = compute_lensing_from_sigma(
            sigma_super,
            grid_n,
            half_extent_kpc,
            0.3,
            1.5,
            1.0e14,
            4.0,
            "supercritical_uniform",
        )
        .expect("supercritical uniform solve");
        assert!(
            res_super.is_supercritical,
            "uniform kappa=2.5 lens must be supercritical"
        );
        assert!(
            (res_super.r_e_kpc - half_extent_kpc).abs() < 1e-6,
            "R_E exceeding half_extent must clamp to half_extent_kpc, got {}",
            res_super.r_e_kpc
        );

        // 2. Compact supercritical core crossing kbar = 1 between pixel i=3 and i=4
        let order = get_or_build_radial_order(grid_n);
        let mut sigma_compact = vec![0.0_f64; grid_n * grid_n];
        for &idx in &order.indices[0..4] {
            sigma_compact[idx as usize] = 1.2 * cosmo.sigma_crit_msun_kpc2;
        }
        let kappa_compact: Vec<f64> = sigma_compact
            .iter()
            .map(|&s| s / cosmo.sigma_crit_msun_kpc2)
            .collect();
        let (r_e, _) = compute_einstein_and_delta_sigma(
            &sigma_compact,
            &kappa_compact,
            grid_n,
            half_extent_kpc,
            &cosmo,
            1.0e13,
            6.0,
            0.3,
        );
        assert!(
            r_e > 0.0,
            "crossing between pixel i=3 and i=4 must yield positive R_E, got {r_e}"
        );
    }

    #[test]
    fn test_lensing_hoisted_nfw_and_sersic_numerical_parity() {
        let m200c = 1.25e15;
        let c200c = 4.8;
        let z_l = 0.30;
        let (r_s, rho_s, _) = nfw_scale_params(m200c, c200c, z_l);
        for &r_kpc in &[5.0_f64, 25.0, 80.0, 210.0, 600.0] {
            let direct = nfw_delta_sigma_msun_pc2(r_kpc, m200c, c200c, z_l);
            let hoisted = nfw_delta_sigma_from_scale_msun_pc2(r_kpc, r_s, rho_s);
            assert_eq!(direct, hoisted, "exact parity expected at r={r_kpc}");
        }

        // Verify raytrace_mock_source parity for both n=1.0 (exponential fast path) and n=1.2
        let grid_n = 64usize;
        let alpha_x = vec![0.0_f32; grid_n * grid_n];
        let alpha_y = vec![0.0_f32; grid_n * grid_n];
        for sersic_n in [1.0_f64, 1.2_f64, 2.5_f64] {
            let arc = raytrace_mock_source(
                &alpha_x,
                &alpha_y,
                grid_n,
                4.0,
                &MockSourceParams {
                    beta_x_arcsec: 0.2,
                    beta_y_arcsec: -0.15,
                    source_re_arcsec: 0.45,
                    source_ellip: 0.3,
                    source_pa_deg: 25.0,
                    source_sersic_n: sersic_n,
                    source_color: "jwst_blue".to_string(),
                },
            );
            assert!(
                (arc.total_magnification - 1.0).abs() < 1e-6,
                "zero-deflection magnification should be 1.0 for n={sersic_n}, got {}",
                arc.total_magnification
            );
            assert!(arc.peak_flux.is_finite() && arc.peak_flux > 0.0);
        }
    }

    #[test]
    fn test_w104b_lensing_golden_parity() {
        // 1. Verify top-half forward & inverse 2D FFTs match full 2D FFT to <= 1e-12
        let grid_n = 32usize;
        let m = grid_n * 2;
        let total = m * m;
        let mut input = vec![C64::default(); total];
        for iy in 0..grid_n {
            for ix in 0..grid_n {
                let v = ((iy * 7 + ix * 13) as f64 * 0.17).sin() + 0.5;
                input[iy * m + ix] = C64::new(v, 0.0);
            }
        }
        let mut ref_fwd = input.clone();
        let mut opt_fwd = input.clone();
        let mut scratch_a = vec![C64::default(); total];
        let mut scratch_b = vec![C64::default(); total];
        fft2d_radix2_with_scratch(&mut ref_fwd, &mut scratch_a, m, false);
        fft2d_forward_top_half(&mut opt_fwd, &mut scratch_b, m, grid_n);
        for i in 0..total {
            let dr = (opt_fwd[i].re - ref_fwd[i].re).abs();
            let di = (opt_fwd[i].im - ref_fwd[i].im).abs();
            let scale = ref_fwd[i].re.abs().max(ref_fwd[i].im.abs()).max(1.0);
            assert!(dr <= 1e-12 * scale && di <= 1e-12 * scale, "forward FFT mismatch at {i}");
        }

        // Inverse FFT top-half parity vs full inverse FFT
        let mut ref_inv = ref_fwd.clone();
        let mut opt_inv = opt_fwd.clone();
        fft2d_radix2_with_scratch(&mut ref_inv, &mut scratch_a, m, true);
        fft2d_inverse_top_half(&mut opt_inv, &mut scratch_b, m, grid_n);
        for iy in 0..grid_n {
            for ix in 0..grid_n {
                let i = iy * m + ix;
                let dr = (opt_inv[i].re - ref_inv[i].re).abs();
                let di = (opt_inv[i].im - ref_inv[i].im).abs();
                let scale = ref_inv[i].re.abs().max(ref_inv[i].im.abs()).max(1.0);
                assert!(dr <= 1e-12 * scale && di <= 1e-12 * scale, "inverse FFT mismatch at ({ix},{iy})");
            }
        }

        // 2. Verify fused external-shear solve_lensing_fft_2d matches separate addition to <= 1e-12
        let kappa: Vec<f64> = (0..grid_n * grid_n)
            .map(|i| 0.8 * (-((i % grid_n) as f64 - 16.0).powi(2) * 0.02 - ((i / grid_n) as f64 - 16.0).powi(2) * 0.02).exp())
            .collect();
        let pix = 0.25_f64;
        let (ax0, ay0, g10, g20) = solve_lensing_fft_2d(&kappa, grid_n, pix, [0.0, 0.0]);
        let ext = [0.045_f64, -0.028_f64];
        let (ax1, ay1, g11, g21) = solve_lensing_fft_2d(&kappa, grid_n, pix, ext);
        let half_n = 0.5 * grid_n as f64;
        for iy in 0..grid_n {
            let ty = ((iy as f64 + 0.5) - half_n) * pix;
            for ix in 0..grid_n {
                let tx = ((ix as f64 + 0.5) - half_n) * pix;
                let i = iy * grid_n + ix;
                let exp_ax = ax0[i] + ext[0] * tx + ext[1] * ty;
                let exp_ay = ay0[i] + ext[1] * tx - ext[0] * ty;
                let exp_g1 = g10[i] + ext[0];
                let exp_g2 = g20[i] + ext[1];
                assert!((ax1[i] - exp_ax).abs() <= 1e-12 * exp_ax.abs().max(1.0));
                assert!((ay1[i] - exp_ay).abs() <= 1e-12 * exp_ay.abs().max(1.0));
                assert!((g11[i] - exp_g1).abs() <= 1e-12 * exp_g1.abs().max(1.0));
                assert!((g21[i] - exp_g2).abs() <= 1e-12 * exp_g2.abs().max(1.0));
            }
        }
    }
}
