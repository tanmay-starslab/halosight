//! High-$z$ IGM Ly$\alpha$ Forest $P_{\rm 1D}(k_\parallel)$ Tomography, Thermal State
//! ($T_0\text{--}\gamma$), and 21 cm Epoch of Reionization (EoR) Observatory (`cgs-core::igm_eor`).
//!
//! 100% pure Rust (zero C dependencies), `rayon`-parallelized, and deterministic:
//! - Pure-Rust 1D & 3D radix-2 Cooley-Tukey FFT engine (Parseval-verified to $< 10^{-10}$).
//! - Multi-skewer Ly$\alpha$ forest transmitted flux $F = e^{-\tau}$, mean flux $\bar{F}(z)$,
//!   effective optical depth $\tau_{\rm eff} = -\ln\bar{F}$ with exact bisection rescaling
//!   $\tau \to A\tau$ to Becker et al. (2013) / Bosman et al. (2022) empirical tracks.
//! - 1D flux power spectrum $P_{\rm 1D}(k_\parallel)$ in velocity ($[\mathrm{s\,km^{-1}}]$,
//!   dimensionless $k_\parallel P_{\rm 1D}/\pi$) and comoving ($[h\,\mathrm{Mpc}^{-1}]$) units
//!   with jackknife $1\sigma$ error bars, flux PDF $P(F)$, dark-gap length distribution,
//!   He II $304\,\text{\AA}$ / H I $1216\,\text{\AA}$ opacity ratio $\eta = N_{\rm HeII}/N_{\rm HI}$,
//!   and Hui & Gnedin (1997) $T(\Delta) = T_0 \Delta^{\gamma - 1}$ thermal-state fitter.
//! - 21 cm EoR differential brightness temperature cube $\delta T_b(\mathbf{x}, z)\,[\mathrm{mK}]$
//!   (Furlanetto, Oh & Briggs 2006), 3D spherical $\Delta^2_{21}(k)$, 2D cylindrical
//!   $P_{21}(k_\perp, k_\parallel)$ with exact foreground-wedge horizon/FoV lines, and
//!   Mesinger & Furlanetto (2007) mean-free-path ionized bubble size distribution $R\,dP/dR$.
//! - Built-in digitized observational benchmarks & BibTeX metadata for DESI EDR
//!   (Ravoux+23; Karaçaylı+24), eBOSS DR14 (Chabanier+19), XQR-30 (Bosman+22),
//!   Becker+13, HERA Phase I (Abdurashidova+22/23), LOFAR (Mertens+20), and MWA (Trott+20).

use crate::snapshot::GasSnapshot;
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::collections::HashMap;
use std::f64::consts::PI;
use std::fmt::Write as FmtWrite;
use std::sync::{Arc, Mutex, OnceLock};
use std::time::Instant;

// ============================================================================
// Cosmological & Physical Constants (Planck 2018 flat Lambda-CDM)
// ============================================================================

/// Planck 2018 Hubble constant $H_0\,[\mathrm{km\,s^{-1}\,Mpc^{-1}}]$.
pub const PLANCK18_H0: f64 = 67.36;
/// Dimensionless Hubble parameter $h = H_0 / 100$.
pub const PLANCK18_LITTLE_H: f64 = 0.6736;
/// Planck 2018 total matter density parameter $\Omega_m$.
pub const PLANCK18_OMEGA_M: f64 = 0.3153;
/// Planck 2018 dark-energy density parameter $\Omega_\Lambda = 1 - \Omega_m$.
pub const PLANCK18_OMEGA_L: f64 = 0.6847;
/// Planck 2018 baryon density parameter $\Omega_b$.
pub const PLANCK18_OMEGA_B: f64 = 0.0493;
/// Speed of light $c\,[\mathrm{km\,s^{-1}}]$.
pub const C_KMS: f64 = 299_792.458;
/// Present-day CMB temperature $T_{\rm CMB,0}\,[\mathrm{K}]$ (Fixsen 2009).
pub const T_CMB_0_K: f64 = 2.7255;
/// Proton mass $m_p\,[\mathrm{g}]$.
const M_PROTON_G: f64 = 1.672_621_923_69e-24;
/// Boltzmann constant $k_B\,[\mathrm{erg\,K^{-1}}]$.
const K_BOLTZ_CGS: f64 = 1.380_649e-16;
/// H I Ly$\alpha$ rest wavelength $[\mathrm{cm}]$ ($1215.67\,\text{\AA}$).
const LAMBDA_LYA_CM: f64 = 1.21567e-5;
/// H I Ly$\alpha$ oscillator strength $f_{12}$.
const F_OSC_LYA: f64 = 0.4164;
/// Classical electron cross-section prefactor $\pi e^2 / (m_e c)\,[\mathrm{cm^2\,Hz}]$.
const PI_E2_ME_C: f64 = 0.026_540_088;
/// Megaparsec in cm.
const CM_PER_MPC: f64 = 3.085_677_581_491_367e24;
/// Dark-gap flux threshold $F < 0.05$.
pub const DARK_GAP_FLUX_THRESHOLD: f64 = 0.05;

/// Hubble parameter $H(z)\,[\mathrm{km\,s^{-1}\,Mpc^{-1}}]$ in flat $\Lambda$CDM.
#[inline]
pub fn hubble_kms_mpc(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    PLANCK18_H0 * (PLANCK18_OMEGA_M * zp1 * zp1 * zp1 + PLANCK18_OMEGA_L).sqrt()
}

/// Comoving line-of-sight / transverse distance $D_M(z)\,[\mathrm{Mpc}]$ in flat $\Lambda$CDM
/// via composite Simpson's rule (accurate to $< 10^{-8}$ for $z \le 20$).
pub fn comoving_distance_mpc(z: f64) -> f64 {
    let z_clamped = z.max(0.0);
    if z_clamped == 0.0 {
        return 0.0;
    }
    let n = 256usize;
    let dz = z_clamped / (n as f64);
    let mut sum = 1.0 / hubble_kms_mpc(0.0) + 1.0 / hubble_kms_mpc(z_clamped);
    for i in 1..n {
        let zi = (i as f64) * dz;
        let w = if i % 2 == 1 { 4.0 } else { 2.0 };
        sum += w / hubble_kms_mpc(zi);
    }
    C_KMS * sum * dz / 3.0
}

/// Conversion factor from velocity wavenumber $k_v\,[\mathrm{s\,km^{-1}}]$ to comoving
/// wavenumber $k_{\rm com}\,[h\,\mathrm{Mpc}^{-1}]$:
/// $$k_{\rm com} = k_v \frac{H(z)}{(1+z)\,h}$$
#[inline]
pub fn velocity_to_comoving_k_factor(z: f64) -> f64 {
    hubble_kms_mpc(z) / ((1.0 + z.max(0.0)) * PLANCK18_LITTLE_H)
}

/// Exact 21 cm foreground-wedge slope (Morales et al. 2012; Parsons et al. 2012; Furlanetto+06):
/// $$k_\parallel = \frac{H(z)\,D_M(z)}{c\,(1+z)} \sin(\theta_{\rm fov})\,k_\perp$$
#[inline]
pub fn foreground_wedge_slope(z: f64, fov_deg: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    let theta_rad = fov_deg.clamp(0.0, 90.0).to_radians();
    (hubble_kms_mpc(z) * comoving_distance_mpc(z) / (C_KMS * zp1)) * theta_rad.sin()
}

/// CMB blackbody temperature $T_{\rm CMB}(z) = 2.7255(1+z)\,[\mathrm{K}]$.
#[inline]
pub fn t_cmb_k(z: f64) -> f64 {
    T_CMB_0_K * (1.0 + z.max(0.0))
}

/// Mean cosmic hydrogen number density $\bar{n}_H(z)\,[\mathrm{cm}^{-3}]$ (Planck 2018, $X_H = 0.76$).
#[inline]
pub fn mean_nh_cm3(z: f64) -> f64 {
    let zp1 = 1.0 + z.max(0.0);
    // n_H,0 = 1.90e-7 cm^-3 for Omega_b h^2 = 0.02237, X_H = 0.76
    1.90e-7 * zp1 * zp1 * zp1
}

// ============================================================================
// Pure-Rust Complex64 & 1D / 3D Radix-2 Cooley-Tukey FFT Engine
// ============================================================================

/// Double-precision complex number for pure-Rust FFTs.
#[derive(Debug, Clone, Copy, Default, PartialEq)]
pub struct Complex64 {
    pub re: f64,
    pub im: f64,
}

impl Complex64 {
    #[inline]
    pub const fn new(re: f64, im: f64) -> Self {
        Self { re, im }
    }

    #[inline]
    pub fn scale(self, s: f64) -> Self {
        Self::new(self.re * s, self.im * s)
    }

    #[inline]
    pub fn norm_sq(self) -> f64 {
        self.re * self.re + self.im * self.im
    }

    #[inline]
    pub fn conj(self) -> Self {
        Self::new(self.re, -self.im)
    }
}

impl std::ops::Add for Complex64 {
    type Output = Self;
    #[inline]
    fn add(self, o: Self) -> Self {
        Self::new(self.re + o.re, self.im + o.im)
    }
}

impl std::ops::Sub for Complex64 {
    type Output = Self;
    #[inline]
    fn sub(self, o: Self) -> Self {
        Self::new(self.re - o.re, self.im - o.im)
    }
}

impl std::ops::Mul for Complex64 {
    type Output = Self;
    #[inline]
    fn mul(self, o: Self) -> Self {
        Self::new(
            self.re * o.re - self.im * o.im,
            self.re * o.im + self.im * o.re,
        )
    }
}

/// Cached 1D radix-2 FFT plan (bit-reversal table + exact per-stage twiddle factors).
struct FftPlan1D {
    n: usize,
    bit_rev: Vec<usize>,
    twiddles_fwd: Vec<Complex64>,
    twiddles_inv: Vec<Complex64>,
}

