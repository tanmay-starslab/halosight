"""Unit tests for pure-Python Shakura-Sunyaev & AGN accretion disk physics."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.agn_accretion_physics import (
    C_CM_S,
    DEFAULT_ALPHA_VISC,
    DEFAULT_ASPECT_H_OVER_R,
    DEFAULT_DISK_R_IN_RG,
    DEFAULT_EFFICIENCY_ETA,
    DEFAULT_MU_E,
    G_CGS,
    GM_SUN_CGS,
    JULIAN_YEAR_S,
    MP_G,
    MSUN_G,
    SHAKURA_SUNYAEV_PEAK_RADIUS_RATIO,
    SIGMA_SB_CGS,
    SIGMA_T_CM2,
    ThinDiskAnnulusState,
    ThinDiskParameters,
    ThinDiskSummary,
    eddington_accretion_rate_msun_yr,
    gravitational_radius_cm,
    keplerian_orbital_period_s,
    shakura_sunyaev_peak_temp_k,
    shakura_sunyaev_temp_k,
    thermal_timescale_s,
    thin_disk_annulus_state,
    thin_disk_summary,
    viscous_timescale_yr,
)


def test_gravitational_radius_cm_reference_and_linearity() -> None:
    r_g_1msun = gravitational_radius_cm(1.0)
    expected_1msun = GM_SUN_CGS / (C_CM_S * C_CM_S)

    assert r_g_1msun == pytest.approx(expected_1msun, rel=1e-15)
    # Canonical r_g(1 Msun) = 1.476625e5 cm (half of Schwarzschild radius).
    assert r_g_1msun == pytest.approx(1.476625e5, rel=1e-5)

    # Exact linearity in black-hole mass.
    assert gravitational_radius_cm(1.0e8) == pytest.approx(1.0e8 * r_g_1msun, rel=1e-15)
    assert gravitational_radius_cm(4.3e6) == pytest.approx(4.3e6 * r_g_1msun, rel=1e-15)


def test_eddington_accretion_rate_reference_and_scalings() -> None:
    m_bh = 1.0e8
    mdot_edd_solar = eddington_accretion_rate_msun_yr(
        m_bh, efficiency_eta=0.1, mu_e=1.17
    )
    mdot_edd_pure_h = eddington_accretion_rate_msun_yr(
        m_bh, efficiency_eta=0.1, mu_e=1.0
    )

    # Verify ~2.2-2.6 Msun/yr for M_BH = 10^8 Msun, eta = 0.1.
    assert 2.2 <= mdot_edd_pure_h <= 2.25
    assert 2.55 <= mdot_edd_solar <= 2.65

    # Exact algebraic equivalence to L_Edd / (eta * c^2) converted to Msun/yr.
    l_edd_erg_s = (
        4.0 * math.pi * GM_SUN_CGS * m_bh * 1.17 * MP_G * C_CM_S / SIGMA_T_CM2
    )
    expected_msun_yr = (l_edd_erg_s / (0.1 * C_CM_S * C_CM_S)) * (
        JULIAN_YEAR_S / MSUN_G
    )
    assert mdot_edd_solar == pytest.approx(expected_msun_yr, rel=1e-14)

    # Exact linear scaling in M_BH and mu_e, inverse scaling in eta.
    assert eddington_accretion_rate_msun_yr(
        2.0 * m_bh, efficiency_eta=0.1, mu_e=1.17
    ) == pytest.approx(2.0 * mdot_edd_solar, rel=1e-14)
    assert mdot_edd_solar / mdot_edd_pure_h == pytest.approx(1.17, rel=1e-14)
    assert eddington_accretion_rate_msun_yr(
        m_bh, efficiency_eta=0.2, mu_e=1.17
    ) == pytest.approx(0.5 * mdot_edd_solar, rel=1e-14)


def test_shakura_sunyaev_temp_zero_torque_and_asymptotic_scaling() -> None:
    m_bh = 1.0e8
    mdot = 1.0

    # Exact 0.0 at r == r_in for default and custom inner edges.
    assert shakura_sunyaev_temp_k(6.0, m_bh, mdot) == 0.0
    assert shakura_sunyaev_temp_k(1.24, m_bh, mdot, r_in_over_rg=1.24) == 0.0

    # Direct comparison against Frank, King & Raine (2002, Eq. 5.43).
    r_rg = 20.0
    r_cm = r_rg * gravitational_radius_cm(m_bh)
    mdot_g_s = mdot * MSUN_G / JULIAN_YEAR_S
    expected = math.pow(
        (3.0 * GM_SUN_CGS * m_bh * mdot_g_s / (8.0 * math.pi * SIGMA_SB_CGS * r_cm**3))
        * (1.0 - math.sqrt(6.0 / r_rg)),
        0.25,
    )
    t_20 = shakura_sunyaev_temp_k(r_rg, m_bh, mdot)
    assert t_20 == pytest.approx(expected, rel=1e-14)
    # Typical quasar inner-disk UV temperature ~ 10^4 - 10^5 K.
    assert 3.0e4 < t_20 < 2.0e5

    # Asymptotic r^(-3/4) scaling for r >> r_in.
    t_1e5 = shakura_sunyaev_temp_k(1.0e5, m_bh, mdot)
    t_1e6 = shakura_sunyaev_temp_k(1.0e6, m_bh, mdot)
    assert t_1e6 / t_1e5 == pytest.approx(math.pow(10.0, -0.75), rel=2e-3)

    # Mass and accretion-rate scaling at fixed r / r_g: T_eff ~ (mdot / M_BH^2)^(1/4).
    t_scaled = shakura_sunyaev_temp_k(r_rg, 4.0 * m_bh, 16.0 * mdot)
    assert t_scaled == pytest.approx(t_20, rel=1e-14)


def test_shakura_sunyaev_peak_temp_exact_location_and_strict_maximum() -> None:
    m_bh = 1.0e8
    mdot = 2.0

    for r_in in (1.24, DEFAULT_DISK_R_IN_RG, 9.0):
        r_peak, t_peak = shakura_sunyaev_peak_temp_k(
            m_bh, mdot, r_in_over_rg=r_in
        )
        assert r_peak == pytest.approx((49.0 / 36.0) * r_in, rel=1e-15)
        assert SHAKURA_SUNYAEV_PEAK_RADIUS_RATIO == pytest.approx(49.0 / 36.0, rel=1e-15)

        # Strictly exceeds immediate neighbors at r_peak * (1 +/- 1e-3) and (1 +/- 1e-5).
        for eps in (1.0e-3, 1.0e-5):
            t_left = shakura_sunyaev_temp_k(
                r_peak * (1.0 - eps), m_bh, mdot, r_in_over_rg=r_in
            )
            t_right = shakura_sunyaev_temp_k(
                r_peak * (1.0 + eps), m_bh, mdot, r_in_over_rg=r_in
            )
            assert t_peak > t_left
            assert t_peak > t_right

        # Exact closed-form peak value: at x = 49/36, x^-3 (1 - x^-1/2) = 36^3 / 7^7.
        r_in_cm = r_in * gravitational_radius_cm(m_bh)
        mdot_g_s = mdot * MSUN_G / JULIAN_YEAR_S
        peak_factor = (36.0**3) / (7.0**7)
        expected_t_peak = math.pow(
            (3.0 * GM_SUN_CGS * m_bh * mdot_g_s / (8.0 * math.pi * SIGMA_SB_CGS * r_in_cm**3))
            * peak_factor,
            0.25,
        )
        assert t_peak == pytest.approx(expected_t_peak, rel=1e-14)


def test_keplerian_orbital_period_exact_and_earth_orbit_check() -> None:
    # 1 au around 1 Msun -> ~1 Julian year.
    au_cm = 1.495_978_707e13
    r_earth_rg = au_cm / gravitational_radius_cm(1.0)
    p_earth_s = keplerian_orbital_period_s(r_earth_rg, 1.0)
    assert p_earth_s == pytest.approx(JULIAN_YEAR_S, rel=2e-4)

    # Exact identity P = 2*pi * sqrt(r^3 / (G M)) = 2*pi * (r/r_g)^(3/2) * (r_g / c).
    r_rg = 10.0
    m_bh = 1.0e8
    r_g_cm = gravitational_radius_cm(m_bh)
    r_cm = r_rg * r_g_cm
    p_orb = keplerian_orbital_period_s(r_rg, m_bh)
    assert p_orb == pytest.approx(
        2.0 * math.pi * math.sqrt((r_cm**3) / (GM_SUN_CGS * m_bh)), rel=1e-14
    )
    assert p_orb == pytest.approx(
        2.0 * math.pi * math.pow(r_rg, 1.5) * (r_g_cm / C_CM_S), rel=1e-15
    )

    # Kepler's 3rd law scaling: P ~ (r/r_g)^(3/2) and P ~ M_BH at fixed r/r_g.
    assert keplerian_orbital_period_s(4.0 * r_rg, m_bh) == pytest.approx(
        8.0 * p_orb, rel=1e-14
    )
    assert keplerian_orbital_period_s(r_rg, 3.0 * m_bh) == pytest.approx(
        3.0 * p_orb, rel=1e-14
    )


def test_timescale_hierarchy_and_exact_relations() -> None:
    r_rg = 50.0
    m_bh = 1.0e8
    alpha = 0.1
    h_over_r = 0.01

    p_orb_s = keplerian_orbital_period_s(r_rg, m_bh)
    t_dyn_s = p_orb_s / (2.0 * math.pi)
    t_th_s = thermal_timescale_s(r_rg, m_bh, alpha_visc=alpha)
    t_visc_yr = viscous_timescale_yr(
        r_rg, m_bh, alpha_visc=alpha, aspect_h_over_r=h_over_r
    )
    t_visc_s = t_visc_yr * JULIAN_YEAR_S

    # Canonical thin-disk hierarchy: t_dyn < t_th << t_visc.
    assert t_dyn_s < t_th_s < t_visc_s
    assert t_th_s / t_dyn_s == pytest.approx(1.0 / alpha, rel=1e-14)
    assert t_visc_s / t_th_s == pytest.approx(1.0 / (h_over_r**2), rel=1e-14)
    assert t_visc_s / t_dyn_s == pytest.approx(
        1.0 / (alpha * h_over_r**2), rel=1e-14
    )

    # Upper boundary alpha_visc = 1.0 is valid and gives t_th == t_dyn.
    assert thermal_timescale_s(r_rg, m_bh, alpha_visc=1.0) == pytest.approx(
        t_dyn_s, rel=1e-15
    )

    # Scaling with aspect ratio H/R: doubling H/R shortens t_visc by 4x.
    assert viscous_timescale_yr(
        r_rg, m_bh, alpha_visc=alpha, aspect_h_over_r=2.0 * h_over_r
    ) == pytest.approx(0.25 * t_visc_yr, rel=1e-14)


def test_frozen_dataclasses_summary_and_annulus_state() -> None:
    params = ThinDiskParameters(
        m_bh_msun=1.0e8,
        mdot_msun_yr=0.5,
        r_in_over_rg=DEFAULT_DISK_R_IN_RG,
        efficiency_eta=DEFAULT_EFFICIENCY_ETA,
        mu_e=DEFAULT_MU_E,
        alpha_visc=DEFAULT_ALPHA_VISC,
        aspect_h_over_r=DEFAULT_ASPECT_H_OVER_R,
    )

    # Frozen immutability.
    with pytest.raises(FrozenInstanceError):
        params.m_bh_msun = 2.0e8  # type: ignore[misc]

    summary = thin_disk_summary(params)
    assert isinstance(summary, ThinDiskSummary)
    assert summary.r_g_cm == pytest.approx(gravitational_radius_cm(1.0e8), rel=1e-15)
    assert summary.mdot_edd_msun_yr == pytest.approx(
        eddington_accretion_rate_msun_yr(1.0e8), rel=1e-15
    )
    assert summary.eddington_ratio == pytest.approx(
        0.5 / summary.mdot_edd_msun_yr, rel=1e-15
    )
    r_peak, t_peak = shakura_sunyaev_peak_temp_k(1.0e8, 0.5)
    assert summary.r_peak_over_rg == pytest.approx(r_peak, rel=1e-15)
    assert summary.t_peak_k == pytest.approx(t_peak, rel=1e-15)

    state = thin_disk_annulus_state(r_peak, params)
    assert isinstance(state, ThinDiskAnnulusState)
    assert state.r_over_rg == pytest.approx(r_peak, rel=1e-15)
    assert state.r_cm == pytest.approx(r_peak * summary.r_g_cm, rel=1e-15)
    assert state.t_eff_k == pytest.approx(t_peak, rel=1e-15)
    assert state.keplerian_period_s == pytest.approx(
        keplerian_orbital_period_s(r_peak, 1.0e8), rel=1e-15
    )
    assert state.dynamical_timescale_s == pytest.approx(
        state.keplerian_period_s / (2.0 * math.pi), rel=1e-15
    )
    assert state.thermal_timescale_s == pytest.approx(
        thermal_timescale_s(r_peak, 1.0e8), rel=1e-15
    )
    assert state.viscous_timescale_yr == pytest.approx(
        viscous_timescale_yr(r_peak, 1.0e8), rel=1e-15
    )

    with pytest.raises(FrozenInstanceError):
        state.t_eff_k = 0.0  # type: ignore[misc]


@pytest.mark.parametrize(
    "bad_val",
    [True, False, 0, 0.0, -1.0, math.nan, math.inf, -math.inf, "1.0", None],
)
def test_strict_validation_rejects_booleans_nonfinite_nonpositive(
    bad_val: Any,
) -> None:
    with pytest.raises(ValueError):
        gravitational_radius_cm(bad_val)
    with pytest.raises(ValueError):
        eddington_accretion_rate_msun_yr(bad_val)
    with pytest.raises(ValueError):
        eddington_accretion_rate_msun_yr(1.0e8, mu_e=bad_val)
    with pytest.raises(ValueError):
        shakura_sunyaev_temp_k(bad_val, 1.0e8, 1.0)
    with pytest.raises(ValueError):
        shakura_sunyaev_temp_k(10.0, bad_val, 1.0)
    with pytest.raises(ValueError):
        shakura_sunyaev_temp_k(10.0, 1.0e8, bad_val)
    with pytest.raises(ValueError):
        shakura_sunyaev_temp_k(10.0, 1.0e8, 1.0, r_in_over_rg=bad_val)
    with pytest.raises(ValueError):
        shakura_sunyaev_peak_temp_k(bad_val, 1.0)
    with pytest.raises(ValueError):
        keplerian_orbital_period_s(bad_val, 1.0e8)
    with pytest.raises(ValueError):
        keplerian_orbital_period_s(10.0, bad_val)
    with pytest.raises(ValueError):
        thermal_timescale_s(bad_val, 1.0e8)
    with pytest.raises(ValueError):
        viscous_timescale_yr(bad_val, 1.0e8)


def test_domain_boundary_validation() -> None:
    # r_over_rg < r_in_over_rg rejected.
    with pytest.raises(ValueError, match="r_over_rg"):
        shakura_sunyaev_temp_k(5.999, 1.0e8, 1.0, r_in_over_rg=6.0)

    # efficiency_eta must be in (0, 1).
    for bad_eta in (0.0, -0.1, 1.0, 1.5, True, False, math.nan, math.inf):
        with pytest.raises(ValueError):
            eddington_accretion_rate_msun_yr(1.0e8, efficiency_eta=bad_eta)  # type: ignore[arg-type]

    # alpha_visc must be in (0, 1].
    for bad_alpha in (0.0, -0.05, 1.0001, True, False, math.nan, math.inf):
        with pytest.raises(ValueError):
            thermal_timescale_s(10.0, 1.0e8, alpha_visc=bad_alpha)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            viscous_timescale_yr(10.0, 1.0e8, alpha_visc=bad_alpha)  # type: ignore[arg-type]

    # aspect_h_over_r must be in (0, 1).
    for bad_hr in (0.0, -0.01, 1.0, 1.2, True, False, math.nan, math.inf):
        with pytest.raises(ValueError):
            viscous_timescale_yr(10.0, 1.0e8, aspect_h_over_r=bad_hr)  # type: ignore[arg-type]

    # ThinDiskParameters validation and helper type checks.
    with pytest.raises(ValueError):
        ThinDiskParameters(m_bh_msun=1.0e8, mdot_msun_yr=1.0, efficiency_eta=1.0)
    with pytest.raises(ValueError):
        ThinDiskParameters(m_bh_msun=1.0e8, mdot_msun_yr=1.0, alpha_visc=1.5)
    with pytest.raises(ValueError):
        ThinDiskParameters(m_bh_msun=1.0e8, mdot_msun_yr=1.0, aspect_h_over_r=1.0)
    with pytest.raises(ValueError):
        thin_disk_summary("not_params")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thin_disk_annulus_state(10.0, "not_params")  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        thin_disk_annulus_state(
            5.0, ThinDiskParameters(m_bh_msun=1.0e8, mdot_msun_yr=1.0, r_in_over_rg=6.0)
        )


def test_physical_constants_consistency() -> None:
    assert MSUN_G == pytest.approx(GM_SUN_CGS / G_CGS, rel=1e-15)
    assert SIGMA_SB_CGS == pytest.approx(5.670_374_419e-5, rel=1e-8)
