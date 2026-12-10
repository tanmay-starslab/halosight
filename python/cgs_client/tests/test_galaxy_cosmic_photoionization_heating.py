"""Tests for cgs_client.galaxy_cosmic_photoionization_heating."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math
from typing import Callable

import pytest

from cgs_client.galaxy_cosmic_photoionization_heating import (
    A_RAD_CGS,
    C_CGS,
    EV_ERG,
    GYR_S,
    JULIAN_YEAR_S,
    K_BOLTZMANN_CGS,
    KEV_ERG,
    RYDBERG_H_EV,
    SIGMA_SB_CGS,
    T_CMB0_K,
    AGNComptonEquilibrium,
    CMBComptonState,
    PhotoheatingState,
    agn_compton_temp_k,
    cmb_compton_cooling_rate_cgs,
    cmb_compton_cooling_time_gyr,
    cmb_energy_density_cgs,
    cmb_temperature_k,
    evaluate_agn_compton_equilibrium,
    evaluate_cmb_compton_state,
    evaluate_photoheating_state,
    mean_photoelectron_energy_ev,
    photoionization_heating_rate_cgs,
)


def _simpson_integrate(func: Callable[[float], float], a: float, b: float, n: int = 4000) -> float:
    """Composite Simpson's rule on [a, b] with even n subintervals."""
    assert n % 2 == 0 and n > 0
    h = (b - a) / n
    total = func(a) + func(b)
    for i in range(1, n):
        weight = 4.0 if i % 2 == 1 else 2.0
        total += weight * func(a + i * h)
    return total * (h / 3.0)


def test_physical_constants_consistency() -> None:
    assert math.isclose(A_RAD_CGS, 4.0 * SIGMA_SB_CGS / C_CGS, rel_tol=1e-15)
    assert math.isclose(KEV_ERG, 1.0e3 * EV_ERG, rel_tol=1e-15)
    assert math.isclose(GYR_S, 1.0e9 * JULIAN_YEAR_S, rel_tol=1e-15)
    assert math.isclose(RYDBERG_H_EV, 13.5984, rel_tol=1e-15)
    assert math.isclose(T_CMB0_K, 2.72548, rel_tol=1e-15)


def test_mean_photoelectron_energy_benchmarks() -> None:
    # Soft galaxy-dominated UV background (alpha = 3.0): ~2.72 eV
    e_galaxy = mean_photoelectron_energy_ev(3.0)
    assert math.isclose(e_galaxy, 13.5984 / 5.0, rel_tol=1e-15)
    assert math.isclose(e_galaxy, 2.72, rel_tol=2e-3)

    # Harder quasar spectrum (alpha = 1.5): ~3.89 eV
    e_qso = mean_photoelectron_energy_ev(1.5)
    assert math.isclose(e_qso, 13.5984 / 3.5, rel_tol=1e-15)
    assert math.isclose(e_qso, 3.89, rel_tol=2e-3)

    # Harder spectrum yields strictly higher photoelectron energy
    assert e_qso > e_galaxy

    # Custom threshold (e.g. He II Lyman limit at 54.4178 eV)
    e_heii = mean_photoelectron_energy_ev(1.5, threshold_ev=54.4178)
    assert math.isclose(e_heii, 54.4178 / 3.5, rel_tol=1e-15)


@pytest.mark.parametrize("alpha", [-1.5, -0.5, 0.0, 1.0, 1.5, 3.0, 5.0])
def test_mean_photoelectron_energy_matches_quadrature(alpha: float) -> None:
    # Change variable u = nu_0 / nu in (0, 1], then u = s^2 (du = 2 s ds) so
    # integrands remain smooth at s = 0 even for alpha = -1.5:
    #   num = h*nu_0 * int_0^1 2 * (s^(2*alpha + 3) - s^(2*alpha + 5)) ds
    #   den =          int_0^1 2 * s^(2*alpha + 5) ds
    e0 = RYDBERG_H_EV
    num = e0 * _simpson_integrate(
        lambda s: 2.0 * (s ** (2.0 * alpha + 3.0) - s ** (2.0 * alpha + 5.0)),
        0.0,
        1.0,
        n=4000,
    )
    den = _simpson_integrate(
        lambda s: 2.0 * (s ** (2.0 * alpha + 5.0)),
        0.0,
        1.0,
        n=4000,
    )
    quad_value = num / den
    analytic_value = mean_photoelectron_energy_ev(alpha, threshold_ev=e0)
    assert math.isclose(analytic_value, quad_value, rel_tol=1e-10)


