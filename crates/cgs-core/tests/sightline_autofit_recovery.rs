//! Injection-recovery tests for the automatic sightline Voigt fit used by the Spectra pane
//! (`auto_deblend_voigt` with velocity-space `transitions`, `null_test`, COS LSF).
//!
//! The mock data are made independently of the fitter's forward model: a Doppler-core optical
//! depth tau0 = 1.4975e-15 N f lambda[A] / b[km/s] on a 0.25 km/s grid, the instrument LSF on that
//! fine grid, then the mean over each 4 km/s data pixel (the Spectra pane's hosted grid, 301 px over
//! +-600 km/s), plus seeded Gaussian noise. The fitter samples its model at pixel centres and
//! convolves on the data grid, so these tests also bound that approximation.

use cgs_core::blind_finder::{auto_deblend_voigt, AutoDeblendRequest, AutoDeblendResult};
use cgs_core::cos_lsf::CosLsf;
use cgs_core::voigt_fit::TransitionSpectrumInput;

const C_KMS: f64 = 299_792.458;
const FINE_DV: f64 = 0.25;
const DATA_DV: f64 = 4.0;
const V_WIN: f64 = 600.0;

struct Atom {
    lambda: f64,
    f: f64,
    gamma: f64,
}
const OVI: Atom = Atom {
    lambda: 1031.9261,
    f: 0.1325,
    gamma: 4.149e8,
};
const CIV: Atom = Atom {
    lambda: 1548.204,
    f: 0.1899,
    gamma: 2.643e8,
};
const MGII: Atom = Atom {
    lambda: 2796.3543,
    f: 0.6155,
    gamma: 2.625e8,
};
const SIIII: Atom = Atom {
    lambda: 1206.5,
    f: 1.63,
    gamma: 2.48e9,
};

/// SplitMix64 + Box-Muller, local to the test so the noise does not share code with the fitter.
struct Rng(u64);
impl Rng {
    fn next_f64(&mut self) -> f64 {
        self.0 = self.0.wrapping_add(0x9E37_79B9_7F4A_7C15);
        let mut z = self.0;
        z = (z ^ (z >> 30)).wrapping_mul(0xBF58_476D_1CE4_E5B9);
        z = (z ^ (z >> 27)).wrapping_mul(0x94D0_49BB_1331_11EB);
        ((z ^ (z >> 31)) >> 11) as f64 / (1u64 << 53) as f64
    }
    fn gauss(&mut self) -> f64 {
        let u1 = self.next_f64().max(1e-12);
        let u2 = self.next_f64();
        (-2.0 * u1.ln()).sqrt() * (2.0 * std::f64::consts::PI * u2).cos()
    }
}

