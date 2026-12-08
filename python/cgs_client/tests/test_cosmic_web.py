"""Unit tests for pure-Python cosmic web, halo multiplicity, and linear bias utilities."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Any

import pytest

from cgs_client.cosmic_web import (
    DEFAULT_DELTA_C,
    DEFAULT_RHO_M0_MSUN_MPC3,
    DEFAULT_TINKER10_DELTA_VIR,
    SHETH_TORMEN99_A,
    SHETH_TORMEN99_A_NORM,
    SHETH_TORMEN99_P,
    TINKER10_B,
    TINKER10_B_EXP,
    TINKER10_C_EXP,
    HaloPeakSummary,
    Tinker10BiasParams,
    halo_peak_summary,
    lagrangian_radius_mpc,
    mo_white96_halo_bias,
    peak_height_nu,
    press_schechter_f_nu,
    sheth_tormen_f_nu,
    tinker10_bias_parameters,
    tinker10_halo_bias,
    tophat_window_fourier,
)


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def _simpson_integrate(func: Any, a: float, b: float, n_steps: int) -> float:
    """Composite Simpson's rule on [a, b] with even n_steps."""
    assert n_steps % 2 == 0
    h = (b - a) / n_steps
    total = func(a) + func(b)
    for i in range(1, n_steps):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * func(a + i * h)
    return total * (h / 3.0)


def test_tophat_window_fourier_zero_and_small_x_maclaurin() -> None:
    # Exact value at x = 0.
    assert tophat_window_fourier(0.0) == 1.0
    assert tophat_window_fourier(0) == 1.0

    # Tiny x must have zero catastrophic cancellation and match 1 - x^2/10 + x^4/280.
    for x in (1e-8, 1e-6, 1e-4, 1e-3, 1e-2, 0.05):
        w = tophat_window_fourier(x)
        expected = 1.0 - (x**2) / 10.0 + (x**4) / 280.0 - (x**6) / 15120.0 + (x**8) / 1330560.0
        assert w == pytest.approx(expected, rel=1e-15, abs=0.0)
        assert 0.0 < w <= 1.0

    # Strict monotonic decrease across the small-x regime.
    assert tophat_window_fourier(1e-6) < 1.0
    assert tophat_window_fourier(1e-4) < tophat_window_fourier(1e-6)


def test_tophat_window_fourier_continuity_and_zeros() -> None:
    # Smooth continuity across the Maclaurin/trigonometric crossover at x = 0.1.
    x_below = 0.1 - 1e-12
    x_at = 0.1
    x_above = 0.1 + 1e-12
    w_below = tophat_window_fourier(x_below)
    w_at = tophat_window_fourier(x_at)
    w_above = tophat_window_fourier(x_above)
    assert w_below == pytest.approx(w_at, rel=1e-11)
    assert w_above == pytest.approx(w_at, rel=1e-11)

    # Maclaurin expansion at x = 0.1 agrees with direct trig formula to ~1e-13.
    direct_at = 3.0 * (math.sin(0.1) - 0.1 * math.cos(0.1)) / (0.1**3)
    assert w_below == pytest.approx(direct_at, rel=1e-12)

    # First two non-trivial roots of tan(x) = x yield W(x) == 0.
    root1 = 4.493409457909064
    root2 = 7.725251836937707
    assert tophat_window_fourier(root1) == pytest.approx(0.0, abs=1e-14)
    assert tophat_window_fourier(root2) == pytest.approx(0.0, abs=1e-14)

    # Negative first side-lobe between root1 and root2.
    assert tophat_window_fourier(5.5) < 0.0
    assert tophat_window_fourier(9.0) > 0.0

    # Bounded by |W(x)| <= 1 and overflow-safe at extreme x.
    for x in (0.5, 1.0, 2.0, 5.5, 10.0, 100.0, 1e6):
        assert abs(tophat_window_fourier(x)) <= 1.0

    w_huge = tophat_window_fourier(1e150)
    assert math.isfinite(w_huge)
    assert abs(w_huge) < 1e-200


