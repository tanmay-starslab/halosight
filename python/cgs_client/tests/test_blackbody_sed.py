"""Unit tests for pure-Python blackbody, dust MBB, and synchrotron SED utilities."""

from __future__ import annotations

import math
from typing import Any

import pytest

from cgs_client.blackbody_sed import (
    C_ANGSTROM_S,
    C_CM_S,
    DEFAULT_DUST_BETA,
    H_PLANCK_ERG_S,
    KB_ERG_K,
    M_E_G,
    MYR_S,
    SIGMA_SB_CGS,
    SIGMA_T_CM2,
    UG_TO_G,
    WIEN_B_A_K,
    modified_blackbody_ratio,
    planck_b_lambda_cgs,
    planck_b_nu_cgs,
    stefan_boltzmann_flux_cgs,
    synchrotron_cooling_time_myr,
    wien_peak_wavelength_a,
)


class _FakeNumpyBool:
    """Minimal stand-in mimicking ``numpy.bool_`` for zero-dependency guard tests."""


_FakeNumpyBool.__name__ = "bool_"


@pytest.mark.parametrize(
    ("wavelength_a", "temp_k"),
    [
        (5000.0, 5772.0),
        (1215.67, 2.5e4),
        (1.0e7, 2.7255),
        (1.0e6, 30.0),
        (10.0, 1.0e7),
        (2.1e9, 100.0),
    ],
)
def test_planck_energy_identity_lambda_b_lambda_equals_nu_b_nu(
    wavelength_a: float, temp_k: float
) -> None:
    """Verify exact energy conservation: lambda * B_lambda(T) == nu * B_nu(T)."""
    freq_hz = C_ANGSTROM_S / wavelength_a
    b_nu = planck_b_nu_cgs(freq_hz, temp_k)
    b_lam = planck_b_lambda_cgs(wavelength_a, temp_k)

    assert b_nu > 0.0
    assert b_lam > 0.0
    assert wavelength_a * b_lam == pytest.approx(freq_hz * b_nu, rel=1e-14)


def test_planck_rayleigh_jeans_limit_and_branch_continuity() -> None:
    """Verify B_nu -> 2 nu^2 k_B T / c^2 in the Rayleigh-Jeans limit (x << 1)."""
    temp_k = 1.0e4
    # Moderate small x ~ 4.8e-7 (uses math.expm1 branch).
    freq_expm1 = 1.0e8  # 100 MHz
    rj_expm1 = (2.0 * freq_expm1 * freq_expm1 * KB_ERG_K * temp_k) / (C_CM_S * C_CM_S)
    assert planck_b_nu_cgs(freq_expm1, temp_k) == pytest.approx(rj_expm1, rel=1e-6)

    # Very small x < 1e-12 (uses Rayleigh-Jeans expansion branch).
    freq_rj = 1.0  # 1 Hz -> x ~ 4.8e-15
    rj_exact = (2.0 * freq_rj * freq_rj * KB_ERG_K * temp_k) / (C_CM_S * C_CM_S)
    assert planck_b_nu_cgs(freq_rj, temp_k) == pytest.approx(rj_exact, rel=1e-14)

    # Continuity across the x = 1e-12 branch boundary.
    freq_boundary = 1.0e-12 * (KB_ERG_K * temp_k) / H_PLANCK_ERG_S
    b_below = planck_b_nu_cgs(0.9999 * freq_boundary, temp_k)
    b_above = planck_b_nu_cgs(1.0001 * freq_boundary, temp_k)
    # B_nu scales as nu^2 in RJ, so scale by (1.0001 / 0.9999)^2.
    assert b_above == pytest.approx(b_below * math.pow(1.0001 / 0.9999, 2.0), rel=1e-11)

    # Extreme underflow of x -> 0.0 must still return exact Rayleigh-Jeans value.
    b_tiny = planck_b_nu_cgs(1.0e-150, 1.0e200)
    assert math.isfinite(b_tiny)
    assert b_tiny > 0.0


def test_planck_extreme_wien_underflow_no_overflow() -> None:
    """Verify x > 700 returns clean 0.0 without OverflowError."""
    temp_k = 100.0
    x_to_hz = (KB_ERG_K * temp_k) / H_PLANCK_ERG_S

    # Just below the 700 threshold: finite and non-negative.
    b_just_below = planck_b_nu_cgs(699.0 * x_to_hz, temp_k)
    assert math.isfinite(b_just_below)
    assert b_just_below > 0.0

    # Above x = 700: exact 0.0, no OverflowError.
    for x_val in (700.1, 1000.0, 1.0e6, 1.0e12):
        assert planck_b_nu_cgs(x_val * x_to_hz, temp_k) == 0.0

    # Wavelength space extreme short wavelength (gamma ray at CMB temperature).
    assert planck_b_lambda_cgs(1.0e-3, 2.7255) == 0.0


