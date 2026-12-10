"""Unit tests for pure-Python direct-Te and [S II]/[O II] electron density diagnostics."""

from __future__ import annotations

import math
from fractions import Fraction
from typing import Any

import pytest

from cgs_client import nebular_te_ne as ntn
from cgs_client.nebular_te_ne import (
    GARNETT92_INTERCEPT_K,
    GARNETT92_SLOPE,
    OII_DENSITY_A,
    OII_DENSITY_B,
    OII_DENSITY_C,
    OII_RATIO_MAX,
    OII_RATIO_MIN,
    OIII_EXCITATION_TEMP_K,
    OIII_LOW_DENSITY_PREFACTOR,
    OIII_RATIO_UPPER_ASYMPTOTE,
    REFERENCE_TEMP_K,
    SII_DENSITY_A,
    SII_DENSITY_B,
    SII_DENSITY_C,
    SII_RATIO_MAX,
    SII_RATIO_MIN,
    garnett92_t2_from_t3_k,
    izotov06_o_plus_plus_abundance_12_log,
    oii_electron_density_cm3,
    oiii_direct_te_k,
    sii_electron_density_cm3,
)


class _FakeNumpyBool(int):
    """Mimics numpy.bool_ (a numbers.Real whose type name is 'bool_')."""


_FakeNumpyBool.__name__ = "bool_"


def test_public_exports_and_constants() -> None:
    for symbol in ntn.__all__:
        assert hasattr(ntn, symbol)
    assert REFERENCE_TEMP_K == pytest.approx(1.0e4)
    assert OIII_LOW_DENSITY_PREFACTOR == pytest.approx(7.90)
    assert OIII_EXCITATION_TEMP_K == pytest.approx(32900.0)
    assert OIII_RATIO_UPPER_ASYMPTOTE == pytest.approx(1.0 / 7.90)
    assert (SII_DENSITY_A, SII_DENSITY_B, SII_DENSITY_C) == (0.4315, 2107.0, 627.1)
    assert (SII_RATIO_MIN, SII_RATIO_MAX) == (0.4315, 1.4484)
    assert (OII_DENSITY_A, OII_DENSITY_B, OII_DENSITY_C) == (0.3771, 2468.0, 638.4)
    assert (OII_RATIO_MIN, OII_RATIO_MAX) == (0.3771, 1.456)
    assert (GARNETT92_SLOPE, GARNETT92_INTERCEPT_K) == (0.7, 3000.0)


# ---------------------------------------------------------------------------
# [O III] direct electron temperature (Osterbrock & Ferland 2006, Eq. 5.4)
# ---------------------------------------------------------------------------


def test_oiii_direct_te_benchmark_and_exact_inversion() -> None:
    # Classic benchmark: R = 0.0047 -> T_e ~ 10,000 K
    te_bench = oiii_direct_te_k(0.0047)
    assert te_bench == pytest.approx(9989.8936, rel=1e-4)
    assert abs(te_bench - 1.0e4) < 15.0

    # Exact round-trip against R = (1 / 7.90) * exp(-32900 / T_e)
    for target_te in (5000.0, 8000.0, 10000.0, 15000.0, 20000.0, 30000.0):
        ratio = (1.0 / 7.90) * math.exp(-32900.0 / target_te)
        assert oiii_direct_te_k(ratio) == pytest.approx(target_te, rel=1e-12)


def test_oiii_direct_te_strictly_increasing_with_ratio() -> None:
    ratios = [1e-4, 5e-4, 1e-3, 4.7e-3, 1e-2, 2e-2, 5e-2, 0.1]
    temps = [oiii_direct_te_k(r) for r in ratios]
    for low, high in zip(temps, temps[1:]):
        assert low < high


@pytest.mark.parametrize(
    "bad_ratio",
    [
        0.0,
        -1e-3,
        -0.01,
        1.0 / 7.90,
        math.nextafter(1.0 / 7.90, math.inf),
        0.13,
        1.0,
        math.nan,
        math.inf,
        -math.inf,
        True,
        False,
        "0.0047",
        None,
        1 + 0j,
        _FakeNumpyBool(1),
    ],
)
def test_oiii_direct_te_rejects_invalid_inputs(bad_ratio: Any) -> None:
    with pytest.raises(ValueError):
        oiii_direct_te_k(bad_ratio)


# ---------------------------------------------------------------------------
# [S II] 6716 / 6731 electron density (Sanders et al. 2016, Eq. 6)
# ---------------------------------------------------------------------------


