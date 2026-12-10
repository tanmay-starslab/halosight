"""Unit tests for pure-Python X-ray photoelectric absorption & He-like triplet diagnostics."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.xray_spectra import (
    HC_KEV_ANGSTROM,
    MM83_ENERGY_MAX_KEV,
    MM83_ENERGY_MIN_KEV,
    MM83_TABLE2_COEFFICIENTS,
    MPC_CM,
    O_VII_TRIPLET_WAVELENGTHS_A,
    energy_kev_to_wavelength_a,
    he_like_triplet_g_r_ratios,
    k_band_luminosity_erg_s,
    morrison_mccammon83_sigma_cm2,
    wavelength_a_to_energy_kev,
    xray_photoelectric_transmission,
)


def test_energy_wavelength_exact_reference_and_round_trips() -> None:
    # Exact 1 keV <-> 12.3984198433 A conversion.
    assert energy_kev_to_wavelength_a(1.0) == pytest.approx(HC_KEV_ANGSTROM, rel=1e-15)
    assert wavelength_a_to_energy_kev(HC_KEV_ANGSTROM) == pytest.approx(1.0, rel=1e-15)
    assert energy_kev_to_wavelength_a(1) == pytest.approx(12.3984198433, rel=1e-15)

    # Round-trip across soft-to-hard X-ray band.
    for energy_kev in (0.03, 0.25, 0.57395, 1.0, 2.5, 6.4, 10.0):
        lam = energy_kev_to_wavelength_a(energy_kev)
        assert wavelength_a_to_energy_kev(lam) == pytest.approx(energy_kev, rel=1e-15)

    # O VII resonance/intercombination/forbidden wavelengths lie near 0.56-0.574 keV.
    e_r, e_i, e_f = (wavelength_a_to_energy_kev(w) for w in O_VII_TRIPLET_WAVELENGTHS_A)
    assert e_r > e_i > e_f
    assert e_r == pytest.approx(0.573948, rel=1e-5)
    assert e_f == pytest.approx(0.561065, rel=1e-5)


def test_morrison_mccammon83_benchmark_and_endpoints() -> None:
    # Canonical Morrison & McCammon (1983) value at 1.0 keV: 2.422e-22 cm^2.
    sigma_1kev = morrison_mccammon83_sigma_cm2(1.0)
    assert sigma_1kev == pytest.approx(242.2e-24, rel=1e-14)

    # Lower endpoint (0.030 keV) and upper endpoint (10.000 keV).
    sigma_lo = morrison_mccammon83_sigma_cm2(MM83_ENERGY_MIN_KEV)
    expected_lo = (17.3 + 608.1 * 0.03 - 2150.0 * 0.03 * 0.03) / (0.03**3) * 1.0e-24
    assert sigma_lo == pytest.approx(expected_lo, rel=1e-14)
    assert sigma_lo > 0.0

    sigma_hi = morrison_mccammon83_sigma_cm2(MM83_ENERGY_MAX_KEV)
    expected_hi = (701.2 + 25.2 * 10.0) / (10.0**3) * 1.0e-24
    assert sigma_hi == pytest.approx(expected_hi, rel=1e-14)
    assert sigma_hi > 0.0
    assert sigma_lo > sigma_1kev > sigma_hi


def test_morrison_mccammon83_oxygen_and_iron_k_edge_jumps() -> None:
    # Oxygen K-edge at 0.532 keV: substantial upward discontinuity.
    eps = 1.0e-6
    sigma_o_below = morrison_mccammon83_sigma_cm2(0.532 - eps)
    sigma_o_at = morrison_mccammon83_sigma_cm2(0.532)
    sigma_o_above = morrison_mccammon83_sigma_cm2(0.532 + eps)
    o_jump_ratio = sigma_o_at / sigma_o_below
    assert o_jump_ratio == pytest.approx(1.686, rel=5e-3)
    assert sigma_o_at > sigma_o_below
    assert sigma_o_above == pytest.approx(sigma_o_at, rel=1e-4)

    # Iron K-edge at 7.111 keV: strong upward discontinuity.
    sigma_fe_below = morrison_mccammon83_sigma_cm2(7.111 - eps)
    sigma_fe_at = morrison_mccammon83_sigma_cm2(7.111)
    sigma_fe_above = morrison_mccammon83_sigma_cm2(7.111 + eps)
    fe_jump_ratio = sigma_fe_at / sigma_fe_below
    assert fe_jump_ratio == pytest.approx(1.866, rel=5e-3)
    assert sigma_fe_at > sigma_fe_below
    assert sigma_fe_above == pytest.approx(sigma_fe_at, rel=1e-4)


def test_morrison_mccammon83_all_atomic_edges_and_high_energy_falloff() -> None:
    # Every atomic K/L edge in Table 2 (from C K at 0.284 keV to Ni K at 8.331 keV)
    # produces a strictly positive jump in cross section.
    atomic_edges_kev = (
        0.284,
        0.400,
        0.532,
        0.707,
        0.867,
        1.303,
        1.840,
        2.471,
        3.210,
        4.038,
        7.111,
        8.331,
    )
    for edge in atomic_edges_kev:
        below = morrison_mccammon83_sigma_cm2(edge - 1.0e-6)
        at_edge = morrison_mccammon83_sigma_cm2(edge)
        assert at_edge > below, f"Expected upward edge jump at {edge} keV"

    # Cross section is strictly positive across all 14 Table 2 intervals.
    for e_min, e_max, _, _, _ in MM83_TABLE2_COEFFICIENTS:
        mid = 0.5 * (e_min + e_max)
        assert morrison_mccammon83_sigma_cm2(mid) > 0.0

    # High-energy falloff above Ni K-edge (8.331-10.0 keV): sigma ~ E^-3.
    e1, e2 = 8.5, 10.0
    s1 = morrison_mccammon83_sigma_cm2(e1)
    s2 = morrison_mccammon83_sigma_cm2(e2)
    assert s2 < s1
    # Effective power-law slope d ln(sigma) / d ln(E) is close to -3 (around -2.75).
    slope = math.log(s2 / s1) / math.log(e2 / e1)
    assert -3.1 < slope < -2.6


def test_xray_photoelectric_transmission_bounds_and_properties() -> None:
    # Zero column density -> exact transmission = 1.0.
    for energy_kev in (0.03, 0.5, 1.0, 5.0, 10.0):
        assert xray_photoelectric_transmission(energy_kev, 0.0) == 1.0
        assert xray_photoelectric_transmission(energy_kev, 0) == 1.0

    # Realistic Galactic / CGM column densities lie strictly in (0, 1).
    nh_values = (1.0e19, 1.0e20, 1.0e21, 1.0e22)
    trans_1kev = [xray_photoelectric_transmission(1.0, nh) for nh in nh_values]
    for t_val in trans_1kev:
        assert 0.0 < t_val < 1.0
    for prev, curr in zip(trans_1kev, trans_1kev[1:]):
        assert curr < prev

    # Exact exp(-N_H * sigma) and additive column density property.
    nh1, nh2 = 3.0e20, 7.0e20
    t1 = xray_photoelectric_transmission(0.6, nh1)
    t2 = xray_photoelectric_transmission(0.6, nh2)
    t_sum = xray_photoelectric_transmission(0.6, nh1 + nh2)
    assert t_sum == pytest.approx(t1 * t2, rel=1e-14)
    assert t1 == pytest.approx(math.exp(-nh1 * morrison_mccammon83_sigma_cm2(0.6)), rel=1e-15)

    # Transmission drops sharply across the O K-edge and Fe K-edge.
    assert xray_photoelectric_transmission(0.532, 1.0e21) < xray_photoelectric_transmission(
        0.532 - 1.0e-5, 1.0e21
    )
    assert xray_photoelectric_transmission(7.111, 1.0e23) < xray_photoelectric_transmission(
        7.111 - 1.0e-5, 1.0e23
    )


def test_he_like_triplet_g_r_ratios_diagnostics() -> None:
    # Exact analytic values.
    g_val, r_val = he_like_triplet_g_r_ratios(flux_r=2.0, flux_i=0.5, flux_f=1.5)
    assert g_val == pytest.approx(1.0, rel=1e-15)
    assert r_val == pytest.approx(3.0, rel=1e-15)

    # Photoionized plasma signature: G > 4.
    g_photo, r_photo = he_like_triplet_g_r_ratios(flux_r=1.0, flux_i=1.0, flux_f=4.0)
    assert g_photo == pytest.approx(5.0, rel=1e-15)
    assert g_photo > 4.0
    assert r_photo == pytest.approx(4.0, rel=1e-15)

    # High-density limit: forbidden line f = 0 -> R = 0, G = i / r.
    g_hi_n, r_hi_n = he_like_triplet_g_r_ratios(flux_r=4.0, flux_i=2.0, flux_f=0.0)
    assert g_hi_n == pytest.approx(0.5, rel=1e-15)
    assert r_hi_n == 0.0

    # Scale invariance under common flux rescaling.
    scale = 1.23e-14
    g_scaled, r_scaled = he_like_triplet_g_r_ratios(2.0 * scale, 0.5 * scale, 1.5 * scale)
    assert g_scaled == pytest.approx(g_val, rel=1e-15)
    assert r_scaled == pytest.approx(r_val, rel=1e-15)


def test_k_band_luminosity_erg_s_reference_and_scaling() -> None:
    flux = 1.0e-12  # erg s^-1 cm^-2
    d_l_mpc = 100.0  # Mpc
    expected = 4.0 * math.pi * ((d_l_mpc * MPC_CM) ** 2) * flux
    lum = k_band_luminosity_erg_s(flux, d_l_mpc)

    assert lum == pytest.approx(expected, rel=1e-14)
    assert 1.19e42 < lum < 1.20e42

    # Linearity in flux and quadratic scaling in luminosity distance.
    assert k_band_luminosity_erg_s(2.5 * flux, d_l_mpc) == pytest.approx(2.5 * lum, rel=1e-15)
    assert k_band_luminosity_erg_s(flux, 3.0 * d_l_mpc) == pytest.approx(9.0 * lum, rel=1e-15)

    # Zero inputs return exact zero.
    assert k_band_luminosity_erg_s(0.0, d_l_mpc) == 0.0
    assert k_band_luminosity_erg_s(flux, 0.0) == 0.0
    assert k_band_luminosity_erg_s(0, 0) == 0.0


@pytest.mark.parametrize(
    "bad",
    [True, False, float("nan"), float("inf"), float("-inf"), "1.0", None, 1 + 2j],
)
def test_validation_rejects_booleans_non_finite_and_non_real(bad: Any) -> None:
    with pytest.raises(ValueError):
        energy_kev_to_wavelength_a(bad)
    with pytest.raises(ValueError):
        wavelength_a_to_energy_kev(bad)
    with pytest.raises(ValueError):
        morrison_mccammon83_sigma_cm2(bad)
    with pytest.raises(ValueError):
        xray_photoelectric_transmission(bad, 1.0e20)
    with pytest.raises(ValueError):
        xray_photoelectric_transmission(1.0, bad)
    with pytest.raises(ValueError):
        he_like_triplet_g_r_ratios(bad, 1.0, 1.0)
    with pytest.raises(ValueError):
        he_like_triplet_g_r_ratios(1.0, bad, 1.0)
    with pytest.raises(ValueError):
        he_like_triplet_g_r_ratios(1.0, 1.0, bad)
    with pytest.raises(ValueError):
        k_band_luminosity_erg_s(bad, 10.0)
    with pytest.raises(ValueError):
        k_band_luminosity_erg_s(1.0e-12, bad)


def test_validation_domain_and_sign_guards() -> None:
    # Strictly positive energy/wavelength guards.
    for val in (0.0, -0.5, -10.0):
        with pytest.raises(ValueError):
            energy_kev_to_wavelength_a(val)
        with pytest.raises(ValueError):
            wavelength_a_to_energy_kev(val)

    # Morrison & McCammon (1983) domain [0.03, 10.0] keV.
    for val in (-1.0, 0.0, 0.029999, 10.000001, 50.0):
        with pytest.raises(ValueError):
            morrison_mccammon83_sigma_cm2(val)
        with pytest.raises(ValueError):
            xray_photoelectric_transmission(val, 1.0e20)

    # Negative column density rejected.
    with pytest.raises(ValueError):
        xray_photoelectric_transmission(1.0, -1.0e18)

    # He-like triplet sign guards: r > 0, i > 0, f >= 0.
    for bad_pos in (0.0, -1.0):
        with pytest.raises(ValueError):
            he_like_triplet_g_r_ratios(bad_pos, 1.0, 1.0)
        with pytest.raises(ValueError):
            he_like_triplet_g_r_ratios(1.0, bad_pos, 1.0)
    with pytest.raises(ValueError):
        he_like_triplet_g_r_ratios(1.0, 1.0, -0.1)

    # Luminosity sign guards: flux >= 0, d_L >= 0.
    with pytest.raises(ValueError):
        k_band_luminosity_erg_s(-1.0e-12, 10.0)
    with pytest.raises(ValueError):
        k_band_luminosity_erg_s(1.0e-12, -1.0)