@pytest.mark.parametrize("temp_k", [2.7255, 30.0, 5772.0, 5.0e4, 1.0e6])
def test_wien_peak_wavelength_maximizes_b_lambda(temp_k: float) -> None:
    """Verify Wien peak maximizes B_lambda(T) and has zero numerical derivative."""
    lam_peak = wien_peak_wavelength_a(temp_k)
    assert lam_peak == pytest.approx(WIEN_B_A_K / temp_k, rel=1e-15)

    b_peak = planck_b_lambda_cgs(lam_peak, temp_k)
    assert b_peak > 0.0

    # Strictly larger than neighbors on either side.
    delta = 1.0e-4 * lam_peak
    b_left = planck_b_lambda_cgs(lam_peak - delta, temp_k)
    b_right = planck_b_lambda_cgs(lam_peak + delta, temp_k)
    assert b_peak > b_left
    assert b_peak > b_right

    # Centered finite-difference derivative dB_lambda/dlambda == 0 at peak.
    h = 1.0e-5 * lam_peak
    deriv = (planck_b_lambda_cgs(lam_peak + h, temp_k) - planck_b_lambda_cgs(lam_peak - h, temp_k)) / (
        2.0 * h
    )
    scale = b_peak / lam_peak
    assert abs(deriv) / scale < 1.0e-8


def test_wien_peak_reference_values_and_inverse_scaling() -> None:
    """Check CODATA Wien constant and solar/CMB reference peaks."""
    assert WIEN_B_A_K == pytest.approx(2.897_771_955e7, rel=1e-9)
    # Solar photosphere T = 5772 K -> ~5020.4 A.
    assert wien_peak_wavelength_a(5772.0) == pytest.approx(5020.3949, rel=1e-5)
    # CMB T = 2.7255 K -> ~1.0632e7 A (1.063 mm).
    assert wien_peak_wavelength_a(2.7255) == pytest.approx(1.063207e7, rel=1e-5)
    # Exact 1/T scaling.
    assert wien_peak_wavelength_a(2000.0) == pytest.approx(
        0.5 * wien_peak_wavelength_a(1000.0), rel=1e-15
    )


@pytest.mark.parametrize("temp_k", [30.0, 5772.0, 1.0e5])
def test_stefan_boltzmann_matches_numerical_planck_integral(temp_k: float) -> None:
    """Verify pi * integral_0^inf B_nu(T) dnu == sigma_SB * T^4 to < 1e-4."""
    # Composite Simpson's rule over x = h nu / (k_B T) in [1e-6, 40.0].
    n_steps = 4000  # even number of intervals
    x_min = 1.0e-6
    x_max = 40.0
    dx = (x_max - x_min) / n_steps
    nu_scale = (KB_ERG_K * temp_k) / H_PLANCK_ERG_S

    total = 0.0
    for i in range(n_steps + 1):
        x = x_min + i * dx
        weight = 1.0 if (i == 0 or i == n_steps) else (4.0 if i % 2 == 1 else 2.0)
        total += weight * planck_b_nu_cgs(x * nu_scale, temp_k)

    integral_b_nu = (dx / 3.0) * total * nu_scale
    flux_numeric = math.pi * integral_b_nu
    flux_analytic = stefan_boltzmann_flux_cgs(temp_k)

    assert flux_numeric == pytest.approx(flux_analytic, rel=1e-4)


def test_stefan_boltzmann_constants_scaling_and_zero() -> None:
    """Verify CODATA sigma_SB, T^4 scaling, and zero-temperature limit."""
    assert SIGMA_SB_CGS == pytest.approx(5.670_374_419e-5, rel=1e-9)
    assert stefan_boltzmann_flux_cgs(0.0) == 0.0

    f_1000 = stefan_boltzmann_flux_cgs(1000.0)
    f_2000 = stefan_boltzmann_flux_cgs(2000.0)
    assert f_2000 == pytest.approx(16.0 * f_1000, rel=1e-15)


