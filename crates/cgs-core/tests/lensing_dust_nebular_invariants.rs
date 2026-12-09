//! Wave 179A numerical & physical invariant test suite for `cgs-core`'s
//! gravitational lensing (`lensing`, `lenstronomy_toolkit`), dust & SED
//! (`dust_pol`, `sed_fitter`, `nebular_sed`), and nebular/BPT emission
//! (`jwst_nebular`, `nebular_sed`, `emissivity`) modules.

use cgs_core::dust_pol::{dcf_field_ug, dust_opacity_cgs, planck_b_nu_cgs, st21_field_ug};
use cgs_core::emissivity::{
    emissivity_cgs, slab_log10_surface_brightness, surface_brightness_cgs,
};
use cgs_core::jwst_nebular::{
    calzetti00_k_lambda, cardelli89_k_lambda, compute_direct_te_metallicity,
    compute_strong_line_metallicity, deredden_flux, direct_te_oiii_k, electron_density_oii,
    electron_density_sii, jwst_highz_bpt_nii_curve, jwst_highz_bpt_shift, kauffmann03_bpt_nii,
    kewley01_bpt_nii, kewley01_vo87_oi, kewley01_vo87_sii, oii_ratio_from_ne, sii_ratio_from_ne,
    DustLaw as JwstDustLaw,
};
use cgs_core::lensing::{
    build_analytical_sis_sigma, compute_lensing_cosmology, compute_lensing_from_sigma,
    nfw_delta_sigma_msun_pc2, nfw_scale_params, nfw_sigma_msun_kpc2,
};
use cgs_core::lenstronomy_toolkit::{run_lenstronomy_toolkit, LenstronomyPreset};
use cgs_core::nebular_sed::{
    calzetti2000_k, cardelli1989_k, classify_bpt_nii, kauffmann03_nii_curve, kewley01_nii_curve,
    kewley01_oi_curve, kewley01_sii_curve, metallicity_marino13_o3n2, metallicity_pp04_n2,
    metallicity_pp04_o3n2, metallicity_r23, BptClass, DustLaw as NebularDustLaw,
};
use cgs_core::sed_fitter::{
    dust_attenuation_ratio, evaluate_sed_flux_components_ujy, luminosity_distance_mpc,
    madau1995_igm_transmission, ujy_to_ab_mag, DustLaw as SedDustLaw, SedModelParams,
};

// ============================================================================
// 1. Gravitational Lensing Invariants
// ============================================================================

#[test]
fn lensing_sigma_crit_positivity_and_redshift_ordering() {
    // Valid lens-source ordering z_l < z_s yields strictly positive finite distances and Sigma_crit.
    let c1 = compute_lensing_cosmology(0.3, 1.5).expect("valid z_l < z_s");
    assert!(c1.d_l_mpc > 0.0 && c1.d_l_mpc.is_finite());
    assert!(c1.d_s_mpc > 0.0 && c1.d_s_mpc.is_finite());
    assert!(c1.d_ls_mpc > 0.0 && c1.d_ls_mpc.is_finite());
    assert!(c1.sigma_crit_msun_kpc2 > 0.0 && c1.sigma_crit_msun_kpc2.is_finite());
    assert!((c1.sigma_crit_msun_pc2 - c1.sigma_crit_msun_kpc2 * 1.0e-6).abs() < 1.0e-9);

    // Moving source closer to lens shrinks D_ls and increases Sigma_crit.
    let c_close = compute_lensing_cosmology(0.3, 0.4).expect("valid close source");
    assert!(c_close.sigma_crit_msun_kpc2 > c1.sigma_crit_msun_kpc2);

    // Invalid orderings and non-finite redshifts must be rejected.
    for (zl, zs) in [
        (0.5, 0.5),
        (1.0, 0.5),
        (0.0, 1.0),
        (-0.2, 1.0),
        (0.3, 0.305),
        (f64::NAN, 1.5),
        (0.3, f64::NAN),
        (f64::INFINITY, 2.0),
        (0.3, f64::INFINITY),
    ] {
        assert!(
            compute_lensing_cosmology(zl, zs).is_err(),
            "expected Err for z_l={zl}, z_s={zs}"
        );
    }
}

