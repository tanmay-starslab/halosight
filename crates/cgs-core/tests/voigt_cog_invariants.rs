//! Wave 167C: `cgs-core` Voigt Profile Normalization, DLA Curve-of-Growth,
//! O VI Doublet Ratio, and Degenerate-Input Physics Invariants.
//!
//! Verifies:
//! 1. Exact Voigt profile normalization $\int_{-\infty}^{\infty} H(a, u)\,du = \sqrt{\pi}$
//!    across $a \in [10^{-5}, 10^{1}]$, symmetry, positivity, and scalar/batch4/slice parity.
//! 2. Exact Curve-of-Growth scaling across all three physical regimes for H I Ly$\alpha$
//!    (`1215.6701 Å`):
//!    - Linear / optically thin ($\log N = 11.0\text{--}12.0$): $W_\lambda \propto N$.
//!    - Flat / saturated ($\log N = 15.0\text{--}16.0$): $W_\lambda \propto b\sqrt{\ln\tau_0 + \gamma_E}$.
//!    - Damped Lyman-alpha (DLA, $\log N_{\mathrm{HI}} = 20.3\text{--}22.0$):
//!      $W_\lambda \propto \sqrt{N\Gamma}$, independent of Doppler $b$.
//!      Cross-checked between both `kinematics::curve_of_growth_ew_ma` and
//!      `voigt::synthesize_ion_spectrum` (scalar and SIMD paths).
//! 3. O VI (`1031.9261 / 1037.6167 Å`) doublet equivalent-width ratio transitioning
//!    monotonically from 2:1 in the optically thin limit toward 1:1 in the optically thick
//!    flat regime, verified in both `curve_of_growth_ew_ma` and
//!    `voigt_fit::evaluate_voigt_transition_flux`.
//! 4. Strict non-negativity of $\tau$, flux bounds $[0, 1]$, and graceful finite handling
//!    of extreme / degenerate inputs (zero column, huge/overflowing column, tiny/zero/NaN
//!    Doppler $b$, and non-finite atomic/component parameters).

use cgs_core::ionization::{IonId, NUM_IONS};
use cgs_core::kinematics::{compute_kinematics, curve_of_growth_ew_ma, C_KMS};
use cgs_core::raycast::RayCellSample;
use cgs_core::voigt::{
    faddeeva_voigt_h, synthesize_ion_spectrum, synthesize_ion_spectrum_scalar,
    voigt_profile_batch4, voigt_profile_scalar, voigt_profile_slice, SynthesisConfig, AMU_G,
    SQRT_PI_E2_OVER_MEC,
};
use cgs_core::voigt_fit::{
    evaluate_voigt_transition_flux, evaluate_voigt_transition_flux_with_lsf_at_z, lookup_line,
};
use std::f64::consts::PI;

const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const C_CMS: f64 = 2.997_924_58e10;
const K_B_ERG: f64 = 1.380_649e-16;

fn assert_rel_close(label: &str, got: f64, expected: f64, rel_tol: f64) {
    assert!(
        got.is_finite() && expected.is_finite(),
        "{label}: non-finite values got={got}, expected={expected}"
    );
    let denom = expected.abs().max(1e-300);
    let rel = (got - expected).abs() / denom;
    assert!(
        rel <= rel_tol,
        "{label}: got={got:.12e}, expected={expected:.12e}, rel_err={rel:.3e} > tol={rel_tol:.3e}"
    );
}

fn single_cell(ion: IonId, n_col_cm2: f64, temp_k: f64, v_los_kms: f64) -> RayCellSample {
    let dl_kpc = 1.0_f64;
    let n_ion = n_col_cm2 / (dl_kpc * KPC_TO_CM);
    let mut ion_densities = [0.0_f64; NUM_IONS];
    ion_densities[ion.index()] = n_ion;
    RayCellSample {
        s_kpc: 0.0,
        dl_kpc,
        v_los_kms,
        nh_cm3: n_ion.max(1e-8),
        temp_k,
        z_zsun: 1.0,
        cell_index: 0,
        ion_densities,
    }
}

fn noiseless_cfg(v_half_kms: f64, num_pixels: usize, b_turb_kms: f64) -> SynthesisConfig {
    SynthesisConfig {
        v_min_kms: -v_half_kms,
        v_max_kms: v_half_kms,
        num_pixels,
        b_turb_kms,
        resolving_power: None,
        resolving_power_euv: None,
        resolving_power_xray: None,
        lsf: None,
        redshift: 0.0,
        snr: None,
        noise_seed: 0,
        run_voigt_fit: false,
    }
}

