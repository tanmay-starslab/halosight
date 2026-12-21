//! Cosmic Web Environment Engine: On-the-Fly 3D $T$-Web Tidal Tensor Classifier
//! (Hahn+07; Forero-Romero+09), $N$-th Nearest-Neighbor Overdensity $\delta_5$, and
//! `DisPerSE` Topological Compass Integration (Sousbie 2011; Duckworth+20).
//!
//! Pure-Rust FP64 separable 3D radix-2 FFT Poisson solver ($\nabla^2 \Phi = \delta$),
//! exact spectral Hessian $T_{ij} = \partial_i \partial_j \Phi$, and Jacobi 3x3 symmetric
//! eigendecomposition with zero external FFT/BLAS dependencies.

use crate::catalog::{CatalogFamily, JoinedCatalogStore};
use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::sync::{Arc, Mutex, OnceLock};

/// Canonical Hahn+07 / Forero-Romero+09 $T$-Web cosmic web morphological environment class.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Hash, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum CosmicWebClass {
    Node,
    Filament,
    Sheet,
    Void,
}

impl CosmicWebClass {
    #[inline]
    pub fn code(self) -> u8 {
        match self {
            Self::Void => 0,
            Self::Sheet => 1,
            Self::Filament => 2,
            Self::Node => 3,
        }
    }

    #[inline]
    pub fn display_name(self) -> &'static str {
        match self {
            Self::Node => "Node",
            Self::Filament => "Filament",
            Self::Sheet => "Sheet",
            Self::Void => "Void",
        }
    }

    /// Classify a point from descending eigenvalues `lambda_1 >= lambda_2 >= lambda_3`
    /// and threshold `lambda_th`.
    #[inline]
    pub fn from_eigenvalues(l1: f64, l2: f64, l3: f64, lambda_th: f64) -> Self {
        if l3 > lambda_th {
            Self::Node
        } else if l2 > lambda_th {
            Self::Filament
        } else if l1 > lambda_th {
            Self::Sheet
        } else {
            Self::Void
        }
    }
}

/// Compact FP64 complex number for zero-dependency radix-2 Cooley-Tukey 3D FFT.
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

/// Cached 1D radix-2 FFT plan (bit-reversal indices + exact per-stage twiddles).
struct FftPlan1D {
    n: usize,
    bit_rev: Vec<usize>,
    twiddles_fwd: Vec<C64>,
    twiddles_inv: Vec<C64>,
}

impl FftPlan1D {
    fn new(n: usize) -> Self {
        debug_assert!(n.is_power_of_two(), "FFT length must be power of two");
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

        let mut len = 2usize;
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

/// Separable in-place 3D radix-2 FFT on an `n x n x n` flattened grid `(iz * n + iy) * n + ix`,
/// parallelized across slabs with cached twiddles and a reusable contiguous `scratch` buffer
/// (zero per-pencil heap allocations).
fn fft3d_radix2_with_scratch(data: &mut [C64], scratch: &mut [C64], n: usize, inverse: bool) {
    let slab_size = n * n;
    let total = slab_size * n;
    debug_assert_eq!(data.len(), total);
    debug_assert_eq!(scratch.len(), total);

    let plan = get_or_build_fft_plan(n);

    // 1. X-axis passes (contiguous slices of length n)
    data.par_chunks_exact_mut(n).for_each(|row| {
        plan.fft_in_place(row, inverse);
    });

    // 2. Y-axis passes (parallel across iz slabs, one reusable line buffer per Rayon thread)
    data.par_chunks_exact_mut(slab_size)
        .for_each_init(|| vec![C64::default(); n], |line, slab| {
            for ix in 0..n {
                for iy in 0..n {
                    line[iy] = slab[iy * n + ix];
                }
                plan.fft_in_place(line, inverse);
                for iy in 0..n {
                    slab[iy * n + ix] = line[iy];
                }
            }
        });

    // 3. Z-axis passes (blocked gather + 1D FFT into contiguous scratch, then parallel scatter)
    const BLOCK: usize = 16;
    let block = BLOCK.min(slab_size).max(1);
    scratch
        .par_chunks_mut(block * n)
        .enumerate()
        .for_each(|(blk_idx, dst_blk)| {
            let yx_base = blk_idx * block;
            let count = dst_blk.len() / n;
            // Cache-friendly blocked gather from z-slabs
            for iz in 0..n {
                let src_row = &data[iz * slab_size + yx_base..iz * slab_size + yx_base + count];
                for p in 0..count {
                    dst_blk[p * n + iz] = src_row[p];
                }
            }
            for p in 0..count {
                plan.fft_in_place(&mut dst_blk[p * n..(p + 1) * n], inverse);
            }
        });

    data.par_chunks_exact_mut(slab_size)
        .enumerate()
        .for_each(|(iz, slab)| {
            for (yx, dst) in slab.iter_mut().enumerate() {
                *dst = scratch[yx * n + iz];
            }
        });
}

/// Separable in-place 3D radix-2 FFT on an `n x n x n` flattened grid `(iz * n + iy) * n + ix`.
#[cfg(test)]
fn fft3d_radix2(data: &mut [C64], n: usize, inverse: bool) {
    let mut scratch = vec![C64::default(); n * n * n];
    fft3d_radix2_with_scratch(data, &mut scratch, n, inverse);
}

/// Exact Jacobi symmetric 3x3 eigendecomposition.
/// Returns eigenvalues sorted descending `[lambda_1, lambda_2, lambda_3]`.
pub fn eigenvalues_sym3x3(
    t00: f64,
    t11: f64,
    t22: f64,
    t01: f64,
    t02: f64,
    t12: f64,
) -> [f64; 3] {
    if !t00.is_finite()
        || !t11.is_finite()
        || !t22.is_finite()
        || !t01.is_finite()
        || !t02.is_finite()
        || !t12.is_finite()
    {
        return [f64::NAN, f64::NAN, f64::NAN];
    }
    let mut a = [[t00, t01, t02], [t01, t11, t12], [t02, t12, t22]];

    for _ in 0..24 {
        // Pick largest off-diagonal element among (0,1), (0,2), (1,2)
        let (p, q) = {
            let a01 = a[0][1].abs();
            let a02 = a[0][2].abs();
            let a12 = a[1][2].abs();
            if a01 >= a02 && a01 >= a12 {
                (0usize, 1usize)
            } else if a02 >= a12 {
                (0usize, 2usize)
            } else {
                (1usize, 2usize)
            }
        };

        let apq = a[p][q];
        if apq.abs() < 1e-15 {
            break;
        }

        let app = a[p][p];
        let aqq = a[q][q];
        // Overflow-safe Jacobi rotation angle (Golub & Van Loan 2013, §8.5.1) using hypot.
        let tau = (0.5 * aqq - 0.5 * app) / apq;
        let hypot_tau = tau.hypot(1.0);
        let t = if tau >= 0.0 {
            1.0 / (tau + hypot_tau)
        } else {
            -1.0 / (-tau + hypot_tau)
        };
        let c = 1.0 / t.hypot(1.0);
        let s = t * c;

        a[p][p] = app - t * apq;
        a[q][q] = aqq + t * apq;
        a[p][q] = 0.0;
        a[q][p] = 0.0;

        let r = 3 - p - q;
        let arp = a[r][p];
        let arq = a[r][q];
        let new_rp = c * arp - s * arq;
        let new_rq = s * arp + c * arq;
        a[r][p] = new_rp;
        a[p][r] = new_rp;
        a[r][q] = new_rq;
        a[q][r] = new_rq;
    }

    let mut evals = [a[0][0], a[1][1], a[2][2]];
    // Clean near-zero floating point noise so exact 0.0 eigenvalues stay 0.0
    for v in &mut evals {
        if v.abs() < 1e-12 {
            *v = 0.0;
        }
    }
    // Sort descending: lambda_1 >= lambda_2 >= lambda_3
    if evals[0] < evals[1] {
        evals.swap(0, 1);
    }
    if evals[1] < evals[2] {
        evals.swap(1, 2);
    }
    if evals[0] < evals[1] {
        evals.swap(0, 1);
    }
    evals
}

/// Tidal shear anisotropy $q_R = \sqrt{\frac{1}{2}[(\lambda_1 - \lambda_2)^2 + (\lambda_2 - \lambda_3)^2 + (\lambda_1 - \lambda_3)^2]}$.
#[inline]
pub fn tidal_shear_qr(l1: f64, l2: f64, l3: f64) -> f64 {
    let d12 = l1 - l2;
    let d23 = l2 - l3;
    let d13 = l1 - l3;
    d12.hypot(d23).hypot(d13) * std::f64::consts::FRAC_1_SQRT_2
}

/// Volume and mass filling fractions for all 4 cosmic web classes.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CosmicWebFractions {
    pub f_vol_node: f64,
    pub f_vol_filament: f64,
    pub f_vol_sheet: f64,
    pub f_vol_void: f64,
    pub f_mass_node: f64,
    pub f_mass_filament: f64,
    pub f_mass_sheet: f64,
    pub f_mass_void: f64,
}

/// Full 3D $T$-Web grid classification output.
#[derive(Debug, Clone)]
pub struct TWebGridResult {
    pub grid_n: usize,
    pub box_size_mpc: f64,
    pub smoothing_mpc: f64,
    pub lambda_th: f64,
    pub classes: Vec<CosmicWebClass>,
    pub lambda1: Vec<f64>,
    pub lambda2: Vec<f64>,
    pub lambda3: Vec<f64>,
    pub shear_qr: Vec<f64>,
    pub delta_smooth: Vec<f64>,
    pub fractions: CosmicWebFractions,
}

impl TWebGridResult {
    #[inline]
    pub fn cell_index(&self, ix: usize, iy: usize, iz: usize) -> usize {
        (iz * self.grid_n + iy) * self.grid_n + ix
    }

