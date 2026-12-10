"""Unit tests for parametric galaxy star formation history (SFH) models."""

from __future__ import annotations

import dataclasses
import math
from typing import Callable

import pytest

from cgs_client.galaxy_star_formation_history import (
    YR_PER_GYR,
    DelayedTauSFH,
    ExpTauSFH,
    LogNormalSFH,
    SFHSummary,
    delayed_tau_formed_mass_msun,
    delayed_tau_mass_weighted_age_gyr,
    delayed_tau_sfr,
    exp_tau_formed_mass_msun,
    exp_tau_mass_weighted_age_gyr,
    exp_tau_sfr,
    lognormal_sfh_formed_mass_msun,
    lognormal_sfh_mass_weighted_age_gyr,
    lognormal_sfh_peak_time_gyr,
    lognormal_sfh_sfr,
)


def _simpson(func: Callable[[float], float], a: float, b: float, n: int = 2000) -> float:
    """Composite Simpson's rule with even number of subintervals ``n``."""
    assert n % 2 == 0 and n > 0
    h = (b - a) / n
    total = func(a) + func(b)
    for i in range(1, n):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * func(a + i * h)
    return total * (h / 3.0)


# ---------------------------------------------------------------------------
# Exponentially declining (tau) SFH
# ---------------------------------------------------------------------------


def test_exp_tau_sfr_basic_and_decay() -> None:
    sfr0 = 12.5
    tau = 2.0
    assert exp_tau_sfr(0.0, sfr0, tau) == pytest.approx(sfr0, rel=1e-15)
    assert exp_tau_sfr(tau, sfr0, tau) == pytest.approx(sfr0 / math.e, rel=1e-15)
    assert exp_tau_sfr(10.0, sfr0, tau) < exp_tau_sfr(2.0, sfr0, tau)
    # Very large t/tau underflows smoothly to 0.0 without error.
    assert exp_tau_sfr(1.0e5, sfr0, 1.0) == 0.0


def test_exp_tau_formed_mass_exact_and_quadrature() -> None:
    sfr0 = 5.0
    tau = 3.0
    t_obs = 4.5
    assert exp_tau_formed_mass_msun(0.0, sfr0, tau) == 0.0

    m_analytic = exp_tau_formed_mass_msun(t_obs, sfr0, tau)
    m_quad = _simpson(lambda t: exp_tau_sfr(t, sfr0, tau) * YR_PER_GYR, 0.0, t_obs, n=2000)
    assert m_analytic == pytest.approx(m_quad, rel=1e-12)

    # Asymptotic total mass M(inf) = SFR0 * 1e9 * tau
    m_inf = exp_tau_formed_mass_msun(1000.0 * tau, sfr0, tau)
    assert m_inf == pytest.approx(sfr0 * YR_PER_GYR * tau, rel=1e-14)


def test_exp_tau_formed_mass_constant_sfr_limit() -> None:
    # tau >> t_obs: M(t_obs) -> SFR0 * 1e9 * t_obs with zero cancellation
    sfr0 = 7.3
    t_obs = 2.5
    tau = 1.0e12
    expected = sfr0 * YR_PER_GYR * t_obs
    assert exp_tau_formed_mass_msun(t_obs, sfr0, tau) == pytest.approx(expected, rel=1e-11)


def test_exp_tau_mass_weighted_age_limits_and_quadrature() -> None:
    t_obs = 6.0
    # Constant-SFR limit (tau -> inf): <a_*> = t_obs / 2
    assert exp_tau_mass_weighted_age_gyr(t_obs, 1.0e12) == pytest.approx(t_obs / 2.0, rel=1e-11)
    assert exp_tau_mass_weighted_age_gyr(t_obs, 1.0e18) == pytest.approx(t_obs / 2.0, rel=1e-15)

    # Late-time limit (t_obs >> tau): <a_*> -> t_obs - tau
    assert exp_tau_mass_weighted_age_gyr(100.0, 0.5) == pytest.approx(99.5, rel=1e-14)

    # Quadrature match across multiple regimes (including near Taylor boundary u=1e-4)
    for tau in (0.3, 1.5, 6.0, 50.0, 1.0e5):
        age_analytic = exp_tau_mass_weighted_age_gyr(t_obs, tau)
        num = _simpson(lambda t: (t_obs - t) * exp_tau_sfr(t, 1.0, tau), 0.0, t_obs, n=4000)
        den = _simpson(lambda t: exp_tau_sfr(t, 1.0, tau), 0.0, t_obs, n=4000)
        assert age_analytic == pytest.approx(num / den, rel=1e-11)


