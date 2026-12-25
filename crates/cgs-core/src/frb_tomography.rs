//! Fast Radio Burst (FRB) Dispersion Measure (DM), Macquart Relation,
//! FLIMFLAM Foreground Halo Tomography & Missing-Baryons CGM/IGM Engine.
//!
//! 100% pure Rust, `rayon`-parallelized, Planck18 cosmology:
//! - Exact Macquart relation $\langle\mathrm{DM}_{\rm cosmic}(z)\rangle$ and normalized
//!   cosmic dispersion PDF $P(\Delta_{\rm DM})$ with exact 68%/95% scatter envelopes.
//! - 2D Bayesian cosmic baryon partition posterior over $(f_{\rm IGM}, f_{\rm CGM})$.
//! - Multi-sightline free-electron halo ray tracer ($\mathrm{DM}_{\rm halo}$, Faraday $\mathrm{RM}_{\rm FRB}$,
//!   turbulent scattering $\tau_{\rm sc}(\nu) \propto \mathrm{SM}^{6/5}\nu^{-4.4}$) for active 3D
//!   `GasSnapshot` volumes and 5 analytical feedback regimes (No-Feedback NFW, Modified NFW,
//!   IllustrisTNG, FIRE-2, SIMBA-Jet).
//! - Curated localized FRB benchmark catalog (Macquart+20, FLIMFLAM DR1, DSA-110, CHIME/FRB & CRAFT)
//!   with CSV, ApJ LaTeX, and BibTeX exporters.

use crate::profiles::{infer_m200c_from_r200c, infer_r200c_from_m200c, nfw_concentration_c200};
use crate::raycast::SpatialIndex;
use crate::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::sync::OnceLock;
use std::time::Instant;

// ---------------------------------------------------------------------------
// Physical & Planck 2018 Cosmological Constants
// ---------------------------------------------------------------------------

/// Canonical Planck 2018 Hubble constant [km s^-1 Mpc^-1].
pub const PLANCK18_H0_KMS_MPC: f64 = crate::cosmology::PLANCK18_H0_KMS_MPC;
/// Canonical Planck 2018 total matter density parameter.
pub const PLANCK18_OMEGA_M: f64 = crate::cosmology::PLANCK18_OMEGA_M;
/// Canonical Planck 2018 dark energy density parameter.
pub const PLANCK18_OMEGA_L: f64 = crate::cosmology::PLANCK18_OMEGA_L;
/// Planck 2018 cosmic baryon density parameter ($\Omega_b h^2 = 0.02237$).
pub const PLANCK18_OMEGA_B: f64 = 0.0493;
/// Cosmic baryon fraction $f_b = \Omega_b / \Omega_m$.
pub const COSMIC_BARYON_FRACTION: f64 = PLANCK18_OMEGA_B / PLANCK18_OMEGA_M;
/// Speed of light [km s^-1].
pub const C_LIGHT_KMS: f64 = 299_792.458;
/// Parsec in cm.
pub const PC_TO_CM: f64 = 3.085_677_581_491_367e18;
/// Kiloparsec in cm.
pub const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
/// Megaparsec in cm.
pub const MPC_TO_CM: f64 = 3.085_677_581_491_367e24;
/// Solar mass [g].
pub const MSUN_G: f64 = 1.988_409_870_698_051e33;
/// Proton mass [g].
pub const M_PROTON_G: f64 = 1.672_621_923_69e-24;
/// Gravitational constant [cm^3 g^-1 s^-2].
pub const G_CGS: f64 = 6.674_30e-8;
/// Faraday rotation prefactor $e^3 / (2\pi m_e^2 c^4) \cdot (\mathrm{pc}\,\mu\mathrm{G})$ [rad m^-2 cm^3 uG^-1 pc^-1].
pub const RM_PREFACTOR: f64 = 0.8119;
/// Mean molecular weight per free electron for fully ionized primordial gas ($X_H=0.75, Y_{\rm He}=0.25$).
pub const MU_E_PRIMORDIAL: f64 = 1.142_857_142_857_142_8; // 1 / 0.875
/// Electrons per baryon $\chi_e = Y_H + 0.5 Y_{\rm He} = 7/8$ for $z \lesssim 3$.
pub const CHI_E_LOWZ: f64 = 0.875;

/// Macquart PDF power-law exponents ($\alpha = \beta = 3$).
pub const MACQUART_ALPHA: f64 = 3.0;
pub const MACQUART_BETA: f64 = 3.0;

/// Dimensionless Hubble expansion rate $E(z) = H(z) / H_0$ for flat Planck18 $\Lambda$CDM.
#[inline]
pub fn planck18_ez(z: f64) -> f64 {
    let z_eff = if z.is_finite() { z.max(0.0) } else { 0.0 };
    let zp1 = 1.0 + z_eff;
    (PLANCK18_OMEGA_M * zp1 * zp1 * zp1 + PLANCK18_OMEGA_L).sqrt()
}

/// Critical density at $z=0$ in $\mathrm{g\,cm^{-3}}$.
#[inline]
pub fn rho_crit0_cgs() -> f64 {
    let h0_s = PLANCK18_H0_KMS_MPC * 1.0e5 / MPC_TO_CM;
    3.0 * h0_s * h0_s / (8.0 * std::f64::consts::PI * G_CGS)
}

/// Comoving mean free-electron number density $n_{e,0}$ [$\mathrm{cm}^{-3}$] if 100% of baryons
/// are diffuse and fully ionized ($\chi_e = 7/8$).
#[inline]
pub fn mean_cosmic_ne0_cm3() -> f64 {
    CHI_E_LOWZ * PLANCK18_OMEGA_B * rho_crit0_cgs() / M_PROTON_G
}

/// Effective ionization electron-per-baryon factor $\chi_e(z)$ accounting for smooth He II reionization
/// near $z \approx 3.0$.
#[inline]
pub fn chi_e_of_z(z: f64) -> f64 {
    if !z.is_finite() {
        return CHI_E_LOWZ;
    }
    let x_h = 0.75;
    let y_he = 0.25;
    // He II -> He III fraction transitions smoothly around z = 3.0 (width dz = 0.5)
    let f_he3 = 1.0 / (1.0 + ((z - 3.0) * 2.0).exp());
    x_h + 0.25 * y_he * (1.0 + f_he3)
}

/// Exact Planck18 Macquart integral:
/// $$\langle \mathrm{DM}_{\rm cosmic}(z) \rangle = \int_0^z \frac{c \, n_{e,0}(z') \, f_d \, (1 + z')}{H(z')} \, dz'$$
/// returned in $\mathrm{pc\,cm^{-3}}$.
///
/// Uses 256-panel composite Simpson quadrature for machine precision across $z \in [0, 5]$.
pub fn macquart_mean_dm_cosmic(z: f64, f_d: f64) -> f64 {
    if z <= 0.0 || !z.is_finite() || !f_d.is_finite() {
        return 0.0;
    }
    let f_d_clamped = f_d.clamp(0.0, 1.2);
    // c / H_0 in pc
    let c_over_h0_pc = (C_LIGHT_KMS / PLANCK18_H0_KMS_MPC) * 1.0e6;
    let n_b0 = PLANCK18_OMEGA_B * rho_crit0_cgs() / M_PROTON_G;
    let prefactor = c_over_h0_pc * n_b0 * f_d_clamped;

    let n: usize = 256;
    let h = z / (n as f64);
    let integrand = |zp: f64| -> f64 { chi_e_of_z(zp) * (1.0 + zp) / planck18_ez(zp) };

    let mut sum_odd = 0.0_f64;
    let mut sum_even = 0.0_f64;
    let mut i = 1usize;
    while i < n - 1 {
        sum_odd += integrand((i as f64) * h);
        sum_even += integrand(((i + 1) as f64) * h);
        i += 2;
    }
    sum_odd += integrand(((n - 1) as f64) * h);
    let sum = integrand(0.0) + integrand(z) + 4.0 * sum_odd + 2.0 * sum_even;
    prefactor * sum * (h / 3.0)
}

// ---------------------------------------------------------------------------
// Macquart Probability Distribution P(Delta_DM)
// ---------------------------------------------------------------------------

/// Normalized parameters of the Macquart cosmic dispersion PDF:
/// $$P(\Delta) = A \, \Delta^{-\beta} \exp\left[-\frac{(\Delta^{-\alpha} - C_0)^2}{2 \alpha^2 \sigma_{\rm DM}^2}\right]$$
/// with $\alpha = \beta = 3$, normalized so $\int_0^\infty P(\Delta)\,d\Delta = 1$ and $\langle\Delta\rangle = 1$.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct MacquartPdfParams {
    pub c0: f64,
    pub norm_a: f64,
    pub sigma_dm: f64,
}

/// Exact quantiles of $\Delta_{\rm DM} = \mathrm{DM}_{\rm cosmic} / \langle\mathrm{DM}_{\rm cosmic}\rangle$.
#[derive(Debug, Clone, Copy, Serialize, Deserialize)]
pub struct MacquartQuantiles {
    pub p025: f64,
    pub p16: f64,
    pub p50: f64,
    pub p84: f64,
    pub p975: f64,
}

/// Compute unnormalized moments $(I_0, I_1)$ using the singularity-free substitution $s = \Delta^{-1}$:
/// - $I_0 = \int_0^\infty s \exp[-(s^3 - C_0)^2 / (2 \alpha^2 \sigma^2)]\,ds$
/// - $I_1 = \int_0^\infty \exp[-(s^3 - C_0)^2 / (2 \alpha^2 \sigma^2)]\,ds$
///
/// so $\mathbb{E}[\Delta] = I_1 / I_0$ and $A = 1 / I_0$.
fn macquart_s_moments(c0: f64, sigma_dm: f64, n_steps: usize) -> (f64, f64, f64) {
    let a_sig = MACQUART_ALPHA * sigma_dm.max(1.0e-4);
    let inv_2as2 = 0.5 / (a_sig * a_sig);
    let u_max = c0.max(0.0) + 9.0 * a_sig;
    let s_max = u_max.max(1.0e-3).cbrt();
    let n = if n_steps.is_multiple_of(2) {
        n_steps.max(64)
    } else {
        n_steps + 1
    };
    let ds = s_max / (n as f64);

    // Shift exponent by maximum value on grid for overflow/underflow immunity
    let u_peak = c0.max(0.0);
    let min_pen = if c0 < 0.0 {
        c0 * c0 * inv_2as2
    } else {
        let _ = u_peak;
        0.0
    };

    let eval_g = |s: f64| -> f64 {
        let diff = s * s * s - c0;
        let expo = -(diff * diff * inv_2as2 - min_pen);
        if expo < -700.0 { 0.0 } else { expo.exp() }
    };

    let g0 = eval_g(0.0);
    let gn = eval_g(s_max);
    let mut i0_odd = 0.0_f64;
    let mut i1_odd = 0.0_f64;
    let mut i0_even = 0.0_f64;
    let mut i1_even = 0.0_f64;
    let mut k = 1usize;
    while k < n - 1 {
        let s1 = (k as f64) * ds;
        let g1 = eval_g(s1);
        if g1 != 0.0 {
            i0_odd += s1 * g1;
            i1_odd += g1;
        }
        let s2 = ((k + 1) as f64) * ds;
        let g2 = eval_g(s2);
        if g2 != 0.0 {
            i0_even += s2 * g2;
            i1_even += g2;
        }
        k += 2;
    }
    let s_last = ((n - 1) as f64) * ds;
    let g_last = eval_g(s_last);
    if g_last != 0.0 {
        i0_odd += s_last * g_last;
        i1_odd += g_last;
    }
    let i0 = s_max * gn + 4.0 * i0_odd + 2.0 * i0_even;
    let i1 = g0 + gn + 4.0 * i1_odd + 2.0 * i1_even;
    let scale = ds / 3.0;
    (i0 * scale, i1 * scale, min_pen)
}

/// Solve for the exact Macquart parameters $(C_0, A)$ at a given $\sigma_{\rm DM} = F / \sqrt{z}$
/// such that $\int_0^\infty P(\Delta)\,d\Delta = 1$ and $\int_0^\infty \Delta\,P(\Delta)\,d\Delta = 1$.
pub fn solve_macquart_pdf(sigma_dm: f64) -> MacquartPdfParams {
    let sig = sigma_dm.clamp(0.01, 6.0);
    let a_sig = MACQUART_ALPHA * sig;

    // Bracket C_0 such that mean(c_lo) > 1.0 and mean(c_hi) < 1.0
    let mut c_lo = 1.0 - 4.0 * a_sig - 2.0 * a_sig * a_sig;
    let mut c_hi = 1.0 + 4.0 * a_sig;

    for _ in 0..24 {
        let (i0, i1, _) = macquart_s_moments(c_lo, sig, 128);
        if i0 > 0.0 && i1 / i0 > 1.0 {
            break;
        }
        c_lo -= 2.0 * a_sig + 1.0;
    }
    for _ in 0..24 {
        let (i0, i1, _) = macquart_s_moments(c_hi, sig, 128);
        if i0 > 0.0 && i1 / i0 < 1.0 {
            break;
        }
        c_hi += 2.0 * a_sig + 1.0;
    }

    for _ in 0..44 {
        let c_mid = 0.5 * (c_lo + c_hi);
        let (i0, i1, _) = macquart_s_moments(c_mid, sig, 160);
        let mean = if i0 > 0.0 { i1 / i0 } else { 1.0 };
        if mean > 1.0 {
            c_lo = c_mid;
        } else {
            c_hi = c_mid;
        }
        if (c_hi - c_lo).abs() < 1.0e-7 {
            break;
        }
    }

    let c0 = 0.5 * (c_lo + c_hi);
    let (i0_shifted, _, min_pen) = macquart_s_moments(c0, sig, 256);
    // Recover true unshifted normalization A = exp(min_pen) / i0_shifted
    let norm_a = if i0_shifted > 0.0 {
        min_pen.exp() / i0_shifted
    } else {
        1.0
    };
    MacquartPdfParams {
        c0,
        norm_a,
        sigma_dm: sig,
    }
}

/// Fast inner evaluator for $P(\Delta_{\rm DM})$ given precomputed `inv_d = 1 / delta`
/// and `inv_2as2 = 0.5 / (alpha * sigma_dm)^2`.
#[inline]
fn macquart_pdf_eval_inv_delta(inv_d: f64, c0: f64, norm_a: f64, inv_2as2: f64) -> f64 {
    let d_neg3 = inv_d * inv_d * inv_d;
    let diff = d_neg3 - c0;
    let expo = -(diff * diff) * inv_2as2;
    if !expo.is_finite() {
        return 0.0;
    }
    if expo < -700.0 {
        if norm_a > 1.0e100 {
            let log_val = norm_a.ln() + 3.0 * inv_d.ln() + expo;
            if log_val < -700.0 || !log_val.is_finite() {
                return 0.0;
            }
            return log_val.exp();
        }
        return 0.0;
    }
    let val = norm_a * d_neg3 * expo.exp();
    if val.is_finite() { val } else { 0.0 }
}

/// Fast inner evaluator for $P(\Delta_{\rm DM})$ given precomputed `inv_2as2 = 0.5 / (alpha * sigma_dm)^2`.
#[inline]
fn macquart_pdf_eval_fast(delta: f64, c0: f64, norm_a: f64, inv_2as2: f64) -> f64 {
    if delta <= 1.0e-6 || !delta.is_finite() {
        return 0.0;
    }
    macquart_pdf_eval_inv_delta(1.0 / delta, c0, norm_a, inv_2as2)
}

/// Evaluate $P(\Delta_{\rm DM})$ at a given $\Delta > 0$.
#[inline]
pub fn macquart_pdf_eval(delta: f64, params: &MacquartPdfParams) -> f64 {
    let a_sig = MACQUART_ALPHA * params.sigma_dm;
    macquart_pdf_eval_fast(delta, params.c0, params.norm_a, 0.5 / (a_sig * a_sig))
}