#[test]
fn lensing_einstein_radius_scaling_point_mass_and_sis() {
    // Point-mass / enclosed-mass scaling: theta_E propto M^{1/2} => M_E(2*theta_E) / M_E(theta_E) = 4.
    let mut req1 = LenstronomyPreset::Rxj1131Quad.default_request();
    req1.theta_e_arcsec = 1.0;
    let res1 = run_lenstronomy_toolkit(&req1).expect("lenstronomy theta_E=1");

    let mut req2 = req1.clone();
    req2.theta_e_arcsec = 2.0;
    let res2 = run_lenstronomy_toolkit(&req2).expect("lenstronomy theta_E=2");

    let mass_ratio = res2.cosmology.m_einstein_msun / res1.cosmology.m_einstein_msun;
    assert!(
        (mass_ratio - 4.0).abs() < 1.0e-10,
        "point-mass scaling M_E propto theta_E^2 violated: ratio={mass_ratio}"
    );
    let sigma_v_ratio = res2.cosmology.sigma_v_kms / res1.cosmology.sigma_v_kms;
    assert!(
        (sigma_v_ratio - std::f64::consts::SQRT_2).abs() < 1.0e-10,
        "SIS scaling theta_E propto sigma_v^2 violated: ratio={sigma_v_ratio}"
    );

    // Direct 2D SIS solver scaling: doubling sigma_v quadruples theta_E, and kappa >= 0 everywhere.
    let grid_n = 128;
    let half_extent_kpc = 60.0;
    let sigma_250 = build_analytical_sis_sigma(250.0, grid_n, half_extent_kpc);
    let sigma_500 = build_analytical_sis_sigma(500.0, grid_n, half_extent_kpc);

    let map_250 = compute_lensing_from_sigma(
        sigma_250,
        grid_n,
        half_extent_kpc,
        0.3,
        1.5,
        1.0e13,
        6.0,
        "SIS 250",
    )
    .expect("SIS 250 lensing");
    let map_500 = compute_lensing_from_sigma(
        sigma_500,
        grid_n,
        half_extent_kpc,
        0.3,
        1.5,
        4.0e13,
        6.0,
        "SIS 500",
    )
    .expect("SIS 500 lensing");

    assert!(map_250.kappa_map.iter().all(|&k| k.is_finite() && k >= 0.0));
    assert!(map_500.kappa_map.iter().all(|&k| k.is_finite() && k >= 0.0));
    let theta_ratio = map_500.theta_e_arcsec / map_250.theta_e_arcsec;
    assert!(
        (theta_ratio - 4.0).abs() < 0.25,
        "SIS 2D theta_E scaling expected ~4.0, got {theta_ratio:.4} (th250={}, th500={})",
        map_250.theta_e_arcsec,
        map_500.theta_e_arcsec
    );

    // Pathological SIS grid inputs must stay finite (no NaN/Inf).
    let bad_sis = build_analytical_sis_sigma(f64::NAN, 16, 10.0);
    assert!(bad_sis.iter().all(|&v| v == 0.0));
    let zero_extent = build_analytical_sis_sigma(250.0, 16, 0.0);
    assert!(zero_extent.iter().all(|&v| v == 0.0));
}

