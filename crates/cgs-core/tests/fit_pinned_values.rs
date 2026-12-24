//! Fitted values recorded with the fitter as it was before it reused its optical-depth arrays (commit 663daf8bf). A
//! change made for speed must keep them.
use cgs_core::voigt::apply_photon_noise;
use cgs_core::voigt_fit::{evaluate_voigt_transition_flux, fit_voigt_lm, lookup_line, VoigtLmRequest, VoigtLmResult};
use serde_json::json;

/// Lines `(v, log N, b)` in noise, seen in `ids` at R = 20,000 on 601 pixels, and a fit of them.
fn fit(ids: &[&str], lines: &[(f64, f64, f64)], snr: f64) -> VoigtLmResult {
    let vel: Vec<f64> = (0..601).map(|i| -600.0 + 2.0 * i as f64).collect();
    let transitions: Vec<_> = (1..)
        .zip(ids)
        .map(|(seed, id)| {
            let l = lookup_line(id).unwrap();
            let r = Some(20_000.0);
            let flux = evaluate_voigt_transition_flux(l.lambda_rest_a, l.f_osc, l.gamma_s, &vel, lines, r);
            let (flux, err) = apply_photon_noise(&flux, snr, seed);
            json!({"line_id": l.id, "vel_kms": &vel, "flux": flux, "flux_err": err})
        })
        .collect();
    let req = json!({"transitions": transitions, "resolving_power": 20_000.0});
    fit_voigt_lm(&serde_json::from_value::<VoigtLmRequest>(req).unwrap()).unwrap()
}

/// Narrow lines beside broad ones, so the model is on a sub-pixel grid; a doublet; and lines the pixels resolve.
fn cases() -> [VoigtLmResult; 3] {
    [
        fit(&["FeII_2383"], &[(-150.0, 13.0, 1.8), (-60.0, 13.6, 25.0), (20.0, 12.7, 2.5), (120.0, 13.3, 12.0)], 300.0),
        fit(&["OVI_1032", "OVI_1038"], &[(-40.0, 14.2, 22.0), (60.0, 13.9, 14.0)], 40.0),
        fit(&["HI_1216"], &[(-200.0, 13.5, 30.0), (0.0, 14.0, 20.0), (220.0, 13.2, 18.0)], 40.0),
    ]
}

#[test]
fn fits_keep_their_values_errors_and_verdicts() {
    let recorded: [(f64, &[[f64; 6]]); 3] = [
        (
            568.930004,
            &[
                [-149.970141, 13.1097075, 1.67311403, 0.0372154273, 0.537938005, 0.555936787],
                [-60.0161105, 13.6004406, 24.9744564, 0.0198252985, 0.000441565803, 0.0272828023],
                [20.055074, 12.7288703, 2.34906291, 0.0375860318, 0.0463941053, 0.213661696],
                [120.013351, 13.2995877, 12.0329649, 0.0167337627, 0.000737824738, 0.0275117187],
            ],
        ),
        (
            1122.967605,
            &[
                [-40.1409185, 14.2011688, 22.0859167, 0.139896121, 0.00324261765, 0.198219354],
                [60.2013917, 13.9057194, 13.8091673, 0.148315673, 0.00490054475, 0.235225667],
            ],
        ),
        (
            574.0474186,
            &[
                [-199.974114, 13.4985433, 29.5705642, 0.279798096, 0.00484213326, 0.393445682],
                [0.0451606975, 13.9974014, 20.0236752, 0.0998265938, 0.00452576512, 0.147837277],
                [220.249956, 13.2061374, 18.277045, 0.282438257, 0.00735707422, 0.426938433],
            ],
        ),
    ];
    for (res, (chi2, components)) in cases().iter().zip(recorded) {
        let got: Vec<[f64; 6]> = (res.components.iter())
            .map(|c| [c.v_center_kms, c.log10_n_cm2, c.b_kms, c.v_err_kms, c.log_n_err_dex, c.b_err_kms])
            .collect();
        assert!(res.converged);
        assert_eq!(got.len(), components.len());
        let close = |a: f64, b: f64| (a / b - 1.0).abs() < 1e-6;
        assert!(close(res.chi2, chi2), "{} {chi2}", res.chi2);
        for (got, want) in got.iter().zip(components) {
            assert!(got.iter().zip(want).all(|(&a, &b)| close(a, b)), "{got:?} {want:?}");
        }
    }
}

/// Idle threads share a fit; that must not change a single bit of it.
#[test]
fn a_fit_does_not_depend_on_the_number_of_threads() {
    let on = |threads| {
        let pool = rayon::ThreadPoolBuilder::new().num_threads(threads).build().unwrap();
        pool.install(|| serde_json::to_string(&cases()).unwrap())
    };
    assert_eq!(on(1), on(4));
    assert_eq!(serde_json::to_string(&cases()).unwrap(), on(4), "outside any pool");
}

/// A fit called from outside the pool (`POST /api/voigt/fit`) must not wait for a map that fills the pool.
#[test]
fn a_fit_on_its_own_thread_does_not_wait_for_a_busy_pool() {
    let n = rayon::current_num_threads();
    let gate = std::sync::Arc::new(std::sync::Barrier::new(n + 1));
    for _ in 0..n {
        let gate = gate.clone();
        rayon::spawn(move || {
            gate.wait();
            gate.wait();
        });
    }
    gate.wait(); // every thread of the pool is now taken
    let (tx, rx) = std::sync::mpsc::channel();
    std::thread::spawn(move || tx.send(cases().len()));
    let fitted = rx.recv_timeout(std::time::Duration::from_secs(120));
    gate.wait();
    assert_eq!(fitted, Ok(3));
}

/// The curve of a lone narrow line is the model itself, also in the pixels its window covers in part.
#[test]
fn a_lone_component_has_the_flux_of_the_model() {
    let res = fit(&["FeII_2383"], &[(20.3, 12.9, 1.2)], 300.0);
    assert_eq!(res.components.len(), 1);
    assert_eq!(res.transitions[0].component_fluxes[0], res.transitions[0].model_flux);
}
