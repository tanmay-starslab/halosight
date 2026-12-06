//! Golden Physics, Conservation, and Scaling Benchmark Suite for ALL 46 Dual-Engine Toolkits.
//!
//! Covers all 46 Dual-Engine Toolkits in `cgs-core` (`1..=46`), testing conservation laws,
//! analytical limits, monotonic physical scaling, and parameter recovery:
//! 1.  `pianistpy_toolkit` — Eddington DF halo ICs, virial equilibrium, mass scaling
//! 2.  `linetools_toolkit` — Atomic absorption lines, relativistic velocity, EW growth
//! 3.  `voigtfit_toolkit`  — Voigt profile fitting, thermal/turbulent broadening, EW growth
//! 4.  `msaexp_toolkit`    — JWST/NIRSpec extraction, (1+z) scaling, Balmer/dust attenuation
//! 5.  `pyigm_toolkit`     — IGM CDDF, absorption path dX/dz, mean free path, CGM covering
//! 6.  `rbcodes_toolkit`   — Continuum normalization, AODM column density, EW & redshift scaling
//! 7.  `galax_toolkit`     — Symplectic orbit integration, E & Lz conservation, rotation curve
//! 8.  `halox_toolkit`     — Halo mass function, clustering bias, sigma8 sensitivity
//! 9.  `thor_toolkit`      — Voronoi resonant-line MCRT, photon conservation, tau_dust & N_HI scaling
//! 10. `galapy_toolkit`    — Multi-component galaxy SED, UV-to-IR energy balance, cosmology
//! 11. `rascas_toolkit`    — Resonant-line IFU MCRT, (1+z)^4 Tolman dimming, dust & luminosity scaling
//! 12. `smart_toolkit`     — Radiative-transfer IR SED MCMC, 1/d_L^2 flux law, tau_V attenuation
//! 13. `agama_toolkit`     — Action-based distribution functions, virialization, halo mass scaling
//! 14. `powderday_toolkit` — Dust RT + Firefly inversion, energy balance, dust & inclination scaling
//! 15. `grizli_toolkit`    — Slitless grism 2D forward modeling, redshift recovery, exposure scaling
//! 16. `dsps_toolkit`      — Differentiable SPS, stellar mass conservation, dust & quenching scaling
//! 17. `galfit_toolkit`    — 2D Sersic recovery & Lotz+08 CAS/Gini-M20 morphology
//! 18. `cigale_toolkit`    — UV-to-radio energy balance, dust/AGN models & physical scaling
//! 19. `trident_yt_toolkit` — Multi-code light-ray, Voigt spectrum & bandpass gating
//! 20. `galpy_toolkit`     — Orbit conservation, Staeckel actions & potential scaling
//! 21. `skirt_toolkit`     — 3D dust RT energy balance & inclination invariance
//! 22. `arepo_sublink_toolkit` — Voronoi refinement, SMBH kinetic feedback & MPB scaling
//! 23. `swift_toolkit`     — Baryon conservation, scaling relations & exports
//! 24. `camb_class_toolkit` — Boltzmann cosmology, neutrino & CPL scaling
//! 25. `rockstar_toolkit`  — 6D phase-space FOF, virial scaling & comoving config
//! 26. `athena_toolkit`    — MHD/hydro mass, momentum & energy conservation
//! 27. `bagpipes_toolkit`  — SFH surviving mass conservation & redshift distance scaling
//! 28. `cloudy_toolkit`    — Ionization parameter & metallicity radiative cooling scaling
//! 29. `colossus_toolkit`  — Flatness, Tinker+08 HMF sigma8 & Diemer+19 c-M scaling
//! 30. `eazy_sextractor_toolkit` — P(z) normalization, redshift quantiles & SEP thresholding
//! 31. `emcee_dynesty_toolkit` — MCMC R-hat convergence, ESS scaling & nested log(Z)
//! 32. `enzo_grackle_toolkit` — Free-fall scaling t_ff ~ n_H^(-1/2) & metal cooling enhancement
//! 33. `gizmo_fire_toolkit` — Virial M^(1/3) scaling, Kennicutt-Schmidt & feedback mass loading
//! 34. `halotools_toolkit` — Zheng+07 HOD n_cen + n_sat conservation & NFW u(k->0) -> 1
//! 35. `lenstronomy_toolkit` — Einstein radius & enclosed mass theta_E^2 scaling
//! 36. `mesa_toolkit`      — ZAMS mass-luminosity scaling & wind mass conservation
//! 37. `phoebe_toolkit`    — Keplerian mass sum, Eggleton Roche lobe & Kepler solver residual
//! 38. `ppxf_toolkit`      — Synthetic stellar LOSVD velocity/dispersion recovery
//! 39. `prospector_toolkit` — Kriek+Conroy dust monotonicity & mass-luminosity scaling
//! 40. `pynbody_toolkit`   — Kinematic circularity histogram normalization & virial bounds
//! 41. `pyneb_toolkit`     — [O III] Te and [S II] ne diagnostic monotonicity
//! 42. `radex_toolkit`     — Non-LTE level population sum=1 conservation & thermal excitation
//! 43. `ramses_toolkit`    — AMR dynamic range 2^levelmax & comoving (1+z)^(-1) box scaling
//! 44. `rebound_toolkit`   — Symplectic energy & angular momentum conservation
//! 45. `vpfit_toolkit`     — Thermal/turbulent b quadrature & multi-ion Voigt residuals
//! 46. `xspec_toolkit`     — Photoelectric cross-section energy scaling & exposure count scaling
//!
//! Run with:
//! `cargo test -p cgs-core --test golden_toolkits_benchmarks`

use std::collections::BTreeMap;

use cgs_core::agama_toolkit::{agama_presets, run_agama_toolkit};
use cgs_core::athena_toolkit::{
    run_athena_studio, AthenaProblemPreset, AthenaRunRequest, RiemannSolverKind, SlopeLimiterKind,
};
use cgs_core::cigale_toolkit::{
    run_cigale_sed, CigaleAgnModel, CigaleDustModel, CigalePreset,
};
use cgs_core::dsps_toolkit::{
    calzetti_k_over_rv, cosmic_age_gyr as dsps_cosmic_age_gyr, curated_dsps_presets,
    luminosity_distance_mpc as dsps_dl_mpc, run_dsps_toolkit,
};
use cgs_core::galapy_toolkit::{
    cosmic_age_gyr as galapy_cosmic_age_gyr, galapy_presets,
    luminosity_distance_mpc as galapy_dl_mpc, run_galapy_toolkit,
};
use cgs_core::galax_toolkit::{preset_request as galax_preset_request, run_galax_toolkit};
use cgs_core::galfit_toolkit::{
    classify_lotz08_morphology, run_galfit_toolkit, GalfitToolkitRequest,
};
use cgs_core::galpy_toolkit::{builtin_presets as galpy_presets, run_galpy_toolkit};
use cgs_core::gizmo_fire_toolkit::{
    compute_fire2_loading_factors, gizmo_fire_presets, run_gizmo_fire_toolkit, GizmoFireRequest,
};
use cgs_core::grizli_toolkit::{grizli_presets, run_grizli_toolkit};
use cgs_core::halox_toolkit::{halox_presets, run_halox_toolkit};
use cgs_core::linetools_toolkit::{
    linetools_presets, relativistic_velocity_kms, run_linetools_toolkit,
    wavelength_from_velocity_a, SyntheticAbsComponent,
};
use cgs_core::msaexp_toolkit::{msaexp_presets, run_msaexp_toolkit};
use cgs_core::pianistpy_toolkit::{pianistpy_presets, run_pianistpy_toolkit};
use cgs_core::powderday_toolkit::{powderday_presets, run_powderday_toolkit};
use cgs_core::pyigm_toolkit::{
    absorption_dx_dz, eval_log_f_nx, hubble_e, lambda_mfp_worseck14_pmpc, pyigm_preset_request,
    pyigm_presets, run_pyigm_toolkit, CddfModel,
};
use cgs_core::pynbody_toolkit::{pynbody_presets, run_pynbody_toolkit, PynbodyToolkitRequest};
use cgs_core::ramses_toolkit::{run_ramses_toolkit, RamsesPreset};
use cgs_core::rascas_toolkit::{rascas_presets, run_rascas_toolkit};
use cgs_core::rbcodes_toolkit::{run_rbcodes_toolkit, RbcodesToolkitRequest};
use cgs_core::smart_toolkit::{
    evaluate_rt_sed_components_ujy, luminosity_distance_mpc as smart_dl_mpc, run_smart_toolkit,
    smart_presets,
};
use cgs_core::swift_toolkit::{run_swift_toolkit, SwiftPresetId, SwiftToolkitRequest, COSMIC_F_BARYON};
use cgs_core::thor_toolkit::{run_thor_toolkit, thor_presets};
use cgs_core::voigtfit_toolkit::{
    preset_request as voigtfit_preset_request, run_voigtfit_toolkit, thermal_b_kms, total_b_kms,
};

fn assert_finite(label: &str, v: f64) {
    assert!(v.is_finite(), "{label}: expected finite value, got {v}");
}

fn assert_rel_close(label: &str, got: f64, expected: f64, tol_rel: f64) {
    assert_finite(label, got);
    let denom = expected.abs().max(1e-30);
    let rel = (got - expected).abs() / denom;
    assert!(
        rel <= tol_rel,
        "{label}: got {got:.8e}, expected {expected:.8e}, rel_err = {:.4}% > {:.4}%",
        rel * 100.0,
        tol_rel * 100.0
    );
}

// ============================================================================
// 1. PIANISTPY — Eddington DF Halo ICs, Virial Equilibrium & Mass Scaling
// ============================================================================

#[test]
fn toolkit_01_pianistpy_presets_and_virial_mass_scaling() {
    let presets = pianistpy_presets();
    assert!(!presets.is_empty(), "pianistpy presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.n_particles = req.n_particles.min(256);
        let res = run_pianistpy_toolkit(&req)
            .unwrap_or_else(|e| panic!("pianistpy preset '{}' failed: {e}", preset.id));

        assert_finite("total_mass_msun", res.virial.total_mass_msun);
        assert_finite("r_half_kpc", res.virial.r_half_kpc);
        assert_finite("v_max_kms", res.virial.v_max_kms);
        assert_finite("virial_ratio_2t_over_w", res.virial.virial_ratio_2t_over_w);
        assert!(res.virial.total_mass_msun > 0.0);
        assert!(res.virial.r_half_kpc > 0.0);
        assert!(res.virial.v_max_kms > 0.0);
        assert!(
            (0.0..=1.0).contains(&res.virial.bound_fraction),
            "pianistpy '{}' bound_fraction out of [0,1]: {}",
            preset.id,
            res.virial.bound_fraction
        );
        assert!(
            (0.4..=1.8).contains(&res.virial.virial_ratio_2t_over_w),
            "pianistpy '{}' virial ratio 2T/|W|={} far from equilibrium",
            preset.id,
            res.virial.virial_ratio_2t_over_w
        );
        assert!(
            res.virial.df_non_negative,
            "pianistpy '{}' Eddington DF must be non-negative",
            preset.id
        );
        assert!(!res.radial_profile.is_empty());
        assert!(!res.particles.is_empty());
    }

    // Mass scaling law: at fixed scale radius r_s, v_max ~ sqrt(M) and |Phi(0)| ~ M.
    let mut req_base = presets[0].request.clone();
    req_base.n_particles = 128;
    let mut req_2m = req_base.clone();
    req_2m.mass_msun *= 2.0;

    let r1 = run_pianistpy_toolkit(&req_base).expect("pianistpy base run");
    let r2 = run_pianistpy_toolkit(&req_2m).expect("pianistpy 2x mass run");

    assert_rel_close(
        "pianistpy v_max sqrt(2) mass scaling",
        r2.virial.v_max_kms / r1.virial.v_max_kms,
        2.0_f64.sqrt(),
        0.02,
    );
    assert_rel_close(
        "pianistpy |phi_center| linear mass scaling",
        r2.virial.phi_center_kms2.abs() / r1.virial.phi_center_kms2.abs(),
        2.0,
        0.02,
    );
}

// ============================================================================
// 2. LINETOOLS — Atomic Absorption, Relativistic Velocity & EW Growth
// ============================================================================

#[test]
fn toolkit_02_linetools_presets_velocity_and_ew_scaling() {
    let presets = linetools_presets();
    assert!(!presets.is_empty(), "linetools presets must be non-empty");

    for preset in &presets {
        let res = run_linetools_toolkit(&preset.request)
            .unwrap_or_else(|e| panic!("linetools preset '{}' failed: {e}", preset.id));
        assert!(!res.analyses.is_empty());
        for a in &res.analyses {
            assert_finite("ew_rest_ma", a.ew_rest_ma);
            assert_finite("log_n_a", a.log_n_a);
            assert_finite("peak_tau_a", a.peak_tau_a);
            assert_finite("min_flux", a.min_flux);
            assert_rel_close(
                "linetools lambda_obs == lambda_rest * (1 + z)",
                a.lambda_obs_center_a,
                a.transition.lambda_rest_a * (1.0 + res.z_abs),
                1e-9,
            );
        }
    }

    // Relativistic velocity round-trip exactness
    let lam_rest = 1215.6701;
    let z_abs = 2.15;
    for &v_in in &[-450.0, -50.0, 0.0, 120.0, 1200.0] {
        let lam_obs = wavelength_from_velocity_a(v_in, lam_rest, z_abs);
        let v_back = relativistic_velocity_kms(lam_obs, lam_rest, z_abs);
        assert!(
            (v_back - v_in).abs() < 1e-6,
            "relativistic velocity round-trip failed for v={v_in}: got {v_back}"
        );
    }

    // Monotonic column density -> EW & peak optical depth growth
    let mut ews = Vec::new();
    let mut taus = Vec::new();
    for &log_n in &[13.0, 13.7, 14.4] {
        let mut req = presets[0].request.clone();
        req.snr = 80.0;
        req.transitions = vec!["CIV_1548".to_string()];
        let mut map = BTreeMap::new();
        map.insert("CIV".to_string(), log_n);
        req.synthetic_components = Some(vec![SyntheticAbsComponent {
            v_offset_kms: 0.0,
            b_kms: 20.0,
            log_n_by_ion: map,
        }]);
        let res = run_linetools_toolkit(&req).expect("linetools scaling run");
        let a = &res.analyses[0];
        ews.push(a.ew_rest_ma);
        taus.push(a.peak_tau_a);
    }
    assert!(
        ews[0] < ews[1] && ews[1] < ews[2],
        "linetools EW should grow monotonically with logN: {ews:?}"
    );
    assert!(
        taus[0] < taus[1] && taus[1] < taus[2],
        "linetools peak_tau should grow monotonically with logN: {taus:?}"
    );
}

// ============================================================================
// 3. VOIGTFIT — Voigt Fitting, Broadening Laws & Column Density Scaling
// ============================================================================