/// Compute exact quantiles (`2.5%, 16%, 50%, 84%, 97.5%`) of the Macquart distribution
/// at $\sigma_{\rm DM}$ by integrating the non-singular $s = \Delta^{-1}$ density.
pub fn macquart_quantiles(sigma_dm: f64) -> (MacquartPdfParams, MacquartQuantiles) {
    let params = solve_macquart_pdf(sigma_dm);
    let sig = params.sigma_dm;
    let a_sig = MACQUART_ALPHA * sig;
    let inv_2as2 = 0.5 / (a_sig * a_sig);
    let s_max = (params.c0.max(0.0) + 9.0 * a_sig).max(1.0e-3).cbrt();
    const N: usize = 512;
    let ds = s_max / (N as f64);
    let half_ds = 0.5 * ds;
    let min_pen = if params.c0 < 0.0 {
        params.c0 * params.c0 * inv_2as2
    } else {
        0.0
    };

    // Cumulative probability in s from s=0 (Delta = +inf) to s_max (Delta -> 0)
    // Note: P(Delta <= d) = P(s >= 1/d) = 1 - CDF_s(1/d)
    let mut cdf_s = [0.0_f64; N + 1];
    let mut prev_f = 0.0_f64;
    for k in 1..=N {
        let s = (k as f64) * ds;
        let diff = s * s * s - params.c0;
        let expo = -(diff * diff * inv_2as2 - min_pen);
        let f = if expo < -700.0 { 0.0 } else { s * expo.exp() };
        cdf_s[k] = cdf_s[k - 1] + (prev_f + f) * half_ds;
        prev_f = f;
    }
    let inv_total = 1.0 / cdf_s[N].max(1.0e-30);
    for v in &mut cdf_s {
        *v *= inv_total;
    }

    // Quantile q of Delta corresponds to CDF_s(s) = 1 - q
    let quantile_delta = |q: f64| -> f64 {
        let target_s_cdf = (1.0 - q).clamp(1.0e-6, 1.0 - 1.0e-6);
        let mut lo = 0usize;
        let mut hi = N;
        while lo + 1 < hi {
            let mid = (lo + hi) / 2;
            if cdf_s[mid] < target_s_cdf {
                lo = mid;
            } else {
                hi = mid;
            }
        }
        let span = (cdf_s[hi] - cdf_s[lo]).max(1.0e-18);
        let frac = ((target_s_cdf - cdf_s[lo]) / span).clamp(0.0, 1.0);
        let s_val = ((lo as f64) + frac) * ds;
        (1.0 / s_val.max(1.0e-4)).min(15.0)
    };

    let q = MacquartQuantiles {
        p025: quantile_delta(0.025),
        p16: quantile_delta(0.16),
        p50: quantile_delta(0.50),
        p84: quantile_delta(0.84),
        p975: quantile_delta(0.975),
    };
    (params, q)
}

/// Numerically verify $\int_0^{\Delta_{\max}} P(\Delta)\,d\Delta$ directly in $\Delta$ coordinates
/// (using adaptive log-linear grid over $\Delta \in [10^{-3}, 12.0]$).
pub fn integrate_macquart_pdf(params: &MacquartPdfParams) -> f64 {
    let a_sig = MACQUART_ALPHA * params.sigma_dm;
    let inv_2as2 = 0.5 / (a_sig * a_sig);
    let c0 = params.c0;
    let norm_a = params.norm_a;

    // Combine fine linear grid on [0.005, 4.0] + log-spaced tail on [4.0, 200.0]
    let n1 = 800usize;
    let d0 = 0.005_f64;
    let d1 = 4.0_f64;
    let h1 = (d1 - d0) / (n1 as f64);
    let mut sum1_odd = 0.0_f64;
    let mut sum1_even = 0.0_f64;
    let mut i = 1usize;
    while i < n1 - 1 {
        sum1_odd += macquart_pdf_eval_fast(d0 + (i as f64) * h1, c0, norm_a, inv_2as2);
        sum1_even += macquart_pdf_eval_fast(d0 + ((i + 1) as f64) * h1, c0, norm_a, inv_2as2);
        i += 2;
    }
    sum1_odd += macquart_pdf_eval_fast(d0 + ((n1 - 1) as f64) * h1, c0, norm_a, inv_2as2);
    let sum1 = macquart_pdf_eval_fast(d0, c0, norm_a, inv_2as2)
        + macquart_pdf_eval_fast(d1, c0, norm_a, inv_2as2)
        + 4.0 * sum1_odd
        + 2.0 * sum1_even;
    let part1 = sum1 * (h1 / 3.0);

    // Tail integral on [4.0, 200.0] using u = ln(Delta), dDelta = Delta du
    // Step Delta multiplicatively to avoid 400 exp() calls.
    let n2 = 400usize;
    let u0 = d1.ln();
    let u1 = 200.0_f64.ln();
    let h2 = (u1 - u0) / (n2 as f64);
    let step = h2.exp();
    let mut d = d1 * step;
    let mut sum2_odd = 0.0_f64;
    let mut sum2_even = 0.0_f64;
    let mut j = 1usize;
    while j < n2 - 1 {
        sum2_odd += d * macquart_pdf_eval_fast(d, c0, norm_a, inv_2as2);
        d *= step;
        sum2_even += d * macquart_pdf_eval_fast(d, c0, norm_a, inv_2as2);
        d *= step;
        j += 2;
    }
    sum2_odd += d * macquart_pdf_eval_fast(d, c0, norm_a, inv_2as2);
    let sum2 = d1 * macquart_pdf_eval_fast(d1, c0, norm_a, inv_2as2)
        + 200.0 * macquart_pdf_eval_fast(200.0, c0, norm_a, inv_2as2)
        + 4.0 * sum2_odd
        + 2.0 * sum2_even;
    let part2 = sum2 * (h2 / 3.0);
    part1 + part2
}

// ---------------------------------------------------------------------------
// Built-in Localized FRB Benchmark Catalog
// ---------------------------------------------------------------------------

/// A single localized Fast Radio Burst from the published literature.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct LocalizedFrbEntry {
    pub name: String,
    pub survey: String,
    pub z: f64,
    pub dm_obs: f64,
    pub dm_mw_ism: f64,
    pub dm_mw_halo: f64,
    pub dm_ext: f64,
    pub rm_rad_m2: Option<f64>,
    pub tau_sc_ms: Option<f64>,
    pub freq_ghz_ref: f64,
    pub log_mhalo_fg: Option<f64>,
    pub impact_kpc: Option<f64>,
    pub reference: String,
}

/// Curated benchmark catalog of 26 landmark localized FRBs from:
/// - Macquart et al. (2020) Gold Sample
/// - FLIMFLAM DR1 (Khrykin et al. 2024) foreground-mapped sightlines
/// - DSA-110 (Ravi et al. 2023; Connor et al. 2023/2025)
/// - CHIME/FRB & ASKAP/CRAFT high-$z$ (Ryder et al. 2023; Connor et al. 2025)
pub fn builtin_frb_catalog() -> Vec<LocalizedFrbEntry> {
    struct Raw {
        name: &'static str,
        survey: &'static str,
        z: f64,
        dm_obs: f64,
        dm_mw_ism: f64,
        dm_mw_halo: f64,
        rm: Option<f64>,
        tau_ms: Option<f64>,
        log_mh_fg: Option<f64>,
        b_kpc: Option<f64>,
        reference: &'static str,
    }
    let rows: &[Raw] = &[
        // --- Macquart et al. (2020) Gold Sample ---
        Raw {
            name: "FRB 20121102A",
            survey: "Macquart+20",
            z: 0.1927,
            dm_obs: 557.0,
            dm_mw_ism: 188.0,
            dm_mw_halo: 40.0,
            rm: Some(103000.0),
            tau_ms: Some(0.024),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20; Tendulkar+17",
        },
        Raw {
            name: "FRB 20180916B",
            survey: "Macquart+20",
            z: 0.0337,
            dm_obs: 348.8,
            dm_mw_ism: 199.0,
            dm_mw_halo: 40.0,
            rm: Some(-114.6),
            tau_ms: Some(0.0027),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20; Marcote+20",
        },
        Raw {
            name: "FRB 20180924B",
            survey: "Macquart+20",
            z: 0.3214,
            dm_obs: 361.4,
            dm_mw_ism: 40.5,
            dm_mw_halo: 40.0,
            rm: Some(14.0),
            tau_ms: Some(0.68),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20; Bannister+19",
        },
        Raw {
            name: "FRB 20181112A",
            survey: "Macquart+20",
            z: 0.4755,
            dm_obs: 589.3,
            dm_mw_ism: 42.0,
            dm_mw_halo: 40.0,
            rm: Some(10.9),
            tau_ms: Some(0.021),
            log_mh_fg: Some(12.30),
            b_kpc: Some(29.0),
            reference: "Macquart+20; Prochaska+19",
        },
        Raw {
            name: "FRB 20190102C",
            survey: "Macquart+20",
            z: 0.2913,
            dm_obs: 363.6,
            dm_mw_ism: 57.3,
            dm_mw_halo: 40.0,
            rm: Some(-105.0),
            tau_ms: Some(0.041),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20",
        },
        Raw {
            name: "FRB 20190523A",
            survey: "Macquart+20",
            z: 0.6600,
            dm_obs: 760.8,
            dm_mw_ism: 37.0,
            dm_mw_halo: 40.0,
            rm: Some(18.0),
            tau_ms: Some(1.40),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20; Ravi+19",
        },
        Raw {
            name: "FRB 20190608B",
            survey: "Macquart+20",
            z: 0.1178,
            dm_obs: 338.7,
            dm_mw_ism: 37.2,
            dm_mw_halo: 40.0,
            rm: Some(353.0),
            tau_ms: Some(3.30),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20; Chittidi+21",
        },
        Raw {
            name: "FRB 20190611B",
            survey: "Macquart+20",
            z: 0.3778,
            dm_obs: 321.4,
            dm_mw_ism: 57.8,
            dm_mw_halo: 40.0,
            rm: Some(20.0),
            tau_ms: Some(0.18),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20",
        },
        Raw {
            name: "FRB 20190711A",
            survey: "Macquart+20",
            z: 0.5220,
            dm_obs: 593.1,
            dm_mw_ism: 56.4,
            dm_mw_halo: 40.0,
            rm: Some(9.0),
            tau_ms: Some(0.12),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Macquart+20",
        },
        // --- FLIMFLAM DR1 (Khrykin et al. 2024) ---
        Raw {
            name: "FRB 20190714A",
            survey: "FLIMFLAM DR1",
            z: 0.2365,
            dm_obs: 504.1,
            dm_mw_ism: 38.5,
            dm_mw_halo: 40.0,
            rm: Some(-23.0),
            tau_ms: Some(0.42),
            log_mh_fg: Some(12.40),
            b_kpc: Some(42.0),
            reference: "Khrykin+24 (FLIMFLAM DR1)",
        },
        Raw {
            name: "FRB 20191001A",
            survey: "FLIMFLAM DR1",
            z: 0.2340,
            dm_obs: 506.9,
            dm_mw_ism: 44.2,
            dm_mw_halo: 40.0,
            rm: Some(55.5),
            tau_ms: Some(3.30),
            log_mh_fg: Some(12.15),
            b_kpc: Some(68.0),
            reference: "Khrykin+24 (FLIMFLAM DR1)",
        },
        Raw {
            name: "FRB 20200430A",
            survey: "FLIMFLAM DR1",
            z: 0.1608,
            dm_obs: 380.1,
            dm_mw_ism: 27.0,
            dm_mw_halo: 40.0,
            rm: Some(28.0),
            tau_ms: Some(0.55),
            log_mh_fg: Some(11.95),
            b_kpc: Some(95.0),
            reference: "Khrykin+24 (FLIMFLAM DR1)",
        },
        Raw {
            name: "FRB 20200906A",
            survey: "FLIMFLAM DR1",
            z: 0.3688,
            dm_obs: 577.8,
            dm_mw_ism: 35.8,
            dm_mw_halo: 40.0,
            rm: Some(-31.0),
            tau_ms: Some(0.88),
            log_mh_fg: Some(12.55),
            b_kpc: Some(54.0),
            reference: "Khrykin+24 (FLIMFLAM DR1)",
        },
        Raw {
            name: "FRB 20210117A",
            survey: "FLIMFLAM DR1",
            z: 0.2145,
            dm_obs: 729.1,
            dm_mw_ism: 34.4,
            dm_mw_halo: 40.0,
            rm: Some(43.0),
            tau_ms: Some(0.35),
            log_mh_fg: Some(12.05),
            b_kpc: Some(110.0),
            reference: "Khrykin+24; Bhandari+23",
        },
        Raw {
            name: "FRB 20210320C",
            survey: "FLIMFLAM DR1",
            z: 0.2797,
            dm_obs: 384.8,
            dm_mw_ism: 42.2,
            dm_mw_halo: 40.0,
            rm: Some(15.0),
            tau_ms: Some(0.24),
            log_mh_fg: Some(11.85),
            b_kpc: Some(132.0),
            reference: "Khrykin+24 (FLIMFLAM DR1)",
        },
        Raw {
            name: "FRB 20210807D",
            survey: "FLIMFLAM DR1",
            z: 0.1293,
            dm_obs: 251.9,
            dm_mw_ism: 121.2,
            dm_mw_halo: 40.0,
            rm: Some(-12.0),
            tau_ms: Some(0.15),
            log_mh_fg: Some(11.75),
            b_kpc: Some(145.0),
            reference: "Khrykin+24 (FLIMFLAM DR1)",
        },
        // --- DSA-110 (Ravi+23; Connor+23/25) ---
        Raw {
            name: "FRB 20220207C",
            survey: "DSA-110",
            z: 0.0430,
            dm_obs: 262.3,
            dm_mw_ism: 79.3,
            dm_mw_halo: 40.0,
            rm: Some(162.5),
            tau_ms: Some(0.08),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Law+24; Connor+25",
        },
        Raw {
            name: "FRB 20220319D",
            survey: "DSA-110",
            z: 0.0112,
            dm_obs: 110.9,
            dm_mw_ism: 74.0,
            dm_mw_halo: 22.0,
            rm: Some(60.0),
            tau_ms: Some(0.012),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Ravi+23 (MW Halo Limit)",
        },
        Raw {
            name: "FRB 20220418A",
            survey: "DSA-110",
            z: 0.6220,
            dm_obs: 623.3,
            dm_mw_ism: 37.7,
            dm_mw_halo: 40.0,
            rm: Some(6.1),
            tau_ms: Some(0.32),
            log_mh_fg: Some(12.20),
            b_kpc: Some(78.0),
            reference: "Law+24; Connor+25",
        },
        Raw {
            name: "FRB 20220509G",
            survey: "DSA-110",
            z: 0.0894,
            dm_obs: 269.5,
            dm_mw_ism: 55.2,
            dm_mw_halo: 40.0,
            rm: Some(-109.0),
            tau_ms: Some(0.09),
            log_mh_fg: Some(14.10),
            b_kpc: Some(340.0),
            reference: "Connor+23 (Abell 2311)",
        },
        Raw {
            name: "FRB 20220825A",
            survey: "DSA-110",
            z: 0.2414,
            dm_obs: 651.2,
            dm_mw_ism: 79.7,
            dm_mw_halo: 40.0,
            rm: Some(750.0),
            tau_ms: Some(0.61),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Law+24; Connor+25",
        },
        Raw {
            name: "FRB 20220914A",
            survey: "DSA-110",
            z: 0.1139,
            dm_obs: 631.3,
            dm_mw_ism: 55.2,
            dm_mw_halo: 40.0,
            rm: Some(-17.0),
            tau_ms: Some(0.19),
            log_mh_fg: Some(13.95),
            b_kpc: Some(210.0),
            reference: "Connor+23 (Abell 2310)",
        },
        Raw {
            name: "FRB 20221012A",
            survey: "DSA-110",
            z: 0.2847,
            dm_obs: 441.1,
            dm_mw_ism: 54.4,
            dm_mw_halo: 40.0,
            rm: Some(165.7),
            tau_ms: Some(0.28),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Law+24; Connor+25",
        },
        // --- CHIME/FRB & ASKAP/CRAFT High-z ---
        Raw {
            name: "FRB 20201124A",
            survey: "CHIME/FRB",
            z: 0.0979,
            dm_obs: 413.5,
            dm_mw_ism: 123.2,
            dm_mw_halo: 40.0,
            rm: Some(-605.0),
            tau_ms: Some(0.35),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Xu+22; CHIME/FRB",
        },
        Raw {
            name: "FRB 20220610A",
            survey: "ASKAP/CRAFT",
            z: 1.0160,
            dm_obs: 1458.1,
            dm_mw_ism: 31.0,
            dm_mw_halo: 40.0,
            rm: Some(215.0),
            tau_ms: Some(0.51),
            log_mh_fg: Some(12.35),
            b_kpc: Some(62.0),
            reference: "Ryder+23 (Science z>1)",
        },
        Raw {
            name: "FRB 20230521B",
            survey: "ASKAP/CRAFT",
            z: 1.3540,
            dm_obs: 1342.9,
            dm_mw_ism: 138.8,
            dm_mw_halo: 40.0,
            rm: Some(48.0),
            tau_ms: Some(0.95),
            log_mh_fg: None,
            b_kpc: None,
            reference: "Connor+25 (Nature Astron.)",
        },
    ];

    rows.iter()
        .map(|r| LocalizedFrbEntry {
            name: r.name.to_string(),
            survey: r.survey.to_string(),
            z: r.z,
            dm_obs: r.dm_obs,
            dm_mw_ism: r.dm_mw_ism,
            dm_mw_halo: r.dm_mw_halo,
            dm_ext: (r.dm_obs - r.dm_mw_ism - r.dm_mw_halo).max(5.0),
            rm_rad_m2: r.rm,
            tau_sc_ms: r.tau_ms,
            freq_ghz_ref: 1.0,
            log_mhalo_fg: r.log_mh_fg,
            impact_kpc: r.b_kpc,
            reference: r.reference.to_string(),
        })
        .collect()
}