/// Integrate $\int_{-\infty}^{+\infty} H(a, u)\,du = 2 \int_0^{\pi/2} H(a, s\tan\theta)\frac{s}{\cos^2\theta}\,d\theta$
/// using composite 8-point Gauss-Legendre quadrature with scale $s = \max(1, a)$.
fn integrate_voigt_h(a: f64) -> f64 {
    const GL8_X: [f64; 8] = [
        -0.960_289_856_497_536_3,
        -0.796_666_477_413_626_7,
        -0.525_532_409_916_329,
        -0.183_434_642_495_649_8,
        0.183_434_642_495_649_8,
        0.525_532_409_916_329,
        0.796_666_477_413_626_7,
        0.960_289_856_497_536_3,
    ];
    const GL8_W: [f64; 8] = [
        0.101_228_536_290_376_26,
        0.222_381_034_453_374_48,
        0.313_706_645_877_887_3,
        0.362_683_783_378_362,
        0.362_683_783_378_362,
        0.313_706_645_877_887_3,
        0.222_381_034_453_374_48,
        0.101_228_536_290_376_26,
    ];

    let scale = a.max(1.0);
    let n_panels = 256usize;
    let dtheta = (0.5 * PI) / (n_panels as f64);
    let mut half_sum = 0.0_f64;
    for p in 0..n_panels {
        let t0 = (p as f64) * dtheta;
        let mid = t0 + 0.5 * dtheta;
        let half = 0.5 * dtheta;
        let mut panel = 0.0_f64;
        for (&xi, &wi) in GL8_X.iter().zip(GL8_W.iter()) {
            let theta = mid + half * xi;
            let cos_t = theta.cos();
            let u = scale * theta.tan();
            panel += wi * faddeeva_voigt_h(a, u) * (scale / (cos_t * cos_t));
        }
        half_sum += half * panel;
    }
    2.0 * half_sum
}

#[test]
fn voigt_normalization_positivity_and_simd_parity_across_damping_range() {
    let sqrt_pi = PI.sqrt();
    let damping_grid = [1e-5, 1e-4, 1e-3, 1e-2, 1e-1, 1.0, 10.0];
    let probe_us = [-100.0, -10.5, -2.0, -0.3, 0.0, 0.3, 2.0, 10.5, 100.0, 1e4];

    for &a in &damping_grid {
        let area = integrate_voigt_h(a);
        assert_rel_close(
            &format!("int H(a={a:.0e}, u) du == sqrt(pi)"),
            area,
            sqrt_pi,
            1e-11,
        );

        let mut slice_out = vec![0.0_f64; probe_us.len()];
        voigt_profile_slice(&probe_us, a, &mut slice_out);
        for (i, &u) in probe_us.iter().enumerate() {
            let h = faddeeva_voigt_h(a, u);
            let h_neg = faddeeva_voigt_h(a, -u);
            let h_sc = voigt_profile_scalar(u, a);
            assert!(h.is_finite() && h >= 0.0, "H({a}, {u}) = {h}");
            assert_eq!(h.to_bits(), h_neg.to_bits(), "even symmetry at a={a}, u={u}");
            assert_eq!(h.to_bits(), h_sc.to_bits(), "scalar wrapper parity");
            assert!(
                (h - slice_out[i]).abs() <= 1e-12 * h.max(1.0),
                "slice parity mismatch at a={a}, u={u}: {h} vs {}",
                slice_out[i]
            );
        }

        let b4 = voigt_profile_batch4([0.0, 1.5, 9.99, 10.01], a);
        for (&u, &val) in [0.0, 1.5, 9.99, 10.01].iter().zip(b4.iter()) {
            let href = faddeeva_voigt_h(a, u);
            assert!(
                (href - val).abs() <= 1e-12 * href.max(1.0),
                "batch4 parity mismatch at a={a}, u={u}: {href} vs {val}"
            );
        }
    }
}

