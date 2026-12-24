//! A fitted column is reported as a measurement only where the spectra support one
//! (`cgs_core::voigt_fit::fit_check`, `docs/LINE_WIDTHS.md`).
use cgs_core::voigt_fit::fit_check::{check_column, weaker_lines, ColumnCheck, ColumnStatus};
use cgs_core::voigt::{synthesize_ion_spectrum, IonSpectrum, SynthesisConfig, AMU_G};
use cgs_core::voigt_fit::{evaluate_voigt_transition_flux_with_lsf_at_z, TransitionSpectrumInput, MASKED_FLUX_ERR};
use cgs_core::{IonId, RayCellSample};

const KPC_TO_CM: f64 = 3.085677581491367e21;
const K_B: f64 = 1.380649e-16;

fn cell(ion: IonId, log_n: f64, b_kms: f64, v: f64) -> RayCellSample {
    let mut d = [0.0; 16];
    d[ion.index()] = 10f64.powf(log_n) / KPC_TO_CM;
    RayCellSample {
        cell_index: 0,
        s_kpc: 0.0,
        dl_kpc: 1.0,
        nh_cm3: 1e-3,
        temp_k: ion.spec().mass_amu * AMU_G * (b_kms * 1e5).powi(2) / (2.0 * K_B),
        z_zsun: 1.0,
        v_los_kms: v,
        ion_densities: d,
    }
}

fn observe(ion: IonId, cells: &[RayCellSample], seed: u64) -> IonSpectrum {
    let cfg = SynthesisConfig {
        v_min_kms: -600.0,
        v_max_kms: 600.0,
        num_pixels: 601,
        resolving_power: Some(20_000.0),
        snr: Some(30.0),
        noise_seed: seed,
        run_voigt_fit: true,
        ..SynthesisConfig::default()
    };
    synthesize_ion_spectrum(ion, cells, &cfg)
}

/// Narrow saturated lines spread over 25 km/s look like one broad shallow line. The strong line alone
/// is fitted well with a column more than 1 dex low; the weaker line of the doublet gives it away.
#[test]
fn a_comb_of_narrow_saturated_lines_is_a_lower_limit() {
    let mut reached = 0;
    for (ion, weaker) in [(IonId::MgII, "MgII_2803"), (IonId::FeII, "FeII_"), (IonId::OI, "OI_"), (IonId::SiII, "SiII_")] {
        let log_n = if ion == IonId::OI { 16.5 } else { 15.3 };
        let cells: Vec<_> = (0..6).map(|i| cell(ion, log_n, 1.1, -12.5 + 5.0 * i as f64)).collect();
        for seed in 1..4 {
            let s = observe(ion, &cells, seed);
            let fit = s.voigt_fit.as_ref().unwrap();
            let c = fit.column.as_ref().unwrap();
            assert_eq!(c.status, ColumnStatus::LowerLimit, "{ion:?} {seed}: {c:?}");
            assert!(c.weaker_line.as_deref().unwrap().starts_with(weaker), "{c:?}");
            assert!(c.log10_n_limit.unwrap() <= s.log10_n_cm2 + 0.02, "{ion:?} {seed}: {c:?} gas {}", s.log10_n_cm2);
            assert!(!fit.warnings.is_empty());
            reached += usize::from(fit.gas.unwrap().offset_dex < -1.0);
        }
    }
    assert!(reached >= 6, "the combs must fool the fit for this test to mean anything ({reached} of 12)");
}

