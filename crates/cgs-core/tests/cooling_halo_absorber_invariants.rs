//! Deterministic physics & numerical invariant suite for radiative cooling,
//! dark-matter halo profiles, galactic dynamics, CGM outflows, blind absorber
//! detection, and Bayesian absorber likelihoods (`crates/cgs-core/`).

use cgs_core::bayesian_absorber::{
    ObsCensorFlag, censored_ion_log_likelihood, log10_uvb_phi_h,
};
use cgs_core::ionization::IonizationModel;
use cgs_core::blind_finder::{
    ContinuumConfig, detect_absorption_lines, estimate_continuum, identify_doublet_systems,
};
use cgs_core::dm_halos::{
    G_KPC_KMS2_PER_MSUN, RAR_G_DAGGER_MS2, burkert_density_msun_kpc3, burkert_enclosed_mass_msun,
    burkert_v_circ_kms, compute_inner_log_slope, core_nfw_density_msun_kpc3,
    core_nfw_enclosed_mass_msun, core_nfw_n_from_tsf, core_nfw_v_circ_kms,
    di_cintio14_inner_slope, dutton_maccio14_c200c, einasto_density_msun_kpc3,
    einasto_enclosed_mass_msun, einasto_v_circ_kms, nfw_density_msun_kpc3, nfw_enclosed_mass_msun,
    nfw_g, nfw_params, nfw_v_circ_kms, r200c_from_m200c_kpc, rar_mcgaugh16_ms2,
    rho_crit_dm_msun_kpc3,
};
use cgs_core::enzo_grackle_toolkit::{
    EnzoGracklePreset, PrimordialSpeciesFractions, evaluate_grackle_rates, free_fall_time_myr,
    jeans_mass_and_length, run_enzo_grackle_toolkit, solve_primordial_9species,
};
use cgs_core::galactic_dynamics::{MilkyWayPotential, yoshida4_step};
use cgs_core::outflows::{
    adiabatic_sound_speed_kms, bernoulli_speed_pos_kms, evaluate_bernoulli,
    halo_escape_velocity_kms, halo_potential_abs_kms2, invert_doublet_covering_fraction,
    isothermal_cs2_kms2, mean_molecular_weight, specific_enthalpy_kms2,
};
use cgs_core::profiles::{
    electron_density_cm3, infer_m200c_from_r200c, infer_r200c_from_m200c, nfw_enclosed_fraction,
};

const NON_FINITE: [f64; 3] = [f64::NAN, f64::INFINITY, f64::NEG_INFINITY];

// ============================================================================
// 1. Dark-Matter Halo Profiles & Virial Scaling (dm_halos.rs)
// ============================================================================

#[test]
fn nfw_analytical_identities_and_taylor_continuity() {
    // Taylor continuity of g(x) = ln(1+x) - x/(1+x) across x = 1e-5
    let g_lo = nfw_g(0.999_999e-5);
    let g_hi = nfw_g(1.000_001e-5);
    let rel_jump = (g_hi - g_lo).abs() / g_hi;
    assert!(
        rel_jump < 1e-4,
        "nfw_g Taylor stitch jumped: lo={g_lo}, hi={g_hi}, rel={rel_jump}"
    );
    // Exact small-x asymptotic g(x) ~ x^2 / 2
    let x_small = 1.0e-7;
    let rel_asym = (nfw_g(x_small) - 0.5 * x_small * x_small).abs() / (0.5 * x_small * x_small);
    assert!(rel_asym < 1e-6);

    // M_NFW(<R_200c) == M_200c and V_c(r) == sqrt(G M(<r) / r)
    let m200 = 1.2e12;
    let c200 = 9.5;
    let z = 0.25;
    let r200 = r200c_from_m200c_kpc(m200, z);
    let m_at_r200 = nfw_enclosed_mass_msun(r200, m200, c200, z);
    assert!((m_at_r200 - m200).abs() / m200 < 1e-12);

    // Strict radial monotonicity of M(<r) and strict decrease of rho(r)
    let radii = [0.05, 0.5, 2.0, 10.0, 50.0, 200.0];
    for w in radii.windows(2) {
        let m0 = nfw_enclosed_mass_msun(w[0], m200, c200, z);
        let m1 = nfw_enclosed_mass_msun(w[1], m200, c200, z);
        let rho0 = nfw_density_msun_kpc3(w[0], m200, c200, z);
        let rho1 = nfw_density_msun_kpc3(w[1], m200, c200, z);
        assert!(m1 > m0 && m0 > 0.0, "NFW mass not strictly increasing");
        assert!(rho0 > rho1 && rho1 > 0.0, "NFW density not strictly decreasing");
    }

    for &r in &radii {
        let m = nfw_enclosed_mass_msun(r, m200, c200, z);
        let vc = nfw_v_circ_kms(r, m200, c200, z);
        let vc_expected = (G_KPC_KMS2_PER_MSUN * m / r).sqrt();
        assert!((vc - vc_expected).abs() / vc_expected < 1e-12);
    }
}