def test_modified_blackbody_ratio_physics_and_identities() -> None:
    """Verify dust MBB flux ratio matches (nu/nu0)^beta * B_nu / B_nu0 and identities."""
    temp_dust = 30.0
    ref_freq = 353.0e9  # 850 um
    target_freq = 857.0e9  # 350 um

    # Self-ratio is exactly 1.0.
    assert modified_blackbody_ratio(ref_freq, ref_freq, temp_dust) == 1.0

    # Exact match with direct Planck ratio * (nu / nu0)^beta.
    for beta in (0.0, 1.5, DEFAULT_DUST_BETA, 2.0):
        expected = math.pow(target_freq / ref_freq, beta) * (
            planck_b_nu_cgs(target_freq, temp_dust) / planck_b_nu_cgs(ref_freq, temp_dust)
        )
        got = modified_blackbody_ratio(target_freq, ref_freq, temp_dust, beta_dust=beta)
        assert got == pytest.approx(expected, rel=1e-14)

    # Reciprocity: r(nu1, nu2) * r(nu2, nu1) == 1.0.
    r_fwd = modified_blackbody_ratio(target_freq, ref_freq, temp_dust, beta_dust=1.8)
    r_rev = modified_blackbody_ratio(ref_freq, target_freq, temp_dust, beta_dust=1.8)
    assert r_fwd * r_rev == pytest.approx(1.0, rel=1e-14)

    # Transitivity: r(nu1, nu2) * r(nu2, nu3) == r(nu1, nu3).
    mid_freq = 545.0e9
    r_12 = modified_blackbody_ratio(target_freq, mid_freq, temp_dust, beta_dust=1.8)
    r_23 = modified_blackbody_ratio(mid_freq, ref_freq, temp_dust, beta_dust=1.8)
    assert r_12 * r_23 == pytest.approx(r_fwd, rel=1e-14)


def test_modified_blackbody_ratio_rayleigh_jeans_and_wien_stability() -> None:
    """Verify MBB Rayleigh-Jeans scaling (nu/nu0)^(2+beta) and deep Wien tail safety."""
    temp_dust = 40.0
    beta = 1.8

    # Low-frequency Rayleigh-Jeans limit (x, x0 << 1).
    nu_a = 1.0e6
    nu_b = 2.0e6
    assert modified_blackbody_ratio(nu_b, nu_a, temp_dust, beta_dust=beta) == pytest.approx(
        math.pow(2.0, 2.0 + beta), rel=1e-5
    )

    # Ultra-low frequency (x, x0 ~ 1e-15 < 1e-12) exact RJ branch.
    assert modified_blackbody_ratio(2.0e-3, 1.0e-3, temp_dust, beta_dust=beta) == pytest.approx(
        math.pow(2.0, 2.0 + beta), rel=1e-14
    )

    # Mixed RJ and mid-Planck branch (x < 1e-12, x0 ~ 1 and vice versa).
    x_to_hz = (KB_ERG_K * temp_dust) / H_PLANCK_ERG_S
    r_rj_to_mid = modified_blackbody_ratio(1.0e-14 * x_to_hz, 1.0 * x_to_hz, temp_dust, beta_dust=beta)
    r_mid_to_rj = modified_blackbody_ratio(1.0 * x_to_hz, 1.0e-14 * x_to_hz, temp_dust, beta_dust=beta)
    assert math.isfinite(r_rj_to_mid) and r_rj_to_mid > 0.0
    assert r_rj_to_mid * r_mid_to_rj == pytest.approx(1.0, rel=1e-12)

    # Deep Wien tail target (x > 700) with moderate reference cleanly underflows to 0.0.
    assert modified_blackbody_ratio(1000.0 * x_to_hz, 1.0 * x_to_hz, temp_dust) == 0.0

    # Deep Wien tail self-ratio and nearby pair remain finite without OverflowError.
    assert modified_blackbody_ratio(800.0 * x_to_hz, 800.0 * x_to_hz, temp_dust) == 1.0
    r_wien_pair = modified_blackbody_ratio(801.0 * x_to_hz, 800.0 * x_to_hz, temp_dust, beta_dust=beta)
    expected_wien_pair = math.pow(801.0 / 800.0, 3.0 + beta) * math.exp(-1.0)
    assert r_wien_pair == pytest.approx(expected_wien_pair, rel=1e-12)

    # Low-x target with Wien-tail reference (x0 = 699 <= 700) must not overflow intermediate expm1 ratio.
    x_to_hz_30 = (KB_ERG_K * 30.0) / H_PLANCK_ERG_S
    r_low_to_wien = modified_blackbody_ratio(1.0e-6 * x_to_hz_30, 699.0 * x_to_hz_30, 30.0)
    assert math.isfinite(r_low_to_wien)
    assert r_low_to_wien == pytest.approx(1.3132644547e267, rel=1e-9)

    # Ultra-low x (< 1e-12) with Wien-tail reference (x0 = 699) also stays finite in log space.
    r_rj_to_wien = modified_blackbody_ratio(1.0e-15 * x_to_hz_30, 699.0 * x_to_hz_30, 30.0)
    assert math.isfinite(r_rj_to_wien) and r_rj_to_wien > 0.0


