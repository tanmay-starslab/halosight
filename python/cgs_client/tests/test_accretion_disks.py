"""Unit tests for pure-Python Shakura-Sunyaev & Kerr accretion disk physics."""

from __future__ import annotations

import math

import pytest

from cgs_client.accretion_disks import (
    BARVAINIS87_L_UV_PIVOT_ERG_S,
    BARVAINIS87_R_SUB_NORM_PC,
    BARVAINIS87_T_SUB_EXP,
    BARVAINIS87_T_SUB_PIVOT_K,
    C_CM_S,
    DEFAULT_DISK_R_IN_RG,
    GM_SUN_CGS,
    JULIAN_YEAR_S,
    MSUN_G,
    SIGMA_SB_CGS,
    barvainis87_dust_sublimation_pc,
    gravitational_radius_cm,
    kerr_isco_radius_rg,
    kerr_radiative_efficiency,
    shakura_sunyaev_temp_k,
)


def test_gravitational_radius_cm_reference_and_linearity() -> None:
    r_g_1msun = gravitational_radius_cm(1.0)
    expected_1msun = GM_SUN_CGS / (C_CM_S * C_CM_S)

    assert r_g_1msun == pytest.approx(expected_1msun, rel=1e-15)
    # Canonical r_g(1 Msun) = 1.476625 km = 1.476625e5 cm (half of R_S = 2.95325 km).
    assert r_g_1msun == pytest.approx(1.476625e5, rel=1e-5)

    # Exact linearity in black-hole mass.
    assert gravitational_radius_cm(1.0e8) == pytest.approx(1.0e8 * r_g_1msun, rel=1e-15)
    assert gravitational_radius_cm(4.3e6) == pytest.approx(4.3e6 * r_g_1msun, rel=1e-15)


def test_kerr_isco_radius_exact_limits_and_monotonicity() -> None:
    # Exact Schwarzschild ISCO at a_* = 0.
    assert kerr_isco_radius_rg(0.0) == 6.0
    assert kerr_isco_radius_rg(-0.0) == 6.0

    # Prograde limit a_* -> +1 approaches 1.0 r_g.
    assert kerr_isco_radius_rg(0.999999999) == pytest.approx(1.0, rel=1e-2)
    assert kerr_isco_radius_rg(1.0 - 1.0e-12) == pytest.approx(1.0, rel=1e-3)

    # Retrograde limit a_* -> -1 approaches 9.0 r_g.
    assert kerr_isco_radius_rg(-0.999999999) == pytest.approx(9.0, rel=1e-4)
    assert kerr_isco_radius_rg(-(1.0 - 1.0e-12)) == pytest.approx(9.0, rel=1e-6)

    # Literature reference values (Bardeen, Press & Teukolsky 1972; Thorne 1974).
    # Thorne (1974) canonical spin limit a_* = 0.998 -> r_ISCO ~ 1.23697 r_g.
    assert kerr_isco_radius_rg(0.998) == pytest.approx(1.23697, rel=1e-4)
    # Moderate prograde/retrograde spins.
    assert kerr_isco_radius_rg(0.5) == pytest.approx(4.23300, rel=1e-4)
    assert kerr_isco_radius_rg(-0.5) == pytest.approx(7.55458, rel=1e-4)

    # Continuity across a_* = 0 and across the small-spin Taylor threshold (1e-4).
    r_plus = kerr_isco_radius_rg(1.0e-8)
    r_minus = kerr_isco_radius_rg(-1.0e-8)
    assert r_plus < 6.0 < r_minus
    assert r_plus == pytest.approx(6.0 - 4.0 * math.sqrt(2.0 / 3.0) * 1.0e-8, rel=1e-14)
    assert r_minus == pytest.approx(6.0 + 4.0 * math.sqrt(2.0 / 3.0) * 1.0e-8, rel=1e-14)
    assert kerr_isco_radius_rg(0.999999e-4) == pytest.approx(
        kerr_isco_radius_rg(1.000001e-4), rel=1e-9
    )

    # Strictly monotonically decreasing from a_* -> -1 to a_* -> +1.
    spins = (-0.999, -0.9, -0.5, -0.1, 0.0, 0.1, 0.5, 0.9, 0.998, 0.9999)
    radii = [kerr_isco_radius_rg(a) for a in spins]
    for prev, curr in zip(radii, radii[1:]):
        assert curr < prev