#[test]
fn core_nfw_einasto_and_burkert_mass_density_consistency() {
    let m200 = 5.0e10;
    let c200 = 12.0;
    let z = 0.0;
    let rc = 2.5;
    let n_core = 0.75;

    // n_core == 0 reduces identically to NFW
    for &r in &[0.2, 1.5, 8.0, 40.0] {
        assert_eq!(
            core_nfw_enclosed_mass_msun(r, m200, c200, 0.0, rc, z),
            nfw_enclosed_mass_msun(r, m200, c200, z)
        );
        assert_eq!(
            core_nfw_density_msun_kpc3(r, m200, c200, 0.0, rc, z),
            nfw_density_msun_kpc3(r, m200, c200, z)
        );
    }

    // dM/dr == 4 pi r^2 rho(r) for Core-NFW, Einasto, and Burkert
    let r = 3.0;
    let dr = 1.0e-4 * r;
    let shell_area = 4.0 * std::f64::consts::PI * r * r;

    let dm_cnfw = (core_nfw_enclosed_mass_msun(r + dr, m200, c200, n_core, rc, z)
        - core_nfw_enclosed_mass_msun(r - dr, m200, c200, n_core, rc, z))
        / (2.0 * dr);
    let rho_cnfw = core_nfw_density_msun_kpc3(r, m200, c200, n_core, rc, z);
    assert!(
        (dm_cnfw - shell_area * rho_cnfw).abs() / dm_cnfw < 1e-6,
        "coreNFW dM/dr mismatch: {dm_cnfw} vs {}",
        shell_area * rho_cnfw
    );

    let (rho_m2, r_m2, alpha_e) = (2.0e6, 15.0, 0.18);
    let dm_ein = (einasto_enclosed_mass_msun(r + dr, rho_m2, r_m2, alpha_e)
        - einasto_enclosed_mass_msun(r - dr, rho_m2, r_m2, alpha_e))
        / (2.0 * dr);
    let rho_ein = einasto_density_msun_kpc3(r, rho_m2, r_m2, alpha_e);
    assert!(
        (dm_ein - shell_area * rho_ein).abs() / dm_ein < 1e-6,
        "Einasto dM/dr mismatch"
    );

    let (rho0, r0) = (4.0e7, 4.0);
    let dm_bur = (burkert_enclosed_mass_msun(r + dr, rho0, r0)
        - burkert_enclosed_mass_msun(r - dr, rho0, r0))
        / (2.0 * dr);
    let rho_bur = burkert_density_msun_kpc3(r, rho0, r0);
    assert!(
        (dm_bur - shell_area * rho_bur).abs() / dm_bur < 1e-6,
        "Burkert dM/dr mismatch"
    );
}

