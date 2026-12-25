//! Multi-Messenger (X-Ray / SZ / FRB / Radio / Emission) Numerical Invariants Suite.
//!
//! Verifies physical scaling laws, sign symmetries, exact CGS/astrophysical unit
//! conversions, Tolman $(1+z)^{-4}$ cosmological dimming, and zero-NaN/Inf
//! degenerate-input guards across `cgs-core`'s multi-messenger radiative modules.

use cgs_core::emissivity::{
    emissivity_cgs, evaluate_all_emissivities_at_z, line_index_by_id, log10_emissivity,
    log10_surface_brightness, slab_log10_surface_brightness, surface_brightness_cgs,
    EMISSION_LINES,
};
use cgs_core::frb_tomography::{
    chi_e_of_z, compute_analytical_halo_curve, emission_measure_to_sm, integrate_spherical_los,
    macquart_mean_dm_cosmic, planck18_ez, raytrace_single_chord, scattering_timescale_ms,
    FeedbackRegime, RM_PREFACTOR,
};
use cgs_core::ionization::{surface_brightness_from_emissivity, tolman_sb_dimming_factor};
use cgs_core::radio::synchrotron_prefactor_cgs;
use cgs_core::raycast::{RaySpec, SpatialIndex};
use cgs_core::snapshot::{GasSnapshot, SimFormat, SnapshotMeta};
use cgs_core::xray::{
    brems_gaunt_factor, bremsstrahlung_emissivity_cgs, line_complex_emissivity_cgs,
    synthesize_xray_microcalorimeter, xray_cooling_hard_cgs, xray_cooling_soft_cgs, XrayBeamCell,
    XrayInstrument, XrayLineComplex, XraySynthesisConfig,
};
use cgs_core::xrism_sz::{
    analytical_beta_model_compton_y, icm_sound_speed_kms, integrate_compton_y_los,
    non_thermal_pressure_fraction, tsz_delta_t_k, tsz_delta_t_k_rel, tsz_dimensionless_frequency,
    tsz_null_frequency_ghz, tsz_spectral_distortion_gx, tsz_spectral_distortion_gx_rel,
    TSZ_NULL_X0, XRISM_K_BOLTZ_CGS, XRISM_SIGMA_T_CM2,
};

const KPC_TO_CM: f64 = 3.085_677_581_491_367e21;
const KPC_TO_PC: f64 = 1.0e3;
const K_B_KEV_K: f64 = 8.617_333_262e-8;
const ME_C2_ERG: f64 = 8.187_105_776_9e-7;

/// Build a uniform 3D grid slab of gas cells with explicit `ne`, `T`, `v_z`, and `B_z`
/// for closed-form ray-integration invariance tests.
fn build_uniform_slab_snapshot(
    ne_cm3: f32,
    temp_k: f32,
    vz_kms: f32,
    bz_ug: f32,
    redshift: f64,
) -> GasSnapshot {
    // 5x5x5 grid spanning [-40, +40] kpc with spacing 20 kpc and generous hsml = 25 kpc
    let mut x_kpc = Vec::new();
    let mut y_kpc = Vec::new();
    let mut z_kpc = Vec::new();
    for ix in -2..=2 {
        for iy in -2..=2 {
            for iz in -2..=2 {
                x_kpc.push((ix as f32) * 20.0);
                y_kpc.push((iy as f32) * 20.0);
                z_kpc.push((iz as f32) * 20.0);
            }
        }
    }
    let n = x_kpc.len();
    let nh_cm3 = vec![ne_cm3 / 1.16; n];
    GasSnapshot {
        meta: SnapshotMeta {
            name: "w173a-uniform-slab".to_string(),
            format: SimFormat::Synthetic,
            num_cells: n,
            redshift,
            box_size_kpc: 200.0,
            periodic: false,
            periodic_origin_kpc: None,
            crop_radius_kpc: None,
            center_kpc: [0.0, 0.0, 0.0],
            rvir_kpc: 100.0,
            eeos_reconstructed_cells: 0,
            eeos_cold_fraction: 0.0,
            xhat: [1.0, 0.0, 0.0],
            yhat: [0.0, 1.0, 0.0],
            lhat: [0.0, 0.0, 1.0],
            cosmology: None,
            vsys_kms: Some([0.0, 0.0, 0.0]),
            file_to_local_basis: None,
            sanitized_counts: Default::default(),
            gas_kernel: None,
            sf_gas: None,
        },
        x_kpc,
        y_kpc,
        z_kpc,
        vx_kms: vec![0.0; n],
        vy_kms: vec![0.0; n],
        vz_kms: vec![vz_kms; n],
        nh_cm3,
        temp_k: vec![temp_k; n],
        metallicity_zsun: vec![0.5; n],
        mass_msun: vec![1.0e6; n],
        hsml_kpc: vec![25.0; n],
        bx_ug: vec![0.0; n],
        by_ug: vec![0.0; n],
        bz_ug: vec![bz_ug; n],
        ne_cm3: vec![ne_cm3; n],
        sfr_msun_yr: Vec::new(),
        dust_msun: Vec::new(),
        eeos_hi: None,
        x_hi: Vec::new(),
        element_abundances: None,
        stars: None,
        black_holes: None,
    }
}