#[test]
fn toolkit_03_voigtfit_presets_broadening_and_ew_scaling() {
    for preset_id in ["sub_dla_z18", "cgm_civ_siiv", "mgii_outflow", "dla_z25"] {
        let mut req = voigtfit_preset_request(preset_id);
        req.max_iter = req.max_iter.min(15);
        let res = run_voigtfit_toolkit(&req)
            .unwrap_or_else(|e| panic!("voigtfit preset '{preset_id}' failed: {e}"));

        assert_finite("chi2", res.summary.chi2);
        assert_finite("reduced_chi2", res.summary.reduced_chi2);
        assert!(res.summary.reduced_chi2 > 0.0);
        assert!(!res.lines.is_empty());
        for line in &res.lines {
            assert_finite("ew_rest_ma", line.ew_rest_ma);
            assert_finite("peak_tau", line.peak_tau);
            assert!(line.ew_rest_ma >= 0.0);
            assert!(line.peak_tau >= 0.0);
            assert!(
                line.model_flux
                    .iter()
                    .all(|f| f.is_finite() && *f >= -1e-6 && *f <= 1.05),
                "voigtfit '{preset_id}' line '{}' has out-of-range model_flux",
                line.line_tag
            );
        }
    }

    // Exact thermal & quadrature broadening laws: b_th ~ sqrt(T / m), b_tot^2 = b_th^2 + b_turb^2
    let b_hi_4 = thermal_b_kms(4.0, 1.00794);
    let b_hi_5 = thermal_b_kms(5.0, 1.00794);
    assert_rel_close("thermal_b T scaling sqrt(10)", b_hi_5 / b_hi_4, 10.0_f64.sqrt(), 1e-12);
    let b_c_4 = thermal_b_kms(4.0, 12.011);
    assert_rel_close(
        "thermal_b mass scaling sqrt(m_C/m_H)",
        b_hi_4 / b_c_4,
        (12.011 / 1.00794_f64).sqrt(),
        1e-12,
    );
    let b_turb = 14.5;
    let b_tot = total_b_kms(4.5, b_turb, 12.011);
    let b_th = thermal_b_kms(4.5, 12.011);
    assert_rel_close(
        "total_b quadrature identity",
        b_tot * b_tot,
        b_th * b_th + b_turb * b_turb,
        1e-12,
    );

    // Monotonic column density -> EW & peak_tau growth (forward model mode)
    let mut ews = Vec::new();
    let mut taus = Vec::new();
    for &log_n in &[13.0, 13.8, 14.6] {
        let mut req = voigtfit_preset_request("cgm_civ_siiv");
        req.run_lm_fit = false;
        for c in &mut req.components {
            for val in c.log_n_by_ion.values_mut() {
                *val = log_n;
            }
        }
        let res = run_voigtfit_toolkit(&req).expect("voigtfit scaling run");
        ews.push(res.lines[0].ew_rest_ma);
        taus.push(res.lines[0].peak_tau);
    }
    assert!(
        ews[0] < ews[1] && ews[1] < ews[2],
        "voigtfit EW should increase with logN: {ews:?}"
    );
    assert!(
        taus[0] < taus[1] && taus[1] < taus[2],
        "voigtfit peak_tau should increase with logN: {taus:?}"
    );
}

// ============================================================================
// 4. MSAEXP — JWST/NIRSpec Extraction, (1+z) Scaling & Dust Attenuation
// ============================================================================

#[test]
fn toolkit_04_msaexp_presets_redshift_and_dust_scaling() {
    let presets = msaexp_presets();
    assert!(!presets.is_empty(), "msaexp presets must be non-empty");

    for preset in &presets {
        let res = run_msaexp_toolkit(&preset.request)
            .unwrap_or_else(|e| panic!("msaexp preset '{}' failed: {e}", preset.id));
        assert_finite("z_spec", res.z_spec);
        assert_finite("chi2_min", res.chi2_min);
        assert_finite("median_lsf_r", res.median_lsf_r);
        assert!(res.median_lsf_r > 0.0);
        assert!(!res.spectrum.is_empty());
        assert!(res.pz_curve.len() >= 2, "msaexp '{}' pz_curve must have >= 2 points", preset.id);
        assert!(
            res.pz_curve
                .iter()
                .all(|p| p.z.is_finite() && p.pdf.is_finite() && p.pdf >= 0.0),
            "msaexp '{}' pz_curve must have finite non-negative pdf values",
            preset.id
        );
        let mut pz_area = 0.0_f64;
        for w in res.pz_curve.windows(2) {
            let dz = w[1].z - w[0].z;
            assert!(
                dz >= 0.0,
                "msaexp '{}' pz_curve z grid must be non-decreasing: {} -> {}",
                preset.id,
                w[0].z,
                w[1].z
            );
            pz_area += 0.5 * (w[0].pdf + w[1].pdf) * dz;
        }
        assert_rel_close(
            &format!("msaexp '{}' pz_curve trapezoidal normalization", preset.id),
            pz_area,
            1.0,
            1e-6,
        );
        assert!(res
            .spectrum
            .iter()
            .all(|p| p.wave_um.is_finite() && p.flux_ujy.is_finite() && p.model_ujy.is_finite()));
    }

    // Redshift recovery scaling: shifting true_redshift monotonically shifts z_spec
    let mut req_lo = presets[0].request.clone();
    let z_lo = req_lo.true_redshift;
    let z_hi = (z_lo + 0.35).min(req_lo.z_max - 0.1);
    let mut req_hi = req_lo.clone();
    req_hi.true_redshift = z_hi;

    let r_lo = run_msaexp_toolkit(&req_lo).expect("msaexp low-z run");
    let r_hi = run_msaexp_toolkit(&req_hi).expect("msaexp high-z run");
    assert!(
        r_hi.z_spec > r_lo.z_spec + 0.15,
        "msaexp z_spec should shift monotonically with true_redshift: lo={}, hi={}",
        r_lo.z_spec,
        r_hi.z_spec
    );

    // Dust attenuation law: increasing dust_ebv suppresses blue-to-red continuum flux ratio
    req_lo.dust_ebv = 0.0;
    let mut req_dusty = req_lo.clone();
    req_dusty.dust_ebv = 0.6;
    let r_clean = run_msaexp_toolkit(&req_lo).expect("msaexp dust-free");
    let r_dusty = run_msaexp_toolkit(&req_dusty).expect("msaexp dusty");
    let blue_clean: f64 = r_clean.spectrum.iter().take(20).map(|p| p.model_ujy).sum();
    let blue_dusty: f64 = r_dusty.spectrum.iter().take(20).map(|p| p.model_ujy).sum();
    assert!(
        blue_dusty < blue_clean,
        "msaexp higher dust_ebv should attenuate blue flux: clean={blue_clean}, dusty={blue_dusty}"
    );
}

// ============================================================================
// 5. PYIGM — IGM CDDF, Absorption Path dX/dz & Mean Free Path Scaling
// ============================================================================

#[test]
fn toolkit_05_pyigm_presets_cddf_and_cosmology_scaling() {
    let presets = pyigm_presets();
    assert!(!presets.is_empty(), "pyigm presets must be non-empty");

    for preset in &presets {
        let req = pyigm_preset_request(&preset.id);
        let res = run_pyigm_toolkit(&req)
            .unwrap_or_else(|e| panic!("pyigm preset '{}' failed: {e}", preset.id));

        assert_finite("dx_dz", res.summary.dx_dz);
        assert_finite("omega_hi_1e3", res.summary.omega_hi_1e3);
        assert_finite("lambda_mfp_w14_pmpc", res.summary.lambda_mfp_w14_pmpc);
        assert!(res.summary.dx_dz > 0.0);
        assert!(res.summary.omega_hi_1e3 > 0.0);
        assert!(res.summary.lambda_mfp_w14_pmpc > 0.0);
        assert!(
            (0.0..=1.0).contains(&res.summary.cgm_fc_at_0p5_rvir)
                && (0.0..=1.0).contains(&res.summary.cgm_fc_at_1p0_rvir),
            "pyigm '{}' covering fractions out of [0,1]",
            preset.id
        );
        assert!(
            res.summary.cgm_fc_at_0p5_rvir >= res.summary.cgm_fc_at_1p0_rvir - 1e-9,
            "pyigm '{}' CGM covering fraction should decline with radius",
            preset.id
        );
    }

    // Cosmological monotonicity: E(z) & dX/dz grow with z; Worseck+14 lambda_mfp declines steeply
    assert!(hubble_e(0.0) < hubble_e(1.0) && hubble_e(1.0) < hubble_e(3.0));
    assert!(absorption_dx_dz(0.5) < absorption_dx_dz(2.0) && absorption_dx_dz(2.0) < absorption_dx_dz(4.0));
    let mfp_z4 = lambda_mfp_worseck14_pmpc(4.0);
    let mfp_z5 = lambda_mfp_worseck14_pmpc(5.0);
    assert!(mfp_z5 < mfp_z4, "lambda_mfp must decrease with z: z4={mfp_z4}, z5={mfp_z5}");
    // Well below the Hubble horizon at z >= 4, Worseck+14 follows (1+z)^-5.4 within a few percent
    assert_rel_close(
        "Worseck+14 lambda_mfp (1+z)^-5.4 scaling (z=4..5)",
        mfp_z5 / mfp_z4,
        ((1.0 + 5.0) / (1.0 + 4.0_f64)).powf(-5.4),
        0.04,
    );

    // CDDF f(N_HI, X) strictly decreases with column density
    let f14 = eval_log_f_nx(CddfModel::Prochaska2014, 14.0, 2.5, 1.5, 20.5, -1.5, -2.5);
    let f18 = eval_log_f_nx(CddfModel::Prochaska2014, 18.0, 2.5, 1.5, 20.5, -1.5, -2.5);
    let f21 = eval_log_f_nx(CddfModel::Prochaska2014, 21.0, 2.5, 1.5, 20.5, -1.5, -2.5);
    assert!(f14 > f18 && f18 > f21, "CDDF must decline with N_HI: {f14}, {f18}, {f21}");
}

// ============================================================================
// 6. RBCODES — Continuum Fit, AODM Column Density & Redshift Scaling
// ============================================================================

#[test]
fn toolkit_06_rbcodes_presets_aodm_and_redshift_scaling() {
    for preset_id in ["cos_ovi_cgm", "hires_mgii_outflow", "uves_civ_highz"] {
        let req = RbcodesToolkitRequest::from_preset(preset_id);
        let res = run_rbcodes_toolkit(&req)
            .unwrap_or_else(|e| panic!("rbcodes preset '{preset_id}' failed: {e}"));

        assert_finite("ew_rest_ma", res.measurements.ew_rest_ma);
        assert_finite("log_n_aodm", res.measurements.log_n_aodm);
        assert_finite("max_tau_a", res.measurements.max_tau_a);
        assert_finite("continuum_rms", res.continuum.continuum_rms);
        assert!(!res.wavelength_obs_a.is_empty());
        assert!(res.normalized_flux.iter().all(|v| v.is_finite()));
        assert!(res.tau_a_profile.iter().all(|v| v.is_finite()));
    }

    // Monotonic column density -> EW, max_tau_a, and AODM logN growth
    let mut ews = Vec::new();
    let mut log_ns = Vec::new();
    for &log_n in &[12.8, 13.4, 14.0] {
        let mut req = RbcodesToolkitRequest::from_preset("cos_ovi_cgm");
        req.snr = 60.0;
        for c in &mut req.components {
            c.log_n = log_n;
        }
        let res = run_rbcodes_toolkit(&req).expect("rbcodes scaling run");
        ews.push(res.measurements.ew_rest_ma);
        log_ns.push(res.measurements.log_n_aodm);
    }
    assert!(
        ews[0] < ews[1] && ews[1] < ews[2],
        "rbcodes EW should grow with logN: {ews:?}"
    );
    assert!(
        log_ns[0] < log_ns[1] && log_ns[1] < log_ns[2],
        "rbcodes AODM logN should grow with input logN: {log_ns:?}"
    );

    // Exact (1 + z) observed wavelength shift
    let mut req_z1 = RbcodesToolkitRequest::from_preset("hires_mgii_outflow");
    req_z1.z_abs = 0.5;
    let mut req_z2 = req_z1.clone();
    req_z2.z_abs = 1.5;
    let r1 = run_rbcodes_toolkit(&req_z1).expect("rbcodes z1");
    let r2 = run_rbcodes_toolkit(&req_z2).expect("rbcodes z2");
    let mid = r1.wavelength_obs_a.len() / 2;
    assert_rel_close(
        "rbcodes (1+z) wavelength scaling",
        r2.wavelength_obs_a[mid] / r1.wavelength_obs_a[mid],
        (1.0 + 1.5) / (1.0 + 0.5),
        1e-6,
    );
}

// ============================================================================
// 7. GALAX — Symplectic Energy/Lz Conservation & Potential Mass Scaling
// ============================================================================

#[test]
fn toolkit_07_galax_presets_conservation_and_mass_scaling() {
    for preset_id in ["gd1_chen25", "solar_circle", "pal5_fardal15", "sgr_triaxial"] {
        let mut req = galax_preset_request(preset_id);
        req.stream.n_particles = req.stream.n_particles.min(64);
        let res = run_galax_toolkit(&req)
            .unwrap_or_else(|e| panic!("galax preset '{preset_id}' failed: {e}"));

        assert_finite("energy_initial_kms2", res.summary.energy_initial_kms2);
        assert_finite("max_rel_energy_drift", res.summary.max_rel_energy_drift);
        assert_finite("eccentricity", res.summary.eccentricity);
        assert!(res.summary.is_bound, "galax '{preset_id}' orbit should be bound");
        assert!(res.summary.r_peri_kpc <= res.summary.r_apo_kpc + 1e-9);
        assert!((0.0..1.0).contains(&res.summary.eccentricity));
        assert!(
            res.summary.max_rel_energy_drift < 1e-3,
            "galax '{preset_id}' energy drift too high: {}",
            res.summary.max_rel_energy_drift
        );
    }

    // Exact Lz conservation in axisymmetric Milky Way potential
    let mut req_axi = galax_preset_request("solar_circle");
    req_axi.stream.enabled = false;
    let res_axi = run_galax_toolkit(&req_axi).expect("galax solar_circle");
    assert!(res_axi.summary.axisymmetric_exact);
    assert!(
        res_axi.summary.max_rel_lz_drift < 1e-6,
        "galax axisymmetric Lz drift too high: {}",
        res_axi.summary.max_rel_lz_drift
    );

    // Rotation curve increases with halo virial mass
    let mut req_heavy = req_axi.clone();
    req_heavy.potential.halo_mvir_1e12 *= 2.0;
    let res_heavy = run_galax_toolkit(&req_heavy).expect("galax 2x halo mass");
    let v_base = res_axi.rotation_curve.last().unwrap().v_total_kms;
    let v_heavy = res_heavy.rotation_curve.last().unwrap().v_total_kms;
    assert!(
        v_heavy > v_base,
        "galax outer circular velocity should increase with M_vir: base={v_base}, heavy={v_heavy}"
    );
}

// ============================================================================
// 8. HALOX — Halo Mass Function, Bias Monotonicity & Sigma8 Sensitivity
// ============================================================================

#[test]
fn toolkit_08_halox_presets_hmf_monotonicity_and_sigma8_scaling() {
    let presets = halox_presets();
    assert!(!presets.is_empty(), "halox presets must be non-empty");

    for preset in &presets {
        let res = run_halox_toolkit(&preset.params)
            .unwrap_or_else(|e| panic!("halox preset '{}' failed: {e}", preset.id));

        assert_finite("e_z", res.summary.e_z);
        assert_finite("growth_factor_d", res.summary.growth_factor_d);
        assert_finite("n_gt_1e14_h3_mpc3", res.summary.n_gt_1e14_h3_mpc3);
        assert_finite("sound_horizon_mpc_h", res.summary.sound_horizon_mpc_h);
        assert!(res.summary.e_z >= 1.0 - 1e-9);
        assert!(res.summary.growth_factor_d > 0.0 && res.summary.growth_factor_d <= 1.05);
        assert!(res.summary.n_gt_1e14_h3_mpc3 > 0.0);
        assert!(res.summary.sound_horizon_mpc_h > 0.0);

        // Monotonic scaling across mass bins: sigma(M) & n(>M) strictly decrease, nu strictly increases
        assert!(res.mass_points.len() >= 5);
        for w in res.mass_points.windows(2) {
            assert!(
                w[1].sigma_m < w[0].sigma_m,
                "halox '{}' sigma(M) must decrease with mass",
                preset.id
            );
            assert!(
                w[1].nu > w[0].nu,
                "halox '{}' peak height nu must increase with mass",
                preset.id
            );
            assert!(
                w[1].n_gt_m_primary <= w[0].n_gt_m_primary,
                "halox '{}' cumulative HMF n(>M) must decline with mass",
                preset.id
            );
        }
        assert!(
            res.mass_points.last().unwrap().bias_tinker10
                > res.mass_points.first().unwrap().bias_tinker10,
            "halox '{}' massive halos must be more strongly biased",
            preset.id
        );
    }

    // Higher sigma8 exponentially boosts massive cluster abundance n(>1e14 Msun/h)
    let mut req_lo = presets[0].params.clone();
    req_lo.sigma8 = 0.76;
    let mut req_hi = req_lo.clone();
    req_hi.sigma8 = 0.86;
    let r_lo = run_halox_toolkit(&req_lo).expect("halox low sigma8");
    let r_hi = run_halox_toolkit(&req_hi).expect("halox high sigma8");
    assert!(
        r_hi.summary.n_gt_1e14_h3_mpc3 > r_lo.summary.n_gt_1e14_h3_mpc3,
        "halox n(>1e14) must increase with sigma8: lo={}, hi={}",
        r_lo.summary.n_gt_1e14_h3_mpc3,
        r_hi.summary.n_gt_1e14_h3_mpc3
    );
    assert!(
        r_lo.summary.dln_hmf_dsigma8_at_1e14 > 0.0,
        "halox dln(HMF)/dsigma8 at 1e14 must be positive"
    );
}