#[test]
fn rar_asymptotic_limits_and_dm_halos_non_finite_guards() {
    // Deep-MOND limit: g_obs -> sqrt(g_bar * g_dagger)
    let g_tiny = 1.0e-22;
    let g_obs_mond = rar_mcgaugh16_ms2(g_tiny);
    let g_mond_exact = (g_tiny * RAR_G_DAGGER_MS2).sqrt();
    assert!((g_obs_mond - g_mond_exact).abs() / g_mond_exact < 1e-5);

    // High-acceleration Newtonian limit: g_obs -> g_bar
    let g_high = 1.0e-6;
    let g_obs_newt = rar_mcgaugh16_ms2(g_high);
    assert!((g_obs_newt - g_high).abs() / g_high < 1e-12);

    // Non-finite input regressions across all halo helpers
    for &bad in &NON_FINITE {
        assert!(rho_crit_dm_msun_kpc3(bad).is_finite());
        assert!(rho_crit_dm_msun_kpc3(bad) > 0.0);
        assert_eq!(nfw_g(bad), 0.0);

        let (r200, rs, rhos) = nfw_params(bad, 10.0, 0.0);
        assert!(r200.is_finite() && rs.is_finite() && rhos.is_finite());
        let (r200_b, rs_b, rhos_b) = nfw_params(1e12, bad, 0.0);
        assert!(r200_b.is_finite() && rs_b.is_finite() && rhos_b.is_finite());

        assert_eq!(nfw_density_msun_kpc3(bad, 1e12, 10.0, 0.0), 0.0);
        assert_eq!(nfw_enclosed_mass_msun(bad, 1e12, 10.0, 0.0), 0.0);
        assert_eq!(nfw_v_circ_kms(bad, 1e12, 10.0, 0.0), 0.0);
        assert_eq!(nfw_v_circ_kms(10.0, 1e12, bad, 0.0), 0.0);

        assert_eq!(einasto_density_msun_kpc3(bad, 1e6, 15.0, 0.18), 0.0);
        assert_eq!(einasto_enclosed_mass_msun(bad, 1e6, 15.0, 0.18), 0.0);
        assert_eq!(einasto_v_circ_kms(10.0, 1e6, 15.0, bad), 0.0);

        // Regression: NaN n_core or r_c_kpc must never leak NaN
        assert!(core_nfw_enclosed_mass_msun(10.0, 1e12, 10.0, bad, 2.0, 0.0).is_finite());
        assert!(core_nfw_density_msun_kpc3(10.0, 1e12, 10.0, bad, 2.0, 0.0).is_finite());
        assert!(core_nfw_v_circ_kms(10.0, 1e12, 10.0, bad, 2.0, 0.0).is_finite());
        assert!(core_nfw_density_msun_kpc3(10.0, 1e12, 10.0, 0.8, bad, 0.0).is_finite());
        let (n_tsf, t_dyn) = core_nfw_n_from_tsf(bad, 10.0, 0.0, 5.0);
        assert!(n_tsf.is_finite() && t_dyn.is_finite());
        let (n_tsf2, t_dyn2) = core_nfw_n_from_tsf(1e12, 10.0, 0.0, bad);
        assert!(n_tsf2.is_finite() && t_dyn2.is_finite());

        assert_eq!(burkert_density_msun_kpc3(bad, 1e7, 4.0), 0.0);
        assert_eq!(burkert_enclosed_mass_msun(bad, 1e7, 4.0), 0.0);
        assert_eq!(burkert_v_circ_kms(bad, 1e7, 4.0), 0.0);

        assert!(dutton_maccio14_c200c(bad, 0.0).is_finite());
        assert!(dutton_maccio14_c200c(1e12, bad).is_finite());
        assert!(di_cintio14_inner_slope(bad).is_finite());
        assert!(compute_inner_log_slope(|r| nfw_density_msun_kpc3(r, 1e12, 10.0, 0.0), bad).is_finite());
        assert!(compute_inner_log_slope(|_| bad, 200.0).is_finite());
    }

    // Extreme tiny alpha_e where Gamma(3/alpha_e) overflows f64 must return finite 0.0, not NaN
    assert!(einasto_enclosed_mass_msun(10.0, 1e6, 15.0, 1.0e-5).is_finite());
}

