//! Physics-pinned regression tests for R11 science core audit fixes (#1771):
//! 1. COS LSF observed-frame `(1 + z) * lambda_rest` gating via `CosLsf::table_covers` with
//!    explicit fallback warning (synthesis + LM Voigt fitting).
//! 2. Explicit `z = 0` FG11 UVB validity warnings at `z > 0` across emissivity, maps, PPV, and
//!    3D volume cubes (while `Cloudy23Fg20` does not emit the z=0 warning).
//! 3. `phase_space.rs` virial scale derivation (no hardcoded 8.5e14 Msun / 1850 kpc / z=0.05)
//!    and quenched dwarf (`sfr <= 0`, `log_mstar < 7`) classification without `f_hi = 0.22` bug.
//! 4. Cross-cutting physical constant & Planck18 cosmology parity across `cgs-core`.
//! 5. Unbiased negative-tau_a AOD in `kinematics.rs`, interpolated trapezoidal `dv90` parity
//!    between `voigt.rs` and `kinematics.rs`, and `snr_per_pixel` demo noise parity.

use cgs_core::cos_lsf::CosLsf;
use cgs_core::cosmology::{
    MSUN_G, PLANCK18_H0_KMS_MPC, PLANCK18_OMEGA_L, PLANCK18_OMEGA_M,
};
use cgs_core::eazy_sextractor_toolkit::{export_zphot_param, EazyRequest};
use cgs_core::emissivity::{
    evaluate_all_emissivities_at_z, evaluate_all_emissivities_at_z_with_model,
    uvb_redshift_warning,
};
use cgs_core::gizmo_fire_toolkit;
use cgs_core::catalog::{
    CatalogColumn, CatalogFamily, CatalogTable, JoinMode, JoinedCatalogStore,
};
use cgs_core::ionization::{IonId, IonizationModel, NUM_IONS};
use cgs_core::kinematics::compute_kinematics;
use cgs_core::lenstronomy_toolkit::LenstronomyPreset;
use cgs_core::maps::{render_field_map, MapField, MapMethod, MapRequest, MapWeight};
use cgs_core::phase_space::{analyze_phase_space, PhaseSpaceRequest};
use cgs_core::ppv::{render_ppv_cube, PpvRequest};
use cgs_core::profiles;
use cgs_core::projections::ProjectionCamera;
use cgs_core::raycast::{RayCellSample, SpatialIndex};
use cgs_core::snapshot::GasSnapshot;
use cgs_core::sph_deposit::Deposition;
use cgs_core::universal_import;
use cgs_core::voigt::{snr_per_pixel, synthesize_ion_spectrum, SynthesisConfig, AMU_G};
use cgs_core::voigt_fit::{
    build_demo_spectrum, evaluate_voigt_transition_flux_with_lsf_at_z, fit_voigt_lm, lookup_line,
    TransitionSpectrumInput, VoigtComponentGuess, VoigtLmRequest,
};
use cgs_core::volume::{voxelize_cube_raw, VolumeField, VolumeRequest};

fn single_cell_sample(ion: IonId, log10_n: f64, temp_k: f64, v_los_kms: f64) -> RayCellSample {
    const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
    let dl_kpc = 1.0;
    let mut ion_densities = [0.0_f64; NUM_IONS];
    ion_densities[ion.index()] = 10.0_f64.powf(log10_n) / (dl_kpc * KPC_TO_CM);
    RayCellSample {
        cell_index: 0,
        s_kpc: 0.5,
        dl_kpc,
        v_los_kms,
        nh_cm3: 1.0e-3,
        temp_k,
        z_zsun: 1.0,
        ion_densities,
    }
}

// ============================================================================
// 1. COS LSF observed-frame gating & explicit fallback warning
// ============================================================================

