"""Unit tests for pure-Python Sérsic (1968) galaxy morphology and concentration utilities."""

from __future__ import annotations

import math
from typing import Any, Callable

import pytest

from cgs_client.sersic_morphology import (
    SERSIC_BN_SWITCH_N,
    SERSIC_N_MIN,
    axis_ratio_from_ellipticity,
    ellipticity_from_axis_ratio,
    kron_aperture_radius_factor,
    sersic_bn,
    sersic_intensity,
    sersic_mean_effective_sb_ratio,
    sersic_total_luminosity,
)


class _FakeBool_:
    """Minimal stand-in for numpy.bool_ to test bool-like rejection without numpy."""


_FakeBool_.__name__ = "bool_"


def _simpson_integrate(
    fn: Callable[[float], float],
    a: float,
    b: float,
    n: int = 2000,
) -> float:
    """Composite Simpson's rule on [a, b] with even subinterval count n."""
    assert n > 0 and n % 2 == 0
    h = (b - a) / n
    total = fn(a) + fn(b)
    for i in range(1, n):
        coeff = 4.0 if (i % 2 == 1) else 2.0
        total += coeff * fn(a + i * h)
    return total * (h / 3.0)


def _regularized_lower_inc_gamma(a: float, x: float) -> float:
    """Compute P(a, x) = gamma(a, x) / Gamma(a) via power series for a > 0, x > 0."""
    term = 1.0 / a
    total = term
    for k in range(1, 400):
        term *= x / (a + k)
        total += term
        if term < 1e-16 * total:
            break
    return math.exp(a * math.log(x) - x - math.lgamma(a)) * total


# ---------------------------------------------------------------------------
# sersic_bn tests
# ---------------------------------------------------------------------------


class TestSersicBn:
    def test_canonical_literature_benchmarks(self) -> None:
        # Gaussian (n = 0.5): exact b_0.5 = ln(2) = 0.69314718...
        assert sersic_bn(0.5) == pytest.approx(math.log(2.0), rel=5e-4)
        # Exponential disk (n = 1): exact b_1 = 1.67834699...
        assert sersic_bn(1.0) == pytest.approx(1.67835, rel=5e-5)
        # Intermediate (n = 2): exact b_2 = 3.67206075...
        assert sersic_bn(2.0) == pytest.approx(3.67206, rel=5e-6)
        # de Vaucouleurs (n = 4): exact b_4 = 7.66924944...
        assert sersic_bn(4.0) == pytest.approx(7.66925, rel=1e-6)

    @pytest.mark.parametrize(
        ("n", "max_half_light_err"),
        [
            (0.1, 2.0e-2),
            (0.2, 5.0e-3),
            (0.3, 5.0e-4),
            (0.35, 2.0e-4),
            (0.36, 5.0e-4),
            (0.5, 5.0e-4),
            (1.0, 5.0e-5),
            (2.0, 5.0e-6),
            (4.0, 5.0e-7),
            (8.0, 1.0e-7),
            (10.0, 1.0e-7),
        ],
    )
    def test_solves_half_light_incomplete_gamma(
        self, n: float, max_half_light_err: float
    ) -> None:
        b_n = sersic_bn(n)
        assert b_n > 0.0
        frac = _regularized_lower_inc_gamma(2.0 * n, b_n)
        assert abs(frac - 0.5) < max_half_light_err

    def test_monotonicity_and_continuity_across_switch(self) -> None:
        grid = [0.1, 0.15, 0.2, 0.25, 0.3, 0.35, 0.359, 0.36, 0.361, 0.5, 1.0, 2.0, 4.0, 8.0]
        values = [sersic_bn(n) for n in grid]
        for prev, curr in zip(values, values[1:]):
            assert curr > prev

        # Smooth transition across MacArthur+ (2003) -> Ciotti & Bertin (1999) boundary
        b_below = sersic_bn(SERSIC_BN_SWITCH_N - 1e-4)
        b_at = sersic_bn(SERSIC_BN_SWITCH_N)
        assert b_below < b_at
        assert abs(b_at - b_below) / b_at < 2e-3


