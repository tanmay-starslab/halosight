//! Observational Absorption-Line Kinematics, Apparent Optical Depth (AOD),
//! and Exact Voigt Curve-of-Growth (CoG) Engine.
//!
//! Computes standard observational absorption-line diagnostics directly from a
//! continuum-normalized spectrum $(v\,[\mathrm{km\,s^{-1}}],\, F(v))$:
//!
//! - Rest-frame equivalent width $W_r\,[\mathrm{m\AA}]$ and $1\sigma$ photon-noise
//!   uncertainty $\sigma(W_r)\,[\mathrm{m\AA}]$,
//! - Apparent optical depth $\tau_a(v) = -\ln F(v)$ column density
//!   $\log_{10}(N_{\mathrm{AOD}} / \mathrm{cm}^{-2})$ following Savage & Sembach (1991),
//! - Apparent-optical-depth-weighted velocity centroid $v_{\mathrm{cen}}\,[\mathrm{km\,s^{-1}}]$,
//! - Velocity spread $\Delta v_{90} = v_{95} - v_{05}\,[\mathrm{km\,s^{-1}}]$ enclosing
//!   5%–95% of the integrated apparent optical depth (Prochaska & Wolfe 1997),
//! - Line saturation indicator (`min F < 0.05`),
//! - Exact Voigt Curve-of-Growth $W_r(\log_{10} N, b)$ integrating $1 - e^{-\tau(v)}$
//!   across linear, flat-saturated, and wide Lorentzian damping wings using the exact
//!   FP64 Faddeeva/Voigt function $H(a, u)$ and atomic constants for all 16 ions.

use crate::ionization::IonId;
use crate::voigt::{faddeeva_voigt_h, SQRT_PI_E2_OVER_MEC};
use serde::{Deserialize, Serialize};
use std::f64::consts::PI;
use std::fmt::Write as _;

/// Exact speed of light in vacuum [km/s].
pub const C_KMS: f64 = 299_792.458;

/// Savage & Sembach (1991) apparent optical depth conversion constant (CODATA 2018 exact):
/// $m_e c / (\pi e^2) \times 10^{13} = 3.767885 \times 10^{14}\;\mathrm{cm}^{-2}\,(\mathrm{km\,s^{-1}}\,\text{\AA})^{-1}$,
/// exact reciprocal of $10^{13}\,\pi e^2 / (m_e c) = 2.654009 \times 10^{-15}$ used in `voigt.rs`.
pub const AOD_CONST: f64 = 3.767_885e14;

/// Default minimum $\log_{10}(N / \mathrm{cm}^{-2})$ for Curve-of-Growth grids.
pub const COG_LOG_N_MIN: f64 = 11.5;

/// Default maximum $\log_{10}(N / \mathrm{cm}^{-2})$ for Curve-of-Growth grids.
pub const COG_LOG_N_MAX: f64 = 21.5;

/// Number of uniformly spaced $\log_{10} N$ points in [`compute_cog_curves`] (`1/6` dex spacing).
pub const COG_GRID_POINTS: usize = 61;

/// Default Doppler parameters $b$ [km/s] used when no $b$ values are supplied.
pub const DEFAULT_COG_B_KMS: [f64; 3] = [10.0, 25.0, 50.0];

/// 8-point Gauss-Legendre quadrature nodes on `[-1, 1]`.
const GL8_NODES: [f64; 8] = [
    -0.960_289_856_497_536_3,
    -0.796_666_477_413_626_7,
    -0.525_532_409_916_329,
    -0.183_434_642_495_649_8,
    0.183_434_642_495_649_8,
    0.525_532_409_916_329,
    0.796_666_477_413_626_7,
    0.960_289_856_497_536_3,
];

/// 8-point Gauss-Legendre quadrature weights on `[-1, 1]`.
const GL8_WEIGHTS: [f64; 8] = [
    0.101_228_536_290_376_26,
    0.222_381_034_453_374_47,
    0.313_706_645_877_887_3,
    0.362_683_783_378_362,
    0.362_683_783_378_362,
    0.313_706_645_877_887_3,
    0.222_381_034_453_374_47,
    0.101_228_536_290_376_26,
];

/// Minimum normalized flux floor used when computing apparent optical depth $\tau_a = -\ln F$.
const FLUX_TAU_FLOOR: f64 = 1e-4;

/// Minimum normalized flux floor used when propagating statistical flux noise into $\sigma(\tau_a)$
/// (aligned with `voigt_fit::AOD_FLUX_FLOOR`).
const AOD_ERR_FLUX_FLOOR: f64 = 0.005;

/// Upper cap [dex] on reported $\sigma(\log_{10} N_{\mathrm{AOD}})$ (aligned with `voigt_fit.rs`)
/// so near-zero absorption in noisy spectra cannot blow up to unphysical values.
const MAX_LOG_N_AOD_ERR_DEX: f64 = 2.0;

/// Normalized flux threshold below which a transition is flagged as saturated.
const SATURATION_FLUX_THRESHOLD: f64 = 0.05;

/// Observational absorption-line kinematics and AOD summary for a single transition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumKinematics {
    /// Rest-frame equivalent width $W_r$ [mÅ].
    pub ew_ma: f64,
    /// Total $1\sigma$ uncertainty on rest-frame equivalent width $\sigma(W_r)$ [mÅ]
    /// (photon-noise $\sigma_W^{\mathrm{stat}}$ combined in quadrature with Sembach & Savage 1992
    /// continuum-placement error $\sigma_W^{\mathrm{cont}}$ when supplied).
    pub ew_err_ma: f64,
    /// $1\sigma$ statistical (photon-noise) equivalent width uncertainty $\sigma_W^{\mathrm{stat}}$ [mÅ].
    #[serde(default)]
    pub ew_err_stat_ma: f64,
    /// $1\sigma$ Sembach & Savage (1992) continuum-placement equivalent width uncertainty
    /// $\sigma_W^{\mathrm{cont}}$ [mÅ].
    #[serde(default)]
    pub ew_err_cont_ma: f64,
    /// Velocity width $\Delta v_{90} = v_{95} - v_{05}$ containing 90% of integrated $\tau_a(v)$ [km/s].
    pub dv90_kms: f64,
    /// 5th-percentile velocity of cumulative integrated apparent optical depth [km/s].
    pub v05_kms: f64,
    /// 95th-percentile velocity of cumulative integrated apparent optical depth [km/s].
    pub v95_kms: f64,
    /// Apparent-optical-depth-weighted velocity centroid [km/s].
    pub v_centroid_kms: f64,
    /// $\log_{10}(N_{\mathrm{AOD}} / \mathrm{cm}^{-2})$ from integrated apparent optical depth (`0.0` if no absorption).
    pub log_n_aod: f64,
    /// Total $1\sigma$ uncertainty on $\log_{10} N_{\mathrm{AOD}}$ [dex]
    /// ($\sigma_{\log N_a}^{\mathrm{stat}} \oplus \sigma_{\log N_a}^{\mathrm{cont}}$).
    #[serde(default)]
    pub log_n_aod_err: f64,
    /// $1\sigma$ statistical (photon-noise) uncertainty on $\log_{10} N_{\mathrm{AOD}}$ [dex].
    #[serde(default)]
    pub log_n_aod_err_stat: f64,
    /// $1\sigma$ Sembach & Savage (1992) continuum-placement uncertainty on $\log_{10} N_{\mathrm{AOD}}$ [dex].
    #[serde(default)]
    pub log_n_aod_err_cont: f64,
    /// `true` if any pixel in the spectrum drops below normalized flux `0.05`.
    pub saturated: bool,
}

impl Default for SpectrumKinematics {
    fn default() -> Self {
        Self {
            ew_ma: 0.0,
            ew_err_ma: 0.0,
            ew_err_stat_ma: 0.0,
            ew_err_cont_ma: 0.0,
            dv90_kms: 0.0,
            v05_kms: 0.0,
            v95_kms: 0.0,
            v_centroid_kms: 0.0,
            log_n_aod: 0.0,
            log_n_aod_err: 0.0,
            log_n_aod_err_stat: 0.0,
            log_n_aod_err_cont: 0.0,
            saturated: false,
        }
    }
}

/// Compute observational absorption-line kinematics ($W_r$, $\sigma(W_r)$, $\Delta v_{90}$,
/// $v_{05}$, $v_{95}$, $v_{\mathrm{cen}}$, $\log_{10} N_{\mathrm{AOD}}$, and saturation flag)
/// from a continuum-normalized velocity spectrum.
///
/// # Arguments
/// * `v_kms` - Velocity grid in km/s (monotonically ordered, uniform or non-uniform).
/// * `flux` - Continuum-normalized flux array $F(v)$ matching `v_kms`.
/// * `lambda0_a` - Rest-frame transition wavelength $\lambda_0$ in Angstroms.
/// * `f_osc` - Dimensionless oscillator strength $f_{\mathrm{osc}}$.
/// * `snr` - Continuum signal-to-noise ratio per pixel ($\sigma_F = 1 / \mathrm{SNR}$).
///   Callers holding S/N per resolution element convert with `voigt::snr_per_pixel`.
pub fn compute_kinematics(
    v_kms: &[f64],
    flux: &[f64],
    lambda0_a: f64,
    f_osc: f64,
    snr: f64,
) -> SpectrumKinematics {
    compute_kinematics_with_continuum_err(v_kms, flux, lambda0_a, f_osc, snr, None)
}

/// Compute observational absorption-line kinematics with exact Sembach & Savage (1992, ApJS, 83, 147)
/// continuum-placement error propagation into $\sigma(W_r)$ and $\sigma(\log_{10} N_{\mathrm{AOD}})$.
///
/// When `continuum_err` is supplied, each element is the per-pixel fractional continuum placement
/// uncertainty $\sigma_C(v_i) / C(v_i)$ (dimensionless; identical to $\sigma_C(v_i)$ when $C(v) = 1$).
/// Following Sembach & Savage (1992, Eq. 6–8), continuum placement errors are coherent across the
/// line profile:
/// - $\sigma_W^{\mathrm{cont}} = 1000\,(\lambda_0 / c)\,\sum_i (\sigma_{C,i}/C_i)\,F_i\,w_i$
/// - $\sigma_{N_a}^{\mathrm{cont}} = (K)\,\sum_i (\sigma_{C,i}/C_i)\,w_i$, where $K = \mathrm{AOD\_CONST} / (f_{\mathrm{osc}} \lambda_0)$
///
/// Combined in quadrature with uncorrelated per-pixel photon noise $\sigma^{\mathrm{stat}}$.
pub fn compute_kinematics_with_continuum_err(
    v_kms: &[f64],
    flux: &[f64],
    lambda0_a: f64,
    f_osc: f64,
    snr: f64,
    continuum_err: Option<&[f64]>,
) -> SpectrumKinematics {
    let raw_n = v_kms.len().min(flux.len());
    if raw_n < 2 || !lambda0_a.is_finite() || lambda0_a <= 0.0 {
        return SpectrumKinematics::default();
    }

    // Filter out any non-finite velocity coordinates and ensure ascending velocity order so
    // NaN/Inf cannot poison quadrature weights, centroids, or v05/v95 percentiles, and descending
    // or non-monotonic grids never swap v05_kms / v95_kms. Fast path avoids allocation when all
    // v_kms are finite and already ascending.
    let mut owned_v: Vec<f64> = Vec::new();
    let mut owned_f: Vec<f64> = Vec::new();
    let mut owned_ce: Vec<f64> = Vec::new();
    let all_finite = v_kms[..raw_n].iter().all(|v| v.is_finite());
    let already_ascending = all_finite && v_kms[..raw_n].windows(2).all(|w| w[0] <= w[1]);
    let (v_kms, flux, continuum_err): (&[f64], &[f64], Option<&[f64]>) = if already_ascending {
        (&v_kms[..raw_n], &flux[..raw_n], continuum_err)
    } else {
        let mut triples: Vec<(f64, f64, f64)> = Vec::with_capacity(raw_n);
        for i in 0..raw_n {
            if v_kms[i].is_finite() {
                let ce_val = continuum_err
                    .and_then(|ce| ce.get(i).copied())
                    .unwrap_or(0.0);
                triples.push((v_kms[i], flux[i], ce_val));
            }
        }
        if triples.len() < 2 {
            return SpectrumKinematics::default();
        }
        if !triples.windows(2).all(|w| w[0].0 <= w[1].0) {
            if triples.windows(2).all(|w| w[0].0 >= w[1].0) {
                triples.reverse();
            } else {
                triples.sort_by(|a, b| a.0.total_cmp(&b.0));
            }
        }
        owned_v.reserve(triples.len());
        owned_f.reserve(triples.len());
        if continuum_err.is_some() {
            owned_ce.reserve(triples.len());
        }
        for (v, f, ce_val) in triples {
            owned_v.push(v);
            owned_f.push(f);
            if continuum_err.is_some() {
                owned_ce.push(ce_val);
            }
        }
        (
            &owned_v,
            &owned_f,
            continuum_err.map(|_| owned_ce.as_slice()),
        )
    };
    let n = v_kms.len();

    // Trapezoidal quadrature pixel widths w_i [km/s] supporting arbitrary monotonic grids:
    // sum_i g_i * w_i == composite trapezoidal integral of g(v) dv.
    let mut weights = vec![0.0_f64; n];
    weights[0] = 0.5 * (v_kms[1] - v_kms[0]).abs();
    weights[n - 1] = 0.5 * (v_kms[n - 1] - v_kms[n - 2]).abs();
    for i in 1..(n - 1) {
        weights[i] = 0.5 * ((v_kms[i + 1] - v_kms[i]).abs() + (v_kms[i] - v_kms[i - 1]).abs());
    }

    let sigma_f = if snr.is_finite() && snr > 0.0 {
        1.0 / snr
    } else {
        0.0
    };

    // Saturation check, rest-frame EW integral, and statistical + Sembach-Savage continuum error terms
    let mut saturated = false;
    let mut finite_flux_count = 0usize;
    let mut ew_dv_integral = 0.0_f64;
    let mut sum_w2 = 0.0_f64;
    let mut ew_cont_dv = 0.0_f64;
    let mut tau_stat_var = 0.0_f64;
    let mut tau_cont_dv = 0.0_f64;
    let mut tau_a = Vec::with_capacity(n);

    for i in 0..n {
        let f_raw = flux[i];
        let f = if f_raw.is_finite() {
            finite_flux_count += 1;
            f_raw
        } else {
            1.0
        };
        if f < SATURATION_FLUX_THRESHOLD {
            saturated = true;
        }
        let w = weights[i];
        ew_dv_integral += (1.0 - f) * w;
        sum_w2 += w * w;

        // Per-pixel fractional continuum placement error sigma_C(v) / C(v)
        let c_err = continuum_err
            .and_then(|ce| ce.get(i).copied())
            .filter(|v| v.is_finite() && *v > 0.0)
            .unwrap_or(0.0);

        if c_err > 0.0 {
            // Sembach & Savage (1992) Eq. 7: coherent continuum shift weights by F_norm(v)
            ew_cont_dv += c_err * f.max(0.0) * w;
            // Sembach & Savage (1992) Eq. 8: d(tau_a)/dC = 1/C => delta(tau_a) = sigma_C / C
            tau_cont_dv += c_err * w;
        }

        if sigma_f > 0.0 {
            let f_eff = f.max(AOD_ERR_FLUX_FLOOR);
            let d_tau = (sigma_f / f_eff) * w;
            tau_stat_var += d_tau * d_tau;
        }

        // Apparent optical depth tau_a(v) = -ln(F(v)), retaining signed negative tau_a
        // for continuum pixels with F > 1 so noisy continuum fluctuations cancel unbiasedly
        // in the integrated AOD column density (Savage & Sembach 1991; matches voigt_fit.rs).
        let t = -(f.max(FLUX_TAU_FLOOR)).ln();
        tau_a.push(t);
    }

    // An all-NaN / all-Inf flux spectrum carries no valid observations; avoid emitting
    // fabricated continuum-noise error bars.
    if finite_flux_count == 0 {
        return SpectrumKinematics::default();
    }

    // Rest-frame equivalent width W_r [mÅ] = 1000 * (lambda_0 / c) * integral (1 - F) dv
    let vel_to_ma = 1000.0 * (lambda0_a / C_KMS);
    let ew_ma = (ew_dv_integral * vel_to_ma).max(0.0);

    // 1-sigma equivalent width error [mÅ]: statistical + Sembach & Savage (1992) continuum in quadrature
    let ew_err_stat_ma = if sigma_f > 0.0 {
        vel_to_ma * sum_w2.sqrt() * sigma_f
    } else {
        0.0
    };
    let ew_err_cont_ma = vel_to_ma * ew_cont_dv;
    let ew_err_ma = ew_err_stat_ma.hypot(ew_err_cont_ma);

    // Integrated apparent optical depth and optical-depth-weighted velocity centroid
    let mut total_tau_dv = 0.0_f64;
    let mut weighted_v_sum = 0.0_f64;
    for i in 0..n {
        let tdv = tau_a[i] * weights[i];
        total_tau_dv += tdv;
        weighted_v_sum += v_kms[i] * tdv;
    }

    if !total_tau_dv.is_finite() || total_tau_dv <= 1e-12 {
        return SpectrumKinematics {
            ew_ma: if ew_ma.is_finite() { ew_ma } else { 0.0 },
            ew_err_ma: if ew_err_ma.is_finite() { ew_err_ma } else { 0.0 },
            ew_err_stat_ma: if ew_err_stat_ma.is_finite() {
                ew_err_stat_ma
            } else {
                0.0
            },
            ew_err_cont_ma: if ew_err_cont_ma.is_finite() {
                ew_err_cont_ma
            } else {
                0.0
            },
            dv90_kms: 0.0,
            v05_kms: 0.0,
            v95_kms: 0.0,
            v_centroid_kms: 0.0,
            log_n_aod: 0.0,
            log_n_aod_err: 0.0,
            log_n_aod_err_stat: 0.0,
            log_n_aod_err_cont: 0.0,
            saturated,
        };
    }

    let raw_v_centroid = weighted_v_sum / total_tau_dv;
    let v_centroid_kms = if raw_v_centroid.is_finite() {
        raw_v_centroid
    } else {
        0.0
    };

    // Apparent optical depth column density N_AOD [cm^-2] and Sembach & Savage (1992) dex errors
    let (log_n_aod, log_n_aod_err, log_n_aod_err_stat, log_n_aod_err_cont) =
        if f_osc.is_finite() && f_osc > 0.0 {
            let k_aod = AOD_CONST / (f_osc * lambda0_a);
            let n_aod = k_aod * total_tau_dv;
            if n_aod > 1.0 && n_aod.is_finite() {
                let denom = total_tau_dv * std::f64::consts::LN_10;
                // sigma(log10 N_a) = sigma(N_a) / (N_a * ln 10) = sigma(int tau dv) / (int tau dv * ln 10)
                let (err_stat, err_cont) = if denom.is_finite() && denom > 0.0 {
                    let s_raw = tau_stat_var.sqrt() / denom;
                    let c_raw = tau_cont_dv / denom;
                    let es = if s_raw.is_nan() {
                        0.0
                    } else {
                        s_raw.min(MAX_LOG_N_AOD_ERR_DEX)
                    };
                    let ec = if c_raw.is_nan() {
                        0.0
                    } else {
                        c_raw.min(MAX_LOG_N_AOD_ERR_DEX)
                    };
                    (es, ec)
                } else {
                    (0.0, 0.0)
                };
                let et_raw = err_stat.hypot(err_cont);
                let err_tot = if et_raw.is_finite() {
                    et_raw.min(MAX_LOG_N_AOD_ERR_DEX)
                } else {
                    0.0
                };
                (n_aod.log10(), err_tot, err_stat, err_cont)
            } else {
                (0.0, 0.0, 0.0, 0.0)
            }
        } else {
            (0.0, 0.0, 0.0, 0.0)
        };

    // Cumulative trapezoidal distribution of tau_a(v) with linear sub-pixel interpolation for v05 & v95
    let mut cum = 0.0_f64;
    let mut v05_kms = v_kms[0];
    let mut v95_kms = v_kms[n - 1];
    let mut found_05 = false;

    for i in 0..(n - 1) {
        let seg_dv = (v_kms[i + 1] - v_kms[i]).abs();
        let seg_frac = (0.5 * (tau_a[i] + tau_a[i + 1]) * seg_dv) / total_tau_dv;
        let next_cum = cum + seg_frac;

        if !found_05 && next_cum >= 0.05 {
            let alpha = if seg_frac > 0.0 {
                ((0.05 - cum) / seg_frac).clamp(0.0, 1.0)
            } else {
                0.0
            };
            v05_kms = v_kms[i] + alpha * (v_kms[i + 1] - v_kms[i]);
            found_05 = true;
        }
        if next_cum >= 0.95 {
            let alpha = if seg_frac > 0.0 {
                ((0.95 - cum) / seg_frac).clamp(0.0, 1.0)
            } else {
                0.0
            };
            v95_kms = v_kms[i] + alpha * (v_kms[i + 1] - v_kms[i]);
            break;
        }
        cum = next_cum;
    }

    let dv90_kms = (v95_kms - v05_kms).abs();

    SpectrumKinematics {
        ew_ma: if ew_ma.is_finite() { ew_ma } else { 0.0 },
        ew_err_ma: if ew_err_ma.is_finite() { ew_err_ma } else { 0.0 },
        ew_err_stat_ma: if ew_err_stat_ma.is_finite() {
            ew_err_stat_ma
        } else {
            0.0
        },
        ew_err_cont_ma: if ew_err_cont_ma.is_finite() {
            ew_err_cont_ma
        } else {
            0.0
        },
        dv90_kms: if dv90_kms.is_finite() { dv90_kms } else { 0.0 },
        v05_kms: if v05_kms.is_finite() { v05_kms } else { 0.0 },
        v95_kms: if v95_kms.is_finite() { v95_kms } else { 0.0 },
        v_centroid_kms,
        log_n_aod: if log_n_aod.is_finite() { log_n_aod } else { 0.0 },
        log_n_aod_err,
        log_n_aod_err_stat,
        log_n_aod_err_cont,
        saturated,
    }
}

/// Compute observational absorption-line kinematics ($W_r$, $\sigma(W_r)$, $\Delta v_{90}$,
/// $v_{05}$, $v_{95}$, $v_{\mathrm{cen}}$, $\log_{10} N_{\mathrm{AOD}}$, and saturation flag)
/// integrated strictly over a velocity caliper window $[v_{\min}, v_{\max}]\,[\mathrm{km\,s^{-1}}]$.
///
/// Reversed bounds (`v_min_kms > v_max_kms`) are normalized gracefully. Non-finite,
/// degenerate (`v_min == v_max`), empty, or non-overlapping windows safely return
/// [`SpectrumKinematics::default()`]. When either window edge falls between discrete
/// velocity pixels, the normalized flux (and optional `continuum_err`) is linearly
/// interpolated at the exact boundary velocity so trapezoidal quadrature spans
/// $[v_{\min}, v_{\max}]$ with zero out-of-window contamination.
///
/// When `continuum_err` is supplied, adds the Sembach & Savage (1992, ApJS, 83, 147, Eq. 6–8)
/// continuum-placement variance in quadrature to $\sigma(W_r)$ and $\sigma(\log_{10} N_{\mathrm{AOD}})$.
#[allow(clippy::too_many_arguments)]
pub fn compute_windowed_kinematics(
    v_kms: &[f64],
    flux: &[f64],
    v_min_kms: f64,
    v_max_kms: f64,
    lambda0_a: f64,
    f_osc: f64,
    snr: f64,
    continuum_err: Option<&[f64]>,
) -> SpectrumKinematics {
    let n = v_kms.len().min(flux.len());
    if n < 2
        || !lambda0_a.is_finite()
        || lambda0_a <= 0.0
        || !v_min_kms.is_finite()
        || !v_max_kms.is_finite()
    {
        return SpectrumKinematics::default();
    }

    let (lo, hi) = if v_min_kms <= v_max_kms {
        (v_min_kms, v_max_kms)
    } else {
        (v_max_kms, v_min_kms)
    };
    if hi <= lo {
        return SpectrumKinematics::default();
    }

    let has_cont_err = continuum_err.is_some();

    // Collect finite (v, F, sigma_C/C, f_was_finite) samples in ascending velocity order.
    let mut pairs: Vec<(f64, f64, f64, bool)> = Vec::with_capacity(n);
    for i in 0..n {
        let v = v_kms[i];
        if !v.is_finite() {
            continue;
        }
        let f_raw = flux[i];
        let f_is_finite = f_raw.is_finite();
        let f = if f_is_finite { f_raw } else { 1.0 };
        let ce = continuum_err
            .and_then(|arr| arr.get(i).copied())
            .filter(|x| x.is_finite() && *x > 0.0)
            .unwrap_or(0.0);
        pairs.push((v, f, ce, f_is_finite));
    }
    if pairs.len() < 2 {
        return SpectrumKinematics::default();
    }
    if !pairs.windows(2).all(|w| w[0].0 <= w[1].0) {
        if pairs.windows(2).all(|w| w[0].0 >= w[1].0) {
            pairs.reverse();
        } else {
            pairs.sort_by(|a, b| a.0.total_cmp(&b.0));
        }
    }

    let grid_min = pairs[0].0;
    let grid_max = pairs[pairs.len() - 1].0;
    if hi <= grid_min || lo >= grid_max {
        return SpectrumKinematics::default();
    }

    const EPS: f64 = 1e-12;
    let mut sub_v: Vec<f64> = Vec::with_capacity(pairs.len() + 2);
    let mut sub_f: Vec<f64> = Vec::with_capacity(pairs.len() + 2);
    let mut sub_ce: Vec<f64> = Vec::with_capacity(if has_cont_err { pairs.len() + 2 } else { 0 });
    let mut any_finite_in_window = false;

    let mut push_point = |sv: &mut Vec<f64>, sf: &mut Vec<f64>, sce: &mut Vec<f64>, v: f64, f: f64, ce: f64, fin: bool| {
        if sv.last().is_some_and(|&last_v| (v - last_v).abs() <= EPS) {
            return;
        }
        sv.push(v);
        sf.push(f);
        if has_cont_err {
            sce.push(ce);
        }
        any_finite_in_window |= fin;
    };

    // Exact linear boundary interpolation when `lo` lies strictly inside the velocity grid.
    if lo > grid_min + EPS {
        for w in pairs.windows(2) {
            let (v0, f0, c0, fin0) = w[0];
            let (v1, f1, c1, fin1) = w[1];
            if lo >= v0 - EPS && lo <= v1 + EPS {
                if (lo - v0).abs() <= EPS {
                    push_point(&mut sub_v, &mut sub_f, &mut sub_ce, v0, f0, c0, fin0);
                } else if (lo - v1).abs() <= EPS {
                    push_point(&mut sub_v, &mut sub_f, &mut sub_ce, v1, f1, c1, fin1);
                } else {
                    let dv = v1 - v0;
                    let num = lo - v0;
                    if dv.is_finite() && dv.abs() > EPS && num.is_finite() {
                        let t = (num / dv).clamp(0.0, 1.0);
                        push_point(
                            &mut sub_v,
                            &mut sub_f,
                            &mut sub_ce,
                            lo,
                            f0 + t * (f1 - f0),
                            c0 + t * (c1 - c0),
                            fin0 || fin1,
                        );
                    }
                }
                break;
            }
        }
    }

    // Interior grid samples strictly inside [lo, hi].
    for &(v, f, ce, fin) in &pairs {
        if v >= lo - EPS && v <= hi + EPS {
            push_point(&mut sub_v, &mut sub_f, &mut sub_ce, v, f, ce, fin);
        }
    }

    // Exact linear boundary interpolation when `hi` lies strictly inside the velocity grid.
    if hi < grid_max - EPS {
        for w in pairs.windows(2) {
            let (v0, f0, c0, fin0) = w[0];
            let (v1, f1, c1, fin1) = w[1];
            if hi >= v0 - EPS && hi <= v1 + EPS {
                if (hi - v0).abs() <= EPS {
                    push_point(&mut sub_v, &mut sub_f, &mut sub_ce, v0, f0, c0, fin0);
                } else if (hi - v1).abs() <= EPS {
                    push_point(&mut sub_v, &mut sub_f, &mut sub_ce, v1, f1, c1, fin1);
                } else {
                    let dv = v1 - v0;
                    let num = hi - v0;
                    if dv.is_finite() && dv.abs() > EPS && num.is_finite() {
                        let t = (num / dv).clamp(0.0, 1.0);
                        push_point(
                            &mut sub_v,
                            &mut sub_f,
                            &mut sub_ce,
                            hi,
                            f0 + t * (f1 - f0),
                            c0 + t * (c1 - c0),
                            fin0 || fin1,
                        );
                    }
                }
                break;
            }
        }
    }

    if sub_v.len() < 2 || !any_finite_in_window {
        return SpectrumKinematics::default();
    }

    let ce_opt = if has_cont_err {
        Some(sub_ce.as_slice())
    } else {
        None
    };
    compute_kinematics_with_continuum_err(&sub_v, &sub_f, lambda0_a, f_osc, snr, ce_opt)
}

/// Result of weighted orthonormal Legendre polynomial continuum fitting with
/// iterative $\sigma$-clipping and exact covariance propagation
/// (Sembach & Savage 1992, ApJS, 83, 147).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ContinuumFitResult {
    /// Polynomial degree used (clamped to `0..=4`).
    pub degree: usize,
    /// Fitted orthonormal Legendre basis coefficients $c_0 \dots c_d$ on $u \in [-1, 1]$.
    pub coeffs: Vec<f64>,
    /// Fitted continuum curve $C(v)$ evaluated at every input velocity pixel.
    pub continuum_curve: Vec<f64>,
    /// Per-pixel $1\sigma$ continuum placement uncertainty $\sigma_C(v) = \sqrt{\mathbf{p}(u)^T \mathbf{\Sigma} \mathbf{p}(u)}$.
    pub continuum_err: Vec<f64>,
    /// Per-pixel fractional continuum uncertainty $\sigma_C(v) / |C(v)|$ for Sembach & Savage (1992) propagation.
    pub continuum_rel_err: Vec<f64>,
    /// Continuum-normalized flux $F_{\mathrm{norm}}(v) = F(v) / C(v)$.
    pub normalized_flux: Vec<f64>,
    /// Normalized statistical flux uncertainty $\sigma_{F,\mathrm{norm}}(v) = \sigma_F(v) / |C(v)|$.
    pub normalized_err: Vec<f64>,
    /// Reduced chi-squared $\chi^2_\nu$ on the final unclipped continuum anchor pixels.
    pub reduced_chi2: f64,
    /// Number of unclipped pixels used in the final continuum fit.
    pub n_anchor_pixels: usize,
    /// Number of anchor pixels rejected by iterative $\sigma$-clipping.
    pub n_clipped_pixels: usize,
    /// Number of $\sigma$-clipping iterations performed.
    pub iterations: usize,
    /// Boolean mask indicating which input pixels were retained as continuum anchors.
    pub used_mask: Vec<bool>,
}

