//! Wave 38 Full-Suite Scientific Cohesion & Real ASU Sol Multi-Sim Stress Audit.
//!
//! Covers:
//! 1. **Always-running CI-safe cohesion suite**:
//!    - Synthetic multi-component Voigt LM fitting + Savage & Sembach (1991) AOD convergence
//!    - JWST/ALMA BPT nebular classification + dust SED energy conservation (`|L_IR - L_abs|/L_abs`)
//!    - Radial thermodynamic profile finiteness & monotonicity
//!    - Multi-sim comparison invariants (self-symmetry SSIM=1 / RMSE=0 / EMD=0, cross-suite divergence)
//!    - Adaptive 16-NN `StellarHsml` & `PartType4` sanity invariants
//! 2. **Real HPC Dataset Stress Audit** (`#[ignore]`d; run with `--ignored` and `CGS_SOL_DATA_DIR` set):
//!    - Real TNG50-1 cutout (`$CGS_SOL_DATA_DIR/FIRE_FINESST/cutout_590218.hdf5`):
//!      gas + star particle counts, `StellarHsml` bounds, radial profiles finiteness,
//!      SALSA Voronoi raycast -> 16-ion Voigt synthesis -> LM Voigt + AOD convergence,
//!      JWST/ALMA BPT + SED energy balance!
//!    - Real TNG50-1 Subhalo 488530 (`$CGS_SOL_DATA_DIR/cgm_work/data/cutout_slim_R400_sub488530.hdf5`),
//!      Real FIRE-2 `m12i` (`$CGS_SOL_DATA_DIR/cgm_work/data/fire2_server_gal/m12i/cutout_slim_R400.hdf5`),
//!      and Real SIMBA-100 `g825` (`$CGS_SOL_DATA_DIR/cgm_work/data/simba_gal/simba100_g825/cutout_slim_R400.hdf5`):
//!      multi-sim cross-code physics invariants (TNG50-1 vs FIRE-2, TNG50-1 vs SIMBA-100, and self-symmetry)!

use cgs_core::{
    analyze_nebular_and_sed, compare_two_snapshots, compute_aod_profile, compute_radial_profiles,
    evaluate_voigt_transition_flux, fit_voigt_lm, generate_demo_nebular_disk,
    load_hdf5_subvolume, meta_from_loaded_snapshot, synthesize_all_16_ions,
    synthesize_suite_snapshot, AodRequest, AodTransitionInput, CompareScaleMode, CompareView,
    GasSnapshot, IonId, MultiSimCompareRequest, NebularSedRequest, RadialProfileRequest, RaySpec,
    SimTargetSpec, SpatialIndex, SubvolumeFilter, SynthesisConfig, TransitionSpectrumInput,
    VoigtComponentGuess, VoigtLmRequest, VoigtLmResult,
};
use cgs_core::snapshot::SimFormat;
use std::time::Instant;

#[path = "common/sol.rs"]
#[allow(dead_code)]
mod sol;
use sol::sol_data_path;