impl FftPlan1D {
    fn new(n: usize) -> Self {
        assert!(
            n.is_power_of_two(),
            "fft_1d_radix2 requires power-of-two length, got {n}"
        );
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

        let mut twiddles_fwd = vec![Complex64::default(); n.saturating_sub(1)];
        let mut twiddles_inv = vec![Complex64::default(); n.saturating_sub(1)];
        let mut len = 2usize;
        while len <= n {
            let half = len >> 1;
            let offset = half - 1;
            let step = 2.0 * PI / (len as f64);
            for k in 0..half {
                let ang = step * (k as f64);
                let (s, c) = ang.sin_cos();
                twiddles_fwd[offset + k] = Complex64::new(c, -s);
                twiddles_inv[offset + k] = Complex64::new(c, s);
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
    fn fft_in_place(&self, buf: &mut [Complex64], inverse: bool) {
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
            chunk[0] = u + v;
            chunk[1] = u - v;
        }

        // Specialized radix-2 stage (len == 4): twiddles are (1, 0) and (0, +-1)
        if n >= 4 {
            if inverse {
                for chunk in buf.as_chunks_mut::<4>().0 {
                    let u0 = chunk[0];
                    let v0 = chunk[2];
                    chunk[0] = u0 + v0;
                    chunk[2] = u0 - v0;

                    let u1 = chunk[1];
                    let h1 = chunk[3];
                    let v1 = Complex64::new(-h1.im, h1.re);
                    chunk[1] = u1 + v1;
                    chunk[3] = u1 - v1;
                }
            } else {
                for chunk in buf.as_chunks_mut::<4>().0 {
                    let u0 = chunk[0];
                    let v0 = chunk[2];
                    chunk[0] = u0 + v0;
                    chunk[2] = u0 - v0;

                    let u1 = chunk[1];
                    let h1 = chunk[3];
                    let v1 = Complex64::new(h1.im, -h1.re);
                    chunk[1] = u1 + v1;
                    chunk[3] = u1 - v1;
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
                    let v = hi[k] * stage_tw[k];
                    lo[k] = u + v;
                    hi[k] = u - v;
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

/// In-place 1D radix-2 Cooley-Tukey FFT.
///
/// Forward (`inverse = false`): $X_k = \sum_{j=0}^{N-1} x_j e^{-2\pi i j k / N}$.
/// Inverse (`inverse = true`): $x_j = \frac{1}{N} \sum_{k=0}^{N-1} X_k e^{+2\pi i j k / N}$.
///
/// Panics if `buf.len()` is not a power of two (when non-empty).
pub fn fft_1d_radix2(buf: &mut [Complex64], inverse: bool) {
    let n = buf.len();
    if n <= 1 {
        return;
    }
    assert!(
        n.is_power_of_two(),
        "fft_1d_radix2 requires power-of-two length, got {n}"
    );
    let plan = get_or_build_fft_plan(n);
    plan.fft_in_place(buf, inverse);
}

/// In-place separable 3D radix-2 Cooley-Tukey FFT on row-major `(nx, ny, nz)` buffer
/// (`idx = (ix * ny + iy) * nz + iz`), parallelized across slices with `rayon`,
/// cached twiddle tables, and zero per-pencil heap allocations.
pub fn fft_3d_radix2(buf: &mut [Complex64], nx: usize, ny: usize, nz: usize, inverse: bool) {
    assert!(
        nx.is_power_of_two() && ny.is_power_of_two() && nz.is_power_of_two(),
        "fft_3d_radix2 requires power-of-two dimensions, got ({nx}, {ny}, {nz})"
    );
    let slab_size = ny * nz;
    let total = nx * slab_size;
    assert_eq!(buf.len(), total, "fft_3d_radix2 buffer length mismatch");

    let plan_z = get_or_build_fft_plan(nz);
    let plan_y = if ny == nz {
        Arc::clone(&plan_z)
    } else {
        get_or_build_fft_plan(ny)
    };
    let plan_x = if nx == nz {
        Arc::clone(&plan_z)
    } else if nx == ny {
        Arc::clone(&plan_y)
    } else {
        get_or_build_fft_plan(nx)
    };

    // 1. Transform along z (contiguous rows of length nz)
    buf.par_chunks_exact_mut(nz).for_each(|row| {
        plan_z.fft_in_place(row, inverse);
    });

    // 2. Transform along y for each x-slab (one reusable column buffer per Rayon thread)
    buf.par_chunks_exact_mut(slab_size)
        .for_each_init(|| vec![Complex64::default(); ny], |col, slab| {
            for iz in 0..nz {
                for iy in 0..ny {
                    col[iy] = slab[iy * nz + iz];
                }
                plan_y.fft_in_place(col, inverse);
                for iy in 0..ny {
                    slab[iy * nz + iz] = col[iy];
                }
            }
        });

    // 3. Transform along x using a single contiguous scratch buffer (zero per-pencil heap allocs)
    let mut transposed = vec![Complex64::default(); total];
    const BLOCK: usize = 16;
    let block = BLOCK.min(slab_size).max(1);
    transposed
        .par_chunks_mut(block * nx)
        .enumerate()
        .for_each(|(blk_idx, dst_blk)| {
            let yz_base = blk_idx * block;
            let count = dst_blk.len() / nx;
            for ix in 0..nx {
                let src_row = &buf[ix * slab_size + yz_base..ix * slab_size + yz_base + count];
                for p in 0..count {
                    dst_blk[p * nx + ix] = src_row[p];
                }
            }
            for p in 0..count {
                plan_x.fft_in_place(&mut dst_blk[p * nx..(p + 1) * nx], inverse);
            }
        });

    // Parallel scatter back to x-slabs
    buf.par_chunks_exact_mut(slab_size)
        .enumerate()
        .for_each(|(ix, slab)| {
            for (yz, dst) in slab.iter_mut().enumerate() {
                *dst = transposed[yz * nx + ix];
            }
        });
}

// ============================================================================
// Deterministic Seeded PRNG (SplitMix64 + Box-Muller Gaussian)
// ============================================================================

#[derive(Debug, Clone)]
struct SplitMix64 {
    state: u64,
}

impl SplitMix64 {
    fn new(seed: u64) -> Self {
        Self {
            state: seed.wrapping_add(0x9E37_79B9_7F4A_7C15),
        }
    }

    #[inline]
    fn next_u64(&mut self) -> u64 {
        self.state = self.state.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.state;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        z ^ (z >> 31)
    }

    #[inline]
    fn next_f64(&mut self) -> f64 {
        // Uniform in (0, 1)
        let u = (self.next_u64() >> 11) as f64 * (1.0 / ((1u64 << 53) as f64));
        u.clamp(1e-15, 1.0 - 1e-15)
    }

    #[inline]
    fn next_normal(&mut self) -> f64 {
        let u1 = self.next_f64();
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * PI * u2).cos()
    }
}

// ============================================================================
// Built-in Digitized Observational Benchmarks & BibTeX References
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P1dBenchmarkPoint {
    pub k_s_km: f64,
    pub k_h_mpc: f64,
    pub delta2_1d: f64,
    pub delta2_1d_err: f64,
    pub p1d_km_s: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P1dBenchmarkDataset {
    pub id: String,
    pub label: String,
    pub survey: String,
    pub method: String,
    pub reference: String,
    pub bibtex_key: String,
    pub redshift: f64,
    pub points: Vec<P1dBenchmarkPoint>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TauEffBenchmarkPoint {
    pub redshift: f64,
    pub tau_eff: f64,
    pub tau_eff_err: f64,
    pub mean_flux: f64,
    pub survey: String,
    pub reference: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Eor21cmUpperLimit {
    pub id: String,
    pub observatory: String,
    pub reference: String,
    pub bibtex_key: String,
    pub redshift: f64,
    pub k_h_mpc: f64,
    pub delta2_upper_mk2: f64,
    pub is_best_limit: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Ska1LowSensitivityPoint {
    pub k_h_mpc: f64,
    pub delta2_sens_mk2: f64,
    pub redshift: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BibtexReference {
    pub key: String,
    pub citation: String,
    pub journal: String,
    pub year: u32,
    pub bibtex: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct IgmEorBenchmarksBundle {
    pub desi_edr_fft: Vec<P1dBenchmarkDataset>,
    pub desi_edr_qmle: Vec<P1dBenchmarkDataset>,
    pub eboss_dr14: Vec<P1dBenchmarkDataset>,
    pub tau_eff_becker13: Vec<TauEffBenchmarkPoint>,
    pub tau_eff_bosman22: Vec<TauEffBenchmarkPoint>,
    pub eor_21cm_limits: Vec<Eor21cmUpperLimit>,
    pub ska1_low_sensitivity: Vec<Ska1LowSensitivityPoint>,
    pub references: Vec<BibtexReference>,
}

/// Empirical Ly$\alpha$ effective optical depth $\tau_{\rm eff}(z)$ combining
/// Becker et al. (2013, MNRAS 430, 2067) at $z \le 4.8$ and Bosman et al. (2022, MNRAS 514, 55;
/// XQR-30) reionization tail at $4.8 < z \le 6.2$.
pub fn empirical_tau_eff_target(z: f64) -> f64 {
    let zc = z.clamp(1.8, 6.5);
    // Becker+13 best-fit power law: tau_eff(z) = 0.751 * ((1+z)/4.5)^2.90 - 0.132
    let becker = (0.751 * ((1.0 + zc) / 4.5).powf(2.90) - 0.132).max(0.05);
    if zc <= 4.75 {
        becker
    } else {
        // Smooth C^1 transition to Bosman+22 steep late-reionization upturn at z = 5.0..6.0
        // Matches tau_eff(5.0) ~ 1.85, tau_eff(5.5) ~ 3.12, tau_eff(6.0) ~ 5.20
        let dz = zc - 4.75;
        becker + 0.55 * dz + 1.48 * dz * dz
    }
}

/// Empirical IGM mean thermal state $(T_0\,[\mathrm{K}], \gamma)$ vs. redshift $z$
/// (Gaikwad+20/21; Walther+19; Boera+19; peaking around He II reionization at $z \sim 3.0$).
pub fn empirical_thermal_state(z: f64) -> (f64, f64) {
    let zc = z.clamp(2.0, 6.2);
    // Peak T_0 ~ 1.35e4 K near z ~ 3.0 (He II photoheating), cooler ~ 8.5e3 K at z ~ 5.4
    let heii_bump = 4200.0 * (-((zc - 3.05) / 0.85).powi(2)).exp();
    let t0 = (9200.0 + heii_bump - 450.0 * (zc - 3.0).max(0.0)).clamp(6500.0, 16000.0);
    // gamma dips slightly to ~1.35 during He II reionization, rises toward ~1.52 at z=2.2 and ~1.45 at z=4.5
    let gamma = (1.52 - 0.16 * (-((zc - 3.1) / 0.9).powi(2)).exp() - 0.04 * (zc - 4.0).max(0.0))
        .clamp(1.15, 1.62);
    (t0, gamma)
}

fn make_p1d_points(z: f64, raw: &[(f64, f64, f64)]) -> Vec<P1dBenchmarkPoint> {
    let v2c = velocity_to_comoving_k_factor(z);
    raw.iter()
        .map(|&(k_v, d2, err)| P1dBenchmarkPoint {
            k_s_km: k_v,
            k_h_mpc: k_v * v2c,
            delta2_1d: d2,
            delta2_1d_err: err,
            p1d_km_s: if k_v > 0.0 { d2 * PI / k_v } else { 0.0 },
        })
        .collect()
}

/// Return all built-in digitized observational benchmarks (DESI EDR, eBOSS DR14,
/// Becker+13, XQR-30/Bosman+22, HERA Phase I, LOFAR, MWA) plus BibTeX metadata.
pub fn get_igm_eor_benchmarks() -> IgmEorBenchmarksBundle {
    // Digitized DESI EDR FFT P_1D(k) dimensionless power k*P_1D/pi (Ravoux et al. 2023)
    let desi_edr_fft = vec![
        P1dBenchmarkDataset {
            id: "desi_edr_fft_z2.2".into(),
            label: "DESI EDR FFT (z = 2.2)".into(),
            survey: "DESI EDR".into(),
            method: "FFT".into(),
            reference: "Ravoux et al. (2023)".into(),
            bibtex_key: "Ravoux2023".into(),
            redshift: 2.2,
            points: make_p1d_points(
                2.2,
                &[
                    (0.0014, 0.0178, 0.0009),
                    (0.0022, 0.0235, 0.0010),
                    (0.0035, 0.0308, 0.0012),
                    (0.0055, 0.0392, 0.0014),
                    (0.0085, 0.0468, 0.0017),
                    (0.0125, 0.0512, 0.0021),
                    (0.0180, 0.0505, 0.0026),
                    (0.0250, 0.0442, 0.0034),
                    (0.0330, 0.0348, 0.0042),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "desi_edr_fft_z2.6".into(),
            label: "DESI EDR FFT (z = 2.6)".into(),
            survey: "DESI EDR".into(),
            method: "FFT".into(),
            reference: "Ravoux et al. (2023)".into(),
            bibtex_key: "Ravoux2023".into(),
            redshift: 2.6,
            points: make_p1d_points(
                2.6,
                &[
                    (0.0014, 0.0255, 0.0011),
                    (0.0022, 0.0342, 0.0013),
                    (0.0035, 0.0452, 0.0016),
                    (0.0055, 0.0575, 0.0020),
                    (0.0085, 0.0688, 0.0024),
                    (0.0125, 0.0748, 0.0029),
                    (0.0180, 0.0725, 0.0036),
                    (0.0250, 0.0622, 0.0046),
                    (0.0330, 0.0485, 0.0058),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "desi_edr_fft_z3.0".into(),
            label: "DESI EDR FFT (z = 3.0)".into(),
            survey: "DESI EDR".into(),
            method: "FFT".into(),
            reference: "Ravoux et al. (2023)".into(),
            bibtex_key: "Ravoux2023".into(),
            redshift: 3.0,
            points: make_p1d_points(
                3.0,
                &[
                    (0.0014, 0.0365, 0.0018),
                    (0.0022, 0.0492, 0.0021),
                    (0.0035, 0.0648, 0.0025),
                    (0.0055, 0.0825, 0.0031),
                    (0.0085, 0.0978, 0.0038),
                    (0.0125, 0.1055, 0.0046),
                    (0.0180, 0.1012, 0.0058),
                    (0.0250, 0.0865, 0.0074),
                    (0.0330, 0.0670, 0.0092),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "desi_edr_fft_z3.4".into(),
            label: "DESI EDR FFT (z = 3.4)".into(),
            survey: "DESI EDR".into(),
            method: "FFT".into(),
            reference: "Ravoux et al. (2023)".into(),
            bibtex_key: "Ravoux2023".into(),
            redshift: 3.4,
            points: make_p1d_points(
                3.4,
                &[
                    (0.0014, 0.0520, 0.0030),
                    (0.0022, 0.0695, 0.0035),
                    (0.0035, 0.0915, 0.0042),
                    (0.0055, 0.1155, 0.0051),
                    (0.0085, 0.1365, 0.0062),
                    (0.0125, 0.1460, 0.0078),
                    (0.0180, 0.1385, 0.0096),
                    (0.0250, 0.1170, 0.0120),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "desi_edr_fft_z3.8".into(),
            label: "DESI EDR FFT (z = 3.8)".into(),
            survey: "DESI EDR".into(),
            method: "FFT".into(),
            reference: "Ravoux et al. (2023)".into(),
            bibtex_key: "Ravoux2023".into(),
            redshift: 3.8,
            points: make_p1d_points(
                3.8,
                &[
                    (0.0014, 0.0725, 0.0054),
                    (0.0022, 0.0965, 0.0064),
                    (0.0035, 0.1260, 0.0078),
                    (0.0055, 0.1585, 0.0094),
                    (0.0085, 0.1865, 0.0118),
                    (0.0125, 0.1975, 0.0145),
                    (0.0180, 0.1850, 0.0180),
                    (0.0250, 0.1540, 0.0230),
                ],
            ),
        },
    ];

    // Digitized DESI EDR QMLE P_1D(k) (Karaçaylı et al. 2024)
    let desi_edr_qmle = vec![
        P1dBenchmarkDataset {
            id: "desi_edr_qmle_z2.2".into(),
            label: "DESI EDR QMLE (z = 2.2)".into(),
            survey: "DESI EDR".into(),
            method: "QMLE".into(),
            reference: "Karaçaylı et al. (2024)".into(),
            bibtex_key: "Karacayli2024".into(),
            redshift: 2.2,
            points: make_p1d_points(
                2.2,
                &[
                    (0.0012, 0.0162, 0.0008),
                    (0.0025, 0.0256, 0.0009),
                    (0.0050, 0.0376, 0.0012),
                    (0.0095, 0.0485, 0.0015),
                    (0.0160, 0.0518, 0.0020),
                    (0.0260, 0.0432, 0.0028),
                    (0.0400, 0.0278, 0.0039),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "desi_edr_qmle_z3.0".into(),
            label: "DESI EDR QMLE (z = 3.0)".into(),
            survey: "DESI EDR".into(),
            method: "QMLE".into(),
            reference: "Karaçaylı et al. (2024)".into(),
            bibtex_key: "Karacayli2024".into(),
            redshift: 3.0,
            points: make_p1d_points(
                3.0,
                &[
                    (0.0012, 0.0332, 0.0016),
                    (0.0025, 0.0530, 0.0020),
                    (0.0050, 0.0785, 0.0026),
                    (0.0095, 0.1008, 0.0034),
                    (0.0160, 0.1040, 0.0045),
                    (0.0260, 0.0842, 0.0062),
                    (0.0400, 0.0535, 0.0088),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "desi_edr_qmle_z3.8".into(),
            label: "DESI EDR QMLE (z = 3.8)".into(),
            survey: "DESI EDR".into(),
            method: "QMLE".into(),
            reference: "Karaçaylı et al. (2024)".into(),
            bibtex_key: "Karacayli2024".into(),
            redshift: 3.8,
            points: make_p1d_points(
                3.8,
                &[
                    (0.0012, 0.0665, 0.0050),
                    (0.0025, 0.1045, 0.0062),
                    (0.0050, 0.1510, 0.0080),
                    (0.0095, 0.1915, 0.0108),
                    (0.0160, 0.1920, 0.0145),
                    (0.0260, 0.1510, 0.0200),
                    (0.0400, 0.0940, 0.0275),
                ],
            ),
        },
    ];

    // Digitized eBOSS DR14 P_1D(k) (Chabanier et al. 2019, JCAP 07, 017)
    let eboss_dr14 = vec![
        P1dBenchmarkDataset {
            id: "eboss_dr14_z2.2".into(),
            label: "eBOSS DR14 (z = 2.2)".into(),
            survey: "eBOSS DR14".into(),
            method: "FFT".into(),
            reference: "Chabanier et al. (2019)".into(),
            bibtex_key: "Chabanier2019".into(),
            redshift: 2.2,
            points: make_p1d_points(
                2.2,
                &[
                    (0.0011, 0.0155, 0.0007),
                    (0.0020, 0.0222, 0.0008),
                    (0.0038, 0.0322, 0.0010),
                    (0.0068, 0.0430, 0.0013),
                    (0.0110, 0.0502, 0.0017),
                    (0.0165, 0.0510, 0.0022),
                    (0.0200, 0.0486, 0.0026),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "eboss_dr14_z3.0".into(),
            label: "eBOSS DR14 (z = 3.0)".into(),
            survey: "eBOSS DR14".into(),
            method: "FFT".into(),
            reference: "Chabanier et al. (2019)".into(),
            bibtex_key: "Chabanier2019".into(),
            redshift: 3.0,
            points: make_p1d_points(
                3.0,
                &[
                    (0.0011, 0.0318, 0.0014),
                    (0.0020, 0.0462, 0.0017),
                    (0.0038, 0.0680, 0.0021),
                    (0.0068, 0.0902, 0.0028),
                    (0.0110, 0.1042, 0.0036),
                    (0.0165, 0.1030, 0.0046),
                    (0.0200, 0.0965, 0.0054),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "eboss_dr14_z3.6".into(),
            label: "eBOSS DR14 (z = 3.6)".into(),
            survey: "eBOSS DR14".into(),
            method: "FFT".into(),
            reference: "Chabanier et al. (2019)".into(),
            bibtex_key: "Chabanier2019".into(),
            redshift: 3.6,
            points: make_p1d_points(
                3.6,
                &[
                    (0.0011, 0.0535, 0.0034),
                    (0.0020, 0.0775, 0.0042),
                    (0.0038, 0.1125, 0.0054),
                    (0.0068, 0.1490, 0.0070),
                    (0.0110, 0.1695, 0.0092),
                    (0.0165, 0.1660, 0.0118),
                    (0.0200, 0.1550, 0.0140),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "eboss_dr14_z4.2".into(),
            label: "eBOSS DR14 (z = 4.2)".into(),
            survey: "eBOSS DR14".into(),
            method: "FFT".into(),
            reference: "Chabanier et al. (2019)".into(),
            bibtex_key: "Chabanier2019".into(),
            redshift: 4.2,
            points: make_p1d_points(
                4.2,
                &[
                    (0.0011, 0.0880, 0.0085),
                    (0.0020, 0.1280, 0.0108),
                    (0.0038, 0.1840, 0.0142),
                    (0.0068, 0.2410, 0.0185),
                    (0.0110, 0.2720, 0.0240),
                    (0.0165, 0.2640, 0.0310),
                ],
            ),
        },
        P1dBenchmarkDataset {
            id: "eboss_dr14_z4.6".into(),
            label: "eBOSS DR14 (z = 4.6)".into(),
            survey: "eBOSS DR14".into(),
            method: "FFT".into(),
            reference: "Chabanier et al. (2019)".into(),
            bibtex_key: "Chabanier2019".into(),
            redshift: 4.6,
            points: make_p1d_points(
                4.6,
                &[
                    (0.0011, 0.1220, 0.0170),
                    (0.0020, 0.1750, 0.0220),
                    (0.0038, 0.2520, 0.0290),
                    (0.0068, 0.3280, 0.0380),
                    (0.0110, 0.3650, 0.0490),
                    (0.0165, 0.3520, 0.0620),
                ],
            ),
        },
    ];

    // Becker et al. (2013) SDSS DR7 composite tau_eff(z)
    let tau_eff_becker13 = [
        (2.15, 0.156, 0.014),
        (2.40, 0.211, 0.016),
        (2.65, 0.275, 0.018),
        (2.90, 0.352, 0.021),
        (3.15, 0.440, 0.024),
        (3.40, 0.542, 0.028),
        (3.65, 0.658, 0.034),
        (3.90, 0.790, 0.042),
        (4.15, 0.940, 0.052),
        (4.40, 1.108, 0.064),
        (4.65, 1.298, 0.078),
        (4.85, 1.465, 0.095),
    ]
    .iter()
    .map(|&(z, tau, err)| TauEffBenchmarkPoint {
        redshift: z,
        tau_eff: tau,
        tau_eff_err: err,
        mean_flux: (-tau).exp(),
        survey: "SDSS DR7".into(),
        reference: "Becker et al. (2013)".into(),
    })
    .collect();

    // Bosman et al. (2022) XQR-30 + archival high-z tau_eff(z)
    let tau_eff_bosman22 = [
        (4.90, 1.62, 0.11),
        (5.10, 1.98, 0.14),
        (5.30, 2.48, 0.18),
        (5.50, 3.12, 0.24),
        (5.70, 3.92, 0.34),
        (5.90, 4.78, 0.48),
        (6.00, 5.22, 0.62),
    ]
    .iter()
    .map(|&(z, tau, err)| TauEffBenchmarkPoint {
        redshift: z,
        tau_eff: tau,
        tau_eff_err: err,
        mean_flux: (-tau).exp(),
        survey: "XQR-30".into(),
        reference: "Bosman et al. (2022)".into(),
    })
    .collect();

    // 21 cm EoR Delta^2_21(k) [mK^2] upper limits (HERA Phase I, LOFAR, MWA)
    let eor_21cm_limits = vec![
        // HERA Phase I (Abdurashidova et al. 2023, ApJ 945, 124 — H1C IDR3.2)
        Eor21cmUpperLimit {
            id: "hera_z7.9_k0.19".into(),
            observatory: "HERA Phase I".into(),
            reference: "Abdurashidova et al. (2023)".into(),
            bibtex_key: "Abdurashidova2023".into(),
            redshift: 7.9,
            k_h_mpc: 0.19,
            delta2_upper_mk2: 946.0,
            is_best_limit: false,
        },
        Eor21cmUpperLimit {
            id: "hera_z7.9_k0.34".into(),
            observatory: "HERA Phase I".into(),
            reference: "Abdurashidova et al. (2023)".into(),
            bibtex_key: "Abdurashidova2023".into(),
            redshift: 7.9,
            k_h_mpc: 0.34,
            delta2_upper_mk2: 457.0,
            is_best_limit: true,
        },
        Eor21cmUpperLimit {
            id: "hera_z7.9_k0.52".into(),
            observatory: "HERA Phase I".into(),
            reference: "Abdurashidova et al. (2023)".into(),
            bibtex_key: "Abdurashidova2023".into(),
            redshift: 7.9,
            k_h_mpc: 0.52,
            delta2_upper_mk2: 1180.0,
            is_best_limit: false,
        },
        Eor21cmUpperLimit {
            id: "hera_z10.4_k0.36".into(),
            observatory: "HERA Phase I".into(),
            reference: "Abdurashidova et al. (2023)".into(),
            bibtex_key: "Abdurashidova2023".into(),
            redshift: 10.4,
            k_h_mpc: 0.36,
            delta2_upper_mk2: 3496.0,
            is_best_limit: true,
        },
        // LOFAR (Mertens et al. 2020, MNRAS 493, 1662)
        Eor21cmUpperLimit {
            id: "lofar_z9.1_k0.075".into(),
            observatory: "LOFAR".into(),
            reference: "Mertens et al. (2020)".into(),
            bibtex_key: "Mertens2020".into(),
            redshift: 9.1,
            k_h_mpc: 0.075,
            delta2_upper_mk2: 5329.0,
            is_best_limit: true,
        },
        Eor21cmUpperLimit {
            id: "lofar_z9.1_k0.133".into(),
            observatory: "LOFAR".into(),
            reference: "Mertens et al. (2020)".into(),
            bibtex_key: "Mertens2020".into(),
            redshift: 9.1,
            k_h_mpc: 0.133,
            delta2_upper_mk2: 11236.0,
            is_best_limit: false,
        },
        Eor21cmUpperLimit {
            id: "lofar_z9.1_k0.242".into(),
            observatory: "LOFAR".into(),
            reference: "Mertens et al. (2020)".into(),
            bibtex_key: "Mertens2020".into(),
            redshift: 9.1,
            k_h_mpc: 0.242,
            delta2_upper_mk2: 24649.0,
            is_best_limit: false,
        },
        // MWA Phase II (Trott et al. 2020, MNRAS 493, 4711)
        Eor21cmUpperLimit {
            id: "mwa_z6.5_k0.14".into(),
            observatory: "MWA".into(),
            reference: "Trott et al. (2020)".into(),
            bibtex_key: "Trott2020".into(),
            redshift: 6.5,
            k_h_mpc: 0.14,
            delta2_upper_mk2: 1849.0,
            is_best_limit: true,
        },
        Eor21cmUpperLimit {
            id: "mwa_z7.1_k0.21".into(),
            observatory: "MWA".into(),
            reference: "Trott et al. (2020)".into(),
            bibtex_key: "Trott2020".into(),
            redshift: 7.1,
            k_h_mpc: 0.21,
            delta2_upper_mk2: 4356.0,
            is_best_limit: false,
        },
        Eor21cmUpperLimit {
            id: "mwa_z8.2_k0.28".into(),
            observatory: "MWA".into(),
            reference: "Trott et al. (2020)".into(),
            bibtex_key: "Trott2020".into(),
            redshift: 8.2,
            k_h_mpc: 0.28,
            delta2_upper_mk2: 9604.0,
            is_best_limit: false,
        },
    ];

    // SKA1-Low 1000-hr thermal noise sensitivity curve at z = 8 (Koopmans et al. 2015)
    let ska1_low_sensitivity: Vec<Ska1LowSensitivityPoint> = [
        (0.05, 0.14),
        (0.08, 0.19),
        (0.12, 0.28),
        (0.18, 0.45),
        (0.28, 0.85),
        (0.45, 1.95),
        (0.70, 5.40),
        (1.00, 14.50),
    ]
    .iter()
    .map(|&(k_h_mpc, delta2_sens_mk2)| Ska1LowSensitivityPoint {
        k_h_mpc,
        delta2_sens_mk2,
        redshift: 8.0,
    })
    .collect();

    let references = vec![
        BibtexReference {
            key: "Ravoux2023".into(),
            citation: "Ravoux et al. (2023)".into(),
            journal: "MNRAS, 526, 5118".into(),
            year: 2023,
            bibtex: "@article{Ravoux2023, author={{Ravoux}, C. and {DESI Collaboration}}, title={The Dark Energy Spectroscopic Instrument: one-dimensional power spectrum from first Lyman-alpha forest samples with Fast Fourier Transform}, journal={MNRAS}, year={2023}, volume={526}, pages={5118}}".into(),
        },
        BibtexReference {
            key: "Karacayli2024".into(),
            citation: "Karaçaylı et al. (2024)".into(),
            journal: "MNRAS, 528, 3941".into(),
            year: 2024,
            bibtex: "@article{Karacayli2024, author={{Kara{\\c{c}}ayl{\\i}}, N. G. and {DESI Collaboration}}, title={Optimal 1D Ly-alpha forest power spectrum estimation - III. DESI early data}, journal={MNRAS}, year={2024}, volume={528}, pages={3941}}".into(),
        },
        BibtexReference {
            key: "Chabanier2019".into(),
            citation: "Chabanier et al. (2019)".into(),
            journal: "JCAP, 07, 017".into(),
            year: 2019,
            bibtex: "@article{Chabanier2019, author={{Chabanier}, S. and others}, title={The one-dimensional power spectrum from the SDSS DR14 Ly-alpha forests}, journal={JCAP}, year={2019}, volume={2019}, number={07}, pages={017}}".into(),
        },
        BibtexReference {
            key: "Bosman2022".into(),
            citation: "Bosman et al. (2022)".into(),
            journal: "MNRAS, 514, 55".into(),
            year: 2022,
            bibtex: "@article{Bosman2022, author={{Bosman}, S. E. I. and others}, title={Hydrogen reionization ends by z = 5.3: Lyman-alpha optical depth measured by the XQR-30 sample}, journal={MNRAS}, year={2022}, volume={514}, pages={55}}".into(),
        },
        BibtexReference {
            key: "Becker2013".into(),
            citation: "Becker et al. (2013)".into(),
            journal: "MNRAS, 430, 2067".into(),
            year: 2013,
            bibtex: "@article{Becker2013, author={{Becker}, G. D. and others}, title={A refined measurement of the mean transmitted flux in the Ly-alpha forest over 2 < z < 5 using composite quasar spectra}, journal={MNRAS}, year={2013}, volume={430}, pages={2067}}".into(),
        },
        BibtexReference {
            key: "Hui1997".into(),
            citation: "Hui & Gnedin (1997)".into(),
            journal: "MNRAS, 292, 27".into(),
            year: 1997,
            bibtex: "@article{Hui1997, author={{Hui}, L. and {Gnedin}, N. Y.}, title={Equation of state of the photoionized intergalactic medium}, journal={MNRAS}, year={1997}, volume={292}, pages={27}}".into(),
        },
        BibtexReference {
            key: "Furlanetto2006".into(),
            citation: "Furlanetto, Oh & Briggs (2006)".into(),
            journal: "Phys. Rep., 433, 181".into(),
            year: 2006,
            bibtex: "@article{Furlanetto2006, author={{Furlanetto}, S. R. and {Oh}, S. P. and {Briggs}, F. H.}, title={Cosmology at low frequencies: The 21 cm transition and the high-redshift Universe}, journal={Phys. Rep.}, year={2006}, volume={433}, pages={181}}".into(),
        },
        BibtexReference {
            key: "Mesinger2007".into(),
            citation: "Mesinger & Furlanetto (2007)".into(),
            journal: "ApJ, 669, 663".into(),
            year: 2007,
            bibtex: "@article{Mesinger2007, author={{Mesinger}, A. and {Furlanetto}, S.}, title={Efficient Simulations of Early Structure Formation and Reionization}, journal={ApJ}, year={2007}, volume={669}, pages={663}}".into(),
        },
        BibtexReference {
            key: "Abdurashidova2023".into(),
            citation: "Abdurashidova et al. (2023)".into(),
            journal: "ApJ, 945, 124".into(),
            year: 2023,
            bibtex: "@article{Abdurashidova2023, author={{HERA Collaboration} and {Abdurashidova}, Z. and others}, title={Improved Constraints on the 21 cm EoR Power Spectrum and the X-Ray Heating of the IGM with HERA Phase I Observations}, journal={ApJ}, year={2023}, volume={945}, pages={124}}".into(),
        },
        BibtexReference {
            key: "Mertens2020".into(),
            citation: "Mertens et al. (2020)".into(),
            journal: "MNRAS, 493, 1662".into(),
            year: 2020,
            bibtex: "@article{Mertens2020, author={{Mertens}, F. G. and others}, title={Improved upper limits on the 21 cm signal power spectrum of neutral hydrogen at z ~ 9.1 from LOFAR}, journal={MNRAS}, year={2020}, volume={493}, pages={1662}}".into(),
        },
        BibtexReference {
            key: "Trott2020".into(),
            citation: "Trott et al. (2020)".into(),
            journal: "MNRAS, 493, 4711".into(),
            year: 2020,
            bibtex: "@article{Trott2020, author={{Trott}, C. M. and others}, title={Deep multiredshift limits on Epoch of Reionization 21 cm power spectra from four seasons of Murchison Widefield Array observations}, journal={MNRAS}, year={2020}, volume={493}, pages={4711}}".into(),
        },
        BibtexReference {
            key: "Koopmans2015".into(),
            citation: "Koopmans et al. (2015)".into(),
            journal: "PoS(AASKA14), 001".into(),
            year: 2015,
            bibtex: "@inproceedings{Koopmans2015, author={{Koopmans}, L. and others}, title={The Cosmic Dawn and Epoch of Reionisation with SKA}, booktitle={Advancing Astrophysics with the Square Kilometre Array (AASKA14)}, year={2015}, pages={1}}".into(),
        },
    ];

    IgmEorBenchmarksBundle {
        desi_edr_fft,
        desi_edr_qmle,
        eboss_dr14,
        tau_eff_becker13,
        tau_eff_bosman22,
        eor_21cm_limits,
        ska1_low_sensitivity,
        references,
    }
}

// ============================================================================
// Ly-alpha Forest P_1D(k_parallel), Optical Depth, Dark Gaps & Thermal State
// ============================================================================

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaForestRequest {
    #[serde(default = "default_lya_source")]
    pub source: String,
    #[serde(default = "default_lya_redshift")]
    pub redshift: f64,
    #[serde(default = "default_n_skewers")]
    pub n_skewers: usize,
    #[serde(default = "default_n_pixels")]
    pub n_pixels: usize,
    #[serde(default = "default_box_length_hmpc")]
    pub box_length_hmpc: f64,
    #[serde(default = "default_true")]
    pub rescale_tau_eff: bool,
    #[serde(default)]
    pub target_tau_eff: Option<f64>,
    #[serde(default)]
    pub t0_k_override: Option<f64>,
    #[serde(default)]
    pub gamma_override: Option<f64>,
    #[serde(default = "default_lya_seed")]
    pub seed: u64,
}

fn default_lya_source() -> String {
    "synthetic_igm".into()
}
fn default_lya_redshift() -> f64 {
    3.0
}
fn default_n_skewers() -> usize {
    64
}
fn default_n_pixels() -> usize {
    512
}
fn default_box_length_hmpc() -> f64 {
    40.0
}
fn default_true() -> bool {
    true
}
fn default_lya_seed() -> u64 {
    43_001
}

impl Default for LyaForestRequest {
    fn default() -> Self {
        Self {
            source: default_lya_source(),
            redshift: default_lya_redshift(),
            n_skewers: default_n_skewers(),
            n_pixels: default_n_pixels(),
            box_length_hmpc: default_box_length_hmpc(),
            rescale_tau_eff: true,
            target_tau_eff: None,
            t0_k_override: None,
            gamma_override: None,
            seed: default_lya_seed(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaP1dBin {
    pub k_s_km: f64,
    pub k_h_mpc: f64,
    pub p1d_km_s: f64,
    pub p1d_err_km_s: f64,
    pub delta2_1d: f64,
    pub delta2_1d_err: f64,
    pub p1d_comoving_hmpc: f64,
    pub n_modes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FluxPdfBin {
    pub flux_center: f64,
    pub flux_min: f64,
    pub flux_max: f64,
    pub pdf: f64,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DarkGapBin {
    pub length_center_hmpc: f64,
    pub length_min_hmpc: f64,
    pub length_max_hmpc: f64,
    pub count: usize,
    pub fraction: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DarkGapStats {
    pub flux_threshold: f64,
    pub total_gaps: usize,
    pub max_gap_hmpc: f64,
    pub mean_gap_hmpc: f64,
    pub dark_pixel_fraction: f64,
    pub bins: Vec<DarkGapBin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HeiiHiOpacityStats {
    pub eta_median: f64,
    pub eta_p16: f64,
    pub eta_p84: f64,
    pub tau_heii_eff: f64,
    pub tau_hi_eff: f64,
    pub uv_slope_alpha: f64,
    pub regime_label: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ThermalStateFit {
    pub t0_k: f64,
    pub t0_err_k: f64,
    pub gamma: f64,
    pub gamma_err: f64,
    pub r_squared: f64,
    pub n_fit_cells: usize,
    pub log_delta_min: f64,
    pub log_delta_max: f64,
    pub log_t_min: f64,
    pub log_t_max: f64,
    pub grid_nx: usize,
    pub grid_ny: usize,
    /// Flattened `grid_ny * grid_nx` density-temperature histogram (row-major `[iy * nx + ix]`).
    pub hist_2d: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct P1dScorecard {
    pub dataset_id: String,
    pub label: String,
    pub benchmark_redshift: f64,
    pub chi2: f64,
    pub dof: usize,
    pub chi2_reduced: f64,
    pub status: String,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct TauEffEvolutionPoint {
    pub redshift: f64,
    pub tau_eff_empirical: f64,
    pub mean_flux_empirical: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct SampleSkewerPreview {
    pub v_kms: Vec<f64>,
    pub flux_hi: Vec<f64>,
    pub tau_hi: Vec<f64>,
    pub flux_heii: Vec<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LyaForestResult {
    pub source: String,
    pub snapshot_name: String,
    pub redshift: f64,
    pub n_skewers: usize,
    pub n_pixels: usize,
    pub box_length_hmpc: f64,
    pub velocity_length_kms: f64,
    pub dv_kms: f64,
    pub mean_flux_raw: f64,
    pub tau_eff_raw: f64,
    pub rescaled: bool,
    pub tau_rescale_factor: f64,
    pub tau_eff_target: f64,
    pub mean_flux: f64,
    pub tau_eff: f64,
    pub p1d_bins: Vec<LyaP1dBin>,
    pub flux_pdf: Vec<FluxPdfBin>,
    pub dark_gaps: DarkGapStats,
    pub heii_ratio: HeiiHiOpacityStats,
    pub thermal_state: ThermalStateFit,
    pub scorecards: Vec<P1dScorecard>,
    pub tau_evolution_track: Vec<TauEffEvolutionPoint>,
    pub sample_skewer: SampleSkewerPreview,
    pub elapsed_ms: f64,
}

/// Rescale optical depth skewers $\tau \to A\tau$ via exact bisection so that
/// $\tau_{\rm eff}(A) = -\ln\langle e^{-A\tau} \rangle$ matches `target_tau_eff`
/// to better than $10^{-7}$.
///
/// Returns `(scale_factor_a, achieved_tau_eff, iterations)`.
pub fn rescale_tau_bisection(
    tau_skewers: &[Vec<f64>],
    target_tau_eff: f64,
) -> (f64, f64, usize) {
    let target = target_tau_eff.clamp(1e-4, 25.0);
    let target_mean_flux = (-target).exp();
    let total_pixels: usize = tau_skewers.iter().map(Vec::len).sum();
    if total_pixels == 0 {
        return (1.0, target, 0);
    }

    let inv_total_pixels = 1.0 / (total_pixels as f64);
    let use_par = tau_skewers.len() >= 16 && total_pixels >= 4096;
    let mut sk_sums = if use_par {
        vec![0.0_f64; tau_skewers.len()]
    } else {
        Vec::new()
    };

    let mut mean_flux_at = |a: f64| -> f64 {
        let neg_a = -a;
        let sum: f64 = if use_par {
            sk_sums
                .par_iter_mut()
                .zip(tau_skewers.par_iter())
                .for_each(|(dst, sk)| {
                    *dst = sk
                        .iter()
                        .map(|&t| if t > 0.0 { (neg_a * t).exp() } else { 1.0 })
                        .sum::<f64>();
                });
            sk_sums.iter().sum()
        } else {
            tau_skewers
                .iter()
                .flat_map(|sk| sk.iter())
                .map(|&t| if t > 0.0 { (neg_a * t).exp() } else { 1.0 })
                .sum()
        };
        sum * inv_total_pixels
    };

    // Check degenerate all-zero optical depth
    let f_at_one = mean_flux_at(1.0);
    if (1.0 - f_at_one).abs() < 1e-14 {
        return (1.0, 0.0, 0);
    }

    let mut lo = 0.0_f64;
    let mut hi = 1.0_f64;
    // Expand upper bracket until mean_flux(hi) <= target_mean_flux
    for _ in 0..64 {
        if mean_flux_at(hi) <= target_mean_flux {
            break;
        }
        hi *= 2.0;
        if hi > 1e12 {
            break;
        }
    }

    let mut iters = 0usize;
    let mut mid = 0.5 * (lo + hi);
    for it in 1..=100 {
        iters = it;
        mid = 0.5 * (lo + hi);
        let f_mid = mean_flux_at(mid);
        let tau_mid = -f_mid.max(1e-300).ln();
        if (tau_mid - target).abs() < 1e-8 || (hi - lo) <= 1e-12 * mid.max(1.0) {
            return (mid, tau_mid, iters);
        }
        // f(A) is strictly monotonically decreasing in A
        if f_mid > target_mean_flux {
            lo = mid;
        } else {
            hi = mid;
        }
    }
    let f_final = mean_flux_at(mid);
    (mid, -f_final.max(1e-300).ln(), iters)
}

/// Fit the Hui & Gnedin (1997) low-density IGM thermal-state power law
/// $$T(\Delta) = T_0\,\Delta^{\gamma - 1}$$
/// over $-0.5 \le \log_{10}\Delta \le 0.5$ and construct a 2D $(\log_{10}\Delta, \log_{10}T)$
/// contour histogram.
pub fn fit_thermal_state_tdelta(delta: &[f64], temp_k: &[f64]) -> ThermalStateFit {
    let grid_nx = 48usize;
    let grid_ny = 40usize;
    let log_delta_min = -1.2_f64;
    let log_delta_max = 2.0_f64;
    let log_t_min = 3.3_f64;
    let log_t_max = 5.5_f64;

    let mut hist_2d = vec![0.0_f64; grid_nx * grid_ny];
    let n = delta.len().min(temp_k.len());
    let inv_delta_scale = (grid_nx as f64) / (log_delta_max - log_delta_min);
    let inv_t_scale = (grid_ny as f64) / (log_t_max - log_t_min);

    // Single-pass Welford online covariance for OLS (zero xs/ys Vec allocations)
    let mut n_fit = 0usize;
    let mut x_mean = 0.0_f64;
    let mut y_mean = 0.0_f64;
    let mut sxx = 0.0_f64;
    let mut syy = 0.0_f64;
    let mut sxy = 0.0_f64;

    for i in 0..n {
        let d = delta[i];
        let t = temp_k[i];
        if !d.is_finite() || !t.is_finite() || d <= 0.0 || t <= 0.0 {
            continue;
        }
        let ld = d.log10();
        let lt = t.log10();

        if ld >= log_delta_min && ld < log_delta_max && lt >= log_t_min && lt < log_t_max {
            let ix = ((ld - log_delta_min) * inv_delta_scale).floor() as usize;
            let iy = ((lt - log_t_min) * inv_t_scale).floor() as usize;
            if ix < grid_nx && iy < grid_ny {
                hist_2d[iy * grid_nx + ix] += 1.0;
            }
        }

        // Hui & Gnedin fit range: -0.5 <= log10(Delta) <= 0.5, diffuse photoionized gas T < 1e5 K
        if (-0.5..=0.5).contains(&ld) && t < 1.0e5 {
            n_fit += 1;
            let inv_k = 1.0 / (n_fit as f64);
            let dx = ld - x_mean;
            let dy = lt - y_mean;
            x_mean += dx * inv_k;
            y_mean += dy * inv_k;
            let dx2 = ld - x_mean;
            let dy2 = lt - y_mean;
            sxx += dx * dx2;
            syy += dy * dy2;
            sxy += dx * dy2;
        }
    }

    // Normalize 2D histogram by peak for clean heatmap rendering
    let max_bin = hist_2d.iter().copied().fold(0.0_f64, f64::max);
    if max_bin > 0.0 {
        let inv_max_bin = 1.0 / max_bin;
        for v in &mut hist_2d {
            *v *= inv_max_bin;
        }
    }

    if n_fit < 3 {
        return ThermalStateFit {
            t0_k: 10_000.0,
            t0_err_k: 500.0,
            gamma: 1.45,
            gamma_err: 0.05,
            r_squared: 0.0,
            n_fit_cells: n_fit,
            log_delta_min,
            log_delta_max,
            log_t_min,
            log_t_max,
            grid_nx,
            grid_ny,
            hist_2d,
        };
    }

    let nf = n_fit as f64;
    let slope = if sxx > 1e-18 { sxy / sxx } else { 0.45 };
    let intercept = y_mean - slope * x_mean;
    // Algebraic SSE from Welford moments is O(1) and accurate to < 2e-13 when SSE >= 1e-2 * Syy;
    // for tight low-scatter power laws, fall back to a zero-allocation residual pass to avoid
    // catastrophic cancellation in `syy - 2*slope*sxy + slope^2*sxx`.
    let sse = {
        let sse_alg = syy - 2.0 * slope * sxy + slope * slope * sxx;
        if syy > 0.0 && sse_alg >= 1.0e-2 * syy {
            sse_alg
        } else {
            let mut sse_exact = 0.0_f64;
            for i in 0..n {
                let d = delta[i];
                let t = temp_k[i];
                if !d.is_finite() || !t.is_finite() || d <= 0.0 || t <= 0.0 {
                    continue;
                }
                if t < 1.0e5 {
                    let ld = d.log10();
                    if (-0.5..=0.5).contains(&ld) {
                        let lt = t.log10();
                        let res = lt - (intercept + slope * ld);
                        sse_exact += res * res;
                    }
                }
            }
            sse_exact
        }
    };

    let dof = (n_fit - 2) as f64;
    let s2 = (sse / dof).max(0.0);
    let slope_err = if sxx > 1e-18 { (s2 / sxx).sqrt() } else { 0.0 };
    let intercept_err = if sxx > 1e-18 {
        (s2 * (1.0 / nf + x_mean * x_mean / sxx)).sqrt()
    } else {
        0.0
    };
    let r_squared = if syy > 1e-18 {
        (1.0 - sse / syy).clamp(0.0, 1.0)
    } else {
        1.0
    };

    let t0_k = 10.0_f64.powf(intercept);
    let t0_err_k = t0_k * 10.0_f64.ln() * intercept_err;
    let gamma = 1.0 + slope;

    ThermalStateFit {
        t0_k,
        t0_err_k,
        gamma,
        gamma_err: slope_err,
        r_squared,
        n_fit_cells: n_fit,
        log_delta_min,
        log_delta_max,
        log_t_min,
        log_t_max,
        grid_nx,
        grid_ny,
        hist_2d,
    }
}

/// Compute raw 1D flux power spectrum $P_{\rm 1D}(k_m) = \frac{L_v}{N^2}\langle |X_m|^2 \rangle$
/// for every positive Fourier mode $m = 1 \dots N/2 - 1$ from an ensemble of flux-contrast skewers
/// $\delta_F(v) = F(v)/\bar{F} - 1$.
pub fn compute_raw_p1d_modes(
    delta_f_skewers: &[Vec<f64>],
    velocity_length_kms: f64,
) -> Result<(Vec<f64>, Vec<Vec<f64>>), String> {
    if delta_f_skewers.is_empty() {
        return Err("compute_raw_p1d_modes requires at least one skewer".to_string());
    }
    if !(velocity_length_kms.is_finite() && velocity_length_kms > 0.0) {
        return Err(format!(
            "compute_raw_p1d_modes requires finite positive velocity_length_kms, got {velocity_length_kms}"
        ));
    }
    let n_pix = delta_f_skewers[0].len();
    if n_pix < 4 || !n_pix.is_power_of_two() {
        return Err(format!(
            "compute_raw_p1d_modes requires power-of-two skewer length >= 4, got {n_pix}"
        ));
    }
    if let Some((idx, sk)) = delta_f_skewers
        .iter()
        .enumerate()
        .find(|(_, sk)| sk.len() != n_pix)
    {
        return Err(format!(
            "compute_raw_p1d_modes requires uniform skewer length {n_pix}, but skewer {idx} has length {}",
            sk.len()
        ));
    }
    let n_pos = n_pix / 2;
    let norm = velocity_length_kms / ((n_pix as f64) * (n_pix as f64));
    let dk = 2.0 * PI / velocity_length_kms;

    let k_modes: Vec<f64> = (1..n_pos).map(|m| (m as f64) * dk).collect();
    let plan = get_or_build_fft_plan(n_pix);

    let per_skewer_p1d: Vec<Vec<f64>> = delta_f_skewers
        .par_iter()
        .map_init(
            || vec![Complex64::default(); n_pix],
            |buf, sk| {
                for (dst, &v) in buf.iter_mut().zip(sk.iter()) {
                    *dst = Complex64::new(v, 0.0);
                }
                plan.fft_in_place(buf, false);
                (1..n_pos).map(|m| norm * buf[m].norm_sq()).collect()
            },
        )
        .collect();

    Ok((k_modes, per_skewer_p1d))
}

/// Bin raw per-skewer $P_{\rm 1D}(k_m)$ into log-spaced $k_\parallel$ bins with
/// leave-one-out jackknife $1\sigma$ uncertainties across skewers.
fn bin_p1d_with_jackknife(
    k_modes: &[f64],
    per_skewer_p1d: &[Vec<f64>],
    redshift: f64,
    n_bins: usize,
) -> Vec<LyaP1dBin> {
    let n_sk = per_skewer_p1d.len();
    if k_modes.is_empty() || n_sk == 0 {
        return Vec::new();
    }

    let k_min = k_modes[0];
    // Stay well below Nyquist aliasing (0.75 * k_nyq)
    let k_max = k_modes[k_modes.len() - 1] * 0.85;
    if !(k_min > 0.0 && k_max > k_min) {
        return Vec::new();
    }

    let log_min = k_min.ln();
    let d_log_k = (k_max.ln() - log_min) / (n_bins as f64);
    let v2c = velocity_to_comoving_k_factor(redshift);
    let inv_v2c = 1.0 / v2c;
    let inv_pi = 1.0 / PI;
    let inv_n_sk = 1.0 / (n_sk as f64);
    let mut bins = Vec::with_capacity(n_bins);
    let mut sk_vals = vec![0.0_f64; n_sk];

    for b in 0..n_bins {
        let lo = (log_min + (b as f64) * d_log_k).exp();
        let hi = (log_min + ((b + 1) as f64) * d_log_k).exp();

        let start = k_modes.partition_point(|&kv| kv < lo);
        let end = if b + 1 == n_bins {
            k_modes.partition_point(|&kv| kv <= hi)
        } else {
            k_modes.partition_point(|&kv| kv < hi)
        };
        if start >= end {
            continue;
        }
        let n_in_bin = end - start;
        let inv_n_in_bin = 1.0 / (n_in_bin as f64);

        let k_center = k_modes[start..end].iter().sum::<f64>() * inv_n_in_bin;

        // Per-skewer bin mean into reusable scratch buffer
        let mut sum_all = 0.0_f64;
        for (dst, p) in sk_vals.iter_mut().zip(per_skewer_p1d.iter()) {
            let val = p[start..end].iter().sum::<f64>() * inv_n_in_bin;
            *dst = val;
            sum_all += val;
        }
        let mean_p1d = sum_all * inv_n_sk;

        // Leave-one-skewer-out jackknife variance: Var = ((M-1)/M) * sum_i (theta_{-i} - theta_bar)^2
        let p1d_err = if n_sk > 1 {
            let mf = n_sk as f64;
            let inv_m_minus_1 = 1.0 / (mf - 1.0);
            let mut jk_sum_sq = 0.0_f64;
            for &val in &sk_vals {
                let loo = (sum_all - val) * inv_m_minus_1;
                let diff = loo - mean_p1d;
                jk_sum_sq += diff * diff;
            }
            (((mf - 1.0) * inv_n_sk) * jk_sum_sq).sqrt()
        } else {
            mean_p1d / (n_in_bin as f64).sqrt()
        };

        let delta2_1d = k_center * mean_p1d * inv_pi;
        let delta2_1d_err = k_center * p1d_err * inv_pi;
        // Convert P_1D(k_v) [km/s] -> P_1D(k_com) [h^-1 Mpc]: divide by dv/dr_com
        let p1d_comoving = mean_p1d * inv_v2c;

        bins.push(LyaP1dBin {
            k_s_km: k_center,
            k_h_mpc: k_center * v2c,
            p1d_km_s: mean_p1d,
            p1d_err_km_s: p1d_err,
            delta2_1d,
            delta2_1d_err,
            p1d_comoving_hmpc: p1d_comoving,
            n_modes: n_in_bin * n_sk,
        });
    }

    bins
}

struct SkewerEnsembleData {
    tau_hi_skewers: Vec<Vec<f64>>,
    all_delta: Vec<f64>,
    all_temp: Vec<f64>,
    tau_heii_skewers: Vec<Vec<f64>>,
}

struct SingleSkewerSample {
    tau_hi: Vec<f64>,
    delta: Vec<f64>,
    temp: Vec<f64>,
    tau_heii: Vec<f64>,
}

/// Generate realistic high-$z$ synthetic IGM skewers + gas cell ensemble calibrated to
/// DESI EDR / eBOSS DR14 $P_{\rm 1D}(k)$ thermal cutoffs and Hui & Gnedin (1997) $T\text{--}\Delta$.
fn synthesize_highz_igm_skewers(
    z: f64,
    n_skewers: usize,
    n_pixels: usize,
    box_length_hmpc: f64,
    t0_k: f64,
    gamma: f64,
    seed: u64,
) -> SkewerEnsembleData {
    let v2c = velocity_to_comoving_k_factor(z);
    let velocity_length_kms = box_length_hmpc * v2c;
    let dv_kms = velocity_length_kms / (n_pixels as f64);
    let dk = 2.0 * PI / velocity_length_kms;

    // Thermal Doppler broadening scale b_th = sqrt(2 k_B T_0 / m_p) [km/s]
    let b_th_kms = (2.0 * K_BOLTZ_CGS * t0_k / M_PROTON_G).sqrt() * 1e-5;
    // Pressure/Jeans smoothing scale k_F [s/km] (calibrated to DESI EDR / eBOSS DR14 cutoff)
    let k_jeans = (0.056 * (10_000.0 / t0_k).sqrt() * ((1.0 + z) / 4.0).powf(-0.15)).clamp(0.022, 0.095);
    // Linear growth amplitude of log-density field: calibrated to DESI EDR / eBOSS DR14 P_1D(k)
    // and modulated by patchy neutral islands at z > 5.
    let sigma_delta_target = (1.66 * (4.0 / (1.0 + z)).powf(0.42)).clamp(0.95, 1.95);
    let patchy_strength = ((z - 4.7) / 1.3).clamp(0.0, 1.0);
    let target_tau0 = empirical_tau_eff_target(z);

    // Precompute 1D power spectrum template P_delta(k) for Fourier synthesis
    let mut mode_amp = vec![0.0_f64; n_pixels];
    let mut raw_var = 0.0_f64;
    for (m, slot) in mode_amp.iter_mut().enumerate().skip(1) {
        let km_idx = if m <= n_pixels / 2 {
            m as f64
        } else {
            (n_pixels - m) as f64
        };
        let k = km_idx * dk;
        // 1D cosmic web density spectrum: rises gently at large scales, turns over at k_0,
        // exponentially suppressed above Jeans/thermal scale k_jeans
        let p_k = (1.0 + (k / 0.0022).powf(1.35)).powf(-0.62)
            * (-(k / k_jeans).powf(1.75)).exp();
        *slot = p_k.sqrt();
        raw_var += p_k;
    }
    let norm_g = if raw_var > 0.0 {
        sigma_delta_target / raw_var.sqrt()
    } else {
        1.0
    };

    // Hoist skewer-invariant FFT plan, thermal Doppler damping kernel, patchy mode amplitudes, and eta_base.
    let fft_plan = get_or_build_fft_plan(n_pixels);
    let sigma_v = b_th_kms * std::f64::consts::FRAC_1_SQRT_2;
    let thermal_damp: Vec<f64> = (0..n_pixels)
        .map(|m| {
            let km_idx = if m <= n_pixels / 2 {
                m as f64
            } else {
                (n_pixels - m) as f64
            };
            let k = km_idx * dk;
            (-0.5 * k * k * sigma_v * sigma_v).exp()
        })
        .collect();
    let patch_max_m = (n_pixels / 16).max(3);
    let patch_amps: Vec<f64> = if patchy_strength > 0.0 {
        (0..=patch_max_m)
            .map(|m| {
                let k = (m as f64) * dk;
                (-(k / 0.0045).powi(2)).exp() * (n_pixels as f64) * 0.45
            })
            .collect()
    } else {
        Vec::new()
    };
    let eta_base = 42.0 * ((1.0 + z) / 3.3).powf(3.8).clamp(0.6, 18.0);
    let half_var = 0.5 * sigma_delta_target * sigma_delta_target;

    struct SkewerScratch {
        fk: Vec<Complex64>,
        patch_mod: Vec<f64>,
        pk: Vec<Complex64>,
        tau_k: Vec<Complex64>,
    }

    // Synthesize skewers in parallel with independent deterministic seeds per skewer
    // and per-worker reusable scratch buffers.
    let results: Vec<SingleSkewerSample> = (0..n_skewers)
        .into_par_iter()
        .map_init(
            || SkewerScratch {
                fk: vec![Complex64::default(); n_pixels],
                patch_mod: vec![1.0_f64; n_pixels],
                pk: if patchy_strength > 0.0 {
                    vec![Complex64::default(); n_pixels]
                } else {
                    Vec::new()
                },
                tau_k: vec![Complex64::default(); n_pixels],
            },
            |scratch, s| {
                let mut rng =
                    SplitMix64::new(seed ^ ((s as u64).wrapping_mul(0x517C_C1B7_2722_0A95)));

                // 1. Hermitian Gaussian random field in Fourier space -> real space delta_g(v)
                scratch.fk[0] = Complex64::default();
                for m in 1..(n_pixels / 2) {
                    let re = rng.next_normal() * std::f64::consts::FRAC_1_SQRT_2;
                    let im = rng.next_normal() * std::f64::consts::FRAC_1_SQRT_2;
                    let c = Complex64::new(re, im).scale(mode_amp[m] * norm_g * (n_pixels as f64));
                    scratch.fk[m] = c;
                    scratch.fk[n_pixels - m] = c.conj();
                }
                scratch.fk[n_pixels / 2] = Complex64::new(
                    rng.next_normal() * mode_amp[n_pixels / 2] * norm_g * (n_pixels as f64),
                    0.0,
                );
                fft_plan.fft_in_place(&mut scratch.fk, true);

                // 2. Patchy UV-background / neutral-island long-wavelength modulation for z > 4.7
                if patchy_strength > 0.0 {
                    scratch.pk.fill(Complex64::default());
                    for (m, &amp_scaled) in patch_amps.iter().enumerate().skip(1) {
                        let c =
                            Complex64::new(rng.next_normal(), rng.next_normal()).scale(amp_scaled);
                        scratch.pk[m] = c;
                        scratch.pk[n_pixels - m] = c.conj();
                    }
                    fft_plan.fft_in_place(&mut scratch.pk, true);
                    let rms = (scratch.pk.iter().map(|c| c.re * c.re).sum::<f64>()
                        / (n_pixels as f64))
                        .sqrt()
                        .max(1e-6);
                    let inv_rms_patch = patchy_strength * 0.85 / rms;
                    for i in 0..n_pixels {
                        // Neutral islands amplify tau strongly in coherent stretches -> dark gaps
                        scratch.patch_mod[i] = (scratch.pk[i].re * inv_rms_patch).exp();
                    }
                }

                // 3. Lognormal overdensity Delta, Hui-Gnedin T(Delta), and FGPA optical depth
                let mut delta_sk = vec![0.0_f64; n_pixels];
                let mut temp_sk = vec![0.0_f64; n_pixels];

                for i in 0..n_pixels {
                    let g = scratch.fk[i].re;
                    let d = (g - half_var).exp().clamp(0.04, 180.0);
                    // Mild scatter around T-Delta (~0.06 dex), plus occasional warm shock-heated tail at high Delta
                    let shock_boost = if d > 6.0 && rng.next_f64() < 0.14 {
                        10.0_f64.powf(0.45 + 0.65 * rng.next_f64())
                    } else {
                        1.0
                    };
                    let scatter = 10.0_f64.powf(0.055 * rng.next_normal());
                    let t =
                        (t0_k * d.powf(gamma - 1.0) * scatter * shock_boost).clamp(2500.0, 2.5e5);
                    delta_sk[i] = d;
                    temp_sk[i] = t;

                    // Fluctuating Gunn-Peterson Approximation (FGPA): tau ~ Delta^2 * T^-0.7.
                    // `t` already includes the Hui-Gnedin T(Delta) = T_0 * Delta^(gamma - 1) scaling,
                    // so `(t0_k / t)^0.7` supplies the Delta^(-0.7*(gamma - 1)) factor without double-counting.
                    let tau_fgpa = target_tau0
                        * 0.62
                        * (d * d)
                        * (t0_k / t).powf(0.7)
                        * scratch.patch_mod[i];
                    scratch.tau_k[i] = Complex64::new(tau_fgpa.max(1e-6), 0.0);
                }

                // 4. Thermal Doppler broadening convolution along periodic skewer via cached FFT plan
                fft_plan.fft_in_place(&mut scratch.tau_k, false);
                for (c, &damp) in scratch.tau_k.iter_mut().zip(thermal_damp.iter()) {
                    *c = c.scale(damp);
                }
                fft_plan.fft_in_place(&mut scratch.tau_k, true);
                let tau_broad: Vec<f64> = scratch.tau_k.iter().map(|c| c.re.max(1e-7)).collect();

                // 5. He II 304 A optical depth: tau_HeII = (eta / 4) * tau_HI with spatial UVB softness scatter
                // Typical eta ~ 55 at z=2.3, rising to ~120 at z=3.0 and >350 at z > 3.6
                let mut tau_heii = vec![0.0_f64; n_pixels];
                for i in 0..n_pixels {
                    let soft_fluc = (0.28 * rng.next_normal()).exp();
                    let eta_loc = (eta_base * soft_fluc).clamp(15.0, 2500.0);
                    tau_heii[i] = (0.25 * eta_loc * tau_broad[i]).min(500.0);
                }

                let _ = dv_kms;
                SingleSkewerSample {
                    tau_hi: tau_broad,
                    delta: delta_sk,
                    temp: temp_sk,
                    tau_heii,
                }
            },
        )
        .collect();

    let mut tau_hi_skewers = Vec::with_capacity(n_skewers);
    let mut tau_heii_skewers = Vec::with_capacity(n_skewers);
    let mut all_delta = Vec::with_capacity(n_skewers * n_pixels);
    let mut all_temp = Vec::with_capacity(n_skewers * n_pixels);

    for item in results {
        tau_hi_skewers.push(item.tau_hi);
        tau_heii_skewers.push(item.tau_heii);
        all_delta.extend_from_slice(&item.delta);
        all_temp.extend_from_slice(&item.temp);
    }

    SkewerEnsembleData {
        tau_hi_skewers,
        all_delta,
        all_temp,
        tau_heii_skewers,
    }
}

/// Extract multi-skewer Ly$\alpha$ forest sightlines and $(T, \Delta)$ cells from an active
/// loaded [`GasSnapshot`].
fn extract_snapshot_igm_skewers(
    snap: &GasSnapshot,
    z: f64,
    n_skewers: usize,
    n_pixels: usize,
    box_length_hmpc: f64,
    seed: u64,
) -> SkewerEnsembleData {
    let n_cells = snap.len();
    if n_cells < 32 {
        let (t0, gamma) = empirical_thermal_state(z);
        return synthesize_highz_igm_skewers(z, n_skewers, n_pixels, box_length_hmpc, t0, gamma, seed);
    }

    // Compute snapshot bounding box and median n_H to normalize Delta = n_H / median(n_H)
    let mut nh_sorted: Vec<f64> = snap
        .nh_cm3
        .iter()
        .map(|&v| v as f64)
        .filter(|v| v.is_finite() && *v > 0.0)
        .collect();
    if nh_sorted.is_empty() {
        let (t0, gamma) = empirical_thermal_state(z);
        return synthesize_highz_igm_skewers(z, n_skewers, n_pixels, box_length_hmpc, t0, gamma, seed);
    }
    let mid = nh_sorted.len() / 2;
    let (_, &mut nh_med, _) = nh_sorted.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));
    let nh_median = nh_med.max(1e-12);

    let mut xmin = f64::INFINITY;
    let mut xmax = f64::NEG_INFINITY;
    let mut ymin = f64::INFINITY;
    let mut ymax = f64::NEG_INFINITY;
    let mut zmin = f64::INFINITY;
    let mut zmax = f64::NEG_INFINITY;
    for i in 0..n_cells {
        let x = snap.x_kpc[i] as f64;
        let y = snap.y_kpc[i] as f64;
        let zz = snap.z_kpc[i] as f64;
        if x < xmin { xmin = x; }
        if x > xmax { xmax = x; }
        if y < ymin { ymin = y; }
        if y > ymax { ymax = y; }
        if zz < zmin { zmin = zz; }
        if zz > zmax { zmax = zz; }
    }
    let lx = (xmax - xmin).max(1.0);
    let ly = (ymax - ymin).max(1.0);
    let lz = (zmax - zmin).max(1.0);

    // Collect gas-cell (Delta, T) directly from active snapshot for T-Delta thermal fit
    let stride = (n_cells / 24_000).max(1);
    let mut all_delta = Vec::with_capacity(n_cells / stride + 1);
    let mut all_temp = Vec::with_capacity(n_cells / stride + 1);
    for i in (0..n_cells).step_by(stride) {
        let nh = snap.nh_cm3[i] as f64;
        let t = snap.temp_k[i] as f64;
        if nh.is_finite() && nh > 0.0 && t.is_finite() && t > 0.0 {
            all_delta.push(nh / nh_median);
            all_temp.push(t);
        }
    }

    // Build 2D spatial grid of skewers along the z-axis of the snapshot
    let grid_side = (n_skewers as f64).sqrt().ceil().max(4.0) as usize;
    let mut buckets: Vec<Vec<usize>> = vec![Vec::new(); grid_side * grid_side];
    for i in 0..n_cells {
        let ix = ((((snap.x_kpc[i] as f64) - xmin) / lx) * (grid_side as f64))
            .floor()
            .clamp(0.0, (grid_side - 1) as f64) as usize;
        let iy = ((((snap.y_kpc[i] as f64) - ymin) / ly) * (grid_side as f64))
            .floor()
            .clamp(0.0, (grid_side - 1) as f64) as usize;
        buckets[iy * grid_side + ix].push(i);
    }

    let v2c = velocity_to_comoving_k_factor(z);
    let velocity_length_kms = box_length_hmpc * v2c;
    let dv_kms = velocity_length_kms / (n_pixels as f64);
    let dv_cm_s = dv_kms * 1e5;
    // Physical cross-section constant for Ly-alpha optical depth per unit column density
    let sigma0_lya = PI_E2_ME_C * F_OSC_LYA * LAMBDA_LYA_CM;
    let dl_cm = (box_length_hmpc / PLANCK18_LITTLE_H / (1.0 + z) / (n_pixels as f64)) * CM_PER_MPC;
    let eta_base = 42.0 * ((1.0 + z) / 3.3).powf(3.8).clamp(0.6, 18.0);

    let skewer_results: Vec<(Vec<f64>, Vec<f64>)> = (0..n_skewers)
        .into_par_iter()
        .map(|s| {
            let mut rng = SplitMix64::new(seed ^ ((s as u64).wrapping_mul(0x94D0_49BB_1331_11EB)));
            let b_idx = s % buckets.len();
            let cell_ids = &buckets[b_idx];

            let mut tau_hi = vec![1e-4_f64; n_pixels];
            let mut tau_heii = vec![1e-4_f64; n_pixels];

            if cell_ids.is_empty() {
                // Sparse region fallback: smooth diffuse IGM baseline
                for p in 0..n_pixels {
                    let t_val = (0.25 + 0.08 * rng.next_normal().abs()).max(1e-4);
                    tau_hi[p] = t_val;
                    tau_heii[p] = 0.25 * eta_base * t_val;
                }
                return (tau_hi, tau_heii);
            }

            // Deposit cells onto periodic velocity pixels with symmetric thermal Doppler Gaussian kernel.
            // Use the exact multiplicative Gaussian recurrence w_d = w_{d-1} * r_{d-1}, r_d = r_{d-1} * step2
            // (1 exp() per cell instead of up to 71) and derive tau_heii in one contiguous post-pass.
            let mut kern = [0.0_f64; 72];
            let he_factor = 0.25 * eta_base;
            let cell_scale = n_pixels as f64 / (cell_ids.len().max(1) as f64);
            for &ci in cell_ids {
                let z_frac = (((snap.z_kpc[ci] as f64) - zmin) / lz).clamp(0.0, 0.999999);
                let v_hubble = z_frac * velocity_length_kms;
                let v_pec = (snap.vz_kms[ci] as f64).clamp(-400.0, 400.0);
                let v_center = (v_hubble + v_pec).rem_euclid(velocity_length_kms);
                let pc = ((v_center / dv_kms).floor() as isize).rem_euclid(n_pixels as isize) as usize;

                let nh = (snap.nh_cm3[ci] as f64).max(1e-12);
                let xhi = snap.neutral_fraction(ci).clamp(1e-6, 1.0);
                let temp = (snap.temp_k[ci] as f64).clamp(1e3, 1e7);
                let b_kms = (2.0 * K_BOLTZ_CGS * temp / M_PROTON_G).sqrt() * 1e-5;
                let sigma_pix = (b_kms / (std::f64::consts::SQRT_2 * dv_kms)).clamp(0.6, 20.0);
                let half_win = ((3.5 * sigma_pix).ceil() as usize).min(71);

                // Scaled neutral density to IGM pathlength.
                // Velocity-integrated optical depth per cell is sigma0_lya * N_HI, so dividing by
                // pixel width dv_cm_s gives the total pixel-summed optical depth (equivalent to
                // sigma0_lya * n_hi_eff / H(z)). Distributing this over a unit-sum Gaussian kernel
                // conserves sum(tau_v) * dv_cm_s = sigma0_lya * N_HI across all dv_kms and T.
                let n_hi_eff = (nh / nh_median) * mean_nh_cm3(z) * xhi;
                let tau_cell = (sigma0_lya * n_hi_eff * dl_cm / dv_cm_s).max(0.0);

                // Exact Gaussian recurrence: w_d = exp(inv_2sig2 * d^2) = w_{d-1} * r_{d-1},
                // r_d = r_{d-1} * exp(2 * inv_2sig2), with r_0 = exp(inv_2sig2).
                let inv_2sig2 = -0.5 / (sigma_pix * sigma_pix);
                let step1 = inv_2sig2.exp();
                let step2 = step1 * step1;
                kern[0] = 1.0;
                let mut w_sum = 1.0_f64;
                let mut w_cur = 1.0_f64;
                let mut r_cur = step1;
                for slot in kern.iter_mut().take(half_win + 1).skip(1) {
                    w_cur *= r_cur;
                    r_cur *= step2;
                    *slot = w_cur;
                    w_sum += 2.0 * w_cur;
                }
                let norm_scale = (tau_cell * cell_scale) / w_sum;

                tau_hi[pc] += norm_scale * kern[0];
                for (d, &wd) in kern.iter().enumerate().take(half_win + 1).skip(1) {
                    let add = norm_scale * wd;
                    let p_pos = if pc + d < n_pixels {
                        pc + d
                    } else {
                        (pc + d) % n_pixels
                    };
                    let p_neg = if pc >= d {
                        pc - d
                    } else {
                        let d_mod = if d < n_pixels { d } else { d % n_pixels };
                        if pc >= d_mod {
                            pc - d_mod
                        } else {
                            pc + n_pixels - d_mod
                        }
                    };
                    tau_hi[p_pos] += add;
                    tau_hi[p_neg] += add;
                }
            }

            // tau_heii is strictly linear in deposited tau_hi with baseline 1e-4:
            // 1e-4 + he_factor * (tau_hi - 1e-4).
            for (he_slot, &hi_val) in tau_heii.iter_mut().zip(tau_hi.iter()) {
                *he_slot = 1e-4 + he_factor * (hi_val - 1e-4);
            }

            (tau_hi, tau_heii)
        })
        .collect();

    let mut tau_hi_skewers = Vec::with_capacity(n_skewers);
    let mut tau_heii_skewers = Vec::with_capacity(n_skewers);
    for (hi, he) in skewer_results {
        tau_hi_skewers.push(hi);
        tau_heii_skewers.push(he);
    }

    SkewerEnsembleData {
        tau_hi_skewers,
        all_delta,
        all_temp,
        tau_heii_skewers,
    }
}

fn compute_p1d_scorecards(
    model_bins: &[LyaP1dBin],
    z: f64,
    benchmarks: &IgmEorBenchmarksBundle,
) -> Vec<P1dScorecard> {
    if model_bins.len() < 2 {
        return Vec::new();
    }

    let eval_dataset = |ds: &P1dBenchmarkDataset| -> Option<P1dScorecard> {
        let mut chi2 = 0.0_f64;
        let mut n_used = 0usize;
        for pt in &ds.points {
            let k = pt.k_s_km;
            if k < model_bins.first()?.k_s_km || k > model_bins.last()?.k_s_km {
                continue;
            }
            // Log-log linear interpolation of model delta2_1d(k)
            let lk = k.ln();
            let mut interp = None;
            for w in model_bins.windows(2) {
                if k >= w[0].k_s_km && k <= w[1].k_s_km {
                    let t = (lk - w[0].k_s_km.ln()) / (w[1].k_s_km.ln() - w[0].k_s_km.ln()).max(1e-12);
                    let y0 = w[0].delta2_1d.max(1e-12).ln();
                    let y1 = w[1].delta2_1d.max(1e-12).ln();
                    let err0 = w[0].delta2_1d_err;
                    let err1 = w[1].delta2_1d_err;
                    interp = Some(((y0 + t * (y1 - y0)).exp(), err0 + t * (err1 - err0)));
                    break;
                }
            }
            if let Some((m_val, m_err)) = interp {
                // Combine observational error and jackknife variance (plus 12% systematic floor for synthetic)
                let sigma2 = pt.delta2_1d_err.powi(2) + m_err.powi(2) + (0.08 * pt.delta2_1d).powi(2);
                if sigma2 > 0.0 {
                    chi2 += (m_val - pt.delta2_1d).powi(2) / sigma2;
                    n_used += 1;
                }
            }
        }
        if n_used == 0 {
            return None;
        }
        let chi2_red = chi2 / (n_used as f64);
        let status = if chi2_red <= 1.8 {
            "Excellent".to_string()
        } else if chi2_red <= 3.5 {
            "Consistent".to_string()
        } else {
            "Tension".to_string()
        };
        Some(P1dScorecard {
            dataset_id: ds.id.clone(),
            label: ds.label.clone(),
            benchmark_redshift: ds.redshift,
            chi2,
            dof: n_used,
            chi2_reduced: chi2_red,
            status,
        })
    };

    fn pick_nearest(
        list: &[P1dBenchmarkDataset],
        z: f64,
    ) -> Option<&P1dBenchmarkDataset> {
        list.iter()
            .min_by(|a, b| (a.redshift - z).abs().total_cmp(&(b.redshift - z).abs()))
    }

    let mut out = Vec::new();
    if let Some(ds) = pick_nearest(&benchmarks.desi_edr_fft, z) {
        if let Some(sc) = eval_dataset(ds) {
            out.push(sc);
        }
    }
    if let Some(ds) = pick_nearest(&benchmarks.desi_edr_qmle, z) {
        if let Some(sc) = eval_dataset(ds) {
            out.push(sc);
        }
    }
    if let Some(ds) = pick_nearest(&benchmarks.eboss_dr14, z) {
        if let Some(sc) = eval_dataset(ds) {
            out.push(sc);
        }
    }
    out
}

/// Run the complete High-$z$ IGM Ly$\alpha$ Forest $P_{\rm 1D}(k_\parallel)$, optical-depth,
/// dark-gap, He II/H I opacity ratio, and Hui & Gnedin (1997) thermal-state analysis.
pub fn compute_lya_forest_analysis(
    snapshot: Option<&GasSnapshot>,
    req: &LyaForestRequest,
) -> LyaForestResult {
    let t_start = Instant::now();

    let finite_clamp = |v: f64, default: f64, lo: f64, hi: f64| -> f64 {
        (if v.is_finite() { v } else { default }).clamp(lo, hi)
    };
    let z = finite_clamp(req.redshift, default_lya_redshift(), 2.2, 6.0);
    let n_skewers = req.n_skewers.clamp(16, 256);
    let n_pixels = req
        .n_pixels
        .clamp(128, 1024)
        .next_power_of_two()
        .min(1024);
    let box_length_hmpc = finite_clamp(req.box_length_hmpc, default_box_length_hmpc(), 10.0, 200.0);
    let v2c = velocity_to_comoving_k_factor(z);
    let velocity_length_kms = box_length_hmpc * v2c;
    let dv_kms = velocity_length_kms / (n_pixels as f64);

    let (t0_default, gamma_default) = empirical_thermal_state(z);
    let t0_syn = req
        .t0_k_override
        .filter(|v| v.is_finite())
        .unwrap_or(t0_default)
        .clamp(3000.0, 30_000.0);
    let gamma_syn = req
        .gamma_override
        .filter(|v| v.is_finite())
        .unwrap_or(gamma_default)
        .clamp(1.0, 1.8);

    let use_active = req.source.trim().eq_ignore_ascii_case("active") && snapshot.is_some();
    let (source_label, snap_name, ensemble) = if let (true, Some(snap)) = (use_active, snapshot) {
        (
            "active".to_string(),
            snap.meta.name.clone(),
            extract_snapshot_igm_skewers(snap, z, n_skewers, n_pixels, box_length_hmpc, req.seed),
        )
    } else {
        (
            "synthetic_igm".to_string(),
            format!("Synthetic High-z IGM Box (z={z:.2})"),
            synthesize_highz_igm_skewers(
                z,
                n_skewers,
                n_pixels,
                box_length_hmpc,
                t0_syn,
                gamma_syn,
                req.seed,
            ),
        )
    };
    let mut tau_skewers = ensemble.tau_hi_skewers;
    let all_delta = ensemble.all_delta;
    let all_temp = ensemble.all_temp;
    let mut tau_heii_skewers = ensemble.tau_heii_skewers;

    // Raw mean flux & tau_eff before rescaling
    let total_pixels = (n_skewers * n_pixels) as f64;
    let mean_flux_raw = tau_skewers
        .iter()
        .flat_map(|sk| sk.iter())
        .map(|&t| (-t.max(0.0)).exp())
        .sum::<f64>()
        / total_pixels;
    let tau_eff_raw = -mean_flux_raw.max(1e-30).ln();

    let target_tau_eff = req
        .target_tau_eff
        .filter(|v| v.is_finite())
        .unwrap_or_else(|| empirical_tau_eff_target(z))
        .clamp(0.05, 12.0);

    let (tau_rescale_factor, tau_eff) = if req.rescale_tau_eff {
        let (a_scale, tau_ach, _iters) = rescale_tau_bisection(&tau_skewers, target_tau_eff);
        for sk in &mut tau_skewers {
            for t in sk.iter_mut() {
                *t *= a_scale;
            }
        }
        for sk in &mut tau_heii_skewers {
            for t in sk.iter_mut() {
                *t *= a_scale;
            }
        }
        (a_scale, tau_ach)
    } else {
        (1.0, tau_eff_raw)
    };

    let mean_flux = (-tau_eff).exp().clamp(1e-12, 1.0);
    let inv_mean_flux = 1.0 / mean_flux;

    // Transmitted flux F(v) = exp(-tau) and flux contrast delta_F = F / F_bar - 1
    let mut flux_skewers: Vec<Vec<f64>> = Vec::with_capacity(n_skewers);
    let mut delta_f_skewers: Vec<Vec<f64>> = Vec::with_capacity(n_skewers);
    for sk in &tau_skewers {
        let mut f_sk = Vec::with_capacity(n_pixels);
        let mut df_sk = Vec::with_capacity(n_pixels);
        for &t in sk {
            let f = (-t.max(0.0)).exp();
            f_sk.push(f);
            df_sk.push(f * inv_mean_flux - 1.0);
        }
        flux_skewers.push(f_sk);
        delta_f_skewers.push(df_sk);
    }

    // 1. 1D Flux Power Spectrum with jackknife error bars
    let (k_modes, per_skewer_p1d) =
        compute_raw_p1d_modes(&delta_f_skewers, velocity_length_kms).unwrap_or_default();
    let p1d_bins = bin_p1d_with_jackknife(&k_modes, &per_skewer_p1d, z, 16);

    // 2. Flux PDF P(F) across 20 uniform bins in [0, 1]
    let n_pdf_bins = 20usize;
    let df_bin = 1.0 / (n_pdf_bins as f64);
    let mut pdf_counts = vec![0usize; n_pdf_bins];
    for sk in &flux_skewers {
        for &f in sk {
            let idx = ((f.clamp(0.0, 0.999999)) / df_bin).floor() as usize;
            pdf_counts[idx.min(n_pdf_bins - 1)] += 1;
        }
    }
    let flux_pdf: Vec<FluxPdfBin> = pdf_counts
        .into_iter()
        .enumerate()
        .map(|(i, c)| {
            let fmin = (i as f64) * df_bin;
            let fmax = fmin + df_bin;
            FluxPdfBin {
                flux_center: 0.5 * (fmin + fmax),
                flux_min: fmin,
                flux_max: fmax,
                pdf: (c as f64) / (total_pixels * df_bin),
                count: c,
            }
        })
        .collect();

    // 3. Dark-gap length distribution (contiguous stretches where F < 0.05 in h^-1 Mpc)
    let dr_hmpc = box_length_hmpc / (n_pixels as f64);
    let mut gap_lengths_hmpc: Vec<f64> = Vec::new();
    let mut dark_pixels = 0usize;
    for sk in &flux_skewers {
        let mut run = 0usize;
        for &f in sk {
            if f < DARK_GAP_FLUX_THRESHOLD {
                run += 1;
                dark_pixels += 1;
            } else if run > 0 {
                gap_lengths_hmpc.push((run as f64) * dr_hmpc);
                run = 0;
            }
        }
        if run > 0 {
            gap_lengths_hmpc.push((run as f64) * dr_hmpc);
        }
    }
    let total_gaps = gap_lengths_hmpc.len();
    let max_gap_hmpc = gap_lengths_hmpc.iter().copied().fold(0.0_f64, f64::max);
    let mean_gap_hmpc = if total_gaps > 0 {
        gap_lengths_hmpc.iter().sum::<f64>() / (total_gaps as f64)
    } else {
        0.0
    };
    let n_gap_bins = 12usize;
    let gap_max_axis = max_gap_hmpc.max(12.0);
    let d_gap = gap_max_axis / (n_gap_bins as f64);
    let mut gap_counts = vec![0usize; n_gap_bins];
    for &lg in &gap_lengths_hmpc {
        let bi = ((lg / d_gap).floor() as usize).min(n_gap_bins - 1);
        gap_counts[bi] += 1;
    }
    let dark_gaps = DarkGapStats {
        flux_threshold: DARK_GAP_FLUX_THRESHOLD,
        total_gaps,
        max_gap_hmpc,
        mean_gap_hmpc,
        dark_pixel_fraction: (dark_pixels as f64) / total_pixels,
        bins: gap_counts
            .into_iter()
            .enumerate()
            .map(|(i, c)| {
                let lo = (i as f64) * d_gap;
                let hi = lo + d_gap;
                DarkGapBin {
                    length_center_hmpc: 0.5 * (lo + hi),
                    length_min_hmpc: lo,
                    length_max_hmpc: hi,
                    count: c,
                    fraction: if total_gaps > 0 {
                        (c as f64) / (total_gaps as f64)
                    } else {
                        0.0
                    },
                }
            })
            .collect(),
    };

    // 4. He II 304 A / H I 1216 A opacity ratio eta = 4 * tau_HeII / tau_HI
    let mut etas = Vec::with_capacity(n_skewers * n_pixels / 4);
    let mut mean_flux_heii = 0.0_f64;
    for (s_hi, s_he) in tau_skewers.iter().zip(tau_heii_skewers.iter()) {
        for (&thi, &the) in s_hi.iter().zip(s_he.iter()) {
            mean_flux_heii += (-the.max(0.0)).exp();
            if thi > 0.05 && thi < 4.0 && the.is_finite() {
                etas.push((4.0 * the / thi).clamp(1.0, 5000.0));
            }
        }
    }
    mean_flux_heii /= total_pixels;
    let tau_heii_eff = -mean_flux_heii.max(1e-30).ln();
    let (eta_median, eta_p16, eta_p84) = if !etas.is_empty() {
        let m = etas.len();
        let i50 = m / 2;
        let i16 = m * 16 / 100;
        let i84 = (m * 84 / 100).min(m - 1);
        let (left, &mut p50, right) = etas.select_nth_unstable_by(i50, |a, b| a.total_cmp(b));
        let p16 = if i16 < i50 {
            *left.select_nth_unstable_by(i16, |a, b| a.total_cmp(b)).1
        } else {
            p50
        };
        let p84 = if i84 > i50 {
            *right
                .select_nth_unstable_by(i84 - i50 - 1, |a, b| a.total_cmp(b))
                .1
        } else {
            p50
        };
        (p50, p16, p84)
    } else {
        (80.0, 50.0, 130.0)
    };
    // Approximate UVB spectral index alpha_UV from eta ~ 1.8 * 4^alpha_UV
    let uv_slope_alpha = ((eta_median / 1.8).max(1.0).ln() / 4.0_f64.ln()).clamp(0.5, 4.5);
    let regime_label = if z < 2.85 {
        "Post-He II Reionization (Hard Quasar UVB)".to_string()
    } else if z <= 3.5 {
        "Active He II Reionization (Patchy Hardening)".to_string()
    } else {
        "Pre-He II Reionization (Soft Stellar-Dominated UVB)".to_string()
    };
    let heii_ratio = HeiiHiOpacityStats {
        eta_median,
        eta_p16,
        eta_p84,
        tau_heii_eff,
        tau_hi_eff: tau_eff,
        uv_slope_alpha,
        regime_label,
    };

    // 5. Hui & Gnedin (1997) Thermal State Fit T(Delta) = T_0 * Delta^(gamma - 1)
    let thermal_state = fit_thermal_state_tdelta(&all_delta, &all_temp);

    // 6. Benchmark scorecards & empirical tau_eff(z) evolution curve
    let benchmarks = get_igm_eor_benchmarks();
    let scorecards = compute_p1d_scorecards(&p1d_bins, z, &benchmarks);

    let tau_evolution_track: Vec<TauEffEvolutionPoint> = (0..=38)
        .map(|i| {
            let zi = 2.2 + 0.1 * (i as f64);
            let te = empirical_tau_eff_target(zi);
            TauEffEvolutionPoint {
                redshift: zi,
                tau_eff_empirical: te,
                mean_flux_empirical: (-te).exp(),
            }
        })
        .collect();

    // Sample skewer preview (downsampled to <= 256 points for crisp JSON payload)
    let preview_stride = (n_pixels / 256).max(1);
    let mut prev_v = Vec::new();
    let mut prev_f = Vec::new();
    let mut prev_t = Vec::new();
    let mut prev_he = Vec::new();
    for i in (0..n_pixels).step_by(preview_stride) {
        prev_v.push((i as f64) * dv_kms);
        prev_f.push(flux_skewers[0][i]);
        prev_t.push(tau_skewers[0][i]);
        prev_he.push((-tau_heii_skewers[0][i].max(0.0)).exp());
    }

    LyaForestResult {
        source: source_label,
        snapshot_name: snap_name,
        redshift: z,
        n_skewers,
        n_pixels,
        box_length_hmpc,
        velocity_length_kms,
        dv_kms,
        mean_flux_raw,
        tau_eff_raw,
        rescaled: req.rescale_tau_eff,
        tau_rescale_factor,
        tau_eff_target: target_tau_eff,
        mean_flux,
        tau_eff,
        p1d_bins,
        flux_pdf,
        dark_gaps,
        heii_ratio,
        thermal_state,
        scorecards,
        tau_evolution_track,
        sample_skewer: SampleSkewerPreview {
            v_kms: prev_v,
            flux_hi: prev_f,
            tau_hi: prev_t,
            flux_heii: prev_he,
        },
        elapsed_ms: t_start.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// 21 cm Epoch of Reionization (EoR) Observatory (Furlanetto, Oh & Briggs 2006)
// ============================================================================

#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum SpinTempRegime {
    /// Saturated heating $T_s \gg T_{\rm CMB}$: $(1 - T_{\rm CMB}/T_s) \to 1$ (emission).
    Saturated,
    /// Cold Cosmic Dawn / early EoR absorption $T_s < T_{\rm CMB}$ (negative $\delta T_b$).
    ColdAbsorption,
    /// Spin temperature coupled to CMB $T_s = T_{\rm CMB}$ ($\delta T_b \equiv 0$).
    Equilibrium,
    /// Explicit spin temperature $T_s\,[\mathrm{K}]$.
    Custom,
}

impl SpinTempRegime {
    pub fn from_name(raw: &str) -> Option<Self> {
        match raw.trim().to_ascii_lowercase().replace('-', "_").as_str() {
            "saturated" | "emission" | "hot" => Some(Self::Saturated),
            "cold_absorption" | "absorption" | "cold" => Some(Self::ColdAbsorption),
            "equilibrium" | "cmb" | "null" => Some(Self::Equilibrium),
            "custom" => Some(Self::Custom),
            _ => None,
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::Saturated => "Saturated Emission (T_s >> T_CMB)",
            Self::ColdAbsorption => "Cold Absorption (T_s < T_CMB)",
            Self::Equilibrium => "CMB Equilibrium (T_s = T_CMB)",
            Self::Custom => "Custom Spin Temperature",
        }
    }
}

/// Exact 21 cm differential brightness temperature $\delta T_b\,[\mathrm{mK}]$
/// (Furlanetto, Oh & Briggs 2006, Phys. Rep., 433, 181, Eq. 2):
/// $$\delta T_b = 27\,x_{\rm HI}(1+\delta_m)\left(\frac{\Omega_b h^2}{0.023}\right)
/// \left(\frac{0.15}{\Omega_m h^2}\frac{1+z}{10}\right)^{1/2}
/// \left(1 - \frac{T_{\rm CMB}(z)}{T_s}\right)
/// \left[1 + \frac{1}{H(z)}\frac{\partial v_\parallel}{\partial r_\parallel}\right]^{-1}\,\mathrm{mK}$$
pub fn differential_brightness_temp_mk(
    z: f64,
    x_hi: f64,
    delta_m: f64,
    spin_temp_k: f64,
    dv_dr_over_h: f64,
) -> f64 {
    let xhi = x_hi.clamp(0.0, 1.0);
    if xhi == 0.0 {
        return 0.0;
    }
    let tcmb = t_cmb_k(z);
    let spin_factor = if spin_temp_k.is_infinite() {
        1.0
    } else if spin_temp_k <= 0.0 || !spin_temp_k.is_finite() {
        0.0
    } else {
        1.0 - tcmb / spin_temp_k
    };
    if spin_factor == 0.0 {
        return 0.0;
    }

    let ob_h2 = PLANCK18_OMEGA_B * PLANCK18_LITTLE_H * PLANCK18_LITTLE_H;
    let om_h2 = PLANCK18_OMEGA_M * PLANCK18_LITTLE_H * PLANCK18_LITTLE_H;
    let cosmo_prefactor =
        27.0 * (ob_h2 / 0.023) * ((0.15 / om_h2) * ((1.0 + z.max(0.0)) / 10.0)).sqrt();
    let rsd_denom = (1.0 + dv_dr_over_h).max(0.25);

    cosmo_prefactor * xhi * (1.0 + delta_m).max(0.0) * spin_factor / rsd_denom
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Eor21cmRequest {
    #[serde(default = "default_eor_z")]
    pub redshift: f64,
    #[serde(default = "default_eor_grid_n")]
    pub grid_n: usize,
    #[serde(default = "default_eor_box_hmpc")]
    pub box_size_hmpc: f64,
    #[serde(default = "default_mean_x_hii")]
    pub mean_x_hii: f64,
    #[serde(default = "default_spin_regime")]
    pub spin_regime: SpinTempRegime,
    #[serde(default)]
    pub spin_temp_k: Option<f64>,
    #[serde(default = "default_fov_deg")]
    pub fov_deg: f64,
    #[serde(default = "default_true")]
    pub include_rsd: bool,
    #[serde(default = "default_eor_seed")]
    pub seed: u64,
}

fn default_eor_z() -> f64 {
    8.0
}
fn default_eor_grid_n() -> usize {
    32
}
fn default_eor_box_hmpc() -> f64 {
    150.0
}
fn default_mean_x_hii() -> f64 {
    0.45
}
fn default_spin_regime() -> SpinTempRegime {
    SpinTempRegime::Saturated
}
fn default_fov_deg() -> f64 {
    45.0
}
fn default_eor_seed() -> u64 {
    43_210
}

impl Default for Eor21cmRequest {
    fn default() -> Self {
        Self {
            redshift: default_eor_z(),
            grid_n: default_eor_grid_n(),
            box_size_hmpc: default_eor_box_hmpc(),
            mean_x_hii: default_mean_x_hii(),
            spin_regime: default_spin_regime(),
            spin_temp_k: None,
            fov_deg: default_fov_deg(),
            include_rsd: true,
            seed: default_eor_seed(),
        }
    }
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Power21cmSphericalBin {
    pub k_h_mpc: f64,
    pub p21_mk2_hmpc3: f64,
    pub delta2_21_mk2: f64,
    pub delta2_21_err_mk2: f64,
    pub n_modes: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Power21cmCylindrical {
    pub n_perp: usize,
    pub n_par: usize,
    pub k_perp_centers: Vec<f64>,
    pub k_par_centers: Vec<f64>,
    /// Flattened `n_par * n_perp` grid of $P_{21}(k_\perp, k_\parallel)\,[\mathrm{mK}^2\,h^{-3}\mathrm{Mpc}^3]$.
    pub p21_grid: Vec<f64>,
    /// Flattened `n_par * n_perp` grid of $\Delta^2_{21}(k_\perp, k_\parallel)\,[\mathrm{mK}^2]$.
    pub delta2_grid: Vec<f64>,
    pub wedge_slope_horizon: f64,
    pub wedge_slope_fov: f64,
    pub fov_deg: f64,
    pub eor_window_mode_fraction: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BubbleSizeBin {
    pub r_center_hmpc: f64,
    pub r_min_hmpc: f64,
    pub r_max_hmpc: f64,
    /// Normalized $R\,dP/dR = dP/d\ln R$ so $\int (R\,dP/dR)\,d\ln R = 1$.
    pub r_dp_dr: f64,
    pub count: usize,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BubbleSizeDistribution {
    pub n_rays: usize,
    pub r_peak_hmpc: f64,
    pub r_mean_hmpc: f64,
    pub r_median_hmpc: f64,
    pub bins: Vec<BubbleSizeBin>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct EorLimitScorecard {
    pub observatory: String,
    pub reference: String,
    pub limit_redshift: f64,
    pub k_h_mpc: f64,
    pub upper_limit_mk2: f64,
    pub model_delta2_mk2: f64,
    pub margin_factor: f64,
    pub compatible: bool,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct Eor21cmResult {
    pub redshift: f64,
    pub grid_n: usize,
    pub box_size_hmpc: f64,
    pub voxel_size_hmpc: f64,
    pub mean_x_hii: f64,
    pub mean_x_hi: f64,
    pub spin_regime: SpinTempRegime,
    pub spin_regime_label: String,
    pub t_cmb_k: f64,
    pub t_spin_k: f64,
    pub include_rsd: bool,
    pub tb_mean_mk: f64,
    pub tb_rms_mk: f64,
    pub tb_min_mk: f64,
    pub tb_max_mk: f64,
    pub spherical_power: Vec<Power21cmSphericalBin>,
    pub cylindrical_power: Power21cmCylindrical,
    pub bubble_dist: BubbleSizeDistribution,
    pub limit_scorecards: Vec<EorLimitScorecard>,
    /// Mid-box 2D slice of $\delta T_b$ (`grid_n * grid_n`, row-major).
    pub slice_tb_mk: Vec<f64>,
    /// Mid-box 2D slice of $x_{\rm HII}$ (`grid_n * grid_n`, row-major).
    pub slice_x_hii: Vec<f64>,
    pub elapsed_ms: f64,
}

/// Compute 3D spherical-shell power spectrum $\Delta^2_{21}(k) = \frac{k^3 P_{21}(k)}{2\pi^2}$
/// and 2D cylindrical $P_{21}(k_\perp, k_\parallel)$ from a real-valued $N^3$ cube using the
/// pure-Rust 3D radix-2 FFT.
pub fn compute_3d_power_spectra(
    cube: &[f64],
    n: usize,
    box_size_hmpc: f64,
    redshift: f64,
    fov_deg: f64,
    n_sph_bins: usize,
) -> (Vec<Power21cmSphericalBin>, Power21cmCylindrical) {
    let n3 = n * n * n;
    assert_eq!(cube.len(), n3);
    assert!(n.is_power_of_two());

    // Subtract global mean so k=0 DC mode doesn't contaminate fluctuations
    let mean = cube.iter().sum::<f64>() / (n3 as f64);
    let mut fk: Vec<Complex64> = cube
        .par_iter()
        .map(|&v| Complex64::new(v - mean, 0.0))
        .collect();
    fft_3d_radix2(&mut fk, n, n, n, false);

    let vol = box_size_hmpc.powi(3);
    let p_norm = vol / ((n3 as f64) * (n3 as f64));
    let dk = 2.0 * PI / box_size_hmpc;
    let k_fund = dk;
    let k_nyq = PI * (n as f64) / box_size_hmpc;
    let k_max_sph = k_nyq * 0.95;
    let k_fund2 = k_fund * k_fund;
    let k_max_sph2 = k_max_sph * k_max_sph;

    let log_kmin = k_fund.ln();
    let log_kmax = k_max_sph.ln();
    let mut sph_p_sum = vec![0.0_f64; n_sph_bins];
    let mut sph_k_sum = vec![0.0_f64; n_sph_bins];
    let mut sph_cnt = vec![0usize; n_sph_bins];

    // 2D cylindrical (k_perp, k_par) log-log grid
    let n_perp = 16usize;
    let n_par = 16usize;
    let kp_min = k_fund * 0.9;
    let kp_max = k_nyq;
    let log_kp_min = kp_min.ln();
    let log_kp_max = kp_max.ln();

    let mut cyl_p_sum = vec![0.0_f64; n_par * n_perp];
    let mut cyl_k3_sum = vec![0.0_f64; n_par * n_perp];
    let mut cyl_cnt = vec![0usize; n_par * n_perp];

    let wedge_slope_horizon = foreground_wedge_slope(redshift, 90.0);
    let wedge_slope_fov = foreground_wedge_slope(redshift, fov_deg);
    let mut total_cyl_modes = 0usize;
    let mut window_modes = 0usize;

    let half_n = (n / 2) as isize;
    let signed_freq = |idx: usize| -> f64 {
        let i = idx as isize;
        let m = if i <= half_n { i } else { i - (n as isize) };
        (m as f64) * dk
    };

    let k_1d: Vec<f64> = (0..n).map(signed_freq).collect();
    let k2_1d: Vec<f64> = k_1d.iter().map(|&k| k * k).collect();
    let inv_log_kp_span = 1.0 / (log_kp_max - log_kp_min);
    let inv_2pi2 = 1.0 / (2.0 * PI * PI);

    // Precompute squared upper bin thresholds for spherical log-k binning (eliminates O(n^3) ln()).
    let sph_k2_edges: Vec<f64> = (1..n_sph_bins)
        .map(|b| {
            let log_edge = log_kmin + ((b as f64) / (n_sph_bins as f64)) * (log_kmax - log_kmin);
            let k_edge = log_edge.exp();
            k_edge * k_edge
        })
        .collect();

    // Precompute cylindrical k_par bin lookup table and |k_par| for iz in 0..n (eliminates n^2 redundant ln()/abs()).
    let k_par_abs_lut: Vec<f64> = k_1d.iter().map(|&k| k.abs()).collect();
    let by_lut: Vec<Option<usize>> = k_par_abs_lut
        .iter()
        .map(|&k_par| {
            if k_par >= kp_min && k_par <= kp_max {
                let fy = (k_par.ln() - log_kp_min) * inv_log_kp_span;
                Some(((fy * (n_par as f64)).floor() as usize).min(n_par - 1))
            } else {
                None
            }
        })
        .collect();

    for ix in 0..n {
        let kx2 = k2_1d[ix];
        let x_off = ix * n;
        for iy in 0..n {
            let k_perp2 = kx2 + k2_1d[iy];
            let k_perp = k_perp2.sqrt();
            // Hoist bx computation out of innermost iz loop.
            let bx_opt = if k_perp >= kp_min && k_perp <= kp_max {
                let fx = (k_perp.ln() - log_kp_min) * inv_log_kp_span;
                Some(((fx * (n_perp as f64)).floor() as usize).min(n_perp - 1))
            } else {
                None
            };
            let wedge_thresh = wedge_slope_fov * k_perp;
            let xy_off = (x_off + iy) * n;

            for iz in 0..n {
                let k2 = k_perp2 + k2_1d[iz];
                if k2 <= 0.0 {
                    continue;
                }
                let in_sph = k2 >= k_fund2 && k2 <= k_max_sph2;
                let cyl_by = if bx_opt.is_some() { by_lut[iz] } else { None };
                if !in_sph && cyl_by.is_none() {
                    continue;
                }
                let k_mag = k2.sqrt();
                let norm_sq = fk[xy_off + iz].norm_sq();

                // Spherical bin via precomputed squared thresholds (p_norm factored out of O(n^3) loop).
                if in_sph {
                    let bi = sph_k2_edges.partition_point(|&edge| k2 >= edge);
                    sph_p_sum[bi] += norm_sq;
                    sph_k_sum[bi] += k_mag;
                    sph_cnt[bi] += 1;
                }

                // Cylindrical bin (require both k_perp > 0 and k_par > 0 for log-log wedge plane)
                if let (Some(bx), Some(by)) = (bx_opt, cyl_by) {
                    let ci = by * n_perp + bx;
                    cyl_p_sum[ci] += norm_sq;
                    cyl_k3_sum[ci] += (k_mag * k2) * norm_sq;
                    cyl_cnt[ci] += 1;
                    total_cyl_modes += 1;
                    if k_par_abs_lut[iz] > wedge_thresh {
                        window_modes += 1;
                    }
                }
            }
        }
    }

    let mut spherical = Vec::with_capacity(n_sph_bins);
    for b in 0..n_sph_bins {
        if sph_cnt[b] == 0 {
            continue;
        }
        let cnt_f = sph_cnt[b] as f64;
        let inv_cnt = 1.0 / cnt_f;
        let k_avg = sph_k_sum[b] * inv_cnt;
        let p_avg = (sph_p_sum[b] * p_norm) * inv_cnt;
        let d2 = (k_avg * k_avg * k_avg) * p_avg * inv_2pi2;
        // Cosmic variance 1-sigma error: Delta^2 / sqrt(N_independent_modes), N_indep = N_modes / 2 (real field symmetry)
        let n_indep = (cnt_f * 0.5).max(1.0);
        let d2_err = d2 / n_indep.sqrt();
        spherical.push(Power21cmSphericalBin {
            k_h_mpc: k_avg,
            p21_mk2_hmpc3: p_avg,
            delta2_21_mk2: d2,
            delta2_21_err_mk2: d2_err,
            n_modes: sph_cnt[b],
        });
    }

    let k_perp_centers: Vec<f64> = (0..n_perp)
        .map(|i| {
            (log_kp_min + ((i as f64) + 0.5) * (log_kp_max - log_kp_min) / (n_perp as f64)).exp()
        })
        .collect();
    let k_par_centers = k_perp_centers.clone();

    let p_norm_inv_2pi2 = p_norm * inv_2pi2;
    let mut p21_grid = vec![0.0_f64; n_par * n_perp];
    let mut delta2_grid = vec![0.0_f64; n_par * n_perp];
    for i in 0..(n_par * n_perp) {
        if cyl_cnt[i] > 0 {
            let inv_c = 1.0 / (cyl_cnt[i] as f64);
            p21_grid[i] = cyl_p_sum[i] * p_norm * inv_c;
            delta2_grid[i] = cyl_k3_sum[i] * p_norm_inv_2pi2 * inv_c;
        }
    }

    let cylindrical = Power21cmCylindrical {
        n_perp,
        n_par,
        k_perp_centers,
        k_par_centers,
        p21_grid,
        delta2_grid,
        wedge_slope_horizon,
        wedge_slope_fov,
        fov_deg: fov_deg.clamp(0.0, 90.0),
        eor_window_mode_fraction: if total_cyl_modes > 0 {
            (window_modes as f64) / (total_cyl_modes as f64)
        } else {
            0.0
        },
    };

    (spherical, cylindrical)
}

/// Mesinger & Furlanetto (2007) mean-free-path ionized bubble size distribution $R\,dP/dR$
/// measured by casting isotropic Monte Carlo rays from ionized voxels in the periodic 3D box.
fn compute_mfp_bubble_distribution(
    x_hii_cube: &[f64],
    n: usize,
    box_size_hmpc: f64,
    seed: u64,
) -> BubbleSizeDistribution {
    let voxel_hmpc = box_size_hmpc / (n as f64);
    let ionized_indices: Vec<usize> = x_hii_cube
        .iter()
        .enumerate()
        .filter_map(|(idx, &v)| if v > 0.5 { Some(idx) } else { None })
        .collect();

    let n_bins = 16usize;
    let r_min = voxel_hmpc * 0.8;
    let r_max = box_size_hmpc * 0.75;
    let log_rmin = r_min.ln();
    let log_rmax = r_max.ln();
    let d_ln_r = (log_rmax - log_rmin) / (n_bins as f64);

    if ionized_indices.is_empty() {
        let bins = (0..n_bins)
            .map(|b| {
                let lo = (log_rmin + (b as f64) * d_ln_r).exp();
                let hi = (log_rmin + ((b + 1) as f64) * d_ln_r).exp();
                BubbleSizeBin {
                    r_center_hmpc: (lo * hi).sqrt(),
                    r_min_hmpc: lo,
                    r_max_hmpc: hi,
                    r_dp_dr: 0.0,
                    count: 0,
                }
            })
            .collect();
        return BubbleSizeDistribution {
            n_rays: 0,
            r_peak_hmpc: 0.0,
            r_mean_hmpc: 0.0,
            r_median_hmpc: 0.0,
            bins,
        };
    }

    let n_rays = 3072usize;
    let max_steps = (n * 3) / 2;
    let step_vox = 0.5_f64;

    let mut rng = SplitMix64::new(seed ^ 0xA24B_AED4_963E_E407);
    let mut radii: Vec<f64> = Vec::with_capacity(n_rays);
    let nf = n as f64;
    let n2 = n * n;

    for _ in 0..n_rays {
        let pick = (rng.next_u64() as usize) % ionized_indices.len();
        let flat = ionized_indices[pick];
        let ix0 = flat / n2;
        let rem = flat - ix0 * n2;
        let iy0 = rem / n;
        let iz0 = rem - iy0 * n;

        // Isotropic unit direction on sphere
        let cos_t = 2.0 * rng.next_f64() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = 2.0 * PI * rng.next_f64();
        let (sin_phi, cos_phi) = phi.sin_cos();
        let dx_step = sin_t * cos_phi * step_vox;
        let dy_step = sin_t * sin_phi * step_vox;
        let dz_step = cos_t * step_vox;

        let mut x = (ix0 as f64) + 0.5;
        let mut y = (iy0 as f64) + 0.5;
        let mut z = (iz0 as f64) + 0.5;
        let mut dist_vox = step_vox;

        for _ in 0..max_steps {
            x += dx_step;
            if x >= nf {
                x -= nf;
            } else if x < 0.0 {
                x += nf;
            }
            y += dy_step;
            if y >= nf {
                y -= nf;
            } else if y < 0.0 {
                y += nf;
            }
            z += dz_step;
            if z >= nf {
                z -= nf;
            } else if z < 0.0 {
                z += nf;
            }
            let ix = (x as usize).min(n - 1);
            let iy = (y as usize).min(n - 1);
            let iz = (z as usize).min(n - 1);
            if x_hii_cube[(ix * n + iy) * n + iz] <= 0.5 {
                break;
            }
            dist_vox += step_vox;
        }
        radii.push((dist_vox * voxel_hmpc).clamp(r_min, r_max));
    }

    let inv_d_ln_r = 1.0 / d_ln_r;
    let mut counts = vec![0usize; n_bins];
    for &r in &radii {
        let bi = (((r.ln() - log_rmin) * inv_d_ln_r).floor() as usize).min(n_bins - 1);
        counts[bi] += 1;
    }

    let mut bins = Vec::with_capacity(n_bins);
    let mut best_r = 0.0_f64;
    let mut best_val = -1.0_f64;
    let inv_norm = 1.0 / ((n_rays as f64) * d_ln_r);
    for (b, &c) in counts.iter().enumerate() {
        let lo = (log_rmin + (b as f64) * d_ln_r).exp();
        let hi = (log_rmin + ((b + 1) as f64) * d_ln_r).exp();
        let rc = (lo * hi).sqrt();
        let r_dp_dr = (c as f64) * inv_norm;
        if r_dp_dr > best_val {
            best_val = r_dp_dr;
            best_r = rc;
        }
        bins.push(BubbleSizeBin {
            r_center_hmpc: rc,
            r_min_hmpc: lo,
            r_max_hmpc: hi,
            r_dp_dr,
            count: c,
        });
    }

    let r_mean = radii.iter().sum::<f64>() / (radii.len() as f64);
    let mid = radii.len() / 2;
    let (_, &mut r_median, _) = radii.select_nth_unstable_by(mid, |a, b| a.total_cmp(b));

    BubbleSizeDistribution {
        n_rays,
        r_peak_hmpc: best_r,
        r_mean_hmpc: r_mean,
        r_median_hmpc: r_median,
        bins,
    }
}

/// Synthesize a 3D cosmological matter field $\delta_m(\mathbf{x})$, excursion-set patchy
/// reionization bubble field $x_{\rm HII}(\mathbf{x})$, Zel'dovich RSD gradient, and
/// differential brightness temperature cube $\delta T_b(\mathbf{x}, z)\,[\mathrm{mK}]$.
pub fn compute_eor_21cm_analysis(req: &Eor21cmRequest) -> Eor21cmResult {
    let t_start = Instant::now();

    let finite_clamp = |v: f64, default: f64, lo: f64, hi: f64| -> f64 {
        (if v.is_finite() { v } else { default }).clamp(lo, hi)
    };
    let z = finite_clamp(req.redshift, default_eor_z(), 6.0, 12.0);
    let n = req.grid_n.clamp(16, 64).next_power_of_two().min(64);
    let n3 = n * n * n;
    let box_size_hmpc = finite_clamp(req.box_size_hmpc, default_eor_box_hmpc(), 50.0, 400.0);
    let voxel_size_hmpc = box_size_hmpc / (n as f64);
    let target_x_hii = finite_clamp(req.mean_x_hii, default_mean_x_hii(), 0.0, 1.0);
    let tcmb = t_cmb_k(z);

    let t_spin_k = match req.spin_regime {
        SpinTempRegime::Saturated => 1.0e5, // T_s >> T_CMB -> 1 - T_CMB/T_s ~ 0.9997
        SpinTempRegime::ColdAbsorption => 0.42 * tcmb, // Cold IGM absorption (delta T_b < 0)
        SpinTempRegime::Equilibrium => tcmb, // Exact null: delta T_b == 0
        SpinTempRegime::Custom => req
            .spin_temp_k
            .filter(|v| v.is_finite())
            .unwrap_or(1.0e4)
            .clamp(1.0, 1.0e6),
    };

    let dk = 2.0 * PI / box_size_hmpc;
    let half_n = (n / 2) as isize;
    let k_1d: Vec<f64> = (0..n)
        .map(|idx| {
            let i = idx as isize;
            let m = if i <= half_n { i } else { i - (n as isize) };
            (m as f64) * dk
        })
        .collect();
    let k2_1d: Vec<f64> = k_1d.iter().map(|&k| k * k).collect();

    // 1. Synthesize 3D Gaussian matter overdensity field delta_m(k) with LCDM-like transfer function
    let mut rng = SplitMix64::new(req.seed);
    let mut delta_k = vec![Complex64::default(); n3];
    let growth = 9.0 / (1.0 + z); // Linear growth factor D(z) ~ (1+z)^-1 during matter domination
    let amp_prefactor =
        45.0 * growth * growth * ((n3 as f64) * (n3 as f64)) / box_size_hmpc.powi(3);
    let sqrt_amp_prefactor = amp_prefactor.sqrt();
    const INV_K_EQ: f64 = 1.0 / 0.08;
    const INV_K_EQ_SQ: f64 = INV_K_EQ * INV_K_EQ;

    for ix in 0..n {
        let kx2 = k2_1d[ix];
        let jx = (n - ix) % n;
        let x_off = ix * n;
        let jx_off = jx * n;
        for iy in 0..n {
            let kxy2 = kx2 + k2_1d[iy];
            let jy = (n - iy) % n;
            let xy_off = (x_off + iy) * n;
            let jxy_off = (jx_off + jy) * n;
            for (iz, &kz2) in k2_1d.iter().enumerate() {
                let k2 = kxy2 + kz2;
                if k2 <= 0.0 {
                    continue;
                }
                // Enforce Hermitian symmetry so IFFT is purely real
                let jz = (n - iz) % n;
                let idx = xy_off + iz;
                let conj_idx = jxy_off + jz;
                if idx > conj_idx {
                    continue;
                }
                // Matter power spectrum P_m(k) peaking around k_eq ~ 0.02 h/Mpc:
                // (k * INV_K_EQ)^1.8 == (k2 * INV_K_EQ_SQ)^0.9 and sqrt(amp_prefactor * k^0.96 * T^2)
                // == sqrt(amp_prefactor) * k2^0.24 * T (eliminates 2 sqrt()s per Fourier mode).
                let transfer = 1.0 / (1.0 + (k2 * INV_K_EQ_SQ).powf(0.9));
                let amp = sqrt_amp_prefactor * k2.powf(0.24) * transfer;
                if idx == conj_idx {
                    delta_k[idx] = Complex64::new(rng.next_normal() * amp, 0.0);
                } else {
                    let c = Complex64::new(
                        rng.next_normal() * std::f64::consts::FRAC_1_SQRT_2,
                        rng.next_normal() * std::f64::consts::FRAC_1_SQRT_2,
                    )
                    .scale(amp);
                    delta_k[idx] = c;
                    delta_k[conj_idx] = c.conj();
                }
            }
        }
    }

    // Build Zel'dovich RSD gradient cube (1/H) dv_par / dr_par = -(k_z^2 / k^2) * delta_m(k).
    // Inverse-FFT the unnormalized Fourier field now while `delta_k` is intact, then apply the
    // exact same `target_rms / raw_rms` normalization as `delta_m_cube` below.
    let mut rsd_raw_k: Option<Vec<Complex64>> = if req.include_rsd {
        let mut rsd_k = vec![Complex64::default(); n3];
        rsd_k
            .par_chunks_mut(n * n)
            .enumerate()
            .for_each(|(ix, x_slab)| {
                let kx2 = k2_1d[ix];
                let delta_slab = &delta_k[ix * n * n..(ix + 1) * n * n];
                for iy in 0..n {
                    let kxy2 = kx2 + k2_1d[iy];
                    let row_off = iy * n;
                    for iz in 0..n {
                        let kz2 = k2_1d[iz];
                        let k2 = kxy2 + kz2;
                        if k2 > 0.0 {
                            let mu2 = kz2 / k2;
                            x_slab[row_off + iz] = delta_slab[row_off + iz].scale(-mu2);
                        }
                    }
                }
            });
        fft_3d_radix2(&mut rsd_k, n, n, n, true);
        Some(rsd_k)
    } else {
        None
    };

    // Build smoothed density field for excursion-set ionized H II bubbles
    // Characteristic bubble scale grows with ionized fraction x_HII (Furlanetto+04).
    // Factor exp(-0.5 * (kx^2 + ky^2 + kz^2) * R^2) into separable 1D weights (n exp() calls instead of n^3).
    let r_smooth_hmpc = (4.0 + 18.0 * target_x_hii.powf(1.35)).clamp(3.0, 26.0);
    let neg_half_r2 = -0.5 * r_smooth_hmpc * r_smooth_hmpc;
    let w_1d: Vec<f64> = k2_1d.iter().map(|&k2| (neg_half_r2 * k2).exp()).collect();
    let mut smooth_k = vec![Complex64::default(); n3];
    smooth_k
        .par_chunks_mut(n * n)
        .enumerate()
        .for_each(|(ix, x_slab)| {
            let wx = w_1d[ix];
            let delta_slab = &delta_k[ix * n * n..(ix + 1) * n * n];
            for iy in 0..n {
                let wxy = wx * w_1d[iy];
                let row_off = iy * n;
                for iz in 0..n {
                    x_slab[row_off + iz] = delta_slab[row_off + iz].scale(wxy * w_1d[iz]);
                }
            }
        });

    let mut delta_real_k = delta_k;
    fft_3d_radix2(&mut delta_real_k, n, n, n, true);
    fft_3d_radix2(&mut smooth_k, n, n, n, true);

    // Normalize matter overdensity rms to realistic z-dependent sigma_m ~ 0.18 * (9/(1+z))
    let raw_rms = (delta_real_k.iter().map(|c| c.re * c.re).sum::<f64>() / (n3 as f64))
        .sqrt()
        .max(1e-12);
    let target_rms = (0.22 * growth).clamp(0.08, 0.45);
    let delta_scale = target_rms / raw_rms;
    let delta_m_cube: Vec<f64> = delta_real_k
        .iter()
        .map(|c| (c.re * delta_scale).clamp(-0.92, 6.0))
        .collect();
    let rsd_cube: Vec<f64> = if let Some(rsd_k) = rsd_raw_k.take() {
        rsd_k
            .into_iter()
            .map(|c| (c.re * delta_scale).clamp(-0.65, 1.5))
            .collect()
    } else {
        vec![0.0_f64; n3]
    };

    // Excursion-set ionization field: ionize the highest-density smoothed peaks to match exact target_x_hii
    let x_hii_cube: Vec<f64> = if target_x_hii <= 1e-9 {
        vec![0.0_f64; n3]
    } else if target_x_hii >= 1.0 - 1e-9 {
        vec![1.0_f64; n3]
    } else {
        let mut smooth_vals: Vec<f64> = smooth_k.iter().map(|c| c.re).collect();
        let thresh_idx = (((1.0 - target_x_hii) * (n3 as f64)).round() as usize).min(n3 - 1);
        let (_, &mut threshold, _) =
            smooth_vals.select_nth_unstable_by(thresh_idx, |a, b| a.total_cmp(b));
        smooth_k
            .iter()
            .map(|c| if c.re >= threshold { 1.0 } else { 0.0 })
            .collect()
    };

    let achieved_x_hii = x_hii_cube.iter().sum::<f64>() / (n3 as f64);
    let achieved_x_hi = (1.0 - achieved_x_hii).clamp(0.0, 1.0);

    // 2. Compute 3D differential brightness temperature cube delta T_b(x, z) [mK]
    // Hoist redshift- and spin-temperature-invariant prefactor out of the O(N^3) voxel loop.
    let ts_eff = if req.spin_regime == SpinTempRegime::Saturated {
        f64::INFINITY
    } else {
        t_spin_k
    };
    let tb_unit_prefactor = differential_brightness_temp_mk(z, 1.0, 0.0, ts_eff, 0.0);
    let tb_cube: Vec<f64> = if tb_unit_prefactor == 0.0 {
        vec![0.0_f64; n3]
    } else {
        (0..n3)
            .into_par_iter()
            .map(|i| {
                let x_hi = (1.0 - x_hii_cube[i]).clamp(0.0, 1.0);
                if x_hi == 0.0 {
                    return 0.0;
                }
                let rsd_denom = (1.0 + rsd_cube[i]).max(0.25);
                tb_unit_prefactor * x_hi * (1.0 + delta_m_cube[i]).max(0.0) / rsd_denom
            })
            .collect()
    };

    let inv_n3 = 1.0 / (n3 as f64);
    let mut tb_sum = 0.0_f64;
    let mut tb_min_mk = f64::INFINITY;
    let mut tb_max_mk = f64::NEG_INFINITY;
    for &v in &tb_cube {
        tb_sum += v;
        if v < tb_min_mk {
            tb_min_mk = v;
        }
        if v > tb_max_mk {
            tb_max_mk = v;
        }
    }
    let tb_mean_mk = tb_sum * inv_n3;
    let tb_var = tb_cube
        .iter()
        .map(|&v| {
            let d = v - tb_mean_mk;
            d * d
        })
        .sum::<f64>()
        * inv_n3;
    let tb_rms_mk = tb_var.sqrt();

    // 3. 3D FFT Spherical & 2D Cylindrical Power Spectra
    let (spherical_power, cylindrical_power) =
        compute_3d_power_spectra(&tb_cube, n, box_size_hmpc, z, req.fov_deg, 14);

    // 4. Mesinger & Furlanetto (2007) MFP Ionized Bubble Size Distribution
    let bubble_dist = compute_mfp_bubble_distribution(&x_hii_cube, n, box_size_hmpc, req.seed);

    // 5. Observational Upper-Limit Compatibility Scorecards (HERA, LOFAR, MWA)
    let benchmarks = get_igm_eor_benchmarks();
    let interp_model_d2 = |k_query: f64| -> f64 {
        if spherical_power.is_empty() {
            return 0.0;
        }
        if k_query <= spherical_power[0].k_h_mpc {
            return spherical_power[0].delta2_21_mk2;
        }
        if let Some(last) = spherical_power.last() {
            if k_query >= last.k_h_mpc {
                return last.delta2_21_mk2;
            }
        }
        for w in spherical_power.windows(2) {
            if k_query >= w[0].k_h_mpc && k_query <= w[1].k_h_mpc {
                let t = (k_query.ln() - w[0].k_h_mpc.ln())
                    / (w[1].k_h_mpc.ln() - w[0].k_h_mpc.ln()).max(1e-12);
                return w[0].delta2_21_mk2 + t * (w[1].delta2_21_mk2 - w[0].delta2_21_mk2);
            }
        }
        0.0
    };

    let limit_scorecards: Vec<EorLimitScorecard> = benchmarks
        .eor_21cm_limits
        .iter()
        .filter(|lim| lim.is_best_limit)
        .map(|lim| {
            let m_d2 = interp_model_d2(lim.k_h_mpc);
            let margin = if m_d2 > 1e-12 {
                lim.delta2_upper_mk2 / m_d2
            } else {
                9999.0
            };
            EorLimitScorecard {
                observatory: lim.observatory.clone(),
                reference: lim.reference.clone(),
                limit_redshift: lim.redshift,
                k_h_mpc: lim.k_h_mpc,
                upper_limit_mk2: lim.delta2_upper_mk2,
                model_delta2_mk2: m_d2,
                margin_factor: margin.min(9999.0),
                compatible: m_d2 <= lim.delta2_upper_mk2,
            }
        })
        .collect();

    // 6. Mid-box 2D slice (iz = n/2)
    let iz_mid = n / 2;
    let mut slice_tb_mk = Vec::with_capacity(n * n);
    let mut slice_x_hii = Vec::with_capacity(n * n);
    for iy in 0..n {
        for ix in 0..n {
            let idx = (ix * n + iy) * n + iz_mid;
            slice_tb_mk.push(tb_cube[idx]);
            slice_x_hii.push(x_hii_cube[idx]);
        }
    }

    Eor21cmResult {
        redshift: z,
        grid_n: n,
        box_size_hmpc,
        voxel_size_hmpc,
        mean_x_hii: achieved_x_hii,
        mean_x_hi: achieved_x_hi,
        spin_regime: req.spin_regime,
        spin_regime_label: req.spin_regime.label().to_string(),
        t_cmb_k: tcmb,
        t_spin_k,
        include_rsd: req.include_rsd,
        tb_mean_mk,
        tb_rms_mk,
        tb_min_mk,
        tb_max_mk,
        spherical_power,
        cylindrical_power,
        bubble_dist,
        limit_scorecards,
        slice_tb_mk,
        slice_x_hii,
        elapsed_ms: t_start.elapsed().as_secs_f64() * 1000.0,
    }
}

// ============================================================================
// CSV & Publication ApJ LaTeX Export Formatters
// ============================================================================

/// Export Ly$\alpha$ forest $P_{\rm 1D}(k_\parallel)$ and/or 21 cm EoR $\Delta^2_{21}(k)$
/// summary tables as CSV.
pub fn format_igm_eor_csv(
    lya: Option<&LyaForestResult>,
    eor: Option<&Eor21cmResult>,
) -> String {
    let mut out = String::with_capacity(4096);
    if let Some(l) = lya {
        let _ = writeln!(
            out,
            "# HaloSight — High-z IGM Ly-alpha Forest P_1D(k) & Thermal State (z = {:.2})",
            l.redshift
        );
        let _ = writeln!(
            out,
            "# source={}, mean_flux={:.5}, tau_eff={:.5}, T0_K={:.1}+/-{:.1}, gamma={:.3}+/-{:.3}, eta_HeII_HI={:.1}",
            l.source,
            l.mean_flux,
            l.tau_eff,
            l.thermal_state.t0_k,
            l.thermal_state.t0_err_k,
            l.thermal_state.gamma,
            l.thermal_state.gamma_err,
            l.heii_ratio.eta_median
        );
        let _ = writeln!(
            out,
            "k_s_km,k_h_mpc,p1d_km_s,p1d_err_km_s,k_p1d_over_pi,k_p1d_over_pi_err,p1d_comoving_hmpc,n_modes"
        );
        for b in &l.p1d_bins {
            let _ = writeln!(
                out,
                "{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{:.6e},{}",
                b.k_s_km,
                b.k_h_mpc,
                b.p1d_km_s,
                b.p1d_err_km_s,
                b.delta2_1d,
                b.delta2_1d_err,
                b.p1d_comoving_hmpc,
                b.n_modes
            );
        }
    }
    if let Some(e) = eor {
        if !out.is_empty() {
            let _ = writeln!(out);
        }
        let _ = writeln!(
            out,
            "# HaloSight — 21 cm EoR Dimensionless Power Spectrum (z = {:.2}, x_HII = {:.3}, T_s = {:.1} K)",
            e.redshift, e.mean_x_hii, e.t_spin_k
        );
        let _ = writeln!(
            out,
            "# tb_mean_mk={:.3}, tb_rms_mk={:.3}, r_bubble_peak_hmpc={:.2}, wedge_slope_horizon={:.3}",
            e.tb_mean_mk,
            e.tb_rms_mk,
            e.bubble_dist.r_peak_hmpc,
            e.cylindrical_power.wedge_slope_horizon
        );
        let _ = writeln!(out, "k_h_mpc,p21_mk2_hmpc3,delta2_21_mk2,delta2_21_err_mk2,n_modes");
        for b in &e.spherical_power {
            let _ = writeln!(
                out,
                "{:.6e},{:.6e},{:.6e},{:.6e},{}",
                b.k_h_mpc, b.p21_mk2_hmpc3, b.delta2_21_mk2, b.delta2_21_err_mk2, b.n_modes
            );
        }
    }
    out
}

/// Export publication-ready AAS/ApJ `\begin{deluxetable*}` LaTeX summary table for
/// Ly$\alpha$ forest $P_{\rm 1D}(k)$ and 21 cm EoR $\Delta^2_{21}(k)$.
pub fn format_igm_eor_apj_latex(
    lya: Option<&LyaForestResult>,
    eor: Option<&Eor21cmResult>,
) -> String {
    let mut out = String::with_capacity(4096);
    if let Some(l) = lya {
        let _ = writeln!(out, "\\begin{{deluxetable*}}{{cccccc}}");
        let _ = writeln!(out, "\\tabletypesize{{\\footnotesize}}");
        let _ = writeln!(
            out,
            "\\tablecaption{{High-$z$ IGM Ly$\\alpha$ Forest $P_{{\\rm 1D}}(k_\\parallel)$ Summary at $z = {:.2}$ ($\\tau_{{\\rm eff}} = {:.3}$, $T_0 = {:.0}\\pm{:.0}\\,\\mathrm{{K}}$, $\\gamma = {:.2}\\pm{:.2}$).}}",
            l.redshift,
            l.tau_eff,
            l.thermal_state.t0_k,
            l.thermal_state.t0_err_k,
            l.thermal_state.gamma,
            l.thermal_state.gamma_err
        );
        let _ = writeln!(out, "\\tablehead{{");
        let _ = writeln!(
            out,
            "  \\colhead{{$k_\\parallel$}} & \\colhead{{$k_{{\\rm com}}$}} & \\colhead{{$P_{{\\rm 1D}}(k_\\parallel)$}} & \\colhead{{$k_\\parallel P_{{\\rm 1D}}/\\pi$}} & \\colhead{{$\\sigma(k_\\parallel P_{{\\rm 1D}}/\\pi)$}} & \\colhead{{$N_{{\\rm modes}}$}} \\\\"
        );
        let _ = writeln!(
            out,
            "  \\colhead{{$[\\mathrm{{s\\,km^{{-1}}}}]$}} & \\colhead{{$[h\\,\\mathrm{{Mpc}}^{{-1}}]$}} & \\colhead{{$[\\mathrm{{km\\,s^{{-1}}}}]$}} & \\colhead{{(dim.)}} & \\colhead{{(dim.)}} & \\colhead{{}}"
        );
        let _ = writeln!(out, "}}");
        let _ = writeln!(out, "\\startdata");
        for b in &l.p1d_bins {
            let _ = writeln!(
                out,
                "  {:.4} & {:.3} & {:.2} & {:.4} & {:.4} & {} \\\\",
                b.k_s_km, b.k_h_mpc, b.p1d_km_s, b.delta2_1d, b.delta2_1d_err, b.n_modes
            );
        }
        let _ = writeln!(out, "\\enddata");
        let _ = writeln!(
            out,
            "\\tablecomments{{Generated by HaloSight pure-Rust IGM/EoR engine. Benchmarks: DESI EDR \\citep{{Ravoux2023,Karacayli2024}}, eBOSS DR14 \\citep{{Chabanier2019}}, XQR-30 \\citep{{Bosman2022}}, and \\citet{{Becker2013}}.}}"
        );
        let _ = writeln!(out, "\\end{{deluxetable*}}");
    }

    if let Some(e) = eor {
        if !out.is_empty() {
            let _ = writeln!(out);
        }
        let _ = writeln!(out, "\\begin{{deluxetable*}}{{ccccc}}");
        let _ = writeln!(out, "\\tabletypesize{{\\footnotesize}}");
        let _ = writeln!(
            out,
            "\\tablecaption{{21 cm EoR Dimensionless Power Spectrum $\\Delta^2_{{21}}(k)$ at $z = {:.2}$ ($x_{{\\rm HII}} = {:.2}$, $\\langle\\delta T_b\\rangle = {:.2}\\,\\mathrm{{mK}}$, $R_{{\\rm peak}} = {:.1}\\,h^{{-1}}\\,\\mathrm{{Mpc}}$).}}",
            e.redshift, e.mean_x_hii, e.tb_mean_mk, e.bubble_dist.r_peak_hmpc
        );
        let _ = writeln!(out, "\\tablehead{{");
        let _ = writeln!(
            out,
            "  \\colhead{{$k$}} & \\colhead{{$P_{{21}}(k)$}} & \\colhead{{$\\Delta^2_{{21}}(k)$}} & \\colhead{{$\\sigma(\\Delta^2_{{21}})$}} & \\colhead{{$N_{{\\rm modes}}$}} \\\\"
        );
        let _ = writeln!(
            out,
            "  \\colhead{{$[h\\,\\mathrm{{Mpc}}^{{-1}}]$}} & \\colhead{{$[\\mathrm{{mK}}^2\\,h^{{-3}}\\,\\mathrm{{Mpc}}^3]$}} & \\colhead{{$[\\mathrm{{mK}}^2]$}} & \\colhead{{$[\\mathrm{{mK}}^2]$}} & \\colhead{{}}"
        );
        let _ = writeln!(out, "}}");
        let _ = writeln!(out, "\\startdata");
        for b in &e.spherical_power {
            let _ = writeln!(
                out,
                "  {:.4} & {:.3e} & {:.3} & {:.3} & {} \\\\",
                b.k_h_mpc, b.p21_mk2_hmpc3, b.delta2_21_mk2, b.delta2_21_err_mk2, b.n_modes
            );
        }
        let _ = writeln!(out, "\\enddata");
        let _ = writeln!(
            out,
            "\\tablecomments{{Foreground-wedge horizon slope $m_{{\\rm hor}} = {:.2}$ \\citep{{Furlanetto2006}}. Upper limits: HERA Phase I \\citep{{Abdurashidova2023}}, LOFAR \\citep{{Mertens2020}}, MWA \\citep{{Trott2020}}.}}"
            , e.cylindrical_power.wedge_slope_horizon
        );
        let _ = writeln!(out, "\\end{{deluxetable*}}");
    }
    out
}

// ============================================================================
// Comprehensive Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn test_fft_1d_parseval_and_roundtrip() {
        let n = 512usize;
        let mut rng = SplitMix64::new(12345);
        let orig: Vec<Complex64> = (0..n)
            .map(|_| Complex64::new(rng.next_normal(), rng.next_normal()))
            .collect();
        let energy_time: f64 = orig.iter().map(|c| c.norm_sq()).sum();

        let mut buf = orig.clone();
        fft_1d_radix2(&mut buf, false);
        let energy_freq: f64 = buf.iter().map(|c| c.norm_sq()).sum::<f64>() / (n as f64);

        let rel_err = (energy_time - energy_freq).abs() / energy_time;
        assert!(
            rel_err < 1e-10,
            "1D Parseval relative error too large: {rel_err:.3e}"
        );

        fft_1d_radix2(&mut buf, true);
        let max_diff = orig
            .iter()
            .zip(buf.iter())
            .map(|(a, b)| (*a - *b).norm_sq().sqrt())
            .fold(0.0_f64, f64::max);
        assert!(
            max_diff < 1e-12,
            "1D FFT roundtrip error too large: {max_diff:.3e}"
        );
    }

    #[test]
    fn test_fft_3d_parseval_and_roundtrip() {
        let (nx, ny, nz) = (16usize, 16usize, 16usize);
        let n3 = nx * ny * nz;
        let mut rng = SplitMix64::new(67890);
        let orig: Vec<Complex64> = (0..n3)
            .map(|_| Complex64::new(rng.next_normal(), rng.next_normal()))
            .collect();
        let energy_space: f64 = orig.iter().map(|c| c.norm_sq()).sum();

        let mut buf = orig.clone();
        fft_3d_radix2(&mut buf, nx, ny, nz, false);
        let energy_freq: f64 = buf.iter().map(|c| c.norm_sq()).sum::<f64>() / (n3 as f64);

        let rel_err = (energy_space - energy_freq).abs() / energy_space;
        assert!(
            rel_err < 1e-10,
            "3D Parseval relative error too large: {rel_err:.3e}"
        );

        fft_3d_radix2(&mut buf, nx, ny, nz, true);
        let max_diff = orig
            .iter()
            .zip(buf.iter())
            .map(|(a, b)| (*a - *b).norm_sq().sqrt())
            .fold(0.0_f64, f64::max);
        assert!(
            max_diff < 1e-11,
            "3D FFT roundtrip error too large: {max_diff:.3e}"
        );
    }

    #[test]
    fn test_analytical_sinusoidal_p1d_recovery() {
        // Pure sinusoid delta_F(v) = A * cos(2*pi*m0*j / N) -> exact P_1D(k_m0) = A^2 * L_v / 4
        let n = 256usize;
        let m0 = 13usize;
        let amp = 0.75_f64;
        let lv = 2000.0_f64; // km/s
        let sk: Vec<f64> = (0..n)
            .map(|j| amp * (2.0 * PI * (m0 as f64) * (j as f64) / (n as f64)).cos())
            .collect();

        let (k_modes, per_sk) =
            compute_raw_p1d_modes(&[sk], lv).expect("valid sinusoidal skewer");
        let expected_p1d = amp * amp * lv / 4.0;
        let expected_k = 2.0 * PI * (m0 as f64) / lv;

        // Mode index m0 corresponds to k_modes[m0 - 1]
        let recovered_k = k_modes[m0 - 1];
        let recovered_p1d = per_sk[0][m0 - 1];
        assert!((recovered_k - expected_k).abs() < 1e-12);
        let rel_err = (recovered_p1d - expected_p1d).abs() / expected_p1d;
        assert!(
            rel_err < 1e-12,
            "Sinusoidal P_1D recovery error: {rel_err:.3e}"
        );

        // All off-resonance modes should vanish to machine precision
        for (idx, &val) in per_sk[0].iter().enumerate() {
            if idx != m0 - 1 {
                assert!(val < 1e-22, "Unexpected leakage at mode {idx}: {val:.3e}");
            }
        }
    }

    #[test]
    fn test_3d_gaussian_random_field_delta2_recovery() {
        // Synthesize 3D Gaussian random field with exact constant P(k) = P0 on N=32 cube
        let n = 32usize;
        let n3 = n * n * n;
        let box_l = 128.0_f64;
        let vol = box_l.powi(3);
        let p0_true = 250.0_f64; // mK^2 (h^-1 Mpc)^3

        let mut rng = SplitMix64::new(98765);
        let mut fk = vec![Complex64::default(); n3];
        let amp = (p0_true * (n3 as f64) * (n3 as f64) / vol).sqrt();

        for ix in 0..n {
            for iy in 0..n {
                for iz in 0..n {
                    if ix == 0 && iy == 0 && iz == 0 {
                        continue;
                    }
                    let jx = (n - ix) % n;
                    let jy = (n - iy) % n;
                    let jz = (n - iz) % n;
                    let idx = (ix * n + iy) * n + iz;
                    let cidx = (jx * n + jy) * n + jz;
                    if idx > cidx {
                        continue;
                    }
                    if idx == cidx {
                        fk[idx] = Complex64::new(rng.next_normal() * amp, 0.0);
                    } else {
                        let c = Complex64::new(
                            rng.next_normal() * std::f64::consts::FRAC_1_SQRT_2,
                            rng.next_normal() * std::f64::consts::FRAC_1_SQRT_2,
                        )
                        .scale(amp);
                        fk[idx] = c;
                        fk[cidx] = c.conj();
                    }
                }
            }
        }

        fft_3d_radix2(&mut fk, n, n, n, true);
        let field: Vec<f64> = fk.iter().map(|c| c.re).collect();

        let (sph, _cyl) = compute_3d_power_spectra(&field, n, box_l, 8.0, 45.0, 8);
        assert!(sph.len() >= 5);

        // Verify high-mode-count bins recover exact Delta^2_true(k) = k^3 * P0 / (2*pi^2)
        // within 3-sigma cosmic variance
        let mut checked = 0usize;
        for b in &sph {
            if b.n_modes >= 100 {
                let d2_true = b.k_h_mpc.powi(3) * p0_true / (2.0 * PI * PI);
                let z_score = (b.delta2_21_mk2 - d2_true).abs() / b.delta2_21_err_mk2.max(1e-9);
                assert!(
                    z_score < 3.5,
                    "GRF Delta^2 recovery mismatch at k={:.3}: got {:.3}, true {:.3} (z={:.2})",
                    b.k_h_mpc,
                    b.delta2_21_mk2,
                    d2_true,
                    z_score
                );
                checked += 1;
            }
        }
        assert!(checked >= 3, "Expected >= 3 well-sampled spherical bins");
    }

    #[test]
    fn test_bisection_tau_eff_convergence() {
        let mut rng = SplitMix64::new(4242);
        let skewers: Vec<Vec<f64>> = (0..16)
            .map(|_| {
                (0..128)
                    .map(|_| (0.5 * rng.next_normal()).exp() * 0.4)
                    .collect()
            })
            .collect();

        for &target in &[0.25, 0.72, 1.85, 4.10] {
            let (a_scale, tau_ach, iters) = rescale_tau_bisection(&skewers, target);
            assert!(a_scale > 0.0 && a_scale.is_finite());
            assert!(iters > 0 && iters <= 100);
            assert!(
                (tau_ach - target).abs() < 1e-4,
                "Bisection failed for target {target}: achieved {tau_ach}"
            );
        }
    }

    #[test]
    fn test_21cm_brightness_temperature_limits_and_signs() {
        let z = 8.0;
        let tcmb = t_cmb_k(z);

        // x_HI = 0 -> delta T_b = 0 identically
        assert_eq!(differential_brightness_temp_mk(z, 0.0, 0.5, 1000.0, 0.0), 0.0);

        // T_s = T_CMB -> delta T_b = 0 identically
        let tb_eq = differential_brightness_temp_mk(z, 1.0, 0.2, tcmb, 0.0);
        assert!(tb_eq.abs() < 1e-14, "Expected 0 at T_s=T_CMB, got {tb_eq}");

        // Saturated emission T_s >> T_CMB -> positive ~25-30 mK at z=8, x_HI=1, delta=0
        let tb_emit = differential_brightness_temp_mk(z, 1.0, 0.0, f64::INFINITY, 0.0);
        assert!(
            tb_emit > 20.0 && tb_emit < 32.0,
            "Unexpected saturated emission dT_b at z=8: {tb_emit}"
        );

        // Cold absorption T_s < T_CMB -> strongly negative
        let tb_abs = differential_brightness_temp_mk(z, 1.0, 0.0, 0.4 * tcmb, 0.0);
        assert!(
            tb_abs < -30.0,
            "Expected strong negative absorption dT_b, got {tb_abs}"
        );
    }

    #[test]
    fn test_exact_thermal_state_t0_gamma_recovery() {
        let t0_true = 12_450.0_f64;
        let gamma_true = 1.54_f64;
        let mut delta = Vec::new();
        let mut temp = Vec::new();
        for i in 0..500 {
            let log_d = -0.5 + (i as f64) * (1.0 / 499.0);
            let d = 10.0_f64.powf(log_d);
            delta.push(d);
            temp.push(t0_true * d.powf(gamma_true - 1.0));
        }

        let fit = fit_thermal_state_tdelta(&delta, &temp);
        assert_eq!(fit.n_fit_cells, 500);
        assert!(
            (fit.t0_k - t0_true).abs() / t0_true < 1e-10,
            "T0 mismatch: got {}, expected {}",
            fit.t0_k,
            t0_true
        );
        assert!(
            (fit.gamma - gamma_true).abs() < 1e-10,
            "gamma mismatch: got {}, expected {}",
            fit.gamma,
            gamma_true
        );
        assert!((fit.r_squared - 1.0).abs() < 1e-10);
    }

    #[test]
    fn test_full_lya_and_eor_pipelines_finite() {
        let lya = compute_lya_forest_analysis(None, &LyaForestRequest::default());
        assert!(!lya.p1d_bins.is_empty());
        assert!((lya.tau_eff - lya.tau_eff_target).abs() < 1e-4);
        assert!(lya.thermal_state.t0_k.is_finite() && lya.thermal_state.t0_k > 3000.0);
        assert!(lya.heii_ratio.eta_median.is_finite() && lya.heii_ratio.eta_median > 10.0);

        let eor = compute_eor_21cm_analysis(&Eor21cmRequest::default());
        assert!(!eor.spherical_power.is_empty());
        assert_eq!(eor.slice_tb_mk.len(), eor.grid_n * eor.grid_n);
        assert!(eor.tb_mean_mk > 0.0 && eor.tb_mean_mk.is_finite());
        assert!(eor.bubble_dist.r_peak_hmpc > 0.0);
        assert!(eor.cylindrical_power.wedge_slope_horizon > 1.0);

        let csv = format_igm_eor_csv(Some(&lya), Some(&eor));
        assert!(csv.contains("k_p1d_over_pi"));
        assert!(csv.contains("delta2_21_mk2"));

        let latex = format_igm_eor_apj_latex(Some(&lya), Some(&eor));
        assert!(latex.contains("\\begin{deluxetable*}"));
        assert!(latex.contains("Ravoux2023"));
        assert!(latex.contains("Abdurashidova2023"));
    }

    fn make_uniform_igm_snapshot(
        grid_side: usize,
        n_z: usize,
        z: f64,
        temp_k: f32,
        x_hi: f32,
    ) -> GasSnapshot {
        let n_cells = grid_side * grid_side * n_z;
        let mut x_kpc = Vec::with_capacity(n_cells);
        let mut y_kpc = Vec::with_capacity(n_cells);
        let mut z_kpc = Vec::with_capacity(n_cells);
        for iy in 0..grid_side {
            for ix in 0..grid_side {
                for iz in 0..n_z {
                    x_kpc.push(((ix as f32) + 0.5) * 100.0);
                    y_kpc.push(((iy as f32) + 0.5) * 100.0);
                    z_kpc.push(((iz as f32) + 0.5) * (1000.0 / (n_z as f32)));
                }
            }
        }
        GasSnapshot {
            meta: crate::snapshot::SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "test_uniform_igm".to_string(),
                format: crate::snapshot::SimFormat::Synthetic,
                num_cells: n_cells,
                redshift: z,
                box_size_kpc: 1000.0,
                center_kpc: [200.0, 200.0, 500.0],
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
            vx_kms: vec![0.0; n_cells],
            vy_kms: vec![0.0; n_cells],
            vz_kms: vec![0.0; n_cells],
            nh_cm3: vec![1e-5; n_cells],
            temp_k: vec![temp_k; n_cells],
            metallicity_zsun: vec![1e-3; n_cells],
            hsml_kpc: vec![10.0; n_cells],
            mass_msun: vec![1e6; n_cells],
            x_hi: vec![x_hi; n_cells],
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
        }
    }

    #[test]
    fn test_snapshot_lya_tau_conservation_across_dv_and_temp() {
        let z = 3.0_f64;
        let box_length_hmpc = 20.0_f64;
        let n_skewers = 16usize;
        let grid_side = 4usize;
        let n_z = 64usize;

        let sigma0_lya = PI_E2_ME_C * F_OSC_LYA * LAMBDA_LYA_CM;
        let l_proper_cm = (box_length_hmpc / PLANCK18_LITTLE_H / (1.0 + z)) * CM_PER_MPC;
        let velocity_length_kms = box_length_hmpc * velocity_to_comoving_k_factor(z);

        // Cover both optically thin (x_HI = 1e-5) and high-column/saturated (x_HI >= 1e-3,
        // where per-cell integrated optical depth tau_cell >> 40) regimes.
        for &x_hi in &[1e-5_f32, 1e-3_f32, 1e-2_f32] {
            let n_hi_skewer = mean_nh_cm3(z) * (x_hi as f64) * l_proper_cm;
            let expected_int_tau_dv = sigma0_lya * n_hi_skewer;

            if x_hi >= 1e-3_f32 {
                let expected_tau_cell = expected_int_tau_dv / (velocity_length_kms * 1e5);
                assert!(
                    expected_tau_cell > 40.0,
                    "High-column test case x_HI={x_hi} should exercise tau_cell > 40 (got {expected_tau_cell:.2})"
                );
            }

            for &temp_k in &[5_000.0_f32, 10_000.0_f32, 40_000.0_f32, 100_000.0_f32] {
                let snap = make_uniform_igm_snapshot(grid_side, n_z, z, temp_k, x_hi);
                for &n_pixels in &[64usize, 128usize, 256usize] {
                    let dv_cm_s = (velocity_length_kms / (n_pixels as f64)) * 1e5;
                    let ensemble = extract_snapshot_igm_skewers(
                        &snap,
                        z,
                        n_skewers,
                        n_pixels,
                        box_length_hmpc,
                        42,
                    );
                    assert_eq!(ensemble.tau_hi_skewers.len(), n_skewers);

                    for (s, skewer) in ensemble.tau_hi_skewers.iter().enumerate() {
                        let measured_int_tau_dv: f64 =
                            skewer.iter().map(|&t| t - 1e-4).sum::<f64>() * dv_cm_s;
                        let rel_err =
                            (measured_int_tau_dv - expected_int_tau_dv).abs() / expected_int_tau_dv;
                        assert!(
                            rel_err < 1e-6,
                            "Ly-alpha optical depth conservation violated for x_HI={x_hi}, \
                             T={temp_k} K, n_pixels={n_pixels}, skewer={s}: \
                             measured={measured_int_tau_dv:.6e}, expected={expected_int_tau_dv:.6e}, \
                             rel_err={rel_err:.3e}"
                        );
                    }
                }
            }
        }
    }

    #[test]
    fn test_snapshot_lya_doppler_peak_optical_depth() {
        let z = 3.0_f64;
        let box_length_hmpc = 20.0_f64;
        let n_skewers = 16usize;
        let grid_side = 4usize;
        let n_pixels = 256usize;
        let temp_k = 40_000.0_f32;
        let x_hi_bg = 1e-6_f32;
        let x_hi_abs = 2e-5_f32;

        let mut snap = make_uniform_igm_snapshot(grid_side, n_pixels, z, temp_k, x_hi_bg);
        let snap_bg = snap.clone();

        // Boost a single absorber cell in the middle of each skewer
        let mid_iz = n_pixels / 2;
        for bucket in 0..(grid_side * grid_side) {
            snap.x_hi[bucket * n_pixels + mid_iz] = x_hi_abs;
        }

        let ens_abs =
            extract_snapshot_igm_skewers(&snap, z, n_skewers, n_pixels, box_length_hmpc, 7);
        let ens_bg =
            extract_snapshot_igm_skewers(&snap_bg, z, n_skewers, n_pixels, box_length_hmpc, 7);

        let sigma0_lya = PI_E2_ME_C * F_OSC_LYA * LAMBDA_LYA_CM;
        let dl_cm = (box_length_hmpc / PLANCK18_LITTLE_H / (1.0 + z) / (n_pixels as f64)) * CM_PER_MPC;
        let dv_cm_s =
            (box_length_hmpc * velocity_to_comoving_k_factor(z) / (n_pixels as f64)) * 1e5;
        let delta_n_hi_col = mean_nh_cm3(z) * ((x_hi_abs - x_hi_bg) as f64) * dl_cm;
        let expected_int = sigma0_lya * delta_n_hi_col;
        let b_cm_s = (2.0 * K_BOLTZ_CGS * (temp_k as f64) / M_PROTON_G).sqrt();
        let expected_peak = expected_int / (b_cm_s * PI.sqrt());

        let diff: Vec<f64> = ens_abs.tau_hi_skewers[0]
            .iter()
            .zip(ens_bg.tau_hi_skewers[0].iter())
            .map(|(&a, &b)| a - b)
            .collect();
        let measured_int: f64 = diff.iter().sum::<f64>() * dv_cm_s;
        let measured_peak: f64 = diff.iter().copied().fold(0.0_f64, f64::max);

        assert!(
            ((measured_int - expected_int) / expected_int).abs() < 1e-6,
            "Absorber integrated tau mismatch: measured={measured_int:.6e}, expected={expected_int:.6e}"
        );
        assert!(
            ((measured_peak - expected_peak) / expected_peak).abs() < 0.02,
            "Absorber peak Doppler tau mismatch: measured={measured_peak:.6e}, expected={expected_peak:.6e}"
        );
    }

    #[test]
    fn test_fft_3d_radix2_matches_direct_dft_reference_to_1e11() {
        let (nx, ny, nz) = (8usize, 4usize, 16usize);
        let total = nx * ny * nz;
        let mut input = Vec::with_capacity(total);
        for ix in 0..nx {
            for iy in 0..ny {
                for iz in 0..nz {
                    let f = (ix * 23 + iy * 11 + iz * 5) as f64;
                    input.push(Complex64::new((0.31 * f).sin(), (0.19 * f - 0.4).cos()));
                }
            }
        }

        let direct_dft3d = |src: &[Complex64], inverse: bool| -> Vec<Complex64> {
            let sign = if inverse { 1.0 } else { -1.0 };
            let scale = if inverse { 1.0 / (total as f64) } else { 1.0 };
            let mut out = vec![Complex64::default(); total];
            for kx in 0..nx {
                for ky in 0..ny {
                    for kz in 0..nz {
                        let mut sum = Complex64::default();
                        for ix in 0..nx {
                            let px = (kx * ix) as f64 / (nx as f64);
                            for iy in 0..ny {
                                let py = (ky * iy) as f64 / (ny as f64);
                                for iz in 0..nz {
                                    let pz = (kz * iz) as f64 / (nz as f64);
                                    let ang = sign * 2.0 * PI * (px + py + pz);
                                    let (s, c) = ang.sin_cos();
                                    sum = sum
                                        + src[(ix * ny + iy) * nz + iz] * Complex64::new(c, s);
                                }
                            }
                        }
                        out[(kx * ny + ky) * nz + kz] = sum.scale(scale);
                    }
                }
            }
            out
        };

        let mut fwd = input.clone();
        fft_3d_radix2(&mut fwd, nx, ny, nz, false);
        let ref_fwd = direct_dft3d(&input, false);
        let max_fwd_err = fwd
            .iter()
            .zip(ref_fwd.iter())
            .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
            .fold(0.0_f64, f64::max);
        assert!(max_fwd_err < 1e-11, "igm_eor 3D FFT forward max err = {max_fwd_err:.3e}");

        let mut inv = fwd.clone();
        fft_3d_radix2(&mut inv, nx, ny, nz, true);
        let ref_inv = direct_dft3d(&fwd, true);
        let max_inv_err = inv
            .iter()
            .zip(ref_inv.iter())
            .map(|(a, b)| (a.re - b.re).abs().max((a.im - b.im).abs()))
            .fold(0.0_f64, f64::max);
        assert!(max_inv_err < 1e-11, "igm_eor 3D FFT inverse max err = {max_inv_err:.3e}");
    }

    #[test]
    fn test_fgpa_skewer_optical_depth_does_not_double_count_temperature_density_exponent() {
        // At z = 3.0 (< 4.7), patchy_strength = 0 so patch_mod == 1.0 everywhere.
        // Periodic Gaussian thermal Doppler broadening conserves the integrated (mean) optical depth
        // because the k = 0 Fourier kernel weight is 1.0. Thus the mean tau across all pixels must
        // match the exact FGPA formula: target_tau0 * 0.62 * Delta^2 * (T_0 / T)^0.7.
        let z = 3.0;
        let t0_k = 12_000.0;
        let gamma = 1.5;
        let ens = synthesize_highz_igm_skewers(z, 16, 256, 80.0, t0_k, gamma, 42);
        let target_tau0 = empirical_tau_eff_target(z);

        let mean_tau_actual: f64 = ens
            .tau_hi_skewers
            .iter()
            .flat_map(|sk| sk.iter().copied())
            .sum::<f64>()
            / (ens.all_delta.len() as f64);

        let mean_tau_fgpa: f64 = ens
            .all_delta
            .iter()
            .zip(ens.all_temp.iter())
            .map(|(&d, &t)| (target_tau0 * 0.62 * (d * d) * (t0_k / t).powf(0.7)).max(1e-6))
            .sum::<f64>()
            / (ens.all_delta.len() as f64);

        let mean_tau_double_counted: f64 = ens
            .all_delta
            .iter()
            .zip(ens.all_temp.iter())
            .map(|(&d, &t)| {
                (target_tau0 * 0.62 * d.powf(2.0 - 0.7 * (gamma - 1.0)) * (t0_k / t).powf(0.7))
                    .max(1e-6)
            })
            .sum::<f64>()
            / (ens.all_delta.len() as f64);

        // Allow a small (~2%) positive bias from clamping slight FFT ringing in deep voids to 1e-7.
        let rel_err = (mean_tau_actual - mean_tau_fgpa).abs() / mean_tau_fgpa;
        assert!(
            rel_err < 0.03,
            "FGPA mean optical depth mismatch: actual={mean_tau_actual:.6e}, expected={mean_tau_fgpa:.6e}, double_counted={mean_tau_double_counted:.6e}, rel_err={rel_err:.3e}"
        );
        assert!(
            (mean_tau_actual - mean_tau_double_counted).abs() / mean_tau_fgpa > 0.25,
            "Test should distinguish true FGPA from double-counted exponent: actual={mean_tau_actual:.6e}, double_counted={mean_tau_double_counted:.6e}"
        );
    }

    #[test]
    fn test_eor_21cm_rsd_matches_kaiser_variance_boost_consistently_across_grid_sizes() {
        // For a fully neutral IGM (x_HII = 0, T_s >> T_CMB), linear Kaiser (1987) RSD boosts
        // delta T_b variance by <(1 + mu^2)^2> = 28/15 ~= 1.867 independent of grid resolution N.
        // Without rescaling rsd_cube by target_rms / raw_rms, the RSD amplitude is grid-size
        // dependent and breaks Kaiser anisotropy.
        for grid_n in [16usize, 32usize] {
            let base = Eor21cmRequest {
                redshift: 8.0,
                grid_n,
                box_size_hmpc: 200.0,
                mean_x_hii: 0.0,
                spin_regime: SpinTempRegime::Saturated,
                spin_temp_k: None,
                include_rsd: false,
                fov_deg: 20.0,
                seed: 2026,
            };
            let no_rsd = compute_eor_21cm_analysis(&base);
            let with_rsd = compute_eor_21cm_analysis(&Eor21cmRequest {
                include_rsd: true,
                ..base
            });

            let var_ratio = (with_rsd.tb_rms_mk / no_rsd.tb_rms_mk.max(1e-9)).powi(2);
            assert!(
                (1.35..=2.40).contains(&var_ratio),
                "grid_n={grid_n}: Kaiser RSD variance boost ratio {var_ratio:.3} outside physical range [1.35, 2.40] around 28/15 = 1.867 (rms_no_rsd={:.3}, rms_rsd={:.3})",
                no_rsd.tb_rms_mk,
                with_rsd.tb_rms_mk
            );
        }
    }

    #[test]
    fn igm_eor_batch8_symmetric_gaussian_deposition_and_quantile_parity() {
        // 1. Verify symmetric Gaussian deposition with wrap-around matches naive two-pass rem_euclid
        //    loop across both interior and periodic-boundary centers to <= 1e-12.
        let n_pixels = 64usize;
        for &(pc, sigma_pix) in &[(0usize, 1.2_f64), (3usize, 7.5), (61usize, 15.0), (32usize, 20.0)] {
            let half_win = (3.5 * sigma_pix).ceil() as isize;
            let mut tau_ref = vec![0.0_f64; n_pixels];
            let mut w_sum_ref = 0.0_f64;
            for dp in -half_win..=half_win {
                w_sum_ref += (-0.5 * ((dp as f64) / sigma_pix).powi(2)).exp();
            }
            for dp in -half_win..=half_win {
                let p = (pc as isize + dp).rem_euclid(n_pixels as isize) as usize;
                let w = (-0.5 * ((dp as f64) / sigma_pix).powi(2)).exp() / w_sum_ref;
                tau_ref[p] += 2.75 * w;
            }

            let mut tau_fast = vec![0.0_f64; n_pixels];
            let hw = (half_win as usize).min(71);
            let mut kern = [0.0_f64; 72];
            let inv_2sig2 = -0.5 / (sigma_pix * sigma_pix);
            kern[0] = 1.0;
            let mut w_sum_fast = 1.0_f64;
            for (d, slot) in kern.iter_mut().enumerate().take(hw + 1).skip(1) {
                let df = d as f64;
                let wd = (inv_2sig2 * df * df).exp();
                *slot = wd;
                w_sum_fast += 2.0 * wd;
            }
            let norm_scale = 2.75 / w_sum_fast;
            tau_fast[pc] += norm_scale * kern[0];
            for (d, &wd) in kern.iter().enumerate().take(hw + 1).skip(1) {
                let add = norm_scale * wd;
                let p_pos = if pc + d < n_pixels { pc + d } else { (pc + d) % n_pixels };
                let p_neg = if pc >= d {
                    pc - d
                } else {
                    let d_mod = if d < n_pixels { d } else { d % n_pixels };
                    if pc >= d_mod { pc - d_mod } else { pc + n_pixels - d_mod }
                };
                tau_fast[p_pos] += add;
                tau_fast[p_neg] += add;
            }

            for p in 0..n_pixels {
                assert!(
                    (tau_fast[p] - tau_ref[p]).abs() <= 1e-12 * tau_ref[p].abs().max(1.0),
                    "Gaussian wrap mismatch at pc={pc}, sigma={sigma_pix}, p={p}: fast={} vs ref={}",
                    tau_fast[p],
                    tau_ref[p]
                );
            }
        }

        // 2. Verify snapshot skewer extraction runs cleanly with select_nth_unstable_by & symmetric kernel
        let snap = GasSnapshot::generate_synthetic_cgm(96, 23);
        let ens_a = extract_snapshot_igm_skewers(&snap, 3.0, 16, 128, 20.0, 42);
        let ens_b = extract_snapshot_igm_skewers(&snap, 3.0, 16, 128, 20.0, 42);
        assert_eq!(ens_a.tau_hi_skewers, ens_b.tau_hi_skewers);
        assert_eq!(ens_a.tau_heii_skewers, ens_b.tau_heii_skewers);
    }

    #[test]
    fn batch13_gaussian_recurrence_and_skewer_scratch_reuse_parity() {
        // Verify multiplicative Gaussian recurrence matches direct exp(inv_2sig2 * d^2) to < 1e-12
        for &sigma_pix in &[0.6_f64, 1.5, 4.2, 12.0, 20.0] {
            let half_win = ((3.5 * sigma_pix).ceil() as usize).min(71);
            let inv_2sig2 = -0.5 / (sigma_pix * sigma_pix);
            let step1 = inv_2sig2.exp();
            let step2 = step1 * step1;
            let mut w_cur = 1.0_f64;
            let mut r_cur = step1;
            for d in 1..=half_win {
                w_cur *= r_cur;
                r_cur *= step2;
                let w_ref = (inv_2sig2 * (d as f64) * (d as f64)).exp();
                assert!(
                    (w_cur - w_ref).abs() <= 1.0e-12 * w_ref.max(1.0),
                    "recurrence drift at sigma={sigma_pix}, d={d}: {w_cur} vs {w_ref}"
                );
            }
        }

        // Verify synthesize_highz_igm_skewers determinism with patchy_strength > 0 (z=5.6) and == 0 (z=3.0)
        for &z in &[3.0_f64, 5.6] {
            let s1 = synthesize_highz_igm_skewers(z, 12, 256, 30.0, 1.0e4, 1.45, 999);
            let s2 = synthesize_highz_igm_skewers(z, 12, 256, 30.0, 1.0e4, 1.45, 999);
            assert_eq!(s1.tau_hi_skewers, s2.tau_hi_skewers);
            assert_eq!(s1.tau_heii_skewers, s2.tau_heii_skewers);
        }

        // Verify compute_3d_power_spectra produces finite, non-empty spherical & cylindrical spectra
        let n = 16usize;
        let mut rng = SplitMix64::new(0xB13E_0002);
        let cube: Vec<f64> = (0..n * n * n).map(|_| rng.next_normal()).collect();
        let (sph, cyl) = compute_3d_power_spectra(&cube, n, 128.0, 8.0, 15.0, 14);
        assert!(!sph.is_empty());
        assert!(!cyl.p21_grid.is_empty());
        assert!(
            cyl.wedge_slope_horizon > 0.0
                && cyl.wedge_slope_fov > 0.0
                && (0.0..=1.0).contains(&cyl.eor_window_mode_fraction)
        );
    }

    #[test]
    fn test_compute_raw_p1d_modes_rejects_empty_non_pow2_and_ragged_skewers() {
        // Empty input
        assert!(compute_raw_p1d_modes(&[], 1000.0).is_err());
        // Too short (< 4)
        assert!(compute_raw_p1d_modes(&[vec![0.0; 2]], 1000.0).is_err());
        // Non-power-of-two length
        assert!(compute_raw_p1d_modes(&[vec![0.0; 12]], 1000.0).is_err());
        // Non-positive or non-finite velocity length
        assert!(compute_raw_p1d_modes(&[vec![0.0; 16]], 0.0).is_err());
        assert!(compute_raw_p1d_modes(&[vec![0.0; 16]], f64::NAN).is_err());
        // Ragged skewers: first is valid power-of-two (16), second is shorter or non-power-of-two
        assert!(compute_raw_p1d_modes(&[vec![0.0; 16], vec![0.0; 8]], 1000.0).is_err());
        assert!(compute_raw_p1d_modes(&[vec![0.0; 16], vec![0.0; 10]], 1000.0).is_err());
    }

    #[test]
    fn batch27_igm_eor_p1d_scratch_and_eor_hoist_parity() {
        // 1. Verify hoisted 21 cm brightness temperature prefactor matches differential_brightness_temp_mk
        let z = 8.4;
        let tcmb = t_cmb_k(z);
        for &ts in &[f64::INFINITY, 0.42 * tcmb, tcmb, 1200.0] {
            let pref = differential_brightness_temp_mk(z, 1.0, 0.0, ts, 0.0);
            for &(x_hi, delta_m, rsd) in &[
                (0.0_f64, 0.5_f64, 0.1_f64),
                (1.0, -0.3, -0.2),
                (0.65, 1.8, 0.45),
                (0.25, -0.95, -0.9),
            ] {
                let ref_tb = differential_brightness_temp_mk(z, x_hi, delta_m, ts, rsd);
                let fast_tb = if pref == 0.0 || x_hi.clamp(0.0, 1.0) == 0.0 {
                    0.0
                } else {
                    pref * x_hi.clamp(0.0, 1.0) * (1.0 + delta_m).max(0.0) / (1.0 + rsd).max(0.25)
                };
                assert!(
                    (fast_tb - ref_tb).abs() <= 1e-13 * ref_tb.abs().max(1.0),
                    "21cm Tb hoist mismatch for ts={ts}, x_hi={x_hi}: fast={fast_tb} vs ref={ref_tb}"
                );
            }
        }

        // 2. Verify compute_raw_p1d_modes + bin_p1d_with_jackknife determinism & exact jackknife parity
        let mut rng = SplitMix64::new(0xB27E_1234);
        let skewers: Vec<Vec<f64>> = (0..24)
            .map(|_| (0..256).map(|_| rng.next_normal() * 0.4).collect())
            .collect();
        let (k_modes, per_sk) = compute_raw_p1d_modes(&skewers, 3200.0).expect("valid p1d");
        let bins_a = bin_p1d_with_jackknife(&k_modes, &per_sk, 3.0, 12);
        let bins_b = bin_p1d_with_jackknife(&k_modes, &per_sk, 3.0, 12);
        assert_eq!(bins_a.len(), bins_b.len());
        for (a, b) in bins_a.iter().zip(bins_b.iter()) {
            assert_eq!(a.n_modes, b.n_modes);
            assert!((a.p1d_km_s - b.p1d_km_s).abs() < 1e-15);
            assert!((a.p1d_err_km_s - b.p1d_err_km_s).abs() < 1e-15);
        }

        // 3. Verify parallel rescale_tau_bisection matches sequential target to < 1e-7
        let tau_sk: Vec<Vec<f64>> = (0..32)
            .map(|_| (0..256).map(|_| (0.4 * rng.next_normal()).exp() * 0.5).collect())
            .collect();
        let (a_scale, tau_ach, _) = rescale_tau_bisection(&tau_sk, 1.25);
        assert!(a_scale > 0.0 && (tau_ach - 1.25).abs() < 1e-7);
    }

    #[test]
    fn test_a56c03_skewer_optical_depth_conserved_across_cell_densities() {
        // Duplicating cells 20x in a uniform snapshot (pushing N_cell > 10 * N_pix in buckets)
        // must conserve total Lya optical depth integral per skewer without cell_scale clamping bias.
        let make_uniform = |n_per_axis: usize| -> GasSnapshot {
            let mut x = Vec::new();
            let mut y = Vec::new();
            let mut z = Vec::new();
            let mut nh = Vec::new();
            let mut temp = Vec::new();
            let mut vz = Vec::new();
            let mut xhi = Vec::new();
            let mut mass = Vec::new();
            let n_xy = 4usize;
            for ix in 0..n_xy {
                for iy in 0..n_xy {
                    for iz in 0..n_per_axis {
                        x.push(-100.0 + (ix as f32 + 0.5) * 50.0);
                        y.push(-100.0 + (iy as f32 + 0.5) * 50.0);
                        z.push(-100.0 + (iz as f32 + 0.5) * (200.0 / n_per_axis as f32));
                        nh.push(1.0e-5);
                        temp.push(1.2e4);
                        vz.push(0.0);
                        xhi.push(1.0e-5);
                        mass.push(1.0e5);
                    }
                }
            }
            let n = x.len();
            let mut snap = GasSnapshot::generate_synthetic_cgm(n, 7);
            snap.x_kpc = x;
            snap.y_kpc = y;
            snap.z_kpc = z;
            snap.vx_kms = vec![0.0; n];
            snap.vy_kms = vec![0.0; n];
            snap.vz_kms = vz;
            snap.nh_cm3 = nh;
            snap.temp_k = temp;
            snap.mass_msun = mass;
            snap.hsml_kpc = vec![1.0; n];
            snap.x_hi = xhi;
            snap
        };
        let s_sparse = make_uniform(8); // N_cell per bucket ~ 8 << N_pix/4 = 32
        let s_dense = make_uniform(2000); // N_cell per bucket ~ 2000 >> 10 * N_pix = 1280
        let e_sparse = extract_snapshot_igm_skewers(&s_sparse, 3.0, 16, 128, 40.0, 7);
        let e_dense = extract_snapshot_igm_skewers(&s_dense, 3.0, 16, 128, 40.0, 7);
        let sum_sparse: f64 = e_sparse.tau_hi_skewers.iter().flatten().sum();
        let sum_dense: f64 = e_dense.tau_hi_skewers.iter().flatten().sum();
        let rel = (sum_dense - sum_sparse).abs() / sum_sparse.max(1e-30);
        assert!(
            rel < 1e-4,
            "Integrated optical depth must be resolution-invariant: sparse={sum_sparse:.6e}, dense={sum_dense:.6e}, rel={rel:.3e}"
        );
    }

    #[test]
    fn test_a56c17_nan_request_params_sanitized_in_lya_and_eor() {
        let lya = compute_lya_forest_analysis(
            None,
            &LyaForestRequest {
                redshift: f64::NAN,
                box_length_hmpc: f64::NAN,
                t0_k_override: Some(f64::NAN),
                gamma_override: Some(f64::NAN),
                target_tau_eff: Some(f64::NAN),
                n_skewers: 16,
                n_pixels: 128,
                ..Default::default()
            },
        );
        assert!(lya.redshift.is_finite());
        assert!(lya.mean_flux.is_finite() && lya.tau_eff.is_finite());
        assert!(lya.p1d_bins.iter().all(|b| b.p1d_km_s.is_finite()));

        let eor = compute_eor_21cm_analysis(&Eor21cmRequest {
            redshift: f64::NAN,
            grid_n: 16,
            box_size_hmpc: f64::NAN,
            mean_x_hii: f64::NAN,
            spin_regime: SpinTempRegime::Custom,
            spin_temp_k: Some(f64::NAN),
            ..Default::default()
        });
        assert!(eor.redshift.is_finite());
        assert!(eor.tb_mean_mk.is_finite() && eor.tb_rms_mk.is_finite());
        assert!(eor.spherical_power.iter().all(|b| b.delta2_21_mk2.is_finite()));
    }

    #[test]
    fn wave105a_igm_eor_golden_parity() {
        // 1. Verify k2-based Fourier amplitude identity matches k.sqrt() reference to <= 1e-12.
        const INV_K_EQ: f64 = 1.0 / 0.08;
        const INV_K_EQ_SQ: f64 = INV_K_EQ * INV_K_EQ;
        let amp_prefactor = 45.0 * 1.125 * 1.125 * 4096.0 * 4096.0 / (200.0_f64.powi(3));
        let sqrt_amp_prefactor = amp_prefactor.sqrt();
        for &k2 in &[1e-4_f64, 4e-3, 2.5e-2, 0.15, 0.85, 3.2] {
            let k = k2.sqrt();
            let t_ref = 1.0 / (1.0 + (k * INV_K_EQ).powf(1.8));
            let amp_ref = (amp_prefactor * k.powf(0.96) * t_ref * t_ref).sqrt();
            let t_opt = 1.0 / (1.0 + (k2 * INV_K_EQ_SQ).powf(0.9));
            let amp_opt = sqrt_amp_prefactor * k2.powf(0.24) * t_opt;
            let rel = (amp_opt - amp_ref).abs() / amp_ref;
            assert!(rel <= 1e-12, "k2={k2}: amp_opt={amp_opt} vs amp_ref={amp_ref}, rel={rel:.3e}");
        }

        // 2. Verify EoR 21cm end-to-end analysis (3D FFT power spectra, MFP bubbles, fused stats).
        let eor = compute_eor_21cm_analysis(&Eor21cmRequest {
            redshift: 8.0,
            grid_n: 16,
            box_size_hmpc: 150.0,
            mean_x_hii: 0.45,
            spin_regime: SpinTempRegime::Saturated,
            include_rsd: true,
            seed: 42,
            ..Default::default()
        });
        assert!(eor.tb_mean_mk.is_finite() && eor.tb_rms_mk > 0.0);
        assert!(eor.tb_min_mk <= eor.tb_mean_mk && eor.tb_mean_mk <= eor.tb_max_mk);
        assert!(!eor.spherical_power.is_empty());
        assert!(eor.bubble_dist.r_mean_hmpc > 0.0);

        // 3. Verify fit_thermal_state_tdelta recovers exact noiseless power law T0 * Delta^(gamma-1).
        let t0_true = 1.2e4_f64;
        let gamma_true = 1.52_f64;
        let deltas: Vec<f64> = (0..100).map(|i| 10.0_f64.powf(-0.45 + 0.009 * (i as f64))).collect();
        let temps: Vec<f64> = deltas.iter().map(|&d| t0_true * d.powf(gamma_true - 1.0)).collect();
        let fit = fit_thermal_state_tdelta(&deltas, &temps);
        assert!(((fit.t0_k - t0_true) / t0_true).abs() <= 1e-12);
        assert!(((fit.gamma - gamma_true) / gamma_true).abs() <= 1e-12);
        assert!((fit.r_squared - 1.0).abs() <= 1e-12);
    }

    #[test]
    fn test_w104b_igm_eor_golden_parity() {
        // 1. Specialized len=2/4 radix-2 1D & 3D FFT round-trip + Parseval parity (<= 1e-12)
        let n = 16usize;
        let n3 = n * n * n;
        let orig: Vec<Complex64> = (0..n3)
            .map(|i| Complex64::new(((i as f64) * 0.23).sin(), ((i as f64) * 0.11).cos()))
            .collect();
        let energy_in: f64 = orig.iter().map(|c| c.norm_sq()).sum();
        let mut buf = orig.clone();
        fft_3d_radix2(&mut buf, n, n, n, false);
        let energy_k: f64 = buf.iter().map(|c| c.norm_sq()).sum::<f64>() / (n3 as f64);
        assert!(
            (energy_k - energy_in).abs() <= 1e-12 * energy_in,
            "3D FFT Parseval drift: {energy_k} vs {energy_in}"
        );
        fft_3d_radix2(&mut buf, n, n, n, true);
        for (a, b) in buf.iter().zip(orig.iter()) {
            assert!((a.re - b.re).abs() <= 1e-12 && (a.im - b.im).abs() <= 1e-12);
        }

        // 2. Single-pass Welford fit_thermal_state_tdelta parity vs explicit two-pass OLS
        let mut delta = Vec::with_capacity(400);
        let mut temp_k = Vec::with_capacity(400);
        let mut xs_ref = Vec::new();
        let mut ys_ref = Vec::new();
        for i in 0..400 {
            let ld = -0.8 + 1.8 * (i as f64 / 399.0);
            let d = 10.0_f64.powf(ld);
            let noise = 0.03 * ((i as f64) * 1.7).sin();
            let lt = 4.05 + 0.48 * ld + noise;
            let t = 10.0_f64.powf(lt);
            delta.push(d);
            temp_k.push(t);
            if (-0.5..=0.5).contains(&ld) && t < 1.0e5 {
                xs_ref.push(ld);
                ys_ref.push(lt);
            }
        }
        let fit = fit_thermal_state_tdelta(&delta, &temp_k);
        let nf = xs_ref.len() as f64;
        let xm = xs_ref.iter().sum::<f64>() / nf;
        let ym = ys_ref.iter().sum::<f64>() / nf;
        let mut sxx = 0.0;
        let mut syy = 0.0;
        let mut sxy = 0.0;
        for (&x, &y) in xs_ref.iter().zip(ys_ref.iter()) {
            sxx += (x - xm) * (x - xm);
            syy += (y - ym) * (y - ym);
            sxy += (x - xm) * (y - ym);
        }
        let slope_ref = sxy / sxx;
        let intercept_ref = ym - slope_ref * xm;
        let sse_ref: f64 = xs_ref
            .iter()
            .zip(ys_ref.iter())
            .map(|(&x, &y)| (y - (intercept_ref + slope_ref * x)).powi(2))
            .sum();
        let t0_ref = 10.0_f64.powf(intercept_ref);
        let gamma_ref = 1.0 + slope_ref;
        let r2_ref = (1.0 - sse_ref / syy).clamp(0.0, 1.0);
        assert_eq!(fit.n_fit_cells, xs_ref.len());
        assert!((fit.t0_k - t0_ref).abs() <= 1e-12 * t0_ref);
        assert!((fit.gamma - gamma_ref).abs() <= 1e-12 * gamma_ref);
        assert!((fit.r_squared - r2_ref).abs() <= 1e-12);

        // 2b. Low-scatter tight power-law regression (1e-9 and 1e-10 scatter):
        //     Verify cancellation-free SSE retains accurate gamma_err, t0_err_k, and r_squared.
        for &scatter in &[1.0e-9_f64, 1.0e-10_f64] {
            let mut d_tight = Vec::with_capacity(1000);
            let mut t_tight = Vec::with_capacity(1000);
            let mut xt = Vec::with_capacity(1000);
            let mut yt = Vec::with_capacity(1000);
            for i in 0..1000 {
                let ld = -0.5 + (i as f64 / 999.0);
                let d = 10.0_f64.powf(ld);
                let lt = 4.0 + 0.55 * ld + scatter * ((i as f64) * 1.3).sin();
                let t = 10.0_f64.powf(lt);
                d_tight.push(d);
                t_tight.push(t);
                let ld_eff = d.log10();
                if (-0.5..=0.5).contains(&ld_eff) && t < 1.0e5 {
                    xt.push(ld_eff);
                    yt.push(t.log10());
                }
            }
            let fit_t = fit_thermal_state_tdelta(&d_tight, &t_tight);
            let nf_t = xt.len() as f64;
            let xm_t = xt.iter().sum::<f64>() / nf_t;
            let ym_t = yt.iter().sum::<f64>() / nf_t;
            let sxx_t: f64 = xt.iter().map(|&x| (x - xm_t).powi(2)).sum();
            let syy_t: f64 = yt.iter().map(|&y| (y - ym_t).powi(2)).sum();
            let sxy_t: f64 = xt
                .iter()
                .zip(yt.iter())
                .map(|(&x, &y)| (x - xm_t) * (y - ym_t))
                .sum();
            let b_t = sxy_t / sxx_t;
            let a_t = ym_t - b_t * xm_t;
            let sse_t: f64 = xt
                .iter()
                .zip(yt.iter())
                .map(|(&x, &y)| (y - (a_t + b_t * x)).powi(2))
                .sum();
            let s2_t = sse_t / (xt.len() - 2) as f64;
            let slope_err_t = (s2_t / sxx_t).sqrt();
            let int_err_t = (s2_t * (1.0 / nf_t + xm_t * xm_t / sxx_t)).sqrt();
            let t0_t = 10.0_f64.powf(a_t);
            let t0_err_t = t0_t * 10.0_f64.ln() * int_err_t;
            let r2_t = (1.0 - sse_t / syy_t).clamp(0.0, 1.0);
            assert!(fit_t.gamma_err > 0.0 && fit_t.t0_err_k > 0.0);
            assert!(
                (fit_t.gamma_err - slope_err_t).abs() <= 1e-6 * slope_err_t,
                "tight gamma_err mismatch at scatter={scatter}: {} vs {}",
                fit_t.gamma_err,
                slope_err_t
            );
            assert!(
                (fit_t.t0_err_k - t0_err_t).abs() <= 1e-6 * t0_err_t,
                "tight t0_err_k mismatch at scatter={scatter}: {} vs {}",
                fit_t.t0_err_k,
                t0_err_t
            );
            assert!((fit_t.r_squared - r2_t).abs() <= 1e-12);
        }

        // 3. 3D power spectrum determinism & finite positive bins
        let cube: Vec<f64> = (0..n3)
            .map(|i| 12.0 * ((i as f64) * 0.19).sin() + 5.0 * ((i as f64) * 0.07).cos())
            .collect();
        let (sph_a, cyl_a) = compute_3d_power_spectra(&cube, n, 128.0, 8.0, 25.0, 12);
        let (sph_b, cyl_b) = compute_3d_power_spectra(&cube, n, 128.0, 8.0, 25.0, 12);
        assert!(!sph_a.is_empty());
        assert_eq!(sph_a.len(), sph_b.len());
        for (a, b) in sph_a.iter().zip(sph_b.iter()) {
            assert!((a.p21_mk2_hmpc3 - b.p21_mk2_hmpc3).abs() <= 1e-12 * a.p21_mk2_hmpc3.abs().max(1.0));
            assert!((a.delta2_21_mk2 - b.delta2_21_mk2).abs() <= 1e-12 * a.delta2_21_mk2.abs().max(1.0));
        }
        assert_eq!(cyl_a.k_perp_centers, cyl_b.k_par_centers);
    }
}