/// Evaluate orthonormal Legendre basis $\tilde{P}_k(u) = \sqrt{k + 1/2}\,P_k(u)$ for $k = 0 \dots d \le 4$.
#[inline]
fn eval_orthonormal_legendre(u: f64, degree: usize) -> [f64; 5] {
    let mut p = [0.0_f64; 5];
    let p0 = 1.0;
    p[0] = (0.5_f64).sqrt() * p0;
    if degree >= 1 {
        let p1 = u;
        p[1] = (1.5_f64).sqrt() * p1;
    }
    if degree >= 2 {
        let p2 = 0.5 * (3.0 * u * u - 1.0);
        p[2] = (2.5_f64).sqrt() * p2;
    }
    if degree >= 3 {
        let u2 = u * u;
        let p3 = 0.5 * u * (5.0 * u2 - 3.0);
        p[3] = (3.5_f64).sqrt() * p3;
    }
    if degree >= 4 {
        let u2 = u * u;
        let p4 = 0.125 * (35.0 * u2 * u2 - 30.0 * u2 + 3.0);
        p[4] = (4.5_f64).sqrt() * p4;
    }
    p
}

/// Solve symmetric positive-definite linear system $A c = b$ of dimension `m <= 5`
/// and simultaneously compute $A^{-1}$ via Gauss-Jordan elimination with partial pivoting.
fn solve_and_invert_spd(
    a_in: &[[f64; 5]; 5],
    b_in: &[f64; 5],
    m: usize,
) -> Option<([f64; 5], [[f64; 5]; 5])> {
    if m == 0 || m > 5 {
        return None;
    }
    let mut mat = [[0.0_f64; 5]; 5];
    let mut inv = [[0.0_f64; 5]; 5];
    let mut rhs = [0.0_f64; 5];

    let mut diag_scale = 0.0_f64;
    for i in 0..m {
        if !b_in[i].is_finite() {
            return None;
        }
        diag_scale = diag_scale.max(a_in[i][i].abs());
        for j in 0..m {
            if !a_in[i][j].is_finite() {
                return None;
            }
            mat[i][j] = a_in[i][j];
        }
        inv[i][i] = 1.0;
        rhs[i] = b_in[i];
    }
    if !diag_scale.is_finite() || diag_scale <= 0.0 {
        return None;
    }

    let pivot_floor = 1e-14 * diag_scale;
    for col in 0..m {
        // Partial pivoting
        let mut piv_row = col;
        let mut piv_val = mat[col][col].abs();
        for (r, row) in mat.iter().enumerate().take(m).skip(col + 1) {
            let v = row[col].abs();
            if v > piv_val {
                piv_val = v;
                piv_row = r;
            }
        }
        if piv_val <= pivot_floor || !piv_val.is_finite() {
            return None;
        }
        if piv_row != col {
            mat.swap(col, piv_row);
            inv.swap(col, piv_row);
            rhs.swap(col, piv_row);
        }

        let inv_piv = 1.0 / mat[col][col];
        for j in 0..m {
            mat[col][j] *= inv_piv;
            inv[col][j] *= inv_piv;
        }
        rhs[col] *= inv_piv;

        for r in 0..m {
            if r == col {
                continue;
            }
            let factor = mat[r][col];
            if factor == 0.0 {
                continue;
            }
            for j in 0..m {
                mat[r][j] -= factor * mat[col][j];
                inv[r][j] -= factor * inv[col][j];
            }
            rhs[r] -= factor * rhs[col];
        }
    }

    // Symmetrize inverse covariance numerically and reject any non-finite solution
    for i in 0..m {
        if !rhs[i].is_finite() || !inv[i][i].is_finite() {
            return None;
        }
        for j in (i + 1)..m {
            let avg = 0.5 * (inv[i][j] + inv[j][i]);
            if !avg.is_finite() {
                return None;
            }
            inv[i][j] = avg;
            inv[j][i] = avg;
        }
    }

    Some((rhs, inv))
}

fn median_f64(values: &mut [f64]) -> f64 {
    if values.is_empty() {
        return 0.0;
    }
    values.sort_by(|a, b| a.total_cmp(b));
    let mid = values.len() / 2;
    if values.len() % 2 == 1 {
        values[mid]
    } else {
        0.5 * (values[mid - 1] + values[mid])
    }
}

/// Maximum number of continuum anchor windows accepted by [`fit_legendre_continuum`].
pub const MAX_CONTINUUM_WINDOWS: usize = 256;
/// Maximum number of sigma-clipping iterations accepted by [`fit_legendre_continuum`].
pub const MAX_CONTINUUM_ITER: usize = 32;

/// Fit an interactive local continuum $C(v)$ using orthonormal Legendre polynomials
/// $P_0 \dots P_d$ ($0 \le d \le 4$) via weighted least squares with iterative $\sigma$-clipping
/// and exact parameter covariance propagation $\sigma_C(v) = \sqrt{\mathbf{p}(u)^T \mathbf{\Sigma} \mathbf{p}(u)}$.
///
/// # Arguments
/// * `vel_kms` - Velocity grid [km/s].
/// * `flux` - Observed (unnormalized or tilted) flux array $F(v)$.
/// * `flux_err` - Per-pixel $1\sigma$ flux uncertainties $\sigma_F(v)$ (may be empty for uniform-weight fit).
/// * `windows` - Continuum anchor velocity windows `[(v_lo, v_hi), ...]`; if empty, all finite pixels
///   are considered and iterative $\sigma$-clipping rejects absorption troughs.
/// * `degree` - Polynomial degree, clamped to `0..=4`.
/// * `sigma_clip` - Rejection threshold in $\sigma$ (disabled if `<= 0.0` or non-finite).
/// * `max_iter` - Maximum number of $\sigma$-clipping iterations (clamped to [`MAX_CONTINUUM_ITER`]).
pub fn fit_legendre_continuum(
    vel_kms: &[f64],
    flux: &[f64],
    flux_err: &[f64],
    windows: &[(f64, f64)],
    degree: usize,
    sigma_clip: f64,
    max_iter: usize,
) -> ContinuumFitResult {
    let n = vel_kms.len().min(flux.len());
    let req_degree = degree.min(4);
    let max_iter = max_iter.min(MAX_CONTINUUM_ITER);
    if n == 0 {
        return ContinuumFitResult {
            degree: req_degree,
            coeffs: vec![0.0; req_degree + 1],
            continuum_curve: Vec::new(),
            continuum_err: Vec::new(),
            continuum_rel_err: Vec::new(),
            normalized_flux: Vec::new(),
            normalized_err: Vec::new(),
            reduced_chi2: 0.0,
            n_anchor_pixels: 0,
            n_clipped_pixels: 0,
            iterations: 0,
            used_mask: Vec::new(),
        };
    }

    // Domain mapping v -> u in [-1, 1]
    let mut v_min = f64::INFINITY;
    let mut v_max = f64::NEG_INFINITY;
    for &v in vel_kms.iter().take(n) {
        if v.is_finite() {
            if v < v_min {
                v_min = v;
            }
            if v > v_max {
                v_max = v;
            }
        }
    }
    let v_span = if v_min.is_finite() && v_max.is_finite() && (v_max - v_min).abs() > 1e-12 {
        v_max - v_min
    } else {
        0.0
    };
    let u_grid: Vec<f64> = vel_kms
        .iter()
        .take(n)
        .map(|&v| {
            if v.is_finite() && v_span > 0.0 {
                2.0 * (v - v_min) / v_span - 1.0
            } else {
                0.0
            }
        })
        .collect();

    // Determine formal per-pixel flux uncertainties (or uniform fallback when omitted).
    // Floor at 1e-12 so sigma^2 never underflows to 0.0 and w = 1/sigma^2 never overflows to +inf.
    const MIN_CONTINUUM_SIGMA: f64 = 1e-12;
    let mut pos_errs: Vec<f64> = flux_err
        .iter()
        .take(n)
        .copied()
        .filter(|e| e.is_finite() && *e > 0.0)
        .map(|e| e.max(MIN_CONTINUUM_SIGMA))
        .collect();
    let has_formal_err = !pos_errs.is_empty();
    let fallback_err = if has_formal_err {
        median_f64(&mut pos_errs).max(MIN_CONTINUUM_SIGMA)
    } else {
        1.0
    };
    let sigmas: Vec<f64> = (0..n)
        .map(|i| {
            flux_err
                .get(i)
                .copied()
                .filter(|e| e.is_finite() && *e > 0.0)
                .map(|e| e.max(MIN_CONTINUUM_SIGMA))
                .unwrap_or(fallback_err)
        })
        .collect();

    // Normalize anchor windows (capped to prevent O(N * W) DoS)
    let norm_windows: Vec<(f64, f64)> = windows
        .iter()
        .take(MAX_CONTINUUM_WINDOWS)
        .filter_map(|&(a, b)| {
            if a.is_finite() && b.is_finite() {
                Some(if a <= b { (a, b) } else { (b, a) })
            } else {
                None
            }
        })
        .collect();

    // Initial anchor mask
    let mut mask = vec![false; n];
    for i in 0..n {
        if !vel_kms[i].is_finite() || !flux[i].is_finite() {
            continue;
        }
        if norm_windows.is_empty() {
            mask[i] = true;
        } else {
            let v = vel_kms[i];
            if norm_windows.iter().any(|&(lo, hi)| v >= lo && v <= hi) {
                mask[i] = true;
            }
        }
    }
    let initial_anchors = mask.iter().filter(|&&b| b).count();
    if initial_anchors == 0 {
        // Fallback to all finite pixels if user windows missed the velocity grid entirely
        for i in 0..n {
            if vel_kms[i].is_finite() && flux[i].is_finite() {
                mask[i] = true;
            }
        }
    }
    let start_anchor_count = mask.iter().filter(|&&b| b).count();
    if start_anchor_count == 0 {
        return ContinuumFitResult {
            degree: req_degree,
            coeffs: vec![0.0; req_degree + 1],
            continuum_curve: vec![1.0; n],
            continuum_err: vec![0.0; n],
            continuum_rel_err: vec![0.0; n],
            normalized_flux: vec![1.0; n],
            normalized_err: sigmas,
            reduced_chi2: 0.0,
            n_anchor_pixels: 0,
            n_clipped_pixels: 0,
            iterations: 0,
            used_mask: mask,
        };
    }

    let eff_degree = req_degree.min(start_anchor_count.saturating_sub(1));
    let m = eff_degree + 1;

    // Precompute Legendre basis vectors and inverse-variance weights at all pixels
    let basis: Vec<[f64; 5]> = u_grid
        .iter()
        .map(|&u| eval_orthonormal_legendre(u, eff_degree))
        .collect();
    let inv_var: Vec<f64> = sigmas.iter().map(|&s| 1.0 / (s * s)).collect();

    let fit_once = |active_mask: &[bool]| -> Option<([f64; 5], [[f64; 5]; 5])> {
        let mut a = [[0.0_f64; 5]; 5];
        let mut b = [0.0_f64; 5];
        for i in 0..n {
            if !active_mask[i] {
                continue;
            }
            let w = inv_var[i];
            if !w.is_finite() {
                continue;
            }
            let p = &basis[i];
            let wf = w * flux[i];
            for r in 0..m {
                b[r] += wf * p[r];
                let wp = w * p[r];
                for c in r..m {
                    a[r][c] += wp * p[c];
                }
            }
        }
        for r in 0..m {
            for c in (r + 1)..m {
                a[c][r] = a[r][c];
            }
        }
        solve_and_invert_spd(&a, &b, m)
    };

    let (mut coeffs, mut cov) = match fit_once(&mask) {
        Some(res) => res,
        None => {
            // Degenerate geometry fallback (e.g. single velocity point): constant weighted mean
            let mut sum_w = 0.0_f64;
            let mut sum_wf = 0.0_f64;
            for i in 0..n {
                if mask[i] {
                    let w = inv_var[i];
                    if !w.is_finite() {
                        continue;
                    }
                    sum_w += w;
                    sum_wf += w * flux[i];
                }
            }
            let mean_f = if sum_w.is_finite() && sum_w > 0.0 && sum_wf.is_finite() {
                sum_wf / sum_w
            } else {
                1.0
            };
            let mut c = [0.0_f64; 5];
            c[0] = mean_f / (0.5_f64).sqrt();
            let mut inv = [[0.0_f64; 5]; 5];
            inv[0][0] = if sum_w.is_finite() && sum_w > 0.0 {
                2.0 / sum_w
            } else {
                0.0
            };
            (c, inv)
        }
    };

    let mut iterations = 0usize;
    let do_clip = sigma_clip.is_finite() && sigma_clip > 0.0 && max_iter > 0;
    if do_clip {
        // Hoisted scratch buffers reused across sigma-clipping iterations
        let mut active_indices: Vec<usize> = Vec::with_capacity(n);
        let mut active_res: Vec<f64> = Vec::with_capacity(n);
        let mut scratch: Vec<f64> = Vec::with_capacity(n);
        let mut next_mask: Vec<bool> = vec![false; n];
        let mut neg_outliers: Vec<usize> = Vec::with_capacity(n / 4 + 1);
        let mut pos_outliers: Vec<usize> = Vec::with_capacity(n / 4 + 1);

        for _iter in 0..max_iter {
            active_indices.clear();
            active_res.clear();
            for i in 0..n {
                if !mask[i] {
                    continue;
                }
                let p = &basis[i];
                let mut c_val = 0.0;
                for k in 0..m {
                    c_val += coeffs[k] * p[k];
                }
                active_indices.push(i);
                active_res.push(flux[i] - c_val);
            }

            // Robust scatter scale when formal errors are absent
            let robust_sigma = if !has_formal_err && !active_res.is_empty() {
                scratch.clear();
                scratch.extend_from_slice(&active_res);
                let med = median_f64(&mut scratch);
                scratch.clear();
                scratch.extend(active_res.iter().map(|&r| (r - med).abs()));
                let mad = median_f64(&mut scratch);
                let s = 1.4826 * mad;
                if s > 1e-12 {
                    s
                } else {
                    let rms = (active_res.iter().map(|r| r * r).sum::<f64>()
                        / (active_res.len() as f64))
                        .sqrt();
                    rms.max(1e-12)
                }
            } else {
                0.0
            };

            neg_outliers.clear();
            pos_outliers.clear();
            for (&i, &r) in active_indices.iter().zip(active_res.iter()) {
                let scale = if has_formal_err {
                    sigmas[i]
                } else {
                    robust_sigma
                };
                let thresh = sigma_clip * scale;
                if r < -thresh {
                    neg_outliers.push(i);
                } else if r > thresh {
                    pos_outliers.push(i);
                }
            }

            // Reject absorption troughs (negative residuals) first so a pulled-down initial fit
            // never mistakenly clips true continuum wings; clip positive spikes once troughs are gone.
            let to_clip = if !neg_outliers.is_empty() {
                &neg_outliers
            } else {
                &pos_outliers
            };
            let newly_clipped = to_clip.len();
            let remaining = active_indices.len().saturating_sub(newly_clipped);
            if newly_clipped == 0 || remaining < m {
                break;
            }
            next_mask.copy_from_slice(&mask);
            for &idx in to_clip {
                next_mask[idx] = false;
            }
            if let Some((next_c, next_cov)) = fit_once(&next_mask) {
                std::mem::swap(&mut mask, &mut next_mask);
                coeffs = next_c;
                cov = next_cov;
                iterations += 1;
            } else {
                break;
            }
        }
    }

    let n_anchor_pixels = mask.iter().filter(|&&b| b).count();
    let n_clipped_pixels = start_anchor_count.saturating_sub(n_anchor_pixels);
    let dof = n_anchor_pixels.saturating_sub(m).max(1) as f64;

    // Chi-squared on final unclipped continuum anchors
    let mut chi2 = 0.0_f64;
    let mut rss = 0.0_f64;
    for i in 0..n {
        if !mask[i] {
            continue;
        }
        let mut c_val = 0.0;
        for k in 0..m {
            c_val += coeffs[k] * basis[i][k];
        }
        let r = flux[i] - c_val;
        rss += r * r;
        chi2 += (r / sigmas[i]).powi(2);
    }
    let raw_reduced_chi2 = chi2 / dof;
    let reduced_chi2 = if raw_reduced_chi2.is_finite() {
        raw_reduced_chi2
    } else {
        0.0
    };

    // If no formal flux_err was supplied, scale covariance by empirical residual variance s^2 = RSS / dof
    if !has_formal_err {
        let s2 = rss / dof;
        if s2.is_finite() {
            for row in cov.iter_mut().take(m) {
                for val in row.iter_mut().take(m) {
                    *val *= s2;
                }
            }
        } else {
            for row in cov.iter_mut().take(m) {
                for val in row.iter_mut().take(m) {
                    *val = 0.0;
                }
            }
        }
    }

    // Evaluate continuum curve, exact covariance uncertainty sigma_C(v), and normalized flux
    let mut continuum_curve = Vec::with_capacity(n);
    let mut continuum_err = Vec::with_capacity(n);
    let mut continuum_rel_err = Vec::with_capacity(n);
    let mut normalized_flux = Vec::with_capacity(n);
    let mut normalized_err = Vec::with_capacity(n);

    for i in 0..n {
        let p = &basis[i];
        let mut c_val = 0.0;
        for k in 0..m {
            c_val += coeffs[k] * p[k];
        }
        let mut var_c = 0.0;
        for r in 0..m {
            let mut cov_p = 0.0;
            for c in 0..m {
                cov_p += cov[r][c] * p[c];
            }
            var_c += p[r] * cov_p;
        }
        let raw_sig_c = var_c.max(0.0).sqrt();
        let sig_c = if raw_sig_c.is_finite() {
            raw_sig_c
        } else {
            0.0
        };

        let c_valid = c_val.is_finite();
        continuum_curve.push(if c_valid { c_val } else { 1.0 });
        continuum_err.push(sig_c);

        if c_valid && c_val.abs() > 1e-12 {
            let abs_c = c_val.abs();
            let f_norm = if flux[i].is_finite() {
                flux[i] / c_val
            } else {
                1.0
            };
            normalized_flux.push(if f_norm.is_finite() { f_norm } else { 1.0 });
            let n_err = sigmas[i] / abs_c;
            normalized_err.push(if n_err.is_finite() { n_err } else { sigmas[i] });
            let rel_err = sig_c / abs_c;
            continuum_rel_err.push(if rel_err.is_finite() { rel_err } else { 0.0 });
        } else {
            normalized_flux.push(1.0);
            normalized_err.push(sigmas[i]);
            continuum_rel_err.push(0.0);
        }
    }

    ContinuumFitResult {
        degree: eff_degree,
        coeffs: coeffs[..m].to_vec(),
        continuum_curve,
        continuum_err,
        continuum_rel_err,
        normalized_flux,
        normalized_err,
        reduced_chi2,
        n_anchor_pixels,
        n_clipped_pixels,
        iterations,
        used_mask: mask,
    }
}

/// Single Doppler-parameter Curve of Growth ($W_r$ and $\log_{10} W_r$ vs. $\log_{10} N$).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CogCurve {
    /// Doppler broadening parameter $b$ [km/s].
    pub b_kms: f64,
    /// Rest-frame equivalent width $W_r$ [mÅ] evaluated along `log_n_grid`.
    pub ew_ma: Vec<f64>,
    /// $\log_{10}(W_r / \mathrm{m\AA})$ evaluated along `log_n_grid`.
    pub log_ew_ma: Vec<f64>,
}

/// Exact Voigt Curve-of-Growth response for a single resonance transition across multiple $b$ values.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct CogResponse {
    /// Canonical ion identifier (e.g., `"HI"`, `"OVI"`, `"MgII"`).
    pub ion: String,
    /// Rest-frame transition wavelength $\lambda_0$ [Å].
    pub lambda0_a: f64,
    /// Dimensionless oscillator strength $f_{\mathrm{osc}}$.
    pub f_osc: f64,
    /// Natural radiative damping constant $\Gamma$ [s^-1].
    pub gamma_s: f64,
    /// Monotonic grid of $\log_{10}(N / \mathrm{cm}^{-2})$ values spanning `[11.5, 21.5]`.
    pub log_n_grid: Vec<f64>,
    /// Curve-of-Growth series for each requested Doppler parameter $b$ [km/s].
    pub curves: Vec<CogCurve>,
}

/// Evaluate exact FP64 Voigt function $H(a, u)$ for $u \ge 0$, using [`faddeeva_voigt_h`]
/// Evaluate the exact FP64 Voigt function $H(a, u)$ via [`faddeeva_voigt_h`], which uses
/// the 40-term Weideman expansion in the core and an exact 8-point Gauss-Hermite + rescaled
/// asymptotic wing path for $|z|^2 \ge 100$ without intermediate overflow or cancellation.
const INV_SQRT_PI: f64 = 0.564_189_583_547_756_3;

#[inline]
fn voigt_h_exact(a: f64, u: f64) -> f64 {
    faddeeva_voigt_h(a, u)
}

/// Evaluate the exact Voigt Curve-of-Growth rest-frame equivalent width $W_r\,[\mathrm{m\AA}]$
/// for a single absorption component by integrating $1 - \exp(-\tau(v))$ over velocity.
///
/// Uses composite 8-point Gauss-Legendre quadrature across two seamlessly joined domains in
/// dimensionless velocity $u = v / b$:
/// 1. Linear Doppler-core + knee grid on $[0, u_{\mathrm{core}}]$ resolving steep saturated edges,
/// 2. Logarithmic wing grid on $[u_{\mathrm{core}}, u_{\max}]$ with
///    $v_{\max} = b \cdot u_{\max} \ge \max(20\,b,\;\text{damping\_wing\_span})$ capturing
///    arbitrarily wide DLA Lorentzian damping wings (even at $\log_{10} N = 21.5$),
/// 3. Plus the exact analytic Lorentzian far-wing tail beyond $u_{\max}$.
///
/// # Arguments
/// * `log_n` - $\log_{10}(N / \mathrm{cm}^{-2})$ column density.
/// * `b_kms` - Doppler broadening parameter $b$ [km/s].
/// * `lambda0_a` - Rest-frame transition wavelength $\lambda_0$ [Å].
/// * `f_osc` - Dimensionless oscillator strength $f_{\mathrm{osc}}$.
/// * `gamma_s` - Natural radiative damping constant $\Gamma$ [s^-1].
pub fn curve_of_growth_ew_ma(
    log_n: f64,
    b_kms: f64,
    lambda0_a: f64,
    f_osc: f64,
    gamma_s: f64,
) -> f64 {
    if !log_n.is_finite()
        || !b_kms.is_finite()
        || !lambda0_a.is_finite()
        || !f_osc.is_finite()
        || !gamma_s.is_finite()
        || b_kms <= 0.0
        || lambda0_a <= 0.0
        || f_osc <= 0.0
        || gamma_s < 0.0
    {
        return 0.0;
    }

    let n_col = 10.0_f64.powf(log_n);
    if !n_col.is_finite() || n_col <= 0.0 {
        return 0.0;
    }

    let lambda_cm = lambda0_a * 1e-8;
    let b_cms = b_kms * 1e5;
    if !b_cms.is_finite() || b_cms <= 0.0 {
        return 0.0;
    }
    let a_damp = (gamma_s * lambda_cm) / (4.0 * PI * b_cms);
    let tau_0 = (SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm * n_col) / b_cms;
    // Exact Lorentzian damping-wing asymptote W_r [mA] = 1000 * (lambda_0 / c) * lambda_cm
    // * sqrt((e^2 / (m_e c)) * N * f * Gamma), which is strictly independent of Doppler b
    // when b -> 0+ and tau_0 * a >> 1.
    let damping_asymptote_ma = || -> f64 {
        if gamma_s <= 0.0 {
            return 0.0;
        }
        let e2_over_mec = SQRT_PI_E2_OVER_MEC * INV_SQRT_PI;
        let rad = (e2_over_mec * f_osc * gamma_s).sqrt() * n_col.sqrt();
        let ew = 1000.0 * (lambda0_a / C_KMS) * (lambda_cm * rad / 1.0e5);
        if ew.is_finite() && ew > 0.0 {
            ew
        } else {
            0.0
        }
    };
    if !a_damp.is_finite() || !tau_0.is_finite() {
        return damping_asymptote_ma();
    }
    if tau_0 <= 0.0 {
        return 0.0;
    }

    // Characteristic Lorentzian wing radius u_d where tau(u_d) ~ (u_d / u)^2 = 1
    let u_d_sq = tau_0 * a_damp * INV_SQRT_PI;
    if !u_d_sq.is_finite() {
        return damping_asymptote_ma();
    }
    let u_d = u_d_sq.max(0.0).sqrt();

    // Gaussian saturation shoulder u_gauss = sqrt(ln(tau_0)) for tau_0 > 1
    let u_gauss = if tau_0 > 1.0 { tau_0.ln().sqrt() } else { 0.0 };
    let u_core = (u_gauss + 6.0).max(10.0);

    // Ensure velocity span v_max = b * u_max >= max(25 * b, 200 * b * a, 200 * b * u_d)
    let damping_wing_u = (200.0 * u_d).max(200.0 * a_damp);
    let u_max = 25.0_f64.max(damping_wing_u).max(2.0 * u_core);
    if !u_max.is_finite() {
        return damping_asymptote_ma();
    }

    let absorb_at = |u: f64| -> f64 {
        let tau = tau_0 * voigt_h_exact(a_damp, u);
        if !tau.is_finite() {
            if tau.is_sign_positive() {
                1.0
            } else {
                0.0
            }
        } else if tau <= 0.0 {
            0.0
        } else if tau >= 700.0 {
            1.0
        } else {
            -((-tau).exp_m1())
        }
    };

    // 1. Core + saturated knee: when the damping wing radius u_d is far beyond both u_core
    //    and a_damp, tau(u) >= 400 everywhere on [0, 0.03 * u_d], so 1 - exp(-tau) == 1.0 to
    //    < 1e-170 and we integrate [0, u_sat] analytically while concentrating all 16 log-wing
    //    panels across the fixed ratio [0.03 * u_d, 200 * u_d] (~3.8 decades).
    let (mut half_integral, wing_start) = if u_d > 25.0 * u_core && u_d > 25.0 * a_damp {
        let u_sat = 0.03 * u_d;
        (u_sat, u_sat)
    } else {
        const CORE_PANELS: usize = 16;
        let core_du = u_core / (CORE_PANELS as f64);
        let half_core = 0.5 * core_du;
        let mut core_sum = 0.0_f64;
        for p in 0..CORE_PANELS {
            let mid = (p as f64) * core_du + half_core;
            for (&node, &weight) in GL8_NODES.iter().zip(GL8_WEIGHTS.iter()) {
                core_sum += weight * absorb_at(mid + half_core * node);
            }
        }
        (half_core * core_sum, u_core)
    };

    // 2. Logarithmic damping-wing grid on [wing_start, u_max] via t = ln(u), du = u dt (16 panels)
    const WING_PANELS: usize = 16;
    let t0 = wing_start.ln();
    let t1 = u_max.ln();
    if t1 > t0 {
        let wing_dt = (t1 - t0) / (WING_PANELS as f64);
        let half_wing = 0.5 * wing_dt;
        let wing_step = wing_dt.exp();
        let mut node_exp = [0.0_f64; 8];
        for (slot, &node) in node_exp.iter_mut().zip(GL8_NODES.iter()) {
            *slot = (half_wing * (1.0 + node)).exp();
        }
        let mut wing_sum = 0.0_f64;
        let mut u_panel = wing_start;
        for _ in 0..WING_PANELS {
            for (&ne, &weight) in node_exp.iter().zip(GL8_WEIGHTS.iter()) {
                let u = u_panel * ne;
                wing_sum += weight * u * absorb_at(u);
            }
            u_panel *= wing_step;
        }
        half_integral += half_wing * wing_sum;
    }

    // 3. Exact analytic far-wing Lorentzian tail beyond u_max (where tau(u) ~ u_d^2 / u^2 << 1)
    if a_damp > 0.0 && u_d_sq > 0.0 {
        let ratio = u_d_sq / u_max;
        let tau_edge = ratio / u_max;
        let tail = ratio * (1.0 - tau_edge / 6.0).max(0.0);
        if tail.is_finite() {
            half_integral += tail;
        }
    }

    // Convert symmetric integral 2 * b_kms * integral_0^inf (1 - exp(-tau)) du into W_r [mÅ]
    let ew_ma = 1000.0 * (lambda0_a / C_KMS) * (2.0 * b_kms * half_integral);
    if ew_ma.is_finite() && ew_ma > 0.0 {
        ew_ma
    } else {
        0.0
    }
}

/// Compute exact Voigt Curves of Growth across $\log_{10} N \in [11.5, 21.5]$ (`61` points)
/// for any of the 16 canonical HaloSight ions and a slice of Doppler parameters $b$ [km/s].
///
/// Accepts flexible ion keys (e.g. `"HI"`, `"HI 1216"`, `"OVI"`, `"OVI 1032"`, `"O VI"`,
/// `"MgII 2796"`), returning `None` for unrecognized ions. If `b_values_kms` contains no
/// positive finite values, defaults to `[10.0, 25.0, 50.0]` km/s.
pub fn compute_cog_curves(ion_key: &str, b_values_kms: &[f64]) -> Option<CogResponse> {
    let ion = IonId::from_name(ion_key)?;
    let spec = ion.spec();

    let mut valid_b: Vec<f64> = b_values_kms
        .iter()
        .copied()
        .filter(|b| b.is_finite() && *b > 0.0)
        .collect();
    if valid_b.is_empty() {
        valid_b.extend_from_slice(&DEFAULT_COG_B_KMS);
    }

    let round6 = |v: f64| (v * 1_000_000.0).round() / 1_000_000.0;
    let step = (COG_LOG_N_MAX - COG_LOG_N_MIN) / ((COG_GRID_POINTS - 1) as f64);
    let log_n_grid: Vec<f64> = (0..COG_GRID_POINTS)
        .map(|i| round6(COG_LOG_N_MIN + (i as f64) * step))
        .collect();

    let curves: Vec<CogCurve> = valid_b
        .into_iter()
        .map(|b_kms| {
            let mut ew_ma = Vec::with_capacity(COG_GRID_POINTS);
            let mut log_ew_ma = Vec::with_capacity(COG_GRID_POINTS);
            for &log_n in &log_n_grid {
                let ew = curve_of_growth_ew_ma(
                    log_n,
                    b_kms,
                    spec.lambda_a,
                    spec.f_osc,
                    spec.gamma_s,
                );
                ew_ma.push(ew);
                log_ew_ma.push(ew.max(1e-12).log10());
            }
            CogCurve {
                b_kms,
                ew_ma,
                log_ew_ma,
            }
        })
        .collect();

    Some(CogResponse {
        ion: spec.name.to_string(),
        lambda0_a: spec.lambda_a,
        f_osc: spec.f_osc,
        gamma_s: spec.gamma_s,
        log_n_grid,
        curves,
    })
}