#[test]
fn lensing_nfw_kappa_nonnegative_and_smooth_across_x_eq_1_removable_singularity() {
    let m200 = 1.0e15;
    let c200 = 5.0;
    let z_l = 0.35;
    let cosmo = compute_lensing_cosmology(z_l, 1.8).expect("valid cosmo");
    let (r_s, _, _) = nfw_scale_params(m200, c200, z_l);

    // Dense probe across the Wright & Brainerd (2000) removable singularity at x = R/r_s = 1
    // and across the Taylor branch switch at |x - 1| = 1e-4.
    let xs = [
        1.0e-4,
        0.5,
        1.0 - 1.0e-3,
        1.0 - 1.0e-4 - 1.0e-7,
        1.0 - 1.0e-4 + 1.0e-7,
        1.0 - 1.0e-6,
        1.0,
        1.0 + 1.0e-6,
        1.0 + 1.0e-4 - 1.0e-7,
        1.0 + 1.0e-4 + 1.0e-7,
        1.0 + 1.0e-3,
        10.0,
        1.0e4,
        1.0e80,
    ];
    let mut prev_kappa = f64::INFINITY;
    for &x in &xs {
        let r = x * r_s;
        let sigma = nfw_sigma_msun_kpc2(r, m200, c200, z_l);
        let kappa = sigma / cosmo.sigma_crit_msun_kpc2;
        let ds = nfw_delta_sigma_msun_pc2(r, m200, c200, z_l);
        assert!(
            kappa.is_finite() && kappa >= 0.0,
            "NFW kappa invalid at x={x}: {kappa}"
        );
        assert!(
            ds.is_finite() && ds >= 0.0,
            "NFW DeltaSigma invalid at x={x}: {ds}"
        );
        assert!(
            kappa <= prev_kappa + 1.0e-12,
            "NFW kappa not monotonically decreasing at x={x}: {kappa} > {prev_kappa}"
        );
        prev_kappa = kappa;
    }

    // Verify continuity across the Taylor branch boundaries |x - 1| = 1e-4.
    for x_edge in [1.0 - 1.0e-4, 1.0 + 1.0e-4] {
        let s_lo = nfw_sigma_msun_kpc2((x_edge - 1.0e-8) * r_s, m200, c200, z_l);
        let s_hi = nfw_sigma_msun_kpc2((x_edge + 1.0e-8) * r_s, m200, c200, z_l);
        let rel_jump = (s_hi - s_lo).abs() / s_lo.max(1.0);
        assert!(
            rel_jump < 1.0e-7,
            "discontinuity in NFW Sigma across x={x_edge}: rel_jump={rel_jump:.3e}"
        );
    }

    // Extreme / non-finite radii and halo parameters must stay finite and non-negative.
    for r_extreme in [0.0, -5.0, 1.0e160, f64::INFINITY, f64::NAN] {
        let s = nfw_sigma_msun_kpc2(r_extreme, m200, c200, z_l);
        let ds = nfw_delta_sigma_msun_pc2(r_extreme, m200, c200, z_l);
        assert!(s.is_finite() && s >= 0.0, "NFW Sigma invalid at r={r_extreme}: {s}");
        assert!(ds.is_finite() && ds >= 0.0, "NFW DeltaSigma invalid at r={r_extreme}: {ds}");
    }
    let (rs_bad, rhos_bad, r200_bad) = nfw_scale_params(f64::INFINITY, f64::NAN, f64::NAN);
    assert!(rs_bad.is_finite() && rs_bad > 0.0);
    assert!(rhos_bad.is_finite() && rhos_bad > 0.0);
    assert!(r200_bad.is_finite() && r200_bad > 0.0);
}

// ============================================================================
// 2. Dust Extinction, Planck Blackbody & SED Invariants
// ============================================================================

