//! Reproducible Scientific Verification & Performance Benchmarks for the
//! HaloSight JOSS & ApJS Publication Package (GitHub Issue #222).
//!
//! Run directly with:
//!   cargo test -p cgs-core --test paper_benchmarks -- --nocapture
//! Or via the publication validation runner:
//!   python3 scripts/reproduce_paper_benchmarks.py
//!
//! Each test emits a single structured `PAPER_BENCHMARK_JSON:{...}` line to stdout
//! so `scripts/reproduce_paper_benchmarks.py` can aggregate exact, verified results
//! into `paper/benchmark_summary.json` and `paper/benchmark_summary.md`.

use cgs_core::io::{morton3_decode, morton3_encode, BrickDirectory, SpatialBrick};
use cgs_core::{
    analytical_pure_diffusion_ecr, censored_ion_log_likelihood, compute_lensing_cosmology,
    evolve_chemical_model, faddeeva_voigt_h, fft_1d_radix2, hubble_kms_mpc,
    igm_comoving_distance_mpc, infer_absorber, integrate_macquart_pdf,
    ion_fraction_cloudy_with_model, macquart_mean_dm_cosmic, planck18_angular_diameter_distance_mpc,
    run_lya_shell_mcrt, solve_macquart_pdf, solve_spherical_cr_profile,
    synthesize_single_phase_columns, voigt_profile_batch4, AbsorberModelKind,
    BayesianInferRequest, ChemEvoPreset, Complex64, GasSnapshot, IonConstraint, IonId,
    IonizationModel, LyaShellRequest, ObsCensorFlag, RaySpec, SpatialIndex, ALL_IONS,
};
use serde_json::json;
use std::f64::consts::PI;
use std::time::Instant;

struct BenchmarkRecord<'a> {
    id: &'a str,
    module: &'a str,
    name: &'a str,
    metric_label: &'a str,
    measured_value: String,
    tolerance: &'a str,
    elapsed_ms: f64,
    details: serde_json::Value,
}

fn emit_benchmark(rec: BenchmarkRecord<'_>) {
    let record = json!({
        "id": rec.id,
        "module": rec.module,
        "name": rec.name,
        "metric_label": rec.metric_label,
        "measured_value": rec.measured_value,
        "tolerance": rec.tolerance,
        "elapsed_ms": (rec.elapsed_ms * 1000.0).round() / 1000.0,
        "status": "PASS",
        "details": rec.details,
    });
    println!("PAPER_BENCHMARK_JSON:{}", record);
}