// ============================================================================
// 1. X-Ray Bremsstrahlung, Cooling & Microcalorimeter Invariants
// ============================================================================

#[test]
fn xray_bremsstrahlung_density_and_bolometric_temperature_scaling() {
    let ne = 1.0e-3;
    let nh = 8.6e-4;
    let t_k = 3.0e7;
    let e_kev = 1.5;

    let eps_base = bremsstrahlung_emissivity_cgs(ne, nh, t_k, e_kev);
    assert!(eps_base > 0.0 && eps_base.is_finite());

    // Exact bilinear scaling: eps_ff(a*ne, b*nh) == a*b*eps_ff(ne, nh)
    let eps_2x3 = bremsstrahlung_emissivity_cgs(2.0 * ne, 3.0 * nh, t_k, e_kev);
    let rel_err = (eps_2x3 / eps_base - 6.0).abs() / 6.0;
    assert!(rel_err < 1.0e-12, "bilinear scaling error: {rel_err}");

    // Exact spectral exponential & T^(-1/2) scaling divided by Gaunt factor:
    // eps_ff(E, T) / g_ff(E, T) propto T^(-1/2) * exp(-E / kT)
    let t1 = 2.0e7;
    let t2 = 8.0e7; // 4x hotter
    let e1 = 1.0;
    let e2 = 4.0; // same E / kT ratio!
    let r1 = bremsstrahlung_emissivity_cgs(ne, nh, t1, e1) / brems_gaunt_factor(e1, t1 * K_B_KEV_K);
    let r2 = bremsstrahlung_emissivity_cgs(ne, nh, t2, e2) / brems_gaunt_factor(e2, t2 * K_B_KEV_K);
    // At fixed x = E/(kT), eps_ff / g_ff scales as T^(-1/2), so r2 / r1 == 0.5
    assert!(
        (r2 / r1 - 0.5).abs() < 1.0e-12,
        "fixed-x T^(-1/2) scaling violated: ratio = {}",
        r2 / r1
    );

    // Bolometric free-free scaling: integral_0^inf (eps_ff / g_ff) dE propto n_e * n_H * T^(1/2)
    // Integrate over dimensionless x = E / (kT) from 0 to 40: dE = (kT) dx -> T^(-1/2) * T = T^(1/2)
    let bolometric_no_gaunt = |t_val: f64| -> f64 {
        let kt = t_val * K_B_KEV_K;
        let n_steps = 400usize;
        let dx = 40.0 / (n_steps as f64);
        let mut sum = 0.0;
        for i in 0..n_steps {
            let x = (i as f64 + 0.5) * dx;
            let e = x * kt;
            let eps = bremsstrahlung_emissivity_cgs(ne, nh, t_val, e);
            let g = brems_gaunt_factor(e, kt);
            sum += (eps / g) * (kt * dx);
        }
        sum
    };
    let bol1 = bolometric_no_gaunt(t1);
    let bol2 = bolometric_no_gaunt(t2); // 4x T => 2x bolometric emissivity
    let bol_ratio = bol2 / bol1;
    assert!(
        (bol_ratio - 2.0).abs() < 1.0e-4,
        "bolometric bremsstrahlung T^(1/2) scaling violated: got {bol_ratio}, expected 2.0"
    );
}