#[test]
fn dust_extinction_nonnegative_and_edge_safe_across_all_laws() {
    let wavelengths_um = [
        0.05, 0.0912, 0.12, 0.15, 0.2175, 0.3727, 0.4861, 0.55, 0.6563, 1.25, 2.20, 10.0, 50.0,
        100.0, 0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY,
    ];
    for &lam_um in &wavelengths_um {
        let k_calz = calzetti2000_k(lam_um);
        let k_ccm = cardelli1989_k(lam_um, 3.1);
        let k_law_calz = NebularDustLaw::Calzetti2000.k_lambda(lam_um);
        let k_law_ccm = NebularDustLaw::Cardelli1989.k_lambda(lam_um);
        assert!(k_calz.is_finite() && k_calz >= 0.0, "calzetti2000_k({lam_um})={k_calz}");
        assert!(k_ccm.is_finite() && k_ccm >= 0.0, "cardelli1989_k({lam_um})={k_ccm}");
        assert!(k_law_calz.is_finite() && k_law_calz >= 0.0);
        assert!(k_law_ccm.is_finite() && k_law_ccm >= 0.0);

        let lam_a = lam_um * 1.0e4;
        let k_j_ccm = cardelli89_k_lambda(lam_a);
        let k_j_calz = calzetti00_k_lambda(lam_a);
        assert!(k_j_ccm.is_finite() && k_j_ccm >= 0.0, "cardelli89_k_lambda({lam_a})={k_j_ccm}");
        assert!(k_j_calz.is_finite() && k_j_calz >= 0.0, "calzetti00_k_lambda({lam_a})={k_j_calz}");

        for law in [
            SedDustLaw::Calzetti2000,
            SedDustLaw::Smc,
            SedDustLaw::CharlotFall2000,
        ] {
            for is_young in [false, true] {
                let ar = dust_attenuation_ratio(lam_um, law, is_young);
                assert!(
                    ar.is_finite() && ar >= 0.0,
                    "dust_attenuation_ratio({lam_um}, {law:?}, {is_young})={ar}"
                );
            }
        }
    }

    // Invalid R_V in Cardelli (1989) must return finite 0.0.
    for rv in [0.0, -3.1, f64::NAN, f64::INFINITY] {
        let k = cardelli1989_k(0.55, rv);
        assert!(k.is_finite() && k >= 0.0, "cardelli1989_k(0.55, {rv})={k}");
    }

    // Dereddening edge cases: 0 * exp(huge) must stay 0 (never NaN), NaN ebv must stay finite.
    assert_eq!(deredden_flux(0.0, 5007.0, 500.0, JwstDustLaw::Cardelli89), 0.0);
    assert_eq!(deredden_flux(1.0, 5007.0, f64::NAN, JwstDustLaw::Cardelli89), 1.0);
    assert_eq!(deredden_flux(f64::NAN, 5007.0, 0.3, JwstDustLaw::Calzetti00), 0.0);
    let f_dered = deredden_flux(1.0, 5007.0, 0.5, JwstDustLaw::Cardelli89);
    assert!(f_dered.is_finite() && f_dered > 1.0);
}

