"""Unit tests for pure-Python relativistic jet beaming & GRB afterglow physics."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.grb_afterglow import (
    FRAIL01_E_ISO_REF_ERG,
    FRAIL01_ETA_GAMMA_REF,
    FRAIL01_N_ISM_REF_CM3,
    FRAIL01_THETA_JET_REF_RAD,
    MPC_CM,
    apparent_superluminal_beta,
    beaming_corrected_energy_erg,
    beaming_fraction_fb,
    beta_from_lorentz_factor,
    frail01_jet_opening_angle_deg,
    isotropic_energy_e_iso_erg,
    lorentz_factor_from_beta,
    relativistic_doppler_factor,
)


def test_lorentz_factor_and_beta_exact_references_and_round_trips() -> None:
    # Rest frame and exact Pythagorean triples (3-4-5).
    assert lorentz_factor_from_beta(0.0) == 1.0
    assert beta_from_lorentz_factor(1.0) == 0.0
    assert lorentz_factor_from_beta(0.6) == pytest.approx(1.25, rel=1e-15)
    assert beta_from_lorentz_factor(1.25) == pytest.approx(0.6, rel=1e-15)
    assert lorentz_factor_from_beta(0.8) == pytest.approx(5.0 / 3.0, rel=1e-15)
    assert beta_from_lorentz_factor(5.0 / 3.0) == pytest.approx(0.8, rel=1e-15)

    # Integer inputs are accepted as finite reals.
    assert lorentz_factor_from_beta(0) == 1.0
    assert beta_from_lorentz_factor(1) == 0.0
    assert beta_from_lorentz_factor(2) == pytest.approx(math.sqrt(3.0) / 2.0, rel=1e-15)

    # Near-rest limit Gamma -> 1+ stays accurate without cancellation.
    eps = 1.0e-10
    beta_small = beta_from_lorentz_factor(1.0 + eps)
    # beta ~ sqrt(2 * eps) for Gamma = 1 + eps.
    assert beta_small == pytest.approx(math.sqrt(2.0 * eps), rel=1e-9)
    assert lorentz_factor_from_beta(beta_small) == pytest.approx(1.0 + eps, rel=1e-14)

    # Ultra-relativistic round-trips up to Gamma = 1e4 without catastrophic cancellation.
    for gamma in (1.01, 2.0, 10.0, 100.0, 1.0e3, 1.0e4):
        beta = beta_from_lorentz_factor(gamma)
        assert 0.0 < beta < 1.0
        gamma_back = lorentz_factor_from_beta(beta)
        # At Gamma = 1e4, 1 - beta ~ 5e-9 has ~8 digits in float64; verify tight agreement.
        assert gamma_back == pytest.approx(gamma, rel=1e-7)


def test_relativistic_doppler_factor_exact_limits_and_beaming() -> None:
    # Non-relativistic limit: delta == 1 at all angles.
    for theta_deg in (0.0, 15.0, 45.0, 90.0, 135.0, 180.0):
        assert relativistic_doppler_factor(1.0, theta_deg) == 1.0

    # On-axis exact identity: delta(theta=0) = Gamma * (1 + beta) ~ 2 * Gamma.
    for gamma in (2.0, 10.0, 100.0, 1.0e4):
        beta = beta_from_lorentz_factor(gamma)
        delta_on = relativistic_doppler_factor(gamma, 0.0)
        assert delta_on == pytest.approx(gamma * (1.0 + beta), rel=1e-15)

        # Receding counter-jet exact identity: delta(180 deg) = 1 / [Gamma * (1 + beta)].
        delta_back = relativistic_doppler_factor(gamma, 180.0)
        assert delta_back == pytest.approx(1.0 / (gamma * (1.0 + beta)), rel=1e-15)
        assert delta_on * delta_back == pytest.approx(1.0, rel=1e-15)

        # Transverse Doppler redshift: delta(90 deg) = 1 / Gamma.
        assert relativistic_doppler_factor(gamma, 90.0) == pytest.approx(1.0 / gamma, rel=1e-12)

    # Characteristic beaming cone: at theta = 1/Gamma rad, delta ~ Gamma for high Gamma.
    for gamma in (100.0, 1.0e4):
        theta_beam_deg = math.degrees(1.0 / gamma)
        delta_cone = relativistic_doppler_factor(gamma, theta_beam_deg)
        assert delta_cone == pytest.approx(gamma, rel=1e-3)

    # Strictly decreasing with viewing angle for Gamma > 1.
    angles = (0.0, 0.5, 2.0, 10.0, 45.0, 90.0, 135.0, 180.0)
    deltas = [relativistic_doppler_factor(10.0, a) for a in angles]
    assert all(deltas[i] > deltas[i + 1] for i in range(len(deltas) - 1))


def test_apparent_superluminal_beta_peak_and_boundaries() -> None:
    # Zero at rest and along exact forward/backward line of sight.
    assert apparent_superluminal_beta(1.0, 30.0) == 0.0
    assert apparent_superluminal_beta(10.0, 0.0) == 0.0
    assert apparent_superluminal_beta(10.0, 180.0) == 0.0

    # At theta = 90 deg, cos(theta) = 0, sin(theta) = 1 -> beta_app = beta.
    for gamma in (2.0, 10.0, 100.0):
        beta = beta_from_lorentz_factor(gamma)
        assert apparent_superluminal_beta(gamma, 90.0) == pytest.approx(beta, rel=1e-12)

    # Exact peak beta_app,max = Gamma * beta at cos(theta) = beta (sin(theta) = 1/Gamma).
    for gamma in (2.0, 5.0, 10.0, 100.0, 1.0e4):
        beta = beta_from_lorentz_factor(gamma)
        # Compute theta_peak via asin(1/Gamma) to avoid acos(beta) cancellation at high Gamma.
        theta_peak_deg = math.degrees(math.asin(1.0 / gamma))
        beta_app_peak = apparent_superluminal_beta(gamma, theta_peak_deg)
        assert beta_app_peak == pytest.approx(gamma * beta, rel=1e-12)
        assert beta_app_peak > 1.0  # Superluminal for all Gamma > sqrt(2).

        # Perturbing away from the peak in either direction strictly lowers beta_app.
        delta_deg = 0.1 * theta_peak_deg
        assert apparent_superluminal_beta(gamma, theta_peak_deg - delta_deg) < beta_app_peak
        assert apparent_superluminal_beta(gamma, theta_peak_deg + delta_deg) < beta_app_peak


def test_isotropic_energy_e_iso_formula_and_scaling() -> None:
    fluence = 1.0e-4  # erg cm^-2 (bright long GRB)
    d_l_mpc = 6600.0  # Mpc (z ~ 1)
    z = 1.0

    expected = (4.0 * math.pi * math.pow(d_l_mpc * MPC_CM, 2.0) * fluence) / (1.0 + z)
    e_iso = isotropic_energy_e_iso_erg(fluence, d_l_mpc, z)
    assert e_iso == pytest.approx(expected, rel=1e-15)
    assert 2.0e53 < e_iso < 3.5e53

    # Zero fluence or zero distance yields zero energy.
    assert isotropic_energy_e_iso_erg(0.0, d_l_mpc, z) == 0.0
    assert isotropic_energy_e_iso_erg(fluence, 0.0, z) == 0.0

    # Exact scaling: linear in fluence, quadratic in d_L, inverse in (1 + z).
    assert isotropic_energy_e_iso_erg(2.0 * fluence, d_l_mpc, z) == pytest.approx(
        2.0 * e_iso, rel=1e-15
    )
    assert isotropic_energy_e_iso_erg(fluence, 3.0 * d_l_mpc, z) == pytest.approx(
        9.0 * e_iso, rel=1e-15
    )
    assert isotropic_energy_e_iso_erg(fluence, d_l_mpc, 3.0) == pytest.approx(
        0.5 * e_iso, rel=1e-15
    )


def test_beaming_fraction_and_corrected_energy() -> None:
    # Exact endpoints and 60-degree analytical value (1 - cos(60 deg) = 0.5).
    assert beaming_fraction_fb(0.0) == 0.0
    assert beaming_fraction_fb(90.0) == 1.0
    assert beaming_fraction_fb(60.0) == pytest.approx(0.5, rel=1e-15)

    # Small-angle limit: f_b = 2 sin^2(theta/2) ~ theta^2 / 2 without cancellation.
    for theta_deg in (1.0e-2, 1.0e-4, 1.0e-6):
        theta_rad = math.radians(theta_deg)
        fb = beaming_fraction_fb(theta_deg)
        assert fb == pytest.approx(0.5 * theta_rad * theta_rad, rel=1e-10)
        assert fb > 0.0

    # Beaming-corrected energy E_gamma = f_b * E_iso.
    e_iso = 1.0e53
    assert beaming_corrected_energy_erg(e_iso, 90.0) == pytest.approx(e_iso, rel=1e-15)
    assert beaming_corrected_energy_erg(e_iso, 0.0) == 0.0
    assert beaming_corrected_energy_erg(0.0, 5.0) == 0.0

    # Canonical Frail et al. (2001): theta_j = 5 deg reduces E_iso = 1e53 to ~3.8e50 erg.
    e_gamma = beaming_corrected_energy_erg(e_iso, 5.0)
    assert e_gamma == pytest.approx(beaming_fraction_fb(5.0) * e_iso, rel=1e-15)
    assert 3.5e50 < e_gamma < 4.0e50


def test_frail01_jet_opening_angle_reference_and_scaling() -> None:
    # Exact Frail et al. (2001, ApJ, 562, L55, Eq. 1) reference point:
    # t_j = 1 day, E_iso = 1e53 erg, z = 1, n = 0.1 cm^-3, eta_gamma = 0.2 -> 0.057 rad.
    theta_ref = frail01_jet_opening_angle_deg(
        1.0,
        FRAIL01_E_ISO_REF_ERG,
        1.0,
        n_ism_cm3=FRAIL01_N_ISM_REF_CM3,
        eta_gamma=FRAIL01_ETA_GAMMA_REF,
    )
    assert theta_ref == pytest.approx(math.degrees(FRAIL01_THETA_JET_REF_RAD), rel=1e-15)
    assert theta_ref == pytest.approx(3.26586, rel=1e-5)

    # Power-law scaling checks:
    # t_j^(3/8): 16^(3/8) = 2^(3/2).
    assert frail01_jet_opening_angle_deg(16.0, FRAIL01_E_ISO_REF_ERG, 1.0) == pytest.approx(
        theta_ref * math.pow(2.0, 1.5), rel=1e-14
    )
    # ((1+z)/2)^(-3/8): z=31 -> (1+z)/2 = 16 -> 2^(-3/2).
    assert frail01_jet_opening_angle_deg(1.0, FRAIL01_E_ISO_REF_ERG, 31.0) == pytest.approx(
        theta_ref * math.pow(2.0, -1.5), rel=1e-14
    )
    # E_iso^(-1/8): 256^(-1/8) = 1/2.
    assert frail01_jet_opening_angle_deg(
        1.0, 256.0 * FRAIL01_E_ISO_REF_ERG, 1.0
    ) == pytest.approx(0.5 * theta_ref, rel=1e-14)
    # n_ism^(1/8): 256^(1/8) = 2.
    assert frail01_jet_opening_angle_deg(
        1.0, FRAIL01_E_ISO_REF_ERG, 1.0, n_ism_cm3=256.0 * FRAIL01_N_ISM_REF_CM3
    ) == pytest.approx(2.0 * theta_ref, rel=1e-14)
    # eta_gamma^(1/8): (1/256)^(1/8) = 1/2.
    assert frail01_jet_opening_angle_deg(
        1.0, FRAIL01_E_ISO_REF_ERG, 1.0, eta_gamma=FRAIL01_ETA_GAMMA_REF / 256.0
    ) == pytest.approx(0.5 * theta_ref, rel=1e-14)

    # End-to-end pipeline: fluence -> E_iso -> theta_j -> E_gamma (~ few x 1e50 erg).
    e_iso = isotropic_energy_e_iso_erg(1.0e-4, 6600.0, 1.0)
    theta_j = frail01_jet_opening_angle_deg(2.0, e_iso, 1.0)
    e_gamma = beaming_corrected_energy_erg(e_iso, theta_j)
    assert 1.0e50 < e_gamma < 2.0e51


@pytest.mark.parametrize("bad_val", [True, False, math.nan, math.inf, -math.inf, "1.0", None, 1 + 0j])
def test_rejects_booleans_non_finite_and_non_real_inputs(bad_val: Any) -> None:
    with pytest.raises(ValueError):
        lorentz_factor_from_beta(bad_val)
    with pytest.raises(ValueError):
        beta_from_lorentz_factor(bad_val)
    with pytest.raises(ValueError):
        relativistic_doppler_factor(bad_val, 10.0)
    with pytest.raises(ValueError):
        relativistic_doppler_factor(10.0, bad_val)
    with pytest.raises(ValueError):
        apparent_superluminal_beta(bad_val, 10.0)
    with pytest.raises(ValueError):
        apparent_superluminal_beta(10.0, bad_val)
    with pytest.raises(ValueError):
        isotropic_energy_e_iso_erg(bad_val, 1000.0, 1.0)
    with pytest.raises(ValueError):
        isotropic_energy_e_iso_erg(1.0e-5, bad_val, 1.0)
    with pytest.raises(ValueError):
        isotropic_energy_e_iso_erg(1.0e-5, 1000.0, bad_val)
    with pytest.raises(ValueError):
        beaming_fraction_fb(bad_val)
    with pytest.raises(ValueError):
        beaming_corrected_energy_erg(bad_val, 5.0)
    with pytest.raises(ValueError):
        beaming_corrected_energy_erg(1.0e53, bad_val)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(bad_val, 1.0e53, 1.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, bad_val, 1.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, bad_val)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, n_ism_cm3=bad_val)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, eta_gamma=bad_val)


def test_domain_guards() -> None:
    # beta in [0, 1).
    for bad_beta in (-1.0e-6, -0.5, 1.0, 1.5):
        with pytest.raises(ValueError):
            lorentz_factor_from_beta(bad_beta)

    # gamma >= 1.
    for bad_gamma in (-2.0, 0.0, 0.999999):
        with pytest.raises(ValueError):
            beta_from_lorentz_factor(bad_gamma)
        with pytest.raises(ValueError):
            relativistic_doppler_factor(bad_gamma, 10.0)
        with pytest.raises(ValueError):
            apparent_superluminal_beta(bad_gamma, 10.0)

    # viewing_angle_deg in [0, 180].
    for bad_angle in (-0.1, 180.1, 360.0):
        with pytest.raises(ValueError):
            relativistic_doppler_factor(10.0, bad_angle)
        with pytest.raises(ValueError):
            apparent_superluminal_beta(10.0, bad_angle)

    # isotropic_energy_e_iso_erg: non-negative fluence, d_L, redshift.
    with pytest.raises(ValueError):
        isotropic_energy_e_iso_erg(-1.0e-5, 1000.0, 1.0)
    with pytest.raises(ValueError):
        isotropic_energy_e_iso_erg(1.0e-5, -100.0, 1.0)
    with pytest.raises(ValueError):
        isotropic_energy_e_iso_erg(1.0e-5, 1000.0, -0.01)

    # beaming_fraction_fb / beaming_corrected_energy_erg: theta_jet_deg in [0, 90], e_iso >= 0.
    for bad_theta in (-0.1, 90.001, 180.0):
        with pytest.raises(ValueError):
            beaming_fraction_fb(bad_theta)
        with pytest.raises(ValueError):
            beaming_corrected_energy_erg(1.0e53, bad_theta)
    with pytest.raises(ValueError):
        beaming_corrected_energy_erg(-1.0, 5.0)

    # frail01_jet_opening_angle_deg domain guards.
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(0.0, 1.0e53, 1.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(-1.0, 1.0e53, 1.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 0.0, 1.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, -1.0e53, 1.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, -0.1)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, n_ism_cm3=0.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, n_ism_cm3=-0.1)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, eta_gamma=0.0)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, eta_gamma=-0.2)
    with pytest.raises(ValueError):
        frail01_jet_opening_angle_deg(1.0, 1.0e53, 1.0, eta_gamma=1.01)