#[test]
fn xray_non_negativity_and_degenerate_input_guards() {
    let bad_vals = [
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
        -1.0e8,
        -1.0,
        0.0,
        1.0e-300,
    ];

    for &v in &bad_vals {
        let e1 = bremsstrahlung_emissivity_cgs(v, 1.0e-3, 1.0e7, 1.0);
        let e2 = bremsstrahlung_emissivity_cgs(1.0e-3, v, 1.0e7, 1.0);
        let e3 = bremsstrahlung_emissivity_cgs(1.0e-3, 1.0e-3, v, 1.0);
        let e4 = bremsstrahlung_emissivity_cgs(1.0e-3, 1.0e-3, 1.0e7, v);
        for val in [e1, e2, e3, e4] {
            assert!(val.is_finite() && val >= 0.0, "non-finite/negative brems: {val}");
        }

        let cs = xray_cooling_soft_cgs(v, 0.5);
        let cs_z = xray_cooling_soft_cgs(1.0e7, v);
        let ch = xray_cooling_hard_cgs(v, 0.5);
        let ch_z = xray_cooling_hard_cgs(1.0e7, v);
        for val in [cs, cs_z, ch, ch_z] {
            assert!(val.is_finite() && val >= 0.0, "non-finite/negative cooling: {val}");
        }

        let lc = line_complex_emissivity_cgs(XrayLineComplex::OVII, v, 1.0e-3, 2.0e6, 0.5);
        let lc_t = line_complex_emissivity_cgs(XrayLineComplex::OVII, 1.0e-3, 1.0e-3, v, 0.5);
        let lc_z = line_complex_emissivity_cgs(XrayLineComplex::OVII, 1.0e-3, 1.0e-3, 2.0e6, v);
        for val in [lc, lc_t, lc_z] {
            assert!(val.is_finite() && val >= 0.0, "non-finite/negative line complex: {val}");
        }
    }

    // Microcalorimeter synthesis with corrupted / negative-T cells must stay finite and non-negative
    let cells = vec![
        XrayBeamCell {
            ne_cm3: 1.0e-3,
            nh_cm3: 8.6e-4,
            temp_k: 2.0e6,
            metallicity_zsun: 0.5,
            line_metallicity_zsun: 0.5,
            v_los_kms: 45.0,
            vol_cm3: 1.0e64,
        },
        XrayBeamCell {
            ne_cm3: f64::NAN,
            nh_cm3: 1.0e-3,
            temp_k: -500.0,
            metallicity_zsun: f64::INFINITY,
            line_metallicity_zsun: f64::NAN,
            v_los_kms: f64::NAN,
            vol_cm3: -1.0,
        },
    ];
    let cfg = XraySynthesisConfig {
        instrument: XrayInstrument::XrismResolve,
        line_complex: XrayLineComplex::OVII,
        redshift: 0.05,
        num_bins: 128,
    };
    let spec = synthesize_xray_microcalorimeter(&cells, &cfg);
    assert!(spec.lx_soft_erg_s.is_finite() && spec.lx_soft_erg_s >= 0.0);
    assert!(spec.lx_hard_erg_s.is_finite() && spec.lx_hard_erg_s >= 0.0);
    for (&f, &c) in spec.flux.iter().zip(spec.continuum.iter()) {
        assert!(f.is_finite() && f >= 0.0, "bad X-ray flux bin: {f}");
        assert!(c.is_finite() && c >= 0.0, "bad X-ray continuum bin: {c}");
    }
}

// ============================================================================
// 2. Thermal & Kinetic Sunyaev-Zel'dovich (Compton-y, tSZ, kSZ) Invariants
// ============================================================================

#[test]
fn sz_compton_y_scaling_and_analytic_numerical_parity() {
    let ne0 = 5.0e-3;
    let rc = 150.0;
    let kt = 6.0;

    for &beta in &[0.5, 2.0 / 3.0, 0.85] {
        for &r_proj in &[0.0, 50.0, 200.0, 500.0] {
            let y_exact = analytical_beta_model_compton_y(r_proj, ne0, rc, beta, kt);
            let y_num = integrate_compton_y_los(
                r_proj,
                rc,
                |r| ne0 * (1.0 + (r / rc).powi(2)).powf(-1.5 * beta),
                |_| kt,
            );
            assert!(y_exact > 0.0 && y_exact.is_finite());
            assert!(y_num > 0.0 && y_num.is_finite());
            let rel_err = (y_num - y_exact).abs() / y_exact;
            assert!(
                rel_err < 1.0e-3,
                "Compton-y parity failed at beta={beta}, R={r_proj}: exact={y_exact}, num={y_num}, err={rel_err}"
            );
        }
    }

    // Exact linear scaling: y propto ne0 * kt * rc at fixed R / rc
    let y1 = analytical_beta_model_compton_y(100.0, ne0, rc, 2.0 / 3.0, kt);
    let y2 = analytical_beta_model_compton_y(200.0, 3.0 * ne0, 2.0 * rc, 2.0 / 3.0, 5.0 * kt);
    let rel_err = (y2 / y1 - 30.0).abs() / 30.0;
    assert!(rel_err < 1.0e-12, "Compton-y linear scaling violated: {rel_err}");
}