// ============================================================================
// 9. THOR — Voronoi Resonant-Line MCRT, Photon Conservation & Dust/NHI Scaling
// ============================================================================

#[test]
fn toolkit_09_thor_presets_photon_conservation_and_optical_depth() {
    let presets = thor_presets();
    assert!(!presets.is_empty(), "thor presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.n_photons = req.n_photons.min(250);
        let res = run_thor_toolkit(&req)
            .unwrap_or_else(|e| panic!("thor preset '{}' failed: {e}", preset.id));

        let d = &res.diagnostics;
        assert_finite("f_esc", d.f_esc);
        assert_finite("f_dust_absorbed", d.f_dust_absorbed);
        assert_finite("f_truncated", d.f_truncated);
        assert_finite("tau_0_line_center", d.tau_0_line_center);
        assert_eq!(
            d.photons_escaped + d.photons_dust_absorbed + d.photons_truncated,
            d.photons_launched,
            "thor '{}' photon count conservation violated",
            preset.id
        );
        assert!(
            (d.f_esc + d.f_dust_absorbed + d.f_truncated - 1.0).abs() < 1e-6,
            "thor '{}' photon fraction conservation violated: sum={}",
            preset.id,
            d.f_esc + d.f_dust_absorbed + d.f_truncated
        );
    }

    // Dust optical depth monotonic attenuation: higher tau_dust -> lower f_esc, higher f_dust_absorbed
    let mut f_escs = Vec::new();
    for &tau_d in &[0.0, 0.8, 3.0] {
        let mut req = presets[0].request.clone();
        req.n_photons = 300;
        req.tau_dust = tau_d;
        let res = run_thor_toolkit(&req).expect("thor dust sweep");
        if tau_d == 0.0 {
            assert_eq!(res.diagnostics.photons_dust_absorbed, 0);
        }
        f_escs.push(res.diagnostics.f_esc);
    }
    assert!(
        f_escs[0] > f_escs[1] && f_escs[1] > f_escs[2],
        "thor f_esc must decline monotonically with tau_dust: {f_escs:?}"
    );

    // Column density -> line-center optical depth linear scaling (1 dex -> 10x tau_0)
    let mut req_n1 = presets[0].request.clone();
    req_n1.n_photons = 100;
    let mut req_n2 = req_n1.clone();
    req_n2.log10_column_density_cm2 += 1.0;
    let r1 = run_thor_toolkit(&req_n1).expect("thor N1");
    let r2 = run_thor_toolkit(&req_n2).expect("thor N2");
    assert_rel_close(
        "thor tau_0 linear scaling with column density",
        r2.diagnostics.tau_0_line_center / r1.diagnostics.tau_0_line_center,
        10.0,
        1e-6,
    );
}

// ============================================================================
// 10. GALAPY — Galaxy SED, UV-to-IR Energy Balance & Dust Attenuation
// ============================================================================

#[test]
fn toolkit_10_galapy_presets_energy_balance_and_dust_scaling() {
    let presets = galapy_presets();
    assert!(!presets.is_empty(), "galapy presets must be non-empty");

    for preset in &presets {
        let res = run_galapy_toolkit(&preset.request)
            .unwrap_or_else(|e| panic!("galapy preset '{}' failed: {e}", preset.id));

        let s = &res.summary;
        assert_finite("stellar_mass_msun", s.stellar_mass_msun);
        assert_finite("l_bol_unatt_lsun", s.l_bol_unatt_lsun);
        assert_finite("l_bol_att_lsun", s.l_bol_att_lsun);
        assert_finite("energy_balance_ratio", s.energy_balance_ratio);
        assert!(s.stellar_mass_msun > 0.0);
        assert!(s.l_bol_unatt_lsun > 0.0);
        assert!(s.l_bol_att_lsun <= s.l_bol_unatt_lsun * 1.001);
        assert!(
            (0.95..=1.05).contains(&s.energy_balance_ratio),
            "galapy '{}' energy balance ratio {} out of [0.95, 1.05]",
            preset.id,
            s.energy_balance_ratio
        );
        assert_rel_close(
            "galapy L_att + L_abs == L_unatt",
            s.l_bol_att_lsun + s.l_abs_total_lsun,
            s.l_bol_unatt_lsun,
            0.02,
        );
    }

    // Optical depth scaling: higher tau_v_ism -> higher absorbed_fraction & L_IR, lower L_att
    let mut req_lo = presets[0].request.clone();
    req_lo.tau_v_ism = 0.2;
    let mut req_hi = req_lo.clone();
    req_hi.tau_v_ism = 2.0;
    let r_lo = run_galapy_toolkit(&req_lo).expect("galapy low tau");
    let r_hi = run_galapy_toolkit(&req_hi).expect("galapy high tau");
    assert!(r_hi.summary.absorbed_fraction > r_lo.summary.absorbed_fraction);
    assert!(r_hi.summary.l_ir_total_lsun > r_lo.summary.l_ir_total_lsun);
    assert!(r_hi.summary.l_bol_att_lsun < r_lo.summary.l_bol_att_lsun);

    // Cosmology monotonicity
    assert!(galapy_cosmic_age_gyr(0.0) > galapy_cosmic_age_gyr(2.0));
    assert!(galapy_dl_mpc(0.5) < galapy_dl_mpc(2.0));
}

// ============================================================================
// 11. RASCAS — Resonant-Line IFU MCRT, Tolman Dimming & Luminosity/Dust Scaling
// ============================================================================

#[test]
fn toolkit_11_rascas_presets_tolman_dimming_and_scaling() {
    let presets = rascas_presets();
    assert!(!presets.is_empty(), "rascas presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.n_photons = req.n_photons.min(350);
        let res = run_rascas_toolkit(&req)
            .unwrap_or_else(|e| panic!("rascas preset '{}' failed: {e}", preset.id));

        assert_finite("f_esc", res.diagnostics.f_esc);
        assert_finite("total_observed_flux_1e18", res.diagnostics.total_observed_flux_1e18);
        assert!((0.0..=1.0).contains(&res.diagnostics.f_esc));
        assert_rel_close(
            "rascas lambda_obs == lambda_rest * (1+z)",
            res.cube_summary.lambda_obs_a,
            res.cube_summary.lambda_rest_a * (1.0 + res.redshift),
            1e-9,
        );
        assert_rel_close(
            "rascas Tolman (1+z)^4 SB dimming",
            res.cube_summary.sb_dimming_factor,
            (1.0 + res.redshift).powi(4),
            1e-9,
        );
    }

    // Dust attenuation & linear luminosity scaling
    let mut req_base = presets[0].request.clone();
    req_base.n_photons = 350;
    req_base.tau_dust = 0.05;
    let mut req_dusty = req_base.clone();
    req_dusty.tau_dust = 2.0;
    let mut req_2l = req_base.clone();
    req_2l.luminosity_erg_s *= 2.0;

    let r_base = run_rascas_toolkit(&req_base).expect("rascas base");
    let r_dusty = run_rascas_toolkit(&req_dusty).expect("rascas dusty");
    let r_2l = run_rascas_toolkit(&req_2l).expect("rascas 2x L");

    assert!(
        r_dusty.diagnostics.f_esc < r_base.diagnostics.f_esc,
        "rascas higher tau_dust must reduce f_esc: base={}, dusty={}",
        r_base.diagnostics.f_esc,
        r_dusty.diagnostics.f_esc
    );
    assert_rel_close(
        "rascas linear luminosity -> observed flux scaling",
        r_2l.diagnostics.total_observed_flux_1e18 / r_base.diagnostics.total_observed_flux_1e18,
        2.0,
        0.02,
    );
}

// ============================================================================
// 12. SMART — RT IR SED MCMC, Inverse-Square Flux Law & Optical Depth Scaling
// ============================================================================

#[test]
fn toolkit_12_smart_presets_inverse_square_and_tau_scaling() {
    let presets = smart_presets();
    assert!(!presets.is_empty(), "smart presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.n_walkers = req.n_walkers.min(16);
        req.n_steps = req.n_steps.min(120);
        let res = run_smart_toolkit(&req)
            .unwrap_or_else(|e| panic!("smart preset '{}' failed: {e}", preset.id));

        assert_finite("reduced_chi2", res.diagnostics.reduced_chi2);
        assert_finite("log10_l_ir_lsun", res.diagnostics.log10_l_ir_lsun);
        assert!(res.diagnostics.reduced_chi2 > 0.0);
        assert!(
            res.diagnostics.acceptance_rate > 0.0 && res.diagnostics.acceptance_rate <= 1.0,
            "smart '{}' acceptance_rate out of (0,1]: {}",
            preset.id,
            res.diagnostics.acceptance_rate
        );
        assert!(!res.sed_curve.is_empty());
        assert!(res.sed_curve.iter().all(|p| p.total_ujy.is_finite() && p.total_ujy >= 0.0));
    }

    // Exact inverse-square distance flux law: F_nu ~ 1 / d_L^2
    let p = &presets[0].request.initial_params;
    let z = 1.0;
    let dl1 = smart_dl_mpc(z);
    let dl2 = dl1 * 2.0;
    let (tot1, sb1, agn1, cir1) = evaluate_rt_sed_components_ujy(60.0, z, dl1, p);
    let (tot2, sb2, agn2, cir2) = evaluate_rt_sed_components_ujy(60.0, z, dl2, p);
    assert_rel_close("smart 1/d_L^2 total flux law", tot1 / tot2, 4.0, 1e-12);
    assert_rel_close(
        "smart component sum conservation",
        sb1 + agn1 + cir1,
        tot1,
        1e-12,
    );
    assert_rel_close(
        "smart component sum conservation (2x d_L)",
        sb2 + agn2 + cir2,
        tot2,
        1e-12,
    );

    // Optical depth tau_V suppresses rest-frame optical/NIR flux
    let mut p_clear = *p;
    p_clear.tau_v = 0.2;
    let mut p_obscured = *p;
    p_obscured.tau_v = 4.0;
    let (f_opt_clear, _, _, _) = evaluate_rt_sed_components_ujy(0.55, z, dl1, &p_clear);
    let (f_opt_obscured, _, _, _) = evaluate_rt_sed_components_ujy(0.55, z, dl1, &p_obscured);
    assert!(
        f_opt_obscured < f_opt_clear,
        "smart higher tau_V must attenuate optical flux: clear={f_opt_clear}, obscured={f_opt_obscured}"
    );
}

// ============================================================================
// 13. AGAMA — Action-Based Distribution Functions, Virialization & Mass Scaling
// ============================================================================

#[test]
fn toolkit_13_agama_presets_virial_and_halo_mass_scaling() {
    let presets = agama_presets();
    assert!(!presets.is_empty(), "agama presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.n_particles = req.n_particles.min(256);
        let res = run_agama_toolkit(&req)
            .unwrap_or_else(|e| panic!("agama preset '{}' failed: {e}", preset.id));

        let s = &res.summary;
        assert_finite("total_baryonic_mass_msun", s.total_baryonic_mass_msun);
        assert_finite("total_model_mass_msun", s.total_model_mass_msun);
        assert_finite("v_circ_solar_kms", s.v_circ_solar_kms);
        assert_finite("v_max_kms", s.v_max_kms);
        assert_finite("virial_ratio_2t_over_w", s.virial_ratio_2t_over_w);
        assert!(s.total_baryonic_mass_msun > 0.0);
        assert!(s.total_model_mass_msun > s.total_baryonic_mass_msun);
        assert!(s.v_circ_solar_kms > 0.0 && s.v_max_kms > 0.0);
        assert!((0.0..=1.0).contains(&s.mean_eccentricity));
        assert!(
            (0.4..=1.8).contains(&s.virial_ratio_2t_over_w),
            "agama '{}' virial ratio {} out of physical bounds",
            preset.id,
            s.virial_ratio_2t_over_w
        );
    }

    // Mass scaling: doubling halo_mass_msun increases v_max_kms & total_model_mass_msun
    let mut req_lo = presets[0].request.clone();
    req_lo.n_particles = 128;
    let mut req_hi = req_lo.clone();
    req_hi.halo_mass_msun *= 2.0;

    let r_lo = run_agama_toolkit(&req_lo).expect("agama base");
    let r_hi = run_agama_toolkit(&req_hi).expect("agama 2x halo");
    assert!(r_hi.summary.v_max_kms > r_lo.summary.v_max_kms);
    assert!(r_hi.summary.total_model_mass_msun > r_lo.summary.total_model_mass_msun);
}

// ============================================================================
// 14. POWDERDAY — Dust RT + Firefly, Energy Balance & Dust/Inclination Scaling
// ============================================================================

#[test]
fn toolkit_14_powderday_presets_energy_balance_and_dust_scaling() {
    let presets = powderday_presets();
    assert!(!presets.is_empty(), "powderday presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.image_size = req.image_size.min(32);
        let res = run_powderday_toolkit(&req)
            .unwrap_or_else(|e| panic!("powderday preset '{}' failed: {e}", preset.id));

        let s = &res.summary;
        assert_finite("log10_l_bol_lsun", s.log10_l_bol_lsun);
        assert_finite("energy_balance_ratio", s.energy_balance_ratio);
        assert_finite("a_v_mag", s.a_v_mag);
        assert_finite("firefly_reduced_chi2", res.firefly.reduced_chi2);
        assert!(s.a_v_mag >= 0.0);
        assert!(
            (0.90..=1.10).contains(&s.energy_balance_ratio),
            "powderday '{}' energy balance ratio {} out of [0.90, 1.10]",
            preset.id,
            s.energy_balance_ratio
        );
        assert!(!res.sed.is_empty());
    }

    // Dust-to-metals & inclination scaling
    let mut req_lo = presets[0].request.clone();
    req_lo.image_size = 24;
    req_lo.dust_to_metals_ratio = 0.2;
    req_lo.inclination_deg = 10.0;

    let mut req_hi_dust = req_lo.clone();
    req_hi_dust.dust_to_metals_ratio = 0.6;

    let mut req_edge_on = req_lo.clone();
    req_edge_on.inclination_deg = 85.0;

    let r_lo = run_powderday_toolkit(&req_lo).expect("powderday low dust");
    let r_hi_dust = run_powderday_toolkit(&req_hi_dust).expect("powderday high dust");
    let r_edge = run_powderday_toolkit(&req_edge_on).expect("powderday edge-on");

    assert!(r_hi_dust.summary.log10_mdust_msun > r_lo.summary.log10_mdust_msun);
    assert!(r_hi_dust.summary.a_v_mag > r_lo.summary.a_v_mag);
    assert!(r_hi_dust.summary.irx_log10_lir_lfuv > r_lo.summary.irx_log10_lir_lfuv);
    assert!(
        r_edge.summary.a_v_mag > r_lo.summary.a_v_mag,
        "powderday edge-on inclination must increase A_V: face={}, edge={}",
        r_lo.summary.a_v_mag,
        r_edge.summary.a_v_mag
    );
}

