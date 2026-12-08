"""Unit tests for cgs_client.galaxy_stellar_tracks_zams."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import galaxy_stellar_tracks_zams as zams
from cgs_client.galaxy_stellar_tracks_zams import (
    DEFAULT_SOLAR_MS_GYR,
    L_SUN_W,
    R_SUN_M,
    SECONDS_PER_GYR,
    SECONDS_PER_MYR,
    SIGMA_SB_SI,
    T_EFF_SUN_K,
    ZAMS_L_BREAK_HIGH_MSUN,
    ZAMS_L_BREAK_LOW_MSUN,
    ZAMS_L_BREAK_MID_MSUN,
    ZAMS_L_COEFF_EDDINGTON,
    ZAMS_L_COEFF_HIGH,
    ZAMS_L_COEFF_LOW,
    ZAMS_L_COEFF_MID,
    ZAMS_L_SLOPE_EDDINGTON,
    ZAMS_L_SLOPE_HIGH,
    ZAMS_L_SLOPE_LOW,
    ZAMS_L_SLOPE_MID,
    ZAMS_R_BREAK_MSUN,
    ZAMS_R_SLOPE_HIGH,
    ZAMS_R_SLOPE_LOW,
    StellarTimescales,
    ZamsStarSummary,
    kelvin_helmholtz_time_myr,
    nuclear_ms_lifetime_gyr,
    stellar_dynamical_time_s,
    stellar_effective_temp_k,
    stellar_surface_gravity_log_g,
    stellar_timescales,
    zams_luminosity_lsun,
    zams_luminosity_regime,
    zams_radius_rsun,
    zams_star_summary,
)


class _FakeNumpyBool:
    """Mimics numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"


INVALID_POSITIVE_INPUTS: tuple[Any, ...] = (
    0,
    0.0,
    -1.0,
    -1e-12,
    float("nan"),
    float("inf"),
    float("-inf"),
    True,
    False,
    _FakeNumpyBool(),
    "1.0",
    None,
)


def test_solar_anchors() -> None:
    """Verify exact and IAU 2015 nominal solar benchmark values."""
    assert zams_luminosity_lsun(1.0) == 1.0
    assert zams_radius_rsun(1.0) == 1.0
    assert nuclear_ms_lifetime_gyr(1.0, 1.0) == 10.0

    teff_sun = stellar_effective_temp_k(1.0, 1.0)
    assert math.isclose(teff_sun, T_EFF_SUN_K, abs_tol=0.05)

    log_g_sun = stellar_surface_gravity_log_g(1.0, 1.0)
    assert math.isclose(log_g_sun, 4.438, abs_tol=1e-3)

    t_kh_sun = kelvin_helmholtz_time_myr(1.0, 1.0, 1.0)
    assert math.isclose(t_kh_sun, 31.4, abs_tol=0.05)

    t_dyn_sun = stellar_dynamical_time_s(1.0, 1.0)
    assert math.isclose(t_dyn_sun, 1593.0, abs_tol=2.0)


@pytest.mark.parametrize(
    "breakpoint_msun",
    [ZAMS_L_BREAK_LOW_MSUN, ZAMS_L_BREAK_MID_MSUN, ZAMS_L_BREAK_HIGH_MSUN],
)
def test_zams_luminosity_continuity_at_breakpoints(breakpoint_msun: float) -> None:
    """Luminosity must be continuous across every mass-luminosity breakpoint (< 1e-12)."""
    eps = 1e-13 * breakpoint_msun
    l_left = zams_luminosity_lsun(breakpoint_msun - eps)
    l_exact = zams_luminosity_lsun(breakpoint_msun)
    l_right = zams_luminosity_lsun(breakpoint_msun + eps)

    assert abs(l_exact - l_left) / l_exact < 1e-12
    assert abs(l_right - l_exact) / l_exact < 1e-12
    assert l_left < l_exact < l_right


def test_zams_radius_continuity_at_solar_breakpoint() -> None:
    """Demircan & Kahraman (1991) radius relation must be continuous at M = 1 M_sun."""
    eps = 1e-13
    r_left = zams_radius_rsun(ZAMS_R_BREAK_MSUN - eps)
    r_exact = zams_radius_rsun(ZAMS_R_BREAK_MSUN)
    r_right = zams_radius_rsun(ZAMS_R_BREAK_MSUN + eps)

    assert r_exact == 1.0
    assert abs(r_exact - r_left) < 1e-12
    assert abs(r_right - r_exact) < 1e-12
    assert r_left < r_exact < r_right