#[test]
fn tsz_spectral_distortion_limits_null_and_relativistic_shift() {
    // Rayleigh-Jeans limit: g(x -> 0) = -2
    assert!((tsz_spectral_distortion_gx(0.0) + 2.0).abs() < 1.0e-12);
    assert!((tsz_spectral_distortion_gx(1.0e-6) + 2.0).abs() < 1.0e-10);

    // Exact null crossover at TSZ_NULL_X0 (~217.51 GHz)
    assert!(tsz_spectral_distortion_gx(TSZ_NULL_X0).abs() < 1.0e-12);
    let nu_null = tsz_null_frequency_ghz();
    assert!((nu_null - 217.51).abs() < 0.2, "unexpected tSZ null freq: {nu_null}");
    assert!(tsz_delta_t_k(1.0e-4, nu_null).abs() < 1.0e-12);

    // Negative below null (decrement), positive above null (increment)
    assert!(tsz_delta_t_k(1.0e-4, 150.0) < 0.0);
    assert!(tsz_delta_t_k(1.0e-4, 353.0) > 0.0);

    // Relativistic Itoh+98 reduces identically to non-relativistic as kT -> 0
    for &x in &[0.5, 2.0, TSZ_NULL_X0, 6.0] {
        let g0 = tsz_spectral_distortion_gx(x);
        let grel0 = tsz_spectral_distortion_gx_rel(x, 0.0);
        assert!((g0 - grel0).abs() < 1.0e-14);
    }

    // At kT = 10 keV, relativistic correction shifts the null upward (so g_rel(x0, 10 keV) < 0)
    assert!(tsz_spectral_distortion_gx_rel(TSZ_NULL_X0, 10.0) < 0.0);
    assert!(tsz_delta_t_k_rel(1.0e-4, nu_null, 10.0) < 0.0);
}

#[test]
fn sz_degenerate_inputs_never_produce_nan_or_inf() {
    let bad = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -10.0, 0.0];
    for &v in &bad {
        let y1 = analytical_beta_model_compton_y(v, 1e-3, 100.0, 0.67, 5.0);
        let y2 = analytical_beta_model_compton_y(50.0, v, 100.0, 0.67, 5.0);
        let y3 = analytical_beta_model_compton_y(50.0, 1e-3, v, 0.67, 5.0);
        let y4 = analytical_beta_model_compton_y(50.0, 1e-3, 100.0, v, 5.0);
        let y5 = analytical_beta_model_compton_y(50.0, 1e-3, 100.0, 0.67, v);
        for y in [y1, y2, y3, y4, y5] {
            assert!(y.is_finite() && y >= 0.0, "bad analytical Compton-y: {y}");
        }

        let yn = integrate_compton_y_los(v, 100.0, |_| 1e-3, |_| 5.0);
        let yn2 = integrate_compton_y_los(50.0, v, |_| 1e-3, |_| 5.0);
        assert!(yn.is_finite() && yn >= 0.0, "bad numerical Compton-y: {yn}");
        assert!(yn2.is_finite() && yn2 >= 0.0, "bad numerical Compton-y: {yn2}");

        let fnt1 = non_thermal_pressure_fraction(v, 300.0);
        let fnt2 = non_thermal_pressure_fraction(5.0, v);
        assert!(fnt1.is_finite() && (0.0..=1.0).contains(&fnt1));
        assert!(fnt2.is_finite() && (0.0..=1.0).contains(&fnt2));

        let cs = icm_sound_speed_kms(v);
        assert!(cs.is_finite() && cs >= 0.0);

        assert!(tsz_dimensionless_frequency(v).is_finite());
        assert!(tsz_spectral_distortion_gx(v).is_finite());
        assert!(tsz_spectral_distortion_gx_rel(v, 10.0).is_finite());
        assert!(tsz_delta_t_k(v, 150.0).is_finite());
        assert!(tsz_delta_t_k_rel(v, 150.0, 10.0).is_finite());
    }

    // Extreme finite x where x^5 overflows f64::MAX must not produce Inf - Inf = NaN
    assert!(tsz_spectral_distortion_gx_rel(1.0e80, 10.0).is_finite());
    // Extreme finite turbulent velocity where v^2 overflows f64::MAX must stay finite
    let fnt_huge = non_thermal_pressure_fraction(5.0, 1.0e200);
    assert!(fnt_huge.is_finite() && (0.0..=1.0).contains(&fnt_huge));
}