# ---------------------------------------------------------------------------
# sersic_intensity tests
# ---------------------------------------------------------------------------


class TestSersicIntensity:
    @pytest.mark.parametrize("n", [0.1, 0.35, 0.5, 1.0, 2.0, 4.0, 8.0])
    def test_exact_at_effective_radius_and_center(self, n: float) -> None:
        i_e = 2.5
        r_e = 4.2
        assert sersic_intensity(r_e, i_e, r_e, n) == i_e
        assert sersic_intensity(0.0, i_e, r_e, n) == pytest.approx(
            i_e * math.exp(sersic_bn(n)), rel=1e-14
        )

    def test_special_case_profiles(self) -> None:
        i_e = 1.7
        r_e = 3.0
        r = 5.1

        # Gaussian (n = 0.5)
        b_half = sersic_bn(0.5)
        expected_gauss = i_e * math.exp(-b_half * ((r / r_e) ** 2 - 1.0))
        assert sersic_intensity(r, i_e, r_e, 0.5) == pytest.approx(expected_gauss, rel=1e-14)

        # Exponential disk (n = 1.0)
        b_one = sersic_bn(1.0)
        expected_exp = i_e * math.exp(-b_one * (r / r_e - 1.0))
        assert sersic_intensity(r, i_e, r_e, 1.0) == pytest.approx(expected_exp, rel=1e-14)

        # de Vaucouleurs r^(1/4) (n = 4.0)
        b_four = sersic_bn(4.0)
        expected_dev = i_e * math.exp(-b_four * ((r / r_e) ** 0.25 - 1.0))
        assert sersic_intensity(r, i_e, r_e, 4.0) == pytest.approx(expected_dev, rel=1e-14)

    def test_strictly_decreasing_and_large_radius_underflow_safe(self) -> None:
        radii = [0.0, 0.1, 0.5, 1.0, 2.0, 5.0, 15.0]
        vals = [sersic_intensity(r, 10.0, 2.0, 2.0) for r in radii]
        for prev, curr in zip(vals, vals[1:]):
            assert curr < prev

        # Extreme radius must cleanly underflow to 0.0 without OverflowError
        assert sersic_intensity(1e300, 1.0, 1.0, 0.5) == 0.0
        assert sersic_intensity(1e300, 1.0, 1.0, 1.0) == 0.0

    def test_extreme_dynamic_range_log_space_stability(self) -> None:
        # Tiny r / r_e quotient would underflow to 0 if divided before log
        tiny_ratio_i = sersic_intensity(1e-300, 1.0, 1e300, 4.0)
        assert tiny_ratio_i == pytest.approx(math.exp(sersic_bn(4.0)), rel=1e-12)

        # Large i_e combined with large negative exponent stays finite & non-zero
        large_ie_i = sersic_intensity(450.0, 1e300, 1.0, 1.0)
        expected_large_ie = math.exp(math.log(1e300) - sersic_bn(1.0) * (450.0 - 1.0))
        assert large_ie_i == pytest.approx(expected_large_ie, rel=1e-12)
        assert large_ie_i > 0.0

        # Small i_e combined with large central b_n stays finite without exp(b_n) overflow
        center_large_n = sersic_intensity(0.0, 1e-100, 1.0, 400.0)
        expected_center = math.exp(math.log(1e-100) + sersic_bn(400.0))
        assert center_large_n == pytest.approx(expected_center, rel=1e-12)
        assert math.isfinite(center_large_n)


# ---------------------------------------------------------------------------
# sersic_total_luminosity and 2D radial integration tests
# ---------------------------------------------------------------------------


