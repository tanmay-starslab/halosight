"""Tests for cgs_client.galaxy_clustering."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.galaxy_clustering import (
    DEFAULT_CLUSTERING_GAMMA,
    KAISER_MONOPOLE_LINEAR_COEFF,
    KAISER_MONOPOLE_QUAD_COEFF,
    KAISER_QUADRUPOLE_LINEAR_COEFF,
    KAISER_QUADRUPOLE_QUAD_COEFF,
    Z11_LSTAR_R0_MPC_H,
    KaiserRSDSummary,
    PowerLawClusteringSummary,
    correlation_bias_ratio,
    kaiser87_quadrupole_to_monopole,
    kaiser87_rsd_boost,
    landy_szalay_estimator,
    powerlaw_xi_r,
    projected_wp_powerlaw_mpc,
    r0_from_projected_wp_mpc,
)


def _simpson_abel_wp(r_p: float, r0: float, gamma: float, *, n_steps: int = 4000, t_max: float = 25.0) -> float:
    """Numerical quadrature of w_p(r_p) = 2 * integral_{r_p}^inf r * xi(r) / sqrt(r^2 - r_p^2) dr.

    Uses the singularity-removing substitution r = r_p * cosh(t), which gives
    dr / sqrt(r^2 - r_p^2) = dt and transforms the integral to:
        w_p(r_p) = 2 * r_p * integral_0^inf cosh(t) * xi(r_p * cosh(t)) dt
    evaluated with composite Simpson's rule on [0, t_max].
    """
    h = t_max / n_steps

    def integrand(t: float) -> float:
        cosh_t = math.cosh(t)
        return cosh_t * powerlaw_xi_r(r_p * cosh_t, r0, gamma=gamma)

    total = integrand(0.0) + integrand(t_max)
    for i in range(1, n_steps):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * integrand(i * h)
    return 2.0 * r_p * (h / 3.0) * total


# ---------------------------------------------------------------------------
# powerlaw_xi_r
# ---------------------------------------------------------------------------


def test_powerlaw_xi_r_exact_unity_at_r0() -> None:
    assert powerlaw_xi_r(5.5, 5.5) == 1.0
    assert powerlaw_xi_r(1.0, 1.0, gamma=2.2) == 1.0
    assert powerlaw_xi_r(12.345, 12.345, gamma=1.5) == 1.0


def test_powerlaw_xi_r_exact_values_and_scaling() -> None:
    assert powerlaw_xi_r(2.0, 1.0, gamma=2.0) == pytest.approx(0.25, rel=1e-15)
    assert powerlaw_xi_r(0.5, 1.0, gamma=2.0) == pytest.approx(4.0, rel=1e-15)
    assert powerlaw_xi_r(10.0, 5.0, gamma=1.8) == pytest.approx(2.0**-1.8, rel=1e-14)
    # Strictly decreasing with r
    radii = [0.2, 0.5, 1.0, 3.0, 10.0, 50.0]
    vals = [powerlaw_xi_r(r, Z11_LSTAR_R0_MPC_H) for r in radii]
    assert all(a > b > 0.0 for a, b in zip(vals, vals[1:]))


@pytest.mark.parametrize(
    ("r_mpc", "r0_mpc", "gamma"),
    [
        (0.0, 5.0, 1.8),
        (-1.0, 5.0, 1.8),
        (1.0, 0.0, 1.8),
        (1.0, -5.0, 1.8),
        (1.0, 5.0, 0.0),
        (1.0, 5.0, -1.8),
        (math.nan, 5.0, 1.8),
        (math.inf, 5.0, 1.8),
        (1.0, math.nan, 1.8),
        (1.0, 5.0, math.inf),
        (True, 5.0, 1.8),
        (1.0, False, 1.8),
        (1.0, 5.0, True),
    ],
)
def test_powerlaw_xi_r_invalid_inputs(r_mpc: float, r0_mpc: float, gamma: float) -> None:
    with pytest.raises(ValueError):
        powerlaw_xi_r(r_mpc, r0_mpc, gamma=gamma)


# ---------------------------------------------------------------------------
# projected_wp_powerlaw_mpc & r0_from_projected_wp_mpc
# ---------------------------------------------------------------------------


def test_projected_wp_exact_integer_gammas() -> None:
    # gamma = 2: sqrt(pi) * Gamma(1/2) / Gamma(1) = pi -> w_p = pi * r0^2 / r_p
    r_p, r0 = 2.0, 6.0
    assert projected_wp_powerlaw_mpc(r_p, r0, gamma=2.0) == pytest.approx(
        math.pi * r0 * r0 / r_p, rel=1e-14
    )
    # gamma = 3: sqrt(pi) * Gamma(1) / Gamma(3/2) = 2 -> w_p = 2 * r0^3 / r_p^2
    assert projected_wp_powerlaw_mpc(r_p, r0, gamma=3.0) == pytest.approx(
        2.0 * (r0**3) / (r_p * r_p), rel=1e-14
    )


@pytest.mark.parametrize("gamma", [1.4, 1.8, 2.0, 2.3, 3.0])
def test_projected_wp_matches_numerical_quadrature(gamma: float) -> None:
    r_p = 1.5
    r0 = 5.5
    analytic = projected_wp_powerlaw_mpc(r_p, r0, gamma=gamma)
    numeric = _simpson_abel_wp(r_p, r0, gamma=gamma, n_steps=8000, t_max=70.0)
    assert analytic == pytest.approx(numeric, rel=1e-9)


def test_projected_wp_large_gamma_lgamma_stability() -> None:
    # For gamma = 400, math.gamma(200) would overflow float64, but lgamma stays finite.
    wp = projected_wp_powerlaw_mpc(5.0, 5.0, gamma=400.0)
    assert math.isfinite(wp)
    assert wp > 0.0
    # Asymptotically sqrt(pi) * Gamma((g-1)/2) / Gamma(g/2) ~ sqrt(2 * pi / g)
    expected_asymp = 5.0 * math.sqrt(2.0 * math.pi / 400.0)
    assert wp == pytest.approx(expected_asymp, rel=1e-2)


@pytest.mark.parametrize(
    ("r_p", "r0", "gamma"),
    [
        (0.1, 5.5, 1.8),
        (1.0, 5.5, 1.8),
        (10.0, 5.5, 1.8),
        (2.5, 8.2, 1.5),
        (0.7, 3.1, 2.4),
        (4.0, 12.0, 3.0),
    ],
)
def test_r0_from_projected_wp_roundtrip(r_p: float, r0: float, gamma: float) -> None:
    wp = projected_wp_powerlaw_mpc(r_p, r0, gamma=gamma)
    recovered = r0_from_projected_wp_mpc(r_p, wp, gamma=gamma)
    assert recovered == pytest.approx(r0, rel=1e-13)


@pytest.mark.parametrize("gamma", [1.0, 0.99, 0.0, -1.5, math.nan, math.inf, True])
def test_projected_wp_and_inversion_reject_invalid_gamma(gamma: float) -> None:
    with pytest.raises(ValueError):
        projected_wp_powerlaw_mpc(1.0, 5.0, gamma=gamma)
    with pytest.raises(ValueError):
        r0_from_projected_wp_mpc(1.0, 10.0, gamma=gamma)


@pytest.mark.parametrize("bad", [0.0, -2.0, math.nan, math.inf, False])
def test_projected_wp_and_inversion_reject_non_positive_scales(bad: float) -> None:
    with pytest.raises(ValueError):
        projected_wp_powerlaw_mpc(bad, 5.0)
    with pytest.raises(ValueError):
        projected_wp_powerlaw_mpc(1.0, bad)
    with pytest.raises(ValueError):
        r0_from_projected_wp_mpc(bad, 10.0)
    with pytest.raises(ValueError):
        r0_from_projected_wp_mpc(1.0, bad)


# ---------------------------------------------------------------------------
# landy_szalay_estimator
# ---------------------------------------------------------------------------


def test_landy_szalay_unclustered_exact_zero() -> None:
    assert landy_szalay_estimator(1.0, 1.0, 1.0) == 0.0
    assert landy_szalay_estimator(42.5, 42.5, 42.5) == 0.0
    assert landy_szalay_estimator(1e16, 1e16, 1e16) == 0.0


def test_landy_szalay_known_values_and_scale_invariance() -> None:
    # Empty data-data pairs with uniform DR == RR -> xi = -1
    assert landy_szalay_estimator(0.0, 1.0, 1.0) == -1.0
    # Excess clustering
    assert landy_szalay_estimator(3.5, 1.0, 1.0) == pytest.approx(2.5, rel=1e-15)
    # Homogeneous of degree 0 in (dd, dr, rr)
    base = landy_szalay_estimator(12.4, 5.1, 4.8)
    scaled = landy_szalay_estimator(12.4 * 17.3, 5.1 * 17.3, 4.8 * 17.3)
    assert scaled == pytest.approx(base, rel=1e-14)


@pytest.mark.parametrize(
    ("dd", "dr", "rr"),
    [
        (-0.1, 1.0, 1.0),
        (1.0, -0.1, 1.0),
        (1.0, 1.0, 0.0),
        (1.0, 1.0, -1.0),
        (math.nan, 1.0, 1.0),
        (1.0, math.inf, 1.0),
        (1.0, 1.0, math.inf),
        (True, 1.0, 1.0),
        (1.0, False, 1.0),
        (1.0, 1.0, True),
    ],
)
def test_landy_szalay_invalid_inputs(dd: float, dr: float, rr: float) -> None:
    with pytest.raises(ValueError):
        landy_szalay_estimator(dd, dr, rr)


# ---------------------------------------------------------------------------
# Kaiser (1987) RSD functions
# ---------------------------------------------------------------------------


def test_kaiser87_rsd_boost_exact_and_monotonic() -> None:
    assert kaiser87_rsd_boost(0.0) == 1.0
    # beta = 0.5 -> 1 + 1/3 + 1/20 = 83/60
    assert kaiser87_rsd_boost(0.5) == pytest.approx(83.0 / 60.0, rel=1e-15)
    # beta = 1.0 -> 1 + 2/3 + 1/5 = 28/15
    assert kaiser87_rsd_boost(1.0) == pytest.approx(28.0 / 15.0, rel=1e-15)

    betas = [0.0, 0.1, 0.3, 0.5, 0.8, 1.2, 2.0]
    boosts = [kaiser87_rsd_boost(b) for b in betas]
    assert all(a < b for a, b in zip(boosts, boosts[1:]))


def test_kaiser87_quadrupole_to_monopole_exact_and_asymptotic() -> None:
    assert kaiser87_quadrupole_to_monopole(0.0) == 0.0
    # beta = 1.0 -> (4/3 + 4/7) / (1 + 2/3 + 1/5) = (40/21) / (28/15) = 50/49
    assert kaiser87_quadrupole_to_monopole(1.0) == pytest.approx(50.0 / 49.0, rel=1e-15)
    # beta = 0.5 -> (2/3 + 1/7) / (83/60) = (17/21) / (83/60) = 340 / 581
    assert kaiser87_quadrupole_to_monopole(0.5) == pytest.approx(340.0 / 581.0, rel=1e-15)

    # Strictly increasing and bounded above by (4/7) / (1/5) = 20/7
    betas = [0.0, 0.1, 0.4, 0.8, 1.5, 5.0, 100.0]
    ratios = [kaiser87_quadrupole_to_monopole(b) for b in betas]
    assert all(a < b for a, b in zip(ratios, ratios[1:]))
    assert ratios[-1] < 20.0 / 7.0

    # Overflow-safe asymptotic limit for huge beta
    huge_ratio = kaiser87_quadrupole_to_monopole(1e200)
    assert math.isfinite(huge_ratio)
    assert huge_ratio == pytest.approx(20.0 / 7.0, rel=1e-15)


@pytest.mark.parametrize("bad_beta", [-0.01, -1.0, math.nan, math.inf, -math.inf, True, False])
def test_kaiser87_invalid_beta(bad_beta: float) -> None:
    with pytest.raises(ValueError):
        kaiser87_rsd_boost(bad_beta)
    with pytest.raises(ValueError):
        kaiser87_quadrupole_to_monopole(bad_beta)


# ---------------------------------------------------------------------------
# correlation_bias_ratio
# ---------------------------------------------------------------------------


def test_correlation_bias_ratio_exact_and_xi_consistency() -> None:
    assert correlation_bias_ratio(5.5, 5.5) == 1.0
    assert correlation_bias_ratio(10.0, 5.0, gamma=2.0) == pytest.approx(2.0, rel=1e-15)
    # Verify xi_tracer(r) == b^2 * xi_dm(r)
    r0_tracer, r0_dm, gamma = 9.2, 4.6, 1.8
    bias = correlation_bias_ratio(r0_tracer, r0_dm, gamma=gamma)
    for r in (0.5, 2.0, 10.0):
        xi_tr = powerlaw_xi_r(r, r0_tracer, gamma=gamma)
        xi_dm = powerlaw_xi_r(r, r0_dm, gamma=gamma)
        assert xi_tr == pytest.approx((bias**2) * xi_dm, rel=1e-14)


@pytest.mark.parametrize(
    ("r0_tr", "r0_dm", "gamma"),
    [
        (0.0, 5.0, 1.8),
        (-1.0, 5.0, 1.8),
        (5.0, 0.0, 1.8),
        (5.0, -2.0, 1.8),
        (5.0, 5.0, 0.0),
        (5.0, 5.0, -1.0),
        (math.nan, 5.0, 1.8),
        (5.0, math.inf, 1.8),
        (True, 5.0, 1.8),
        (5.0, False, 1.8),
        (5.0, 5.0, True),
    ],
)
def test_correlation_bias_ratio_invalid_inputs(r0_tr: float, r0_dm: float, gamma: float) -> None:
    with pytest.raises(ValueError):
        correlation_bias_ratio(r0_tr, r0_dm, gamma=gamma)


# ---------------------------------------------------------------------------
# Frozen dataclasses & constants
# ---------------------------------------------------------------------------


def test_powerlaw_clustering_summary_factories_and_immutability() -> None:
    summary = PowerLawClusteringSummary.from_powerlaw(2.0, 5.5, gamma=DEFAULT_CLUSTERING_GAMMA)
    assert summary.wp_mpc == pytest.approx(
        summary.r_p_mpc * summary.xi_at_rp * summary.projection_factor,
        rel=1e-14,
    )
    rebuilt = PowerLawClusteringSummary.from_projected_wp(
        summary.r_p_mpc, summary.wp_mpc, gamma=summary.gamma
    )
    assert rebuilt.r0_mpc == pytest.approx(summary.r0_mpc, rel=1e-13)
    assert rebuilt.xi_at_rp == pytest.approx(summary.xi_at_rp, rel=1e-13)

    with pytest.raises(FrozenInstanceError):
        summary.r0_mpc = 6.0  # type: ignore[misc]


def test_kaiser_rsd_summary_factories_and_validation() -> None:
    s1 = KaiserRSDSummary.from_beta(0.4)
    s2 = KaiserRSDSummary.from_growth_and_bias(0.52, 1.3)
    assert s1.beta_rsd == pytest.approx(s2.beta_rsd, rel=1e-15)
    assert s1.monopole_boost == pytest.approx(s2.monopole_boost, rel=1e-15)
    assert s1.quadrupole_to_monopole == pytest.approx(s2.quadrupole_to_monopole, rel=1e-15)

    with pytest.raises(FrozenInstanceError):
        s1.beta_rsd = 0.5  # type: ignore[misc]

    with pytest.raises(ValueError):
        KaiserRSDSummary(beta_rsd=0.5, monopole_boost=0.9, quadrupole_to_monopole=0.5)
    with pytest.raises(ValueError):
        KaiserRSDSummary.from_growth_and_bias(-0.1, 1.0)
    with pytest.raises(ValueError):
        KaiserRSDSummary.from_growth_and_bias(0.5, 0.0)


def test_literature_constants_exact() -> None:
    assert DEFAULT_CLUSTERING_GAMMA == 1.8
    assert Z11_LSTAR_R0_MPC_H == 5.5
    assert KAISER_MONOPOLE_LINEAR_COEFF == pytest.approx(2.0 / 3.0)
    assert KAISER_MONOPOLE_QUAD_COEFF == pytest.approx(1.0 / 5.0)
    assert KAISER_QUADRUPOLE_LINEAR_COEFF == pytest.approx(4.0 / 3.0)
    assert KAISER_QUADRUPOLE_QUAD_COEFF == pytest.approx(4.0 / 7.0)
