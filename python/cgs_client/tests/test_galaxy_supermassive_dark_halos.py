"""Comprehensive tests for cgs_client.galaxy_supermassive_dark_halos."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError
from typing import Any

import pytest

from cgs_client.galaxy_supermassive_dark_halos import (
    DEFAULT_EINASTO_ALPHA,
    G_KPC_KMS2_MSUN,
    NFW_X_MAX,
    BurkertHaloProfile,
    EinastoHaloProfile,
    NFWOverdensityConversion,
    NFWVmaxSummary,
    burkert95_density,
    burkert95_enclosed_mass_msun,
    einasto_density,
    einasto_log_slope,
    nfw_convert_overdensity_mass,
    nfw_overdensity_conversion_summary,
    nfw_vmax_and_rmax,
    nfw_vmax_summary,
)


def _simpson_integrate_burkert_mass(
    r_max: float,
    rho0: float,
    r0: float,
    n_steps: int = 2000,
) -> float:
    """Composite Simpson's rule for int_0^{r_max} 4 pi r^2 rho(r) dr."""
    assert n_steps % 2 == 0
    h = r_max / n_steps
    total = 0.0
    for i in range(n_steps + 1):
        r = i * h
        integrand = 4.0 * math.pi * r * r * burkert95_density(r, rho0, r0)
        if i == 0 or i == n_steps:
            weight = 1.0
        elif i % 2 == 1:
            weight = 4.0
        else:
            weight = 2.0
        total += weight * integrand
    return total * h / 3.0


def _nfw_f_ref(c: float) -> float:
    """Reference f(c) = ln(1 + c) - c / (1 + c) for test assertions."""
    if c < 1.0e-4:
        return (c * c) * (0.5 - (2.0 / 3.0) * c + 0.75 * c * c - 0.8 * c**3)
    return math.log1p(c) - c / (1.0 + c)


# ---------------------------------------------------------------------------
# Burkert (1995) cored dark-matter profile tests
# ---------------------------------------------------------------------------


class TestBurkert95:
    def test_exact_anchor_points(self) -> None:
        rho0 = 3.5e7
        r0 = 8.0
        assert burkert95_density(0.0, rho0, r0) == rho0
        assert burkert95_density(r0, rho0, r0) == pytest.approx(rho0 / 4.0, rel=1e-15)
        assert burkert95_enclosed_mass_msun(0.0, rho0, r0) == 0.0

    def test_density_monotonically_decreasing_and_asymptotic_r_minus_3(self) -> None:
        rho0 = 1.2e7
        r0 = 5.0
        radii = [0.0, 0.1, 1.0, 5.0, 20.0, 100.0, 1000.0]
        densities = [burkert95_density(r, rho0, r0) for r in radii]
        assert all(densities[i] > densities[i + 1] for i in range(len(densities) - 1))

        # For x >> 1, rho(r) ~ rho0 / x^3
        x_big = 1.0e4
        rho_big = burkert95_density(x_big * r0, rho0, r0)
        expected = rho0 / (x_big**3)
        assert rho_big == pytest.approx(expected, rel=2.0 / x_big)

        # Overflow safety at enormous radius
        assert burkert95_density(1.0e200, rho0, r0) == 0.0

    @pytest.mark.parametrize("x", [1e-10, 1e-7, 1e-5, 1e-4, 5e-4, 9.99e-4])
    def test_enclosed_mass_small_radius_taylor_no_cancellation(self, x: float) -> None:
        rho0 = 2.0e7
        r0 = 10.0
        r = x * r0
        m = burkert95_enclosed_mass_msun(r, rho0, r0)
        leading = (4.0 * math.pi / 3.0) * rho0 * (r**3) * (1.0 - 0.75 * x)
        assert m > 0.0
        assert m == pytest.approx(leading, rel=1e-11)

    def test_enclosed_mass_continuity_across_taylor_boundary(self) -> None:
        rho0 = 5.0e7
        r0 = 4.0
        x_below = 5.0e-2 * (1.0 - 1.0e-6)
        x_above = 5.0e-2 * (1.0 + 1.0e-6)
        m_below = burkert95_enclosed_mass_msun(x_below * r0, rho0, r0)
        m_above = burkert95_enclosed_mass_msun(x_above * r0, rho0, r0)
        # Central derivative across the switch matches 4 pi r^2 rho(r) to < 1e-8.
        r_mid = 5.0e-2 * r0
        dr = (x_above - x_below) * r0
        expected_dm_dr = 4.0 * math.pi * r_mid * r_mid * burkert95_density(r_mid, rho0, r0)
        assert (m_above - m_below) / dr == pytest.approx(expected_dm_dr, rel=1e-8)

    @pytest.mark.parametrize("x", [1e-6, 1e-4, 5e-4, 0.01, 0.5, 1.0, 5.0, 50.0])
    def test_enclosed_mass_derivative_matches_4pi_r2_rho(self, x: float) -> None:
        rho0 = 4.0e7
        r0 = 6.0
        r = x * r0
        eps = 1.0e-6 * r
        dm_dr = (burkert95_enclosed_mass_msun(r + eps, rho0, r0) - burkert95_enclosed_mass_msun(r - eps, rho0, r0)) / (
            2.0 * eps
        )
        expected = 4.0 * math.pi * r * r * burkert95_density(r, rho0, r0)
        assert dm_dr == pytest.approx(expected, rel=1e-7)

    @pytest.mark.parametrize("x", [5e-4, 0.1, 1.0, 4.0, 20.0])
    def test_enclosed_mass_matches_simpson_quadrature(self, x: float) -> None:
        rho0 = 1.8e7
        r0 = 7.5
        r = x * r0
        m_analytic = burkert95_enclosed_mass_msun(r, rho0, r0)
        m_quad = _simpson_integrate_burkert_mass(r, rho0, r0, n_steps=4000)
        assert m_analytic == pytest.approx(m_quad, rel=1e-8)

    def test_burkert_profile_dataclass(self) -> None:
        halo = BurkertHaloProfile(rho0_msun_kpc3=3.0e7, r0_kpc=5)
        assert isinstance(halo.r0_kpc, float)
        assert halo.density(0.0) == 3.0e7
        assert halo.density(5.0) == pytest.approx(3.0e7 / 4.0, rel=1e-15)
        assert halo.enclosed_mass_msun(5.0) == burkert95_enclosed_mass_msun(5.0, 3.0e7, 5.0)
        assert halo.circular_velocity_kms(0.0) == 0.0
        vc_5 = halo.circular_velocity_kms(5.0)
        expected_vc = math.sqrt(G_KPC_KMS2_MSUN * halo.enclosed_mass_msun(5.0) / 5.0)
        assert vc_5 == pytest.approx(expected_vc, rel=1e-15)
        with pytest.raises(FrozenInstanceError):
            halo.r0_kpc = 10.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Einasto (1965) / Navarro et al. (2004) profile tests
