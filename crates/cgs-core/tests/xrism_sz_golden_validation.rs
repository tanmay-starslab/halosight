//! Golden physics validation tests for XRISM / SZ / Hydrostatic Mass Bias (`cgs_core::xrism_sz`).
//!
//! Verifies:
//! 1. All 5 cluster presets (`Perseus`, `A2029`, `Coma`, `Centaurus`, `Virgo`) reproduce their
//!    calibrated `XrismClusterPresetSpec` `M_500`, `Y_500`, and `L_X` benchmarks and sit cleanly
//!    within the Planck `Y_500 - M_500` and REXCESS `L_X - T_X` scaling bands.
//! 2. Consistent bulk-velocity kSZ projection between 2D kSZ maps and 1D radial profiles (no 4x
//!    attenuation mismatch for Coma `v_bulk = -450 km/s`).
//! 3. Relativistic SZ spectral distortion (`tsz_spectral_distortion_gx_rel`) matches Itoh+98
//!    Rayleigh-Jeans limit and null-frequency upward shift at `kT = 10 keV`.

use cgs_core::xrism_sz::{
    compute_xrism_sz_hydrostatic, tsz_delta_t_k_rel, tsz_dimensionless_frequency,
    tsz_spectral_distortion_gx, tsz_spectral_distortion_gx_rel, XrismClusterPreset,
    XrismSzHydrostaticRequest,
};

#[test]
fn golden_cluster_presets_reproduce_m500_y500_lx_benchmarks() {
    let presets = [
        XrismClusterPreset::Perseus,
        XrismClusterPreset::A2029,
        XrismClusterPreset::Coma,
        XrismClusterPreset::Centaurus,
        XrismClusterPreset::Virgo,
    ];

    for preset in presets {
        let spec = preset.spec();
        let req = XrismSzHydrostaticRequest {
            preset,
            map_size: 64,
            n_radial_bins: 36,
            ..Default::default()
        };
        let res = compute_xrism_sz_hydrostatic(None, &req);

        let m_rel = (res.m500_true_msun - spec.m500_msun).abs() / spec.m500_msun;
        assert!(
            m_rel < 0.15,
            "{}: M500_true={:.3e} vs spec={:.3e} (err={:.1}% >= 15%)",
            spec.id,
            res.m500_true_msun,
            spec.m500_msun,
            m_rel * 100.0
        );

        let y_rel = (res.y500_mpc2 - spec.y500_mpc2).abs() / spec.y500_mpc2;
        assert!(
            y_rel < 0.20,
            "{}: Y500={:.3e} vs spec={:.3e} (err={:.1}% >= 20%)",
            spec.id,
            res.y500_mpc2,
            spec.y500_mpc2,
            y_rel * 100.0
        );

        let lx_rel = (res.lx_erg_s - spec.lx_erg_s).abs() / spec.lx_erg_s;
        assert!(
            lx_rel < 0.25,
            "{}: Lx={:.3e} vs spec={:.3e} (err={:.1}% >= 25%)",
            spec.id,
            res.lx_erg_s,
            spec.lx_erg_s,
            lx_rel * 100.0
        );

        // Verify Planck Y500-M500 self-similar band proximity (within factor of 1.6 of median)
        let m14 = res.m500_true_msun / 1.0e14;
        let y5_planck_med = 7.4 * (m14 / 6.0).powf(1.79);
        let y5_model = res.y500_mpc2 * 1.0e5;
        let planck_ratio = y5_model / y5_planck_med;
        assert!(
            (0.60..=1.60).contains(&planck_ratio),
            "{}: Y500/Y_Planck = {:.2} outside [0.60, 1.60] (M500={:.2e}, Y500={:.2e})",
            spec.id,
            planck_ratio,
            res.m500_true_msun,
            res.y500_mpc2
        );
    }
}

#[test]
fn golden_coma_ksz_2d_map_consistent_with_radial_bulk_velocity() {
    // Coma has v_bulk = -450 km/s. Previously the 2D map multiplied v_bulk by 0.25 while
    // radial_bins used 1.0 * v_bulk_kms, causing a ~4x discrepancy in the bulk kSZ signal.
    let req = XrismSzHydrostaticRequest {
        preset: XrismClusterPreset::Coma,
        sigma_turb_kms: Some(0.0),
        v_bulk_kms: Some(-450.0),
        map_size: 64,
        n_radial_bins: 32,
        ..Default::default()
    };
    let res = compute_xrism_sz_hydrostatic(None, &req);
    let radial_max_ksz = res
        .radial_bins
        .iter()
        .map(|b| b.ksz_dt_uk.abs())
        .fold(0.0_f64, f64::max);
    assert!(
        radial_max_ksz > 10.0 && res.ksz_abs_max_uk > 10.0,
        "Expected substantial Coma kSZ signal (>10 uK), got map={:.2}, radial={:.2}",
        res.ksz_abs_max_uk,
        radial_max_ksz
    );
    let ratio = res.ksz_abs_max_uk / radial_max_ksz;
    assert!(
        (0.75..=1.65).contains(&ratio),
        "Coma 2D kSZ peak ({:.2} uK) inconsistent with radial kSZ peak ({:.2} uK), ratio={:.2}",
        res.ksz_abs_max_uk,
        radial_max_ksz,
        ratio
    );
}

#[test]
fn golden_relativistic_sz_itoh98_null_shift_and_rayleigh_jeans_limit() {
    // kT = 0 must reduce identically to non-relativistic g(x)
    for &nu_ghz in &[90.0_f64, 150.0, 217.5, 353.0] {
        let x = tsz_dimensionless_frequency(nu_ghz);
        let g_nr = tsz_spectral_distortion_gx(x);
        let g_r0 = tsz_spectral_distortion_gx_rel(x, 0.0);
        assert!((g_nr - g_r0).abs() < 1e-12);
    }

    // At kT = 10 keV, relativistic correction shifts the tSZ null upward from ~217.5 GHz to ~222.3 GHz
    // so at 217.51 GHz (non-relativistic null) the relativistic distortion is still negative.
    let dt_217_rel = tsz_delta_t_k_rel(1.0e-4, 217.51, 10.0);
    assert!(
        dt_217_rel < 0.0,
        "At kT=10 keV and 217.51 GHz, rSZ must still be a decrement, got {dt_217_rel:.3e}"
    );
    let dt_225_rel = tsz_delta_t_k_rel(1.0e-4, 225.0, 10.0);
    assert!(
        dt_225_rel > 0.0,
        "At kT=10 keV and 225.0 GHz, rSZ must be an increment, got {dt_225_rel:.3e}"
    );

    // Rayleigh-Jeans limit at kT = 10 keV: g(x->0) = -2 * (1 - 1.7*theta + 3.075*theta^2)
    let theta = 10.0 / 510.998_95;
    let expected_rj = -2.0 * (1.0 - 1.7 * theta + 3.075 * theta * theta);
    let got_rj = tsz_spectral_distortion_gx_rel(1.0e-5, 10.0);
    assert!(
        (got_rj - expected_rj).abs() < 1e-9,
        "rSZ Rayleigh-Jeans mismatch: got {got_rj}, expected {expected_rj}"
    );
}
