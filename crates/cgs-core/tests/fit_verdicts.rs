//! A column is called measured only where the spectra fix it to 0.3 dex, damped H I is fitted from its wings, and the
//! fits of a ray request and of the Spectra pane give one spectrum the same verdict (`docs/LINE_WIDTHS.md`).
use cgs_core::blind_finder::{auto_deblend_voigt, AutoDeblendRequest};
use cgs_core::voigt::{apply_photon_noise, fit_voigt_components_with_lsf_at_z, snr_per_pixel};
use cgs_core::voigt_fit::fit_check::{check_column, weaker_lines, ColumnCheck, ColumnStatus};
use cgs_core::voigt_fit::{evaluate_voigt_transition_flux_with_lsf_at_z, TransitionSpectrumInput};
use cgs_core::IonId;
use rayon::prelude::*;
use serde_json::json;

/// Lines `(v, log N, b)` seen by a spectrograph.
struct Mock {
    ion: IonId,
    lines: Vec<(f64, f64, f64)>,
    r: f64,
    snr: f64,
    seed: u64,
}

impl Mock {
    fn one(ion: IonId, log_n: f64, b: f64, r: f64, snr: f64, seed: u64) -> Self {
        Self { ion, lines: vec![(1.0, log_n, b)], r, snr, seed }
    }

    /// The line of the ion and its weaker lines, three pixels per FWHM.
    fn spectra(&self) -> (TransitionSpectrumInput, Vec<TransitionSpectrumInput>) {
        let fwhm = 299_792.458 / self.r;
        let damped = self.lines.iter().any(|l| l.1 >= 18.5);
        let (dv, half) = if damped { ((fwhm / 3.0).max(8.0), 8000.0) } else { (fwhm / 3.0, (8.0 * fwhm).max(600.0)) };
        let m = (half / dv) as i32;
        let vel: Vec<f64> = (-m..=m).map(|i| i as f64 * dv).collect();
        let see = |k: u64, id: &str, lambda: f64, f: f64, gamma: f64| {
            let r = Some(self.r);
            let flux = evaluate_voigt_transition_flux_with_lsf_at_z(lambda, f, gamma, &vel, &self.lines, r, None, 0.0);
            let (flux, err) = apply_photon_noise(&flux, snr_per_pixel(self.snr, dv, r), 1000 * self.seed + k);
            let t = json!({"line_id": id, "lambda_rest_a": lambda, "f_osc": f, "gamma_s": gamma, "vel_kms": &vel,
                "flux": flux, "flux_err": err, "resolving_power": self.r});
            serde_json::from_value(t).unwrap()
        };
        let s = self.ion.spec();
        let weaker = weaker_lines(s.name, s.lambda_a, s.f_osc);
        let weaker = weaker.iter().zip(1..).map(|(l, k)| see(k, l.id, l.lambda_a, l.f_osc, l.gamma_s)).collect();
        (see(0, s.label, s.lambda_a, s.f_osc, s.gamma_s), weaker)
    }

    /// Verdicts of the pane's fit and of the ray request's; `None` where a fit finds no line.
    fn verdicts(&self) -> [Option<ColumnCheck>; 2] {
        let (line, weaker) = self.spectra();
        self.verdicts_of(line, weaker)
    }

    fn verdicts_of(&self, line: TransitionSpectrumInput, weaker: Vec<TransitionSpectrumInput>) -> [Option<ColumnCheck>; 2] {
        let fit = fit_voigt_components_with_lsf_at_z(
            self.ion, &line.vel_kms, &line.flux, &line.flux_err, Some(self.r), None, 0.0, 6,
        );
        let components: Vec<_> = fit.components.iter().map(|c| (c.v_center_kms, c.log10_n_cm2, c.b_kms)).collect();
        let ray = (!components.is_empty()).then(|| check_column(&line, &components, weaker.iter().cloned()));
        let request = json!({"line_ids": [], "transitions": [line], "resolving_power": self.r, "weaker_lines": weaker});
        let pane = auto_deblend_voigt(&serde_json::from_value::<AutoDeblendRequest>(request).unwrap()).unwrap();
        [pane.column, ray]
    }
}

fn all(mocks: Vec<Mock>) -> Vec<(Mock, [Option<ColumnCheck>; 2])> {
    mocks.into_par_iter().map(|m| { let v = m.verdicts(); (m, v) }).collect()
}

fn status(c: &Option<ColumnCheck>) -> ColumnStatus {
    c.as_ref().map_or(ColumnStatus::NotDetected, |c| c.status)
}

