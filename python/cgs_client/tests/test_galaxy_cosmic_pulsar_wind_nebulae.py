"""Unit tests for cgs_client.galaxy_cosmic_pulsar_wind_nebulae."""

from __future__ import annotations

import dataclasses
import math

import pytest

from cgs_client.galaxy_cosmic_pulsar_wind_nebulae import (
    C_CGS,
    KM_TO_CM,
    PC_CM,
    PROTON_MASS_G,
    PulsarWindNebulaParams,
    PulsarWindNebulaSummary,
    kc84_downstream_bfield_gauss,
    pulsar_characteristic_age_yr,
    pulsar_spindown_luminosity_erg_s,
    pulsar_surface_bfield_gauss,
    pulsar_wind_nebula_summary,
    pwn_bowshock_standoff_pc,
    pwn_free_expansion_radius_pc,
    pwn_synchrotron_break_hz,
    pwn_termination_shock_radius_pc,
    spindown_luminosity_at_age_erg_s,
)

# Canonical pulsar benchmarks (ATNF / Gaensler & Slane 2006)
CRAB_PERIOD_S = 0.0334
CRAB_PDOT = 4.21e-13
CRAB_AGE_YR = 970.0
CRAB_TAU_0_YR = 730.0

VELA_PERIOD_S = 0.0893
VELA_PDOT = 1.25e-13
VELA_AGE_YR = 11_000.0
VELA_TAU_0_YR = 1_000.0


# ---------------------------------------------------------------------------
# Spin-down luminosity, characteristic age, surface dipole magnetic field
# ---------------------------------------------------------------------------


def test_crab_spindown_luminosity_benchmark() -> None:
    """Crab pulsar E_dot should be ~4.46e38 erg s^-1."""
    edot = pulsar_spindown_luminosity_erg_s(CRAB_PERIOD_S, CRAB_PDOT)
    assert math.isclose(edot, 4.463e38, rel_tol=1.0e-2)


def test_vela_spindown_luminosity_benchmark() -> None:
    """Vela pulsar E_dot should be ~6.93e36 erg s^-1."""
    edot = pulsar_spindown_luminosity_erg_s(VELA_PERIOD_S, VELA_PDOT)
    assert math.isclose(edot, 6.93e36, rel_tol=1.0e-2)


def test_spindown_luminosity_scaling_laws() -> None:
    """E_dot scales linearly with I and P_dot and as P^-3."""
    base = pulsar_spindown_luminosity_erg_s(0.05, 1.0e-13)
    assert math.isclose(
        pulsar_spindown_luminosity_erg_s(0.05, 2.0e-13),
        2.0 * base,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pulsar_spindown_luminosity_erg_s(0.10, 1.0e-13),
        base / 8.0,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pulsar_spindown_luminosity_erg_s(0.05, 1.0e-13, moment_of_inertia_cgs=2.0e45),
        2.0 * base,
        rel_tol=1.0e-12,
    )


def test_crab_and_vela_characteristic_ages() -> None:
    """Crab tau_c ~ 1257 yr (n=3), ~1665 yr (n=2.51); Vela tau_c ~ 11.3 kyr."""
    crab_tau_n3 = pulsar_characteristic_age_yr(CRAB_PERIOD_S, CRAB_PDOT)
    assert math.isclose(crab_tau_n3, 1257.0, rel_tol=1.0e-2)

    crab_tau_n251 = pulsar_characteristic_age_yr(CRAB_PERIOD_S, CRAB_PDOT, braking_index=2.51)
    assert math.isclose(crab_tau_n251, crab_tau_n3 * (2.0 / 1.51), rel_tol=1.0e-12)

    vela_tau = pulsar_characteristic_age_yr(VELA_PERIOD_S, VELA_PDOT)
    assert math.isclose(vela_tau, 11_319.0, rel_tol=1.0e-2)


