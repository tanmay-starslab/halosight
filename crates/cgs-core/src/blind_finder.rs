//! Wave 54A — Automated Blind Absorption-Line Finder, Doublet Identifier &
//! BIC Multi-Component Voigt Fitter (`VPFIT` / `linetools` Style).
//!
//! 100% pure Rust, zero C dependencies (`rayon`-parallelized), reusing exact
//! atomic transition metadata and SIMD Faddeeva Voigt evaluation from
//! [`crate::voigt`] and [`crate::voigt_fit`]:
//!
//! 1. **Iterative Sigma-Clipped Chebyshev Continuum Estimator** (`estimate_continuum`):
//!    Asymmetric iterative sigma-clipping (clipping absorption dips below $-2\sigma$
//!    and cosmic rays above $+3.5\sigma$) with formal covariance continuum uncertainty.
//! 2. **Multi-Scale SNR-Weighted Matched-Filter Line Detector** (`detect_absorption_lines`):
//!    Parallel convolution of $(1 - F_{\rm norm}) / \sigma_F^2$ with a Gaussian matched-filter
//!    bank ($b_{\rm filter} \in \{10, 25, 50, 100\}\,\mathrm{km\,s^{-1}}$), exact unit-variance
//!    significance $S/N(\lambda)$, contiguous detection merging, centroid $\lambda_{\rm obs}$,
//!    FWHM, velocity bounds, and equivalent width $W_{\rm obs} \pm \sigma_W$.
//! 3. **Automated Metal-Doublet & Multi-Ion Redshift Identifier** (`identify_doublet_systems`):
//!    Cross-correlates detected absorption features against canonical CGM/IGM doublets
//!    (`Mg II 2796/2803`, `C IV 1548/1551`, `Si IV 1394/1403`, `O VI 1032/1038`,
//!    `N V 1239/1243`, `Fe II 2600/2587/2383`, `H I Lyα/Lyβ`) plus companion UV ions,
//!    scoring candidate redshifts $z_{\rm abs}$ by matched line count, $|\Delta v|$,
//!    doublet EW ratio consistency ($1.0 \le W_{\rm blue}/W_{\rm red} \le 2.3$),
//!    and combined significance.
//! 4. **BIC Automatic Multi-Component Voigt Deblender** (`auto_deblend_voigt`):
//!    Incrementally fits $N_{\rm comp} = 1 \dots 6$ Voigt components via damped
//!    Levenberg-Marquardt (`fit_voigt_lm`), evaluating
//!    $\mathrm{BIC}(k) = \chi^2 + 3k \ln N_{\rm pix}$ and stopping cleanly when
//!    $\Delta\mathrm{BIC} > -6$.
//! 5. **Calibrated QSO Benchmark Spectra & CSV / ApJ `deluxetable*` Exporters.**

use crate::kinematics::C_KMS;
use crate::snapshot::SplitMix64;
use crate::voigt::{apply_photon_noise, convolve_lsf, SQRT_PI_E2_OVER_MEC};
use crate::voigt_fit::fit_check::{usable, WEAK_DETECTED_SIGMA};
use crate::voigt_fit::{
    damped_start, evaluate_voigt_transition_flux, fit_voigt_lm, lookup_line, AtomicLineEntry,
    TransitionFitOutput, TransitionSpectrumInput, VoigtComponentGuess, VoigtLmRequest,
    LINE_ID_CATALOG, MAX_VOIGT_FIT_TRANSITIONS,
};
use rayon::prelude::*;
use serde::{Deserialize, Serialize};
use std::fmt::Write as FmtWrite;

/// Default multi-scale Gaussian matched-filter Doppler widths [km/s].
pub const DEFAULT_FILTER_SCALES_KMS: &[f64] = &[10.0, 25.0, 50.0, 100.0];
/// Default matched-filter significance threshold [sigma].
pub const DEFAULT_SIGMA_THRESH: f64 = 4.0;
/// Default Chebyshev polynomial order for continuum estimation.
pub const DEFAULT_CONTINUUM_POLY_ORDER: usize = 5;
/// Default maximum Voigt components tested during BIC model selection.
pub const DEFAULT_MAX_BIC_COMPONENTS: usize = 6;
/// Default BIC improvement threshold ($\Delta\mathrm{BIC} \le -6$ required to accept an added component).
pub const DEFAULT_DELTA_BIC_THRESHOLD: f64 = 6.0;

// ============================================================================
// 1. Iterative Sigma-Clipped Chebyshev Continuum Estimator
// ============================================================================

/// Configuration for iterative sigma-clipped Chebyshev continuum estimation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContinuumConfig {
    /// Chebyshev polynomial degree $p \in [1, 10]$ (default `5`).
    #[serde(default = "default_poly_order")]
    pub poly_order: usize,
    /// Lower asymmetric clip threshold in $\sigma$ for absorption dips (default `2.0`).
    #[serde(default = "default_clip_low")]
    pub clip_low_sigma: f64,
    /// Upper asymmetric clip threshold in $\sigma$ for cosmic rays / emission spikes (default `3.5`).
    #[serde(default = "default_clip_high")]
    pub clip_high_sigma: f64,
    /// Maximum clipping iterations (default `12`).
    #[serde(default = "default_max_iter")]
    pub max_iter: usize,
}

fn default_poly_order() -> usize {
    DEFAULT_CONTINUUM_POLY_ORDER
}
fn default_clip_low() -> f64 {
    2.0
}
fn default_clip_high() -> f64 {
    3.5
}
fn default_max_iter() -> usize {
    12
}

impl Default for ContinuumConfig {
    fn default() -> Self {
        Self {
            poly_order: default_poly_order(),
            clip_low_sigma: default_clip_low(),
            clip_high_sigma: default_clip_high(),
            max_iter: default_max_iter(),
        }
    }
}

/// Output of iterative sigma-clipped continuum fitting.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct ContinuumEstimate {
    pub continuum: Vec<f64>,
    pub continuum_err: Vec<f64>,
    pub flux_norm: Vec<f64>,
    pub flux_norm_err: Vec<f64>,
    /// `true` for pixels retained in the final continuum fit, `false` for clipped dips/cosmic rays.
    pub kept_mask: Vec<bool>,
    pub poly_order: usize,
    pub iterations: usize,
    pub kept_fraction: f64,
    pub continuum_chi2_red: f64,
    pub continuum_rms: f64,
}

/// Evaluate Chebyshev polynomials $T_0(x), \dots, T_p(x)$ into `out`.
#[inline]
fn eval_chebyshev_basis(x: f64, order: usize, out: &mut [f64]) {
    out[0] = 1.0;
    if order >= 1 {
        out[1] = x;
    }
    for k in 2..=order {
        out[k] = 2.0 * x * out[k - 1] - out[k - 2];
    }
}

const MAX_CHEB_M: usize = 11;

/// Solve an $m \times m$ ($m \le 11$) linear system $A x = b$ on the stack via Gaussian elimination
/// with partial pivoting.
fn solve_linear_stack(
    mut a: [[f64; MAX_CHEB_M]; MAX_CHEB_M],
    mut b: [f64; MAX_CHEB_M],
    m: usize,
) -> Option<[f64; MAX_CHEB_M]> {
    if m == 0 || m > MAX_CHEB_M {
        return Some([0.0_f64; MAX_CHEB_M]);
    }
    for col in 0..m {
        let mut piv = col;
        let mut piv_abs = a[col][col].abs();
        for (row, r_vals) in a.iter().enumerate().take(m).skip(col + 1) {
            let v = r_vals[col].abs();
            if v > piv_abs {
                piv_abs = v;
                piv = row;
            }
        }
        if !piv_abs.is_finite() || piv_abs < 1e-18 {
            return None;
        }
        if piv != col {
            a.swap(col, piv);
            b.swap(col, piv);
        }
        let diag = a[col][col];
        for row in (col + 1)..m {
            let factor = a[row][col] / diag;
            if factor == 0.0 {
                continue;
            }
            a[row][col] = 0.0;
            for k in (col + 1)..m {
                a[row][k] -= factor * a[col][k];
            }
            b[row] -= factor * b[col];
        }
    }
    let mut x = [0.0_f64; MAX_CHEB_M];
    for row in (0..m).rev() {
        let mut sum = b[row];
        for k in (row + 1)..m {
            sum -= a[row][k] * x[k];
        }
        let d = a[row][row];
        if !d.is_finite() || d.abs() < 1e-18 {
            return None;
        }
        x[row] = sum / d;
    }
    Some(x)
}

/// Invert a small symmetric positive-definite $m \times m$ ($m \le 11$) matrix on the stack via
/// Gauss-Jordan elimination.
fn invert_small_stack(
    mat: &[[f64; MAX_CHEB_M]; MAX_CHEB_M],
    m: usize,
) -> [[f64; MAX_CHEB_M]; MAX_CHEB_M] {
    if m == 0 || m > MAX_CHEB_M {
        return [[0.0_f64; MAX_CHEB_M]; MAX_CHEB_M];
    }
    for &ridge in &[0.0, 1e-11, 1e-8, 1e-5] {
        let mut aug = [[0.0_f64; 2 * MAX_CHEB_M]; MAX_CHEB_M];
        for i in 0..m {
            for j in 0..m {
                aug[i][j] = mat[i][j];
            }
            if ridge > 0.0 {
                aug[i][i] += ridge * mat[i][i].abs().max(1.0);
            }
            aug[i][m + i] = 1.0;
        }
        let mut ok = true;
        for col in 0..m {
            let mut piv = col;
            let mut piv_abs = aug[col][col].abs();
            for (row, r_vals) in aug.iter().enumerate().take(m).skip(col + 1) {
                let v = r_vals[col].abs();
                if v > piv_abs {
                    piv_abs = v;
                    piv = row;
                }
            }
            if !piv_abs.is_finite() || piv_abs < 1e-16 {
                ok = false;
                break;
            }
            if piv != col {
                aug.swap(col, piv);
            }
            let inv_d = 1.0 / aug[col][col];
            for val in aug[col].iter_mut().take(2 * m).skip(col) {
                *val *= inv_d;
            }
            for row in 0..m {
                if row == col {
                    continue;
                }
                let factor = aug[row][col];
                if factor == 0.0 {
                    continue;
                }
                for k in col..(2 * m) {
                    aug[row][k] -= factor * aug[col][k];
                }
            }
        }
        if ok {
            let mut inv = [[0.0_f64; MAX_CHEB_M]; MAX_CHEB_M];
            for i in 0..m {
                for j in 0..m {
                    inv[i][j] = aug[i][m + j];
                }
            }
            return inv;
        }
    }
    [[0.0_f64; MAX_CHEB_M]; MAX_CHEB_M]
}

fn median_f64(vals: &[f64]) -> f64 {
    if vals.is_empty() {
        return 0.0;
    }
    let mut s: Vec<f64> = vals.iter().copied().filter(|v| v.is_finite()).collect();
    if s.is_empty() {
        return 0.0;
    }
    s.sort_by(|a, b| a.partial_cmp(b).unwrap_or(std::cmp::Ordering::Equal));
    let mid = s.len() / 2;
    if s.len() % 2 == 1 {
        s[mid]
    } else {
        0.5 * (s[mid - 1] + s[mid])
    }
}

fn mad_sigma(vals: &[f64]) -> f64 {
    if vals.len() < 3 {
        return 0.0;
    }
    let med = median_f64(vals);
    let dev: Vec<f64> = vals
        .iter()
        .filter(|v| v.is_finite())
        .map(|&v| (v - med).abs())
        .collect();
    1.4826 * median_f64(&dev)
}

/// Compute a robust, strictly positive characteristic flux scale for a spectrum
/// so relative error and continuum floors remain invariant across arbitrary flux
/// calibrations (e.g. unit-normalized ~1.0 vs. physical $10^{-17}\text{--}10^{-13}$
/// $\mathrm{erg\,s^{-1}\,cm^{-2}\,\AA^{-1}}$).
fn characteristic_flux_scale(flux: &[f64]) -> f64 {
    let abs_finite: Vec<f64> = flux
        .iter()
        .copied()
        .filter(|v| v.is_finite())
        .map(f64::abs)
        .collect();
    if abs_finite.is_empty() {
        return 1.0;
    }
    let med = median_f64(&abs_finite);
    if med.is_finite() && med >= f64::MIN_POSITIVE {
        return med;
    }
    let rms =
        (abs_finite.iter().map(|&v| v * v).sum::<f64>() / (abs_finite.len() as f64)).sqrt();
    if rms.is_finite() && rms >= f64::MIN_POSITIVE {
        return rms;
    }
    let max_abs = abs_finite.iter().copied().fold(0.0_f64, f64::max);
    if max_abs.is_finite() && max_abs >= f64::MIN_POSITIVE {
        max_abs
    } else {
        1.0
    }
}

/// Robust fallback pixel-to-pixel noise estimate (DER_SNR style) with a
/// scale-invariant relative floor tied to [`characteristic_flux_scale`].
fn estimate_der_sigma(flux: &[f64]) -> f64 {
    let flux_scale = characteristic_flux_scale(flux);
    let mut diffs: Vec<f64> = Vec::with_capacity(flux.len().saturating_sub(2));
    for i in 1..flux.len().saturating_sub(1) {
        if flux[i - 1].is_finite() && flux[i].is_finite() && flux[i + 1].is_finite() {
            diffs.push((2.0 * flux[i] - flux[i - 1] - flux[i + 1]).abs());
        }
    }
    (0.6052697 * median_f64(&diffs)).max(flux_scale * 1e-4)
}

/// Fit a smooth Chebyshev polynomial continuum $C(\lambda)$ across raw flux $F(\lambda)$
/// using iterative asymmetric sigma-clipping (clipping absorption dips below $-\text{clip\_low}\,\sigma$
/// and cosmic rays above $+\text{clip\_high}\,\sigma$).
pub fn estimate_continuum(
    wave_a: &[f64],
    flux: &[f64],
    flux_err: &[f64],
    cfg: &ContinuumConfig,
) -> Result<ContinuumEstimate, String> {
    let n = wave_a.len().min(flux.len());
    if n < 8 {
        return Err("Spectrum must contain at least 8 valid wavelength/flux pixels".into());
    }
    let order = cfg.poly_order.clamp(1, 10).min(n / 4);
    let m = order + 1;
    let clip_lo = if cfg.clip_low_sigma.is_finite() {
        cfg.clip_low_sigma.clamp(1.0, 6.0)
    } else {
        2.5
    };
    let clip_hi = if cfg.clip_high_sigma.is_finite() {
        cfg.clip_high_sigma.clamp(1.5, 10.0)
    } else {
        3.5
    };
    let max_iter = cfg.max_iter.clamp(1, 30);

    let (w_min, w_max) = wave_a[..n]
        .iter()
        .copied()
        .filter(|w| w.is_finite())
        .fold((f64::INFINITY, f64::NEG_INFINITY), |(lo, hi), w| {
            (lo.min(w), hi.max(w))
        });
    if !w_min.is_finite() || !w_max.is_finite() {
        return Err("Spectrum contains no finite wavelength samples".into());
    }
    let w_span = (w_max - w_min).max(1e-9);
    if !w_span.is_finite() {
        return Err("Spectrum wavelength span overflows finite range".into());
    }
    let inv_w_span_2 = 2.0 / w_span;

    // Normalize flux and errors by the spectrum's characteristic flux scale so that all
    // internal floors, linear-system weights, and ridges are strictly scale-invariant
    // (supporting both unit-normalized and physical 1e-17..1e-13 erg/s/cm^2/A spectra).
    let flux_scale = characteristic_flux_scale(&flux[..n]);
    let inv_scale = 1.0 / flux_scale;
    let err_floor = flux_scale * 1e-6;
    let der_sigma = estimate_der_sigma(&flux[..n]);

    let flux_s: Vec<f64> = flux[..n].iter().map(|&f| f * inv_scale).collect();
    let errs_s: Vec<f64> = (0..n)
        .map(|i| {
            flux_err
                .get(i)
                .copied()
                .filter(|e| e.is_finite() && *e > err_floor)
                .unwrap_or(der_sigma)
                * inv_scale
        })
        .collect();

    let mut kept: Vec<bool> = (0..n)
        .map(|i| wave_a[i].is_finite() && flux_s[i].is_finite() && flux_s[i] > 0.0)
        .collect();
    if kept.iter().filter(|&&k| k).count() < m + 2 {
        // Allow non-positive flux values if spectrum is already near zero or noisy
        for i in 0..n {
            kept[i] = wave_a[i].is_finite() && flux_s[i].is_finite();
        }
    }
    if kept.iter().filter(|&&k| k).count() < m + 2 {
        return Err("Insufficient finite flux pixels for continuum polynomial fit".into());
    }

    // Precompute the flat n * m Chebyshev basis table T_k(x_i) once before sigma-clipping.
    // Leave rows for non-finite wavelengths zeroed so they cannot inject Inf/NaN into covariance errors.
    let mut basis_table = vec![0.0_f64; n * m];
    for (i, &w) in wave_a[..n].iter().enumerate() {
        if !w.is_finite() {
            continue;
        }
        let x = (w - w_min) * inv_w_span_2 - 1.0;
        if x.is_finite() {
            eval_chebyshev_basis(x, order, &mut basis_table[i * m..(i + 1) * m]);
        }
    }
    let inv_err2: Vec<f64> = errs_s.iter().map(|&e| 1.0 / (e * e)).collect();

    let mut continuum_s = vec![1.0_f64; n];
    let mut normal_mat = [[0.0_f64; MAX_CHEB_M]; MAX_CHEB_M];
    let mut kept_res = Vec::with_capacity(n);
    let mut next_kept = vec![false; n];
    let mut deep_dips = vec![false; n];
    let mut iterations = 0usize;
    let mut needs_refit = false;

    let fit_chebyshev = |mask: &[bool],
                         normal_out: &mut [[f64; MAX_CHEB_M]; MAX_CHEB_M],
                         cont_out: &mut [f64]|
     -> bool {
        let mut ata = [[0.0_f64; MAX_CHEB_M]; MAX_CHEB_M];
        let mut aty = [0.0_f64; MAX_CHEB_M];
        for i in 0..n {
            if !mask[i] {
                continue;
            }
            let b_row = &basis_table[i * m..(i + 1) * m];
            let w = inv_err2[i];
            let y = flux_s[i];
            for r in 0..m {
                let wr = w * b_row[r];
                aty[r] += wr * y;
                for c in r..m {
                    ata[r][c] += wr * b_row[c];
                }
            }
        }
        for r in 0..m {
            for c in 0..r {
                ata[r][c] = ata[c][r];
            }
            ata[r][r] += 1e-10;
        }
        let Some(coeffs) = solve_linear_stack(ata, aty, m) else {
            return false;
        };
        *normal_out = ata;
        for (i, cont_slot) in cont_out.iter_mut().enumerate().take(n) {
            let b_row = &basis_table[i * m..(i + 1) * m];
            let mut val = 0.0;
            for k in 0..m {
                val += coeffs[k] * b_row[k];
            }
            *cont_slot = val;
        }
        true
    };

    for iter in 0..max_iter {
        iterations = iter + 1;
        if !fit_chebyshev(&kept, &mut normal_mat, &mut continuum_s) {
            break;
        }
        needs_refit = false;

        // Compute robust residual scatter across currently kept pixels (dimensionless units)
        kept_res.clear();
        for i in 0..n {
            if kept[i] {
                kept_res.push(flux_s[i] - continuum_s[i]);
            }
        }
        let scatter = mad_sigma(&kept_res).max(1e-6);

        next_kept.fill(false);
        deep_dips.fill(false);
        for i in 0..n {
            if !wave_a[i].is_finite() || !flux_s[i].is_finite() {
                continue;
            }
            let r = flux_s[i] - continuum_s[i];
            // Use the tighter of formal error and robust MAD scatter on early passes so
            // deep lines do not inflate scatter and escape clipping.
            let sig_i = if iter < 2 {
                errs_s[i].min(scatter * 1.35).max(errs_s[i] * 0.7)
            } else {
                errs_s[i].max(scatter * 0.5)
            };
            let z = r / sig_i.max(1e-6);
            if z < -clip_lo || z > clip_hi {
                if z < -3.0 {
                    deep_dips[i] = true;
                }
            } else {
                next_kept[i] = true;
            }
        }

        // Dilate deep absorption dips by 2 pixels on each side to exclude Voigt wings from continuum
        for (i, &is_deep) in deep_dips.iter().enumerate().take(n) {
            if is_deep {
                let lo = i.saturating_sub(2);
                let hi = (i + 2).min(n - 1);
                for slot in &mut next_kept[lo..=hi] {
                    *slot = false;
                }
            }
        }

        // Guard against over-clipping: guarantee at least max(m + 4, 20% of pixels) stay active
        let min_keep = (m + 4).max(n / 5);
        if next_kept.iter().filter(|&&k| k).count() < min_keep {
            let mut ranked: Vec<(usize, f64)> = (0..n)
                .filter(|&i| wave_a[i].is_finite() && flux_s[i].is_finite())
                .map(|i| (i, (flux_s[i] - continuum_s[i]) / errs_s[i].max(1e-6)))
                .collect();
            // Prefer pixels closest to or slightly above current continuum (excluding cosmic rays)
            ranked.sort_by(|a, b| {
                let sa = if a.1 > clip_hi { -1e6 } else { a.1 };
                let sb = if b.1 > clip_hi { -1e6 } else { b.1 };
                sb.partial_cmp(&sa).unwrap_or(std::cmp::Ordering::Equal)
            });
            for (idx, _) in ranked.into_iter().take(min_keep) {
                next_kept[idx] = true;
            }
        }

        if next_kept == kept {
            break;
        }
        std::mem::swap(&mut kept, &mut next_kept);
        needs_refit = true;
    }

    // If max_iter exited immediately after swapping `kept`, refit once so `continuum_s`
    // and `normal_mat` match the final `kept` mask.
    if needs_refit {
        let _ = fit_chebyshev(&kept, &mut normal_mat, &mut continuum_s);
    }

    // Final continuum statistics & covariance uncertainty
    let mut chi2 = 0.0_f64;
    let mut sq_sum = 0.0_f64;
    let mut n_kept = 0usize;
    for i in 0..n {
        if kept[i] {
            let r = flux_s[i] - continuum_s[i];
            sq_sum += r * r;
            let z = r / errs_s[i].max(1e-6);
            chi2 += z * z;
            n_kept += 1;
        }
    }
    let dof = n_kept.saturating_sub(m).max(1) as f64;
    let raw_chi2_red = chi2 / dof;
    let chi2_red = if raw_chi2_red.is_finite() {
        raw_chi2_red
    } else {
        0.0
    };
    let raw_rms = (sq_sum / (n_kept.max(1) as f64)).sqrt() * flux_scale;
    let rms = if raw_rms.is_finite() { raw_rms } else { 0.0 };
    let cov = invert_small_stack(&normal_mat, m);
    let cov_scale = if raw_chi2_red.is_finite() {
        raw_chi2_red.max(1.0)
    } else {
        1.0
    };

    let mut continuum = vec![flux_scale; n];
    let mut continuum_err = vec![0.0_f64; n];
    let mut flux_norm = vec![1.0_f64; n];
    let mut flux_norm_err = vec![0.03_f64; n];

    let fallback_c_s = median_f64(&continuum_s).abs().max(1e-4);
    for i in 0..n {
        let b_row = &basis_table[i * m..(i + 1) * m];
        let mut var_c = 0.0_f64;
        for r in 0..m {
            let mut row_dot = 0.0;
            for c in 0..m {
                row_dot += cov[r][c] * b_row[c];
            }
            var_c += b_row[r] * row_dot;
        }
        let c_val_s = if continuum_s[i].is_finite() && continuum_s[i] > 1e-6 {
            continuum_s[i]
        } else {
            fallback_c_s
        };
        let raw_c_err_s = (var_c.max(0.0) * cov_scale).sqrt();
        let c_err_s = if raw_c_err_s.is_finite() {
            raw_c_err_s
        } else {
            0.0
        };
        let raw_c = c_val_s * flux_scale;
        continuum[i] = if raw_c.is_finite() { raw_c } else { f64::MAX };
        let raw_c_err = c_err_s * flux_scale;
        continuum_err[i] = if raw_c_err.is_finite() {
            raw_c_err
        } else {
            f64::MAX
        };

        let inv_c_val_s = 1.0 / c_val_s;
        let f_norm = flux_s[i] * inv_c_val_s;
        let f_norm_safe = if f_norm.is_finite() { f_norm } else { 1.0 };
        let rel_f = errs_s[i] * inv_c_val_s;
        let rel_c = (f_norm_safe * c_err_s) * inv_c_val_s;
        let err_val = (rel_f * rel_f + rel_c * rel_c).sqrt();
        let err_safe = if err_val.is_finite() {
            err_val
        } else {
            let h = rel_f.hypot(rel_c);
            if h.is_finite() {
                h
            } else {
                1.0
            }
        };
        flux_norm[i] = f_norm_safe;
        flux_norm_err[i] = err_safe.max(1e-4);
    }

    Ok(ContinuumEstimate {
        continuum,
        continuum_err,
        flux_norm,
        flux_norm_err,
        kept_mask: kept,
        poly_order: order,
        iterations,
        kept_fraction: (n_kept as f64) / (n as f64),
        continuum_chi2_red: chi2_red,
        continuum_rms: rms,
    })
}

// ============================================================================
// 2. Multi-Scale SNR-Weighted Matched-Filter Line Detector
// ============================================================================

/// A single automatically detected absorption feature in observed wavelength space.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DetectedLine {
    pub index: usize,
    /// Flux-deficit-weighted observed wavelength centroid [Å].
    pub lambda_obs_a: f64,
    /// Centroid uncertainty [Å].
    pub lambda_err_a: f64,
    /// Left / right observed wavelength bounds [Å].
    pub lambda_min_a: f64,
    pub lambda_max_a: f64,
    /// Pixel indices `[pix_start, pix_end]` (inclusive).
    pub pix_start: usize,
    pub pix_end: usize,
    /// Peak matched-filter detection significance $\sigma_{\rm det}$.
    pub significance_sigma: f64,
    /// Optimal matched-filter Doppler scale $b_{\rm filter}$ [km/s].
    pub best_scale_kms: f64,
    /// Observed-frame equivalent width $W_{\rm obs}$ [Å] and $1\sigma$ error [Å].
    pub ew_obs_a: f64,
    pub ew_obs_err_a: f64,
    /// Feature FWHM [Å] and [km/s].
    pub fwhm_a: f64,
    pub fwhm_kms: f64,
    /// Velocity bounds `[v_min_kms, v_max_kms]` relative to `lambda_obs_a`.
    pub v_min_kms: f64,
    pub v_max_kms: f64,
    /// Minimum normalized flux inside the feature.
    pub flux_min: f64,
    /// Peak apparent optical depth $\tau_a = -\ln(\max(F_{\min}, 0.005))$.
    pub peak_tau_a: f64,
}

/// Complete output of multi-scale SNR-weighted matched-filter line detection.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchedFilterResult {
    /// Per-pixel maximum matched-filter significance $S/N(\lambda)$ across all filter scales.
    pub snr_profile: Vec<f64>,
    /// Per-pixel optimal filter width $b_{\rm filter}$ [km/s].
    pub best_scale_kms: Vec<f64>,
    /// Scales evaluated [km/s].
    pub filter_scales_kms: Vec<f64>,
    pub sigma_thresh: f64,
    pub detections: Vec<DetectedLine>,
}