/// (velocity, flux, sigma) on the data grid. `comps` are (v, log10 N, b).
fn mock(
    atom: &Atom,
    comps: &[(f64, f64, f64)],
    r: f64,
    lsf: Option<CosLsf>,
    snr_resel: f64,
    seed: u64,
) -> (Vec<f64>, Vec<f64>, Vec<f64>) {
    let pad = 150.0;
    let n_fine = ((2.0 * (V_WIN + pad)) / FINE_DV).round() as usize + 1;
    let v_fine: Vec<f64> = (0..n_fine)
        .map(|i| -V_WIN - pad + i as f64 * FINE_DV)
        .collect();
    let flux_fine: Vec<f64> = v_fine
        .iter()
        .map(|&v| {
            let tau: f64 = comps
                .iter()
                .map(|&(vc, log_n, b)| {
                    let tau0 = 1.4975e-15 * 10f64.powf(log_n) * atom.f * atom.lambda / b;
                    tau0 * (-((v - vc) / b).powi(2)).exp()
                })
                .sum();
            (-tau).exp()
        })
        .collect();
    let conv = match lsf {
        Some(l) => l.convolve(&flux_fine, FINE_DV, atom.lambda),
        None => {
            let sig = C_KMS / r / 2.354_820_045;
            let h = (5.0 * sig / FINE_DV).ceil() as isize;
            let w: Vec<f64> = (-h..=h)
                .map(|k| (-0.5 * (k as f64 * FINE_DV / sig).powi(2)).exp())
                .collect();
            let ws: f64 = w.iter().sum();
            (0..n_fine as isize)
                .map(|i| {
                    (-h..=h)
                        .map(|k| {
                            flux_fine[(i + k).clamp(0, n_fine as isize - 1) as usize]
                                * w[(k + h) as usize]
                        })
                        .sum::<f64>()
                        / ws
                })
                .collect()
        }
    };
    let n_data = (2.0 * V_WIN / DATA_DV).round() as usize + 1;
    let per = (DATA_DV / FINE_DV).round() as usize; // 16 fine samples per pixel
    let sigma = 1.0 / (snr_resel * (DATA_DV * r / C_KMS).min(1.0).sqrt());
    let mut rng = Rng(seed);
    let mut vel = Vec::with_capacity(n_data);
    let mut flux = Vec::with_capacity(n_data);
    for j in 0..n_data {
        let vc = -V_WIN + j as f64 * DATA_DV;
        let i0 = ((vc - DATA_DV / 2.0 - v_fine[0]) / FINE_DV).round() as usize;
        let mean = conv[i0..i0 + per].iter().sum::<f64>() / per as f64;
        vel.push(vc);
        flux.push(mean + sigma * rng.gauss());
    }
    (vel, flux, vec![sigma; n_data])
}

fn fit(
    atom: &Atom,
    data: (Vec<f64>, Vec<f64>, Vec<f64>),
    r: f64,
    lsf: Option<CosLsf>,
) -> AutoDeblendResult {
    let (vel_kms, flux, flux_err) = data;
    auto_deblend_voigt(&AutoDeblendRequest {
        weaker_lines: Vec::new(),
        wave_a: Vec::new(),
        flux_norm: Vec::new(),
        flux_norm_err: Vec::new(),
        preset: None,
        redshift: 0.0,
        line_ids: Vec::new(),
        resolving_power: Some(r),
        v_window_kms: V_WIN,
        max_components: 6,
        delta_bic_threshold: 6.0,
        object_name: None,
        transitions: vec![TransitionSpectrumInput {
            line_id: None,
            label: Some("test".into()),
            lambda_rest_a: Some(atom.lambda),
            f_osc: Some(atom.f),
            gamma_s: Some(atom.gamma),
            vel_kms,
            flux,
            flux_err,
            resolving_power: None,
            lsf: None,
            redshift: None,
        }],
        lsf,
        null_test: true,
    })
    .expect("auto fit runs")
}

/// Pulls (fit - truth) / sigma for (v, log N, b), matching each truth component to the nearest fit.
fn pulls(res: &AutoDeblendResult, truth: &[(f64, f64, f64)]) -> Vec<[f64; 3]> {
    truth
        .iter()
        .map(|&(v, n, b)| {
            let c = res
                .components
                .iter()
                .min_by(|a, c| {
                    (a.v_center_kms - v)
                        .abs()
                        .total_cmp(&(c.v_center_kms - v).abs())
                })
                .expect("at least one component");
            [
                (c.v_center_kms - v) / c.v_err_kms.max(1e-6),
                (c.log10_n_cm2 - n) / c.log_n_err_dex.max(1e-6),
                (c.b_kms - b) / c.b_err_kms.max(1e-6),
            ]
        })
        .collect()
}