def test_crab_and_vela_surface_bfield() -> None:
    """Crab B_s ~ 3.79e12 G; Vela B_s ~ 3.38e12 G."""
    b_crab = pulsar_surface_bfield_gauss(CRAB_PERIOD_S, CRAB_PDOT)
    b_vela = pulsar_surface_bfield_gauss(VELA_PERIOD_S, VELA_PDOT)
    assert math.isclose(b_crab, 3.79e12, rel_tol=1.0e-2)
    assert math.isclose(b_vela, 3.38e12, rel_tol=1.0e-2)


def test_surface_bfield_scaling_laws() -> None:
    """B_s scales as sqrt(I * P * P_dot) * R_NS^-3."""
    base = pulsar_surface_bfield_gauss(0.05, 1.0e-13)
    assert math.isclose(
        pulsar_surface_bfield_gauss(0.20, 1.0e-13),
        2.0 * base,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pulsar_surface_bfield_gauss(0.05, 4.0e-13),
        2.0 * base,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pulsar_surface_bfield_gauss(0.05, 1.0e-13, radius_cm=2.0e6),
        base / 8.0,
        rel_tol=1.0e-12,
    )


# ---------------------------------------------------------------------------
# Time-evolving spin-down luminosity
# ---------------------------------------------------------------------------


def test_spindown_luminosity_at_zero_age() -> None:
    """At t = 0, E_dot(0) == E_dot_0 exactly."""
    edot_0 = 1.0e39
    assert spindown_luminosity_at_age_erg_s(edot_0, 0.0, 500.0) == edot_0


def test_spindown_luminosity_dipole_decay_n3() -> None:
    """For n = 3, E_dot(t) = E_dot_0 / (1 + t/tau_0)^2."""
    edot_0 = 2.0e39
    tau_0 = 500.0
    assert math.isclose(
        spindown_luminosity_at_age_erg_s(edot_0, tau_0, tau_0),
        edot_0 / 4.0,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        spindown_luminosity_at_age_erg_s(edot_0, 9.0 * tau_0, tau_0),
        edot_0 / 100.0,
        rel_tol=1.0e-12,
    )


def test_spindown_luminosity_general_braking_index() -> None:
    """For n = 2.5, exponent is -(3.5 / 1.5) = -7/3; decays steeper than n = 3."""
    edot_0 = 1.0e39
    tau_0 = 700.0
    age = 700.0
    val_n25 = spindown_luminosity_at_age_erg_s(edot_0, age, tau_0, braking_index=2.5)
    val_n30 = spindown_luminosity_at_age_erg_s(edot_0, age, tau_0, braking_index=3.0)
    expected_n25 = edot_0 * math.pow(2.0, -7.0 / 3.0)
    assert math.isclose(val_n25, expected_n25, rel_tol=1.0e-12)
    assert val_n25 < val_n30


# ---------------------------------------------------------------------------
# Free-expansion PWN radius (Chevalier 2005)
# ---------------------------------------------------------------------------


def test_free_expansion_radius_crab_scale() -> None:
    """Young Crab-like PWN (~1 kyr, E_dot_0=1e39, E_sn=1e51, M_ej=10 Msun) is ~1-2 pc."""
    r_pc = pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 10.0, 1000.0)
    assert 1.0 < r_pc < 2.5


def test_free_expansion_radius_zero_age() -> None:
    """At t = 0, free-expansion radius is exactly 0 pc."""
    assert pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 10.0, 0.0) == 0.0


def test_free_expansion_radius_scaling_exponents() -> None:
    """Verify exact Chevalier (2005) power-law exponents: 1/5, 3/10, -1/2, 6/5."""
    base = pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 10.0, 1000.0)

    assert math.isclose(
        pwn_free_expansion_radius_pc(32.0e39, 1.0e51, 10.0, 1000.0),
        2.0 * base,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pwn_free_expansion_radius_pc(1.0e39, 1.0e52, 10.0, 1000.0),
        math.pow(10.0, 0.3) * base,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 40.0, 1000.0),
        0.5 * base,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 10.0, 2000.0),
        math.pow(2.0, 1.2) * base,
        rel_tol=1.0e-12,
    )


