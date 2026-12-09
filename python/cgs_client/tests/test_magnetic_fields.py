"""Unit tests for pure-Python astrophysical magnetic fields & MHD plasma diagnostics."""

from __future__ import annotations

from dataclasses import FrozenInstanceError
import math

import pytest

from cgs_client.magnetic_fields import (
    C_CM_S,
    DEFAULT_MU_H,
    E_CHARGE_ESU,
    G_CGS,
    GEV_ERG,
    HI_21CM_ZEEMAN_FACTOR_HZ_PER_UG,
    KB_ERG_K,
    KM_TO_CM,
    ME_G,
    MP_G,
    PC_CM,
    UG_TO_G,
    MagnetizedPlasmaState,
    MassToFluxDiagnosis,
    alfven_speed_kms,
    assess_mass_to_flux,
    critical_mass_to_flux_cgs,
    gyrofrequency_hz,
    larmor_radius_pc,
    magnetic_pressure_cgs,
    normalized_mass_to_flux_ratio,
    plasma_beta,
    summarize_magnetized_plasma,
    zeeman_splitting_hz,
)


def test_magnetic_pressure_cgs_reference_and_scaling() -> None:
    p_1ug = magnetic_pressure_cgs(1.0)
    expected = (UG_TO_G * UG_TO_G) / (8.0 * math.pi)
    assert p_1ug == pytest.approx(expected, rel=1e-15)
    assert p_1ug == pytest.approx(3.978_873_577_297_383e-14, rel=1e-12)

    # Exact P_B proportional to B^2 scaling.
    assert magnetic_pressure_cgs(2.0) == pytest.approx(4.0 * p_1ug, rel=1e-15)
    assert magnetic_pressure_cgs(10.0) == pytest.approx(100.0 * p_1ug, rel=1e-15)
    assert magnetic_pressure_cgs(0.5) == pytest.approx(0.25 * p_1ug, rel=1e-15)


def test_alfven_speed_kms_pure_hydrogen_benchmark_and_identity() -> None:
    # Benchmark: B = 1 uG, n_H = 1 cm^-3 pure hydrogen (rho = m_p) -> v_A ~ 2.18 km/s.
    v_a = alfven_speed_kms(1.0, MP_G)
    expected = UG_TO_G / math.sqrt(4.0 * math.pi * MP_G) / KM_TO_CM
    assert v_a == pytest.approx(expected, rel=1e-15)
    assert v_a == pytest.approx(2.181_203_4, rel=1e-5)

    # Exact v_A proportional to B * rho^(-1/2) scaling.
    assert alfven_speed_kms(3.0, MP_G) == pytest.approx(3.0 * v_a, rel=1e-15)
    assert alfven_speed_kms(1.0, 4.0 * MP_G) == pytest.approx(0.5 * v_a, rel=1e-15)
    assert alfven_speed_kms(2.0, 0.25 * MP_G) == pytest.approx(4.0 * v_a, rel=1e-15)

    # Exact MHD energy identity: P_B = 0.5 * rho * v_A^2.
    v_a_cm_s = v_a * KM_TO_CM
    assert 0.5 * MP_G * v_a_cm_s * v_a_cm_s == pytest.approx(
        magnetic_pressure_cgs(1.0),
        rel=1e-14,
    )


def test_plasma_beta_equipartition_regimes_and_scaling() -> None:
    b_ug = 5.0
    p_b = magnetic_pressure_cgs(b_ug)
    temp_k = 1.0e4
    n_eq = p_b / (KB_ERG_K * temp_k)

    # Exact thermal-magnetic equipartition: beta = 1.
    assert plasma_beta(n_eq, temp_k, b_ug) == pytest.approx(1.0, rel=1e-14)

    # Thermally dominated (beta > 1) and magnetically dominated (beta < 1).
    assert plasma_beta(10.0 * n_eq, temp_k, b_ug) == pytest.approx(10.0, rel=1e-14)
    assert plasma_beta(0.1 * n_eq, temp_k, b_ug) == pytest.approx(0.1, rel=1e-14)

    # Scaling: beta proportional to n * T * B^-2.
    assert plasma_beta(n_eq, 2.5 * temp_k, b_ug) == pytest.approx(2.5, rel=1e-14)
    assert plasma_beta(n_eq, temp_k, 2.0 * b_ug) == pytest.approx(0.25, rel=1e-14)


