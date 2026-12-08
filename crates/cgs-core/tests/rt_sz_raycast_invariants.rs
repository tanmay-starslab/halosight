//! Wave 197C: Numerical & Physics Invariant Audit for Radiative Transfer,
//! X-Ray / Sunyaev-Zel'dovich / Radio / Cosmic-Ray, and Raycast / Projection / Packfile Kernels.

use std::io::Cursor;

use cgs_core::cloudy_toolkit::{generate_cloudy_in_deck, CloudySedKind, CloudyToolkitRequest};
use cgs_core::cosmic_rays::{
    alfven_speed_kms, analytical_pure_diffusion_ecr, coulomb_loss_rate_cgs,
    disk_calorimetric_fraction, effective_sound_speed_kms, hadronic_loss_rate_cgs,
    sn_cr_injection_erg_s, thermal_sound_speed_kms, CrTransportMode,
};
use cgs_core::cosmology::FlatLcdmCosmology;
use cgs_core::lya_mcrt::{
    lya_sigma0_cm2, run_lya_shell_mcrt, run_lya_snapshot_mcrt, thermal_velocity_kms,
    voigt_damping_a, LyaShellRequest, LyaSnapshotRequest,
};
use cgs_core::packfile::{CompressionCodec, PackfileReader, PackfileWriter};
use cgs_core::projections::{gas_los_extent_kpc, ProjectionCamera};
use cgs_core::radio::{
    compute_hi21cm_profile, compute_synchrotron_maps, synchrotron_prefactor_cgs, Hi21cmRequest,
    SynchrotronRequest,
};
use cgs_core::raycast::{
    absorption_path_length_dx, advance_redshift_comoving, advance_redshift_proper,
    compound_chi_per_box_kpc, compound_ray_z_end, max_comoving_length_to_horizon_kpc,
    max_proper_length_to_horizon_kpc,
};
use cgs_core::snapshot::GasSnapshot;
use cgs_core::trident_yt_toolkit::{run_trident_yt_toolkit, TridentYtRequest};
use cgs_core::xray::{
    bremsstrahlung_emissivity_cgs, synthesize_xray_microcalorimeter, xray_cooling_hard_cgs,
    xray_cooling_soft_cgs, XrayBeamCell, XrayInstrument, XrayLineComplex, XraySynthesisConfig,
};
use cgs_core::xrism_sz::{
    cie_fe_k_emissivities, compute_hse_mass_profile, ln_gamma, polytropic_hydrostatic_profile,
    tsz_delta_t_k, tsz_dimensionless_frequency, tsz_null_frequency_ghz,
    tsz_spectral_distortion_gx, tsz_spectral_distortion_gx_rel, TSZ_NULL_X0,
};

// ============================================================================
// 1. Radiative Transfer / Ly-alpha / CLOUDY / Trident Invariants
// ============================================================================

#[test]
fn lya_atomic_helpers_scaling_and_nonfinite_safety() {
    // Exact temperature scaling: v_th ~ T^(1/2), a_V ~ T^(-1/2), sigma_0 ~ T^(-1/2)
    let v1 = thermal_velocity_kms(1.0e4);
    let v4 = thermal_velocity_kms(4.0e4);
    assert!(
        (v4 / v1 - 2.0).abs() < 1.0e-12,
        "v_th must scale as sqrt(T), got ratio {}",
        v4 / v1
    );

    let a1 = voigt_damping_a(1.0e4);
    let a4 = voigt_damping_a(4.0e4);
    assert!(
        (a1 / a4 - 2.0).abs() < 1.0e-12,
        "Voigt damping a_V must scale as T^(-1/2), got ratio {}",
        a1 / a4
    );

    let s1 = lya_sigma0_cm2(1.0e4);
    let s4 = lya_sigma0_cm2(4.0e4);
    assert!(
        (s1 / s4 - 2.0).abs() < 1.0e-12,
        "sigma_0 must scale as T^(-1/2), got ratio {}",
        s1 / s4
    );

    // Regression: NaN.clamp(...) previously leaked NaN through all three helpers
    for &bad_t in &[f64::NAN, f64::NEG_INFINITY, f64::INFINITY, -100.0, 0.0] {
        let vt = thermal_velocity_kms(bad_t);
        let av = voigt_damping_a(bad_t);
        let s0 = lya_sigma0_cm2(bad_t);
        assert!(vt.is_finite() && vt > 0.0, "v_th({bad_t}) = {vt}");
        assert!(av.is_finite() && av > 0.0, "a_V({bad_t}) = {av}");
        assert!(s0.is_finite() && s0 > 0.0, "sigma_0({bad_t}) = {s0}");
    }
}