#[test]
fn raycast_multimessenger_units_and_ksz_rm_sign_antisymmetry() {
    let ne = 1.0e-3_f32;
    let temp = 2.0e6_f32;
    let vz = 250.0_f32;
    let bz = 3.5_f32;
    let z = 0.5_f64;

    let snap_pos = build_uniform_slab_snapshot(ne, temp, vz, bz, z);
    let snap_neg = build_uniform_slab_snapshot(ne, temp, -vz, -bz, z);
    let snap_zero = build_uniform_slab_snapshot(ne, temp, 0.0, 0.0, z);

    let idx_pos = SpatialIndex::build(&snap_pos);
    let idx_neg = SpatialIndex::build(&snap_neg);
    let idx_zero = SpatialIndex::build(&snap_zero);

    let spec = RaySpec {
        origin_kpc: [0.0, 0.0, -30.0],
        direction: [0.0, 0.0, 1.0],
        length_kpc: 60.0,
        step_kpc: None,
        num_samples: Some(512),
        redshift: Some(z),
        hubble_flow: false,
    };

    let res_pos = idx_pos.cast_ray(&snap_pos, &spec);
    let res_neg = idx_neg.cast_ray(&snap_neg, &spec);
    let res_zero = idx_zero.cast_ray(&snap_zero, &spec);

    let mm_pos = &res_pos.multi_messenger;
    let mm_neg = &res_neg.multi_messenger;
    let mm_zero = &res_zero.multi_messenger;
    let l_kpc = mm_pos.covered_path_kpc;
    assert!(l_kpc > 50.0, "expected covered path ~60 kpc, got {l_kpc}");

    // Exact unit conversions for uniform slab:
    // 1. DM = ne * L_pc / (1 + z)
    let expected_dm = (ne as f64) * (l_kpc * KPC_TO_PC) / (1.0 + z);
    assert!(
        (mm_pos.dm_pc_cm3 - expected_dm).abs() / expected_dm < 1.0e-6,
        "DM mismatch: got {}, expected {}",
        mm_pos.dm_pc_cm3,
        expected_dm
    );

    // 2. RM = 0.8119 * ne * B_par * L_pc / (1 + z)^2
    let expected_rm = RM_PREFACTOR * (ne as f64) * (bz as f64) * (l_kpc * KPC_TO_PC) / (1.0 + z).powi(2);
    assert!(
        (mm_pos.rm_rad_m2 - expected_rm).abs() / expected_rm < 1.0e-6,
        "RM mismatch: got {}, expected {}",
        mm_pos.rm_rad_m2,
        expected_rm
    );

    // 3. Compton-y = (sigma_T * k_B / (m_e c^2)) * ne * T * L_cm
    let expected_y = (XRISM_SIGMA_T_CM2 * XRISM_K_BOLTZ_CGS / ME_C2_ERG)
        * (ne as f64)
        * (temp as f64)
        * (l_kpc * KPC_TO_CM);
    assert!(
        (mm_pos.compton_y - expected_y).abs() / expected_y < 1.0e-5,
        "Compton-y mismatch: got {}, expected {}",
        mm_pos.compton_y,
        expected_y
    );

    // Non-negativity of DM and Compton-y (invariant under v -> -v, B -> -B)
    assert!(mm_pos.dm_pc_cm3 > 0.0 && mm_neg.dm_pc_cm3 > 0.0);
    assert!(mm_pos.compton_y > 0.0 && mm_neg.compton_y > 0.0);
    assert!((mm_pos.dm_pc_cm3 - mm_neg.dm_pc_cm3).abs() < 1.0e-12);
    assert!((mm_pos.compton_y - mm_neg.compton_y).abs() < 1.0e-15);

    // Exact sign-antisymmetry of kSZ under v -> -v (and zero at v = 0)
    assert!(mm_pos.ksz_b < 0.0, "receding gas (v_los > 0) gives negative kSZ decrement");
    assert!(mm_neg.ksz_b > 0.0, "approaching gas (v_los < 0) gives positive kSZ increment");
    assert!((mm_pos.ksz_b + mm_neg.ksz_b).abs() < 1.0e-15);
    assert!((mm_pos.ksz_dt_uk + mm_neg.ksz_dt_uk).abs() < 1.0e-12);
    assert_eq!(mm_zero.ksz_b, 0.0);
    assert_eq!(mm_zero.ksz_dt_uk, 0.0);

    // Exact sign-antisymmetry of Faraday RM under B -> -B (and zero at B = 0)
    assert!(mm_pos.rm_rad_m2 > 0.0);
    assert!(mm_neg.rm_rad_m2 < 0.0);
    assert!((mm_pos.rm_rad_m2 + mm_neg.rm_rad_m2).abs() < 1.0e-12);
    assert_eq!(mm_zero.rm_rad_m2, 0.0);
}