/// Run the multi-scale SNR-weighted Gaussian matched-filter bank across normalized flux
/// and extract contiguous absorption detections above `sigma_thresh`.
pub fn detect_absorption_lines(
    wave_a: &[f64],
    flux_norm: &[f64],
    flux_norm_err: &[f64],
    sigma_thresh: f64,
    filter_scales_kms: &[f64],
) -> MatchedFilterResult {
    let n = wave_a.len().min(flux_norm.len()).min(flux_norm_err.len());
    let mut scales: Vec<f64> = filter_scales_kms
        .iter()
        .copied()
        .filter(|&s| s.is_finite() && s > 1.0 && s <= 500.0)
        .collect();
    if scales.is_empty() {
        scales = DEFAULT_FILTER_SCALES_KMS.to_vec();
    }
    let sigma_thresh = if sigma_thresh.is_finite() {
        sigma_thresh.clamp(2.0, 20.0)
    } else {
        5.0
    };

    if n < 5 {
        return MatchedFilterResult {
            snr_profile: vec![0.0; n],
            best_scale_kms: vec![25.0; n],
            filter_scales_kms: scales,
            sigma_thresh,
            detections: Vec::new(),
        };
    }

    // Per-pixel wavelength spacing d_lambda and median velocity step dv_med [km/s]
    let mut dlam = vec![0.0_f64; n];
    let mut dvs = Vec::with_capacity(n);
    for i in 0..n {
        let dl = if i == 0 {
            (wave_a[1] - wave_a[0]).abs()
        } else if i == n - 1 {
            (wave_a[n - 1] - wave_a[n - 2]).abs()
        } else {
            0.5 * (wave_a[i + 1] - wave_a[i - 1]).abs()
        };
        dlam[i] = if dl.is_finite() { dl.max(1e-6) } else { 1e-6 };
        let dv = C_KMS * dlam[i] / wave_a[i].abs().max(1.0);
        if dv.is_finite() && dv > 0.0 {
            dvs.push(dv);
        }
    }
    let dv_med = median_f64(&dvs).max(0.2);

    // Precompute inverse variance weights w_i = 1 / sigma_i^2 and weighted deficit d_i = w_i * (1 - F_i)
    let mut inv_var = vec![0.0_f64; n];
    let mut w_def = vec![0.0_f64; n];
    let mut overflow_wdef = vec![false; n];
    for i in 0..n {
        if flux_norm[i].is_finite() && flux_norm_err[i].is_finite() && flux_norm_err[i] > 1e-6 {
            let w = 1.0 / (flux_norm_err[i] * flux_norm_err[i]);
            let wd = w * (1.0 - flux_norm[i]);
            if w.is_finite() && wd.is_finite() {
                inv_var[i] = w;
                w_def[i] = wd;
            } else {
                overflow_wdef[i] = true;
            }
        }
    }

    // Rayon-parallel evaluation of all matched-filter scales
    let per_scale_snr: Vec<(f64, Vec<f64>)> = scales
        .par_iter()
        .map(|&b_kms| {
            // Gaussian template g(v) = exp(-(v / b)^2); sigma_v = b / sqrt(2)
            let b_pix = (b_kms / dv_med).max(0.6);
            let radius = ((3.0 * b_pix).ceil() as usize).clamp(1, 140).min(n / 2);
            let mut g = vec![0.0_f64; 2 * radius + 1];
            let mut g2 = vec![0.0_f64; 2 * radius + 1];
            let neg_inv_b2 = -1.0 / (b_pix * b_pix);
            g[radius] = 1.0;
            g2[radius] = 1.0;
            for k in 1..=radius {
                let kf = k as f64;
                let gv = (kf * kf * neg_inv_b2).exp();
                let gv2 = gv * gv;
                g[radius - k] = gv;
                g[radius + k] = gv;
                g2[radius - k] = gv2;
                g2[radius + k] = gv2;
            }
            let mut snr = vec![0.0_f64; n];
            let left_end = radius.min(n);
            let right_start = n.saturating_sub(radius).max(left_end);

            // Left boundary: [0..left_end)
            for (i, slot) in snr.iter_mut().enumerate().take(left_end) {
                let hi = (i + radius).min(n - 1);
                let k_off = radius - i;
                let mut num = 0.0_f64;
                let mut den = 0.0_f64;
                for ((&gk, &g2k), (&wk, &ik)) in g[k_off..=k_off + hi]
                    .iter()
                    .zip(g2[k_off..=k_off + hi].iter())
                    .zip(w_def[..=hi].iter().zip(inv_var[..=hi].iter()))
                {
                    num += gk * wk;
                    den += g2k * ik;
                }
                if den > 1e-18 {
                    *slot = num / den.sqrt();
                }
            }

            // Interior: [left_end..right_start) — bounds-check-free SIMD-friendly dot products
            for (i, slot) in snr.iter_mut().enumerate().take(right_start).skip(left_end) {
                let wd = &w_def[i - radius..=i + radius];
                let iv = &inv_var[i - radius..=i + radius];
                let mut num = 0.0_f64;
                let mut den = 0.0_f64;
                for ((&gk, &g2k), (&wk, &ik)) in
                    g.iter().zip(g2.iter()).zip(wd.iter().zip(iv.iter()))
                {
                    num += gk * wk;
                    den += g2k * ik;
                }
                if den > 1e-18 {
                    *slot = num / den.sqrt();
                }
            }

            // Right boundary: [right_start..n)
            for (i, slot) in snr.iter_mut().enumerate().take(n).skip(right_start) {
                let lo = i.saturating_sub(radius);
                let len = n - lo;
                let k_off = radius + lo - i;
                let mut num = 0.0_f64;
                let mut den = 0.0_f64;
                for ((&gk, &g2k), (&wk, &ik)) in g[k_off..k_off + len]
                    .iter()
                    .zip(g2[k_off..k_off + len].iter())
                    .zip(w_def[lo..n].iter().zip(inv_var[lo..n].iter()))
                {
                    num += gk * wk;
                    den += g2k * ik;
                }
                if den > 1e-18 {
                    *slot = num / den.sqrt();
                }
            }
            (b_kms, snr)
        })
        .collect();

    let mut snr_profile = vec![f64::NEG_INFINITY; n];
    let mut best_scale_kms = vec![scales[0]; n];
    for (b_kms, snr_vec) in &per_scale_snr {
        for i in 0..n {
            if snr_vec[i] > snr_profile[i] {
                snr_profile[i] = snr_vec[i];
                best_scale_kms[i] = *b_kms;
            }
        }
    }
    for v in &mut snr_profile {
        if !v.is_finite() {
            *v = 0.0;
        }
    }

    // 3-pixel smoothed normalized flux for reliable continuum-recovery detection,
    // skipping non-finite or non-positive-error pixels so a single NaN cannot poison neighbors.
    let mut flux_sm = vec![1.0_f64; n];
    let mut err_sm = vec![0.03_f64; n];
    for i in 0..n {
        let lo_j = i.saturating_sub(1);
        let hi_j = (i + 1).min(n - 1);
        let mut f_sum = 0.0_f64;
        let mut e2_sum = 0.0_f64;
        let mut cnt = 0usize;
        for j in lo_j..=hi_j {
            let fj = flux_norm[j];
            let ej = flux_norm_err[j];
            if fj.is_finite() && ej.is_finite() && ej > 0.0 {
                f_sum += fj;
                e2_sum += ej * ej;
                cnt += 1;
            }
        }
        if cnt > 0 {
            let inv_cnt = 1.0 / (cnt as f64);
            let f_avg = f_sum * inv_cnt;
            if f_avg.is_finite() {
                flux_sm[i] = f_avg;
            }
            let e_raw = e2_sum.sqrt() * inv_cnt;
            if e_raw.is_finite() {
                err_sm[i] = e_raw.max(1e-6);
            } else {
                let mut e_hyp = 0.0_f64;
                for j in lo_j..=hi_j {
                    let fj = flux_norm[j];
                    let ej = flux_norm_err[j];
                    if fj.is_finite() && ej.is_finite() && ej > 0.0 {
                        e_hyp = e_hyp.hypot(ej);
                    }
                }
                let e_h = e_hyp * inv_cnt;
                if e_h.is_finite() {
                    err_sm[i] = e_h.max(1e-6);
                }
            }
        }
    }

    // Extract contiguous above-threshold runs, splitting across clear continuum recovery gaps
    // so closely spaced doublets (e.g. C IV 1548/1551 at 498 km/s) are never merged by the
    // widest 100 km/s matched-filter kernel.
    let mut raw_runs: Vec<(usize, usize)> = Vec::new();
    let mut i = 0usize;
    while i < n {
        if snr_profile[i] >= sigma_thresh {
            let start = i;
            while i < n && snr_profile[i] >= sigma_thresh {
                i += 1;
            }
            let end = i - 1;

            // Scan inside [start, end] for sustained continuum recovery (F_sm >= 0.90 and
            // deficit < 1.5 sigma_sm spanning at least max(3 px, 60 km/s))
            let min_gap_px = ((60.0 / dv_med).ceil() as usize).max(3);
            let mut sub_start = start;
            let mut k = start;
            while k <= end {
                let is_cont = flux_sm[k] >= 0.90 && (1.0 - flux_sm[k]) <= 1.5 * err_sm[k];
                if is_cont {
                    let g0 = k;
                    while k <= end && flux_sm[k] >= 0.90 && (1.0 - flux_sm[k]) <= 1.5 * err_sm[k] {
                        k += 1;
                    }
                    let g1 = k - 1;
                    if g1 >= g0 + min_gap_px - 1 {
                        if g0 > sub_start {
                            raw_runs.push((sub_start, g0 - 1));
                        }
                        sub_start = g1 + 1;
                    }
                } else {
                    k += 1;
                }
            }
            if sub_start <= end {
                raw_runs.push((sub_start, end));
            }
        } else {
            i += 1;
        }
    }

    // Trim each run to where actual flux shows absorption, then expand gently to wing floor
    // (stopping as soon as smoothed flux returns to continuum, NOT waiting for the 100 km/s kernel tail)
    let mut expanded: Vec<(usize, usize)> = Vec::with_capacity(raw_runs.len());
    for (s0, e0) in raw_runs {
        // Find deepest absorption pixel inside [s0, e0]
        let mut dip_idx = s0;
        let mut min_f = flux_sm[s0];
        let mut pk_snr = snr_profile[s0];
        for k in s0..=e0 {
            if flux_sm[k] < min_f {
                min_f = flux_sm[k];
                dip_idx = k;
            }
            if snr_profile[k] > pk_snr {
                pk_snr = snr_profile[k];
            }
        }
        // Require a genuine flux dip inside the sub-run (eliminates pure 100 km/s wing ghosts)
        if pk_snr < sigma_thresh || (1.0 - min_f) <= 1.5 * err_sm[dip_idx] {
            continue;
        }

        let max_expand = ((1.6 * best_scale_kms[dip_idx] / dv_med).ceil() as usize).clamp(3, 40);

        // Trim outer edges that are already flat continuum before wing expansion
        let mut lo = s0;
        while lo < dip_idx && (1.0 - flux_sm[lo]) <= 0.8 * err_sm[lo] {
            lo += 1;
        }
        let mut hi = e0;
        while hi > dip_idx && (1.0 - flux_sm[hi]) <= 0.8 * err_sm[hi] {
            hi -= 1;
        }

        // Expand outward until smoothed flux recovers to within 0.5 sigma of continuum
        let mut steps = 0usize;
        while lo > 0 && steps < max_expand {
            if (1.0 - flux_sm[lo - 1]) <= 0.5 * err_sm[lo - 1] {
                break;
            }
            lo -= 1;
            steps += 1;
        }
        steps = 0;
        while hi + 1 < n && steps < max_expand {
            if (1.0 - flux_sm[hi + 1]) <= 0.5 * err_sm[hi + 1] {
                break;
            }
            hi += 1;
            steps += 1;
        }
        // Include 1 padding pixel on each side for clean EW integration
        lo = lo.saturating_sub(1);
        hi = (hi + 1).min(n - 1);
        expanded.push((lo, hi));
    }

    // Merge touching or overlapping windows (only if genuinely overlapping, not across a continuum gap)
    let mut merged: Vec<(usize, usize)> = Vec::with_capacity(expanded.len());
    for (lo, hi) in expanded {
        if let Some(last) = merged.last_mut() {
            if lo <= last.1 {
                last.1 = last.1.max(hi);
                continue;
            }
        }
        merged.push((lo, hi));
    }

    // Compute exact observational properties for each merged detection
    let mut detections: Vec<DetectedLine> = Vec::with_capacity(merged.len());
    for (lo, hi) in merged {
        let mut pk_idx = lo;
        let mut pk_snr = f64::NEG_INFINITY;
        let mut f_min = f64::INFINITY;
        let mut ew = 0.0_f64;
        let mut ew_var = 0.0_f64;
        let mut w_lam_num = 0.0_f64;
        let mut w_lam_den = 0.0_f64;
        let mut lam_lo = f64::INFINITY;
        let mut lam_hi = f64::NEG_INFINITY;

        for k in lo..=hi {
            if snr_profile[k].is_finite() && snr_profile[k] > pk_snr {
                pk_snr = snr_profile[k];
                pk_idx = k;
            }
            let wk = wave_a[k];
            let fk = flux_norm[k];
            let ek = flux_norm_err[k];
            if !wk.is_finite()
                || !fk.is_finite()
                || !ek.is_finite()
                || ek <= 0.0
                || overflow_wdef[k]
            {
                continue;
            }
            if wk < lam_lo {
                lam_lo = wk;
            }
            if wk > lam_hi {
                lam_hi = wk;
            }
            if fk < f_min {
                f_min = fk;
            }
            let def = 1.0 - fk;
            let dl = dlam[k];
            ew += def * dl;
            let e_pix = ek * dl;
            ew_var += e_pix * e_pix;

            let pos_def = def.max(0.0);
            let wt = pos_def * inv_var[k];
            w_lam_num += wt * wk;
            w_lam_den += wt;
        }

        if !f_min.is_finite() || !lam_lo.is_finite() || !lam_hi.is_finite() {
            continue;
        }
        let ew_err = ew_var.sqrt().max(1e-6);
        let ew_snr = ew / ew_err;
        // Require positive finite absorption EW, error, EW SNR, and genuine matched-filter peak
        if !ew.is_finite()
            || !ew_err.is_finite()
            || !ew_snr.is_finite()
            || ew <= 0.0
            || !pk_snr.is_finite()
            || pk_snr < sigma_thresh
        {
            continue;
        }

        let lam_obs = if w_lam_den > 0.0 && w_lam_num.is_finite() {
            w_lam_num / w_lam_den
        } else if wave_a[pk_idx].is_finite() {
            wave_a[pk_idx]
        } else {
            0.5 * (lam_lo + lam_hi)
        };
        if !lam_obs.is_finite() {
            continue;
        }

        // Centroid variance from weighted second moment / SNR
        let mut m2 = 0.0_f64;
        if w_lam_den > 0.0 {
            for k in lo..=hi {
                let wk = wave_a[k];
                let fk = flux_norm[k];
                if !wk.is_finite() || !fk.is_finite() || overflow_wdef[k] {
                    continue;
                }
                let pos_def = (1.0 - fk).max(0.0);
                let wt = pos_def * inv_var[k];
                let dw = wk - lam_obs;
                m2 += wt * dw * dw;
            }
        }
        let rms_w = if w_lam_den > 0.0 && m2.is_finite() && m2 >= 0.0 {
            (m2 / w_lam_den).sqrt()
        } else {
            dlam[pk_idx]
        };
        let lam_err = (rms_w / pk_snr.max(1.0)).max(0.25 * dlam[pk_idx]);

        // Measure FWHM from half-maximum depth of (1 - F)
        let depth_max = (1.0 - f_min).max(1e-4);
        let half_depth = 0.5 * depth_max;
        let mut left_w = lam_lo;
        for k in lo..=hi {
            if !overflow_wdef[k]
                && wave_a[k].is_finite()
                && flux_norm[k].is_finite()
                && 1.0 - flux_norm[k] >= half_depth
            {
                left_w = wave_a[k];
                break;
            }
        }
        let mut right_w = lam_hi;
        for k in (lo..=hi).rev() {
            if !overflow_wdef[k]
                && wave_a[k].is_finite()
                && flux_norm[k].is_finite()
                && 1.0 - flux_norm[k] >= half_depth
            {
                right_w = wave_a[k];
                break;
            }
        }
        let fwhm_a = (right_w - left_w)
            .abs()
            .max(2.3548 * rms_w)
            .max(1.5 * dlam[pk_idx]);
        let fwhm_kms = C_KMS * fwhm_a / lam_obs.max(1.0);

        let v_min = C_KMS * (lam_lo - lam_obs) / lam_obs.max(1.0);
        let v_max = C_KMS * (lam_hi - lam_obs) / lam_obs.max(1.0);
        let peak_tau = -(f_min.clamp(0.005, 1.0)).ln();
        let sig_sigma = pk_snr.max(ew_snr);
        if !lam_err.is_finite()
            || !fwhm_a.is_finite()
            || !fwhm_kms.is_finite()
            || !v_min.is_finite()
            || !v_max.is_finite()
            || !peak_tau.is_finite()
            || !sig_sigma.is_finite()
        {
            continue;
        }

        detections.push(DetectedLine {
            index: detections.len(),
            lambda_obs_a: lam_obs,
            lambda_err_a: lam_err,
            lambda_min_a: lam_lo,
            lambda_max_a: lam_hi,
            pix_start: lo,
            pix_end: hi,
            significance_sigma: sig_sigma,
            best_scale_kms: best_scale_kms[pk_idx],
            ew_obs_a: ew,
            ew_obs_err_a: ew_err,
            fwhm_a,
            fwhm_kms,
            v_min_kms: v_min,
            v_max_kms: v_max,
            flux_min: f_min,
            peak_tau_a: peak_tau,
        });
    }

    MatchedFilterResult {
        snr_profile,
        best_scale_kms,
        filter_scales_kms: scales,
        sigma_thresh,
        detections,
    }
}

// ============================================================================
// 3. Automated Metal-Doublet & Multi-Ion Redshift Identifier
// ============================================================================

/// Canonical doublet/multiplet seeding pair definition.
#[derive(Debug, Clone, Copy)]
struct DoubletSeedSpec {
    name: &'static str,
    ion: &'static str,
    /// Shorter wavelength line ID (e.g. `CIV_1548`, `MgII_2796`, `FeII_2383`, `HI_1026`).
    short_id: &'static str,
    /// Longer wavelength line ID (e.g. `CIV_1551`, `MgII_2803`, `FeII_2600`, `HI_1216`).
    long_id: &'static str,
    /// Expected optically-thin EW ratio $W(\text{strong}) / W(\text{weak}) = (f_{\rm strong}\,\lambda_{\rm strong}^2) / (f_{\rm weak}\,\lambda_{\rm weak}^2)$
    /// in the linear curve-of-growth limit ($W_\lambda \propto N f \lambda_0^2$).
    thin_ratio_strong_over_weak: f64,
    /// True if `short_id` is the stronger ($f\lambda^2$) transition (true for all 2:1 alkali-like doublets).
    short_is_strong: bool,
    /// True for canonical 2:1 alkali-like doublets where $1.0 \le W_{\rm blue}/W_{\rm red} \le 2.3$ applies strictly.
    is_canonical_2to1: bool,
}

