"""Tests for cgs_client.galaxy_cosmic_magnification."""

from __future__ import annotations

import dataclasses
import math
from typing import Any

import pytest

import cgs_client.galaxy_cosmic_magnification as gcm
from cgs_client.galaxy_cosmic_magnification import (
    NEUTRAL_COUNT_SLOPE_ALPHA,
    NEUTRAL_MAG_COUNT_SLOPE,
    POGSON_FACTOR,
    LensingJacobianResult,
    MagnificationBiasSummary,
    delensed_intrinsic_flux,
    delensed_intrinsic_mag,
    evaluate_lensing_jacobian,
    evaluate_magnification_bias,
    image_parity_classification,
    lensing_jacobian_eigenvalues,
    lensing_signed_magnification,
    magnification_bias_from_mag_slope,
    magnification_bias_number_ratio,
    source_plane_area_arcsec2,
)


class TestJacobianEigenvaluesAndMagnification:
    """Tests for lensing Jacobian eigenvalues, signed magnification, and parity."""

    def test_unlensed_identity_exact(self) -> None:
        lambda_t, lambda_r = lensing_jacobian_eigenvalues(0.0, 0.0)
        assert lambda_t == 1.0
        assert lambda_r == 1.0
        assert lensing_signed_magnification(0.0, 0.0) == 1.0
        assert image_parity_classification(0.0, 0.0) == "minimum"

    @pytest.mark.parametrize(
        ("kappa", "gamma"),
        [
            (0.0, 0.0),
            (0.1, 0.05),
            (0.3, -0.2),
            (0.8, 0.5),
            (1.5, 0.2),
            (2.0, -0.4),
            (-0.1, 0.03),
        ],
    )
    def test_eigenvalue_ordering_and_determinant_identity(
        self, kappa: float, gamma: float
    ) -> None:
        lambda_t, lambda_r = lensing_jacobian_eigenvalues(kappa, gamma)
        assert lambda_t <= lambda_r
        assert lambda_t == pytest.approx(1.0 - kappa - abs(gamma), rel=1e-15, abs=1e-15)
        assert lambda_r == pytest.approx(1.0 - kappa + abs(gamma), rel=1e-15, abs=1e-15)
        det_from_eigs = lambda_t * lambda_r
        det_direct = (1.0 - kappa) ** 2 - gamma**2
        assert det_from_eigs == pytest.approx(det_direct, rel=1e-14, abs=1e-15)

    def test_shear_sign_invariance(self) -> None:
        assert lensing_jacobian_eigenvalues(0.25, 0.15) == lensing_jacobian_eigenvalues(
            0.25, -0.15
        )
        assert lensing_signed_magnification(0.25, 0.15) == lensing_signed_magnification(
            0.25, -0.15
        )
        assert image_parity_classification(0.8, 0.5) == image_parity_classification(
            0.8, -0.5
        )

    def test_parity_regimes_and_signed_magnification_signs(self) -> None:
        # Minimum: lambda_t > 0, lambda_r > 0 -> mu > 0
        mu_min = lensing_signed_magnification(0.2, 0.1)
        assert image_parity_classification(0.2, 0.1) == "minimum"
        assert mu_min > 1.0
        assert mu_min == pytest.approx(1.0 / (0.8**2 - 0.1**2), rel=1e-14)

        # Void demagnification (minimum with 0 < mu < 1)
        mu_void = lensing_signed_magnification(-0.1, 0.02)
        assert image_parity_classification(-0.1, 0.02) == "minimum"
        assert 0.0 < mu_void < 1.0

        # Saddle: lambda_t < 0 < lambda_r -> mu < 0 (negative parity)
        mu_saddle = lensing_signed_magnification(0.6, 0.5)
        assert image_parity_classification(0.6, 0.5) == "saddle"
        assert mu_saddle < 0.0
        assert mu_saddle == pytest.approx(1.0 / (0.4**2 - 0.5**2), rel=1e-14)

        # Maximum: lambda_t < 0, lambda_r < 0 -> mu > 0 (positive parity)
        mu_max = lensing_signed_magnification(1.6, 0.2)
        assert image_parity_classification(1.6, 0.2) == "maximum"
        assert mu_max > 0.0
        assert mu_max == pytest.approx(1.0 / ((-0.6) ** 2 - 0.2**2), rel=1e-14)

    @pytest.mark.parametrize(
        ("kappa", "gamma"),
        [
            (0.5, 0.5),  # Tangential critical curve: lambda_t = 0
            (0.5, -0.5),  # Tangential critical curve with negative gamma
            (1.5, 0.5),  # Radial critical curve: lambda_r = 0
            (1.0, 0.0),  # Degenerate critical point: lambda_t = lambda_r = 0
        ],
    )
    def test_critical_curves_classification_and_error(
        self, kappa: float, gamma: float
    ) -> None:
        assert image_parity_classification(kappa, gamma) == "critical_curve"
        with pytest.raises(ValueError, match="critical curve"):
            lensing_signed_magnification(kappa, gamma)

    def test_evaluate_lensing_jacobian_dataclass(self) -> None:
        res = evaluate_lensing_jacobian(0.6, -0.5)
        assert isinstance(res, LensingJacobianResult)
        assert res.kappa == 0.6
        assert res.gamma == 0.5
        assert res.lambda_t == pytest.approx(-0.1, abs=1e-15)
        assert res.lambda_r == pytest.approx(0.9, abs=1e-15)
        assert res.det_a == pytest.approx(-0.09, rel=1e-14)
        assert res.signed_magnification == pytest.approx(-1.0 / 0.09, rel=1e-14)
        assert res.abs_magnification == pytest.approx(1.0 / 0.09, rel=1e-14)
        assert res.parity == "saddle"
        with pytest.raises(dataclasses.FrozenInstanceError):
            res.kappa = 0.0  # type: ignore[misc]

    def test_evaluate_lensing_jacobian_on_critical_curve(self) -> None:
        res = evaluate_lensing_jacobian(0.5, 0.5)
        assert res.parity == "critical_curve"
        assert res.det_a == 0.0
        assert res.signed_magnification is None
        assert res.abs_magnification is None


