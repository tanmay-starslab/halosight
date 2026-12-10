"""Tests for cgs_client.galaxy_cosmic_gravitational_binding."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_cosmic_gravitational_binding as gb
from cgs_client.galaxy_cosmic_gravitational_binding import (
    DEKEL_SILK86_VCRIT_KMS,
    G_CGS,
    GM_SUN_CGS,
    KM_CM,
    KPC_CM,
    MSUN_G,
    HernquistBindingSummary,
    NFWHaloBindingSummary,
    dekel_silk86_blowout_ratio,
    feedback_to_binding_ratio,
    gas_unbinding_energy_erg,
    hernquist_binding_energy_erg,
    hernquist_binding_summary,
    nfw_binding_energy_factor_fc,
    nfw_halo_binding_energy_erg,
    nfw_halo_binding_summary,
    uniform_sphere_binding_energy_erg,
)


class _FakeNumpyBool:
    """Mimics numpy.bool_ type name without importing numpy."""


_FakeNumpyBool.__name__ = "bool_"


def test_uniform_sphere_exact_formula_and_scaling() -> None:
    m_msun = 1.0e11
    r_kpc = 10.0
    expected = 0.6 * G_CGS * (m_msun * MSUN_G) ** 2 / (r_kpc * KPC_CM)
    actual = uniform_sphere_binding_energy_erg(m_msun, r_kpc)
    assert math.isclose(actual, expected, rel_tol=1e-13)

    # Mass^2 and radius^-1 scaling
    assert math.isclose(
        uniform_sphere_binding_energy_erg(2.0 * m_msun, r_kpc),
        4.0 * actual,
        rel_tol=1e-14,
    )
    assert math.isclose(
        uniform_sphere_binding_energy_erg(m_msun, 2.0 * r_kpc),
        0.5 * actual,
        rel_tol=1e-14,
    )


def test_hernquist_exact_formula_and_virial_summary() -> None:
    m_msun = 5.0e10
    a_kpc = 2.5
    expected_w = G_CGS * (m_msun * MSUN_G) ** 2 / (6.0 * a_kpc * KPC_CM)
    w_abs = hernquist_binding_energy_erg(m_msun, a_kpc)
    assert math.isclose(w_abs, expected_w, rel_tol=1e-13)

    # Exact ratio |W_Hernquist(M, a)| / |W_uniform(M, R=a)| = (1/6) / (3/5) = 5/18
    w_uni = uniform_sphere_binding_energy_erg(m_msun, a_kpc)
    assert math.isclose(w_abs / w_uni, 5.0 / 18.0, rel_tol=1e-14)

    summary = hernquist_binding_summary(m_msun, a_kpc)
    assert isinstance(summary, HernquistBindingSummary)
    assert summary.mass_msun == m_msun
    assert summary.scale_a_kpc == a_kpc
    assert math.isclose(summary.potential_binding_energy_erg, w_abs, rel_tol=1e-15)
    assert math.isclose(summary.virial_kinetic_energy_erg, 0.5 * w_abs, rel_tol=1e-15)
    assert math.isclose(summary.total_binding_energy_erg, 0.5 * w_abs, rel_tol=1e-15)

    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.mass_msun = 1.0  # type: ignore[misc]


def test_nfw_fc_reference_values_and_monotonicity() -> None:
    # Mo, Mao & White (1998, MNRAS, 295, 319, Eq. 23) benchmarks
    fc_5 = nfw_binding_energy_factor_fc(5.0)
    fc_10 = nfw_binding_energy_factor_fc(10.0)
    fc_20 = nfw_binding_energy_factor_fc(20.0)
    fc_100 = nfw_binding_energy_factor_fc(100.0)

    assert math.isclose(fc_5, 1.020512087210511, rel_tol=1e-12)
    assert math.isclose(fc_10, 1.253654279408082, rel_tol=1e-12)
    assert math.isclose(fc_20, 1.617018172223313, rel_tol=1e-12)
    assert math.isclose(fc_100, 3.456847239294500, rel_tol=1e-12)

    # Strictly increasing across 10 orders of magnitude in c
    c_grid = [1e-6, 1e-4, 1e-3, 0.01, 0.019, 0.02, 0.021, 0.1, 1.0, 5.0, 10.0, 20.0, 50.0, 100.0, 1e4]
    fc_grid = [nfw_binding_energy_factor_fc(c) for c in c_grid]
    for earlier, later in zip(fc_grid, fc_grid[1:]):
        assert later > earlier


def test_nfw_fc_small_c_cusp_limit_and_series_continuity() -> None:
    # In the c -> 0+ limit, NFW approaches rho ~ r^-1, where |W| = (2/3) G M^2 / R => f_c -> 2/3.
    fc_tiny = nfw_binding_energy_factor_fc(1e-8)
    assert math.isclose(fc_tiny, 2.0 / 3.0, rel_tol=1e-8)
    assert fc_tiny > 2.0 / 3.0

    # Smooth continuity across the series/direct boundary at c = 0.02
    c_below = 0.02 - 1e-9
    c_at = 0.02
    assert math.isclose(
        nfw_binding_energy_factor_fc(c_below),
        nfw_binding_energy_factor_fc(c_at),
        rel_tol=1e-7,
    )


def test_nfw_fc_matches_direct_potential_integral() -> None:
    """Verify f_c(c) against numerical quadrature of |W| = int_0^r200 (G M(<r) / r) dM(r) + surface term."""
    # For a truncated NFW sphere inside x = r / r_s in [0, c],
    # Mo, Mao & White (1998, Eq. 22) evaluate the binding energy via the virial theorem
    # E_bind = (1/2) * int_0^{r200} 4 pi r^2 rho(r) v_c^2(r) dr = (1/2) f_c G M200^2 / r200,
    # where M(<x) / M200 = g(x) / g(c), g(x) = ln(1+x) - x/(1+x), and
    # dM / M200 = [x / (1+x)^2] dx / g(c).
    # Thus f_c = (c / g(c)^2) * int_0^c [g(x) / (1+x)^2] dx.
    c = 10.0
    g_c = math.log1p(c) - c / (1.0 + c)

    # Composite Simpson's rule with N = 2000 intervals
    n_steps = 2000
    h = c / n_steps
    total = 0.0
    for i in range(n_steps + 1):
        x = i * h
        integrand = (math.log1p(x) - x / (1.0 + x)) / ((1.0 + x) ** 2)
        weight = 1.0 if i in (0, n_steps) else (4.0 if i % 2 == 1 else 2.0)
        total += weight * integrand
    integral = total * (h / 3.0)
    fc_quad = c * integral / (g_c * g_c)

    assert math.isclose(nfw_binding_energy_factor_fc(c), fc_quad, rel_tol=1e-9)


def test_nfw_halo_binding_energy_and_summary() -> None:
    # Milky Way-like halo: M200 = 1e12 Msun, r200 = 200 kpc, c = 10
    m200 = 1.0e12
    r200 = 200.0
    c = 10.0

    e_bind = nfw_halo_binding_energy_erg(m200, r200, c)
    fc = nfw_binding_energy_factor_fc(c)
    expected = 0.5 * fc * G_CGS * (m200 * MSUN_G) ** 2 / (r200 * KPC_CM)
    assert math.isclose(e_bind, expected, rel_tol=1e-13)
    assert 2.0e59 < e_bind < 3.5e59

    mw = nfw_halo_binding_summary(m200, r200, c)
    assert isinstance(mw, NFWHaloBindingSummary)
    assert math.isclose(mw.e_bind_erg, e_bind, rel_tol=1e-15)
    assert math.isclose(mw.potential_energy_erg, 2.0 * e_bind, rel_tol=1e-15)
    # Exact identity: E_bind = 0.5 * f_c * M200 * V200^2
    e_from_v200 = 0.5 * mw.f_c * (m200 * MSUN_G) * (mw.virial_velocity_kms * KM_CM) ** 2
    assert math.isclose(mw.e_bind_erg, e_from_v200, rel_tol=1e-13)
    assert mw.virial_velocity_kms > DEKEL_SILK86_VCRIT_KMS
    assert mw.blowout_ratio < 1.0
    assert mw.blowout_susceptible is False

    # Dwarf halo: M200 = 1e9 Msun, r200 = 20 kpc, c = 15 -> V200 ~ 14.7 km/s
    dwarf = nfw_halo_binding_summary(1.0e9, 20.0, 15.0)
    assert dwarf.virial_velocity_kms < DEKEL_SILK86_VCRIT_KMS
    assert dwarf.blowout_ratio > 1.0
    assert dwarf.blowout_susceptible is True

    with pytest.raises(dataclasses.FrozenInstanceError):
        mw.concentration_c = 12.0  # type: ignore[misc]


def test_gas_unbinding_energy_erg() -> None:
    m_gas = 1.0e9
    v_esc = 500.0
    expected = 0.5 * (m_gas * MSUN_G) * (v_esc * KM_CM) ** 2
    actual = gas_unbinding_energy_erg(m_gas, v_esc)
    assert math.isclose(actual, expected, rel_tol=1e-14)
    assert 2.4e57 < actual < 2.6e57

    # Linear in mass, quadratic in escape velocity
    assert math.isclose(gas_unbinding_energy_erg(3.0 * m_gas, v_esc), 3.0 * actual, rel_tol=1e-14)
    assert math.isclose(gas_unbinding_energy_erg(m_gas, 2.0 * v_esc), 4.0 * actual, rel_tol=1e-14)


def test_dekel_silk86_blowout_ratio() -> None:
    ratio_dwarf, susceptible_dwarf = dekel_silk86_blowout_ratio(50.0)
    assert math.isclose(ratio_dwarf, 4.0, rel_tol=1e-15)
    assert susceptible_dwarf is True

    ratio_edge, susceptible_edge = dekel_silk86_blowout_ratio(100.0)
    assert math.isclose(ratio_edge, 1.0, rel_tol=1e-15)
    assert susceptible_edge is False

    ratio_massive, susceptible_massive = dekel_silk86_blowout_ratio(200.0)
    assert math.isclose(ratio_massive, 0.25, rel_tol=1e-15)
    assert susceptible_massive is False

    ratio_custom, susceptible_custom = dekel_silk86_blowout_ratio(60.0, v_crit_kms=120.0)
    assert math.isclose(ratio_custom, 4.0, rel_tol=1e-15)
    assert susceptible_custom is True


def test_feedback_to_binding_ratio() -> None:
    assert math.isclose(feedback_to_binding_ratio(2.0e57, 1.0e57), 2.0, rel_tol=1e-15)
    assert math.isclose(feedback_to_binding_ratio(5.0e56, 1.0e57), 0.5, rel_tol=1e-15)
    assert math.isclose(feedback_to_binding_ratio(1.0e55, 1.0e55), 1.0, rel_tol=1e-15)


@pytest.mark.parametrize(
    "bad_val",
    [0.0, -1.0, -1e-12, float("nan"), float("inf"), float("-inf"), True, False, _FakeNumpyBool(), "10", None],
)
def test_strict_input_validation_rejects_invalid_values(bad_val: object) -> None:
    with pytest.raises(ValueError):
        uniform_sphere_binding_energy_erg(bad_val, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        uniform_sphere_binding_energy_erg(1e10, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        hernquist_binding_energy_erg(bad_val, 2.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        hernquist_binding_energy_erg(1e10, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        nfw_binding_energy_factor_fc(bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        nfw_halo_binding_energy_erg(bad_val, 200.0, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_halo_binding_energy_erg(1e12, bad_val, 10.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        nfw_halo_binding_energy_erg(1e12, 200.0, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        gas_unbinding_energy_erg(bad_val, 200.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gas_unbinding_energy_erg(1e9, bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        dekel_silk86_blowout_ratio(bad_val)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        dekel_silk86_blowout_ratio(100.0, v_crit_kms=bad_val)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        feedback_to_binding_ratio(bad_val, 1e55)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        feedback_to_binding_ratio(1e55, bad_val)  # type: ignore[arg-type]


def test_overflow_and_underflow_guards() -> None:
    with pytest.raises(ValueError):
        uniform_sphere_binding_energy_erg(1e200, 1e-100)
    with pytest.raises(ValueError):
        hernquist_binding_energy_erg(1e200, 1e-100)
    with pytest.raises(ValueError):
        nfw_halo_binding_energy_erg(1e200, 1e-100, 10.0)
    with pytest.raises(ValueError):
        gas_unbinding_energy_erg(1e200, 1e200)
    with pytest.raises(ValueError):
        dekel_silk86_blowout_ratio(1e-200, v_crit_kms=1e200)
    with pytest.raises(ValueError):
        feedback_to_binding_ratio(1e300, 1e-300)
    with pytest.raises(ValueError):
        feedback_to_binding_ratio(1e-300, 1e300)


def test_all_exports_present_and_constants_consistent() -> None:
    for symbol in gb.__all__:
        assert hasattr(gb, symbol)
    assert math.isclose(G_CGS * MSUN_G, GM_SUN_CGS, rel_tol=1e-15)
