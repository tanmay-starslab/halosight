//! A fitted column is reported as a measurement only where the spectra support one
//! (`cgs_core::voigt_fit::fit_check`, `docs/LINE_WIDTHS.md`).
use cgs_core::voigt_fit::fit_check::{check_column, weaker_lines, ColumnStatus};
use cgs_core::voigt::{synthesize_ion_spectrum, IonSpectrum, SynthesisConfig, AMU_G};
use cgs_core::voigt_fit::TransitionSpectrumInput;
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