#[test]
fn planck_blackbody_extreme_wien_and_rayleigh_jeans_invariants() {
    const H_CGS: f64 = 6.626_070_15e-27;
    const K_B_CGS: f64 = 1.380_649e-16;
    const C_CGS: f64 = 2.997_924_58e10;

    // 1. Extreme Wien limit: h*nu / (k_B T) >> 1 must return finite 0.0 (no exp overflow or NaN).
    for (nu_hz, temp_k) in [
        (1.0e15, 10.0),    // x ~ 4800
        (1.0e18, 20.0),    // x ~ 2.4e6
        (1.0e24, 3.0),     // x ~ 1.6e13
        (1.0e120, 100.0),  // nu^3 would overflow f64
    ] {
        let b = planck_b_nu_cgs(nu_hz, temp_k);
        assert!(
            b.is_finite() && b >= 0.0,
            "Wien limit planck_b_nu_cgs({nu_hz:.2e}, {temp_k}) = {b}"
        );
        assert_eq!(b, 0.0);
    }

    // 2. Extreme Rayleigh-Jeans limit: h*nu / (k_B T) << 1 must match 2 nu^2 k_B T / c^2 with no 0/0.
    for (nu_hz, temp_k) in [
        (1.0e9, 1.0e5),    // x ~ 4.8e-7
        (1.0e6, 1.0e8),    // x ~ 4.8e-13
        (1.0e7, 1.0e15),   // x ~ 4.8e-19
    ] {
        let b = planck_b_nu_cgs(nu_hz, temp_k);
        let rj_exact = 2.0 * nu_hz * nu_hz * K_B_CGS * temp_k / (C_CGS * C_CGS);
        let rel_err = (b - rj_exact).abs() / rj_exact;
        assert!(
            b.is_finite() && b > 0.0 && rel_err < 1.0e-5,
            "RJ limit mismatch at nu={nu_hz:.2e}, T={temp_k:.2e}: b={b:.6e}, exact={rj_exact:.6e}, rel_err={rel_err:.3e}"
        );
    }

    // 3. Non-finite inputs to Planck, dust opacity, and DCF/ST21 magnetic field estimators.
    for (nu, t) in [
        (f64::NAN, 20.0),
        (353.0e9, f64::NAN),
        (f64::INFINITY, 20.0),
        (353.0e9, f64::INFINITY),
        (f64::INFINITY, f64::INFINITY),
    ] {
        let b = planck_b_nu_cgs(nu, t);
        assert!(b.is_finite() && b >= 0.0, "planck_b_nu_cgs({nu}, {t}) = {b}");
    }
    assert_eq!(dust_opacity_cgs(f64::NAN), 0.0);
    assert_eq!(dust_opacity_cgs(f64::INFINITY), 0.0);
    assert_eq!(dcf_field_ug(100.0, 1.0, 0.2, f64::NAN), 0.0);
    assert_eq!(dcf_field_ug(100.0, 1.0, 0.2, -0.5), 0.0);
    assert_eq!(st21_field_ug(f64::INFINITY, 1.0, 0.2), 0.0);

    // 4. SED forward model flux positivity across extreme UV (Wien) through radio (Rayleigh-Jeans).
    let params = SedModelParams {
        log_mstar: 10.2,
        age_gyr: 2.0,
        tau_gyr: 0.5,
        log_z_zsun: 0.0,
        a_v: 0.6,
        f_agn: 0.15,
    };
    let dl_cm = luminosity_distance_mpc(1.0) * 3.085_677_581e24;
    for lam_obs in [
        0.05, 0.12, 0.55, 2.2, 10.0, 100.0, 1.0e4, 1.0e7, 1.0e12, 0.0, -1.0, f64::NAN,
        f64::INFINITY,
    ] {
        let (fs, fd, fa, igm) = evaluate_sed_flux_components_ujy(
            lam_obs,
            1.0,
            &params,
            SedDustLaw::Calzetti2000,
            true,
            dl_cm,
        );
        assert!(fs.is_finite() && fs >= 0.0, "f_stellar invalid at lam={lam_obs}: {fs}");
        assert!(fd.is_finite() && fd >= 0.0, "f_dust invalid at lam={lam_obs}: {fd}");
        assert!(fa.is_finite() && fa >= 0.0, "f_agn invalid at lam={lam_obs}: {fa}");
        assert!(igm.is_finite() && (0.0..=1.0).contains(&igm));
    }

    // Non-positive/non-finite D_L and AB mag edge cases.
    let (fs0, fd0, fa0, _) =
        evaluate_sed_flux_components_ujy(1.0, 1.0, &params, SedDustLaw::Calzetti2000, true, 0.0);
    assert_eq!((fs0, fd0, fa0), (0.0, 0.0, 0.0));
    for f in [0.0, -1.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let m = ujy_to_ab_mag(f);
        assert!(m.is_finite(), "ujy_to_ab_mag({f}) = {m}");
    }
    for (lam, z) in [(f64::NAN, 5.0), (0.5, f64::NAN), (0.0, 5.0), (0.5, f64::INFINITY)] {
        let t = madau1995_igm_transmission(lam, z);
        assert!(t.is_finite() && (0.0..=1.0).contains(&t));
    }
    let _ = H_CGS;
}