/// Single narrow lines at low resolution. In these 200 spectra the rules before this test called 17 columns of the
/// pane and 10 of the ray request measured that are more than 0.3 dex off.
#[test]
fn an_unresolved_line_that_may_be_saturated_is_not_measured() {
    let cases = [(IonId::MgII, 13.0, 3.0), (IonId::MgII, 13.5, 8.0), (IonId::SiIV, 14.0, 4.0), (IonId::CIV, 14.0, 5.0), (IonId::OVI, 15.0, 10.0)];
    let mocks = cases.iter().flat_map(|&(ion, n, b)| {
        [(2000.0, 20.0), (5000.0, 10.0)].into_iter().flat_map(move |(r, snr)| (1..21).map(move |seed| Mock::one(ion, n, b, r, snr, seed)))
    });
    let mut wrong = [0; 2];
    for (m, verdicts) in all(mocks.collect()) {
        for (c, wrong) in verdicts.iter().zip(&mut wrong) {
            let Some(c) = c else { continue };
            *wrong += usize::from(c.status == ColumnStatus::Measured && (c.log10_n_fit - m.lines[0].1).abs() > 0.3);
            assert!(c.log10_n_limit.is_none_or(|l| l < m.lines[0].1 + 0.1), "{:?} {c:?}", m.lines);
        }
    }
    assert!(wrong.iter().all(|&w| w <= 2), "{wrong:?} of 200 wrong columns called measured");
}

/// The same where the instrument is good enough that no comb can hide: only the search for another column tells. The
/// rules before it called 24 of these 160 columns measured and more than 0.3 dex off, in either fit; now 5.
#[test]
fn a_noisy_saturated_line_is_not_measured_at_moderate_resolution() {
    let cases = [(IonId::MgII, 13.0), (IonId::MgII, 13.5), (IonId::SiIV, 13.5), (IonId::SiIV, 15.0)];
    let mocks = cases.iter().flat_map(|&(ion, n)| (1..41).map(move |seed| Mock::one(ion, n, 3.5, 20_000.0, 10.0, seed)));
    let mut wrong = [0; 2];
    for (m, verdicts) in all(mocks.collect()) {
        for (c, wrong) in verdicts.iter().zip(&mut wrong) {
            let Some(c) = c else { continue };
            *wrong += usize::from(c.status == ColumnStatus::Measured && (c.log10_n_fit - m.lines[0].1).abs() > 0.3);
        }
    }
    assert!(wrong.iter().all(|&w| w <= 8), "{wrong:?} of 160 wrong columns called measured");
}

/// A fit that is a factor of 2 off, either way, in noise that allows it: the true column fits as well.
#[test]
fn a_column_twice_or_half_as_large_must_be_ruled_out() {
    let check = |r: f64, log_n: f64, b: f64| {
        let (line, _) = Mock::one(IonId::CIV, 13.3, 12.0, r, 12.0, 1).spectra();
        check_column(&line, &[(1.0, log_n, b)], [])
    };
    let (low, high) = (check(20_000.0, 13.0, 20.0), check(50_000.0, 13.6, 4.0));
    assert_eq!(low.reasons, ["A narrower line with twice the column fits as well."], "{low:?}");
    assert_eq!(high.reasons, ["A broader line with half the column fits as well."], "{high:?}");
}

/// The threshold itself: a perfect fit to a line without noise, whose chi^2 against another column goes as 1 / error^2.
#[test]
fn another_column_is_ruled_out_at_two_sigma() {
    let check = |err: f64| {
        let (mut line, _) = Mock::one(IonId::CIV, 13.3, 12.0, 20_000.0, 1e4, 1).spectra();
        line.flux_err.fill(err);
        check_column(&line, &[(1.0, 13.3, 12.0)], [])
    };
    assert_eq!(check(0.12).status, ColumnStatus::Measured);
    assert_eq!(check(0.154).reasons, ["A narrower line with twice the column fits as well."]);
}

/// The other side: where the data do fix the column, no warning is raised.
#[test]
fn a_column_the_spectra_fix_is_measured() {
    let cases = [(IonId::OVI, 14.0, 20.0, 20_000.0, 50.0), (IonId::CIV, 13.5, 10.0, 50_000.0, 20.0), (IonId::OVI, 14.0, 20.0, 5000.0, 100.0), (IonId::HI, 13.5, 25.0, 20_000.0, 30.0)];
    let mocks = cases.iter().flat_map(|&(ion, n, b, r, snr)| (1..11).map(move |seed| Mock::one(ion, n, b, r, snr, seed)));
    let flagged = |i: usize, v: &[(Mock, [Option<ColumnCheck>; 2])]| v.iter().filter(|(_, c)| status(&c[i]) != ColumnStatus::Measured).count();
    let v = all(mocks.collect());
    assert!(flagged(0, &v) <= 4 && flagged(1, &v) <= 4, "{} and {} of 40 flagged", flagged(0, &v), flagged(1, &v));
}

