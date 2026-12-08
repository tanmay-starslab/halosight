"""Unit tests for ``cgs_client.galaxy_quenching``."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client import galaxy_quenching
from cgs_client.galaxy_quenching import (
    DEFAULT_F_STREAM,
    DEFAULT_MASS_QUENCH_SLOPE,
    DEFAULT_M_SHOCK_MSUN,
    DEFAULT_M_STAR_CHAR_MSUN,
    DEFAULT_TAU_FADE_GYR,
    DEFAULT_T_DELAY_GYR,
    DEFAULT_Z_STREAM_MIN,
    DEKEL_BIRNBOIM_STREAM_EXPONENT,
    HaloAccretionClassification,
    QuenchingBudget,
    SatelliteQuenchingState,
    classify_halo_accretion_regime,
    dekel_birnboim06_stream_mass_msun,
    evaluate_halo_accretion,
    evaluate_peng10_quenching_budget,
    evaluate_satellite_quenching,
    exponential_quenching_timescale_gyr,
    peng10_combined_quenched_fraction,
    peng10_environment_quenching_efficiency,
    peng10_mass_quenching_efficiency,
    wetzel13_satellite_sfr_evolution,
)


# ---------------------------------------------------------------------------
# API surface & constants
# ---------------------------------------------------------------------------


def test_all_exports_present() -> None:
    for name in galaxy_quenching.__all__:
        assert hasattr(galaxy_quenching, name), f"Missing exported symbol: {name}"


def test_default_constants() -> None:
    assert DEFAULT_M_STAR_CHAR_MSUN == pytest.approx(10.0**10.67, rel=1e-12)
    assert DEFAULT_MASS_QUENCH_SLOPE == 1.0
    assert DEFAULT_M_SHOCK_MSUN == 1.0e12
    assert DEFAULT_F_STREAM == 1.0
    assert DEFAULT_Z_STREAM_MIN == 2.0
    assert DEKEL_BIRNBOIM_STREAM_EXPONENT == 3.8
    assert DEFAULT_T_DELAY_GYR == 2.5
    assert DEFAULT_TAU_FADE_GYR == 0.5


# ---------------------------------------------------------------------------
# Peng et al. (2010) mass & environment quenching
# ---------------------------------------------------------------------------


def test_peng10_mass_quenching_at_m_star_char() -> None:
    eps = peng10_mass_quenching_efficiency(DEFAULT_M_STAR_CHAR_MSUN)
    assert eps == pytest.approx(1.0 - math.exp(-1.0), rel=1e-14)


def test_peng10_mass_quenching_cancellation_free_small_mass() -> None:
    # For M_star / M* = 1e-12, eps_m = x - x^2 / 2 + ...; naive 1 - exp(-x)
    # loses ~12 digits of precision whereas -expm1(-x) retains full precision.
    ratio = 1.0e-12
    eps = peng10_mass_quenching_efficiency(ratio * DEFAULT_M_STAR_CHAR_MSUN)
    expected = ratio - 0.5 * ratio * ratio
    assert eps == pytest.approx(expected, rel=1e-12)


def test_peng10_mass_quenching_monotonic_and_bounded() -> None:
    masses = [1.0e8, 1.0e9, 1.0e10, DEFAULT_M_STAR_CHAR_MSUN, 1.0e11, 1.0e12]
    values = [peng10_mass_quenching_efficiency(m) for m in masses]
    assert all(0.0 < v <= 1.0 for v in values)
    assert values == sorted(values)
    assert len(set(values)) == len(values)


def test_peng10_mass_quenching_custom_slope_and_overflow_safety() -> None:
    m_star = 2.0 * DEFAULT_M_STAR_CHAR_MSUN
    eps = peng10_mass_quenching_efficiency(m_star, slope_p=2.0)
    assert eps == pytest.approx(-math.expm1(-4.0), rel=1e-14)

    # Extreme mass with steep slope must saturate cleanly to 1.0 without OverflowError.
    eps_huge = peng10_mass_quenching_efficiency(1.0e300, m_star_char_msun=1.0e10, slope_p=3.0)
    assert eps_huge == 1.0


def test_peng10_combined_quenched_fraction_symmetry_and_boundaries() -> None:
    # Exact boundary values
    assert peng10_combined_quenched_fraction(0.0, 0.0) == 0.0
    assert peng10_combined_quenched_fraction(1.0, 0.0) == 1.0
    assert peng10_combined_quenched_fraction(0.0, 1.0) == 1.0
    assert peng10_combined_quenched_fraction(1.0, 1.0) == 1.0
    assert peng10_combined_quenched_fraction(0.37, 0.0) == 0.37
    assert peng10_combined_quenched_fraction(0.0, 0.37) == 0.37
    assert peng10_combined_quenched_fraction(0.37, 1.0) == 1.0
    assert peng10_combined_quenched_fraction(1.0, 0.37) == 1.0

    # Exact symmetry across pairs
    pairs = [(0.1, 0.7), (0.25, 0.8), (1.0e-18, 0.5), (0.999999, 0.000001)]
    for a, b in pairs:
        f_ab = peng10_combined_quenched_fraction(a, b)
        f_ba = peng10_combined_quenched_fraction(b, a)
        assert f_ab == f_ba
        assert 0.0 <= f_ab <= 1.0
        assert f_ab == pytest.approx(1.0 - (1.0 - a) * (1.0 - b), rel=1e-12, abs=1e-15)

    # Cancellation-free for tiny probabilities
    assert peng10_combined_quenched_fraction(0.0, 1.0e-18) == 1.0e-18


def test_peng10_environment_quenching_efficiency_and_roundtrip() -> None:
    # (0.6 - 0.2) / (1 - 0.2) = 0.5
    assert peng10_environment_quenching_efficiency(0.6, 0.2) == pytest.approx(0.5, rel=1e-14)
    assert peng10_environment_quenching_efficiency(0.3, 0.3) == 0.0
    assert peng10_environment_quenching_efficiency(1.0, 0.4) == 1.0
    # Underdense void with lower quenched fraction than field -> negative excess
    assert peng10_environment_quenching_efficiency(0.1, 0.2) == pytest.approx(-0.125, rel=1e-14)

    # Roundtrip with combined quenched fraction when f_q_field == eps_mass
    eps_mass = 0.35
    eps_env = 0.42
    f_q_env = peng10_combined_quenched_fraction(eps_mass, eps_env)
    recovered = peng10_environment_quenching_efficiency(f_q_env, eps_mass)
    assert recovered == pytest.approx(eps_env, rel=1e-13)


def test_evaluate_peng10_quenching_budget_dataclass() -> None:
    budget = evaluate_peng10_quenching_budget(DEFAULT_M_STAR_CHAR_MSUN, 0.5)
    assert isinstance(budget, QuenchingBudget)
    assert budget.eps_mass == pytest.approx(1.0 - math.exp(-1.0), rel=1e-14)
    assert budget.eps_env == 0.5
    assert budget.f_quenched + budget.f_star_forming == pytest.approx(1.0, rel=1e-14)
    with pytest.raises(FrozenInstanceError):
        budget.eps_env = 0.1  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Dekel & Birnboim (2006) virial shocks & cold streams
# ---------------------------------------------------------------------------


def test_dekel_birnboim06_stream_mass_benchmarks() -> None:
    # At z = 2, (1 + z) / 3 == 1 => M_stream(2) == M_shock * f_stream
    assert dekel_birnboim06_stream_mass_msun(2.0) == pytest.approx(DEFAULT_M_SHOCK_MSUN, rel=1e-14)
    assert dekel_birnboim06_stream_mass_msun(2.0, m_shock_msun=2.0e12, f_stream=1.5) == pytest.approx(
        3.0e12, rel=1e-14
    )

    # Power-law scaling with (1 + z)
    m_z0 = dekel_birnboim06_stream_mass_msun(0.0)
    m_z5 = dekel_birnboim06_stream_mass_msun(5.0)
    assert m_z0 == pytest.approx(1.0e12 * (1.0 / 3.0) ** 3.8, rel=1e-14)
    assert m_z5 == pytest.approx(1.0e12 * (2.0**3.8), rel=1e-14)
    assert m_z5 / m_z0 == pytest.approx(6.0**3.8, rel=1e-13)


def test_classify_halo_accretion_regime_all_three_regimes() -> None:
    # Below M_shock: cold_mode at any redshift
    assert classify_halo_accretion_regime(5.0e11, 0.0) == "cold_mode"
    assert classify_halo_accretion_regime(5.0e11, 3.0) == "cold_mode"

    # Above M_shock at low redshift (z < 2): hot_mode_quenched
    assert classify_halo_accretion_regime(1.0e12, 0.0) == "hot_mode_quenched"
    assert classify_halo_accretion_regime(2.0e12, 1.99) == "hot_mode_quenched"

    # High redshift (z >= 2): cold_streams_in_hot_halo between M_shock and M_stream(z)
    m_stream_z3 = dekel_birnboim06_stream_mass_msun(3.0)
    assert m_stream_z3 > DEFAULT_M_SHOCK_MSUN
    assert classify_halo_accretion_regime(DEFAULT_M_SHOCK_MSUN, 2.0) == "cold_streams_in_hot_halo"
    assert classify_halo_accretion_regime(2.0e12, 3.0) == "cold_streams_in_hot_halo"
    assert classify_halo_accretion_regime(m_stream_z3, 3.0) == "cold_streams_in_hot_halo"

    # Above M_stream(z) even at high z: hot_mode_quenched
    assert classify_halo_accretion_regime(m_stream_z3 * 1.01, 3.0) == "hot_mode_quenched"


def test_evaluate_halo_accretion_dataclass() -> None:
    summary = evaluate_halo_accretion(2.0e12, 3.0)
    assert isinstance(summary, HaloAccretionClassification)
    assert summary.regime == "cold_streams_in_hot_halo"
    assert summary.m_shock_msun == DEFAULT_M_SHOCK_MSUN
    assert summary.m_stream_msun == pytest.approx(dekel_birnboim06_stream_mass_msun(3.0), rel=1e-14)
    with pytest.raises(FrozenInstanceError):
        summary.regime = "cold_mode"  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Wetzel et al. (2013) delayed-then-rapid satellite quenching
# ---------------------------------------------------------------------------


def test_wetzel13_satellite_sfr_delay_continuity_and_fading() -> None:
    sfr0 = 4.2
    # Delay phase: constant SFR_0
    assert wetzel13_satellite_sfr_evolution(0.0, sfr0) == sfr0
    assert wetzel13_satellite_sfr_evolution(1.25, sfr0) == sfr0
    assert wetzel13_satellite_sfr_evolution(DEFAULT_T_DELAY_GYR, sfr0) == sfr0

    # Continuity across t = t_delay
    eps_t = 1.0e-12
    sfr_right = wetzel13_satellite_sfr_evolution(DEFAULT_T_DELAY_GYR + eps_t, sfr0)
    assert sfr_right == pytest.approx(sfr0, rel=1e-10)

    # One e-folding after t_delay
    sfr_1e = wetzel13_satellite_sfr_evolution(DEFAULT_T_DELAY_GYR + DEFAULT_TAU_FADE_GYR, sfr0)
    assert sfr_1e == pytest.approx(sfr0 * math.exp(-1.0), rel=1e-14)

    # Zero delay -> immediate exponential decay
    sfr_immediate = wetzel13_satellite_sfr_evolution(1.0, sfr0, t_delay_gyr=0.0, tau_fade_gyr=0.5)
    assert sfr_immediate == pytest.approx(sfr0 * math.exp(-2.0), rel=1e-14)


def test_evaluate_satellite_quenching_dataclass() -> None:
    state_delay = evaluate_satellite_quenching(1.0, 5.0)
    assert isinstance(state_delay, SatelliteQuenchingState)
    assert state_delay.in_delay_phase is True
    assert state_delay.sfr_fraction == 1.0
    assert state_delay.sfr_msun_yr == 5.0

    state_fade = evaluate_satellite_quenching(3.5, 5.0, t_delay_gyr=2.5, tau_fade_gyr=0.5)
    assert state_fade.in_delay_phase is False
    assert state_fade.sfr_fraction == pytest.approx(math.exp(-2.0), rel=1e-14)
    assert state_fade.sfr_msun_yr == pytest.approx(5.0 * math.exp(-2.0), rel=1e-14)

    with pytest.raises(FrozenInstanceError):
        state_fade.in_delay_phase = True  # type: ignore[misc]


def test_exponential_quenching_timescale_exact_and_roundtrip() -> None:
    # Exact 1 e-folding drop
    tau = exponential_quenching_timescale_gyr(10.0, 10.0 / math.e, 0.75)
    assert tau == pytest.approx(0.75, rel=1e-14)

    # Roundtrip with Wetzel+13 fading branch
    sfr0 = 3.5
    t_delay = 2.0
    tau_fade = 0.45
    dt = 1.35
    sfr_f = wetzel13_satellite_sfr_evolution(t_delay + dt, sfr0, t_delay_gyr=t_delay, tau_fade_gyr=tau_fade)
    assert exponential_quenching_timescale_gyr(sfr0, sfr_f, dt) == pytest.approx(tau_fade, rel=1e-13)

    # Small fractional drop (exact binary delta tests log1p branch)
    delta = 2.0**-30
    tau_small = exponential_quenching_timescale_gyr(1.0 + delta, 1.0, 1.0)
    assert tau_small == pytest.approx(1.0 / math.log1p(delta), rel=1e-14)

    # Extreme dynamic range (tests log difference branch without overflow)
    tau_extreme = exponential_quenching_timescale_gyr(1.0e100, 1.0e-100, 200.0 * math.log(10.0))
    assert tau_extreme == pytest.approx(1.0, rel=1e-13)


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1.0", None])
def test_positive_input_validation_rejects_invalid(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        peng10_mass_quenching_efficiency(bad_val)
    with pytest.raises(ValueError):
        peng10_mass_quenching_efficiency(1.0e10, m_star_char_msun=bad_val)
    with pytest.raises(ValueError):
        peng10_mass_quenching_efficiency(1.0e10, slope_p=bad_val)
    with pytest.raises(ValueError):
        dekel_birnboim06_stream_mass_msun(2.0, m_shock_msun=bad_val)
    with pytest.raises(ValueError):
        dekel_birnboim06_stream_mass_msun(2.0, f_stream=bad_val)
    with pytest.raises(ValueError):
        classify_halo_accretion_regime(bad_val, 2.0)
    with pytest.raises(ValueError):
        wetzel13_satellite_sfr_evolution(1.0, bad_val)
    with pytest.raises(ValueError):
        wetzel13_satellite_sfr_evolution(1.0, 2.0, tau_fade_gyr=bad_val)
    with pytest.raises(ValueError):
        exponential_quenching_timescale_gyr(10.0, 1.0, bad_val)


@pytest.mark.parametrize("bad_val", [-0.1, math.nan, math.inf, -math.inf, True, False, "0.0", None])
def test_nonnegative_input_validation_rejects_invalid(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        dekel_birnboim06_stream_mass_msun(bad_val)
    with pytest.raises(ValueError):
        classify_halo_accretion_regime(1.0e12, bad_val)
    with pytest.raises(ValueError):
        classify_halo_accretion_regime(1.0e12, 2.0, z_stream_min=bad_val)
    with pytest.raises(ValueError):
        wetzel13_satellite_sfr_evolution(bad_val, 2.0)
    with pytest.raises(ValueError):
        wetzel13_satellite_sfr_evolution(1.0, 2.0, t_delay_gyr=bad_val)


@pytest.mark.parametrize("bad_prob", [-0.01, 1.01, math.nan, math.inf, -math.inf, True, False, "0.5", None])
def test_probability_bounds_validation(bad_prob: Any) -> None:
    with pytest.raises(ValueError):
        peng10_combined_quenched_fraction(bad_prob, 0.5)
    with pytest.raises(ValueError):
        peng10_combined_quenched_fraction(0.5, bad_prob)
    with pytest.raises(ValueError):
        peng10_environment_quenching_efficiency(bad_prob, 0.2)
    with pytest.raises(ValueError):
        peng10_environment_quenching_efficiency(0.5, bad_prob)


def test_environment_quenching_rejects_f_q_field_equal_one() -> None:
    with pytest.raises(ValueError, match="f_q_field"):
        peng10_environment_quenching_efficiency(1.0, 1.0)


def test_exponential_quenching_timescale_requires_decreasing_sfr() -> None:
    with pytest.raises(ValueError, match="sfr_initial"):
        exponential_quenching_timescale_gyr(2.0, 2.0, 1.0)
    with pytest.raises(ValueError, match="sfr_initial"):
        exponential_quenching_timescale_gyr(1.0, 2.0, 1.0)