def test_lagrangian_radius_mpc_identities_and_scales() -> None:
    # Exact mass-volume identity: (4/3) pi R_L^3 rho_m0 == M.
    for mass in (1e8, 1e10, 1e12, 1e14, 1e15):
        r_lag = lagrangian_radius_mpc(mass)
        enclosed_mass = (4.0 / 3.0) * math.pi * (r_lag**3) * DEFAULT_RHO_M0_MSUN_MPC3
        assert enclosed_mass == pytest.approx(mass, rel=1e-14)

    # Milky Way (~1e12 Msun) -> R_L ~ 1.82 Mpc; cluster (~1e15 Msun) -> ~18.2 Mpc.
    r_mw = lagrangian_radius_mpc(1e12)
    r_cluster = lagrangian_radius_mpc(1e15)
    assert 1.80 < r_mw < 1.85
    assert r_cluster == pytest.approx(10.0 * r_mw, rel=1e-14)

    # Exact cube-root mass scaling and inverse cube-root density scaling.
    assert lagrangian_radius_mpc(8.0e12) == pytest.approx(2.0 * r_mw, rel=1e-14)
    assert lagrangian_radius_mpc(1e12, rho_m0_msun_mpc3=8.0 * DEFAULT_RHO_M0_MSUN_MPC3) == pytest.approx(
        0.5 * r_mw, rel=1e-14
    )


def test_peak_height_nu_exact_and_scaling() -> None:
    assert peak_height_nu(DEFAULT_DELTA_C) == pytest.approx(1.0, rel=1e-15)
    assert peak_height_nu(0.843) == pytest.approx(2.0, rel=1e-15)
    assert peak_height_nu(0.5, delta_c=1.5) == pytest.approx(3.0, rel=1e-15)
    assert peak_height_nu(2.0) == pytest.approx(0.5 * peak_height_nu(1.0), rel=1e-15)


def test_press_schechter_f_nu_peak_and_quadrature_normalization() -> None:
    # Exact value at nu = 1 and unique maximum at nu = 1.
    expected_at_1 = math.sqrt(2.0 / math.pi) * math.exp(-0.5)
    f_at_1 = press_schechter_f_nu(1.0)
    assert f_at_1 == pytest.approx(expected_at_1, rel=1e-15)
    assert f_at_1 > press_schechter_f_nu(0.99)
    assert f_at_1 > press_schechter_f_nu(1.01)

    # Exact normalization: integral_0^infty f_PS(nu) d(ln nu) == 1.
    # Substitute u = ln(nu), nu = exp(u), d(ln nu) = du over [-25, 3.5].
    integral_ln_nu = _simpson_integrate(
        lambda u: press_schechter_f_nu(math.exp(u)),
        -25.0,
        3.5,
        n_steps=4000,
    )
    assert integral_ln_nu == pytest.approx(1.0, rel=1e-9)

    # Overflow/underflow safety at extreme peak heights.
    assert press_schechter_f_nu(50.0) == 0.0
    assert press_schechter_f_nu(1e200) == 0.0


def test_sheth_tormen_f_nu_ps_recovery_normalization_and_high_nu_excess() -> None:
    # Default arguments match exported Sheth & Tormen (1999) constants exactly.
    assert sheth_tormen_f_nu(1.5) == pytest.approx(
        sheth_tormen_f_nu(1.5, a_norm=SHETH_TORMEN99_A_NORM, a_st=SHETH_TORMEN99_A, p_st=SHETH_TORMEN99_P),
        rel=1e-15,
    )

    # Exact Press-Schechter recovery for (A=0.5, a=1.0, p=0.0).
    for nu in (0.1, 0.5, 1.0, 2.0, 3.5, 5.0):
        f_st_as_ps = sheth_tormen_f_nu(nu, a_norm=0.5, a_st=1.0, p_st=0.0)
        assert f_st_as_ps == pytest.approx(press_schechter_f_nu(nu), rel=1e-15)

    # Default Sheth-Tormen (1999) normalization: integral f_ST(nu) d(ln nu) == A * [1 + 2^-p Gamma(1/2 - p)/sqrt(pi)].
    analytic_norm = SHETH_TORMEN99_A_NORM * (
        1.0 + math.pow(2.0, -SHETH_TORMEN99_P) * math.gamma(0.5 - SHETH_TORMEN99_P) / math.sqrt(math.pi)
    )
    assert analytic_norm == pytest.approx(1.0, abs=1e-4)

    integral_st = _simpson_integrate(
        lambda u: sheth_tormen_f_nu(math.exp(u)),
        -40.0,
        4.0,
        n_steps=6000,
    )
    assert integral_st == pytest.approx(analytic_norm, rel=1e-6)

    # Ellipsoidal collapse (a = 0.707 < 1) predicts significantly more rare massive halos than PS.
    for nu in (2.5, 3.0, 4.0):
        assert sheth_tormen_f_nu(nu) > press_schechter_f_nu(nu)

    # Overflow/underflow safety at extreme peak heights (both huge and tiny positive nu).
    assert sheth_tormen_f_nu(100.0) == 0.0
    assert sheth_tormen_f_nu(1e200) == 0.0

    # Regression test: tiny nu must not underflow a * nu^2 to 0 before negative power.
    nu_tiny = 1e-200
    s_tiny = math.sqrt(SHETH_TORMEN99_A) * nu_tiny
    expected_tiny = (
        SHETH_TORMEN99_A_NORM
        * math.sqrt(2.0 / math.pi)
        * math.pow(s_tiny, 1.0 - 2.0 * SHETH_TORMEN99_P)
    )
    f_tiny = sheth_tormen_f_nu(nu_tiny)
    assert math.isfinite(f_tiny)
    assert f_tiny == pytest.approx(expected_tiny, rel=1e-14)
    assert halo_peak_summary(1e12, 1e200).f_st > 0.0