#[test]
fn lya_shell_mcrt_rejects_nonfinite_r_halo_and_redshift() {
    let req_nan_r = LyaShellRequest {
        r_halo_kpc: f64::NAN,
        ..LyaShellRequest::default()
    };
    assert!(
        run_lya_shell_mcrt(&req_nan_r).is_err(),
        "run_lya_shell_mcrt must reject NaN r_halo_kpc"
    );

    let req_inf_z = LyaShellRequest {
        redshift: f64::INFINITY,
        ..LyaShellRequest::default()
    };
    assert!(
        run_lya_shell_mcrt(&req_inf_z).is_err(),
        "run_lya_shell_mcrt must reject Inf redshift"
    );

    let req_nan_z = LyaShellRequest {
        redshift: f64::NAN,
        ..LyaShellRequest::default()
    };
    assert!(
        run_lya_shell_mcrt(&req_nan_z).is_err(),
        "run_lya_shell_mcrt must reject NaN redshift"
    );
}

#[test]
fn lya_snapshot_mcrt_survives_corrupted_cells() {
    let mut snap = GasSnapshot::generate_synthetic_cgm(256, 7);
    // Inject corrupted cells with NaN/Inf positions, temperatures, metallicities, velocities
    snap.x_kpc[0] = f32::NAN;
    snap.y_kpc[1] = f32::INFINITY;
    snap.temp_k[2] = f32::NAN;
    snap.metallicity_zsun[3] = f32::NAN;
    snap.vx_kms[4] = f32::NAN;
    snap.nh_cm3[5] = f32::INFINITY;

    let req = LyaSnapshotRequest {
        n_shells: 8,
        dust_scale: 1.0,
        sigma_i_kms: 45.0,
        n_photons: 600,
        seed: 197,
        ..LyaSnapshotRequest::default()
    };
    let res = run_lya_snapshot_mcrt(&snap, &req).expect("snapshot MCRT should succeed");
    assert!(res.f_esc_lya.is_finite() && (0.0..=1.0).contains(&res.f_esc_lya));
    assert!(res.delta_v_peak_kms.is_finite());
    assert!(res.flux_norm.iter().all(|v| v.is_finite()));
}

#[test]
fn cloudy_deck_never_emits_nan_for_nonfinite_inputs() {
    for sed in [CloudySedKind::Fg11, CloudySedKind::Fg20, CloudySedKind::Hm12] {
        let req = CloudyToolkitRequest {
            sed,
            redshift: f64::NAN,
            log_nh: f64::INFINITY,
            log_z_sun: f64::NEG_INFINITY,
            ..CloudyToolkitRequest::default()
        };
        let deck = generate_cloudy_in_deck(&req, f64::NAN);
        assert!(
            !deck.contains("NaN") && !deck.contains("inf"),
            "CLOUDY deck for {sed:?} leaked non-finite value:\n{deck}"
        );
    }
}

#[test]
fn trident_toolkit_produces_finite_nonnegative_ew() {
    let req = TridentYtRequest::default();
    let res = run_trident_yt_toolkit(&req).expect("default trident request should succeed");
    assert!(!res.ion_summaries.is_empty());
    for ion in &res.ion_summaries {
        assert!(ion.ew_rest_ma.is_finite() && ion.ew_rest_ma >= 0.0);
        assert!(ion.log_n_cm2.is_finite());
        assert!(ion.dv90_kms.is_finite() && ion.dv90_kms >= 0.0);
    }
}