def test_zams_strict_monotonicity_across_mass_grid() -> None:
    """L and R must be strictly increasing across all M > 0; T_eff strictly increases up to 55 M_sun."""
    masses = [0.08 * (300.0 / 0.08) ** (i / 200.0) for i in range(201)]
    lums = [zams_luminosity_lsun(m) for m in masses]
    rads = [zams_radius_rsun(m) for m in masses]

    for i in range(len(masses) - 1):
        assert lums[i] < lums[i + 1]
        assert rads[i] < rads[i + 1]

    # Below the Eddington-limited regime (M <= 55 M_sun), L/R^2 grows with mass so T_eff increases strictly.
    sub_edd_masses = [0.08 * (55.0 / 0.08) ** (i / 150.0) for i in range(151)]
    teffs = [
        stellar_effective_temp_k(zams_luminosity_lsun(m), zams_radius_rsun(m))
        for m in sub_edd_masses
    ]
    for i in range(len(sub_edd_masses) - 1):
        assert teffs[i] < teffs[i + 1]


@pytest.mark.parametrize(
    ("m1", "m2", "expected_slope"),
    [
        (0.10, 0.40, ZAMS_L_SLOPE_LOW),
        (0.50, 1.80, ZAMS_L_SLOPE_MID),
        (2.50, 50.0, ZAMS_L_SLOPE_HIGH),
        (60.0, 200.0, ZAMS_L_SLOPE_EDDINGTON),
    ],
)
def test_zams_luminosity_power_law_slopes(m1: float, m2: float, expected_slope: float) -> None:
    """Verify exact log-log slope within each mass-luminosity regime."""
    slope = math.log(zams_luminosity_lsun(m2) / zams_luminosity_lsun(m1)) / math.log(m2 / m1)
    assert math.isclose(slope, expected_slope, rel_tol=1e-12)


def test_zams_luminosity_coefficients_match_textbook_values() -> None:
    """Continuity-matched coefficients agree closely with canonical textbook values."""
    assert math.isclose(ZAMS_L_COEFF_LOW, 0.2383, rel_tol=1e-3)
    assert ZAMS_L_COEFF_MID == 1.0
    assert math.isclose(ZAMS_L_COEFF_HIGH, math.sqrt(2.0), rel_tol=1e-14)
    assert math.isclose(ZAMS_L_COEFF_EDDINGTON, math.sqrt(2.0) * (55.0**2.5), rel_tol=1e-14)
    assert math.isclose(ZAMS_L_COEFF_EDDINGTON, 31726.5, rel_tol=1e-4)


@pytest.mark.parametrize(
    ("m1", "m2", "expected_slope"),
    [
        (0.10, 0.95, ZAMS_R_SLOPE_LOW),
        (1.05, 50.0, ZAMS_R_SLOPE_HIGH),
    ],
)
def test_zams_radius_power_law_slopes(m1: float, m2: float, expected_slope: float) -> None:
    """Verify exact Demircan & Kahraman (1991) mass-radius slopes."""
    slope = math.log(zams_radius_rsun(m2) / zams_radius_rsun(m1)) / math.log(m2 / m1)
    assert math.isclose(slope, expected_slope, rel_tol=1e-12)


@pytest.mark.parametrize(
    ("mass_msun", "expected_regime"),
    [
        (0.1, "low_mass"),
        (0.4299, "low_mass"),
        (0.43, "solar_like"),
        (1.0, "solar_like"),
        (1.999, "solar_like"),
        (2.0, "intermediate_massive"),
        (20.0, "intermediate_massive"),
        (54.99, "intermediate_massive"),
        (55.0, "eddington_limited"),
        (120.0, "eddington_limited"),
    ],
)
def test_zams_luminosity_regime_labels(mass_msun: float, expected_regime: str) -> None:
    """Regime classifier matches exact breakpoint boundaries."""
    assert zams_luminosity_regime(mass_msun) == expected_regime