class TestSersicTotalLuminosity:
    @pytest.mark.parametrize(
        ("n", "r_max_mult"),
        [
            (0.5, 8.0),
            (1.0, 25.0),
            (2.0, 120.0),
        ],
    )
    def test_2d_numerical_integral_matches_analytic_total_luminosity(
        self, n: float, r_max_mult: float
    ) -> None:
        i_e = 1.5
        r_e = 3.2

        # Integrate with variable substitution u = r^(1/n) -> r = u^n,
        # 2 pi r dr = 2 pi n u^(2n - 1) du (non-zero constant pi at u = 0 for n = 0.5).
        u_max = (r_max_mult * r_e) ** (1.0 / n)

        def transformed(u: float) -> float:
            if u == 0.0:
                if n == 0.5:
                    return math.pi * sersic_intensity(0.0, i_e, r_e, n)
                return 0.0
            r = u**n
            return 2.0 * math.pi * n * (u ** (2.0 * n - 1.0)) * sersic_intensity(r, i_e, r_e, n)

        l_num = _simpson_integrate(transformed, 0.0, u_max, n=4000)
        l_ana = sersic_total_luminosity(i_e, r_e, n)
        assert l_num == pytest.approx(l_ana, rel=1e-7)

    @pytest.mark.parametrize(
        ("n", "rel_tol"),
        [
            (0.5, 5e-4),
            (1.0, 5e-5),
            (2.0, 1e-5),
            (4.0, 2e-6),
        ],
    )
    def test_exact_half_light_radius_property(self, n: float, rel_tol: float) -> None:
        i_e = 2.0
        r_e = 4.5
        u_re = r_e ** (1.0 / n)

        def transformed(u: float) -> float:
            if u == 0.0:
                if n == 0.5:
                    return math.pi * sersic_intensity(0.0, i_e, r_e, n)
                return 0.0
            r = u**n
            return 2.0 * math.pi * n * (u ** (2.0 * n - 1.0)) * sersic_intensity(r, i_e, r_e, n)

        l_half_num = _simpson_integrate(transformed, 0.0, u_re, n=4000)
        l_tot = sersic_total_luminosity(i_e, r_e, n)
        assert l_half_num / l_tot == pytest.approx(0.5, rel=rel_tol)

    def test_scaling_with_axis_ratio_and_large_n_no_overflow(self) -> None:
        l_circ = sersic_total_luminosity(3.0, 2.5, 4.0, axis_ratio_q=1.0)
        l_ellip = sersic_total_luminosity(3.0, 2.5, 4.0, axis_ratio_q=0.6)
        assert l_ellip == pytest.approx(0.6 * l_circ, rel=1e-14)

        # Log-space lgamma formulation must not overflow at large n (where Gamma(2n) > 1e308)
        for large_n in (50.0, 100.0, 250.0):
            l_large = sersic_total_luminosity(1.0, 1.0, large_n)
            assert math.isfinite(l_large) and l_large > 0.0


# ---------------------------------------------------------------------------
# sersic_mean_effective_sb_ratio tests
# ---------------------------------------------------------------------------


class TestSersicMeanEffectiveSbRatio:
    def test_benchmarks_and_identity_with_total_luminosity(self) -> None:
        # Exponential disk (n = 1): <I>_e / I_e = e^{b_1} / b_1^2 ~ 1.90165
        assert sersic_mean_effective_sb_ratio(1.0) == pytest.approx(1.90165, rel=1e-4)
        # de Vaucouleurs (n = 4): <I>_e / I_e ~ 3.60728
        assert sersic_mean_effective_sb_ratio(4.0) == pytest.approx(3.60728, rel=1e-4)

        # Exact algebraic identity: <I>_e / I_e == L_tot / (2 pi q r_e^2 I_e)
        for n in (0.2, 0.5, 1.0, 2.0, 4.0, 8.0):
            i_e, r_e, q = 3.5, 2.2, 0.75
            l_tot = sersic_total_luminosity(i_e, r_e, n, axis_ratio_q=q)
            expected = l_tot / (2.0 * math.pi * q * r_e * r_e * i_e)
            assert sersic_mean_effective_sb_ratio(n) == pytest.approx(expected, rel=1e-13)

    def test_monotonic_and_large_n_safe(self) -> None:
        ratios = [sersic_mean_effective_sb_ratio(n) for n in (0.5, 1.0, 2.0, 4.0, 8.0, 100.0)]
        for prev, curr in zip(ratios, ratios[1:]):
            assert curr > prev
            assert math.isfinite(curr)