// ============================================================================
// 15. GRIZLI — Slitless Grism 2D Forward Model, Redshift Recovery & Exposure
// ============================================================================

#[test]
fn toolkit_15_grizli_presets_redshift_recovery_and_exposure_scaling() {
    let presets = grizli_presets();
    assert!(!presets.is_empty(), "grizli presets must be non-empty");

    for preset in &presets {
        let mut req = preset.request.clone();
        req.n_z_grid = req.n_z_grid.min(120);
        let res = run_grizli_toolkit(&req)
            .unwrap_or_else(|e| panic!("grizli preset '{}' failed: {e}", preset.id));

        let rf = &res.redshift_fit;
        assert_finite("z_map", rf.z_map);
        assert_finite("chi2_min", rf.chi2_min);
        assert_finite("delta_chi2", rf.delta_chi2);
        assert!(rf.z_p16 <= rf.z_med + 1e-9 && rf.z_med <= rf.z_p84 + 1e-9);
        assert!(rf.delta_chi2 >= 0.0);
        assert!(
            rf.dz_over_1pz.abs() < 0.05,
            "grizli '{}' redshift recovery |dz/(1+z)|={} >= 0.05",
            preset.id,
            rf.dz_over_1pz
        );
        assert!(!res.beams.is_empty());
        assert!(!res.spectrum_1d.is_empty());
    }

    // Exposure time scaling: 4x deeper exposure increases line-detection delta_chi2
    let mut req_short = presets[0].request.clone();
    req_short.n_z_grid = 100;
    req_short.exposure_s = 1200.0;
    let mut req_deep = req_short.clone();
    req_deep.exposure_s = 4800.0;

    let r_short = run_grizli_toolkit(&req_short).expect("grizli short exposure");
    let r_deep = run_grizli_toolkit(&req_deep).expect("grizli deep exposure");
    assert!(
        r_deep.redshift_fit.delta_chi2 > r_short.redshift_fit.delta_chi2,
        "grizli deeper exposure must boost delta_chi2: short={}, deep={}",
        r_short.redshift_fit.delta_chi2,
        r_deep.redshift_fit.delta_chi2
    );
}

// ============================================================================
// 16. DSPS — Differentiable SPS, Mass Conservation, Dust & Quenching Scaling
// ============================================================================

#[test]
fn toolkit_16_dsps_presets_conservation_dust_and_quenching() {
    let presets = curated_dsps_presets();
    assert!(!presets.is_empty(), "dsps presets must be non-empty");

    for preset in &presets {
        let res = run_dsps_toolkit(&preset.request)
            .unwrap_or_else(|e| panic!("dsps preset '{}' failed: {e}", preset.id));

        let s = &res.summary;
        assert_finite("log10_mstar_formed", s.log10_mstar_formed);
        assert_finite("log10_mstar_surviving", s.log10_mstar_surviving);
        assert_finite("f_dust_absorbed", s.f_dust_absorbed);
        assert_finite("dn4000", s.dn4000);
        assert_finite("distance_modulus", s.distance_modulus);

        // Stellar mass-loss conservation: surviving mass never exceeds formed mass
        assert!(
            s.log10_mstar_surviving <= s.log10_mstar_formed + 1e-9,
            "dsps '{}' surviving mass {} > formed mass {}",
            preset.id,
            s.log10_mstar_surviving,
            s.log10_mstar_formed
        );
        assert!((0.0..=1.0).contains(&s.f_dust_absorbed));
        assert!(s.dn4000 > 0.0);

        // Exact distance modulus identity: mu = 5 log10(d_L / 10 pc)
        let expected_mu = 5.0 * (s.luminosity_distance_mpc * 1e6 / 10.0).log10();
        assert_rel_close("dsps distance modulus identity", s.distance_modulus, expected_mu, 1e-6);
    }

    // Calzetti attenuation curve monotonically declines from UV to NIR
    assert!(calzetti_k_over_rv(1500.0) > calzetti_k_over_rv(5500.0));
    assert!(calzetti_k_over_rv(5500.0) > calzetti_k_over_rv(16000.0));

    // Cosmology monotonicity
    assert!(dsps_cosmic_age_gyr(0.1) > dsps_cosmic_age_gyr(2.0));
    assert!(dsps_dl_mpc(0.1) < dsps_dl_mpc(2.0));

    // Dust scaling: higher A_V -> higher f_dust_absorbed & redder rest-frame U-V / V-J
    let mut req_clear = presets[0].request.clone();
    req_clear.a_v = 0.05;
    let mut req_dusty = req_clear.clone();
    req_dusty.a_v = 1.5;
    let r_clear = run_dsps_toolkit(&req_clear).expect("dsps clear");
    let r_dusty = run_dsps_toolkit(&req_dusty).expect("dsps dusty");
    assert!(r_dusty.summary.f_dust_absorbed > r_clear.summary.f_dust_absorbed);
    assert!(r_dusty.summary.u_minus_v_rest > r_clear.summary.u_minus_v_rest);
    assert!(r_dusty.summary.v_minus_j_rest > r_clear.summary.v_minus_j_rest);

    // Quenching scaling: earlier quenching -> older age, higher Dn4000, lower current SFR
    let mut req_sf = presets[0].request.clone();
    req_sf.t_quench_gyr = 20.0; // unquenched
    let mut req_q = req_sf.clone();
    req_q.t_quench_gyr = 3.0; // quenched early
    req_q.lg_q_drop = -2.0;
    let r_sf = run_dsps_toolkit(&req_sf).expect("dsps star-forming");
    let r_q = run_dsps_toolkit(&req_q).expect("dsps quenched");
    assert!(r_q.summary.mass_weighted_age_gyr > r_sf.summary.mass_weighted_age_gyr);
    assert!(r_q.summary.dn4000 > r_sf.summary.dn4000);
    assert!(r_q.summary.sfr_now_msun_yr < r_sf.summary.sfr_now_msun_yr);
}

// ============================================================================
// 18. CIGALE — UV-to-Radio Energy Balance, Dust/AGN Models & Physical Scaling
// ============================================================================

#[test]
fn toolkit_18_cigale_presets_energy_balance_and_scaling() {
    let all_presets = [
        CigalePreset::StarFormingSpiral,
        CigalePreset::UlirgStarburst,
        CigalePreset::Type1QuasarHost,
        CigalePreset::Type2ObscuredAgn,
        CigalePreset::HighzSmg,
    ];

    for preset in all_presets {
        let req = preset.default_request();
        let res = run_cigale_sed(&req);
        let s = &res.summary;

        assert_finite("l_stellar_int_lsun", s.l_stellar_int_lsun);
        assert_finite("l_stellar_att_lsun", s.l_stellar_att_lsun);
        assert_finite("l_abs_lsun", s.l_abs_lsun);
        assert_finite("l_dust_lsun", s.l_dust_lsun);
        assert_finite("energy_balance_rel_err", s.energy_balance_rel_err);
        assert_finite("l_radio_1p4ghz_w_hz", s.l_radio_1p4ghz_w_hz);
        assert_finite("luminosity_distance_mpc", s.luminosity_distance_mpc);

        assert!(s.l_stellar_int_lsun > 0.0);
        assert!(s.l_abs_lsun > 0.0);
        assert!(s.l_dust_lsun > 0.0);
        assert!(
            s.energy_balance_rel_err < 1e-3,
            "cigale preset {:?} violated energy balance: rel_err={}",
            preset,
            s.energy_balance_rel_err
        );
        assert_rel_close("cigale L_dust == L_abs", s.l_dust_lsun, s.l_abs_lsun, 1e-3);

        // Monotonic wavelength grid spanning 0.1 um to 1 m
        assert_eq!(res.sed.len(), req.num_points);
        assert_rel_close("lambda_min_um", res.sed.first().unwrap().lambda_rest_um, 0.1, 1e-6);
        assert_rel_close("lambda_max_um", res.sed.last().unwrap().lambda_rest_um, 1.0e6, 1e-3);
        for pair in res.sed.windows(2) {
            assert!(pair[1].lambda_rest_um > pair[0].lambda_rest_um);
            assert!(pair[0].nu_l_nu_total_lsun.is_finite() && pair[0].nu_l_nu_total_lsun >= 0.0);
        }

        // Dust mass populated iff Draine & Li 2014
        match req.dust_model {
            CigaleDustModel::DraineLi2014 => {
                let md = s.m_dust_msun.expect("dl2014 must report m_dust_msun");
                assert!(md > 0.0 && md.is_finite());
            }
            CigaleDustModel::Dale2014 => assert!(s.m_dust_msun.is_none()),
        }
        assert!(res.pcigale_ini.contains("sed_modules ="));
    }

    // Attenuation scaling: higher A_V -> larger L_abs and L_dust
    let mut low_av = CigalePreset::StarFormingSpiral.default_request();
    low_av.av_mag = 0.2;
    let mut high_av = low_av.clone();
    high_av.av_mag = 3.0;
    let r_low = run_cigale_sed(&low_av);
    let r_high = run_cigale_sed(&high_av);
    assert!(r_high.summary.l_abs_lsun > r_low.summary.l_abs_lsun);
    assert!(r_high.summary.l_dust_lsun > r_low.summary.l_dust_lsun);

    // AGN fraction scaling & Fritz2006 vs Skirtor2016
    let mut low_agn = CigalePreset::Type1QuasarHost.default_request();
    low_agn.frac_agn = 0.05;
    let mut high_agn = low_agn.clone();
    high_agn.frac_agn = 0.65;
    high_agn.agn_model = CigaleAgnModel::Fritz2006;
    let r_agn_lo = run_cigale_sed(&low_agn);
    let r_agn_hi = run_cigale_sed(&high_agn);
    assert!(r_agn_hi.summary.l_agn_bol_lsun > r_agn_lo.summary.l_agn_bol_lsun);
    assert!(r_agn_hi.pcigale_ini.contains("[[fritz2006]]"));

    // Cosmology scaling: higher redshift -> larger luminosity distance
    let mut z_lo = CigalePreset::StarFormingSpiral.default_request();
    z_lo.redshift = 0.1;
    let mut z_hi = z_lo.clone();
    z_hi.redshift = 2.0;
    assert!(
        run_cigale_sed(&z_hi).summary.luminosity_distance_mpc
            > run_cigale_sed(&z_lo).summary.luminosity_distance_mpc
    );
}

// ============================================================================
// 17. GALFIT / statmorph — 2D Sersic Recovery & Lotz+08 CAS/Gini-M20 Benchmark
// ============================================================================

#[test]
fn toolkit_17_galfit_sersic_recovery_and_statmorph_morphology() {
    let make_req = |preset: &str, max_iter: usize| -> GalfitToolkitRequest {
        serde_json::from_value(serde_json::json!({
            "preset": preset,
            "width": 48,
            "height": 48,
            "psf_fwhm_px": 2.0,
            "snr": 0.0,
            "max_iter": max_iter
        }))
        .expect("valid galfit request")
    };

    // 1. Exponential disk (n = 1.0) recovery and symmetric CAS bounds
    let disk = run_galfit_toolkit(&make_req("exp_disk_n1", 40)).expect("galfit exp_disk_n1");
    assert_rel_close("galfit exp_disk n", disk.fitted_model.sersic.n, 1.0, 0.08);
    assert!(disk.statmorph.asymmetry_a >= 0.0 && disk.statmorph.asymmetry_a < 1e-3);
    assert!(disk.statmorph.smoothness_s >= 0.0 && disk.statmorph.smoothness_s < 0.15);
    assert_finite("galfit disk gini", disk.statmorph.gini);
    assert_finite("galfit disk m20", disk.statmorph.m20);

    // 2. de Vaucouleurs elliptical (n = 4.0) has higher concentration than n = 1 disk
    let ellip = run_galfit_toolkit(&make_req("devaucouleurs_n4", 40)).expect("galfit devaucouleurs_n4");
    assert!(
        ellip.fitted_model.sersic.n > disk.fitted_model.sersic.n + 1.5,
        "de Vaucouleurs n={} should exceed disk n={}",
        ellip.fitted_model.sersic.n,
        disk.fitted_model.sersic.n
    );
    assert!(
        ellip.statmorph.concentration_c > disk.statmorph.concentration_c,
        "de Vaucouleurs C={} should exceed disk C={}",
        ellip.statmorph.concentration_c,
        disk.statmorph.concentration_c
    );

    // 3. Merger preset exhibits elevated asymmetry and merger classification
    let merger = run_galfit_toolkit(&make_req("merger_asymmetric", 35)).expect("galfit merger_asymmetric");
    assert!(
        merger.statmorph.asymmetry_a > disk.statmorph.asymmetry_a + 0.1,
        "merger A={} should exceed symmetric disk A={}",
        merger.statmorph.asymmetry_a,
        disk.statmorph.asymmetry_a
    );
    assert_eq!(
        classify_lotz08_morphology(3.2, 0.51, -2.2, false),
        "Early-Type (E/S0)"
    );
}

// ============================================================================
// 19. TRIDENT-YT — Multi-Code Light-Ray, Voigt Spectrum & Bandpass Gating
// ============================================================================

#[test]
fn toolkit_19_trident_yt_impact_scaling_and_bandpass_gating() {
    use cgs_core::trident_yt_toolkit::{run_trident_yt_toolkit, InstrumentLsf, TridentYtRequest};

    let req_inner = TridentYtRequest {
        impact_param_kpc: 25.0,
        redshift: 0.1,
        instrument: InstrumentLsf::CosG130M,
        ..TridentYtRequest::default()
    };
    let req_outer = TridentYtRequest {
        impact_param_kpc: 180.0,
        redshift: 0.1,
        instrument: InstrumentLsf::CosG130M,
        ..TridentYtRequest::default()
    };

    let inner = run_trident_yt_toolkit(&req_inner).expect("trident-yt inner sightline");
    let outer = run_trident_yt_toolkit(&req_outer).expect("trident-yt outer sightline");

    assert_finite("trident_yt inner ray_length_kpc", inner.ray_length_kpc);
    assert_finite("trident_yt inner b_over_r200", inner.b_over_r200);
    assert_eq!(inner.ray_samples.len(), 128);
    assert_eq!(inner.spectrum.velocity_kms.len(), 361);

    let hi_inner = inner.ion_summaries.iter().find(|i| i.ion == "H I").unwrap();
    let hi_outer = outer.ion_summaries.iter().find(|i| i.ion == "H I").unwrap();
    assert!(hi_inner.in_instrument_band, "z=0.1 H I must be in COS-G130M band");
    assert!(
        hi_inner.log_n_cm2 > hi_outer.log_n_cm2,
        "Inner CGM sightline (b=25 kpc, logN={}) must have higher H I column than outer (b=180 kpc, logN={})",
        hi_inner.log_n_cm2,
        hi_outer.log_n_cm2
    );
}

// ============================================================================
// 20. GALPY / GALA — MWPotential2014 Orbits, Jacobi Conservation & Staeckel Actions
// ============================================================================