#[test]
fn hi_lya_curve_of_growth_linear_flat_and_dla_damping_wings() {
    let ion = IonId::HI;
    let spec = ion.spec();
    let lam_a = spec.lambda_a;
    let lam_cm = lam_a * 1e-8;
    let f_osc = spec.f_osc;
    let gamma_s = spec.gamma_s;
    let e2_over_mec = SQRT_PI_E2_OVER_MEC / PI.sqrt();

    // Analytical prefactors (in Angstroms and milli-Angstroms):
    // Linear: W_lin [A] = (pi e^2 / (m_e c^2)) * N * f * lambda_cm * lambda_A
    let lin_coeff_a = (PI.sqrt() * SQRT_PI_E2_OVER_MEC / C_CMS) * f_osc * lam_cm * lam_a;
    // Damped: W_damp [A] = (lambda_cm * lambda_A / c) * sqrt((e^2 / (m_e c)) * N * f * Gamma)
    let damp_coeff_a = (lam_cm * lam_a / C_CMS) * (e2_over_mec * f_osc * gamma_s).sqrt();

    // Choose T so pure thermal b = 20 km/s (with b_turb = 0).
    let b_kms = 20.0_f64;
    let b_cms = b_kms * 1e5;
    let temp_k = (b_cms * b_cms) * (spec.mass_amu * AMU_G) / (2.0 * K_B_ERG);

    // 1. Linear / Optically Thin regime (log N = 11.0 .. 12.0)
    let ew_cog_11 = curve_of_growth_ew_ma(11.0, b_kms, lam_a, f_osc, gamma_s) * 1e-3;
    let ew_cog_12 = curve_of_growth_ew_ma(12.0, b_kms, lam_a, f_osc, gamma_s) * 1e-3;
    assert_rel_close("CoG linear HI logN=11", ew_cog_11, lin_coeff_a * 1e11, 5e-3);
    assert_rel_close("CoG linear HI logN=12", ew_cog_12, lin_coeff_a * 1e12, 2e-2);
    let slope_lin_cog = (ew_cog_12 / ew_cog_11).ln() / 10.0_f64.ln();
    assert!(
        (slope_lin_cog - 1.0).abs() < 0.02,
        "Linear CoG slope={slope_lin_cog:.4}, expected ~1.0"
    );

    let spec_11 = synthesize_ion_spectrum(
        ion,
        &[single_cell(ion, 1e11, temp_k, 0.0)],
        &noiseless_cfg(400.0, 2001, 0.0),
    );
    let spec_11_scalar = synthesize_ion_spectrum_scalar(
        ion,
        &[single_cell(ion, 1e11, temp_k, 0.0)],
        &noiseless_cfg(400.0, 2001, 0.0),
    );
    assert_rel_close("Synth linear HI logN=11 vs CoG", spec_11.ew_angstrom, ew_cog_11, 5e-3);
    assert_rel_close(
        "Synth linear SIMD vs scalar",
        spec_11.ew_angstrom,
        spec_11_scalar.ew_angstrom,
        1e-11,
    );

    // 2. Flat / Saturated regime (log N = 15.0 .. 16.0): W ~ (2 b lambda / c) sqrt(ln(tau_0) + gamma_E)
    let ew_cog_15 = curve_of_growth_ew_ma(15.0, b_kms, lam_a, f_osc, gamma_s) * 1e-3;
    let ew_cog_16 = curve_of_growth_ew_ma(16.0, b_kms, lam_a, f_osc, gamma_s) * 1e-3;
    let tau0_15 = SQRT_PI_E2_OVER_MEC * f_osc * lam_cm * 1e15 / b_cms;
    let flat_asymp_15 =
        (2.0 * b_kms * lam_a / C_KMS) * (tau0_15.ln() + std::f64::consts::EULER_GAMMA).sqrt();
    assert_rel_close("CoG flat HI logN=15", ew_cog_15, flat_asymp_15, 2e-2);
    let slope_flat_cog = (ew_cog_16 / ew_cog_15).ln() / 10.0_f64.ln();
    assert!(
        slope_flat_cog > 0.01 && slope_flat_cog < 0.15,
        "Flat CoG slope={slope_flat_cog:.4}, expected 0.01..0.15"
    );

    // Linear scaling with b at fixed tau_0 (doubling both b and N)
    let ew_cog_15_2b =
        curve_of_growth_ew_ma(15.0 + 2.0_f64.log10(), 2.0 * b_kms, lam_a, f_osc, gamma_s) * 1e-3;
    assert_rel_close("Flat CoG W proportional to b", ew_cog_15_2b / ew_cog_15, 2.0, 5e-3);

    let spec_15 = synthesize_ion_spectrum(
        ion,
        &[single_cell(ion, 1e15, temp_k, 0.0)],
        &noiseless_cfg(600.0, 3001, 0.0),
    );
    assert_rel_close("Synth flat HI logN=15 vs CoG", spec_15.ew_angstrom, ew_cog_15, 5e-3);

    // 3. Damped Lyman-alpha (DLA) regime: log N_HI in [20.3, 21.0, 22.0]
    let dla_log_ns = [20.3_f64, 21.0, 22.0];
    let mut dla_ews_cog = Vec::new();
    for &log_n in &dla_log_ns {
        let n_col = 10.0_f64.powf(log_n);
        let ew_expected = damp_coeff_a * n_col.sqrt();
        let ew_cog = curve_of_growth_ew_ma(log_n, b_kms, lam_a, f_osc, gamma_s) * 1e-3;
        assert_rel_close(
            &format!("CoG DLA HI logN={log_n:.1} vs sqrt(N*Gamma)"),
            ew_cog,
            ew_expected,
            5e-3,
        );
        dla_ews_cog.push(ew_cog);

        // DLA damping-wing EW must be independent of Doppler b across b = 5, 20, 60 km/s
        for &b_alt in &[5.0_f64, 60.0] {
            let ew_alt = curve_of_growth_ew_ma(log_n, b_alt, lam_a, f_osc, gamma_s) * 1e-3;
            assert_rel_close(
                &format!("CoG DLA logN={log_n:.1} b-independence (b={b_alt})"),
                ew_alt,
                ew_cog,
                5e-3,
            );
        }
    }

    // Exact square-root scaling: d(ln W) / d(ln N) = 0.5 between logN=20.3 and logN=22.0
    let dln_w = (dla_ews_cog[2] / dla_ews_cog[0]).ln();
    let dln_n = (22.0 - 20.3) * 10.0_f64.ln();
    let slope_dla = dln_w / dln_n;
    assert!(
        (slope_dla - 0.5).abs() < 2e-3,
        "DLA CoG slope={slope_dla:.6}, expected 0.500"
    );

    // Verify DLA synthesis in `synthesize_ion_spectrum` (with exact far-wing tail outside
    // the +/-10,000 km/s SynthesisConfig window) at log N = 20.3 and log N = 22.0.
    let v_half_dla = 10_000.0_f64;
    let dla_tail_a = |n_col: f64| -> f64 {
        let c_wing_kms2 =
            (e2_over_mec * n_col * f_osc * gamma_s * lam_cm * lam_cm) / (4.0 * PI * 1.0e10);
        // Integrate 1 - exp(-c_wing / v^2) from v = V to infinity via 16-panel GL8 on t = V / v in (0, 1]
        // Exact substitution: v = V / t, dv = -V / t^2 dt => int_V^inf (1 - exp(-c/v^2)) dv
        // = V * int_0^1 (1 - exp(-(c/V^2) t^2)) / t^2 dt.
        let alpha = c_wing_kms2 / (v_half_dla * v_half_dla);
        const GL8_X: [f64; 8] = [
            -0.960_289_856_497_536_3,
            -0.796_666_477_413_626_7,
            -0.525_532_409_916_329,
            -0.183_434_642_495_649_8,
            0.183_434_642_495_649_8,
            0.525_532_409_916_329,
            0.796_666_477_413_626_7,
            0.960_289_856_497_536_3,
        ];
        const GL8_W: [f64; 8] = [
            0.101_228_536_290_376_26,
            0.222_381_034_453_374_48,
            0.313_706_645_877_887_3,
            0.362_683_783_378_362,
            0.362_683_783_378_362,
            0.313_706_645_877_887_3,
            0.222_381_034_453_374_48,
            0.101_228_536_290_376_26,
        ];
        let panels = 16usize;
        let dt = 1.0 / (panels as f64);
        let mut integral = 0.0_f64;
        for p in 0..panels {
            let mid = (p as f64 + 0.5) * dt;
            let half = 0.5 * dt;
            for (&xi, &wi) in GL8_X.iter().zip(GL8_W.iter()) {
                let t = mid + half * xi;
                let t2 = t * t;
                let val = -((-alpha * t2).exp_m1()) / t2;
                integral += half * wi * val;
            }
        }
        2.0 * (lam_a / C_KMS) * (v_half_dla * integral)
    };

    for &log_n in &[20.3_f64, 22.0] {
        let n_col = 10.0_f64.powf(log_n);
        let sp = synthesize_ion_spectrum(
            ion,
            &[single_cell(ion, n_col, temp_k, 0.0)],
            &noiseless_cfg(v_half_dla, 8001, 0.0),
        );
        // Strict non-negativity of tau & flux bounds [0, 1]
        assert!(sp.tau.iter().all(|&t| t.is_finite() && t >= 0.0));
        assert!(sp
            .flux_true
            .iter()
            .all(|&f| f.is_finite() && (0.0..=1.0).contains(&f)));
        // Core must be deeply damped (F ~ 0 at v = 0)
        assert!(
            sp.flux_true[4000] < 1e-100,
            "DLA core flux at logN={log_n} should be black, got {}",
            sp.flux_true[4000]
        );
        // Symmetric in frequency, so on the wavelength axis the centroid lies to the red: here from the wing
        // tau = c_wing / u^2, u = v / (1 + v/c), with the centroid's floor of 1e-3 in flux.
        let c_wing_kms2 = (e2_over_mec * n_col * f_osc * gamma_s * lam_cm * lam_cm) / (4.0 * PI * 1.0e10);
        let (mut t, mut tv) = (0.0, 0.0);
        for &v in &sp.velocity_kms {
            let tau = (c_wing_kms2 * ((1.0 + v / C_KMS) / v).powi(2)).min(1.0e3_f64.ln());
            t += tau;
            tv += tau * v;
        }
        let want = tv / t;
        assert!(want > 1.0 && (sp.v_centroid_kms / want - 1.0).abs() < 0.01, "{} {want}", sp.v_centroid_kms);
        assert!(sp.dv90_kms > 100.0);

        let ew_total = sp.ew_angstrom + dla_tail_a(n_col);
        assert_rel_close(
            &format!("Synth DLA HI logN={log_n:.1} + tail vs analytical"),
            ew_total,
            damp_coeff_a * n_col.sqrt(),
            5e-3,
        );
    }
}