def test_mo_white96_halo_bias_identities_and_monotonicity() -> None:
    # Exact unbiased characteristic mass at nu = 1.
    assert mo_white96_halo_bias(1.0) == 1.0
    assert mo_white96_halo_bias(1.0, delta_c=1.6) == 1.0

    # Rare peaks (nu > 1) have b > 1; low-mass halos (nu < 1) have b < 1.
    assert mo_white96_halo_bias(0.5) < 1.0
    assert mo_white96_halo_bias(2.0) > 1.0
    assert mo_white96_halo_bias(2.0) == pytest.approx(1.0 + 3.0 / DEFAULT_DELTA_C, rel=1e-15)

    # Strictly monotonically increasing with nu.
    nus = (0.2, 0.5, 1.0, 1.5, 2.0, 3.0, 4.0)
    biases = [mo_white96_halo_bias(nu) for nu in nus]
    for prev, curr in zip(biases, biases[1:]):
        assert curr > prev


def test_tinker10_bias_parameters_and_halo_bias() -> None:
    params_200 = tinker10_bias_parameters(DEFAULT_TINKER10_DELTA_VIR)
    assert isinstance(params_200, Tinker10BiasParams)
    y_200 = math.log10(200.0)
    exp_200 = math.exp(-((4.0 / y_200) ** 4))
    assert params_200.delta_vir == 200.0
    assert params_200.y == pytest.approx(y_200, rel=1e-15)
    assert params_200.A == pytest.approx(1.0 + 0.24 * y_200 * exp_200, rel=1e-15)
    assert params_200.a == pytest.approx(0.44 * y_200 - 0.88, rel=1e-15)
    assert params_200.B == TINKER10_B
    assert params_200.b == TINKER10_B_EXP
    assert params_200.C == pytest.approx(0.019 + 0.107 * y_200 + 0.19 * exp_200, rel=1e-15)
    assert params_200.c == TINKER10_C_EXP

    # Immutability of frozen dataclass.
    with pytest.raises(FrozenInstanceError):
        params_200.A = 2.0  # type: ignore[misc]

    # At Delta = 100, y = 2.0 so a == 0 exactly and suppression term == 0.5.
    params_100 = tinker10_bias_parameters(100.0)
    assert params_100.a == pytest.approx(0.0, abs=1e-15)
    b_100_nu1 = tinker10_halo_bias(1.0, delta_vir=100.0)
    expected_100_nu1 = 1.0 - 0.5 * params_100.A + params_100.B + params_100.C
    assert b_100_nu1 == pytest.approx(expected_100_nu1, rel=1e-15)

    # Positive bias rising steeply for massive cluster peaks (nu >= 2).
    b_nu1 = tinker10_halo_bias(1.0)
    b_nu2 = tinker10_halo_bias(2.0)
    b_nu3 = tinker10_halo_bias(3.0)
    b_nu4 = tinker10_halo_bias(4.0)
    assert 0.8 < b_nu1 < 1.2
    assert b_nu2 > 2.0
    assert b_nu3 > 5.0
    assert b_nu4 > 9.0
    assert b_nu1 < b_nu2 < b_nu3 < b_nu4

    # Higher overdensity yields stronger bias at fixed massive peak height.
    assert tinker10_halo_bias(3.0, delta_vir=500.0) > tinker10_halo_bias(3.0, delta_vir=200.0)

    # Numerical stability near Delta -> 1+ and at extreme peak heights.
    b_near_1 = tinker10_halo_bias(1.5, delta_vir=1.0 + 1e-9)
    assert math.isfinite(b_near_1)
    assert b_near_1 > 0.0
    assert math.isfinite(tinker10_halo_bias(1e-10))
    assert math.isfinite(tinker10_halo_bias(50.0))