def test_sii_electron_density_benchmarks_and_monotonicity() -> None:
    # R = 1.0 at T = 10^4 K: (627.1 * 1.0 - 0.4315 * 2107) / (0.4315 - 1.0)
    expected_r1 = (627.1 - 0.4315 * 2107.0) / (0.4315 - 1.0)
    assert sii_electron_density_cm3(1.0) == pytest.approx(expected_r1, rel=1e-12)
    assert sii_electron_density_cm3(1) == pytest.approx(expected_r1, rel=1e-12)
    assert sii_electron_density_cm3(Fraction(1, 1)) == pytest.approx(expected_r1, rel=1e-12)

    # Higher ratio -> strictly lower electron density
    ratios = [0.45, 0.55, 0.70, 0.90, 1.10, 1.30, 1.40, 1.44]
    densities = [sii_electron_density_cm3(r) for r in ratios]
    assert all(n > 0.0 for n in densities)
    for high_n, low_n in zip(densities, densities[1:]):
        assert high_n > low_n

    # High-density regime vs low-density regime order of magnitude
    assert sii_electron_density_cm3(0.45) > 1.0e4
    assert sii_electron_density_cm3(1.44) < 15.0


def test_sii_electron_density_temperature_sqrt_scaling() -> None:
    ne_1e4 = sii_electron_density_cm3(1.0, temp_k=1.0e4)
    assert sii_electron_density_cm3(1.0, temp_k=4.0e4) == pytest.approx(2.0 * ne_1e4, rel=1e-12)
    assert sii_electron_density_cm3(1.0, temp_k=2.5e3) == pytest.approx(0.5 * ne_1e4, rel=1e-12)
    assert sii_electron_density_cm3(0.8, temp_k=1.5e4) == pytest.approx(
        sii_electron_density_cm3(0.8) * math.sqrt(1.5), rel=1e-12
    )


@pytest.mark.parametrize(
    "bad_ratio",
    [
        -1.0,
        0.0,
        0.3,
        0.4315,
        1.4484,
        1.45,
        2.0,
        math.nan,
        math.inf,
        -math.inf,
        True,
        False,
        "1.0",
        None,
        _FakeNumpyBool(1),
    ],
)
def test_sii_electron_density_rejects_bad_ratio(bad_ratio: Any) -> None:
    with pytest.raises(ValueError):
        sii_electron_density_cm3(bad_ratio)


@pytest.mark.parametrize(
    "bad_temp",
    [0.0, -1000.0, math.nan, math.inf, -math.inf, True, False, "10000", None, _FakeNumpyBool(1)],
)
def test_sii_electron_density_rejects_bad_temp(bad_temp: Any) -> None:
    with pytest.raises(ValueError):
        sii_electron_density_cm3(1.0, temp_k=bad_temp)


# ---------------------------------------------------------------------------
# [O II] 3729 / 3726 electron density (Sanders et al. 2016, Eq. 6)
# ---------------------------------------------------------------------------


def test_oii_electron_density_benchmarks_and_monotonicity() -> None:
    expected_r1 = (638.4 - 0.3771 * 2468.0) / (0.3771 - 1.0)
    assert oii_electron_density_cm3(1.0) == pytest.approx(expected_r1, rel=1e-12)
    assert oii_electron_density_cm3(1) == pytest.approx(expected_r1, rel=1e-12)

    # Higher ratio -> strictly lower electron density
    ratios = [0.40, 0.50, 0.70, 0.90, 1.10, 1.30, 1.40, 1.45]
    densities = [oii_electron_density_cm3(r) for r in ratios]
    assert all(n > 0.0 for n in densities)
    for high_n, low_n in zip(densities, densities[1:]):
        assert high_n > low_n

    # High-density regime vs low-density regime order of magnitude
    assert oii_electron_density_cm3(0.40) > 1.0e4
    assert oii_electron_density_cm3(1.45) < 15.0


def test_oii_electron_density_temperature_sqrt_scaling() -> None:
    ne_1e4 = oii_electron_density_cm3(1.0, temp_k=1.0e4)
    assert oii_electron_density_cm3(1.0, temp_k=4.0e4) == pytest.approx(2.0 * ne_1e4, rel=1e-12)
    assert oii_electron_density_cm3(1.0, temp_k=2.5e3) == pytest.approx(0.5 * ne_1e4, rel=1e-12)
    assert oii_electron_density_cm3(0.85, temp_k=1.2e4) == pytest.approx(
        oii_electron_density_cm3(0.85) * math.sqrt(1.2), rel=1e-12
    )


@pytest.mark.parametrize(
    "bad_ratio",
    [
        -1.0,
        0.0,
        0.3,
        0.3771,
        1.456,
        1.46,
        2.0,
        math.nan,
        math.inf,
        -math.inf,
        True,
        False,
        "1.0",
        None,
        _FakeNumpyBool(1),
    ],
)
def test_oii_electron_density_rejects_bad_ratio(bad_ratio: Any) -> None:
    with pytest.raises(ValueError):
        oii_electron_density_cm3(bad_ratio)