# ---------------------------------------------------------------------------


class TestEinasto:
    @pytest.mark.parametrize("alpha_e", [0.12, DEFAULT_EINASTO_ALPHA, 0.25, 0.5])
    def test_exact_r_minus2_anchors(self, alpha_e: float) -> None:
        rho_m2 = 6.5e6
        r_m2 = 22.0
        assert einasto_density(r_m2, rho_m2, r_m2, alpha_e=alpha_e) == rho_m2
        assert einasto_log_slope(r_m2, r_m2, alpha_e=alpha_e) == -2.0

    @pytest.mark.parametrize("alpha_e", [0.12, 0.18, 0.3, 0.6])
    @pytest.mark.parametrize("x", [0.05, 0.3, 1.0, 3.0, 15.0])
    def test_log_slope_matches_central_finite_difference(
        self,
        alpha_e: float,
        x: float,
    ) -> None:
        rho_m2 = 2.0e6
        r_m2 = 15.0
        r = x * r_m2
        eps = 1.0e-5
        ln_rho_plus = math.log(einasto_density(r * (1.0 + eps), rho_m2, r_m2, alpha_e=alpha_e))
        ln_rho_minus = math.log(einasto_density(r * (1.0 - eps), rho_m2, r_m2, alpha_e=alpha_e))
        fd_slope = (ln_rho_plus - ln_rho_minus) / math.log((1.0 + eps) / (1.0 - eps))
        exact_slope = einasto_log_slope(r, r_m2, alpha_e=alpha_e)
        assert exact_slope == pytest.approx(fd_slope, rel=1e-9)

    def test_slope_monotonicity_and_curvature_with_alpha(self) -> None:
        r_m2 = 20.0
        # Shallower than -2 inside r_{-2}, steeper outside r_{-2}
        assert -2.0 < einasto_log_slope(5.0, r_m2) < 0.0
        assert einasto_log_slope(80.0, r_m2) < -2.0
        # Larger alpha_e curves faster: shallower inside, steeper outside
        assert einasto_log_slope(5.0, r_m2, alpha_e=0.30) > einasto_log_slope(5.0, r_m2, alpha_e=0.15)
        assert einasto_log_slope(80.0, r_m2, alpha_e=0.30) < einasto_log_slope(80.0, r_m2, alpha_e=0.15)

    def test_einasto_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflows"):
            einasto_density(1.0e-200, 1.0e6, 1.0, alpha_e=1.0e-3)

    def test_einasto_profile_dataclass(self) -> None:
        halo = EinastoHaloProfile(rho_minus2_msun_kpc3=5.0e6, r_minus2_kpc=18.0)
        assert halo.alpha_e == DEFAULT_EINASTO_ALPHA
        assert halo.density(18.0) == 5.0e6
        assert halo.log_slope(18.0) == -2.0
        with pytest.raises(FrozenInstanceError):
            halo.alpha_e = 0.25  # type: ignore[misc]