def test_kerr_radiative_efficiency_limits_identity_and_monotonicity() -> None:
    # Exact Schwarzschild efficiency: 1 - sqrt(8/9) ~ 0.0571909584.
    eta_0 = kerr_radiative_efficiency(0.0)
    assert eta_0 == pytest.approx(1.0 - math.sqrt(8.0 / 9.0), rel=1e-15)
    assert eta_0 == pytest.approx(0.0571909584, rel=1e-6)

    # Maximal prograde limit a_* -> +1: 1 - 1/sqrt(3) ~ 0.4226497308.
    eta_max_pro = 1.0 - 1.0 / math.sqrt(3.0)
    assert kerr_radiative_efficiency(1.0 - 1.0e-12) == pytest.approx(eta_max_pro, rel=1e-3)
    assert kerr_radiative_efficiency(0.998) == pytest.approx(0.324, rel=2e-2)

    # Maximal retrograde limit a_* -> -1: 1 - sqrt(25/27) ~ 0.0377495514.
    eta_max_ret = 1.0 - math.sqrt(25.0 / 27.0)
    assert kerr_radiative_efficiency(-(1.0 - 1.0e-12)) == pytest.approx(eta_max_ret, rel=1e-5)

    # Exact identity eta = 1 - sqrt(1 - 2 / (3 * r_ISCO)) and strict monotonicity.
    spins = (-0.999, -0.8, -0.4, 0.0, 0.4, 0.8, 0.99, 0.998)
    etas = [kerr_radiative_efficiency(a) for a in spins]
    for a, eta in zip(spins, etas):
        r_isco = kerr_isco_radius_rg(a)
        assert eta == pytest.approx(1.0 - math.sqrt(1.0 - 2.0 / (3.0 * r_isco)), rel=1e-15)
    for prev, curr in zip(etas, etas[1:]):
        assert curr > prev