#[test]
fn cos_lsf_synthesis_gates_on_observed_frame_wavelength() {
    let sample = single_cell_sample(IonId::OVI, 14.3, 3.0e5, 0.0);
    let base = SynthesisConfig {
        v_min_kms: -200.0,
        v_max_kms: 200.0,
        num_pixels: 401,
        b_turb_kms: 12.0,
        resolving_power: Some(20_000.0),
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 0,
        run_voigt_fit: false,
    };

    // O VI 1031.93 A at z = 0.0 is OUTSIDE COS G130M LP4 (1134 - 1430 A).
    // Must warn and fall back identically to the Gaussian LSF.
    let gauss = synthesize_ion_spectrum(IonId::OVI, std::slice::from_ref(&sample), &base);
    let cos_z0 = synthesize_ion_spectrum(
        IonId::OVI,
        std::slice::from_ref(&sample),
        &SynthesisConfig {
            lsf: Some(CosLsf::CosG130mLp4),
            redshift: 0.0,
            ..base.clone()
        },
    );
    assert!(
        cos_z0.lsf_warning.is_some(),
        "O VI 1032 A at z=0 with G130M must emit an out-of-band LSF fallback warning"
    );
    let max_diff_z0 = gauss
        .flux_lsf
        .iter()
        .zip(cos_z0.flux_lsf.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f64, f64::max);
    assert!(
        max_diff_z0 < 1e-12,
        "Out-of-band COS LSF must fall back identically to Gaussian LSF, max_diff={max_diff_z0:e}"
    );

    // At z = 0.2, O VI 1031.93 A shifts to 1238.31 A (squarely inside G130M LP4).
    // Must NOT warn and must apply the non-Gaussian COS LSF (different from Gaussian R=20k).
    let cos_z02 = synthesize_ion_spectrum(
        IonId::OVI,
        std::slice::from_ref(&sample),
        &SynthesisConfig {
            lsf: Some(CosLsf::CosG130mLp4),
            redshift: 0.2,
            ..base.clone()
        },
    );
    assert!(
        cos_z02.lsf_warning.is_none(),
        "O VI 1032 A at z=0.2 (1238 A) is inside G130M and must not warn: {:?}",
        cos_z02.lsf_warning
    );
    let max_diff_z02 = gauss
        .flux_lsf
        .iter()
        .zip(cos_z02.flux_lsf.iter())
        .map(|(a, b)| (a - b).abs())
        .fold(0.0_f64, f64::max);
    assert!(
        max_diff_z02 > 1e-3,
        "In-band COS G130M LSF at z=0.2 must visibly differ from Gaussian R=20k (diff={max_diff_z02:e})"
    );

    // G160M LP4 (1420 - 1782 A): LyA 1215.67 A out-of-band at z=0, in-band at z=0.3 (1580.37 A).
    let lya_sample = single_cell_sample(IonId::HI, 13.8, 2.0e4, 0.0);
    let lya_z0 = synthesize_ion_spectrum(
        IonId::HI,
        std::slice::from_ref(&lya_sample),
        &SynthesisConfig {
            lsf: Some(CosLsf::CosG160mLp4),
            redshift: 0.0,
            ..base.clone()
        },
    );
    let lya_z03 = synthesize_ion_spectrum(
        IonId::HI,
        &[lya_sample],
        &SynthesisConfig {
            lsf: Some(CosLsf::CosG160mLp4),
            redshift: 0.3,
            ..base
        },
    );
    assert!(lya_z0.lsf_warning.is_some());
    assert!(lya_z03.lsf_warning.is_none());
}

#[test]
fn cos_lsf_voigt_lm_warns_when_observed_wavelength_is_out_of_band() {
    let ovi = lookup_line("OVI_1032").unwrap();
    let vel: Vec<f64> = (-120..=120).map(|i| i as f64 * 1.5).collect();
    let flux = evaluate_voigt_transition_flux_with_lsf_at_z(
        ovi.lambda_rest_a,
        ovi.f_osc,
        ovi.gamma_s,
        &vel,
        &[(0.0, 14.2, 20.0)],
        Some(20_000.0),
        Some(CosLsf::CosG130mLp4),
        0.0,
    );
    let req = VoigtLmRequest {
        transitions: vec![TransitionSpectrumInput {
            line_id: Some("OVI_1032".into()),
            label: Some("O VI 1032".into()),
            lambda_rest_a: Some(ovi.lambda_rest_a),
            f_osc: Some(ovi.f_osc),
            gamma_s: Some(ovi.gamma_s),
            vel_kms: vel,
            flux,
            flux_err: vec![0.01; 241],
            resolving_power: Some(20_000.0),
            lsf: Some(CosLsf::CosG130mLp4),
            redshift: Some(0.0),
        }],
        resolving_power: Some(20_000.0),
        lsf: Some(CosLsf::CosG130mLp4),
        redshift: Some(0.0),
        initial_components: vec![VoigtComponentGuess {
            v_center_kms: 1.0,
            log10_n_cm2: 14.0,
            b_kms: 22.0,
            fixed: false,
            fix_v: false,
            fix_log_n: false,
            fix_b: false,
            tie_v_to: None,
            tie_b_to: None,
        }],
        max_iterations: Some(50),
        v_fit_min_kms: None,
        v_fit_max_kms: None,
        object_name: None,
    };
    let fit = fit_voigt_lm(&req).expect("fit must converge with Gaussian fallback");
    assert!(
        !fit.warnings.is_empty(),
        "VoigtLmRequest at z=0 with COS G130M on O VI 1032 must report an out-of-band warning"
    );
    assert!(
        fit.warnings[0].contains("1031.93") && fit.warnings[0].contains("Gaussian"),
        "unexpected warning text: {}",
        fit.warnings[0]
    );
}