fn assert_radial_profiles_sane(snap: &GasSnapshot, label: &str) {
    let req = RadialProfileRequest {
        n_bins: 16,
        ..RadialProfileRequest::default()
    };
    let prof = compute_radial_profiles(snap, &req);
    assert!(
        !prof.bins.is_empty(),
        "[{label}] radial profiles returned zero bins"
    );

    let populated: Vec<_> = prof.bins.iter().filter(|b| b.cell_count > 0).collect();
    assert!(
        populated.len() >= 4,
        "[{label}] expected >= 4 populated radial shells, got {}",
        populated.len()
    );

    let mut prev_r = -1.0_f64;
    for b in &populated {
        assert!(
            b.r_mid_kpc.is_finite() && b.r_mid_kpc > prev_r,
            "[{label}] non-monotonic shell radius: {} <= {}",
            b.r_mid_kpc,
            prev_r
        );
        prev_r = b.r_mid_kpc;

        assert!(
            b.ne_cm3.is_finite() && b.ne_cm3 >= 0.0,
            "[{label}] non-finite/negative ne_cm3={} at r={:.1} kpc",
            b.ne_cm3,
            b.r_mid_kpc
        );
        assert!(
            b.nh_cm3.is_finite() && b.nh_cm3 >= 0.0,
            "[{label}] non-finite/negative nh_cm3={} at r={:.1} kpc",
            b.nh_cm3,
            b.r_mid_kpc
        );
        assert!(
            b.t_mw_k.is_finite() && b.t_mw_k > 0.0,
            "[{label}] invalid t_mw_k={} at r={:.1} kpc",
            b.t_mw_k,
            b.r_mid_kpc
        );
        assert!(
            b.pth_erg_cm3.is_finite() && b.pth_erg_cm3 >= 0.0,
            "[{label}] invalid pth_erg_cm3={} at r={:.1} kpc",
            b.pth_erg_cm3,
            b.r_mid_kpc
        );
        assert!(
            b.entropy_kev_cm2.is_finite() && b.entropy_kev_cm2 >= 0.0,
            "[{label}] invalid entropy_kev_cm2={} at r={:.1} kpc",
            b.entropy_kev_cm2,
            b.r_mid_kpc
        );
        assert!(
            b.tcool_gyr.is_finite() && b.tcool_gyr > 0.0,
            "[{label}] invalid tcool_gyr={} at r={:.1} kpc",
            b.tcool_gyr,
            b.r_mid_kpc
        );
    }

    assert!(
        prof.scorecard.tcool0_gyr.is_finite() && prof.scorecard.k0_kev_cm2.is_finite(),
        "[{label}] non-finite cool-core scorecard"
    );
}

fn assert_nebular_sed_energy_balance(snap: &GasSnapshot, label: &str) {
    let req = NebularSedRequest {
        size: 48,
        ..NebularSedRequest::default()
    };
    let out = analyze_nebular_and_sed(snap, &req);

    // BPT maps & summary checks
    assert_eq!(out.bpt.map_ha.len(), 48 * 48);
    assert!(
        out.bpt.map_ha.iter().all(|v| v.is_finite() && *v >= 0.0),
        "[{label}] non-finite or negative H-alpha SB pixel"
    );
    assert!(
        out.bpt.total_l_ha_obs_erg_s.is_finite()
            && out.bpt.total_l_ha_obs_erg_s > 0.0
            && out.bpt.total_l_ha_int_erg_s.is_finite()
            && out.bpt.total_l_ha_int_erg_s + 1e-6 >= out.bpt.total_l_ha_obs_erg_s,
        "[{label}] intrinsic H-alpha luminosity must be > 0 and >= attenuated observed luminosity (obs={:.3e}, int={:.3e})",
        out.bpt.total_l_ha_obs_erg_s,
        out.bpt.total_l_ha_int_erg_s
    );

    // SED energy balance & broadband filter finiteness
    assert!(
        out.sed.l_bol_lsun.is_finite() && out.sed.l_bol_lsun > 0.0,
        "[{label}] invalid bolometric luminosity {}",
        out.sed.l_bol_lsun
    );
    assert!(
        out.sed.l_ir_lsun.is_finite() && out.sed.l_ir_lsun >= 0.0,
        "[{label}] invalid IR luminosity {}",
        out.sed.l_ir_lsun
    );
    assert!(
        out.sed.energy_balance_rel_err.is_finite() && out.sed.energy_balance_rel_err < 0.05,
        "[{label}] SED energy balance error too large: {:.4} (L_abs={:.3e}, L_IR={:.3e})",
        out.sed.energy_balance_rel_err,
        out.sed.l_abs_lsun,
        out.sed.l_ir_lsun
    );
    assert!(
        !out.sed.filters.is_empty()
            && out
                .sed
                .filters
                .iter()
                .all(|f| f.flux_mjy.is_finite() && f.flux_mjy >= 0.0),
        "[{label}] non-finite JWST/ALMA filter photometry"
    );
}