# ---------------------------------------------------------------------------
# Ellipticity / axis-ratio conversion tests
# ---------------------------------------------------------------------------


class TestEllipticityAxisRatio:
    @pytest.mark.parametrize("q", [0.05, 0.25, 0.5, 0.75, 0.99, 1.0])
    def test_exact_round_trip_from_q(self, q: float) -> None:
        eps = ellipticity_from_axis_ratio(q)
        assert eps == pytest.approx(1.0 - q, abs=1e-15)
        assert axis_ratio_from_ellipticity(eps) == pytest.approx(q, abs=1e-15)

    @pytest.mark.parametrize("eps", [0.0, 0.1, 0.4, 0.7, 0.95])
    def test_exact_round_trip_from_ellipticity(self, eps: float) -> None:
        q = axis_ratio_from_ellipticity(eps)
        assert q == pytest.approx(1.0 - eps, abs=1e-15)
        assert ellipticity_from_axis_ratio(q) == pytest.approx(eps, abs=1e-15)

    def test_circular_boundary(self) -> None:
        assert ellipticity_from_axis_ratio(1.0) == 0.0
        assert axis_ratio_from_ellipticity(0.0) == 1.0


# ---------------------------------------------------------------------------
# kron_aperture_radius_factor tests
# ---------------------------------------------------------------------------


class TestKronApertureRadiusFactor:
    def test_exponential_disk_exact_relation_and_benchmarks(self) -> None:
        # For n = 1: Gamma(3) / (b_1 * Gamma(2)) = 2 / b_1 ~ 1.1916
        b_1 = sersic_bn(1.0)
        assert kron_aperture_radius_factor(1.0) == pytest.approx(2.0 / b_1, rel=1e-14)
        assert kron_aperture_radius_factor(1.0) == pytest.approx(1.1916, rel=1e-4)

        # de Vaucouleurs (n = 4): Graham & Driver (2005) R_1 / R_e ~ 2.2894
        assert kron_aperture_radius_factor(4.0) == pytest.approx(2.28936, rel=1e-4)

    @pytest.mark.parametrize(
        ("n", "r_max_mult"),
        [
            (0.5, 8.0),
            (1.0, 25.0),
            (2.0, 120.0),
        ],
    )
    def test_matches_numerical_first_moment_integral(
        self, n: float, r_max_mult: float
    ) -> None:
        i_e = 1.0
        r_e = 2.5
        if n <= 1.0:
            r_max = r_max_mult * r_e

            def num_r(r: float) -> float:
                return r * 2.0 * math.pi * r * sersic_intensity(r, i_e, r_e, n)

            def den_r(r: float) -> float:
                return 2.0 * math.pi * r * sersic_intensity(r, i_e, r_e, n)

            r1_num = _simpson_integrate(num_r, 0.0, r_max, n=4000) / _simpson_integrate(
                den_r, 0.0, r_max, n=4000
            )
        else:
            u_max = (r_max_mult * r_e) ** (1.0 / n)

            def num_integrand(u: float) -> float:
                if u == 0.0:
                    return 0.0
                r = u**n
                return (
                    2.0
                    * math.pi
                    * n
                    * (u ** (3.0 * n - 1.0))
                    * sersic_intensity(r, i_e, r_e, n)
                )

            def den_integrand(u: float) -> float:
                if u == 0.0:
                    return 0.0
                r = u**n
                return (
                    2.0
                    * math.pi
                    * n
                    * (u ** (2.0 * n - 1.0))
                    * sersic_intensity(r, i_e, r_e, n)
                )

            r1_num = _simpson_integrate(
                num_integrand, 0.0, u_max, n=4000
            ) / _simpson_integrate(den_integrand, 0.0, u_max, n=4000)
        assert r1_num / r_e == pytest.approx(kron_aperture_radius_factor(n), rel=1e-6)

    def test_monotonic_and_large_n_safe(self) -> None:
        vals = [kron_aperture_radius_factor(n) for n in (0.5, 1.0, 2.0, 4.0, 8.0, 50.0)]
        for prev, curr in zip(vals, vals[1:]):
            assert curr > prev
            assert math.isfinite(curr)