def test_exp_tau_mass_weighted_age_taylor_boundary_continuity() -> None:
    t_obs = 1.0
    age_below = exp_tau_mass_weighted_age_gyr(t_obs, t_obs / (1.0e-4 * (1.0 - 1.0e-7)))
    age_above = exp_tau_mass_weighted_age_gyr(t_obs, t_obs / (1.0e-4 * (1.0 + 1.0e-7)))
    assert age_below == pytest.approx(age_above, rel=1e-10)


# ---------------------------------------------------------------------------
# Delayed-tau SFH
# ---------------------------------------------------------------------------


def test_delayed_tau_sfr_peak_and_shape() -> None:
    norm = 4.2
    tau = 2.5
    assert delayed_tau_sfr(0.0, norm, tau) == 0.0
    sfr_peak = delayed_tau_sfr(tau, norm, tau)
    assert sfr_peak == pytest.approx(norm * tau / math.e, rel=1e-15)
    assert delayed_tau_sfr(tau * 0.99, norm, tau) < sfr_peak
    assert delayed_tau_sfr(tau * 1.01, norm, tau) < sfr_peak


def test_delayed_tau_formed_mass_exact_quadrature_and_limit() -> None:
    norm = 3.0
    tau = 2.0
    t_obs = 5.0
    assert delayed_tau_formed_mass_msun(0.0, norm, tau) == 0.0

    m_analytic = delayed_tau_formed_mass_msun(t_obs, norm, tau)
    m_quad = _simpson(lambda t: delayed_tau_sfr(t, norm, tau) * YR_PER_GYR, 0.0, t_obs, n=2000)
    assert m_analytic == pytest.approx(m_quad, rel=1e-12)

    # Asymptotic total mass M(inf) = A * 1e9 * tau^2
    m_inf = delayed_tau_formed_mass_msun(1000.0 * tau, norm, tau)
    assert m_inf == pytest.approx(norm * YR_PER_GYR * tau * tau, rel=1e-14)

    # Linear-SFR limit (tau >> t_obs): M(t_obs) -> 0.5 * A * 1e9 * t_obs^2
    tau_huge = 1.0e10
    expected_linear = 0.5 * norm * YR_PER_GYR * t_obs * t_obs
    assert delayed_tau_formed_mass_msun(t_obs, norm, tau_huge) == pytest.approx(
        expected_linear, rel=1e-9
    )


def test_delayed_tau_formed_mass_taylor_boundary_continuity() -> None:
    norm = 2.0
    t_obs = 1.0
    m_below = delayed_tau_formed_mass_msun(t_obs, norm, t_obs / (1.0e-3 * (1.0 - 1.0e-7)))
    m_above = delayed_tau_formed_mass_msun(t_obs, norm, t_obs / (1.0e-3 * (1.0 + 1.0e-7)))
    assert m_below == pytest.approx(m_above, rel=1e-6)


def test_delayed_tau_mass_weighted_age_limits_and_quadrature() -> None:
    t_obs = 8.0
    # Rising linear-SFR limit (tau -> inf): <a_*> = t_obs / 3
    assert delayed_tau_mass_weighted_age_gyr(t_obs, 1.0e12) == pytest.approx(
        t_obs / 3.0, rel=1e-11
    )
    assert delayed_tau_mass_weighted_age_gyr(t_obs, 1.0e18) == pytest.approx(
        t_obs / 3.0, rel=1e-15
    )

    # Late-time limit (t_obs >> tau): <a_*> -> t_obs - 2*tau
    assert delayed_tau_mass_weighted_age_gyr(100.0, 0.5) == pytest.approx(99.0, rel=1e-14)

    # Simpson quadrature agreement to < 1e-10 across all regimes
    for tau in (0.4, 1.5, 8.0, 40.0, 500.0, 1.0e4):
        age_analytic = delayed_tau_mass_weighted_age_gyr(t_obs, tau)
        num = _simpson(lambda t: (t_obs - t) * delayed_tau_sfr(t, 1.0, tau), 0.0, t_obs, n=2000)
        den = _simpson(lambda t: delayed_tau_sfr(t, 1.0, tau), 0.0, t_obs, n=2000)
        assert age_analytic == pytest.approx(num / den, rel=1e-10)


def test_delayed_tau_mass_weighted_age_taylor_boundary_continuity() -> None:
    t_obs = 1.0
    age_below = delayed_tau_mass_weighted_age_gyr(t_obs, t_obs / (1.0e-2 * (1.0 - 1.0e-7)))
    age_above = delayed_tau_mass_weighted_age_gyr(t_obs, t_obs / (1.0e-2 * (1.0 + 1.0e-7)))
    assert age_below == pytest.approx(age_above, rel=1e-10)


# ---------------------------------------------------------------------------
# Log-normal SFH (Gladders et al. 2013; Diemer et al. 2017)
# ---------------------------------------------------------------------------


