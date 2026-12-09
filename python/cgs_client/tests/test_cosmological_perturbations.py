"""Unit tests for cgs_client.cosmological_perturbations."""

from __future__ import annotations

import dataclasses
import math
import pytest

from cgs_client.cosmological_perturbations import (
    DEFAULT_T_CMB0_K,
    LINDER05_GAMMA_LCDM,
    PLANCK18_OMEGA_LAMBDA0,
    PLANCK18_OMEGA_M0,
    PLANCK18_OMEGA_M_H2,
    PLANCK18_SIGMA8_0,
    GrowthSnapshot,
    MatterRadiationEquality,
    bbks86_transfer_function,
    carroll92_growth_suppression_g,
    fsigma8_at_z,
    linear_growth_factor_d,
    linear_growth_snapshot,
    linder05_growth_rate_f,
    matter_radiation_equality,
    matter_radiation_equality_summary,
    omega_lambda_at_z,
    omega_m_at_z,
)


class TestOmegaEvolution:
    """Tests for omega_m_at_z and omega_lambda_at_z."""

    def test_exact_present_day_values(self) -> None:
        assert omega_m_at_z(0.0) == PLANCK18_OMEGA_M0
        assert omega_lambda_at_z(0.0) == PLANCK18_OMEGA_LAMBDA0
        assert omega_m_at_z(0.0, omega_m0=0.27, omega_lambda0=0.73) == 0.27
        assert omega_lambda_at_z(0.0, omega_m0=0.27, omega_lambda0=0.73) == 0.73

    def test_flat_lcdm_sum_to_unity(self) -> None:
        for z in (0.0, 0.2, 0.5, 1.0, 3.0, 10.0, 100.0):
            om = omega_m_at_z(z)
            ol = omega_lambda_at_z(z)
            assert math.isclose(om + ol, 1.0, rel_tol=1e-14, abs_tol=1e-14)

    def test_high_redshift_approaches_unity_without_overflow(self) -> None:
        assert math.isclose(omega_m_at_z(100.0), 1.0, rel_tol=1e-5)
        assert math.isclose(omega_m_at_z(1e6), 1.0, rel_tol=1e-12)
        assert omega_m_at_z(1e120) == 1.0
        assert omega_lambda_at_z(1e120) == 0.0

    def test_einstein_de_sitter_constant(self) -> None:
        for z in (0.0, 0.5, 2.0, 10.0):
            assert omega_m_at_z(z, omega_m0=1.0, omega_lambda0=0.0) == 1.0
            assert omega_lambda_at_z(z, omega_m0=1.0, omega_lambda0=0.0) == 0.0

    def test_monotonic_increase_in_flat_lcdm(self) -> None:
        redshifts = [0.0, 0.25, 0.5, 1.0, 2.0, 5.0, 20.0]
        values = [omega_m_at_z(z) for z in redshifts]
        assert all(a < b for a, b in zip(values, values[1:]))

    def test_open_universe_analytic_check(self) -> None:
        # Open CDM: Omega_m0 = 0.3, Omega_Lambda0 = 0.0, Omega_k0 = 0.7
        z = 1.0
        expected = (0.3 * 8.0) / (0.3 * 8.0 + 0.7 * 4.0)
        assert math.isclose(
            omega_m_at_z(z, omega_m0=0.3, omega_lambda0=0.0),
            expected,
            rel_tol=1e-14,
        )

    def test_invalid_inputs_raise(self) -> None:
        with pytest.raises(ValueError):
            omega_m_at_z(-0.1)
        with pytest.raises(ValueError):
            omega_m_at_z(math.nan)
        with pytest.raises(ValueError):
            omega_m_at_z(math.inf)
        with pytest.raises(ValueError):
            omega_m_at_z(True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            omega_m_at_z(0.5, omega_m0=0.0)
        with pytest.raises(ValueError):
            omega_m_at_z(0.5, omega_m0=-0.3)
        with pytest.raises(ValueError):
            omega_m_at_z(0.5, omega_m0=True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            omega_m_at_z(0.5, omega_lambda0=False)  # type: ignore[arg-type]
        # Strongly closed bouncing cosmology where E(z)^2 <= 0 at z = 1
        with pytest.raises(ValueError):
            omega_m_at_z(1.0, omega_m0=0.1, omega_lambda0=3.0)


class TestCarroll92Growth:
    """Tests for carroll92_growth_suppression_g and linear_growth_factor_d."""

    def test_eds_suppression_exact_unity(self) -> None:
        assert carroll92_growth_suppression_g(1.0, 0.0) == 1.0

    def test_planck18_present_day_suppression(self) -> None:
        g0 = carroll92_growth_suppression_g(PLANCK18_OMEGA_M0, PLANCK18_OMEGA_LAMBDA0)
        assert 0.77 < g0 < 0.80

    def test_open_universe_more_suppressed_than_flat_lcdm(self) -> None:
        g_flat = carroll92_growth_suppression_g(0.3, 0.7)
        g_open = carroll92_growth_suppression_g(0.3, 0.0)
        assert 0.0 < g_open < g_flat < 1.0

    def test_growth_factor_unity_at_z0(self) -> None:
        assert linear_growth_factor_d(0.0) == 1.0
        assert linear_growth_factor_d(0.0, omega_m0=0.25, omega_lambda0=0.75) == 1.0

    def test_growth_factor_exact_eds(self) -> None:
        for z in (0.0, 0.5, 1.0, 2.5, 10.0):
            d_eds = linear_growth_factor_d(z, omega_m0=1.0, omega_lambda0=0.0)
            assert math.isclose(d_eds, 1.0 / (1.0 + z), rel_tol=1e-15)

    def test_growth_factor_strictly_decreasing(self) -> None:
        redshifts = [0.0, 0.1, 0.5, 1.0, 2.0, 5.0, 10.0]
        d_vals = [linear_growth_factor_d(z) for z in redshifts]
        assert all(a > b > 0.0 for a, b in zip(d_vals, d_vals[1:]))

    def test_lcdm_exceeds_eds_at_positive_redshift(self) -> None:
        # Normalized to D(0) = 1, late-time dark-energy suppression means
        # perturbations had to be larger at z > 0 in LambdaCDM than in EdS.
        for z in (0.5, 1.0, 3.0):
            d_lcdm = linear_growth_factor_d(z)
            d_eds = linear_growth_factor_d(z, omega_m0=1.0, omega_lambda0=0.0)
            assert d_lcdm > d_eds

    def test_high_z_asymptotic_limit(self) -> None:
        g0 = carroll92_growth_suppression_g(PLANCK18_OMEGA_M0, PLANCK18_OMEGA_LAMBDA0)
        z_high = 1000.0
        d_high = linear_growth_factor_d(z_high)
        assert math.isclose((1.0 + z_high) * d_high, 1.0 / g0, rel_tol=1e-6)

    def test_suppression_validation(self) -> None:
        with pytest.raises(ValueError):
            carroll92_growth_suppression_g(0.0, 0.7)
        with pytest.raises(ValueError):
            carroll92_growth_suppression_g(-0.2, 0.7)
        with pytest.raises(ValueError):
            carroll92_growth_suppression_g(True, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            carroll92_growth_suppression_g(0.3, math.nan)
        with pytest.raises(ValueError):
            carroll92_growth_suppression_g(0.1, 5.0)


class TestGrowthRateAndFSigma8:
    """Tests for linder05_growth_rate_f, fsigma8_at_z, and linear_growth_snapshot."""

    def test_planck18_growth_rate_at_z0_and_high_z(self) -> None:
        f0 = linder05_growth_rate_f(0.0)
        assert math.isclose(f0, PLANCK18_OMEGA_M0**LINDER05_GAMMA_LCDM, rel_tol=1e-14)
        assert math.isclose(f0, 0.53, abs_tol=0.01)

        f_high = linder05_growth_rate_f(100.0)
        assert math.isclose(f_high, 1.0, rel_tol=1e-5)

    def test_eds_growth_rate_unity(self) -> None:
        for z in (0.0, 1.0, 5.0):
            assert linder05_growth_rate_f(z, omega_m0=1.0, omega_lambda0=0.0) == 1.0

    def test_fsigma8_planck18_z0_and_peak(self) -> None:
        fs8_0 = fsigma8_at_z(0.0)
        assert math.isclose(fs8_0, 0.43, abs_tol=0.01)

        # Sample finely on [0, 2] to locate the peak of f*sigma8(z)
        grid = [i * 0.02 for i in range(101)]
        vals = [fsigma8_at_z(z) for z in grid]
        peak_idx = max(range(len(vals)), key=lambda i: vals[i])
        z_peak = grid[peak_idx]
        assert 0.4 <= z_peak <= 0.6
        assert vals[peak_idx] > fs8_0
        assert vals[peak_idx] > fsigma8_at_z(2.0)

    def test_fsigma8_linear_in_sigma8_0(self) -> None:
        base = fsigma8_at_z(0.5, sigma8_0=0.8)
        scaled = fsigma8_at_z(0.5, sigma8_0=1.6)
        assert math.isclose(scaled, 2.0 * base, rel_tol=1e-14)

    def test_growth_snapshot_consistency_and_immutability(self) -> None:
        z = 0.6
        snap = linear_growth_snapshot(z)
        assert isinstance(snap, GrowthSnapshot)
        assert snap.redshift == z
        assert math.isclose(snap.omega_m, omega_m_at_z(z), rel_tol=1e-15)
        assert math.isclose(snap.omega_lambda, omega_lambda_at_z(z), rel_tol=1e-15)
        assert math.isclose(
            snap.growth_suppression_g,
            carroll92_growth_suppression_g(snap.omega_m, snap.omega_lambda),
            rel_tol=1e-15,
        )
        assert math.isclose(snap.linear_growth_factor_d, linear_growth_factor_d(z), rel_tol=1e-15)
        assert math.isclose(snap.growth_rate_f, linder05_growth_rate_f(z), rel_tol=1e-15)
        assert math.isclose(snap.sigma8, PLANCK18_SIGMA8_0 * snap.linear_growth_factor_d, rel_tol=1e-15)
        assert math.isclose(snap.fsigma8, fsigma8_at_z(z), rel_tol=1e-15)

        with pytest.raises(dataclasses.FrozenInstanceError):
            snap.redshift = 1.0  # type: ignore[misc]

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError):
            linder05_growth_rate_f(0.5, gamma_growth=0.0)
        with pytest.raises(ValueError):
            linder05_growth_rate_f(0.5, gamma_growth=-0.5)
        with pytest.raises(ValueError):
            linder05_growth_rate_f(0.5, gamma_growth=True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            fsigma8_at_z(0.5, sigma8_0=0.0)
        with pytest.raises(ValueError):
            fsigma8_at_z(0.5, sigma8_0=-0.8)
        with pytest.raises(ValueError):
            fsigma8_at_z(0.5, sigma8_0=False)  # type: ignore[arg-type]


class TestMatterRadiationEquality:
    """Tests for matter_radiation_equality and matter_radiation_equality_summary."""

    def test_planck18_values(self) -> None:
        z_eq, k_eq = matter_radiation_equality()
        assert math.isclose(z_eq, 3428.7, rel_tol=1e-3)
        assert math.isclose(k_eq, 0.010425, rel_tol=1e-3)

    def test_exact_theta27_unity_coefficients(self) -> None:
        z_eq, k_eq = matter_radiation_equality(0.14, t_cmb0_k=2.7)
        assert math.isclose(z_eq, 2.50e4 * 0.14, rel_tol=1e-14)
        assert math.isclose(k_eq, 7.46e-2 * 0.14, rel_tol=1e-14)

    def test_temperature_and_density_scalings(self) -> None:
        z1, k1 = matter_radiation_equality(0.14, t_cmb0_k=2.7)
        z2, k2 = matter_radiation_equality(0.28, t_cmb0_k=2.7)
        assert math.isclose(z2 / z1, 2.0, rel_tol=1e-14)
        assert math.isclose(k2 / k1, 2.0, rel_tol=1e-14)

        z3, k3 = matter_radiation_equality(0.14, t_cmb0_k=5.4)
        assert math.isclose(z3 / z1, 1.0 / 16.0, rel_tol=1e-14)
        assert math.isclose(k3 / k1, 1.0 / 4.0, rel_tol=1e-14)

    def test_summary_dataclass(self) -> None:
        summary = matter_radiation_equality_summary()
        assert isinstance(summary, MatterRadiationEquality)
        assert summary.omega_m_h2 == PLANCK18_OMEGA_M_H2
        assert summary.t_cmb0_k == DEFAULT_T_CMB0_K
        assert math.isclose(summary.theta_27, DEFAULT_T_CMB0_K / 2.7, rel_tol=1e-15)
        z_eq, k_eq = matter_radiation_equality()
        assert summary.z_eq == z_eq
        assert summary.k_eq_mpc_inv == k_eq

        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.z_eq = 3000.0  # type: ignore[misc]

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError):
            matter_radiation_equality(0.0)
        with pytest.raises(ValueError):
            matter_radiation_equality(-0.14)
        with pytest.raises(ValueError):
            matter_radiation_equality(math.inf)
        with pytest.raises(ValueError):
            matter_radiation_equality(True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            matter_radiation_equality(0.14, t_cmb0_k=0.0)
        with pytest.raises(ValueError):
            matter_radiation_equality(0.14, t_cmb0_k=-2.7)
        with pytest.raises(ValueError):
            matter_radiation_equality(0.14, t_cmb0_k=False)  # type: ignore[arg-type]


class TestBBKS86TransferFunction:
    """Tests for bbks86_transfer_function."""

    def test_exact_zero_limit(self) -> None:
        assert bbks86_transfer_function(0.0) == 1.0

    def test_small_q_taylor_continuity(self) -> None:
        # Check smooth transition across the 1e-7 Taylor threshold
        t_below = bbks86_transfer_function(0.99e-7)
        t_above = bbks86_transfer_function(1.01e-7)
        assert 0.999999 < t_above < t_below < 1.0
        assert math.isclose(t_below, t_above, rel_tol=1e-7)

        # Very tiny q has no cancellation or NaN
        t_tiny = bbks86_transfer_function(1e-15)
        assert math.isfinite(t_tiny)
        assert 0.0 < t_tiny <= 1.0

    def test_reference_values_and_monotonicity(self) -> None:
        q_grid = [0.0, 1e-4, 0.01, 0.05, 0.1, 0.5, 1.0, 5.0, 20.0]
        t_vals = [bbks86_transfer_function(q) for q in q_grid]
        assert all(a > b > 0.0 for a, b in zip(t_vals, t_vals[1:]))

        # Verify against direct Eq. G3 evaluation at q = 0.1 and q = 1.0
        for q in (0.01, 0.1, 1.0, 10.0):
            expected = (math.log(1.0 + 2.34 * q) / (2.34 * q)) * (
                1.0 + 3.89 * q + (16.1 * q) ** 2 + (5.46 * q) ** 3 + (6.71 * q) ** 4
            ) ** (-0.25)
            assert math.isclose(bbks86_transfer_function(q), expected, rel_tol=1e-14)

    def test_large_q_asymptotic_and_overflow_safe(self) -> None:
        q_large = 1.0e80
        t_large = bbks86_transfer_function(q_large)
        expected_asymp = (math.log1p(2.34 * q_large) / (2.34 * q_large)) / (6.71 * q_large)
        assert math.isfinite(t_large) and t_large > 0.0
        assert math.isclose(t_large, expected_asymp, rel_tol=1e-14)

    def test_validation_errors(self) -> None:
        with pytest.raises(ValueError):
            bbks86_transfer_function(-1e-6)
        with pytest.raises(ValueError):
            bbks86_transfer_function(math.nan)
        with pytest.raises(ValueError):
            bbks86_transfer_function(math.inf)
        with pytest.raises(ValueError):
            bbks86_transfer_function(True)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            bbks86_transfer_function("0.1")  # type: ignore[arg-type]
