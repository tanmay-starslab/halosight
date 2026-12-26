//! No turbulent broadening is added by default. That leaves lines of b = 0.5 to 3 km/s for heavy ions in
//! cold gas, much narrower than a pixel. These tests pin that their optical depth, equivalent width
//! and apparent column survive every grid and instrument setting, and that the automatic fitter
//! recovers them where the data allow it. The `#[ignore]`d tests print the tables behind the numbers
//! quoted in the documentation: `cargo test --release -p cgs-core --test zero_turbulence -- --ignored --nocapture`.
use cgs_core::cos_lsf::CosLsf;
use cgs_core::voigt::{
    fit_voigt_components_with_lsf, synthesize_ion_spectrum, voigt_profile_scalar, SynthesisConfig,
    AMU_G, DEFAULT_B_TURB_KMS, SQRT_PI_E2_OVER_MEC,
};
use cgs_core::{GasSnapshot, IonId, RayCellSample, RaySpec, SimFormat, SpatialIndex, ALL_IONS};

const KPC_TO_CM: f64 = 3.085677581491367e21;
const K_B: f64 = 1.380649e-16;
const C_KMS: f64 = 299_792.458;

fn cell(ion: IonId, log_n: f64, b_kms: f64, v: f64) -> RayCellSample {
    let mut d = [0.0; 16];
    d[ion.index()] = 10f64.powf(log_n) / KPC_TO_CM;
    let m = ion.spec().mass_amu * AMU_G;
    RayCellSample {
        cell_index: 0,
        s_kpc: 0.0,
        dl_kpc: 1.0,
        nh_cm3: 1e-3,
        temp_k: m * (b_kms * 1e5).powi(2) / (2.0 * K_B),
        z_zsun: 1.0,
        v_los_kms: v,
        ion_densities: d,
    }
}

/// `(integral of tau dv, integral of 1 - exp(-tau) dv)` of one line over a window, by the trapezoid rule
/// in t with u = sinh(t), which resolves the core and reaches the damping wings.
fn exact(ion: IonId, log_n: f64, b: f64, v0: f64, lo: f64, hi: f64) -> (f64, f64) {
    let s = ion.spec();
    let tau0 = SQRT_PI_E2_OVER_MEC * s.f_osc * s.lambda_a * 1e-8 * 10f64.powf(log_n) / (b * 1e5);
    let a = s.gamma_s * s.lambda_a * 1e-8 / (4.0 * std::f64::consts::PI * b * 1e5);
    let (t0, t1) = (((lo - v0) / b).asinh(), ((hi - v0) / b).asinh());
    let n = 4000;
    let h = (t1 - t0) / n as f64;
    (0..=n).fold((0.0, 0.0), |(t, w), i| {
        let x = t0 + i as f64 * h;
        let tau = tau0 * voigt_profile_scalar(x.sinh(), a);
        let dv = b * x.cosh() * h * if i == 0 || i == n { 0.5 } else { 1.0 };
        (t + tau * dv, w - (-tau).exp_m1() * dv)
    })
}

fn clean(lo: f64, hi: f64, n: usize, b_turb: f64) -> SynthesisConfig {
    SynthesisConfig {
        v_min_kms: lo,
        v_max_kms: hi,
        num_pixels: n,
        b_turb_kms: b_turb,
        resolving_power: None,
        snr: None,
        ..SynthesisConfig::default()
    }
}

/// Default grids and the coarsest, widest and largest a request can ask for: `(half window, pixels)`.
const GRIDS: [(f64, usize); 9] = [
    (200.0, 241),
    (600.0, 241),
    (1500.0, 241),
    (600.0, 601),
    (300.0, 601),
    (600.0, 61),
    (5000.0, 4096),
    (5000.0, 5500),
    (10_000.0, 16_384),
];