/// Multi-ion absorption velocity cross-correlation $\xi(\Delta v)$ result.
///
/// Computed on continuum-normalized absorption decrements
/// $d(v) = \max(0, 1 - F(v))$ using exact zero-mean normalized Pearson correlation
/// with parabolic sub-pixel peak interpolation.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct VelocityXcorrResult {
    /// Peak velocity offset $\Delta v_{\mathrm{peak}}$ of Ion B relative to Ion A [km/s].
    /// Positive values indicate Ion B is redshifted relative to Ion A ($v_B > v_A$).
    pub dv_peak_kms: f64,
    /// Peak normalized Pearson correlation coefficient $r_{\max} \in [-1, 1]$.
    pub r_max: f64,
    /// Full-width at half-maximum of the primary correlation peak [km/s].
    pub fwhm_kms: f64,
    /// Sampled velocity lags $\Delta v$ [km/s].
    pub lags_kms: Vec<f64>,
    /// Normalized zero-mean cross-correlation $\xi(\Delta v) \in [-1, 1]$ at each lag.
    pub xi: Vec<f64>,
    /// True when the ions are kinematically aligned (`|dv_peak_kms| <= 15.0 && r_max >= 0.5`).
    pub aligned: bool,
}

impl Default for VelocityXcorrResult {
    fn default() -> Self {
        Self {
            dv_peak_kms: 0.0,
            r_max: 0.0,
            fwhm_kms: 0.0,
            lags_kms: Vec::new(),
            xi: Vec::new(),
            aligned: false,
        }
    }
}

/// Linearly interpolate `y(x_target)` on an ascending `(x, y)` grid.
fn interp_sorted(xs: &[f64], ys: &[f64], x_target: f64) -> f64 {
    let n = xs.len().min(ys.len());
    if n == 0 {
        return 0.0;
    }
    if x_target <= xs[0] {
        return ys[0];
    }
    if x_target >= xs[n - 1] {
        return ys[n - 1];
    }
    let idx = xs.partition_point(|&v| v < x_target);
    if idx == 0 {
        return ys[0];
    }
    if idx >= n {
        return ys[n - 1];
    }
    let x0 = xs[idx - 1];
    let x1 = xs[idx];
    let dx = x1 - x0;
    let num = x_target - x0;
    if !dx.is_finite() || dx.abs() <= 1e-12 || !num.is_finite() {
        return ys[idx];
    }
    let t = (num / dx).clamp(0.0, 1.0);
    ys[idx - 1] + t * (ys[idx] - ys[idx - 1])
}

/// Compute exact zero-mean normalized cross-correlation $\xi(\Delta v)$ between two
/// continuum-normalized absorption spectra on their absorption decrements
/// $d(v) = \max(0, 1 - F(v))$, with parabolic sub-pixel peak interpolation and FWHM.
///
/// Sign convention: positive `dv_peak_kms` means Ion B is shifted to higher velocity
/// relative to Ion A ($d_B(v + \Delta v) \approx d_A(v)$).
pub fn compute_velocity_xcorr(
    vel_kms: &[f64],
    flux_a: &[f64],
    flux_b: &[f64],
    max_lag_kms: f64,
) -> VelocityXcorrResult {
    let n_raw = vel_kms.len().min(flux_a.len()).min(flux_b.len());
    if n_raw < 3 {
        return VelocityXcorrResult::default();
    }

    // Collect finite velocity samples and absorption decrements d(v) = max(0, 1 - F(v)).
    let mut samples: Vec<(f64, f64, f64)> = Vec::with_capacity(n_raw);
    for i in 0..n_raw {
        let v = vel_kms[i];
        if !v.is_finite() {
            continue;
        }
        let fa = if flux_a[i].is_finite() {
            flux_a[i]
        } else {
            1.0
        };
        let fb = if flux_b[i].is_finite() {
            flux_b[i]
        } else {
            1.0
        };
        samples.push((v, (1.0 - fa).max(0.0), (1.0 - fb).max(0.0)));
    }
    if samples.len() < 3 {
        return VelocityXcorrResult::default();
    }
    if !samples.windows(2).all(|w| w[0].0 <= w[1].0) {
        if samples.windows(2).all(|w| w[0].0 >= w[1].0) {
            samples.reverse();
        } else {
            samples.sort_by(|a, b| a.0.total_cmp(&b.0));
        }
    }

    let n = samples.len();
    let v_start = samples[0].0;
    let v_end = samples[n - 1].0;
    let span = v_end - v_start;
    if !span.is_finite() || span <= 1e-9 {
        return VelocityXcorrResult::default();
    }

    // Pearson correlation is strictly invariant under positive rescaling; guard only when
    // extreme magnitudes (> 1e100) could overflow squared deviations (xa * xa) to Inf.
    let mut scale_a = 1.0_f64;
    let mut scale_b = 1.0_f64;
    if samples.iter().any(|s| s.1 > 1e100 || s.2 > 1e100) {
        let max_a = samples.iter().map(|s| s.1).fold(0.0_f64, f64::max);
        let max_b = samples.iter().map(|s| s.2).fold(0.0_f64, f64::max);
        if max_a > 1e100 && max_a.is_finite() {
            scale_a = max_a;
            for s in &mut samples {
                s.1 /= max_a;
            }
        }
        if max_b > 1e100 && max_b.is_finite() {
            scale_b = max_b;
            for s in &mut samples {
                s.2 /= max_b;
            }
        }
    }
    // Scale variance guards consistently with rescaling while retaining exact 1e-12
    // semantics when unscaled and rejecting f64 roundoff noise when rescaled.
    let var_guard_a = if scale_a > 1.0 {
        ((1e-12 / scale_a) / scale_a).max(1e-26)
    } else {
        1e-12
    };
    let var_guard_b = if scale_b > 1.0 {
        ((1e-12 / scale_b) / scale_b).max(1e-26)
    } else {
        1e-12
    };

    let dv = span / ((n - 1) as f64);

    // Check grid uniformity; resample linearly onto a uniform grid if non-uniform.
    let mut uniform = true;
    for w in samples.windows(2) {
        let step = w[1].0 - w[0].0;
        if step <= 0.0 || (step - dv).abs() > 0.01 * dv {
            uniform = false;
            break;
        }
    }

    let (da, db): (Vec<f64>, Vec<f64>) = if uniform {
        (
            samples.iter().map(|s| s.1).collect(),
            samples.iter().map(|s| s.2).collect(),
        )
    } else {
        let xs: Vec<f64> = samples.iter().map(|s| s.0).collect();
        let ya: Vec<f64> = samples.iter().map(|s| s.1).collect();
        let yb: Vec<f64> = samples.iter().map(|s| s.2).collect();
        let mut ua = Vec::with_capacity(n);
        let mut ub = Vec::with_capacity(n);
        for i in 0..n {
            let v = v_start + (i as f64) * dv;
            ua.push(interp_sorted(&xs, &ya, v));
            ub.push(interp_sorted(&xs, &yb, v));
        }
        (ua, ub)
    };

    let eff_max_lag = if max_lag_kms.is_finite() && max_lag_kms > 0.0 {
        max_lag_kms.min(0.85 * span)
    } else {
        (0.5 * span).min(250.0)
    };
    let max_lag_pix = ((eff_max_lag / dv).floor() as isize)
        .min((n as isize) - 3)
        .max(0);

    let total_lags = (2 * max_lag_pix + 1) as usize;
    let mut lags_kms = Vec::with_capacity(total_lags);
    let mut xi = Vec::with_capacity(total_lags);

    // Global variance guard: flat/zero-signal spectra have zero correlation everywhere.
    let mean_a_all = da.iter().sum::<f64>() / (n as f64);
    let mean_b_all = db.iter().sum::<f64>() / (n as f64);
    let var_a_all = da.iter().map(|&x| (x - mean_a_all).powi(2)).sum::<f64>();
    let var_b_all = db.iter().map(|&x| (x - mean_b_all).powi(2)).sum::<f64>();
    if var_a_all <= var_guard_a || var_b_all <= var_guard_b {
        for k in -max_lag_pix..=max_lag_pix {
            lags_kms.push((k as f64) * dv);
            xi.push(0.0);
        }
        return VelocityXcorrResult {
            dv_peak_kms: 0.0,
            r_max: 0.0,
            fwhm_kms: 0.0,
            lags_kms,
            xi,
            aligned: false,
        };
    }

    // Precompute prefix sums so per-lag window means are O(1), halving memory passes
    // while retaining two-pass centered variance stability.
    let mut prefix_a = Vec::with_capacity(n + 1);
    let mut prefix_b = Vec::with_capacity(n + 1);
    prefix_a.push(0.0_f64);
    prefix_b.push(0.0_f64);
    let mut acc_a = 0.0_f64;
    let mut acc_b = 0.0_f64;
    for (&a_val, &b_val) in da.iter().zip(db.iter()) {
        acc_a += a_val;
        acc_b += b_val;
        prefix_a.push(acc_a);
        prefix_b.push(acc_b);
    }

    // Exact zero-mean normalized Pearson cross-correlation at each integer pixel lag k:
    // lag k pairs d_A[i] with d_B[i + k] so positive k corresponds to v_B > v_A.
    for k in -max_lag_pix..=max_lag_pix {
        lags_kms.push((k as f64) * dv);
        let (start_a, start_b, len) = if k >= 0 {
            let ku = k as usize;
            (0usize, ku, n.saturating_sub(ku))
        } else {
            let ku = (-k) as usize;
            (ku, 0usize, n.saturating_sub(ku))
        };

        if len < 3 {
            xi.push(0.0);
            continue;
        }

        let inv_len = 1.0 / (len as f64);
        let mean_a = (prefix_a[start_a + len] - prefix_a[start_a]) * inv_len;
        let mean_b = (prefix_b[start_b + len] - prefix_b[start_b]) * inv_len;

        let mut num = 0.0_f64;
        let mut den_a = 0.0_f64;
        let mut den_b = 0.0_f64;
        for (&a_val, &b_val) in da[start_a..(start_a + len)]
            .iter()
            .zip(&db[start_b..(start_b + len)])
        {
            let xa = a_val - mean_a;
            let xb = b_val - mean_b;
            num += xa * xb;
            den_a += xa * xa;
            den_b += xb * xb;
        }

        let r = if den_a > var_guard_a && den_b > var_guard_b {
            let raw = num / (den_a.sqrt() * den_b.sqrt());
            if raw.is_finite() {
                raw.clamp(-1.0, 1.0)
            } else {
                0.0
            }
        } else {
            0.0
        };
        xi.push(r);
    }

    // Locate discrete maximum (breaking ties in favor of smaller |lag|).
    let mut best_idx = 0usize;
    let mut best_val = f64::NEG_INFINITY;
    for (idx, &val) in xi.iter().enumerate() {
        if val > best_val + 1e-12
            || ((val - best_val).abs() <= 1e-12
                && lags_kms[idx].abs() < lags_kms[best_idx].abs())
        {
            best_val = val;
            best_idx = idx;
        }
    }

    // Parabolic 3-point sub-pixel peak interpolation
    let (dv_peak_kms, r_max) = if best_idx > 0 && best_idx + 1 < xi.len() {
        let y_m = xi[best_idx - 1];
        let y_0 = xi[best_idx];
        let y_p = xi[best_idx + 1];
        let denom = y_m - 2.0 * y_0 + y_p;
        if denom < -1e-12 {
            let delta = (0.5 * (y_m - y_p) / denom).clamp(-0.5, 0.5);
            let peak_v = lags_kms[best_idx] + delta * dv;
            let peak_r = (y_0 - 0.25 * (y_m - y_p) * delta).clamp(-1.0, 1.0);
            (peak_v, peak_r)
        } else {
            (lags_kms[best_idx], y_0.clamp(-1.0, 1.0))
        }
    } else {
        (lags_kms[best_idx], xi[best_idx].clamp(-1.0, 1.0))
    };

    // Full-width at half-maximum around the primary correlation peak.
    // Guard against lag-window truncation: if neither side drops to 0.5 * r_max within
    // [-eff_max_lag, +eff_max_lag], report 0.0 (unresolved FWHM) rather than saturating
    // at 2 * eff_max_lag; if only one side crosses, mirror the resolved HWHM symmetrically.
    let fwhm_kms = if r_max > 1e-9 && xi.len() >= 3 {
        let half = 0.5 * r_max;

        let mut v_left = lags_kms[0];
        let mut left_crossed = false;
        let mut i = best_idx;
        while i > 0 {
            if xi[i - 1] <= half {
                let y_hi = xi[i];
                let y_lo = xi[i - 1];
                let frac = if (y_hi - y_lo).abs() > 1e-12 {
                    ((y_hi - half) / (y_hi - y_lo)).clamp(0.0, 1.0)
                } else {
                    0.5
                };
                v_left = lags_kms[i] - frac * (lags_kms[i] - lags_kms[i - 1]);
                left_crossed = true;
                break;
            }
            i -= 1;
        }

        let mut v_right = lags_kms[xi.len() - 1];
        let mut right_crossed = false;
        let mut j = best_idx;
        while j + 1 < xi.len() {
            if xi[j + 1] <= half {
                let y_hi = xi[j];
                let y_lo = xi[j + 1];
                let frac = if (y_hi - y_lo).abs() > 1e-12 {
                    ((y_hi - half) / (y_hi - y_lo)).clamp(0.0, 1.0)
                } else {
                    0.5
                };
                v_right = lags_kms[j] + frac * (lags_kms[j + 1] - lags_kms[j]);
                right_crossed = true;
                break;
            }
            j += 1;
        }

        match (left_crossed, right_crossed) {
            (true, true) => (v_right - v_left).max(0.0),
            (true, false) => (2.0 * (dv_peak_kms - v_left)).max(0.0),
            (false, true) => (2.0 * (v_right - dv_peak_kms)).max(0.0),
            (false, false) => 0.0,
        }
    } else {
        0.0
    };

    let aligned = dv_peak_kms.abs() <= 15.0 && r_max >= 0.5;

    VelocityXcorrResult {
        dv_peak_kms,
        r_max,
        fwhm_kms,
        lags_kms,
        xi,
        aligned,
    }
}

/// A single sightline measurement in a halo ensemble (`b_kpc`, `log10 N [cm^-2]`).
#[derive(Debug, Clone, Copy, PartialEq, Serialize, Deserialize)]
pub struct EnsembleSightlineSample {
    /// Impact parameter $b$ [kpc].
    pub b_kpc: f64,
    /// Total ion column density $\log_{10}(N / \mathrm{cm}^{-2})$; `f64::NEG_INFINITY` for a
    /// sightline with zero column (a non-detection). NaN or `+inf` samples are dropped.
    pub log_n: f64,
}

/// Aggregated radial-bin statistics for a halo sightline ensemble.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RadialEnsembleBin {
    /// Lower edge of impact parameter bin [kpc] (inclusive).
    pub b_min_kpc: f64,
    /// Upper edge of impact parameter bin [kpc] (exclusive, except final bin inclusive).
    pub b_max_kpc: f64,
    /// Total sightlines falling in this radial bin.
    pub n_rays: usize,
    /// Sightlines with $\log_{10} N \ge \log_{10} N_{\mathrm{thresh}}$.
    pub n_detected: usize,
    /// Median $\log_{10} N$ across sightlines in this bin (`None` if `n_rays == 0` or it falls on a zero-column ray).
    pub median_log_n: Option<f64>,
    /// 25th percentile $\log_{10} N$ (`None` if `n_rays == 0` or it falls on a zero-column ray).
    pub p25_log_n: Option<f64>,
    /// 75th percentile $\log_{10} N$ (`None` if `n_rays == 0` or it falls on a zero-column ray).
    pub p75_log_n: Option<f64>,
    /// Interquartile range `p75 - p25` [dex] (`None` if `n_rays == 0` or it falls on a zero-column ray).
    pub iqr_log_n: Option<f64>,
    /// Covering fraction $f_c = N_{\mathrm{det}} / N_{\mathrm{rays}}$ (`0.0` if `n_rays == 0`).
    pub covering_fraction: f64,
    /// Lower bound of the 68% ($1\sigma$, $z = 1$) Wilson score confidence interval on $f_c$.
    pub fc_ci68_lo: f64,
    /// Upper bound of the 68% ($1\sigma$, $z = 1$) Wilson score confidence interval on $f_c$.
    pub fc_ci68_hi: f64,
}

/// Complete radial ensemble summary for one ion across a halo.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct RadialEnsembleStats {
    /// Halo or snapshot label (e.g., `"TNG50_sub488530"`).
    pub halo_name: String,
    /// Ion identifier (e.g., `"OVI"`, `"HI"`).
    pub ion: String,
    /// Covering-fraction detection threshold $\log_{10}(N_{\mathrm{thresh}} / \mathrm{cm}^{-2})$.
    pub log_n_threshold: f64,
    /// Total sightlines included across all radial bins.
    pub total_rays: usize,
    /// Total detected sightlines across all radial bins.
    pub total_detected: usize,
    /// Overall median $\log_{10} N$ across included sightlines (`None` if `total_rays == 0` or it falls on a zero-column ray).
    pub overall_median_log_n: Option<f64>,
    /// Overall 25th percentile $\log_{10} N$ (`None` if `total_rays == 0` or it falls on a zero-column ray).
    pub overall_p25_log_n: Option<f64>,
    /// Overall 75th percentile $\log_{10} N$ (`None` if `total_rays == 0` or it falls on a zero-column ray).
    pub overall_p75_log_n: Option<f64>,
    /// Overall ensemble covering fraction $f_c$.
    pub overall_covering_fraction: f64,
    /// Overall 68% Wilson CI lower bound.
    pub overall_fc_ci68_lo: f64,
    /// Overall 68% Wilson CI upper bound.
    pub overall_fc_ci68_hi: f64,
    /// Per-radial-bin statistics ordered by ascending impact parameter.
    pub bins: Vec<RadialEnsembleBin>,
}

/// Compute the 68% ($1\sigma$, $z = 1.0$) Wilson score confidence interval `(lo, hi)`
/// for a binomial proportion $k / n$.
///
/// Guarantees `0.0 <= lo <= k/n <= hi <= 1.0` for all $0 \le k \le n$, and returns
/// `(0.0, 0.0)` when `n == 0`.
pub fn wilson_ci68(k: usize, n: usize) -> (f64, f64) {
    if n == 0 {
        return (0.0, 0.0);
    }
    let nf = n as f64;
    let p = (k.min(n) as f64) / nf;
    let z = 1.0_f64;
    let z2 = z * z;
    let denom = 1.0 + z2 / nf;
    let center = (p + z2 / (2.0 * nf)) / denom;
    let rad = (p * (1.0 - p) / nf + z2 / (4.0 * nf * nf)).max(0.0).sqrt();
    let half = (z * rad) / denom;
    let lo = if k == 0 {
        0.0
    } else {
        (center - half).clamp(0.0, p)
    };
    let hi = if k >= n {
        1.0
    } else {
        (center + half).clamp(p, 1.0)
    };
    (lo, hi)
}

#[inline]
fn linear_sorted_quantile(sorted: &[f64], q: f64) -> f64 {
    if sorted.is_empty() {
        return 0.0;
    }
    if sorted.len() == 1 {
        return sorted[0];
    }
    let qc = q.clamp(0.0, 1.0);
    let pos = qc * ((sorted.len() - 1) as f64);
    let lo = pos.floor() as usize;
    let hi = (lo + 1).min(sorted.len() - 1);
    let frac = pos - (lo as f64);
    sorted[lo] + frac * (sorted[hi] - sorted[lo])
}

/// Quantile of an ascending `sorted` sample whose zero-column sightlines are stored as
/// `log N = -inf`. Those rays are exact values below every finite column, so they keep their
/// place in the order statistics; a quantile that lands on (or interpolates from) one has no
/// finite `log N` and is `None`.
#[inline]
fn censored_sorted_quantile(sorted: &[f64], q: f64) -> Option<f64> {
    if sorted.is_empty() {
        return None;
    }
    let pos = q.clamp(0.0, 1.0) * ((sorted.len() - 1) as f64);
    let lo = sorted[pos.floor() as usize];
    lo.is_finite().then(|| linear_sorted_quantile(sorted, q))
}

/// Compute binned radial column-density statistics (median, IQR `[p25, p75]`, and
/// covering fraction $f_c$ with 68% Wilson score confidence intervals) across a halo
/// sightline ensemble.
pub fn compute_radial_ensemble_stats(
    halo_name: &str,
    ion: &str,
    samples: &[EnsembleSightlineSample],
    bin_edges_kpc: &[f64],
    log_n_threshold: f64,
) -> RadialEnsembleStats {
    let eff_threshold = if log_n_threshold.is_finite() {
        log_n_threshold
    } else {
        0.0
    };
    let valid_samples: Vec<EnsembleSightlineSample> = samples
        .iter()
        .copied()
        .filter(|s| {
            s.b_kpc.is_finite()
                && s.b_kpc >= 0.0
                && (s.log_n.is_finite() || s.log_n == f64::NEG_INFINITY)
        })
        .collect();

    // Canonicalize bin edges: finite, non-negative, strictly ascending.
    let mut edges: Vec<f64> = bin_edges_kpc
        .iter()
        .copied()
        .filter(|e| e.is_finite() && *e >= 0.0)
        .collect();
    edges.sort_by(|a, b| a.total_cmp(b));
    edges.dedup_by(|a, b| (*a - *b).abs() <= 1e-9);

    if edges.len() < 2 {
        let max_b = valid_samples
            .iter()
            .map(|s| s.b_kpc)
            .fold(0.0_f64, f64::max);
        let top = if max_b > 0.0 {
            let rounded = (max_b / 10.0).ceil() * 10.0;
            if rounded.is_finite() && rounded > 0.0 {
                rounded
            } else {
                max_b
            }
        } else {
            250.0
        };
        let n_auto = 5usize;
        let step = top / (n_auto as f64);
        edges = (0..=n_auto)
            .map(|i| {
                let e = (i as f64) * step;
                if e.is_finite() { e } else { top }
            })
            .collect();
    }

    let n_bins = edges.len() - 1;
    let mut bins = Vec::with_capacity(n_bins);
    let mut all_log_n: Vec<f64> = Vec::new();
    let mut total_rays = 0usize;
    let mut total_detected = 0usize;

    for bin_idx in 0..n_bins {
        let b_min = edges[bin_idx];
        let b_max = edges[bin_idx + 1];
        let is_last = bin_idx + 1 == n_bins;

        let mut vals: Vec<f64> = Vec::new();
        let mut n_det = 0usize;

        for s in &valid_samples {
            let in_bin = if is_last {
                s.b_kpc >= b_min && s.b_kpc <= b_max + 1e-9
            } else {
                s.b_kpc >= b_min && s.b_kpc < b_max
            };
            if !in_bin {
                continue;
            }
            let ln = s.log_n;
            vals.push(ln);
            all_log_n.push(ln);
            if ln >= eff_threshold {
                n_det += 1;
            }
        }

        let n_rays = vals.len();
        total_rays += n_rays;
        total_detected += n_det;

        let (median_log_n, p25_log_n, p75_log_n, iqr_log_n, covering_fraction, fc_ci68_lo, fc_ci68_hi) =
            if n_rays > 0 {
                vals.sort_by(|a, b| a.total_cmp(b));
                let p25 = censored_sorted_quantile(&vals, 0.25);
                let med = censored_sorted_quantile(&vals, 0.50);
                let p75 = censored_sorted_quantile(&vals, 0.75);
                let fc = (n_det as f64) / (n_rays as f64);
                let (lo, hi) = wilson_ci68(n_det, n_rays);
                let iqr = p25.zip(p75).map(|(a, b)| b - a);
                (med, p25, p75, iqr, fc, lo, hi)
            } else {
                (None, None, None, None, 0.0, 0.0, 0.0)
            };

        bins.push(RadialEnsembleBin {
            b_min_kpc: b_min,
            b_max_kpc: b_max,
            n_rays,
            n_detected: n_det,
            median_log_n,
            p25_log_n,
            p75_log_n,
            iqr_log_n,
            covering_fraction,
            fc_ci68_lo,
            fc_ci68_hi,
        });
    }

    let (
        overall_median_log_n,
        overall_p25_log_n,
        overall_p75_log_n,
        overall_covering_fraction,
        overall_fc_ci68_lo,
        overall_fc_ci68_hi,
    ) = if total_rays > 0 {
        all_log_n.sort_by(|a, b| a.total_cmp(b));
        let p25 = censored_sorted_quantile(&all_log_n, 0.25);
        let med = censored_sorted_quantile(&all_log_n, 0.50);
        let p75 = censored_sorted_quantile(&all_log_n, 0.75);
        let fc = (total_detected as f64) / (total_rays as f64);
        let (lo, hi) = wilson_ci68(total_detected, total_rays);
        (med, p25, p75, fc, lo, hi)
    } else {
        (None, None, None, 0.0, 0.0, 0.0)
    };

    RadialEnsembleStats {
        halo_name: halo_name.trim().to_string(),
        ion: ion.trim().to_string(),
        log_n_threshold: eff_threshold,
        total_rays,
        total_detected,
        overall_median_log_n,
        overall_p25_log_n,
        overall_p75_log_n,
        overall_covering_fraction,
        overall_fc_ci68_lo,
        overall_fc_ci68_hi,
        bins,
    }
}

use crate::text_util::escape_latex as escape_latex_text;

fn write_bin_edge_kpc(out: &mut String, v: f64) {
    if (v - v.round()).abs() < 1e-6 {
        let _ = write!(out, "{:.0}", v.round());
    } else {
        let _ = write!(out, "{v:.1}");
    }
}

fn write_wilson_latex(out: &mut String, fc: f64, lo: f64, hi: f64) {
    let err_hi = (hi - fc).max(0.0);
    let err_lo = (fc - lo).max(0.0);
    let _ = write!(out, "${fc:.2}^{{+{err_hi:.2}}}_{{-{err_lo:.2}}}$");
}

/// Format [`RadialEnsembleStats`] as a ready-to-paste ApJ AASTeX `deluxetable`
/// summarizing impact-parameter bins (`b [kpc]`, `N_rays`, median `log N`,
/// IQR `[p25, p75]`, and covering fraction `f_c` with 68% Wilson CI).
pub fn format_radial_ensemble_latex(stats: &RadialEnsembleStats) -> String {
    let halo_esc = escape_latex_text(if stats.halo_name.is_empty() {
        "Halo Ensemble"
    } else {
        &stats.halo_name
    });
    let ion_esc = escape_latex_text(if stats.ion.is_empty() {
        "Ion"
    } else {
        &stats.ion
    });
    let ion_slug: String = stats
        .ion
        .chars()
        .filter(|c| c.is_ascii_alphanumeric())
        .map(|c| c.to_ascii_lowercase())
        .collect();
    let label_slug = if ion_slug.is_empty() {
        "ion"
    } else {
        ion_slug.as_str()
    };

    let mut out = String::with_capacity(768 + stats.bins.len() * 96);
    out.push_str("% Generated by HaloSight (ApJ deluxetable radial ensemble summary)\n");
    out.push_str("\\begin{deluxetable}{crccc}\n");
    let _ = writeln!(
        out,
        "\\tablecaption{{Radial {ion_esc} Column Density and Covering Fraction Summary for {halo_esc} \\label{{tab:radial_{label_slug}}}}}"
    );
    out.push_str("\\tablehead{\n");
    let _ = writeln!(
        out,
        "\\colhead{{$b$}} & \\colhead{{$N_{{\\rm rays}}$}} & \\colhead{{Median $\\log N$}} & \\colhead{{IQR $[p_{{25}}, p_{{75}}]$}} & \\colhead{{$f_c$ ($\\log N \\ge {:.2}$)}} \\\\",
        stats.log_n_threshold
    );
    out.push_str("\\colhead{(kpc)} & \\colhead{} & \\colhead{(cm$^{-2}$)} & \\colhead{(cm$^{-2}$)} & \\colhead{(68\\% Wilson CI)}\n");
    out.push_str("}\n");
    out.push_str("\\startdata\n");

    for bin in &stats.bins {
        out.push('$');
        write_bin_edge_kpc(&mut out, bin.b_min_kpc);
        out.push_str("\\text{--}");
        write_bin_edge_kpc(&mut out, bin.b_max_kpc);
        out.push('$');
        if bin.n_rays == 0 {
            out.push_str(" & 0 & \\nodata & \\nodata & \\nodata \\\\\n");
        } else {
            let _ = write!(out, " & {} & ", bin.n_rays);
            match bin.median_log_n {
                Some(m) => {
                    let _ = write!(out, "${m:.2}$");
                }
                None => out.push_str("\\nodata"),
            }
            out.push_str(" & ");
            match (bin.p25_log_n, bin.p75_log_n) {
                (Some(p25), Some(p75)) => {
                    let _ = write!(out, "$[{p25:.2},\\,{p75:.2}]$");
                }
                _ => out.push_str("\\nodata"),
            }
            out.push_str(" & ");
            write_wilson_latex(&mut out, bin.covering_fraction, bin.fc_ci68_lo, bin.fc_ci68_hi);
            out.push_str(" \\\\\n");
        }
    }

    out.push_str("\\hline\n");
    if stats.total_rays == 0 {
        out.push_str("All & 0 & \\nodata & \\nodata & \\nodata \\\\\n");
    } else {
        let _ = write!(out, "All & {} & ", stats.total_rays);
        match stats.overall_median_log_n {
            Some(m) => {
                let _ = write!(out, "${m:.2}$");
            }
            None => out.push_str("\\nodata"),
        }
        out.push_str(" & ");
        match (stats.overall_p25_log_n, stats.overall_p75_log_n) {
            (Some(p25), Some(p75)) => {
                let _ = write!(out, "$[{p25:.2},\\,{p75:.2}]$");
            }
            _ => out.push_str("\\nodata"),
        }
        out.push_str(" & ");
        write_wilson_latex(
            &mut out,
            stats.overall_covering_fraction,
            stats.overall_fc_ci68_lo,
            stats.overall_fc_ci68_hi,
        );
        out.push_str(" \\\\\n");
    }

    out.push_str("\\enddata\n");
    let _ = writeln!(
        out,
        "\\tablecomments{{Radial ensemble statistics for {ion_esc} across {halo_esc}. Covering fraction $f_c$ is evaluated at $\\log_{{10}}(N / \\mathrm{{cm}}^{{-2}}) \\ge {:.2}$ with 68\\% ($1\\sigma$) Wilson score confidence intervals.}}",
        stats.log_n_threshold
    );
    out.push_str("\\end{deluxetable}");
    out
}

fn escape_csv_field(s: &str) -> String {
    if s.contains([',', '"', '\n', '\r']) {
        format!("\"{}\"", s.replace('"', "\"\""))
    } else {
        s.to_string()
    }
}

/// Format [`RadialEnsembleStats`] as an RFC-4180 CSV radial summary table.
pub fn format_radial_ensemble_csv(stats: &RadialEnsembleStats) -> String {
    let halo_csv = escape_csv_field(&stats.halo_name);
    let ion_csv = escape_csv_field(&stats.ion);
    let mut out = String::with_capacity(160 + stats.bins.len() * (halo_csv.len() + ion_csv.len() + 96));
    out.push_str("halo,ion,log_n_threshold,b_min_kpc,b_max_kpc,n_rays,n_detected,median_log_n,p25_log_n,p75_log_n,iqr_log_n,covering_fraction,fc_ci68_lo,fc_ci68_hi\n");

    for bin in &stats.bins {
        let _ = write!(
            out,
            "{},{},{:.4},{:.3},{:.3},{},{},",
            halo_csv,
            ion_csv,
            stats.log_n_threshold,
            bin.b_min_kpc,
            bin.b_max_kpc,
            bin.n_rays,
            bin.n_detected,
        );
        if let Some(x) = bin.median_log_n {
            let _ = write!(out, "{x:.4}");
        }
        out.push(',');
        if let Some(x) = bin.p25_log_n {
            let _ = write!(out, "{x:.4}");
        }
        out.push(',');
        if let Some(x) = bin.p75_log_n {
            let _ = write!(out, "{x:.4}");
        }
        out.push(',');
        if let Some(x) = bin.iqr_log_n {
            let _ = write!(out, "{x:.4}");
        }
        let _ = writeln!(
            out,
            ",{:.4},{:.4},{:.4}",
            bin.covering_fraction,
            bin.fc_ci68_lo,
            bin.fc_ci68_hi,
        );
    }

    out
}