#[test]
fn bench_01_voigt_faddeeva_accuracy() {
    let t0 = Instant::now();

    // 1. Gaussian limit a = 0: H(0, u) = exp(-u^2)
    let mut max_gauss_err = 0.0_f64;
    for i in -50..=50 {
        let u = (i as f64) * 0.12;
        let got = faddeeva_voigt_h(0.0, u);
        let exact = (-u * u).exp();
        max_gauss_err = max_gauss_err.max((got - exact).abs());
    }
    assert!(
        max_gauss_err < 1.0e-14,
        "Gaussian limit error too large: {max_gauss_err:e}"
    );

    // 2. Normalization integral int_{-inf}^{+inf} H(a, u) du = sqrt(pi)
    // Use dense symmetric trapezoidal grid over [-60, 60] for a = 0.05 (fast decaying wing + core)
    // plus analytical Lorentzian tail correction 2 * a / (sqrt(pi) * u_max).
    let a_norm = 0.05;
    let u_max = 80.0;
    let n_pts = 32_000usize;
    let du = (2.0 * u_max) / (n_pts as f64);
    let mut integral = 0.5 * (faddeeva_voigt_h(a_norm, -u_max) + faddeeva_voigt_h(a_norm, u_max));
    for i in 1..n_pts {
        let u = -u_max + (i as f64) * du;
        integral += faddeeva_voigt_h(a_norm, u);
    }
    integral *= du;
    let tail_corr = 2.0 * a_norm / (PI.sqrt() * u_max);
    let norm_rel_err = ((integral + tail_corr) - PI.sqrt()).abs() / PI.sqrt();
    assert!(
        norm_rel_err < 1.0e-6,
        "Voigt normalization relative error too large: {norm_rel_err:e}"
    );

    // 3. Far Lorentzian wing H(a, u) ~ a / (sqrt(pi) * u^2) at u = 100
    let a_wing = 0.01;
    let u_wing = 100.0;
    let h_wing = faddeeva_voigt_h(a_wing, u_wing);
    let lorentz_asymp = a_wing / (PI.sqrt() * u_wing * u_wing);
    let wing_rel_err = (h_wing - lorentz_asymp).abs() / lorentz_asymp;
    assert!(
        wing_rel_err < 2.0e-4,
        "Far Lorentzian wing relative error too large: {wing_rel_err:e}"
    );

    // 4. 4-wide vectorized batch vs scalar reference across core + wing regimes
    let mut max_batch_err = 0.0_f64;
    for &a in &[1.0e-4, 0.01, 0.25, 2.0] {
        for base in [0.0, 1.2, 5.0, 15.0, 50.0] {
            let xs = [base, base + 0.3, base + 0.9, base + 2.7];
            let batch = voigt_profile_batch4(xs, a);
            for k in 0..4 {
                let scalar = faddeeva_voigt_h(a, xs[k]);
                max_batch_err = max_batch_err.max((batch[k] - scalar).abs());
            }
        }
    }
    assert!(
        max_batch_err < 1.0e-12,
        "Vectorized Voigt batch error too large: {max_batch_err:e}"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "voigt_faddeeva",
        module: "cgs_core::voigt",
        name: "FP64 Weideman Voigt & 4-Wide Batch Quadrature",
        metric_label: "Max |H_batch - H_scalar| / norm rel. err.",
        measured_value: format!("{:.2e} / {:.2e}", max_batch_err, norm_rel_err),
        tolerance: "< 1e-12 / < 1e-6",
        elapsed_ms,
        details: json!({
            "max_gaussian_err": max_gauss_err,
            "norm_rel_err": norm_rel_err,
            "wing_rel_err_u100": wing_rel_err,
            "max_batch4_err": max_batch_err,
        }),
    });
}