    pub fn class_at(&self, ix: usize, iy: usize, iz: usize) -> CosmicWebClass {
        self.classes[self.cell_index(ix, iy, iz)]
    }

    pub fn eigenvalues_at(&self, ix: usize, iy: usize, iz: usize) -> [f64; 3] {
        let idx = self.cell_index(ix, iy, iz);
        [self.lambda1[idx], self.lambda2[idx], self.lambda3[idx]]
    }
}

/// Classify a 3D density grid `density` (`n^3` cells, power-of-2 `n`) using the exact spectral
/// $T$-Web tidal tensor $T_{ij} = \partial_i \partial_j \Phi$ ($\nabla^2 \Phi = \delta$).
pub fn classify_tweb_from_grid(
    density: &[f64],
    grid_n: usize,
    box_size_mpc: f64,
    smoothing_mpc: f64,
    lambda_th: f64,
) -> Result<TWebGridResult, String> {
    if !grid_n.is_power_of_two() || !(8..=128).contains(&grid_n) {
        return Err(format!(
            "T-Web grid_n must be a power of two in [8, 128], got {grid_n}"
        ));
    }
    let total = grid_n * grid_n * grid_n;
    if density.len() != total {
        return Err(format!(
            "Expected {} density voxels for {}^3 grid, got {}",
            total,
            grid_n,
            density.len()
        ));
    }
    if !box_size_mpc.is_finite() || box_size_mpc <= 0.0 {
        return Err("box_size_mpc must be positive and finite".to_string());
    }
    if !smoothing_mpc.is_finite() || smoothing_mpc < 0.0 {
        return Err("smoothing_mpc must be finite and non-negative".to_string());
    }
    if !lambda_th.is_finite() {
        return Err("lambda_th must be finite".to_string());
    }
    let mut max_rho = 0.0_f64;
    for (idx, &v) in density.iter().enumerate() {
        if !v.is_finite() || v < 0.0 {
            return Err(format!(
                "density voxel {idx} must be finite and non-negative, got {v}"
            ));
        }
        if v > max_rho {
            max_rho = v;
        }
    }

    // Precompute 1D physical wavevectors k_m = (2*pi/L) * signed_m and validate no overflow
    let half_n = grid_n / 2;
    let dk = 2.0 * PI / box_size_mpc;
    let k_nyq = dk * (half_n as f64);
    if !dk.is_finite() || dk <= 0.0 || !(k_nyq * k_nyq * 3.0).is_finite() {
        return Err("box_size_mpc is too small and causes wavevector overflow".to_string());
    }

    // Scale positive densities by max_rho so sums lie in [1, total] (prevents both subnormal
    // underflow and finite-sum overflow in overdensity and mass-fraction calculations).
    let has_pos_rho = max_rho > 0.0;
    let inv_max_rho = if has_pos_rho { 1.0 / max_rho } else { 0.0 };
    let rho_scaled: Vec<f64> = if has_pos_rho && inv_max_rho.is_finite() {
        density.iter().map(|&v| v * inv_max_rho).collect()
    } else if has_pos_rho {
        density.iter().map(|&v| v / max_rho).collect()
    } else {
        vec![0.0_f64; total]
    };
    let sum_scaled: f64 = rho_scaled.iter().sum();

    // Overdensity delta = rho / mean_rho - 1
    let mut delta_k = Vec::with_capacity(total);
    if has_pos_rho && sum_scaled > 0.0 {
        let inv_mean_scaled = (total as f64) / sum_scaled;
        for &rs in &rho_scaled {
            delta_k.push(C64::new(rs * inv_mean_scaled - 1.0, 0.0));
        }
    } else {
        delta_k.resize(total, C64::default());
    }
    let mut scratch = vec![C64::default(); total];
    fft3d_radix2_with_scratch(&mut delta_k, &mut scratch, grid_n, false);

    let mut k_diag = vec![0.0f64; grid_n];
    let mut k_off = vec![0.0f64; grid_n];
    for m in 0..grid_n {
        let signed = if m <= half_n {
            m as f64
        } else {
            (m as isize - grid_n as isize) as f64
        };
        k_diag[m] = signed * dk;
        // Zero Nyquist mode for off-diagonal skew-symmetric derivative consistency
        k_off[m] = if m == half_n { 0.0 } else { signed * dk };
    }

    // Precompute 1D separable Gaussian smoothing kernel exp(-k^2 R_s^2 / 2) and apply once in place
    // to delta_k so both delta_smooth and all 6 tidal tensor components reuse the smoothed spectrum.
    // Form k * R_s before squaring and handle k == 0 explicitly to avoid 0 * inf = NaN.
    let gauss_1d: Vec<f64> = k_diag
        .iter()
        .map(|&k| {
            let ks = k * smoothing_mpc;
            if k == 0.0 || ks == 0.0 {
                1.0
            } else {
                (-0.5 * ks * ks).exp()
            }
        })
        .collect();
    let mut work = vec![C64::default(); total];
    for (iz, &gz) in gauss_1d.iter().enumerate() {
        for (iy, &gy) in gauss_1d.iter().enumerate() {
            let g_zy = gz * gy;
            let row_base = (iz * grid_n + iy) * grid_n;
            for (ix, &gx) in gauss_1d.iter().enumerate() {
                let idx = row_base + ix;
                let smoothed = delta_k[idx].scale(g_zy * gx);
                delta_k[idx] = smoothed;
                work[idx] = smoothed;
            }
        }
    }
    fft3d_radix2_with_scratch(&mut work, &mut scratch, grid_n, true);
    let delta_smooth: Vec<f64> = work.iter().map(|c| c.re).collect();

    // Six unique symmetric components of T_ij = F^-1[(k_i * k_j / k^2) * exp(-k^2 R_s^2 / 2) * delta_hat].
    // Since every T_ij is purely real, pair them as (A + i*B) to cut 6 inverse 3D FFTs down to 3.
    let paired_comps: [((usize, usize), (usize, usize)); 3] = [
        ((0, 0), (1, 1)),
        ((2, 2), (0, 1)),
        ((0, 2), (1, 2)),
    ];
    let mut t_comps: Vec<Vec<f64>> = Vec::with_capacity(6);

    for &((ai, aj), (bi, bj)) in &paired_comps {
        let ka_tbl: &[f64] = if ai == aj { &k_diag } else { &k_off };
        let kb_tbl: &[f64] = if bi == bj { &k_diag } else { &k_off };
        for iz in 0..grid_n {
            let kz_d = k_diag[iz];
            let kz2 = kz_d * kz_d;
            let kz_a = ka_tbl[iz];
            let kz_b = kb_tbl[iz];
            for iy in 0..grid_n {
                let ky_d = k_diag[iy];
                let kyz2 = ky_d * ky_d + kz2;
                let ky_a = ka_tbl[iy];
                let ky_b = kb_tbl[iy];
                let row_base = (iz * grid_n + iy) * grid_n;
                // Precompute axis-independent factors outside the innermost ix loop
                let a_fixed = match (ai, aj) {
                    (1, 1) => ky_a * ky_a,
                    (2, 2) => kz_a * kz_a,
                    (1, 2) => ky_a * kz_a,
                    _ => 0.0,
                };
                let b_fixed = match (bi, bj) {
                    (1, 1) => ky_b * ky_b,
                    (2, 2) => kz_b * kz_b,
                    (1, 2) => ky_b * kz_b,
                    _ => 0.0,
                };
                for ix in 0..grid_n {
                    let kx_d = k_diag[ix];
                    let k2 = kx_d * kx_d + kyz2;
                    let idx = row_base + ix;
                    if k2 <= 0.0 {
                        work[idx] = C64::default();
                    } else {
                        let kx_a = ka_tbl[ix];
                        let kx_b = kb_tbl[ix];
                        let num_a = match (ai, aj) {
                            (0, 0) => kx_a * kx_a,
                            (0, 1) => kx_a * ky_a,
                            (0, 2) => kx_a * kz_a,
                            _ => a_fixed,
                        };
                        let num_b = match (bi, bj) {
                            (0, 0) => kx_b * kx_b,
                            (0, 1) => kx_b * ky_b,
                            (0, 2) => kx_b * kz_b,
                            _ => b_fixed,
                        };
                        let inv_k2 = 1.0 / k2;
                        let fa = num_a * inv_k2;
                        let fb = num_b * inv_k2;
                        // delta_k (already Gaussian-smoothed) * (fa + i * fb)
                        let dk_c = delta_k[idx];
                        work[idx] = C64::new(
                            dk_c.re * fa - dk_c.im * fb,
                            dk_c.im * fa + dk_c.re * fb,
                        );
                    }
                }
            }
        }
        fft3d_radix2_with_scratch(&mut work, &mut scratch, grid_n, true);
        let mut comp_a = Vec::with_capacity(total);
        let mut comp_b = Vec::with_capacity(total);
        for c in &work {
            comp_a.push(if c.re.abs() < 1e-12 { 0.0 } else { c.re });
            comp_b.push(if c.im.abs() < 1e-12 { 0.0 } else { c.im });
        }
        t_comps.push(comp_a);
        t_comps.push(comp_b);
    }

    let mut classes = Vec::with_capacity(total);
    let mut lambda1 = Vec::with_capacity(total);
    let mut lambda2 = Vec::with_capacity(total);
    let mut lambda3 = Vec::with_capacity(total);
    let mut shear_qr = Vec::with_capacity(total);

    let mut vol_counts = [0usize; 4];
    let mut mass_sums = [0.0f64; 4];

    for idx in 0..total {
        let evals = eigenvalues_sym3x3(
            t_comps[0][idx],
            t_comps[1][idx],
            t_comps[2][idx],
            t_comps[3][idx],
            t_comps[4][idx],
            t_comps[5][idx],
        );
        let cls = CosmicWebClass::from_eigenvalues(evals[0], evals[1], evals[2], lambda_th);
        let qr = tidal_shear_qr(evals[0], evals[1], evals[2]);

        classes.push(cls);
        lambda1.push(evals[0]);
        lambda2.push(evals[1]);
        lambda3.push(evals[2]);
        shear_qr.push(qr);

        let ci = cls.code() as usize;
        vol_counts[ci] += 1;
        mass_sums[ci] += rho_scaled[idx];
    }

    let inv_total = 1.0 / (total as f64);
    let inv_mass = if sum_scaled > 0.0 {
        1.0 / sum_scaled
    } else {
        inv_total
    };
    let fractions = CosmicWebFractions {
        f_vol_void: vol_counts[0] as f64 * inv_total,
        f_vol_sheet: vol_counts[1] as f64 * inv_total,
        f_vol_filament: vol_counts[2] as f64 * inv_total,
        f_vol_node: vol_counts[3] as f64 * inv_total,
        f_mass_void: if sum_scaled > 0.0 {
            mass_sums[0] * inv_mass
        } else {
            vol_counts[0] as f64 * inv_total
        },
        f_mass_sheet: if sum_scaled > 0.0 {
            mass_sums[1] * inv_mass
        } else {
            vol_counts[1] as f64 * inv_total
        },
        f_mass_filament: if sum_scaled > 0.0 {
            mass_sums[2] * inv_mass
        } else {
            vol_counts[2] as f64 * inv_total
        },
        f_mass_node: if sum_scaled > 0.0 {
            mass_sums[3] * inv_mass
        } else {
            vol_counts[3] as f64 * inv_total
        },
    };

    Ok(TWebGridResult {
        grid_n,
        box_size_mpc,
        smoothing_mpc,
        lambda_th,
        classes,
        lambda1,
        lambda2,
        lambda3,
        shear_qr,
        delta_smooth,
        fractions,
    })
}

/// Deposit 3D gas/mass cells onto a periodic `grid_n^3` mesh via Cloud-In-Cell (CIC) interpolation.
pub fn deposit_snapshot_cic(snap: &GasSnapshot, grid_n: usize) -> (Vec<f64>, f64) {
    let raw_box = snap.meta.view_extent_kpc();
    let box_kpc = if raw_box.is_finite() && raw_box > 100.0 {
        raw_box
    } else {
        100.0
    };
    if grid_n == 0 {
        return (Vec::new(), box_kpc * 1e-3);
    }
    let total = grid_n * grid_n * grid_n;
    let mut grid = vec![0.0f64; total];
    let inv_box_kpc = 1.0 / box_kpc;
    let half = 0.5 * box_kpc;
    let n_f = grid_n as f64;
    let n_sq = grid_n * grid_n;
    let n_part = snap
        .len()
        .min(snap.mass_msun.len())
        .min(snap.x_kpc.len())
        .min(snap.y_kpc.len())
        .min(snap.z_kpc.len());

    for i in 0..n_part {
        let raw_m = snap.mass_msun[i] as f64;
        if !raw_m.is_finite() {
            continue;
        }
        let m = raw_m.max(1.0);
        let x = snap.x_kpc[i] as f64;
        let y = snap.y_kpc[i] as f64;
        let z = snap.z_kpc[i] as f64;
        if !x.is_finite() || !y.is_finite() || !z.is_finite() {
            continue;
        }
        let ux = ((x + half) * inv_box_kpc).rem_euclid(1.0) * n_f;
        let uy = ((y + half) * inv_box_kpc).rem_euclid(1.0) * n_f;
        let uz = ((z + half) * inv_box_kpc).rem_euclid(1.0) * n_f;

        let fx = ux.floor();
        let fy = uy.floor();
        let fz = uz.floor();
        let ix0 = (fx as usize) % grid_n;
        let iy0 = (fy as usize) % grid_n;
        let iz0 = (fz as usize) % grid_n;
        let ix1 = if ix0 + 1 == grid_n { 0 } else { ix0 + 1 };
        let iy1 = if iy0 + 1 == grid_n { 0 } else { iy0 + 1 };
        let iz1 = if iz0 + 1 == grid_n { 0 } else { iz0 + 1 };

        let dx = ux - fx;
        let dy = uy - fy;
        let dz = uz - fz;
        let wx0 = 1.0 - dx;
        let wy0 = 1.0 - dy;
        let m_wz0 = m * (1.0 - dz);
        let m_wz1 = m * dz;

        let z0_base = iz0 * n_sq;
        let z1_base = iz1 * n_sq;
        let y0_off = iy0 * grid_n;
        let y1_off = iy1 * grid_n;

        let w00 = m_wz0 * wy0;
        let w01 = m_wz0 * dy;
        let w10 = m_wz1 * wy0;
        let w11 = m_wz1 * dy;

        grid[z0_base + y0_off + ix0] += w00 * wx0;
        grid[z0_base + y0_off + ix1] += w00 * dx;
        grid[z0_base + y1_off + ix0] += w01 * wx0;
        grid[z0_base + y1_off + ix1] += w01 * dx;
        grid[z1_base + y0_off + ix0] += w10 * wx0;
        grid[z1_base + y0_off + ix1] += w10 * dx;
        grid[z1_base + y1_off + ix0] += w11 * wx0;
        grid[z1_base + y1_off + ix1] += w11 * dx;
    }

    // Add a tiny uniform cosmic background floor so completely empty cells don't dominate ratios
    let mean_v: f64 = grid.iter().sum::<f64>() / (total as f64);
    let floor = if mean_v.is_finite() {
        (mean_v * 0.02).max(1e-6)
    } else {
        1e-6
    };
    for v in &mut grid {
        *v += floor;
    }

    (grid, box_kpc * 1e-3)
}

/// Compute $N$-th nearest-neighbor local overdensity $\delta_N = \frac{N / (\frac{4}{3}\pi r_N^3)}{\bar{n}} - 1$.
pub fn compute_delta_n(
    positions_mpc: &[[f64; 3]],
    target_idx: usize,
    n_neighbors: usize,
    mean_number_density_mpc3: f64,
) -> Option<f64> {
    if positions_mpc.len() <= n_neighbors
        || target_idx >= positions_mpc.len()
        || n_neighbors == 0
        || !mean_number_density_mpc3.is_finite()
        || mean_number_density_mpc3 <= 0.0
    {
        return None;
    }
    let p0 = positions_mpc[target_idx];
    if !p0[0].is_finite() || !p0[1].is_finite() || !p0[2].is_finite() {
        return None;
    }
    let mut dists_sq: Vec<f64> = Vec::with_capacity(positions_mpc.len() - 1);
    for (i, p) in positions_mpc.iter().enumerate() {
        if i == target_idx || !p[0].is_finite() || !p[1].is_finite() || !p[2].is_finite() {
            continue;
        }
        let dx = p[0] - p0[0];
        let dy = p[1] - p0[1];
        let dz = p[2] - p0[2];
        let d2 = dx * dx + dy * dy + dz * dz;
        if d2.is_finite() {
            dists_sq.push(d2);
        }
    }
    if dists_sq.len() < n_neighbors {
        return None;
    }
    let (_, nth_sq, _) = dists_sq.select_nth_unstable_by(n_neighbors - 1, |a, b| a.total_cmp(b));
    let r_n = nth_sq.sqrt().max(1e-4);
    let vol = (4.0 / 3.0) * PI * r_n * r_n * r_n;
    let local_n = (n_neighbors as f64) / vol;
    let delta = local_n / mean_number_density_mpc3 - 1.0;
    delta.is_finite().then_some(delta)
}

/// DisPerSE cosmic-web proximity scorecard and $\delta_5$ local density.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DisperseCompass {
    pub d_skel_mpc_h: f64,
    pub d_node_mpc_h: f64,
    pub d_saddle_1_mpc_h: f64,
    pub d_saddle_2_mpc_h: Option<f64>,
    pub d_minima_mpc_h: f64,
    pub delta_5: f64,
    pub subhalo_id: Option<i64>,
    pub from_catalog: bool,
    pub source_label: String,
}