// ============================================================================
// 2. X-Ray / Sunyaev-Zel'dovich / Radio / Cosmic-Ray Invariants
// ============================================================================

#[test]
fn xray_cooling_high_temp_no_catastrophic_cancellation() {
    // At extreme temperatures (T = 1e12, 1e15, 1e18 K), k_B T >> 10 keV so:
    //   exp(-E_lo / T_keV) * (1 - exp(-dE / T_keV)) * T_keV -> dE
    //   Lambda_ff(T) ~ dE / sqrt(T) (with Gaunt factor saturated at 2.5).
    // Naive `e_lo - e_hi` catastrophically cancels to 0.0 at T >= 1e18 K!
    for &t_k in &[1.0e12_f64, 1.0e15_f64, 1.0e18_f64] {
        let lam_soft = xray_cooling_soft_cgs(t_k, 0.0);
        let lam_hard = xray_cooling_hard_cgs(t_k, 0.0);
        assert!(
            lam_soft.is_finite() && lam_soft > 0.0,
            "soft X-ray cooling collapsed at T={t_k:e}: {lam_soft}"
        );
        assert!(
            lam_hard.is_finite() && lam_hard > 0.0,
            "hard X-ray cooling collapsed at T={t_k:e}: {lam_hard}"
        );
        // Exact bandwidth ratio approaches (10.0 - 2.0) / (2.0 - 0.5) = 8.0 / 1.5 = 16/3
        // with O(10 keV / k_B T) Boltzmann correction (~5.5e-5 at 1e12 K, <1e-7 at >= 1e15 K).
        let ratio = lam_hard / lam_soft;
        let expected_ratio = 8.0 / 1.5;
        let tol = if t_k < 1.0e14 { 1.0e-4 } else { 1.0e-7 };
        assert!(
            ((ratio - expected_ratio) / expected_ratio).abs() < tol,
            "At T={t_k:e}, hard/soft brems ratio should approach 8/1.5 = {expected_ratio:.6}, got {ratio:.6}"
        );
    }

    // Verify fused microcalorimeter synthesis matches standalone cooling at T = 1e18 K
    let cell = XrayBeamCell {
        ne_cm3: 1.0e-3,
        nh_cm3: 1.0e-3,
        temp_k: 1.0e18,
        metallicity_zsun: 0.0,
        line_metallicity_zsun: 0.0,
        v_los_kms: 0.0,
        vol_cm3: 1.0e66,
    };
    let cfg = XraySynthesisConfig {
        instrument: XrayInstrument::XrismResolve,
        line_complex: XrayLineComplex::FeXXV,
        redshift: 0.0,
        num_bins: 128,
    };
    let spec = synthesize_xray_microcalorimeter(&[cell], &cfg);
    assert!(spec.lx_soft_erg_s.is_finite() && spec.lx_soft_erg_s > 0.0);
    assert!(spec.lx_hard_erg_s.is_finite() && spec.lx_hard_erg_s > 0.0);
    let expected_soft = cell.ne_cm3 * cell.nh_cm3 * cell.vol_cm3 * xray_cooling_soft_cgs(cell.temp_k, 0.0);
    assert!(
        ((spec.lx_soft_erg_s - expected_soft) / expected_soft).abs() < 1.0e-12,
        "fused microcalorimeter lx_soft must match xray_cooling_soft_cgs"
    );

    // Non-finite safety for bremsstrahlung_emissivity_cgs
    assert_eq!(bremsstrahlung_emissivity_cgs(f64::NAN, 1e-3, 1e7, 1.0), 0.0);
    assert_eq!(bremsstrahlung_emissivity_cgs(1e-3, 1e-3, f64::INFINITY, 1.0), 0.0);
}