def test_photoionization_heating_rate_cgs() -> None:
    n_hi = 1.0e-6  # cm^-3 (IGM / CGM)
    gamma_hi = 1.0e-12  # s^-1 (Haardt & Madau 2012 order of magnitude)
    mean_pe = mean_photoelectron_energy_ev(1.5)

    rate = photoionization_heating_rate_cgs(n_hi, gamma_hi, mean_pe)
    expected = n_hi * gamma_hi * mean_pe * EV_ERG
    assert math.isclose(rate, expected, rel_tol=1e-15)

    # Linearity in each argument
    assert math.isclose(
        photoionization_heating_rate_cgs(2.0 * n_hi, gamma_hi, mean_pe),
        2.0 * rate,
        rel_tol=1e-15,
    )
    assert math.isclose(
        photoionization_heating_rate_cgs(n_hi, 3.0 * gamma_hi, mean_pe),
        3.0 * rate,
        rel_tol=1e-15,
    )
    assert math.isclose(
        photoionization_heating_rate_cgs(n_hi, gamma_hi, 4.0 * mean_pe),
        4.0 * rate,
        rel_tol=1e-15,
    )


def test_cmb_temperature_and_energy_density() -> None:
    assert math.isclose(cmb_temperature_k(0.0), T_CMB0_K, rel_tol=1e-15)
    assert math.isclose(cmb_temperature_k(9.0), 10.0 * T_CMB0_K, rel_tol=1e-15)
    u0 = cmb_energy_density_cgs(0.0)
    u9 = cmb_energy_density_cgs(9.0)
    assert math.isclose(u0, A_RAD_CGS * (T_CMB0_K**4), rel_tol=1e-15)
    assert math.isclose(u9 / u0, 10.0**4, rel_tol=1e-14)


def test_cmb_compton_cooling_time_scaling_and_benchmarks() -> None:
    # z = 0 pure H (x_e = 0.5): ~2337 Gyr
    t0 = cmb_compton_cooling_time_gyr(0.0)
    assert 2300.0 < t0 < 2360.0

    # Exact (1 + z)^-4 scaling
    for z in (1.0, 3.0, 6.0, 8.0, 15.0):
        tz = cmb_compton_cooling_time_gyr(z)
        assert math.isclose(tz, t0 / ((1.0 + z) ** 4), rel_tol=1e-14)

    # Drops below the Hubble time (~0.75 Gyr at z=7, ~0.6 Gyr at z=8)
    assert cmb_compton_cooling_time_gyr(7.0) < 0.75
    assert cmb_compton_cooling_time_gyr(8.0) < 0.4

    # Inverse proportionality to x_e_per_particle
    assert math.isclose(
        cmb_compton_cooling_time_gyr(0.0, x_e_per_particle=1.0),
        0.5 * t0,
        rel_tol=1e-15,
    )
    # T_CMB0^-4 scaling
    assert math.isclose(
        cmb_compton_cooling_time_gyr(0.0, t_cmb0_k=2.0 * T_CMB0_K),
        t0 / 16.0,
        rel_tol=1e-14,
    )


def test_cmb_compton_cooling_rate_sign_equilibrium_and_consistency() -> None:
    z = 3.0
    n_e = 1.0e-4
    t_cmb_z = cmb_temperature_k(z)

    # Exact zero at T == T_CMB(z)
    eq_rate = cmb_compton_cooling_rate_cgs(t_cmb_z, n_e, z)
    assert eq_rate == 0.0

    # Positive cooling for T > T_CMB(z), negative heating for T < T_CMB(z)
    delta_t = 5.0
    cool_rate = cmb_compton_cooling_rate_cgs(t_cmb_z + delta_t, n_e, z)
    heat_rate = cmb_compton_cooling_rate_cgs(t_cmb_z - delta_t, n_e, z)
    assert cool_rate > 0.0
    assert heat_rate < 0.0
    assert math.isclose(cool_rate, -heat_rate, rel_tol=1e-14)

    # Exact thermodynamic consistency: (3/2) n_tot k_B (T - T_CMB) / Lambda_C == t_Comp
    x_e = 0.52
    n_tot = n_e / x_e
    temp_k = 1.0e4
    rate_1e4 = cmb_compton_cooling_rate_cgs(temp_k, n_e, z)
    t_from_rate_gyr = (1.5 * n_tot * K_BOLTZMANN_CGS * (temp_k - t_cmb_z) / rate_1e4) / GYR_S
    t_direct_gyr = cmb_compton_cooling_time_gyr(z, x_e_per_particle=x_e)
    assert math.isclose(t_from_rate_gyr, t_direct_gyr, rel_tol=1e-14)