#[test]
fn optical_depth_and_equivalent_width_are_conserved_on_every_grid() {
    let ion = IonId::FeII;
    for (half, n) in GRIDS {
        let dv = 2.0 * half / (n - 1) as f64;
        let cfg = clean(-half, half, n, 0.0);
        for b in [0.1, 0.5, 1.0, 1.7, 3.0, 10.0] {
            // Thin, saturated and damped.
            for log_n in [12.0, 14.0, 15.5] {
                for phase in [0.0, 0.37, 0.5] {
                    let v0 = phase * dv;
                    let s = synthesize_ion_spectrum(ion, &[cell(ion, log_n, b, v0)], &cfg);
                    let (tau, ew) = exact(ion, log_n, b, v0, -half - 0.5 * dv, half + 0.5 * dv);
                    let got_tau = s.tau.iter().sum::<f64>() * dv;
                    let got_ew = s.ew_angstrom * C_KMS / ion.spec().lambda_a;
                    let at = format!("b = {b}, log N = {log_n}, {n} px over +-{half} km/s, phase {phase}");
                    assert!((got_tau / tau - 1.0).abs() < 1e-4, "{at}: tau dv {got_tau} vs {tau}");
                    // b = 0.1 km/s is the narrowest line synthesis makes (gas at 10 K).
                    let tol = if b < 0.5 { 3e-3 } else { 5e-4 };
                    assert!((got_ew / ew - 1.0).abs() < tol, "{at}: EW {got_ew} vs {ew} km/s");
                }
            }
        }
    }
}

/// The damping wings of many strong cells add up: a grid fine enough to split each line into a core and
/// a wing gives the equivalent width of one that evaluates every line everywhere.
#[test]
fn many_strong_cells_keep_their_damping_wings_on_the_finest_grids() {
    let ion = IonId::MgII;
    let cells: Vec<_> = (0..150).map(|i| cell(ion, 14.3, 2.2, -30.0 + 0.6 * i as f64)).collect();
    let ew = |n: usize| synthesize_ion_spectrum(ion, &cells, &clean(-5000.0, 5000.0, n, 0.0)).ew_angstrom;
    let (whole, split) = (ew(3000), ew(5500));
    assert!((split / whole - 1.0).abs() < 3e-4, "{split} A vs {whole} A");
}

/// Through each instrument profile the equivalent width is kept, and a thin line gives back its column
/// from the apparent optical depth. (A saturated unresolved line does not: that loss is physical.)
#[test]
fn equivalent_width_and_apparent_column_survive_every_instrument() {
    let ion = IonId::FeII;
    let spec = ion.spec();
    let gauss = [3_000.0, 18_000.0, 45_000.0, 60_000.0, 100_000.0, 150_000.0].map(|r| (Some(r), None));
    let cos = [(Some(18_000.0), Some(CosLsf::CosG130mLp4)), (Some(18_000.0), Some(CosLsf::CosG160mLp4))];
    for (r, lsf) in gauss.into_iter().chain(cos) {
        for (half, n) in [(600.0, 241), (600.0, 601), (1500.0, 241)] {
            let dv = 2.0 * half / (n - 1) as f64;
            let cfg = SynthesisConfig { resolving_power: r, lsf, ..clean(-half, half, n, 0.0) };
            for b in [0.5, 1.0, 1.7, 3.0, 10.0] {
                let thin = (0.02 * b * 1e5 / (SQRT_PI_E2_OVER_MEC * spec.f_osc * spec.lambda_a * 1e-8)).log10();
                for log_n in [thin, 14.0] {
                    let s = synthesize_ion_spectrum(ion, &[cell(ion, log_n, b, 0.37 * dv)], &cfg);
                    let ew: f64 = s.flux_lsf.iter().map(|f| 1.0 - f).sum::<f64>() * dv;
                    let want = s.ew_angstrom * C_KMS / spec.lambda_a;
                    let at = format!("b = {b}, log N = {log_n:.2}, R = {r:?}, {lsf:?}, dv = {dv}");
                    assert!((ew / want - 1.0).abs() < 2e-3, "{at}: EW {ew} vs {want} km/s");
                    if log_n == thin {
                        let n_a = s.flux_lsf.iter().map(|f| -f.ln()).sum::<f64>() * dv * 1e5
                            / (SQRT_PI_E2_OVER_MEC * std::f64::consts::PI.sqrt() * spec.f_osc * spec.lambda_a * 1e-8);
                        assert!((n_a.log10() - log_n).abs() < 0.01, "{at}: apparent log N {}", n_a.log10());
                    }
                }
            }
        }
    }
}