// ============================================================================
// 3. FRB DM / RM / Scattering Scaling & Degenerate Guards
// ============================================================================

#[test]
fn frb_dm_unit_conversion_rm_antisymmetry_and_scattering_scaling() {
    // 1. Exact uniform sphere chord integral:
    // For constant ne0 inside r_max = 100 kpc at impact parameter rho = 60 kpc:
    // Chord length = 2 * sqrt(100^2 - 60^2) = 160 kpc = 1.6e5 pc
    let ne0 = 2.0e-3;
    let (dm, em) = integrate_spherical_los(60.0, 100.0, |_| ne0);
    let expected_dm = ne0 * 160.0 * 1000.0;
    let expected_em = ne0 * ne0 * 160.0 * 1000.0;
    assert!((dm - expected_dm).abs() / expected_dm < 1.0e-12);
    assert!((em - expected_em).abs() / expected_em < 1.0e-12);

    // Symmetry under rho -> -rho
    let (dm_neg_rho, em_neg_rho) = integrate_spherical_los(-60.0, 100.0, |_| ne0);
    assert!((dm - dm_neg_rho).abs() < 1.0e-12);
    assert!((em - em_neg_rho).abs() < 1.0e-12);

    // 2. Raytrace single chord RM sign-antisymmetry under B -> -B
    let snap_p = build_uniform_slab_snapshot(1.0e-3, 1.0e6, 0.0, 4.0, 0.25);
    let snap_m = build_uniform_slab_snapshot(1.0e-3, 1.0e6, 0.0, -4.0, 0.25);
    let idx_p = SpatialIndex::build(&snap_p);
    let idx_m = SpatialIndex::build(&snap_m);
    let c_p = raytrace_single_chord(&snap_p, &idx_p, [0.0, 0.0, -30.0], [0.0, 0.0, 1.0], 60.0, 64);
    let c_m = raytrace_single_chord(&snap_m, &idx_m, [0.0, 0.0, -30.0], [0.0, 0.0, 1.0], 60.0, 64);
    assert!(c_p.dm_pc_cm3 > 0.0 && (c_p.dm_pc_cm3 - c_m.dm_pc_cm3).abs() < 1.0e-12);
    assert!(c_p.rm_rad_m2 > 0.0 && c_m.rm_rad_m2 < 0.0);
    assert!((c_p.rm_rad_m2 + c_m.rm_rad_m2).abs() < 1.0e-12);

    // 3. Exact Kolmogorov scattering scaling: tau_sc propto SM^(6/5) * nu^(-4.4) * (1+z)^(-3.4)
    let t0 = scattering_timescale_ms(1.0e-3, 1.0, 0.0);
    let t_sm = scattering_timescale_ms(2.0e-3, 1.0, 0.0);
    let t_nu = scattering_timescale_ms(1.0e-3, 2.0, 0.0);
    let t_z = scattering_timescale_ms(1.0e-3, 1.0, 1.0);
    assert!((t_sm / t0 - 2.0_f64.powf(1.2)).abs() < 1.0e-12);
    assert!((t_nu / t0 - 2.0_f64.powf(-4.4)).abs() < 1.0e-12);
    assert!((t_z / t0 - 2.0_f64.powf(-3.4)).abs() < 1.0e-12);

    // 4. Regression check: compute_analytical_halo_curve MUST match scattering_timescale_ms
    // at z > 0 (exact (1+z)^(-3.4) scaling, not (1+z)^(-3))
    let z_halo = 1.0;
    let freq = 1.4;
    let curve = compute_analytical_halo_curve(
        1.0e12,
        z_halo,
        FeedbackRegime::IllustrisTng,
        &[0.2, 0.5, 1.0],
        freq,
    );
    for bin in &curve.bins {
        let expected_tau = scattering_timescale_ms(bin.sm_kpc_m20_3, freq, z_halo);
        assert!(
            (bin.tau_sc_ms - expected_tau).abs() <= 1.0e-12 * expected_tau.max(1.0),
            "halo curve tau_sc mismatch at z={z_halo}: got {}, expected {}",
            bin.tau_sc_ms,
            expected_tau
        );
    }

    // 5. Macquart mean cosmic DM monotonicity and non-negativity
    let dm_z0 = macquart_mean_dm_cosmic(0.0, 0.85);
    let dm_z05 = macquart_mean_dm_cosmic(0.5, 0.85);
    let dm_z10 = macquart_mean_dm_cosmic(1.0, 0.85);
    assert_eq!(dm_z0, 0.0);
    assert!(dm_z05 > 0.0 && dm_z10 > dm_z05);
}

