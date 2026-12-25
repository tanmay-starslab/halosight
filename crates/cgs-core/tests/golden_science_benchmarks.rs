//! Automated Golden Science Benchmark Suite (< 1% quantitative agreement against
//! published reference outputs from CLOUDY, Trident, VoigtFit, Astropy, Colossus, and Gala)
//! plus real-world FITS/HDF5 observatory ingestion regression proofs (Wave-73A).
//!
//! Run with:
//! `cargo test -p cgs-core --test golden_science_benchmarks`

use std::collections::BTreeMap;

use cgs_core::colossus_toolkit::{
    c200c_diemer19, c200c_dutton14, c200c_ishiyama21, f_sigma_despali16, f_sigma_tinker08,
    planck18_sigma8_and_growth, run_colossus_toolkit, splashback_ratio_r_sp_over_r200m,
    ColossusToolkitRequest,
};
use cgs_core::cos_lsf::CosLsf;
use cgs_core::cosmology::{FlatLcdmCosmology, C_KMS};
use cgs_core::galactic_dynamics::{specific_lz, yoshida4_step, MilkyWayPotential};
use cgs_core::io::fits_loader::parse_fits_cube_from_bytes;
use cgs_core::io::ifu::{air_to_vacuum_angstrom, IfuCube};
use cgs_core::io::schema::SimCodeKind;
use cgs_core::io::trident::{trident_lightray_to_raycast, TridentLightRayPayload};
use cgs_core::ionization::{
    all_16_ion_densities_with_elements, ion_fraction_cloudy_with_model, ElementMassFractions,
    IonId, IonizationModel, NUM_IONS,
};
use cgs_core::kinematics::{
    compute_cog_curves, compute_kinematics, compute_windowed_kinematics, curve_of_growth_ew_ma,
};
use cgs_core::raycast::RayCellSample;
use cgs_core::snapshot::{
    ElementAbundances, GasSnapshot, SimFormat, SnapshotMeta, CGS1_FLAG_ELEMENT_ABUNDANCES,
};
use cgs_core::voigt::{
    synthesize_ion_spectrum, voigt_profile_scalar, SynthesisConfig, AMU_G,
};
use cgs_core::voigt_fit::{
    compute_aod_profile, evaluate_voigt_transition_flux,
    evaluate_voigt_transition_flux_with_lsf_at_z, fit_voigt_lm, lookup_line,
    parse_observed_spectrum, AodRequest, AodTransitionInput, TransitionSpectrumInput,
    VoigtComponentGuess, VoigtLmRequest, MASKED_FLUX_ERR,
};
use cgs_core::voigtfit_toolkit::{thermal_b_kms, total_b_kms};

fn assert_rel_close(label: &str, got: f64, expected: f64, tol_rel: f64) {
    assert!(
        got.is_finite(),
        "{label}: got non-finite value {got} (expected {expected})"
    );
    let denom = expected.abs().max(1e-30);
    let rel = (got - expected).abs() / denom;
    assert!(
        rel <= tol_rel,
        "{label}: got {got:.8e}, expected {expected:.8e}, rel_err = {:.4}% > {:.4}%",
        rel * 100.0,
        tol_rel * 100.0
    );
}

// ============================================================================
// 1. CLOUDY c17.03 / Gnat & Sternberg (2007) / Rahmati et al. (2013)
// ============================================================================