/// Lines down to a third of a pixel: the fitted model is averaged over each pixel, as the data are.
#[test]
fn the_fitter_recovers_lines_narrower_than_a_pixel() {
    let ion = IonId::FeII;
    for (half, n, r) in [(600.0, 241, Some(18_000.0)), (600.0, 601, Some(45_000.0)), (600.0, 601, None)] {
        let dv = 2.0 * half / (n - 1) as f64;
        let cfg = SynthesisConfig { resolving_power: r, ..clean(-half, half, n, 0.0) };
        for b in [1.7, 3.0, 5.0, 10.0] {
            for phase in [0.0, 0.5] {
                let s = synthesize_ion_spectrum(ion, &[cell(ion, 12.8, b, phase * dv)], &cfg);
                let fit = fit_voigt_components_with_lsf(ion, &s.velocity_kms, &s.flux_lsf, &s.flux_err, r, None, 6);
                let at = format!("b = {b}, dv = {dv}, R = {r:?}, phase {phase}: {:?}", fit.components);
                assert_eq!(fit.components.len(), 1, "{at}");
                let c = &fit.components[0];
                // The fit stops up to 3% short for b = 1.7 km/s at R = 18,000, far inside its noise error.
                assert!((c.b_kms / b - 1.0).abs() < 0.05, "{at}");
                assert!((c.log10_n_cm2 - 12.8).abs() < 0.03, "{at}");
            }
        }
    }
}

/// An unresolved saturated line has no unique b and N. The fit must say so, and not for a resolved line.
#[test]
fn a_fit_that_cannot_constrain_b_says_so() {
    let ion = IonId::FeII;
    let fit = |b: f64, log_n: f64| {
        let cfg = SynthesisConfig {
            resolving_power: Some(18_000.0),
            snr: Some(20.0),
            run_voigt_fit: true,
            ..clean(-600.0, 600.0, 601, 0.0)
        };
        synthesize_ion_spectrum(ion, &[cell(ion, log_n, b, 0.3)], &cfg).voigt_fit.unwrap()
    };
    let unresolved = fit(0.6, 14.0);
    assert!(unresolved.warnings.iter().any(|w| w.contains("do not constrain b")), "{unresolved:?}");
    assert!(fit(15.0, 14.0).warnings.is_empty());
}

#[test]
fn no_turbulence_is_added_unless_asked_and_the_value_is_recorded() {
    assert_eq!(DEFAULT_B_TURB_KMS, 0.0);
    assert_eq!(SynthesisConfig::default().b_turb_kms, DEFAULT_B_TURB_KMS);
    // A request may leave the value out; one that names it keeps it.
    let mut body = serde_json::to_value(SynthesisConfig::default()).unwrap();
    body.as_object_mut().unwrap().remove("b_turb_kms");
    assert_eq!(serde_json::from_value::<SynthesisConfig>(body.clone()).unwrap().b_turb_kms, 0.0);
    body["b_turb_kms"] = serde_json::json!(5.0);
    let five = serde_json::from_value::<SynthesisConfig>(body).unwrap();
    assert_eq!(five.b_turb_kms, 5.0);

    let ion = IonId::FeII;
    let gas = [cell(ion, 13.5, 1.7, 0.0)];
    let recorded = |cfg: &SynthesisConfig| {
        serde_json::to_value(synthesize_ion_spectrum(ion, &gas, cfg)).unwrap()["b_turb_kms"].clone()
    };
    assert_eq!(recorded(&SynthesisConfig::default()), 0.0);
    assert_eq!(recorded(&five), 5.0);
    // The recorded value is the one used, not the one asked for.
    assert_eq!(recorded(&SynthesisConfig { b_turb_kms: 1e9, ..five.clone() }), 500.0);
}