def test_critical_and_normalized_mass_to_flux_ratio() -> None:
    crit = critical_mass_to_flux_cgs()
    expected_crit = 1.0 / (2.0 * math.pi * math.sqrt(G_CGS))
    assert crit == pytest.approx(expected_crit, rel=1e-15)
    assert crit == pytest.approx(616.05, rel=1e-4)

    # Crutcher (2012) scaling: lambda ~ 3.80e-21 * N_H / B_uG for mu_H = 1.4.
    lam_unit = normalized_mass_to_flux_ratio(1.0e21, 1.0)
    expected_lam = 2.0 * math.pi * math.sqrt(G_CGS) * DEFAULT_MU_H * MP_G * 1.0e21 / UG_TO_G
    assert lam_unit == pytest.approx(expected_lam, rel=1e-15)
    assert lam_unit == pytest.approx(3.801, rel=1e-3)

    # Diffuse HI cloud (N_H = 1e20 cm^-2, B = 6 uG) -> magnetically subcritical (lambda < 1).
    assert normalized_mass_to_flux_ratio(1.0e20, 6.0) < 1.0

    # Dense molecular core (N_H = 5e22 cm^-2, B = 50 uG) -> magnetically supercritical (lambda > 1).
    assert normalized_mass_to_flux_ratio(5.0e22, 50.0) > 1.0

    # Linear in N_H and mu_h, inverse in B.
    assert normalized_mass_to_flux_ratio(2.0e21, 1.0) == pytest.approx(2.0 * lam_unit, rel=1e-15)
    assert normalized_mass_to_flux_ratio(1.0e21, 4.0) == pytest.approx(0.25 * lam_unit, rel=1e-15)
    assert normalized_mass_to_flux_ratio(1.0e21, 1.0, mu_h=2.8) == pytest.approx(
        2.0 * lam_unit,
        rel=1e-15,
    )


def test_zeeman_splitting_hz_signed_and_custom_factor() -> None:
    # Default H I 21-cm Zeeman factor Z = 2.8 Hz / uG.
    assert zeeman_splitting_hz(1.0) == pytest.approx(HI_21CM_ZEEMAN_FACTOR_HZ_PER_UG, rel=1e-15)
    assert zeeman_splitting_hz(10.0) == pytest.approx(28.0, rel=1e-15)
    assert zeeman_splitting_hz(-10.0) == pytest.approx(-28.0, rel=1e-15)
    assert zeeman_splitting_hz(0.0) == 0.0

    # Odd symmetry under field reversal.
    assert zeeman_splitting_hz(-4.5) == pytest.approx(-zeeman_splitting_hz(4.5), rel=1e-15)

    # Custom species: OH 1665 MHz (Z = 3.27 Hz / uG).
    assert zeeman_splitting_hz(5.0, z_factor_hz_per_ug=3.27) == pytest.approx(16.35, rel=1e-15)


def test_gyrofrequency_hz_electron_proton_and_relativistic() -> None:
    # Electron benchmark: B = 1 uG, gamma = 1 -> nu_g,e ~ 2.799 Hz.
    nu_e = gyrofrequency_hz(1.0)
    expected_e = (E_CHARGE_ESU * UG_TO_G) / (2.0 * math.pi * ME_G * C_CM_S)
    assert nu_e == pytest.approx(expected_e, rel=1e-15)
    assert nu_e == pytest.approx(2.799_249, rel=1e-5)

    # Proton gyrofrequency is smaller by exactly m_e / m_p.
    nu_p = gyrofrequency_hz(1.0, particle="proton")
    assert nu_p / nu_e == pytest.approx(ME_G / MP_G, rel=1e-15)
    assert nu_p == pytest.approx(1.524_51e-3, rel=1e-4)

    # Linear in B and inverse in lorentz_gamma.
    assert gyrofrequency_hz(5.0, particle="electron") == pytest.approx(5.0 * nu_e, rel=1e-15)
    assert gyrofrequency_hz(1.0, particle="electron", lorentz_gamma=10.0) == pytest.approx(
        0.1 * nu_e,
        rel=1e-15,
    )


def test_larmor_radius_pc_1gev_proton_scaling_and_gyro_identity() -> None:
    # Benchmark: 1 GeV proton (Z = 1) in B = 1 uG -> r_L ~ 1.08e-6 pc.
    r_l = larmor_radius_pc(1.0, 1.0)
    expected_pc = (GEV_ERG / (E_CHARGE_ESU * UG_TO_G)) / PC_CM
    assert r_l == pytest.approx(expected_pc, rel=1e-15)
    assert r_l == pytest.approx(1.081_007_6e-6, rel=1e-5)

    # Exact r_L proportional to E / (Z * B) scaling.
    assert larmor_radius_pc(10.0, 1.0) == pytest.approx(10.0 * r_l, rel=1e-15)
    assert larmor_radius_pc(1.0, 4.0) == pytest.approx(0.25 * r_l, rel=1e-15)
    assert larmor_radius_pc(1.0, 1.0, charge_z=26.0) == pytest.approx(r_l / 26.0, rel=1e-15)

    # Exact relativistic identity: 2 * pi * r_L * nu_g = c when E = gamma * m * c^2 (Z = 1).
    gamma = 1.0e4
    b_ug = 3.0
    energy_gev = (gamma * MP_G * C_CM_S * C_CM_S) / GEV_ERG
    r_l_cm = larmor_radius_pc(energy_gev, b_ug) * PC_CM
    nu_g = gyrofrequency_hz(b_ug, particle="proton", lorentz_gamma=gamma)
    assert 2.0 * math.pi * r_l_cm * nu_g == pytest.approx(C_CM_S, rel=1e-14)