def test_lognormal_sfh_peak_and_normalization_quadrature() -> None:
    m_tot = 5.0e10
    t0 = 4.0
    tau_ln = 0.6

    t_peak = lognormal_sfh_peak_time_gyr(t0, tau_ln)
    assert t_peak == pytest.approx(t0 * math.exp(-(tau_ln**2)), rel=1e-15)
    sfr_peak = lognormal_sfh_sfr(t_peak, m_tot, t0, tau_ln)
    assert lognormal_sfh_sfr(t_peak * 0.99, m_tot, t0, tau_ln) < sfr_peak
    assert lognormal_sfh_sfr(t_peak * 1.01, m_tot, t0, tau_ln) < sfr_peak

    # Integral over t in (0, inf) via u = ln(t/t0) substitution: dt = t du
    u_max = 12.0 * tau_ln
    total_mass_quad = _simpson(
        lambda u: lognormal_sfh_sfr(t0 * math.exp(u), m_tot, t0, tau_ln)
        * (t0 * math.exp(u))
        * YR_PER_GYR,
        -u_max,
        u_max,
        n=2000,
    )
    assert total_mass_quad == pytest.approx(m_tot, rel=1e-12)


def test_lognormal_sfh_formed_mass_median_and_quadrature() -> None:
    m_tot = 1.0e11
    t0 = 3.5
    tau_ln = 0.5

    assert lognormal_sfh_formed_mass_msun(0.0, m_tot, t0, tau_ln) == 0.0
    # Exact half-mass at t_obs == t0
    assert lognormal_sfh_formed_mass_msun(t0, m_tot, t0, tau_ln) == pytest.approx(
        0.5 * m_tot, rel=1e-15
    )

    # Quadrature match over (0, t_obs] via u = ln(t / t0)
    for t_obs in (1.2, 3.5, 9.0, 13.8):
        u_hi = math.log(t_obs / t0)
        u_lo = u_hi - 12.0 * tau_ln
        m_quad = _simpson(
            lambda u: lognormal_sfh_sfr(t0 * math.exp(u), m_tot, t0, tau_ln)
            * (t0 * math.exp(u))
            * YR_PER_GYR,
            u_lo,
            u_hi,
            n=6000,
        )
        m_analytic = lognormal_sfh_formed_mass_msun(t_obs, m_tot, t0, tau_ln)
        assert m_analytic == pytest.approx(m_quad, rel=1e-11)


def test_lognormal_sfh_mass_weighted_age_quadrature_and_tails() -> None:
    t0 = 3.0
    tau_ln = 0.7

    # Cover all three branches:
    # t_obs < t0 (z0 > 0), t0 < t_obs < t0*exp(tau_ln^2) (z0 < 0 <= z1), t_obs > t0*exp(tau_ln^2) (z1 < 0)
    for t_obs in (0.8, 3.0, 3.8, 13.8):
        u_hi = math.log(t_obs / t0)
        u_lo = u_hi - 14.0 * tau_ln
        num = _simpson(
            lambda u: (t_obs - t0 * math.exp(u))
            * lognormal_sfh_sfr(t0 * math.exp(u), 1.0, t0, tau_ln)
            * (t0 * math.exp(u)),
            u_lo,
            u_hi,
            n=6000,
        )
        den = _simpson(
            lambda u: lognormal_sfh_sfr(t0 * math.exp(u), 1.0, t0, tau_ln) * (t0 * math.exp(u)),
            u_lo,
            u_hi,
            n=6000,
        )
        age_analytic = lognormal_sfh_mass_weighted_age_gyr(t_obs, t0, tau_ln)
        assert age_analytic == pytest.approx(num / den, rel=1e-10)

    # Late-time asymptotic: <a_*> -> t_obs - t0 * exp(tau_ln^2 / 2)
    t_late = 1.0e4
    assert lognormal_sfh_mass_weighted_age_gyr(t_late, t0, tau_ln) == pytest.approx(
        t_late - t0 * math.exp(0.5 * tau_ln * tau_ln), rel=1e-12
    )

    # Deep left tail (z0 >> 20): finite, strictly positive, and < t_obs
    age_deep = lognormal_sfh_mass_weighted_age_gyr(1.0e-15, t0, 0.3)
    assert math.isfinite(age_deep)
    assert 0.0 < age_deep < 1.0e-15


# ---------------------------------------------------------------------------
# Frozen dataclasses and summaries
# ---------------------------------------------------------------------------