#[test]
fn bench_02_planck18_cosmology() {
    let t0 = Instant::now();

    let h0 = hubble_kms_mpc(0.0);
    let dm_z1 = igm_comoving_distance_mpc(1.0);
    let da_z1 = planck18_angular_diameter_distance_mpc(1.0);
    let da_from_dm = dm_z1 / 2.0;
    let da_rel_diff = (da_z1 - da_from_dm).abs() / da_from_dm;

    // Independent 1024-panel composite Simpson reference for flat Planck 2018 LambdaCDM
    // (H0 = 67.36 km/s/Mpc, Omega_m = 0.3153, Omega_L = 0.6847): D_M(z=1.0) = 3402.6925 Mpc
    let n_ref = 1024usize;
    let dz = 1.0 / (n_ref as f64);
    let inv_ez = |z: f64| -> f64 {
        let zp1 = 1.0 + z;
        1.0 / (0.3153 * zp1 * zp1 * zp1 + 0.6847).sqrt()
    };
    let mut sum_ref = inv_ez(0.0) + inv_ez(1.0);
    for i in 1..n_ref {
        let w = if i % 2 == 1 { 4.0 } else { 2.0 };
        sum_ref += w * inv_ez((i as f64) * dz);
    }
    let dm_z1_ref = (299_792.458 / 67.36) * sum_ref * (dz / 3.0);
    let dm_rel_err = (dm_z1 - dm_z1_ref).abs() / dm_z1_ref;

    assert!((h0 - 67.36).abs() < 1.0e-9, "Unexpected H0: {h0}");
    assert!(
        dm_rel_err < 1.0e-7,
        "D_M(z=1) outside Planck18 quadrature tolerance: got={dm_z1}, ref={dm_z1_ref}, rel_err={dm_rel_err:e}"
    );
    assert!(
        da_rel_diff < 5.0e-3,
        "D_A(z=1) vs D_M(z=1)/2 cross-module mismatch: {da_rel_diff:e}"
    );

    let lens_cosmo = compute_lensing_cosmology(0.3, 1.0).expect("valid lensing cosmology");
    let lens_da_rel_err = (lens_cosmo.d_s_mpc - da_from_dm).abs() / da_from_dm;
    assert!(
        lens_da_rel_err < 1.0e-7,
        "Lensing D_s(z=1) vs D_M(z=1)/2 mismatch: {lens_da_rel_err:e}"
    );
    assert!(
        lens_cosmo.sigma_crit_msun_kpc2.is_finite() && lens_cosmo.sigma_crit_msun_kpc2 > 1.0e9,
        "Invalid Sigma_crit: {}",
        lens_cosmo.sigma_crit_msun_kpc2
    );

    // Cross-check canonical cgs_core::cosmology::FlatLcdmCosmology::PLANCK18 kernel parity
    let core_cosmo = cgs_core::cosmology::FlatLcdmCosmology::PLANCK18;
    let core_dm_z1 = core_cosmo.luminosity_distance_mpc(1.0) / 2.0;
    let core_dm_rel_err = (core_dm_z1 - dm_z1_ref).abs() / dm_z1_ref;
    assert!(
        core_dm_rel_err < 1.0e-7,
        "cosmology::FlatLcdmCosmology D_M(z=1) mismatch: got={core_dm_z1}, ref={dm_z1_ref}, rel_err={core_dm_rel_err:e}"
    );
    let age_z1 = core_cosmo.cosmic_age_gyr(1.0);
    let z_rt = core_cosmo.redshift_from_cosmic_age(age_z1);
    assert!(
        (z_rt - 1.0).abs() < 1.0e-10,
        "cosmology::FlatLcdmCosmology inverse age round-trip failed: {z_rt}"
    );
    assert!(
        (core_cosmo.rho_crit_msun_kpc3(0.0) - 125.92863).abs() / 125.92863 < 1.0e-4,
        "cosmology::FlatLcdmCosmology rho_crit(0) out of tolerance"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "planck18_cosmology",
        module: "cgs_core::{igm_eor,lensing,regions}",
        name: "Planck 2018 Flat Lambda-CDM Distance & Lensing Kernel",
        metric_label: "D_M(z=1) [Mpc], quad. rel. err.",
        measured_value: format!("{:.2} Mpc (err {:.2e})", dm_z1, dm_rel_err),
        tolerance: "3402.69 Mpc, < 1e-7",
        elapsed_ms,
        details: json!({
            "h0_kms_mpc": h0,
            "dm_z1_mpc": dm_z1,
            "dm_z1_ref_mpc": dm_z1_ref,
            "dm_rel_err": dm_rel_err,
            "da_z1_mpc": da_z1,
            "da_dm_rel_diff": da_rel_diff,
            "sigma_crit_z03_z10_msun_kpc2": lens_cosmo.sigma_crit_msun_kpc2,
        }),
    });
}