const DOUBLET_SEED_SPECS: &[DoubletSeedSpec] = &[
    DoubletSeedSpec {
        name: "Mg II 2796/2803",
        ion: "Mg II",
        short_id: "MgII_2796",
        long_id: "MgII_2803",
        thin_ratio_strong_over_weak: 2.0025,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
    DoubletSeedSpec {
        name: "C IV 1548/1551",
        ion: "C IV",
        short_id: "CIV_1548",
        long_id: "CIV_1551",
        thin_ratio_strong_over_weak: 1.9976,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
    DoubletSeedSpec {
        name: "Si IV 1394/1403",
        ion: "Si IV",
        short_id: "SiIV_1394",
        long_id: "SiIV_1403",
        thin_ratio_strong_over_weak: 1.9938,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
    DoubletSeedSpec {
        name: "O VI 1032/1038",
        ion: "O VI",
        short_id: "OVI_1032",
        long_id: "OVI_1038",
        thin_ratio_strong_over_weak: 1.9917,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
    DoubletSeedSpec {
        name: "N V 1239/1243",
        ion: "N V",
        short_id: "NV_1239",
        long_id: "NV_1243",
        thin_ratio_strong_over_weak: 1.9949,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
    DoubletSeedSpec {
        name: "Fe II 2587/2600",
        ion: "Fe II",
        short_id: "FeII_2587",
        long_id: "FeII_2600",
        thin_ratio_strong_over_weak: 3.5009,
        short_is_strong: false,
        is_canonical_2to1: false,
    },
    DoubletSeedSpec {
        name: "Fe II 2383/2600",
        ion: "Fe II",
        short_id: "FeII_2383",
        long_id: "FeII_2600",
        thin_ratio_strong_over_weak: 1.1225,
        short_is_strong: true,
        is_canonical_2to1: false,
    },
    DoubletSeedSpec {
        name: "Fe II 2344/2600",
        ion: "Fe II",
        short_id: "FeII_2344",
        long_id: "FeII_2600",
        thin_ratio_strong_over_weak: 2.5836,
        short_is_strong: false,
        is_canonical_2to1: false,
    },
    DoubletSeedSpec {
        name: "H I Lyβ/Lyα",
        ion: "H I",
        short_id: "HI_1026",
        long_id: "HI_1216",
        thin_ratio_strong_over_weak: 7.3926,
        short_is_strong: false,
        is_canonical_2to1: false,
    },
    DoubletSeedSpec {
        name: "Al III 1855/1863",
        ion: "Al III",
        short_id: "AlIII_1855",
        long_id: "AlIII_1863",
        thin_ratio_strong_over_weak: 1.9934,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
    DoubletSeedSpec {
        name: "Ca II K/H",
        ion: "Ca II",
        short_id: "CaII_3935",
        long_id: "CaII_3970",
        thin_ratio_strong_over_weak: 1.9834,
        short_is_strong: true,
        is_canonical_2to1: true,
    },
];

/// Companion CGM/IGM absorption lines checked when cross-correlating a candidate $z_{\rm abs}$.
const COMPANION_LINE_IDS: &[&str] = &[
    "HI_1216",
    "HI_1026",
    "HI_973",
    "OVI_1032",
    "OVI_1038",
    "NV_1239",
    "NV_1243",
    "CIV_1548",
    "CIV_1551",
    "SiIV_1394",
    "SiIV_1403",
    "MgII_2796",
    "MgII_2803",
    "FeII_2600",
    "FeII_2587",
    "FeII_2383",
    "FeII_2344",
    "FeII_1608",
    "SiII_1260",
    "SiII_1193",
    "SiII_1527",
    "SiIII_1206",
    "CII_1335",
    "CIII_977",
    "OI_1302",
    "AlII_1671",
    "AlIII_1855",
    "AlIII_1863",
    "MgI_2853",
    "CaII_3935",
    "CaII_3970",
];

/// A detected feature matched to a specific atomic line at candidate redshift $z_{\rm abs}$.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct MatchedSystemLine {
    pub detection_index: usize,
    pub line_id: String,
    pub ion: String,
    pub label: String,
    pub lambda_rest_a: f64,
    pub lambda_expected_a: f64,
    pub lambda_obs_a: f64,
    /// Velocity residual $\Delta v = c (\lambda_{\rm obs} - \lambda_{\rm exp}) / \lambda_{\rm exp}$ [km/s].
    pub delta_v_kms: f64,
    pub significance_sigma: f64,
    /// Rest-frame equivalent width $W_r = W_{\rm obs} / (1 + z)$ [mÅ] and error [mÅ].
    pub ew_rest_ma: f64,
    pub ew_rest_err_ma: f64,
}

/// Summary of a confirmed doublet ratio check within a candidate absorber system.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DoubletRatioCheck {
    pub doublet_name: String,
    pub ion: String,
    pub strong_line_id: String,
    pub weak_line_id: String,
    pub ew_ratio: f64,
    pub ew_ratio_err: f64,
    pub expected_thin_ratio: f64,
    pub ratio_consistent: bool,
    pub regime_label: String,
}

/// Ranked candidate absorption system discovered by automated doublet/multiplet matching.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct CandidateAbsorberSystem {
    pub rank: usize,
    pub z_abs: f64,
    pub z_err: f64,
    pub score: f64,
    pub confidence: String,
    pub primary_ion: String,
    pub primary_doublet_label: String,
    /// Transition IDs recommended for immediate joint BIC Voigt deblending (e.g. `["CIV_1548", "CIV_1551"]`).
    pub primary_line_ids: Vec<String>,
    pub matched_line_count: usize,
    pub distinct_ion_count: usize,
    pub rms_delta_v_kms: f64,
    pub combined_significance: f64,
    pub doublet_checks: Vec<DoubletRatioCheck>,
    pub matched_lines: Vec<MatchedSystemLine>,
}

fn companion_catalog_entries() -> Vec<&'static AtomicLineEntry> {
    COMPANION_LINE_IDS
        .iter()
        .filter_map(|id| lookup_line(id))
        .collect()
}

#[derive(Debug, Clone, Copy)]
struct ResolvedDoubletSpec {
    spec: &'static DoubletSeedSpec,
    lambda_short_a: f64,
    lambda_long_a: f64,
    lab_ratio: f64,
}

fn resolved_doublet_specs() -> &'static [ResolvedDoubletSpec] {
    static RESOLVED: std::sync::OnceLock<Vec<ResolvedDoubletSpec>> = std::sync::OnceLock::new();
    RESOLVED.get_or_init(|| {
        DOUBLET_SEED_SPECS
            .iter()
            .filter_map(|spec| {
                let l_short = lookup_line(spec.short_id)?;
                let l_long = lookup_line(spec.long_id)?;
                Some(ResolvedDoubletSpec {
                    spec,
                    lambda_short_a: l_short.lambda_rest_a,
                    lambda_long_a: l_long.lambda_rest_a,
                    lab_ratio: l_long.lambda_rest_a / l_short.lambda_rest_a,
                })
            })
            .collect()
    })
}

fn is_valid_detection(d: &DetectedLine) -> bool {
    d.lambda_obs_a.is_finite()
        && d.lambda_obs_a > 0.0
        && d.lambda_err_a.is_finite()
        && d.lambda_err_a >= 0.0
        && d.ew_obs_a.is_finite()
        && d.ew_obs_a > 0.0
        && d.ew_obs_err_a.is_finite()
        && d.ew_obs_err_a >= 0.0
        && d.significance_sigma.is_finite()
        && d.significance_sigma > 0.0
        && d.fwhm_kms.is_finite()
        && d.peak_tau_a.is_finite()
}

/// Identify and rank candidate absorber redshifts $z_{\rm abs}$ by cross-correlating
/// detected absorption features against canonical metal doublets & multi-ion transitions.
pub fn identify_doublet_systems(
    detections: &[DetectedLine],
    vel_tol_kms: f64,
) -> Vec<CandidateAbsorberSystem> {
    if detections.len() < 2 {
        return Vec::new();
    }
    let vel_tol = if vel_tol_kms.is_finite() {
        vel_tol_kms.clamp(15.0, 200.0)
    } else {
        50.0
    };
    let doublet_specs = resolved_doublet_specs();

    // 1. Seed candidate redshifts from all ordered detection pairs matching canonical doublets
    #[derive(Debug, Clone)]
    struct SeedZ {
        z: f64,
        weight: f64,
        primary_ion: &'static str,
        primary_label: &'static str,
        primary_ids: [&'static str; 2],
    }

    // Filter out non-finite / non-positive detections and sort by observed wavelength
    // so the inner pair loop can break early once obs_ratio exceeds the maximum catalog ratio.
    let mut sorted_dets: Vec<&DetectedLine> = detections
        .iter()
        .filter(|d| is_valid_detection(d))
        .collect();
    if sorted_dets.len() < 2 {
        return Vec::new();
    }
    sorted_dets.sort_by(|a, b| a.lambda_obs_a.total_cmp(&b.lambda_obs_a));
    let max_lab_ratio = doublet_specs
        .iter()
        .map(|r| r.lab_ratio)
        .fold(1.0_f64, f64::max);
    let ratio_cutoff = max_lab_ratio * 1.01;

    let mut seeds: Vec<SeedZ> = Vec::new();
    for i in 0..sorted_dets.len() {
        let d_short = sorted_dets[i];
        let inv_short = 1.0 / d_short.lambda_obs_a.max(1e-6);
        for &d_long in &sorted_dets[(i + 1)..] {
            let obs_ratio = d_long.lambda_obs_a * inv_short;
            if !obs_ratio.is_finite() || obs_ratio > ratio_cutoff {
                break;
            }
            let pair_tol = vel_tol
                .max(0.35 * (d_short.fwhm_kms + d_long.fwhm_kms))
                .min(130.0);

            for resolved in doublet_specs {
                let spec = resolved.spec;
                let lab_ratio = resolved.lab_ratio;
                let dv = C_KMS * (obs_ratio - lab_ratio) / lab_ratio;
                if !dv.is_finite() || dv.abs() > pair_tol {
                    continue;
                }
                let z1 = d_short.lambda_obs_a / resolved.lambda_short_a - 1.0;
                let z2 = d_long.lambda_obs_a / resolved.lambda_long_a - 1.0;
                let w1 = d_short.significance_sigma * d_short.significance_sigma;
                let w2 = d_long.significance_sigma * d_long.significance_sigma;
                let w_sum = w1 + w2;
                let z = if w_sum.is_finite() && w_sum > 0.0 {
                    (w1 * z1 + w2 * z2) / w_sum.max(1e-6)
                } else {
                    0.5 * (z1 + z2)
                };
                if !z.is_finite() || !(-0.005..=10.0).contains(&z) {
                    continue;
                }

                let (d_strong, d_weak) = if spec.short_is_strong {
                    (d_short, d_long)
                } else {
                    (d_long, d_short)
                };
                let ew_ratio = d_strong.ew_obs_a / d_weak.ew_obs_a.max(1e-6);
                let rel_strong = d_strong.ew_obs_err_a / d_strong.ew_obs_a.max(1e-6);
                let rel_weak = d_weak.ew_obs_err_a / d_weak.ew_obs_a.max(1e-6);
                let raw_ew_ratio_err =
                    ew_ratio * (rel_strong.powi(2) + rel_weak.powi(2)).sqrt();
                let ew_ratio_err = if raw_ew_ratio_err.is_finite() {
                    raw_ew_ratio_err
                } else {
                    ew_ratio * rel_strong.hypot(rel_weak)
                };
                if !ew_ratio.is_finite() {
                    continue;
                }

                let is_damped_hi = (spec.long_id == "HI_1216" || spec.short_id == "HI_1216")
                    && (d_strong.ew_obs_a / (1.0 + z).max(0.1) > 1.5 || d_strong.peak_tau_a > 4.0);
                let ratio_ok = if !ew_ratio_err.is_finite() {
                    false
                } else if spec.is_canonical_2to1 {
                    (0.90..=2.35).contains(&ew_ratio)
                        || ((ew_ratio + 2.5 * ew_ratio_err >= 1.0)
                            && (ew_ratio - 1.5 * ew_ratio_err <= 2.35))
                } else if is_damped_hi {
                    ew_ratio + 2.0 * ew_ratio_err >= 0.85
                } else {
                    (ew_ratio + 1.5 * ew_ratio_err >= 0.85)
                        && (ew_ratio - 1.5 * ew_ratio_err <= spec.thin_ratio_strong_over_weak * 1.45)
                };

                // Reject severely inverted ratios (e.g., red line 3x stronger than blue line)
                if ew_ratio_err.is_finite() && ew_ratio + 2.0 * ew_ratio_err < 0.75 {
                    continue;
                }

                let quality = (d_short.significance_sigma.hypot(d_long.significance_sigma))
                    * (-0.5 * (dv / 35.0).powi(2)).exp()
                    * if ratio_ok { 1.4 } else { 0.55 };
                if !quality.is_finite() || quality <= 0.0 {
                    continue;
                }

                seeds.push(SeedZ {
                    z,
                    weight: quality,
                    primary_ion: spec.ion,
                    primary_label: spec.name,
                    primary_ids: [spec.short_id, spec.long_id],
                });
            }
        }
    }

    if seeds.is_empty() {
        return Vec::new();
    }

    // Sort seeds by quality descending and cluster redshifts within 140 km/s
    seeds.sort_by(|a, b| b.weight.partial_cmp(&a.weight).unwrap_or(std::cmp::Ordering::Equal));

    let mut clusters: Vec<Vec<SeedZ>> = Vec::new();
    for seed in seeds {
        if let Some(cl) = clusters.iter_mut().find(|cl| {
            let z_ref = cl[0].z;
            C_KMS * (seed.z - z_ref).abs() / (1.0 + z_ref).max(0.1) <= 140.0
        }) {
            cl.push(seed);
        } else {
            clusters.push(vec![seed]);
        }
    }

    let catalog = companion_catalog_entries();
    let mut systems: Vec<CandidateAbsorberSystem> = Vec::with_capacity(clusters.len());
    let mut pairs: Vec<(usize, usize, f64)> = Vec::new();
    let mut used_det = vec![false; detections.len()];
    let mut used_line = vec![false; catalog.len()];
    let mut matched_raw: Vec<(usize, &'static AtomicLineEntry)> = Vec::new();

    for cl in clusters {
        // Weighted initial redshift for cluster
        let mut z_num = 0.0_f64;
        let mut z_den = 0.0_f64;
        for s in &cl {
            z_num += s.z * s.weight;
            z_den += s.weight;
        }
        let z_init = z_num / z_den.max(1e-9);
        let one_plus_z_init = 1.0 + z_init;

        // One-to-one matching of detected features to catalog transitions at z_init
        pairs.clear();
        for (det_pos, det) in detections.iter().enumerate() {
            if !is_valid_detection(det) {
                continue;
            }
            let tol = vel_tol.max(0.5 * det.fwhm_kms).min(120.0);
            for (cat_idx, &line) in catalog.iter().enumerate() {
                let lam_exp = line.lambda_rest_a * one_plus_z_init;
                let dv = C_KMS * (det.lambda_obs_a - lam_exp) / lam_exp.max(1e-6);
                if dv.is_finite() && dv.abs() <= tol {
                    pairs.push((det_pos, cat_idx, dv));
                }
            }
        }
        pairs.sort_by(|a, b| {
            a.2.abs()
                .partial_cmp(&b.2.abs())
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        used_det.fill(false);
        used_line.fill(false);
        matched_raw.clear();

        for &(det_pos, cat_idx, _dv) in &pairs {
            if used_det[det_pos] || used_line[cat_idx] {
                continue;
            }
            used_det[det_pos] = true;
            used_line[cat_idx] = true;
            matched_raw.push((det_pos, catalog[cat_idx]));
        }

        if matched_raw.len() < 2 {
            continue;
        }

        // Refine z_abs via inverse-variance weighted mean of matched lines
        let mut zr_num = 0.0_f64;
        let mut zr_den = 0.0_f64;
        for &(det_pos, line) in &matched_raw {
            let det = &detections[det_pos];
            let inv_rest = 1.0 / line.lambda_rest_a;
            let z_i = det.lambda_obs_a * inv_rest - 1.0;
            let sig_z = (det.lambda_err_a * inv_rest).max(1e-6);
            let w = 1.0 / (sig_z * sig_z);
            zr_num += w * z_i;
            zr_den += w;
        }
        let z_abs = zr_num / zr_den.max(1e-12);
        let z_err = (1.0 / zr_den.max(1e-12)).sqrt().max(1e-6);
        if !z_abs.is_finite() || !z_err.is_finite() {
            continue;
        }
        let one_plus_z_abs = 1.0 + z_abs;
        let ew_rest_scale = 1000.0 / one_plus_z_abs.max(0.1);

        let mut matched_lines: Vec<MatchedSystemLine> = matched_raw
            .iter()
            .map(|&(det_pos, line)| {
                let det = &detections[det_pos];
                let lam_exp = line.lambda_rest_a * one_plus_z_abs;
                let dv = C_KMS * (det.lambda_obs_a - lam_exp) / lam_exp.max(1e-6);
                let ew_r_ma = det.ew_obs_a * ew_rest_scale;
                let ew_r_err_ma = det.ew_obs_err_a * ew_rest_scale;
                MatchedSystemLine {
                    detection_index: det.index,
                    line_id: line.id.to_string(),
                    ion: line.ion.to_string(),
                    label: line.label.to_string(),
                    lambda_rest_a: line.lambda_rest_a,
                    lambda_expected_a: lam_exp,
                    lambda_obs_a: det.lambda_obs_a,
                    delta_v_kms: dv,
                    significance_sigma: det.significance_sigma,
                    ew_rest_ma: ew_r_ma,
                    ew_rest_err_ma: ew_r_err_ma,
                }
            })
            .collect();
        matched_lines.sort_by(|a, b| {
            a.lambda_rest_a
                .partial_cmp(&b.lambda_rest_a)
                .unwrap_or(std::cmp::Ordering::Equal)
        });

        // Evaluate all doublet EW ratio checks present in this system
        let mut doublet_checks: Vec<DoubletRatioCheck> = Vec::new();
        let mut best_primary: Option<(f64, String, String, Vec<String>)> = None;

        for spec in DOUBLET_SEED_SPECS {
            let m_short = matched_lines.iter().find(|m| m.line_id == spec.short_id);
            let m_long = matched_lines.iter().find(|m| m.line_id == spec.long_id);
            if let (Some(ms), Some(ml)) = (m_short, m_long) {
                let (m_strong, m_weak) = if spec.short_is_strong {
                    (ms, ml)
                } else {
                    (ml, ms)
                };
                let ratio = m_strong.ew_rest_ma / m_weak.ew_rest_ma.max(1e-3);
                let rel_strong = m_strong.ew_rest_err_ma / m_strong.ew_rest_ma.max(1e-3);
                let rel_weak = m_weak.ew_rest_err_ma / m_weak.ew_rest_ma.max(1e-3);
                let raw_ratio_err = ratio * (rel_strong.powi(2) + rel_weak.powi(2)).sqrt();
                let ratio_err = if raw_ratio_err.is_finite() {
                    raw_ratio_err
                } else {
                    ratio * rel_strong.hypot(rel_weak)
                };
                if !ratio.is_finite() || !ratio_err.is_finite() {
                    continue;
                }

                let strong_peak_tau = detections
                    .iter()
                    .find(|d| d.index == m_strong.detection_index)
                    .map(|d| d.peak_tau_a)
                    .unwrap_or(0.0);
                let is_damped_hi = (spec.long_id == "HI_1216" || spec.short_id == "HI_1216")
                    && (m_strong.ew_rest_ma > 1500.0 || strong_peak_tau > 4.0);

                let consistent = if spec.is_canonical_2to1 {
                    (0.90..=2.3).contains(&ratio)
                        || ((ratio + 2.5 * ratio_err >= 1.0) && (ratio - 1.5 * ratio_err <= 2.3))
                } else if is_damped_hi {
                    ratio + 2.0 * ratio_err >= 0.90
                } else {
                    (ratio + 1.5 * ratio_err >= 0.90)
                        && (ratio - 1.5 * ratio_err <= spec.thin_ratio_strong_over_weak * 1.45)
                };

                let regime = if !consistent {
                    "Blended / anomalous".to_string()
                } else if spec.is_canonical_2to1 {
                    if ratio >= 1.75 {
                        "Optically thin (2:1)".to_string()
                    } else if ratio >= 1.25 {
                        "Partially saturated".to_string()
                    } else {
                        "Saturated (1:1)".to_string()
                    }
                } else if is_damped_hi && ratio > spec.thin_ratio_strong_over_weak {
                    "Damped H I (Lyα wings)".to_string()
                } else if ratio >= 0.75 * spec.thin_ratio_strong_over_weak {
                    "Optically thin multiplet".to_string()
                } else {
                    "Saturated multiplet".to_string()
                };

                // Prefer canonical 2:1 doublets with highest combined significance as primary deblend target
                let prio = m_strong.significance_sigma.hypot(m_weak.significance_sigma)
                    * if spec.is_canonical_2to1 { 1.5 } else { 0.85 }
                    * if consistent { 1.2 } else { 0.5 };
                if best_primary.as_ref().is_none_or(|bp| prio > bp.0) {
                    best_primary = Some((
                        prio,
                        spec.ion.to_string(),
                        spec.name.to_string(),
                        vec![spec.short_id.to_string(), spec.long_id.to_string()],
                    ));
                }

                doublet_checks.push(DoubletRatioCheck {
                    doublet_name: spec.name.to_string(),
                    ion: spec.ion.to_string(),
                    strong_line_id: m_strong.line_id.clone(),
                    weak_line_id: m_weak.line_id.clone(),
                    ew_ratio: ratio,
                    ew_ratio_err: ratio_err,
                    expected_thin_ratio: spec.thin_ratio_strong_over_weak,
                    ratio_consistent: consistent,
                    regime_label: regime,
                });
            }
        }

        let (primary_ion, primary_doublet_label, primary_line_ids) = best_primary
            .map(|(_, ion, lbl, ids)| (ion, lbl, ids))
            .unwrap_or_else(|| {
                let top = &cl[0];
                (
                    top.primary_ion.to_string(),
                    top.primary_label.to_string(),
                    vec![top.primary_ids[0].to_string(), top.primary_ids[1].to_string()],
                )
            });

        let mut distinct_ions: Vec<&str> = Vec::new();
        for ml in &matched_lines {
            if !distinct_ions.contains(&ml.ion.as_str()) {
                distinct_ions.push(&ml.ion);
            }
        }

        let rms_dv = (matched_lines
            .iter()
            .map(|m| m.delta_v_kms * m.delta_v_kms)
            .sum::<f64>()
            / (matched_lines.len() as f64))
            .sqrt();

        let raw_combined_sig = matched_lines
            .iter()
            .map(|m| m.significance_sigma * m.significance_sigma)
            .sum::<f64>()
            .sqrt();
        let combined_sig = if raw_combined_sig.is_finite() {
            raw_combined_sig
        } else {
            let h = matched_lines
                .iter()
                .fold(0.0_f64, |acc, m| acc.hypot(m.significance_sigma));
            if h.is_finite() {
                h
            } else {
                f64::MAX
            }
        };

        let consistent_doublets = doublet_checks.iter().filter(|d| d.ratio_consistent).count();
        let bad_doublets = doublet_checks.len().saturating_sub(consistent_doublets);

        let score = 22.0 * (matched_lines.len() as f64)
            + 26.0 * (consistent_doublets as f64)
            - 20.0 * (bad_doublets as f64)
            + 20.0 * (distinct_ions.len().saturating_sub(1) as f64)
            + 22.0 * (-(rms_dv / 28.0).powi(2)).exp()
            + 12.0 * (1.0 + combined_sig).ln();

        let confidence = if (consistent_doublets >= 1 && rms_dv < 35.0 && combined_sig >= 9.0)
            || (distinct_ions.len() >= 2 && consistent_doublets >= 1)
            || score >= 115.0
        {
            "Confirmed"
        } else if consistent_doublets >= 1 || score >= 82.0 {
            "High"
        } else if score >= 55.0 {
            "Candidate"
        } else {
            "Tentative"
        }
        .to_string();

        systems.push(CandidateAbsorberSystem {
            rank: 0,
            z_abs,
            z_err,
            score,
            confidence,
            primary_ion,
            primary_doublet_label,
            primary_line_ids,
            matched_line_count: matched_lines.len(),
            distinct_ion_count: distinct_ions.len(),
            rms_delta_v_kms: rms_dv,
            combined_significance: combined_sig,
            doublet_checks,
            matched_lines,
        });
    }

    // Deduplicate near-identical redshifts keeping highest score
    systems.sort_by(|a, b| {
        b.score
            .partial_cmp(&a.score)
            .unwrap_or(std::cmp::Ordering::Equal)
    });
    let mut deduped: Vec<CandidateAbsorberSystem> = Vec::new();
    for sys in systems {
        let dup = deduped.iter().any(|existing| {
            let dv = C_KMS * (sys.z_abs - existing.z_abs).abs() / (1.0 + existing.z_abs).max(0.1);
            dv < 120.0
        });
        if !dup {
            deduped.push(sys);
        }
    }
    for (idx, sys) in deduped.iter_mut().enumerate() {
        sys.rank = idx + 1;
    }
    deduped.truncate(12);
    deduped
}

// ============================================================================
// 4. BIC Automatic Multi-Component Voigt Deblender (1 to 6 components)
// ============================================================================

/// Request payload for automatic BIC multi-component Voigt deblending.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoDeblendRequest {
    /// Observed wavelength array [Å] (optional if `preset` is provided).
    #[serde(default)]
    pub wave_a: Vec<f64>,
    /// Continuum-normalized flux array (or raw flux if `flux_is_raw` is true).
    #[serde(default)]
    pub flux_norm: Vec<f64>,
    /// Normalized flux uncertainty array.
    #[serde(default)]
    pub flux_norm_err: Vec<f64>,
    /// Optional preset ID if caller wants to deblend a preset directly without resending arrays.
    #[serde(default)]
    pub preset: Option<String>,
    /// Absorber redshift $z_{\rm abs}$ (default `0`).
    #[serde(default)]
    pub redshift: f64,
    /// Transition line IDs to jointly deblend (e.g. `["CIV_1548", "CIV_1551"]`).
    pub line_ids: Vec<String>,
    /// Spectrograph resolving power $R = \lambda / \mathrm{FWHM}$ (None disables LSF).
    #[serde(default)]
    pub resolving_power: Option<f64>,
    /// Velocity half-window around $z_{\rm abs}$ [km/s] (default `260.0`).
    #[serde(default = "default_v_window")]
    pub v_window_kms: f64,
    /// Maximum number of Voigt components to evaluate (`1..=6`, default `6`).
    #[serde(default = "default_max_bic_components")]
    pub max_components: usize,
    /// BIC improvement threshold ($\Delta\mathrm{BIC} \le -\text{thresh}$ required; default `6.0`).
    #[serde(default = "default_delta_bic_threshold")]
    pub delta_bic_threshold: f64,
    /// Optional object/target name for export metadata.
    #[serde(default)]
    pub object_name: Option<String>,
    /// Velocity-space transitions with their own atomic data, used instead of
    /// `wave_a`/`line_ids` (e.g. a synthetic sightline whose ion is not in the line catalog).
    #[serde(default)]
    pub transitions: Vec<TransitionSpectrumInput>,
    /// Optional tabulated HST/COS LSF, passed to [`fit_voigt_lm`] for covered transitions.
    #[serde(default)]
    pub lsf: Option<crate::cos_lsf::CosLsf>,
    /// Also test the no-absorption model ($k = 0$, $\mathrm{BIC} = \chi^2_0$) and return zero
    /// components when one component does not lower the BIC by `delta_bic_threshold`.
    /// Defaults to `true` so blind/automated invocations do not force a Voigt component onto noise.
    #[serde(default = "default_null_test")]
    pub null_test: bool,
    /// Weaker lines of the same ion, weakest first, that test the fitted column for hidden
    /// saturation ([`crate::voigt_fit::fit_check`]). They are not fitted.
    #[serde(default)]
    pub weaker_lines: Vec<TransitionSpectrumInput>,
}

fn default_v_window() -> f64 {
    260.0
}
fn default_max_bic_components() -> usize {
    DEFAULT_MAX_BIC_COMPONENTS
}
fn default_delta_bic_threshold() -> f64 {
    DEFAULT_DELTA_BIC_THRESHOLD
}
fn default_null_test() -> bool {
    true
}

/// One point on the $\mathrm{BIC}(k)$ vs $N_{\rm comp}$ model-selection curve.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BicModelPoint {
    pub n_comp: usize,
    pub chi2: f64,
    pub chi2_red: f64,
    pub bic: f64,
    pub aic: f64,
    pub delta_bic: Option<f64>,
    pub converged: bool,
    pub selected: bool,
}

/// One fitted Voigt absorption component in the BIC-selected model.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct DeblendedComponent {
    pub index: usize,
    pub z_comp: f64,
    pub v_center_kms: f64,
    pub v_err_kms: f64,
    pub log10_n_cm2: f64,
    pub log_n_err_dex: f64,
    pub b_kms: f64,
    pub b_err_kms: f64,
    /// Rest-frame equivalent width of this component in the primary transition [mÅ].
    pub ew_rest_ma: f64,
    pub ew_rest_err_ma: f64,
    /// True when all fitted transitions for this component are optically thick/saturated
    /// (and not damped), so `log10_n_cm2` should be treated as a lower limit.
    #[serde(default)]
    pub is_saturated: bool,
}

/// Complete output of automatic BIC multi-component Voigt deblending.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct AutoDeblendResult {
    pub object_name: String,
    pub ion: String,
    pub redshift: f64,
    pub line_ids: Vec<String>,
    pub resolving_power: Option<f64>,
    pub optimal_n_comp: usize,
    pub delta_bic_threshold: f64,
    pub n_pix: usize,
    pub chi2: f64,
    pub chi2_red: f64,
    pub bic: f64,
    pub aic: f64,
    pub log10_n_total: f64,
    pub log10_n_total_err: f64,
    pub converged: bool,
    pub bic_curve: Vec<BicModelPoint>,
    /// $\mathrm{BIC}(0) = \chi^2_0$ of the no-absorption model when `null_test` was requested.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub bic_null: Option<f64>,
    pub components: Vec<DeblendedComponent>,
    pub transitions: Vec<TransitionFitOutput>,
    /// What the fit could not establish; includes the reasons of `column`.
    #[serde(default, skip_serializing_if = "Vec::is_empty")]
    pub warnings: Vec<String>,
    /// Whether the summed column is a measurement or a lower limit; absent without components.
    #[serde(default, skip_serializing_if = "Option::is_none")]
    pub column: Option<crate::voigt_fit::fit_check::ColumnCheck>,
    pub elapsed_ms: f64,
}

fn extract_transition_slice(
    wave_a: &[f64],
    flux_norm: &[f64],
    flux_norm_err: &[f64],
    line: &AtomicLineEntry,
    redshift: f64,
    v_window_kms: f64,
    resolving_power: Option<f64>,
) -> Option<TransitionSpectrumInput> {
    let lam_center = line.lambda_rest_a * (1.0 + redshift);
    let c_over_lam = C_KMS / lam_center.max(1e-6);
    let mut vel = Vec::new();
    let mut flx = Vec::new();
    let mut err = Vec::new();
    for i in 0..wave_a.len().min(flux_norm.len()).min(flux_norm_err.len()) {
        let v = (wave_a[i] - lam_center) * c_over_lam;
        if v.is_finite() && v.abs() <= v_window_kms && flux_norm[i].is_finite() {
            vel.push(v);
            flx.push(flux_norm[i]);
            err.push(flux_norm_err[i].max(1e-4));
        }
    }
    if vel.len() < 10 {
        return None;
    }
    Some(TransitionSpectrumInput {
        line_id: Some(line.id.to_string()),
        label: Some(line.label.to_string()),
        lambda_rest_a: Some(line.lambda_rest_a),
        f_osc: Some(line.f_osc),
        gamma_s: Some(line.gamma_s),
        vel_kms: vel,
        flux: flx,
        flux_err: err,
        resolving_power,
        lsf: None,
        redshift: Some(redshift),
    })
}

fn make_guess(v: f64, log_n: f64, b: f64) -> VoigtComponentGuess {
    VoigtComponentGuess {
        v_center_kms: v,
        log10_n_cm2: log_n.clamp(11.0, crate::voigt_fit::LOG_N_MAX),
        b_kms: b.clamp(3.0, 120.0),
        fixed: false,
        fix_v: false,
        fix_log_n: false,
        fix_b: false,
        tie_v_to: None,
        tie_b_to: None,
    }
}

/// Start of a one-component fit: the deepest point of the spectrum (smoothed over 3 pixels) and its apparent depth.
/// Where that point is not significant by itself and lies outside the most significant absorption of any width, as a
/// noise spike beside a shallow line does, that absorption.
pub(crate) fn deepest_start(t: &TransitionSpectrumInput) -> VoigtComponentGuess {
    // Seed column densities from the transition's own atomic data (every caller fills it).
    let lambda_cm = t.lambda_rest_a.unwrap_or(LINE_ID_CATALOG[7].lambda_rest_a) * 1e-8;
    let coeff_tau = SQRT_PI_E2_OVER_MEC * t.f_osc.unwrap_or(LINE_ID_CATALOG[7].f_osc) * lambda_cm;
    let (p_vel, p_flx) = (&t.vel_kms, &t.flux);
    let n_p = p_vel.len();
    let mut min_idx = n_p / 2;
    let mut min_sm = f64::INFINITY;
    for i in 1..(n_p - 1) {
        let f_sm = 0.25 * p_flx[i - 1] + 0.5 * p_flx[i] + 0.25 * p_flx[i + 1];
        if f_sm < min_sm {
            min_sm = f_sm;
            min_idx = i;
        }
    }
    let (mut v0, mut b0) = (p_vel[min_idx], 20.0);
    let err = |i: usize| t.flux_err.get(i).copied().unwrap_or(f64::INFINITY);
    let at = min_idx.max(1);
    let err_sm = (0.25 * err(at - 1)).hypot(0.5 * err(at)).hypot(0.25 * err(at + 1));
    if err_sm.is_nan() || 1.0 - min_sm <= WEAK_DETECTED_SIGMA * err_sm {
        if let Some((v, width, depth)) = most_significant_window(t).filter(|w| (w.0 - v0).abs() > 0.5 * w.1) {
            (v0, b0, min_sm) = (v, 0.5 * width, 1.0 - depth);
        }
    }
    let tau_pk = (-(min_sm.clamp(0.01, 0.96)).ln()).max(0.15);
    let log_n0 = ((tau_pk * b0 * 1e5) / coeff_tau.max(1e-24))
        .max(1e11)
        .log10()
        .clamp(11.5, 19.5);
    make_guess(v0, log_n0, b0)
}

/// Centre [km/s], width [km/s] and mean depth of the window with the most significant absorption, over widths of 2, 4,
/// 8... pixels up to half the spectrum.
fn most_significant_window(t: &TransitionSpectrumInput) -> Option<(f64, f64, f64)> {
    let px = usable(t);
    // running sums of the weights and of the weighted depths
    let mut sums = vec![(0.0, 0.0)];
    for &i in &px {
        let (w, d) = sums[sums.len() - 1];
        let wi = t.flux_err[i].powi(-2);
        sums.push((w + wi, d + wi * (1.0 - t.flux[i])));
    }
    let widths = std::iter::successors(Some(2), |k| Some(2 * k)).take_while(|k| 2 * k <= px.len());
    widths
        .flat_map(|k| (0..=px.len() - k).step_by((k / 4).max(1)).map(move |i| (i, i + k)))
        .map(|(i, j)| (i, j, sums[j].0 - sums[i].0, sums[j].1 - sums[i].1))
        .filter(|&(_, _, w, d)| w > 0.0 && d > 0.0)
        .max_by(|a, b| (a.3 / a.2.sqrt()).total_cmp(&(b.3 / b.2.sqrt())))
        .map(|(i, j, w, d)| {
            let (first, last) = (t.vel_kms[px[i]], t.vel_kms[px[j - 1]]);
            (0.5 * (first + last), (last - first).abs(), d / w)
        })
}

/// Find the deepest residual absorption trough across all fitted transitions (smoothed over 3 pixels).
fn find_deepest_residual_velocity(
    transitions: &[TransitionFitOutput],
    existing_vs: &[f64],
    min_sep_kms: f64,
) -> Option<(f64, f64)> {
    let primary = transitions.first()?;
    let n = primary.vel_kms.len();
    if n < 5 {
        return None;
    }

    // Accumulate significance-weighted positive absorption residual (model - obs) / err
    let mut score = vec![0.0_f64; n];
    let mut deficit = vec![0.0_f64; n];
    for tr in transitions {
        for (i, &vp) in primary.vel_kms.iter().enumerate() {
            // Find nearest velocity pixel in tr
            let j = tr
                .vel_kms
                .partition_point(|&v| v < vp)
                .min(tr.vel_kms.len().saturating_sub(1));
            if (tr.vel_kms[j] - vp).abs() < 12.0 {
                let d = tr.model_flux[j] - tr.flux_obs[j];
                let e = tr.flux_err[j].max(0.005);
                score[i] += d / e;
                deficit[i] = deficit[i].max(d);
            }
        }
    }

    // 3-pixel triangular smoothing evaluated on the fly without intermediate allocation
    let mut best_idx = None;
    let mut best_val = f64::NEG_INFINITY;
    for i in 2..(n - 2) {
        let v = primary.vel_kms[i];
        if existing_vs.iter().any(|&ev| (ev - v).abs() < min_sep_kms) {
            continue;
        }
        let sm_i = 0.25 * score[i - 1] + 0.5 * score[i] + 0.25 * score[i + 1];
        if sm_i > best_val {
            best_val = sm_i;
            best_idx = Some(i);
        }
    }
    best_idx.map(|idx| (primary.vel_kms[idx], deficit[idx].clamp(0.05, 0.95)))
}

fn sort_spectrum_ascending(
    x: Vec<f64>,
    y: Vec<f64>,
    err: Vec<f64>,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let n = x.len().min(y.len()).min(err.len());
    if n <= 1 || x[..n].windows(2).all(|w| w[0] <= w[1]) {
        return (x, y, err);
    }
    let mut order: Vec<usize> = (0..n).collect();
    order.sort_by(|&a, &b| x[a].total_cmp(&x[b]));
    let xs = order.iter().map(|&i| x[i]).collect();
    let ys = order.iter().map(|&i| y[i]).collect();
    let es = order.iter().map(|&i| err[i]).collect();
    (xs, ys, es)
}

/// [`crate::voigt_fit::fit_check`] on the weakest fitted transition: a joint fit has already met the others.
fn check_deblend(best: &crate::voigt_fit::VoigtLmResult, req: &AutoDeblendRequest) -> Option<crate::voigt_fit::fit_check::ColumnCheck> {
    let t = best.transitions.iter().min_by(|a, b| (a.f_osc * a.lambda_rest_a).total_cmp(&(b.f_osc * b.lambda_rest_a)))?;
    // resolving power and LSF of this line as the caller sent them
    let sent = req.transitions.iter().find(|i| {
        i.line_id.as_deref() == Some(t.line_id.as_str()) || i.lambda_rest_a.is_some_and(|l| (l - t.lambda_rest_a).abs() < 1e-6)
    });
    let line = TransitionSpectrumInput {
        line_id: Some(t.line_id.clone()),
        label: Some(t.label.clone()),
        lambda_rest_a: Some(t.lambda_rest_a),
        f_osc: Some(t.f_osc),
        gamma_s: Some(t.gamma_s),
        vel_kms: t.vel_kms.clone(),
        flux: t.flux_obs.clone(),
        flux_err: t.flux_err.clone(),
        resolving_power: sent.and_then(|i| i.resolving_power).or(best.resolving_power),
        lsf: sent.and_then(|i| i.lsf).or(best.lsf),
        redshift: Some(req.redshift),
    };
    let components: Vec<_> = best.components.iter().map(|c| (c.v_center_kms, c.log10_n_cm2, c.b_kms)).collect();
    Some(crate::voigt_fit::fit_check::check_column(&line, &components, req.weaker_lines.iter().cloned()))
}

/// [`auto_deblend_voigt`] on one spectrum, with the settings of the Spectra pane.
pub(crate) fn deblend_line(line: &TransitionSpectrumInput, max_components: usize) -> Result<AutoDeblendResult, String> {
    auto_deblend_voigt(&AutoDeblendRequest {
        wave_a: Vec::new(),
        flux_norm: Vec::new(),
        flux_norm_err: Vec::new(),
        preset: None,
        redshift: line.redshift.unwrap_or(0.0),
        line_ids: Vec::new(),
        resolving_power: line.resolving_power,
        v_window_kms: default_v_window(),
        max_components,
        delta_bic_threshold: DEFAULT_DELTA_BIC_THRESHOLD,
        object_name: None,
        transitions: vec![line.clone()],
        lsf: line.lsf,
        null_test: true,
        weaker_lines: Vec::new(),
    })
}

/// Automatically fit `1` to `max_components` (up to `6`) Voigt components jointly across
/// the requested transitions and select the optimal component count via
/// $\mathrm{BIC}(k) = \chi^2 + 3k \ln N_{\rm pix}$, stopping when $\Delta\mathrm{BIC} > -6$.
pub fn auto_deblend_voigt(req: &AutoDeblendRequest) -> Result<AutoDeblendResult, String> {
    let t0 = std::time::Instant::now();
    if !req.redshift.is_finite() || req.redshift <= -1.0 {
        return Err(format!(
            "Redshift must be finite and > -1.0, got {}",
            req.redshift
        ));
    }
    let max_k = req.max_components.clamp(1, 6);
    let delta_bic_thresh = if req.delta_bic_threshold.is_finite() {
        req.delta_bic_threshold.clamp(2.0, 30.0)
    } else {
        6.0
    };
    let v_win = if req.v_window_kms.is_finite() {
        req.v_window_kms.clamp(60.0, 1200.0)
    } else {
        300.0
    };

    // Resolve spectrum arrays (either supplied directly or from preset)
    let (wave_a, flux_norm, flux_norm_err, r_default, obj_default) = if !req.transitions.is_empty() {
        (
            Vec::new(),
            Vec::new(),
            Vec::new(),
            req.resolving_power,
            req.object_name
                .clone()
                .unwrap_or_else(|| "Sightline".to_string()),
        )
    } else if !req.wave_a.is_empty()
        && !req.flux_norm.is_empty()
    {
        let n = req.wave_a.len().min(req.flux_norm.len());
        let raw_err = if req.flux_norm_err.len() >= n {
            req.flux_norm_err[..n].to_vec()
        } else {
            vec![0.03; n]
        };
        let (ws, fs, es) =
            sort_spectrum_ascending(req.wave_a[..n].to_vec(), req.flux_norm[..n].to_vec(), raw_err);
        (
            ws,
            fs,
            es,
            req.resolving_power,
            req.object_name
                .clone()
                .unwrap_or_else(|| "Custom Spectrum".to_string()),
        )
    } else if let Some(ref pid) = req.preset {
        let preset = build_benchmark_spectrum(pid);
        let cont = estimate_continuum(
            &preset.wave_a,
            &preset.flux_raw,
            &preset.flux_err,
            &ContinuumConfig::default(),
        )?;
        (
            preset.wave_a,
            cont.flux_norm,
            cont.flux_norm_err,
            req.resolving_power.or(Some(preset.resolving_power)),
            req.object_name.clone().unwrap_or(preset.title),
        )
    } else {
        return Err("Provide either (wave_a, flux_norm, flux_norm_err) or a preset ID".into());
    };

    if req.line_ids.is_empty() && req.transitions.is_empty() {
        return Err("Provide at least one transition line_id to deblend".into());
    }
    if req.line_ids.len().max(req.transitions.len()) > MAX_VOIGT_FIT_TRANSITIONS {
        return Err(format!(
            "Too many transition line_ids ({}, maximum allowed is {MAX_VOIGT_FIT_TRANSITIONS})",
            req.line_ids.len().max(req.transitions.len())
        ));
    }

    let mut transitions: Vec<TransitionSpectrumInput> = Vec::new();
    let mut primary_ion = String::new();
    let mut resolved_ids: Vec<String> = Vec::new();

    for t in &req.transitions {
        let cat = t.line_id.as_deref().and_then(lookup_line);
        let lambda = t
            .lambda_rest_a
            .filter(|x| x.is_finite() && *x > 0.0)
            .or(cat.map(|c| c.lambda_rest_a));
        let f_osc = t
            .f_osc
            .filter(|x| x.is_finite() && *x > 0.0)
            .or(cat.map(|c| c.f_osc));
        let (Some(lambda), Some(f_osc)) = (lambda, f_osc) else {
            return Err("Each transition needs lambda_rest_a and f_osc, or a catalog line_id".into());
        };
        if t.vel_kms.len().min(t.flux.len()) < 5 {
            return Err("Each transition needs at least 5 velocity/flux pixels".into());
        }
        let id = t
            .line_id
            .clone()
            .or_else(|| t.label.clone())
            .unwrap_or_else(|| format!("LINE_{lambda:.2}"));
        if primary_ion.is_empty() {
            primary_ion = t.label.clone().unwrap_or_else(|| id.clone());
        }
        resolved_ids.push(id);
        let n_t = t.vel_kms.len().min(t.flux.len());
        let raw_t_err = if t.flux_err.len() >= n_t {
            t.flux_err[..n_t].to_vec()
        } else {
            vec![0.03; n_t]
        };
        let (vel_s, flux_s, err_s) = sort_spectrum_ascending(
            t.vel_kms[..n_t].to_vec(),
            t.flux[..n_t].to_vec(),
            raw_t_err,
        );
        transitions.push(TransitionSpectrumInput {
            lambda_rest_a: Some(lambda),
            f_osc: Some(f_osc),
            gamma_s: t.gamma_s.or(cat.map(|c| c.gamma_s)),
            vel_kms: vel_s,
            flux: flux_s,
            flux_err: err_s,
            ..t.clone()
        });
    }

    for lid in &req.line_ids {
        if !req.transitions.is_empty() {
            break;
        }
        if let Some(entry) = lookup_line(lid) {
            if let Some(slice) = extract_transition_slice(
                &wave_a,
                &flux_norm,
                &flux_norm_err,
                entry,
                req.redshift,
                v_win,
                r_default,
            ) {
                if primary_ion.is_empty() {
                    primary_ion = entry.ion.to_string();
                }
                resolved_ids.push(entry.id.to_string());
                transitions.push(slice);
            }
        }
    }

    if transitions.is_empty() {
        return Err(format!(
            "None of the requested lines {:?} have wavelength coverage at z = {:.5}",
            req.line_ids, req.redshift
        ));
    }

    let lambda_cm = transitions[0].lambda_rest_a.unwrap_or(LINE_ID_CATALOG[7].lambda_rest_a) * 1e-8;
    let coeff_tau =
        SQRT_PI_E2_OVER_MEC * transitions[0].f_osc.unwrap_or(LINE_ID_CATALOG[7].f_osc) * lambda_cm;

    let mut fit_results: Vec<crate::voigt_fit::VoigtLmResult> = Vec::with_capacity(max_k);
    let mut bic_points: Vec<BicModelPoint> = Vec::with_capacity(max_k);

    let mut current_guesses: Vec<VoigtComponentGuess> = vec![deepest_start(&transitions[0])];
    let mut optimal_idx = 0usize;

    let fit = |initial_components: Vec<VoigtComponentGuess>| {
        fit_voigt_lm(&VoigtLmRequest {
            transitions: transitions.clone(),
            resolving_power: r_default,
            lsf: req.lsf,
            redshift: Some(req.redshift),
            initial_components,
            max_iterations: Some(70),
            v_fit_min_kms: None,
            v_fit_max_kms: None,
            object_name: Some(obj_default.clone()),
        })
    };
    for k in 1..=max_k {
        // A damped trough is fitted from its wings; the thin start is for one that is not damped after all.
        let from_wings = damped_start(&transitions[0]).filter(|_| k == 1).and_then(|start| fit(vec![start]).ok());
        let mut best_fit_k = match from_wings {
            Some(wings) if wings.chi2_red < 1.5 => wings,
            wings => {
                let thin = fit(current_guesses.clone())?;
                wings.filter(|w| w.chi2 < thin.chi2).unwrap_or(thin)
            }
        };

        // For k >= 2, also test splitting the broadest previous component (classic VPFIT safeguard
        // against local minima on closely blended velocity profiles) and keep the lower-chi2 solution.
        if k >= 2 {
            if let Some(prev) = fit_results.last() {
                if let Some((wide_i, wide_c)) = prev
                    .components
                    .iter()
                    .enumerate()
                    .max_by(|a, b| a.1.b_kms.partial_cmp(&b.1.b_kms).unwrap_or(std::cmp::Ordering::Equal))
                {
                    let mut split_guesses: Vec<VoigtComponentGuess> = prev
                        .components
                        .iter()
                        .enumerate()
                        .filter(|&(idx, _)| idx != wide_i)
                        .map(|(_, c)| make_guess(c.v_center_kms, c.log10_n_cm2, c.b_kms))
                        .collect();
                    let offset = (0.45 * wide_c.b_kms).clamp(8.0, 35.0);
                    let half_log_n = wide_c.log10_n_cm2 - 0.301;
                    let sub_b = (0.65 * wide_c.b_kms).clamp(6.0, 60.0);
                    split_guesses.push(make_guess(wide_c.v_center_kms - offset, half_log_n, sub_b));
                    split_guesses.push(make_guess(wide_c.v_center_kms + offset, half_log_n, sub_b));

                    if let Ok(alt_fit) = fit(split_guesses) {
                        if alt_fit.chi2 < best_fit_k.chi2 {
                            best_fit_k = alt_fit;
                        }
                    }
                }
            }
        }

        // Exact BIC formula: BIC(k) = chi2 + 3*k * ln(N_pix)
        let n_pix_k = best_fit_k.n_data.max(1);
        let bic_k = best_fit_k.chi2 + (3 * k) as f64 * (n_pix_k as f64).ln();
        let aic_k = best_fit_k.chi2 + (6 * k) as f64;
        let delta_bic = bic_points.last().map(|prev| bic_k - prev.bic);

        bic_points.push(BicModelPoint {
            n_comp: k,
            chi2: best_fit_k.chi2,
            chi2_red: best_fit_k.chi2_red,
            bic: bic_k,
            aic: aic_k,
            delta_bic,
            converged: best_fit_k.converged,
            selected: false,
        });
        fit_results.push(best_fit_k);

        if k >= 2 {
            let db = delta_bic.unwrap_or(0.0);
            if db <= -delta_bic_thresh {
                optimal_idx = k - 1;
            } else {
                // Stopping criterion met (Delta BIC > -6): stop cleanly!
                break;
            }
        }

        // Prepare initial guesses for k + 1 by placing a new component at the deepest residual trough
        if k < max_k {
            let latest = fit_results.last().unwrap();
            let existing_vs: Vec<f64> = latest.components.iter().map(|c| c.v_center_kms).collect();
            let mut next_guesses: Vec<VoigtComponentGuess> = latest
                .components
                .iter()
                .map(|c| make_guess(c.v_center_kms, c.log10_n_cm2, c.b_kms))
                .collect();

            if let Some((v_new, def_new)) =
                find_deepest_residual_velocity(&latest.transitions, &existing_vs, 10.0)
            {
                let tau_new = (-(1.0 - def_new).clamp(0.05, 0.95).ln()).max(0.12);
                let b_new = 14.0;
                let log_n_new = ((tau_new * b_new * 1e5) / coeff_tau.max(1e-24))
                    .max(1e11)
                    .log10()
                    .clamp(11.5, 19.0);
                next_guesses.push(make_guess(v_new, log_n_new, b_new));
            } else {
                // Fallback: place at +15 km/s offset from component 0
                let v_fb = existing_vs.first().copied().unwrap_or(0.0) + 15.0;
                next_guesses.push(make_guess(v_fb, 12.8, 12.0));
            }
            current_guesses = next_guesses;
        }
    }

    // k = 0: no absorption, model F = 1 with no free parameters, so BIC(0) = chi2_0 on the same pixels.
    let bic_null = req.null_test.then(|| {
        fit_results[0]
            .transitions
            .iter()
            .flat_map(|t| t.flux_obs.iter().zip(t.flux_err.iter()))
            .filter(|(&f, &e)| f.is_finite() && e.is_finite() && e > 0.0)
            .map(|(&f, &e)| ((f - 1.0) / e).powi(2))
            .sum::<f64>()
    });
    if let Some(b0) = bic_null.filter(|&b0| b0.is_finite() && bic_points[0].bic - b0 > -delta_bic_thresh) {
        let mut transitions = fit_results[0].transitions.clone();
        for t in &mut transitions {
            t.residuals_sigma = t
                .flux_obs
                .iter()
                .zip(&t.flux_err)
                .map(|(&f, &e)| {
                    if f.is_finite() && e.is_finite() && e > 0.0 {
                        (f - 1.0) / e
                    } else {
                        0.0
                    }
                })
                .collect();
            t.model_flux = vec![1.0; t.model_flux.len()];
            t.component_fluxes.clear();
        }
        let n_pix = fit_results[0].n_data;
        return Ok(AutoDeblendResult {
            object_name: obj_default,
            ion: primary_ion,
            redshift: req.redshift,
            line_ids: resolved_ids,
            resolving_power: r_default,
            optimal_n_comp: 0,
            delta_bic_threshold: delta_bic_thresh,
            n_pix,
            chi2: b0,
            chi2_red: b0 / n_pix.max(1) as f64,
            bic: b0,
            aic: b0,
            log10_n_total: 0.0,
            log10_n_total_err: 0.0,
            converged: true,
            bic_curve: bic_points,
            bic_null,
            components: Vec::new(),
            transitions,
            warnings: Vec::new(),
            column: None,
            elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
        });
    }

    bic_points[optimal_idx].selected = true;
    let best = &fit_results[optimal_idx];
    let best_bic = &bic_points[optimal_idx];

    // Sort components by velocity for clean tabular presentation
    let mut comp_order: Vec<usize> = (0..best.components.len()).collect();
    comp_order.sort_by(|&a, &b| {
        best.components[a]
            .v_center_kms
            .partial_cmp(&best.components[b].v_center_kms)
            .unwrap_or(std::cmp::Ordering::Equal)
    });

    let primary_tr = &best.transitions[0];
    let n_pv = primary_tr.vel_kms.len();
    let dv_local: Vec<f64> = if n_pv >= 2 {
        let steps: Vec<f64> = primary_tr
            .vel_kms
            .windows(2)
            .map(|w| (w[1] - w[0]).abs())
            .filter(|&d| d.is_finite() && d > 0.0)
            .collect();
        let dv_med = if steps.is_empty() {
            2.0
        } else {
            median_f64(&steps).max(0.05)
        };
        let max_half = 2.0 * dv_med;
        (0..n_pv)
            .map(|i| {
                let left = if i > 0 {
                    (primary_tr.vel_kms[i] - primary_tr.vel_kms[i - 1]).abs()
                } else {
                    (primary_tr.vel_kms[1] - primary_tr.vel_kms[0]).abs()
                };
                let right = if i + 1 < n_pv {
                    (primary_tr.vel_kms[i + 1] - primary_tr.vel_kms[i]).abs()
                } else {
                    (primary_tr.vel_kms[n_pv - 1] - primary_tr.vel_kms[n_pv - 2]).abs()
                };
                let l_clamped = if left.is_finite() && left > 0.0 {
                    left.min(max_half)
                } else {
                    dv_med
                };
                let r_clamped = if right.is_finite() && right > 0.0 {
                    right.min(max_half)
                } else {
                    dv_med
                };
                0.5 * (l_clamped + r_clamped)
            })
            .collect()
    } else {
        vec![2.0; n_pv]
    };
    let ew_scale_ma = (primary_tr.lambda_rest_a / C_KMS) * 1000.0;
    let chi2_err_scale = best.chi2_red.max(1.0).sqrt();

    let mut deblended_comps: Vec<DeblendedComponent> = Vec::with_capacity(comp_order.len());
    for (out_idx, &src_idx) in comp_order.iter().enumerate() {
        let c = &best.components[src_idx];
        let z_comp = req.redshift + (1.0 + req.redshift) * c.v_center_kms / C_KMS;
        let (ew_rest_ma, ew_rest_err_ma) = if let Some(c_flux) =
            primary_tr.component_fluxes.get(src_idx)
        {
            let mut w_ma = 0.0_f64;
            let mut ew_var_ma2 = 0.0_f64;
            let mut n_win = 0usize;
            let win_half_v = (2.5 * c.b_kms).max(10.0);
            for (i, &f) in c_flux.iter().enumerate().take(n_pv) {
                let depth = (1.0 - f).max(0.0);
                let dv_i = dv_local[i];
                w_ma += depth * dv_i * ew_scale_ma;
                if depth > 0.01 || (primary_tr.vel_kms[i] - c.v_center_kms).abs() <= win_half_v {
                    let e_i = primary_tr
                        .flux_err
                        .get(i)
                        .copied()
                        .filter(|e| e.is_finite() && *e > 0.0)
                        .unwrap_or(0.03);
                    let sig_pix_ma = e_i * dv_i * ew_scale_ma;
                    ew_var_ma2 += sig_pix_ma * sig_pix_ma;
                    n_win += 1;
                }
            }
            let err_ma = if n_win > 0 {
                (ew_var_ma2.sqrt() * chi2_err_scale).max(0.1)
            } else {
                0.5
            };
            (w_ma, err_ma)
        } else {
            (0.0, 0.5)
        };

        // Flag component as saturated lower limit when all fitted transitions are optically
        // thick (line-centre tau0 >= 5 or core flux < 0.05) and not in the damped wing regime.
        let is_saturated = c.log10_n_cm2 < 19.0
            && !best.transitions.is_empty()
            && best.transitions.iter().all(|tr| {
                let tau0 = (1.4975e-15 * 10_f64.powf(c.log10_n_cm2) * tr.f_osc * tr.lambda_rest_a)
                    / c.b_kms.max(1e-3);
                let min_core_f = tr
                    .component_fluxes
                    .get(src_idx)
                    .map(|cf| {
                        tr.vel_kms
                            .iter()
                            .zip(cf.iter())
                            .filter(|(&v, _)| (v - c.v_center_kms).abs() <= c.b_kms.max(5.0))
                            .map(|(_, &f)| f)
                            .fold(f64::INFINITY, f64::min)
                    })
                    .unwrap_or(f64::INFINITY);
                tau0 >= 5.0 || min_core_f < 0.05
            });

        deblended_comps.push(DeblendedComponent {
            index: out_idx + 1,
            z_comp,
            v_center_kms: c.v_center_kms,
            v_err_kms: c.v_err_kms,
            log10_n_cm2: c.log10_n_cm2,
            log_n_err_dex: c.log_n_err_dex,
            b_kms: c.b_kms,
            b_err_kms: c.b_err_kms,
            ew_rest_ma,
            ew_rest_err_ma,
            is_saturated,
        });
    }

    let column = check_deblend(best, req);
    let reasons = column.iter().flat_map(|c| &c.reasons);
    let warnings = reasons.chain(&best.warnings).cloned().collect();

    Ok(AutoDeblendResult {
        object_name: obj_default,
        ion: primary_ion,
        redshift: req.redshift,
        line_ids: resolved_ids,
        resolving_power: r_default,
        optimal_n_comp: best_bic.n_comp,
        delta_bic_threshold: delta_bic_thresh,
        n_pix: best.n_data,
        chi2: best_bic.chi2,
        chi2_red: best_bic.chi2_red,
        bic: best_bic.bic,
        aic: best_bic.aic,
        log10_n_total: best.log10_n_total,
        log10_n_total_err: best.log10_n_total_err,
        converged: best.converged,
        bic_curve: bic_points,
        bic_null,
        components: deblended_comps,
        transitions: best.transitions.clone(),
        warnings,
        column,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

// ============================================================================
// 5. End-to-End Pipeline, Benchmark QSO Presets & Exporters
// ============================================================================

/// Metadata for a calibrated benchmark QSO spectrum preset.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinderPresetInfo {
    pub id: String,
    pub title: String,
    pub instrument: String,
    pub redshift_hint: f64,
    pub resolving_power: f64,
    pub snr: f64,
    pub wave_range_a: [f64; 2],
    pub description: String,
}

/// Generated benchmark QSO spectrum with true injected parameters for validation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BenchmarkSpectrum {
    pub id: String,
    pub title: String,
    pub instrument: String,
    pub resolving_power: f64,
    /// Continuum S/N per resolution element (FWHM = c / `resolving_power`); pixels narrower
    /// than the FWHM get the per-pixel S/N from `voigt::snr_per_pixel`.
    pub snr: f64,
    pub true_redshift: f64,
    pub wave_a: Vec<f64>,
    pub flux_raw: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub true_continuum: Vec<f64>,
}

/// Return catalog of all built-in calibrated QSO benchmark presets plus Active CGS Sightline.
pub fn builtin_finder_presets() -> Vec<FinderPresetInfo> {
    vec![
        FinderPresetInfo {
            id: "cos_ovi_civ".into(),
            title: "Demo: HST/COS Warm-Hot O VI + C IV System".into(),
            instrument: "HST/COS G130M + G160M".into(),
            redshift_hint: 0.2270,
            resolving_power: 18_000.0,
            snr: 28.0,
            wave_range_a: [1240.0, 1930.0],
            description: "Warm-hot multiphase CGM absorber at z = 0.2270 with 2-component O VI 1032/1038, H I Lyα/Lyβ, and C IV 1548/1551 on a sloped QSO power-law continuum.".into(),
        },
        FinderPresetInfo {
            id: "hires_mgii_feii".into(),
            title: "Demo: Keck/HIRES 2-Component Mg II + Fe II System".into(),
            instrument: "Keck/HIRES".into(),
            redshift_hint: 0.6540,
            resolving_power: 45_000.0,
            snr: 35.0,
            wave_range_a: [3915.0, 4670.0],
            description: "Cool photoionized CGM cloud complex at z = 0.6540 exhibiting cleanly separated 2-component Mg II 2796/2803 and Fe II 2383/2587/2600 multiplets.".into(),
        },
        FinderPresetInfo {
            id: "uves_civ_siiv".into(),
            title: "Demo: VLT/UVES Multi-Component C IV + Si IV Absorber".into(),
            instrument: "VLT/UVES".into(),
            redshift_hint: 1.4250,
            resolving_power: 50_000.0,
            snr: 34.0,
            wave_range_a: [3360.0, 3785.0],
            description: "High-z kinematic complex at z = 1.4250 featuring a 3-component C IV 1548/1551 + Si IV 1394/1403 outflowing CGM absorber.".into(),
        },
        FinderPresetInfo {
            id: "active_sightline".into(),
            title: "Active CGS Sightline".into(),
            instrument: "HaloSight 3D Raycast".into(),
            redshift_hint: 0.2500,
            resolving_power: 20_000.0,
            snr: 30.0,
            wave_range_a: [1250.0, 2000.0],
            description: "Stitches the live 3D simulation sightline spectra (O VI, C IV, Si IV, H I) into an observed-frame UV QSO spectrum for end-to-end blind recovery.".into(),
        },
    ]
}

/// Inject a multi-component Voigt absorber for a specific line ID onto an observed-frame
/// normalized flux array (multiplying transmission directly in wavelength space).
pub fn inject_line_components(
    wave_a: &[f64],
    flux_norm: &mut [f64],
    line_id: &str,
    redshift: f64,
    components: &[(f64, f64, f64)],
    resolving_power: Option<f64>,
) {
    if !redshift.is_finite() || redshift <= -1.0 {
        return;
    }
    let Some(entry) = lookup_line(line_id) else {
        return;
    };
    let n = wave_a.len().min(flux_norm.len());
    if n < 4 {
        return;
    }
    let wave_s = &wave_a[..n];
    let lam_c = entry.lambda_rest_a * (1.0 + redshift);
    // Find sub-slice within ±1400 km/s so evaluation stays fast even on long spectra
    let half_w = lam_c * (1400.0 / C_KMS);
    let lo = wave_s.partition_point(|&w| w < lam_c - half_w);
    let hi = wave_s.partition_point(|&w| w <= lam_c + half_w);
    if hi <= lo + 3 {
        return;
    }
    let vel: Vec<f64> = wave_s[lo..hi]
        .iter()
        .map(|&w| C_KMS * (w - lam_c) / lam_c)
        .collect();
    let trans = evaluate_voigt_transition_flux(
        entry.lambda_rest_a,
        entry.f_osc,
        entry.gamma_s,
        &vel,
        components,
        resolving_power,
    );
    for (k, &f_t) in trans.iter().enumerate() {
        flux_norm[lo + k] *= f_t;
    }
}

/// Build a calibrated synthetic QSO benchmark spectrum with realistic sloped continuum,
/// multi-ion Voigt doublets, LSF convolution, and deterministic photon noise.
pub fn build_benchmark_spectrum(preset_id: &str) -> BenchmarkSpectrum {
    match preset_id.trim().to_ascii_lowercase().as_str() {
        "hires_mgii_feii" => {
            let z = 0.6540;
            let r = 45_000.0;
            let snr = 35.0;
            // Constant velocity grid dv = 4.0 km/s across 3915..4670 Å (~13,000 pixels? Keep ~2800 pix with dv=18 -> wait: for R=45000 FWHM=6.7 km/s we want dv ~ 2.2 km/s around lines, or ~4500 pix across 3915..4670 -> let's compute: ln(4670/3915)*c / 4500 = 11.7 km/s; for clean R=45k Mg II+Fe II, let's span 3925..4665 at 8000 pixels -> dv = 6.5 km/s, or 3930..4655 with 6000 pixels -> dv = 8.4 km/s? Even better: 4.5 km/s takes only ~11,500 pixels and takes <12 ms in Rust!)
            // Wait: 11,500 pixels in JSON would be ~350 KB, slightly heavy for canvas/JSON. Let's check:
            // At dv = 8.0 km/s (6400 pixels? Still 6400): what if we span focused wavelength range covering Fe II 2383, 2587, 2600 + Mg II 2796, 2803:
            // At z = 0.6540:
            //   Fe II 2382.77 -> 3941.10 Å
            //   Fe II 2586.65 -> 4278.32 Å
            //   Fe II 2600.17 -> 4300.69 Å
            //   Mg II 2796.35 -> 4625.17 Å
            //   Mg II 2803.53 -> 4637.04 Å
            // Span 3925..4655 -> c * ln(4655/3925) = 51,140 km/s. With 5200 pixels -> dv = 9.8 km/s (actually R=25k..35k resolves b=12-16 km/s cleanly!). Or with 6400 pixels -> dv = 8.0 km/s!
            // Let's use 4800 log-spaced pixels (dv = 10.6 km/s, Nyquist resolves b >= 11 km/s cleanly, and fast < 8 ms in Rust + compact JSON!).
            // And use component b = 14 and 18 km/s separated by 58 km/s!
            let w_min = 3925.0_f64;
            let w_max = 4655.0_f64;
            let n_pix = 4800usize;
            let d_ln = (w_max / w_min).ln() / ((n_pix - 1) as f64);
            let wave_a: Vec<f64> = (0..n_pix)
                .map(|i| w_min * ((i as f64) * d_ln).exp())
                .collect();
            let true_continuum: Vec<f64> = wave_a
                .iter()
                .map(|&w| {
                    let u = (w - w_min) / (w_max - w_min);
                    1.32 - 0.34 * u + 0.08 * (u - 0.45).powi(2)
                        + 0.06 * (-((u - 0.62) / 0.22).powi(2)).exp()
                })
                .collect();
            let mut flux_norm = vec![1.0_f64; n_pix];
            let mgii_comps = [(-26.0, 13.05, 14.0), (32.0, 12.78, 17.5)];
            let feii_comps = [(-26.0, 13.15, 13.5), (32.0, 12.85, 16.5)];
            inject_line_components(&wave_a, &mut flux_norm, "MgII_2796", z, &mgii_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "MgII_2803", z, &mgii_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "FeII_2600", z, &feii_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "FeII_2587", z, &feii_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "FeII_2383", z, &feii_comps, Some(r));

            let (noisy_norm, err_norm) = apply_photon_noise(&flux_norm, snr, 5402);
            let flux_raw: Vec<f64> = noisy_norm
                .iter()
                .zip(true_continuum.iter())
                .map(|(&f, &c)| f * c)
                .collect();
            let flux_err: Vec<f64> = err_norm
                .iter()
                .zip(true_continuum.iter())
                .map(|(&e, &c)| e * c)
                .collect();
            BenchmarkSpectrum {
                id: "hires_mgii_feii".into(),
                title: "Demo: Keck/HIRES 2-Component Mg II + Fe II System".into(),
                instrument: "Keck/HIRES".into(),
                resolving_power: r,
                snr,
                true_redshift: z,
                wave_a,
                flux_raw,
                flux_err,
                true_continuum,
            }
        }
        "uves_civ_siiv" => {
            let z = 1.4250;
            let r = 50_000.0;
            let snr = 34.0;
            // At z = 1.4250:
            //   Si IV 1393.76 -> 3379.87 Å
            //   Si IV 1402.77 -> 3401.72 Å
            //   C IV  1548.20 -> 3754.39 Å
            //   C IV  1550.78 -> 3760.64 Å
            // Span 3360..3785 -> c * ln(3785/3360) = 35,700 km/s; 4400 pixels -> dv = 8.1 km/s!
            let w_min = 3360.0_f64;
            let w_max = 3785.0_f64;
            let n_pix = 4400usize;
            let d_ln = (w_max / w_min).ln() / ((n_pix - 1) as f64);
            let wave_a: Vec<f64> = (0..n_pix)
                .map(|i| w_min * ((i as f64) * d_ln).exp())
                .collect();
            let true_continuum: Vec<f64> = wave_a
                .iter()
                .map(|&w| {
                    let u = (w - w_min) / (w_max - w_min);
                    1.45 - 0.38 * u + 0.11 * (u - 0.5).powi(2)
                })
                .collect();
            let mut flux_norm = vec![1.0_f64; n_pix];
            let civ_comps = [
                (-48.0, 13.72, 13.5),
                (4.0, 14.05, 16.0),
                (56.0, 13.58, 14.0),
            ];
            let siiv_comps = [
                (-48.0, 13.15, 13.0),
                (4.0, 13.45, 15.0),
                (56.0, 13.02, 13.5),
            ];
            inject_line_components(&wave_a, &mut flux_norm, "CIV_1548", z, &civ_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "CIV_1551", z, &civ_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "SiIV_1394", z, &siiv_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "SiIV_1403", z, &siiv_comps, Some(r));

            let (noisy_norm, err_norm) = apply_photon_noise(&flux_norm, snr, 5403);
            let flux_raw: Vec<f64> = noisy_norm
                .iter()
                .zip(true_continuum.iter())
                .map(|(&f, &c)| f * c)
                .collect();
            let flux_err: Vec<f64> = err_norm
                .iter()
                .zip(true_continuum.iter())
                .map(|(&e, &c)| e * c)
                .collect();
            BenchmarkSpectrum {
                id: "uves_civ_siiv".into(),
                title: "Demo: VLT/UVES Multi-Component C IV + Si IV Absorber".into(),
                instrument: "VLT/UVES".into(),
                resolving_power: r,
                snr,
                true_redshift: z,
                wave_a,
                flux_raw,
                flux_err,
                true_continuum,
            }
        }
        _ => {
            // Default: HST/COS Warm-Hot O VI + C IV System (z = 0.2270)
            // At z = 0.2270:
            //   H I  Lyβ 1025.72 -> 1258.56 Å
            //   O VI 1031.93     -> 1266.17 Å
            //   O VI 1037.62     -> 1273.16 Å
            //   H I  Lyα 1215.67 -> 1491.63 Å
            //   C IV 1548.20     -> 1899.65 Å
            //   C IV 1550.78     -> 1902.81 Å
            // Span 1245..1925 Å -> 5000 log-spaced pixels -> dv = 26 km/s? Wait: COS G130M FWHM = 17 km/s, so let's keep dv ~ 12 km/s (around 10k) or focus 1245..1920 at 6500 pixels -> dv = 20 km/s. Actually 130,000 / 8000 = 16 km/s. Wait: let's check warm-hot O VI b-values: broad O VI has b = 28..45 km/s and narrow O VI has b = 18..22 km/s! At 6500 pixels dv = 20 km/s is a bit coarse for 18 km/s; at 9000 pixels dv = 14.5 km/s -> super crisp! And 9000 pixels in Rust runs in ~10 ms! Wait: even better, let's check JSON size: 9000 floats * 4 arrays ~ 300 KB (still tiny), or we can use 6000 pixels spanning 1245..1920 -> dv = 21.6 km/s with warm-hot b = 28 km/s & 42 km/s! Let's check: with dv = 16 km/s (8000 pixels) or let's make it 6400 pixels (dv = 20.3 km/s) and b = 26, 36 km/s -> FWHM = 43 and 60 km/s -> 2.1 to 3.0 pixels per FWHM (super well-resolved!).
            // Actually wait: let's use 7200 pixels -> dv = 18.0 km/s, with O VI components at v = -38 (b=24, logN=14.18) and v = +34 (b=36, logN=14.32) — classic warm-hot COS-Halos absorber!
            let z = 0.2270;
            let r = 18_000.0;
            let snr = 28.0;
            let w_min = 1245.0_f64;
            let w_max = 1922.0_f64;
            let n_pix = 7200usize;
            let d_ln = (w_max / w_min).ln() / ((n_pix - 1) as f64);
            let wave_a: Vec<f64> = (0..n_pix)
                .map(|i| w_min * ((i as f64) * d_ln).exp())
                .collect();
            let true_continuum: Vec<f64> = wave_a
                .iter()
                .map(|&w| {
                    let u = (w - w_min) / (w_max - w_min);
                    1.55 - 0.42 * u + 0.14 * (u - 0.5).powi(2)
                        + 0.08 * (-((u - 0.36) / 0.18).powi(2)).exp()
                })
                .collect();
            let mut flux_norm = vec![1.0_f64; n_pix];
            let ovi_comps = [(-38.0, 14.18, 24.0), (34.0, 14.32, 34.0)];
            let civ_comps = [(-38.0, 13.85, 22.0), (34.0, 13.72, 28.0)];
            let hi_comps = [(-38.0, 14.45, 28.0), (34.0, 14.25, 36.0)];
            inject_line_components(&wave_a, &mut flux_norm, "OVI_1032", z, &ovi_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "OVI_1038", z, &ovi_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "CIV_1548", z, &civ_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "CIV_1551", z, &civ_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "HI_1216", z, &hi_comps, Some(r));
            inject_line_components(&wave_a, &mut flux_norm, "HI_1026", z, &hi_comps, Some(r));

            let (noisy_norm, err_norm) = apply_photon_noise(&flux_norm, snr, 5401);
            let flux_raw: Vec<f64> = noisy_norm
                .iter()
                .zip(true_continuum.iter())
                .map(|(&f, &c)| f * c)
                .collect();
            let flux_err: Vec<f64> = err_norm
                .iter()
                .zip(true_continuum.iter())
                .map(|(&e, &c)| e * c)
                .collect();
            BenchmarkSpectrum {
                id: "cos_ovi_civ".into(),
                title: "Demo: HST/COS Warm-Hot O VI + C IV System".into(),
                instrument: "HST/COS G130M + G160M".into(),
                resolving_power: r,
                snr,
                true_redshift: z,
                wave_a,
                flux_raw,
                flux_err,
                true_continuum,
            }
        }
    }
}

/// Parsed 1D spectrum columns `(wave_a, flux, flux_err)`.
pub type ParsedBlindSpectrum = (Vec<f64>, Vec<f64>, Vec<f64>);

/// Parse an ASCII / CSV / TSV 1D spectrum (`wavelength [Å], flux[, flux_err]`).
pub fn parse_blind_spectrum_text(text: &str) -> Result<ParsedBlindSpectrum, String> {
    let mut wave = Vec::new();
    let mut flux = Vec::new();
    let mut err = Vec::new();
    let mut any_missing_err = false;

    for raw_line in text.lines() {
        let line = raw_line.trim();
        if line.is_empty()
            || line.starts_with('#')
            || line.starts_with('!')
            || line.starts_with("//")
        {
            continue;
        }
        let tokens: Vec<&str> = line
            .split(|c: char| c == ',' || c == '\t' || c == ';' || c.is_whitespace())
            .filter(|s| !s.is_empty())
            .collect();
        if tokens.len() < 2 {
            continue;
        }
        let Ok(w) = tokens[0].parse::<f64>() else {
            continue;
        };
        let Ok(f) = tokens[1].parse::<f64>() else {
            continue;
        };
        if !w.is_finite() || !f.is_finite() || w <= 0.0 {
            continue;
        }
        wave.push(w);
        flux.push(f);
        if let Some(e) = tokens.get(2).and_then(|t| t.parse::<f64>().ok()) {
            if e.is_finite() && e > 0.0 {
                err.push(e);
            } else {
                any_missing_err = true;
                err.push(f64::NAN);
            }
        } else {
            any_missing_err = true;
            err.push(f64::NAN);
        }
    }

    if wave.len() < 16 {
        return Err(
            "Uploaded spectrum must contain at least 16 valid (wavelength_A, flux[, err]) rows"
                .into(),
        );
    }

    // Sort by wavelength ascending if needed
    let mut order: Vec<usize> = (0..wave.len()).collect();
    order.sort_by(|&a, &b| wave[a].partial_cmp(&wave[b]).unwrap_or(std::cmp::Ordering::Equal));
    let wave_s: Vec<f64> = order.iter().map(|&i| wave[i]).collect();
    let flux_s: Vec<f64> = order.iter().map(|&i| flux[i]).collect();
    let mut err_s: Vec<f64> = order.iter().map(|&i| err[i]).collect();

    if any_missing_err {
        let sigma = estimate_der_sigma(&flux_s);
        for e in &mut err_s {
            if !e.is_finite() || *e <= 0.0 {
                *e = sigma;
            }
        }
    }

    Ok((wave_s, flux_s, err_s))
}

/// Request payload for end-to-end blind absorption-line finding & doublet redshift identification.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlindFindRequest {
    #[serde(default)]
    pub preset: Option<String>,
    #[serde(default)]
    pub text: Option<String>,
    #[serde(default)]
    pub wave_a: Vec<f64>,
    #[serde(default)]
    pub flux_raw: Vec<f64>,
    #[serde(default)]
    pub flux_err: Vec<f64>,
    #[serde(default)]
    pub object_name: Option<String>,
    #[serde(default)]
    pub resolving_power: Option<f64>,
    #[serde(default = "default_sigma_thresh")]
    pub sigma_thresh: f64,
    #[serde(default = "default_poly_order")]
    pub poly_order: usize,
    #[serde(default = "default_vel_tol")]
    pub doublet_vel_tol_kms: f64,
    #[serde(default = "default_auto_deblend_top")]
    pub auto_deblend_top: bool,
    #[serde(default = "default_max_bic_components")]
    pub max_components: usize,
    #[serde(default = "default_delta_bic_threshold")]
    pub delta_bic_threshold: f64,
}

fn default_sigma_thresh() -> f64 {
    DEFAULT_SIGMA_THRESH
}
fn default_vel_tol() -> f64 {
    60.0
}
fn default_auto_deblend_top() -> bool {
    true
}

impl Default for BlindFindRequest {
    fn default() -> Self {
        Self {
            preset: Some("cos_ovi_civ".into()),
            text: None,
            wave_a: Vec::new(),
            flux_raw: Vec::new(),
            flux_err: Vec::new(),
            object_name: None,
            resolving_power: None,
            sigma_thresh: DEFAULT_SIGMA_THRESH,
            poly_order: DEFAULT_CONTINUUM_POLY_ORDER,
            doublet_vel_tol_kms: 60.0,
            auto_deblend_top: true,
            max_components: DEFAULT_MAX_BIC_COMPONENTS,
            delta_bic_threshold: DEFAULT_DELTA_BIC_THRESHOLD,
        }
    }
}

/// Complete response from the automated blind absorption-line finder pipeline.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct BlindFindResult {
    pub source_id: String,
    pub object_name: String,
    pub instrument: String,
    pub resolving_power: Option<f64>,
    pub wave_a: Vec<f64>,
    pub flux_raw: Vec<f64>,
    pub flux_err: Vec<f64>,
    pub continuum: ContinuumEstimate,
    pub matched_filter: MatchedFilterResult,
    pub systems: Vec<CandidateAbsorberSystem>,
    pub top_deblend: Option<AutoDeblendResult>,
    pub elapsed_ms: f64,
}