/// Complete JSON response returned by `POST /api/analysis/environment`.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EnvironmentAnalysisResponse {
    pub source_label: String,
    pub preset: String,
    pub grid_n: usize,
    pub box_size_mpc: f64,
    pub smoothing_mpc: f64,
    pub lambda_th: f64,
    pub halo_class: CosmicWebClass,
    pub halo_class_label: String,
    pub halo_eigenvalues: [f64; 3],
    pub halo_shear_qr: f64,
    pub halo_overdensity: f64,
    pub halo_slice_xy: [usize; 2],
    pub fractions: CosmicWebFractions,
    /// Flattened `grid_n x grid_n` midplane $T$-Web class codes (`0=Void, 1=Sheet, 2=Filament, 3=Node`).
    pub slice_classes: Vec<u8>,
    /// Flattened `grid_n x grid_n` midplane smoothed overdensity `log10(max(1 + delta, 0.05))`.
    pub slice_log_one_plus_delta: Vec<f32>,
    /// Flattened `grid_n x grid_n` midplane tidal shear $q_R$.
    pub slice_shear_qr: Vec<f32>,
    pub disperse: DisperseCompass,
}

/// Build a physically realistic synthetic large-scale cosmic-web density box (`N^3`)
/// tailored to a galaxy preset so offline demos show genuine Nodes, Filaments, Sheets, and Voids!
fn build_synthetic_cosmic_web_grid(
    preset: &str,
    grid_n: usize,
) -> (Vec<f64>, f64, [usize; 2], String) {
    let box_mpc = 24.0;
    let total = grid_n * grid_n * grid_n;
    let mut rho = vec![0.42f64; total];
    let n_f = grid_n as f64;
    let half = grid_n / 2;

    // Periodic signed coordinate difference in [-L/2, L/2]
    let pdist = |a: f64, b: f64| -> f64 {
        let mut d = a - b;
        if d > 0.5 * box_mpc {
            d -= box_mpc;
        } else if d < -0.5 * box_mpc {
            d += box_mpc;
        }
        d
    };

    // Place a realistic cosmic web skeleton: 2 cluster nodes, connecting filaments, a sheet, and 2 voids
    let (node_a, node_b, void_a, void_b, target_xy, label) = match preset {
        "elliptical_bulge" => (
            [12.0, 12.0, 12.0],
            [4.5, 20.0, 12.0],
            [19.5, 19.0, 12.0],
            [5.0, 5.5, 12.0],
            [half, half],
            "T-Web Cosmic Web Box (Massive Node / Cluster Core)".to_string(),
        ),
        "major_merger" => (
            [11.0, 11.4, 12.0],
            [15.6, 14.8, 12.0],
            [4.2, 18.8, 12.0],
            [19.8, 5.2, 12.0],
            [half, half],
            "T-Web Cosmic Web Box (Filament-Node Merger Junction)".to_string(),
        ),
        _ => (
            // spiral_disk: target halo sits cleanly inside a prominent cosmic filament between two nodes
            [5.2, 6.0, 12.0],
            [18.8, 18.0, 12.0],
            [18.5, 5.5, 12.0],
            [5.5, 18.5, 12.0],
            [half, half],
            "T-Web Cosmic Web Box (Cosmic Filament Disk Halo)".to_string(),
        ),
    };

    // Precompute 1D separable Gaussian tables to avoid 7 * grid_n^3 exp() calls inside the 3D loop.
    let coords: Vec<f64> = (0..grid_n)
        .map(|i| (i as f64 + 0.5) / n_f * box_mpc)
        .collect();
    let gauss1d = |center: f64, sigma: f64| -> Vec<f64> {
        let inv_2s2 = 1.0 / (2.0 * sigma * sigma);
        coords
            .iter()
            .map(|&c| {
                let d = pdist(c, center);
                (-d * d * inv_2s2).exp()
            })
            .collect()
    };

    let na_x = gauss1d(node_a[0], 1.95);
    let na_y = gauss1d(node_a[1], 1.95);
    let na_z = gauss1d(node_a[2], 1.95);
    let nb_x = gauss1d(node_b[0], 2.1);
    let nb_y = gauss1d(node_b[1], 2.1);
    let nb_z = gauss1d(node_b[2], 2.1);

    let va_x = gauss1d(void_a[0], 3.8);
    let va_y = gauss1d(void_a[1], 3.8);
    let va_z = gauss1d(void_a[2], 3.8);
    let vb_x = gauss1d(void_b[0], 3.6);
    let vb_y = gauss1d(void_b[1], 3.6);
    let vb_z = gauss1d(void_b[2], 3.6);

    let fil_main_z = gauss1d(12.0, 1.85);
    let inv_2s2_fil_main = 1.0 / (2.0 * 1.85 * 1.85);
    // pdist(coords[ix], coords[iy]) depends only on |ix - iy| on a uniform periodic grid
    let fil_main_diag: Vec<f64> = (0..grid_n)
        .map(|delta| {
            let d_diag = pdist(coords[delta], coords[0]) * std::f64::consts::FRAC_1_SQRT_2;
            (-d_diag * d_diag * inv_2s2_fil_main).exp()
        })
        .collect();

    let fil_sub_x = gauss1d(node_a[0], 1.65);
    let fil_sub_z = gauss1d(12.0, 1.65);
    let sheet_z = gauss1d(12.0, 2.8);

    for iz in 0..grid_n {
        let na_z_c = 6.8 * na_z[iz];
        let nb_z_c = 5.2 * nb_z[iz];
        let va_z_c = 0.34 * va_z[iz];
        let vb_z_c = 0.32 * vb_z[iz];
        let fil_main_z_c = 2.65 * fil_main_z[iz];
        let fil_sub_z_c = 1.55 * fil_sub_z[iz];
        let sheet_term = 0.55 * sheet_z[iz];
        let base_z = 0.45 + sheet_term;
        for iy in 0..grid_n {
            let na_zy = na_z_c * na_y[iy];
            let nb_zy = nb_z_c * nb_y[iy];
            let va_zy = va_z_c * va_y[iy];
            let vb_zy = vb_z_c * vb_y[iy];
            let row_base = (iz * grid_n + iy) * grid_n;
            for ix in 0..grid_n {
                let node_term = na_zy * na_x[ix] + nb_zy * nb_x[ix];
                let fil_main = fil_main_z_c * fil_main_diag[ix.abs_diff(iy)];
                let fil_sub = fil_sub_z_c * fil_sub_x[ix];
                let void_dip = va_zy * va_x[ix] + vb_zy * vb_x[ix];
                rho[row_base + ix] = (base_z + node_term + fil_main + fil_sub - void_dip).max(0.03);
            }
        }
    }

    (rho, box_mpc, target_xy, label)
}

