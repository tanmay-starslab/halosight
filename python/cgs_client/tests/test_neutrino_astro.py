"""Unit tests for pure-Python high-energy neutrino & gamma-ray multimessenger physics."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.neutrino_astro import (
    DELTA_1232_MASS_GEV,
    ELECTRON_MASS_EV,
    EV_TO_GEV,
    EV_TO_TEV,
    ICECUBE_2022_PHI0_GEV_CM2_S_SR,
    ICECUBE_2022_SPECTRAL_INDEX,
    ICECUBE_PIVOT_ENERGY_GEV,
    MPC_CM,
    PP_NEUTRINO_ENERGY_FRACTION,
    PROTON_MASS_GEV,
    TAU_UNDERFLOW_LIMIT,
    gamma_gamma_pair_threshold_tev,
    icecube_diffuse_e2_flux_gev_cm2_s_sr,
    neutrino_isotropic_energy_erg,
    optical_depth_pair_attenuation,
    pgamma_delta_threshold_proton_gev,
    pp_typical_neutrino_energy_gev,
)


def test_pp_typical_neutrino_energy_gev_reference_and_scaling() -> None:
    # 1 PeV (1e6 GeV) proton -> 50 TeV (5e4 GeV) typical secondary neutrino.
    e_nu = pp_typical_neutrino_energy_gev(1.0e6)
    assert e_nu == pytest.approx(5.0e4, rel=1e-15)
    assert e_nu == pytest.approx(PP_NEUTRINO_ENERGY_FRACTION * 1.0e6, rel=1e-15)

    # Exact linear scaling in incident proton energy.
    for factor in (0.1, 2.0, 10.0, 100.0):
        assert pp_typical_neutrino_energy_gev(factor * 1.0e6) == pytest.approx(
            factor * e_nu, rel=1e-15
        )


def test_pgamma_delta_threshold_proton_gev_gzk_cmb_and_scaling() -> None:
    # Typical CMB photon energy ~ 6.3e-4 eV -> GZK threshold ~ 2.53e11 GeV.
    eps_cmb_ev = 6.3e-4
    e_gzk_gev = pgamma_delta_threshold_proton_gev(eps_cmb_ev)
    expected = (
        DELTA_1232_MASS_GEV * DELTA_1232_MASS_GEV - PROTON_MASS_GEV * PROTON_MASS_GEV
    ) / (4.0 * eps_cmb_ev * EV_TO_GEV)
    assert e_gzk_gev == pytest.approx(expected, rel=1e-15)
    assert 2.4e11 < e_gzk_gev < 2.6e11
    assert e_gzk_gev == pytest.approx(2.529_640_827_747_81e11, rel=1e-9)

    # Exact inverse scaling with target photon energy: E_p,th proportional to eps_gamma^-1.
    assert pgamma_delta_threshold_proton_gev(10.0 * eps_cmb_ev) == pytest.approx(
        e_gzk_gev / 10.0, rel=1e-15
    )
    assert pgamma_delta_threshold_proton_gev(0.5 * eps_cmb_ev) == pytest.approx(
        2.0 * e_gzk_gev, rel=1e-15
    )

    # 1 eV optical photon -> ~ 1.59e8 GeV (~ 159 PeV).
    assert pgamma_delta_threshold_proton_gev(1.0) == pytest.approx(1.593_673_721_481_12e8, rel=1e-9)


def test_pgamma_delta_threshold_overflow_guard() -> None:
    with pytest.raises(ValueError, match="target_photon_ev"):
        pgamma_delta_threshold_proton_gev(1.0e-320)


def test_gamma_gamma_pair_threshold_tev_ebl_1ev_and_scaling() -> None:
    # 1 eV optical/NIR EBL photon -> Breit-Wheeler head-on threshold ~ 0.2611 TeV.
    e_th_1ev = gamma_gamma_pair_threshold_tev(1.0)
    expected = (ELECTRON_MASS_EV * ELECTRON_MASS_EV) * EV_TO_TEV
    assert e_th_1ev == pytest.approx(expected, rel=1e-15)
    assert e_th_1ev == pytest.approx(0.26112, rel=1e-4)

    # Exact inverse scaling with target photon energy.
    assert gamma_gamma_pair_threshold_tev(2.0) == pytest.approx(0.5 * e_th_1ev, rel=1e-15)
    assert gamma_gamma_pair_threshold_tev(0.1) == pytest.approx(10.0 * e_th_1ev, rel=1e-15)

    # CMB photon (~ 6.3e-4 eV) -> ~ 414 TeV pair-production threshold.
    assert gamma_gamma_pair_threshold_tev(6.3e-4) == pytest.approx(e_th_1ev / 6.3e-4, rel=1e-15)


def test_gamma_gamma_pair_threshold_overflow_guard() -> None:
    with pytest.raises(ValueError, match="target_photon_ev"):
        gamma_gamma_pair_threshold_tev(1.0e-320)


def test_icecube_diffuse_e2_flux_pivot_and_spectral_scaling() -> None:
    # Exact pivot value at E = 100 TeV = 1e5 GeV (default IceCube 2022 parameters).
    pivot_flux = icecube_diffuse_e2_flux_gev_cm2_s_sr(ICECUBE_PIVOT_ENERGY_GEV)
    assert pivot_flux == pytest.approx(ICECUBE_2022_PHI0_GEV_CM2_S_SR, rel=1e-15)
    assert pivot_flux == 1.44e-8

    # Custom pivot normalization returns exact phi0_100tev at E = 1e5 GeV.
    assert (
        icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e5, phi0_100tev=2.1e-8, spectral_index=2.5)
        == 2.1e-8
    )

    # Softer spectrum (gamma = 2.37 > 2) decreases with energy:
    # E = 1 PeV = 10 * 100 TeV -> factor 10^(-0.37).
    flux_1pev = icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e6)
    expected_1pev = ICECUBE_2022_PHI0_GEV_CM2_S_SR * math.pow(
        10.0, 2.0 - ICECUBE_2022_SPECTRAL_INDEX
    )
    assert flux_1pev == pytest.approx(expected_1pev, rel=1e-15)
    assert flux_1pev < pivot_flux

    # Flat E^-2 spectrum (gamma = 2.0) gives constant E^2 Phi_nu across all energies.
    for e_gev in (1.0e3, 1.0e5, 1.0e7):
        assert icecube_diffuse_e2_flux_gev_cm2_s_sr(e_gev, spectral_index=2.0) == pytest.approx(
            ICECUBE_2022_PHI0_GEV_CM2_S_SR, rel=1e-15
        )

    # Harder spectrum (gamma < 2) increases with energy.
    assert icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e6, spectral_index=1.8) > pivot_flux

    # Zero normalization returns exact 0.0.
    assert icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e6, phi0_100tev=0.0) == 0.0


def test_icecube_diffuse_e2_flux_overflow_guard() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e20, spectral_index=-100.0)


def test_neutrino_isotropic_energy_erg_reference_and_scaling() -> None:
    fluence = 1.0e-4  # erg cm^-2
    d_l_mpc = 1000.0  # 1 Gpc
    z = 0.2

    e_iso = neutrino_isotropic_energy_erg(fluence, d_l_mpc, z)
    d_l_cm = d_l_mpc * MPC_CM
    expected = (4.0 * math.pi * d_l_cm * d_l_cm * fluence) / (1.0 + z)
    assert e_iso == pytest.approx(expected, rel=1e-15)
    assert e_iso > 0.0

    # Exact E_nu,iso proportional to d_L^2 * F / (1 + z) scaling.
    assert neutrino_isotropic_energy_erg(3.0 * fluence, d_l_mpc, z) == pytest.approx(
        3.0 * e_iso, rel=1e-15
    )
    assert neutrino_isotropic_energy_erg(fluence, 2.0 * d_l_mpc, z) == pytest.approx(
        4.0 * e_iso, rel=1e-15
    )
    # Changing z from 0.2 to 1.4 doubles (1 + z) from 1.2 to 2.4 -> halves E_iso.
    assert neutrino_isotropic_energy_erg(fluence, d_l_mpc, 1.4) == pytest.approx(
        0.5 * e_iso, rel=1e-15
    )

    # Zero fluence or zero distance yields exact 0.0.
    assert neutrino_isotropic_energy_erg(0.0, d_l_mpc, z) == 0.0
    assert neutrino_isotropic_energy_erg(fluence, 0.0, z) == 0.0
    assert neutrino_isotropic_energy_erg(0.0, 0.0, 0.0) == 0.0


def test_neutrino_isotropic_energy_erg_overflow_guard() -> None:
    with pytest.raises(ValueError, match="overflowed"):
        neutrino_isotropic_energy_erg(1.0, 1.0e200, 0.0)


def test_optical_depth_pair_attenuation_exact_and_underflow() -> None:
    # tau = 0 -> exact 1.0 (optically thin).
    assert optical_depth_pair_attenuation(0.0) == 1.0

    # tau = 1 -> e^-1.
    att_1 = optical_depth_pair_attenuation(1.0)
    assert att_1 == pytest.approx(math.exp(-1.0), rel=1e-15)
    assert 0.0 < att_1 < 1.0

    # Multiplicative optical-depth composition: exp(-(tau1 + tau2)) = exp(-tau1) * exp(-tau2).
    tau1, tau2 = 0.7, 2.3
    assert optical_depth_pair_attenuation(tau1 + tau2) == pytest.approx(
        optical_depth_pair_attenuation(tau1) * optical_depth_pair_attenuation(tau2),
        rel=1e-15,
    )

    # Strictly positive up to the float64 underflow limit, clean 0.0 beyond it.
    at_limit = optical_depth_pair_attenuation(TAU_UNDERFLOW_LIMIT)
    assert 0.0 < at_limit <= 1.0
    assert optical_depth_pair_attenuation(TAU_UNDERFLOW_LIMIT + 1.0) == 0.0
    assert optical_depth_pair_attenuation(1.0e4) == 0.0
    assert optical_depth_pair_attenuation(1.0e12) == 0.0


def test_integer_inputs_accepted() -> None:
    assert pp_typical_neutrino_energy_gev(100) == pytest.approx(5.0, rel=1e-15)
    assert pgamma_delta_threshold_proton_gev(1) == pytest.approx(
        pgamma_delta_threshold_proton_gev(1.0), rel=1e-15
    )
    assert gamma_gamma_pair_threshold_tev(1) == pytest.approx(
        gamma_gamma_pair_threshold_tev(1.0), rel=1e-15
    )
    assert icecube_diffuse_e2_flux_gev_cm2_s_sr(
        100_000, phi0_100tev=1, spectral_index=2
    ) == pytest.approx(1.0, rel=1e-15)
    assert neutrino_isotropic_energy_erg(1, 1, 0) == pytest.approx(
        neutrino_isotropic_energy_erg(1.0, 1.0, 0.0), rel=1e-15
    )
    assert optical_depth_pair_attenuation(0) == 1.0
    assert optical_depth_pair_attenuation(1) == pytest.approx(math.exp(-1.0), rel=1e-15)


def test_non_finite_sign_domain_and_boolean_guards() -> None:
    non_finite: tuple[float, ...] = (float("nan"), float("inf"), float("-inf"))

    class _FakeBool:
        pass

    _FakeBool.__name__ = "bool_"
    bad_types: tuple[Any, ...] = (True, False, _FakeBool(), "1.0", None, 1 + 2j)

    # pp_typical_neutrino_energy_gev: proton_energy_gev > 0
    for bad in (0.0, -10.0, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="proton_energy_gev"):
            pp_typical_neutrino_energy_gev(bad)

    # pgamma_delta_threshold_proton_gev: target_photon_ev > 0
    for bad in (0.0, -1.0, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="target_photon_ev"):
            pgamma_delta_threshold_proton_gev(bad)

    # gamma_gamma_pair_threshold_tev: target_photon_ev > 0
    for bad in (0.0, -1.0, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="target_photon_ev"):
            gamma_gamma_pair_threshold_tev(bad)

    # icecube_diffuse_e2_flux_gev_cm2_s_sr: energy_gev > 0, phi0_100tev >= 0, spectral_index finite
    for bad in (0.0, -1.0e5, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="energy_gev"):
            icecube_diffuse_e2_flux_gev_cm2_s_sr(bad)
    for bad in (-1.0e-8, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="phi0_100tev"):
            icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e5, phi0_100tev=bad)
    for bad in (*non_finite, *bad_types):
        with pytest.raises(ValueError, match="spectral_index"):
            icecube_diffuse_e2_flux_gev_cm2_s_sr(1.0e5, spectral_index=bad)

    # neutrino_isotropic_energy_erg: fluence >= 0, d_L >= 0, redshift >= 0
    for bad in (-1.0e-4, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="fluence_erg_cm2"):
            neutrino_isotropic_energy_erg(bad, 100.0, 0.1)
    for bad in (-100.0, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="luminosity_distance_mpc"):
            neutrino_isotropic_energy_erg(1.0e-4, bad, 0.1)
    for bad in (-0.1, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="redshift"):
            neutrino_isotropic_energy_erg(1.0e-4, 100.0, bad)

    # optical_depth_pair_attenuation: tau_gg >= 0
    for bad in (-0.01, -10.0, *non_finite, *bad_types):
        with pytest.raises(ValueError, match="tau_gg"):
            optical_depth_pair_attenuation(bad)