def test_stefan_boltzmann_identity() -> None:
    """Stefan-Boltzmann law L = 4 pi R^2 sigma_SB T_eff^4 holds to machine precision."""
    for lum, rad in [(0.01, 0.2), (1.0, 1.0), (16.0, 1.5), (1e5, 10.0)]:
        teff = stellar_effective_temp_k(lum, rad)
        l_reconstructed_w = 4.0 * math.pi * (rad * R_SUN_M) ** 2 * SIGMA_SB_SI * (teff**4)
        assert math.isclose(l_reconstructed_w / L_SUN_W, lum, rel_tol=1e-13)


def test_surface_gravity_scaling_invariance() -> None:
    """g = GM/R^2 implies log g(4M, 2R) == log g(M, R) and log g(10M, R) == log g(M, R) + 1."""
    base = stellar_surface_gravity_log_g(1.5, 1.2)
    assert math.isclose(stellar_surface_gravity_log_g(6.0, 2.4), base, rel_tol=1e-13)
    assert math.isclose(stellar_surface_gravity_log_g(15.0, 1.2), base + 1.0, rel_tol=1e-13)


def test_kelvin_helmholtz_and_dynamical_scaling() -> None:
    """Verify exact power-law scaling of t_KH and t_dyn."""
    t_kh_1 = kelvin_helmholtz_time_myr(1.0, 1.0, 1.0)
    t_kh_scaled = kelvin_helmholtz_time_myr(2.0, 4.0, 8.0)
    # (2^2) / (4 * 8) = 4 / 32 = 1/8
    assert math.isclose(t_kh_scaled, t_kh_1 / 8.0, rel_tol=1e-13)

    t_dyn_1 = stellar_dynamical_time_s(1.0, 1.0)
    # R -> 4R, M -> 8M => sqrt(4^3 / 8) = sqrt(64 / 8) = sqrt(8)
    assert math.isclose(
        stellar_dynamical_time_s(8.0, 4.0),
        t_dyn_1 * math.sqrt(8.0),
        rel_tol=1e-13,
    )


def test_nuclear_lifetime_custom_solar_reference() -> None:
    """Custom solar_ms_gyr scales nuclear lifetime linearly."""
    assert nuclear_ms_lifetime_gyr(1.0, 1.0, solar_ms_gyr=9.5) == 9.5
    assert math.isclose(
        nuclear_ms_lifetime_gyr(2.0, 16.0, solar_ms_gyr=DEFAULT_SOLAR_MS_GYR),
        10.0 * (2.0 / 16.0),
        rel_tol=1e-14,
    )


@pytest.mark.parametrize("mass_msun", [0.1, 0.3, 0.5, 1.0, 2.0, 5.0, 15.0, 40.0, 80.0])
def test_timescale_hierarchy_across_main_sequence(mass_msun: float) -> None:
    """Fundamental stellar hierarchy t_dyn << t_KH << t_nuc holds across the ZAMS."""
    summary = zams_star_summary(mass_msun)
    t_dyn_s = summary.dynamical_time_s
    t_kh_s = summary.kelvin_helmholtz_myr * SECONDS_PER_MYR
    t_nuc_s = summary.nuclear_ms_gyr * SECONDS_PER_GYR

    assert t_dyn_s < t_kh_s < t_nuc_s
    # Even for massive O-stars, t_KH / t_dyn >> 10^4 and t_nuc / t_KH >> 10
    assert t_kh_s / t_dyn_s > 1.0e4
    assert t_nuc_s / t_kh_s > 10.0


def test_stellar_timescales_dataclass_consistency_and_immutability() -> None:
    """StellarTimescales bundles consistent values and is frozen."""
    ts = stellar_timescales(1.0, 1.0, 1.0)
    assert isinstance(ts, StellarTimescales)
    assert math.isclose(ts.dynamical_time_s, stellar_dynamical_time_s(1.0, 1.0), rel_tol=1e-14)
    assert math.isclose(ts.kelvin_helmholtz_myr, kelvin_helmholtz_time_myr(1.0, 1.0, 1.0), rel_tol=1e-14)
    assert ts.nuclear_ms_gyr == 10.0
    assert math.isclose(
        ts.kh_to_dyn_ratio,
        (ts.kelvin_helmholtz_myr * SECONDS_PER_MYR) / ts.dynamical_time_s,
        rel_tol=1e-14,
    )
    assert math.isclose(
        ts.nuc_to_kh_ratio,
        (ts.nuclear_ms_gyr * 1.0e3) / ts.kelvin_helmholtz_myr,
        rel_tol=1e-14,
    )

    with pytest.raises(dataclasses.FrozenInstanceError):
        ts.nuclear_ms_gyr = 5.0  # type: ignore[misc]