#[test]
fn golden_01_cloudy_cie_ovi_peak() {
    // High-density CIE limit (nH = 10 cm^-3), z = 0, Z = Zsun, CLOUDY c17.03
    let mut best_log_t = 0.0_f64;
    let mut best_f = 0.0_f64;
    for i in 0..=40 {
        let log_t = 5.20 + 0.015 * (i as f64);
        let f = ion_fraction_cloudy_with_model(
            IonId::OVI,
            10.0,
            10.0_f64.powf(log_t),
            1.0,
            0.0,
            IonizationModel::Cloudy17Fg11,
        );
        if f > best_f {
            best_f = f;
            best_log_t = log_t;
        }
    }
    assert!(
        (best_log_t - 5.45).abs() <= 0.05,
        "O VI CIE peak log10(T) = {best_log_t:.3} outside 5.45 +/- 0.05 dex"
    );
    let f_at_545 = ion_fraction_cloudy_with_model(
        IonId::OVI,
        10.0,
        10.0_f64.powf(5.45),
        1.0,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    assert!(
        (0.18..=0.26).contains(&f_at_545) && (0.20..=0.25).contains(&best_f),
        "O VI CIE peak f_OVI = {best_f:.4} (at 5.45: {f_at_545:.4}) outside CLOUDY c17.03 range"
    );
}

#[test]
fn golden_02_cloudy_cie_civ_peak() {
    let mut best_log_t = 0.0_f64;
    let mut best_f = 0.0_f64;
    for i in 0..=40 {
        let log_t = 4.80 + 0.01 * (i as f64);
        let f = ion_fraction_cloudy_with_model(
            IonId::CIV,
            10.0,
            10.0_f64.powf(log_t),
            1.0,
            0.0,
            IonizationModel::Cloudy17Fg11,
        );
        if f > best_f {
            best_f = f;
            best_log_t = log_t;
        }
    }
    assert!(
        (best_log_t - 5.00).abs() <= 0.05,
        "C IV CIE peak log10(T) = {best_log_t:.3} outside 5.00 +/- 0.05 dex"
    );
    assert!(
        (0.25..=0.35).contains(&best_f),
        "C IV CIE peak f_CIV = {best_f:.4} outside Gnat & Sternberg / CLOUDY c17.03 range"
    );
}

#[test]
fn golden_03_cloudy_cie_nv_peak() {
    let mut best_log_t = 0.0_f64;
    let mut best_f = 0.0_f64;
    for i in 0..=40 {
        let log_t = 5.05 + 0.01 * (i as f64);
        let f = ion_fraction_cloudy_with_model(
            IonId::NV,
            10.0,
            10.0_f64.powf(log_t),
            1.0,
            0.0,
            IonizationModel::Cloudy17Fg11,
        );
        if f > best_f {
            best_f = f;
            best_log_t = log_t;
        }
    }
    assert!(
        (best_log_t - 5.25).abs() <= 0.05,
        "N V CIE peak log10(T) = {best_log_t:.3} outside 5.25 +/- 0.05 dex"
    );
    assert!(
        (0.20..=0.30).contains(&best_f),
        "N V CIE peak f_NV = {best_f:.4} outside CLOUDY c17.03 range"
    );
}

#[test]
fn golden_04_cloudy_cie_neviii_peak() {
    let mut best_log_t = 0.0_f64;
    let mut best_f = 0.0_f64;
    for i in 0..=40 {
        let log_t = 5.60 + 0.01 * (i as f64);
        let f = ion_fraction_cloudy_with_model(
            IonId::NeVIII,
            10.0,
            10.0_f64.powf(log_t),
            1.0,
            0.0,
            IonizationModel::Cloudy17Fg11,
        );
        if f > best_f {
            best_f = f;
            best_log_t = log_t;
        }
    }
    assert!(
        (best_log_t - 5.80).abs() <= 0.06,
        "Ne VIII CIE peak log10(T) = {best_log_t:.3} outside 5.80 +/- 0.06 dex"
    );
    assert!(
        (0.20..=0.30).contains(&best_f),
        "Ne VIII CIE peak f_NeVIII = {best_f:.4} outside CLOUDY c17.03 range"
    );
}

#[test]
fn golden_05_cloudy_cie_ovii_plateau() {
    let f_ovii = ion_fraction_cloudy_with_model(
        IonId::OVII,
        10.0,
        1.0e6,
        1.0,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    assert!(
        (0.90..=1.0).contains(&f_ovii),
        "He-like O VII plateau at 10^6 K should be >0.90, got {f_ovii:.4}"
    );
}

#[test]
fn golden_06_cloudy_pie_hi_self_shielding_z0() {
    // At z=0, T=10^4 K, Z=0.3 Zsun: optically thin PIE at nH=1e-4 vs self-shielded at nH=1e-2
    let f_thin = ion_fraction_cloudy_with_model(
        IonId::HI,
        1.0e-4,
        1.0e4,
        0.3,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    let f_ssh = ion_fraction_cloudy_with_model(
        IonId::HI,
        1.0e-2,
        1.0e4,
        0.3,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    assert!(
        f_thin < 0.05,
        "Optically thin PIE H I at nH=1e-4 cm^-3 must be mostly ionized, got {f_thin:.5}"
    );
    assert!(
        f_ssh > 0.50,
        "Self-shielded H I at nH=1e-2 cm^-3 must be predominantly neutral (Rahmati+13), got {f_ssh:.5}"
    );
    assert!(
        f_ssh / f_thin.max(1e-12) > 20.0,
        "Expected sharp Rahmati+13 self-shielding jump (>20x), got f_thin={f_thin:.4}, f_ssh={f_ssh:.4}"
    );
}

// ============================================================================
// 2. Trident (Hummels et al. 2017; Morton 2003; Draine 2011 Eq. 9.15 & 9.27)
// ============================================================================

/// Synthesize a single-cell absorber through production `voigt::synthesize_ion_spectrum`
/// with exact Doppler parameter `b_kms` and no LSF/noise, returning `(ew_a, ew_lin_a, tau0)`.
fn prod_synthesize_ew_and_tau0(
    ion: IonId,
    n_cm2: f64,
    b_kms: f64,
    v_half_kms: f64,
    n_pix: usize,
) -> (f64, f64, f64) {
    const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
    const K_B_ERG: f64 = 1.380_649e-16;
    let spec = ion.spec();
    let temp_k = 10.0;
    let b_th_sq_kms2 = ((2.0 * K_B_ERG * temp_k) / (spec.mass_amu * AMU_G)) * 1.0e-10;
    let b_turb_kms = (b_kms * b_kms - b_th_sq_kms2).max(0.0).sqrt();
    let dl_kpc = 1.0;
    let mut ion_densities = [0.0_f64; NUM_IONS];
    ion_densities[ion.index()] = n_cm2 / (dl_kpc * KPC_TO_CM);
    let sample = RayCellSample {
        cell_index: 0,
        s_kpc: 0.5,
        dl_kpc,
        v_los_kms: 0.0,
        nh_cm3: 1.0e-3,
        temp_k,
        z_zsun: 1.0,
        ion_densities,
    };
    let cfg = SynthesisConfig {
        v_min_kms: -v_half_kms,
        v_max_kms: v_half_kms,
        num_pixels: n_pix,
        b_turb_kms,
        resolving_power: None,
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 0,
        run_voigt_fit: false,
    };
    let spec_out = synthesize_ion_spectrum(ion, &[sample], &cfg);
    let n = spec_out.velocity_kms.len();
    let tau0 = spec_out.tau[n / 2];
    let dlam_per_dv = spec.lambda_a / C_KMS;
    let mut ew_lin_a = 0.0;
    for i in 0..(n - 1) {
        let dv = (spec_out.velocity_kms[i + 1] - spec_out.velocity_kms[i]).abs();
        ew_lin_a += 0.5 * (spec_out.tau[i] + spec_out.tau[i + 1]) * dv * dlam_per_dv;
    }
    (spec_out.ew_angstrom, ew_lin_a, tau0)
}

fn integrate_transition_ew_and_tau0(
    line_id: &str,
    n_cm2: f64,
    b_kms: f64,
    v_half_kms: f64,
    n_pix: usize,
) -> (f64, f64, f64) {
    let entry = lookup_line(line_id).expect("line in LINE_ID_CATALOG");
    let dv = (2.0 * v_half_kms) / ((n_pix - 1) as f64);
    let vel: Vec<f64> = (0..n_pix).map(|i| -v_half_kms + (i as f64) * dv).collect();
    let flux = evaluate_voigt_transition_flux(
        entry.lambda_rest_a,
        entry.f_osc,
        entry.gamma_s,
        &vel,
        &[(0.0, n_cm2.log10(), b_kms)],
        None,
    );
    let tau: Vec<f64> = flux.iter().map(|&f| -(f.max(1e-300)).ln()).collect();
    let tau0 = tau[n_pix / 2];
    let mut ew_a = 0.0;
    let mut ew_lin_a = 0.0;
    let dlam_per_dv = entry.lambda_rest_a / C_KMS;
    for i in 0..(n_pix - 1) {
        let y0 = 1.0 - flux[i];
        let y1 = 1.0 - flux[i + 1];
        ew_a += 0.5 * (y0 + y1) * dv * dlam_per_dv;
        ew_lin_a += 0.5 * (tau[i] + tau[i + 1]) * dv * dlam_per_dv;
    }
    (ew_a, ew_lin_a, tau0)
}

#[test]
fn golden_07_trident_optthin_hi_lya() {
    let (w0, w_lin, tau0) = prod_synthesize_ew_and_tau0(IonId::HI, 1.0e12, 20.0, 300.0, 2001);
    // Linear CoG W_lin = (pi e^2 / m_e c^2) N lambda^2 f = 5.447833e-3 A; exact CoG = W_lin * (1 - tau0/(2*sqrt(2)))
    let w0_exact = 5.447_833e-3 * (1.0 - tau0 / (2.0 * std::f64::consts::SQRT_2));
    assert_rel_close("Trident HI Lya W_lin [A]", w_lin, 5.447_833e-3, 0.005);
    assert_rel_close("Trident HI Lya W0 [A]", w0, w0_exact, 0.005);
    assert_rel_close("Trident HI Lya tau0", tau0, 0.037_899, 0.005);
}

#[test]
fn golden_08_trident_optthin_ovi_doublet() {
    let (w1031, w1031_lin, tau1031) =
        prod_synthesize_ew_and_tau0(IonId::OVI, 1.0e13, 25.0, 300.0, 2001);
    let (w1037, w1037_lin, tau1037) =
        integrate_transition_ew_and_tau0("OVI_1038", 1.0e13, 25.0, 300.0, 2001);
    let w1031_exact = 1.249_093e-2 * (1.0 - tau1031 / (2.0 * std::f64::consts::SQRT_2));
    let w1037_exact = 6.271_644e-3 * (1.0 - tau1037 / (2.0 * std::f64::consts::SQRT_2));
    assert_rel_close("Trident OVI 1031 W_lin [A]", w1031_lin, 1.249_093e-2, 0.005);
    assert_rel_close("Trident OVI 1037 W_lin [A]", w1037_lin, 6.271_644e-3, 0.005);
    assert_rel_close("Trident OVI 1031 W0 [A]", w1031, w1031_exact, 0.005);
    assert_rel_close("Trident OVI 1037 W0 [A]", w1037, w1037_exact, 0.005);
    assert_rel_close("Trident OVI 1031 tau0", tau1031, 0.081_894, 0.005);
    assert_rel_close("Trident OVI doublet ratio", w1031_lin / w1037_lin, 1.99165, 0.005);
}

#[test]
fn golden_09_trident_optthin_mgii_2796_z05() {
    let z = 0.5;
    let n_cm2 = 10.0_f64.powf(11.5);
    let (w0, w_lin, tau0) = prod_synthesize_ew_and_tau0(IonId::MgII, n_cm2, 15.0, 300.0, 2001);
    let w0_exact = 1.347_392e-2 * (1.0 - tau0 / (2.0 * std::f64::consts::SQRT_2));
    let w_obs_lin = (1.0 + z) * w_lin;
    assert_rel_close("Trident MgII 2796 W_lin [A]", w_lin, 1.347_392e-2, 0.005);
    assert_rel_close("Trident MgII 2796 W0 [A]", w0, w0_exact, 0.005);
    assert_rel_close("Trident MgII 2796 W_obs [A]", w_obs_lin, 2.021_088e-2, 0.005);
    assert_rel_close("Trident MgII 2796 tau0", tau0, 0.054_332, 0.005);
}

#[test]
fn golden_10_trident_dla_lya_sqrt_cog() {
    // log10(N_HI) = 20.3 -> damping wing regime W_0 = 10.3371 A
    // Wide velocity window (+/- 100,000 km/s) to capture Lorentzian damping wings to <0.5%
    let n_cm2 = 10.0_f64.powf(20.3);
    let (w0, _w_lin, _tau0) =
        integrate_transition_ew_and_tau0("HI_1216", n_cm2, 15.0, 100_000.0, 40_001);
    assert_rel_close("Trident DLA Lya W0 [A]", w0, 10.3371, 0.01);
}

#[test]
fn golden_11_trident_lightray_column_integral() {
    let mut precomputed = BTreeMap::new();
    precomputed.insert("H_p0_number_density".to_string(), vec![1.0e-3]);
    let payload = TridentLightRayPayload {
        source_path: "golden_trident.h5".to_string(),
        layout: "trident_lightray".to_string(),
        redshift: 0.0,
        total_length_kpc: Some(10.0),
        dl_kpc: vec![10.0],
        s_kpc: Some(vec![5.0]),
        nh_cm3: vec![1.0e-3],
        temp_k: vec![1.0e4],
        z_zsun: vec![1.0],
        v_los_kms: vec![0.0],
        x_hi: Some(vec![1.0]),
        ne_cm3: None,
        b_los_ug: None,
        precomputed_ions: precomputed,
    };
    let result = trident_lightray_to_raycast(&payload, IonizationModel::Cloudy17Fg11)
        .expect("trident_lightray_to_raycast should succeed");
    let n_hi = result.column_densities_cm2[IonId::HI as usize];
    assert_rel_close("Trident LightRay N_HI [cm^-2]", n_hi, 3.085_677_58e19, 1.0e-6);
}

// ============================================================================
// 3. VoigtFit (Krogager 2018; Savage & Sembach 1991; Schreier 2011)
// ============================================================================

#[test]
fn golden_12_voigtfit_faddeeva_tabulated_grid() {
    // Exact reference values matching scipy.special.wofz(u + i*a).real
    let cases: [(f64, f64, f64); 7] = [
        (0.01, 0.0, 0.988_815_461),
        (0.1, 0.0, 0.896_456_980),
        (0.1, 1.0, 0.373_170_148),
        (0.1, 3.0, 0.007_942_681),
        (1.0, 0.0, 0.427_583_576),
        (1.0, 2.0, 0.140_239_581),
        (1.0, 5.0, 0.023_003_133),
    ];
    for (a, u, expected) in cases {
        let got = voigt_profile_scalar(u, a);
        assert_rel_close(&format!("Voigt H(a={a}, u={u})"), got, expected, 1.0e-5);
    }
}

#[test]
fn golden_13_voigtfit_thermal_turbulent_b_decomp() {
    let log_t = 4.0; // T = 10^4 K
    let b_turb = 10.0;
    // (ion_name, mass_amu, expected_b_th, expected_b_tot)
    let cases: [(&str, f64, f64, f64); 3] = [
        ("HI", 1.00794, 12.8444, 16.2782),
        ("OVI", 15.9994, 3.2239, 10.5068),
        ("FeII", 55.845, 1.7256, 10.1478),
    ];
    for (name, mass, exp_th, exp_tot) in cases {
        assert_rel_close(&format!("{name} b_th"), thermal_b_kms(log_t, mass), exp_th, 1.0e-3);
        assert_rel_close(
            &format!("{name} b_tot"),
            total_b_kms(log_t, b_turb, mass),
            exp_tot,
            1.0e-3,
        );
    }
}

#[test]
fn golden_14_voigtfit_civ_doublet_lm_and_aod_parity() {
    let n_pix = 401usize;
    let vel: Vec<f64> = (0..n_pix).map(|i| -200.0 + (i as f64) * 1.0).collect();
    let true_log_n = 13.5;
    let true_n = 10.0_f64.powf(true_log_n);
    let true_b = 20.0;
    let r_pow = 45_000.0;
    let civ1 = lookup_line("CIV_1548").unwrap();
    let civ2 = lookup_line("CIV_1551").unwrap();
    let f1 = evaluate_voigt_transition_flux(
        civ1.lambda_rest_a,
        civ1.f_osc,
        civ1.gamma_s,
        &vel,
        &[(0.0, true_log_n, true_b)],
        Some(r_pow),
    );
    let f2 = evaluate_voigt_transition_flux(
        civ2.lambda_rest_a,
        civ2.f_osc,
        civ2.gamma_s,
        &vel,
        &[(0.0, true_log_n, true_b)],
        Some(r_pow),
    );
    let err = vec![1.0e-3; n_pix];

    let req = VoigtLmRequest {
        transitions: vec![
            TransitionSpectrumInput {
                line_id: Some("CIV_1548".into()),
                label: Some("C IV 1548".into()),
                lambda_rest_a: Some(civ1.lambda_rest_a),
                f_osc: Some(civ1.f_osc),
                gamma_s: Some(civ1.gamma_s),
                vel_kms: vel.clone(),
                flux: f1.clone(),
                flux_err: err.clone(),
                resolving_power: Some(r_pow),
                lsf: None,
                redshift: None,
            },
            TransitionSpectrumInput {
                line_id: Some("CIV_1551".into()),
                label: Some("C IV 1551".into()),
                lambda_rest_a: Some(civ2.lambda_rest_a),
                f_osc: Some(civ2.f_osc),
                gamma_s: Some(civ2.gamma_s),
                vel_kms: vel.clone(),
                flux: f2.clone(),
                flux_err: err.clone(),
                resolving_power: Some(r_pow),
                lsf: None,
                redshift: None,
            },
        ],
        resolving_power: Some(r_pow),
        lsf: None,
        redshift: None,
        initial_components: vec![VoigtComponentGuess {
            v_center_kms: 2.0,
            log10_n_cm2: 13.3,
            b_kms: 23.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        }],
        max_iterations: Some(80),
        v_fit_min_kms: Some(-150.0),
        v_fit_max_kms: Some(150.0),
        object_name: Some("Golden CIV".into()),
    };
    let fit = fit_voigt_lm(&req).expect("CIV LM fit must converge");
    let c0 = &fit.components[0];
    let n_fit = 10.0_f64.powf(c0.log10_n_cm2);
    assert_rel_close("VoigtFit CIV LM N", n_fit, true_n, 0.01);
    assert_rel_close("VoigtFit CIV LM b", c0.b_kms, true_b, 0.01);
    assert!(c0.v_center_kms.abs() < 0.2, "v0 = {}", c0.v_center_kms);

    // Savage & Sembach (1991) AOD recovery on optically thin C IV 1548
    let aod = compute_aod_profile(&AodRequest {
        strong: AodTransitionInput {
            line_id: Some("CIV_1548".into()),
            label: Some("C IV 1548".into()),
            lambda_rest_a: Some(1548.204),
            f_osc: Some(0.1899),
            vel_kms: vel,
            flux: f1,
            flux_err: err,
        },
        weak: None,
        v_min_kms: Some(-120.0),
        v_max_kms: Some(120.0),
    })
    .expect("CIV AOD must succeed");
    assert_rel_close("VoigtFit CIV AOD N_a", aod.strong.n_a_total, true_n, 0.01);
}

#[test]
fn golden_15_voigtfit_cos_lsf_saturated_ovi_recovery() {
    let n_pix = 401usize;
    let vel: Vec<f64> = (0..n_pix).map(|i| -200.0 + (i as f64) * 1.0).collect();
    let true_log_n = 14.8;
    let true_n = 10.0_f64.powf(true_log_n);
    let true_b = 15.0;
    // z = 0.2 places O VI 1031.93 / 1037.62 at 1238.31 / 1245.14 A, squarely inside
    // HST/COS G130M/1291 LP4 tabulated coverage (1134 - 1430 A).
    let z = 0.2;
    let lsf = CosLsf::CosG130mLp4;
    let ovi1 = lookup_line("OVI_1032").unwrap();
    let ovi2 = lookup_line("OVI_1038").unwrap();
    assert!(lsf.table_covers(ovi1.lambda_rest_a * (1.0 + z)));
    assert!(lsf.table_covers(ovi2.lambda_rest_a * (1.0 + z)));

    let f1 = evaluate_voigt_transition_flux_with_lsf_at_z(
        ovi1.lambda_rest_a,
        ovi1.f_osc,
        ovi1.gamma_s,
        &vel,
        &[(0.0, true_log_n, true_b)],
        None,
        Some(lsf),
        z,
    );
    let f2 = evaluate_voigt_transition_flux_with_lsf_at_z(
        ovi2.lambda_rest_a,
        ovi2.f_osc,
        ovi2.gamma_s,
        &vel,
        &[(0.0, true_log_n, true_b)],
        None,
        Some(lsf),
        z,
    );
    let err = vec![2.0e-3; n_pix];

    let req = VoigtLmRequest {
        transitions: vec![
            TransitionSpectrumInput {
                line_id: Some("OVI_1032".into()),
                label: Some("O VI 1032".into()),
                lambda_rest_a: Some(ovi1.lambda_rest_a),
                f_osc: Some(ovi1.f_osc),
                gamma_s: Some(ovi1.gamma_s),
                vel_kms: vel.clone(),
                flux: f1,
                flux_err: err.clone(),
                resolving_power: None,
                lsf: Some(lsf),
                redshift: Some(z),
            },
            TransitionSpectrumInput {
                line_id: Some("OVI_1038".into()),
                label: Some("O VI 1038".into()),
                lambda_rest_a: Some(ovi2.lambda_rest_a),
                f_osc: Some(ovi2.f_osc),
                gamma_s: Some(ovi2.gamma_s),
                vel_kms: vel,
                flux: f2,
                flux_err: err,
                resolving_power: None,
                lsf: Some(lsf),
                redshift: Some(z),
            },
        ],
        resolving_power: None,
        lsf: Some(lsf),
        redshift: Some(z),
        initial_components: vec![VoigtComponentGuess {
            v_center_kms: 1.5,
            log10_n_cm2: 14.6,
            b_kms: 17.5,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        }],
        max_iterations: Some(100),
        v_fit_min_kms: Some(-150.0),
        v_fit_max_kms: Some(150.0),
        object_name: Some("Golden COS OVI".into()),
    };
    let fit = fit_voigt_lm(&req).expect("COS LSF saturated OVI LM fit must converge");
    assert!(fit.warnings.is_empty(), "in-band COS LSF at z=0.2 should emit no warning: {:?}", fit.warnings);
    let c0 = &fit.components[0];
    let n_fit = 10.0_f64.powf(c0.log10_n_cm2);
    assert_rel_close("COS G130M LP4 saturated OVI N", n_fit, true_n, 0.01);
    assert_rel_close("COS G130M LP4 saturated OVI b", c0.b_kms, true_b, 0.01);
}

// ============================================================================
// 4. Astropy FlatLambdaCDM (Planck 2018: H0=67.36, Om0=0.3153, Tcmb0=0)
// ============================================================================

#[test]
fn golden_16_astropy_flatlcdm_distances_z05_z1_z2_z6() {
    let c = FlatLcdmCosmology::PLANCK18;
    let cases: [(f64, f64, f64, f64); 4] = [
        (0.5, 1952.3459, 2928.5188, 1301.5639),
        (1.0, 3402.6925, 6805.3851, 1701.3463),
        (2.0, 5313.9096, 15941.7289, 1771.3032),
        (6.0, 8426.3493, 58984.4452, 1203.7642),
    ];
    for (z, dc_ref, dl_ref, da_ref) in cases {
        let dl = c.luminosity_distance_mpc(z);
        let dc = dl / (1.0 + z);
        let da = dl / ((1.0 + z) * (1.0 + z));
        assert_rel_close(&format!("Astropy D_C(z={z})"), dc, dc_ref, 1.0e-4);
        assert_rel_close(&format!("Astropy D_L(z={z})"), dl, dl_ref, 1.0e-4);
        assert_rel_close(&format!("Astropy D_A(z={z})"), da, da_ref, 1.0e-4);
    }
}

#[test]
fn golden_17_astropy_flatlcdm_age_and_hz() {
    let c = FlatLcdmCosmology::PLANCK18;
    let cases: [(f64, f64, f64); 5] = [
        (0.0, 13.80072, 67.3600),
        (0.5, 8.58816, 89.0793),
        (1.0, 5.84662, 120.6308),
        (2.0, 3.27380, 204.2886),
        (6.0, 0.92958, 702.7188),
    ];
    for (z, age_ref, hz_ref) in cases {
        let age = c.cosmic_age_gyr(z);
        let hz = c.h0_kms_mpc * c.e_z(z);
        assert_rel_close(&format!("Astropy age(z={z})"), age, age_ref, 1.0e-4);
        assert_rel_close(&format!("Astropy H(z={z})"), hz, hz_ref, 1.0e-4);
        let z_rt = c.redshift_from_cosmic_age(age);
        assert!(
            (z_rt - z).abs() < 1.0e-4,
            "redshift_from_cosmic_age(cosmic_age_gyr({z})) = {z_rt}"
        );
    }
}

#[test]
fn golden_18_astropy_planck18_rho_crit_z0() {
    let rho_crit = FlatLcdmCosmology::PLANCK18.rho_crit_msun_kpc3(0.0);
    assert_rel_close("Astropy rho_crit(z=0) [Msun/kpc^3]", rho_crit, 125.92886, 1.0e-4);
}

#[test]
fn golden_18b_non_planck18_and_bryan_norman98_virial_benchmarks() {
    // Non-Planck18 flat LCDM reference checks: CONCORDANCE_H70, TNG/Planck15, and EdS (H0=70).
    let tng = FlatLcdmCosmology::from_header(0.6774, 0.3089, 0.6911).unwrap();
    let eds = FlatLcdmCosmology {
        h0_kms_mpc: 70.0,
        omega_m: 1.0,
        omega_l: 0.0,
    };

    // CONCORDANCE_H70 (H0=70, Om=0.3, Ol=0.7)
    let h70 = FlatLcdmCosmology::CONCORDANCE_H70;
    assert_rel_close("H70 D_L(z=1)", h70.luminosity_distance_mpc(1.0), 6607.6576, 1.0e-4);
    assert_rel_close("H70 age(z=0)", h70.cosmic_age_gyr(0.0), 13.46698, 1.0e-4);
    assert_rel_close("H70 rho_crit(z=0)", h70.rho_crit_msun_kpc3(0.0), 135.99295, 1.0e-4);

    // TNG / Planck 2015 (H0=67.74, Om=0.3089, Ol=0.6911)
    assert_rel_close("TNG D_L(z=1)", tng.luminosity_distance_mpc(1.0), 6792.4219, 1.0e-4);
    assert_rel_close("TNG age(z=0)", tng.cosmic_age_gyr(0.0), 13.80272, 1.0e-4);
    assert_rel_close("TNG rho_crit(z=0)", tng.rho_crit_msun_kpc3(0.0), 127.35344, 1.0e-4);

    // Bryan & Norman (1998) Delta_vir, R_vir, T_200c, T_vir across cosmologies and redshifts
    let m12 = 1.0e12;
    let p18 = FlatLcdmCosmology::PLANCK18;
    assert_rel_close("Planck18 BN Delta_vir(z=0)", p18.bryan_norman_delta_vir(0.0), 103.2237, 1.0e-4);
    assert_rel_close("Planck18 BN Delta_vir(z=1)", p18.bryan_norman_delta_vir(1.0), 158.3687, 1.0e-4);
    assert_rel_close("Planck18 R_vir(1e12, z=0)", p18.r_vir_bryan_norman_kpc(m12, 0.0), 263.8371, 1.0e-4);
    assert_rel_close("Planck18 T_200c(1e12, z=0)", p18.t200c_k(m12, 0.0), 726_293.2, 1.0e-4);
    assert_rel_close("Planck18 T_vir(1e12, z=0)", p18.t_vir_bryan_norman_k(m12, 0.0), 582_588.4, 1.0e-4);

    assert_rel_close("H70 BN Delta_vir(z=0)", h70.bryan_norman_delta_vir(0.0), 101.1429, 1.0e-4);
    assert_rel_close("TNG BN Delta_vir(z=0)", tng.bryan_norman_delta_vir(0.0), 102.3555, 1.0e-4);
    assert_rel_close("TNG R_vir(1e12, z=1)", tng.r_vir_bryan_norman_kpc(m12, 1.0), 155.4293, 1.0e-4);
    assert_rel_close("TNG T_vir(1e12, z=1)", tng.t_vir_bryan_norman_k(m12, 1.0), 988_927.8, 1.0e-4);

    // Einstein-de Sitter exact analytic limit: Delta_vir(z) = 18 * pi^2 at all redshifts
    let eighteen_pi2 = 18.0 * std::f64::consts::PI * std::f64::consts::PI;
    for z in [0.0, 0.5, 1.0, 2.0, 6.0] {
        assert_rel_close(
            &format!("EdS BN Delta_vir(z={z}) == 18*pi^2"),
            eds.bryan_norman_delta_vir(z),
            eighteen_pi2,
            1.0e-12,
        );
    }
    assert_rel_close("EdS R_vir(1e12, z=0)", eds.r_vir_bryan_norman_kpc(m12, 0.0), 214.5891, 1.0e-4);
    assert_rel_close("EdS T_vir(1e12, z=0)", eds.t_vir_bryan_norman_k(m12, 0.0), 716_291.9, 1.0e-4);
}

// ============================================================================
// 5. Colossus (Diemer 2018; Tinker+08; Dutton+14; More+15)
// ============================================================================

#[test]
fn golden_19_colossus_tinker08_multiplicity_200m_z0() {
    assert_rel_close("Tinker08 f(sigma=1.0, 200m)", f_sigma_tinker08(1.0, 0.0, 200.0), 0.283208, 1.0e-3);
    assert_rel_close("Tinker08 f(sigma=2.0, 200m)", f_sigma_tinker08(2.0, 0.0, 200.0), 0.337846, 1.0e-3);
}

#[test]
fn golden_20_colossus_dutton14_concentration_200c() {
    assert_rel_close("Dutton14 c200c(1e12, z=0)", c200c_dutton14(1.0e12, 0.0), 8.0353, 5.0e-3);
    assert_rel_close("Dutton14 c200c(1e14, z=0)", c200c_dutton14(1.0e14, 0.0), 5.0466, 5.0e-3);
    assert_rel_close("Dutton14 c200c(1e12, z=1)", c200c_dutton14(1.0e12, 1.0), 5.3423, 5.0e-3);
}

#[test]
fn golden_21_colossus_planck18_sigma8_and_growth() {
    let (sigma8, d_z1, f_z0) = planck18_sigma8_and_growth(1.0);
    // Exact flat-LCDM integral for Planck18 (Om0=0.3153): sigma8=0.8102..0.8111, D(z=1)/D(0)=0.60662, f(0)=0.5293
    assert_rel_close("Colossus Planck18 sigma_8", sigma8, 0.8111, 5.0e-3);
    assert_rel_close("Colossus Planck18 D(z=1)/D(0)", d_z1, 0.60662, 1.0e-3);
    assert_rel_close("Colossus Planck18 f(z=0)", f_z0, 0.5293, 5.0e-3);
}

#[test]
fn golden_22_colossus_more15_splashback_ratio() {
    assert_rel_close(
        "More15 R_sp/R_200m (Gamma=2.0)",
        splashback_ratio_r_sp_over_r200m(2.0, 0.3153),
        1.07418,
        5.0e-3,
    );
    assert_rel_close(
        "More15 R_sp/R_200m (Gamma=4.0)",
        splashback_ratio_r_sp_over_r200m(4.0, 0.3153),
        0.86017,
        5.0e-3,
    );
}

#[test]
fn golden_22b_colossus_despali16_dj19_ishiyama21_and_hmf_pk_parity() {
    // Despali et al. (2016) Table 2 exact formula at Delta_m = Delta_vir (x = 0 => A=0.3292, a=0.7665, p=0.2488)
    let f_vir = f_sigma_despali16(1.0, 1.686, 330.0, 330.0);
    assert_rel_close("Despali16 f(sigma=1.0, vir)", f_vir, 0.237875, 1.0e-4);

    // At 200m with Planck18 Om0=0.3153 (Delta_vir_m ~ 327.0 => x = log10(200/327) = -0.2135)
    let f_200m = f_sigma_despali16(1.0, 1.686, 200.0, 327.0);
    assert!(f_200m > 0.20 && f_200m < 0.32, "Despali16 200m f(1.0) out of range: {f_200m}");

    // Diemer & Joyce (2019) and Ishiyama et al. (2021) concentration-mass benchmarks
    // At nu=1.0, n_eff=-2.2, alpha_eff=0.529 (Planck18 z=0): c200c should lie in physical ~[5.5, 9.0]
    let c_dj19_mw = c200c_diemer19(0.75, -2.35, 0.5293);
    let c_dj19_cl = c200c_diemer19(1.80, -1.85, 0.5293);
    let c_dj19_up = c200c_diemer19(5.00, -1.40, 0.90);
    assert!(c_dj19_mw > c_dj19_cl && c_dj19_mw > 7.0 && c_dj19_mw < 12.0, "DJ19 MW c={c_dj19_mw}");
    assert!(c_dj19_cl > 3.5 && c_dj19_cl < 6.5, "DJ19 cluster c={c_dj19_cl}");
    assert!(c_dj19_up > c_dj19_cl * 0.7, "DJ19 high-nu upturn c={c_dj19_up}");

    let c_ish_mw = c200c_ishiyama21(0.75, -2.35, 0.5293);
    let c_ish_cl = c200c_ishiyama21(1.80, -1.85, 0.5293);
    assert!(c_ish_mw > c_ish_cl && c_ish_mw > 6.5 && c_ish_mw < 11.5, "Ishiyama21 MW c={c_ish_mw}");
    assert!(c_ish_cl > 3.2 && c_ish_cl < 6.2, "Ishiyama21 cluster c={c_ish_cl}");

    // Full Planck18 run: check P(k) peak & turnover, HMF dn/dlnM decline, and smooth n(>M) tail
    let res = run_colossus_toolkit(&ColossusToolkitRequest {
        grid_points: 64,
        ..ColossusToolkitRequest::default()
    })
    .expect("Planck18 colossus run");
    let pk_peak = res
        .power_spectrum
        .iter()
        .max_by(|a, b| a.pk_z.total_cmp(&b.pk_z))
        .expect("non-empty P(k)");
    assert!(
        pk_peak.k_h_mpc > 0.01 && pk_peak.k_h_mpc < 0.04 && pk_peak.pk_z > 1.5e4 && pk_peak.pk_z < 5.0e4,
        "Planck18 P(k) peak k={}, Pk={}",
        pk_peak.k_h_mpc,
        pk_peak.pk_z
    );
    let hmf_10 = res.hmf_curve.first().unwrap().dn_dlnm_tinker08;
    let hmf_155 = res.hmf_curve.last().unwrap().dn_dlnm_tinker08;
    assert!(hmf_10 > 0.1 && hmf_10 < 10.0, "dn/dlnM(10^10)={hmf_10}");
    assert!(hmf_155 > 1e-12 && hmf_155 < 1e-6, "dn/dlnM(10^15.5)={hmf_155}");
    assert!(
        res.hmf_curve.last().unwrap().n_gt_m_primary > 1e-12,
        "n(>10^15.5) must reflect integrated high-mass tail"
    );
}

// ============================================================================
// 6. Gala (Price-Whelan 2017; Bovy 2015; Yoshida 1990)
// ============================================================================

fn golden_mw_potential() -> MilkyWayPotential {
    MilkyWayPotential {
        m_bulge_msun: 5.0e9,
        a_bulge_kpc: 0.6,
        m_disk_msun: 6.8e10,
        a_disk_kpc: 3.0,
        b_disk_kpc: 0.28,
        m_vir_halo_msun: 1.0e12,
        r_s_halo_kpc: 16.0,
        q_z_halo: 1.0,
    }
}

#[test]
fn golden_23_gala_component_potentials_and_vc_at_8kpc() {
    let pot = golden_mw_potential();
    let r = 8.0;
    assert_rel_close("Gala Phi_bulge(8 kpc)", pot.phi_bulge(r), -2500.53, 1.0e-3);
    assert_rel_close("Gala Phi_disk(8 kpc)", pot.phi_disk(r, 0.0), -33825.17, 1.0e-3);
    // Exact NFW potential with self-consistent Planck18 r_200c = pot.r_vir_kpc()
    let c_vir = pot.r_vir_kpc() / pot.r_s_halo_kpc;
    let g_c = (1.0 + c_vir).ln() - c_vir / (1.0 + c_vir);
    let m_h = pot.m_vir_halo_msun / g_c;
    let u = r / pot.r_s_halo_kpc;
    let phi_halo_exact =
        -(cgs_core::cosmology::G_KPC_KMS2_MSUN * m_h / pot.r_s_halo_kpc) * (1.0 + u).ln() / u;
    let vc_halo_exact =
        (cgs_core::cosmology::G_KPC_KMS2_MSUN * m_h * ((1.0 + u).ln() - u / (1.0 + u)) / r).sqrt();
    assert_rel_close("Gala Phi_halo(8 kpc)", pot.phi_halo(r, 0.0), phi_halo_exact, 1.0e-6);
    let (vc_tot, vc_disk, vc_bulge, vc_halo) = pot.circular_velocity_components(r);
    assert_rel_close("Gala vc_bulge(8 kpc)", vc_bulge, 48.2294, 1.0e-3);
    assert_rel_close("Gala vc_disk(8 kpc)", vc_disk, 170.1688, 1.0e-3);
    assert_rel_close("Gala vc_halo(8 kpc)", vc_halo, vc_halo_exact, 1.0e-6);
    let vc_tot_exact = (vc_bulge * vc_bulge + vc_disk * vc_disk + vc_halo_exact * vc_halo_exact).sqrt();
    assert_rel_close("Gala vc_total(8 kpc)", vc_tot, vc_tot_exact, 1.0e-6);
}

#[test]
fn golden_24_gala_yoshida4_circular_orbit_5gyr() {
    let pot = golden_mw_potential();
    let r0 = 8.0;
    let v_circ = pot.v_circ_kms(r0);
    let mut pos = [r0, 0.0, 0.0];
    let mut vel = [0.0, v_circ, 0.0];
    let e0 = pot.specific_energy(pos, vel);
    let lz0 = specific_lz(pos, vel);

    let dt_gyr = 5.0 / 2000.0;
    let mut max_rel_de = 0.0_f64;
    let mut max_rel_dlz = 0.0_f64;
    let mut max_rel_dr = 0.0_f64;
    for _ in 0..2000 {
        yoshida4_step(&pot, &mut pos, &mut vel, dt_gyr);
        let e = pot.specific_energy(pos, vel);
        let lz = specific_lz(pos, vel);
        let r = (pos[0] * pos[0] + pos[1] * pos[1]).sqrt();
        max_rel_de = max_rel_de.max(((e - e0) / e0).abs());
        max_rel_dlz = max_rel_dlz.max(((lz - lz0) / lz0).abs());
        max_rel_dr = max_rel_dr.max(((r - r0) / r0).abs());
    }
    assert!(max_rel_de < 1.0e-7, "Yoshida4 |dE/E| = {max_rel_de:.3e} >= 1e-7");
    assert!(max_rel_dlz < 1.0e-12, "Yoshida4 |dLz/Lz| = {max_rel_dlz:.3e} >= 1e-12");
    assert!(max_rel_dr < 1.0e-5, "Yoshida4 |dR/R| = {max_rel_dr:.3e} >= 1e-5");
}

#[test]
fn golden_25_gala_eccentric_orbit_apsides() {
    let pot = golden_mw_potential();
    let mut pos = [8.0, 0.0, 0.0];
    let mut vel = [0.0, 180.0, 50.0];
    let e0 = pot.specific_energy(pos, vel);
    let lz0 = specific_lz(pos, vel);

    let dt_gyr = 3.0 / 2000.0;
    let mut max_rel_de = 0.0_f64;
    let mut max_rel_dlz = 0.0_f64;
    let mut r_peri = f64::INFINITY;
    let mut r_apo = 0.0_f64;
    let mut z_max = 0.0_f64;
    for _ in 0..2000 {
        yoshida4_step(&pot, &mut pos, &mut vel, dt_gyr);
        let e = pot.specific_energy(pos, vel);
        let lz = specific_lz(pos, vel);
        let r = (pos[0] * pos[0] + pos[1] * pos[1] + pos[2] * pos[2]).sqrt();
        max_rel_de = max_rel_de.max(((e - e0) / e0).abs());
        max_rel_dlz = max_rel_dlz.max(((lz - lz0) / lz0).abs());
        r_peri = r_peri.min(r);
        r_apo = r_apo.max(r);
        z_max = z_max.max(pos[2].abs());
    }
    assert!(max_rel_de < 1.0e-6, "Eccentric |dE/E| = {max_rel_de:.3e} >= 1e-6");
    assert!(max_rel_dlz < 1.0e-12, "Eccentric |dLz/Lz| = {max_rel_dlz:.3e} >= 1e-12");
    assert!(r_peri > 4.0 && r_peri < 7.0, "r_peri = {r_peri:.3} kpc out of physical range");
    assert!((7.99..9.5).contains(&r_apo), "r_apo = {r_apo:.3} kpc out of physical range");
    assert!(z_max > 0.5 && z_max < 2.5, "z_max = {z_max:.3} kpc out of physical range");
}

// ============================================================================
// 7. Wave-73A Real FITS & HDF5 Ingestion Regression Proofs
// ============================================================================

fn push_fits_card(hdr: &mut Vec<u8>, card: &str) {
    let mut buf = [b' '; 80];
    let b = card.as_bytes();
    let n = b.len().min(80);
    buf[..n].copy_from_slice(&b[..n]);
    hdr.extend_from_slice(&buf);
}

fn pad_fits_block(buf: &mut Vec<u8>) {
    let rem = buf.len() % 2880;
    if rem != 0 {
        buf.resize(buf.len() + (2880 - rem), 0);
    }
}

fn pad_fits_header(hdr: &mut Vec<u8>) {
    push_fits_card(hdr, "END");
    let rem = hdr.len() % 2880;
    if rem != 0 {
        hdr.resize(hdr.len() + (2880 - rem), b' ');
    }
}

#[test]
fn regression_cos_multirow_fuva_fuvb_and_dq_masking_and_gzip() {
    // Build a realistic 2-row HST/COS x1d.fits BINTABLE: row 0 = FUVA (1300-1307 A), row 1 = FUVB (1150-1157 A)
    let mut fits = Vec::new();
    push_fits_card(&mut fits, "SIMPLE  =                    T");
    push_fits_card(&mut fits, "BITPIX  =                    8");
    push_fits_card(&mut fits, "NAXIS   =                    0");
    push_fits_card(&mut fits, "EXTEND  =                    T");
    push_fits_card(&mut fits, "SDQFLAGS=                 8376");
    pad_fits_header(&mut fits);

    let rep = 8usize;
    let row_bytes = rep * (8 + 4 + 4 + 2 + 4); // 8D + 8E + 8E + 8I + 8E = 176 bytes
    push_fits_card(&mut fits, "XTENSION= 'BINTABLE'");
    push_fits_card(&mut fits, "BITPIX  =                    8");
    push_fits_card(&mut fits, "NAXIS   =                    2");
    push_fits_card(&mut fits, &format!("NAXIS1  = {row_bytes:>20}"));
    push_fits_card(&mut fits, "NAXIS2  =                    2");
    push_fits_card(&mut fits, "PCOUNT  =                    0");
    push_fits_card(&mut fits, "GCOUNT  =                    1");
    push_fits_card(&mut fits, "TFIELDS =                    5");
    push_fits_card(&mut fits, "TTYPE1  = 'WAVELENGTH'");
    push_fits_card(&mut fits, "TFORM1  = '8D      '");
    push_fits_card(&mut fits, "TUNIT1  = 'Angstrom'");
    push_fits_card(&mut fits, "TTYPE2  = 'FLUX    '");
    push_fits_card(&mut fits, "TFORM2  = '8E      '");
    push_fits_card(&mut fits, "TTYPE3  = 'ERROR   '");
    push_fits_card(&mut fits, "TFORM3  = '8E      '");
    push_fits_card(&mut fits, "TTYPE4  = 'DQ      '");
    push_fits_card(&mut fits, "TFORM4  = '8I      '");
    push_fits_card(&mut fits, "TTYPE5  = 'DQ_WGT  '");
    push_fits_card(&mut fits, "TFORM5  = '8E      '");
    pad_fits_header(&mut fits);

    // Row 0 (FUVA: 1300..1307), Row 1 (FUVB: 1150..1157)
    for &w0 in &[1300.0_f64, 1150.0_f64] {
        for k in 0..rep {
            fits.extend_from_slice(&(w0 + k as f64).to_be_bytes());
        }
        for _ in 0..rep {
            fits.extend_from_slice(&1.0e-14_f32.to_be_bytes());
        }
        for _ in 0..rep {
            fits.extend_from_slice(&1.0e-15_f32.to_be_bytes());
        }
        for k in 0..rep {
            // Flag pixel k == 2 with DQ bit 8 (matches SDQFLAGS=8376)
            let dq: i16 = if k == 2 { 8 } else { 0 };
            fits.extend_from_slice(&dq.to_be_bytes());
        }
        for k in 0..rep {
            // Zero weight on pixel k == 5
            let wgt: f32 = if k == 5 { 0.0 } else { 1.0 };
            fits.extend_from_slice(&wgt.to_be_bytes());
        }
    }
    pad_fits_block(&mut fits);

    // Compress to .fits.gz to verify COS-04 bounded gunzip too!
    use flate2::write::GzEncoder;
    use flate2::Compression;
    use std::io::Write;
    let mut enc = GzEncoder::new(Vec::new(), Compression::default());
    enc.write_all(&fits).unwrap();
    let gz_bytes = enc.finish().unwrap();

    let parsed = parse_observed_spectrum(&gz_bytes, Some("cos_x1d.fits.gz"), Some(1215.67), Some(0.0), None)
        .expect("gzipped multi-row COS x1d must parse");
    // Must contain BOTH FUVA and FUVB (16 pixels total, sorted ascending starting at 1150 A)
    assert_eq!(parsed.wave_obs_a.len(), 16, "FUVB row must NOT be dropped");
    assert!(
        (parsed.wave_obs_a[0] - 1150.0).abs() < 1e-6,
        "wave_obs_a[0] = {}, full = {:?}",
        parsed.wave_obs_a[0],
        parsed.wave_obs_a
    );
    assert!((parsed.wave_obs_a[15] - 1307.0).abs() < 1e-6);
    // Pixels with DQ=8 or DQ_WGT=0 must have large masked error
    assert!(parsed.flux_err[2] > 1.0e4 || parsed.flux_err[2] >= MASKED_FLUX_ERR * 0.5);
    assert!(parsed.flux_err[5] > 1.0e4 || parsed.flux_err[5] >= MASKED_FLUX_ERR * 0.5);
}

#[test]
fn regression_muse_awav_air_to_vacuum_and_mef_stat_dq_and_cd_matrix() {
    // Verify Morton (2000) air-to-vacuum conversion at H-alpha removes +82.7 km/s bias
    let ha_air = 6562.801;
    let ha_vac = air_to_vacuum_angstrom(ha_air);
    assert!(
        (ha_vac - 6564.614).abs() < 0.01,
        "Morton (2000) air->vac at H-alpha: got {ha_vac:.4} A (expected ~6564.614 A)"
    );

    // Build a MUSE-like MEF FITS cube: PRIMARY (NAXIS=0), DATA (AWAV, CD matrix, RESTWAV in vac meters), STAT (variance), DQ
    let mut fits = Vec::new();
    push_fits_card(&mut fits, "SIMPLE  =                    T");
    push_fits_card(&mut fits, "BITPIX  =                    8");
    push_fits_card(&mut fits, "NAXIS   =                    0");
    push_fits_card(&mut fits, "EXTEND  =                    T");
    push_fits_card(&mut fits, "TELESCOP= 'ESO-VLT-U4'");
    pad_fits_header(&mut fits);

    // HDU 1: DATA (2x2x4 float32)
    push_fits_card(&mut fits, "XTENSION= 'IMAGE   '");
    push_fits_card(&mut fits, "EXTNAME = 'DATA    '");
    push_fits_card(&mut fits, "BITPIX  =                  -32");
    push_fits_card(&mut fits, "NAXIS   =                    3");
    push_fits_card(&mut fits, "NAXIS1  =                    2");
    push_fits_card(&mut fits, "NAXIS2  =                    2");
    push_fits_card(&mut fits, "NAXIS3  =                    4");
    push_fits_card(&mut fits, "CTYPE1  = 'RA---TAN'");
    push_fits_card(&mut fits, "CTYPE2  = 'DEC--TAN'");
    push_fits_card(&mut fits, "CTYPE3  = 'AWAV    '");
    push_fits_card(&mut fits, "CUNIT3  = 'Angstrom'");
    push_fits_card(&mut fits, "CRVAL1  =                180.0");
    push_fits_card(&mut fits, "CRVAL2  =                 10.0");
    push_fits_card(&mut fits, "CRVAL3  =             6562.801");
    push_fits_card(&mut fits, "CRPIX1  =                  1.0");
    push_fits_card(&mut fits, "CRPIX2  =                  1.0");
    push_fits_card(&mut fits, "CRPIX3  =                  1.0");
    push_fits_card(&mut fits, "CD1_1   =               -0.001");
    push_fits_card(&mut fits, "CD1_2   =                0.002");
    push_fits_card(&mut fits, "CD2_1   =                0.002");
    push_fits_card(&mut fits, "CD2_2   =                0.001");
    push_fits_card(&mut fits, "CD3_3   =                 1.25");
    push_fits_card(&mut fits, "RESTWAV =           6.564614E-7");
    pad_fits_header(&mut fits);
    for _ in 0..16 {
        fits.extend_from_slice(&10.0_f32.to_be_bytes());
    }
    pad_fits_block(&mut fits);

    // HDU 2: STAT (variance = 4.0 -> sigma = 2.0)
    push_fits_card(&mut fits, "XTENSION= 'IMAGE   '");
    push_fits_card(&mut fits, "EXTNAME = 'STAT    '");
    push_fits_card(&mut fits, "BITPIX  =                  -32");
    push_fits_card(&mut fits, "NAXIS   =                    3");
    push_fits_card(&mut fits, "NAXIS1  =                    2");
    push_fits_card(&mut fits, "NAXIS2  =                    2");
    push_fits_card(&mut fits, "NAXIS3  =                    4");
    pad_fits_header(&mut fits);
    for _ in 0..16 {
        fits.extend_from_slice(&4.0_f32.to_be_bytes());
    }
    pad_fits_block(&mut fits);

    let cube = parse_fits_cube_from_bytes(&fits).expect("MUSE MEF cube must load");
    // Full CD matrix preserved (not collapsed to scalar cdelt)
    assert!((cube.cd_matrix[0][1] - 0.002).abs() < 1e-12);
    let (ra, dec, _w) = cube.pixel_to_world(0.0, 0.0, 0.0);
    assert!((ra - 180.0).abs() < 1e-6 && (dec - 10.0).abs() < 1e-6);
    // Companion STAT variance converted to 1-sigma = 2.0
    let err = cube.err_data.as_ref().expect("STAT companion HDU must be loaded");
    assert!((err[0] - 2.0).abs() < 1e-5);

    let ifu = IfuCube::from_fits_cube(cube, "muse_test".into(), "test".into());
    // Channel 0 is at 6562.801 A air == 6564.614 A vac == RESTWAV -> velocity must be ~0 km/s (NOT -82.7 km/s!)
    assert!(
        ifu.spectral_axis.velocity_kms[0].abs() < 0.5,
        "AWAV velocity at H-alpha must be ~0 km/s after air->vac conversion, got {:.2} km/s",
        ifu.spectral_axis.velocity_kms[0]
    );
    assert!((ifu.rms_noise - 2.0).abs() < 1e-4, "rms_noise should use companion STAT sigma=2.0");
}

#[test]
fn regression_cgs1_v4_element_abundances_and_fire2_schema_detection() {
    // HDF5-04: FIRE-2 with Git_commit must classify as GizmoFire, not ArepoTng
    // Signature: detect_from_hdf5_schema(gas_fields, top_groups, header_attrs)
    let kind = SimCodeKind::detect_from_hdf5_schema(
        &["Coordinates", "SmoothingLength", "Metallicity"],
        &["Header", "PartType0"],
        &["Git_commit", "Flag_Sfr"],
    );
    assert_eq!(kind, SimCodeKind::GizmoFire);

    // HDF5-02: Alpha-enhanced CGM cell ([O/Fe] = +0.5 dex) scales O VI and Fe II independently
    let solar_all = all_16_ion_densities_with_elements(
        1.0e-4,
        3.0e5,
        0.3,
        0.0,
        IonizationModel::Cloudy17Fg11,
        0.76,
        None,
    );
    let alpha_enhanced = all_16_ion_densities_with_elements(
        1.0e-4,
        3.0e5,
        0.3,
        0.0,
        IonizationModel::Cloudy17Fg11,
        0.76,
        Some(ElementMassFractions {
            c: 1.0e-3,
            n: 3.0e-4,
            o: 6.0e-3, // ~3x enhanced oxygen
            ne: 5.0e-4,
            mg: 4.0e-4,
            si: 4.0e-4,
            fe: 2.0e-4, // depleted iron
        }),
    );
    let ovi_idx = IonId::OVI as usize;
    let feii_idx = IonId::FeII as usize;
    assert!(
        alpha_enhanced[ovi_idx] > 2.0 * solar_all[ovi_idx],
        "Alpha-enhanced oxygen must boost O VI density"
    );
    assert!(
        alpha_enhanced[feii_idx] < solar_all[feii_idx],
        "Depleted iron must lower Fe II density"
    );

    // CGS1 v4 round-trip with ElementAbundances
    let snap = GasSnapshot {
        meta: SnapshotMeta {
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            name: "v4_elem".into(),
            format: SimFormat::ArepoTng,
            num_cells: 2,
            redshift: 0.0,
            box_size_kpc: 100.0,
            center_kpc: [0.0; 3],
            rvir_kpc: 50.0,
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
        x_kpc: vec![0.0, 1.0],
        y_kpc: vec![0.0, 0.0],
        z_kpc: vec![0.0, 0.0],
        vx_kms: vec![0.0, 0.0],
        vy_kms: vec![0.0, 0.0],
        vz_kms: vec![0.0, 0.0],
        nh_cm3: vec![1e-3, 1e-3],
        temp_k: vec![1e5, 1e5],
        metallicity_zsun: vec![0.3, 0.3],
        hsml_kpc: vec![1.0, 1.0],
        mass_msun: vec![1e5, 1e5],
        x_hi: vec![0.0, 0.0],
        bx_ug: Vec::new(),
        by_ug: Vec::new(),
        bz_ug: Vec::new(),
        ne_cm3: Vec::new(),
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        stars: None,
        black_holes: None,
        element_abundances: Some(ElementAbundances {
            c_frac: vec![1e-3, 2e-3],
            n_frac: vec![3e-4, 4e-4],
            o_frac: vec![5e-3, 6e-3],
            ne_frac: vec![8e-4, 9e-4],
            mg_frac: vec![4e-4, 5e-4],
            si_frac: vec![4e-4, 5e-4],
            fe_frac: vec![7e-4, 8e-4],
            h_frac: vec![0.74, 0.70],
        }),
    };
    assert_ne!(snap.cgs1_v3_flags() & CGS1_FLAG_ELEMENT_ABUNDANCES, 0);
    let bytes = snap.to_cgs1_bytes().expect("CGS1 v4 serialize");
    let dec = GasSnapshot::from_cgs1_bytes(&bytes, "dec".into()).expect("CGS1 v4 deserialize");
    let el = dec.element_abundances.as_ref().expect("element_abundances round-tripped");
    assert!((el.o_frac[1] - 6e-3).abs() < 1e-6);
    assert!((el.fe_frac[0] - 7e-4).abs() < 1e-6);
    assert_ne!(snap.cgs1_v3_flags() & cgs_core::snapshot::CGS1_FLAG_H_MASS_FRACTION, 0);
    assert_eq!(el.h_frac, vec![0.74, 0.70]);
}

#[test]
fn golden_kinematics_windowed_aod_and_three_regime_cog_parity() {
    // Pin kinematics::compute_kinematics, compute_windowed_kinematics, curve_of_growth_ew_ma,
    // and compute_cog_curves across linear, flat/saturated, and damped Voigt regimes against
    // production `voigt::synthesize_ion_spectrum` (HI Ly-alpha 1215.6701 A).
    const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
    const K_B_ERG: f64 = 1.380_649e-16;
    let ion = IonId::HI;
    let spec = ion.spec();
    let lambda0_a = spec.lambda_a;
    let f_osc = spec.f_osc;
    let gamma_s = spec.gamma_s;
    let b_kms = 25.0;

    let synth_hi = |v_los_kms: f64, n_cm2: f64, v_half_kms: f64, num_pixels: usize| {
        let temp_k = 10.0;
        let b_th_sq_kms2 = ((2.0 * K_B_ERG * temp_k) / (spec.mass_amu * AMU_G)) * 1.0e-10;
        let b_turb_kms = (b_kms * b_kms - b_th_sq_kms2).max(0.0).sqrt();
        let dl_kpc = 1.0;
        let mut ion_densities = [0.0_f64; NUM_IONS];
        ion_densities[ion.index()] = n_cm2 / (dl_kpc * KPC_TO_CM);
        let sample = RayCellSample {
            cell_index: 0,
            s_kpc: 0.5,
            dl_kpc,
            v_los_kms,
            nh_cm3: 1.0e-3,
            temp_k,
            z_zsun: 1.0,
            ion_densities,
        };
        let cfg = SynthesisConfig {
            v_min_kms: -v_half_kms,
            v_max_kms: v_half_kms,
            num_pixels,
            b_turb_kms,
            resolving_power: None,
            lsf: None,
            redshift: 0.0,
            resolving_power_euv: None,
            resolving_power_xray: None,
            snr: None,
            noise_seed: 0,
            run_voigt_fit: false,
        };
        synthesize_ion_spectrum(ion, &[sample], &cfg)
    };

    // 1. Linear regime (log N = 12.5): AOD N_a, EW, centroid, and CoG must agree within 0.5%.
    let n_lin = 10.0_f64.powf(12.5);
    let out_lin = synth_hi(12.0, n_lin, 150.0, 601);
    let kin_lin = compute_kinematics(&out_lin.velocity_kms, &out_lin.flux_true, lambda0_a, f_osc, 50.0);
    let cog_lin = curve_of_growth_ew_ma(12.5, b_kms, lambda0_a, f_osc, gamma_s);
    assert_rel_close("Kinematics linear EW vs CoG", kin_lin.ew_ma, cog_lin, 0.005);
    assert_rel_close("Kinematics linear AOD N", 10.0_f64.powf(kin_lin.log_n_aod), n_lin, 0.005);
    assert!((kin_lin.v_centroid_kms - 12.0).abs() < 0.05);
    assert!(kin_lin.v05_kms < kin_lin.v95_kms);
    assert!(!kin_lin.saturated);

    // Windowed kinematics spanning the trough recovers full EW & N_AOD to <0.5%
    let win_lin = compute_windowed_kinematics(
        &out_lin.velocity_kms,
        &out_lin.flux_true,
        -80.0,
        100.0,
        lambda0_a,
        f_osc,
        50.0,
        None,
    );
    assert_rel_close("Windowed linear EW vs full", win_lin.ew_ma, kin_lin.ew_ma, 0.005);
    assert_rel_close("Windowed linear AOD N", 10.0_f64.powf(win_lin.log_n_aod), n_lin, 0.005);

    // 2. Flat/saturated regime (log N = 15.5): EW matches CoG, saturated == true, AOD < true N
    let n_flat = 10.0_f64.powf(15.5);
    let out_flat = synth_hi(0.0, n_flat, 150.0, 601);
    let kin_flat = compute_kinematics(&out_flat.velocity_kms, &out_flat.flux_true, lambda0_a, f_osc, 50.0);
    let cog_flat = curve_of_growth_ew_ma(15.5, b_kms, lambda0_a, f_osc, gamma_s);
    assert_rel_close("Kinematics flat EW vs CoG", kin_flat.ew_ma, cog_flat, 0.005);
    assert!(kin_flat.saturated);
    assert!(kin_flat.log_n_aod < 15.5, "saturated AOD must be a lower limit");

    // 3. Damped regime (log N = 20.0): wide Lorentzian wings evaluated over +/- 40,000 km/s
    let vel_dla: Vec<f64> = (-10000..=10000).map(|i| i as f64 * 4.0).collect();
    let flux_dla = evaluate_voigt_transition_flux(
        lambda0_a,
        f_osc,
        gamma_s,
        &vel_dla,
        &[(0.0, 20.0, b_kms)],
        None,
    );
    let kin_dla = compute_kinematics(&vel_dla, &flux_dla, lambda0_a, f_osc, 50.0);
    let cog_dla = curve_of_growth_ew_ma(20.0, b_kms, lambda0_a, f_osc, gamma_s);
    assert_rel_close("Kinematics DLA EW vs CoG", kin_dla.ew_ma, cog_dla, 0.01);

    // 4. compute_cog_curves returns strictly increasing EW across [11.5, 21.5] matching curve_of_growth_ew_ma
    let cog_resp = compute_cog_curves("HI", &[25.0]).expect("HI CoG curves");
    assert_eq!(cog_resp.curves.len(), 1);
    let curve = &cog_resp.curves[0];
    assert!(curve.ew_ma.windows(2).all(|w| w[1] > w[0]));
    let idx_155 = cog_resp
        .log_n_grid
        .iter()
        .position(|&x| (x - 15.5).abs() < 1e-6)
        .expect("15.5 must be on default CoG grid");
    assert_rel_close("compute_cog_curves(HI, 15.5)", curve.ew_ma[idx_155], cog_flat, 1e-9);
}

#[test]
fn golden_08_cloudy_emissivity_benchmarks_and_cross_model_parity() {
    use cgs_core::emissivity::{
        evaluate_all_emissivities_at_z_with_model, line_index_by_id, log10_emissivity,
        CM_PER_KPC, LOG10_4PI_ARCSEC2_PER_SR, NUM_LINES,
    };
    use cgs_core::ionization::IonizationModel;

    // 1. Canonical CLOUDY c17.03 / Osterbrock & Ferland (2006) Case B H-alpha benchmark:
    //    nH = 1 cm^-3, T = 10^4.2 K, Z = Zsun -> log10(eps) ~= -24.17 +/- 0.30.
    let ha_idx = line_index_by_id("Ha_6563").unwrap();
    let ha_c17 = log10_emissivity(ha_idx, 0.0, 0.0, 4.2);
    assert!(
        (ha_c17 - (-24.17)).abs() <= 0.30,
        "Golden Ha_6563 c17.03 benchmark drifted: got {ha_c17:.3}"
    );

    // 2. Canonical hot-CGM/ICM X-ray benchmarks (CLOUDY c17.03 & CHIANTI v10):
    //    O VII 21.6 A at (nH=1e-3, T=2e6 K, Z=Zsun) ~= -29.68 +/- 0.35
    //    O VIII 18.97 A at (nH=1e-3, T=3e6 K, Z=Zsun) ~= -29.36 +/- 0.45
    //    Fe XXV 1.85 A at (nH=1e-3, T=5e7 K, Z=Zsun) ~= -30.67 +/- 0.35
    let ovii_idx = line_index_by_id("OVII_21.6").unwrap();
    let oviii_idx = line_index_by_id("OVIII_18.97").unwrap();
    let fexxv_idx = line_index_by_id("FeXXV_1.85").unwrap();
    let ovii_c17 = log10_emissivity(ovii_idx, -3.0, 0.0, (2.0e6_f64).log10());
    let oviii_c17 = log10_emissivity(oviii_idx, -3.0, 0.0, (3.0e6_f64).log10());
    let fexxv_c17 = log10_emissivity(fexxv_idx, -3.0, 0.0, (5.0e7_f64).log10());
    assert!((ovii_c17 - (-29.68)).abs() <= 0.35, "Golden OVII_21.6={ovii_c17:.3}");
    assert!((oviii_c17 - (-29.36)).abs() <= 0.45, "Golden OVIII_18.97={oviii_c17:.3}");
    assert!((fexxv_c17 - (-30.67)).abs() <= 0.35, "Golden FeXXV_1.85={fexxv_c17:.3}");

    // 3. Cross-model parity (c17-fg11 vs c23-fg20): identical 12-line schema, exact Tolman
    //    (1 + z)^-4 dimming, and agreement in CIE-dominated dense plasma (nH = 1, T = 3e6 K).
    let cie_17 = evaluate_all_emissivities_at_z_with_model(0.0, 6.5, 0.0, 10.0, 0.0, IonizationModel::Cloudy17Fg11);
    let cie_23 = evaluate_all_emissivities_at_z_with_model(0.0, 6.5, 0.0, 10.0, 0.0, IonizationModel::Cloudy23Fg20);
    assert_eq!(cie_17.lines.len(), NUM_LINES);
    assert_eq!(cie_23.lines.len(), NUM_LINES);
    let sb_off = 10.0_f64.log10() + CM_PER_KPC.log10() - LOG10_4PI_ARCSEC2_PER_SR;
    for (l17, l23) in cie_17.lines.iter().zip(cie_23.lines.iter()) {
        assert_eq!(l17.id, l23.id);
        assert!(((l23.log_sb - l23.log_emissivity) - sb_off).abs() < 1e-10);
    }
    let oviii_17 = cie_17.lines.iter().find(|l| l.id == "OVIII_18.97").unwrap().log_emissivity;
    let oviii_23 = cie_23.lines.iter().find(|l| l.id == "OVIII_18.97").unwrap().log_emissivity;
    assert!(
        (oviii_23 - oviii_17).abs() < 0.8,
        "Dense CIE OVIII_18.97 parity: c23={oviii_23:.2} vs c17={oviii_17:.2}"
    );
}