/// Narrow saturated lines spread over 100 km/s pass for one broad shallow line at R = 2,000. No single narrow line can
/// do that, so only the comparison with the weaker line tells; without one the column stays open.
#[test]
fn a_comb_hidden_by_the_instrument_is_not_measured() {
    let comb = |ion, log_n, seed| {
        let lines = (0..7).map(|i| (-90.0 + 30.0 * i as f64, log_n, 3.0)).collect();
        Mock { ion, lines, r: 2000.0, snr: 60.0, seed }
    };
    let mocks = (1..11).flat_map(|seed| [comb(IonId::MgII, 13.3, seed), comb(IonId::SiIII, 13.3, seed)]);
    let mut alone = 0;
    for (m, verdicts) in all(mocks.collect()) {
        for c in verdicts.iter().flatten() {
            assert_eq!(c.status, ColumnStatus::LowerLimit, "{:?} {}: {c:?}", m.ion, m.seed);
            alone += usize::from(c.reasons == ["Unresolved, and no weaker line of this ion is there to test for hidden saturation."]);
        }
    }
    assert!(alone >= 10, "{alone}: another rule catches these combs, so the test shows nothing");
}

/// Both fits used to fill a damped trough with saturated lines, at log N 1 to 5 dex too low.
#[test]
fn damped_columns_come_from_the_wings() {
    let mocks = [19.0, 19.5, 20.3, 21.0].into_iter().flat_map(|n| {
        [(5000.0, 10.0), (20_000.0, 20.0)].into_iter().flat_map(move |(r, snr)| (1..4).map(move |seed| Mock::one(IonId::HI, n, 25.0, r, snr, seed)))
    });
    let mut measured = 0;
    for (m, verdicts) in all(mocks.collect()) {
        for c in &verdicts {
            let c = c.as_ref().unwrap();
            assert!((c.log10_n_fit - m.lines[0].1).abs() < 0.1, "log N {} R {}: {c:?}", m.lines[0].1, m.r);
            measured += usize::from(c.status == ColumnStatus::Measured);
        }
        assert_eq!(verdicts[0], verdicts[1]);
    }
    assert!(measured >= 44, "{measured} of 48 good damped fits called measured");
}

/// Wings settle a column only where they make the trough. Lines of log N = 17.4 side by side have a wing far wider than
/// the instrument profile too, but their trough is that of their Doppler cores.
#[test]
fn saturated_lines_side_by_side_are_not_damped() {
    let lines: Vec<_> = (0..6).map(|i| (-150.0 + 60.0 * i as f64, 17.4, 20.0)).collect();
    let (line, _) = Mock { ion: IonId::HI, lines: lines.clone(), r: 100_000.0, snr: 20.0, seed: 1 }.spectra();
    let c = check_column(&line, &lines, []);
    assert_eq!(c.status, ColumnStatus::LowerLimit, "{c:?}");
    assert!(c.reasons.iter().any(|r| r == "The line is saturated."), "{c:?}");
}

/// The core of a cold cloud is so narrow that only its damping wings absorb. At low resolution a broad thin line with
/// 1000 times less column has the same profile, and both fits stop there: in these 40 spectra the rules before this
/// test called 9 such columns of the pane and 10 of the ray request measured, though the damped line fits better. A
/// column 0.3 dex higher is ruled out, so only the damped line tells.
#[test]
fn a_damped_metal_line_is_not_measured_as_a_thin_one() {
    let cases = [(IonId::OI, 18.4), (IonId::MgII, 17.3)];
    let mocks = cases.into_iter().flat_map(|(ion, n)| (1..21).map(move |seed| Mock::one(ion, n, 0.7, 5000.0, 30.0, seed)));
    for (m, v) in all(mocks.collect()) {
        for c in v.iter().flatten() {
            let off = (c.log10_n_fit - m.lines[0].1).abs();
            assert!(c.status != ColumnStatus::Measured || off < 0.3, "{:?} seed {}: {c:?}", m.ion, m.seed);
        }
    }
}

/// Six equal lines, none with a fifth of the column: the largest is judged all the same.
#[test]
fn many_equal_lines_are_judged_too() {
    let lines: Vec<_> = (0..6).map(|i| (-125.0 + 50.0 * i as f64, 13.3, 3.0)).collect();
    let (line, _) = Mock { ion: IonId::SiIII, lines: lines.clone(), r: 20_000.0, snr: 30.0, seed: 1 }.spectra();
    let c = check_column(&line, &lines, []);
    assert!(c.reasons.iter().any(|r| r == "The line is narrower than the instrument profile."), "{c:?}");
}