class TestMagnificationBias:
    """Tests for Broadhurst+95 / Narayan 1989 magnification bias relations."""

    @pytest.mark.parametrize("mu_abs", [0.25, 0.5, 1.0, 2.0, 5.0, 25.0, 100.0])
    def test_neutral_slope_exact_unity(self, mu_abs: float) -> None:
        assert magnification_bias_number_ratio(mu_abs, NEUTRAL_COUNT_SLOPE_ALPHA) == 1.0
        assert magnification_bias_from_mag_slope(mu_abs, NEUTRAL_MAG_COUNT_SLOPE) == 1.0

    def test_enhancement_for_steep_counts_and_depletion_for_shallow_counts(self) -> None:
        mu = 4.0
        # Steep counts (alpha > 1): flux boosting beats area dilution -> ratio > 1
        assert magnification_bias_number_ratio(mu, 2.0) == pytest.approx(4.0, rel=1e-14)
        assert magnification_bias_number_ratio(mu, 1.5) > 1.0
        # Shallow counts (alpha < 1): area dilution beats flux boosting -> ratio < 1
        assert magnification_bias_number_ratio(mu, 0.5) == pytest.approx(0.5, rel=1e-14)
        assert magnification_bias_number_ratio(mu, 0.5) < 1.0
        # Zero slope (alpha = 0): pure area dilution 1 / |mu|
        assert magnification_bias_number_ratio(mu, 0.0) == pytest.approx(1.0 / mu, rel=1e-14)

    def test_demagnification_inverts_enhancement_and_depletion(self) -> None:
        mu = 0.5
        assert magnification_bias_number_ratio(mu, 2.0) < 1.0
        assert magnification_bias_number_ratio(mu, 0.5) > 1.0

    @pytest.mark.parametrize("mu_abs", [0.5, 1.0, 2.5, 10.0])
    @pytest.mark.parametrize("s", [0.0, 0.2, 0.4, 0.6, 0.8, 1.2])
    def test_mag_slope_and_flux_slope_exact_equivalence(
        self, mu_abs: float, s: float
    ) -> None:
        alpha = POGSON_FACTOR * s
        assert magnification_bias_from_mag_slope(mu_abs, s) == pytest.approx(
            magnification_bias_number_ratio(mu_abs, alpha),
            rel=1e-15,
            abs=1e-15,
        )

    def test_evaluate_magnification_bias_summary(self) -> None:
        summary = evaluate_magnification_bias(10.0, 1.5)
        assert isinstance(summary, MagnificationBiasSummary)
        assert summary.mu_abs == 10.0
        assert summary.count_slope_alpha == 1.5
        assert summary.dlog10n_dm == pytest.approx(0.6, rel=1e-15)
        assert summary.number_density_ratio == pytest.approx(math.sqrt(10.0), rel=1e-14)
        assert summary.delta_mag_brightening == pytest.approx(-2.5, rel=1e-14)
        assert summary.area_dilution_factor == pytest.approx(0.1, rel=1e-15)
        with pytest.raises(dataclasses.FrozenInstanceError):
            summary.mu_abs = 1.0  # type: ignore[misc]