#[test]
fn xrism_sz_analytical_identities_and_edge_hardening() {
    // 1. ln_gamma identities & domain boundaries
    assert!((ln_gamma(1.0) - 0.0).abs() < 1.0e-12);
    assert!((ln_gamma(5.0) - 24.0_f64.ln()).abs() < 1.0e-12);
    assert!((ln_gamma(0.5) - 0.5 * std::f64::consts::PI.ln()).abs() < 1.0e-12);
    assert!(ln_gamma(f64::INFINITY).is_infinite() && ln_gamma(f64::INFINITY).is_sign_positive());
    assert!(ln_gamma(0.0).is_nan());
    assert!(ln_gamma(-1.5).is_nan());
    assert!(ln_gamma(f64::NAN).is_nan());

    // 2. tSZ frequency conversion: no premature overflow at nu_ghz = 1e300
    let x_huge = tsz_dimensionless_frequency(1.0e300);
    assert!(
        x_huge.is_finite() && x_huge > 0.0,
        "tsz_dimensionless_frequency(1e300) should stay finite, got {x_huge}"
    );
    assert!(tsz_spectral_distortion_gx(TSZ_NULL_X0).abs() < 1.0e-12);
    assert!(tsz_delta_t_k(1.0e-4, tsz_null_frequency_ghz()).abs() < 1.0e-12);
    assert!((tsz_spectral_distortion_gx(1.0e-8) - (-2.0)).abs() < 1.0e-12);
    assert!(tsz_spectral_distortion_gx_rel(1.0e80, 10.0).is_finite());

    // 3. Polytropic HSE profile: exact recovery + extreme radius Inf/Inf regression + invalid inputs
    let r_grid: Vec<f64> = (0..24).map(|i| 20.0 * 1.15_f64.powi(i)).collect();
    let (ne, kt, m_true) = polytropic_hydrostatic_profile(&r_grid, 0.02, 6.0, 100.0, 0.67, 1.15);
    let m_hse = compute_hse_mass_profile(&r_grid, &ne, &kt);
    for i in 2..22 {
        let rel = (m_hse[i] - m_true[i]).abs() / m_true[i].max(1.0);
        assert!(rel < 1.0e-4, "HSE mass mismatch at i={i}: rel={rel}");
    }

    let (ne_ext, kt_ext, m_ext) =
        polytropic_hydrostatic_profile(&[1.0e200, f64::NAN, -5.0], 0.02, 6.0, 1.0, 0.67, 1.15);
    assert!(ne_ext.iter().all(|v| v.is_finite() && *v >= 0.0));
    assert!(kt_ext.iter().all(|v| v.is_finite() && *v >= 0.0));
    assert!(m_ext.iter().all(|v| v.is_finite() && *v >= 0.0));

    let (_, _, m_bad_rc) = polytropic_hydrostatic_profile(&[10.0, 50.0], 0.02, 6.0, 0.0, 0.67, 1.15);
    assert_eq!(m_bad_rc, vec![0.0, 0.0]);

    // 4. CIE Fe-K emissivities: exact 2:1 Fe XXVI fine-structure ratio & NaN/Inf safety
    let emis = cie_fe_k_emissivities(8.0, 0.5);
    assert!(emis.iter().all(|v| v.is_finite() && *v > 0.0));
    assert!(((emis[4] / emis[5]) - 2.0).abs() < 1.0e-12);
    assert_eq!(cie_fe_k_emissivities(f64::NAN, 1.0), [0.0; 6]);
    assert_eq!(cie_fe_k_emissivities(5.0, f64::NAN), [0.0; 6]);
    assert_eq!(cie_fe_k_emissivities(f64::INFINITY, 1.0), [0.0; 6]);
    assert_eq!(cie_fe_k_emissivities(0.0, 1.0), [0.0; 6]);
}