/// The verdict must not know the true column. Gas beyond the window leaves the spectrum as it is: the
/// comparison changes, the verdict does not.
#[test]
fn the_verdict_comes_from_the_spectrum_and_not_from_the_gas() {
    let seen = cell(IonId::OVI, 14.0, 25.0, 3.0);
    let hidden = cell(IonId::OVI, 16.0, 25.0, 3000.0);
    let (a, b) = (observe(IonId::OVI, std::slice::from_ref(&seen), 1), observe(IonId::OVI, &[seen, hidden], 1));
    let (a, b) = (a.voigt_fit.unwrap(), b.voigt_fit.unwrap());
    assert!(!a.gas.unwrap().disagrees);
    assert!(b.gas.unwrap().disagrees && b.gas.unwrap().offset_dex < -1.9, "{b:?}");
    assert_eq!(a.column.as_ref().unwrap().status, ColumnStatus::Measured);
    assert_eq!((a.column.unwrap().status, a.warnings), (b.column.unwrap().status, b.warnings));
}

#[test]
fn resolved_lines_and_damped_lines_stay_measurements() {
    let mut flagged = 0;
    for seed in 1..21 {
        for (ion, log_n, b) in [(IonId::OVI, 14.0, 25.0), (IonId::CIV, 13.6, 14.0), (IonId::FeII, 14.0, 15.0)] {
            let s = observe(ion, &[cell(ion, log_n, b, 3.0)], seed);
            let fit = s.voigt_fit.unwrap();
            let (c, g) = (fit.column.unwrap(), fit.gas.unwrap());
            assert!(!g.disagrees, "{ion:?} {seed}: {g:?}");
            flagged += usize::from(c.status != ColumnStatus::Measured);
        }
    }
    // Each of up to 20 weaker lines can disagree by chance at 3 sigma; 5 of 60 do here.
    assert!(flagged <= 6, "{flagged} of 60 good fits flagged");
    let hi = observe(IonId::HI, &[cell(IonId::HI, 19.0, 20.0, 0.0)], 1).voigt_fit.unwrap();
    assert_eq!(hi.column.as_ref().unwrap().status, ColumnStatus::Measured, "{hi:?}");
    assert!(!hi.gas.unwrap().disagrees);
}

/// A blend can pass for a damped trough. The wing settles the column only where the fit matches the spectrum
/// to the noise; else the weaker line is asked, and here it is not there.
#[test]
fn a_damped_fit_that_misses_the_noise_is_tested_with_the_weaker_line() {
    let vel: Vec<f64> = (0..601).map(|i| -600.0 + 2.0 * i as f64).collect();
    let (comp, r, err) = ([(0.0, 19.0, 20.0)], Some(20_000.0), 0.06);
    let line = |lambda: f64, f: f64, gamma: f64, flux: Vec<f64>| TransitionSpectrumInput {
        line_id: None,
        label: None,
        lambda_rest_a: Some(lambda),
        f_osc: Some(f),
        gamma_s: Some(gamma),
        flux_err: vec![err; flux.len()],
        vel_kms: vel.clone(),
        flux,
        resolving_power: r,
        lsf: None,
        redshift: None,
    };
    let check = |misfit: f64| {
        let mut flux = evaluate_voigt_transition_flux_with_lsf_at_z(1215.6701, 0.4164, 6.265e8, &vel, &comp, r, None, 0.0);
        flux.iter_mut().enumerate().for_each(|(i, f)| *f += misfit * err * if i % 2 == 0 { 1.0 } else { -1.0 });
        let no_lyman_beta = line(1025.7223, 0.0791, 1.897e8, vec![1.0; 601]);
        check_column(&line(1215.6701, 0.4164, 6.265e8, flux), &comp, [no_lyman_beta])
    };
    // reduced chi^2 of 1, 1.25 (4 sigma above the noise) and 2.25
    let (fits, misses, poor) = (check(1.0), check(1.12), check(1.5));
    assert_eq!(fits.status, ColumnStatus::Measured, "{fits:?}");
    assert_eq!(misses.status, ColumnStatus::LowerLimit, "{misses:?}");
    let undescribed = |c: &ColumnCheck| c.reasons.iter().any(|r| r.contains("does not describe the spectrum"));
    assert!(!undescribed(&misses) && undescribed(&poor), "{misses:?} {poor:?}");
}