/// Execute the full blind absorption-line finder pipeline:
/// continuum estimation -> multi-scale matched-filter detection -> doublet redshift ranking
/// -> optional automatic BIC Voigt deblending of the top-ranked candidate system.
pub fn run_blind_finder(req: &BlindFindRequest) -> Result<BlindFindResult, String> {
    let t0 = std::time::Instant::now();

    let (source_id, object_name, instrument, r_opt, wave_a, flux_raw, flux_err) =
        if !req.wave_a.is_empty() && !req.flux_raw.is_empty() {
            let n = req.wave_a.len().min(req.flux_raw.len());
            let raw_err = if req.flux_err.len() >= n {
                req.flux_err[..n].to_vec()
            } else {
                vec![estimate_der_sigma(&req.flux_raw[..n]); n]
            };
            let (ws, fs, es) = sort_spectrum_ascending(
                req.wave_a[..n].to_vec(),
                req.flux_raw[..n].to_vec(),
                raw_err,
            );
            (
                req.preset
                    .clone()
                    .unwrap_or_else(|| "custom_arrays".to_string()),
                req.object_name
                    .clone()
                    .unwrap_or_else(|| "Custom 1D Spectrum".to_string()),
                "User Spectrum".to_string(),
                req.resolving_power.or(Some(25_000.0)),
                ws,
                fs,
                es,
            )
        } else if let Some(txt) = req.text.as_deref().map(str::trim).filter(|s| !s.is_empty()) {
            let (w, f, e) = parse_blind_spectrum_text(txt)?;
            (
                "uploaded_ascii".to_string(),
                req.object_name
                    .clone()
                    .unwrap_or_else(|| "Uploaded ASCII/CSV Spectrum".to_string()),
                "Uploaded 1D Spectrum".to_string(),
                req.resolving_power.or(Some(25_000.0)),
                w,
                f,
                e,
            )
        } else {
            let pid = req.preset.as_deref().unwrap_or("cos_ovi_civ");
            let b = build_benchmark_spectrum(pid);
            (
                b.id,
                req.object_name.clone().unwrap_or(b.title),
                b.instrument,
                req.resolving_power.or(Some(b.resolving_power)),
                b.wave_a,
                b.flux_raw,
                b.flux_err,
            )
        };

    let cont_cfg = ContinuumConfig {
        poly_order: req.poly_order,
        ..ContinuumConfig::default()
    };
    let continuum = estimate_continuum(&wave_a, &flux_raw, &flux_err, &cont_cfg)?;
    let matched_filter = detect_absorption_lines(
        &wave_a,
        &continuum.flux_norm,
        &continuum.flux_norm_err,
        req.sigma_thresh,
        DEFAULT_FILTER_SCALES_KMS,
    );
    let systems = identify_doublet_systems(&matched_filter.detections, req.doublet_vel_tol_kms);

    let top_deblend = if req.auto_deblend_top {
        if let Some(top_sys) = systems.first() {
            auto_deblend_voigt(&AutoDeblendRequest {
                weaker_lines: Vec::new(),
                wave_a: wave_a.clone(),
                flux_norm: continuum.flux_norm.clone(),
                flux_norm_err: continuum.flux_norm_err.clone(),
                preset: None,
                redshift: top_sys.z_abs,
                line_ids: top_sys.primary_line_ids.clone(),
                resolving_power: r_opt,
                v_window_kms: 260.0,
                max_components: req.max_components,
                delta_bic_threshold: req.delta_bic_threshold,
                object_name: Some(object_name.clone()),
                transitions: Vec::new(),
                lsf: None,
                null_test: true,
            })
            .ok()
        } else {
            None
        }
    } else {
        None
    };

    Ok(BlindFindResult {
        source_id,
        object_name,
        instrument,
        resolving_power: r_opt,
        wave_a,
        flux_raw,
        flux_err,
        continuum,
        matched_filter,
        systems,
        top_deblend,
        elapsed_ms: t0.elapsed().as_secs_f64() * 1000.0,
    })
}