#[test]
fn radio_synchrotron_and_hi21cm_invariants_and_corrupted_cells() {
    // Synchrotron prefactor domain safety
    assert!(synchrotron_prefactor_cgs(2.2) > 0.0);
    assert_eq!(synchrotron_prefactor_cgs(f64::NAN), 0.0);
    assert_eq!(synchrotron_prefactor_cgs(0.2), 0.0);

    let mut snap = GasSnapshot::generate_synthetic_cgm(300, 19);
    // Inject corrupted cells & non-finite redshift
    snap.meta.redshift = f64::INFINITY;
    snap.x_kpc[0] = f32::NAN;
    snap.temp_k[1] = f32::NAN;
    if snap.bx_ug.len() > 2 {
        snap.bx_ug[2] = f32::NAN;
    }

    let sync_req = SynchrotronRequest {
        size: 32,
        enable_aging: true,
        ..SynchrotronRequest::default()
    };
    let sync_res = compute_synchrotron_maps(&snap, &sync_req);
    assert!(sync_res.stokes_i_jy_beam.iter().all(|v| v.is_finite()));
    assert!(sync_res.stokes_q_jy_beam.iter().all(|v| v.is_finite()));
    assert!(sync_res.stokes_u_jy_beam.iter().all(|v| v.is_finite()));
    assert!(sync_res.max_abs_rm_rad_m2.is_finite());

    let hi_res = compute_hi21cm_profile(&snap, &Hi21cmRequest::default());
    assert!(hi_res.m_hi_input_msun.is_finite());
    assert!(hi_res.m_hi_derived_msun.is_finite());
    assert!(hi_res.flux_mjy.iter().all(|v| v.is_finite()));
    if hi_res.m_hi_input_msun > 0.0 {
        let rel = (hi_res.m_hi_derived_msun - hi_res.m_hi_input_msun).abs()
            / hi_res.m_hi_input_msun;
        assert!(rel < 1.0e-6, "HI mass conservation violated: rel={rel}");
    }
}

#[test]
fn cosmic_ray_helpers_invariants_and_nonfinite_safety() {
    // Exact analytical 1/r scaling for pure diffusion
    let e1 = analytical_pure_diffusion_ecr(1.0e41, 3.0e28, 10.0);
    let e2 = analytical_pure_diffusion_ecr(1.0e41, 3.0e28, 20.0);
    assert!((e1 / e2 - 2.0).abs() < 1.0e-12);

    // Effective sound speed >= thermal sound speed for non-negative P_CR
    let cs_th = thermal_sound_speed_kms(1.0e-12, 1.0e-2);
    let cs_eff = effective_sound_speed_kms(1.0e-12, 5.0e-13, 1.0e-2);
    assert!(cs_eff > cs_th && cs_th > 0.0);

    // Monotonicity of disk calorimetric fraction with gas surface density
    let f_low = disk_calorimetric_fraction(5.0, 3.0e28, 50.0, CrTransportMode::Combined);
    let f_high = disk_calorimetric_fraction(500.0, 3.0e28, 50.0, CrTransportMode::Combined);
    assert!(f_low > 0.0 && f_high > f_low && f_high <= 1.0);

    // Non-finite / 0*Inf / Inf/Inf / NaN.clamp regressions
    assert_eq!(sn_cr_injection_erg_s(f64::INFINITY, 0.0), 0.0);
    assert_eq!(sn_cr_injection_erg_s(1.0, f64::NAN), 0.0);
    assert_eq!(analytical_pure_diffusion_ecr(f64::INFINITY, f64::INFINITY, 10.0), 0.0);
    assert_eq!(analytical_pure_diffusion_ecr(f64::NAN, 1e28, 10.0), 0.0);
    assert_eq!(alfven_speed_kms(f64::INFINITY, f64::INFINITY), 0.0);
    assert_eq!(alfven_speed_kms(f64::NAN, 1e-2), 0.0);
    assert_eq!(effective_sound_speed_kms(f64::INFINITY, 0.0, f64::INFINITY), 0.0);
    assert_eq!(hadronic_loss_rate_cgs(0.0, f64::INFINITY), 0.0);
    assert_eq!(coulomb_loss_rate_cgs(0.0, f64::INFINITY), 0.0);
    assert_eq!(
        disk_calorimetric_fraction(f64::INFINITY, 3.0e28, 50.0, CrTransportMode::Combined),
        0.0
    );
    assert_eq!(
        disk_calorimetric_fraction(f64::NAN, 3.0e28, 50.0, CrTransportMode::Combined),
        0.0
    );
}