# ---------------------------------------------------------------------------
# Termination shock radius & bow-shock standoff radius
# ---------------------------------------------------------------------------


def test_termination_shock_radius_crab_benchmark() -> None:
    """Crab termination shock with E_dot ~ 4.5e38 and P_neb ~ 1.2e-8 dyn cm^-2 is ~0.10 pc."""
    r_w = pwn_termination_shock_radius_pc(4.5e38, 1.2e-8)
    assert math.isclose(r_w, 0.102, rel_tol=1.0e-2)


def test_termination_shock_filling_factor_scaling() -> None:
    """Beamed wind (omega < 1) pushes the termination shock outward by omega^-1/2."""
    r_iso = pwn_termination_shock_radius_pc(1.0e38, 1.0e-9, filling_factor=1.0)
    r_beamed = pwn_termination_shock_radius_pc(1.0e38, 1.0e-9, filling_factor=0.25)
    assert math.isclose(r_beamed, 2.0 * r_iso, rel_tol=1.0e-12)


def test_bowshock_standoff_scaling_and_termination_shock_equivalence() -> None:
    """Bow-shock R_0 equals R_w (omega=1) when P_neb == rho_ism * v_psr^2."""
    edot = 1.0e37
    rho_ism = PROTON_MASS_G
    v_kms = 500.0
    p_ram = rho_ism * (v_kms * KM_TO_CM) ** 2

    r_bow = pwn_bowshock_standoff_pc(edot, rho_ism, v_kms)
    r_term = pwn_termination_shock_radius_pc(edot, p_ram, filling_factor=1.0)
    assert math.isclose(r_bow, r_term, rel_tol=1.0e-12)

    # Doubling velocity halves R_0; quadrupling density halves R_0.
    assert math.isclose(
        pwn_bowshock_standoff_pc(edot, rho_ism, 2.0 * v_kms),
        0.5 * r_bow,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pwn_bowshock_standoff_pc(edot, 4.0 * rho_ism, v_kms),
        0.5 * r_bow,
        rel_tol=1.0e-12,
    )


def test_bowshock_standoff_vela_like_pulsar() -> None:
    """Vela-like pulsar at 400 km/s in n=1 cm^-3 ISM has R_0 ~ 0.02-0.05 pc."""
    edot_vela = pulsar_spindown_luminosity_erg_s(VELA_PERIOD_S, VELA_PDOT)
    r_0 = pwn_bowshock_standoff_pc(edot_vela, PROTON_MASS_G, 400.0)
    assert 0.01 < r_0 < 0.1


# ---------------------------------------------------------------------------
# Kennel & Coroniti (1984) downstream magnetic field
# ---------------------------------------------------------------------------


def test_kc84_zero_sigma_returns_zero() -> None:
    """Unmagnetized wind (sigma = 0) yields zero downstream magnetic field."""
    assert kc84_downstream_bfield_gauss(4.5e38, 3.0e17, 0.0) == 0.0


def test_kc84_low_sigma_limit() -> None:
    """For sigma << 1, compression ratio B_2 / B_1 -> 3 and B_2 -> 3 * sqrt(E_dot * sigma / (c * r_s^2))."""
    edot = 4.5e38
    r_s = 3.0e17
    sigma = 1.0e-6
    b2 = kc84_downstream_bfield_gauss(edot, r_s, sigma)
    expected = 3.0 * math.sqrt((edot * sigma) / (C_CGS * r_s * r_s))
    assert math.isclose(b2, expected, rel_tol=1.0e-4)