def test_frozen_dataclasses_and_summary_helpers() -> None:
    state = summarize_magnetized_plasma(
        n_total_cm3=1.0,
        temp_k=100.0,
        rho_g_cm3=MP_G,
        b_ug=5.0,
    )
    assert isinstance(state, MagnetizedPlasmaState)
    assert state.b_ug == 5.0
    assert state.magnetic_pressure_cgs == pytest.approx(magnetic_pressure_cgs(5.0), rel=1e-15)
    assert state.thermal_pressure_cgs == pytest.approx(1.0 * KB_ERG_K * 100.0, rel=1e-15)
    assert state.plasma_beta == pytest.approx(plasma_beta(1.0, 100.0, 5.0), rel=1e-15)
    assert state.alfven_speed_kms == pytest.approx(alfven_speed_kms(5.0, MP_G), rel=1e-15)
    assert state.electron_gyrofrequency_hz == pytest.approx(
        gyrofrequency_hz(5.0, particle="electron"),
        rel=1e-15,
    )
    assert state.proton_gyrofrequency_hz == pytest.approx(
        gyrofrequency_hz(5.0, particle="proton"),
        rel=1e-15,
    )
    assert state.is_magnetically_dominated is True

    with pytest.raises(FrozenInstanceError):
        state.b_ug = 10.0  # type: ignore[misc]

    diag_sub = assess_mass_to_flux(1.0e20, 6.0)
    assert isinstance(diag_sub, MassToFluxDiagnosis)
    assert diag_sub.is_supercritical is False
    assert diag_sub.normalized_ratio == pytest.approx(
        diag_sub.mass_to_flux_cgs / diag_sub.critical_mass_to_flux_cgs,
        rel=1e-15,
    )

    diag_sup = assess_mass_to_flux(5.0e22, 50.0)
    assert diag_sup.is_supercritical is True

    with pytest.raises(FrozenInstanceError):
        diag_sup.is_supercritical = False  # type: ignore[misc]


@pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), float("-inf"), True, False])
def test_strict_positive_validation_rejects_invalid_inputs(bad: object) -> None:
    with pytest.raises(ValueError):
        magnetic_pressure_cgs(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        alfven_speed_kms(bad, MP_G)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        alfven_speed_kms(1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        plasma_beta(bad, 100.0, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        plasma_beta(1.0, bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        plasma_beta(1.0, 100.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        normalized_mass_to_flux_ratio(bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        normalized_mass_to_flux_ratio(1.0e21, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        normalized_mass_to_flux_ratio(1.0e21, 1.0, mu_h=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        zeeman_splitting_hz(1.0, z_factor_hz_per_ug=bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        gyrofrequency_hz(bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        larmor_radius_pc(bad, 1.0)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        larmor_radius_pc(1.0, bad)  # type: ignore[arg-type]
    with pytest.raises(ValueError):
        larmor_radius_pc(1.0, 1.0, charge_z=bad)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_signed", [float("nan"), float("inf"), float("-inf"), True, False, "1"])
def test_zeeman_signed_validation(bad_signed: object) -> None:
    with pytest.raises(ValueError):
        zeeman_splitting_hz(bad_signed)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_gamma", [0.0, 0.999999, -2.0, float("nan"), float("inf"), True, False])
def test_gyrofrequency_lorentz_gamma_validation(bad_gamma: object) -> None:
    with pytest.raises(ValueError):
        gyrofrequency_hz(1.0, lorentz_gamma=bad_gamma)  # type: ignore[arg-type]


@pytest.mark.parametrize("bad_particle", ["neutron", "positron", "ELECTRON", "", None, 42])
def test_gyrofrequency_particle_validation(bad_particle: object) -> None:
    with pytest.raises(ValueError, match="particle"):
        gyrofrequency_hz(1.0, particle=bad_particle)  # type: ignore[arg-type]


def test_underflow_and_overflow_guards() -> None:
    with pytest.raises(ValueError):
        magnetic_pressure_cgs(1.0e-200)
    with pytest.raises(ValueError):
        plasma_beta(1.0, 100.0, 1.0e-200)
    with pytest.raises(ValueError):
        magnetic_pressure_cgs(1.0e200)