def test_shakura_sunyaev_temp_zero_boundary_peak_and_asymptotic_slope() -> None:
    m_bh = 1.0e8
    mdot = 1.0

    # Exact +0.0 at inner boundary r = r_in and at zero accretion rate.
    t_inner = shakura_sunyaev_temp_k(DEFAULT_DISK_R_IN_RG, m_bh, mdot)
    assert t_inner == 0.0
    assert math.copysign(1.0, t_inner) == 1.0

    t_zero_mdot = shakura_sunyaev_temp_k(20.0, m_bh, 0.0)
    assert t_zero_mdot == 0.0
    assert math.copysign(1.0, t_zero_mdot) == 1.0

    # Exact temperature peak at r = (49 / 36) * r_in for both Schwarzschild and Kerr r_in.
    for r_in in (DEFAULT_DISK_R_IN_RG, kerr_isco_radius_rg(0.9), kerr_isco_radius_rg(-0.5)):
        r_peak = (49.0 / 36.0) * r_in
        t_peak = shakura_sunyaev_temp_k(r_peak, m_bh, mdot, r_in_rg=r_in)

        # Analytical peak value: (3 G M Mdot / (8 pi sigma_SB r_in^3) * 6^6 / 7^7)^(1/4).
        r_in_cm = r_in * gravitational_radius_cm(m_bh)
        mdot_g_s = mdot * (MSUN_G / JULIAN_YEAR_S)
        expected_t4_peak = (
            (3.0 * GM_SUN_CGS * m_bh * mdot_g_s)
            / (8.0 * math.pi * SIGMA_SB_CGS * (r_in_cm ** 3))
            * ((6.0 ** 6) / (7.0 ** 7))
        )
        assert t_peak == pytest.approx(expected_t4_peak ** 0.25, rel=1e-14)

        # Strictly greater than temperatures slightly inside or outside r_peak.
        for frac in (1.0e-3, 1.0e-2, 5.0e-2):
            assert t_peak > shakura_sunyaev_temp_k(r_peak * (1.0 - frac), m_bh, mdot, r_in_rg=r_in)
            assert t_peak > shakura_sunyaev_temp_k(r_peak * (1.0 + frac), m_bh, mdot, r_in_rg=r_in)

    # Outer disk asymptotic power law: T_eff(r) ~ r^(-3/4) for r >> r_in.
    r1 = 1.0e5
    r2 = 1.0e6
    t1 = shakura_sunyaev_temp_k(r1, m_bh, mdot)
    t2 = shakura_sunyaev_temp_k(r2, m_bh, mdot)
    slope = math.log(t2 / t1) / math.log(r2 / r1)
    assert slope == pytest.approx(-0.75, rel=1e-3)
    assert t2 / t1 == pytest.approx(10.0 ** (-0.75), rel=1e-2)

    # Exact M_BH^(-1/2) and Mdot^(1/4) scaling at fixed r/r_g and r_in/r_g.
    t_ref = shakura_sunyaev_temp_k(20.0, m_bh, mdot)
    assert shakura_sunyaev_temp_k(20.0, 4.0 * m_bh, mdot) == pytest.approx(0.5 * t_ref, rel=1e-15)
    assert shakura_sunyaev_temp_k(20.0, m_bh, 16.0 * mdot) == pytest.approx(2.0 * t_ref, rel=1e-15)

    # Physical order-of-magnitude checks:
    # 10^8 Msun quasar at 1 Msun/yr peaks in UV (~1.5e5 K).
    t_qso_peak = shakura_sunyaev_temp_k((49.0 / 36.0) * 6.0, 1.0e8, 1.0)
    assert 1.0e5 < t_qso_peak < 2.0e5
    # 10 Msun X-ray binary at 10^-8 Msun/yr peaks in soft X-rays (~3.5e6 K ~ 0.3 keV).
    t_xrb_peak = shakura_sunyaev_temp_k((49.0 / 36.0) * 6.0, 10.0, 1.0e-8)
    assert 3.0e6 < t_xrb_peak < 4.0e6


def test_barvainis87_dust_sublimation_reference_and_scaling() -> None:
    # Exact pivot: L_UV = 10^46 erg/s, T_sub = 1500 K -> 1.3 pc.
    r_pivot = barvainis87_dust_sublimation_pc(BARVAINIS87_L_UV_PIVOT_ERG_S)
    assert r_pivot == pytest.approx(BARVAINIS87_R_SUB_NORM_PC, rel=1e-15)

    # Exact L_UV^(1/2) scaling.
    assert barvainis87_dust_sublimation_pc(4.0e46) == pytest.approx(2.0 * r_pivot, rel=1e-15)
    assert barvainis87_dust_sublimation_pc(1.0e44) == pytest.approx(0.1 * r_pivot, rel=1e-15)

    # Exact T_sub^(-2.8) scaling.
    t_cool = 1000.0
    t_hot = 1800.0
    r_cool = barvainis87_dust_sublimation_pc(BARVAINIS87_L_UV_PIVOT_ERG_S, t_sub_k=t_cool)
    r_hot = barvainis87_dust_sublimation_pc(BARVAINIS87_L_UV_PIVOT_ERG_S, t_sub_k=t_hot)
    assert r_cool == pytest.approx(
        BARVAINIS87_R_SUB_NORM_PC * ((t_cool / BARVAINIS87_T_SUB_PIVOT_K) ** BARVAINIS87_T_SUB_EXP),
        rel=1e-15,
    )
    assert r_hot == pytest.approx(
        BARVAINIS87_R_SUB_NORM_PC * ((t_hot / BARVAINIS87_T_SUB_PIVOT_K) ** BARVAINIS87_T_SUB_EXP),
        rel=1e-15,
    )
    assert r_cool > r_pivot > r_hot