/// Default number of equal-width folded azimuthal bins spanning $[0^\circ, 90^\circ]$ (`15°` each).
pub const DEFAULT_AZIMUTHAL_BINS: usize = 6;

/// Aggregated statistics for a single folded azimuthal angle bin $\Phi \in [\phi_{\mathrm{lo}}, \phi_{\mathrm{hi}}]$.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AzimuthalBin {
    /// Lower folded azimuthal angle edge [deg] (inclusive).
    pub phi_lo: f64,
    /// Upper folded azimuthal angle edge [deg] (exclusive, except final bin inclusive).
    pub phi_hi: f64,
    /// Number of valid sightlines in this azimuthal bin.
    pub n_rays: usize,
    /// Number of sightlines in this bin with $\log_{10} N \ge \mathrm{threshold}$.
    pub n_detected: usize,
    /// Median $\log_{10} N$ in this bin (`None` if `n_rays == 0`).
    pub median_log_n: Option<f64>,
    /// 25th percentile $\log_{10} N$ in this bin (`None` if `n_rays == 0`).
    pub p25_log_n: Option<f64>,
    /// 75th percentile $\log_{10} N$ in this bin (`None` if `n_rays == 0`).
    pub p75_log_n: Option<f64>,
    /// Covering fraction $f_c = N_{\mathrm{det}} / N_{\mathrm{rays}}$ (`0.0` if `n_rays == 0`).
    pub fc: f64,
    /// Lower bound of the 68% ($1\sigma$) Wilson score confidence interval on $f_c$.
    pub fc_lo68: f64,
    /// Upper bound of the 68% ($1\sigma$) Wilson score confidence interval on $f_c$.
    pub fc_hi68: f64,
}

/// Azimuthal CGM bimodality diagnostic comparing Major-Axis disk sightlines ($\Phi \in [0^\circ, 30^\circ]$)
/// against Minor-Axis bipolar outflow sightlines ($\Phi \in [60^\circ, 90^\circ]$).
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct AzimuthalProfileResult {
    /// Column-density detection threshold $\log_{10}(N_{\mathrm{thresh}} / \mathrm{cm}^{-2})$.
    pub threshold: f64,
    /// Total valid sightlines included in the profile.
    pub total_rays: usize,
    /// Per-bin azimuthal statistics spanning $[0^\circ, 90^\circ]$.
    pub bins: Vec<AzimuthalBin>,
    /// Number of sightlines in the major-axis disk zone ($\Phi \in [0^\circ, 30^\circ]$).
    pub major_n_rays: usize,
    /// Number of sightlines in the minor-axis bipolar outflow zone ($\Phi \in [60^\circ, 90^\circ]$).
    pub minor_n_rays: usize,
    /// Median $\log_{10} N$ in the major-axis zone (`None` if empty).
    pub major_median: Option<f64>,
    /// Median $\log_{10} N$ in the minor-axis zone (`None` if empty).
    pub minor_median: Option<f64>,
    /// Minor-minus-major median column density excess (`minor_median - major_median`) [dex].
    pub delta_log_n: Option<f64>,
    /// Covering fraction $f_c$ in the major-axis disk zone (`0°–30°`).
    pub major_fc: f64,
    /// Lower 68% Wilson CI bound on `major_fc`.
    pub major_fc_lo68: f64,
    /// Upper 68% Wilson CI bound on `major_fc`.
    pub major_fc_hi68: f64,
    /// Covering fraction $f_c$ in the minor-axis outflow zone (`60°–90°`).
    pub minor_fc: f64,
    /// Lower 68% Wilson CI bound on `minor_fc`.
    pub minor_fc_lo68: f64,
    /// Upper 68% Wilson CI bound on `minor_fc`.
    pub minor_fc_hi68: f64,
    /// Two-sample Mann-Whitney U statistic for minor-axis vs. major-axis sightlines.
    pub mann_whitney_u: f64,
    /// Signed asymptotic Mann-Whitney U z-score with tie and continuity correction
    /// (positive when minor-axis column densities exceed major-axis column densities).
    pub mann_whitney_z: f64,
    /// Two-sided normal-approximation p-value corresponding to `|mann_whitney_z|`.
    pub p_value: f64,
}

/// Fold any sky-plane azimuthal angle (in degrees, arbitrary sign or wrap) cleanly into
/// $[0^\circ, 90^\circ]$ where `0°` lies along the galaxy major axis / disk plane
/// (`0°`, `180°`) and `90°` lies along the minor axis / bipolar outflow cone (`90°`, `270°`).
#[inline]
pub fn fold_azimuth_deg(az_deg: f64) -> f64 {
    if !az_deg.is_finite() {
        return 0.0;
    }
    let mut folded = az_deg.rem_euclid(180.0);
    if folded > 90.0 {
        folded = 180.0 - folded;
    }
    folded.clamp(0.0, 90.0)
}

/// Complementary error function $\mathrm{erfc}(x)$ for $x \ge 0$ via Abramowitz & Stegun 7.1.26
/// (maximum absolute error $< 1.5 \times 10^{-7}$ across all $x \ge 0$).
#[inline]
fn erfc_nonneg(x: f64) -> f64 {
    if !x.is_finite() || x <= 0.0 {
        return 1.0;
    }
    if x > 27.0 {
        return 0.0;
    }
    let t = 1.0 / (1.0 + 0.327_591_1 * x);
    let poly = t
        * (0.254_829_592
            + t * (-0.284_496_736
                + t * (1.421_413_741 + t * (-1.453_152_027 + t * 1.061_405_429))));
    (poly * (-x * x).exp()).clamp(0.0, 1.0)
}

/// Compute two-sample Mann-Whitney U test comparing `minor` ($n_1$) vs. `major` ($n_2$)
/// with exact midrank tie correction and continuity correction.
///
/// Returns `(u_minor, z_score, two_sided_p_value)` where positive `z_score` indicates
/// `minor` stochastically exceeds `major`.
fn mann_whitney_minor_vs_major(minor: &[f64], major: &[f64]) -> (f64, f64, f64) {
    let n1 = minor.len();
    let n2 = major.len();
    if n1 == 0 || n2 == 0 {
        return (0.0, 0.0, 1.0);
    }

    let n_total = n1 + n2;
    let mut combined: Vec<(f64, bool)> = Vec::with_capacity(n_total);
    for &v in minor {
        combined.push((v, true));
    }
    for &v in major {
        combined.push((v, false));
    }
    combined.sort_by(|a, b| a.0.total_cmp(&b.0));

    // Assign 1-based average midranks across tied runs and accumulate tie correction sum(t^3 - t).
    let mut rank_sum_minor = 0.0_f64;
    let mut tie_term = 0.0_f64;
    let mut i = 0usize;
    while i < n_total {
        let mut j = i + 1;
        while j < n_total
            && (combined[j].0 == combined[i].0 || (combined[j].0 - combined[i].0).abs() <= 1e-12)
        {
            j += 1;
        }
        let avg_rank = 0.5 * (((i + 1) + j) as f64);
        let run_len = j - i;
        if run_len > 1 {
            let t = run_len as f64;
            tie_term += t * t * t - t;
        }
        for item in &combined[i..j] {
            if item.1 {
                rank_sum_minor += avg_rank;
            }
        }
        i = j;
    }

    let n1f = n1 as f64;
    let n2f = n2 as f64;
    let nf = n_total as f64;
    let u1 = (rank_sum_minor - 0.5 * n1f * (n1f + 1.0)).clamp(0.0, n1f * n2f);
    let mu = 0.5 * n1f * n2f;

    if n_total <= 1 {
        return (u1, 0.0, 1.0);
    }
    let var_u = (n1f * n2f / 12.0) * ((nf + 1.0) - tie_term / (nf * (nf - 1.0)));
    if !var_u.is_finite() || var_u <= 1e-15 {
        return (u1, 0.0, 1.0);
    }

    let diff = u1 - mu;
    let z = if diff.abs() <= 0.5 {
        0.0
    } else {
        diff.signum() * ((diff.abs() - 0.5) / var_u.sqrt())
    };
    let p_value = erfc_nonneg(z.abs() / std::f64::consts::SQRT_2).clamp(0.0, 1.0);
    (u1, z, p_value)
}

/// Compute azimuthal CGM bimodality profile across folded $\Phi \in [0^\circ, 90^\circ]$,
/// returning per-bin median, IQR `[p25, p75]`, covering fraction $f_c$ with 68% Wilson CI,
/// and Major-Axis (`0°–30°`) vs. Minor-Axis (`60°–90°`) bimodality significance via exact
/// two-sample Mann-Whitney U test.
pub fn compute_azimuthal_profile(
    az_deg: &[f64],
    log_n: &[f64],
    threshold: f64,
    n_bins: usize,
) -> AzimuthalProfileResult {
    let bins_count = if n_bins == 0 {
        DEFAULT_AZIMUTHAL_BINS
    } else {
        n_bins.min(90)
    };
    let eff_thresh = if threshold.is_finite() { threshold } else { 0.0 };

    let n_pairs = az_deg.len().min(log_n.len());
    let mut folded_samples: Vec<(f64, f64)> = Vec::with_capacity(n_pairs);
    for i in 0..n_pairs {
        let az = az_deg[i];
        let ln = log_n[i];
        // Retain zero-column sightlines encoded as -Infinity as non-detections (matching
        // `compute_radial_ensemble_stats`), dropping only NaN and +Infinity.
        if az.is_finite() && (ln.is_finite() || ln == f64::NEG_INFINITY) {
            folded_samples.push((fold_azimuth_deg(az), ln));
        }
    }

    let step = 90.0 / (bins_count as f64);
    let mut bins = Vec::with_capacity(bins_count);
    for b_idx in 0..bins_count {
        let phi_lo = (b_idx as f64) * step;
        let phi_hi = ((b_idx + 1) as f64) * step;
        let is_last = b_idx + 1 == bins_count;

        let mut vals: Vec<f64> = Vec::new();
        let mut n_det = 0usize;
        for &(phi, ln) in &folded_samples {
            let in_bin = if is_last {
                phi >= phi_lo - 1e-9 && phi <= phi_hi + 1e-9
            } else {
                phi >= phi_lo - 1e-9 && phi < phi_hi - 1e-9
            };
            if !in_bin {
                continue;
            }
            vals.push(ln);
            if ln >= eff_thresh {
                n_det += 1;
            }
        }

        let n_rays = vals.len();
        let (median_log_n, p25_log_n, p75_log_n, fc, fc_lo68, fc_hi68) = if n_rays > 0 {
            vals.sort_by(|a, b| a.total_cmp(b));
            let p25 = censored_sorted_quantile(&vals, 0.25);
            let med = censored_sorted_quantile(&vals, 0.50);
            let p75 = censored_sorted_quantile(&vals, 0.75);
            let fc_val = (n_det as f64) / (n_rays as f64);
            let (lo, hi) = wilson_ci68(n_det, n_rays);
            (med, p25, p75, fc_val, lo, hi)
        } else {
            (None, None, None, 0.0, 0.0, 0.0)
        };

        bins.push(AzimuthalBin {
            phi_lo,
            phi_hi,
            n_rays,
            n_detected: n_det,
            median_log_n,
            p25_log_n,
            p75_log_n,
            fc,
            fc_lo68,
            fc_hi68,
        });
    }

    // Major-Axis Disk (0°–30°) vs. Minor-Axis Bipolar Outflow (60°–90°) bimodality summary
    let mut major_vals: Vec<f64> = Vec::new();
    let mut major_det = 0usize;
    let mut minor_vals: Vec<f64> = Vec::new();
    let mut minor_det = 0usize;

    for &(phi, ln) in &folded_samples {
        if phi <= 30.0 + 1e-9 {
            major_vals.push(ln);
            if ln >= eff_thresh {
                major_det += 1;
            }
        } else if phi >= 60.0 - 1e-9 {
            minor_vals.push(ln);
            if ln >= eff_thresh {
                minor_det += 1;
            }
        }
    }

    let major_n_rays = major_vals.len();
    let minor_n_rays = minor_vals.len();

    let (major_median, major_fc, major_fc_lo68, major_fc_hi68) = if major_n_rays > 0 {
        let mut s = major_vals.clone();
        s.sort_by(|a, b| a.total_cmp(b));
        let med = censored_sorted_quantile(&s, 0.50);
        let fc_val = (major_det as f64) / (major_n_rays as f64);
        let (lo, hi) = wilson_ci68(major_det, major_n_rays);
        (med, fc_val, lo, hi)
    } else {
        (None, 0.0, 0.0, 0.0)
    };

    let (minor_median, minor_fc, minor_fc_lo68, minor_fc_hi68) = if minor_n_rays > 0 {
        let mut s = minor_vals.clone();
        s.sort_by(|a, b| a.total_cmp(b));
        let med = censored_sorted_quantile(&s, 0.50);
        let fc_val = (minor_det as f64) / (minor_n_rays as f64);
        let (lo, hi) = wilson_ci68(minor_det, minor_n_rays);
        (med, fc_val, lo, hi)
    } else {
        (None, 0.0, 0.0, 0.0)
    };

    let delta_log_n = match (minor_median, major_median) {
        (Some(mi), Some(ma)) => Some(mi - ma),
        _ => None,
    };

    let (mann_whitney_u, mann_whitney_z, p_value) =
        mann_whitney_minor_vs_major(&minor_vals, &major_vals);

    AzimuthalProfileResult {
        threshold: eff_thresh,
        total_rays: folded_samples.len(),
        bins,
        major_n_rays,
        minor_n_rays,
        major_median,
        minor_median,
        delta_log_n,
        major_fc,
        major_fc_lo68,
        major_fc_hi68,
        minor_fc,
        minor_fc_lo68,
        minor_fc_hi68,
        mann_whitney_u,
        mann_whitney_z,
        p_value,
    }
}

// ============================================================================
// Multi-Element Thermal vs. Non-Thermal Line-Width Decomposition
// ============================================================================

/// Physical thermal broadening constant $2 k_B / u$ in $\mathrm{km^2\,s^{-2}\,K^{-1}}$
/// (CODATA 2018: $k_B = 1.380649 \times 10^{-16}\,\mathrm{erg\,K^{-1}}$,
/// unified atomic mass unit $u = 1.66053906660 \times 10^{-24}\,\mathrm{g}$, matching `voigt::AMU_G`).
///
/// For an ion of atomic mass $m$ [amu], the pure thermal Doppler parameter is
/// $b_{\mathrm{th}} = \sqrt{(2 k_B / u) \, T / m}$.
pub const TWO_KB_OVER_MP_KMS2_PER_K: f64 = 0.016_628_925;

/// Look up standard atomic mass [amu] for all 16 studio ions (and common UV/EUV/X-ray
/// transitions), accepting canonical names, labels, or IDs (e.g. `"HI"`, `"HI 1216"`,
/// `"CIV_1548"`, `"C IV"`, `"MgII 2796"`, `"FeXVII_15.01"`).
pub fn ion_atomic_mass_amu(ion: &str) -> Option<f64> {
    let trimmed = ion.trim();
    if trimmed.is_empty() {
        return None;
    }
    // Keep only ASCII alphabetic tokens before any wavelength digits (e.g. "C IV 1548" -> "civ",
    // "HI_1216" -> "hi", "OVII_21.6" -> "ovii").
    let mut key = String::with_capacity(trimmed.len());
    for token in trimmed.split(|c: char| c.is_whitespace() || c == '_' || c == '-') {
        if token.is_empty() {
            continue;
        }
        if token.chars().all(|c| c.is_ascii_alphabetic()) {
            for c in token.chars() {
                key.push(c.to_ascii_lowercase());
            }
        } else {
            break;
        }
    }
    match key.as_str() {
        "hi" | "h" | "lya" | "lyalpha" => Some(1.00794),
        "cii" | "ciii" | "civ" => Some(12.011),
        "nv" => Some(14.007),
        "oi" | "ovi" | "ovii" | "oviii" => Some(15.999),
        "neviii" | "neix" => Some(20.180),
        "mgii" | "mgx" => Some(24.305),
        "siii" | "siiii" | "siiv" => Some(28.085),
        "feii" | "fexvii" | "fexxv" => Some(55.845),
        _ => None,
    }
}

/// Physical broadening regime inferred from a velocity-matched light/heavy ion pair.
#[derive(Debug, Clone, Copy, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "snake_case")]
pub enum ThermalRegime {
    /// Thermal broadening accounts for at least 65% of the light-ion variance ($f_{\mathrm{th}} \ge 0.65$).
    ThermallyDominated,
    /// Non-thermal / turbulent broadening dominates ($f_{\mathrm{th}} \le 0.35$, with valid $T > 0$).
    TurbulenceDominated,
    /// Comparable thermal and non-thermal contributions ($0.35 < f_{\mathrm{th}} < 0.65$).
    Mixed,
    /// $b_{\mathrm{nt}}^2 < 0$ ($b_{\mathrm{light}}/b_{\mathrm{heavy}} > \sqrt{m_{\mathrm{heavy}}/m_{\mathrm{light}}}$):
    /// pure thermal upper limit $T_{\max} = m_{\mathrm{light}} b_{\mathrm{light}}^2 / (2 k_B / m_p)$ with $b_{\mathrm{nt}} = 0$.
    UpperLimitThermal,
    /// Heavy ion is at least as broad as the light ion ($b_{\mathrm{heavy}} \ge b_{\mathrm{light}}$),
    /// signaling distinct multiphase gas or unresolved kinematic blends (or degenerate masses).
    MultiphaseUnresolved,
}

/// Exact thermal vs. non-thermal line-width decomposition for a velocity-matched ion pair.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct ThermalDecompResult {
    /// Derived gas kinetic temperature $T$ [K] (or upper limit $T_{\max}$ when `is_upper_limit_t` is true).
    pub temperature_k: Option<f64>,
    /// $\log_{10}(T / \mathrm{K})$ (or $\log_{10}(T_{\max} / \mathrm{K})$ when `is_upper_limit_t` is true).
    pub log_t_k: Option<f64>,
    /// Propagated $1\sigma$ Gaussian uncertainty on $\log_{10}(T / \mathrm{K})$ [dex].
    pub err_log_t: Option<f64>,
    /// Thermal Doppler parameter of the light ion $b_{\mathrm{th,light}}$ [km/s].
    pub b_th_light_kms: f64,
    /// Thermal Doppler parameter of the heavy ion $b_{\mathrm{th,heavy}}$ [km/s].
    pub b_th_heavy_kms: f64,
    /// Derived non-thermal (turbulent) Doppler parameter $b_{\mathrm{nt}}$ [km/s].
    pub b_nt_kms: Option<f64>,
    /// Propagated $1\sigma$ Gaussian uncertainty on $b_{\mathrm{nt}}$ [km/s].
    pub err_b_nt_kms: Option<f64>,
    /// Thermal variance fraction of the light ion $f_{\mathrm{th}} = b_{\mathrm{th,light}}^2 / b_{\mathrm{light}}^2 \in [0, 1]$.
    pub f_thermal: f64,
    /// Physical broadening regime classification.
    pub regime: ThermalRegime,
    /// `true` when $b_{\mathrm{nt}}^2 < 0$ and `temperature_k` / `log_t_k` represent a pure thermal upper limit.
    pub is_upper_limit_t: bool,
    /// Atomic mass [amu] of the lighter species used in the decomposition.
    pub mass_light_amu: f64,
    /// Atomic mass [amu] of the heavier species used in the decomposition.
    pub mass_heavy_amu: f64,
}