# ---------------------------------------------------------------------------
# Strict input validation tests (booleans, non-finite, sign/domain)
# ---------------------------------------------------------------------------


class TestInputValidation:
    @pytest.mark.parametrize(
        "bad_val",
        [True, False, _FakeBool_(), float("nan"), float("inf"), float("-inf"), "1.0", None],
    )
    def test_rejects_booleans_non_finite_and_non_real(self, bad_val: Any) -> None:
        with pytest.raises(ValueError):
            sersic_bn(bad_val)
        with pytest.raises(ValueError):
            sersic_intensity(bad_val, 1.0, 1.0, 1.0)
        with pytest.raises(ValueError):
            sersic_intensity(1.0, bad_val, 1.0, 1.0)
        with pytest.raises(ValueError):
            sersic_intensity(1.0, 1.0, bad_val, 1.0)
        with pytest.raises(ValueError):
            sersic_intensity(1.0, 1.0, 1.0, bad_val)
        with pytest.raises(ValueError):
            sersic_total_luminosity(bad_val, 1.0, 1.0)
        with pytest.raises(ValueError):
            sersic_total_luminosity(1.0, bad_val, 1.0)
        with pytest.raises(ValueError):
            sersic_total_luminosity(1.0, 1.0, bad_val)
        with pytest.raises(ValueError):
            sersic_total_luminosity(1.0, 1.0, 1.0, axis_ratio_q=bad_val)
        with pytest.raises(ValueError):
            sersic_mean_effective_sb_ratio(bad_val)
        with pytest.raises(ValueError):
            ellipticity_from_axis_ratio(bad_val)
        with pytest.raises(ValueError):
            axis_ratio_from_ellipticity(bad_val)
        with pytest.raises(ValueError):
            kron_aperture_radius_factor(bad_val)

    def test_domain_and_sign_guards(self) -> None:
        # Sérsic index must satisfy n >= SERSIC_N_MIN (0.1)
        for bad_n in (-1.0, 0.0, 0.05, SERSIC_N_MIN - 1e-6):
            with pytest.raises(ValueError, match="n must be"):
                sersic_bn(bad_n)
            with pytest.raises(ValueError, match="n must be"):
                sersic_intensity(1.0, 1.0, 1.0, bad_n)
            with pytest.raises(ValueError, match="n must be"):
                sersic_total_luminosity(1.0, 1.0, bad_n)
            with pytest.raises(ValueError, match="n must be"):
                sersic_mean_effective_sb_ratio(bad_n)
            with pytest.raises(ValueError, match="n must be"):
                kron_aperture_radius_factor(bad_n)

        # Radius must be non-negative; i_e and r_e must be strictly positive
        with pytest.raises(ValueError, match="r must be non-negative"):
            sersic_intensity(-0.1, 1.0, 1.0, 1.0)
        for bad_pos in (0.0, -1.0):
            with pytest.raises(ValueError, match="i_e must be strictly positive"):
                sersic_intensity(1.0, bad_pos, 1.0, 1.0)
            with pytest.raises(ValueError, match="r_e must be strictly positive"):
                sersic_intensity(1.0, 1.0, bad_pos, 1.0)
            with pytest.raises(ValueError, match="i_e must be strictly positive"):
                sersic_total_luminosity(bad_pos, 1.0, 1.0)
            with pytest.raises(ValueError, match="r_e must be strictly positive"):
                sersic_total_luminosity(1.0, bad_pos, 1.0)

        # Axis ratio q in (0, 1]
        for bad_q in (-0.5, 0.0, 1.0001, 2.0):
            with pytest.raises(ValueError, match="axis_ratio_q"):
                sersic_total_luminosity(1.0, 1.0, 1.0, axis_ratio_q=bad_q)
            with pytest.raises(ValueError, match="q must satisfy"):
                ellipticity_from_axis_ratio(bad_q)

        # Ellipticity in [0, 1)
        for bad_eps in (-0.01, 1.0, 1.5):
            with pytest.raises(ValueError, match="ellipticity must satisfy"):
                axis_ratio_from_ellipticity(bad_eps)
