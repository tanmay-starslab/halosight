"""Unit tests for cgs_client.cmb_cosmology."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client import cmb_cosmology as cmb
from cgs_client.cmb_cosmology import (
    A_RAD_ERG_CM3_K4,
    C_CM_S,
    DEFAULT_H,
    DEFAULT_N_EFF,
    DEFAULT_OMEGA_B_H2,
    DEFAULT_OMEGA_M_H2,
    DEFAULT_T_CMB_K,
    DEFAULT_Y_HE,
    H100_S_INV,
    KB_ERG_K,
    M_PROTON_G,
    RHO_CRIT_H2_G_CM3,
    SIGMA_SB_ERG_CM2_S_K4,
    SIGMA_T_CM2,
    ZETA_3,
    acoustic_peak_multipole,
    cmb_energy_density_erg_cm3,
    cmb_photon_number_density_cm3,
    cmb_temperature_k,
    matter_radiation_equality_z,
    reionization_optical_depth_thomson,
)

# ---------------------------------------------------------------------------
# Constants & module exports
# ---------------------------------------------------------------------------


def test_public_exports_complete() -> None:
    for name in cmb.__all__:
        assert hasattr(cmb, name), f"missing export {name}"


def test_radiation_constant_matches_stefan_boltzmann() -> None:
    assert A_RAD_ERG_CM3_K4 == pytest.approx(4.0 * SIGMA_SB_ERG_CM2_S_K4 / C_CM_S, rel=1e-15)
    assert SIGMA_SB_ERG_CM2_S_K4 == pytest.approx(5.670_374_419e-5, rel=1e-9)
    assert A_RAD_ERG_CM3_K4 == pytest.approx(7.565_733_250e-15, rel=1e-9)


# ---------------------------------------------------------------------------
# cmb_temperature_k
# ---------------------------------------------------------------------------


def test_cmb_temperature_present_day_and_scaling() -> None:
    assert cmb_temperature_k(0.0) == pytest.approx(2.7255, rel=1e-15)
    assert cmb_temperature_k(0) == pytest.approx(2.7255, rel=1e-15)

    for z in (0.5, 1.0, 6.0, 10.0, 1089.8):
        assert cmb_temperature_k(z) == pytest.approx(DEFAULT_T_CMB_K * (1.0 + z), rel=1e-14)

    # Ratio test: T(z2) / T(z1) == (1 + z2) / (1 + z1)
    assert cmb_temperature_k(9.0) / cmb_temperature_k(4.0) == pytest.approx(2.0, rel=1e-14)
    # Custom T0
    assert cmb_temperature_k(3.0, t0_k=2.73) == pytest.approx(2.73 * 4.0, rel=1e-14)


# ---------------------------------------------------------------------------
# cmb_energy_density_erg_cm3
# ---------------------------------------------------------------------------


def test_cmb_energy_density_present_day_and_z_scaling() -> None:
    u0 = cmb_energy_density_erg_cm3(0.0)
    # Standard benchmark: ~4.175e-13 erg cm^-3 (~0.2606 eV cm^-3)
    assert u0 == pytest.approx(4.174_800_9e-13, rel=1e-6)

    for z in (0.25, 1.0, 3.0, 10.0, 1100.0):
        uz = cmb_energy_density_erg_cm3(z)
        assert uz / u0 == pytest.approx(math.pow(1.0 + z, 4.0), rel=1e-13)

    # Scaling with T0^4
    u_custom = cmb_energy_density_erg_cm3(0.0, t0_k=2.0 * DEFAULT_T_CMB_K)
    assert u_custom / u0 == pytest.approx(16.0, rel=1e-13)


# ---------------------------------------------------------------------------
# cmb_photon_number_density_cm3
# ---------------------------------------------------------------------------


def test_cmb_photon_number_density_present_day_and_identities() -> None:
    n0 = cmb_photon_number_density_cm3(0.0)
    # Standard textbook benchmark: n_gamma(0) ~= 410.7 cm^-3
    assert n0 == pytest.approx(410.7268, rel=1e-4)

    for z in (0.5, 2.0, 9.0, 100.0):
        nz = cmb_photon_number_density_cm3(z)
        assert nz / n0 == pytest.approx(math.pow(1.0 + z, 3.0), rel=1e-13)

        # Exact Planck blackbody mean photon energy identity:
        # <E_gamma> = u_CMB / n_gamma = (pi^4 / (30 * zeta(3))) * k_B * T_CMB
        mean_e_erg = cmb_energy_density_erg_cm3(z) / nz
        expected_mean_e_erg = (math.pow(math.pi, 4.0) / (30.0 * ZETA_3)) * KB_ERG_K * cmb_temperature_k(z)
        assert mean_e_erg == pytest.approx(expected_mean_e_erg, rel=1e-13)


# ---------------------------------------------------------------------------
# matter_radiation_equality_z
# ---------------------------------------------------------------------------


def test_matter_radiation_equality_planck18_and_scalings() -> None:
    z_eq = matter_radiation_equality_z()
    # Planck 2018 benchmark: z_eq ~= 3400
    assert 3380.0 < z_eq < 3425.0
    assert z_eq == pytest.approx(3402.68, rel=1e-3)

    # 1 + z_eq is linear in omega_m_h2
    z_eq_double_m = matter_radiation_equality_z(omega_m_h2=2.0 * DEFAULT_OMEGA_M_H2)
    assert (1.0 + z_eq_double_m) / (1.0 + z_eq) == pytest.approx(2.0, rel=1e-13)

    # 1 + z_eq scales as T0^-4
    z_eq_double_t = matter_radiation_equality_z(t0_k=2.0 * DEFAULT_T_CMB_K)
    assert (1.0 + z_eq_double_t) / (1.0 + z_eq) == pytest.approx(1.0 / 16.0, rel=1e-13)

    # Photons-only (n_eff = 0) vs Standard Model n_eff = 3.046
    z_eq_photons = matter_radiation_equality_z(n_eff=0.0)
    nu_factor = 1.0 + DEFAULT_N_EFF * (7.0 / 8.0) * math.pow(4.0 / 11.0, 4.0 / 3.0)
    assert (1.0 + z_eq_photons) / (1.0 + z_eq) == pytest.approx(nu_factor, rel=1e-13)

    # Higher N_eff lowers z_eq monotonically
    assert matter_radiation_equality_z(n_eff=4.0) < z_eq < matter_radiation_equality_z(n_eff=2.0)


# ---------------------------------------------------------------------------
# reionization_optical_depth_thomson
# ---------------------------------------------------------------------------


def test_reionization_optical_depth_planck18_benchmark() -> None:
    tau = reionization_optical_depth_thomson(7.7)
    # Planck 2018: z_re ~= 7.7 => tau_e ~= 0.054 (0.0534 for instantaneous He II)
    assert tau == pytest.approx(0.054, abs=0.0015)
    assert reionization_optical_depth_thomson(0.0) == 0.0


def test_reionization_optical_depth_matches_closed_form_antiderivative() -> None:
    # Closed-form antiderivative of (1+z)^2 / sqrt(Om*(1+z)^3 + Ol):
    # I(z_re) = (2 / (3 * Om)) * (sqrt(Om*(1+z_re)^3 + Ol) - 1)
    om = DEFAULT_OMEGA_M_H2 / (DEFAULT_H * DEFAULT_H)
    ol = 1.0 - om
    rho_b0 = DEFAULT_OMEGA_B_H2 * RHO_CRIT_H2_G_CM3
    n_e0 = (1.0 - 0.75 * DEFAULT_Y_HE) * (rho_b0 / M_PROTON_G)
    prefactor = (C_CM_S * SIGMA_T_CM2 * n_e0) / (DEFAULT_H * H100_S_INV)

    for z_re, tol in ((0.5, 1e-13), (3.0, 1e-12), (7.7, 1e-9), (15.0, 1e-7), (30.0, 1e-6)):
        exact_integral = (2.0 / (3.0 * om)) * (math.sqrt(om * math.pow(1.0 + z_re, 3.0) + ol) - 1.0)
        expected_tau = prefactor * exact_integral
        assert reionization_optical_depth_thomson(z_re) == pytest.approx(expected_tau, rel=tol)


def test_reionization_optical_depth_helium_and_scaling() -> None:
    tau_once = reionization_optical_depth_thomson(7.7, he_reionized_once=True)
    tau_twice = reionization_optical_depth_thomson(7.7, he_reionized_once=False)
    expected_ratio = (1.0 - 0.5 * DEFAULT_Y_HE) / (1.0 - 0.75 * DEFAULT_Y_HE)
    assert tau_twice / tau_once == pytest.approx(expected_ratio, rel=1e-14)
    assert tau_twice > tau_once

    # With Y_He = 0 (pure hydrogen), He ionization state has no effect
    tau_h_once = reionization_optical_depth_thomson(7.7, y_he=0.0, he_reionized_once=True)
    tau_h_twice = reionization_optical_depth_thomson(7.7, y_he=0.0, he_reionized_once=False)
    assert tau_h_once == pytest.approx(tau_h_twice, rel=1e-15)

    # Linear in omega_b_h2
    tau_double_b = reionization_optical_depth_thomson(7.7, omega_b_h2=2.0 * DEFAULT_OMEGA_B_H2)
    assert tau_double_b / tau_once == pytest.approx(2.0, rel=1e-14)

    # Monotonically increasing with z_re
    assert reionization_optical_depth_thomson(5.0) < tau_once < reionization_optical_depth_thomson(10.0)


# ---------------------------------------------------------------------------
# acoustic_peak_multipole
# ---------------------------------------------------------------------------


def test_acoustic_peak_multipole_planck18_and_scaling() -> None:
    # Planck 2018: r_s(z_*) ~= 144.57 Mpc, D_M(z_*) ~= 13887.5 Mpc => l_A ~= 301.8
    ell_a = acoustic_peak_multipole(144.57, 13887.5)
    assert ell_a == pytest.approx(302.0, rel=1e-2)
    assert ell_a == pytest.approx(math.pi * 13887.5 / 144.57, rel=1e-14)

    # Scaling checks
    assert acoustic_peak_multipole(100.0, 2000.0) == pytest.approx(2.0 * acoustic_peak_multipole(100.0, 1000.0))
    assert acoustic_peak_multipole(200.0, 1000.0) == pytest.approx(0.5 * acoustic_peak_multipole(100.0, 1000.0))


# ---------------------------------------------------------------------------
# Validation & domain guards
# ---------------------------------------------------------------------------


@pytest.mark.parametrize("bad", [True, False, math.nan, math.inf, -math.inf, "1.0", None, [1.0]])
def test_rejects_bool_non_finite_and_non_numeric(bad: Any) -> None:
    with pytest.raises(ValueError):
        cmb_temperature_k(bad)
    with pytest.raises(ValueError):
        cmb_temperature_k(0.0, t0_k=bad)
    with pytest.raises(ValueError):
        cmb_energy_density_erg_cm3(bad)
    with pytest.raises(ValueError):
        cmb_energy_density_erg_cm3(0.0, t0_k=bad)
    with pytest.raises(ValueError):
        cmb_photon_number_density_cm3(bad)
    with pytest.raises(ValueError):
        cmb_photon_number_density_cm3(0.0, t0_k=bad)
    with pytest.raises(ValueError):
        matter_radiation_equality_z(omega_m_h2=bad)
    with pytest.raises(ValueError):
        matter_radiation_equality_z(t0_k=bad)
    with pytest.raises(ValueError):
        matter_radiation_equality_z(n_eff=bad)
    with pytest.raises(ValueError):
        reionization_optical_depth_thomson(bad)
    with pytest.raises(ValueError):
        reionization_optical_depth_thomson(7.7, omega_b_h2=bad)
    with pytest.raises(ValueError):
        reionization_optical_depth_thomson(7.7, omega_m_h2=bad)
    with pytest.raises(ValueError):
        reionization_optical_depth_thomson(7.7, y_he=bad)
    with pytest.raises(ValueError):
        reionization_optical_depth_thomson(7.7, h=bad)
    with pytest.raises(ValueError):
        acoustic_peak_multipole(bad, 1000.0)
    with pytest.raises(ValueError):
        acoustic_peak_multipole(100.0, bad)


def test_sign_and_domain_guards() -> None:
    # Negative redshifts
    with pytest.raises(ValueError, match="non-negative"):
        cmb_temperature_k(-0.01)
    with pytest.raises(ValueError, match="non-negative"):
        cmb_energy_density_erg_cm3(-1.0)
    with pytest.raises(ValueError, match="non-negative"):
        cmb_photon_number_density_cm3(-1e-6)
    with pytest.raises(ValueError, match="non-negative"):
        reionization_optical_depth_thomson(-0.1)

    # Non-positive temperatures
    for bad_t0 in (0.0, -2.7255):
        with pytest.raises(ValueError, match="strictly positive"):
            cmb_temperature_k(0.0, t0_k=bad_t0)
        with pytest.raises(ValueError, match="strictly positive"):
            cmb_energy_density_erg_cm3(0.0, t0_k=bad_t0)
        with pytest.raises(ValueError, match="strictly positive"):
            cmb_photon_number_density_cm3(0.0, t0_k=bad_t0)
        with pytest.raises(ValueError, match="strictly positive"):
            matter_radiation_equality_z(t0_k=bad_t0)

    # Matter-radiation equality domain guards
    with pytest.raises(ValueError, match="strictly positive"):
        matter_radiation_equality_z(omega_m_h2=0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        matter_radiation_equality_z(omega_m_h2=-0.1)
    with pytest.raises(ValueError, match="non-negative"):
        matter_radiation_equality_z(n_eff=-0.01)

    # Reionization optical depth domain guards
    with pytest.raises(ValueError, match="strictly positive"):
        reionization_optical_depth_thomson(7.7, omega_b_h2=0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        reionization_optical_depth_thomson(7.7, omega_m_h2=0.0)
    with pytest.raises(ValueError, match="must not exceed"):
        reionization_optical_depth_thomson(7.7, omega_b_h2=0.2, omega_m_h2=0.1424)
    with pytest.raises(ValueError, match=r"\[0, 1\]"):
        reionization_optical_depth_thomson(7.7, y_he=-0.01)
    with pytest.raises(ValueError, match=r"\[0, 1\]"):
        reionization_optical_depth_thomson(7.7, y_he=1.01)
    with pytest.raises(ValueError, match="strictly positive"):
        reionization_optical_depth_thomson(7.7, h=0.0)
    with pytest.raises(ValueError, match="Omega_m <= 1"):
        reionization_optical_depth_thomson(7.7, omega_m_h2=0.5, h=0.6766)
    for bad_flag in (1, 0, "true", None):
        with pytest.raises(ValueError, match="bool"):
            reionization_optical_depth_thomson(7.7, he_reionized_once=bad_flag)  # type: ignore[arg-type]

    # Acoustic peak multipole domain guards
    with pytest.raises(ValueError, match="strictly positive"):
        acoustic_peak_multipole(0.0, 13887.5)
    with pytest.raises(ValueError, match="strictly positive"):
        acoustic_peak_multipole(-144.57, 13887.5)
    with pytest.raises(ValueError, match="strictly positive"):
        acoustic_peak_multipole(144.57, 0.0)
    with pytest.raises(ValueError, match="strictly positive"):
        acoustic_peak_multipole(144.57, -13887.5)