def test_agn_compton_temp_exact_special_indices_and_smoothness() -> None:
    e_min = 0.01
    e_max = 100.0

    # Exact alpha = 1.0: <E> = (E_max - E_min) / ln(E_max / E_min)
    mean_e_a1 = (e_max - e_min) / math.log(e_max / e_min)
    expected_t_a1 = (mean_e_a1 * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS)
    t_a1 = agn_compton_temp_k(1.0, e_max, e_min)
    assert math.isclose(t_a1, expected_t_a1, rel_tol=1e-14)
    # Classic Sazonov, Ostriker & Sunyaev (2004) quasar scale (~10^7 - 10^8 K)
    assert 1.0e7 < t_a1 < 1.0e8

    # Exact alpha = 2.0: <E> = E_min * E_max * ln(E_max / E_min) / (E_max - E_min)
    mean_e_a2 = (e_min * e_max * math.log(e_max / e_min)) / (e_max - e_min)
    expected_t_a2 = (mean_e_a2 * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS)
    t_a2 = agn_compton_temp_k(2.0, e_max, e_min)
    assert math.isclose(t_a2, expected_t_a2, rel_tol=1e-14)

    # Smooth continuity across alpha = 1 and alpha = 2 with no cancellation jump
    for center, t_center in ((1.0, t_a1), (2.0, t_a2)):
        for eps in (1.0e-12, 1.0e-9, 1.0e-7, 1.0e-5):
            t_minus = agn_compton_temp_k(center - eps, e_max, e_min)
            t_plus = agn_compton_temp_k(center + eps, e_max, e_min)
            assert math.isfinite(t_minus) and math.isfinite(t_plus)
            assert t_minus >= t_center >= t_plus
            assert math.isclose(t_minus, t_center, rel_tol=max(50.0 * eps, 1e-11))
            assert math.isclose(t_plus, t_center, rel_tol=max(50.0 * eps, 1e-11))


@pytest.mark.parametrize("alpha", [-1.0, 0.0, 0.7, 1.0, 1.5, 2.0, 3.0])
def test_agn_compton_temp_matches_quadrature(alpha: float) -> None:
    e_min = 0.1
    e_max = 50.0
    # Integrate in log-energy x = ln(E): dE = E dx
    #   num = int exp((2 - alpha) x) dx, den = int exp((1 - alpha) x) dx
    x_min = math.log(e_min)
    x_max = math.log(e_max)
    num = _simpson_integrate(lambda x: math.exp((2.0 - alpha) * x), x_min, x_max, n=4000)
    den = _simpson_integrate(lambda x: math.exp((1.0 - alpha) * x), x_min, x_max, n=4000)
    expected_t = ((num / den) * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS)
    assert math.isclose(agn_compton_temp_k(alpha, e_max, e_min), expected_t, rel_tol=1e-10)


def test_agn_compton_temp_extreme_indices_overflow_free() -> None:
    e_min = 0.01
    e_max = 100.0
    t_min_bound = (e_min * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS)
    t_max_bound = (e_max * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS)

    t_very_hard = agn_compton_temp_k(-500.0, e_max, e_min)
    t_very_soft = agn_compton_temp_k(500.0, e_max, e_min)
    assert math.isfinite(t_very_hard) and math.isfinite(t_very_soft)
    assert t_min_bound < t_very_soft < t_very_hard < t_max_bound
    assert math.isclose(t_very_hard, t_max_bound, rel_tol=1e-2)
    assert math.isclose(t_very_soft, t_min_bound, rel_tol=1e-2)