def test_synchrotron_cooling_time_myr_reference_and_scaling() -> None:
    """Verify synchrotron cooling timescale formula and B^-2, gamma^-1 scaling."""
    b_ug = 10.0
    gamma_e = 1.0e4
    t_myr = synchrotron_cooling_time_myr(b_ug, gamma_e)

    b_gauss = b_ug * UG_TO_G
    expected = (6.0 * math.pi * M_E_G * C_CM_S) / (SIGMA_T_CM2 * b_gauss * b_gauss * gamma_e * MYR_S)
    assert t_myr == pytest.approx(expected, rel=1e-15)
    # Standard astrophysics benchmark: ~24.5 Myr for B = 10 uG, gamma = 1e4.
    assert 24.5 < t_myr < 24.6

    # Exact B^-2 and gamma^-1 scaling.
    assert synchrotron_cooling_time_myr(2.0 * b_ug, gamma_e) == pytest.approx(0.25 * t_myr, rel=1e-15)
    assert synchrotron_cooling_time_myr(b_ug, 5.0 * gamma_e) == pytest.approx(0.2 * t_myr, rel=1e-15)
    assert synchrotron_cooling_time_myr(b_ug, 1.0) == pytest.approx(gamma_e * t_myr, rel=1e-15)


@pytest.mark.parametrize(
    "bad_val",
    [
        True,
        False,
        _FakeNumpyBool(),
        float("nan"),
        float("inf"),
        float("-inf"),
        "100",
        None,
    ],
)
def test_strict_boolean_non_finite_and_type_guards(bad_val: Any) -> None:
    """Verify all functions reject booleans, NaN/Inf, strings, and None."""
    with pytest.raises(ValueError):
        planck_b_nu_cgs(bad_val, 5772.0)
    with pytest.raises(ValueError):
        planck_b_nu_cgs(1.0e14, bad_val)

    with pytest.raises(ValueError):
        planck_b_lambda_cgs(bad_val, 5772.0)
    with pytest.raises(ValueError):
        planck_b_lambda_cgs(5000.0, bad_val)

    with pytest.raises(ValueError):
        wien_peak_wavelength_a(bad_val)

    with pytest.raises(ValueError):
        stefan_boltzmann_flux_cgs(bad_val)

    with pytest.raises(ValueError):
        modified_blackbody_ratio(bad_val, 353.0e9, 30.0)
    with pytest.raises(ValueError):
        modified_blackbody_ratio(857.0e9, bad_val, 30.0)
    with pytest.raises(ValueError):
        modified_blackbody_ratio(857.0e9, 353.0e9, bad_val)
    with pytest.raises(ValueError):
        modified_blackbody_ratio(857.0e9, 353.0e9, 30.0, beta_dust=bad_val)

    with pytest.raises(ValueError):
        synchrotron_cooling_time_myr(bad_val, 1.0e4)
    with pytest.raises(ValueError):
        synchrotron_cooling_time_myr(10.0, bad_val)


def test_strict_sign_and_domain_guards() -> None:
    """Verify strict positivity / non-negativity and Lorentz factor domain guards."""
    for non_pos in (0.0, -1.0, -1.0e-12):
        with pytest.raises(ValueError):
            planck_b_nu_cgs(non_pos, 5772.0)
        with pytest.raises(ValueError):
            planck_b_nu_cgs(1.0e14, non_pos)
        with pytest.raises(ValueError):
            planck_b_lambda_cgs(non_pos, 5772.0)
        with pytest.raises(ValueError):
            planck_b_lambda_cgs(5000.0, non_pos)
        with pytest.raises(ValueError):
            wien_peak_wavelength_a(non_pos)
        with pytest.raises(ValueError):
            modified_blackbody_ratio(non_pos, 353.0e9, 30.0)
        with pytest.raises(ValueError):
            modified_blackbody_ratio(857.0e9, non_pos, 30.0)
        with pytest.raises(ValueError):
            modified_blackbody_ratio(857.0e9, 353.0e9, non_pos)
        with pytest.raises(ValueError):
            synchrotron_cooling_time_myr(non_pos, 1.0e4)
        with pytest.raises(ValueError):
            synchrotron_cooling_time_myr(10.0, non_pos)

    # Stefan-Boltzmann rejects negative temperature (0.0 is allowed).
    with pytest.raises(ValueError):
        stefan_boltzmann_flux_cgs(-0.1)

    # Relativistic electron Lorentz factor must be >= 1.0.
    with pytest.raises(ValueError):
        synchrotron_cooling_time_myr(10.0, 0.999)