#[allow(clippy::too_many_arguments)] // test helper: one spectrum, its fit setup and its known truth
fn assert_voigt_and_aod_cohesion(
    line_id: &str,
    vel_kms: &[f64],
    flux: &[f64],
    flux_err: &[f64],
    initial_guesses: Vec<VoigtComponentGuess>,
    resolving_power: Option<f64>,
    truth_log_n: f64,
    lm_tol_dex: f64,
    label: &str,
) -> VoigtLmResult {
    let lm_req = VoigtLmRequest {
        transitions: vec![TransitionSpectrumInput {
            line_id: Some(line_id.to_string()),
            label: Some(line_id.to_string()),
            lambda_rest_a: None,
            f_osc: None,
            gamma_s: None,
            vel_kms: vel_kms.to_vec(),
            flux: flux.to_vec(),
            flux_err: flux_err.to_vec(),
            resolving_power,
            lsf: None,
            redshift: None,
        }],
        resolving_power,
        lsf: None,
        redshift: None,
        initial_components: initial_guesses,
        max_iterations: Some(80),
        v_fit_min_kms: Some(-250.0),
        v_fit_max_kms: Some(250.0),
        object_name: Some(label.to_string()),
    };

    let fit = fit_voigt_lm(&lm_req).unwrap_or_else(|e| panic!("[{label}] fit_voigt_lm failed: {e}"));
    assert!(
        fit.converged,
        "[{label}] Voigt LM did not converge after {} iterations (chi2_red={:.3})",
        fit.iterations, fit.chi2_red
    );
    assert!(
        fit.chi2_red.is_finite() && fit.chi2_red >= 0.0,
        "[{label}] invalid chi2_red={}",
        fit.chi2_red
    );
    assert!(
        fit.log10_n_total.is_finite() && fit.log10_n_total > 10.0 && fit.log10_n_total < 23.0,
        "[{label}] out-of-range fitted log10_n_total={}",
        fit.log10_n_total
    );

    let aod_req = AodRequest {
        strong: AodTransitionInput {
            line_id: Some(line_id.to_string()),
            label: Some(line_id.to_string()),
            lambda_rest_a: None,
            f_osc: None,
            vel_kms: vel_kms.to_vec(),
            flux: flux.to_vec(),
            flux_err: flux_err.to_vec(),
        },
        weak: None,
        v_min_kms: Some(-220.0),
        v_max_kms: Some(220.0),
    };
    let aod = compute_aod_profile(&aod_req)
        .unwrap_or_else(|e| panic!("[{label}] compute_aod_profile failed: {e}"));
    assert!(
        aod.strong.log10_n_a.is_finite() && aod.strong.log10_n_a > 10.0,
        "[{label}] invalid AOD log10_n_a={}",
        aod.strong.log10_n_a
    );
    // Both estimators are checked against the known input column: LM always within `lm_tol_dex`.
    // AOD within 0.1 dex when unsaturated (min flux > 0.1); when saturated it is a lower bound
    // (Savage & Sembach 1991), so it may not exceed the truth by more than 0.05 dex.
    assert!(
        (fit.log10_n_total - truth_log_n).abs() < lm_tol_dex,
        "[{label}] LM log N {:.3} vs truth {truth_log_n:.3} (tol {lm_tol_dex} dex)",
        fit.log10_n_total
    );
    let min_flux = flux.iter().copied().fold(f64::INFINITY, f64::min);
    if min_flux > 0.1 {
        assert!(
            (aod.strong.log10_n_a - truth_log_n).abs() < 0.1,
            "[{label}] AOD log N {:.3} vs truth {truth_log_n:.3} (unsaturated, tol 0.1 dex)",
            aod.strong.log10_n_a
        );
    } else {
        assert!(
            aod.strong.log10_n_a <= truth_log_n + 0.05,
            "[{label}] saturated AOD log N {:.3} above truth {truth_log_n:.3} + 0.05",
            aod.strong.log10_n_a
        );
    }
    eprintln!(
        "[{label}] truth {truth_log_n:.3}, LM {:.3}, AOD {:.3}, min flux {min_flux:.3}",
        fit.log10_n_total, aod.strong.log10_n_a
    );
    fit
}

// ============================================================================
// 1. Always-Running CI-Safe Full-Suite Cohesion Tests
// ============================================================================

