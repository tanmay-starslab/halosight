"""Tests for cgs_client.galaxy_halo_abundance_matching."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
import pytest

from cgs_client.galaxy_halo_abundance_matching import (
    DEFAULT_LOG10_M_STAR,
    DEFAULT_PHI_STAR_MPC3_DEX,
    DEFAULT_SCHECHTER_ALPHA,
    DEFAULT_SCHECHTER_SMF,
    DEFAULT_TORREY15_SLOPE_A,
    ProgenitorEvolutionResult,
    SchechterSMFParams,
    eddington_bias_lognormal_shift_dex,
    schechter_cumulative_density_mpc3,
    schechter_mass_at_number_density,
    schechter_smf_phi_dex,
    sham_rank_match_pair,
    torrey15_progenitor_mass_evolution,
    torrey15_progenitor_number_density_mpc3,
)

_EULER_GAMMA = 0.5772156649015329


def _expint_e1(x: float) -> float:
    """Reference series for the exponential integral E_1(x) = Gamma(0, x) for small/moderate x > 0."""
    total = -_EULER_GAMMA - math.log(x)
    term = 1.0
    for k in range(1, 60):
        term *= -x / k
        total -= term / k
        if abs(term) < 1e-16 * abs(total):
            break
    return total


# ---------------------------------------------------------------------------
# Single-Schechter SMF: schechter_smf_phi_dex
# ---------------------------------------------------------------------------


def test_schechter_smf_phi_dex_at_knee() -> None:
    expected = math.log(10.0) * DEFAULT_PHI_STAR_MPC3_DEX * math.exp(-1.0)
    got = schechter_smf_phi_dex(DEFAULT_LOG10_M_STAR)
    assert math.isclose(got, expected, rel_tol=1e-14)


def test_schechter_smf_phi_dex_general_point() -> None:
    log10_m = 10.15
    log10_m_star = 10.65
    phi_star = 4.2e-3
    alpha = -1.35
    delta = log10_m - log10_m_star
    expected = math.log(10.0) * phi_star * (10.0 ** ((alpha + 1.0) * delta)) * math.exp(
        -(10.0**delta)
    )
    got = schechter_smf_phi_dex(
        log10_m,
        log10_m_star=log10_m_star,
        phi_star_mpc3_dex=phi_star,
        alpha=alpha,
    )
    assert math.isclose(got, expected, rel_tol=1e-14)


@pytest.mark.parametrize("offset", [3.0, 5.0, 50.0, 500.0])
def test_schechter_smf_phi_dex_overflow_guard_returns_zero(offset: float) -> None:
    assert schechter_smf_phi_dex(DEFAULT_LOG10_M_STAR + offset) == 0.0


def test_schechter_smf_phi_dex_scales_linearly_with_phi_star() -> None:
    phi_1 = schechter_smf_phi_dex(10.2, phi_star_mpc3_dex=1.5e-3)
    phi_2 = schechter_smf_phi_dex(10.2, phi_star_mpc3_dex=4.5e-3)
    assert math.isclose(phi_2, 3.0 * phi_1, rel_tol=1e-14)


# ---------------------------------------------------------------------------
# Cumulative Schechter density: schechter_cumulative_density_mpc3
# ---------------------------------------------------------------------------


def test_schechter_cumulative_density_strictly_decreasing() -> None:
    masses = [8.0, 9.0, 9.5, 10.0, 10.5, 10.65, 11.0, 11.3, 11.6]
    densities = [schechter_cumulative_density_mpc3(m) for m in masses]
    assert all(d > 0.0 for d in densities)
    for earlier, later in zip(densities, densities[1:]):
        assert earlier > later


@pytest.mark.parametrize("log10_m_min", [8.5, 9.5, 10.65, 11.0, 11.4])
def test_schechter_cumulative_density_exact_alpha_zero(log10_m_min: float) -> None:
    """When alpha == 0.0, int_{x_min}^inf e^{-x} dx = e^{-x_min}, so n(>M) = Phi* exp(-x_min)."""
    x_min = 10.0 ** (log10_m_min - DEFAULT_LOG10_M_STAR)
    expected = DEFAULT_PHI_STAR_MPC3_DEX * math.exp(-x_min)
    got = schechter_cumulative_density_mpc3(log10_m_min, alpha=0.0)
    assert math.isclose(got, expected, rel_tol=1e-12)


@pytest.mark.parametrize("log10_m_min", [9.0, 10.0, 10.65, 11.0, 11.2])
def test_schechter_cumulative_density_exact_alpha_minus_one(log10_m_min: float) -> None:
    """When alpha == -1.0, n(>M) = Phi* E_1(x_min)."""
    x_min = 10.0 ** (log10_m_min - DEFAULT_LOG10_M_STAR)
    expected = DEFAULT_PHI_STAR_MPC3_DEX * _expint_e1(x_min)
    got = schechter_cumulative_density_mpc3(log10_m_min, alpha=-1.0)
    assert math.isclose(got, expected, rel_tol=1e-11)


@pytest.mark.parametrize("log10_m_min", [9.0, 10.65, 11.2])
def test_schechter_cumulative_density_exact_alpha_plus_one(log10_m_min: float) -> None:
    """When alpha == +1.0, Gamma(2, x) = (1 + x) exp(-x)."""
    x_min = 10.0 ** (log10_m_min - DEFAULT_LOG10_M_STAR)
    expected = DEFAULT_PHI_STAR_MPC3_DEX * (1.0 + x_min) * math.exp(-x_min)
    got = schechter_cumulative_density_mpc3(log10_m_min, alpha=1.0)
    assert math.isclose(got, expected, rel_tol=1e-12)


@pytest.mark.parametrize("log10_m", [8.8, 10.0, 10.65, 11.1])
def test_schechter_cumulative_density_derivative_equals_phi(log10_m: float) -> None:
    """Fundamental theorem of calculus: -dn/d(log10 M) == Phi(log10 M)."""
    h = 1e-5
    n_minus = schechter_cumulative_density_mpc3(log10_m - h)
    n_plus = schechter_cumulative_density_mpc3(log10_m + h)
    numerical_phi = -(n_plus - n_minus) / (2.0 * h)
    exact_phi = schechter_smf_phi_dex(log10_m)
    assert math.isclose(numerical_phi, exact_phi, rel_tol=1e-8)


def test_schechter_cumulative_density_extreme_limits() -> None:
    # Very high mass -> clean 0.0 without overflow.
    assert schechter_cumulative_density_mpc3(DEFAULT_LOG10_M_STAR + 500.0) == 0.0
    # Very low mass (triggers analytic tail below u_cut = -16) -> finite positive value.
    n_low = schechter_cumulative_density_mpc3(-10.0, alpha=-1.0)
    n_higher = schechter_cumulative_density_mpc3(-9.0, alpha=-1.0)
    assert math.isclose(
        n_low - n_higher,
        math.log(10.0) * DEFAULT_PHI_STAR_MPC3_DEX * 1.0,
        rel_tol=1e-12,
    )


# ---------------------------------------------------------------------------
# SHAM inversion: schechter_mass_at_number_density
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("log10_m_true", "alpha"),
    [
        (8.5, -1.25),
        (10.0, -1.25),
        (10.65, -1.25),
        (11.3, -1.25),
        (9.2, -1.5),
        (10.8, -1.0),
        (10.5, 0.0),
    ],
)
def test_schechter_mass_at_number_density_round_trip(log10_m_true: float, alpha: float) -> None:
    n_true = schechter_cumulative_density_mpc3(log10_m_true, alpha=alpha)
    log10_m_recovered = schechter_mass_at_number_density(n_true, alpha=alpha)
    assert abs(log10_m_recovered - log10_m_true) < 1e-8
    n_recovered = schechter_cumulative_density_mpc3(log10_m_recovered, alpha=alpha)
    assert math.isclose(n_recovered, n_true, rel_tol=1e-8)


def test_schechter_mass_at_number_density_analytic_alpha_zero() -> None:
    target_n = 1.0e-3
    expected_x = -math.log(target_n / DEFAULT_PHI_STAR_MPC3_DEX)
    expected_log10_m = DEFAULT_LOG10_M_STAR + math.log10(expected_x)
    got = schechter_mass_at_number_density(target_n, alpha=0.0)
    assert abs(got - expected_log10_m) < 1e-9


def test_schechter_mass_at_number_density_monotonic() -> None:
    densities = [1e-6, 1e-5, 1e-4, 1e-3, 1e-2]
    masses = [schechter_mass_at_number_density(n) for n in densities]
    for heavier, lighter in zip(masses, masses[1:]):
        assert heavier > lighter


def test_schechter_mass_at_number_density_exceeds_convergent_total_raises() -> None:
    # For alpha == 0.0, max cumulative density is Phi* * Gamma(1) = Phi*.
    with pytest.raises(ValueError, match="exceeds finite total Schechter density"):
        schechter_mass_at_number_density(DEFAULT_PHI_STAR_MPC3_DEX * 1.01, alpha=0.0)


# ---------------------------------------------------------------------------
# Torrey et al. (2015) progenitor density evolution
# ---------------------------------------------------------------------------


def test_torrey15_progenitor_number_density_exact_at_z0() -> None:
    n0 = 2.5e-4
    assert torrey15_progenitor_number_density_mpc3(n0, 0.0) == n0


def test_torrey15_progenitor_number_density_rises_with_redshift() -> None:
    n0 = 1.0e-4
    n_z1 = torrey15_progenitor_number_density_mpc3(n0, 1.0)
    n_z2 = torrey15_progenitor_number_density_mpc3(n0, 2.0)
    assert n_z2 > n_z1 > n0
    assert math.isclose(math.log10(n_z1 / n0), DEFAULT_TORREY15_SLOPE_A * 1.0, rel_tol=1e-14)
    assert math.isclose(math.log10(n_z2 / n0), DEFAULT_TORREY15_SLOPE_A * 2.0, rel_tol=1e-14)


def test_torrey15_progenitor_constant_density_limit() -> None:
    n0 = 3.0e-4
    assert torrey15_progenitor_number_density_mpc3(n0, 3.5, slope_a=0.0) == n0


def test_torrey15_progenitor_mass_evolution_result() -> None:
    res_z0 = torrey15_progenitor_mass_evolution(1e-4, 0.0)
    res_z2 = torrey15_progenitor_mass_evolution(1e-4, 2.0)
    assert isinstance(res_z0, ProgenitorEvolutionResult)
    assert res_z0.n_z_mpc3 == 1e-4
    assert res_z2.n_z_mpc3 > res_z0.n_z_mpc3
    # At fixed SMF, higher cumulative density maps to lower progenitor stellar mass.
    assert res_z2.log10_m_star_z < res_z0.log10_m_star_z
    with pytest.raises(FrozenInstanceError):
        res_z0.redshift = 1.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Eddington bias log-normal scatter shift
# ---------------------------------------------------------------------------


def test_eddington_bias_zero_scatter_exact_zero() -> None:
    assert eddington_bias_lognormal_shift_dex(2.5, 0.0) == 0.0
    # Ensure no negative zero for negative slope.
    val = eddington_bias_lognormal_shift_dex(-1.5, 0.0)
    assert val == 0.0 and not math.copysign(1.0, val) < 0.0


def test_eddington_bias_analytic_formula_and_numerical_convolution() -> None:
    beta = 2.2
    sigma = 0.2
    expected = 0.5 * math.log(10.0) * beta * sigma * sigma
    got = eddington_bias_lognormal_shift_dex(beta, sigma)
    assert math.isclose(got, expected, rel_tol=1e-14)

    # Verify directly via numerical Gaussian convolution of n(x) = 10^(-beta * x) at x = 0:
    # n_conv(0) / n(0) = 10^(+beta * delta_log10_m)
    n_steps = 4000
    lo, hi = -10.0 * sigma, 10.0 * sigma
    dx = (hi - lo) / n_steps
    conv = 0.0
    inv_norm = 1.0 / (math.sqrt(2.0 * math.pi) * sigma)
    for i in range(n_steps + 1):
        eps = lo + i * dx
        weight = 0.5 if i in (0, n_steps) else 1.0
        conv += weight * (10.0 ** (-beta * (-eps))) * inv_norm * math.exp(-0.5 * (eps / sigma) ** 2)
    conv *= dx
    inferred_shift = math.log10(conv) / beta
    assert math.isclose(inferred_shift, got, rel_tol=1e-10)


# ---------------------------------------------------------------------------
# Rank-order SHAM pairing: sham_rank_match_pair
# ---------------------------------------------------------------------------


def test_sham_rank_match_pair_descending_monotonic() -> None:
    targets = [10.1, 11.4, 9.8, 10.7]
    halos = [12.3, 11.8, 13.5, 12.9]
    targets_copy = list(targets)
    halos_copy = list(halos)

    pairs = sham_rank_match_pair(targets, halos)
    assert pairs == [
        (13.5, 11.4),
        (12.9, 10.7),
        (12.3, 10.1),
        (11.8, 9.8),
    ]
    # Inputs are not mutated.
    assert targets == targets_copy
    assert halos == halos_copy


def test_sham_rank_match_pair_single_element() -> None:
    assert sham_rank_match_pair([10], [12]) == [(12.0, 10.0)]


# ---------------------------------------------------------------------------
# Frozen dataclass SchechterSMFParams
# ---------------------------------------------------------------------------


def test_schechter_smf_params_methods_and_immutability() -> None:
    params = SchechterSMFParams(log10_m_star=10.7, phi_star_mpc3_dex=2.8e-3, alpha=-1.15)
    assert math.isclose(
        params.phi_dex(10.5),
        schechter_smf_phi_dex(10.5, log10_m_star=10.7, phi_star_mpc3_dex=2.8e-3, alpha=-1.15),
        rel_tol=1e-15,
    )
    n_val = params.cumulative_density_mpc3(10.5)
    assert math.isclose(
        n_val,
        schechter_cumulative_density_mpc3(
            10.5, log10_m_star=10.7, phi_star_mpc3_dex=2.8e-3, alpha=-1.15
        ),
        rel_tol=1e-15,
    )
    assert abs(params.mass_at_number_density(n_val) - 10.5) < 1e-8
    assert DEFAULT_SCHECHTER_SMF == SchechterSMFParams(
        log10_m_star=DEFAULT_LOG10_M_STAR,
        phi_star_mpc3_dex=DEFAULT_PHI_STAR_MPC3_DEX,
        alpha=DEFAULT_SCHECHTER_ALPHA,
    )
    with pytest.raises(FrozenInstanceError):
        params.alpha = -1.3  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


def test_validation_rejects_booleans_and_non_finite() -> None:
    with pytest.raises(ValueError, match="finite real number"):
        schechter_smf_phi_dex(True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="finite"):
        schechter_smf_phi_dex(math.nan)
    with pytest.raises(ValueError, match="finite"):
        schechter_smf_phi_dex(math.inf)
    with pytest.raises(ValueError, match="> 0"):
        schechter_smf_phi_dex(10.5, phi_star_mpc3_dex=0.0)
    with pytest.raises(ValueError, match="> 0"):
        schechter_cumulative_density_mpc3(10.5, phi_star_mpc3_dex=-1e-3)
    with pytest.raises(ValueError, match="> 0"):
        schechter_mass_at_number_density(0.0)
    with pytest.raises(ValueError, match="> 0"):
        schechter_mass_at_number_density(-1e-4)
    with pytest.raises(ValueError, match="finite real number"):
        schechter_mass_at_number_density(False)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match="< 1"):
        schechter_mass_at_number_density(1e-4, rtol=1.0)
    with pytest.raises(ValueError, match="> 0"):
        torrey15_progenitor_number_density_mpc3(0.0, 1.0)
    with pytest.raises(ValueError, match=">= 0"):
        torrey15_progenitor_number_density_mpc3(1e-4, -0.1)
    with pytest.raises(ValueError, match="finite real number"):
        torrey15_progenitor_number_density_mpc3(1e-4, True)  # type: ignore[arg-type]
    with pytest.raises(ValueError, match=">= 0"):
        eddington_bias_lognormal_shift_dex(2.0, -0.05)
    with pytest.raises(ValueError, match="finite real number"):
        eddington_bias_lognormal_shift_dex(True, 0.2)  # type: ignore[arg-type]


def test_sham_rank_match_pair_validation() -> None:
    with pytest.raises(ValueError, match="non-empty"):
        sham_rank_match_pair([], [])
    with pytest.raises(ValueError, match="equal length"):
        sham_rank_match_pair([10.0, 11.0], [12.0])
    with pytest.raises(ValueError, match="finite"):
        sham_rank_match_pair([10.0, math.nan], [12.0, 13.0])
    with pytest.raises(ValueError, match="finite real number"):
        sham_rank_match_pair([10.0, True], [12.0, 13.0])  # type: ignore[list-item]
    with pytest.raises(ValueError, match="sequence of finite real numbers"):
        sham_rank_match_pair("ab", "cd")  # type: ignore[arg-type]