def test_halo_peak_summary_consistency_and_immutability() -> None:
    summary = halo_peak_summary(1e14, 0.75, delta_vir=200.0)
    assert isinstance(summary, HaloPeakSummary)
    assert summary.halo_mass_msun == 1e14
    assert summary.sigma_m == 0.75
    assert summary.delta_c == DEFAULT_DELTA_C
    assert summary.delta_vir == 200.0
    assert summary.lagrangian_radius_mpc == pytest.approx(lagrangian_radius_mpc(1e14), rel=1e-15)
    assert summary.nu == pytest.approx(peak_height_nu(0.75), rel=1e-15)
    assert summary.f_ps == pytest.approx(press_schechter_f_nu(summary.nu), rel=1e-15)
    assert summary.f_st == pytest.approx(sheth_tormen_f_nu(summary.nu), rel=1e-15)
    assert summary.bias_mw96 == pytest.approx(mo_white96_halo_bias(summary.nu), rel=1e-15)
    assert summary.bias_tinker10 == pytest.approx(tinker10_halo_bias(summary.nu), rel=1e-15)

    with pytest.raises(FrozenInstanceError):
        summary.nu = 2.0  # type: ignore[misc]


@pytest.mark.parametrize("bad_val", [math.nan, math.inf, -math.inf, True, False, _FakeBool_(), "1.0", None])
def test_validation_rejects_non_finite_bool_and_non_numeric(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        tophat_window_fourier(bad_val)
    with pytest.raises(ValueError):
        lagrangian_radius_mpc(bad_val)
    with pytest.raises(ValueError):
        lagrangian_radius_mpc(1e12, rho_m0_msun_mpc3=bad_val)
    with pytest.raises(ValueError):
        peak_height_nu(bad_val)
    with pytest.raises(ValueError):
        peak_height_nu(1.0, delta_c=bad_val)
    with pytest.raises(ValueError):
        press_schechter_f_nu(bad_val)
    with pytest.raises(ValueError):
        sheth_tormen_f_nu(bad_val)
    with pytest.raises(ValueError):
        mo_white96_halo_bias(bad_val)
    with pytest.raises(ValueError):
        tinker10_halo_bias(bad_val)
    with pytest.raises(ValueError):
        tinker10_halo_bias(1.0, delta_vir=bad_val)
    with pytest.raises(ValueError):
        tinker10_bias_parameters(bad_val)
    with pytest.raises(ValueError):
        halo_peak_summary(bad_val, 1.0)
    with pytest.raises(ValueError):
        halo_peak_summary(1e12, bad_val)


def test_validation_domain_boundaries() -> None:
    # Negative x rejected for window.
    with pytest.raises(ValueError):
        tophat_window_fourier(-1e-6)

    # Non-positive inputs rejected where strictly positive is required.
    for non_pos in (0.0, -1.0):
        with pytest.raises(ValueError):
            lagrangian_radius_mpc(non_pos)
        with pytest.raises(ValueError):
            lagrangian_radius_mpc(1e12, rho_m0_msun_mpc3=non_pos)
        with pytest.raises(ValueError):
            peak_height_nu(non_pos)
        with pytest.raises(ValueError):
            peak_height_nu(1.0, delta_c=non_pos)
        with pytest.raises(ValueError):
            press_schechter_f_nu(non_pos)
        with pytest.raises(ValueError):
            sheth_tormen_f_nu(non_pos)
        with pytest.raises(ValueError):
            sheth_tormen_f_nu(1.0, a_norm=non_pos)
        with pytest.raises(ValueError):
            sheth_tormen_f_nu(1.0, a_st=non_pos)
        with pytest.raises(ValueError):
            mo_white96_halo_bias(non_pos)
        with pytest.raises(ValueError):
            mo_white96_halo_bias(1.0, delta_c=non_pos)
        with pytest.raises(ValueError):
            tinker10_halo_bias(non_pos)
        with pytest.raises(ValueError):
            tinker10_halo_bias(1.0, delta_c=non_pos)

    # Sheth-Tormen p_st must satisfy 0 <= p_st < 0.5.
    with pytest.raises(ValueError):
        sheth_tormen_f_nu(1.0, p_st=-0.1)
    with pytest.raises(ValueError):
        sheth_tormen_f_nu(1.0, p_st=0.5)
    with pytest.raises(ValueError):
        sheth_tormen_f_nu(1.0, p_st=0.7)

    # Tinker10 delta_vir must satisfy delta_vir > 1.0.
    for bad_delta in (-200.0, 0.0, 0.5, 1.0):
        with pytest.raises(ValueError):
            tinker10_bias_parameters(bad_delta)
        with pytest.raises(ValueError):
            tinker10_halo_bias(1.0, delta_vir=bad_delta)