#[test]
fn ci_cohesion_voigt_lm_and_aod_doublet_convergence() {
    let vel: Vec<f64> = (-200..=200).map(|i| i as f64 * 1.5).collect();
    let true_comps = [(-32.0, 14.15, 24.0), (28.0, 13.85, 19.0)];
    let flux = evaluate_voigt_transition_flux(
        1031.9261,
        0.1325,
        4.17e8,
        &vel,
        &true_comps,
        Some(20_000.0),
    );
    let ferr = vec![0.02; vel.len()];

    // Perturbed initial guesses
    let guesses = vec![
        VoigtComponentGuess {
            v_center_kms: -26.0,
            log10_n_cm2: 13.9,
            b_kms: 28.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
        VoigtComponentGuess {
            v_center_kms: 34.0,
            log10_n_cm2: 13.6,
            b_kms: 22.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        },
    ];

    // Known input: log N_tot = log10(10^14.15 + 10^13.85) = 14.326.
    let truth = (10f64.powf(14.15) + 10f64.powf(13.85)).log10();
    let fit = assert_voigt_and_aod_cohesion(
        "OVI_1032",
        &vel,
        &flux,
        &ferr,
        guesses,
        Some(20_000.0),
        truth,
        0.05,
        "ci_ovi_2comp",
    );
    let mut comps = fit.components.clone();
    comps.sort_by(|a, b| a.v_center_kms.total_cmp(&b.v_center_kms));
    assert_eq!(comps.len(), true_comps.len());
    for (c, &(v, log_n, b)) in comps.iter().zip(true_comps.iter()) {
        assert!(
            (c.v_center_kms - v).abs() < 3.0
                && (c.b_kms - b).abs() < 3.0
                && (c.log10_n_cm2 - log_n).abs() < 0.05,
            "component (v={:.2}, logN={:.3}, b={:.2}) vs truth ({v}, {log_n}, {b})",
            c.v_center_kms,
            c.log10_n_cm2,
            c.b_kms
        );
    }
}

#[test]
fn ci_cohesion_radial_profiles_nebular_sed_and_multisim_invariants() {
    // 1) Synthetic nebular disk -> radial profiles + BPT/SED energy balance
    let disk = generate_demo_nebular_disk(6_000);
    assert_radial_profiles_sane(&disk, "ci_nebular_disk");
    assert_nebular_sed_energy_balance(&disk, "ci_nebular_disk");

    // Verify synthetic PartType4 star hsml sanity
    let stars = disk
        .stars
        .as_ref()
        .expect("demo nebular disk must contain PartType4 stars");
    assert!(!stars.is_empty());
    assert_eq!(stars.hsml_kpc.len(), stars.len());
    assert!(
        stars
            .hsml_kpc
            .iter()
            .all(|h| h.is_finite() && *h >= 0.01 && *h <= 50.0),
        "synthetic star hsml out of physical bounds"
    );

    // 2) Multi-Sim Comparison self-symmetry & cross-suite invariants
    let spec_tng = SimTargetSpec::preset_tng50_488530();
    let spec_fire = SimTargetSpec::preset_fire2_m12i();
    let (snap_tng, meta_tng) = synthesize_suite_snapshot(&spec_tng);
    let (snap_fire, meta_fire) = synthesize_suite_snapshot(&spec_fire);

    let req = MultiSimCompareRequest {
        sim_a: spec_tng.clone(),
        sim_b: spec_tng.clone(),
        field: "nH".to_string(),
        scale_mode: CompareScaleMode::Virial,
        view: CompareView::FaceOn,
        grid_size: 48,
        n_radial_bins: 12,
        phase_bins: 24,
        ..MultiSimCompareRequest::default()
    };

    let self_cmp = compare_two_snapshots(
        &snap_tng,
        meta_tng.clone(),
        &snap_tng,
        meta_tng.clone(),
        &req,
    );
    assert!(
        self_cmp.scorecard.ssim > 0.999,
        "self-comparison SSIM must be ~1.0, got {}",
        self_cmp.scorecard.ssim
    );
    assert!(
        self_cmp.scorecard.rmse_dex < 1e-6,
        "self-comparison RMSE must be ~0, got {}",
        self_cmp.scorecard.rmse_dex
    );
    assert!(
        self_cmp.scorecard.emd_phase_w1 < 1e-6,
        "self-comparison EMD must be ~0, got {}",
        self_cmp.scorecard.emd_phase_w1
    );

    let cross_req = MultiSimCompareRequest {
        sim_a: spec_tng,
        sim_b: spec_fire,
        ..req
    };
    let cross_cmp = compare_two_snapshots(&snap_tng, meta_tng, &snap_fire, meta_fire, &cross_req);
    assert!(cross_cmp.scorecard.pearson_r.is_finite());
    assert!(cross_cmp.scorecard.rmse_dex.is_finite() && cross_cmp.scorecard.rmse_dex > 0.0);
    assert!(
        cross_cmp.scorecard.emd_phase_w1.is_finite() && cross_cmp.scorecard.emd_phase_w1 >= 0.0
    );
    assert!(!cross_cmp.radial_profiles.is_empty());
}

// ============================================================================
// 2. Guarded Real ASU Sol Multi-Sim End-to-End Scientific Stress Audit
//    (Skip when CGS_SOL_DATA_DIR is unset, e.g. on GitHub CI; with it set every dataset
//    is required, see tests/common/sol.rs)
// ============================================================================

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_tng50_cutout_590218_full_physics_cohesion_audit() {
    let Some(path) = sol_data_path("HALOSIGHT_TEST_TNG50_CUTOUT", "FIRE_FINESST/cutout_590218.hdf5")
    else {
        return;
    };

    let t0 = Instant::now();
    // Bounded 150 kpc crop keeps the end-to-end audit fast while loading >250k real gas cells + stars
    let filter = SubvolumeFilter {
        center_kpc: None,
        radius_kpc: Some(150.0),
        max_cells: None,
    };
    let (snap, stats) = load_hdf5_subvolume(&path, &filter)
        .expect("load real TNG50-1 cutout_590218.hdf5 (150 kpc crop)");

    // 1) Particle count & adaptive / explicit PartType4 StellarHsml sanity
    assert!(
        snap.len() > 250_000 && snap.len() < 417_504,
        "expected 250k < gas_cells < 417,504 for 150 kpc crop, got {}",
        snap.len()
    );
    let stars = snap
        .stars
        .as_ref()
        .expect("real TNG50-1 cutout_590218.hdf5 must include PartType4 stars");
    assert!(
        stars.len() > 100_000,
        "expected >100k PartType4 star particles in TNG50-1 590218, got {}",
        stars.len()
    );
    assert_eq!(stars.hsml_kpc.len(), stars.len());
    let (mut h_min, mut h_max, mut finite_pos) = (f32::INFINITY, f32::NEG_INFINITY, 0usize);
    for &h in &stars.hsml_kpc {
        if h.is_finite() && h > 0.0 {
            finite_pos += 1;
            h_min = h_min.min(h);
            h_max = h_max.max(h);
        }
    }
    assert_eq!(
        finite_pos,
        stars.len(),
        "every PartType4 star must have finite positive hsml_kpc"
    );
    assert!(
        h_min >= 0.001 && h_max <= 100.0,
        "PartType4 StellarHsml bounds [{h_min:.4}, {h_max:.4}] kpc out of sane galactic range"
    );

    // 2) Radial thermodynamic profiles finiteness & monotonicity
    assert_radial_profiles_sane(&snap, "sol_tng50_590218");

    // 3) Real SALSA Voronoi raycast -> 16-ion Voigt synthesis -> LM Voigt + AOD convergence
    let index = SpatialIndex::build(&snap);
    let ray_spec = RaySpec {
        origin_kpc: [18.0, 0.0, -140.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 280.0,
        step_kpc: None,
        num_samples: Some(512),
        redshift: Some(snap.meta.redshift),
        hubble_flow: false,
    };
    let ray = index.cast_ray(&snap, &ray_spec);
    let total_path_kpc: f64 = ray.samples.iter().map(|s| s.dl_kpc).sum();
    assert!(
        (total_path_kpc - 280.0).abs() < 1e-6,
        "SALSA path-length conservation violated: {}",
        total_path_kpc
    );
    let synth_cfg = SynthesisConfig {
        v_min_kms: -450.0,
        v_max_kms: 450.0,
        num_pixels: 451,
        resolving_power: Some(20_000.0),
        snr: None,
        ..SynthesisConfig::default()
    };
    let spectra = synthesize_all_16_ions(&ray.samples, &synth_cfg);
    assert_eq!(spectra.len(), 16);

    // Pick a detected metal/HI ion (prefer OVI or CIV or HI) and verify Voigt LM + AOD convergence
    let target_spec = spectra
        .iter()
        .find(|s| s.ion == IonId::OVI && s.log10_n_cm2 > 12.8 && s.log10_n_cm2 < 16.5)
        .or_else(|| {
            spectra
                .iter()
                .find(|s| s.ion == IonId::CIV && s.log10_n_cm2 > 12.5 && s.log10_n_cm2 < 16.5)
        })
        .or_else(|| spectra.iter().find(|s| s.ion == IonId::HI))
        .expect("synthesized 16-ion spectrum must contain HI/OVI/CIV");

    let line_id = match target_spec.ion {
        IonId::OVI => "OVI_1032",
        IonId::CIV => "CIV_1548",
        _ => "HI_1216",
    };
    let min_idx = target_spec
        .flux_lsf
        .iter()
        .enumerate()
        .min_by(|a, b| a.1.total_cmp(b.1))
        .map(|(i, _)| i)
        .unwrap_or(target_spec.velocity_kms.len() / 2);
    let v0 = target_spec.velocity_kms[min_idx].clamp(-200.0, 200.0);
    let ferr = vec![0.03; target_spec.flux_lsf.len()];

    assert_voigt_and_aod_cohesion(
        line_id,
        &target_spec.velocity_kms,
        &target_spec.flux_lsf,
        &ferr,
        vec![VoigtComponentGuess {
            v_center_kms: v0,
            log10_n_cm2: target_spec.log10_n_cm2.clamp(12.5, 16.0),
            b_kms: 28.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        }],
        Some(20_000.0),
        target_spec.log10_n_cm2,
        0.2,
        "sol_tng50_590218_ray",
    );

    // 4) JWST / ALMA BPT & Dust SED energy balance on real TNG50-1 cells + stars
    assert_nebular_sed_energy_balance(&snap, "sol_tng50_590218");

    eprintln!(
        "[sol_tng50_590218] PASS: gas={} (from {}), stars={} (hsml [{:.4}, {:.2}] kpc), ion={} (logN_true={:.2}), total {:.1} ms",
        snap.len(),
        stats.raw_cells_scanned,
        stars.len(),
        h_min,
        h_max,
        line_id,
        target_spec.log10_n_cm2,
        t0.elapsed().as_secs_f64() * 1000.0
    );
}

#[test]
#[ignore = "needs local HPC simulation data (set CGS_SOL_DATA_DIR)"]
fn sol_multisim_real_cross_code_tng50_fire2_simba_audit() {
    let p_tng = sol_data_path(
        "HALOSIGHT_TEST_TNG50_SLIM_488530",
        "cgm_work/data/cutout_slim_R400_sub488530.hdf5",
    );
    let p_fire = sol_data_path(
        "HALOSIGHT_TEST_FIRE2_SLIM_M12I",
        "cgm_work/data/fire2_server_gal/m12i/cutout_slim_R400.hdf5",
    );
    let p_simba = sol_data_path(
        "HALOSIGHT_TEST_SIMBA_SLIM_G825",
        "cgm_work/data/simba_gal/simba100_g825/cutout_slim_R400.hdf5",
    );

    // With CGS_SOL_DATA_DIR set all three are required (sol_data_path panics on a missing one).
    if p_tng.is_none() && p_fire.is_none() && p_simba.is_none() {
        return;
    }

    let t0 = Instant::now();
    // Bounded-RAM 60k-cell subvolume loads keep multi-code real-HDF5 audit fast (~2-5 s total)
    let budget = SubvolumeFilter {
        center_kpc: None,
        radius_kpc: Some(200.0),
        max_cells: Some(60_000),
    };

    let mut loaded: Vec<(&'static str, GasSnapshot, SimTargetSpec)> = Vec::new();

    // The three slim cutouts share the TNG field schema (GFM_*); the code is read from
    // CutoutInfo.Selection["source"], so each must still load as its own code.
    if let Some(p_tng) = &p_tng {
        let (s, st) = load_hdf5_subvolume(p_tng, &budget).expect("load real TNG50-1 sub488530");
        assert!(s.len() > 10_000 && s.len() <= 60_000);
        assert_eq!(s.meta.format, SimFormat::ArepoTng, "TNG50-1 slim cutout format");
        assert_radial_profiles_sane(&s, "sol_tng50_488530");
        eprintln!(
            "[sol_multisim] TNG50-1 488530: loaded {}/{} cells in {:.1} ms",
            st.cells_loaded, st.raw_cells_scanned, st.elapsed_ms
        );
        loaded.push(("TNG50-1", s, SimTargetSpec::preset_tng50_488530()));
    }

    if let Some(p_fire) = &p_fire {
        let (s, st) = load_hdf5_subvolume(p_fire, &budget).expect("load real FIRE-2 m12i cutout");
        assert!(s.len() > 10_000 && s.len() <= 60_000);
        assert_eq!(s.meta.format, SimFormat::GizmoFire, "FIRE-2 m12i slim cutout format");
        // FIRE-2 has no effective equation of state (Hopkins et al. 2018, MNRAS 480, 800).
        assert_eq!(s.meta.eeos_reconstructed_cells, 0, "FIRE-2 gas must not get the SH03 clamp");
        assert_radial_profiles_sane(&s, "sol_fire2_m12i");
        let stars = s
            .stars
            .as_ref()
            .expect("FIRE-2 m12i slim cutout must populate PartType4 stars");
        assert!(!stars.is_empty(), "FIRE-2 m12i PartType4 stars must be non-empty");
        assert_eq!(stars.hsml_kpc.len(), stars.len());
        assert!(
            stars
                .hsml_kpc
                .iter()
                .all(|h| h.is_finite() && *h >= 0.01 && *h <= 50.0),
            "FIRE-2 m12i PartType4 adaptive 16-NN hsml out of bounds"
        );
        eprintln!(
            "[sol_multisim] FIRE-2 m12i: loaded {}/{} cells (stars={}) in {:.1} ms",
            st.cells_loaded,
            st.raw_cells_scanned,
            s.stars.as_ref().map(|x| x.len()).unwrap_or(0),
            st.elapsed_ms
        );
        loaded.push(("FIRE-2", s, SimTargetSpec::preset_fire2_m12i()));
    }

    if let Some(p_simba) = &p_simba {
        let (s, st) = load_hdf5_subvolume(p_simba, &budget).expect("load real SIMBA-100 g825");
        assert!(s.len() > 1_000 && s.len() <= 60_000);
        assert_eq!(s.meta.format, SimFormat::Simba, "SIMBA-100 g825 slim cutout format");
        assert_radial_profiles_sane(&s, "sol_simba100_g825");
        eprintln!(
            "[sol_multisim] SIMBA-100 g825: loaded {}/{} cells (stars={}) in {:.1} ms",
            st.cells_loaded,
            st.raw_cells_scanned,
            s.stars.as_ref().map(|x| x.len()).unwrap_or(0),
            st.elapsed_ms
        );
        loaded.push(("SIMBA-100", s, SimTargetSpec::preset_simba100_mw()));
    }

    assert!(
        loaded.len() >= 2,
        "cross-code audit needs at least two suites, got {}",
        loaded.len()
    );

    // Verify self-symmetry invariant on the first real simulation
    let (name0, snap0, spec0) = &loaded[0];
    let meta0 = meta_from_loaded_snapshot(snap0, name0, spec0);
    let base_req = MultiSimCompareRequest {
        sim_a: spec0.clone(),
        sim_b: spec0.clone(),
        field: "nH".to_string(),
        scale_mode: CompareScaleMode::Virial,
        view: CompareView::FaceOn,
        grid_size: 48,
        n_radial_bins: 12,
        phase_bins: 24,
        ..MultiSimCompareRequest::default()
    };
    let self_res = compare_two_snapshots(snap0, meta0.clone(), snap0, meta0.clone(), &base_req);
    assert!(
        self_res.scorecard.ssim > 0.999
            && self_res.scorecard.rmse_dex < 1e-6
            && self_res.scorecard.emd_phase_w1 < 1e-6,
        "[{name0}] real-data self-comparison invariant failed: SSIM={}, RMSE={}, EMD={}",
        self_res.scorecard.ssim,
        self_res.scorecard.rmse_dex,
        self_res.scorecard.emd_phase_w1
    );

    // Cross-compare every real simulation pair (TNG50-1 vs FIRE-2, TNG50-1 vs SIMBA-100, etc.)
    for (name_b, snap_b, spec_b) in loaded.iter().skip(1) {
        let meta_b = meta_from_loaded_snapshot(snap_b, name_b, spec_b);
        let pair_req = MultiSimCompareRequest {
            sim_a: spec0.clone(),
            sim_b: spec_b.clone(),
            ..base_req.clone()
        };
        let cmp = compare_two_snapshots(snap0, meta0.clone(), snap_b, meta_b, &pair_req);
        assert!(
            cmp.scorecard.pearson_r.is_finite()
                && cmp.scorecard.ssim.is_finite()
                && cmp.scorecard.rmse_dex.is_finite()
                && cmp.scorecard.emd_phase_w1.is_finite()
                && cmp.scorecard.ks_stat_field.is_finite(),
            "[{name0} vs {name_b}] non-finite multi-sim comparison metrics"
        );
        // Regression band, not a literature value: face-on n_H map RMSE of these cutouts (48^2 grid,
        // 200 kpc, 60k-cell budget), +-0.15 dex, measured on 2026-12-28.
        // The values of 2026-12-04 (1.319 and 1.292) were wrong. The TNG50-1 gas loaded within 200 kpc
        // covers only half of the map, and each pixel with gas in one galaxy alone was scored against
        // the floor n_H = 10^-6.8 cm^-3. Since 1d499294d only pixels with gas in both count, which
        // alone moves the FIRE-2 value from 1.321 to 0.771 (same files, same reader). The disk frame
        // fix a734e76fd gives 0.738. The m12i file was rebuilt with stars on 2026-12-05: the code of
        // 2026-12-04 gives 1.321 on it, so the new file is not the cause. Nor is the cell budget: all
        // cells give 0.735 and 0.636.
        let expected_rmse = match (*name0, *name_b) {
            ("TNG50-1", "FIRE-2") => 0.738,
            ("TNG50-1", "SIMBA-100") => 0.635,
            pair => panic!("no recorded RMSE band for {pair:?}"),
        };
        assert!(
            (cmp.scorecard.rmse_dex - expected_rmse).abs() < 0.15
                && cmp.scorecard.emd_phase_w1 > 0.0,
            "[{name0} vs {name_b}] n_H map RMSE {:.3} dex, recorded {expected_rmse} +- 0.15",
            cmp.scorecard.rmse_dex
        );
        assert!(!cmp.radial_profiles.is_empty());
        eprintln!(
            "[sol_multisim] {name0} vs {name_b}: SSIM={:.3}, r={:.3}, RMSE={:.3} dex, EMD={:.3}, KS={:.3}",
            cmp.scorecard.ssim,
            cmp.scorecard.pearson_r,
            cmp.scorecard.rmse_dex,
            cmp.scorecard.emd_phase_w1,
            cmp.scorecard.ks_stat_field
        );
    }

    eprintln!(
        "[sol_multisim] PASS across {} real simulation suites in {:.1} ms",
        loaded.len(),
        t0.elapsed().as_secs_f64() * 1000.0
    );
}