// ============================================================================
// 2. z=0 FG11 UVB emissivity warning at z > 0 across emissivity, maps, PPV, volume
// ============================================================================

#[test]
fn uvb_z0_warning_propagates_across_emissivity_maps_ppv_and_volume() {
    assert!(uvb_redshift_warning(0.0).is_none());
    let w05 = uvb_redshift_warning(0.5).expect("z=0.5 must produce z=0 UVB warning");
    assert!(w05.contains("FG11") && w05.contains("0.500"));

    // Emissivity API: FG11 warns at z>0, silent at z=0; FG20 does not emit z=0 clamp warning
    let e_z0 = evaluate_all_emissivities_at_z(-3.0, 5.0, 0.0, 10.0, 0.0);
    let e_z05 = evaluate_all_emissivities_at_z(-3.0, 5.0, 0.0, 10.0, 0.5);
    assert!(!e_z0.uvb_redshift_clamped_to_z0 && e_z0.uvb_warning.is_none());
    assert!(e_z05.uvb_redshift_clamped_to_z0 && e_z05.uvb_warning.is_some());
    let expected_tolman_dex = 4.0 * 1.5_f64.log10();
    let got_tolman_dex = e_z0.lines[0].log_sb - e_z05.lines[0].log_sb;
    assert!(
        (got_tolman_dex - expected_tolman_dex).abs() < 1e-10,
        "Tolman dimming mismatch: got {got_tolman_dex}, expected {expected_tolman_dex}"
    );

    let e_c23 = evaluate_all_emissivities_at_z_with_model(
        -3.0,
        5.0,
        0.0,
        10.0,
        0.5,
        IonizationModel::Cloudy23Fg20,
    );
    assert!(!e_c23.uvb_redshift_clamped_to_z0 && e_c23.uvb_warning.is_none());

    // Maps, PPV, and Volume on a small demo snapshot set to z = 0.5
    let mut snap = GasSnapshot::load_preset("demo-cgm", Some(512)).expect("demo-cgm");
    snap.meta.redshift = 0.5;

    let map_sb_z05 = render_field_map(
        &snap,
        &MapRequest {
            field: MapField::Cell(VolumeField::SbLine(0)),
            weight: MapWeight::Volume,
            method: MapMethod::Column,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            half_extent_kpc: 50.0,
            box_rvir: None,
            depth_kpc: Some(100.0),
            n_pix: 16,
            deposition: Deposition::Fast,
            model: IonizationModel::Cloudy17Fg11,
        },
    )
    .expect("sb map z=0.5");
    assert!(map_sb_z05.uvb_warning.is_some());

    let map_nh_z05 = render_field_map(
        &snap,
        &MapRequest {
            field: MapField::Cell(VolumeField::NH),
            weight: MapWeight::Volume,
            method: MapMethod::Weighted,
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            half_extent_kpc: 50.0,
            box_rvir: None,
            depth_kpc: Some(100.0),
            n_pix: 16,
            deposition: Deposition::Fast,
            model: IonizationModel::Cloudy17Fg11,
        },
    )
    .expect("nh map z=0.5");
    assert!(map_nh_z05.uvb_warning.is_none());

    let ppv_z05 = render_ppv_cube(
        &snap,
        &PpvRequest {
            line: "Ha_6563".to_string(),
            camera: ProjectionCamera::from_view_name(&snap, "xy"),
            half_extent_kpc: 50.0,
            depth_kpc: Some(100.0),
            n_pix: 8,
            n_chan: 8,
            dv_kms: Some(40.0),
            instrument: None,
        },
    )
    .expect("ppv z=0.5");
    assert!(ppv_z05.uvb_warning.is_some());

    let idx = SpatialIndex::build(&snap);
    let vol_sb_z05 = voxelize_cube_raw(
        &snap,
        &idx,
        &VolumeRequest {
            field: VolumeField::SbLine(0),
            resolution: 16,
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 50.0,
            redshift: Some(0.5),
            model: IonizationModel::Cloudy17Fg11,
        },
    );
    assert!(vol_sb_z05.uvb_warning.is_some());

    let vol_nh_z05 = voxelize_cube_raw(
        &snap,
        &idx,
        &VolumeRequest {
            field: VolumeField::NH,
            resolution: 16,
            center_kpc: [0.0, 0.0, 0.0],
            half_width_kpc: 50.0,
            redshift: Some(0.5),
            model: IonizationModel::Cloudy17Fg11,
        },
    );
    assert!(vol_nh_z05.uvb_warning.is_none());
}

