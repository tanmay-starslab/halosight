"""Unit tests for pure-Python cosmic-ray and MHD CGM plasma physics."""

from __future__ import annotations

import math

import pytest

from cgs_client.cosmic_rays import (
    AU_CM,
    C_CM_S,
    E_CHARGE_ESU,
    GAMMA_CR_DEFAULT,
    GEV_ERG,
    HADRONIC_LOSS_TIME_REF_GYR,
    KM_TO_CM,
    KPC_CM,
    UG_TO_G,
    alfven_speed_kms,
    cosmic_ray_pressure_cgs,
    cr_streaming_heating_rate_erg_cm3_s,
    hadronic_loss_time_gyr,
    larmor_gyroradius_cm,
    magnetic_pressure_cgs,
    plasma_beta,
)


def test_magnetic_pressure_cgs_reference_and_quadratic_scaling() -> None:
    p_1ug = magnetic_pressure_cgs(1.0)
    expected_1ug = (UG_TO_G * UG_TO_G) / (8.0 * math.pi)
    assert p_1ug == pytest.approx(expected_1ug, rel=1e-15)
    assert p_1ug == pytest.approx(3.978_873_577_297_383e-14, rel=1e-12)

    # Exact P_B proportional to B^2 scaling.
    assert magnetic_pressure_cgs(2.0) == pytest.approx(4.0 * p_1ug, rel=1e-15)
    assert magnetic_pressure_cgs(10.0) == pytest.approx(100.0 * p_1ug, rel=1e-15)
    assert magnetic_pressure_cgs(0.5) == pytest.approx(0.25 * p_1ug, rel=1e-15)

    # Zero magnetic field produces exact zero magnetic pressure.
    assert magnetic_pressure_cgs(0.0) == 0.0


def test_alfven_speed_kms_reference_scaling_and_energy_identity() -> None:
    # Typical CGM: B = 1 uG, n_H = 1e-4 cm^-3 -> rho ~ 1.67262192369e-28 g cm^-3.
    b_ug = 1.0
    rho = 1.672_621_923_69e-28
    v_a = alfven_speed_kms(b_ug, rho)
    expected = (b_ug * UG_TO_G) / math.sqrt(4.0 * math.pi * rho) / KM_TO_CM
    assert v_a == pytest.approx(expected, rel=1e-15)
    assert 218.0 < v_a < 218.5

    # Exact v_A proportional to B * rho^(-1/2) scaling.
    assert alfven_speed_kms(3.0 * b_ug, rho) == pytest.approx(3.0 * v_a, rel=1e-15)
    assert alfven_speed_kms(b_ug, 4.0 * rho) == pytest.approx(0.5 * v_a, rel=1e-15)
    assert alfven_speed_kms(2.0 * b_ug, 0.25 * rho) == pytest.approx(4.0 * v_a, rel=1e-15)

    # Exact MHD identity: P_B = 0.5 * rho * v_A^2.
    v_a_cm_s = v_a * KM_TO_CM
    assert 0.5 * rho * v_a_cm_s * v_a_cm_s == pytest.approx(magnetic_pressure_cgs(b_ug), rel=1e-14)

    # Zero field yields exact zero Alfvén speed.
    assert alfven_speed_kms(0.0, rho) == 0.0


@pytest.mark.parametrize("b_ug", [0.1, 1.0, 5.0, 25.0])
def test_plasma_beta_equipartition_and_scaling(b_ug: float) -> None:
    p_b = magnetic_pressure_cgs(b_ug)

    # Exact thermal-magnetic equipartition: beta = 1.
    assert plasma_beta(p_b, b_ug) == pytest.approx(1.0, rel=1e-15)

    # Thermally dominated (beta > 1) and magnetically dominated (beta < 1).
    assert plasma_beta(10.0 * p_b, b_ug) == pytest.approx(10.0, rel=1e-15)
    assert plasma_beta(0.1 * p_b, b_ug) == pytest.approx(0.1, rel=1e-15)

    # Inverse-square scaling with magnetic field strength: beta proportional to B^-2.
    assert plasma_beta(p_b, 2.0 * b_ug) == pytest.approx(0.25, rel=1e-15)

    # Zero thermal pressure gives beta = 0.
    assert plasma_beta(0.0, b_ug) == 0.0


def test_plasma_beta_underflowing_magnetic_field_guard() -> None:
    # Extremely tiny subnormal B underflows B^2 to 0.0 in float64 and must raise ValueError.
    with pytest.raises(ValueError, match="b_ug"):
        plasma_beta(1.0e-14, 1.0e-200)