def test_zams_star_summary_dataclass_consistency_and_immutability() -> None:
    """ZamsStarSummary fields match individual functions and the dataclass is frozen."""
    s = zams_star_summary(10.0)
    assert isinstance(s, ZamsStarSummary)
    assert s.mass_msun == 10.0
    assert s.mass_luminosity_regime == "intermediate_massive"
    assert s.luminosity_lsun == zams_luminosity_lsun(10.0)
    assert s.radius_rsun == zams_radius_rsun(10.0)
    assert s.teff_k == stellar_effective_temp_k(s.luminosity_lsun, s.radius_rsun)
    assert s.log_g_cgs == stellar_surface_gravity_log_g(10.0, s.radius_rsun)
    assert s.kelvin_helmholtz_myr == kelvin_helmholtz_time_myr(10.0, s.radius_rsun, s.luminosity_lsun)
    assert s.nuclear_ms_gyr == nuclear_ms_lifetime_gyr(10.0, s.luminosity_lsun)
    assert s.dynamical_time_s == stellar_dynamical_time_s(10.0, s.radius_rsun)

    # Massive O/B star should be hotter, lower surface gravity, and shorter-lived than the Sun
    sun = zams_star_summary(1.0)
    assert s.teff_k > sun.teff_k
    assert s.log_g_cgs < sun.log_g_cgs
    assert s.nuclear_ms_gyr < sun.nuclear_ms_gyr

    with pytest.raises(dataclasses.FrozenInstanceError):
        s.mass_msun = 2.0  # type: ignore[misc]


@pytest.mark.parametrize("bad", INVALID_POSITIVE_INPUTS)
def test_strict_input_validation_all_functions(bad: Any) -> None:
    """Every numeric parameter rejects non-positive, non-finite, boolean, and non-numeric values."""
    with pytest.raises(ValueError):
        zams_luminosity_regime(bad)
    with pytest.raises(ValueError):
        zams_luminosity_lsun(bad)
    with pytest.raises(ValueError):
        zams_radius_rsun(bad)
    with pytest.raises(ValueError):
        stellar_effective_temp_k(bad, 1.0)
    with pytest.raises(ValueError):
        stellar_effective_temp_k(1.0, bad)
    with pytest.raises(ValueError):
        stellar_surface_gravity_log_g(bad, 1.0)
    with pytest.raises(ValueError):
        stellar_surface_gravity_log_g(1.0, bad)
    with pytest.raises(ValueError):
        kelvin_helmholtz_time_myr(bad, 1.0, 1.0)
    with pytest.raises(ValueError):
        kelvin_helmholtz_time_myr(1.0, bad, 1.0)
    with pytest.raises(ValueError):
        kelvin_helmholtz_time_myr(1.0, 1.0, bad)
    with pytest.raises(ValueError):
        nuclear_ms_lifetime_gyr(bad, 1.0)
    with pytest.raises(ValueError):
        nuclear_ms_lifetime_gyr(1.0, bad)
    with pytest.raises(ValueError):
        nuclear_ms_lifetime_gyr(1.0, 1.0, solar_ms_gyr=bad)
    with pytest.raises(ValueError):
        stellar_dynamical_time_s(bad, 1.0)
    with pytest.raises(ValueError):
        stellar_dynamical_time_s(1.0, bad)
    with pytest.raises(ValueError):
        stellar_timescales(bad, 1.0, 1.0)
    with pytest.raises(ValueError):
        stellar_timescales(1.0, bad, 1.0)
    with pytest.raises(ValueError):
        stellar_timescales(1.0, 1.0, bad)
    with pytest.raises(ValueError):
        stellar_timescales(1.0, 1.0, 1.0, solar_ms_gyr=bad)
    with pytest.raises(ValueError):
        zams_star_summary(bad)
    with pytest.raises(ValueError):
        zams_star_summary(1.0, solar_ms_gyr=bad)


def test_public_all_exports_exist() -> None:
    """Every symbol listed in __all__ is defined on the module."""
    for name in zams.__all__:
        assert hasattr(zams, name), f"Missing exported symbol: {name}"