fn preset_ray(preset: &str) -> Vec<RayCellSample> {
    let mut snap = GasSnapshot::load_preset(preset, Some(20_000)).unwrap();
    snap.meta.format = SimFormat::NumpyNpz;
    snap.sfr_msun_yr = vec![0.0; snap.len()];
    let c = snap.effective_center_kpc();
    let half = 0.5 * snap.meta.view_extent_kpc();
    let spec = RaySpec {
        origin_kpc: [c[0] + 0.1 * half, c[1] + 0.025 * half, c[2] - half],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 2.0 * half,
        step_kpc: None,
        num_samples: None,
        redshift: Some(snap.meta.redshift),
        hubble_flow: false,
    };
    SpatialIndex::build(&snap).cast_ray(&snap, &spec).samples
}

/// What the new default changes on the CGM preset ray: `(ion, EW at 5 km/s, EW at 0)` in mA.
/// The metals moved by -0.6 to +6.8% with the interpolation of the ion tables (Ne VIII 142.4 to 152.1).
/// The profile in frequency moved them by up to 1.0e-4; a sum over the ray's cells with scipy's `wofz` gives the metals to 3e-5.
#[test]
fn equivalent_widths_of_the_old_and_new_default() {
    let ray = preset_ray("cgm");
    for (ion, old, new) in [
        (IonId::HI, 4874.156, 4868.749),
        (IonId::MgII, 1680.833, 1403.630),
        (IonId::FeII, 1346.552, 865.990),
        (IonId::SiII, 857.306, 770.648),
        (IonId::SiIV, 369.070, 283.092),
        (IonId::CIV, 486.456, 461.030),
        (IonId::OVI, 788.877, 782.113),
        (IonId::NeVIII, 152.087, 151.873),
    ] {
        for (b_turb_kms, want) in [(5.0, old), (DEFAULT_B_TURB_KMS, new)] {
            let cfg = SynthesisConfig { b_turb_kms, snr: None, ..SynthesisConfig::default() };
            let got = synthesize_ion_spectrum(ion, &ray, &cfg).ew_angstrom * 1e3;
            assert!((got / want - 1.0).abs() < 1e-4, "{ion:?} at b_turb = {b_turb_kms}: {got} mA, expected {want}");
        }
    }
}

#[test]
#[ignore = "prints a table"]
fn sampling_error_table() {
    println!("SAMPLING grid,b_kms,log_n,max_err_tau_pct,max_err_ew_pct");
    let ion = IonId::FeII;
    for (name, half, n) in [
        ("ui_200", 200.0, 241),
        ("ui_600", 600.0, 241),
        ("ui_1500", 1500.0, 241),
        ("server_600", 600.0, 601),
        ("survey_300", 300.0, 601),
        ("fitcap_600", 600.0, 4096),
        ("fitcap_5000", 5000.0, 4096),
        ("mid_5000", 5000.0, 5500),
        ("max_10000", 10_000.0, 16_384),
        ("coarse_600", 600.0, 61),
    ] {
        for b in [0.1, 0.5, 1.0, 1.7, 3.0, 5.0, 10.0] {
            for log_n in [12.0, 14.0, 15.5] {
                let cfg = clean(-half, half, n, 0.0);
                let dv = 2.0 * half / (n - 1) as f64;
                let (mut et, mut ew) = (0.0_f64, 0.0_f64);
                for ph in [0.0, 0.17, 0.5, 0.81] {
                    let v0 = ph * dv;
                    let s = synthesize_ion_spectrum(ion, &[cell(ion, log_n, b, v0)], &cfg);
                    let lam = ion.spec().lambda_a;
                    let (t, w) = exact(ion, log_n, b, v0, -half - 0.5 * dv, half + 0.5 * dv);
                    et = et.max((s.tau.iter().sum::<f64>() * dv / t - 1.0).abs());
                    ew = ew.max((s.ew_angstrom * C_KMS / lam / w - 1.0).abs());
                }
                println!("SAMPLING {name},{b},{log_n},{:.4},{:.4}", 100.0 * et, 100.0 * ew);
            }
        }
    }
}

