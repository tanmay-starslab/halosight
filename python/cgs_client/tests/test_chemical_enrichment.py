"""Unit tests for pure-Python galactic chemical evolution & abundance-ratio utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

import cgs_client.chemical_enrichment as chem
from cgs_client.chemical_enrichment import (
    ASPLUND09_SOLAR_TWELVE_PLUS_LOG_OH,
    DEFAULT_RETURN_FRACTION_R,
    bracket_abundance_dex,
    closed_box_metallicity,
    effective_yield_from_obs,
    gas_fraction,
    leaky_box_metallicity,
    linear_ratio_from_bracket_dex,
    log_oh_from_metallicity_zsun,
    metallicity_zsun_from_log_oh,
)


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def test_closed_box_exact_identities_and_monotonicity() -> None:
    y_true = 0.02

    # Exact primordial boundary: Z(f_gas = 1) == +0.0 (no negative zero).
    z_primordial = closed_box_metallicity(1.0, y_true)
    assert z_primordial == 0.0
    assert math.copysign(1.0, z_primordial) == 1.0
    assert closed_box_metallicity(1, y_true) == 0.0

    # Exact e-folding identity: Z(e^-1) == y, and Z(e^-k) == k * y.
    assert closed_box_metallicity(math.exp(-1.0), y_true) == pytest.approx(y_true, rel=1e-15)
    for k in (0.25, 0.5, 2.0, 3.5):
        assert closed_box_metallicity(math.exp(-k), y_true) == pytest.approx(k * y_true, rel=1e-14)

    # Strictly decreases with increasing gas fraction and scales linearly with yield.
    f_grid = (0.05, 0.1, 0.25, 0.5, 0.8, 1.0)
    z_grid = [closed_box_metallicity(f, y_true) for f in f_grid]
    for prev, curr in zip(z_grid, z_grid[1:]):
        assert curr < prev

    assert closed_box_metallicity(0.3, 2.5 * y_true) == pytest.approx(
        2.5 * closed_box_metallicity(0.3, y_true), rel=1e-15
    )


def test_leaky_box_reduces_to_closed_box_and_suppresses_with_outflows() -> None:
    y_true = 0.015

    # Exact equality with closed-box when mass_loading_eta == 0.0.
    for f_gas in (0.05, math.exp(-1.0), 0.5, 0.9, 1.0):
        for r_val in (0.0, 0.25, DEFAULT_RETURN_FRACTION_R, 0.7):
            assert leaky_box_metallicity(f_gas, y_true, 0.0, return_fraction_r=r_val) == closed_box_metallicity(
                f_gas, y_true
            )

    # Exact +0.0 at f_gas == 1.0 even for strong outflows.
    z_one = leaky_box_metallicity(1.0, y_true, 5.0)
    assert z_one == 0.0
    assert math.copysign(1.0, z_one) == 1.0

    # Strict reduction Z_leaky < Z_closed for eta > 0 and f_gas < 1.
    f_gas = 0.25
    z_closed = closed_box_metallicity(f_gas, y_true)
    for eta in (0.1, 0.5, 1.0, 3.0, 10.0):
        z_leaky = leaky_box_metallicity(f_gas, y_true, eta)
        expected = z_closed / (1.0 + eta / (1.0 - DEFAULT_RETURN_FRACTION_R))
        assert z_leaky < z_closed
        assert z_leaky == pytest.approx(expected, rel=1e-15)

    # Higher mass-loading monotonically lowers metallicity.
    z_etas = [leaky_box_metallicity(f_gas, y_true, eta) for eta in (0.0, 0.5, 1.0, 2.0, 5.0)]
    for prev, curr in zip(z_etas, z_etas[1:]):
        assert curr < prev

    # Higher return fraction R (smaller 1 - R) increases effective eta/(1-R) and lowers Z.
    z_r0 = leaky_box_metallicity(f_gas, y_true, 2.0, return_fraction_r=0.0)
    z_r4 = leaky_box_metallicity(f_gas, y_true, 2.0, return_fraction_r=0.4)
    z_r6 = leaky_box_metallicity(f_gas, y_true, 2.0, return_fraction_r=0.6)
    assert z_r0 == pytest.approx(z_closed / 3.0, rel=1e-15)
    assert z_r6 < z_r4 < z_r0


def test_effective_yield_exact_inversion_and_outflow_diagnostic() -> None:
    y_true = 0.02

    # Exact recovery of true yield from closed-box metallicity across (0, 1).
    for f_gas in (0.01, 0.1, math.exp(-1.0), 0.5, 0.9, 0.999):
        z_cb = closed_box_metallicity(f_gas, y_true)
        assert effective_yield_from_obs(z_cb, f_gas) == pytest.approx(y_true, rel=1e-14)

    # Outflow-modified leaky box yields y_eff = y / (1 + eta / (1 - R)) < y.
    eta = 1.8
    r_val = 0.4
    for f_gas in (0.1, 0.35, 0.7):
        z_lb = leaky_box_metallicity(f_gas, y_true, eta, return_fraction_r=r_val)
        y_eff = effective_yield_from_obs(z_lb, f_gas)
        assert y_eff < y_true
        assert y_eff == pytest.approx(y_true / (1.0 + eta / (1.0 - r_val)), rel=1e-14)

    # Zero metallicity produces zero effective yield.
    assert effective_yield_from_obs(0.0, 0.5) == 0.0


def test_bracket_abundance_and_linear_ratio_round_trip() -> None:
    # Asplund et al. (2009) solar O/H number ratio ~ 4.8978e-4.
    oh_sun = 4.897788193684461e-4

    # Exact solar identity.
    assert bracket_abundance_dex(oh_sun, oh_sun) == 0.0
    assert linear_ratio_from_bracket_dex(0.0, oh_sun) == oh_sun

    # Exact decade shifts.
    assert bracket_abundance_dex(10.0 * oh_sun, oh_sun) == pytest.approx(1.0, abs=1e-15)
    assert bracket_abundance_dex(0.1 * oh_sun, oh_sun) == pytest.approx(-1.0, abs=1e-15)
    assert linear_ratio_from_bracket_dex(-1.0, oh_sun) == pytest.approx(0.1 * oh_sun, rel=1e-15)
    assert linear_ratio_from_bracket_dex(0.5, oh_sun) == pytest.approx(math.sqrt(10.0) * oh_sun, rel=1e-15)

    # Round-trip in both directions across typical CGM/ISM abundance range.
    for dex in (-3.0, -1.5, -0.3, 0.0, 0.25, 1.0):
        lin = linear_ratio_from_bracket_dex(dex, oh_sun)
        assert bracket_abundance_dex(lin, oh_sun) == pytest.approx(dex, abs=1e-14)

    for scale in (1e-4, 0.05, 0.3, 1.0, 2.5, 15.0):
        obs = scale * oh_sun
        dex = bracket_abundance_dex(obs, oh_sun)
        assert linear_ratio_from_bracket_dex(dex, oh_sun) == pytest.approx(obs, rel=1e-14)

    # Extreme ratio overflow/underflow safety in both directions.
    assert bracket_abundance_dex(1.0e300, 1.0e-100) == pytest.approx(400.0, rel=1e-14)
    assert bracket_abundance_dex(1.0e-300, 1.0e100) == pytest.approx(-400.0, rel=1e-14)
    assert linear_ratio_from_bracket_dex(400.0, 1.0e-100) == pytest.approx(1.0e300, rel=1e-12)
    assert linear_ratio_from_bracket_dex(-400.0, 1.0e100) == pytest.approx(1.0e-300, rel=1e-12)


def test_asplund09_log_oh_and_metallicity_zsun_round_trip() -> None:
    assert ASPLUND09_SOLAR_TWELVE_PLUS_LOG_OH == 8.69

    # Exact solar anchor: 12 + log(O/H) = 8.69 <=> Z = 1.0 Zsun.
    assert metallicity_zsun_from_log_oh(8.69) == 1.0
    assert log_oh_from_metallicity_zsun(1.0) == 8.69

    # Exact decade shifts.
    assert metallicity_zsun_from_log_oh(7.69) == pytest.approx(0.1, rel=1e-15)
    assert metallicity_zsun_from_log_oh(9.69) == pytest.approx(10.0, rel=1e-15)
    assert log_oh_from_metallicity_zsun(0.1) == pytest.approx(7.69, abs=1e-14)
    assert log_oh_from_metallicity_zsun(10.0) == pytest.approx(9.69, abs=1e-14)

    # Custom solar oxygen scale (e.g. Grevesse & Sauval 1998: 8.83).
    assert metallicity_zsun_from_log_oh(8.83, solar_twelve_plus_log_oh=8.83) == 1.0
    assert log_oh_from_metallicity_zsun(1.0, solar_twelve_plus_log_oh=8.83) == 8.83

    # Exact round-trip in both directions.
    for log_oh in (6.5, 7.69, 8.2, 8.69, 9.1, 9.69):
        z_zsun = metallicity_zsun_from_log_oh(log_oh)
        assert log_oh_from_metallicity_zsun(z_zsun) == pytest.approx(log_oh, abs=1e-14)

    for z_zsun in (0.005, 0.1, 0.3, 1.0, 2.0, 5.0):
        log_oh = log_oh_from_metallicity_zsun(z_zsun)
        assert metallicity_zsun_from_log_oh(log_oh) == pytest.approx(z_zsun, rel=1e-14)


def test_gas_fraction_and_end_to_end_consistency() -> None:
    # Exact boundary and midpoint values.
    assert gas_fraction(0.0, 1.0e10) == 0.0
    assert gas_fraction(1.0e10, 0.0) == 1.0
    assert gas_fraction(1.0e10, 1.0e10) == 0.5
    assert gas_fraction(3.0e9, 7.0e9) == pytest.approx(0.3, rel=1e-15)

    # Scale invariance and overflow safety for huge masses.
    assert gas_fraction(2.0e10, 6.0e10) == pytest.approx(gas_fraction(2.0, 6.0), rel=1e-15)
    assert gas_fraction(1.0e308, 1.0e308) == 0.5

    # End-to-end galaxy chemical evolution consistency.
    f_gas = gas_fraction(2.0e9, 8.0e9)
    assert f_gas == pytest.approx(0.2, rel=1e-15)
    y_true = 0.014
    z_gal = closed_box_metallicity(f_gas, y_true)
    assert effective_yield_from_obs(z_gal, f_gas) == pytest.approx(y_true, rel=1e-14)


@pytest.mark.parametrize("bad_val", [True, False, _FakeBool_(), "0.5", None, 1 + 0j, math.nan, math.inf, -math.inf])
def test_boolean_type_and_non_finite_guards(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        closed_box_metallicity(bad_val, 0.02)
    with pytest.raises(ValueError):
        closed_box_metallicity(0.5, bad_val)

    with pytest.raises(ValueError):
        leaky_box_metallicity(bad_val, 0.02, 1.0)
    with pytest.raises(ValueError):
        leaky_box_metallicity(0.5, bad_val, 1.0)
    with pytest.raises(ValueError):
        leaky_box_metallicity(0.5, 0.02, bad_val)
    with pytest.raises(ValueError):
        leaky_box_metallicity(0.5, 0.02, 1.0, return_fraction_r=bad_val)

    with pytest.raises(ValueError):
        effective_yield_from_obs(bad_val, 0.5)
    with pytest.raises(ValueError):
        effective_yield_from_obs(0.01, bad_val)

    with pytest.raises(ValueError):
        bracket_abundance_dex(bad_val, 1.0)
    with pytest.raises(ValueError):
        bracket_abundance_dex(1.0, bad_val)

    with pytest.raises(ValueError):
        linear_ratio_from_bracket_dex(bad_val, 1.0)
    with pytest.raises(ValueError):
        linear_ratio_from_bracket_dex(0.0, bad_val)

    with pytest.raises(ValueError):
        metallicity_zsun_from_log_oh(bad_val)
    with pytest.raises(ValueError):
        metallicity_zsun_from_log_oh(8.69, solar_twelve_plus_log_oh=bad_val)

    with pytest.raises(ValueError):
        log_oh_from_metallicity_zsun(bad_val)
    with pytest.raises(ValueError):
        log_oh_from_metallicity_zsun(1.0, solar_twelve_plus_log_oh=bad_val)

    with pytest.raises(ValueError):
        gas_fraction(bad_val, 1.0e10)
    with pytest.raises(ValueError):
        gas_fraction(1.0e10, bad_val)


def test_domain_and_sign_guards() -> None:
    # closed_box_metallicity: gas_fraction in (0, 1], true_yield_y > 0.
    for bad_f in (-0.1, 0.0, 1.0001):
        with pytest.raises(ValueError):
            closed_box_metallicity(bad_f, 0.02)
    for bad_y in (-0.01, 0.0):
        with pytest.raises(ValueError):
            closed_box_metallicity(0.5, bad_y)

    # leaky_box_metallicity: gas_fraction in (0, 1], y > 0, eta >= 0, R in [0, 1).
    for bad_f in (-0.1, 0.0, 1.1):
        with pytest.raises(ValueError):
            leaky_box_metallicity(bad_f, 0.02, 1.0)
    for bad_y in (-0.01, 0.0):
        with pytest.raises(ValueError):
            leaky_box_metallicity(0.5, bad_y, 1.0)
    with pytest.raises(ValueError):
        leaky_box_metallicity(0.5, 0.02, -0.01)
    for bad_r in (-0.1, 1.0, 1.2):
        with pytest.raises(ValueError):
            leaky_box_metallicity(0.5, 0.02, 1.0, return_fraction_r=bad_r)

    # effective_yield_from_obs: Z >= 0, gas_fraction in (0, 1).
    with pytest.raises(ValueError):
        effective_yield_from_obs(-0.001, 0.5)
    for bad_f in (-0.1, 0.0, 1.0, 1.1):
        with pytest.raises(ValueError):
            effective_yield_from_obs(0.01, bad_f)

    # bracket_abundance_dex & linear_ratio_from_bracket_dex: positive ratios.
    for bad_r in (-1.0, 0.0):
        with pytest.raises(ValueError):
            bracket_abundance_dex(bad_r, 1.0)
        with pytest.raises(ValueError):
            bracket_abundance_dex(1.0, bad_r)
        with pytest.raises(ValueError):
            linear_ratio_from_bracket_dex(0.0, bad_r)

    # log_oh_from_metallicity_zsun: z_zsun > 0.
    for bad_z in (-0.5, 0.0):
        with pytest.raises(ValueError):
            log_oh_from_metallicity_zsun(bad_z)

    # gas_fraction: non-negative masses, not both zero.
    with pytest.raises(ValueError):
        gas_fraction(-1.0, 1.0)
    with pytest.raises(ValueError):
        gas_fraction(1.0, -1.0)
    with pytest.raises(ValueError):
        gas_fraction(0.0, 0.0)


def test_public_exports() -> None:
    for name in chem.__all__:
        assert hasattr(chem, name)