// ============================================================================
// 3. phase_space.rs virial scaling & quenched dwarf classification
// ============================================================================

#[test]
fn phase_space_derives_host_scales_and_classifies_quenched_dwarfs() {
    // Milky Way-scale host (M200c = 1.2e12 Msun, R200c = 220 kpc, z = 0.0)
    // with 9 quenched dwarfs (sfr = 0, log M* = 5.5..6.8) and 3 star-forming dwarfs (12 total).
    let n = 12usize;
    let r_proj = vec![
        55.0, 110.0, 165.0, 220.0, 40.0, 80.0, 130.0, 180.0, 95.0, 150.0, 200.0, 240.0,
    ];
    let v_los = vec![
        40.0, -70.0, 90.0, -110.0, 30.0, -55.0, 65.0, -85.0, 50.0, -95.0, 105.0, -120.0,
    ];
    let log_mstar = vec![
        5.5, 6.0, 6.5, 5.8, 6.2, 6.7, 5.6, 6.1, 6.4, 6.0, 6.3, 6.8,
    ];
    let sfr = vec![
        0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 0.0, 1.0e-3, 2.0e-3, 5.0e-3,
    ];
    let table = CatalogTable {
        id: "mw_dwarfs".into(),
        name: "mw_dwarfs".into(),
        family: CatalogFamily::GenericTabular,
        path: "mem://mw_dwarfs".into(),
        snapshot_num: Some(99),
        id_column: "SubfindID".into(),
        row_ids: (1..=(n as i64)).collect(),
        row_count: n,
        columns: vec![
            CatalogColumn::from_f64(
                "r_proj_kpc",
                CatalogFamily::GenericTabular,
                r_proj,
                None,
                None,
            ),
            CatalogColumn::from_f64(
                "v_los_kms",
                CatalogFamily::GenericTabular,
                v_los,
                None,
                None,
            ),
            CatalogColumn::from_f64(
                "log_mstar",
                CatalogFamily::GenericTabular,
                log_mstar,
                None,
                None,
            ),
            CatalogColumn::from_f64(
                "sfr",
                CatalogFamily::GenericTabular,
                sfr,
                None,
                None,
            ),
            CatalogColumn::from_f64(
                "m200c_msun",
                CatalogFamily::GenericTabular,
                vec![1.2e12; n],
                None,
                None,
            ),
            CatalogColumn::from_f64(
                "r200c_kpc",
                CatalogFamily::GenericTabular,
                vec![220.0; n],
                None,
                None,
            ),
            CatalogColumn::from_f64(
                "redshift",
                CatalogFamily::GenericTabular,
                vec![0.0; n],
                None,
                None,
            ),
        ],
    };
    let store = JoinedCatalogStore::join_tables(vec![table], JoinMode::Left).unwrap();

    let res = analyze_phase_space(
        Some(&store),
        &PhaseSpaceRequest {
            preset: Some("session_catalog".to_string()),
            ..Default::default()
        },
    );

    assert!(res.from_catalog);
    // Must read the Milky Way host parameters rather than hardcoding 8.5e14 Msun / 1850 kpc / z=0.05
    assert!(
        (res.r200c_kpc - 220.0).abs() < 1e-6,
        "expected r200c_kpc=220, got {}",
        res.r200c_kpc
    );
    assert!(
        (res.m200c_msun - 1.2e12).abs() / 1.2e12 < 1e-6,
        "expected m200c_msun=1.2e12, got {}",
        res.m200c_msun
    );
    assert!(
        res.redshift.abs() < 1e-9,
        "expected redshift=0.0 from catalog, got {}",
        res.redshift
    );
    let sat2 = res.satellites.iter().find(|s| s.id == 2).unwrap();
    assert!(
        (sat2.r_over_r200 - 0.5).abs() < 1e-6,
        "110 kpc / 220 kpc must be 0.5, got {}",
        sat2.r_over_r200
    );

    // First 9 dwarfs (id 1..=9) have sfr = 0.0 and log_mstar < 7.0: must be quenched with f_hi = 0.01
    for sid in 1..=9_i64 {
        let sat = res.satellites.iter().find(|s| s.id == sid).unwrap();
        assert!(
            sat.log_ssfr_yr <= -13.9,
            "quenched dwarf {sid} (log_mstar={}) must have log_ssfr_yr <= -14, got {}",
            sat.log_mstar,
            sat.log_ssfr_yr
        );
        assert!(
            sat.is_quenched,
            "quenched dwarf {sid} must have is_quenched=true"
        );
        assert!(
            (sat.f_hi - 0.01).abs() < 1e-9,
            "quenched dwarf {sid} must have f_hi=0.01 (not 0.22), got {}",
            sat.f_hi
        );
    }
    // 10th dwarf has sfr = 1e-3, log_mstar = 6.0 => log_ssfr_yr = -9.0 (star-forming, f_hi = 0.22)
    let sat10 = res.satellites.iter().find(|s| s.id == 10).unwrap();
    assert!((sat10.log_ssfr_yr - (-9.0)).abs() < 1e-6);
    assert!(!sat10.is_quenched);
    assert!((sat10.f_hi - 0.22).abs() < 1e-9);
    assert!(
        (res.global_f_quenched - 0.75).abs() < 1e-6,
        "9/12 dwarfs are quenched, got {}",
        res.global_f_quenched
    );
}