# ---------------------------------------------------------------------------
# NFW V_max / R_max tests
# ---------------------------------------------------------------------------


class TestNFWVmaxRmax:
    @pytest.mark.parametrize(
        "c200",
        [1.0e-5, 1.0e-2, 0.5, 1.0, NFW_X_MAX, 5.0, 10.0, 30.0, 100.0],
    )
    def test_vmax_ge_v200_for_all_concentrations(self, c200: float) -> None:
        m200 = 1.0e12
        r200 = 200.0
        v200 = math.sqrt(G_KPC_KMS2_MSUN * m200 / r200)
        v_max, r_max = nfw_vmax_and_rmax(m200, r200, c200)
        assert v_max >= v200
        assert r_max == pytest.approx(NFW_X_MAX * (r200 / c200), rel=1e-15)

    def test_exact_equality_at_c200_equals_x_max(self) -> None:
        m200 = 1.0e12
        r200 = 200.0
        v200 = math.sqrt(G_KPC_KMS2_MSUN * m200 / r200)
        v_max, r_max = nfw_vmax_and_rmax(m200, r200, NFW_X_MAX)
        assert v_max == pytest.approx(v200, rel=1e-15)
        assert r_max == pytest.approx(r200, rel=1e-15)

    def test_vmax_is_true_peak_of_nfw_circular_velocity(self) -> None:
        m200 = 1.0e12
        r200 = 210.0
        c200 = 10.0
        v_max, r_max = nfw_vmax_and_rmax(m200, r200, c200)
        r_s = r200 / c200
        f_c = _nfw_f_ref(c200)
        for factor in (0.5, 0.9, 0.99, 1.01, 1.1, 2.0):
            r = factor * r_max
            x = r / r_s
            m_enc = m200 * (_nfw_f_ref(x) / f_c)
            v_c = math.sqrt(G_KPC_KMS2_MSUN * m_enc / r)
            assert v_c < v_max

    def test_nfw_vmax_summary_dataclass(self) -> None:
        summary = nfw_vmax_summary(1.0e12, 200.0, 10.0)
        assert isinstance(summary, NFWVmaxSummary)
        assert summary.r_s_kpc == pytest.approx(20.0, rel=1e-15)
        assert summary.r_max_kpc == pytest.approx(20.0 * NFW_X_MAX, rel=1e-15)
        assert summary.vmax_to_v200 > 1.0
        assert summary.v_max_kms == pytest.approx(summary.v200_kms * summary.vmax_to_v200, rel=1e-15)
        with pytest.raises(FrozenInstanceError):
            summary.c200 = 12.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# NFW overdensity mass conversion (Hu & Kravtsov 2003, Appendix C) tests
# ---------------------------------------------------------------------------