#[test]
fn toolkit_20_galpy_gala_presets_conservation_and_staeckel_actions() {
    let presets = galpy_presets();
    assert_eq!(presets.len(), 5, "galpy-gala must expose all 5 presets");

    for preset in &presets {
        let mut req = preset.request.clone();
        if req.stream.enabled {
            req.stream.n_particles = req.stream.n_particles.min(40);
        }
        let res = run_galpy_toolkit(&req)
            .unwrap_or_else(|e| panic!("galpy preset '{}' failed: {e}", preset.id));

        assert_finite("v_circ_solar_kms", res.v_circ_solar_kms);
        assert!(
            (res.v_circ_solar_kms - 220.0).abs() < 25.0,
            "MWPotential2014 v_c(8 kpc) should be near 220 km/s, got {}",
            res.v_circ_solar_kms
        );
        assert_finite("j_r_kpc_kms", res.actions.j_r_kpc_kms);
        assert_finite("l_z_kpc_kms", res.actions.l_z_kpc_kms);
        assert_finite("j_z_kpc_kms", res.actions.j_z_kpc_kms);
        assert!(res.actions.j_r_kpc_kms >= 0.0);
        assert!(res.actions.j_z_kpc_kms >= 0.0);
        assert!(
            res.actions.r_apo_kpc >= res.actions.r_peri_kpc,
            "r_apo ({}) must be >= r_peri ({}) for {}",
            res.actions.r_apo_kpc,
            res.actions.r_peri_kpc,
            preset.id
        );
        assert!(
            res.actions.max_rel_jacobi_drift < 1e-2,
            "Jacobi integral drift too large for {}: {}",
            preset.id,
            res.actions.max_rel_jacobi_drift
        );
        assert!(res.run_galpy_gala_py.contains("STAECKEL_DELTA_KPC"));
        assert!(res.bibtex.contains("Bovy2015galpy"));
    }
}

// ============================================================================
// 21. SKIRT / RADMC-3D — 3D Dust Radiative Transfer Energy Balance & Exporters
// ============================================================================

#[test]
fn toolkit_21_skirt_3d_dust_rt_energy_balance_and_inclination_invariance() {
    use cgs_core::skirt_toolkit::{builtin_skirt_presets, run_skirt_toolkit, SkirtToolkitRequest};

    let presets = builtin_skirt_presets();
    assert!(presets.len() >= 5, "Expected >= 5 built-in SKIRT presets");

    for p in &presets {
        let res = run_skirt_toolkit(&SkirtToolkitRequest {
            preset: p.id.clone(),
            inclination_deg: p.inclination_deg,
            log10_mstar_msun: p.log10_mstar_msun,
            sfr_msun_yr: p.sfr_msun_yr,
            dust_to_metal_ratio: p.dust_to_metal_ratio,
            log10_mdust_msun: Some(p.log10_mdust_msun),
            scale_radius_kpc: p.scale_radius_kpc,
            dust_scale_height_kpc: p.dust_scale_height_kpc,
            stellar_scale_height_kpc: p.stellar_scale_height_kpc,
            dust_mix: p.dust_mix.clone(),
            dust_beta: p.dust_beta,
            redshift: p.redshift,
            alma_band_um: p.alma_band_um,
            map_size: 24,
            ..Default::default()
        });
        assert_finite("skirt t_dust_k", res.t_dust_k);
        assert_finite("skirt energy_balance_ratio", res.energy_balance_ratio);
        assert_finite("skirt alma_flux_mjy", res.alma_flux_mjy);
        assert_rel_close("skirt energy balance", res.energy_balance_ratio, 1.0, 1e-4);
        assert!(res.t_dust_k >= 14.0 && res.t_dust_k <= 75.0);
        assert_eq!(res.sed.len(), 80);
        assert_eq!(res.optical_map.len(), 24 * 24);
        assert!(res.skirt_ski_xml.contains("<skirt-simulation-hierarchy"));
        assert!(res.radmc3d_inp.contains("nphot ="));
        assert!(res.run_radmc3d_py.contains("image_optical.out"));
        assert!(res.run_radmc3d_py.contains("image_alma.out"));
    }

    // Inclination scaling: A_V(edge-on) > A_V(face-on), while intrinsic T_dust & sub-mm flux stay invariant.
    let face = run_skirt_toolkit(&SkirtToolkitRequest {
        inclination_deg: 0.0,
        map_size: 16,
        ..Default::default()
    });
    let edge = run_skirt_toolkit(&SkirtToolkitRequest {
        inclination_deg: 89.0,
        map_size: 16,
        ..Default::default()
    });
    assert!(edge.a_v_mag > face.a_v_mag);
    assert_rel_close("skirt T_dust inclination invariance", face.t_dust_k, edge.t_dust_k, 1e-9);
    assert_rel_close("skirt ALMA flux inclination invariance", face.alma_flux_mjy, edge.alma_flux_mjy, 1e-3);
}

// ============================================================================
// 22. AREPO / SUBLINK — Voronoi Cell Scaling, SMBH Quenching & MPB Assembly
// ============================================================================

#[test]
fn toolkit_22_arepo_sublink_voronoi_smbh_and_mpb_scaling() {
    use cgs_core::arepo_sublink_toolkit::{run_arepo_sublink_toolkit, ArepoSublinkPreset};

    let mw = run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng50MwAnalog.default_request())
        .expect("TNG50 MW analog");
    let ell = run_arepo_sublink_toolkit(
        &ArepoSublinkPreset::Tng100QuenchedElliptical.default_request(),
    )
    .expect("TNG100 quenched elliptical");
    let bcg = run_arepo_sublink_toolkit(&ArepoSublinkPreset::Tng300BcgCluster.default_request())
        .expect("TNG300 BCG cluster");

    for (label, res) in [("mw", &mw), ("ell", &ell), ("bcg", &bcg)] {
        assert_rel_close(&format!("{label} mass_fraction_sum"), res.summary.mass_fraction_sum, 1.0, 1e-9);
        assert_rel_close(&format!("{label} volume_fraction_sum"), res.summary.volume_fraction_sum, 1.0, 1e-9);
        assert!(res.summary.galilean_speedup_factor >= 1.0);
    }

    assert!(!mw.summary.is_quenched, "MW analog must be star-forming");
    assert!(ell.summary.is_quenched, "TNG100 elliptical must be quenched");
    assert!(bcg.summary.is_quenched, "TNG300 BCG must be quenched");
    assert!(bcg.summary.quenching_redshift.is_some());
    assert!(mw.summary.f_exsitu_final < ell.summary.f_exsitu_final);
    assert!(ell.summary.f_exsitu_final < bcg.summary.f_exsitu_final);
    assert!(bcg.param_arepo_txt.contains("205000.0"));
}

// ============================================================================
// 23. SWIFT / SWIFTSIMIO — Halo Baryon Conservation, Virial Scaling & Exports
// ============================================================================

#[test]
fn toolkit_23_swift_baryon_conservation_scaling_and_exports() {
    for preset in [
        SwiftPresetId::EagleXl,
        SwiftPresetId::Colibre,
        SwiftPresetId::FlamingoL1M8,
        SwiftPresetId::FlamingoL2p8M9,
        SwiftPresetId::FlamingoJetFgasM8,
    ] {
        let req = SwiftToolkitRequest::from_preset(preset);
        let res = run_swift_toolkit(&req)
            .unwrap_or_else(|e| panic!("swift preset '{preset:?}' failed: {e}"));
        assert_eq!(res.engine_mode, "analytical_preview");
        assert_finite("r500c_kpc", res.kpi.r500c_kpc);
        assert_finite("t500c_kev", res.kpi.t500c_kev);
        assert!(res.kpi.target_f_baryon_500c <= COSMIC_F_BARYON + 1e-12);
        assert_rel_close(
            "f_gas + f_star == f_baryon",
            res.kpi.target_f_gas_500c + res.kpi.target_f_star_500c,
            res.kpi.target_f_baryon_500c,
            1e-9,
        );
        let grid_sum: f64 = res.phase_diagram.mass_fraction_grid.iter().sum();
        assert_rel_close("phase_diagram sum", grid_sum, 1.0, 1e-9);
        assert!(res.kpi.n_gas_particles_r500c > 0.0);
        assert!(res.kpi.box_volume_cmpc3 > 0.0);
        assert!(res.run_swiftsimio_py.contains("import swiftsimio as sw"));
        assert!(res.swift_params_yml.contains("SimulationBox:"));
        assert!(res.bibtex.contains("Schaller2024SWIFT"));
    }

    // Virial scaling: increasing M500c by 1 dex increases R500c by 10^(1/3) and T500c by 10^(2/3)
    let mut base = SwiftToolkitRequest::from_preset(SwiftPresetId::FlamingoL1M8);
    base.log_m500c_msun = 13.5;
    let r_low = run_swift_toolkit(&base).unwrap();
    base.log_m500c_msun = 14.5;
    let r_high = run_swift_toolkit(&base).unwrap();
    assert_rel_close(
        "R500c M^(1/3) scaling",
        r_high.kpi.r500c_kpc / r_low.kpi.r500c_kpc,
        10.0_f64.cbrt(),
        1e-9,
    );
    assert_rel_close(
        "T500c M^(2/3) scaling",
        r_high.kpi.t500c_kev / r_low.kpi.t500c_kev,
        10.0_f64.powf(2.0 / 3.0),
        1e-9,
    );
}

// ============================================================================
// 24. CAMB / CLASS — Boltzmann Cosmology, Neutrino Suppression & CPL Growth
// ============================================================================

#[test]
fn toolkit_24_camb_class_presets_neutrino_and_cpl_scaling() {
    use cgs_core::camb_class_toolkit::{
        run_camb_class_toolkit, BoltzmannCodeTarget, CambClassPreset,
    };

    for preset in CambClassPreset::all() {
        let req = preset.default_request();
        let res = run_camb_class_toolkit(&req)
            .unwrap_or_else(|e| panic!("camb-class preset '{}' failed: {e}", preset.id()));
        assert_finite("camb-class r_d_mpc", res.derived.r_d_mpc);
        assert_finite("camb-class theta_star_100", res.derived.theta_star_100);
        assert_finite("camb-class sigma_8_z0", res.derived.sigma_8_z0);
        assert_finite("camb-class s_8", res.derived.s_8);
        assert!(res.derived.r_d_mpc > 130.0 && res.derived.r_d_mpc < 165.0);
        assert!(res.derived.theta_star_100 > 0.95 && res.derived.theta_star_100 < 1.15);
        assert!(res.derived.sigma_8_z0 > 0.5 && res.derived.sigma_8_z0 < 1.2);
        assert!(!res.cmb.is_empty() && !res.matter_pk.is_empty());
        assert!(res.run_camb_class_py.contains("\"z_max_pk\""));
        assert!(!res.run_camb_class_py.contains("\"z_pk\": PARAMS[\"z_pk\"]"));
        if req.code_target == BoltzmannCodeTarget::Class {
            assert!(res.params_ini.contains("omega_b ="));
        } else {
            assert!(res.params_ini.contains("hubble ="));
        }
    }

    // Planck18 LambdaCDM anchor check
    let planck = run_camb_class_toolkit(&CambClassPreset::Planck18Lcdm.default_request())
        .expect("planck18");
    assert_rel_close("Planck18 r_d_mpc", planck.derived.r_d_mpc, 147.1, 0.03);
    assert_rel_close("Planck18 100*theta_*", planck.derived.theta_star_100, 1.0411, 0.02);

    // Massive neutrino suppression: 0.30 eV suppresses small-scale P(k) and sigma_8 relative to 0.06 eV
    let mnu03 = run_camb_class_toolkit(&CambClassPreset::MassiveNeutrinos03ev.default_request())
        .expect("mnu 0.3 eV");
    assert!(
        mnu03.derived.sigma_8_z0 < planck.derived.sigma_8_z0,
        "0.30 eV neutrinos must suppress sigma_8"
    );
    assert!(
        mnu03.derived.max_nu_suppression_pct > planck.derived.max_nu_suppression_pct,
        "0.30 eV neutrinos must have larger P(k) suppression"
    );

    // Tensor B-mode scaling: r = 0.03 must boost low-ell BB relative to r = 0
    let bicep = run_camb_class_toolkit(&CambClassPreset::InflationR003Bicep.default_request())
        .expect("bicep r=0.03");
    let bb_bicep_80 = bicep.cmb.iter().find(|s| s.ell >= 80).unwrap().d_bb_uk2;
    let bb_planck_80 = planck.cmb.iter().find(|s| s.ell >= 80).unwrap().d_bb_uk2;
    assert!(
        bb_bicep_80 > bb_planck_80 * 1.5,
        "r=0.03 must boost ell~80 B-modes: {bb_bicep_80} vs {bb_planck_80}"
    );
}

// ============================================================================
// 25. ROCKSTAR — 6D Phase-Space FOF, Virial Scaling & Comoving Config
// ============================================================================

#[test]
fn toolkit_25_rockstar_presets_virial_comoving_and_mass_scaling() {
    use cgs_core::rockstar_toolkit::{
        generate_rockstar_cfg, rockstar_presets, run_rockstar_toolkit, RockstarToolkitRequest,
    };

    let presets = rockstar_presets();
    assert_eq!(presets.len(), 5, "rockstar must expose all 5 presets");

    for preset in &presets {
        let mut req = preset.params.clone();
        req.n_particles = req.n_particles.min(800);
        let res = run_rockstar_toolkit(&req);
        assert_finite("rockstar host m_vir_msun", res.host_halo.m_vir_msun);
        assert_finite("rockstar host r_vir_kpc", res.host_halo.r_vir_kpc);
        assert_finite("rockstar host v_max_kms", res.host_halo.v_max_kms);
        assert_finite("rockstar shmf_slope_alpha", res.shmf_slope_alpha);
        assert!(res.host_halo.m_vir_msun >= res.host_halo.m_200c_msun);
        assert!(res.host_halo.m_200c_msun >= res.host_halo.m_500c_msun);
        assert!(res.host_halo.r_vir_kpc >= res.host_halo.r_200c_kpc);
        assert!(res.host_halo.r_200c_kpc >= res.host_halo.r_500c_kpc);
        assert!(res.mah_track.len() == req.mah_snapshots);
    }

    // Virial scaling: +1.0 dex in host mass -> 10^(1/3) in R_vir and V_max
    let low_req = RockstarToolkitRequest {
        log_host_mass: 11.5,
        n_particles: 900,
        ..RockstarToolkitRequest::default()
    };
    let high_req = RockstarToolkitRequest {
        log_host_mass: 12.5,
        n_particles: 900,
        ..RockstarToolkitRequest::default()
    };
    let r_low = run_rockstar_toolkit(&low_req);
    let r_high = run_rockstar_toolkit(&high_req);
    let expected_scale = 10.0_f64.cbrt();
    assert_rel_close(
        "rockstar R_vir ~ M^(1/3)",
        r_high.host_halo.r_vir_kpc / r_low.host_halo.r_vir_kpc,
        expected_scale,
        0.12,
    );
    assert_rel_close(
        "rockstar V_max ~ M^(1/3)",
        r_high.host_halo.v_max_kms / r_low.host_halo.v_max_kms,
        expected_scale,
        0.12,
    );

    // Comoving (1+z) scaling in rockstar.cfg
    let cfg_z0 = generate_rockstar_cfg(&low_req, &r_low.host_halo);
    let mut z2_req = low_req;
    z2_req.redshift = 2.0;
    let cfg_z2 = generate_rockstar_cfg(&z2_req, &r_low.host_halo);
    let fres = |cfg: &str| -> f64 {
        cfg.lines()
            .find_map(|ln| ln.trim().strip_prefix("FORCE_RES")?.trim().strip_prefix('=')?.trim().parse::<f64>().ok())
            .expect("FORCE_RES")
    };
    assert_rel_close("rockstar FORCE_RES comoving (1+z)", fres(&cfg_z2) / fres(&cfg_z0), 3.0, 0.02);
}

// ============================================================================
// 26. ATHENA / PLUTO — MHD/Hydro Conservation, Riemann Parity & Sedov Scaling
// ============================================================================