#[test]
fn frb_degenerate_inputs_never_produce_nan_or_inf() {
    let bad = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -5.0, 0.0];
    for &v in &bad {
        let ez = planck18_ez(v);
        assert!(ez.is_finite() && ez >= 1.0, "bad E(z): {ez}");

        let chi = chi_e_of_z(v);
        assert!(chi.is_finite() && chi > 0.0 && chi <= 1.0, "bad chi_e: {chi}");

        let dm = macquart_mean_dm_cosmic(v, 0.85);
        let dm_fd = macquart_mean_dm_cosmic(0.5, v);
        assert!(dm.is_finite() && dm >= 0.0);
        assert!(dm_fd.is_finite() && dm_fd >= 0.0);

        let tau1 = scattering_timescale_ms(v, 1.0, 0.5);
        let tau2 = scattering_timescale_ms(1.0e-3, v, 0.5);
        let tau3 = scattering_timescale_ms(1.0e-3, 1.0, v);
        for tau in [tau1, tau2, tau3] {
            assert!(tau.is_finite() && tau >= 0.0, "bad tau_sc: {tau}");
        }

        let sm1 = emission_measure_to_sm(v, 1.0);
        let sm2 = emission_measure_to_sm(10.0, v);
        assert!(sm1.is_finite() && sm1 >= 0.0);
        assert!(sm2.is_finite() && sm2 >= 0.0);

        let (dm_l, em_l) = integrate_spherical_los(v, 100.0, |_| 1.0e-3);
        let (dm_r, em_r) = integrate_spherical_los(10.0, v, |_| 1.0e-3);
        for x in [dm_l, em_l, dm_r, em_r] {
            assert!(x.is_finite() && x >= 0.0);
        }
    }

    // Overflowing SM (1e300^1.2) and NaN/Inf integrand must remain finite
    assert!(scattering_timescale_ms(1.0e300, 1.0, 0.0).is_finite());
    let (dm_bad_fn, em_bad_fn) = integrate_spherical_los(10.0, 100.0, |_| f64::INFINITY);
    assert!(dm_bad_fn == 0.0 && em_bad_fn == 0.0);
}

// ============================================================================
// 4. Optical / UV Emission Lines & Exact Tolman (1+z)^(-4) Dimming Invariants
// ============================================================================