class TestDelensingAndSourcePlaneDilution:
    """Tests for flux/magnitude delensing and source-plane area dilution."""

    def test_delensed_flux_and_mag_unlensed_identity(self) -> None:
        assert delensed_intrinsic_flux(12.5, 1.0) == 12.5
        assert delensed_intrinsic_mag(24.3, 1.0) == 24.3
        assert source_plane_area_arcsec2(100.0, 1.0) == 100.0

    @pytest.mark.parametrize("mu_abs", [0.4, 1.0, 2.5, 10.0, 40.0])
    def test_pogson_flux_magnitude_round_trip(self, mu_abs: float) -> None:
        f_obs = 3.7e-17
        m_obs = 25.0
        f_int = delensed_intrinsic_flux(f_obs, mu_abs)
        m_int = delensed_intrinsic_mag(m_obs, mu_abs)

        # Pogson relation: m_int - m_obs = -2.5 log10(F_int / F_obs) = +2.5 log10(|mu|)
        dm_from_flux = -POGSON_FACTOR * math.log10(f_int / f_obs)
        assert (m_int - m_obs) == pytest.approx(dm_from_flux, rel=1e-14, abs=1e-14)
        assert f_int * mu_abs == pytest.approx(f_obs, rel=1e-14)

    def test_delensed_mag_handles_negative_and_zero_magnitudes(self) -> None:
        assert delensed_intrinsic_mag(-1.5, 10.0) == pytest.approx(1.0, rel=1e-14)
        assert delensed_intrinsic_mag(0.0, 100.0) == pytest.approx(5.0, rel=1e-14)

    def test_source_plane_area_dilution(self) -> None:
        assert source_plane_area_arcsec2(250.0, 5.0) == pytest.approx(50.0, rel=1e-15)
        assert source_plane_area_arcsec2(250.0, 0.5) == pytest.approx(500.0, rel=1e-15)


class TestInputValidation:
    """Tests for strict input validation across all public functions."""

    @pytest.mark.parametrize("bad", [True, False, math.nan, math.inf, -math.inf, "1.0", None])
    def test_rejects_booleans_non_finite_and_non_numeric(self, bad: Any) -> None:
        with pytest.raises(ValueError):
            lensing_jacobian_eigenvalues(bad, 0.1)
        with pytest.raises(ValueError):
            lensing_jacobian_eigenvalues(0.1, bad)
        with pytest.raises(ValueError):
            lensing_signed_magnification(bad, 0.1)
        with pytest.raises(ValueError):
            image_parity_classification(0.1, bad)
        with pytest.raises(ValueError):
            magnification_bias_number_ratio(bad, 1.0)
        with pytest.raises(ValueError):
            magnification_bias_number_ratio(2.0, bad)
        with pytest.raises(ValueError):
            magnification_bias_from_mag_slope(2.0, bad)
        with pytest.raises(ValueError):
            delensed_intrinsic_flux(bad, 2.0)
        with pytest.raises(ValueError):
            delensed_intrinsic_flux(1.0, bad)
        with pytest.raises(ValueError):
            delensed_intrinsic_mag(bad, 2.0)
        with pytest.raises(ValueError):
            delensed_intrinsic_mag(22.0, bad)
        with pytest.raises(ValueError):
            source_plane_area_arcsec2(bad, 2.0)
        with pytest.raises(ValueError):
            source_plane_area_arcsec2(10.0, bad)
        with pytest.raises(ValueError):
            evaluate_lensing_jacobian(bad, 0.0)
        with pytest.raises(ValueError):
            evaluate_magnification_bias(2.0, bad)

    @pytest.mark.parametrize("non_pos", [0.0, -0.1, -5.0])
    def test_rejects_non_positive_mu_flux_and_area(self, non_pos: float) -> None:
        with pytest.raises(ValueError, match="mu_abs"):
            magnification_bias_number_ratio(non_pos, 1.0)
        with pytest.raises(ValueError, match="mu_abs"):
            magnification_bias_from_mag_slope(non_pos, 0.4)
        with pytest.raises(ValueError, match="flux_obs"):
            delensed_intrinsic_flux(non_pos, 2.0)
        with pytest.raises(ValueError, match="mu_abs"):
            delensed_intrinsic_flux(1.0, non_pos)
        with pytest.raises(ValueError, match="mu_abs"):
            delensed_intrinsic_mag(20.0, non_pos)
        with pytest.raises(ValueError, match="image_plane_area_arcsec2"):
            source_plane_area_arcsec2(non_pos, 2.0)
        with pytest.raises(ValueError, match="mu_abs"):
            source_plane_area_arcsec2(10.0, non_pos)
        with pytest.raises(ValueError, match="mu_abs"):
            evaluate_magnification_bias(non_pos, 1.0)

    def test_rejects_negative_count_slopes(self) -> None:
        with pytest.raises(ValueError, match="count_slope_alpha"):
            magnification_bias_number_ratio(2.0, -0.1)
        with pytest.raises(ValueError, match="dlog10n_dm"):
            magnification_bias_from_mag_slope(2.0, -0.05)
        with pytest.raises(ValueError, match="count_slope_alpha"):
            evaluate_magnification_bias(2.0, -1.0)

    def test_overflow_raises_value_error(self) -> None:
        with pytest.raises(ValueError, match="overflow"):
            magnification_bias_number_ratio(1e100, 10.0)
        with pytest.raises(ValueError, match="overflow"):
            delensed_intrinsic_flux(1e308, 1e-10)
        with pytest.raises(ValueError, match="overflow"):
            source_plane_area_arcsec2(1e308, 1e-10)

    def test_public_all_exports_exist(self) -> None:
        for name in gcm.__all__:
            assert hasattr(gcm, name)