def test_summary_dataclasses_and_immutability() -> None:
    ph = evaluate_photoheating_state(1.0e-5, 1.0e-12, 1.5)
    assert isinstance(ph, PhotoheatingState)
    assert math.isclose(
        ph.heating_rate_cgs,
        photoionization_heating_rate_cgs(1.0e-5, 1.0e-12, ph.mean_photoelectron_energy_ev),
        rel_tol=1e-15,
    )
    with pytest.raises(FrozenInstanceError):
        ph.heating_rate_cgs = 0.0  # type: ignore[misc]

    t_cmb_z2 = cmb_temperature_k(2.0)
    cs_cool = evaluate_cmb_compton_state(1.0e4, 1.0e-4, 2.0)
    cs_heat = evaluate_cmb_compton_state(t_cmb_z2 * 0.5, 1.0e-4, 2.0)
    cs_eq = evaluate_cmb_compton_state(t_cmb_z2, 1.0e-4, 2.0)
    assert isinstance(cs_cool, CMBComptonState)
    assert cs_cool.regime == "cooling" and cs_cool.cooling_rate_cgs > 0.0
    assert cs_heat.regime == "heating" and cs_heat.cooling_rate_cgs < 0.0
    assert cs_eq.regime == "equilibrium" and cs_eq.cooling_rate_cgs == 0.0
    with pytest.raises(FrozenInstanceError):
        cs_cool.regime = "heating"  # type: ignore[misc]

    agn = evaluate_agn_compton_equilibrium(1.0, 100.0, 0.01)
    assert isinstance(agn, AGNComptonEquilibrium)
    assert math.isclose(
        agn.compton_temp_k,
        (agn.mean_photon_energy_kev * KEV_ERG) / (4.0 * K_BOLTZMANN_CGS),
        rel_tol=1e-14,
    )
    with pytest.raises(FrozenInstanceError):
        agn.compton_temp_k = 0.0  # type: ignore[misc]


@pytest.mark.parametrize(
    "bad_call",
    [
        lambda: mean_photoelectron_energy_ev(-2.0),
        lambda: mean_photoelectron_energy_ev(-3.5),
        lambda: mean_photoelectron_energy_ev(float("nan")),
        lambda: mean_photoelectron_energy_ev(float("inf")),
        lambda: mean_photoelectron_energy_ev(True),  # type: ignore[arg-type]
        lambda: mean_photoelectron_energy_ev(1.5, threshold_ev=0.0),
        lambda: mean_photoelectron_energy_ev(1.5, threshold_ev=-13.6),
        lambda: mean_photoelectron_energy_ev(1.5, threshold_ev=False),  # type: ignore[arg-type]
        lambda: photoionization_heating_rate_cgs(0.0, 1e-12, 3.0),
        lambda: photoionization_heating_rate_cgs(1e-5, 0.0, 3.0),
        lambda: photoionization_heating_rate_cgs(1e-5, 1e-12, 0.0),
        lambda: photoionization_heating_rate_cgs(-1e-5, 1e-12, 3.0),
        lambda: photoionization_heating_rate_cgs(True, 1e-12, 3.0),  # type: ignore[arg-type]
        lambda: cmb_temperature_k(-0.1),
        lambda: cmb_temperature_k(False),  # type: ignore[arg-type]
        lambda: cmb_temperature_k(0.0, t_cmb0_k=0.0),
        lambda: cmb_compton_cooling_time_gyr(-1.0),
        lambda: cmb_compton_cooling_time_gyr(0.0, x_e_per_particle=0.0),
        lambda: cmb_compton_cooling_time_gyr(0.0, x_e_per_particle=-0.5),
        lambda: cmb_compton_cooling_time_gyr(0.0, x_e_per_particle=1.01),
        lambda: cmb_compton_cooling_time_gyr(0.0, x_e_per_particle=True),  # type: ignore[arg-type]
        lambda: cmb_compton_cooling_rate_cgs(0.0, 1e-4, 0.0),
        lambda: cmb_compton_cooling_rate_cgs(1e4, 0.0, 0.0),
        lambda: cmb_compton_cooling_rate_cgs(1e4, 1e-4, -0.5),
        lambda: cmb_compton_cooling_rate_cgs(1e4, 1e-4, 0.0, t_cmb0_k=-2.7),
        lambda: agn_compton_temp_k(float("nan"), 100.0, 0.01),
        lambda: agn_compton_temp_k(float("inf"), 100.0, 0.01),
        lambda: agn_compton_temp_k(True, 100.0, 0.01),  # type: ignore[arg-type]
        lambda: agn_compton_temp_k(1.0, 100.0, 0.0),
        lambda: agn_compton_temp_k(1.0, 0.0, 0.01),
        lambda: agn_compton_temp_k(1.0, 10.0, 10.0),
        lambda: agn_compton_temp_k(1.0, 5.0, 10.0),
        lambda: agn_compton_temp_k(1.0, 100.0, False),  # type: ignore[arg-type]
    ],
)
def test_strict_input_validation(bad_call: Callable[[], object]) -> None:
    with pytest.raises(ValueError):
        bad_call()