/// Si III has no weaker line in the list, so a deep line cannot be tested for hidden saturation.
#[test]
fn a_deep_line_without_a_weaker_one_is_a_lower_limit() {
    let si3 = IonId::SiIII.spec();
    assert!(weaker_lines(si3.name, si3.lambda_a, si3.f_osc).is_empty());
    let c = observe(IonId::SiIII, &[cell(IonId::SiIII, 13.1, 12.0, 0.0)], 1).voigt_fit.unwrap().column.unwrap();
    assert_eq!((c.status, c.weaker_line.as_deref()), (ColumnStatus::LowerLimit, None), "{c:?}");
    let shallow = observe(IonId::SiIII, &[cell(IonId::SiIII, 12.4, 20.0, 0.0)], 1).voigt_fit.unwrap().column.unwrap();
    assert_eq!(shallow.status, ColumnStatus::Measured, "{shallow:?}");
}

/// Absorption that fills the window, absorption the fit leaves out, and a component on a noise spike.
#[test]
fn spectra_that_cannot_give_a_column_say_why() {
    let vel: Vec<f64> = (0..601).map(|i| -600.0 + 2.0 * i as f64).collect();
    let line = |flux: Vec<f64>| TransitionSpectrumInput {
        line_id: None,
        label: None,
        lambda_rest_a: Some(1031.9261),
        f_osc: Some(0.1325),
        gamma_s: Some(4.149e8),
        flux_err: vec![0.05; flux.len()],
        vel_kms: vel.clone(),
        flux,
        resolving_power: Some(20_000.0),
        lsf: None,
        redshift: None,
    };
    let why = |flux: Vec<f64>, comps: &[(f64, f64, f64)]| check_column(&line(flux), comps, None);
    let filled = why(vec![0.0; 601], &[(0.0, 17.0, 250.0)]);
    assert!(filled.reasons.iter().any(|r| r.contains("no continuum")), "{filled:?}");
    let dips = |at: &[f64]| vel.iter().map(|v| 1.0 - at.iter().map(|c| 0.6 * (-((v - c) / 25.0).powi(2)).exp()).sum::<f64>()).collect();
    let part = why(dips(&[-200.0, 200.0]), &[(-200.0, 14.15, 24.0)]);
    assert!(part.reasons.iter().any(|r| r.contains("leaves out")), "{part:?}");
    let mut spike = vec![1.0; 601];
    spike[300] = 0.8;
    assert_eq!(why(spike, &[(0.0, 12.5, 0.5)]).status, ColumnStatus::NotDetected);
    assert_eq!(why(vec![1.0; 601], &[]).status, ColumnStatus::NotDetected);
}

const OVI: [(&str, f64, f64, f64); 2] = [("OVI_1032", 1031.9261, 0.1325, 4.149e8), ("OVI_1037", 1037.6167, 0.0658, 4.076e8)];

/// One O VI component seen without noise, with the photon error `err`, and all atomic data given.
fn ovi(line: usize, comp: (f64, f64, f64), err: f64) -> TransitionSpectrumInput {
    let (id, lambda, f_osc, gamma) = OVI[line];
    let vel_kms: Vec<f64> = (0..601).map(|i| -600.0 + 2.0 * i as f64).collect();
    let flux = evaluate_voigt_transition_flux_with_lsf_at_z(lambda, f_osc, gamma, &vel_kms, &[comp], Some(20_000.0), None, 0.0);
    TransitionSpectrumInput {
        line_id: Some(id.into()),
        label: None,
        lambda_rest_a: Some(lambda),
        f_osc: Some(f_osc),
        gamma_s: Some(gamma),
        flux_err: vec![err; flux.len()],
        vel_kms,
        flux,
        resolving_power: Some(20_000.0),
        lsf: None,
        redshift: None,
    }
}