// ============================================================================
// 2. Galactic Dynamics Potentials & Symplectic Integration (galactic_dynamics.rs)
// ============================================================================

#[test]
fn milky_way_potential_force_consistency_and_sanitization() {
    // Regression: NaN/Inf fields in MilkyWayPotential::sanitized() must become finite
    let dirty = MilkyWayPotential {
        m_disk_msun: f64::NAN,
        a_disk_kpc: f64::INFINITY,
        b_disk_kpc: f64::NEG_INFINITY,
        m_bulge_msun: f64::NAN,
        a_bulge_kpc: -10.0,
        m_vir_halo_msun: f64::NAN,
        r_s_halo_kpc: f64::INFINITY,
        q_z_halo: f64::NAN,
    };
    let clean = dirty.sanitized();
    assert!(clean.m_disk_msun.is_finite() && clean.m_disk_msun > 0.0);
    assert!(clean.a_disk_kpc.is_finite() && clean.a_disk_kpc > 0.0);
    assert!(clean.b_disk_kpc.is_finite() && clean.b_disk_kpc > 0.0);
    assert!(clean.m_bulge_msun.is_finite() && clean.m_bulge_msun > 0.0);
    assert!(clean.a_bulge_kpc.is_finite() && clean.a_bulge_kpc > 0.0);
    assert!(clean.m_vir_halo_msun.is_finite() && clean.m_vir_halo_msun > 0.0);
    assert!(clean.r_s_halo_kpc.is_finite() && clean.r_s_halo_kpc > 0.0);
    assert!(clean.q_z_halo.is_finite() && clean.q_z_halo > 0.0);

    // Exact analytical gradient: a(x) == -grad Phi(x)
    let pot = MilkyWayPotential::default();
    let pos = [8.2, -3.1, 2.4];
    let acc = pot.acceleration(pos);
    let eps = 1.0e-5;
    for axis in 0..3 {
        let mut p_plus = pos;
        let mut p_minus = pos;
        p_plus[axis] += eps;
        p_minus[axis] -= eps;
        let fd = -(pot.potential(p_plus) - pot.potential(p_minus)) / (2.0 * eps);
        let rel = (acc[axis] - fd).abs() / fd.abs().max(1.0);
        assert!(
            rel < 1e-6,
            "axis {axis}: analytic acc={} vs finite-diff={fd} (rel={rel})",
            acc[axis]
        );
    }

    // Circular velocity quadrature identity and v_esc > v_circ
    let (vt, vd, vb, vh) = pot.circular_velocity_components(8.2);
    assert!((vt * vt - (vd * vd + vb * vb + vh * vh)).abs() < 1e-9);
    let v_esc = pot.escape_velocity_kms([8.2, 0.0, 0.0]);
    assert!(v_esc > vt && v_esc < 1000.0);

    // Symplectic Yoshida4 energy conservation over 100 steps
    let mut r_orb = [8.2, 0.0, 0.5];
    let mut v_orb = [15.0, 220.0, 30.0];
    let e0 = pot.specific_energy(r_orb, v_orb);
    for _ in 0..100 {
        yoshida4_step(&pot, &mut r_orb, &mut v_orb, 0.002);
    }
    let e1 = pot.specific_energy(r_orb, v_orb);
    assert!(
        (e1 - e0).abs() / e0.abs() < 1e-7,
        "Yoshida4 energy drift too large: e0={e0}, e1={e1}"
    );

    // Non-finite and singular coordinate regressions
    assert!(pot.phi_bulge(-pot.a_bulge_kpc).is_finite());
    for &bad in &NON_FINITE {
        assert!(pot.phi_disk(bad, 1.0).is_finite());
        assert!(pot.phi_bulge(bad).is_finite());
        assert!(pot.phi_halo(bad, 1.0).is_finite());
        assert!(pot.potential([bad, 1.0, 1.0]).is_finite());
        let (a, b, c, d) = pot.circular_velocity_components(bad);
        assert!(a.is_finite() && b.is_finite() && c.is_finite() && d.is_finite());
        assert!(pot.escape_velocity_kms([bad, 0.0, 0.0]).is_finite());
    }
}

