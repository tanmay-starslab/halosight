//! Observational Absorption-Line Kinematics & Apparent Optical Depth (AOD) Engine.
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
//! - Line saturation indicator (`min F < 0.05`).

use serde::{Deserialize, Serialize};

/// Exact speed of light in vacuum [km/s].
pub const C_KMS: f64 = 299_792.458;

/// Savage & Sembach (1991) apparent optical depth conversion constant:
/// $m_e c / (\pi e^2) \times 10^{13} = 3.76846 \times 10^{14}\;\mathrm{cm}^{-2}\,(\mathrm{km\,s^{-1}}\,\text{\AA})^{-1}$.
pub const AOD_CONST: f64 = 3.76846e14;

/// Minimum normalized flux floor used when computing apparent optical depth $\tau_a = -\ln F$.
const FLUX_TAU_FLOOR: f64 = 1e-4;

/// Normalized flux threshold below which a transition is flagged as saturated.
const SATURATION_FLUX_THRESHOLD: f64 = 0.05;

/// Observational absorption-line kinematics and AOD summary for a single transition.
#[derive(Debug, Clone, PartialEq, Serialize, Deserialize)]
pub struct SpectrumKinematics {
    /// Rest-frame equivalent width $W_r$ [mÅ].
    pub ew_ma: f64,
    /// $1\sigma$ uncertainty on rest-frame equivalent width $\sigma(W_r)$ [mÅ].
    pub ew_err_ma: f64,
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
    /// `true` if any pixel in the spectrum drops below normalized flux `0.05`.
    pub saturated: bool,
}

impl Default for SpectrumKinematics {
    fn default() -> Self {
        Self {
            ew_ma: 0.0,
            ew_err_ma: 0.0,
            dv90_kms: 0.0,
            v05_kms: 0.0,
            v95_kms: 0.0,
            v_centroid_kms: 0.0,
            log_n_aod: 0.0,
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
pub fn compute_kinematics(
    v_kms: &[f64],
    flux: &[f64],
    lambda0_a: f64,
    f_osc: f64,
    snr: f64,
) -> SpectrumKinematics {
    let n = v_kms.len().min(flux.len());
    if n < 2 || !lambda0_a.is_finite() || lambda0_a <= 0.0 {
        return SpectrumKinematics::default();
    }

    // Trapezoidal quadrature pixel widths w_i [km/s] supporting arbitrary monotonic grids:
    // sum_i g_i * w_i == composite trapezoidal integral of g(v) dv.
    let mut weights = vec![0.0_f64; n];
    weights[0] = 0.5 * (v_kms[1] - v_kms[0]).abs();
    weights[n - 1] = 0.5 * (v_kms[n - 1] - v_kms[n - 2]).abs();
    for i in 1..(n - 1) {
        weights[i] = 0.5 * ((v_kms[i + 1] - v_kms[i]).abs() + (v_kms[i] - v_kms[i - 1]).abs());
    }

    // Saturation check, rest-frame EW integral, and EW uncertainty quadrature
    let mut saturated = false;
    let mut ew_dv_integral = 0.0_f64;
    let mut sum_w2 = 0.0_f64;
    let mut tau_a = Vec::with_capacity(n);

    for i in 0..n {
        let f_raw = flux[i];
        let f = if f_raw.is_finite() { f_raw } else { 1.0 };
        if f < SATURATION_FLUX_THRESHOLD {
            saturated = true;
        }
        let w = weights[i];
        ew_dv_integral += (1.0 - f) * w;
        sum_w2 += w * w;

        // Apparent optical depth tau_a(v) = -ln(F(v)), non-negative for continuum F >= 1
        let t = if f >= 1.0 {
            0.0
        } else {
            -(f.max(FLUX_TAU_FLOOR)).ln()
        };
        tau_a.push(t);
    }

    // Rest-frame equivalent width W_r [mÅ] = 1000 * (lambda_0 / c) * integral (1 - F) dv
    let vel_to_ma = 1000.0 * (lambda0_a / C_KMS);
    let ew_ma = (ew_dv_integral * vel_to_ma).max(0.0);

    // 1-sigma equivalent width error [mÅ] assuming per-pixel continuum noise sigma_F = 1 / SNR
    let ew_err_ma = if snr.is_finite() && snr > 0.0 {
        vel_to_ma * sum_w2.sqrt() / snr
    } else {
        0.0
    };

    // Integrated apparent optical depth and optical-depth-weighted velocity centroid
    let mut total_tau_dv = 0.0_f64;
    let mut weighted_v_sum = 0.0_f64;
    for i in 0..n {
        let tdv = tau_a[i] * weights[i];
        total_tau_dv += tdv;
        weighted_v_sum += v_kms[i] * tdv;
    }

    if total_tau_dv <= 1e-12 {
        return SpectrumKinematics {
            ew_ma,
            ew_err_ma,
            dv90_kms: 0.0,
            v05_kms: 0.0,
            v95_kms: 0.0,
            v_centroid_kms: 0.0,
            log_n_aod: 0.0,
            saturated,
        };
    }

    let v_centroid_kms = weighted_v_sum / total_tau_dv;

    // Apparent optical depth column density N_AOD [cm^-2]
    let log_n_aod = if f_osc.is_finite() && f_osc > 0.0 {
        let n_aod = (AOD_CONST / (f_osc * lambda0_a)) * total_tau_dv;
        if n_aod > 0.0 && n_aod.is_finite() {
            n_aod.log10()
        } else {
            0.0
        }
    } else {
        0.0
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
        ew_ma,
        ew_err_ma,
        dv90_kms,
        v05_kms,
        v95_kms,
        v_centroid_kms,
        log_n_aod,
        saturated,
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::f64::consts::{PI, SQRT_2};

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
}