/// Export input payload for CSV and ApJ `deluxetable*` line-list generation.
#[derive(Debug, Clone, Serialize, Deserialize)]
pub struct FinderExportPayload {
    pub object_name: String,
    #[serde(default)]
    pub instrument: String,
    #[serde(default)]
    pub systems: Vec<CandidateAbsorberSystem>,
    #[serde(default)]
    pub deblend: Option<AutoDeblendResult>,
}

/// Escape a CSV cell per RFC-4180 (quoting values containing `,`, `"`, `\r`, or `\n`).
fn escape_csv_cell(raw: &str) -> String {
    if raw.contains([',', '"', '\r', '\n']) {
        format!("\"{}\"", raw.replace('"', "\"\""))
    } else {
        raw.to_string()
    }
}

/// Strip CR/LF from text interpolated into single-line `#` CSV comment headers.
fn sanitize_csv_comment(raw: &str) -> String {
    raw.chars()
        .map(|c| if c == '\r' || c == '\n' { ' ' } else { c })
        .collect()
}

/// Format a finite float with fixed precision for CSV, returning empty string for NaN/Inf.
fn fmt_csv_f64(val: f64, decimals: usize) -> String {
    if val.is_finite() {
        format!("{val:.decimals$}")
    } else {
        String::new()
    }
}

/// Format a finite float for LaTeX, returning `\nodata` if non-finite.
fn fmt_latex_f64(val: f64, decimals: usize) -> String {
    if val.is_finite() {
        format!("{val:.decimals$}")
    } else {
        "\\nodata".to_string()
    }
}

/// Format a signed `val ± err` pair in LaTeX math mode, returning `\nodata` if non-finite.
fn fmt_latex_pm(val: f64, err: f64, decimals: usize, signed: bool) -> String {
    if val.is_finite() && err.is_finite() {
        if signed {
            format!("${val:+.decimals$} \\pm {err:.decimals$}$")
        } else {
            format!("${val:.decimals$} \\pm {err:.decimals$}$")
        }
    } else if val.is_finite() {
        if signed {
            format!("${val:+.decimals$}$")
        } else {
            format!("${val:.decimals$}$")
        }
    } else {
        "\\nodata".to_string()
    }
}

/// Format fitted Voigt components (and/or blind-identified systems) as a publication CSV line list.
pub fn format_blind_finder_csv(payload: &FinderExportPayload) -> String {
    let mut out = String::with_capacity(2048);
    let _ = writeln!(
        out,
        "# HaloSight Wave 54A Blind Absorption-Line Finder & BIC Voigt Deblender"
    );
    let _ = writeln!(
        out,
        "# Target: {} | Instrument: {}",
        sanitize_csv_comment(&payload.object_name),
        if payload.instrument.is_empty() {
            "QSO Spectrum".to_string()
        } else {
            sanitize_csv_comment(&payload.instrument)
        }
    );
    let _ = writeln!(
        out,
        "z_abs,ion,comp_idx,z_comp,v_kms,v_err_kms,log10_N_cm2,log10_N_err_dex,b_kms,b_err_kms,W_rest_mA,W_rest_err_mA,chi2_red,bic"
    );

    if let Some(ref deb) = payload.deblend {
        let ion_csv = escape_csv_cell(&deb.ion);
        for c in &deb.components {
            let _ = writeln!(
                out,
                "{},{},{},{},{},{},{},{},{},{},{},{},{},{}",
                fmt_csv_f64(deb.redshift, 6),
                ion_csv,
                c.index,
                fmt_csv_f64(c.z_comp, 6),
                fmt_csv_f64(c.v_center_kms, 2),
                fmt_csv_f64(c.v_err_kms, 2),
                fmt_csv_f64(c.log10_n_cm2, 3),
                fmt_csv_f64(c.log_n_err_dex, 3),
                fmt_csv_f64(c.b_kms, 2),
                fmt_csv_f64(c.b_err_kms, 2),
                fmt_csv_f64(c.ew_rest_ma, 1),
                fmt_csv_f64(c.ew_rest_err_ma, 1),
                fmt_csv_f64(deb.chi2_red, 3),
                fmt_csv_f64(deb.bic, 2)
            );
        }
    } else {
        for sys in &payload.systems {
            for (idx, ml) in sys.matched_lines.iter().enumerate() {
                let _ = writeln!(
                    out,
                    "{},{},{},{},{},0.00,0.000,0.000,0.00,0.00,{},{},0.000,0.00",
                    fmt_csv_f64(sys.z_abs, 6),
                    escape_csv_cell(&ml.ion),
                    idx + 1,
                    fmt_csv_f64(sys.z_abs, 6),
                    fmt_csv_f64(ml.delta_v_kms, 2),
                    fmt_csv_f64(ml.ew_rest_ma, 1),
                    fmt_csv_f64(ml.ew_rest_err_ma, 1)
                );
            }
        }
    }
    out
}