// ============================================================================
// 3. CGM Radial Profiles & Virial Scaling (profiles.rs)
// ============================================================================

#[test]
fn virial_scaling_roundtrip_and_profiles_non_finite_guards() {
    for &z in &[0.0, 0.5, 2.0, 6.0] {
        let m_in = 1.5e12;
        let r200 = infer_r200c_from_m200c(m_in, z);
        let m_out = infer_m200c_from_r200c(r200, z);
        assert!((m_out - m_in).abs() / m_in < 1e-12);
    }

    // NFW enclosed fraction equals 1.0 at R_200c and is strictly increasing
    let f_r200 = nfw_enclosed_fraction(200.0, 200.0, 10.0);
    assert!((f_r200 - 1.0).abs() < 1e-12);
    assert!(nfw_enclosed_fraction(50.0, 200.0, 10.0) < f_r200);

    // Non-finite regressions: infer_r200c_from_m200c(1e12, Inf) previously divided by 0 -> Inf
    for &bad in &NON_FINITE {
        assert!(infer_m200c_from_r200c(bad, 0.0).is_finite());
        assert!(infer_m200c_from_r200c(200.0, bad).is_finite());
        assert!(infer_r200c_from_m200c(bad, 0.0).is_finite());
        assert!(infer_r200c_from_m200c(1e12, bad).is_finite());
        assert!(nfw_enclosed_fraction(bad, 200.0, 10.0).is_finite());
        assert!(nfw_enclosed_fraction(50.0, 200.0, bad).is_finite());
        assert!(electron_density_cm3(bad, 0.1).is_finite());
    }

    // NaN x_hi must not silently collapse electron density to neutral 1e-4 floor
    let ne_ionized = electron_density_cm3(1.0e-3, 0.0);
    let ne_nan_xhi = electron_density_cm3(1.0e-3, f64::NAN);
    assert!((ne_nan_xhi - ne_ionized).abs() < 1e-15);
}

// ============================================================================
// 4. CGM Outflows & Bernoulli Physics (outflows.rs)
// ============================================================================

#[test]
fn outflows_thermodynamics_bernoulli_and_doublet_covering() {
    // Exact thermodynamic identities
    let t = 1.0e6;
    let x_hi = 0.0;
    let cs_iso2 = isothermal_cs2_kms2(t, x_hi);
    let cs_ad = adiabatic_sound_speed_kms(t, x_hi);
    let h = specific_enthalpy_kms2(t, x_hi);
    assert!((cs_ad * cs_ad - (5.0 / 3.0) * cs_iso2).abs() / cs_iso2 < 1e-12);
    assert!((h - 2.5 * cs_iso2).abs() / h < 1e-12);

    let v = 300.0;
    let vb = bernoulli_speed_pos_kms(v, t, x_hi);
    assert!((vb * vb - (v * v + 5.0 * cs_iso2)).abs() / (vb * vb) < 1e-12);

    // Bernoulli escape criterion matches v_B,pos > v_esc
    let phi_abs = halo_potential_abs_kms2(15.0, 1e12, 210.0, 10.0, 5e10);
    let v_esc = halo_escape_velocity_kms(15.0, 1e12, 210.0, 10.0, 5e10);
    assert!((v_esc - (2.0 * phi_abs).sqrt()).abs() < 1e-12);
    let (be_fast, _, _, esc_fast) = evaluate_bernoulli(v_esc + 50.0, t, x_hi, phi_abs);
    let (be_slow, _, _, esc_slow) = evaluate_bernoulli(10.0, 1e4, 0.9, phi_abs);
    assert!(be_fast > 0.0 && esc_fast);
    assert!(be_slow < 0.0 && !esc_slow);

    // Exact Barlow & Sargent (1997) 2:1 doublet covering fraction inversion
    let cf_true: f64 = 0.65;
    let tau: f64 = 1.4;
    let ir = 1.0 - cf_true * (1.0 - (-tau).exp());
    let ib = 1.0 - cf_true * (1.0 - (-2.0 * tau).exp());
    let cf_rec = invert_doublet_covering_fraction(ib, ir);
    assert!((cf_rec - cf_true).abs() < 1e-12);

    // Non-finite input regressions
    for &bad in &NON_FINITE {
        let mu = mean_molecular_weight(bad, bad);
        assert!(mu.is_finite() && (0.6..=1.3).contains(&mu));
        assert!(isothermal_cs2_kms2(bad, bad).is_finite());
        assert!(bernoulli_speed_pos_kms(bad, bad, bad).is_finite());
        let (be, vbs, vbp, _) = evaluate_bernoulli(bad, bad, bad, bad);
        assert!(be.is_finite() && vbs.is_finite() && vbp.is_finite());
        assert!(halo_potential_abs_kms2(bad, 1e12, 210.0, 10.0, 5e10).is_finite());
        assert!(halo_potential_abs_kms2(15.0, 1e12, 210.0, bad, 5e10).is_finite());
        assert!(halo_escape_velocity_kms(bad, 1e12, 210.0, bad, bad).is_finite());
        assert_eq!(invert_doublet_covering_fraction(bad, 0.5), 0.0);
        assert_eq!(invert_doublet_covering_fraction(0.5, bad), 0.0);
    }
}