/// Neither fit reports a line in pure noise.
#[test]
fn noise_has_no_line() {
    let mocks = [2000.0, 20_000.0].into_iter().flat_map(|r| (1..21).map(move |seed| Mock { ion: IonId::CIV, lines: vec![], r, snr: 10.0, seed }));
    for (m, v) in all(mocks.collect()) {
        assert_eq!(v, [None, None], "R {} seed {}", m.r, m.seed);
    }
}

/// Where the deepest pixel is not significant by itself, the fits start from the most significant absorption of any
/// width. Started from the deepest pixel, the pane found this line in 28 of 40 spectra and the ray request in 30.
#[test]
fn a_noise_spike_does_not_hide_a_shallow_line() {
    let mocks = (1..41).map(|seed| Mock::one(IonId::OVI, 14.0, 40.0, 100_000.0, 5.0, seed)).collect();
    let mut found = [0; 2];
    for (_, v) in all(mocks) {
        v.iter().zip(&mut found).for_each(|(c, n)| *n += usize::from(c.is_some()));
    }
    assert!(found.iter().all(|&n| n >= 39), "{found:?} of 40 lines found");
}

/// The same for a deep trough in pixels that hold no information.
#[test]
fn a_deep_trough_in_bad_pixels_does_not_hide_a_line() {
    let mock = Mock::one(IonId::CIV, 13.5, 15.0, 20_000.0, 30.0, 1);
    let (mut line, weaker) = mock.spectra();
    for i in 0..line.vel_kms.len() {
        if (line.vel_kms[i] + 300.0).abs() < 25.0 {
            (line.flux[i], line.flux_err[i]) = (0.2, 0.6);
        }
    }
    for c in mock.verdicts_of(line, weaker) {
        let c = c.expect("the line at 1 km/s is significant");
        assert!((c.log10_n_fit - 13.5).abs() < 0.15, "{c:?}");
    }
}

/// The ray request starts from peaks. Noise makes several of one broad line, and hides a shallow line altogether; its
/// column must still be that of the pane.
#[test]
fn peaks_in_the_noise_do_not_decide_the_column() {
    let broad = |seed| Mock::one(IonId::HI, 15.0, 40.0, 100_000.0, 5.0, seed);
    let shallow = |seed| {
        let lines = vec![(-150.0, 13.5, 12.0), (100.0, 13.85, 90.0)];
        Mock { ion: IonId::NV, lines, r: 20_000.0, snr: 20.0, seed }
    };
    for (m, v) in all((1..13).flat_map(|seed| [broad(seed), shallow(seed)]).collect()) {
        let [pane, ray] = v.map(|c| c.unwrap());
        assert_eq!(pane.status, ray.status, "{:?} {}: {pane:?} {ray:?}", m.ion, m.seed);
        assert!((pane.log10_n_fit - ray.log10_n_fit).abs() < 0.15, "{:?} {}: {pane:?} {ray:?}", m.ion, m.seed);
    }
}

/// One spectrum, one verdict, whichever fit reads it: weak, strong, blended and absent lines.
#[test]
fn both_fits_give_the_same_verdict() {
    let mut mocks = Vec::new();
    for (ion, columns) in [(IonId::CIV, [11.5, 13.0, 14.5]), (IonId::MgII, [11.0, 12.0, 13.5]), (IonId::HI, [12.0, 13.5, 17.0])] {
        for (n, r) in columns.into_iter().flat_map(|n| [2000.0, 20_000.0, 100_000.0].map(|r| (n, r))) {
            mocks.extend([5.0, 20.0].into_iter().zip(1..).map(|(snr, seed)| Mock::one(ion, n, 12.0, r, snr, seed)));
        }
        let lines = vec![(-60.0, columns[1], 10.0), (20.0, columns[1] + 0.3, 15.0)];
        mocks.push(Mock { ion, lines, r: 20_000.0, snr: 30.0, seed: 3 });
    }
    let (mut seen, n) = (std::collections::HashSet::new(), mocks.len());
    for (m, v) in all(mocks) {
        assert_eq!(status(&v[0]), status(&v[1]), "{:?} {:?} R {} S/N {}: {v:?}", m.ion, m.lines, m.r, m.snr);
        seen.insert(status(&v[0]).id());
    }
    assert_eq!((seen.len(), n), (3, 57), "every verdict must occur");
}