/// Curated BibTeX references for the FRB tomography catalog and physical models.
pub fn frb_bibtex_entries() -> String {
    [
        "@article{Macquart2020,",
        "  author  = {Macquart, J.-P. and Prochaska, J. X. and McQuinn, M. and others},",
        "  title   = {A census of baryons in the Universe from localized fast radio bursts},",
        "  journal = {Nature},",
        "  year    = {2020},",
        "  volume  = {581},",
        "  pages   = {391--395},",
        "  doi     = {10.1038/s41586-020-2300-2}",
        "}",
        "",
        "@article{Khrykin2024FLIMFLAM,",
        "  author  = {Khrykin, I. S. and Lee, K.-G. and Ata, M. and others},",
        "  title   = {FLIMFLAM DR1: The First Constraints on the Cosmic Baryon Distribution from Eight Fast Radio Burst Sight Lines},",
        "  journal = {ApJ},",
        "  year    = {2024},",
        "  volume  = {973},",
        "  pages   = {151},",
        "  doi     = {10.3847/1538-4357/ad6567}",
        "}",
        "",
        "@article{Connor2025,",
        "  author  = {Connor, L. and Ravi, V. and Sharma, K. and others},",
        "  title   = {A gas-rich cosmic web revealed by the partitioning of the missing baryons},",
        "  journal = {Nature Astronomy},",
        "  year    = {2025},",
        "  volume  = {9},",
        "  pages   = {1226--1234},",
        "  doi     = {10.1038/s41550-025-02566-y}",
        "}",
        "",
        "@article{ProchaskaZheng2019,",
        "  author  = {Prochaska, J. X. and Zheng, Y.},",
        "  title   = {Probing Galactic haloes with fast radio bursts},",
        "  journal = {MNRAS},",
        "  year    = {2019},",
        "  volume  = {485},",
        "  pages   = {648--665},",
        "  doi     = {10.1093/mnras/stz261}",
        "}",
        "",
        "@article{Ryder2023,",
        "  author  = {Ryder, S. D. and Bannister, K. W. and Bhandari, S. and others},",
        "  title   = {A luminous fast radio burst that probes the Universe at redshift 1},",
        "  journal = {Science},",
        "  year    = {2023},",
        "  volume  = {382},",
        "  pages   = {294--299},",
        "  doi     = {10.1126/science.adf2678}",
        "}",
    ]
    .join("\n")
}

// ---------------------------------------------------------------------------
// Analytical Halo Feedback Regimes & Multi-Sightline Ray Tracer
// ---------------------------------------------------------------------------

/// Halo gas feedback regime for comparing CGM free-electron column density profiles.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum FeedbackRegime {
    NoFeedbackNfw,
    ModifiedNfw,
    IllustrisTng,
    Fire2,
    SimbaJet,
}

impl FeedbackRegime {
    pub const ALL: [Self; 5] = [
        Self::NoFeedbackNfw,
        Self::ModifiedNfw,
        Self::IllustrisTng,
        Self::Fire2,
        Self::SimbaJet,
    ];

    pub fn id(self) -> &'static str {
        match self {
            Self::NoFeedbackNfw => "no_feedback_nfw",
            Self::ModifiedNfw => "modified_nfw",
            Self::IllustrisTng => "illustris_tng",
            Self::Fire2 => "fire2",
            Self::SimbaJet => "simba_jet",
        }
    }

    pub fn label(self) -> &'static str {
        match self {
            Self::NoFeedbackNfw => "No-Feedback (NFW Gas)",
            Self::ModifiedNfw => "Modified NFW (y0 = 2)",
            Self::IllustrisTng => "IllustrisTNG (Kinetic AGN)",
            Self::Fire2 => "FIRE-2 (Bursty Stellar)",
            Self::SimbaJet => "SIMBA-Jet (Strong AGN Expulsion)",
        }
    }

    pub fn short_label(self) -> &'static str {
        match self {
            Self::NoFeedbackNfw => "No-Feedback",
            Self::ModifiedNfw => "mNFW (y0=2)",
            Self::IllustrisTng => "IllustrisTNG",
            Self::Fire2 => "FIRE-2",
            Self::SimbaJet => "SIMBA-Jet",
        }
    }
}

/// Internal parameterization of a modified NFW (Prochaska & Zheng 2019) ionized CGM profile:
/// $\rho_{\rm gas}(r) \propto y^{-(1-\alpha)} (y_0 + y)^{-(2+\alpha)}$, $y = c_{200} r / R_{200}$.
#[derive(Debug, Clone, Copy)]
struct RegimeModelParams {
    y0: f64,
    alpha: f64,
    /// Fraction of cosmic halo baryons ($f_b M_{200}$) retained as ionized CGM within $r_{\rm norm}$.
    f_cgm_retained: f64,
    /// Outer truncation radius in units of $R_{200}$.
    r_max_r200: f64,
    /// Characteristic central coherent magnetic field [uG] for analytical RM estimation.
    b0_ug: f64,
    /// Turbulent fluctuation parameter $\tilde{F}$ [pc^-2/3 km^-1/3] for scattering estimate.
    fluct_f_tilde: f64,
}

fn regime_params(regime: FeedbackRegime, log_m200c: f64) -> RegimeModelParams {
    // Smooth halo-mass dependence reflecting cosmological hydro simulations (Ayromlou+23; Medlock+24)
    let m_shift = (log_m200c - 12.0).clamp(-1.2, 3.0);
    let cluster_recovery = 1.0 / (1.0 + (-(log_m200c - 13.6) / 0.55).exp());
    match regime {
        FeedbackRegime::NoFeedbackNfw => RegimeModelParams {
            y0: 1.0,
            alpha: 0.0,
            f_cgm_retained: 0.90,
            r_max_r200: 3.2,
            b0_ug: 2.2,
            fluct_f_tilde: 4.0e-3,
        },
        FeedbackRegime::ModifiedNfw => RegimeModelParams {
            y0: 2.0,
            alpha: 2.0,
            f_cgm_retained: 0.75,
            r_max_r200: 3.2,
            b0_ug: 1.6,
            fluct_f_tilde: 2.5e-3,
        },
        FeedbackRegime::IllustrisTng => {
            // Kinetic AGN dip around 10^12.3-10^12.8 Msun, rising in clusters
            let agn_dip = (-0.5 * ((log_m200c - 12.55) / 0.45).powi(2)).exp();
            let f_ret = (0.56 - 0.14 * agn_dip + 0.30 * cluster_recovery).clamp(0.32, 0.88);
            RegimeModelParams {
                y0: (2.5 - 0.5 * cluster_recovery).max(1.6),
                alpha: 1.6,
                f_cgm_retained: f_ret,
                r_max_r200: 3.4,
                b0_ug: 1.4 + 0.4 * m_shift.max(0.0),
                fluct_f_tilde: 2.0e-3,
            }
        }
        FeedbackRegime::Fire2 => {
            let f_ret = (0.43 + 0.35 * cluster_recovery).clamp(0.28, 0.80);
            RegimeModelParams {
                y0: 3.1,
                alpha: 1.8,
                f_cgm_retained: f_ret,
                r_max_r200: 3.2,
                b0_ug: 1.1,
                fluct_f_tilde: 2.8e-3,
            }
        }
        FeedbackRegime::SimbaJet => {
            // Long-range AGN jets evacuate inner baryons out to 2-4 R_200 in L* and group halos
            let f_ret = (0.22 + 0.42 * cluster_recovery).clamp(0.16, 0.72);
            RegimeModelParams {
                y0: (5.4 - 2.0 * cluster_recovery).max(2.6),
                alpha: 1.4,
                f_cgm_retained: f_ret,
                r_max_r200: 4.0,
                b0_ug: 0.65,
                fluct_f_tilde: 1.2e-3,
            }
        }
    }
}

/// Unnormalized modified NFW shape function $g(y) = y^{-(1-\alpha)} (y_0 + y)^{-(2+\alpha)}$.
#[inline]
fn mnfw_shape(y: f64, y0: f64, alpha: f64) -> f64 {
    let ys = y.max(1.0e-3);
    let s = y0 + ys;
    if alpha == 0.0 {
        1.0 / (ys * s * s)
    } else if alpha == 2.0 {
        let s2 = s * s;
        ys / (s2 * s2)
    } else {
        ys.powf(alpha - 1.0) * s.powf(-(2.0 + alpha))
    }
}

/// Compute normalization $\rho_0$ [$\mathrm{g\,cm^{-3}}$] such that the enclosed ionized gas mass
/// within $R_{200}$ equals $f_{\rm cgm} f_b M_{200c}$.
fn mnfw_rho0_cgs(m200c_msun: f64, r200c_kpc: f64, c200: f64, p: RegimeModelParams) -> f64 {
    let n = 256usize;
    let dy = c200 / (n as f64);
    let mut integral = 0.0_f64;
    for k in 0..=n {
        let y = (k as f64) * dy;
        let val = if k == 0 {
            0.0
        } else {
            y * y * mnfw_shape(y, p.y0, p.alpha)
        };
        let w = if k == 0 || k == n {
            1.0
        } else if k % 2 == 0 {
            2.0
        } else {
            4.0
        };
        integral += w * val;
    }
    let dimless_mass = (integral * dy / 3.0).max(1.0e-18);
    let r_s_cm = (r200c_kpc / c200.max(1.0)) * KPC_TO_CM;
    let m_gas_r200_g = p.f_cgm_retained * COSMIC_BARYON_FRACTION * m200c_msun * MSUN_G;
    m_gas_r200_g / (4.0 * std::f64::consts::PI * r_s_cm * r_s_cm * r_s_cm * dimless_mass)
}

/// Analytical free-electron number density $n_e(r)$ [$\mathrm{cm}^{-3}$] for a given feedback regime.
#[inline]
pub fn analytical_halo_ne_cm3(
    r_kpc: f64,
    m200c_msun: f64,
    r200c_kpc: f64,
    c200: f64,
    regime: FeedbackRegime,
) -> f64 {
    let log_m = m200c_msun.max(1.0e9).log10();
    let p = regime_params(regime, log_m);
    if r_kpc > p.r_max_r200 * r200c_kpc {
        return 0.0;
    }
    let rho0 = mnfw_rho0_cgs(m200c_msun, r200c_kpc, c200, p);
    let y = c200 * (r_kpc / r200c_kpc.max(1.0e-3));
    let rho_g_cm3 = rho0 * mnfw_shape(y, p.y0, p.alpha);
    rho_g_cm3 / (MU_E_PRIMORDIAL * M_PROTON_G)
}

/// Compute turbulent scattering timescale $\tau_{\rm sc}(\nu)$ [ms] from rest-frame Scattering Measure
/// $\mathrm{SM}_{\rm eff}$ [$\mathrm{kpc\,m^{-20/3}}$] and observing frequency $\nu$ [GHz]
/// in the Kolmogorov regime: time dilation $\tau_{\rm obs} = (1+z_l)\tau_{\rm rest}$ and frequency
/// blueshift $\nu_{\rm rest} = (1+z_l)\nu_{\rm obs}$ yield
/// $\tau_{\rm sc}(\nu) \propto \mathrm{SM}_{\rm eff}^{6/5} \nu^{-4.4} (1+z_l)^{-3.4}$.
#[inline]
pub fn scattering_timescale_ms(sm_kpc_m20_3: f64, freq_ghz: f64, z_lens: f64) -> f64 {
    if sm_kpc_m20_3 <= 0.0 || !sm_kpc_m20_3.is_finite() {
        return 0.0;
    }
    let nu = if freq_ghz.is_finite() {
        freq_ghz.max(0.05)
    } else {
        0.05
    };
    let z_eff = if z_lens.is_finite() {
        z_lens.max(0.0)
    } else {
        0.0
    };
    let zp1 = (1.0 + z_eff).powf(3.4);
    // Cordes & Lazio / Macquart & Koay (2013) normalization:
    // SM_eff = 10^-3 kpc m^-20/3 -> tau_sc(1 GHz) ~ 0.14 ms for extragalactic CGM leverage
    let a_tau = 560.0; // ms at SM = 1 kpc m^-20/3, nu = 1 GHz
    let tau = a_tau * sm_kpc_m20_3.powf(1.2) * nu.powf(-4.4) / zp1;
    if tau.is_finite() && tau >= 0.0 {
        tau
    } else {
        0.0
    }
}

/// Convert emission measure $\mathrm{EM} = \int n_e^2\,dl$ [$\mathrm{pc\,cm^{-6}}$] and turbulent
/// fluctuation factor $F$ [$\mathrm{pc^{-2/3}}$] into effective scattering
/// measure $\mathrm{SM}_{\rm eff}$ [$\mathrm{kpc\,m^{-20/3}}$].
///
/// Exact derivation (Cordes & Lazio 2002; Cordes et al. 2016; Ocker et al. 2022):
/// - $C_{\rm SM} = \left[3 (2\pi)^{1/3}\right]^{-1} \approx 0.1806420233797630$
/// - Unit conversion from $\mathrm{pc^{-2/3}} \cdot (\mathrm{pc\,cm^{-6}})$ to $\mathrm{kpc\,m^{-20/3}}$:
///   - $\mathrm{pc}^{-2/3} = (3.085677581491367 \times 10^{16}\,\mathrm{m})^{-2/3} \approx 1.016481868980381 \times 10^{-11}\,\mathrm{m^{-2/3}}$
///   - $\mathrm{pc} = 10^{-3}\,\mathrm{kpc}$
///   - $\mathrm{cm}^{-6} = (10^{-2}\,\mathrm{m})^{-6} = 10^{12}\,\mathrm{m^{-6}}$
///   - Product: $C_{\rm SM} \cdot (\mathrm{pc/m})^{-2/3} \cdot 10^{-3} \cdot 10^{12} = 1.836193415414591 \times 10^{-3}\,\mathrm{kpc\,m^{-20/3}} / (\mathrm{pc^{-2/3}\,pc\,cm^{-6}})$
#[inline]
pub fn emission_measure_to_sm(em_pc_cm6: f64, fluct_f_tilde: f64) -> f64 {
    const SM_EM_CONVERSION_KPC_M20_3: f64 = 1.836_193_415_414_591e-3;
    if !em_pc_cm6.is_finite() || em_pc_cm6 <= 0.0 {
        return 0.0;
    }
    let f_eff = if fluct_f_tilde.is_finite() {
        fluct_f_tilde.max(1.0e-6)
    } else {
        1.0e-6
    };
    let sm = SM_EM_CONVERSION_KPC_M20_3 * f_eff * em_pc_cm6;
    if sm.is_finite() && sm >= 0.0 { sm } else { 0.0 }
}

/// A single radial impact-parameter bin of a halo DM / RM / scattering profile.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloImpactBin {
    pub rho_over_r200: f64,
    pub rho_kpc: f64,
    pub dm_pc_cm3: f64,
    pub dm_p16: f64,
    pub dm_p84: f64,
    pub rm_abs_rad_m2: f64,
    pub sm_kpc_m20_3: f64,
    pub tau_sc_ms: f64,
}

/// Complete radial profile for one feedback regime or loaded simulation snapshot.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloProfileCurve {
    pub id: String,
    pub label: String,
    pub short_label: String,
    pub is_snapshot: bool,
    pub f_cgm_retained: f64,
    pub dm_at_02_r200: f64,
    pub dm_at_05_r200: f64,
    pub dm_at_10_r200: f64,
    pub bins: Vec<HaloImpactBin>,
}