def test_kc84_high_sigma_limit() -> None:
    """For sigma >> 1, compression ratio B_2 / B_1 -> 1 and B_2 -> sqrt(E_dot / (c * r_s^2))."""
    edot = 4.5e38
    r_s = 3.0e17
    sigma = 1.0e6
    b2 = kc84_downstream_bfield_gauss(edot, r_s, sigma)
    expected = math.sqrt(edot / (C_CGS * r_s * r_s))
    assert math.isclose(b2, expected, rel_tol=1.0e-4)


def test_kc84_intermediate_sigma_and_monotonicity() -> None:
    """B_2 increases monotonically with sigma for sigma in [1e-4, 1e2] and scales as sqrt(E_dot)/r_s."""
    edot = 5.0e38
    r_s = 3.0e17
    sigmas = [1.0e-4, 1.0e-3, 1.0e-2, 0.1, 1.0, 10.0, 100.0]
    b_vals = [kc84_downstream_bfield_gauss(edot, r_s, s) for s in sigmas]
    assert all(b_vals[i] < b_vals[i + 1] for i in range(len(b_vals) - 1))

    # Check exact scaling with E_dot and r_s at sigma = 1.0.
    b_mid = kc84_downstream_bfield_gauss(edot, r_s, 1.0)
    assert math.isclose(
        kc84_downstream_bfield_gauss(4.0 * edot, r_s, 1.0),
        2.0 * b_mid,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        kc84_downstream_bfield_gauss(edot, 2.0 * r_s, 1.0),
        0.5 * b_mid,
        rel_tol=1.0e-12,
    )


def test_kc84_crab_downstream_bfield_order_of_magnitude() -> None:
    """Crab right behind the termination shock (r_s ~ 0.1 pc, sigma ~ 3e-3) gives B_2 ~ 64 uG."""
    edot = pulsar_spindown_luminosity_erg_s(CRAB_PERIOD_S, CRAB_PDOT)
    b2 = kc84_downstream_bfield_gauss(edot, 0.1 * PC_CM, 3.0e-3)
    assert 5.0e-5 < b2 < 8.0e-5


# ---------------------------------------------------------------------------
# Synchrotron cooling break frequency
# ---------------------------------------------------------------------------


def test_synchrotron_break_crab_infrared_benchmark() -> None:
    """Crab Nebula (B ~ 300 uG, age ~ 970 yr) has cooling break in the IR (~1e14 Hz)."""
    nu_b = pwn_synchrotron_break_hz(3.0e-4, CRAB_AGE_YR)
    assert 5.0e13 < nu_b < 2.0e14


def test_synchrotron_break_scaling_laws() -> None:
    """nu_b scales exactly as B^-3 * t^-2."""
    base = pwn_synchrotron_break_hz(1.0e-4, 1000.0)
    assert math.isclose(
        pwn_synchrotron_break_hz(2.0e-4, 1000.0),
        base / 8.0,
        rel_tol=1.0e-12,
    )
    assert math.isclose(
        pwn_synchrotron_break_hz(1.0e-4, 2000.0),
        base / 4.0,
        rel_tol=1.0e-12,
    )


# ---------------------------------------------------------------------------
# Dataclasses & pulsar_wind_nebula_summary
# ---------------------------------------------------------------------------


def test_summary_crab_self_consistency() -> None:
    """Summary reconstructs E_dot_0 consistently and matches all individual functions."""
    params = PulsarWindNebulaParams(
        period_s=CRAB_PERIOD_S,
        pdot=CRAB_PDOT,
        age_yr=CRAB_AGE_YR,
        tau_0_yr=CRAB_TAU_0_YR,
        e_sn_erg=1.0e51,
        m_ej_msun=4.6,
        p_neb_cgs=3.0e-9,
        rho_ism_cgs=PROTON_MASS_G,
        v_psr_kms=120.0,
        sigma=3.0e-3,
        braking_index=2.51,
    )
    summary = pulsar_wind_nebula_summary(params)
    assert isinstance(summary, PulsarWindNebulaSummary)

    # E_dot(age) from reconstructed E_dot_0 must match current E_dot.
    edot_check = spindown_luminosity_at_age_erg_s(
        summary.edot_0_erg_s,
        params.age_yr,
        params.tau_0_yr,
        braking_index=params.braking_index,
    )
    assert math.isclose(edot_check, summary.edot_erg_s, rel_tol=1.0e-12)
    assert summary.edot_0_erg_s > summary.edot_erg_s
    assert summary.free_expansion_radius_pc > summary.termination_shock_radius_pc > 0.0
    assert summary.bowshock_standoff_pc > 0.0
    assert summary.downstream_bfield_gauss > 0.0
    assert summary.synchrotron_break_hz > 0.0


