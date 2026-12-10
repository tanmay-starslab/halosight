"""Unit tests for pure-Python IMF, main-sequence lifetime, and stellar feedback utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.stellar_feedback import (
    DEFAULT_E_SN_ERG,
    DEFAULT_SN_PER_MSUN,
    IONIZING_PHOTON_RATE_CHABRIER,
    IONIZING_PHOTON_RATE_SALPETER,
    JULIAN_YEAR_S,
    KM_CM,
    KROUPA01_ALPHA0,
    KROUPA01_ALPHA1,
    KROUPA01_ALPHA2,
    KROUPA01_BREAK1_MSUN,
    KROUPA01_BREAK2_MSUN,
    MS_LIFETIME_EXPONENT,
    MS_LIFETIME_MAX_MASS_MSUN,
    MS_LIFETIME_MIN_MASS_MSUN,
    MS_LIFETIME_SOLAR_GYR,
    MSUN_G,
    SALPETER_ALPHA,
    ionizing_photon_rate_s,
    kroupa01_imf_unnormalized,
    main_sequence_lifetime_gyr,
    mass_loading_factor_eta,
    salpeter_imf_unnormalized,
    supernova_energy_rate_erg_s,
    wind_momentum_rate_dyn,
)
from cgs_client.units import JULIAN_YEAR_S as UNITS_JULIAN_YEAR_S
from cgs_client.units import KM_CM as UNITS_KM_CM
from cgs_client.units import MSUN_G as UNITS_MSUN_G


class _FakeBool_:
    """Minimal stand-in mimicking numpy.bool_ when numpy is not installed."""


_FakeBool_.__name__ = "bool_"


def test_salpeter_imf_slope_and_normalization() -> None:
    # Anchor at 1 Msun and exact power-law slope -2.35.
    assert salpeter_imf_unnormalized(1.0) == pytest.approx(1.0, rel=1e-15)
    assert salpeter_imf_unnormalized(1) == pytest.approx(1.0, rel=1e-15)

    for m1, m2 in ((0.1, 1.0), (0.5, 5.0), (2.0, 20.0), (10.0, 100.0)):
        xi1 = salpeter_imf_unnormalized(m1)
        xi2 = salpeter_imf_unnormalized(m2)
        measured_slope = math.log(xi2 / xi1) / math.log(m2 / m1)
        assert measured_slope == pytest.approx(-SALPETER_ALPHA, rel=1e-14)
        assert xi1 > xi2 > 0.0


def test_kroupa01_imf_continuity_and_segment_slopes() -> None:
    # Anchor at 1 Msun.
    assert kroupa01_imf_unnormalized(1.0) == pytest.approx(1.0, rel=1e-15)

    # Continuity across both break masses: 0.08 Msun and 0.5 Msun.
    for break_mass in (KROUPA01_BREAK1_MSUN, KROUPA01_BREAK2_MSUN):
        eps = break_mass * 1.0e-12
        at_break = kroupa01_imf_unnormalized(break_mass)
        just_below = kroupa01_imf_unnormalized(break_mass - eps)
        just_above = kroupa01_imf_unnormalized(break_mass + eps)
        assert just_below == pytest.approx(at_break, rel=1e-10)
        assert just_above == pytest.approx(at_break, rel=1e-10)
        assert just_below > at_break > just_above

    # Verify exact power-law slope in each of the three mass regimes.
    segments = (
        (0.01, 0.05, -KROUPA01_ALPHA0),
        (0.10, 0.40, -KROUPA01_ALPHA1),
        (0.60, 50.0, -KROUPA01_ALPHA2),
    )
    for m1, m2, expected_slope in segments:
        xi1 = kroupa01_imf_unnormalized(m1)
        xi2 = kroupa01_imf_unnormalized(m2)
        measured_slope = math.log(xi2 / xi1) / math.log(m2 / m1)
        assert measured_slope == pytest.approx(expected_slope, rel=1e-14)

    # Strictly decreasing across the full mass range.
    masses = (0.01, 0.05, 0.08, 0.2, 0.5, 1.0, 5.0, 20.0, 100.0)
    vals = [kroupa01_imf_unnormalized(m) for m in masses]
    for prev, curr in zip(vals, vals[1:]):
        assert prev > curr > 0.0


def test_main_sequence_lifetime_solar_and_massive_stars() -> None:
    # Exact 10 Gyr at 1 Msun.
    assert main_sequence_lifetime_gyr(1.0) == pytest.approx(MS_LIFETIME_SOLAR_GYR, rel=1e-15)
    assert main_sequence_lifetime_gyr(1) == pytest.approx(10.0, rel=1e-15)

    # ~31.6 Myr (~0.0316 Gyr) at 10 Msun.
    t_10 = main_sequence_lifetime_gyr(10.0)
    assert t_10 == pytest.approx(10.0 * math.pow(10.0, MS_LIFETIME_EXPONENT), rel=1e-15)
    assert 0.030 < t_10 < 0.033

    # Exact domain endpoints [0.5, 50.0] Msun are valid.
    t_min = main_sequence_lifetime_gyr(MS_LIFETIME_MIN_MASS_MSUN)
    t_max = main_sequence_lifetime_gyr(MS_LIFETIME_MAX_MASS_MSUN)
    assert t_min == pytest.approx(10.0 * math.pow(0.5, -2.5), rel=1e-15)
    assert t_max == pytest.approx(10.0 * math.pow(50.0, -2.5), rel=1e-15)
    assert t_min > 10.0 > t_10 > t_max > 0.0

    # Strictly decreasing with stellar mass.
    masses = (0.5, 0.8, 1.0, 2.0, 5.0, 10.0, 25.0, 50.0)
    lifetimes = [main_sequence_lifetime_gyr(m) for m in masses]
    for prev, curr in zip(lifetimes, lifetimes[1:]):
        assert prev > curr > 0.0


def test_supernova_energy_rate_scaling_and_units() -> None:
    # SFR = 0 -> 0.0 erg/s.
    assert supernova_energy_rate_erg_s(0.0) == 0.0

    # Canonical SFR = 1 Msun/yr -> ~3.17e41 erg/s.
    e_dot_1 = supernova_energy_rate_erg_s(1.0)
    expected_1 = DEFAULT_SN_PER_MSUN * DEFAULT_E_SN_ERG / JULIAN_YEAR_S
    assert e_dot_1 == pytest.approx(expected_1, rel=1e-15)
    assert 3.16e41 < e_dot_1 < 3.18e41

    # Linear scaling in SFR, sn_per_msun, and e_sn_erg.
    assert supernova_energy_rate_erg_s(5.0) == pytest.approx(5.0 * e_dot_1, rel=1e-15)
    assert supernova_energy_rate_erg_s(1.0, sn_per_msun=0.02) == pytest.approx(
        2.0 * e_dot_1, rel=1e-15
    )
    assert supernova_energy_rate_erg_s(1.0, e_sn_erg=2.0e51) == pytest.approx(
        2.0 * e_dot_1, rel=1e-15
    )
    assert supernova_energy_rate_erg_s(3.5, sn_per_msun=0.015, e_sn_erg=1.2e51) == pytest.approx(
        3.5 * 0.015 * 1.2e51 / JULIAN_YEAR_S, rel=1e-15
    )


def test_ionizing_photon_rate_imfs_and_scaling() -> None:
    assert ionizing_photon_rate_s(0.0) == 0.0
    assert ionizing_photon_rate_s(0.0, imf="salpeter") == 0.0

    q_chab = ionizing_photon_rate_s(1.0)
    q_salp = ionizing_photon_rate_s(1.0, imf="salpeter")
    assert q_chab == pytest.approx(IONIZING_PHOTON_RATE_CHABRIER, rel=1e-15)
    assert q_salp == pytest.approx(IONIZING_PHOTON_RATE_SALPETER, rel=1e-15)
    assert q_chab > q_salp

    # Case-insensitive and whitespace-tolerant IMF selection.
    assert ionizing_photon_rate_s(2.5, imf="  CHABRIER ") == pytest.approx(
        2.5 * IONIZING_PHOTON_RATE_CHABRIER, rel=1e-15
    )
    assert ionizing_photon_rate_s(2.5, imf="Salpeter") == pytest.approx(
        2.5 * IONIZING_PHOTON_RATE_SALPETER, rel=1e-15
    )


def test_mass_loading_factor_eta() -> None:
    assert mass_loading_factor_eta(0.0, 2.0) == 0.0
    assert mass_loading_factor_eta(5.0, 5.0) == pytest.approx(1.0, rel=1e-15)
    assert mass_loading_factor_eta(12.0, 3.0) == pytest.approx(4.0, rel=1e-15)
    assert mass_loading_factor_eta(0.5, 10.0) == pytest.approx(0.05, rel=1e-15)


def test_wind_momentum_rate_unit_conversion_and_consistency() -> None:
    # Constants match cgs_client.units exactly.
    assert MSUN_G == UNITS_MSUN_G
    assert JULIAN_YEAR_S == UNITS_JULIAN_YEAR_S
    assert KM_CM == UNITS_KM_CM

    # Zero outflow or zero velocity gives 0.0 dyn.
    assert wind_momentum_rate_dyn(0.0, 300.0) == 0.0
    assert wind_momentum_rate_dyn(2.0, 0.0) == 0.0

    # Exact CGS conversion: p_dot = (M_dot [Msun/yr] * MSUN_G / JULIAN_YEAR_S) * (v [km/s] * 1e5).
    p_dot_1_100 = wind_momentum_rate_dyn(1.0, 100.0)
    expected = (MSUN_G / JULIAN_YEAR_S) * (100.0 * KM_CM)
    assert p_dot_1_100 == pytest.approx(expected, rel=1e-15)
    assert 6.29e32 < p_dot_1_100 < 6.31e32

    # Bilinear scaling in mass-loss rate and outflow velocity.
    assert wind_momentum_rate_dyn(3.0, 200.0) == pytest.approx(6.0 * p_dot_1_100, rel=1e-15)


@pytest.mark.parametrize(
    "bad",
    [True, False, _FakeBool_(), float("nan"), float("inf"), float("-inf"), "1.0", None, 1 + 0j],
)
def test_boolean_non_finite_and_non_real_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        salpeter_imf_unnormalized(bad)
    with pytest.raises(ValueError):
        kroupa01_imf_unnormalized(bad)
    with pytest.raises(ValueError):
        main_sequence_lifetime_gyr(bad)
    with pytest.raises(ValueError):
        supernova_energy_rate_erg_s(bad)
    with pytest.raises(ValueError):
        supernova_energy_rate_erg_s(1.0, sn_per_msun=bad)
    with pytest.raises(ValueError):
        supernova_energy_rate_erg_s(1.0, e_sn_erg=bad)
    with pytest.raises(ValueError):
        ionizing_photon_rate_s(bad)
    with pytest.raises(ValueError):
        mass_loading_factor_eta(bad, 1.0)
    with pytest.raises(ValueError):
        mass_loading_factor_eta(1.0, bad)
    with pytest.raises(ValueError):
        wind_momentum_rate_dyn(bad, 100.0)
    with pytest.raises(ValueError):
        wind_momentum_rate_dyn(1.0, bad)


def test_sign_and_domain_guards() -> None:
    # IMF mass must be strictly positive.
    for bad_m in (0.0, -0.1, -10.0):
        with pytest.raises(ValueError):
            salpeter_imf_unnormalized(bad_m)
        with pytest.raises(ValueError):
            kroupa01_imf_unnormalized(bad_m)

    # Main-sequence lifetime restricted to [0.5, 50.0] Msun.
    for bad_m in (-1.0, 0.0, 0.499999, 50.000001, 100.0):
        with pytest.raises(ValueError):
            main_sequence_lifetime_gyr(bad_m)

    # Supernova energy rate guards.
    with pytest.raises(ValueError):
        supernova_energy_rate_erg_s(-0.1)
    for bad_pos in (0.0, -0.01):
        with pytest.raises(ValueError):
            supernova_energy_rate_erg_s(1.0, sn_per_msun=bad_pos)
        with pytest.raises(ValueError):
            supernova_energy_rate_erg_s(1.0, e_sn_erg=bad_pos)

    # Ionizing photon rate guards.
    with pytest.raises(ValueError):
        ionizing_photon_rate_s(-1.0)
    for bad_imf in ("kroupa", "top-heavy", "", "   "):
        with pytest.raises(ValueError):
            ionizing_photon_rate_s(1.0, imf=bad_imf)
    for non_str_imf in (None, 123, True):
        with pytest.raises(ValueError):
            ionizing_photon_rate_s(1.0, imf=non_str_imf)  # type: ignore[arg-type]

    # Mass-loading factor guards.
    with pytest.raises(ValueError):
        mass_loading_factor_eta(-1.0, 1.0)
    with pytest.raises(ValueError):
        mass_loading_factor_eta(1.0, 0.0)
    with pytest.raises(ValueError):
        mass_loading_factor_eta(1.0, -2.0)

    # Wind momentum rate guards.
    with pytest.raises(ValueError):
        wind_momentum_rate_dyn(-1.0, 100.0)
    with pytest.raises(ValueError):
        wind_momentum_rate_dyn(1.0, -100.0)
