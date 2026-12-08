"""Unit tests for pure-Python radiative cooling and CGM/ICM thermal-instability utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.cooling_curves import (
    BREMSSTRAHLUNG_PREFACTOR_ERG_CM3_S,
    CM_PER_KPC,
    DEFAULT_COULOMB_LN,
    DEFAULT_GAUNT_FACTOR,
    MAX_CIE_TEMP_K,
    MIN_CIE_TEMP_K,
    SPITZER_PREFACTOR_CGS,
    bremsstrahlung_cooling_erg_cm3_s,
    cie_cooling_approx_erg_cm3_s,
    field_length_kpc,
    precipitation_ratio_tcool_tff,
    spitzer_conductivity_cgs,
)


class _FakeNumpyBool(int):
    """Minimal stand-in whose type name is ``bool_`` to exercise the numpy-bool guard."""


_FakeNumpyBool.__name__ = "bool_"


# ---------------------------------------------------------------------------
# Bremsstrahlung cooling
# ---------------------------------------------------------------------------


def test_bremsstrahlung_reference_values() -> None:
    expected_1e7 = BREMSSTRAHLUNG_PREFACTOR_ERG_CM3_S * DEFAULT_GAUNT_FACTOR * math.sqrt(1.0e7)
    assert bremsstrahlung_cooling_erg_cm3_s(1.0e7) == pytest.approx(expected_1e7, rel=1e-14)
    # 1.42e-27 * 1.2 * 1e4 = 1.704e-23 erg cm^3 s^-1 at T = 10^8 K.
    assert bremsstrahlung_cooling_erg_cm3_s(1.0e8) == pytest.approx(1.704e-23, rel=1e-14)
    # Accepts integer inputs cleanly.
    assert bremsstrahlung_cooling_erg_cm3_s(10**8, gaunt_factor=1) == pytest.approx(1.42e-23, rel=1e-14)


def test_bremsstrahlung_temperature_and_gaunt_scaling() -> None:
    base = bremsstrahlung_cooling_erg_cm3_s(1.0e6, gaunt_factor=1.2)
    for factor in (2.0, 4.0, 9.0, 100.0):
        scaled = bremsstrahlung_cooling_erg_cm3_s(1.0e6 * factor, gaunt_factor=1.2)
        assert scaled / base == pytest.approx(math.sqrt(factor), rel=1e-14)

    for g_factor in (0.8, 1.0, 1.5, 2.4):
        scaled_g = bremsstrahlung_cooling_erg_cm3_s(1.0e6, gaunt_factor=g_factor)
        assert scaled_g / base == pytest.approx(g_factor / 1.2, rel=1e-14)


# ---------------------------------------------------------------------------
# Analytical CIE cooling approximation
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("z_zsun", [0.0, 0.01, 0.1, 0.3, 1.0, 3.0])
def test_cie_cooling_positive_finite_and_above_bremsstrahlung(z_zsun: float) -> None:
    log_temps = [4.0 + 0.1 * i for i in range(51)]
    for log_t in log_temps:
        temp_k = 10.0**log_t
        lam = cie_cooling_approx_erg_cm3_s(temp_k, metallicity_zsun=z_zsun)
        lam_ff = bremsstrahlung_cooling_erg_cm3_s(temp_k)
        assert math.isfinite(lam)
        assert lam > 0.0
        assert lam >= lam_ff


def test_cie_cooling_primordial_h_he_peak_and_metal_peak() -> None:
    # Primordial (Z = 0) peaks near 10^4.2 K (~2e-22 erg cm^3 s^-1)
    lam_h_peak = cie_cooling_approx_erg_cm3_s(10.0**4.2, metallicity_zsun=0.0)
    lam_h_low = cie_cooling_approx_erg_cm3_s(10.0**4.0, metallicity_zsun=0.0)
    lam_h_high = cie_cooling_approx_erg_cm3_s(10.0**4.6, metallicity_zsun=0.0)
    assert lam_h_peak > lam_h_low
    assert lam_h_peak > lam_h_high
    assert 1.0e-22 < lam_h_peak < 4.0e-22

    # Solar metallicity (Z = 1) has a prominent metal line-cooling peak near 10^5.3 K
    lam_m_peak = cie_cooling_approx_erg_cm3_s(10.0**5.3, metallicity_zsun=1.0)
    lam_m_low = cie_cooling_approx_erg_cm3_s(10.0**4.7, metallicity_zsun=1.0)
    lam_m_high = cie_cooling_approx_erg_cm3_s(10.0**6.0, metallicity_zsun=1.0)
    assert lam_m_peak > lam_m_low
    assert lam_m_peak > lam_m_high
    assert lam_m_peak > lam_h_peak
    assert 3.0e-22 < lam_m_peak < 8.0e-22


def test_cie_cooling_strictly_monotone_and_linear_in_metallicity() -> None:
    metallicities = (0.0, 0.05, 0.2, 0.5, 1.0, 2.5, 5.0)
    for log_t in (4.2, 4.8, 5.3, 6.0, 6.5, 7.0):
        temp_k = 10.0**log_t
        vals = [cie_cooling_approx_erg_cm3_s(temp_k, metallicity_zsun=z) for z in metallicities]
        for v_low, v_high in zip(vals, vals[1:]):
            assert v_high > v_low

        # Metal-line excess scales linearly with Z.
        lam0 = cie_cooling_approx_erg_cm3_s(temp_k, metallicity_zsun=0.0)
        lam1 = cie_cooling_approx_erg_cm3_s(temp_k, metallicity_zsun=1.0)
        lam3 = cie_cooling_approx_erg_cm3_s(temp_k, metallicity_zsun=3.0)
        assert (lam3 - lam0) == pytest.approx(3.0 * (lam1 - lam0), rel=1e-13)


def test_cie_cooling_approaches_bremsstrahlung_floor_at_high_t() -> None:
    for z_zsun in (0.0, 1.0, 2.0):
        lam_1e8 = cie_cooling_approx_erg_cm3_s(1.0e8, metallicity_zsun=z_zsun)
        ff_1e8 = bremsstrahlung_cooling_erg_cm3_s(1.0e8)
        assert lam_1e8 == pytest.approx(ff_1e8, rel=1e-2)

        lam_1e9 = cie_cooling_approx_erg_cm3_s(1.0e9, metallicity_zsun=z_zsun)
        ff_1e9 = bremsstrahlung_cooling_erg_cm3_s(1.0e9)
        assert lam_1e9 == pytest.approx(ff_1e9, rel=1e-6)


def test_cie_cooling_domain_bounds() -> None:
    assert cie_cooling_approx_erg_cm3_s(MIN_CIE_TEMP_K) > 0.0
    assert cie_cooling_approx_erg_cm3_s(MAX_CIE_TEMP_K) > 0.0

    with pytest.raises(ValueError, match="temp_k"):
        cie_cooling_approx_erg_cm3_s(MIN_CIE_TEMP_K * 0.999)
    with pytest.raises(ValueError, match="temp_k"):
        cie_cooling_approx_erg_cm3_s(MAX_CIE_TEMP_K * 1.001)


# ---------------------------------------------------------------------------
# Spitzer conductivity
# ---------------------------------------------------------------------------


def test_spitzer_conductivity_reference_and_scaling() -> None:
    t0 = 1.0e7
    expected = (SPITZER_PREFACTOR_CGS / DEFAULT_COULOMB_LN) * (t0**2.5)
    k0 = spitzer_conductivity_cgs(t0)
    assert k0 == pytest.approx(expected, rel=1e-14)

    # Exact T^(5/2) scaling
    for factor in (0.25, 2.0, 4.0, 10.0):
        k_scaled = spitzer_conductivity_cgs(t0 * factor)
        assert k_scaled / k0 == pytest.approx(factor**2.5, rel=1e-14)

    # Exact 1 / ln(Lambda) scaling
    for ln_val in (20.0, 35.0, 40.0):
        k_ln = spitzer_conductivity_cgs(t0, coulomb_ln=ln_val)
        assert k_ln / k0 == pytest.approx(DEFAULT_COULOMB_LN / ln_val, rel=1e-14)


# ---------------------------------------------------------------------------
# Field length
# ---------------------------------------------------------------------------


def test_field_length_exact_formula_and_astrophysical_scales() -> None:
    temp_k = 3.0e7
    n_h = 1.0e-2
    lam = 1.0e-23
    kappa = spitzer_conductivity_cgs(temp_k, coulomb_ln=DEFAULT_COULOMB_LN)
    expected_kpc = math.sqrt((kappa * temp_k) / (n_h * n_h * lam)) / CM_PER_KPC

    lf = field_length_kpc(temp_k, n_h, lam)
    assert lf == pytest.approx(expected_kpc, rel=1e-14)
    # Typical uninhibited hot ICM core Field length is ~100 kpc.
    assert 50.0 < lf < 150.0

    # Typical warm-hot CGM (10^6 K, 10^-4 cm^-3, 10^-22 erg cm^3 s^-1) is ~8 kpc.
    lf_cgm = field_length_kpc(1.0e6, 1.0e-4, 1.0e-22)
    assert 5.0 < lf_cgm < 12.0


def test_field_length_power_law_scalings() -> None:
    t0 = 1.0e6
    n0 = 1.0e-3
    lam0 = 1.0e-22
    lf0 = field_length_kpc(t0, n0, lam0, f_spitzer=1.0)

    # lambda_F ~ T^(7/4)
    for ft in (2.0, 4.0, 16.0):
        assert field_length_kpc(t0 * ft, n0, lam0) / lf0 == pytest.approx(ft**1.75, rel=1e-13)

    # lambda_F ~ n_H^(-1)
    for fn in (0.5, 2.0, 10.0):
        assert field_length_kpc(t0, n0 * fn, lam0) / lf0 == pytest.approx(1.0 / fn, rel=1e-13)

    # lambda_F ~ Lambda^(-1/2)
    for flam in (0.25, 4.0, 9.0):
        assert field_length_kpc(t0, n0, lam0 * flam) / lf0 == pytest.approx(1.0 / math.sqrt(flam), rel=1e-13)

    # lambda_F ~ f_spitzer^(1/2)
    for fsp in (0.01, 0.1, 0.25):
        assert field_length_kpc(t0, n0, lam0, f_spitzer=fsp) / lf0 == pytest.approx(math.sqrt(fsp), rel=1e-13)

    # Complete magnetic suppression gives zero Field length.
    assert field_length_kpc(t0, n0, lam0, f_spitzer=0.0) == 0.0


# ---------------------------------------------------------------------------
# Voit et al. (2015) precipitation ratio
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "t_cool,t_ff,expected_ratio,expected_regime",
    [
        (0.05, 0.05, 1.0, "precipitating"),
        (0.5, 0.1, 5.0, "precipitating"),
        (1.0, 0.1, 10.0, "precipitating"),  # exact upper boundary of precipitating
        (1.0001, 0.1, 10.001, "marginal"),
        (1.5, 0.1, 15.0, "marginal"),
        (2.0, 0.1, 20.0, "marginal"),  # exact upper boundary of marginal
        (2.0001, 0.1, 20.001, "thermally_stable"),
        (5.0, 0.1, 50.0, "thermally_stable"),
    ],
)
def test_precipitation_ratio_and_regime_boundaries(
    t_cool: float,
    t_ff: float,
    expected_ratio: float,
    expected_regime: str,
) -> None:
    ratio, regime = precipitation_ratio_tcool_tff(t_cool, t_ff)
    assert ratio == pytest.approx(expected_ratio, rel=1e-14)
    assert regime == expected_regime


# ---------------------------------------------------------------------------
# Strict input guards (booleans, non-finite, negative/zero, non-numeric, overflow)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    "bad_val",
    [
        True,
        False,
        _FakeNumpyBool(1),
        math.nan,
        math.inf,
        -math.inf,
        0.0,
        -1.0,
        "1e6",
        None,
        1 + 0j,
    ],
)
def test_strict_positive_input_guards(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        bremsstrahlung_cooling_erg_cm3_s(bad_val)
    with pytest.raises(ValueError):
        bremsstrahlung_cooling_erg_cm3_s(1.0e7, gaunt_factor=bad_val)
    with pytest.raises(ValueError):
        cie_cooling_approx_erg_cm3_s(bad_val)
    with pytest.raises(ValueError):
        spitzer_conductivity_cgs(bad_val)
    with pytest.raises(ValueError):
        spitzer_conductivity_cgs(1.0e7, coulomb_ln=bad_val)
    with pytest.raises(ValueError):
        field_length_kpc(bad_val, 1.0e-3, 1.0e-22)
    with pytest.raises(ValueError):
        field_length_kpc(1.0e6, bad_val, 1.0e-22)
    with pytest.raises(ValueError):
        field_length_kpc(1.0e6, 1.0e-3, bad_val)
    with pytest.raises(ValueError):
        field_length_kpc(1.0e6, 1.0e-3, 1.0e-22, coulomb_ln=bad_val)
    with pytest.raises(ValueError):
        precipitation_ratio_tcool_tff(bad_val, 0.1)
    with pytest.raises(ValueError):
        precipitation_ratio_tcool_tff(0.5, bad_val)


@pytest.mark.parametrize(
    "bad_nonneg",
    [
        True,
        False,
        _FakeNumpyBool(0),
        math.nan,
        math.inf,
        -math.inf,
        -1.0e-9,
        -1.0,
        "0.5",
        None,
    ],
)
def test_strict_non_negative_input_guards(bad_nonneg: Any) -> None:
    with pytest.raises(ValueError):
        cie_cooling_approx_erg_cm3_s(1.0e6, metallicity_zsun=bad_nonneg)
    with pytest.raises(ValueError):
        field_length_kpc(1.0e6, 1.0e-3, 1.0e-22, f_spitzer=bad_nonneg)


def test_overflow_guards() -> None:
    with pytest.raises(OverflowError):
        spitzer_conductivity_cgs(1.0e200)
    with pytest.raises(OverflowError):
        precipitation_ratio_tcool_tff(1.0e308, 1.0e-308)
    with pytest.raises(OverflowError):
        field_length_kpc(1.0e100, 1.0e-300, 1.0e-300)