#[test]
fn toolkit_26_athena_conservation_and_resolution_scaling() {
    let mut req_lo = AthenaRunRequest::from_preset(AthenaProblemPreset::SodShockTube);
    req_lo.nx = 64;
    let res_lo = run_athena_studio(&req_lo).expect("athena sod nx=64");
    assert_finite("athena mass_rel_error", res_lo.diagnostics.mass_rel_error);
    assert_finite("athena energy_rel_error", res_lo.diagnostics.energy_rel_error);
    assert!(res_lo.diagnostics.mass_rel_error < 1e-4);
    assert!(res_lo.diagnostics.energy_rel_error < 1e-4);
    assert!(res_lo.diagnostics.peak_mach > 0.0 && res_lo.diagnostics.peak_mach.is_finite());

    let mut req_hi = req_lo.clone();
    req_hi.nx = 128;
    let res_hi = run_athena_studio(&req_hi).expect("athena sod nx=128");
    assert_eq!(res_hi.profile_1d.len(), 128);
    assert!(res_hi.diagnostics.energy_rel_error < 1e-4);

    let brio = run_athena_studio(&AthenaRunRequest::from_preset(AthenaProblemPreset::BrioWuMhd))
        .expect("athena brio-wu");
    assert!(brio.diagnostics.magnetic_energy > 0.0);
    assert!(brio.diagnostics.mass_rel_error < 1e-4);

    // Exact Riemann plateau parity on 1D Sod Shock Tube (gamma = 1.4, t = 0.20)
    let mut sod_req = AthenaRunRequest::from_preset(AthenaProblemPreset::SodShockTube);
    sod_req.nx = 400;
    sod_req.riemann_solver = RiemannSolverKind::Hlld;
    sod_req.slope_limiter = SlopeLimiterKind::Mc;
    let sod = run_athena_studio(&sod_req).expect("Sod shock tube benchmark should succeed");
    assert!(sod.diagnostics.reached_t_end);
    assert!(sod.diagnostics.mass_rel_error < 1e-10);
    assert!(sod.diagnostics.energy_rel_error < 1e-10);
    assert!(sod.diagnostics.momentum_x_abs_error < 1e-10);

    let left_star: Vec<_> = sod
        .profile_1d
        .iter()
        .filter(|s| (0.54..=0.63).contains(&s.x))
        .collect();
    let right_star: Vec<_> = sod
        .profile_1d
        .iter()
        .filter(|s| (0.73..=0.80).contains(&s.x))
        .collect();
    assert!(!left_star.is_empty() && !right_star.is_empty());

    let mean = |xs: &[&cgs_core::athena_toolkit::Profile1DSample], f: fn(&cgs_core::athena_toolkit::Profile1DSample) -> f64| {
        xs.iter().map(|s| f(s)).sum::<f64>() / (xs.len() as f64)
    };
    assert_rel_close("Sod rho_*L", mean(&left_star, |s| s.rho), 0.42632, 0.03);
    assert_rel_close("Sod p_*L", mean(&left_star, |s| s.pressure), 0.30313, 0.03);
    assert_rel_close("Sod u_*L", mean(&left_star, |s| s.vx), 0.92745, 0.03);
    assert_rel_close("Sod rho_*R", mean(&right_star, |s| s.rho), 0.26557, 0.03);
    assert_rel_close("Sod p_*R", mean(&right_star, |s| s.pressure), 0.30313, 0.03);
    assert_rel_close("Sod u_*R", mean(&right_star, |s| s.vx), 0.92745, 0.03);

    // 2D Sedov-Taylor blast energy scaling
    let mut sedov_lo = AthenaRunRequest::from_preset(AthenaProblemPreset::SedovTaylorBlast);
    sedov_lo.nx = 32;
    sedov_lo.ny = 32;
    sedov_lo.t_end = 0.05;
    sedov_lo.perturbation = 0.5;
    let mut sedov_hi = sedov_lo.clone();
    sedov_hi.perturbation = 2.0;

    let r_lo = run_athena_studio(&sedov_lo).expect("Sedov low energy should succeed");
    let r_hi = run_athena_studio(&sedov_hi).expect("Sedov high energy should succeed");
    assert!(r_lo.diagnostics.reached_t_end);
    assert!(r_hi.diagnostics.reached_t_end);
    assert!(r_lo.diagnostics.energy_rel_error < 1e-10);
    assert!(r_hi.diagnostics.energy_rel_error < 1e-10);
    assert!(
        r_hi.diagnostics.final_total_energy > r_lo.diagnostics.final_total_energy + 1.4,
        "Higher blast energy must deposit higher total energy"
    );
    assert!(
        r_hi.diagnostics.kinetic_energy > r_lo.diagnostics.kinetic_energy * 2.5,
        "Higher blast energy must drive stronger blast kinetic energy"
    );
}

// ============================================================================
// 27. BAGPIPES — SFH Stellar Mass Conservation & Redshift Scaling
// ============================================================================

#[test]
fn toolkit_27_bagpipes_mass_conservation_and_cosmology_scaling() {
    use cgs_core::bagpipes_toolkit::{run_bagpipes_studio, BagpipesRunRequest};

    let mut req_z05 = BagpipesRunRequest::preset("star_forming_z2");
    req_z05.redshift = 0.5;
    let res_z05 = run_bagpipes_studio(&req_z05);
    assert!(res_z05.summary.log10_mstar_msun < res_z05.summary.log10_mass_formed_msun);
    assert!(res_z05.summary.return_fraction > 0.0 && res_z05.summary.return_fraction < 1.0);
    assert_finite("bagpipes dl_mpc", res_z05.summary.luminosity_distance_mpc);

    let mut req_z2 = req_z05.clone();
    req_z2.redshift = 2.0;
    let res_z2 = run_bagpipes_studio(&req_z2);
    assert!(res_z2.summary.luminosity_distance_mpc > res_z05.summary.luminosity_distance_mpc);
    assert!(res_z2.summary.cosmic_age_gyr < res_z05.summary.cosmic_age_gyr);
}

// ============================================================================
// 28. CLOUDY — Ionization Parameter & Metallicity Cooling Scaling
// ============================================================================

#[test]
fn toolkit_28_cloudy_ionization_parameter_and_cooling_scaling() {
    use cgs_core::cloudy_toolkit::{run_cloudy_toolkit, CloudyToolkitRequest};

    let req_dense = CloudyToolkitRequest {
        log_nh: -1.0,
        log_z_sun: -2.0,
        log_t_eval: 5.0,
        ..Default::default()
    };
    let res_dense = run_cloudy_toolkit(&req_dense);

    let mut req_diffuse = req_dense.clone();
    req_diffuse.log_nh = -3.0;
    let res_diffuse = run_cloudy_toolkit(&req_diffuse);
    // U = phi / (n_H * c) -> lowering n_H by 2 dex increases log U by 2 dex
    assert_rel_close(
        "cloudy log U inverse n_H scaling",
        res_diffuse.log_u_effective - res_dense.log_u_effective,
        2.0,
        1e-3,
    );

    let mut req_metal = req_dense.clone();
    req_metal.log_z_sun = 0.3;
    let res_metal = run_cloudy_toolkit(&req_metal);
    assert_finite("cloudy t_cool_myr", res_metal.t_cool_myr);
    assert!(res_metal.t_cool_myr < res_dense.t_cool_myr);
}

// ============================================================================
// 29. COLOSSUS — Flatness, HMF sigma8 Sensitivity & c-M Relation
// ============================================================================

#[test]
fn toolkit_29_colossus_flatness_hmf_and_concentration_scaling() {
    use cgs_core::colossus_toolkit::{
        c200c_diemer19, c200c_dutton14, f_sigma_tinker08, run_colossus_toolkit,
        ColossusToolkitRequest,
    };

    let req_z0 = ColossusToolkitRequest {
        redshift: 0.0,
        ..Default::default()
    };
    let res_z0 = run_colossus_toolkit(&req_z0).expect("colossus z=0");
    assert_rel_close(
        "colossus flat omega_m + omega_lambda",
        res_z0.omega_m + res_z0.omega_lambda,
        1.0,
        1e-4,
    );

    let mut req_z2 = req_z0.clone();
    req_z2.redshift = 2.0;
    let res_z2 = run_colossus_toolkit(&req_z2).expect("colossus z=2");
    assert!(res_z2.growth_factor_d < res_z0.growth_factor_d);

    let f_lo = f_sigma_tinker08(0.6, 200.0, 0.0);
    let f_hi = f_sigma_tinker08(1.2, 200.0, 0.0);
    assert!(f_lo.is_finite() && f_hi.is_finite() && f_hi > f_lo);

    let c_dwarf = c200c_dutton14(1e11, 0.0);
    let c_cluster = c200c_dutton14(1e15, 0.0);
    assert!(c_dwarf > c_cluster);
    let c_dj19 = c200c_diemer19(0.8, -2.2, 1.0);
    assert!(c_dj19.is_finite() && c_dj19 > 2.0);
}

// ============================================================================
// 30. EAZY + SEXTRACTOR — P(z) Normalization & Source Detection Thresholding
// ============================================================================

#[test]
fn toolkit_30_eazy_sextractor_pz_normalization_and_threshold_scaling() {
    use cgs_core::eazy_sextractor_toolkit::{
        run_eazy_sextractor_toolkit, EazySextractorRequest, SextractorRequest,
    };

    let req_lo = EazySextractorRequest {
        sextractor: SextractorRequest {
            detect_thresh: 2.0,
            ..Default::default()
        },
        ..Default::default()
    };
    let res_lo = run_eazy_sextractor_toolkit(&req_lo);
    assert_rel_close("eazy pz_integral", res_lo.eazy.pz_integral, 1.0, 0.05);
    assert!(res_lo.eazy.z_16 <= res_lo.eazy.z_med && res_lo.eazy.z_med <= res_lo.eazy.z_84);
    assert!(res_lo.sextractor.n_detected > 0);

    let mut req_hi = req_lo.clone();
    req_hi.sextractor.detect_thresh = 10.0;
    let res_hi = run_eazy_sextractor_toolkit(&req_hi);
    assert!(res_hi.sextractor.n_detected <= res_lo.sextractor.n_detected);
}

// ============================================================================
// 31. EMCEE / DYNESTY — MCMC Convergence, Sample Scaling & Nested Evidence
// ============================================================================

#[test]
fn toolkit_31_emcee_dynesty_convergence_and_sample_scaling() {
    use cgs_core::emcee_dynesty_toolkit::{run_emcee_dynesty_toolkit, EmceeDynestyPreset};

    let mut req_short = EmceeDynestyPreset::ExoplanetRv.default_request();
    req_short.n_walkers = 24;
    req_short.n_steps = 180;
    let res_short = run_emcee_dynesty_toolkit(&req_short).expect("emcee_dynesty short");
    assert!(res_short.summary.mcmc_acceptance_fraction > 0.05 && res_short.summary.mcmc_acceptance_fraction < 0.95);
    assert_finite("mcmc_max_r_hat", res_short.summary.mcmc_max_r_hat);
    assert_finite("nested_log_z", res_short.summary.nested_log_z);

    req_short.n_steps = 360;
    let res_long = run_emcee_dynesty_toolkit(&req_short).expect("emcee_dynesty long");
    assert!(res_long.summary.mcmc_total_samples > res_short.summary.mcmc_total_samples);
    assert!(res_long.summary.mcmc_max_r_hat < 1.25);
}

// ============================================================================
// 32. ENZO / GRACKLE — Free-Fall Scaling & Metal Cooling Enhancement
// ============================================================================

#[test]
fn toolkit_32_enzo_grackle_free_fall_and_metallicity_cooling() {
    use cgs_core::enzo_grackle_toolkit::{run_enzo_grackle_toolkit, EnzoGrackleRequest};

    let req_prim = EnzoGrackleRequest {
        log10_nh_cm3: 0.0,
        temperature_k: 1.0e5,
        log10_z_solar: -6.0,
        metal_cooling: false,
        ..Default::default()
    };
    let res_prim = run_enzo_grackle_toolkit(&req_prim).expect("grackle primordial");

    // +2 dex in density -> t_ff drops by 10x (t_ff ~ n_H^-1/2)
    let mut req_dense = req_prim.clone();
    req_dense.log10_nh_cm3 = 2.0;
    let res_dense = run_enzo_grackle_toolkit(&req_dense).expect("grackle dense");
    assert_rel_close(
        "grackle t_ff ~ n_H^(-1/2)",
        res_prim.summary.reference_t_ff_myr / res_dense.summary.reference_t_ff_myr,
        10.0,
        0.02,
    );
    assert!(res_dense.summary.reference_jeans_mass_msun < res_prim.summary.reference_jeans_mass_msun);

    let mut req_metal = req_prim.clone();
    req_metal.log10_z_solar = 0.0;
    req_metal.metal_cooling = true;
    let res_metal = run_enzo_grackle_toolkit(&req_metal).expect("grackle metal");
    assert!(res_metal.summary.reference_lambda_total > res_prim.summary.reference_lambda_total);
    assert!(res_metal.summary.reference_t_cool_myr < res_prim.summary.reference_t_cool_myr);

    // Preset 9-species H conservation, LW suppression, Jeans scaling & AMR resolution
    use cgs_core::enzo_grackle_toolkit::{
        jeans_mass_and_length, solve_primordial_9species, EnzoGracklePreset,
    };
    for preset in [
        EnzoGracklePreset::Pop3Minihalo,
        EnzoGracklePreset::DcbhLwHalo,
        EnzoGracklePreset::FirstGalaxyEnriched,
        EnzoGracklePreset::CgmMilkyWayAmr,
        EnzoGracklePreset::ClusterCoolCore,
    ] {
        let p_req = preset.default_request();
        let p_res = run_enzo_grackle_toolkit(&p_req)
            .unwrap_or_else(|e| panic!("enzo-grackle preset '{}' failed: {e}", preset.id()));
        assert_finite("reference_mu", p_res.summary.reference_mu);
        assert_finite("reference_t_cool_myr", p_res.summary.reference_t_cool_myr);
        assert_finite("collapse_t_min_k", p_res.summary.collapse_t_min_k);
        assert!(p_res.summary.reference_mu >= 0.55 && p_res.summary.reference_mu <= 2.40);
        assert!(p_res.summary.finest_dx_physical_pc > 0.0);
        assert!(p_res.enzo_param.contains("LWbackground_intensity"));
        assert!(p_res.run_grackle_py.contains("chem.H2_self_shielding = 3"));
        assert!(p_res.bibtex.contains("Bryan2014ApJS..211...19B"));

        let sp = &p_res.species_at_ref;
        let h_sum = sp.x_hi + sp.x_hii + sp.x_hm + 2.0 * sp.x_h2 + 2.0 * sp.x_h2p;
        assert_rel_close("enzo H conservation", h_sum, 1.0, 1e-9);
        assert_eq!(p_res.amr_levels.len(), p_req.max_amr_level as usize + 1);
        for pair in p_res.amr_levels.windows(2) {
            assert_rel_close(
                "enzo AMR dx factor of 2",
                pair[0].dx_physical_pc / pair[1].dx_physical_pc,
                2.0,
                1e-9,
            );
        }
    }

    let pop3 = run_enzo_grackle_toolkit(&EnzoGracklePreset::Pop3Minihalo.default_request()).unwrap();
    let dcbh = run_enzo_grackle_toolkit(&EnzoGracklePreset::DcbhLwHalo.default_request()).unwrap();
    assert!(pop3.summary.collapse_t_min_k < 500.0);
    assert!(dcbh.summary.collapse_t_min_k > 4000.0);

    let (mj_1, lj_1) = jeans_mass_and_length(1000.0, 1.0e3, 1.22);
    let (mj_4t, lj_4t) = jeans_mass_and_length(4000.0, 1.0e3, 1.22);
    assert_rel_close("Jeans length T^(1/2) scaling", lj_4t / lj_1, 2.0, 1e-9);
    assert_rel_close("Jeans mass T^(3/2) scaling", mj_4t / mj_1, 8.0, 1e-9);

    let sp = solve_primordial_9species(1000.0, 1.0e3, 20.0, 0.0, false, 2);
    assert!(sp.x_h2 > 1.0e-5);
}