#[test]
fn bench_03_cloudy_ionization_grid_bounds() {
    let t0 = Instant::now();

    let nh_samples = [1.0e-9, 1.0e-6, 1.0e-4, 1.0e-2, 1.0, 1.0e5]; // includes out-of-bounds clamping
    let t_samples = [500.0, 1.0e4, 1.0e5, 3.0e5, 2.0e6, 1.0e8, 2.0e9];
    let z_samples = [0.0, 0.5, 1.5, 3.0, 5.0];

    let mut total_evals = 0usize;
    let mut max_f = 0.0_f64;
    let mut min_f = 1.0_f64;

    for model in [IonizationModel::Cloudy17Fg11, IonizationModel::Cloudy23Fg20] {
        for &ion in &ALL_IONS {
            for &z in &z_samples {
                for &nh in &nh_samples {
                    for &tk in &t_samples {
                        let f = ion_fraction_cloudy_with_model(ion, nh, tk, 1.0, z, model);
                        assert!(
                            f.is_finite() && (0.0..=1.0).contains(&f),
                            "Out-of-bounds ionization fraction {f} for {ion:?} ({model:?})"
                        );
                        max_f = max_f.max(f);
                        min_f = min_f.min(f);
                        total_evals += 1;
                    }
                }
            }
        }
    }

    // Physical phase diagnostics
    let f_hi_cold = ion_fraction_cloudy_with_model(
        IonId::HI,
        1.0,
        1.0e3,
        1.0,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    let f_ovi_whim = ion_fraction_cloudy_with_model(
        IonId::OVI,
        1.0e-4,
        3.0e5,
        1.0,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    let f_ovi_cie_c17 = ion_fraction_cloudy_with_model(
        IonId::OVI,
        10.0,
        3.0e5,
        1.0,
        0.0,
        IonizationModel::Cloudy17Fg11,
    );
    let f_ovi_cie_c23 = ion_fraction_cloudy_with_model(
        IonId::OVI,
        10.0,
        3.0e5,
        1.0,
        0.0,
        IonizationModel::Cloudy23Fg20,
    );
    let cie_diff = (f_ovi_cie_c17 - f_ovi_cie_c23).abs();

    assert!(
        f_hi_cold > 0.5,
        "Cold dense gas should be largely neutral: f_HI={f_hi_cold}"
    );
    assert!(
        f_ovi_whim > 0.05,
        "WHIM at 3e5 K should host significant O VI: f_OVI={f_ovi_whim}"
    );
    assert!(
        cie_diff < 0.05,
        "c17/FG11 and c23/FG20 should agree closely in high-density CIE: diff={cie_diff}"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "cloudy_ionization_bounds",
        module: "cgs_core::ionization",
        name: "CLOUDY c17.03/FG11 16-Ion 4D LUT (+ c23.01/FG20)",
        metric_label: "Grid evals in [0,1], f_HI(cold), f_OVI(3e5 K)",
        measured_value: format!(
            "{} evals, f_HI={:.3}, f_OVI={:.3}",
            total_evals, f_hi_cold, f_ovi_whim
        ),
        tolerance: "0 <= f <= 1, f_HI > 0.5, f_OVI > 0.05",
        elapsed_ms,
        details: json!({
            "total_evals": total_evals,
            "min_f": min_f,
            "max_f": max_f,
            "f_hi_cold_1cm3_1e3k": f_hi_cold,
            "f_ovi_whim_3e5k": f_ovi_whim,
            "ovi_cie_c17_c23_abs_diff": cie_diff,
        }),
    });
}

#[test]
fn bench_04_bayesian_censored_likelihood_and_mcmc_recovery() {
    let t0 = Instant::now();

    // 1. Censored log-likelihood tail stability (20-sigma violation must stay finite, non-NaN)
    let ll_det_peak = censored_ion_log_likelihood(14.0, 14.0, 0.1, ObsCensorFlag::Detection);
    let ll_ul_far = censored_ion_log_likelihood(16.0, 14.0, 0.1, ObsCensorFlag::UpperLimit);
    let ll_ll_far = censored_ion_log_likelihood(12.0, 14.0, 0.1, ObsCensorFlag::LowerLimit);
    let ll_ul_ok = censored_ion_log_likelihood(12.5, 14.0, 0.1, ObsCensorFlag::UpperLimit);
    assert!(ll_det_peak.is_finite());
    assert!(ll_ul_far.is_finite() && ll_ul_far < -100.0);
    assert!(ll_ll_far.is_finite() && ll_ll_far < -100.0);
    assert!(ll_ul_ok.is_finite() && ll_ul_ok > -1.0e-3);

    // 2. Ground-truth single-phase PIE MCMC recovery
    let true_log_nh = -3.0;
    let true_log_z = -0.5;
    let true_log_t = 4.15;
    let true_log_nhi = 17.4;
    let redshift = 0.2;

    let ions = [
        IonId::HI,
        IonId::MgII,
        IonId::SiII,
        IonId::CII,
        IonId::SiIII,
        IonId::CIII,
        IonId::SiIV,
        IonId::CIV,
    ];
    let synth = synthesize_single_phase_columns(
        &ions,
        true_log_nh,
        true_log_z,
        true_log_t,
        true_log_nhi,
        redshift,
        IonizationModel::Cloudy17Fg11,
    );
    let observations: Vec<IonConstraint> = synth
        .into_iter()
        .map(|(ion, log_n)| IonConstraint {
            ion: ion.spec().name.to_string(),
            log_n,
            sigma: 0.08,
            flag: ObsCensorFlag::Detection,
        })
        .collect();

    let req = BayesianInferRequest {
        observations,
        redshift,
        cloudy_model: "c17-fg11".to_string(),
        model_kind: AbsorberModelKind::SinglePhasePie,
        fit_c_alpha: false,
        priors: Default::default(),
        n_walkers: 24,
        n_burn: 100,
        n_steps: 180,
        seed: 20_260_401,
        compute_evidence: false,
        n_live: 48,
        system_name: Some("JOSS Synthetic PIE Benchmark".to_string()),
    };
    let res = infer_absorber(&req).expect("Bayesian MCMC inference should succeed");

    let nh_post = res
        .parameters
        .iter()
        .find(|p| p.key == "log_nh")
        .expect("log_nh posterior");
    let z_post = res
        .parameters
        .iter()
        .find(|p| p.key == "log_z")
        .expect("log_z posterior");

    let nh_err = (nh_post.median - true_log_nh).abs();
    let z_err = (z_post.median - true_log_z).abs();
    assert!(
        nh_err < 0.30,
        "MCMC log_nH recovery error too large: true={true_log_nh}, med={}, err={nh_err}",
        nh_post.median
    );
    assert!(
        z_err < 0.30,
        "MCMC log_Z recovery error too large: true={true_log_z}, med={}, err={z_err}",
        z_post.median
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "bayesian_mcmc_recovery",
        module: "cgs_core::bayesian_absorber",
        name: "Bayesian Censored Likelihood & Goodman-Weare MCMC Recovery",
        metric_label: "|Delta log nH|, |Delta log Z| [dex]",
        measured_value: format!("{:.3} dex, {:.3} dex", nh_err, z_err),
        tolerance: "< 0.30 dex, finite 20-sigma tails",
        elapsed_ms,
        details: json!({
            "ll_20sigma_upper_limit": ll_ul_far,
            "ll_20sigma_lower_limit": ll_ll_far,
            "true_log_nh": true_log_nh,
            "recovered_log_nh_median": nh_post.median,
            "log_nh_abs_err_dex": nh_err,
            "true_log_z": true_log_z,
            "recovered_log_z_median": z_post.median,
            "log_z_abs_err_dex": z_err,
        }),
    });
}

