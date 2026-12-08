"""Tests for cgs_client.ionization_equilibria."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

from cgs_client import ionization_equilibria as ie


# ---------------------------------------------------------------------------
# Thermal de Broglie wavelength
# ---------------------------------------------------------------------------


def test_thermal_de_broglie_wavelength_at_1e4_k() -> None:
    lam = ie.thermal_de_broglie_wavelength_cm(1.0e4)
    expected = ie.H_PLANCK_ERG_S / math.sqrt(2.0 * math.pi * ie.M_E_G * ie.KB_ERG_K * 1.0e4)
    assert math.isclose(lam, expected, rel_tol=1e-14)
    # Standard textbook value: ~7.45e-8 cm at T = 10^4 K
    assert math.isclose(lam, 7.45385e-8, rel_tol=1e-4)


def test_thermal_de_broglie_scaling_and_monotonicity() -> None:
    lam_1 = ie.thermal_de_broglie_wavelength_cm(1.0e3)
    lam_4 = ie.thermal_de_broglie_wavelength_cm(4.0e3)
    lam_100 = ie.thermal_de_broglie_wavelength_cm(1.0e5)
    assert math.isclose(lam_4 / lam_1, 0.5, rel_tol=1e-14)
    assert lam_1 > lam_4 > lam_100 > 0.0


@pytest.mark.parametrize("bad_temp", [0.0, -100.0, math.nan, math.inf, -math.inf, True, False, "1e4", None])
def test_thermal_de_broglie_rejects_invalid_inputs(bad_temp: Any) -> None:
    with pytest.raises(ValueError):
        ie.thermal_de_broglie_wavelength_cm(bad_temp)


# ---------------------------------------------------------------------------
# Saha ion ratio
# ---------------------------------------------------------------------------


def test_saha_ion_ratio_hydrogen_solar_photosphere_50_percent() -> None:
    # At solar photospheric n_e = 1e14 cm^-3, H is 50% ionized (ratio = 1)
    # between 9000 K and 10000 K (specifically ~9340 K).
    n_e = 1.0e14
    chi_h = ie.HYDROGEN_IONIZATION_ENERGY_EV
    r_9000 = ie.saha_ion_ratio(9000.0, n_e, chi_h)
    r_9340 = ie.saha_ion_ratio(9340.0, n_e, chi_h)
    r_10000 = ie.saha_ion_ratio(10000.0, n_e, chi_h)
    assert r_9000 < 1.0
    assert r_10000 > 1.0
    assert math.isclose(r_9340, 1.0, rel_tol=0.05)


def test_saha_ion_ratio_scalings() -> None:
    base = ie.saha_ion_ratio(1.0e4, 1.0e12, 13.6, g_upper=1.0, g_lower=2.0)
    # Inverse proportionality with n_e
    half_ne = ie.saha_ion_ratio(1.0e4, 5.0e11, 13.6, g_upper=1.0, g_lower=2.0)
    assert math.isclose(half_ne, 2.0 * base, rel_tol=1e-14)
    # Proportionality with g_upper / g_lower
    weighted = ie.saha_ion_ratio(1.0e4, 1.0e12, 13.6, g_upper=4.0, g_lower=1.0)
    assert math.isclose(weighted, 8.0 * base, rel_tol=1e-14)
    # Higher ionization energy suppresses ionization
    higher_chi = ie.saha_ion_ratio(1.0e4, 1.0e12, 24.587, g_upper=1.0, g_lower=2.0)
    assert higher_chi < base


def test_saha_ion_ratio_overflow_and_underflow_safety() -> None:
    # Very cold gas: deep underflow returns 0.0 cleanly without error
    assert ie.saha_ion_ratio(10.0, 1.0e10, 13.6) == 0.0
    # Extreme high temperature / ultra-low density: overflow returns inf cleanly
    assert ie.saha_ion_ratio(1.0e200, 1.0e-200, 1.0) == math.inf


@pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1", None])
def test_saha_ion_ratio_rejects_invalid_inputs(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        ie.saha_ion_ratio(bad_val, 1.0e12, 13.6)
    with pytest.raises(ValueError):
        ie.saha_ion_ratio(1.0e4, bad_val, 13.6)
    with pytest.raises(ValueError):
        ie.saha_ion_ratio(1.0e4, 1.0e12, bad_val)
    with pytest.raises(ValueError):
        ie.saha_ion_ratio(1.0e4, 1.0e12, 13.6, g_upper=bad_val)
    with pytest.raises(ValueError):
        ie.saha_ion_ratio(1.0e4, 1.0e12, 13.6, g_lower=bad_val)


# ---------------------------------------------------------------------------
# Pure-hydrogen Saha ionized fraction & equilibrium state
# ---------------------------------------------------------------------------


@pytest.mark.parametrize(
    ("temp_k", "n_h_cm3"),
    [
        (5000.0, 1.0e14),
        (8000.0, 1.0e14),
        (9500.0, 2.0e14),
        (12000.0, 1.0e14),
        (15000.0, 1.0e16),
        (3000.0, 1.0e2),
        (10000.0, 1.0e2),
    ],
)
def test_saha_hydrogen_ionized_fraction_satisfies_saha_equation(temp_k: float, n_h_cm3: float) -> None:
    x = ie.saha_hydrogen_ionized_fraction(temp_k, n_h_cm3)
    assert 0.0 <= x <= 1.0
    if 1e-12 < x < 1.0 - 1e-12:
        # Check x^2 / (1 - x) == S(T) / n_H
        lhs = (x * x) / (1.0 - x)
        # S(T) / n_H == saha_ion_ratio(T, n_H, chi_H)
        rhs = ie.saha_ion_ratio(temp_k, n_h_cm3, ie.HYDROGEN_IONIZATION_ENERGY_EV)
        assert math.isclose(lhs, rhs, rel_tol=1e-12)


def test_saha_hydrogen_ionized_fraction_cancellation_free_limits() -> None:
    # Cold limit: x -> 0 cleanly
    x_cold = ie.saha_hydrogen_ionized_fraction(50.0, 1.0e10)
    assert x_cold == 0.0
    # Hot / tenuous limit: x -> 1 without overflow or >1 rounding
    x_hot = ie.saha_hydrogen_ionized_fraction(1.0e7, 1.0)
    assert x_hot == 1.0
    # Moderately large r where naive (-r + sqrt(r^2 + 4r))/2 loses precision:
    # For T=15000 K, n_H=1e10 cm^-3, r ~ 1e9, 1 - x ~ 1/r.
    r = ie.saha_ion_ratio(15000.0, 1.0e10, ie.HYDROGEN_IONIZATION_ENERGY_EV)
    x = ie.saha_hydrogen_ionized_fraction(15000.0, 1.0e10)
    assert 0.0 < x < 1.0
    assert math.isclose(1.0 - x, 1.0 / r, rel_tol=1e-6)


def test_saha_hydrogen_ionized_fraction_monotonicity() -> None:
    # Increases with temperature
    x_lo = ie.saha_hydrogen_ionized_fraction(7000.0, 1.0e14)
    x_mid = ie.saha_hydrogen_ionized_fraction(9500.0, 1.0e14)
    x_hi = ie.saha_hydrogen_ionized_fraction(13000.0, 1.0e14)
    assert x_lo < x_mid < x_hi
    # Decreases with density
    x_dense = ie.saha_hydrogen_ionized_fraction(9500.0, 1.0e16)
    x_tenuous = ie.saha_hydrogen_ionized_fraction(9500.0, 1.0e12)
    assert x_dense < x_mid < x_tenuous


def test_saha_hydrogen_equilibrium_dataclass_consistency() -> None:
    state = ie.saha_hydrogen_equilibrium(9500.0, 2.0e14)
    assert isinstance(state, ie.SahaEquilibriumState)
    assert math.isclose(state.ionized_fraction + state.neutral_fraction, 1.0, rel_tol=1e-15)
    assert math.isclose(state.n_hi_cm3 + state.n_hii_cm3, state.n_h_total_cm3, rel_tol=1e-14)
    assert state.n_e_cm3 == state.n_hii_cm3
    # Consistency with saha_ion_ratio at self-consistent n_e
    ratio_from_state = state.n_hii_cm3 / state.n_hi_cm3
    ratio_from_saha = ie.saha_ion_ratio(state.temp_k, state.n_e_cm3, ie.HYDROGEN_IONIZATION_ENERGY_EV)
    assert math.isclose(ratio_from_state, ratio_from_saha, rel_tol=1e-13)
    # Frozen dataclass immutability
    with pytest.raises(dataclasses.FrozenInstanceError):
        state.temp_k = 1.0e4  # type: ignore[misc]


def test_saha_hydrogen_equilibrium_preserves_trace_neutral_fraction() -> None:
    # Regression test: for highly ionized gas where x rounds to 1.0,
    # neutral_fraction and n_hi_cm3 must not suffer 1 - x cancellation to 0.0.
    state = ie.saha_hydrogen_equilibrium(20000.0, 1.0)
    expected_x_hi = 1.0 / ie.saha_ion_ratio(20000.0, 1.0, ie.HYDROGEN_IONIZATION_ENERGY_EV)
    assert state.ionized_fraction == 1.0
    assert state.neutral_fraction > 0.0
    assert math.isclose(state.neutral_fraction, expected_x_hi, rel_tol=1e-12)
    assert math.isclose(state.n_hi_cm3, expected_x_hi, rel_tol=1e-12)
    assert math.isclose(state.neutral_fraction, 3.91e-19, rel_tol=1e-2)

    # Even deeper in the fully-ionized regime (ln(r) > 50)
    hot_state = ie.saha_hydrogen_equilibrium(1.0e5, 1.0)
    expected_hot_x_hi = 1.0 / ie.saha_ion_ratio(1.0e5, 1.0, ie.HYDROGEN_IONIZATION_ENERGY_EV)
    assert hot_state.ionized_fraction == 1.0
    assert hot_state.neutral_fraction > 0.0
    assert math.isclose(hot_state.neutral_fraction, expected_hot_x_hi, rel_tol=1e-12)


@pytest.mark.parametrize("bad_val", [0.0, -5.0, math.nan, math.inf, True, False, None])
def test_saha_hydrogen_rejects_invalid_inputs(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        ie.saha_hydrogen_ionized_fraction(bad_val, 1.0e10)
    with pytest.raises(ValueError):
        ie.saha_hydrogen_ionized_fraction(1.0e4, bad_val)
    with pytest.raises(ValueError):
        ie.saha_hydrogen_equilibrium(bad_val, 1.0e10)


# ---------------------------------------------------------------------------
# Draine (2011) Case A & Case B hydrogen recombination coefficients
# ---------------------------------------------------------------------------


def test_hydrogen_recombination_draine11_pivot_values() -> None:
    alpha_b = ie.hydrogen_recombination_coeff_cm3_s(1.0e4, case="B")
    alpha_a = ie.hydrogen_recombination_coeff_cm3_s(1.0e4, case="A")
    alpha_default = ie.hydrogen_recombination_coeff_cm3_s(1.0e4)
    assert math.isclose(alpha_b, 2.54e-13, rel_tol=1e-14)
    assert math.isclose(alpha_a, 4.13e-13, rel_tol=1e-14)
    assert alpha_default == alpha_b


def test_hydrogen_recombination_case_a_exceeds_case_b_and_monotonic() -> None:
    temps = [1.0e2, 3.0e2, 1.0e3, 3.0e3, 1.0e4, 3.0e4, 1.0e5, 3.0e5, 1.0e6]
    alphas_a = [ie.hydrogen_recombination_coeff_cm3_s(t, case="A") for t in temps]
    alphas_b = [ie.hydrogen_recombination_coeff_cm3_s(t, case="B") for t in temps]

    for a, b in zip(alphas_a, alphas_b):
        assert a > b > 0.0

    # Strictly decreasing with temperature
    for i in range(len(temps) - 1):
        assert alphas_a[i] > alphas_a[i + 1]
        assert alphas_b[i] > alphas_b[i + 1]


def test_hydrogen_recombination_rejects_invalid_inputs() -> None:
    for bad_t in (0.0, -1.0, math.nan, math.inf, True, False, "1e4", None):
        with pytest.raises(ValueError):
            ie.hydrogen_recombination_coeff_cm3_s(bad_t)  # type: ignore[arg-type]
    for bad_case in ("a", "b", "C", "", "AB", 1, True, None):
        with pytest.raises(ValueError):
            ie.hydrogen_recombination_coeff_cm3_s(1.0e4, case=bad_case)  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Photoionization equilibrium neutral fraction
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("case", ["A", "B"])
@pytest.mark.parametrize(
    ("gamma_hi_s", "n_h_cm3", "temp_k"),
    [
        (1.0e-12, 1.0e-4, 1.0e4),  # highly ionized IGM/CGM (beta << 1)
        (1.0e-12, 1.0e-2, 1.0e4),
        (1.0e-12, 4.0, 1.0e4),  # intermediate (beta ~ 1)
        (1.0e-12, 1.0e3, 1.0e4),  # mostly neutral (beta >> 1)
        (1.0e-8, 1.0e2, 2.0e4),  # H II region interior
    ],
)
def test_photoionization_neutral_fraction_satisfies_balance_equation(
    gamma_hi_s: float, n_h_cm3: float, temp_k: float, case: ie.RecombinationCase
) -> None:
    x_hi = ie.photoionization_neutral_fraction(gamma_hi_s, n_h_cm3, temp_k, case=case)
    assert 0.0 <= x_hi <= 1.0
    alpha = ie.hydrogen_recombination_coeff_cm3_s(temp_k, case=case)
    lhs = gamma_hi_s * x_hi
    rhs = n_h_cm3 * ((1.0 - x_hi) ** 2) * alpha
    assert math.isclose(lhs, rhs, rel_tol=1e-12)


def test_photoionization_optically_thin_and_zero_flux_limits() -> None:
    # Optically-thin limit: n_H * alpha << Gamma_HI => x_HI ~ n_H * alpha / Gamma_HI
    gamma = 1.0e-12
    n_h = 1.0e-6
    temp_k = 1.0e4
    alpha_b = ie.hydrogen_recombination_coeff_cm3_s(temp_k, case="B")
    approx = n_h * alpha_b / gamma
    exact = ie.photoionization_neutral_fraction(gamma, n_h, temp_k, case="B")
    assert math.isclose(exact, approx, rel_tol=1e-6)
    # Zero ionizing rate => completely neutral
    assert ie.photoionization_neutral_fraction(0.0, 1.0, 1.0e4) == 1.0
    # Extreme high density / tiny gamma => cleanly saturates at 1.0 without overflow
    assert ie.photoionization_neutral_fraction(1.0e-80, 1.0e10, 1.0e4) == 1.0


def test_photoionization_case_a_vs_case_b_and_equilibrium_state() -> None:
    x_a = ie.photoionization_neutral_fraction(1.0e-12, 1.0, 1.0e4, case="A")
    x_b = ie.photoionization_neutral_fraction(1.0e-12, 1.0, 1.0e4, case="B")
    # Faster recombination (alpha_A > alpha_B) yields higher neutral fraction
    assert x_a > x_b

    state = ie.photoionization_equilibrium(1.0e-12, 1.0, 1.0e4, case="B")
    assert isinstance(state, ie.PhotoionizationEquilibriumState)
    assert state.case == "B"
    assert state.neutral_fraction == x_b
    assert math.isclose(state.neutral_fraction + state.ionized_fraction, 1.0, rel_tol=1e-15)
    assert math.isclose(state.n_hi_cm3 + state.n_hii_cm3, state.n_h_cm3, rel_tol=1e-14)
    assert state.n_e_cm3 == state.n_hii_cm3
    with pytest.raises(dataclasses.FrozenInstanceError):
        state.neutral_fraction = 0.5  # type: ignore[misc]


def test_photoionization_equilibrium_preserves_trace_ionized_fraction() -> None:
    # Regression test: in strongly neutral gas where x_HI rounds to 1.0,
    # ionized_fraction and n_e_cm3 must remain accurately represented via
    # sqrt(x_HI / beta) rather than cancelling to 0.0.
    gamma = 1.0e-50
    n_h = 1.0e2
    temp_k = 1.0e4
    state = ie.photoionization_equilibrium(gamma, n_h, temp_k, case="B")
    expected_x_hii = math.sqrt(gamma / (n_h * state.recombination_coeff_cm3_s))
    assert state.neutral_fraction == 1.0
    assert state.ionized_fraction > 0.0
    assert math.isclose(state.ionized_fraction, expected_x_hii, rel_tol=1e-12)
    assert math.isclose(state.n_e_cm3, expected_x_hii * n_h, rel_tol=1e-12)


def test_photoionization_rejects_invalid_inputs() -> None:
    with pytest.raises(ValueError):
        ie.photoionization_neutral_fraction(-1.0e-12, 1.0, 1.0e4)
    for bad in (math.nan, math.inf, -math.inf, True, False, "0", None):
        with pytest.raises(ValueError):
            ie.photoionization_neutral_fraction(bad, 1.0, 1.0e4)  # type: ignore[arg-type]
    for bad in (0.0, -1.0, math.nan, math.inf, True, False, None):
        with pytest.raises(ValueError):
            ie.photoionization_neutral_fraction(1.0e-12, bad, 1.0e4)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            ie.photoionization_neutral_fraction(1.0e-12, 1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        ie.photoionization_neutral_fraction(1.0e-12, 1.0, 1.0e4, case="C")  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Strömgren sphere radius & summary dataclass
# ---------------------------------------------------------------------------


def test_stromgren_radius_canonical_o_star_hii_region() -> None:
    # Q0 = 1e49 s^-1, n_H = 100 cm^-3, T = 10^4 K => ~3.17 pc
    r_pc = ie.stromgren_radius_pc(1.0e49, 100.0, temp_k=1.0e4)
    assert 3.1 < r_pc < 3.2
    assert math.isclose(r_pc, 3.1745, rel_tol=1e-3)


def test_stromgren_radius_power_law_scalings() -> None:
    base = ie.stromgren_radius_pc(1.0e49, 100.0, temp_k=1.0e4, clumping_factor=1.0)
    # R_S ~ Q0^(1/3)
    assert math.isclose(
        ie.stromgren_radius_pc(8.0e49, 100.0, temp_k=1.0e4, clumping_factor=1.0),
        2.0 * base,
        rel_tol=1e-14,
    )
    # R_S ~ n_H^(-2/3)
    assert math.isclose(
        ie.stromgren_radius_pc(1.0e49, 800.0, temp_k=1.0e4, clumping_factor=1.0),
        0.25 * base,
        rel_tol=1e-14,
    )
    # R_S ~ C^(-1/3)
    assert math.isclose(
        ie.stromgren_radius_pc(1.0e49, 100.0, temp_k=1.0e4, clumping_factor=8.0),
        0.5 * base,
        rel_tol=1e-14,
    )
    # Higher temperature -> lower alpha_B -> larger R_S
    assert ie.stromgren_radius_pc(1.0e49, 100.0, temp_k=2.0e4) > base


def test_stromgren_sphere_dataclass_recombination_balance() -> None:
    sphere = ie.stromgren_sphere(1.0e49, 100.0, temp_k=1.0e4, clumping_factor=2.5)
    assert isinstance(sphere, ie.StromgrenSphere)
    assert math.isclose(sphere.radius_cm, sphere.radius_pc * ie.PC_CM, rel_tol=1e-14)
    # Volume recombination rate (4/3 pi R_S^3) * C * n_H^2 * alpha_B == Q0
    recomb_rate = (
        (4.0 / 3.0)
        * math.pi
        * (sphere.radius_cm**3)
        * sphere.clumping_factor
        * (sphere.n_h_cm3**2)
        * sphere.alpha_b_cm3_s
    )
    assert math.isclose(recomb_rate, sphere.q0_photons_s, rel_tol=1e-13)
    expected_t_rec = 1.0 / (sphere.clumping_factor * sphere.n_h_cm3 * sphere.alpha_b_cm3_s)
    assert math.isclose(sphere.recombination_time_s, expected_t_rec, rel_tol=1e-14)
    with pytest.raises(dataclasses.FrozenInstanceError):
        sphere.radius_pc = 1.0  # type: ignore[misc]


@pytest.mark.parametrize("bad_val", [0.0, -1.0, math.nan, math.inf, -math.inf, True, False, "1", None])
def test_stromgren_rejects_invalid_inputs(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        ie.stromgren_radius_pc(bad_val, 100.0)
    with pytest.raises(ValueError):
        ie.stromgren_radius_pc(1.0e49, bad_val)
    with pytest.raises(ValueError):
        ie.stromgren_radius_pc(1.0e49, 100.0, temp_k=bad_val)
    with pytest.raises(ValueError):
        ie.stromgren_radius_pc(1.0e49, 100.0, clumping_factor=bad_val)
    with pytest.raises(ValueError):
        ie.stromgren_sphere(1.0e49, 100.0, clumping_factor=bad_val)


def test_module_all_exports_exist() -> None:
    for name in ie.__all__:
        assert hasattr(ie, name), f"Missing exported symbol: {name}"