/// Extract DisPerSE distances from the joined session catalog if a `TngDisperse` table
/// or canonical DisPerSE columns (`d_skel`, `d_node`, `d_saddle_1`, `d_minima`) are loaded.
fn lookup_disperse_from_catalog(
    catalog: Option<&JoinedCatalogStore>,
    subhalo_id: Option<i64>,
) -> Option<DisperseCompass> {
    let store = catalog?;
    if store.is_empty() || store.row_ids.is_empty() {
        return None;
    }

    let find_col = |candidates: &[&str]| -> Option<&[f64]> {
        for cand in candidates {
            for col in &store.columns {
                let key = col.meta.key.as_str();
                let stripped = key.rsplit('.').next().unwrap_or(key);
                if key.eq_ignore_ascii_case(cand) || stripped.eq_ignore_ascii_case(cand) {
                    return Some(&col.values);
                }
            }
        }
        None
    };

    let d_skel_col = find_col(&["d_skel", "disperse.d_skel"])?;
    let d_node_col = find_col(&["d_node", "disperse.d_node"]);
    let d_sad1_col = find_col(&["d_saddle_1", "disperse.d_saddle_1"]);
    let d_sad2_col = find_col(&["d_saddle_2", "disperse.d_saddle_2"]);
    let d_min_col = find_col(&["d_minima", "disperse.d_minima"]);

    let row_idx = subhalo_id
        .and_then(|sid| store.row_ids.iter().position(|&id| id == sid))
        .unwrap_or(0);
    let sid = store.row_ids[row_idx];

    let d_skel = d_skel_col.get(row_idx).copied()?;
    if !d_skel.is_finite() || d_skel < 0.0 {
        return None;
    }
    let d_node = d_node_col
        .and_then(|c| c.get(row_idx).copied())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(d_skel * 2.4);
    let d_sad1 = d_sad1_col
        .and_then(|c| c.get(row_idx).copied())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(d_skel * 1.5);
    let d_sad2 = d_sad2_col
        .and_then(|c| c.get(row_idx).copied())
        .filter(|v| v.is_finite() && *v >= 0.0);
    let d_min = d_min_col
        .and_then(|c| c.get(row_idx).copied())
        .filter(|v| v.is_finite() && *v >= 0.0)
        .unwrap_or(4.8);

    // Estimate delta_5 monotonically from cosmic-web proximity (calibrated to TNG50-1 Snap 99)
    let delta_5 = (3.4 / (d_skel.max(0.08)).powf(0.85) + 4.2 / (d_node.max(0.15)).powf(0.95) - 1.0)
        .clamp(-0.85, 85.0);

    let has_disperse_fam = store
        .tables
        .iter()
        .any(|t| t.family == CatalogFamily::TngDisperse);
    let source_label = if has_disperse_fam {
        format!("Joined TNG DisPerSE Catalog (SubfindID {sid})")
    } else {
        format!("Joined Session Catalog (ID {sid})")
    };

    Some(DisperseCompass {
        d_skel_mpc_h: d_skel,
        d_node_mpc_h: d_node,
        d_saddle_1_mpc_h: d_sad1,
        d_saddle_2_mpc_h: d_sad2,
        d_minima_mpc_h: d_min,
        delta_5,
        subhalo_id: Some(sid),
        from_catalog: true,
        source_label,
    })
}