def test_frozen_dataclasses_and_summaries() -> None:
    exp_model = ExpTauSFH(sfr0_msun_yr=10, tau_gyr=2)
    assert isinstance(exp_model.sfr0_msun_yr, float)
    assert isinstance(exp_model.tau_gyr, float)
    s_exp = exp_model.summary(5.0)
    assert isinstance(s_exp, SFHSummary)
    assert s_exp.model == "exp_tau"
    assert s_exp.sfr_msun_yr == pytest.approx(exp_tau_sfr(5.0, 10.0, 2.0), rel=1e-15)
    assert s_exp.formed_mass_msun == pytest.approx(
        exp_tau_formed_mass_msun(5.0, 10.0, 2.0), rel=1e-15
    )
    assert s_exp.mass_weighted_age_gyr == pytest.approx(
        exp_tau_mass_weighted_age_gyr(5.0, 2.0), rel=1e-15
    )
    assert s_exp.specific_sfr_per_gyr == pytest.approx(
        (s_exp.sfr_msun_yr * YR_PER_GYR) / s_exp.formed_mass_msun, rel=1e-15
    )

    del_model = DelayedTauSFH(norm_msun_yr_per_gyr=4.0, tau_gyr=1.5)
    assert del_model.peak_sfr_msun_yr == pytest.approx(4.0 * 1.5 / math.e, rel=1e-15)
    s_del = del_model.summary(4.0)
    assert s_del.model == "delayed_tau"
    assert s_del.formed_mass_msun == pytest.approx(
        delayed_tau_formed_mass_msun(4.0, 4.0, 1.5), rel=1e-15
    )

    ln_model = LogNormalSFH(m_total_msun=1.0e11, t0_gyr=4.0, tau_ln=0.5)
    assert ln_model.peak_time_gyr == pytest.approx(4.0 * math.exp(-0.25), rel=1e-15)
    s_ln = ln_model.summary(4.0)
    assert s_ln.model == "lognormal"
    assert s_ln.formed_mass_msun == pytest.approx(0.5e11, rel=1e-15)

    # Deep left-tail summary still yields finite positive sSFR
    s_ln_deep = ln_model.summary(1.0e-15)
    assert math.isfinite(s_ln_deep.specific_sfr_per_gyr)
    assert s_ln_deep.specific_sfr_per_gyr > 0.0

    # Frozen immutability
    with pytest.raises(dataclasses.FrozenInstanceError):
        exp_model.tau_gyr = 3.0  # type: ignore[misc]
    with pytest.raises(dataclasses.FrozenInstanceError):
        s_exp.t_obs_gyr = 1.0  # type: ignore[misc]


# ---------------------------------------------------------------------------
# Strict input validation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad_val", [True, False, float("nan"), float("inf"), float("-inf"), "1.0"])
def test_rejects_booleans_and_non_finite_values(bad_val: object) -> None:
    with pytest.raises(ValueError):
        exp_tau_sfr(bad_val, 1.0, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        exp_tau_formed_mass_msun(1.0, bad_val, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        exp_tau_mass_weighted_age_gyr(1.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        delayed_tau_sfr(1.0, bad_val, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        delayed_tau_formed_mass_msun(1.0, 1.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        delayed_tau_mass_weighted_age_gyr(bad_val, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        lognormal_sfh_sfr(bad_val, 1.0e10, 3.0, 0.5)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        lognormal_sfh_formed_mass_msun(1.0, 1.0e10, 3.0, bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        lognormal_sfh_mass_weighted_age_gyr(1.0, bad_val, 0.5)  # type: ignore[arg-type]


def test_rejects_invalid_domains() -> None:
    with pytest.raises(ValueError):
        exp_tau_sfr(-0.1, 1.0, 1.0)
    with pytest.raises(ValueError):
        exp_tau_sfr(1.0, 0.0, 1.0)
    with pytest.raises(ValueError):
        exp_tau_sfr(1.0, 1.0, 0.0)
    with pytest.raises(ValueError):
        exp_tau_formed_mass_msun(-1.0, 1.0, 1.0)
    with pytest.raises(ValueError):
        exp_tau_mass_weighted_age_gyr(0.0, 1.0)
    with pytest.raises(ValueError):
        delayed_tau_sfr(-1.0, 1.0, 1.0)
    with pytest.raises(ValueError):
        delayed_tau_formed_mass_msun(-0.5, 1.0, 1.0)
    with pytest.raises(ValueError):
        delayed_tau_mass_weighted_age_gyr(0.0, 1.0)
    with pytest.raises(ValueError):
        lognormal_sfh_sfr(0.0, 1.0e10, 3.0, 0.5)
    with pytest.raises(ValueError):
        lognormal_sfh_formed_mass_msun(-0.1, 1.0e10, 3.0, 0.5)
    with pytest.raises(ValueError):
        lognormal_sfh_mass_weighted_age_gyr(0.0, 3.0, 0.5)
    with pytest.raises(ValueError):
        ExpTauSFH(sfr0_msun_yr=-1.0, tau_gyr=1.0)
    with pytest.raises(ValueError):
        DelayedTauSFH(norm_msun_yr_per_gyr=1.0, tau_gyr=0.0)
    with pytest.raises(ValueError):
        LogNormalSFH(m_total_msun=1.0e10, t0_gyr=3.0, tau_ln=-0.5)