def test_summary_sigma_zero_gives_infinite_synchrotron_break() -> None:
    """When sigma == 0, B_2 == 0 and synchrotron_break_hz is +inf."""
    params = PulsarWindNebulaParams(
        period_s=CRAB_PERIOD_S,
        pdot=CRAB_PDOT,
        age_yr=CRAB_AGE_YR,
        tau_0_yr=CRAB_TAU_0_YR,
        sigma=0.0,
    )
    summary = pulsar_wind_nebula_summary(params)
    assert summary.downstream_bfield_gauss == 0.0
    assert math.isinf(summary.synchrotron_break_hz) and summary.synchrotron_break_hz > 0


def test_dataclasses_are_frozen() -> None:
    """Both PulsarWindNebulaParams and PulsarWindNebulaSummary are immutable."""
    params = PulsarWindNebulaParams(
        period_s=VELA_PERIOD_S,
        pdot=VELA_PDOT,
        age_yr=VELA_AGE_YR,
        tau_0_yr=VELA_TAU_0_YR,
    )
    summary = pulsar_wind_nebula_summary(params)
    with pytest.raises(dataclasses.FrozenInstanceError):
        params.period_s = 0.1  # type: ignore[misc]
    with pytest.raises(dataclasses.FrozenInstanceError):
        summary.edot_erg_s = 0.0  # type: ignore[misc]


def test_summary_rejects_non_params() -> None:
    """pulsar_wind_nebula_summary rejects non-PulsarWindNebulaParams inputs."""
    with pytest.raises(TypeError):
        pulsar_wind_nebula_summary({"period_s": 0.033})  # type: ignore[arg-type]


# ---------------------------------------------------------------------------
# Input validation (NaN, Inf, non-positive, out-of-range, bool)
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf, -math.inf])
def test_spindown_luminosity_invalid_inputs(bad: float) -> None:
    with pytest.raises(ValueError):
        pulsar_spindown_luminosity_erg_s(bad, 1.0e-13)
    with pytest.raises(ValueError):
        pulsar_spindown_luminosity_erg_s(0.05, bad)
    with pytest.raises(ValueError):
        pulsar_spindown_luminosity_erg_s(0.05, 1.0e-13, moment_of_inertia_cgs=bad)


@pytest.mark.parametrize("bad_n", [1.0, 0.5, -2.0, math.nan, math.inf])
def test_characteristic_age_invalid_braking_index(bad_n: float) -> None:
    with pytest.raises(ValueError):
        pulsar_characteristic_age_yr(0.05, 1.0e-13, braking_index=bad_n)


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf])
def test_surface_bfield_invalid_inputs(bad: float) -> None:
    with pytest.raises(ValueError):
        pulsar_surface_bfield_gauss(bad, 1.0e-13)
    with pytest.raises(ValueError):
        pulsar_surface_bfield_gauss(0.05, bad)
    with pytest.raises(ValueError):
        pulsar_surface_bfield_gauss(0.05, 1.0e-13, radius_cm=bad)


@pytest.mark.parametrize("bad_age", [-1.0, math.nan, math.inf, -math.inf])
def test_spindown_at_age_invalid_age(bad_age: float) -> None:
    with pytest.raises(ValueError):
        spindown_luminosity_at_age_erg_s(1.0e39, bad_age, 500.0)