#[test]
#[ignore = "prints a table"]
fn fitter_table() {
    println!("FIT setting,b_true,log_n_true,tau0,phase,ncomp,b_fit,log_n_sum,ew_ratio,chi2");
    let ion = IonId::FeII;
    for (name, half, n, r, lsf) in [
        ("noLSF_dv5", 600.0, 241, None, None),
        ("noLSF_dv2", 600.0, 601, None, None),
        ("noLSF_dv1", 300.0, 601, None, None),
        ("R18000_dv5", 600.0, 241, Some(18_000.0), None),
        ("R18000_dv2", 600.0, 601, Some(18_000.0), None),
        ("R45000_dv2", 600.0, 601, Some(45_000.0), None),
        ("R100000_dv1", 300.0, 601, Some(100_000.0), None),
        ("COS_dv2", 600.0, 601, Some(18_000.0), Some(CosLsf::CosG160mLp4)),
    ] {
        for b in [0.5, 1.0, 1.7, 3.0, 5.0, 10.0] {
            for log_n in [12.8, 13.5, 14.5] {
                for ph in [0.0, 0.5] {
                    let dv = 2.0 * half / (n - 1) as f64;
                    let cfg = SynthesisConfig { resolving_power: r, lsf, ..clean(-half, half, n, 0.0) };
                    let s = synthesize_ion_spectrum(ion, &[cell(ion, log_n, b, ph * dv)], &cfg);
                    let fit = fit_voigt_components_with_lsf(ion, &s.velocity_kms, &s.flux_lsf, &s.flux_err, r, lsf, 6);
                    let nsum: f64 = fit.components.iter().map(|c| 10f64.powf(c.log10_n_cm2)).sum();
                    let bmain = fit.components.iter().max_by(|x, y| x.log10_n_cm2.total_cmp(&y.log10_n_cm2)).map_or(f64::NAN, |c| c.b_kms);
                    let ew = |f: &[f64]| f.iter().map(|x| 1.0 - x).sum::<f64>();
                    let tau0 = SQRT_PI_E2_OVER_MEC * ion.spec().f_osc * ion.spec().lambda_a * 1e-8 * 10f64.powf(log_n) / (b * 1e5);
                    println!("FIT {name},{b},{log_n},{tau0:.2},{ph},{},{bmain:.3},{:.3},{:.4},{:.3}",
                        fit.components.len(), nsum.log10(), ew(&fit.model_flux) / ew(&s.flux_lsf), fit.reduced_chi2);
                }
            }
        }
    }
}

