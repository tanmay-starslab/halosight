"""Unit tests for cgs_client.galaxy_cosmic_supernovae_cosmology."""

from __future__ import annotations

import math
from dataclasses import FrozenInstanceError

import pytest

from cgs_client import galaxy_cosmic_supernovae_cosmology as snia
from cgs_client.galaxy_cosmic_supernovae_cosmology import (
    C_KMS,
    PANTHEON_PLUS_ALPHA,
    PANTHEON_PLUS_BETA,
    PANTHEON_PLUS_GAMMA_STEP,
    PANTHEON_PLUS_MB_ABS,
    SHOES22_A_B_INTERCEPT,
    SnIaErrorBudget,
    Tripp98StandardizationResult,
    arnett82_nickel56_mass_msun,
    hubble_constant_from_snia_intercept,
    snia_error_budget,
    snia_lensing_sigma_mu,
    snia_peculiar_velocity_sigma_mu,
    snia_total_distance_modulus_err,
    tripp98_distance_modulus,
    tripp98_standardize,
)


def test_public_exports_present() -> None:
    for name in snia.__all__:
        assert hasattr(snia, name)


class TestTripp98DistanceModulus:
    def test_zero_stretch_zero_color_no_host(self) -> None:
        mu = tripp98_distance_modulus(15.747, 0.0, 0.0)
        assert mu == pytest.approx(15.747 - PANTHEON_PLUS_MB_ABS, rel=1e-12)
        assert mu == pytest.approx(35.0, abs=1e-12)

    def test_stretch_and_color_signs_and_values(self) -> None:
        base = tripp98_distance_modulus(18.0, 0.0, 0.0)
        broader = tripp98_distance_modulus(18.0, 1.5, 0.0)
        redder = tripp98_distance_modulus(18.0, 0.0, 0.2)

        assert broader > base
        assert broader - base == pytest.approx(PANTHEON_PLUS_ALPHA * 1.5, rel=1e-12)
        assert redder < base
        assert base - redder == pytest.approx(PANTHEON_PLUS_BETA * 0.2, rel=1e-12)

    def test_host_mass_step_branches_and_boundary(self) -> None:
        mu_none = tripp98_distance_modulus(18.0, 0.5, -0.05, log10_m_host=None)
        mu_high = tripp98_distance_modulus(18.0, 0.5, -0.05, log10_m_host=10.5)
        mu_low = tripp98_distance_modulus(18.0, 0.5, -0.05, log10_m_host=9.5)
        mu_boundary = tripp98_distance_modulus(18.0, 0.5, -0.05, log10_m_host=10.0)

        half_step = 0.5 * PANTHEON_PLUS_GAMMA_STEP
        assert mu_high - mu_none == pytest.approx(half_step, abs=1e-12)
        assert mu_none - mu_low == pytest.approx(half_step, abs=1e-12)
        assert mu_high - mu_low == pytest.approx(PANTHEON_PLUS_GAMMA_STEP, abs=1e-12)
        assert mu_boundary == pytest.approx(mu_high, abs=1e-12)

    def test_custom_parameters(self) -> None:
        mu = tripp98_distance_modulus(
            20.0,
            -1.0,
            0.1,
            m_b_abs=-19.3,
            alpha=0.14,
            beta=3.1,
            log10_m_host=10.8,
            gamma_step=0.06,
            step_mass_dex=10.5,
        )
        expected = 20.0 - (-19.3) + 0.14 * (-1.0) - 3.1 * 0.1 + 0.03
        assert mu == pytest.approx(expected, rel=1e-12)

    @pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            tripp98_distance_modulus(bad, 0.0, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tripp98_distance_modulus(18.0, bad, 0.0)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tripp98_distance_modulus(18.0, 0.0, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            tripp98_distance_modulus(18.0, 0.0, 0.0, log10_m_host=bad)  # type: ignore[arg-type]


class TestTripp98Standardize:
    def test_standardize_record_and_luminosity_distance(self) -> None:
        res = tripp98_standardize(15.747, 0.0, 0.0)
        assert isinstance(res, Tripp98StandardizationResult)
        assert res.delta_host_mag == 0.0
        assert res.mu_mag == pytest.approx(35.0, abs=1e-12)
        assert res.luminosity_distance_mpc == pytest.approx(100.0, rel=1e-12)

        res_high = tripp98_standardize(15.747, 0.0, 0.0, log10_m_host=10.2)
        assert res_high.delta_host_mag == pytest.approx(0.5 * PANTHEON_PLUS_GAMMA_STEP)
        assert res_high.mu_mag == pytest.approx(
            tripp98_distance_modulus(15.747, 0.0, 0.0, log10_m_host=10.2)
        )

    def test_frozen_immutability(self) -> None:
        res = tripp98_standardize(18.0, 0.0, 0.0)
        with pytest.raises(FrozenInstanceError):
            res.mu_mag = 40.0  # type: ignore[misc]

    def test_luminosity_distance_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            tripp98_standardize(1e4, 0.0, 0.0)


class TestPeculiarVelocityAndLensingScatter:
    def test_peculiar_velocity_canonical_values(self) -> None:
        sig_z001 = snia_peculiar_velocity_sigma_mu(0.01)
        sig_z010 = snia_peculiar_velocity_sigma_mu(0.10)

        expected_001 = (5.0 / math.log(10.0)) * (250.0 / (C_KMS * 0.01))
        assert sig_z001 == pytest.approx(expected_001, rel=1e-12)
        assert sig_z001 == pytest.approx(0.181, abs=0.002)
        assert sig_z010 == pytest.approx(0.0181, abs=0.0005)
        assert sig_z001 / sig_z010 == pytest.approx(10.0, rel=1e-12)

    def test_peculiar_velocity_zero_sigma(self) -> None:
        assert snia_peculiar_velocity_sigma_mu(0.05, sigma_v_pec_kms=0.0) == 0.0

    @pytest.mark.parametrize("bad_z", [0.0, -0.01, float("nan"), float("inf"), True, False])
    def test_peculiar_velocity_rejects_bad_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            snia_peculiar_velocity_sigma_mu(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_sv", [-1.0, float("nan"), float("inf"), True, False])
    def test_peculiar_velocity_rejects_bad_sigma_v(self, bad_sv: object) -> None:
        with pytest.raises(ValueError):
            snia_peculiar_velocity_sigma_mu(0.05, sigma_v_pec_kms=bad_sv)  # type: ignore[arg-type]

    def test_lensing_scatter_linear_scaling(self) -> None:
        assert snia_lensing_sigma_mu(1.0) == pytest.approx(0.055, rel=1e-12)
        assert snia_lensing_sigma_mu(0.5) == pytest.approx(0.0275, rel=1e-12)
        assert snia_lensing_sigma_mu(1.0, coeff_mag_per_z=0.0) == 0.0

    @pytest.mark.parametrize("bad_z", [0.0, -0.5, float("nan"), float("inf"), True])
    def test_lensing_rejects_bad_redshift(self, bad_z: object) -> None:
        with pytest.raises(ValueError):
            snia_lensing_sigma_mu(bad_z)  # type: ignore[arg-type]

    @pytest.mark.parametrize("bad_c", [-0.01, float("nan"), float("inf"), False])
    def test_lensing_rejects_bad_coeff(self, bad_c: object) -> None:
        with pytest.raises(ValueError):
            snia_lensing_sigma_mu(0.5, coeff_mag_per_z=bad_c)  # type: ignore[arg-type]


class TestTotalErrorAndBudget:
    def test_total_error_quadrature_exact(self) -> None:
        z = 0.05
        s_meas = 0.08
        s_int = 0.10
        s_pec = snia_peculiar_velocity_sigma_mu(z)
        s_lens = snia_lensing_sigma_mu(z)
        expected = math.sqrt(s_meas**2 + s_int**2 + s_pec**2 + s_lens**2)
        assert snia_total_distance_modulus_err(s_meas, z) == pytest.approx(expected, rel=1e-12)

    def test_all_zero_uncertainties_returns_zero(self) -> None:
        err = snia_total_distance_modulus_err(
            0.0, 0.1, sigma_int=0.0, sigma_v_pec_kms=0.0, lensing_coeff=0.0
        )
        assert err == 0.0

    def test_error_budget_dominant_regimes(self) -> None:
        low_z = snia_error_budget(0.05, 0.01)
        assert isinstance(low_z, SnIaErrorBudget)
        assert low_z.dominant_component == "peculiar_velocity"

        mid_z = snia_error_budget(0.05, 0.2)
        assert mid_z.dominant_component == "intrinsic"

        high_z = snia_error_budget(0.05, 2.5)
        assert high_z.dominant_component == "lensing"

        noisy = snia_error_budget(0.30, 0.2)
        assert noisy.dominant_component == "measurement"

        with pytest.raises(FrozenInstanceError):
            low_z.sigma_total_mag = 0.0  # type: ignore[misc]

    def test_total_error_rejects_negative_sigmas(self) -> None:
        with pytest.raises(ValueError):
            snia_total_distance_modulus_err(-0.01, 0.1)
        with pytest.raises(ValueError):
            snia_total_distance_modulus_err(0.05, 0.1, sigma_int=-0.1)
        with pytest.raises(ValueError):
            snia_total_distance_modulus_err(0.05, 0.0)


class TestHubbleConstantFromIntercept:
    def test_shoes22_baseline(self) -> None:
        h0 = hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT, PANTHEON_PLUS_MB_ABS)
        assert h0 == pytest.approx(73.04, abs=0.01)

    def test_default_mb_matches_explicit(self) -> None:
        assert hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT) == pytest.approx(
            hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT, PANTHEON_PLUS_MB_ABS),
            rel=1e-12,
        )

    def test_scaling_with_mb_and_ab(self) -> None:
        h0_base = hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT, -19.253)
        h0_brighter = hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT, -19.403)
        assert h0_brighter / h0_base == pytest.approx(10.0 ** (-0.15 / 5.0), rel=1e-12)

        h0_shifted_ab = hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT + 0.1, -19.253)
        assert h0_shifted_ab / h0_base == pytest.approx(10.0**0.1, rel=1e-12)

    @pytest.mark.parametrize("bad", [float("nan"), float("inf"), float("-inf"), True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            hubble_constant_from_snia_intercept(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            hubble_constant_from_snia_intercept(SHOES22_A_B_INTERCEPT, bad)  # type: ignore[arg-type]

    def test_overflow_and_underflow_raise_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflowed"):
            hubble_constant_from_snia_intercept(500.0)
        with pytest.raises(ValueError, match="underflowed"):
            hubble_constant_from_snia_intercept(-500.0)


class TestArnett82Nickel56Mass:
    def test_canonical_snia_nickel_mass(self) -> None:
        m_ni = arnett82_nickel56_mass_msun(1.2e43, 19.0)
        assert m_ni == pytest.approx(0.6100755, rel=1e-5)
        assert 0.58 <= m_ni <= 0.63

    def test_linear_in_luminosity_and_inverse_in_alpha(self) -> None:
        m1 = arnett82_nickel56_mass_msun(1.0e43, 19.0, alpha_arnett=1.0)
        m2 = arnett82_nickel56_mass_msun(2.0e43, 19.0, alpha_arnett=1.0)
        m_alpha = arnett82_nickel56_mass_msun(1.0e43, 19.0, alpha_arnett=1.2)

        assert m2 / m1 == pytest.approx(2.0, rel=1e-12)
        assert m_alpha / m1 == pytest.approx(1.0 / 1.2, rel=1e-12)

    def test_increases_monotonically_with_rise_time(self) -> None:
        m_fast = arnett82_nickel56_mass_msun(1.2e43, 15.0)
        m_mid = arnett82_nickel56_mass_msun(1.2e43, 19.0)
        m_slow = arnett82_nickel56_mass_msun(1.2e43, 23.0)
        assert m_fast < m_mid < m_slow

    @pytest.mark.parametrize("bad", [0.0, -1.0, float("nan"), float("inf"), True, False])
    def test_rejects_invalid_inputs(self, bad: object) -> None:
        with pytest.raises(ValueError):
            arnett82_nickel56_mass_msun(bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            arnett82_nickel56_mass_msun(1.2e43, bad)  # type: ignore[arg-type]
        with pytest.raises(ValueError):
            arnett82_nickel56_mass_msun(1.2e43, 19.0, alpha_arnett=bad)  # type: ignore[arg-type]

    def test_extreme_rise_time_underflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="underflowed"):
            arnett82_nickel56_mass_msun(1.2e43, 1e6)