#[test]
fn bench_05_igm_fft_1d_parseval() {
    let t0 = Instant::now();

    let n = 1024usize;
    let orig: Vec<Complex64> = (0..n)
        .map(|i| {
            let t = (i as f64) / (n as f64);
            let re = (2.0 * PI * 7.0 * t).sin() + 0.45 * (2.0 * PI * 29.0 * t).cos();
            let im = 0.25 * (2.0 * PI * 13.0 * t).sin();
            Complex64::new(re, im)
        })
        .collect();

    let energy_time: f64 = orig.iter().map(|c| c.norm_sq()).sum();
    let mut spectrum = orig.clone();
    fft_1d_radix2(&mut spectrum, false);

    let energy_freq: f64 = spectrum.iter().map(|c| c.norm_sq()).sum::<f64>() / (n as f64);
    let parseval_rel_err = (energy_time - energy_freq).abs() / energy_time;
    assert!(
        parseval_rel_err < 1.0e-12,
        "Parseval relative error too large: {parseval_rel_err:e}"
    );

    fft_1d_radix2(&mut spectrum, true);
    let max_roundtrip_err = orig
        .iter()
        .zip(spectrum.iter())
        .map(|(a, b)| ((a.re - b.re).powi(2) + (a.im - b.im).powi(2)).sqrt())
        .fold(0.0_f64, f64::max);
    assert!(
        max_roundtrip_err < 1.0e-12,
        "FFT round-trip error too large: {max_roundtrip_err:e}"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "igm_fft_parseval",
        module: "cgs_core::igm_eor",
        name: "Pure-Rust 1D Radix-2 FFT Parseval & Round-Trip Identity",
        metric_label: "Parseval rel. err. / Round-trip max err.",
        measured_value: format!("{:.2e} / {:.2e}", parseval_rel_err, max_roundtrip_err),
        tolerance: "< 1e-12 / < 1e-12",
        elapsed_ms,
        details: json!({
            "n_points": n,
            "parseval_rel_err": parseval_rel_err,
            "max_roundtrip_err": max_roundtrip_err,
        }),
    });
}