/// Decompose the Doppler parameters of a velocity-matched light/heavy ion pair into
/// gas kinetic temperature $T$ [K] and non-thermal (turbulent) broadening $b_{\mathrm{nt}}$ [km/s]
/// by solving:
///
/// $$b_1^2 = \frac{c_T T}{m_1} + b_{\mathrm{nt}}^2, \qquad b_2^2 = \frac{c_T T}{m_2} + b_{\mathrm{nt}}^2$$
///
/// with $c_T = 2 k_B / u = 0.016628925\,\mathrm{km^2\,s^{-2}\,K^{-1}}$.
///
/// If `mass_light_amu > mass_heavy_amu`, the two species are automatically ordered so that
/// $m_1 < m_2$. Degenerate masses, non-positive inputs, or $b_{\mathrm{heavy}} \ge b_{\mathrm{light}}$
/// return [`ThermalRegime::MultiphaseUnresolved`].
pub fn decompose_thermal_turbulent(
    b_light_kms: f64,
    err_b_light: f64,
    mass_light_amu: f64,
    b_heavy_kms: f64,
    err_b_heavy: f64,
    mass_heavy_amu: f64,
) -> ThermalDecompResult {
    let invalid = !b_light_kms.is_finite()
        || !b_heavy_kms.is_finite()
        || !mass_light_amu.is_finite()
        || !mass_heavy_amu.is_finite()
        || b_light_kms <= 0.0
        || b_heavy_kms <= 0.0
        || mass_light_amu <= 0.0
        || mass_heavy_amu <= 0.0
        || (mass_light_amu - mass_heavy_amu).abs() <= 1e-9;

    if invalid {
        return ThermalDecompResult {
            temperature_k: None,
            log_t_k: None,
            err_log_t: None,
            b_th_light_kms: 0.0,
            b_th_heavy_kms: 0.0,
            b_nt_kms: None,
            err_b_nt_kms: None,
            f_thermal: 0.0,
            regime: ThermalRegime::MultiphaseUnresolved,
            is_upper_limit_t: false,
            mass_light_amu: if mass_light_amu.is_finite() {
                mass_light_amu
            } else {
                0.0
            },
            mass_heavy_amu: if mass_heavy_amu.is_finite() {
                mass_heavy_amu
            } else {
                0.0
            },
        };
    }

    let e_light_raw = if err_b_light.is_finite() && err_b_light >= 0.0 {
        err_b_light
    } else {
        0.0
    };
    let e_heavy_raw = if err_b_heavy.is_finite() && err_b_heavy >= 0.0 {
        err_b_heavy
    } else {
        0.0
    };

    // Enforce m1 < m2 ordering
    let (b1, e1, m1, b2, e2, m2) = if mass_light_amu < mass_heavy_amu {
        (
            b_light_kms,
            e_light_raw,
            mass_light_amu,
            b_heavy_kms,
            e_heavy_raw,
            mass_heavy_amu,
        )
    } else {
        (
            b_heavy_kms,
            e_heavy_raw,
            mass_heavy_amu,
            b_light_kms,
            e_light_raw,
            mass_light_amu,
        )
    };

    // Guard: heavy ion at least as broad as light ion -> distinct multiphase gas or unresolved blend
    if b2 >= b1 {
        return ThermalDecompResult {
            temperature_k: None,
            log_t_k: None,
            err_log_t: None,
            b_th_light_kms: 0.0,
            b_th_heavy_kms: 0.0,
            b_nt_kms: None,
            err_b_nt_kms: None,
            f_thermal: 0.0,
            regime: ThermalRegime::MultiphaseUnresolved,
            is_upper_limit_t: false,
            mass_light_amu: m1,
            mass_heavy_amu: m2,
        };
    }

    let b1_sq = b1 * b1;
    let b2_sq = b2 * b2;
    let ln10 = std::f64::consts::LN_10;
    let b_nt_sq_raw = (m2 * b2_sq - m1 * b1_sq) / (m2 - m1);
    let fp_eps = 1e-12 * b1_sq;

    // Guard: b_nt^2 < 0 (b_light / b_heavy > sqrt(m_heavy / m_light)) -> pure thermal upper limit
    if b_nt_sq_raw < -fp_eps {
        let t_max = m1 * b1_sq / TWO_KB_OVER_MP_KMS2_PER_K;
        let log_t_max = t_max.log10();
        let err_log_t = (2.0 / ln10) * (e1 / b1);
        let b_th_heavy = (TWO_KB_OVER_MP_KMS2_PER_K * t_max / m2).sqrt();
        return ThermalDecompResult {
            temperature_k: Some(t_max),
            log_t_k: Some(log_t_max),
            err_log_t: Some(err_log_t),
            b_th_light_kms: b1,
            b_th_heavy_kms: b_th_heavy,
            b_nt_kms: Some(0.0),
            err_b_nt_kms: Some(0.0),
            f_thermal: 1.0,
            regime: ThermalRegime::UpperLimitThermal,
            is_upper_limit_t: true,
            mass_light_amu: m1,
            mass_heavy_amu: m2,
        };
    }

    let inv_m_diff = (1.0 / m1) - (1.0 / m2);
    let temp_k = (b1_sq - b2_sq) / (TWO_KB_OVER_MP_KMS2_PER_K * inv_m_diff);
    let log_t_k = temp_k.log10();

    let b_nt_sq = if b_nt_sq_raw <= fp_eps { 0.0 } else { b_nt_sq_raw };
    let b_nt = b_nt_sq.sqrt();

    let b_th_light_sq = (TWO_KB_OVER_MP_KMS2_PER_K * temp_k / m1).max(0.0);
    let b_th_heavy_sq = (TWO_KB_OVER_MP_KMS2_PER_K * temp_k / m2).max(0.0);
    let b_th_light = b_th_light_sq.sqrt();
    let b_th_heavy = b_th_heavy_sq.sqrt();
    let f_thermal = (b_th_light_sq / b1_sq).clamp(0.0, 1.0);

    // Analytic Gaussian error propagation:
    //   T = (b1^2 - b2^2) / (c_T * (1/m1 - 1/m2))
    //   sigma(log10 T) = (2 / ((b1^2 - b2^2) * ln 10)) * sqrt((b1 * sigma_b1)^2 + (b2 * sigma_b2)^2)
    let err_b_diff_sq = (2.0 * b1 * e1).hypot(2.0 * b2 * e2);
    let err_log_t = err_b_diff_sq / ((b1_sq - b2_sq) * ln10);

    //   b_nt^2 = (m2 * b2^2 - m1 * b1^2) / (m2 - m1)
    //   sigma(b_nt^2) = (2 / (m2 - m1)) * sqrt((m2 * b2 * sigma_b2)^2 + (m1 * b1 * sigma_b1)^2)
    //   sigma(b_nt) = sigma(b_nt^2) / (2 * b_nt)  (falling back to sqrt(sigma(b_nt^2)) at b_nt == 0)
    let err_b_nt_sq = (2.0 / (m2 - m1)) * (m2 * b2 * e2).hypot(m1 * b1 * e1);
    let err_b_nt = if err_b_nt_sq == 0.0 {
        0.0
    } else if b_nt > 1e-6 {
        err_b_nt_sq / (2.0 * b_nt)
    } else {
        err_b_nt_sq.sqrt()
    };

    let regime = if f_thermal >= 0.65 {
        ThermalRegime::ThermallyDominated
    } else if f_thermal <= 0.35 {
        ThermalRegime::TurbulenceDominated
    } else {
        ThermalRegime::Mixed
    };

    ThermalDecompResult {
        temperature_k: Some(temp_k),
        log_t_k: Some(log_t_k),
        err_log_t: Some(err_log_t),
        b_th_light_kms: b_th_light,
        b_th_heavy_kms: b_th_heavy,
        b_nt_kms: Some(b_nt),
        err_b_nt_kms: Some(err_b_nt),
        f_thermal,
        regime,
        is_upper_limit_t: false,
        mass_light_amu: m1,
        mass_heavy_amu: m2,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::ionization::ALL_IONS;
    use std::f64::consts::SQRT_2;

    fn uniform_grid(v_min: f64, v_max: f64, step: f64) -> Vec<f64> {
        let n = (((v_max - v_min) / step).round() as usize) + 1;
        (0..n).map(|i| v_min + (i as f64) * step).collect()
    }

    #[test]
    fn test_flat_continuum() {
        let v = uniform_grid(-500.0, 500.0, 1.0);
        let flux = vec![1.0_f64; v.len()];
        let kin = compute_kinematics(&v, &flux, 1031.9261, 0.1325, 30.0);

        assert_eq!(kin.ew_ma, 0.0);
        assert_eq!(kin.dv90_kms, 0.0);
        assert_eq!(kin.v05_kms, 0.0);
        assert_eq!(kin.v95_kms, 0.0);
        assert_eq!(kin.v_centroid_kms, 0.0);
        assert_eq!(kin.log_n_aod, 0.0);
        assert!(!kin.saturated);
        assert!(kin.ew_err_ma > 0.0 && kin.ew_err_ma.is_finite());
    }

    #[test]
    fn test_optically_thin_gaussian_absorber() {
        // O VI 1031.9261 A, f_osc = 0.1325
        let lambda0_a = 1031.9261;
        let f_osc = 0.1325;
        let tau0 = 0.05;
        let b_kms = 20.0;
        let v0_kms = 35.0;

        let v = uniform_grid(-300.0, 350.0, 0.5);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let u = (vi - v0_kms) / b_kms;
                let tau = tau0 * (-u * u).exp();
                (-tau).exp()
            })
            .collect();

        let kin = compute_kinematics(&v, &flux, lambda0_a, f_osc, 30.0);

        // Exact analytical column density N = tau0 * sqrt(pi) * b * AOD_CONST / (f_osc * lambda0_a)
        let n_exact = tau0 * PI.sqrt() * b_kms * AOD_CONST / (f_osc * lambda0_a);
        let log_n_exact = n_exact.log10();
        let log_n_diff = (kin.log_n_aod - log_n_exact).abs();
        assert!(
            log_n_diff < 0.005,
            "log_n_aod mismatch: got {:.6}, expected {:.6} (diff={:.6} dex)",
            kin.log_n_aod,
            log_n_exact,
            log_n_diff
        );

        // Exact linear curve-of-growth W_r [mA] = 8.8528e-21 * N * f_osc * lambda0_a^2 * 1e3
        let ew_exact_ma = 8.8528e-21 * n_exact * f_osc * lambda0_a * lambda0_a * 1e3;
        let ew_rel_err = ((kin.ew_ma - ew_exact_ma) / ew_exact_ma).abs();
        assert!(
            ew_rel_err < 0.02,
            "ew_ma mismatch: got {:.4} mA, expected {:.4} mA (rel_err={:.4}%)",
            kin.ew_ma,
            ew_exact_ma,
            ew_rel_err * 100.0
        );

        // Velocity centroid matches v0 = +35.0 km/s within < 0.2 km/s
        let v_cen_err = (kin.v_centroid_kms - v0_kms).abs();
        assert!(
            v_cen_err < 0.2,
            "v_centroid_kms mismatch: got {:.4}, expected {:.4} (err={:.4} km/s)",
            kin.v_centroid_kms,
            v0_kms,
            v_cen_err
        );

        // Analytical Gaussian 5%-95% width: 2 * 1.6448536 * (b / sqrt(2)) = 2.3261743 * b
        let dv90_exact = 2.0 * 1.644_853_6 * (b_kms / SQRT_2);
        let dv90_err = (kin.dv90_kms - dv90_exact).abs();
        assert!(
            dv90_err < 1.0,
            "dv90_kms mismatch: got {:.4}, expected {:.4} (err={:.4} km/s)",
            kin.dv90_kms,
            dv90_exact,
            dv90_err
        );

        // Symmetry of v05 and v95 around v0 = +35.0 km/s
        let mid = 0.5 * (kin.v05_kms + kin.v95_kms);
        assert!(
            (mid - v0_kms).abs() < 0.2,
            "v05/v95 midpoint {:.4} not centered on {:.4}",
            mid,
            v0_kms
        );
        assert!(!kin.saturated);
    }

    #[test]
    fn test_saturated_line_flag() {
        let v = uniform_grid(-200.0, 200.0, 1.0);
        // Deep line: min flux = exp(-4.0) ~ 0.0183 < 0.05 -> saturated
        let flux_sat: Vec<f64> = v
            .iter()
            .map(|&vi| (-4.0 * (-(vi / 25.0).powi(2)).exp()).exp())
            .collect();
        let kin_sat = compute_kinematics(&v, &flux_sat, 1215.6701, 0.4164, 25.0);
        assert!(kin_sat.saturated, "Deep line with min flux < 0.05 must be flagged saturated");

        // Borderline unsaturated line: min flux = exp(-2.5) ~ 0.0821 >= 0.05 -> not saturated
        let flux_unsat: Vec<f64> = v
            .iter()
            .map(|&vi| (-2.5 * (-(vi / 25.0).powi(2)).exp()).exp())
            .collect();
        let kin_unsat = compute_kinematics(&v, &flux_unsat, 1215.6701, 0.4164, 25.0);
        assert!(
            !kin_unsat.saturated,
            "Line with min flux >= 0.05 must not be flagged saturated"
        );
    }

    #[test]
    fn test_ew_error_doubles_and_halves_with_snr() {
        let v = uniform_grid(-400.0, 400.0, 1.0);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| (-0.2 * (-((vi - 10.0) / 18.0).powi(2)).exp()).exp())
            .collect();

        let kin_15 = compute_kinematics(&v, &flux, 1548.204, 0.1899, 15.0);
        let kin_30 = compute_kinematics(&v, &flux, 1548.204, 0.1899, 30.0);
        let kin_60 = compute_kinematics(&v, &flux, 1548.204, 0.1899, 60.0);

        assert!(kin_15.ew_err_ma > 0.0);
        let ratio_15_30 = kin_15.ew_err_ma / kin_30.ew_err_ma;
        let ratio_30_60 = kin_30.ew_err_ma / kin_60.ew_err_ma;
        assert!(
            (ratio_15_30 - 2.0).abs() < 1e-12,
            "Doubling S/N 15->30 should halve ew_err_ma, got ratio {ratio_15_30}"
        );
        assert!(
            (ratio_30_60 - 2.0).abs() < 1e-12,
            "Doubling S/N 30->60 should halve ew_err_ma, got ratio {ratio_30_60}"
        );

        // Kinematics observables themselves are invariant to S/N
        assert_eq!(kin_15.ew_ma, kin_30.ew_ma);
        assert_eq!(kin_15.dv90_kms, kin_60.dv90_kms);
        assert_eq!(kin_15.log_n_aod, kin_60.log_n_aod);
    }

    #[test]
    fn test_two_component_asymmetric_kinematics() {
        let lambda0_a = 2796.3543; // Mg II
        let f_osc = 0.6155;
        let tau0 = 0.08;
        let b_kms = 15.0;
        let v1 = -60.0;
        let v2 = 100.0;

        let v = uniform_grid(-300.0, 300.0, 0.5);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let t1 = tau0 * (-((vi - v1) / b_kms).powi(2)).exp();
                let t2 = tau0 * (-((vi - v2) / b_kms).powi(2)).exp();
                (-(t1 + t2)).exp()
            })
            .collect();

        let kin = compute_kinematics(&v, &flux, lambda0_a, f_osc, 40.0);

        // Equal optical-depth components at -60 and +100 -> centroid at +20 km/s
        assert!(
            (kin.v_centroid_kms - 20.0).abs() < 0.2,
            "Two-component centroid got {:.4}, expected 20.0",
            kin.v_centroid_kms
        );
        // Total column density = 2 * single component
        let n_exact = 2.0 * tau0 * PI.sqrt() * b_kms * AOD_CONST / (f_osc * lambda0_a);
        assert!(
            (kin.log_n_aod - n_exact.log10()).abs() < 0.005,
            "Two-component log_n_aod got {:.6}, expected {:.6}",
            kin.log_n_aod,
            n_exact.log10()
        );
        // Velocity span must comfortably exceed the 160 km/s component separation
        assert!(
            kin.dv90_kms > 160.0 && kin.dv90_kms < 220.0,
            "Unexpected two-component dv90_kms: {:.2}",
            kin.dv90_kms
        );
    }

    #[test]
    fn test_velocity_shift_invariance() {
        let shift = -125.0;
        let v_base = uniform_grid(-400.0, 400.0, 1.0);
        let v_shifted: Vec<f64> = v_base.iter().map(|&vi| vi + shift).collect();
        let flux: Vec<f64> = v_base
            .iter()
            .map(|&vi| (-0.35 * (-((vi - 22.0) / 24.0).powi(2)).exp()).exp())
            .collect();

        let k1 = compute_kinematics(&v_base, &flux, 1215.6701, 0.4164, 30.0);
        let k2 = compute_kinematics(&v_shifted, &flux, 1215.6701, 0.4164, 30.0);

        assert!((k1.ew_ma - k2.ew_ma).abs() < 1e-10);
        assert!((k1.ew_err_ma - k2.ew_err_ma).abs() < 1e-10);
        assert!((k1.dv90_kms - k2.dv90_kms).abs() < 1e-10);
        assert!((k1.log_n_aod - k2.log_n_aod).abs() < 1e-10);
        assert!((k2.v_centroid_kms - (k1.v_centroid_kms + shift)).abs() < 1e-10);
        assert!((k2.v05_kms - (k1.v05_kms + shift)).abs() < 1e-10);
        assert!((k2.v95_kms - (k1.v95_kms + shift)).abs() < 1e-10);
    }

    #[test]
    fn test_wavelength_and_oscillator_scaling() {
        let v = uniform_grid(-250.0, 250.0, 1.0);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| (-0.12 * (-(vi / 18.0).powi(2)).exp()).exp())
            .collect();

        let k_ref = compute_kinematics(&v, &flux, 1000.0, 0.2, 30.0);
        let k_2lam = compute_kinematics(&v, &flux, 2000.0, 0.2, 30.0);
        let k_2f = compute_kinematics(&v, &flux, 1000.0, 0.4, 30.0);

        // Doubling lambda0 doubles EW and halves N_AOD
        assert!((k_2lam.ew_ma / k_ref.ew_ma - 2.0).abs() < 1e-12);
        assert!(((k_ref.log_n_aod - k_2lam.log_n_aod) - 2.0_f64.log10()).abs() < 1e-12);

        // Doubling f_osc leaves EW unchanged and halves N_AOD
        assert!((k_2f.ew_ma - k_ref.ew_ma).abs() < 1e-12);
        assert!(((k_ref.log_n_aod - k_2f.log_n_aod) - 2.0_f64.log10()).abs() < 1e-12);
    }

    #[test]
    fn test_degenerate_and_noisy_continuum_inputs() {
        let empty = compute_kinematics(&[], &[], 1215.67, 0.4164, 30.0);
        assert_eq!(empty, SpectrumKinematics::default());

        let single = compute_kinematics(&[0.0], &[0.5], 1215.67, 0.4164, 30.0);
        assert_eq!(single, SpectrumKinematics::default());

        // Continuum overshoot (flux > 1.0) and zero SNR should produce clean finite values
        let v = uniform_grid(-100.0, 100.0, 2.0);
        let flux = vec![1.03_f64; v.len()];
        let kin = compute_kinematics(&v, &flux, 1031.9261, 0.1325, 0.0);
        assert_eq!(kin.ew_ma, 0.0);
        assert_eq!(kin.ew_err_ma, 0.0);
        assert_eq!(kin.dv90_kms, 0.0);
        assert_eq!(kin.log_n_aod, 0.0);
        assert!(!kin.saturated);
    }

    #[test]
    fn test_cog_linear_optically_thin_limit() {
        // HI Ly-alpha at log N = 12.0 (b = 25, 50 km/s) and log N = 11.0 (all b) is optically thin:
        // W_r [mA] = 8.8528e-21 * N * f * lambda0^2 * 1e3 within < 1.5%.
        let spec = IonId::HI.spec();
        let log_n = 12.0;
        let n_col = 10.0_f64.powf(log_n);
        let ew_analytic_ma = 8.8528e-21 * n_col * spec.f_osc * spec.lambda_a * spec.lambda_a * 1e3;

        for b_kms in [25.0, 50.0] {
            let ew_num =
                curve_of_growth_ew_ma(log_n, b_kms, spec.lambda_a, spec.f_osc, spec.gamma_s);
            let rel_err = ((ew_num - ew_analytic_ma) / ew_analytic_ma).abs();
            assert!(
                rel_err < 0.015,
                "HI Lya linear CoG mismatch at logN=12.0, b={b_kms}: got {ew_num:.6} mA, expected {ew_analytic_ma:.6} mA (rel_err={:.4}%)",
                rel_err * 100.0
            );
        }

        // At log N = 11.0 even narrow b = 10 km/s has tau_0 = 0.0076 and matches linear limit within < 0.5%
        let n_thin = 10.0_f64.powf(11.0);
        let ew_thin_analytic =
            8.8528e-21 * n_thin * spec.f_osc * spec.lambda_a * spec.lambda_a * 1e3;
        let ew_thin_b10 =
            curve_of_growth_ew_ma(11.0, 10.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let thin_rel_err = ((ew_thin_b10 - ew_thin_analytic) / ew_thin_analytic).abs();
        assert!(
            thin_rel_err < 0.005,
            "HI Lya optically thin limit at logN=11.0, b=10 mismatch: got {ew_thin_b10:.6} mA, expected {ew_thin_analytic:.6} mA (rel_err={:.4}%)",
            thin_rel_err * 100.0
        );

        // Also check an X-ray transition with large damping parameter (Fe XVII 15.01 A)
        let fe = IonId::FeXVII.spec();
        let ew_fe_analytic = 8.8528e-21 * n_col * fe.f_osc * fe.lambda_a * fe.lambda_a * 1e3;
        let ew_fe_num = curve_of_growth_ew_ma(log_n, 25.0, fe.lambda_a, fe.f_osc, fe.gamma_s);
        let fe_rel_err = ((ew_fe_num - ew_fe_analytic) / ew_fe_analytic).abs();
        assert!(
            fe_rel_err < 0.015,
            "FeXVII linear CoG mismatch: got {ew_fe_num:.6} mA, expected {ew_fe_analytic:.6} mA (rel_err={:.4}%)",
            fe_rel_err * 100.0
        );
    }

    #[test]
    fn test_cog_flat_saturated_limit_b_scaling() {
        // On the flat saturated portion (log N = 15.5 for HI Lya), W_r scales ~ linearly with b:
        // W_r(b=50) / W_r(b=10) must exceed 3x, and b=25 must lie strictly between them.
        let spec = IonId::HI.spec();
        let log_n = 15.5;
        let ew_b10 = curve_of_growth_ew_ma(log_n, 10.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let ew_b25 = curve_of_growth_ew_ma(log_n, 25.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let ew_b50 = curve_of_growth_ew_ma(log_n, 50.0, spec.lambda_a, spec.f_osc, spec.gamma_s);

        let ratio_50_10 = ew_b50 / ew_b10;
        assert!(
            ratio_50_10 > 3.0 && ratio_50_10 < 5.5,
            "Flat saturated CoG W_r(b=50)/W_r(b=10) = {ratio_50_10:.3} (ew10={ew_b10:.2}, ew50={ew_b50:.2}), expected > 3.0"
        );
        assert!(
            ew_b10 < ew_b25 && ew_b25 < ew_b50,
            "Expected ew(b=10) < ew(b=25) < ew(b=50), got {ew_b10:.2}, {ew_b25:.2}, {ew_b50:.2}"
        );
    }

    #[test]
    fn test_cog_damping_wing_sqrt_limit() {
        // DLA HI Ly-alpha damping wing regime: W_r proportional to sqrt(N) and independent of b.
        // Between log N = 20.5 and 21.5 (10x column), W_r(21.5)/W_r(20.5) must match sqrt(10) = 3.1623 within < 3%.
        let spec = IonId::HI.spec();
        let sqrt_10 = 10.0_f64.sqrt();

        let ew_205_b25 =
            curve_of_growth_ew_ma(20.5, 25.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let ew_215_b25 =
            curve_of_growth_ew_ma(21.5, 25.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let ratio = ew_215_b25 / ew_205_b25;
        let rel_err = ((ratio - sqrt_10) / sqrt_10).abs();
        assert!(
            rel_err < 0.03,
            "Damping wing ratio W_r(21.5)/W_r(20.5) = {ratio:.4}, expected sqrt(10) = {sqrt_10:.4} (rel_err={:.3}%)",
            rel_err * 100.0
        );

        // Also check analytic damping-wing formula: W_r = (lambda0^2 / c) * sqrt(e^2/(m_e c^2) * N * f * Gamma) * ...
        // Equivalently, in the damping regime W_r becomes independent of Doppler parameter b (< 1% diff b=10 vs b=50)
        let ew_215_b10 =
            curve_of_growth_ew_ma(21.5, 10.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let ew_215_b50 =
            curve_of_growth_ew_ma(21.5, 50.0, spec.lambda_a, spec.f_osc, spec.gamma_s);
        let b_rel_diff = ((ew_215_b50 - ew_215_b10) / ew_215_b25).abs();
        assert!(
            b_rel_diff < 0.01,
            "Damping wing should be nearly b-independent at log N=21.5: b10={ew_215_b10:.2}, b50={ew_215_b50:.2} (diff={:.3}%)",
            b_rel_diff * 100.0
        );
    }

    #[test]
    fn test_cog_strict_monotonicity_in_log_n_and_b() {
        let resp = compute_cog_curves("OVI", &[8.0, 15.0, 25.0, 45.0, 80.0])
            .expect("OVI CoG curves");
        assert_eq!(resp.log_n_grid.len(), COG_GRID_POINTS);
        assert_eq!(resp.curves.len(), 5);

        // Strict monotonicity in log_n for every b curve
        for curve in &resp.curves {
            assert_eq!(curve.ew_ma.len(), resp.log_n_grid.len());
            assert_eq!(curve.log_ew_ma.len(), resp.log_n_grid.len());
            for i in 1..curve.ew_ma.len() {
                assert!(
                    curve.ew_ma[i] > curve.ew_ma[i - 1],
                    "Non-monotonic EW in log_n for b={} at idx {}: {} <= {}",
                    curve.b_kms,
                    i,
                    curve.ew_ma[i],
                    curve.ew_ma[i - 1]
                );
                assert!(
                    curve.log_ew_ma[i] > curve.log_ew_ma[i - 1],
                    "Non-monotonic log_ew_ma for b={} at idx {}",
                    curve.b_kms,
                    i
                );
            }
        }

        // Strict monotonicity in b_kms at every fixed log_n where saturation is active (log N in [13.5, 19.5])
        // and non-decreasing everywhere across the entire [11.5, 21.5] range
        for (i, &log_n) in resp.log_n_grid.iter().enumerate() {
            for k in 1..resp.curves.len() {
                let prev = resp.curves[k - 1].ew_ma[i];
                let curr = resp.curves[k].ew_ma[i];
                if (13.5..=19.5).contains(&log_n) {
                    assert!(
                        curr > prev,
                        "Expected strict monotonicity in b at log_n={log_n}: b={} ({curr}) <= b={} ({prev})",
                        resp.curves[k].b_kms,
                        resp.curves[k - 1].b_kms
                    );
                } else {
                    assert!(
                        curr >= prev * (1.0 - 1e-10),
                        "Expected non-decreasing EW in b at log_n={log_n}: b={} ({curr}) < b={} ({prev})",
                        resp.curves[k].b_kms,
                        resp.curves[k - 1].b_kms
                    );
                }
            }
        }
    }

    #[test]
    fn test_compute_cog_curves_all_16_ions_and_normalization() {
        // Every one of the 16 canonical ions must produce valid, finite 61-point CoG curves
        for ion in ALL_IONS {
            let spec = ion.spec();
            let resp = compute_cog_curves(spec.label, &[10.0, 25.0, 50.0])
                .unwrap_or_else(|| panic!("expected valid CoG curves for {}", spec.label));
            assert_eq!(resp.ion, spec.name);
            assert_eq!(resp.lambda0_a, spec.lambda_a);
            assert_eq!(resp.f_osc, spec.f_osc);
            assert_eq!(resp.gamma_s, spec.gamma_s);
            assert_eq!(resp.log_n_grid.len(), COG_GRID_POINTS);
            assert!((resp.log_n_grid[0] - COG_LOG_N_MIN).abs() < 1e-9);
            assert!((*resp.log_n_grid.last().unwrap() - COG_LOG_N_MAX).abs() < 1e-9);
            assert_eq!(resp.curves.len(), 3);
            for curve in &resp.curves {
                assert!(curve.ew_ma.iter().all(|v| v.is_finite() && *v > 0.0));
                assert!(curve.log_ew_ma.iter().all(|v| v.is_finite()));
            }
        }

        // Alias normalization checks + empty b fallback + unknown ion returns None
        let hi_alias = compute_cog_curves("HI 1216", &[]).expect("HI 1216");
        assert_eq!(hi_alias.ion, "HI");
        assert_eq!(hi_alias.curves.len(), 3);
        assert_eq!(hi_alias.curves[0].b_kms, 10.0);
        assert_eq!(hi_alias.curves[1].b_kms, 25.0);
        assert_eq!(hi_alias.curves[2].b_kms, 50.0);

        let mg_alias = compute_cog_curves("MgII 2796", &[15.0]).expect("MgII 2796");
        assert_eq!(mg_alias.ion, "MgII");
        assert_eq!(mg_alias.curves.len(), 1);

        assert!(compute_cog_curves("UnknownIon999", &[25.0]).is_none());
        assert!(compute_cog_curves("", &[25.0]).is_none());
    }

    #[test]
    fn test_cog_degenerate_inputs_and_pure_gaussian_limit() {
        // Invalid inputs return 0.0 safely without NaN/Inf
        assert_eq!(curve_of_growth_ew_ma(14.0, 0.0, 1215.67, 0.4164, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(14.0, -10.0, 1215.67, 0.4164, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(14.0, 20.0, 0.0, 0.4164, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(14.0, 20.0, 1215.67, 0.0, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(f64::NAN, 20.0, 1215.67, 0.4164, 6.265e8), 0.0);

        // Pure Gaussian limit (gamma_s = 0) at optically thin log N = 11.0 matches linear formula
        let ew_gauss = curve_of_growth_ew_ma(11.0, 20.0, 1215.6701, 0.4164, 0.0);
        let ew_analytic = 8.8528e-21 * 1e11 * 0.4164 * 1215.6701_f64.powi(2) * 1e3;
        assert!(((ew_gauss - ew_analytic) / ew_analytic).abs() < 0.005);
    }

    #[test]
    fn test_windowed_kinematics_isolates_two_component_absorber() {
        // Two-component O VI 1031.9261 absorber:
        //   Component 1: v1 = -120 km/s, optically thin (tau0 = 0.02, b = 20 km/s)
        //   Component 2: v2 = +180 km/s, strong & deeply saturated (tau0 = 4.5, b = 22 km/s)
        let lambda0_a = 1031.9261;
        let f_osc = 0.1325;
        let tau1 = 0.02;
        let b1 = 20.0;
        let v1 = -120.0;
        let tau2 = 4.5;
        let b2 = 22.0;
        let v2 = 180.0;

        let v = uniform_grid(-350.0, 350.0, 0.5);
        let flux_both: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let t1 = tau1 * (-((vi - v1) / b1).powi(2)).exp();
                let t2 = tau2 * (-((vi - v2) / b2).powi(2)).exp();
                (-(t1 + t2)).exp()
            })
            .collect();
        let flux_comp1_only: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let t1 = tau1 * (-((vi - v1) / b1).powi(2)).exp();
                (-t1).exp()
            })
            .collect();

        // Full spectrum is contaminated and saturated by component 2
        let kin_full = compute_kinematics(&v, &flux_both, lambda0_a, f_osc, 30.0);
        assert!(kin_full.saturated);
        assert!(kin_full.v_centroid_kms > 100.0);

        // Window [-220, -20] km/s must cleanly isolate component 1 with zero contamination from component 2
        let kin_w1 =
            compute_windowed_kinematics(&v, &flux_both, -220.0, -20.0, lambda0_a, f_osc, 30.0, None);
        let kin_comp1_ref = compute_windowed_kinematics(
            &v,
            &flux_comp1_only,
            -220.0,
            -20.0,
            lambda0_a,
            f_osc,
            30.0,
            None,
        );

        // Exact zero contamination relative to the single-component spectrum
        assert!(
            (kin_w1.ew_ma - kin_comp1_ref.ew_ma).abs() < 1e-9,
            "Component 2 contaminated windowed ew_ma: got {}, ref {}",
            kin_w1.ew_ma,
            kin_comp1_ref.ew_ma
        );
        assert!(
            (kin_w1.log_n_aod - kin_comp1_ref.log_n_aod).abs() < 1e-9,
            "Component 2 contaminated windowed log_n_aod: got {}, ref {}",
            kin_w1.log_n_aod,
            kin_comp1_ref.log_n_aod
        );
        assert!(
            (kin_w1.v_centroid_kms - kin_comp1_ref.v_centroid_kms).abs() < 1e-9,
            "Component 2 contaminated windowed v_centroid_kms: got {}, ref {}",
            kin_w1.v_centroid_kms,
            kin_comp1_ref.v_centroid_kms
        );
        assert!(!kin_w1.saturated, "Component 1 window must not inherit saturation from component 2");

        // Analytical accuracy for component 1 within < 1.5%
        let n1_exact = tau1 * PI.sqrt() * b1 * AOD_CONST / (f_osc * lambda0_a);
        let log_n1_exact = n1_exact.log10();
        let ew1_exact_ma = 8.8528e-21 * n1_exact * f_osc * lambda0_a * lambda0_a * 1e3;

        let ew_rel_err = ((kin_w1.ew_ma - ew1_exact_ma) / ew1_exact_ma).abs();
        assert!(
            ew_rel_err < 0.015,
            "Windowed ew_ma mismatch: got {:.4} mA, expected {:.4} mA (rel_err={:.3}%)",
            kin_w1.ew_ma,
            ew1_exact_ma,
            ew_rel_err * 100.0
        );

        let n_aod_rel_err = ((10.0_f64.powf(kin_w1.log_n_aod) - n1_exact) / n1_exact).abs();
        let log_n_rel_err = ((kin_w1.log_n_aod - log_n1_exact) / log_n1_exact).abs();
        assert!(
            n_aod_rel_err < 0.015 && log_n_rel_err < 0.015,
            "Windowed log_n_aod mismatch: got {:.6}, expected {:.6} (linear rel_err={:.3}%)",
            kin_w1.log_n_aod,
            log_n1_exact,
            n_aod_rel_err * 100.0
        );

        let vcen_rel_err = ((kin_w1.v_centroid_kms - v1) / v1.abs()).abs();
        assert!(
            vcen_rel_err < 0.015 && (kin_w1.v_centroid_kms - v1).abs() < 0.2,
            "Windowed v_centroid_kms mismatch: got {:.4}, expected {:.4}",
            kin_w1.v_centroid_kms,
            v1
        );

        let dv90_exact = 2.0 * 1.644_853_6 * (b1 / SQRT_2);
        let dv90_rel_err = ((kin_w1.dv90_kms - dv90_exact) / dv90_exact).abs();
        assert!(
            dv90_rel_err < 0.015,
            "Windowed dv90_kms mismatch: got {:.4}, expected {:.4} (rel_err={:.3}%)",
            kin_w1.dv90_kms,
            dv90_exact,
            dv90_rel_err * 100.0
        );

        // Window [+80, +280] km/s cleanly isolates saturated component 2
        let kin_w2 =
            compute_windowed_kinematics(&v, &flux_both, 80.0, 280.0, lambda0_a, f_osc, 30.0, None);
        assert!(kin_w2.saturated);
        assert!(
            (kin_w2.v_centroid_kms - v2).abs() < 0.2,
            "Windowed component 2 centroid got {:.4}, expected {:.4}",
            kin_w2.v_centroid_kms,
            v2
        );
    }

    #[test]
    fn test_windowed_kinematics_reversed_bounds_and_full_span_equivalence() {
        let lambda0_a = 1548.204;
        let f_osc = 0.1899;
        let v = uniform_grid(-300.0, 300.0, 1.0);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let t1 = 0.12 * (-((vi + 80.0) / 18.0).powi(2)).exp();
                let t2 = 0.25 * (-((vi - 95.0) / 22.0).powi(2)).exp();
                (-(t1 + t2)).exp()
            })
            .collect();

        // Reversed bounds [v_max, v_min] must match [v_min, v_max] exactly
        let k_fwd =
            compute_windowed_kinematics(&v, &flux, -160.0, 0.0, lambda0_a, f_osc, 25.0, None);
        let k_rev =
            compute_windowed_kinematics(&v, &flux, 0.0, -160.0, lambda0_a, f_osc, 25.0, None);
        assert_eq!(k_fwd, k_rev);

        // Full-span window must equal full compute_kinematics exactly
        let k_full_direct = compute_kinematics(&v, &flux, lambda0_a, f_osc, 25.0);
        let k_full_window =
            compute_windowed_kinematics(&v, &flux, -1000.0, 1000.0, lambda0_a, f_osc, 25.0, None);
        assert_eq!(k_full_direct, k_full_window);

        // Descending monotonic velocity array produces identical observables
        let mut v_desc = v.clone();
        let mut f_desc = flux.clone();
        v_desc.reverse();
        f_desc.reverse();
        let k_desc = compute_windowed_kinematics(
            &v_desc, &f_desc, -160.0, 0.0, lambda0_a, f_osc, 25.0, None,
        );
        assert_eq!(k_fwd, k_desc);
    }

    #[test]
    fn test_windowed_kinematics_empty_degenerate_and_out_of_range_windows() {
        let lambda0_a = 1215.6701;
        let f_osc = 0.4164;
        let v = uniform_grid(-250.0, 250.0, 1.0);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let t1 = 0.15 * (-((vi + 120.0) / 15.0).powi(2)).exp();
                let t2 = 0.15 * (-((vi - 180.0) / 15.0).powi(2)).exp();
                (-(t1 + t2)).exp()
            })
            .collect();

        // Empty slices and single-point slice
        assert_eq!(
            compute_windowed_kinematics(&[], &[], -100.0, 100.0, lambda0_a, f_osc, 30.0, None),
            SpectrumKinematics::default()
        );
        assert_eq!(
            compute_windowed_kinematics(&[0.0], &[0.5], -100.0, 100.0, lambda0_a, f_osc, 30.0, None),
            SpectrumKinematics::default()
        );

        // Zero-width window (v_min == v_max)
        assert_eq!(
            compute_windowed_kinematics(&v, &flux, -120.0, -120.0, lambda0_a, f_osc, 30.0, None),
            SpectrumKinematics::default()
        );

        // Completely out-of-range windows (below and above velocity grid)
        assert_eq!(
            compute_windowed_kinematics(&v, &flux, -600.0, -300.0, lambda0_a, f_osc, 30.0, None),
            SpectrumKinematics::default()
        );
        assert_eq!(
            compute_windowed_kinematics(&v, &flux, 300.0, 600.0, lambda0_a, f_osc, 30.0, None),
            SpectrumKinematics::default()
        );

        // Non-finite bounds
        assert_eq!(
            compute_windowed_kinematics(&v, &flux, f64::NAN, 100.0, lambda0_a, f_osc, 30.0, None),
            SpectrumKinematics::default()
        );
        assert_eq!(
            compute_windowed_kinematics(
                &v,
                &flux,
                -100.0,
                f64::INFINITY,
                lambda0_a,
                f_osc,
                30.0,
                None
            ),
            SpectrumKinematics::default()
        );

        // Pure continuum window between two well-separated components
        let k_cont =
            compute_windowed_kinematics(&v, &flux, 10.0, 60.0, lambda0_a, f_osc, 30.0, None);
        assert!(k_cont.ew_ma < 1e-6);
        assert_eq!(k_cont.log_n_aod, 0.0);
        assert_eq!(k_cont.dv90_kms, 0.0);
        assert!(!k_cont.saturated);
        assert!(k_cont.ew_err_ma > 0.0 && k_cont.ew_err_ma.is_finite());
    }

    #[test]
    fn test_windowed_kinematics_subpixel_boundary_clipping_and_additivity() {
        let lambda0_a = 2796.3543;
        let f_osc = 0.6155;
        let v = uniform_grid(-200.0, 200.0, 2.0);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| (-0.08 * (-((vi - 15.0) / 30.0).powi(2)).exp()).exp())
            .collect();

        // Split strictly between grid pixels at v_split = 12.37 km/s
        let v_split = 12.37;
        let k_full =
            compute_windowed_kinematics(&v, &flux, -180.0, 180.0, lambda0_a, f_osc, 40.0, None);
        let k_left =
            compute_windowed_kinematics(&v, &flux, -180.0, v_split, lambda0_a, f_osc, 40.0, None);
        let k_right =
            compute_windowed_kinematics(&v, &flux, v_split, 180.0, lambda0_a, f_osc, 40.0, None);

        // Exact piecewise-linear additivity of rest-frame equivalent width across sub-pixel split
        let ew_sum = k_left.ew_ma + k_right.ew_ma;
        assert!(
            (ew_sum - k_full.ew_ma).abs() < 1e-9,
            "Sub-pixel EW additivity failed: left ({}) + right ({}) = {} != full ({})",
            k_left.ew_ma,
            k_right.ew_ma,
            ew_sum,
            k_full.ew_ma
        );

        // Optically thin AOD column density additivity matches within < 0.5%
        let n_sum = 10.0_f64.powf(k_left.log_n_aod) + 10.0_f64.powf(k_right.log_n_aod);
        let n_full = 10.0_f64.powf(k_full.log_n_aod);
        let n_rel_err = ((n_sum - n_full) / n_full).abs();
        assert!(
            n_rel_err < 0.005,
            "Sub-pixel N_AOD additivity failed: rel_err={:.4}%",
            n_rel_err * 100.0
        );

        // Sub-pixel window contained entirely within a single 2 km/s pixel interval [14.25, 15.75]
        let k_narrow =
            compute_windowed_kinematics(&v, &flux, 14.25, 15.75, lambda0_a, f_osc, 40.0, None);
        assert!(k_narrow.ew_ma > 0.0 && k_narrow.ew_ma.is_finite());
        assert!(k_narrow.log_n_aod > 0.0 && k_narrow.log_n_aod.is_finite());
        assert!(
            (k_narrow.v_centroid_kms - 15.0).abs() < 0.8,
            "Narrow sub-pixel centroid out of window: {}",
            k_narrow.v_centroid_kms
        );
    }

    #[test]
    fn test_velocity_xcorr_known_synthetic_shift_subpixel() {
        // Coarse 2.0 km/s pixel grid so parabolic sub-pixel interpolation is exercised on +42.5 km/s
        let v = uniform_grid(-350.0, 350.0, 2.0);
        let shift_kms = 42.5_f64;
        let sigma_kms = 18.0_f64;

        let flux_a: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let t1 = 1.4 * (-0.5 * ((vi + 20.0) / sigma_kms).powi(2)).exp();
                let t2 = 0.7 * (-0.5 * ((vi - 35.0) / 12.0).powi(2)).exp();
                (-(t1 + t2)).exp()
            })
            .collect();
        let flux_b: Vec<f64> = v
            .iter()
            .map(|&vi| {
                let vs = vi - shift_kms;
                let t1 = 1.4 * (-0.5 * ((vs + 20.0) / sigma_kms).powi(2)).exp();
                let t2 = 0.7 * (-0.5 * ((vs - 35.0) / 12.0).powi(2)).exp();
                (-(t1 + t2)).exp()
            })
            .collect();

        let res = compute_velocity_xcorr(&v, &flux_a, &flux_b, 150.0);
        assert!(
            (res.dv_peak_kms - shift_kms).abs() < 0.5,
            "Expected dv_peak ≈ +{shift_kms} km/s, got {:.4} km/s",
            res.dv_peak_kms
        );
        assert!(
            res.r_max > 0.99,
            "Expected r_max > 0.99 for exact shifted profile, got {:.5}",
            res.r_max
        );
        assert!(res.fwhm_kms > 20.0 && res.fwhm_kms.is_finite());
        assert!(!res.aligned, "Shift of +42.5 km/s must not be marked aligned");
        assert_eq!(res.lags_kms.len(), res.xi.len());

        // Swapping A and B must invert sign to -42.5 km/s
        let res_rev = compute_velocity_xcorr(&v, &flux_b, &flux_a, 150.0);
        assert!(
            (res_rev.dv_peak_kms + shift_kms).abs() < 0.5,
            "Expected reversed dv_peak ≈ -{shift_kms} km/s, got {:.4} km/s",
            res_rev.dv_peak_kms
        );
    }

    #[test]
    fn test_velocity_xcorr_identical_profiles() {
        let v = uniform_grid(-300.0, 300.0, 1.5);
        let flux: Vec<f64> = v
            .iter()
            .map(|&vi| (-1.1 * (-0.5 * ((vi - 10.0) / 20.0).powi(2)).exp()).exp())
            .collect();

        let res = compute_velocity_xcorr(&v, &flux, &flux, 120.0);
        assert!(
            res.dv_peak_kms.abs() < 1e-6,
            "Identical profiles should peak at 0 km/s, got {}",
            res.dv_peak_kms
        );
        assert!(
            (res.r_max - 1.0).abs() < 1e-6,
            "Identical profiles should have r_max = 1.0, got {}",
            res.r_max
        );
        assert!(res.aligned, "Identical profiles must be marked aligned");
        assert!(res.fwhm_kms > 30.0 && res.fwhm_kms < 120.0);
    }

    #[test]
    fn test_velocity_xcorr_uncorrelated_noise_and_zero_signal() {
        let v = uniform_grid(-300.0, 300.0, 1.0);
        let flat = vec![1.0_f64; v.len()];
        let signal: Vec<f64> = v
            .iter()
            .map(|&vi| (-0.8 * (-0.5 * (vi / 22.0).powi(2)).exp()).exp())
            .collect();

        // Zero-signal edge case (flat continuum)
        let res_flat = compute_velocity_xcorr(&v, &signal, &flat, 150.0);
        assert_eq!(res_flat.dv_peak_kms, 0.0);
        assert_eq!(res_flat.r_max, 0.0);
        assert_eq!(res_flat.fwhm_kms, 0.0);
        assert!(!res_flat.aligned);
        assert!(res_flat.xi.iter().all(|&x| x == 0.0));

        // Uncorrelated deterministic pseudo-random noise profiles
        let mut s1 = 0x1234_5678_9abc_def0_u64;
        let mut s2 = 0xfedc_ba98_7654_3210_u64;
        let next_f = |state: &mut u64| -> f64 {
            *state = state.wrapping_mul(6364136223846793005).wrapping_add(1442695040888963407);
            let u = ((*state >> 33) as f64) / ((1u64 << 31) as f64);
            1.0 - 0.05 * u
        };
        let noise_a: Vec<f64> = (0..v.len()).map(|_| next_f(&mut s1)).collect();
        let noise_b: Vec<f64> = (0..v.len()).map(|_| next_f(&mut s2)).collect();

        let res_noise = compute_velocity_xcorr(&v, &noise_a, &noise_b, 150.0);
        assert!(res_noise.r_max.is_finite() && res_noise.r_max >= -1.0 && res_noise.r_max <= 1.0);
        assert!(
            res_noise.r_max < 0.35,
            "Uncorrelated noise should have low correlation, got r_max = {:.4}",
            res_noise.r_max
        );
        assert!(!res_noise.aligned);

        // Short / empty input edge case
        let res_empty = compute_velocity_xcorr(&[], &[], &[], 100.0);
        assert_eq!(res_empty, VelocityXcorrResult::default());
    }

    #[test]
    fn test_wilson_ci68_exact_boundaries_and_symmetry() {
        // Empty sample
        assert_eq!(wilson_ci68(0, 0), (0.0, 0.0));

        // Zero detections out of n = 9: lo = 0, hi = z^2 / (n + z^2) = 1 / 10 = 0.1
        let (lo0, hi0) = wilson_ci68(0, 9);
        assert!(lo0.abs() < 1e-12, "Expected lo = 0 for k=0, got {lo0}");
        assert!(
            (hi0 - 0.1).abs() < 1e-12,
            "Expected hi = 1/(9+1) = 0.1 for k=0, n=9, got {hi0}"
        );

        // 100% detections out of n = 9: lo = 9/10 = 0.9, hi = 1.0
        let (lo1, hi1) = wilson_ci68(9, 9);
        assert!(
            (lo1 - 0.9).abs() < 1e-12,
            "Expected lo = 0.9 for k=9, n=9, got {lo1}"
        );
        assert!((hi1 - 1.0).abs() < 1e-12, "Expected hi = 1 for k=n, got {hi1}");

        // Symmetric midpoint k=5, n=10: center = 0.5, half = sqrt(0.25/10 + 0.25/100) / 1.1
        let (lo_mid, hi_mid) = wilson_ci68(5, 10);
        let expected_half = (0.025_f64 + 0.0025_f64).sqrt() / 1.1;
        assert!((lo_mid - (0.5 - expected_half)).abs() < 1e-12);
        assert!((hi_mid - (0.5 + expected_half)).abs() < 1e-12);
        assert!(((lo_mid + hi_mid) * 0.5 - 0.5).abs() < 1e-12);

        // Bounds ordering invariant across sample counts
        for n in [1usize, 4, 12, 50] {
            for k in 0..=n {
                let p = (k as f64) / (n as f64);
                let (lo, hi) = wilson_ci68(k, n);
                assert!(
                    (0.0..=1.0).contains(&lo) && (0.0..=1.0).contains(&hi),
                    "Out of [0,1] for k={k}, n={n}: ({lo}, {hi})"
                );
                assert!(
                    lo <= p + 1e-12 && p <= hi + 1e-12,
                    "p={p} not enclosed in [{lo}, {hi}] for k={k}, n={n}"
                );
            }
        }
    }

    #[test]
    fn test_compute_radial_ensemble_stats_quantiles_and_bins() {
        let samples = vec![
            // Bin 0: [0, 50) -> logN = [13.8, 14.0, 14.4, 14.8] (all >= 13.5)
            EnsembleSightlineSample { b_kpc: 10.0, log_n: 14.8 },
            EnsembleSightlineSample { b_kpc: 25.0, log_n: 14.0 },
            EnsembleSightlineSample { b_kpc: 35.0, log_n: 14.4 },
            EnsembleSightlineSample { b_kpc: 49.9, log_n: 13.8 },
            // Bin 1: [50, 100) -> logN = [13.0, 13.4, 13.6, 13.8, 14.2] (3/5 >= 13.5)
            EnsembleSightlineSample { b_kpc: 50.0, log_n: 14.2 },
            EnsembleSightlineSample { b_kpc: 60.0, log_n: 13.6 },
            EnsembleSightlineSample { b_kpc: 70.0, log_n: 13.0 },
            EnsembleSightlineSample { b_kpc: 85.0, log_n: 13.8 },
            EnsembleSightlineSample { b_kpc: 95.0, log_n: 13.4 },
            // Bin 2: [100, 150) -> empty
            // Bin 3: [150, 200] (inclusive upper edge) -> logN = [12.8, 13.2] (0/2 >= 13.5)
            EnsembleSightlineSample { b_kpc: 165.0, log_n: 12.8 },
            EnsembleSightlineSample { b_kpc: 200.0, log_n: 13.2 },
        ];

        let stats = compute_radial_ensemble_stats(
            "TNG50_sub488530",
            "OVI",
            &samples,
            &[0.0, 50.0, 100.0, 150.0, 200.0],
            13.5,
        );

        assert_eq!(stats.bins.len(), 4);
        assert_eq!(stats.total_rays, 11);
        assert_eq!(stats.total_detected, 7);

        // Bin 0: sorted = [13.8, 14.0, 14.4, 14.8] -> p25=13.95, med=14.20, p75=14.50, IQR=0.55
        let b0 = &stats.bins[0];
        assert_eq!(b0.n_rays, 4);
        assert_eq!(b0.n_detected, 4);
        assert!((b0.p25_log_n.unwrap() - 13.95).abs() < 1e-9);
        assert!((b0.median_log_n.unwrap() - 14.20).abs() < 1e-9);
        assert!((b0.p75_log_n.unwrap() - 14.50).abs() < 1e-9);
        assert!((b0.iqr_log_n.unwrap() - 0.55).abs() < 1e-9);
        assert!((b0.covering_fraction - 1.0).abs() < 1e-12);
        assert!((b0.fc_ci68_lo - 0.8).abs() < 1e-12);
        assert!((b0.fc_ci68_hi - 1.0).abs() < 1e-12);

        // Bin 1: sorted = [13.0, 13.4, 13.6, 13.8, 14.2] -> p25=13.4, med=13.6, p75=13.8, fc=0.6
        let b1 = &stats.bins[1];
        assert_eq!(b1.n_rays, 5);
        assert_eq!(b1.n_detected, 3);
        assert!((b1.p25_log_n.unwrap() - 13.4).abs() < 1e-9);
        assert!((b1.median_log_n.unwrap() - 13.6).abs() < 1e-9);
        assert!((b1.p75_log_n.unwrap() - 13.8).abs() < 1e-9);
        assert!((b1.covering_fraction - 0.6).abs() < 1e-12);

        // Bin 2: empty
        let b2 = &stats.bins[2];
        assert_eq!(b2.n_rays, 0);
        assert!(b2.median_log_n.is_none());
        assert_eq!(b2.covering_fraction, 0.0);

        // Bin 3: inclusive upper edge 200.0 captured
        let b3 = &stats.bins[3];
        assert_eq!(b3.n_rays, 2);
        assert_eq!(b3.n_detected, 0);
        assert!((b3.median_log_n.unwrap() - 13.0).abs() < 1e-9);
        assert!((b3.fc_ci68_lo - 0.0).abs() < 1e-12);
        assert!((b3.fc_ci68_hi - (1.0 / 3.0)).abs() < 1e-12);
    }

    #[test]
    fn test_format_radial_ensemble_latex_and_csv() {
        let samples = vec![
            EnsembleSightlineSample { b_kpc: 15.0, log_n: 14.30 },
            EnsembleSightlineSample { b_kpc: 30.0, log_n: 14.50 },
            EnsembleSightlineSample { b_kpc: 45.0, log_n: 14.10 },
            EnsembleSightlineSample { b_kpc: 120.0, log_n: 13.20 },
            EnsembleSightlineSample { b_kpc: 140.0, log_n: 13.60 },
        ];
        let stats = compute_radial_ensemble_stats(
            "TNG50_sub488530",
            "OVI",
            &samples,
            &[0.0, 50.0, 100.0, 150.0],
            13.5,
        );

        let tex = format_radial_ensemble_latex(&stats);
        assert!(tex.contains("\\begin{deluxetable}{crccc}"));
        assert!(tex.contains("\\end{deluxetable}"));
        assert!(tex.contains("\\startdata"));
        assert!(tex.contains("\\enddata"));
        assert!(tex.contains("TNG50\\_sub488530"));
        assert!(tex.contains("\\label{tab:radial_ovi}"));
        assert!(tex.contains("$0\\text{--}50$ & 3 & $14.30$ & $[14.20,\\,14.40]$"));
        assert!(tex.contains("$50\\text{--}100$ & 0 & \\nodata & \\nodata & \\nodata \\\\"));
        assert!(tex.contains("68\\% ($1\\sigma$) Wilson score confidence intervals"));

        let csv = format_radial_ensemble_csv(&stats);
        let csv_lines: Vec<&str> = csv.lines().collect();
        assert_eq!(csv_lines.len(), 4, "Header + 3 radial bins expected");
        assert!(csv_lines[0].starts_with("halo,ion,log_n_threshold,b_min_kpc,b_max_kpc,n_rays"));
        assert!(csv_lines[1].starts_with("TNG50_sub488530,OVI,13.5000,0.000,50.000,3,3,14.3000"));
        assert!(csv_lines[2].starts_with("TNG50_sub488530,OVI,13.5000,50.000,100.000,0,0,,,,"));
    }

    #[test]
    fn test_radial_ensemble_zero_column_rays_are_non_detections() {
        let z = f64::NEG_INFINITY;
        let s = |b_kpc: f64, log_n: f64| EnsembleSightlineSample { b_kpc, log_n };
        let samples = vec![
            // Bin 0-50: one empty ray among four filled ones.
            s(10.0, z),
            s(20.0, 13.0),
            s(30.0, 14.0),
            s(40.0, 15.0),
            // Bin 50-100: mostly empty sightlines.
            s(60.0, z),
            s(70.0, z),
            s(80.0, z),
            s(90.0, 13.0),
            s(95.0, 14.0),
            // Bin 100-150: every ray empty.
            s(110.0, z),
            s(120.0, z),
            // NaN is not a measurement and is dropped.
            s(130.0, f64::NAN),
        ];
        let st = compute_radial_ensemble_stats("h", "OVI", &samples, &[0.0, 50.0, 100.0, 150.0], 13.5);

        let b0 = &st.bins[0];
        assert_eq!((b0.n_rays, b0.n_detected), (4, 2));
        assert_eq!(b0.p25_log_n, None, "p25 interpolates from the empty ray");
        assert!((b0.median_log_n.unwrap() - 13.5).abs() < 1e-12);
        assert!((b0.p75_log_n.unwrap() - 14.25).abs() < 1e-12);
        assert_eq!(b0.iqr_log_n, None);

        let b1 = &st.bins[1];
        assert_eq!((b1.n_rays, b1.n_detected), (5, 1));
        assert!((b1.covering_fraction - 0.2).abs() < 1e-12);
        assert_eq!(b1.median_log_n, None, "most rays have no column");
        assert_eq!(b1.p25_log_n, None);
        assert!((b1.p75_log_n.unwrap() - 13.0).abs() < 1e-12);

        let b2 = &st.bins[2];
        assert_eq!((b2.n_rays, b2.n_detected), (2, 0));
        assert_eq!((b2.median_log_n, b2.p25_log_n, b2.p75_log_n), (None, None, None));
        assert_eq!(b2.covering_fraction, 0.0);

        // No placeholder zero may leak into any reported quantile.
        assert_eq!(st.total_rays, 11);
        assert_eq!(st.overall_median_log_n, None);
        assert!(st.overall_p75_log_n.unwrap() >= 13.0);
        let csv = format_radial_ensemble_csv(&st);
        for line in csv.lines().skip(1) {
            let quantiles: Vec<&str> = line.split(',').skip(7).take(4).collect();
            assert!(!quantiles.contains(&"0.0000"), "zero placeholder in CSV: {line}");
        }
    }

    #[test]
    fn test_fold_azimuth_deg_all_quadrants_and_edges() {
        let cases = [
            (0.0, 0.0),
            (30.0, 30.0),
            (90.0, 90.0),
            (150.0, 30.0),
            (180.0, 0.0),
            (210.0, 30.0),
            (270.0, 90.0),
            (330.0, 30.0),
            (360.0, 0.0),
            (-30.0, 30.0),
            (-90.0, 90.0),
            (450.0, 90.0),
            (45.5, 45.5),
            (134.5, 45.5),
            (225.5, 45.5),
            (314.5, 45.5),
        ];
        for (input, expected) in cases {
            let got = fold_azimuth_deg(input);
            assert!(
                (got - expected).abs() < 1e-12,
                "fold_azimuth_deg({input}) = {got}, expected {expected}"
            );
        }
        assert_eq!(fold_azimuth_deg(f64::NAN), 0.0);
        assert_eq!(fold_azimuth_deg(f64::INFINITY), 0.0);
    }

    #[test]
    fn test_azimuthal_profile_bipolar_outflow_excess() {
        // Synthetic bipolar outflow: minor axis (60°-120° and 240°-300°, folded 60°-90°)
        // elevated by ~0.85 dex relative to major-axis disk plane (folded 0°-30°).
        let mut az_deg = Vec::new();
        let mut log_n = Vec::new();
        for i in 0..72 {
            let az = (i as f64) * 5.0 + 2.5;
            let phi = fold_azimuth_deg(az);
            let jitter = (((i * 17) % 11) as f64 - 5.0) * 0.03;
            let ln = if phi >= 60.0 {
                14.55 + jitter
            } else if phi <= 30.0 {
                13.65 + jitter
            } else {
                14.05 + jitter
            };
            az_deg.push(az);
            log_n.push(ln);
        }

        let res = compute_azimuthal_profile(&az_deg, &log_n, 14.0, 6);
        assert_eq!(res.total_rays, 72);
        assert_eq!(res.bins.len(), 6);
        assert_eq!(res.major_n_rays, 24);
        assert_eq!(res.minor_n_rays, 24);

        // Verify bin widths (15 deg each) and Wilson CI ordering
        for (idx, bin) in res.bins.iter().enumerate() {
            assert!((bin.phi_lo - (idx as f64) * 15.0).abs() < 1e-9);
            assert!((bin.phi_hi - ((idx + 1) as f64) * 15.0).abs() < 1e-9);
            assert_eq!(bin.n_rays, 12);
            assert!(bin.p25_log_n.unwrap() <= bin.median_log_n.unwrap());
            assert!(bin.median_log_n.unwrap() <= bin.p75_log_n.unwrap());
            assert!(bin.fc_lo68 <= bin.fc + 1e-12 && bin.fc <= bin.fc_hi68 + 1e-12);
        }

        let delta = res.delta_log_n.expect("delta_log_n present");
        assert!(
            delta > 0.5 && (delta - 0.90).abs() < 0.12,
            "Expected minor-major excess ~0.90 dex (>0.5), got {delta:.4}"
        );
        assert!(
            res.minor_median.unwrap() > res.major_median.unwrap() + 0.5,
            "Expected minor median > major median + 0.5"
        );
        assert!(
            res.minor_fc > 0.95 && res.major_fc < 0.05,
            "Expected minor_fc≈1 and major_fc≈0, got minor_fc={}, major_fc={}",
            res.minor_fc,
            res.major_fc
        );
        assert!(
            res.mann_whitney_z > 5.0,
            "Expected strong positive Mann-Whitney z > 5, got {}",
            res.mann_whitney_z
        );
        assert!(
            res.p_value < 0.01 && res.p_value >= 0.0,
            "Expected highly significant p < 0.01, got {}",
            res.p_value
        );
    }

    #[test]
    fn test_azimuthal_profile_uniform_halo() {
        // Azimuthally symmetric halo: identical column-density distribution in every 15-deg bin.
        let pattern = [13.80, 13.95, 14.05, 14.15, 14.25, 14.40];
        let mut az_deg = Vec::new();
        let mut log_n = Vec::new();
        for b in 0..6 {
            let base_phi = (b as f64) * 15.0 + 2.0;
            for (k, &val) in pattern.iter().enumerate() {
                // Place across all four quadrants to exercise angle folding
                let quad_offset = (k % 4) as f64 * 90.0;
                let az = if (k % 2) == 0 {
                    quad_offset + base_phi
                } else {
                    quad_offset + (90.0 - base_phi)
                };
                // Map directly via deterministic quadrant offsets preserving folded phi = base_phi
                let _ = az;
                let exact_az = match k % 4 {
                    0 => base_phi,
                    1 => 180.0 - base_phi,
                    2 => 180.0 + base_phi,
                    _ => 360.0 - base_phi,
                };
                az_deg.push(exact_az);
                log_n.push(val);
            }
        }

        let res = compute_azimuthal_profile(&az_deg, &log_n, 14.1, 6);
        assert_eq!(res.total_rays, 36);
        assert_eq!(res.major_n_rays, 12);
        assert_eq!(res.minor_n_rays, 12);

        let delta = res.delta_log_n.expect("delta_log_n present");
        assert!(
            delta.abs() < 1e-9,
            "Uniform halo should have delta_log_n ≈ 0, got {delta}"
        );
        assert!(
            (res.minor_fc - res.major_fc).abs() < 1e-12,
            "Uniform halo should have identical major/minor fc"
        );
        assert!(
            res.mann_whitney_z.abs() < 1e-9,
            "Uniform halo should have z ≈ 0, got {}",
            res.mann_whitney_z
        );
        assert!(
            (res.p_value - 1.0).abs() < 1e-6,
            "Uniform halo should have p_value ≈ 1.0, got {}",
            res.p_value
        );
    }

    #[test]
    fn test_azimuthal_profile_empty_and_edge_inputs() {
        // Empty input with n_bins = 0 defaults cleanly to 6 bins
        let empty = compute_azimuthal_profile(&[], &[], 14.0, 0);
        assert_eq!(empty.total_rays, 0);
        assert_eq!(empty.bins.len(), DEFAULT_AZIMUTHAL_BINS);
        assert!(empty.major_median.is_none());
        assert!(empty.minor_median.is_none());
        assert!(empty.delta_log_n.is_none());
        assert_eq!(empty.mann_whitney_z, 0.0);
        assert_eq!(empty.p_value, 1.0);
        assert!(empty.bins.iter().all(|b| b.n_rays == 0 && b.median_log_n.is_none()));

        // Only major-axis points + NaN entries -> minor is None, delta is None, p = 1.0
        let az = [0.0, 10.0, 180.0, f64::NAN, 355.0];
        let ln = [14.0, 14.5, 13.8, 15.0, f64::INFINITY];
        let major_only = compute_azimuthal_profile(&az, &ln, 14.0, 6);
        assert_eq!(major_only.total_rays, 3);
        assert_eq!(major_only.major_n_rays, 3);
        assert_eq!(major_only.minor_n_rays, 0);
        assert!(major_only.major_median.is_some());
        assert!(major_only.minor_median.is_none());
        assert!(major_only.delta_log_n.is_none());
        assert_eq!(major_only.p_value, 1.0);

        // Exact boundary angles 0°, 30°, 60°, 90° captured cleanly
        let b_az = [0.0, 30.0, 60.0, 90.0];
        let b_ln = [13.0, 13.2, 14.8, 15.0];
        let b_res = compute_azimuthal_profile(&b_az, &b_ln, 14.0, 6);
        assert_eq!(b_res.total_rays, 4);
        assert_eq!(b_res.major_n_rays, 2);
        assert_eq!(b_res.minor_n_rays, 2);
        assert!((b_res.delta_log_n.unwrap() - 1.8).abs() < 1e-9);
        assert_eq!(b_res.bins[0].n_rays, 1); // 0°
        assert_eq!(b_res.bins[5].n_rays, 1); // 90° inclusive upper edge
    }

    #[test]
    fn test_ion_atomic_mass_lookup_all_16_ions_and_aliases() {
        let cases = [
            ("HI", 1.00794),
            ("HI 1216", 1.00794),
            ("HI_1216", 1.00794),
            ("CII", 12.011),
            ("CIII 977", 12.011),
            ("CIV", 12.011),
            ("C IV 1548", 12.011),
            ("NV 1239", 14.007),
            ("OI", 15.999),
            ("OVI", 15.999),
            ("OVII_21.6", 15.999),
            ("OVIII 18.97", 15.999),
            ("NeVIII 770", 20.180),
            ("MgII 2796", 24.305),
            ("MgX_610", 24.305),
            ("SiII 1260", 28.085),
            ("SiIII_1206", 28.085),
            ("SiIV 1394", 28.085),
            ("FeII", 55.845),
            ("FeXVII 15.01", 55.845),
        ];
        for (name, expected) in cases {
            let got = ion_atomic_mass_amu(name)
                .unwrap_or_else(|| panic!("expected atomic mass for '{name}'"));
            assert!(
                (got - expected).abs() < 1e-9,
                "mass mismatch for {name}: got {got}, expected {expected}"
            );
        }
        // Verify every canonical IonId in ALL_IONS resolves cleanly
        for ion in ALL_IONS {
            let spec = ion.spec();
            assert!(
                ion_atomic_mass_amu(spec.name).is_some(),
                "missing mass for {}",
                spec.name
            );
            assert!(
                ion_atomic_mass_amu(spec.label).is_some(),
                "missing mass for {}",
                spec.label
            );
        }
        assert!(ion_atomic_mass_amu("NotAnIon").is_none());
        assert!(ion_atomic_mass_amu("").is_none());
    }

    #[test]
    fn test_thermal_decomp_exact_hi_civ_10e4_bnt8() {
        // Known synthetic cloud: T = 10^4 K, b_nt = 8.0 km/s, HI + CIV
        let t_true = 1.0e4_f64;
        let b_nt_true = 8.0_f64;
        let m_hi = ion_atomic_mass_amu("HI").unwrap();
        let m_civ = ion_atomic_mass_amu("CIV").unwrap();

        let b_hi = (TWO_KB_OVER_MP_KMS2_PER_K * t_true / m_hi + b_nt_true * b_nt_true).sqrt();
        let b_civ = (TWO_KB_OVER_MP_KMS2_PER_K * t_true / m_civ + b_nt_true * b_nt_true).sqrt();

        let res = decompose_thermal_turbulent(b_hi, 0.8, m_hi, b_civ, 0.5, m_civ);
        assert_eq!(res.regime, ThermalRegime::ThermallyDominated);
        assert!(!res.is_upper_limit_t);
        assert!(
            (res.log_t_k.unwrap() - 4.0).abs() < 0.001,
            "Expected log10 T = 4.000 within 0.001 dex, got {:.6}",
            res.log_t_k.unwrap()
        );
        assert!(
            (res.temperature_k.unwrap() - t_true).abs() < 1e-6,
            "Expected T = {t_true} K, got {:.6}",
            res.temperature_k.unwrap()
        );
        assert!(
            (res.b_nt_kms.unwrap() - b_nt_true).abs() < 1e-9,
            "Expected b_nt = {b_nt_true} km/s, got {:.6}",
            res.b_nt_kms.unwrap()
        );
        assert!(
            (res.b_th_light_kms.hypot(res.b_nt_kms.unwrap()) - b_hi).abs() < 1e-9,
            "Quadrature reconstruction of b_light failed"
        );
        assert!(
            (res.b_th_heavy_kms.hypot(res.b_nt_kms.unwrap()) - b_civ).abs() < 1e-9,
            "Quadrature reconstruction of b_heavy failed"
        );
        assert!(res.f_thermal >= 0.65 && res.f_thermal < 1.0);

        // Passing arguments in reversed (heavy, light) order produces identical physics
        let res_rev = decompose_thermal_turbulent(b_civ, 0.5, m_civ, b_hi, 0.8, m_hi);
        assert_eq!(res_rev.regime, res.regime);
        assert!((res_rev.log_t_k.unwrap() - res.log_t_k.unwrap()).abs() < 1e-12);
        assert!((res_rev.b_nt_kms.unwrap() - res.b_nt_kms.unwrap()).abs() < 1e-12);
    }

    #[test]
    fn test_thermal_decomp_pure_thermal_hi_mgii_and_turbulence_dominated() {
        let m_hi = ion_atomic_mass_amu("HI").unwrap();
        let m_mgii = ion_atomic_mass_amu("MgII").unwrap();
        let m_civ = ion_atomic_mass_amu("CIV").unwrap();

        // 1. Exact pure-thermal HI + MgII (b_nt = 0, T = 2.5e4 K)
        let t_pure = 2.5e4_f64;
        let b_hi_pure = (TWO_KB_OVER_MP_KMS2_PER_K * t_pure / m_hi).sqrt();
        let b_mg_pure = (TWO_KB_OVER_MP_KMS2_PER_K * t_pure / m_mgii).sqrt();
        let pure = decompose_thermal_turbulent(b_hi_pure, 0.0, m_hi, b_mg_pure, 0.0, m_mgii);
        assert_eq!(pure.regime, ThermalRegime::ThermallyDominated);
        assert!(!pure.is_upper_limit_t);
        assert!((pure.temperature_k.unwrap() - t_pure).abs() < 1e-6);
        assert!((pure.log_t_k.unwrap() - t_pure.log10()).abs() < 1e-9);
        assert!(pure.b_nt_kms.unwrap().abs() < 1e-9);
        assert!((pure.f_thermal - 1.0).abs() < 1e-9);

        // 2. Turbulence-dominated HI + CIV cloud (T = 10^4 K, b_nt = 28 km/s -> f_th ~ 0.17 <= 0.35)
        let t_turb = 1.0e4_f64;
        let b_nt_turb = 28.0_f64;
        let b_hi_turb = (TWO_KB_OVER_MP_KMS2_PER_K * t_turb / m_hi + b_nt_turb * b_nt_turb).sqrt();
        let b_civ_turb =
            (TWO_KB_OVER_MP_KMS2_PER_K * t_turb / m_civ + b_nt_turb * b_nt_turb).sqrt();
        let turb = decompose_thermal_turbulent(b_hi_turb, 1.0, m_hi, b_civ_turb, 1.0, m_civ);
        assert_eq!(turb.regime, ThermalRegime::TurbulenceDominated);
        assert!(turb.f_thermal <= 0.35);
        assert!((turb.log_t_k.unwrap() - 4.0).abs() < 1e-6);
        assert!((turb.b_nt_kms.unwrap() - b_nt_turb).abs() < 1e-6);

        // 3. Mixed regime (T = 10^4 K, b_nt = 13 km/s -> f_th ~ 0.49 in (0.35, 0.65))
        let b_nt_mix = 13.0_f64;
        let b_hi_mix = (TWO_KB_OVER_MP_KMS2_PER_K * t_turb / m_hi + b_nt_mix * b_nt_mix).sqrt();
        let b_civ_mix =
            (TWO_KB_OVER_MP_KMS2_PER_K * t_turb / m_civ + b_nt_mix * b_nt_mix).sqrt();
        let mixed = decompose_thermal_turbulent(b_hi_mix, 0.5, m_hi, b_civ_mix, 0.5, m_civ);
        assert_eq!(mixed.regime, ThermalRegime::Mixed);
        assert!(mixed.f_thermal > 0.35 && mixed.f_thermal < 0.65);
    }

    #[test]
    fn test_thermal_decomp_upper_limit_and_multiphase_guards() {
        let m_hi = ion_atomic_mass_amu("HI").unwrap();
        let m_civ = ion_atomic_mass_amu("CIV").unwrap();

        // 1. UpperLimitThermal: b_light / b_heavy > sqrt(m_heavy / m_light) => b_nt^2 < 0
        let b_hi_ul = 22.0;
        let b_civ_ul = 4.0;
        let ul = decompose_thermal_turbulent(b_hi_ul, 1.5, m_hi, b_civ_ul, 0.5, m_civ);
        assert_eq!(ul.regime, ThermalRegime::UpperLimitThermal);
        assert!(ul.is_upper_limit_t);
        let expected_t_max = m_hi * b_hi_ul * b_hi_ul / TWO_KB_OVER_MP_KMS2_PER_K;
        assert!((ul.temperature_k.unwrap() - expected_t_max).abs() < 1e-6);
        assert!((ul.log_t_k.unwrap() - expected_t_max.log10()).abs() < 1e-9);
        assert_eq!(ul.b_nt_kms, Some(0.0));
        assert!((ul.f_thermal - 1.0).abs() < 1e-12);

        // 2. MultiphaseUnresolved guard: heavy ion broader than light ion (b_heavy > b_light)
        let mp = decompose_thermal_turbulent(14.0, 1.0, m_hi, 19.5, 1.2, m_civ);
        assert_eq!(mp.regime, ThermalRegime::MultiphaseUnresolved);
        assert!(mp.temperature_k.is_none());
        assert!(mp.log_t_k.is_none());
        assert!(mp.b_nt_kms.is_none());
        assert!(!mp.is_upper_limit_t);

        // Equal widths (b_heavy == b_light) also cannot yield T > 0
        let eq_mp = decompose_thermal_turbulent(15.0, 1.0, m_hi, 15.0, 1.0, m_civ);
        assert_eq!(eq_mp.regime, ThermalRegime::MultiphaseUnresolved);

        // Degenerate identical masses guard
        let same_m = decompose_thermal_turbulent(20.0, 1.0, m_civ, 12.0, 1.0, m_civ);
        assert_eq!(same_m.regime, ThermalRegime::MultiphaseUnresolved);
    }

    #[test]
    fn test_thermal_decomp_analytic_error_propagation_vs_finite_differences() {
        let m_hi = ion_atomic_mass_amu("HI").unwrap();
        let m_ovi = ion_atomic_mass_amu("OVI").unwrap();
        let b1 = 26.0_f64;
        let b2 = 12.0_f64;
        let e1 = 1.2_f64;
        let e2 = 0.7_f64;

        let res = decompose_thermal_turbulent(b1, e1, m_hi, b2, e2, m_ovi);
        assert!(res.err_log_t.unwrap() > 0.0 && res.err_log_t.unwrap().is_finite());
        assert!(res.err_b_nt_kms.unwrap() > 0.0 && res.err_b_nt_kms.unwrap().is_finite());

        // Verify analytic error propagation against central finite-difference Jacobians
        let eps = 1e-5_f64;
        let p1_hi = decompose_thermal_turbulent(b1 + eps, 0.0, m_hi, b2, 0.0, m_ovi);
        let m1_hi = decompose_thermal_turbulent(b1 - eps, 0.0, m_hi, b2, 0.0, m_ovi);
        let p2_hi = decompose_thermal_turbulent(b1, 0.0, m_hi, b2 + eps, 0.0, m_ovi);
        let m2_hi = decompose_thermal_turbulent(b1, 0.0, m_hi, b2 - eps, 0.0, m_ovi);

        let dlogt_db1 = (p1_hi.log_t_k.unwrap() - m1_hi.log_t_k.unwrap()) / (2.0 * eps);
        let dlogt_db2 = (p2_hi.log_t_k.unwrap() - m2_hi.log_t_k.unwrap()) / (2.0 * eps);
        let fd_err_log_t = (dlogt_db1 * e1).hypot(dlogt_db2 * e2);

        let dbnt_db1 = (p1_hi.b_nt_kms.unwrap() - m1_hi.b_nt_kms.unwrap()) / (2.0 * eps);
        let dbnt_db2 = (p2_hi.b_nt_kms.unwrap() - m2_hi.b_nt_kms.unwrap()) / (2.0 * eps);
        let fd_err_b_nt = (dbnt_db1 * e1).hypot(dbnt_db2 * e2);

        assert!(
            ((res.err_log_t.unwrap() - fd_err_log_t) / fd_err_log_t).abs() < 1e-6,
            "err_log_t mismatch: analytic={:.8}, fd={:.8}",
            res.err_log_t.unwrap(),
            fd_err_log_t
        );
        assert!(
            ((res.err_b_nt_kms.unwrap() - fd_err_b_nt) / fd_err_b_nt).abs() < 1e-6,
            "err_b_nt_kms mismatch: analytic={:.8}, fd={:.8}",
            res.err_b_nt_kms.unwrap(),
            fd_err_b_nt
        );
    }

    #[test]
    fn test_legendre_continuum_exact_recovery_constant_linear_quadratic() {
        let v = uniform_grid(-300.0, 300.0, 2.0);
        let flux_err = vec![0.02_f64; v.len()];
        let windows = [(-300.0, -100.0), (100.0, 300.0)];

        // Inject a deep absorption line inside [-80, 80] km/s so sideband anchors must recover the true continuum
        let abs_profile: Vec<f64> = v
            .iter()
            .map(|&vi| (-1.2 * (-(vi / 22.0).powi(2)).exp()).exp())
            .collect();

        // 1. Constant continuum (degree 0): C(v) = 2.75
        let c0: Vec<f64> = vec![2.75; v.len()];
        let f0: Vec<f64> = c0.iter().zip(&abs_profile).map(|(c, a)| c * a).collect();
        let fit0 = fit_legendre_continuum(&v, &f0, &flux_err, &windows, 0, 3.0, 5);
        assert_eq!(fit0.degree, 0);
        for (got, exact) in fit0.continuum_curve.iter().zip(&c0) {
            assert!((got - exact).abs() < 1e-9, "deg 0 mismatch: {got} vs {exact}");
        }
        // Analytical degree-0 error: sigma_C = sigma_F / sqrt(N_anchor)
        let expected_sig0 = 0.02 / (fit0.n_anchor_pixels as f64).sqrt();
        for &se in &fit0.continuum_err {
            assert!(
                (se - expected_sig0).abs() < 1e-10,
                "deg 0 sigma_C mismatch: {se} vs {expected_sig0}"
            );
        }

        // 2. Linear tilted continuum (degree 1): C(v) = 1.4 + 0.0018 * v
        let c1: Vec<f64> = v.iter().map(|&vi| 1.4 + 0.0018 * vi).collect();
        let f1: Vec<f64> = c1.iter().zip(&abs_profile).map(|(c, a)| c * a).collect();
        let fit1 = fit_legendre_continuum(&v, &f1, &flux_err, &windows, 1, 3.0, 5);
        assert_eq!(fit1.degree, 1);
        for (i, (got, exact)) in fit1.continuum_curve.iter().zip(&c1).enumerate() {
            assert!(
                (got - exact).abs() < 1e-9,
                "deg 1 mismatch at i={i}: {got} vs {exact}"
            );
            assert!(
                (fit1.normalized_flux[i] - abs_profile[i]).abs() < 1e-9,
                "deg 1 normalized flux mismatch at i={i}"
            );
        }

        // 3. Quadratic curved continuum (degree 2): C(v) = 1.8 - 0.0009 * v + 4.5e-6 * v^2
        let c2: Vec<f64> = v
            .iter()
            .map(|&vi| 1.8 - 0.0009 * vi + 4.5e-6 * vi * vi)
            .collect();
        let f2: Vec<f64> = c2.iter().zip(&abs_profile).map(|(c, a)| c * a).collect();
        let fit2 = fit_legendre_continuum(&v, &f2, &flux_err, &windows, 2, 3.0, 5);
        assert_eq!(fit2.degree, 2);
        for (i, (got, exact)) in fit2.continuum_curve.iter().zip(&c2).enumerate() {
            assert!(
                (got - exact).abs() < 1e-8,
                "deg 2 mismatch at i={i}: {got} vs {exact}"
            );
            assert!(
                (fit2.normalized_flux[i] - abs_profile[i]).abs() < 1e-8,
                "deg 2 normalized flux mismatch at i={i}"
            );
        }

        // 4. Sigma-clipping rejects an unmasked absorption trough when windows are empty
        let fit_auto = fit_legendre_continuum(&v, &f1, &flux_err, &[], 1, 3.0, 8);
        assert!(fit_auto.n_clipped_pixels > 20, "expected absorption pixels to be clipped");
        for (got, exact) in fit_auto.continuum_curve.iter().zip(&c1) {
            // Unclipped Gaussian wings below 3*sigma_F = 0.06 can bias by < 0.01
            assert!(
                (got - exact).abs() < 0.01,
                "auto sigma-clip deg 1 mismatch: {got} vs {exact}"
            );
        }
        // Compact boxcar trough (> 3 sigma everywhere inside trough) recovers true linear continuum to < 1e-8
        let f1_box: Vec<f64> = v
            .iter()
            .zip(&c1)
            .map(|(&vi, &c)| if vi.abs() <= 40.0 { c * 0.4 } else { c })
            .collect();
        let fit_box = fit_legendre_continuum(&v, &f1_box, &flux_err, &[], 1, 3.0, 8);
        assert!(fit_box.n_clipped_pixels >= 40);
        for (got, exact) in fit_box.continuum_curve.iter().zip(&c1) {
            assert!(
                (got - exact).abs() < 1e-8,
                "boxcar sigma-clip deg 1 mismatch: {got} vs {exact}"
            );
        }
    }

    #[test]
    fn test_legendre_continuum_high_snr_limit_and_sembach_savage_error_propagation() {
        let lambda0_a = 1031.9261;
        let f_osc = 0.1325;
        let v = uniform_grid(-200.0, 200.0, 2.0);
        let windows = [(-200.0, -80.0), (80.0, 200.0)];

        // Optically thin Gaussian absorption line at v = 0 km/s
        let flux_norm: Vec<f64> = v
            .iter()
            .map(|&vi| (-0.35 * (-(vi / 24.0).powi(2)).exp()).exp())
            .collect();

        // High-S/N limit: sigma_C -> 0 linearly with sigma_F
        let fit_hi_snr = fit_legendre_continuum(&v, &flux_norm, &vec![1e-6; v.len()], &windows, 2, 3.0, 5);
        let fit_lo_snr = fit_legendre_continuum(&v, &flux_norm, &vec![0.08; v.len()], &windows, 2, 3.0, 5);
        let max_sig_hi = fit_hi_snr.continuum_err.iter().copied().fold(0.0_f64, f64::max);
        let max_sig_lo = fit_lo_snr.continuum_err.iter().copied().fold(0.0_f64, f64::max);
        assert!(max_sig_hi < 1e-6, "high S/N sigma_C should vanish, got {max_sig_hi}");
        assert!(
            max_sig_lo > 1000.0 * max_sig_hi,
            "low S/N sigma_C must scale proportionally with flux_err"
        );

        // Analytical Sembach & Savage (1992, ApJS 83, 147, Eq. 6-8) check for constant eps_c = 0.03
        let eps_c = 0.03_f64;
        let const_cont_err = vec![eps_c; v.len()];
        let snr = 25.0;
        let kin_no_cont =
            compute_windowed_kinematics(&v, &flux_norm, -60.0, 60.0, lambda0_a, f_osc, snr, None);
        let kin_with_cont = compute_windowed_kinematics(
            &v,
            &flux_norm,
            -60.0,
            60.0,
            lambda0_a,
            f_osc,
            snr,
            Some(&const_cont_err),
        );

        // 1. Exact quadrature identity: sigma_tot^2 = sigma_stat^2 + sigma_cont^2
        assert!((kin_no_cont.ew_err_cont_ma).abs() < 1e-12);
        assert!((kin_no_cont.log_n_aod_err_cont).abs() < 1e-12);
        assert!(
            (kin_with_cont.ew_err_stat_ma - kin_no_cont.ew_err_stat_ma).abs() < 1e-12,
            "stat EW error must remain invariant"
        );
        assert!(
            (kin_with_cont.ew_err_ma
                - kin_with_cont.ew_err_stat_ma.hypot(kin_with_cont.ew_err_cont_ma))
            .abs()
                < 1e-12
        );
        assert!(
            (kin_with_cont.log_n_aod_err
                - kin_with_cont
                    .log_n_aod_err_stat
                    .hypot(kin_with_cont.log_n_aod_err_cont))
            .abs()
                < 1e-12
        );

        // 2. Exact Sembach & Savage Eq. 7: sigma_W^cont = eps_c * (1000 * lambda0 / c * Delta_v - W_r)
        // since integral F dv = integral (1 - (1 - F)) dv = Delta_v - integral (1 - F) dv
        let vel_to_ma = 1000.0 * (lambda0_a / C_KMS);
        let expected_ew_cont = eps_c * (vel_to_ma * 120.0 - kin_with_cont.ew_ma);
        assert!(
            (kin_with_cont.ew_err_cont_ma - expected_ew_cont).abs() < 1e-6,
            "Sembach-Savage EW cont error mismatch: got {:.6}, expected {:.6}",
            kin_with_cont.ew_err_cont_ma,
            expected_ew_cont
        );

        // 3. Exact Sembach & Savage Eq. 8: sigma_logN^cont = (K * eps_c * Delta_v) / (N_a * ln 10)
        let n_aod = 10.0_f64.powf(kin_with_cont.log_n_aod);
        let k_aod = AOD_CONST / (f_osc * lambda0_a);
        let expected_logn_cont = (k_aod * eps_c * 120.0) / (n_aod * std::f64::consts::LN_10);
        assert!(
            (kin_with_cont.log_n_aod_err_cont - expected_logn_cont).abs() < 1e-6,
            "Sembach-Savage logN cont error mismatch: got {:.6}, expected {:.6}",
            kin_with_cont.log_n_aod_err_cont,
            expected_logn_cont
        );

        // 4. Quadrature growth as continuum S/N degrades
        let kin_hi_cont = compute_windowed_kinematics(
            &v,
            &fit_hi_snr.normalized_flux,
            -60.0,
            60.0,
            lambda0_a,
            f_osc,
            snr,
            Some(&fit_hi_snr.continuum_rel_err),
        );
        let kin_lo_cont = compute_windowed_kinematics(
            &v,
            &fit_lo_snr.normalized_flux,
            -60.0,
            60.0,
            lambda0_a,
            f_osc,
            snr,
            Some(&fit_lo_snr.continuum_rel_err),
        );
        assert!(kin_lo_cont.ew_err_cont_ma > kin_hi_cont.ew_err_cont_ma);
        assert!(kin_lo_cont.ew_err_ma > kin_hi_cont.ew_err_ma);
        assert!(kin_lo_cont.log_n_aod_err_cont > kin_hi_cont.log_n_aod_err_cont);
        assert!(kin_lo_cont.log_n_aod_err > kin_hi_cont.log_n_aod_err);
    }

    #[test]
    fn test_decompose_thermal_turbulent_matches_voigt_amu_constant() {
        // Exact voigt.rs thermal broadening formula: b_th [km/s] = sqrt(2 k_B T / (m_amu * AMU_G)) * 1e-5
        const K_B_ERG: f64 = 1.380649e-16;
        const AMU_G: f64 = 1.66053906660e-24;
        let t_true = 10_000.0_f64;
        let m_hi = ion_atomic_mass_amu("HI").unwrap();
        let m_civ = ion_atomic_mass_amu("CIV").unwrap();
        let b_hi = ((2.0 * K_B_ERG * t_true) / (m_hi * AMU_G)).sqrt() * 1e-5;
        let b_civ = ((2.0 * K_B_ERG * t_true) / (m_civ * AMU_G)).sqrt() * 1e-5;

        let res = decompose_thermal_turbulent(b_hi, 0.2, m_hi, b_civ, 0.2, m_civ);
        let t_rec = res.temperature_k.expect("expected recovered temperature");
        let rel_err = (t_rec - t_true).abs() / t_true;
        assert!(
            rel_err < 1e-4,
            "temperature round-trip mismatch: got {t_rec:.2} K vs {t_true:.2} K (rel_err={rel_err:.2e})"
        );
    }

    #[test]
    fn test_fit_legendre_continuum_tiny_sigma_and_kinematics_non_finite_v() {
        // 1. Sub-1e-154 positive flux_err must not overflow weights to +inf / NaN
        let vel: Vec<f64> = (-20..=20).map(|i| i as f64 * 10.0).collect();
        let flux: Vec<f64> = vel.iter().map(|&v| 1.0 + 0.0002 * v).collect();
        let tiny_err = vec![1e-200; vel.len()];
        let fit = fit_legendre_continuum(&vel, &flux, &tiny_err, &[(-200.0, 200.0)], 2, 3.0, 3);
        assert!(fit.coeffs.iter().all(|c| c.is_finite()));
        assert!(fit.continuum_curve.iter().all(|c| c.is_finite()));
        assert!(fit.continuum_err.iter().all(|c| c.is_finite()));
        assert!(fit.reduced_chi2.is_finite());

        // Degenerate single-point geometry with tiny sigma also stays finite
        let deg_vel = vec![0.0; 5];
        let deg_flux = vec![1.2; 5];
        let deg_err = vec![1e-200; 5];
        let deg_fit = fit_legendre_continuum(&deg_vel, &deg_flux, &deg_err, &[], 1, 0.0, 0);
        assert!(deg_fit.coeffs.iter().all(|c| c.is_finite()));
        assert!(deg_fit.continuum_curve.iter().all(|c| c.is_finite()));

        // 2. Non-finite v_kms in compute_kinematics_with_continuum_err must not poison outputs with NaN
        let mut v_bad = vec![-100.0, -50.0, 0.0, 50.0, 100.0];
        v_bad[1] = f64::NAN;
        v_bad[3] = f64::INFINITY;
        let f_bad = vec![1.0, 0.5, 0.3, 0.5, 1.0];
        let kin = compute_kinematics_with_continuum_err(&v_bad, &f_bad, 1031.9261, 0.1325, 20.0, None);
        assert!(kin.ew_ma.is_finite());
        assert!(kin.ew_err_ma.is_finite());
        assert!(kin.v_centroid_kms.is_finite());
        assert!(kin.v05_kms.is_finite());
        assert!(kin.v95_kms.is_finite());
        assert!(kin.dv90_kms.is_finite());
        assert!(kin.log_n_aod.is_finite());
    }

    #[test]
    fn codata_aod_and_thermal_broadening_constants_match_voigt() {
        // AOD_CONST = m_e c / (pi e^2) * 1e13 must be exact reciprocal of pi e^2 / (m_e c) * 1e-13
        let pi_e2_over_mec_times_1e_13 = SQRT_PI_E2_OVER_MEC * PI.sqrt() * 1.0e-13;
        let expected_aod_const = 1.0 / pi_e2_over_mec_times_1e_13;
        assert!(
            (AOD_CONST - expected_aod_const).abs() / expected_aod_const < 1e-5,
            "AOD_CONST={AOD_CONST} must match CODATA exact 1/(pi e^2/m_e c * 1e-13)={expected_aod_const}"
        );

        // TWO_KB_OVER_MP_KMS2_PER_K = 2 k_B / u * 1e-10 matching voigt::AMU_G (unified atomic mass unit)
        let expected_2kb_over_u = (2.0 * crate::outflows::K_BOLTZ_CGS / crate::voigt::AMU_G) * 1.0e-10;
        assert!(
            (TWO_KB_OVER_MP_KMS2_PER_K - expected_2kb_over_u).abs() / expected_2kb_over_u < 1e-6,
            "TWO_KB_OVER_MP_KMS2_PER_K={TWO_KB_OVER_MP_KMS2_PER_K} must match 2*k_B/u={expected_2kb_over_u}"
        );
    }

    #[test]
    fn wave97c_golden_parity_kinematics_kernels_and_exporters() {
        // 1. Velocity xcorr prefix-sum optimization parity vs direct two-pass Pearson correlation
        let n = 121usize;
        let vel: Vec<f64> = (0..n).map(|i| -300.0 + (i as f64) * 5.0).collect();
        let flux_a: Vec<f64> = vel
            .iter()
            .map(|&v| 1.0 - 0.65 * (-((v + 20.0) / 22.0).powi(2)).exp())
            .collect();
        let flux_b: Vec<f64> = vel
            .iter()
            .map(|&v| 1.0 - 0.55 * (-((v - 15.0) / 25.0).powi(2)).exp())
            .collect();
        let xcorr = compute_velocity_xcorr(&vel, &flux_a, &flux_b, 120.0);
        // Check zero-lag and peak-lag directly
        let da: Vec<f64> = flux_a.iter().map(|&f| (1.0 - f).max(0.0)).collect();
        let db: Vec<f64> = flux_b.iter().map(|&f| (1.0 - f).max(0.0)).collect();
        let zero_idx = xcorr.lags_kms.iter().position(|&l| l.abs() < 1e-9).unwrap();
        let ma = da.iter().sum::<f64>() / (n as f64);
        let mb = db.iter().sum::<f64>() / (n as f64);
        let num: f64 = da.iter().zip(&db).map(|(&a, &b)| (a - ma) * (b - mb)).sum();
        let va: f64 = da.iter().map(|&a| (a - ma).powi(2)).sum();
        let vb: f64 = db.iter().map(|&b| (b - mb).powi(2)).sum();
        let r0_ref = num / (va * vb).sqrt();
        assert!((xcorr.xi[zero_idx] - r0_ref).abs() <= 1e-12);
        assert!((xcorr.dv_peak_kms - 35.0).abs() < 1.0);

        // 2. Legendre continuum fit with hoisted scratch reuse
        let flux_err = vec![0.02; n];
        let fit = fit_legendre_continuum(&vel, &flux_a, &flux_err, &[(-300.0, 300.0)], 2, 2.5, 5);
        assert!(fit.n_clipped_pixels > 0);
        assert!((fit.continuum_curve[0] - 1.0).abs() < 1e-2);

        // 3. Curve of growth far-wing parity
        let ew = curve_of_growth_ew_ma(20.5, 25.0, 1215.6701, 0.4164, 6.265e8);
        assert!(ew > 5_000.0 && ew.is_finite());

        // 4. Radial ensemble LaTeX & CSV exporter formatting parity
        let rays = vec![
            EnsembleSightlineSample { b_kpc: 15.0, log_n: 15.2 },
            EnsembleSightlineSample { b_kpc: 35.0, log_n: 14.1 },
            EnsembleSightlineSample { b_kpc: 85.0, log_n: 13.0 },
        ];
        let stats = compute_radial_ensemble_stats("TNG50_Halo0", "HI", &rays, &[0.0, 50.0, 100.0], 14.0);
        let tex = format_radial_ensemble_latex(&stats);
        let csv = format_radial_ensemble_csv(&stats);
        assert!(tex.starts_with("% Generated by HaloSight"));
        assert!(tex.ends_with("\\end{deluxetable}"));
        assert!(csv.starts_with("halo,ion,log_n_threshold,"));
        assert!(csv.ends_with('\n'));
    }

    #[test]
    fn golden_parity_cog_wing_quadrature_and_velocity_xcorr() {
        // 1. Verify damped Lyman-alpha CoG (logN = 20.5, b = 25 km/s) against direct exp(mid + half*node)
        let log_n = 20.5;
        let b_kms = 25.0;
        let lambda0_a = 1215.6701;
        let f_osc = 0.4164;
        let gamma_s = 6.265e8;
        let got = curve_of_growth_ew_ma(log_n, b_kms, lambda0_a, f_osc, gamma_s);

        let n_col = 10.0_f64.powf(log_n);
        let lambda_cm = lambda0_a * 1e-8;
        let b_cms = b_kms * 1e5;
        let a_damp = (gamma_s * lambda_cm) / (4.0 * PI * b_cms);
        let tau_0 = (SQRT_PI_E2_OVER_MEC * f_osc * lambda_cm * n_col) / b_cms;
        let u_d_sq = tau_0 * a_damp / PI.sqrt();
        let u_d = u_d_sq.sqrt();
        let u_core = (tau_0.ln().sqrt() + 6.0).max(10.0);
        let u_max = 25.0_f64.max((200.0 * u_d).max(200.0 * a_damp)).max(2.0 * u_core);
        let abs_ref = |u: f64| -> f64 {
            let tau = tau_0 * voigt_h_exact(a_damp, u);
            if tau <= 0.0 { 0.0 } else if tau >= 700.0 { 1.0 } else { -((-tau).exp_m1()) }
        };
        let mut half_int = 0.0;
        let core_du = u_core / 16.0;
        for p in 0..16 {
            let mid = (p as f64) * core_du + 0.5 * core_du;
            let mut s = 0.0;
            for (&node, &w) in GL8_NODES.iter().zip(GL8_WEIGHTS.iter()) {
                s += w * abs_ref(mid + 0.5 * core_du * node);
            }
            half_int += 0.5 * core_du * s;
        }
        let t0 = u_core.ln();
        let t1 = u_max.ln();
        let wing_dt = (t1 - t0) / 16.0;
        for p in 0..16 {
            let mid = t0 + (p as f64) * wing_dt + 0.5 * wing_dt;
            let mut s = 0.0;
            for (&node, &w) in GL8_NODES.iter().zip(GL8_WEIGHTS.iter()) {
                let u = (mid + 0.5 * wing_dt * node).exp();
                s += w * u * abs_ref(u);
            }
            half_int += 0.5 * wing_dt * s;
        }
        let tau_edge = u_d_sq / (u_max * u_max);
        half_int += (u_d_sq / u_max) * (1.0 - tau_edge / 6.0).max(0.0);
        let expected = 1000.0 * (lambda0_a / C_KMS) * (2.0 * b_kms * half_int);
        let rel = (got - expected).abs() / expected.abs().max(1e-12);
        assert!(rel <= 1e-12, "CoG DLA wing parity mismatch: got={got}, expected={expected}, rel={rel}");

        // 2. Verify prefix-sum velocity_xcorr matches naive two-pass Pearson correlation at every lag
        let vel: Vec<f64> = (-100..=100).map(|i| i as f64 * 2.0).collect();
        let fa: Vec<f64> = vel.iter().map(|&v| 1.0 - 0.8 * (-(v / 22.0).powi(2)).exp()).collect();
        let fb: Vec<f64> = vel
            .iter()
            .map(|&v| 1.0 - 0.75 * (-((v - 18.0) / 22.0).powi(2)).exp())
            .collect();
        let xcorr = compute_velocity_xcorr(&vel, &fa, &fb, 80.0);
        assert!((xcorr.dv_peak_kms - 18.0).abs() < 0.05);
        assert!(xcorr.r_max > 0.999);

        let da: Vec<f64> = fa.iter().map(|&f| (1.0 - f).max(0.0)).collect();
        let db: Vec<f64> = fb.iter().map(|&f| (1.0 - f).max(0.0)).collect();
        let n = vel.len();
        let max_lag_pix = 40_isize;
        for (idx, k) in (-max_lag_pix..=max_lag_pix).enumerate() {
            let (sa, sb, len) = if k >= 0 {
                (0usize, k as usize, n - k as usize)
            } else {
                ((-k) as usize, 0usize, n - (-k) as usize)
            };
            let ma: f64 = da[sa..sa + len].iter().sum::<f64>() / (len as f64);
            let mb: f64 = db[sb..sb + len].iter().sum::<f64>() / (len as f64);
            let mut num = 0.0;
            let mut va = 0.0;
            let mut vb = 0.0;
            for j in 0..len {
                let xa = da[sa + j] - ma;
                let xb = db[sb + j] - mb;
                num += xa * xb;
                va += xa * xa;
                vb += xb * xb;
            }
            let r_ref = (num / (va * vb).sqrt()).clamp(-1.0, 1.0);
            let diff = (xcorr.xi[idx] - r_ref).abs();
            assert!(
                diff <= 1e-12,
                "xcorr xi parity mismatch at lag k={k}: got={}, ref={r_ref}, diff={diff}",
                xcorr.xi[idx]
            );
        }
    }

    #[test]
    fn test_compute_kinematics_descending_and_non_monotonic_parity() {
        // Asymmetric double-component profile so v05 and v95 are distinct and asymmetric around 0.
        let v_asc: Vec<f64> = (-200..=200).map(|i| i as f64).collect();
        let f_asc: Vec<f64> = v_asc
            .iter()
            .map(|&v| {
                let tau = 0.8 * (-((v + 35.0) / 14.0).powi(2)).exp()
                    + 0.35 * (-((v - 55.0) / 22.0).powi(2)).exp();
                (-tau).exp()
            })
            .collect();
        let ce_asc: Vec<f64> = v_asc.iter().map(|&v| 0.015 + 0.00002 * v.abs()).collect();

        let v_desc: Vec<f64> = v_asc.iter().copied().rev().collect();
        let f_desc: Vec<f64> = f_asc.iter().copied().rev().collect();
        let ce_desc: Vec<f64> = ce_asc.iter().copied().rev().collect();

        let k_asc = compute_kinematics_with_continuum_err(
            &v_asc,
            &f_asc,
            1031.9261,
            0.1325,
            30.0,
            Some(&ce_asc),
        );
        let k_desc = compute_kinematics_with_continuum_err(
            &v_desc,
            &f_desc,
            1031.9261,
            0.1325,
            30.0,
            Some(&ce_desc),
        );

        assert!(k_asc.v05_kms < k_asc.v95_kms);
        assert!(k_desc.v05_kms < k_desc.v95_kms);
        assert!((k_asc.v05_kms - k_desc.v05_kms).abs() < 1e-11);
        assert!((k_asc.v95_kms - k_desc.v95_kms).abs() < 1e-11);
        assert!((k_asc.dv90_kms - k_desc.dv90_kms).abs() < 1e-11);
        assert!((k_asc.v_centroid_kms - k_desc.v_centroid_kms).abs() < 1e-11);
        assert!((k_asc.ew_ma - k_desc.ew_ma).abs() < 1e-11);
        assert!((k_asc.log_n_aod - k_desc.log_n_aod).abs() < 1e-11);
        assert!((k_asc.log_n_aod_err - k_desc.log_n_aod_err).abs() < 1e-11);

        // Non-monotonic interior permutation must also match ascending exactly.
        let mut v_shuf = v_asc.clone();
        let mut f_shuf = f_asc.clone();
        let mut ce_shuf = ce_asc.clone();
        for i in (10..390).step_by(7) {
            v_shuf.swap(i, i + 3);
            f_shuf.swap(i, i + 3);
            ce_shuf.swap(i, i + 3);
        }
        let k_shuf = compute_kinematics_with_continuum_err(
            &v_shuf,
            &f_shuf,
            1031.9261,
            0.1325,
            30.0,
            Some(&ce_shuf),
        );
        assert!((k_asc.v05_kms - k_shuf.v05_kms).abs() < 1e-11);
        assert!((k_asc.v95_kms - k_shuf.v95_kms).abs() < 1e-11);
        assert!((k_asc.ew_ma - k_shuf.ew_ma).abs() < 1e-11);

        // Windowed kinematics on non-monotonic interior grid with NaN endpoints
        let w_asc = compute_windowed_kinematics(
            &v_asc,
            &f_asc,
            -90.0,
            90.0,
            1031.9261,
            0.1325,
            30.0,
            Some(&ce_asc),
        );
        let mut v_nan = vec![f64::NAN];
        v_nan.extend_from_slice(&v_shuf);
        v_nan.push(f64::NAN);
        let mut f_nan = vec![1.0];
        f_nan.extend_from_slice(&f_shuf);
        f_nan.push(1.0);
        let mut ce_nan = vec![0.0];
        ce_nan.extend_from_slice(&ce_shuf);
        ce_nan.push(0.0);
        let w_shuf = compute_windowed_kinematics(
            &v_nan,
            &f_nan,
            -90.0,
            90.0,
            1031.9261,
            0.1325,
            30.0,
            Some(&ce_nan),
        );
        assert!((w_asc.ew_ma - w_shuf.ew_ma).abs() < 1e-11);
        assert!((w_asc.v05_kms - w_shuf.v05_kms).abs() < 1e-11);
        assert!((w_asc.v95_kms - w_shuf.v95_kms).abs() < 1e-11);
        assert!((w_asc.log_n_aod - w_shuf.log_n_aod).abs() < 1e-11);
    }

    #[test]
    fn test_weak_and_negative_flux_bounded_log_n_aod_err_and_nonnegative_sentinel() {
        // 1. Weak fluctuation near total_tau_dv ~ 1.1e-12 on HI 1216 (N_AOD < 1 cm^-2):
        // must report sentinel log_n_aod == 0.0 (never negative) and zero errors.
        let v: Vec<f64> = (-500..=500).map(|i| i as f64).collect();
        let mut f_tiny = vec![1.0; v.len()];
        f_tiny[500] = 1.0 - 1.1e-12;
        let k_tiny = compute_kinematics(&v, &f_tiny, 1215.6701, 0.4164, 30.0);
        assert!(k_tiny.log_n_aod >= 0.0, "log_n_aod must never be negative: {}", k_tiny.log_n_aod);
        assert_eq!(k_tiny.log_n_aod, 0.0);
        assert_eq!(k_tiny.log_n_aod_err_stat, 0.0);
        assert_eq!(k_tiny.log_n_aod_err, 0.0);

        // 2. Weak noisy absorption (total_tau_dv ~ 1e-4) across 1000 km/s at S/N=30:
        // log_n_aod_err_stat must be capped at MAX_LOG_N_AOD_ERR_DEX (2.0 dex), never >10^3 dex.
        let mut f_weak = vec![1.0; v.len()];
        f_weak[500] = (-1e-4_f64).exp();
        let k_weak = compute_kinematics(&v, &f_weak, 1215.6701, 0.4164, 30.0);
        assert!(k_weak.log_n_aod > 0.0);
        assert!(
            k_weak.log_n_aod_err_stat <= MAX_LOG_N_AOD_ERR_DEX + 1e-12,
            "err_stat blew up: {}",
            k_weak.log_n_aod_err_stat
        );
        assert!(k_weak.log_n_aod_err <= MAX_LOG_N_AOD_ERR_DEX + 1e-12);

        // 3. Negative noisy core pixels (f < 0): must stay finite, saturated, and bounded.
        let mut f_neg = vec![1.0; v.len()];
        f_neg[495..=505].fill(-0.05);
        let k_neg = compute_kinematics(&v, &f_neg, 1215.6701, 0.4164, 20.0);
        assert!(k_neg.saturated);
        assert!(k_neg.ew_ma.is_finite() && k_neg.ew_ma > 0.0);
        assert!(k_neg.log_n_aod.is_finite() && k_neg.log_n_aod > 0.0);
        assert!(k_neg.log_n_aod_err_stat.is_finite() && k_neg.log_n_aod_err_stat <= MAX_LOG_N_AOD_ERR_DEX);
    }

    #[test]
    fn test_azimuthal_profile_zero_column_rays_are_non_detections() {
        // Major axis (0-30 deg): 3 zero-column (-inf) rays + 1 detection (14.5) => fc = 0.25, median = None
        // Minor axis (60-90 deg): 1 zero-column (-inf) ray + 3 detections (14.2, 14.6, 15.0) => fc = 0.75, median = 14.4
        // Also include NaN and +inf which must be dropped.
        let az = vec![10.0, 15.0, 20.0, 25.0, 70.0, 75.0, 80.0, 85.0, 12.0, 78.0];
        let log_n = vec![
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            f64::NEG_INFINITY,
            14.5,
            f64::NEG_INFINITY,
            14.2,
            14.6,
            15.0,
            f64::NAN,
            f64::INFINITY,
        ];
        let prof = compute_azimuthal_profile(&az, &log_n, 13.5, 3);
        assert_eq!(prof.total_rays, 8);
        assert_eq!(prof.major_n_rays, 4);
        assert_eq!(prof.minor_n_rays, 4);
        assert!((prof.major_fc - 0.25).abs() < 1e-12);
        assert!((prof.minor_fc - 0.75).abs() < 1e-12);
        assert_eq!(prof.major_median, None, "major median falls on -inf => censored None");
        assert!(
            prof.minor_median.is_some_and(|m| (m - 14.4).abs() < 1e-12),
            "minor median should be 14.4, got {:?}",
            prof.minor_median
        );
        assert_eq!(prof.delta_log_n, None);
        // Minor has higher columns than major => mann_whitney_z > 0 and finite p-value
        assert!(prof.mann_whitney_z > 0.0 && prof.mann_whitney_z.is_finite());
        assert!(prof.p_value.is_finite() && prof.p_value >= 0.0 && prof.p_value <= 1.0);
    }

    #[test]
    fn test_velocity_xcorr_descending_non_uniform_and_narrow_lag_fwhm() {
        // Non-uniform velocity grid with known +16 km/s shift
        let mut v_nonunif: Vec<f64> = Vec::new();
        let mut v = -200.0_f64;
        let mut step = 1.5_f64;
        while v <= 200.0 {
            v_nonunif.push(v);
            v += step;
            step = if step < 2.5 { 2.8 } else { 1.4 };
        }
        let fa: Vec<f64> = v_nonunif
            .iter()
            .map(|&x| 1.0 - 0.75 * (-(x / 20.0).powi(2)).exp())
            .collect();
        let fb: Vec<f64> = v_nonunif
            .iter()
            .map(|&x| 1.0 - 0.75 * (-((x - 16.0) / 20.0).powi(2)).exp())
            .collect();

        let res_asc = compute_velocity_xcorr(&v_nonunif, &fa, &fb, 100.0);
        assert!((res_asc.dv_peak_kms - 16.0).abs() < 0.6, "dv_peak = {}", res_asc.dv_peak_kms);
        assert!(res_asc.r_max > 0.98);

        // Descending non-uniform grid must match ascending
        let v_desc: Vec<f64> = v_nonunif.iter().copied().rev().collect();
        let fa_desc: Vec<f64> = fa.iter().copied().rev().collect();
        let fb_desc: Vec<f64> = fb.iter().copied().rev().collect();
        let res_desc = compute_velocity_xcorr(&v_desc, &fa_desc, &fb_desc, 100.0);
        assert!((res_asc.dv_peak_kms - res_desc.dv_peak_kms).abs() < 1e-9);
        assert!((res_asc.r_max - res_desc.r_max).abs() < 1e-9);
        assert!((res_asc.fwhm_kms - res_desc.fwhm_kms).abs() < 1e-9);

        // Narrow max_lag_kms where xi never drops below 0.5 * r_max: fwhm_kms must be 0.0 (unresolved),
        // not saturated at 2 * max_lag_kms.
        let v_u: Vec<f64> = (-200..=200).map(|i| i as f64).collect();
        let f_broad: Vec<f64> = v_u
            .iter()
            .map(|&x| 1.0 - 0.7 * (-(x / 60.0).powi(2)).exp())
            .collect();
        let res_narrow = compute_velocity_xcorr(&v_u, &f_broad, &f_broad, 10.0);
        assert_eq!(res_narrow.fwhm_kms, 0.0, "unresolved FWHM must return 0.0, got {}", res_narrow.fwhm_kms);

        // Large-magnitude identical signals must not overflow den_a * den_b to Inf.
        let v_big = [-100.0, -50.0, 0.0, 50.0, 100.0];
        let f_big = [1.0, 0.0, -1.0e100, 0.0, 1.0];
        let res_big = compute_velocity_xcorr(&v_big, &f_big, &f_big, 250.0);
        assert!(res_big.aligned, "identical 1e100-scale signals must align");
        assert!(
            (res_big.r_max - 1.0).abs() < 1e-9,
            "identical 1e100-scale signals must yield r_max ~ 1.0, got {}",
            res_big.r_max
        );
    }

    #[test]
    fn test_r7_kinematics_all_nan_empty_single_constant_and_extreme_flux() {
        // Empty, single-point, mismatched lengths, duplicate velocities
        assert_eq!(compute_kinematics(&[], &[], 1215.6701, 0.4164, 30.0), SpectrumKinematics::default());
        assert_eq!(compute_kinematics(&[0.0], &[0.5], 1215.6701, 0.4164, 30.0), SpectrumKinematics::default());
        assert_eq!(compute_kinematics(&[0.0], &[0.5, 0.2], 1215.6701, 0.4164, 30.0), SpectrumKinematics::default());
        let dup = compute_kinematics(&[5.0, 5.0, 5.0], &[0.02, 0.02, 0.02], 1215.6701, 0.4164, 30.0);
        assert_eq!(dup.ew_ma, 0.0);
        assert_eq!(dup.dv90_kms, 0.0);
        assert_eq!(dup.v_centroid_kms, 0.0);
        assert_eq!(dup.log_n_aod, 0.0);
        assert!(dup.saturated);

        // All-NaN / all-+Inf / all--Inf flux must return exact default (zero fabricated error bars)
        let v = uniform_grid(-50.0, 50.0, 10.0);
        let ce = vec![0.02; v.len()];
        for bad_val in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let bad_flux = vec![bad_val; v.len()];
            let k = compute_kinematics_with_continuum_err(&v, &bad_flux, 1031.9261, 0.1325, 30.0, Some(&ce));
            assert_eq!(k, SpectrumKinematics::default(), "all-{bad_val} flux must return default");
        }

        // Partial NaN/Inf flux preserves exact parity with replacing isolated non-finite samples by 1.0
        let mut f_part = vec![1.0, 0.8, 0.3, 0.8, 1.0];
        let f_ref = f_part.clone();
        f_part[0] = f64::NAN;
        f_part[4] = f64::INFINITY;
        let vp = [-20.0, -10.0, 0.0, 10.0, 20.0];
        assert_eq!(
            compute_kinematics(&vp, &f_part, 1031.9261, 0.1325, 25.0),
            compute_kinematics(&vp, &f_ref, 1031.9261, 0.1325, 25.0)
        );

        // Constant zero, negative, unity, and overshoot flux
        let k_zero = compute_kinematics(&vp, &[0.0; 5], 1031.9261, 0.1325, 25.0);
        assert!(k_zero.saturated);
        assert!(k_zero.ew_ma > 0.0 && k_zero.ew_ma.is_finite());
        assert!((k_zero.dv90_kms - 36.0).abs() < 1e-12);
        assert!((k_zero.v_centroid_kms).abs() < 1e-12);
        assert!(k_zero.log_n_aod > 0.0 && k_zero.log_n_aod.is_finite());

        let k_neg = compute_kinematics(&vp, &[-0.5; 5], 1031.9261, 0.1325, 25.0);
        assert!(k_neg.saturated);
        assert!(k_neg.ew_ma > k_zero.ew_ma && k_neg.ew_ma.is_finite());
        assert_eq!(k_neg.log_n_aod, k_zero.log_n_aod);

        let k_one = compute_kinematics(&vp, &[1.0; 5], 1031.9261, 0.1325, 25.0);
        assert_eq!(k_one.ew_ma, 0.0);
        assert_eq!(k_one.dv90_kms, 0.0);
        assert_eq!(k_one.log_n_aod, 0.0);
        assert!(!k_one.saturated);

        let k_high = compute_kinematics(&vp, &[2.0; 5], 1031.9261, 0.1325, 25.0);
        assert_eq!(k_high.ew_ma, 0.0);
        assert_eq!(k_high.dv90_kms, 0.0);
        assert_eq!(k_high.log_n_aod, 0.0);

        // Zero / negative / non-finite atomic parameters and SNR
        for bad_lam in [0.0, -100.0, f64::NAN, f64::INFINITY] {
            assert_eq!(compute_kinematics(&vp, &[0.5; 5], bad_lam, 0.1325, 25.0), SpectrumKinematics::default());
        }
        for bad_f in [0.0, -0.1, f64::NAN, f64::INFINITY] {
            let kf = compute_kinematics(&vp, &[0.5; 5], 1031.9261, bad_f, 25.0);
            assert_eq!(kf.log_n_aod, 0.0);
            assert_eq!(kf.log_n_aod_err, 0.0);
            assert!(kf.ew_ma > 0.0 && kf.ew_ma.is_finite());
        }
        for bad_snr in [0.0, -5.0, f64::NAN, f64::INFINITY] {
            let ks = compute_kinematics(&vp, &[0.5; 5], 1031.9261, 0.1325, bad_snr);
            assert_eq!(ks.ew_err_stat_ma, 0.0);
            assert_eq!(ks.log_n_aod_err_stat, 0.0);
        }

        // Extreme negative flux and huge finite velocity grid must never leak NaN or Inf
        let k_huge_neg = compute_kinematics_with_continuum_err(
            &[0.0, 10.0],
            &[-f64::MAX, -f64::MAX],
            1031.9261,
            0.1325,
            10.0,
            Some(&[1e308, 1e308]),
        );
        assert!(k_huge_neg.ew_ma.is_finite());
        assert!(k_huge_neg.ew_err_ma.is_finite());
        assert!(k_huge_neg.v_centroid_kms.is_finite());
        assert!(k_huge_neg.log_n_aod.is_finite());
        assert!(k_huge_neg.log_n_aod_err.is_finite());

        let k_huge_v = compute_kinematics_with_continuum_err(
            &[1.0e160, 2.0e160],
            &[0.5, 0.5],
            1031.9261,
            0.1325,
            10.0,
            Some(&[1e200, 1e200]),
        );
        for val in [
            k_huge_v.ew_ma,
            k_huge_v.ew_err_ma,
            k_huge_v.ew_err_stat_ma,
            k_huge_v.ew_err_cont_ma,
            k_huge_v.dv90_kms,
            k_huge_v.v05_kms,
            k_huge_v.v95_kms,
            k_huge_v.v_centroid_kms,
            k_huge_v.log_n_aod,
            k_huge_v.log_n_aod_err,
            k_huge_v.log_n_aod_err_stat,
            k_huge_v.log_n_aod_err_cont,
        ] {
            assert!(val.is_finite(), "non-finite output leaked: {val}");
        }

        // total_tau_dv finite ~1e308 where total_tau_dv * LN_10 overflows to Inf while n_aod stays finite
        let k_tau_ovf = compute_kinematics_with_continuum_err(
            &[0.0, 1.0e307],
            &[0.0, 0.0],
            1.0e16,
            1.0,
            10.0,
            Some(&[1.0, 1.0]),
        );
        assert!(k_tau_ovf.log_n_aod.is_finite() && k_tau_ovf.log_n_aod > 0.0);
        assert_eq!(k_tau_ovf.log_n_aod_err, 0.0);
        assert_eq!(k_tau_ovf.log_n_aod_err_stat, 0.0);
        assert_eq!(k_tau_ovf.log_n_aod_err_cont, 0.0);
    }

    #[test]
    fn test_r7_windowed_kinematics_all_nan_window_and_extreme_edges() {
        // Spectrum with finite data outside [-20, 20] but all-NaN inside [-20, 20]
        let v = [-60.0, -40.0, -20.0, 0.0, 20.0, 40.0, 60.0];
        let f = [0.5, 0.5, f64::NAN, f64::NAN, f64::NAN, 0.5, 0.5];
        let w_nan = compute_windowed_kinematics(&v, &f, -20.0, 20.0, 1031.9261, 0.1325, 25.0, None);
        assert_eq!(w_nan, SpectrumKinematics::default());

        // Sub-pixel window entirely inside an all-NaN segment must also return default
        let w_sub_nan = compute_windowed_kinematics(&v, &f, -15.0, 15.0, 1031.9261, 0.1325, 25.0, None);
        assert_eq!(w_sub_nan, SpectrumKinematics::default());

        // All-NaN spectrum and single-point spectrum
        assert_eq!(
            compute_windowed_kinematics(&v, &[f64::NAN; 7], -50.0, 50.0, 1031.9261, 0.1325, 25.0, None),
            SpectrumKinematics::default()
        );
        assert_eq!(
            compute_windowed_kinematics(&[0.0], &[0.5], -10.0, 10.0, 1031.9261, 0.1325, 25.0, None),
            SpectrumKinematics::default()
        );

        // Extreme opposite-sign velocity bounds overflowing v1 - v0 must stay finite
        let w_ext = compute_windowed_kinematics(
            &[-1.0e308, 1.0e308],
            &[0.5, 0.5],
            -1.0e307,
            1.0e307,
            1031.9261,
            0.1325,
            25.0,
            None,
        );
        assert!(w_ext.ew_ma.is_finite());
        assert!(w_ext.v_centroid_kms.is_finite());
        assert!(w_ext.log_n_aod.is_finite());
    }

    #[test]
    fn test_r7_legendre_continuum_empty_single_constant_zero_negative_all_nan() {
        // Empty
        let empty = fit_legendre_continuum(&[], &[], &[], &[], 2, 3.0, 5);
        assert_eq!(empty.n_anchor_pixels, 0);
        assert!(empty.continuum_curve.is_empty());

        // Single-point with and without formal error
        let s_err = fit_legendre_continuum(&[0.0], &[2.5], &[0.1], &[], 3, 3.0, 5);
        assert_eq!(s_err.degree, 0);
        assert_eq!(s_err.n_anchor_pixels, 1);
        assert!((s_err.continuum_curve[0] - 2.5).abs() < 1e-12);
        assert!((s_err.continuum_err[0] - 0.1).abs() < 1e-12);
        assert!((s_err.normalized_flux[0] - 1.0).abs() < 1e-12);

        let s_noerr = fit_legendre_continuum(&[0.0], &[2.5], &[], &[], 2, 3.0, 5);
        assert!((s_noerr.continuum_curve[0] - 2.5).abs() < 1e-12);
        assert!(s_noerr.continuum_err[0] < 1e-14);

        // All-NaN / all-Inf flux
        let v = uniform_grid(-50.0, 50.0, 10.0);
        for bad in [f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
            let f_bad = vec![bad; v.len()];
            let res = fit_legendre_continuum(&v, &f_bad, &[], &[], 1, 3.0, 5);
            assert_eq!(res.n_anchor_pixels, 0);
            assert!(res.continuum_curve.iter().all(|&x| x == 1.0));
            assert!(res.normalized_flux.iter().all(|&x| x == 1.0));
        }

        // Zero continuum flux -> no division by zero
        let f_zero = vec![0.0; v.len()];
        let r_zero = fit_legendre_continuum(&v, &f_zero, &vec![0.05; v.len()], &[], 1, 3.0, 5);
        assert!(r_zero.continuum_curve.iter().all(|x| x.is_finite() && x.abs() < 1e-12));
        assert!(r_zero.normalized_flux.iter().all(|&x| x == 1.0));
        assert!(r_zero.continuum_rel_err.iter().all(|&x| x == 0.0));
        assert!(r_zero.reduced_chi2.is_finite());

        // Negative continuum flux -> exact negative fit and finite normalized output
        let f_neg: Vec<f64> = v.iter().map(|&vi| -2.0 - 0.001 * vi).collect();
        let r_neg = fit_legendre_continuum(&v, &f_neg, &vec![0.05; v.len()], &[], 1, 3.0, 5);
        for i in 0..v.len() {
            assert!((r_neg.continuum_curve[i] - f_neg[i]).abs() < 1e-9);
            assert!((r_neg.normalized_flux[i] - 1.0).abs() < 1e-9);
            assert!(r_neg.normalized_err[i].is_finite() && r_neg.normalized_err[i] > 0.0);
            assert!(r_neg.continuum_rel_err[i].is_finite() && r_neg.continuum_rel_err[i] >= 0.0);
        }

        // Extreme flux overflowing normal equations b_in and residual variance s2
        let f_huge = vec![1.0e295; v.len()];
        let r_huge_err = fit_legendre_continuum(&v, &f_huge, &vec![1.0e-12; v.len()], &[], 2, 3.0, 3);
        assert!(r_huge_err.coeffs.iter().all(|x| x.is_finite()));
        assert!(r_huge_err.continuum_curve.iter().all(|x| x.is_finite()));
        assert!(r_huge_err.continuum_err.iter().all(|x| x.is_finite()));
        assert!(r_huge_err.continuum_rel_err.iter().all(|x| x.is_finite()));
        assert!(r_huge_err.normalized_flux.iter().all(|x| x.is_finite()));
        assert!(r_huge_err.normalized_err.iter().all(|x| x.is_finite()));
        assert!(r_huge_err.reduced_chi2.is_finite());

        let r_huge_noerr = fit_legendre_continuum(&v, &f_huge, &[], &[], 2, 3.0, 3);
        assert!(r_huge_noerr.continuum_err.iter().all(|x| x.is_finite()));
        assert!(r_huge_noerr.reduced_chi2.is_finite());
    }

    #[test]
    fn test_r7_velocity_xcorr_empty_single_constant_nan_and_overflow_scale() {
        assert_eq!(compute_velocity_xcorr(&[], &[], &[], 100.0), VelocityXcorrResult::default());
        assert_eq!(compute_velocity_xcorr(&[0.0], &[0.5], &[0.5], 100.0), VelocityXcorrResult::default());
        assert_eq!(compute_velocity_xcorr(&[0.0, 10.0], &[0.5, 0.2], &[0.5, 0.2], 100.0), VelocityXcorrResult::default());

        let v = [-100.0, -50.0, 0.0, 50.0, 100.0];
        // Duplicate velocities -> span == 0 => default
        assert_eq!(compute_velocity_xcorr(&[1.0; 5], &[0.5; 5], &[0.2; 5], 100.0), VelocityXcorrResult::default());

        // All-NaN / constant zero / constant negative / constant unity
        for f in [
            [f64::NAN; 5],
            [f64::INFINITY; 5],
            [0.0; 5],
            [-1.0; 5],
            [1.0; 5],
        ] {
            let res = compute_velocity_xcorr(&v, &f, &f, 100.0);
            assert_eq!(res.r_max, 0.0);
            assert_eq!(res.fwhm_kms, 0.0);
            assert!(!res.aligned);
            assert!(res.xi.iter().all(|&x| x == 0.0));
        }

        // Extreme magnitude (> 1e154) signals must rescale safely without NaN/Inf overflow
        for scale in [1.0e200_f64, 1.0e308_f64] {
            let f_big = [1.0, 0.0, -scale, 0.0, 1.0];
            let res = compute_velocity_xcorr(&v, &f_big, &f_big, 250.0);
            assert!(res.aligned, "scale {scale:e} should align");
            assert!((res.r_max - 1.0).abs() < 1e-9, "scale {scale:e}: r_max={}", res.r_max);
            assert!(res.dv_peak_kms.is_finite() && res.dv_peak_kms.abs() < 1e-9);
            assert!(res.fwhm_kms.is_finite() && res.fwhm_kms >= 0.0);
            assert!(res.xi.iter().all(|x| x.is_finite()));
        }

        // Small relative variation at > 1e100 magnitude must preserve correlation (not trigger unscaled 1e-12 guard)
        for (base, peak) in [
            (-1.0e101_f64, -1.00000001e101_f64),
            (-1.0e200_f64, -1.00000001e200_f64),
            (-1.0e308_f64, -1.00000001e308_f64),
        ] {
            let f_small_rel = [base, base, peak, base, base];
            let res = compute_velocity_xcorr(&v, &f_small_rel, &f_small_rel, 250.0);
            assert!(res.aligned, "base {base:e} should align");
            assert!((res.r_max - 1.0).abs() < 1e-9, "base {base:e}: r_max={}", res.r_max);
            assert!(res.dv_peak_kms.is_finite() && res.dv_peak_kms.abs() < 1e-9);

            // Mixed scaling: extreme-magnitude flux_a paired with normal-magnitude flux_b
            let f_norm = [1.0, 1.0, 0.5, 1.0, 1.0];
            let res_mixed = compute_velocity_xcorr(&v, &f_small_rel, &f_norm, 250.0);
            assert!(res_mixed.aligned, "mixed scale {base:e} should align");
            assert!((res_mixed.r_max - 1.0).abs() < 1e-9, "mixed r_max={}", res_mixed.r_max);
        }

        // Constant extreme-magnitude signal (and constant sub-window) must remain flat/zero
        let v50: Vec<f64> = (0..50).map(|i| -250.0 + (i as f64) * 10.0).collect();
        let f_const_big = vec![-1.0e200_f64; 50];
        let res_const_big = compute_velocity_xcorr(&v50, &f_const_big, &f_const_big, 250.0);
        assert!(!res_const_big.aligned);
        assert_eq!(res_const_big.r_max, 0.0);
        assert!(res_const_big.xi.iter().all(|&x| x == 0.0));

        let mut f_sub_a = vec![-1.0e200_f64; 50];
        f_sub_a[0] = 1.0;
        let mut f_sub_b = vec![-1.0e200_f64; 50];
        f_sub_b[49] = 1.0;
        let res_sub = compute_velocity_xcorr(&v50, &f_sub_a, &f_sub_b, 250.0);
        // Lag k = -1 pairs f_sub_a[1..50] with f_sub_b[0..49] (both constant -1e200) -> must be 0.0
        let k_neg1_idx = res_sub
            .lags_kms
            .iter()
            .position(|&lag| (lag + 10.0).abs() < 1e-6)
            .expect("lag -10 km/s present");
        assert_eq!(res_sub.xi[k_neg1_idx], 0.0);
    }

    #[test]
    fn test_r7_radial_ensemble_azimuthal_cog_and_thermal_edge_cases() {
        // Empty, single-point, all-NaN/+Inf, and all-zero-column (-Inf) radial ensembles
        let empty = compute_radial_ensemble_stats("h", "OVI", &[], &[0.0, 100.0], 13.5);
        assert_eq!(empty.total_rays, 0);
        assert_eq!(empty.overall_median_log_n, None);
        assert_eq!(empty.overall_covering_fraction, 0.0);

        let all_bad = compute_radial_ensemble_stats(
            "h",
            "OVI",
            &[
                EnsembleSightlineSample { b_kpc: 10.0, log_n: f64::NAN },
                EnsembleSightlineSample { b_kpc: 20.0, log_n: f64::INFINITY },
                EnsembleSightlineSample { b_kpc: f64::NAN, log_n: 14.0 },
                EnsembleSightlineSample { b_kpc: -5.0, log_n: 14.0 },
            ],
            &[0.0, 100.0],
            13.5,
        );
        assert_eq!(all_bad.total_rays, 0);

        let all_zero = compute_radial_ensemble_stats(
            "h",
            "OVI",
            &[EnsembleSightlineSample { b_kpc: 10.0, log_n: f64::NEG_INFINITY }],
            &[0.0, 100.0],
            f64::NAN,
        );
        assert_eq!(all_zero.total_rays, 1);
        assert_eq!(all_zero.total_detected, 0);
        assert_eq!(all_zero.log_n_threshold, 0.0);
        assert_eq!(all_zero.overall_median_log_n, None);
        let json = serde_json::to_string(&all_zero).expect("serialize RadialEnsembleStats");
        let _: RadialEnsembleStats = serde_json::from_str(&json).expect("deserialize");

        let huge_b = compute_radial_ensemble_stats(
            "h",
            "OVI",
            &[EnsembleSightlineSample { b_kpc: f64::MAX, log_n: 14.0 }],
            &[],
            13.5,
        );
        assert!(huge_b.bins.iter().all(|b| b.b_min_kpc.is_finite() && b.b_max_kpc.is_finite()));
        assert_eq!(huge_b.total_rays, 1);

        // Wilson CI boundaries including k > n
        assert_eq!(wilson_ci68(0, 0), (0.0, 0.0));
        let (lo, hi) = wilson_ci68(5, 3);
        assert!(lo >= 0.0 && lo <= hi && hi == 1.0);

        // Azimuthal profile: single-point, all--Inf, non-finite threshold and azimuth
        let az_single = compute_azimuthal_profile(&[15.0], &[14.2], f64::NAN, 3);
        assert_eq!(az_single.total_rays, 1);
        assert_eq!(az_single.threshold, 0.0);
        assert_eq!(az_single.major_median, Some(14.2));
        assert_eq!(az_single.minor_median, None);
        assert_eq!(az_single.p_value, 1.0);

        let az_inf = compute_azimuthal_profile(
            &[10.0, 80.0, f64::NAN],
            &[f64::NEG_INFINITY, f64::NEG_INFINITY, 14.0],
            13.5,
            3,
        );
        assert_eq!(az_inf.total_rays, 2);
        assert_eq!(az_inf.major_median, None);
        assert_eq!(az_inf.minor_median, None);
        assert_eq!(az_inf.delta_log_n, None);
        assert_eq!(az_inf.p_value, 1.0);

        // CoG and thermal decomposition degenerate / extreme inputs
        assert_eq!(curve_of_growth_ew_ma(f64::NAN, 20.0, 1215.67, 0.4164, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(14.0, 0.0, 1215.67, 0.4164, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(14.0, -5.0, 1215.67, 0.4164, 6.265e8), 0.0);
        assert_eq!(curve_of_growth_ew_ma(-400.0, 20.0, 1215.67, 0.4164, 6.265e8), 0.0);
        let ew_tiny = curve_of_growth_ew_ma(-300.0, 20.0, 1215.67, 0.4164, 6.265e8);
        assert!(ew_tiny.is_finite() && ew_tiny >= 0.0);
        assert!(curve_of_growth_ew_ma(300.0, 20.0, 1215.67, 0.4164, 6.265e8).is_finite());

        for (bl, ml, bh, mh) in [
            (0.0, 1.0, 10.0, 12.0),
            (f64::NAN, 1.0, 10.0, 12.0),
            (20.0, 12.0, 10.0, 12.0),
            (10.0, 1.0, 15.0, 12.0),
        ] {
            let d = decompose_thermal_turbulent(bl, 1.0, ml, bh, 1.0, mh);
            assert_eq!(d.regime, ThermalRegime::MultiphaseUnresolved);
            assert_eq!(d.temperature_k, None);
        }
    }
}
