"""Unit tests for cgs_client.lya_radiative_transfer (Ly-alpha resonant RT & escape fraction)."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import lya_radiative_transfer
from cgs_client.lya_radiative_transfer import (
    HAYES11_C_LYA_DEFAULT,
    HAYES11_K_LYA_DEFAULT,
    LYA_CASE_B_ERG_S_PER_MSUN_YR,
    LYA_SIGMA0_1E4K_CM2,
    LYA_VOIGT_A_1E4K,
    NEUFELD90_MIN_A_TAU0,
    hayes11_lya_escape_fraction,
    lya_case_b_luminosity_from_sfr_erg_s,
    lya_line_center_cross_section_cm2,
    lya_line_center_tau0,
    lya_voigt_a,
    neufeld90_peak_velocity_shift_kms,
)


class _FakeNumpyBool(int):
    """Minimal stand-in mimicking numpy.bool_ without requiring numpy."""


_FakeNumpyBool.__name__ = "bool_"

_INVALID_NON_NUMERICS: list[Any] = [
    True,
    False,
    _FakeNumpyBool(1),
    _FakeNumpyBool(0),
    "1.0",
    None,
    [1.0],
    1.0 + 0.0j,
]

_NON_FINITES: list[float] = [math.nan, math.inf, -math.inf]


def test_module_all_exports_present() -> None:
    for name in lya_radiative_transfer.__all__:
        assert hasattr(lya_radiative_transfer, name)


# ---------------------------------------------------------------------------
# Line-center cross-section sigma_0(T) and optical depth tau_0
# ---------------------------------------------------------------------------


def test_lya_line_center_cross_section_1e4k_benchmark() -> None:
    sigma0 = lya_line_center_cross_section_cm2(1.0e4)
    assert sigma0 == pytest.approx(5.898e-14, rel=1e-12)
    assert sigma0 == pytest.approx(5.90e-14, rel=1e-3)


@pytest.mark.parametrize("temp_k", [100.0, 2.5e3, 1.0e4, 4.0e4, 1.0e6])
def test_lya_line_center_cross_section_temperature_scaling(temp_k: float) -> None:
    sigma0 = lya_line_center_cross_section_cm2(temp_k)
    expected = LYA_SIGMA0_1E4K_CM2 * math.pow(temp_k / 1.0e4, -0.5)
    assert sigma0 == pytest.approx(expected, rel=1e-14)


def test_lya_line_center_tau0_values_and_scalings() -> None:
    assert lya_line_center_tau0(0.0, 1.0e4) == 0.0

    tau0 = lya_line_center_tau0(1.0e20, 1.0e4)
    assert tau0 == pytest.approx(5.898e6, rel=1e-12)
    assert tau0 == pytest.approx(1.0e20 * lya_line_center_cross_section_cm2(1.0e4), rel=1e-14)

    # Linear in N_HI and T^(-1/2)
    assert lya_line_center_tau0(3.5e20, 1.0e4) == pytest.approx(3.5 * tau0, rel=1e-14)
    assert lya_line_center_tau0(1.0e20, 4.0e4) == pytest.approx(0.5 * tau0, rel=1e-14)


# ---------------------------------------------------------------------------
# Voigt natural damping parameter a_V(T)
# ---------------------------------------------------------------------------


def test_lya_voigt_a_1e4k_benchmark() -> None:
    a_v = lya_voigt_a(1.0e4)
    assert a_v == pytest.approx(4.71e-4, rel=1e-12)


@pytest.mark.parametrize("temp_k", [100.0, 2.5e3, 1.0e4, 4.0e4, 1.0e6])
def test_lya_voigt_a_temperature_scaling(temp_k: float) -> None:
    a_v = lya_voigt_a(temp_k)
    expected = LYA_VOIGT_A_1E4K * math.pow(temp_k / 1.0e4, -0.5)
    assert a_v == pytest.approx(expected, rel=1e-14)


# ---------------------------------------------------------------------------
# Neufeld (1990) static homogeneous slab peak velocity shift
# ---------------------------------------------------------------------------


def test_neufeld90_benchmark_nhi_1e20_t_1e4k() -> None:
    dv = neufeld90_peak_velocity_shift_kms(1.0e20, 1.0e4)
    assert 180.0 < dv < 220.0
    assert dv == pytest.approx(191.404, rel=1e-4)


def test_neufeld90_exact_nhi_and_temperature_scalings() -> None:
    # Choose N_HI = 1e21 cm^-2 so a_V * tau_0 > 1e3 across T in [1e3, 1e5] K
    base = neufeld90_peak_velocity_shift_kms(1.0e21, 1.0e4)

    # Delta v_peak proportional to N_HI^(1/3)
    for factor in (0.125, 0.5, 8.0, 27.0, 1000.0):
        dv_n = neufeld90_peak_velocity_shift_kms(factor * 1.0e21, 1.0e4)
        assert dv_n == pytest.approx(base * math.pow(factor, 1.0 / 3.0), rel=1e-13)

    # Delta v_peak proportional to T^(1/6)
    for t_factor in (0.1, 0.25, 4.0, 10.0):
        dv_t = neufeld90_peak_velocity_shift_kms(1.0e21, t_factor * 1.0e4)
        assert dv_t == pytest.approx(base * math.pow(t_factor, 1.0 / 6.0), rel=1e-13)


def test_neufeld90_optically_thick_domain_guard() -> None:
    # At T = 10^4 K, a_V * sigma_0 = 4.71e-4 * 5.898e-14 = 2.777958e-17 cm^2
    # Threshold a_V * tau_0 = 1e3 -> N_HI_crit = 1e3 / (a_V * sigma_0) ~ 3.5998e19 cm^-2
    n_hi_crit = NEUFELD90_MIN_A_TAU0 / (
        lya_voigt_a(1.0e4) * lya_line_center_cross_section_cm2(1.0e4)
    )

    with pytest.raises(ValueError, match="a_V \\* tau_0"):
        neufeld90_peak_velocity_shift_kms(1.0e19, 1.0e4)

    with pytest.raises(ValueError, match="a_V \\* tau_0"):
        neufeld90_peak_velocity_shift_kms(n_hi_crit * (1.0 - 1.0e-12), 1.0e4)

    # Just above threshold succeeds
    dv_above = neufeld90_peak_velocity_shift_kms(n_hi_crit * (1.0 + 1.0e-9), 1.0e4)
    assert dv_above > 0.0
    assert math.isfinite(dv_above)


# ---------------------------------------------------------------------------
# Case B recombination Ly-alpha luminosity from SFR (Dijkstra 2014)
# ---------------------------------------------------------------------------


def test_lya_case_b_luminosity_benchmark_and_linear_scaling() -> None:
    l_unit = lya_case_b_luminosity_from_sfr_erg_s(1.0)
    assert l_unit == pytest.approx(LYA_CASE_B_ERG_S_PER_MSUN_YR, rel=1e-14)
    assert l_unit == pytest.approx(1.1e42, rel=1e-14)

    assert lya_case_b_luminosity_from_sfr_erg_s(0.0) == 0.0
    assert lya_case_b_luminosity_from_sfr_erg_s(10.0, f_esc_lya=0.0) == 0.0

    for sfr in (0.1, 2.5, 10.0, 125.0):
        assert lya_case_b_luminosity_from_sfr_erg_s(sfr) == pytest.approx(
            sfr * l_unit, rel=1e-14
        )
        assert lya_case_b_luminosity_from_sfr_erg_s(sfr, f_esc_lya=0.25) == pytest.approx(
            0.25 * sfr * l_unit, rel=1e-14
        )


# ---------------------------------------------------------------------------
# Hayes et al. (2011) empirical dust-attenuation Ly-alpha escape fraction
# ---------------------------------------------------------------------------


def test_hayes11_escape_fraction_ebv_zero_and_monotone_decline() -> None:
    f0 = hayes11_lya_escape_fraction(0.0)
    assert f0 == pytest.approx(HAYES11_C_LYA_DEFAULT, rel=1e-14)
    assert f0 == pytest.approx(0.445, rel=1e-14)

    # Custom c_lya at E(B-V) = 0 returns c_lya exactly
    assert hayes11_lya_escape_fraction(0.0, c_lya=0.8) == pytest.approx(0.8, rel=1e-14)
    assert hayes11_lya_escape_fraction(0.0, c_lya=1.0) == pytest.approx(1.0, rel=1e-14)

    # Strictly monotonically decreasing with E(B-V) and bounded in (0, 1]
    ebv_grid = [0.0, 0.02, 0.05, 0.1, 0.2, 0.35, 0.5, 1.0]
    f_vals = [hayes11_lya_escape_fraction(e) for e in ebv_grid]
    for f_val in f_vals:
        assert 0.0 < f_val <= 1.0
    for earlier, later in zip(f_vals, f_vals[1:]):
        assert later < earlier


def test_hayes11_escape_fraction_exact_formula_and_custom_params() -> None:
    assert HAYES11_K_LYA_DEFAULT == pytest.approx(13.8, rel=1e-14)
    ebv = 0.25
    expected = HAYES11_C_LYA_DEFAULT * math.pow(10.0, -0.4 * ebv * 13.8)
    assert hayes11_lya_escape_fraction(ebv) == pytest.approx(expected, rel=1e-14)

    # Custom c_lya and k_lya (e.g. Calzetti+00 k(1216 A) = 12.0)
    c_custom = 0.6
    k_custom = 12.0
    expected_custom = c_custom * math.pow(10.0, -0.4 * ebv * k_custom)
    assert hayes11_lya_escape_fraction(
        ebv, c_lya=c_custom, k_lya=k_custom
    ) == pytest.approx(expected_custom, rel=1e-14)

    # Composes cleanly with Case B luminosity
    f_esc = hayes11_lya_escape_fraction(0.1)
    l_obs = lya_case_b_luminosity_from_sfr_erg_s(5.0, f_esc_lya=f_esc)
    assert l_obs == pytest.approx(5.0 * 1.1e42 * f_esc, rel=1e-14)


# ---------------------------------------------------------------------------
# Strict boolean / non-finite / sign / domain input validation guards
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [0.0, -1.0, -1.0e4])
def test_temperature_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        lya_line_center_cross_section_cm2(bad)
    with pytest.raises(ValueError):
        lya_voigt_a(bad)
    with pytest.raises(ValueError):
        lya_line_center_tau0(1.0e20, bad)
    with pytest.raises(ValueError):
        neufeld90_peak_velocity_shift_kms(1.0e20, bad)


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [-1.0, -1.0e18])
def test_n_hi_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        lya_line_center_tau0(bad, 1.0e4)
    with pytest.raises(ValueError):
        neufeld90_peak_velocity_shift_kms(bad, 1.0e4)


def test_neufeld90_rejects_zero_n_hi() -> None:
    with pytest.raises(ValueError):
        neufeld90_peak_velocity_shift_kms(0.0, 1.0e4)


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [-0.01, -10.0])
def test_case_b_sfr_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        lya_case_b_luminosity_from_sfr_erg_s(bad)


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [-0.01, 1.01, 2.0])
def test_case_b_f_esc_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        lya_case_b_luminosity_from_sfr_erg_s(1.0, f_esc_lya=bad)


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [-0.01, -1.0])
def test_hayes11_ebv_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        hayes11_lya_escape_fraction(bad)


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [0.0, -0.5, 1.01, 2.0])
def test_hayes11_c_lya_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        hayes11_lya_escape_fraction(0.1, c_lya=bad)


@pytest.mark.parametrize("bad", _INVALID_NON_NUMERICS + _NON_FINITES + [0.0, -1.0, -12.0])
def test_hayes11_k_lya_guards(bad: Any) -> None:
    with pytest.raises(ValueError):
        hayes11_lya_escape_fraction(0.1, k_lya=bad)