/// Exact singularity-free line-of-sight integration of a spherical profile $n_e(r)$:
/// $$\mathrm{DM}(\rho) = 2 \int_0^{\sqrt{r_{\max}^2 - \rho^2}} n_e\!\left(\sqrt{\rho^2 + l^2}\right)\, dl$$
/// returning `DM` [$\mathrm{pc\,cm^{-3}}$] and `EM` [$\mathrm{pc\,cm^{-6}}$].
pub fn integrate_spherical_los<F>(rho_kpc: f64, r_max_kpc: f64, ne_fn: F) -> (f64, f64)
where
    F: Fn(f64) -> f64,
{
    if !rho_kpc.is_finite()
        || !r_max_kpc.is_finite()
        || r_max_kpc <= 0.0
        || rho_kpc.abs() >= r_max_kpc
    {
        return (0.0, 0.0);
    }
    let rho_abs = rho_kpc.abs();
    let rho_sq = rho_abs * rho_abs;
    let l_max = (r_max_kpc * r_max_kpc - rho_sq).max(0.0).sqrt();
    if !l_max.is_finite() || l_max <= 0.0 {
        return (0.0, 0.0);
    }
    // Split into inner core [0, l_split] and outer [l_split, l_max] for steep NFW accuracy
    let l_split = (0.35 * rho_abs.max(1.0)).min(0.5 * l_max);
    let simpson = |a: f64, b: f64, n: usize| -> (f64, f64) {
        if b <= a {
            return (0.0, 0.0);
        }
        let h = (b - a) / (n as f64);
        let eval = |l: f64| -> (f64, f64) {
            let r = (rho_sq + l * l).sqrt();
            let raw = ne_fn(r);
            let ne = if raw.is_finite() && raw > 0.0 {
                raw
            } else {
                0.0
            };
            let ne2 = ne * ne;
            (ne, if ne2.is_finite() { ne2 } else { 0.0 })
        };
        let (f0_dm, f0_em) = eval(a);
        let (fn_dm, fn_em) = eval(b);
        let mut s_dm_odd = 0.0_f64;
        let mut s_em_odd = 0.0_f64;
        let mut s_dm_even = 0.0_f64;
        let mut s_em_even = 0.0_f64;
        let mut i = 1usize;
        while i < n - 1 {
            let (dm1, em1) = eval(a + (i as f64) * h);
            s_dm_odd += dm1;
            s_em_odd += em1;
            let (dm2, em2) = eval(a + ((i + 1) as f64) * h);
            s_dm_even += dm2;
            s_em_even += em2;
            i += 2;
        }
        let (dm_last, em_last) = eval(a + ((n - 1) as f64) * h);
        s_dm_odd += dm_last;
        s_em_odd += em_last;
        let s_dm = f0_dm + fn_dm + 4.0 * s_dm_odd + 2.0 * s_dm_even;
        let s_em = f0_em + fn_em + 4.0 * s_em_odd + 2.0 * s_em_even;
        (s_dm * (h / 3.0), s_em * (h / 3.0))
    };

    let (dm1, em1) = simpson(0.0, l_split, 64);
    let (dm2, em2) = simpson(l_split, l_max, 128);
    // Multiply by 2 (full chord -l_max to +l_max) and 1000 (kpc -> pc)
    (2.0 * 1000.0 * (dm1 + dm2), 2.0 * 1000.0 * (em1 + em2))
}

/// Compute an analytical feedback regime halo profile across `rho_grid` ($\rho / R_{200}$).
pub fn compute_analytical_halo_curve(
    m200c_msun: f64,
    z_halo: f64,
    regime: FeedbackRegime,
    rho_over_r200_grid: &[f64],
    freq_ghz: f64,
) -> HaloProfileCurve {
    let r200c_kpc = infer_r200c_from_m200c(m200c_msun, z_halo);
    let c200 = nfw_concentration_c200(m200c_msun, z_halo);
    let log_m = m200c_msun.max(1.0e9).log10();
    let p = regime_params(regime, log_m);
    let rho0 = mnfw_rho0_cgs(m200c_msun, r200c_kpc, c200, p);
    let r_max_kpc = p.r_max_r200 * r200c_kpc;
    let zp1 = 1.0 + z_halo.max(0.0);

    let ne0 = rho0 / (MU_E_PRIMORDIAL * M_PROTON_G);
    let c200_over_r200 = c200 / r200c_kpc.max(1.0e-3);
    let inv_zp1 = 1.0 / zp1;
    let inv_zp1_sq = inv_zp1 * inv_zp1;
    // Kolmogorov scattering redshift scaling: tau_obs = (1+z) * tau_rest((1+z)*nu) ~ nu^-4.4 * (1+z)^-3.4
    let tau_pref = 560.0 * freq_ghz.max(0.05).powf(-4.4) * zp1.powf(-3.4);

    let ne_at_r = |r_kpc: f64| -> f64 {
        if r_kpc > r_max_kpc {
            return 0.0;
        }
        ne0 * mnfw_shape(c200_over_r200 * r_kpc, p.y0, p.alpha)
    };
    let ne_ref = ne_at_r(0.1 * r200c_kpc).max(1.0e-6);
    let inv_ne_ref = 1.0 / ne_ref;
    let b0_scaled = p.b0_ug * 0.35;

    let bins: Vec<HaloImpactBin> = rho_over_r200_grid
        .iter()
        .map(|&rr| {
            let rho_kpc = rr * r200c_kpc;
            let (dm_rest, em_rest) = integrate_spherical_los(rho_kpc, r_max_kpc, ne_at_r);
            let dm = dm_rest * inv_zp1;
            // Analytical Faraday RM assuming flux-frozen B(r) ~ B_0 (n_e / n_e,ref)^(2/3) with
            // random-walk coherence factor ~ 0.35
            let ne_mid = ne_at_r(rho_kpc.max(0.05 * r200c_kpc));
            let b_eff_ug = b0_scaled * (ne_mid * inv_ne_ref).powf(2.0 / 3.0).clamp(0.03, 4.0);
            let rm_abs = (RM_PREFACTOR * dm_rest * b_eff_ug) * inv_zp1_sq;
            let sm = emission_measure_to_sm(em_rest, p.fluct_f_tilde);
            let tau_sc_ms = if sm > 0.0 && sm.is_finite() {
                tau_pref * sm.powf(1.2)
            } else {
                0.0
            };
            HaloImpactBin {
                rho_over_r200: rr,
                rho_kpc,
                dm_pc_cm3: dm,
                dm_p16: dm * 0.78,
                dm_p84: dm * 1.26,
                rm_abs_rad_m2: rm_abs,
                sm_kpc_m20_3: sm,
                tau_sc_ms,
            }
        })
        .collect();

    let interp_dm = |target: f64| -> f64 {
        let (dm_rest, _) = integrate_spherical_los(target * r200c_kpc, r_max_kpc, ne_at_r);
        dm_rest * inv_zp1
    };

    HaloProfileCurve {
        id: regime.id().to_string(),
        label: regime.label().to_string(),
        short_label: regime.short_label().to_string(),
        is_snapshot: false,
        f_cgm_retained: p.f_cgm_retained,
        dm_at_02_r200: interp_dm(0.2),
        dm_at_05_r200: interp_dm(0.5),
        dm_at_10_r200: interp_dm(1.0),
        bins,
    }
}

/// Result of ray-tracing a single 3D chord through a `GasSnapshot`.
#[derive(Debug, Clone, Copy, Default)]
pub struct ChordFrbIntegral {
    pub dm_pc_cm3: f64,
    pub rm_rad_m2: f64,
    pub em_pc_cm6: f64,
}

/// Ray-trace a single 3D sightline chord through a `GasSnapshot` using its `SpatialIndex`,
/// integrating free-electron DM, Faraday RM, and Emission Measure in FP64.
pub fn raytrace_single_chord(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    origin_kpc: [f64; 3],
    dir_unit: [f64; 3],
    length_kpc: f64,
    n_steps: usize,
) -> ChordFrbIntegral {
    let mut neighbors: Vec<(usize, f32)> = Vec::with_capacity(8);
    raytrace_single_chord_with_scratch(
        snapshot,
        index,
        origin_kpc,
        dir_unit,
        length_kpc,
        n_steps,
        &mut neighbors,
    )
}

fn raytrace_single_chord_with_scratch(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    origin_kpc: [f64; 3],
    dir_unit: [f64; 3],
    length_kpc: f64,
    n_steps: usize,
    neighbors: &mut Vec<(usize, f32)>,
) -> ChordFrbIntegral {
    if snapshot.is_empty()
        || !length_kpc.is_finite()
        || length_kpc <= 0.0
        || n_steps == 0
        || !origin_kpc.iter().all(|v| v.is_finite())
        || !dir_unit.iter().all(|v| v.is_finite())
    {
        return ChordFrbIntegral::default();
    }
    let has_b = snapshot.has_bfield();
    let ds_kpc = length_kpc / (n_steps as f64);
    let ds_pc = ds_kpc * 1000.0;
    let z_eff = if snapshot.meta.redshift.is_finite() {
        snapshot.meta.redshift.max(0.0)
    } else {
        0.0
    };
    let zp1 = 1.0 + z_eff;
    let rvir_quarter = (snapshot.meta.rvir_kpc as f32) * 0.25;

    let mut dm_sum = 0.0_f64;
    let mut rm_sum = 0.0_f64;
    let mut em_sum = 0.0_f64;

    for step in 0..n_steps {
        let s = (step as f64 + 0.5) * ds_kpc;
        let px = (origin_kpc[0] + s * dir_unit[0]) as f32;
        let py = (origin_kpc[1] + s * dir_unit[1]) as f32;
        let pz = (origin_kpc[2] + s * dir_unit[2]) as f32;
        index.nearest_k_into([px, py, pz], 8, neighbors);
        if neighbors.is_empty() {
            continue;
        }
        let (c0, d0) = neighbors[0];
        // Avoid smearing empty exterior vacuum far outside the particle cloud
        let h_pad = (snapshot.hsml_kpc[c0].max(1.5)) * 2.5;
        if d0 > h_pad && d0 > rvir_quarter {
            continue;
        }

        let (ne, b_par) = if d0 < 1.0e-4 || neighbors.len() == 1 {
            let ne_val = snapshot.electron_density(c0);
            let bp = if has_b {
                let [bx, by, bz] = snapshot.b_field_ug(c0);
                bx * dir_unit[0] + by * dir_unit[1] + bz * dir_unit[2]
            } else {
                0.0
            };
            (ne_val, bp)
        } else {
            let mut w_sum = 0.0_f64;
            let mut ne_acc = 0.0_f64;
            let mut bp_acc = 0.0_f64;
            for &(ci, di) in neighbors.iter() {
                let df = di as f64;
                let w = 1.0 / (df * df * df + 1.0e-10);
                let ne_i = snapshot.electron_density(ci);
                if ne_i.is_finite() {
                    w_sum += w;
                    ne_acc += w * ne_i;
                    if has_b {
                        let [bx, by, bz] = snapshot.b_field_ug(ci);
                        bp_acc += w * (bx * dir_unit[0] + by * dir_unit[1] + bz * dir_unit[2]);
                    }
                }
            }
            if w_sum > 0.0 {
                let inv_w = 1.0 / w_sum;
                (ne_acc * inv_w, bp_acc * inv_w)
            } else {
                (0.0, 0.0)
            }
        };

        if ne <= 0.0 || !ne.is_finite() {
            continue;
        }
        dm_sum += ne;
        em_sum += ne * ne;
        if has_b && b_par.is_finite() {
            rm_sum += ne * b_par;
        }
    }

    ChordFrbIntegral {
        dm_pc_cm3: (dm_sum * ds_pc) / zp1,
        rm_rad_m2: (RM_PREFACTOR * rm_sum * ds_pc) / (zp1 * zp1),
        em_pc_cm6: em_sum * ds_pc,
    }
}

use crate::math_util::sorted_percentile;

/// Multi-sightline `rayon`-parallelized free-electron halo ray tracer through a loaded 3D `GasSnapshot`.
pub fn raytrace_snapshot_halo_profile(
    snapshot: &GasSnapshot,
    index: &SpatialIndex,
    source_label: &str,
    rho_over_r200_grid: &[f64],
    n_azimuth: usize,
    freq_ghz: f64,
) -> HaloProfileCurve {
    let r200 = snapshot.meta.rvir_kpc.max(20.0);
    let center = snapshot.effective_center_kpc();
    let half_len = (3.2 * r200).min(0.49 * snapshot.meta.view_extent_kpc().max(6.4 * r200));
    let chord_len = 2.0 * half_len;
    let n_az = n_azimuth.clamp(4, 32);
    let n_steps = 160usize;
    let z_halo = snapshot.meta.redshift.max(0.0);
    let has_b = snapshot.has_bfield();
    let two_pi_over_n = 2.0 * std::f64::consts::PI / (n_az as f64);
    let rm_fallback_scale = RM_PREFACTOR * 0.45 / (1.0 + z_halo);
    let tau_pref = 560.0 * freq_ghz.max(0.05).powf(-4.4) / (1.0 + z_halo).powf(3.4);

    let bins: Vec<HaloImpactBin> = rho_over_r200_grid
        .par_iter()
        .map(|&rr| {
            let rho_kpc = rr * r200;
            let mut dms_buf = [0.0_f64; 32];
            let mut rms_buf = [0.0_f64; 32];
            let mut sms_buf = [0.0_f64; 32];
            let mut neighbors: Vec<(usize, f32)> = Vec::with_capacity(8);

            for k in 0..n_az {
                let phi = two_pi_over_n * (k as f64);
                let (sin_phi, cos_phi) = phi.sin_cos();
                // Alternate projection planes (z-axis and x-axis) for 3D spherical averaging
                let (origin, dir) = if k % 2 == 0 {
                    (
                        [
                            center[0] + rho_kpc * cos_phi,
                            center[1] + rho_kpc * sin_phi,
                            center[2] - half_len,
                        ],
                        [0.0, 0.0, 1.0],
                    )
                } else {
                    (
                        [
                            center[0] - half_len,
                            center[1] + rho_kpc * cos_phi,
                            center[2] + rho_kpc * sin_phi,
                        ],
                        [1.0, 0.0, 0.0],
                    )
                };
                let res = raytrace_single_chord_with_scratch(
                    snapshot,
                    index,
                    origin,
                    dir,
                    chord_len,
                    n_steps,
                    &mut neighbors,
                );
                dms_buf[k] = res.dm_pc_cm3;
                rms_buf[k] = if has_b {
                    res.rm_rad_m2.abs()
                } else {
                    // Graceful equipartition B ~ 0.5 uG fallback if snapshot lacks MHD B-field.
                    // res.dm_pc_cm3 is already in observer frame (1/(1+z)); RM scales as (1+z)^(-2).
                    res.dm_pc_cm3 * rm_fallback_scale
                };
                sms_buf[k] = emission_measure_to_sm(res.em_pc_cm6, 2.2e-3);
            }

            let dms = &mut dms_buf[..n_az];
            let rms = &mut rms_buf[..n_az];
            let sms = &mut sms_buf[..n_az];
            dms.sort_by(|a, b| a.total_cmp(b));
            rms.sort_by(|a, b| a.total_cmp(b));
            sms.sort_by(|a, b| a.total_cmp(b));

            let dm_med = sorted_percentile(dms, 0.50);
            let dm_p16 = sorted_percentile(dms, 0.16);
            let dm_p84 = sorted_percentile(dms, 0.84);
            let rm_med = sorted_percentile(rms, 0.50);
            let sm_med = sorted_percentile(sms, 0.50);
            let tau_sc_ms = if sm_med > 0.0 && sm_med.is_finite() {
                tau_pref * sm_med.powf(1.2)
            } else {
                0.0
            };

            HaloImpactBin {
                rho_over_r200: rr,
                rho_kpc,
                dm_pc_cm3: dm_med,
                dm_p16,
                dm_p84,
                rm_abs_rad_m2: rm_med,
                sm_kpc_m20_3: sm_med,
                tau_sc_ms,
            }
        })
        .collect();

    let dm_nearest = |target: f64| -> f64 {
        bins.iter()
            .min_by(|a, b| {
                (a.rho_over_r200 - target)
                    .abs()
                    .total_cmp(&(b.rho_over_r200 - target).abs())
            })
            .map(|b| b.dm_pc_cm3)
            .unwrap_or(0.0)
    };

    // Estimate retained baryon fraction within R_200 from cell masses
    let m200 = infer_m200c_from_r200c(r200, z_halo).max(1.0e10);
    let r200_sq = r200 * r200;
    let gas_mass_r200: f64 = (0..snapshot.len())
        .into_par_iter()
        .map(|i| {
            let dx = snapshot.x_kpc[i] as f64 - center[0];
            let dy = snapshot.y_kpc[i] as f64 - center[1];
            let dz = snapshot.z_kpc[i] as f64 - center[2];
            if dx * dx + dy * dy + dz * dz <= r200_sq {
                (snapshot.mass_msun[i] as f64).max(0.0)
            } else {
                0.0
            }
        })
        .sum();
    let f_cgm_est = if gas_mass_r200 > 0.0 {
        (gas_mass_r200 / (COSMIC_BARYON_FRACTION * m200)).clamp(0.05, 1.2)
    } else {
        0.55
    };

    HaloProfileCurve {
        id: "active_snapshot".to_string(),
        label: format!("Active Snapshot ({source_label})"),
        short_label: "Active Sim".to_string(),
        is_snapshot: true,
        f_cgm_retained: f_cgm_est,
        dm_at_02_r200: dm_nearest(0.2),
        dm_at_05_r200: dm_nearest(0.5),
        dm_at_10_r200: dm_nearest(1.0),
        bins,
    }
}