/// Over `seeds` noise realisations: the component count matches every time, no pull exceeds 4,
/// and the RMS pull of each parameter lies in [0.4, 1.6] (errors neither tiny nor inflated).
fn check_recovery(
    atom: &Atom,
    truth: &[(f64, f64, f64)],
    r: f64,
    lsf: Option<CosLsf>,
    snr: f64,
    seeds: u64,
) {
    let mut sq = [0.0f64; 3];
    let mut n = 0.0;
    for seed in 0..seeds {
        let res = fit(atom, mock(atom, truth, r, lsf, snr, 1000 + seed), r, lsf);
        assert_eq!(
            res.components.len(),
            truth.len(),
            "seed {seed}: components {:?}",
            res.components
        );
        for p in pulls(&res, truth) {
            for k in 0..3 {
                assert!(
                    p[k].abs() < 4.0,
                    "seed {seed}: pull {p:?} for {truth:?}; fit {:?}",
                    res.components
                );
                sq[k] += p[k] * p[k];
            }
            n += 1.0;
        }
    }
    for (k, name) in ["v", "logN", "b"].iter().enumerate() {
        let rms = (sq[k] / n).sqrt();
        eprintln!("{name}: RMS pull {rms:.2} for {truth:?} (R {r}, lsf {lsf:?})");
        assert!(
            (0.4..=1.6).contains(&rms),
            "{name}: RMS pull {rms:.2} for {truth:?}"
        );
    }
}

#[test]
fn single_ovi_component_is_recovered_within_errors() {
    check_recovery(&OVI, &[(10.0, 14.0, 25.0)], 18_000.0, None, 15.0, 20);
}

#[test]
fn blended_civ_pair_is_recovered_within_errors() {
    check_recovery(
        &CIV,
        &[(-30.0, 13.7, 12.0), (35.0, 13.5, 16.0)],
        18_000.0,
        None,
        25.0,
        20,
    );
}

#[test]
fn cos_lsf_component_is_recovered_within_errors() {
    check_recovery(
        &SIIII,
        &[(0.0, 12.9, 20.0)],
        18_000.0,
        Some(CosLsf::CosG130mLp4),
        20.0,
        12,
    );
}

#[test]
fn narrow_component_at_coarse_sampling_is_recovered_within_errors() {
    // b = 8 km/s on 4 km/s pixels at R = 18000 (FWHM 16.7 km/s): the fitter samples its model at pixel
    // centres while the data are pixel means of the LSF-convolved fine profile.
    check_recovery(&CIV, &[(0.0, 13.6, 8.0)], 18_000.0, None, 25.0, 20);
}

#[test]
fn noise_only_spectrum_returns_no_components() {
    for seed in 0..10 {
        let res = fit(
            &OVI,
            mock(&OVI, &[], 18_000.0, None, 15.0, 2000 + seed),
            18_000.0,
            None,
        );
        assert!(
            res.components.is_empty(),
            "seed {seed}: spurious {:?}",
            res.components
        );
        assert_eq!(res.optimal_n_comp, 0);
        assert!(res.bic_null.is_some());
        assert!(res.transitions[0].model_flux.iter().all(|&f| f == 1.0));
    }
}

#[test]
fn saturated_component_is_consistent_as_a_lower_limit() {
    // log N = 15.5, b = 6 km/s Mg II: black core, log N poorly constrained from above.
    let truth = (0.0, 15.5, 6.0);
    let res = fit(
        &MGII,
        mock(&MGII, &[truth], 18_000.0, None, 20.0, 7),
        18_000.0,
        None,
    );
    assert!(!res.components.is_empty());
    let c = res
        .components
        .iter()
        .min_by(|a, b| a.v_center_kms.abs().total_cmp(&b.v_center_kms.abs()))
        .unwrap();
    // The data cannot exclude the truth: the fit is not 3 sigma above it.
    assert!(c.log10_n_cm2 - 3.0 * c.log_n_err_dex <= truth.1, "{c:?}");
    // And the core is black, which the Spectra pane flags as a saturated lower limit.
    let model = &res.transitions[0].model_flux;
    assert!(model.iter().cloned().fold(1.0, f64::min) < 0.05);
}