/// A weaker line sent by name only is tested with its own strength, not that of the fitted line.
#[test]
fn a_weaker_line_sent_by_name_uses_its_own_atomic_data() {
    let comp = (0.0, 14.0, 25.0);
    let given = check_column(&ovi(0, comp, 0.02), &[comp], [ovi(1, comp, 0.02)]);
    assert_eq!((given.status, given.weaker_line.as_deref()), (ColumnStatus::Measured, Some("OVI_1037")), "{given:?}");
    let named = |id: &str| TransitionSpectrumInput { line_id: Some(id.into()), lambda_rest_a: None, f_osc: None, gamma_s: None, ..ovi(1, comp, 0.02) };
    let by_name = check_column(&ovi(0, comp, 0.02), &[comp], [named("OVI_1037")]);
    assert_eq!(by_name, given);
    // too low a fit, so that the limit comes from the weaker line and carries its f and wavelength
    let low = (0.0, 13.6, 25.0);
    let limited = |weaker| check_column(&ovi(0, comp, 0.02), &[low], [weaker]);
    let given = limited(ovi(1, comp, 0.002));
    assert!(given.log10_n_limit > check_column(&ovi(0, comp, 0.02), &[low], None).log10_n_limit, "{given:?}");
    assert_eq!(limited(TransitionSpectrumInput { flux_err: vec![0.002; 601], ..named("OVI_1037") }), given);
    let unknown = check_column(&ovi(0, comp, 0.02), &[comp], [named("no such line")]);
    assert_eq!(unknown, check_column(&ovi(0, comp, 0.02), &[comp], None));
}

/// A weaker line that agrees fixes the column only while it is thin itself; else a saturated or unresolved
/// line stays a lower limit.
#[test]
fn a_thick_weaker_line_does_not_fix_the_column() {
    for (comp, why) in [((0.0, 15.3, 20.0), "The line is saturated."), ((0.0, 13.9, 3.0), "The line is narrower than the instrument profile.")] {
        let c = check_column(&ovi(0, comp, 0.02), &[comp], [ovi(1, comp, 0.02)]);
        assert_eq!((c.status, c.weaker_line.as_deref()), (ColumnStatus::LowerLimit, Some("OVI_1037")), "{c:?}");
        assert_eq!(c.reasons, [why]);
    }
}

/// A weaker line with no usable pixel under the absorption is no evidence.
#[test]
fn a_masked_weaker_line_tests_nothing() {
    let comp = (0.0, 14.35, 25.0);
    let line = ovi(0, comp, 0.02);
    let alone = check_column(&line, &[comp], None);
    assert_eq!(alone.status, ColumnStatus::LowerLimit, "{alone:?}");
    assert!(alone.reasons.iter().any(|r| r.starts_with("No weaker line")), "{alone:?}");
    assert_eq!(check_column(&line, &[comp], [ovi(1, comp, MASKED_FLUX_ERR)]), alone);
    assert_eq!(check_column(&line, &[comp], [ovi(1, comp, 0.02)]).status, ColumnStatus::Measured);
}

/// The limit is two sigma below the apparent column, and a weaker line that shows more raises it.
#[test]
fn the_limit_allows_for_noise_and_takes_the_weaker_line() {
    let (seen, fitted) = ((0.0, 14.0, 25.0), (0.0, 13.6, 25.0));
    let limit = |err: f64| check_column(&ovi(0, seen, err), &[fitted], None).log10_n_limit.unwrap();
    assert!(limit(0.05) < limit(0.02) - 0.01 && limit(0.02) < 14.0, "{} {}", limit(0.05), limit(0.02));
    let comp = (0.0, 15.0, 15.0);
    let low = (0.0, 14.4, 25.0);
    let (alone, both) = (check_column(&ovi(0, comp, 0.02), &[low], None), check_column(&ovi(0, comp, 0.02), &[low], [ovi(1, comp, 0.02)]));
    assert!(both.reasons.iter().any(|r| r.contains("stronger than this fit predicts")), "{both:?}");
    let (alone, both) = (alone.log10_n_limit.unwrap(), both.log10_n_limit.unwrap());
    assert!(both > alone + 0.05 && both < 15.0, "alone {alone}, with the weaker line {both}");
}