def test_cosmic_ray_pressure_cgs_default_and_custom_gamma() -> None:
    e_cr = 3.0e-13  # erg cm^-3

    # Default ultrarelativistic gamma_cr = 4/3 -> P_cr = (1/3) * e_cr.
    p_cr = cosmic_ray_pressure_cgs(e_cr)
    assert p_cr == pytest.approx((GAMMA_CR_DEFAULT - 1.0) * e_cr, rel=1e-15)
    assert p_cr == pytest.approx(1.0e-13, rel=1e-15)

    # Custom adiabatic index (e.g., non-relativistic monatomic gas gamma = 5/3).
    assert cosmic_ray_pressure_cgs(e_cr, gamma_cr=5.0 / 3.0) == pytest.approx(2.0e-13, rel=1e-15)

    # Linearity in energy density and exact zero.
    assert cosmic_ray_pressure_cgs(2.5 * e_cr) == pytest.approx(2.5 * p_cr, rel=1e-15)
    assert cosmic_ray_pressure_cgs(0.0) == 0.0


def test_larmor_gyroradius_cm_1gev_proton_and_scaling() -> None:
    # Exact 1 GeV proton (Z = 1) in 1 uG magnetic field:
    # r_L = E / (e B) = 1e23 / c ~ 3.33564095e12 cm ~ 0.222974 AU.
    r_l = larmor_gyroradius_cm(1.0, 1.0)
    expected_from_constants = GEV_ERG / (E_CHARGE_ESU * UG_TO_G)
    expected_exact = 1.0e23 / C_CM_S
    assert r_l == pytest.approx(expected_from_constants, rel=1e-15)
    assert r_l == pytest.approx(expected_exact, rel=1e-14)
    assert r_l == pytest.approx(3.335_640_951_981_520_5e12, rel=1e-12)
    assert (r_l / AU_CM) == pytest.approx(0.222_973_824_1, rel=1e-6)

    # Exact r_L proportional to E / (Z * B) scaling.
    assert larmor_gyroradius_cm(10.0, 1.0) == pytest.approx(10.0 * r_l, rel=1e-15)
    assert larmor_gyroradius_cm(1.0, 5.0) == pytest.approx(r_l / 5.0, rel=1e-15)
    assert larmor_gyroradius_cm(1.0, 1.0, charge_z=26) == pytest.approx(r_l / 26.0, rel=1e-15)
    assert larmor_gyroradius_cm(100.0, 2.0, charge_z=2) == pytest.approx(25.0 * r_l, rel=1e-15)


def test_hadronic_loss_time_gyr_reference_and_inverse_density_scaling() -> None:
    # Reference ISM density n_H = 1 cm^-3 -> t_had = 0.05 Gyr (50 Myr).
    t_ref = hadronic_loss_time_gyr(1.0)
    assert t_ref == pytest.approx(HADRONIC_LOSS_TIME_REF_GYR, rel=1e-15)
    assert t_ref == pytest.approx(0.05, rel=1e-15)

    # Diffuse CGM n_H = 1e-3 cm^-3 -> t_had = 50 Gyr (exceeds Hubble time).
    assert hadronic_loss_time_gyr(1.0e-3) == pytest.approx(50.0, rel=1e-15)

    # Exact inverse-density scaling: t_had proportional to n_H^-1.
    for factor in (0.1, 2.0, 10.0, 100.0):
        assert hadronic_loss_time_gyr(factor) == pytest.approx(t_ref / factor, rel=1e-15)


def test_cr_streaming_heating_rate_scaling_and_sign_invariance() -> None:
    v_a_kms = 100.0
    grad_p_kpc = -1.0e-14  # erg cm^-3 kpc^-1 (radially declining halo profile)

    h_neg = cr_streaming_heating_rate_erg_cm3_s(v_a_kms, grad_p_kpc)
    h_pos = cr_streaming_heating_rate_erg_cm3_s(v_a_kms, -grad_p_kpc)

    expected = (v_a_kms * KM_TO_CM) * (abs(grad_p_kpc) / KPC_CM)
    assert h_neg == pytest.approx(expected, rel=1e-15)
    assert h_pos == h_neg
    assert h_neg > 0.0

    # Exact bilinearity in v_A and |grad P_cr|.
    assert cr_streaming_heating_rate_erg_cm3_s(2.0 * v_a_kms, grad_p_kpc) == pytest.approx(2.0 * h_neg, rel=1e-15)
    assert cr_streaming_heating_rate_erg_cm3_s(v_a_kms, 3.0 * grad_p_kpc) == pytest.approx(3.0 * h_neg, rel=1e-15)

    # Zero inputs return exact +0.0.
    for args in ((0.0, grad_p_kpc), (v_a_kms, 0.0), (0.0, 0.0)):
        val = cr_streaming_heating_rate_erg_cm3_s(*args)
        assert val == 0.0
        assert math.copysign(1.0, val) == 1.0