#[test]
fn ovi_doublet_ratio_transitions_from_2_to_1_toward_1_to_1() {
    let ovi_blue = lookup_line("OVI_1032").expect("OVI_1032 in catalog");
    let ovi_red = lookup_line("OVI_1038").expect("OVI_1038 in catalog");

    // Verify canonical wavelengths (1031.93 / 1037.62 A)
    assert!((ovi_blue.lambda_rest_a - 1031.9261).abs() < 1e-2);
    assert!((ovi_red.lambda_rest_a - 1037.6167).abs() < 1e-2);

    // Exact optically thin EW ratio: (f_blue * lam_blue^2) / (f_red * lam_red^2) ~ 2.0
    let exact_thin_ratio = (ovi_blue.f_osc * ovi_blue.lambda_rest_a.powi(2))
        / (ovi_red.f_osc * ovi_red.lambda_rest_a.powi(2));
    assert!(
        (exact_thin_ratio - 2.0).abs() < 0.02,
        "O VI theoretical thin ratio={exact_thin_ratio:.4}"
    );

    let b_kms = 25.0_f64;
    let vel: Vec<f64> = (-300..=300).map(|i| i as f64 * 0.5).collect();

    let eval_doublet_ratio = |log_n: f64| -> (f64, f64) {
        let ew_cog_blue = curve_of_growth_ew_ma(
            log_n,
            b_kms,
            ovi_blue.lambda_rest_a,
            ovi_blue.f_osc,
            ovi_blue.gamma_s,
        );
        let ew_cog_red = curve_of_growth_ew_ma(
            log_n,
            b_kms,
            ovi_red.lambda_rest_a,
            ovi_red.f_osc,
            ovi_red.gamma_s,
        );
        let r_cog = ew_cog_blue / ew_cog_red;

        let flux_blue = evaluate_voigt_transition_flux(
            ovi_blue.lambda_rest_a,
            ovi_blue.f_osc,
            ovi_blue.gamma_s,
            &vel,
            &[(0.0, log_n, b_kms)],
            None,
        );
        let flux_red = evaluate_voigt_transition_flux(
            ovi_red.lambda_rest_a,
            ovi_red.f_osc,
            ovi_red.gamma_s,
            &vel,
            &[(0.0, log_n, b_kms)],
            None,
        );
        assert!(flux_blue.iter().all(|&f| f.is_finite() && (0.0..=1.0).contains(&f)));
        assert!(flux_red.iter().all(|&f| f.is_finite() && (0.0..=1.0).contains(&f)));

        let kin_blue = compute_kinematics(&vel, &flux_blue, ovi_blue.lambda_rest_a, ovi_blue.f_osc, 0.0);
        let kin_red = compute_kinematics(&vel, &flux_red, ovi_red.lambda_rest_a, ovi_red.f_osc, 0.0);
        let r_synth = kin_blue.ew_ma / kin_red.ew_ma;
        (r_cog, r_synth)
    };

    // Optically thin limit (log N = 11.0, 12.0): ratio ~ 2:1
    let (r_cog_11, r_synth_11) = eval_doublet_ratio(11.0);
    assert_rel_close("O VI thin CoG ratio (logN=11)", r_cog_11, exact_thin_ratio, 1e-3);
    assert_rel_close("O VI thin synth ratio (logN=11)", r_synth_11, exact_thin_ratio, 2e-3);

    // Monotonic transition across log N = 11 -> 13 -> 14 -> 15 -> 16 -> 16.5
    let log_ns = [11.0, 13.0, 14.0, 15.0, 16.0, 16.5];
    let mut prev_cog = f64::INFINITY;
    let mut prev_synth = f64::INFINITY;
    for &ln in &log_ns {
        let (rc, rs) = eval_doublet_ratio(ln);
        assert!(
            rc < prev_cog + 1e-6 && rs < prev_synth + 1e-6,
            "O VI doublet ratio must decrease monotonically with logN={ln}: cog={rc:.4} (prev={prev_cog:.4}), synth={rs:.4} (prev={prev_synth:.4})"
        );
        prev_cog = rc;
        prev_synth = rs;
    }

    // Optically thick flat regime (log N = 16.5): ratio approaches 1:1
    assert!(
        prev_cog > 0.99 && prev_cog < 1.12,
        "O VI thick CoG ratio at logN=16.5 should approach 1:1, got {prev_cog:.4}"
    );
    assert!(
        prev_synth > 0.99 && prev_synth < 1.12,
        "O VI thick synth ratio at logN=16.5 should approach 1:1, got {prev_synth:.4}"
    );
}