/// Format fitted Voigt components as an AAS/ApJ `deluxetable*` LaTeX table ready for manuscript inclusion.
pub fn format_blind_finder_apj_latex(payload: &FinderExportPayload) -> String {
    let mut out = String::with_capacity(2048);
    let safe_obj = crate::text_util::escape_latex(&payload.object_name);
    let _ = writeln!(out, "\\begin{{deluxetable*}}{{llcccccc}}");
    let _ = writeln!(out, "\\tabletypesize{{\\footnotesize}}");
    let _ = writeln!(
        out,
        "\\tablecaption{{Automated Blind Absorption-Line Identification \\& BIC Voigt Deblending for {safe_obj}\\label{{tab:blind_voigt}}}}"
    );
    let _ = writeln!(out, "\\tablehead{{");
    let _ = writeln!(
        out,
        "  \\colhead{{$z_{{\\rm abs}}$}} & \\colhead{{Ion / Comp}} & \\colhead{{$v_k$}} & \\colhead{{$\\log_{{10}} N_k$}} & \\colhead{{$b_k$}} & \\colhead{{$W_r$}} & \\colhead{{$\\chi^2_\\nu$}} & \\colhead{{BIC}} \\\\"
    );
    let _ = writeln!(
        out,
        "  \\colhead{{}} & \\colhead{{}} & \\colhead{{($\\mathrm{{km\\,s^{{-1}}}}$)}} & \\colhead{{($\\mathrm{{cm^{{-2}}}}$)}} & \\colhead{{($\\mathrm{{km\\,s^{{-1}}}}$)}} & \\colhead{{($\\mathrm{{m\\AA}}$)}} & \\colhead{{}} & \\colhead{{}}"
    );
    let _ = writeln!(out, "}}");
    let _ = writeln!(out, "\\startdata");

    if let Some(ref deb) = payload.deblend {
        let safe_ion = crate::text_util::escape_latex(&deb.ion);
        let chi2_s = fmt_latex_f64(deb.chi2_red, 2);
        let bic_s = fmt_latex_f64(deb.bic, 1);
        for c in &deb.components {
            let _ = writeln!(
                out,
                "  {} & {} (c{}) & {} & {} & {} & {} & {} & {} \\\\",
                fmt_latex_f64(c.z_comp, 5),
                safe_ion,
                c.index,
                fmt_latex_pm(c.v_center_kms, c.v_err_kms, 1, true),
                fmt_latex_pm(c.log10_n_cm2, c.log_n_err_dex, 2, false),
                fmt_latex_pm(c.b_kms, c.b_err_kms, 1, false),
                fmt_latex_pm(c.ew_rest_ma, c.ew_rest_err_ma, 1, false),
                chi2_s,
                bic_s
            );
        }
        let _ = writeln!(out, "\\hline");
        let _ = writeln!(
            out,
            "  {} & {} Total ($N_{{\\rm comp}}={}$) & \\nodata & {} & \\nodata & \\nodata & {} & {} \\\\",
            fmt_latex_f64(deb.redshift, 5),
            safe_ion,
            deb.optimal_n_comp,
            fmt_latex_pm(deb.log10_n_total, deb.log10_n_total_err, 2, false),
            chi2_s,
            bic_s
        );
    } else {
        for sys in &payload.systems {
            for ml in &sys.matched_lines {
                let dv_s = if ml.delta_v_kms.is_finite() {
                    format!("${:+.1}$", ml.delta_v_kms)
                } else {
                    "\\nodata".to_string()
                };
                let _ = writeln!(
                    out,
                    "  {} & {} & {} & \\nodata & \\nodata & {} & \\nodata & \\nodata \\\\",
                    fmt_latex_f64(sys.z_abs, 5),
                    crate::text_util::escape_latex(&ml.label),
                    dv_s,
                    fmt_latex_pm(ml.ew_rest_ma, ml.ew_rest_err_ma, 1, false)
                );
            }
        }
    }

    let _ = writeln!(out, "\\enddata");
    let _ = writeln!(
        out,
        "\\tablecomments{{Generated by HaloSight Wave 54A Blind Absorption-Line Finder \\& BIC Multi-Component Voigt Deblender ($\\mathrm{{BIC}} = \\chi^2 + 3k\\ln N_{{\\rm pix}}$, stopping at $\\Delta\\mathrm{{BIC}} > -6$).}}"
    );
    let _ = writeln!(out, "\\end{{deluxetable*}}");
    out
}

/// Build an observed-frame QSO spectrum from an active CGS 3D `GasSnapshot` sightline
/// by synthesizing `O VI`, `C IV`, `Si IV`, and `H I` absorption profiles at `redshift`
/// (default `0.2500`) on a sloped UV continuum with photon noise.
pub fn synthesize_active_sightline_spectrum(
    snapshot: &crate::snapshot::GasSnapshot,
    index: &crate::raycast::SpatialIndex,
    redshift: f64,
    snr: f64,
    resolving_power: f64,
) -> BenchmarkSpectrum {
    use crate::ionization::IonId;
    use crate::raycast::RaySpec;
    use crate::voigt::{synthesize_ion_spectrum, SynthesisConfig};

    let z = if redshift.is_finite() {
        redshift.clamp(0.05, 3.0)
    } else {
        0.25
    };
    let r = if resolving_power.is_finite() {
        resolving_power.clamp(5_000.0, 100_000.0)
    } else {
        20_000.0
    };
    let snr = if snr.is_finite() {
        snr.clamp(5.0, 100.0)
    } else {
        30.0
    };

    let r_vir = snapshot.meta.rvir_kpc.max(50.0);
    let b_kpc = 0.25 * r_vir;
    let ray = RaySpec {
        origin_kpc: [b_kpc, 0.0, -1.5 * r_vir],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 3.0 * r_vir,
        step_kpc: None,
        num_samples: Some(256),
        redshift: Some(z),
        hubble_flow: false,
    };
    let rc = index.cast_ray(snapshot, &ray);
    let syn_cfg = SynthesisConfig {
        v_min_kms: -400.0,
        v_max_kms: 400.0,
        // 0.25 km/s: the 23 km/s output pixels below average exp(-tau) over this grid.
        num_pixels: 3201,
        b_turb_kms: crate::voigt::DEFAULT_B_TURB_KMS,
        resolving_power: Some(r),
        lsf: None,
        redshift: z,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 5409,
        run_voigt_fit: false,
    };

    let w_min = 1015.0 * (1.0 + z);
    let w_max = 1575.0 * (1.0 + z);
    let n_pix = 5600usize;
    let d_ln = (w_max / w_min).ln() / ((n_pix - 1) as f64);
    let wave_a: Vec<f64> = (0..n_pix)
        .map(|i| w_min * ((i as f64) * d_ln).exp())
        .collect();
    let true_continuum: Vec<f64> = wave_a
        .iter()
        .map(|&w| {
            let u = (w - w_min) / (w_max - w_min);
            1.48 - 0.36 * u + 0.09 * (u - 0.5).powi(2)
        })
        .collect();

    let mut flux_norm = vec![1.0_f64; n_pix];
    let half_pix = 0.5 * C_KMS * d_ln;
    let ion_pairs: &[(IonId, &[(&str, f64)])] = &[
        (IonId::OVI, &[("OVI_1032", 1.0), ("OVI_1038", 0.5)]),
        (IonId::CIV, &[("CIV_1548", 1.0), ("CIV_1551", 0.5)]),
        (IonId::SiIV, &[("SiIV_1394", 1.0), ("SiIV_1403", 0.5)]),
        (IonId::HI, &[("HI_1216", 1.0), ("HI_1026", 0.160)]),
    ];

    let mut any_strong = false;
    for &(ion, lines) in ion_pairs {
        let spec = synthesize_ion_spectrum(ion, &rc.samples, &syn_cfg);
        let peak_tau = spec.tau.iter().copied().fold(0.0_f64, f64::max);
        if peak_tau < 0.03 {
            continue;
        }
        any_strong = true;
        for &(line_id, f_scale) in lines {
            let Some(entry) = lookup_line(line_id) else {
                continue;
            };
            let lam_c = entry.lambda_rest_a * (1.0 + z);
            let half_w = lam_c * (420.0 / C_KMS);
            let lo = wave_a.partition_point(|&w| w < lam_c - half_w);
            let hi = wave_a.partition_point(|&w| w <= lam_c + half_w);
            for k in lo..hi {
                let v = C_KMS * (wave_a[k] - lam_c) / lam_c;
                let a = spec.velocity_kms.partition_point(|&x| x < v - half_pix);
                let b = spec.velocity_kms.partition_point(|&x| x < v + half_pix);
                if a < b {
                    let sum: f64 = spec.tau[a..b].iter().map(|t| (-(t * f_scale).min(500.0)).exp()).sum();
                    flux_norm[k] *= sum / (b - a) as f64;
                }
            }
        }
    }

    if !any_strong {
        // Ensure a physically meaningful CGM detection if snapshot sightline had zero column
        let fallback = [(-22.0, 14.05, 22.0), (28.0, 13.82, 26.0)];
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1548", z, &fallback, Some(r));
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1551", z, &fallback, Some(r));
        inject_line_components(&wave_a, &mut flux_norm, "OVI_1032", z, &fallback, Some(r));
        inject_line_components(&wave_a, &mut flux_norm, "OVI_1038", z, &fallback, Some(r));
    } else {
        let dv = C_KMS * d_ln;
        flux_norm = convolve_lsf(&flux_norm, dv, r);
    }

    // `snr` is per resolution element (FWHM = c/R), as in `SynthesisConfig::snr`.
    let snr_pix = crate::voigt::snr_per_pixel(snr, C_KMS * d_ln, Some(r));
    let (noisy_norm, err_norm) = apply_photon_noise(&flux_norm, snr_pix, 5409);
    let flux_raw: Vec<f64> = noisy_norm
        .iter()
        .zip(true_continuum.iter())
        .map(|(&f, &c)| f * c)
        .collect();
    let flux_err: Vec<f64> = err_norm
        .iter()
        .zip(true_continuum.iter())
        .map(|(&e, &c)| e * c)
        .collect();

    BenchmarkSpectrum {
        id: "active_sightline".into(),
        title: format!("Active Sightline ({})", snapshot.meta.name),
        instrument: "CGS 3D Raycast".into(),
        resolving_power: r,
        snr,
        true_redshift: z,
        wave_a,
        flux_raw,
        flux_err,
        true_continuum,
    }
}

/// Generate a pure flat Gaussian white-noise spectrum (for false-positive verification).
pub fn synthesize_flat_noise_spectrum(
    w_min: f64,
    w_max: f64,
    n_pix: usize,
    snr: f64,
    seed: u64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let mut rng = SplitMix64::new(seed);
    let d_ln = (w_max / w_min).ln() / ((n_pix.max(2) - 1) as f64);
    let wave_a: Vec<f64> = (0..n_pix)
        .map(|i| w_min * ((i as f64) * d_ln).exp())
        .collect();
    let sigma = 1.0 / snr.max(1.0);
    let mut flux = Vec::with_capacity(n_pix);
    let mut err = Vec::with_capacity(n_pix);
    for _ in 0..n_pix {
        flux.push(1.0 + rng.next_gaussian() * sigma);
        err.push(sigma);
    }
    (wave_a, flux, err)
}

// ============================================================================
// Comprehensive Unit Tests
// ============================================================================

#[cfg(test)]
mod tests {
    use super::*;

    /// Noise off the centre of a broad shallow line moves the start only when it lies outside that line.
    #[test]
    fn the_fit_starts_at_the_deepest_pixel_unless_that_is_noise_beside_the_line() {
        let start = |spike: f64| {
            let vel_kms: Vec<f64> = (-100..=100).map(|i| 5.0 * i as f64).collect();
            let depth = |v: f64| if v.abs() < 81.0 { 0.2 } else { 0.0 } + if (v - spike).abs() < 6.0 { 0.25 } else { 0.0 };
            let flux: Vec<f64> = vel_kms.iter().map(|&v| 1.0 - depth(v)).collect();
            let t = serde_json::json!({"line_id": "CIV_1548", "lambda_rest_a": 1548.2, "f_osc": 0.19, "vel_kms": vel_kms,
                "flux_err": vec![0.2; flux.len()], "flux": flux});
            deepest_start(&serde_json::from_value(t).unwrap())
        };
        let (inside, outside) = (start(40.0), start(300.0));
        assert_eq!((inside.v_center_kms, inside.b_kms), (40.0, 20.0));
        assert!(outside.v_center_kms.abs() < 20.0 && outside.b_kms > 40.0, "{outside:?}");
    }

    #[test]
    fn test_recover_2comp_civ_doublet_with_exact_bic_selection() {
        // Synthesize a 2-component C IV 1548/1551 doublet at z_true = 1.2345 on a sloped continuum
        let z_true = 1.2345;
        let r = 45_000.0;
        let snr = 45.0;
        let w_min = 3440.0_f64;
        let w_max = 3485.0_f64;
        let n_pix = 900usize;
        let d_ln = (w_max / w_min).ln() / ((n_pix - 1) as f64);
        let wave_a: Vec<f64> = (0..n_pix)
            .map(|i| w_min * ((i as f64) * d_ln).exp())
            .collect();
        let true_cont: Vec<f64> = wave_a
            .iter()
            .map(|&w| {
                let u = (w - w_min) / (w_max - w_min);
                1.40 - 0.28 * u + 0.06 * u * u
            })
            .collect();

        let true_comps = [(-28.0, 13.85, 13.0), (26.0, 13.62, 16.0)];
        let mut flux_norm = vec![1.0_f64; n_pix];
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1548", z_true, &true_comps, Some(r));
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1551", z_true, &true_comps, Some(r));

        let (noisy_norm, err_norm) = apply_photon_noise(&flux_norm, snr, 202601);
        let flux_raw: Vec<f64> = noisy_norm
            .iter()
            .zip(true_cont.iter())
            .map(|(&f, &c)| f * c)
            .collect();
        let flux_err: Vec<f64> = err_norm
            .iter()
            .zip(true_cont.iter())
            .map(|(&e, &c)| e * c)
            .collect();

        let res = run_blind_finder(&BlindFindRequest {
            preset: None,
            text: None,
            wave_a,
            flux_raw,
            flux_err,
            object_name: Some("Synthetic 2-Comp C IV".into()),
            resolving_power: Some(r),
            sigma_thresh: 4.0,
            poly_order: 3,
            doublet_vel_tol_kms: 60.0,
            auto_deblend_top: true,
            max_components: 5,
            delta_bic_threshold: 6.0,
        })
        .expect("blind finder should succeed");

        assert!(
            !res.systems.is_empty(),
            "Expected C IV doublet system to be identified"
        );
        let top = &res.systems[0];
        assert_eq!(top.primary_ion, "C IV");
        let dz = (top.z_abs - z_true).abs();
        assert!(
            dz < 1e-4,
            "Expected |Delta z| < 1e-4, got {dz:.6} (z_obs={:.6}, z_true={:.6})",
            top.z_abs,
            z_true
        );

        let deb = res
            .top_deblend
            .as_ref()
            .expect("Expected automatic BIC Voigt deblend");
        assert_eq!(
            deb.optimal_n_comp, 2,
            "Expected BIC to select exactly 2 components over 1 and 3, got {} (curve: {:?})",
            deb.optimal_n_comp, deb.bic_curve
        );
        // Verify BIC(2) < BIC(1) and BIC(2) <= BIC(3) + 6
        let bic1 = deb.bic_curve.iter().find(|p| p.n_comp == 1).unwrap().bic;
        let bic2 = deb.bic_curve.iter().find(|p| p.n_comp == 2).unwrap().bic;
        let bic3 = deb.bic_curve.iter().find(|p| p.n_comp == 3).unwrap().bic;
        assert!(bic2 < bic1 - 6.0, "BIC(2)={bic2} should beat BIC(1)={bic1}");
        assert!(
            bic3 - bic2 > -6.0,
            "BIC(3)={bic3} should not beat BIC(2)={bic2} by > 6"
        );

        // Verify recovered column densities within 0.1 dex (stricter than 0.15 dex)
        let d_log_n0 = (deb.components[0].log10_n_cm2 - true_comps[0].1).abs();
        let d_log_n1 = (deb.components[1].log10_n_cm2 - true_comps[1].1).abs();
        assert!(
            d_log_n0 < 0.10 && d_log_n1 < 0.10,
            "Expected |Delta log N| < 0.10 dex, got ({d_log_n0:.3}, {d_log_n1:.3})"
        );
    }

    #[test]
    fn test_recover_2comp_mgii_doublet_with_continuum_slope_and_noise() {
        let z_true = 0.6540;
        let r = 45_000.0;
        let snr = 40.0;
        let w_min = 4605.0_f64;
        let w_max = 4660.0_f64;
        let n_pix = 900usize;
        let d_ln = (w_max / w_min).ln() / ((n_pix - 1) as f64);
        let wave_a: Vec<f64> = (0..n_pix)
            .map(|i| w_min * ((i as f64) * d_ln).exp())
            .collect();
        let true_cont: Vec<f64> = wave_a
            .iter()
            .map(|&w| {
                let u = (w - w_min) / (w_max - w_min);
                1.25 + 0.35 * u - 0.08 * u * u
            })
            .collect();

        let true_comps = [(-24.0, 12.95, 11.5), (28.0, 12.72, 14.5)];
        let mut flux_norm = vec![1.0_f64; n_pix];
        inject_line_components(&wave_a, &mut flux_norm, "MgII_2796", z_true, &true_comps, Some(r));
        inject_line_components(&wave_a, &mut flux_norm, "MgII_2803", z_true, &true_comps, Some(r));

        let (noisy_norm, err_norm) = apply_photon_noise(&flux_norm, snr, 202602);
        let flux_raw: Vec<f64> = noisy_norm
            .iter()
            .zip(true_cont.iter())
            .map(|(&f, &c)| f * c)
            .collect();
        let flux_err: Vec<f64> = err_norm
            .iter()
            .zip(true_cont.iter())
            .map(|(&e, &c)| e * c)
            .collect();

        let res = run_blind_finder(&BlindFindRequest {
            preset: None,
            text: None,
            wave_a,
            flux_raw,
            flux_err,
            object_name: Some("Synthetic 2-Comp Mg II".into()),
            resolving_power: Some(r),
            sigma_thresh: 4.0,
            poly_order: 3,
            doublet_vel_tol_kms: 60.0,
            auto_deblend_top: true,
            max_components: 5,
            delta_bic_threshold: 6.0,
        })
        .expect("blind finder should succeed on Mg II");

        assert!(!res.systems.is_empty());
        let top = &res.systems[0];
        assert_eq!(top.primary_ion, "Mg II");
        let dz = (top.z_abs - z_true).abs();
        assert!(dz < 1e-4, "Expected |Delta z| < 1e-4 for Mg II, got {dz:.6}");
        assert!(
            top.doublet_checks
                .iter()
                .any(|d| d.ion == "Mg II" && d.ratio_consistent),
            "Expected consistent Mg II 2796/2803 EW ratio"
        );

        let deb = res.top_deblend.as_ref().expect("Expected Mg II deblend");
        assert_eq!(
            deb.optimal_n_comp, 2,
            "Expected BIC to select 2 Mg II components, got {}",
            deb.optimal_n_comp
        );
        let d_log_n0 = (deb.components[0].log10_n_cm2 - true_comps[0].1).abs();
        let d_log_n1 = (deb.components[1].log10_n_cm2 - true_comps[1].1).abs();
        assert!(
            d_log_n0 < 0.10 && d_log_n1 < 0.10,
            "Expected Mg II |Delta log N| < 0.10 dex, got ({d_log_n0:.3}, {d_log_n1:.3})"
        );
    }