// ============================================================================
// 3. Raycast Cosmology, Projection Geometry & Option-B Packfile Invariants
// ============================================================================

#[test]
fn raycast_cosmology_invariants_and_degenerate_guards() {
    let cosmo = FlatLcdmCosmology::PLANCK18;

    // Positive absorption path length and additivity: dX(z0, z2) = dX(z0, z1) + dX(z1, z2)
    let dx01 = absorption_path_length_dx(cosmo, 0.0, 1.0);
    let dx12 = absorption_path_length_dx(cosmo, 1.0, 2.0);
    let dx02 = absorption_path_length_dx(cosmo, 0.0, 2.0);
    assert!(dx01 > 0.0 && dx12 > 0.0);
    assert!(((dx01 + dx12 - dx02) / dx02).abs() < 1.0e-10);

    // Comoving horizon > proper horizon for z = 0
    let l_prop = max_proper_length_to_horizon_kpc(cosmo, 0.0);
    let l_com = max_comoving_length_to_horizon_kpc(cosmo, 0.0);
    assert!(l_prop.is_finite() && l_com.is_finite() && l_com > l_prop && l_prop > 0.0);

    // Proper vs comoving advance consistency for small path length at z = 1:
    // dchi = (1 + z) * dl_prop
    let dl_prop = 100.0; // kpc
    let z_from_prop = advance_redshift_proper(cosmo, 1.0, dl_prop);
    let z_from_com = advance_redshift_comoving(cosmo, 1.0, 2.0 * dl_prop);
    assert!((z_from_prop - z_from_com).abs() < 1.0e-7);

    // Regression: degenerate cosmology (H0 <= 0, NaN, or Omega_m = Omega_L = 0) must not produce NaN/Inf/negative z
    let bad_cosmo = FlatLcdmCosmology {
        h0_kms_mpc: 0.0,
        omega_m: 0.0,
        omega_l: 0.0,
    };
    assert_eq!(absorption_path_length_dx(bad_cosmo, 0.0, 1.0), 0.0);
    assert_eq!(max_proper_length_to_horizon_kpc(bad_cosmo, 0.0), 0.0);
    assert_eq!(max_comoving_length_to_horizon_kpc(bad_cosmo, 0.0), 0.0);
    assert_eq!(advance_redshift_comoving(bad_cosmo, 0.5, 1000.0), 0.5);
    assert_eq!(advance_redshift_proper(bad_cosmo, 0.5, 1000.0), 0.5);

    let neg_h0 = FlatLcdmCosmology {
        h0_kms_mpc: -70.0,
        omega_m: 0.3,
        omega_l: 0.7,
    };
    assert_eq!(advance_redshift_comoving(neg_h0, 0.5, 1000.0), 0.5);
    assert_eq!(advance_redshift_proper(neg_h0, 0.5, 1000.0), 0.5);

    // Regression: compound_chi_per_box_kpc with NaN fallback previously returned NaN
    let chi = compound_chi_per_box_kpc(-1.0, f64::NAN);
    assert!(chi.is_finite() && (chi - 1.0).abs() < 1.0e-12);
    let z_end = compound_ray_z_end(cosmo, f64::NAN, -1.0, 1000.0);
    assert!(z_end.is_finite() && z_end >= 0.0);
}