#[test]
fn extreme_and_degenerate_inputs_preserve_finiteness_nonnegativity_and_flux_bounds() {
    let hi = IonId::HI.spec();

    // 1. Curve-of-Growth with extreme tiny Doppler b (previously triggered Inf*0 = NaN in voigt_h_exact!)
    let e2_over_mec = SQRT_PI_E2_OVER_MEC / PI.sqrt();
    let lam_cm = hi.lambda_a * 1e-8;
    let damp_21_ma =
        1000.0 * (lam_cm * hi.lambda_a / C_CMS) * (e2_over_mec * 1e21 * hi.f_osc * hi.gamma_s).sqrt();
    for &tiny_b in &[1e-2, 1e-6, 1e-20, 1e-100, 1e-250] {
        let ew = curve_of_growth_ew_ma(21.0, tiny_b, hi.lambda_a, hi.f_osc, hi.gamma_s);
        assert!(
            ew.is_finite() && ew > 0.0,
            "curve_of_growth_ew_ma(21.0, b={tiny_b:e}) must be finite positive, got {ew}"
        );
        assert_rel_close(
            &format!("DLA EW at tiny b={tiny_b:e} matches b-independent damping asymptote"),
            ew,
            damp_21_ma,
            2e-2,
        );
    }

    // Degenerate / non-finite CoG inputs must return 0.0 cleanly (never NaN/Inf/negative)
    for &(log_n, b_kms, lam, f, g) in &[
        (f64::NAN, 10.0, hi.lambda_a, hi.f_osc, hi.gamma_s),
        (f64::INFINITY, 10.0, hi.lambda_a, hi.f_osc, hi.gamma_s),
        (f64::NEG_INFINITY, 10.0, hi.lambda_a, hi.f_osc, hi.gamma_s),
        (15.0, 0.0, hi.lambda_a, hi.f_osc, hi.gamma_s),
        (15.0, -5.0, hi.lambda_a, hi.f_osc, hi.gamma_s),
        (15.0, f64::NAN, hi.lambda_a, hi.f_osc, hi.gamma_s),
        (15.0, 10.0, 0.0, hi.f_osc, hi.gamma_s),
        (15.0, 10.0, hi.lambda_a, -0.1, hi.gamma_s),
        (15.0, 10.0, hi.lambda_a, hi.f_osc, -1.0),
    ] {
        let ew = curve_of_growth_ew_ma(log_n, b_kms, lam, f, g);
        assert_eq!(ew, 0.0, "degenerate CoG input should return 0.0, got {ew}");
    }

    // 2. `evaluate_voigt_transition_flux_with_lsf_at_z` must never poison flux with NaN or fake black absorption
    let vel: Vec<f64> = (-100..=100).map(|i| i as f64).collect();
    // NaN component parameters must be skipped -> continuum = 1.0
    let f_nan_comp = evaluate_voigt_transition_flux_with_lsf_at_z(
        hi.lambda_a,
        hi.f_osc,
        hi.gamma_s,
        &vel,
        &[
            (0.0, f64::NAN, 10.0),
            (0.0, 14.0, f64::NAN),
            (f64::NAN, 14.0, 10.0),
            (0.0, f64::NEG_INFINITY, 10.0),
        ],
        None,
        None,
        0.0,
    );
    assert!(
        f_nan_comp.iter().all(|&f| (f - 1.0).abs() < 1e-15),
        "NaN/degenerate components must yield continuum 1.0, not fake absorption"
    );

    // Invalid atomic parameters must return continuum 1.0 (never flux > 1.0 or NaN)
    for &(lam, f, g) in &[
        (0.0, hi.f_osc, hi.gamma_s),
        (-1215.67, hi.f_osc, hi.gamma_s),
        (f64::NAN, hi.f_osc, hi.gamma_s),
        (hi.lambda_a, -0.5, hi.gamma_s),
        (hi.lambda_a, f64::NAN, hi.gamma_s),
        (hi.lambda_a, hi.f_osc, -1e8),
    ] {
        let out = evaluate_voigt_transition_flux_with_lsf_at_z(
            lam,
            f,
            g,
            &vel,
            &[(0.0, 15.0, 20.0)],
            Some(20_000.0),
            None,
            0.0,
        );
        assert!(
            out.iter().all(|&x| (x - 1.0).abs() < 1e-15),
            "invalid atomic spec ({lam}, {f}, {g}) must return continuum 1.0"
        );
    }

    // 3. `synthesize_ion_spectrum` with zero column, tiny b / zero T, and huge overflowing column
    let cfg = noiseless_cfg(400.0, 401, 0.0);

    // Zero column
    let zero_spec = synthesize_ion_spectrum(IonId::HI, &[single_cell(IonId::HI, 0.0, 1e4, 0.0)], &cfg);
    assert!(zero_spec.tau.iter().all(|&t| t == 0.0));
    assert!(zero_spec.flux_true.iter().all(|&f| f == 1.0));
    assert_eq!(zero_spec.ew_angstrom, 0.0);
    assert_eq!(zero_spec.log10_n_cm2, 0.0);

    // Zero temperature + zero b_turb -> hits internal 10 K / 0.1 km/s floor cleanly
    let cold_spec = synthesize_ion_spectrum(IonId::HI, &[single_cell(IonId::HI, 1e14, 0.0, 0.0)], &cfg);
    assert!(cold_spec.tau.iter().all(|&t| t.is_finite() && t >= 0.0));
    assert!(cold_spec
        .flux_true
        .iter()
        .all(|&f| f.is_finite() && (0.0..=1.0).contains(&f)));
    assert!(cold_spec.ew_angstrom.is_finite() && cold_spec.ew_angstrom > 0.0);

    // Huge overflowing multi-cell column (sum of n_col > f64::MAX) -> strictly finite outputs
    let huge_cell = single_cell(IonId::HI, 1.0e307, 1e4, 0.0);
    let huge_samples = vec![huge_cell.clone(); 30];
    let huge_spec = synthesize_ion_spectrum(IonId::HI, &huge_samples, &cfg);
    assert!(huge_spec.log10_n_cm2.is_finite() && huge_spec.log10_n_cm2 > 300.0);
    assert!(huge_spec.tau.iter().all(|&t| t.is_finite() && t >= 0.0));
    assert!(huge_spec
        .flux_true
        .iter()
        .all(|&f| f.is_finite() && (0.0..=1.0).contains(&f)));
    assert!(huge_spec.ew_angstrom.is_finite() && huge_spec.ew_angstrom > 0.0);
}