// ============================================================================
// 33. GIZMO / FIRE-2 — Bursty SFH Conservation, Muratov+15 Loading, KS & Virial Scaling
// ============================================================================

#[test]
fn toolkit_33_gizmo_fire_virial_ks_and_loading_scaling() {
    use cgs_core::gizmo_fire_toolkit::evaluate_ks_point;

    let presets = gizmo_fire_presets();
    assert_eq!(presets.len(), 5, "gizmo-fire must expose all 5 presets");

    let mut eta_m_by_id = BTreeMap::new();
    for preset in &presets {
        let res = run_gizmo_fire_toolkit(&GizmoFireRequest {
            preset: Some(preset.id.to_string()),
            ..Default::default()
        })
        .unwrap_or_else(|e| panic!("gizmo-fire preset '{}' failed: {e}", preset.id));

        assert_eq!(res.toolkit_id, "gizmo-fire");
        assert_eq!(res.engine_mode, "analytical_preview");
        assert!(!res.upstream_executed);
        assert_finite("r_vir_kpc", res.summary.r_vir_kpc);
        assert_finite("v_vir_kms", res.summary.v_vir_kms);
        assert_finite("eta_m_025rvir", res.summary.eta_m_025rvir);
        assert_finite("eta_e_025rvir", res.summary.eta_e_025rvir);
        assert_finite("eta_z_025rvir", res.summary.eta_z_025rvir);
        assert_finite("t_dep_gyr", res.summary.t_dep_gyr);

        // Energy and metal loading conservation bounds: (0, 1]
        assert!(res.summary.eta_e_025rvir > 0.0 && res.summary.eta_e_025rvir <= 1.0);
        assert!(res.summary.eta_z_025rvir > 0.0 && res.summary.eta_z_025rvir <= 1.0);

        // Exact SFH discrete mass conservation: sum(SFR_10 * dt) == stellar_mass_formed_msun
        let dt_yr = (res.config.sfh_window_gyr / (res.sfh_timeline.len() as f64)) * 1.0e9;
        let m_int: f64 = res.sfh_timeline.iter().map(|p| p.sfr_10myr_msun_yr * dt_yr).sum();
        assert_rel_close(
            "sfh_stellar_mass_conservation",
            m_int,
            res.summary.stellar_mass_formed_msun,
            1e-10,
        );

        // Exact KS unit identity: t_dep [Gyr] == 1e-3 * Sigma_gas / Sigma_SFR
        assert_rel_close(
            "ks_depletion_time_identity",
            res.summary.t_dep_gyr,
            1.0e-3 * res.config.sigma_gas_msun_pc2 / res.summary.sigma_sfr_msun_yr_kpc2,
            1e-10,
        );

        // Multiphase velocity ordering across CGM radial profile
        for pt in &res.radial_profile {
            assert!(pt.v_out_hot_kms >= pt.v_out_warm_kms);
            assert!(pt.v_out_warm_kms >= pt.v_out_cool_kms);
        }

        assert!(res.run_gizmo_analysis_py.contains("gizmo.io.Read.read_snapshots"));
        assert!(res.run_fire_studio_py.contains("GasStudio("));
        assert!(res.bibtex.contains("Hopkins2015GIZMO"));
        eta_m_by_id.insert(preset.id, res.summary.eta_m_025rvir);
    }

    // Muratov+15 scaling across z=0 presets: isolated dwarf m10q > bright dwarf m11q > Latte MW m12i
    assert!(eta_m_by_id["m10q_isolated_dwarf"] > eta_m_by_id["m11q_dwarf_starburst"]);
    assert!(eta_m_by_id["m11q_dwarf_starburst"] > eta_m_by_id["m12i_latte_mw"]);

    // Fixed (z=0, Z=1, boost=1, cr=false) monotonic Muratov+15 mass-loading scaling with v_circ
    let (eta_40, _, _) = compute_fire2_loading_factors(40.0, 0.0, 1.0, 1.0, false);
    let (eta_120, _, _) = compute_fire2_loading_factors(120.0, 0.0, 1.0, 1.0, false);
    let (eta_220, _, _) = compute_fire2_loading_factors(220.0, 0.0, 1.0, 1.0, false);
    let (eta_320, _, _) = compute_fire2_loading_factors(320.0, 0.0, 1.0, 1.0, false);
    assert!(eta_40 > eta_120 && eta_120 > eta_220 && eta_220 > eta_320);

    // Virial scaling M^(1/3), feedback boost & KS surface-density monotonicity
    let req_lo = GizmoFireRequest {
        log_mvir_msun: Some(11.0),
        feedback_boost: Some(1.0),
        ..GizmoFireRequest::default()
    };
    let req_hi = GizmoFireRequest {
        log_mvir_msun: Some(12.0),
        feedback_boost: Some(1.0),
        ..GizmoFireRequest::default()
    };
    let req_boost = GizmoFireRequest {
        log_mvir_msun: Some(11.0),
        feedback_boost: Some(2.0),
        ..GizmoFireRequest::default()
    };
    let r_lo = run_gizmo_fire_toolkit(&req_lo).expect("gizmo_fire lo");
    let r_hi = run_gizmo_fire_toolkit(&req_hi).expect("gizmo_fire hi");
    let r_boost = run_gizmo_fire_toolkit(&req_boost).expect("gizmo_fire boost");
    let expected = 10.0_f64.cbrt();
    assert_rel_close("gizmo r_vir ~ M^(1/3)", r_hi.summary.r_vir_kpc / r_lo.summary.r_vir_kpc, expected, 0.02);
    assert_rel_close("gizmo v_vir ~ M^(1/3)", r_hi.summary.v_vir_kms / r_lo.summary.v_vir_kms, expected, 0.02);
    assert!(r_boost.summary.eta_m_025rvir > r_lo.summary.eta_m_025rvir);

    let ks_lo = evaluate_ks_point(10.0, 0.2, 1.0, 1.0);
    let ks_hi = evaluate_ks_point(100.0, 0.2, 1.0, 1.0);
    assert!(ks_hi.sigma_sfr_fire_msun_yr_kpc2 > ks_lo.sigma_sfr_fire_msun_yr_kpc2);
}

// ============================================================================
// 34. HALOTOOLS — Zheng+07 HOD Conservation & NFW Fourier Profile
// ============================================================================

#[test]
fn toolkit_34_halotools_hod_conservation_and_nfw_fourier_limit() {
    use cgs_core::halotools_toolkit::{
        halotools_preset_request, nfw_fourier_u, run_halotools_toolkit, zheng07_n_cen,
        HaloModelFamily, HalotoolsRequest, HodSurveyPreset,
    };

    let req = HalotoolsRequest::default();
    let res = run_halotools_toolkit(&req).expect("halotools default");
    assert_rel_close(
        "halotools n_gal == n_cen + n_sat",
        res.summary.n_gal_h3_mpc3,
        res.summary.n_cen_h3_mpc3 + res.summary.n_sat_h3_mpc3,
        1e-6,
    );
    assert!(res.summary.f_sat >= 0.0 && res.summary.f_sat <= 1.0);
    assert_rel_close(
        "halotools f_sat == n_sat / n_gal",
        res.summary.f_sat,
        res.summary.n_sat_h3_mpc3 / res.summary.n_gal_h3_mpc3,
        1e-6,
    );

    assert!(zheng07_n_cen(10.0, 12.0, 0.3) < zheng07_n_cen(14.0, 12.0, 0.3));
    assert_rel_close("nfw_fourier_u(k->0) == 1", nfw_fourier_u(1e-4, 0.2, 8.0), 1.0, 1e-3);

    for preset in HodSurveyPreset::ALL {
        let p_req = halotools_preset_request(preset);
        let p_res = run_halotools_toolkit(&p_req)
            .unwrap_or_else(|e| panic!("halotools preset '{preset:?}' failed: {e}"));

        assert_finite("n_gal_h3_mpc3", p_res.summary.n_gal_h3_mpc3);
        assert_finite("b_gal", p_res.summary.b_gal);
        assert_finite("f_sat", p_res.summary.f_sat);
        assert_finite("r0_mpc_h", p_res.summary.r0_mpc_h);
        assert_finite("k_cross_h_mpc", p_res.summary.k_cross_h_mpc);
        assert!(p_res.summary.n_gal_h3_mpc3 > 0.0);
        assert!((0.0..=1.0).contains(&p_res.summary.f_sat));
        assert!(p_res.summary.b_gal > 0.5);
        assert_rel_close(
            "halotools n_cen + n_sat == n_gal",
            p_res.summary.n_cen_h3_mpc3 + p_res.summary.n_sat_h3_mpc3,
            p_res.summary.n_gal_h3_mpc3,
            1e-9,
        );
        assert!(!p_res.hod_curve.is_empty());
        assert!(!p_res.power_spectrum.is_empty());
        assert!(!p_res.projected_corr.is_empty());
        assert!(p_res.run_halotools_py.contains("TracerHaloModel"));
        assert!(p_res.bibtex.contains("Hearin2017Halotools"));
    }

    // Higher sigma_8 increases linear growth / power amplitude
    let mut req_lo = halotools_preset_request(HodSurveyPreset::BossCmass);
    req_lo.sigma_8 = 0.72;
    let mut req_hi = req_lo.clone();
    req_hi.sigma_8 = 0.90;
    let r_lo = run_halotools_toolkit(&req_lo).expect("halotools low sigma8");
    let r_hi = run_halotools_toolkit(&req_hi).expect("halotools high sigma8");
    assert!(r_hi.power_spectrum[0].p_lin > r_lo.power_spectrum[0].p_lin);

    // Higher sat_conc_ratio concentrates satellites, boosting 1-halo P_gg(k) at high k (k ~ 10 h/Mpc)
    let mut req_c_lo = halotools_preset_request(HodSurveyPreset::SdssMr21);
    req_c_lo.sat_conc_ratio = 0.5;
    let mut req_c_hi = req_c_lo.clone();
    req_c_hi.sat_conc_ratio = 2.0;
    let r_c_lo = run_halotools_toolkit(&req_c_lo).expect("halotools low sat_conc_ratio");
    let r_c_hi = run_halotools_toolkit(&req_c_hi).expect("halotools high sat_conc_ratio");
    let p1h_lo = r_c_lo.power_spectrum.iter().rev().nth(8).unwrap().p_1h;
    let p1h_hi = r_c_hi.power_spectrum.iter().rev().nth(8).unwrap().p_1h;
    assert!(
        p1h_hi > p1h_lo,
        "Higher sat_conc_ratio must raise small-scale 1-halo P(k): lo={p1h_lo}, hi={p1h_hi}"
    );

    // ShethTormen variant succeeds with valid finite curves
    let mut req_st = halotools_preset_request(HodSurveyPreset::DesiElg);
    req_st.halo_model = HaloModelFamily::ShethTormen;
    req_st.modulate_with_cen = false;
    let r_st = run_halotools_toolkit(&req_st).expect("halotools ShethTormen");
    assert!(r_st.run_halotools_py.contains("hmf_model=\"SMT\""));
    assert!(r_st.run_halotools_py.contains("MODULATE_WITH_CEN = False"));
}

// ============================================================================
// 35. LENSTRONOMY — Einstein Radius & Enclosed Mass theta_E^2 Scaling
// ============================================================================

#[test]
fn toolkit_35_lenstronomy_einstein_mass_scaling_and_magnification() {
    use cgs_core::lenstronomy_toolkit::{run_lenstronomy_toolkit, LenstronomyToolkitRequest};

    let req_1 = LenstronomyToolkitRequest {
        theta_e_arcsec: 1.0,
        ..Default::default()
    };
    let res_1 = run_lenstronomy_toolkit(&req_1).expect("lenstronomy theta_E=1");

    let mut req_2 = req_1.clone();
    req_2.theta_e_arcsec = 2.0;
    let res_2 = run_lenstronomy_toolkit(&req_2).expect("lenstronomy theta_E=2");

    assert_rel_close(
        "lenstronomy R_E ~ theta_E",
        res_2.cosmology.r_einstein_kpc / res_1.cosmology.r_einstein_kpc,
        2.0,
        1e-6,
    );
    assert_rel_close(
        "lenstronomy M_E ~ theta_E^2",
        res_2.cosmology.m_einstein_msun / res_1.cosmology.m_einstein_msun,
        4.0,
        1e-6,
    );
    assert!(res_1.summary.total_magnification >= 1.0);
}

// ============================================================================
// 36. MESA — ZAMS Mass-Luminosity Scaling & Wind Mass Conservation
// ============================================================================

#[test]
fn toolkit_36_mesa_zams_scaling_and_mass_conservation() {
    use cgs_core::mesa_toolkit::{mesa_preset_request, run_mesa_toolkit};

    let req_1m = mesa_preset_request("solar_1msun").expect("solar_1msun preset");
    let res_1m = run_mesa_toolkit(&req_1m);
    assert_rel_close(
        "mesa 1Msun mass conservation",
        res_1m.summary.final_mass_msun + res_1m.summary.total_mass_lost_msun,
        req_1m.initial_mass_msun,
        1e-4,
    );

    let req_5m = mesa_preset_request("intermediate_5msun").expect("intermediate_5msun preset");
    let res_5m = run_mesa_toolkit(&req_5m);
    assert_rel_close(
        "mesa 5Msun mass conservation",
        res_5m.summary.final_mass_msun + res_5m.summary.total_mass_lost_msun,
        req_5m.initial_mass_msun,
        1e-4,
    );
    assert!(res_5m.summary.zams_log_l > res_1m.summary.zams_log_l + 2.0);
    assert!(res_5m.summary.ms_lifetime_myr < res_1m.summary.ms_lifetime_myr * 0.05);
}

// ============================================================================
// 37. PHOEBE — Kepler Solver, Eggleton Roche Lobe & Mass Conservation
// ============================================================================

#[test]
fn toolkit_37_phoebe_kepler_roche_and_mass_conservation() {
    use cgs_core::phoebe_toolkit::{
        eggleton_roche_radius, run_phoebe_toolkit, solve_kepler_equation, PhoebeRunRequest,
    };

    let mut req = PhoebeRunRequest::from_preset("detached_kepler");
    req.engine_mode = Some("preview".to_string());
    let res = run_phoebe_toolkit(&req).expect("phoebe detached_kepler");
    assert_rel_close(
        "phoebe total_mass == m1 + m2",
        res.derived.total_mass_msun,
        res.derived.m1_msun + res.derived.m2_msun,
        1e-6,
    );
    assert!(!res.light_curve.is_empty() && !res.rv_curve.is_empty());

    // Eggleton (1983) equal-mass Roche radius R_L / a ~ 0.3789
    assert_rel_close("eggleton q=1", eggleton_roche_radius(1.0), 0.3789, 0.02);

    let ecc = 0.45;
    let m_anom = 1.234;
    let e_anom = solve_kepler_equation(m_anom, ecc);
    assert!((e_anom - ecc * e_anom.sin() - m_anom).abs() < 1e-10);
}

// ============================================================================
// 38. PPXF — Full-Spectrum Stellar LOSVD Velocity & Dispersion Recovery
// ============================================================================

#[test]
fn toolkit_38_ppxf_synthetic_losvd_kinematics_recovery() {
    use cgs_core::ppxf_toolkit::{run_ppxf_fit, PpxfFitRequest};

    let req = PpxfFitRequest {
        true_v_kms: Some(140.0),
        true_sigma_kms: Some(185.0),
        snr: Some(80.0),
        ..Default::default()
    };
    let res = run_ppxf_fit(&req).expect("ppxf fit");

    assert!((res.stellar.v_kms - 140.0).abs() < 20.0, "got v={}", res.stellar.v_kms);
    assert!((res.stellar.sigma_kms - 185.0).abs() < 35.0, "got sigma={}", res.stellar.sigma_kms);
    assert!(res.reduced_chi2 > 0.0 && res.reduced_chi2 < 3.0);
    let weight_sum: f64 = res.template_weights.iter().map(|w| w.weight).sum();
    assert!(weight_sum > 0.0 && weight_sum.is_finite());
}