// ============================================================================
// 5. Radiative Cooling & Primordial Chemistry (enzo_grackle_toolkit.rs)
// ============================================================================

#[test]
fn grackle_cooling_timescales_and_non_finite_guards() {
    // Exact n_H^{-1/2} scaling for free-fall time
    let tff_1 = free_fall_time_myr(1.0);
    let tff_100 = free_fall_time_myr(100.0);
    assert!((tff_1 / tff_100 - 10.0).abs() < 1e-12);

    // Exact Jeans scaling: lambda_J ~ T^{1/2} n_H^{-1/2}, M_J ~ T^{3/2} n_H^{-1/2}
    let (mj1, lj1) = jeans_mass_and_length(100.0, 1.0, 1.22);
    let (mj4, lj4) = jeans_mass_and_length(400.0, 1.0, 1.22);
    assert!((lj4 / lj1 - 2.0).abs() < 1e-12);
    assert!((mj4 / mj1 - 8.0).abs() < 1e-12);

    // Regression: non-finite n_H, z_solar, and species fractions must never leak NaN/Inf
    for &bad in &NON_FINITE {
        assert!(free_fall_time_myr(bad).is_finite() && free_fall_time_myr(bad) > 0.0);
        let (mj, lj) = jeans_mass_and_length(bad, bad, bad);
        assert!(mj.is_finite() && mj > 0.0 && lj.is_finite() && lj > 0.0);
    }

    let species = solve_primordial_9species(1.0e5, 1.0e-3, 0.0, 0.0, true, 2);
    let (lh, lh2, lc, lm, gh) =
        evaluate_grackle_rates(1.0e5, 1.0e-3, f64::INFINITY, 0.0, true, true, &species);
    assert!(lh.is_finite() && lh2.is_finite() && lc.is_finite() && lm.is_finite() && gh.is_finite());

    let poisoned_species = PrimordialSpeciesFractions {
        x_hi: f64::NAN,
        x_hii: f64::INFINITY,
        x_hei: 0.0,
        x_heii: f64::NAN,
        x_heiii: f64::NEG_INFINITY,
        x_e: f64::NAN,
        x_h2: f64::INFINITY,
        x_hm: 0.0,
        x_h2p: 0.0,
        mu: f64::NAN,
        gamma_eff: 5.0 / 3.0,
    };
    let (lh, lh2, lc, lm, gh) =
        evaluate_grackle_rates(1.0e5, 1.0e-3, 1.0, 0.0, true, true, &poisoned_species);
    assert!(lh.is_finite() && lh2.is_finite() && lc.is_finite() && lm.is_finite() && gh.is_finite());

    // End-to-end Grackle run produces strictly finite positive cooling times
    let req = EnzoGracklePreset::CgmMilkyWayAmr.default_request();
    let res = run_enzo_grackle_toolkit(&req).expect("default Grackle preset should succeed");
    assert!(!res.cooling_curve.is_empty());
    for pt in &res.cooling_curve {
        assert!(pt.t_cool_myr.is_finite() && pt.t_cool_myr > 0.0);
        assert!(pt.lambda_total.is_finite() && pt.lambda_total >= 0.0);
        assert!(pt.gamma_heating.is_finite() && pt.gamma_heating >= 0.0);
    }
}