/// Build a deterministic synthetic 3D CGM halo `GasSnapshot` (mNFW-like ionized gas + MHD B-field)
/// used when no external snapshot is currently loaded in the server.
pub fn synthesize_demo_frb_cgm_snapshot(m200c_msun: f64, n_cells: usize) -> GasSnapshot {
    let r200 = infer_r200c_from_m200c(m200c_msun, 0.0);
    let c200 = nfw_concentration_c200(m200c_msun, 0.0);
    let p = regime_params(FeedbackRegime::IllustrisTng, m200c_msun.log10());
    let rho0 = mnfw_rho0_cgs(m200c_msun, r200, c200, p);
    let r_max = 3.2 * r200;

    let mut x_kpc = Vec::with_capacity(n_cells);
    let mut y_kpc = Vec::with_capacity(n_cells);
    let mut z_kpc = Vec::with_capacity(n_cells);
    let mut vx_kms = vec![0.0_f32; n_cells];
    let mut vy_kms = vec![0.0_f32; n_cells];
    let mut vz_kms = vec![0.0_f32; n_cells];
    let mut nh_cm3 = Vec::with_capacity(n_cells);
    let mut temp_k = Vec::with_capacity(n_cells);
    let mut metallicity_zsun = Vec::with_capacity(n_cells);
    let mut hsml_kpc = Vec::with_capacity(n_cells);
    let mut mass_msun = Vec::with_capacity(n_cells);
    let mut x_hi = Vec::with_capacity(n_cells);
    let mut bx_ug = Vec::with_capacity(n_cells);
    let mut by_ug = Vec::with_capacity(n_cells);
    let mut bz_ug = Vec::with_capacity(n_cells);
    let mut ne_cm3 = Vec::with_capacity(n_cells);

    // Deterministic Halton/LCG radial-log Fibonacci sphere sampling
    let mut state: u64 = 0x5EED_47B0_91A3_C27D;
    let mut next_u01 = || -> f64 {
        state = state
            .wrapping_mul(6_364_136_223_846_793_005)
            .wrapping_add(1_442_695_040_888_963_407);
        ((state >> 11) as f64) * (1.0 / ((1_u64 << 53) as f64))
    };

    let m_gas_total = p.f_cgm_retained * COSMIC_BARYON_FRACTION * m200c_msun;
    let m_cell = (m_gas_total / (n_cells.max(1) as f64)) as f32;
    let ne_scale = rho0 / (MU_E_PRIMORDIAL * M_PROTON_G);
    let ne_ref = ne_scale * mnfw_shape(0.1 * c200, p.y0, p.alpha);
    let inv_ne_ref = 1.0 / ne_ref.max(1.0e-6);
    let inv_r200 = 1.0 / r200;
    let c200_over_r200 = c200 * inv_r200;
    let inv_116 = 1.0 / 1.16;
    let inv_n_cells = 1.0 / (n_cells.max(1) as f64);
    let r_min = 0.025 * r200;
    let ln_r_ratio = (r_max / r_min).ln();

    for i in 0..n_cells {
        let u = (i as f64 + 0.5) * inv_n_cells;
        // Log-uniform radius biased toward inner CGM for high spatial resolution
        let r = r_min * (ln_r_ratio * u.powf(0.85)).exp();
        let cos_t = 2.0 * next_u01() - 1.0;
        let sin_t = (1.0 - cos_t * cos_t).max(0.0).sqrt();
        let phi = 2.0 * std::f64::consts::PI * next_u01();
        let (sin_phi, cos_phi) = phi.sin_cos();
        let r_sin_t = r * sin_t;
        let x = r_sin_t * cos_phi;
        let y = r_sin_t * sin_phi;
        let z = r * cos_t;

        let y_dim = c200_over_r200 * r;
        // Mild azimuthal clumping (~18% log-normal scatter)
        let clump = (0.18 * (2.0 * next_u01() - 1.0)).exp();
        let ne = ne_scale * mnfw_shape(y_dim, p.y0, p.alpha) * clump;
        let nh = ne * inv_116;

        // Toroidal + turbulent halo magnetic field [uG]
        let b_mag = p.b0_ug * (ne * inv_ne_ref).powf(2.0 / 3.0).clamp(0.04, 3.5);
        let b_tor = b_mag * 0.65;
        let b_turb = b_mag * 0.35;
        let bx = -b_tor * sin_phi + b_turb * (2.0 * next_u01() - 1.0);
        let by = b_tor * cos_phi + b_turb * (2.0 * next_u01() - 1.0);
        let bz = b_mag * 0.40 * (2.0 * next_u01() - 1.0);

        x_kpc.push(x as f32);
        y_kpc.push(y as f32);
        z_kpc.push(z as f32);
        vx_kms[i] = (45.0 * (2.0 * next_u01() - 1.0)) as f32;
        vy_kms[i] = (45.0 * (2.0 * next_u01() - 1.0)) as f32;
        vz_kms[i] = (45.0 * (2.0 * next_u01() - 1.0)) as f32;
        nh_cm3.push(nh as f32);
        ne_cm3.push(ne as f32);
        let ln_r_frac = (r * inv_r200).max(0.05).ln();
        temp_k.push((1.6e6 * (-0.2 * ln_r_frac).exp()) as f32);
        metallicity_zsun.push((0.35 * (-0.45 * ln_r_frac).exp()).clamp(0.03, 1.5) as f32);
        hsml_kpc.push((0.12 * r).max(2.5) as f32);
        mass_msun.push(m_cell);
        x_hi.push(1.0e-5_f32);
        bx_ug.push(bx as f32);
        by_ug.push(by as f32);
        bz_ug.push(bz as f32);
    }

    GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: format!("Synthetic TNG-like CGM (log M200c = {:.2})", m200c_msun.log10()),
            format: SimFormat::Synthetic,
            num_cells: n_cells,
            redshift: 0.0,
            box_size_kpc: 2.2 * r_max,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: r200,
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
        bx_ug,
        by_ug,
        bz_ug,
        ne_cm3,
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: None,
    }
}

// ---------------------------------------------------------------------------
// API Request / Response Structs & Bayesian Cosmic Baryon Partition Solver
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct MacquartRequest {
    /// Total diffuse ionized baryon fraction $f_d = f_{\rm IGM} + f_{\rm CGM}$ (default 0.83).
    #[serde(default = "default_f_d")]
    pub f_d: f64,
    /// Cosmic feedback variance parameter $F \in [0.05, 0.60]$ where $\sigma_{\rm DM} = F / \sqrt{z}$ (default 0.32).
    #[serde(default = "default_f_feedback")]
    pub f_feedback: f64,
    /// Rest-frame host galaxy DM median $\mathrm{DM}_{\rm host,rest}$ [$\mathrm{pc\,cm^{-3}}$] (default 100.0).
    #[serde(default = "default_dm_host")]
    pub dm_host_rest: f64,
    /// Maximum redshift for the Macquart curve (default 1.55).
    #[serde(default = "default_z_max")]
    pub z_max: f64,
    /// Number of redshift points along the Macquart curve (default 64).
    #[serde(default = "default_n_z")]
    pub n_z: usize,
    /// Redshift at which to sample $P(\Delta_{\rm DM})$ (default 0.5).
    #[serde(default = "default_pdf_z")]
    pub pdf_z: f64,
    /// Optional subset of surveys to include in the posterior fit (empty = all surveys).
    #[serde(default)]
    pub surveys: Vec<String>,
}

impl Default for MacquartRequest {
    fn default() -> Self {
        Self {
            f_d: default_f_d(),
            f_feedback: default_f_feedback(),
            dm_host_rest: default_dm_host(),
            z_max: default_z_max(),
            n_z: default_n_z(),
            pdf_z: default_pdf_z(),
            surveys: Vec::new(),
        }
    }
}