// ============================================================================
// 4. Cross-cutting constant & cosmology parity
// ============================================================================

#[test]
fn physical_constants_and_planck18_cosmology_are_unified() {
    assert_eq!(profiles::MSUN_G, MSUN_G);
    assert_eq!(universal_import::MSUN_G, MSUN_G);

    let expected_ntot_over_ne = 1.0 + profiles::N_NUCLEI_OVER_NH / profiles::NE_OVER_NH_IONIZED;
    assert!(
        (profiles::NTOT_OVER_NE_IONIZED - expected_ntot_over_ne).abs() < 1e-14,
        "NTOT_OVER_NE_IONIZED mismatch: {} vs {expected_ntot_over_ne}",
        profiles::NTOT_OVER_NE_IONIZED
    );

    assert_eq!(gizmo_fire_toolkit::PLANCK18_H0, PLANCK18_H0_KMS_MPC);
    assert_eq!(gizmo_fire_toolkit::PLANCK18_OMEGA_M, PLANCK18_OMEGA_M);
    assert_eq!(gizmo_fire_toolkit::PLANCK18_OMEGA_L, PLANCK18_OMEGA_L);

    let lens = LenstronomyPreset::SlacsEinsteinRing.default_request();
    assert_eq!(lens.h0_kms_mpc, PLANCK18_H0_KMS_MPC);
    assert_eq!(lens.omega_m, PLANCK18_OMEGA_M);

    let zphot_param = export_zphot_param(&EazyRequest::default());
    assert!(
        zphot_param.contains("67.36"),
        "zphot.param missing 67.36:\n{zphot_param}"
    );
    assert!(
        zphot_param.contains("0.3153"),
        "zphot.param missing 0.3153:\n{zphot_param}"
    );
    assert!(
        zphot_param.contains("0.6847"),
        "zphot.param missing 0.6847:\n{zphot_param}"
    );
}

// ============================================================================
// 5. Kinematics AOD negative tau_a, dv90 parity, and demo snr_per_pixel parity
// ============================================================================