// ============================================================================
// 6. Blind Absorber Finder & Bayesian Absorber Likelihoods
// ============================================================================

#[test]
fn blind_finder_and_bayesian_absorber_non_finite_guards() {
    // Continuum estimation with NaN sigma-clipping thresholds must stay finite
    let n = 64;
    let wave: Vec<f64> = (0..n).map(|i| 1200.0 + 0.1 * i as f64).collect();
    let flux: Vec<f64> = vec![1.0; n];
    let err: Vec<f64> = vec![0.05; n];
    let cfg = ContinuumConfig {
        poly_order: 2,
        clip_low_sigma: f64::NAN,
        clip_high_sigma: f64::NAN,
        max_iter: 5,
    };
    let cont = estimate_continuum(&wave, &flux, &err, &cfg).expect("continuum should succeed");
    assert!(cont.continuum.iter().all(|c| c.is_finite() && *c > 0.0));

    // Infinite wavelength pixel must not poison Chebyshev span with Inf*0 = NaN
    let mut wave_inf = wave.clone();
    wave_inf[10] = f64::INFINITY;
    let cont_inf =
        estimate_continuum(&wave_inf, &flux, &err, &ContinuumConfig::default()).expect("ok");
    assert!(cont_inf.continuum.iter().all(|c| c.is_finite()));

    // Matched-filter line detection with NaN sigma_thresh must stay finite
    let mf = detect_absorption_lines(&wave_inf, &flux, &err, f64::NAN, &[]);
    assert!(mf.sigma_thresh.is_finite());
    assert!(mf.snr_profile.iter().all(|s| s.is_finite()));

    // Doublet identification with NaN velocity tolerance must not panic or leak NaN
    let sys = identify_doublet_systems(&mf.detections, f64::NAN);
    assert!(sys.iter().all(|s| s.z_abs.is_finite()));

    // Bayesian censored log-likelihood symmetry & non-finite guards
    let ll_up = censored_ion_log_likelihood(14.5, 14.0, 0.2, ObsCensorFlag::UpperLimit);
    let ll_lo = censored_ion_log_likelihood(13.5, 14.0, 0.2, ObsCensorFlag::LowerLimit);
    assert!((ll_up - ll_lo).abs() < 1e-12);
    for &bad in &NON_FINITE {
        for flag in [
            ObsCensorFlag::Detection,
            ObsCensorFlag::UpperLimit,
            ObsCensorFlag::LowerLimit,
        ] {
            assert!(censored_ion_log_likelihood(bad, 14.0, 0.2, flag).is_finite());
            assert!(censored_ion_log_likelihood(14.0, bad, 0.2, flag).is_finite());
            assert!(censored_ion_log_likelihood(14.0, 14.0, bad, flag).is_finite());
        }
    }

    // NaN redshift in log10_uvb_phi_h must fall back to z = 0.0 (not z = 3.0)
    let phi_z0 = log10_uvb_phi_h(0.0, IonizationModel::Cloudy23Fg20);
    let phi_nan = log10_uvb_phi_h(f64::NAN, IonizationModel::Cloudy23Fg20);
    assert!((phi_nan - phi_z0).abs() < 1e-12);
}