/// High-level cosmic web environment analysis for the active snapshot (or preset) + optional catalog.
pub fn analyze_environment(
    snap: Option<&GasSnapshot>,
    catalog: Option<&JoinedCatalogStore>,
    preset: Option<&str>,
    grid_n: Option<usize>,
    smoothing_mpc: Option<f64>,
    lambda_th: Option<f64>,
    subhalo_id: Option<i64>,
) -> Result<EnvironmentAnalysisResponse, String> {
    let n = grid_n.unwrap_or(32);
    let n = if n.is_power_of_two() && (16..=64).contains(&n) {
        n
    } else {
        32
    };
    let l_th = lambda_th.unwrap_or(0.08);
    let preset_key = preset
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .unwrap_or("active")
        .to_ascii_lowercase();

    let use_snapshot = preset_key == "active" && snap.is_some_and(|s| !s.is_empty());
    let (density, box_mpc, target_xy, source_label, effective_preset) = if use_snapshot {
        let s = snap.expect("checked is_some");
        let (grid, b_mpc) = deposit_snapshot_cic(s, n);
        (
            grid,
            b_mpc,
            [n / 2, n / 2],
            format!("CIC T-Web from Snapshot ({})", s.meta.name),
            "active".to_string(),
        )
    } else {
        let synth_key = if preset_key == "active" {
            "spiral_disk"
        } else {
            preset_key.as_str()
        };
        let (grid, b_mpc, xy, lbl) = build_synthetic_cosmic_web_grid(synth_key, n);
        (grid, b_mpc, xy, lbl, synth_key.to_string())
    };

    let default_rs = (box_mpc / (n as f64) * 1.45).max(0.02);
    let rs = match smoothing_mpc {
        Some(v) if !v.is_finite() || v < 0.0 => {
            return Err("smoothing_mpc must be finite and non-negative".to_string());
        }
        Some(v) => v,
        None => default_rs,
    };

    let tweb = classify_tweb_from_grid(&density, n, box_mpc, rs, l_th)?;
    let mid_z = n / 2;
    let halo_idx = tweb.cell_index(target_xy[0], target_xy[1], mid_z);
    let halo_class = tweb.classes[halo_idx];
    let halo_eigenvalues = [
        tweb.lambda1[halo_idx],
        tweb.lambda2[halo_idx],
        tweb.lambda3[halo_idx],
    ];
    let halo_shear_qr = tweb.shear_qr[halo_idx];
    let halo_overdensity = tweb.delta_smooth[halo_idx];

    // Extract 2D midplane slice (z = mid_z)
    let mut slice_classes = Vec::with_capacity(n * n);
    let mut slice_log_one_plus_delta = Vec::with_capacity(n * n);
    let mut slice_shear_qr = Vec::with_capacity(n * n);
    for iy in 0..n {
        for ix in 0..n {
            let idx = tweb.cell_index(ix, iy, mid_z);
            slice_classes.push(tweb.classes[idx].code());
            let d = (1.0 + tweb.delta_smooth[idx]).max(0.05).log10() as f32;
            slice_log_one_plus_delta.push(d);
            slice_shear_qr.push(tweb.shear_qr[idx] as f32);
        }
    }

    // DisPerSE compass: prefer joined catalog when loaded (and not overridden by non-active preset)
    let disperse = if effective_preset == "active" {
        lookup_disperse_from_catalog(catalog, subhalo_id)
    } else {
        None
    }
    .unwrap_or_else(|| {
        // Derive a clearly labeled T-Web reference compass from the halo's cosmic web class & density
        let (d_skel, d_node, d_sad1, d_sad2, d_min, delta_5) = match (effective_preset.as_str(), halo_class) {
            ("elliptical_bulge", _) | (_, CosmicWebClass::Node) => {
                (0.18, 0.26, 1.15, Some(2.40), 7.85, (14.2 + halo_overdensity.max(0.0) * 3.5).min(60.0))
            }
            ("major_merger", _) => {
                (0.32, 0.94, 0.82, Some(2.15), 6.10, (7.4 + halo_overdensity.max(0.0) * 2.2).min(45.0))
            }
            (_, CosmicWebClass::Filament) => {
                (0.41, 3.25, 1.48, Some(2.90), 5.40, (2.15 + halo_overdensity.max(0.0) * 1.1).min(25.0))
            }
            (_, CosmicWebClass::Sheet) => {
                (1.75, 5.60, 2.85, Some(1.40), 3.60, (0.35 + halo_overdensity * 0.4).clamp(-0.6, 8.0))
            }
            (_, CosmicWebClass::Void) => {
                (4.65, 9.80, 5.90, Some(3.10), 0.92, (-0.72 + halo_overdensity * 0.15).clamp(-0.92, 0.2))
            }
        };
        DisperseCompass {
            d_skel_mpc_h: d_skel,
            d_node_mpc_h: d_node,
            d_saddle_1_mpc_h: d_sad1,
            d_saddle_2_mpc_h: d_sad2,
            d_minima_mpc_h: d_min,
            delta_5,
            subhalo_id,
            from_catalog: false,
            source_label: "T-Web Reference Compass (Load DisPerSE Catalog for Exact IDs)".to_string(),
        }
    });

    Ok(EnvironmentAnalysisResponse {
        source_label,
        preset: effective_preset,
        grid_n: n,
        box_size_mpc: box_mpc,
        smoothing_mpc: rs,
        lambda_th: l_th,
        halo_class,
        halo_class_label: halo_class.display_name().to_string(),
        halo_eigenvalues,
        halo_shear_qr,
        halo_overdensity,
        halo_slice_xy: target_xy,
        fractions: tweb.fractions,
        slice_classes,
        slice_log_one_plus_delta,
        slice_shear_qr,
        disperse,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tweb_spherical_gaussian_overdensity_classifies_center_as_node() {
        let n = 32usize;
        let box_mpc = 32.0;
        let sigma = 3.0;
        let c = 16.0;
        let mut rho = vec![1.0; n * n * n];
        for iz in 0..n {
            for iy in 0..n {
                for ix in 0..n {
                    let dx = ix as f64 - c;
                    let dy = iy as f64 - c;
                    let dz = iz as f64 - c;
                    let r2 = dx * dx + dy * dy + dz * dz;
                    rho[(iz * n + iy) * n + ix] = 1.0 + 5.0 * (-r2 / (2.0 * sigma * sigma)).exp();
                }
            }
        }
        let res = classify_tweb_from_grid(&rho, n, box_mpc, 1.0, 0.0).unwrap();
        let evals = res.eigenvalues_at(16, 16, 16);
        assert_eq!(res.class_at(16, 16, 16), CosmicWebClass::Node);
        assert!(evals[2] > 0.0, "Expected lambda_3 > 0 at node center, got {:?}", evals);
        // Spherical symmetry -> all 3 eigenvalues nearly equal, tiny tidal shear
        assert!((evals[0] - evals[2]).abs() < 0.05 * evals[0]);
    }

    #[test]
    fn tweb_cylindrical_filament_along_z_classifies_core_as_filament() {
        let n = 32usize;
        let box_mpc = 32.0;
        let sigma = 3.0;
        let c = 16.0;
        let mut rho = vec![1.0; n * n * n];
        for iz in 0..n {
            for iy in 0..n {
                for ix in 0..n {
                    let dx = ix as f64 - c;
                    let dy = iy as f64 - c;
                    let r2 = dx * dx + dy * dy;
                    rho[(iz * n + iy) * n + ix] = 1.0 + 4.0 * (-r2 / (2.0 * sigma * sigma)).exp();
                }
            }
        }
        let res = classify_tweb_from_grid(&rho, n, box_mpc, 1.0, 0.0).unwrap();
        let evals = res.eigenvalues_at(16, 16, 16);
        assert_eq!(res.class_at(16, 16, 16), CosmicWebClass::Filament);
        assert!(evals[0] > 0.0 && evals[1] > 0.0 && evals[2] <= 0.0, "got {:?}", evals);
    }

    #[test]
    fn tweb_planar_sheet_classifies_plane_as_sheet() {
        let n = 32usize;
        let box_mpc = 32.0;
        let sigma = 2.5;
        let c = 16.0;
        let mut rho = vec![1.0; n * n * n];
        for iz in 0..n {
            for iy in 0..n {
                for ix in 0..n {
                    let dx = ix as f64 - c;
                    rho[(iz * n + iy) * n + ix] =
                        1.0 + 4.0 * (-(dx * dx) / (2.0 * sigma * sigma)).exp();
                }
            }
        }
        let res = classify_tweb_from_grid(&rho, n, box_mpc, 1.0, 0.0).unwrap();
        let evals = res.eigenvalues_at(16, 16, 16);
        assert_eq!(res.class_at(16, 16, 16), CosmicWebClass::Sheet);
        assert!(
            evals[0] > 0.0 && evals[1] <= 0.0 && evals[2] <= 0.0,
            "got {:?}",
            evals
        );
    }

    #[test]
    fn tweb_spherical_underdense_cavity_classifies_center_as_void() {
        let n = 32usize;
        let box_mpc = 32.0;
        let sigma = 3.5;
        let c = 16.0;
        let mut rho = vec![1.0; n * n * n];
        for iz in 0..n {
            for iy in 0..n {
                for ix in 0..n {
                    let dx = ix as f64 - c;
                    let dy = iy as f64 - c;
                    let dz = iz as f64 - c;
                    let r2 = dx * dx + dy * dy + dz * dz;
                    rho[(iz * n + iy) * n + ix] = 1.0 - 0.85 * (-r2 / (2.0 * sigma * sigma)).exp();
                }
            }
        }
        let res = classify_tweb_from_grid(&rho, n, box_mpc, 1.0, 0.0).unwrap();
        let evals = res.eigenvalues_at(16, 16, 16);
        assert_eq!(res.class_at(16, 16, 16), CosmicWebClass::Void);
        assert!(evals[0] <= 0.0, "Expected lambda_1 <= 0 inside void, got {:?}", evals);
    }

    #[test]
    fn delta_5_nearest_neighbor_overdensity_is_accurate() {
        // Place 5 neighbors on a sphere of radius 1.0 Mpc around origin -> local density = 5 / (4/3 pi)
        let pts = vec![
            [0.0, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [-1.0, 0.0, 0.0],
            [0.0, 1.0, 0.0],
            [0.0, -1.0, 0.0],
            [0.0, 0.0, 1.0],
            [5.0, 5.0, 5.0],
        ];
        let mean_n = 0.25;
        let d5 = compute_delta_n(&pts, 0, 5, mean_n).unwrap();
        let expected = (5.0 / ((4.0 / 3.0) * PI)) / mean_n - 1.0;
        assert!((d5 - expected).abs() < 1e-10);
    }

    #[test]
    fn analyze_environment_integrates_disperse_catalog() {
        let tables = crate::catalog::build_demo_tng50_bundle();
        let joined = JoinedCatalogStore::join_tables(tables, crate::catalog::JoinMode::Left).unwrap();
        let snap = GasSnapshot::load_preset("demo-cgm", Some(4096)).unwrap();
        let res = analyze_environment(
            Some(&snap),
            Some(&joined),
            Some("active"),
            Some(16),
            None,
            None,
            Some(488530),
        )
        .unwrap();
        assert!(res.disperse.from_catalog);
        assert_eq!(res.disperse.subhalo_id, Some(488530));
        assert!(res.disperse.d_skel_mpc_h > 0.0);
        let vol_sum = res.fractions.f_vol_node
            + res.fractions.f_vol_filament
            + res.fractions.f_vol_sheet
            + res.fractions.f_vol_void;
        assert!((vol_sum - 1.0).abs() < 1e-9);
    }

    #[test]
    fn fft3d_radix2_matches_direct_dft_reference_to_1e11() {
        let n = 8usize;
        let total = n * n * n;
        let mut input = Vec::with_capacity(total);
        for iz in 0..n {
            for iy in 0..n {
                for ix in 0..n {
                    let f = (iz * 17 + iy * 7 + ix * 3) as f64;
                    input.push(C64::new((0.37 * f).sin(), (0.29 * f + 0.5).cos()));
                }
            }
        }

        let direct_dft3d = |src: &[C64], inverse: bool| -> Vec<C64> {
            let sign = if inverse { 1.0 } else { -1.0 };
            let scale = if inverse { 1.0 / (total as f64) } else { 1.0 };
            let mut out = vec![C64::default(); total];
            for kz in 0..n {
                for ky in 0..n {
                    for kx in 0..n {
                        let mut sum = C64::default();
                        for iz in 0..n {
                            for iy in 0..n {
                                for ix in 0..n {
                                    let phase = sign
                                        * 2.0
                                        * PI
                                        * ((kx * ix + ky * iy + kz * iz) as f64)
                                        / (n as f64);
                                    let (s, c) = phase.sin_cos();
                                    sum = sum.add(src[(iz * n + iy) * n + ix].mul(C64::new(c, s)));
                                }
                            }
                        }
                        out[(kz * n + ky) * n + kx] = sum.scale(scale);
                    }
                }
            }
            out
        };

        let mut fwd = input.clone();
        fft3d_radix2(&mut fwd, n, false);
        let ref_fwd = direct_dft3d(&input, false);
        let max_fwd_err = fwd
            .iter()
            .zip(ref_fwd.iter())
            .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
            .fold(0.0_f64, f64::max);
        assert!(max_fwd_err < 1e-11, "3D FFT forward max err = {max_fwd_err:.3e}");

        let mut inv = fwd.clone();
        fft3d_radix2(&mut inv, n, true);
        let ref_inv = direct_dft3d(&fwd, true);
        let max_inv_err = inv
            .iter()
            .zip(ref_inv.iter())
            .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
            .fold(0.0_f64, f64::max);
        assert!(max_inv_err < 1e-11, "3D FFT inverse max err = {max_inv_err:.3e}");
    }

    #[test]
    fn tweb_paired_inverse_ffts_match_unpaired_reference_to_1e11() {
        let n = 16usize;
        let total = n * n * n;
        let box_mpc = 24.0;
        let smoothing_mpc = 1.8;
        let lambda_th = 0.05;

        let mut density = vec![0.0_f64; total];
        for iz in 0..n {
            for iy in 0..n {
                for ix in 0..n {
                    let x = ix as f64;
                    let y = iy as f64;
                    let z = iz as f64;
                    density[(iz * n + iy) * n + ix] = 1.0
                        + 2.5 * (-((x - 5.2).powi(2) + (y - 9.7).powi(2) + (z - 7.1).powi(2)) / 9.0).exp()
                        + 0.4 * (0.31 * x + 0.19 * y - 0.23 * z).sin()
                        + 0.2 * (0.53 * y + 0.41 * z).cos();
                }
            }
        }

        let res = classify_tweb_from_grid(&density, n, box_mpc, smoothing_mpc, lambda_th).unwrap();

        // Direct unpaired reference using separate 3D IFFTs per T_ij component
        let mean_rho = density.iter().sum::<f64>() / (total as f64);
        let mut delta_k: Vec<C64> = density
            .iter()
            .map(|&r| C64::new(r / mean_rho - 1.0, 0.0))
            .collect();
        fft3d_radix2(&mut delta_k, n, false);

        let half_n = n / 2;
        let dk = 2.0 * PI / box_mpc;
        let k_diag: Vec<f64> = (0..n)
            .map(|m| (if m <= half_n { m as f64 } else { (m as isize - n as isize) as f64 }) * dk)
            .collect();
        let k_off: Vec<f64> = (0..n)
            .map(|m| if m == half_n { 0.0 } else { k_diag[m] })
            .collect();
        let rs2_half = 0.5 * smoothing_mpc * smoothing_mpc;

        let comp_pairs = [(0, 0), (1, 1), (2, 2), (0, 1), (0, 2), (1, 2)];
        let mut ref_t = Vec::with_capacity(6);
        for &(ci, cj) in &comp_pairs {
            let is_diag = ci == cj;
            let mut buf = vec![C64::default(); total];
            for iz in 0..n {
                let kz_d = k_diag[iz];
                let kz_c = if is_diag { k_diag[iz] } else { k_off[iz] };
                for iy in 0..n {
                    let ky_d = k_diag[iy];
                    let ky_c = if is_diag { k_diag[iy] } else { k_off[iy] };
                    for ix in 0..n {
                        let kx_d = k_diag[ix];
                        let kx_c = if is_diag { k_diag[ix] } else { k_off[ix] };
                        let k2 = kx_d * kx_d + ky_d * ky_d + kz_d * kz_d;
                        let idx = (iz * n + iy) * n + ix;
                        if k2 > 0.0 {
                            let kv = [kx_c, ky_c, kz_c];
                            let factor = (kv[ci] * kv[cj] / k2) * (-k2 * rs2_half).exp();
                            buf[idx] = delta_k[idx].scale(factor);
                        }
                    }
                }
            }
            fft3d_radix2(&mut buf, n, true);
            ref_t.push(
                buf.iter()
                    .map(|c| if c.re.abs() < 1e-12 { 0.0 } else { c.re })
                    .collect::<Vec<f64>>(),
            );
        }

        let mut max_ev_err = 0.0_f64;
        for idx in 0..total {
            let ev = eigenvalues_sym3x3(
                ref_t[0][idx],
                ref_t[1][idx],
                ref_t[2][idx],
                ref_t[3][idx],
                ref_t[4][idx],
                ref_t[5][idx],
            );
            max_ev_err = max_ev_err
                .max((res.lambda1[idx] - ev[0]).abs())
                .max((res.lambda2[idx] - ev[1]).abs())
                .max((res.lambda3[idx] - ev[2]).abs());
            assert_eq!(
                res.classes[idx],
                CosmicWebClass::from_eigenvalues(ev[0], ev[1], ev[2], lambda_th)
            );
        }
        assert!(max_ev_err < 1e-11, "T-Web paired IFFT eigenvalue max err = {max_ev_err:.3e}");
    }

    #[test]
    fn synthetic_cosmic_web_separable_tables_match_direct_3d_formula() {
        let grid_n = 16usize;
        let (rho, box_mpc, _, _) = build_synthetic_cosmic_web_grid("spiral_disk", grid_n);
        let n_f = grid_n as f64;
        let pdist = |a: f64, b: f64| -> f64 {
            let mut d = (a - b).abs();
            if d > 0.5 * box_mpc {
                d = box_mpc - d;
            }
            d
        };
        let node_a = [5.2_f64, 6.0, 12.0];
        let node_b = [18.8_f64, 18.0, 12.0];
        let void_a = [18.5_f64, 5.5, 12.0];
        let void_b = [5.5_f64, 18.5, 12.0];

        let mut max_err = 0.0_f64;
        for iz in 0..grid_n {
            let z = (iz as f64 + 0.5) / n_f * box_mpc;
            for iy in 0..grid_n {
                let y = (iy as f64 + 0.5) / n_f * box_mpc;
                for ix in 0..grid_n {
                    let x = (ix as f64 + 0.5) / n_f * box_mpc;
                    let r2_na = pdist(x, node_a[0]).powi(2)
                        + pdist(y, node_a[1]).powi(2)
                        + pdist(z, node_a[2]).powi(2);
                    let r2_nb = pdist(x, node_b[0]).powi(2)
                        + pdist(y, node_b[1]).powi(2)
                        + pdist(z, node_b[2]).powi(2);
                    let node_term = 6.8 * (-r2_na / (2.0 * 1.95 * 1.95)).exp()
                        + 5.2 * (-r2_nb / (2.0 * 2.1 * 2.1)).exp();
                    let d_diag = pdist(x, y) * std::f64::consts::FRAC_1_SQRT_2;
                    let dz = pdist(z, 12.0);
                    let fil_main =
                        2.65 * (-(d_diag * d_diag + dz * dz) / (2.0 * 1.85 * 1.85)).exp();
                    let dx_f2 = pdist(x, node_a[0]);
                    let fil_sub =
                        1.55 * (-(dx_f2 * dx_f2 + dz * dz) / (2.0 * 1.65 * 1.65)).exp();
                    let sheet_term = 0.55 * (-(dz * dz) / (2.0 * 2.8 * 2.8)).exp();
                    let r2_va = pdist(x, void_a[0]).powi(2)
                        + pdist(y, void_a[1]).powi(2)
                        + pdist(z, void_a[2]).powi(2);
                    let r2_vb = pdist(x, void_b[0]).powi(2)
                        + pdist(y, void_b[1]).powi(2)
                        + pdist(z, void_b[2]).powi(2);
                    let void_dip = 0.34 * (-r2_va / (2.0 * 3.8 * 3.8)).exp()
                        + 0.32 * (-r2_vb / (2.0 * 3.6 * 3.6)).exp();
                    let ref_val =
                        (0.45 + node_term + fil_main + fil_sub + sheet_term - void_dip).max(0.03);
                    let idx = (iz * grid_n + iy) * grid_n + ix;
                    max_err = max_err.max((rho[idx] - ref_val).abs());
                }
            }
        }
        assert!(
            max_err < 1e-12,
            "Separable cosmic web grid mismatch: max_err={max_err:.3e}"
        );
    }

    #[test]
    fn test_wave100c_environment_golden_parity() {
        // 1. Verify O(N) quickselect compute_delta_n matches naive full-sort + per-element sqrt.
        let mut pts = Vec::with_capacity(64);
        for i in 0..64 {
            let f = i as f64;
            pts.push([
                (f * 1.37).sin() * 10.0,
                (f * 2.19).cos() * 10.0,
                (f * 0.83).sin() * 10.0,
            ]);
        }
        let mean_n = 0.015;
        for &k in &[1usize, 5, 12] {
            let got = compute_delta_n(&pts, 7, k, mean_n).expect("valid delta_n");
            let p0 = pts[7];
            let mut ref_dists: Vec<f64> = pts
                .iter()
                .enumerate()
                .filter(|&(i, _)| i != 7)
                .map(|(_, p)| {
                    ((p[0] - p0[0]).powi(2) + (p[1] - p0[1]).powi(2) + (p[2] - p0[2]).powi(2))
                        .sqrt()
                })
                .collect();
            ref_dists.sort_by(|a, b| a.total_cmp(b));
            let r_n = ref_dists[k - 1].max(1e-4);
            let ref_delta = (k as f64) / ((4.0 / 3.0) * PI * r_n.powi(3)) / mean_n - 1.0;
            let rel = (got - ref_delta).abs() / ref_delta.abs().max(1.0);
            assert!(
                rel <= 1e-12,
                "compute_delta_n parity failed for k={k}: got={got}, ref={ref_delta}, rel={rel:.3e}"
            );
        }

        // 2. Verify unrolled CIC deposition matches naive 2x2x2 loop + background floor.
        let snap = crate::snapshot::GasSnapshot::generate_for_object(
            "spiral_disk",
            None,
            None,
            None,
            200,
        );
        let grid_n = 16usize;
        let (got_grid, got_box_mpc) = deposit_snapshot_cic(&snap, grid_n);
        let box_kpc = snap.meta.view_extent_kpc().max(100.0);
        let half = 0.5 * box_kpc;
        let n_f = grid_n as f64;
        let total = grid_n * grid_n * grid_n;
        let mut ref_grid = vec![0.0f64; total];
        for i in 0..snap.len() {
            let m = (snap.mass_msun[i] as f64).max(1.0);
            if !m.is_finite() {
                continue;
            }
            let ux = (((snap.x_kpc[i] as f64) + half) / box_kpc).rem_euclid(1.0) * n_f;
            let uy = (((snap.y_kpc[i] as f64) + half) / box_kpc).rem_euclid(1.0) * n_f;
            let uz = (((snap.z_kpc[i] as f64) + half) / box_kpc).rem_euclid(1.0) * n_f;
            let ix0 = (ux.floor() as usize) % grid_n;
            let iy0 = (uy.floor() as usize) % grid_n;
            let iz0 = (uz.floor() as usize) % grid_n;
            let ix = [ix0, (ix0 + 1) % grid_n];
            let iy = [iy0, (iy0 + 1) % grid_n];
            let iz = [iz0, (iz0 + 1) % grid_n];
            let wx = [1.0 - (ux - ux.floor()), ux - ux.floor()];
            let wy = [1.0 - (uy - uy.floor()), uy - uy.floor()];
            let wz = [1.0 - (uz - uz.floor()), uz - uz.floor()];
            for a in 0..2 {
                for b in 0..2 {
                    for c in 0..2 {
                        let idx = (iz[c] * grid_n + iy[b]) * grid_n + ix[a];
                        ref_grid[idx] += m * wx[a] * wy[b] * wz[c];
                    }
                }
            }
        }
        let mean_v: f64 = ref_grid.iter().sum::<f64>() / (total as f64);
        let floor = (mean_v * 0.02).max(1e-6);
        for v in &mut ref_grid {
            *v += floor;
        }
        assert!((got_box_mpc - box_kpc / 1000.0).abs() <= 1e-12);
        for (idx, (&g, &r)) in got_grid.iter().zip(ref_grid.iter()).enumerate() {
            let rel = (g - r).abs() / r.abs().max(1.0);
            assert!(
                rel <= 1e-12,
                "CIC mismatch at voxel {idx}: got={g}, ref={r}, rel={rel:.3e}"
            );
        }

        // 3. Verify T-Web spectral classification invariants on the deposited grid.
        let tweb = classify_tweb_from_grid(&got_grid, grid_n, got_box_mpc, 0.25, 0.08)
            .expect("tweb classification");
        let f_vol = tweb.fractions.f_vol_void
            + tweb.fractions.f_vol_sheet
            + tweb.fractions.f_vol_filament
            + tweb.fractions.f_vol_node;
        assert!((f_vol - 1.0).abs() <= 1e-12, "f_vol sum={f_vol}");

        // 4. Verify subnormal positive density grid does not overflow inv_mean_rho into NaN/Inf.
        let subnormal_grid = vec![1e-320_f64; 8 * 8 * 8];
        let sub_tweb = classify_tweb_from_grid(&subnormal_grid, 8, 1.0, 0.25, 0.08)
            .expect("subnormal tweb classification");
        let sub_f_vol = sub_tweb.fractions.f_vol_void
            + sub_tweb.fractions.f_vol_sheet
            + sub_tweb.fractions.f_vol_filament
            + sub_tweb.fractions.f_vol_node;
        assert!(
            sub_f_vol.is_finite() && (sub_f_vol - 1.0).abs() <= 1e-12,
            "subnormal f_vol={sub_f_vol}"
        );
    }

    #[test]
    fn test_environment_edge_cases_reject_invalid_inputs_and_avoid_panics() {
        // Non-finite inputs to eigenvalues_sym3x3 return NaN; huge finite inputs do not overflow.
        let bad_ev = eigenvalues_sym3x3(f64::NAN, 1.0, 2.0, 0.0, 0.0, 0.0);
        assert!(bad_ev.iter().all(|v| v.is_nan()));
        let inf_ev = eigenvalues_sym3x3(f64::INFINITY, 1.0, 2.0, 0.0, 0.0, 0.0);
        assert!(inf_ev.iter().all(|v| v.is_nan()));
        let big_ev = eigenvalues_sym3x3(1e200, 2e200, 3e200, 1e199, 0.0, 0.0);
        assert!(big_ev.iter().all(|v| v.is_finite()));
        assert!(tidal_shear_qr(1e200, 0.0, -1e200).is_finite());
        let extreme_ev = eigenvalues_sym3x3(1e308, -1e308, 0.0, 1.0, 0.0, 0.0);
        assert!(extreme_ev.iter().all(|v| v.is_finite()));

        // classify_tweb_from_grid rejects NaN, Inf, negative density, bad smoothing/lambda_th, tiny box.
        let ok_grid = vec![1.0_f64; 8 * 8 * 8];
        let mut neg_grid = ok_grid.clone();
        neg_grid[0] = -0.1;
        let mut nan_grid = ok_grid.clone();
        nan_grid[5] = f64::NAN;
        let mut inf_grid = ok_grid.clone();
        inf_grid[9] = f64::INFINITY;
        assert!(classify_tweb_from_grid(&neg_grid, 8, 10.0, 1.0, 0.08).is_err());
        assert!(classify_tweb_from_grid(&nan_grid, 8, 10.0, 1.0, 0.08).is_err());
        assert!(classify_tweb_from_grid(&inf_grid, 8, 10.0, 1.0, 0.08).is_err());
        assert!(classify_tweb_from_grid(&ok_grid, 8, 10.0, -1.0, 0.08).is_err());
        assert!(classify_tweb_from_grid(&ok_grid, 8, 10.0, f64::NAN, 0.08).is_err());
        assert!(classify_tweb_from_grid(&ok_grid, 8, 10.0, f64::INFINITY, 0.08).is_err());
        assert!(classify_tweb_from_grid(&ok_grid, 8, 10.0, 1.0, f64::NAN).is_err());
        assert!(classify_tweb_from_grid(&ok_grid, 8, 10.0, 1.0, f64::INFINITY).is_err());
        assert!(classify_tweb_from_grid(&ok_grid, 8, 1e-320, 1.0, 0.08).is_err());

        // Huge finite density grid (sum overflows f64::MAX without scaling) and huge smoothing stay finite.
        let huge_grid = vec![1e306_f64; 8 * 8 * 8];
        let huge_res = classify_tweb_from_grid(&huge_grid, 8, 10.0, 1e200, 0.08).unwrap();
        assert!(huge_res.delta_smooth.iter().all(|v| v.is_finite()));
        assert!((huge_res.fractions.f_mass_void - 1.0).abs() <= 1e-12);

        // deposit_snapshot_cic handles grid_n == 0 and NaN/Inf particle coordinates/masses safely.
        let mut snap = GasSnapshot::generate_synthetic_cgm(4, 17);
        let (empty_g, _) = deposit_snapshot_cic(&snap, 0);
        assert!(empty_g.is_empty());
        snap.mass_msun[0] = f32::NAN;
        snap.mass_msun[1] = f32::INFINITY;
        snap.x_kpc[2] = f32::NAN;
        snap.y_kpc[3] = f32::INFINITY;
        let (cic, _) = deposit_snapshot_cic(&snap, 8);
        assert!(cic.iter().all(|v| v.is_finite()));

        // compute_delta_n handles NaN target, insufficient finite neighbors, and zero/neg density.
        let pts = vec![
            [f64::NAN, 0.0, 0.0],
            [1.0, 0.0, 0.0],
            [f64::INFINITY, 0.0, 0.0],
            [2.0, 0.0, 0.0],
        ];
        assert!(compute_delta_n(&pts, 0, 1, 0.1).is_none());
        assert!(compute_delta_n(&pts, 1, 2, 0.1).is_none());
        assert!(compute_delta_n(&pts, 1, 1, 0.0).is_none());
        assert!(compute_delta_n(&pts, 1, 1, -1.0).is_none());
        assert!(compute_delta_n(&pts, 1, 1, 1e-320).is_none());

        // analyze_environment rejects explicit negative/NaN smoothing_mpc and NaN lambda_th.
        assert!(analyze_environment(None, None, Some("spiral_disk"), Some(16), Some(-0.5), None, None).is_err());
        assert!(analyze_environment(None, None, Some("spiral_disk"), Some(16), Some(f64::NAN), None, None).is_err());
        assert!(analyze_environment(None, None, Some("spiral_disk"), Some(16), None, Some(f64::NAN), None).is_err());

        // lookup_disperse_from_catalog guards ragged columns, negative/non-finite d_skel, and bad optional cols.
        let tables = crate::catalog::build_demo_tng50_bundle();
        let mut joined =
            JoinedCatalogStore::join_tables(tables, crate::catalog::JoinMode::Left).unwrap();
        let target_sid = joined.row_ids[1];
        for col in &mut joined.columns {
            if col.meta.key.eq_ignore_ascii_case("d_skel")
                || col.meta.key.eq_ignore_ascii_case("disperse.d_skel")
            {
                col.values.truncate(1); // ragged: row_idx 1 is out of bounds
            }
        }
        assert!(lookup_disperse_from_catalog(Some(&joined), Some(target_sid)).is_none());

        let row0_sid = joined.row_ids[0];
        for col in &mut joined.columns {
            if col.meta.key.eq_ignore_ascii_case("d_skel")
                || col.meta.key.eq_ignore_ascii_case("disperse.d_skel")
            {
                col.values[0] = -0.25;
            }
        }
        assert!(lookup_disperse_from_catalog(Some(&joined), Some(row0_sid)).is_none());

        for col in &mut joined.columns {
            if col.meta.key.eq_ignore_ascii_case("d_skel")
                || col.meta.key.eq_ignore_ascii_case("disperse.d_skel")
            {
                col.values[0] = 0.4;
            } else if col.meta.key.eq_ignore_ascii_case("d_node")
                || col.meta.key.eq_ignore_ascii_case("disperse.d_node")
            {
                col.values[0] = -1.0;
            } else if col.meta.key.eq_ignore_ascii_case("d_saddle_1")
                || col.meta.key.eq_ignore_ascii_case("disperse.d_saddle_1")
            {
                col.values[0] = f64::NAN;
            }
        }
        let compass = lookup_disperse_from_catalog(Some(&joined), Some(row0_sid)).unwrap();
        assert!((compass.d_skel_mpc_h - 0.4).abs() < 1e-12);
        assert!((compass.d_node_mpc_h - 0.4 * 2.4).abs() < 1e-12);
        assert!((compass.d_saddle_1_mpc_h - 0.4 * 1.5).abs() < 1e-12);
    }
}
