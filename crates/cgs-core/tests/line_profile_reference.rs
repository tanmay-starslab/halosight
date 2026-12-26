//! One absorption line against Trident and temet: far from the centre a damping wing must follow frequency, not
//! velocity. Values from single calls of both codes (`tests/fixtures/line_profile_trident_temet.json`).

use cgs_core::ionization::NUM_IONS;
use cgs_core::raycast::RayCellSample;
use cgs_core::voigt::{synthesize_ion_spectrum, voigt_profile_scalar, SynthesisConfig, AMU_G, SQRT_PI_E2_OVER_MEC};
use cgs_core::voigt_fit::evaluate_voigt_transition_flux;
use cgs_core::IonId;
use std::f64::consts::PI;

const KPC_CM: f64 = 3.085677581491367e21;

#[derive(serde::Deserialize)]
struct Case {
    ion: String,
    log_n: f64,
    b_kms: f64,
    v0_kms: f64,
    v_kms: Vec<f64>,
    flux_trident: Vec<f64>,
    flux_temet: Vec<f64>,
}

fn cases() -> Vec<Case> {
    #[derive(serde::Deserialize)]
    struct File {
        cases: Vec<Case>,
    }
    serde_json::from_str::<File>(include_str!("fixtures/line_profile_trident_temet.json")).unwrap().cases
}

/// Flux of the same line with the argument `(v - v0) / b`, which every version up to 0.9.4 used.
fn velocity_form(ion: IonId, c: &Case, v: f64) -> f64 {
    let s = ion.spec();
    let (lam, b) = (s.lambda_a * 1e-8, c.b_kms * 1e5);
    let tau0 = SQRT_PI_E2_OVER_MEC * s.f_osc * lam * 10f64.powf(c.log_n) / b;
    (-tau0 * voigt_profile_scalar((v - c.v0_kms) / c.b_kms, s.gamma_s * lam / (4.0 * PI * b))).exp()
}

/// Largest difference from temet over all cases, and from Trident where it uses the rest damping constant.
fn worst(ion: &str, flux: impl Fn(IonId, &Case) -> Vec<f64>) -> f64 {
    let mut worst = 0.0_f64;
    for c in cases().iter().filter(|c| c.ion == ion) {
        let got = flux(IonId::from_name(&c.ion).unwrap(), c);
        for (k, f) in got.iter().enumerate() {
            worst = worst.max((f - c.flux_temet[k]).abs());
            if c.v0_kms == 0.0 {
                worst = worst.max((f - c.flux_trident[k]).abs());
            }
        }
    }
    worst
}

/// The synthesis at the pixels `c.v_kms` of a grid of `dv` km/s.
fn synthesis(ion: IonId, c: &Case, half: f64, dv: f64) -> Vec<f64> {
    let mut ion_densities = [0.0; NUM_IONS];
    ion_densities[ion.index()] = 10f64.powf(c.log_n) / KPC_CM;
    let temp_k = (c.b_kms * 1e5).powi(2) * ion.spec().mass_amu * AMU_G / (2.0 * 1.380649e-16);
    let cell = RayCellSample { s_kpc: 0.0, dl_kpc: 1.0, v_los_kms: c.v0_kms, nh_cm3: 1.0, temp_k, z_zsun: 1.0, cell_index: 0, ion_densities };
    let cfg = SynthesisConfig {
        v_min_kms: -half,
        v_max_kms: half,
        num_pixels: (2.0 * half / dv).round() as usize + 1,
        resolving_power: None,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        run_voigt_fit: false,
        b_turb_kms: 0.0,
        ..Default::default()
    };
    let s = synthesize_ion_spectrum(ion, &[cell], &cfg);
    c.v_kms.iter().map(|v| s.flux_true[((v + half) / dv).round() as usize]).collect()
}

fn fit_model(ion: IonId, c: &Case, half: f64, dv: f64) -> Vec<f64> {
    let s = ion.spec();
    let n = (2.0 * half / dv).round() as usize + 1;
    let v: Vec<f64> = (0..n).map(|i| -half + i as f64 * dv).collect();
    let f = evaluate_voigt_transition_flux(s.lambda_a, s.f_osc, s.gamma_s, &v, &[(c.v0_kms, c.log_n, c.b_kms)], None);
    c.v_kms.iter().map(|v| f[((v + half) / dv).round() as usize]).collect()
}

#[test]
fn damping_wings_follow_frequency_as_in_trident_and_temet() {
    let old = worst("HI", |ion, c| c.v_kms.iter().map(|&v| velocity_form(ion, c, v)).collect());
    let new = worst("HI", |ion, c| synthesis(ion, c, 9000.0, 5.0));
    let fit = worst("HI", |ion, c| fit_model(ion, c, 9000.0, 5.0));
    println!("H I, log N 19 to 21.5: velocity form {old:.1e}, synthesis {new:.1e}, fit model {fit:.1e}");
    assert!(old > 5e-3, "the reference no longer tells the two forms apart: {old:.1e}");
    assert!(new < 1e-4 && fit < 1e-4, "synthesis {new:.1e}, fit model {fit:.1e}");
}

#[test]
fn a_metal_line_far_from_rest_is_as_wide_as_in_trident_and_temet() {
    let old = worst("CIV", |ion, c| c.v_kms.iter().map(|&v| velocity_form(ion, c, v)).collect());
    let new = worst("CIV", |ion, c| synthesis(ion, c, 600.0, 0.5));
    let fit = worst("CIV", |ion, c| fit_model(ion, c, 600.0, 0.5));
    println!("C IV, log N 14, 0 and 500 km/s: velocity form {old:.1e}, synthesis {new:.1e}, fit model {fit:.1e}");
    assert!(old > 1e-3, "{old:.1e}");
    assert!(new < 1e-4 && fit < 1e-4, "synthesis {new:.1e}, fit model {fit:.1e}");
}