def test_integer_inputs_accepted() -> None:
    assert magnetic_pressure_cgs(2) == pytest.approx(magnetic_pressure_cgs(2.0), rel=1e-15)
    assert alfven_speed_kms(2, 1) == pytest.approx(alfven_speed_kms(2.0, 1.0), rel=1e-15)
    assert plasma_beta(1, 2) == pytest.approx(plasma_beta(1.0, 2.0), rel=1e-15)
    assert cosmic_ray_pressure_cgs(3, gamma_cr=2) == pytest.approx(3.0, rel=1e-15)
    assert larmor_gyroradius_cm(1, 1, charge_z=1) == pytest.approx(larmor_gyroradius_cm(1.0, 1.0), rel=1e-15)
    assert hadronic_loss_time_gyr(1) == pytest.approx(0.05, rel=1e-15)
    assert cr_streaming_heating_rate_erg_cm3_s(100, -1) == pytest.approx(
        cr_streaming_heating_rate_erg_cm3_s(100.0, -1.0), rel=1e-15
    )


def test_non_finite_domain_and_boolean_input_guards() -> None:
    non_finite = (float("nan"), float("inf"), float("-inf"))

    # magnetic_pressure_cgs: b_ug >= 0
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="b_ug"):
            magnetic_pressure_cgs(bad)

    # alfven_speed_kms: b_ug >= 0, rho_g_cm3 > 0
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="b_ug"):
            alfven_speed_kms(bad, 1.0e-27)
    for bad_pos in (0.0, -1.0e-27, *non_finite):
        with pytest.raises(ValueError, match="rho_g_cm3"):
            alfven_speed_kms(1.0, bad_pos)

    # plasma_beta: thermal_pressure_cgs >= 0, b_ug > 0
    for bad in (-1.0e-14, *non_finite):
        with pytest.raises(ValueError, match="thermal_pressure_cgs"):
            plasma_beta(bad, 1.0)
    for bad_pos in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="b_ug"):
            plasma_beta(1.0e-14, bad_pos)

    # cosmic_ray_pressure_cgs: e_cr_erg_cm3 >= 0, gamma_cr > 1
    for bad in (-1.0e-14, *non_finite):
        with pytest.raises(ValueError, match="e_cr_erg_cm3"):
            cosmic_ray_pressure_cgs(bad)
    for bad_gamma in (1.0, 0.5, 0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="gamma_cr"):
            cosmic_ray_pressure_cgs(1.0e-14, gamma_cr=bad_gamma)

    # larmor_gyroradius_cm: energy_gev > 0, b_ug > 0, charge_z positive int
    for bad_pos in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="energy_gev"):
            larmor_gyroradius_cm(bad_pos, 1.0)
        with pytest.raises(ValueError, match="b_ug"):
            larmor_gyroradius_cm(1.0, bad_pos)
    for bad_z in (0, -1, -26):
        with pytest.raises(ValueError, match="charge_z"):
            larmor_gyroradius_cm(1.0, 1.0, charge_z=bad_z)
    for bad_z_type in (1.0, 1.5, True, False, "1", None, 1 + 0j):
        with pytest.raises(ValueError, match="charge_z"):
            larmor_gyroradius_cm(1.0, 1.0, charge_z=bad_z_type)  # type: ignore[arg-type]

    # hadronic_loss_time_gyr: n_h_cm3 > 0
    for bad_pos in (0.0, -1.0, *non_finite):
        with pytest.raises(ValueError, match="n_h_cm3"):
            hadronic_loss_time_gyr(bad_pos)

    # cr_streaming_heating_rate_erg_cm3_s: v_alfven_kms >= 0, grad_p_cr_cgs_per_kpc finite
    for bad in (-1.0, *non_finite):
        with pytest.raises(ValueError, match="v_alfven_kms"):
            cr_streaming_heating_rate_erg_cm3_s(bad, 1.0e-14)
    for bad_nf in non_finite:
        with pytest.raises(ValueError, match="grad_p_cr_cgs_per_kpc"):
            cr_streaming_heating_rate_erg_cm3_s(100.0, bad_nf)

    # Boolean and non-real type rejection across all functions.
    for bad_type in (True, False, "1.0", None, 1 + 2j):
        with pytest.raises(ValueError, match="b_ug"):
            magnetic_pressure_cgs(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="b_ug"):
            alfven_speed_kms(bad_type, 1.0e-27)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="rho_g_cm3"):
            alfven_speed_kms(1.0, bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="thermal_pressure_cgs"):
            plasma_beta(bad_type, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="b_ug"):
            plasma_beta(1.0e-14, bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="e_cr_erg_cm3"):
            cosmic_ray_pressure_cgs(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="gamma_cr"):
            cosmic_ray_pressure_cgs(1.0e-14, gamma_cr=bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="energy_gev"):
            larmor_gyroradius_cm(bad_type, 1.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="b_ug"):
            larmor_gyroradius_cm(1.0, bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="n_h_cm3"):
            hadronic_loss_time_gyr(bad_type)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="v_alfven_kms"):
            cr_streaming_heating_rate_erg_cm3_s(bad_type, 1.0e-14)  # type: ignore[arg-type]
        with pytest.raises(ValueError, match="grad_p_cr_cgs_per_kpc"):
            cr_streaming_heating_rate_erg_cm3_s(100.0, bad_type)  # type: ignore[arg-type]