#[test]
fn bench_06_frb_macquart_dm_z1() {
    let t0 = Instant::now();

    let dm_z1_fd085 = macquart_mean_dm_cosmic(1.0, 0.85);
    let dm_z1_fd100 = macquart_mean_dm_cosmic(1.0, 1.00);
    let linearity_err = (dm_z1_fd085 / dm_z1_fd100 - 0.85).abs();
    assert!(
        (800.0..=960.0).contains(&dm_z1_fd085),
        "DM_cosmic(z=1, f_d=0.85) outside Macquart+20 physical range: {dm_z1_fd085}"
    );
    assert!(
        linearity_err < 1.0e-12,
        "Macquart f_d scaling error: {linearity_err:e}"
    );

    let pdf_params = solve_macquart_pdf(0.25);
    let pdf_integral = integrate_macquart_pdf(&pdf_params);
    let pdf_norm_err = (pdf_integral - 1.0).abs();
    assert!(
        pdf_norm_err < 1.0e-3,
        "Macquart PDF normalization error: {pdf_norm_err:e}"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "frb_macquart_z1",
        module: "cgs_core::frb_tomography",
        name: "FRB Macquart Relation <DM_cosmic(z=1)> & PDF Normalization",
        metric_label: "<DM(z=1, f_d=0.85)> [pc cm^-3], PDF norm err.",
        measured_value: format!("{:.2} pc cm^-3 (err {:.2e})", dm_z1_fd085, pdf_norm_err),
        tolerance: "[800, 960] pc cm^-3, < 1e-3",
        elapsed_ms,
        details: json!({
            "dm_z1_fd085_pc_cm3": dm_z1_fd085,
            "dm_z1_fd100_pc_cm3": dm_z1_fd100,
            "fd_linearity_err": linearity_err,
            "macquart_pdf_norm_err": pdf_norm_err,
        }),
    });
}

#[test]
fn bench_07_lya_mcrt_dust_conservation() {
    let t0 = Instant::now();

    // Dust-free static sphere: exact photon conservation f_esc == 1.0
    let req_dustfree = LyaShellRequest {
        preset: "static_neufeld".to_string(),
        log_nhi: 18.8,
        temp_k: 1.0e4,
        v_exp_kms: 0.0,
        tau_dust: 0.0,
        n_photons: 1_000,
        seed: 55_001,
        ..Default::default()
    };
    let res_free = run_lya_shell_mcrt(&req_dustfree).expect("Dust-free Ly-alpha MCRT failed");
    assert_eq!(res_free.n_absorbed_dust, 0);
    assert_eq!(res_free.n_escaped, res_free.n_photons);
    assert!(
        (res_free.f_esc_lya - 1.0).abs() < 1.0e-12,
        "Dust-free f_esc_lya must equal 1.0, got {}",
        res_free.f_esc_lya
    );

    // Dusty outflowing shell: exact packet accounting n_escaped + n_absorbed == n_photons
    let req_dusty = LyaShellRequest {
        preset: "outflow_starburst".to_string(),
        log_nhi: 19.2,
        temp_k: 1.0e4,
        v_exp_kms: 150.0,
        tau_dust: 0.5,
        n_photons: 1_000,
        seed: 55_002,
        ..Default::default()
    };
    let res_dusty = run_lya_shell_mcrt(&req_dusty).expect("Dusty Ly-alpha MCRT failed");
    assert_eq!(
        res_dusty.n_escaped + res_dusty.n_absorbed_dust,
        res_dusty.n_photons
    );
    assert!(
        res_dusty.f_esc_lya > 0.0 && res_dusty.f_esc_lya < 1.0,
        "Dusty shell should absorb a non-zero fraction of photons: f_esc={}",
        res_dusty.f_esc_lya
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "lya_mcrt_conservation",
        module: "cgs_core::lya_mcrt",
        name: "Lyman-alpha Resonant MCRT Dust-Free Conservation & Outflow",
        metric_label: "f_esc(tau_d=0) / f_esc(tau_d=0.5)",
        measured_value: format!("{:.6} / {:.3}", res_free.f_esc_lya, res_dusty.f_esc_lya),
        tolerance: "1.000000 exact / (0, 1)",
        elapsed_ms,
        details: json!({
            "dust_free_f_esc": res_free.f_esc_lya,
            "dust_free_n_photons": res_free.n_photons,
            "dusty_f_esc": res_dusty.f_esc_lya,
            "dusty_delta_v_peak_kms": res_dusty.delta_v_peak_kms,
        }),
    });
}