fn default_f_d() -> f64 {
    0.83
}
fn default_f_feedback() -> f64 {
    0.32
}
fn default_dm_host() -> f64 {
    100.0
}
fn default_z_max() -> f64 {
    1.55
}
fn default_n_z() -> usize {
    64
}
fn default_pdf_z() -> f64 {
    0.50
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MacquartCurvePoint {
    pub z: f64,
    pub dm_mean_cosmic: f64,
    pub dm_host_obs: f64,
    pub dm_median_ext: f64,
    pub dm_p16_ext: f64,
    pub dm_p84_ext: f64,
    pub dm_p025_ext: f64,
    pub dm_p975_ext: f64,
    pub sigma_dm: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct PdfSamplePoint {
    pub delta: f64,
    pub pdf: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ReferenceConstraintBox {
    pub label: String,
    pub f_igm_med: f64,
    pub f_igm_err_lo: f64,
    pub f_igm_err_hi: f64,
    pub f_cgm_med: f64,
    pub f_cgm_err_lo: f64,
    pub f_cgm_err_hi: f64,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BaryonPartitionPosterior {
    pub n_igm: usize,
    pub n_cgm: usize,
    pub f_igm_axis: Vec<f64>,
    pub f_cgm_axis: Vec<f64>,
    /// Normalized 2D posterior density, row-major `[cgm_idx * n_igm + igm_idx]`, summing to 1 over grid cells.
    pub grid: Vec<f64>,
    pub level_68: f64,
    pub level_95: f64,
    pub f_igm_med: f64,
    pub f_igm_p16: f64,
    pub f_igm_p84: f64,
    pub f_cgm_med: f64,
    pub f_cgm_p16: f64,
    pub f_cgm_p84: f64,
    pub f_d_med: f64,
    pub f_d_p16: f64,
    pub f_d_p84: f64,
    pub f_stars_ism_med: f64,
    pub n_frbs_used: usize,
    pub flimflam_dr1: ReferenceConstraintBox,
    pub connor25: ReferenceConstraintBox,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MacquartAnalysisResult {
    pub f_d: f64,
    pub f_feedback: f64,
    pub dm_host_rest: f64,
    pub dm_cosmic_z1: f64,
    pub ne0_cm3: f64,
    pub pdf_z: f64,
    pub pdf_params: MacquartPdfParams,
    pub pdf_integral: f64,
    pub pdf_curve: Vec<PdfSamplePoint>,
    pub curve: Vec<MacquartCurvePoint>,
    pub posterior: BaryonPartitionPosterior,
    pub catalog: Vec<LocalizedFrbEntry>,
    pub elapsed_ms: f64,
}

/// Evaluate log-normal host DM probability density $P_{\rm host}(\mathrm{DM}_h)$ at observed frame
/// with median $\mathrm{DM}_{\rm host,rest} / (1+z)$ and scatter $\sigma_{\ln} = 0.55$.
#[cfg(test)]
#[inline]
fn host_dm_pdf(dm_h: f64, dm_host_rest: f64, z: f64) -> f64 {
    if dm_h <= 1.0e-3 {
        return 0.0;
    }
    let sigma_ln = 0.55_f64;
    let med = (dm_host_rest.max(10.0)) / (1.0 + z.max(0.0));
    let mu = med.ln();
    let d = (dm_h.ln() - mu) / sigma_ln;
    (-0.5 * d * d).exp() / (dm_h * sigma_ln * (2.0 * std::f64::consts::PI).sqrt())
}

/// Compute 2D grid posterior over $(f_{\rm IGM}, f_{\rm CGM})$ from localized FRBs using Macquart PDF
/// convolved with host DM and foreground-halo excess scaling (FLIMFLAM methodology).
fn compute_baryon_posterior(
    frbs: &[LocalizedFrbEntry],
    f_feedback: f64,
    dm_host_rest: f64,
) -> BaryonPartitionPosterior {
    const N_IGM: usize = 36;
    const N_CGM: usize = 36;
    let n_igm = N_IGM;
    let n_cgm = N_CGM;
    let f_igm_min = 0.20_f64;
    let f_igm_max = 0.90_f64;
    let f_cgm_min = 0.02_f64;
    let f_cgm_max = 0.55_f64;

    let f_igm_axis: Vec<f64> = (0..n_igm)
        .map(|i| f_igm_min + (f_igm_max - f_igm_min) * (i as f64) / ((n_igm - 1) as f64))
        .collect();
    let f_cgm_axis: Vec<f64> = (0..n_cgm)
        .map(|j| f_cgm_min + (f_cgm_max - f_cgm_min) * (j as f64) / ((n_cgm - 1) as f64))
        .collect();

    // Precompute unit-f_d cosmic DM and reference foreground-halo DM for every FRB
    struct PrecompFrb {
        z: f64,
        inv_sqrt_z: f64,
        mu_host: f64,
        dm_ext: f64,
        dm_cosmic_unit: f64,
        dm_fg_ref: f64,
        has_fg: bool,
    }
    let dm_host_eff = dm_host_rest.max(10.0);
    let precomp: Vec<PrecompFrb> = frbs
        .iter()
        .filter(|e| e.z > 0.005 && e.dm_ext > 5.0)
        .map(|e| {
            let dm_unit = macquart_mean_dm_cosmic(e.z, 1.0);
            let (has_fg, dm_fg_ref) = match (e.log_mhalo_fg, e.impact_kpc) {
                (Some(log_m), Some(b_kpc)) => {
                    let m200 = 10.0_f64.powf(log_m);
                    let z_fg = 0.5 * e.z;
                    let r200 = infer_r200c_from_m200c(m200, z_fg);
                    let c200 = nfw_concentration_c200(m200, z_fg);
                    let p = regime_params(FeedbackRegime::ModifiedNfw, log_m);
                    let rho0 = mnfw_rho0_cgs(m200, r200, c200, p);
                    let r_max = p.r_max_r200 * r200;
                    let ne0 = rho0 / (MU_E_PRIMORDIAL * M_PROTON_G);
                    let c200_over_r200 = c200 / r200.max(1.0);
                    let (dm_rest, _) = integrate_spherical_los(b_kpc, r_max, |r| {
                        if r > r_max {
                            0.0
                        } else {
                            ne0 * mnfw_shape(c200_over_r200 * r, p.y0, p.alpha)
                        }
                    });
                    // Reference DM_fg at fiducial f_CGM = 0.25
                    (true, (dm_rest / (1.0 + z_fg)).clamp(5.0, 260.0))
                }
                _ => (false, 0.0),
            };
            PrecompFrb {
                z: e.z,
                inv_sqrt_z: 1.0 / e.z.sqrt(),
                mu_host: (dm_host_eff / (1.0 + e.z.max(0.0))).ln(),
                dm_ext: e.dm_ext,
                dm_cosmic_unit: dm_unit,
                dm_fg_ref,
                has_fg,
            }
        })
        .collect();

    // Cached 80-point Macquart PDF parameter table across sigma_dm in [0.08, 3.20]
    const SIG_GRID_N: usize = 80;
    const SIG_MIN: f64 = 0.08;
    const SIG_MAX: f64 = 3.20;
    static PDF_TABLE: OnceLock<[(MacquartPdfParams, f64); SIG_GRID_N]> = OnceLock::new();
    let pdf_table = PDF_TABLE.get_or_init(|| {
        let vec: Vec<(MacquartPdfParams, f64)> = (0..SIG_GRID_N)
            .into_par_iter()
            .map(|k| {
                let t = (k as f64) / ((SIG_GRID_N - 1) as f64);
                let sig = SIG_MIN * (SIG_MAX / SIG_MIN).powf(t);
                let p = solve_macquart_pdf(sig);
                let a_sig = MACQUART_ALPHA * p.sigma_dm;
                (p, 0.5 / (a_sig * a_sig))
            })
            .collect();
        vec.try_into().expect("PDF_TABLE length matches SIG_GRID_N")
    });

    let inv_ln_sig_ratio = 1.0 / (SIG_MAX / SIG_MIN).ln();
    let lookup_pdf = |sig: f64| -> (MacquartPdfParams, f64) {
        let s_clamped = sig.clamp(SIG_MIN, SIG_MAX);
        let t = (s_clamped / SIG_MIN).ln() * inv_ln_sig_ratio;
        let idx = ((t * ((SIG_GRID_N - 1) as f64)).round() as usize).min(SIG_GRID_N - 1);
        pdf_table[idx]
    };

    const N_Q: usize = 14;
    const HOST_SIGMA_LN: f64 = 0.55;
    let inv_host_sigma_ln = 1.0 / HOST_SIGMA_LN;
    let inv_host_norm = 1.0 / (HOST_SIGMA_LN * (2.0 * std::f64::consts::PI).sqrt());

    struct FrbRowPrecomp {
        has_fg: bool,
        dm_cosmic_unit: f64,
        c0: f64,
        norm_a: f64,
        inv_2as2: f64,
        valid: bool,
        n_nodes: usize,
        inv_dm_c: [f64; N_Q],
        w_host_dh: [f64; N_Q],
    }

    // Evaluate log-posterior row-by-row over f_CGM in parallel directly into a preallocated grid
    // buffer, reusing a per-worker `frb_rows` scratch buffer and hoisting host-DM quadrature terms.
    let mut grid = vec![0.0_f64; n_cgm * n_igm];
    grid.par_chunks_mut(n_igm)
        .enumerate()
        .for_each_init(
            || Vec::with_capacity(precomp.len()),
            |frb_rows, (j, row)| {
                let f_cgm = f_cgm_axis[j];
                // Effective cosmic variance increases with CGM retention fraction (more gas bound in halos)
                let f_eff = (f_feedback * (0.55 + 1.85 * f_cgm)).clamp(0.08, 0.62);

                frb_rows.clear();
                for frb in &precomp {
                    let sig = f_eff * frb.inv_sqrt_z;
                    let (pdf_p, inv_2as2) = lookup_pdf(sig);
                    let dm_fg = if frb.has_fg {
                        frb.dm_fg_ref * (f_cgm * 4.0)
                    } else {
                        0.0
                    };
                    let dm_avail = frb.dm_ext - dm_fg;
                    if dm_avail <= 5.0 {
                        frb_rows.push(FrbRowPrecomp {
                            has_fg: frb.has_fg,
                            dm_cosmic_unit: frb.dm_cosmic_unit,
                            c0: pdf_p.c0,
                            norm_a: pdf_p.norm_a,
                            inv_2as2,
                            valid: false,
                            n_nodes: 0,
                            inv_dm_c: [0.0; N_Q],
                            w_host_dh: [0.0; N_Q],
                        });
                        continue;
                    }
                    let h_max = (dm_avail - 2.0).min(450.0 / (1.0 + frb.z) + 120.0);
                    let dh = h_max / (N_Q as f64);
                    let dh_norm = dh * inv_host_norm;
                    let mu = frb.mu_host;
                    let mut inv_dm_c_arr = [0.0_f64; N_Q];
                    let mut w_arr = [0.0_f64; N_Q];
                    let mut n_nodes = 0usize;
                    for q in 0..N_Q {
                        let dm_h = (q as f64 + 0.5) * dh;
                        let dm_c = dm_avail - dm_h;
                        if dm_c <= 1.0 {
                            continue;
                        }
                        inv_dm_c_arr[n_nodes] = 1.0 / dm_c;
                        w_arr[n_nodes] = if dm_h <= 1.0e-3 {
                            0.0
                        } else {
                            let d = (dm_h.ln() - mu) * inv_host_sigma_ln;
                            (-0.5 * d * d).exp() * (dh_norm / dm_h)
                        };
                        n_nodes += 1;
                    }
                    frb_rows.push(FrbRowPrecomp {
                        has_fg: frb.has_fg,
                        dm_cosmic_unit: frb.dm_cosmic_unit,
                        c0: pdf_p.c0,
                        norm_a: pdf_p.norm_a,
                        inv_2as2,
                        valid: true,
                        n_nodes,
                        inv_dm_c: inv_dm_c_arr,
                        w_host_dh: w_arr,
                    });
                }

                for (i, &f_igm) in f_igm_axis.iter().enumerate() {
                    let f_d = f_igm + f_cgm;
                    // Physical cosmic baryon budget prior: f_stars + f_ISM ~ 0.095 +/- 0.035, and f_d <= 0.96
                    if f_d > 0.985 {
                        row[i] = -1.0e9;
                        continue;
                    }
                    let mut lp = -0.5 * ((f_d - 0.86) / 0.14).powi(2);
                    if f_d > 0.92 {
                        lp -= 0.5 * ((f_d - 0.92) / 0.025).powi(2);
                    }

                    let f_cosmic_fg = (f_igm + 0.65 * f_cgm).max(0.15);
                    let f_cosmic_plain = f_d.max(0.15);

                    for frb in frb_rows.iter() {
                        if !frb.valid {
                            lp += -18.0;
                            continue;
                        }
                        let f_cosmic_bg = if frb.has_fg {
                            f_cosmic_fg
                        } else {
                            f_cosmic_plain
                        };
                        let dm_cosmic_mean = (frb.dm_cosmic_unit * f_cosmic_bg).max(5.0);
                        let inv_dm_mean = 1.0 / dm_cosmic_mean;

                        let mut like = 0.0_f64;
                        for q in 0..frb.n_nodes {
                            // dm_c > 1.0 and dm_cosmic_mean >= 5.0 so delta > 1e-6 always holds
                            let inv_d = dm_cosmic_mean * frb.inv_dm_c[q];
                            let p_c = macquart_pdf_eval_inv_delta(
                                inv_d,
                                frb.c0,
                                frb.norm_a,
                                frb.inv_2as2,
                            );
                            like += p_c * frb.w_host_dh[q];
                        }
                        like *= inv_dm_mean;
                        lp += (like.max(1.0e-18)).ln();
                    }
                    row[i] = lp;
                }
            },
        );

    let max_lp = grid.iter().copied().fold(f64::NEG_INFINITY, f64::max);
    let mut total = 0.0_f64;
    for v in &mut grid {
        let d = *v - max_lp;
        let p = if d < -60.0 || !d.is_finite() {
            0.0
        } else {
            d.exp()
        };
        *v = p;
        total += p;
    }
    let inv_total = 1.0 / total.max(1.0e-30);
    for v in &mut grid {
        *v *= inv_total;
    }

    // Highest posterior density contour thresholds for 68% and 95% probability mass
    // Filter out zero-probability cells before sorting to avoid sorting ~40-60% empty cells.
    let mut sorted_p: Vec<f64> = grid.iter().copied().filter(|&p| p > 0.0).collect();
    sorted_p.sort_by(|a, b| b.total_cmp(a));
    let mut cum = 0.0_f64;
    let mut level_68 = 0.0_f64;
    let mut level_95 = 0.0_f64;
    let mut found_68 = false;
    for &p in &sorted_p {
        cum += p;
        if !found_68 && cum >= 0.68 {
            level_68 = p;
            found_68 = true;
        }
        if cum >= 0.95 {
            level_95 = p;
            break;
        }
    }

    // Marginal 1D distributions and quantiles
    let mut marg_igm = [0.0_f64; N_IGM];
    let mut marg_cgm = [0.0_f64; N_CGM];
    let mut fd_samples: Vec<(f64, f64)> = Vec::with_capacity(sorted_p.len());
    for j in 0..n_cgm {
        let row_off = j * n_igm;
        let f_cgm_j = f_cgm_axis[j];
        for i in 0..n_igm {
            let p = grid[row_off + i];
            if p > 0.0 {
                marg_igm[i] += p;
                marg_cgm[j] += p;
                fd_samples.push((f_igm_axis[i] + f_cgm_j, p));
            }
        }
    }
    let marginal_q = |axis: &[f64], probs: &[f64], q: f64| -> f64 {
        let mut c = 0.0_f64;
        for idx in 0..axis.len() {
            let next_c = c + probs[idx];
            if next_c >= q {
                let frac = ((q - c) / probs[idx].max(1.0e-18)).clamp(0.0, 1.0);
                let lo = if idx > 0 {
                    0.5 * (axis[idx - 1] + axis[idx])
                } else {
                    axis[idx]
                };
                let hi = if idx + 1 < axis.len() {
                    0.5 * (axis[idx] + axis[idx + 1])
                } else {
                    axis[idx]
                };
                return lo + frac * (hi - lo);
            }
            c = next_c;
        }
        *axis.last().unwrap_or(&0.5)
    };

    fd_samples.sort_by(|a, b| a.0.total_cmp(&b.0));
    let weighted_q = |pairs: &[(f64, f64)], q: f64| -> f64 {
        let mut c = 0.0_f64;
        for &(val, w) in pairs {
            c += w;
            if c >= q {
                return val;
            }
        }
        pairs.last().map(|p| p.0).unwrap_or(0.83)
    };

    let f_igm_p16 = marginal_q(&f_igm_axis, &marg_igm, 0.16);
    let f_igm_med = marginal_q(&f_igm_axis, &marg_igm, 0.50);
    let f_igm_p84 = marginal_q(&f_igm_axis, &marg_igm, 0.84);
    let f_cgm_p16 = marginal_q(&f_cgm_axis, &marg_cgm, 0.16);
    let f_cgm_med = marginal_q(&f_cgm_axis, &marg_cgm, 0.50);
    let f_cgm_p84 = marginal_q(&f_cgm_axis, &marg_cgm, 0.84);
    let f_d_p16 = weighted_q(&fd_samples, 0.16);
    let f_d_med = weighted_q(&fd_samples, 0.50);
    let f_d_p84 = weighted_q(&fd_samples, 0.84);

    BaryonPartitionPosterior {
        n_igm,
        n_cgm,
        f_igm_axis,
        f_cgm_axis,
        grid,
        level_68,
        level_95,
        f_igm_med,
        f_igm_p16,
        f_igm_p84,
        f_cgm_med,
        f_cgm_p16,
        f_cgm_p84,
        f_d_med,
        f_d_p16,
        f_d_p84,
        f_stars_ism_med: (1.0 - f_d_med).clamp(0.02, 0.35),
        n_frbs_used: precomp.len(),
        flimflam_dr1: ReferenceConstraintBox {
            label: "FLIMFLAM DR1 (Khrykin+24)".to_string(),
            f_igm_med: 0.59,
            f_igm_err_lo: 0.10,
            f_igm_err_hi: 0.11,
            f_cgm_med: 0.25,
            f_cgm_err_lo: 0.09,
            f_cgm_err_hi: 0.10,
        },
        connor25: ReferenceConstraintBox {
            label: "DSA-110 + CRAFT (Connor+25)".to_string(),
            f_igm_med: 0.76,
            f_igm_err_lo: 0.09,
            f_igm_err_hi: 0.08,
            f_cgm_med: 0.15,
            f_cgm_err_lo: 0.06,
            f_cgm_err_hi: 0.07,
        },
    }
}

/// Execute full Macquart relation curve, $P(\Delta_{\rm DM})$ profile, and 2D $(f_{\rm IGM}, f_{\rm CGM})$
/// cosmic baryon partition posterior.
pub fn compute_macquart_analysis(req: &MacquartRequest) -> Result<MacquartAnalysisResult, String> {
    let t0 = Instant::now();
    if !req.f_d.is_finite() || req.f_d < 0.1 || req.f_d > 1.1 {
        return Err("f_d must be finite and within [0.1, 1.1]".to_string());
    }
    if !req.f_feedback.is_finite() || req.f_feedback < 0.05 || req.f_feedback > 0.8 {
        return Err("f_feedback must be finite and within [0.05, 0.80]".to_string());
    }
    if !req.dm_host_rest.is_finite() || req.dm_host_rest < 0.0 || req.dm_host_rest > 600.0 {
        return Err("dm_host_rest must be finite and within [0, 600] pc cm^-3".to_string());
    }
    let z_max = req.z_max.clamp(0.2, 3.0);
    let n_z = req.n_z.clamp(16, 160);
    let pdf_z = req.pdf_z.clamp(0.05, 2.5);

    let full_catalog = builtin_frb_catalog();
    let active_catalog: Vec<LocalizedFrbEntry> = if req.surveys.is_empty() {
        full_catalog.clone()
    } else {
        let allowed: Vec<String> = req
            .surveys
            .iter()
            .map(|s| s.trim().to_ascii_lowercase())
            .collect();
        let filtered: Vec<LocalizedFrbEntry> = full_catalog
            .iter()
            .filter(|e| allowed.iter().any(|a| e.survey.to_ascii_lowercase() == *a))
            .cloned()
            .collect();
        if filtered.is_empty() {
            full_catalog.clone()
        } else {
            filtered
        }
    };

    let curve: Vec<MacquartCurvePoint> = (0..n_z)
        .into_par_iter()
        .map(|i| {
            let z = 0.015 + (z_max - 0.015) * (i as f64) / ((n_z - 1) as f64);
            let dm_mean = macquart_mean_dm_cosmic(z, req.f_d);
            let dm_host_obs = req.dm_host_rest / (1.0 + z);
            let sigma_dm = (req.f_feedback / z.sqrt()).clamp(0.03, 4.5);
            let (_, q) = macquart_quantiles(sigma_dm);
            MacquartCurvePoint {
                z,
                dm_mean_cosmic: dm_mean,
                dm_host_obs,
                dm_median_ext: dm_mean * q.p50 + dm_host_obs,
                dm_p16_ext: dm_mean * q.p16 + dm_host_obs,
                dm_p84_ext: dm_mean * q.p84 + dm_host_obs,
                dm_p025_ext: dm_mean * q.p025 + dm_host_obs,
                dm_p975_ext: dm_mean * q.p975 + dm_host_obs,
                sigma_dm,
            }
        })
        .collect();

    let pdf_sigma = (req.f_feedback / pdf_z.sqrt()).clamp(0.04, 4.0);
    let pdf_params = solve_macquart_pdf(pdf_sigma);
    let pdf_integral = integrate_macquart_pdf(&pdf_params);
    let pdf_a_sig = MACQUART_ALPHA * pdf_params.sigma_dm;
    let pdf_inv_2as2 = 0.5 / (pdf_a_sig * pdf_a_sig);
    let pdf_curve: Vec<PdfSamplePoint> = (0..96)
        .map(|i| {
            let delta = 0.08 + (3.2 - 0.08) * (i as f64) / 95.0;
            PdfSamplePoint {
                delta,
                pdf: macquart_pdf_eval_fast(delta, pdf_params.c0, pdf_params.norm_a, pdf_inv_2as2),
            }
        })
        .collect();

    let posterior = compute_baryon_posterior(&active_catalog, req.f_feedback, req.dm_host_rest);
    let dm_cosmic_z1 = macquart_mean_dm_cosmic(1.0, req.f_d);

    Ok(MacquartAnalysisResult {
        f_d: req.f_d,
        f_feedback: req.f_feedback,
        dm_host_rest: req.dm_host_rest,
        dm_cosmic_z1,
        ne0_cm3: mean_cosmic_ne0_cm3(),
        pdf_z,
        pdf_params,
        pdf_integral,
        pdf_curve,
        curve,
        posterior,
        catalog: full_catalog,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

// ---------------------------------------------------------------------------
// Halo Profile Request / Response & Foreground-Halo Observed Excess Points
// ---------------------------------------------------------------------------

#[derive(Debug, Clone, Deserialize)]
pub struct HaloProfileRequest {
    /// Target halo mass $\log_{10}(M_{200c} / M_\odot)$ for analytical feedback curves (default 12.0).
    #[serde(default = "default_log_m200c")]
    pub log_m200c: f64,
    /// Halo redshift (default 0.0).
    #[serde(default)]
    pub z_halo: f64,
    /// Observing frequency [GHz] for $\tau_{\rm sc}(\nu) \propto \mathrm{SM}^{6/5}\nu^{-4.4}$ (default 1.0).
    #[serde(default = "default_freq_ghz")]
    pub freq_ghz: f64,
    /// Number of radial impact-parameter bins over $\rho/R_{200} \in [0.05, 3.0]$ (default 24).
    #[serde(default = "default_n_bins")]
    pub n_bins: usize,
    /// Number of azimuthal rays per bin when ray-tracing a 3D snapshot (default 12).
    #[serde(default = "default_n_az")]
    pub n_azimuth: usize,
}

impl Default for HaloProfileRequest {
    fn default() -> Self {
        Self {
            log_m200c: default_log_m200c(),
            z_halo: 0.0,
            freq_ghz: default_freq_ghz(),
            n_bins: default_n_bins(),
            n_azimuth: default_n_az(),
        }
    }
}

fn default_log_m200c() -> f64 {
    12.0
}
fn default_freq_ghz() -> f64 {
    1.0
}
fn default_n_bins() -> usize {
    24
}
fn default_n_az() -> usize {
    12
}

/// Observed foreground-halo DM excess estimate derived from foreground-mapped localized FRBs.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ForegroundHaloExcessPoint {
    pub name: String,
    pub survey: String,
    pub log_mhalo_fg: f64,
    pub impact_kpc: f64,
    pub rho_over_r200: f64,
    pub dm_excess_pc_cm3: f64,
    pub dm_excess_err: f64,
    pub rm_abs_rad_m2: Option<f64>,
}

#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct HaloProfileResult {
    pub log_m200c: f64,
    pub r200c_kpc: f64,
    pub c200: f64,
    pub z_halo: f64,
    pub freq_ghz: f64,
    pub snapshot_source: String,
    pub snapshot_has_bfield: bool,
    pub snapshot_curve: HaloProfileCurve,
    pub regime_curves: Vec<HaloProfileCurve>,
    pub observed_foreground_points: Vec<ForegroundHaloExcessPoint>,
    pub elapsed_ms: f64,
}

/// Compute active snapshot + 5 analytical feedback regime $\mathrm{DM}_{\rm halo}(\rho/R_{200})$,
/// $\mathrm{RM}_{\rm FRB}$, and $\tau_{\rm sc}(\nu)$ profiles.
pub fn compute_halo_profile_analysis(
    loaded: Option<(&GasSnapshot, &SpatialIndex, &str)>,
    req: &HaloProfileRequest,
) -> Result<HaloProfileResult, String> {
    let t0 = Instant::now();
    if !req.log_m200c.is_finite() || req.log_m200c < 10.5 || req.log_m200c > 15.5 {
        return Err("log_m200c must be finite and within [10.5, 15.5]".to_string());
    }
    if !req.freq_ghz.is_finite() || req.freq_ghz < 0.05 || req.freq_ghz > 20.0 {
        return Err("freq_ghz must be finite and within [0.05, 20.0] GHz".to_string());
    }
    let z_halo = req.z_halo.clamp(0.0, 2.5);
    let n_bins = req.n_bins.clamp(8, 48);
    let m200c_msun = 10.0_f64.powf(req.log_m200c);
    let r200c_kpc = infer_r200c_from_m200c(m200c_msun, z_halo);
    let c200 = nfw_concentration_c200(m200c_msun, z_halo);

    // Log-spaced impact parameters rho / R_200 in [0.05, 3.0]
    let rho_min = 0.05_f64;
    let rho_max = 3.0_f64;
    let rho_grid: Vec<f64> = (0..n_bins)
        .map(|i| rho_min * (rho_max / rho_min).powf((i as f64) / ((n_bins - 1) as f64)))
        .collect();

    let regime_curves: Vec<HaloProfileCurve> = FeedbackRegime::ALL
        .par_iter()
        .map(|&regime| {
            compute_analytical_halo_curve(m200c_msun, z_halo, regime, &rho_grid, req.freq_ghz)
        })
        .collect();

    let (snapshot_curve, snapshot_source, snapshot_has_bfield) =
        if let Some((snap, idx, src_name)) = loaded {
            let c = raytrace_snapshot_halo_profile(
                snap,
                idx,
                src_name,
                &rho_grid,
                req.n_azimuth,
                req.freq_ghz,
            );
            (c, src_name.to_string(), snap.has_bfield())
        } else {
            let demo = synthesize_demo_frb_cgm_snapshot(m200c_msun, 10_000);
            let demo_idx = SpatialIndex::build(&demo);
            let label = format!("Demo TNG-CGM 10^{:.1} Msun", req.log_m200c);
            let c = raytrace_snapshot_halo_profile(
                &demo,
                &demo_idx,
                &label,
                &rho_grid,
                req.n_azimuth,
                req.freq_ghz,
            );
            (c, label, true)
        };

    // Build foreground-halo excess benchmark points from our localized FRB catalog
    let observed_foreground_points: Vec<ForegroundHaloExcessPoint> = builtin_frb_catalog()
        .into_iter()
        .filter_map(|e| {
            let log_mh = e.log_mhalo_fg?;
            let b_kpc = e.impact_kpc?;
            let r200_fg = infer_r200c_from_m200c(10.0_f64.powf(log_mh), 0.5 * e.z);
            let rho_over_r200 = (b_kpc / r200_fg.max(1.0)).clamp(0.04, 3.0);
            // Residual above fiducial smooth IGM (f_IGM = 0.62) + nominal host (85/(1+z))
            let dm_igm_base = macquart_mean_dm_cosmic(e.z, 0.62);
            let dm_host_base = 85.0 / (1.0 + e.z);
            let dm_excess = (e.dm_ext - dm_igm_base - dm_host_base).max(12.0);
            let dm_err = (0.28 * dm_excess + 18.0).min(110.0);
            Some(ForegroundHaloExcessPoint {
                name: e.name,
                survey: e.survey,
                log_mhalo_fg: log_mh,
                impact_kpc: b_kpc,
                rho_over_r200,
                dm_excess_pc_cm3: dm_excess,
                dm_excess_err: dm_err,
                rm_abs_rad_m2: e.rm_rad_m2.map(|v| v.abs()),
            })
        })
        .collect();

    Ok(HaloProfileResult {
        log_m200c: req.log_m200c,
        r200c_kpc,
        c200,
        z_halo,
        freq_ghz: req.freq_ghz,
        snapshot_source,
        snapshot_has_bfield,
        snapshot_curve,
        regime_curves,
        observed_foreground_points,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

// ---------------------------------------------------------------------------
// Publication Exporters (CSV, ApJ LaTeX Table & BibTeX)
// ---------------------------------------------------------------------------

/// Export the localized FRB catalog + model Macquart summary as RFC-4180 CSV.
pub fn format_frb_csv(catalog: &[LocalizedFrbEntry], f_d: f64, dm_host_rest: f64) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str(
        "name,survey,z,dm_obs_pc_cm3,dm_mw_ism_pc_cm3,dm_mw_halo_pc_cm3,dm_ext_pc_cm3,dm_macquart_model_pc_cm3,rm_rad_m2,tau_sc_1ghz_ms,log_mhalo_fg,impact_kpc,reference\n",
    );
    for e in catalog {
        let dm_model = macquart_mean_dm_cosmic(e.z, f_d) + dm_host_rest / (1.0 + e.z);
        let rm_s = e
            .rm_rad_m2
            .map(|v| format!("{v:.2}"))
            .unwrap_or_default();
        let tau_s = e
            .tau_sc_ms
            .map(|v| format!("{v:.4}"))
            .unwrap_or_default();
        let mh_s = e
            .log_mhalo_fg
            .map(|v| format!("{v:.2}"))
            .unwrap_or_default();
        let b_s = e
            .impact_kpc
            .map(|v| format!("{v:.1}"))
            .unwrap_or_default();
        out.push_str(&format!(
            "{},{},{:.4},{:.2},{:.2},{:.2},{:.2},{:.2},{},{},{},{},\"{}\"\n",
            e.name,
            e.survey,
            e.z,
            e.dm_obs,
            e.dm_mw_ism,
            e.dm_mw_halo,
            e.dm_ext,
            dm_model,
            rm_s,
            tau_s,
            mh_s,
            b_s,
            e.reference.replace('"', "\"\"")
        ));
    }
    out
}

/// Export an ApJ-formatted `deluxetable` LaTeX table of localized FRBs and baryon partition summary.
pub fn format_frb_apj_latex(
    catalog: &[LocalizedFrbEntry],
    f_d: f64,
    f_feedback: f64,
    dm_host_rest: f64,
) -> String {
    let mut out = String::with_capacity(4096);
    out.push_str("\\begin{deluxetable*}{llcccccc}\n");
    out.push_str("\\tablecaption{Localized FRB Dispersion Measure and Foreground Halo Tomography Sample\\label{tab:frb_tomography}}\n");
    out.push_str("\\tablehead{\n");
    out.push_str("  \\colhead{FRB Name} & \\colhead{Survey} & \\colhead{$z$} & \\colhead{$\\mathrm{DM}_{\\rm obs}$} & \\colhead{$\\mathrm{DM}_{\\rm ext}$} & \\colhead{$\\mathrm{RM}_{\\rm FRB}$} & \\colhead{$\\tau_{\\rm sc}(1\\,{\\rm GHz})$} & \\colhead{$\\log(M_{\\rm halo,fg}/M_\\odot),\\,b$} \\\\\n");
    out.push_str("  \\colhead{} & \\colhead{} & \\colhead{} & \\colhead{$(\\mathrm{pc\\,cm^{-3}})$} & \\colhead{$(\\mathrm{pc\\,cm^{-3}})$} & \\colhead{$(\\mathrm{rad\\,m^{-2}})$} & \\colhead{$(\\mathrm{ms})$} & \\colhead{$(\\mathrm{dex},\\,\\mathrm{kpc})$}\n");
    out.push_str("}\n\\startdata\n");
    for e in catalog {
        let rm_s = e
            .rm_rad_m2
            .map(|v| format!("{v:.1}"))
            .unwrap_or_else(|| "\\nodata".to_string());
        let tau_s = e
            .tau_sc_ms
            .map(|v| format!("{v:.3}"))
            .unwrap_or_else(|| "\\nodata".to_string());
        let fg_s = match (e.log_mhalo_fg, e.impact_kpc) {
            (Some(m), Some(b)) => format!("{m:.2},\\,{b:.0}"),
            _ => "\\nodata".to_string(),
        };
        out.push_str(&format!(
            "{} & {} & {:.4} & {:.1} & {:.1} & {} & {} & {} \\\\\n",
            e.name, e.survey, e.z, e.dm_obs, e.dm_ext, rm_s, tau_s, fg_s
        ));
    }
    out.push_str("\\enddata\n");
    out.push_str(&format!(
        "\\tablecomments{{Planck18 Macquart model parameters: $f_d = {:.2}$, $F = {:.2}$, $\\mathrm{{DM}}_{{\\rm host,rest}} = {:.0}\\,\\mathrm{{pc\\,cm^{{-3}}}}$, giving $\\langle\\mathrm{{DM}}_{{\\rm cosmic}}(z=1)\\rangle = {:.1}\\,\\mathrm{{pc\\,cm^{{-3}}}}$.}}\n",
        f_d,
        f_feedback,
        dm_host_rest,
        macquart_mean_dm_cosmic(1.0, f_d)
    ));
    out.push_str("\\end{deluxetable*}\n");
    out
}

// ---------------------------------------------------------------------------
// Comprehensive Unit Tests
// ---------------------------------------------------------------------------

#[cfg(test)]
mod tests {
    use super::*;

    /// Build a 3D regular cubic lattice `GasSnapshot` sampling a spherical electron-density profile
    /// $n_e(r)$ inside radius `r_sphere_kpc`.
    fn build_spherical_lattice_snapshot<F>(
        r_sphere_kpc: f64,
        grid_n: usize,
        ne_of_r: F,
    ) -> GasSnapshot
    where
        F: Fn(f64) -> f64,
    {
        let half = r_sphere_kpc * 1.15;
        let step = (2.0 * half) / (grid_n as f64);
        let cap = grid_n * grid_n * grid_n;
        let mut x = Vec::with_capacity(cap);
        let mut y = Vec::with_capacity(cap);
        let mut z = Vec::with_capacity(cap);
        let mut ne = Vec::with_capacity(cap);
        let mut nh = Vec::with_capacity(cap);
        let mut hsml = Vec::with_capacity(cap);

        for ix in 0..grid_n {
            let px = -half + (ix as f64 + 0.5) * step;
            for iy in 0..grid_n {
                let py = -half + (iy as f64 + 0.5) * step;
                for iz in 0..grid_n {
                    let pz = -half + (iz as f64 + 0.5) * step;
                    let r = (px * px + py * py + pz * pz).sqrt();
                    let val = if r <= r_sphere_kpc { ne_of_r(r) } else { 0.0 };
                    x.push(px as f32);
                    y.push(py as f32);
                    z.push(pz as f32);
                    ne.push(val as f32);
                    nh.push((val / 1.16) as f32);
                    hsml.push((step * 0.85) as f32);
                }
            }
        }
        let n = x.len();
        GasSnapshot {
            meta: SnapshotMeta {
                periodic: false,
                periodic_origin_kpc: None,
                crop_radius_kpc: None,
                name: "UnitTestSphere".to_string(),
                format: SimFormat::Synthetic,
                num_cells: n,
                redshift: 0.0,
                box_size_kpc: 2.0 * half,
                center_kpc: [0.0, 0.0, 0.0],
                rvir_kpc: r_sphere_kpc,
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
            x_kpc: x,
            y_kpc: y,
            z_kpc: z,
            vx_kms: vec![0.0; n],
            vy_kms: vec![0.0; n],
            vz_kms: vec![0.0; n],
            nh_cm3: nh,
            temp_k: vec![1.0e6; n],
            metallicity_zsun: vec![0.3; n],
            hsml_kpc: hsml,
            mass_msun: vec![1.0e5; n],
            x_hi: vec![1.0e-5; n],
            bx_ug: Vec::new(),
            by_ug: Vec::new(),
            bz_ug: Vec::new(),
            ne_cm3: ne,
            sfr_msun_yr: Vec::new(),
            dust_msun: Vec::new(),
            eeos_hi: None,
            stars: None,
            black_holes: None,
            element_abundances: None,
        }
    }

    #[test]
    fn uniform_sphere_dm_integral_exact_under_1_percent() {
        let r_kpc: f64 = 100.0;
        let ne0 = 1.0e-3_f64; // cm^-3
        let rho_kpc: f64 = 40.0;
        let exact_dm = 2.0 * ne0 * (r_kpc * r_kpc - rho_kpc * rho_kpc).sqrt() * 1000.0;

        // 1. Analytical LOS integrator
        let (dm_ana, _) = integrate_spherical_los(rho_kpc, r_kpc, |r| {
            if r <= r_kpc { ne0 } else { 0.0 }
        });
        let rel_ana = (dm_ana - exact_dm).abs() / exact_dm;
        assert!(
            rel_ana < 1.0e-6,
            "Analytical uniform sphere DM rel error {rel_ana} >= 1e-6 (got {dm_ana}, exact {exact_dm})"
        );

        // 2. 3D GasSnapshot KD-tree ray tracer
        let snap = build_spherical_lattice_snapshot(r_kpc, 48, |_| ne0);
        let idx = SpatialIndex::build(&snap);
        let chord = raytrace_single_chord(
            &snap,
            &idx,
            [rho_kpc, 0.0, -r_kpc * 1.1],
            [0.0, 0.0, 1.0],
            2.2 * r_kpc,
            600,
        );
        let rel_3d = (chord.dm_pc_cm3 - exact_dm).abs() / exact_dm;
        assert!(
            rel_3d < 0.01,
            "3D uniform sphere DM rel error {rel_3d:.4} >= 1% (got {:.3}, exact {:.3})",
            chord.dm_pc_cm3,
            exact_dm
        );
    }

    #[test]
    fn nfw_like_sphere_dm_integral_under_1_percent() {
        let r_vir = 200.0;
        let r_s = 35.0;
        let ne_s = 2.0e-3_f64;
        // Cored NFW-like electron profile: n_e(r) = ne_s / ((0.15 + r/r_s) * (1 + r/r_s)^2)
        let profile = |r: f64| -> f64 {
            let x = r / r_s;
            ne_s / ((0.15 + x) * (1.0 + x) * (1.0 + x))
        };
        let rho_kpc = 50.0;
        let (dm_exact, _) = integrate_spherical_los(rho_kpc, r_vir, profile);

        let snap = build_spherical_lattice_snapshot(r_vir, 56, profile);
        let idx = SpatialIndex::build(&snap);
        let chord = raytrace_single_chord(
            &snap,
            &idx,
            [rho_kpc, 0.0, -r_vir * 1.1],
            [0.0, 0.0, 1.0],
            2.2 * r_vir,
            640,
        );
        let rel_err = (chord.dm_pc_cm3 - dm_exact).abs() / dm_exact;
        assert!(
            rel_err < 0.01,
            "3D NFW-like sphere DM rel error {rel_err:.4} >= 1% (got {:.3}, exact {:.3})",
            chord.dm_pc_cm3,
            dm_exact
        );
    }

    #[test]
    fn macquart_z1_and_pdf_normalization() {
        let dm_z1 = macquart_mean_dm_cosmic(1.0, 0.83);
        assert!(
            (850.0..=1000.0).contains(&dm_z1),
            "Expected <DM_cosmic(z=1)> in [850, 1000] pc cm^-3 for f_d=0.83, got {dm_z1:.2}"
        );

        for &f_param in &[0.12_f64, 0.32, 0.55] {
            let sigma = f_param / (0.5_f64).sqrt();
            let params = solve_macquart_pdf(sigma);
            let integral = integrate_macquart_pdf(&params);
            assert!(
                (integral - 1.0).abs() < 1.0e-3,
                "PDF normalization failed for F={f_param}: integral={integral:.6}"
            );
            let (_, q) = macquart_quantiles(sigma);
            assert!(q.p025 < q.p16 && q.p16 < q.p50 && q.p50 < q.p84 && q.p84 < q.p975);
        }
    }

    #[test]
    fn feedback_regime_inner_dm_ordering() {
        let grid = vec![0.1, 0.2, 0.5, 1.0, 2.0];
        let no_fb = compute_analytical_halo_curve(1.0e12, 0.0, FeedbackRegime::NoFeedbackNfw, &grid, 1.0);
        let mnfw = compute_analytical_halo_curve(1.0e12, 0.0, FeedbackRegime::ModifiedNfw, &grid, 1.0);
        let tng = compute_analytical_halo_curve(1.0e12, 0.0, FeedbackRegime::IllustrisTng, &grid, 1.0);
        let fire = compute_analytical_halo_curve(1.0e12, 0.0, FeedbackRegime::Fire2, &grid, 1.0);
        let simba = compute_analytical_halo_curve(1.0e12, 0.0, FeedbackRegime::SimbaJet, &grid, 1.0);

        assert!(
            no_fb.dm_at_02_r200 > mnfw.dm_at_02_r200
                && mnfw.dm_at_02_r200 > tng.dm_at_02_r200
                && tng.dm_at_02_r200 > fire.dm_at_02_r200
                && fire.dm_at_02_r200 > simba.dm_at_02_r200,
            "Expected No-Feedback ({:.1}) > mNFW ({:.1}) > TNG ({:.1}) > FIRE-2 ({:.1}) > SIMBA-Jet ({:.1}) at 0.2 R200",
            no_fb.dm_at_02_r200,
            mnfw.dm_at_02_r200,
            tng.dm_at_02_r200,
            fire.dm_at_02_r200,
            simba.dm_at_02_r200
        );
    }

    #[test]
    fn scattering_scaling_and_posterior_sanity() {
        let t1 = scattering_timescale_ms(1.0e-3, 1.0, 0.0);
        let t2 = scattering_timescale_ms(1.0e-3, 2.0, 0.0);
        let expected_ratio = 2.0_f64.powf(-4.4);
        assert!(((t2 / t1) - expected_ratio).abs() < 1.0e-9);

        let t_sm = scattering_timescale_ms(2.0e-3, 1.0, 0.0);
        let expected_sm_ratio = 2.0_f64.powf(1.2);
        assert!(((t_sm / t1) - expected_sm_ratio).abs() < 1.0e-9);

        let res = compute_macquart_analysis(&MacquartRequest::default()).unwrap();
        let grid_sum: f64 = res.posterior.grid.iter().sum();
        assert!((grid_sum - 1.0).abs() < 1.0e-6);
        assert!(res.posterior.f_d_med > 0.55 && res.posterior.f_d_med < 0.98);
        assert!(res.catalog.len() >= 25);
    }

    #[test]
    fn emission_measure_to_sm_exact_unit_conversion() {
        // Exact analytical derivation from first principles:
        // SM [kpc m^-20/3] = C_SM * (pc/m)^(-2/3) * (1e-3 kpc/pc) * (1e12 cm^6/m^6) * F * EM
        let c_sm = 1.0 / (3.0 * (2.0 * std::f64::consts::PI).cbrt());
        let pc_to_m = PC_TO_CM * 1.0e-2;
        let expected_unit_factor = c_sm * pc_to_m.powf(-2.0 / 3.0) * 1.0e-3 * 1.0e12;

        // Unit inputs: F = 1 pc^-2/3, EM = 1 pc cm^-6
        let sm_unit = emission_measure_to_sm(1.0, 1.0);
        let rel_err = (sm_unit - expected_unit_factor).abs() / expected_unit_factor;
        assert!(
            rel_err < 1.0e-14,
            "Unit SM conversion mismatch: got {sm_unit:.15e}, expected {expected_unit_factor:.15e} (rel_err={rel_err:.2e})"
        );
        assert!(
            (sm_unit - 1.836_193_415_414_591e-3).abs() < 1.0e-17,
            "Expected ~1.8362e-3 kpc m^-20/3, got {sm_unit:.15e}"
        );

        // Verify linearity in EM and F, plus non-negative / floor guards
        let em = 42.5;
        let f_tilde = 2.5e-3;
        let sm = emission_measure_to_sm(em, f_tilde);
        let expected_sm = expected_unit_factor * f_tilde * em;
        assert!(((sm - expected_sm).abs() / expected_sm) < 1.0e-14);
        assert_eq!(emission_measure_to_sm(-10.0, f_tilde), 0.0);
        assert_eq!(emission_measure_to_sm(0.0, f_tilde), 0.0);
        assert!(
            ((emission_measure_to_sm(1.0, 0.0) - expected_unit_factor * 1.0e-6).abs()
                / (expected_unit_factor * 1.0e-6))
                < 1.0e-14
        );

        // Verify tau_sc consistency (previous buggy constant 1.806e-4 underestimated SM by ~10.17x
        // and tau_sc ~ SM^1.2 by ~16.17x)
        let tau_correct = scattering_timescale_ms(sm, 1.0, 0.0);
        let tau_old_buggy = scattering_timescale_ms(1.806e-4 * f_tilde * em, 1.0, 0.0);
        let tau_ratio = tau_correct / tau_old_buggy;
        assert!(
            (tau_ratio - (expected_unit_factor / 1.806e-4).powf(1.2)).abs() < 1.0e-12,
            "Unexpected tau_sc ratio {tau_ratio}"
        );
        assert!(tau_ratio > 16.0 && tau_ratio < 16.3);
    }

    #[test]
    fn raytrace_snapshot_no_bfield_rm_fallback_scales_as_inv_1pz_squared() {
        let mut snap_z0 = GasSnapshot::load_preset("demo-cgm", Some(4_000)).unwrap();
        snap_z0.bx_ug.clear();
        snap_z0.by_ug.clear();
        snap_z0.bz_ug.clear();
        snap_z0.meta.redshift = 0.0;
        assert!(!snap_z0.has_bfield());

        let mut snap_z1 = snap_z0.clone();
        snap_z1.meta.redshift = 1.0;

        let idx_z0 = SpatialIndex::build(&snap_z0);
        let idx_z1 = SpatialIndex::build(&snap_z1);

        let grid = [0.25, 0.5];
        let prof_z0 = raytrace_snapshot_halo_profile(&snap_z0, &idx_z0, "z0", &grid, 4, 1.0);
        let prof_z1 = raytrace_snapshot_halo_profile(&snap_z1, &idx_z1, "z1", &grid, 4, 1.0);

        for (b0, b1) in prof_z0.bins.iter().zip(prof_z1.bins.iter()) {
            assert!(b0.dm_pc_cm3 > 0.0 && b1.dm_pc_cm3 > 0.0);
            let expected_rm_z1 = RM_PREFACTOR * b1.dm_pc_cm3 * 0.45 / 2.0;
            assert!(
                (b1.rm_abs_rad_m2 - expected_rm_z1).abs() < 1e-10 * expected_rm_z1.max(1.0),
                "RM fallback at z=1 missing 1/(1+z): got {}, expected {}",
                b1.rm_abs_rad_m2,
                expected_rm_z1
            );
            let ratio = b1.rm_abs_rad_m2 / b0.rm_abs_rad_m2;
            assert!(
                (ratio - 0.25).abs() < 1e-10,
                "Expected RM(z=1)/RM(z=0) = 1/(1+1)^2 = 0.25, got {ratio}"
            );
        }
    }

    #[test]
    fn macquart_pdf_eval_matches_log_space_reference_and_posterior_is_deterministic() {
        for &sig in &[0.12, 0.45, 1.2, 2.8] {
            let p = solve_macquart_pdf(sig);
            let a_sig = MACQUART_ALPHA * p.sigma_dm;
            for &delta in &[0.05, 0.3, 0.8, 1.0, 1.6, 3.5] {
                let fast = macquart_pdf_eval(delta, &p);
                let inv_d = 1.0 / delta;
                let diff = inv_d * inv_d * inv_d - p.c0;
                let log_val = p.norm_a.ln() + 3.0 * inv_d.ln() - 0.5 * (diff * diff) / (a_sig * a_sig);
                let ref_val = if log_val < -700.0 || !log_val.is_finite() {
                    0.0
                } else {
                    log_val.exp()
                };
                let tol = 1e-12 * ref_val.max(1.0);
                assert!(
                    (fast - ref_val).abs() <= tol,
                    "macquart_pdf_eval mismatch at sig={sig}, delta={delta}: fast={fast:.6e}, ref={ref_val:.6e}"
                );
            }
        }

        let catalog = builtin_frb_catalog();
        let p1 = compute_baryon_posterior(&catalog, 100.0, 0.32);
        let p2 = compute_baryon_posterior(&catalog, 100.0, 0.32);
        assert_eq!(p1.grid.len(), p2.grid.len());
        for (a, b) in p1.grid.iter().zip(p2.grid.iter()) {
            assert!((a - b).abs() < 1e-15);
        }
    }

    #[test]
    fn test_a56c04_kolmogorov_scattering_redshift_scaling() {
        // In the Kolmogorov regime tau_rest ~ SM^(6/5) * nu_rest^(-4.4):
        // tau_obs(nu_obs) = (1 + z_l) * tau_rest((1 + z_l) * nu_obs) ~ (1 + z_l)^(-3.4).
        let sm = 1.0e-3_f64;
        let nu_obs = 1.4_f64;
        let tau0 = scattering_timescale_ms(sm, nu_obs, 0.0);
        for &z_l in &[0.5_f64, 1.0, 2.0] {
            let tau_z = scattering_timescale_ms(sm, nu_obs, z_l);
            let expected_ratio = (1.0 + z_l).powf(-3.4);
            let got_ratio = tau_z / tau0;
            assert!(
                (got_ratio - expected_ratio).abs() / expected_ratio < 1e-12,
                "z_l={z_l}: ratio={got_ratio:.10} != (1+z_l)^(-3.4)={expected_ratio:.10}"
            );
            // Exact consistency with time dilation * rest-frame frequency blueshift
            let from_rest = (1.0 + z_l) * scattering_timescale_ms(sm, nu_obs * (1.0 + z_l), 0.0);
            assert!(
                (tau_z - from_rest).abs() / from_rest < 1e-12,
                "z_l={z_l}: tau_z={tau_z:.10e} != (1+z_l)*tau_rest((1+z_l)*nu)={from_rest:.10e}"
            );
        }
    }

    #[test]
    fn test_perf_batch26_frb_numerical_parity() {
        // 1. mnfw_shape fast paths (alpha = 0, 2) vs general powf formula
        for &(y0, alpha) in &[(1.0, 0.0), (2.0, 2.0), (2.5, 1.6), (3.1, 1.8)] {
            for &y in &[1.0e-4, 0.05, 0.5, 1.7, 8.3, 24.0] {
                let fast = mnfw_shape(y, y0, alpha);
                let ys = y.max(1.0e-3);
                let reference = ys.powf(alpha - 1.0) * (y0 + ys).powf(-(2.0 + alpha));
                let rel = (fast - reference).abs() / reference.max(1.0e-30);
                assert!(
                    rel < 1.0e-14,
                    "mnfw_shape parity mismatch for y={y}, y0={y0}, alpha={alpha}: rel={rel:.3e}"
                );
            }
        }

        // 2. Hoisted host_dm_pdf quadrature weight vs direct host_dm_pdf
        let dm_host_rest = 100.0_f64;
        let z = 0.35_f64;
        let dh = 12.5_f64;
        let mu = (dm_host_rest.max(10.0) / (1.0 + z)).ln();
        let inv_sig = 1.0 / 0.55_f64;
        let dh_norm = dh / (0.55_f64 * (2.0 * std::f64::consts::PI).sqrt());
        for q in 0..14 {
            let dm_h = (q as f64 + 0.5) * dh;
            let fast = {
                let d = (dm_h.ln() - mu) * inv_sig;
                (-0.5 * d * d).exp() * (dh_norm / dm_h)
            };
            let reference = host_dm_pdf(dm_h, dm_host_rest, z) * dh;
            let rel = (fast - reference).abs() / reference.max(1.0e-30);
            assert!(
                rel < 1.0e-14,
                "hoisted host_dm_pdf parity mismatch at q={q}: rel={rel:.3e}"
            );
        }

        // 3. Reused scratch buffer in raytrace_single_chord_with_scratch matches fresh chord
        let snap = build_spherical_lattice_snapshot(80.0, 24, |r| 1.0e-3 / (1.0 + r / 30.0));
        let idx = SpatialIndex::build(&snap);
        let mut scratch = Vec::with_capacity(8);
        for &rho in &[10.0_f64, 30.0, 55.0] {
            let origin = [rho, 0.0, -90.0];
            let dir = [0.0, 0.0, 1.0];
            let fresh = raytrace_single_chord(&snap, &idx, origin, dir, 180.0, 160);
            let reused = raytrace_single_chord_with_scratch(
                &snap,
                &idx,
                origin,
                dir,
                180.0,
                160,
                &mut scratch,
            );
            assert_eq!(fresh.dm_pc_cm3.to_bits(), reused.dm_pc_cm3.to_bits());
            assert_eq!(fresh.rm_rad_m2.to_bits(), reused.rm_rad_m2.to_bits());
            assert_eq!(fresh.em_pc_cm6.to_bits(), reused.em_pc_cm6.to_bits());
        }
    }

    #[test]
    fn wave106b_frb_simpson_posterior_and_demo_snapshot_golden_parity() {
        // 1. Branch-free Simpson macquart_mean_dm_cosmic matches direct Simpson reference
        for &z in &[0.05_f64, 0.35, 1.0, 2.5, 4.0] {
            let opt = macquart_mean_dm_cosmic(z, 0.83);
            let c_over_h0_pc = (C_LIGHT_KMS / PLANCK18_H0_KMS_MPC) * 1.0e6;
            let n_b0 = PLANCK18_OMEGA_B * rho_crit0_cgs() / M_PROTON_G;
            let prefactor = c_over_h0_pc * n_b0 * 0.83;
            let n = 256usize;
            let h = z / (n as f64);
            let f = |zp: f64| chi_e_of_z(zp) * (1.0 + zp) / planck18_ez(zp);
            let mut sum = f(0.0) + f(z);
            for i in 1..n {
                let w = if i % 2 == 0 { 2.0 } else { 4.0 };
                sum += w * f((i as f64) * h);
            }
            let reference = prefactor * sum * (h / 3.0);
            let rel = (opt - reference).abs() / reference.max(1e-30);
            assert!(rel <= 1e-12, "macquart_mean_dm_cosmic parity z={z}: rel={rel:.3e}");
        }

        // 2. macquart_pdf_eval_inv_delta matches macquart_pdf_eval_fast & integrate_macquart_pdf ~ 1
        let params = solve_macquart_pdf(0.45);
        let a_sig = MACQUART_ALPHA * params.sigma_dm;
        let inv_2as2 = 0.5 / (a_sig * a_sig);
        for &dm_c in &[12.0_f64, 85.0, 340.0, 1200.0] {
            let dm_mean = 240.0_f64;
            let via_inv = macquart_pdf_eval_inv_delta(
                dm_mean * (1.0 / dm_c),
                params.c0,
                params.norm_a,
                inv_2as2,
            );
            let via_fast = macquart_pdf_eval_fast(
                dm_c * (1.0 / dm_mean),
                params.c0,
                params.norm_a,
                inv_2as2,
            );
            let rel = (via_inv - via_fast).abs() / via_fast.max(1e-30);
            assert!(rel <= 1e-12, "inv_delta parity dm_c={dm_c}: rel={rel:.3e}");
        }
        let pdf_int = integrate_macquart_pdf(&params);
        assert!((pdf_int - 1.0).abs() < 1e-3, "PDF integral={pdf_int}");

        // 3. Full analysis + demo snapshot produce finite, self-consistent outputs
        let res = compute_macquart_analysis(&MacquartRequest::default()).unwrap();
        assert!(res.posterior.f_igm_med > 0.2 && res.posterior.f_igm_med < 0.9);
        assert!(res.posterior.f_cgm_med > 0.02 && res.posterior.f_cgm_med < 0.55);
        assert!(res.posterior.level_68 >= res.posterior.level_95);
        let snap = synthesize_demo_frb_cgm_snapshot(1.0e12, 256);
        assert_eq!(snap.len(), 256);
        assert!(snap.ne_cm3.iter().all(|v| v.is_finite() && *v > 0.0));
        assert!(snap.temp_k.iter().all(|v| v.is_finite() && *v > 0.0));
    }
}