/// EW and fitted b of the 16 ions on the four preset rays, for b_turb = 5 and 0 km/s, at the server's
/// default grid (601 pixels, +-600 km/s, R = 20,000), noiseless spectrum with a fit weight of 1/30.
#[test]
#[ignore = "prints a table"]
fn old_versus_new_on_the_standard_rays() {
    println!("RAYS preset,ion,b_turb,log_n,ew_mA,ncomp,b_of_strongest,log_n_fit,chi2,b_therm_min,b_therm_colw");
    for preset in ["cgm", "icm", "ism", "igm"] {
        let ray = preset_ray(preset);
        for ion in ALL_IONS {
            for b_turb in [5.0, 0.0] {
                let cfg = SynthesisConfig { b_turb_kms: b_turb, snr: None, ..SynthesisConfig::default() };
                let s = synthesize_ion_spectrum(ion, &ray, &cfg);
                let err = vec![1.0 / 30.0; s.flux_lsf.len()];
                let r = cfg.resel_resolving_power(ion.spec().lambda_a);
                let fit = fit_voigt_components_with_lsf(ion, &s.velocity_kms, &s.flux_lsf, &err, r, None, 6);
                let best = fit.components.iter().max_by(|x, y| x.log10_n_cm2.total_cmp(&y.log10_n_cm2));
                let nsum: f64 = fit.components.iter().map(|c| 10f64.powf(c.log10_n_cm2)).sum();
                let bth = |t: f64| (2.0 * K_B * t.max(10.0) / (ion.spec().mass_amu * AMU_G)).sqrt() * 1e-5;
                let (mut bmin, mut num, mut den) = (f64::INFINITY, 0.0, 0.0);
                for q in &ray {
                    let n = q.ion_densities[ion.index()] * q.dl_kpc;
                    num += n * bth(q.temp_k);
                    den += n;
                    if n * KPC_TO_CM > 1e7 { bmin = bmin.min(bth(q.temp_k)); }
                }
                println!("RAYS {preset},{},{b_turb},{:.3},{:.4},{},{:.3},{:.3},{:.3},{bmin:.3},{:.3}",
                    ion.spec().name, s.log10_n_cm2, s.ew_angstrom * 1e3, fit.components.len(),
                    best.map_or(f64::NAN, |c| c.b_kms), if nsum > 0.0 { nsum.log10() } else { f64::NAN }, fit.reduced_chi2, num / den);
            }
        }
    }
}

/// Automatic fit of one noisy line, 60 noise seeds: how b and N scatter around the truth.
#[test]
#[ignore = "prints a table"]
fn noisy_fit_table() {
    println!("NOISY setting,snr,b_true,log_n_true,n_fit,b16,b50,b84,dN16,dN50,dN84,frac_dN_gt_1");
    let ion = IonId::FeII;
    for (name, n, r) in [("R18000_dv5", 241, 18_000.0), ("R45000_dv2", 601, 45_000.0), ("R100000_dv1", 1201, 100_000.0)] {
        for snr in [30.0, 100.0] {
            for b in [0.5, 1.7, 3.0, 6.0] {
                for log_n in [12.8, 13.5] {
                    let (mut bs, mut ds) = (vec![], vec![]);
                    for seed in 0..60 {
                        let cfg = SynthesisConfig {
                            resolving_power: Some(r), snr: Some(snr), noise_seed: seed, run_voigt_fit: true,
                            ..clean(-600.0, 600.0, n, 0.0)
                        };
                        let s = synthesize_ion_spectrum(ion, &[cell(ion, log_n, b, 0.3)], &cfg);
                        let Some(f) = s.voigt_fit else { continue };
                        let Some(c) = f.components.iter().min_by(|x, y| x.v_center_kms.abs().total_cmp(&y.v_center_kms.abs())) else { continue };
                        if c.v_center_kms.abs() > 20.0 { continue; }
                        bs.push(c.b_kms);
                        ds.push(c.log10_n_cm2 - log_n);
                    }
                    bs.sort_by(f64::total_cmp);
                    ds.sort_by(f64::total_cmp);
                    if bs.is_empty() { println!("NOISY {name},{snr},{b},{log_n},0"); continue; }
                    let q = |v: &[f64], p: f64| v[((v.len() - 1) as f64 * p).round() as usize];
                    println!("NOISY {name},{snr},{b},{log_n},{},{:.2},{:.2},{:.2},{:+.2},{:+.2},{:+.2},{:.2}", bs.len(),
                        q(&bs, 0.16), q(&bs, 0.5), q(&bs, 0.84), q(&ds, 0.16), q(&ds, 0.5), q(&ds, 0.84),
                        ds.iter().filter(|d| d.abs() > 1.0).count() as f64 / ds.len() as f64);
                }
            }
        }
    }
}