#[test]
fn projection_camera_orthonormality_and_los_extent_safety() {
    for &(az, el, roll) in &[
        (0.0, 0.0, 0.0),
        (45.0, 89.999, 30.0),
        (f64::NAN, f64::INFINITY, f64::NEG_INFINITY),
    ] {
        let cam = ProjectionCamera::from_angles(az, el, roll);
        let dot = |a: [f64; 3], b: [f64; 3]| a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
        assert!((dot(cam.right, cam.right) - 1.0).abs() < 1.0e-12);
        assert!((dot(cam.up, cam.up) - 1.0).abs() < 1.0e-12);
        assert!((dot(cam.los, cam.los) - 1.0).abs() < 1.0e-12);
        assert!(dot(cam.right, cam.up).abs() < 1.0e-12);
        assert!(dot(cam.right, cam.los).abs() < 1.0e-12);
        assert!(dot(cam.up, cam.los).abs() < 1.0e-12);
    }

    let mut snap = GasSnapshot::generate_synthetic_cgm(64, 3);
    snap.x_kpc[0] = f32::INFINITY;
    snap.y_kpc[1] = f32::NAN;
    let ext_ok = gas_los_extent_kpc(&snap, [0.0, 0.0, 1.0]);
    assert!(ext_ok.is_finite() && ext_ok > 0.0);
    assert_eq!(gas_los_extent_kpc(&snap, [f64::NAN, 0.0, 1.0]), 0.0);
    assert_eq!(gas_los_extent_kpc(&snap, [f64::INFINITY, 0.0, 0.0]), 0.0);
}

#[test]
fn option_b_packfile_cgs1_volume_roundtrip_and_crc_invariant() {
    let mut buf = Cursor::new(Vec::<u8>::new());
    let mut writer = PackfileWriter::new(&mut buf).expect("create packfile writer");

    let f32_vol: Vec<f32> = (0..8).map(|i| (i as f32) * 1.25 - 3.5).collect();
    let f64_vol: Vec<f64> = (0..8).map(|i| (i as f64) * 1.0e-12 + 42.0).collect();
    let u8_vol: Vec<u8> = vec![0, 1, 17, 64, 128, 200, 254, 255];
    let u16_vol: Vec<u16> = vec![0, 1, 256, 1024, 4096, 16384, 32768, 65535];

    writer
        .write_f32_volume("halo_0", 0, "nh", [2, 2, 2], &f32_vol, CompressionCodec::Zlib)
        .expect("write f32");
    writer
        .write_f64_volume("halo_0", 0, "temp", [2, 2, 2], &f64_vol, CompressionCodec::Zlib)
        .expect("write f64");
    writer
        .write_u8_volume("halo_0", 1, "mask", [2, 2, 2], &u8_vol, CompressionCodec::None)
        .expect("write u8");
    writer
        .write_u16_volume("halo_0", 1, "quant", [2, 2, 2], &u16_vol, CompressionCodec::Zlib)
        .expect("write u16");
    let (_, header) = writer.finish().expect("finish packfile");
    assert_eq!(header.entry_count, 4);

    let bytes = buf.into_inner();
    let mut reader = PackfileReader::from_reader(Cursor::new(bytes)).expect("open packfile");
    let report = reader.verify_all().expect("verify_all");
    assert_eq!(report.entry_count, 4);

    let (d1, out_f32) = reader.read_f32_volume("halo_0", 0, "nh").expect("read f32");
    let (d2, out_f64) = reader.read_f64_volume("halo_0", 0, "temp").expect("read f64");
    let (d3, out_u8) = reader.read_u8_volume("halo_0", 1, "mask").expect("read u8");
    let (d4, out_u16) = reader.read_u16_volume("halo_0", 1, "quant").expect("read u16");
    assert_eq!(d1, [2, 2, 2]);
    assert_eq!(d2, [2, 2, 2]);
    assert_eq!(d3, [2, 2, 2]);
    assert_eq!(d4, [2, 2, 2]);
    assert_eq!(out_f32, f32_vol);
    assert_eq!(out_f64, f64_vol);
    assert_eq!(out_u8, u8_vol);
    assert_eq!(out_u16, u16_vol);
}