// ============================================================================
// 3. Nebular, BPT & Emissivity Invariants
// ============================================================================

#[test]
fn bpt_asymptotes_and_nonfinite_inputs_are_safe() {
    // At asymptote, beyond asymptote, subnormal distance below asymptote, and non-finite inputs:
    // curves must NEVER return Some(NaN) or Some(±Inf).
    let check_opt = |name: &str, v: Option<f64>| {
        if let Some(y) = v {
            assert!(y.is_finite(), "{name} returned non-finite Some({y})");
        }
    };

    for x in [
        0.05,
        0.05 + 1.0e-9,
        0.05 - f64::MIN_POSITIVE,
        0.47,
        0.47 - f64::MIN_POSITIVE,
        0.32,
        0.32 - f64::MIN_POSITIVE,
        -0.59,
        -0.59 - f64::MIN_POSITIVE,
        f64::NAN,
        f64::INFINITY,
        f64::NEG_INFINITY,
    ] {
        check_opt("kauffmann03_nii_curve", kauffmann03_nii_curve(x));
        check_opt("kewley01_nii_curve", kewley01_nii_curve(x));
        check_opt("kewley01_sii_curve", kewley01_sii_curve(x));
        check_opt("kewley01_oi_curve", kewley01_oi_curve(x));
        check_opt("kauffmann03_bpt_nii", kauffmann03_bpt_nii(x));
        check_opt("kewley01_bpt_nii", kewley01_bpt_nii(x));
        check_opt("kewley01_vo87_sii", kewley01_vo87_sii(x));
        check_opt("kewley01_vo87_oi", kewley01_vo87_oi(x));
        check_opt("jwst_highz_bpt_nii_curve", jwst_highz_bpt_nii_curve(x, 6.0));
    }

    // NaN inputs specifically must return None for all BPT curves.
    assert_eq!(kauffmann03_nii_curve(f64::NAN), None);
    assert_eq!(kewley01_nii_curve(f64::NAN), None);
    assert_eq!(kewley01_sii_curve(f64::NAN), None);
    assert_eq!(kewley01_oi_curve(f64::NAN), None);
    assert_eq!(jwst_highz_bpt_nii_curve(0.0, f64::NAN), None);

    let (dx, dy) = jwst_highz_bpt_shift(f64::NAN);
    assert!(dx.is_finite() && dy.is_finite());

    // BPT classification with NaN EW(Halpha) must classify as NoEmission.
    assert_eq!(classify_bpt_nii(-0.5, 0.2, f64::NAN), BptClass::NoEmission);
    assert_eq!(classify_bpt_nii(f64::NAN, 0.2, 20.0), BptClass::NoEmission);
}