def test_integer_inputs_accepted() -> None:
    assert gravitational_radius_cm(10) > 0.0
    assert kerr_isco_radius_rg(0) == 6.0
    assert kerr_radiative_efficiency(0) == pytest.approx(1.0 - math.sqrt(8.0 / 9.0), rel=1e-15)
    assert shakura_sunyaev_temp_k(10, 100000000, 1, r_in_rg=6) > 0.0
    assert barvainis87_dust_sublimation_pc(10**46, t_sub_k=1500) == pytest.approx(1.3, rel=1e-15)


def test_non_finite_domain_spin_and_boolean_guards() -> None:
    non_finite = (float("nan"), float("inf"), float("-inf"))

    # Positive black-hole mass guards.
    for bad in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="m_bh_msun"):
            gravitational_radius_cm(bad)
        with pytest.raises(ValueError, match="m_bh_msun"):
            shakura_sunyaev_temp_k(10.0, bad, 1.0)

    # Kerr spin strictly in (-1, 1).
    for bad_spin in (-1.0, 1.0, -1.5, 1.5, *non_finite):
        with pytest.raises(ValueError, match="spin_a"):
            kerr_isco_radius_rg(bad_spin)
        with pytest.raises(ValueError, match="spin_a"):
            kerr_radiative_efficiency(bad_spin)

    # Shakura-Sunyaev radius, inner edge, and accretion rate guards.
    for bad_pos in (0.0, -5.0, *non_finite):
        with pytest.raises(ValueError, match="r_rg"):
            shakura_sunyaev_temp_k(bad_pos, 1.0e8, 1.0)
        with pytest.raises(ValueError, match="r_in_rg"):
            shakura_sunyaev_temp_k(10.0, 1.0e8, 1.0, r_in_rg=bad_pos)
    for bad_mdot in (-0.1, *non_finite):
        with pytest.raises(ValueError, match="mdot_msun_yr"):
            shakura_sunyaev_temp_k(10.0, 1.0e8, bad_mdot)
    with pytest.raises(ValueError, match="r_rg"):
        shakura_sunyaev_temp_k(5.99, 1.0e8, 1.0, r_in_rg=6.0)

    # Barvainis (1987) positive luminosity and sublimation temperature guards.
    for bad_pos in (0.0, -1.0e45, *non_finite):
        with pytest.raises(ValueError, match="l_uv_erg_s"):
            barvainis87_dust_sublimation_pc(bad_pos)
        with pytest.raises(ValueError, match="t_sub_k"):
            barvainis87_dust_sublimation_pc(1.0e46, t_sub_k=bad_pos)

    # Strict boolean and non-real type rejection across all public functions.
    for bad_type in (True, False, "1.0", None, 1 + 2j):
        with pytest.raises(ValueError, match="m_bh_msun"):
            gravitational_radius_cm(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="spin_a"):
            kerr_isco_radius_rg(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="spin_a"):
            kerr_radiative_efficiency(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="r_rg"):
            shakura_sunyaev_temp_k(bad_type, 1.0e8, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="m_bh_msun"):
            shakura_sunyaev_temp_k(10.0, bad_type, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="mdot_msun_yr"):
            shakura_sunyaev_temp_k(10.0, 1.0e8, bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="r_in_rg"):
            shakura_sunyaev_temp_k(10.0, 1.0e8, 1.0, r_in_rg=bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="l_uv_erg_s"):
            barvainis87_dust_sublimation_pc(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="t_sub_k"):
            barvainis87_dust_sublimation_pc(1.0e46, t_sub_k=bad_type)  # type: ignore[arg-type]