@pytest.mark.parametrize("bad_tau", [0.0, -10.0, math.nan, math.inf])
def test_spindown_at_age_invalid_tau0(bad_tau: float) -> None:
    with pytest.raises(ValueError):
        spindown_luminosity_at_age_erg_s(1.0e39, 100.0, bad_tau)


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf])
def test_free_expansion_invalid_inputs(bad: float) -> None:
    with pytest.raises(ValueError):
        pwn_free_expansion_radius_pc(bad, 1.0e51, 10.0, 1000.0)
    with pytest.raises(ValueError):
        pwn_free_expansion_radius_pc(1.0e39, bad, 10.0, 1000.0)
    with pytest.raises(ValueError):
        pwn_free_expansion_radius_pc(1.0e39, 1.0e51, bad, 1000.0)
    with pytest.raises(ValueError):
        pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 10.0, 1000.0, chevalier_coeff=bad)


def test_free_expansion_negative_age_raises() -> None:
    with pytest.raises(ValueError):
        pwn_free_expansion_radius_pc(1.0e39, 1.0e51, 10.0, -10.0)


@pytest.mark.parametrize("bad_omega", [0.0, -0.5, 1.01, math.nan, math.inf])
def test_termination_shock_invalid_filling_factor(bad_omega: float) -> None:
    with pytest.raises(ValueError):
        pwn_termination_shock_radius_pc(1.0e38, 1.0e-9, filling_factor=bad_omega)


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf])
def test_bowshock_invalid_inputs(bad: float) -> None:
    with pytest.raises(ValueError):
        pwn_bowshock_standoff_pc(bad, PROTON_MASS_G, 400.0)
    with pytest.raises(ValueError):
        pwn_bowshock_standoff_pc(1.0e37, bad, 400.0)
    with pytest.raises(ValueError):
        pwn_bowshock_standoff_pc(1.0e37, PROTON_MASS_G, bad)


@pytest.mark.parametrize("bad_sigma", [-1.0e-5, math.nan, math.inf, -math.inf])
def test_kc84_invalid_sigma(bad_sigma: float) -> None:
    with pytest.raises(ValueError):
        kc84_downstream_bfield_gauss(1.0e38, 1.0e17, bad_sigma)


@pytest.mark.parametrize("bad", [0.0, -1.0, math.nan, math.inf])
def test_synchrotron_break_invalid_inputs(bad: float) -> None:
    with pytest.raises(ValueError):
        pwn_synchrotron_break_hz(bad, 1000.0)
    with pytest.raises(ValueError):
        pwn_synchrotron_break_hz(1.0e-4, bad)


def test_bool_inputs_rejected() -> None:
    """Boolean values must raise TypeError rather than silently coercing to 1.0."""
    with pytest.raises(TypeError):
        pulsar_spindown_luminosity_erg_s(True, 1.0e-13)
    with pytest.raises(TypeError):
        kc84_downstream_bfield_gauss(1.0e38, 1.0e17, False)
    with pytest.raises(TypeError):
        pulsar_characteristic_age_yr(0.05, 1.0e-13, braking_index=True)


def test_params_post_init_validation() -> None:
    """PulsarWindNebulaParams validates all fields on construction."""
    with pytest.raises(ValueError):
        PulsarWindNebulaParams(
            period_s=CRAB_PERIOD_S,
            pdot=CRAB_PDOT,
            age_yr=0.0,
            tau_0_yr=CRAB_TAU_0_YR,
        )
    with pytest.raises(ValueError):
        PulsarWindNebulaParams(
            period_s=CRAB_PERIOD_S,
            pdot=CRAB_PDOT,
            age_yr=CRAB_AGE_YR,
            tau_0_yr=CRAB_TAU_0_YR,
            filling_factor=1.5,
        )