#[test]
fn nebular_density_temperature_and_metallicity_edge_invariants() {
    // 1. Forward doublet ratios: monotonic, pole-free for negative n_e, exact high-density limit at +Inf.
    let r_sii_0 = sii_ratio_from_ne(0.0);
    let r_sii_inf = sii_ratio_from_ne(f64::INFINITY);
    assert!(r_sii_0 > r_sii_inf && r_sii_inf > 0.0);
    for ne in [-1.0e5, -2071.0, -1.0, 0.0, 1.0e3, 1.0e8, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        let rs = sii_ratio_from_ne(ne);
        let ro = oii_ratio_from_ne(ne);
        assert!(rs.is_finite() && rs > 0.0, "sii_ratio_from_ne({ne}) = {rs}");
        assert!(ro.is_finite() && ro > 0.0, "oii_ratio_from_ne({ne}) = {ro}");
    }

    // 2. Inverse doublet electron density: finite & positive across extreme ratios and temperatures.
    for ratio in [0.0, -1.0, 0.4, 1.0, 1.5, 10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        for te in [100.0, 1.0e4, 1.0e7, f64::NAN, f64::INFINITY, -500.0] {
            let est_sii = electron_density_sii(ratio, te);
            let est_oii = electron_density_oii(ratio, te);
            assert!(
                est_sii.ne_cm3.is_finite() && est_sii.ne_cm3 > 0.0,
                "electron_density_sii({ratio}, {te}) = {}",
                est_sii.ne_cm3
            );
            assert!(
                est_oii.ne_cm3.is_finite() && est_oii.ne_cm3 > 0.0,
                "electron_density_oii({ratio}, {te}) = {}",
                est_oii.ne_cm3
            );
        }
    }

    // 3. Direct T_e and strong-line metallicity with zero, negative, infinite, and NaN fluxes/n_e.
    assert_eq!(direct_te_oiii_k(f64::NAN), None);
    assert_eq!(direct_te_oiii_k(0.0), None);
    assert_eq!(direct_te_oiii_k(f64::INFINITY), None);
    assert!(compute_direct_te_metallicity(1.0, 100.0, 300.0, f64::NAN, Some(50.0), 100.0).is_none());
    assert!(compute_direct_te_metallicity(1.0, -10.0, 300.0, 100.0, Some(50.0), 100.0).is_none());

    for ne in [-1.0e6, 0.0, 1.0e3, 1.0e12, f64::NAN, f64::INFINITY] {
        let res = compute_direct_te_metallicity(3.0, 150.0, 450.0, 100.0, Some(80.0), ne)
            .expect("valid direct Te fluxes");
        assert!(res.direct_12_plus_log_oh.is_finite(), "direct Te NaN/Inf at ne={ne}");
        assert!(res.z_over_zsun.is_finite() && res.z_over_zsun > 0.0);
    }

    // Zero-flux and infinite-flux strong-line ratios must remain finite.
    for (o3, hb, n2, ha, oii) in [
        (0.0, 0.0, 0.0, 0.0, Some(0.0)),
        (f64::INFINITY, 1.0, f64::INFINITY, 1.0, Some(f64::INFINITY)),
        (f64::NAN, f64::NAN, f64::NAN, f64::NAN, Some(f64::NAN)),
    ] {
        let sl = compute_strong_line_metallicity(o3, 0.0, hb, n2, ha, oii);
        assert!(sl.log_n2.is_finite());
        assert!(sl.o3n2_index.is_finite());
        assert!(sl.oh_n2_pp04_linear.is_finite());
        assert!(sl.oh_o3n2_pp04.is_finite());
        assert!(sl.oh_o3n2_marino13.is_finite());
        if let Some(oh_r23) = sl.oh_r23_sanders24 {
            assert!(oh_r23.is_finite());
        }
    }

    // Nebular SED metallicity calibrations must stay finite on NaN / ±Inf inputs.
    for v in [-10.0, 0.0, 10.0, f64::NAN, f64::INFINITY, f64::NEG_INFINITY] {
        assert!(metallicity_pp04_n2(v).is_finite());
        assert!(metallicity_pp04_o3n2(v, v).is_finite());
        assert!(metallicity_marino13_o3n2(v, v).is_finite());
        assert!(metallicity_r23(v, v).is_finite());
    }

    // Emissivity module extreme temperature / density / redshift invariants.
    for (log_nh, log_z, log_t, z) in [
        (-10.0, -5.0, 2.0, 0.0),
        (6.0, 2.0, 9.0, 10.0),
        (f64::NAN, f64::NAN, f64::NAN, f64::NAN),
        (f64::INFINITY, f64::NEG_INFINITY, f64::INFINITY, f64::INFINITY),
    ] {
        let eps = emissivity_cgs(0, log_nh, log_z, log_t);
        assert!(eps.is_finite() && eps >= 0.0);
        let sb = surface_brightness_cgs(eps * 1.0e21, z);
        assert!(sb.is_finite() && sb >= 0.0);
        let log_sb = slab_log10_surface_brightness(0, log_nh, log_z, log_t, 10.0, z);
        assert!(log_sb.is_finite());
    }
}