@pytest.mark.parametrize(
    "bad_temp",
    [0.0, -1000.0, math.nan, math.inf, -math.inf, True, False, "10000", None, _FakeNumpyBool(1)],
)
def test_oii_electron_density_rejects_bad_temp(bad_temp: Any) -> None:
    with pytest.raises(ValueError):
        oii_electron_density_cm3(1.0, temp_k=bad_temp)


# ---------------------------------------------------------------------------
# Izotov et al. (2006, Eq. 5) direct-Te 12 + log(O++/H+)
# ---------------------------------------------------------------------------


def test_izotov06_o_plus_plus_benchmarks_and_monotonicity() -> None:
    # At flux_ratio = 1.0 and T_e = 10^4 K (t = 1): 0 + 6.200 + 1.251 - 0 - 0.014 = 7.437
    assert izotov06_o_plus_plus_abundance_12_log(1.0, 1.0e4) == pytest.approx(7.437, rel=1e-12)

    # Exact +1.0 dex per 10x increase in flux ratio at fixed T_e
    base = izotov06_o_plus_plus_abundance_12_log(0.5, 1.2e4)
    ten_x = izotov06_o_plus_plus_abundance_12_log(5.0, 1.2e4)
    assert ten_x - base == pytest.approx(1.0, abs=1e-12)

    # Strictly increasing with flux ratio
    fluxes = [0.1, 0.5, 1.0, 5.0, 10.0, 50.0]
    abunds_flux = [izotov06_o_plus_plus_abundance_12_log(f, 1.0e4) for f in fluxes]
    for low, high in zip(abunds_flux, abunds_flux[1:]):
        assert low < high

    # Strictly decreasing with T_e (inverse temperature dependence)
    temps = [5000.0, 8000.0, 10000.0, 12000.0, 15000.0, 20000.0, 25000.0]
    abunds_temp = [izotov06_o_plus_plus_abundance_12_log(5.0, t) for t in temps]
    for high, low in zip(abunds_temp, abunds_temp[1:]):
        assert high > low


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "5.0", None, _FakeNumpyBool(1)],
)
def test_izotov06_o_plus_plus_rejects_invalid_inputs(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        izotov06_o_plus_plus_abundance_12_log(bad_val, 1.0e4)
    with pytest.raises(ValueError):
        izotov06_o_plus_plus_abundance_12_log(5.0, bad_val)


def test_izotov06_o_plus_plus_overflow_and_underflow_guards() -> None:
    with pytest.raises(ValueError):
        izotov06_o_plus_plus_abundance_12_log(5.0, 1e-320)


# ---------------------------------------------------------------------------
# Garnett (1992) two-zone T2(T3) relation
# ---------------------------------------------------------------------------


def test_garnett92_fixed_point_and_linear_behavior() -> None:
    # Exact 10,000 K fixed point
    assert garnett92_t2_from_t3_k(10000.0) == pytest.approx(10000.0, abs=0.0)
    assert garnett92_t2_from_t3_k(10000) == pytest.approx(10000.0, abs=0.0)

    # Linear checks
    assert garnett92_t2_from_t3_k(5000.0) == pytest.approx(6500.0, rel=1e-12)
    assert garnett92_t2_from_t3_k(15000.0) == pytest.approx(13500.0, rel=1e-12)
    assert garnett92_t2_from_t3_k(20000.0) == pytest.approx(17000.0, rel=1e-12)

    # T2 > T3 below 10^4 K, T2 < T3 above 10^4 K
    assert garnett92_t2_from_t3_k(7000.0) > 7000.0
    assert garnett92_t2_from_t3_k(14000.0) < 14000.0


@pytest.mark.parametrize(
    "bad_t3",
    [0.0, -5000.0, math.nan, math.inf, -math.inf, True, False, "10000", None, _FakeNumpyBool(1)],
)
def test_garnett92_rejects_invalid_inputs(bad_t3: Any) -> None:
    with pytest.raises(ValueError):
        garnett92_t2_from_t3_k(bad_t3)


# ---------------------------------------------------------------------------
# Integrated direct-Te + density nebular workflow
# ---------------------------------------------------------------------------


def test_integrated_hii_region_direct_te_workflow() -> None:
    te_oiii = oiii_direct_te_k(0.008)
    te_oii = garnett92_t2_from_t3_k(te_oiii)
    ne_sii = sii_electron_density_cm3(1.25, temp_k=te_oii)
    ne_oii = oii_electron_density_cm3(1.25, temp_k=te_oii)
    o_pp = izotov06_o_plus_plus_abundance_12_log(6.5, te_oiii)

    assert 1.1e4 < te_oiii < 1.3e4
    assert 1.0e4 < te_oii < te_oiii
    assert 50.0 < ne_sii < 300.0
    assert 50.0 < ne_oii < 300.0
    assert 7.5 < o_pp < 8.5
