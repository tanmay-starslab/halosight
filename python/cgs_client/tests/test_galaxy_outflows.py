"""Unit tests for galactic outflow energetics, loading factors, and ballistic fountain physics."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client import galaxy_outflows
from cgs_client.galaxy_outflows import (
    C_CM_S,
    DEFAULT_E_SN_PER_MSUN_ERG,
    DEFAULT_MU_H,
    DEFAULT_P_SN_PER_MSUN_CGS,
    JULIAN_YEAR_S,
    KM_CM,
    KPC_CM,
    MAX_TURNAROUND_EXPONENT,
    MP_G,
    MSUN_G,
    OutflowLoadingSummary,
    chevalier_clegg85_terminal_velocity_kms,
    eddington_momentum_flux_dyn,
    isothermal_ballistic_turnaround_radius_kpc,
    momentum_boost_factor,
    outflow_kinetic_luminosity_erg_s,
    outflow_loading_factors,
    outflow_momentum_flux_dyn,
    shell_mass_outflow_rate_msun_yr,
)


def test_outflow_kinetic_luminosity_and_momentum_flux_exact_cgs() -> None:
    """Verify exact CGS formulas and the identity E_dot_kin == 0.5 * p_dot * v."""
    mdot = 1.0
    v_kms = 1000.0
    mdot_cgs = mdot * (MSUN_G / JULIAN_YEAR_S)
    v_cgs = v_kms * KM_CM

    e_dot = outflow_kinetic_luminosity_erg_s(mdot, v_kms)
    p_dot = outflow_momentum_flux_dyn(mdot, v_kms)

    assert e_dot == pytest.approx(0.5 * mdot_cgs * v_cgs * v_cgs, rel=1e-15)
    assert p_dot == pytest.approx(mdot_cgs * v_cgs, rel=1e-15)
    assert e_dot == pytest.approx(0.5 * p_dot * v_cgs, rel=1e-15)

    # Physical order-of-magnitude benchmark: 1 Msun/yr at 1000 km/s -> ~3.15e41 erg/s.
    assert e_dot == pytest.approx(3.150445e41, rel=1e-4)
    assert p_dot == pytest.approx(6.30089e33, rel=1e-4)


def test_outflow_kinetic_and_momentum_scalings_and_int_inputs() -> None:
    """Verify linear/quadratic scalings and acceptance of integer inputs."""
    e0 = outflow_kinetic_luminosity_erg_s(2.0, 500.0)
    p0 = outflow_momentum_flux_dyn(2.0, 500.0)

    assert outflow_kinetic_luminosity_erg_s(6.0, 500.0) == pytest.approx(3.0 * e0, rel=1e-15)
    assert outflow_kinetic_luminosity_erg_s(2.0, 1000.0) == pytest.approx(4.0 * e0, rel=1e-15)
    assert outflow_momentum_flux_dyn(6.0, 500.0) == pytest.approx(3.0 * p0, rel=1e-15)
    assert outflow_momentum_flux_dyn(2.0, 1000.0) == pytest.approx(2.0 * p0, rel=1e-15)

    # Integer arguments match float arguments identically.
    assert outflow_kinetic_luminosity_erg_s(2, 500) == pytest.approx(e0, rel=1e-15)
    assert outflow_momentum_flux_dyn(2, 500) == pytest.approx(p0, rel=1e-15)


def test_outflow_loading_factors_summary_and_immutability() -> None:
    """Verify OutflowLoadingSummary values, CCSN normalization, and frozen immutability."""
    mdot = 5.0
    v_kms = 500.0
    sfr = 2.5

    summary = outflow_loading_factors(mdot, v_kms, sfr)
    assert isinstance(summary, OutflowLoadingSummary)

    expected_e_kin = outflow_kinetic_luminosity_erg_s(mdot, v_kms)
    expected_p_out = outflow_momentum_flux_dyn(mdot, v_kms)
    expected_e_sn = (sfr / JULIAN_YEAR_S) * DEFAULT_E_SN_PER_MSUN_ERG
    expected_p_sn = (sfr / JULIAN_YEAR_S) * DEFAULT_P_SN_PER_MSUN_CGS

    assert summary.eta_m == pytest.approx(2.0, rel=1e-15)
    assert summary.kinetic_luminosity_erg_s == pytest.approx(expected_e_kin, rel=1e-15)
    assert summary.momentum_flux_dyn == pytest.approx(expected_p_out, rel=1e-15)
    assert summary.sn_energy_rate_erg_s == pytest.approx(expected_e_sn, rel=1e-15)
    assert summary.sn_momentum_rate_dyn == pytest.approx(expected_p_sn, rel=1e-15)
    assert summary.eta_e == pytest.approx(expected_e_kin / expected_e_sn, rel=1e-15)
    assert summary.eta_p == pytest.approx(expected_p_out / expected_p_sn, rel=1e-15)

    # Simultaneous scaling of mdot and sfr leaves all dimensionless loading factors invariant.
    scaled = outflow_loading_factors(10.0 * mdot, v_kms, 10.0 * sfr)
    assert scaled.eta_m == pytest.approx(summary.eta_m, rel=1e-15)
    assert scaled.eta_p == pytest.approx(summary.eta_p, rel=1e-15)
    assert scaled.eta_e == pytest.approx(summary.eta_e, rel=1e-15)

    # Custom SN budgets scale eta_e and eta_p inversely.
    custom = outflow_loading_factors(
        mdot,
        v_kms,
        sfr,
        e_sn_per_msun_erg=2.0 * DEFAULT_E_SN_PER_MSUN_ERG,
        p_sn_per_msun_cgs=0.5 * DEFAULT_P_SN_PER_MSUN_CGS,
    )
    assert custom.eta_e == pytest.approx(0.5 * summary.eta_e, rel=1e-15)
    assert custom.eta_p == pytest.approx(2.0 * summary.eta_p, rel=1e-15)

    # Dataclass must be frozen.
    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.eta_m = 99.0  # type: ignore[misc]


def test_chevalier_clegg85_terminal_velocity_benchmark_and_consistency() -> None:
    """Verify CC85 v_inf ~ 1000 km/s for alpha/beta = 1 and exact consistency with loading factors."""
    v_inf_unit = chevalier_clegg85_terminal_velocity_kms(1.0, 1.0)
    expected_v_inf = math.sqrt(2.0 * (DEFAULT_E_SN_PER_MSUN_ERG / MSUN_G)) / KM_CM
    assert v_inf_unit == pytest.approx(expected_v_inf, rel=1e-15)
    assert v_inf_unit == pytest.approx(1002.91, rel=1e-4)
    assert 990.0 < v_inf_unit < 1015.0

    # Scaling: v_inf ~ sqrt(alpha / beta) * sqrt(e_sn).
    assert chevalier_clegg85_terminal_velocity_kms(4.0, 1.0) == pytest.approx(2.0 * v_inf_unit, rel=1e-15)
    assert chevalier_clegg85_terminal_velocity_kms(1.0, 4.0) == pytest.approx(0.5 * v_inf_unit, rel=1e-15)
    assert chevalier_clegg85_terminal_velocity_kms(
        1.0, 1.0, e_sn_per_msun_erg=4.0 * DEFAULT_E_SN_PER_MSUN_ERG
    ) == pytest.approx(2.0 * v_inf_unit, rel=1e-15)

    # Self-consistency: an outflow with M_dot = beta * SFR at v_inf(alpha, beta) has
    # eta_m == beta and eta_e == alpha identically.
    alpha = 0.75
    beta = 1.8
    sfr = 12.0
    v_inf = chevalier_clegg85_terminal_velocity_kms(alpha, beta)
    loading = outflow_loading_factors(beta * sfr, v_inf, sfr)
    assert loading.eta_m == pytest.approx(beta, rel=1e-14)
    assert loading.eta_e == pytest.approx(alpha, rel=1e-14)


def test_shell_mass_outflow_rate_exact_and_scalings() -> None:
    """Verify thin spherical shell mass outflow estimator and linear parameter scalings."""
    n_h = 1.0e21
    r_kpc = 1.0
    v_kms = 300.0
    mdot = shell_mass_outflow_rate_msun_yr(n_h, r_kpc, v_kms)

    expected_g_s = 4.0 * math.pi * 1.0 * DEFAULT_MU_H * MP_G * n_h * (r_kpc * KPC_CM) * (v_kms * KM_CM)
    expected_msun_yr = expected_g_s * (JULIAN_YEAR_S / MSUN_G)
    assert mdot == pytest.approx(expected_msun_yr, rel=1e-15)
    assert mdot == pytest.approx(43.24, rel=1e-3)

    # Linear scalings in N_H, R_out, v_out, C_Omega, and mu_H.
    assert shell_mass_outflow_rate_msun_yr(2.0 * n_h, r_kpc, v_kms) == pytest.approx(2.0 * mdot, rel=1e-15)
    assert shell_mass_outflow_rate_msun_yr(n_h, 3.0 * r_kpc, v_kms) == pytest.approx(3.0 * mdot, rel=1e-15)
    assert shell_mass_outflow_rate_msun_yr(n_h, r_kpc, 0.5 * v_kms) == pytest.approx(0.5 * mdot, rel=1e-15)
    assert shell_mass_outflow_rate_msun_yr(n_h, r_kpc, v_kms, covering_omega_over_4pi=0.25) == pytest.approx(
        0.25 * mdot, rel=1e-15
    )
    assert shell_mass_outflow_rate_msun_yr(n_h, r_kpc, v_kms, mu_h=1.0) == pytest.approx(mdot / DEFAULT_MU_H, rel=1e-15)


def test_isothermal_ballistic_turnaround_radius_exact_and_overflow_guard() -> None:
    """Verify exact SIS ballistic turnaround radius, scaling, and overflow guards."""
    r_launch = 2.5
    v_circ = 200.0

    # Exact benchmark: v_launch == v_circ -> r_turn == r_launch * exp(0.5).
    r_turn_eq = isothermal_ballistic_turnaround_radius_kpc(r_launch, v_circ, v_circ)
    assert r_turn_eq == pytest.approx(r_launch * math.exp(0.5), rel=1e-15)

    # Exact benchmark: v_launch == 2 * v_circ -> r_turn == r_launch * exp(2).
    r_turn_2vc = isothermal_ballistic_turnaround_radius_kpc(r_launch, 2.0 * v_circ, v_circ)
    assert r_turn_2vc == pytest.approx(r_launch * math.exp(2.0), rel=1e-15)

    # Invariance under simultaneous scaling of v_launch and v_circ.
    assert isothermal_ballistic_turnaround_radius_kpc(r_launch, 3.0 * v_circ, 3.0 * v_circ) == pytest.approx(
        r_turn_eq, rel=1e-15
    )

    # Boundary just below exponent == MAX_TURNAROUND_EXPONENT succeeds and is finite.
    v_boundary = math.sqrt(2.0 * (MAX_TURNAROUND_EXPONENT - 1.0)) * v_circ
    r_boundary = isothermal_ballistic_turnaround_radius_kpc(1.0, v_boundary, v_circ)
    assert math.isfinite(r_boundary)
    assert r_boundary == pytest.approx(math.exp(MAX_TURNAROUND_EXPONENT - 1.0), rel=1e-12)

    # Overflow guard: exponent > 500 raises ValueError cleanly.
    v_over = math.sqrt(2.0 * (MAX_TURNAROUND_EXPONENT + 1.0)) * v_circ
    with pytest.raises(ValueError, match="exceeds 500"):
        isothermal_ballistic_turnaround_radius_kpc(1.0, v_over, v_circ)

    # Extreme velocity ratio raises ValueError cleanly without OverflowError.
    with pytest.raises(ValueError, match="exceeds 500"):
        isothermal_ballistic_turnaround_radius_kpc(1.0, 1.0e200, 1.0e-200)

    # Huge r_launch causing product overflow even with exponent <= 500 raises ValueError.
    v_moderate = math.sqrt(2.0 * 400.0) * v_circ
    with pytest.raises(ValueError, match="overflowed"):
        isothermal_ballistic_turnaround_radius_kpc(1.0e300, v_moderate, v_circ)


def test_eddington_momentum_flux_and_momentum_boost_factor() -> None:
    """Verify L_bol / c and Cicone+ (2014) energy-driven vs momentum-driven regimes."""
    l_bol = 1.0e46
    pdot_rad = eddington_momentum_flux_dyn(l_bol)
    assert pdot_rad == pytest.approx(l_bol / C_CM_S, rel=1e-15)
    assert pdot_rad == pytest.approx(3.33564e35, rel=1e-4)

    # Momentum-driven limit: pdot_out == L_bol / c -> boost == 1.
    assert momentum_boost_factor(pdot_rad, l_bol) == pytest.approx(1.0, rel=1e-15)

    # Energy-driven quasar molecular outflow benchmark (Cicone et al. 2014):
    # M_dot = 1000 Msun/yr, v_out = 1000 km/s, L_bol = 1e46 erg/s -> boost ~ 19.
    pdot_qso = outflow_momentum_flux_dyn(1000.0, 1000.0)
    boost = momentum_boost_factor(pdot_qso, l_bol)
    assert boost == pytest.approx(pdot_qso / (l_bol / C_CM_S), rel=1e-15)
    assert 15.0 < boost < 25.0


@pytest.mark.parametrize(
    "bad",
    [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False, "1.0", None],
)
def test_strict_validation_rejects_invalid_inputs(bad: object) -> None:
    """Every function must reject non-positive, non-finite, boolean, and non-numeric inputs."""
    with pytest.raises(ValueError):
        outflow_kinetic_luminosity_erg_s(bad, 500.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        outflow_kinetic_luminosity_erg_s(1.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        outflow_momentum_flux_dyn(bad, 500.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        outflow_momentum_flux_dyn(1.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        outflow_loading_factors(bad, 500.0, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        outflow_loading_factors(1.0, bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        outflow_loading_factors(1.0, 500.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        outflow_loading_factors(1.0, 500.0, 1.0, e_sn_per_msun_erg=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        outflow_loading_factors(1.0, 500.0, 1.0, p_sn_per_msun_cgs=bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        chevalier_clegg85_terminal_velocity_kms(bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        chevalier_clegg85_terminal_velocity_kms(1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        chevalier_clegg85_terminal_velocity_kms(1.0, 1.0, e_sn_per_msun_erg=bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        shell_mass_outflow_rate_msun_yr(bad, 1.0, 300.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        shell_mass_outflow_rate_msun_yr(1.0e21, bad, 300.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        shell_mass_outflow_rate_msun_yr(1.0e21, 1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        shell_mass_outflow_rate_msun_yr(1.0e21, 1.0, 300.0, covering_omega_over_4pi=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        shell_mass_outflow_rate_msun_yr(1.0e21, 1.0, 300.0, mu_h=bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        isothermal_ballistic_turnaround_radius_kpc(bad, 200.0, 200.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        isothermal_ballistic_turnaround_radius_kpc(1.0, bad, 200.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        isothermal_ballistic_turnaround_radius_kpc(1.0, 200.0, bad)  # type: ignore[arg-type]

    with pytest.raises(ValueError):
        eddington_momentum_flux_dyn(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        momentum_boost_factor(bad, 1.0e45)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        momentum_boost_factor(1.0e34, bad)  # type: ignore[arg-type]


def test_covering_fraction_upper_bound() -> None:
    """Covering fraction C_Omega must satisfy 0 < covering_omega_over_4pi <= 1."""
    assert shell_mass_outflow_rate_msun_yr(1.0e21, 1.0, 300.0, covering_omega_over_4pi=1.0) > 0.0
    for invalid_omega in (0.0, -0.5, 1.0001, 2.0):
        with pytest.raises(ValueError, match="covering_omega_over_4pi"):
            shell_mass_outflow_rate_msun_yr(1.0e21, 1.0, 300.0, covering_omega_over_4pi=invalid_omega)


def test_module_all_exports_present() -> None:
    """Every symbol listed in __all__ must exist on the module."""
    for name in galaxy_outflows.__all__:
        assert hasattr(galaxy_outflows, name)