#[test]
fn optical_uv_emission_tolman_dimming_and_non_negativity() {
    // Verify exact (1+z)^(-4) Tolman dimming across all surface brightness APIs
    let integral_eps_ds = 1.0e-5; // erg s^-1 cm^-2
    let sb_z0 = surface_brightness_cgs(integral_eps_ds, 0.0);
    assert!(sb_z0 > 0.0 && sb_z0.is_finite());

    for &z in &[0.25_f64, 1.0, 2.0, 5.0] {
        let expected_factor = (1.0 + z).powi(-4);
        let sb_z = surface_brightness_cgs(integral_eps_ds, z);
        assert!(
            (sb_z / sb_z0 - expected_factor).abs() / expected_factor < 1.0e-12,
            "surface_brightness_cgs Tolman dimming violated at z={z}"
        );

        let log_sb_z0 = log10_surface_brightness(integral_eps_ds, 0.0);
        let log_sb_z = log10_surface_brightness(integral_eps_ds, z);
        assert!(
            ((log_sb_z - log_sb_z0) + 4.0 * (1.0 + z).log10()).abs() < 1.0e-12,
            "log10_surface_brightness Tolman dimming violated at z={z}"
        );

        let f_tolman = tolman_sb_dimming_factor(z);
        assert!((f_tolman - expected_factor).abs() / expected_factor < 1.0e-12);

        let sb_ion_0 = surface_brightness_from_emissivity(1.0e-25, 10.0, 0.0);
        let sb_ion_z = surface_brightness_from_emissivity(1.0e-25, 10.0, z);
        assert!((sb_ion_z / sb_ion_0 - expected_factor).abs() / expected_factor < 1.0e-12);
    }

    // Exact linear scaling of surface_brightness_cgs with integral(eps ds)
    let sb_5x = surface_brightness_cgs(5.0 * integral_eps_ds, 0.5);
    let sb_1x = surface_brightness_cgs(integral_eps_ds, 0.5);
    assert!((sb_5x / sb_1x - 5.0).abs() < 1.0e-12);

    // Check key optical/UV lines (H-alpha, Ly-alpha, [O III]) and all 12 embedded lines
    for line_id in ["Ha_6563", "Lya_1216", "OIII_5007"] {
        let idx = line_index_by_id(line_id).expect("missing core emission line");
        let eps = emissivity_cgs(idx, -2.0, 0.0, 4.3);
        assert!(eps > 0.0 && eps.is_finite(), "{line_id} emissivity invalid: {eps}");

        let sb0 = slab_log10_surface_brightness(idx, -2.0, 0.0, 4.3, 10.0, 0.0);
        let sb1 = slab_log10_surface_brightness(idx, -2.0, 0.0, 4.3, 10.0, 1.0);
        assert!(
            ((sb1 - sb0) + 4.0 * 2.0_f64.log10()).abs() < 1.0e-12,
            "{line_id} slab Tolman dimming violated"
        );
    }

    let eval_z0 = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, 0.0);
    let eval_z2 = evaluate_all_emissivities_at_z(-2.0, 4.5, -0.5, 10.0, 2.0);
    assert_eq!(eval_z0.lines.len(), EMISSION_LINES.len());
    for (l0, l2) in eval_z0.lines.iter().zip(eval_z2.lines.iter()) {
        assert!(l0.log_emissivity.is_finite() && l2.log_emissivity.is_finite());
        assert!(l0.log_sb.is_finite() && l2.log_sb.is_finite());
        // If above floor, exact -4 * log10(3) Tolman shift
        if l0.log_emissivity > -49.0 {
            let expected_shift = -4.0 * 3.0_f64.log10();
            assert!(
                ((l2.log_sb - l0.log_sb) - expected_shift).abs() < 1.0e-6,
                "{} Tolman shift mismatch",
                l0.id
            );
        }
    }

    // Degenerate inputs must never produce NaN/Inf
    for &v in &[f64::NAN, f64::INFINITY, f64::NEG_INFINITY, -100.0, 0.0] {
        assert!(log10_emissivity(0, v, 0.0, 4.3).is_finite());
        assert!(emissivity_cgs(0, v, v, v).is_finite());
        assert!(emissivity_cgs(0, v, v, v) >= 0.0);
        let sb = surface_brightness_cgs(v, v);
        assert!(sb.is_finite() && sb >= 0.0);
        assert!(log10_surface_brightness(v, v).is_finite());
        assert!(slab_log10_surface_brightness(0, v, v, v, v, v).is_finite());
        assert!(tolman_sb_dimming_factor(v).is_finite() && tolman_sb_dimming_factor(v) > 0.0);
        assert!(surface_brightness_from_emissivity(v, v, v).is_finite());
    }
}

// ============================================================================
// 5. Radio Synchrotron Prefactor Invariants
// ============================================================================

#[test]
fn radio_synchrotron_prefactor_positivity_and_pole_guards() {
    for &p in &[1.5, 2.0, 2.2, 2.5, 3.0, 4.0] {
        let k = synchrotron_prefactor_cgs(p);
        assert!(k.is_finite() && k > 0.0, "synchrotron prefactor invalid at p={p}: {k}");
    }

    // Pole at p = 1/3, division-by-zero at p = -1, and non-finite inputs must return 0.0
    for &bad_p in &[1.0 / 3.0, 0.0, -1.0, -5.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let k = synchrotron_prefactor_cgs(bad_p);
        assert!(
            k.is_finite() && k == 0.0,
            "synchrotron prefactor not guarded at p={bad_p}: {k}"
        );
    }
}