    #[test]
    fn test_zero_false_positives_on_flat_gaussian_noise_at_5sigma() {
        let (wave_a, flux_raw, flux_err) =
            synthesize_flat_noise_spectrum(1250.0, 1650.0, 2000, 30.0, 998877);
        let cont = estimate_continuum(&wave_a, &flux_raw, &flux_err, &ContinuumConfig::default())
            .expect("continuum fit on flat noise");
        let mf = detect_absorption_lines(
            &wave_a,
            &cont.flux_norm,
            &cont.flux_norm_err,
            5.0,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert_eq!(
            mf.detections.len(),
            0,
            "Expected 0 false-positive detections at 5-sigma on pure Gaussian noise, got {:?}",
            mf.detections
        );
    }

    #[test]
    fn test_all_three_qso_presets_and_exporters() {
        for (pid, expected_ion, expected_z) in [
            ("cos_ovi_civ", "O VI", 0.2270),
            ("hires_mgii_feii", "Mg II", 0.6540),
            ("uves_civ_siiv", "C IV", 1.4250),
        ] {
            let res = run_blind_finder(&BlindFindRequest {
                preset: Some(pid.into()),
                ..BlindFindRequest::default()
            })
            .expect("preset blind find should succeed");
            assert!(
                !res.systems.is_empty(),
                "Preset {pid} should detect candidate systems"
            );
            let top = &res.systems[0];
            assert!(
                (top.z_abs - expected_z).abs() < 5e-4,
                "Preset {pid}: expected z ~ {expected_z}, got {}",
                top.z_abs
            );
            assert!(
                top.matched_lines.iter().any(|l| l.ion == expected_ion),
                "Preset {pid}: expected matched ion {expected_ion}"
            );
            let deb = res.top_deblend.as_ref().expect("preset top deblend");
            assert!(deb.optimal_n_comp >= 2);
            let payload = FinderExportPayload {
                object_name: res.object_name.clone(),
                instrument: res.instrument.clone(),
                systems: res.systems.clone(),
                deblend: res.top_deblend.clone(),
            };
            let csv = format_blind_finder_csv(&payload);
            let tex = format_blind_finder_apj_latex(&payload);
            assert!(csv.contains("log10_N_cm2"));
            assert!(tex.contains("\\begin{deluxetable*}"));
            assert!(tex.contains("\\end{deluxetable*}"));
        }
    }

    #[test]
    fn test_doublet_seed_specs_optically_thin_ew_ratios_include_lambda_squared() {
        for spec in DOUBLET_SEED_SPECS {
            let l_short = lookup_line(spec.short_id)
                .unwrap_or_else(|| panic!("Missing catalog entry for {}", spec.short_id));
            let l_long = lookup_line(spec.long_id)
                .unwrap_or_else(|| panic!("Missing catalog entry for {}", spec.long_id));
            let (l_strong, l_weak) = if spec.short_is_strong {
                (l_short, l_long)
            } else {
                (l_long, l_short)
            };
            let exact_thin_ratio = (l_strong.f_osc * l_strong.lambda_rest_a.powi(2))
                / (l_weak.f_osc * l_weak.lambda_rest_a.powi(2));
            assert!(
                exact_thin_ratio >= 1.0,
                "{}: short_is_strong={} inverted; exact f*lambda^2 ratio = {:.4}",
                spec.name,
                spec.short_is_strong,
                exact_thin_ratio
            );
            assert!(
                (spec.thin_ratio_strong_over_weak - exact_thin_ratio).abs() < 5e-4,
                "{}: expected f*lambda^2 ratio {:.4}, got {:.4}",
                spec.name,
                exact_thin_ratio,
                spec.thin_ratio_strong_over_weak
            );
        }

        // Spot-check wide-separation multiplets where (lambda_strong / lambda_weak)^2 is large
        let find_ratio = |name: &str| {
            DOUBLET_SEED_SPECS
                .iter()
                .find(|s| s.name == name)
                .unwrap_or_else(|| panic!("Missing spec {name}"))
                .thin_ratio_strong_over_weak
        };
        assert!((find_ratio("H I Lyβ/Lyα") - 7.3926).abs() < 1e-4);
        assert!((find_ratio("Fe II 2344/2600") - 2.5836).abs() < 1e-4);
        assert!((find_ratio("Fe II 2383/2600") - 1.1225).abs() < 1e-4);
        assert!((find_ratio("Fe II 2587/2600") - 3.5009).abs() < 1e-4);

        // Verify an optically-thin H I Ly-alpha / Ly-beta pair (EW ratio = 7.3926)
        // is classified as consistent and optically thin by identify_doublet_systems.
        let z_true = 0.2500_f64;
        let lya = lookup_line("HI_1216").unwrap();
        let lyb = lookup_line("HI_1026").unwrap();
        let ew_lyb_obs = 0.040_f64;
        let ew_lya_obs = ew_lyb_obs * 7.3926;
        let lam_lyb = lyb.lambda_rest_a * (1.0 + z_true);
        let lam_lya = lya.lambda_rest_a * (1.0 + z_true);
        let detections = vec![
            DetectedLine {
                index: 0,
                lambda_obs_a: lam_lyb,
                lambda_err_a: 0.01,
                lambda_min_a: lam_lyb - 0.15,
                lambda_max_a: lam_lyb + 0.15,
                pix_start: 10,
                pix_end: 20,
                significance_sigma: 8.0,
                best_scale_kms: 20.0,
                ew_obs_a: ew_lyb_obs,
                ew_obs_err_a: 0.004,
                fwhm_a: 0.19,
                fwhm_kms: 45.0,
                v_min_kms: -35.0,
                v_max_kms: 35.0,
                flux_min: 0.80,
                peak_tau_a: -(0.80_f64).ln(),
            },
            DetectedLine {
                index: 1,
                lambda_obs_a: lam_lya,
                lambda_err_a: 0.01,
                lambda_min_a: lam_lya - 0.25,
                lambda_max_a: lam_lya + 0.25,
                pix_start: 100,
                pix_end: 120,
                significance_sigma: 22.0,
                best_scale_kms: 20.0,
                ew_obs_a: ew_lya_obs,
                ew_obs_err_a: 0.010,
                fwhm_a: 0.23,
                fwhm_kms: 45.0,
                v_min_kms: -50.0,
                v_max_kms: 50.0,
                flux_min: 0.45,
                peak_tau_a: -(0.45_f64).ln(),
            },
        ];
        let systems = identify_doublet_systems(&detections, 60.0);
        assert!(
            !systems.is_empty(),
            "Expected H I Ly-beta/Ly-alpha system to be identified"
        );
        let hi_check = systems[0]
            .doublet_checks
            .iter()
            .find(|c| c.doublet_name == "H I Lyβ/Lyα")
            .expect("Expected H I Ly-beta/Ly-alpha doublet check");
        assert!(hi_check.ratio_consistent);
        assert_eq!(hi_check.regime_label, "Optically thin multiplet");
        assert!((hi_check.expected_thin_ratio - 7.3926).abs() < 1e-4);
    }

    #[test]
    fn test_scale_invariant_continuum_and_blind_finder_physical_flux() {
        let base = build_benchmark_spectrum("cos_ovi_civ");
        let cfg = ContinuumConfig::default();
        let cont_unit = estimate_continuum(&base.wave_a, &base.flux_raw, &base.flux_err, &cfg)
            .expect("unit-scale continuum fit should succeed");

        // Verify strict scale invariance across real UV/optical physical flux scales (1e-17..1e-13 erg/s/cm^2/A)
        for &scale in &[1e-17_f64, 1e-15, 1e-13] {
            let f_scaled: Vec<f64> = base.flux_raw.iter().map(|&f| f * scale).collect();
            let e_scaled: Vec<f64> = base.flux_err.iter().map(|&e| e * scale).collect();
            let cont_s = estimate_continuum(&base.wave_a, &f_scaled, &e_scaled, &cfg)
                .unwrap_or_else(|err| panic!("continuum fit failed at scale {scale:.0e}: {err}"));

            assert_eq!(cont_s.kept_mask, cont_unit.kept_mask);
            assert!(
                (cont_s.continuum_chi2_red - cont_unit.continuum_chi2_red).abs() < 1e-9,
                "chi2_red mismatch at scale {scale:.0e}: {} vs {}",
                cont_s.continuum_chi2_red,
                cont_unit.continuum_chi2_red
            );
            let rel_rms_err = (cont_s.continuum_rms / scale - cont_unit.continuum_rms).abs()
                / cont_unit.continuum_rms.max(1e-12);
            assert!(
                rel_rms_err < 1e-9,
                "continuum_rms did not scale linearly at {scale:.0e}: rel_err={rel_rms_err:.3e}"
            );

            for i in 0..base.wave_a.len() {
                let rel_c_err = (cont_s.continuum[i] / scale - cont_unit.continuum[i]).abs()
                    / cont_unit.continuum[i].abs().max(1e-12);
                assert!(
                    rel_c_err < 1e-9,
                    "continuum[{i}] did not scale linearly at {scale:.0e}: rel_err={rel_c_err:.3e}"
                );
                assert!(
                    (cont_s.flux_norm[i] - cont_unit.flux_norm[i]).abs() < 1e-9,
                    "flux_norm[{i}] not invariant at {scale:.0e}: {} vs {}",
                    cont_s.flux_norm[i],
                    cont_unit.flux_norm[i]
                );
                assert!(
                    (cont_s.flux_norm_err[i] - cont_unit.flux_norm_err[i]).abs() < 1e-9,
                    "flux_norm_err[{i}] not invariant at {scale:.0e}: {} vs {}",
                    cont_s.flux_norm_err[i],
                    cont_unit.flux_norm_err[i]
                );
            }
        }

        // Verify 2-column ASCII parsing (no error column) at 1e-15 erg/s/cm^2/A estimates physical DER_SNR
        let phys_scale = 1e-15_f64;
        let mut ascii_2col = String::from("# wave_A flux_erg_s_cm2_A\n");
        for (&w, &f) in base.wave_a.iter().zip(base.flux_raw.iter()) {
            ascii_2col.push_str(&format!("{w:.4} {:.8e}\n", f * phys_scale));
        }
        let (_w_p, f_p, e_p) =
            parse_blind_spectrum_text(&ascii_2col).expect("2-column physical ASCII parse");
        let med_f = median_f64(&f_p);
        assert!(
            e_p[0] > 0.0 && e_p[0] < med_f * 0.25 && e_p[0] > med_f * 1e-4,
            "Expected physical DER_SNR error scaled to ~{:.2e}, got {:.2e}",
            med_f * 0.03,
            e_p[0]
        );

        // End-to-end blind finder at 1e-15 erg/s/cm^2/A (both with explicit flux_err and empty flux_err)
        let f_phys: Vec<f64> = base.flux_raw.iter().map(|&f| f * phys_scale).collect();
        let e_phys: Vec<f64> = base.flux_err.iter().map(|&e| e * phys_scale).collect();
        for (label, err_vec) in [("with_err", e_phys), ("no_err", Vec::new())] {
            let res = run_blind_finder(&BlindFindRequest {
                preset: None,
                text: None,
                wave_a: base.wave_a.clone(),
                flux_raw: f_phys.clone(),
                flux_err: err_vec,
                object_name: Some(format!("Physical Flux COS ({label})")),
                resolving_power: Some(base.resolving_power),
                sigma_thresh: DEFAULT_SIGMA_THRESH,
                poly_order: DEFAULT_CONTINUUM_POLY_ORDER,
                doublet_vel_tol_kms: 60.0,
                auto_deblend_top: false,
                max_components: 3,
                delta_bic_threshold: 6.0,
            })
            .unwrap_or_else(|e| panic!("run_blind_finder failed at 1e-15 ({label}): {e}"));
            assert!(
                !res.systems.is_empty(),
                "Expected detections at 1e-15 erg/s/cm^2/A ({label})"
            );
            let top = &res.systems[0];
            assert!(
                (top.z_abs - 0.2270).abs() < 5e-4,
                "Expected z ~ 0.2270 at 1e-15 ({label}), got {}",
                top.z_abs
            );
            assert!(
                top.matched_lines.iter().any(|l| l.ion == "O VI"),
                "Expected O VI match at 1e-15 ({label})"
            );
        }
    }

    #[test]
    fn detect_absorption_lines_falls_back_when_all_filter_scales_are_invalid() {
        let wave: Vec<f64> = (0..64).map(|i| 4000.0 + 0.1 * i as f64).collect();
        let flux = vec![1.0_f64; 64];
        let err = vec![0.02_f64; 64];

        for invalid_scales in [&[0.5][..], &[600.0][..], &[f64::NAN, -5.0, f64::INFINITY][..]] {
            let res = detect_absorption_lines(&wave, &flux, &err, 4.0, invalid_scales);
            assert_eq!(res.filter_scales_kms, DEFAULT_FILTER_SCALES_KMS);
            assert_eq!(res.snr_profile.len(), 64);
            assert_eq!(res.best_scale_kms.len(), 64);
        }
    }

    #[test]
    fn identify_doublet_systems_handles_non_contiguous_and_duplicate_detection_indices() {
        let z_true = 0.5000_f64;
        let mk_det = |index: usize, lambda_rest_a: f64, ew_obs_a: f64| {
            let lam = lambda_rest_a * (1.0 + z_true);
            DetectedLine {
                index,
                lambda_obs_a: lam,
                lambda_err_a: 0.02,
                lambda_min_a: lam - 0.5,
                lambda_max_a: lam + 0.5,
                pix_start: 8,
                pix_end: 12,
                significance_sigma: 12.0,
                best_scale_kms: 25.0,
                ew_obs_a,
                ew_obs_err_a: 0.02,
                fwhm_a: 0.6,
                fwhm_kms: 45.0,
                v_min_kms: -40.0,
                v_max_kms: 40.0,
                flux_min: 0.55,
                peak_tau_a: 0.60,
            }
        };

        // Non-contiguous indices exceeding detections.len() (previously panicked on out-of-bounds)
        let dets_oob = vec![mk_det(42, 2796.354, 0.60), mk_det(99, 2803.531, 0.35)];
        let sys_oob = identify_doublet_systems(&dets_oob, 60.0);
        assert_eq!(sys_oob.len(), 1);
        assert!((sys_oob[0].z_abs - z_true).abs() < 1e-4);
        let mut matched_indices: Vec<usize> = sys_oob[0]
            .matched_lines
            .iter()
            .map(|m| m.detection_index)
            .collect();
        matched_indices.sort_unstable();
        assert_eq!(matched_indices, vec![42, 99]);

        // Duplicate det.index values should not alias each other in used_det
        let dets_dup = vec![mk_det(7, 2796.354, 0.60), mk_det(7, 2803.531, 0.35)];
        let sys_dup = identify_doublet_systems(&dets_dup, 60.0);
        assert_eq!(sys_dup.len(), 1);
        assert_eq!(sys_dup[0].matched_lines.len(), 2);
    }

    #[test]
    fn blind_finder_batch8_continuum_and_matched_filter_parity() {
        // 1. Verify stack-allocated continuum fitter recovers a smooth quadratic continuum with
        //    injected absorption lines cleanly and matches exact polynomial values.
        let n = 240usize;
        let wave: Vec<f64> = (0..n).map(|i| 4000.0 + (i as f64) * 0.25).collect();
        let mut flux = Vec::with_capacity(n);
        let flux_err = vec![0.02_f64; n];
        for &w in &wave {
            let x = (w - 4000.0) / 60.0;
            let cont = 2.0 + 0.4 * x - 0.15 * x * x;
            // Inject two Gaussian absorption dips (one interior, one near boundary)
            let dip1 = 0.65 * (-((w - 4030.0) / 0.45).powi(2)).exp();
            let dip2 = 0.50 * (-((w - 4002.0) / 0.35).powi(2)).exp();
            flux.push(cont * (1.0 - dip1 - dip2));
        }
        let cfg = ContinuumConfig {
            poly_order: 3,
            ..Default::default()
        };
        let est = estimate_continuum(&wave, &flux, &flux_err, &cfg).expect("continuum fit");
        // Check continuum accuracy away from the two dips
        for i in 0..n {
            if (wave[i] - 4030.0).abs() > 3.0 && (wave[i] - 4002.0).abs() > 3.0 {
                let x = (wave[i] - 4000.0) / 60.0;
                let true_cont = 2.0 + 0.4 * x - 0.15 * x * x;
                assert!(
                    (est.continuum[i] - true_cont).abs() < 1e-3,
                    "continuum mismatch at i={i}: got {} vs {}",
                    est.continuum[i],
                    true_cont
                );
            }
        }

        // 2. Verify split interior/boundary matched filter matches direct naive loop to <= 1e-12
        let scales = [15.0_f64, 40.0_f64];
        let det = detect_absorption_lines(&wave, &est.flux_norm, &est.flux_norm_err, 4.0, &scales);
        assert!(
            det.detections.len() >= 2,
            "expected both injected absorption dips to be detected, got {}",
            det.detections.len()
        );

        // Compare snr_profile directly against naive O(N * radius) reference
        let mut dvs = Vec::with_capacity(n);
        for i in 0..n {
            let dl = if i == 0 {
                (wave[1] - wave[0]).abs()
            } else if i == n - 1 {
                (wave[n - 1] - wave[n - 2]).abs()
            } else {
                0.5 * (wave[i + 1] - wave[i - 1]).abs()
            };
            let dv = C_KMS * dl / wave[i].abs().max(1.0);
            if dv.is_finite() && dv > 0.0 {
                dvs.push(dv);
            }
        }
        let dv_med = median_f64(&dvs).max(0.2);
        let mut inv_var = vec![0.0_f64; n];
        let mut w_def = vec![0.0_f64; n];
        for i in 0..n {
            let w = 1.0 / (est.flux_norm_err[i] * est.flux_norm_err[i]);
            inv_var[i] = w;
            w_def[i] = w * (1.0 - est.flux_norm[i]);
        }
        let mut ref_snr = vec![f64::NEG_INFINITY; n];
        for &b_kms in &scales {
            let b_pix = (b_kms / dv_med).max(0.6);
            let radius = ((3.0 * b_pix).ceil() as usize).clamp(1, 140).min(n / 2);
            let mut g = vec![0.0_f64; 2 * radius + 1];
            let mut g2 = vec![0.0_f64; 2 * radius + 1];
            let neg_inv_b2 = -1.0 / (b_pix * b_pix);
            g[radius] = 1.0;
            g2[radius] = 1.0;
            for k in 1..=radius {
                let kf = k as f64;
                let gv = (kf * kf * neg_inv_b2).exp();
                let gv2 = gv * gv;
                g[radius - k] = gv;
                g[radius + k] = gv;
                g2[radius - k] = gv2;
                g2[radius + k] = gv2;
            }
            for (i, slot) in ref_snr.iter_mut().enumerate().take(n) {
                let mut num = 0.0_f64;
                let mut den = 0.0_f64;
                let lo = i.saturating_sub(radius);
                let hi = (i + radius).min(n - 1);
                for j in lo..=hi {
                    let k = (j as isize - i as isize + radius as isize) as usize;
                    num += g[k] * w_def[j];
                    den += g2[k] * inv_var[j];
                }
                let s = if den > 1e-18 { num / den.sqrt() } else { 0.0 };
                if s > *slot {
                    *slot = s;
                }
            }
        }
        for i in 0..n {
            assert!(
                (det.snr_profile[i] - ref_snr[i]).abs() <= 1e-12 * ref_snr[i].abs().max(1.0),
                "SNR profile mismatch at i={i}: fast={} vs ref={}",
                det.snr_profile[i],
                ref_snr[i]
            );
        }
    }

    #[test]
    fn test_wave109g_blind_finder_golden_parity() {
        let bench = build_benchmark_spectrum("uves_civ_siiv");
        let cfg = ContinuumConfig::default();
        let est = estimate_continuum(&bench.wave_a, &bench.flux_raw, &bench.flux_err, &cfg)
            .expect("continuum fit");
        let n = bench.wave_a.len();
        assert_eq!(est.continuum.len(), n);

        // Verify normalized flux and error propagation against direct unhoisted formula
        let scale = characteristic_flux_scale(&bench.flux_raw);
        for i in 0..n {
            let f_norm_ref = bench.flux_raw[i] / est.continuum[i];
            assert!(
                (est.flux_norm[i] - f_norm_ref).abs() <= 1e-12 * f_norm_ref.abs().max(1.0),
                "flux_norm parity mismatch at i={i}: {} vs {}",
                est.flux_norm[i],
                f_norm_ref
            );
            assert!(est.continuum[i].is_finite() && est.continuum[i] > 0.0);
            assert!(est.continuum_err[i].is_finite() && est.continuum_err[i] >= 0.0);
        }
        assert!(scale > 0.0);

        // Verify symmetric Gaussian matched-filter + 3-pixel smoother + doublet identification parity
        let det = detect_absorption_lines(
            &bench.wave_a,
            &est.flux_norm,
            &est.flux_norm_err,
            4.5,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert!(
            det.detections.len() >= 2,
            "expected >=2 C IV detections, got {}",
            det.detections.len()
        );
        let systems = identify_doublet_systems(&det.detections, 65.0);
        assert!(!systems.is_empty(), "expected identified C IV doublet system");
        let top = &systems[0];
        assert!(
            (top.z_abs - bench.true_redshift).abs() < 0.01,
            "expected z_abs ~ {}, got {}",
            bench.true_redshift,
            top.z_abs
        );
        assert!(top.score.is_finite() && top.score > 50.0);
    }

    /// The 23 km/s output pixels are wider than most lines, so each must hold the mean flux over
    /// itself: the finder's spectrum then has the equivalent width of the ray's own spectrum.
    #[test]
    fn active_sightline_lines_keep_their_equivalent_width() {
        use crate::voigt::{synthesize_ion_spectrum, SynthesisConfig};
        let snap = crate::snapshot::GasSnapshot::generate_synthetic_cgm(20_000, 7);
        let idx = crate::raycast::SpatialIndex::build(&snap);
        let z = 0.25;
        let b = synthesize_active_sightline_spectrum(&snap, &idx, z, 100.0, 20_000.0);
        let r_vir = snap.meta.rvir_kpc.max(50.0);
        let ray = crate::raycast::RaySpec {
            origin_kpc: [0.25 * r_vir, 0.0, -1.5 * r_vir],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 3.0 * r_vir,
            step_kpc: None,
            num_samples: Some(256),
            redshift: Some(z),
            hubble_flow: false,
        };
        let samples = idx.cast_ray(&snap, &ray).samples;
        // Not C IV: its doublet partner is 500 km/s away and falls in the same window.
        for (ion, line_id) in [(crate::ionization::IonId::SiIV, "SiIV_1394"), (crate::ionization::IonId::OVI, "OVI_1032")] {
            let cfg = SynthesisConfig { v_min_kms: -400.0, v_max_kms: 400.0, snr: None, ..SynthesisConfig::default() };
            let want = synthesize_ion_spectrum(ion, &samples, &cfg).ew_angstrom;
            let lam = lookup_line(line_id).unwrap().lambda_rest_a;
            let got: f64 = (1..b.wave_a.len())
                .filter(|&k| (C_KMS * (b.wave_a[k] / (lam * (1.0 + z)) - 1.0)).abs() < 400.0)
                .map(|k| (1.0 - b.flux_raw[k] / b.true_continuum[k]) * (b.wave_a[k] - b.wave_a[k - 1]))
                .sum::<f64>()
                / (1.0 + z);
            println!("active sightline {line_id}: EW {got:.4} A, ray {want:.4} A");
            assert!(want > 0.05, "{line_id} must absorb: {want}");
            assert!((got / want - 1.0).abs() < 0.06, "{line_id}: EW {got} A vs {want} A");
        }
    }

    #[test]
    fn active_sightline_snr_is_per_resolution_element() {
        // R = 5000: FWHM 60 km/s is wider than the ~23.5 km/s log pixel, so the per-pixel
        // S/N must be lower than the requested per-resel S/N by sqrt(dv / FWHM).
        let snap = crate::snapshot::GasSnapshot::generate_synthetic_cgm(2048, 7);
        let idx = crate::raycast::SpatialIndex::build(&snap);
        let (snr, r) = (20.0, 5000.0);
        let b = synthesize_active_sightline_spectrum(&snap, &idx, 0.25, snr, r);
        let dv = C_KMS * (b.wave_a[1] / b.wave_a[0]).ln();
        let fwhm = C_KMS / r;
        assert!(dv < fwhm);
        let snr_pix = snr * (dv / fwhm).sqrt();
        let rel_err: Vec<f64> = b.flux_err.iter().zip(&b.true_continuum).map(|(e, c)| e / c).collect();
        // sigma(F) peaks on the continuum (F = 1), where it is exactly 1 / snr_pix.
        let sigma_cont = rel_err.iter().copied().fold(0.0_f64, f64::max);
        assert!((sigma_cont * snr_pix - 1.0).abs() < 1e-9, "sigma_cont {sigma_cont}");
        // Realised scatter on continuum pixels gives the requested per-resel S/N.
        let resid: Vec<f64> = (0..b.wave_a.len())
            .filter(|&k| (rel_err[k] - sigma_cont).abs() < 1e-12 * sigma_cont)
            .map(|k| b.flux_raw[k] / b.true_continuum[k] - 1.0)
            .collect();
        assert!(resid.len() > 1000, "only {} continuum pixels", resid.len());
        let rms = (resid.iter().map(|x| x * x).sum::<f64>() / resid.len() as f64).sqrt();
        let snr_resel = (fwhm / dv).sqrt() / rms;
        assert!((snr_resel / snr - 1.0).abs() < 0.08, "realised S/N per resel {snr_resel}");
    }

    #[test]
    fn test_auto_deblend_null_test_defaults_true_and_rejects_pure_noise() {
        // Deserializing without null_test must default null_test to true
        let req: AutoDeblendRequest = serde_json::from_str(
            r#"{"redshift":0.25,"line_ids":["CIV_1548","CIV_1551"]}"#,
        )
        .expect("deserialize AutoDeblendRequest");
        assert!(
            req.null_test,
            "AutoDeblendRequest::null_test must default to true"
        );

        // Pure Gaussian noise with auto_deblend_voigt must select k = 0 across multiple seeds
        for seed in [20260401_u64, 20260403, 20260405, 20260407, 20260409] {
            let (wave_a, flux_raw, flux_err) =
                synthesize_flat_noise_spectrum(1900.0, 1980.0, 1200, 25.0, seed);
            let deb = auto_deblend_voigt(&AutoDeblendRequest {
                weaker_lines: Vec::new(),
                wave_a,
                flux_norm: flux_raw,
                flux_norm_err: flux_err,
                preset: None,
                redshift: 0.25,
                line_ids: vec!["CIV_1548".into(), "CIV_1551".into()],
                resolving_power: Some(25_000.0),
                v_window_kms: 220.0,
                max_components: 4,
                delta_bic_threshold: DEFAULT_DELTA_BIC_THRESHOLD,
                object_name: Some("Pure Noise".into()),
                transitions: Vec::new(),
                lsf: None,
                null_test: true,
            })
            .expect("auto_deblend_voigt on noise should succeed");
            assert_eq!(deb.optimal_n_comp, 0, "seed {seed} should select null model");
            assert!(deb.components.is_empty());
            assert!(deb.bic_null.is_some());
        }

        // run_blind_finder on pure Gaussian noise at sigma_thresh=3.5 must not fit >=1 component
        let (w_full, f_full, e_full) =
            synthesize_flat_noise_spectrum(1250.0, 1650.0, 2000, 25.0, 20260402);
        let bf = run_blind_finder(&BlindFindRequest {
            preset: None,
            wave_a: w_full,
            flux_raw: f_full,
            flux_err: e_full,
            sigma_thresh: 3.5,
            auto_deblend_top: true,
            ..BlindFindRequest::default()
        })
        .expect("run_blind_finder on noise");
        if let Some(top_deb) = bf.top_deblend.as_ref() {
            assert_eq!(
                top_deb.optimal_n_comp, 0,
                "Expected null model (0 comp) on pure Gaussian noise, got {} components",
                top_deb.optimal_n_comp
            );
            assert!(top_deb.components.is_empty());
            assert!(top_deb.bic_null.is_some());
        }
    }

    #[test]
    fn test_saturated_mgii_1to1_doublet_consistent_and_damped_hi_exempt() {
        let z_mg = 0.5000_f64;
        let mg2796 = lookup_line("MgII_2796").unwrap();
        let mg2803 = lookup_line("MgII_2803").unwrap();
        let lam_b = mg2796.lambda_rest_a * (1.0 + z_mg);
        let lam_r = mg2803.lambda_rest_a * (1.0 + z_mg);
        // Noisy saturated 1:1 Mg II doublet with W_2796=1.20 A, W_2803=1.25 A (ratio=0.96, err=0.02 A)
        let make_det = |idx: usize, lam: f64, ew: f64, err: f64, sig: f64, f_min: f64| {
            DetectedLine {
                index: idx,
                lambda_obs_a: lam,
                lambda_err_a: 0.02,
                lambda_min_a: lam - 0.8,
                lambda_max_a: lam + 0.8,
                pix_start: idx * 50,
                pix_end: idx * 50 + 25,
                significance_sigma: sig,
                best_scale_kms: 25.0,
                ew_obs_a: ew,
                ew_obs_err_a: err,
                fwhm_a: 0.6,
                fwhm_kms: 50.0,
                v_min_kms: -60.0,
                v_max_kms: 60.0,
                flux_min: f_min,
                peak_tau_a: -(f_min.clamp(0.005, 1.0)).ln(),
            }
        };
        let mg_dets = vec![
            make_det(0, lam_b, 1.20, 0.02, 25.0, 0.01),
            make_det(1, lam_r, 1.25, 0.02, 25.0, 0.01),
        ];
        let mg_sys = identify_doublet_systems(&mg_dets, 60.0);
        assert!(!mg_sys.is_empty(), "Expected saturated Mg II system");
        let chk = mg_sys[0]
            .doublet_checks
            .iter()
            .find(|c| c.ion == "Mg II")
            .expect("Expected Mg II doublet check");
        assert!(
            chk.ratio_consistent,
            "Saturated 1:1 Mg II (ratio={:.3}) must be consistent",
            chk.ew_ratio
        );
        assert_eq!(chk.regime_label, "Saturated (1:1)");

        // Damped H I Lyα/Lyβ at z = 0.30 (log N = 19.5 -> W_r(Lyα) ~ 4.1 A, W_r(Lyβ) ~ 0.30 A, ratio ~ 13.7)
        let z_hi = 0.3000_f64;
        let lya = lookup_line("HI_1216").unwrap();
        let lyb = lookup_line("HI_1026").unwrap();
        let hi_dets = vec![
            make_det(0, lyb.lambda_rest_a * (1.0 + z_hi), 0.30 * (1.0 + z_hi), 0.015, 18.0, 0.02),
            make_det(1, lya.lambda_rest_a * (1.0 + z_hi), 4.10 * (1.0 + z_hi), 0.05, 45.0, 0.005),
        ];
        let hi_sys = identify_doublet_systems(&hi_dets, 60.0);
        assert!(!hi_sys.is_empty(), "Expected damped H I Lyα/Lyβ system");
        let hi_chk = hi_sys[0]
            .doublet_checks
            .iter()
            .find(|c| c.doublet_name == "H I Lyβ/Lyα")
            .expect("Expected H I Lyβ/Lyα doublet check");
        assert!(
            hi_chk.ratio_consistent,
            "Damped H I Lyα/Lyβ (ratio={:.2}) must be consistent",
            hi_chk.ew_ratio
        );
        assert_eq!(hi_chk.regime_label, "Damped H I (Lyα wings)");
    }

    #[test]
    fn test_component_ew_gapped_invariance_and_saturated_photometric_error() {
        // (1) Drop 20 masked pixels in the continuum wing and verify component EW stays within 2%
        let z = 0.50_f64;
        let n = 1200usize;
        let w_min = 2300.0_f64;
        let w_max = 2350.0_f64;
        let wave_a: Vec<f64> = (0..n)
            .map(|i| w_min + (w_max - w_min) * (i as f64) / ((n - 1) as f64))
            .collect();
        let mut flux_norm = vec![1.0_f64; n];
        let comps = [(0.0, 13.7, 16.0)];
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1548", z, &comps, Some(30_000.0));
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1551", z, &comps, Some(30_000.0));
        let flux_err = vec![0.02; n];

        let deb_full = auto_deblend_voigt(&AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a: wave_a.clone(),
            flux_norm: flux_norm.clone(),
            flux_norm_err: flux_err.clone(),
            preset: None,
            redshift: z,
            line_ids: vec!["CIV_1548".into(), "CIV_1551".into()],
            resolving_power: Some(30_000.0),
            v_window_kms: 240.0,
            max_components: 2,
            delta_bic_threshold: DEFAULT_DELTA_BIC_THRESHOLD,
            object_name: Some("Full".into()),
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        })
        .expect("full deblend");
        assert_eq!(deb_full.optimal_n_comp, 1);

        // Mask 20 contiguous pixels in the red continuum wing (+120..+200 km/s) of CIV_1548
        let lam_1548 = lookup_line("CIV_1548").unwrap().lambda_rest_a * (1.0 + z);
        let mut flux_gapped = flux_norm.clone();
        let mut masked = 0usize;
        for (i, &w) in wave_a.iter().enumerate() {
            let v = C_KMS * (w - lam_1548) / lam_1548;
            if v >= 120.0 && masked < 20 {
                flux_gapped[i] = f64::NAN;
                masked += 1;
            }
        }
        assert_eq!(masked, 20);
        let deb_gapped = auto_deblend_voigt(&AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a,
            flux_norm: flux_gapped,
            flux_norm_err: flux_err,
            preset: None,
            redshift: z,
            line_ids: vec!["CIV_1548".into(), "CIV_1551".into()],
            resolving_power: Some(30_000.0),
            v_window_kms: 240.0,
            max_components: 2,
            delta_bic_threshold: DEFAULT_DELTA_BIC_THRESHOLD,
            object_name: Some("Gapped".into()),
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        })
        .expect("gapped deblend");
        assert_eq!(deb_gapped.optimal_n_comp, 1);
        let ew_full = deb_full.components[0].ew_rest_ma;
        let ew_gap = deb_gapped.components[0].ew_rest_ma;
        let rel_diff = (ew_gap - ew_full).abs() / ew_full.max(1e-6);
        assert!(
            rel_diff < 0.02,
            "Expected gapped EW ({ew_gap:.2} mA) within 2% of full EW ({ew_full:.2} mA), diff = {:.2}%",
            rel_diff * 100.0
        );

        // (2) Saturated Mg II component (log N = 15.5, b = 8, S/N = 25): EW error < 10% of EW & is_saturated = true
        let z_mg = 0.50_f64;
        let w_mg_min = 4175.0_f64;
        let w_mg_max = 4225.0_f64;
        let n_mg = 1600usize;
        let wave_mg: Vec<f64> = (0..n_mg)
            .map(|i| w_mg_min + (w_mg_max - w_mg_min) * (i as f64) / ((n_mg - 1) as f64))
            .collect();
        let mut flux_mg = vec![1.0_f64; n_mg];
        let sat_comps = [(0.0, 15.5, 8.0)];
        inject_line_components(&wave_mg, &mut flux_mg, "MgII_2796", z_mg, &sat_comps, Some(45_000.0));
        inject_line_components(&wave_mg, &mut flux_mg, "MgII_2803", z_mg, &sat_comps, Some(45_000.0));
        let mut rng = SplitMix64::new(777123);
        let sig_pix = 1.0 / 25.0;
        let err_mg = vec![sig_pix; n_mg];
        for f in &mut flux_mg {
            *f += rng.next_gaussian() * sig_pix;
        }
        let deb_sat = auto_deblend_voigt(&AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a: wave_mg,
            flux_norm: flux_mg,
            flux_norm_err: err_mg,
            preset: None,
            redshift: z_mg,
            line_ids: vec!["MgII_2796".into(), "MgII_2803".into()],
            resolving_power: Some(45_000.0),
            v_window_kms: 200.0,
            max_components: 2,
            delta_bic_threshold: DEFAULT_DELTA_BIC_THRESHOLD,
            object_name: Some("Saturated Mg II".into()),
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        })
        .expect("saturated Mg II deblend");
        assert!(deb_sat.optimal_n_comp >= 1);
        let c0 = &deb_sat.components[0];
        assert!(
            c0.ew_rest_err_ma < 0.10 * c0.ew_rest_ma,
            "Expected saturated EW error < 10% of EW, got {:.2} +/- {:.2} mA",
            c0.ew_rest_ma,
            c0.ew_rest_err_ma
        );
        assert!(
            c0.is_saturated,
            "Expected saturated Mg II component to set is_saturated = true"
        );
    }

    #[test]
    fn test_input_and_continuum_edge_cases_nan_descending_errors_max_iter() {
        // (1) NaN pixel in detect_absorption_lines must produce finite fields
        let z = 0.30_f64;
        let n = 1200usize;
        let wave_a: Vec<f64> = (0..n).map(|i| 1980.0 + 0.05 * (i as f64)).collect();
        let mut flux_norm = vec![1.0_f64; n];
        let comps = [(0.0, 14.0, 18.0)];
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1548", z, &comps, Some(25_000.0));
        inject_line_components(&wave_a, &mut flux_norm, "CIV_1551", z, &comps, Some(25_000.0));
        let flux_err = vec![0.025; n];
        let mut flux_nan = flux_norm.clone();
        // Inject one NaN in continuum and one NaN near the absorption core
        let lam_1548 = lookup_line("CIV_1548").unwrap().lambda_rest_a * (1.0 + z);
        let core_idx = wave_a.partition_point(|&w| w < lam_1548);
        flux_nan[100] = f64::NAN;
        flux_nan[core_idx] = f64::NAN;
        let mf = detect_absorption_lines(
            &wave_a,
            &flux_nan,
            &flux_err,
            DEFAULT_SIGMA_THRESH,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert!(mf.detections.len() >= 2, "Expected >=2 detections with NaN pixel");
        for d in &mf.detections {
            assert!(d.lambda_obs_a.is_finite());
            assert!(d.lambda_err_a.is_finite());
            assert!(d.ew_obs_a.is_finite() && d.ew_obs_a > 0.0);
            assert!(d.ew_obs_err_a.is_finite() && d.ew_obs_err_a > 0.0);
            assert!(d.significance_sigma.is_finite());
            assert!(d.flux_min.is_finite());
            assert!(d.fwhm_kms.is_finite());
            assert!(d.v_min_kms.is_finite() && d.v_max_kms.is_finite());
        }

        // (2) Descending wave_a in run_blind_finder must match ascending identically
        let res_asc = run_blind_finder(&BlindFindRequest {
            preset: None,
            wave_a: wave_a.clone(),
            flux_raw: flux_norm.clone(),
            flux_err: flux_err.clone(),
            resolving_power: Some(25_000.0),
            ..BlindFindRequest::default()
        })
        .expect("ascending blind find");
        let mut w_desc = wave_a.clone();
        let mut f_desc = flux_norm.clone();
        let mut e_desc = flux_err.clone();
        w_desc.reverse();
        f_desc.reverse();
        e_desc.reverse();
        let res_desc = run_blind_finder(&BlindFindRequest {
            preset: None,
            wave_a: w_desc,
            flux_raw: f_desc,
            flux_err: e_desc,
            resolving_power: Some(25_000.0),
            ..BlindFindRequest::default()
        })
        .expect("descending blind find");
        assert_eq!(res_asc.systems.len(), res_desc.systems.len());
        assert!(!res_desc.systems.is_empty());
        assert!(
            (res_asc.systems[0].z_abs - res_desc.systems[0].z_abs).abs() < 1e-6,
            "Descending z_abs {} != ascending {}",
            res_desc.systems[0].z_abs,
            res_asc.systems[0].z_abs
        );
        assert_eq!(
            res_asc.top_deblend.as_ref().map(|d| d.optimal_n_comp),
            res_desc.top_deblend.as_ref().map(|d| d.optimal_n_comp)
        );

        // (3) parse_blind_spectrum_text with one err=0 row preserves valid per-pixel errors
        let mut text = String::new();
        for i in 0..32 {
            let w = 1300.0 + i as f64;
            let f = 1.0 + 0.02 * ((i % 3) as f64 - 1.0);
            let e = if i == 10 { 0.0 } else { 0.01 + 0.001 * (i as f64) };
            let _ = writeln!(text, "{w:.2} {f:.4} {e:.4}");
        }
        let (_pw, _pf, pe) = parse_blind_spectrum_text(&text).expect("parse 3-col spectrum");
        assert_eq!(pe.len(), 32);
        assert!(pe[10].is_finite() && pe[10] > 0.0);
        for (i, &ei) in pe.iter().enumerate() {
            if i != 10 {
                let expected = 0.01 + 0.001 * (i as f64);
                assert!(
                    (ei - expected).abs() < 1e-9,
                    "Row {i} error was overwritten: got {ei}, expected {expected}"
                );
            }
        }

        // (4) estimate_continuum with max_iter=1 refits continuum to the swapped kept_mask
        let cfg1 = ContinuumConfig {
            poly_order: 2,
            max_iter: 1,
            ..ContinuumConfig::default()
        };
        let cont1 = estimate_continuum(&wave_a, &flux_norm, &flux_err, &cfg1)
            .expect("max_iter=1 continuum fit");
        // Verify continuum_s matches the kept pixels (all kept pixels have flux ~ 1.0, so continuum ~ 1.0)
        let max_dev_kept = cont1
            .kept_mask
            .iter()
            .enumerate()
            .filter(|(_, &k)| k)
            .map(|(i, _)| (cont1.continuum[i] - 1.0).abs())
            .fold(0.0_f64, f64::max);
        assert!(
            max_dev_kept < 0.01,
            "Expected refit continuum on kept_mask to sit near 1.0 (not pulled down by clipped lines), max_dev = {max_dev_kept:.4}"
        );
    }

    #[test]
    fn test_blind_finder_completeness_and_multiseed_4sigma_fp_benchmark() {
        // Part A: Injected-line end-to-end recovery/completeness across weak, moderate, saturated,
        // damped H I, multi-system, and low-S/N regimes.
        struct Case {
            name: &'static str,
            w_min: f64,
            w_max: f64,
            n_pix: usize,
            snr: f64,
            r_pow: f64,
            seed: u64,
            injections: &'static [(&'static str, f64, f64, f64)], // (line_id, z, logN, b)
            expected_zs: &'static [f64],
        }
        let cases = [
            Case {
                name: "weak_civ_snr15",
                w_min: 2050.0,
                w_max: 2150.0,
                n_pix: 2400,
                snr: 15.0,
                r_pow: 25_000.0,
                seed: 1001,
                injections: &[
                    ("CIV_1548", 0.35, 13.5, 16.0),
                    ("CIV_1551", 0.35, 13.5, 16.0),
                ],
                expected_zs: &[0.35],
            },
            Case {
                name: "moderate_mgii_snr20",
                w_min: 4300.0,
                w_max: 4400.0,
                n_pix: 2400,
                snr: 20.0,
                r_pow: 35_000.0,
                seed: 1002,
                injections: &[
                    ("MgII_2796", 0.55, 13.1, 14.0),
                    ("MgII_2803", 0.55, 13.1, 14.0),
                ],
                expected_zs: &[0.55],
            },
            Case {
                name: "saturated_mgii_1to1_snr20",
                w_min: 4440.0,
                w_max: 4540.0,
                n_pix: 2400,
                snr: 20.0,
                r_pow: 35_000.0,
                seed: 1003,
                injections: &[
                    ("MgII_2796", 0.60, 15.0, 10.0),
                    ("MgII_2803", 0.60, 15.0, 10.0),
                ],
                expected_zs: &[0.60],
            },
            Case {
                name: "damped_hi_lya_lyb_snr20",
                w_min: 1300.0,
                w_max: 1620.0,
                n_pix: 3600,
                snr: 20.0,
                r_pow: 20_000.0,
                seed: 1004,
                injections: &[
                    ("HI_1026", 0.30, 19.5, 22.0),
                    ("HI_1216", 0.30, 19.5, 22.0),
                ],
                expected_zs: &[0.30],
            },
            Case {
                name: "multi_system_civ_plus_siiv_snr25",
                w_min: 1900.0,
                w_max: 2040.0,
                n_pix: 3000,
                snr: 25.0,
                r_pow: 30_000.0,
                seed: 1005,
                injections: &[
                    ("CIV_1548", 0.25, 13.9, 15.0),
                    ("CIV_1551", 0.25, 13.9, 15.0),
                    ("SiIV_1394", 0.42, 13.6, 15.0),
                    ("SiIV_1403", 0.42, 13.6, 15.0),
                ],
                expected_zs: &[0.25, 0.42],
            },
            Case {
                name: "low_snr10_civ",
                w_min: 1980.0,
                w_max: 2060.0,
                n_pix: 2000,
                snr: 10.0,
                r_pow: 25_000.0,
                seed: 1006,
                injections: &[
                    ("CIV_1548", 0.30, 14.1, 18.0),
                    ("CIV_1551", 0.30, 14.1, 18.0),
                ],
                expected_zs: &[0.30],
            },
        ];

        for case in &cases {
            let wave_a: Vec<f64> = (0..case.n_pix)
                .map(|i| {
                    case.w_min
                        + (case.w_max - case.w_min) * (i as f64) / ((case.n_pix - 1) as f64)
                })
                .collect();
            let mut flux_norm = vec![1.0_f64; case.n_pix];
            for &(lid, z, log_n, b) in case.injections {
                inject_line_components(
                    &wave_a,
                    &mut flux_norm,
                    lid,
                    z,
                    &[(0.0, log_n, b)],
                    Some(case.r_pow),
                );
            }
            let mut rng = SplitMix64::new(case.seed);
            let sig = 1.0 / case.snr;
            let flux_err = vec![sig; case.n_pix];
            let flux_raw: Vec<f64> = flux_norm
                .iter()
                .map(|&f| f + rng.next_gaussian() * sig)
                .collect();

            let res = run_blind_finder(&BlindFindRequest {
                preset: None,
                wave_a,
                flux_raw,
                flux_err,
                resolving_power: Some(case.r_pow),
                sigma_thresh: DEFAULT_SIGMA_THRESH,
                auto_deblend_top: true,
                ..BlindFindRequest::default()
            })
            .unwrap_or_else(|e| panic!("Case {} failed: {e}", case.name));

            for &z_exp in case.expected_zs {
                let matched = res
                    .systems
                    .iter()
                    .find(|s| (s.z_abs - z_exp).abs() < 1.5e-3);
                assert!(
                    matched.is_some(),
                    "Case {}: failed to recover injected system at z={z_exp:.4}; got systems {:?}",
                    case.name,
                    res.systems
                        .iter()
                        .map(|s| (s.z_abs, s.primary_ion.as_str(), s.score))
                        .collect::<Vec<_>>()
                );
                let sys = matched.unwrap();
                assert!(
                    sys.doublet_checks.iter().any(|c| c.ratio_consistent),
                    "Case {}: expected at least one consistent doublet check at z={z_exp:.4}, got {:?}",
                    case.name,
                    sys.doublet_checks
                );
            }
            let top_deb = res
                .top_deblend
                .as_ref()
                .unwrap_or_else(|| panic!("Case {}: expected top_deblend", case.name));
            assert!(
                top_deb.optimal_n_comp >= 1,
                "Case {}: expected >=1 Voigt component for real injected absorber",
                case.name
            );
        }

        // Part B: Multi-seed pure Gaussian noise false-positive bound at DEFAULT_SIGMA_THRESH (4.0 sigma)
        let n_seeds = 12usize;
        let mut total_line_fps = 0usize;
        let mut total_sys_fps = 0usize;
        let mut total_deblend_fps = 0usize;
        for s in 0..n_seeds {
            let (wave_a, flux_raw, flux_err) =
                synthesize_flat_noise_spectrum(1250.0, 1650.0, 2000, 20.0, 40_000 + s as u64);
            let res = run_blind_finder(&BlindFindRequest {
                preset: None,
                wave_a,
                flux_raw,
                flux_err,
                sigma_thresh: DEFAULT_SIGMA_THRESH,
                auto_deblend_top: true,
                ..BlindFindRequest::default()
            })
            .expect("blind finder on pure noise");
            total_line_fps += res.matched_filter.detections.len();
            total_sys_fps += res.systems.len();
            if res
                .top_deblend
                .as_ref()
                .is_some_and(|d| d.optimal_n_comp > 0)
            {
                total_deblend_fps += 1;
            }
        }
        assert!(
            total_line_fps <= n_seeds,
            "Excessive 4-sigma single-line false positives: {total_line_fps} across {n_seeds} spectra"
        );
        assert!(
            total_sys_fps <= 1,
            "Excessive 4-sigma doublet-system false positives: {total_sys_fps} across {n_seeds} spectra"
        );
        assert_eq!(
            total_deblend_fps, 0,
            "Expected 0 non-null Voigt deblend false positives across {n_seeds} pure-noise spectra at 4-sigma"
        );
    }

    #[test]
    fn blind_finder_empty_single_all_continuum_all_nan_zero_neg_err_and_saturated_flux() {
        // 1. Empty and single-pixel spectra
        let cfg = ContinuumConfig::default();
        assert!(estimate_continuum(&[], &[], &[], &cfg).is_err());
        assert!(estimate_continuum(&[4000.0], &[1.0], &[0.05], &cfg).is_err());
        assert!(parse_blind_spectrum_text("").is_err());
        assert!(parse_blind_spectrum_text("# comment only\n4000.0 1.0 0.05\n").is_err());
        for n in [0usize, 1, 4] {
            let w = vec![4000.0; n];
            let f = vec![1.0; n];
            let e = vec![0.05; n];
            let mf = detect_absorption_lines(&w, &f, &e, 4.0, DEFAULT_FILTER_SCALES_KMS);
            assert!(mf.detections.is_empty());
            assert_eq!(mf.snr_profile.len(), n);
            assert!(mf.snr_profile.iter().all(|s| s.is_finite()));
        }
        assert!(identify_doublet_systems(&[], 60.0).is_empty());

        // 2. All-NaN wavelengths and fluxes
        let n = 64usize;
        let w_ok: Vec<f64> = (0..n).map(|i| 4000.0 + 0.1 * i as f64).collect();
        assert!(estimate_continuum(&vec![f64::NAN; n], &vec![1.0; n], &vec![0.05; n], &cfg).is_err());
        assert!(estimate_continuum(&w_ok, &vec![f64::NAN; n], &vec![0.05; n], &cfg).is_err());
        let mf_nan = detect_absorption_lines(
            &w_ok,
            &vec![f64::NAN; n],
            &vec![0.05; n],
            4.0,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert!(mf_nan.detections.is_empty());
        assert!(mf_nan.snr_profile.iter().all(|&s| s == 0.0));

        // 3. Inf/NaN flux and Inf wavelength pixels keep continuum_err and flux_norm_err finite
        let mut w_inf = w_ok.clone();
        w_inf[5] = f64::INFINITY;
        w_inf[6] = f64::NAN;
        let mut f_bad = vec![1.0; n];
        f_bad[10] = f64::INFINITY;
        f_bad[11] = f64::NEG_INFINITY;
        f_bad[12] = f64::NAN;
        let est_bad = estimate_continuum(&w_inf, &f_bad, &vec![0.05; n], &cfg)
            .expect("continuum with isolated Inf/NaN pixels");
        assert!(est_bad.continuum.iter().all(|v| v.is_finite() && *v > 0.0));
        assert!(est_bad.continuum_err.iter().all(|v| v.is_finite() && *v >= 0.0));
        assert!(est_bad.flux_norm.iter().all(|v| v.is_finite()));
        assert!(est_bad.flux_norm_err.iter().all(|v| v.is_finite() && *v > 0.0));
        assert!(est_bad.continuum_chi2_red.is_finite() && est_bad.continuum_rms.is_finite());

        // Extreme wavelength span overflowing w_max - w_min returns Err instead of NaN
        let mut w_huge = w_ok.clone();
        w_huge[0] = -1e308;
        w_huge[n - 1] = 1e308;
        assert!(estimate_continuum(&w_huge, &vec![1.0; n], &vec![0.05; n], &cfg).is_err());

        // Subnormal flux scale does not cause 1 / flux_scale overflow to Inf
        let est_sub = estimate_continuum(&w_ok, &vec![1e-320; n], &vec![0.0; n], &cfg)
            .expect("subnormal flux scale continuum");
        assert!(est_sub.continuum.iter().all(|v| v.is_finite() && *v > 0.0));
        assert!(est_sub.flux_norm.iter().all(|v| v.is_finite()));
        assert!(est_sub.flux_norm_err.iter().all(|v| v.is_finite() && *v > 0.0));

        // 4. All-continuum spectrum and zero/negative error arrays
        for err_val in [0.0, -0.05, f64::NAN, f64::INFINITY] {
            let errs = vec![err_val; n];
            let cont = estimate_continuum(&w_ok, &vec![1.0; n], &errs, &cfg)
                .expect("all-continuum with degenerate errors");
            assert!(cont.continuum.iter().all(|v| v.is_finite() && (*v - 1.0).abs() < 1e-6));
            assert!(cont.flux_norm.iter().all(|v| v.is_finite() && (*v - 1.0).abs() < 1e-6));
            assert!(cont.flux_norm_err.iter().all(|v| v.is_finite() && *v > 0.0));
            let mf = detect_absorption_lines(&w_ok, &vec![1.0; n], &errs, 4.0, DEFAULT_FILTER_SCALES_KMS);
            assert!(mf.detections.is_empty());
            assert!(mf.snr_profile.iter().all(|&s| s == 0.0));
        }

        // 5. Saturated/zero flux spectrum and saturated line core (tau -> inf clamped cleanly)
        let cont_zero = estimate_continuum(&w_ok, &vec![0.0; n], &vec![0.0; n], &cfg)
            .expect("all-zero flux continuum");
        assert!(cont_zero.continuum.iter().all(|v| v.is_finite() && *v > 0.0));
        assert!(cont_zero.flux_norm.iter().all(|v| v.is_finite() && *v == 0.0));
        assert!(cont_zero.flux_norm_err.iter().all(|v| v.is_finite() && *v > 0.0));

        let n_sat = 200usize;
        let w_sat: Vec<f64> = (0..n_sat).map(|i| 4000.0 + 0.05 * i as f64).collect();
        let mut f_sat = vec![1.0; n_sat];
        for slot in &mut f_sat[95..105] {
            *slot = 0.0;
        }
        let mf_sat = detect_absorption_lines(
            &w_sat,
            &f_sat,
            &vec![0.02; n_sat],
            4.0,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert_eq!(mf_sat.detections.len(), 1);
        let d_sat = &mf_sat.detections[0];
        let expected_tau_cap = -(0.005_f64).ln();
        assert_eq!(d_sat.flux_min, 0.0);
        assert!(d_sat.peak_tau_a.is_finite() && (d_sat.peak_tau_a - expected_tau_cap).abs() < 1e-12);

        // Extreme negative flux pixel (both far and adjacent inside [lo, hi]) does not overflow
        // w_def or ew_snr to Inf or erase neighbor detections
        let mut f_neg = f_sat.clone();
        f_neg[10] = -1e305;
        f_neg[94] = -2e307;
        let mf_neg = detect_absorption_lines(
            &w_sat,
            &f_neg,
            &vec![0.02; n_sat],
            4.0,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert!(mf_neg.snr_profile.iter().all(|s| s.is_finite()));
        assert!(!mf_neg.detections.is_empty());
        assert!(mf_neg.detections.iter().all(|d| {
            d.lambda_obs_a.is_finite()
                && d.ew_obs_a.is_finite()
                && d.ew_obs_a < 10.0
                && d.ew_obs_err_a.is_finite()
                && d.significance_sigma.is_finite()
                && d.peak_tau_a.is_finite()
        }));

        // Extreme flux scale keeps continuum and continuum_err finite
        let f_huge_scale: Vec<f64> = (0..n_sat)
            .map(|i| 2e307 + (i as f64) * (1.5e308 / (n_sat as f64)))
            .collect();
        let cont_huge = estimate_continuum(&w_sat, &f_huge_scale, &vec![1e306; n_sat], &cfg)
            .expect("extreme flux scale continuum");
        assert!(cont_huge.continuum.iter().all(|v| v.is_finite()));
        assert!(cont_huge.continuum_err.iter().all(|v| v.is_finite()));

        // 6. Huge finite flux_norm_err keeps err_sm finite (hypot fallback)
        let mf_big_err = detect_absorption_lines(
            &w_sat,
            &f_sat,
            &vec![1e200; n_sat],
            4.0,
            DEFAULT_FILTER_SCALES_KMS,
        );
        assert!(mf_big_err.detections.is_empty());
        assert!(mf_big_err.snr_profile.iter().all(|s| s.is_finite()));

        // 7. identify_doublet_systems ignores corrupt NaN/Inf/non-positive DetectedLine entries
        let valid_pair = |idx: usize, lam_rest: f64, ew: f64| DetectedLine {
            index: idx,
            lambda_obs_a: lam_rest * 1.5,
            lambda_err_a: 0.02,
            lambda_min_a: lam_rest * 1.5 - 0.5,
            lambda_max_a: lam_rest * 1.5 + 0.5,
            pix_start: 10,
            pix_end: 20,
            significance_sigma: 10.0,
            best_scale_kms: 25.0,
            ew_obs_a: ew,
            ew_obs_err_a: 0.02,
            fwhm_a: 0.5,
            fwhm_kms: 40.0,
            v_min_kms: -30.0,
            v_max_kms: 30.0,
            flux_min: 0.5,
            peak_tau_a: -(0.5_f64).ln(),
        };
        let mut corrupt_nan = valid_pair(2, 1548.204, 0.5);
        corrupt_nan.ew_obs_a = f64::NAN;
        let mut corrupt_inf_sig = valid_pair(3, 1550.781, 0.3);
        corrupt_inf_sig.significance_sigma = f64::INFINITY;
        let mut corrupt_lam = valid_pair(4, 1031.9261, 0.4);
        corrupt_lam.lambda_obs_a = f64::NAN;
        let sys = identify_doublet_systems(
            &[
                valid_pair(0, 2796.354, 0.6),
                valid_pair(1, 2803.531, 0.35),
                corrupt_nan,
                corrupt_inf_sig,
                corrupt_lam,
            ],
            60.0,
        );
        assert_eq!(sys.len(), 1);
        assert!((sys[0].z_abs - 0.5).abs() < 1e-4);
        assert!(sys[0].score.is_finite() && sys[0].z_err.is_finite());

        // Huge finite errors/significances use hypot instead of clamping ratio_err to 0.0 or emitting Inf
        let mut big_strong = valid_pair(0, 2796.354, 1.0);
        big_strong.ew_obs_err_a = 1e200;
        big_strong.significance_sigma = 1e200;
        let mut big_weak = valid_pair(1, 2803.531, 2.0);
        big_weak.significance_sigma = 1e200;
        let sys_big = identify_doublet_systems(&[big_strong, big_weak], 60.0);
        assert_eq!(sys_big.len(), 1);
        assert!(sys_big[0].combined_significance.is_finite());
        assert!(sys_big[0].score.is_finite());
        assert_eq!(sys_big[0].doublet_checks.len(), 1);
        assert!(sys_big[0].doublet_checks[0].ew_ratio_err.is_finite()
            && sys_big[0].doublet_checks[0].ew_ratio_err > 1e199);

        // Overflowing ratio uncertainty (> f64::MAX even with hypot) drops the ratio check cleanly
        let mut ovf_strong = valid_pair(0, 2796.354, 1.0);
        ovf_strong.ew_obs_err_a = 1e305;
        let ovf_weak = valid_pair(1, 2803.531, 1e-4);
        let sys_ovf = identify_doublet_systems(&[ovf_strong, ovf_weak], 60.0);
        assert_eq!(sys_ovf.len(), 1);
        assert!(sys_ovf[0].doublet_checks.is_empty());
        assert!(sys_ovf[0].score.is_finite());

        // 8. auto_deblend_voigt rejects empty/single-pixel/invalid redshift and handles all-continuum
        assert!(auto_deblend_voigt(&AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a: Vec::new(),
            flux_norm: Vec::new(),
            flux_norm_err: Vec::new(),
            preset: None,
            redshift: 0.2,
            line_ids: vec!["CIV_1548".into()],
            resolving_power: Some(20_000.0),
            v_window_kms: 200.0,
            max_components: 2,
            delta_bic_threshold: 6.0,
            object_name: None,
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        })
        .is_err());
        assert!(auto_deblend_voigt(&AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a: vec![1857.8],
            flux_norm: vec![1.0],
            flux_norm_err: vec![0.02],
            preset: None,
            redshift: 0.2,
            line_ids: vec!["CIV_1548".into()],
            resolving_power: Some(20_000.0),
            v_window_kms: 200.0,
            max_components: 2,
            delta_bic_threshold: 6.0,
            object_name: None,
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        })
        .is_err());
        for bad_z in [f64::NAN, f64::INFINITY, -1.0, -2.0] {
            assert!(auto_deblend_voigt(&AutoDeblendRequest {
                weaker_lines: Vec::new(),
                wave_a: w_sat.clone(),
                flux_norm: vec![1.0; n_sat],
                flux_norm_err: vec![0.02; n_sat],
                preset: None,
                redshift: bad_z,
                line_ids: vec!["CIV_1548".into()],
                resolving_power: Some(20_000.0),
                v_window_kms: 200.0,
                max_components: 2,
                delta_bic_threshold: 6.0,
                object_name: None,
                transitions: Vec::new(),
                lsf: None,
                null_test: true,
            })
            .is_err());
        }
        // All-continuum spectrum with zero errors returns null model (k = 0) with finite fields
        let w_civ: Vec<f64> = (0..200).map(|i| 1850.0 + 0.08 * i as f64).collect();
        let deb_cont = auto_deblend_voigt(&AutoDeblendRequest {
            weaker_lines: Vec::new(),
            wave_a: w_civ.clone(),
            flux_norm: vec![1.0; 200],
            flux_norm_err: vec![0.0; 200],
            preset: None,
            redshift: 0.2,
            line_ids: vec!["CIV_1548".into()],
            resolving_power: Some(20_000.0),
            v_window_kms: 250.0,
            max_components: 2,
            delta_bic_threshold: 6.0,
            object_name: None,
            transitions: Vec::new(),
            lsf: None,
            null_test: true,
        })
        .expect("all-continuum deblend with zero errors");
        assert_eq!(deb_cont.optimal_n_comp, 0);
        assert!(deb_cont.bic.is_finite() && deb_cont.chi2.is_finite());

        // 9. inject_line_components handles NaN/<= -1 redshift and shorter flux_norm without panic
        let mut short_flux = vec![1.0; 5];
        inject_line_components(&w_civ, &mut short_flux, "CIV_1548", f64::NAN, &[(0.0, 14.0, 15.0)], Some(20_000.0));
        inject_line_components(&w_civ, &mut short_flux, "CIV_1548", -1.0, &[(0.0, 14.0, 15.0)], Some(20_000.0));
        assert!(short_flux.iter().all(|&v| v == 1.0));
        inject_line_components(&w_civ, &mut short_flux, "CIV_1548", 0.2, &[(0.0, 14.0, 15.0)], Some(20_000.0));
        assert!(short_flux.iter().all(|v| v.is_finite() && *v > 0.0));

        // 10. synthesize_active_sightline_spectrum guards NaN redshift, resolving_power, snr
        let snap = crate::snapshot::GasSnapshot::generate_synthetic_cgm(256, 3);
        let idx = crate::raycast::SpatialIndex::build(&snap);
        let b_nan = synthesize_active_sightline_spectrum(&snap, &idx, f64::NAN, f64::NAN, f64::NAN);
        assert!(b_nan.true_redshift.is_finite());
        assert!(b_nan.resolving_power.is_finite());
        assert!(b_nan.snr.is_finite());
        assert!(b_nan.flux_raw.iter().all(|v| v.is_finite()));
        assert!(b_nan.flux_err.iter().all(|v| v.is_finite() && *v > 0.0));
    }
}