// ============================================================================
// 39. PROSPECTOR — Dust Curve Monotonicity & Mass-Luminosity Scaling
// ============================================================================

#[test]
fn toolkit_39_prospector_dust_monotonicity_and_mass_scaling() {
    use cgs_core::prospector_toolkit::{
        kriek_conroy_tau, run_prospector_studio, ProspectorRunRequest,
    };

    assert!(kriek_conroy_tau(0.15, 1.0, 0.0) > kriek_conroy_tau(0.55, 1.0, 0.0));
    assert!(kriek_conroy_tau(0.55, 1.0, 0.0) > kriek_conroy_tau(1.2, 1.0, 0.0));

    let mut req_lo = ProspectorRunRequest::from_preset("star_forming_disk");
    req_lo.log_mass = 9.5;
    req_lo.redshift = 0.2;
    let res_lo = run_prospector_studio(&req_lo);

    let mut req_hi = req_lo.clone();
    req_hi.log_mass = 10.5;
    req_hi.redshift = 1.5;
    let res_hi = run_prospector_studio(&req_hi);

    assert!(res_hi.derived.l_bol_lsun > res_lo.derived.l_bol_lsun * 5.0);
    assert!(res_hi.derived.luminosity_distance_mpc > res_lo.derived.luminosity_distance_mpc);
    assert!(res_hi.derived.age_universe_gyr < res_lo.derived.age_universe_gyr);
}

// ============================================================================
// 40. PYNBODY / TANGOS — Circularity Normalization & Virial Bounds
// ============================================================================

#[test]
fn toolkit_40_pynbody_circularity_normalization_and_virial_bounds() {
    use cgs_core::pynbody_toolkit::{run_pynbody_toolkit, PynbodyToolkitRequest};

    let req = PynbodyToolkitRequest::default();
    let res = run_pynbody_toolkit(&req).expect("pynbody default");
    assert!(res.r200_kpc > 0.0 && res.r200_kpc.is_finite());
    assert!(res.v200_kms > 0.0 && res.v_max_kms >= res.v200_kms * 0.8);
    assert!(res.circularity.disk_to_total_kin >= res.circularity.thin_disk_fraction);
    assert!(res.circularity.disk_to_total_kin <= 1.0);
    assert!(res.circularity.bulge_to_total_abadi >= 0.0 && res.circularity.bulge_to_total_abadi <= 1.0);
    assert!(!res.circularity.bins.is_empty());
}

// ============================================================================
// 40b. PYNBODY / TANGOS — Halo Alignment, Rotation Curve, Circularity & Merger Tree
// ============================================================================

#[test]
fn toolkit_40b_pynbody_tangos_presets_conservation_and_scaling() {
    let presets = pynbody_presets();
    assert_eq!(presets.len(), 4, "pynbody-tangos must expose all 4 presets");

    for preset in &presets {
        let res = run_pynbody_toolkit(&preset.params)
            .unwrap_or_else(|e| panic!("pynbody preset '{}' failed: {e}", preset.id));

        assert_finite("r200_kpc", res.r200_kpc);
        assert_finite("v_max_kms", res.v_max_kms);
        assert_finite("sfr_total_msun_yr", res.sfr_total_msun_yr);
        assert_finite("min_toomre_q", res.min_toomre_q);
        assert!(res.r200_kpc > 20.0 && res.v_max_kms > 25.0);
        assert_eq!(res.radial_profile.len(), preset.params.n_radial_bins);
        assert_eq!(res.tangos_track.len(), preset.params.n_tree_steps);

        // Orthonormal proper rotation matrix R^T R = I, det(R) = +1
        let r = res.alignment.rotation_matrix;
        let det = r[0][0] * (r[1][1] * r[2][2] - r[1][2] * r[2][1])
            - r[0][1] * (r[1][0] * r[2][2] - r[1][2] * r[2][0])
            + r[0][2] * (r[1][0] * r[2][1] - r[1][1] * r[2][0]);
        assert_rel_close("pynbody rotation det(R)", det, 1.0, 1e-8);

        // Circularity PDF integrates to 1
        let pdf_area: f64 = res
            .circularity
            .bins
            .iter()
            .map(|b| b.total_pdf * res.circularity.bin_width)
            .sum();
        assert_rel_close("pynbody circularity PDF area", pdf_area, 1.0, 1e-6);

        // Rotation curve quadrature v_circ^2 = sum(v_comp^2)
        for pt in &res.radial_profile {
            let v2_sum = pt.v_dm_kms.powi(2)
                + pt.v_disk_kms.powi(2)
                + pt.v_gas_kms.powi(2)
                + pt.v_bulge_kms.powi(2);
            assert_rel_close("pynbody v_circ^2 quadrature", v2_sum, pt.v_circ_kms.powi(2), 1e-6);
        }
    }

    // Mass scaling at fixed z: R_200 ~ M_200^(1/3)
    let mut req_hi = PynbodyToolkitRequest::default();
    req_hi.log_m200_msun += 0.903_089_987; // 8x M_200 -> 2x R_200
    let r_base = run_pynbody_toolkit(&PynbodyToolkitRequest::default()).unwrap();
    let r_8x = run_pynbody_toolkit(&req_hi).unwrap();
    assert_rel_close(
        "pynbody R_200 ~ M_200^(1/3) scaling",
        r_8x.r200_kpc / r_base.r200_kpc,
        2.0,
        1e-3,
    );
}

// ============================================================================
// 41. PYNEB — [O III] Temperature & [S II] Density Diagnostic Monotonicity
// ============================================================================

#[test]
fn toolkit_41_pyneb_atomic_diagnostic_monotonicity_and_run() {
    use cgs_core::pyneb_toolkit::{
        ratio_o3_4363_5007, ratio_s2_6716_6731, run_pyneb_toolkit, PynebToolkitRequest,
    };

    // Higher Te populates 1S0 upper level -> higher [O III] 4363/5007 ratio
    assert!(ratio_o3_4363_5007(20_000.0, 100.0) > ratio_o3_4363_5007(8_000.0, 100.0));
    // Higher ne collisionally de-excites 2D5/2 -> lower [S II] 6716/6731 ratio
    let s2_low = ratio_s2_6716_6731(10_000.0, 10.0);
    let s2_high = ratio_s2_6716_6731(10_000.0, 100_000.0);
    assert!(s2_low > 1.3 && s2_high < 0.55 && s2_low > s2_high);

    let res = run_pyneb_toolkit(&PynebToolkitRequest::preset("orion"));
    assert!(res.te_primary_k > 4_000.0 && res.te_primary_k < 25_000.0);
    assert!(res.ne_primary_cm3 > 10.0 && res.ne_primary_cm3 < 1e7);
    assert!(res.total_abundances.log12_o_h > 6.0 && res.total_abundances.log12_o_h < 10.0);
}

// ============================================================================
// 42. RADEX / DESPOTIC — Statistical Equilibrium Population Conservation
// ============================================================================

#[test]
fn toolkit_42_radex_population_conservation_and_thermal_excitation() {
    use cgs_core::radex_toolkit::{
        escape_probability, run_radex_studio, RadexGeometry, RadexRunRequest,
    };

    assert_rel_close("radex beta(tau->0) -> 1", escape_probability(RadexGeometry::UniformSphere, 1e-6), 1.0, 1e-4);

    let mut req_cold = RadexRunRequest::from_preset("gmc_milky_way");
    req_cold.t_kin_k = 15.0;
    let res_cold = run_radex_studio(&req_cold);
    assert!(res_cold.summary.converged);
    assert_rel_close("radex sum(n_i) == 1", res_cold.summary.population_sum, 1.0, 1e-4);
    assert!(res_cold.summary.max_pop_residual < 1e-5);

    let mut req_warm = req_cold.clone();
    req_warm.t_kin_k = 120.0;
    let res_warm = run_radex_studio(&req_warm);
    assert!(res_warm.summary.converged);
    assert_rel_close("radex warm sum(n_i) == 1", res_warm.summary.population_sum, 1.0, 1e-4);
    assert!(res_warm.summary.r21_ratio > res_cold.summary.r21_ratio);
}

// ============================================================================
// 43. RAMSES / PYMSES — AMR Dynamic Range & Comoving Box Scaling
// ============================================================================

#[test]
fn toolkit_43_ramses_dynamic_range_and_comoving_scaling() {
    use cgs_core::ramses_toolkit::{run_ramses_toolkit, RamsesToolkitRequest};

    let req_z0 = RamsesToolkitRequest {
        cosmo_enabled: Some(true),
        redshift: 0.0,
        levelmin: 8,
        levelmax: 12,
        ..Default::default()
    };
    let res_z0 = run_ramses_toolkit(&req_z0).expect("ramses z=0");
    assert_eq!(res_z0.summary.dynamic_range, 1u64 << (req_z0.levelmax - req_z0.levelmin));

    let mut req_z1 = req_z0.clone();
    req_z1.redshift = 1.0;
    req_z1.levelmax = 13;
    let res_z1 = run_ramses_toolkit(&req_z1).expect("ramses z=1");
    assert_rel_close(
        "ramses comoving box_len ~ 1/(1+z)",
        res_z0.summary.box_len_phys_kpc / res_z1.summary.box_len_phys_kpc,
        2.0,
        1e-6,
    );
    assert_rel_close(
        "ramses dx_min halves per level and scales 1/(1+z)",
        res_z0.summary.dx_min_pc / res_z1.summary.dx_min_pc,
        4.0,
        1e-5,
    );
}

#[test]
fn toolkit_43b_ramses_presets_octree_truelove_and_mhd_rt_scaling() {
    for preset in [
        RamsesPreset::CosmoZoomCgm,
        RamsesPreset::IsolatedDiskIsm,
        RamsesPreset::GmcTurbulentCollapse,
        RamsesPreset::HighzRtReionization,
        RamsesPreset::ClusterIcmMhd,
    ] {
        let req = preset.default_request();
        let res = run_ramses_toolkit(&req)
            .unwrap_or_else(|e| panic!("ramses preset '{:?}' failed: {e}", preset));
        let vol_sum: f64 = res.octree_levels.iter().map(|l| l.volume_fraction).sum();
        let mass_sum: f64 = res.octree_levels.iter().map(|l| l.mass_fraction).sum();
        assert_rel_close(&format!("{preset:?} octree volume conservation"), vol_sum, 1.0, 1e-10);
        assert_rel_close(&format!("{preset:?} octree mass conservation"), mass_sum, 1.0, 1e-10);
        assert!(res.summary.truelove_satisfied, "{preset:?} must satisfy Truelove");
        assert!(res.summary.eps_ff_eff > 0.0 && res.summary.eps_ff_eff <= 1.0);
        for pt in &res.jeans_curve {
            assert_eq!(pt.truelove_safe, pt.t_eff_k >= pt.t_truelove_k);
        }
    }

    // MHD variance suppression & RT SFE suppression
    let mut hydro = RamsesPreset::GmcTurbulentCollapse.default_request();
    hydro.mhd_enabled = false;
    hydro.rt_enabled = false;
    let mut mhd = hydro.clone();
    mhd.mhd_enabled = true;
    mhd.plasma_beta = 0.8;
    let mut rt = hydro.clone();
    rt.rt_enabled = true;

    let r_hydro = run_ramses_toolkit(&hydro).expect("ramses hydro");
    let r_mhd = run_ramses_toolkit(&mhd).expect("ramses mhd");
    let r_rt = run_ramses_toolkit(&rt).expect("ramses rt");
    assert!(r_mhd.summary.sigma_s < r_hydro.summary.sigma_s);
    assert!(r_rt.summary.eps_ff_eff < r_hydro.summary.eps_ff_eff);
}

// ============================================================================
// 44. REBOUND — Symplectic Energy & Angular Momentum Conservation
// ============================================================================

#[test]
fn toolkit_44_rebound_symplectic_energy_and_angmom_conservation() {
    use cgs_core::rebound_toolkit::{
        run_rebound_toolkit, ReboundIntegrator, ReboundPresetId, ReboundToolkitRequest,
    };

    let req = ReboundToolkitRequest {
        preset: ReboundPresetId::SolarSystemGiants,
        integrator: ReboundIntegrator::Whfast,
        dt: 0.05,
        t_end: 25.0,
        n_samples: 100,
        ..Default::default()
    };
    let res = run_rebound_toolkit(&req);
    assert!(res.diagnostics.max_rel_energy_error < 1e-4);
    assert!(res.diagnostics.max_rel_angmom_error < 1e-6);

    let mut req_fine = req.clone();
    req_fine.dt = 0.01;
    let res_fine = run_rebound_toolkit(&req_fine);
    assert!(res_fine.diagnostics.max_rel_energy_error <= res.diagnostics.max_rel_energy_error * 1.1 + 1e-12);
}

// ============================================================================
// 45. VPFIT / VOIGTFIT — Thermal/Turbulent Quadrature & Multi-Ion Fit
// ============================================================================

#[test]
fn toolkit_45_vpfit_thermal_turbulent_quadrature_and_fit() {
    use cgs_core::vpfit_toolkit::{
        evaluate_vpfit_studio, recover_thermal_turbulent, thermal_turbulent_b_kms, VpfitRequest,
    };

    let b_c4 = thermal_turbulent_b_kms(100_000.0, 12.0, 12.011);
    let b_si4 = thermal_turbulent_b_kms(100_000.0, 12.0, 28.0855);
    assert!(b_c4 > b_si4);
    let (t_rec, b_turb_rec) = recover_thermal_turbulent(b_c4, 12.011, b_si4, 28.0855)
        .expect("recover thermal/turbulent");
    assert_rel_close("vpfit recovered T_K", t_rec, 100_000.0, 1e-6);
    assert_rel_close("vpfit recovered b_turb", b_turb_rec, 12.0, 1e-6);

    let res = evaluate_vpfit_studio(&VpfitRequest::default()).expect("vpfit default");
    assert_finite("vpfit chi2_red", res.chi2_red);
    assert!(!res.ion_spectra.is_empty());
    assert!(res.ion_spectra[0].flux_model.iter().all(|&f| (-1e-6..=1.05).contains(&f)));
}

// ============================================================================
// 46. XSPEC / SHERPA — Photoelectric Cross-Section & Exposure Scaling
// ============================================================================

#[test]
fn toolkit_46_xspec_absorption_monotonicity_and_exposure_scaling() {
    use cgs_core::xspec_toolkit::{
        phabs_transmission, run_xspec_toolkit, XspecPreset, XspecToolkitRequest,
    };

    assert!(phabs_transmission(5.0, 1.0) > phabs_transmission(0.5, 1.0));
    assert!(phabs_transmission(1.0, 0.01) > phabs_transmission(1.0, 5.0));

    let req_lo = XspecToolkitRequest {
        preset: Some(XspecPreset::SeyfertAgn),
        exposure_ks: Some(25.0),
        ..Default::default()
    };
    let res_lo = run_xspec_toolkit(&req_lo).expect("xspec 25ks");

    let mut req_hi = req_lo.clone();
    req_hi.exposure_ks = Some(100.0);
    let res_hi = run_xspec_toolkit(&req_hi).expect("xspec 100ks");

    assert!(res_lo.fluxes.unabsorbed_2_10_cgs > 0.0 && res_lo.fluxes.unabsorbed_2_10_cgs.is_finite());
    assert!(res_hi.fit_stats.total_counts > res_lo.fit_stats.total_counts * 3.0);
}