class TestNFWOverdensityConversion:
    def test_exact_identity_when_delta_equal(self) -> None:
        m2, c2 = nfw_convert_overdensity_mass(1.0e14, 4.5, 200.0, 200.0)
        assert m2 == 1.0e14
        assert c2 == 4.5

    @pytest.mark.parametrize(
        ("c1", "delta1", "delta2"),
        [
            (4.0, 200.0, 500.0),
            (5.0, 200.0, 500.0),
            (10.0, 200.0, 500.0),
            (5.0, 200.0, 2500.0),
            (5.0, 200.0, 100.0),
            (8.0, 500.0, 200.0),
            (1.0e-5, 200.0, 500.0),
            (100.0, 200.0, 500.0),
            (5.0, 200.0, 2.0e5),
            (5.0, 200.0, 0.2),
        ],
    )
    def test_exact_hu_kravtsov_governing_equations(
        self,
        c1: float,
        delta1: float,
        delta2: float,
    ) -> None:
        m1 = 3.0e14
        m2, c2 = nfw_convert_overdensity_mass(m1, c1, delta1, delta2)

        lhs = m2 / m1
        rhs_density = (delta2 / delta1) * ((c2 / c1) ** 3)
        rhs_nfw = _nfw_f_ref(c2) / _nfw_f_ref(c1)

        assert lhs == pytest.approx(rhs_density, rel=1e-11)
        assert lhs == pytest.approx(rhs_nfw, rel=1e-11)

        if delta2 > delta1:
            assert m2 < m1
            assert c2 < c1
        else:
            assert m2 > m1
            assert c2 > c1

    def test_round_trip_200_500_200_and_transitivity(self) -> None:
        m200 = 5.0e14
        c200 = 5.0
        m500, c500 = nfw_convert_overdensity_mass(m200, c200, 200.0, 500.0)
        assert m500 < m200
        # Standard cluster benchmark for c200 = 5: M500 / M200 ~ 0.722
        assert 0.70 < m500 / m200 < 0.74

        m200_rt, c200_rt = nfw_convert_overdensity_mass(m500, c500, 500.0, 200.0)
        assert m200_rt == pytest.approx(m200, rel=1e-12)
        assert c200_rt == pytest.approx(c200, rel=1e-12)

        # Transitivity: 200 -> 500 -> 2500 matches 200 -> 2500
        m2500_step, c2500_step = nfw_convert_overdensity_mass(m500, c500, 500.0, 2500.0)
        m2500_direct, c2500_direct = nfw_convert_overdensity_mass(m200, c200, 200.0, 2500.0)
        assert m2500_step == pytest.approx(m2500_direct, rel=1e-11)
        assert c2500_step == pytest.approx(c2500_direct, rel=1e-11)

    def test_overdensity_conversion_summary_dataclass(self) -> None:
        conv = nfw_overdensity_conversion_summary(1.0e14, 5.0, 200.0, 500.0)
        assert isinstance(conv, NFWOverdensityConversion)
        assert conv.mass_ratio == pytest.approx(conv.m_delta2_msun / 1.0e14, rel=1e-15)
        assert conv.radius_ratio == pytest.approx(conv.c_delta2 / 5.0, rel=1e-15)
        with pytest.raises(FrozenInstanceError):
            conv.delta2 = 1000.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation tests
# ---------------------------------------------------------------------------


class TestValidation:
    @pytest.mark.parametrize("bad", [-1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
    def test_burkert_rejects_invalid_radius(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            burkert95_density(bad, 1.0e7, 5.0)
        with pytest.raises(ValueError):
            burkert95_enclosed_mass_msun(bad, 1.0e7, 5.0)

    @pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, True, False, "5", None])
    def test_positive_parameter_rejection(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            burkert95_density(1.0, bad, 5.0)
        with pytest.raises(ValueError):
            burkert95_density(1.0, 1.0e7, bad)
        with pytest.raises(ValueError):
            burkert95_enclosed_mass_msun(1.0, bad, 5.0)
        with pytest.raises(ValueError):
            burkert95_enclosed_mass_msun(1.0, 1.0e7, bad)
        with pytest.raises(ValueError):
            einasto_density(bad, 1.0e6, 20.0)
        with pytest.raises(ValueError):
            einasto_density(10.0, bad, 20.0)
        with pytest.raises(ValueError):
            einasto_density(10.0, 1.0e6, bad)
        with pytest.raises(ValueError):
            einasto_density(10.0, 1.0e6, 20.0, alpha_e=bad)
        with pytest.raises(ValueError):
            einasto_log_slope(bad, 20.0)
        with pytest.raises(ValueError):
            einasto_log_slope(10.0, bad)
        with pytest.raises(ValueError):
            einasto_log_slope(10.0, 20.0, alpha_e=bad)
        with pytest.raises(ValueError):
            nfw_vmax_and_rmax(bad, 200.0, 10.0)
        with pytest.raises(ValueError):
            nfw_vmax_and_rmax(1.0e12, bad, 10.0)
        with pytest.raises(ValueError):
            nfw_vmax_and_rmax(1.0e12, 200.0, bad)
        with pytest.raises(ValueError):
            nfw_convert_overdensity_mass(bad, 5.0, 200.0, 500.0)
        with pytest.raises(ValueError):
            nfw_convert_overdensity_mass(1.0e14, bad, 200.0, 500.0)
        with pytest.raises(ValueError):
            nfw_convert_overdensity_mass(1.0e14, 5.0, bad, 500.0)
        with pytest.raises(ValueError):
            nfw_convert_overdensity_mass(1.0e14, 5.0, 200.0, bad)
        with pytest.raises(ValueError):
            BurkertHaloProfile(bad, 5.0)
        with pytest.raises(ValueError):
            EinastoHaloProfile(1.0e6, 20.0, alpha_e=bad)