#[test]
fn kinematics_retains_negative_tau_a_for_unbiased_continuum_aod() {
    let n = 201usize;
    let vel: Vec<f64> = (0..n).map(|i| -100.0 + i as f64).collect();
    // Alternating +/- 5% continuum noise around F = 1.0 with zero true absorption.
    let flux: Vec<f64> = (0..n)
        .map(|i| if i % 2 == 0 { 1.05 } else { 0.95 })
        .collect();
    let spec = IonId::OVI.spec();
    let kin = compute_kinematics(&vel, &flux, spec.lambda_a, spec.f_osc, 20.0);

    // Without clipping F>=1 to 0, +/-5% alternating noise integrates to 2nd-order Jensen
    // ~0.00125/pix (log10 N_AOD ~ 11.84), whereas clipping F >= 1 to tau_a = 0 produces
    // ~20x larger positive bias (log10 N_AOD ~ 13.15).
    assert!(
        kin.log_n_aod < 12.3,
        "continuum log10 N_AOD={:.3} shows positive clipping bias (expected < 12.3)",
        kin.log_n_aod
    );
}

#[test]
fn voigt_synthesis_dv90_matches_kinematics_trapezoidal_cdf() {
    // Two-component asymmetric absorber synthesized with LSF (no noise)
    let s1 = single_cell_sample(IonId::CIV, 13.7, 1.0e5, -35.0);
    let s2 = single_cell_sample(IonId::CIV, 13.4, 1.0e5, 45.0);
    let cfg = SynthesisConfig {
        v_min_kms: -250.0,
        v_max_kms: 250.0,
        num_pixels: 251, // 2 km/s pixels to exercise sub-pixel interpolation
        b_turb_kms: 10.0,
        resolving_power: Some(20_000.0),
        lsf: None,
        redshift: 0.0,
        resolving_power_euv: None,
        resolving_power_xray: None,
        snr: None,
        noise_seed: 0,
        run_voigt_fit: false,
    };
    let sp = synthesize_ion_spectrum(IonId::CIV, &[s1, s2], &cfg);
    let spec = IonId::CIV.spec();
    let kin = compute_kinematics(&sp.velocity_kms, &sp.flux_lsf, spec.lambda_a, spec.f_osc, 100.0);

    // Both voigt.rs and kinematics.rs now use interpolated trapezoidal CDF on the LSF-convolved
    // apparent optical depth, so dv90 and v_centroid must agree tightly.
    let dv90_diff = (sp.dv90_kms - kin.dv90_kms).abs();
    assert!(
        dv90_diff < 0.5,
        "voigt.rs dv90 ({:.3}) and kinematics.rs dv90 ({:.3}) diverged by {dv90_diff:.3} km/s",
        sp.dv90_kms,
        kin.dv90_kms
    );
    let vcen_diff = (sp.v_centroid_kms - kin.v_centroid_kms).abs();
    assert!(
        vcen_diff < 0.5,
        "voigt.rs v_centroid ({:.3}) and kinematics.rs v_centroid ({:.3}) diverged by {vcen_diff:.3} km/s",
        sp.v_centroid_kms,
        kin.v_centroid_kms
    );
    const { assert!(AMU_G > 1.66e-24 && AMU_G < 1.67e-24); }
}

#[test]
fn demo_spectra_apply_snr_per_pixel_not_resel_snr() {
    for (preset, snr_resel) in [("cos_ovi", 25.0_f64), ("hires_mgii", 35.0_f64)] {
        let demo = build_demo_spectrum(preset).unwrap();
        let dv = (demo.vel_kms[1] - demo.vel_kms[0]).abs();
        let expected_snr_pix = snr_per_pixel(snr_resel, dv, demo.resolving_power);
        // Continuum pixels at the far edge of the velocity window have F_clean ~ 1.0,
        // where apply_photon_noise sets sigma_flux = 1.0 / snr_pix.
        let edge_err = demo.flux_err[0];
        let expected_err = 1.0 / expected_snr_pix;
        let rel_err = (edge_err - expected_err).abs() / expected_err;
        assert!(
            rel_err < 0.05,
            "{preset}: continuum flux_err={edge_err:.5} != 1/snr_per_pixel={expected_err:.5} \
             (resel 1/snr={:.5}, snr_pix={expected_snr_pix:.2})",
            1.0 / snr_resel
        );
    }
}