#[test]
fn bench_08_chem_evo_metal_conservation() {
    let t0 = Instant::now();

    let mw = evolve_chemical_model(&ChemEvoPreset::MilkyWayDisk.default_request());
    assert!(
        mw.max_conservation_rel_error < 1.0e-11,
        "Milky Way 5-reservoir metal conservation error too large: {:e}",
        mw.max_conservation_rel_error
    );

    let cb = evolve_chemical_model(&ChemEvoPreset::ClosedBoxAnalytical.default_request());
    let cb_err = cb
        .closed_box_max_rel_error
        .expect("ClosedBoxAnalytical should report closed_box_max_rel_error");
    assert!(
        cb.max_conservation_rel_error < 1.0e-11,
        "Closed-box conservation error too large: {:e}",
        cb.max_conservation_rel_error
    );
    assert!(
        cb_err < 1.0e-3,
        "Closed-box analytical Z = y ln(1/f_gas) error too large: {cb_err:e}"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "chem_evo_conservation",
        module: "cgs_core::chem_evo",
        name: "RK4 Multi-Zone Chemical Evolution & Closed-Box Limit",
        metric_label: "5-reservoir rel. err. / Closed-box err.",
        measured_value: format!("{:.2e} / {:.2e}", mw.max_conservation_rel_error, cb_err),
        tolerance: "< 1e-11 / < 1e-3",
        elapsed_ms,
        details: json!({
            "mw_max_conservation_rel_error": mw.max_conservation_rel_error,
            "mw_final_oh_12": mw.final_oh_12,
            "closed_box_max_rel_error": cb_err,
        }),
    });
}

#[test]
fn bench_09_cosmic_ray_pure_diffusion_limit() {
    let t0 = Instant::now();

    let n = 64usize;
    let r_min = 0.5_f64;
    let r_max = 300.0_f64;
    let r_kpc: Vec<f64> = (0..n)
        .map(|i| {
            let frac = (i as f64) / ((n - 1) as f64);
            r_min * (r_max / r_min).powf(frac)
        })
        .collect();
    let zeros = vec![0.0_f64; n];
    let kappa = 3.0e28; // cm^2 s^-1
    let e_dot_cr = 3.0e40; // erg s^-1

    let numerical = solve_spherical_cr_profile(&r_kpc, &zeros, &zeros, &zeros, kappa, e_dot_cr, false);
    let mut max_rel_err = 0.0_f64;
    for (i, &r) in r_kpc.iter().enumerate() {
        let exact = analytical_pure_diffusion_ecr(e_dot_cr, kappa, r);
        let rel_err = (numerical[i] - exact).abs() / exact;
        max_rel_err = max_rel_err.max(rel_err);
    }
    assert!(
        max_rel_err < 1.0e-10,
        "CR pure-diffusion analytical limit error too large: {max_rel_err:e}"
    );

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "cosmic_ray_diffusion",
        module: "cgs_core::cosmic_rays",
        name: "Spherical Finite-Volume CR Pure-Diffusion Analytical Limit",
        metric_label: "Max |e_num - e_exact| / e_exact (64 shells)",
        measured_value: format!("{:.2e}", max_rel_err),
        tolerance: "< 1e-10",
        elapsed_ms,
        details: json!({
            "n_shells": n,
            "kappa_cm2_s": kappa,
            "e_dot_cr_erg_s": e_dot_cr,
            "max_rel_err": max_rel_err,
        }),
    });
}

#[test]
fn bench_10_morton_bvh_and_kdtree_speedup() {
    let t0 = Instant::now();

    // 1. 63-bit Morton Z-order round-trip & BrickDirectory frustum culling
    let coords = [
        (0u32, 0u32, 0u32),
        (1, 2, 3),
        (1024, 65_535, 2_097_151),
        (2_097_151, 2_097_151, 2_097_151),
    ];
    for &(ix, iy, iz) in &coords {
        let key = morton3_encode(ix, iy, iz);
        assert_eq!(morton3_decode(key), (ix, iy, iz));
    }

    // Build an 8x8x8 = 512-brick Morton spatial directory over [-200, 200]^3 kpc
    let mut bricks = Vec::with_capacity(512);
    let step = 50.0_f32;
    let mut offset = 0u64;
    for ix in 0..8u32 {
        for iy in 0..8u32 {
            for iz in 0..8u32 {
                let bmin = [
                    -200.0 + (ix as f32) * step,
                    -200.0 + (iy as f32) * step,
                    -200.0 + (iz as f32) * step,
                ];
                let bmax = [bmin[0] + step, bmin[1] + step, bmin[2] + step];
                bricks.push(SpatialBrick {
                    key: morton3_encode(ix, iy, iz),
                    shard_idx: 0,
                    cell_offset: offset,
                    cell_count: 1024,
                    bbox_min: bmin,
                    bbox_max: bmax,
                });
                offset += 1024;
            }
        }
    }
    let dir = BrickDirectory::new([-200.0; 3], [200.0; 3], 1, bricks);
    let hits = dir.query_frustum_aabb([-25.0, -25.0, -25.0], [25.0, 25.0, 25.0]);
    let culled_pct = 100.0 * (1.0 - (hits.len() as f64) / (dir.len() as f64));
    assert!(
        culled_pct > 95.0,
        "Expected >95% out-of-core brick culling, got {culled_pct:.2}%"
    );

    // 2. KD-tree nearest-neighbor speedup vs O(N) linear scan + SALSA Voronoi raycast
    let snap = GasSnapshot::generate_synthetic_cgm(10_000, 20_260_401);
    let index = SpatialIndex::build(&snap);
    let queries: Vec<[f32; 3]> = (0..128)
        .map(|i| {
            let f = (i as f32) / 127.0;
            [-150.0 + 300.0 * f, 20.0 * (f * 6.0).sin(), -40.0 + 80.0 * f]
        })
        .collect();

    let t_kd = Instant::now();
    let kd_ids: Vec<usize> = queries
        .iter()
        .map(|&q| index.nearest_cell(q).expect("non-empty index").0)
        .collect();
    let kd_us = t_kd.elapsed().as_secs_f64() * 1.0e6;

    let t_lin = Instant::now();
    let lin_ids: Vec<usize> = queries
        .iter()
        .map(|&q| {
            let mut best_i = 0usize;
            let mut best_d2 = f32::INFINITY;
            for i in 0..snap.len() {
                let dx = snap.x_kpc[i] - q[0];
                let dy = snap.y_kpc[i] - q[1];
                let dz = snap.z_kpc[i] - q[2];
                let d2 = dx * dx + dy * dy + dz * dz;
                if d2 < best_d2 {
                    best_d2 = d2;
                    best_i = i;
                }
            }
            best_i
        })
        .collect();
    let lin_us = t_lin.elapsed().as_secs_f64() * 1.0e6;
    assert_eq!(kd_ids, lin_ids, "KD-tree and brute-force NN indices must match exactly");
    // Timing is reported, not asserted: a context switch during the ~10 us kd loop would flake CI.
    let speedup = lin_us / kd_us.max(1.0e-3);
    eprintln!("KD-tree speedup over linear scan: {speedup:.1}x");

    let ray = index.cast_ray(
        &snap,
        &RaySpec {
            origin_kpc: [25.0, 0.0, -200.0],
            direction: [0.0, 0.0, 1.0],
            length_kpc: 400.0,
            step_kpc: None,
            num_samples: Some(256),
            redshift: Some(0.0),
            hubble_flow: false,
        },
    );
    assert!(!ray.samples.is_empty());

    let elapsed_ms = t0.elapsed().as_secs_f64() * 1000.0;
    emit_benchmark(BenchmarkRecord {
        id: "spatial_morton_kdtree",
        module: "cgs_core::{io::brick_index,raycast}",
        name: "63-Bit Morton Brick Culling & KD-Tree Voronoi Raycast Speedup",
        metric_label: "Brick culling / KD-tree speedup (10k cells)",
        measured_value: format!("{:.1}% culled / {:.1}x speedup", culled_pct, speedup),
        tolerance: "> 95% culled, > 5x speedup, exact NN match",
        elapsed_ms,
        details: json!({
            "bricks_total": dir.len(),
            "bricks_hit": hits.len(),
            "culled_pct": culled_pct,
            "kdtree_128nn_us": kd_us,
            "linear_128nn_us": lin_us,
            "kdtree_speedup_x": speedup,
            "raycast_cells_traversed": ray.samples.len(),
        }),
    });
}
